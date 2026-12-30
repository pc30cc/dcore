import { z } from 'zod';
import {
  appealStatus,
  filingAuthority,
  gender,
  legalHoldKind,
  messageKind,
  photoRejectReason,
  photoStatus,
  reportContext,
  reportReason,
  reportResolution,
  requestStatus,
  textState,
  verificationPrompt,
  verificationRejectReason,
  verificationStatus,
  type ReportReason,
} from '../codes.js';
import { FACE_CHECK_PROMPTS } from '../faceCheck.js';
import { pageQuerySchema, pageSchema } from '../pagination.js';
import { adminIdSchema } from './admin.js';
import { adminChatCallSchema } from './adminChats.js';
import { gifIdSchema } from './gif.js';
import {
  adminActionSchema,
  adminPenaltySchemas,
  adminRefSchema,
  adminReportSummarySchema,
  adminTextItemSchema,
  adminUserRefSchema,
  promptQuestionSchema,
  sideEffectsSchema,
} from './adminUsers.js';
import { dateSchema, httpUrl, idSchema, publicUidSchema, timeSchema } from './common.js';
import { emergencyNumberSchema } from './config.js';

/**
 * The admin panel's moderation routes: the photo and text queues, reports
 * (the queue, a report's page, its chat evidence, assignment, closing,
 * filing with an authority), legal holds and appeals
 * (`/v1/admin/moderation/*`, `/v1/admin/reports*`, `/v1/admin/holds*`,
 * `/v1/admin/appeals*`).
 *
 * People are public ids under neutral names (`user`, `reported`,
 * `reporter`), every other id a decimal string. Of these routes, a chat
 * message body travels only in the answer of `POST /reports/{id}/evidence`
 * (audited), and its sender only as a role (`reporter`, `reported`,
 * `other`); the user page's chats are `adminChats.ts`.
 */

// ─── The photo queue ──────────────────────────────────────────────────────

const queueLimit = (fallback: number) => z.coerce.number().int().min(1).max(50).default(fallback);

/**
 * `approvedBefore` (a UTC day or an instant): in place of the photos waiting,
 * the ones on people's cards that were approved before it, the longest
 * approved first. They stay on the cards while a reviewer looks at them.
 */
export const adminPhotoQueueQuerySchema = pageQuerySchema.extend({ limit: queueLimit(24), approvedBefore: z.union([dateSchema, timeSchema]).optional() });

/** A person as a queue shows them: the reference and what a decision on a photo weighs. */
export const adminQueuePersonSchema = adminUserRefSchema.extend({
  age: z.number().int().nullable(),
  gender: gender.schema.nullable(),
  country: z.string().nullable(),
  verified: z.boolean(),
});

