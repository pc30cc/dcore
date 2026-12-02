import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import {
  SlowShare,
  StorageBreaker,
  StorageRateLimiter,
  StorageRepairSet,
  StorageSemaphore,
  breakerOutcomeOf,
  storageDriverLane,
  utcDay,
  type BreakerOutcome,
  type BreakerState,
  type KeyBuilder,
  type RepairEntry,
  type StorageCallOutcome,
  type StorageDriverLane,
} from '@app/shared/server';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';

/**
 * The per-member lanes of one worker process (D9): the breaker, the permits
 * shared by every process (`st:sem`), the rate tokens, the slow-member share
 * of this process's slots, the repair set, the day counters (`st:m`) and the
 * health record the tick folds into the database (`st:hl`: the last
 * success and the settings version it was made under, the first failure
 * after it). Every write here is to kv-core; nothing reaches PostgreSQL.
 * The calls a Test makes ({@link StorageLanes.asTest}) reach the listeners
 * and the health record but never a breaker.
 */

export const BREAKER_OPENED_MESSAGE = 'storage: a store\'s breaker opened; its copies wait in its repair set and its deletes wait until it answers';

/**
 * The member breakers of this process, every report through one place (a driver call's outcome, a lost mark, a
 * place conflict): the report that opens a breaker writes one warn line (its member, why it opened, what it heard
 * and the word it named), since from then on copies go to the repair set without a call and deletes wait. A breaker
 * opened at this report's time is logged once per opening in this process.
 */
class LoggedBreaker extends StorageBreaker {
  /** The opening time of each member's breaker this process last logged. */
  private readonly openedLogged = new Map<number, number>();

  constructor(
    redis: Redis,
    keys: KeyBuilder,
    private readonly log: Logger,
    private readonly clock: () => number,
  ) {
    super(redis, keys);
  }

  override async report(memberId: number, outcome: BreakerOutcome, code: string | null = null, now = this.clock()): Promise<BreakerState> {
    const state = await super.report(memberId, outcome, code, now);
    if (state.state === 'open' && state.openedAt === Math.floor(now) && this.openedLogged.get(memberId) !== state.openedAt) {
      this.openedLogged.set(memberId, state.openedAt);
      // What the report named besides (a provider's error word, `location_conflict`), when it is a plain word.
      const reported = code !== null && code !== state.code && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(code) ? { reported: code } : {};
      this.log.warn({ memberId, code: state.code, heard: outcome, ...reported }, BREAKER_OPENED_MESSAGE);
    }
    return state;
  }

  /** A breaker closed here opens anew: its next opening is logged even within the same millisecond. */
  override async close(memberId: number, now = this.clock()): Promise<BreakerState> {
    const state = await super.close(memberId, now);
    this.openedLogged.delete(memberId);
    return state;
  }
}

/** Day counters of a member, kept 8 days. */
export type StorageCounter = 'copied' | 'copyFailed' | 'deleted' | 'deleteFailed' | 'skipped' | 'sourceMissing';

const COUNTER_TTL_S = 8 * 86_400;
const HEALTH_TTL_S = 30 * 86_400;
/** A success is written at most this often per member and process (a failure in between writes it at once). */
const OK_WRITE_EVERY_MS = 60_000;
/** Outcome classes that count as the member failing (not throttling, not a run's own abort). */
const FAILING = new Set(['connection', 'auth', 'rate_or_auth', 'bucket_missing', 'redirect_refused', 'clock_skew']);

export interface StorageLanesOptions {
  redis: Redis;
  keys: KeyBuilder;
  log: Logger;
  /** Names this process's permit holders. */
  processId: string;
  /** STORAGE_CONCURRENCY: this process's storage slots (slow members hold at most half). */
  slots: number;
  /** STORAGE_REPAIR_CAP. */
  repairCap: number;
  now?: () => number;
}

