import {
  catalogOutrankedHolders,
  catalogPlan,
  catalogPlanArchive,
  catalogPlanCreate,
  catalogPlanForUpdate,
  catalogPlanHandOver,
  catalogPlanHoldersForUpdate,
  catalogPlanRanks,
  catalogPlanRef,
  catalogPlanUpdate,
  catalogPlans,
  catalogPlansFollow,
  catalogPlansForUpdate,
  catalogProduct,
  catalogProductCreate,
  catalogProductForUpdate,
  catalogProductSiblings,
  catalogProductUpdate,
  catalogProductsBesideForUpdate,
  catalogProductsUnmark,
  catalogProducts,
  catalogProductsCreate,
  catalogRankDependents,
  catalogRecomputeSubscriptions,
  type CatalogPlanPatch,
  type CatalogPlanRef,
  type CatalogPlanRow,
  type CatalogProductPatch,
  type CatalogProductRow,
  type PoolClient,
  type RankDependent,
} from '@app/db';
import {
  FREE_PLAN_KEY,
  adminPlanCreateSchema,
  adminPlanKeyParamsSchema,
  adminPlanListSchema,
  adminPlanRanksSchema,
  adminPlanSchema,
  adminPlanSuccessorSchema,
  adminPlanUpdateSchema,
  adminProductCreateSchema,
  adminProductIdParamsSchema,
  adminProductListQuerySchema,
  adminProductListSchema,
  adminProductSchema,
  adminProductUpdateSchema,
  appStores,
  badgeCode,
  planBadge,
  planFeatureCatalog,
  planFlags,
  planQuotas,
  planTakesAway,
  productBadge,
  productKind,
  store as storeCodes,
  walletItem,
  wireTime,
  type AdminPlan,
  type AdminProduct,
  type AdminProductItem,
  type AdminShop,
  type AppStore,
  type AdminFieldCode,
  type PlanFlag,
  type PlanGives,
  type PlanQuota,
} from '@app/shared';
import { StoreCatalog, planOnSale, type CatalogPlan } from '@app/shared/server';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { adminWrite, type AuditTrail } from '../admin/audit.js';
import { goesAlong, successorKey, successorProductIds, turnedAround, type FollowedPatch } from '../admin/catalogRules.js';
import { takeAdminLimit } from '../admin/limits.js';
import { dbErrorInfo } from '../lib/dbErrors.js';
import { adminConflict, fieldInvalid } from '../admin/problems.js';
import { HttpProblem } from '../lib/problem.js';

/**
 * Plans and store products in the admin panel: every field of a plan is
 * editable, plans are created here, and store products are managed per
 * store:
 *
 *   GET   /v1/admin/plans                        every plan by rank, and the switches and quotas the code knows
 *   GET   /v1/admin/plans/:key
 *   POST  /v1/admin/plans                        a new plan (neutral key, never reused)
 *   PATCH /v1/admin/plans/:key                   names, descriptions, rank, sort, on sale, badge, switches, quotas
 *   POST  /v1/admin/plans/:key/successor         a plan like it that gives something else, sold instead of it from now on
 *   POST  /v1/admin/plans/:key/archive           off sale for good (its products off); holders keep it
 *   POST  /v1/admin/plans/:key/unarchive         back, still off sale
 *   PUT   /v1/admin/plan-ranks                   the order of every plan but free: which is better, and how the app shows them
 *   GET   /v1/admin/store-products?store=
 *   POST  /v1/admin/store-products               a Play or Cafe Bazaar row: subscription or consumable
 *   PATCH /v1/admin/store-products/:id
 *   POST  /v1/admin/store-products/:id/activate|deactivate
 *
 * Reads need `billing.read`; writes the owner role with `billing.catalog`,
 * and a password or passkey given within the last ten minutes
 * (`app.requireFresh`). Reads go to the database (one statement), so
 * the panel sees its own write at once. Every write locks the rows it
 * changes (and reads its "before" after the lock is held), writes its audit
 * row (before/after) in its transaction, and then announces `cfg:changed`:
 * every API process loads the catalogue again from the database once (the
 * worker within seconds, on its next `cfg:v` look), so apps see the change
 * without a restart and their reads stay in memory. A change of ranks also
 * recomputes, in its transaction, the subscriptions rows of people holding
 * more than one plan in a store, and moves their entitlement versions.
 *
 * Nobody loses what they paid for: a plan that somebody paid for and has now
 * is never made smaller. A change that turns a switch off or lowers a quota
 * of it (or one that leaves a plan above it giving less than it, by the
 * order or by what that one gives, to somebody who holds both) is 409
 * `paid_holders` with their number, the latest end of what they paid and
 * what it would have taken. A raise applies at once, to everybody. For the
 * buyers to come there is the successor: a new plan with the same names and
 * prices, which waits off sale; the first product of it that is turned on
 * takes the old plan off sale in the same transaction, so there is always
 * something to buy. Whoever has the old plan keeps it, and the store goes on
 * renewing it: a renewal is applied by the product's row, whether it is sold
 * or not.
 *
 * Rules the code holds (the database holds the rest with its CHECKs):
 * - the free plan is everyone's baseline: its rank stays 0, it stays on,
 *   and it is never archived or sold; its switches and quotas are editable;
 * - a plan is never deleted; an archived plan is off sale, its products are
 *   turned off, and holders keep it while their subscription or grant lasts;
 * - the paywall opens on one plan: the badge `popular` leaves whichever had
 *   it in the same transaction, and an archived plan has none. A plan that
 *   waits shares it with the one it is sold instead of, and its name and
 *   texts until it has its own;
 * - of the products the app puts beside each other (the periods of a plan,
 *   the packs of a thing) one is chosen before anybody touches them: the
 *   badges `popular` and `best_value` leave whichever had one the same way;
 * - what a product grants (product id, base plan, plan, period, item,
 *   quantity) is fixed once a purchase names it; store and kind never
 *   change; rows of one product id in a store are of one kind and, for a
 *   subscription, of one plan;
 * - Play subscriptions carry a base plan; Cafe Bazaar rows never do, and
 *   Cafe Bazaar sells no weekly period.
 */

