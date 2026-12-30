import { z } from 'zod';
import { purchaseState, store, supportCategory, supportClosedReason, supportMessageKind, supportTicketStatus } from '../codes.js';
import { localeSchema } from '../locale.js';
import { cursorSchema, pageQuerySchema, pageSchema } from '../pagination.js';
import {
  SUPPORT_BODY_MAX,
  SUPPORT_REPLIES_MAX,
  SUPPORT_REPLY_TITLE_MAX,
  SUPPORT_TAG_NAME_MAX,
  SUPPORT_TICKET_TAGS_MAX,
} from '../support.js';
import { adminIdSchema } from './admin.js';
import { settingsVersionSchema } from './adminSettings.js';
import { adminMoneySchema, adminPersonSchema, adminProductGivesSchema, adminRefSchema, adminUserRefSchema, sideEffectsSchema } from './adminUsers.js';
import { appStoreNameSchema, idSchema, timeSchema } from './common.js';
import { supportLineSchema, supportTextSchema } from './support.js';

/**
 * The admin panel's support area: the inbox (`/v1/admin/tickets`), a
 * request's page with its messages and internal notes, replies, notes and
 * changes (status, category, assignee, tags), the settings
 * (`/v1/admin/support/settings`), saved replies, tags, the agents a request
 * may be given to, and the user page's Support tab
 * (`/v1/admin/users/{id}/tickets`).
 *
 * Requests are named by their decimal id, people by public id. A request
 * carries `rev`, which moves on every change of status, category, assignee
 * or tags and on every message: a change or "send and close" names the rev
 * it was made from and is refused with 409 `ticket_changed` when the request
 * moved meanwhile. A plain reply or note carries none.
 */

// ─── The inbox ────────────────────────────────────────────────────────────

/** needs reply (most urgent first), mine, unassigned, waiting for the person, closed (newest first). */
export const adminTicketViews = ['queue', 'mine', 'unassigned', 'waiting', 'closed'] as const;
export type AdminTicketView = (typeof adminTicketViews)[number];
export const adminTicketViewSchema = z.enum(adminTicketViews);

export const SUPPORT_TAG_ID_MAX = 32_767;
const tagIdSchema = z.number().int().min(1).max(SUPPORT_TAG_ID_MAX);

export const adminTicketListQuerySchema = pageQuerySchema
  .extend({
    view: adminTicketViewSchema.default('queue'),
    category: supportCategory.schema.optional(),
    tag: z.coerce.number().int().min(1).max(SUPPORT_TAG_ID_MAX).optional(),
  })
  .refine((q) => !(q.view === 'closed' && q.category !== undefined), { path: ['category'], message: 'the closed view filters by tag only' });
export type AdminTicketListQuery = z.infer<typeof adminTicketListQuerySchema>;

/** A request's revision (an integer column): a client's rev above it is a 400, never a cast error. */
export const SUPPORT_REV_MAX = 2_147_483_647;
const revSchema = z.number().int().nonnegative().max(SUPPORT_REV_MAX);

export const adminTicketSummarySchema = z.object({
  id: idSchema,
  user: adminUserRefSchema,
  /** A test account (users.flags bit 1). */
  test: z.boolean(),
  category: supportCategory.schema,
  subject: z.string().nullable(),
  /** The newest message (never a note), at most 160 characters. */
  preview: z.string(),
  /** Who wrote the newest message. */
  lastFrom: z.enum(['user', 'staff']),
  status: supportTicketStatus.schema,
  assignee: adminRefSchema.nullable(),
  tags: z.array(tagIdSchema).max(SUPPORT_TICKET_TAGS_MAX),
  /** The build it was filed from. */
  store: appStoreNameSchema.nullable(),
  /** The app language it was filed in: replies are written in it. */
  locale: localeSchema.nullable(),
  createdAt: timeSchema,
  lastMessageAt: timeSchema,
  /** When the team owes its answer (open requests only). */
  dueAt: timeSchema.optional(),
  /** Since when the person waits: their first message no answer followed (open requests only; absent from an API that predates it). */
  waitingSince: timeSchema.optional(),
  closedAt: timeSchema.optional(),
  closedReason: supportClosedReason.schema.optional(),
  rev: z.number().int().nonnegative(),
});
export type AdminTicketSummary = z.infer<typeof adminTicketSummarySchema>;
export const adminTicketPageSchema = pageSchema(adminTicketSummarySchema);
export type AdminTicketPage = z.infer<typeof adminTicketPageSchema>;

