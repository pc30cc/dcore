import type { AdminProductItem, AdminProductList } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { translate } from '../src/i18n/translate';
import {
  looksLikeRials,
  newProductId,
  newProductSort,
  otherPriceInStore,
  otherStores,
  productCreateBody,
  productName,
  productsOf,
  sameProduct,
  seenText,
  sellablePlans,
  shopOf,
  tomanEach,
} from '../src/lib/products';
import { free, packOf, plus, plusOfNow, plusToCome, premium, productOf, shopWith, toman } from './catalogFixtures';
import { adminWith, fakeApi, owner, plan, planList, problem, renderPanel, resetPanel, signInAs, wholeText, type Handler } from './panel';

/**
 * What the app sells and for how much: the app's own words, toman only, the
 * price in the row on a phone too, what people see now and why, and the one
 * question before something is on. A store's id is never a name.
 */

const legacy = plan('legacy', { rank: 3, active: false, onSale: false, archivedAt: '2026-11-01T00:00:00.000Z' });
const plans = [free, plus, premium, legacy];

const plusMonth = productOf({ id: '1', productId: 'sub.plus.1m' });
const plusQuarter = productOf({ id: '2', productId: 'sub.plus.3m', period: 'P3M', listPrice: toman(219_000) });
const plusYear = productOf({ id: '3', productId: 'sub.plus.12m', period: 'P12M', listPrice: null, active: false, inApp: 'hidden' });
const premiumMonth = productOf({ id: '4', productId: 'sub.premium.1m', plan: 'premium', listPrice: toman(149_000) });
const thirty = packOf('dm', 30, { id: '5', listPrice: toman(39_000) });
const hundred = packOf('dm', 100, { id: '6', listPrice: toman(99_000) });
const fiveLikes = packOf('superlike', 5, { id: '7', listPrice: null, active: false, inApp: 'hidden' });
const inPlay = productOf({ id: '8', store: 'play', productId: 'sub.plus', basePlanId: 'm1', listPrice: null, active: false, inApp: 'hidden' });
const everything = [plusMonth, plusQuarter, plusYear, premiumMonth, thirty, hundred, fiveLikes, inPlay];

function shop(items: AdminProductItem[] = everything, handlers: Record<string, Handler> = {}, bazaar: Parameters<typeof shopWith>[1] = {}) {
  return fakeApi({ 'GET /v1/admin/plans': () => planList(plans), 'GET /v1/admin/store-products': () => shopWith(items, bazaar), ...handlers });
}

beforeEach(() => {
  resetPanel();
  signInAs(owner);
});

const group = async (name: string) => within(await screen.findByRole('region', { name }));
const rows = async (name: string) => within((await group(name)).getByRole('list')).getAllByRole('listitem');
/** What it says, without the marks that keep a number whole in a line from right to left. */
const said = (element: Element) => element.textContent.replace(/[\u2066-\u2069]/g, '').trim();

