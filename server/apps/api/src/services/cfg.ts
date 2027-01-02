import { createHash } from 'node:crypto';
import { providerConfigKeys, providersHash } from '@app/config';
import { configSnapshot, statementCounter, type ConfigSnapshotRows, type Pool } from '@app/db';
import {
  MEDIA_CDN_KEY,
  MEDIA_HOMES_KEY,
  mediaHomesOf,
  type MediaHomeSettings,
  type MediaCdnSettings,
  FREE_PLAN_KEY,
  announcementAudienceStoredSchema,
  announcementKind,
  announcementTextsStoredSchema,
  appStores,
  campaignLinkSchema,
  configAnnouncementSchema,
  configSchema,
  configSeasons,
  controlOfKey,
  controlsForApp,
  fieldType,
  intention,
  locales,
  overrideFits,
  parseAppConfig,
  planDisplayName,
  readControls,
  reportReason,
  rowsAt,
  store as storeCodes,
  storageCopies,
  storageKind,
  storageMemberStatus,
  storagePreset,
  supportCategory,
  uiSettingsOf,
  wireTime,
  zonedDate,
  type AppConfig,
  type AppStore,
  type Brand,
  type Config,
  type ConfigAnnouncement,
  type ControlEnd,
  type ControlId,
  type ControlValues,
  type GifAdapter,
  type Locale,
  type StorageCopies,
  type StorageKind,
  type StorageMemberStatus,
  type StorageType,
  type UiSettings,
  isServerFlag,
  OPENER_MAX,
  PHOTOS_MIN,
} from '@app/shared';
import { ConfigPublisher, appTextDefault, appTexts, flagNeedsPlan, mergeStrings, noteConfigSeen, type KeyBuilder } from '@app/shared/server';
import type { Redis } from 'ioredis';
import type { FastifyBaseLogger } from 'fastify';
import { HttpProblem } from '../lib/problem.js';
import { clientPolicyFromConfig, type ClientPolicyHolder } from '../plugins/client.js';
import { BannedTerms } from './bannedTerms.js';
import { pausedParts } from './brakes.js';
import { deletionReasonLabels, intentionLabels, label, reportReasonLabels, supportCategoryLabels } from './labels.js';
import { GIF_ATTRIBUTION } from './gif/index.js';
import { mediaCdnOf } from './mediaCdn.js';
import { socialConfigOf } from './socialMode.js';
import { textCatalogue } from './textCatalogue.js';
import { faceCheckOn } from './verification.js';
import { welcomeFor } from './welcome.js';

/**
 * The run-time configuration in process memory. One statement
 * (`config.snapshot`) loads app_config, the active brand's overrides, the
 * panel's strings, the catalogues, plans, banned terms, feature flags and
 * the live announcements; request paths only read the snapshot, never
 * PostgreSQL.
 *
 * The admin panel bumps `cfg:v` and publishes the new version on
 * `cfg:changed` after every save ({@link ConfigService.announce}). Each
 * process reloads on that message, and also when a poll of `cfg:v` (one GET
 * a minute) finds a version it has not loaded, which covers a message missed
 * while Valkey was unreachable. A save whose announcement fails is loaded
 * by its own process at once and announced again in the background until
 * `cfg:v` moves. Until the first load succeeds the routes that need the
 * snapshot answer 503.
 *
 * A switch that was set for a time (a brake that is closed for three hours)
 * goes back at that moment, in every process, from the rows it already
 * holds: a timer builds the snapshot anew, and a read that comes first does
 * it itself ({@link ConfigService.peek}). Nothing else has to run for that.
 *
 * `GET /v1/config` documents are built once per load, for each store and
 * locale, with their ETag, so serving and revalidating one costs no work
 * beyond a map lookup. The ETag is a hash of what the document says, the
 * version left out: a save of something the phones do not read leaves it as
 * it was, and they hear of no such save either ({@link noteConfigSeen}).
 */

export interface FieldOptionDef {
  id: number;
  active: boolean;
  i18n: Record<string, unknown>;
}

export interface FieldDefinition {
  id: number;
  key: string;
  kind: (typeof fieldType.names)[number];
  sort: number;
  filterSlot: number | null;
  maxChoices: number | null;
  active: boolean;
  required: boolean;
  public: boolean;
  filterable: boolean;
  premiumFilter: boolean;
  sensitive: boolean;
  discoveryColumn: string | null;
  /** A number field's range (both or neither) and unit. */
  numMin: number | null;
  numMax: number | null;
  unit: string | null;
  /** Answers of people without the sensitive-fields consent are still being deleted. */
  purge: boolean;
  i18n: Record<string, unknown>;
  options: FieldOptionDef[];
}

export interface PromptDefinition {
  id: number;
  voice: boolean;
  active: boolean;
  sort: number;
  i18n: Record<string, unknown>;
}

export interface PlanDefinition {
  id: number;
  key: string;
  rank: number;
  sort: number;
  /** On sale, unless archived. */
  active: boolean;
  archivedAtMs: number | null;
  /** plans.badge (planBadge codes). */
  badge: number;
  names: Record<string, unknown>;
  descriptions: Record<string, unknown>;
  features: Record<string, number | boolean>;
}

