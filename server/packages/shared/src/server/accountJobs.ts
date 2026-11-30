import { z } from 'zod';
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

export const accountJobIds = {
  fanout: (userId: string, deletedAtMs: number) => jobId(accountJobNames.fanout, userId, deletedAtMs),
  purge: (userId: string, deletedAtMs: number) => jobId(accountJobNames.purge, userId, deletedAtMs),
  realtimeEnd: (userId: string, atMs: number) => jobId(accountJobNames.realtimeEnd, userId, atMs),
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

export const exportDataSchema = z.object({
  userId: id,
  exportId: id,
  /** Kept by the job: the archive's key once stored, the event's id, and when the link runs out. */
  stored: z.object({ key: z.string().regex(/^exports\/[1-9][0-9]{0,18}\.zip$/), eventId: id, expiresAtMs: epochMs }).optional(),
  published: z.boolean().optional(),
});
export type ExportData = z.infer<typeof exportDataSchema>;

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
