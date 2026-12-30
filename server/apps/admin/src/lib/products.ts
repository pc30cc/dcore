import {
  FREE_PLAN_KEY,
  billingPeriodSchema,
  textDirection,
  type AdminPlan,
  type AdminProduct,
  type AdminProductCreate,
  type AdminProductItem,
  type AdminProductList,
  type AdminProductUpdate,
  type AdminShop,
  type AppStore,
  type Locale,
  type WalletItem,
} from '@app/shared';
import { useQuery } from '@tanstack/react-query';
import type { MessageKey } from '@/i18n/messages';
import type { Translate } from '@/i18n/translate';
import { apiRequest } from './api';
import { formatNumber } from './format';
import { priceOfToman, tomanOf, type Price } from './money';
import { nameBeforeNumber, planNameBeside, waitsFor } from './plans';
import { queryClient, queryKeys } from './queries';

/**
 * What the app sells, as the panel works with it: every product under the
 * name people know it by (never its id), in the three groups of the page,
 * its price in toman only, what people see of it now and why, and the
 * requests that change it. The app is sold on Cafe Bazaar, so that store is
 * the one meant everywhere; another is there only once it sells something.
 */

export type BillingPeriod = (typeof billingPeriodSchema.options)[number];
/** The periods Cafe Bazaar sells: no weekly one. */
export const billingPeriods: readonly BillingPeriod[] = billingPeriodSchema.options.filter((period) => period !== 'P1W');
/** What a pack holds, what is sold most first. */
export const walletItems: readonly WalletItem[] = ['dm', 'superlike', 'boost', 'spotlight'];

export const mainStore: AppStore = 'bazaar';

// ─── Reads ──────────────────────────────────────────────────────────────────

/** Every product of every store and what the app shows of it now. */
export function useShop(enabled = true) {
  return useQuery({
    queryKey: queryKeys.products,
    queryFn: ({ signal }) => apiRequest<AdminProductList>('/v1/admin/store-products', { signal }),
    enabled,
  });
}

/** After a write of a product or a plan: what the app shows of one can change what it shows of all. */
export async function refreshShop(): Promise<void> {
  await Promise.all([queryClient.invalidateQueries({ queryKey: queryKeys.products }), queryClient.invalidateQueries({ queryKey: queryKeys.plans })]);
}

export const shopOf = (list: AdminProductList | undefined, store: AppStore = mainStore): AdminShop | null => list?.shops.find((shop) => shop.store === store) ?? null;

/** The other stores that sell something: a product there is on, has a price or was bought once. */
export function otherStores(list: AdminProductList): AppStore[] {
  return [...new Set(list.items.filter((item) => item.store !== mainStore && (item.active || item.hasPurchases || item.listPrice !== null)).map((item) => item.store))];
}

// ─── Their groups and names ─────────────────────────────────────────────────

export type ProductGroup = 'subscriptions' | 'messages' | 'extras';
export const productGroups: readonly ProductGroup[] = ['subscriptions', 'messages', 'extras'];

export const groupOf = (product: Pick<AdminProduct, 'kind' | 'item'>): ProductGroup => (product.kind === 'subscription' ? 'subscriptions' : product.item === 'dm' ? 'messages' : 'extras');

/** What is worth a row of its own: on, with a price, or bought once. The rest is a list of things that could be sold. */
export const isInUse = (product: AdminProduct): boolean => product.active || product.listPrice !== null || product.hasPurchases;

/** The months of a period; 0 for one counted otherwise (a week). */
export const monthsOf = (period: string | null): number => Number(/^P(\d+)M$/.exec(period ?? '')?.[1] ?? 0);

/** How much of its thing a product is: the months of a subscription, the pieces of a pack. */
const sizeOf = (product: AdminProduct): number => (product.kind === 'subscription' ? monthsOf(product.period) : (product.quantity ?? 0));

/** The products of a group as a person looks for them: plan by plan (the best last, one that waits after the one it takes the place of), thing by thing, the smaller before the larger. */
export function productsOf<P extends AdminProduct>(items: readonly P[], group: ProductGroup, plans: readonly AdminPlan[]): P[] {
  const rank = new Map(plans.map((plan) => [plan.key, (waitsFor(plan, plans)?.rank ?? plan.rank - 0.5) + 0.5]));
  const place = (item: P) => (item.kind === 'subscription' ? (rank.get(item.plan ?? '') ?? 0) : walletItems.indexOf(item.item!));
  return items.filter((item) => groupOf(item) === group).sort((a, b) => place(a) - place(b) || sizeOf(a) - sizeOf(b) || Number(a.id) - Number(b.id));
}

