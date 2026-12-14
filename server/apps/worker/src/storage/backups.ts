import { randomUUID } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { storageBackupCopied, storageBackupCopies, storageBackupForget, storageBackupTakes, type StorageBackupCopy } from '@app/db';
import { STORAGE_BACKUP_MAX_BYTES, storageDeleteError, type StorageBackupCode } from '@app/shared';
import {
  STORAGE_GRAMMAR,
  backupFileTime,
  isLocalRead,
  openBackupFile,
  runDeadline,
  storageBackupName,
  type OpenedFileSource,
  type StorageBucket,
  type StorageView,
  type StorageViewMember,
} from '@app/shared/server';
import type { Job } from 'bullmq';
import { releaseLease, renewLease, takeLease } from '../lease.js';
import type { JobContext } from '../queues/types.js';
import { deleteErrorOf, failureCode, storageOf } from './common.js';
import { FtpMemberDriver } from './ftp.js';
import { enterLane, type LaneTicket } from './lanes.js';
import { breakerLets, deleteWithProof, memberGate, ownMarkOf } from './members.js';
import type { StoragePool } from './pool.js';

/**
 * `storage.backups` (every 10 minutes, one run at a time across the workers under its lease): the database backup
 * files pg-backup leaves in `/backups` (read-only here) are copied to every pool member marked for them that is on,
 * and their copies older than BACKUP_KEEP_DAYS are deleted with their proof.
 *
 * - **Leftovers first**: on each member not removed that holds copies, is marked or has pending names, the multipart
 *   uploads in progress of its private bucket are aborted (S3): those a listing under `db/<deployment>/` shows, then
 *   those a listing with each pending name as its exact prefix shows (a store may list nothing for a folder prefix);
 *   a pending name leaves the member's set (`st:bkp:<id>`) once its listing shows none. FTP, `db/.part-*` names last
 *   written more than 6 hours ago are deleted with their proof (by a listing that shows dot names). A failed abort
 *   or delete is tried again at the next run; nothing records upload ids. A member whose pending names cannot be read
 *   is left to the next run.
 * - **Which files**: names of the final form only (`<database>-<yyyymmdd>T<hhmmss>Z.dump.gpg`; pg-backup writes
 *   under a temporary name and renames once the file is whole), regular files, stamped within BACKUP_KEEP_DAYS, not
 *   yet in storage_backup_copies for that member; oldest first, one file at a time, one member at a time. A file
 *   above 50 GiB is skipped (`too_large`, recorded once per file).
 * - **Freshness**: before each file the member is taken from the pool's current view (its driver and settings; a
 *   reload closes old drivers) and read again from the database (on and marked: a new file is started only then);
 *   the lease is renewed before each file, before each row and every minute. The run stops at once when a renewal
 *   answers that the lease is no longer ours, or when renewals have failed since the last good one for the lease's
 *   length less 30 seconds; a passing Valkey error does not stop it. The row is written while the member is on or
 *   off (turned off or unmarked during the upload, its copy is then pruned by age); emptying, removed and abandoned
 *   members refuse it.
 * - **The copy**: the file opened once (its size checked against the listing), streamed in 64 KiB reads through the
 *   member's driver (its guard, breaker, rate and permits as a photo copy; never its slow share): S3
 *   `db/<deployment>/<file>` in the private bucket (its name first added to the member's pending names, else nothing
 *   is sent to it this run, without its fault; one PUT under 16 MiB, else a multipart upload in 16 MiB parts, a part
 *   sent again after a retryable failure, aborted on a failure); FTP `db/<file>` (STOR into `db/.part-<file>`, SIZE,
 *   rename). Then its HEAD or SIZE must answer the local size; only then the pending name goes and the row is written.
 * - **Failures**: a member's failure ends its run: its last attempt and code are recorded and it waits before the
 *   next (2 minutes, doubled per failure in a row, at most 6 hours). A local read error is `local_read`: recorded,
 *   no wait, nothing of the member's hears it. A folder that cannot be listed fails every marked member's attempt
 *   (`other`). Each member's work runs in its own try: one member's error never stops another's.
 * - **The prune**: a member on or off whose copies' stamps are older than BACKUP_KEEP_DAYS deletes them with the
 *   proof of every delete (the own mark at both ends, HEAD 404 or SIZE 550); a row goes only with its proof.
 *
 * Nothing is decrypted or read beyond its bytes; no log line names a file, a key or a place.
 */

