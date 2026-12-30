import type { AdminPurchaseDetail, AdminPurchaseEvent, AdminPurchaseHistory } from '@app/shared';
import { composeId } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { formatMoney } from '../src/lib/money';
import { resetToastsForTests } from '../src/lib/toast';
import { fakeApi, plan, planList, problem, renderPanel, resetPanel, signInAs, wholeText, type Handler } from './panel';
import { adminRole, financeAdmin, purchaseOf } from './revenueFixtures';

/**
 * `/revenue/purchases/:id`: the one sentence that says what came of a
 * purchase, asking the store again and what it said, the story in time
 * (the store's news and what colleagues did, one line), what to do when
 * nothing arrived or the money is wanted back, and the ids at the end.
 */

const ID = '105424043695398946';
const PATH = `/v1/admin/purchases/${ID}`;

beforeEach(() => {
  resetPanel();
  resetToastsForTests();
  signInAs(financeAdmin);
});

/** A purchase of the app's store: a month of Premium that is on. */
function bought(overrides: Partial<AdminPurchaseDetail> = {}): AdminPurchaseDetail {
  return purchaseOf(ID, {
    store: 'bazaar',
    productId: 'sub.premium.1m',
    basePlanId: null,
    region: 'IR',
    orderId: 'bz162544892',
    events: { items: [event('901', { at: '2026-10-18T10:00:00.000Z' })], nextCursor: null },
    available: ['recheck', 'revoke'],
    ...overrides,
  });
}

const pack = (overrides: Partial<AdminPurchaseDetail> = {}) =>
  bought({
    kind: 'consumable',
    productId: 'cons.dm.30',
    plan: null,
    period: null,
    item: 'dm',
    grantQuantity: 30,
    state: 'consumed',
    autoRenew: null,
    expiresAt: null,
    creditedAt: '2026-10-18T10:00:05.000Z',
    amount: { micros: '390000000000', currency: 'IRR', estimated: true },
    wallet: { credited: 30, takenBack: 0 },
    ...overrides,
  });

function event(id: string, overrides: Partial<AdminPurchaseEvent> = {}): AdminPurchaseEvent {
  return {
    id,
    at: '2026-11-17T10:00:00.000Z',
    event: 'verified',
    source: 'app',
    stateFrom: null,
    stateTo: 'active',
    expiresAt: '2026-12-17T10:00:00.000Z',
    amount: { micros: '1490000000000', currency: 'IRR', estimated: true },
    orderId: null,
    ...overrides,
  };
}

/** An id minted at a moment: what pairs a colleague's step with what the store said to it. */
const idAt = (iso: string, sequence = 0) => String(composeId({ ms: Date.parse(iso), generator: 1, sequence }));

const step = (iso: string, overrides: Partial<AdminPurchaseHistory> = {}): AdminPurchaseHistory => ({
  id: idAt(iso),
  at: iso,
  action: 'purchase.recheck',
  admin: { id: '1', displayName: 'Leila Moradi' },
  note: null,
  error: null,
  failed: null,
  ...overrides,
});

function api(detail: () => unknown = () => bought(), handlers: Record<string, Handler> = {}) {
  return fakeApi({
    [`GET ${PATH}`]: detail,
    'GET /v1/admin/plans': () => planList([plan('premium', { names: { en: 'Premium', fa: 'پریمیوم' } })]),
    ...handlers,
  });
}

const open = (fake = api(), options: Parameters<typeof renderPanel>[2] = {}) => renderPanel(`/revenue/purchases/${ID}`, fake, options);
const main = () => within(screen.getByRole('main'));
const card = async (name: string) => within(await screen.findByRole('region', { name }));
const answer = () => card('This purchase, now');
const story = () => card('From the purchase until today');
/** What a fold holds, once it is opened. */
async function fold(user: ReturnType<typeof userEvent.setup>, name: string) {
  const region = await card(name);
  const button = region.getByRole('button', { name: new RegExp(name.replace('?', '\\?')) });
  if (button.getAttribute('aria-expanded') === 'false') await user.click(button);
  return region;
}
const askedBack = 'Do they want the money back?';
const nothingCame = 'Paid, but nothing arrived?';

