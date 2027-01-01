import { z } from 'zod';
import { backupOffsite, backupOutcome, likeKind, messageKind, restoreDrillOutcome, type BackupOutcome, type RestoreDrillOutcome } from '../codes.js';
import { pageQuerySchema, pageSchema } from '../pagination.js';
import { PERMISSION_GRANT } from '../permissions.js';
import { adminRoleKeySchema, adminRoleSchema } from './admin.js';
import { storageBackupStates, storageBackupViewSchema } from './adminStorage.js';
import { sideEffectsSchema } from './adminUsers.js';
import { timeSchema } from './common.js';

/**
 * The admin panel's system area: `/v1/admin/system/*` (the jobs and health
 * page, `system.read`; its actions `system.write` and, while the deployment
 * requires one, a session opened with the second factor) and the role
 * editor (`/v1/admin/roles/*`: `admins.read`, edits `admins.manage` and the
 * second factor).
 *
 * Nothing on this wire names a person: no job id, job data or failure
 * message (job ids and data carry raw user ids and tokens); a failed stream
 * entry shows its stream, why it failed, its deliveries, when it was sent and
 * its kind, never who sent it, to whom, or in which conversation.
 */

const int = z.number().int().nonnegative();

/** Queue and job names. */
export const opsNameSchema = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
export const streamNameSchema = z.enum(['like', 'match', 'msg']);
export type StreamName = z.infer<typeof streamNameSchema>;
/** A Valkey stream entry id (`<ms>-<seq>`). */
export const streamIdSchema = z.string().regex(/^[0-9]{1,15}-[0-9]{1,10}$/);

/** System writes one admin may make in an hour. */
export const SYSTEM_WRITES_PER_HOUR = 60;
/** Failed job ids read per queue for the overview (newest first). */
export const SYSTEM_FAILED_SCAN = 200;
/** Failed job ids a retry or a remove reads (newest first). */
export const SYSTEM_FAILED_ACTION_SCAN = 1_000;
/** Jobs one retry or remove acts on. */
export const SYSTEM_JOB_ACTION_MAX = 500;
export const SYSTEM_DEAD_LETTER_DELETE_MAX = 500;
export const SYSTEM_DEAD_LETTER_PAGE_MAX = 100;
/** A process not heard from for this long is not listed. */
export const PROCESS_STALE_MS = 90_000;
/** A partition's transaction age worth a look (autovacuum). */
export const PARTITION_XID_AGE_WARN = 150_000_000;
/** kv-core memory use that warrants attention, and danger. */
export const VALKEY_MEMORY_WARN = 0.7;
export const VALKEY_MEMORY_DANGER = 0.9;

// ─── Health ─────────────────────────────────────────────────────────────────

/** `latencyMs` in whole milliseconds (`latencyMsOf`): 0 means under 1 ms. */
const up = z.object({ status: z.enum(['up', 'down']), latencyMs: int });

export const adminSystemHealthSchema = z.object({
  at: timeSchema,
  database: up,
  valkey: z.array(
    up.extend({
      name: z.enum(['core', 'cache']),
      /** cache: no separate instance (REDIS_CACHE_URL unset), the core one serves it. */
      sharedWithCore: z.boolean(),
      usedBytes: int.nullable(),
      /** null: no limit. */
      maxBytes: int.nullable(),
      policy: z.string().nullable(),
    }),
  ),
  /** The job pipeline's beat (`system/heartbeat`, every 30 s): the worker that ran it. */
  heartbeat: z.object({ at: timeSchema, worker: z.string() }).nullable(),
  workers: z.array(
    z.object({
      name: z.string(),
      at: timeSchema,
      startedAt: timeSchema,
      cfgVersion: int.nullable(),
      queues: z.array(opsNameSchema),
      streams: z.array(streamNameSchema),
      maint: z.boolean(),
    }),
  ),
  apis: z.array(
    z.object({
      name: z.string(),
      at: timeSchema,
      startedAt: timeSchema,
      cfgVersion: int.nullable(),
      rolesVersion: int.nullable(),
      rolesFailing: z.boolean(),
      /** The process that answered. */
      self: z.boolean(),
    }),
  ),
  /** `version`: `cfg:v` now; `loaded`: what the answering process has loaded. */
  config: z.object({ version: int.nullable(), loaded: int.nullable() }),
  /**
   * GIF search's provider calls of the UTC day (`day`, `YYYY-MM-DD`; null:
   * unreadable) and `chat.gif.dailySearchCap`, past which only cached
   * answers are served. Absent from an API that predates it.
   */
  gif: z.object({ day: z.string().regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/), calls: int.nullable(), cap: int, enabled: z.boolean() }).optional(),
});
export type AdminSystemHealth = z.infer<typeof adminSystemHealthSchema>;

