import { configSnapshot, type Pool } from '@app/db';
import {
  DECK_TRIAL_FLAG,
  DECK_WEIGHT_DEFAULTS,
  FREE_PLAN_KEY,
  brakeIds,
  closedBrakes,
  deckFilterOf,
  deckWeightsOf,
  fieldType,
  locales,
  overrideFits,
  parseAppConfig,
  readControls,
  rowsAt,
  templateFits,
  TEXT_MAX,
  type AppConfig,
  type BrakeId,
  type ClosedBrake,
  type CollectionFieldView,
  type ControlId,
  type DeckFilter,
  type Locale,
} from '@app/shared';
import { appTexts, appTextSharedDefault, mergeStrings, usablePushOverrides, type FlagRow, type KeyBuilder } from '@app/shared/server';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { WorkerServices } from '../services.js';

/**
 * What the worker keeps of the run-time configuration: the deck's refill
 * and scoring settings of app_config (the like rates' prior included), the
 * filterable fields (paid ones marked), the plans with their features
 * (see-likes on the cards), the panel's push texts, and the sensitive
 * fields still being cleaned up.
 * Loaded with the same one-statement snapshot the API uses, and loaded again
 * when `cfg:v` moved (one GET, looked at no more than every 5 seconds, by
 * the next job that needs it), so a plan edited in the panel reaches the
 * deck within seconds. A failed reload keeps the last good settings.
 *
 * A switch that goes back by itself (a brake closed for three hours) is
 * judged by this process's clock whenever a job asks, not only when
 * something was saved (`controlEnds.ts`).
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
export type FilterField = DeckFilter;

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
  /** The Explore tabs (`explore.tabs`). */
  exploreTabs: AppConfig['explore.tabs'];
  /** Explore's weekly collections (`explore.collections`). */
  exploreCollections: AppConfig['explore.collections'];
  /** The choice fields of the catalogue by key, as a collection reads them (its catalogue id, kind, switches and options). */
  choiceFields: ReadonlyMap<string, CollectionFieldView & { id: number }>;
  /** Invite rewards and their limits (`referral.settings`). */
  referral: AppConfig['referral.settings'];
  /** Social mode (`social.settings`): the switch, the purposes and the nearby list's radius. */
  social: AppConfig['social.settings'];
  /** Days a view-once photo waits to be opened (`chat.view_once_days`). */
  viewOnceDays: number;
  /** Quiet-turn reminders (`chat.nudge`): the switch and the hours a turn waits. */
  nudge: AppConfig['chat.nudge'];
  /** The face check (`profile.face_check`): while it is off no clip is prepared and the badge counts for nothing in the deck. */
  faceCheck: AppConfig['profile.face_check'];
  /** The like rates' prior weight (`deck.quality_prior`): decisions that count as much as everyone's average. */
  qualityPrior: number;
  /** Crash reports (`crash.reports`): how long they are kept. */
  crashReports: AppConfig['crash.reports'];
  /** News without Google (`news.settings`): whether phones ask for their pushes, and whether a quiet connection tells them. */
  news: AppConfig['news.settings'];
  /** The brakes that are closed (`isBraked`). */
  closed: readonly ClosedBrake[];
  /** The switches whose time is over while their rows still say otherwise (`ops/ends.ts` tidies them). */
  over: readonly ControlId[];
  /** When the next one goes back by itself, epoch ms; null: none does. */
  nextEndMs: number | null;
}

type Snapshot = Awaited<ReturnType<typeof configSnapshot>>;

/** Whether one of `ids` is closed. */
export function isBraked(settings: Pick<DeckSettings, 'closed'>, ...ids: readonly BrakeId[]): boolean {
  return settings.closed.some(({ id }) => ids.includes(id));
}

