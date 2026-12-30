import {
  CAMPAIGN_LIMITS,
  ID_PATTERN,
  campaignListFilters,
  campaignLinkTargets,
  countryCodes,
  gender,
  type AdminCampaign,
  type AdminCampaignAudience,
  type AdminCampaignSettings,
  type AdminCampaignSummary,
  type AdminCityList,
  type AdminNearbyCityList,
  type CampaignAudience,
  type CampaignCity,
  type CampaignLinkTarget,
  type CampaignMessage,
  type CampaignTiming,
  type CountryCode,
  type FieldIssue,
  type Gender,
  type GrowthPlanChoice,
  type Locale,
  type SideEffects,
} from '@app/shared';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { MessageKey } from '@/i18n/messages';
import type { Translate } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { apiRequest } from './api';
import { inDigitsOf, typedNumber } from './appConfigForm';
import { asciiDigits, formatDate, formatPlain, localized } from './format';
import { queryClient, usePlans } from './queries';
import { can } from './session';
import { useSession } from './useSession';

/**
 * The push campaigns' reads and writes (`/v1/admin/campaigns*`,
 * `/v1/admin/campaign-settings`, the audience's city search
 * `/v1/admin/cities` and a city's nearby places
 * `/v1/admin/cities/{id}/nearby`) and the rules the editor shares with the
 * API: what a draft's form holds (numbers as typed, in any digits), the body
 * a save sends (only what changed), the checks the API makes again, and
 * where each refusal of the API lands in the form.
 */

export type CampaignFilter = 'all' | (typeof campaignListFilters)[number];
export const campaignFilters: readonly CampaignFilter[] = ['all', ...campaignListFilters];
export type CampaignStore = 'play' | 'bazaar';
export const campaignStores: readonly CampaignStore[] = ['play', 'bazaar'];
export type CampaignMode = CampaignTiming['mode'];
export const campaignModes: readonly CampaignMode[] = ['now', 'at', 'local'];
/** The languages of a message, in the order the editor shows them. */
export const campaignLocales: readonly Locale[] = ['fa', 'en', 'tr'];
export const campaignGenders: readonly Gender[] = gender.names;
export { campaignLinkTargets, countryCodes };

export const campaignKeys = {
  list: (filter: CampaignFilter) => ['campaigns', filter] as const,
  one: (id: string) => ['campaign', id] as const,
  audience: (id: string, rev: number) => ['campaign', id, 'audience', rev] as const,
  settings: ['campaignSettings'] as const,
  cities: (q: string, country: string | null, locale: Locale) => ['campaignCities', q, country, locale] as const,
  nearby: (id: number, locale: Locale) => ['campaignNearby', id, locale] as const,
};

export function isCampaignFilter(value: string | null): value is CampaignFilter {
  return value !== null && (campaignFilters as readonly string[]).includes(value);
}

export const campaignIdValid = (id: string): boolean => ID_PATTERN.test(id);

const PAGE = 20;

// ─── Reads ──────────────────────────────────────────────────────────────────

/** Campaigns of a filter, newest first, 20 a page (keyset). */
export function useCampaigns(filter: CampaignFilter) {
  return useInfiniteQuery({
    queryKey: campaignKeys.list(filter),
    initialPageParam: null as string | null,
    getNextPageParam: (last: { items: AdminCampaignSummary[]; nextCursor: string | null }) => last.nextCursor,
    queryFn: ({ pageParam, signal }) => {
      const query = new URLSearchParams({ limit: String(PAGE) });
      if (filter !== 'all') query.set('status', filter);
      if (pageParam) query.set('cursor', pageParam);
      return apiRequest<{ items: AdminCampaignSummary[]; nextCursor: string | null }>(`/v1/admin/campaigns?${query.toString()}`, { signal });
    },
  });
}

/** How often a campaign's page reads it again: every 15 s while it sends, each minute while its figures still move. */
export function campaignPoll(campaign: AdminCampaign | undefined): number | false {
  if (!campaign) return false;
  if (campaign.status === 'sending') return 15_000;
  if (campaign.status === 'scheduled') return 30_000;
  if (campaign.results && !campaign.results.final) return 60_000;
  return false;
}

