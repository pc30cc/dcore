import { Redis, ReplyError } from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ALERT_BRAKE_REMINDER_MS,
  ALERT_CRASH_LINE,
  ALERT_DB_DOWN_CHECKS,
  ALERT_DEAD_LETTER_WINDOW_MS,
  ALERT_JOBS_FAILED_LINE,
  ALERT_PARTITION_DROP_LATE_MS,
  ALERT_PARTITION_XID_AGE_MARGIN,
  ALERT_STORE_ACK_LATE_MS,
  ALERT_STREAM_LAG_CHECKS,
  ALERT_STREAM_WAITING_LINE,
  ALERT_WB_DELIVERIES_LINE,
  ALERT_WB_FLUSH_LATE_MS,
  ALERT_WB_STREAM_BYTES_LINE,
  ALERT_WORKER_BEAT_MS,
  BACKUP_LATE_MS,
  RESTORE_DRILL_LATE_MS,
  alertKinds,
  backupOutcome,
  brakeIds,
  restoreDrillOutcome,
  type ClosedBrake,
} from '../../src/index.js';
import {
  ALERT_CLEAR_AFTER_CHECKS,
  ALERT_KV_DOWN_EVERY_MS,
  ALERT_REPEAT_SECONDS,
  AlertChecker,
  alertLocales,
  alertMessage,
  alertStep,
  alertTestMessage,
  alertText,
  alertTime,
  alertDbReadsOf,
  appCrashVerdict,
  backupVerdict,
  apiDownVerdict,
  brakeStep,
  codesNotSentVerdict,
  dangerStep,
  diskVerdict,
  countNewCrash,
  createKeys,
  dbDownVerdict,
  deadLettersVerdict,
  jobsFailedVerdict,
  kvCopyOf,
  kvCopyVerdict,
  kvMemoryVerdict,
  muteAlert,
  partitionXidAgeLine,
  partitionXidAgeVerdict,
  partitionsVerdict,
  readAlertStatus,
  photosWaitingVerdict,
  reportsOverdueVerdict,
  restoreDrillVerdict,
  sendAlert,
  sendAlertTest,
  storeAckVerdict,
  streamLagVerdict,
  utcDay,
  withKvCopy,
  workerDownVerdict,
  writeBehindStuckVerdict,
  writeBehindWaiting,
  type AlertCheckerOptions,
  type AlertDbReads,
  type AlertEntry,
  type AlertFigure,
  type AlertSettings,
  type AlertTick,
  type Fetch,
  type WriteBehindReading,
} from '../../src/server/index.js';
import { dropPrefix, hasRedis, testPrefix, testRedis } from './support.js';

const TOKEN = '123456789:AAbbCCddEEffGGhhIIjjKKllMMnn_-0123';
const CHAT = '-1009876543210';
const HOOK = 'https://hooks.example.test/p/zz-very-private-path';
const telegramOnly: AlertSettings = { telegram: { botToken: TOKEN, chatId: CHAT }, webhookUrl: null, locale: 'en' };
const both: AlertSettings = { telegram: { botToken: TOKEN, chatId: CHAT }, webhookUrl: HOOK, locale: 'en' };
const none: AlertSettings = { telegram: null, webhookUrl: null, locale: 'fa' };

/** ioredis's error for a reply Valkey answered with an error (e.g. OOM under noeviction). */
const OomError = ReplyError as new (message: string) => Error;
const OOM = "OOM command not allowed when used memory > 'maxmemory'.";

const T0 = Date.parse('2026-12-14T10:00:00.000Z');
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

interface Call {
  url: string;
  body: Record<string, unknown>;
}

/** A fake fetch: records each call, answers `status` (or never, when `hang`). */
function fakeFetch(answer: { status?: number; hang?: boolean } = {}) {
  const calls: Call[] = [];
  const fetchFn: Fetch = (input, init) => {
    calls.push({ url: String(input), body: JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<string, unknown> });
    if (answer.hang) return new Promise<Response>(() => undefined);
    return Promise.resolve(new Response('{}', { status: answer.status ?? 200 }));
  };
  return { calls, fetch: vi.fn(fetchFn) };
}

function captureLog() {
  const lines: { object: Record<string, unknown>; message: string }[] = [];
  return { lines, log: { warn: (object: Record<string, unknown>, message: string) => void lines.push({ object, message }) } };
}

/** Every text a message can carry, in every language, for the figures the conditions make. */
const FIGURES: AlertFigure[] = [
  { kind: 'worker_down', beatAgoMs: 4 * MIN },
  { kind: 'kv_memory', ratio: 0.83 },
  { kind: 'backup', why: 'never', lastDoneAgoMs: null },
  { kind: 'backup', why: 'failed', lastDoneAgoMs: 2 * HOUR },
  { kind: 'backup', why: 'late', lastDoneAgoMs: 30 * HOUR },
  { kind: 'backup', why: null, lastDoneAgoMs: 2 * HOUR, kvCopy: { why: 'failed', agoMs: HOUR } },
  { kind: 'backup', why: 'failed', lastDoneAgoMs: 30 * HOUR, kvCopy: { why: 'late', agoMs: 27 * HOUR } },
  { kind: 'backup', why: 'never', lastDoneAgoMs: null, kvCopy: { why: 'kept', agoMs: HOUR } },
  { kind: 'restore_drill', why: 'failed', outcome: 'no_backup', agoMs: HOUR },
  { kind: 'restore_drill', why: 'failed', outcome: 'restore_failed', agoMs: HOUR },
  { kind: 'restore_drill', why: 'failed', outcome: 'checks_failed', agoMs: HOUR },
  { kind: 'restore_drill', why: 'failed', outcome: 'no_room', agoMs: HOUR },
  { kind: 'restore_drill', why: 'failed', outcome: 'interrupted', agoMs: HOUR },
  { kind: 'restore_drill', why: 'failed', outcome: 'copy_left', agoMs: HOUR },
  { kind: 'restore_drill', why: 'late', outcome: 'done', agoMs: 36 * DAY },
  { kind: 'restore_drill', why: 'never', backupsAgoMs: 40 * DAY },
  { kind: 'db_down', checks: 3 },
  { kind: 'write_behind_stuck', streams: [{ name: 'msg', deliveries: 12, shortfall: 3, stale: { waiting: 40, flushAgoMs: 7 * MIN }, bytes: 1.5 * 1_073_741_824 }] },
  { kind: 'write_behind_stuck', streams: [{ name: 'like', stale: { waiting: 5, flushAgoMs: null } }, { name: 'match', deliveries: 10 }] },
  { kind: 'store_ack', gaveUp: 1, refused: 0, unacknowledged: 0 },
  { kind: 'store_ack', gaveUp: 2, refused: 1, unacknowledged: 4 },
  { kind: 'partition_xid_age', parents: [{ parent: 'messages', xidAge: 251_000_000 }, { parent: 'likes', xidAge: 260_500_000 }], line: 250_000_000 },
  { kind: 'dead_letters', streams: [{ name: 'msg', dead: 3 }] },
  { kind: 'stream_lag', streams: [{ name: 'like', waiting: 12_345 }] },
  { kind: 'partitions', parents: [{ parent: 'messages', ahead: 1 }], late: [] },
  { kind: 'partitions', parents: [], late: [{ parent: 'likes', days: 3 }] },
  { kind: 'partitions', parents: [{ parent: 'messages', ahead: 0 }], late: [{ parent: 'likes', days: 40 }] },
  { kind: 'jobs_failed', jobs: [{ queue: 'photo', name: 'process', count: 25 }] },
  { kind: 'photos_waiting', waitedMs: 121 * MIN, lineMinutes: 120 },
  { kind: 'photos_waiting', waitedMs: 95 * MIN, lineMinutes: 90 },
  { kind: 'reports_overdue', count: 3 },
  { kind: 'danger', reports: 2, letters: 0 },
  { kind: 'danger', reports: 1, letters: 3 },
  { kind: 'codes_not_sent', numbers: 4 },
  { kind: 'disk', ratio: 0.84 },
  { kind: 'api_down', silentMs: 4 * MIN },
  { kind: 'app_crash', faults: [{ faultId: '1204', reports: 37 }, { faultId: '9', reports: 21 }] },
  { kind: 'kv_down', role: 'api', reason: 'unreachable', usedRatio: null },
  { kind: 'kv_down', role: 'worker', reason: 'refusing', usedRatio: 0.995 },
  { kind: 'kv_down', role: 'api', reason: 'refusing', usedRatio: null },
];

// ─── The lines ────────────────────────────────────────────────────────────────