/** The settings of a snapshot as they count at `nowMs`. */
export function settingsFrom(rows: Snapshot, version: number, nowMs: number = Date.now()): DeckSettings {
  const now = rowsAt(rows.appConfig, nowMs);
  const { config } = parseAppConfig(Object.entries(now.rows).map(([key, value]) => ({ key, value })));
  const weights: DeckWeights = deckWeightsOf(config['deck.weights']);
  const trial = config['deck.weights_trial'];
  const trialFlag = rows.flags.find((f) => f.key === DECK_TRIAL_FLAG) ?? null;
  const filterFields = new Map<string, FilterField>();
  for (const f of rows.fields) {
    // The rule the API's deck route applies too (`@app/shared` deckFilters).
    const filter = deckFilterOf({ ...f, kind: fieldType.name(f.type) });
    if (filter) filterFields.set(f.key, filter);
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
    exploreTabs: config['explore.tabs'],
    exploreCollections: config['explore.collections'],
    choiceFields: choiceFieldsOf(rows.fields),
    referral: config['referral.settings'],
    social: config['social.settings'],
    viewOnceDays: config['chat.view_once_days'],
    nudge: config['chat.nudge'],
    faceCheck: config['profile.face_check'],
    qualityPrior: config['deck.quality_prior'],
    crashReports: config['crash.reports'],
    news: config['news.settings'],
    closed: closedBrakes(readControls(now.rows, brakeIds).values, now.ends),
    over: now.over,
    nextEndMs: now.nextEndMs,
  };
}

/** The single and multiple choice fields by key (a collection's field is one of them). */
function choiceFieldsOf(fields: Snapshot['fields']): Map<string, CollectionFieldView & { id: number }> {
  const out = new Map<string, CollectionFieldView & { id: number }>();
  for (const f of fields) {
    const kind = fieldType.name(f.type);
    if (kind !== 'single' && kind !== 'multi') continue;
    out.set(f.key, {
      id: f.id,
      kind,
      public: f.public,
      sensitive: f.sensitive,
      active: f.active,
      options: (f.options ?? []).map((o) => ({ id: o.id, active: o.active !== false })),
    });
  }
  return out;
}

/** The app texts a push shows (a view-once photo's words); a panel override is used when it fits, with no placeholder or specifier. */
const PUSH_APP_TEXTS = ['chat_preview_view_once'] as const;

export function pushTextsOf(rows: Pick<Snapshot, 'strings' | 'brand'>): Map<Locale, Record<string, string>> {
  const merged = mergeStrings(rows.strings, rows.brand?.id);
  return new Map(
    locales.map((locale) => {
      const strings = merged.get(locale) ?? {};
      const usable = usablePushOverrides(strings);
      for (const name of PUSH_APP_TEXTS) {
        const entry = appTexts[name];
        const key = `app.${name}`;
        const value = strings[key];
        if (!entry || value === undefined) continue;
        const base = appTextSharedDefault(entry, 'en');
        if (overrideFits(value, base, TEXT_MAX.pushBody) && templateFits(value, base, TEXT_MAX.pushBody)) usable[key] = value;
      }
      return [locale, usable];
    }),
  );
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
  private loaded: { settings: DeckSettings; rows: Snapshot } | null = null;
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
    if (!options.fresh && this.loaded && this.now() - this.checkedAt < SETTINGS_CHECK_MS) return this.counting(this.loaded);
    if (options.fresh) return this.refresh();
    this.loading ??= this.refresh().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  /** What was loaded, as it counts now: judged again once a switch went back by itself, though nothing was saved. */
  private counting(loaded: { settings: DeckSettings; rows: Snapshot }): DeckSettings {
    const { nextEndMs, version } = loaded.settings;
    if (nextEndMs !== null && this.now() >= nextEndMs) loaded.settings = settingsFrom(loaded.rows, version, this.now());
    return loaded.settings;
  }

  private async refresh(): Promise<DeckSettings> {
    const { pg, redis, keys, log } = this.options;
    let version: number;
    try {
      version = Number((await redis.get(keys.configVersion())) ?? '0') || 0;
    } catch (error) {
      if (this.loaded) {
        log.warn({ err: error }, 'deck settings: config version unreadable; keeping the loaded settings');
        return this.counting(this.loaded);
      }
      throw error;
    }
    if (this.loaded?.settings.version === version) {
      this.checkedAt = this.now();
      return this.counting(this.loaded);
    }
    try {
      const rows = await configSnapshot(pg);
      const settings = settingsFrom(rows, version, this.now());
      // Two loads at once (a fresh one beside the shared one): the newer version stays.
      if (!this.loaded || version >= this.loaded.settings.version) this.loaded = { settings, rows };
      this.checkedAt = this.now();
      return this.counting(this.loaded);
    } catch (error) {
      if (this.loaded) {
        log.error({ err: error }, 'deck settings: reload failed; keeping the last good settings');
        return this.counting(this.loaded);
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
