import { z } from 'zod';
import { idSchema, timeSchema } from './common.js';

/**
 * Hidden from people I know (`/v1/me/hidden-contacts`): the phone numbers a
 * person hides from. An answer names a number by its row's id and time only:
 * the number and the name beside it stay on the phone that added it, and
 * nothing here, a refusal included, says whether it belongs to a member.
 */

/** `POST /v1/me/hidden-contacts`: a number as the person typed it, with its country code; the server checks it (400 `phone_invalid`). */
export const hideContactRequestSchema = z.object({ phone: z.string().min(1).max(40) });
export type HideContactRequest = z.infer<typeof hideContactRequestSchema>;

export const hiddenContactSchema = z.object({ id: idSchema, createdAt: timeSchema });
export type HiddenContact = z.infer<typeof hiddenContactSchema>;

/** `GET /v1/me/hidden-contacts`: every hidden number, the newest first. */
export const hiddenContactsSchema = z.object({ items: z.array(hiddenContactSchema) });
export type HiddenContacts = z.infer<typeof hiddenContactsSchema>;

export const hiddenContactParamsSchema = z.object({ id: idSchema });
