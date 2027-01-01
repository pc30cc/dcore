import { z } from 'zod';
import { many, one, sql, type SqlFragment } from '../query.js';
import { waitingTextsSql } from './adminModeration.js';
import { adminEpochMs, adminIdText, adminRefRow, adminRefSql, msOf } from './adminShared.js';
import { adminTextRowSchema, adminUserRefRowSchema } from './adminUsers.js';
import { defineQuery } from './define.js';

/**
 * Judging a person once: the people with anything waiting for a human, those
 * shown to nobody until their photos are approved first (`waits_unseen`), then
 * the longest waiting, and everything of one of them that waits.
 *
 * Who waits is read from the queues' own partial indexes, which hold only
 * the rows that wait (photos_review_queue_idx, profile_videos_review_idx,
 * verifications_review_queue_idx, the three of the texts,
 * profile_reviews_state_idx), each up to `cap` rows. A deleted account is
 * left out, as every queue leaves it out, and so is a photo or a clip still
 * being prepared.
 *
 * The words carry no time of their own: they wait at least since the
 * profile last changed (`profiles.updated_at`), so a decision on somebody's
 * photo sends their waiting words behind those of the others.
 */

const id = adminIdText;

/** Accounts a queue shows: not deleted, not purged. */
const KEPT = sql`u.status NOT IN (7, 8)`;

export interface ReviewPeopleOptions {
  /** The last person of the page before: since when they wait, to the microsecond, their id, and whether nobody is shown them yet. */
  after?: { at: string; id: string; unseen?: boolean | undefined } | null | undefined;
  limit: number;
  /** The rows read of one queue at most. */
  cap: number;
}

/** The statement of the people waiting (exported for the plan checks of the tests). */
export function reviewPeopleStatement(options: ReviewPeopleOptions): SqlFragment {
  const cap = sql`LIMIT ${options.cap}::integer`;
  const after = options.after ? sql`WHERE (w.seen, w.since, w.user_id) > (${options.after.unseen !== true}::boolean, ${options.after.at}::timestamptz, ${options.after.id}::bigint)` : sql``;
  return sql`WITH parts AS (
               (SELECT ph.user_id, id_time(ph.id) AS at FROM photos ph WHERE ph.status = 2 ORDER BY ph.id ${cap})
               UNION ALL
               (SELECT v.user_id, v.created_at FROM profile_videos v WHERE v.status = 2 ORDER BY v.id ${cap})
               UNION ALL
               (SELECT c.user_id, c.submitted_at FROM verifications c WHERE c.status = 2 ORDER BY c.id ${cap})
               UNION ALL
               ${waitingTextsSql(options.cap)}
               UNION ALL
               (SELECT r.user_id, r.submitted_at FROM profile_reviews r JOIN users u ON u.id = r.user_id AND u.status = 2
                 WHERE r.state = 1 AND r.listed ORDER BY r.user_id ${cap})
             ), waiting AS (
               SELECT q.user_id, q.since, NOT waits_unseen(q.user_id) AS seen
                 FROM (SELECT p.user_id, min(p.at) AS since FROM parts p JOIN users u ON u.id = p.user_id AND ${KEPT} GROUP BY p.user_id) q
             ), page AS (
               SELECT w.user_id, w.since, w.seen FROM waiting w ${after} ORDER BY w.seen, w.since, w.user_id LIMIT ${options.limit}::integer
             )
             SELECT coalesce((SELECT jsonb_agg(jsonb_build_object('userId', pg.user_id::text, 'unseen', NOT pg.seen, 'sinceMs', ${msOf(sql`pg.since`)},
                                                                  'at', to_char(pg.since AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
                                               ORDER BY pg.seen, pg.since, pg.user_id) FROM page pg), '[]'::jsonb) AS people,
                    (SELECT count(w.user_id)::integer FROM waiting w) AS waiting,
                    (SELECT ${msOf(sql`min(w.since)`)} FROM waiting w) AS oldest`;
}

const personKey = z.object({ userId: id, unseen: z.boolean(), sinceMs: adminEpochMs, at: z.string() });
export type ReviewPersonKey = z.infer<typeof personKey>;

/** The people with something waiting, those nobody is shown yet first, then the longest waiting; how many in all and since when the first. One statement. */
export const reviewPeople = defineQuery(
  { name: 'reviewPeople.waiting', statements: 1 },
  async (db, options: ReviewPeopleOptions): Promise<{ people: ReviewPersonKey[]; waiting: number; oldestAtMs: number | null }> => {
    const row = await one<{ people: unknown; waiting: number; oldest: string | null }>(db, reviewPeopleStatement(options));
    return { people: z.array(personKey).parse(row.people), waiting: row.waiting, oldestAtMs: row.oldest === null ? null : Number(row.oldest) };
  },
);