export interface FeatureFlagDefinition {
  key: string;
  enabled: boolean;
  rolloutPct: number;
  rules: Record<string, unknown>;
}

/** A published announcement not past its end when the snapshot was loaded (the counting route's live list). */
export interface LiveAnnouncement {
  id: number;
  kind: ConfigAnnouncement['kind'];
  /** The store code (null: both builds). */
  store: number | null;
  texts: Partial<Record<Locale, { title: string; body: string; action?: string | undefined }>>;
  link: ConfigAnnouncement['link'] | null;
  plans: ConfigAnnouncement['plans'];
  minVersion: number | null;
  maxVersion: number | null;
  /** The pages a banner stands on; undefined: the contract's own. */
  places: ConfigAnnouncement['places'];
  startsAtMs: number;
  endsAtMs: number;
  dismissible: boolean;
}

export interface ConfigDocument {
  body: string;
  etag: string;
  document: Config;
}

export interface ConfigSnapshot {
  /** `cfg:v` when this snapshot was loaded (0 before the panel ever saved). */
  version: number;
  /** A hash of everything loaded: ETags that depend on the configuration use it, so they move even when `cfg:v` did not. */
  fingerprint: string;
  loadedAt: Date;
  app: AppConfig;
  /** What the control centre says, every control (`@app/shared` controls). */
  controls: ControlValues;
  /** The ends of what is set for a time (or until somebody changes it), by their control. */
  ends: ReadonlyMap<ControlId, ControlEnd>;
  /** Controls that stand on the app's own because what is stored for them cannot be read. */
  unread: readonly ControlId[];
  /** When something set for a time goes back next, epoch ms; null: nothing does. This snapshot counts until then. */
  nextEndMs: number | null;
  brand: EffectiveBrand;
  /** Panel strings per locale (the active brand's over the shared ones). */
  strings: ReadonlyMap<Locale, Readonly<Record<string, string>>>;
  fields: readonly FieldDefinition[];
  fieldsById: ReadonlyMap<number, FieldDefinition>;
  fieldsByKey: ReadonlyMap<string, FieldDefinition>;
  prompts: readonly PromptDefinition[];
  promptsById: ReadonlyMap<number, PromptDefinition>;
  plans: readonly PlanDefinition[];
  bannedTerms: BannedTerms;
  flags: readonly FeatureFlagDefinition[];
  /** An app flag (not one the server reads) is on with a plans rule: `GET /v1/me` reads the session's plan. */
  flagsNeedPlan: boolean;
  /** store_products, inactive rows included (the store catalogue is built from them). */
  storeProducts: ConfigSnapshotRows['storeProducts'];
  /** The visual templates offered and the default (app_config `ui.templates`, ids this build knows). */
  ui: UiSettings;
  documents: ReadonlyMap<string, ConfigDocument>;
  /** Moves only when something the phones read moved. */
  publicHash: string;
  /** The keys of app_config this build does not know (a newer panel); the provider entries are not among them. */
  unknownKeys: readonly string[];
  /** The panel's provider entries (`providers.<kind>`, raw, secrets sealed), for the provider runtime. */
  providers: Readonly<Record<string, unknown>>;
  /** The CDN in front of the media host (`providers.cdn`). */
  mediaCdn: MediaCdnSettings;
  /** Where pictures, voices and videos are kept (secrets sealed). */
  mediaHomes: MediaHomeSettings;
  /** Moves only when a provider entry moved. */
  providersHash: string;
  /** The storage pool's members (no secrets): the moderation route's copies and wakes, the dashboard's names. */
  storage: StoragePoolSnapshot;
  /** The published announcements not past their end at the load, newest start first, by id. */
  announcements: ReadonlyMap<number, LiveAnnouncement>;
}

/** A storage pool member as the API keeps it: names and switches, never a location, a secret or a fingerprint. */
export interface StoragePoolSnapshotMember {
  id: number;
  kind: StorageKind;
  type: StorageType;
  status: StorageMemberStatus;
  encrypt: boolean;
  copies: StorageCopies;
  name: string;
  everOn: boolean;
  /** An old place of the deployment store: no credentials, no Test. */
  retired: boolean;
}

/** The storage pool (members not removed), from the snapshot's one statement; replaced, never changed, on each load. */
export interface StoragePoolSnapshot {
  rev: number;
  primaryId: number;
  members: readonly StoragePoolSnapshotMember[];
  byId: ReadonlyMap<number, StoragePoolSnapshotMember>;
}

