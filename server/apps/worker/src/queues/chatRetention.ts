import {
  deleteExpiredCalls,
  existingPartitions,
  expiredMediaChunk,
  expiringPartitions,
  heldForMedia,
  heldMediaCounts,
  matchMediaChunk,
  type PartitionBounds,
} from '@app/db';
import { chatMediaKey, type MediaStore } from '@app/shared/server';
import { z } from 'zod';
import { renewLease } from '../lease.js';
import type { JobContext } from './types.js';

/**
 * Chat retention past the messages partitions (run by the partitions job,
 * queue `maint`, under its lease):
 *
 * - Before `partition_drop_expired('messages')` may drop a month, that
 *   month's files go: the objects `m/<matchId>/<mediaId>` its image and voice
 *   rows (kinds 2 and 3) name in `ref_id`, read in keyset chunks of
 *   {@link RETENTION_CHUNK} rows a statement, deleted through the store's
 *   delete {@link RETENTION_DELETE_CONCURRENCY} at a time (an object already
 *   gone counts as deleted). A match under a legal hold keeps its files (the
 *   hold that keeps its rows: active, its messages not yet copied into the
 *   evidence); the month is then kept by the drop as well. The held files
 *   are recorded as the walk meets them (`ret:media:held:<partition>`), and
 *   go once the month is dropped (a drop means no hold kept it then: the
 *   hold was released after the walk); a hold released while the month is
 *   still there has its match's files deleted by the next run. Where the
 *   walk stands is kept in kv-core (`ret:media`, a field per partition), so
 *   a run that stopped carries on where it was; the field goes once its
 *   partition is dropped and its held files are gone. The walk covers every
 *   partition the drop may take within {@link RETENTION_LEAD_MS}, and the
 *   expiring partitions are read again after it, so a month that expires
 *   while the job runs is never dropped before its files. The drop runs
 *   only in a run whose walk reached the end of every one of them: a store
 *   failure (or a lease lost) leaves every month in place for the next run,
 *   and a walk past its time budget ({@link RETENTION_BUDGET_MS}) saves its
 *   place for the job's continuation.
 * - Right before the drop, in a run whose walk is complete, the holds are
 *   read again: a match a hold keeps now whose files the walk deleted
 *   before it was held (its rows stay, its files are gone) is logged as an
 *   error, every run while the month is there (partition, match ids). A
 *   month walked under a shorter retention that no longer expires (the
 *   retention was lengthened; `partition_drop_expired()` reads the current
 *   one and keeps it) is logged as an error every run too: its files are
 *   gone, its rows stay.
 * - Without a media store nothing can delete the files: every run logs an
 *   error ("media store missing") and the months still drop.
 * - After the drops, the held files of a dropped month are deleted: the
 *   months marked dropped in `ret:media`, and, in a run that is not a
 *   continuation, every `ret:media:held:*` set whose month is gone though
 *   `ret:media` has no field for it (SCAN, never KEYS).
 * - Calls older than the messages' retention (by their id's time) are
 *   deleted {@link CALLS_CHUNK} a statement, except those of a conversation
 *   a hold names, or one of whose members it names (the unmatch purge's
 *   rule).
 *
 * No object key and no message is logged: counts, partition names and match
 * ids only.
 */

export const RETENTION_CHUNK = 1_000;
export const RETENTION_DELETE_CONCURRENCY = 16;
export const RETENTION_LEAD_MS = 10 * 60_000;
/** A run walks media this long at most; then it saves its place and the job carries on a minute later. */
export const RETENTION_BUDGET_MS = 5 * 60_000;
export const CALLS_CHUNK = 1_000;
/** Rounds of "read the expiring partitions, walk the new ones" before the run gives up the drop for this time. */
const SWEEP_ROUNDS = 3;
/** Members read or deleted per round of a held set. */
const HELD_PAGE = RETENTION_CHUNK;
/** Keys a SCAN round of the held sets looks at. */
const SCAN_COUNT = 1_000;
const PARTITION_NAME = /^[a-z][a-z0-9_]{0,62}$/;

const BIGINT = /^-?[0-9]{1,20}$/;
const stateSchema = z.object({
  after: z.string().regex(BIGINT).nullable(),
  done: z.boolean(),
  held: z.array(z.string().regex(BIGINT)),
  dropped: z.literal(true).optional(),
});
export type MediaSweepState = z.infer<typeof stateSchema>;

const FRESH: MediaSweepState = { after: null, done: false, held: [] };

