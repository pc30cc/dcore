import { mediaFilesNamed, type MediaFileRef, type Pool } from '@app/db';
import type { MediaBackupAction, MediaBackupProblem, MediaBackupState } from '@app/shared';
import {
  MEDIA_BACKUP_PREFIXES,
  MEDIA_HOME_MAX_BYTES,
  mediaBackupKeys,
  mediaTypeOf,
  moves,
  parseMediaBackupAsk,
  readMediaBackupState,
  type KeyBuilder,
  type MediaHome,
  type MediaPlace,
  type PublicIds,
  type RoutedStorage,
} from '@app/shared/server';
import type { Redis } from 'ioredis';
import { mkdir, readFile, readdir, rename, rm, rmdir, stat, statfs, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Logger } from 'pino';
import { releaseLease, renewLease, takeLease } from '../lease.js';

/**
 * The daily backup of the pictures, voices and videos, on the server's own
 * disk, and its restore. Under the folder:
 *
 *   files/<media|private>/<key>          every file the app names, as it is in the main store
 *   gone/<yyyy-mm-dd>/<media|private>/…  what the app deleted, by the day the backup saw it; dropped after
 *                                        as many days as the database's own backups are kept
 *
 * The database says which files count: only a file it names is taken, and
 * only one it names comes back. So a restore never brings back what a person
 * deleted, and after the database itself was restored to an earlier day it
 * finds that day's files in `gone`. A file the app names but the main store
 * lost stays in `files` for as long as it is missing, and is counted.
 *
 * One process at a time. A run that is cut off starts again from the
 * beginning; what it did is not done twice.
 */

export const MEDIA_BACKUP_TICK_MS = 5_000;
const DAY_MS = 86_400_000;
const LEASE_MS = 120_000;
const RETRY_MS = 3_600_000;
const PAGE = 1_000;
const BATCH = 200;
const AT_ONCE = 8;
/** This many files in a row that fail: the store or the disk is down, not the files. */
const GIVE_UP_AFTER = 5;
/** Never filled further: the database is on the same disk. */
const KEEP_FREE_BYTES = 5 * 1024 ** 3;

const KEYS: readonly [RegExp, MediaFileRef['kind']][] = [
  [/^p\/([1-9]\d{0,18})\/([1-9]\d{0,4})\/\d{2,5}\.webp$/, 'p'],
  [/^pv\/([A-Za-z0-9_-]{1,40})\/([1-9]\d{0,18})\.(?:mp4|webp)$/, 'pv'],
  [/^vp\/([A-Za-z0-9_-]{1,40})\/([1-9]\d{0,18})$/, 'vp'],
  [/^m\/([1-9]\d{0,18})\/([1-9]\d{0,18})$/, 'm'],
  [/^e\/([1-9]\d{0,18})\/([1-9]\d{0,18})$/, 'e'],
];

class Stopped extends Error {}
class Refused extends Error {
  constructor(readonly problem: MediaBackupProblem) {
    super(problem);
  }
}

interface Item {
  key: string;
  size: number;
}

export interface MediaBackupOptions {
  dir: string;
  keepDays: number;
  routed: RoutedStorage;
  pg: Pool;
  redis: Redis;
  keys: KeyBuilder;
  publicIds: Pick<PublicIds, 'user'>;
  workerId: string;
  log: Logger;
  keepFreeBytes?: number | undefined;
  now?: (() => number) | undefined;
}

export class MediaBackup {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private stopped = false;
  private readonly names: ReturnType<typeof mediaBackupKeys>;
  private readonly now: () => number;

  constructor(private readonly options: MediaBackupOptions) {
    this.names = mediaBackupKeys(options.keys);
    this.now = options.now ?? Date.now;
  }

  start(): void {
    this.timer = setInterval(() => void this.tick(), MEDIA_BACKUP_TICK_MS);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await this.running;
  }

  /** Runs what was asked for or is due; a second call while one runs waits for it. */
  tick(): Promise<void> {
    this.running ??= this.turn()
      .catch((error: unknown) => this.options.log.warn({ err: error }, 'media backup: the turn failed'))
      .finally(() => (this.running = null));
    return this.running;
  }