export const BACKUPS_EVERY_MS = 10 * 60_000;
/** A run's own time: a large file through a slow store takes long; the lease is renewed meanwhile. */
const RUN_MS = 6 * 3_600_000;
export const BACKUPS_LEASE_MS = 5 * 60_000;
const RENEW_EVERY_MS = 60_000;
/** Renewals failing since the last good one for the lease's length less this stop the run (another worker may take it). */
export const BACKUPS_LEASE_MARGIN_MS = 30_000;
/** How long a run waits for one of a member's permits before it leaves the member to the next run. */
const PERMIT_WAIT_MS = 60_000;
/** The last attempt's record lives this long (the card reads it). */
const ATTEMPT_TTL_MS = 30 * 86_400_000;
/** A member's pending copy names live this long after the last one added. */
const PENDING_TTL_MS = 30 * 86_400_000;
const DAY_MS = 86_400_000;
/** A member whose copy failed waits this long before its next attempt, doubled per failure in a row, up to the most. */
export const BACKUP_RETRY_FIRST_MS = 2 * 60_000;
export const BACKUP_RETRY_MOST_MS = 6 * 3_600_000;
/** An FTP temporary name last written this long ago is a leftover (a STOR that never reached its rename). */
export const BACKUP_LEFTOVER_MS = 6 * 3_600_000;

export interface LocalBackupFile {
  file: string;
  path: string;
  size: number;
  stampMs: number;
}

export interface BackupsResult {
  outcome: 'done' | 'skipped';
  leased?: boolean;
  copied?: number;
  failed?: number;
  pruned?: number;
  pruneFailed?: number;
  /** The run stopped because its lease was lost (answered, or renewals failing for too long). */
  leaseLost?: boolean;
}

/**
 * The backup files in `dir` a run may copy: regular files whose name has the final form, stamped after `cutoffMs`,
 * oldest first. A missing folder holds none.
 */
export async function localBackupFiles(dir: string, cutoffMs: number): Promise<LocalBackupFile[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ENOENT') return [];
    throw error;
  }
  const out: LocalBackupFile[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !STORAGE_GRAMMAR.backupFile.test(entry.name)) continue;
    const stampMs = backupFileTime(entry.name);
    if (stampMs === null || stampMs <= cutoffMs) continue;
    const path = join(dir, entry.name);
    const stat = await lstat(path).catch(() => null);
    if (!stat?.isFile()) continue;
    out.push({ file: entry.name, path, size: stat.size, stampMs });
  }
  return out.sort((a, b) => a.stampMs - b.stampMs || (a.file < b.file ? -1 : 1));
}

/** A failure's code for the card: the pool's error list (`too_large` and `local_read` apart). */
export function backupCodeOf(type: StorageViewMember['type'], error: unknown): StorageBackupCode {
  if (isLocalRead(error)) return 'local_read';
  return storageDeleteError.name(deleteErrorOf(failureCode(type, error)));
}

/** A member's pending copy names (`st:bkp:<id>`: S3 uploads that may still be in progress), or null when Valkey cannot say. */
export async function readPendingNames(pool: StoragePool, memberId: number): Promise<string[] | null> {
  try {
    return await pool.redis.smembers(pool.keys.storageBackupPending(memberId));
  } catch {
    return null;
  }
}

/** Takes names out of a member's pending set (a failure leaves them to the next sweep, which finds them gone). */
export async function forgetPendingNames(pool: StoragePool, memberId: number, names: readonly string[]): Promise<void> {
  if (names.length === 0) return;
  await pool.redis.srem(pool.keys.storageBackupPending(memberId), ...names).catch(() => undefined);
}