/** `POST /v1/admin/tickets/search`: requests of people by part of their name, which is why it travels in a body. */
export const adminTicketSearchSchema = z.strictObject({ q: z.string().trim().min(1).max(100) });
export const ADMIN_TICKET_SEARCH_MAX = 30;
/** Open ones first, then the newest. */
export const adminTicketSearchResultSchema = z.object({ items: z.array(adminTicketSummarySchema).max(ADMIN_TICKET_SEARCH_MAX) });
export type AdminTicketSearchResult = z.infer<typeof adminTicketSearchResultSchema>;

// ─── A request ────────────────────────────────────────────────────────────

export const adminTicketParamsSchema = z.object({ id: idSchema });

export const adminTicketAuthorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('user') }),
  /** `admin` is null for an admin no longer found. */
  z.object({ kind: z.literal('staff'), admin: adminRefSchema.nullable() }),
]);
export type AdminTicketAuthor = z.infer<typeof adminTicketAuthorSchema>;

export const adminTicketMessageSchema = z.object({
  id: idSchema,
  /** `note`: an internal note (staff only, never shown to the person). */
  kind: supportMessageKind.schema,
  author: adminTicketAuthorSchema,
  body: z.string(),
  at: timeSchema,
});
export type AdminTicketMessage = z.infer<typeof adminTicketMessageSchema>;

export const ADMIN_TICKET_MESSAGES_PAGE = 50;
export const adminTicketMessagesQuerySchema = z.object({
  cursor: cursorSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(ADMIN_TICKET_MESSAGES_PAGE),
});
/** Newest first, notes included. */
export const adminTicketMessagesPageSchema = pageSchema(adminTicketMessageSchema);
export type AdminTicketMessagesPage = z.infer<typeof adminTicketMessagesPageSchema>;

export const adminTicketChangedFields = ['status', 'category', 'assignee', 'tags'] as const;
export type AdminTicketChangedField = (typeof adminTicketChangedFields)[number];

/** A line of a request's history: one of its audit rows (who, when, what), never a message's text. */
export const adminTicketHistoryEntrySchema = z.object({
  id: idSchema,
  at: timeSchema,
  admin: adminRefSchema.nullable(),
  action: z.string(),
  /** `ticket.update`: what changed. */
  changed: z.array(z.enum(adminTicketChangedFields)).optional(),
  /** The status after the action, when it moved. */
  status: supportTicketStatus.schema.optional(),
  /** The assignee after the action, when it moved (null: nobody). */
  assignee: adminRefSchema.nullable().optional(),
});
export type AdminTicketHistoryEntry = z.infer<typeof adminTicketHistoryEntrySchema>;

export const ADMIN_TICKET_OTHERS_MAX = 5;
export const ADMIN_TICKET_HISTORY_MAX = 20;

export const adminTicketOtherSchema = adminTicketSummarySchema.pick({ id: true, category: true, subject: true, status: true, lastMessageAt: true });
export type AdminTicketOther = z.infer<typeof adminTicketOtherSchema>;

export const adminTicketDetailSchema = adminTicketSummarySchema.extend({
  firstResponseAt: timeSchema.nullable(),
  /** Newest first, at most 50 (notes included); older ones through /messages?cursor=. */
  messages: z.array(adminTicketMessageSchema),
  messagesCursor: cursorSchema.nullable(),
  /** The person's other requests, newest first. */
  others: z.array(adminTicketOtherSchema).max(ADMIN_TICKET_OTHERS_MAX),
  /** Newest first. */
  history: z.array(adminTicketHistoryEntrySchema).max(ADMIN_TICKET_HISTORY_MAX),
  /** False once the account is erased: replies are refused (notes and closing still work). */
  canReply: z.boolean(),
  /** Who writes, at a glance; absent once the account is erased, for a caller without users.read, and from an API that predates it. */
  person: adminPersonSchema.optional(),
  /** The last thing they bought (null: nothing), shown to the same callers. */
  lastPurchase: z
    .object({
      id: idSchema,
      at: timeSchema,
      store: store.schema,
      state: purchaseState.schema,
      quantity: z.number().int(),
      gives: adminProductGivesSchema,
      paid: adminMoneySchema.nullable(),
      isTest: z.boolean(),
    })
    .nullable()
    .optional(),
});
export type AdminTicketDetail = z.infer<typeof adminTicketDetailSchema>;