describe('what is sold, in people’s words', () => {
  const t = (key: Parameters<typeof translate>[1], values?: Parameters<typeof translate>[2]) => translate('fa', key, values).replace(/[\u2066-\u2069]/g, '');

  it('names a product by what it is, never by its id', () => {
    const said = (product: AdminProductItem, among = plans) => productName(t, 'fa', product, among);
    expect(said(plusQuarter)).toBe('پلاس، ۳ ماهه');
    expect(said(thirty)).toBe('۳۰ پیام');
    expect([packOf('superlike', 5), packOf('boost', 1), packOf('spotlight', 1)].map((pack) => said(pack))).toEqual(['۵ سوپرلایک', '۱ بوست', '۱ نمایش ویژه']);
    expect(said(productOf({ plan: 'plus_2' }), [free, plusOfNow, plusToCome])).toBe('پلاس تازه، ۱ ماهه');
    expect(said(productOf({ plan: 'plus' }), [free, plusOfNow, plusToCome])).toBe('پلاس، ۱ ماهه');
  });

  it('sets a plan’s name in the other script apart, so the number of months stays with its word', () => {
    const vip = [{ ...plus, names: { fa: 'VIP', en: 'ویژه' } }];
    expect(productName((key, values) => translate('fa', key, values), 'fa', plusQuarter, vip)).toBe('\u2068VIP\u2069، ۳ ماهه');
    expect(productName((key, values) => translate('en', key, values), 'en', plusQuarter, vip)).toBe('\u2068ویژه\u2069, 3 months');
    expect(productName((key, values) => translate('fa', key, values), 'fa', plusQuarter, plans)).toBe('پلاس، ۳ ماهه');
  });

  it('puts the plans from the smallest to the best, then the smaller before the larger', () => {
    const waiting = productOf({ id: '60', plan: 'plus_2', active: false });
    const order = productsOf([premiumMonth, plusQuarter, waiting, thirty, plusMonth], 'subscriptions', [free, plusOfNow, plusToCome, premium]);
    expect(order.map((product) => product.id)).toEqual(['1', '2', '60', '4']);
    expect(productsOf([packOf('boost', 1, { id: '61' }), packOf('superlike', 15, { id: '62' }), fiveLikes], 'extras', plans).map((product) => product.id)).toEqual(['7', '62', '61']);
  });

  it('says what a month or a piece of it comes to, in whole toman', () => {
    expect(tomanEach(plusQuarter)).toBe(73_000);
    expect(tomanEach(productOf({ period: 'P6M', listPrice: toman(599_000) }))).toBe(99_833);
    expect(tomanEach(thirty)).toBe(1_300);
    expect(tomanEach(plusMonth)).toBeNull();
    expect(tomanEach(plusYear)).toBeNull();
  });

  it('says why something is not seen', () => {
    const list = shopWith(everything);
    const seen = (product: AdminProductItem, from: AdminProductList = list, among = plans) => seenText(product, shopOf(from), among).key;
    expect(seen(plusMonth)).toBe('product.seen.sale');
    expect(seen({ ...plusMonth, inApp: 'preview' })).toBe('product.seen.preview');
    expect(seen({ ...plusMonth, inApp: 'preview' }, shopWith([], { connected: false, state: 'preview' }))).toBe('product.seen.preview.notConnected');
    const hidden = (overrides: Partial<AdminProductItem>) => productOf({ inApp: 'hidden', ...overrides });
    expect(seen(hidden({ active: false }))).toBe('product.seen.off');
    expect(seen(hidden({ listPrice: null }))).toBe('product.seen.noPrice');
    expect(seen(hidden({ plan: 'legacy', active: false }))).toBe('product.seen.archived');
    expect(seen(hidden({}), list, [free, { ...plus, active: false }])).toBe('product.seen.planOff');
    expect(seen(hidden({ plan: 'plus_2', active: false }), list, [free, plusOfNow, plusToCome])).toBe('product.seen.waiting');
  });

  it('counts another store only once something is sold in it', () => {
    expect(otherStores(shopWith(everything))).toEqual([]);
    for (const overrides of [{ active: true }, { listPrice: { amountMinor: 499, currency: 'USD' } }, { hasPurchases: true }]) expect(otherStores(shopWith([plusMonth, { ...inPlay, ...overrides }]))).toEqual(['play']);
  });

  it('notices another price in the store than the one here, and one written in rials', () => {
    expect(otherPriceInStore(plusMonth)).toBeNull();
    expect(otherPriceInStore({ ...plusMonth, shownPrice: toman(89_000) })).toBeNull();
    expect(otherPriceInStore({ ...plusMonth, shownPrice: toman(99_000) })).toEqual(toman(99_000));
    expect(looksLikeRials(toman(89_000), 890_000)).toBe(true);
    expect(looksLikeRials(toman(89_000), 119_000)).toBe(false);
    expect(looksLikeRials(null, 890_000)).toBe(false);
  });

  it('makes a new one its id and its place itself, off, its price in the whole minor units the API wants', () => {
    const pack = { kind: 'consumable', item: 'dm', quantity: 50 } as const;
    expect(newProductId(pack, everything)).toBe('cons.dm.50');
    expect(newProductId({ ...pack, quantity: 30 }, everything)).toBe('cons.dm.30.2');
    expect(newProductId({ kind: 'subscription', plan: 'plus_2', period: 'P1M' }, everything)).toBe('sub.plus2.1m');
    expect(newProductSort(pack, [{ ...thirty, sort: 40 }, { ...hundred, sort: 50 }])).toBe(40);
    expect(productCreateBody(pack, 'cons.dm.50', 59_000, everything)).toEqual({ kind: 'consumable', item: 'dm', quantity: 50, store: 'bazaar', productId: 'cons.dm.50', sort: 10, active: false, listPrice: { amountMinor: 59_000_000, currency: 'IRR' } });
    expect(sameProduct(pack, everything)).toBeNull();
    expect(sameProduct({ ...pack, quantity: 30 }, everything)?.id).toBe('5');
    // Another store's row is not the same thing.
    expect(sameProduct({ kind: 'subscription', plan: 'plus', period: 'P1M' }, [inPlay])).toBeNull();
    // Nothing is sold of the free plan or of one put away.
    expect(sellablePlans([premium, legacy, free, plus]).map((item) => item.key)).toEqual(['plus', 'premium']);
  });
});