// ─── How the phones get their pushes ────────────────────────────────────────

/** A count of the phones is kept this long: it reads every one of them. */
export const NEWS_PHONES_KEEP_SECONDS = 600;

export const adminNewsPhonesSchema = z.object({
  /** When they were counted. */
  at: timeSchema,
  /** With an FCM token. */
  token: int,
  /** That ask for their news now and then, and that keep a quiet connection. */
  checks: int,
  live: int,
  /** With a token and a way of their own. */
  both: int,
  /** With neither: only the open app tells them. */
  neither: int,
});

export const adminSystemNewsSchema = z.object({
  at: timeSchema,
  /** `news.settings` as the answering process has it. */
  settings: z.object({ enabled: z.boolean(), checkMinutes: int, live: z.boolean() }),
  /** The phones signed in with notifications on (a phone with two ways is counted under each). Null: they could not be counted. */
  phones: adminNewsPhonesSchema.nullable(),
  /** The pushes of the UTC day `day` (`YYYY-MM-DD`): the ones FCM took, and the ones phones took by asking, by how they ask. Null: unreadable. */
  pushes: z.object({ day: z.string().regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/), fcm: int, checks: int, live: int }).nullable(),
});
export type AdminSystemNews = z.infer<typeof adminSystemNewsSchema>;

// ─── Queues and scheduled tasks ─────────────────────────────────────────────

export const adminRunSchema = z.object({
  at: timeSchema,
  ok: z.boolean(),
  durationMs: int.nullable(),
  attempt: int,
  attempts: int,
  willRetry: z.boolean(),
  /** The error's class (and SQLSTATE), never its message. */
  error: z.string().nullable(),
  /** Started from the jobs page. */
  manual: z.boolean(),
  /** The job's own numeric result (`leased: false`: another run held the lease, so this one did nothing). */
  summary: z.record(z.string(), z.union([z.number(), z.boolean()])),
});
export type AdminRun = z.infer<typeof adminRunSchema>;

export const adminFailedGroupSchema = z.object({
  /** The job name (`other`: an id that names none). */
  name: opsNameSchema,
  count: int,
  newestAt: timeSchema,
  oldestAt: timeSchema,
  retryable: z.boolean(),
});

export const adminQueueSchema = z.object({
  name: opsNameSchema,
  paused: z.boolean(),
  /** waiting = wait + prioritized + waiting-children (a paused queue keeps its jobs in wait). */
  counts: z.object({ waiting: int, active: int, delayed: int, failed: int, completed: int }),
  failed: z.object({
    /** Failed ids read (the newest). */
    scanned: int,
    /** More failed jobs exist than were read. */
    more: z.boolean(),
    groups: z.array(adminFailedGroupSchema),
  }),
});
export type AdminQueue = z.infer<typeof adminQueueSchema>;

export const adminTaskSchema = z.object({
  queue: opsNameSchema,
  name: opsNameSchema,
  /** Every this many milliseconds, or the cron `pattern` (in `tz`). */
  every: int.nullable(),
  pattern: z.string().nullable(),
  tz: z.string().nullable(),
  nextAt: timeSchema.nullable(),
  last: adminRunSchema.nullable(),
  lastOkAt: timeSchema.nullable(),
  runnable: z.boolean(),
});
export type AdminTask = z.infer<typeof adminTaskSchema>;

export const adminSystemQueuesSchema = z.object({
  at: timeSchema,
  queues: z.array(adminQueueSchema),
  tasks: z.array(adminTaskSchema),
});
export type AdminSystemQueues = z.infer<typeof adminSystemQueuesSchema>;

// ─── Write-behind streams ───────────────────────────────────────────────────