/** What a plan is sold as in the app's own store: the periods that are on or have a price, the shorter first. */
export function productsOfPlan<P extends AdminProduct>(plan: Pick<AdminPlan, 'key'>, items: readonly P[]): P[] {
  return items.filter((item) => item.store === mainStore && item.plan === plan.key && isInUse(item)).sort((a, b) => sizeOf(a) - sizeOf(b));
}

/** Its name for people: «پلاس، ۳ ماهه», «۳۰ پیام»; «پلاس تازه، ۳ ماهه» while its plan waits to take the place of the one before. */
export function productName(t: Translate, locale: Locale, product: Pick<AdminProduct, 'kind' | 'plan' | 'period' | 'item' | 'quantity'>, plans: readonly AdminPlan[]): string {
  if (product.kind === 'subscription') {
    const plan = plans.find((item) => item.key === product.plan);
    const name = plan ? planNameBeside(t, locale, plan, plans) : (product.plan ?? '');
    return t('product.name.subscription', { plan: nameBeforeNumber(name, locale), period: periodName(t, product.period) });
  }
  return packName(t, locale, product.item, product.quantity ?? 0);
}

/**
 * That name as a value of a notice: a notice isolates each value, and one
 * made of parts would lose its reading order there (parts isolated on their
 * own give it no direction), so it brings the language's.
 */
export function productNameInNotice(...of: Parameters<typeof productName>): string {
  const name = productName(...of);
  return textDirection(of[1]) === 'rtl' ? `\u2067${name}\u2069` : name;
}

/** «۳ ماهه»; a period this panel does not know is written as it is. */
export function periodName(t: Translate, period: string | null): string {
  return (billingPeriodSchema.options as readonly string[]).includes(period ?? '') ? t(`period.${period as BillingPeriod}`) : (period ?? '');
}

/** «۳۰ پیام». */
export function packName(t: Translate, locale: Locale, item: WalletItem | null, count: number): string {
  if (item === null) return formatNumber(count, locale);
  return t(`pack.${item}`, { count: formatNumber(count, locale) });
}

/** The toman one month, or one piece, of it comes to (the rest of a toman left off); null for one of a thing, and without a price in toman. */
export function tomanEach(product: AdminProduct): number | null {
  const [toman, size] = [tomanOf(product.listPrice), sizeOf(product)];
  return toman === null || size < 2 ? null : Math.floor(toman / size);
}

// ─── What people see of it, and why ─────────────────────────────────────────

/** What people see of a product now and why, in the panel's words. */
export function seenText(item: AdminProductItem, shop: AdminShop | null, plans: readonly AdminPlan[]): { key: MessageKey; tone: 'green' | 'amber' | 'gray' } {
  if (item.inApp === 'sale') return { key: 'product.seen.sale', tone: 'green' };
  if (item.inApp === 'preview') return { key: shop?.connected === false ? 'product.seen.preview.notConnected' : 'product.seen.preview', tone: 'amber' };
  const plan = item.plan === null ? null : (plans.find((other) => other.key === item.plan) ?? null);
  if (plan !== null && plan.archivedAt !== null) return { key: 'product.seen.archived', tone: 'gray' };
  if (plan !== null && waitsFor(plan, plans) !== null) return { key: 'product.seen.waiting', tone: 'amber' };
  if (plan !== null && !plan.active) return { key: 'product.seen.planOff', tone: item.active ? 'amber' : 'gray' };
  if (item.listPrice === null && (item.active || shop?.state !== 'sale')) return { key: 'product.seen.noPrice', tone: item.active ? 'amber' : 'gray' };
  return { key: 'product.seen.off', tone: 'gray' };
}

/** Another price than the panel's stood in the store at the newest purchase. */
export function otherPriceInStore(product: AdminProduct): Price | null {
  const { shownPrice, listPrice } = product;
  if (shownPrice === null || (listPrice !== null && shownPrice.currency === listPrice.currency && shownPrice.amountMinor === listPrice.amountMinor)) return null;
  return shownPrice;
}

/**
 * The products the app puts beside this one to choose from: the periods of
 * its plan, or the packs of its thing. One of them is chosen before anybody
 * touches it ("our offer" among the periods).
 */
export function besideOf<P extends AdminProduct>(product: AdminProduct, items: readonly P[]): P[] {
  return items.filter((item) => item.id !== product.id && item.store === product.store && item.kind === product.kind && item.plan === product.plan && item.item === product.item);
}