export class StorageLanes {
  readonly breaker: StorageBreaker;
  readonly semaphore: StorageSemaphore;
  readonly rate: StorageRateLimiter;
  readonly repair: StorageRepairSet;
  readonly slowShare: SlowShare;
  private readonly redis: Redis;
  private readonly keys: KeyBuilder;
  private readonly log: Logger;
  private readonly processId: string;
  private readonly now: () => number;
  private readonly okWritten = new Map<number, number>();
  private readonly failing = new Set<number>();
  private readonly listeners = new Map<number, Set<(outcome: StorageCallOutcome) => void>>();
  /** The permits of each member this process holds now (holder names), and its open connections to it (FTP). */
  private readonly permitHolders = new Map<number, Set<string>>();
  private readonly connections = new Map<number, number>();
  private readonly slotWatchers = new Map<number, Set<() => void>>();
  /** Set inside a Test's run (every call it makes, whichever member it reaches). */
  private readonly testScope = new AsyncLocalStorage<true>();

  constructor(options: StorageLanesOptions) {
    this.redis = options.redis;
    this.keys = options.keys;
    this.log = options.log;
    this.processId = options.processId;
    this.now = options.now ?? Date.now;
    this.breaker = new LoggedBreaker(options.redis, options.keys, options.log, this.now);
    this.semaphore = new StorageSemaphore(options.redis, options.keys);
    this.rate = new StorageRateLimiter(options.redis, options.keys);
    this.repair = new StorageRepairSet(options.redis, options.keys, options.repairCap);
    this.slowShare = new SlowShare({ slots: options.slots });
  }

  /** A permit holder name unique to one run. */
  holder(): string {
    return `${this.processId}:${randomBytes(6).toString('hex')}`;
  }

  // ─── Permits held by this process, and the connections they allow ─────
  //
  // A connection to an FTP member exists only while a permit of that member
  // is held: this process never has more open connections to a member than
  // permits of it, so across every process (and the Test) open connections
  // never exceed the member's concurrency. Every permit this process takes
  // goes through these methods.

  /** Takes one of a member's permits now (false: none free). */
  async acquirePermit(memberId: number, holder: string, permits: number): Promise<boolean> {
    const held = await this.semaphore.acquire(memberId, holder, Math.max(1, permits));
    if (held) this.notePermit(memberId, holder, true);
    return held;
  }

  /** Takes one of a member's permits, waiting at most `timeoutMs` (the Test's 20 s). */
  async acquirePermitWait(memberId: number, holder: string, permits: number, options: { timeoutMs: number; signal?: AbortSignal | undefined }): Promise<boolean> {
    const held = await this.semaphore.acquireWait(memberId, holder, Math.max(1, permits), options);
    if (held) this.notePermit(memberId, holder, true);
    return held;
  }

  /** Gives a permit back (once; a second call does nothing). */
  async releasePermit(memberId: number, holder: string): Promise<void> {
    this.notePermit(memberId, holder, false);
    await this.semaphore.release(memberId, holder).catch(() => undefined);
  }

  /** How many of a member's permits this process holds now. */
  permitsHeld(memberId: number): number {
    return this.permitHolders.get(memberId)?.size ?? 0;
  }

  /** Counts a new connection to a member when this process holds a permit for it that no connection uses yet. */
  openConnection(memberId: number): boolean {
    const open = this.connections.get(memberId) ?? 0;
    if (open >= this.permitsHeld(memberId)) return false;
    this.connections.set(memberId, open + 1);
    return true;
  }

  /** A connection to a member closed. */
  closeConnection(memberId: number): void {
    const open = (this.connections.get(memberId) ?? 0) - 1;
    if (open > 0) this.connections.set(memberId, open);
    else this.connections.delete(memberId);
    this.notifySlots(memberId);
  }

  /** Open connections to a member from this process. */
  connectionsOpen(memberId: number): number {
    return this.connections.get(memberId) ?? 0;
  }

  /** Whether this process has more connections to a member than permits of it (a permit was given back): one must close. */
  connectionsOver(memberId: number): boolean {
    return this.connectionsOpen(memberId) > this.permitsHeld(memberId);
  }

