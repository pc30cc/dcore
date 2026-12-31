import type { Redis } from 'ioredis';

/**
 * The BullMQ queues: names, retention and job ids, shared by the producers
 * (API, worker) and the worker that runs them.
 *
 * Job ids are deterministic, so adding a job while one with the same id
 * waits, runs or is still kept as finished is a no-op; every job's effect is
 * idempotent on its own. BullMQ refuses a custom id that is an integer or
 * that contains `:` (unless it has exactly three parts), so the parts of an
 * id are joined with `.`: `process.1287390234923410099`.
 *
 * Every queue sets retention: BullMQ keeps finished jobs by default, which
 * would fill the noeviction Valkey until every write is refused.
 */

export const queueNames = [
  'system',
  'deck',
  'photo',
  'video',
  'moderation',
  'push',
  'calls',
  'iap',
  'account',
  'safety',
  'chat',
  'maint',
  'campaigns',
  'stats',
  'storage',
  'storage-ctl',
] as const;
export type QueueName = (typeof queueNames)[number];

/**
 * The jobs each queue runs, by name: what producers may add and what the
 * worker's processor of that queue must handle (a worker test runs every
 * name through its queue). A queue that is not listed has no jobs yet, so
 * nothing can be added to it.
 */
export const queueJobs = {
  system: ['heartbeat', 'origins-publish'],
  deck: ['refill', 'explore', 'preview', 'social'],
  photo: ['process', 'delete', 'voice-prompt-sweep'],
  video: ['process', 'video-sweep', 'face-process', 'face-sweep'],
  account: ['deletion-fanout', 'purge', 'deletion-sweep', 'unmatch-purge', 'export', 'realtime-end', 'support-sweep', 'referral', 'referral-sweep', 'gift-group', 'gift-sweep', 'shown'],
  safety: ['moderation-end', 'moderation-sweep', 'block-deck', 'hidden-lists', 'report-evidence', 'report-file', 'requests-sweep', 'evidence-sweep'],
  push: ['send'],
  calls: ['ring', 'room', 'finalize', 'ring-push', 'ring-stop'],
  chat: ['like-notes', 'unsend-clear', 'read-flush', 'media-orphan', 'media-purge', 'evidence-media-purge', 'view-once', 'view-once-clear', 'view-once-sweep', 'nudge-sweep'],
  maint: ['partitions', 'active-drain', 'sessions-cleanup', 'lk-rebuild', 'fields-resync', 'travel-expire', 'social-map', 'social-sweep', 'quality', 'timer-sweep', 'crash-sweep'],
  iap: ['ack', 'consume', 'recheck', 'refund-check', 'revoke', 'sub-end', 'rtdn', 'voided', 'checks'],

  // dashboard
  stats: ['live', 'rollup'],

  // content

  // revenue

  // growth
  campaigns: ['tick', 'prepare', 'send', 'results', 'test', 'sweep'],

  // app
  storage: ['copy', 'fanout', 'recopy', 'delete', 'walk', 'check', 'sweep', 'backups'],
  'storage-ctl': ['test', 'mark', 'tick', 'daily', 'weekly'],

  // support

  // system
} as const satisfies Partial<Record<QueueName, readonly string[]>>;

/** Queues that have jobs. */
export type ActiveQueueName = keyof typeof queueJobs;
/** The job names of a queue. */
export type JobName<Q extends ActiveQueueName> = (typeof queueJobs)[Q][number];

export interface KeepJobs {
  /** Seconds a finished job is kept. */
  age: number;
  /** At most this many are kept. */
  count?: number;
}

export interface QueueRetention {
  removeOnComplete: KeepJobs;
  removeOnFail: KeepJobs;
}

const FAILED: KeepJobs = { age: 7 * 24 * 3_600, count: 50_000 };

/** Retention of finished jobs per queue: `push` (a job per message) keeps completed ones 10 minutes. */
export function queueRetention(name: QueueName): QueueRetention {
  if (name === 'push') return { removeOnComplete: { age: 600 }, removeOnFail: FAILED };
  return { removeOnComplete: { age: 3_600, count: 10_000 }, removeOnFail: FAILED };
}

