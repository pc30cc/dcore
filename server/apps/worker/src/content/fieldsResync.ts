import { clearPurgeMarks, discoveryResync, purgeAnswersOf, purgeCandidates } from '@app/db';
import { consentKind } from '@app/shared';
import {
  advanceDelayed,
  applyCatalogueBump,
  bumpVersion,
  FIELDS_RESYNC_ATTEMPTS,
  FIELDS_RESYNC_CHUNK,
  FIELDS_RESYNC_DELAY_MS,
  FIELDS_RESYNC_JOB,
  FIELDS_RESYNC_JOB_ID,
  markProfilesChanged,
  queueRetention,
} from '@app/shared/server';
import { DelayedError, Queue, type Job } from 'bullmq';
import { deckSettingsOf, type DeckSettings } from '../deck/settings.js';
import { recordMovedRun } from '../ops/runs.js';
import type { JobContext } from '../queues/types.js';

/**
 * `maint/fields-resync`: what a field or prompt catalogue change leaves to
 * do, in bounded steps, by one job at a time.
 *
 * 1. Sensitive fields still marked `purge_unconsented` (read from the
 *    worker's configuration snapshot: no statement while there is none):
 *    the answers of people without the sensitive-fields consent are deleted,
 *    accounts walked in primary-key chunks; their own view moves and
 *    prepared decks rebuild their card (`vis:chg`); the mark is cleared and
 *    the configuration announced.
 * 2. The catalogue's dirty marker (`cat:dirty`, set by the panel's saves):
 *    read, then `discovery_resync()` over the discovery table in chunks (a
 *    row that would not change is not written), then deleted only while it
 *    still holds the value read. A run that dies mid-walk leaves the marker
 *    (and where it stopped, `cat:walk`), so the next run walks on from there.
 * 3. A catalogue version bump left pending by the ten-minute gate is applied
 *    once the gate is open.
 *
 * One run at a time: a lease of two minutes, renewed after every chunk, so
 * a killed run frees it within minutes. It runs when armed (fixed id
 * `fields-resync`, two minutes after the first save that needs it; saves
 * meanwhile add nothing, or move a job delayed for longer to two minutes)
 * and every ten minutes as a check that costs a few GETs when there is
 * nothing to do. When a save came in during the walk, a field was made
 * sensitive after the run read the settings (its arm found this job running
 * or waiting), or a bump is still waiting for the gate, the job arms itself
 * again for then; an armed run that finds another one holding the lease
 * arms itself again for when that lease runs out. Such a run is recorded
 * for the jobs page as a finished one, with `again` in its summary.
 *
 * A chunk's candidates are read first and recorded in Valkey
 * (`cat:purge:owed`), then their answers are deleted in a statement of its
 * own; the notes that tell readers (the person's own view version,
 * `vis:chg` for prepared decks) are owed until written, by this run or by
 * the next run of any process (it writes what the record holds before
 * anything else), and the marks are cleared only once none is owed, so the
 * card defence (`purge`) stays on until every old card is known to be
 * stale. A candidate who consented between the read and the delete keeps
 * the answers and gets a note all the same (a cache bump).
 */

export const FIELDS_RESYNC_EVERY_MS = 600_000;
/** A pause between chunks, so a long walk leaves room to everything else. */
export const FIELDS_RESYNC_PAUSE_MS = 50;
/** The lease's life without renewal: a run renews it after every chunk, so a killed run frees it this soon. */
export const FIELDS_RESYNC_LEASE_MS = 120_000;
/** How long an unfinished walk's place is kept. */
const CURSOR_TTL_MS = 86_400_000;
/** A field made sensitive during a run is purged this soon after it. */
export const FIELDS_RESYNC_PURGE_AGAIN_MS = 1_000;
const SENSITIVE_CONSENT = consentKind.code('sensitive_fields');

