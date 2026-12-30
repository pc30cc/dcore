import { z } from 'zod';
import { many, maybeOne, one, query, sql, type SqlFragment } from '../query.js';
import { defineQuery } from './define.js';

/**
 * The admin panel's plans and store products (0007, 0022, 0024, 0105). Rare
 * writes and the panel's own reads, never on an app request path: apps read
 * the catalogue from the configuration snapshot in memory, which every
 * process loads again after the panel's `cfg:changed`.
 *
 * Codes as in 0007's and 0024's comments: store 1 Play, 2 Cafe Bazaar; kind
 * 1 subscription, 2 consumable; grant_item 1-4; badge 0-3. Times leave as
 * epoch milliseconds. Plan feature values are JSON numbers (quotas, -1
 * unlimited) or booleans (switches).
 */

/** The badge of the plan the paywall opens on (`popular`). */
const MARKED = 1;

const ms = (column: SqlFragment) => sql`(extract(epoch FROM ${column}) * 1000)::bigint`;
const epochMs = z.number().int();
const texts = z.record(z.string(), z.unknown());

export const catalogPlanRowSchema = z.object({
  id: z.number().int().positive(),
  key: z.string(),
  rank: z.number().int(),
  sort: z.number().int(),
  active: z.boolean(),
  archivedAtMs: epochMs.nullable(),
  badge: z.number().int(),
  names: texts,
  descriptions: texts,
  features: z.record(z.string(), z.union([z.number(), z.boolean()])),
  holders: z.object({
    /** People who have it now, each once: a purchase or a grant of theirs runs. */
    people: z.number().int().nonnegative(),
    /** Of them, the ones with a purchase that runs. */
    paid: z.number().int().nonnegative(),
    /** The latest end of those purchases. */
    lastEndsAtMs: epochMs.nullable(),
  }),
  /** The key of the plan sold instead of this one. */
  replacedBy: z.string().nullable(),
  updatedAtMs: epochMs,
});
export type CatalogPlanRow = z.infer<typeof catalogPlanRowSchema>;
export type CatalogPlanHolders = CatalogPlanRow['holders'];

/**
 * A purchase `pu` that somebody paid for and that gives its plan now, or
 * whose end the store has not told yet: a renewal is charged by the store
 * before the server hears of it, so a purchase that should have renewed
 * counts for three days past its end while its re-check is still due. One
 * hidden behind a better plan of the same person counts too: they paid for
 * it as it is. (`store_purchases_paid_idx`.)
 */
const paidNow = sql`pu.kind = 1 AND pu.state IN (2, 3, 4) AND pu.user_id IS NOT NULL AND pu.expires_at > now() - interval '3 days'
      AND (pu.expires_at > now() OR (pu.state <> 3 AND pu.next_check_at IS NOT NULL))`;
/** A grant `g` that gives its plan now. */
const givenNow = sql`g.revoked_at IS NULL AND g.starts_at <= now() AND g.ends_at > now()`;

const holdersOf = (plan: SqlFragment) => sql`(
    SELECT jsonb_build_object('people', count(DISTINCT h.user_id), 'paid', count(DISTINCT h.user_id) FILTER (WHERE h.paid),
                              'lastEndsAtMs', ${ms(sql`max(h.ends_at) FILTER (WHERE h.paid)`)})
      FROM (SELECT pu.user_id, pu.expires_at AS ends_at, true AS paid
              FROM store_products held JOIN store_purchases pu ON pu.product_ref = held.id
             WHERE held.plan_id = ${plan} AND ${paidNow}
             UNION ALL
            SELECT g.user_id, g.ends_at, false FROM entitlement_grants g WHERE g.plan_id = ${plan} AND ${givenNow}) h)`;

/** `p` is the plans row in the surrounding statement. */
const planView = sql`jsonb_build_object(
    'id', p.id, 'key', p.key, 'rank', p.rank, 'sort', p.sort, 'active', p.is_active,
    'archivedAtMs', ${ms(sql`p.archived_at`)}, 'badge', p.badge, 'names', p.names, 'descriptions', p.descriptions,
    'features', (SELECT coalesce(jsonb_object_agg(f.feature, f.value), '{}'::jsonb) FROM plan_features f WHERE f.plan_id = p.id),
    'holders', ${holdersOf(sql`p.id`)},
    'replacedBy', (SELECT r.key FROM plans r WHERE r.id = p.replaced_by),
    'updatedAtMs', ${ms(sql`p.updated_at`)})`;

