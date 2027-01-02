import { rtcSettingsValue, type Pool } from '@app/db';
import { MEDIA_CDN_KEY, MEDIA_HOMES_KEY, mediaCdnSettingsSchema, mediaHomesOf, type MediaCdnSettings, type MediaHomeJob } from '@app/shared';
import {
  MEDIA_HOME_PREFIXES,
  MediaHomes,
  RoutedStorage,
  copyMedia,
  mediaHomeKeys,
  owedIn,
  parseOwed,
  purgeFromCdn,
  readMediaHomeJob,
  type Fetch,
  type KeyBuilder,
  type MediaHome,
  type MediaHomeSealer,
  type MediaPlace,
  type MediaStore,
  type OutboundGuard,
  type OwedEntry,
  type OwedTo,
  type RoutedStorageOptions,
} from '@app/shared/server';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { releaseLease, renewLease, takeLease } from '../lease.js';

/**
 * Keeps the media stores of the panel equal (`api/mediaHomes.ts`): makes the
 * copies and deletes that are owed, fills a store that becomes a copy and
 * empties one that stops being it. One worker process at a time, so a copy
 * and a delete of one file are never under way together.
 */

export const MEDIA_HOMES_TICK_MS = 3_000;
const LEASE_MS = 60_000;
const OWED_PER_TURN = 400;
const PAGE = 400;
const AT_ONCE = 8;
/** A tick goes on with what is left for at most this long, then lets the next one look at the settings. */
const TURN_MS = 20_000;
const RETRY_MS = 60_000;
/** This many files in a row that fail: the store is down, not the files. */
const GIVE_UP_AFTER = 5;

const CDN_OFF: MediaCdnSettings = { provider: 'off', origin: null, purge: null };

const SAVE_IF_SAME = `if redis.call('GET', KEYS[1]) == ARGV[1] then redis.call('SET', KEYS[1], ARGV[2]) return 1 end return 0`;
/** Done: unless it was owed again meanwhile. */
const DONE_IF_SAME = `if redis.call('ZSCORE', KEYS[1], ARGV[1]) == ARGV[2] then return redis.call('ZREM', KEYS[1], ARGV[1]) end return 0`;
const LATER_IF_SAME = `if redis.call('ZSCORE', KEYS[1], ARGV[1]) == ARGV[2] then return redis.call('ZADD', KEYS[1], ARGV[3], ARGV[1]) end return 0`;

export interface MediaHomeWorkerOptions {
  media: MediaStore;
  pg: Pool;
  redis: Redis;
  keys: KeyBuilder;
  guard: Pick<OutboundGuard, 'allowInsecure' | 'refreshBlocked'>;
  fetch: Fetch;
  sealer: MediaHomeSealer | null;
  workerId: string;
  log: Logger;
}

export class MediaHomeWorker {
  readonly routed: RoutedStorage;
  readonly homes: MediaHomes;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private stopped = false;
  private loaded = false;
  private readonly names: ReturnType<typeof mediaHomeKeys>;
  private readonly owed: ReturnType<typeof owedIn>;

  constructor(private readonly options: MediaHomeWorkerOptions) {
    const { media, redis, keys, sealer, fetch, guard, log } = options;
    const source = media.urls?.scheme === 'hmac' ? media.urls : null;
    this.names = mediaHomeKeys(keys);
    this.owed = owedIn(redis, keys);
    this.routed = new RoutedStorage({
      server: media.storage as RoutedStorageOptions['server'],
      buckets: { media: media.mediaBucket, private: media.privateBucket },
      owed: this.owed,
      signer: source,
    });
    this.homes = new MediaHomes({ routed: this.routed, source, sealer: () => sealer, fetch, allowInsecure: guard.allowInsecure, log });
  }

  /** The settings as they are now; false when they could not be read (asked again by the next tick). */
  async reload(): Promise<boolean> {
    try {
      const [homes, cdn] = [await rtcSettingsValue(this.options.pg, MEDIA_HOMES_KEY), await rtcSettingsValue(this.options.pg, MEDIA_CDN_KEY)];
      const read = mediaCdnSettingsSchema.safeParse(cdn);
      this.homes.apply(mediaHomesOf(homes), read.success ? read.data : CDN_OFF);
      this.loaded = true;
      return true;
    } catch (error) {
      this.options.log.warn({ err: error }, 'media stores: the settings were not read');
      return false;
    }
  }

