import { describe, expect, it } from 'vitest';
import { entitlementsSchema } from '../../src/index.js';
import {
  FakeStoreVerifier,
  StoreCatalog,
  StoreError,
  boostPeriod,
  boostStamp,
  buildEntitlements,
  cachedPlanIds,
  entitlementBase,
  entitlementBaseTtl,
  entitlementsEtag,
  parseBoostStamp,
  parseEntitlementBase,
  retryPlan,
  stateCode,
  tokenHash,
  type CatalogPlan,
  type EntitlementRowsLike,
  type PlanLike,
  type QuotaCounters,
  type StoreProductRow,
} from '../../src/server/index.js';

/**
 * The store core's pure parts: what a session of each store counts (the
 * cross-store rule), the cached base and its versions, the wire object and
 * its ETag, the catalogue in memory, and the fake store the tests use.
 */

const NOW = Date.UTC(2026, 10, 9, 8, 0, 0);
const DAY = 86_400_000;

const plans: PlanLike[] = [
  { id: 1, key: 'free', rank: 0, features: { daily_likes: 25, weekly_superlikes: 1, daily_dm: 0, monthly_boosts: 0, see_likes: false } },
  { id: 2, key: 'plus', rank: 1, features: { daily_likes: 100, weekly_superlikes: 5, daily_dm: 3, monthly_boosts: 1, see_likes: true, incognito: true } },
  { id: 3, key: 'premium', rank: 2, features: { daily_likes: -1, weekly_superlikes: -1, daily_dm: -1, monthly_boosts: 4, see_likes: true, travel_mode: true } },
];

const use: QuotaCounters = { likes: 3, superlikes: 1, dm: 0, dmGift: 0, boosts: 0, boostEndsMs: null, boostKind: null, version: 4, walletVersion: 7 };

function sub(store: number, planId: number, days = 30): EntitlementRowsLike['subs'][number] {
  return { store, planId, status: store === 0 ? 4 : 1, autoRenew: store !== 0, startedAtMs: NOW - DAY, expiresAtMs: NOW + days * DAY, productId: store === 0 ? null : 'sub.plus', basePlanId: store === 1 ? 'm1' : null };
}