/** Every plan, archived ones too, by rank. */
export const catalogPlans = defineQuery({ name: 'catalog.plans', statements: 1 }, async (db): Promise<CatalogPlanRow[]> => {
  const rows = await many<{ plan: unknown }>(db, sql`SELECT ${planView} AS plan FROM plans p ORDER BY p.rank, p.id`);
  return rows.map((row) => catalogPlanRowSchema.parse(row.plan));
});

/** One plan by key. */
export const catalogPlan = defineQuery({ name: 'catalog.plan', statements: 1 }, async (db, key: string): Promise<CatalogPlanRow | null> => {
  const row = await maybeOne<{ plan: unknown }>(db, sql`SELECT ${planView} AS plan FROM plans p WHERE p.key = ${key}`);
  return row ? catalogPlanRowSchema.parse(row.plan) : null;
});

/*
 * The locking reads: the row lock in a statement of its own, then the view
 * in the next one. A view read in the locking statement itself would be
 * stale after a wait for the lock: READ COMMITTED fetches the locked row
 * again, but the subqueries of the view (features, holders, hasPurchases) keep
 * the snapshot taken before the wait. The next statement takes a new one,
 * after the other transaction committed.
 *
 * Plans are locked FOR NO KEY UPDATE: two edits of the catalogue still wait
 * for each other, but a purchase or grant whose foreign key checks a plan
 * (FOR KEY SHARE) does not wait for an edit that changes no key. A product
 * is locked FOR UPDATE: it waits for a purchase that is writing the first
 * row naming it (FOR KEY SHARE), so its `hasPurchases` is read after it. An
 * edit that takes something away from a plan locks the plan's products the
 * same way before it counts who paid ({@link catalogPlanHoldersForUpdate}).
 */

/** One plan by key, its row locked FOR NO KEY UPDATE until the transaction ends; null when there is no such plan. */
export const catalogPlanForUpdate = defineQuery({ name: 'catalog.planForUpdate', statements: 2 }, async (tx, key: string): Promise<CatalogPlanRow | null> => {
  const locked = await maybeOne<{ id: number }>(tx, sql`SELECT p.id FROM plans p WHERE p.key = ${key} FOR NO KEY UPDATE`);
  if (!locked) return null;
  const row = await maybeOne<{ plan: unknown }>(tx, sql`SELECT ${planView} AS plan FROM plans p WHERE p.id = ${locked.id}`);
  return row ? catalogPlanRowSchema.parse(row.plan) : null;
});

/**
 * Who holds a plan, read with its products locked FOR UPDATE until the
 * transaction ends: a purchase of one that is being written is waited for
 * and counted, and no new one is written before the caller decided.
 */
export const catalogPlanHoldersForUpdate = defineQuery({ name: 'catalog.planHoldersForUpdate', statements: 2 }, async (tx, id: number): Promise<CatalogPlanHolders> => {
  await many(tx, sql`SELECT sp.id FROM store_products sp WHERE sp.plan_id = ${id}::smallint ORDER BY sp.id FOR UPDATE`);
  const row = await one<{ holders: unknown }>(tx, sql`SELECT ${holdersOf(sql`${id}::smallint`)} AS holders`);
  return catalogPlanRowSchema.shape.holders.parse(row.holders);
});

/** Two plans of which the first is going to outrank the second. */
export interface RankPair {
  upper: number;
  lower: number;
}

/**
 * The people who paid for a pair's lower plan and also have its upper one
 * (bought or given): the plan of the higher rank is the one that counts for
 * them, so they would stop getting what they paid for. Each once, with the
 * latest end of what they paid and the plan most of them paid for.
 */
export const catalogOutrankedHolders = defineQuery(
  { name: 'catalog.outrankedHolders', statements: 1 },
  async (tx, pairs: readonly RankPair[]): Promise<{ paid: number; lastEndsAtMs: number | null; plan: number | null }> => {
    const row = await one<{ paid: number; last_ends_ms: string | null; plan: number | null }>(
      tx,
      sql`SELECT count(DISTINCT pu.user_id)::integer AS paid, ${ms(sql`max(pu.expires_at)`)}::text AS last_ends_ms,
                 (mode() WITHIN GROUP (ORDER BY v.lower))::integer AS plan
            FROM jsonb_to_recordset(${JSON.stringify(pairs)}::jsonb) AS v(upper smallint, lower smallint)
            JOIN store_products held ON held.plan_id = v.lower
            JOIN store_purchases pu ON pu.product_ref = held.id
           WHERE ${paidNow}
             AND (EXISTS (SELECT 1 FROM entitlement_grants g WHERE g.user_id = pu.user_id AND g.plan_id = v.upper AND ${givenNow})
               OR EXISTS (SELECT 1 FROM store_purchases o JOIN store_products os ON os.id = o.product_ref
                           WHERE o.user_id = pu.user_id AND os.plan_id = v.upper AND o.kind = 1 AND o.state IN (2, 3, 4) AND o.expires_at > now()))`,
    );
    return { paid: Number(row.paid), lastEndsAtMs: row.last_ends_ms === null ? null : Number(row.last_ends_ms), plan: row.plan === null ? null : Number(row.plan) };
  },
);