export const adminStreamHealthSchema = z.object({
  name: streamNameSchema,
  /** Entries the stream keeps (XLEN), written ones included until a trim removes them. */
  length: int,
  /** Entries still to be written: `pending` + `undelivered`; null when the group is missing or the undelivered count is unknown. */
  waiting: int.nullable(),
  /** Delivered to the writers and not acknowledged. */
  pending: int,
  dead: int,
  lagMs: int.nullable(),
  group: z.boolean(),
  consumers: int,
  undelivered: int.nullable(),
  oldestPendingAt: timeSchema.nullable(),
  lastDeliveredAt: timeSchema.nullable(),
  watermarkLagMs: int.nullable(),
});
export const adminSystemStreamsSchema = z.object({ at: timeSchema, streams: z.array(adminStreamHealthSchema) });
export type AdminSystemStreams = z.infer<typeof adminSystemStreamsSchema>;

export const deadLetterReasons = ['rejected', 'malformed', 'deliveries', 'other'] as const;
/** What a failed entry was: a message's kind, or a like's. */
export const deadLetterKinds = [...messageKind.names, ...likeKind.names] as const;

/** A failed entry of a write-behind stream: its own id (to delete it), never a person, a conversation or a public id. */
export const adminDeadLetterSchema = z.strictObject({
  /** The failed entry's id in `wb:<stream>:dead`. */
  id: streamIdSchema,
  stream: streamNameSchema,
  /** When it failed (its id's time). */
  at: timeSchema,
  /** When it was sent (the original entry's time). */
  entryAt: timeSchema.nullable(),
  reason: z.enum(deadLetterReasons),
  deliveries: int,
  kind: z.enum(deadLetterKinds).nullable(),
});
export type AdminDeadLetter = z.infer<typeof adminDeadLetterSchema>;
export const adminDeadLetterPageSchema = pageSchema(adminDeadLetterSchema);
export const adminDeadLetterParamsSchema = z.object({ stream: streamNameSchema });
export const adminDeadLetterQuerySchema = pageQuerySchema.extend({
  limit: z.coerce.number().int().min(1).max(SYSTEM_DEAD_LETTER_PAGE_MAX).default(50),
});

// ─── Partitions ─────────────────────────────────────────────────────────────

export const adminPartitionSchema = z.object({
  name: z.string(),
  from: timeSchema,
  to: timeSchema,
  dropAfter: timeSchema.nullable(),
  rowsEstimate: int.nullable(),
  bytesEstimate: int,
  xidAge: int,
});

export const adminPartitionParentSchema = z.object({
  parent: z.string(),
  period: z.enum(['week', 'month']),
  premake: int,
  retention: z.object({ months: int, days: int }).nullable(),
  /** Partitions that start after now. */
  ahead: int,
  /** A partition holds now. */
  current: z.boolean(),
  /** When the oldest partition may be dropped. */
  nextDropAfter: timeSchema.nullable(),
  rowsEstimate: int,
  bytesEstimate: int,
  maxXidAge: int,
  /** Oldest first. */
  partitions: z.array(adminPartitionSchema),
});

export const adminSystemPartitionsSchema = z.object({ at: timeSchema, parents: z.array(adminPartitionParentSchema) });
export type AdminSystemPartitions = z.infer<typeof adminSystemPartitionsSchema>;

// ─── Backups ────────────────────────────────────────────────────────────────

/** The runs `GET /v1/admin/system/backups` answers, newest first. */
export const BACKUP_RUNS_SHOWN = 30;
/** A newest run that is done but finished longer ago than this is late: the nightly task stopped running. */
export const BACKUP_LATE_MS = 26 * 3_600_000;

export const backupStates = ['ok', 'late', 'failing', 'never'] as const;
export type BackupState = (typeof backupStates)[number];

/** One run of pg-backup (a backup_runs row): no file name, URL, key or host. */
export const adminBackupRunSchema = z.object({
  startedAt: timeSchema,
  finishedAt: timeSchema,
  outcome: backupOutcome.schema,
  /** The encrypted file; absent when the run wrote none. */
  sizeBytes: int.optional(),
  offsite: backupOffsite.schema,
});
export type AdminBackupRun = z.infer<typeof adminBackupRunSchema>;

/** A newest restore drill that finished longer ago than this is late: the monthly task stopped running. */
export const RESTORE_DRILL_LATE_MS = 35 * 86_400_000;

