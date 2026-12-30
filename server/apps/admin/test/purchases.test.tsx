import { purchaseState } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { translate } from '../src/i18n/translate';
import { purchaseStateTone, purchaseViews, viewStates, whenText } from '../src/lib/purchases';
import { packOf, premium, productOf, shopWith } from './catalogFixtures';
import { adminWith, fakeApi, owner, planList, problem, renderPanel, resetPanel, signInAs, type Handler } from './panel';
import { FINANCE, financeAdmin, listItemOf, OTHER, PERSON, personRef, summaryOf } from './revenueFixtures';

/**
 * `/revenue/purchases`: who bought what and when, how much and how it
 * stands, the app's store first; some of it at a time (`?view=`), one
 * person's (`?person=`), a search whose text travels in a body only, and
 * the list's empty, error and "not connected" states.
 */

beforeEach(() => {
  resetPanel();
  signInAs(financeAdmin);
});

const sold = (id: string, overrides: Parameters<typeof listItemOf>[1] = {}) => listItemOf(id, { store: 'bazaar', productId: 'sub.premium.1m', basePlanId: null, region: 'IR', ...overrides });
const pack = { productId: 'cons.dm.30', kind: 'consumable', plan: null, period: null, item: 'dm', grantQuantity: 30, expiresAt: null, autoRenew: null, amount: { micros: '390000000000', currency: 'IRR', estimated: true } } as const;
const list = (items: ReturnType<typeof listItemOf>[], connected = true, nextCursor: string | null = null) => ({ items, nextCursor, connected, person: null });

const LIST = 'GET /v1/admin/purchases';
const SEARCH = 'POST /v1/admin/purchases/search';

function api(handlers: Record<string, Handler> = {}) {
  return fakeApi({
    [LIST]: () => list([sold('101'), sold('100', { ...pack, state: 'unclaimed', user: null })]),
    'GET /v1/admin/plans': () => planList([premium]),
    'GET /v1/admin/store-products': () => shopWith([productOf()]),
    ...handlers,
  });
}

const main = () => within(screen.getByRole('main'));
const row = (name: RegExp) => main().findByRole('link', { name });

