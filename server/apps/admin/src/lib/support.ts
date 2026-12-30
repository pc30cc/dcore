import {
  ID_PATTERN,
  PUBLIC_UID_PATTERN,
  supportCategory,
  type AdminSupportAgents,
  type AdminSupportReply,
  type AdminSupportReplyList,
  type AdminSupportSettings,
  type AdminSupportTag,
  type AdminSupportTagList,
  type AdminTicketDetail,
  type AdminTicketMessage,
  type AdminTicketMessagesPage,
  type AdminTicketPage,
  type AdminTicketReplyResult,
  type AdminTicketSearchResult,
  type AdminTicketStartResult,
  type AdminTicketSummary,
  type AdminTicketUpdateResult,
  type AdminTicketView,
  type Locale,
  type SupportCategory,
  type SupportTicketStatus,
} from '@app/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { Translate } from '@/i18n/translate';
import { apiRequest } from './api';
import { brand } from './brand';
import { asciiDigits } from './format';
import { queryClient, useUserPages } from './queries';

/**
 * The support area's reads and writes (`/v1/admin/tickets*`,
 * `/v1/admin/support/*`, what a person asked) and the rules its pages
 * share: the views of the inbox and what they are narrowed to (in the
 * address: a view, a topic, a tag id; never a text), who is next, when an
 * answer is late, a ready answer in the request's language with the
 * person's name filled in. A write's answer goes into the cache as it is;
 * the request's page is read again behind it (its history moved).
 */

export const supportKeys = {
  tickets: (view: AdminTicketView, category: SupportCategory | null, tag: number | null) => ['tickets', view, category ?? '', tag ?? 0] as const,
  ticket: (id: string) => ['ticket', id] as const,
  /** Older messages of a request, from the cursor its page answered. */
  messages: (id: string, from: string) => ['ticket', id, 'messages', from] as const,
  settings: ['support', 'settings'] as const,
  replies: ['support', 'replies'] as const,
  tags: ['support', 'tags'] as const,
  agents: ['support', 'agents'] as const,
};

/** The inbox's views, in the order of its tabs (`queue` is the default and writes no `?view=`). */
export const ticketViews: readonly AdminTicketView[] = ['queue', 'waiting', 'closed', 'mine', 'unassigned'];
/** The views that say who answers: for a team of more than one. */
export const teamViews: readonly AdminTicketView[] = ['mine', 'unassigned'];
export const supportCategories: readonly SupportCategory[] = supportCategory.names;

export function isTicketView(value: string | null): value is AdminTicketView {
  return value !== null && (ticketViews as readonly string[]).includes(value);
}

export function isSupportCategory(value: string | null): value is SupportCategory {
  return value !== null && (supportCategories as readonly string[]).includes(value);
}

/** A list of the inbox: its view, and the topic and tag it is narrowed to. */
export interface TicketList {
  view: AdminTicketView;
  category: SupportCategory | null;
  tag: number | null;
}

const QUEUE: TicketList = { view: 'queue', category: null, tag: null };
/** The views somebody works through one after another; the others hold nobody who waits for the team. */
const WAITING_VIEWS: ReadonlySet<AdminTicketView> = new Set(['queue', 'mine', 'unassigned']);

/** The list an address asks for; what it cannot mean is left out. */
export function ticketListOf(params: URLSearchParams): TicketList {
  const view = params.get('view');
  const category = params.get('category');
  const list: TicketList = { view: isTicketView(view) ? view : 'queue', category: null, tag: tagParam(params.get('tag')) };
  return categoryFilters(list.view) && isSupportCategory(category) ? { ...list, category } : list;
}

/** The list as an address carries it: `queue` and "all" write nothing, the closed ones keep no topic. */
export function ticketListQuery({ view, category, tag }: TicketList): Record<string, string> {
  return {
    ...(view === 'queue' ? {} : { view }),
    ...(category !== null && categoryFilters(view) ? { category } : {}),
    ...(tag === null ? {} : { tag: String(tag) }),
  };
}

/** A tag id from the address (`?tag=`), else null. */
export function tagParam(value: string | null): number | null {
  if (value === null || !/^[1-9]\d{0,4}$/.test(value)) return null;
  const id = Number(value);
  return id <= 32_767 ? id : null;
}

/** Whether a view filters by topic (the closed one filters by tag only). */
export const categoryFilters = (view: AdminTicketView): boolean => view !== 'closed';

