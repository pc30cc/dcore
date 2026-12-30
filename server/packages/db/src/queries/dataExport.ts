import { many, maybeOne, sql } from '../query.js';
import { defineQuery } from './define.js';

/**
 * What an account's data export reads (the worker's `account/export` job): a
 * few keyset reads, never on a request path. Only the person's own data:
 * their account, profile, opening question, photos, voice prompts and profile video (the rows;
 * the files come from the media bucket), their social profile, the warnings, suspensions
 * and bans they were shown (never a shadowban) with their appeals, whom they
 * blocked, when they hid from a phone number (never the number, nor its
 * hash), the reports they filed (never whom they named, never the
 * evidence), their conversations without the other person, their own
 * messages and their purchases. No other person's id, and no other person's
 * name but the display name of someone they blocked; an ended conversation
 * reads "ended" whatever ended it (a block is never revealed there). Never a
 * location: no cell, no coordinates.
 */

export interface ExportPhotoRow {
  id: string;
  position: number;
  status: number;
  blobVer: number;
}

/** A voice prompt's recording: `vp/<owner>/<audioId>` in the media bucket; `audioMt` 1 audio/mp4, 2 audio/ogg. */
export interface ExportVoicePromptRow {
  position: number;
  audioId: string;
  audioMt: number;
}

/** The profile video: `pv/<owner>/<id>.mp4` in the media bucket while it waits or is approved (status 2 or 3). */
export interface ExportVideoRow {
  id: string;
  status: number;
}

export interface ExportAccountRow {
  status: number;
  /**
   * The document of the person's own data: account, profile, fields, prompts,
   * `opener` (the opening question, its status and when it was last changed; null without one),
   * preferences, consents, conversations, purchases, `video` (its status,
   * length and upload time; null without one), `faceChecks` (each face check:
   * its times, the movements asked, the length, how it ended; never its clip
   * or who decided), `social` (purposes as bits, line, map switch), `socialPurposes` (the catalogue's purposes, for
   * their labels), `viewOnceDays` (`chat.view_once_days`, for which view-once
   * photos are still kept), `moderation` (kinds 1-3 with the reason shown and each
   * appeal), `blocks` (`name` null for an account deleted or purged, or one that
   * has hidden the person's number: the two read alike), `hiddenContacts` (the
   * time of each number the person hides from) and `reports` (codes, the
   * person's own note, times).
   */
  data: Record<string, unknown>;
  photos: ExportPhotoRow[];
  voicePrompts: ExportVoicePromptRow[];
  video: ExportVideoRow | null;
  /** The ids of every conversation the person had (for their messages). */
  conversationIds: string[];
}