/** Every plan by rank, every row locked FOR NO KEY UPDATE (in id order) until the transaction ends: for a change that is weighed against the other plans, or changes them too. */
export const catalogPlansForUpdate = defineQuery({ name: 'catalog.plansForUpdate', statements: 2 }, async (tx): Promise<CatalogPlanRow[]> => {
  await many(tx, sql`SELECT p.id FROM plans p ORDER BY p.id FOR NO KEY UPDATE`);
  const rows = await many<{ plan: unknown }>(tx, sql`SELECT ${planView} AS plan FROM plans p ORDER BY p.rank, p.id`);
  return rows.map((row) => catalogPlanRowSchema.parse(row.plan));
});

export interface CatalogPlanRef {
  id: number;
  key: string;
  archived: boolean;
  /** It waits to be sold instead of another plan ({@link catalogPlanHandOver}). */
  waiting: boolean;
}

/** A plan a product names, held FOR SHARE (an archive of it waits for this transaction, then also turns the product off). */
export const catalogPlanRef = defineQuery({ name: 'catalog.planRef', statements: 1 }, async (db, key: string): Promise<CatalogPlanRef | null> => {
  const row = await maybeOne<{ id: number; key: string; archived: boolean; waiting: boolean }>(
    db,
    sql`SELECT p.id::integer AS id, p.key, p.archived_at IS NOT NULL AS archived,
               EXISTS (SELECT 1 FROM plans o WHERE o.replaced_by = p.id AND o.archived_at IS NULL) AS waiting
          FROM plans p WHERE p.key = ${key} FOR SHARE OF p`,
  );
  return row ? { id: Number(row.id), key: row.key, archived: row.archived, waiting: row.waiting } : null;
});

export interface CatalogPlanInsert {
  key: string;
  /** null: above every plan. */
  rank: number | null;
  /** Its place in the app, the lower rank first among equals; null: the same as its rank. */
  sort: number | null;
  /** The plans from its rank up move one up for it; without it the rank has to be free. */
  makeRoom?: boolean | undefined;
  /** The plan right above it that it is sold instead of ({@link catalogPlanHandOver}). */
  replaces?: number | undefined;
  active: boolean;
  badge: number;
  names: Record<string, string>;
  descriptions: Record<string, string>;
  /** Every value the plan starts with (feature → number or boolean). */
  features: Record<string, number | boolean>;
}

/**
 * A new plan and its feature rows in one statement, the plans that make room
 * for it moved by one in the same: the order of the ones that were there
 * stays what it was, so nobody's best plan changes. Null when the key is
 * taken.
 */
export const catalogPlanCreate = defineQuery({ name: 'catalog.planCreate', statements: 1 }, async (tx, input: CatalogPlanInsert): Promise<number | null> => {
  const row = await maybeOne<{ id: number }>(
    tx,
    sql`WITH place AS (
          SELECT coalesce(${input.rank}::smallint, (coalesce(max(rank), 0) + 1)::smallint) AS rank FROM plans),
        p AS (
          INSERT INTO plans (rank, sort, is_active, key, names, descriptions, badge)
          SELECT place.rank, coalesce(${input.sort}::smallint, place.rank), ${input.active}::boolean, ${input.key}::text,
                 ${JSON.stringify(input.names)}::jsonb, ${JSON.stringify(input.descriptions)}::jsonb, ${input.badge}::smallint
            FROM place
          ON CONFLICT (key) DO NOTHING
          RETURNING id),
        f AS (
          INSERT INTO plan_features (plan_id, feature, value)
          SELECT p.id, e.key, e.value FROM p, jsonb_each(${JSON.stringify(input.features)}::jsonb) e),
        moved AS (
          UPDATE plans o
             SET rank = o.rank + 1, replaced_by = CASE WHEN o.id = ${orNull(input.replaces)}::smallint THEN p.id ELSE o.replaced_by END, updated_at = now()
            FROM p, place
           WHERE ${input.makeRoom === true}::boolean AND o.rank >= place.rank)
        SELECT id::integer AS id FROM p`,
  );
  return row ? Number(row.id) : null;
});