export const restoreDrillStates = ['ok', 'late', 'failing'] as const;
export type RestoreDrillState = (typeof restoreDrillStates)[number];

/** The newest run of pg-restore-drill (a restore_drills row): no file name, path, key or person. */
export const adminRestoreDrillSchema = z.object({
  startedAt: timeSchema,
  finishedAt: timeSchema,
  outcome: restoreDrillOutcome.schema,
  state: z.enum(restoreDrillStates),
  /** The restored backup's own time (from its name); absent when none was found. */
  backupAt: timeSchema.optional(),
  /** That backup's encrypted file; absent when none was found. */
  sizeBytes: int.optional(),
  /** How long the decryption and restore took; absent when nothing was restored. */
  restoreMs: int.optional(),
});
export type AdminRestoreDrill = z.infer<typeof adminRestoreDrillSchema>;

/**
 * How a kv-backup run ended (the kv-core hash `ops:kvbackup`'s `outcome`): done; not set up (no KV_BACKUP_S3_URL);
 * not written (the settings refused, the snapshot or the encryption failed); off-site settings unusable; upload
 * failed; off-site copies kept (the bucket keeps versions or locks objects); prune failed.
 */
export const kvBackupOutcomes = ['done', 'not_set_up', 'not_written', 'offsite_settings', 'upload_failed', 'offsite_kept', 'prune_failed'] as const;
export type KvBackupOutcome = (typeof kvBackupOutcomes)[number];

export const kvCopyStates = ['ok', 'late', 'failing', 'not_set_up'] as const;
export type KvCopyState = (typeof kvCopyStates)[number];

/** The newest kv-backup run: when it ended, how, and the encrypted file's size. No URL, key or file name. */
export const adminKvCopySchema = z.object({
  at: timeSchema,
  outcome: z.enum(kvBackupOutcomes),
  state: z.enum(kvCopyStates),
  /** The encrypted snapshot; absent when the run wrote none. */
  sizeBytes: int.optional(),
});
export type AdminKvCopy = z.infer<typeof adminKvCopySchema>;

export const adminSystemBackupsSchema = z.object({
  /** The API's BACKUP_KEEP_DAYS (the deploy keeps it equal to pg-backup's). */
  keepDays: int,
  state: z.enum(backupStates),
  /** When the newest done run finished; absent while there is none. */
  lastSuccessAt: timeSchema.optional(),
  /** Newest first. */
  runs: z.array(adminBackupRunSchema).max(BACKUP_RUNS_SHOWN),
  /**
   * The storage pool's stores marked for the backup copies (on or off), by id: for the owner only. Absent for other
   * roles, and from answers before this field existed.
   */
  stores: z.array(storageBackupViewSchema.extend({ memberId: z.number().int().positive(), name: z.string() })).optional(),
  /** For the other roles: how many stores are marked and the worst of their states (null without any), no name. */
  storesSummary: z.object({ count: int, worst: z.enum(storageBackupStates).nullable() }).optional(),
  /** The newest restore drill (null: none ran yet). Absent from answers before this field existed. */
  drill: adminRestoreDrillSchema.nullable().optional(),
  /** The newest kv-core copy run (null: none ran yet). Absent from answers before this field existed. */
  kvCopy: adminKvCopySchema.nullable().optional(),
});
export type AdminSystemBackups = z.infer<typeof adminSystemBackupsSchema>;

/**
 * The backups' state from the newest run: `never` without one, `failing`
 * when it did not end done, `late` when it did but finished more than 26 h
 * before `nowMs` (the scheduled task stopped running), else `ok`.
 */
export function backupState(newest: { outcome: BackupOutcome; finishedAtMs: number } | undefined, nowMs: number): BackupState {
  if (newest === undefined) return 'never';
  if (newest.outcome !== 'done') return 'failing';
  return nowMs - newest.finishedAtMs > BACKUP_LATE_MS ? 'late' : 'ok';
}

/** An outside copy older than this no longer counts as one. */
export const BACKUP_OUTSIDE_MS = 48 * 3_600_000;

/**
 * Whether every good copy of the database lies on the server itself: no run
 * of the 48 h up to the newest one went to the outside address and no store of the pool
 * holds a current copy. Asked only of backups that are otherwise fine (a
 * failed or late run says more).
 */