/** A campaign, its cities named in the panel's language (read again when the language changes). */
export function useCampaign(id: string, enabled = true) {
  const { locale } = useI18n();
  return useQuery({
    queryKey: campaignKeys.one(id),
    enabled: enabled && campaignIdValid(id),
    queryFn: ({ signal }) => apiRequest<{ campaign: AdminCampaign }>(`/v1/admin/campaigns/${id}`, { signal, language: locale }).then((answer) => answer.campaign),
    refetchInterval: (query) => campaignPoll(query.state.data),
  });
}

/**
 * Cities whose name starts with what was typed (at least one letter), at
 * most 20, named in the panel's language; within `country` when one is
 * given. The API allows 60 searches a minute per admin: a field asks only
 * once the typing pauses.
 */
export function useCitySearch(q: string, country: string | null, enabled = true) {
  const { locale } = useI18n();
  const query = q.trim();
  return useQuery<CampaignCity[], Error, CampaignCity[], ReturnType<typeof campaignKeys.cities>>({
    queryKey: campaignKeys.cities(query, country, locale),
    enabled: enabled && query !== '',
    staleTime: 600_000,
    retry: false,
    // While a new search runs, the last one's matches stay.
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ q: query });
      if (country) params.set('country', country);
      return apiRequest<AdminCityList>(`/v1/admin/cities?${params.toString()}`, { signal, language: locale }).then((answer) => answer.items);
    },
  });
}

/**
 * A city's nearby places: the table's other entries of its country within
 * {@link CAMPAIGN_LIMITS.nearbyKm} km, nearest first, at most
 * {@link CAMPAIGN_LIMITS.nearbyMax}, named in the panel's language. Read
 * when a city is added in the picker (it counts in the search's 60 a minute).
 */
export function useNearbyCities(cityId: number | null) {
  const { locale } = useI18n();
  return useQuery<CampaignCity[], Error, CampaignCity[], ReturnType<typeof campaignKeys.nearby>>({
    queryKey: campaignKeys.nearby(cityId ?? 0, locale),
    enabled: cityId !== null,
    staleTime: 600_000,
    retry: false,
    queryFn: ({ signal }) =>
      apiRequest<AdminNearbyCityList>(`/v1/admin/cities/${String(cityId)}/nearby`, { signal, language: locale }).then((answer) =>
        answer.items.map(({ id, name, country }) => ({ id, name, country })),
      ),
  });
}

/**
 * The chosen cities with nearby places added after them, nearest first, as
 * many as fit under {@link CAMPAIGN_LIMITS.citiesMax}; `left` counts those
 * that did not fit. A place already chosen is neither added nor counted.
 */
export function withNearby(chosen: readonly CampaignCity[], nearby: readonly CampaignCity[]): { cities: CampaignCity[]; added: number; left: number } {
  const fresh = nearby.filter((city) => !chosen.some((one) => one.id === city.id));
  const added = fresh.slice(0, Math.max(0, CAMPAIGN_LIMITS.citiesMax - chosen.length));
  return { cities: [...chosen, ...added], added: added.length, left: fresh.length - added.length };
}

/** About how many people the saved draft reaches; read only when asked (30 an hour per admin), kept 10 minutes per revision. */
export function useCampaignAudience(id: string, rev: number, asked: boolean) {
  return useQuery({
    queryKey: campaignKeys.audience(id, rev),
    enabled: asked && campaignIdValid(id),
    staleTime: 600_000,
    retry: false,
    queryFn: ({ signal }) => apiRequest<AdminCampaignAudience>(`/v1/admin/campaigns/${id}/audience`, { signal }),
  });
}

export function useCampaignSettings(enabled = true) {
  return useQuery({
    queryKey: campaignKeys.settings,
    enabled,
    queryFn: ({ signal }) => apiRequest<AdminCampaignSettings>('/v1/admin/campaign-settings', { signal }),
  });
}

// ─── Writes ─────────────────────────────────────────────────────────────────

export interface CampaignResult {
  campaign: AdminCampaign;
  sideEffects?: SideEffects;
}

// Each answers the campaign with its cities named in `language` (the panel's).

export function createCampaign(body: Record<string, unknown>, language: Locale): Promise<CampaignResult> {
  return apiRequest<CampaignResult>('/v1/admin/campaigns', { method: 'POST', body, language });
}

export function updateCampaign(id: string, body: Record<string, unknown>, language: Locale): Promise<CampaignResult> {
  return apiRequest<CampaignResult>(`/v1/admin/campaigns/${id}`, { method: 'PATCH', body, language });
}