export interface MediaSweepResult {
  /** Every partition the drop may take was walked to its end (its files deleted, a held match's kept). */
  ready: boolean;
  /** Expiring partitions seen. */
  partitions: number;
  /** Objects deleted (or already gone). */
  objects: number;
  /** The walk stopped at its time budget, its place saved: the job is to carry on. */
  more: boolean;
  /**
   * When ready with a media store: the expiring partitions walked to their end. The drop takes no partition
   * outside it (the retention may have been shortened after the walk read the expiring months).
   */
  walked?: ReadonlySet<string>;
}

export interface SweepLease {
  key: string;
  holder: string;
  ttlMs: number;
}

export interface MediaSweepOptions {
  /** The walk's time budget (default {@link RETENTION_BUDGET_MS}); at least one chunk is walked. */
  budgetMs?: number | undefined;
  now?: (() => number) | undefined;
}

type Pair = readonly [string, string];

/** Deletes the objects of these `[matchId, mediaId]` pairs, a batch at a time; a failure throws. Returns how many. */
async function deleteObjects(media: MediaStore, pairs: readonly Pair[]): Promise<number> {
  const keys = [...new Set(pairs.map(([matchId, mediaId]) => chatMediaKey(matchId, mediaId)))];
  for (let i = 0; i < keys.length; i += RETENTION_DELETE_CONCURRENCY) {
    await Promise.all(keys.slice(i, i + RETENTION_DELETE_CONCURRENCY).map((key) => media.storage.deleteObject(media.privateBucket, key)));
  }
  return keys.length;
}

const memberOf = ([matchId, mediaId]: Pair): string => `${matchId}:${mediaId}`;

function pairOf(member: string): Pair | null {
  const [matchId, mediaId, extra] = member.split(':');
  if (extra !== undefined || !matchId || !mediaId || !BIGINT.test(matchId) || !BIGINT.test(mediaId)) return null;
  return [matchId, mediaId];
}

