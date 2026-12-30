import { randomUUID } from 'node:crypto';
import {
  adminGrantResultSchema,
  adminPlanListSchema,
  adminPlanSchema,
  adminProductListSchema,
  adminProductSchema,
  entitlementsSchema,
  planFlagKeys,
  planPaidHoldersSchema,
  planQuotaKeys,
  problemSchemaFor,
  purchaseResultSchema,
  storeEventSource,
  storeProductsSchema,
  type AdminPlan,
  type AdminProductItem,
  type AdminProductList,
  type StoreProducts,
} from '@app/shared';
import { FakeRealtimePublisher, FakeStoreVerifier, type VerifiedPurchase } from '@app/shared/server';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, migratedDatabase, row, rows, seedUser, setAppConfig, statements, type SeededUser, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, installAuditFailure, lastAudit, refuseAudit, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { seedPurchase, type SeededPurchase } from './revenueSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * Nobody loses what they paid for, on PostgreSQL and Valkey through the
 * routes: every switch and quota of a plan raised and lowered while somebody
 * who paid has it (the raise applies at once, the lowering is refused with
 * their number and the last end, and nothing of it is written), who counts
 * as one who paid, an order that would outrank what was paid for, the plan
 * sold instead of another one from now on (it waits, the first of its
 * products that is turned on takes the old plan off sale, and who had the
 * old plan keeps it through its renewals), what the app shows while all of
 * that happens, and the price a store showed at a purchase.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Half of everything: each switch on, each quota at ten, so everything can go both ways. */
const TEN = { daily_likes: 10, weekly_superlikes: 10, daily_dm: 10, weekly_dm_gift: 10, monthly_boosts: 10 };
const ALL_ON = Object.fromEntries(planFlagKeys.map((key) => [key, true]));

