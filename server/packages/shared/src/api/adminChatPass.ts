import { z } from 'zod';
import { reportReason, supportCategory } from '../codes.js';
import { idSchema, timeSchema } from './common.js';
import { CHAT_PASS_NOTE_MIN } from './limits.js';

/**
 * A person's private chats are closed until an admin opens them
 * (`/v1/admin/users/{id}/chats/pass`, users.chats): from a complaint about
 * the person, from a support request of theirs, or, for the owner's role
 * alone, without one (a note is kept when given). That opens them for this admin and this
 * person only, for `CHAT_PASS_MINUTES`, and leaves the audit row
 * `user.view_chats`; without it every read of them is 403
 * `chat_pass_needed`.
 */

export { CHAT_PASS_CLOSED_DAYS, CHAT_PASS_MINUTES, CHAT_PASS_NOTE_MIN } from './limits.js';

export const adminChatPassRequestSchema = z.discriminatedUnion('why', [
  z.strictObject({ why: z.literal('report'), ref: idSchema }),
  z.strictObject({ why: z.literal('ticket'), ref: idSchema }),
  z.strictObject({ why: z.literal('reason'), note: z.string().trim().min(CHAT_PASS_NOTE_MIN).max(500).optional() }),
]);
export type AdminChatPassRequest = z.infer<typeof adminChatPassRequestSchema>;

/** Until when the caller may read the person's chats (null: closed), and what would open them. */
export const adminChatPassSchema = z.object({
  until: timeSchema.nullable(),
  /** Complaints about the person, open or closed lately, newest first (empty for a role that may not read them). */
  reports: z.array(z.object({ id: idSchema, reason: reportReason.schema, at: timeSchema, open: z.boolean() })),
  /** The person's support requests, the same way. */
  tickets: z.array(z.object({ id: idSchema, category: supportCategory.schema, at: timeSchema, open: z.boolean() })),
  /** The caller is the owner: they open without a complaint or a request. */
  mayWrite: z.boolean(),
});
export type AdminChatPass = z.infer<typeof adminChatPassSchema>;
