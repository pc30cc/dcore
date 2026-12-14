import { z } from 'zod';
import { cursorSchema } from '../pagination.js';
import { citySchema, distanceSchema, idSchema, photoSchema, publicUidSchema, timeSchema } from './common.js';

/**
 * Social mode (`/v1/me/social`, `/v1/social/*`). A person is only ever in an
 * H3 cell (resolution 7 or coarser), never at a position; the map shows
 * counts per cell.
 */

export const SOCIAL_PURPOSE_MAX = 3;
export const SOCIAL_LINE_MAX = 140;
export const SOCIAL_PAGE_MAX = 30;

export const socialPurposeIdSchema = z.number().int().min(1).max(15);

/** The mode as `GET /v1/config` tells it: the purposes in the request's language, and the map's tiles or none. */
export const socialConfigSchema = z.object({
  enabled: z.boolean(),
  purposes: z.array(z.object({ id: socialPurposeIdSchema, label: z.string().min(1) })),
  map: z
    .object({
      /** An https URL template with `{z}`, `{x}` and `{y}` (and optionally `{s}`). */
      tiles: z.string().regex(/^https:\/\/[^\s]+$/).refine((t) => ['{z}', '{x}', '{y}'].every((p) => t.includes(p)), 'must hold {z}, {x} and {y}'),
      attribution: z.string().min(1).max(200),
      maxZoom: z.number().int().min(10).max(19),
    })
    .nullable(),
  /** Plans (`/v1/social/plans`) are open; absent from a server without them. */
  plans: z.boolean().optional(),
});
export type SocialConfig = z.infer<typeof socialConfigSchema>;

/** `GET` and `PUT /v1/me/social`. */
export const socialProfileSchema = z.object({
  on: z.boolean(),
  purposes: z.array(socialPurposeIdSchema).max(SOCIAL_PURPOSE_MAX),
  line: z.string().min(1).max(SOCIAL_LINE_MAX).optional(),
  onMap: z.boolean(),
  /** The line was removed by the team: why, as the person reads it (until they write another). */
  lineRejectReason: z.string().optional(),
});
export type SocialProfile = z.infer<typeof socialProfileSchema>;

export const socialProfileBodySchema = z.strictObject({
  on: z.boolean(),
  purposes: z.array(socialPurposeIdSchema).max(SOCIAL_PURPOSE_MAX),
  /** Absent or empty clears it. */
  line: z.string().trim().max(SOCIAL_LINE_MAX).optional(),
  onMap: z.boolean(),
});
export type SocialProfileBody = z.infer<typeof socialProfileBodySchema>;

/** An H3 cell index as the lowercase hex string h3-js writes. */
export const h3CellSchema = z.string().regex(/^[0-9a-f]{15}$/, 'must be an H3 cell');

export const socialMapQuerySchema = z.object({
  /** west,south,east,north in degrees. */
  bbox: z.string().regex(/^-?\d{1,3}(\.\d+)?(,-?\d{1,3}(\.\d+)?){3}$/),
});

export const socialMapSchema = z.object({
  res: z.union([z.literal(3), z.literal(5), z.literal(7)]),
  cells: z.array(
    z.object({
      id: h3CellSchema,
      /** The cell's centre. */
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
      count: z.number().int().positive(),
    }),
  ),
  /** The centre of the viewer's own resolution-5 cell, to open the map there. */
  me: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).optional(),
});
export type SocialMap = z.infer<typeof socialMapSchema>;

export const socialPeopleQuerySchema = z.object({
  cell: h3CellSchema.optional(),
  purpose: z.coerce.number().int().min(1).max(15).optional(),
  cursor: cursorSchema.optional(),
  limit: z.coerce.number().int().min(1).max(SOCIAL_PAGE_MAX).default(20),
});

/** Someone in social mode: never a birth date, a cell or a position. */
export const socialCardSchema = z.object({
  id: publicUidSchema,
  name: z.string(),
  age: z.number().int().min(18).optional(),
  verified: z.boolean(),
  /** The first three approved photos. */
  photos: z.array(photoSchema).max(3),
  city: citySchema.pick({ id: true, name: true }).optional(),
  traveling: z.literal(true).optional(),
  distance: distanceSchema.optional(),
  purposes: z.array(socialPurposeIdSchema),
  line: z.string().optional(),
  wavedAtYou: z.literal(true).optional(),
});
export type SocialCard = z.infer<typeof socialCardSchema>;

/** A page of people; `building: true` while the worker prepares the list (ask again shortly). */
export const socialPeoplePageSchema = z.object({
  cards: z.array(socialCardSchema),
  nextCursor: cursorSchema.optional(),
  building: z.literal(true).optional(),
});
export type SocialPeoplePage = z.infer<typeof socialPeoplePageSchema>;

export const socialWaveBodySchema = z.strictObject({ to: publicUidSchema });
export type SocialWaveBody = z.infer<typeof socialWaveBodySchema>;

/** A wave sent; with `chat` when the other person had waved first and the conversation opened. */
export const socialWaveResultSchema = z.object({
  chat: z.object({ conversationId: idSchema }).optional(),
});
export type SocialWaveResult = z.infer<typeof socialWaveResultSchema>;

