import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import {
  ALERT_API_REPORT_MS,
  ALERT_BRAKE_REMINDER_MS,
  ALERT_CODES_NUMBERS,
  ALERT_CODES_WINDOW_MS,
  ALERT_CRASH_LINE,
  ALERT_DANGER_GAP_MS,
  ALERT_DANGER_REMINDER_MS,
  ALERT_DB_DOWN_CHECKS,
  ALERT_DISK_LINE,
  ALERT_DEAD_LETTER_WINDOW_MS,
  ALERT_JOBS_FAILED_LINE,
  ALERT_JOBS_FAILED_WINDOW_MS,
  ALERT_KV_MEMORY_LINE,
  ALERT_PARTITION_XID_AGE_MARGIN,
  ALERT_PARTITIONS_AHEAD_MIN,
  ALERT_PARTITION_DROP_LATE_MS,
  ALERT_REPORTS_OVERDUE_LINE,
  ALERT_STREAM_LAG_CHECKS,
  ALERT_STREAM_WAITING_LINE,
  ALERT_WB_DELIVERIES_LINE,
  ALERT_WB_FLUSH_LATE_MS,
  ALERT_WB_STREAM_BYTES_LINE,
  ALERT_WORKER_BEAT_MS,
  BACKUP_LATE_MS,
  RESTORE_DRILL_LATE_MS,
  alertChannelNames,
  alertKinds,
  type AdminSystemAlerts,
  type AlertChannelName,
  type AlertKind,
} from '../../api/adminSystem.js';
import { wireTime } from '../../api/common.js';
import { backupOutcome, restoreDrillOutcome } from '../../codes.js';
import type { ClosedBrake } from '../../controlEnds.js';
import { isBrakeId, type BrakeId } from '../../controls.js';
import { defaultFetch, discardBody, fetchWithTimeout, networkErrorCode, type Fetch } from '../clients/http.js';
import { utcDay, type KeyBuilder } from '../kv/keys.js';
import { statsLiveSnapshotSchema } from '../stats/snapshot.js';

/** The live snapshot's open reports past their answer time, read on their own. */
const OVERDUE_FIGURE = z.object({ db: z.object({ reportsOverdue: statsLiveSnapshotSchema.shape.db.shape.reportsOverdue }) });
/** The live snapshot's disk, read on its own too. */
const DISK_FIGURE = z.object({ disk: statsLiveSnapshotSchema.shape.disk });
/** The live snapshot's oldest photo waiting, read on its own too. */
const PHOTO_WAIT_FIGURE = z.object({ db: z.object({ photoWait: statsLiveSnapshotSchema.shape.db.shape.photoWait }) });
import {
  alertMessage,
  alertTestMessage,
  alertText,
  type AlertFigure,
  type AlertLocale,
  type AlertMessage,
  type AlertState,
  type KvDownReason,
  type WriteBehindStuck,
} from './alertTexts.js';
import { newCrashesLastHour } from './crash.js';
import { readKvCopy, type KvCopyRecord } from './kvCopy.js';
import { activeQueueNames, jobNameOfId } from './policy.js';
import { streamHealth, streamWaiting, writeBehindStreams, type StreamHealth } from './streams.js';

/**
 * Operational alerts: a few conditions that need someone now go to the
 * channels the environment sets up (a Telegram chat and/or an HTTPS
 * webhook); none set up, no check runs.
 *
 * Every API process and the worker run the checker once a minute; one of
 * them at a time does the checks, the one holding `alert:lease` (kv-core,
 * `SET NX EX 70`, renewed by its holder on each run), so whichever process
 * is alive runs them. The checks read what the system page reads: the
 * worker's beat, `INFO memory`, the write-behind streams and their dead
 * letters, the queues' failed sets, the worker's live stats snapshot
 * (`stats:live`: the open reports past their answer time, the oldest photo
 * waiting for a human), the newest
 * kv-core copy run (`ops:kvbackup`), the write-behind consumers' records
 * (`ops:wb:<stream>`) with each stream's sampled memory, today's Play
 * acknowledgements that ended without one (`ops:iap:ack`) and the new crash
 * faults' reports of the last hour (`crash:new:<slot>`) (Valkey), and one
 * statement a minute for the newest and oldest backup runs, the newest
 * restore drill, the partitions made ahead with their oldest transaction
 * age and how long they are past their drop time, the server's
 * autovacuum_freeze_max_age, and the granted Play
 * purchases still not acknowledged (`readDb`, on a pool of its own in each
 * process, so a busy main pool is not a database that does not answer). A
 * read that fails, and a snapshot that is missing or lacks the figure, leave
 * their kinds as they were (backup and store_ack need both their reads); a
 * database read that fails on 3 checks in a row is `db_down` itself, sent
 * like any kind (the channels come from the environment and the state lives
 * in kv-core).
 *
 * A kind is sent when it starts, again when its `alert:sent:<kind>` (6 h)
 * is gone while it holds, and once when it clears (after 5 fine checks in a
 * row, so a figure hovering at its line stays one episode), if a firing
 * message of it went out. A muted kind (`alert:mute:<kind>`, from the panel)
 * sends nothing. `brake` goes by a rule of its own ({@link brakeStep}): once
 * an hour while something is closed, and once when it opened by itself. The
 * kinds are sent one after another. The state lives in
 * `alert:state`, so another process takes over where the last holder left;
 * it is written after each check by one script that first checks the lease
 * still names this process, so a stopped or late holder changes nothing. A
 * send waits at most 5 s; its failure is logged in one line (channel, kind,
 * code) and tried again on the next check, never in a loop. A process whose
 * kv-core does not answer (or answers with an error, e.g. OOM under
 * noeviction: "refusing writes") sends `kv_down` itself, without the lease,
 * at most once in 30 minutes, and its clear once kv-core answered 5 runs in
 * a row.
 *
 * The token and the webhook URL stay in this module's settings: never
 * logged, stored or answered (an error is logged as a code only).
 */

// ─── Timing (the conditions' lines are in the wire module, which the panel shows) ─

export const ALERT_CHECK_EVERY_MS = 60_000;
export const ALERT_LEASE_SECONDS = 70;
/** A kind that holds is sent again once this long passed since its last firing message. */
export const ALERT_REPEAT_SECONDS = 21_600;
export const ALERT_SEND_TIMEOUT_MS = 5_000;
/** kv_down is sent at most this often by one process. */
export const ALERT_KV_DOWN_EVERY_MS = 30 * 60_000;
/** A kind ends (and its clear goes) only after this many fine checks in a row. */
export const ALERT_CLEAR_AFTER_CHECKS = 5;
/** How long `stop()` waits for a check on its way. */
const STOP_WAIT_MS = 2_000;
/** Failed ids read per queue whose window holds more than the line (newest first). */
const JOBS_FAILED_SCAN = 2_000;
/** A Valkey read or write of the checker gives up after this. */
const KV_TIMEOUT_MS = 5_000;
/** The statement gives up after this (the pool's own timeout applies first). */
const DB_TIMEOUT_MS = 15_000;
/** The heartbeat key lives this long after its last beat (system/heartbeat writes it with PX 90000). */
const BEAT_KEY_LIFE_MS = 90_000;

// ─── Settings and sending ───────────────────────────────────────────────────

/** The channels, from the environment only. */
export interface AlertSettings {
  telegram: { botToken: string; chatId: string } | null;
  /** HTTPS only. */
  webhookUrl: string | null;
  locale: AlertLocale;
}

export interface AlertLog {
  warn(object: Record<string, unknown>, message: string): void;
}

export function alertsSetUp(settings: AlertSettings): boolean {
  return settings.telegram !== null || settings.webhookUrl !== null;
}

/** The channels that are set up, in the card's order. */
export function alertChannelsOf(settings: AlertSettings): AlertChannelName[] {
  return alertChannelNames.filter((name) => (name === 'telegram' ? settings.telegram !== null : settings.webhookUrl !== null));
}

export interface AlertSendResult {
  channel: AlertChannelName;
  ok: boolean;
  /** Why it failed (a code only). */
  code: string | null;
}

class AlertTimeoutError extends Error {
  override readonly name = 'TimeoutError';
}

/** `promise`, or a TimeoutError after `ms` (even when what it waits on ignores its signal). */
async function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new AlertTimeoutError('timed out')), ms);
        timer.unref();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function post(fetchFn: Fetch, url: string, body: unknown, timeoutMs: number): Promise<string | null> {
  const response = await fetchWithTimeout(
    fetchFn,
    url,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'manual' },
    timeoutMs,
  );
  await discardBody(response).catch(() => undefined);
  if (response.ok) return null;
  return response.status >= 300 && response.status < 400 ? 'redirect' : `http_${response.status}`;
}

