import { clearUnsentBody, flushReadPointers, isTransientDatabaseError, withTransaction, writeLikeNotes } from '@app/db';
import { idTime, realtimeEnvelope, userChannel, wireTime } from '@app/shared';
import {
  cautionOf,
  chatJobNames,
  chatKeys,
  chatMediaKey,
  chatMediaKeys,
  holdDirectWrites,
  KIND,
  noteMessage,
  readFlushDone,
  readWatermark,
  releaseDirectWrites,
  takeReadFlushChunk,
  unsendClearJobSchema,
  viewOnceJobNames,
} from '@app/shared/server';
import { DelayedError, type Job } from 'bullmq';
import { z } from 'zod';
import { deckSettingsOf } from '../deck/settings.js';
import { takeLease } from '../lease.js';
import { evidenceMediaPurgeJob, mediaOrphanJob, mediaPurgeJob, type MediaOrphanResult, type MediaPurgeResult } from './chatMedia.js';
import { NUDGE_SWEEP_EVERY_MS, nudgeSweepJob, type NudgeSweepResult } from './nudge.js';
import type { JobContext, QueueDefinition } from './types.js';
import { viewOnceClearJob, viewOnceOpenedJob, viewOnceSweepJob, type ViewOnceClearResult, type ViewOnceOpenedResult, type ViewOnceSweepResult } from './viewOnce.js';

/**
 * Chat jobs (queue `chat`).
 *
 * `read-flush` (every minute, under a lease never released early): the
 * conversations whose read pointers moved (`rp:dirty`, moved a chunk at a
 * time into `rp:flushing`) and their pointers (`rp:<m>`) written with one
 * UPDATE per chunk (`matches_flush_read()`: only forward, only rows that
 * move), then taken out of `rp:flushing`. However many receipts a
 * conversation got in the minute, it costs one row of one statement. A chunk
 * that cannot be written, or whose run died before it was written, stays in
 * `rp:flushing`, and the next run writes it first.
 *
 * `unsend-clear`: the body of a taken-back message is removed once the
 * window in which a report may still copy it is over (flag 8), and the list
 * preview with it when it was the newest. While a legal hold names the
 * conversation or either person, the body stays in PostgreSQL (the preview
 * still goes: the other person never sees it again) and the job looks again
 * a day later, until the hold is released. A message hidden by moderation
 * (flag 2) keeps its body and its file for the moderators (the preview
 * still goes), as the daily sweep leaves it; a file that stays (hidden or
 * held) keeps its withdrawal mark without an expiry, so its link stays
 * refused to both members. A voice message's recording is
 * deleted with its body (a retry deletes it again: it is named whether the
 * body was cleared now or before).
 *
 * `like-notes`: the first lines of a new
 * conversation, each like's comment as a like note. The second like's
 * comment comes with the job; the first like is read from `likes`, so the
 * job waits until `wb:like`'s watermark has passed the second like (every
 * like before it is then in PostgreSQL), checking again every two seconds.
 * The notes' ids are minted by each try right before its write and held in
 * `wb:msg:direct` until it is done: the history's sync cursor never passes
 * a note that is not durable yet, and a try that runs minutes after the
 * match (the wait, a retry) never writes ids below a cursor a client
 * already holds. One transaction writes the notes once (an earlier try
 * that committed leaves them, and they are what this one finds); the notes
 * are published to both people (`message`) by the try that wrote them, or
 * again by a later try whose earlier one may have died before its publish
 * (a retry, a run BullMQ took back from a worker that stalled or was
 * killed, a try that waited for PostgreSQL). A replayed job writes and
 * publishes nothing (a note whose publish failed reaches the apps with the
 * conversation's history). PostgreSQL unreachable delays the job without
 * using an attempt, however long it lasts.
 *
 * `nudge-sweep` (every 5 minutes, under a lease): the reminders of quiet
 * turns that are due (`queues/nudge.ts`).
 */

export const CHAT_QUEUE = 'chat';
/** A note job gives up waiting for the watermark after this long and writes what it can find. */
export const NOTES_MAX_WAIT_MS = 10 * 60_000;
const RECHECK_MS = 2_000;
/** How long a note job waits for PostgreSQL to come back before it tries again. */
export const NOTES_DATABASE_WAIT_MS = 5_000;

const ID = z.string().regex(/^[1-9][0-9]{0,18}$/);

export const likeNotesJobSchema = z.object({
  matchId: ID,
  lo: ID,
  hi: ID,
  actorId: ID,
  targetId: ID,
  /** Ids minted when the match was made (older producers); unused: each try mints the ids it writes. */
  noteIds: z.tuple([ID, ID]).optional(),
  likeId: ID,
  itemRef: ID.nullable(),
  comment: z.string().min(1).max(300).nullable(),
  queuedAtMs: z.number().int().nonnegative(),
  /** An earlier try reached its write (it may have committed): this one publishes what it finds. */
  tried: z.boolean().optional(),
});
export type LikeNotesJob = z.infer<typeof likeNotesJobSchema>;

export type LikeNotesResult = { outcome: 'written'; notes: number; waitedMs: number };