export interface CatalogPlanPatch {
  names?: Record<string, string> | undefined;
  descriptions?: Record<string, string> | undefined;
  rank?: number | undefined;
  sort?: number | undefined;
  active?: boolean | undefined;
  badge?: number | undefined;
  /** Merged into the plan's rows (each given feature is written). */
  features?: Record<string, number | boolean> | undefined;
}

const jsonOrNull = (value: unknown) => (value === undefined ? null : JSON.stringify(value));
const orNull = <T>(value: T | undefined): T | null => value ?? null;

/** Changes what `patch` gives (one statement); false when the plan is gone. A rank another plan holds fails at the end of the statement (plans_rank_key). */
export const catalogPlanUpdate = defineQuery({ name: 'catalog.planUpdate', statements: 1 }, async (tx, id: number, patch: CatalogPlanPatch): Promise<boolean> => {
  const rows = await many(
    tx,
    sql`WITH u AS (
          UPDATE plans
             SET names = coalesce(${jsonOrNull(patch.names)}::jsonb, names),
                 descriptions = coalesce(${jsonOrNull(patch.descriptions)}::jsonb, descriptions),
                 rank = coalesce(${orNull(patch.rank)}::smallint, rank),
                 sort = coalesce(${orNull(patch.sort)}::smallint, sort),
                 is_active = coalesce(${orNull(patch.active)}::boolean, is_active),
                 badge = coalesce(${orNull(patch.badge)}::smallint, badge),
                 updated_at = now()
           WHERE id = ${id}
           RETURNING id),
        f AS (
          INSERT INTO plan_features (plan_id, feature, value)
          SELECT u.id, e.key, e.value FROM u, jsonb_each(coalesce(${jsonOrNull(patch.features)}::jsonb, '{}'::jsonb)) e
          ON CONFLICT (plan_id, feature) DO UPDATE SET value = EXCLUDED.value)
        SELECT id FROM u`,
  );
  return rows.length === 1;
});

/** What a change of one plan changes in another: only its texts and its badge. */
export interface CatalogPlanFollow {
  names?: Record<string, string>;
  descriptions?: Record<string, string>;
  badge?: number;
}

/** Changes the plans that go along with another one's change, in the same transaction (one statement); what is not given stays. */
export const catalogPlansFollow = defineQuery({ name: 'catalog.plansFollow', statements: 1 }, async (tx, changes: readonly (CatalogPlanFollow & { id: number })[]): Promise<void> => {
  await many(
    tx,
    sql`UPDATE plans p
           SET names = coalesce(v.names, p.names), descriptions = coalesce(v.descriptions, p.descriptions),
               badge = coalesce(v.badge, p.badge), updated_at = now()
          FROM jsonb_to_recordset(${JSON.stringify(changes)}::jsonb) AS v(id smallint, names jsonb, descriptions jsonb, badge smallint)
         WHERE p.id = v.id`,
  );
});

/** A plan that is put away is not the one the paywall opens on any more, and does not become it again by coming back; its other badges stay. */
const withoutTheMark = sql`CASE badge WHEN ${MARKED}::smallint THEN 0::smallint ELSE badge END`;

/**
 * The moment a waiting plan starts to sell (its first product was turned
 * on): the plans it is sold instead of are archived with their products off,
 * and it goes on sale itself. Nothing when no plan waits for it. Answers
 * what it archived and which products it turned off.
 */
export const catalogPlanHandOver = defineQuery(
  { name: 'catalog.planHandOver', statements: 1 },
  async (tx, id: number): Promise<{ archived: { id: number; key: string }[]; deactivated: { id: number; plan: string }[] }> => {
    const row = await one<{ archived: { id: number; key: string }[]; deactivated: { id: number; plan: string }[] }>(
      tx,
      sql`WITH o AS (
            UPDATE plans SET archived_at = now(), is_active = false, badge = ${withoutTheMark}, updated_at = now()
             WHERE replaced_by = ${id}::smallint AND archived_at IS NULL
             RETURNING id, key),
          s AS (
            UPDATE plans SET is_active = true, updated_at = now()
             WHERE id = ${id}::smallint AND NOT is_active AND archived_at IS NULL AND EXISTS (SELECT 1 FROM o)),
          d AS (
            UPDATE store_products sp SET is_active = false, updated_at = now()
              FROM o WHERE sp.plan_id = o.id AND sp.is_active
            RETURNING sp.id, o.key)
          SELECT coalesce((SELECT jsonb_agg(jsonb_build_object('id', o.id, 'key', o.key) ORDER BY o.id) FROM o), '[]'::jsonb) AS archived,
                 coalesce((SELECT jsonb_agg(jsonb_build_object('id', d.id, 'plan', d.key) ORDER BY d.id) FROM d), '[]'::jsonb) AS deactivated`,
    );
    return row;
  },
);