export function scheduleCampaign(id: string, baseRev: number, language: Locale): Promise<CampaignResult> {
  return apiRequest<CampaignResult>(`/v1/admin/campaigns/${id}/schedule`, { method: 'POST', body: { baseRev }, language });
}

export function cancelCampaign(id: string, baseRev: number, language: Locale): Promise<CampaignResult> {
  return apiRequest<CampaignResult>(`/v1/admin/campaigns/${id}/cancel`, { method: 'POST', body: { baseRev }, language });
}

/** One a brake had stopped goes on from where it stood. */
export function resumeCampaign(id: string, baseRev: number, language: Locale): Promise<CampaignResult> {
  return apiRequest<CampaignResult>(`/v1/admin/campaigns/${id}/resume`, { method: 'POST', body: { baseRev }, language });
}

export function sendCampaignTest(id: string, user: string): Promise<{ queued: true }> {
  return apiRequest<{ queued: true }>(`/v1/admin/campaigns/${id}/test`, { method: 'POST', body: { user } });
}

export function saveCampaignSettings(body: Record<string, unknown>): Promise<AdminCampaignSettings> {
  return apiRequest<AdminCampaignSettings>('/v1/admin/campaign-settings', { method: 'PUT', body });
}

/** A campaign as a write answered it: into its page's cache, and the lists read again. */
export function storeCampaign(campaign: AdminCampaign): void {
  queryClient.setQueryData(campaignKeys.one(campaign.id), campaign);
  void queryClient.invalidateQueries({ queryKey: ['campaigns'] });
}

// ─── The editor's form ──────────────────────────────────────────────────────

export interface CampaignTextForm {
  title: string;
  body: string;
}

export interface CampaignForm {
  name: string;
  message: Record<Locale, CampaignTextForm>;
  to: CampaignLinkTarget;
  /** With `plans`: the plan shown first ('' any). */
  plan: string;
  store: CampaignStore;
  countries: CountryCode[];
  /** Home cities as chosen (each with the name and country it was shown with); none is every city. */
  cities: CampaignCity[];
  genders: Gender[];
  plans: string[];
  /** Days as typed, '' for no bound. */
  inactiveMin: string;
  inactiveMax: string;
  mode: CampaignMode;
  /** `YYYY-MM-DD` (at: in the admin's zone; local: the wall day). */
  day: string;
  /** `HH:MM`. */
  time: string;
  dailyCap: string;
  ttlHours: string;
}

const emptyMessage = (): Record<Locale, CampaignTextForm> => ({ fa: { title: '', body: '' }, en: { title: '', body: '' }, tr: { title: '', body: '' } });

