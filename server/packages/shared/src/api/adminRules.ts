import { z } from 'zod';
import { auditTarget, bannedTermMatch, bannedTermScope, bannedTermSeverity, deviceBanKind, store, type BannedTermScope } from '../codes.js';
import { localeSchema } from '../locale.js';
import { pageQuerySchema, pageSchema } from '../pagination.js';
import { adminIdSchema } from './admin.js';
import { adminRefSchema, adminUserRefSchema, sideEffectsSchema } from './adminUsers.js';
import { dateSchema, idSchema, publicUidSchema, timeSchema } from './common.js';

/**
 * The admin panel's rules and records: banned terms
 * (`/v1/admin/banned-terms*`, the starter list `/v1/admin/terms/starter`), device, phone and Google-account bans
 * (`/v1/admin/device-bans*`) and the audit log (`/v1/admin/audit*`).
 *
 * A ban never carries its hash; a phone number only travels in a request
 * body (a lookup or a ban by number), never in an answer or a URL. A person
 * is their public id; every other id is a decimal string.
 */

// ─── Banned terms ─────────────────────────────────────────────────────────

/** The languages a term may be limited to; null: every language. */
export const bannedTermLocaleSchema = localeSchema.nullable();

/** What a term does in each place it applies in (a place left out: nothing), so one word may be refused in a profile and only asked about in a message. */
export const bannedTermPlacesSchema = z
  .strictObject(Object.fromEntries(bannedTermScope.names.map((name) => [name, bannedTermSeverity.schema.optional()])) as Record<BannedTermScope, z.ZodOptional<typeof bannedTermSeverity.schema>>)
  .refine((places) => Object.values(places).some((severity) => severity !== undefined), 'at least one place');
export type BannedTermPlaces = z.infer<typeof bannedTermPlacesSchema>;

export const adminBannedTermSchema = z.object({
  id: idSchema,
  term: z.string(),
  match: bannedTermMatch.schema,
  places: bannedTermPlacesSchema,
  locale: bannedTermLocaleSchema,
  active: z.boolean(),
  createdAt: timeSchema,
  createdBy: adminRefSchema.nullable(),
});
export type AdminBannedTerm = z.infer<typeof adminBannedTermSchema>;

/** `q`: part of the term (a term is a rule, not personal data, so it may travel in the URL). */
export const adminBannedTermListQuerySchema = pageQuerySchema.extend({ q: z.string().trim().min(1).max(200).optional() });
export const adminBannedTermPageSchema = pageSchema(adminBannedTermSchema);

const termFields = {
  term: z.string().min(1).max(200).refine((value) => value.trim().length > 0, 'not blank'),
  match: bannedTermMatch.schema,
  places: bannedTermPlacesSchema,
  locale: bannedTermLocaleSchema.optional(),
  active: z.boolean().optional(),
};

/** A word the list holds already, in any place, is a 409 (`term_exists`): the one there is edited. */
export const adminBannedTermCreateSchema = z.strictObject(termFields);
export type AdminBannedTermCreate = z.infer<typeof adminBannedTermCreateSchema>;

/** Any of the fields; `places` replaces every place the word had. */
export const adminBannedTermUpdateSchema = z
  .strictObject({
    term: termFields.term.optional(),
    match: termFields.match.optional(),
    places: bannedTermPlacesSchema.optional(),
    locale: bannedTermLocaleSchema.optional(),
    active: z.boolean().optional(),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), 'nothing to change');
export type AdminBannedTermUpdate = z.infer<typeof adminBannedTermUpdateSchema>;

export const adminBannedTermResultSchema = z.object({ term: adminBannedTermSchema, sideEffects: sideEffectsSchema });

/**
 * `POST /v1/admin/terms/starter`: the starter terms added (in the list's
 * order), and how many of the list were left out because the table holds a
 * term with the same text, match and language.
 */
export const adminTermStarterResultSchema = z.object({
  terms: z.array(adminBannedTermSchema),
  skipped: z.number().int().min(0),
  sideEffects: sideEffectsSchema,
});
export type AdminTermStarterResult = z.infer<typeof adminTermStarterResultSchema>;

// ─── Device bans ──────────────────────────────────────────────────────────

/** A ban of a device key, a phone number or a Google account; `expiresAt` null: permanent. `user`: the person whose record made it. */
export const adminDeviceBanSchema = z.object({
  id: idSchema,
  kind: deviceBanKind.schema,
  store: store.schema.nullable(),
  reason: z.string(),
  createdAt: timeSchema,
  createdBy: adminRefSchema.nullable(),
  expiresAt: timeSchema.nullable(),
  active: z.boolean(),
  user: adminUserRefSchema.nullable(),
  actionId: idSchema.nullable(),
});
export type AdminDeviceBan = z.infer<typeof adminDeviceBanSchema>;