  private async turn(): Promise<void> {
    const { redis, workerId } = this.options;
    if (this.choose(...(await this.read())) === null) return;
    if (!(await takeLease(redis, this.names.lease(), LEASE_MS, workerId))) return;
    try {
      const [asked, state] = await this.read();
      const kind = this.choose(asked, state);
      if (kind !== null) await this.run(kind, state, asked);
    } finally {
      await releaseLease(redis, this.names.lease(), workerId);
    }
  }

  private async read(): Promise<[string | null, MediaBackupState]> {
    const [asked, state] = await this.options.redis.mget(this.names.asked(), this.names.state());
    return [asked ?? null, readMediaBackupState(state ?? null)];
  }

  /** Asked for, cut off in the middle, or due. */
  private choose(asked: string | null, state: MediaBackupState): MediaBackupAction | null {
    const wanted = parseMediaBackupAsk(asked) ?? state.running?.kind ?? null;
    if (wanted) return wanted;
    const since = this.now() - (state.triedAt ?? 0);
    return since >= (state.error === null ? DAY_MS : RETRY_MS) ? 'backup' : null;
  }

  private async run(kind: MediaBackupAction, before: MediaBackupState, asked: string | null): Promise<void> {
    const { redis, log, dir } = this.options;
    const backupPath = await hostPathOf(dir);
    const state: MediaBackupState = {
      ...before,
      paths: { backup: backupPath, store: backupPath?.match(/^(.*_)media-backups(\/_data)$/)?.slice(1).join('minio-data') ?? null },
      running: { kind, seen: 0, moved: 0 },
      // A restore leaves the daily backup its own time.
      triedAt: kind === 'backup' ? this.now() : before.triedAt,
    };
    const run = new Run(this.options, state, this.now, async () => {
      if (this.stopped || !(await renewLease(redis, this.names.lease(), this.options.workerId, LEASE_MS))) throw new Stopped();
      await redis.set(this.names.state(), JSON.stringify(state));
    });
    try {
      await run.beat();
      await (kind === 'backup' ? run.backup() : run.restore());
      state.error = run.failures > 0 ? 'failed' : null;
      log.info({ kind, ...state.running, failures: run.failures, missing: state.last?.missing }, 'media backup: done');
    } catch (error) {
      // Goes on from the start after a restart, or with the stores as they are now.
      if (error instanceof Stopped) return;
      state.error = error instanceof Refused ? error.problem : 'failed';
      log.warn({ err: error, kind }, 'media backup: stopped');
    }
    state.running = null;
    await redis.set(this.names.state(), JSON.stringify(state));
    if (asked !== null && (await redis.get(this.names.asked())) === asked) await redis.del(this.names.asked());
  }
}

/** One backup or restore. */
class Run {
  failures = 0;
  private inARow = 0;
  private readonly main: MediaHome;
  private readonly files: string;
  private readonly gone: string;
  private readonly tmp: string;

  constructor(
    private readonly options: MediaBackupOptions,
    private readonly state: MediaBackupState,
    private readonly now: () => number,
    readonly beat: () => Promise<void>,
  ) {
    this.main = options.routed.plan.main;
    this.files = path.join(options.dir, 'files');
    this.gone = path.join(options.dir, 'gone');
    this.tmp = path.join(options.dir, 'tmp');
  }

  async backup(): Promise<void> {
    await this.open();
    const day = new Date(this.now()).toISOString().slice(0, 10);
    const total = { stored: 0, storedBytes: 0, files: 0, bytes: 0, missing: 0 };
    for (const { place, prefix } of MEDIA_BACKUP_PREFIXES) {
      const fresh: Item[] = [];
      const left: Item[] = [];
      const take = async () => {
        await this.check();
        const batch = fresh.splice(0);
        const named = await this.named(batch);
        await this.each(
          batch.filter((_, at) => named.has(at)),
          async ({ key, size }) => {
            const home = this.home(prefix);
            const body = await home.store.getObject(home.buckets[place], key, { maxBytes: MEDIA_HOME_MAX_BYTES });
            // Deleted since it was listed.
            if (body === null) return;
            // What the backup had under this name, should the one in the store be the damaged one.
            await this.retire(day, place, key);
            await this.write(path.join(this.files, place, key), body);
            total.files += 1;
            total.bytes += size;
          },
        );
      };
      const drop = async () => {
        await this.check();
        const batch = left.splice(0);
        const named = await this.named(batch);
        await this.each(
          batch.map((item, at) => ({ ...item, named: named.has(at) })),
          async ({ key, size, named: wanted }) => {
            if (!wanted) return this.retire(day, place, key);
            total.files += 1;
            total.bytes += size;
            // Found elsewhere, it is on its way between two stores.
            if ((await this.options.routed.headObject(this.bucket(place), key)) === null) total.missing += 1;
          },
        );
      };
      for await (const { key, main, kept } of joined(this.stored(place, prefix), walk(path.join(this.files, place), prefix))) {
        this.state.running!.seen += 1;
        if (main !== null) {
          total.stored += 1;
          total.storedBytes += main;
        }
        if (main !== null && main === kept) {
          total.files += 1;
          total.bytes += kept;
        } else if (main !== null) fresh.push({ key, size: main });
        else left.push({ key, size: kept! });
        if (fresh.length === BATCH) await take();
        if (left.length === BATCH) await drop();
        if (this.state.running!.seen % PAGE === 0) await this.check();
      }
      await take();
      await drop();
    }
    const oldest = new Date(this.now() - this.options.keepDays * DAY_MS).toISOString().slice(0, 10);
    for (const name of await readdir(this.gone)) if (name < oldest) await rm(path.join(this.gone, name), { recursive: true, force: true });
    this.state.last = { at: this.now(), ...total };
  }