/**
 * Archives a plan (off sale for good: is_active false, archived_at now, and
 * every active product of it turned off; a plan it was going to be sold
 * instead of no longer waits for it) or brings it back (archived_at cleared,
 * still inactive, and no longer replaced by another). The free plan is never
 * archived (CHECK plans_archived). Answers the products it turned off.
 */
export const catalogPlanArchive = defineQuery(
  { name: 'catalog.planArchive', statements: 1 },
  async (tx, id: number, archive: boolean): Promise<{ found: boolean; deactivated: number[] }> => {
    const row = await one<{ found: boolean; deactivated: number[] }>(
      tx,
      sql`WITH p AS (
            UPDATE plans
               SET archived_at = CASE WHEN ${archive}::boolean THEN now() END, is_active = false, badge = ${withoutTheMark},
                   replaced_by = CASE WHEN ${archive}::boolean THEN replaced_by END, updated_at = now()
             WHERE id = ${id}
             RETURNING id),
          w AS (
            UPDATE plans o SET replaced_by = NULL, updated_at = now()
              FROM p
             WHERE ${archive}::boolean AND o.replaced_by = p.id AND o.archived_at IS NULL),
          d AS (
            UPDATE store_products sp SET is_active = false, updated_at = now()
              FROM p
             WHERE ${archive}::boolean AND sp.plan_id = p.id AND sp.is_active
            RETURNING sp.id)
          SELECT EXISTS (SELECT 1 FROM p) AS found,
                 coalesce((SELECT array_agg(d.id::integer ORDER BY d.id) FROM d), '{}') AS deactivated`,
    );
    return { found: row.found, deactivated: row.deactivated.map(Number) };
  },
);

/**
 * New ranks in one statement (plans_rank_key is checked at its end, so ranks
 * can swap); the app shows the plans in the same order. Answers the ids that
 * moved.
 */
export const catalogPlanRanks = defineQuery(
  { name: 'catalog.planRanks', statements: 1 },
  async (tx, ranks: readonly { id: number; rank: number }[]): Promise<number[]> => {
    const rows = await many<{ id: number }>(
      tx,
      sql`UPDATE plans p SET rank = v.rank, sort = v.rank, updated_at = now()
            FROM jsonb_to_recordset(${JSON.stringify(ranks)}::jsonb) AS v(id smallint, rank smallint)
           WHERE p.id = v.id AND (p.rank <> v.rank OR p.sort <> v.rank)
          RETURNING p.id::integer AS id`,
    );
    return rows.map((row) => Number(row.id)).sort((a, b) => a - b);
  },
);

export interface RankDependent {
  userId: string;
  /** 0: admin grants, else the store. */
  store: number;
}

/**
 * The (person, store) pairs whose subscriptions row a change of plan ranks
 * can move: more than one live counted purchase (store 1-3) or grant
 * (store 0) of different plans, which is when subscription_recompute() had a
 * choice to make by rank. Each person's advisory lock (the one
 * subscription_recompute() and store_purchase_apply() take) is taken here,
 * in person order and before the ranks change: the recompute after the
 * change then waits for no purchase of theirs, and no purchase of theirs is
 * left waiting on a plan row the change locks while holding that lock.
 *
 * Run in the rank change's transaction, after the plans are locked. A scan
 * of the live purchases and grants: rank changes are rare admin writes.
 */