export const adminDeviceBanListQuerySchema = pageQuerySchema.extend({ kind: deviceBanKind.schema.optional() });
export const adminDeviceBanPageSchema = pageSchema(adminDeviceBanSchema);

/** The bans of one phone number (any pepper the number was hashed under). */
export const adminDeviceBanSearchSchema = z.strictObject({ phone: z.string().trim().min(1).max(40) });
export const adminDeviceBanListSchema = z.object({ items: z.array(adminDeviceBanSchema) });

const banReason = z.string().trim().min(1).max(500);

export const adminDeviceBanCreateSchema = z.discriminatedUnion('from', [
  z.strictObject({
    from: z.literal('user'),
    user: publicUidSchema,
    kinds: z
      .array(deviceBanKind.schema)
      .min(1)
      .max(3)
      .refine((list) => new Set(list).size === list.length, 'each kind once'),
    expiresAt: timeSchema.optional(),
    reason: banReason,
    /** The person's standing suspension or ban these bans go with: lifting it (or overturning its appeal) removes them. */
    forAction: idSchema.optional(),
  }),
  z.strictObject({ from: z.literal('phone'), phone: z.string().trim().min(1).max(40), expiresAt: timeSchema.optional(), reason: banReason }),
]);
export type AdminDeviceBanCreate = z.infer<typeof adminDeviceBanCreateSchema>;
/** Why a ban is removed (kept in its audit row). */
export const adminDeviceBanDeleteSchema = z.strictObject({ reason: banReason });

// ─── The audit log ────────────────────────────────────────────────────────

/** Every action the API writes to the audit log (`area.verb`). */
export const auditActions = [
  // Admin accounts, sign-in and sessions (W7a)
  'admin.bootstrap',
  'admin.force_reset',
  'admin.login',
  'admin.logout',
  'admin.logout_all',
  'admin.totp_issue',
  'admin.totp_enroll',
  'admin.session_revoke',
  'admin.password_change',
  'admin.create',
  'admin.update',
  'admin.disable',
  'admin.enable',
  'admin.totp_reset',
  'admin.password_reset',
  'admin.passkey_add',
  'admin.passkey_rename',
  'admin.passkey_remove',
  'admin.passkey_reset',
  'admin.passkey_clone',
  // Plans, store products and settings
  'plan.create',
  'plan.update',
  'plan.archive',
  'plan.unarchive',
  'plan.reorder',
  'product.create',
  'product.update',
  'product.activate',
  'product.deactivate',
  'config.update',
  // People
  'user.view_phone',
  'user.search',
  'user.test_account',
  'user.warn',
  'user.suspend',
  'user.ban',
  'user.shadowban',
  'user.lift',
  'user.revoke_sessions',
  /** One bulk action's summary (detail: the bulk id, the kind and the count of each outcome; each person has their own row). */
  'user.bulk',
  'user.delete',
  'user.rename',
  /** A birth date or gender corrected (detail: the values before and after, the reason and the support request). */
  'user.basics',
  'user.social_line_clear',
  /** A copy of a person's data asked for (detail: the export id and whether messages, support requests and reports go in). */
  'user.export',
  /** A download link of that copy handed out (detail: the export id, never the link). */
  'user.export_link',
  /** The person's private chats opened for half an hour (detail: the complaint, the support request or the written reason). The row is the pass itself. */
  'user.view_chats',
  // Moderation
  'text.approve',
  'text.reject',
  'photo.approve',
  'photo.reject',
  /** An approved photo looked at again and kept (it stayed on the person's card throughout). */
  'photo.keep',
  'video.approve',
  'video.reject',
  /** The clip of a face check watched (detail: the check's id, never where the clip is). */
  'verification.view_clip',
  'verification.approve',
  'verification.reject',
  /** The verified mark taken back from a person (detail: the record's id and the reason). */
  'verification.revoke',
  'report.view_chat',
  'report.listen_recording',
  'report.view_photo',
  'report.assign',
  'report.resolve',
  'report.dismiss',
  'report.file',
  'hold.create',
  'hold.release',
  'appeal.uphold',
  'appeal.overturn',
  // Rules and records
  'banned_term.create',
  'banned_term.update',
  'banned_term.delete',
  'device_ban.create',
  'device_ban.delete',
  'audit.export',

  // dashboard

  // content
  'field.create',
  'field.update',
  'field.reorder',
  'field.resync',
  'prompt.create',
  'prompt.update',
  'prompt.reorder',
  'app_text.set',
  'app_text.reset',
  'help.create',
  'help.update',
  'help.publish',
  'help.unpublish',
  'help.order',
  'help.delete',
  'picture.add',
  'picture.rename',
  'picture.delete',

  // revenue
  'purchase.search',
  'purchase.recheck',
  'purchase.cancel',
  'purchase.refund',
  'purchase.revoke',
  'purchase.action_failed',
  'grant.create',
  'grant.revoke',
  'wallet.gift',
  'wallet.correct',
  /** A gift to everybody a filter finds, begun (detail: the filter, what each gets, the people and the total) and stopped before its end. */
  'gift.group',
  'gift.group_stop',

  // growth
  'campaign.create',
  'campaign.update',
  'campaign.schedule',
  'campaign.cancel',
  /** A campaign a brake had stopped goes on (detail: whether it had begun already). */
  'campaign.resume',
  'campaign.test',
  'flag.create',
  'flag.update',
  'flag.delete',
  'deck.preview',
  'announcement.create',
  'announcement.update',
  'announcement.publish',
  'announcement.end',
  'announcement.delete',
  'referral.settings',
  'social.settings',
  'social.plan_remove',

  // app
  'profile.approve',
  'profile.reject',
  'profile.needs_changes',
  /** A person's Instagram and Spotify links removed by the team, with the reason. */
  'profile.links_clear',
  'storage.member_create',
  'storage.member_update',
  'storage.member_on',
  'storage.member_off',
  'storage.test',
  'storage.resync',
  'storage.remove',
  'storage.mark_reset',
  /** The system (the worker's held check) restored a held photo to the primary. */
  'storage.held_restore',
  /** A backup of the pictures, voices and videos, or their restore, asked for by hand. */
  'media.backup',
  'media.restore',

  // support
  'ticket.start',
  'ticket.reply',
  'ticket.note',
  'ticket.update',
  'support_reply.create',
  'support_reply.update',
  'support_reply.order',
  'support_reply.delete',
  'support_tag.create',
  'support_tag.update',

  // system
  'role.update',
  'system.dead_letters_delete',
  'system.jobs_retry',
  'system.jobs_remove',
  'system.task_run',
  'system.alert_mute',
  'system.alert_test',
  /** A storage pool member's database backup copies turned on or off (`{ on }`). */
  'storage.member_backups',
  /** A review number added or removed (`{ label, tail }`: never the number or the code). */
  'auth.review_account_add',
  'auth.review_account_remove',
  /** The starter fields and prompts added (`{ fields, prompts, skipped: { fields, prompts } }`: counts only). */
  'content.starter_load',
  /** The starter banned terms added (`{ added, skipped }`: counts only). */
  'safety.terms_starter_load',
  /** A fault of the app said to be solved in a build (`{ build, was }`), or open again (`{ was }`). */
  'crash.solve',
  'crash.reopen',
] as const;
export type AuditAction = (typeof auditActions)[number];
export const auditActionSchema = z.enum(auditActions);

