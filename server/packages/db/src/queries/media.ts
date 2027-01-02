import { many, sql } from '../query.js';
import { defineQuery } from './define.js';

/**
 * Which files of the apps' stores the database still names: what the media
 * backup takes, and what its restore brings back.
 */

/** One file by the ids in its key: `p/<a>/<b>/…` photo and version, `pv/…` video, `vp/…` user and recording, `m/…` match and file, `e/…` report and file. */
export interface MediaFileRef {
  kind: 'p' | 'pv' | 'vp' | 'm' | 'e';
  a: string;
  b: string;
}

/**
 * The positions (from 0) of the files that are named. A message's file counts
 * until the message is taken back (flag 8); a view-once photo (16) never does:
 * it is not to outlive its opening anywhere.
 */
export const mediaFilesNamed = defineQuery({ name: 'media.filesNamed', statements: 1 }, async (db, files: readonly MediaFileRef[]): Promise<Set<number>> => {
  if (files.length === 0) return new Set();
  const rows = await many<{ n: number }>(
    db,
    sql`SELECT (f.n - 1)::int AS n
          FROM unnest(${files.map((f) => f.kind)}::text[], ${files.map((f) => f.a)}::bigint[], ${files.map((f) => f.b)}::bigint[]) WITH ORDINALITY AS f(kind, a, b, n)
         WHERE CASE f.kind
                 WHEN 'p' THEN EXISTS (SELECT 1 FROM photos x WHERE x.id = f.a AND x.blob_ver = f.b)
                 WHEN 'pv' THEN EXISTS (SELECT 1 FROM profile_videos x WHERE x.id = f.b AND x.user_id = f.a)
                 WHEN 'vp' THEN EXISTS (SELECT 1 FROM profile_prompts x WHERE x.user_id = f.a AND x.audio_id = f.b)
                 WHEN 'e' THEN EXISTS (SELECT 1 FROM reports x WHERE x.id = f.a AND x.evidence <> '{}'::jsonb)
                 WHEN 'm' THEN EXISTS (SELECT 1 FROM messages y
                                        WHERE y.match_id = f.a AND y.kind IN (2, 3) AND y.ref_id = f.b
                                          -- Sent after its upload: older partitions are skipped.
                                          AND y.id > f.b AND (y.flags & 24) = 0)
               END`,
  );
  return new Set(rows.map((row) => row.n));
});