/** The scheme after parsing (`HTTPS://` is HTTPS too); a URL that does not parse is not. */
function isHttps(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

export interface AlertSendOptions {
  fetch?: Fetch | undefined;
  log: AlertLog;
  timeoutMs?: number | undefined;
}

/**
 * Sends a message to every channel that is set up, at once. Never rejects:
 * a channel that refuses it or does not answer within the time-out reads
 * `ok: false` with a code, logged in one line.
 */
export async function sendAlert(settings: AlertSettings, message: AlertMessage, options: AlertSendOptions): Promise<AlertSendResult[]> {
  const fetchFn = options.fetch ?? defaultFetch;
  const timeoutMs = options.timeoutMs ?? ALERT_SEND_TIMEOUT_MS;
  const one = async (channel: AlertChannelName): Promise<AlertSendResult> => {
    try {
      let code: string | null;
      if (channel === 'telegram') {
        const { botToken, chatId } = settings.telegram!;
        code = await within(
          post(fetchFn, `https://api.telegram.org/bot${botToken}/sendMessage`, { chat_id: chatId, text: alertText(settings.locale, message), disable_web_page_preview: true }, timeoutMs),
          timeoutMs,
        );
      } else {
        const url = settings.webhookUrl!;
        if (!isHttps(url)) throw Object.assign(new Error('not https'), { outboundCode: 'insecure_transport' });
        const payload = { kind: message.kind, state: message.state, title: message.title, detail: message.detail, at: new Date(message.atMs).toISOString() };
        code = await within(post(fetchFn, url, payload, timeoutMs), timeoutMs);
      }
      if (code !== null) options.log.warn({ channel, kind: message.kind, state: message.state, code }, 'alert: not sent');
      return { channel, ok: code === null, code };
    } catch (error) {
      const code = networkErrorCode(error);
      options.log.warn({ channel, kind: message.kind, state: message.state, code }, 'alert: not sent');
      return { channel, ok: false, code };
    }
  };
  return Promise.all(alertChannelsOf(settings).map(one));
}

// ─── State ──────────────────────────────────────────────────────────────────

const msSchema = z.number().int().nonnegative();
const entrySchema = z.object({
  /** When it started holding; null: fine. */
  since: msSchema.nullable(),
  /** The last message of the kind a channel took. */
  sentAt: msSchema.nullable(),
  /** A firing message of this episode went out (so its clear is due when it ends). */
  told: z.boolean(),
  /** It cleared after a firing message went out, and the clear has not gone out yet. */
  clearDue: z.boolean(),
  /** Fine checks in a row while it holds (it ends at ALERT_CLEAR_AFTER_CHECKS; a firing check resets it). */
  fine: z.number().int().nonnegative(),
});
export type AlertEntry = z.infer<typeof entrySchema>;
const FINE: AlertEntry = { since: null, sentAt: null, told: false, clearDue: false, fine: 0 };

/** A stream's run of checks over the line, and the newest waiting count read (kept while a check cannot read it). */
const lagSchema = z.object({ checks: z.number().int().nonnegative(), waiting: z.number().int().nonnegative().nullable() });
const FAILURE_CODE = /^[a-z][a-z0-9_]{0,31}$/;

function parsed<T>(schema: z.ZodType<T>, raw: string | null | undefined): T | null {
  if (raw === null || raw === undefined) return null;
  try {
    const result = schema.safeParse(JSON.parse(raw));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

function msOf(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/** Each channel's outcome after a round of sends, as `alert:channel` fields: `<channel>:okAt`, or `<channel>:failAt` with `<channel>:code`. */
function channelFields(results: readonly AlertSendResult[], nowMs: number): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const name of alertChannelNames) {
    const mine = results.filter((r) => r.channel === name);
    if (mine.some((r) => r.ok)) fields[`${name}:okAt`] = String(nowMs);
    const failed = mine.find((r) => !r.ok);
    if (failed) {
      fields[`${name}:failAt`] = String(nowMs);
      fields[`${name}:code`] = failed.code !== null && FAILURE_CODE.test(failed.code) ? failed.code : 'unknown';
    }
  }
  return fields;
}

/** Each channel's outcome, written field by field in one HSET (no read first). */
async function recordChannels(redis: Redis, keys: KeyBuilder, results: readonly AlertSendResult[], nowMs: number): Promise<void> {
  const fields = channelFields(results, nowMs);
  if (Object.keys(fields).length > 0) await redis.hset(keys.alertChannels(), fields);
}

// ─── Conditions ─────────────────────────────────────────────────────────────

/** A condition's verdict; null: its reads failed (the kind stays as it was). */
export type AlertVerdict = { firing: false } | { firing: true; figure: AlertFigure };
const fine: AlertVerdict = { firing: false };

/** worker_down: the newest beat seen is older than 3 minutes. */
export function workerDownVerdict(beatMs: number, nowMs: number): AlertVerdict {
  const ago = nowMs - beatMs;
  return ago > ALERT_WORKER_BEAT_MS ? { firing: true, figure: { kind: 'worker_down', beatAgoMs: ago } } : fine;
}

/** kv_memory: kv-core uses 80 % of its maxmemory or more (no maxmemory: no line). */
export function kvMemoryVerdict(usedBytes: number, maxBytes: number | null): AlertVerdict {
  if (maxBytes === null || maxBytes <= 0) return fine;
  const ratio = usedBytes / maxBytes;
  return ratio >= ALERT_KV_MEMORY_LINE ? { firing: true, figure: { kind: 'kv_memory', ratio } } : fine;
}

/**
 * backup: the newest run failed, or none succeeded in 26 h (exactly 26 h is
 * still fine, as on the backups card). With no run at all, the 26 h count
 * from `emptySinceMs`, when the checker first saw the table empty.
 */
export function backupVerdict(newest: { outcome: number; finishedAtMs: number } | null, lastDoneMs: number | null, nowMs: number, emptySinceMs: number): AlertVerdict {
  const lastDoneAgoMs = lastDoneMs === null ? null : Math.max(0, nowMs - lastDoneMs);
  if (newest === null) return nowMs - emptySinceMs > BACKUP_LATE_MS ? { firing: true, figure: { kind: 'backup', why: 'never', lastDoneAgoMs } } : fine;
  if (newest.outcome !== backupOutcome.code('done')) return { firing: true, figure: { kind: 'backup', why: 'failed', lastDoneAgoMs } };
  if (lastDoneMs === null || nowMs - lastDoneMs > BACKUP_LATE_MS) return { firing: true, figure: { kind: 'backup', why: 'late', lastDoneAgoMs } };
  return fine;
}

/**
 * The kv-core copies' part of backup: the newest kv-backup run did not end
 * done (`kept` when it uploaded into a bucket that keeps versions, so nothing
 * was pruned; `failed` otherwise), or ended more than 26 h ago (exactly 26 h
 * is still fine). Only while the run found KV_BACKUP_S3_URL set (its outcome
 * is not `not_set_up`); null: fine, or no run recorded.
 */
export function kvCopyVerdict(newest: KvCopyRecord | null, nowMs: number): { why: 'failed' | 'kept' | 'late'; agoMs: number } | null {
  if (newest === null || newest.outcome === 'not_set_up') return null;
  const agoMs = Math.max(0, nowMs - newest.atMs);
  if (newest.outcome === 'offsite_kept') return { why: 'kept', agoMs };
  if (newest.outcome !== 'done') return { why: 'failed', agoMs };
  return agoMs > BACKUP_LATE_MS ? { why: 'late', agoMs } : null;
}

/** backup with both parts: the database's verdict, firing too (with the copy's figure) when the kv-core copies' part does. */
export function withKvCopy(database: AlertVerdict, kvCopy: { why: 'failed' | 'kept' | 'late'; agoMs: number } | null, lastDoneMs: number | null, nowMs: number): AlertVerdict {
  if (kvCopy === null) return database;
  if (database.firing && database.figure.kind === 'backup') return { firing: true, figure: { ...database.figure, kvCopy } };
  return { firing: true, figure: { kind: 'backup', why: null, lastDoneAgoMs: lastDoneMs === null ? null : Math.max(0, nowMs - lastDoneMs), kvCopy } };
}

/**
 * restore_drill: the newest drill did not end done, or it ended more than
 * 35 days ago (exactly 35 days is still fine). No drill ever: fires only
 * while the oldest backup run is more than 35 days old (backups taken that
 * long and no drill: the monthly task is missing).
 */
export function restoreDrillVerdict(newest: { outcome: number; finishedAtMs: number } | null, nowMs: number, oldestBackupMs: number | null = null): AlertVerdict {
  if (newest === null) {
    const backupsAgoMs = oldestBackupMs === null ? 0 : nowMs - oldestBackupMs;
    return backupsAgoMs > RESTORE_DRILL_LATE_MS ? { firing: true, figure: { kind: 'restore_drill', why: 'never', backupsAgoMs } } : fine;
  }
  const agoMs = Math.max(0, nowMs - newest.finishedAtMs);
  if (newest.outcome !== restoreDrillOutcome.code('done')) {
    // A code the table does not know reads as its worst: the restore failed.
    const outcome = restoreDrillOutcome.nameOrUndefined(newest.outcome) ?? 'restore_failed';
    return { firing: true, figure: { kind: 'restore_drill', why: 'failed', outcome, agoMs } };
  }
  return agoMs > RESTORE_DRILL_LATE_MS ? { firing: true, figure: { kind: 'restore_drill', why: 'late', outcome: 'done', agoMs } } : fine;
}

/** dead_letters: a dead-letter stream took an entry in the last 10 minutes (its newest id's time). */
export function deadLettersVerdict(streams: readonly { name: string; newestMs: number | null; dead: number }[], nowMs: number): AlertVerdict {
  const grew = streams.filter((s) => s.newestMs !== null && s.newestMs >= nowMs - ALERT_DEAD_LETTER_WINDOW_MS);
  return grew.length > 0 ? { firing: true, figure: { kind: 'dead_letters', streams: grew.map((s) => ({ name: s.name, dead: s.dead })) } } : fine;
}

/**
 * stream_lag: a stream's waiting entries were above 10,000 for 5 checks
 * running (`checks`: the run so far, this one included; `waiting`: the
 * newest count read).
 */
export function streamLagVerdict(streams: readonly { name: string; checks: number; waiting: number | null }[]): AlertVerdict {
  const lagging = streams.filter((s) => s.checks >= ALERT_STREAM_LAG_CHECKS && s.waiting !== null);
  return lagging.length > 0 ? { firing: true, figure: { kind: 'stream_lag', streams: lagging.map((s) => ({ name: s.name, waiting: s.waiting! })) } } : fine;
}

/**
 * partitions: a registered parent with fewer than 2 partitions starting after
 * now, or holding a partition more than 2 days past its drop time (whole days
 * late in the figure). A parent read without its lateness has none.
 */
export function partitionsVerdict(parents: readonly { parent: string; ahead: number; lateMs?: number | undefined }[]): AlertVerdict {
  const short = parents.filter((p) => p.ahead < ALERT_PARTITIONS_AHEAD_MIN).map((p) => ({ parent: p.parent, ahead: p.ahead }));
  const late = parents.filter((p) => (p.lateMs ?? 0) > ALERT_PARTITION_DROP_LATE_MS).map((p) => ({ parent: p.parent, days: Math.floor(p.lateMs! / 86_400_000) }));
  return short.length > 0 || late.length > 0 ? { firing: true, figure: { kind: 'partitions', parents: short, late } } : fine;
}

/** jobs_failed: more than 20 failed jobs of one name in the last 10 minutes. */
export function jobsFailedVerdict(groups: readonly { queue: string; name: string; count: number }[]): AlertVerdict {
  const many = groups.filter((g) => g.count > ALERT_JOBS_FAILED_LINE).sort((a, b) => b.count - a.count);
  return many.length > 0 ? { firing: true, figure: { kind: 'jobs_failed', jobs: many } } : fine;
}

/**
 * photos_waiting: the oldest photo of the queue has waited longer than the
 * minutes set with it (app_config `photos.rules` `alert_minutes`, which the
 * live snapshot carries; 0: never).
 */
export function photosWaitingVerdict(wait: { sinceMs: number | null; alertMinutes: number }, now: number): AlertVerdict {
  if (wait.sinceMs === null || wait.alertMinutes === 0) return fine;
  const waitedMs = now - wait.sinceMs;
  return waitedMs > wait.alertMinutes * 60_000 ? { firing: true, figure: { kind: 'photos_waiting', waitedMs, lineMinutes: wait.alertMinutes } } : fine;
}

/** reports_overdue: open reports past their answer time (the live snapshot's `reportsOverdue`) above 0. */
export function reportsOverdueVerdict(count: number): AlertVerdict {
  return count > ALERT_REPORTS_OVERDUE_LINE ? { firing: true, figure: { kind: 'reports_overdue', count } } : fine;
}

/** app_crash: a new fault of the app with more than 20 reports in an hour. */
export function appCrashVerdict(faults: readonly { faultId: string; reports: number }[]): AlertVerdict {
  const many = faults.filter((f) => f.reports > ALERT_CRASH_LINE);
  return many.length > 0 ? { firing: true, figure: { kind: 'app_crash', faults: many } } : fine;
}

/**
 * codes_not_sent: three different numbers got no sign-in code within half an
 * hour, and none was sent since (a sent code empties the set). Once it
 * holds, only a code that goes out ends it: at night nobody may try again
 * for hours, and that is no repair.
 */
export function codesNotSentVerdict(failed: { recent: number; all: number }, holds: boolean): AlertVerdict {
  return failed.recent >= ALERT_CODES_NUMBERS || (holds && failed.all > 0) ? { firing: true, figure: { kind: 'codes_not_sent', numbers: failed.all } } : fine;
}

/** disk: the server's disk is 80 % full or more. */
export function diskVerdict(disk: { usedBytes: number; totalBytes: number }): AlertVerdict {
  const ratio = disk.totalBytes > 0 ? disk.usedBytes / disk.totalBytes : 0;
  return ratio >= ALERT_DISK_LINE ? { firing: true, figure: { kind: 'disk', ratio } } : fine;
}

/** api_down: the newest report of an API process is older than 3 minutes. */
export function apiDownVerdict(reportMs: number, nowMs: number): AlertVerdict {
  const silentMs = nowMs - reportMs;
  return silentMs > ALERT_API_REPORT_MS ? { firing: true, figure: { kind: 'api_down', silentMs } } : fine;
}

/** db_down: the checker's database read failed on 3 checks in a row (`checks`: the run so far, this one included). */
export function dbDownVerdict(checks: number): AlertVerdict {
  return checks >= ALERT_DB_DOWN_CHECKS ? { firing: true, figure: { kind: 'db_down', checks } } : fine;
}

/** One write-behind stream as the checker reads it. */
export interface WriteBehindReading {
  name: string;
  /** The consumers' record (`ops:wb:<stream>`): the highest delivery count of a pending entry (null: not recorded). */
  deliveries: number | null;
  /** Rows missing from a batch's insert, counted today (UTC). */
  shortfallToday: number;
  /** The last flush (null: not recorded). */
  flushedAtMs: number | null;
  /** Entries still to be written (null: unknown). */
  waiting: number | null;
  /** How long the oldest of them has waited (null: unknown). */
  lagMs: number | null;
  /** `MEMORY USAGE`, sampled (null: the stream does not exist). */
  bytes: number | null;
}

/**
 * write_behind_stuck, per stream: an entry still pending was delivered 10
 * times or more; rows went missing from a batch today; entries have waited
 * over 5 minutes while the last flush is older than 5 minutes (or none is
 * recorded), so an entry that just arrived on a quiet stream is not one; or
 * the stream holds more than 1 GiB. A stream whose waiting entries cannot be
 * read (waiting unknown, or entries waiting with no age) leaves that part
 * unknown: with no part holding on any stream, no verdict (null), so the
 * kind stays as it was.
 */
export function writeBehindStuckVerdict(streams: readonly WriteBehindReading[], nowMs: number): AlertVerdict | null {
  const stuck: WriteBehindStuck[] = [];
  let unknown = false;
  for (const s of streams) {
    const found: WriteBehindStuck = { name: s.name };
    if (s.deliveries !== null && s.deliveries >= ALERT_WB_DELIVERIES_LINE) found.deliveries = s.deliveries;
    if (s.shortfallToday > 0) found.shortfall = s.shortfallToday;
    const flushAgoMs = s.flushedAtMs === null ? null : Math.max(0, nowMs - s.flushedAtMs);
    if (s.waiting === null || (s.waiting > 0 && s.lagMs === null)) unknown = true;
    else if (s.waiting > 0 && s.lagMs !== null && s.lagMs > ALERT_WB_FLUSH_LATE_MS && (flushAgoMs === null || flushAgoMs > ALERT_WB_FLUSH_LATE_MS)) {
      found.stale = { waiting: s.waiting, flushAgoMs };
    }
    if (s.bytes !== null && s.bytes > ALERT_WB_STREAM_BYTES_LINE) found.bytes = s.bytes;
    if (Object.keys(found).length > 1) stuck.push(found);
  }
  if (stuck.length > 0) return { firing: true, figure: { kind: 'write_behind_stuck', streams: stuck } };
  return unknown ? null : fine;
}

/**
 * The entries a write-behind stream still has to write, for
 * write_behind_stuck: pending plus undelivered, or pending alone when
 * Valkey cannot tell the undelivered count; a stream that does not exist
 * holds none; entries on a stream without its group: unknown (null).
 */
export function writeBehindWaiting(health: Pick<StreamHealth, 'group' | 'length' | 'pending' | 'undelivered'>): number | null {
  if (!health.group) return health.length === 0 ? 0 : null;
  return streamWaiting(health) ?? health.pending;
}

/**
 * store_ack: a Play acknowledgement or consume ended gave_up or refused
 * today (UTC, the iap worker's count), or a granted Play purchase is still
 * not acknowledged 48 h after its start (the database's count).
 */
export function storeAckVerdict(today: { gaveUp: number; refused: number }, unacknowledged: number): AlertVerdict {
  return today.gaveUp > 0 || today.refused > 0 || unacknowledged > 0
    ? { firing: true, figure: { kind: 'store_ack', gaveUp: today.gaveUp, refused: today.refused, unacknowledged } }
    : fine;
}

/** partition_xid_age's line: the server's `autovacuum_freeze_max_age` plus 50 million. */
export function partitionXidAgeLine(freezeMaxAge: number): number {
  return freezeMaxAge + ALERT_PARTITION_XID_AGE_MARGIN;
}

/**
 * partition_xid_age: a partition's `age(relfrozenxid)` above the server's
 * `autovacuum_freeze_max_age` plus 50 million (per parent, its oldest).
 * Autovacuum freezes a table once its age passes that setting, so a closed
 * partition below it is normal; this far over it, autovacuum is not keeping
 * up. The figure carries the line.
 */
export function partitionXidAgeVerdict(parents: readonly { parent: string; xidAge?: number | undefined }[], freezeMaxAge: number): AlertVerdict {
  const line = partitionXidAgeLine(freezeMaxAge);
  const old = parents
    .filter((p) => (p.xidAge ?? 0) > line)
    .map((p) => ({ parent: p.parent, xidAge: p.xidAge! }))
    .sort((a, b) => b.xidAge - a.xidAge);
  return old.length > 0 ? { firing: true, figure: { kind: 'partition_xid_age', parents: old, line } } : fine;
}

/** The stored half of a kind's transition: what to send now, given its verdict. */
export interface AlertStep {
  entry: AlertEntry;
  send: 'firing' | 'cleared' | null;
  /** The kind's episode ended: its repeat key goes. */
  ended: boolean;
}

/**
 * One kind's move for a verdict: a start sends; while it holds, a message
 * goes when its repeat key is gone; it ends after 5 fine checks in a row (a
 * firing check starts the count again), and the end sends the clear when a
 * firing message went out. A muted kind sends nothing (a clear due is
 * dropped).
 */
export function alertStep(previous: AlertEntry, firing: boolean, nowMs: number, options: { muted: boolean; repeatKeyHeld: boolean }): AlertStep {
  const entry = { ...previous };
  let ended = false;
  if (firing) {
    const start = entry.since === null;
    entry.fine = 0;
    if (start) {
      entry.since = nowMs;
      entry.told = false;
      entry.clearDue = false;
    }
    const send = !options.muted && (start || !options.repeatKeyHeld) ? 'firing' : null;
    return { entry, send, ended };
  }
  if (entry.since !== null) {
    entry.fine += 1;
    if (entry.fine >= ALERT_CLEAR_AFTER_CHECKS) {
      entry.since = null;
      entry.fine = 0;
      entry.clearDue = entry.told;
      entry.told = false;
      ended = true;
    }
  }
  if (entry.clearDue && options.muted) entry.clearDue = false;
  return { entry, send: entry.clearDue ? 'cleared' : null, ended };
}

/** After a send: delivered to a channel, the kind remembers it; else the next check tries again. */
function afterSend(step: AlertStep, delivered: boolean, nowMs: number): AlertEntry {
  const entry = { ...step.entry };
  if (!delivered || step.send === null) return entry;
  entry.sentAt = nowMs;
  if (step.send === 'firing') entry.told = true;
  else entry.clearDue = false;
  return entry;
}

/** What the checker remembers of the brakes: when it last reminded, and each one that was closed, since when and until when. */
const brakesSchema = z.object({
  remindedAt: msSchema.nullable(),
  closed: z.record(z.string(), z.object({ since: msSchema, until: msSchema.nullable() })),
});
type BrakesSeen = z.infer<typeof brakesSchema>;
const NONE_CLOSED: BrakesSeen = { remindedAt: null, closed: {} };

export interface BrakeStep {
  /** What to remember when nothing goes out. */
  seen: BrakesSeen;
  /** The reminder that is due now; null: none. */
  remind: AlertFigure | null;
  /** The brakes whose time was over since the last check, to be told once; empty: none. */
  opened: readonly BrakeId[];
}

/**
 * The brakes' move: the first reminder an hour after the first of them was
 * closed, then one every hour, each naming all that is closed; and one
 * message for those that opened because their time was over. Whoever opens
 * one by hand knows it, so that says nothing. Muted: nothing goes out, and
 * what opened meanwhile is not told later.
 */
export function brakeStep(before: BrakesSeen, closed: readonly ClosedBrake[], nowMs: number, muted: boolean): BrakeStep {
  const now = Object.fromEntries(
    closed.map(({ id, sinceMs, untilMs }) => [id, { since: Math.min(nowMs, sinceMs ?? before.closed[id]?.since ?? nowMs), until: untilMs }]),
  );
  const opened = Object.entries(before.closed)
    .filter(([id, was]) => now[id] === undefined && was.until !== null && was.until <= nowMs)
    .map(([id]) => id)
    .filter(isBrakeId);
  const oldest = Math.min(...Object.values(now).map(({ since }) => since));
  const due = !muted && closed.length > 0 && nowMs - Math.max(oldest, before.remindedAt ?? 0) >= ALERT_BRAKE_REMINDER_MS;
  return {
    seen: { remindedAt: closed.length > 0 ? before.remindedAt : null, closed: now },
    remind: due
      ? { kind: 'brake', closed: closed.map(({ id, untilMs }) => ({ id, forMs: nowMs - now[id]!.since, leftMs: untilMs === null ? null : untilMs - nowMs })) }
      : null,
    opened: muted ? [] : opened,
  };
}

/** What the checker told of danger: the newest report or letter it named, and when. */
const dangerSchema = z.object({ newestMs: msSchema, toldAt: msSchema });
type DangerTold = z.infer<typeof dangerSchema>;

/**
 * Danger's move: a report or letter newer than what was told goes out at
 * once, day and night (two messages at least 10 minutes apart, so a flood is
 * one message with a count), and what nobody has opened is told again every
 * hour. Nothing says that it cleared: whoever opens it knows. Null: nothing now.
 */
export function dangerStep(told: DangerTold | null, waiting: DangerWaiting, nowMs: number, muted: boolean): AlertFigure | null {
  if (waiting.newestMs === null || waiting.reports + waiting.letters === 0 || muted) return null;
  const since = told === null ? Number.POSITIVE_INFINITY : nowMs - told.toldAt;
  const fresh = told === null || waiting.newestMs > told.newestMs;
  return since >= ALERT_DANGER_REMINDER_MS || (fresh && since >= ALERT_DANGER_GAP_MS) ? { kind: 'danger', reports: waiting.reports, letters: waiting.letters } : null;
}

// ─── The checker ────────────────────────────────────────────────────────────

/** The reports of danger and the letters about safety nobody has opened, and when the newest came (null: none). */
export interface DangerWaiting {
  reports: number;
  letters: number;
  newestMs: number | null;
}

/** What one minute's statement answers. */
export interface AlertDbReads {
  /** The newest backup run (null: none), and when the newest done one finished. */
  backup: { newest: { outcome: number; finishedAtMs: number } | null; lastDoneMs: number | null };
  /** When the oldest backup run still recorded finished (null: none). */
  oldestBackupMs: number | null;
  /** The newest restore drill (null: none). */
  drill: { outcome: number; finishedAtMs: number } | null;
  /** Partitions starting after now, per registered parent (one without any partition: 0), its partitions' oldest `age(relfrozenxid)`, and how long its oldest partition is past its drop time (0: none). */
  partitions: readonly { parent: string; ahead: number; xidAge?: number | undefined; lateMs?: number | undefined }[];
  /** Granted Play purchases not acknowledged 48 h after their start (capped). */
  playUnacknowledged: number;
  /** The server's `autovacuum_freeze_max_age`, read with the partitions' ages. */
  freezeMaxAge: number;
  /** What may mean danger and nobody has opened (absent: not read, nothing is said). */
  danger?: DangerWaiting | undefined;
}

/** The database package's answer to `system.alertReads`, as the checker takes it. */
export interface AlertDbRow {
  newestBackup: { outcome: number; finishedMs: number } | null;
  lastDoneMs: number | null;
  oldestBackupMs: number | null;
  ahead: readonly { parent: string; ahead: number; xidAge: number; lateMs: number }[];
  newestDrill: { outcome: number; finishedMs: number } | null;
  playUnacknowledged: number;
  freezeMaxAge: number;
  danger: DangerWaiting;
}

export function alertDbReadsOf(row: AlertDbRow): AlertDbReads {
  return {
    backup: { newest: row.newestBackup && { outcome: row.newestBackup.outcome, finishedAtMs: row.newestBackup.finishedMs }, lastDoneMs: row.lastDoneMs },
    oldestBackupMs: row.oldestBackupMs,
    drill: row.newestDrill && { outcome: row.newestDrill.outcome, finishedAtMs: row.newestDrill.finishedMs },
    partitions: row.ahead,
    playUnacknowledged: row.playUnacknowledged,
    freezeMaxAge: row.freezeMaxAge,
    danger: row.danger,
  };
}

export interface AlertCheckerOptions {
  redis: Redis;
  keys: KeyBuilder;
  settings: AlertSettings;
  /** BullMQ's key prefix (`queuePrefix(REDIS_KEY_PREFIX)`). */
  queuePrefix: string;
  /** Which kind of process this is (kv_down's text says it). */
  role: 'api' | 'worker';
  /** The newest and oldest backup runs, the newest restore drill, the partitions and the unacknowledged Play purchases, in one statement. */
  readDb(nowMs: number): Promise<AlertDbReads>;
  /** What is closed now, as this process judges it (null: it does not know, and nothing is said). Absent: no reminder. */
  brakes?: (() => readonly ClosedBrake[] | null | Promise<readonly ClosedBrake[] | null>) | undefined;
  log: AlertLog;
  fetch?: Fetch | undefined;
  now?: (() => number) | undefined;
  /** How often to check (default 60 s); 0: only `tick()` by hand (tests). */
  everyMs?: number | undefined;
  sendTimeoutMs?: number | undefined;
}

/** What one run did (tests). */
export interface AlertTick {
  /** The lease was held: the checks ran. */
  checked: boolean;
  /** kv-core did not answer. */
  kvDown: boolean;
  sent: { kind: AlertKind; state: Exclude<AlertState, 'test'>; delivered: boolean }[];
}

// KEYS[1] the lease, KEYS[2] kv_down's mute; ARGV[1] this process, ARGV[2] the lease's seconds.
// Answers { held, kv_down's mute (its end, or '') }.
const LEASE_SCRIPT = `
local held = 0
if redis.call('SET', KEYS[1], ARGV[1], 'NX', 'EX', tonumber(ARGV[2])) then
  held = 1
elseif redis.call('GET', KEYS[1]) == ARGV[1] then
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2]))
  held = 1
end
return { held, redis.call('GET', KEYS[2]) or '' }
`;

const RELEASE_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0
`;

// KEYS[1] the lease; ARGV[1] this process, ARGV[2] the lease's seconds.
// Renews the lease only while it names this process; answers 1 then, else 0.
const RENEW_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2])) end
return 0
`;

// The state written after a check, fenced: KEYS[1] the lease, the other keys
// named by their index; ARGV[1] this process, ARGV[2] the repeat key's
// seconds, then the writes in order: hset <key> <field> <value>,
// hdel <key> <field>, del <key>, setex <key> <value>. Writes nothing and
// answers 0 unless the lease still names this process.
const WRITE_SCRIPT = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
local i = 3
while i <= #ARGV do
  local op, key = ARGV[i], KEYS[tonumber(ARGV[i + 1])]
  if op == 'hset' then
    redis.call('HSET', key, ARGV[i + 2], ARGV[i + 3])
    i = i + 4
  elseif op == 'hdel' then
    redis.call('HDEL', key, ARGV[i + 2])
    i = i + 3
  elseif op == 'del' then
    redis.call('DEL', key)
    i = i + 2
  else
    redis.call('SET', key, ARGV[i + 2], 'EX', tonumber(ARGV[2]))
    i = i + 3
  end
end
return 1
`;

/** One write of the state after a check (`setex` sets a repeat key for ALERT_REPEAT_SECONDS). */
type StateWrite = ['hset', key: string, field: string, value: string] | ['hdel', key: string, field: string] | ['del', key: string] | ['setex', key: string, value: string];

/** Applies `writes` in one script, only while the lease still names `holder`; false: nothing written. */
async function fencedWrite(redis: Redis, lease: string, holder: string, writes: readonly StateWrite[]): Promise<boolean> {
  const named = [lease];
  const args: (string | number)[] = [holder, ALERT_REPEAT_SECONDS];
  for (const [op, key, ...rest] of writes) {
    let at = named.indexOf(key);
    if (at < 0) at = named.push(key) - 1;
    args.push(op, at + 1, ...rest);
  }
  return Number(await redis.eval(WRITE_SCRIPT, named.length, ...named, ...args)) === 1;
}

/** An API process's report, for its time alone. */
const apiReportSchema = z.object({ atMs: msSchema });
/** The newest report of an API process seen, and when it was last looked for. */
const apiSeenSchema = z.object({ reportMs: msSchema, checkedAt: msSchema });
const heartbeatSchema = z.object({ at: z.string() });
const STREAM_ID = /^([0-9]{1,15})-[0-9]{1,20}$/;
/** Kinds the lease holder checks (kv_down is each process's own). */
const CHECKED = alertKinds.filter((kind): kind is Exclude<AlertKind, 'kv_down'> => kind !== 'kv_down');
/** `alert:state`'s field for {@link DangerTold}. */
const DANGER_FIELD = 'danger:told';
/** `alert:state`'s field for {@link apiSeenSchema}. */
const API_FIELD = 'api:beat';
/** `alert:state`'s field for {@link BrakesSeen}. */
const BRAKES_FIELD = 'brakes:seen';
/** `alert:state`'s field for when the checker first saw no backup run at all. */
const BACKUP_EMPTY_FIELD = 'backup:empty';
/** `alert:state`'s field for the checks in a row whose database read failed. */
const DB_FAILS_FIELD = 'db:fails';
/** `alert:state`'s field for partition_xid_age's line as last read (the card shows it). */
const XID_LINE_FIELD = 'xid:line';
/** `MEMORY USAGE` samples per stream. */
const STREAM_MEMORY_SAMPLES = 5;

type Reading<T> = { ok: true; value: T } | { ok: false };
const settle = <T>(promise: Promise<T>): Promise<Reading<T>> =>
  promise.then(
    (value) => ({ ok: true as const, value }),
    () => ({ ok: false as const }),
  );

/** kv-core answered with an error (an ioredis ReplyError, e.g. OOM under noeviction), as opposed to not answering. */
function isReplyError(error: unknown): boolean {
  return error instanceof Error && error.name === 'ReplyError';
}

const idle = (): AlertTick => ({ checked: false, kvDown: false, sent: [] });

export class AlertChecker {
  private readonly holder = randomUUID();
  private readonly now: () => number;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<AlertTick> | null = null;
  /** Set by `stop()`: no run starts and nothing is sent after it. */
  private stopping = false;
  // kv_down, this process's own.
  private kvDownSince: number | null = null;
  private kvDownSentAt = Number.NEGATIVE_INFINITY;
  /** The reason of this episode's last delivered firing message (null: none went out). */
  private kvDownTold: KvDownReason | null = null;
  /** Runs in a row that reached kv-core while kv_down holds. */
  private kvGoodRuns = 0;
  /** The reason the due clear names (null: no clear due). */
  private kvClearDue: KvDownReason | null = null;
  private kvMuteUntil = 0;

  constructor(private readonly options: AlertCheckerOptions) {
    this.now = options.now ?? Date.now;
  }

  /** Whether a channel is set up (none: the checker never runs). */
  get enabled(): boolean {
    return alertsSetUp(this.options.settings);
  }

  /** The panel's card (rejects when Valkey does not answer). */
  status(nowMs: number): Promise<AdminSystemAlerts> {
    return readAlertStatus(this.options.redis, this.options.keys, this.options.settings, nowMs);
  }

  /** The panel's test message to every channel that is set up. */
  sendTest(nowMs: number): Promise<AlertSendResult[]> {
    const { redis, keys, settings, fetch, log, sendTimeoutMs } = this.options;
    return sendAlertTest(redis, keys, settings, nowMs, { fetch, log, timeoutMs: sendTimeoutMs });
  }

  start(): void {
    const every = this.options.everyMs ?? ALERT_CHECK_EVERY_MS;
    if (!this.enabled || every <= 0 || this.timer || this.stopping) return;
    this.timer = setInterval(() => void this.tick(), every);
    this.timer.unref();
  }

  /**
   * Stops: no run starts and nothing is sent after this; waits up to 2 s for
   * a check on its way, and hands the lease back only when none is running
   * (a check still running may yet write its state, fenced on the lease,
   * which then runs out on its own). Never throws.
   */
  async stop(): Promise<void> {
    this.stopping = true;
    clearInterval(this.timer);
    this.timer = undefined;
    if (this.running) await within(this.running, STOP_WAIT_MS).catch(() => undefined);
    if (this.running !== null) return;
    const { redis, keys } = this.options;
    if (!this.enabled || redis.status !== 'ready') return;
    await within(redis.eval(RELEASE_SCRIPT, 1, keys.alertLease(), this.holder), 1_000).catch(() => undefined);
  }

  /** One run (a run already on its way is answered instead). Never rejects. */
  tick(): Promise<AlertTick> {
    if (!this.enabled || this.stopping) return Promise.resolve(idle());
    this.running ??= this.run()
      .catch((error: unknown) => {
        this.options.log.warn({ errorKind: error instanceof Error ? error.name : 'unknown' }, 'alert: the check failed');
        return idle();
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  private kv<T>(promise: Promise<T>): Promise<T> {
    return within(promise, KV_TIMEOUT_MS);
  }

  /** Sends to every channel (nothing once stopping). */
  private send(message: AlertMessage): Promise<AlertSendResult[]> {
    if (this.stopping) return Promise.resolve([]);
    return sendAlert(this.options.settings, message, { fetch: this.options.fetch, log: this.options.log, timeoutMs: this.options.sendTimeoutMs });
  }

  private async run(): Promise<AlertTick> {
    const { redis, keys } = this.options;
    const now = this.now();
    let lease: { held: boolean; kvMuteUntil: number } | null = null;
    let reason: KvDownReason = 'unreachable';
    if (redis.status === 'ready') {
      try {
        const answer = (await this.kv(redis.eval(LEASE_SCRIPT, 2, keys.alertLease(), keys.alertMute('kv_down'), this.holder, ALERT_LEASE_SECONDS))) as [number, string];
        lease = { held: Number(answer[0]) === 1, kvMuteUntil: msOf(answer[1]) ?? 0 };
      } catch (error) {
        if (isReplyError(error)) reason = 'refusing';
      }
    }
    if (lease === null) return { checked: false, kvDown: true, sent: await this.kvDown(now, reason) };
    this.kvMuteUntil = lease.kvMuteUntil;
    const sent = await this.kvBack(now);
    if (!lease.held) return { checked: false, kvDown: false, sent };
    sent.push(...(await this.check(now)));
    return { checked: true, kvDown: false, sent };
  }

  /**
   * kv-core does not answer, or refuses the lease's write: this process says
   * so itself, at most once in 30 minutes (counted on delivery), unless
   * kv_down was muted.
   */
  private async kvDown(now: number, reason: KvDownReason): Promise<AlertTick['sent']> {
    this.kvDownSince ??= now;
    this.kvGoodRuns = 0;
    if (now < this.kvMuteUntil || now - this.kvDownSentAt < ALERT_KV_DOWN_EVERY_MS) return [];
    const usedRatio = reason === 'refusing' ? await this.kvUsedRatio() : null;
    const results = await this.send(alertMessage(this.options.settings.locale, { kind: 'kv_down', role: this.options.role, reason, usedRatio }, 'firing', now));
    const delivered = results.some((r) => r.ok);
    if (delivered) {
      this.kvDownSentAt = now;
      this.kvDownTold = reason;
    }
    return [{ kind: 'kv_down', state: 'firing', delivered }];
  }

  /** kv-core's used share of its maxmemory, when `INFO memory` answers (null otherwise, or with no maxmemory). */
  private async kvUsedRatio(): Promise<number | null> {
    const info = await this.kv(this.options.redis.info('memory')).catch(() => null);
    if (info === null) return null;
    const used = infoField(info, 'used_memory');
    const max = infoField(info, 'maxmemory');
    return used === null || max === null || max <= 0 ? null : used / max;
  }

  /** kv-core answers: after 5 such runs in a row, the clear of this process's kv_down, if it sent one. */
  private async kvBack(now: number): Promise<AlertTick['sent']> {
    if (this.kvDownSince !== null) {
      this.kvGoodRuns += 1;
      if (this.kvGoodRuns >= ALERT_CLEAR_AFTER_CHECKS) {
        this.kvDownSince = null;
        this.kvGoodRuns = 0;
        this.kvClearDue = this.kvDownTold ?? this.kvClearDue;
        this.kvDownTold = null;
      }
    }
    if (this.kvClearDue === null) return [];
    if (now < this.kvMuteUntil) {
      this.kvClearDue = null;
      return [];
    }
    const figure: AlertFigure = { kind: 'kv_down', role: this.options.role, reason: this.kvClearDue, usedRatio: null };
    const results = await this.send(alertMessage(this.options.settings.locale, figure, 'cleared', now));
    const delivered = results.some((r) => r.ok);
    const { redis, keys } = this.options;
    await this.kv(recordChannels(redis, keys, results, now)).catch(() => undefined);
    if (delivered) {
      this.kvClearDue = null;
      const entry: AlertEntry = { ...FINE, sentAt: now };
      await this.kv(redis.hset(keys.alertState(), 'kv_down', JSON.stringify(entry))).catch(() => undefined);
    }
    return [{ kind: 'kv_down', state: 'cleared', delivered }];
  }

  /**
   * Whether the lease still names this process, renewing it when it does: a
   * run slowed by its channels keeps the lease it sends under, so no other
   * process takes it mid-run and sends the same starts again.
   */
  private async stillHeld(): Promise<boolean> {
    const { redis, keys } = this.options;
    return Number(await this.kv(redis.eval(RENEW_SCRIPT, 1, keys.alertLease(), this.holder, ALERT_LEASE_SECONDS)).catch(() => 0)) === 1;
  }

  /** The lease holder's checks: read, decide, send (one kind after another), then store the state, fenced on the lease. */
  private async check(now: number): Promise<AlertTick['sent']> {
    const { redis, keys } = this.options;
    const stateKey = keys.alertState();
    const stored = await this.kv(
      (async () => {
        const replies = (await redis
          .pipeline()
          .hgetall(stateKey)
          .mget(...CHECKED.map((kind) => keys.alertMute(kind)))
          .mget(...CHECKED.map((kind) => keys.alertSent(kind)))
          .exec()) ?? [];
        const failed = replies.find(([error]) => error !== null);
        if (replies.length !== 3 || failed) throw failed?.[0] ?? new Error('no answer');
        return { state: replies[0]![1] as Record<string, string>, mutes: replies[1]![1] as (string | null)[], sent: replies[2]![1] as (string | null)[] };
      })(),
    ).catch(() => null);
    if (stored === null) {
      this.options.log.warn({ step: 'state' }, 'alert: the checker\'s state could not be read; checks skipped');
      return [];
    }

    const [beat, memory, streams, dead, failed, snapshot, kvCopy, ops, crashes, db, brakes, codes, apiReport] = await Promise.all([
      settle(this.kv(redis.get(keys.workerHeartbeat()))),
      settle(this.kv(redis.info('memory'))),
      settle(this.kv(streamHealth(redis, keys, now))),
      settle(this.kv(this.deadNewest())),
      settle(this.kv(this.failedGroups(now))),
      settle(this.kv(redis.get(keys.statsLive()))),
      settle(this.kv(readKvCopy(redis, keys))),
      settle(this.kv(this.opsRecords(now))),
      settle(this.kv(newCrashesLastHour(redis, keys, now))),
      settle(within(this.options.readDb(now), DB_TIMEOUT_MS)),
      settle(within(Promise.resolve(this.options.brakes?.() ?? null), DB_TIMEOUT_MS)),
      settle(this.kv(this.codesFailed(now))),
      settle(this.kv(this.newestApiReport())),
    ]);

    const writes: StateWrite[] = [];
    const verdicts = new Map<AlertKind, AlertVerdict>();

    // worker_down: the beat key goes 90 s after the last beat, so the newest beat seen is kept.
    if (beat.ok) {
      let beatMs = beatMsOf(beat.value);
      if (beatMs !== null) writes.push(['hset', stateKey, 'beat', String(beatMs)]);
      else {
        beatMs = msOf(stored.state['beat']) ?? now - BEAT_KEY_LIFE_MS;
        if (stored.state['beat'] === undefined) writes.push(['hset', stateKey, 'beat', String(beatMs)]);
      }
      verdicts.set('worker_down', workerDownVerdict(beatMs, now));
    }
    if (memory.ok) {
      const used = infoField(memory.value, 'used_memory');
      if (used !== null) verdicts.set('kv_memory', kvMemoryVerdict(used, infoField(memory.value, 'maxmemory')));
    }
    if (streams.ok) {
      // A stream whose waiting cannot be read keeps its run and its last count; with none read, no verdict.
      let read = false;
      const runs = streams.value.map((s) => {
        const waiting = streamWaiting(s);
        const before = parsed(lagSchema, stored.state[`lag:${s.name}`]) ?? { checks: 0, waiting: null };
        if (waiting === null) return { name: s.name, ...before };
        read = true;
        const run = { checks: waiting > ALERT_STREAM_WAITING_LINE ? Math.min(before.checks + 1, 1_000_000) : 0, waiting };
        writes.push(['hset', stateKey, `lag:${s.name}`, JSON.stringify(run)]);
        return { name: s.name, ...run };
      });
      if (read) verdicts.set('stream_lag', streamLagVerdict(runs));
      if (dead.ok) {
        verdicts.set('dead_letters', deadLettersVerdict(streams.value.map((s) => ({ name: s.name, dead: s.dead, newestMs: dead.value[s.name] ?? null })), now));
      }
    }
    if (codes.ok) verdicts.set('codes_not_sent', codesNotSentVerdict(codes.value, (parsed(entrySchema, stored.state['codes_not_sent']) ?? FINE).since !== null));
    if (apiReport.ok) {
      // An API process that runs this check is alive itself. A stopped one removes its report, so the newest one seen is
      // kept; the silence counts from now when none was ever seen, or when the checks themselves had stopped (kv-core
      // was away, and with it every report).
      const before = parsed(apiSeenSchema, stored.state[API_FIELD]);
      const known = before !== null && now - before.checkedAt <= ALERT_API_REPORT_MS ? before.reportMs : now;
      const seen = this.options.role === 'api' ? now : Math.max(apiReport.value ?? 0, known);
      writes.push(['hset', stateKey, API_FIELD, JSON.stringify({ reportMs: seen, checkedAt: now } satisfies z.infer<typeof apiSeenSchema>)]);
      verdicts.set('api_down', apiDownVerdict(seen, now));
    }
    if (failed.ok) verdicts.set('jobs_failed', jobsFailedVerdict(failed.value));
    if (crashes.ok) verdicts.set('app_crash', appCrashVerdict(crashes.value));
    if (snapshot.ok) {
      // Each figure is read on its own, so a change elsewhere in the snapshot never silences it; no snapshot, or one
      // written before the figure: no verdict.
      const overdue = parsed(OVERDUE_FIGURE, snapshot.value)?.db.reportsOverdue ?? null;
      if (overdue !== null) verdicts.set('reports_overdue', reportsOverdueVerdict(overdue));
      const disk = parsed(DISK_FIGURE, snapshot.value)?.disk ?? null;
      if (disk !== null) verdicts.set('disk', diskVerdict(disk));
      const photoWait = parsed(PHOTO_WAIT_FIGURE, snapshot.value)?.db.photoWait ?? null;
      if (photoWait !== null) verdicts.set('photos_waiting', photosWaitingVerdict(photoWait, now));
    }
    if (db.ok) {
      // With no run at all, the 26 h count from when this table was first seen empty.
      const { newest, lastDoneMs } = db.value.backup;
      let emptySince = now;
      if (newest === null) {
        const seen = msOf(stored.state[BACKUP_EMPTY_FIELD]);
        if (seen === null) writes.push(['hset', stateKey, BACKUP_EMPTY_FIELD, String(now)]);
        else emptySince = seen;
      } else if (stored.state[BACKUP_EMPTY_FIELD] !== undefined) writes.push(['hdel', stateKey, BACKUP_EMPTY_FIELD]);
      // The kv-core copies' part needs its own read: without it, backup stays as it was.
      if (kvCopy.ok) verdicts.set('backup', withKvCopy(backupVerdict(newest, lastDoneMs, now, emptySince), kvCopyVerdict(kvCopy.value, now), lastDoneMs, now));
      verdicts.set('partitions', partitionsVerdict(db.value.partitions));
      verdicts.set('restore_drill', restoreDrillVerdict(db.value.drill, now, db.value.oldestBackupMs));
      verdicts.set('partition_xid_age', partitionXidAgeVerdict(db.value.partitions, db.value.freezeMaxAge));
      const xidLine = String(partitionXidAgeLine(db.value.freezeMaxAge));
      if (stored.state[XID_LINE_FIELD] !== xidLine) writes.push(['hset', stateKey, XID_LINE_FIELD, xidLine]);
      if (ops.ok) verdicts.set('store_ack', storeAckVerdict(ops.value.iapAck, db.value.playUnacknowledged));
    }
    // db_down: the run of failed database reads, kept in kv-core so another holder carries it on; a read that answers ends it.
    const dbFails = db.ok ? 0 : Math.min((msOf(stored.state[DB_FAILS_FIELD]) ?? 0) + 1, 1_000_000);
    if (String(dbFails) !== (stored.state[DB_FAILS_FIELD] ?? '0')) writes.push(['hset', stateKey, DB_FAILS_FIELD, String(dbFails)]);
    verdicts.set('db_down', dbDownVerdict(dbFails));
    if (ops.ok) {
      // A stream's waiting entries and their age come from the streams' read; without it they are unknown, and
      // with no other part holding the kind stays as it was.
      const health = streams.ok ? streams.value : [];
      const readings = ops.value.wb.map((record) => {
        const s = health.find((h) => h.name === record.name);
        return { ...record, waiting: s === undefined ? null : writeBehindWaiting(s), lagMs: s?.lagMs ?? null };
      });
      const verdict = writeBehindStuckVerdict(readings, now);
      if (verdict !== null) verdicts.set('write_behind_stuck', verdict);
    }

    const steps: { kind: AlertKind; step: AlertStep; message: AlertMessage | null }[] = [];
    CHECKED.forEach((kind, i) => {
      const verdict = verdicts.get(kind);
      if (verdict === undefined) return;
      const previous = parsed(entrySchema, stored.state[kind]) ?? FINE;
      const muteUntil = msOf(stored.mutes[i]) ?? 0;
      const step = alertStep(previous, verdict.firing, now, { muted: muteUntil > now, repeatKeyHeld: stored.sent[i] !== null && stored.sent[i] !== undefined });
      const locale = this.options.settings.locale;
      const message = step.send === null ? null : step.send === 'firing' && verdict.firing ? alertMessage(locale, verdict.figure, 'firing', now) : alertMessage(locale, kind, 'cleared', now);
      steps.push({ kind, step, message });
    });

    const sent: AlertTick['sent'] = [];
    const results: AlertSendResult[] = [];
    // Before each send the lease is checked and renewed: a holder whose lease moved on sends no more and saves
    // nothing (the new holder decides); null says so.
    const deliver = async (kind: AlertKind, message: AlertMessage): Promise<boolean | null> => {
      if (!(await this.stillHeld())) {
        this.options.log.warn(
          { step: 'lease' },
          sent.length === 0 ? 'alert: the lease moved on during the check; nothing sent or saved' : 'alert: the lease moved on between sends; the rest not sent, nothing saved',
        );
        return null;
      }
      const answers = await this.send(message);
      results.push(...answers);
      const delivered = answers.some((r) => r.ok);
      if (message.state !== 'test') sent.push({ kind, state: message.state, delivered });
      return delivered;
    };
    // One kind after another (each to its channels at once): no burst.
    for (const { kind, step, message } of steps) {
      const delivered = message === null ? false : await deliver(kind, message);
      if (delivered === null) return sent;
      writes.push(['hset', stateKey, kind, JSON.stringify(afterSend(step, delivered, now))]);
      if (step.ended) writes.push(['del', keys.alertSent(kind)]);
      if (delivered && step.send === 'firing') writes.push(['setex', keys.alertSent(kind), String(now)]);
    }
    const danger = db.ok ? db.value.danger : undefined;
    if (danger !== undefined) {
      const told = parsed(dangerSchema, stored.state[DANGER_FIELD]);
      const before = parsed(entrySchema, stored.state['danger']) ?? FINE;
      const figure = dangerStep(told, danger, now, (msOf(stored.mutes[CHECKED.indexOf('danger')]) ?? 0) > now);
      let { sentAt } = before;
      if (figure !== null) {
        const delivered = await deliver('danger', alertMessage(this.options.settings.locale, figure, 'firing', now));
        if (delivered === null) return sent;
        if (delivered) {
          sentAt = now;
          writes.push(['hset', stateKey, DANGER_FIELD, JSON.stringify({ newestMs: danger.newestMs!, toldAt: now } satisfies DangerTold)]);
        }
      }
      const since = danger.newestMs === null ? null : (before.since ?? now);
      writes.push(['hset', stateKey, 'danger', JSON.stringify({ ...FINE, since, sentAt } satisfies AlertEntry)]);
    }
    const closed = brakes.ok ? brakes.value : null;
    if (closed !== null) {
      const { locale } = this.options.settings;
      const before = parsed(brakesSchema, stored.state[BRAKES_FIELD]) ?? NONE_CLOSED;
      const { seen, remind, opened } = brakeStep(before, closed, now, (msOf(stored.mutes[CHECKED.indexOf('brake')]) ?? 0) > now);
      let sentAt = parsed(entrySchema, stored.state['brake'])?.sentAt ?? null;
      if (opened.length > 0) {
        const delivered = await deliver('brake', alertMessage(locale, { kind: 'brake', opened }, 'cleared', now));
        if (delivered === null) return sent;
        if (delivered) sentAt = now;
        // Until a channel took it they stay remembered as closed, so the next check says it.
        else for (const id of opened) seen.closed[id] = before.closed[id]!;
      }
      if (remind !== null) {
        const delivered = await deliver('brake', alertMessage(locale, remind, 'firing', now));
        if (delivered === null) return sent;
        if (delivered) seen.remindedAt = sentAt = now;
      }
      const since = closed.length === 0 ? null : Math.min(...closed.map(({ id }) => seen.closed[id]!.since));
      writes.push(['hset', stateKey, BRAKES_FIELD, JSON.stringify(seen)], ['hset', stateKey, 'brake', JSON.stringify({ ...FINE, since, sentAt } satisfies AlertEntry)]);
    }
    for (const [field, value] of Object.entries(channelFields(results, now))) writes.push(['hset', keys.alertChannels(), field, value]);

    if (writes.length > 0) {
      const saved = await this.kv(fencedWrite(redis, keys.alertLease(), this.holder, writes)).catch(() => null);
      if (saved === false) this.options.log.warn({ step: 'lease' }, 'alert: the lease moved on; the checker\'s state was not saved');
      if (saved === null) this.options.log.warn({ step: 'state' }, 'alert: the checker\'s state was not saved');
    }
    return sent;
  }

  /** The numbers that got no code since the last one that went out: in the last half hour, and all of them. */
  private async codesFailed(now: number): Promise<{ recent: number; all: number }> {
    const { redis, keys } = this.options;
    const [recent, all] = await Promise.all([redis.zcount(keys.opsCodesFailed(), now - ALERT_CODES_WINDOW_MS, '+inf'), redis.zcard(keys.opsCodesFailed())]);
    return { recent, all };
  }

  /** When an API process last wrote its report (null: none is there). */
  private async newestApiReport(): Promise<number | null> {
    const reports = await this.options.redis.hgetall(this.options.keys.providersApplied());
    const times = Object.entries(reports).flatMap(([field, value]) => (field.startsWith('api:') ? (parsed(apiReportSchema, value)?.atMs ?? []) : []));
    return times.length === 0 ? null : Math.max(...times);
  }

  /** The time of each dead-letter stream's newest entry (its id is the time it failed). */
  private async deadNewest(): Promise<Record<string, number | null>> {
    const { redis, keys } = this.options;
    const pipeline = redis.pipeline();
    for (const name of writeBehindStreams) pipeline.xrevrange(keys.streamDead(name), '+', '-', 'COUNT', 1);
    const replies = (await pipeline.exec()) ?? [];
    const newest: Record<string, number | null> = {};
    writeBehindStreams.forEach((name, i) => {
      const [error, entries] = replies[i] ?? [new Error('no answer'), null];
      if (error) throw error;
      const first: unknown = Array.isArray(entries) ? (entries as unknown[])[0] : null;
      const id: unknown = Array.isArray(first) ? (first as unknown[])[0] : null;
      const match = typeof id === 'string' ? STREAM_ID.exec(id) : null;
      newest[name] = match ? Number(match[1]) : null;
    });
    return newest;
  }

  /**
   * The ops records in one pipeline: each write-behind stream's consumer
   * record (`ops:wb:<stream>`) and sampled memory, and today's Play
   * acknowledgements and consumes that ended without one (`ops:iap:ack`).
   */
  private async opsRecords(now: number): Promise<{ wb: Omit<WriteBehindReading, 'waiting' | 'lagMs'>[]; iapAck: { gaveUp: number; refused: number } }> {
    const { redis, keys } = this.options;
    const day = utcDay(now);
    const pipeline = redis.pipeline();
    for (const name of writeBehindStreams) {
      pipeline.hgetall(keys.opsWriteBehind(name));
      pipeline.memory('USAGE', keys.stream(name), 'SAMPLES', STREAM_MEMORY_SAMPLES);
    }
    pipeline.hmget(keys.opsIapAck(), `${day}:gave_up`, `${day}:refused`);
    const replies = (await pipeline.exec()) ?? [];
    const at = (i: number): unknown => {
      const [error, value] = replies[i] ?? [new Error('no answer'), null];
      if (error) throw error;
      return value;
    };
    // A stream's memory that does not answer (an error reply) is unknown for that stream alone.
    const bytesAt = (i: number): number | null => {
      const [error, value] = replies[i] ?? [new Error('no answer'), null];
      return !error && typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
    };
    const wb = writeBehindStreams.map((name, i) => {
      const record = (at(2 * i) ?? {}) as Record<string, string>;
      return {
        name,
        deliveries: msOf(record['deliveries']),
        shortfallToday: msOf(record[`shortfall:${day}`]) ?? 0,
        flushedAtMs: msOf(record['flushedAt']),
        bytes: bytesAt(2 * i + 1),
      };
    });
    const ack = at(2 * writeBehindStreams.length) as (string | null)[];
    return { wb, iapAck: { gaveUp: msOf(ack[0]) ?? 0, refused: msOf(ack[1]) ?? 0 } };
  }

  /** Failed jobs of the last 10 minutes by queue and job name, read only where a queue's window holds more than the line. */
  private async failedGroups(now: number): Promise<{ queue: string; name: string; count: number }[]> {
    const { redis } = this.options;
    const from = String(now - ALERT_JOBS_FAILED_WINDOW_MS);
    const keyOf = (queue: string) => `${this.options.queuePrefix}:${queue}:failed`;
    const counts = redis.pipeline();
    for (const queue of activeQueueNames) counts.zcount(keyOf(queue), from, '+inf');
    const replies = (await counts.exec()) ?? [];
    const busy = activeQueueNames.filter((_, i) => {
      const [error, count] = replies[i] ?? [new Error('no answer'), 0];
      if (error) throw error;
      return Number(count) > ALERT_JOBS_FAILED_LINE;
    });
    const groups: { queue: string; name: string; count: number }[] = [];
    for (const queue of busy) {
      const ids = await redis.zrevrangebyscore(keyOf(queue), '+inf', from, 'LIMIT', 0, JOBS_FAILED_SCAN);
      const byName = new Map<string, number>();
      for (const id of ids) byName.set(jobNameOfId(id), (byName.get(jobNameOfId(id)) ?? 0) + 1);
      for (const [name, count] of byName) groups.push({ queue, name, count });
    }
    return groups;
  }
}

function beatMsOf(raw: string | null): number | null {
  const beat = parsed(heartbeatSchema, raw);
  const ms = beat === null ? NaN : Date.parse(beat.at);
  return Number.isFinite(ms) ? ms : null;
}

function infoField(info: string, name: string): number | null {
  const value = Number(new RegExp(`^${name}:(.*)$`, 'm').exec(info)?.[1]?.trim());
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

// ─── The panel ──────────────────────────────────────────────────────────────

/**
 * The alerts card: each channel (set up or not, its last send, and its last
 * failure while that is newer than its last send) and each kind (firing
 * since, muted until, last sent), read in one pipeline; nothing is read
 * while no channel is set up. Rejects when Valkey does not answer.
 */
export async function readAlertStatus(redis: Redis, keys: KeyBuilder, settings: AlertSettings, nowMs: number): Promise<AdminSystemAlerts> {
  const setUp = alertChannelsOf(settings);
  if (setUp.length === 0) {
    return { at: wireTime(nowMs), setUp: false, channels: alertChannelNames.map((name) => ({ name, setUp: false, lastSentAt: null, lastFailure: null })), kinds: [] };
  }
  const replies = (await redis
    .pipeline()
    .hgetall(keys.alertState())
    .hgetall(keys.alertChannels())
    .mget(...alertKinds.map((kind) => keys.alertMute(kind)))
    .exec()) ?? [];
  const failed = replies.find(([error]) => error !== null);
  if (replies.length !== 3 || failed) throw failed?.[0] ?? new Error('no answer');
  const state = replies[0]![1] as Record<string, string>;
  const channels = replies[1]![1] as Record<string, string>;
  const mutes = replies[2]![1] as (string | null)[];
  const time = (ms: number | null) => (ms === null ? null : wireTime(ms));
  return {
    at: wireTime(nowMs),
    setUp: true,
    channels: alertChannelNames.map((name) => {
      const on = setUp.includes(name);
      const okAt = on ? msOf(channels[`${name}:okAt`]) : null;
      const failAt = on ? msOf(channels[`${name}:failAt`]) : null;
      const code = on ? (channels[`${name}:code`] ?? null) : null;
      return {
        name,
        setUp: on,
        lastSentAt: time(okAt),
        // A failure shows only while it is newer than the channel's last success.
        lastFailure: failAt !== null && code !== null && FAILURE_CODE.test(code) && (okAt === null || failAt > okAt) ? { at: wireTime(failAt), code } : null,
      };
    }),
    kinds: alertKinds.map((kind, i) => {
      const entry = parsed(entrySchema, state[kind]) ?? FINE;
      const muteUntil = msOf(mutes[i]);
      return {
        kind,
        state: entry.since === null ? ('fine' as const) : ('firing' as const),
        since: time(entry.since),
        mutedUntil: muteUntil !== null && muteUntil > nowMs ? wireTime(muteUntil) : null,
        lastSentAt: time(entry.sentAt),
        ...(kind === 'partition_xid_age' ? { line: msOf(state[XID_LINE_FIELD]) } : {}),
      };
    }),
  };
}

/** Mutes a kind until `untilMs` (the key goes then). */
export async function muteAlert(redis: Redis, keys: KeyBuilder, kind: AlertKind, untilMs: number, nowMs: number): Promise<void> {
  await redis.set(keys.alertMute(kind), String(untilMs), 'PX', Math.max(1, untilMs - nowMs));
}

/** The panel's test message, to every channel that is set up; each channel's outcome is kept for the card (best effort). */
export async function sendAlertTest(
  redis: Redis,
  keys: KeyBuilder,
  settings: AlertSettings,
  nowMs: number,
  options: AlertSendOptions,
): Promise<AlertSendResult[]> {
  const results = await sendAlert(settings, alertTestMessage(settings.locale, nowMs), options);
  await within(recordChannels(redis, keys, results, nowMs), KV_TIMEOUT_MS).catch(() => undefined);
  return results;
}