/** Whether a view holds only people who wait for the team, the latest first. */
export const dueView = (view: AdminTicketView): boolean => view === 'queue' || view === 'unassigned';

/** A request's id in the address: a decimal id, else nothing is asked of the API. */
export const ticketIdValid = (id: string): boolean => ID_PATTERN.test(id);

const PAGE = 20;
/** The inbox is read again this often while it is looked at, and an open talk this often. */
const LIST_AGAIN_MS = 60_000;
const TALK_AGAIN_MS = 30_000;

/** The languages a ready answer may be kept in, in the order its form shows them. */
export const replyLocales: readonly Locale[] = ['fa', 'en', 'tr'];
/** Those of them the app is made for: the form asks for no other, and leaves a text that is kept in another as it is. */
const read = replyLocales.filter((code) => brand.locales.includes(code));
export const answerLanguages: readonly Locale[] = read.length > 0 ? read : replyLocales;

// ─── Reads ──────────────────────────────────────────────────────────────────

/** A list of the inbox, 20 a page, one index range each (no counts). */
export function useTickets({ view, category, tag }: TicketList, enabled = true) {
  return useInfiniteQuery({
    queryKey: supportKeys.tickets(view, category, tag),
    enabled,
    refetchInterval: LIST_AGAIN_MS,
    initialPageParam: null as string | null,
    getNextPageParam: (last: AdminTicketPage) => last.nextCursor,
    queryFn: ({ pageParam, signal }) => {
      const query = new URLSearchParams({ view, limit: String(PAGE) });
      if (category && categoryFilters(view)) query.set('category', category);
      if (tag !== null) query.set('tag', String(tag));
      if (pageParam) query.set('cursor', pageParam);
      return apiRequest<AdminTicketPage>(`/v1/admin/tickets?${query.toString()}`, { signal });
    },
  });
}

/** Requests of the people whose name holds `q`, those who wait first (what is typed goes in the body, never in an address). */
export async function searchTickets(q: string): Promise<AdminTicketSummary[]> {
  return (await apiRequest<AdminTicketSearchResult>('/v1/admin/tickets/search', { method: 'POST', body: { q } })).items;
}

/**
 * Who is next after this talk: the first who waits in the list it was
 * opened from (`from`, that list's query), and once nobody there does, the
 * first of the whole queue. `known` once that can be said.
 */
export function useNextTicket(id: string, from: string): { next: AdminTicketSummary | null; known: boolean } {
  const list = ticketListOf(new URLSearchParams(from));
  const narrowed = WAITING_VIEWS.has(list.view) && Object.keys(ticketListQuery(list)).length > 0;
  const first = useTickets(list, narrowed);
  const waits = (pages: { items: readonly AdminTicketSummary[] }[] | undefined) => pages?.flatMap((page) => page.items).find((ticket) => ticket.status === 'open' && ticket.id !== id) ?? null;
  const near = narrowed ? waits(first.data?.pages) : null;
  const all = useTickets(QUEUE, !narrowed || (first.isSuccess && near === null));
  return { next: near ?? waits(all.data?.pages), known: near !== null || all.isSuccess };
}

/** A request's page: the newest 50 messages and notes, the person's other requests, the history. */
export function useTicket(id: string) {
  return useQuery({
    queryKey: supportKeys.ticket(id),
    enabled: ticketIdValid(id),
    refetchInterval: TALK_AGAIN_MS,
    queryFn: ({ signal }) => apiRequest<AdminTicketDetail>(`/v1/admin/tickets/${id}`, { signal }),
  });
}

/** The messages older than the page's first 50, read on demand (`enabled` once the admin asks), 50 a page. */
export function useTicketMessages(id: string, from: string | null, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: supportKeys.messages(id, from ?? ''),
    enabled: enabled && from !== null,
    initialPageParam: from,
    getNextPageParam: (last: AdminTicketMessagesPage) => last.nextCursor,
    queryFn: ({ pageParam, signal }) => apiRequest<AdminTicketMessagesPage>(`/v1/admin/tickets/${id}/messages?limit=50${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`, { signal }),
  });
}

export function useSupportSettings() {
  return useQuery({
    queryKey: supportKeys.settings,
    queryFn: ({ signal }) => apiRequest<AdminSupportSettings>('/v1/admin/support/settings', { signal }),
  });
}

/** Every ready answer (at most 200), by their order then title. */
export function useSupportReplies(enabled = true) {
  return useQuery({
    queryKey: supportKeys.replies,
    enabled,
    queryFn: ({ signal }) => apiRequest<AdminSupportReplyList>('/v1/admin/support/replies', { signal }),
  });
}

