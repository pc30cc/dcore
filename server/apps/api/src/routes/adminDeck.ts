import { randomBytes } from 'node:crypto';
import { adminUserRefsByIds, configValueForUpdate, configValues, configValueSave, deckPreviewSubject } from '@app/db';
import {
  DECK_BOUNDS,
  DECK_PASS_RETURN_DEFAULT,
  DECK_PREVIEW_TOP,
  DECK_PREVIEW_TTL_SECONDS,
  DECK_PREVIEWS_PER_HOUR,
  DECK_QUALITY_PRIOR_DEFAULT,
  DECK_REFILL_DEFAULTS,
  DECK_TRIAL_FLAG,
  DECK_WEIGHT_DEFAULTS,
  adminDeckPreviewParamsSchema,
  adminDeckPreviewRequestSchema,
  adminDeckPreviewSchema,
  adminDeckPreviewStartedSchema,
  adminDeckSettingsSchema,
  adminDeckSettingsUpdateSchema,
  appConfigSchemas,
  deckWeightKeys,
  deckWeightsOf,
  wireTime,
  type AdminDeckPreview,
  type AdminDeckSettings,
  type AdminDeckSettingsUpdate,
  type AppConfig,
  type DeckPreviewParts,
  type DeckWeightSet,
} from '@app/shared';
import { deckPreviewStoredSchema, jobId, type DeckPreviewStoredEntry } from '@app/shared/server';
import type { FastifyInstance } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { actorOf, adminWrite } from '../admin/audit.js';
import { settingsVersion, stableJson } from '../admin/configRules.js';
import { fieldsInvalid } from '../admin/growth.js';
import { takeAdminLimit } from '../admin/limits.js';
import { adminConflict, adminForbidden } from '../admin/problems.js';
import { callerMay, readUserParam, userRefOf } from '../admin/refs.js';
import { HttpProblem } from '../lib/problem.js';

/**
 * The deck's settings and the preview of one person's deck:
 *
 *   GET  /v1/admin/deck                      config.read   weights, trial weights, refill, pass return, like-rate prior, the trial flag
 *   PUT  /v1/admin/deck                      config.write  { baseVersion, ... }: one config.update row per key changed
 *   POST /v1/admin/deck/preview              config.read + users.read: queues a dry run of the person's refill (audited, 30 an hour)
 *   GET  /v1/admin/deck/preview/{previewId}  config.read   the admin who asked only; 10 minutes
 *
 * The five keys belong to this page (`dedicatedConfigKeys`); a save is
 * announced after its commit, so new decks use it within seconds. The
 * preview runs the worker's own refill without its lock and writes nothing
 * but its result (people as raw ids in kv-cache, public ids on the wire).
 */

const KEYS = ['deck.pass_return_days', 'deck.quality_prior', 'deck.refill', 'deck.weights', 'deck.weights_trial'] as const;
type DeckKey = (typeof KEYS)[number];

const round2 = (n: number) => Math.round(n * 100) / 100;

function weightsWire(w: DeckWeightSet): DeckWeightSet {
  return Object.fromEntries(deckWeightKeys.map((k) => [k, round2(w[k])])) as DeckWeightSet;
}

function refillWire(r: AppConfig['deck.refill']) {
  return {
    queueSize: r.queue_size,
    refillBelow: r.refill_below,
    fetchLimit: r.fetch_limit,
    maxIdleDays: r.max_idle_days,
    idleSteps: [...r.idle_steps],
    likerChance: round2(r.liker_chance),
    dailyShowCap: r.daily_show_cap,
  };
}

/**
 * A key's value as the page and the worker read it: a weight set in full at the wire's precision (a stored set
 * without boost or shuffle holds their defaults), the refill with every field (a stored one without the liker
 * chance or the show cap holds their defaults), the like-rate prior's default without a row, anything else as
 * stored.
 */
function normalOf(key: DeckKey, value: unknown): unknown {
  if (key === 'deck.quality_prior') return value ?? DECK_QUALITY_PRIOR_DEFAULT;
  if (key === 'deck.refill') {
    const parsed = appConfigSchemas['deck.refill'].safeParse(value);
    return parsed.success ? parsed.data : (value ?? null);
  }
  if (key !== 'deck.weights' && key !== 'deck.weights_trial') return value ?? null;
  const parsed = appConfigSchemas['deck.weights'].safeParse(value);
  return parsed.success ? weightsWire(deckWeightsOf(parsed.data)) : (value ?? null);
}

