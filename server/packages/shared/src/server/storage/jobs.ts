import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { storageWalkModes } from '../../api/adminStorage.js';
import { jobId } from '../queues.js';

/**
 * The storage jobs other processes add, as they add them and as the worker
 * reads them (queues `storage` and `storage-ctl`):
 *
 * - `storage/copy` (`copy.<m>.<photoId>.<ver>.<origin>`): one photo version to
 *   one member. Origin `p` from `photo/process`; `a<ms>` after a moderation
 *   approval, delayed 6 minutes (past a delete batch's 5-minute lease and its
 *   2-minute run); `r<ms>` from a re-copy request.
 * - `storage/delete` (`delete.<m>.<minute>`): a wake of a member's delete
 *   chain, delayed to the minute its earliest target is due (one id per
 *   minute, so a kept job never swallows a later wake).
 * - `storage/walk` (`walk.<m>.<walkId>.<n>`): a walk run; the API adds run 0
 *   of a sync walk (turn-on, resync) or of an empty walk (remove, after the
 *   10-minute grace).
 * - `storage-ctl/test` (`test.<m>.<ms>`) and `storage-ctl/mark`
 *   (`mark.<m>.<ms>`): the panel's Test and "Write a new mark".
 *
 * Every job is idempotent on its own: a copy finds the object present, a
 * wake finds nothing due, a superseded walk stops.
 */

export const STORAGE_QUEUE = 'storage' as const;
export const STORAGE_CTL_QUEUE = 'storage-ctl' as const;

const memberId = z.number().int().min(0).max(32_767);
const id = z.string().regex(/^[1-9][0-9]{0,18}$/);
const walkIdSchema = z.string().regex(/^[0-9a-z]{6,24}$/);

/** Where a copy job came from: process, approval, re-copy. */
export const storageCopyOrigins = ['p', 'a', 'r'] as const;

export const storageCopyDataSchema = z.object({
  memberId,
  photoId: id,
  blobVer: z.number().int().min(1).max(32_767),
  origin: z.enum(storageCopyOrigins),
});
export type StorageCopyData = z.infer<typeof storageCopyDataSchema>;

export const storageDeleteWakeDataSchema = z.object({
  memberId,
  /** The weekly retry of an abandoned member (its deletes are attempted only then). */
  weekly: z.boolean().optional(),
});
export type StorageDeleteWakeData = z.infer<typeof storageDeleteWakeDataSchema>;

/** Why a walk was asked for (the run's own record; the card shows the mode). */
export const storageWalkReasons = ['turn_on', 'resync', 'remove', 'tick', 'monthly', 'weekly', 'mark'] as const;

export const storageWalkDataSchema = z.object({
  memberId,
  walkId: walkIdSchema,
  mode: z.enum(storageWalkModes),
  reason: z.enum(storageWalkReasons),
  /** The run's number within the walk (each run re-arms the next). */
  run: z.number().int().min(0).max(1_000_000).default(0),
  /** What the run before handed on (the worker's own: cursor and counts), so a run reads no state of its own. */
  carry: z.record(z.string(), z.unknown()).optional(),
  /**
   * The pool rev the walk was asked for under (the API's turn-on or resync, the tick's read): a run whose view is
   * older and does not show the member as the walk needs it reads the pool again before it stops. Absent from jobs
   * added before this field existed.
   */
  rev: z.number().int().nonnegative().optional(),
});
export type StorageWalkData = z.infer<typeof storageWalkDataSchema>;

export const storageTestDataSchema = z.object({ memberId, requestedAtMs: z.number().int().nonnegative() });
export type StorageTestData = z.infer<typeof storageTestDataSchema>;

/**
 * "Write a new mark" (`reset`, after `mark_missing`), or the deployment
 * store's mark body rewritten after the owner confirmed that a retired store
 * was the same store under another spelling (`same_store`, member 0).
 */