function parseState(raw: string | undefined): MediaSweepState | null {
  if (raw === undefined) return null;
  try {
    const parsed = stateSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Deletes the files of every messages partition the drop may take, unless
 * done before; `ready` when all of them were walked to their end. A store
 * or database failure throws (the caller keeps every month).
 */
export async function sweepExpiringMedia(context: JobContext, lease: SweepLease, options: MediaSweepOptions = {}): Promise<MediaSweepResult> {
  const { services, redis, log } = context;
  const media = services.media;
  const result: MediaSweepResult = { ready: true, partitions: 0, objects: 0, more: false };
  if (!media) {
    log.error('retention: media store missing; expiring messages months are dropped without their chat files deleted');
    return result;
  }
  const now = options.now ?? Date.now;
  const budgetMs = options.budgetMs ?? RETENTION_BUDGET_MS;
  const started = now();
  const spent = () => now() - started >= budgetMs;
  const stateKey = services.keys.retentionMedia();
  let states: Map<string, MediaSweepState> | null = null;
  const save = async (name: string, state: MediaSweepState) => {
    states?.set(name, state);
    await redis.hset(stateKey, name, JSON.stringify(state));
  };
  const keep = () => renewLease(redis, lease.key, lease.holder, lease.ttlMs);

  for (let round = 0; round < SWEEP_ROUNDS; round += 1) {
    const parts = await expiringPartitions(services.pg, 'messages', RETENTION_LEAD_MS);
    result.partitions = parts.length;
    if (states === null) {
      const raw = await redis.hgetall(stateKey);
      await reportOutgrownMonths(context, parts, raw);
      if (parts.length === 0) return { ...result, walked: new Set<string>() };
      // A field of a partition gone and made again (it cannot be, but the walk must not trust it) starts afresh.
      states = new Map(
        parts.map((p) => {
          const state = parseState(raw[p.name]);
          return [p.name, state && !state.dropped ? state : FRESH];
        }),
      );
      // Once a run: the files of held matches whose hold was released since their month was walked.
      for (const part of parts) {
        const state = states.get(part.name)!;
        if (!state.done || state.held.length === 0) continue;
        result.objects += await releasedMedia(context, media, part, state, save);
        if (!(await keep())) return { ...result, ready: false };
      }
    }
    if (parts.length === 0) return { ...result, walked: new Set<string>() };
    const todo = parts.filter((p) => !(states!.get(p.name) ?? FRESH).done);
    if (todo.length === 0) {
      await reportLateHolds(context, parts);
      return { ...result, walked: new Set(parts.map((p) => p.name)) };
    }
    for (const part of todo) {
      const walked = await walkPartition(context, media, part, states.get(part.name) ?? FRESH, save, keep, spent);
      result.objects += walked.objects;
      log.info({ partition: part.name, objects: walked.objects, held: walked.held, done: walked.done }, 'retention: chat media of an expiring month deleted');
      if (!walked.done) return { ...result, ready: false, more: walked.budget };
    }
  }
  return { ...result, ready: false };
}

/**
 * The months in `ret:media` that were walked (some of their files deleted)
 * but are no longer expiring and are still there: the retention was
 * lengthened after their walk. The drop keeps them (it reads the current
 * retention); their files are gone. One error line a run.
 */
async function reportOutgrownMonths(context: JobContext, parts: readonly PartitionBounds[], raw: Record<string, string>): Promise<void> {
  const expiring = new Set(parts.map((p) => p.name));
  const walked = Object.entries(raw)
    .filter(([name, value]) => {
      if (expiring.has(name)) return false;
      const state = parseState(value);
      return state !== null && !state.dropped && (state.done || state.after !== null);
    })
    .map(([name]) => name);
  if (walked.length === 0) return;
  const still = await existingPartitions(context.services.pg, walked);
  if (still.length === 0) return;
  context.log.error(
    { partitions: still.sort() },
    'retention: messages months whose chat files were deleted no longer expire (the retention was lengthened); their rows are kept without those files',
  );
}

/**
 * Right before the drop: the matches a hold keeps now whose files in an
 * expiring month were deleted by the walk (the month has more of their
 * media ids than its held set records: the hold came after the walk met
 * them). Their rows are kept with the month; their files are gone. One
 * error line a run (partition names and match ids).
 */
async function reportLateHolds(context: JobContext, parts: readonly PartitionBounds[]): Promise<void> {
  const { services, redis } = context;
  const late: { partition: string; matchIds: string[] }[] = [];
  for (const part of parts) {
    const counts = await heldMediaCounts(services.pg, { lo: part.lo, hi: part.hi });
    if (counts.length === 0) continue;
    const members = new Set<string>();
    let cursor = '0';
    do {
      const [next, page] = await redis.sscan(services.keys.retentionMediaHeld(part.name), cursor, 'COUNT', HELD_PAGE);
      cursor = next;
      for (const member of page) members.add(member);
    } while (cursor !== '0');
    const recorded = new Map<string, number>();
    for (const member of members) {
      const pair = pairOf(member);
      if (pair) recorded.set(pair[0], (recorded.get(pair[0]) ?? 0) + 1);
    }
    const matchIds = counts.filter((c) => (recorded.get(c.matchId) ?? 0) < c.media).map((c) => c.matchId);
    if (matchIds.length > 0) late.push({ partition: part.name, matchIds });
  }
  if (late.length === 0) return;
  context.log.error(
    { partitions: late, matches: late.reduce((n, p) => n + p.matchIds.length, 0) },
    'retention: matches held after the walk deleted their chat files; their rows are kept without those files',
  );
}

async function walkPartition(
  context: JobContext,
  media: MediaStore,
  part: PartitionBounds,
  start: MediaSweepState,
  save: (name: string, state: MediaSweepState) => Promise<void>,
  keep: () => Promise<boolean>,
  spent: () => boolean,
): Promise<{ done: boolean; objects: number; held: number; budget: boolean }> {
  const heldKey = context.services.keys.retentionMediaHeld(part.name);
  let state = start;
  let objects = 0;
  while (!state.done) {
    const chunk = await expiredMediaChunk(context.services.pg, { lo: part.lo, hi: part.hi, after: state.after, limit: RETENTION_CHUNK });
    objects += await deleteObjects(media, chunk.objects);
    // The held files, kept until the month is dropped (a walk of the chunk again adds nothing new).
    if (chunk.heldObjects.length > 0) await context.redis.sadd(heldKey, ...chunk.heldObjects.map(memberOf));
    state = {
      after: chunk.last ?? state.after,
      done: chunk.rows < RETENTION_CHUNK,
      held: [...new Set([...state.held, ...chunk.held])],
    };
    // Only after its files are gone: a stop before this walks the chunk again.
    await save(part.name, state);
    if (state.done) break;
    if (spent()) return { done: false, objects, held: state.held.length, budget: true };
    if (!(await keep())) return { done: false, objects, held: state.held.length, budget: false };
  }
  return { done: true, objects, held: state.held.length, budget: false };
}

async function releasedMedia(
  context: JobContext,
  media: MediaStore,
  part: PartitionBounds,
  state: MediaSweepState,
  save: (name: string, state: MediaSweepState) => Promise<void>,
): Promise<number> {
  const still = await heldForMedia(context.services.pg, state.held);
  const released = state.held.filter((matchId) => !still.includes(matchId));
  const heldKey = context.services.keys.retentionMediaHeld(part.name);
  let objects = 0;
  for (const matchId of released) {
    let after: string | null = null;
    for (;;) {
      const chunk: { last: string | null; rows: number; media: string[] } = await matchMediaChunk(context.services.pg, {
        matchId,
        lo: part.lo,
        hi: part.hi,
        after,
        limit: RETENTION_CHUNK,
      });
      const pairs = chunk.media.map((mediaId) => [matchId, mediaId] as const);
      objects += await deleteObjects(media, pairs);
      if (pairs.length > 0) await context.redis.srem(heldKey, ...pairs.map(memberOf));
      if (chunk.rows < RETENTION_CHUNK || chunk.last === null) break;
      after = chunk.last;
    }
  }
  if (released.length > 0) {
    await save(part.name, { ...state, held: still });
    context.log.info({ partition: part.name, released: released.length, objects }, 'retention: chat media of released holds deleted');
  }
  return objects;
}


/**
 * After the drops: the partitions dropped now (`dropped`), and any walked
 * partition that is gone without being marked (a run stopped between its
 * drop and the mark), are marked dropped in `ret:media`; with `scan`, so is
 * every held set (`ret:media:held:<partition>`, found by SCAN with a count)
 * whose partition is gone though `ret:media` has no field for it (the hash
 * was lost). Then the held files of every partition marked dropped are
 * deleted through the store, a page at a time (each page's members removed
 * once its files are gone), and its set and field go. A store failure
 * throws and keeps what is left for the next run. Returns the objects
 * deleted.
 */
export async function settleDroppedMedia(context: JobContext, dropped: readonly string[], options: { scan?: boolean } = {}): Promise<number> {
  const { services, redis, log } = context;
  const media = services.media;
  if (!media) return 0;
  const stateKey = services.keys.retentionMedia();
  const raw = await redis.hgetall(stateKey);
  const names = Object.keys(raw);
  const orphans = options.scan ? (await heldSetPartitions(context)).filter((name) => raw[name] === undefined) : [];
  if (names.length === 0 && orphans.length === 0) return 0;
  const states = new Map(names.map((name) => [name, parseState(raw[name]) ?? FRESH] as const));
  const justDropped = new Set(dropped);
  const unsure = [...names.filter((name) => !states.get(name)!.dropped), ...orphans].filter((name) => !justDropped.has(name));
  const stillThere = new Set(unsure.length > 0 ? await existingPartitions(services.pg, unsure) : []);
  for (const name of [...names, ...orphans]) {
    const state = states.get(name) ?? FRESH;
    if (state.dropped || stillThere.has(name)) continue;
    const marked: MediaSweepState = { ...state, dropped: true };
    states.set(name, marked);
    await redis.hset(stateKey, name, JSON.stringify(marked));
  }
  let objects = 0;
  for (const [name, state] of states) {
    if (!state.dropped) continue;
    const heldKey = services.keys.retentionMediaHeld(name);
    let deleted = 0;
    for (;;) {
      const members = await redis.srandmember(heldKey, HELD_PAGE);
      if (members.length === 0) break;
      const pairs = members.map(pairOf).filter((pair): pair is Pair => pair !== null);
      deleted += await deleteObjects(media, pairs);
      await redis.srem(heldKey, ...members);
    }
    await redis.del(heldKey);
    await redis.hdel(stateKey, name);
    objects += deleted;
    if (deleted > 0) log.info({ partition: name, objects: deleted }, 'retention: chat media a hold kept deleted after its month was dropped');
  }
  return objects;
}

/** The partitions that have a held set in kv-core (SCAN with a count over `ret:media:held:*`, never KEYS). */
async function heldSetPartitions(context: JobContext): Promise<string[]> {
  const { redis, services } = context;
  const pattern = services.keys.retentionMediaHeldPattern();
  const base = pattern.slice(0, -1);
  const found = new Set<string>();
  let cursor = '0';
  do {
    const [next, page] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', SCAN_COUNT);
    cursor = next;
    for (const key of page) {
      const name = key.slice(base.length);
      if (key.startsWith(base) && PARTITION_NAME.test(name)) found.add(name);
    }
  } while (cursor !== '0');
  return [...found].sort();
}

/** Deletes the calls older than the messages' retention, a chunk a statement; returns how many went. */
export async function deleteExpiredCallRows(context: JobContext): Promise<number> {
  let deleted = 0;
  for (;;) {
    const n = await deleteExpiredCalls(context.services.pg, CALLS_CHUNK);
    deleted += n;
    if (n < CALLS_CHUNK) break;
  }
  if (deleted > 0) context.log.info({ deleted }, 'retention: expired calls deleted');
  return deleted;
}