export const catalogRankDependents = defineQuery({ name: 'catalog.rankDependents', statements: 1 }, async (tx): Promise<RankDependent[]> => {
  const rows = await many<{ user_id: string; store: number }>(
    tx,
    sql`WITH d AS MATERIALIZED (
          SELECT x.user_id, x.store FROM (
            SELECT p.user_id, p.store
              FROM store_purchases p
              JOIN store_products sp ON sp.id = p.product_ref
             WHERE p.user_id IS NOT NULL AND p.kind = 1 AND p.state IN (2, 3, 4) AND p.expires_at > now() AND sp.plan_id IS NOT NULL
             GROUP BY p.user_id, p.store
            HAVING count(DISTINCT sp.plan_id) > 1
            UNION ALL
            SELECT g.user_id, 0::smallint
              FROM entitlement_grants g
             WHERE g.revoked_at IS NULL AND g.starts_at <= now() AND g.ends_at > now()
             GROUP BY g.user_id
            HAVING count(DISTINCT g.plan_id) > 1) x
           ORDER BY x.user_id, x.store)
        SELECT d.user_id::text AS user_id, d.store::integer AS store, pg_advisory_xact_lock(1937008737, hashtext(d.user_id::text)) AS locked
          FROM d`,
  );
  return rows.map((row) => ({ userId: row.user_id, store: Number(row.store) }));
});

/** subscription_recompute() of each pair, after the ranks changed (one statement); answers the pairs whose row changed. */
export const catalogRecomputeSubscriptions = defineQuery(
  { name: 'catalog.recomputeSubscriptions', statements: 1 },
  async (tx, pairs: readonly RankDependent[]): Promise<RankDependent[]> => {
    const rows = await many<{ user_id: string; store: number }>(
      tx,
      sql`SELECT r."userId"::text AS user_id, r.store::integer AS store
            FROM jsonb_to_recordset(${JSON.stringify(pairs)}::jsonb) AS r("userId" bigint, store smallint)
           WHERE subscription_recompute(r."userId", r.store)`,
    );
    return rows.map((row) => ({ userId: row.user_id, store: Number(row.store) }));
  },
);

// ─── Store products ───────────────────────────────────────────────────────

export const catalogProductRowSchema = z.object({
  id: z.number().int().positive(),
  store: z.number().int(),
  kind: z.number().int(),
  planId: z.number().int().nullable(),
  planKey: z.string().nullable(),
  /** The plan's own state (null for a consumable): a row of a plan that is not on sale is not listed. */
  planActive: z.boolean().nullable(),
  planArchivedAtMs: epochMs.nullable(),
  period: z.string().nullable(),
  item: z.number().int().nullable(),
  quantity: z.number().int().nullable(),
  productId: z.string(),
  basePlanId: z.string().nullable(),
  badge: z.number().int(),
  sort: z.number().int(),
  active: z.boolean(),
  listPriceMinor: z.number().int().nonnegative().nullable(),
  listCurrency: z.string().nullable(),
  /** The price the store showed at the newest purchase, when it was made after the list price was last changed. */
  shownPrice: z.object({ amountMinor: z.number().int().positive(), currency: z.string() }).nullable(),
  /** A purchase names the row (store_purchases_product_idx). */
  hasPurchases: z.boolean(),
  updatedAtMs: epochMs,
});
export type CatalogProductRow = z.infer<typeof catalogProductRowSchema>;

/** `sp` is the store_products row in the surrounding statement. */
const productView = sql`jsonb_build_object(
    'id', sp.id, 'store', sp.store, 'kind', sp.kind, 'planId', sp.plan_id,
    'planKey', (SELECT p.key FROM plans p WHERE p.id = sp.plan_id),
    'planActive', (SELECT p.is_active FROM plans p WHERE p.id = sp.plan_id),
    'planArchivedAtMs', (SELECT ${ms(sql`p.archived_at`)} FROM plans p WHERE p.id = sp.plan_id),
    'period', sp.period, 'item', sp.grant_item, 'quantity', sp.grant_qty, 'productId', sp.product_id, 'basePlanId', sp.base_plan_id,
    'badge', sp.badge, 'sort', sp.sort, 'active', sp.is_active, 'listPriceMinor', sp.list_price_minor, 'listCurrency', sp.list_currency,
    'shownPrice', (SELECT CASE WHEN x.purchased_at >= coalesce(sp.list_price_at, '-infinity')
                               THEN jsonb_build_object('amountMinor', x.shown_price_minor, 'currency', x.shown_currency) END
                     FROM (SELECT pu.purchased_at, pu.shown_price_minor, pu.shown_currency FROM store_purchases pu
                            WHERE pu.product_ref = sp.id AND pu.shown_price_minor IS NOT NULL
                            ORDER BY pu.id DESC LIMIT 1) x),
    'hasPurchases', EXISTS (SELECT 1 FROM store_purchases pu WHERE pu.product_ref = sp.id),
    'updatedAtMs', ${ms(sql`sp.updated_at`)})`;

