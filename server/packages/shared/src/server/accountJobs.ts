import type { Redis } from 'ioredis';
import { z } from 'zod';
import { REFERRAL_LIMITS } from '../growth.js';
import { idTime } from '../ids.js';
import type { KeyBuilder } from './kv/keys.js';
import { luaScript, runScript } from './kv/scripts.js';
import { jobId } from './queues.js';

/**
 * The `account` queue's deletion jobs (and the realtime kick that could not
 * be sent at once), as the API queues them and the worker runs them:
 *
 * - `deletion-fanout` (`deletion-fanout.<uid>.<deletedAtMs>`, at once): the
 *   Valkey side of a deletion (the person's conversations leave their
 *   peers' lists, `conversation_end` to each peer, the card and deck queue
 *   go, `vis:out`) and the Centrifugo disconnect.
 * - `purge` (`purge.<uid>.<deletedAtMs>`, delayed to the purge time): the
 *   tombstone (`account_purge()`), then the photo blobs and rows.
 * - `deletion-sweep` (scheduled): queues again a purge whose job was lost,
 *   and a fan-out that could not be queued.
 * - `realtime-end` (`realtime-end.<uid>.<atMs>`, at once): the Centrifugo
 *   kick of a revocation (sign-out, ban, deletion) whose own call failed;
 *   retried for longer than a connection token lives, so a live connection
 *   of a revoked session does not outlast it.
 *
 * The deletion time is part of both ids, so a deletion after a restore gets
 * jobs of its own while the earlier ones are still kept.
 */

export const ACCOUNT_QUEUE = 'account' as const;

export const accountJobNames = {
  fanout: 'deletion-fanout',
  purge: 'purge',
  sweep: 'deletion-sweep',
  realtimeEnd: 'realtime-end',
  /** Daily: support requests waiting for the person closed after the quiet days, open ones of erased accounts closed, closed ones deleted after their retention. */
  supportSweep: 'support-sweep',
  /** One invited account's pending claim decided (`referral.<uid>.<atMs>`): rewarded, refused, expired, or left waiting. */
  referral: 'referral',
  /** A decision on a photo let a person be shown, or took them out (`shown.<uid>.<photo>`): they hear it, and what they sent meanwhile is told. */
  shown: 'shown',
  /** Daily: pending claims past their days expired, those of accounts that left refused, the rest checked again. */
  referralSweep: 'referral-sweep',
  /** The people of one gift to a group given theirs, a step at a time (`gift-group.<giftId>`). */
  giftGroup: 'gift-group',
  /** Every ten minutes: a running gift whose job was lost is given on, and who was in gifts of long ago is forgotten. */
  giftSweep: 'gift-sweep',
} as const;

const id = z.string().regex(/^[1-9][0-9]{0,18}$/);
const epochMs = z.number().int().nonnegative();

export const deletionFanoutDataSchema = z.object({
  userId: id,
  deletedAtMs: epochMs,
  /** Ids of the `conversation_end` events by conversation, minted once so a retried publish is delivered once. */
  eventIds: z.record(id, id).optional(),
});
export type DeletionFanoutData = z.infer<typeof deletionFanoutDataSchema>;

export const purgeDataSchema = z.object({
  userId: id,
  deletedAtMs: epochMs,
  /** When it was due when queued; the purge itself checks the current rule. */
  purgeAtMs: epochMs,
});
export type PurgeData = z.infer<typeof purgeDataSchema>;

export const realtimeEndDataSchema = z.object({
  userId: id,
  /** When the revocation asked for it (part of the job id: each revocation gets a job of its own). */
  atMs: epochMs,
});
export type RealtimeEndData = z.infer<typeof realtimeEndDataSchema>;

/** The invited account whose claim a `referral` job decides. */
export const referralCheckDataSchema = z.object({
  userId: id,
  /** When it was asked for (part of the job id: each moment that may qualify the account gets a job of its own). */
  atMs: epochMs,
});
export type ReferralCheckData = z.infer<typeof referralCheckDataSchema>;

/** The decided photo after which `shown` looks where its owner stands. */
export const shownDataSchema = z.object({ userId: id, photoId: id, approved: z.boolean() });
export type ShownData = z.infer<typeof shownDataSchema>;

/** The gift to a group whose waiting people a `gift-group` job gives theirs. */
export const giftGroupDataSchema = z.object({ giftId: id });
export type GiftGroupData = z.infer<typeof giftGroupDataSchema>;

/**
 * Whether an account may still have a claim waiting: it signed up within the
 * longest claim days plus the longest wait (a day's margin for the sweep).
 * Older accounts are never checked, so their approvals queue nothing.
 */