export function newCampaignForm(locale: Locale): CampaignForm {
  return {
    name: '',
    message: emptyMessage(),
    to: 'discover',
    plan: '',
    store: 'play',
    countries: [],
    cities: [],
    genders: [],
    plans: [],
    inactiveMin: '',
    inactiveMax: '',
    mode: 'now',
    day: '',
    time: '',
    dailyCap: formatPlain(1, locale),
    ttlHours: formatPlain(24, locale),
  };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** An instant as the admin's own day and wall time. */
export function localParts(iso: string): { day: string; time: string } {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return { day: '', time: '' };
  return { day: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`, time: `${pad(date.getHours())}:${pad(date.getMinutes())}` };
}

/** The admin's day and wall time as an instant (ISO), or null. */
export function instantOf(day: string, time: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  const date = new Date(`${day}T${time}:00`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function campaignFormOf(campaign: AdminCampaign, locale: Locale): CampaignForm {
  const message = emptyMessage();
  for (const code of campaignLocales) {
    const text = campaign.message[code];
    if (text) message[code] = { title: text.title, body: text.body };
  }
  const t = campaign.timing;
  const when = t.mode === 'at' ? localParts(t.at) : t.mode === 'local' ? { day: t.date, time: t.time } : { day: '', time: '' };
  const plain = (n: number | null) => (n === null ? '' : formatPlain(n, locale));
  return {
    name: campaign.name,
    message,
    to: campaign.link.to,
    plan: campaign.link.plan ?? '',
    store: campaign.audience.store,
    countries: [...campaign.audience.countries],
    cities: campaignCitiesOf(campaign),
    genders: [...campaign.audience.genders],
    plans: [...campaign.audience.plans],
    inactiveMin: plain(campaign.audience.inactiveDays.min),
    inactiveMax: plain(campaign.audience.inactiveDays.max),
    mode: t.mode,
    day: when.day,
    time: when.time,
    dailyCap: plain(campaign.dailyCap),
    ttlHours: plain(campaign.ttlHours),
  };
}

/**
 * A campaign's cities in its order, each with the name and country the API
 * answered (in the language it was read in); a city the answer does not
 * name (no longer in the table) keeps its id with no name or country.
 */
export function campaignCitiesOf(campaign: AdminCampaign): CampaignCity[] {
  return (campaign.audience.cities ?? []).map((id) => campaign.cities?.find((city) => city.id === id) ?? { id, name: '', country: '' });
}

/** A city's chip: its name, or its number when the table no longer holds it. */
export function cityLabel(city: CampaignCity, locale: Locale, t: Translate): string {
  return city.name !== '' ? city.name : t('campaign.cities.unknown', { id: formatPlain(city.id, locale) });
}

/** Whether a city falls outside the chosen countries (none chosen: every city is inside). */
export function cityOutside(city: CampaignCity, countries: readonly string[]): boolean {
  return countries.length > 0 && city.country !== '' && !countries.includes(city.country);
}

/** The form's numbers redrawn in `locale`'s digits (a change of the panel's language). */
export function redigitCampaign(form: CampaignForm, locale: Locale): CampaignForm {
  return {
    ...form,
    inactiveMin: inDigitsOf(form.inactiveMin, locale),
    inactiveMax: inDigitsOf(form.inactiveMax, locale),
    dailyCap: inDigitsOf(form.dailyCap, locale),
    ttlHours: inDigitsOf(form.ttlHours, locale),
  };
}

/** Where a problem shows: a field of the form (`message.fa`, `message.fa.title`, `timing`, …). */
export type CampaignField =
  | 'name'
  | 'message'
  | `message.${Locale}`
  | `message.${Locale}.${'title' | 'body'}`
  | 'linkPlan'
  | 'cities'
  | 'plans'
  | 'inactive'
  | 'timing'
  | 'dailyCap'
  | 'ttlHours';

export interface CampaignProblem {
  key: MessageKey;
  values?: Readonly<Record<string, number>>;
}
export type CampaignProblems = Partial<Record<CampaignField, CampaignProblem>>;

export interface CampaignWire {
  name: string;
  message: CampaignMessage;
  link: { to: CampaignLinkTarget; plan?: string };
  audience: CampaignAudience;
  timing: CampaignTiming;
  dailyCap: number;
  ttlHours: number;
}

/** A typed day count: '' none, else a whole number in range, or undefined (not one). */
function days(text: string): number | null | undefined {
  if (text.trim() === '') return null;
  const n = typedNumber(text);
  return n !== null && n <= CAMPAIGN_LIMITS.inactiveDaysMax ? n : undefined;
}

/**
 * What a save sends, or the problems that stop it: the draft's own rules
 * (a language written whole or not at all, bounds, a time for its mode).
 * What only a schedule needs (a text in some language, a time ahead) is the
 * API's, said at its field.
 */
export function campaignWire(form: CampaignForm): { wire: CampaignWire } | { problems: CampaignProblems } {
  const problems: CampaignProblems = {};
  const name = form.name.trim();
  if (name === '') problems.name = { key: 'campaign.error.name' };
  const message: CampaignMessage = {};
  for (const code of campaignLocales) {
    const title = form.message[code].title.trim();
    const body = form.message[code].body.trim();
    if (title === '' && body === '') continue;
    if (title === '' || body === '') problems[`message.${code}`] = { key: 'campaign.error.textPair' };
    message[code] = { title, body };
  }
  const min = days(form.inactiveMin);
  const max = days(form.inactiveMax);
  if (form.cities.some((city) => cityOutside(city, form.countries))) problems.cities = { key: 'campaign.error.cityCountry' };
  if (min === undefined || max === undefined) problems.inactive = { key: 'campaign.error.days', values: { max: CAMPAIGN_LIMITS.inactiveDaysMax } };
  else if (min !== null && max !== null && min > max) problems.inactive = { key: 'campaign.error.inactiveRange' };
  const cap = typedNumber(form.dailyCap);
  if (cap === null || cap < 1 || cap > CAMPAIGN_LIMITS.dailyCapMax) problems.dailyCap = { key: 'campaign.error.range', values: { min: 1, max: CAMPAIGN_LIMITS.dailyCapMax } };
  const ttl = typedNumber(form.ttlHours);
  if (ttl === null || ttl < 1 || ttl > CAMPAIGN_LIMITS.ttlHoursMax) problems.ttlHours = { key: 'campaign.error.range', values: { min: 1, max: CAMPAIGN_LIMITS.ttlHoursMax } };
  let timing: CampaignTiming = { mode: 'now' };
  if (form.mode === 'at') {
    const at = instantOf(form.day, form.time);
    if (at === null) problems.timing = { key: 'campaign.error.when' };
    else timing = { mode: 'at', at };
  } else if (form.mode === 'local') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.day) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(form.time)) problems.timing = { key: 'campaign.error.when' };
    else timing = { mode: 'local', date: form.day, time: form.time };
  }
  if (Object.keys(problems).length > 0) return { problems };
  return {
    wire: {
      name,
      message,
      link: form.to === 'plans' && form.plan !== '' ? { to: form.to, plan: form.plan } : { to: form.to },
      audience: {
        store: form.store,
        countries: [...form.countries].sort(),
        ...(form.cities.length > 0 ? { cities: cityIds(form.cities.map((city) => city.id)) } : {}),
        genders: campaignGenders.filter((g) => form.genders.includes(g)),
        plans: [...form.plans].sort(),
        inactiveDays: { min: min ?? null, max: max ?? null },
      },
      timing,
      dailyCap: cap!,
      ttlHours: ttl!,
    },
  };
}

/** City ids as the API stores them: ascending. */
const cityIds = (ids: readonly number[]): number[] => [...ids].sort((a, b) => a - b);

/** A value compared as the API stores it (lists sorted, keys in one order). */
function same(a: unknown, b: unknown): boolean {
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, norm((v as Record<string, unknown>)[k])]));
    return v;
  };
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

/** The stored draft in the wire's shape (lists sorted as a save sends them; no cities member for every city). */
export function campaignWireOf(campaign: AdminCampaign): CampaignWire {
  const { cities, ...audience } = campaign.audience;
  return {
    name: campaign.name,
    message: campaign.message,
    link: campaign.link.plan ? { to: campaign.link.to, plan: campaign.link.plan } : { to: campaign.link.to },
    audience: {
      ...audience,
      countries: [...campaign.audience.countries].sort(),
      ...(cities && cities.length > 0 ? { cities: cityIds(cities) } : {}),
      genders: campaignGenders.filter((g) => campaign.audience.genders.includes(g)),
      plans: [...campaign.audience.plans].sort(),
    },
    timing: campaign.timing.mode === 'at' ? { mode: 'at', at: new Date(campaign.timing.at).toISOString() } : campaign.timing,
    dailyCap: campaign.dailyCap,
    ttlHours: campaign.ttlHours,
  };
}

/** A PATCH body of the fields that changed (and the revision read); null when nothing did. */
export function campaignPatchBody(wire: CampaignWire, campaign: AdminCampaign): Record<string, unknown> | null {
  const stored = campaignWireOf(campaign);
  const body: Record<string, unknown> = {};
  for (const key of Object.keys(wire) as (keyof CampaignWire)[]) if (!same(wire[key], stored[key])) body[key] = wire[key];
  return Object.keys(body).length === 0 ? null : { baseRev: campaign.rev, ...body };
}

/** Whether the form says what the stored campaign says. */
export function campaignFormSaved(form: CampaignForm, campaign: AdminCampaign | null): boolean {
  if (!campaign) return false;
  const checked = campaignWire(form);
  return 'wire' in checked && campaignPatchBody(checked.wire, campaign) === null;
}

const FIELD_OF_CODE: Readonly<Record<string, MessageKey>> = {
  text_required: 'campaign.error.textRequired',
  text_pair: 'campaign.error.textPair',
  store_named: 'campaign.error.storeNamed',
  unknown_plan: 'campaign.error.planUnknown',
  inactive_range: 'campaign.error.inactiveRange',
  city_country: 'campaign.error.cityCountry',
  city_unknown: 'campaign.error.cityUnknown',
  time_past: 'campaign.error.timePast',
  time_far: 'campaign.error.timeFar',
  in_quiet_hours: 'campaign.error.quietHours',
};

/** The field a refusal's pointer names (`/message/fa/title`, `/audience/plans/0`, `/timing/date`, …); null for none here. */
export function campaignFieldOf(pointer: string): CampaignField | null {
  const [top, sub, part] = pointer.split('/').slice(1);
  if (top === 'name') return 'name';
  if (top === 'message') {
    const code = campaignLocales.find((c) => c === sub);
    if (!code) return 'message';
    return part === 'title' || part === 'body' ? `message.${code}.${part}` : `message.${code}`;
  }
  if (top === 'link') return 'linkPlan';
  if (top === 'audience') return sub === 'plans' ? 'plans' : sub === 'cities' ? 'cities' : sub === 'inactiveDays' ? 'inactive' : null;
  if (top === 'timing') return 'timing';
  if (top === 'dailyCap') return 'dailyCap';
  if (top === 'ttlHours') return 'ttlHours';
  return null;
}

/** A refusal's field issues at their fields, and whether any had no field here (said in the page's notice). */
export function campaignServerProblems(issues: readonly FieldIssue[]): { problems: CampaignProblems; unplaced: boolean } {
  const problems: CampaignProblems = {};
  let unplaced = issues.length === 0;
  for (const issue of issues) {
    const field = campaignFieldOf(issue.pointer);
    const key = FIELD_OF_CODE[issue.code];
    if (field && key) problems[field] ??= { key };
    else unplaced = true;
  }
  return { problems, unplaced };
}

/** A rate (of a whole) as a percent in the panel's digits; null when the whole is 0. */
export function percentOf(part: number, whole: number, locale: Locale): string | null {
  if (whole <= 0) return null;
  return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: part / whole < 0.1 ? 1 : 0 }).format(part / whole);
}

/** A wall time (`HH:MM`) in the panel's digits. */
export function wallTimeText(hhmm: string, locale: Locale): string {
  return inDigitsOf(hhmm, locale);
}

/** A number typed into a field as the panel's digits (any digits accepted, nothing else kept). */
export function digitsTyped(text: string, locale: Locale): string {
  return inDigitsOf(asciiDigits(text).replace(/[^0-9]/g, ''), locale);
}

// ─── Plans offered in an audience or a flag ─────────────────────────────────

/**
 * The plans a choice offers: every plan not archived, by rank, then those
 * already chosen; each by its name in the panel's language. The list comes
 * with the page's own read (`offered`: the campaign settings or the flags,
 * which roles without billing.read can read); until it is there, the plans
 * read with billing.read.
 */
export function usePlanChoices(chosen: readonly string[], locale: Locale, offered: readonly GrowthPlanChoice[] | undefined) {
  const { me } = useSession();
  const plans = usePlans(offered === undefined && can(me, 'billing.read'));
  const items: readonly { key: string; names: Record<string, string | undefined>; rank: number }[] =
    offered ?? (plans.data?.items ?? []).filter((plan) => plan.archivedAt === null);
  const keys = [...new Set([...[...items].sort((a, b) => a.rank - b.rank).map((plan) => plan.key), ...chosen])];
  const name = (key: string) => {
    const plan = items.find((p) => p.key === key);
    return plan ? localized(plan.names, locale, key) : key;
  };
  return { keys, name };
}

/** A local-time campaign's own day (`YYYY-MM-DD`, no zone of its own) in the panel's calendar and digits. */
export function localDayText(day: string, locale: Locale): string {
  return formatDate(`${day}T12:00:00`, locale);
}

/**
 * The admin's own time zone by its long name in the panel's language
 * (`timeZoneName: 'long'`); an engine without zone names gets its offset
 * from UTC in the panel's digits. Never the zone's id.
 */
export function zoneName(locale: Locale, at: Date = new Date()): string {
  try {
    const part = new Intl.DateTimeFormat(locale, { timeZoneName: 'long' }).formatToParts(at).find((p) => p.type === 'timeZoneName');
    if (part?.value) return part.value;
  } catch {
    // An engine without zone names: the offset below.
  }
  const offset = -at.getTimezoneOffset();
  const two = new Intl.NumberFormat(locale, { minimumIntegerDigits: 2, useGrouping: false, maximumFractionDigits: 0 });
  const hours = Math.floor(Math.abs(offset) / 60);
  const minutes = Math.abs(offset) % 60;
  return `UTC${offset < 0 ? '−' : '+'}${two.format(hours)}:${two.format(minutes)}`;
}