/** PEXPIRE while the caller still holds the lease (1), else nothing (0). */
const RENEW = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) end return 0`;
/** DEL while the key still holds the caller's value (1); 0 when gone, -1 when it holds another value. */
const DELETE_IF = `local v = redis.call('GET', KEYS[1]) if v == ARGV[1] then return redis.call('DEL', KEYS[1]) elseif v then return -1 end return 0`;

/** The lease was taken over (it ran out): this run stops and leaves the work to the holder. */
export class FieldsResyncLeaseLost extends Error {
  constructor() {
    super('fields-resync: the lease ran out during the run');
    this.name = 'FieldsResyncLeaseLost';
  }
}

interface Lease {
  renew(): Promise<void>;
  release(): Promise<void>;
}
/** Settings whose marked fields this process cleaned already (the marks it cleared are gone from the next load). */
const purgedIn = new WeakSet<DeckSettings>();
/**
 * Writes the notes owed for deleted answers: the accounts the record
 * (`cat:purge:owed`) holds, any run's, and `also` (this run's chunk, in case
 * a stalled run that lost its lease took them off the record before this
 * run's delete); then takes them off the record. Throws (the run fails, the
 * record and the marks stay) when Valkey does not take them. The record
 * holds a chunk or two at most: every run writes it out before it deletes.
 */
async function settleOwed(context: JobContext, also: readonly string[] = []): Promise<void> {
  const { redis, services } = context;
  const owedKey = services.keys.fieldsPurgeOwed();
  const users = [...new Set([...(await redis.smembers(owedKey)), ...also])];
  if (users.length === 0) return;
  // Sent together: one round trip's wait.
  await Promise.all(users.map((uid) => bumpVersion(redis, services.keys.meVersion(uid))));
  // Prepared decks hold these cards at their earlier version: they are built again before they are shown.
  await markProfilesChanged(redis, services.keys, users);
  await redis.srem(owedKey, ...users);
}

export interface FieldsResyncResult {
  leased: boolean;
  /** Chunks of the discovery walk (0: no walk was due). */
  chunks: number;
  /** Fields whose unconsented answers were deleted, and how many accounts lost answers. */
  purgedFields: number;
  purgedUsers: number;
  /** The catalogue version moved. */
  bumped: boolean;
  /** Armed again this many ms from now (null: nothing left). */
  again: number | null;
}

export interface FieldsResyncOptions {
  chunk?: number;
  pauseMs?: number;
  now?: () => number;
  leaseMs?: number;
}

const pause = (ms: number) => (ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve());

async function lock(context: JobContext, ttlMs: number): Promise<Lease | null> {
  const { redis } = context;
  const key = context.services.keys.jobLease(FIELDS_RESYNC_JOB);
  const holder = `${context.config.workerId}:${Date.now()}`;
  if ((await redis.set(key, holder, 'PX', ttlMs, 'NX')) !== 'OK') return null;
  return {
    async renew() {
      if (Number(await redis.eval(RENEW, 1, key, holder, ttlMs)) !== 1) throw new FieldsResyncLeaseLost();
    },
    async release() {
      await redis.eval(DELETE_IF, 1, key, holder);
    },
  };
}

/**
 * The job again, `delayMs` from now: the running one moved back (its own
 * id), else the fixed one added. A fixed one the queue still keeps as
 * failed (or finished) would swallow the add, so it is removed first; a
 * delayed one runs at the earlier of its time and this one; one that waits
 * already is left to run.
 */
async function armAgain(context: JobContext, job: Job | undefined, delayMs: number): Promise<'moved' | 'added' | 'advanced' | 'waiting'> {
  if (job?.id === FIELDS_RESYNC_JOB_ID && context.token) {
    await job.moveToDelayed(Date.now() + delayMs, context.token);
    return 'moved';
  }
  const queue = new Queue('maint', { connection: context.redis, prefix: context.config.queuePrefix });
  queue.on('error', () => undefined);
  try {
    const kept = await queue.getJob(FIELDS_RESYNC_JOB_ID);
    if (kept) {
      const state = await kept.getState();
      if (state === 'delayed') return (await advanceDelayed(context.redis, queue, FIELDS_RESYNC_JOB_ID, delayMs)) ? 'advanced' : 'waiting';
      if (state !== 'failed' && state !== 'completed') return 'waiting';
      await kept.remove();
    }
    await queue.add(FIELDS_RESYNC_JOB, {}, {
      jobId: FIELDS_RESYNC_JOB_ID,
      delay: delayMs,
      attempts: FIELDS_RESYNC_ATTEMPTS.attempts,
      backoff: { type: 'exponential', delay: FIELDS_RESYNC_ATTEMPTS.backoffMs },
      removeOnComplete: true,
      removeOnFail: queueRetention('maint').removeOnFail,
    });
  } finally {
    await queue.close();
  }
  return 'added';
}

export async function fieldsResyncJob(context: JobContext, job?: Job, options: FieldsResyncOptions = {}): Promise<FieldsResyncResult> {
  const { services, redis, log } = context;
  const { keys } = services;
  const chunk = options.chunk ?? FIELDS_RESYNC_CHUNK;
  const pauseMs = options.pauseMs ?? FIELDS_RESYNC_PAUSE_MS;
  const now = options.now ?? Date.now;
  const leaseMs = options.leaseMs ?? FIELDS_RESYNC_LEASE_MS;
  const lease = await lock(context, leaseMs);
  if (!lease) {
    const result: FieldsResyncResult = { leased: false, chunks: 0, purgedFields: 0, purgedUsers: 0, bumped: false, again: null };
    // An armed run is not dropped behind another one's walk (a scheduled or "Run now" run read its settings before the save that armed this one).
    if (job?.id === FIELDS_RESYNC_JOB_ID && context.token) {
      const left = await redis.pttl(keys.jobLease(FIELDS_RESYNC_JOB));
      result.again = Math.max(FIELDS_RESYNC_PURGE_AGAIN_MS, Math.min(leaseMs, left > 0 ? left + 1_000 : FIELDS_RESYNC_PURGE_AGAIN_MS));
      await job.moveToDelayed(Date.now() + result.again, context.token);
      await recordMovedRun(redis, keys, log, job, result);
      throw new DelayedError();
    }
    return result;
  }
  const result: FieldsResyncResult = { leased: true, chunks: 0, purgedFields: 0, purgedUsers: 0, bumped: false, again: null };
  let rearm: number | null = null;
  const source = deckSettingsOf(services, redis, log);
  try {
    // Notes a failed run (of this process or another) still owes for answers it deleted.
    await settleOwed(context);
    // 1. Sensitive fields still holding answers of people without the consent (read now: a save just before this run counts).
    const settings = await source.get({ fresh: true });
    if (settings.purgeFields.length > 0 && !purgedIn.has(settings)) {
      const fieldIds = [...settings.purgeFields];
      let after: string | null = null;
      do {
        const found: { last: string | null; users: string[] } = await purgeCandidates(services.pg, { fieldIds, consentKind: SENSITIVE_CONSENT, after, limit: chunk });
        if (found.users.length > 0) {
          // Recorded before the delete: a run that dies after it leaves the notes to the next run, in any process.
          await redis.sadd(keys.fieldsPurgeOwed(), ...found.users);
          const gone = await purgeAnswersOf(services.pg, { fieldIds, consentKind: SENSITIVE_CONSENT, userIds: found.users });
          result.purgedUsers += gone.length;
          await settleOwed(context, found.users);
        }
        after = found.last;
        await lease.renew();
        if (after !== null) await pause(pauseMs);
      } while (after !== null);
      // Every deleted answer's card is known to be stale before the card defence ends.
      await settleOwed(context);
      result.purgedFields = (await clearPurgeMarks(services.pg, fieldIds)).length;
      purgedIn.add(settings);
      const version = await redis.incr(keys.configVersion());
      await redis.publish(keys.configChannel(), String(version));
      log.info({ fields: fieldIds.length, users: result.purgedUsers }, 'fields-resync: unconsented answers of sensitive fields deleted');
    }

    // 2. Discovery's filter columns, when a save marked them. The marker stays until the walk is done.
    const marker = await redis.get(keys.catalogueDirty());
    if (marker !== null) {
      const cursorKey = keys.catalogueWalkCursor();
      const stopped = await redis.get(cursorKey);
      // A walk for this same marker stopped part way (its run died): carry on from there.
      let after: string | null = stopped?.startsWith(`${marker}|`) ? stopped.slice(marker.length + 1) || null : null;
      do {
        const step: { last: string | null } = await discoveryResync(services.pg, after, chunk);
        after = step.last;
        result.chunks += 1;
        await lease.renew();
        if (after !== null) {
          await redis.set(cursorKey, `${marker}|${after}`, 'PX', CURSOR_TTL_MS);
          await pause(pauseMs);
        }
      } while (after !== null);
      await redis.del(cursorKey);
      log.info({ chunks: result.chunks }, 'fields-resync: discovery filters walked');
      // A save during the walk moved the marker: it stays, and the walk runs once more after the quiet time.
      if (Number(await redis.eval(DELETE_IF, 1, keys.catalogueDirty(), marker)) === -1) rearm = FIELDS_RESYNC_DELAY_MS;
    }

    // 3. A card version bump the gate held back.
    const bump = await applyCatalogueBump(redis, keys, now());
    result.bumped = bump.bumped;
    if (bump.pending) rearm = rearm === null ? Math.max(1_000, bump.dueInMs) : Math.min(rearm, Math.max(1_000, bump.dueInMs));

    // 4. A field made sensitive during this run: its arm found this job running or waiting, so the run arms the purge itself.
    const latest = await source.get({ fresh: true });
    if (latest.purgeFields.length > 0 && !purgedIn.has(latest)) rearm = Math.min(rearm ?? Number.POSITIVE_INFINITY, FIELDS_RESYNC_PURGE_AGAIN_MS);
  } catch (error) {
    // Another run holds the lease now (this one stalled past it): the work left is that run's, the marker still set.
    if (!(error instanceof FieldsResyncLeaseLost)) throw error;
    log.warn('fields-resync: lease lost during the run; the run holding it carries on');
    return { ...result, leased: false };
  } finally {
    await lease.release();
  }

  if (rearm !== null) {
    result.again = rearm;
    const how = await armAgain(context, job, rearm);
    if (how === 'moved') {
      // The run ended all the same: on the jobs page like a finished one (BullMQ reports nothing for a moved job).
      if (job) await recordMovedRun(redis, keys, log, job, result);
      throw new DelayedError();
    }
  }
  return result;
}