  /** Called whenever a member's permits or connections in this process change; returns the function that stops it. */
  watchSlots(memberId: number, watcher: () => void): () => void {
    let set = this.slotWatchers.get(memberId);
    if (!set) {
      set = new Set();
      this.slotWatchers.set(memberId, set);
    }
    set.add(watcher);
    return () => {
      set.delete(watcher);
    };
  }

  private notePermit(memberId: number, holder: string, held: boolean): void {
    let set = this.permitHolders.get(memberId);
    if (held) {
      if (!set) {
        set = new Set();
        this.permitHolders.set(memberId, set);
      }
      set.add(holder);
    } else {
      if (!set?.delete(holder)) return;
      if (set.size === 0) this.permitHolders.delete(memberId);
    }
    this.notifySlots(memberId);
  }

  private notifySlots(memberId: number): void {
    for (const watcher of [...(this.slotWatchers.get(memberId) ?? [])]) {
      try {
        watcher();
      } catch (error) {
        this.log.debug({ err: error, memberId }, 'storage: a connection watcher failed');
      }
    }
  }

  /**
   * Runs a Test's calls: what they answer reaches the listeners (its rate codes) and the health record (a store that
   * stays off keeps its failing-since time for the abandon rule), never a breaker. A Test does not open, count
   * towards opening or reset a member's breaker; a passing one closes it (the Test job does, after its steps).
   */
  asTest<T>(fn: () => Promise<T>): Promise<T> {
    return this.testScope.run(true, fn);
  }

  /** The lane a member's driver calls go through: rate, breaker, slow share, health, and any listener (a Test). */
  driverLane(memberId: number, rps: number, settingsVersion: string): StorageDriverLane {
    return storageDriverLane({
      rate: this.rate,
      rps,
      breaker: {
        report: async (id, outcome, code) => {
          if (this.testScope.getStore() === true) return;
          await this.breaker.report(id, outcome, code);
        },
      },
      slowShare: this.slowShare,
      onOutcome: (outcome) => {
        for (const listener of this.listeners.get(memberId) ?? []) listener(outcome);
        this.noteOutcome(memberId, outcome, settingsVersion);
      },
    });
  }