describe('the alert conditions, at and under their lines', () => {
  it('worker_down: a beat older than 3 minutes', () => {
    expect(workerDownVerdict(T0 - ALERT_WORKER_BEAT_MS, T0).firing).toBe(false);
    expect(workerDownVerdict(T0 - ALERT_WORKER_BEAT_MS - 1, T0)).toEqual({ firing: true, figure: { kind: 'worker_down', beatAgoMs: ALERT_WORKER_BEAT_MS + 1 } });
  });

  it('kv_memory: 80 % of maxmemory or more; no maxmemory, no line', () => {
    expect(kvMemoryVerdict(80, 100).firing).toBe(true);
    expect(kvMemoryVerdict(79, 100).firing).toBe(false);
    expect(kvMemoryVerdict(10_000, 0).firing).toBe(false);
    expect(kvMemoryVerdict(10_000, null).firing).toBe(false);
  });

  it('backup: the newest run failed, or none succeeded in 26 hours (with no run at all, counted from when the table was first seen empty)', () => {
    const done = backupOutcome.code('done');
    const failed = backupOutcome.code('upload_failed');
    expect(backupVerdict({ outcome: done, finishedAtMs: T0 - BACKUP_LATE_MS }, T0 - BACKUP_LATE_MS, T0, T0).firing).toBe(false);
    expect(backupVerdict({ outcome: done, finishedAtMs: T0 - BACKUP_LATE_MS - 1 }, T0 - BACKUP_LATE_MS - 1, T0, T0)).toMatchObject({ firing: true, figure: { why: 'late' } });
    expect(backupVerdict({ outcome: failed, finishedAtMs: T0 - HOUR }, T0 - 2 * HOUR, T0, T0)).toMatchObject({ firing: true, figure: { why: 'failed', lastDoneAgoMs: 2 * HOUR } });
    expect(backupVerdict(null, null, T0, T0).firing).toBe(false);
    expect(backupVerdict(null, null, T0, T0 - BACKUP_LATE_MS).firing).toBe(false);
    expect(backupVerdict(null, null, T0, T0 - BACKUP_LATE_MS - 1)).toMatchObject({ firing: true, figure: { why: 'never' } });
  });

  it('backup, the kv-core copies\' part: the newest copy run failed (or was kept by a versioned bucket), or ended more than 26 hours ago, while it found KV_BACKUP_S3_URL set', () => {
    const at = (outcome: string, atMs: number) => kvCopyOf({ outcome, at: String(atMs) });
    expect(kvCopyVerdict(null, T0)).toBeNull();
    expect(kvCopyVerdict(at('not_set_up', T0 - 40 * HOUR), T0)).toBeNull();
    expect(kvCopyVerdict(at('done', T0 - BACKUP_LATE_MS), T0)).toBeNull();
    expect(kvCopyVerdict(at('done', T0 - BACKUP_LATE_MS - 1), T0)).toEqual({ why: 'late', agoMs: BACKUP_LATE_MS + 1 });
    for (const outcome of ['not_written', 'offsite_settings', 'upload_failed', 'prune_failed']) {
      expect(kvCopyVerdict(at(outcome, T0 - HOUR), T0), outcome).toEqual({ why: 'failed', agoMs: HOUR });
    }
    // Uploaded, nothing pruned: a sentence of its own.
    expect(kvCopyVerdict(at('offsite_kept', T0 - HOUR), T0)).toEqual({ why: 'kept', agoMs: HOUR });
    // With the database's part: either one fires the kind, the figure carries both.
    const fineDb = backupVerdict({ outcome: backupOutcome.code('done'), finishedAtMs: T0 - HOUR }, T0 - HOUR, T0, T0);
    const failedDb = backupVerdict({ outcome: backupOutcome.code('upload_failed'), finishedAtMs: T0 - HOUR }, T0 - 2 * HOUR, T0, T0);
    expect(withKvCopy(fineDb, null, T0 - HOUR, T0)).toEqual({ firing: false });
    expect(withKvCopy(fineDb, { why: 'failed', agoMs: HOUR }, T0 - HOUR, T0)).toEqual({ firing: true, figure: { kind: 'backup', why: null, lastDoneAgoMs: HOUR, kvCopy: { why: 'failed', agoMs: HOUR } } });
    expect(withKvCopy(failedDb, null, T0 - 2 * HOUR, T0)).toEqual(failedDb);
    expect(withKvCopy(failedDb, { why: 'late', agoMs: 27 * HOUR }, T0 - 2 * HOUR, T0)).toEqual({ firing: true, figure: { kind: 'backup', why: 'failed', lastDoneAgoMs: 2 * HOUR, kvCopy: { why: 'late', agoMs: 27 * HOUR } } });
  });

  it('reads the kv-core copy record as the script writes it, and nothing else', () => {
    expect(kvCopyOf({})).toBeNull();
    expect(kvCopyOf({ outcome: 'done', at: String(T0), size: '1234' })).toEqual({ outcome: 'done', atMs: T0, sizeBytes: 1234 });
    expect(kvCopyOf({ outcome: 'not_set_up', at: String(T0) })).toEqual({ outcome: 'not_set_up', atMs: T0, sizeBytes: null });
    expect(kvCopyOf({ outcome: 'exploded', at: String(T0) })).toBeNull();
    expect(kvCopyOf({ outcome: 'done', at: 'soon' })).toBeNull();
    expect(kvCopyOf({ outcome: 'done', at: '-5' })).toBeNull();
    expect(kvCopyOf({ outcome: 'done', at: String(T0), size: '-1' })).toEqual({ outcome: 'done', atMs: T0, sizeBytes: null });
  });

  it('restore_drill: the newest drill did not end done, or ended more than 35 days ago', () => {
    const done = restoreDrillOutcome.code('done');
    expect(restoreDrillVerdict(null, T0)).toEqual({ firing: false });
    expect(restoreDrillVerdict({ outcome: done, finishedAtMs: T0 - RESTORE_DRILL_LATE_MS }, T0)).toEqual({ firing: false });
    expect(restoreDrillVerdict({ outcome: done, finishedAtMs: T0 - RESTORE_DRILL_LATE_MS - 1 }, T0)).toEqual({
      firing: true,
      figure: { kind: 'restore_drill', why: 'late', outcome: 'done', agoMs: RESTORE_DRILL_LATE_MS + 1 },
    });
    for (const outcome of ['no_backup', 'restore_failed', 'checks_failed', 'no_room', 'interrupted', 'copy_left'] as const) {
      expect(restoreDrillVerdict({ outcome: restoreDrillOutcome.code(outcome), finishedAtMs: T0 - HOUR }, T0), outcome).toEqual({
        firing: true,
        figure: { kind: 'restore_drill', why: 'failed', outcome, agoMs: HOUR },
      });
    }
    // A code the table does not know reads as a failed restore.
    expect(restoreDrillVerdict({ outcome: 9, finishedAtMs: T0 - HOUR }, T0)).toMatchObject({ firing: true, figure: { outcome: 'restore_failed' } });
  });

  it('restore_drill with no drill ever: fires only once the oldest backup run is more than 35 days old', () => {
    expect(restoreDrillVerdict(null, T0, null)).toEqual({ firing: false });
    expect(restoreDrillVerdict(null, T0, T0 - HOUR)).toEqual({ firing: false });
    expect(restoreDrillVerdict(null, T0, T0 - RESTORE_DRILL_LATE_MS)).toEqual({ firing: false });
    expect(restoreDrillVerdict(null, T0, T0 - RESTORE_DRILL_LATE_MS - 1)).toEqual({ firing: true, figure: { kind: 'restore_drill', why: 'never', backupsAgoMs: RESTORE_DRILL_LATE_MS + 1 } });
    // A drill on record: the oldest backup does not matter.
    expect(restoreDrillVerdict({ outcome: restoreDrillOutcome.code('done'), finishedAtMs: T0 - HOUR }, T0, T0 - 400 * DAY)).toEqual({ firing: false });
  });

  it('db_down: the database read failed on 3 checks in a row', () => {
    expect(dbDownVerdict(0)).toEqual({ firing: false });
    expect(dbDownVerdict(ALERT_DB_DOWN_CHECKS - 1)).toEqual({ firing: false });
    expect(dbDownVerdict(ALERT_DB_DOWN_CHECKS)).toEqual({ firing: true, figure: { kind: 'db_down', checks: ALERT_DB_DOWN_CHECKS } });
  });

  it('write_behind_stuck: an entry delivered 10 times, rows missing today, entries waiting over 5 minutes with no flush in 5 minutes, or over 1 GB', () => {
    const quiet: WriteBehindReading = { name: 'msg', deliveries: 0, shortfallToday: 0, flushedAtMs: T0 - MIN, waiting: 0, lagMs: 0, bytes: 2_000 };
    const one = (over: Partial<WriteBehindReading>) => writeBehindStuckVerdict([{ ...quiet, ...over }], T0);
    expect(one({})).toEqual({ firing: false });
    // Nothing recorded yet and nothing waiting: no part holds.
    expect(one({ deliveries: null, flushedAtMs: null, waiting: 0, lagMs: 0, bytes: null })).toEqual({ firing: false });
    // The waiting unknown (the streams' read failed, or entries without their group) and no other part holding: no verdict, the kind stays as it was.
    expect(one({ deliveries: null, flushedAtMs: null, waiting: null, lagMs: null, bytes: null })).toBeNull();
    expect(one({ deliveries: ALERT_WB_DELIVERIES_LINE - 1 })?.firing).toBe(false);
    expect(one({ deliveries: ALERT_WB_DELIVERIES_LINE })).toEqual({ firing: true, figure: { kind: 'write_behind_stuck', streams: [{ name: 'msg', deliveries: ALERT_WB_DELIVERIES_LINE }] } });
    expect(one({ shortfallToday: 1 })).toEqual({ firing: true, figure: { kind: 'write_behind_stuck', streams: [{ name: 'msg', shortfall: 1 }] } });
    // Waiting: the oldest entry and the last flush both older than 5 minutes.
    const late = ALERT_WB_FLUSH_LATE_MS + 1;
    expect(one({ waiting: 3, lagMs: late, flushedAtMs: T0 - ALERT_WB_FLUSH_LATE_MS })?.firing).toBe(false);
    expect(one({ waiting: 3, lagMs: ALERT_WB_FLUSH_LATE_MS, flushedAtMs: T0 - late })?.firing).toBe(false);
    expect(one({ waiting: 0, lagMs: late, flushedAtMs: T0 - late })?.firing).toBe(false);
    // Waiting, or its age, unknown: no verdict, unless another part holds.
    expect(one({ waiting: null, lagMs: late, flushedAtMs: T0 - late })).toBeNull();
    expect(one({ waiting: 3, lagMs: null, flushedAtMs: T0 - late })).toBeNull();
    expect(one({ waiting: null, lagMs: null, deliveries: ALERT_WB_DELIVERIES_LINE })).toEqual({ firing: true, figure: { kind: 'write_behind_stuck', streams: [{ name: 'msg', deliveries: ALERT_WB_DELIVERIES_LINE }] } });
    expect(writeBehindStuckVerdict([{ ...quiet, waiting: null }, { ...quiet, name: 'like', shortfallToday: 1 }], T0)).toEqual({ firing: true, figure: { kind: 'write_behind_stuck', streams: [{ name: 'like', shortfall: 1 }] } });
    expect(one({ waiting: 3, lagMs: late, flushedAtMs: T0 - late })).toEqual({ firing: true, figure: { kind: 'write_behind_stuck', streams: [{ name: 'msg', stale: { waiting: 3, flushAgoMs: late } }] } });
    expect(one({ waiting: 3, lagMs: late, flushedAtMs: null })).toEqual({ firing: true, figure: { kind: 'write_behind_stuck', streams: [{ name: 'msg', stale: { waiting: 3, flushAgoMs: null } }] } });
    // Memory, sampled.
    expect(one({ bytes: ALERT_WB_STREAM_BYTES_LINE })?.firing).toBe(false);
    expect(one({ bytes: ALERT_WB_STREAM_BYTES_LINE + 1 })).toEqual({ firing: true, figure: { kind: 'write_behind_stuck', streams: [{ name: 'msg', bytes: ALERT_WB_STREAM_BYTES_LINE + 1 }] } });
    // Only the streams where something holds are named.
    expect(writeBehindStuckVerdict([quiet, { ...quiet, name: 'like', deliveries: 11, shortfallToday: 2 }], T0)).toEqual({
      firing: true,
      figure: { kind: 'write_behind_stuck', streams: [{ name: 'like', deliveries: 11, shortfall: 2 }] },
    });
  });

  it('write_behind_stuck\'s waiting: pending and undelivered, pending alone when Valkey cannot tell the undelivered, unknown for entries without their group', () => {
    expect(writeBehindWaiting({ group: true, length: 10, pending: 2, undelivered: 3 })).toBe(5);
    // XINFO's lag nil: the pending entries alone.
    expect(writeBehindWaiting({ group: true, length: 10, pending: 4, undelivered: null })).toBe(4);
    expect(writeBehindWaiting({ group: true, length: 10, pending: 0, undelivered: null })).toBe(0);
    // No stream: nothing waits. Entries but no group: unknown.
    expect(writeBehindWaiting({ group: false, length: 0, pending: 0, undelivered: null })).toBe(0);
    expect(writeBehindWaiting({ group: false, length: 3, pending: 0, undelivered: null })).toBeNull();
  });

  it('store_ack: a Play acknowledgement or consume given up or refused today, or a granted purchase unacknowledged after 48 hours', () => {
    expect(storeAckVerdict({ gaveUp: 0, refused: 0 }, 0)).toEqual({ firing: false });
    expect(storeAckVerdict({ gaveUp: 1, refused: 0 }, 0)).toEqual({ firing: true, figure: { kind: 'store_ack', gaveUp: 1, refused: 0, unacknowledged: 0 } });
    expect(storeAckVerdict({ gaveUp: 0, refused: 2 }, 0)).toMatchObject({ firing: true, figure: { refused: 2 } });
    expect(storeAckVerdict({ gaveUp: 0, refused: 0 }, 1)).toMatchObject({ firing: true, figure: { unacknowledged: 1 } });
  });

  it('partition_xid_age: a parent whose oldest partition\'s age(relfrozenxid) is over the server\'s autovacuum_freeze_max_age plus 50 million', () => {
    const setting = 200_000_000;
    const line = setting + ALERT_PARTITION_XID_AGE_MARGIN;
    expect(ALERT_PARTITION_XID_AGE_MARGIN).toBe(50_000_000);
    expect(partitionXidAgeLine(setting)).toBe(250_000_000);
    // At the setting plus 49 million, and at the line itself: fine.
    expect(partitionXidAgeVerdict([{ parent: 'messages', xidAge: setting + 49_000_000 }, { parent: 'likes' }], setting)).toEqual({ firing: false });
    expect(partitionXidAgeVerdict([{ parent: 'messages', xidAge: line }], setting)).toEqual({ firing: false });
    expect(partitionXidAgeVerdict([{ parent: 'messages', xidAge: line + 1 }, { parent: 'likes', xidAge: line + 5 }, { parent: 'swipes', xidAge: 10 }], setting)).toEqual({
      firing: true,
      figure: { kind: 'partition_xid_age', parents: [{ parent: 'likes', xidAge: line + 5 }, { parent: 'messages', xidAge: line + 1 }], line },
    });
    // Another setting moves the line: over 250 million is fine under 400 million, and fires only over 450 million.
    expect(partitionXidAgeVerdict([{ parent: 'messages', xidAge: line + 1 }], 400_000_000)).toEqual({ firing: false });
    expect(partitionXidAgeVerdict([{ parent: 'messages', xidAge: 450_000_000 }], 400_000_000)).toEqual({ firing: false });
    expect(partitionXidAgeVerdict([{ parent: 'messages', xidAge: 450_000_001 }], 400_000_000)).toEqual({
      firing: true,
      figure: { kind: 'partition_xid_age', parents: [{ parent: 'messages', xidAge: 450_000_001 }], line: 450_000_000 },
    });
    expect(partitionXidAgeVerdict([{ parent: 'messages', xidAge: 150_000_001 }], 100_000_000)).toMatchObject({ firing: true, figure: { line: 150_000_000 } });
  });

  it('maps the database package\'s row to the checker\'s reads', () => {
    expect(
      alertDbReadsOf({
        newestBackup: { outcome: 1, finishedMs: T0 - HOUR },
        lastDoneMs: T0 - HOUR,
        oldestBackupMs: T0 - 20 * DAY,
        ahead: [{ parent: 'messages', ahead: 3, xidAge: 1_000, lateMs: 3 * DAY }],
        newestDrill: null,
        playUnacknowledged: 2,
        freezeMaxAge: 200_000_000,
        danger: { reports: 1, letters: 0, newestMs: T0 },
      }),
    ).toEqual({
      backup: { newest: { outcome: 1, finishedAtMs: T0 - HOUR }, lastDoneMs: T0 - HOUR },
      oldestBackupMs: T0 - 20 * DAY,
      drill: null,
      partitions: [{ parent: 'messages', ahead: 3, xidAge: 1_000, lateMs: 3 * DAY }],
      playUnacknowledged: 2,
      freezeMaxAge: 200_000_000,
      danger: { reports: 1, letters: 0, newestMs: T0 },
    });
  });

  it('dead_letters: a dead-letter stream took an entry in the last 10 minutes', () => {
    expect(deadLettersVerdict([{ name: 'msg', dead: 1, newestMs: T0 - ALERT_DEAD_LETTER_WINDOW_MS }], T0).firing).toBe(true);
    expect(deadLettersVerdict([{ name: 'msg', dead: 1, newestMs: T0 - ALERT_DEAD_LETTER_WINDOW_MS - 1 }], T0).firing).toBe(false);
    expect(deadLettersVerdict([{ name: 'msg', dead: 0, newestMs: null }], T0).firing).toBe(false);
  });

  it('stream_lag: waiting above 10,000 for 5 checks running', () => {
    expect(streamLagVerdict([{ name: 'msg', checks: ALERT_STREAM_LAG_CHECKS, waiting: ALERT_STREAM_WAITING_LINE + 1 }]).firing).toBe(true);
    expect(streamLagVerdict([{ name: 'msg', checks: ALERT_STREAM_LAG_CHECKS - 1, waiting: ALERT_STREAM_WAITING_LINE + 1 }]).firing).toBe(false);
  });

  it('partitions: a parent with fewer than 2 periods made ahead', () => {
    expect(partitionsVerdict([{ parent: 'messages', ahead: 2 }]).firing).toBe(false);
    expect(partitionsVerdict([{ parent: 'messages', ahead: 2 }, { parent: 'likes', ahead: 1 }])).toEqual({ firing: true, figure: { kind: 'partitions', parents: [{ parent: 'likes', ahead: 1 }], late: [] } });
  });

  it('partitions: a parent holding a partition more than 2 days past its drop time, in whole days', () => {
    expect(ALERT_PARTITION_DROP_LATE_MS).toBe(2 * DAY);
    expect(partitionsVerdict([{ parent: 'messages', ahead: 3, lateMs: 0 }])).toEqual({ firing: false });
    expect(partitionsVerdict([{ parent: 'messages', ahead: 3, lateMs: DAY }])).toEqual({ firing: false });
    expect(partitionsVerdict([{ parent: 'messages', ahead: 3, lateMs: ALERT_PARTITION_DROP_LATE_MS }])).toEqual({ firing: false });
    expect(partitionsVerdict([{ parent: 'messages', ahead: 3, lateMs: ALERT_PARTITION_DROP_LATE_MS + 1 }])).toEqual({ firing: true, figure: { kind: 'partitions', parents: [], late: [{ parent: 'messages', days: 2 }] } });
    expect(partitionsVerdict([{ parent: 'messages', ahead: 3, lateMs: 3 * DAY + HOUR }, { parent: 'likes', ahead: 1, lateMs: DAY }])).toEqual({
      firing: true,
      figure: { kind: 'partitions', parents: [{ parent: 'likes', ahead: 1 }], late: [{ parent: 'messages', days: 3 }] },
    });
  });

  it('jobs_failed: more than 20 failed jobs of one name in 10 minutes', () => {
    expect(jobsFailedVerdict([{ queue: 'photo', name: 'process', count: ALERT_JOBS_FAILED_LINE }]).firing).toBe(false);
    expect(jobsFailedVerdict([{ queue: 'photo', name: 'process', count: ALERT_JOBS_FAILED_LINE + 1 }]).firing).toBe(true);
  });

  it('app_crash: a new fault with more than 20 reports in an hour', () => {
    expect(appCrashVerdict([])).toEqual({ firing: false });
    expect(appCrashVerdict([{ faultId: '7', reports: ALERT_CRASH_LINE }])).toEqual({ firing: false });
    expect(appCrashVerdict([{ faultId: '7', reports: ALERT_CRASH_LINE + 1 }, { faultId: '8', reports: 3 }])).toEqual({
      firing: true,
      figure: { kind: 'app_crash', faults: [{ faultId: '7', reports: ALERT_CRASH_LINE + 1 }] },
    });
  });

  it('reports_overdue: any open report past its answer time', () => {
    expect(reportsOverdueVerdict(0)).toEqual({ firing: false });
    expect(reportsOverdueVerdict(1)).toEqual({ firing: true, figure: { kind: 'reports_overdue', count: 1 } });
  });

  it('photos_waiting: the oldest photo waited longer than the minutes set, never with none waiting or the minutes at 0', () => {
    const wait = (waitedMs: number, alertMinutes: number) => photosWaitingVerdict({ sinceMs: T0 - waitedMs, alertMinutes }, T0);
    expect(wait(120 * MIN, 120)).toEqual({ firing: false });
    expect(wait(120 * MIN + 1, 120)).toEqual({ firing: true, figure: { kind: 'photos_waiting', waitedMs: 120 * MIN + 1, lineMinutes: 120 } });
    expect(wait(2 * MIN, 1).firing).toBe(true);
    expect(wait(30 * DAY, 0)).toEqual({ firing: false });
    expect(photosWaitingVerdict({ sinceMs: null, alertMinutes: 120 }, T0)).toEqual({ firing: false });
  });
});