describe('the prices page', () => {
  it('has three groups in the app’s words, each row with its price in toman and what people see of it', async () => {
    renderPanel('/revenue/products', shop(), { locale: 'fa' });
    expect((await rows('اشتراک‌ها')).map(said)).toEqual(['پلاس، ۱ ماهه۸۹٬۰۰۰ توماندر اپ فروخته می‌شود', 'پلاس، ۳ ماهه۲۱۹٬۰۰۰ تومانماهی ۷۳٬۰۰۰ توماندر اپ فروخته می‌شود', 'پریمیوم، ۱ ماهه۱۴۹٬۰۰۰ توماندر اپ فروخته می‌شود']);
    expect((await rows('بسته‌های پیام')).map(said)).toEqual(['۳۰ پیام۳۹٬۰۰۰ توماندانه‌ای ۱٬۳۰۰ توماندر اپ فروخته می‌شود', '۱۰۰ پیام۹۹٬۰۰۰ توماندانه‌ای ۹۹۰ توماندر اپ فروخته می‌شود']);
    const extras = await group('سوپرلایک و بوست و نمایش ویژه');
    expect(extras.getByText('هنوز چیزی از این‌ها قیمت ندارد')).toBeTruthy();
    const page = said(screen.getByRole('main'));
    expect(page).not.toMatch(/ریال|لایک طلایی|سوپر لایک|[A-Za-z0-9]/);
    // Whose price it is that people pay is said once.
    expect(page.match(/پنل کافه‌بازار/g)).toHaveLength(1);
  });

  it('shows the price of every row on a phone too: nothing of it waits for a wider screen', async () => {
    renderPanel('/revenue/products', shop(), { locale: 'fa' });
    await rows('اشتراک‌ها');
    const priced = everything.filter((product) => product.listPrice !== null);
    const figures = priced.map((product) => screen.getByText(new Intl.NumberFormat('fa-IR').format(product.listPrice!.amountMinor / 1_000)));
    expect(figures).toHaveLength(5);
    for (const figure of figures) {
      for (let element: Element | null = figure; element && element !== document.body; element = element.parentElement) {
        expect([...element.classList].filter((name) => /^(hidden|max-\w+:hidden|sr-only)$/.test(name)), figure.textContent).toEqual([]);
      }
    }
  });

  it('keeps what has no price and was never sold folded, and opens it on a tap', async () => {
    const user = userEvent.setup();
    renderPanel('/revenue/products', shop());
    const subscriptions = await group('Plans');
    expect(subscriptions.queryByText('Plus, 12 months')).toBeNull();
    await user.click(subscriptions.getByRole('button', { name: 'Show 1 more that is off' }));
    const row = subscriptions.getByText('Plus, 12 months').closest('li')!;
    expect(row.textContent).toContain('No price');
    expect(within(row).getByRole('switch', { name: 'Sell Plus, 12 months' }).getAttribute('aria-checked')).toBe('false');
  });

  it('says why nobody can buy, and where that is put right', async () => {
    signInAs({ ...owner, permissions: [...owner.permissions, 'config.providers'] });
    const preview = everything.map((product) => ({ ...product, inApp: product.active ? ('preview' as const) : product.inApp }));
    renderPanel('/revenue/products', shop(preview, {}, { connected: false, state: 'preview' }));
    await screen.findByText('Only the prices are seen for now; nobody can buy');
    expect(screen.getByText('Because this server is not connected to Cafe Bazaar yet.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Connect' }).getAttribute('href')).toBe('/app/providers');
    expect(screen.getAllByText('Preview, because Cafe Bazaar is not connected yet')).toHaveLength(5);
  });

  it('is Cafe Bazaar’s; the other store is a tap away only once it sells something', async () => {
    const user = userEvent.setup();
    const first = renderPanel('/revenue/products?store=play', shop());
    await rows('Plans');
    expect(screen.queryByRole('radiogroup', { name: 'Store' })).toBeNull();
    expect(screen.queryByText('Google Play')).toBeNull();
    first.unmount();
    resetPanel();
    signInAs(owner);
    const { router } = renderPanel('/revenue/products', shop([...everything.filter((product) => product !== inPlay), { ...inPlay, active: true, listPrice: { amountMinor: 499, currency: 'USD' }, inApp: 'sale' }]));
    expect(await rows('Plans')).toHaveLength(3);
    const stores = within(screen.getByRole('radiogroup', { name: 'Store' }));
    expect(stores.getAllByRole('radio').map((store) => [store.textContent, store.getAttribute('aria-checked')])).toEqual([['Cafe Bazaar', 'true'], ['Google Play', 'false']]);
    await user.click(stores.getByRole('radio', { name: 'Google Play' }));
    expect(router.state.location.search).toBe('?store=play');
    await waitFor(async () => expect((await rows('Plans')).map(said)).toEqual(['Plus, 1 month$4.99 Sold in the app']));
  });

  it('warns when the store showed another price than the one here', async () => {
    renderPanel('/revenue/products', shop([{ ...plusMonth, shownPrice: toman(99_000) }, plusQuarter]));
    expect(await screen.findAllByText('At the latest purchase, Cafe Bazaar showed 99,000 toman.')).toHaveLength(1);
  });

  it('shows everything and changes nothing for anybody but an owner', async () => {
    signInAs(adminWith(['billing.read', 'billing.catalog']));
    renderPanel('/revenue/products', shop());
    const [first] = await rows('Plans');
    expect(within(first!).getByText('89,000')).toBeTruthy();
    expect(within(first!).getByText('On')).toBeTruthy();
    expect(screen.queryAllByRole('switch')).toEqual([]);
    expect(within(first!).getByRole<HTMLButtonElement>('button').disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'New pack or price' })).toBeNull();
  });

  it('opens the form of a new one from its address for an owner only', async () => {
    const { unmount } = renderPanel('/revenue/products?new=plus', shop());
    expect(await screen.findByRole('dialog', { name: 'What do you sell?' })).toBeTruthy();
    unmount();
    resetPanel();
    signInAs(adminWith(['billing.read', 'billing.catalog']));
    renderPanel('/revenue/products?new=plus', shop());
    await rows('Plans');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('is not there without the right to it', async () => {
    signInAs(adminWith(['users.read']));
    const api = shop();
    renderPanel('/revenue/products', api);
    await screen.findByRole('navigation', { name: 'Sections' });
    expect(document.body.textContent).not.toMatch(/toman/);
    expect(api.of('GET /v1/admin/store-products')).toHaveLength(0);
  });
});