function invalid(pointer: string, code: AdminFieldCode, message: string): HttpProblem {
  return fieldInvalid(pointer, code, message);
}

function strings(texts: Readonly<Record<string, unknown>>): AdminPlan['names'] {
  const out: AdminPlan['names'] = {};
  for (const locale of ['fa', 'en', 'tr'] as const) {
    const value = texts[locale];
    if (typeof value === 'string' && value.length > 0) out[locale] = value;
  }
  return out;
}

function planView(row: CatalogPlanRow): AdminPlan {
  const badge = row.badge > 0 ? planBadge.nameOrUndefined(row.badge) : undefined;
  return {
    id: String(row.id),
    key: row.key,
    rank: row.rank,
    sort: row.sort,
    active: row.active,
    archivedAt: row.archivedAtMs === null ? null : wireTime(row.archivedAtMs),
    onSale: planOnSale(row),
    names: strings(row.names),
    descriptions: strings(row.descriptions),
    badge: badge && badge !== 'none' ? badge : null,
    features: planFlags(row.features),
    quotas: planQuotas(row.features),
    holders: { people: row.holders.people, paid: row.holders.paid, lastEndsAt: row.holders.lastEndsAtMs === null ? null : wireTime(row.holders.lastEndsAtMs) },
    replacedBy: row.replacedBy,
    updatedAt: wireTime(row.updatedAtMs),
  };
}

/** What the audit row keeps of a plan (no timestamps). */
function planAudit(row: CatalogPlanRow) {
  const view = planView(row);
  return {
    rank: view.rank,
    sort: view.sort,
    active: view.active,
    archived: view.archivedAt !== null,
    names: view.names,
    descriptions: view.descriptions,
    badge: view.badge,
    features: view.features,
    quotas: view.quotas,
  };
}

function productView(row: CatalogProductRow): AdminProduct {
  const badge = row.badge > 0 ? productBadge.nameOrUndefined(row.badge) : undefined;
  return {
    id: String(row.id),
    store: storeCodes.name(row.store) as AppStore,
    kind: productKind.name(row.kind),
    productId: row.productId,
    basePlanId: row.basePlanId,
    plan: row.planKey,
    period: row.period,
    item: walletItem.nameOrUndefined(row.item) ?? null,
    quantity: row.quantity,
    badge: badge && badge !== 'none' ? badge : null,
    sort: row.sort,
    active: row.active,
    listPrice: row.listPriceMinor === null || row.listCurrency === null ? null : { amountMinor: row.listPriceMinor, currency: row.listCurrency },
    shownPrice: row.shownPrice,
    hasPurchases: row.hasPurchases,
    updatedAt: wireTime(row.updatedAtMs),
  };
}

function productAudit(row: CatalogProductRow) {
  const { id: _id, updatedAt: _updatedAt, hasPurchases: _hasPurchases, shownPrice: _shownPrice, ...rest } = productView(row);
  return rest;
}

/**
 * What the app shows of these rows now, by the app's own catalogue: a store
 * this server cannot check purchases of (`connected` false) or with nothing
 * turned on shows its prices only (`GET /v1/store/products`).
 */
function shopsOf(rows: readonly CatalogProductRow[], stores: readonly AppStore[], connected: (store: AppStore) => boolean): { items: AdminProductItem[]; shops: AdminShop[] } {
  const plans = new Map<number, CatalogPlan>();
  for (const row of rows) {
    if (row.planId === null || row.planKey === null || plans.has(row.planId)) continue;
    const { planId: id, planKey: key, planActive, planArchivedAtMs: archivedAtMs } = row;
    plans.set(id, { id, key, rank: 0, sort: 0, active: planActive === true, archivedAtMs, badge: 0, names: {}, descriptions: {}, features: {} });
  }
  const catalog = new StoreCatalog(rows, [...plans.values()]);
  const idOf = (product: { productId: string; basePlanId?: string | null | undefined }) => `${product.productId} ${product.basePlanId ?? ''}`;
  const shown = new Map<AppStore, { state: AdminShop['state']; ids: Set<string> }>();
  const shops = stores.map((store): AdminShop => {
    const here = connected(store);
    const sold = here ? catalog.listing(store, 'fa') : { subscriptions: [], consumables: [] };
    const onSale = sold.subscriptions.length + sold.consumables.length > 0;
    const listing = onSale ? sold : catalog.preview(store, 'fa');
    const state = onSale ? 'sale' : listing ? 'preview' : 'empty';
    shown.set(store, { state, ids: new Set([...(listing?.subscriptions ?? []), ...(listing?.consumables ?? [])].map(idOf)) });
    return { store, connected: here, state };
  });
  const items = rows.map((row): AdminProductItem => {
    const view = productView(row);
    const shop = shown.get(view.store);
    return { ...view, inApp: shop && shop.state !== 'empty' && shop.ids.has(idOf(row)) ? shop.state : 'hidden' };
  });
  return { items, shops };
}

const isAppStore = (code: number): boolean => (appStores as readonly string[]).includes(storeCodes.nameOrUndefined(code) ?? '');

/** Turns the constraint a statement broke into the panel's answer; anything else goes on as it is. */
function constraintProblem(error: unknown): never {
  const info = dbErrorInfo(error);
  if (info?.code === '23505' && info.constraint === 'plans_rank_key') {
    throw adminConflict('rank_taken', 'Another plan holds this rank; reorder with PUT /v1/admin/plan-ranks.');
  }
  if (info?.code === '23505' && info.constraint === 'store_products_key') {
    throw adminConflict('product_exists', 'This store already has a row for this product id and base plan.');
  }
  if (info?.code === '23514') throw fieldInvalid('', 'catalog_rule', `The change breaks a rule of the catalogue (${info.constraint ?? 'check'}).`);
  throw error;
}

async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    return constraintProblem(error);
  }
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * A write that can change ranks takes people's advisory locks and a plan's
 * key lock; a purchase of someone it never saw that also replaces another
 * person's token can still cross it, and PostgreSQL then ends one of the two
 * with a deadlock: the write is run again (its body does nothing outside the
 * transaction).
 */
