import type { CampaignRow, FlagRow } from '@app/db';
import {
  CAMPAIGN_LIMITS,
  campaignLinkOf,
  campaignSegmentStoredSchema,
  campaignSendMode,
  campaignStatus,
  countryCodes,
  gender,
  isServerFlag,
  wallTime,
  wireTime,
  type AdminCampaign,
  type AdminFlag,
  type AdminFlagRules,
  type CampaignAudience,
  type CampaignCity,
  type CampaignHold,
  type CampaignMessage,
  type CampaignResults,
  type CampaignTiming,
  type FlagRulesStored,
  type GrowthPlanChoice,
  flagRulesOf,
} from '@app/shared';
import { countersOf, returnedOf, type CampaignCounters } from '@app/shared/server';
import { z } from 'zod';
import { HttpProblem } from '../lib/problem.js';
import { adminRefOf } from './refs.js';

/**
 * The growth area's rows on the admin wire: campaigns (stored segment,
 * timing and counts as the panel reads them) and feature flags (stored codes
 * as names). No person, token or device is ever part of either.
 */

const COUNTRIES = new Set<string>(countryCodes);

export const DEFAULT_AUDIENCE: CampaignAudience = { store: 'play', countries: [], genders: [], plans: [], inactiveDays: { min: null, max: null } };

/** The audience of a stored segment; `cities` only when it names some (kept as stored: never widened to every city). */
export function audienceOf(segment: unknown): CampaignAudience {
  const parsed = campaignSegmentStoredSchema.safeParse(segment);
  if (!parsed.success) return DEFAULT_AUDIENCE;
  const s = parsed.data;
  return {
    store: s.store === 2 ? 'bazaar' : 'play',
    countries: (s.countries ?? []).filter((c) => COUNTRIES.has(c)) as CampaignAudience['countries'],
    genders: (s.genders ?? []).map((code) => gender.nameOrUndefined(code)).filter((g): g is CampaignAudience['genders'][number] => g !== undefined),
    plans: s.plans ?? [],
    inactiveDays: { min: s.inactive_min ?? null, max: s.inactive_max ?? null },
    ...(s.cities && s.cities.length > 0 ? { cities: s.cities } : {}),
  };
}

/** The stored segment of an audience (lists sorted, so the same choice stores the same value; no cities: no member). */
export function segmentOf(a: CampaignAudience): Record<string, unknown> {
  return {
    store: a.store === 'bazaar' ? 2 : 1,
    ...(a.countries.length > 0 ? { countries: [...a.countries].sort() } : {}),
    ...(a.genders.length > 0 ? { genders: a.genders.map((g) => gender.code(g)).sort((x, y) => x - y) } : {}),
    ...(a.plans.length > 0 ? { plans: [...a.plans].sort() } : {}),
    inactive_min: a.inactiveDays.min,
    inactive_max: a.inactiveDays.max,
    ...(a.cities && a.cities.length > 0 ? { cities: [...a.cities].sort((x, y) => x - y) } : {}),
  };
}

/** A city of the in-memory table by id, named for the reader (null: the table does not hold it). */
export type CityNamer = (id: number) => CampaignCity | null;

export function timingOf(row: Pick<CampaignRow, 'sendMode' | 'scheduledAtMs' | 'localDate' | 'localMinute'>): CampaignTiming {
  if (row.sendMode === campaignSendMode.code('at') && row.scheduledAtMs !== null) return { mode: 'at', at: wireTime(row.scheduledAtMs) };
  if (row.sendMode === campaignSendMode.code('local') && row.localDate !== null && row.localMinute !== null) {
    return { mode: 'local', date: row.localDate, time: wallTime(row.localMinute) };
  }
  return { mode: 'now' };
}

export function messageOf(stored: Record<string, unknown>): CampaignMessage {
  const out: CampaignMessage = {};
  for (const [locale, value] of Object.entries(stored)) {
    if ((locale === 'en' || locale === 'fa' || locale === 'tr') && value && typeof value === 'object') {
      const v = value as Record<string, unknown>;
      out[locale] = { title: typeof v['title'] === 'string' ? v['title'] : '', body: typeof v['body'] === 'string' ? v['body'] : '' };
    }
  }
  return out;
}