/** Decodes the snapshot's storage block; a member with a code this build does not know is left out (and logged). */
export function storagePoolOf(rows: ConfigSnapshotRows['storage'], log: FastifyBaseLogger): StoragePoolSnapshot {
  const members: StoragePoolSnapshotMember[] = [];
  for (const m of rows.members) {
    const kind = storageKind.nameOrUndefined(m.kind);
    const preset = storagePreset.nameOrUndefined(m.preset);
    const status = storageMemberStatus.nameOrUndefined(m.status);
    const copies = storageCopies.nameOrUndefined(m.copies);
    if (!kind || !preset || !status || !copies) {
      log.warn({ memberId: m.id }, 'config: a storage member with a code this build does not know is left out');
      continue;
    }
    members.push({ id: m.id, kind, type: kind === 'ftp' ? 'ftp' : preset, status, encrypt: m.encrypt, copies, name: m.name, everOn: m.everOn, retired: m.retired });
  }
  return { rev: rows.rev, primaryId: rows.primaryId, members, byId: new Map(members.map((m) => [m.id, m])) };
}

/** The brand as the app sees it: brand.json with the panel's overrides from the active `brands` row. */
export interface EffectiveBrand {
  id: string;
  appName: string;
  colors: Brand['colors'];
  legal: {
    privacyUrl: string;
    termsUrl: string;
    guidelinesUrl: string;
    childSafetyUrl: string;
    deleteAccountUrl: string;
    supportEmail: string;
  };
  planNames: Record<string, Partial<Record<Locale, string>>>;
  realtimeHost: string | undefined;
}

export interface ConfigServiceOptions {
  pool: Pool;
  redis: Redis;
  keys: KeyBuilder;
  brand: Brand;
  clientPolicy: ClientPolicyHolder;
  log: FastifyBaseLogger;
  /** Whether Google sign-in is configured (the play build lists it as a method). */
  googleSignIn: () => boolean;
  /** The GIF adapter the stored provider entries apply in this API (null: none); without it the document's `gif` is off. */
  gifAdapter?: ((providers: Readonly<Record<string, unknown>>) => GifAdapter | null) | undefined;
  /** How often `cfg:v` is compared with the loaded version. */
  pollMs?: number | undefined;
  /** How long start-up waits for the first load before going on without it. */
  startTimeoutMs?: number | undefined;
}

export function documentKey(store: AppStore, locale: Locale): string {
  return `${store}:${locale}`;
}

