import { z } from 'zod';
import { OPENER_MAX, openerLine } from '../opener.js';
import { textStateSchema } from './common.js';
import { isStorableText } from './social.js';

/**
 * The opening question (see the shared `opener` module):
 *
 *   GET, PUT, DELETE /v1/me/opener       the account's own, in any state
 *   GET /v1/profiles/{publicUid}/opener  somebody else's, once approved
 */

/** The account's question: `checking` waits for a person of the team, `rejected` was taken off (`rejectReason`: why, in the reader's language). */
export const openerSchema = z.object({
  text: z.string(),
  status: textStateSchema,
  rejectReason: z.string().optional(),
});
export type Opener = z.infer<typeof openerSchema>;

/** `GET` and `PUT /v1/me/opener`; no `opener`: the account has none. */
export const ownOpenerSchema = z.object({ opener: openerSchema.optional() });
export type OwnOpener = z.infer<typeof ownOpenerSchema>;

/** `PUT /v1/me/opener`: one line in words (white space runs become one space), at most {@link OPENER_MAX} characters after that. */
export const openerRequestSchema = z.object({
  text: z
    .string()
    .max(OPENER_MAX * 8)
    .overwrite(openerLine)
    .refine((text) => /\p{L}/u.test(text), { message: 'a question has at least one letter' })
    .refine((text) => isStorableText(text, OPENER_MAX), { message: `at most ${OPENER_MAX} characters, no control characters` }),
});
export type OpenerRequest = z.infer<typeof openerRequestSchema>;

/** `GET /v1/profiles/{publicUid}/opener`; no `opener`: the person has none to show. */
export const profileOpenerSchema = z.object({ opener: z.object({ text: z.string() }).optional() });
export type ProfileOpener = z.infer<typeof profileOpenerSchema>;