describe('a price', () => {
  const open = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
    await user.click(await screen.findByRole('button', { name }));
    return within(await screen.findByRole('dialog', { name }));
  };

  it('is written in toman, in any digits, and goes out as whole minor units; the store’s console is not forgotten', async () => {
    let sent: unknown;
    const api = shop(everything, {
      'PATCH /v1/admin/store-products/1': ({ body }) => {
        sent = body;
        return { ...plusMonth, listPrice: toman(99_000) };
      },
    });
    const user = userEvent.setup();
    renderPanel('/revenue/products', api, { locale: 'fa' });
    const dialog = await open(user, 'پلاس، ۱ ماهه');
    const price = dialog.getByRole<HTMLInputElement>('textbox', { name: 'قیمت' });
    expect(price.value).toBe('۸۹٬۰۰۰');
    await user.clear(price);
    await user.type(price, '99000');
    expect(price.value).toBe('۹۹٬۰۰۰');
    await user.click(dialog.getByRole('button', { name: 'ذخیره' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent).toEqual({ listPrice: { amountMinor: 99_000_000, currency: 'IRR' } });
    expect(await screen.findAllByText((_content, element) => element?.tagName === 'SPAN' && said(element) === 'قیمت پلاس، ۱ ماهه عوض شد. همین را در پنل کافه‌بازار هم بنویسید.')).not.toHaveLength(0);
  });

  it('that looks written in rials is asked about before it goes anywhere', async () => {
    const user = userEvent.setup();
    renderPanel('/revenue/products', shop());
    const dialog = await open(user, 'Plus, 1 month');
    const price = dialog.getByRole('textbox', { name: 'Price' });
    await user.clear(price);
    await user.type(price, '890000');
    expect(dialog.getByText('This is far more than 89,000 toman. If you wrote it in rials, take one zero away.')).toBeTruthy();
  });

  it('stays while its product is on, and is within what a price can be', async () => {
    const user = userEvent.setup();
    renderPanel('/revenue/products', shop());
    const dialog = await open(user, 'Plus, 1 month');
    const price = dialog.getByRole('textbox', { name: 'Price' });
    const save = dialog.getByRole<HTMLButtonElement>('button', { name: 'Save' });
    expect(save.disabled).toBe(true);
    await user.clear(price);
    expect(dialog.getByText('What is on needs a price.')).toBeTruthy();
    expect(save.disabled).toBe(true);
    await user.type(price, '500000000');
    expect(dialog.getByText('A price is from 1 toman to 100 million toman.')).toBeTruthy();
    expect(save.disabled).toBe(true);
  });

  it('is taken over from the store when the store has another', async () => {
    let sent: unknown;
    const api = shop([{ ...plusMonth, shownPrice: toman(99_000) }], {
      'PATCH /v1/admin/store-products/1': ({ body }) => {
        sent = body;
        return { ...plusMonth, listPrice: toman(99_000), shownPrice: toman(99_000) };
      },
    });
    const user = userEvent.setup();
    renderPanel('/revenue/products', api);
    const dialog = await open(user, 'Plus, 1 month');
    await user.click(dialog.getByRole('button', { name: 'Write that one' }));
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toEqual({ listPrice: toman(99_000) }));
  });

  it('goes out in one request with our pick; the API takes that from the one that had it', async () => {
    const api = shop([{ ...plusMonth, badge: 'best_value' }, plusQuarter, premiumMonth], { 'PATCH /v1/admin/store-products/2': () => ({ ...plusQuarter, badge: 'popular', listPrice: toman(199_000) }) });
    const user = userEvent.setup();
    renderPanel('/revenue/products', api);
    const dialog = await open(user, 'Plus, 3 months');
    const price = dialog.getByRole('textbox', { name: 'Price' });
    await user.clear(price);
    await user.type(price, '199000');
    await user.click(dialog.getByRole('switch', { name: 'Our pick' }));
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // One after another, a refusal in between would leave the price saved and the pick with nobody.
    expect(api.calls.filter((call) => call.method === 'PATCH').map((call) => [call.path, call.body])).toEqual([['/v1/admin/store-products/2', { listPrice: toman(199_000), badge: 'popular' }]]);
  });

  it('has the id of the store only in its technical details, ready to be copied', async () => {
    const user = userEvent.setup();
    renderPanel('/revenue/products', shop([{ ...plusMonth, hasPurchases: true }]));
    const dialog = await open(user, 'Plus, 1 month');
    const details = dialog.getByText('Technical details').closest('details')!;
    expect(details.open).toBe(false);
    expect(within(details).getByText('sub.plus.1m')).toBeTruthy();
    expect(within(details).getByText(/^Somebody bought it, so what it gives always stays the same/)).toBeTruthy();
    expect(screen.getAllByText('sub.plus.1m')).toHaveLength(1);
  });
});

