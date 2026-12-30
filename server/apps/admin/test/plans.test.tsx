import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { AdminPlan } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { messages, type MessageKey } from '../src/i18n/messages';
import { translate } from '../src/i18n/translate';
import { asciiDigits } from '../src/lib/format';
import { grantPlans } from '../src/lib/grants';
import { changePlan, dropPlanDraft, moveInOrder, newPlanKey, planChanges, planCreateBody, planDraft, planPatchBody, planProblems, plansBefore, plansSideBySide, planSuccessorBody, rankOrder, waitsFor } from '../src/lib/plans';
import { free, plus, plusOfNow, plusToCome, premium, productOf, shopWith, toman } from './catalogFixtures';
import { adminWith, fakeApi, owner, plan, planList, problem, renderPanel, resetPanel, signInAs, wholeText, type Handler } from './panel';

/**
 * The plans side by side and a plan's own page: what each gives and what it
 * means, for whom a change is, and that nothing is taken from people who
 * paid (the page says so before it asks, and the API's refusal says it too).
 */

const legacy = plan('legacy', { rank: 3, active: false, onSale: false, archivedAt: '2026-11-01T00:00:00.000Z', names: { en: 'Legacy', fa: 'قدیمی' } });
const all = [free, plus, premium, legacy];
const prices = shopWith([
  productOf({ productId: 'sub.plus.1m' }),
  productOf({ productId: 'sub.plus.3m', period: 'P3M', listPrice: toman(219_000) }),
  productOf({ productId: 'sub.premium.1m', plan: 'premium', listPrice: toman(149_000) }),
]);

const catalogue = (plans: AdminPlan[] = all, handlers: Record<string, Handler> = {}) => fakeApi({ 'GET /v1/admin/plans': () => planList(plans), 'GET /v1/admin/store-products': () => prices, ...handlers });

const realMatchMedia = window.matchMedia;
/** The window as wide as a desk's; without it the tests see a phone. */
function wide(): void {
  window.matchMedia = ((query: string) => ({ ...realMatchMedia(query), matches: query.includes('min-width') }));
}

beforeEach(() => {
  resetPanel();
  signInAs(owner);
  for (const key of ['free', 'plus', 'premium', 'plus_2', 'legacy']) dropPlanDraft(key);
});
afterEach(() => {
  window.matchMedia = realMatchMedia;
});

/** The number between a minus and a plus, by its name. */
const number = (name: string) => screen.findByRole('spinbutton', { name });
/** The capsule at the foot of the page, then the look at what changed. */
async function review(user: ReturnType<typeof userEvent.setup>, title = 'Have a look before it goes out') {
  await user.click(await screen.findByRole('button', { name: 'Look and publish' }));
  return within(await screen.findByRole('dialog', { name: title }));
}

async function type(user: ReturnType<typeof userEvent.setup>, field: HTMLElement, text: string) {
  await user.click(field);
  await user.clear(field);
  await user.type(field, `${text}{Enter}`);
}

