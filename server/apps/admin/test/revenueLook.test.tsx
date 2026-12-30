import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { fa as revenueFa } from '../src/i18n/locales/revenue/fa';
import { packOf, productOf, shopWith } from './catalogFixtures';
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
    'GET /v1/admin/purchases': () => ({ items: [listItemOf('101'), listItemOf('102', { state: 'revoked' })], nextCursor: null, connected: true, person: null }),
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
  it('draws each state as a pill with its dot, and keeps the choices and the search in the card’s top bar', async () => {
    renderPanel('/revenue/purchases', api());
    const main = within(await screen.findByRole('main'));
    const links = await main.findAllByRole('link', { name: /Daniel Weber/ });
    const link = links.find((each) => each.getAttribute('href') === '/revenue/purchases/102')!;
    const pill = within(link).getByText('Refunded');
    expect(pill.getAttribute('data-slot')).toBe('badge');
    expect(pill.querySelector('.bg-destructive-dot')).not.toBeNull();
    const card = within(link.closest<HTMLElement>('[data-slot="card"]')!);
    expect(card.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['All', 'On', 'Delivered', 'Stuck', 'Refunded', 'Ended']);
    expect(card.getByRole('search')).toBeTruthy();
    // One row, one link: nothing else in it takes a finger.
    expect(within(link).queryByRole('button')).toBeNull();
    expect(link.querySelector('a')).toBeNull();
    // The page says what it lists under its title.
    expect(screen.getByText('Who bought what, for how much, and where it stands now.')).toBeTruthy();
    expect(gradients()).toEqual([]);
  });

  it('says "nothing here" with an empty state, not a lone grey line', async () => {
    renderPanel('/revenue/purchases', api({ 'GET /v1/admin/purchases': () => ({ items: [], nextCursor: null, connected: true, person: null }) }));
    const empty = await screen.findByText('Nobody has bought anything yet.');
    expect(empty.closest('[data-slot="empty-state"]')).not.toBeNull();
  });
});