export function backupOnlyHere(data: AdminSystemBackups): boolean {
  const newest = data.runs[0];
  if (data.state !== 'ok' || newest === undefined) return false;
  const since = Date.parse(newest.finishedAt) - BACKUP_OUTSIDE_MS;
  if (data.runs.some((run) => run.offsite === 'uploaded' && Date.parse(run.finishedAt) >= since)) return false;
  if (data.stores !== undefined) return !data.stores.some((store) => store.newestAt !== null && Date.parse(store.newestAt) >= since);
  return !(data.storesSummary !== undefined && data.storesSummary.count > 0 && data.storesSummary.worst === 'ok');
}

/**
 * The restore drills' state from the newest drill: `failing` when it did not
 * end done, `late` when it did but finished more than 35 days before `nowMs`
 * (the monthly task stopped running), else `ok`.
 */
export function restoreDrillState(newest: { outcome: RestoreDrillOutcome; finishedAtMs: number }, nowMs: number): RestoreDrillState {
  if (newest.outcome !== 'done') return 'failing';
  return nowMs - newest.finishedAtMs > RESTORE_DRILL_LATE_MS ? 'late' : 'ok';
}

/**
 * The kv-core copies' state from the newest run: `not_set_up` when it found
 * no KV_BACKUP_S3_URL, `failing` when it ended otherwise than done, `late`
 * when it did but ended more than 26 h before `nowMs` (the daily task
 * stopped running), else `ok`.
 */
export function kvCopyState(newest: { outcome: KvBackupOutcome; atMs: number }, nowMs: number): KvCopyState {
  if (newest.outcome === 'not_set_up') return 'not_set_up';
  if (newest.outcome !== 'done') return 'failing';
  return nowMs - newest.atMs > BACKUP_LATE_MS ? 'late' : 'ok';
}

// ─── Alerts ─────────────────────────────────────────────────────────────────

/**
 * The conditions the alert checker watches, in the card's order (the two
 * queues people wait in stand side by side; other new kinds are appended).
 * `kv_down` is sent by a process that cannot reach kv-core (no lease, no
 * state).
 */
export const alertKinds = [
  'worker_down',
  'kv_memory',
  'backup',
  'dead_letters',
  'stream_lag',
  'partitions',
  'jobs_failed',
  'kv_down',
  'reports_overdue',
  'photos_waiting',
  'restore_drill',
  'db_down',
  'write_behind_stuck',
  'store_ack',
  'partition_xid_age',
  'app_crash',
  'brake',
  'danger',
  'codes_not_sent',
  'disk',
  'api_down',
] as const;
export type AlertKind = (typeof alertKinds)[number];
export const alertKindSchema = z.enum(alertKinds);

/** Where alerts go (each from the environment only). */
export const alertChannelNames = ['telegram', 'webhook'] as const;
export type AlertChannelName = (typeof alertChannelNames)[number];

/** How long a kind may be muted, in hours. */
export const alertMuteHours = [1, 6, 24] as const;
export type AlertMuteHours = (typeof alertMuteHours)[number];
/** Test messages one admin may send in an hour. */
export const ALERT_TESTS_PER_HOUR = 5;