  async start(): Promise<void> {
    await this.options.guard.refreshBlocked().catch((error: unknown) => this.options.log.warn({ err: error }, 'media stores: the blocked addresses were not read'));
    await this.reload();
    this.timer = setInterval(() => void this.tick(), MEDIA_HOMES_TICK_MS);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await this.running;
  }

  /** One turn; a second call while one runs waits for it. */
  tick(): Promise<void> {
    this.running ??= this.turn()
      .catch((error: unknown) => this.options.log.warn({ err: error }, 'media stores: the turn failed'))
      .finally(() => (this.running = null));
    return this.running;
  }

  private async turn(): Promise<void> {
    if (!this.loaded && !(await this.reload())) return;
    const { redis, workerId } = this.options;
    const lease = this.names.lease();
    if (!(await takeLease(redis, lease, LEASE_MS, workerId))) return;
    try {
      const until = Date.now() + TURN_MS;
      for (let more = true; more && !this.stopped && Date.now() < until; ) {
        more = false;
        const { main, others } = this.routed.plan;
        for (const to of ['cdn', main, ...others] as const) {
          if (this.stopped || !(await renewLease(redis, lease, workerId, LEASE_MS))) return;
          more = (await this.settle(to)) || more;
          if (to !== 'cdn') more = (await this.walk(to)) || more;
        }
      }
    } finally {
      await releaseLease(redis, lease, workerId);
    }
  }

  // ─── What is owed ───────────────────────────────────────────────────────

  /** Works off what is due to a store; true when more may be. */
  private async settle(to: MediaHome | 'cdn'): Promise<boolean> {
    const { redis, log } = this.options;
    const name: OwedTo = to === 'cdn' ? 'cdn' : to.vendor;
    const key = this.names.owed(name);
    const due = await redis.zrangebyscore(key, '-inf', Date.now(), 'WITHSCORES', 'LIMIT', 0, OWED_PER_TURN);
    const entries: { member: string; score: string }[] = [];
    for (let i = 0; i < due.length; i += 2) entries.push({ member: due[i]!, score: due[i + 1]! });
    let failures = 0;
    await pooled(entries, async ({ member, score }) => {
      if (failures >= GIVE_UP_AFTER || this.stopped) return;
      const entry = parseOwed(member);
      try {
        if (entry) await (to === 'cdn' ? this.purge(entry) : this.pay(to, entry));
        await redis.eval(DONE_IF_SAME, 1, key, member, score);
        failures = 0;
      } catch (error) {
        failures += 1;
        if (failures === 1) log.warn({ err: error, store: name, what: entry?.what }, 'media stores: not done yet; tried again in a minute');
        await redis.eval(LATER_IF_SAME, 1, key, member, score, String(Date.now() + RETRY_MS));
      }
    });
    return entries.length === OWED_PER_TURN && failures === 0;
  }

  private async purge(entry: OwedEntry): Promise<void> {
    for (const cdn of this.homes.purges) await purgeFromCdn(cdn, entry.key, this.options.fetch);
  }

  private async pay(to: MediaHome, { what, place, key }: OwedEntry): Promise<void> {
    const { main, others } = this.routed.plan;
    if (what === 'delete') return to.store.deleteObject(to.buckets[place], key);
    const isMain = to.vendor === main.vendor;
    if (!isMain && !to.copy) return;
    for (const from of [main, ...others]) {
      if (from.vendor === to.vendor) continue;
      if (await copyMedia(from, to, place, key)) {
        // Uploaded to the deployment's own store, which keeps nothing now.
        if (isMain && from.vendor === 'server' && !from.copy) await from.store.deleteObject(from.buckets[place], key);
        return;
      }
    }
    // Nowhere else: deleted since. What the main store alone has stays.
    if (!isMain) await to.store.deleteObject(to.buckets[place], key);
  }

  // ─── Filling and emptying ───────────────────────────────────────────────

