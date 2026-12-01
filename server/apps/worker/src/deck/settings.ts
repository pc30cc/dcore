import { configSnapshot, type Pool } from '@app/db';
import { DECK_TRIAL_FLAG, DECK_WEIGHT_DEFAULTS, FREE_PLAN_KEY, deckWeightsOf, fieldType, locales, parseAppConfig, type AppConfig, type Locale } from '@app/shared';
import { mergeStrings, usablePushOverrides, type FlagRow, type KeyBuilder } from '@app/shared/server';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { WorkerServices } from '../services.js';

/**
 * What the worker keeps of the run-time configuration: the deck's refill
 * and scoring settings of app_config, the filterable fields (paid ones
 * marked), the plans with their features (see-likes on the cards), the
 * panel's push texts, and the sensitive fields still being cleaned up.
 * Loaded with the same one-statement snapshot the API uses, and loaded again
 * when `cfg:v` moved (one GET, looked at no more than every 5 seconds, by
 * the next job that needs it), so a plan edited in the panel reaches the
 * deck within seconds. A failed reload keeps the last good settings.
 */

export const SETTINGS_CHECK_MS = 5_000;

/** The scoring weights of docs/10 (`deck.weights`); a missing key takes its default. */
export interface DeckWeights {
  dist: number;
  active: number;
  comp: number;
  recip: number;
  pref: number;
  new: number;
  verif: number;
  load: number;
  /** Paid visibility (boost); not in the seeded row, so its default applies. */
  boost: number;
  /**
   * The per-viewer shuffle: a uniform [0, 1) from the viewer's seeded hash of
   * each candidate, times this. Two people with the same search do not get
   * the same people in the same order. Not in the seeded row either.
   */
  shuffle: number;
}

export const DEFAULT_WEIGHTS: DeckWeights = { ...DECK_WEIGHT_DEFAULTS };

/** A field preferences.filters may name, as the deck can apply it; `premium`: it needs the advanced filters feature. */
export type FilterField = ({ kind: 'choice'; slot: number } | { kind: 'height' }) & { premium: boolean };

export interface PlanFeatures {
  id: number;
  key: string;
  rank: number;
  features: Readonly<Record<string, number | boolean>>;
}

export interface DeckSettings {
  /** `cfg:v` at load (0 before the panel ever saved). */
  version: number;
  refill: AppConfig['deck.refill'];
  weights: DeckWeights;
  passReturnDays: number;
  likesWindowDays: number;
  bucketCap: number;
  crossStore: boolean;
  filterFields: ReadonlyMap<string, FilterField>;
  plans: readonly PlanFeatures[];
  /** Sensitive fields whose answers of people without the consent are still to be deleted (fields-resync does it). */
  purgeFields: readonly number[];
  /** The panel's push texts per language (checked; a missing key takes the default). */
  pushTexts: ReadonlyMap<Locale, Readonly<Record<string, string>>>;
  /** The trial weights (`deck.weights_trial`), used for the viewers `deck.trial` is on for; null: no trial. */
  trialWeights: DeckWeights | null;
  /** The `deck.trial` flag as stored (null: not created). */
  trialFlag: FlagRow | null;
  /** Campaign sending rules (`campaigns.settings`). */
  campaigns: AppConfig['campaigns.settings'];
}

export function settingsFrom(rows: Awaited<ReturnType<typeof configSnapshot>>, version: number): DeckSettings {
  const { config } = parseAppConfig(Object.entries(rows.appConfig).map(([key, value]) => ({ key, value })));
  const weights: DeckWeights = deckWeightsOf(config['deck.weights']);
  const trial = config['deck.weights_trial'];
  const trialFlag = rows.flags.find((f) => f.key === DECK_TRIAL_FLAG) ?? null;
  const filterFields = new Map<string, FilterField>();
  for (const f of rows.fields) {
    if (!f.active || !f.filterable) continue;
    const kind = fieldType.name(f.type);
    const premium = f.premiumFilter;
    if ((kind === 'single' || kind === 'multi') && f.filterSlot !== null) filterFields.set(f.key, { kind: 'choice', slot: f.filterSlot, premium });
    else if (kind === 'number' && f.discoveryColumn === 'height_cm') filterFields.set(f.key, { kind: 'height', premium });
  }
  return {
    version,
    refill: config['deck.refill'],
    weights,
    passReturnDays: config['deck.pass_return_days'],
    likesWindowDays: config['likes.window_days'],
    bucketCap: config['likes.bucket_cap'],
    crossStore: config['billing.cross_store_entitlements'],
    filterFields,
    plans: rows.plans.map((p) => ({ id: p.id, key: p.key, rank: p.rank, features: p.features })),
    purgeFields: rows.fields.filter((f) => f.purge && f.sensitive).map((f) => f.id),
    pushTexts: pushTextsOf(rows),
    trialWeights: trial === null ? null : deckWeightsOf(trial),
    trialFlag,
    campaigns: config['campaigns.settings'],
  };
}