describe('what came of a purchase', () => {
  it('answers in one sentence: who paid how much, that the store confirmed it, and that it is on', async () => {
    open();
    expect(await screen.findByRole('heading', { level: 1, name: /^Premium, 1 month/ })).toBeTruthy();
    const now = await answer();
    expect(now.getByText('Daniel Weber')).toBeTruthy();
    expect(now.getByText('149,000')).toBeTruthy();
    expect(now.getByText(wholeText('They paid, Cafe Bazaar confirmed it, and Premium is on for them.'))).toBeTruthy();
    expect(now.getByText(wholeText('It renews by itself on Dec 17, 2026.'))).toBeTruthy();
    // The amount is the panel's price of that day, and says so.
    expect(now.getByText('That day’s price')).toBeTruthy();
    // The store's id is a technical detail, never a name.
    expect(main().queryByText('sub.premium.1m')).toBeNull();
  });

  it.each([
    ['canceled', {}, 'Premium is on for them, but they turned its renewal off.', 'It ends on Dec 17, 2026.'],
    ['grace', {}, 'Its renewal is due and the money has not come yet; Premium is still on for now.', 'They have until Dec 17, 2026; without the money it turns off.'],
    ['on_hold', {}, 'The renewal money did not come, and Premium is off for them.', 'Once they pay, it turns on again by itself.'],
    ['paused', {}, 'They paused it themselves; Premium is off for now.', null],
    ['expired', {}, 'Premium has ended for them.', 'It was on until Dec 17, 2026.'],
    ['revoked', {}, 'The money went back, and Premium is closed for them.', null],
    ['replaced', { replacedBy: '7' }, 'They took another subscription, and it took the place of this one.', null],
    ['unclaimed', { user: null }, 'It was paid and Cafe Bazaar confirmed it, but nobody knows whose account it is; so Premium reached no one.', null],
    ['pending', {}, 'They started the purchase, but the money has not reached Cafe Bazaar yet; nothing was turned on.', null],
  ] as const)('tells a subscription that is %s as what it is for its buyer', async (state, more, sentence, second) => {
    open(api(() => bought({ state, autoRenew: false, ...more })));
    const now = await answer();
    expect(now.getByText(wholeText(sentence))).toBeTruthy();
    if (second) expect(now.getByText(wholeText(second))).toBeTruthy();
  });

  it('tells a pack as what reached the account, what is still owed, and what a refund took back', async () => {
    const cases: [Partial<AdminPurchaseDetail>, string][] = [
      [{}, 'They paid, Cafe Bazaar confirmed it, and 30 messages went to their account.'],
      [{ state: 'purchased', creditedAt: null, wallet: null }, 'They paid and Cafe Bazaar confirmed it, but 30 messages has not reached their account yet.'],
      [{ state: 'revoked', wallet: { credited: 30, takenBack: 30 } }, 'The money went back, and 30 messages was taken back too.'],
      [{ state: 'revoked', wallet: { credited: 30, takenBack: 18 } }, 'The money went back. Taken back of 30 messages: 18. Used before that: 12.'],
    ];
    for (const [overrides, sentence] of cases) {
      const { unmount } = open(api(() => pack(overrides)));
      expect((await answer()).getByText(wholeText(sentence))).toBeTruthy();
      unmount();
      resetPanel();
      signInAs(financeAdmin);
    }
  });

  it('says how often and how much was paid once there is more than one payment, only when all of them are known', async () => {
    const two = [event('902', { event: 'renewed' }), event('901', { at: '2026-10-18T10:00:00.000Z' })];
    const { unmount } = open(api(() => bought({ events: { items: two, nextCursor: null } })));
    expect((await answer()).getByText(wholeText('Paid 2 times so far, 298,000 toman in all.'))).toBeTruthy();
    unmount();
    resetPanel();
    signInAs(financeAdmin);
    open(api(() => bought({ events: { items: two, nextCursor: 'c1' } })));
    expect((await answer()).queryByText(/so far/)).toBeNull();
  });

  it('leads from the name to everything they bought, and to their page', async () => {
    open();
    const now = await answer();
    expect(now.getByRole('link', { name: 'Everything they bought' }).getAttribute('href')).toBe('/revenue/purchases?person=dvcfudgve22g7');
    expect(now.getByRole('link', { name: 'Their page' }).getAttribute('href')).toBe('/users/dvcfudgve22g7');
  });

  it('strikes the amount once it went back, and offers neither closing nor help with it any more', async () => {
    open(api(() => bought({ state: 'revoked', available: ['recheck'] })));
    const now = await answer();
    expect(now.getByText('149,000').closest('s')).toBeTruthy();
    expect(now.getByText('Given back')).toBeTruthy();
    expect(main().queryByRole('region', { name: askedBack })).toBeNull();
    expect(main().queryByRole('region', { name: nothingCame })).toBeNull();
  });
});