describe('a kind\'s step', () => {
  const FINE: AlertEntry = { since: null, sentAt: null, told: false, clearDue: false, fine: 0 };
  const open = { muted: false, repeatKeyHeld: false };
  const held = { muted: false, repeatKeyHeld: true };

  /** `checks` steps of one verdict, a minute apart from `at`: each step's send, and the entry after them. */
  function steps(from: AlertEntry, firing: boolean, checks: number, at: number, options = held) {
    const sends: (string | null)[] = [];
    let ended = false;
    let entry = from;
    for (let i = 0; i < checks; i += 1) {
      const step = alertStep(entry, firing, at + i * MIN, options);
      sends.push(step.send);
      ended ||= step.ended;
      entry = step.entry;
    }
    return { sends, ended, entry };
  }

  it('sends when it starts, again only once its repeat key is gone, and the clear once a firing message went out and 5 fine checks followed', () => {
    const start = alertStep(FINE, true, T0, open);
    expect(start.send).toBe('firing');
    expect(start.entry.since).toBe(T0);
    const told: AlertEntry = { ...start.entry, told: true, sentAt: T0 };
    expect(alertStep(told, true, T0 + MIN, held).send).toBeNull();
    expect(alertStep(told, true, T0 + 6 * HOUR, open).send).toBe('firing');
    const fine = steps(told, false, ALERT_CLEAR_AFTER_CHECKS - 1, T0 + 7 * HOUR);
    expect(fine).toMatchObject({ sends: [null, null, null, null], ended: false, entry: { since: T0, fine: ALERT_CLEAR_AFTER_CHECKS - 1 } });
    const cleared = alertStep(fine.entry, false, T0 + 8 * HOUR, held);
    expect(cleared).toMatchObject({ send: 'cleared', ended: true, entry: { since: null, clearDue: true, fine: 0 } });
  });

  it('keeps a figure hovering at its line one episode: no clear and no new start, until 5 fine checks in a row', () => {
    const told: AlertEntry = { ...alertStep(FINE, true, T0, open).entry, told: true, sentAt: T0 };
    // Over and under the line every other minute, for an hour.
    let entry = told;
    for (let i = 1; i <= 60; i += 1) {
      const step = alertStep(entry, i % 2 === 0, T0 + i * MIN, held);
      expect(step.send, String(i)).toBeNull();
      expect(step.ended, String(i)).toBe(false);
      entry = step.entry;
    }
    expect(entry).toMatchObject({ since: T0, told: true });
    // 4 fine checks, then firing: the same episode, no new start.
    const four = steps(entry, false, ALERT_CLEAR_AFTER_CHECKS - 1, T0 + 2 * HOUR);
    const again = alertStep(four.entry, true, T0 + 3 * HOUR, held);
    expect(again).toMatchObject({ send: null, ended: false, entry: { since: T0, fine: 0 } });
    // 5 fine checks in a row: one clear.
    expect(steps(again.entry, false, ALERT_CLEAR_AFTER_CHECKS, T0 + 4 * HOUR)).toMatchObject({ sends: [null, null, null, null, 'cleared'], ended: true });
  });

  it('sends no clear when no firing message went out', () => {
    expect(alertStep({ ...FINE, since: T0, fine: ALERT_CLEAR_AFTER_CHECKS - 1 }, false, T0 + MIN, open)).toMatchObject({ send: null, ended: true });
  });

  it('sends nothing while muted, and drops a clear that falls in a mute', () => {
    expect(alertStep(FINE, true, T0, { muted: true, repeatKeyHeld: false }).send).toBeNull();
    const told: AlertEntry = { since: T0, sentAt: T0, told: true, clearDue: false, fine: ALERT_CLEAR_AFTER_CHECKS - 1 };
    expect(alertStep(told, false, T0 + MIN, { muted: true, repeatKeyHeld: true })).toMatchObject({ send: null, ended: true, entry: { clearDue: false } });
  });
});

describe('the reminder of what is closed', () => {
  const none = { remindedAt: null, closed: {} };
  const sales = (untilMs: number | null, sinceMs: number | null = T0): ClosedBrake => ({ id: 'open.sales', untilMs, sinceMs, by: 1 });

  it('is due an hour after the closing and every hour after that, and never says who', () => {
    const start = brakeStep(none, [sales(null)], T0, false);
    expect(start).toMatchObject({ remind: null, opened: [] });
    expect(brakeStep(start.seen, [sales(null)], T0 + ALERT_BRAKE_REMINDER_MS - 1, false).remind).toBeNull();
    const first = brakeStep(start.seen, [sales(null)], T0 + ALERT_BRAKE_REMINDER_MS, false);
    expect(first.remind).toEqual({ kind: 'brake', closed: [{ id: 'open.sales', forMs: ALERT_BRAKE_REMINDER_MS, leftMs: null }] });
    const told = { ...first.seen, remindedAt: T0 + HOUR };
    expect(brakeStep(told, [sales(null)], T0 + 2 * HOUR - 1, false).remind).toBeNull();
    expect(brakeStep(told, [sales(null)], T0 + 2 * HOUR, false).remind).not.toBeNull();
  });

  it('counts from when it was first seen closed where nobody noted the time', () => {
    const start = brakeStep(none, [sales(null, null)], T0, false);
    expect(brakeStep(start.seen, [sales(null, null)], T0 + HOUR - 1, false).remind).toBeNull();
    expect(brakeStep(start.seen, [sales(null, null)], T0 + HOUR, false).remind).not.toBeNull();
  });

  it('says once what opened because its time was over, and nothing of what somebody opened', () => {
    const { seen } = brakeStep(none, [sales(T0 + HOUR), { id: 'open.uploads', untilMs: null, sinceMs: T0, by: 1 }], T0, false);
    expect(brakeStep(seen, [], T0 + HOUR, false).opened).toEqual(['open.sales']);
    // Opened by hand, before its time.
    expect(brakeStep(seen, [], T0 + HOUR - 1, false).opened).toEqual([]);
    // Longer closed than it was to be.
    expect(brakeStep(seen, [sales(T0 + 3 * HOUR)], T0 + HOUR, false).opened).toEqual([]);
  });

  it('is silent while muted, and does not catch up later', () => {
    const { seen } = brakeStep(none, [sales(T0 + 2 * HOUR)], T0, false);
    expect(brakeStep(seen, [sales(T0 + 2 * HOUR)], T0 + HOUR, true).remind).toBeNull();
    const over = brakeStep(seen, [], T0 + 2 * HOUR, true);
    expect(over.opened).toEqual([]);
    expect(brakeStep(over.seen, [], T0 + 2 * HOUR + MIN, false).opened).toEqual([]);
  });
});

// ─── The texts ────────────────────────────────────────────────────────────────

describe('the alert texts', () => {
  it('are short, in each language, and say the kind, the figure and the time', () => {
    for (const locale of alertLocales) {
      for (const figure of FIGURES) {
        const message = alertMessage(locale, figure, 'firing', T0);
        expect(message.title.length).toBeGreaterThan(0);
        expect(message.detail.length).toBeGreaterThan(0);
        const text = alertText(locale, message);
        expect(text.split('\n')).toHaveLength(3);
        expect(text.length).toBeLessThan(300);
      }
    }
    expect(alertText('en', alertMessage('en', { kind: 'kv_memory', ratio: 0.83 }, 'firing', T0))).toBe('Alert: kv-core memory is filling up\n83% of maxmemory used\nTime: 14/12/2026, 10:00 UTC');
    expect(alertText('en', alertMessage('en', { kind: 'jobs_failed', jobs: [{ queue: 'photo', name: 'process', count: 25 }] }, 'firing', T0))).toContain('photo/process: 25 in 10 min');
    expect(alertText('en', alertMessage('en', { kind: 'reports_overdue', count: 3 }, 'firing', T0))).toBe('Alert: Reports are past their answer time\nOpen reports older than 24 h: 3\nTime: 14/12/2026, 10:00 UTC');
    expect(alertText('en', alertMessage('en', { kind: 'restore_drill', why: 'failed', outcome: 'checks_failed', agoMs: HOUR }, 'firing', T0))).toBe(
      'Alert: The restore drill is failing\nThe newest drill: the restored copy failed its checks\nTime: 14/12/2026, 10:00 UTC',
    );
    expect(alertText('en', alertMessage('en', { kind: 'restore_drill', why: 'late', outcome: 'done', agoMs: 36 * DAY + HOUR }, 'firing', T0))).toBe(
      'Alert: The restore drill is failing\nLast drill 36 days ago\nTime: 14/12/2026, 10:00 UTC',
    );
    expect(alertText('en', alertMessage('en', { kind: 'restore_drill', why: 'failed', outcome: 'interrupted', agoMs: HOUR }, 'firing', T0)).split('\n')[1]).toBe('The newest drill: it was stopped before the end');
    expect(alertText('en', alertMessage('en', { kind: 'restore_drill', why: 'failed', outcome: 'copy_left', agoMs: HOUR }, 'firing', T0)).split('\n')[1]).toBe(
      'The newest drill: the restored copy could not be dropped and is left on the disk',
    );
    // The kind's title names no database: its kv-core part fires alone too.
    expect(alertText('en', alertMessage('en', { kind: 'backup', why: null, lastDoneAgoMs: HOUR, kvCopy: { why: 'failed', agoMs: HOUR } }, 'firing', T0))).toBe(
      'Alert: Backups are failing\nThe newest kv-core copy failed\nTime: 14/12/2026, 10:00 UTC',
    );
    expect(alertText('en', alertMessage('en', { kind: 'backup', why: 'late', lastDoneAgoMs: 30 * HOUR, kvCopy: { why: 'late', agoMs: 27 * HOUR } }, 'firing', T0))).toBe(
      'Alert: Backups are failing\nLast good database backup 30 h ago; Last kv-core copy 27 h ago\nTime: 14/12/2026, 10:00 UTC',
    );
    expect(alertText('en', alertMessage('en', { kind: 'backup', why: null, lastDoneAgoMs: HOUR, kvCopy: { why: 'kept', agoMs: HOUR } }, 'firing', T0)).split('\n')[1]).toBe(
      'The newest kv-core copy was uploaded, but the bucket keeps old versions',
    );
    expect(alertText('fa', alertMessage('fa', { kind: 'restore_drill', why: 'failed', outcome: 'no_room', agoMs: HOUR }, 'firing', T0)).split('\n')[1]).toBe('آخرین تمرین: جای کافی روی دیسک نبود');
    const kvOnly = alertText('fa', alertMessage('fa', { kind: 'backup', why: null, lastDoneAgoMs: HOUR, kvCopy: { why: 'failed', agoMs: HOUR } }, 'firing', T0)).split('\n');
    expect(kvOnly.slice(0, 2)).toEqual(['هشدار: پشتیبان\u200cگیری مشکل دارد', 'آخرین کپی پایگاه کلید-مقدار اصلی ناموفق بود']);
    // One Persian name for kv-core in every message.
    for (const figure of FIGURES) expect(alertText('fa', alertMessage('fa', figure, 'firing', T0)), figure.kind).not.toContain('kv-core');
  });

  it('say what holds for the database, the write-behind streams, Play acknowledgements and partition ages', () => {
    const line = (figure: AlertFigure, locale: 'en' | 'fa' | 'tr' = 'en') => alertText(locale, alertMessage(locale, figure, 'firing', T0)).split('\n').slice(0, 2);
    expect(line({ kind: 'db_down', checks: 3 })).toEqual(['Alert: The database is not answering', 'No answer on 3 checks in a row']);
    expect(line({ kind: 'restore_drill', why: 'never', backupsAgoMs: 40 * DAY + HOUR })).toEqual(['Alert: The restore drill is failing', 'No restore drill has run yet; backups for 40 days']);
    expect(line({ kind: 'write_behind_stuck', streams: [{ name: 'msg', deliveries: 12, shortfall: 3, stale: { waiting: 40, flushAgoMs: 7 * MIN + 59_000 }, bytes: 1.56 * 1_073_741_824 }] })).toEqual([
      'Alert: A write-behind stream is stuck',
      'msg: an entry delivered 12 times, 3 rows missing from batches today, 40 waiting, last flush 7 min ago, 1.5 GB in memory',
    ]);
    expect(line({ kind: 'write_behind_stuck', streams: [{ name: 'like', stale: { waiting: 5, flushAgoMs: null } }, { name: 'match', deliveries: 10 }] })[1]).toBe('like: 5 waiting, no flush recorded; match: an entry delivered 10 times');
    expect(line({ kind: 'store_ack', gaveUp: 2, refused: 1, unacknowledged: 4 })).toEqual([
      'Alert: Play purchases are not being acknowledged',
      'Play acknowledgements or consumes given up today: 2; Play acknowledgements or consumes refused today: 1; Play purchases not acknowledged after 48 h: 4',
    ]);
    expect(line({ kind: 'store_ack', gaveUp: 0, refused: 0, unacknowledged: 1 })[1]).toBe(`Play purchases not acknowledged after ${ALERT_STORE_ACK_LATE_MS / HOUR} h: 1`);
    const xid: AlertFigure = { kind: 'partition_xid_age', parents: [{ parent: 'likes', xidAge: 260_500_000 }], line: 250_000_000 };
    expect(line(xid)).toEqual(['Alert: Autovacuum is not keeping up', 'Transaction age over 250 million: likes 260 million']);
    expect(line({ ...xid, line: 450_000_000 })[1]).toBe('Transaction age over 450 million: likes 260 million');
    expect(line({ kind: 'db_down', checks: 3 }, 'fa')[0]).toBe('هشدار: پایگاه داده پاسخ نمی\u200cدهد');
    expect(line(xid, 'fa')).toEqual(['هشدار: پاک\u200cسازی خودکار (autovacuum) عقب مانده است', 'سن تراکنش بیش از ۲۵۰ میلیون: likes ۲۶۰ میلیون']);
    expect(line(xid, 'tr')).toEqual(['Uyarı: Autovacuum yetişemiyor', 'İşlem yaşı 250 milyonun üzerinde: likes 260 milyon']);
    // partitions: too few made ahead, and a partition kept past its drop time.
    const partitions: AlertFigure = { kind: 'partitions', parents: [{ parent: 'messages', ahead: 1 }], late: [{ parent: 'likes', days: 3 }] };
    expect(line(partitions)).toEqual(['Alert: Partition upkeep is behind', 'messages: 1 ahead; likes: a partition kept 3 days past its drop time']);
    expect(line({ kind: 'partitions', parents: [], late: [{ parent: 'likes', days: 3 }] })[1]).toBe('likes: a partition kept 3 days past its drop time');
    expect(line(partitions, 'fa')).toEqual(['هشدار: نگهداری پارتیشن\u200cها عقب افتاده است', 'messages: ۱ دوره جلوتر؛ likes: پارتیشنی ۳ روز پس از زمان حذفش مانده است']);
    expect(line(partitions, 'tr')[1]).toBe('messages: 1 dönem ileride; likes: bir bölüm silinme zamanından 3 gün sonra hâlâ duruyor');
    // photos_waiting: how long the oldest has waited, and the minutes set for it as they were set.
    expect(line({ kind: 'photos_waiting', waitedMs: 5 * HOUR + 40 * MIN, lineMinutes: 120 })).toEqual(['Alert: Photos are waiting too long for review', 'The oldest photo in the queue has waited 5 h (alert after 2 h)']);
    expect(line({ kind: 'photos_waiting', waitedMs: 119 * MIN, lineMinutes: 90 })[1]).toBe('The oldest photo in the queue has waited 119 min (alert after 90 min)');
    expect(line({ kind: 'photos_waiting', waitedMs: 3 * HOUR, lineMinutes: 150 })[1]).toBe('The oldest photo in the queue has waited 3 h (alert after 150 min)');
    expect(line({ kind: 'photos_waiting', waitedMs: 5 * HOUR, lineMinutes: 120 }, 'fa')).toEqual([
      'هشدار: عکس\u200cها منتظر بررسی مانده\u200cاند',
      'قدیمی\u200cترین عکس صف ۵ ساعت منتظر مانده است (مرز هشدار: ۲ ساعت)',
    ]);
    expect(line({ kind: 'photos_waiting', waitedMs: 95 * MIN, lineMinutes: 90 }, 'tr')[1]).toBe('Kuyruktaki en eski fotoğraf 95 dk bekledi (uyarı sınırı: 90 dk)');
    for (const locale of alertLocales) {
      for (const kind of ['db_down', 'write_behind_stuck', 'store_ack', 'partition_xid_age', 'partitions', 'photos_waiting'] as const) {
        expect(alertText(locale, alertMessage(locale, kind, 'cleared', T0)).split('\n'), `${locale} ${kind}`).toHaveLength(2);
      }
    }
  });

  it('tell kv-core refusing writes (with its used share when known) from kv-core not answering', () => {
    const refusing = (usedRatio: number | null): AlertFigure => ({ kind: 'kv_down', role: 'worker', reason: 'refusing', usedRatio });
    expect(alertText('en', alertMessage('en', refusing(0.995), 'firing', T0))).toBe('Alert: kv-core is refusing writes\nSeen from the worker; 99% of maxmemory used\nTime: 14/12/2026, 10:00 UTC');
    expect(alertText('en', alertMessage('en', refusing(null), 'firing', T0))).toBe('Alert: kv-core is refusing writes\nSeen from the worker\nTime: 14/12/2026, 10:00 UTC');
    expect(alertText('en', alertMessage('en', { kind: 'kv_down', role: 'api', reason: 'unreachable', usedRatio: null }, 'firing', T0))).toBe('Alert: kv-core is unreachable\nSeen from an API process\nTime: 14/12/2026, 10:00 UTC');
    expect(alertText('en', alertMessage('en', refusing(null), 'cleared', T0))).toBe('Resolved: kv-core is refusing writes\nTime: 14/12/2026, 10:00 UTC');
    for (const locale of alertLocales) {
      const titles = new Set([alertMessage(locale, refusing(0.9), 'firing', T0).title, alertMessage(locale, 'kv_down', 'firing', T0).title]);
      expect(titles.size, locale).toBe(2);
    }
  });

  it('name everything that is closed, each on a line of its own, with how long and until when', () => {
    const closed = [
      { id: 'open.signups' as const, forMs: 2 * HOUR + 5 * MIN, leftMs: 40 * MIN },
      { id: 'open.sales' as const, forMs: HOUR, leftMs: null },
    ];
    const text = (locale: 'fa' | 'en' | 'tr') => alertText(locale, alertMessage(locale, { kind: 'brake', closed }, 'firing', T0)).split('\n');
    expect(text('en')).toEqual([
      'Alert: Part of the app is still closed',
      'new sign-ups: closed for 2 h, opens by itself in 40 min',
      'sales: closed for 60 min, until somebody opens it',
      'Time: 14/12/2026, 10:00 UTC',
    ]);
    expect(text('fa')[1]).toBe('ثبت\u200cنام تازه: ۲ ساعت است که بسته است و ۴۰ دقیقه دیگر خودش باز می\u200cشود');
    expect(text('tr')).toHaveLength(4);
    expect(alertText('fa', alertMessage('fa', { kind: 'brake', opened: ['open.signups', 'open.sales'] }, 'cleared', T0)).split('\n')[0]).toBe('برطرف شد: ثبت\u200cنام تازه، فروش دوباره باز شد؛ زمانش تمام شده بود');
    // A campaign that stopped stays so, and nobody was there to read it on the page.
    const again = (id: (typeof brakeIds)[number]) => alertText('fa', alertMessage('fa', { kind: 'brake', opened: [id] }, 'cleared', T0)).split('\n')[0];
    expect(again('open.campaigns')).toBe('برطرف شد: اعلان به مردم دوباره باز شد؛ زمانش تمام شده بود. اعلانی که ایستاده بود تا نگویید ادامه نمی\u200cدهد');
    expect(again('open.pushes')).toMatch(/ادامه نمی\u200cدهد$/);
    expect(again('open.sales')).not.toContain('ایستاده');
    // All of them at once still fits a message.
    for (const locale of alertLocales) {
      const all = alertText(locale, alertMessage(locale, { kind: 'brake', closed: brakeIds.map((id) => ({ id, forMs: 30 * HOUR, leftMs: 9 * HOUR })) }, 'firing', T0));
      expect(all.split('\n')).toHaveLength(brakeIds.length + 2);
      expect(all.length).toBeLessThan(1_200);
    }
  });

  it('say «برطرف شد» when a kind clears (in Persian) and Resolved in English', () => {
    const fa = alertText('fa', alertMessage('fa', 'backup', 'cleared', T0));
    expect(fa.startsWith('برطرف شد: ')).toBe(true);
    expect(fa.split('\n')).toHaveLength(2);
    expect(alertText('en', alertMessage('en', 'backup', 'cleared', T0))).toBe('Resolved: Backups are failing\nTime: 14/12/2026, 10:00 UTC');
    expect(alertText('tr', alertMessage('tr', 'backup', 'cleared', T0)).startsWith('Giderildi: ')).toBe(true);
  });

  it('name no person, no public id and no secret', () => {
    for (const locale of alertLocales) {
      const texts = [...FIGURES.map((figure) => alertText(locale, alertMessage(locale, figure, 'firing', T0))), ...alertKinds.map((kind) => alertText(locale, alertMessage(locale, kind, 'cleared', T0))), alertText(locale, alertTestMessage(locale, T0))];
      for (const text of texts) {
        expect(text).not.toMatch(/@|https?:|\/\/|bot[0-9]/);
        expect(text).not.toContain(TOKEN);
        expect(text).not.toContain(CHAT);
        // No long number but a count or the time: no id of a member, a photo or a message.
        expect(text).not.toMatch(/[0-9۰-۹]{7,}/);
      }
    }
  });
});