describe('a purchase', () => {
  it('ends the trail with what was bought, and draws one line of time with each step’s dot in its colour', async () => {
    renderPanel(`/revenue/purchases/${ID}`, api());
    await screen.findByRole('heading', { level: 1, name: /^Premium, 1 month/ });
    const trail = screen.getByRole('navigation', { name: 'Where you are' });
    expect(trail.textContent).toContain('Purchases');
    expect(trail.textContent).toContain('Premium, 1 month');
    const steps = within(screen.getByRole('region', { name: 'From the purchase until today' })).getAllByRole('listitem');
    expect(steps).toHaveLength(3);
    // The refund and the colleague's try the store refused red, the purchase green.
    expect(steps.map((step) => ['.bg-destructive-dot', '.bg-success-dot'].find((dot) => step.querySelector(dot)))).toEqual(['.bg-destructive-dot', '.bg-destructive-dot', '.bg-success-dot']);
    // The line runs down to the next step only.
    expect(steps.map((step) => step.querySelectorAll('.bg-border').length)).toEqual([1, 1, 0]);
  });

  it('makes asking the store the one gradient action, the closing a quiet red one in its fold', async () => {
    renderPanel(`/revenue/purchases/${ID}`, api({ [`GET /v1/admin/purchases/${ID}`]: () => purchaseOf(ID, { store: 'bazaar', available: ['recheck', 'revoke'] }) }));
    await screen.findByRole('button', { name: 'Check the purchase' });
    expect(gradients().map((button) => button.textContent)).toEqual(['Check the purchase']);
    expect(screen.queryByRole('button', { name: /close the subscription/ })).toBeNull();
  });

  it('puts whose purchase it is, and how much, before the sentence that answers', async () => {
    renderPanel(`/revenue/purchases/${ID}`, api());
    const answer = await screen.findByRole('region', { name: 'This purchase, now' });
    const [person, amount, sentence] = [within(answer).getByText('Daniel Weber'), within(answer).getByText('149,000'), within(answer).getByText(/^The money went back/)];
    expect(person.compareDocumentPosition(amount) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(amount.compareDocumentPosition(sentence) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('never sets a "·" beside a Persian figure', async () => {
    renderPanel(`/revenue/purchases/${ID}`, api(), { locale: 'fa' });
    await screen.findByRole('region', { name: revenueFa['purchase.story.title'] });
    expect(screen.getByRole('main').textContent).not.toContain('·');
  });
});

describe('gifts and corrections', () => {
  it('makes "Give a gift" the one gradient action, and puts the three lists and the filter in one card’s top bar', async () => {
    renderPanel('/revenue/grants', api());
    const upcoming = await screen.findByText('Upcoming');
    expect(gradients()).toHaveLength(1);
    expect(gradients()[0]!.textContent).toBe('Give a gift');
    const card = screen.getByRole('radiogroup', { name: 'Show' }).closest('section')!;
    for (const name of ['Plan days', 'Super likes and boosts', 'To a group']) expect(within(card).getByRole('tab', { name })).toBeTruthy();
    expect(card.contains(upcoming)).toBe(true);
    // How a gift stands is a pill with its dot.
    expect(upcoming.getAttribute('data-slot')).toBe('badge');
    expect(upcoming.querySelector('.bg-info-dot')).not.toBeNull();
  });

  it('says what came or went in words, and marks only what is no gift', async () => {
    renderPanel('/revenue/grants?tab=wallet', api());
    expect(await screen.findByText('5 super likes')).toBeTruthy();
    expect(screen.getByText('Super likes: took away 2')).toBeTruthy();
    // Every row here is a gift unless it says otherwise: a pill on each would say nothing.
    const marks = screen.getAllByText('Correction').filter((el) => el.getAttribute('data-slot') === 'badge');
    expect(marks).toHaveLength(1);
    expect(marks[0]!.closest('li')!.textContent).toContain('Double credit');
  });

  it('shows the chosen number of days as pressed', async () => {
    const user = userEvent.setup();
    renderPanel(`/users/${PERSON}`, api());
    await user.click(await within(await screen.findByRole('main')).findByRole('button', { name: 'Give a gift' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('button', { name: 'Days of Plus' }));
    expect(within(dialog).getByRole('button', { name: '30 d' }).getAttribute('aria-pressed')).toBe('true');
    expect(within(dialog).getByRole('button', { name: '7 d' }).getAttribute('aria-pressed')).toBe('false');
    await user.click(within(dialog).getByRole('button', { name: '7 d' }));
    expect(within(dialog).getByRole('button', { name: '7 d' }).getAttribute('aria-pressed')).toBe('true');
  });
});

describe('plans', () => {
  const shop = { 'GET /v1/admin/store-products': () => shopWith([productOf()]) };
  beforeEach(() => signInAs(owner));

  it('shouts nothing on the page that compares them, and one gradient action once something was changed', async () => {
    const user = userEvent.setup();
    const { router } = renderPanel('/revenue/plans', api(shop));
    await screen.findByRole('region', { name: 'Plus' });
    // A new plan is made once a year; what the page is for is to look and to open one.
    expect(gradients()).toEqual([]);
    await router.navigate('/revenue/plans/plus');
    await screen.findByRole('heading', { level: 1, name: 'Plus' });
    expect(gradients()).toEqual([]);
    await user.click(screen.getByRole('switch', { name: 'Shown first' }));
    expect(gradients().map((button) => button.textContent)).toEqual(['Look and publish']);
  });

  it('gives each block of a plan its icon and its heading, and ends the trail with its name', async () => {
    renderPanel('/revenue/plans/plus', api(shop));
    await screen.findByRole('heading', { level: 1, name: 'Plus' });
    for (const name of [/^Every day, every week/, /^Discover and likes/, /^Being seen and privacy/, /^Chat and calls/, 'On the paywall', /^Name/, 'Put this plan away', 'Technical details']) {
      const heading = screen.getByRole('heading', { level: 2, name });
      expect(heading.closest('section')!.querySelector('[data-slot="icon-chip"]'), String(name)).not.toBeNull();
    }
    expect(screen.getByRole('navigation', { name: 'Where you are' }).textContent).toContain('Plus');
  });
});

describe('prices', () => {
  beforeEach(() => signInAs(owner));

  it('makes something new the one gradient action, and gives each group its icon and its heading', async () => {
    renderPanel('/revenue/products', api({ 'GET /v1/admin/store-products': () => shopWith([productOf(), packOf('dm', 30)]) }));
    await screen.findByText('30 messages');
    expect(gradients().map((button) => button.textContent)).toEqual(['New pack or price']);
    for (const name of ['Plans', 'Packs of messages', 'Super likes, boosts and spotlights']) {
      expect(screen.getByRole('heading', { level: 2, name }).closest('section')!.querySelector('[data-slot="icon-chip"]')).not.toBeNull();
    }
  });
});