const RANK_WRITE = { retries: 2 } as const;

/** The refusal of a change that would take something from people who paid: for the plan itself, or for the plan `paidFor`, which the changed one counts instead of for whoever has both. */
function paidHolders(holders: { paid: number; lastEndsAtMs: number | null }, takesAway: readonly (PlanFlag | PlanQuota)[], paidFor?: string): HttpProblem {
  const said =
    paidFor === undefined
      ? 'People paid for this plan and have it now: nothing it gives them is taken away. Make a new plan to sell from now on.'
      : 'People paid for one plan and have another that ranks above it: they would get less than they paid for.';
  return adminConflict('paid_holders', said, {
    holders: holders.paid,
    lastEndsAt: holders.lastEndsAtMs === null ? null : wireTime(holders.lastEndsAtMs),
    takesAway: [...takesAway],
    ...(paidFor === undefined ? {} : { paidFor }),
  });
}

/** Catalogue changes one admin may make in an hour. */
const WRITES_PER_HOUR = 300;

export const adminCatalogRoutes: FastifyPluginAsyncZod = async (app) => {
  const read = app.requirePermission('billing.read');
  const write = [
    app.requirePermission('billing.catalog'),
    app.requireOwner,
    app.requireFresh,
    async (request: FastifyRequest) => {
      await takeAdminLimit(app, request, 'admin_catalog', WRITES_PER_HOUR);
    },
  ];
  const tags = ['admin'];

  /** The switches the whole app has turned off: a plan's own switch does nothing until they are on again. */
  function offInTheApp(): Set<PlanFlag> {
    const { 'calls.enabled': calls, 'chat.gif': gif } = app.cfg.get().app;
    const off = new Set<PlanFlag>();
    if (!calls.audio) off.add('audio_calls');
    if (!calls.video) off.add('video_calls');
    if (!gif.enabled) off.add('chat_gifs');
    return off;
  }

  /** After the commit: every process loads the catalogue again (this one too, by the same message). */
  async function announce(request: FastifyRequest): Promise<void> {
    if (!(await app.cfg.announce())) request.log.warn('catalog: saved; the announcement is retried in the background');
  }

  async function lockPlan(tx: PoolClient, key: string): Promise<CatalogPlanRow> {
    const row = await catalogPlanForUpdate(tx, key);
    if (!row) throw new HttpProblem('not_found', { detail: 'No such plan.' });
    return row;
  }

  async function reread(tx: PoolClient, key: string): Promise<CatalogPlanRow> {
    const row = await catalogPlan(tx, key);
    if (!row) throw new Error('catalog: the plan vanished inside its own transaction');
    return row;
  }

  /** Refuses to make a plan smaller while somebody who paid for it has it; a raise asks nothing (0 or 2 statements). */
  async function keepsPromises(tx: PoolClient, plan: CatalogPlanRow, before: PlanGives, after: PlanGives): Promise<void> {
    // Nobody pays for the free plan, and nobody holds it.
    if (plan.key === FREE_PLAN_KEY) return;
    const takesAway = planTakesAway(before, after);
    if (takesAway.length === 0) return;
    const holders = await catalogPlanHoldersForUpdate(tx, plan.id);
    if (holders.paid > 0) throw paidHolders(holders, takesAway);
  }

  /** Refuses new ranks, or a better plan made smaller (`gives`), when somebody who paid for one plan would get less through another one they have too (0 or 1 statement). */
  async function orderKeepsPromises(tx: PoolClient, plans: readonly CatalogPlanRow[], next: ReadonlyMap<number, number>, gives?: ReadonlyMap<number, PlanGives>): Promise<void> {
    const { pairs, takesAway } = turnedAround(
      plans.map((plan) => ({ id: plan.id, rank: plan.rank, features: planFlags(plan.features), quotas: planQuotas(plan.features) })),
      next,
      gives,
    );
    if (pairs.length === 0) return;
    const holders = await catalogOutrankedHolders(tx, pairs);
    if (holders.paid > 0) throw paidHolders(holders, takesAway, plans.find((plan) => plan.id === holders.plan)?.key);
  }

  /** Changes what goes along with a plan's change ({@link goesAlong}), each plan with an audit row of its own (0 or 1 statement). */
  async function changeAlong(tx: PoolClient, trail: AuditTrail, plans: readonly CatalogPlanRow[], plan: CatalogPlanRow, patch: FollowedPatch): Promise<void> {
    const along = goesAlong(plans, plan, patch);
    if (along.length === 0) return;
    await catalogPlansFollow(tx, along.map((other) => ({ id: other.plan.id, ...other.patch })));
    for (const other of along) {
      trail.record({
        action: 'plan.update',
        target: 'plan',
        targetId: other.plan.id,
        detail: { key: other.plan.key, follows: plan.key, changed: Object.keys(other.patch), before: planAudit(other.plan), after: planAudit({ ...other.plan, ...other.patch }) },
      });
    }
  }

  /** The first product of a waiting plan is on: the plan it is sold instead of goes off sale (archived, its products off). */
  async function handOver(tx: PoolClient, trail: AuditTrail, plan: { id: number; key: string }): Promise<void> {
    const { archived, deactivated } = await catalogPlanHandOver(tx, plan.id);
    for (const old of archived) {
      const products = deactivated.filter((product) => product.plan === old.key).map((product) => product.id);
      trail.record({ action: 'plan.archive', target: 'plan', targetId: old.id, detail: { key: old.key, reason: 'replaced', replacedBy: plan.key, deactivatedProducts: products } });
      for (const id of products) {
        trail.record({ action: 'product.deactivate', target: 'product', targetId: id, detail: { reason: 'plan_replaced', plan: old.key } });
      }
    }
  }

  /**
   * A change of ranks in the transaction, with what it moves: each person's
   * subscriptions row names the best plan they hold per store by the ranks
   * of the time it was computed, so the rows of people holding more than one
   * plan in a store are recomputed with the new ranks in the same
   * transaction. Answers the (person, store) pairs whose row changed: their
   * entitlement versions move after the commit ({@link entitlementsMoved}).
   */
  async function changeRanks(tx: PoolClient, change: () => Promise<unknown>): Promise<RankDependent[]> {
    const dependents = await catalogRankDependents(tx);
    await guarded(change);
    return dependents.length > 0 ? catalogRecomputeSubscriptions(tx, dependents) : [];
  }

  /** After the commit: the cached entitlements of the people whose plan moved are not used again (Valkey only). */
  async function entitlementsMoved(request: FastifyRequest, pairs: readonly RankDependent[]): Promise<void> {
    for (const userId of new Set(pairs.map((pair) => pair.userId))) {
      await app.store.entitlements.changed(request, userId, 0, { publish: false });
    }
    if (pairs.length > 0) request.log.info({ subscriptions: pairs.length }, 'catalog: subscriptions recomputed for the new plan ranks');
  }

  // ─── Plans ──────────────────────────────────────────────────────────────

  app.get(
    '/v1/admin/plans',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'Every plan, and the switches and quotas the code knows', response: { 200: adminPlanListSchema } },
    },
    async () => ({ items: (await catalogPlans(app.pg)).map(planView), catalog: planFeatureCatalog(offInTheApp()) }),
  );

  app.get(
    '/v1/admin/plans/:key',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'One plan', params: adminPlanKeyParamsSchema, response: { 200: adminPlanSchema } },
    },
    async (request) => {
      const row = await catalogPlan(app.pg, request.params.key);
      if (!row) throw new HttpProblem('not_found', { detail: 'No such plan.' });
      return planView(row);
    },
  );

  app.post(
    '/v1/admin/plans',
    {
      preHandler: write,
      // The locking read of every plan (2) when it is a copy of one or gets the mark, the plan, the reread, the mark taken from another, the audit rows.
      config: { pgBudget: 6 },
      schema: { tags, summary: 'Create a plan', body: adminPlanCreateSchema, response: { 201: adminPlanSchema } },
    },
    async (request, reply) => {
      const body = request.body;
      const row = await adminWrite(app, request, async (tx, trail) => {
        const plans = body.copyFrom === undefined && body.badge !== 'popular' ? [] : await catalogPlansForUpdate(tx);
        const source = body.copyFrom === undefined ? null : plans.find((plan) => plan.key === body.copyFrom);
        if (source === undefined) throw invalid('/copyFrom', 'unknown_plan', `No plan ${body.copyFrom} to copy from.`);
        const start: Record<string, number | boolean> = { ...planFlags(source?.features), ...planQuotas(source?.features) };
        const given = Object.entries({ ...body.features, ...body.quotas }).filter((entry): entry is [string, number | boolean] => entry[1] !== undefined);
        const features: Record<string, number | boolean> = { ...start, ...Object.fromEntries(given) };
        const id = await guarded(() =>
          catalogPlanCreate(tx, {
            key: body.key,
            // A copy gives what its source gives: it stands right above it, not above what gives more.
            ...(source && body.rank === undefined
              ? { rank: source.rank + 1, sort: body.sort ?? source.sort, makeRoom: true }
              : { rank: body.rank ?? null, sort: body.sort ?? null }),
            active: body.active ?? true,
            badge: body.badge === undefined ? 0 : badgeCode(body.badge),
            names: strings(body.names) as Record<string, string>,
            descriptions: strings(body.descriptions ?? {}) as Record<string, string>,
            features,
          }),
        );
        if (id === null) throw adminConflict('key_taken', 'A plan with this key exists (keys are never reused).');
        const created = await reread(tx, body.key);
        await changeAlong(tx, trail, plans, created, { badge: created.badge });
        trail.record({ action: 'plan.create', target: 'plan', targetId: id, detail: { key: body.key, after: planAudit(created), ...(body.copyFrom ? { copyFrom: body.copyFrom } : {}) } });
        return created;
      }, RANK_WRITE);
      await announce(request);
      request.log.info({ plan: row.key }, 'plan created');
      return reply.code(201).send(planView(row));
    },
  );

  app.patch(
    '/v1/admin/plans/:key',
    {
      preHandler: write,
      // The locking read (2), who holds it when something is taken away (2) or outranked (1), a rank change's
      // dependents and recompute (2), the update, the plans that change along, the reread, the audit rows.
      config: { pgBudget: 11 },
      schema: { tags, summary: 'Change a plan', params: adminPlanKeyParamsSchema, body: adminPlanUpdateSchema, response: { 200: adminPlanSchema } },
    },
    async (request) => {
      const body = request.body;
      const key = request.params.key;
      const { row, changed, recomputed } = await adminWrite(app, request, async (tx, trail) => {
        // Every plan is locked: a plan is weighed against the others, and some change along with it.
        const plans = await catalogPlansForUpdate(tx);
        const before = plans.find((plan) => plan.key === key);
        if (!before) throw new HttpProblem('not_found', { detail: 'No such plan.' });
        const free = before.key === FREE_PLAN_KEY;
        if (free && body.rank !== undefined) throw invalid('/rank', 'free_plan', 'The free plan is the baseline: its rank stays 0.');
        if (free && body.active === false) throw invalid('/active', 'free_plan', 'The free plan is always available.');
        if (before.archivedAtMs !== null && (body.active === true || body.badge === 'popular')) throw adminConflict('plan_archived', 'The plan is archived: bring it back first (unarchive).');

        const view = planView(before);
        const patch: CatalogPlanPatch = {};
        const fields: string[] = [];
        if (body.names !== undefined && !same(strings(body.names), view.names)) {
          patch.names = strings(body.names) as Record<string, string>;
          fields.push('names');
        }
        if (body.descriptions !== undefined && !same(strings(body.descriptions), view.descriptions)) {
          patch.descriptions = strings(body.descriptions) as Record<string, string>;
          fields.push('descriptions');
        }
        if (body.rank !== undefined && body.rank !== before.rank) {
          patch.rank = body.rank;
          fields.push('rank');
        }
        if (body.sort !== undefined && body.sort !== before.sort) {
          patch.sort = body.sort;
          fields.push('sort');
        }
        if (body.active !== undefined && body.active !== before.active) {
          patch.active = body.active;
          fields.push('active');
        }
        if (body.badge !== undefined && badgeCode(body.badge) !== before.badge) {
          patch.badge = badgeCode(body.badge);
          fields.push('badge');
        }
        const features: Record<string, number | boolean> = {};
        for (const [name, value] of Object.entries({ ...body.features, ...body.quotas })) {
          const current = (view.features as Record<string, boolean>)[name] ?? (view.quotas as Record<string, number>)[name];
          if (value !== undefined && value !== current) features[name] = value;
        }
        if (Object.keys(features).length > 0) {
          patch.features = features;
          fields.push(...Object.keys(features).map((name) => `features.${name}`));
        }
        if (fields.length === 0) {
          trail.unchanged();
          return { row: before, changed: false, recomputed: [] as RankDependent[] };
        }
        const next = { ...view.features, ...view.quotas, ...features };
        const gives: PlanGives = { features: planFlags(next), quotas: planQuotas(next) };
        await keepsPromises(tx, before, view, gives);
        await orderKeepsPromises(tx, plans, new Map([[before.id, patch.rank ?? before.rank]]), new Map([[before.id, gives]]));
        const update = () => catalogPlanUpdate(tx, before.id, patch);
        let recomputed: RankDependent[] = [];
        if (patch.rank !== undefined) recomputed = await changeRanks(tx, update);
        else await guarded(update);
        await changeAlong(tx, trail, plans, before, patch);
        const after = await reread(tx, key);
        trail.record({
          action: 'plan.update',
          target: 'plan',
          targetId: before.id,
          detail: { key, changed: fields, before: planAudit(before), after: planAudit(after), ...(patch.rank !== undefined ? { subscriptionsRecomputed: recomputed.length } : {}) },
        });
        return { row: after, changed: true, recomputed };
      }, RANK_WRITE);
      if (changed) await announce(request);
      await entitlementsMoved(request, recomputed);
      return planView(row);
    },
  );

  app.post(
    '/v1/admin/plans/:key/successor',
    {
      preHandler: write,
      // The locking read of every plan (2), the products, the plan, its products, the hand-over when nothing of the
      // old plan is sold, the reread, the audit rows; a plan that waits already: who holds it (2), the update, the reread, the audit row.
      config: { pgBudget: 8 },
      schema: {
        tags,
        summary: 'A new plan like this one, sold instead of it from now on (holders keep this one)',
        params: adminPlanKeyParamsSchema,
        body: adminPlanSuccessorSchema,
        response: { 200: adminPlanSchema, 201: adminPlanSchema },
      },
    },
    async (request, reply) => {
      const key = request.params.key;
      const given = Object.fromEntries(Object.entries({ ...request.body.features, ...request.body.quotas }).filter((entry): entry is [string, number | boolean] => entry[1] !== undefined));
      const { row, created, changed } = await adminWrite(app, request, async (tx, trail) => {
        const plans = await catalogPlansForUpdate(tx);
        const before = plans.find((plan) => plan.key === key);
        if (!before) throw new HttpProblem('not_found', { detail: 'No such plan.' });
        if (before.key === FREE_PLAN_KEY) throw adminConflict('free_plan_archive', 'The free plan is everyone’s baseline: it is changed, not replaced.');
        if (before.archivedAtMs !== null) throw adminConflict('plan_archived', 'The plan is archived: it is not sold any more, so there is nothing to sell instead of it.');
        if (plans.some((plan) => plan.replacedBy === key && plan.archivedAtMs === null)) {
          throw adminConflict('plan_not_sold', 'The plan waits to be sold itself: change it, nobody has it yet.');
        }

        const waiting = before.replacedBy === null ? undefined : plans.find((plan) => plan.key === before.replacedBy);
        if (waiting) {
          const view = planView(waiting);
          const values: Record<string, number | boolean> = { ...view.features, ...view.quotas };
          const next = { ...values, ...given };
          const features = Object.fromEntries(Object.entries(given).filter(([name, value]) => values[name] !== value));
          if (Object.keys(features).length === 0) {
            trail.unchanged();
            return { row: waiting, created: false, changed: false };
          }
          const gives: PlanGives = { features: planFlags(next), quotas: planQuotas(next) };
          await keepsPromises(tx, waiting, view, gives);
          await orderKeepsPromises(tx, plans, new Map(), new Map([[waiting.id, gives]]));
          await guarded(() => catalogPlanUpdate(tx, waiting.id, { features }));
          const after = await reread(tx, waiting.key);
          trail.record({
            action: 'plan.update',
            target: 'plan',
            targetId: waiting.id,
            detail: { key: waiting.key, replaces: key, changed: Object.keys(features).map((name) => `features.${name}`), before: planAudit(waiting), after: planAudit(after) },
          });
          return { row: after, created: false, changed: true };
        }

        const products = await catalogProducts(tx, null);
        const view = planView(before);
        const newKey = successorKey(key, new Set(plans.map((plan) => plan.key)));
        const id = await guarded(() =>
          // Right below the plan it is sold instead of.
          catalogPlanCreate(tx, {
            key: newKey,
            rank: before.rank,
            sort: before.sort,
            makeRoom: true,
            replaces: before.id,
            active: false,
            badge: before.badge,
            names: view.names as Record<string, string>,
            descriptions: view.descriptions as Record<string, string>,
            features: { ...view.features, ...view.quotas, ...given },
          }),
        );
        if (id === null) throw adminConflict('key_taken', 'A plan with this key was made meanwhile; try again.');

        // Its products: what the old plan sells or has a price for, off until each is made in the store's console.
        const copied = products.filter((product) => product.planId === before.id && isAppStore(product.store) && (product.active || product.listPriceMinor !== null));
        const copies: CatalogProductRow[] = [];
        for (const store of new Set(copied.map((product) => product.store))) {
          const mine = copied.filter((product) => product.store === store);
          const ids = successorProductIds(
            mine.map((product) => product.productId),
            key,
            newKey,
            new Set(products.filter((product) => product.store === store).map((product) => product.productId)),
          );
          for (const product of mine) {
            copies.push({ ...product, planId: id, planKey: newKey, productId: ids.get(product.productId)!, active: false, shownPrice: null, hasPurchases: false });
          }
        }
        const made = copies.length > 0 ? await guarded(() => catalogProductsCreate(tx, copies)) : [];

        // Nothing of the old plan can be bought now: there is nothing to keep on sale until the new one is.
        const sold = before.active && products.some((product) => product.planId === before.id && product.active);
        if (!sold) await handOver(tx, trail, { id, key: newKey });
        const after = await reread(tx, newKey);
        trail.record({ action: 'plan.create', target: 'plan', targetId: id, detail: { key: newKey, replaces: key, after: planAudit(after) } });
        copies.forEach((copy, index) => {
          trail.record({ action: 'product.create', target: 'product', targetId: made[index]!, detail: { copyOf: String(copy.id), after: productAudit(copy) } });
        });
        return { row: after, created: true, changed: true };
      }, RANK_WRITE);
      if (changed) await announce(request);
      if (created) request.log.info({ plan: row.key, replaces: key }, 'plan created to be sold instead of another');
      return reply.code(created ? 201 : 200).send(planView(row));
    },
  );

  for (const archive of [true, false]) {
    app.post(
      `/v1/admin/plans/:key/${archive ? 'archive' : 'unarchive'}`,
      {
        preHandler: write,
        config: { pgBudget: 5 },
        schema: {
          tags,
          summary: archive ? 'Take a plan off sale for good (holders keep it)' : 'Bring an archived plan back (still off sale)',
          params: adminPlanKeyParamsSchema,
          response: { 200: adminPlanSchema },
        },
      },
      async (request) => {
        const key = request.params.key;
        const { row, changed } = await adminWrite(app, request, async (tx, trail) => {
          const before = await lockPlan(tx, key);
          if (before.key === FREE_PLAN_KEY) throw adminConflict('free_plan_archive', 'The free plan is everyone’s baseline: it is never archived.');
          if ((before.archivedAtMs !== null) === archive) {
            trail.unchanged();
            return { row: before, changed: false };
          }
          const result = await guarded(() => catalogPlanArchive(tx, before.id, archive));
          const after = await reread(tx, key);
          trail.record({
            action: archive ? 'plan.archive' : 'plan.unarchive',
            target: 'plan',
            targetId: before.id,
            detail: { key, before: planAudit(before), after: planAudit(after), holders: before.holders.people, paidHolders: before.holders.paid, deactivatedProducts: result.deactivated },
          });
          for (const productId of result.deactivated) {
            trail.record({ action: 'product.deactivate', target: 'product', targetId: productId, detail: { reason: 'plan_archived', plan: key } });
          }
          return { row: after, changed: true };
        });
        if (changed) await announce(request);
        return planView(row);
      },
    );
  }

  app.put(
    '/v1/admin/plan-ranks',
    {
      preHandler: write,
      config: { pgBudget: 8 },
      schema: { tags, summary: 'The order of every plan but free, best last (the app shows them in it)', body: adminPlanRanksSchema, response: { 200: adminPlanListSchema } },
    },
    async (request) => {
      const order = request.body.order;
      const { rows, changed, recomputed } = await adminWrite(app, request, async (tx, trail) => {
        const plans = await catalogPlansForUpdate(tx);
        const others = plans.filter((p) => p.key !== FREE_PLAN_KEY);
        const byKey = new Map(others.map((p) => [p.key, p]));
        const listed = new Set(order);
        const unknown = order.filter((key) => !byKey.has(key));
        const missing = others.filter((p) => !listed.has(p.key)).map((p) => p.key);
        if (listed.size !== order.length || unknown.length > 0 || missing.length > 0) {
          const parts = [
            listed.size !== order.length ? 'a key is listed twice' : '',
            unknown.length > 0 ? `not a plan to order: ${unknown.join(', ')}` : '',
            missing.length > 0 ? `missing: ${missing.join(', ')}` : '',
          ].filter(Boolean);
          throw invalid('/order', 'not_every_plan', `List every plan but free exactly once (${parts.join('; ')}).`);
        }
        const ranks = order.map((key, index) => ({ id: byKey.get(key)!.id, rank: index + 1 }));
        const moved = ranks
          .filter((r) => {
            const was = others.find((p) => p.id === r.id);
            return was?.rank !== r.rank || was.sort !== r.rank;
          })
          .map((r) => r.id)
          .sort((a, b) => a - b);
        if (moved.length === 0) {
          trail.unchanged();
          return { rows: plans, changed: false, recomputed: [] as RankDependent[] };
        }
        await orderKeepsPromises(tx, plans, new Map(ranks.map((r) => [r.id, r.rank])));
        const recomputed = await changeRanks(tx, () => catalogPlanRanks(tx, ranks));
        const after = await catalogPlans(tx);
        trail.record({
          action: 'plan.reorder',
          target: 'plan',
          detail: {
            before: Object.fromEntries(others.map((p) => [p.key, p.rank])),
            after: Object.fromEntries(after.filter((p) => p.key !== FREE_PLAN_KEY).map((p) => [p.key, p.rank])),
            moved,
            subscriptionsRecomputed: recomputed.length,
          },
        });
        return { rows: after, changed: true, recomputed };
      }, RANK_WRITE);
      if (changed) await announce(request);
      await entitlementsMoved(request, recomputed);
      return { items: rows.map(planView), catalog: planFeatureCatalog(offInTheApp()) };
    },
  );

  // ─── Store products ─────────────────────────────────────────────────────

  async function lockProduct(tx: PoolClient, id: number): Promise<CatalogProductRow> {
    const row = await catalogProductForUpdate(tx, id);
    if (!row || !isAppStore(row.store)) throw new HttpProblem('not_found', { detail: 'No such product.' });
    return row;
  }

  async function rereadProduct(tx: PoolClient, id: number): Promise<CatalogProductRow> {
    const row = await catalogProduct(tx, id);
    if (!row) throw new Error('catalog: the product vanished inside its own transaction');
    return row;
  }

  /** A badge by which the app chooses one of the products beside each other before anybody touches them. */
  const choosesFirst = (badge: number): boolean => badge === badgeCode('popular') || badge === badgeCode('best_value');

  /** Of the products beside each other this one is chosen first now: whichever was before is not any more, each with an audit row of its own (0 or 1 statement). */
  async function chooseFirst(tx: PoolClient, trail: AuditTrail, beside: readonly CatalogProductRow[], id: number): Promise<void> {
    const before = beside.filter((product) => product.id !== id && choosesFirst(product.badge));
    if (before.length === 0) return;
    await catalogProductsUnmark(tx, before.map((product) => product.id));
    for (const product of before) {
      trail.record({
        action: 'product.update',
        target: 'product',
        targetId: product.id,
        detail: { changed: ['badge'], follows: id, before: productAudit(product), after: productAudit({ ...product, badge: badgeCode(null) }) },
      });
    }
  }

  /** The plan a subscription row names: it exists, is not free, and is not archived (`pointer` for the error). */
  async function salePlan(tx: PoolClient, key: string, pointer: string): Promise<CatalogPlanRef> {
    const plan = await catalogPlanRef(tx, key);
    if (!plan) throw invalid(pointer, 'unknown_plan', `No plan ${key}.`);
    if (plan.key === FREE_PLAN_KEY) throw invalid(pointer, 'free_plan', 'The free plan is not sold.');
    if (plan.archived) throw adminConflict('plan_not_sold', `Plan ${key} is archived: it is not sold.`);
    return plan;
  }

  /** Rows sharing (store, product id) are of one kind and, for subscriptions, one plan. */
  async function checkSiblings(tx: PoolClient, store: number, productId: string, kind: number, planId: number | null, self: number | null): Promise<void> {
    const siblings = (await catalogProductSiblings(tx, store, productId)).filter((s) => s.id !== self);
    if (siblings.some((s) => s.kind !== kind)) {
      throw invalid('/productId', 'other_kind', `This product id is a ${productKind.name(siblings[0]!.kind)} in this store.`);
    }
    if (kind === productKind.code('subscription') && siblings.some((s) => s.planId !== planId)) {
      throw invalid('/plan', 'other_plan', 'The base plans of one subscription product belong to one plan.');
    }
  }

  function checkStoreShape(store: AppStore, basePlanId: string | null, period: string | null, subscription: boolean): void {
    if (store === 'bazaar' && basePlanId !== null) throw invalid('/basePlanId', 'bazaar_base_plan', 'Cafe Bazaar has no base plans: one product id per period.');
    if (store === 'bazaar' && period === 'P1W') throw invalid('/period', 'bazaar_period', 'Cafe Bazaar sells no weekly subscription.');
    if (store === 'play' && subscription && basePlanId === null) throw invalid('/basePlanId', 'base_plan_required', 'A Play subscription names its base plan.');
  }

  app.get(
    '/v1/admin/store-products',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'Store products of one store or both', querystring: adminProductListQuerySchema, response: { 200: adminProductListSchema } },
    },
    async (request) => {
      const { store } = request.query;
      const rows = await catalogProducts(app.pg, store === undefined ? null : storeCodes.code(store));
      return shopsOf(
        rows.filter((row) => isAppStore(row.store)),
        store === undefined ? appStores : [store],
        (name) => app.store.verifiers[name] !== undefined,
      );
    },
  );

  app.post(
    '/v1/admin/store-products',
    {
      preHandler: write,
      // The plan, the rows of the same id, the product, the plan it takes over from, the ones beside it (2) and the mark one of them had, or the reread, the audit rows.
      config: { pgBudget: 8 },
      schema: { tags, summary: 'Create a store product', body: adminProductCreateSchema, response: { 201: adminProductSchema } },
    },
    async (request, reply) => {
      const body = request.body;
      const store = storeCodes.code(body.store);
      const subscription = body.kind === 'subscription';
      const row = await adminWrite(app, request, async (tx, trail) => {
        let plan: CatalogPlanRef | null = null;
        if (body.kind === 'subscription') {
          checkStoreShape(body.store, body.basePlanId ?? null, body.period, true);
          plan = await salePlan(tx, body.plan, '/plan');
        }
        const planId = plan?.id ?? null;
        const kind = productKind.code(body.kind);
        await checkSiblings(tx, store, body.productId, kind, planId, null);
        const id = await guarded(() =>
          catalogProductCreate(tx, {
            store,
            kind,
            planId,
            period: body.kind === 'subscription' ? body.period : null,
            item: body.kind === 'consumable' ? walletItem.code(body.item) : null,
            quantity: body.kind === 'consumable' ? body.quantity : null,
            productId: body.productId,
            basePlanId: body.kind === 'subscription' ? (body.basePlanId ?? null) : null,
            badge: body.badge === undefined ? 0 : badgeCode(body.badge),
            sort: body.sort ?? 0,
            active: body.active ?? false,
            listPriceMinor: body.listPrice?.amountMinor ?? null,
            listCurrency: body.listPrice?.currency ?? null,
          }),
        );
        if (id === null) throw adminConflict('product_exists', 'This store already has a row for this product id and base plan.');
        if (plan?.waiting && body.active === true) await handOver(tx, trail, plan);
        const beside = body.badge !== undefined && choosesFirst(badgeCode(body.badge)) ? await catalogProductsBesideForUpdate(tx, id) : null;
        if (beside) await chooseFirst(tx, trail, beside, id);
        const created = beside?.find((product) => product.id === id) ?? (await rereadProduct(tx, id));
        trail.record({ action: 'product.create', target: 'product', targetId: id, detail: { after: productAudit(created) } });
        return created;
      }, RANK_WRITE);
      await announce(request);
      request.log.info({ productRef: row.id, store: body.store, subscription }, 'store product created');
      return reply.code(201).send(productView(row));
    },
  );

  app.patch(
    '/v1/admin/store-products/:id',
    {
      preHandler: write,
      // The locking read, with the ones beside it when it is chosen first (2, and 2 more when it moves to others), the plan, the rows of the
      // same id, the update, the mark another one had, the plan it takes over from, the reread, the audit rows.
      config: { pgBudget: 11 },
      schema: { tags, summary: 'Change a store product', params: adminProductIdParamsSchema, body: adminProductUpdateSchema, response: { 200: adminProductSchema } },
    },
    async (request) => {
      const id = Number(request.params.id);
      const body = request.body;
      const { row, changed } = await adminWrite(app, request, async (tx, trail) => {
        // For a badge that chooses it first the ones beside it are locked too: of two chosen at once the later one takes it from the earlier.
        const beside = body.badge !== undefined && choosesFirst(badgeCode(body.badge)) ? await catalogProductsBesideForUpdate(tx, id) : null;
        const before = beside?.find((product) => product.id === id) ?? (await lockProduct(tx, id));
        const view = productView(before);
        const subscription = before.kind === productKind.code('subscription');
        if (subscription && (body.item !== undefined || body.quantity !== undefined)) {
          throw invalid(body.item !== undefined ? '/item' : '/quantity', 'not_a_consumable', 'A subscription grants a plan, not wallet items.');
        }
        if (!subscription && (body.plan !== undefined || body.period !== undefined || (body.basePlanId !== undefined && body.basePlanId !== null))) {
          const pointer = body.plan !== undefined ? '/plan' : body.period !== undefined ? '/period' : '/basePlanId';
          throw invalid(pointer, 'not_a_subscription', 'A consumable grants wallet items, not a plan.');
        }
        const patch: CatalogProductPatch = {};
        const fields: string[] = [];
        const grants: string[] = [];
        if (body.productId !== undefined && body.productId !== before.productId) {
          patch.productId = body.productId;
          grants.push('productId');
        }
        if (subscription && body.basePlanId !== undefined && body.basePlanId !== before.basePlanId) {
          patch.basePlanId = body.basePlanId;
          grants.push('basePlanId');
        }
        if (body.period !== undefined && body.period !== before.period) {
          patch.period = body.period;
          grants.push('period');
        }
        if (body.item !== undefined && walletItem.code(body.item) !== before.item) {
          patch.item = walletItem.code(body.item);
          grants.push('item');
        }
        if (body.quantity !== undefined && body.quantity !== before.quantity) {
          patch.quantity = body.quantity;
          grants.push('quantity');
        }
        let plan: CatalogPlanRef | null = null;
        if (body.plan !== undefined && body.plan !== before.planKey) {
          plan = await salePlan(tx, body.plan, '/plan');
          patch.planId = plan.id;
          grants.push('plan');
        }
        if (grants.length > 0 && before.hasPurchases) {
          throw adminConflict('product_locked', `Purchases name this product: what it grants is fixed (${grants.join(', ')}). Make a new product instead.`);
        }
        if (body.badge !== undefined && badgeCode(body.badge) !== before.badge) {
          patch.badge = badgeCode(body.badge);
          fields.push('badge');
        }
        if (body.sort !== undefined && body.sort !== before.sort) {
          patch.sort = body.sort;
          fields.push('sort');
        }
        if (body.listPrice !== undefined && !same(body.listPrice, view.listPrice)) {
          patch.listPrice = body.listPrice;
          fields.push('listPrice');
        }
        const activating = body.active === true && !before.active;
        if (body.active !== undefined && body.active !== before.active) {
          patch.active = body.active;
          fields.push('active');
        }
        fields.unshift(...grants);
        if (fields.length === 0) {
          trail.unchanged();
          return { row: before, changed: false };
        }
        const storeName = storeCodes.name(before.store) as AppStore;
        if (subscription) {
          checkStoreShape(storeName, patch.basePlanId !== undefined ? patch.basePlanId : before.basePlanId, patch.period ?? before.period, true);
          // Turning on a row whose plan is archived would sell it again.
          if (activating && !plan && before.planKey !== null) plan = await salePlan(tx, before.planKey, '/active');
        }
        if (patch.productId !== undefined || patch.planId !== undefined) {
          await checkSiblings(tx, before.store, patch.productId ?? before.productId, before.kind, patch.planId ?? before.planId, before.id);
        }
        await guarded(() => catalogProductUpdate(tx, id, patch));
        // Moved to another plan or thing by the same request, it stands beside others now.
        if (patch.badge !== undefined && beside) await chooseFirst(tx, trail, patch.planId === undefined && patch.item === undefined ? beside : await catalogProductsBesideForUpdate(tx, id), id);
        if (plan?.waiting && (patch.active ?? before.active)) await handOver(tx, trail, plan);
        const after = await rereadProduct(tx, id);
        trail.record({ action: 'product.update', target: 'product', targetId: id, detail: { changed: fields, before: productAudit(before), after: productAudit(after) } });
        return { row: after, changed: true };
      }, RANK_WRITE);
      if (changed) await announce(request);
      return productView(row);
    },
  );

  for (const active of [true, false]) {
    app.post(
      `/v1/admin/store-products/:id/${active ? 'activate' : 'deactivate'}`,
      {
        preHandler: write,
        config: { pgBudget: active ? 7 : 5 },
        schema: {
          tags,
          summary: active ? 'List a store product to apps' : 'Stop listing a store product',
          params: adminProductIdParamsSchema,
          response: { 200: adminProductSchema },
        },
      },
      async (request) => {
        const id = Number(request.params.id);
        const { row, changed } = await adminWrite(app, request, async (tx, trail) => {
          const before = await lockProduct(tx, id);
          if (before.active === active) {
            trail.unchanged();
            return { row: before, changed: false };
          }
          const plan = active && before.kind === productKind.code('subscription') && before.planKey !== null ? await salePlan(tx, before.planKey, '/active') : null;
          await guarded(() => catalogProductUpdate(tx, id, { active }));
          if (plan?.waiting) await handOver(tx, trail, plan);
          const after = await rereadProduct(tx, id);
          trail.record({ action: active ? 'product.activate' : 'product.deactivate', target: 'product', targetId: id, detail: { before: productAudit(before), after: productAudit(after) } });
          return { row: after, changed: true };
        }, RANK_WRITE);
        if (changed) await announce(request);
        return productView(row);
      },
    );
  }
};
