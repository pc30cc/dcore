import { z } from 'zod';
import { supportCategory, supportTicketStatus } from '../codes.js';
import { cursorSchema, pageSchema } from '../pagination.js';
import { SUPPORT_BODY_MAX, SUPPORT_SUBJECT_MAX } from '../support.js';
import { idSchema, timeSchema } from './common.js';
import { isStorableText } from './social.js';

/**
 * The person's support requests in the app (`/v1/support/*`, signed-in
 * sessions, suspended and banned ones included): file one, list them, read
 * one (which marks the team's answers seen), reply, close. Text only. The
 * team's messages carry `author: 'staff'` and nothing about who wrote them;
 * the team's internal notes never reach these routes.
 *
 * A filing and a message may carry `clientId` (a UUID the app makes once per
 * send): sent again, the same request or message comes back and nothing is
 * written twice.
 */

/** Text that may be stored: trimmed, not empty, no control characters (line breaks and tabs are fine), at most `max` code points. */
export function supportTextSchema(max: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(max * 2)
    .refine((text) => isStorableText(text, max), { message: `at most ${max} characters, no control characters` });
}

/** One line of text (a subject, a title, a tag name): as {@link supportTextSchema}, without line breaks or tabs. */
export function supportLineSchema(max: number) {
  return supportTextSchema(max).refine((text) => !/\p{Cc}/u.test(text), { message: 'one line, no control characters' });
}

export const supportTicketSchema = z.object({
  id: idSchema,
  category: supportCategory.schema,
  subject: z.string().optional(),
  /** open: waiting for the team; answered: waiting for the person; closed. */
  status: supportTicketStatus.schema,
  createdAt: timeSchema,
  /** The latest message. */
  updatedAt: timeSchema,
  closedAt: timeSchema.optional(),
  /** 1 while an answer from the team is unseen, else 0. */
  unread: z.number().int().min(0).max(1),
});
export type SupportTicket = z.infer<typeof supportTicketSchema>;

/**
 * Newest first. `anyUnread` on the first page (no cursor) only: whether any
 * of the person's requests, on this page or past it, has an unseen answer
 * (the dot); absent on later pages and from servers that predate it.
 */
export const supportTicketsPageSchema = pageSchema(supportTicketSchema).extend({ anyUnread: z.boolean().optional() });
export type SupportTicketsPage = z.infer<typeof supportTicketsPageSchema>;

export const supportTicketCreateSchema = z.strictObject({
  category: supportCategory.schema,
  subject: supportLineSchema(SUPPORT_SUBJECT_MAX).optional(),
  body: supportTextSchema(SUPPORT_BODY_MAX),
  clientId: z.uuid().optional(),
});
export type SupportTicketCreate = z.infer<typeof supportTicketCreateSchema>;

export const supportTicketBodySchema = z.object({ ticket: supportTicketSchema });
export type SupportTicketBody = z.infer<typeof supportTicketBodySchema>;

export const supportMessageSchema = z.object({
  id: idSchema,
  /** `staff`: the app's team (shown as "{appName} team"), never a name. */
  author: z.enum(['user', 'staff']),
  body: z.string(),
  at: timeSchema,
});
export type SupportMessage = z.infer<typeof supportMessageSchema>;

export const supportTicketParamsSchema = z.object({ id: idSchema });

export const SUPPORT_MESSAGES_PAGE_DEFAULT = 50;
export const supportMessagesQuerySchema = z.object({
  cursor: cursorSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(SUPPORT_MESSAGES_PAGE_DEFAULT),
});

/** Newest first; `ticket` on the first page (no cursor) only. */
export const supportMessagesPageSchema = pageSchema(supportMessageSchema).extend({ ticket: supportTicketSchema.optional() });
export type SupportMessagesPage = z.infer<typeof supportMessagesPageSchema>;

export const supportMessageCreateSchema = z.strictObject({
  body: supportTextSchema(SUPPORT_BODY_MAX),
  clientId: z.uuid().optional(),
});
export type SupportMessageCreate = z.infer<typeof supportMessageCreateSchema>;

export const supportMessageBodySchema = z.object({ message: supportMessageSchema, ticket: supportTicketSchema });
export type SupportMessageBody = z.infer<typeof supportMessageBodySchema>;
