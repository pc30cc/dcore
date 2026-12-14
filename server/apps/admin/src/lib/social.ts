import {
  SOCIAL_LIMITS,
  locales,
  socialTilesTemplateValid,
  type AdminSocialLineClearResult,
  type AdminSocialPlanRemoveResult,
  type AdminSocialSettings,
  type AdminSocialStats,
  type AdminUserSocial,
  type FieldIssue,
  type Locale,
  type TextRejectReason,
} from '@app/shared';
import { useQuery } from '@tanstack/react-query';
import type { MessageKey } from '@/i18n/messages';
import { apiRequest } from './api';
import { inDigitsOf, typedNumber } from './appConfigForm';
import { formatPlain } from './format';

/**
 * Social mode (`/v1/admin/social/*`, `/v1/admin/users/{id}/social`): the
 * settings and their form (the purposes with a label per language, the
 * map's tiles template and attribution, the daily waves, the nearby list's
 * radius, plans with their limits), the counts of the last days (UTC) and a
 * person's social profile with the clearing of their line and the removal
 * of a plan.
 */

export const socialKeys = {
  settings: ['socialSettings'] as const,
  stats: (from: string, to: string) => ['socialStats', from, to] as const,
  user: (id: string) => ['user', id, 'social'] as const,
};

/** The ranges the counts offer, in days up to today (UTC). */
export const socialRanges = ['7', '30', '90'] as const;
export type SocialRange = (typeof socialRanges)[number];

export function useSocialSettings(enabled = true) {
  return useQuery({
    queryKey: socialKeys.settings,
    enabled,
    queryFn: ({ signal }) => apiRequest<AdminSocialSettings>('/v1/admin/social/settings', { signal }),
  });
}

export function saveSocialSettings(body: Record<string, unknown>): Promise<AdminSocialSettings> {
  return apiRequest<AdminSocialSettings>('/v1/admin/social/settings', { method: 'PUT', body });
}

