import { z } from 'zod';
import { statsApiSurfaceSchema } from '../../api/adminStats.js';

/**
 * The stats/live snapshot in Valkey (`stats:live`, JSON, 10 minutes), written
 * once a minute by the worker and read by `GET /v1/admin/stats/live`, which
 * parses it with `safeParse` (a value of another shape reads as none).
 */

const int = z.number().int().nonnegative();

/** The API's response time of each surface (`GET /stats/live` passes it on as it is). */
export const statsApiSnapshotSchema = z.object({ surfaces: z.array(statsApiSurfaceSchema) });
export type StatsApiSnapshot = z.infer<typeof statsApiSnapshotSchema>;

export const statsLiveSnapshotSchema = z.object({
  at: z.string(),
  /** The UTC day of the counts (`YYYY-MM-DD`). */
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** Centrifugo's connected users (all nodes); null: unknown. */
  online: int.nullable(),
  /** Test accounts in today's `la:` set (the API subtracts them from its count). */
  testActive: int,
  db: z.object({
    signups: int,
    matches: int,
    calls: int,
    callsAnswered: int,
    reports: int,
    photos: int,
    /** Profile videos waiting for a human; null in a snapshot written before it was recorded. */
    videos: int.nullable().default(null),
    /** Face checks waiting for a human; null in a snapshot written before it was recorded. */
    faces: int.nullable().default(null),
    texts: int,
    reportsOpen: int,
    reportsUrgent: int,
    /** Open reports filed more than REPORT_ANSWER_HOURS ago (capped like reportsOpen); null in a snapshot written before it was recorded. */
    reportsOverdue: int.nullable().default(null),
    /**
     * The oldest photo waiting for a human: since when (null: none waits), and the minutes after which it is an alert
     * (0: never); null in a snapshot written before it was recorded.
     */
    photoWait: z.object({ sinceMs: int.nullable(), alertMinutes: int }).nullable().default(null),
    appeals: int,
    tickets: int,
    revenue: z.array(z.object({ currency: z.string().regex(/^[A-Z]{3}$/), micros: z.string().regex(/^-?[0-9]{1,19}$/), estimated: z.boolean() })),
  }),
  streams: z.array(
    z.object({
      name: z.enum(['like', 'match', 'msg']),
      length: int,
      /** `streamWaiting`: entries still to be written; null: unknown, and in a snapshot written before it was recorded. */
      waiting: int.nullable().default(null),
      pending: int,
      dead: int,
      lagMs: int.nullable(),
    }),
  ),
  jobs: z.array(z.object({ queue: z.string(), waiting: int, active: int, delayed: int, failed: int })),
  /**
   * The API's response time; null in a snapshot written before it was
   * recorded, and in one whose figures this schema refuses (a newer or older
   * worker's shape): only these figures are lost, never the rest of the
   * snapshot.
   */
  api: statsApiSnapshotSchema.nullable().default(null).catch(null),
  /** The disk the backups lie on (the server's own); null: this worker sees no such folder, or an older worker wrote it. */
  disk: z.object({ usedBytes: int, totalBytes: int }).nullable().default(null).catch(null),
});
export type StatsLiveSnapshot = z.infer<typeof statsLiveSnapshotSchema>;

/** How long the snapshot is kept: without a new one for 10 minutes the dashboard shows none. */
export const STATS_LIVE_TTL_SECONDS = 600;

/** How long the test-account set `stats:testids` is kept (stats/live rewrites it when the set changes or a third of this is left). */
export const STATS_TEST_IDS_TTL_SECONDS = 900;