export const adminTicketReplySchema = z
  .strictObject({
    body: supportTextSchema(SUPPORT_BODY_MAX),
    kind: supportMessageKind.schema.default('message'),
    /** Send and close (a message only); needs `rev`. */
    close: z.boolean().default(false),
    rev: revSchema.optional(),
    clientId: z.uuid().optional(),
  })
  .refine((b) => !(b.close && b.kind === 'note'), { path: ['close'], message: 'a note does not close a request' })
  .refine((b) => !b.close || b.rev !== undefined, { path: ['rev'], message: 'closing names the rev it was made from' });
export type AdminTicketReply = z.input<typeof adminTicketReplySchema>;

export const adminTicketReplyResultSchema = z.object({
  ticket: adminTicketSummarySchema,
  message: adminTicketMessageSchema,
  sideEffects: sideEffectsSchema,
});
export type AdminTicketReplyResult = z.infer<typeof adminTicketReplyResultSchema>;

/**
 * The team writes to a person first: a request of theirs begins with the
 * team's message, and waits for them. `clientId`: sent again, the same
 * request comes back and nothing is written twice.
 */
export const adminTicketStartSchema = z.strictObject({ body: supportTextSchema(SUPPORT_BODY_MAX), clientId: z.uuid() });
export type AdminTicketStart = z.infer<typeof adminTicketStartSchema>;
export const adminTicketStartResultSchema = z.object({ ticket: adminTicketSummarySchema, sideEffects: sideEffectsSchema });
export type AdminTicketStartResult = z.infer<typeof adminTicketStartResultSchema>;

export const adminTicketUpdateSchema = z
  .strictObject({
    rev: revSchema,
    status: supportTicketStatus.schema.optional(),
    category: supportCategory.schema.optional(),
    /** An agent's admin id, or null for nobody. */
    assignee: adminIdSchema.nullable().optional(),
    tags: z
      .array(tagIdSchema)
      .max(SUPPORT_TICKET_TAGS_MAX)
      .refine((tags) => new Set(tags).size === tags.length, { message: 'each tag once' })
      .optional(),
  })
  .refine((b) => b.status !== undefined || b.category !== undefined || b.assignee !== undefined || b.tags !== undefined, { message: 'nothing to change' });
export type AdminTicketUpdate = z.infer<typeof adminTicketUpdateSchema>;

export const adminTicketUpdateResultSchema = z.object({ ticket: adminTicketSummarySchema, sideEffects: sideEffectsSchema });
export type AdminTicketUpdateResult = z.infer<typeof adminTicketUpdateResultSchema>;

// ─── Settings ─────────────────────────────────────────────────────────────

/** The panel's bounds of `support.settings` (the stored schema's own). */
export const SUPPORT_SETTINGS_BOUNDS = {
  hours: { min: 1, max: 168 },
  autoCloseDays: { min: 1, max: 60 },
  maxOpen: { min: 1, max: 10 },
} as const;

export const adminSupportSettingsSchema = z.object({
  /** The version of what is stored; a save names it (`baseVersion`). */
  version: settingsVersionSchema,
  defaultHours: z.number().int(),
  /** Categories with their own hours (the others use `defaultHours`). */
  categoryHours: z.partialRecord(supportCategory.schema, z.number().int()),
  autoCloseDays: z.number().int(),
  maxOpen: z.number().int(),
  /** retention.support_closed_days (written on the app settings page, not here). */
  retentionDays: z.number().int(),
  updatedAt: timeSchema.nullable(),
  updatedBy: adminRefSchema.nullable(),
});
export type AdminSupportSettings = z.infer<typeof adminSupportSettingsSchema>;

/** A whole number of any size (`.int()` also stops at the safe-integer range, a 400 before the route's bounds). */
const wholeNumber = z.number().refine((value) => Number.isInteger(value), 'must be a whole number');

/** Whole numbers; the route holds them to {@link SUPPORT_SETTINGS_BOUNDS} (422 `out_of_range` at the field). */
export const adminSupportSettingsUpdateSchema = z.strictObject({
  baseVersion: settingsVersionSchema,
  defaultHours: wholeNumber,
  categoryHours: z.partialRecord(supportCategory.schema, wholeNumber),
  autoCloseDays: wholeNumber,
  maxOpen: wholeNumber,
});
export type AdminSupportSettingsUpdate = z.infer<typeof adminSupportSettingsUpdateSchema>;