/** A photo waiting for a human, oldest first (or an approved one, with `approvedBefore`), with the person's other photos. */
export const adminQueuePhotoSchema = z.object({
  id: idSchema,
  position: z.number().int().min(0).max(8),
  /** Automatic labels (`photoModFlags` names). */
  modFlags: z.array(z.string()),
  hasFace: z.boolean().nullable(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  uploadedAt: timeSchema,
  /** With `approvedBefore` only: when it was approved, or last looked at again and kept. */
  approvedAt: timeSchema.optional(),
  /** 640 px; absent without a CDN. */
  url: httpUrl.optional(),
  /** 320 px. */
  thumbUrl: httpUrl.optional(),
  user: adminQueuePersonSchema,
  others: z.array(z.object({ id: idSchema, status: photoStatus.schema, thumbUrl: httpUrl.optional() })),
});
export type AdminQueuePhoto = z.infer<typeof adminQueuePhotoSchema>;
/** `waiting`: every photo waiting for a human; left out for the photos approved before a day. */
export const adminPhotoQueueSchema = pageSchema(adminQueuePhotoSchema).extend({ waiting: z.number().int().nonnegative().optional() });

/**
 * `unreadable` is the worker's own code (a file that is not a photo) and
 * `dress` is off unless app_config `photos.rules` has it: an admin rejects
 * with another (422 `wrong_reason`). `from`: the photo's status as the admin
 * saw it; a photo decided otherwise meanwhile is a 409 (`Already decided.`).
 * Approving with `from: 'approved'` keeps a photo of the `approvedBefore`
 * list: nothing about it changes but when it was last looked at, and by whom.
 */
export const adminPhotoApproveRequestSchema = z.strictObject({ from: photoStatus.schema.optional() });
export const adminPhotoRejectRequestSchema = z.strictObject({ reason: photoRejectReason.schema, from: photoStatus.schema.optional() });

export const adminPhotoDecisionSchema = z.object({
  photo: z.object({ id: idSchema, status: photoStatus.schema, rejectReason: photoRejectReason.schema.optional() }),
  sideEffects: sideEffectsSchema,
});
export type AdminPhotoDecision = z.infer<typeof adminPhotoDecisionSchema>;

// ─── The video queue ──────────────────────────────────────────────────────

export const adminVideoQueueQuerySchema = pageQuerySchema.extend({ limit: queueLimit(12) });

/** A profile video waiting for a human, oldest first. */
export const adminQueueVideoSchema = z.object({
  id: idSchema,
  /** Automatic labels of its frames (`photoModFlags` names). */
  modFlags: z.array(z.string()),
  durationMs: z.number().int().nullable(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  uploadedAt: timeSchema,
  /** The MP4 and its poster; absent without a CDN. */
  url: httpUrl.optional(),
  posterUrl: httpUrl.optional(),
  user: adminQueuePersonSchema,
});
export type AdminQueueVideo = z.infer<typeof adminQueueVideoSchema>;
export const adminVideoQueueSchema = pageSchema(adminQueueVideoSchema).extend({
  /** Every video waiting for a human. */
  waiting: z.number().int().nonnegative(),
});

/**
 * `from`: the video's status as the admin saw it; one decided otherwise
 * meanwhile is a 409. Approving a rejected video is a 409 too (its files are
 * gone); `unreadable` and `no_face` are not an admin's reasons, nor is `dress`
 * while app_config `photos.rules` has it off (422 `wrong_reason`).
 */
export const adminVideoApproveRequestSchema = z.strictObject({ from: photoStatus.schema.optional() });
export const adminVideoRejectRequestSchema = z.strictObject({ reason: photoRejectReason.schema, from: photoStatus.schema.optional() });

export const adminVideoDecisionSchema = z.object({
  video: z.object({ id: idSchema, status: photoStatus.schema, rejectReason: photoRejectReason.schema.optional() }),
  sideEffects: sideEffectsSchema,
});
export type AdminVideoDecision = z.infer<typeof adminVideoDecisionSchema>;

// ─── The face check queue ─────────────────────────────────────────────────

export const adminFaceQueueQuerySchema = pageQuerySchema.extend({ limit: queueLimit(12) });

/**
 * A face check waiting for a human, oldest first. The clip is never linked:
 * its bytes come from `POST /v1/admin/moderation/faces/{id}/clip` (audited).
 */
export const adminQueueFaceSchema = z.object({
  id: idSchema,
  /** The movements asked, in this order. */
  prompts: z.array(verificationPrompt.schema).length(FACE_CHECK_PROMPTS),
  durationMs: z.number().int().nullable(),
  sentAt: timeSchema,
  /** When the clip is deleted though nobody looked. */
  expiresAt: timeSchema,
  /** The approved photos the clip is compared with, the main one first. */
  photos: z.array(
    z.object({
      id: idSchema,
      position: z.number().int().min(0).max(8),
      width: z.number().int().nullable(),
      height: z.number().int().nullable(),
      /** 1080 px; absent without a CDN. */
      url: httpUrl.optional(),
      /** 320 px. */
      thumbUrl: httpUrl.optional(),
    }),
  ),
  /** The person's earlier checks that were sent, newest first (at most five). */
  earlier: z.array(
    z.object({
      id: idSchema,
      status: verificationStatus.schema,
      reason: verificationRejectReason.schema.optional(),
      sentAt: timeSchema.optional(),
      decidedAt: timeSchema.optional(),
    }),
  ),
  user: adminQueuePersonSchema,
});
export type AdminQueueFace = z.infer<typeof adminQueueFaceSchema>;
export const adminFaceQueueSchema = pageSchema(adminQueueFaceSchema).extend({
  /** Everyone waiting, and since when the first of them. */
  waiting: z.number().int().nonnegative(),
  oldestAt: timeSchema.optional(),
});
export type AdminFaceQueue = z.infer<typeof adminFaceQueueSchema>;

/** `unreadable` is the worker's own code: an admin's no carries another (422 `wrong_reason`). */
export const adminFaceRejectRequestSchema = z.strictObject({ reason: verificationRejectReason.schema });

/**
 * A decision is made once: a check decided meanwhile is a 409
 * (`already_decided`), as one whose main photo changed since it was sent
 * (`photo_changed`) or that nobody looked at in time (`check_expired`).
 */
export const adminFaceDecisionSchema = z.object({
  check: z.object({ id: idSchema, status: verificationStatus.schema, reason: verificationRejectReason.schema.optional() }),
  /** Whether this yes brought the person a super like. */
  superLike: z.boolean(),
  sideEffects: sideEffectsSchema,
});
export type AdminFaceDecision = z.infer<typeof adminFaceDecisionSchema>;

// ─── The text queue ───────────────────────────────────────────────────────

export const adminTextQueueQuerySchema = pageQuerySchema.extend({ limit: queueLimit(20) });

/** Where a banned word stands in a text: `[start, end)`, counted as JavaScript counts a string. */
const caughtRanges = z.array(z.tuple([z.number().int().min(0), z.number().int().positive()])).min(1);

/** The words of the banned list in a person's waiting texts, for the reader's eye alone: nothing is decided by them. Absent where none is. */
export const adminCaughtTextsSchema = z.object({
  about: caughtRanges.optional(),
  job: caughtRanges.optional(),
  prompts: z.array(z.object({ position: z.number().int().min(0).max(2), ranges: caughtRanges })).optional(),
  opener: caughtRanges.optional(),
});
export type AdminCaughtTexts = z.infer<typeof adminCaughtTextsSchema>;

/** A person's texts in the queue: the shape the text decisions answer, with the words that were caught. */
export const adminTextQueueItemSchema = adminTextItemSchema.extend({ caught: adminCaughtTextsSchema.optional() });
export type AdminTextQueueItem = z.infer<typeof adminTextQueueItemSchema>;

/** People with texts waiting, by account. */
export const adminTextQueueSchema = pageSchema(adminTextQueueItemSchema).extend({
  /** Everyone waiting, and since when the first of them, at least: a text waits since the last change of its profile or before. */
  waiting: z.number().int().nonnegative(),
  oldestAt: timeSchema.optional(),
});
export type AdminTextQueue = z.infer<typeof adminTextQueueSchema>;

// ─── Reports ──────────────────────────────────────────────────────────────

/**
 * An open report is answered within this many hours of its filing (the
 * report's id time): the reports list shows the time left or over, the
 * live snapshot counts the open ones past it (`reportsOverdue`), and the
 * alert `reports_overdue` fires while any is.
 */
export const REPORT_ANSWER_HOURS = 24;
export const REPORT_ANSWER_MS = REPORT_ANSWER_HOURS * 3_600_000;

/**
 * A report of these may mean that somebody is in danger now: the live
 * snapshot counts them as urgent, the panel lists them first and shows whom
 * to call, and none is ever closed along with another.
 */
export const REPORT_DANGER_REASONS = ['threat', 'child_safety'] as const satisfies readonly ReportReason[];
export const isDangerReport = (reason: ReportReason): boolean => (REPORT_DANGER_REASONS as readonly ReportReason[]).includes(reason);

export const adminReportViews = ['queue', 'mine', 'unassigned', 'resolved'] as const;
export const adminReportViewSchema = z.enum(adminReportViews);
export type AdminReportView = z.infer<typeof adminReportViewSchema>;
export const adminReportListQuerySchema = pageQuerySchema.extend({ view: adminReportViewSchema.default('queue') });
/** A page of reports; an open view also says how many it has, and since when the first of them waits. */
export const adminReportListSchema = pageSchema(adminReportSummarySchema).extend({ waiting: z.number().int().nonnegative().optional(), oldestAt: timeSchema.optional() });
export type AdminReportList = z.infer<typeof adminReportListSchema>;

/** An outside authority's record of a report. */
export const adminFilingSchema = z.object({
  authority: filingAuthority.schema,
  externalRef: z.string().nullable(),
  filedAt: timeSchema,
  filedBy: adminRefSchema.nullable(),
});
export type AdminFiling = z.infer<typeof adminFilingSchema>;

/** A legal hold: what it keeps (an account, a conversation), why and until it is released. `createdBy` null: an automatic rule. */
export const adminHoldSchema = z.object({
  id: idSchema,
  kind: legalHoldKind.schema,
  user: adminUserRefSchema.nullable(),
  conversationId: idSchema.nullable(),
  reportId: idSchema.nullable(),
  createdAt: timeSchema,
  createdBy: adminRefSchema.nullable(),
  authorityRef: z.string().nullable(),
  evidenceCopiedAt: timeSchema.nullable(),
  releasedAt: timeSchema.nullable(),
  releasedBy: adminRefSchema.nullable(),
  releasedReason: z.string().nullable(),
  filing: adminFilingSchema.nullable(),
});
export type AdminHold = z.infer<typeof adminHoldSchema>;

/** The reported profile as it was when a filing was made (its photos by id). */
export const adminProfileSnapshotSchema = z.object({
  name: z.string().nullable(),
  about: z.string().nullable(),
  job: z.string().nullable(),
  textState: textState.schema.nullable(),
  prompts: z.array(z.object({ promptId: z.number().int(), question: promptQuestionSchema, answer: z.string().nullable(), status: textState.schema.nullable() })),
  /** The opening question; absent from a filing without one (or made before it was kept). */
  opener: z.object({ text: z.string(), status: textState.schema.nullable() }).optional(),
  /** `status` and `thumbUrl` while the photo still exists. */
  photos: z.array(z.object({ id: idSchema, status: photoStatus.schema.optional(), thumbUrl: httpUrl.optional() })),
});

/** One filing of a report (a second report by the same person adds one). */
export const adminReportFilingSchema = z.object({
  id: idSchema,
  at: timeSchema,
  context: reportContext.schema,
  reason: reportReason.schema,
  details: z.string().nullable(),
  conversationId: idSchema.optional(),
  /** How many messages the filing named (their text is in the evidence). */
  messages: z.number().int().min(0),
  callId: idSchema.optional(),
  photo: z.object({ id: idSchema, status: photoStatus.schema.optional(), url: httpUrl.optional() }).optional(),
  profile: adminProfileSnapshotSchema.optional(),
});
export type AdminReportFiling = z.infer<typeof adminReportFilingSchema>;

/** One row of a report's history. */
export const adminReportHistoryEntrySchema = z.object({ id: idSchema, at: timeSchema, admin: adminRefSchema.nullable(), action: z.string() });
export type AdminReportHistoryEntry = z.infer<typeof adminReportHistoryEntrySchema>;

export const adminReportDetailSchema = adminReportSummarySchema.extend({
  /** The reporter's words (report content: reports.read). */
  details: z.string().nullable(),
  conversationId: idSchema.nullable(),
  /** When the chat evidence was complete; null while it is collected. */
  evidenceAt: timeSchema.nullable(),
  filings: z.array(adminReportFilingSchema),
  /** Active holds naming the report. */
  holds: z.array(adminHoldSchema),
  filing: adminFilingSchema.nullable(),
  /** The reported person's actions taken on this report. */
  actions: z.array(adminActionSchema),
  /** Other open reports on the same person (up to 10). */
  otherOpen: z.array(adminReportSummarySchema),
  /** The report's audit rows, newest first (up to 20): who did what when (the address and detail are the audit log's, audit.read). */
  history: z.array(adminReportHistoryEntrySchema),
  /** For a child-safety report, whom to contact (the app's settings), when set. */
  childSafetyContact: z.object({ name: z.string().nullable(), email: z.string().nullable() }).optional(),
  /** users.locale of the reported person: a message to them is written in the language of its first two letters. */
  locale: z.string().optional(),
  /**
   * What was decided about the reported person besides, newest first (up to
   * 10): the warnings, suspensions, bans and shadowbans not taken on this
   * report. Only for a caller who may read people (users.read).
   */
  record: z.array(adminActionSchema).optional(),
  /**
   * For a report of danger ({@link REPORT_DANGER_REASONS}): the numbers to
   * call where whoever filed it lives (else the reported person; the app's
   * settings, as its safety page shows them). `country` null: not known, the
   * numbers of any other country.
   */
  emergency: z.object({ country: z.string().nullable(), numbers: z.array(emergencyNumberSchema) }).optional(),
});
export type AdminReportDetail = z.infer<typeof adminReportDetailSchema>;

/** Who wrote a message or request of the evidence: never the raw sender. */
export const evidenceRoleSchema = z.enum(['reporter', 'reported', 'other']);
export type EvidenceRole = z.infer<typeof evidenceRoleSchema>;

export const adminEvidenceSchema = z.object({
  evidenceAt: timeSchema.nullable(),
  /** A detector's report (copied messages): the text as last sent, at most 300 characters; no conversation is named. */
  sample: z.string().optional(),
  chat: z.array(
    z.object({
      filingId: idSchema,
      conversationId: idSchema.nullable(),
      takenAt: timeSchema,
      messages: z.array(
        z.object({
          id: idSchema,
          from: evidenceRoleSchema,
          kind: messageKind.schema,
          /** `messageFlags` names. */
          flags: z.array(z.string()),
          /** Null for a call line (see `call`) and a photo or voice message; a GIF's id for a GIF (see `gif`). */
          body: z.string().nullable(),
          /** A call line's summary (absent when its body is not one). */
          call: adminChatCallSchema.optional(),
          /**
           * A voice message's length; its recording is played through
           * `POST /v1/admin/reports/{id}/evidence/{messageId}/recording`
           * (audited), when the report kept one.
           */
          voice: z.object({ durationMs: z.number().int().min(0) }).optional(),
          /**
           * A photo message's size; the photo is shown through
           * `POST /v1/admin/reports/{id}/evidence/{messageId}/photo`
           * (audited), when the report kept one. `viewOnce`: a view-once
           * photo; `cleared`: its file had been deleted (opened a day
           * before, or expired unopened) when the evidence was taken, so
           * the report kept none.
           */
          photo: z
            .object({ width: z.number().int().min(1), height: z.number().int().min(1), viewOnce: z.literal(true).optional(), cleared: z.literal(true).optional() })
            .optional(),
          /**
           * A GIF message: its id and the animation on the media host
           * (`GET /gif/{id}/anim`, the route the app reads; absent without a
           * media host), with its size when the message kept one. The file is
           * served while the GIF is remembered (30 days after it was last
           * listed, sent or loaded).
           */
          gif: z
            .object({ id: gifIdSchema, url: httpUrl.optional(), width: z.number().int().min(1).optional(), height: z.number().int().min(1).optional() })
            .optional(),
          at: timeSchema,
          /** Copied from the message stream (the database had not stored it yet). */
          late: z.boolean(),
          /** One of the messages a filing named. */
          named: z.boolean(),
        }),
      ),
      requests: z.array(z.object({ id: idSchema, from: evidenceRoleSchema, status: requestStatus.schema, body: z.string().nullable(), at: timeSchema })),
    }),
  ),
});
export type AdminEvidence = z.infer<typeof adminEvidenceSchema>;

/** `from`: the assignee the admin saw (a different one now is a 409); `to` null unassigns. */
export const adminReportAssignRequestSchema = z.strictObject({ to: adminIdSchema.nullable(), from: adminIdSchema.nullable() });

/**
 * Closing a report: `resolve` takes a resolution with an action
 * (`ACTION_RESOLUTIONS`), `dismiss` one without (`CLOSE_RESOLUTIONS`); a
 * resolution of the other group is a 422 (`wrong_resolution`).
 */
export const adminReportCloseRequestSchema = z.strictObject({
  resolution: reportResolution.schema,
  note: z.string().trim().max(2_000).optional(),
  /** Also close the person's other open reports (up to 50). */
  sameTarget: z.boolean().optional(),
});
export const adminReportCloseSchema = z.object({ items: z.array(adminReportSummarySchema) });

const onReport = { sameTarget: adminReportCloseRequestSchema.shape.sameTarget };
/**
 * A penalty for the person a report is about, which closes the report with
 * it: both are written, or neither, and of two admins one is told that it is
 * closed already. Each `kind` takes what the penalty itself takes
 * ({@link adminPenaltySchemas}); `signIn` (a ban) also refuses what the
 * person signs in with (their devices, phone and Google account) for as long.
 */
export const adminReportPenaltyRequestSchema = z.discriminatedUnion('kind', [
  adminPenaltySchemas.warn.omit({ reportId: true }).extend({ kind: z.literal('warn'), ...onReport }),
  adminPenaltySchemas.suspend.omit({ reportId: true }).extend({ kind: z.literal('suspend'), ...onReport }),
  adminPenaltySchemas.ban.omit({ reportId: true }).extend({ kind: z.literal('ban'), ...onReport, signIn: z.boolean().optional() }),
  adminPenaltySchemas.shadowban.omit({ reportId: true }).extend({ kind: z.literal('shadowban'), ...onReport }),
]);
export type AdminReportPenaltyRequest = z.infer<typeof adminReportPenaltyRequestSchema>;
/** The reports it closed (the one asked first), and the record. */
export const adminReportPenaltySchema = adminReportCloseSchema.extend({ action: adminActionSchema, sideEffects: sideEffectsSchema });
export type AdminReportPenalty = z.infer<typeof adminReportPenaltySchema>;

export const adminHoldAndFileRequestSchema = z.strictObject({
  authority: filingAuthority.schema,
  externalRef: z.string().trim().min(1).max(200).optional(),
});
export const adminHoldAndFileSchema = z.object({ filing: adminFilingSchema, holds: z.array(adminHoldSchema) });
export type AdminHoldAndFile = z.infer<typeof adminHoldAndFileSchema>;

// ─── Legal holds ──────────────────────────────────────────────────────────

export const adminHoldListQuerySchema = pageQuerySchema.extend({ state: z.enum(['active', 'released']).default('active') });
export const adminHoldPageSchema = pageSchema(adminHoldSchema);

export const adminHoldCreateRequestSchema = z.strictObject({
  user: publicUidSchema.optional(),
  conversationId: idSchema.optional(),
  reportId: idSchema.optional(),
  kind: legalHoldKind.schema,
  authorityRef: z.string().trim().min(1).max(200).optional(),
});
export const adminHoldReleaseRequestSchema = z.strictObject({ reason: z.string().trim().min(1).max(500) });

// ─── Blocked phones ───────────────────────────────────────────────────────

/** At most a page of them at once. */
export const ADMIN_BANS_OPENED_MAX = 50;

/** Bans removed together: what one cause closed (a person's phones, number and Google account), all of them or none. */
export const adminDeviceBansOpenSchema = z.strictObject({
  ids: z
    .array(idSchema)
    .min(1)
    .max(ADMIN_BANS_OPENED_MAX)
    .refine((list) => new Set(list).size === list.length, 'each ban once'),
  /** Kept in the audit row of each. */
  reason: z.string().trim().min(1).max(500),
});
/** The ones this press removed: one that somebody else removed meanwhile is not among them. */
export const adminDeviceBansOpenedSchema = z.object({ opened: z.array(idSchema) });
export type AdminDeviceBansOpened = z.infer<typeof adminDeviceBansOpenedSchema>;

// ─── Appeals ──────────────────────────────────────────────────────────────

/** An appeal with the record it is about, the person and their other recent records. */
export const adminAppealSchema = z.object({
  id: idSchema,
  status: appealStatus.schema,
  body: z.string(),
  filedAt: timeSchema,
  decisionText: z.string().nullable(),
  decidedAt: timeSchema.nullable(),
  decidedBy: adminRefSchema.nullable(),
  action: adminActionSchema,
  user: adminUserRefSchema,
  /** The person's ten newest other records, any kind. */
  history: z.array(adminActionSchema),
  /** The person's language (users.locale): the decision text is written for them. */
  locale: z.string(),
});
export type AdminAppeal = z.infer<typeof adminAppealSchema>;

export const adminAppealListQuerySchema = pageQuerySchema.extend({ status: z.enum(['open', 'decided']).default('open') });
export const adminAppealPageSchema = pageSchema(adminAppealSchema);

/** The decision the person reads. */
export const adminAppealDecisionRequestSchema = z.strictObject({ text: z.string().trim().min(1).max(2_000) });
/** `deviceBansRemoved`: the device, phone and Google bans an overturn removed with the action. */
export const adminAppealDecisionSchema = z.object({
  appeal: adminAppealSchema,
  deviceBansRemoved: z.number().int().min(0).optional(),
  sideEffects: sideEffectsSchema,
});
export type AdminAppealDecision = z.infer<typeof adminAppealDecisionSchema>;