describe('asking the store again', () => {
  const RECHECK = `POST ${PATH}/recheck`;
  const check = async (user: ReturnType<typeof userEvent.setup>) => user.click(await main().findByRole('button', { name: 'Check the purchase' }));

  it('asks at once, without a form, and says in one sentence that nothing had changed', async () => {
    const fake = api(undefined, { [RECHECK]: () => ({ purchase: bought(), outcome: 'unchanged', sideEffects: 'done' }) });
    const user = userEvent.setup();
    open(fake);
    await check(user);
    const said = await screen.findByText(wholeText('Cafe Bazaar says the money arrived; Premium is on until Dec 17, 2026.'));
    expect(said.closest('[role="status"]')).toBeTruthy();
    expect(screen.getByText('Asked just now; nothing had changed.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fake.of(RECHECK)[0]!.body).toEqual({});
  });

  it('says what the store knew and we did not, and shows the purchase as it is now', async () => {
    const fake = api(undefined, { [RECHECK]: () => ({ purchase: bought({ state: 'revoked', available: ['recheck'] }), outcome: 'done', sideEffects: 'done' }) });
    const user = userEvent.setup();
    open(fake);
    await check(user);
    expect(await screen.findByText(wholeText('Cafe Bazaar says the money went back; Premium is closed here too.'))).toBeTruthy();
    expect(screen.getByText(/it had changed, and it is right here now too/)).toBeTruthy();
    expect(within(screen.getByRole('heading', { level: 1 })).getByText('Refunded')).toBeTruthy();
  });

  it('says it when the store does not know the purchase, or does not answer', async () => {
    let refusal: [number, unknown] = problem(409, 'conflict', { reason: 'store_refused' });
    const user = userEvent.setup();
    open(api(undefined, { [RECHECK]: () => refusal }));
    await check(user);
    expect(await screen.findByText('Cafe Bazaar does not know this purchase; nothing changed here.')).toBeTruthy();
    refusal = problem(503, 'store_unavailable');
    await check(user);
    expect(await screen.findByText('Cafe Bazaar is not answering now; ask again in a few minutes.')).toBeTruthy();
  });

  it('words an account that is not ours, and reads the purchase again', async () => {
    const fake = api(undefined, { [RECHECK]: () => problem(409, 'conflict', { reason: 'foreign_account' }) });
    const user = userEvent.setup();
    open(fake);
    await check(user);
    expect(await screen.findByText(/belongs to an account that is not ours/)).toBeTruthy();
    await waitFor(() => expect(fake.of(`GET ${PATH}`).length).toBeGreaterThan(1));
  });

  it('is not offered while the store is not connected, and the page says why', async () => {
    open(api(() => bought({ connected: false, available: ['revoke'] })));
    expect((await answer()).getByText('Cafe Bazaar is not connected to the server yet, so it cannot be asked.')).toBeTruthy();
    expect(main().queryByRole('button', { name: 'Check the purchase' })).toBeNull();
  });
});

describe('its story', () => {
  const steps = async () => (await story()).getAllByRole('listitem').map((item) => item.textContent.replace(/[\u2066-\u2069]/g, ''));

  it('is one line of time: the store’s news and what colleagues did, each thing once', async () => {
    const closed = '2026-11-25T10:00:00.000Z';
    open(
      api(() =>
        bought({
          state: 'revoked',
          events: {
            items: [
              // What came of the colleague's step half a second after it was written.
              event(idAt('2026-11-25T10:00:00.500Z', 1), { at: '2026-11-25T10:00:00.500Z', event: 'revoked', source: 'admin', stateFrom: 'active', stateTo: 'revoked' }),
              event('30', { at: '2026-11-17T10:00:00.000Z', event: 'renewed', source: 'recheck', stateFrom: 'active' }),
              // Between the server and the store: not a part of the story.
              event('20', { at: '2026-10-18T10:00:02.000Z', event: 'acknowledged', stateFrom: 'active', amount: null }),
              event('10', { at: '2026-10-18T10:00:00.000Z' }),
            ],
            nextCursor: null,
          },
          history: [
            step(closed, { action: 'purchase.revoke', note: 'Charged twice.' }),
            step('2026-11-25T09:59:00.000Z', { action: 'purchase.action_failed', error: 'refused', failed: 'refund_prorated' }),
          ],
        }),
      ),
    );
    const told = await steps();
    expect(told).toHaveLength(4);
    expect(told[0]).toMatch(/^Closed, because the money had gone back.*Leila Moradi.*Charged twice\.$/);
    expect(told[0]).toContain('149,000 toman');
    expect(told[1]).toMatch(/^Giving the money back did not work; Cafe Bazaar refused/);
    expect(told[2]).toMatch(/^It renewed, and they paid again.*Until Dec 17, 2026.*The server asked by itself$/);
    expect(told[3]).toMatch(/^Bought it, and Cafe Bazaar confirmed it/);
    // Nothing of it stands a second time: one line for the closing, whoever told it.
    expect(told.filter((text) => /went back|gone back/.test(text))).toHaveLength(1);
  });

  it('tells a purchase that waited for its money, one whose account was found, and a pack taken back', async () => {
    const { unmount } = open(
      api(() =>
        bought({
          events: {
            items: [
              event('3', { source: 'restore', stateFrom: 'unclaimed' }),
              event('2', { at: '2026-11-16T10:00:00.000Z', stateFrom: 'pending', stateTo: 'unclaimed' }),
              event('1', { at: '2026-11-15T10:00:00.000Z', stateTo: 'pending', amount: null }),
            ],
            nextCursor: null,
          },
        }),
      ),
    );
    const told = await steps();
    expect(told[0]).toMatch(/^The account was found, and Premium reached it.*With “Restore purchases” in the app$/);
    expect(told[1]).toMatch(/^Bought and confirmed by Cafe Bazaar, but no account was found/);
    expect(told[2]).toMatch(/^Started the purchase; the money had not arrived yet/);
    unmount();
    resetPanel();
    signInAs(financeAdmin);
    open(api(() => pack({ state: 'revoked', events: { items: [event('2', { event: 'revoked', source: 'recheck', stateFrom: 'consumed', stateTo: 'revoked' })], nextCursor: null } })));
    expect((await steps())[0]).toMatch(/^The money went back, and 30 messages was taken back/);
  });

  it('does not repeat the ready note, and folds a long one', async () => {
    const long = 'The buyer wrote twice that the same month was charged two times. '.repeat(4).trim();
    const user = userEvent.setup();
    open(
      api(() =>
        bought({
          history: [
            step('2026-11-26T10:00:00.000Z', { action: 'purchase.recheck', note: long }),
            step('2026-11-25T10:00:00.000Z', { action: 'purchase.revoke', note: 'Cafe Bazaar had given the money back.' }),
          ],
        }),
      ),
    );
    const told = await story();
    expect(told.queryByText('Cafe Bazaar had given the money back.')).toBeNull();
    const more = told.getByRole('button', { name: 'Show all' });
    await user.click(more);
    expect(told.getByRole('button', { name: 'Show less' }).getAttribute('aria-expanded')).toBe('true');
  });

  it('brings older news when they are asked for, and puts a colleague’s old step where it belongs', async () => {
    const fake = api(
      () =>
        bought({
          events: { items: [event('9', { at: '2026-11-20T10:00:00.000Z', event: 'renewed' })], nextCursor: 'c1' },
          history: [step('2026-10-25T10:00:00.000Z')],
        }),
      { [`GET ${PATH}/events`]: () => ({ items: [event('3', { at: '2026-10-20T10:00:00.000Z' })], nextCursor: null }) },
    );
    const user = userEvent.setup();
    open(fake);
    expect(await steps()).toHaveLength(1);
    expect(fake.of(`GET ${PATH}/events`)).toHaveLength(0);
    await user.click((await story()).getByRole('button', { name: 'Older ones' }));
    await waitFor(async () => expect(await steps()).toHaveLength(3));
    expect((await steps())[1]).toMatch(/^Cafe Bazaar was asked again/);
    expect(fake.of(`GET ${PATH}/events`)[0]!.query['cursor']).toBe('c1');
    expect((await story()).queryByRole('button', { name: 'Older ones' })).toBeNull();
  });
});

describe('when nothing arrived', () => {
  it('opens with what to do where nobody has it, and copies the letter without marks', async () => {
    const written = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: written } });
    const user = userEvent.setup({ writeToClipboard: false });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: written } });
    open(api(() => bought({ state: 'unclaimed', user: null, available: [], connected: false })));
    const help = await card(nothingCame);
    expect(help.getByText('When somebody says this purchase is theirs, send them this:')).toBeTruthy();
    await user.click(help.getByRole('button', { name: 'Copy this text' }));
    await waitFor(() => expect(written).toHaveBeenCalledOnce());
    const letter = (written.mock.calls as unknown as [string][])[0]![0];
    expect(letter).toMatch(/^Hello! In the settings of .*choose “Restore purchases”/);
    expect(letter).not.toMatch(/[\u2066-\u2069]/);
  });

  it('stays folded for one that arrived, and says where it went', async () => {
    const user = userEvent.setup();
    open();
    const region = await card(nothingCame);
    expect(region.queryByText(/Restore purchases/)).toBeNull();
    const help = await fold(user, nothingCame);
    expect(help.getByText(wholeText('Here Premium did reach their account. If they do not see it, they may have signed in with another number; ask them.'))).toBeTruthy();
    expect(help.getByRole('link', { name: 'Their page' }).getAttribute('href')).toBe('/users/dvcfudgve22g7');
  });
});