describe('turning something on', () => {
  const off = { ...plusQuarter, active: false, inApp: 'hidden' as const };
  const press = async (user: ReturnType<typeof userEvent.setup>, name: string) => user.click(await screen.findByRole('switch', { name }));

  it('asks the one thing that has to be true, with the id and the price to copy, and does nothing before', async () => {
    const api = shop([plusMonth, off], { 'POST /v1/admin/store-products/2/activate': () => ({ ...off, active: true }) });
    const user = userEvent.setup();
    renderPanel('/revenue/products', api);
    await press(user, 'Sell Plus, 3 months');
    const dialog = within(await screen.findByRole('dialog', { name: 'Turn Plus, 3 months on?' }));
    expect(dialog.getByText('Did you make a product with this id and this price in the console of Cafe Bazaar?')).toBeTruthy();
    expect(dialog.getByText('sub.plus.3m')).toBeTruthy();
    expect(dialog.getByText('219,000 toman')).toBeTruthy();
    // Something is on already, so nothing else has to be said.
    expect(dialog.queryAllByRole('listitem')).toEqual([]);
    expect(api.calls.filter((call) => call.method === 'POST')).toEqual([]);
    await user.click(dialog.getByRole('button', { name: 'Yes, turn it on' }));
    await screen.findByText(wholeText('Plus, 3 months is on.'));
    expect(api.of('POST /v1/admin/store-products/2/activate')).toHaveLength(1);
  });

  it('says what the first one changes, and that nobody can buy without the store', async () => {
    const user = userEvent.setup();
    const { unmount } = renderPanel('/revenue/products', shop([off], {}, { state: 'preview' }));
    await press(user, 'Sell Plus, 3 months');
    expect(within(await screen.findByRole('dialog')).getAllByRole('listitem').map((note) => note.textContent)).toEqual(['It is the first one on: from this moment the paywall shows only what is on. Turn on everything you sell.']);
    unmount();
    resetPanel();
    signInAs(owner);
    renderPanel('/revenue/products', shop([off], {}, { connected: false, state: 'preview' }));
    await press(user, 'Sell Plus, 3 months');
    expect(within(await screen.findByRole('dialog')).getAllByRole('listitem').map((note) => note.textContent)).toEqual(['This server is not connected to Cafe Bazaar yet; until it is, nobody can buy.']);
  });

  it('wants a price first where there is none, and sends both in one request', async () => {
    let sent: unknown;
    const api = shop([plusMonth, { ...fiveLikes }, { ...packOf('superlike', 15, { id: '9', listPrice: toman(79_000) }) }], {
      'PATCH /v1/admin/store-products/7': ({ body }) => {
        sent = body;
        return { ...fiveLikes, active: true, listPrice: toman(29_000) };
      },
    });
    const user = userEvent.setup();
    renderPanel('/revenue/products', api);
    await user.click((await group('Super likes, boosts and spotlights')).getByRole('button', { name: /^Show 1 more/ }));
    await press(user, 'Sell 5 super likes');
    const dialog = within(await screen.findByRole('dialog'));
    const yes = dialog.getByRole<HTMLButtonElement>('button', { name: 'Yes, turn it on' });
    expect(yes.disabled).toBe(true);
    await user.type(dialog.getByRole('textbox', { name: 'Price' }), '29000');
    await user.click(yes);
    await waitFor(() => expect(sent).toEqual({ active: true, listPrice: toman(29_000) }));
    expect(api.of('POST /v1/admin/store-products/7/activate')).toHaveLength(0);
  });

  it('asks before it is off again, says whoever bought it keeps it, and gives the focus back', async () => {
    const api = shop([plusMonth, plusQuarter], { 'POST /v1/admin/store-products/1/deactivate': () => ({ ...plusMonth, active: false }) });
    const user = userEvent.setup();
    renderPanel('/revenue/products', api);
    await press(user, 'Sell Plus, 1 month');
    const dialog = within(await screen.findByRole('alertdialog', { name: 'Turn Plus, 1 month off?' }));
    expect(dialog.getByText('It is not on the paywall any more. Whoever bought it keeps it, and their renewals go on.')).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(api.of('POST /v1/admin/store-products/1/deactivate')).toHaveLength(0);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('switch', { name: 'Sell Plus, 1 month' })));
    await press(user, 'Sell Plus, 1 month');
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Turn it off' }));
    await screen.findByText(wholeText('Plus, 1 month is off.'));
  });

  it('keeps a product’s name in its reading order in the notice, the plan before its months', async () => {
    const user = userEvent.setup();
    renderPanel('/revenue/products', shop([plusMonth, plusQuarter], { 'POST /v1/admin/store-products/1/deactivate': () => ({ ...plusMonth, active: false }) }), { locale: 'fa' });
    await press(user, 'فروش پلاس، ۱ ماهه');
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'خاموش کن' }));
    const notice = await screen.findByText(wholeText('پلاس، ۱ ماهه خاموش شد.'));
    // A value made of parts has no direction of its own there: without one it would read «۱ ماهه، پلاس».
    expect(notice.querySelector('bdi[dir="rtl"]')?.textContent).toBe('پلاس، ۱ ماهه');
  });

  it('says a refusal in the panel’s words and stays open', async () => {
    const user = userEvent.setup();
    renderPanel('/revenue/products', shop([plusMonth, off], { 'POST /v1/admin/store-products/2/activate': () => problem(409, 'conflict', { reason: 'plan_archived', detail: 'The plan is archived.' }) }));
    await press(user, 'Sell Plus, 3 months');
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('button', { name: 'Yes, turn it on' }));
    expect(await dialog.findByText(wholeText('This plan is put away; bring it back first.'))).toBeTruthy();
  });
});