/** Adds a name to a member's pending set before its upload starts, renewing the set's life; false when Valkey refused. */
async function addPendingName(pool: StoragePool, memberId: number, name: string): Promise<boolean> {
  const key = pool.keys.storageBackupPending(memberId);
  try {
    const replies = await pool.redis.multi().sadd(key, name).pexpire(key, PENDING_TTL_MS).exec();
    return replies?.every(([error]) => error === null) ?? false;
  } catch {
    return false;
  }
}

/** What a member's attempt record (`st:bk:<id>`) holds besides the card's fields: its wait and the too-large files recorded. */
interface AttemptState {
  /** The member's own failures in a row (the wait doubles with each). */
  fails: number;
  /** No copy is tried before this (epoch ms; 0: none). */
  untilMs: number;
  /** The stamp of the newest file recorded `too_large` (epoch ms; 0: none): older and equal ones are not recorded again. */
  bigMs: number;
}

async function readAttempt(pool: StoragePool, memberId: number): Promise<AttemptState> {
  const empty: Record<string, string> = {};
  const hash = await pool.redis.hgetall(pool.keys.storageBackupAttempt(memberId)).catch(() => empty);
  const n = (value: string | undefined) => {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
  };
  return { fails: n(hash['fails']), untilMs: n(hash['until']), bigMs: n(hash['big']) };
}

/** The wait after the member's `fails`-th failure in a row. */
export function backupRetryMs(fails: number): number {
  return Math.min(BACKUP_RETRY_MOST_MS, BACKUP_RETRY_FIRST_MS * 2 ** Math.max(0, Math.min(fails - 1, 20)));
}

type AttemptOutcome =
  | { ok: true }
  /** The member's failure: counted, and it waits before its next attempt. */
  | { ok: false; code: StorageBackupCode; member: true }
  /** The file's (`local_read`, `too_large`) or the folder's: no wait, nothing of the member's hears it. */
  | { ok: false; code: StorageBackupCode; member: false; bigMs?: number };

/** Writes the member's last attempt (`st:bk:<id>`): when, whether the copy was proven whole, the failure's code, and its wait. */
async function recordAttempt(pool: StoragePool, memberId: number, prior: AttemptState, outcome: AttemptOutcome): Promise<AttemptState> {
  const key = pool.keys.storageBackupAttempt(memberId);
  const now = Date.now();
  const next: AttemptState = { ...prior };
  const multi = pool.redis.multi();
  if (outcome.ok) {
    next.fails = 0;
    next.untilMs = 0;
    multi.hset(key, 'at', String(now), 'ok', '1', 'code', '', 'fails', '0').hdel(key, 'until');
  } else if (outcome.member) {
    next.fails = prior.fails + 1;
    next.untilMs = now + backupRetryMs(next.fails);
    multi.hset(key, 'at', String(now), 'ok', '0', 'code', outcome.code, 'fails', String(next.fails), 'until', String(next.untilMs));
  } else {
    if (outcome.bigMs !== undefined) next.bigMs = Math.max(prior.bigMs, outcome.bigMs);
    multi.hset(key, 'at', String(now), 'ok', '0', 'code', outcome.code, ...(outcome.bigMs !== undefined ? ['big', String(next.bigMs)] : []));
  }
  await multi
    .pexpire(key, ATTEMPT_TTL_MS)
    .exec()
    .catch(() => undefined);
  if (!outcome.ok && outcome.member) await pool.lanes.count(memberId, {}, outcome.code);
  return next;
}

function bucketOf(member: StorageViewMember): StorageBucket {
  return member.kind === 'ftp' ? 'folder' : 'private';
}

/** Whether a member takes new copies in a view: marked, on, of the panel (never the deployment store). */
function takesCopies(view: StorageView, m: StorageViewMember): boolean {
  return m.id !== view.primaryId && m.source === 'panel' && m.backups === true && m.status === 'on';
}

/** Members that take new copies: marked, on, of the panel (never the deployment store). */
export function backupTargets(view: StorageView): StorageViewMember[] {
  return [...view.members.values()].filter((m) => takesCopies(view, m)).sort((a, b) => a.id - b.id);
}