const cardRow = z.object({
  user: adminUserRefRowSchema.extend({
    age: z.number().int().nullable(),
    gender: z.number().int().nullable(),
    country: z.string().nullable(),
    verified: z.boolean(),
  }),
  locale: z.string(),
  joinedAtMs: adminEpochMs,
  /** `YYYY-MM-DD`; the caller shows its year alone. */
  birthDate: z.string().nullable(),
  cityId: z.number().int().nullable(),
  /** The photos waiting and the approved ones, by position. */
  photos: z.array(
    z.object({
      id,
      position: z.number().int(),
      status: z.number().int().min(2).max(3),
      modFlags: z.number().int(),
      hasFace: z.boolean().nullable(),
      width: z.number().int().nullable(),
      height: z.number().int().nullable(),
      blobVer: z.number().int().positive(),
      uploadedAtMs: adminEpochMs,
    }),
  ),
  video: z
    .object({ id, modFlags: z.number().int(), durationMs: z.number().int().nullable(), width: z.number().int().nullable(), height: z.number().int().nullable(), uploadedAtMs: adminEpochMs })
    .nullable(),
  face: z
    .object({ id, prompts: z.array(z.number().int()), durationMs: z.number().int().nullable(), sentAtMs: adminEpochMs, expiresAtMs: adminEpochMs })
    .nullable(),
  /** Every text of the person, whatever its state; null: no profile. */
  texts: adminTextRowSchema.nullable(),
  /** When the profile last changed, and the opening question. */
  profileAtMs: adminEpochMs.nullable(),
  openerAtMs: adminEpochMs.nullable(),
  /** A new profile waiting to be let in, with the last decision about it. */
  review: z
    .object({
      submittedAtMs: adminEpochMs,
      rounds: z.number().int(),
      decision: z.object({ kind: z.number().int().min(2).max(3), reasonText: z.string(), decidedAtMs: adminEpochMs, decidedBy: adminRefRow.nullable() }).nullable(),
    })
    .nullable(),
});
export type ReviewPersonRow = z.infer<typeof cardRow>;

/**
 * Everything of these people that waits, and what it is compared with: the
 * card of the list, and the state a decision starts from. An account that
 * was deleted is not in the answer. One statement.
 */
export const reviewPeopleCards = defineQuery({ name: 'reviewPeople.cards', statements: 1 }, async (db, userIds: readonly string[]): Promise<Map<string, ReviewPersonRow>> => {
  const rows = await many<{ user_id: string; item: unknown }>(
    db,
    sql`SELECT u.id::text AS user_id, jsonb_build_object(
          'user', admin_user_ref(u) || jsonb_build_object(
                    'age', CASE WHEN u.birth_date IS NULL THEN NULL ELSE extract(year FROM age(u.birth_date))::integer END,
                    'gender', u.gender, 'country', u.country, 'verified', u.is_verified),
          'locale', u.locale,
          'joinedAtMs', ${msOf(sql`id_time(u.id)`)},
          'birthDate', to_char(u.birth_date, 'YYYY-MM-DD'),
          'cityId', (SELECT l.home_city_id FROM user_locations l WHERE l.user_id = u.id),
          'photos', coalesce((SELECT jsonb_agg(jsonb_build_object(
                                       'id', ph.id::text, 'position', ph.position, 'status', ph.status, 'modFlags', ph.mod_flags, 'hasFace', ph.has_face,
                                       'width', ph.width, 'height', ph.height, 'blobVer', ph.blob_ver, 'uploadedAtMs', ${msOf(sql`id_time(ph.id)`)}) ORDER BY ph.position)
                                FROM photos ph WHERE ph.user_id = u.id AND ph.status IN (2, 3)), '[]'::jsonb),
          'video', (SELECT jsonb_build_object('id', v.id::text, 'modFlags', v.mod_flags, 'durationMs', v.duration_ms, 'width', v.w, 'height', v.h,
                                              'uploadedAtMs', ${msOf(sql`v.created_at`)})
                      FROM profile_videos v WHERE v.user_id = u.id AND v.status = 2),
          'face', (SELECT jsonb_build_object('id', c.id::text, 'prompts', to_jsonb(c.prompts), 'durationMs', c.duration_ms,
                                             'sentAtMs', ${msOf(sql`c.submitted_at`)}, 'expiresAtMs', ${msOf(sql`c.media_purge_at`)})
                     FROM verifications c WHERE c.user_id = u.id AND c.status = 2),
          'texts', admin_text_view(u.id),
          'profileAtMs', (SELECT ${msOf(sql`p.updated_at`)} FROM profiles p WHERE p.user_id = u.id),
          'openerAtMs', (SELECT ${msOf(sql`o.updated_at`)} FROM profile_openers o WHERE o.user_id = u.id),
          'review', (SELECT jsonb_build_object(
                              'submittedAtMs', ${msOf(sql`r.submitted_at`)}, 'rounds', r.rounds,
                              'decision', CASE WHEN r.decided_at IS NULL THEN NULL ELSE jsonb_build_object(
                                            'kind', r.last_decision, 'reasonText', r.reason_text, 'decidedAtMs', ${msOf(sql`r.decided_at`)},
                                            'decidedBy', ${adminRefSql(sql`r.decided_by`)}) END)
                       FROM profile_reviews r WHERE r.user_id = u.id AND r.state = 1 AND r.listed AND u.status = 2)) AS item
          FROM users u
         WHERE u.id = ANY(${[...userIds]}::bigint[]) AND ${KEPT}`,
  );
  return new Map(rows.map((row) => [row.user_id, cardRow.parse(row.item)]));
});