/** Every tag (at most 50), turned-off ones included, by name. */
export function useSupportTags(enabled = true) {
  return useQuery({
    queryKey: supportKeys.tags,
    enabled,
    queryFn: ({ signal }) => apiRequest<AdminSupportTagList>('/v1/admin/support/tags', { signal }),
  });
}

/** The admins a request may be given to. */
export function useSupportAgents() {
  return useQuery({
    queryKey: supportKeys.agents,
    queryFn: ({ signal }) => apiRequest<AdminSupportAgents>('/v1/admin/support/agents', { signal }),
    staleTime: 300_000,
  });
}

/** Whether more than one person answers here: only then does it matter whose a request is. */
export function useIsTeam(): boolean {
  return (useSupportAgents().data?.items.length ?? 0) > 1;
}

/** A person's requests, newest filed first (the record on their page). */
export function useUserTickets(publicId: string) {
  return useUserPages<AdminTicketSummary>(publicId, 'tickets', `/v1/admin/users/${publicId}/tickets`);
}

/** A person's newest request that is not closed: the talk to go on with, rather than a second one; null when there is none. */
export async function openTicketOf(publicId: string): Promise<AdminTicketSummary | null> {
  const page = await apiRequest<AdminTicketPage>(`/v1/admin/users/${publicId}/tickets`);
  return page.items.find((ticket) => ticket.status !== 'closed') ?? null;
}

// ─── Writes ─────────────────────────────────────────────────────────────────

/** The team writes to a person first: a request that begins with this message. The same `clientId` again answers the request it opened. */
export async function startTicket(publicId: string, body: { body: string; clientId: string }): Promise<AdminTicketStartResult> {
  const result = await apiRequest<AdminTicketStartResult>(`/v1/admin/users/${publicId}/tickets`, { method: 'POST', body });
  void queryClient.invalidateQueries({ queryKey: ['tickets'] });
  void queryClient.invalidateQueries({ queryKey: ['user', publicId, 'tickets'] });
  return result;
}

export interface TicketSend {
  body: string;
  kind: 'message' | 'note';
  close?: boolean;
  rev?: number;
  clientId: string;
}

export function sendTicketMessage(id: string, body: TicketSend): Promise<AdminTicketReplyResult> {
  return apiRequest<AdminTicketReplyResult>(`/v1/admin/tickets/${id}/messages`, { method: 'POST', body });
}

export interface TicketChange {
  rev: number;
  status?: SupportTicketStatus;
  category?: SupportCategory;
  assignee?: string | null;
  tags?: number[];
}

export function updateTicket(id: string, body: TicketChange): Promise<AdminTicketUpdateResult> {
  return apiRequest<AdminTicketUpdateResult>(`/v1/admin/tickets/${id}`, { method: 'PATCH', body });
}

/**
 * Puts a request as a write answered it into the cache (and a new message
 * at the top of its page), reads the page again behind it (its history),
 * and drops the inbox views and the person's tab it moved in.
 */
export function storeTicket(ticket: AdminTicketSummary, message?: AdminTicketMessage): void {
  queryClient.setQueryData<AdminTicketDetail>(supportKeys.ticket(ticket.id), (detail) =>
    detail ? { ...detail, ...ticket, messages: message && !detail.messages.some((m) => m.id === message.id) ? [message, ...detail.messages] : detail.messages } : detail,
  );
  void queryClient.invalidateQueries({ queryKey: supportKeys.ticket(ticket.id), exact: true });
  void queryClient.invalidateQueries({ queryKey: ['tickets'] });
  void queryClient.invalidateQueries({ queryKey: ['user', ticket.user.id, 'tickets'] });
}

export function saveSupportSettings(body: Record<string, unknown>): Promise<AdminSupportSettings> {
  return apiRequest<AdminSupportSettings>('/v1/admin/support/settings', { method: 'PUT', body });
}

export function createSupportReply(body: Record<string, unknown>): Promise<{ reply: AdminSupportReply }> {
  return apiRequest<{ reply: AdminSupportReply }>('/v1/admin/support/replies', { method: 'POST', body });
}

export function updateSupportReply(id: string, body: Record<string, unknown>): Promise<{ reply: AdminSupportReply }> {
  return apiRequest<{ reply: AdminSupportReply }>(`/v1/admin/support/replies/${id}`, { method: 'PATCH', body });
}