// ─── Saved replies ────────────────────────────────────────────────────────

const replyBodySchema = z
  .partialRecord(localeSchema, supportTextSchema(SUPPORT_BODY_MAX))
  .refine((body) => Object.keys(body).length > 0, { message: 'at least one language' });

export const adminSupportReplySchema = z.object({
  id: idSchema,
  title: z.string(),
  /** null: offered on every category. */
  category: supportCategory.schema.nullable(),
  sort: z.number().int(),
  /** The text per language; `{name}` stands for the person's display name. */
  body: z.partialRecord(localeSchema, z.string()),
  updatedAt: timeSchema,
  updatedBy: adminRefSchema.nullable(),
});
export type AdminSupportReply = z.infer<typeof adminSupportReplySchema>;
export const adminSupportReplyListSchema = z.object({ items: z.array(adminSupportReplySchema) });
export type AdminSupportReplyList = z.infer<typeof adminSupportReplyListSchema>;

export const adminSupportReplyParamsSchema = z.object({ id: idSchema });

export const adminSupportReplyCreateSchema = z.strictObject({
  title: supportLineSchema(SUPPORT_REPLY_TITLE_MAX),
  category: supportCategory.schema.nullable().default(null),
  sort: z.number().int().min(-1_000).max(1_000).default(0),
  body: replyBodySchema,
});
export type AdminSupportReplyCreate = z.input<typeof adminSupportReplyCreateSchema>;

export const adminSupportReplyUpdateSchema = z
  .strictObject({
    title: supportLineSchema(SUPPORT_REPLY_TITLE_MAX).optional(),
    category: supportCategory.schema.nullable().optional(),
    sort: z.number().int().min(-1_000).max(1_000).optional(),
    body: replyBodySchema.optional(),
  })
  .refine((b) => Object.values(b).some((value) => value !== undefined), { message: 'nothing to change' });
export type AdminSupportReplyUpdate = z.infer<typeof adminSupportReplyUpdateSchema>;

export const adminSupportReplyResultSchema = z.object({ reply: adminSupportReplySchema });

/** The saved replies in a new order: the id of every one of them, first to last. */
export const adminSupportReplyOrderSchema = z.strictObject({
  order: z
    .array(idSchema)
    .min(1)
    .max(SUPPORT_REPLIES_MAX)
    .refine((order) => new Set(order).size === order.length, { message: 'each once' }),
});
export type AdminSupportReplyOrder = z.infer<typeof adminSupportReplyOrderSchema>;

// ─── Tags ─────────────────────────────────────────────────────────────────

export const adminSupportTagSchema = z.object({ id: tagIdSchema, name: z.string(), active: z.boolean() });
export type AdminSupportTag = z.infer<typeof adminSupportTagSchema>;
export const adminSupportTagListSchema = z.object({ items: z.array(adminSupportTagSchema) });
export type AdminSupportTagList = z.infer<typeof adminSupportTagListSchema>;

export const adminSupportTagParamsSchema = z.object({ id: z.coerce.number().int().min(1).max(SUPPORT_TAG_ID_MAX) });
export const adminSupportTagCreateSchema = z.strictObject({ name: supportLineSchema(SUPPORT_TAG_NAME_MAX) });
export type AdminSupportTagCreate = z.infer<typeof adminSupportTagCreateSchema>;
export const adminSupportTagUpdateSchema = z
  .strictObject({ name: supportLineSchema(SUPPORT_TAG_NAME_MAX).optional(), active: z.boolean().optional() })
  .refine((b) => b.name !== undefined || b.active !== undefined, { message: 'nothing to change' });
export type AdminSupportTagUpdate = z.infer<typeof adminSupportTagUpdateSchema>;
export const adminSupportTagResultSchema = z.object({ tag: adminSupportTagSchema });

// ─── Agents ───────────────────────────────────────────────────────────────

/** Enabled admins whose roles let them answer requests (`support.write`). */
export const adminSupportAgentsSchema = z.object({ items: z.array(adminRefSchema) });
export type AdminSupportAgents = z.infer<typeof adminSupportAgentsSchema>;