  async restore(): Promise<void> {
    await this.open();
    let back = 0;
    const days = (await readdir(this.gone)).sort().reverse();
    for (const root of [this.files, ...days.map((day) => path.join(this.gone, day))]) {
      for (const { place, prefix } of MEDIA_BACKUP_PREFIXES) {
        const lost: Item[] = [];
        const put = async () => {
          await this.check();
          const batch = lost.splice(0);
          const named = await this.named(batch);
          await this.each(
            batch.filter((_, at) => named.has(at)),
            async ({ key }) => {
              const bucket = this.bucket(place);
              if ((await this.options.routed.headObject(bucket, key)) !== null) return;
              const body = await readFile(path.join(root, place, key));
              await this.options.routed.putObject(bucket, key, body, { contentType: mediaTypeOf(key, null, body), ...(place === 'media' ? { cacheControl: 'public, max-age=31536000, immutable' } : {}) });
              back += 1;
            },
          );
        };
        const kept = walk(path.join(root, place), prefix);
        // Few are gone: each is asked for by itself. Of the rest, one listing says what is missing.
        for await (const { key, main, kept: size } of root === this.files ? joined(this.stored(place, prefix), kept) : joined(null, kept)) {
          if (size === null) continue;
          this.state.running!.seen += 1;
          if (main === null) lost.push({ key, size });
          if (lost.length === BATCH) await put();
          if (this.state.running!.seen % PAGE === 0) await this.check();
        }
        await put();
      }
    }
    this.state.restored = { at: this.now(), files: back };
    if (this.state.last && this.failures === 0) this.state.last.missing = 0;
  }

  private async open(): Promise<void> {
    try {
      await stat(this.options.dir);
      await rm(this.tmp, { recursive: true, force: true });
      for (const folder of [this.files, this.gone, this.tmp]) await mkdir(folder, { recursive: true, mode: 0o700 });
    } catch (error) {
      this.options.log.warn({ err: error }, 'media backup: its folder cannot be written');
      throw new Refused('no_folder');
    }
  }

  /** Still this process's run, over the same main store, with room on the disk. */
  private async check(): Promise<void> {
    await this.beat();
    if (this.options.routed.plan.main.vendor !== this.main.vendor) throw new Stopped();
    if (this.state.running?.kind === 'restore') return;
    const disk = await statfs(this.options.dir);
    if (disk.bavail * disk.bsize < (this.options.keepFreeBytes ?? KEEP_FREE_BYTES)) throw new Refused('full');
  }

  private bucket(place: MediaPlace): string {
    return this.options.routed.own.buckets[place];
  }

  private home(prefix: string): MediaHome {
    return moves('media', prefix) || moves('private', prefix) ? this.main : this.options.routed.own;
  }

  private async *stored(place: MediaPlace, prefix: string): AsyncGenerator<Item> {
    const home = this.home(prefix);
    let after: string | undefined;
    for (;;) {
      const page = await home.store.listObjects(home.buckets[place], { prefix, maxKeys: PAGE, ...(after === undefined ? {} : { startAfter: after }) });
      yield* page.items;
      after = page.items.at(-1)?.key;
      if (!page.truncated || after === undefined) return;
    }
  }