describe('entitlements', () => {
  const rows: EntitlementRowsLike = {
    subs: [sub(1, 3), sub(0, 2, 3), { ...sub(2, 2), expiresAtMs: NOW - 1 }],
    wallet: [
      { item: 1, store: 1, balance: 4 },
      { item: 1, store: 2, balance: 9 },
      { item: 1, store: 0, balance: 1 },
      { item: 2, store: 0, balance: 2 },
    ],
  };

  it('counts the session store and the grants with cross-store off, every store with it on', () => {
    const play = entitlementBase(rows, 1, false, 4, 7, NOW);
    expect(play.plans.sort()).toEqual([2, 3]);
    expect(play.wallet).toEqual({ superlike: 5, boost: 2, spotlight: 0, dm: 0 });
    const bazaar = entitlementBase(rows, 2, false, 4, 7, NOW);
    // The Bazaar row expired; the grant counts in both builds.
    expect(bazaar.plans).toEqual([2]);
    expect(bazaar.wallet.superlike).toBe(10);
    const cross = entitlementBase(rows, 2, true, 4, 7, NOW);
    expect(cross.plans.sort()).toEqual([2, 3]);
    expect(cross.wallet.superlike).toBe(14);
  });

  it('is cached at most an hour and never past the earliest expiry it counts', () => {
    expect(entitlementBaseTtl(entitlementBase(rows, 1, false, 0, 0, NOW), NOW)).toBe(3_600);
    const soon = entitlementBase({ subs: [sub(1, 2, 0.01)], wallet: [] }, 1, false, 0, 0, NOW);
    expect(entitlementBaseTtl(soon, NOW)).toBe(864);
    expect(entitlementBaseTtl(entitlementBase({ subs: [], wallet: [] }, 1, false, 0, 0, NOW), NOW)).toBe(3_600);
  });

  it('refuses a cached base of another version, flag or wallet version, or one that counts an expired row', () => {
    const base = entitlementBase(rows, 1, false, 4, 7, NOW);
    const raw = JSON.stringify(base);
    expect(parseEntitlementBase(raw, false, 4, 7, NOW)).toEqual(base);
    expect(parseEntitlementBase(raw, false, 5, 7, NOW)).toBeNull();
    expect(parseEntitlementBase(raw, true, 4, 7, NOW)).toBeNull();
    expect(parseEntitlementBase(raw, false, 4, 8, NOW)).toBeNull();
    // The gates do not look at the wallet's version; without kv-core they take the cached plan.
    expect(parseEntitlementBase(raw, false, 4, undefined, NOW)).toEqual(base);
    expect(parseEntitlementBase(raw, false, null, undefined, NOW)).toEqual(base);
    expect(parseEntitlementBase(raw, false, 4, 7, NOW + 4 * DAY)).toBeNull();
    expect(parseEntitlementBase('{"v":1,"plans":[2]}', false, 0, 0, NOW)).toBeNull();
    expect(cachedPlanIds(raw)?.sort()).toEqual([2, 3]);
  });

  it('builds the wire object from the best plan, with its source and the store centre', () => {
    const base = entitlementBase(rows, 1, false, 4, 7, NOW);
    const e = buildEntitlements({ base, plans, use: { ...use, boostEndsMs: NOW + 60_000, boostKind: 'boost' }, manageUrl: (store, product) => `https://store.test/${store}/${product}`, now: NOW });
    expect(entitlementsSchema.parse(e)).toEqual(e);
    expect(e).toMatchObject({
      plan: 'premium',
      source: 'play',
      autoRenew: true,
      manageUrl: 'https://store.test/1/sub.plus',
      boostEndsAt: new Date(NOW + 60_000).toISOString(),
      boostKind: 'boost',
    });
    expect(e.features.travel_mode).toBe(true);
    expect(e.quotas).toMatchObject({ likes: { limit: -1, used: 3 }, boosts: { limit: 4, used: 0, resetsAt: '2026-12-01T00:00:00.000Z' } });
    // In the Bazaar build only the grant counts: plus, from a grant, no store centre.
    const grant = buildEntitlements({ base: entitlementBase(rows, 2, false, 4, 7, NOW), plans, use, manageUrl: () => 'https://store.test/x', now: NOW });
    expect(grant).toMatchObject({ plan: 'plus', source: 'grant' });
    expect(grant.manageUrl).toBeUndefined();
    const free = buildEntitlements({ base: entitlementBase({ subs: [], wallet: [] }, 2, false, 0, 0, NOW), plans, use, now: NOW });
    expect(free).toMatchObject({ plan: 'free', quotas: { likes: { limit: 25 }, dm: { limit: 0 } } });
    expect(free.planExpiresAt).toBeUndefined();
    expect(free.source).toBeUndefined();
  });

  it("counts the week's gift with the day's first messages, each within its own limit", () => {
    const dm = (features: PlanLike['features'], used: Partial<QuotaCounters>) =>
      buildEntitlements({ base: entitlementBase({ subs: [], wallet: [] }, 2, false, 0, 0, NOW), plans: [{ ...plans[0]!, features }], use: { ...use, ...used }, now: NOW }).quotas.dm;
    const week = '2026-11-16T00:00:00.000Z';
    expect(dm({ daily_dm: 0, weekly_dm_gift: 1 }, {})).toEqual({ limit: 1, used: 0, resetsAt: week });
    expect(dm({ daily_dm: 0, weekly_dm_gift: 1 }, { dmGift: 1 })).toEqual({ limit: 1, used: 1, resetsAt: week });
    // A day used on a larger plan takes nothing from the gift.
    expect(dm({ daily_dm: 0, weekly_dm_gift: 1 }, { dm: 7 })).toEqual({ limit: 1, used: 0, resetsAt: week });
    expect(dm({ daily_dm: 3, weekly_dm_gift: 2 }, { dm: 3, dmGift: 1 })).toEqual({ limit: 5, used: 4, resetsAt: '2026-11-10T00:00:00.000Z' });
    expect(dm({ daily_dm: -1, weekly_dm_gift: 1 }, { dm: 4 })).toMatchObject({ limit: -1, used: 4 });
    const base = entitlementBase({ subs: [], wallet: [] }, 2, false, 0, 0, NOW);
    expect(entitlementsEtag(base, 'c', { ...use, dmGift: 1 }, NOW)).not.toBe(entitlementsEtag(base, 'c', use, NOW));
  });

  it('names what runs beside its end, and neither once it ended or when nothing runs', () => {
    const base = entitlementBase(rows, 1, false, 4, 7, NOW);
    const spot = buildEntitlements({ base, plans, use: { ...use, boostEndsMs: NOW + 60_000, boostKind: 'spotlight' }, now: NOW });
    expect(entitlementsSchema.parse(spot)).toEqual(spot);
    expect(spot).toMatchObject({ boostEndsAt: new Date(NOW + 60_000).toISOString(), boostKind: 'spotlight' });
    // A running end without a kind is a boost.
    expect(buildEntitlements({ base, plans, use: { ...use, boostEndsMs: NOW + 60_000 }, now: NOW }).boostKind).toBe('boost');
    for (const none of [use, { ...use, boostEndsMs: NOW, boostKind: 'spotlight' as const }]) {
      const e = buildEntitlements({ base, plans, use: none, now: NOW });
      expect(e.boostEndsAt).toBeUndefined();
      expect(e.boostKind).toBeUndefined();
      expect('boostKind' in e).toBe(false);
    }
  });

  it('names a plan made in the panel by its own key, with its own features and quotas', () => {
    const gold: PlanLike[] = [...plans, { id: 4, key: 'gold', rank: 3, features: { see_likes: true, daily_likes: 500, monthly_boosts: 9 } }];
    const e = buildEntitlements({ base: entitlementBase({ subs: [{ ...sub(1, 4) }], wallet: [] }, 1, false, 0, 0, NOW), plans: gold, use, now: NOW });
    expect(e.plan).toBe('gold');
    expect(entitlementsSchema.parse(e).plan).toBe('gold');
    expect(e.features.see_likes).toBe(true);
    expect(e.features.travel_mode).toBe(false);
    expect(e.quotas).toMatchObject({ likes: { limit: 500 }, boosts: { limit: 9 }, superlikes: { limit: 0 } });
    expect(e).toMatchObject({ source: 'play' });
    // A lower-ranked new plan held beside premium: premium counts.
    const low: PlanLike[] = [...plans, { id: 5, key: 'lite', rank: 1, features: {} }].map((p) => (p.key === 'plus' ? { ...p, rank: 4 } : p));
    const both = buildEntitlements({ base: entitlementBase({ subs: [sub(1, 5), sub(1, 3)], wallet: [] }, 1, false, 0, 0, NOW), plans: low, use, now: NOW });
    expect(both.plan).toBe('premium');
  });

  it('says what the plan lets the session send in a conversation: every kind unless the plan turns one off', () => {
    const base = entitlementBase(rows, 1, false, 4, 7, NOW);
    // No plan sets a chat media switch: everything is on, the free plan's too.
    const all = buildEntitlements({ base, plans, use, now: NOW });
    expect(all.chatMedia).toEqual({ photos: true, voice: true, gifs: true });
    const free = buildEntitlements({ base: entitlementBase({ subs: [], wallet: [] }, 1, false, 0, 0, NOW), plans, use, now: NOW });
    expect(free.chatMedia).toEqual({ photos: true, voice: true, gifs: true });
    // A plan that turns one off: only that one, and only on that plan; true is the same as no row.
    const limited: PlanLike[] = plans.map((p) => (p.key === 'free' ? { ...p, features: { ...p.features, chat_gifs: false, chat_voice: false, chat_photos: true } } : p));
    const freeLimited = buildEntitlements({ base: entitlementBase({ subs: [], wallet: [] }, 1, false, 0, 0, NOW), plans: limited, use, now: NOW });
    expect(freeLimited.chatMedia).toEqual({ photos: true, voice: false, gifs: false });
    expect(entitlementsSchema.parse(freeLimited)).toEqual(freeLimited);
    expect(buildEntitlements({ base, plans: limited, use, now: NOW }).chatMedia).toEqual({ photos: true, voice: true, gifs: true });
    // Only a boolean false turns one off.
    const odd: PlanLike[] = plans.map((p) => (p.key === 'premium' ? { ...p, features: { ...p.features, chat_photos: 0 } } : p));
    expect(buildEntitlements({ base, plans: odd, use, now: NOW }).chatMedia.photos).toBe(true);
    // The wire object always carries it.
    expect(entitlementsSchema.safeParse({ ...all, chatMedia: undefined }).success).toBe(false);
  });

  it('has an ETag that moves with the rows, the configuration and the counters, and only with them', () => {
    const base = entitlementBase(rows, 1, false, 4, 7, NOW);
    const tag = entitlementsEtag(base, 'cfg1', use, NOW);
    expect(entitlementsEtag(entitlementBase(rows, 1, false, 4, 7, NOW), 'cfg1', use, NOW)).toBe(tag);
    expect(entitlementsEtag(base, 'cfg2', use, NOW)).not.toBe(tag);
    expect(entitlementsEtag(base, 'cfg1', { ...use, likes: 4 }, NOW)).not.toBe(tag);
    expect(entitlementsEtag({ ...base, n: 5 }, 'cfg1', use, NOW)).not.toBe(tag);
    expect(entitlementsEtag(base, 'cfg1', use, NOW + DAY)).not.toBe(tag);
    // What runs: its end and its kind.
    const boost = entitlementsEtag(base, 'cfg1', { ...use, boostEndsMs: NOW + 60_000, boostKind: 'boost' }, NOW);
    expect(boost).not.toBe(tag);
    expect(entitlementsEtag(base, 'cfg1', { ...use, boostEndsMs: NOW + 60_000, boostKind: 'spotlight' }, NOW)).not.toBe(boost);
  });

  it('stamps a spotlight with `:s` after its end, and reads a bare end as a boost', () => {
    expect(boostStamp(NOW + 1_800_000, 'boost')).toBe(String(NOW + 1_800_000));
    expect(boostStamp(NOW + 1_800_000, 'spotlight')).toBe(`${NOW + 1_800_000}:s`);
    expect(parseBoostStamp(boostStamp(NOW + 1_800_000, 'spotlight'), NOW)).toEqual({ endsMs: NOW + 1_800_000, kind: 'spotlight' });
    expect(parseBoostStamp(boostStamp(NOW + 1_800_000, 'boost'), NOW)).toEqual({ endsMs: NOW + 1_800_000, kind: 'boost' });
    // Written before spotlights had a stamp: a bare end, a boost.
    expect(parseBoostStamp(String(NOW + 5), NOW)).toEqual({ endsMs: NOW + 5, kind: 'boost' });
    // Ended, absent or not a stamp: nothing runs.
    for (const value of [String(NOW), `${NOW - 1}:s`, null, undefined, '', ':s', 'x', `${NOW + 5}:x`, `${NOW + 5}:s:s`, '-5', '1e20', ' 5'])
      expect(parseBoostStamp(value, NOW), String(value)).toBeNull();
  });

  it('counts boosts per calendar month', () => {
    expect(boostPeriod(Date.UTC(2026, 11, 31, 23, 59))).toMatchObject({ period: '202612', resetsAtMs: Date.UTC(2027, 0, 1) });
    expect(boostPeriod(Date.UTC(2027, 0, 1))).toMatchObject({ period: '202701' });
  });
});

