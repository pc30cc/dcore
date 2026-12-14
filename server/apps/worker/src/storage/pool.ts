import { createHash, randomBytes } from 'node:crypto';
import { envMember, openMember, storageMemberRecordOf, type StorageConfig, type StoragePoolFlags, type StorageSealer } from '@app/config';
import {
  storageConfig,
  storageNotice,
  storagePrimaryLockMark,
  storagePrimaryRecord,
  storagePrimaryRetire,
  storageVerdictRecorded,
  withTransaction,
  type Pool,
  type StorageMemberRow,
  type StorageNoticeSet,
} from '@app/db';
import { storageMemberStatus, storagePlaceRole, type StorageMemberStatus, type StorageType, type StoredStorageLocation } from '@app/shared';
import {
  OutboundGuard,
  S3MemberDriver,
  STORAGE_DEADLINES,
  bucketVerdictStale,
  createS3MemberDriver,
  createStorageView,
  envMemberPlaces,
  memberBucketVerdict,
  parseStorageAlert,
  parseStoragePrivateAllow,
  runDeadline,
  storageAlertFields,
  storageMarkKey,
  type KeyBuilder,
  type MediaStore,
  type MemberBucketVerdict,
  type ObjectStorage,
  type StorageDriver,
  type StorageMarks,
  type StorageView,
  type StorageViewMember,
} from '@app/shared/server';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { DeleteProver } from './deletes.js';
import { releaseLease, takeLease } from '../lease.js';
import { CopyFailureLog } from './failures.js';
import { FtpMemberDriver } from './ftp.js';
import { StorageLanes } from './lanes.js';

/**
 * The storage pool in a worker process (`services.storage`):
 *
 * - **The view.** On every config move (`cfg:v`) the provider loop asks for
 *   a refresh: one statement (`storage.config`) reads every member that is
 *   not removed, with its sealed secrets, places, mark and tested version;
 *   when that changed, a new immutable view is built (S3 drivers over the
 *   outbound guard; the deployment store, member 0, over its own client) and
 *   replaces `services.storagePool` by reference. A job reads the view once
 *   when it starts and keeps it. Old drivers are closed after the longest
 *   run deadline. A failed load keeps the last view.
 * - **The deployment store at start** (D5): its places under both of its
 *   endpoints, its versioning and object-lock verdicts, and its identity mark
 *   (`st-id/<deployment>.<mark>`, body `{"v":1,"places":"<hash>"}`): written
 *   on the first start; the same store when the mark answers and names the
 *   same places; a retired member holding the old places and the deletes owed
 *   to them when the mark is absent (the store moved) or names other places
 *   (the address changed, or the buckets were copied); a conflict when another
 *   member's or another deployment's mark is there. Its tested settings
 *   version is recorded only when these checks pass, so its proofs count.
 * - **The lanes** (breaker, permits, rate, slow share, repair sets,
 *   counters, health) and the outbound guard, one per process.
 */

/** The deployment store's own permits (its delete batches, checks and sweeps). */
export const PRIMARY_PERMITS = 4;
/** The tick retries the deployment store's start checks after this, doubling to an hour while they fail. */
const PRIMARY_RETRY_MS = 10 * 60_000;
const PRIMARY_RETRY_MAX_MS = 60 * 60_000;

/** Another process recorded the deployment store's mark while this one was starting. */
class PrimaryStartRaceError extends Error {
  constructor() {
    super('the deployment store was recorded by another process');
    this.name = 'PrimaryStartRaceError';
  }
}

/** Bytes read of a mark's body. */
const MARK_BODY_MAX = 4_096;
/** A replaced view's drivers stay open this long (the longest run of a job that started with it). */
const DRIVER_CLOSE_AFTER_MS = 6 * 60_000;
const VERDICT_TTL_S = 2 * 86_400;

export interface StorageMemberDetails {
  type: StorageType;
  location: Record<string, unknown>;
  settings: Record<string, unknown>;
  /** The S3 endpoint a panel member is reached at (the Test's connect step). */
  endpoint: URL | null;
  everOn: boolean;
  /** The places it holds (hashes, roles). */
  places: { place: string; role: number }[];
  markSeenVersion: string | null;
  /** A mark its Test began to write but did not record (the member has none yet): its own, written again by its next Test. */
  pendingMark: string | null;
  placesHash: string | null;
  certPem: string | null;
  /** Why a member has no driver (`unreadable`: its seals do not open; `retired`; `no_driver`: a kind this build has no driver for). */
  missing: 'unreadable' | 'retired' | 'no_driver' | 'no_storage' | null;
}