export function referralMayWait(userId: string, nowMs: number = Date.now()): boolean {
  return nowMs - idTime(userId).getTime() < (REFERRAL_LIMITS.claimDaysMax + REFERRAL_LIMITS.pendingDaysMax + 1) * 86_400_000;
}

export const accountJobIds = {
  fanout: (userId: string, deletedAtMs: number) => jobId(accountJobNames.fanout, userId, deletedAtMs),
  purge: (userId: string, deletedAtMs: number) => jobId(accountJobNames.purge, userId, deletedAtMs),
  realtimeEnd: (userId: string, atMs: number) => jobId(accountJobNames.realtimeEnd, userId, atMs),
  referral: (userId: string, atMs: number) => jobId(accountJobNames.referral, userId, atMs),
  shown: (data: ShownData) => jobId(accountJobNames.shown, data.userId, data.photoId, data.approved ? 'in' : 'out'),
  giftGroup: (giftId: string) => jobId(accountJobNames.giftGroup, giftId),
};

/**
 * Attempts of the account jobs: a fan-out retries for about an hour, a purge
 * for about a day, an export for about two hours, a realtime kick for about
 * three hours (exponential from 5 s: longer than a connection token lives).
 */
export const accountJobAttempts = {
  fanout: { attempts: 8, backoffMs: 15_000 },
  purge: { attempts: 12, backoffMs: 60_000 },
  export: { attempts: 8, backoffMs: 30_000 },
  realtimeEnd: { attempts: 12, backoffMs: 5_000 },
  referral: { attempts: 8, backoffMs: 15_000 },
  shown: { attempts: 8, backoffMs: 5_000 },
  giftGroup: { attempts: 8, backoffMs: 5_000 },
} as const;

/**
 * `export` (`export.<exportId>`, at once): the account's data as a ZIP in the
 * private bucket (`exports/<exportId>.zip`), announced to the person with a
 * link valid {@link EXPORT_LINK_TTL_SECONDS}; the same job deletes the archive
 * when the link has run out. One export a person per {@link EXPORT_EVERY_SECONDS}
 * (`exp:<uid>`, set by the API).
 */
export const EXPORT_JOB = 'export' as const;
export const EXPORT_LINK_TTL_SECONDS = 24 * 3_600;
export const EXPORT_EVERY_SECONDS = 7 * 86_400;
/** A link with less left than this is not handed out (announced or read). */
export const EXPORT_LINK_MIN_SECONDS = 60;
/**
 * How long an export asked for and not stored reads `pending`: well past the
 * job's last retry ({@link accountJobAttempts}), so one that failed for good
 * (or was lost) reads `none` instead of being built forever.
 */
export const EXPORT_PENDING_MAX_SECONDS = 6 * 3_600;

/** The longest city name an export's job carries. */
export const EXPORT_CITY_NAME_MAX = 200;

export const exportDataSchema = z.object({
  userId: id,
  exportId: id,
  /** Kept by the job: the archive's key once stored, the event's id, and when the link runs out (an admin's: when the archive goes). */
  stored: z.object({ key: z.string().regex(/^(?:exports|admin-exports)\/[1-9][0-9]{0,18}\.zip$/), eventId: id, expiresAtMs: epochMs }).optional(),
  published: z.boolean().optional(),
  /**
   * An export an admin asked for (`POST /v1/admin/users/{id}/export`): its own
   * keys and object prefix, nothing announced to the person, `messages.json`
   * only when `messages`, `support.json` only when `support`, `reports.json`
   * only when `reports` (absent in a job queued before it was asked about:
   * none), and `about.json` saying which.
   */
  admin: z.object({ adminId: z.number().int().positive(), messages: z.boolean(), support: z.boolean(), reports: z.boolean().optional() }).optional(),
  /**
   * The names of the person's home city and of a stay not ended yet, as the
   * API names them when the export is asked for (the worker has no city
   * table). Names only: never a city id, a cell or coordinates.
   */
  cities: z
    .object({
      home: z.string().min(1).max(EXPORT_CITY_NAME_MAX).optional(),
      travel: z.object({ name: z.string().min(1).max(EXPORT_CITY_NAME_MAX), untilMs: epochMs }).optional(),
    })
    .optional(),
});
export type ExportData = z.infer<typeof exportDataSchema>;
export type ExportCities = NonNullable<ExportData['cities']>;

export const exportJobId = (exportId: string): string => jobId(EXPORT_JOB, exportId);

/**
 * `exp:r:<uid>` (kv-core, {@link EXPORT_EVERY_SECONDS}): written by the job
 * once the archive is stored, before it is announced, so `GET /v1/me/export`
 * can hand the link to a phone that missed the announcement. It outlives the
 * week's `exp:<uid>`; only a record naming that export counts.
 */