/** The ready answers in another order: the id of every one of them, first to last. */
export function orderSupportReplies(order: readonly string[]): Promise<AdminSupportReplyList> {
  return apiRequest<AdminSupportReplyList>('/v1/admin/support/replies/order', { method: 'PUT', body: { order } });
}

export function deleteSupportReply(id: string): Promise<void> {
  return apiRequest<void>(`/v1/admin/support/replies/${id}`, { method: 'DELETE' });
}

export function createSupportTag(name: string): Promise<{ tag: AdminSupportTag }> {
  return apiRequest<{ tag: AdminSupportTag }>('/v1/admin/support/tags', { method: 'POST', body: { name } });
}

export function updateSupportTag(id: number, body: { name?: string; active?: boolean }): Promise<{ tag: AdminSupportTag }> {
  return apiRequest<{ tag: AdminSupportTag }>(`/v1/admin/support/tags/${id}`, { method: 'PATCH', body });
}

/** Ready answers in their order (as the API lists them): by order, then title, then id. */
export function sortReplies(items: readonly AdminSupportReply[]): AdminSupportReply[] {
  return [...items].sort((a, b) => a.sort - b.sort || a.title.localeCompare(b.title) || Number(BigInt(a.id) - BigInt(b.id)));
}

/** The place of a new one: after all there are. */
export function lastPlace(items: readonly AdminSupportReply[]): number {
  return items.length === 0 ? 0 : Math.min(1_000, Math.max(...items.map((reply) => reply.sort)) + 1);
}

export function storeReply(reply: AdminSupportReply): void {
  queryClient.setQueryData<AdminSupportReplyList>(supportKeys.replies, (list) =>
    list ? { items: sortReplies([...list.items.filter((item) => item.id !== reply.id), reply]) } : list,
  );
}

export function dropReply(id: string): void {
  queryClient.setQueryData<AdminSupportReplyList>(supportKeys.replies, (list) => (list ? { items: list.items.filter((item) => item.id !== id) } : list));
}

export function storeTag(tag: AdminSupportTag): void {
  queryClient.setQueryData<AdminSupportTagList>(supportKeys.tags, (list) =>
    list ? { items: [...list.items.filter((item) => item.id !== tag.id), tag].sort((a, b) => a.name.localeCompare(b.name)) } : list,
  );
}

// ─── Rules of the pages ─────────────────────────────────────────────────────

/** What a request is called: its subject, else its topic's word. */
export function ticketTitle(ticket: Pick<AdminTicketSummary, 'subject' | 'category'>, t: Translate): string {
  return ticket.subject?.trim() || t(`supportCategory.${ticket.category}`);
}

/** A status's dot: the team owes an answer amber, the person's turn blue, closed grey. */
export const ticketStatusTone: Readonly<Record<SupportTicketStatus, 'amber' | 'blue' | 'gray'>> = {
  open: 'amber',
  answered: 'blue',
  closed: 'gray',
};

/** Less than this left before the answer is due: it is soon late. */
export const DUE_SOON_MS = 2 * 3_600_000;

/** How the promised time of an answer stands: past it red, in its last two hours amber, else green; `ms` is what is left (or how late). */
export function dueState(dueAt: string, now: number): { tone: 'red' | 'amber' | 'green'; overdue: boolean; ms: number } {
  const left = Date.parse(dueAt) - now;
  if (left <= 0) return { tone: 'red', overdue: true, ms: -left };
  return { tone: left < DUE_SOON_MS ? 'amber' : 'green', overdue: false, ms: left };
}

/** Whether somebody waits longer than the team promised, soon will, or neither. */
export function lateness(ticket: Pick<AdminTicketSummary, 'dueAt'>, now: number): 'late' | 'soon' | null {
  if (ticket.dueAt === undefined) return null;
  const { overdue, tone } = dueState(ticket.dueAt, now);
  return overdue ? 'late' : tone === 'amber' ? 'soon' : null;
}

/**
 * A span to a due time in words ("3 hr 20 min", «۳ ساعت و ۲۰ دقیقه»): days and
 * hours from a day, hours and minutes below it, at least a minute. Without
 * `minutes` (far from the deadline) the hours stand alone, rounded down.
 */