export async function likeNotesJob(job: Job, context: JobContext, now: () => number = Date.now): Promise<LikeNotesResult> {
  const { services, redis, log } = context;
  const data = likeNotesJobSchema.parse(job.data);
  const waited = now() - data.queuedAtMs;
  const watermark = await readWatermark(redis, services.keys, 'like');
  if ((watermark === null || watermark <= BigInt(data.likeId)) && waited < NOTES_MAX_WAIT_MS) {
    if (!context.token) throw new Error('a delayed retry needs the job token');
    await job.moveToDelayed(now() + RECHECK_MS, context.token);
    throw new DelayedError();
  }
  if (waited >= NOTES_MAX_WAIT_MS) log.warn({ matchId: data.matchId }, 'like notes: the like stream is not durable yet; writing what is in PostgreSQL');
  const settings = await deckSettingsOf(services, redis, log).get();
  // Minted now and held until written: above every sync cursor handed out so far, and none passes them before they are durable.
  const noteIds: [string, string] = [services.ids.nextId(), services.ids.nextId()];
  await holdDirectWrites(redis, services.keys, noteIds);
  let write;
  try {
    write = await withTransaction(services.pg, (tx) =>
      writeLikeNotes(tx, {
        matchId: data.matchId,
        actorId: data.actorId,
        targetId: data.targetId,
        noteIds,
        itemRef: data.itemRef,
        comment: data.comment,
        windowDays: settings.likesWindowDays,
      }),
    );
  } catch (error) {
    if (!isTransientDatabaseError(error)) throw error;
    // PostgreSQL away (or gone after a commit it may have made): wait for it without using an attempt; the next
    // try publishes what it finds.
    log.warn({ err: error, matchId: data.matchId }, 'like notes: PostgreSQL not reachable; trying again later');
    if (!context.token) throw error;
    await job.updateData({ ...data, tried: true });
    await job.moveToDelayed(now() + NOTES_DATABASE_WAIT_MS, context.token);
    throw new DelayedError();
  } finally {
    // Durable, or not written at all (a retry mints new ids).
    await releaseDirectWrites(redis, services.keys, noteIds).catch((error: unknown) => log.warn({ err: error, matchId: data.matchId }, 'like notes: hold not released (it runs out)'));
  }
  // Notes this try found already written are published when an earlier try may have died before it published
  // them: a retry, a run taken back from a stalled worker (BullMQ does not count it as an attempt), a try after a
  // wait for PostgreSQL. A replay (a fresh job of the same match) publishes nothing.
  const earlier = job.attemptsMade > 0 || (job.stalledCounter ?? 0) > 0 || data.tried === true;
  const notes = write.written || earlier ? write.notes : [];
  const ordered = notes.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
  for (const note of ordered) {
    // The list shows the note as the conversation's newest line, unread for the person it was written to.
    await noteMessage(redis, services.keys, {
      message: { id: note.id, matchId: data.matchId, senderId: note.senderId, refId: note.refId, kind: KIND.likeNote, flags: 0, body: note.body },
      lo: data.lo,
      hi: data.hi,
      unreadFor: note.senderId === data.lo ? 'hi' : 'lo',
    }).catch((error: unknown) => log.warn({ err: error, matchId: data.matchId }, 'like notes: list state not updated'));
  }
  if (ordered.length > 0 && services.realtime) {
    const channels = [data.lo, data.hi].map((id) => userChannel(services.publicIds.user.encode(id)));
    for (const note of ordered) {
      // The note's caution from its body's patterns (no banned terms here; a read adds them).
      const caution = cautionOf({ kind: KIND.likeNote, flags: 0, body: note.body });
      const envelope = realtimeEnvelope('message', note.id, idTime(note.id), {
        id: note.id,
        conversationId: data.matchId,
        senderId: services.publicIds.user.encode(note.senderId),
        kind: 'like_note',
        body: note.body,
        ...(note.refId ? { refId: note.refId } : {}),
        ...(caution ? { caution } : {}),
        at: wireTime(idTime(note.id)),
      });
      // A replay writes nothing, so it would publish nothing either: a failed publish is left to the history read.
      await services.realtime.broadcast(channels, envelope).catch((error: unknown) => log.warn({ err: error, matchId: data.matchId }, 'like notes: not published'));
    }
  }
  return { outcome: 'written', notes: notes.length, waitedMs: waited };
}

export const READ_FLUSH_EVERY_MS = 60_000;
/** Conversations per flush statement. */
export const READ_FLUSH_CHUNK = 5_000;

export interface ReadFlushResult {
  leased: boolean;
  conversations: number;
  written: number;
  statements: number;
}