export const isOffered = (product: AdminProduct): boolean => product.badge === 'popular' || product.badge === 'best_value';

// ─── Prices as they are typed ───────────────────────────────────────────────

/** More than anybody asks for a pack; a typing error. */
export const PRICE_MAX_TOMAN = 100_000_000;

/** So much more than before that it was probably written in rials. */
export const looksLikeRials = (before: Price | null, toman: number): boolean => {
  const was = tomanOf(before);
  return was !== null && was > 0 && toman >= was * 5;
};

// ─── New ones ───────────────────────────────────────────────────────────────

/** What a new product is of: a plan for a period, or a number of one thing. */
export type NewProduct = { kind: 'subscription'; plan: string; period: BillingPeriod } | { kind: 'consumable'; item: WalletItem; quantity: number };

/** The same thing in the store already, which is changed instead of made again. */
export function sameProduct<P extends AdminProduct>(made: NewProduct, items: readonly P[]): P | null {
  return (
    items.find(
      (item) =>
        item.store === mainStore &&
        item.kind === made.kind &&
        (made.kind === 'subscription' ? item.plan === made.plan && item.period === made.period : item.item === made.item && item.quantity === made.quantity),
    ) ?? null
  );
}

/** The id a new product gets by itself, spelled as the others are (`sub.plus.3m`, `cons.dm.50`); a taken one gets a number. */
export function newProductId(made: NewProduct, items: readonly AdminProduct[]): string {
  const taken = new Set(items.filter((item) => item.store === mainStore).map((item) => item.productId));
  const base = made.kind === 'subscription' ? `sub.${made.plan.replaceAll('_', '')}.${monthsOf(made.period)}m` : `cons.${made.item}.${made.quantity}`;
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}.${n}`;
  return id;
}

/** Its place in the app's list: right after the next smaller of its kind (of two in one place the app shows the smaller first). */
export function newProductSort(made: NewProduct, items: readonly AdminProduct[]): number {
  const size = made.kind === 'subscription' ? monthsOf(made.period) : made.quantity;
  const beside = items
    .filter((item) => item.store === mainStore && item.kind === made.kind && (made.kind === 'subscription' ? item.plan === made.plan : item.item === made.item))
    .sort((a, b) => sizeOf(a) - sizeOf(b));
  const smaller = beside.filter((item) => sizeOf(item) <= size).at(-1);
  return (smaller ?? beside[0])?.sort ?? 0;
}

/** `POST /v1/admin/store-products`: made off; it is turned on once it exists in the store's console. */
export function productCreateBody(made: NewProduct, productId: string, toman: number, items: readonly AdminProduct[]): AdminProductCreate {
  return { ...made, store: mainStore, productId, sort: newProductSort(made, items), active: false, listPrice: priceOfToman(toman) };
}

/** Plans a subscription may be made for: not free, not archived. */
export function sellablePlans(plans: readonly AdminPlan[]): AdminPlan[] {
  return plans.filter((plan) => plan.key !== FREE_PLAN_KEY && plan.archivedAt === null).sort((a, b) => a.rank - b.rank);
}

// ─── Writes ─────────────────────────────────────────────────────────────────

export const createProduct = (body: AdminProductCreate): Promise<AdminProduct> => apiRequest<AdminProduct>('/v1/admin/store-products', { method: 'POST', body });

export const updateProduct = (id: string, body: AdminProductUpdate): Promise<AdminProduct> => apiRequest<AdminProduct>(`/v1/admin/store-products/${id}`, { method: 'PATCH', body });

/**
 * Turns a product on or off. A price said while turning on goes in the same
 * request: a product of a store that tells nobody what was paid is never on
 * without one.
 */
export function switchProduct(product: AdminProduct, on: boolean, toman?: number): Promise<AdminProduct> {
  if (on && toman !== undefined && toman !== tomanOf(product.listPrice)) return updateProduct(product.id, { active: true, listPrice: priceOfToman(toman) });
  return apiRequest<AdminProduct>(`/v1/admin/store-products/${product.id}/${on ? 'activate' : 'deactivate'}`, { method: 'POST' });
}

/** Makes this the one that is chosen first among those beside it (or no longer): there is one at most, so the one before goes first. */
export async function offerProduct(product: AdminProduct, offered: boolean, items: readonly AdminProduct[]): Promise<void> {
  if (offered) for (const other of besideOf(product, items)) if (isOffered(other)) await updateProduct(other.id, { badge: null });
  if (offered ? product.badge !== 'popular' : isOffered(product)) await updateProduct(product.id, { badge: offered ? 'popular' : null });
}