export const exportReadySchema = z.object({ id, exp: epochMs });
export type ExportReady = z.infer<typeof exportReadySchema>;

export function exportReadyValue(exportId: string, expiresAtMs: number): string {
  return JSON.stringify(exportReadySchema.parse({ id: exportId, exp: expiresAtMs }));
}

/** The stored record, or null for none or anything unreadable. */
export function parseExportReady(value: string | null | undefined): ExportReady | null {
  if (!value) return null;
  try {
    const parsed = exportReadySchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** The archive's key in the private bucket: the export's id, never a person's. */
export const exportObjectKey = (exportId: string): string => {
  if (!/^[1-9][0-9]{0,18}$/.test(exportId)) throw new TypeError('not an export id');
  return `exports/${exportId}.zip`;
};

// ─── An export an admin asked for ──────────────────────────────────────────

/**
 * The same job with `admin` set: the archive under its own prefix
 * ({@link adminExportObjectKey}), removed {@link ADMIN_EXPORT_KEEP_SECONDS}
 * after it was stored, the request in `exp:a:<uid>:<contents>` (set by the
 * API) and the job's record in `exp:a:r:<uid>:<contents>`, so it neither
 * counts against nor replaces the person's own export, and nothing is
 * announced to the person. What goes in beyond the account follows the
 * asking admin's permissions ({@link AdminExportContents}); exports of one
 * person with different contents have keys of their own and never stand in
 * for each other.
 */
export const ADMIN_EXPORT_KEEP_SECONDS = 24 * 3_600;
/**
 * The download link handed to the panel: valid this long, signed again (and
 * audited) on each read. The panel opens a link as soon as it has it.
 */
export const ADMIN_EXPORT_LINK_SECONDS = 60;
/** How long both keys are kept: the longest a request reads `pending`, then the archive's day. */
export const ADMIN_EXPORT_RECORD_SECONDS = EXPORT_PENDING_MAX_SECONDS + ADMIN_EXPORT_KEEP_SECONDS;

/**
 * Exports one admin may ask for in a day: the fixed-window counter
 * `si:rl:<name>:<adminId>` ({@link adminExportLimitKey}), counted by the API
 * and given back when the export is not queued, or when the worker gives it
 * up.
 */
export const ADMIN_EXPORT_LIMIT = { name: 'admin_user_export', perDay: 20, windowMs: 86_400_000 } as const;

export function adminExportLimitKey(keys: KeyBuilder, adminId: number): string {
  return keys.signInIpLimit(ADMIN_EXPORT_LIMIT.name, String(adminId));
}

/**
 * What an admin's export holds beyond the account itself, as the asking
 * admin's permissions decide it: the person's messages (`users.chats`),
 * their support requests with the team's answers (`support.read`) and the
 * reports they filed (`reports.read`).
 */
export interface AdminExportContents {
  messages: boolean;
  support: boolean;
  reports: boolean;
}

/** Every set of contents an admin's export can have. */
export const ADMIN_EXPORT_CONTENTS: readonly AdminExportContents[] = [true, false].flatMap((reports) =>
  [true, false].flatMap((messages) => [true, false].map((support) => ({ messages, support, reports }))),
);

/**
 * The key part naming a set of contents: `m1s0` holds the messages, not the
 * support requests, and the reports; `m1s0r0` the same without the reports
 * (the names of the contents without the reports kept as they were before
 * the reports were asked about).
 */
export const adminExportContentsKey = (contents: AdminExportContents): string =>
  `m${contents.messages ? 1 : 0}s${contents.support ? 1 : 0}${contents.reports ? '' : 'r0'}`;

/** Every admin export key of a person: the request and the record of each set of contents. */
export function adminExportKeysOf(keys: KeyBuilder, userId: string): string[] {
  return ADMIN_EXPORT_CONTENTS.flatMap((contents) => {
    const part = adminExportContentsKey(contents);
    return [keys.adminExportRequest(userId, part), keys.adminExportRecord(userId, part)];
  });
}

export const adminExportObjectKey = (exportId: string): string => {
  if (!/^[1-9][0-9]{0,18}$/.test(exportId)) throw new TypeError('not an export id');
  return `admin-exports/${exportId}.zip`;
};

/** At most this many earlier exports are named in a request (`p`): about one an hour over the record's life. */
export const ADMIN_EXPORT_EARLIER_MAX = 48;

/**
 * `exp:a:<uid>:<contents>`, written by the API ({@link ADMIN_EXPORT_RECORD_SECONDS}):
 * the export asked for (its id gives the time), the admin who asked (`by`,
 * their id, and their display name then once the audit row gave it), whether
 * the person's messages (`m`), support requests (`s`) and reports (`r`;
 * absent in a request made before it was asked about: none) go in, and the
 * earlier exports of the same contents whose archives may still be kept
 * (`p`, newest first), so removing a person's exports finds every archive.
 */
export const adminExportRequestSchema = z.strictObject({
  id,
  by: z.strictObject({ id: z.number().int().positive(), name: z.string().min(1).max(160).optional() }),
  m: z.boolean(),
  s: z.boolean(),
  r: z.boolean().optional(),
  p: z.array(id).max(ADMIN_EXPORT_EARLIER_MAX).optional(),
});
export type AdminExportRequest = z.infer<typeof adminExportRequestSchema>;

export function adminExportRequestValue(request: AdminExportRequest): string {
  return JSON.stringify(adminExportRequestSchema.parse(request));
}

/** The API's request record, or null for none or anything unreadable. */
export function parseAdminExportRequest(value: string | null | undefined): AdminExportRequest | null {
  if (!value) return null;
  try {
    const parsed = adminExportRequestSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * The earlier exports a request that replaces `replaced` names (`p`): that
 * one and those it named, while their archives may still be kept (asked
 * within {@link ADMIN_EXPORT_RECORD_SECONDS}), at most
 * {@link ADMIN_EXPORT_EARLIER_MAX}, newest first.
 */
export function adminExportEarlier(replaced: AdminExportRequest | null, nowMs: number): string[] {
  if (!replaced) return [];
  const since = nowMs - ADMIN_EXPORT_RECORD_SECONDS * 1_000;
  return [replaced.id, ...(replaced.p ?? [])].filter((exportId) => idTime(exportId).getTime() > since).slice(0, ADMIN_EXPORT_EARLIER_MAX);
}

/**
 * `exp:a:r:<uid>:<contents>`, written by the job: the archive stored (`exp`, when it is
 * removed) or the export given up (`failed`: its last attempt failed, or the
 * account was gone). Only a record naming the requested export counts.
 */
export const adminExportRecordSchema = z.union([z.strictObject({ id, exp: epochMs }), z.strictObject({ id, failed: z.literal(true) })]);
export type AdminExportRecord = z.infer<typeof adminExportRecordSchema>;

export function adminExportStoredValue(exportId: string, removeAtMs: number): string {
  return JSON.stringify(adminExportRecordSchema.parse({ id: exportId, exp: removeAtMs }));
}

export function adminExportFailedValue(exportId: string): string {
  return JSON.stringify(adminExportRecordSchema.parse({ id: exportId, failed: true }));
}

/** The job's record, or null for none or anything unreadable. */
export function parseAdminExportRecord(value: string | null | undefined): AdminExportRecord | null {
  if (!value) return null;
  try {
    const parsed = adminExportRecordSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const recordScript = luaScript(new URL('./adminExportRecord.lua', import.meta.url), 'admin-export-record', 2);

/**
 * Writes the record of an admin's export (`exp:a:r:<uid>:<contents>`, kept
 * {@link ADMIN_EXPORT_RECORD_SECONDS}) only while the request of its contents
 * names that export, in one step: `recorded`; `later` (the request names
 * another export, whose record is left alone); `gone` (no request: the
 * person's exports were removed, so nothing of this one may be kept).
 */
export async function recordAdminExport(
  redis: Redis,
  keys: KeyBuilder,
  userId: string,
  contents: AdminExportContents,
  exportId: string,
  record: string,
): Promise<'recorded' | 'later' | 'gone'> {
  const part = adminExportContentsKey(contents);
  const reply = Number(await runScript(redis, recordScript, [keys.adminExportRequest(userId, part), keys.adminExportRecord(userId, part)], [exportId, record, ADMIN_EXPORT_RECORD_SECONDS]));
  return reply === 1 ? 'recorded' : reply === 0 ? 'later' : 'gone';
}

/**
 * Every export the values of a person's admin export keys name (as
 * {@link adminExportKeysOf} lists them): the requests, the earlier ones they
 * list, and the records. Unreadable values name nothing.
 */
export function adminExportIdsIn(values: readonly (string | null | undefined)[]): string[] {
  const ids = new Set<string>();
  for (const value of values) {
    const request = parseAdminExportRequest(value);
    if (request) for (const exportId of [request.id, ...(request.p ?? [])]) ids.add(exportId);
    const record = parseAdminExportRecord(value);
    if (record) ids.add(record.id);
  }
  return [...ids];
}