// ─── Sending ──────────────────────────────────────────────────────────────────

describe('sending an alert', () => {
  it('posts the text to the Telegram chat and the JSON to the webhook', async () => {
    const { calls, fetch } = fakeFetch();
    const { lines, log } = captureLog();
    const results = await sendAlert(both, alertMessage('en', { kind: 'partitions', parents: [{ parent: 'messages', ahead: 1 }], late: [] }, 'firing', T0), { fetch, log });
    expect(results).toEqual([
      { channel: 'telegram', ok: true, code: null },
      { channel: 'webhook', ok: true, code: null },
    ]);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`);
    expect(calls[0]!.body).toEqual({ chat_id: CHAT, text: 'Alert: Partition upkeep is behind\nmessages: 1 ahead\nTime: 14/12/2026, 10:00 UTC', disable_web_page_preview: true });
    expect(calls[1]!.url).toBe(HOOK);
    expect(calls[1]!.body).toEqual({ kind: 'partitions', state: 'firing', title: 'Partition upkeep is behind', detail: 'messages: 1 ahead', at: '2026-12-14T10:00:00.000Z' });
    expect(lines).toEqual([]);
  });

  it('gives up after its time-out, logs one line per channel with a code only, and never rejects', async () => {
    const { calls, fetch } = fakeFetch({ hang: true });
    const { lines, log } = captureLog();
    const started = Date.now();
    const results = await sendAlert(both, alertTestMessage('en', T0), { fetch, log, timeoutMs: 50 });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(calls).toHaveLength(2);
    expect(results).toEqual([
      { channel: 'telegram', ok: false, code: 'timeout' },
      { channel: 'webhook', ok: false, code: 'timeout' },
    ]);
    expect(lines.map((line) => line.object)).toEqual([
      { channel: 'telegram', kind: 'test', state: 'test', code: 'timeout' },
      { channel: 'webhook', kind: 'test', state: 'test', code: 'timeout' },
    ]);
    const logged = JSON.stringify(lines);
    for (const secret of [TOKEN, CHAT, HOOK, 'hooks.example.test']) expect(logged).not.toContain(secret);
  });

  it('reads a refusal or a redirect as a code, and sends nothing to a webhook that is not HTTPS', async () => {
    const refused = fakeFetch({ status: 500 });
    expect(await sendAlert(telegramOnly, alertTestMessage('en', T0), { fetch: refused.fetch, log: captureLog().log })).toEqual([{ channel: 'telegram', ok: false, code: 'http_500' }]);
    const moved = fakeFetch({ status: 302 });
    expect(await sendAlert(telegramOnly, alertTestMessage('en', T0), { fetch: moved.fetch, log: captureLog().log })).toEqual([{ channel: 'telegram', ok: false, code: 'redirect' }]);
    const plain = fakeFetch();
    for (const url of ['http://hooks.example.test/x', 'not a url']) {
      const results = await sendAlert({ telegram: null, webhookUrl: url, locale: 'en' }, alertTestMessage('en', T0), { fetch: plain.fetch, log: captureLog().log });
      expect(results, url).toEqual([{ channel: 'webhook', ok: false, code: 'insecure_transport' }]);
    }
    expect(plain.calls).toEqual([]);
  });

  it('compares the webhook\'s scheme after parsing it (HTTPS in any case)', async () => {
    const { calls, fetch } = fakeFetch();
    const results = await sendAlert({ telegram: null, webhookUrl: 'HTTPS://hooks.example.test/x', locale: 'en' }, alertTestMessage('en', T0), { fetch, log: captureLog().log });
    expect(results).toEqual([{ channel: 'webhook', ok: true, code: null }]);
    expect(calls).toHaveLength(1);
  });
});

// ─── kv_down (no Valkey needed) ───────────────────────────────────────────────

describe('kv_down', () => {
  it('is sent by a process that cannot reach kv-core, without the lease, at most once in 30 minutes', async () => {
    // Never connects: its status stays short of ready.
    const offline = new Redis({ host: '127.0.0.1', port: 1, lazyConnect: true, enableOfflineQueue: false, maxRetriesPerRequest: 0 });
    const evalSpy = vi.spyOn(offline, 'eval');
    let clock = T0;
    const { calls, fetch } = fakeFetch();
    const { log } = captureLog();
    const checker = new AlertChecker({ redis: offline, keys: createKeys('t:'), settings: telegramOnly, queuePrefix: 't:q', role: 'worker', readDb: () => Promise.reject(new Error('unused')), log, fetch, now: () => clock, everyMs: 0 });
    expect(await checker.tick()).toEqual({ checked: false, kvDown: true, sent: [{ kind: 'kv_down', state: 'firing', delivered: true }] });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body['text']).toBe('Alert: kv-core is unreachable\nSeen from the worker\nTime: 14/12/2026, 10:00 UTC');
    clock += MIN;
    expect((await checker.tick()).sent).toEqual([]);
    clock = T0 + ALERT_KV_DOWN_EVERY_MS - 1;
    expect((await checker.tick()).sent).toEqual([]);
    clock = T0 + ALERT_KV_DOWN_EVERY_MS;
    expect((await checker.tick()).sent).toEqual([{ kind: 'kv_down', state: 'firing', delivered: true }]);
    expect(calls).toHaveLength(2);
    // No lease was asked for.
    expect(evalSpy).not.toHaveBeenCalled();
    await checker.stop();
    offline.disconnect();
  });

  it('is tried again on the next check when no channel took it', async () => {
    const offline = new Redis({ host: '127.0.0.1', port: 1, lazyConnect: true, enableOfflineQueue: false, maxRetriesPerRequest: 0 });
    let clock = T0;
    const { calls, fetch } = fakeFetch({ status: 502 });
    const { lines, log } = captureLog();
    const checker = new AlertChecker({ redis: offline, keys: createKeys('t:'), settings: telegramOnly, queuePrefix: 't:q', role: 'api', readDb: () => Promise.reject(new Error('unused')), log, fetch, now: () => clock, everyMs: 0 });
    expect((await checker.tick()).sent).toEqual([{ kind: 'kv_down', state: 'firing', delivered: false }]);
    clock += MIN;
    expect((await checker.tick()).sent).toEqual([{ kind: 'kv_down', state: 'firing', delivered: false }]);
    expect(calls).toHaveLength(2);
    expect(lines).toHaveLength(2);
    expect(JSON.stringify(lines)).not.toContain(TOKEN);
    offline.disconnect();
  });
});

describe('without a channel', () => {
  it('runs no check and reads nothing; the card says not set up', async () => {
    const offline = new Redis({ host: '127.0.0.1', port: 1, lazyConnect: true, enableOfflineQueue: false, maxRetriesPerRequest: 0 });
    const pipelineSpy = vi.spyOn(offline, 'pipeline');
    const evalSpy = vi.spyOn(offline, 'eval');
    const readDb = vi.fn(() => Promise.reject(new Error('unused')));
    const { calls, fetch } = fakeFetch();
    const checker = new AlertChecker({ redis: offline, keys: createKeys('t:'), settings: none, queuePrefix: 't:q', role: 'api', readDb, log: captureLog().log, fetch, everyMs: 10 });
    expect(checker.enabled).toBe(false);
    checker.start();
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(await checker.tick()).toEqual({ checked: false, kvDown: false, sent: [] });
    await checker.stop();
    expect(calls).toEqual([]);
    expect(readDb).not.toHaveBeenCalled();
    expect(evalSpy).not.toHaveBeenCalled();
    const status = await readAlertStatus(offline, createKeys('t:'), none, T0);
    expect(status).toEqual({
      at: '2026-12-14T10:00:00.000Z',
      setUp: false,
      channels: [
        { name: 'telegram', setUp: false, lastSentAt: null, lastFailure: null },
        { name: 'webhook', setUp: false, lastSentAt: null, lastFailure: null },
      ],
      kinds: [],
    });
    expect(pipelineSpy).not.toHaveBeenCalled();
    offline.disconnect();
  });
});

// ─── The checker on Valkey ────────────────────────────────────────────────────

describe.skipIf(!hasRedis)('the alert checker', () => {
  let redis: Redis;
  let prefix: string;
  let keys: ReturnType<typeof createKeys>;
  let clock: number;
  let db: AlertDbReads;
  const checkers: AlertChecker[] = [];

  beforeAll(() => {
    redis = testRedis();
  });
  afterAll(async () => {
    await redis.quit();
  });

  beforeEach(async () => {
    prefix = testPrefix();
    keys = createKeys(prefix);
    clock = T0;
    db = {
      backup: { newest: { outcome: backupOutcome.code('done'), finishedAtMs: T0 - HOUR }, lastDoneMs: T0 - HOUR },
      oldestBackupMs: T0 - 2 * DAY,
      drill: null,
      partitions: [{ parent: 'messages', ahead: 3, xidAge: 1_000, lateMs: 0 }],
      playUnacknowledged: 0,
      freezeMaxAge: 200_000_000,
    };
    await beat();
  });
  afterEach(async () => {
    for (const checker of checkers.splice(0)) await checker.stop();
    vi.restoreAllMocks();
    await dropPrefix(redis, prefix);
  });

  /** The worker's beat, as system/heartbeat writes it. */
  async function beat(at = clock): Promise<void> {
    await redis.set(keys.workerHeartbeat(), JSON.stringify({ at: new Date(at).toISOString(), workerId: 'w-test' }), 'PX', 90_000);
  }

  function checker(overrides: Partial<AlertCheckerOptions> = {}) {
    const { calls, fetch } = fakeFetch();
    const { lines, log } = captureLog();
    const made = new AlertChecker({
      redis,
      keys,
      settings: telegramOnly,
      queuePrefix: `${prefix}bull`,
      role: 'api',
      readDb: () => Promise.resolve(db),
      log,
      fetch,
      now: () => clock,
      everyMs: 0,
      ...overrides,
    });
    checkers.push(made);
    return { checker: made, calls, lines };
  }

  const texts = (calls: Call[]) => calls.map((call) => String(call.body['text']).split('\n')[0]);

  /** `n` checks a minute apart (the beat kept fresh), each answering its sends. */
  async function minutes(a: AlertChecker, n: number): Promise<AlertTick['sent'][]> {
    const sent: AlertTick['sent'][] = [];
    for (let i = 0; i < n; i += 1) {
      clock += MIN;
      await beat();
      sent.push((await a.tick()).sent);
    }
    return sent;
  }

  it('sends nothing while everything is fine', async () => {
    const { checker: a, calls } = checker();
    expect(await a.tick()).toEqual({ checked: true, kvDown: false, sent: [] });
    expect(calls).toEqual([]);
    const status = await a.status(clock);
    expect(status.setUp).toBe(true);
    expect(status.kinds.map((k) => k.kind)).toEqual([...alertKinds]);
    expect(status.kinds.every((k) => k.state === 'fine' && k.mutedUntil === null)).toBe(true);
  });

  it('sends a kind when it starts, again after 6 hours while it holds, and once when it clears', async () => {
    const { checker: a, calls } = checker();
    db.partitions = [{ parent: 'messages', ahead: 1 }];
    expect((await a.tick()).sent).toEqual([{ kind: 'partitions', state: 'firing', delivered: true }]);
    const ttl = await redis.ttl(keys.alertSent('partitions'));
    expect(ttl).toBeGreaterThan(ALERT_REPEAT_SECONDS - 10);
    expect(ttl).toBeLessThanOrEqual(ALERT_REPEAT_SECONDS);

    clock += MIN;
    await beat();
    expect((await a.tick()).sent).toEqual([]);

    // Six hours on: the repeat key has gone.
    clock += 6 * HOUR;
    await beat();
    await redis.del(keys.alertSent('partitions'));
    expect((await a.tick()).sent).toEqual([{ kind: 'partitions', state: 'firing', delivered: true }]);

    const firing = await a.status(clock);
    const entry = firing.kinds.find((k) => k.kind === 'partitions')!;
    expect(entry).toEqual({ kind: 'partitions', state: 'firing', since: new Date(T0).toISOString(), mutedUntil: null, lastSentAt: new Date(clock).toISOString() });
    expect(firing.channels[0]).toEqual({ name: 'telegram', setUp: true, lastSentAt: new Date(clock).toISOString(), lastFailure: null });

    // It clears after 5 fine checks in a row.
    db.partitions = [{ parent: 'messages', ahead: 2 }];
    expect(await minutes(a, ALERT_CLEAR_AFTER_CHECKS - 1)).toEqual([[], [], [], []]);
    expect(await redis.exists(keys.alertSent('partitions'))).toBe(1);
    expect(await minutes(a, 1)).toEqual([[{ kind: 'partitions', state: 'cleared', delivered: true }]]);
    expect(await redis.exists(keys.alertSent('partitions'))).toBe(0);
    expect(await minutes(a, 1)).toEqual([[]]);
    expect(texts(calls)).toEqual(['Alert: Partition upkeep is behind', 'Alert: Partition upkeep is behind', 'Resolved: Partition upkeep is behind']);
    expect((await a.status(clock)).kinds.find((k) => k.kind === 'partitions')!.state).toBe('fine');
  });

  it('tells danger at once, a later one ten minutes on, and again every hour until somebody opened it', async () => {
    const { checker: a, calls } = checker();
    const run = async (minute: number) => {
      clock = T0 + minute * MIN;
      await beat();
      return (await a.tick()).sent;
    };
    const told = [{ kind: 'danger', state: 'firing', delivered: true }];
    db.danger = { reports: 0, letters: 0, newestMs: null };
    expect(await run(0)).toEqual([]);
    db.danger = { reports: 1, letters: 0, newestMs: T0 + MIN };
    expect(await run(1)).toEqual(told);
    db.danger = { reports: 1, letters: 1, newestMs: T0 + 2 * MIN };
    expect(await run(2)).toEqual([]);
    expect(await run(11)).toEqual(told);
    expect(await run(70)).toEqual([]);
    expect(await run(71)).toEqual(told);
    expect((await a.status(clock)).kinds.find((k) => k.kind === 'danger')).toMatchObject({ state: 'firing', since: new Date(T0 + MIN).toISOString() });
    db.danger = { reports: 0, letters: 0, newestMs: null };
    expect(await run(200)).toEqual([]);
    expect((await a.status(clock)).kinds.find((k) => k.kind === 'danger')).toMatchObject({ state: 'fine' });
    expect(calls).toHaveLength(3);
    expect(String(calls[1]!.body['text'])).toContain('Unopened reports of a threat or danger to a child: 1; Unopened letters about safety: 1');
  });

  it('says that no code goes out at the third number, and that it is over only once one was sent', async () => {
    const { checker: a } = checker();
    await redis.zadd(keys.opsCodesFailed(), clock, 'n1', clock, 'n2');
    expect((await a.tick()).sent).toEqual([]);
    await redis.zadd(keys.opsCodesFailed(), clock, 'n3');
    expect(await minutes(a, 1)).toEqual([[{ kind: 'codes_not_sent', state: 'firing', delivered: true }]]);
    // Nobody tried for an hour: still so.
    clock += HOUR;
    expect((await minutes(a, 6)).flat()).toEqual([]);
    expect((await a.status(clock)).kinds.find((k) => k.kind === 'codes_not_sent')).toMatchObject({ state: 'firing' });
    await redis.del(keys.opsCodesFailed());
    expect((await minutes(a, ALERT_CLEAR_AFTER_CHECKS)).flat()).toEqual([{ kind: 'codes_not_sent', state: 'cleared', delivered: true }]);
  });

  it('says that the API is silent after three minutes, whether its last report stayed or was removed', async () => {
    const { checker: a } = checker({ role: 'worker' });
    await redis.hset(keys.providersApplied(), 'api:one', JSON.stringify({ atMs: clock }), 'worker:w', JSON.stringify({ atMs: clock + 9 * MIN }));
    expect((await a.tick()).sent).toEqual([]);
    await redis.hdel(keys.providersApplied(), 'api:one');
    expect((await minutes(a, 3)).flat()).toEqual([]);
    expect((await minutes(a, 1)).flat()).toEqual([{ kind: 'api_down', state: 'firing', delivered: true }]);
  });

  it('judges danger, codes, the disk and the API at their lines', () => {
    const waiting = { reports: 1, letters: 0, newestMs: T0 };
    expect(dangerStep(null, waiting, T0, true)).toBeNull();
    expect(dangerStep({ newestMs: T0, toldAt: T0 }, waiting, T0 + HOUR - 1, false)).toBeNull();
    expect(dangerStep({ newestMs: T0, toldAt: T0 }, waiting, T0 + HOUR, false)).toEqual({ kind: 'danger', reports: 1, letters: 0 });
    expect(codesNotSentVerdict({ recent: 2, all: 9 }, false)).toEqual({ firing: false });
    expect(codesNotSentVerdict({ recent: 0, all: 0 }, true)).toEqual({ firing: false });
    expect(diskVerdict({ usedBytes: 79, totalBytes: 100 })).toEqual({ firing: false });
    expect(diskVerdict({ usedBytes: 80, totalBytes: 100 })).toEqual({ firing: true, figure: { kind: 'disk', ratio: 0.8 } });
    expect(diskVerdict({ usedBytes: 0, totalBytes: 0 })).toEqual({ firing: false });
    expect(apiDownVerdict(T0, T0 + 3 * MIN)).toEqual({ firing: false });
  });

  it('reminds of what is closed every hour until somebody opens it, and says once when it opened by itself', async () => {
    let closed: ClosedBrake[] | null = [{ id: 'open.signups', untilMs: T0 + 90 * MIN, sinceMs: T0, by: 4 }];
    const { checker: a, calls } = checker({ brakes: () => closed });
    const run = async (minute: number) => {
      clock = T0 + minute * MIN;
      await beat();
      return (await a.tick()).sent;
    };
    expect(await run(0)).toEqual([]);
    expect((await a.status(clock)).kinds.find((k) => k.kind === 'brake')).toMatchObject({ state: 'firing', since: new Date(T0).toISOString(), lastSentAt: null });
    expect(await run(59)).toEqual([]);
    expect(await run(60)).toEqual([{ kind: 'brake', state: 'firing', delivered: true }]);
    expect(await run(61)).toEqual([]);
    expect(String(calls[0]!.body['text'])).toContain('new sign-ups: closed for 60 min, opens by itself in 30 min');
    // Nobody can say what is closed: nothing changes.
    closed = null;
    expect(await run(80)).toEqual([]);
    closed = [];
    expect(await run(90)).toEqual([{ kind: 'brake', state: 'cleared', delivered: true }]);
    expect(texts(calls)[1]).toBe('Resolved: open again, the time was over: new sign-ups');
    expect(await run(91)).toEqual([]);
    expect((await a.status(clock)).kinds.find((k) => k.kind === 'brake')).toMatchObject({ state: 'fine', since: null, lastSentAt: new Date(T0 + 90 * MIN).toISOString() });

    // The next one is opened by hand: not a word.
    closed = [{ id: 'open.sales', untilMs: null, sinceMs: clock, by: 4 }];
    expect(await run(92)).toEqual([]);
    closed = [];
    expect(await run(93)).toEqual([]);
  });

  it('says what opened by itself again on the next check when no channel took it, beside a reminder of the rest', async () => {
    const sales: ClosedBrake = { id: 'open.sales', untilMs: null, sinceMs: T0, by: null };
    let closed: ClosedBrake[] = [sales, { id: 'open.uploads', untilMs: T0 + HOUR, sinceMs: T0, by: null }];
    let up = false;
    const sentTexts: string[] = [];
    const fetch: Fetch = (_url, init) => {
      sentTexts.push((JSON.parse(init?.body as string) as { text: string }).text);
      return Promise.resolve(new Response('{}', { status: up ? 200 : 502 }));
    };
    const { checker: a } = checker({ brakes: () => closed, fetch });
    await a.tick();
    closed = [sales];
    clock = T0 + HOUR;
    await beat();
    expect((await a.tick()).sent).toEqual([
      { kind: 'brake', state: 'cleared', delivered: false },
      { kind: 'brake', state: 'firing', delivered: false },
    ]);
    up = true;
    expect(await minutes(a, 2)).toEqual([
      [
        { kind: 'brake', state: 'cleared', delivered: true },
        { kind: 'brake', state: 'firing', delivered: true },
      ],
      [],
    ]);
    expect(sentTexts.at(-1)).toContain('sales: closed for 61 min, until somebody opens it');
  });

  it('writes the clear in the language ALERT_LOCALE names', async () => {
    const { checker: a, calls } = checker({ settings: { ...telegramOnly, locale: 'fa' } });
    db.backup = { newest: { outcome: backupOutcome.code('not_written'), finishedAtMs: T0 - HOUR }, lastDoneMs: T0 - 2 * HOUR };
    await a.tick();
    clock += MIN;
    await beat();
    db.backup = { newest: { outcome: backupOutcome.code('done'), finishedAtMs: clock - 1 }, lastDoneMs: clock - 1 };
    await a.tick();
    await minutes(a, ALERT_CLEAR_AFTER_CHECKS - 1);
    expect(calls).toHaveLength(2);
    expect(String(calls[1]!.body['text']).startsWith('برطرف شد: ')).toBe(true);
  });

  it('checks each condition from what the system page reads, at and under its line', async () => {
    const { checker: a, calls } = checker();
    // Under every line.
    await redis.xadd(keys.streamDead('msg'), `${T0 - ALERT_DEAD_LETTER_WINDOW_MS - 1}-0`, 'f', 'x');
    const failedKey = `${prefix}bull:photo:failed`;
    for (let i = 0; i < ALERT_JOBS_FAILED_LINE; i += 1) await redis.zadd(failedKey, T0 - MIN, `process.${i}`);
    await redis.zadd(failedKey, T0 - ALERT_DEAD_LETTER_WINDOW_MS - 1, 'process.old');
    vi.spyOn(redis, 'info').mockResolvedValue('# Memory\r\nused_memory:79\r\nmaxmemory:100\r\n');
    await beat(T0 - ALERT_WORKER_BEAT_MS);
    db.backup = { newest: { outcome: backupOutcome.code('done'), finishedAtMs: T0 - BACKUP_LATE_MS }, lastDoneMs: T0 - BACKUP_LATE_MS };
    expect(await a.tick()).toEqual({ checked: true, kvDown: false, sent: [] });

    // At (or just over) every line.
    clock += 1;
    await redis.xadd(keys.streamDead('msg'), `${clock - ALERT_DEAD_LETTER_WINDOW_MS}-0`, 'f', 'x');
    await redis.zadd(failedKey, clock - MIN, 'process.more');
    vi.spyOn(redis, 'info').mockResolvedValue('# Memory\r\nused_memory:80\r\nmaxmemory:100\r\n');
    const sent = (await a.tick()).sent;
    expect(sent.map((s) => s.kind).sort()).toEqual(['backup', 'dead_letters', 'jobs_failed', 'kv_memory', 'worker_down']);
    expect(sent.every((s) => s.state === 'firing' && s.delivered)).toBe(true);
    const bodies = calls.map((call) => String(call.body['text']));
    expect(bodies.find((text) => text.includes('jobs are failing'))).toContain('photo/process: 21 in 10 min');
    expect(bodies.find((text) => text.includes('kv-core memory'))).toContain('80% of maxmemory used');
    expect(bodies.find((text) => text.includes('Write-behind entries failed'))).toContain('msg: 2 failed entries');
    expect(bodies.find((text) => text.includes('background worker'))).toContain('Last beat 3 min ago');
    expect(bodies.find((text) => text.includes('Backups'))).toContain('Last good database backup 26 h ago');
  });

  it('sends restore_drill from the newest drill: one that did not end done, or none in 35 days', async () => {
    const { checker: a, calls } = checker();
    db.drill = { outcome: restoreDrillOutcome.code('done'), finishedAtMs: T0 - RESTORE_DRILL_LATE_MS };
    expect((await a.tick()).sent).toEqual([]);
    db.drill = { outcome: restoreDrillOutcome.code('restore_failed'), finishedAtMs: T0 - HOUR };
    expect(await minutes(a, 1)).toEqual([[{ kind: 'restore_drill', state: 'firing', delivered: true }]]);
    expect(String(calls[0]!.body['text']).split('\n').slice(0, 2)).toEqual(['Alert: The restore drill is failing', 'The newest drill: the restore failed']);
    // A good drill: it clears after 5 fine checks.
    db.drill = { outcome: restoreDrillOutcome.code('done'), finishedAtMs: clock };
    expect(await minutes(a, ALERT_CLEAR_AFTER_CHECKS)).toEqual([[], [], [], [], [{ kind: 'restore_drill', state: 'cleared', delivered: true }]]);
    // 35 days later with no new drill (the nightly backups still fine): late.
    clock += RESTORE_DRILL_LATE_MS;
    db.backup = { newest: { outcome: backupOutcome.code('done'), finishedAtMs: clock }, lastDoneMs: clock };
    expect(await minutes(a, 1)).toEqual([[{ kind: 'restore_drill', state: 'firing', delivered: true }]]);
    expect(String(calls.at(-1)!.body['text']).split('\n')[1]).toBe('Last drill 35 days ago');
  });

  it('sends backup when the newest kv-core copy run failed or is older than 26 hours, never while it found no KV_BACKUP_S3_URL', async () => {
    const { checker: a, calls } = checker();
    const record = (outcome: string, atMs: number) => redis.hset(keys.opsKvBackup(), { outcome, at: String(atMs) });
    // No record, and a run that found no URL: the database's part alone.
    expect((await a.tick()).sent).toEqual([]);
    await record('not_set_up', T0 - 40 * HOUR);
    expect(await minutes(a, 1)).toEqual([[]]);
    await record('done', clock - BACKUP_LATE_MS + MIN);
    expect(await minutes(a, 1)).toEqual([[]]);
    expect(await minutes(a, 1)).toEqual([[{ kind: 'backup', state: 'firing', delivered: true }]]);
    expect(String(calls[0]!.body['text']).split('\n')[1]).toBe('Last kv-core copy 26 h ago');
    // A good copy: it clears; a failed one fires again.
    await record('done', clock);
    expect(await minutes(a, ALERT_CLEAR_AFTER_CHECKS)).toEqual([[], [], [], [], [{ kind: 'backup', state: 'cleared', delivered: true }]]);
    await record('upload_failed', clock);
    expect(await minutes(a, 1)).toEqual([[{ kind: 'backup', state: 'firing', delivered: true }]]);
    expect(String(calls.at(-1)!.body['text']).split('\n')[1]).toBe('The newest kv-core copy failed');
  });

  /** The worker's live snapshot with `reportsOverdue` (undefined: one written before the figure). */
  async function snapshot(reportsOverdue: number | undefined): Promise<void> {
    const db = { signups: 0, matches: 0, calls: 0, callsAnswered: 0, reports: 0, photos: 0, texts: 0, reportsOpen: 4, reportsUrgent: 0, appeals: 0, tickets: 0, revenue: [], ...(reportsOverdue === undefined ? {} : { reportsOverdue }) };
    const value = { at: new Date(clock).toISOString(), day: '2026-12-14', online: null, testActive: 0, db, streams: [], jobs: [] };
    await redis.set(keys.statsLive(), JSON.stringify(value), 'EX', 600);
  }

  it('reads reports_overdue from the live snapshot: none, or one without the figure, leaves it as it was', async () => {
    const readDb = vi.fn(() => Promise.resolve(db));
    const { checker: a, calls } = checker({ readDb });
    expect((await a.tick()).sent).toEqual([]);
    await snapshot(0);
    expect((await a.tick()).sent).toEqual([]);
    await snapshot(1);
    expect((await a.tick()).sent).toEqual([{ kind: 'reports_overdue', state: 'firing', delivered: true }]);
    expect(String(calls[0]!.body['text'])).toBe('Alert: Reports are past their answer time\nOpen reports older than 24 h: 1\nTime: 14/12/2026, 10:00 UTC');
    // A snapshot written before the figure, then none at all: the kind holds, nothing is sent.
    await snapshot(undefined);
    expect(await minutes(a, ALERT_CLEAR_AFTER_CHECKS)).toEqual([[], [], [], [], []]);
    await redis.del(keys.statsLive());
    expect(await minutes(a, ALERT_CLEAR_AFTER_CHECKS)).toEqual([[], [], [], [], []]);
    expect((await a.status(clock)).kinds.find((k) => k.kind === 'reports_overdue')!.state).toBe('firing');
    // Back to 0: it clears after 5 fine checks, as every kind.
    await snapshot(0);
    expect(await minutes(a, ALERT_CLEAR_AFTER_CHECKS)).toEqual([[], [], [], [], [{ kind: 'reports_overdue', state: 'cleared', delivered: true }]]);
    // The figure comes from Valkey: the one statement a check is all the database is asked.
    expect(readDb).toHaveBeenCalledTimes(3 + 3 * ALERT_CLEAR_AFTER_CHECKS);
  });

  /** The worker's live snapshot with the oldest photo's wait (undefined: one written before it was recorded). */
  async function photoSnapshot(photoWait: { sinceMs: number | null; alertMinutes: number } | undefined): Promise<void> {
    const db = { signups: 0, matches: 0, calls: 0, callsAnswered: 0, reports: 0, photos: 1, texts: 0, reportsOpen: 0, reportsUrgent: 0, appeals: 0, tickets: 0, revenue: [], ...(photoWait === undefined ? {} : { photoWait }) };
    await redis.set(keys.statsLive(), JSON.stringify({ at: new Date(clock).toISOString(), day: '2026-12-14', online: null, testActive: 0, db, streams: [], jobs: [] }), 'EX', 600);
  }

  it('reads photos_waiting from the live snapshot: it fires once the oldest photo has waited longer than the minutes set, and clears when it is decided', async () => {
    const { checker: a, calls } = checker({ readDb: () => Promise.resolve(db) });
    const since = T0 - 119 * MIN;
    await photoSnapshot({ sinceMs: since, alertMinutes: 120 });
    expect((await a.tick()).sent).toEqual([]);
    // The same snapshot two minutes on: the wait is counted to the check, not to the snapshot.
    expect(await minutes(a, 2)).toEqual([[], [{ kind: 'photos_waiting', state: 'firing', delivered: true }]]);
    expect(String(calls[0]!.body['text']).split('\n').slice(0, 2)).toEqual(['Alert: Photos are waiting too long for review', 'The oldest photo in the queue has waited 2 h (alert after 2 h)']);
    // An older worker's snapshot says nothing either way.
    await photoSnapshot(undefined);
    expect(await minutes(a, ALERT_CLEAR_AFTER_CHECKS)).toEqual([[], [], [], [], []]);
    await photoSnapshot({ sinceMs: null, alertMinutes: 120 });
    expect(await minutes(a, ALERT_CLEAR_AFTER_CHECKS)).toEqual([[], [], [], [], [{ kind: 'photos_waiting', state: 'cleared', delivered: true }]]);
    // Turned off on the photo queue: however old, nothing is sent.
    await photoSnapshot({ sinceMs: T0 - 40 * DAY, alertMinutes: 0 });
    expect(await minutes(a, 3)).toEqual([[], [], []]);
  });

  it('sends db_down once the database read failed on 3 checks in a row, without the database, and clears once reads answer again', async () => {
    let failing = false;
    const readDb = vi.fn(() => (failing ? Promise.reject(new Error('connection refused')) : Promise.resolve(db)));
    const { checker: a, calls, lines } = checker({ readDb });
    db.partitions = [{ parent: 'messages', ahead: 1 }];
    expect((await a.tick()).sent).toEqual([{ kind: 'partitions', state: 'firing', delivered: true }]);
    failing = true;
    expect(await minutes(a, ALERT_DB_DOWN_CHECKS - 1)).toEqual([[], []]);
    expect(await redis.hget(keys.alertState(), 'db:fails')).toBe(String(ALERT_DB_DOWN_CHECKS - 1));
    expect(await minutes(a, 1)).toEqual([[{ kind: 'db_down', state: 'firing', delivered: true }]]);
    expect(String(calls.at(-1)!.body['text'])).toBe('Alert: The database is not answering\nNo answer on 3 checks in a row\nTime: 14/12/2026, 10:03 UTC');
    // The database's kinds stay as they were while it does not answer: partitions does not clear.
    db.partitions = [{ parent: 'messages', ahead: 3 }];
    expect(await minutes(a, ALERT_CLEAR_AFTER_CHECKS + 1)).toEqual([[], [], [], [], [], []]);
    const down = await a.status(clock);
    expect(down.kinds.find((k) => k.kind === 'partitions')!.state).toBe('firing');
    expect(down.kinds.find((k) => k.kind === 'db_down')!.state).toBe('firing');
    // A read answers: the run ends at once; the clear follows 5 fine checks, as for every kind (partitions clears with it).
    failing = false;
    const back = await minutes(a, ALERT_CLEAR_AFTER_CHECKS);
    expect(await redis.hget(keys.alertState(), 'db:fails')).toBe('0');
    expect(back.slice(0, 4)).toEqual([[], [], [], []]);
    expect(back[4]!.map((s) => s.kind).sort()).toEqual(['db_down', 'partitions']);
    expect(back[4]!.every((s) => s.state === 'cleared' && s.delivered)).toBe(true);
    // Two failures then an answer: no alert, the count starts again.
    failing = true;
    expect(await minutes(a, ALERT_DB_DOWN_CHECKS - 1)).toEqual([[], []]);
    failing = false;
    expect(await minutes(a, 1)).toEqual([[]]);
    failing = true;
    expect(await minutes(a, ALERT_DB_DOWN_CHECKS - 1)).toEqual([[], []]);
    expect(texts(calls).filter((t) => t?.includes('database'))).toEqual(['Alert: The database is not answering', 'Resolved: The database is not answering']);
    expect(JSON.stringify(lines)).not.toContain('connection refused');
  });

  it('sends write_behind_stuck from the consumers\' record (ops:wb) and the stream, and clears when none holds', async () => {
    const { checker: a, calls } = checker();
    const record = keys.opsWriteBehind('msg');
    const today = utcDay(clock);
    // A quiet record: fine.
    await redis.hset(record, { deliveries: '0', flushedAt: String(clock - MIN) });
    expect((await a.tick()).sent).toEqual([]);
    // An entry delivered 9 times, then 10.
    await redis.hset(record, 'deliveries', String(ALERT_WB_DELIVERIES_LINE - 1));
    expect(await minutes(a, 1)).toEqual([[]]);
    await redis.hset(record, 'deliveries', String(ALERT_WB_DELIVERIES_LINE));
    expect(await minutes(a, 1)).toEqual([[{ kind: 'write_behind_stuck', state: 'firing', delivered: true }]]);
    expect(String(calls.at(-1)!.body['text']).split('\n').slice(0, 2)).toEqual(['Alert: A write-behind stream is stuck', 'msg: an entry delivered 10 times']);
    await redis.hset(record, 'deliveries', '0');
    expect(await minutes(a, ALERT_CLEAR_AFTER_CHECKS)).toEqual([[], [], [], [], [{ kind: 'write_behind_stuck', state: 'cleared', delivered: true }]]);
    // A shortfall counted yesterday does not count; one today does.
    await redis.hset(record, `shortfall:${utcDay(clock - DAY)}`, '7');
    expect(await minutes(a, 1)).toEqual([[]]);
    await redis.hincrby(record, `shortfall:${today}`, 2);
    expect(await minutes(a, 1)).toEqual([[{ kind: 'write_behind_stuck', state: 'firing', delivered: true }]]);
    expect(String(calls.at(-1)!.body['text']).split('\n')[1]).toBe('msg: 2 rows missing from batches today');
    await redis.hdel(record, `shortfall:${today}`);
    expect(await minutes(a, ALERT_CLEAR_AFTER_CHECKS)).toEqual([[], [], [], [], [{ kind: 'write_behind_stuck', state: 'cleared', delivered: true }]]);
    // An entry waiting 10 minutes: fine while a flush ran within 5 minutes, stuck once the last flush is older.
    const stream = keys.stream('like');
    await redis.xgroup('CREATE', stream, 'pg', '0', 'MKSTREAM');
    await redis.xadd(stream, `${clock - 10 * MIN}-0`, 'f', 'x');
    await redis.hset(keys.opsWriteBehind('like'), { deliveries: '0', flushedAt: String(clock - ALERT_WB_FLUSH_LATE_MS + MIN) });
    expect(await minutes(a, 1)).toEqual([[]]);
    expect(await minutes(a, 1)).toEqual([[{ kind: 'write_behind_stuck', state: 'firing', delivered: true }]]);
    expect(String(calls.at(-1)!.body['text']).split('\n')[1]).toBe('like: 1 waiting, last flush 6 min ago');
    // Written and acknowledged: nothing waits, it clears.
    const read = (await redis.xreadgroup('GROUP', 'pg', 'c1', 'COUNT', 10, 'STREAMS', stream, '>')) as [string, [string, string[]][]][];
    await redis.xack(stream, 'pg', ...read[0]![1].map(([id]) => id));
    expect(await minutes(a, ALERT_CLEAR_AFTER_CHECKS)).toEqual([[], [], [], [], [{ kind: 'write_behind_stuck', state: 'cleared', delivered: true }]]);
  });

  it('keeps a write_behind_stuck episode the stale part started while the waiting cannot be read: no clear on 5 checks', async () => {
    const { checker: a, calls } = checker();
    const stream = keys.stream('like');
    await redis.xgroup('CREATE', stream, 'pg', '0', 'MKSTREAM');
    await redis.xadd(stream, `${clock - 10 * MIN}-0`, 'f', 'x');
    await redis.hset(keys.opsWriteBehind('like'), { deliveries: '0', flushedAt: String(clock - 2 * ALERT_WB_FLUSH_LATE_MS) });
    expect((await a.tick()).sent).toEqual([{ kind: 'write_behind_stuck', state: 'firing', delivered: true }]);
    // The group goes: the entries' waiting is unknown. No verdict, so no clear however many checks run.
    await redis.xgroup('DESTROY', stream, 'pg');
    expect(await minutes(a, ALERT_CLEAR_AFTER_CHECKS + 1)).toEqual([[], [], [], [], [], []]);
    expect((await a.status(clock)).kinds.find((k) => k.kind === 'write_behind_stuck')!.state).toBe('firing');
    // The stream emptied: nothing waits, it clears after 5 fine checks.
    await redis.del(stream);
    expect(await minutes(a, ALERT_CLEAR_AFTER_CHECKS)).toEqual([[], [], [], [], [{ kind: 'write_behind_stuck', state: 'cleared', delivered: true }]]);
    expect(texts(calls)).toEqual(['Alert: A write-behind stream is stuck', 'Resolved: A write-behind stream is stuck']);
  });

  it('reads each write-behind stream\'s memory, sampled, and a missing stream as unknown', async () => {
    const { checker: a } = checker();
    await redis.xadd(keys.stream('msg'), '*', 'f', 'x');
    const ops = await (a as unknown as { opsRecords(now: number): Promise<{ wb: { name: string; bytes: number | null }[] }> }).opsRecords(clock);
    expect(ops.wb.map((w) => w.name)).toEqual(['like', 'match', 'msg']);
    expect(ops.wb.find((w) => w.name === 'msg')!.bytes).toBeGreaterThan(0);
    expect(ops.wb.find((w) => w.name === 'like')!.bytes).toBeNull();
  });

  it('reads a stream\'s memory answered with an error as unknown for that stream alone, and still checks the other parts', async () => {
    const { checker: a } = checker();
    await redis.xadd(keys.stream('msg'), '*', 'f', 'x');
    await redis.xadd(keys.stream('like'), '*', 'f', 'x');
    // msg's MEMORY USAGE goes out without its key: Valkey answers that one with an error.
    const proto = Object.getPrototypeOf(redis.pipeline()) as { memory: (...args: unknown[]) => unknown };
    const memory = proto.memory;
    const spy = vi.spyOn(proto, 'memory').mockImplementation(function (this: unknown, ...args: unknown[]) {
      return args[1] === keys.stream('msg') ? memory.call(this, 'USAGE') : memory.apply(this, args);
    });
    const ops = await (a as unknown as { opsRecords(now: number): Promise<{ wb: { name: string; bytes: number | null }[] }> }).opsRecords(clock);
    expect(spy).toHaveBeenCalled();
    expect(ops.wb.find((w) => w.name === 'msg')!.bytes).toBeNull();
    expect(ops.wb.find((w) => w.name === 'like')!.bytes).toBeGreaterThan(0);
    // The check goes on: store_ack and write_behind_stuck's other parts get their verdicts.
    await redis.hset(keys.opsWriteBehind('msg'), 'deliveries', String(ALERT_WB_DELIVERIES_LINE));
    await redis.hincrby(keys.opsIapAck(), `${utcDay(clock)}:gave_up`, 1);
    expect((await a.tick()).sent.map((s) => s.kind).sort()).toEqual(['store_ack', 'write_behind_stuck']);
  });

  it('sends store_ack from the iap worker\'s count of today and the database\'s unacknowledged purchases, and clears when both are 0', async () => {
    const { checker: a, calls } = checker();
    const today = utcDay(clock);
    // Yesterday's count does not hold today.
    await redis.hset(keys.opsIapAck(), `${utcDay(clock - DAY)}:gave_up`, '4');
    expect((await a.tick()).sent).toEqual([]);
    await redis.hincrby(keys.opsIapAck(), `${today}:refused`, 1);
    expect(await minutes(a, 1)).toEqual([[{ kind: 'store_ack', state: 'firing', delivered: true }]]);
    expect(String(calls.at(-1)!.body['text']).split('\n')[1]).toBe('Play acknowledgements or consumes refused today: 1');
    // The next UTC day starts with no count: it clears.
    clock = Date.parse('2026-12-15T00:00:00.000Z');
    await beat();
    expect(await minutes(a, ALERT_CLEAR_AFTER_CHECKS)).toEqual([[], [], [], [], [{ kind: 'store_ack', state: 'cleared', delivered: true }]]);
    // Unacknowledged after 48 h, from the database read.
    db.playUnacknowledged = 2;
    expect(await minutes(a, 1)).toEqual([[{ kind: 'store_ack', state: 'firing', delivered: true }]]);
    expect(String(calls.at(-1)!.body['text']).split('\n')[1]).toBe('Play purchases not acknowledged after 48 h: 2');
    db.playUnacknowledged = 0;
    expect(await minutes(a, ALERT_CLEAR_AFTER_CHECKS)).toEqual([[], [], [], [], [{ kind: 'store_ack', state: 'cleared', delivered: true }]]);
  });

  it('sends app_crash once a new fault passed 20 reports in an hour, by its number alone, and clears when the hour is over', async () => {
    const { checker: a, calls } = checker();
    for (let i = 0; i < 12; i += 1) await countNewCrash(redis, keys, '1204', clock);
    await countNewCrash(redis, keys, '9', clock);
    expect(await minutes(a, 1)).toEqual([[]]);
    // The rest of the 21 come twenty minutes later: the hour is counted across its ten-minute parts.
    clock += 20 * MIN;
    for (let i = 0; i < 9; i += 1) await countNewCrash(redis, keys, '1204', clock);
    expect(await minutes(a, 1)).toEqual([[{ kind: 'app_crash', state: 'firing', delivered: true }]]);
    expect(String(calls.at(-1)!.body['text']).split('\n').slice(0, 2)).toEqual(['Alert: A new fault keeps crashing the app', 'Crash 1204: 21 reports in an hour']);
    expect(alertText('fa', alertMessage('fa', { kind: 'app_crash', faults: [{ faultId: '1204', reports: 21 }] }, 'firing', T0))).toContain('کرش شمارهٔ ۱۲۰۴: ۲۱ گزارش در یک ساعت');
    clock += 50 * MIN;
    expect(await minutes(a, ALERT_CLEAR_AFTER_CHECKS)).toEqual([[], [], [], [], [{ kind: 'app_crash', state: 'cleared', delivered: true }]]);
    // The counts are gone by themselves, not kept for ever.
    expect(await redis.ttl(keys.crashNew(Math.floor(T0 / 600_000)))).toBeLessThanOrEqual(7_200);
  });

  it('sends partition_xid_age when a partition\'s transaction age is over the server\'s autovacuum_freeze_max_age plus 50 million, and clears under it', async () => {
    const { checker: a, calls } = checker();
    const xidKind = async () => (await a.status(clock)).kinds.find((k) => k.kind === 'partition_xid_age')!;
    // No read yet: the card has no line to show.
    expect((await xidKind()).line).toBeNull();
    db.freezeMaxAge = 200_000_000;
    db.partitions = [{ parent: 'messages', ahead: 3, xidAge: 249_000_000 }];
    expect((await a.tick()).sent).toEqual([]);
    expect(await xidKind()).toMatchObject({ state: 'fine', line: 250_000_000 });
    db.partitions = [{ parent: 'messages', ahead: 3, xidAge: 250_000_001 }];
    expect(await minutes(a, 1)).toEqual([[{ kind: 'partition_xid_age', state: 'firing', delivered: true }]]);
    expect(String(calls.at(-1)!.body['text']).split('\n').slice(0, 2)).toEqual(['Alert: Autovacuum is not keeping up', 'Transaction age over 250 million: messages 250 million']);
    // The server's setting raised to 400 million: the same age is under the new line, so it clears, and the card shows the new line.
    db.freezeMaxAge = 400_000_000;
    expect(await minutes(a, ALERT_CLEAR_AFTER_CHECKS)).toEqual([[], [], [], [], [{ kind: 'partition_xid_age', state: 'cleared', delivered: true }]]);
    expect(await xidKind()).toMatchObject({ state: 'fine', line: 450_000_000 });
  });

  it('sends partitions when a parent holds a partition more than 2 days past its drop time, and clears once it is dropped', async () => {
    const { checker: a, calls } = checker();
    // A day late: fine.
    db.partitions = [{ parent: 'messages', ahead: 3, xidAge: 1_000, lateMs: DAY }];
    expect((await a.tick()).sent).toEqual([]);
    // Three days late: it fires, naming the parent and the days.
    db.partitions = [{ parent: 'messages', ahead: 3, xidAge: 1_000, lateMs: 3 * DAY }];
    expect(await minutes(a, 1)).toEqual([[{ kind: 'partitions', state: 'firing', delivered: true }]]);
    expect(String(calls.at(-1)!.body['text']).split('\n').slice(0, 2)).toEqual(['Alert: Partition upkeep is behind', 'messages: a partition kept 3 days past its drop time']);
    // Dropped: nothing past its drop time, it clears after 5 fine checks.
    db.partitions = [{ parent: 'messages', ahead: 3, xidAge: 1_000, lateMs: 0 }];
    expect(await minutes(a, ALERT_CLEAR_AFTER_CHECKS)).toEqual([[], [], [], [], [{ kind: 'partitions', state: 'cleared', delivered: true }]]);
    expect(texts(calls)).toEqual(['Alert: Partition upkeep is behind', 'Resolved: Partition upkeep is behind']);
  });

  it('sends restore_drill when no drill ever ran and the oldest backup run is more than 35 days old', async () => {
    const { checker: a, calls } = checker();
    db.oldestBackupMs = clock - RESTORE_DRILL_LATE_MS;
    expect((await a.tick()).sent).toEqual([]);
    expect(await minutes(a, 1)).toEqual([[{ kind: 'restore_drill', state: 'firing', delivered: true }]]);
    expect(String(calls.at(-1)!.body['text']).split('\n').slice(0, 2)).toEqual(['Alert: The restore drill is failing', 'No restore drill has run yet; backups for 35 days']);
    // The first drill, done: it clears.
    db.drill = { outcome: restoreDrillOutcome.code('done'), finishedAtMs: clock };
    expect(await minutes(a, ALERT_CLEAR_AFTER_CHECKS)).toEqual([[], [], [], [], [{ kind: 'restore_drill', state: 'cleared', delivered: true }]]);
  });

  it('remembers the last beat after the beat key is gone', async () => {
    const { checker: a } = checker();
    await a.tick();
    await redis.del(keys.workerHeartbeat());
    clock += ALERT_WORKER_BEAT_MS;
    expect((await a.tick()).sent).toEqual([]);
    clock += 1;
    expect((await a.tick()).sent).toEqual([{ kind: 'worker_down', state: 'firing', delivered: true }]);
  });

  it('sends stream_lag once a stream waits above 10,000 for 5 checks running', async () => {
    const stream = keys.stream('msg');
    await redis.xgroup('CREATE', stream, 'pg', '0', 'MKSTREAM');
    const fill = async (n: number) => {
      const pipeline = redis.pipeline();
      for (let i = 0; i < n; i += 1) pipeline.xadd(stream, '*', 'f', 'x');
      await pipeline.exec();
    };
    await fill(ALERT_STREAM_WAITING_LINE);
    const { checker: a } = checker();
    for (let i = 0; i < ALERT_STREAM_LAG_CHECKS + 1; i += 1) {
      clock += MIN;
      await beat();
      expect((await a.tick()).sent).toEqual([]);
    }
    await fill(1);
    for (let i = 1; i < ALERT_STREAM_LAG_CHECKS; i += 1) {
      clock += MIN;
      await beat();
      expect((await a.tick()).sent).toEqual([]);
    }
    clock += MIN;
    await beat();
    expect((await a.tick()).sent).toEqual([{ kind: 'stream_lag', state: 'firing', delivered: true }]);
  });

  it('sends nothing of a muted kind, not even its clear, and shows the mute', async () => {
    const { checker: a, calls } = checker();
    await muteAlert(redis, keys, 'partitions', clock + HOUR, clock);
    expect(await redis.pttl(keys.alertMute('partitions'))).toBeGreaterThan(HOUR - 5_000);
    db.partitions = [{ parent: 'messages', ahead: 0 }];
    expect((await a.tick()).sent).toEqual([]);
    const status = await a.status(clock);
    expect(status.kinds.find((k) => k.kind === 'partitions')).toMatchObject({ state: 'firing', mutedUntil: new Date(clock + HOUR).toISOString(), lastSentAt: null });
    expect(calls).toEqual([]);

    // A kind told before its mute: its clear falls in the mute and is dropped.
    db.backup = { newest: { outcome: backupOutcome.code('upload_failed'), finishedAtMs: clock }, lastDoneMs: T0 - HOUR };
    expect(await minutes(a, 1)).toEqual([[{ kind: 'backup', state: 'firing', delivered: true }]]);
    await muteAlert(redis, keys, 'backup', clock + HOUR, clock);
    db.backup = { newest: { outcome: backupOutcome.code('done'), finishedAtMs: clock }, lastDoneMs: clock };
    expect(await minutes(a, ALERT_CLEAR_AFTER_CHECKS + 1)).toEqual([[], [], [], [], [], []]);
    expect((await a.status(clock)).kinds.find((k) => k.kind === 'backup')!.state).toBe('fine');
    expect(texts(calls)).toEqual(['Alert: Backups are failing']);
  });

  it('runs the checks in one process at a time, under the lease', async () => {
    db.partitions = [{ parent: 'messages', ahead: 1 }];
    const first = checker();
    const second = checker();
    const ticks = await Promise.all([first.checker.tick(), second.checker.tick()]);
    expect(ticks.filter((t) => t.checked)).toHaveLength(1);
    expect(first.calls.length + second.calls.length).toBe(1);
    expect(await redis.ttl(keys.alertLease())).toBeGreaterThan(60);

    const holder = ticks[0].checked ? first : second;
    const other = holder === first ? second : first;
    clock += MIN;
    await beat();
    expect((await holder.checker.tick()).checked).toBe(true);
    expect((await other.checker.tick()).checked).toBe(false);

    // The holder stops: the other takes over where it left (no second start message).
    await holder.checker.stop();
    clock += MIN;
    await beat();
    expect(await other.checker.tick()).toEqual({ checked: true, kvDown: false, sent: [] });
    expect(first.calls.length + second.calls.length).toBe(1);
  });

  it('tries a send that timed out again on the next check, and logs no secret', async () => {
    const hanging = fakeFetch({ hang: true });
    const { checker: a, lines } = checker({ fetch: hanging.fetch, sendTimeoutMs: 50, settings: both });
    db.partitions = [{ parent: 'messages', ahead: 1 }];
    expect((await a.tick()).sent).toEqual([{ kind: 'partitions', state: 'firing', delivered: false }]);
    expect(await redis.exists(keys.alertSent('partitions'))).toBe(0);
    expect(lines.map((line) => line.object['code'])).toEqual(['timeout', 'timeout']);
    const status = await a.status(clock);
    expect(status.channels.map((c) => c.lastFailure)).toEqual([
      { at: new Date(clock).toISOString(), code: 'timeout' },
      { at: new Date(clock).toISOString(), code: 'timeout' },
    ]);
    clock += MIN;
    await beat();
    expect((await a.tick()).sent).toEqual([{ kind: 'partitions', state: 'firing', delivered: false }]);
    expect(hanging.calls).toHaveLength(4);
    const logged = JSON.stringify(lines);
    for (const secret of [TOKEN, CHAT, HOOK, 'hooks.example.test']) expect(logged).not.toContain(secret);
    const stored = JSON.stringify([await redis.hgetall(keys.alertState()), await redis.hgetall(keys.alertChannels())]);
    for (const secret of [TOKEN, CHAT, HOOK]) expect(stored).not.toContain(secret);
  });

  it('says kv_down when kv-core stops answering, without the lease, and its clear once it answered 5 runs in a row', async () => {
    const { checker: a, calls } = checker();
    const lease = vi.spyOn(redis, 'eval').mockRejectedValueOnce(new Error('connection lost'));
    expect(await a.tick()).toEqual({ checked: false, kvDown: true, sent: [{ kind: 'kv_down', state: 'firing', delivered: true }] });
    expect(await minutes(a, ALERT_CLEAR_AFTER_CHECKS - 1)).toEqual([[], [], [], []]);
    // Down again within the 4 runs: the same episode (nothing sent within 30 minutes), the count starts again.
    lease.mockRejectedValueOnce(new Error('connection lost'));
    expect(await minutes(a, 1)).toEqual([[]]);
    expect(await minutes(a, ALERT_CLEAR_AFTER_CHECKS - 1)).toEqual([[], [], [], []]);
    expect(await minutes(a, 1)).toEqual([[{ kind: 'kv_down', state: 'cleared', delivered: true }]]);
    expect(texts(calls)).toEqual(['Alert: kv-core is unreachable', 'Resolved: kv-core is unreachable']);
    expect((await a.status(clock)).kinds.find((k) => k.kind === 'kv_down')).toMatchObject({ state: 'fine', lastSentAt: new Date(clock).toISOString() });
  });

  it('says kv-core refuses writes when it answers the lease with an error (OOM), with its used share when INFO answers', async () => {
    const { checker: a, calls } = checker({ role: 'worker' });
    // The API goes on reporting.
    await redis.hset(keys.providersApplied(), 'api:one', JSON.stringify({ atMs: clock + HOUR }));
    vi.spyOn(redis, 'eval').mockRejectedValueOnce(new OomError(OOM));
    const info = vi.spyOn(redis, 'info').mockResolvedValueOnce('# Memory\r\nused_memory:99\r\nmaxmemory:100\r\n');
    expect(await a.tick()).toEqual({ checked: false, kvDown: true, sent: [{ kind: 'kv_down', state: 'firing', delivered: true }] });
    expect(calls[0]!.body['text']).toBe('Alert: kv-core is refusing writes\nSeen from the worker; 99% of maxmemory used\nTime: 14/12/2026, 10:00 UTC');
    info.mockRestore();
    // Once in 30 minutes per process, whatever the reason.
    vi.spyOn(redis, 'eval').mockRejectedValueOnce(new OomError(OOM));
    expect(await minutes(a, 1)).toEqual([[]]);
    expect(await minutes(a, ALERT_CLEAR_AFTER_CHECKS)).toEqual([[], [], [], [], [{ kind: 'kv_down', state: 'cleared', delivered: true }]]);
    expect(texts(calls)).toEqual(['Alert: kv-core is refusing writes', 'Resolved: kv-core is refusing writes']);

    // Another process, whose INFO does not answer either: the reason without the share.
    const other = checker();
    vi.spyOn(redis, 'eval').mockRejectedValueOnce(new OomError(OOM));
    vi.spyOn(redis, 'info').mockRejectedValueOnce(new OomError('LOADING'));
    expect((await other.checker.tick()).sent).toEqual([{ kind: 'kv_down', state: 'firing', delivered: true }]);
    expect(other.calls[0]!.body['text']).toBe(`Alert: kv-core is refusing writes\nSeen from an API process\nTime: ${alertTime('en', clock)} UTC`);
  });

  it('sends the test message to every channel and keeps each channel\'s outcome', async () => {
    const { calls, fetch } = fakeFetch();
    const results = await sendAlertTest(redis, keys, both, clock, { fetch, log: captureLog().log });
    expect(results.map((r) => r.ok)).toEqual([true, true]);
    expect(calls.map((c) => c.url)).toEqual([`https://api.telegram.org/bot${TOKEN}/sendMessage`, HOOK]);
    expect(calls[1]!.body).toMatchObject({ kind: 'test', state: 'test' });
    const status = await readAlertStatus(redis, keys, both, clock);
    expect(status.channels.map((c) => c.lastSentAt)).toEqual([new Date(clock).toISOString(), new Date(clock).toISOString()]);
  });

  it('shows a channel\'s last failure only while it is newer than its last success, each field written as it is', async () => {
    const refused = fakeFetch({ status: 500 });
    const ok = fakeFetch();
    const log = captureLog().log;
    const card = async () => (await readAlertStatus(redis, keys, telegramOnly, clock)).channels[0];
    await sendAlertTest(redis, keys, telegramOnly, T0, { fetch: refused.fetch, log });
    expect(await card()).toEqual({ name: 'telegram', setUp: true, lastSentAt: null, lastFailure: { at: new Date(T0).toISOString(), code: 'http_500' } });
    await sendAlertTest(redis, keys, telegramOnly, T0 + MIN, { fetch: ok.fetch, log });
    expect(await card()).toEqual({ name: 'telegram', setUp: true, lastSentAt: new Date(T0 + MIN).toISOString(), lastFailure: null });
    await sendAlertTest(redis, keys, telegramOnly, T0 + 2 * MIN, { fetch: refused.fetch, log });
    expect(await card()).toEqual({ name: 'telegram', setUp: true, lastSentAt: new Date(T0 + MIN).toISOString(), lastFailure: { at: new Date(T0 + 2 * MIN).toISOString(), code: 'http_500' } });
    expect(await redis.hgetall(keys.alertChannels())).toEqual({ 'telegram:okAt': String(T0 + MIN), 'telegram:failAt': String(T0 + 2 * MIN), 'telegram:code': 'http_500' });
  });

  it('keeps a figure hovering at its line one episode: one start and no clear, until 5 fine checks in a row', async () => {
    const { checker: a, calls } = checker();
    const info = vi.spyOn(redis, 'info');
    const used = (percent: number) => info.mockResolvedValue(`# Memory\r\nused_memory:${percent}\r\nmaxmemory:100\r\n`);
    // Over and under the line every other minute, ending over it.
    for (let i = 0; i <= 12; i += 1) {
      used(i % 2 === 0 ? 80 : 79);
      await minutes(a, 1);
    }
    expect(texts(calls)).toEqual(['Alert: kv-core memory is filling up']);
    // 4 fine checks, then over again: still one episode.
    used(79);
    expect(await minutes(a, ALERT_CLEAR_AFTER_CHECKS - 1)).toEqual([[], [], [], []]);
    used(81);
    expect(await minutes(a, 1)).toEqual([[]]);
    used(79);
    expect(await minutes(a, ALERT_CLEAR_AFTER_CHECKS)).toEqual([[], [], [], [], [{ kind: 'kv_memory', state: 'cleared', delivered: true }]]);
    expect(texts(calls)).toEqual(['Alert: kv-core memory is filling up', 'Resolved: kv-core memory is filling up']);
  });

  it('sends the kinds one after another', async () => {
    let inFlight = 0;
    let most = 0;
    let posts = 0;
    const { checker: a } = checker({
      fetch: async () => {
        posts += 1;
        inFlight += 1;
        most = Math.max(most, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 20));
        inFlight -= 1;
        return new Response('{}', { status: 200 });
      },
    });
    db.partitions = [{ parent: 'messages', ahead: 1 }];
    db.backup = { newest: { outcome: backupOutcome.code('upload_failed'), finishedAtMs: T0 - MIN }, lastDoneMs: T0 - HOUR };
    vi.spyOn(redis, 'info').mockResolvedValue('# Memory\r\nused_memory:90\r\nmaxmemory:100\r\n');
    expect((await a.tick()).sent.map((s) => s.kind)).toEqual(['kv_memory', 'backup', 'partitions']);
    expect(posts).toBe(3);
    expect(most).toBe(1);
  });

  it('sends backup\'s "none succeeded" with no run ever only once the table was first seen empty over 26 hours ago', async () => {
    const { checker: a, calls } = checker();
    db.backup = { newest: null, lastDoneMs: null };
    expect((await a.tick()).sent).toEqual([]);
    expect(await redis.hget(keys.alertState(), 'backup:empty')).toBe(String(T0));
    // Exactly 26 hours on: still fine; a moment later, it fires.
    clock = T0 + BACKUP_LATE_MS;
    await beat();
    expect((await a.tick()).sent).toEqual([]);
    clock += 1;
    await beat();
    expect((await a.tick()).sent).toEqual([{ kind: 'backup', state: 'firing', delivered: true }]);
    expect(String(calls[0]!.body['text'])).toContain('No database backup has succeeded yet');
    // A run recorded: the mark goes.
    db.backup = { newest: { outcome: backupOutcome.code('done'), finishedAtMs: clock }, lastDoneMs: clock };
    await minutes(a, 1);
    expect(await redis.hexists(keys.alertState(), 'backup:empty')).toBe(0);
  });

  it('gives stream_lag no verdict while a stream\'s waiting cannot be read: its run and its state stay as they were', async () => {
    const stream = keys.stream('msg');
    await redis.xgroup('CREATE', stream, 'pg', '0', 'MKSTREAM');
    const pipeline = redis.pipeline();
    for (let i = 0; i <= ALERT_STREAM_WAITING_LINE; i += 1) pipeline.xadd(stream, '*', 'f', 'x');
    await pipeline.exec();
    const { checker: a, calls } = checker();
    const runs = await minutes(a, ALERT_STREAM_LAG_CHECKS);
    expect(runs.at(-1)).toEqual([{ kind: 'stream_lag', state: 'firing', delivered: true }]);
    const run = await redis.hget(keys.alertState(), 'lag:msg');
    expect(JSON.parse(run!)).toEqual({ checks: ALERT_STREAM_LAG_CHECKS, waiting: ALERT_STREAM_WAITING_LINE + 1 });
    // The group goes: its waiting cannot be read. No clear, and the run stays.
    await redis.xgroup('DESTROY', stream, 'pg');
    expect(await minutes(a, ALERT_CLEAR_AFTER_CHECKS + 1)).toEqual([[], [], [], [], [], []]);
    expect(await redis.hget(keys.alertState(), 'lag:msg')).toBe(run);
    expect((await a.status(clock)).kinds.find((k) => k.kind === 'stream_lag')!.state).toBe('firing');
    expect(texts(calls)).toEqual(['Alert: A write-behind stream is backing up']);
  });

  it('sends nothing and saves nothing when the lease moved on during the reads', async () => {
    db.partitions = [{ parent: 'messages', ahead: 1 }];
    const { checker: a, calls, lines } = checker({
      readDb: async () => {
        await redis.set(keys.alertLease(), 'another-process', 'EX', 70);
        return db;
      },
    });
    expect(await a.tick()).toEqual({ checked: true, kvDown: false, sent: [] });
    expect(calls).toEqual([]);
    expect(await redis.hgetall(keys.alertState())).toEqual({});
    expect(lines.map((line) => line.message)).toEqual(['alert: the lease moved on during the check; nothing sent or saved']);
  });

  it('refuses a late holder\'s state write: the lease moved on while its message was on its way', async () => {
    db.partitions = [{ parent: 'messages', ahead: 1 }];
    let posts = 0;
    const { checker: a, lines } = checker({
      fetch: async () => {
        posts += 1;
        await redis.set(keys.alertLease(), 'another-process', 'EX', 70);
        return new Response('{}', { status: 200 });
      },
    });
    expect((await a.tick()).sent).toEqual([{ kind: 'partitions', state: 'firing', delivered: true }]);
    expect(posts).toBe(1);
    expect(await redis.hgetall(keys.alertState())).toEqual({});
    expect(await redis.hgetall(keys.alertChannels())).toEqual({});
    expect(await redis.exists(keys.alertSent('partitions'))).toBe(0);
    expect(await redis.get(keys.alertLease())).toBe('another-process');
    expect(lines.map((line) => line.message)).toEqual(['alert: the lease moved on; the checker\'s state was not saved']);
  });

  it('renews the lease before each send, so a run slowed by its channels keeps it', async () => {
    db.partitions = [{ parent: 'messages', ahead: 1 }];
    db.backup = { newest: { outcome: backupOutcome.code('upload_failed'), finishedAtMs: clock }, lastDoneMs: T0 - HOUR };
    let posts = 0;
    const { checker: a } = checker({
      fetch: async () => {
        posts += 1;
        // The first send took most of the lease's life.
        if (posts === 1) await redis.expire(keys.alertLease(), 5);
        return new Response('{}', { status: 200 });
      },
    });
    const { sent } = await a.tick();
    expect(sent.map((s) => s.kind).sort()).toEqual(['backup', 'partitions']);
    expect(posts).toBe(2);
    expect(await redis.ttl(keys.alertLease())).toBeGreaterThan(60);
    expect(await redis.exists(keys.alertSent('backup'), keys.alertSent('partitions'))).toBe(2);
  });

  it('sends no more and saves nothing when the lease moves on between sends', async () => {
    db.partitions = [{ parent: 'messages', ahead: 1 }];
    db.backup = { newest: { outcome: backupOutcome.code('upload_failed'), finishedAtMs: clock }, lastDoneMs: T0 - HOUR };
    let posts = 0;
    const { checker: a, lines } = checker({
      fetch: async () => {
        posts += 1;
        await redis.set(keys.alertLease(), 'another-process', 'EX', 70);
        return new Response('{}', { status: 200 });
      },
    });
    expect((await a.tick()).sent).toHaveLength(1);
    expect(posts).toBe(1);
    expect(await redis.hgetall(keys.alertState())).toEqual({});
    expect(await redis.exists(keys.alertSent('backup'), keys.alertSent('partitions'))).toBe(0);
    expect(lines.map((line) => line.message)).toEqual(['alert: the lease moved on between sends; the rest not sent, nothing saved']);
  });

  it('keeps an unreadable stream\'s run and last count while the other streams are read', async () => {
    const msg = keys.stream('msg');
    const like = keys.stream('like');
    await redis.xgroup('CREATE', msg, 'pg', '0', 'MKSTREAM');
    await redis.xgroup('CREATE', like, 'pg', '0', 'MKSTREAM');
    await redis.xadd(like, '*', 'f', 'x');
    const pipeline = redis.pipeline();
    for (let i = 0; i <= ALERT_STREAM_WAITING_LINE; i += 1) pipeline.xadd(msg, '*', 'f', 'x');
    await pipeline.exec();
    const { checker: a, calls } = checker();
    const runs = await minutes(a, ALERT_STREAM_LAG_CHECKS);
    expect(runs.at(-1)).toEqual([{ kind: 'stream_lag', state: 'firing', delivered: true }]);
    const run = await redis.hget(keys.alertState(), 'lag:msg');
    // msg's group goes; like is still read (and under the line) every check.
    await redis.xgroup('DESTROY', msg, 'pg');
    expect(await minutes(a, ALERT_CLEAR_AFTER_CHECKS + 1)).toEqual([[], [], [], [], [], []]);
    expect(await redis.hget(keys.alertState(), 'lag:msg')).toBe(run);
    expect(JSON.parse((await redis.hget(keys.alertState(), 'lag:like'))!)).toEqual({ checks: 0, waiting: 1 });
    expect((await a.status(clock)).kinds.find((k) => k.kind === 'stream_lag')!.state).toBe('firing');
    expect(texts(calls)).toEqual(['Alert: A write-behind stream is backing up']);
  });

  it('keeps the lease when it stops during a check, and sends nothing after it stopped', async () => {
    db.partitions = [{ parent: 'messages', ahead: 1 }];
    let open!: () => void;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    let reading!: () => void;
    const asked = new Promise<void>((resolve) => {
      reading = resolve;
    });
    const { checker: a, calls } = checker({
      readDb: async () => {
        reading();
        await gate;
        return db;
      },
    });
    const run = a.tick();
    await asked;
    const started = Date.now();
    await a.stop();
    expect(Date.now() - started).toBeGreaterThanOrEqual(1_900);
    expect(await redis.exists(keys.alertLease())).toBe(1);
    open();
    expect((await run).sent).toEqual([{ kind: 'partitions', state: 'firing', delivered: false }]);
    expect(calls).toEqual([]);
    expect(await a.tick()).toEqual({ checked: false, kvDown: false, sent: [] });
    // Its state went in under its own lease: the next holder sends the start.
    await redis.del(keys.alertLease());
    const { checker: b, calls: next } = checker();
    expect((await b.tick()).sent).toEqual([{ kind: 'partitions', state: 'firing', delivered: true }]);
    expect(next).toHaveLength(1);
  });

  it('starts on a timer only with a channel, and hands its lease back when it stops', async () => {
    const { checker: a } = checker({ everyMs: 20 });
    a.start();
    await vi.waitFor(async () => expect(await redis.exists(keys.alertLease())).toBe(1), { timeout: 2_000 });
    await a.stop();
    expect(await redis.exists(keys.alertLease())).toBe(0);
  });
});
