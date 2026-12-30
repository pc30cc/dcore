import {
  ANNOUNCEMENT_LIMITS,
  ANNOUNCEMENT_PLACES_OWN,
  ID_PATTERN,
  announcementPlaces,
  announcementPlanFilters,
  announcementStatus,
  type AdminAnnouncement,
  type AdminAnnouncementSummary,
  type AnnouncementAudience,
  type AnnouncementKind,
  type AnnouncementPlace,
  type AnnouncementPlanFilter,
  type AnnouncementStatus,
  type AnnouncementTexts,
  type CampaignLinkTarget,
  type CampaignLinkWire,
  type FieldIssue,
  type Locale,
  type SideEffects,
} from '@app/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { MessageKey } from '@/i18n/messages';
import { apiRequest } from './api';
import { inDigitsOf, typedNumber } from './appConfigForm';
import { instantOf, localParts } from './campaigns';
import { formatPlain } from './format';
import { onlyStore, stores, textLanguages } from './market';
import { queryClient } from './queries';

/**
 * In-app announcements (`/v1/admin/announcements*`): the reads and writes,
 * what the editor's form holds (times in the admin's zone, version codes as
 * typed, in any digits), the body a save sends (only what changed), the
 * checks the API makes again, and where each refusal lands in the form.
 */

export type AnnouncementFilter = 'all' | AnnouncementStatus;
export const announcementFilters: readonly AnnouncementFilter[] = ['all', ...announcementStatus.names];
export const announcementKinds: readonly AnnouncementKind[] = ['banner', 'dialog'];
export const announcementKindWord: Readonly<Record<AnnouncementKind, MessageKey>> = { banner: 'announcementKind.banner', dialog: 'announcementKind.dialog' };
/** The builds that show it: both, or one store's. In a market of one store it is that one's, and nothing asks. */
export type AnnouncementStore = 'both' | 'play' | 'bazaar';
export const announcementStores: readonly AnnouncementStore[] = ['both', ...stores];
/** The pages a banner stands on, in the order of the app's own bar. */
export const bannerPlaces: readonly AnnouncementPlace[] = announcementPlaces;
export const bannerPlaceWord: Readonly<Record<AnnouncementPlace, MessageKey>> = {
  home: 'announcement.places.home',
  discover: 'announcement.places.discover',
  likes: 'announcement.places.likes',
  chats: 'announcement.places.chats',
};
export const announcementPlans: readonly AnnouncementPlanFilter[] = announcementPlanFilters;
/** The button's destination: none (it closes the announcement) or one of the app's places. */
export type AnnouncementTarget = 'none' | CampaignLinkTarget;
/** The languages of the texts, in the order the editor shows them. */
export const announcementLocales: readonly Locale[] = ['fa', 'en', 'tr'];

export const announcementKeys = {
  list: (filter: AnnouncementFilter) => ['announcements', filter] as const,
  one: (id: string) => ['announcement', id] as const,
};

export function isAnnouncementFilter(value: string | null): value is AnnouncementFilter {
  return value !== null && (announcementFilters as readonly string[]).includes(value);
}

export const announcementIdValid = (id: string): boolean => ID_PATTERN.test(id);

const PAGE = 20;
const MINUTE = 60_000;
const DAY = 86_400_000;
const DEFAULT_DAYS = 7;

// ─── Reads ──────────────────────────────────────────────────────────────────

/** Announcements of a filter, newest first, 20 a page (keyset). */
export function useAnnouncements(filter: AnnouncementFilter) {
  return useInfiniteQuery({
    queryKey: announcementKeys.list(filter),
    initialPageParam: null as string | null,
    getNextPageParam: (last: { items: AdminAnnouncementSummary[]; nextCursor: string | null }) => last.nextCursor,
    queryFn: ({ pageParam, signal }) => {
      const query = new URLSearchParams({ limit: String(PAGE) });
      if (filter !== 'all') query.set('status', filter);
      if (pageParam) query.set('cursor', pageParam);
      return apiRequest<{ items: AdminAnnouncementSummary[]; nextCursor: string | null }>(`/v1/admin/announcements?${query.toString()}`, { signal });
    },
  });
}

/** A published announcement is read again each minute, so its counts move on the page. */
export function useAnnouncement(id: string, enabled = true) {
  return useQuery({
    queryKey: announcementKeys.one(id),
    enabled: enabled && announcementIdValid(id),
    queryFn: ({ signal }) => apiRequest<{ announcement: AdminAnnouncement }>(`/v1/admin/announcements/${id}`, { signal }).then((answer) => answer.announcement),
    refetchInterval: (query) => (query.state.data?.status === 'published' ? 60_000 : false),
  });
}

// ─── Writes ─────────────────────────────────────────────────────────────────