  /** The positions of the files the database names. Anything that is not a name of ours is none. */
  private async named(items: readonly Item[]): Promise<Set<number>> {
    const refs: MediaFileRef[] = [];
    const at: number[] = [];
    items.forEach(({ key }, position) => {
      const ref = this.refOf(key);
      if (!ref) return;
      refs.push(ref);
      at.push(position);
    });
    return new Set([...(await mediaFilesNamed(this.options.pg, refs))].map((n) => at[n]!));
  }

  private refOf(key: string): MediaFileRef | null {
    for (const [pattern, kind] of KEYS) {
      const m = pattern.exec(key);
      if (!m) continue;
      const a = kind === 'pv' || kind === 'vp' ? this.options.publicIds.user.decodeId(m[1]!) : m[1]!;
      return a === null ? null : { kind, a, b: m[2]! };
    }
    return null;
  }

  private async write(file: string, body: Uint8Array): Promise<void> {
    const part = path.join(this.tmp, `${process.hrtime.bigint()}`);
    await writeFile(part, body, { mode: 0o600 });
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await rename(part, file);
  }

  /** Out of `files`, into the day's `gone`; nothing where there is none. */
  private async retire(day: string, place: MediaPlace, key: string): Promise<void> {
    const from = path.join(this.files, place, key);
    const to = path.join(this.gone, day, place, key);
    if ((await stat(from).catch(() => null)) === null) return;
    await mkdir(path.dirname(to), { recursive: true, mode: 0o700 });
    await rename(from, to);
    // The folders it leaves empty, up to its kind's own.
    for (let folder = path.dirname(from); path.relative(path.join(this.files, place), folder).includes(path.sep); folder = path.dirname(folder)) {
      try {
        await rmdir(folder);
      } catch {
        break;
      }
    }
  }

  /** Each file, some at a time. One that fails is counted and passed over; several in a row end the run. */
  private async each<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
    let next = 0;
    let ended: unknown = null;
    await Promise.all(
      Array.from({ length: Math.min(AT_ONCE, items.length) }, async () => {
        while (next < items.length && ended === null) {
          try {
            await work(items[next++]!);
            this.state.running!.moved += 1;
            this.inARow = 0;
          } catch (error) {
            this.failures += 1;
            this.inARow += 1;
            if (this.failures === 1) this.options.log.warn({ err: error }, 'media backup: a file failed; passed over');
            if (this.inARow >= GIVE_UP_AFTER) ended = error;
          }
        }
      }),
    );
    if (ended !== null) throw ended instanceof Error ? ended : new Error('media backup: files fail one after another');
  }
}

/** The files under `root` whose path starts with `prefix` (a folder), in the order a store lists its keys. */
async function* walk(root: string, prefix: string): AsyncGenerator<Item> {
  const entries = await readdir(path.join(root, prefix), { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const names = entries.map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name)).sort(inOrder);
  for (const name of names) {
    const key = `${prefix}${name}`;
    if (name.endsWith('/')) yield* walk(root, key);
    else yield { key, size: (await stat(path.join(root, key))).size };
  }
}

const inOrder = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Two listings in order as one: each key once, with its size in either (null: not there). */
async function* joined(stored: AsyncGenerator<Item> | null, kept: AsyncGenerator<Item>): AsyncGenerator<{ key: string; main: number | null; kept: number | null }> {
  const step = async (from: AsyncGenerator<Item> | null): Promise<Item | null> => {
    const one = await from?.next();
    return !one || one.done ? null : one.value;
  };
  let a = await step(stored);
  let b = await step(kept);
  while (a || b) {
    const order = a && b ? inOrder(a.key, b.key) : a ? -1 : 1;
    yield { key: (order <= 0 ? a : b)!.key, main: order <= 0 ? a!.size : null, kept: order >= 0 ? b!.size : null };
    if (order <= 0) a = await step(stored);
    if (order >= 0) b = await step(kept);
  }
}

/** Where a folder mounted into this container lies on the server's disk; null when it is no mount or cannot be told. */
export async function hostPathOf(dir: string, mounts = '/proc/self/mountinfo'): Promise<string | null> {
  const text = await readFile(mounts, 'utf8').catch(() => '');
  const line = text.split('\n').find((one) => one.split(' ')[4] === dir);
  const root = line?.split(' ')[3];
  return root?.startsWith('/') && root !== '/' ? root : null;
}