export function formatDue(ms: number, locale: Locale, options: { minutes?: boolean } = {}): string {
  const unit = (value: number, name: 'minute' | 'hour' | 'day') => new Intl.NumberFormat(locale, { style: 'unit', unit: name, unitDisplay: 'short', maximumFractionDigits: 0 }).format(value);
  const minutes = Math.max(1, Math.round(ms / 60_000));
  const join = (parts: string[]) => new Intl.ListFormat(locale, locale === 'fa' ? { type: 'conjunction' } : { type: 'unit', style: 'narrow' }).format(parts);
  if (minutes < 60) return unit(minutes, 'minute');
  if (minutes < 1_440) {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest === 0 || options.minutes === false ? unit(hours, 'hour') : join([unit(hours, 'hour'), unit(rest, 'minute')]);
  }
  const days = Math.floor(minutes / 1_440);
  const hours = Math.floor((minutes % 1_440) / 60);
  return hours === 0 ? unit(days, 'day') : join([unit(days, 'day'), unit(hours, 'hour')]);
}

/** The clock of a page with times in words: the current time, again each minute. */
export function useNow(everyMs = 60_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(timer);
  }, [everyMs]);
  return now;
}

/**
 * A ready answer's text for a request written in `locale`: that language
 * when it is written, else the first written one in the forms' order
 * (`fallback` says so); null when it has no text at all.
 */
export function replyText(reply: Pick<AdminSupportReply, 'body'>, locale: Locale | null): { text: string; language: Locale; fallback: boolean } | null {
  if (locale && reply.body[locale]) return { text: reply.body[locale], language: locale, fallback: false };
  for (const code of replyLocales) {
    const text = reply.body[code];
    if (text) return { text, language: code, fallback: locale !== null };
  }
  return null;
}

/** What stands for the person's name in a ready answer, as it is kept. Its editor shows it in the panel's language (`nameMark`). */
export const NAME_TOKEN = '{name}';
export const nameMark = (t: Translate): string => `{${t('supportReplies.token')}}`;

/** `{name}` replaced with the person's name; without a name the token goes, and the spaces it leaves are tidied. */
export function fillName(text: string, name: string | null): string {
  if (name) return text.replaceAll(NAME_TOKEN, name);
  return text
    .replaceAll(NAME_TOKEN, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([,.!?،؛؟])/g, '$1')
    .replace(/^[ \t]+|[ \t]+$/gm, '');
}

/** A request's number is longer than any telephone number. */
const REQUEST_NUMBER = /^\d{15,19}$/;
/** A telephone number as people write one: a plus, digits, and what they put between them. */
const PHONE = /^\+?[\d\s()-]{7,20}$/;

/**
 * What the inbox's search is for: a request by its number, what somebody
 * asked by the person's id, a person by their phone number (looked up among
 * the people, where each look is counted and written down), else a name.
 */
export function searchTarget(text: string): { open: string } | { phone: string } | { name: string } {
  const value = asciiDigits(text.trim());
  if (REQUEST_NUMBER.test(value) && ID_PATTERN.test(value)) return { open: `/support/${value}` };
  const lower = value.toLowerCase();
  if (PUBLIC_UID_PATTERN.test(lower)) return { open: `/users/${lower}?tab=support` };
  if (PHONE.test(value) && value.replace(/\D/g, '').length >= 7) return { phone: value };
  return { name: text.trim() };
}

/** The ready answers offered on a request of `category`: its own and the ones for every topic. */
export function repliesFor(items: readonly AdminSupportReply[], category: SupportCategory): AdminSupportReply[] {
  return items.filter((reply) => reply.category === null || reply.category === category);
}

/** Whether `query` is in the reply's title or any of its texts (any case). */
export function replyMatches(reply: Pick<AdminSupportReply, 'title' | 'body'>, query: string): boolean {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return true;
  return [reply.title, ...Object.values(reply.body)].some((text) => text?.toLocaleLowerCase().includes(q));
}

/** A new draft's id: a resend with it answers the first send's result, never a second message. */
export function newClientId(): string {
  return crypto.randomUUID();
}

/**
 * Whether a request's thread holds `body` as the admin's newest message of
 * that kind, written after the draft was first sent (not among `before`, the
 * messages the thread held then): a send whose answer was lost wrote it, so
 * that draft is sent. The same words sent earlier are not this draft.
 */
export function sentAlready(
  detail: Pick<AdminTicketDetail, 'messages'> | undefined,
  kind: 'message' | 'note',
  body: string,
  adminId: string,
  before: ReadonlySet<string>,
): boolean {
  // Newest first, as the API answers.
  const mine = detail?.messages.find((message) => message.kind === kind && message.author.kind === 'staff' && message.author.admin?.id === adminId);
  return mine !== undefined && !before.has(mine.id) && mine.body === body;
}