/** Every product of a store (every store when null), by store, sort and id. */
export const catalogProducts = defineQuery({ name: 'catalog.products', statements: 1 }, async (db, store: number | null): Promise<CatalogProductRow[]> => {
  const rows = await many<{ product: unknown }>(
    db,
    sql`SELECT ${productView} AS product FROM store_products sp
         WHERE ${store}::smallint IS NULL OR sp.store = ${store}::smallint
         ORDER BY sp.store, sp.sort, sp.id`,
  );
  return rows.map((row) => catalogProductRowSchema.parse(row.product));
});

/** One product. */
export const catalogProduct = defineQuery({ name: 'catalog.product', statements: 1 }, async (db, id: number): Promise<CatalogProductRow | null> => {
  const row = await maybeOne<{ product: unknown }>(db, sql`SELECT ${productView} AS product FROM store_products sp WHERE sp.id = ${id}`);
  return row ? catalogProductRowSchema.parse(row.product) : null;
});

/** One product, its row locked FOR UPDATE until the transaction ends (see the locking reads above); null when there is none. */
export const catalogProductForUpdate = defineQuery({ name: 'catalog.productForUpdate', statements: 2 }, async (tx, id: number): Promise<CatalogProductRow | null> => {
  const locked = await maybeOne<{ id: number }>(tx, sql`SELECT sp.id FROM store_products sp WHERE sp.id = ${id} FOR UPDATE`);
  if (!locked) return null;
  const row = await maybeOne<{ product: unknown }>(tx, sql`SELECT ${productView} AS product FROM store_products sp WHERE sp.id = ${id}`);
  return row ? catalogProductRowSchema.parse(row.product) : null;
});

/**
 * A product with the ones the app puts beside it to choose from (the periods
 * of its plan, the packs of its thing, in its store), every row locked FOR
 * UPDATE (in id order) until the transaction ends.
 */
export const catalogProductsBesideForUpdate = defineQuery({ name: 'catalog.productsBesideForUpdate', statements: 2 }, async (tx, id: number): Promise<CatalogProductRow[]> => {
  const beside = sql`JOIN store_products me ON me.id = ${id} AND sp.store = me.store AND sp.kind = me.kind
                      AND sp.plan_id IS NOT DISTINCT FROM me.plan_id AND sp.grant_item IS NOT DISTINCT FROM me.grant_item`;
  await many(tx, sql`SELECT sp.id FROM store_products sp ${beside} ORDER BY sp.id FOR UPDATE OF sp`);
  const rows = await many<{ product: unknown }>(tx, sql`SELECT ${productView} AS product FROM store_products sp ${beside} ORDER BY sp.id`);
  return rows.map((row) => catalogProductRowSchema.parse(row.product));
});

/** Takes the badge from these products. */
export const catalogProductsUnmark = defineQuery({ name: 'catalog.productsUnmark', statements: 1 }, async (tx, ids: readonly number[]): Promise<void> => {
  await query(tx, sql`UPDATE store_products SET badge = 0, updated_at = now() WHERE id = ANY(${[...ids]}::smallint[])`);
});

export interface CatalogProductSibling {
  id: number;
  kind: number;
  planId: number | null;
}

/** The rows of one product id in one store (Play: one per base plan). */
export const catalogProductSiblings = defineQuery(
  { name: 'catalog.productSiblings', statements: 1 },
  async (db, store: number, productId: string): Promise<CatalogProductSibling[]> => {
    const rows = await many<{ id: number; kind: number; plan_id: number | null }>(
      db,
      sql`SELECT id::integer AS id, kind::integer AS kind, plan_id::integer AS plan_id FROM store_products WHERE store = ${store}::smallint AND product_id = ${productId}`,
    );
    return rows.map((row) => ({ id: Number(row.id), kind: Number(row.kind), planId: row.plan_id === null ? null : Number(row.plan_id) }));
  },
);

export interface CatalogProductInsert {
  store: number;
  kind: number;
  planId: number | null;
  period: string | null;
  item: number | null;
  quantity: number | null;
  productId: string;
  basePlanId: string | null;
  badge: number;
  sort: number;
  active: boolean;
  listPriceMinor: number | null;
  listCurrency: string | null;
}