export const storageMarkDataSchema = z.object({
  memberId,
  reason: z.enum(['reset', 'same_store']),
  requestedAtMs: z.number().int().nonnegative(),
  /** The settings version the request was made under (the job refuses another: `credentials_changed`). */
  settingsVersion: z.string().max(64).optional(),
});
export type StorageMarkData = z.infer<typeof storageMarkDataSchema>;

/** The worker's own jobs: a fan-out of one photo version, a re-copy wake, a check or sweep of one member, a scheduler's part. */
export const storageFanoutDataSchema = z.object({ photoId: id, blobVer: z.number().int().min(1).max(32_767) });
export type StorageFanoutData = z.infer<typeof storageFanoutDataSchema>;
export const storageMemberDataSchema = z.object({
  memberId,
  run: z.number().int().min(0).max(10_000).default(0),
  /** The primary's held check carried over runs: the last head seen, the start, and the counts so far. */
  held: z
    .object({
      after: z.string().regex(/^[0-9]{1,19}$/).nullable(),
      startedAtMs: z.number().int().positive(),
      missing: z.number().int().min(0),
      restored: z.number().int().min(0),
    })
    .optional(),
});
export type StorageMemberData = z.infer<typeof storageMemberDataSchema>;
export const storageDailyDataSchema = z.object({ part: z.enum(['check', 'sweep']).optional() });
export type StorageDailyData = z.infer<typeof storageDailyDataSchema>;

/** A new walk's id: its start time in base 36 and 6 random characters (sortable, never reused). */
export function newStorageWalkId(nowMs = Date.now()): string {
  const random = BigInt(`0x${randomBytes(4).toString('hex')}`).toString(36).padStart(6, '0').slice(-6);
  return `${nowMs.toString(36)}${random}`;
}

export const storageJobIds = {
  copy: (member: number, photoId: string, blobVer: number, origin: 'p' | { approvedAtMs: number } | { recopyAtMs: number }) =>
    jobId('copy', member, photoId, blobVer, origin === 'p' ? 'p' : 'approvedAtMs' in origin ? `a${origin.approvedAtMs}` : `r${origin.recopyAtMs}`),
  /** A wake for the minute `dueMs` falls in; a chain that ran out of time continues under its own `seq`. */
  deleteWake: (member: number, dueMs: number, seq?: number) =>
    seq === undefined ? jobId('delete', member, Math.floor(dueMs / 60_000)) : jobId('delete', member, Math.floor(dueMs / 60_000), seq),
  walk: (member: number, walkId: string, run = 0) => jobId('walk', member, walkId, run),
  test: (member: number, atMs: number) => jobId('test', member, atMs),
  mark: (member: number, atMs: number) => jobId('mark', member, atMs),
  fanout: (photoId: string, blobVer: number) => jobId('fanout', photoId, blobVer),
  /** A re-copy wake for the minute `atMs` falls in. */
  recopy: (atMs: number) => jobId('recopy', Math.floor(atMs / 60_000)),
  /** A member's daily check or sweep (`day`: yyyymmdd); a sweep re-arms as run n. */
  check: (member: number, day: string, run = 0) => (run === 0 ? jobId('check', member, day) : jobId('check', member, day, run)),
  sweep: (member: number, day: string, run = 0) => (run === 0 ? jobId('sweep', member, day) : jobId('sweep', member, day, run)),
};

/** Attempts and back-off of the jobs added from outside the worker. */
export const storageJobAttempts = {
  /** 6 attempts, exponential from 30 s (D8). */
  copy: { attempts: 6, backoffMs: 30_000 },
  deleteWake: { attempts: 3, backoffMs: 30_000 },
  walk: { attempts: 3, backoffMs: 60_000 },
  /** One run: the owner presses Test again. */
  test: { attempts: 1 },
  mark: { attempts: 1 },
} as const;

/** An approval's copies wait this long: past a delete batch's lease (5 minutes) and its run (2 minutes). */
export const STORAGE_APPROVAL_COPY_DELAY_MS = 6 * 60_000;
/** A ledger target acts this long after the row change (the migration's default `not_before`). */
export const STORAGE_DELETE_GRACE_MS = 10 * 60_000;