export async function readFlushJob(context: JobContext): Promise<ReadFlushResult> {
  const { services, redis, log } = context;
  const result: ReadFlushResult = { leased: false, conversations: 0, written: 0, statements: 0 };
  if (!(await takeLease(redis, services.keys.jobLease('chat-read-flush'), READ_FLUSH_EVERY_MS - 5_000, context.config.workerId))) return result;
  result.leased = true;
  const c = chatKeys(services.keys);
  for (;;) {
    // Nothing leaves rp:flushing before its pointers are written: a run that dies here loses nothing.
    const { left, ids } = await takeReadFlushChunk(redis, services.keys, READ_FLUSH_CHUNK);
    if (ids.length === 0) break;
    const matchIds = ids.filter((id) => /^[1-9][0-9]{0,18}$/.test(id));
    const pipeline = redis.pipeline();
    for (const id of matchIds) pipeline.hmget(c.readPointers(id), 'lo', 'hi');
    const replies = matchIds.length > 0 ? ((await pipeline.exec()) ?? []) : [];
    const pointers = matchIds
      .map((matchId, i) => {
        const [lo, hi] = ((replies[i]?.[1] ?? []) as (string | null)[]).map((v) => (v && /^[0-9]{1,19}$/.test(v) ? v : '0'));
        return { matchId, lo: lo ?? '0', hi: hi ?? '0' };
      })
      .filter((p) => p.lo !== '0' || p.hi !== '0');
    if (pointers.length > 0) {
      // On a failure the chunk stays in rp:flushing (its pointers are still in rp:<m>): the next run writes it first.
      result.written += await flushReadPointers(services.pg, pointers);
      result.statements += 1;
      result.conversations += pointers.length;
    }
    await readFlushDone(redis, services.keys, ids);
    if (!left && ids.length < READ_FLUSH_CHUNK) break;
  }
  if (result.conversations > 0) log.info(result, 'read flush: done');
  return result;
}

export type UnsendClearResult = { outcome: 'cleared' | 'nothing'; recording?: 'deleted' | 'no_store' };

/** A body kept for a legal hold is looked at again this often. */
export const UNSEND_HOLD_RECHECK_MS = 24 * 3_600_000;

export async function unsendClearJob(job: Job, context: JobContext, now: () => number = Date.now): Promise<UnsendClearResult> {
  const { services, redis } = context;
  const data = unsendClearJobSchema.parse(job.data);
  const { outcome, mediaId, keptMediaId } = await clearUnsentBody(services.pg, data.matchId, data.targetId, data.senderId);
  // The list's preview of that message goes with it (held or not: it was taken back).
  const last = chatKeys(services.keys).lastMessage(data.matchId);
  if ((await redis.hget(last, 'id')) === data.targetId) await redis.hset(last, 'p', '');
  // A file that stays (hidden by moderation, or held) stays refused to both members: the send's withdrawal mark
  // would lapse, so it is kept without an expiry.
  if (keptMediaId !== null) await redis.set(chatMediaKeys(services.keys).withdrawn(keptMediaId), '1');
  if (outcome === 'held') {
    if (!context.token) throw new Error('a delayed retry needs the job token');
    await job.moveToDelayed(now() + UNSEND_HOLD_RECHECK_MS, context.token);
    throw new DelayedError();
  }
  if (mediaId === null) return { outcome };
  const media = services.media;
  if (!media) return { outcome, recording: 'no_store' };
  // A failure throws: the retry finds the body cleared and the recording still named.
  await media.storage.deleteObject(media.privateBucket, chatMediaKey(data.matchId, mediaId));
  return { outcome, recording: 'deleted' };
}

export const chatQueue: QueueDefinition<
  unknown,
  | LikeNotesResult
  | ReadFlushResult
  | UnsendClearResult
  | MediaOrphanResult
  | MediaPurgeResult
  | ViewOnceOpenedResult
  | ViewOnceClearResult
  | ViewOnceSweepResult
  | NudgeSweepResult
> = {
  name: CHAT_QUEUE,
  schedules: [
    { id: chatJobNames.readFlush, name: chatJobNames.readFlush, repeat: { every: READ_FLUSH_EVERY_MS }, opts: { attempts: 1 } },
    // View-once photos nobody opened in time.
    {
      id: viewOnceJobNames.sweep,
      name: viewOnceJobNames.sweep,
      repeat: { pattern: '53 3 * * *', tz: 'UTC' },
      opts: { attempts: 3, backoff: { type: 'exponential', delay: 10 * 60_000 } },
    },
    // Reminders of quiet turns (`queues/nudge.ts`), under a lease.
    { id: 'nudge-sweep', name: 'nudge-sweep', repeat: { every: NUDGE_SWEEP_EVERY_MS }, opts: { attempts: 1 } },
  ],
  async process(job, context) {
    switch (job.name) {
      case 'like-notes':
        return likeNotesJob(job, context);
      case 'read-flush':
        return readFlushJob(context);
      case 'unsend-clear':
        return unsendClearJob(job, context);
      case 'media-orphan':
        return mediaOrphanJob(job, context);
      case 'media-purge':
        return mediaPurgeJob(job, context);
      case 'evidence-media-purge':
        return evidenceMediaPurgeJob(job, context);
      case 'view-once':
        return viewOnceOpenedJob(job, context);
      case 'view-once-clear':
        return viewOnceClearJob(job, context);
      case 'view-once-sweep':
        return viewOnceSweepJob(context);
      case 'nudge-sweep':
        return nudgeSweepJob(context);
      default:
        throw new Error(`the chat queue has no job named "${job.name}"`);
    }
  },
};