/** A day (whole UTC day) or an instant; `from` is inclusive, `to` exclusive for an instant and inclusive for a day. */
export const auditBoundSchema = z.union([dateSchema, timeSchema]);

/** The audit search's filters: each alone or combined. `target` (a public id for a user, else a decimal id) needs `targetType`. */
export const auditFilterFields = {
  admin: adminIdSchema.optional(),
  targetType: auditTarget.schema.optional(),
  target: z.string().trim().min(1).max(20).optional(),
  action: auditActionSchema.optional(),
  from: auditBoundSchema.optional(),
  to: auditBoundSchema.optional(),
};

const targetNeedsType = <T extends { target?: string | undefined; targetType?: string | undefined }>(filters: T) => filters.target === undefined || filters.targetType !== undefined;

export const adminAuditQuerySchema = pageQuerySchema.extend(auditFilterFields).refine(targetNeedsType, { message: 'a target needs its type', path: ['target'] });
export type AdminAuditQuery = z.infer<typeof adminAuditQuerySchema>;

export const adminAuditExportSchema = z.strictObject(auditFilterFields).refine(targetNeedsType, { message: 'a target needs its type', path: ['target'] });
export type AdminAuditExport = z.infer<typeof adminAuditExportSchema>;
export type AuditFilters = Omit<AdminAuditQuery, 'cursor' | 'limit'>;

export { AUDIT_EXPORT_MAX_ROWS } from './limits.js';
/** Phone lookups one admin may make in an hour (device bans and the user search share them). */
export const ADMIN_PHONE_LOOKUPS_PER_HOUR = 30;
/** Exports one admin may make in an hour. */
export const AUDIT_EXPORTS_PER_HOUR = 10;

/** The admins the audit page can filter by (`admins.read` is a superadmin permission, so the page has its own list). */
export const adminAuditAdminsSchema = z.object({
  items: z.array(z.object({ id: adminIdSchema, displayName: z.string(), disabled: z.boolean() })),
});
export type AdminAuditAdmin = z.infer<typeof adminAuditAdminsSchema>['items'][number];