/** worker_down: the worker's beat is older than this. */
export const ALERT_WORKER_BEAT_MS = 180_000;
/** kv_memory: kv-core uses this share of its maxmemory or more. */
export const ALERT_KV_MEMORY_LINE = 0.8;
/** dead_letters: a dead-letter stream took an entry this recently. */
export const ALERT_DEAD_LETTER_WINDOW_MS = 600_000;
/** stream_lag: a stream's waiting entries above this … */
export const ALERT_STREAM_WAITING_LINE = 10_000;
/** … for this many checks running. */
export const ALERT_STREAM_LAG_CHECKS = 5;
/** partitions: a registered parent has fewer partitions than this starting after now … */
export const ALERT_PARTITIONS_AHEAD_MIN = 2;
/** … or still holds a partition more than this past its drop time (`partitions_overview()`'s drop_after_ms). */
export const ALERT_PARTITION_DROP_LATE_MS = 2 * 86_400_000;
/** jobs_failed: more failed jobs of one name than this … */
export const ALERT_JOBS_FAILED_LINE = 20;
/** … in this window. */
export const ALERT_JOBS_FAILED_WINDOW_MS = 600_000;
/** reports_overdue: open reports past their answer time (the live snapshot's `reportsOverdue`) above this. */
export const ALERT_REPORTS_OVERDUE_LINE = 0;
// photos_waiting has no line here: the oldest photo waited longer than app_config `photos.rules` `alert_minutes`, set on
// the photo queue (0: never).
/** brake: while something is closed the team is reminded this often, first when it has been closed this long. */
export const ALERT_BRAKE_REMINDER_MS = 3_600_000;
/** danger: a new report of danger is told at once, but two messages are at least this far apart … */
export const ALERT_DANGER_GAP_MS = 600_000;
/** … and while nobody has opened what waits, it is told again this often. */
export const ALERT_DANGER_REMINDER_MS = 3_600_000;
/** codes_not_sent: this many different numbers got no sign-in code … */
export const ALERT_CODES_NUMBERS = 3;
/** … within this long, and none was sent since. */
export const ALERT_CODES_WINDOW_MS = 1_800_000;
/** disk: the server's disk is this full or more. */
export const ALERT_DISK_LINE = 0.8;
/** api_down: no process of the app's API has reported for this long (it reports every 30 s). */
export const ALERT_API_REPORT_MS = 180_000;
/** db_down: the checker's database read failed on this many checks in a row. */
export const ALERT_DB_DOWN_CHECKS = 3;
/** write_behind_stuck: an entry still pending was delivered this many times or more … */
export const ALERT_WB_DELIVERIES_LINE = 10;
/** … or entries have waited longer than this while the stream's last flush is older than it … */
export const ALERT_WB_FLUSH_LATE_MS = 300_000;
/** … or a stream's memory (`MEMORY USAGE`, sampled) is above this (1 GiB), or rows went missing from a batch today. */
export const ALERT_WB_STREAM_BYTES_LINE = 1_073_741_824;
/** store_ack: a granted Play purchase not acknowledged this long after its start (the store refunds it after 3 days). */
export const ALERT_STORE_ACK_LATE_MS = 48 * 3_600_000;
/**
 * partition_xid_age: a partition's `age(relfrozenxid)` above the server's `autovacuum_freeze_max_age` plus this
 * (250 million with the default 200 million): autovacuum freezes a table once its age passes that setting, so an age
 * this far over it means autovacuum is not keeping up (a closed partition below it is normal).
 */
export const ALERT_PARTITION_XID_AGE_MARGIN = 50_000_000;
/** app_crash: a new fault of the app (first seen, or back after "solved", within a week) has more reports than this in an hour. */
export const ALERT_CRASH_LINE = 20;

/** Why a send failed: `timeout`, `dns`, `refused`, `reset`, `tls`, `connection`, `redirect`, `http_<status>`; never a host, URL or token. */
export const alertFailureCodeSchema = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/);

export const adminAlertChannelSchema = z.object({
  name: z.enum(alertChannelNames),
  /** Its variables are set in the environment of the process that answered (never their values). */
  setUp: z.boolean(),
  /** The last message this channel took. */
  lastSentAt: timeSchema.nullable(),
  /** The last send this channel refused or did not answer in time. */
  lastFailure: z.object({ at: timeSchema, code: alertFailureCodeSchema }).nullable(),
});

export const adminAlertKindSchema = z.object({
  kind: alertKindSchema,
  state: z.enum(['fine', 'firing']),
  /** When it started holding (firing only). */
  since: timeSchema.nullable(),
  mutedUntil: timeSchema.nullable(),
  /** The last message of this kind a channel took (start, repeat or clear). */
  lastSentAt: timeSchema.nullable(),
  /**
   * A line that is not the same everywhere. partition_xid_age: as the checker last read it (the server's
   * `autovacuum_freeze_max_age` plus {@link ALERT_PARTITION_XID_AGE_MARGIN}), null before a read. photos_waiting: the
   * minutes set with it (`photos.rules`; 0: this alert is off), null before the settings are read. Absent for the
   * other kinds.
   */
  line: z.number().int().nonnegative().nullable().optional(),
});