export interface AnnouncementResult {
  announcement: AdminAnnouncement;
  sideEffects?: SideEffects;
}

export function createAnnouncement(body: Record<string, unknown>): Promise<AnnouncementResult> {
  return apiRequest<AnnouncementResult>('/v1/admin/announcements', { method: 'POST', body });
}

export function updateAnnouncement(id: string, body: Record<string, unknown>): Promise<AnnouncementResult> {
  return apiRequest<AnnouncementResult>(`/v1/admin/announcements/${id}`, { method: 'PATCH', body });
}

export function publishAnnouncement(id: string, baseRev: number): Promise<AnnouncementResult> {
  return apiRequest<AnnouncementResult>(`/v1/admin/announcements/${id}/publish`, { method: 'POST', body: { baseRev } });
}

export function endAnnouncement(id: string, baseRev: number): Promise<AnnouncementResult> {
  return apiRequest<AnnouncementResult>(`/v1/admin/announcements/${id}/end`, { method: 'POST', body: { baseRev } });
}

export function deleteAnnouncement(id: string): Promise<void> {
  return apiRequest<void>(`/v1/admin/announcements/${id}`, { method: 'DELETE' });
}

/** An announcement as a write answered it: into its page's cache, and the lists read again. */
export function storeAnnouncement(announcement: AdminAnnouncement): void {
  queryClient.setQueryData(announcementKeys.one(announcement.id), announcement);
  void queryClient.invalidateQueries({ queryKey: ['announcements'] });
}

/** A deleted draft: out of the cache, and the lists read again. */
export function forgetAnnouncement(id: string): void {
  queryClient.removeQueries({ queryKey: announcementKeys.one(id), exact: true });
  void queryClient.invalidateQueries({ queryKey: ['announcements'] });
}

// ─── Where an announcement stands ───────────────────────────────────────────

/**
 * Its state as the app sees it: a draft; published and waiting for its
 * start, showing, or past its end (still published until someone ends it);
 * ended.
 */
export type AnnouncementPhase = 'draft' | 'scheduled' | 'live' | 'over' | 'ended';

export function announcementPhase(announcement: { status: AnnouncementStatus; startsAt: string; endsAt: string }, now: number = Date.now()): AnnouncementPhase {
  if (announcement.status !== 'published') return announcement.status;
  if (Date.parse(announcement.endsAt) <= now) return 'over';
  return Date.parse(announcement.startsAt) > now ? 'scheduled' : 'live';
}

// ─── The editor's form ──────────────────────────────────────────────────────

export interface AnnouncementTextForm {
  title: string;
  body: string;
  action: string;
}

export interface AnnouncementForm {
  name: string;
  kind: AnnouncementKind;
  store: AnnouncementStore;
  texts: Record<Locale, AnnouncementTextForm>;
  to: AnnouncementTarget;
  /** With `plans`: the plan shown first ('' any). */
  plan: string;
  plans: AnnouncementPlanFilter;
  /** A banner's pages, at least one; a dialog has none and keeps them for when it is a banner again. */
  places: readonly AnnouncementPlace[];
  /** Version codes as typed, '' for no bound. */
  minVersion: string;
  maxVersion: string;
  /** `YYYY-MM-DD` and `HH:MM` in the admin's zone. */
  startDay: string;
  startTime: string;
  endDay: string;
  endTime: string;
  dismissible: boolean;
}

const emptyTexts = (): Record<Locale, AnnouncementTextForm> => ({
  fa: { title: '', body: '', action: '' },
  en: { title: '', body: '', action: '' },
  tr: { title: '', body: '', action: '' },
});

/** A banner's pages, in the bar's order: where one that names none stands is Discover. */
export function placesOf(audience: AnnouncementAudience): readonly AnnouncementPlace[] {
  const named = audience.places;
  return named ? bannerPlaces.filter((place) => named.includes(place)) : ANNOUNCEMENT_PLACES_OWN;
}

/** An audience as a save writes it: a banner's pages are named only where they are not its own. */
function audienceWire(rule: Omit<AnnouncementAudience, 'places'>, places: readonly AnnouncementPlace[]): AnnouncementAudience {
  const { plans, minVersion, maxVersion } = rule;
  return { plans, minVersion, maxVersion, ...(places.join() !== ANNOUNCEMENT_PLACES_OWN.join() && { places: [...places] }) };
}

/** An instant cut to its minute (the form's precision). */
export function minuteOf(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? iso : new Date(Math.floor(ms / MINUTE) * MINUTE).toISOString();
}

/** A new draft's window: from the next quarter hour, for a week. */
export function defaultWindow(now: number = Date.now()): { startsAt: string; endsAt: string } {
  const quarter = 15 * MINUTE;
  const starts = Math.ceil(now / quarter) * quarter;
  return { startsAt: new Date(starts).toISOString(), endsAt: new Date(starts + DEFAULT_DAYS * DAY).toISOString() };
}