  /** Hears every call outcome of a member while the returned function is not called (the Test's rate codes). */
  listen(memberId: number, listener: (outcome: StorageCallOutcome) => void): () => void {
    let set = this.listeners.get(memberId);
    if (!set) {
      set = new Set();
      this.listeners.set(memberId, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
    };
  }

  private noteOutcome(memberId: number, outcome: StorageCallOutcome, settingsVersion: string): void {
    const at = this.now();
    const key = this.keys.storageHealth(memberId);
    if (outcome.cls === 'ok') {
      const last = this.okWritten.get(memberId) ?? 0;
      if (!this.failing.has(memberId) && at - last < OK_WRITE_EVERY_MS) return;
      this.okWritten.set(memberId, at);
      this.failing.delete(memberId);
      void this.redis
        .multi()
        .hset(key, 'okAt', String(at), 'okVersion', settingsVersion)
        .hdel(key, 'failAt')
        .expire(key, HEALTH_TTL_S)
        .exec()
        .catch((error: unknown) => this.log.debug({ err: error, memberId }, 'storage: health not written'));
      return;
    }
    if (!FAILING.has(outcome.cls) || this.failing.has(memberId)) return;
    this.failing.add(memberId);
    void this.redis
      .multi()
      .hsetnx(key, 'failAt', String(at))
      .expire(key, HEALTH_TTL_S)
      .exec()
      .catch((error: unknown) => this.log.debug({ err: error, memberId }, 'storage: health not written'));
  }

  /** Adds to a member's day counters (and the last error's code). Never throws. */
  async count(memberId: number, counts: Partial<Record<StorageCounter, number>>, lastErr?: string | null): Promise<void> {
    const key = this.keys.storageCounters(memberId, utcDay(this.now()));
    const multi = this.redis.multi();
    let any = false;
    for (const [field, n] of Object.entries(counts)) {
      if (n && n > 0) {
        multi.hincrby(key, field, n);
        any = true;
      }
    }
    if (lastErr && /^[a-z][a-z0-9_]{0,47}$/.test(lastErr)) {
      multi.hset(key, 'lastErr', lastErr, 'lastErrAt', String(this.now()));
      any = true;
    }
    if (!any) return;
    multi.expire(key, COUNTER_TTL_S);
    await multi.exec().catch((error: unknown) => this.log.debug({ err: error, memberId }, 'storage: counters not written'));
  }

  /**
   * Adds photo versions to a member's repair set. `first`: the set was empty before (the caller sets `dirty_at`
   * once); `overflowed`: this call set the overflow flag (the caller owes a full sync walk).
   */
  async toRepair(memberId: number, entries: readonly RepairEntry[]): Promise<{ added: number; overflowed: boolean; first: boolean }> {
    if (entries.length === 0) return { added: 0, overflowed: false, first: false };
    const added = await this.repair.add(memberId, entries);
    const first = added.added > 0 && (await this.repair.size(memberId)) === added.added;
    return { ...added, first };
  }

  /** The health record of a member (`st:hl`), as the tick reads it. */
  async health(memberId: number): Promise<{ okAtMs: number | null; okVersion: string | null; failAtMs: number | null; walkOffUntil: number | null }> {
    const hash = await this.redis.hgetall(this.keys.storageHealth(memberId));
    const ms = (value: string | undefined) => {
      const n = Number(value);
      return value !== undefined && Number.isSafeInteger(n) && n > 0 ? n : null;
    };
    const version = hash['okVersion'];
    return {
      okAtMs: ms(hash['okAt']),
      okVersion: version && /^[0-9a-z]{1,64}$/.test(version) ? version : null,
      failAtMs: ms(hash['failAt']),
      walkOffUntil: ms(hash['walkOffUntil']),
    };
  }

  /** A failed walk backs off: no new walk for this member until then (the tick reads it). */
  async walkBackoff(memberId: number, untilMs: number): Promise<void> {
    await this.redis
      .multi()
      .hset(this.keys.storageHealth(memberId), 'walkOffUntil', String(Math.floor(untilMs)))
      .expire(this.keys.storageHealth(memberId), HEALTH_TTL_S)
      .exec()
      .catch((error: unknown) => this.log.debug({ err: error, memberId }, 'storage: walk back-off not written'));
  }

  /** Whether an outcome is one the breaker hears (for tests and the probe). */
  static breakerHears(outcome: StorageCallOutcome): boolean {
    return breakerOutcomeOf(outcome.cls) !== null;
  }
}

/**
 * A data-lane run's place: the slow share of this process and one permit of the member (shared by every process);
 * `release` gives both back, `renew` keeps the permit past a long run (false: it was lost and the run stops).
 */
export interface LaneTicket {
  readonly holder: string;
  renew(): Promise<boolean>;
  release(): Promise<void>;
}

export type LaneRefusal = 'slow' | 'busy';

/**
 * Takes a run's place now, or says why not. Without `wait` nothing waits (a copy then goes to the repair set, other
 * work re-arms); a delete chain waits up to `wait.timeoutMs` for a permit (D9: deletes are never starved by copies).
 */
export async function enterLane(lanes: StorageLanes, memberId: number, permits: number, wait?: { timeoutMs: number; signal?: AbortSignal | undefined }): Promise<LaneTicket | LaneRefusal> {
  const leaveSlow = lanes.slowShare.tryEnter(memberId);
  if (!leaveSlow) return 'slow';
  const holder = lanes.holder();
  let held: boolean;
  try {
    held = wait ? await lanes.acquirePermitWait(memberId, holder, permits, wait) : await lanes.acquirePermit(memberId, holder, permits);
  } catch (error) {
    leaveSlow();
    throw error;
  }
  if (!held) {
    leaveSlow();
    return 'busy';
  }
  let released = false;
  return {
    holder,
    renew: () => lanes.semaphore.renew(memberId, holder),
    async release() {
      if (released) return;
      released = true;
      leaveSlow();
      await lanes.releasePermit(memberId, holder);
    },
  };
}