/** A new product row; null when (store, product id, base plan) exists. */
export const catalogProductCreate = defineQuery({ name: 'catalog.productCreate', statements: 1 }, async (tx, input: CatalogProductInsert): Promise<number | null> => {
  const row = await maybeOne<{ id: number }>(
    tx,
    sql`INSERT INTO store_products (list_price_minor, store, kind, plan_id, grant_item, grant_qty, sort, badge, is_active, list_currency, product_id, base_plan_id, period)
        VALUES (${input.listPriceMinor}::bigint, ${input.store}::smallint, ${input.kind}::smallint, ${input.planId}::smallint, ${input.item}::smallint,
                ${input.quantity}::smallint, ${input.sort}::smallint, ${input.badge}::smallint, ${input.active}::boolean, ${input.listCurrency}::char(3),
                ${input.productId}::text, ${input.basePlanId}::text, ${input.period}::text)
        ON CONFLICT ON CONSTRAINT store_products_key DO NOTHING
        RETURNING id::integer AS id`,
  );
  return row ? Number(row.id) : null;
});

/**
 * New product rows in one statement (the copies a plan's successor is sold
 * as), in the order given. A (store, product id, base plan) that exists
 * fails (store_products_key).
 */
export const catalogProductsCreate = defineQuery({ name: 'catalog.productsCreate', statements: 1 }, async (tx, rows: readonly CatalogProductInsert[]): Promise<number[]> => {
  const created = await many<{ id: number }>(
    tx,
    sql`INSERT INTO store_products (list_price_minor, store, kind, plan_id, grant_item, grant_qty, sort, badge, is_active, list_currency, product_id, base_plan_id, period)
        SELECT v."listPriceMinor", v.store, v.kind, v."planId", v.item, v.quantity, v.sort, v.badge, v.active, v."listCurrency", v."productId", v."basePlanId", v.period
          FROM ROWS FROM (jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
                 AS ("listPriceMinor" bigint, store smallint, kind smallint, "planId" smallint, item smallint, quantity smallint, sort smallint, badge smallint,
                     active boolean, "listCurrency" char(3), "productId" text, "basePlanId" text, period text)) WITH ORDINALITY
               AS v("listPriceMinor", store, kind, "planId", item, quantity, sort, badge, active, "listCurrency", "productId", "basePlanId", period, n)
         ORDER BY v.n
        RETURNING id::integer AS id`,
  );
  return created.map((row) => Number(row.id));
});

export interface CatalogProductPatch {
  productId?: string | undefined;
  /** null clears it. */
  basePlanId?: string | null | undefined;
  planId?: number | undefined;
  period?: string | undefined;
  item?: number | undefined;
  quantity?: number | undefined;
  badge?: number | undefined;
  sort?: number | undefined;
  active?: boolean | undefined;
  /** null clears the list price. */
  listPrice?: { amountMinor: number; currency: string } | null | undefined;
}

/** Changes what `patch` gives (one statement); false when the row is gone. A key another row holds fails (store_products_key). */
export const catalogProductUpdate = defineQuery({ name: 'catalog.productUpdate', statements: 1 }, async (tx, id: number, patch: CatalogProductPatch): Promise<boolean> => {
  const setBasePlan = patch.basePlanId !== undefined;
  const setPrice = patch.listPrice !== undefined;
  const result = await query(
    tx,
    sql`UPDATE store_products
           SET product_id = coalesce(${orNull(patch.productId)}::text, product_id),
               base_plan_id = CASE WHEN ${setBasePlan}::boolean THEN ${orNull(patch.basePlanId)}::text ELSE base_plan_id END,
               plan_id = coalesce(${orNull(patch.planId)}::smallint, plan_id),
               period = coalesce(${orNull(patch.period)}::text, period),
               grant_item = coalesce(${orNull(patch.item)}::smallint, grant_item),
               grant_qty = coalesce(${orNull(patch.quantity)}::smallint, grant_qty),
               badge = coalesce(${orNull(patch.badge)}::smallint, badge),
               sort = coalesce(${orNull(patch.sort)}::smallint, sort),
               is_active = coalesce(${orNull(patch.active)}::boolean, is_active),
               list_price_minor = CASE WHEN ${setPrice}::boolean THEN ${patch.listPrice?.amountMinor ?? null}::bigint ELSE list_price_minor END,
               list_currency = CASE WHEN ${setPrice}::boolean THEN ${patch.listPrice?.currency ?? null}::char(3) ELSE list_currency END,
               list_price_at = CASE WHEN ${setPrice}::boolean THEN now() ELSE list_price_at END,
               updated_at = now()
         WHERE id = ${id}`,
  );
  return result.rowCount === 1;
});