describe('what a change of a plan is', () => {
  it('knows for every switch and number whether people would get less', () => {
    const less = (change: Parameters<typeof changePlan>[1], value: boolean | number) => {
      dropPlanDraft('plus');
      changePlan(plus, change, value);
      return planChanges(plus, planDraft('plus')).map((item) => item.less);
    };
    expect(less('quota.daily_likes', 120)).toEqual([false]);
    expect(less('quota.daily_likes', -1)).toEqual([false]);
    expect(less('quota.daily_likes', 99)).toEqual([true]);
    expect(less('quota.daily_likes', 0)).toEqual([true]);
    expect(less('quota.daily_likes', 100)).toEqual([]);
    expect(less('flag.travel_mode', true)).toEqual([false]);
    expect(less('flag.rewind', false)).toEqual([true]);
    dropPlanDraft('premium');
    changePlan(premium, 'quota.daily_likes', 1_000_000);
    expect(planChanges(premium, planDraft('premium'))).toMatchObject([{ from: -1, to: 1_000_000, less: true }]);
    // Names, texts and the paywall's own settings take nothing from anybody.
    dropPlanDraft('plus');
    changePlan(plus, 'name.fa', 'نقره‌ای');
    changePlan(plus, 'first', true);
    changePlan(plus, 'sale', false);
    expect(planChanges(plus, planDraft('plus')).some((change) => change.less)).toBe(false);
  });

  it('sends only what changed: whole maps for texts, key by key for switches and numbers', () => {
    expect(planPatchBody(plus, planDraft('plus'))).toBeNull();
    changePlan(plus, 'name.tr', ' Artı ');
    changePlan(plus, 'flag.travel_mode', true);
    changePlan(plus, 'quota.daily_likes', -1);
    changePlan(plus, 'first', true);
    expect(planPatchBody(plus, planDraft('plus'))).toEqual({ names: { fa: 'پلاس', en: 'Plus', tr: 'Artı' }, badge: 'popular', features: { travel_mode: true }, quotas: { daily_likes: -1 } });
    // From now on: what it gives goes to the new plan, the rest stays this one's.
    expect(planPatchBody(plus, planDraft('plus'), 'texts')).toEqual({ names: { fa: 'پلاس', en: 'Plus', tr: 'Artı' }, badge: 'popular' });
    expect(planSuccessorBody(plus, planDraft('plus'))).toEqual({ features: { travel_mode: true }, quotas: { daily_likes: -1 } });
    // A change taken back is no change.
    changePlan(plus, 'quota.daily_likes', 100);
    changePlan(plus, 'flag.travel_mode', false);
    changePlan(plus, 'first', false);
    changePlan(plus, 'name.tr', 'Plus');
    expect(planPatchBody(plus, planDraft('plus'))).toBeNull();
  });

  it('wants a Persian or an English name, and no control characters', () => {
    changePlan(plus, 'name.fa', '  ');
    changePlan(plus, 'name.en', '');
    expect(planProblems(plus, planDraft('plus'))).toEqual({ 'name.fa': 'plan.error.nameRequired' });
    changePlan(plus, 'name.en', 'Pl\u0007us');
    expect(planProblems(plus, planDraft('plus'))).toEqual({ 'name.en': 'form.controlChars' });
  });

  it('gives a new plan a key of its own, never one that was used', () => {
    expect(newPlanKey('Gold', all)).toBe('gold');
    expect(newPlanKey('Gold Plus!', all)).toBe('gold_plus');
    expect(newPlanKey('Legacy', all)).toBe('legacy_2');
    expect(newPlanKey('طلایی', all)).toBe('plan_2');
    expect(newPlanKey('طلایی', [...all, plan('plan_2')])).toBe('plan_3');
    expect(planCreateBody({ fa: 'طلایی' }, 'plan_2', premium)).toEqual({ key: 'plan_2', names: { fa: 'طلایی' }, copyFrom: 'premium', features: premium.features, quotas: premium.quotas });
  });

  it('stands them side by side as the app does: none put away, none that waits', () => {
    const plans = [premium, plusToCome, legacy, plusOfNow, free];
    expect(plansSideBySide(plans).map((item) => item.key)).toEqual(['free', 'plus', 'premium']);
    expect(waitsFor(plusToCome, plans)?.key).toBe('plus');
    expect(waitsFor(plusOfNow, plans)).toBeNull();
    // Nor is the waiting one offered as a gift: «Plus» would stand there twice.
    expect(grantPlans(plans).map((item) => item.key)).toEqual(['plus', 'premium']);
    // Once the one before is put away, the new one stands in its place and waits for nothing.
    const after = [free, { ...plusOfNow, active: false, archivedAt: '2026-12-01T00:00:00.000Z' }, { ...plusToCome, active: true }, premium, legacy];
    expect(plansSideBySide(after).map((item) => item.key)).toEqual(['free', 'plus_2', 'premium']);
    expect(grantPlans(after).map((item) => item.key)).toEqual(['plus_2', 'premium']);
    expect(plansBefore(after).map((item) => item.key)).toEqual(['plus', 'legacy']);
    expect(rankOrder(all).map((item) => item.key)).toEqual(['plus', 'premium', 'legacy']);
    expect(moveInOrder(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c']);
    expect(moveInOrder(['a', 'b', 'c'], 2, 1)).toEqual(['a', 'b', 'c']);
    expect(asciiDigits('۱۲٣')).toBe('123');
  });
});

describe('the plans side by side', () => {
  it('shows how many have each, what it costs and what it gives, and marks what is more than the one before', async () => {
    wide();
    const list = planList(all);
    list.catalog.flags.find((flag) => flag.key === 'chat_gifs')!.off = true;
    renderPanel('/revenue/plans', catalogue(all, { 'GET /v1/admin/plans': () => list }));
    const board = within(await screen.findByRole('region', { name: 'The plans side by side' }));
    expect(board.getAllByRole('columnheader').map((head) => head.textContent)).toEqual(['Free', 'Plus', 'Premium']);
    const row = (name: string) => within(board.getByRole('rowheader', { name }).closest('tr')!).getAllByRole('cell');
    expect(row('How many have it').map((cell) => cell.textContent)).toEqual(['Everybody elseWhoever has no other plan', '412now400 people paid', 'Nobody yet']);
    expect(row('Price').map((cell) => cell.textContent)).toEqual(['Nothing to pay', '1 month89,000 toman3 months219,000 toman', '1 month149,000 toman']);
    const likes = row('Likes a day');
    expect(likes.map((cell) => cell.textContent)).toEqual(['25', '100', 'Unlimited']);
    const marked = (cells: HTMLElement[]) => cells.map((cell) => cell.querySelector('.bg-primary-soft') !== null);
    expect(marked(likes)).toEqual([false, true, true]);
    expect(marked(row('See who likes them'))).toEqual([false, true, false]);
    // Less than the plan before it is not dressed as more.
    expect(row('Gift messages a week').map((cell) => cell.textContent)).toEqual(['1', 'None', 'None']);
    expect(marked(row('Gift messages a week'))).toEqual([false, false, false]);
    expect(board.getByRole('rowheader', { name: /^GIFs in chat/ }).textContent).toContain('Off for the whole app now');
    // Put away: under the board, with nobody left in it.
    const before = within(screen.getByRole('region', { name: 'Plans that are not sold any more' }));
    expect(before.getByRole('link', { name: /Legacy/ }).textContent).toContain('Nobody has it');
  });

  it('shows one plan at a time on a phone, the others one tap away, each with its price', async () => {
    const { router } = renderPanel('/revenue/plans', catalogue(), { locale: 'fa' });
    const user = userEvent.setup();
    const plusCard = within(await screen.findByRole('region', { name: 'پلاس' }));
    expect(plusCard.getByText('۴۱۲')).toBeTruthy();
    expect(plusCard.getByRole('list').textContent).toBe('۱ ماهه۸۹٬۰۰۰ تومان۳ ماهه۲۱۹٬۰۰۰ تومان');
    expect(screen.queryByRole('table')).toBeNull();
    await user.click(screen.getByRole('radio', { name: 'پریمیوم' }));
    const premiumCard = within(await screen.findByRole('region', { name: 'پریمیوم' }));
    expect(premiumCard.getByRole('list').textContent).toBe('۱ ماهه۱۴۹٬۰۰۰ تومان');
    expect(router.state.location.search).toBe('?plan=premium');
    expect(document.body.textContent).not.toMatch(/ریال|[0-9]/);
  });

  it('puts the best on top and sends the whole order, with the ones that are not shown where they were', async () => {
    wide();
    let sent: unknown;
    const plans = [free, plusOfNow, plusToCome, premium, legacy];
    const api = catalogue(plans, {
      'PUT /v1/admin/plan-ranks': ({ body }) => {
        sent = body;
        return planList(plans);
      },
    });
    const user = userEvent.setup();
    renderPanel('/revenue/plans', api);
    await user.click(await screen.findByRole('button', { name: 'Order of the plans' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Order of the plans' }));
    expect(dialog.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Premium', 'Plus']);
    expect(dialog.getByRole<HTMLButtonElement>('button', { name: 'Save the order' }).disabled).toBe(true);
    await user.click(dialog.getByRole('button', { name: 'Move Plus up' }));
    expect(dialog.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Plus', 'Premium']);
    await user.click(dialog.getByRole('button', { name: 'Save the order' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent).toEqual({ order: ['plus_2', 'premium', 'plus', 'legacy'] });
  });

  it('says how many would get less when an order is refused, and leaves the order as it was', async () => {
    const api = catalogue([free, plus, premium], { 'PUT /v1/admin/plan-ranks': () => problem(409, 'conflict', { reason: 'paid_holders', holders: 3, lastEndsAt: '2027-02-01T10:00:00.000Z', takesAway: ['daily_likes'], paidFor: 'premium' }) });
    const user = userEvent.setup();
    renderPanel('/revenue/plans', api);
    await user.click(await screen.findByRole('button', { name: 'Order of the plans' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Order of the plans' }));
    await user.click(dialog.getByRole('button', { name: 'Move Plus up' }));
    await user.click(dialog.getByRole('button', { name: 'Save the order' }));
    expect((await dialog.findByRole('alert')).textContent).toBe('3 people have more than one plan and get what the upper one gives: in this order that is less than they paid for. The order stays as it was.');
  });

  it('has nothing to change for anybody but an owner', async () => {
    wide();
    signInAs(adminWith(['billing.read', 'billing.catalog']));
    renderPanel('/revenue/plans', catalogue());
    await screen.findByRole('link', { name: 'See Plus' });
    expect(screen.queryByRole('link', { name: 'New plan' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Order of the plans' })).toBeNull();
  });

  it('is not there without the right to it', async () => {
    signInAs(adminWith(['users.read']));
    const api = catalogue();
    renderPanel('/revenue/plans', api);
    await screen.findByRole('navigation', { name: 'Sections' });
    expect(screen.queryByText('Plans')).toBeNull();
    expect(api.of('GET /v1/admin/plans')).toHaveLength(0);
    expect(api.of('GET /v1/admin/store-products')).toHaveLength(0);
  });
});

describe('a plan’s page', () => {
  it('raises a number at once, and says for how many people before it does', async () => {
    let sent: unknown;
    const api = catalogue(all, {
      'PATCH /v1/admin/plans/plus': ({ body }) => {
        sent = body;
        return { ...plus, quotas: { ...plus.quotas, daily_likes: 130 }, updatedAt: '2026-11-09T13:00:00.000Z' };
      },
    });
    const user = userEvent.setup();
    renderPanel('/revenue/plans/plus', api);
    const likes = await number('Likes a day');
    expect(screen.getByText('How many people one can like in a day.')).toBeTruthy();
    expect(screen.getByText('Free 25, Premium Unlimited')).toBeTruthy();
    await type(user, likes, '125');
    await user.click(screen.getAllByRole('button', { name: 'More' })[0]!);
    const dialog = await review(user);
    expect(dialog.getByText('The 412 people who have Plus now get it at once, and so does whoever buys it from here on.')).toBeTruthy();
    expect(dialog.getByRole('listitem').textContent).toBe('Likes a day100130');
    expect(sent).toBeUndefined();
    await user.click(dialog.getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent).toEqual({ quotas: { daily_likes: 130 } });
    // Nothing waits any more.
    expect(screen.queryByRole('button', { name: 'Look and publish' })).toBeNull();
  });

  it('does not take from people who paid: it says how many and until when, and makes the same for the buyers to come', async () => {
    let sent: unknown;
    let plans: AdminPlan[] = all;
    const api = catalogue(all, {
      'GET /v1/admin/plans': () => planList(plans),
      'PATCH /v1/admin/plans/plus': () => problem(409, 'conflict', { reason: 'paid_holders', holders: 400, lastEndsAt: plus.holders.lastEndsAt, takesAway: [] }),
      'POST /v1/admin/plans/plus/successor': ({ body }) => {
        sent = body;
        plans = [free, plusOfNow, { ...plusToCome, quotas: { ...plus.quotas, daily_likes: 80, monthly_boosts: 2 } }, premium, legacy];
        return [201, plans[2]];
      },
    });
    const user = userEvent.setup();
    const { router } = renderPanel('/revenue/plans/plus', api);
    await type(user, await number('Likes a day'), '80');
    await type(user, await number('Boosts a month'), '2');
    expect(screen.getByText('Those who paid keep what they have; less is only possible for the buyers to come.')).toBeTruthy();
    const dialog = await review(user, 'Nothing is taken from people who paid');
    expect(dialog.getByText('400 people have Plus now and paid for it, the last until Jan 20, 2027. What they bought stays as it is.')).toBeTruthy();
    expect(dialog.queryByRole('button', { name: 'Publish' })).toBeNull();
    await user.click(dialog.getByRole('button', { name: 'From now on' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/revenue/plans/plus_2'));
    // The new one takes both; the one people have is not touched.
    expect(sent).toEqual({ quotas: { daily_likes: 80, monthly_boosts: 2 } });
    expect(api.of('PATCH /v1/admin/plans/plus')).toHaveLength(0);
    expect(planDraft('plus').size).toBe(0);
    await screen.findByText('Not sold yet: it is being made ready to take the place of the Plus of before.');
  });

  it('only leaves the lowering out when that is what is wanted, and keeps the raise', async () => {
    const user = userEvent.setup();
    renderPanel('/revenue/plans/plus', catalogue());
    await type(user, await number('Likes a day'), '80');
    await type(user, await number('Boosts a month'), '2');
    const dialog = await review(user, 'Nothing is taken from people who paid');
    await user.click(dialog.getByRole('button', { name: 'Do not take it away' }));
    const rest = within(await screen.findByRole('dialog', { name: 'Have a look before it goes out' }));
    expect(rest.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Boosts a month12']);
  });

  it('believes the API’s count over its own: somebody paid since the page was read', async () => {
    const quiet = { ...plus, holders: { people: 3, paid: 0, lastEndsAt: null } };
    const api = catalogue([free, quiet, premium], {
      'PATCH /v1/admin/plans/plus': () => problem(409, 'conflict', { reason: 'paid_holders', holders: 1, lastEndsAt: '2027-02-01T10:00:00.000Z', takesAway: ['daily_likes'] }),
    });
    const user = userEvent.setup();
    renderPanel('/revenue/plans/plus', api);
    await type(user, await number('Likes a day'), '80');
    const dialog = await review(user);
    expect(dialog.getByText('Nobody paid for Plus. For the 3 people who got it as a gift it changes at once.')).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Publish' }));
    const refused = within(await screen.findByRole('dialog', { name: 'Nothing is taken from people who paid' }));
    expect(refused.getByText('1 person has Plus now and paid for it, the last until Feb 1, 2027. What they bought stays as it is.')).toBeTruthy();
    expect(refused.getByRole('button', { name: 'From now on' })).toBeTruthy();
    // The change is still there; nothing was saved.
    expect(planDraft('plus').get('quota.daily_likes')).toBe(80);
  });

  it('says it when they paid for another plan and have this one too, as a gift: it is the one that counts for them', async () => {
    const api = catalogue(all, {
      'PATCH /v1/admin/plans/premium': () => problem(409, 'conflict', { reason: 'paid_holders', holders: 2, lastEndsAt: '2027-02-01T10:00:00.000Z', takesAway: ['daily_likes'], paidFor: 'plus' }),
    });
    const user = userEvent.setup();
    renderPanel('/revenue/plans/premium', api);
    await type(user, await number('Likes a day'), '50');
    await user.click((await review(user)).getByRole('button', { name: 'Publish' }));
    const refused = within(await screen.findByRole('dialog', { name: 'Nothing is taken from people who paid' }));
    expect(refused.getByText('2 people paid for Plus and have Premium too: with this they would get less than they bought. The last until Feb 1, 2027.')).toBeTruthy();
    expect(refused.getByRole('button', { name: 'From now on' })).toBeTruthy();
  });

  it('has nothing to offer in a plan that is not sold any more: what is left of it is theirs', async () => {
    const kept: AdminPlan = { ...plus, active: false, onSale: false, archivedAt: '2026-11-08T10:00:00.000Z', replacedBy: 'plus_2' };
    const user = userEvent.setup();
    renderPanel('/revenue/plans/plus', catalogue([free, kept, { ...plusToCome, active: true, onSale: true }, premium]));
    const still = within(await screen.findByRole('region', { name: 'Who still has it' }));
    expect(still.getByRole('heading').textContent).toBe('412 people still have this');
    expect(still.getByText(/every renewal gives them the same/).textContent).toContain('The last one paid for ends Jan 20, 2027.');
    expect(still.getByRole('link', { name: 'The new Plus, sold in its place' }).getAttribute('href')).toBe('/revenue/plans/plus_2');
    // It is not on the paywall, so there is nothing to say about that.
    expect(screen.queryByRole('switch', { name: 'Sold' })).toBeNull();
    await type(user, await number('Likes a day'), '80');
    const dialog = await review(user, 'Nothing is taken from people who paid');
    expect(dialog.queryByRole('button', { name: 'From now on' })).toBeNull();
    await user.click(dialog.getByRole('button', { name: 'Do not take it away' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(planDraft('plus').size).toBe(0);
  });

  it('keeps everybody’s plan sold and in its place, and lowers it: nobody pays for it', async () => {
    let sent: unknown;
    const api = catalogue(all, {
      'PATCH /v1/admin/plans/free': ({ body }) => {
        sent = body;
        return { ...free, quotas: { ...free.quotas, daily_likes: 20 }, updatedAt: '2026-11-09T13:00:00.000Z' };
      },
    });
    const user = userEvent.setup();
    renderPanel('/revenue/plans/free', api);
    await type(user, await number('Likes a day'), '20');
    for (const name of ['Sold', 'Shown first']) expect(screen.queryByRole('switch', { name })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Put this plan away' })).toBeNull();
    const dialog = await review(user);
    expect(dialog.getByText('For everybody without another plan, at once.')).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(sent).toEqual({ quotas: { daily_likes: 20 } }));
  });

  it('turns each switch with what it means beside it, the chat’s in a group of their own, all on by default', async () => {
    wide();
    let sent: unknown;
    const list = planList(all);
    list.catalog.flags.find((flag) => flag.key === 'chat_gifs')!.off = true;
    const api = catalogue(all, {
      'GET /v1/admin/plans': () => list,
      'PATCH /v1/admin/plans/premium': ({ body }) => {
        sent = body;
        return { ...premium, features: { ...premium.features, chat_photos: false }, updatedAt: '2026-11-09T13:00:00.000Z' };
      },
    });
    const user = userEvent.setup();
    renderPanel('/revenue/plans/premium', api);
    const chat = within(await screen.findByRole('region', { name: 'Chat and calls' }));
    expect(chat.getAllByRole('switch').map((hand) => hand.getAttribute('aria-checked'))).toEqual(['true', 'true', 'true', 'true', 'true']);
    expect(chat.getByText('Sends photos. Those of the other person are seen either way.')).toBeTruthy();
    // What the whole app has off now is said where the plan promises it.
    expect(chat.getByText(/Off for the whole app now/)).toBeTruthy();
    await user.click(chat.getByRole('switch', { name: 'Photos in chat' }));
    const dialog = await review(user);
    expect(dialog.getByText('Nobody has Premium now; the next buyer gets this.')).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(sent).toEqual({ features: { chat_photos: false } }));
  });

  it('opens the paywall on one plan only: one request, in which the API takes the mark from the plan that had it', async () => {
    const first = { ...premium, badge: 'popular' as const };
    const api = catalogue([free, plus, first], {
      'PATCH /v1/admin/plans/plus': () => ({ ...plus, badge: 'popular', updatedAt: '2026-11-09T13:00:01.000Z' }),
    });
    const user = userEvent.setup();
    renderPanel('/revenue/plans/plus', api);
    await user.click(await screen.findByRole('switch', { name: 'Shown first' }));
    const dialog = await review(user);
    expect(dialog.getByText('What people get does not change.')).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Two requests could leave two plans in that place, or none: the second one refused, or another owner in between.
    expect(api.calls.filter((call) => call.method === 'PATCH').map((call) => [call.path, call.body])).toEqual([['/v1/admin/plans/plus', { badge: 'popular' }]]);
  });

  it('waits until it has a name again', async () => {
    const user = userEvent.setup();
    renderPanel('/revenue/plans/plus', catalogue());
    await user.click(await screen.findByRole('button', { name: /^Name/ }));
    const names = within(screen.getByRole('group', { name: 'Name' }));
    await user.clear(names.getByRole('textbox', { name: 'Persian' }));
    expect(screen.queryByText('Write a name for it.')).toBeNull();
    await user.clear(names.getByRole('textbox', { name: 'English' }));
    expect(await screen.findByText('Write a name for it.')).toBeTruthy();
    const dialog = await review(user);
    expect(dialog.getByRole<HTMLButtonElement>('button', { name: 'Publish' }).disabled).toBe(true);
  });

  it('keeps what was changed when the page is left, until it is dropped', async () => {
    const user = userEvent.setup();
    const { router } = renderPanel('/revenue/plans/plus', catalogue());
    await type(user, await number('Likes a day'), '125');
    await router.navigate('/revenue/plans/free');
    await waitFor(async () => expect((await number('Likes a day')).getAttribute('aria-valuetext')).toBe('25'));
    await router.navigate('/revenue/plans/plus');
    await waitFor(async () => expect((await number('Likes a day')).getAttribute('aria-valuetext')).toBe('125'));
    await user.click(screen.getByRole('button', { name: 'Drop' }));
    expect((await number('Likes a day')).getAttribute('aria-valuetext')).toBe('100');
  });

  it('asks before it is put away, and says whoever has it keeps it', async () => {
    const away = { ...plus, active: false, onSale: false, archivedAt: '2026-11-09T14:00:00.000Z', updatedAt: '2026-11-09T14:00:00.000Z' };
    const api = catalogue(all, { 'POST /v1/admin/plans/plus/archive': () => away });
    const user = userEvent.setup();
    renderPanel('/revenue/plans/plus', api);
    const button = await screen.findByRole('button', { name: 'Put away' });
    await user.click(button);
    const dialog = within(await screen.findByRole('alertdialog', { name: 'Put Plus away?' }));
    expect(dialog.getByText(/Whoever has it keeps it until their subscription ends, and at every renewal/)).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(api.of('POST /v1/admin/plans/plus/archive')).toHaveLength(0);
    await waitFor(() => expect(document.activeElement).toBe(button));
    await user.click(button);
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Put away' }));
    await screen.findByText(wholeText('Plus is put away.'));
    expect(api.of('POST /v1/admin/plans/plus/archive')).toHaveLength(1);
  });

  it('says before it is brought back that the one sold in its place goes on being sold: two of one name would stand side by side', async () => {
    const kept: AdminPlan = { ...plus, active: false, onSale: false, archivedAt: '2026-11-08T10:00:00.000Z', replacedBy: 'plus_2' };
    const now: AdminPlan = { ...plusToCome, active: true, onSale: true };
    const user = userEvent.setup();
    const api = catalogue([free, kept, now, premium], { 'POST /v1/admin/plans/plus/unarchive': () => ({ ...kept, archivedAt: null, replacedBy: null, updatedAt: '2026-11-09T14:00:00.000Z' }) });
    renderPanel('/revenue/plans/plus', api);
    await user.click(await screen.findByRole('button', { name: 'Bring back' }));
    const dialog = within(await screen.findByRole('alertdialog', { name: 'Bring Plus back?' }));
    expect(dialog.getByText('To sell it, turn on “Sold” first and then its prices. The new Plus goes on being sold; to have this one in its place, put that one away.')).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Bring back' }));
    await screen.findByText(wholeText('Plus is back.'));
  });

  it('has only its own prices to speak of when nothing is sold in its place', async () => {
    const user = userEvent.setup();
    renderPanel('/revenue/plans/legacy', catalogue());
    await user.click(await screen.findByRole('button', { name: 'Bring back' }));
    expect(within(await screen.findByRole('alertdialog', { name: 'Bring Legacy back?' })).getByText('To sell it, turn on “Sold” first and then its prices.')).toBeTruthy();
  });

  it('says the API’s refusals in the panel’s words, by their reason, never by the English detail', async () => {
    let answer: unknown = problem(409, 'conflict', { detail: 'The plan is archived.', reason: 'plan_archived' });
    const user = userEvent.setup();
    renderPanel('/revenue/plans/plus', catalogue(all, { 'PATCH /v1/admin/plans/plus': () => answer }));
    await type(user, await number('Likes a day'), '125');
    const dialog = await review(user);
    const publish = () => user.click(dialog.getByRole('button', { name: 'Publish' }));
    await publish();
    expect(await dialog.findByText(wholeText('This plan is put away; bring it back first.'))).toBeTruthy();
    // A rule of the catalogue the API checked: the panel's words, the constraint only as the detail.
    answer = problem(422, 'field_invalid', { detail: 'x', errors: [{ in: 'body', pointer: '', code: 'catalog_rule', message: 'The change breaks a rule of the catalogue (plans_rank_check).' }] });
    await publish();
    expect(await dialog.findByText(wholeText(messages.en['catalog.error.rule']))).toBeTruthy();
    // A reason this panel has no words for: a sentence of its own, the API's text only as the technical detail.
    answer = problem(409, 'conflict', { detail: 'Something new clashed.', reason: 'brand_new' });
    await publish();
    await waitFor(() => expect(dialog.getByRole('alert').textContent).toContain('Technical detail: Something new clashed.'));
  });

  it('shows everything and changes nothing for anybody but an owner', async () => {
    wide();
    signInAs(adminWith(['billing.read', 'billing.catalog']));
    renderPanel('/revenue/plans/plus', catalogue());
    await screen.findByText('Only an owner can change these.');
    expect(screen.getByText('100')).toBeTruthy();
    expect(within(screen.getByRole('main')).queryAllByRole('switch')).toEqual([]);
    expect(within(screen.getByRole('main')).queryAllByRole('spinbutton')).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Put away' })).toBeNull();
  });
});

describe('a plan that waits to be sold in the place of another', () => {
  const waiting = [free, plusOfNow, plusToCome, premium];
  const twins = shopWith([...prices.items, productOf({ id: '71', productId: 'sub.plus2.1m', plan: 'plus_2', active: false, inApp: 'hidden' }), productOf({ id: '72', productId: 'sub.plus2.3m', plan: 'plus_2', period: 'P3M', listPrice: toman(219_000), active: false, inApp: 'hidden' })]);

  it('is said beside the one it follows, and what is left is its prices in the store', async () => {
    wide();
    const user = userEvent.setup();
    const { router } = renderPanel('/revenue/plans', catalogue(waiting, { 'GET /v1/admin/store-products': () => twins }));
    await screen.findByText('The new Plus is not sold yet');
    // It is no fourth column.
    expect(screen.getAllByRole('columnheader').map((head) => head.textContent)).toEqual(['Free', 'Plus', 'Premium']);
    await user.click(screen.getByRole('link', { name: 'Go on' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/revenue/plans/plus_2'));
    const left = within(await screen.findByRole('region', { name: 'What is left before it is sold' }));
    expect(left.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['1 monthId in Cafe Bazaarsub.plus2.1mTurn on', '3 monthsId in Cafe Bazaarsub.plus2.3mTurn on']);
    // It is on the paywall only by its first price.
    expect(screen.queryByRole('switch', { name: 'Sold' })).toBeNull();
    await user.click(left.getAllByRole('button', { name: 'Turn on' })[0]!);
    const dialog = within(await screen.findByRole('dialog', { name: 'Turn New Plus, 1 month on?' }));
    // The one before leaves the shop with every price of its own: what has no price in its place yet is said, and what the store still needs.
    expect(dialog.getAllByRole('listitem').map((note) => note.textContent)).toEqual([
      'With it on, the Plus of before is not sold any more; the 412 people who have that keep it. Do not remove its products in the console of Cafe Bazaar: they renew through them.',
      'Until you turn on 3 months too, Plus is sold for 1 month only.',
    ]);
  });

  it('says which prices the one before leaves without another, in one natural sentence, and only those', async () => {
    const before = [...prices.items, productOf({ id: '61', productId: 'sub.plus.6m', period: 'P6M', listPrice: toman(399_000) }), productOf({ id: '62', productId: 'sub.plus.12m', period: 'P12M', listPrice: toman(699_000), active: false, inApp: 'hidden' })];
    const next = ['P1M', 'P3M', 'P6M'].map((period, at) => productOf({ id: String(71 + at), productId: `sub.plus2.${at}`, plan: 'plus_2', period, active: false, inApp: 'hidden' }));
    const user = userEvent.setup();
    const notes = async (items: ReturnType<typeof productOf>[]) => {
      resetPanel();
      signInAs(owner);
      const { unmount } = renderPanel('/revenue/plans/plus_2', catalogue([free, { ...plusOfNow, holders: { people: 0, paid: 0, lastEndsAt: null } }, plusToCome, premium], { 'GET /v1/admin/store-products': () => shopWith(items) }), { locale: 'fa' });
      await user.click((await screen.findAllByRole('button', { name: 'روشن کردن' }))[0]!);
      const said = within(await screen.findByRole('dialog')).getAllByRole('listitem').map((note) => note.textContent.replace(/[\u2066-\u2069]/g, ''));
      unmount();
      return said;
    };
    expect(await notes([...before, ...next])).toEqual(['با روشن شدنش، پلاس قبلی دیگر فروخته نمی‌شود؛ کسی هم آن را ندارد.', 'تا ۳ ماهه و ۶ ماهه را هم روشن نکنید، پلاس فقط ۱ ماهه فروخته می‌شود.']);
    expect(await notes([before[0]!, ...next])).toHaveLength(1);
  });

  it('can be given up: the one before goes on as it was', async () => {
    let plans: AdminPlan[] = waiting;
    const api = catalogue(waiting, {
      'GET /v1/admin/plans': () => planList(plans),
      'GET /v1/admin/store-products': () => twins,
      'POST /v1/admin/plans/plus_2/archive': () => {
        const gone = { ...plusToCome, archivedAt: '2026-11-09T14:00:00.000Z', updatedAt: '2026-11-09T14:00:00.000Z' };
        plans = [free, plus, gone, premium];
        return gone;
      },
    });
    const user = userEvent.setup();
    const { router } = renderPanel('/revenue/plans/plus_2', api);
    await user.click(await screen.findByRole('button', { name: 'I changed my mind' }));
    const dialog = within(await screen.findByRole('alertdialog', { name: 'Keep the one before?' }));
    await user.click(dialog.getByRole('button', { name: 'Yes, keep it' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/revenue/plans/plus'));
    await screen.findByText(wholeText('Plus stays as it was.'));
    expect(screen.queryByText('The new Plus is not sold yet')).toBeNull();
  });
});

describe('a new plan', () => {
  it('is a name and the plan it is made from; the rest is its own page’s', async () => {
    let sent: unknown;
    const gold = plan('gold', { rank: 4, sort: 3, onSale: false, names: { en: 'Gold' }, features: premium.features, quotas: premium.quotas });
    let plans: AdminPlan[] = all;
    const api = catalogue(all, {
      'GET /v1/admin/plans': () => planList(plans),
      'POST /v1/admin/plans': ({ body }) => {
        sent = body;
        plans = [...all, gold];
        return [201, gold];
      },
    });
    const user = userEvent.setup();
    const { router } = renderPanel('/revenue/plans/new', api);
    await user.click(await screen.findByRole('button', { name: 'Make it and go on' }));
    expect(await screen.findByText('Write a name for it.')).toBeTruthy();
    expect(api.of('POST /v1/admin/plans')).toHaveLength(0);
    await user.type(screen.getByRole('textbox', { name: 'Name of the plan' }), 'Gold');
    // The best plan is chosen already; one put away is not among them.
    expect(within(screen.getByRole('radiogroup', { name: 'Made from which?' })).getAllByRole('radio').map((option) => [option.getAttribute('value'), (option as HTMLInputElement).checked])).toEqual([['free', false], ['plus', false], ['premium', true]]);
    await user.click(screen.getByRole('button', { name: 'Make it and go on' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/revenue/plans/gold'));
    expect(sent).toEqual({ key: 'gold', names: { en: 'Gold' }, copyFrom: 'premium', features: premium.features, quotas: premium.quotas });
    await screen.findByRole('heading', { name: 'Gold' });
  });
});

describe('a press on the capsule while something is typed', () => {
  /** One change waits, and another number is half typed. */
  async function typing(user: ReturnType<typeof userEvent.setup>) {
    renderPanel('/revenue/plans/plus', catalogue());
    await type(user, await number('Boosts a month'), '2');
    const likes = await number('Likes a day');
    await user.click(likes);
    await user.clear(likes);
    await user.type(likes, '120');
    return likes as HTMLInputElement;
  }

  it('leaves the field its focus until it is over, and then counts what was typed', async () => {
    const user = userEvent.setup();
    const likes = await typing(user);
    const publish = screen.getByRole('button', { name: 'Look and publish' });
    await user.pointer({ keys: '[MouseLeft>]', target: publish });
    // On a phone the bar of places comes back with the focus gone, and the capsule would rise from under the finger.
    expect(document.activeElement).toBe(likes);
    await user.pointer({ keys: '[/MouseLeft]', target: publish });
    const changes = within(await screen.findByRole('dialog')).getAllByRole('listitem');
    expect(changes.map((item) => item.textContent).join()).toContain('Likes a day100120');
    expect(changes).toHaveLength(2);
  });

  it('drops what was typed with the rest, so that nothing of it comes back later', async () => {
    const user = userEvent.setup();
    const likes = await typing(user);
    await user.click(screen.getByRole('button', { name: 'Drop' }));
    await user.click(document.body);
    expect(screen.queryByRole('button', { name: 'Look and publish' })).toBeNull();
    expect(likes.value).toBe('100');
  });

  it('finds the capsule there, not the bar of places, which steps aside for the keyboard', () => {
    const css = readFileSync(path.resolve(import.meta.dirname, '../src/index.css'), 'utf8');
    // Hidden, not `display: none`: the bar's own `flex` is a utility and wins over what the base layer displays.
    expect(css).toMatch(/:focus\) \{\s*--shell-foot: 0px;\s*& [^{]*\[data-slot='phone-bar'\][^{]*\{\s*visibility: hidden;/);
  });
});

describe('in Persian', () => {
  it('reads from right to left, its numbers in Persian digits; typed ones count in any digits', async () => {
    let sent: unknown;
    const api = catalogue(all, {
      'PATCH /v1/admin/plans/plus': ({ body }) => {
        sent = body;
        return { ...plus, quotas: { ...plus.quotas, daily_likes: 120 }, updatedAt: '2026-11-09T13:00:00.000Z' };
      },
    });
    const user = userEvent.setup();
    renderPanel('/revenue/plans/plus', api, { locale: 'fa' });
    await screen.findByRole('heading', { name: 'پلاس' });
    expect(document.documentElement.dir).toBe('rtl');
    const likes = await number('لایک در روز');
    expect((likes as HTMLInputElement).value).toBe('۱۰۰');
    for (const field of screen.getAllByRole('spinbutton')) expect((field as HTMLInputElement).value).toMatch(/^[۰-۹]+$|^ندارد$/);
    await type(user, likes, '120');
    expect((likes as HTMLInputElement).value).toBe('۱۲۰');
    await user.click(screen.getByRole('button', { name: messages.fa['controls.capsule.review'] }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/^۴۱۲ نفری که الان پلاس دارند/)).toBeTruthy();
    expect(dialog.getByRole('listitem').textContent).toBe('لایک در روز۱۰۰۱۲۰');
    await user.click(dialog.getByRole('button', { name: messages.fa['controls.review.publish'] }));
    await waitFor(() => expect(sent).toEqual({ quotas: { daily_likes: 120 } }));
    // Neither a Latin digit nor a rial anywhere, but for the key in the folded technical details.
    expect(within(screen.getByRole('main')).queryByText(/[0-9]|ریال/)).toBeNull();
  });

  it('speaks of one person as of one: the verb after a number follows it', async () => {
    const say = (key: MessageKey, count: string) => translate('fa', key, { count, name: 'پلاس', paid: 'پلاس', store: 'کافه‌بازار', date: '۶ فروردین ۱۴۰۶' });
    expect(['۱', '۹', '۱٬۲۰۴'].map((count) => say('plans.paid', count))).toEqual(['۱ نفر پولش را داده', '۹ نفر پولش را داده‌اند', '۱٬۲۰۴ نفر پولش را داده‌اند']);
    expect(say('plans.before.heldUntil', '۱')).toBe('۱ نفر هنوز دارد، تا ۶ فروردین ۱۴۰۶');
    expect(say('plan.keep.who', '۱')).toBe('۱ نفر الان پلاس دارد و پولش را داده، تا ۶ فروردین ۱۴۰۶. هر چه خریده، همان می‌ماند.');
    expect(say('plan.keep.who', '۴۱۲')).toBe('۴۱۲ نفر الان پلاس دارند و پولش را داده‌اند؛ آخری تا ۶ فروردین ۱۴۰۶. هر چه خریده‌اند، همان می‌ماند.');
    expect(say('product.on.takesOver', '۱')).toContain('؛ ۱ نفری که آن را دارد، نگهش می‌دارد. ');
    // No sentence about plans, prices and purchases says a number of people with a verb for many and nothing else.
    const ours = (Object.keys(messages.fa) as MessageKey[]).filter((key) => /^(plans?|products?|shop|purchases?)\./.test(key));
    expect(ours.length).toBeGreaterThan(200);
    expect(ours.filter((key) => /\{(count|n)\} نفر[^.]*ند(?!\p{L})/u.test(messages.fa[key]))).toEqual([]);
    // The page, with one who paid and one with a gift.
    wide();
    const few = { ...plus, holders: { people: 2, paid: 1, lastEndsAt: '2027-03-26T10:00:00.000Z' } };
    renderPanel('/revenue/plans', catalogue([free, few, premium]), { locale: 'fa' });
    expect(await screen.findByText('۱ نفر پولش را داده')).toBeTruthy();
  });
});
