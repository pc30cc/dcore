import type { AdminPlan, AdminProductItem, AdminProductList, AdminShop } from '@app/shared';
import { plan } from './panel';

/** The plans and what is sold of them, as the admin API answers them, for the tests of the plans and the prices. */

/** A price as the API carries it: ISO 4217 minor units of the rial, a hundred to the rial. */
export const toman = (amount: number) => ({ amountMinor: amount * 1_000, currency: 'IRR' });

export const free = plan('free', { names: { fa: 'رایگان', en: 'Free', tr: 'Ücretsiz' } });
const plusFlags = { ...free.features, see_likes: true, profile_views: true, second_look: true, rewind: true, read_receipts: true, incognito: true, advanced_filters: true };
export const plus = plan('plus', {
  rank: 1,
  sort: 1,
  names: { fa: 'پلاس', en: 'Plus', tr: 'Plus' },
  features: plusFlags,
  quotas: { daily_likes: 100, weekly_superlikes: 5, daily_dm: 10, weekly_dm_gift: 0, monthly_boosts: 1 },
  holders: { people: 412, paid: 400, lastEndsAt: '2027-01-20T10:00:00.000Z' },
});
export const premium = plan('premium', {
  rank: 2,
  sort: 2,
  names: { fa: 'پریمیوم', en: 'Premium', tr: 'Premium' },
  features: { ...plusFlags, priority_likes: true, travel_mode: true },
  quotas: { daily_likes: -1, weekly_superlikes: -1, daily_dm: -1, weekly_dm_gift: 0, monthly_boosts: 4 },
});

/** A later Plus that waits to be sold in the place of the one people have. */
export const plusOfNow: AdminPlan = { ...plus, replacedBy: 'plus_2' };
export const plusToCome = plan('plus_2', { rank: 1, sort: 1, active: false, onSale: false, names: plus.names, features: plus.features, quotas: { ...plus.quotas, daily_likes: 80 } });

let made = 0;
/** A product of Cafe Bazaar: a month of Plus unless it says otherwise. */
export function productOf(overrides: Partial<AdminProductItem> = {}): AdminProductItem {
  made += 1;
  return {
    id: String(100 + made),
    store: 'bazaar',
    kind: 'subscription',
    productId: 'sub.plus.1m',
    basePlanId: null,
    plan: 'plus',
    period: 'P1M',
    item: null,
    quantity: null,
    badge: null,
    sort: 10,
    active: true,
    listPrice: toman(89_000),
    shownPrice: null,
    hasPurchases: false,
    updatedAt: '2026-11-09T12:00:00.000Z',
    inApp: 'sale',
    ...overrides,
  };
}

export const packOf = (item: 'dm' | 'superlike' | 'boost' | 'spotlight', quantity: number, overrides: Partial<AdminProductItem> = {}): AdminProductItem =>
  productOf({ kind: 'consumable', productId: `cons.${item}.${quantity}`, plan: null, period: null, item, quantity, ...overrides });

/** What `GET /v1/admin/store-products` answers: Cafe Bazaar connected and selling unless it says otherwise. */
export function shopWith(items: AdminProductItem[], bazaar: Partial<AdminShop> = {}): AdminProductList {
  return {
    items,
    shops: [
      { store: 'play', connected: false, state: 'empty' },
      { store: 'bazaar', connected: true, state: 'sale', ...bazaar },
    ],
  };
}