/**
 * The page's version: over the normalised values of the five keys, the same on every path, so a save answers
 * the version a read right after it gives (stored rows of fewer weight keys included).
 */
function versionOf(values: Partial<Record<DeckKey, unknown>>): string {
  return settingsVersion(Object.fromEntries(KEYS.map((k) => [k, normalOf(k, values[k])])), 'deck');
}

function settingsOf(app: FastifyInstance, stored: Partial<Record<DeckKey, unknown>>): AdminDeckSettings {
  const fallback = app.cfg.get().app;
  const weights = appConfigSchemas['deck.weights'].safeParse(stored['deck.weights']);
  const trial = appConfigSchemas['deck.weights_trial'].safeParse(stored['deck.weights_trial']);
  const refill = appConfigSchemas['deck.refill'].safeParse(stored['deck.refill']);
  const pass = appConfigSchemas['deck.pass_return_days'].safeParse(stored['deck.pass_return_days']);
  const prior = appConfigSchemas['deck.quality_prior'].safeParse(stored['deck.quality_prior'] ?? DECK_QUALITY_PRIOR_DEFAULT);
  const flag = app.cfg.get().flags.find((f) => f.key === DECK_TRIAL_FLAG);
  return {
    version: versionOf(stored),
    weights: weightsWire(deckWeightsOf(weights.success ? weights.data : fallback['deck.weights'])),
    trialWeights: trial.success && trial.data !== null ? weightsWire(deckWeightsOf(trial.data)) : null,
    refill: refillWire(refill.success ? refill.data : fallback['deck.refill']),
    passReturnDays: pass.success ? pass.data : fallback['deck.pass_return_days'],
    qualityPrior: prior.success ? prior.data : fallback['deck.quality_prior'],
    defaults: {
      weights: { ...DECK_WEIGHT_DEFAULTS },
      refill: refillWire({ ...DECK_REFILL_DEFAULTS, idle_steps: [...DECK_REFILL_DEFAULTS.idle_steps] }),
      passReturnDays: DECK_PASS_RETURN_DEFAULT,
      qualityPrior: DECK_QUALITY_PRIOR_DEFAULT,
    },
    trialFlag: { key: DECK_TRIAL_FLAG, exists: flag !== undefined, enabled: flag?.enabled ?? false, percent: flag?.rolloutPct ?? 0 },
  };
}

/** The page's bounds (422 at the field), then the stored values of a save. */
function storedOf(body: AdminDeckSettingsUpdate): Record<DeckKey, unknown> {
  const problems: { pointer: string; code: string; message: string }[] = [];
  const bound = (pointer: string, value: number, range: { min: number; max: number }) => {
    if (!Number.isFinite(value) || value < range.min || value > range.max) problems.push({ pointer, code: 'out_of_range', message: `Use a number from ${range.min} to ${range.max}.` });
  };
  for (const key of deckWeightKeys) {
    bound(`/weights/${key}`, body.weights[key], DECK_BOUNDS.weight);
    if (body.trialWeights) bound(`/trialWeights/${key}`, body.trialWeights[key], DECK_BOUNDS.weight);
  }
  const r = body.refill;
  bound('/refill/queueSize', r.queueSize, DECK_BOUNDS.queueSize);
  bound('/refill/refillBelow', r.refillBelow, DECK_BOUNDS.refillBelow);
  bound('/refill/fetchLimit', r.fetchLimit, DECK_BOUNDS.fetchLimit);
  bound('/refill/maxIdleDays', r.maxIdleDays, DECK_BOUNDS.maxIdleDays);
  bound('/passReturnDays', body.passReturnDays, DECK_BOUNDS.passReturnDays);
  bound('/qualityPrior', body.qualityPrior, DECK_BOUNDS.qualityPrior);
  bound('/refill/likerChance', r.likerChance, DECK_BOUNDS.likerChance);
  if (r.dailyShowCap !== 0 && (r.dailyShowCap < DECK_BOUNDS.dailyShowCap.min || r.dailyShowCap > DECK_BOUNDS.dailyShowCap.max)) {
    problems.push({
      pointer: '/refill/dailyShowCap',
      code: 'out_of_range',
      message: `Use 0 (off) or a number from ${DECK_BOUNDS.dailyShowCap.min} to ${DECK_BOUNDS.dailyShowCap.max}.`,
    });
  }
  if (r.refillBelow >= r.queueSize) problems.push({ pointer: '/refill/refillBelow', code: 'refill_below', message: 'Must be below the cards kept ready.' });
  if (r.fetchLimit < r.queueSize) problems.push({ pointer: '/refill/fetchLimit', code: 'fetch_limit', message: 'Must be at least the cards kept ready.' });
  const steps = r.idleSteps;
  if (steps.length === 0 || steps.some((s, i) => s < 1 || s >= r.maxIdleDays || (i > 0 && s <= steps[i - 1]!))) {
    problems.push({ pointer: '/refill/idleSteps', code: 'steps_order', message: 'Steps go up and stay below "active within".' });
  }
  if (problems.length > 0) throw fieldsInvalid(problems);
  return {
    'deck.weights': weightsWire(body.weights),
    'deck.weights_trial': body.trialWeights ? weightsWire(body.trialWeights) : null,
    'deck.refill': {
      queue_size: r.queueSize,
      refill_below: r.refillBelow,
      fetch_limit: r.fetchLimit,
      max_idle_days: r.maxIdleDays,
      idle_steps: [...steps],
      liker_chance: round2(r.likerChance),
      daily_show_cap: r.dailyShowCap,
    },
    'deck.pass_return_days': body.passReturnDays,
    'deck.quality_prior': body.qualityPrior,
  };
}