describe('the purchases list', () => {
  it('lists the app’s store, each row with who, what by its name, how much in toman and how it stands', async () => {
    const fake = api();
    renderPanel('/revenue/purchases', fake);
    expect(await screen.findByRole('heading', { name: 'Purchases', level: 1 })).toBeTruthy();
    const first = await row(/Daniel Weber/);
    expect(first.textContent).toContain('Premium, 1 month');
    expect(first.textContent).toContain('149,000 toman');
    expect(first.textContent).toContain('On');
    // The pack nobody has: its buyer is not known, and its state says that it did not arrive.
    const lost = await row(/No account found/);
    expect(lost.textContent).toContain('30 messages');
    expect(lost.textContent).toContain('39,000 toman');
    expect(lost.textContent).toContain('Not delivered');
    // Neither the store's ids nor rials are words of this page.
    expect(main().queryByText(/sub\.premium|cons\.dm/)).toBeNull();
    expect(screen.getByRole('main').textContent).not.toMatch(/rial|IRR|1,490,000/i);
    expect(fake.of(LIST)[0]!.query).toEqual({ store: 'bazaar', limit: '25' });
    // The other store sells nothing: nothing speaks of it.
    expect(main().queryByRole('radiogroup')).toBeNull();
  });

  it('offers another store once something of it is on sale, and keeps the store and the choice in the address', async () => {
    const fake = api({ 'GET /v1/admin/store-products': () => shopWith([productOf(), productOf({ store: 'play', productId: 'sub.plus', basePlanId: 'm1' })]) });
    const user = userEvent.setup();
    const { router } = renderPanel('/revenue/purchases', fake);
    await user.click(await main().findByRole('radio', { name: 'Google Play' }));
    await waitFor(() => expect(router.state.location.search).toBe('?store=play'));
    await waitFor(() => expect(fake.of(LIST).at(-1)!.query['store']).toBe('play'));

    await user.click(main().getByRole('tab', { name: 'Stuck' }));
    await waitFor(() => expect(router.state.location.search).toBe('?store=play&view=stuck'));
    await waitFor(() => expect(fake.of(LIST).at(-1)!.query).toEqual({ store: 'play', state: 'pending,on_hold,paused,unclaimed', limit: '25' }));
    expect(main().getByText('Paid for but nothing arrived, or the renewal money did not come.')).toBeTruthy();

    await user.click(main().getByRole('tab', { name: 'All' }));
    await waitFor(() => expect(router.state.location.search).toBe('?store=play'));
  });

  it('has every state a purchase can be in under exactly one choice', () => {
    const shown = purchaseViews.flatMap((view) => viewStates[view]);
    expect([...shown].sort()).toEqual([...purchaseState.names].sort());
    expect(new Set(shown).size).toBe(shown.length);
  });

  it('colours a state by what it means: what was cancelled or lost is never green', () => {
    expect(Object.entries(purchaseStateTone).filter(([, tone]) => tone === 'green').map(([state]) => state).sort()).toEqual(['active', 'consumed', 'purchased']);
    expect([purchaseStateTone.canceled, purchaseStateTone.unclaimed, purchaseStateTone.revoked]).toEqual(['amber', 'red', 'red']);
  });

  it('says until when somebody who cancelled still has it, and strikes an amount that went back', async () => {
    renderPanel(
      '/revenue/purchases',
      api({
        [LIST]: () => list([sold('3', { state: 'canceled', autoRenew: false }), sold('2', { state: 'revoked', user: personRef(OTHER, { name: 'Mina' }) }), sold('1', { amount: null, state: 'pending', user: personRef(OTHER, { name: 'Omid' }) })]),
      }),
    );
    const canceled = await row(/Daniel Weber/);
    expect(canceled.textContent).toContain('Until Dec 17, 2026');
    expect(within(canceled).getByText('149,000').closest('s')).toBeNull();
    const back = await row(/Mina/);
    expect(within(back).getByText('149,000').closest('s')).toBeTruthy();
    expect((await row(/Omid/)).textContent).toContain('—');
  });

  it('says when, as one says it', () => {
    const t = (key: Parameters<typeof translate>[1], values?: Parameters<typeof translate>[2]) => translate('en', key, values);
    const now = new Date(2026, 11, 30, 15, 0);
    expect(whenText(t, 'en', new Date(2026, 11, 30, 9, 5).toISOString(), now)).toMatch(/^Today .*9:05/);
    expect(whenText(t, 'en', new Date(2026, 11, 29, 23, 59).toISOString(), now)).toMatch(/^Yesterday .*11:59/);
    expect(whenText(t, 'en', new Date(2026, 11, 28, 23, 59).toISOString(), now)).toBe('Dec 28, 2026');
    // The first of a month has a yesterday too.
    expect(whenText(t, 'en', new Date(2026, 10, 30, 8, 0).toISOString(), new Date(2026, 11, 1, 0, 30))).toMatch(/^Yesterday/);
  });

  it('says that the amounts are the prices of then, only where they are', async () => {
    const { unmount } = renderPanel('/revenue/purchases', api());
    expect(await screen.findByText(/does not say what each person paid/)).toBeTruthy();
    unmount();
    resetPanel();
    signInAs(financeAdmin);
    renderPanel('/revenue/purchases', api({ [LIST]: () => list([sold('9', { amount: { micros: '1490000000000', currency: 'IRR', estimated: false } })]) }));
    await row(/Daniel Weber/);
    expect(screen.queryByText(/does not say what each person paid/)).toBeNull();
  });

  it('links each row to its purchase, keeping the list view for the way back', async () => {
    const fake = api({ 'GET /v1/admin/purchases/101': () => ({}) });
    const user = userEvent.setup();
    const { router } = renderPanel('/revenue/purchases?view=on', fake);
    const link = await row(/Daniel Weber/);
    expect(link.getAttribute('href')).toBe('/revenue/purchases/101');
    await user.click(link);
    await waitFor(() => expect(router.state.location.pathname).toBe('/revenue/purchases/101'));
    expect(router.state.location.state).toEqual({ from: '?view=on' });
  });

  it('posts the search text in the body; the address and the requests’ query never hold it', async () => {
    const token = 'opaque-token.AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
    const found = summaryOf('77', { user: personRef(OTHER, { name: 'Mina' }) });
    const fake = api({ [SEARCH]: () => ({ items: [found], matchedBy: 'token' }) });
    const user = userEvent.setup();
    const { router } = renderPanel('/revenue/purchases', fake);
    await row(/Daniel Weber/);
    await user.type(screen.getByRole('textbox', { name: 'Find a purchase' }), token);
    await user.click(main().getByRole('button', { name: 'Search' }));
    expect(await screen.findByText('Found by its purchase token')).toBeTruthy();
    // A result from another store says which.
    expect(within(await row(/Mina/)).getByText('Google Play')).toBeTruthy();
    expect(main().queryByRole('link', { name: /Daniel Weber/ })).toBeNull();
    expect(fake.of(SEARCH)[0]!.body).toEqual({ q: token });
    expect(router.state.location.search).toBe('');
    expect(fake.calls.some((call) => JSON.stringify(call.query).includes('opaque-token'))).toBe(false);
    // The choices wait while results show; clearing goes back to the list.
    expect(main().getByRole<HTMLButtonElement>('tab', { name: 'Stuck' }).disabled).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Back to the list' }));
    expect(await row(/Daniel Weber/)).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Find a purchase' }).value).toBe('');
  });

  it('reads Persian digits of a number typed on a Persian keyboard, and says what to do when nothing matched', async () => {
    const fake = api({ [SEARCH]: () => ({ items: [], matchedBy: null }) });
    const user = userEvent.setup();
    renderPanel('/revenue/purchases', fake);
    await row(/Daniel Weber/);
    await user.type(screen.getByRole('textbox', { name: 'Find a purchase' }), '۱۲۳۴۵');
    await user.click(main().getByRole('button', { name: 'Search' }));
    expect(await screen.findByText('No purchase has this number.')).toBeTruthy();
    expect(fake.of(SEARCH)[0]!.body).toEqual({ q: '12345' });
    // The way out is on the page: what to ask, and what to send them.
    await user.click(main().getByRole('button', { name: /Paid, but nothing arrived\?/ }));
    expect(main().getByText(/choose “Restore purchases”/)).toBeTruthy();
    expect(main().getByRole('button', { name: 'Copy this text' })).toBeTruthy();
  });

  it('opens a person’s own list when the search was their account’s id', async () => {
    const theirs = sold('88', { ...pack, state: 'consumed' });
    const fake = api({
      [SEARCH]: () => ({ items: [summaryOf('88')], matchedBy: 'person' }),
      [LIST]: (call) => (call.query['person'] ? { ...list([theirs, sold('70', { store: 'play' })]), connected: null, person: personRef() } : list([sold('101')])),
    });
    const user = userEvent.setup();
    const { router } = renderPanel('/revenue/purchases', fake);
    await row(/Daniel Weber/);
    await user.type(screen.getByRole('textbox', { name: 'Find a purchase' }), PERSON);
    await user.click(main().getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(router.state.location.search).toBe(`?person=${PERSON}`));
    expect(await screen.findByRole('heading', { level: 1, name: 'What Daniel Weber bought' })).toBeTruthy();
    // Whatever the store: this person's, and nobody's name on every row.
    expect(fake.of(LIST).at(-1)!.query).toEqual({ person: PERSON, limit: '25' });
    const bought = await row(/30 messages/);
    expect(bought.textContent).not.toContain('Daniel Weber');
    expect(within(await row(/Premium, 1 month/)).getByText('Google Play')).toBeTruthy();
    expect(main().getByRole('link', { name: 'Their page' }).getAttribute('href')).toBe(`/users/${PERSON}`);
    expect(main().getByRole('link', { name: 'Purchases' }).getAttribute('href')).toBe('/revenue/purchases');
  });

  it('says when somebody bought nothing, and when there is nobody', async () => {
    const { unmount } = renderPanel(`/revenue/purchases?person=${PERSON}`, api({ [LIST]: () => ({ ...list([]), connected: null, person: personRef() }) }));
    expect(await screen.findByText('Nothing bought yet.')).toBeTruthy();
    unmount();
    resetPanel();
    signInAs(financeAdmin);
    renderPanel(`/revenue/purchases?person=${PERSON}`, api({ [LIST]: () => problem(404, 'not_found') }));
    expect(await screen.findByRole('heading', { level: 1, name: 'No such person' })).toBeTruthy();
    expect(main().getByRole('link', { name: 'Purchases' })).toBeTruthy();
  });

  it('words a refused search (its limit) without losing the list', async () => {
    const fake = api({ [SEARCH]: () => problem(429, 'rate_limited') });
    const user = userEvent.setup();
    renderPanel('/revenue/purchases', fake);
    await row(/Daniel Weber/);
    await user.type(screen.getByRole('textbox', { name: 'Find a purchase' }), 'GPA.1');
    await user.click(main().getByRole('button', { name: 'Search' }));
    expect(await screen.findByText('Too many requests. Wait a minute and try again.')).toBeTruthy();
    expect(await row(/Daniel Weber/)).toBeTruthy();
  });

  it('says what a store that is not connected means, with the way to connect it for who may', async () => {
    const off = { [LIST]: () => list([sold('1')], false) };
    const { unmount } = renderPanel('/revenue/purchases', api(off));
    expect(await screen.findByText(/no new purchase is recorded, and nothing can be asked from here/)).toBeTruthy();
    expect(main().queryByRole('link', { name: 'Connect' })).toBeNull();
    unmount();
    resetPanel();
    signInAs(adminWith([...FINANCE, 'config.read', 'config.providers']));
    renderPanel('/revenue/purchases', api(off));
    expect((await main().findByRole('link', { name: 'Connect' })).getAttribute('href')).toBe('/app/providers');
  });

  it('keeps the rows and what it says of the store where they are while another choice is read', async () => {
    let answer: () => void = () => undefined;
    const read = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const user = userEvent.setup();
    renderPanel(
      '/revenue/purchases',
      api({
        [LIST]: async ({ query }) => {
          if (query['state'] === undefined) return list([sold('1')], false);
          await read;
          return list([sold('2', { user: personRef(OTHER, { name: 'Lena Fischer' }) })], false);
        },
      }),
    );
    await row(/Daniel Weber/);
    await user.click(main().getByRole('tab', { name: 'On' }));
    expect(main().getByRole('link', { name: /Daniel Weber/ }).closest('[aria-busy="true"]')).not.toBeNull();
    expect(screen.getByText(/nothing can be asked from here/)).toBeTruthy();
    answer();
    expect((await row(/Lena Fischer/)).closest('[aria-busy="true"]')).toBeNull();
    expect(main().queryByRole('link', { name: /Daniel Weber/ })).toBeNull();
  });

  it('says nothing of the connection when the store is connected', async () => {
    renderPanel('/revenue/purchases', api());
    await row(/Daniel Weber/);
    expect(screen.queryByText(/not connected/)).toBeNull();
  });

  it('tells a shop without a purchase from a choice without one', async () => {
    const empty = () => list([]);
    const { unmount } = renderPanel('/revenue/purchases', api({ [LIST]: empty }));
    expect(await screen.findByText('Nobody has bought anything yet.')).toBeTruthy();
    unmount();
    resetPanel();
    signInAs(financeAdmin);
    renderPanel('/revenue/purchases?view=refunded', api({ [LIST]: empty }));
    expect(await screen.findByText('There is none of these now.')).toBeTruthy();
  });

  it('shows a failed read with a retry', async () => {
    let fail = true;
    const fake = api({ [LIST]: () => (fail ? problem(500, 'internal', { requestId: 'req-1' }) : list([sold('1')])) });
    const user = userEvent.setup();
    renderPanel('/revenue/purchases', fake);
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('It could not be loaded')).toBeTruthy();
    fail = false;
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await row(/Daniel Weber/)).toBeTruthy();
  });

  it('works without the plans and the prices: the rows keep who, how much and how it stands', async () => {
    renderPanel('/revenue/purchases', api({ 'GET /v1/admin/plans': () => problem(500, 'internal'), 'GET /v1/admin/store-products': () => problem(500, 'internal') }));
    const first = await row(/Daniel Weber/);
    expect(first.textContent).toContain('149,000 toman');
  });

  it('pages on with the cursor', async () => {
    const fake = api({ [LIST]: (call) => (call.query['cursor'] ? list([sold('5', { user: personRef(OTHER, { name: 'Mina' }) })]) : list([sold('9')], true, 'abc')) });
    const user = userEvent.setup();
    renderPanel('/revenue/purchases', fake);
    await row(/Daniel Weber/);
    await user.click(main().getByRole('button', { name: 'Load more' }));
    expect(await row(/Mina/)).toBeTruthy();
    expect(fake.of(LIST).at(-1)!.query['cursor']).toBe('abc');
  });

  it('shows a deleted account as such, without its id', async () => {
    renderPanel('/revenue/purchases', api({ [LIST]: () => list([sold('3', { user: personRef('mhh7wucumebdc', { name: null, status: 'purged' }) })]) }));
    expect(await row(/Deleted account/)).toBeTruthy();
    expect(screen.queryByText(/mhh7wucumebdc/)).toBeNull();
  });

  it('pairs no order number with a person in a list, found or not', async () => {
    const fake = api({ [SEARCH]: () => ({ items: [summaryOf('77')], matchedBy: 'order' }) });
    const user = userEvent.setup();
    renderPanel('/revenue/purchases', fake, { locale: 'fa' });
    await row(/Daniel Weber/);
    await user.type(screen.getByRole('textbox', { name: 'پیدا کردن خرید' }), 'GPA.3392-1184-0921-55341');
    await user.click(main().getByRole('button', { name: 'جست‌وجو' }));
    expect(await screen.findByText('با شماره‌ی سفارش پیدا شد')).toBeTruthy();
    expect(screen.queryByText('GPA.3392-1184-0921-55341')).toBeNull();
  });

  it('keeps the sales figures from who may not see them', async () => {
    const { unmount } = renderPanel('/revenue/purchases', api());
    await row(/Daniel Weber/);
    expect(main().queryByRole('link', { name: 'Sales figures' })).toBeNull();
    unmount();
    resetPanel();
    signInAs(adminWith([...FINANCE, 'dashboard.read', 'dashboard.revenue']));
    renderPanel('/revenue/purchases', api());
    expect((await main().findByRole('link', { name: 'Sales figures' })).getAttribute('href')).toBe('/stats');
  });

  it('reads in Persian: toman after the number, in Persian digits, never rial', async () => {
    resetPanel();
    signInAs(owner);
    renderPanel(
      '/revenue/purchases',
      api({
        [LIST]: () => list([sold('101'), sold('100', { ...pack, state: 'unclaimed', user: null }), sold('99', { state: 'grace', user: personRef(OTHER, { name: 'Mina' }) })]),
        'GET /v1/admin/store-products': () => shopWith([productOf(), packOf('dm', 30)]),
      }),
      { locale: 'fa' },
    );
    expect(await screen.findByRole('heading', { name: 'خریدها', level: 1 })).toBeTruthy();
    const first = await row(/Daniel Weber/);
    expect(first.textContent).toContain('۱۴۹٬۰۰۰ تومان');
    expect(first.textContent).toContain('پریمیوم، ۱ ماهه');
    expect((await row(/حسابش پیدا نشد/)).textContent).toContain('۳۰ پیام');
    // The word beside a person's name is about the renewal, never about them.
    expect((await row(/Mina/)).textContent).toContain('منتظر تمدید');
    expect(main().getByRole('tab', { name: 'گیرکرده' })).toBeTruthy();
    expect(screen.getByRole('main').textContent).not.toContain('ریال');
  });
});