export interface StoragePoolOptions {
  pg: Pool;
  redis: Redis;
  keys: KeyBuilder;
  log: Logger;
  /** The worker's id (permit holders, logs). */
  processId: string;
  flags: StoragePoolFlags;
  /** The deployment's own store (member 0); null without S3_*. */
  media: MediaStore | null;
  /** member 0's environment (S3_*): its places and settings version. */
  env: StorageConfig | null;
  /** The sealer of the panel's secrets (PROVIDER_KEYS); null: every panel member reads `unreadable`. */
  sealer: StorageSealer | null;
  guard?: OutboundGuard | undefined;
  /** Tests: the object storage a panel S3 member is reached through (instead of an S3 client over the guard). */
  objectStorageFor?: ((memberId: number) => ObjectStorage | undefined) | undefined;
  /** Replaces the FTP driver of a panel member (tests); by default `FtpMemberDriver` over the outbound guard. */
  ftpDriverFor?: ((input: { memberId: number; location: Record<string, unknown>; settings: Record<string, unknown>; secrets: Record<string, string>; ownMark: string | null; lanes: StorageLanes; rps: number; settingsVersion: string; certPem: string | null }) => StorageDriver | null) | undefined;
  /** Replaces how an FTP member's deletes are proven (tests); by default the FTP proof of `deletes.ts`. */
  ftpProver?: DeleteProver | undefined;
  /** Tests: the authorities an FTP member's `tls: verify` trusts instead of the system's. */
  ftpVerifyCa?: readonly string[] | undefined;
  /** Called with every new view (the worker sets `services.storagePool`). */
  onView?: ((view: StorageView) => void) | undefined;
}

function rowsHash(rows: unknown): string {
  const text = JSON.stringify(rows, (_key, value: unknown) => {
    if (value && typeof value === 'object' && (value as { type?: unknown }).type === 'Buffer' && Array.isArray((value as { data?: unknown }).data)) {
      return Buffer.from((value as { data: number[] }).data).toString('base64');
    }
    return value;
  });
  return createHash('sha256').update(text).digest('hex');
}

/** The hash a mark's body names: the deployment store's place hashes, sorted. */
export function placesHashOf(hashes: readonly string[]): string {
  return createHash('sha256').update([...hashes].sort().join('\n')).digest('hex').slice(0, 32);
}