/** BullMQ's key prefix under the deployment prefix (`app:` gives `app:bull`). */
export function queuePrefix(keyPrefix: string): string {
  return `${keyPrefix}bull`;
}

const PART = /^[A-Za-z0-9_-]{1,100}$/;

/** A deterministic job id from its parts (`jobId('process', photoId)` = `process.<photoId>`). */
export function jobId(name: string, ...parts: (string | number | bigint)[]): string {
  const all = [name, ...parts.map(String)];
  for (const part of all) if (!PART.test(part)) throw new TypeError(`"${part.slice(0, 40)}" cannot be part of a job id`);
  if (!/[A-Za-z_-]/.test(name)) throw new TypeError('a job id starts with a name');
  return all.join('.');
}

/** A delayed job is moved earlier only when that brings its run at least this much sooner (no churn from edits in a row). */
export const ADVANCE_MIN_MS = 1_000;

/** The keys of a BullMQ queue, as `Queue.toKey` gives them. */
export interface QueueKeySource {
  toKey(type: string): string;
}

/**
 * BullMQ's `changeDelay` (6.x, changeDelay-4.lua: the new score keeping the
 * order of jobs due the same millisecond, the job's `delay`, the `delayed`
 * event and the marker that wakes the workers), run only when the new time
 * is at least ARGV[4] ms sooner than the job's: the comparison and the move
 * are one step, so two arms at once can never leave the later time.
 * KEYS: delayed, meta, marker, events, the job's hash. ARGV: delay, now, id,
 * least gain. 1: moved; 0: kept (not sooner, or no longer delayed).
 */
const ADVANCE_DELAYED = `
local score = redis.call('ZSCORE', KEYS[1], ARGV[3])
if not score or redis.call('EXISTS', KEYS[5]) == 0 then return 0 end
local due = tonumber(ARGV[2]) + tonumber(ARGV[1])
if due + tonumber(ARGV[4]) > math.floor(tonumber(score) / 4096) then return 0 end
local low = due * 4096
local high = (due + 1) * 4096 - 1
local nextScore = low
local same = redis.call('ZREVRANGEBYSCORE', KEYS[1], high, low, 'WITHSCORES', 'LIMIT', 0, 1)
if same[2] then
  local top = tonumber(same[2])
  if top >= high then nextScore = high else nextScore = top + 1 end
end
redis.call('ZADD', KEYS[1], nextScore, ARGV[3])
redis.call('HSET', KEYS[5], 'delay', ARGV[1])
local maxEvents = redis.call('HGET', KEYS[2], 'opts.maxLenEvents') or 10000
redis.call('XADD', KEYS[4], 'MAXLEN', '~', maxEvents, '*', 'event', 'delayed', 'jobId', ARGV[3], 'delay', due)
local first = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
if first[2] then redis.call('ZADD', KEYS[3], tonumber(first[2]) / 4096, '1') end
return 1`;

/**
 * Moves a delayed job to run `delayMs` from `now` when that is sooner than
 * its time (by `ADVANCE_MIN_MS` at least); never later. One script reads the
 * job's time from the delayed set (BullMQ keeps it in the score, in ms times
 * 4096) and moves it, so a concurrent arm for a later time cannot undo it. A
 * job that left the delayed set (it runs, or ran) is left: false.
 */
export async function advanceDelayed(redis: Redis, queue: QueueKeySource, jobId: string, delayMs: number, now: number = Date.now()): Promise<boolean> {
  const moved = await redis.eval(
    ADVANCE_DELAYED,
    5,
    queue.toKey('delayed'),
    queue.toKey('meta'),
    queue.toKey('marker'),
    queue.toKey('events'),
    queue.toKey(jobId),
    Math.max(0, Math.round(delayMs)),
    Math.round(now),
    jobId,
    ADVANCE_MIN_MS,
  );
  return Number(moved) === 1;
}