  /** One page of a store's job; true when there is more of it. */
  private async walk(home: MediaHome): Promise<boolean> {
    const { redis, log } = this.options;
    const { main } = this.routed.plan;
    const key = this.names.job(home.vendor);
    const raw = await redis.get(key);
    const job = readMediaHomeJob(raw);
    if (!raw || job?.doneAt !== null || home.vendor === main.vendor) return false;
    // The settings this process has are those of a moment before or after the job's.
    if (job.main !== main.vendor || (job.kind === 'fill') !== home.copy) {
      this.loaded = false;
      return false;
    }
    let next: MediaHomeJob;
    try {
      next = { ...(await (job.kind === 'fill' ? this.fillPage(job, main, home) : this.emptyPage(job, main, home))), error: null };
      if (next.step >= MEDIA_HOME_PREFIXES.length) next.doneAt = Date.now();
    } catch (error) {
      log.warn({ err: error, store: home.vendor, job: job.kind }, 'media stores: a page failed; tried again');
      next = { ...job, error: 'failed' };
    }
    const saved = Number(await redis.eval(SAVE_IF_SAME, 1, key, raw, JSON.stringify(next))) === 1;
    if (saved && next.doneAt !== null) log.info({ store: home.vendor, job: job.kind, seen: next.seen, moved: next.moved }, 'media stores: done');
    return saved && next.doneAt === null && next.error === null;
  }

  private async fillPage(job: MediaHomeJob, main: MediaHome, home: MediaHome): Promise<MediaHomeJob> {
    const { place, prefix } = MEDIA_HOME_PREFIXES[job.step]!;
    const at = { prefix, maxKeys: PAGE, ...(job.after ? { startAfter: job.after } : {}) };
    const page = await main.store.listObjects(main.buckets[place], at);
    const there = await home.store.listObjects(home.buckets[place], at);
    const have = new Map(there.items.map((item) => [item.key, item.size]));
    const missing = page.items.filter((item) => have.get(item.key) !== item.size);
    const moved = await this.each(missing, home, place, async (key) => void (await copyMedia(main, home, place, key)));
    return forward(job, page, moved);
  }

  /** Nothing is taken away that the main store does not hold. */
  private async emptyPage(job: MediaHomeJob, main: MediaHome, home: MediaHome): Promise<MediaHomeJob> {
    const { place, prefix } = MEDIA_HOME_PREFIXES[job.step]!;
    const at = { prefix, maxKeys: PAGE, ...(job.after ? { startAfter: job.after } : {}) };
    const page = await home.store.listObjects(home.buckets[place], at);
    const there = await main.store.listObjects(main.buckets[place], at);
    const have = new Map(there.items.map((item) => [item.key, item.size]));
    const moved = await this.each(
      page.items,
      null,
      place,
      async (key, size) => {
        if (have.get(key) !== size && (await main.store.headObject(main.buckets[place], key)) === null) await copyMedia(home, main, place, key);
        await home.store.deleteObject(home.buckets[place], key);
      },
    );
    return forward(job, page, moved);
  }

  /**
   * Each file, some at a time. One that fails is owed to `owedTo` and the page goes on; several in a row, or one
   * that cannot be owed, end the page.
   */
  private async each(items: readonly { key: string; size: number }[], owedTo: MediaHome | null, place: MediaPlace, work: (key: string, size: number) => Promise<void>): Promise<number> {
    let moved = 0;
    let failures = 0;
    await pooled(items, async ({ key, size }) => {
      try {
        await work(key, size);
        moved += 1;
        failures = 0;
      } catch (error) {
        failures += 1;
        if (!owedTo || failures >= GIVE_UP_AFTER) throw error;
        await this.owed.add(owedTo.vendor, { what: 'copy', place, key }, RETRY_MS);
      }
    });
    return moved;
  }
}

function forward(job: MediaHomeJob, page: { items: { key: string }[]; truncated: boolean }, moved: number): MediaHomeJob {
  return {
    ...job,
    seen: job.seen + page.items.length,
    moved: job.moved + moved,
    step: page.truncated ? job.step : job.step + 1,
    after: page.truncated ? (page.items.at(-1)?.key ?? job.after) : null,
  };
}

/** `work` over `items`, {@link AT_ONCE} at a time; the first failure it lets out ends it. */
async function pooled<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  let failed = false;
  const settled = await Promise.allSettled(
    Array.from({ length: Math.min(AT_ONCE, items.length) }, async () => {
      while (next < items.length && !failed) {
        try {
          await work(items[next++]!);
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    }),
  );
  const first = settled.find((one) => one.status === 'rejected');
  if (first) throw first.reason;
}