function num(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** A stored verdict as the page reads it (`storage_member_state.bucket_verdict`). */
export function storedVerdict(verdict: MemberBucketVerdict, atMs: number): Record<string, unknown> {
  return { at: Math.floor(atMs), verdict: verdict.verdict, hint: verdict.hint, buckets: verdict.buckets };
}

export class StoragePool {
  readonly lanes: StorageLanes;
  /** The copy jobs' warn lines (at most one per member per minute in this process). */
  readonly copyFailures: CopyFailureLog;
  readonly guard: OutboundGuard;
  readonly flags: StoragePoolFlags;
  private readonly options: StoragePoolOptions;
  private current: StorageView | null = null;
  private hash: string | null = null;
  private readonly details = new Map<number, StorageMemberDetails>();
  private unreadableIds: number[] = [];
  /** Marks recorded for removed members: ours, but no member's any more (never a conflict). */
  private releasedMarks: ReadonlySet<string> = new Set();
  private loading: Promise<StorageView | null> | null = null;
  /** The last read of the pool failed (the view in hand is older than the database's). */
  private lastReadFailed = false;
  private readonly shutdown = new AbortController();
  /** The deployment store's start checks passed (its mark and verdict are known and recorded). */
  primaryReady = false;
  /** When the start checks last ran in this process, and how many in a row did not end ready. */
  private primaryTriedAt = 0;
  private primaryFailures = 0;
  /** How an FTP member's deletes are proven (none in this build: an FTP member's targets wait). */
  readonly ftpProver: DeleteProver | undefined;

  constructor(options: StoragePoolOptions) {
    this.options = options;
    this.flags = options.flags;
    this.ftpProver = options.ftpProver;
    let allow: string[] = [];
    try {
      allow = parseStoragePrivateAllow(options.flags.privateAllow.join(' '));
    } catch (error) {
      options.log.warn({ err: error }, 'storage: STORAGE_PRIVATE_ALLOW holds an address that is never allowed');
    }
    this.guard = options.guard ?? new OutboundGuard({ allow, allowInsecure: options.flags.allowInsecure });
    this.lanes = new StorageLanes({
      redis: options.redis,
      keys: options.keys,
      log: options.log,
      processId: options.processId,
      slots: options.flags.concurrency,
      repairCap: options.flags.repairCap,
    });
    this.copyFailures = new CopyFailureLog(options.log);
  }

  get pg(): Pool {
    return this.options.pg;
  }

  get redis(): Redis {
    return this.options.redis;
  }

  get keys(): KeyBuilder {
    return this.options.keys;
  }

  get log(): Logger {
    return this.options.log;
  }

  get processId(): string {
    return this.options.processId;
  }

  /** The view this process holds now (null until the first load). */
  view(): StorageView | null {
    return this.current;
  }

  /** What a member is beyond the view (its location and settings; never its secrets). */
  detailsOf(memberId: number): StorageMemberDetails | undefined {
    return this.details.get(memberId);
  }

  /** What the process reports in `prov:applied`: the pool rev its view holds, and the members it cannot open. */
  report(): { rev: number; unreadable?: number[] } | undefined {
    if (!this.current) return undefined;
    return { rev: this.current.rev, ...(this.unreadableIds.length > 0 ? { unreadable: [...this.unreadableIds] } : {}) };
  }

  /** Whether a panel member holds one of the deployment store's current places (D5: it is never emptied). */
  holdsPrimaryPlace(memberId: number): boolean {
    const env = this.options.env;
    if (!env || memberId === this.current?.primaryId) return false;
    const mine = new Set((this.details.get(memberId)?.places ?? []).map((p) => p.place));
    return envMemberPlaces(env).some((p) => mine.has(p.hash));
  }

  /** The members other than the deployment store that hold one of its current places (D5). */
  primaryPlaceHolders(primaryId: number): number[] {
    const env = this.options.env;
    if (!env) return [];
    const places = new Set(envMemberPlaces(env).map((p) => p.hash));
    return [...this.details].filter(([id, d]) => id !== primaryId && d.places.some((p) => places.has(p.place))).map(([id]) => id);
  }

  /**
   * What a member's `st-id/` listing says about its place (D5): a conflict when a foreign deployment's mark or
   * another mark of ours is there, when the deployment store has one of its places held by another member, or when a
   * panel member holds one of the deployment store's places. On the deployment store, `members` names the members
   * involved (whose marks are there, or who hold its places) when every one is known; without it (a foreign
   * deployment's mark, or a mark no member carries) the conflict holds every member back.
   */
  placeConflict(view: StorageView, member: StorageViewMember, listed: StorageMarks): { conflict: boolean; members?: number[] } {
    const marks = this.liveMarks(view, listed).marks;
    const foreign = marks.some((m) => m.deploymentId !== view.deploymentId);
    const others = marks.filter((m) => m.deploymentId === view.deploymentId && m.mark !== member.mark);
    if (member.id !== view.primaryId) return { conflict: foreign || others.length > 0 || this.holdsPrimaryPlace(member.id) };
    const holders = this.primaryPlaceHolders(member.id);
    if (!foreign && others.length === 0 && holders.length === 0) return { conflict: false };
    if (foreign) return { conflict: true };
    const byMark = new Map([...view.members.values()].filter((m) => m.id !== member.id && m.mark !== null).map((m) => [m.mark!, m.id]));
    const named = others.map((m) => byMark.get(m.mark));
    if (named.some((id) => id === undefined)) return { conflict: true };
    return { conflict: true, members: [...new Set([...(named as number[]), ...holders])].sort((a, b) => a - b) };
  }

  /**
   * Whether a listed mark is one of this deployment's released marks: the mark of a member that was removed (a store
   * removed without being emptied, or never turned on, may still hold its Test's mark). The same place can then be
   * added again: such a mark is neither another member's nor deleted.
   */
  releasedMark(view: StorageView, mark: { deploymentId: string; mark: string }): boolean {
    return mark.deploymentId === view.deploymentId && this.releasedMarks.has(mark.mark);
  }

  /** A `st-id/` listing without this deployment's released marks (what every place check reads). */
  liveMarks(view: StorageView, listed: StorageMarks): StorageMarks {
    return { ...listed, marks: listed.marks.filter((m) => !this.releasedMark(view, m)) };
  }

  /** Sets or clears a member's `location_conflict` notice from a listing of its `st-id/` (a Test, the deployment store's start). */
  async recordPlaceConflict(view: StorageView, member: StorageViewMember, listed: StorageMarks, atMs: number): Promise<boolean> {
    const found = this.placeConflict(view, member, listed);
    if (found.conflict) await this.notice(member.id, { set: { code: 'location_conflict', atMs, ...(found.members ? { members: found.members } : {}) } });
    else await this.notice(member.id, { clear: ['location_conflict'] });
    return found.conflict;
  }

  /** member 0's settings version (its environment's). */
  primaryVersion(): string | null {
    const env = this.options.env;
    return env ? envMember(env).settingsVersion : null;
  }

  /** Reads the pool again (one statement) and builds a new view when anything changed. Never throws; null when nothing is loaded. */
  refresh(force = false): Promise<StorageView | null> {
    this.loading ??= this.load(force)
      .then((view) => {
        this.lastReadFailed = false;
        return view;
      })
      .catch((error: unknown) => {
        this.lastReadFailed = true;
        this.options.log.warn({ err: error }, 'storage: the pool was not read; the last view stays');
        return this.current;
      })
      .finally(() => {
        this.loading = null;
      });
    return this.loading;
  }

  /** {@link refresh}, answering whether the read succeeded (false: the last view stays and the caller tries again). */
  async reload(force = false): Promise<boolean> {
    await this.refresh(force);
    return !this.lastReadFailed;
  }

  private async load(force: boolean): Promise<StorageView | null> {
    const rows = await storageConfig(this.options.pg);
    const hash = rowsHash(rows);
    if (!force && hash === this.hash && this.current) return this.current;
    const members: StorageViewMember[] = [];
    const details = new Map<number, StorageMemberDetails>();
    const unreadable: number[] = [];
    for (const row of rows.members) {
      const built = this.member(row, rows.deploymentId, rows.primaryId);
      members.push(built.member);
      details.set(row.id, built.details);
      if (built.details.missing === 'unreadable') unreadable.push(row.id);
    }
    const previous = this.current;
    const view = createStorageView({ rev: rows.rev, deploymentId: rows.deploymentId, primaryId: rows.primaryId, members });
    this.current = view;
    this.releasedMarks = new Set(rows.releasedMarks);
    this.hash = hash;
    this.details.clear();
    for (const [id, detail] of details) this.details.set(id, detail);
    this.unreadableIds = unreadable;
    if (unreadable.length > 0) this.options.log.error({ members: unreadable }, 'storage: members whose keys cannot be opened (PROVIDER_KEYS missing or changed?); save their keys again');
    this.options.onView?.(view);
    if (previous) {
      const old = [...previous.members.values()].map((m) => m.driver).filter((d): d is StorageDriver => d !== null);
      const keep = new Set([...view.members.values()].map((m) => m.driver));
      const close = old.filter((d) => !keep.has(d));
      if (close.length > 0) setTimeout(() => void Promise.allSettled(close.map((d) => d.close())), DRIVER_CLOSE_AFTER_MS).unref();
    }
    return view;
  }

  private member(row: StorageMemberRow, deploymentId: string, primaryId: number): { member: StorageViewMember; details: StorageMemberDetails } {
    const status: StorageMemberStatus = storageMemberStatus.name(row.status);
    const ownMark = row.mark ? storageMarkKey(deploymentId, row.mark) : null;
    const base = {
      id: row.id,
      name: row.name,
      everOn: row.everOn,
      copiesUntil: row.copiesUntilMs === null ? null : new Date(row.copiesUntilMs),
      testedVersion: row.testedVersion,
      mark: row.mark,
      backups: row.backups,
    };
    const detailsBase = {
      everOn: row.everOn,
      places: row.places,
      markSeenVersion: row.markSeenVersion,
      pendingMark: row.pendingMark,
      placesHash: row.placesHash,
      certPem: row.certPem,
    };
    if (row.location['source'] === 'env') {
      const env = this.options.env;
      const media = this.options.media;
      const version = this.primaryVersion() ?? 'none';
      const rps = this.flags.primaryMaxRps;
      const driver =
        env && media
          ? new S3MemberDriver({
              memberId: row.id,
              type: 'generic',
              storage: media.storage,
              buckets: { private: media.privateBucket, media: media.mediaBucket },
              primary: row.id === primaryId,
              ownMark,
              timeoutMs: env.timeoutMs,
              lane: this.lanes.driverLane(row.id, rps, version),
            })
          : null;
      return {
        member: {
          ...base,
          kind: 's3',
          type: 'generic',
          status,
          source: 'env',
          encrypt: false,
          copies: 'all',
          settingsVersion: version,
          concurrency: PRIMARY_PERMITS,
          maxRps: rps,
          driver,
          dataKey: null,
        },
        details: { ...detailsBase, type: 'generic', location: row.location, settings: {}, endpoint: env ? new URL(env.internalEndpoint ?? env.endpoint) : null, missing: driver ? null : 'no_storage' },
      };
    }
    const record = storageMemberRecordOf(row);
    const opened = openMember(record, this.options.sealer);
    const kind = record.type === 'ftp' ? 'ftp' : 's3';
    if (opened.state !== 'open') {
      const missing = opened.state === 'retired' ? 'retired' : 'unreadable';
      return {
        member: {
          ...base,
          kind,
          type: record.type,
          status,
          source: missing === 'retired' ? 'retired' : 'unreadable',
          encrypt: record.encrypt,
          copies: record.copies,
          settingsVersion: missing === 'retired' ? 'retired' : 'unreadable',
          concurrency: num(row.settings['concurrency'], 1),
          maxRps: num(row.settings['maxRps'], 1),
          driver: null,
          dataKey: null,
        },
        details: { ...detailsBase, type: record.type, location: row.location, settings: row.settings, endpoint: null, missing },
      };
    }
    const settings = opened.settings as Record<string, unknown>;
    // S3 members count requests per second, FTP members commands per second.
    const rps = opened.kind === 'ftp' ? num(settings['maxCps'], 20) : num(settings['maxRps'], 10);
    const concurrency = num(settings['concurrency'], 2);
    let driver: StorageDriver | null;
    let endpoint: URL | null = null;
    if (opened.kind === 's3') {
      const type = opened.type as Exclude<StorageType, 'ftp'>;
      const lane = this.lanes.driverLane(row.id, rps, opened.settingsVersion);
      const injected = this.options.objectStorageFor?.(row.id);
      const location = opened.location as StoredStorageLocation<Exclude<StorageType, 'ftp'>>;
      try {
        if (injected) {
          const l = location as StoredStorageLocation<'minio'>;
          driver = new S3MemberDriver({
            memberId: row.id,
            type,
            storage: injected,
            buckets: { private: l.privateBucket, media: l.mediaBucket },
            primary: row.id === primaryId,
            ownMark,
            timeoutMs: num(settings['timeoutMs'], 15_000),
            lane,
          });
        } else {
          driver = createS3MemberDriver({
            memberId: row.id,
            type,
            location,
            settings: { pathStyle: settings['pathStyle'] !== false, timeoutMs: num(settings['timeoutMs'], 15_000), signingRegion: (settings['signingRegion'] as string | null | undefined) ?? null },
            secrets: { accessKeyId: opened.secrets['accessKeyId'] ?? '', secretAccessKey: opened.secrets['secretAccessKey'] ?? '' },
            guard: this.guard,
            ownMark,
            lane,
          });
        }
      } catch (error) {
        this.options.log.warn({ err: error, memberId: row.id }, 'storage: a member\'s endpoint is refused; it has no driver');
        driver = null;
      }
      try {
        const derived = (location as { endpoint?: unknown }).endpoint;
        endpoint = typeof derived === 'string' ? new URL(derived) : null;
      } catch {
        endpoint = null;
      }
    } else {
      const input = {
        memberId: row.id,
        location: opened.location,
        settings,
        secrets: opened.secrets,
        ownMark,
        lanes: this.lanes,
        rps,
        settingsVersion: opened.settingsVersion,
        certPem: row.certPem,
      };
      try {
        driver = this.options.ftpDriverFor ? this.options.ftpDriverFor(input) : this.ftpDriver(input);
      } catch (error) {
        this.options.log.warn({ err: error, memberId: row.id }, 'storage: an FTP member\'s location is refused; it has no driver');
        driver = null;
      }
    }
    return {
      member: {
        ...base,
        kind: opened.kind,
        type: opened.type,
        status,
        source: 'panel',
        encrypt: record.encrypt,
        copies: record.copies,
        settingsVersion: opened.settingsVersion,
        concurrency,
        maxRps: rps,
        driver,
        dataKey: opened.dataKey,
      },
      details: { ...detailsBase, type: opened.type, location: opened.location, settings, endpoint, missing: driver ? null : 'no_driver' },
    };
  }

  /** An FTP member's driver: its connections through the outbound guard, its calls through its lane. */
  private ftpDriver(input: { memberId: number; location: Record<string, unknown>; settings: Record<string, unknown>; secrets: Record<string, string>; ownMark: string | null; rps: number; settingsVersion: string; certPem: string | null }): StorageDriver {
    const location = input.location as { host?: unknown; port?: unknown; folder?: unknown };
    const settings = input.settings;
    const protocol = settings['protocol'] === 'ftps_implicit' || settings['protocol'] === 'ftp' ? settings['protocol'] : 'ftps';
    return new FtpMemberDriver({
      memberId: input.memberId,
      location: { host: typeof location.host === 'string' ? location.host : '', port: num(location.port, 21), folder: typeof location.folder === 'string' ? location.folder : '' },
      settings: {
        protocol,
        tls: settings['tls'] === 'pin' ? 'pin' : 'verify',
        certSha256: typeof settings['certSha256'] === 'string' ? settings['certSha256'] : null,
        concurrency: num(settings['concurrency'], 2),
        maxCps: input.rps,
        listCap: num(settings['listCap'], 9_000),
        timeoutMs: num(settings['timeoutMs'], 30_000),
      },
      secrets: { username: input.secrets['username'] ?? '', password: input.secrets['password'] ?? '' },
      ownMark: input.ownMark,
      guard: this.guard,
      lanes: this.lanes,
      lane: this.lanes.driverLane(input.memberId, input.rps, input.settingsVersion),
      certPem: input.certPem,
      verifyCa: this.options.ftpVerifyCa,
    });
  }

  /** Closes the panel members' kept connections (the worker stopping). */
  /** Aborted when the process starts to stop: every storage run's deadline ends with it (permits and leases go back). */
  get shutdownSignal(): AbortSignal {
    return this.shutdown.signal;
  }

  /** The process is stopping: runs in flight end at their next call and give back what they hold. */
  stopping(): void {
    if (!this.shutdown.signal.aborted) this.shutdown.abort(new Error('the worker is stopping'));
  }

  async close(): Promise<void> {
    this.stopping();
    // The copy failures counted since the last line are written before the process goes.
    this.copyFailures.flush();
    const view = this.current;
    if (!view) return;
    await Promise.allSettled([...view.members.values()].filter((m) => m.source === 'panel' && m.driver).map((m) => m.driver!.close()));
  }

  /** Moves `cfg:v` after a write that moved the pool's rev (a new mark, trust anchor or tested version), so every process reloads. */
  async announce(): Promise<void> {
    const { redis, keys } = this.options;
    const version = await redis.incr(keys.configVersion());
    await redis.publish(keys.configChannel(), String(version));
  }

  /** A member's notice set or cleared, and the dashboard's copy of it (`st:alert`, `n:<id>`) kept in step. */
  async notice(memberId: number, change: { set?: StorageNoticeSet; clear?: readonly string[] }): Promise<void> {
    await storageNotice(this.options.pg, memberId, change);
    await this.alertNotices(memberId, change).catch((error: unknown) => this.options.log.warn({ err: error, memberId }, 'storage: the dashboard notice was not written'));
  }

  private async alertNotices(memberId: number, change: { set?: StorageNoticeSet; clear?: readonly string[] }): Promise<void> {
    const { redis, keys } = this.options;
    const alert = parseStorageAlert(await redis.hgetall(keys.storageAlert()));
    const drop = new Set([...(change.clear ?? []), ...(change.set ? [change.set.code] : [])]);
    const notices = (alert.notices.get(memberId) ?? []).filter((n) => !drop.has(n.code));
    if (change.set && (['moved', 'place_changed', 'primary_versioning'] as string[]).includes(change.set.code)) {
      notices.push({ code: change.set.code as 'moved', at: Math.floor(change.set.atMs), ...(change.set.count ? { count: change.set.count } : {}) });
    }
    const apart = alert.apart.has(memberId);
    const fields = storageAlertFields(memberId, (apart ? alert.apart.get(memberId) : alert.oldest.get(memberId)) ?? null, notices, { apart });
    const multi = redis.multi();
    if (Object.keys(fields.set).length > 0) multi.hset(keys.storageAlert(), fields.set);
    if (fields.remove.length > 0) multi.hdel(keys.storageAlert(), ...fields.remove);
    await multi.exec();
  }

  /** The last verdict this pool recorded for a member (Valkey), or null. */
  async lastVerdict(memberId: number): Promise<{ at: number; verdict: string } | null> {
    try {
      const raw = await this.options.redis.get(this.options.keys.storageVerdict(memberId));
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { at?: unknown; verdict?: unknown };
      return typeof parsed.at === 'number' && typeof parsed.verdict === 'string' ? { at: parsed.at, verdict: parsed.verdict } : null;
    } catch {
      return null;
    }
  }

  /** Keeps a verdict: Valkey (the destructive steps' freshness check) and, unless `skipSql`, the member's state; the primary's notice follows it. */
  async recordVerdict(memberId: number, verdict: MemberBucketVerdict, atMs: number, options: { skipSql?: boolean } = {}): Promise<void> {
    const { redis, keys } = this.options;
    if (!options.skipSql) await storageVerdictRecorded(this.options.pg, memberId, storedVerdict(verdict, atMs));
    await redis.set(keys.storageVerdict(memberId), JSON.stringify({ at: Math.floor(atMs), verdict: verdict.verdict }), 'EX', VERDICT_TTL_S);
    if (memberId === this.current?.primaryId) {
      if (verdict.verdict === 'off') await this.notice(memberId, { clear: ['primary_versioning'] });
      else await this.notice(memberId, { set: { code: 'primary_versioning', atMs } });
    }
  }

  /**
   * Whether a member's proofs may count now (D14): a verdict "off" on every bucket read at most a day ago. A stale or
   * missing one is read again first (two calls per bucket).
   */
  async verdictAllows(member: StorageViewMember, signal?: AbortSignal): Promise<{ allows: boolean; verdict: string }> {
    const last = await this.lastVerdict(member.id);
    const now = Date.now();
    if (last && !bucketVerdictStale(last.at, now)) return { allows: last.verdict === 'off', verdict: last.verdict };
    if (!member.driver) return { allows: false, verdict: 'versioning_unknown' };
    const states = await member.driver.bucketStates({ signal });
    const verdict = memberBucketVerdict(member.type, states);
    await this.recordVerdict(member.id, verdict, now);
    return { allows: verdict.verdict === 'off', verdict: verdict.verdict };
  }

  /**
   * The deployment store's start checks (D5). Bounded by the Test's deadline; never throws. `ready` when its mark is
   * known (and its tested version recorded), `conflict` when another member's or deployment's mark is at its place,
   * `unavailable` when the store or the database did not answer (the tick tries again), `none` without S3_*.
   */
  async startPrimary(): Promise<'ready' | 'conflict' | 'unavailable' | 'none'> {
    const env = this.options.env;
    const media = this.options.media;
    if (!env || !media) return 'none';
    this.primaryTriedAt = Date.now();
    // One process at a time writes and records the mark (several workers may start together); the others try later.
    const leaseKey = this.options.keys.jobLease('storage-primary-start');
    const holder = this.lanes.holder();
    if (!(await takeLease(this.options.redis, leaseKey, STORAGE_DEADLINES.testMs + 30_000, holder).catch(() => false))) return 'unavailable';
    const deadline = runDeadline(STORAGE_DEADLINES.testMs, this.shutdown.signal);
    /** Undoes a new mark this start wrote, while it is not recorded (cleared once it is). */
    const unrecorded: { drop: (() => Promise<void>) | null } = { drop: null };
    try {
      const view = await this.refresh(true);
      if (!view) return 'unavailable';
      const primaryId = view.primaryId;
      const self = view.members.get(primaryId);
      const details = this.details.get(primaryId);
      if (!self || !details || self.source !== 'env') return 'none';
      const version = this.primaryVersion()!;
      const places = envMemberPlaces(env);
      const currentHashes = places.map((p) => p.hash);
      const placesHash = placesHashOf(currentHashes);
      const rows = places.map((p) => ({ hash: p.hash, role: storagePlaceRole.code(p.role) }));
      const ctx = { signal: deadline.signal };
      const probe = (mark: string | null) =>
        new S3MemberDriver({
          memberId: primaryId,
          type: 'generic',
          storage: media.storage,
          buckets: { private: media.privateBucket, media: media.mediaBucket },
          primary: true,
          ownMark: mark ? storageMarkKey(view.deploymentId, mark) : null,
          timeoutMs: env.timeoutMs,
          lane: this.lanes.driverLane(primaryId, this.flags.primaryMaxRps, version),
        });
      const now = Date.now();
      const driver = probe(self.mark);
      const verdict = memberBucketVerdict('generic', await driver.bucketStates(ctx));
      const listed = this.liveMarks(view, await driver.marks(ctx));
      const foreign = listed.marks.filter((m) => m.deploymentId !== view.deploymentId);
      const others = listed.marks.filter((m) => m.deploymentId === view.deploymentId && m.mark !== self.mark);
      const stored = storedVerdict(verdict, now);
      if (foreign.length > 0 || others.length > 0) {
        // Nothing is recorded but the verdict and the notice: no mark was written, no place confirmed.
        await this.recordVerdict(primaryId, verdict, now).catch(() => undefined);
        await this.recordPlaceConflict(view, self, listed, now);
        this.options.log.error('storage: another member\'s or another deployment\'s mark is at the deployment store\'s place');
        return 'conflict';
      }
      const body = (hash: string) => new TextEncoder().encode(JSON.stringify({ v: 1, places: hash }));
      const writeMark = async (mark: string) => {
        const key = storageMarkKey(view.deploymentId, mark);
        for (const bucket of ['private', 'media'] as const) await driver.put(bucket, key, body(placesHash), { ...ctx, contentType: 'application/json' });
        if (mark !== self.mark) {
          // A new mark: removed again when this start does not get to record it (another process recorded first).
          unrecorded.drop = async () => {
            const own = probe(mark);
            for (const bucket of ['private', 'media'] as const) await own.delete(bucket, key, ctx).catch(() => undefined);
          };
        }
      };
      let mark = self.mark;
      let retire: 'moved' | 'place_changed' | null = null;
      if (mark === null) {
        mark = randomBytes(16).toString('hex');
        await writeMark(mark);
      } else {
        const key = storageMarkKey(view.deploymentId, mark);
        const present = await Promise.all((['private', 'media'] as const).map((bucket) => driver.head(bucket, key, ctx)));
        if (present.every((p) => p !== null)) {
          const bytes = await driver.get('media', key, { ...ctx, maxBytes: MARK_BODY_MAX });
          let named: string | null = null;
          try {
            const parsed = JSON.parse(new TextDecoder().decode(bytes ?? new Uint8Array())) as { places?: unknown };
            named = typeof parsed.places === 'string' ? parsed.places : null;
          } catch {
            named = null;
          }
          if (details.placesHash !== null && (details.placesHash !== placesHash || named !== placesHash)) {
            retire = 'place_changed';
            // The same mark stays (a second mark of this deployment at one place would read as another member's): its body names the new places.
            await writeMark(mark);
          } else if (details.placesHash === null || named !== placesHash) {
            await writeMark(mark);
          }
        } else {
          retire = 'moved';
          mark = randomBytes(16).toString('hex');
          await writeMark(mark);
        }
      }
      const outcome = await withTransaction(this.options.pg, async (tx) => {
        // Compare and set: only while the recorded mark is still the one read before anything was written.
        if ((await storagePrimaryLockMark(tx, primaryId)) !== self.mark) throw new PrimaryStartRaceError();
        let retired: { retiredId: number; targets: number } | null = null;
        if (retire) {
          const previous = details.places.map((p) => p.place).filter((p) => !currentHashes.includes(p));
          retired = await storagePrimaryRetire(tx, { primaryId, reason: retire, currentPlaces: currentHashes, previousHashes: previous, nowMs: now });
        }
        const recorded = await storagePrimaryRecord(tx, {
          primaryId,
          mark: mark,
          placesHash,
          places: rows,
          testedVersion: verdict.verdict === 'off' ? version : null,
          bucketVerdict: stored,
        });
        return { retired, recorded };
      });
      await this.recordVerdict(primaryId, verdict, now, { skipSql: true });
      if (outcome.retired) {
        await this.alertNotices(outcome.retired.retiredId, { set: { code: retire!, atMs: now, count: outcome.retired.targets } }).catch(() => undefined);
        this.options.log.error({ reason: retire, retiredId: outcome.retired.retiredId, targets: outcome.retired.targets }, 'storage: the deployment store changed; the old place is kept as a retired member until the owner confirms it');
      }
      unrecorded.drop = null;
      if (outcome.recorded.bumped || outcome.retired) await this.announce();
      await this.refresh(true);
      // No other mark is at its place: the notice is cleared, or names the members still holding one of its places.
      const holders = this.primaryPlaceHolders(primaryId);
      if (holders.length > 0 || outcome.recorded.taken > 0) {
        await this.notice(primaryId, { set: { code: 'location_conflict', atMs: now, ...(holders.length > 0 ? { members: holders } : {}) } });
      } else {
        await this.notice(primaryId, { clear: ['location_conflict'] });
      }
      this.primaryReady = verdict.verdict === 'off';
      return 'ready';
    } catch (error) {
      if (unrecorded.drop) await unrecorded.drop();
      if (error instanceof PrimaryStartRaceError) this.options.log.info('storage: another process recorded the deployment store\'s mark first');
      else this.options.log.warn({ err: error }, 'storage: the deployment store\'s start checks did not finish; tried again on the next tick');
      return 'unavailable';
    } finally {
      deadline.dispose();
      await releaseLease(this.options.redis, leaseKey, holder).catch(() => undefined);
    }
  }

  /** When the deployment store's start checks may be tried again (10 minutes, doubling to an hour while they fail). */
  primaryRetryDue(nowMs = Date.now()): boolean {
    if (this.primaryReady) return false;
    const failures = Math.max(0, this.primaryFailures);
    const waitMs = Math.min(PRIMARY_RETRY_MAX_MS, PRIMARY_RETRY_MS * 2 ** Math.max(0, failures - 1));
    return nowMs - this.primaryTriedAt >= waitMs;
  }

  /** Counts a start that did not end ready (the tick's back-off). */
  notePrimaryStart(result: 'ready' | 'conflict' | 'unavailable' | 'none'): void {
    this.primaryFailures = result === 'ready' && this.primaryReady ? 0 : this.primaryFailures + 1;
  }
}