/** The account's own data in one statement; null for an account that is gone (deleted or purged). */
export const exportAccount = defineQuery({ name: 'dataExport.account', statements: 1 }, async (db, userId: string): Promise<ExportAccountRow | null> => {
  const row = await maybeOne<{ status: number; data: Record<string, unknown>; photos: ExportPhotoRow[]; voice_prompts: ExportVoicePromptRow[]; video: ExportVideoRow | null; conversation_ids: string[] }>(
    db,
    sql`SELECT u.status,
               jsonb_build_object(
                 'account', jsonb_strip_nulls(jsonb_build_object(
                   'createdAt', id_time(u.id), 'birthDate', u.birth_date, 'gender', u.gender, 'country', u.country,
                   'locale', u.locale, 'status', u.status, 'verified', u.is_verified)),
                 'profile', (SELECT jsonb_strip_nulls(jsonb_build_object(
                                'displayName', p.display_name, 'about', p.about, 'jobTitle', p.job_title, 'intention', p.intention,
                                'matching', p.mode_match, 'social', p.mode_social, 'incognito', p.incognito, 'hideAge', p.hide_age,
                                'hideDistance', p.hide_distance, 'showOnline', p.show_online, 'showBirthday', p.show_birthday, 'acceptCalls', p.accept_calls,
                                'uiTemplate', p.ui_template, 'instagram', p.instagram, 'spotify', p.spotify,
                                'updatedAt', p.updated_at))
                               FROM profiles p WHERE p.user_id = u.id),
                 'fields', (SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                                'field', d.key, 'number', v.num, 'option', v.opt, 'options', to_jsonb(v.opts),
                                'text', CASE WHEN d.type <> 6 THEN v.txt END, 'place', CASE WHEN d.type = 6 THEN v.txt END)) ORDER BY v.field_id), '[]'::jsonb)
                              FROM profile_field_values v JOIN profile_field_defs d ON d.id = v.field_id WHERE v.user_id = u.id),
                 'prompts', (SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                                'position', x.position, 'prompt', x.prompt_id, 'answer', x.answer, 'audioMs', x.audio_ms, 'status', x.status)) ORDER BY x.position), '[]'::jsonb)
                               FROM profile_prompts x WHERE x.user_id = u.id),
                 'preferences', (SELECT jsonb_build_object(
                                   'maxDistanceKm', f.max_distance_km, 'ageMin', f.age_min, 'ageMax', f.age_max, 'interestedIn', f.interested_in,
                                   'intents', f.intents, 'flags', f.flags, 'filters', f.filters, 'activeWithin', f.active_within,
                                   'updatedAt', f.updated_at)
                                   FROM preferences f WHERE f.user_id = u.id),
                 'consents', (SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                                 'kind', c.kind, 'version', c.version, 'acceptedAt', c.accepted_at, 'withdrawnAt', c.withdrawn_at, 'store', c.store))
                                 ORDER BY c.kind, c.version), '[]'::jsonb)
                                FROM user_consents c WHERE c.user_id = u.id),
                 'conversations', (SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                                      'conversationId', m.id::text, 'matchedAt', id_time(m.id),
                                      'state', CASE WHEN m.state = 1 THEN 'active' ELSE 'ended' END, 'endedAt', m.ended_at)) ORDER BY m.id), '[]'::jsonb)
                                     FROM matches m WHERE m.user_lo = u.id OR m.user_hi = u.id),
                 'purchases', (SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                                  'productId', sp.product_id, 'store', s.store, 'kind', s.kind, 'state', s.state, 'quantity', s.quantity,
                                  'purchasedAt', s.purchased_at, 'expiresAt', s.expires_at, 'autoRenew', s.auto_renew, 'orderId', s.order_id))
                                  ORDER BY s.purchased_at, s.id), '[]'::jsonb)
                                 FROM store_purchases s JOIN store_products sp ON sp.id = s.product_ref WHERE s.user_id = u.id),
                 'subscriptions', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                                      'plan', sb.plan_id, 'store', sb.store, 'status', sb.status, 'startedAt', sb.started_at,
                                      'expiresAt', sb.expires_at, 'autoRenew', sb.auto_renew) ORDER BY sb.store), '[]'::jsonb)
                                     FROM subscriptions sb WHERE sb.user_id = u.id),
                 'wallet', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                               'at', id_time(w.id), 'item', w.item, 'store', w.store, 'delta', w.delta, 'balanceAfter', w.balance_after, 'reason', w.reason)
                               ORDER BY w.id), '[]'::jsonb)
                              FROM wallet_ledger w WHERE w.user_id = u.id)
               ) || jsonb_build_object(
                 'opener', (SELECT jsonb_strip_nulls(jsonb_build_object(
                               'text', po.text, 'status', po.status, 'rejectReason', po.reject_reason, 'updatedAt', po.updated_at))
                              FROM profile_openers po WHERE po.user_id = u.id),
                 'video', (SELECT jsonb_strip_nulls(jsonb_build_object(
                              'status', pv.status, 'rejectReason', pv.reject_reason, 'durationMs', pv.duration_ms, 'uploadedAt', pv.created_at))
                             FROM profile_videos pv WHERE pv.user_id = u.id),
                 'faceChecks', (SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                                   'startedAt', id_time(fc.id), 'sentAt', fc.submitted_at, 'decidedAt', fc.decided_at, 'prompts', to_jsonb(fc.prompts),
                                   'durationMs', fc.duration_ms, 'status', fc.status, 'rejectReason', fc.reject_reason)) ORDER BY fc.id), '[]'::jsonb)
                                  FROM verifications fc WHERE fc.user_id = u.id),
                 'social', (SELECT jsonb_strip_nulls(jsonb_build_object(
                               'purposes', sp.purposes, 'line', sp.line, 'onMap', sp.on_map, 'updatedAt', sp.updated_at))
                              FROM social_profiles sp WHERE sp.user_id = u.id),
                 'socialPurposes', (SELECT c.value -> 'purposes' FROM app_config c WHERE c.key = 'social.settings'),
                 'viewOnceDays', (SELECT c.value FROM app_config c WHERE c.key = 'chat.view_once_days'),
                 'moderation', (SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                                   'kind', ma.kind, 'reason', ma.reason_text, 'startsAt', ma.starts_at, 'endsAt', ma.ends_at, 'liftedAt', ma.revoked_at,
                                   'appeals', (SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                                                  'filedAt', id_time(ap.id), 'text', ap.body, 'status', ap.status, 'decision', ap.decision_text,
                                                  'decidedAt', ap.decided_at)) ORDER BY ap.id), '[]'::jsonb)
                                                 FROM appeals ap WHERE ap.action_id = ma.id AND ap.user_id = u.id)))
                                   ORDER BY ma.id), '[]'::jsonb)
                                  FROM moderation_actions ma WHERE ma.user_id = u.id AND ma.kind IN (1, 2, 3)),
                 'blocks', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                               'name', CASE WHEN o.status NOT IN (7, 8)
                                             AND NOT EXISTS (SELECT 1 FROM hidden_contacts hc WHERE hc.viewer_id = u.id AND hc.owner_id = x.other)
                                            THEN op.display_name END, 'at', x.at) ORDER BY x.at, x.other), '[]'::jsonb)
                              FROM (SELECT b.user_hi AS other, b.lo_at AS at FROM blocks b WHERE b.user_lo = u.id AND (b.blocked_by & 1) <> 0
                                    UNION ALL
                                    SELECT b.user_lo, b.hi_at FROM blocks b WHERE b.user_hi = u.id AND (b.blocked_by & 2) <> 0) x
                              JOIN users o ON o.id = x.other
                              LEFT JOIN profiles op ON op.user_id = x.other),
                 'hiddenContacts', (SELECT coalesce(jsonb_agg(hc.created_at ORDER BY hc.id), '[]'::jsonb) FROM hidden_contacts hc WHERE hc.owner_id = u.id),
                 'reports', (SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                                'filedAt', id_time(r.id), 'context', r.context, 'reason', r.reason, 'note', r.details, 'status', r.status,
                                'decidedAt', r.resolved_at)) ORDER BY r.id), '[]'::jsonb)
                               FROM reports r WHERE r.reporter_id = u.id)
               ) AS data,
               (SELECT coalesce(jsonb_agg(jsonb_build_object('id', ph.id::text, 'position', ph.position, 'status', ph.status, 'blobVer', ph.blob_ver)
                                 ORDER BY ph.position), '[]'::jsonb)
                  FROM photos ph WHERE ph.user_id = u.id) AS photos,
               (SELECT coalesce(jsonb_agg(jsonb_build_object('position', x.position, 'audioId', x.audio_id::text, 'audioMt', x.audio_mt)
                                 ORDER BY x.position), '[]'::jsonb)
                  FROM profile_prompts x WHERE x.user_id = u.id AND x.audio_id IS NOT NULL) AS voice_prompts,
               (SELECT jsonb_build_object('id', pv.id::text, 'status', pv.status) FROM profile_videos pv WHERE pv.user_id = u.id) AS video,
               ARRAY(SELECT m.id::text FROM matches m WHERE m.user_lo = u.id OR m.user_hi = u.id ORDER BY m.id) AS conversation_ids
          FROM users u
         WHERE u.id = ${userId}::bigint AND u.status NOT IN (7, 8)`,
  );
  if (!row) return null;
  return { status: row.status, data: row.data, photos: row.photos, voicePrompts: row.voice_prompts, video: row.video, conversationIds: row.conversation_ids };
});

