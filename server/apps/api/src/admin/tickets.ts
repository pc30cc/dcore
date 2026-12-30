import type { AdminSupportReplyRow, AdminTicketHistoryRow, AdminTicketMessageRow, AdminTicketRow, OwnMessageRow, OwnTicketRow } from '@app/db';
import {
  adminTicketChangedFields,
  appStores,
  isLocale,
  locales,
  store as storeCodes,
  supportCategory,
  supportClosedReason,
  supportMessageKind,
  supportTicketStatus,
  wireTime,
  type AdminSupportReply,
  type AdminTicketChangedField,
  type AdminTicketHistoryEntry,
  type AdminTicketMessage,
  type AdminTicketSummary,
  type AppStore,
  type Locale,
  type SupportMessage,
  type SupportTicket,
} from '@app/shared';
import type { FastifyInstance } from 'fastify';
import { HttpProblem } from '../lib/problem.js';
import { adminRefOf, userRefOf } from './refs.js';

/**
 * Support requests on the wire: the person's view (`/v1/support/*`: the
 * team is `staff`, never a name; no note ever) and the panel's (people by
 * public id, admins as refs, codes as names, times as RFC 3339).
 */

export function noSuchTicket(): HttpProblem {
  return new HttpProblem('not_found', { detail: 'No such request.' });
}

// ─── The person's view ────────────────────────────────────────────────────

export function ownTicketOf(row: OwnTicketRow, options: { seen?: boolean } = {}): SupportTicket {
  return {
    id: row.id,
    category: supportCategory.nameOrUndefined(row.category) ?? 'other',
    ...(row.subject !== null ? { subject: row.subject } : {}),
    status: supportTicketStatus.name(row.status),
    createdAt: wireTime(row.createdAtMs),
    updatedAt: wireTime(row.updatedAtMs),
    ...(row.closedAtMs !== null ? { closedAt: wireTime(row.closedAtMs) } : {}),
    unread: row.unread && !options.seen ? 1 : 0,
  };
}

export function ownMessageOf(row: OwnMessageRow): SupportMessage {
  return { id: row.id, author: row.staff ? 'staff' : 'user', body: row.body, at: wireTime(row.atMs) };
}

/** The title of a request the team began, in the person's app language. */
export const TEAM_SUBJECT: Readonly<Record<Locale, string>> = { fa: 'پیام پشتیبانی', en: 'A message from support', tr: 'Destekten bir mesaj' };

// ─── The panel's view ─────────────────────────────────────────────────────

function storeOf(code: number | null): AppStore | null {
  const name = storeCodes.nameOrUndefined(code);
  return name !== undefined && (appStores as readonly string[]).includes(name) ? (name as AppStore) : null;
}

function localeOf(value: string | null): Locale | null {
  return value !== null && isLocale(value) ? value : null;
}

export function ticketSummaryOf(app: FastifyInstance, row: AdminTicketRow): AdminTicketSummary {
  const closedReason = supportClosedReason.nameOrUndefined(row.closedReason);
  return {
    id: row.id,
    user: userRefOf(app, row.user),
    test: row.test,
    category: supportCategory.nameOrUndefined(row.category) ?? 'other',
    subject: row.subject,
    preview: row.preview,
    lastFrom: row.lastFromStaff ? 'staff' : 'user',
    status: supportTicketStatus.name(row.status),
    assignee: adminRefOf(row.assignee),
    tags: row.tags,
    store: storeOf(row.store),
    locale: localeOf(row.locale),
    createdAt: wireTime(row.createdAtMs),
    lastMessageAt: wireTime(row.lastMessageAtMs),
    ...(row.dueAtMs !== null ? { dueAt: wireTime(row.dueAtMs) } : {}),
    ...(row.waitingSinceMs !== null ? { waitingSince: wireTime(row.waitingSinceMs) } : {}),
    ...(row.closedAtMs !== null ? { closedAt: wireTime(row.closedAtMs) } : {}),
    ...(closedReason !== undefined ? { closedReason } : {}),
    rev: row.rev,
  };
}

export function ticketMessageOf(row: AdminTicketMessageRow): AdminTicketMessage {
  return {
    id: row.id,
    kind: supportMessageKind.nameOrUndefined(row.kind) ?? 'message',
    author: row.staff ? { kind: 'staff', admin: adminRefOf(row.admin) } : { kind: 'user' },
    body: row.body,
    at: wireTime(row.atMs),
  };
}

const CHANGED: ReadonlySet<string> = new Set(adminTicketChangedFields);
const STATUSES: ReadonlySet<string> = new Set(supportTicketStatus.names);

export function ticketHistoryOf(row: AdminTicketHistoryRow): AdminTicketHistoryEntry {
  const changed = row.changed?.filter((field): field is AdminTicketChangedField => CHANGED.has(field));
  const statusMoved = row.afterStatus !== null && row.afterStatus !== row.beforeStatus && STATUSES.has(row.afterStatus);
  return {
    id: row.id,
    at: wireTime(row.atMs),
    admin: adminRefOf(row.admin),
    action: row.action,
    ...(changed && changed.length > 0 ? { changed } : {}),
    ...(statusMoved ? { status: row.afterStatus as AdminTicketHistoryEntry['status'] & string } : {}),
    ...(row.assigneeMoved ? { assignee: adminRefOf(row.assignee) } : {}),
  };
}

export function supportReplyOf(row: AdminSupportReplyRow): AdminSupportReply {
  const body: Partial<Record<Locale, string>> = {};
  for (const locale of locales) {
    const text = row.body[locale];
    if (typeof text === 'string') body[locale] = text;
  }
  return {
    id: row.id,
    title: row.title,
    category: row.category === null ? null : (supportCategory.nameOrUndefined(row.category) ?? null),
    sort: row.sort,
    body,
    updatedAt: wireTime(row.updatedAtMs),
    updatedBy: adminRefOf(row.updatedBy),
  };
}
