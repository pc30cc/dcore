import { z } from 'zod';
import { groupGiftKind, groupGiftState, walletItem } from '../codes.js';
import { pageSchema } from '../pagination.js';
import { adminBulkBase, adminLabelsSchema, adminPeopleFilterSchema, adminPeopleQuery, adminRefSchema, sideEffectsSchema } from './adminUsers.js';
import { idSchema, planKeySchema, timeSchema } from './common.js';
import { GIFT_MAX, GROUP_GIFT_PEOPLE_MAX } from './limits.js';

/**
 * Gifts from the panel: to one person (`POST /v1/admin/users/{id}/gift`), to
 * 2 to 50 chosen people (`POST /v1/admin/users/bulk/gift`) and to everybody
 * a filter finds (`/v1/admin/gifts*`, the owner only).
 *
 * A gift is so many of one thing: something for the wallet, or days of a
 * plan. The days of a plan begin when what the person has now runs out, so
 * nobody loses a day of what they paid for or were given. `note` says why,
 * for the team: the person never reads it.
 */

export { GIFT_MAX, GROUP_GIFT_EVERY_DAYS, GROUP_GIFT_PEOPLE_MAX, GROUP_GIFT_WAIT_SECONDS } from './limits.js';

export const giftKinds = [...walletItem.names, 'plan_days'] as const;
export const giftKindSchema = z.enum(giftKinds);
export type GiftKind = z.infer<typeof giftKindSchema>;
export type GiftScope = keyof typeof GIFT_MAX;

export const GIFT_NOTE_MAX = 500;
const giftNote = z.string().trim().min(1).max(GIFT_NOTE_MAX).optional();
const amount = z.number().int().min(1).max(Math.max(...Object.values(GIFT_MAX.person)));

const gift = { what: giftKindSchema, amount, plan: planKeySchema.optional(), note: giftNote };
/** `plan` names the plan of `plan_days`, and stands with nothing else. */
const planWithDays = (body: { what: string; plan?: string | undefined }) => (body.what === 'plan_days') === (body.plan !== undefined);
const PLAN_WITH_DAYS = { path: ['plan'], message: 'a plan stands with plan_days, and only with it' };

/** The most of `what` one gift may hold in `scope`; undefined: not given there. */
export function giftMax(scope: GiftScope, what: GiftKind): number | undefined {
  return (GIFT_MAX[scope] as Partial<Record<GiftKind, number>>)[what];
}

/** `requestId`: made once per dialog; a repeat is 409 `duplicate_request` (the first one was done). More than {@link GIFT_MAX} allows is 422 `gift_too_big`. */
export const adminGiftSchema = z.strictObject({ requestId: z.uuid(), ...gift }).refine(planWithDays, PLAN_WITH_DAYS);
export type AdminGift = z.infer<typeof adminGiftSchema>;

/** The bulk action's gift: every one of `users` gets the same; its answer is every bulk action's. */
export const adminBulkGiftSchema = z.strictObject({ ...adminBulkBase, ...gift }).refine(planWithDays, PLAN_WITH_DAYS);
export type AdminBulkGift = z.infer<typeof adminBulkGiftSchema>;

/** What was given: the balance after it, or the days it covers. */
export const adminGiftGivenSchema = z.object({
  what: giftKindSchema,
  amount: z.number().int(),
  plan: z.string().nullable(),
  balanceAfter: z.number().int().optional(),
  startsAt: timeSchema.optional(),
  endsAt: timeSchema.optional(),
});
export type AdminGiftGiven = z.infer<typeof adminGiftGivenSchema>;
export const adminGiftResultSchema = z.object({ given: adminGiftGivenSchema, sideEffects: sideEffectsSchema });
export type AdminGiftResult = z.infer<typeof adminGiftResultSchema>;

// ─── To a group ───────────────────────────────────────────────────────────

/** Whom a group is made of: the list's own filter, but for complaints, which are no reason for a gift. Empty: everybody. */
export const adminGiftFilterSchema = adminPeopleFilterSchema.omit({ complaint: true });
export type AdminGiftFilter = z.infer<typeof adminGiftFilterSchema>;

/**
 * `GET /v1/admin/gifts/preview`: how many people a gift by this filter would
 * reach: active people, none who had a group's gift lately (`lately`: how
 * many of those are left out).
 */
export const adminGroupGiftPreviewQuerySchema = z.object({ city: adminPeopleQuery.city, gender: adminPeopleQuery.gender, new: adminPeopleQuery.new, plan: adminPeopleQuery.plan, unliked: adminPeopleQuery.unliked });
export const adminGroupGiftPreviewSchema = z.object({
  /** At most one more than a gift may reach: then `tooMany`. */
  people: z.number().int().min(0),
  tooMany: z.boolean(),
  lately: z.number().int().min(0),
});
export type AdminGroupGiftPreview = z.infer<typeof adminGroupGiftPreviewSchema>;

/**
 * `people`: the count that was shown; more of them now is 409 `gift_changed`
 * and nothing is given. `confirm`: the total the owner typed, `people` times
 * `amount`. One gift at a time (409 `gift_running`), at most
 * {@link GROUP_GIFT_PEOPLE_MAX} people (422 `gift_too_many`).
 */
export const adminGroupGiftRequestSchema = z
  .strictObject({
    requestId: z.uuid(),
    filter: adminGiftFilterSchema,
    people: z.number().int().min(1).max(GROUP_GIFT_PEOPLE_MAX),
    confirm: z.number().int(),
    what: groupGiftKind.schema,
    amount,
    plan: planKeySchema.optional(),
    note: giftNote,
  })
  .refine(planWithDays, PLAN_WITH_DAYS);
export type AdminGroupGiftRequest = z.infer<typeof adminGroupGiftRequestSchema>;

/** A gift to a group: whom it was for (the filter, with the city's names), what each gets, and how far it has come. */
export const adminGroupGiftSchema = z.object({
  id: idSchema,
  at: timeSchema,
  endedAt: timeSchema.nullable(),
  state: groupGiftState.schema,
  givenBy: adminRefSchema.nullable(),
  stoppedBy: adminRefSchema.nullable(),
  filter: adminGiftFilterSchema,
  city: adminLabelsSchema.nullable(),
  what: groupGiftKind.schema,
  amount: z.number().int(),
  plan: z.string().nullable(),
  people: z.number().int(),
  given: z.number().int(),
  /** Gone, closed or given another meanwhile. */
  leftOut: z.number().int(),
  note: z.string().nullable(),
});
export type AdminGroupGift = z.infer<typeof adminGroupGiftSchema>;
export const adminGroupGiftListSchema = pageSchema(adminGroupGiftSchema);
export type AdminGroupGiftList = z.infer<typeof adminGroupGiftListSchema>;
/** The gift as it stands after it was begun or stopped. */
export const adminGroupGiftResultSchema = z.object({ gift: adminGroupGiftSchema, sideEffects: sideEffectsSchema });
export type AdminGroupGiftResult = z.infer<typeof adminGroupGiftResultSchema>;