/** Members whose leftovers are cleared at a run's start (when they hold copies, are marked or have pending names): every panel member not removed. */
function leftoverTargets(view: StorageView): StorageViewMember[] {
  return [...view.members.values()].filter((m) => m.id !== view.primaryId && m.source === 'panel' && m.status !== 'removed').sort((a, b) => a.id - b.id);
}

/** Members whose copies are pruned here: on or off, of the panel (an emptied store's go with its empty walk; an abandoned one keeps them). */
function pruneTargets(view: StorageView): StorageViewMember[] {
  return [...view.members.values()].filter((m) => m.id !== view.primaryId && m.source === 'panel' && (m.status === 'on' || m.status === 'off')).sort((a, b) => a.id - b.id);
}

/** Holds a member's permit for the run's work on it, renewed while it lasts; null when none was free in time. */
async function holdPermit(pool: StoragePool, member: StorageViewMember, signal: AbortSignal): Promise<{ ticket: LaneTicket; stop: () => Promise<void> } | null> {
  const ticket = await enterLane(pool.lanes, member.id, member.concurrency, { timeoutMs: PERMIT_WAIT_MS, signal });
  if (ticket === 'slow' || ticket === 'busy') return null;
  const timer = setInterval(() => void ticket.renew().catch(() => undefined), RENEW_EVERY_MS);
  timer.unref?.();
  return {
    ticket,
    stop: async () => {
      clearInterval(timer);
      await ticket.release();
    },
  };
}

/** What a run carries from member to member. */
interface Run {
  context: JobContext;
  pool: StoragePool;
  deadline: { signal: AbortSignal; remaining(): number };
  /** Renews the lease now; false (and the run aborted) once it is lost: answered, or renewals failing for too long. */
  held(): Promise<boolean>;
  /** The lease was lost: nothing more is done. */
  lost: AbortSignal;
}

/** Runs `fire` once after `ms`; answers its cancel. */
export type ScheduleOnce = (ms: number, fire: () => void) => () => void;

const scheduleOnce: ScheduleOnce = (ms, fire) => {
  const timer = setTimeout(fire, ms);
  timer.unref?.();
  return () => clearTimeout(timer);
};