/** `GET /v1/social/waves`: the people who waved, newest first. */
export const socialWavesPageSchema = socialPeoplePageSchema.omit({ building: true });
export type SocialWavesPage = z.infer<typeof socialWavesPageSchema>;

/**
 * Plans (`/v1/social/plans`): an activity at a time in the host's area,
 * which others ask to join. A plan has no position: it is shown like a card
 * (city, rounded distance); the meeting point is said in the chat.
 */
export const SOCIAL_PLAN_TITLE_MAX = 60;
export const SOCIAL_PLAN_NOTE_MAX = 300;
export const SOCIAL_PLAN_MESSAGE_MAX = 200;
export const SOCIAL_PLAN_CAPACITY_MAX = 10;
/** How far ahead a plan may start, and how soon at the earliest. */
export const SOCIAL_PLAN_DAYS_AHEAD = 14;
export const SOCIAL_PLAN_LEAD_MINUTES = 30;

export const socialPlanStatuses = ['open', 'full', 'cancelled', 'ended'] as const;
export const socialPlanRequestStatuses = ['pending', 'accepted', 'declined', 'withdrawn'] as const;

export const socialPlanSchema = z.object({
  id: idSchema,
  host: socialCardSchema,
  purpose: socialPurposeIdSchema,
  title: z.string().min(1).max(SOCIAL_PLAN_TITLE_MAX),
  note: z.string().min(1).max(SOCIAL_PLAN_NOTE_MAX).optional(),
  startsAt: timeSchema,
  city: citySchema.pick({ id: true, name: true }).optional(),
  distance: distanceSchema.optional(),
  /** Guests, the host not counted. */
  capacity: z.number().int().min(1).max(SOCIAL_PLAN_CAPACITY_MAX),
  going: z.number().int().min(0),
  status: z.enum(socialPlanStatuses),
  /** The viewer hosts it. */
  mine: z.literal(true).optional(),
  /** The viewer's own request to join (a withdrawn one is no request). */
  myRequest: z.enum(['pending', 'accepted', 'declined']).optional(),
  /** The host's own plan: requests waiting for an answer. */
  pending: z.number().int().min(0).optional(),
});
export type SocialPlan = z.infer<typeof socialPlanSchema>;

export const socialPlansQuerySchema = z.object({
  purpose: z.coerce.number().int().min(1).max(15).optional(),
  cursor: cursorSchema.optional(),
  limit: z.coerce.number().int().min(1).max(SOCIAL_PAGE_MAX).default(20),
});

/** Open and full plans near the viewer, soonest first; `building: true` while the worker prepares the list. */
export const socialPlansPageSchema = z.object({
  plans: z.array(socialPlanSchema),
  nextCursor: cursorSchema.optional(),
  building: z.literal(true).optional(),
});
export type SocialPlansPage = z.infer<typeof socialPlansPageSchema>;

/** `GET /v1/social/plans/mine`: hosted and asked-to-join plans not ended, soonest first. */
export const socialMyPlansSchema = z.object({
  hosting: z.array(socialPlanSchema),
  joined: z.array(socialPlanSchema),
});
export type SocialMyPlans = z.infer<typeof socialMyPlansSchema>;

/** `POST /v1/social/plans`: the start between 30 minutes and 14 days ahead (checked by the server against its clock). */
export const socialPlanBodySchema = z.strictObject({
  purpose: socialPurposeIdSchema,
  title: z.string().trim().min(1).max(SOCIAL_PLAN_TITLE_MAX).regex(/^[^\r\n]*$/, 'one line'),
  note: z.string().trim().min(1).max(SOCIAL_PLAN_NOTE_MAX).optional(),
  startsAt: timeSchema,
  capacity: z.number().int().min(1).max(SOCIAL_PLAN_CAPACITY_MAX),
});
export type SocialPlanBody = z.infer<typeof socialPlanBodySchema>;

export const socialPlanAnswerSchema = z.object({ plan: socialPlanSchema });
export type SocialPlanAnswer = z.infer<typeof socialPlanAnswerSchema>;

export const socialPlanRequestBodySchema = z.strictObject({
  message: z.string().trim().min(1).max(SOCIAL_PLAN_MESSAGE_MAX).optional(),
});
export type SocialPlanRequestBody = z.infer<typeof socialPlanRequestBodySchema>;

export const socialPlanRequestResultSchema = z.object({ status: z.literal('pending') });

/** `GET /v1/social/plans/:id/requests` (the host): pending first, then the newest. */
export const socialPlanRequestsSchema = z.object({
  requests: z.array(
    z.object({
      user: socialCardSchema,
      message: z.string().min(1).max(SOCIAL_PLAN_MESSAGE_MAX).optional(),
      status: z.enum(socialPlanRequestStatuses),
      createdAt: timeSchema,
    }),
  ),
});
export type SocialPlanRequests = z.infer<typeof socialPlanRequestsSchema>;

export const socialPlanDecisionBodySchema = z.strictObject({ decision: z.enum(['accept', 'decline']) });
export type SocialPlanDecisionBody = z.infer<typeof socialPlanDecisionBodySchema>;

/** An accepted request: the host–guest conversation (made or reused). */
export const socialPlanDecisionResultSchema = socialWaveResultSchema;
