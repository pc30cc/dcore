import type { AdminProduct } from '@app/shared';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { fa } from '../src/i18n/locales/fa';
import { fa as revenueFa } from '../src/i18n/locales/revenue/fa';
import { fakeApi, owner, plan, planList, renderPanel, resetPanel, signInAs, type Handler } from './panel';
import { adjustmentOf, financeAdmin, grantOf, listItemOf, OTHER, pageOf, PERSON, personRef, purchaseOf } from './revenueFixtures';
import { detail } from './userFixtures';

/**
 * The revenue pages in the calm design: states as pills with their dot,
 * one card per list with its tabs and filters in its top bar, timelines,
 * the one gradient action of a screen, and no "·" beside a Persian figure.
 */

const ID = '105424043695398946';
const plans = () =>
  planList([
    plan('free', { names: { en: 'Free', fa: 'رایگان' } }),
    plan('plus', { rank: 1, names: { en: 'Plus', fa: 'پلاس' } }),
    plan('premium', { rank: 2, names: { en: 'Premium', fa: 'پریمیوم' } }),
  ]);
const gradients = () => [...document.querySelectorAll('.bg-brand-gradient')];

beforeEach(() => {
  resetPanel();
  signInAs(financeAdmin);
});

function api(handlers: Record<string, Handler> = {}) {
  return fakeApi({
    'GET /v1/admin/plans': plans,
    'GET /v1/admin/purchases': () => ({ items: [listItemOf('101'), listItemOf('102', { state: 'revoked' })], nextCursor: null, connected: true }),
    [`GET /v1/admin/purchases/${ID}`]: () =>
      purchaseOf(ID, {
        state: 'revoked',
        events: {
          items: [
            { id: '2', at: '2026-11-25T10:00:00.000Z', event: 'revoked', source: 'admin', stateFrom: 'active', stateTo: 'revoked', expiresAt: null, amount: { micros: '9990000', currency: 'EUR', estimated: false }, orderId: null },
            { id: '1', at: '2026-11-20T10:00:00.000Z', event: 'verified', source: 'app', stateFrom: null, stateTo: 'active', expiresAt: null, amount: null, orderId: null },
          ],
          nextCursor: null,
        },
        history: [{ id: '1', at: '2026-11-25T09:59:00.000Z', action: 'purchase.action_failed', admin: { id: '1', displayName: 'Leila Moradi' }, note: null, error: 'refused', failed: 'refund' }],
      }),
    'GET /v1/admin/grants': () => pageOf([grantOf('3', { state: 'scheduled', plan: 'premium', user: personRef(OTHER, { name: 'Kaan Demir' }) }), grantOf('2')]),
    'GET /v1/admin/wallet-adjustments': () => pageOf([adjustmentOf('8'), adjustmentOf('7', { delta: -2, balanceAfter: 1, reason: 'correction', store: 'play', note: 'Double credit' })]),
    [`GET /v1/admin/users/${PERSON}`]: () => detail({ id: PERSON, name: 'Daniel Weber' }),
    [`GET /v1/admin/users/${PERSON}/purchases`]: () => ({ subscriptions: [], items: [] }),
    ...handlers,
  });
}

describe('the purchases list', () => {
  it('draws each state as a pill with its dot, and keeps the stores, the state and the search in the card’s top bar', async () => {
    renderPanel('/revenue/purchases', api());
    const links = await screen.findAllByRole('link', { name: /sub\.premium/ });
    const link = links.find((each) => each.getAttribute('href') === '/revenue/purchases/102')!;
    const row = link.closest('tr')!;
    // The State column's pill (the phone copy under the product is hidden from sm).
    const pill = within(row).getAllByText('Refunded').find((el) => el.closest('td')?.className.includes('sm:table-cell'))!;
    expect(pill.getAttribute('data-slot')).toBe('badge');
    expect(pill.querySelector('.bg-destructive-dot')).not.toBeNull();
    const card = link.closest('[data-slot="card"]')!;
    expect(within(card as HTMLElement).getByRole('tab', { name: 'Google Play' })).toBeTruthy();
    expect(within(card as HTMLElement).getByRole('combobox', { name: 'State' })).toBeTruthy();
    expect(within(card as HTMLElement).getByRole('search')).toBeTruthy();
    // The page says what it lists under its title.
    expect(screen.getByText('Each store’s purchases, newest first.')).toBeTruthy();
  });

  it('says "nothing here" with an empty state, not a lone grey line', async () => {
    renderPanel('/revenue/purchases', api({ 'GET /v1/admin/purchases': () => ({ items: [], nextCursor: null, connected: true }) }));
    const empty = await screen.findByText('No purchases.');
    expect(empty.closest('[data-slot="empty-state"]')).not.toBeNull();
  });
});