const PREVIEW_ENTRY_OF = (app: FastifyInstance, refs: Map<string, Parameters<typeof userRefOf>[1]>) => (e: DeckPreviewStoredEntry, i: number) => {
  const ref = refs.get(e.u);
  if (!ref) return null;
  // The worker's distance term already follows the band (null when hidden); the score sent is the
  // sum of the parts sent, so the score minus the other parts tells nothing beyond them.
  const parts = Object.fromEntries(deckWeightKeys.map((k) => [k, k === 'dist' && e.parts[k] === null ? null : round2(e.parts[k] ?? 0)])) as DeckPreviewParts;
  let score = 0;
  for (const key of deckWeightKeys) score += parts[key] ?? 0;
  return { user: userRefOf(app, ref), rank: i + 1, score: round2(score), parts, giving: e.g === undefined ? null : round2(e.g / 1_000), distance: e.d, boosted: e.boosted };
};

export const adminDeckRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];
  const read = app.requirePermission('config.read');
  const write = app.requirePermission('config.write');

  app.get(
    '/v1/admin/deck',
    { preHandler: read, config: { pgBudget: 1 }, schema: { tags, summary: 'Deck weights, trial weights and refill', response: { 200: adminDeckSettingsSchema } } },
    async (_request, reply) => {
      const rows = await configValues(app.pg, KEYS);
      reply.header('cache-control', 'no-store');
      return settingsOf(app, Object.fromEntries(rows.map((r) => [r.key, r.value])));
    },
  );

  app.put(
    '/v1/admin/deck',
    {
      preHandler: write,
      // Five locked reads (one per key, in a fixed order), a write per key changed, the audit row.
      config: { pgBudget: 11 },
      schema: { tags, summary: 'Change the deck settings', body: adminDeckSettingsUpdateSchema, response: { 200: adminDeckSettingsSchema } },
    },
    async (request) => {
      const next = storedOf(request.body);
      const { changed, stored } = await adminWrite(app, request, async (tx, trail) => {
        const current: Partial<Record<DeckKey, unknown>> = {};
        const exists = new Set<DeckKey>();
        for (const key of KEYS) {
          const row = await configValueForUpdate(tx, key);
          if (row.exists) {
            current[key] = row.value;
            exists.add(key);
          }
        }
        if (versionOf(current) !== request.body.baseVersion) throw adminConflict('settings_changed', 'The deck settings were changed meanwhile; load them again.');
        // Keys compare as the version reads them, so equal weights write nothing.
        const keys = KEYS.filter((k) => stableJson(normalOf(k, current[k])) !== stableJson(normalOf(k, next[k])));
        if (keys.length === 0) {
          trail.unchanged();
          return { changed: false, stored: current };
        }
        for (const key of keys) {
          const saved = await configValueSave(tx, key, next[key], actorOf(request).adminId, exists.has(key));
          if (!saved) throw adminConflict('settings_changed', 'The deck settings were changed meanwhile; load them again.');
          trail.record({ action: 'config.update', target: 'config', detail: { key, before: current[key] ?? null, after: next[key] } });
        }
        // The rows as they now stand: the keys left alone keep their stored values.
        return { changed: true, stored: { ...current, ...Object.fromEntries(keys.map((k) => [k, next[k]])) } };
      });
      if (changed && !(await app.cfg.announce())) request.log.warn('deck settings: saved; the announcement is retried in the background');
      // What a read right after this one gives, version included.
      return settingsOf(app, stored);
    },
  );

  app.post(
    '/v1/admin/deck/preview',
    {
      preHandler: read,
      // The person, the audit row.
      config: { pgBudget: 2 },
      schema: { tags, summary: "Preview a person's deck under the current and proposed weights", body: adminDeckPreviewRequestSchema, response: { 202: adminDeckPreviewStartedSchema } },
    },
    async (request, reply) => {
      if (!callerMay(app, request, 'users.read')) throw adminForbidden('role', 'A deck preview shows people: it needs users.read too.', { permissions: ['users.read'] });
      // Every try counts against the limit, whatever it finds.
      await takeAdminLimit(app, request, 'deck-preview', DECK_PREVIEWS_PER_HOUR);
      const userId = readUserParam(app, request.body.user);
      const subject = await deckPreviewSubject(app.pg, userId);
      if (!subject || subject.status === 8) throw new HttpProblem('not_found', { detail: 'No such user.' });
      const adminId = actorOf(request).adminId ?? 0;
      const previewId = randomBytes(16).toString('base64url');
      await adminWrite(app, request, async (_tx, trail) => {
        trail.record({ action: 'deck.preview', target: 'user', targetId: userId, detail: { user: request.body.user, proposed: request.body.weights !== undefined } });
      });
      const expiresAtMs = Date.now() + DECK_PREVIEW_TTL_SECONDS * 1_000;
      try {
        await app.cache.set(app.keys.deckPreview(previewId), JSON.stringify({ status: 'pending', adminId, userId }), 'EX', DECK_PREVIEW_TTL_SECONDS);
        await app.jobs.add('deck', 'preview', jobId('preview', previewId), {
          previewId,
          userId,
          ...(subject.store !== null ? { store: subject.store } : {}),
          ...(request.body.weights ? { weights: request.body.weights } : {}),
        });
      } catch (error) {
        throw new HttpProblem('service_unavailable', { detail: 'The preview could not be started; try again.', headers: { 'retry-after': '10' }, cause: error });
      }
      return reply.code(202).send({ previewId, expiresAt: wireTime(expiresAtMs) });
    },
  );

  app.get(
    '/v1/admin/deck/preview/:previewId',
    {
      preHandler: read,
      // None while pending; the people's references once ready.
      config: { pgBudget: 1 },
      schema: { tags, summary: 'A deck preview', params: adminDeckPreviewParamsSchema, response: { 200: adminDeckPreviewSchema } },
    },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const raw = await app.cache.get(app.keys.deckPreview(request.params.previewId));
      const parsed = raw ? deckPreviewStoredSchema.safeParse(JSON.parse(raw)) : null;
      const doc = parsed?.success ? parsed.data : null;
      if (doc?.adminId !== (actorOf(request).adminId ?? 0)) throw new HttpProblem('not_found', { detail: 'No such preview.' });
      if (doc.status === 'pending') return { status: 'pending' } satisfies AdminDeckPreview;
      if (doc.status === 'failed') return { status: 'failed' } satisfies AdminDeckPreview;
      if (doc.status === 'not_eligible') return { status: 'not_eligible', reason: doc.reason } satisfies AdminDeckPreview;
      const ids = [...new Set([doc.userId, ...doc.current.map((e) => e.u), ...(doc.proposed ?? []).map((e) => e.u)])];
      const refs = new Map((await adminUserRefsByIds(app.pg, ids)).map((r) => [r.id, r]));
      const viewer = refs.get(doc.userId);
      if (!viewer) throw new HttpProblem('not_found', { detail: 'No such preview.' });
      const entryOf = PREVIEW_ENTRY_OF(app, refs);
      const list = (entries: DeckPreviewStoredEntry[]) =>
        entries
          .slice(0, DECK_PREVIEW_TOP)
          .map(entryOf)
          .filter((e): e is NonNullable<typeof e> => e !== null);
      return {
        status: 'ready' as const,
        viewer: userRefOf(app, viewer),
        store: doc.store,
        trial: doc.trial,
        pool: doc.pool,
        seenDropped: doc.seenDropped,
        filteredOut: doc.filteredOut,
        likersHidden: doc.likersHidden,
        capped: doc.capped,
        current: list(doc.current),
        proposed: doc.proposed ? list(doc.proposed) : null,
      };
    },
  );
};