export interface ExportMessageRow {
  conversationId: string;
  id: string;
  kind: number;
  flags: number;
  refId: string | null;
  body: string | null;
}

/**
 * One page of the person's own messages in their conversations, in
 * (conversation, id) order after `after` (a keyset over the messages key).
 */
export const exportOwnMessages = defineQuery(
  { name: 'dataExport.ownMessages', statements: 1 },
  async (db, userId: string, conversationIds: readonly string[], after: { conversationId: string; id: string } | null, limit: number): Promise<ExportMessageRow[]> => {
    if (conversationIds.length === 0) return [];
    const rows = await many<{ match_id: string; id: string; kind: number; flags: number; ref_id: string | null; body: string | null }>(
      db,
      sql`SELECT m.match_id::text AS match_id, m.id::text AS id, m.kind, m.flags, m.ref_id::text AS ref_id, m.body
            FROM messages m
           WHERE m.match_id = ANY (${[...conversationIds]}::bigint[]) AND m.sender_id = ${userId}::bigint
             AND (m.match_id, m.id) > (${after?.conversationId ?? '0'}::bigint, ${after?.id ?? '0'}::bigint)
           ORDER BY m.match_id, m.id
           LIMIT ${limit}::integer`,
    );
    return rows.map((r) => ({ conversationId: r.match_id, id: r.id, kind: r.kind, flags: r.flags, refId: r.ref_id, body: r.body }));
  },
);