const storedStats = z.object({
  targeted: z.number().default(0),
  noDevice: z.number().default(0),
  noText: z.number().default(0),
  capped: z.number().default(0),
  skipped: z.number().default(0),
  late: z.number().default(0),
  failed: z.number().default(0),
  sent: z.number().default(0),
  devices: z.number().default(0),
  opened: z.number().default(0),
  tracked: z.number().default(0),
  returned: z.number().nullable().default(null),
  final: z.boolean().default(false),
});

/** Live figures of a campaign (Valkey), or null when its counters are gone. */
export interface LiveResults {
  counters: CampaignCounters;
  opened: number;
}

export function liveResultsOf(hash: Record<string, string> | null | undefined, opened: number): LiveResults | null {
  if (!hash || Object.keys(hash).length === 0) return null;
  return { counters: countersOf(hash), opened };
}

const ENDED_CODES: readonly number[] = [campaignStatus.code('done'), campaignStatus.code('cancelled'), campaignStatus.code('failed')];

/**
 * Whether a campaign's figures are read from its live counters: while it sends, and after its end until its
 * results are final (then the stored figures). The list and the campaign's page both follow it.
 */
export function readsLiveResults(row: Pick<CampaignRow, 'status' | 'stats'>): boolean {
  return row.status === campaignStatus.code('sending') || (ENDED_CODES.includes(row.status) && row.stats['final'] !== true);
}

/** The live figures of one campaign from a pipeline's `HGETALL` counters and `PFCOUNT` openers replies (an error reads as none). */
export function liveResultsOfReplies(counters: [Error | null, unknown] | undefined, opened: [Error | null, unknown] | undefined): LiveResults | null {
  if (!counters || counters[0] || !opened || opened[0]) return null;
  return liveResultsOf(counters[1] as Record<string, string> | null, Number(opened[1] ?? 0) || 0);
}

export function resultsOf(row: Pick<CampaignRow, 'status' | 'stats'>, live: LiveResults | null): CampaignResults | null {
  if (row.status === campaignStatus.code('draft') || row.status === campaignStatus.code('scheduled')) return null;
  const stored = storedStats.safeParse(row.stats);
  const kept = stored.success && Object.keys(row.stats).length > 0 ? stored.data : null;
  if (kept?.final || !live) return kept;
  const c = live.counters;
  return {
    targeted: c.targeted,
    noDevice: c.noDevice,
    noText: c.noText,
    capped: c.capped,
    skipped: c.skipped,
    late: c.late,
    failed: c.failed,
    sent: c.sent,
    devices: c.devices,
    // Never above the people counted as sent: the send writes its counts after a batch's deliveries, a delivery
    // counted as failed may still arrive, and PFCOUNT is an estimate.
    opened: Math.min(live.opened, c.sent),
    tracked: c.tracked,
    returned: returnedOf(c, c.checks > 0),
    final: false,
  };
}

/**
 * A campaign on the admin wire. With `cities`, an audience that names home cities comes with each of them the table
 * holds, named, so the page draws them without a search.
 */
export function campaignOf(row: CampaignRow, live: LiveResults | null, hold: CampaignHold | null, cities?: CityNamer): AdminCampaign {
  const link = campaignLinkOf(row.deeplink);
  const audience = audienceOf(row.segment);
  const named = cities && audience.cities ? audience.cities.map(cities).filter((city): city is CampaignCity => city !== null) : null;
  return {
    id: row.id,
    rev: row.rev,
    name: row.name,
    status: campaignStatus.name(row.status),
    message: messageOf(row.message),
    link: link.plan ? { to: link.to, plan: link.plan } : { to: link.to },
    audience,
    timing: timingOf(row),
    dailyCap: Math.min(Math.max(row.dailyCap, 1), CAMPAIGN_LIMITS.dailyCapMax),
    ttlHours: Math.min(Math.max(row.ttlHours, 1), CAMPAIGN_LIMITS.ttlHoursMax),
    ...(named ? { cities: named } : {}),
    createdAt: wireTime(row.createdAtMs),
    updatedAt: wireTime(row.updatedAtMs),
    ...(row.startsAtMs !== null ? { startsAt: wireTime(row.startsAtMs) } : {}),
    ...(row.startedAtMs !== null ? { startedAt: wireTime(row.startedAtMs) } : {}),
    ...(row.finishedAtMs !== null ? { finishedAt: wireTime(row.finishedAtMs) } : {}),
    ...(row.cancelledAtMs !== null ? { cancelledAt: wireTime(row.cancelledAtMs) } : {}),
    createdBy: adminRefOf(row.createdBy),
    updatedBy: adminRefOf(row.updatedBy),
    ...(row.cancelledBy ? { cancelledBy: adminRefOf(row.cancelledBy) } : {}),
    // A start waits for many reasons; a campaign on its way stands still only where a brake stopped it.
    ...(hold && (row.status === campaignStatus.code('scheduled') || (hold === 'paused' && row.status === campaignStatus.code('sending'))) ? { hold } : {}),
    results: resultsOf(row, live),
  };
}