export async function backupsJob(_job: Job, context: JobContext, now: () => number = Date.now, schedule: ScheduleOnce = scheduleOnce): Promise<BackupsResult> {
  const found = storageOf(context);
  if (!found) return { outcome: 'skipped' };
  const { pool, view } = found;
  const leaseKey = context.services.keys.jobLease('storage-backups');
  const holder = `${context.config.workerId}:${randomUUID()}`;
  if (!(await takeLease(context.redis, leaseKey, BACKUPS_LEASE_MS, holder))) return { outcome: 'skipped', leased: false };
  const lost = new AbortController();
  const deadline = runDeadline(RUN_MS, AbortSignal.any([pool.shutdownSignal, lost.signal]));
  const keptFor = BACKUPS_LEASE_MS - BACKUPS_LEASE_MARGIN_MS;
  /** When the lease was last known ours (taken, or a renewal sent then answered ours). */
  let goodAt = now();
  // The run stops at the lease's length less its margin after the last good renewal whether or not a renewal
  // answers meanwhile (the kv client queues commands while it reconnects, so a dropped connection stalls rather
  // than errors): a one-shot timer, re-armed on each good renewal.
  let cancelExpiry = schedule(keptFor, () => lost.abort());
  const held = async (): Promise<boolean> => {
    if (lost.signal.aborted) return false;
    const sentAt = now();
    let kept: boolean;
    try {
      kept = await renewLease(context.redis, leaseKey, holder, BACKUPS_LEASE_MS);
    } catch {
      // A passing Valkey error: still ours while the last good renewal is younger than the lease less its margin.
      if (!lost.signal.aborted && now() - goodAt < keptFor) return true;
      lost.abort();
      return false;
    }
    // Answered not ours, or the timer ran out while the renewal waited: the run stops.
    if (!kept || lost.signal.aborted) {
      lost.abort();
      return false;
    }
    // Renewals can overlap (the interval's and a file's): the latest sent sets the lease's new end.
    if (sentAt >= goodAt) {
      goodAt = sentAt;
      cancelExpiry();
      cancelExpiry = schedule(Math.max(0, keptFor - (now() - sentAt)), () => lost.abort());
    }
    return true;
  };
  const renewal = setInterval(() => void held(), RENEW_EVERY_MS);
  renewal.unref?.();
  const run: Run = { context, pool, deadline, held, lost: lost.signal };
  const result: Required<Omit<BackupsResult, 'leased' | 'leaseLost'>> = { outcome: 'done', copied: 0, failed: 0, pruned: 0, pruneFailed: 0 };
  try {
    const nowMs = Date.now();
    const cutoffMs = nowMs - context.config.backups.keepDays * DAY_MS;
    const known = leftoverTargets(view);
    const prunable = pruneTargets(view);
    const recorded = await storageBackupCopies(pool.pg, known.map((m) => m.id));
    const byMember = new Map<number, StorageBackupCopy[]>();
    for (const copy of recorded) byMember.set(copy.memberId, [...(byMember.get(copy.memberId) ?? []), copy]);
    for (const member of known) {
      if (deadline.signal.aborted) break;
      const pending = member.kind === 'ftp' ? [] : await readPendingNames(pool, member.id);
      if (pending === null) {
        context.log.warn({ memberId: member.id }, 'storage: the pending database backup copy names cannot be read; this store\'s leftovers wait for the next run');
        continue;
      }
      if (member.backups !== true && !byMember.has(member.id) && pending.length === 0) continue;
      await isolated(run, member, 'leftovers', () => clearLeftovers(run, member.id, nowMs, pending));
    }
    const targets = backupTargets(view);
    let files: LocalBackupFile[] = [];
    if (targets.length > 0 && !deadline.signal.aborted) {
      try {
        files = await localBackupFiles(context.config.backups.dir, cutoffMs);
      } catch (error) {
        // The folder cannot be listed (its permissions, say): every marked member's attempt fails, the prune goes on.
        const errno = typeof (error as { code?: unknown }).code === 'string' ? (error as { code: string }).code : 'unknown';
        context.log.warn({ errno, members: targets.length }, 'storage: the database backup folder cannot be read; nothing is copied this run');
        for (const member of targets) await recordAttempt(pool, member.id, await readAttempt(pool, member.id), { ok: false, code: 'other', member: false });
        result.failed += targets.length;
      }
    }
    for (const member of targets) {
      if (deadline.signal.aborted) break;
      const have = new Set((byMember.get(member.id) ?? []).map((c) => c.file));
      const missing = files.filter((f) => !have.has(f.file));
      if (missing.length === 0) continue;
      const done = await isolated(run, member, 'copy', () => copyTo(run, member.id, missing));
      result.copied += done?.copied ?? 0;
      result.failed += done?.failed ?? 1;
    }
    for (const member of prunable) {
      if (deadline.signal.aborted) break;
      const old = (byMember.get(member.id) ?? []).filter((c) => (backupFileTime(c.file) ?? 0) <= cutoffMs);
      if (old.length === 0) continue;
      const done = await isolated(run, member, 'prune', () => pruneOn(run, member.id, old.map((c) => c.file)));
      result.pruned += done?.pruned ?? 0;
      result.pruneFailed += done?.failed ?? old.length;
    }
    return lost.signal.aborted ? { ...result, leaseLost: true } : result;
  } finally {
    clearInterval(renewal);
    cancelExpiry();
    deadline.dispose();
    await releaseLease(context.redis, leaseKey, holder).catch(() => undefined);
  }
}