describe('the catalogue in memory', () => {
  const plan = (over: Partial<CatalogPlan> & { id: number; key: string }): CatalogPlan => ({
    rank: 1, sort: 0, active: true, archivedAtMs: null, badge: 0, names: {}, descriptions: {}, features: {}, ...over,
  });
  const row = (over: Partial<StoreProductRow>): StoreProductRow => ({
    id: 1, store: 1, kind: 1, planId: 2, period: 'P1M', item: null, quantity: null, productId: 'sub.plus', basePlanId: 'm1', badge: 0, sort: 10, active: true, listPriceMinor: null, listCurrency: null, ...over,
  });
  const catalog = new StoreCatalog(
    [
      row({ id: 1 }),
      row({ id: 2, basePlanId: 'w1', period: 'P1W', sort: 9, badge: 1 }),
      row({ id: 3, basePlanId: 'm3', period: 'P3M', active: false }),
      row({ id: 4, store: 2, productId: 'sub.plus.12m', basePlanId: null, period: 'P12M' }),
      row({ id: 5, store: 1, kind: 2, planId: null, period: null, item: 2, quantity: 5, productId: 'cons.boost.5', basePlanId: null, sort: 40, badge: 2 }),
      row({ id: 6, store: 1, planId: 9, productId: 'sub.gold', basePlanId: 'x1', sort: 20 }),
      row({ id: 7, store: 1, planId: 7, productId: 'sub.old', basePlanId: 'm1', sort: 30 }),
    ],
    [plan({ id: 2, key: 'plus', rank: 1, sort: 2, names: { en: 'Plus', fa: 'پلاس' }, features: { see_likes: true, daily_likes: 100, chat_gifs: false } }),
     plan({ id: 9, key: 'gold', rank: 3, sort: 1, badge: 1, names: { fa: 'طلایی' }, descriptions: { en: 'Everything', tr: 'Her şey' } }),
     plan({ id: 7, key: 'old', rank: 4, active: false })],
    { planNames: { plus: { tr: 'Artı', en: 'Brand plus' } } },
  );

  it('finds rows by product and base plan, inactive ones included', () => {
    expect(catalog.find(1, 'sub.plus', 'm3')?.id).toBe(3);
    expect(catalog.find(1, 'sub.plus', null)).toBeUndefined();
    expect(catalog.find(2, 'sub.plus.12m', null)?.id).toBe(4);
    expect(catalog.find(1, 'cons.boost.5', null)?.id).toBe(5);
    expect(catalog.find(1, 'sub.nope', null)).toBeUndefined();
  });

  it('lists the active products of one store in order, with any plan on sale and none off sale', () => {
    const listing = catalog.listing('play', 'en');
    expect(listing.subscriptions).toEqual([
      { productId: 'sub.plus', basePlanId: 'w1', plan: 'plus', period: 'P1W', badge: 'popular', sort: 9 },
      { productId: 'sub.plus', basePlanId: 'm1', plan: 'plus', period: 'P1M', sort: 10 },
      { productId: 'sub.gold', basePlanId: 'x1', plan: 'gold', period: 'P1M', sort: 20 },
    ]);
    expect(listing.consumables).toEqual([{ productId: 'cons.boost.5', item: 'boost', quantity: 5, badge: 'best_value', sort: 40 }]);
    expect(catalog.listing('bazaar', 'en').subscriptions.map((s) => s.period)).toEqual(['P12M']);
    expect(catalog.listing('bazaar', 'en').plans.map((p) => p.key)).toEqual(['plus']);
  });

  it('previews what a store is going to sell: the rows with a list price, active or not, of the plans on sale', () => {
    // No list price anywhere: nothing to say.
    expect(catalog.preview('play', 'en')).toBeUndefined();
    const priced = new StoreCatalog(
      catalog.rows.map((r) => {
        if (r.id === 1) return { ...r, active: false, listPriceMinor: 89_000_000, listCurrency: 'IRR' };
        if (r.id === 5) return { ...r, active: false, listPriceMinor: 499, listCurrency: 'USD' };
        // A plan nobody can buy any more, and a price of nothing.
        if (r.id === 7) return { ...r, listPriceMinor: 1_000, listCurrency: 'IRR' };
        if (r.id === 6) return { ...r, listPriceMinor: 0, listCurrency: 'IRR' };
        return r;
      }),
      [plan({ id: 2, key: 'plus', names: { en: 'Plus' } }), plan({ id: 9, key: 'gold' }), plan({ id: 7, key: 'old', active: false })],
    );
    const preview = priced.preview('play', 'en')!;
    expect(preview.plans.map((p) => p.key)).toEqual(['plus']);
    expect(preview.subscriptions).toEqual([{ productId: 'sub.plus', basePlanId: 'm1', plan: 'plus', period: 'P1M', sort: 10, listPrice: { amountMinor: 89_000_000, currency: 'IRR' } }]);
    expect(preview.consumables).toEqual([{ productId: 'cons.boost.5', item: 'boost', quantity: 5, badge: 'best_value', sort: 40, listPrice: { amountMinor: 499, currency: 'USD' } }]);
    expect(priced.preview('bazaar', 'en')).toBeUndefined();
    // What is not active is still not on sale.
    expect(priced.listing('play', 'en').subscriptions.map((s) => s.basePlanId)).toEqual(['w1', 'x1']);
  });

  it('describes each plan on sale in the asked language, then Persian, then English, with every switch and quota', () => {
    const en = catalog.listing('play', 'en').plans;
    expect(en.map((p) => p.key)).toEqual(['gold', 'plus']);
    expect(en[0]).toMatchObject({ key: 'gold', rank: 3, sort: 1, name: 'طلایی', description: 'Everything', badge: 'popular' });
    expect(en[1]).toMatchObject({ key: 'plus', name: 'Plus' });
    expect(en[1]!.description).toBeUndefined();
    expect(en[1]!.features).toMatchObject({ see_likes: true, travel_mode: false, audio_calls: true, video_calls: true, chat_photos: true, chat_voice: true, chat_gifs: false });
    expect(en[1]!.quotas).toEqual({ daily_likes: 100, weekly_superlikes: 0, daily_dm: 0, weekly_dm_gift: 0, monthly_boosts: 0 });
    const tr = catalog.listing('play', 'tr').plans;
    // The plan's own names win; the brand's names fill a locale the plan lacks.
    expect(tr.find((p) => p.key === 'plus')?.name).toBe('Artı');
    expect(tr.find((p) => p.key === 'gold')).toMatchObject({ name: 'طلایی', description: 'Her şey' });
    expect(catalog.listing('play', 'fa').plans.find((p) => p.key === 'plus')?.name).toBe('پلاس');
    expect(catalog.listing('play', 'en')).toBe(catalog.listing('play', 'en'));
  });

  it('moves its version with any plan field, product field or brand name', () => {
    const plans = [plan({ id: 2, key: 'plus' }), plan({ id: 9, key: 'gold' })];
    const base = new StoreCatalog(catalog.rows, plans);
    expect(new StoreCatalog(catalog.rows, plans).version).toBe(base.version);
    expect(new StoreCatalog(catalog.rows, [plan({ id: 2, key: 'plus' })]).version).not.toBe(base.version);
    expect(new StoreCatalog(catalog.rows, [plan({ id: 2, key: 'plus', features: { daily_likes: 1 } }), plans[1]!]).version).not.toBe(base.version);
    expect(new StoreCatalog(catalog.rows, [plan({ id: 2, key: 'plus', descriptions: { fa: 'x' } }), plans[1]!]).version).not.toBe(base.version);
    expect(new StoreCatalog(catalog.rows, plans, { planNames: { plus: { en: 'P' } } }).version).not.toBe(base.version);
    expect(new StoreCatalog(catalog.rows.map((r) => (r.id === 1 ? { ...r, sort: 99 } : r)), plans).version).not.toBe(base.version);
  });

  it('keeps an archived or inactive plan out of the listing, and its products findable', () => {
    const archived = new StoreCatalog(catalog.rows, [plan({ id: 2, key: 'plus' }), plan({ id: 9, key: 'gold', active: false, archivedAtMs: NOW })]);
    expect(archived.listing('play', 'en').plans.map((p) => p.key)).toEqual(['plus']);
    expect(archived.listing('play', 'en').subscriptions.some((s) => s.plan === 'gold')).toBe(false);
    expect(archived.find(1, 'sub.gold', 'x1')?.id).toBe(6);
    expect(catalog.find(1, 'sub.old', 'm1')?.id).toBe(7);
    expect(new StoreCatalog(catalog.rows, [plan({ id: 2, key: 'free' })]).listing('play', 'en').subscriptions).toEqual([]);
  });
});