export function newAnnouncementForm(now: number = Date.now()): AnnouncementForm {
  const window = defaultWindow(now);
  const start = localParts(window.startsAt);
  const end = localParts(window.endsAt);
  return {
    name: '',
    kind: 'banner',
    store: onlyStore ?? 'both',
    texts: emptyTexts(),
    to: 'none',
    plan: '',
    plans: 'any',
    places: ANNOUNCEMENT_PLACES_OWN,
    minVersion: '',
    maxVersion: '',
    startDay: start.day,
    startTime: start.time,
    endDay: end.day,
    endTime: end.time,
    dismissible: true,
  };
}

export function announcementFormOf(announcement: AdminAnnouncement, locale: Locale): AnnouncementForm {
  const texts = emptyTexts();
  for (const code of announcementLocales) {
    const text = announcement.texts[code];
    if (text) texts[code] = { title: text.title, body: text.body, action: text.action ?? '' };
  }
  const start = localParts(announcement.startsAt);
  const end = localParts(announcement.endsAt);
  const plain = (n: number | null) => (n === null ? '' : formatPlain(n, locale));
  return {
    name: announcement.name,
    kind: announcement.kind,
    store: announcement.store ?? 'both',
    texts,
    to: announcement.link?.to ?? 'none',
    plan: announcement.link?.plan ?? '',
    plans: announcement.audience.plans,
    places: placesOf(announcement.audience),
    minVersion: plain(announcement.audience.minVersion),
    maxVersion: plain(announcement.audience.maxVersion),
    startDay: start.day,
    startTime: start.time,
    endDay: end.day,
    endTime: end.time,
    dismissible: announcement.dismissible,
  };
}

/** The form's numbers redrawn in `locale`'s digits (a change of the panel's language). */
export function redigitAnnouncement(form: AnnouncementForm, locale: Locale): AnnouncementForm {
  return { ...form, minVersion: inDigitsOf(form.minVersion, locale), maxVersion: inDigitsOf(form.maxVersion, locale) };
}

/** Where a problem shows: a field of the form (`texts.fa`, `texts.fa.title`, `end`, …). */
export type AnnouncementField =
  | 'name'
  | 'texts'
  | `texts.${Locale}`
  | `texts.${Locale}.${'title' | 'body' | 'action'}`
  | 'linkPlan'
  | 'versions'
  | 'start'
  | 'end';

export interface AnnouncementProblem {
  key: MessageKey;
  values?: Readonly<Record<string, number>>;
}
export type AnnouncementProblems = Partial<Record<AnnouncementField, AnnouncementProblem>>;

export interface AnnouncementWire {
  name: string;
  kind: AnnouncementKind;
  store: 'play' | 'bazaar' | null;
  texts: AnnouncementTexts;
  link: CampaignLinkWire | null;
  audience: AnnouncementAudience;
  startsAt: string;
  endsAt: string;
  dismissible: boolean;
}

const VERSION_MAX = 2_100_000_000;

/** A typed version code: '' none, else a whole number in range, or undefined (not one). */
function versionCode(text: string): number | null | undefined {
  if (text.trim() === '') return null;
  const n = typedNumber(text);
  return n !== null && n >= 1 && n <= VERSION_MAX ? n : undefined;
}

const SPAN_PROBLEM: AnnouncementProblem = { key: 'announcement.error.endTooFar', values: { days: ANNOUNCEMENT_LIMITS.spanDays } };

/**
 * What a save sends, or the problems that stop it: the form's own rules (a
 * name, a language written whole or not at all, version codes, a window of
 * at most 90 days). What only a published announcement needs (a text in
 * some language, an end ahead) is the API's, said at its field.
 */