function pushTextsOf(rows: Awaited<ReturnType<typeof configSnapshot>>): Map<Locale, Record<string, string>> {
  const merged = mergeStrings(rows.strings, rows.brand?.id);
  return new Map(locales.map((locale) => [locale, usablePushOverrides(merged.get(locale) ?? {})]));
}

/** The key of the best plan held (`free` when none), as the API names it. */
export function bestPlanKey(settings: DeckSettings, planIds: readonly number[]): string {
  const held = settings.plans.filter((plan) => planIds.includes(plan.id) || plan.key === FREE_PLAN_KEY);
  return [...held].sort((a, b) => b.rank - a.rank)[0]?.key ?? FREE_PLAN_KEY;
}

/** Whether the best plan held (or the free plan) has a feature, as the API decides it. */
export function planHas(settings: DeckSettings, planIds: readonly number[], feature: string): boolean {
  const held = settings.plans.filter((plan) => planIds.includes(plan.id) || plan.key === 'free');
  const best = [...held].sort((a, b) => b.rank - a.rank)[0];
  return best?.features[feature] === true;
}

export class DeckSettingsSource {
  private current: DeckSettings | null = null;
  private checkedAt = 0;
  private loading: Promise<DeckSettings> | null = null;

  constructor(
    private readonly options: { pg: Pool; redis: Redis; keys: KeyBuilder; log: Logger; now?: () => number },
  ) {}

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  /**
   * The settings, reloaded first when `cfg:v` moved since they were loaded.
   * `fresh`: `cfg:v` is read now, not within the last 5 seconds (one GET; the
   * snapshot only when it moved), for a job that must see a save made just
   * before it.
   */
  async get(options: { fresh?: boolean } = {}): Promise<DeckSettings> {
    if (!options.fresh && this.current && this.now() - this.checkedAt < SETTINGS_CHECK_MS) return this.current;
    if (options.fresh) return this.refresh();
    this.loading ??= this.refresh().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  private async refresh(): Promise<DeckSettings> {
    const { pg, redis, keys, log } = this.options;
    let version: number;
    try {
      version = Number((await redis.get(keys.configVersion())) ?? '0') || 0;
    } catch (error) {
      if (this.current) {
        log.warn({ err: error }, 'deck settings: config version unreadable; keeping the loaded settings');
        return this.current;
      }
      throw error;
    }
    if (this.current?.version === version) {
      this.checkedAt = this.now();
      return this.current;
    }
    try {
      const loaded = settingsFrom(await configSnapshot(pg), version);
      // Two loads at once (a fresh one beside the shared one): the newer version stays.
      if (!this.current || loaded.version >= this.current.version) this.current = loaded;
      this.checkedAt = this.now();
      return this.current;
    } catch (error) {
      if (this.current) {
        log.error({ err: error }, 'deck settings: reload failed; keeping the last good settings');
        return this.current;
      }
      throw error;
    }
  }
}

const sources = new WeakMap<WorkerServices, DeckSettingsSource>();

/** The process's settings source for these services (made on first use). */
export function deckSettingsOf(services: WorkerServices, redis: Redis, log: Logger): DeckSettingsSource {
  let source = sources.get(services);
  if (!source) {
    source = new DeckSettingsSource({ pg: services.pg, redis, keys: services.keys, log });
    sources.set(services, source);
  }
  return source;
}