describe('the fake store and the helpers', () => {
  it('refuses a signature that does not verify and reads the account reference from one that does', () => {
    const store = new FakeStoreVerifier('bazaar');
    expect(() => store.inspect({ store: 'bazaar', productId: 'sub.plus.1m', purchaseToken: 'tok-0001', kind: 'subscription', signature: 'AAAA' })).toThrow(StoreError);
    expect(store.inspect({ store: 'bazaar', productId: 'sub.plus.1m', purchaseToken: 'tok-0001', kind: 'subscription', signature: 'fake-sig-abcdefghijklm' })).toEqual({
      productId: 'sub.plus.1m',
      accountRef: 'abcdefghijklm',
    });
    expect(store.calls).toEqual([]);
  });

  it('hashes tokens as the database stores them and maps states to codes', () => {
    expect(tokenHash('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect([stateCode('pending'), stateCode('active'), stateCode('revoked'), stateCode('purchased'), stateCode('consumed')]).toEqual([1, 2, 8, 12, 10]);
  });

  it('retries with growing gaps and stops at the deadline', () => {
    expect(retryPlan(0, 0, 1_000_000)).toEqual({ action: 'retry', atMs: 30_000 });
    expect(retryPlan(20, 0, 10 * 3_600_000)).toEqual({ action: 'retry', atMs: 30 * 60_000 });
    expect(retryPlan(3, 999_000, 1_000_000)).toEqual({ action: 'retry', atMs: 1_000_000 });
    expect(retryPlan(3, 1_000_000, 1_000_000)).toEqual({ action: 'give_up' });
  });
});