/** A catalogue text in `locale`, else English, else Persian (a catalogue written in Persian only shows in Turkish too), else `fallback`. */
export function catalogueText(i18n: Record<string, unknown>, locale: Locale, fallback: string): string {
  for (const candidate of [locale, 'en', 'fa']) {
    const value = i18n[candidate];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return fallback;
}
const text = catalogueText;

const legalOverride = ['privacyUrl', 'termsUrl', 'guidelinesUrl', 'childSafetyUrl', 'deleteAccountUrl', 'supportEmail'] as const;

function effectiveBrand(brand: Brand, row: ConfigSnapshotRows['brand'], log: FastifyBaseLogger): EffectiveBrand {
  const legalDomain = brand.domains.legal;
  const out: EffectiveBrand = {
    id: brand.id,
    appName: brand.appName,
    colors: brand.colors,
    legal: {
      privacyUrl: brand.legal.privacyUrl,
      termsUrl: brand.legal.termsUrl,
      guidelinesUrl: brand.legal.guidelinesUrl,
      childSafetyUrl: brand.legal.childSafetyUrl ?? `https://${legalDomain}/child-safety/`,
      deleteAccountUrl: brand.legal.deleteAccountUrl,
      supportEmail: brand.legal.supportEmail,
    },
    planNames: { ...(brand.planNames ?? {}) },
    realtimeHost: brand.domains.realtime,
  };
  if (!row) return out;
  if (row.key !== brand.id) log.warn({ active: row.key, built: brand.id }, 'config: the active brand row is not the brand this process was built for');
  const config = row.config;
  if (typeof config['appName'] === 'string' && config['appName'].length > 0) out.appName = config['appName'];
  const colors = config['colors'];
  const hex = /^#[0-9A-Fa-f]{6}$/;
  const themed = (value: unknown): value is { light: string; dark: string } =>
    typeof value === 'object' && value !== null && hex.test(String((value as Record<string, unknown>)['light'])) && hex.test(String((value as Record<string, unknown>)['dark']));
  if (typeof colors === 'object' && colors !== null) {
    const { brand: main, onBrand } = colors as Record<string, unknown>;
    if (themed(main) && themed(onBrand)) out.colors = { brand: main, onBrand };
  }
  const legal = config['legal'];
  if (typeof legal === 'object' && legal !== null) {
    for (const key of legalOverride) {
      const value = (legal as Record<string, unknown>)[key];
      if (typeof value === 'string' && value.length > 0) out.legal[key] = value;
    }
  }
  const planNames = config['planNames'];
  if (typeof planNames === 'object' && planNames !== null) {
    for (const [plan, names] of Object.entries(planNames as Record<string, unknown>)) {
      if (typeof names !== 'object' || names === null) continue;
      const kept: Partial<Record<Locale, string>> = {};
      for (const locale of locales) {
        const value = (names as Record<string, unknown>)[locale];
        if (typeof value === 'string' && value.length > 0) kept[locale] = value;
      }
      out.planNames[plan] = { ...out.planNames[plan], ...kept };
    }
  }
  return out;
}

function catalogLabel(strings: Readonly<Record<string, string>>, key: string, fallback: string): string {
  return strings[key] ?? fallback;
}

/**
 * The app's string overrides a store's build gets (`GET /v1/config`
 * `strings`), by resource name: the shared `app.<name>` override and, over
 * it, the store's own `app.<store>.<name>`; only resources that build has,
 * never a locked one, never one whose format no longer fits its default (a
 * row written by hand). A sentence with a number has its words for one under
 * `<name>__one`. Server texts never reach the app this way.
 */
export function appStrings(strings: Readonly<Record<string, string>>, store: AppStore): Record<string, string> {
  const catalogue = textCatalogue();
  const out: Record<string, string> = {};
  const pick = (name: string, key: string) => {
    const value = strings[key];
    if (value === undefined) return;
    const resolved = catalogue.resolve(key);
    if (!resolved || resolved.entry.locked || !resolved.entry.reaches.includes(store)) return;
    const source = appTexts[name];
    const defaultText = source ? (appTextDefault(source, store, 'en') ?? resolved.entry.defaults.en) : resolved.entry.defaults.en;
    if (overrideFits(value, defaultText, resolved.entry.max, resolved.entry.count !== null)) out[name] = value;
  };
  for (const key of Object.keys(strings)) {
    if (!key.startsWith('app.')) continue;
    const parts = key.split('.');
    if (parts.length === 2) pick(parts[1]!, key);
  }
  for (const key of Object.keys(strings)) {
    const parts = key.split('.');
    if (parts.length === 3 && parts[0] === 'app' && parts[1] === store) pick(parts[2]!, key);
  }
  return out;
}

/**
 * Decodes the snapshot's announcements; one whose stored values do not
 * parse (a row written by hand) is left out and logged, never failing the
 * load.
 */
export function liveAnnouncementsOf(rows: ConfigSnapshotRows['announcements'], log: FastifyBaseLogger): LiveAnnouncement[] {
  const out: LiveAnnouncement[] = [];
  for (const row of rows) {
    const kind = announcementKind.nameOrUndefined(row.kind);
    const texts = announcementTextsStoredSchema.safeParse(row.texts);
    const audience = announcementAudienceStoredSchema.safeParse(row.audience);
    const link = row.link === null ? null : campaignLinkSchema.safeParse(row.link);
    if (!kind || !texts.success || !audience.success || (link !== null && !link.success) || (row.store !== null && row.store !== 1 && row.store !== 2)) {
      log.warn({ announcementId: row.id }, 'config: an announcement whose stored values do not parse is left out');
      continue;
    }
    out.push({
      id: row.id,
      kind,
      store: row.store,
      texts: texts.data,
      link: link === null ? null : link.data,
      plans: audience.data.plans,
      minVersion: audience.data.minVersion,
      maxVersion: audience.data.maxVersion,
      places: kind === 'banner' ? audience.data.places : undefined,
      startsAtMs: row.startsAtMs,
      endsAtMs: row.endsAtMs,
      dismissible: row.dismissible,
    });
  }
  return out;
}

/**
 * The announcements a document carries: those of its store (or both) with
 * a title and a text in its locale, in the snapshot's order (newest start
 * first). One the contract does not accept is left out and logged.
 */
export function documentAnnouncements(live: readonly LiveAnnouncement[], store: AppStore, locale: Locale, log: FastifyBaseLogger): ConfigAnnouncement[] {
  const code = storeCodes.code(store);
  const out: ConfigAnnouncement[] = [];
  for (const a of live) {
    if (a.store !== null && a.store !== code) continue;
    const text = a.texts[locale];
    if (!text || text.title === '' || text.body === '') continue;
    const entry = configAnnouncementSchema.safeParse({
      id: a.id,
      kind: a.kind,
      title: text.title,
      body: text.body,
      ...(text.action ? { action: text.action } : {}),
      ...(a.link ? { link: a.link } : {}),
      startsAt: wireTime(a.startsAtMs),
      endsAt: wireTime(a.endsAtMs),
      dismissible: a.dismissible,
      plans: a.plans,
      ...(a.minVersion !== null ? { minVersion: a.minVersion } : {}),
      ...(a.maxVersion !== null ? { maxVersion: a.maxVersion } : {}),
      ...(a.places ? { places: a.places } : {}),
    });
    if (entry.success) out.push(entry.data);
    else log.warn({ announcementId: a.id, locale }, 'config: an announcement the document does not accept is left out');
  }
  return out;
}

/** A document's ETag: what it says, and what its readers go and fetch when it moves (the hosts of `GET /v1/origins`). */
function etagOf(document: Config, hosts: AppConfig['origins.hosts']): string {
  const said = JSON.stringify([{ ...document, v: 0 }, hosts]);
  return `"c-${createHash('sha256').update(said).digest('base64url').slice(0, 16)}"`;
}

export interface BuiltSnapshotInput {
  rows: ConfigSnapshotRows;
  version: number;
  /** The moment the rows are judged at (default: now). */
  nowMs?: number | undefined;
  brand: Brand;
  googleSignIn: boolean;
  log: FastifyBaseLogger;
  /** As {@link ConfigServiceOptions.gifAdapter}. */
  gifAdapter?: ((providers: Readonly<Record<string, unknown>>) => GifAdapter | null) | undefined;
}

/** Turns the loaded rows into a snapshot (pure; throws on an app_config value that does not parse). */
export function buildSnapshot({ rows: loaded, version, nowMs = Date.now(), brand, googleSignIn, log, gifAdapter }: BuiltSnapshotInput): ConfigSnapshot {
  const { rows: appConfig, ends, refused, nextEndMs } = rowsAt(loaded.appConfig, nowMs);
  const rows = { ...loaded, appConfig };
  const { config: app, unknown: unknownAll } = parseAppConfig(Object.entries(rows.appConfig).map(([key, value]) => ({ key, value })));
  // providers.<kind> (the panel's credentials) and providers.rtc are read by their own holders, the controls right here.
  const unknown = unknownAll.filter((key) => !key.startsWith('providers.') && controlOfKey(key) === null);
  const { values: controls } = readControls(rows.appConfig);
  if (refused.length > 0) log.warn({ controls: refused }, 'config: stored controls that do not fit are passed over (the app keeps its own)');
  const providers = Object.fromEntries(providerConfigKeys.filter((key) => rows.appConfig[key] !== undefined).map((key) => [key, rows.appConfig[key]]));
  // GIFs are offered while the switch is on and a provider is applied (its line credits it).
  const gifInUse = app['chat.gif'].enabled ? (gifAdapter?.(providers) ?? null) : null;
  const gif: Config['gif'] = gifInUse ? { enabled: true, attribution: GIF_ATTRIBUTION[gifInUse] } : { enabled: false };
  const effective = effectiveBrand(brand, rows.brand, log);
  const strings = mergeStrings(rows.strings, rows.brand?.id);
  // A brand of one country asks nobody for a country: such a field is off, whatever the catalogue says.
  const asksCountry = brand.countries?.length !== 1;
  const fields: FieldDefinition[] = rows.fields.map((f) => ({
    id: f.id,
    key: f.key,
    kind: fieldType.name(f.type),
    sort: f.sort,
    filterSlot: f.filterSlot,
    maxChoices: f.maxChoices,
    active: f.active && (asksCountry || fieldType.name(f.type) !== 'country'),
    required: f.required,
    public: f.public,
    filterable: f.filterable,
    premiumFilter: f.premiumFilter,
    sensitive: f.sensitive,
    discoveryColumn: f.discoveryColumn,
    numMin: f.numMin,
    numMax: f.numMax,
    unit: f.unit,
    purge: f.purge,
    i18n: f.i18n,
    options: (f.options ?? []).map((o) => ({ id: o.id, active: o.active !== false, i18n: o.i18n ?? {} })),
  }));
  const prompts: PromptDefinition[] = rows.prompts.map((p) => ({ id: p.id, voice: p.kind === 2, active: p.active, sort: p.sort, i18n: p.i18n }));
  const plans: PlanDefinition[] = rows.plans.map((p) => ({ ...p }));
  const ui = uiSettingsOf(app['ui.templates']);
  const bannedTerms = new BannedTerms(rows.bannedTerms);
  if (bannedTerms.invalid.length > 0) log.warn({ ids: bannedTerms.invalid }, 'config: banned terms skipped (pattern does not compile)');
  const announcements = liveAnnouncementsOf(rows.announcements, log);

  const documents = new Map<string, ConfigDocument>();
  const closedUntil = ends.get('app.closed')?.untilMs ?? null;
  for (const store of appStores) {
    const versions = app['app.min_version'][store === 'play' ? 'google_play' : 'cafe_bazaar'];
    for (const locale of locales) {
      const own = strings.get(locale) ?? {};
      const message = app['app.maintenance'].message[locale];
      const welcome = welcomeFor(brand.welcome, app['brand.welcome'], locale);
      const paused = pausedParts(controls, ends, own, locale);
      const document: Config = {
        v: version,
        appName: effective.appName,
        colors: effective.colors,
        legal: { ...effective.legal, versions: app['legal.versions'] },
        // Every plan but free, also those off sale: a person may hold one, and the app names it.
        planNames: Object.fromEntries(
          plans.filter((plan) => plan.key !== FREE_PLAN_KEY).map((plan) => [plan.key, planDisplayName(plan.key, plan.names, effective.planNames, locale)]),
        ),
        minVersion: { required: versions.required, recommended: versions.recommended },
        maintenance: { enabled: app['app.maintenance'].enabled, ...(message ? { message } : {}), ...(closedUntil !== null && { until: wireTime(closedUntil) }) },
        ...(paused.length > 0 && { paused }),
        auth: { otpLength: app['auth.otp'].length, methods: store === 'play' && googleSignIn ? ['phone', 'google'] : ['phone'] },
        catalog: {
          fields: fields
            .filter((f) => f.active)
            .map((f) => ({
              id: f.id,
              key: f.key,
              label: text(f.i18n, locale, f.key),
              kind: f.kind,
              ...(f.kind === 'single' || f.kind === 'multi'
                ? { options: f.options.filter((o) => o.active).map((o) => ({ id: o.id, label: text(o.i18n, locale, String(o.id)) })) }
                : {}),
              ...(f.kind === 'number' && f.numMin !== null && f.numMax !== null ? { min: f.numMin, max: f.numMax } : {}),
              ...(f.kind === 'number' && f.unit !== null ? { unit: f.unit } : {}),
              ...(f.kind === 'multi' && f.maxChoices !== null ? { maxChoices: f.maxChoices } : {}),
              private: !f.public,
              filterable: f.filterable,
              premium: f.filterable && f.premiumFilter,
              sensitive: f.sensitive,
              required: f.required,
            })),
          prompts: prompts.filter((p) => p.active).map((p) => ({ id: p.id, text: text(p.i18n, locale, ''), ...(p.voice ? { category: 'voice' } : {}) })),
          intentions: intention.names.map((key) => ({
            key,
            label: catalogLabel(own, `catalog.intention.${key}`, label(intentionLabels[key], locale, key)),
          })),
          reportReasons: reportReason.names.map((key) => ({
            key,
            label: catalogLabel(own, `catalog.report.${key}`, label(reportReasonLabels[key], locale, key)),
          })),
          deletionReasons: Object.keys(deletionReasonLabels).map((key) => ({
            key,
            label: catalogLabel(own, `catalog.deletion.${key}`, label(deletionReasonLabels[key], locale, key)),
          })),
          supportCategories: supportCategory.names.map((key) => ({
            key,
            label: catalogLabel(own, `catalog.support.${key}`, label(supportCategoryLabels[key], locale, key)),
          })),
        },
        limits: {
          photosMax: 9,
          photosMin: PHOTOS_MIN,
          promptsMax: 3,
          aboutMax: 500,
          messageMax: app['chat.max_body_chars'],
          commentMax: 300,
          quickPassMs: app['deck.quick_pass_ms'],
        },
        calls: app['calls.enabled'],
        strings: appStrings(own, store),
        ...(welcome ? { welcome } : {}),
        ui: { defaultTemplate: ui.defaultTemplate, templates: [...ui.templates] },
        announcements: documentAnnouncements(announcements, store, locale, log),
        referral: { enabled: app['referral.settings'].enabled },
        social: socialConfigOf(app['social.settings'], locale),
        gif,
        verification: { enabled: faceCheckOn({ app }) },
        // The same numbers for everyone: the app picks the phone's country.
        safety: app['safety.emergency'],
        hiddenContacts: { enabled: app['safety.hide'].enabled, perDay: app['safety.hide'].per_day, max: app['safety.hide'].max },
        profileLinks: { instagram: app['profile.links'].instagram, spotify: app['profile.links'].spotify },
        opener: {
          enabled: app['profile.opener'].enabled,
          maxLength: OPENER_MAX,
          ideas: app['profile.opener'].enabled ? app['profile.opener_ideas'].map((idea) => text(idea, locale, '')) : [],
        },
        profileVideo: { enabled: app['profile.video'].enabled, maxSeconds: app['profile.video'].maxSeconds },
        crashReports: { enabled: app['crash.reports'].enabled, perDay: app['crash.reports'].per_day },
        news: {
          enabled: app['news.settings'].enabled,
          checkMinutes: app['news.settings'].check_minutes,
          live: app['news.settings'].enabled && app['news.settings'].live,
        },
        seasons: configSeasons(app['app.seasons'], locale, zonedDate(nowMs)),
        poems: { daily: app['app.poems'].daily, couplet: app['app.poems'].couplet },
        controls: controlsForApp(controls),
      };
      // The document is what every client parses: refuse to serve one the contract does not accept.
      const checked = configSchema.parse(document);
      documents.set(documentKey(store, locale), { body: JSON.stringify(checked), etag: etagOf(checked, app['origins.hosts']), document: checked });
    }
  }

  return {
    version,
    // The storage pool is no part of what the apps read: its changes leave the documents' ETags as they are.
    fingerprint: createHash('sha256').update(JSON.stringify({ ...rows, storage: undefined })).update(effective.appName).digest('base64url').slice(0, 12),
    loadedAt: new Date(),
    app,
    controls,
    ends,
    unread: refused,
    nextEndMs,
    brand: effective,
    strings,
    fields,
    fieldsById: new Map(fields.map((f) => [f.id, f])),
    fieldsByKey: new Map(fields.map((f) => [f.key, f])),
    prompts,
    promptsById: new Map(prompts.map((p) => [p.id, p])),
    plans,
    bannedTerms,
    flags: rows.flags,
    flagsNeedPlan: rows.flags.some((flag) => !isServerFlag(flag.key) && flagNeedsPlan(flag)),
    storeProducts: rows.storeProducts,
    ui,
    documents,
    publicHash: createHash('sha256').update([...documents.values()].map(({ etag }) => etag).join()).digest('base64url').slice(0, 16),
    unknownKeys: unknown,
    providers,
    mediaCdn: mediaCdnOf(rows.appConfig[MEDIA_CDN_KEY]),
    mediaHomes: mediaHomesOf(rows.appConfig[MEDIA_HOMES_KEY]),
    providersHash: providersHash(providers),
    storage: storagePoolOf(rows.storage, log),
    announcements: new Map(announcements.map((a) => [a.id, a])),
  };
}

/** The photo minimum of discovery (`discovery_sync()` counts two approved photos). */
export { PHOTOS_MIN };

/** The longest one timer waits; a moment further away is waited for in steps. */
const TURN_WAIT_MS = 6 * 3_600_000;

export class ConfigService {
  private current: ConfigSnapshot | null = null;
  /** The rows `current` was built from: what goes back by itself is judged again without the database. */
  private rows: ConfigSnapshotRows | null = null;
  /** Fires when something set for a time goes back. */
  private turn: NodeJS.Timeout | null = null;
  private loading: Promise<void> | null = null;
  /** The one more load asked for while a load runs (it reads what was committed before the ask). */
  private queued: Promise<void> | null = null;
  private subscriber: Redis | null = null;
  private poll: NodeJS.Timeout | null = null;
  private retry: NodeJS.Timeout | null = null;
  private stopped = false;
  private failures = 0;
  private readonly publisher: ConfigPublisher;
  private readonly listeners: ((snapshot: ConfigSnapshot) => void)[] = [];
  private readonly options: ConfigServiceOptions;

  constructor(options: ConfigServiceOptions) {
    this.options = options;
    this.publisher = new ConfigPublisher(options);
  }

  /** The loaded snapshot; 503 until the first load succeeded. */
  get(): ConfigSnapshot {
    const snapshot = this.peek();
    if (snapshot === null) {
      throw new HttpProblem('service_unavailable', { detail: 'Configuration is not loaded yet.', headers: { 'retry-after': '5' } });
    }
    return snapshot;
  }

  /** The loaded snapshot as it counts now, null until the first load: what was set for a time that is over has gone back. */
  peek(): ConfigSnapshot | null {
    const end = this.current?.nextEndMs ?? null;
    if (end !== null && Date.now() >= end) this.goBack();
    return this.current;
  }

  /** Builds the snapshot anew from the rows in hand, some of whose time is over. No statement. */
  private goBack(): void {
    const { current, rows } = this;
    if (current === null || rows === null) return;
    try {
      this.adopt(this.build(rows, current.version), rows);
      this.options.log.info({ version: current.version }, 'config: something set for a time went back');
    } catch (error) {
      // The same rows built a snapshot before, so this does not happen; if it does, the rows are read again and nothing loops.
      this.current = { ...current, nextEndMs: null };
      this.options.log.error({ err: error }, 'config: what was set for a time did not go back; loading again');
      statementCounter.detached(() => void this.reload());
    }
  }

  private build(rows: ConfigSnapshotRows, version: number): ConfigSnapshot {
    const { brand, googleSignIn, log, gifAdapter } = this.options;
    return buildSnapshot({ rows, version, brand, googleSignIn: googleSignIn(), log, gifAdapter });
  }

  /** Makes `snapshot` the one every read sees, with the settings that follow it, until its next moment. */
  private adopt(snapshot: ConfigSnapshot, rows: ConfigSnapshotRows): void {
    this.current = snapshot;
    this.rows = rows;
    this.options.clientPolicy.set(clientPolicyFromConfig(snapshot.app, snapshot.ends.get('app.closed')?.untilMs));
    for (const listener of this.listeners) this.notify(listener, snapshot);
    this.waitForTurn();
  }

  private waitForTurn(): void {
    if (this.turn) clearTimeout(this.turn);
    this.turn = null;
    const at = this.current?.nextEndMs;
    if (this.stopped || at === null || at === undefined) return;
    this.turn = setTimeout(
      () => {
        this.turn = null;
        this.peek();
        if (this.turn === null) this.waitForTurn();
      },
      Math.min(TURN_WAIT_MS, Math.max(1, at - Date.now())),
    );
    this.turn.unref();
  }

  /** Called after every load (and now, when one is loaded): other in-memory settings follow the snapshot. */
  onLoad(listener: (snapshot: ConfigSnapshot) => void): void {
    this.listeners.push(listener);
    if (this.current) this.notify(listener, this.current);
  }

  private notify(listener: (snapshot: ConfigSnapshot) => void, snapshot: ConfigSnapshot): void {
    try {
      listener(snapshot);
    } catch (error) {
      this.options.log.error({ err: error }, 'config: a listener failed');
    }
  }

  /** Loads once (waiting at most `startTimeoutMs`), then follows `cfg:changed` and polls `cfg:v`. */
  async start(): Promise<void> {
    this.stopped = false;
    this.publisher.start();
    const first = this.reload();
    const timeoutMs = this.options.startTimeoutMs ?? 5_000;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([first, new Promise<void>((resolve) => (timer = setTimeout(resolve, timeoutMs)))]);
    clearTimeout(timer);
    this.listen();
    const pollMs = this.options.pollMs ?? 60_000;
    this.poll = setInterval(() => void this.checkVersion(), pollMs);
    this.poll.unref();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.poll) clearInterval(this.poll);
    if (this.retry) clearTimeout(this.retry);
    if (this.turn) clearTimeout(this.turn);
    this.publisher.stop();
    if (this.publisher.pending) {
      this.options.log.error('config: stopping with a saved change not yet announced; other processes load it at the next change or restart');
    }
    this.poll = null;
    this.retry = null;
    this.turn = null;
    const subscriber = this.subscriber;
    this.subscriber = null;
    if (subscriber) {
      // quit() on a connection that never came up would wait for it (offline queue): drop it instead.
      if (subscriber.status === 'ready') {
        await Promise.race([subscriber.quit().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 1_000).unref())]);
      }
      subscriber.disconnect();
    }
    await this.loading?.catch(() => undefined);
  }

  /**
   * After a save is committed: a new `cfg:v`, announced on `cfg:changed`, so
   * every process (this one too) loads the configuration again. When Valkey
   * does not take it, this process loads the saved value now (its documents
   * and ETags change at once) and the announcement is retried in the
   * background until it goes through; `cfg:v` then moves and the others
   * follow through the message or their poll. Never throws; false when the
   * announcement is still pending.
   */
  async announce(): Promise<boolean> {
    if (await this.publisher.announce()) return true;
    // Outside the request that saved: the load does not count against its statement budget.
    statementCounter.detached(() => void this.reload());
    return false;
  }

  /**
   * Loads a new snapshot. Asked for while a load runs (which may have read before the change that prompted the ask),
   * it resolves after the one more load that follows it; every ask during that load shares it.
   */
  reload(): Promise<void> {
    if (this.loading) {
      this.queued ??= this.loading.then(() => {
        this.queued = null;
        return this.stopped ? undefined : this.reload();
      });
      return this.queued;
    }
    this.loading = this.load()
      .then(() => {
        this.failures = 0;
      })
      .catch((error: unknown) => {
        this.failures += 1;
        this.options.log.error({ err: error, failures: this.failures }, 'config: load failed');
        this.scheduleRetry();
      })
      .finally(() => {
        this.loading = null;
      });
    return this.loading;
  }

  private scheduleRetry(): void {
    if (this.stopped || this.retry) return;
    const delay = Math.min(30_000, 500 * 2 ** Math.min(this.failures, 6));
    this.retry = setTimeout(() => {
      this.retry = null;
      void this.reload();
    }, delay);
    this.retry.unref();
  }

  private async readVersion(): Promise<number | null> {
    const { redis, keys } = this.options;
    if (redis.status !== 'ready') return null;
    const value = await redis.get(keys.configVersion());
    const version = value === null ? 0 : Number(value);
    return Number.isSafeInteger(version) && version >= 0 ? version : 0;
  }

  private async load(): Promise<void> {
    const { pool, redis, keys, log } = this.options;
    // The version is read before the rows: a save that lands in between is picked up by its message.
    let version: number;
    try {
      version = (await this.readVersion()) ?? this.current?.version ?? 0;
    } catch (error) {
      log.warn({ err: error }, 'config: cfg:v unreadable; keeping the last version');
      version = this.current?.version ?? 0;
    }
    const rows = await configSnapshot(pool);
    const snapshot = this.build(rows, version);
    this.adopt(snapshot, rows);
    // Whether the phones are to hear of this version; without a word every version counts as news to them.
    void noteConfigSeen(redis, keys, version, snapshot.publicHash).catch((error: unknown) => log.warn({ err: error, version }, 'config: what the phones read in this version was not noted'));
    if (snapshot.unknownKeys.length > 0) log.info({ keys: snapshot.unknownKeys }, 'config: app_config keys this build does not use');
    log.info({ version }, 'config: loaded');
  }

  private async checkVersion(): Promise<void> {
    try {
      const version = await this.readVersion();
      if (version !== null && version !== this.current?.version) await this.reload();
    } catch (error) {
      this.options.log.warn({ err: error }, 'config: cfg:v poll failed');
    }
  }

  private listen(): void {
    const { redis, keys, log } = this.options;
    // A connection of its own (subscriber mode), which waits for Valkey instead of failing fast.
    const subscriber = redis.duplicate({
      connectionName: 'api-cfg',
      lazyConnect: true,
      enableOfflineQueue: true,
      maxRetriesPerRequest: null,
      commandTimeout: undefined,
    });
    this.subscriber = subscriber;
    subscriber.on('error', (error: Error) => log.warn({ err: error }, 'config: subscriber connection error'));
    subscriber.on('message', (_channel: string, message: string) => {
      if (Number(message) !== this.current?.version) void this.reload();
    });
    // After a reconnect ioredis restores the subscription; a change missed meanwhile is caught here.
    subscriber.on('ready', () => void this.checkVersion());
    // Queued until the connection is up (lazy connect, offline queue).
    subscriber.subscribe(keys.configChannel()).catch((error: unknown) => {
      if (!this.stopped) log.warn({ err: error }, 'config: subscribe failed');
    });
  }
}

/** The store code of a store name (`play` 1, `bazaar` 2). */
export function storeCode(store: AppStore): number {
  return storeCodes.code(store);
}