/** One member's step in its own try: an error there is logged (its class only) and the run goes on with the others. */
async function isolated<T>(run: Run, member: StorageViewMember, step: 'leftovers' | 'copy' | 'prune', fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (error) {
    if (run.deadline.signal.aborted) return null;
    run.context.log.warn({ memberId: member.id, step, code: failureCode(member.type, error) }, 'storage: a database backup step failed on a store; the next run tries again');
    return null;
  }
}

/** The member as the pool's current view holds it (its driver and settings now), or null when it is gone from it. */
function currentMember(pool: StoragePool, memberId: number): { view: StorageView; member: StorageViewMember } | null {
  const view = pool.view();
  const member = view?.members.get(memberId);
  return view && member ? { view, member } : null;
}

/**
 * The leftovers of interrupted copies on one member: S3, its multipart uploads in progress under this deployment's
 * backup prefix and under each of its pending names, aborted (a name whose listing shows none left goes from its
 * set); FTP, the temporary names last written more than 6 hours ago, deleted with their proof.
 */
async function clearLeftovers(run: Run, memberId: number, nowMs: number, pending: readonly string[]): Promise<void> {
  const { pool, deadline, context } = run;
  const now = currentMember(pool, memberId);
  if (!now) return;
  const { view, member } = now;
  if (memberGate(member) !== null || !ownMarkOf(view, member) || !(await breakerLets(pool, view, member, deadline.signal))) return;
  const driver = member.driver!;
  if (driver.abortBackupUploads) {
    const swept = await driver.abortBackupUploads(pending, { signal: deadline.signal });
    await forgetPendingNames(pool, memberId, swept.cleared);
    if (swept.failed > 0) context.log.warn({ memberId, found: swept.found, failed: swept.failed }, 'storage: multipart uploads of database backup copies could not be aborted; the next run tries again');
    return;
  }
  if (driver instanceof FtpMemberDriver) {
    const names = await driver.backupLeftovers(nowMs - BACKUP_LEFTOVER_MS, { signal: deadline.signal });
    if (names.length === 0) return;
    const proof = await deleteWithProof(pool, view, member, 'folder', names, deadline.signal, () => deadline.remaining());
    if (proof.proven.size < names.length) {
      context.log.warn({ memberId, left: names.length - proof.proven.size }, 'storage: temporary names of database backup copies were not proven deleted; the next run tries again');
    }
  }
}

/**
 * Copies the missing files to one member, oldest first. The member is taken from the current view and read again
 * from the database before each file; the first failure ends its run. Returns what was copied and what failed.
 */