export const adminSystemAlertsSchema = z.object({
  at: timeSchema,
  /** A channel is set up: false, no check runs (and `kinds` is empty). */
  setUp: z.boolean(),
  channels: z.array(adminAlertChannelSchema),
  kinds: z.array(adminAlertKindSchema),
});
export type AdminSystemAlerts = z.infer<typeof adminSystemAlertsSchema>;

export const adminAlertMuteSchema = z.strictObject({
  kind: alertKindSchema,
  hours: z.union([z.literal(1), z.literal(6), z.literal(24)]),
});
export type AdminAlertMute = z.infer<typeof adminAlertMuteSchema>;
export const adminAlertMutedSchema = z.object({ kind: alertKindSchema, mutedUntil: timeSchema, sideEffects: sideEffectsSchema });

/** The test message takes no options. */
export const adminAlertTestSchema = z.strictObject({});
export const adminAlertTestResultSchema = z.object({
  /** Each channel that is set up, and whether it took the message. */
  channels: z.array(z.object({ name: z.enum(alertChannelNames), ok: z.boolean(), code: alertFailureCodeSchema.nullable() })),
  sideEffects: sideEffectsSchema,
});
export type AdminAlertTestResult = z.infer<typeof adminAlertTestResultSchema>;

// ─── System writes ──────────────────────────────────────────────────────────

export const adminDeadLetterDeleteSchema = z.union([
  z.strictObject({ stream: streamNameSchema, ids: z.array(streamIdSchema).min(1).max(SYSTEM_DEAD_LETTER_DELETE_MAX) }),
  /** Every failed entry up to and including `upTo`; newer ones stay. */
  z.strictObject({ stream: streamNameSchema, upTo: streamIdSchema }),
]);
export type AdminDeadLetterDelete = z.infer<typeof adminDeadLetterDeleteSchema>;
export const adminJobGroupSchema = z.strictObject({
  queue: opsNameSchema,
  name: opsNameSchema,
  /** At most this many (the newest), e.g. the count the panel showed; never more than SYSTEM_JOB_ACTION_MAX. */
  max: z.number().int().min(1).max(SYSTEM_JOB_ACTION_MAX).optional(),
});
export const adminTaskRunSchema = z.strictObject({ queue: opsNameSchema, name: opsNameSchema });

export const adminDeadLetterDeletedSchema = z.object({ deleted: int, sideEffects: sideEffectsSchema });
export const adminJobGroupResultSchema = z.object({
  /** Failed jobs of the name found among the newest read. */
  matched: int,
  /** Those retried (or removed); a job that changed meanwhile is skipped. */
  done: int,
  /** More may remain: run it again. */
  more: z.boolean(),
  sideEffects: sideEffectsSchema,
});
export const adminTaskRunResultSchema = z.object({
  queued: z.boolean(),
  /** This minute's run was started already (it is still kept): nothing added, nothing written. */
  already: z.boolean(),
  jobId: z.string(),
  sideEffects: sideEffectsSchema,
});

// ─── Roles ──────────────────────────────────────────────────────────────────

export const ROLE_GRANTS_MAX = 64;
export const adminRoleGrantSchema = z.string().regex(PERMISSION_GRANT);
export const adminRoleParamsSchema = z.object({ key: adminRoleKeySchema });

/** `grants`: what the role holds after the save; `base`: its grants as the panel read them (a different stored set is a 409). */
export const adminRoleUpdateSchema = z.strictObject({
  grants: z.array(adminRoleGrantSchema).max(ROLE_GRANTS_MAX),
  base: z.array(adminRoleGrantSchema).max(ROLE_GRANTS_MAX),
});
export type AdminRoleUpdate = z.infer<typeof adminRoleUpdateSchema>;

export const adminRoleUpdatedSchema = z.object({
  role: adminRoleSchema,
  /** Holders signed out because access was taken away (none when it only grew). */
  signedOut: z.object({ admins: int, sessions: int }),
  /** Every API process was told (false: they pick it up within a minute). */
  announced: z.boolean(),
  sideEffects: sideEffectsSchema,
});
export type AdminRoleUpdated = z.infer<typeof adminRoleUpdatedSchema>;

export const adminRoleHoldersSchema = z.object({ items: z.array(z.object({ key: adminRoleKeySchema, admins: int })) });
export type AdminRoleHolders = z.infer<typeof adminRoleHoldersSchema>;