export function announcementWire(form: AnnouncementForm): { wire: AnnouncementWire } | { problems: AnnouncementProblems } {
  const problems: AnnouncementProblems = {};
  const name = form.name.trim();
  if (name === '') problems.name = { key: 'announcement.error.name' };
  const texts: AnnouncementTexts = {};
  for (const code of announcementLocales) {
    const title = form.texts[code].title.trim();
    const body = form.texts[code].body.trim();
    const action = form.texts[code].action.trim();
    if (title === '' && body === '' && action === '') continue;
    if (title === '' || body === '') problems[`texts.${code}`] = { key: 'campaign.error.textPair' };
    texts[code] = { title, body, ...(action !== '' ? { action } : {}) };
  }
  const min = versionCode(form.minVersion);
  const max = versionCode(form.maxVersion);
  if (min === undefined || max === undefined) problems.versions = { key: 'flags.error.version' };
  else if (min !== null && max !== null && min > max) problems.versions = { key: 'flags.error.versionRange' };
  const startsAt = instantOf(form.startDay, form.startTime);
  const endsAt = instantOf(form.endDay, form.endTime);
  if (startsAt === null) problems.start = { key: 'campaign.error.when' };
  if (endsAt === null) problems.end = { key: 'campaign.error.when' };
  else if (startsAt !== null) {
    const span = Date.parse(endsAt) - Date.parse(startsAt);
    if (span <= 0) problems.end = { key: 'announcement.error.endBeforeStart' };
    else if (span > ANNOUNCEMENT_LIMITS.spanDays * DAY) problems.end = SPAN_PROBLEM;
  }
  if (Object.keys(problems).length > 0) return { problems };
  return {
    wire: {
      name,
      kind: form.kind,
      store: form.store === 'both' ? null : form.store,
      texts,
      link: form.to === 'none' ? null : form.to === 'plans' && form.plan !== '' ? { to: form.to, plan: form.plan } : { to: form.to },
      audience: audienceWire({ plans: form.plans, minVersion: min ?? null, maxVersion: max ?? null }, form.places),
      startsAt: startsAt!,
      endsAt: endsAt!,
      dismissible: form.dismissible,
    },
  };
}

/** A value compared as the API stores it (keys in one order). */
function same(a: unknown, b: unknown): boolean {
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, norm((v as Record<string, unknown>)[k])]));
    return v;
  };
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

/** The stored announcement in the wire's shape, its times to the minute (as the form holds them). */
export function announcementWireOf(announcement: AdminAnnouncement): AnnouncementWire {
  return {
    name: announcement.name,
    kind: announcement.kind,
    store: announcement.store,
    texts: announcement.texts,
    link: announcement.link,
    audience: audienceWire(announcement.audience, placesOf(announcement.audience)),
    startsAt: minuteOf(announcement.startsAt),
    endsAt: minuteOf(announcement.endsAt),
    dismissible: announcement.dismissible,
  };
}

/** A PATCH body of the fields that changed (and the revision read); null when nothing did. */
export function announcementPatchBody(wire: AnnouncementWire, announcement: AdminAnnouncement): Record<string, unknown> | null {
  const stored = announcementWireOf(announcement);
  const body: Record<string, unknown> = {};
  for (const key of Object.keys(wire) as (keyof AnnouncementWire)[]) if (!same(wire[key], stored[key])) body[key] = wire[key];
  return Object.keys(body).length === 0 ? null : { baseRev: announcement.rev, ...body };
}

/** Whether the form says what the stored announcement says. */
export function announcementFormSaved(form: AnnouncementForm, announcement: AdminAnnouncement | null): boolean {
  if (!announcement) return false;
  const checked = announcementWire(form);
  return 'wire' in checked && announcementPatchBody(checked.wire, announcement) === null;
}

const FIELD_OF_CODE: Readonly<Record<string, AnnouncementProblem>> = {
  text_required: { key: 'campaign.error.textRequired' },
  text_pair: { key: 'campaign.error.textPair' },
  store_named: { key: 'campaign.error.storeNamed' },
  unknown_plan: { key: 'campaign.error.planUnknown' },
  version_range: { key: 'flags.error.versionRange' },
  ends_before_start: { key: 'announcement.error.endBeforeStart' },
  ends_too_far: SPAN_PROBLEM,
  ends_in_past: { key: 'announcement.error.endPast' },
};

/** The field a refusal's pointer names (`/texts/fa/title`, `/audience/maxVersion`, `/endsAt`, …); null for none here. */
export function announcementFieldOf(pointer: string): AnnouncementField | null {
  const [top, sub, part] = pointer.split('/').slice(1);
  if (top === 'name') return 'name';
  if (top === 'texts') {
    // A language the form does not ask for has no field: its problem is said of the texts.
    const code = textLanguages.find((c) => c === sub);
    if (!code) return 'texts';
    return part === 'title' || part === 'body' || part === 'action' ? `texts.${code}.${part}` : `texts.${code}`;
  }
  if (top === 'link') return 'linkPlan';
  if (top === 'audience') return sub === 'minVersion' || sub === 'maxVersion' ? 'versions' : null;
  if (top === 'startsAt') return 'start';
  if (top === 'endsAt') return 'end';
  return null;
}

/** A refusal's field issues at their fields, and whether any had no field here (said in the page's notice). */
export function announcementServerProblems(issues: readonly FieldIssue[]): { problems: AnnouncementProblems; unplaced: boolean } {
  const problems: AnnouncementProblems = {};
  let unplaced = issues.length === 0;
  for (const issue of issues) {
    const field = announcementFieldOf(issue.pointer);
    const problem = FIELD_OF_CODE[issue.code];
    if (field && problem) problems[field] ??= problem;
    else unplaced = true;
  }
  return { problems, unplaced };
}