async function copyTo(run: Run, memberId: number, missing: readonly LocalBackupFile[]): Promise<{ copied: number; failed: number }> {
  const { pool, context, deadline } = run;
  const signal = deadline.signal;
  const out = { copied: 0, failed: 0 };
  const start = currentMember(pool, memberId);
  if (!start || !takesCopies(start.view, start.member) || memberGate(start.member) !== null || !start.member.driver?.putFile) return out;
  let attempt = await readAttempt(pool, memberId);
  // A member whose last copy failed waits (its failures in a row double the wait, up to 6 hours).
  if (attempt.untilMs > Date.now()) return out;
  if (!ownMarkOf(start.view, start.member)) {
    await recordAttempt(pool, memberId, attempt, { ok: false, code: 'mark_missing', member: true });
    out.failed += 1;
    return out;
  }
  if (!(await breakerLets(pool, start.view, start.member, signal))) return out;
  const permit = await holdPermit(pool, start.member, signal);
  if (!permit) return out;
  try {
    for (const file of missing) {
      if (signal.aborted) break;
      if (file.size > STORAGE_BACKUP_MAX_BYTES) {
        // Recorded once per file: a later run passes it by without a word.
        if (file.stampMs > attempt.bigMs) {
          attempt = await recordAttempt(pool, memberId, attempt, { ok: false, code: 'too_large', member: false, bigMs: file.stampMs });
          context.log.warn({ memberId, code: 'too_large', sizeBytes: file.size }, 'storage: a database backup file is too large to copy');
          out.failed += 1;
        }
        continue;
      }
      // The lease first (a renewal may wait out a kv reconnect), then the member as it is after it: still on and
      // marked (the database), its driver and settings from the current view.
      if (!(await run.held())) break;
      const now = currentMember(pool, memberId);
      if (!now || !takesCopies(now.view, now.member) || memberGate(now.member) !== null || !now.member.driver?.putFile) break;
      if (!(await storageBackupTakes(pool.pg, memberId))) break;
      const { view, member } = now;
      const driver = member.driver!;
      const name = storageBackupName(member.kind, view.deploymentId, file.file);
      const bucket = bucketOf(member);
      // S3: the name is pending before its upload starts, so the next sweep finds an upload left in progress by its
      // exact name. Valkey refusing it sends nothing to this member this run, without its fault.
      const pends = member.kind !== 'ftp';
      if (pends && !(await addPendingName(pool, memberId, name))) {
        context.log.warn({ memberId }, 'storage: a database backup copy could not be recorded as pending; nothing is copied to this store this run');
        break;
      }
      let source: OpenedFileSource | null = null;
      try {
        source = await openBackupFile(file.path, file.size);
        await driver.putFile!(bucket, name, source, { signal, contentType: 'application/octet-stream' });
        const head = await driver.head(bucket, name, { signal });
        if (head?.size !== file.size) throw Object.assign(new Error('the copy does not answer the file\'s size'), { code: 'not_proven' });
      } catch (error) {
        if (run.lost.aborted || (signal.aborted && pool.shutdownSignal.aborted)) break;
        const code = backupCodeOf(member.type, error);
        const local = isLocalRead(error);
        attempt = await recordAttempt(pool, memberId, attempt, local ? { ok: false, code, member: false } : { ok: false, code, member: true });
        const errno = local ? { errno: error.errno } : {};
        context.log.warn({ memberId, code, sizeBytes: file.size, ...errno }, 'storage: a database backup copy failed; the next run tries again');
        out.failed += 1;
        break;
      } finally {
        await source?.close();
      }
      // Proven whole: nothing of it is left in progress.
      if (pends) await forgetPendingNames(pool, memberId, [name]);
      // The lease, then the member in the row's own statement: on or off, a row; emptying, removed or abandoned, none.
      if (!(await run.held())) break;
      if (!(await storageBackupCopied(pool.pg, { memberId, file: file.file, sizeBytes: file.size }))) break;
      attempt = await recordAttempt(pool, memberId, attempt, { ok: true });
      out.copied += 1;
    }
  } finally {
    await permit.stop();
  }
  return out;
}

/** Deletes one member's aged copies with their proof; only proven ones lose their row. */
async function pruneOn(run: Run, memberId: number, files: readonly string[]): Promise<{ pruned: number; failed: number }> {
  const { pool, context, deadline } = run;
  const now = currentMember(pool, memberId);
  if (!now) return { pruned: 0, failed: 0 };
  const { view, member } = now;
  if (memberGate(member) !== null || !ownMarkOf(view, member)) return { pruned: 0, failed: 0 };
  if (!(await breakerLets(pool, view, member, deadline.signal))) return { pruned: 0, failed: 0 };
  const permit = await holdPermit(pool, member, deadline.signal);
  if (!permit) return { pruned: 0, failed: 0 };
  try {
    const byName = new Map(files.map((file) => [storageBackupName(member.kind, view.deploymentId, file), file]));
    const proof = await deleteWithProof(pool, view, member, bucketOf(member), [...byName.keys()], deadline.signal, () => deadline.remaining());
    const proven = [...proof.proven].map((name) => byName.get(name)).filter((file): file is string => file !== undefined);
    const pruned = await storageBackupForget(pool.pg, member.id, proven);
    const failed = proof.attempted - proof.proven.size;
    if (failed > 0 || proof.markLost) {
      const code = proof.markLost ? 'mark_missing' : 'not_proven';
      await pool.lanes.count(member.id, {}, code);
      context.log.warn({ memberId: member.id, code, unproven: failed }, 'storage: database backup copies were not proven deleted; the next run tries again');
    }
    return { pruned, failed };
  } finally {
    await permit.stop();
  }
}