describe('when the money is wanted back', () => {
  it('says that only the store can, with the number it knows the purchase by, and closes here what it gave', async () => {
    const fake = api(undefined, { [`POST ${PATH}/revoke`]: () => ({ purchase: bought({ state: 'revoked', available: [] }), outcome: 'done', sideEffects: 'done' }) });
    const user = userEvent.setup();
    open(fake);
    const back = await fold(user, askedBack);
    expect(back.getByText(wholeText('Only Cafe Bazaar can give the money back'))).toBeTruthy();
    expect(back.getByText('bz162544892')).toBeTruthy();
    expect(back.getByText(wholeText('Find that number in Cafe Bazaar’s panel and give the money back there; or write to Cafe Bazaar’s support with it.'))).toBeTruthy();
    await user.click(back.getByRole('button', { name: 'The money went back; close the subscription' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByRole('heading', { name: 'Close Premium?' })).toBeTruthy();
    expect(dialog.getByText(/turns off for .* right now\. Nothing is sent to/)).toBeTruthy();
    expect(dialog.getByText(/This cannot be undone/)).toBeTruthy();
    // Nothing has to be written: what was done is noted by itself, as plain text.
    await user.click(dialog.getByRole('button', { name: 'Yes, close it' }));
    expect(await screen.findByText('Done.')).toBeTruthy();
    expect(fake.of(`POST ${PATH}/revoke`)[0]!.body).toEqual({ from: 'active', note: 'Cafe Bazaar had given the money back.' });
    await waitFor(() => expect(within(screen.getByRole('heading', { level: 1 })).getByText('Refunded')).toBeTruthy());
  });

  it('takes a pack back, as far as it is unused, and never speaks of a subscription', async () => {
    const fake = api(() => pack(), { [`POST ${PATH}/revoke`]: () => ({ purchase: pack({ state: 'revoked', available: [] }), outcome: 'done', sideEffects: 'done' }) });
    const user = userEvent.setup();
    open(fake);
    const back = await fold(user, askedBack);
    await user.click(back.getByRole('button', { name: 'The money went back; take the pack back' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/^Whatever is unused of/)).toBeTruthy();
    expect(dialog.queryByText(/turns off/)).toBeNull();
    await user.type(dialog.getByRole('textbox', { name: /Note for colleagues/ }), '  Bought by mistake  ');
    await user.click(dialog.getByRole('button', { name: 'Yes, take it back' }));
    await waitFor(() => expect(fake.of(`POST ${PATH}/revoke`)[0]!.body).toEqual({ from: 'consumed', note: 'Bought by mistake' }));
  });

  it('says so when the number was never recorded, when nothing is left to close, and who may close it', async () => {
    const user = userEvent.setup();
    const { unmount } = open(api(() => bought({ state: 'expired', orderId: null, available: ['recheck'] })));
    const back = await fold(user, askedBack);
    expect(back.getByText('Its order number was not recorded; ask them for it.')).toBeTruthy();
    expect(back.getByText('There is nothing left to close here.')).toBeTruthy();
    unmount();
    resetPanel();
    signInAs(adminRole);
    open(api(() => bought({ available: [] })));
    const read = await fold(user, askedBack);
    expect(read.queryByRole('button', { name: /money went back/ })).toBeNull();
    expect(read.getByText(/is up to whoever has the right/)).toBeTruthy();
    // No gift from someone who may not give one.
    expect(read.queryByText(/Instead of money/)).toBeNull();
  });

  it('gives it back from here where the store lets us, in full or for the days left', async () => {
    const fake = api(() => bought({ store: 'play', productId: 'sub.premium', basePlanId: 'm1', available: ['recheck', 'cancel', 'refund', 'refund_prorated', 'revoke'] }), {
      [`POST ${PATH}/refund`]: () => ({ purchase: bought({ store: 'play', state: 'revoked', available: [] }), outcome: 'done', sideEffects: 'done' }),
    });
    const user = userEvent.setup();
    open(fake);
    const back = await fold(user, askedBack);
    await user.click(back.getByRole('button', { name: 'Give the money back' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/gives the money back to/)).toBeTruthy();
    await user.click(dialog.getByRole('radio', { name: 'For the days left' }));
    await user.type(dialog.getByRole('textbox', { name: /Note for colleagues/ }), 'Charged twice');
    await user.click(dialog.getByRole('button', { name: 'Give the money back' }));
    expect(await screen.findByText('Done.')).toBeTruthy();
    expect(fake.of(`POST ${PATH}/refund`)[0]!.body).toEqual({ from: 'active', prorated: true, note: 'Charged twice' });
  });

  it('offers no choice of how much where the store has only the whole', async () => {
    const user = userEvent.setup();
    open(api(() => pack({ available: ['refund', 'revoke'] })));
    const back = await fold(user, askedBack);
    await user.click(back.getByRole('button', { name: 'Give the money back' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.queryByRole('radiogroup')).toBeNull();
    expect(dialog.getByText(/whatever is unused of .* is taken back right now/)).toBeTruthy();
  });

  it('turns the renewal off with the date it stays on until, and says when the store had done it', async () => {
    const fake = api(() => bought({ available: ['recheck', 'cancel', 'revoke'] }), { [`POST ${PATH}/cancel`]: () => ({ purchase: bought({ state: 'canceled' }), outcome: 'already', sideEffects: 'done' }) });
    const user = userEvent.setup();
    open(fake);
    const back = await fold(user, askedBack);
    await user.click(back.getByRole('button', { name: 'Turn its renewal off' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/stays on until .*Dec 17, 2026.*None goes back either\./)).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Turn its renewal off' }));
    expect(await screen.findByText(wholeText('Cafe Bazaar had already done this.'))).toBeTruthy();
    expect(fake.of(`POST ${PATH}/cancel`)[0]!.body).toEqual({ from: 'active', note: 'Its renewal was turned off on the purchase’s page.' });
  });

  it('says a subscription that had ended was not refunded now', async () => {
    const fake = api(() => bought({ available: ['refund', 'revoke'] }), { [`POST ${PATH}/refund`]: () => ({ purchase: bought({ state: 'expired', available: ['recheck'] }), outcome: 'already', sideEffects: 'done' }) });
    const user = userEvent.setup();
    open(fake);
    const back = await fold(user, askedBack);
    await user.click(back.getByRole('button', { name: 'Give the money back' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Give the money back' }));
    expect(await screen.findByText(wholeText('Cafe Bazaar says this subscription had ended already; no money went back now.'))).toBeTruthy();
    expect(screen.queryByText(wholeText('Cafe Bazaar had already done this.'))).toBeNull();
  });

  it('reads the purchase again when it changed meanwhile, and says so', async () => {
    const fake = api(undefined, { [`POST ${PATH}/revoke`]: () => problem(409, 'conflict', { reason: 'purchase_changed' }) });
    const user = userEvent.setup();
    open(fake);
    const back = await fold(user, askedBack);
    await user.click(back.getByRole('button', { name: /close the subscription/ }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Yes, close it' }));
    expect(await screen.findByText('This purchase changed in the meantime; look at it again.')).toBeTruthy();
    await waitFor(() => expect(fake.of(`GET ${PATH}`).length).toBeGreaterThan(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('keeps the form for another try when the store refuses or does not answer', async () => {
    let refusal: [number, unknown] = problem(409, 'conflict', { reason: 'store_refused' });
    const user = userEvent.setup();
    open(api(() => bought({ available: ['refund', 'revoke'] }), { [`POST ${PATH}/refund`]: () => refusal }));
    const back = await fold(user, askedBack);
    await user.click(back.getByRole('button', { name: 'Give the money back' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('button', { name: 'Give the money back' }));
    expect(await dialog.findByText('The store refused this.')).toBeTruthy();
    refusal = problem(503, 'store_unavailable');
    await user.click(dialog.getByRole('button', { name: 'Give the money back' }));
    expect(await dialog.findByText('The store is not answering now; try again in a few minutes.')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});

describe('the page of a purchase', () => {
  it('has the ids and the server’s own times under the technical details, and only there', async () => {
    const user = userEvent.setup();
    open();
    await answer();
    expect(main().queryByText(ID)).toBeNull();
    const tech = await fold(user, 'Technical details');
    for (const id of ['sub.premium.1m', 'bz162544892', ID]) expect(tech.getByText(id)).toBeTruthy();
    expect(tech.getByText('Iran')).toBeTruthy();
    expect(tech.getByText('When the server asks by itself again')).toBeTruthy();
  });

  it('says when there is no such purchase in its heading alone, the way back above it', async () => {
    open(api(() => problem(404, 'not_found')));
    expect(await screen.findByRole('heading', { level: 1, name: 'No such purchase' })).toBeTruthy();
    expect(screen.getAllByText('No such purchase')).toHaveLength(1);
    expect(main().getByRole('link', { name: 'Purchases' }).getAttribute('href')).toBe('/revenue/purchases');
  });

  it('shows an empty heading while it loads, never the list’s', async () => {
    open(api(() => new Promise(() => undefined)));
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('');
  });

  it('answers without the plans too, with the plan’s key for a name', async () => {
    open(api(undefined, { 'GET /v1/admin/plans': () => problem(500, 'internal') }));
    expect((await answer()).getByText(wholeText('They paid, Cafe Bazaar confirmed it, and premium is on for them.'))).toBeTruthy();
  });

  it('goes back to the list of the purchase’s own store when opened directly', async () => {
    open(api(() => bought({ store: 'play', productId: 'sub.premium', basePlanId: 'm1' })));
    await answer();
    expect(main().getByRole('link', { name: 'Purchases' }).getAttribute('href')).toBe('/revenue/purchases?store=play');
  });

  it('reads in Persian: toman after the number, never rial, and the calendar people use', async () => {
    open(api(), { locale: 'fa' });
    const now = within(await screen.findByRole('region', { name: 'این خرید، الان' }));
    expect(now.getByText(wholeText('پول داده، کافه‌بازار تأیید کرده و پریمیوم برایش روشن است.'))).toBeTruthy();
    expect(now.getByText(/۲۶ آذر ۱۴۰۵ .*خودش تمدید می‌شود/)).toBeTruthy();
    const page = screen.getByRole('main').textContent;
    expect(page).toContain('۱۴۹٬۰۰۰');
    expect(page).toContain('تومان');
    expect(page).not.toMatch(/ریال|۱٬۴۹۰٬۰۰۰/);
    expect(formatMoney('1490000000000', 'IRR', 'fa')).toBe('\u2066۱۴۹٬۰۰۰\u2069 تومان');
  });
});
