import { z } from 'zod';
import { reportContext, reportReason } from '../codes.js';
import { cursorSchema } from '../pagination.js';
import { idSchema, peerSummarySchema, publicUidSchema, timeSchema } from './common.js';

/** Blocks and reports (`/v1/blocks`, `/v1/reports`). */

export const REPORT_DETAILS_MAX = 2_000;
export const REPORT_MESSAGES_MAX = 20;

export const blockRequestSchema = z.object({ target: publicUidSchema });
export type BlockRequest = z.infer<typeof blockRequestSchema>;

/** `DELETE /v1/blocks/:target`: any string; one that names nobody removes nothing. */
export const blockParamsSchema = z.object({ target: z.string().min(1).max(40) });

export const blocksQuerySchema = z.object({
  cursor: cursorSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export const blockedUserSchema = z.object({
  user: peerSummarySchema,
  blockedAt: timeSchema,
});
export type BlockedUser = z.infer<typeof blockedUserSchema>;

/** The people this account blocked, newest first (a block made by the other side is never listed). */
export const blockListSchema = z.object({
  items: z.array(blockedUserSchema),
  nextCursor: cursorSchema.nullable().optional(),
});
export type BlockList = z.infer<typeof blockListSchema>;

/** Contexts a person can report from. */
export const reportContextSchema = z.enum(['profile', 'chat', 'photo', 'call', 'social'] as const satisfies readonly (typeof reportContext.names)[number][]);
export type ReportContext = z.infer<typeof reportContextSchema>;

/**
 * Whether a filing's evidence is the conversation's messages, copied by the
 * `report-evidence` job once the write-behind stream is durable past it: a
 * chat report (with no conversation: the target's message requests), and a
 * social report that names its conversation.
 */
export function reportCopiesChat(context: (typeof reportContext.names)[number] | undefined, conversationId: string | null | undefined): boolean {
  if (context === 'chat') return true;
  return context === 'social' && conversationId !== null && conversationId !== undefined;
}

export const reportReasonSchema = reportReason.schema;

export const reportRequestSchema = z
  .object({
    target: publicUidSchema,
    context: reportContextSchema,
    reason: reportReasonSchema,
    details: z.string().trim().min(1).max(REPORT_DETAILS_MAX).optional(),
    conversationId: idSchema.optional(),
    messageIds: z.array(idSchema).min(1).max(REPORT_MESSAGES_MAX).optional(),
    photoId: idSchema.optional(),
    callId: idSchema.optional(),
    /** Also block the person (in the same transaction). */
    block: z.boolean().optional(),
  })
  .refine((r) => r.context !== 'photo' || r.photoId !== undefined, { message: 'a photo report names the photo', path: ['photoId'] })
  .refine((r) => r.context !== 'call' || r.callId !== undefined, { message: 'a call report names the call', path: ['callId'] })
  .refine((r) => r.messageIds === undefined || r.context === 'chat' || (r.context === 'social' && r.conversationId !== undefined), {
    message: 'messages belong to a chat report, or a social one that names its conversation',
    path: ['messageIds'],
  });
export type ReportRequest = z.infer<typeof reportRequestSchema>;

export const reportReceiptSchema = z.object({ reportId: idSchema });
export type ReportReceipt = z.infer<typeof reportReceiptSchema>;

/** How a closed report ended, as its reporter hears it: with an action (status 3) or without one (status 4). */
export const reporterOutcomeSchema = z.enum(['actioned', 'reviewed']);
export type ReporterOutcome = z.infer<typeof reporterOutcomeSchema>;

/** `GET /v1/me/reports`: the newest `limit` reports this account filed (no cursor). */
export const MY_REPORTS_MAX = 50;
export const myReportsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(MY_REPORTS_MAX).default(20),
});

/** status 1 and 2 read `open`, 3 `actioned`, 4 and 5 `reviewed`. */
export const myReportStateSchema = z.enum(['open', 'actioned', 'reviewed']);
export type MyReportState = z.infer<typeof myReportStateSchema>;

/** A report's status (reports.status) as its reporter reads it: open and in review are `open`, a duplicate close `reviewed`. */
export function myReportState(status: number): MyReportState {
  return status === 3 ? 'actioned' : status === 4 || status === 5 ? 'reviewed' : 'open';
}

/** One of the account's own reports: what it was about and where it stands, never whom it named. */
export const myReportSchema = z.object({
  /** The id `POST /v1/reports` answered. */
  id: idSchema,
  filedAt: timeSchema,
  /** Every context a stored report can carry (a list never fails on one the request body does not take). */
  context: reportContext.schema,
  reason: reportReasonSchema,
  state: myReportStateSchema,
  /** When it was closed; absent while open. */
  decidedAt: timeSchema.optional(),
});
export type MyReport = z.infer<typeof myReportSchema>;

export const myReportsSchema = z.object({ items: z.array(myReportSchema).max(MY_REPORTS_MAX) });
export type MyReports = z.infer<typeof myReportsSchema>;
