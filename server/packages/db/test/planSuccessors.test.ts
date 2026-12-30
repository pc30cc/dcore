import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  catalogPlan,
  catalogPlanArchive,
  catalogPlanCreate,
  catalogPlanHandOver,
  catalogPlanHoldersForUpdate,
  catalogProducts,
  recordShownPrice,
  runMigrations,
  type MigrationLog,
  type Queryable,
} from '../src/index.js';
import { createTempDatabase, hasDatabase, requireSetup, type TempDatabase } from './support.js';

/**
 * Migration 0105 on a database that already holds data (every file before
 * it applied, a plan somebody pays for, a priced product): the dry run
 * changes nothing, the real run keeps every row as it was, a second run
 * changes nothing more. Then what stands on it: the plan sold instead of
 * another one and its CHECKs, the holders read from their index, and the
 * price a store showed.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const FILE = '0105_plan_successors.sql';
const quiet: MigrationLog = { info: () => undefined, warn: () => undefined };

describe.skipIf(!hasDatabase)('migration 0105: a plan that gives less is a new plan', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let before = '';
  let ready = false;
  let buyer = '';
  const dir = mkdtempSync(join(tmpdir(), 'mig-0105-'));

  async function value<T>(text: string, values: unknown[] = []): Promise<T> {
    const { rows } = await client.query(text, values);
    if (rows[0] === undefined) throw new Error(`no row: ${text}`);
    return Object.values(rows[0] as Record<string, T>)[0] as T;
  }

  /** The rows 0105 must keep, as text. */
  async function data(): Promise<string> {
    const parts: unknown[] = [];
    for (const text of [
      `SELECT id, rank, sort, is_active, key, names, badge, archived_at FROM plans ORDER BY id`,
      `SELECT plan_id, feature, value FROM plan_features ORDER BY plan_id, feature`,
      `SELECT id, store, plan_id, product_id, is_active, list_price_minor, list_currency FROM store_products ORDER BY id`,
      `SELECT id, user_id, product_ref, state, expires_at FROM store_purchases ORDER BY id`,
    ]) {
      parts.push((await client.query(text)).rows);
    }
    return JSON.stringify(parts);
  }

  async function purchase(user: string | null, options: { product?: string; state?: number; ends?: string; check?: string | null } = {}): Promise<string> {
    const token = `successor-${Math.random().toString(36).slice(2)}`;
    return value<string>(
      `INSERT INTO store_purchases (id, user_id, purchased_at, expires_at, next_check_at, product_ref, store, kind, state, token_hash, token)
       SELECT id_next(), $1, now() - interval '1 day', date_trunc('milliseconds', now() + $4::interval), now() + $5::interval, p.id, 2, 1, $3, sha256($6::bytea), $6
         FROM store_products p WHERE p.store = 2 AND p.product_id = $2 RETURNING id::text`,
      [user, options.product ?? 'sub.plus.1m', options.state ?? 2, options.ends ?? '20 days', options.check ?? null, token],
    );
  }

  const newUser = () => value<string>(`INSERT INTO users (id, birth_date, status, gender, onboarding_step, country) VALUES (id_next(), '1994-01-01', 3, 2, 30, 'IR') RETURNING id::text`);

  /** The plans of every statement of `run` (sequential scans off: the index a query can use is what it names). */
  async function planOf(run: (db: Queryable) => Promise<unknown>): Promise<string> {
    const plans: string[] = [];
    const explaining: Queryable = {
      async query(config) {
        await client.query('SET LOCAL enable_seqscan = off');
        const { rows } = await client.query<{ 'QUERY PLAN': string }>(`EXPLAIN ${config.text}`, config.values);
        plans.push(rows.map((r) => r['QUERY PLAN']).join('\n'));
        return await client.query(config);
      },
    };
    await client.query('BEGIN');
    try {
      await run(explaining);
    } finally {
      await client.query('ROLLBACK');
    }
    return plans.join('\n---\n');
  }

  beforeAll(async () => {
    db = await createTempDatabase();
    client = new pg.Client({ connectionString: db.url });
    await client.connect();
    try {
      await client.query('CREATE EXTENSION IF NOT EXISTS postgis');
      ready = true;
    } catch {
      ready = false;
    }
    requireSetup(ready, 'PostGIS cannot be created in a new database');
    if (!ready) return;
    for (const name of readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql') && n < FILE)) copyFileSync(join(MIGRATIONS, name), join(dir, name));
    await runMigrations({ connectionString: db.url, directory: dir, log: quiet });
    buyer = await newUser();
    await purchase(buyer);
    await client.query(`UPDATE plan_features SET value = '150' WHERE plan_id = 2 AND feature = 'daily_likes'`);
    before = await data();
  }, 120_000);

  afterAll(async () => {
    await client?.end();
    await db?.drop();
    rmSync(dir, { recursive: true, force: true });
  });

  const column = (table: string, name: string) => value<boolean>(`SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = $1 AND column_name = $2)`, [table, name]);

  it('dry-runs without a change, applies without touching a row, and runs again without effect', async (ctx) => {
    if (!ready) ctx.skip();
    copyFileSync(join(MIGRATIONS, FILE), join(dir, FILE));
    const dry = await runMigrations({ connectionString: db.url, directory: dir, log: quiet, dryRun: true });
    expect(dry.applied.map((f) => f.name)).toEqual([FILE]);
    expect(await column('plans', 'replaced_by')).toBe(false);
    expect(await data()).toBe(before);

    await runMigrations({ connectionString: db.url, directory: dir, log: quiet });
    expect(await data()).toBe(before);
    expect(await value<number>('SELECT count(replaced_by)::int FROM plans')).toBe(0);
    expect(await value<number>('SELECT count(list_price_at)::int FROM store_products')).toBe(0);
    expect(await value<number>('SELECT count(shown_price_minor)::int FROM store_purchases')).toBe(0);

    const sql = readFileSync(join(MIGRATIONS, FILE), 'utf8');
    await client.query('BEGIN');
    await client.query(sql);
    await client.query('COMMIT');
    expect(await data()).toBe(before);
  });

  it('refuses a plan sold instead of itself or of the free one, and half a price', async (ctx) => {
    if (!ready) ctx.skip();
    await expect(client.query(`UPDATE plans SET replaced_by = id WHERE key = 'plus'`)).rejects.toThrow(/plans_replaced_by/);
    await expect(client.query(`UPDATE plans SET replaced_by = 2 WHERE key = 'free'`)).rejects.toThrow(/plans_replaced_by/);
    await expect(client.query(`UPDATE plans SET replaced_by = 99 WHERE key = 'plus'`)).rejects.toThrow(/foreign key/);
    await expect(client.query(`UPDATE store_purchases SET shown_price_minor = 5`)).rejects.toThrow(/store_purchases_shown_price/);
    await expect(client.query(`UPDATE store_purchases SET shown_price_minor = 0, shown_currency = 'IRR'`)).rejects.toThrow(/store_purchases_shown_price/);
  });

  it('counts who paid once each with the latest end, and reads them from their index', async (ctx) => {
    if (!ready) ctx.skip();
    const other = await newUser();
    await purchase(buyer, { product: 'sub.plus.3m', ends: '80 days' });
    await purchase(other, { state: 3, ends: '3 days' });
    await purchase(other, { state: 7, ends: '-3 days' });
    // Nobody's yet: it waits to be claimed.
    await purchase(null, { state: 11 });
    const latest = await value<Date>(`SELECT max(expires_at) FROM store_purchases WHERE user_id = $1`, [buyer]);
    await client.query('BEGIN');
    const holders = await catalogPlanHoldersForUpdate(client, 2);
    await client.query('ROLLBACK');
    expect(holders).toEqual({ people: 2, paid: 2, lastEndsAtMs: latest.getTime() });
    expect(await catalogPlan(client, 'plus')).toMatchObject({ holders: { people: 2, paid: 2 } });
    expect(await catalogPlan(client, 'premium')).toMatchObject({ holders: { people: 0, paid: 0, lastEndsAtMs: null } });
    // Years of purchases that ended: only the ones that run are read.
    await client.query(
      `INSERT INTO store_purchases (id, user_id, purchased_at, expires_at, product_ref, store, kind, state, token_hash, token)
       SELECT id_next(), $1, now() - interval '400 days', now() - interval '370 days', p.id, 2, 1, 7, sha256(('a-purchase-of-long-ago-' || n)::bytea), 'a-purchase-of-long-ago-' || n
         FROM generate_series(1, 4000) n, store_products p WHERE p.store = 2 AND p.product_id = 'sub.plus.1m'`,
      [buyer],
    );
    await client.query('ANALYZE store_purchases');
    const plan = await planOf((d) => catalogPlanHoldersForUpdate(d, 2));
    expect(plan).toContain('store_purchases_paid_idx');
    expect(plan).not.toMatch(/Seq Scan on store_purchases/);
  });

  it('makes room for a plan between two others, which stay in their order; a taken key moves nobody', async (ctx) => {
    if (!ready) ctx.skip();
    const order = () => value<string>(`SELECT string_agg(concat_ws(' ', key, rank, sort), ', ' ORDER BY rank) FROM plans`);
    const made = { rank: 2, sort: 1, active: true, badge: 0, names: { fa: 'نقره‌ای' }, descriptions: {}, features: {} };
    expect(await order()).toBe('free 0 0, plus 1 1, premium 2 2');
    await client.query('BEGIN');
    try {
      expect(await catalogPlanCreate(client, { ...made, key: 'plus', makeRoom: true })).toBeNull();
      expect(await order()).toBe('free 0 0, plus 1 1, premium 2 2');
      expect(await catalogPlanCreate(client, { ...made, key: 'silver', makeRoom: true })).not.toBeNull();
      expect(await order()).toBe('free 0 0, plus 1 1, silver 2 1, premium 3 2');
      // Nobody moves unless asked to: the rank has to be free then.
      await expect(catalogPlanCreate(client, { ...made, key: 'gold' })).rejects.toThrow('plans_rank_key');
    } finally {
      await client.query('ROLLBACK');
    }
    expect(await order()).toBe('free 0 0, plus 1 1, premium 2 2');
  });

  it('puts the new plan right below the old one, hands over once, and forgets it when one of them is given up', async (ctx) => {
    if (!ready) ctx.skip();
    const plus = (await catalogPlan(client, 'plus'))!;
    const make = async (key: string) => {
      const { rank, sort } = (await catalogPlan(client, 'plus'))!;
      return catalogPlanCreate(client, {
        key,
        rank,
        sort,
        makeRoom: true,
        replaces: plus.id,
        active: false,
        badge: 0,
        names: { fa: 'پلاس' },
        descriptions: {},
        features: { daily_likes: 5, rewind: false },
      });
    };
    const next = (await make('plus_2'))!;
    expect(await make('plus_2')).toBeNull();
    const order = () => value<string>(`SELECT string_agg(key, ',' ORDER BY rank) FROM plans`);
    expect(await order()).toBe('free,plus_2,plus,premium');
    expect(await value<number | null>(`SELECT replaced_by FROM plans WHERE key = 'plus'`)).toBe(next);
    expect(await value<boolean>(`SELECT is_active FROM plans WHERE key = 'plus_2'`)).toBe(false);

    // Given up: the old plan waits for nothing.
    await catalogPlanArchive(client, next, true);
    expect(await value<number | null>(`SELECT replaced_by FROM plans WHERE key = 'plus'`)).toBeNull();

    const third = (await make('plus_3'))!;
    await client.query(`UPDATE store_products SET is_active = true WHERE store = 2 AND product_id = 'sub.plus.1m'`);
    const handed = await catalogPlanHandOver(client, third);
    expect(handed.archived).toEqual([{ id: 2, key: 'plus' }]);
    expect(handed.deactivated).toHaveLength(1);
    expect(await value<boolean>(`SELECT is_active AND archived_at IS NULL FROM plans WHERE key = 'plus_3'`)).toBe(true);
    expect(await value<boolean>(`SELECT NOT is_active AND archived_at IS NOT NULL FROM plans WHERE key = 'plus'`)).toBe(true);
    // Once: there is nothing left to hand over.
    expect(await catalogPlanHandOver(client, third)).toEqual({ archived: [], deactivated: [] });
    await catalogPlanArchive(client, 2, false);
    expect(await value<number | null>(`SELECT replaced_by FROM plans WHERE key = 'plus'`)).toBeNull();
  });

  it('keeps the first price the app said, and shows the newest since the price here last changed', async (ctx) => {
    if (!ready) ctx.skip();
    const shown = async () => (await catalogProducts(client, null)).find((p) => p.productId === 'sub.premium.1m')?.shownPrice ?? null;
    const first = await purchase(await newUser(), { product: 'sub.premium.1m' });
    await recordShownPrice(client, first, { amountMinor: 95_000_000, currency: 'IRR' });
    await recordShownPrice(client, first, { amountMinor: 1, currency: 'IRR' });
    expect(await shown()).toEqual({ amountMinor: 95_000_000, currency: 'IRR' });
    await client.query(`UPDATE store_products SET list_price_at = now() + interval '1 minute' WHERE product_id = 'sub.premium.1m' AND store = 2`);
    expect(await shown()).toBeNull();
  });

  it('lets the reading role see the new columns, by name', async (ctx) => {
    if (!ready) ctx.skip();
    if (!(await value<boolean>(`SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro')`))) ctx.skip();
    for (const [table, name] of [['plans', 'replaced_by'], ['store_products', 'list_price_at'], ['store_purchases', 'shown_price_minor'], ['store_purchases', 'shown_currency']]) {
      expect(await value<boolean>(`SELECT has_column_privilege('app_ro', $1, $2, 'SELECT')`, [table, name]), `${table}.${name}`).toBe(true);
    }
  });
});