/** The UTC days of the last `days` days, today included. */
export function socialRangeOf(days: number, now: Date = new Date()): { from: string; to: string } {
  const to = now.toISOString().slice(0, 10);
  const from = new Date(Date.parse(`${to}T00:00:00.000Z`) - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  return { from, to };
}

export function useSocialStats(from: string, to: string) {
  return useQuery({
    queryKey: socialKeys.stats(from, to),
    queryFn: ({ signal }) => apiRequest<AdminSocialStats>(`/v1/admin/social/stats?${new URLSearchParams({ from, to }).toString()}`, { signal }),
  });
}

export function useUserSocial(id: string, enabled: boolean) {
  return useQuery({
    queryKey: socialKeys.user(id),
    enabled,
    queryFn: ({ signal }) => apiRequest<AdminUserSocial>(`/v1/admin/users/${encodeURIComponent(id)}/social`, { signal }),
  });
}

export function clearSocialLine(id: string, reason: TextRejectReason): Promise<AdminSocialLineClearResult> {
  return apiRequest<AdminSocialLineClearResult>(`/v1/admin/users/${encodeURIComponent(id)}/social/clear-line`, { method: 'POST', body: { reason } });
}

export function removeSocialPlan(id: string, planId: string, reason: TextRejectReason): Promise<AdminSocialPlanRemoveResult> {
  return apiRequest<AdminSocialPlanRemoveResult>(`/v1/admin/users/${encodeURIComponent(id)}/social/plans/${encodeURIComponent(planId)}/remove`, {
    method: 'POST',
    body: { reason },
  });
}

/** A purpose's label in `locale`, else English, else the first one given; null without a catalogue entry. */
export function purposeLabelOf(settings: AdminSocialSettings | undefined, id: number, locale: Locale): string | null {
  const purpose = settings?.purposes.find((p) => p.id === id);
  if (!purpose) return null;
  return purpose.label[locale] ?? purpose.label.en ?? Object.values(purpose.label).find((l) => l !== undefined) ?? null;
}

// ─── The map's preview ──────────────────────────────────────────────────────

/** The four tiles of zoom 1 (the whole world) a template names, `{s}` as `a`; none for a template the server would refuse. */
export function tilePreviewUrls(template: string): string[] {
  const trimmed = template.trim();
  if (!socialTilesTemplateValid(trimmed)) return [];
  const urls: string[] = [];
  for (const y of [0, 1]) {
    for (const x of [0, 1]) urls.push(trimmed.replace('{z}', '1').replace('{x}', String(x)).replace('{y}', String(y)).replace('{s}', 'a'));
  }
  return urls;
}

// ─── The settings form ──────────────────────────────────────────────────────

export interface SocialPurposeForm {
  id: number;
  enabled: boolean;
  /** One per language, empty when none is given. */
  labels: Record<Locale, string>;
  /** Added in this form, not saved yet: only such a purpose can be taken away again. */
  added?: true;
}

export interface SocialForm {
  enabled: boolean;
  purposes: SocialPurposeForm[];
  mapOn: boolean;
  tiles: string;
  attribution: string;
  maxZoom: string;
  dailyWaves: string;
  listRadiusKm: string;
  plansEnabled: boolean;
  plansMaxOpen: string;
  plansDailyRequests: string;
}

export type SocialNumberField = 'maxZoom' | 'dailyWaves' | 'listRadiusKm' | 'plansMaxOpen' | 'plansDailyRequests';
export type SocialField = SocialNumberField | 'tiles' | 'attribution' | 'purposes' | `purpose.${number}`;
export type SocialProblems = Partial<Record<SocialField, { key: MessageKey; values?: Readonly<Record<string, number>> }>>;
export type SocialValues = Omit<AdminSocialSettings, 'version'>;

export const SOCIAL_BOUNDS: Readonly<Record<SocialNumberField, { min: number; max: number }>> = {
  maxZoom: { min: SOCIAL_LIMITS.maxZoomMin, max: SOCIAL_LIMITS.maxZoomMax },
  dailyWaves: { min: SOCIAL_LIMITS.dailyWavesMin, max: SOCIAL_LIMITS.dailyWavesMax },
  listRadiusKm: { min: SOCIAL_LIMITS.listRadiusMinKm, max: SOCIAL_LIMITS.listRadiusMaxKm },
  plansMaxOpen: { min: SOCIAL_LIMITS.plansMaxOpenMin, max: SOCIAL_LIMITS.plansMaxOpenMax },
  plansDailyRequests: { min: SOCIAL_LIMITS.planRequestsMin, max: SOCIAL_LIMITS.planRequestsMax },
};

const NUMBER_FIELDS = Object.keys(SOCIAL_BOUNDS) as SocialNumberField[];
/** A map's zoom when none was set before. */
const DEFAULT_MAX_ZOOM = 17;

const emptyLabels = (): Record<Locale, string> => Object.fromEntries(locales.map((l) => [l, ''])) as Record<Locale, string>;

export function socialFormOf(settings: AdminSocialSettings, locale: Locale): SocialForm {
  const plain = (n: number) => formatPlain(n, locale);
  return {
    enabled: settings.enabled,
    purposes: settings.purposes.map((p) => ({ id: p.id, enabled: p.enabled, labels: { ...emptyLabels(), ...p.label } })),
    mapOn: settings.map !== null,
    tiles: settings.map?.tiles ?? '',
    attribution: settings.map?.attribution ?? '',
    maxZoom: plain(settings.map?.maxZoom ?? DEFAULT_MAX_ZOOM),
    dailyWaves: plain(settings.dailyWaves),
    listRadiusKm: plain(settings.listRadiusKm),
    plansEnabled: settings.plans.enabled,
    plansMaxOpen: plain(settings.plans.maxOpen),
    plansDailyRequests: plain(settings.plans.dailyRequests),
  };
}

export function redigitSocial(form: SocialForm, locale: Locale): SocialForm {
  const out = { ...form };
  for (const field of NUMBER_FIELDS) out[field] = inDigitsOf(form[field], locale);
  return out;
}

/** The lowest purpose id not in use, or null once all 15 are. */
export function nextPurposeId(purposes: readonly SocialPurposeForm[]): number | null {
  for (let id = 1; id <= SOCIAL_LIMITS.purposesMax; id += 1) if (!purposes.some((p) => p.id === id)) return id;
  return null;
}

export function newPurpose(id: number): SocialPurposeForm {
  return { id, enabled: true, labels: emptyLabels(), added: true };
}

/** The values the form says, or the problems that stop a save (the API's checks, made here first). */
export function socialValues(form: SocialForm): { values: SocialValues } | { problems: SocialProblems } {
  const problems: SocialProblems = {};
  const numbers = {} as Record<SocialNumberField, number>;
  for (const field of NUMBER_FIELDS) {
    if (field === 'maxZoom' && !form.mapOn) continue;
    const n = typedNumber(form[field]);
    const { min, max } = SOCIAL_BOUNDS[field];
    if (n === null || n < min || n > max) problems[field] = { key: 'social.error.range', values: { min, max } };
    else numbers[field] = n;
  }
  const purposes: SocialValues['purposes'] = [];
  for (const p of form.purposes) {
    const label: Partial<Record<Locale, string>> = {};
    for (const l of locales) {
      const text = p.labels[l].trim();
      if (text) label[l] = text;
    }
    if (Object.keys(label).length === 0) problems[`purpose.${p.id}`] = { key: 'social.error.label' };
    else if (Object.values(label).some((text) => [...text].length > SOCIAL_LIMITS.labelMax)) problems[`purpose.${p.id}`] = { key: 'social.error.labelLong', values: { max: SOCIAL_LIMITS.labelMax } };
    purposes.push({ id: p.id, enabled: p.enabled, label });
  }
  if (form.enabled && !form.purposes.some((p) => p.enabled)) problems.purposes = { key: 'social.error.noPurpose' };
  let map: SocialValues['map'] = null;
  if (form.mapOn) {
    const tiles = form.tiles.trim();
    const attribution = form.attribution.trim();
    if (!socialTilesTemplateValid(tiles) || tiles.length > SOCIAL_LIMITS.tilesMax) problems.tiles = { key: 'social.error.tiles' };
    if (!attribution || [...attribution].length > SOCIAL_LIMITS.attributionMax) problems.attribution = { key: 'social.error.attribution', values: { max: SOCIAL_LIMITS.attributionMax } };
    map = { tiles, attribution, maxZoom: numbers.maxZoom };
  }
  if (Object.keys(problems).length > 0) return { problems };
  return {
    values: {
      enabled: form.enabled,
      purposes,
      map,
      dailyWaves: numbers.dailyWaves,
      listRadiusKm: numbers.listRadiusKm,
      plans: { enabled: form.plansEnabled, maxOpen: numbers.plansMaxOpen, dailyRequests: numbers.plansDailyRequests },
    },
  };
}

/** The settings in one stable text (labels in the languages' order), to tell a change from none. */
function stableOf(values: SocialValues): string {
  return JSON.stringify({
    ...values,
    purposes: values.purposes.map((p) => ({ id: p.id, enabled: p.enabled, label: locales.flatMap((l) => (p.label[l] ? [[l, p.label[l]]] : [])) })),
  });
}

/** Whether the form says what is stored. */
export function socialSaved(form: SocialForm, settings: AdminSocialSettings): boolean {
  const checked = socialValues(form);
  if (!('values' in checked)) return false;
  const { version: _version, ...stored } = settings;
  return stableOf(checked.values) === stableOf(stored);
}

/** The field a refusal's pointer names (`/dailyWaves`, `/map/tiles`, `/purposes/2/label/fa`, `/plans/maxOpen`). */
export function socialFieldOf(pointer: string, form: SocialForm): SocialField | null {
  const [top, second, third] = pointer.split('/').slice(1);
  if (top === 'dailyWaves' || top === 'listRadiusKm') return top;
  if (top === 'plans') {
    if (second === 'maxOpen') return 'plansMaxOpen';
    if (second === 'dailyRequests') return 'plansDailyRequests';
    return null;
  }
  if (top === 'map') {
    if (second === 'tiles' || second === 'attribution' || second === 'maxZoom') return second;
    return 'tiles';
  }
  if (top === 'purposes') {
    const purpose = second === undefined ? undefined : form.purposes[Number(second)];
    return purpose && third !== undefined ? `purpose.${purpose.id}` : 'purposes';
  }
  return null;
}

/** The API's refusals placed on their fields; `unplaced` when one could not be. */
export function socialServerProblems(issues: readonly FieldIssue[], form: SocialForm): { problems: SocialProblems; unplaced: boolean } {
  const problems: SocialProblems = {};
  let unplaced = issues.length === 0;
  for (const issue of issues) {
    const field = socialFieldOf(issue.pointer, form);
    if (field === null) unplaced = true;
    else if (field === 'maxZoom' || field === 'dailyWaves' || field === 'listRadiusKm' || field === 'plansMaxOpen' || field === 'plansDailyRequests') {
      problems[field] ??= { key: 'social.error.range', values: SOCIAL_BOUNDS[field] };
    }
    else if (field === 'tiles') problems.tiles ??= { key: 'social.error.tiles' };
    else if (field === 'attribution') problems.attribution ??= { key: 'social.error.attribution', values: { max: SOCIAL_LIMITS.attributionMax } };
    else if (field === 'purposes') problems.purposes ??= { key: 'social.error.purposes' };
    else problems[field] ??= { key: 'social.error.label' };
  }
  return { problems, unplaced };
}