describe('something new to sell', () => {
  it('takes three answers, then asks for the same in the store’s console and turns it on', async () => {
    let items = everything;
    let sent: unknown;
    const fifty = packOf('dm', 50, { id: '55', listPrice: toman(59_000), active: false, inApp: 'hidden' });
    const api = shop(everything, {
      'GET /v1/admin/store-products': () => shopWith(items),
      'POST /v1/admin/store-products': ({ body }) => {
        sent = body;
        items = [...everything, fifty];
        return [201, fifty];
      },
      'POST /v1/admin/store-products/55/activate': () => ({ ...fifty, active: true }),
    });
    const user = userEvent.setup();
    renderPanel('/revenue/products', api);
    await rows('Plans');
    await user.click(screen.getAllByRole('button', { name: 'New pack or price' })[0]!);
    const dialog = within(await screen.findByRole('dialog', { name: 'What do you sell?' }));
    // Messages are what is asked for most: chosen already, fifty of them.
    expect(dialog.getByRole<HTMLInputElement>('radio', { name: 'Messages' }).checked).toBe(true);
    expect(dialog.getByRole('spinbutton', { name: 'How many' }).getAttribute('aria-valuenow')).toBe('50');
    expect(dialog.getByText('It is seen beside 30 messages at 39,000 toman, 100 messages at 99,000 toman')).toBeTruthy();
    const make = dialog.getByRole<HTMLButtonElement>('button', { name: 'Make it' });
    expect(make.disabled).toBe(true);
    await user.type(dialog.getByRole('textbox', { name: 'Price' }), '59000');
    await user.click(make);
    const made = within(await screen.findByRole('dialog', { name: '50 messages is made' }));
    expect(sent).toEqual({ kind: 'consumable', item: 'dm', quantity: 50, store: 'bazaar', productId: 'cons.dm.50', sort: 10, active: false, listPrice: { amountMinor: 59_000_000, currency: 'IRR' } });
    expect(made.getByText('cons.dm.50')).toBeTruthy();
    await user.click(made.getByRole('button', { name: 'I made it, turn it on' }));
    await screen.findByText(wholeText('50 messages is on.'));
  });

  it('does not make twice what is there: it opens it, or gives it its price', async () => {
    let sent: unknown;
    const api = shop(everything, {
      'PATCH /v1/admin/store-products/3': ({ body }) => {
        sent = body;
        return { ...plusYear, listPrice: toman(790_000) };
      },
    });
    const user = userEvent.setup();
    renderPanel('/revenue/products?new=plus', api);
    const dialog = within(await screen.findByRole('dialog', { name: 'What do you sell?' }));
    // Asked for from a plan's page: that plan is chosen.
    expect(dialog.getByRole<HTMLInputElement>('radio', { name: 'A plan' }).checked).toBe(true);
    expect(dialog.getByText('Plus, 1 month is there already: 89,000 toman.')).toBeTruthy();
    expect(dialog.queryByRole('textbox', { name: 'Price' })).toBeNull();
    await user.click(dialog.getByRole('radio', { name: '12 months' }));
    await user.type(dialog.getByRole('textbox', { name: 'Price' }), '790000');
    await user.click(dialog.getByRole('button', { name: 'Make it' }));
    await waitFor(() => expect(sent).toEqual({ listPrice: toman(790_000) }));
    expect(api.of('POST /v1/admin/store-products')).toHaveLength(0);
    await screen.findByRole('dialog', { name: 'Plus, 12 months is made' });
  });
});