describe('a purchase', () => {
  it('ends the trail with the product, and draws the store events and the admins’ actions as timelines', async () => {
    renderPanel(`/revenue/purchases/${ID}`, api());
    await screen.findByRole('heading', { level: 1, name: 'sub.premium' });
    const trail = screen.getByRole('navigation', { name: 'Where you are' });
    expect(trail.textContent).toContain('Purchases');
    expect(trail.textContent).toContain('sub.premium');
    const events = screen.getByRole('heading', { name: 'Store events' }).closest('section')!;
    const steps = within(events).getAllByRole('listitem');
    expect(steps).toHaveLength(2);
    // Each step has its dot in its state's colour: the refund red, the verified purchase green.
    expect(steps[0]!.querySelector('.bg-destructive-dot')).not.toBeNull();
    expect(steps[1]!.querySelector('.bg-success-dot')).not.toBeNull();
    // The line runs down to the next step only.
    expect(steps[0]!.querySelectorAll('.bg-border')).toHaveLength(1);
    expect(steps[1]!.querySelectorAll('.bg-border')).toHaveLength(0);
    const history = screen.getByRole('heading', { name: 'Admin actions' }).closest('section')!;
    expect(within(history).getByRole('listitem').querySelector('.bg-destructive-dot')).not.toBeNull();
    // No gradient action on a purchase: its actions are a store's, the refund a red one.
    expect(gradients()).toHaveLength(0);
  });

  it('puts whose purchase it is first in the summary', async () => {
    renderPanel(`/revenue/purchases/${ID}`, api());
    const summary = (await screen.findByRole('heading', { name: 'Summary' })).closest('section')!;
    const person = within(summary).getByText('Daniel Weber');
    const firstFact = summary.querySelector('dl dt');
    expect(person.compareDocumentPosition(firstFact!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('separates a refused action from what was refused with the Persian comma, never a "·"', async () => {
    renderPanel(`/revenue/purchases/${ID}`, api(), { locale: 'fa' });
    const chip = await screen.findByText(revenueFa['purchase.history.refused']);
    expect(chip.textContent).toBe(`${revenueFa['purchase.history.refused']}، ${revenueFa['purchase.history.action.refund']}`);
  });
});

describe('gifts and corrections', () => {
  it('makes "Give plan days" the one gradient action, and puts the two lists and the filter in one card’s top bar', async () => {
    renderPanel('/revenue/grants', api());
    await screen.findAllByText('Upcoming');
    expect(gradients()).toHaveLength(1);
    expect(gradients()[0]!.textContent).toBe('Give plan days');
    const filter = screen.getByRole('radiogroup', { name: 'Show' });
    const card = filter.closest<HTMLElement>('[data-slot="card"]')!;
    expect(within(card).getByRole('tab', { name: 'Plan days' })).toBeTruthy();
    expect(within(card).getByRole('tab', { name: 'Wallet' })).toBeTruthy();
    expect(within(card).getByRole('table')).toBeTruthy();
    // A grant's state is a pill with its dot.
    const upcoming = within(card).getAllByText('Upcoming')[0]!;
    expect(upcoming.getAttribute('data-slot')).toBe('badge');
    // A period breaks only between its two dates, never inside one (no year alone on a line).
    const date = '[A-Z][a-z]{2}\\u00a0\\d{1,2},\\u00a0\\d{4}';
    const periods = [...card.querySelectorAll('td')].filter((cell) => new RegExp(`^${date} – ${date}$`).test(cell.textContent ?? ''));
    expect(periods.length).toBeGreaterThan(0);
  });

  it('marks a gift and a correction each with its own pill, and a change in the success or the destructive ink', async () => {
    renderPanel('/revenue/grants?tab=wallet', api());
    const minus = await screen.findByText('-2');
    expect(minus.className).toContain('text-destructive');
    expect(screen.getByText('+5').className).toContain('text-success');
    const gift = screen.getAllByText('Gift').find((el) => el.getAttribute('data-slot') === 'badge')!;
    const correction = screen.getAllByText('Correction').find((el) => el.getAttribute('data-slot') === 'badge')!;
    expect(gift.className).not.toBe(correction.className);
  });

  it('shows the chosen number of days as pressed', async () => {
    const user = userEvent.setup();
    renderPanel('/revenue/grants', api());
    await user.click(await screen.findByRole('button', { name: 'Give plan days' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: '30 d' }).getAttribute('aria-pressed')).toBe('true');
    expect(within(dialog).getByRole('button', { name: '7 d' }).getAttribute('aria-pressed')).toBe('false');
    await user.click(within(dialog).getByRole('button', { name: '7 d' }));
    expect(within(dialog).getByRole('button', { name: '7 d' }).getAttribute('aria-pressed')).toBe('true');
  });
});

describe('plans', () => {
  beforeEach(() => signInAs(owner));

  it('makes "New plan" the one gradient action and counts the plans without a "·" in Persian', async () => {
    renderPanel('/revenue/plans', api(), { locale: 'fa' });
    await screen.findByRole('table');
    expect(gradients()).toHaveLength(1);
    expect(gradients()[0]!.textContent).toBe(fa['plans.new']);
    expect(fa['plans.count']).not.toContain('·');
    expect(screen.getByText(/پلن، .* بایگانی‌شده/)).toBeTruthy();
    // A plan's state is a pill with its dot.
    expect(screen.getAllByText(fa['plan.status.onSale'])[0]!.getAttribute('data-slot')).toBe('badge');
  });

  it('gives each block of the editor its icon and heading, and makes Save the one gradient action', async () => {
    renderPanel('/revenue/plans/plus', api());
    await screen.findByRole('heading', { level: 1, name: 'Plus' });
    for (const name of ['Plan', 'Names and descriptions', 'Sale and order', 'Features', 'Quotas']) {
      const heading = screen.getByRole('heading', { level: 2, name });
      expect(heading.closest('section')!.querySelector('[data-slot="icon-chip"]')).not.toBeNull();
    }
    expect(gradients()).toHaveLength(1);
    expect(gradients()[0]!.textContent).toContain('Save changes');
    const trail = screen.getByRole('navigation', { name: 'Where you are' });
    expect(trail.textContent).toContain('Plus');
  });
});

describe('store products', () => {
  const product = (overrides: Partial<AdminProduct> = {}): AdminProduct => ({
    id: '41',
    store: 'play',
    kind: 'subscription',
    productId: 'sub.plus',
    basePlanId: 'm1',
    plan: 'plus',
    period: 'P1M',
    item: null,
    quantity: null,
    badge: null,
    sort: 10,
    active: true,
    listPrice: null,
    hasPurchases: false,
    updatedAt: '2026-11-09T12:00:00.000Z',
    ...overrides,
  });

  beforeEach(() => signInAs(owner));

  it('makes "New product" the one gradient action and draws on and off as pills', async () => {
    renderPanel(
      '/revenue/products',
      api({ 'GET /v1/admin/store-products': () => ({ items: [product(), product({ id: '42', kind: 'consumable', productId: 'cons.boost.5', basePlanId: null, plan: null, period: null, item: 'boost', quantity: 5, active: false })] }) }),
    );
    await screen.findByText('sub.plus');
    expect(gradients()).toHaveLength(1);
    expect(gradients()[0]!.textContent).toBe('New product');
    expect(screen.getAllByText('On')[0]!.getAttribute('data-slot')).toBe('badge');
    expect(screen.getAllByText('Off')[0]!.getAttribute('data-slot')).toBe('badge');
    for (const name of ['Subscriptions', 'Packs']) expect(screen.getByRole('heading', { level: 2, name }).closest('section')!.querySelector('[data-slot="icon-chip"]')).not.toBeNull();
  });

  it('fits a phone: the state, the base plan and the period move under the product id, their columns hidden', async () => {
    renderPanel('/revenue/products', api({ 'GET /v1/admin/store-products': () => ({ items: [product()] }) }));
    const id = await screen.findByText('sub.plus');
    const cell = id.closest('td')!;
    const [phone, wide] = screen.getAllByText('On');
    expect(cell.contains(phone!)).toBe(true);
    expect(phone!.className).toContain('sm:hidden');
    expect(wide!.closest('td')!.className).toContain('hidden sm:table-cell');
    expect(within(cell).getByText('m1').className).toContain('sm:hidden');
    expect(within(cell).getByText('1 month').parentElement!.className).toContain('md:hidden');
    for (const name of ['Base plan ID', 'Period', 'Badge', 'Display order', 'List price', 'Status']) {
      expect(screen.getByRole('columnheader', { name }).className).toMatch(/\bhidden\b/);
    }
  });
});

describe('plans on a phone', () => {
  beforeEach(() => signInAs(owner));

  it('keeps the plan, its place and its state; the other columns appear from wider screens', async () => {
    renderPanel('/revenue/plans', api());
    const table = await screen.findByRole('table');
    for (const name of ['Order', 'Features', 'Holders', 'Last change']) {
      expect(within(table).getByRole('columnheader', { name }).className).toMatch(/\bhidden\b/);
    }
    expect(within(table).getByRole('columnheader', { name: 'Status' }).className).not.toMatch(/\bhidden\b/);
    // The place in the upgrade order under the name, for the screens without its column.
    const plus = within(table).getByText('plus').closest('td')!;
    expect(plus.querySelector('.sm\\:hidden')!.textContent).toBe('Order1');
  });
});