/** The plans a growth choice can name (not archived), by rank: names from the catalogue in memory, no statement. */
export function growthPlanChoices(plans: readonly { key: string; rank: number; archivedAtMs: number | null; names: Record<string, unknown> }[]): GrowthPlanChoice[] {
  const name = (names: Record<string, unknown>, locale: 'fa' | 'en' | 'tr') => (typeof names[locale] === 'string' ? { [locale]: names[locale] } : {});
  return plans
    .filter((plan) => plan.archivedAtMs === null)
    .sort((a, b) => a.rank - b.rank || a.key.localeCompare(b.key))
    .map((plan) => ({ key: plan.key, rank: plan.rank, names: { ...name(plan.names, 'fa'), ...name(plan.names, 'en'), ...name(plan.names, 'tr') } }));
}

/** A 422 with every field problem found. */
export function fieldsInvalid(errors: { pointer: string; code: string; message: string }[]): HttpProblem {
  return new HttpProblem('field_invalid', { detail: errors[0]?.message ?? 'Invalid.', errors: errors.map((e) => ({ in: 'body' as const, ...e })) });
}

// ─── Flags ────────────────────────────────────────────────────────────────

export function flagRulesWireOf(rules: FlagRulesStored): AdminFlagRules {
  const stores = (rules.stores ?? []).map((s) => (s === 1 ? 'play' : s === 2 ? 'bazaar' : null)).filter((s): s is 'play' | 'bazaar' => s !== null);
  const countries = (rules.countries ?? []).filter((c) => COUNTRIES.has(c)) as NonNullable<AdminFlagRules['countries']>;
  return {
    ...(countries.length > 0 ? { countries } : {}),
    ...(stores.length > 0 ? { stores } : {}),
    ...(rules.min_version !== undefined ? { minVersion: rules.min_version } : {}),
    ...(rules.max_version !== undefined ? { maxVersion: rules.max_version } : {}),
    ...(rules.plans && rules.plans.length > 0 ? { plans: rules.plans } : {}),
  };
}

/** The stored rules of a write (lists sorted; a `platforms` member written before is dropped). */
export function flagRulesStoredOf(rules: AdminFlagRules): FlagRulesStored {
  return {
    ...(rules.countries ? { countries: [...rules.countries].sort() } : {}),
    ...(rules.stores ? { stores: rules.stores.map((s) => (s === 'play' ? 1 : 2)).sort((a, b) => a - b) } : {}),
    ...(rules.minVersion !== undefined ? { min_version: rules.minVersion } : {}),
    ...(rules.maxVersion !== undefined ? { max_version: rules.maxVersion } : {}),
    ...(rules.plans ? { plans: [...rules.plans].sort() } : {}),
  };
}

export function flagOf(row: FlagRow): AdminFlag {
  return {
    id: row.id,
    key: row.key,
    description: row.description,
    enabled: row.enabled,
    percent: row.rolloutPct,
    rules: flagRulesWireOf(flagRulesOf(row.rules)),
    rev: row.rev,
    server: isServerFlag(row.key),
    updatedAt: wireTime(row.updatedAtMs),
    updatedBy: adminRefOf(row.updatedBy),
  };
}