describe.skipIf(!hasInfrastructure)('admin: what people paid for stays theirs', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  let owner: AdminSession;
  const play = new FakeStoreVerifier('play');
  const bazaar = new FakeStoreVerifier('bazaar');
  const fakes = { play, bazaar };
  const jobs = new MemoryJobProducer();
  let made = 0;

  beforeAll(async () => {
    db = await migratedDatabase();
    await installAuditFailure(db);
    h = await startAdminHarness(db, {}, { jobs, realtime: new FakeRealtimePublisher(), store: { verifiers: { play, bazaar } } });
    owner = await adminAs(h, 'superadmin');
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  beforeEach(async () => {
    await refuseAudit(db);
  });

  const send = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown) => admin(h, url, body, { token: owner.accessToken, method });
  const plan = (res: LightMyRequestResponse): AdminPlan => adminPlanSchema.parse(res.json());
  const planNow = async (key: string): Promise<AdminPlan> => plan(await send('GET', `/v1/admin/plans/${key}`));
  const gives = (key: string) => rows<{ feature: string; value: unknown }>(db, `SELECT feature, value FROM plan_features WHERE plan_id = (SELECT id FROM plans WHERE key = $1) ORDER BY feature`, [key]);
  const audits = async () => (await row<{ n: number }>(db, 'SELECT count(*)::integer AS n FROM audit_log')).n;
  const products = async (query = ''): Promise<AdminProductList> => adminProductListSchema.parse((await send('GET', `/v1/admin/store-products${query}`)).json());
  const productOf = async (productId: string): Promise<AdminProductItem> => {
    const found = (await products()).items.find((item) => item.productId === productId);
    if (!found) throw new Error(`no product ${productId}`);
    return found;
  };
  const person = (name = 'Buyer'): Promise<SeededUser> => seedUser(h, { store: 2, name });
  const buy = (user: SeededUser | null, productId: string, options: Partial<Parameters<typeof seedPurchase>[1]> = {}): Promise<SeededPurchase> =>
    seedPurchase(h, { fakes, store: 'bazaar', user, productId, basePlanId: null, ...options });

  /** Twenty days of a plan as a gift, given as the panel gives them: they count for the person at once. Answers the gift's id. */
  async function give(user: SeededUser, key: string): Promise<string> {
    const res = await send('POST', '/v1/admin/grants', { requestId: randomUUID(), user: user.publicUid, plan: key, days: 20, reason: 'Support gesture' });
    expect(res.statusCode, res.body).toBe(201);
    return adminGrantResultSchema.parse(res.json()).grant.id;
  }

  /** Every process has loaded the configuration the last write announced. */
  async function settled(): Promise<void> {
    const version = Number((await h.redis.get(`${h.prefix}cfg:v`)) ?? 0);
    for (let i = 0; i < 500; i += 1) {
      if ((h.app.cfg.peek()?.version ?? -1) >= version) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`configuration version ${version} was not loaded`);
  }

  async function shop(user: SeededUser): Promise<StoreProducts> {
    await settled();
    return storeProductsSchema.parse((await call(h, '/v1/store/products', { token: user.token, client: 'bazaar/120' })).json());
  }

  async function entitled(user: SeededUser) {
    await settled();
    return entitlementsSchema.parse((await call(h, '/v1/me/entitlements', { token: user.token, client: 'bazaar/120' })).json());
  }

  /** A plan on sale in Cafe Bazaar for a month at a price, with everything it gives. */
  async function onSale(gives: { features?: Record<string, boolean>; quotas?: Record<string, number> } = {}): Promise<{ key: string; productId: string }> {
    made += 1;
    const key = `tier${made}`;
    const created = await send('POST', '/v1/admin/plans', { key, names: { fa: `طرح ${made}`, en: `Tier ${made}` }, sort: 5, badge: 'popular', features: { ...ALL_ON, ...gives.features }, quotas: { ...TEN, ...gives.quotas } });
    expect(created.statusCode, created.body).toBe(201);
    const productId = `sub.${key}.1m`;
    const product = await send('POST', '/v1/admin/store-products', { store: 'bazaar', kind: 'subscription', productId, plan: key, period: 'P1M', active: true, sort: 7, badge: 'popular', listPrice: { amountMinor: 89_000_000, currency: 'IRR' } });
    expect(product.statusCode, product.body).toBe(201);
    await settled();
    return { key, productId };
  }

  function refusal(res: LightMyRequestResponse) {
    expect(res.statusCode, res.body).toBe(409);
    const body = problemSchemaFor('conflict').parse(res.json());
    expect((body as { reason?: string }).reason).toBe('paid_holders');
    return planPaidHoldersSchema.parse(res.json());
  }

  describe('a plan that somebody paid for', () => {
    it('is raised at once, switch by switch and quota by quota, for the one who has it too', async () => {
      const off = Object.fromEntries(planFlagKeys.map((key) => [key, false]));
      const tier = await onSale({ features: off, quotas: TEN });
      const holder = await person();
      await buy(holder, tier.productId);
      for (const key of planFlagKeys) {
        const res = await send('PATCH', `/v1/admin/plans/${tier.key}`, { features: { [key]: true } });
        expect(res.statusCode, `${key}: ${res.body}`).toBe(200);
        expect(plan(res).features[key], key).toBe(true);
        // Nobody is counted for a raise: the locking read (2), the update, the reread, the audit row.
        expect(statements(res), key).toBeLessThanOrEqual(5);
      }
      for (const key of planQuotaKeys) {
        for (const value of [11, 1_000_000, -1]) {
          const res = await send('PATCH', `/v1/admin/plans/${tier.key}`, { quotas: { [key]: value } });
          expect(res.statusCode, `${key} ${value}: ${res.body}`).toBe(200);
          expect(plan(res).quotas[key], key).toBe(value);
        }
      }
      const now = await entitled(holder);
      expect(now).toMatchObject({ plan: tier.key, features: { see_likes: true, incognito: true, travel_mode: true }, chatMedia: { photos: true, voice: true, gifs: true } });
      expect(now.quotas.likes?.limit).toBe(-1);
      expect(now.quotas.boosts?.limit).toBe(-1);
    });

    it('is not made smaller: every switch and every quota, with who has it and until when, and nothing is written', async () => {
      const tier = await onSale();
      const until = Date.now() + 40 * DAY;
      await buy(await person(), tier.productId, { expiresAtMs: Date.now() + 20 * DAY });
      await buy(await person(), tier.productId, { expiresAtMs: until });
      const before = await gives(tier.key);
      const rowsBefore = await audits();
      for (const key of planFlagKeys) {
        const said = refusal(await send('PATCH', `/v1/admin/plans/${tier.key}`, { features: { [key]: false } }));
        expect(said, key).toEqual({ holders: 2, lastEndsAt: new Date(until).toISOString(), takesAway: [key] });
      }
      for (const key of planQuotaKeys) {
        for (const value of [9, 1, 0]) {
          const said = refusal(await send('PATCH', `/v1/admin/plans/${tier.key}`, { quotas: { [key]: value } }));
          expect(said, `${key} ${value}`).toEqual({ holders: 2, lastEndsAt: new Date(until).toISOString(), takesAway: [key] });
        }
      }
      // Unlimited is more than any number.
      expect((await send('PATCH', `/v1/admin/plans/${tier.key}`, { quotas: { daily_likes: -1 } })).statusCode).toBe(200);
      expect(refusal(await send('PATCH', `/v1/admin/plans/${tier.key}`, { quotas: { daily_likes: 1_000_000 } })).takesAway).toEqual(['daily_likes']);
      expect((await gives(tier.key)).filter((f) => f.feature !== 'daily_likes')).toEqual(before.filter((f) => f.feature !== 'daily_likes'));
      expect(await audits()).toBe(rowsBefore + 1);
    });

    it('is refused as a whole when one change of several takes something away; what gives nothing less goes through', async () => {
      const tier = await onSale();
      await buy(await person(), tier.productId);
      const mixed = await send('PATCH', `/v1/admin/plans/${tier.key}`, { names: { fa: 'نام تازه', en: 'New name' }, quotas: { daily_likes: 500, daily_dm: 3 }, features: { rewind: false } });
      expect(refusal(mixed).takesAway).toEqual(['rewind', 'daily_dm']);
      // The refusal costs its two statements more: the products locked, the holders counted.
      expect(statements(mixed)).toBeLessThanOrEqual(4);
      expect(await planNow(tier.key)).toMatchObject({ names: { en: expect.stringMatching(/^Tier/) as unknown }, quotas: { daily_likes: 10 } });
      const harmless = await send('PATCH', `/v1/admin/plans/${tier.key}`, { names: { fa: 'نام تازه', en: 'New name' }, descriptions: { fa: 'توضیح' }, badge: null, sort: 9, active: false, quotas: { daily_likes: 500 } });
      expect(harmless.statusCode, harmless.body).toBe(200);
    });

    it('is still what it was when it is off sale or archived', async () => {
      const tier = await onSale();
      const holder = await person();
      await buy(holder, tier.productId);
      expect((await send('PATCH', `/v1/admin/plans/${tier.key}`, { active: false })).statusCode).toBe(200);
      refusal(await send('PATCH', `/v1/admin/plans/${tier.key}`, { quotas: { daily_likes: 1 } }));
      expect((await send('POST', `/v1/admin/plans/${tier.key}/archive`)).statusCode).toBe(200);
      refusal(await send('PATCH', `/v1/admin/plans/${tier.key}`, { features: { see_likes: false } }));
      expect((await entitled(holder)).quotas.likes?.limit).toBe(10);
    });
  });

  describe('who counts as one who paid', () => {
    it('is everyone whose paid time runs, once each, also behind a better plan and after the renewal was stopped', async () => {
      const tier = await onSale();
      const better = await onSale();
      const twice = await person('Twice');
      const soon = Date.now() + 5 * DAY;
      const later = Date.now() + 90 * DAY;
      await buy(twice, tier.productId, { expiresAtMs: soon });
      await buy(twice, tier.productId, { expiresAtMs: later, state: 'canceled', autoRenew: false });
      await buy(await person('Grace'), tier.productId, { state: 'grace', expiresAtMs: soon });
      const both = await person('Both');
      await buy(both, tier.productId, { expiresAtMs: soon });
      await buy(both, better.productId, { expiresAtMs: later });
      expect((await planNow(tier.key)).holders).toEqual({ people: 3, paid: 3, lastEndsAt: new Date(later).toISOString() });
      expect(refusal(await send('PATCH', `/v1/admin/plans/${tier.key}`, { quotas: { monthly_boosts: 1 } }))).toEqual({ holders: 3, lastEndsAt: new Date(later).toISOString(), takesAway: ['monthly_boosts'] });
    });

    it('is not who got it as a gift, nor whose time is over, was refunded, or whom the store cannot charge', async () => {
      const tier = await onSale();
      const gifted = await person('Gifted');
      await give(gifted, tier.key);
      await buy(await person('Over'), tier.productId, { state: 'expired', expiresAtMs: Date.now() - DAY, autoRenew: false });
      await buy(await person('Refunded'), tier.productId, { state: 'revoked', expiresAtMs: Date.now() + DAY, autoRenew: false });
      await buy(await person('Held'), tier.productId, { state: 'on_hold', expiresAtMs: Date.now() - HOUR });
      // Nobody could be told: no account has it.
      await buy(null, tier.productId);
      expect((await planNow(tier.key)).holders).toEqual({ people: 1, paid: 0, lastEndsAt: null });
      const lowered = await send('PATCH', `/v1/admin/plans/${tier.key}`, { quotas: { daily_likes: 2 }, features: { see_likes: false } });
      expect(lowered.statusCode, lowered.body).toBe(200);
      expect(plan(lowered)).toMatchObject({ quotas: { daily_likes: 2 }, features: { see_likes: false } });
      // With the count of its own people (2) and of those who paid for a plan below it (1).
      expect(statements(lowered)).toBeLessThanOrEqual(8);
    });

    it('is also who should have been renewed and of whom the store has not said yet; not for ever', async () => {
      const tier = await onSale();
      const awaited = await buy(await person('Awaited'), tier.productId);
      const setEnd = (interval: string, due: string | null) =>
        db.sql.query(`UPDATE store_purchases SET expires_at = now() - $2::interval, next_check_at = now() + $3::interval WHERE id = $1`, [awaited.id, interval, due]);
      await setEnd('2 hours', '1 minute');
      expect((await planNow(tier.key)).holders).toMatchObject({ people: 1, paid: 1 });
      refusal(await send('PATCH', `/v1/admin/plans/${tier.key}`, { quotas: { daily_likes: 9 } }));
      // The check was done and said nothing more, or it never came for days.
      await setEnd('2 hours', null);
      expect((await planNow(tier.key)).holders).toMatchObject({ people: 0, paid: 0 });
      await setEnd('4 days', '1 minute');
      expect((await planNow(tier.key)).holders).toMatchObject({ people: 0, paid: 0 });
      expect((await send('PATCH', `/v1/admin/plans/${tier.key}`, { quotas: { daily_likes: 9 } })).statusCode).toBe(200);
    });

    it('is also who is buying at this moment: the change waits for the purchase and is refused', async () => {
      const tier = await onSale();
      const buyer = await person('Racing');
      const productId = (await productOf(tier.productId)).id;
      const other = await db.sql.connect();
      let open = false;
      try {
        await other.query('BEGIN');
        open = true;
        await other.query(
          `INSERT INTO store_purchases (id, user_id, purchased_at, expires_at, product_ref, store, kind, state, token_hash, token)
           VALUES (id_next(), $1, now(), now() + interval '30 days', $2, 2, 1, 2, sha256('promise-race-0001'::bytea), 'promise-race-0001')`,
          [buyer.id, Number(productId)],
        );
        const pending = send('PATCH', `/v1/admin/plans/${tier.key}`, { features: { incognito: false } });
        for (let i = 0; i < 400; i += 1) {
          const waiting = await row<{ n: number }>(db, `SELECT count(*)::integer AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
          if (waiting.n > 0) break;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        await other.query('COMMIT');
        open = false;
        expect(refusal(await pending)).toMatchObject({ holders: 1, takesAway: ['incognito'] });
      } finally {
        if (open) await other.query('ROLLBACK');
        other.release();
      }
    });
  });

  it('changes the free plan both ways: it is everybody’s, and nobody paid for it', async () => {
    expect((await planNow('free')).holders).toEqual({ people: 0, paid: 0, lastEndsAt: null });
    expect((await send('PATCH', '/v1/admin/plans/free', { quotas: { daily_likes: 5 } })).statusCode).toBe(200);
    expect((await send('PATCH', '/v1/admin/plans/free', { quotas: { daily_likes: 25 } })).statusCode).toBe(200);
  });

  describe('the order of the plans', () => {
    it('is not turned around over somebody who paid for the better of two they hold', async () => {
      const small = await onSale({ quotas: { daily_likes: 3 } });
      const big = await onSale();
      const both = await person('Order');
      const until = Date.now() + 30 * DAY;
      await buy(both, big.productId, { expiresAtMs: until });
      const keys = async () => adminPlanListSchema.parse((await send('GET', '/v1/admin/plans')).json()).items.filter((p) => p.key !== 'free').map((p) => p.key);
      const order = await keys();
      const turned = order.map((key) => (key === small.key ? big.key : key === big.key ? small.key : key));
      // Nobody holds both yet: the order may change, and back.
      expect((await send('PUT', '/v1/admin/plan-ranks', { order: turned })).statusCode).toBe(200);
      expect((await send('PUT', '/v1/admin/plan-ranks', { order })).statusCode).toBe(200);

      await give(both, small.key);
      const said = refusal(await send('PUT', '/v1/admin/plan-ranks', { order: turned }));
      expect(said).toEqual({ holders: 1, lastEndsAt: new Date(until).toISOString(), takesAway: ['daily_likes'], paidFor: big.key });
      expect(await keys()).toEqual(order);
      const top = Math.max(...adminPlanListSchema.parse((await send('GET', '/v1/admin/plans')).json()).items.map((p) => p.rank)) + 1;
      expect(refusal(await send('PATCH', `/v1/admin/plans/${small.key}`, { rank: top })).takesAway).toEqual(['daily_likes']);
      expect((await entitled(both)).quotas.likes?.limit).toBe(10);
    });

    it('does not let a better plan be made smaller than one somebody paid for who has it as a gift: it is the one that counts for them', async () => {
      const small = await onSale({ quotas: { daily_likes: 8 } });
      const big = await onSale();
      const both = await person('Gifted');
      const until = Date.now() + 30 * DAY;
      await buy(both, small.productId, { expiresAtMs: until });
      const gift = await give(both, big.key);
      expect(await entitled(both)).toMatchObject({ plan: big.key, quotas: { likes: { limit: 10 } } });
      // Nobody paid for the better one, and as much as they paid for is left.
      const less = await send('PATCH', `/v1/admin/plans/${big.key}`, { quotas: { daily_likes: 8, daily_dm: 12 } });
      expect(less.statusCode, less.body).toBe(200);
      const rowsBefore = await audits();
      const res = await send('PATCH', `/v1/admin/plans/${big.key}`, { quotas: { daily_likes: 5 }, features: { travel_mode: false } });
      expect(refusal(res)).toEqual({ holders: 1, lastEndsAt: new Date(until).toISOString(), takesAway: ['travel_mode', 'daily_likes'], paidFor: small.key });
      expect(statements(res)).toBeLessThanOrEqual(5);
      expect(await audits()).toBe(rowsBefore);
      expect((await entitled(both)).quotas.likes?.limit).toBe(8);
      // Without the gift nobody has it who paid for anything.
      expect((await send('DELETE', `/v1/admin/grants/${gift}`, { reason: 'Over' })).statusCode).toBe(200);
      expect((await send('PATCH', `/v1/admin/plans/${big.key}`, { quotas: { daily_likes: 5 } })).statusCode).toBe(200);
    });

    it('has a plan made from another right above that one: whoever paid for a better one keeps it, given the new one too', async () => {
      const small = await onSale();
      const big = await onSale({ quotas: { daily_likes: 30 } });
      const paid = await person('Paid');
      await buy(paid, big.productId);
      const created = await send('POST', '/v1/admin/plans', { key: 'made_from', names: { fa: 'میانه', en: 'Between' }, copyFrom: small.key });
      expect(created.statusCode, created.body).toBe(201);
      expect(statements(created)).toBeLessThanOrEqual(5);
      const between = plan(created);
      expect(between.quotas).toEqual((await planNow(small.key)).quotas);
      const sold = await send('POST', '/v1/admin/store-products', { store: 'bazaar', kind: 'subscription', productId: 'sub.made_from.1m', plan: between.key, period: 'P1M', active: true, listPrice: { amountMinor: 99_000_000, currency: 'IRR' } });
      expect(sold.statusCode, sold.body).toBe(201);
      // By rank here, and in the same order where they are bought.
      const three = (list: readonly { key: string }[]) => list.map((p) => p.key).filter((key) => [small.key, between.key, big.key].includes(key));
      expect(three(adminPlanListSchema.parse((await send('GET', '/v1/admin/plans')).json()).items)).toEqual([small.key, between.key, big.key]);
      expect(three((await shop(paid)).plans)).toEqual([small.key, between.key, big.key]);

      await give(paid, between.key);
      expect(await entitled(paid)).toMatchObject({ plan: big.key, quotas: { likes: { limit: 30 } } });
    });
  });

  describe('from now on', () => {
    it('sells a plan that gives less instead, and leaves the old one to who has it, through its renewals', async () => {
      const tier = await onSale();
      const holder = await person('Holder');
      const token = `promise-holder-${holder.id}`;
      const bought = await buy(holder, tier.productId, { token });
      const before = await entitled(holder);
      expect(before).toMatchObject({ plan: tier.key, features: { travel_mode: true } });
      const newcomer = await person('Newcomer');
      expect((await shop(newcomer)).plans.some((p) => p.key === tier.key)).toBe(true);
      const ranks = async () => adminPlanListSchema.parse((await send('GET', '/v1/admin/plans')).json()).items.map((p) => p.key);
      const order = await ranks();

      // The refused change becomes a new plan, which waits off sale beside the old one.
      refusal(await send('PATCH', `/v1/admin/plans/${tier.key}`, { quotas: { daily_likes: 4 }, features: { travel_mode: false } }));
      const res = await send('POST', `/v1/admin/plans/${tier.key}/successor`, { quotas: { daily_likes: 4 }, features: { travel_mode: false } });
      expect(res.statusCode, res.body).toBe(201);
      expect(statements(res)).toBeLessThanOrEqual(8);
      const next = plan(res);
      const old = await planNow(tier.key);
      expect(next).toMatchObject({
        key: `${tier.key}_2`,
        names: old.names,
        sort: old.sort,
        badge: old.badge,
        active: false,
        archivedAt: null,
        holders: { people: 0, paid: 0, lastEndsAt: null },
        replacedBy: null,
        quotas: { ...TEN, daily_likes: 4 },
        features: { ...ALL_ON, travel_mode: false },
      });
      expect(old).toMatchObject({ active: true, onSale: true, archivedAt: null, replacedBy: next.key, quotas: TEN });
      // It stands right below the old one; the others keep their order.
      expect(old.rank).toBe(next.rank + 1);
      expect((await ranks()).filter((key) => key !== next.key)).toEqual(order);
      expect((await lastAudit(db, { action: 'plan.create' }))?.detail).toMatchObject({ key: next.key, replaces: tier.key });

      // Its month is there with the same price, off, under an id of its own.
      const copy = await productOf(`sub.${tier.key}2.1m`);
      expect(copy).toMatchObject({ plan: next.key, period: 'P1M', active: false, sort: 7, badge: 'popular', listPrice: { amountMinor: 89_000_000, currency: 'IRR' }, hasPurchases: false, inApp: 'hidden' });
      // Nothing changed in the app: the old plan is sold as before.
      const still = await shop(newcomer);
      expect(still.plans.map((p) => p.key)).toContain(tier.key);
      expect(still.plans.map((p) => p.key)).not.toContain(next.key);
      expect(await entitled(holder)).toEqual(before);

      // Asked again while it waits, the same plan changes.
      const again = await send('POST', `/v1/admin/plans/${tier.key}/successor`, { quotas: { daily_dm: 2 } });
      expect(again.statusCode, again.body).toBe(200);
      expect(plan(again)).toMatchObject({ key: next.key, quotas: { daily_likes: 4, daily_dm: 2 } });

      // Its product is turned on: the old plan goes off sale in the same moment.
      const on = await send('POST', `/v1/admin/store-products/${copy.id}/activate`);
      expect(on.statusCode, on.body).toBe(200);
      expect(statements(on)).toBeLessThanOrEqual(7);
      const archived = await planNow(tier.key);
      expect(archived.archivedAt).not.toBeNull();
      expect(archived).toMatchObject({ active: false, onSale: false, replacedBy: next.key, holders: { people: 1, paid: 1 }, quotas: TEN });
      expect(await planNow(next.key)).toMatchObject({ active: true, onSale: true });
      expect(await productOf(tier.productId)).toMatchObject({ active: false });
      expect((await lastAudit(db, { action: 'plan.archive' }))?.detail).toMatchObject({ key: tier.key, reason: 'replaced', replacedBy: next.key });
      expect((await lastAudit(db, { action: 'product.deactivate' }))?.detail).toMatchObject({ reason: 'plan_replaced', plan: tier.key });
      const now = await shop(newcomer);
      expect(now.plans.map((p) => p.key)).toContain(next.key);
      expect(now.plans.map((p) => p.key)).not.toContain(tier.key);
      expect(now.subscriptions.filter((s) => s.plan === next.key).map((s) => s.productId)).toEqual([copy.productId]);

      // Who had it has it: the same plan, switches, quotas and end.
      expect(await entitled(holder)).toEqual(before);

      // The store renews it: the old plan again, with everything it gave, a month longer.
      const renewedUntil = Date.now() + 61 * DAY;
      const known = bazaar.purchases.get(token)!;
      const renewed: VerifiedPurchase = {
        kind: 'subscription',
        productId: tier.productId,
        basePlanId: null,
        state: 'active',
        purchasedAtMs: known.purchasedAtMs ?? Date.now() - DAY,
        expiresAtMs: renewedUntil,
        autoRenew: true,
        accountRef: null,
        orderId: bought.orderId,
        linkedPurchaseToken: null,
        quantity: 1,
        isTest: false,
        region: null,
        acknowledged: true,
        consumed: false,
        eventMs: Date.now(),
        amount: null,
        nextCheckAtMs: renewedUntil + HOUR,
        refundCheckAtMs: null,
        needsAcknowledge: false,
        needsConsume: false,
      };
      const applied = await h.app.store.core.apply(renewed, { store: 'bazaar', token, callerId: null, source: storeEventSource.code('recheck'), ownerHint: holder.id });
      expect(applied).toMatchObject({ outcome: 'applied', state: 2 });
      const after = await entitled(holder);
      expect(after).toMatchObject({ plan: tier.key, features: before.features, chatMedia: before.chatMedia, autoRenew: true });
      expect(after.quotas.likes?.limit).toBe(10);
      expect(Date.parse(after.planExpiresAt!)).toBeGreaterThan(Date.now() + 60 * DAY);
      // The renewal was paid at the old product's price.
      expect(await row(db, `SELECT amount_micros::text AS micros, currency FROM store_events WHERE purchase_id = $1 AND event = 2`, [bought.id])).toEqual({ micros: '890000000000', currency: 'IRR' });
      expect((await planNow(tier.key)).holders).toMatchObject({ people: 1, paid: 1, lastEndsAt: new Date(renewedUntil).toISOString() });

      // A new buyer gets the new plan.
      await buy(newcomer, copy.productId);
      const theirs = await entitled(newcomer);
      expect(theirs).toMatchObject({ plan: next.key, features: { travel_mode: false } });
      expect(theirs.quotas.likes?.limit).toBe(4);
      // The new plan is a promise too, from its first buyer on.
      expect(refusal(await send('PATCH', `/v1/admin/plans/${next.key}`, { quotas: { daily_likes: 3 } })).holders).toBe(1);
    });

    it('takes the old plan off sale also when its product is turned on by an edit, or made already on', async () => {
      const edited = await onSale();
      await buy(await person(), edited.productId);
      const first = plan(await send('POST', `/v1/admin/plans/${edited.key}/successor`, { quotas: { daily_likes: 4 } }));
      const copy = await productOf(`sub.${edited.key}2.1m`);
      // An edit that leaves it off changes nothing about the old plan.
      expect((await send('PATCH', `/v1/admin/store-products/${copy.id}`, { listPrice: { amountMinor: 70_000_000, currency: 'IRR' } })).statusCode).toBe(200);
      expect((await planNow(edited.key)).archivedAt).toBeNull();
      const on = await send('PATCH', `/v1/admin/store-products/${copy.id}`, { active: true });
      expect(on.statusCode, on.body).toBe(200);
      expect((await planNow(edited.key)).archivedAt).not.toBeNull();
      expect((await planNow(first.key)).onSale).toBe(true);

      const fresh = await onSale();
      await buy(await person(), fresh.productId);
      const second = plan(await send('POST', `/v1/admin/plans/${fresh.key}/successor`, { features: { rewind: false } }));
      const off = await send('POST', '/v1/admin/store-products', { store: 'bazaar', kind: 'subscription', productId: `sub.${fresh.key}2.3m`, plan: second.key, period: 'P3M' });
      expect(off.statusCode, off.body).toBe(201);
      expect((await planNow(fresh.key)).archivedAt).toBeNull();
      const made = await send('POST', '/v1/admin/store-products', { store: 'bazaar', kind: 'subscription', productId: `sub.${fresh.key}2.6m`, plan: second.key, period: 'P6M', active: true });
      expect(made.statusCode, made.body).toBe(201);
      expect((await planNow(fresh.key)).archivedAt).not.toBeNull();
      expect((await planNow(second.key)).onSale).toBe(true);
    });

    it('replaces a plan that is not sold now at once: there is nothing to keep on sale', async () => {
      const tier = await onSale();
      const holder = await person();
      await buy(holder, tier.productId);
      const product = await productOf(tier.productId);
      expect((await send('POST', `/v1/admin/store-products/${product.id}/deactivate`)).statusCode).toBe(200);
      const next = await send('POST', `/v1/admin/plans/${tier.key}/successor`, { quotas: { weekly_superlikes: 1 } });
      expect(next.statusCode, next.body).toBe(201);
      expect(plan(next)).toMatchObject({ key: `${tier.key}_2`, active: true, onSale: true });
      expect((await planNow(tier.key)).archivedAt).not.toBeNull();
      expect((await entitled(holder)).plan).toBe(tier.key);
      // It was not sold, but it had a price: the new one can be sold for it.
      expect(await productOf(`sub.${tier.key}2.1m`)).toMatchObject({ active: false, listPrice: { amountMinor: 89_000_000, currency: 'IRR' } });
    });

    it('is not for the free plan, for one that is not sold any more, or for one that waits itself', async () => {
      const free = await send('POST', '/v1/admin/plans/free/successor', { quotas: { daily_likes: 1 } });
      expect([free.statusCode, free.json<{ reason?: string }>().reason]).toEqual([409, 'free_plan_archive']);
      const tier = await onSale();
      const next = plan(await send('POST', `/v1/admin/plans/${tier.key}/successor`, { quotas: { daily_likes: 1 } }));
      const waiting = await send('POST', `/v1/admin/plans/${next.key}/successor`, { quotas: { daily_likes: 0 } });
      expect([waiting.statusCode, waiting.json<{ reason?: string }>().reason]).toEqual([409, 'plan_not_sold']);
      // It is changed itself: nobody has it.
      expect((await send('PATCH', `/v1/admin/plans/${next.key}`, { quotas: { daily_likes: 0 } })).statusCode).toBe(200);
      expect((await send('POST', '/v1/admin/plans/nobody/successor', {})).statusCode).toBe(404);
      expect((await send('POST', `/v1/admin/plans/${tier.key}/successor`, { teleport: true })).statusCode).toBe(400);

      // Given up: the old plan waits for nothing any more, and may be replaced by another one.
      expect((await send('POST', `/v1/admin/plans/${next.key}/archive`)).statusCode).toBe(200);
      expect(await planNow(tier.key)).toMatchObject({ replacedBy: null, onSale: true });
      const third = plan(await send('POST', `/v1/admin/plans/${tier.key}/successor`, { quotas: { daily_likes: 2 } }));
      // A key is never used twice, and neither is a product id of the store.
      expect(third.key).toBe(`${tier.key}_3`);
      expect((await productOf(`sub.${tier.key}3.1m`)).plan).toBe(third.key);

      expect((await send('POST', `/v1/admin/plans/${tier.key}/archive`)).statusCode).toBe(200);
      const over = await send('POST', `/v1/admin/plans/${tier.key}/successor`, { quotas: { daily_likes: 1 } });
      expect([over.statusCode, over.json<{ reason?: string }>().reason]).toEqual([409, 'plan_archived']);
      // Brought back, it is a plan of its own again.
      expect(plan(await send('POST', `/v1/admin/plans/${tier.key}/unarchive`))).toMatchObject({ archivedAt: null, replacedBy: null, active: false });
    });

    it('keeps the paywall opening on one plan: the waiting one shares the place of the old one, and has it alone afterwards', async () => {
      const opensOn = async () => adminPlanListSchema.parse((await send('GET', '/v1/admin/plans')).json()).items.filter((p) => p.badge === 'popular').map((p) => p.key).sort();
      const mark = async (key: string) => expect((await send('PATCH', `/v1/admin/plans/${key}`, { badge: 'popular' })).statusCode).toBe(200);
      const other = await onSale();
      const tier = await onSale();
      expect(await opensOn()).toEqual([tier.key]);
      const next = plan(await send('POST', `/v1/admin/plans/${tier.key}/successor`, { quotas: { daily_likes: 4 } }));
      const pair = [tier.key, next.key].sort();
      expect(await opensOn()).toEqual(pair);

      // The place goes to another plan and comes back while it waits: it goes along.
      await mark(other.key);
      expect(await opensOn()).toEqual([other.key]);
      await mark(tier.key);
      expect(await opensOn()).toEqual(pair);

      const copy = await productOf(`sub.${tier.key}2.1m`);
      expect((await send('POST', `/v1/admin/store-products/${copy.id}/activate`)).statusCode).toBe(200);
      expect(await opensOn()).toEqual([next.key]);
      const sold = await shop(await person());
      expect(sold.plans.filter((p) => p.badge === 'popular').map((p) => p.key)).toEqual([next.key]);
      expect((await send('POST', `/v1/admin/plans/${tier.key}/unarchive`)).statusCode).toBe(200);
      expect(await opensOn()).toEqual([next.key]);
    });

    it('calls the waiting plan what the old one is called, until it has a name of its own', async () => {
      const tier = await onSale();
      const next = plan(await send('POST', `/v1/admin/plans/${tier.key}/successor`, { quotas: { daily_likes: 4 } }));
      const renamed = await send('PATCH', `/v1/admin/plans/${tier.key}`, { names: { fa: 'نام تازه', en: 'New name' }, descriptions: { fa: 'توضیح تازه' } });
      expect(renamed.statusCode, renamed.body).toBe(200);
      expect(statements(renamed)).toBeLessThanOrEqual(6);
      // Whoever buys from now on reads the name of now, not the one of the day the plan was made.
      expect(await planNow(next.key)).toMatchObject({ names: { fa: 'نام تازه', en: 'New name' }, descriptions: { fa: 'توضیح تازه' }, quotas: { daily_likes: 4 } });
      expect((await lastAudit(db, { action: 'plan.update', targetId: next.id }))?.detail).toMatchObject({ key: next.key, follows: tier.key, changed: ['names', 'descriptions'] });

      expect((await send('PATCH', `/v1/admin/plans/${next.key}`, { names: { fa: 'ویژه', en: 'Special' } })).statusCode).toBe(200);
      expect((await planNow(tier.key)).names).toEqual({ fa: 'نام تازه', en: 'New name' });
      expect((await send('PATCH', `/v1/admin/plans/${tier.key}`, { names: { fa: 'نام سوم', en: 'Third name' } })).statusCode).toBe(200);
      expect((await planNow(next.key)).names).toEqual({ fa: 'ویژه', en: 'Special' });

      // What it gives is its own from the start.
      expect((await send('PATCH', `/v1/admin/plans/${tier.key}`, { quotas: { daily_likes: 50 } })).statusCode).toBe(200);
      expect((await planNow(next.key)).quotas.daily_likes).toBe(4);
    });

    it('writes nothing of it when a row of the audit log cannot be written', async () => {
      const tier = await onSale();
      await buy(await person(), tier.productId);
      const snapshot = async () =>
        JSON.stringify([
          await rows(db, `SELECT key, rank, is_active, archived_at, replaced_by FROM plans ORDER BY id`),
          await rows(db, `SELECT plan_id, feature, value FROM plan_features ORDER BY plan_id, feature`),
          await rows(db, `SELECT product_id, plan_id, is_active FROM store_products ORDER BY id`),
        ]);
      for (const action of ['plan.create', 'product.create']) {
        const before = await snapshot();
        await refuseAudit(db, action);
        expect((await send('POST', `/v1/admin/plans/${tier.key}/successor`, { quotas: { daily_likes: 1 } })).statusCode, action).toBe(500);
        expect(await snapshot(), action).toBe(before);
      }
      await refuseAudit(db);
      const next = plan(await send('POST', `/v1/admin/plans/${tier.key}/successor`, { quotas: { daily_likes: 1 } }));
      const copy = (await products()).items.find((item) => item.plan === next.key)!;
      for (const action of ['plan.archive', 'product.deactivate', 'product.activate']) {
        const before = await snapshot();
        await refuseAudit(db, action);
        expect((await send('POST', `/v1/admin/store-products/${copy.id}/activate`)).statusCode, action).toBe(500);
        expect(await snapshot(), action).toBe(before);
      }
    });
  });

  describe('what people see now', () => {
    it('says for each product whether the app sells it, shows its price only, or neither, and why', async () => {
      const verifiers = h.app.store.verifiers;
      const all = await products();
      expect(statements(await send('GET', '/v1/admin/store-products'))).toBe(1);
      expect(all.shops.map((s) => s.store).sort()).toEqual(['bazaar', 'play']);
      const shopNow = all.shops.find((s) => s.store === 'bazaar')!;
      expect(shopNow).toEqual({ store: 'bazaar', connected: true, state: 'sale' });
      // Nothing of the other store is on, and nothing there has a price.
      expect(all.shops.find((s) => s.store === 'play')).toEqual({ store: 'play', connected: true, state: 'empty' });
      const viewer = await person();
      const told = await shop(viewer);
      const listed = new Set([...told.subscriptions, ...told.consumables].map((p) => p.productId));
      for (const item of all.items.filter((p) => p.store === 'bazaar')) expect(item.inApp, item.productId).toBe(listed.has(item.productId) ? 'sale' : 'hidden');

      // Not connected to the store: only the prices are shown, whatever is on.
      delete verifiers.bazaar;
      try {
        const off = await products('?store=bazaar');
        expect(off.shops).toEqual([{ store: 'bazaar', connected: false, state: 'preview' }]);
        const preview = (await shop(viewer)).preview!;
        const shown = new Set([...preview.subscriptions, ...preview.consumables].map((p) => p.productId));
        expect(shown.size).toBeGreaterThan(0);
        for (const item of off.items) expect(item.inApp, item.productId).toBe(shown.has(item.productId) ? 'preview' : 'hidden');
      } finally {
        verifiers.bazaar = bazaar;
      }

      // Nothing is on: the prices again.
      const on = (await products('?store=bazaar')).items.filter((p) => p.active);
      for (const item of on) expect((await send('POST', `/v1/admin/store-products/${item.id}/deactivate`)).statusCode).toBe(200);
      const none = await products('?store=bazaar');
      expect(none.shops).toEqual([{ store: 'bazaar', connected: true, state: 'preview' }]);
      expect(none.items.find((p) => p.productId === 'cons.dm.30')).toMatchObject({ inApp: 'preview', listPrice: { amountMinor: 39_000_000, currency: 'IRR' } });
      expect(none.items.find((p) => p.productId === 'cons.boost.1')).toMatchObject({ inApp: 'hidden', listPrice: null });
    });

    it('names the switches the whole app has turned off', async () => {
      const offOf = async () => {
        await settled();
        return adminPlanListSchema.parse((await send('GET', '/v1/admin/plans')).json()).catalog.flags.filter((flag) => flag.off).map((flag) => flag.key);
      };
      const calls = h.app.cfg.get().app['calls.enabled'];
      const gif = h.app.cfg.get().app['chat.gif'];
      await setAppConfig(h, 'calls.enabled', { audio: false, video: false });
      await setAppConfig(h, 'chat.gif', { ...gif, enabled: true });
      expect(await offOf()).toEqual(['audio_calls', 'video_calls']);
      await setAppConfig(h, 'calls.enabled', { audio: true, video: true });
      await setAppConfig(h, 'chat.gif', { ...gif, enabled: false });
      expect(await offOf()).toEqual(['chat_gifs']);
      await setAppConfig(h, 'calls.enabled', calls);
      await setAppConfig(h, 'chat.gif', gif);
    });
  });

  describe('the price a store showed', () => {
    const buyInApp = async (user: SeededUser, productId: string, shownPrice?: unknown) => {
      const purchaseToken = `promise-shown-${user.id}-${Math.random().toString(36).slice(2)}`;
      bazaar.put(purchaseToken, { kind: 'subscription', productId, basePlanId: null, accountRef: h.app.publicIds.billing.encode(user.id), expiresAtMs: Date.now() + 30 * DAY });
      const res = await call(h, '/v1/store/bazaar/purchases', {
        method: 'POST',
        token: user.token,
        client: 'bazaar/120',
        body: { productId, purchaseToken, originalJson: '{}', signature: `fake-sig-${h.app.publicIds.billing.encode(user.id)}`, kind: 'subscription', ...(shownPrice === undefined ? {} : { shownPrice }) },
      });
      expect(res.statusCode, res.body).toBe(200);
      return purchaseResultSchema.parse(res.json());
    };

    it('is kept from the app’s word and held against ours, until ours changes', async () => {
      const tier = await onSale();
      expect((await productOf(tier.productId)).shownPrice).toBeNull();
      await buyInApp(await person(), tier.productId);
      expect((await productOf(tier.productId)).shownPrice).toBeNull();
      await buyInApp(await person(), tier.productId, { amountMinor: 95_000_000, currency: 'IRR' });
      expect((await productOf(tier.productId)).shownPrice).toEqual({ amountMinor: 95_000_000, currency: 'IRR' });
      // Another edit of the product does not forget it; a new price of ours does.
      const { id } = await productOf(tier.productId);
      expect((await send('PATCH', `/v1/admin/store-products/${id}`, { sort: 8 })).statusCode).toBe(200);
      expect((await productOf(tier.productId)).shownPrice).toEqual({ amountMinor: 95_000_000, currency: 'IRR' });
      expect(adminProductSchema.parse((await send('PATCH', `/v1/admin/store-products/${id}`, { listPrice: { amountMinor: 95_000_000, currency: 'IRR' } })).json()).shownPrice).toBeNull();
      await buyInApp(await person(), tier.productId, { amountMinor: 95_000_000, currency: 'IRR' });
      expect((await productOf(tier.productId)).shownPrice).toEqual({ amountMinor: 95_000_000, currency: 'IRR' });
    });

    it('never refuses a purchase and never counts as money: an unreadable one is left out', async () => {
      const tier = await onSale();
      for (const nonsense of ['89000', { amountMinor: -1, currency: 'IRR' }, { amountMinor: 1.5, currency: 'IRR' }, { amountMinor: 10, currency: 'toman' }, null]) {
        await buyInApp(await person(), tier.productId, nonsense);
      }
      expect((await productOf(tier.productId)).shownPrice).toBeNull();
      const buyer = await person();
      const result = await buyInApp(buyer, tier.productId, { amountMinor: 1, currency: 'IRR' });
      // The amount of the event is the list price of then, whatever the app said.
      expect(await row(db, `SELECT amount_micros::text AS micros FROM store_events WHERE purchase_id = $1`, [result.purchase.id])).toEqual({ micros: '890000000000' });
    });
  });
});
