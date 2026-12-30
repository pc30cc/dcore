import type { AdminBulkItem, AdminGroupGiftPreview, AdminPerson } from '@app/shared';
import { GIFT_MAX, GROUP_GIFT_PEOPLE_MAX } from '@app/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { messages } from '../src/i18n/messages';
import { firstAmount, giftChoices, giftFilterOf, giftPeriod, quickAmounts } from '../src/lib/gifts';
import { resetToastsForTests } from '../src/lib/toast';
import { adminWith, owner, plan, planList, problem, renderPanel, resetPanel, signInAs, wholeText, type Handler } from './panel';
import { groupGiftOf } from './revenueFixtures';
import { detail, person, personApi, SARA } from './userFixtures';

/**
 * A gift: to one person (two presses for five super likes), to several who
 * were chosen in the list, and, for the owner alone, to everybody some chips
 * leave. What the server holds the most of, what is said before it is sent,
 * and that a second press gives nothing twice.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const GIFT = `POST /v1/admin/users/${SARA}/gift`;
const DAY = 86_400_000;
const plans = () =>
  planList([
    plan('free', { rank: 0 }),
    plan('plus', { rank: 1, names: { en: 'Plus', fa: 'پلاس' } }),
    plan('premium', { rank: 2, names: { en: 'Premium', fa: 'پریمیوم' } }),
    plan('gold', { rank: 3, archivedAt: '2026-10-01T10:00:00.000Z', active: false }),
  ]);
const OWNER = { ...owner, permissions: ['users.read', 'users.gift', 'users.bulk', 'billing.read', 'billing.grant'] as const };

beforeEach(() => {
  resetPanel();
  resetToastsForTests();
  signInAs({ ...OWNER, permissions: [...OWNER.permissions] });
});

const api = (extra: Record<string, Handler> = {}) =>
  personApi({
    'GET /v1/admin/plans': plans,
    [GIFT]: () => [201, { gift: { id: '1' }, sideEffects: 'done' }],
    ...extra,
  });

/** «Give a gift» at the end of a person's head, and the sheet it opens. */
async function giveSara(user: UserEvent, name = 'Sara Ahmadi') {
  await user.click(await within(await screen.findByRole('main')).findByRole('button', { name: 'Give a gift' }));
  return screen.findByRole('dialog', { name: `A gift for ${name}` });
}

describe('the rules of a gift', () => {
  it('offers what each scope may give, days by each plan on sale, never the free plan nor an archived one', () => {
    const all = plans().items;
    expect(giftChoices('person', all)).toEqual([{ what: 'superlike' }, { what: 'boost' }, { what: 'spotlight' }, { what: 'dm' }, { what: 'plan_days', plan: 'plus' }, { what: 'plan_days', plan: 'premium' }]);
    expect(giftChoices('group', all)).toEqual([{ what: 'superlike' }, { what: 'boost' }, { what: 'plan_days', plan: 'plus' }, { what: 'plan_days', plan: 'premium' }]);
    // A role that does not read the plans gives from the wallet only.
    expect(giftChoices('person', []).map(({ what }) => what)).toEqual(['superlike', 'boost', 'spotlight', 'dm']);
  });

  it('never proposes more than the server takes', () => {
    for (const scope of ['person', 'chosen', 'group'] as const) {
      for (const [what, max] of Object.entries(GIFT_MAX[scope]) as [keyof (typeof GIFT_MAX)['person'], number][]) {
        expect(firstAmount(scope, what), `${scope} ${what}`).toBeLessThanOrEqual(max);
        expect(Math.max(...quickAmounts(scope, what)), `${scope} ${what}`).toBeLessThanOrEqual(max);
      }
    }
    expect(firstAmount('person', 'superlike')).toBe(5);
    expect(firstAmount('group', 'superlike')).toBe(3);
    expect(firstAmount('group', 'plan_days')).toBe(7);
  });

  it('puts days of a plan behind the plan somebody has, so nobody loses a day of it', () => {
    const now = Date.parse('2026-12-01T10:00:00.000Z');
    expect(giftPeriod({ plan: null }, { amount: 30 }, now)).toEqual({ from: null, until: '2026-12-31T10:00:00.000Z' });
    const plus = { key: 'plus', until: '2026-12-11T10:00:00.000Z', renews: false };
    expect(giftPeriod({ plan: plus }, { amount: 7 }, now)).toEqual({ from: '2026-12-11T10:00:00.000Z', until: '2026-12-18T10:00:00.000Z' });
    // A plan that has run out holds nothing up.
    expect(giftPeriod({ plan: { ...plus, until: '2026-11-11T10:00:00.000Z' } }, { amount: 7 }, now)).toEqual({ from: null, until: '2026-12-08T10:00:00.000Z' });
  });

  it('makes a group by everything the list can be narrowed to, but a complaint and the state of an account', () => {
    expect(giftFilterOf({ city: 112931, gender: 'woman', new: true, plan: true, unliked: true, complaint: true, filter: 'banned' })).toEqual({ city: 112931, gender: 'woman', new: true, plan: true, unliked: true });
  });
});

describe('a gift for one person', () => {
  it('is five super likes in two presses', async () => {
    const fake = api();
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, fake);
    const dialog = await giveSara(user);
    expect(within(dialog).getByRole('button', { name: 'Super likes' }).getAttribute('aria-pressed')).toBe('true');
    expect(within(dialog).getByRole<HTMLInputElement>('spinbutton', { name: 'How many?' }).value).toBe('5');
    expect(within(dialog).getByText('It is added to their account right away.')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Send it' }));
    expect(await screen.findByText(wholeText('Sara Ahmadi got 5 super likes'))).toBeTruthy();
    const body = fake.of(GIFT)[0]!.body as Record<string, unknown>;
    expect(body).toEqual({ requestId: body['requestId'], what: 'superlike', amount: 5 });
    expect(body['requestId']).toMatch(UUID);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('is a month of a plan in three, and says until when', async () => {
    const fake = api({ [`GET /v1/admin/users/${SARA}`]: () => detail({ plan: { key: 'plus', names: { en: 'Plus' }, until: new Date(Date.now() + 10 * DAY).toISOString(), renews: true } }) });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, fake);
    const dialog = await giveSara(user);
    // The plans on sale, each by its own name.
    expect(await within(dialog).findByRole('button', { name: 'Days of Premium' })).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: /Free|Gold/ })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Days of Plus' }));
    expect(within(dialog).getByRole<HTMLInputElement>('spinbutton', { name: 'How many days?' }).value).toBe('30');
    expect(within(dialog).getByText(/^Their plan now runs until .+\. These days begin after it and last until .+\.$/)).toBeTruthy();
    expect(within(dialog).getByText('Their plan renews by itself; these days help once it no longer does.')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Send it' }));
    expect(await screen.findByText(wholeText('Sara Ahmadi got 30 days of Plus'))).toBeTruthy();
    expect(fake.of(GIFT)[0]!.body).toMatchObject({ what: 'plan_days', plan: 'plus', amount: 30 });
  });

  it('goes up and down by the thumb, by a number one press away and by typing, and never past what the server takes', async () => {
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, api());
    const dialog = await giveSara(user);
    const number = within(dialog).getByRole<HTMLInputElement>('spinbutton');
    await user.click(within(dialog).getByRole('button', { name: 'More' }));
    expect(number.value).toBe('6');
    await user.click(within(dialog).getByRole('button', { name: '10' }));
    expect(number.value).toBe('10');
    expect(within(dialog).getByRole('button', { name: '10' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.keyDown(number, { key: 'ArrowDown' });
    expect(number.value).toBe('9');
    fireEvent.change(number, { target: { value: '5000' } });
    fireEvent.blur(number);
    expect(number.value).toBe('1000');
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'More' }).disabled).toBe(true);
    // Another thing starts at what one usually gives of it.
    await user.click(within(dialog).getByRole('button', { name: 'Boosts' }));
    expect(within(dialog).getByRole<HTMLInputElement>('spinbutton').value).toBe('1');
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Less' }).disabled).toBe(true);
  });

  it('gives once however often it is pressed: the id is made with the sheet, and a repeat is done', async () => {
    let answers: unknown[] = [problem(503, 'service_unavailable'), problem(409, 'conflict', { reason: 'duplicate_request' })];
    const fake = api({ [GIFT]: () => answers.shift() });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, fake);
    const dialog = await giveSara(user);
    await user.type(within(dialog).getByRole('textbox', { name: /^Why\?/ }), 'Contest winner');
    const send = within(dialog).getByRole('button', { name: 'Send it' });
    await user.click(send);
    expect(await screen.findByText('The service is busy. Try again in a moment.')).toBeTruthy();
    await user.click(send);
    expect(await screen.findByText('This gift had been sent already')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const [a, b] = fake.of(GIFT).map((call) => call.body as Record<string, unknown>);
    expect(a).toMatchObject({ what: 'superlike', amount: 5, note: 'Contest winner' });
    expect(b!['requestId']).toBe(a!['requestId']);
    // Changed after a refusal it is another gift, with an id of its own.
    answers = [problem(422, 'field_invalid', { errors: [{ pointer: '/amount', code: 'gift_too_big', message: 'x' }] }), [201, { gift: { id: '2' }, sideEffects: 'done' }]];
    const again = await giveSara(user);
    await user.click(within(again).getByRole('button', { name: 'Send it' }));
    expect(await within(again).findByText('That is too much for one gift. Choose a smaller number.')).toBeTruthy();
    await user.click(within(again).getByRole('button', { name: 'Less' }));
    expect(within(again).queryByText('That is too much for one gift. Choose a smaller number.')).toBeNull();
    await user.click(within(again).getByRole('button', { name: 'Send it' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const [, , c, d] = fake.of(GIFT).map((call) => call.body as Record<string, unknown>);
    expect(c!['requestId']).not.toBe(a!['requestId']);
    expect(d!['requestId']).not.toBe(c!['requestId']);
    expect(d).toMatchObject({ amount: 4 });
  });

  it('says a refusal in words, and when it was given but the app could not be told', async () => {
    const answers: unknown[] = [problem(422, 'field_invalid', { errors: [{ pointer: '/plan', code: 'archived_plan', message: 'archived' }] }), [201, { gift: { id: '1' }, sideEffects: 'failed' }]];
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, api({ [GIFT]: () => answers.shift() }));
    const dialog = await giveSara(user);
    await user.click(await within(dialog).findByRole('button', { name: 'Days of Premium' }));
    await user.click(within(dialog).getByRole('button', { name: 'Send it' }));
    expect(await screen.findByText('This plan is archived.')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Send it' }));
    expect(await screen.findByText('Saved. Some updates in the app will be late.')).toBeTruthy();
    expect(screen.queryByText(/got 30 days/)).toBeNull();
  });

  it('starts days on a later day when asked, with a day and a reason', async () => {
    const GRANT = 'POST /v1/admin/grants';
    const answers: unknown[] = [problem(422, 'field_invalid', { errors: [{ pointer: '/startsAt', code: 'starts_too_far', message: 'x' }] }), [201, { grant: { id: '9' }, sideEffects: 'done' }]];
    const fake = api({ [GRANT]: () => answers.shift() });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, fake);
    const dialog = await giveSara(user);
    expect(within(dialog).queryByRole('button', { name: 'Start on a later day' })).toBeNull();
    await user.click(await within(dialog).findByRole('button', { name: 'Days of Plus' }));
    await user.click(within(dialog).getByRole('button', { name: 'Start on a later day' }));
    expect(within(dialog).getByText('Choose the day it starts.')).toBeTruthy();
    const send = within(dialog).getByRole('button', { name: 'Send it' });
    await user.click(send);
    expect(within(dialog).getAllByText('Required.')).toHaveLength(2);
    expect(fake.of(GRANT)).toHaveLength(0);
    const day = within(dialog).getByLabelText<HTMLInputElement>('From which day?');
    const tomorrow = day.min;
    fireEvent.change(day, { target: { value: tomorrow } });
    await user.type(within(dialog).getByRole('textbox', { name: 'Why?' }), 'Their birthday');
    await user.click(send);
    // The server's own bound is said at the day.
    expect(await within(dialog).findByText('The start is too far ahead.')).toBeTruthy();
    await user.click(send);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(fake.of(GRANT).at(-1)!.body).toMatchObject({ user: SARA, plan: 'plus', days: 30, startsAt: new Date(`${tomorrow}T00:00:00`).toISOString(), reason: 'Their birthday' });
    expect(fake.of(GIFT)).toHaveLength(0);
  });

  it('gives a role without the plans what a wallet holds, and a role without the right nothing', async () => {
    signInAs(adminWith(['users.read', 'users.gift'], ['admin']));
    const user = userEvent.setup();
    const fake = api();
    const { unmount } = renderPanel(`/users/${SARA}`, fake);
    const dialog = await giveSara(user);
    expect(within(dialog).getByRole('group', { name: 'Which gift?' }).querySelectorAll('button')).toHaveLength(4);
    expect(fake.of('GET /v1/admin/plans')).toHaveLength(0);
    unmount();
    resetPanel();
    signInAs(adminWith(['users.read', 'support.read', 'support.write'], ['support']));
    renderPanel(`/users/${SARA}`, api());
    await screen.findByRole('tab', { name: 'Profile' });
    expect(screen.queryByRole('button', { name: 'Give a gift' })).toBeNull();
  });

  it('keeps the number across a switch of the panel’s language, in the new digits', async () => {
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, api());
    const dialog = await giveSara(user);
    await user.click(within(dialog).getByRole('button', { name: '10' }));
    fireEvent.change(screen.getByLabelText(messages.en['language.label']), { target: { value: 'fa' } });
    const persian = await screen.findByRole('dialog', { name: 'هدیه به Sara Ahmadi' });
    expect(within(persian).getByRole<HTMLInputElement>('spinbutton', { name: 'چند تا؟' }).value).toBe('۱۰');
    expect(within(persian).getByRole('button', { name: 'بفرست' })).toBeTruthy();
  });
});

describe('a gift for somebody who is looked for first', () => {
  const daniel = person('danielaaaaaa', { name: 'Daniel Weber', gender: 'man', age: 34, city: { en: 'Berlin' } });
  const SEARCH = 'POST /v1/admin/users/search';

  async function find(user: UserEvent) {
    await user.click(await screen.findByRole('button', { name: 'Give a gift' }));
    return screen.findByRole('dialog', { name: 'A gift for whom?' });
  }
  const page = (extra: Record<string, Handler> = {}) => api({ 'GET /v1/admin/grants': () => ({ items: [], nextCursor: null }), [SEARCH]: () => ({ items: [{ ...daniel, matchedBy: 'name' }] }), ...extra });

  it('finds them by name while it is typed', async () => {
    const fake = page();
    const user = userEvent.setup();
    renderPanel('/revenue/grants', fake);
    const finder = await find(user);
    await user.type(within(finder).getByRole('textbox', { name: 'A gift for whom?' }), 'Dani');
    const row = await within(finder).findByRole('button', { name: /Daniel Weber/ });
    expect(row.textContent).toBe('Daniel Weberage 34 · Man · Berlin');
    await user.click(row);
    const dialog = await screen.findByRole('dialog', { name: 'A gift for Daniel Weber' });
    // Back to the search, for somebody else.
    await user.click(within(dialog).getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('dialog', { name: 'A gift for whom?' })).toBeTruthy();
    expect(fake.of(SEARCH).every((call) => (call.body as { q: string }).q === 'Dani')).toBe(true);
  });

  it('asks for a number only when it is told to, once, in the body, and keeps it nowhere', async () => {
    const fake = page();
    const user = userEvent.setup();
    const { router } = renderPanel('/revenue/grants', fake);
    const finder = await find(user);
    await user.type(within(finder).getByRole('textbox', { name: 'A gift for whom?' }), '۰۹۱۲۰۰۰۱۱۲۲');
    // Such a look is counted and written down: never letter by letter.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(fake.of(SEARCH)).toHaveLength(0);
    await user.click(within(finder).getByRole('button', { name: 'Search' }));
    // One person has it: the gift is theirs at once.
    expect(await screen.findByRole('dialog', { name: 'A gift for Daniel Weber' })).toBeTruthy();
    expect(fake.of(SEARCH).map((call) => call.body)).toEqual([{ q: '09120001122' }]);
    expect(fake.calls.every((call) => !JSON.stringify([call.path, call.query]).includes('0912'))).toBe(true);
    expect(`${router.state.location.search}${JSON.stringify(router.state.location.state)}`).not.toMatch(/912|۹۱۲/);
    expect(JSON.stringify([{ ...window.localStorage }, { ...window.sessionStorage }])).not.toMatch(/912|۹۱۲/);
  });

  it('says when nobody has it', async () => {
    const user = userEvent.setup();
    renderPanel('/revenue/grants', page({ [SEARCH]: () => ({ items: [] }) }));
    const finder = await find(user);
    await user.type(within(finder).getByRole('textbox', { name: 'A gift for whom?' }), '4471{Enter}');
    expect(await within(finder).findByText('Nobody found')).toBeTruthy();
  });
});

describe('a gift for several', () => {
  const pid = (i: number) => `qqqqqqqqqqqa${String.fromCharCode(97 + i)}`;
  const three = ['Ava', 'Nika', 'Mina'].map((name, i) => person(pid(i), { name }));
  const SEVERAL = 'POST /v1/admin/users/bulk/gift';
  const list = (people: AdminPerson[], extra: Record<string, Handler> = {}) => api({ 'GET /v1/admin/users': () => ({ items: people, nextCursor: null }), ...extra });
  const results = (outcomes: AdminBulkItem['outcome'][]): AdminBulkItem[] => outcomes.map((outcome, i) => ({ user: { id: pid(i), status: 'active', name: three[i]!.name }, outcome, ...(outcome === 'done' ? { sideEffects: 'done' as const } : {}) }));

  async function chooseAll(user: UserEvent) {
    await user.click(await screen.findByRole('button', { name: 'Choose several' }));
    await user.click(screen.getByRole('checkbox', { name: 'Everybody on this page' }));
    await user.click(within(screen.getByRole('toolbar', { name: 'Chosen people' })).getByRole('button', { name: 'Give a gift' }));
    return screen.findByRole('dialog', { name: 'A gift for 3 people' });
  }

  it('says who, what each gets and what that comes to, and names their number on the button', async () => {
    const fake = list(three, { [SEVERAL]: () => ({ results: results(['done', 'done', 'done']), summaryRecorded: true }) });
    const user = userEvent.setup();
    renderPanel('/users', fake);
    const dialog = await chooseAll(user);
    expect(within(dialog).getByText(wholeText('Ava, Nika and 1 other'))).toBeTruthy();
    expect(within(dialog).getByText('5 super likes for each of them; 15 super likes in all.')).toBeTruthy();
    // No more to each than several may get.
    fireEvent.change(within(dialog).getByRole('spinbutton'), { target: { value: '400' } });
    expect(within(dialog).getByText(`${GIFT_MAX.chosen.superlike} super likes for each of them; ${3 * GIFT_MAX.chosen.superlike} super likes in all.`)).toBeTruthy();
    await user.type(within(dialog).getByRole('textbox', { name: /^Why\?/ }), 'Beta testers');
    await user.click(within(dialog).getByRole('button', { name: 'Send to 3 people' }));
    expect(await screen.findByText(wholeText('3 people got 10 super likes'))).toBeTruthy();
    const body = fake.of(SEVERAL)[0]!.body as Record<string, unknown>;
    expect(body).toMatchObject({ users: three.map((it) => it.id), confirm: 3, what: 'superlike', amount: GIFT_MAX.chosen.superlike, note: 'Beta testers' });
    expect(body['requestId']).toMatch(UUID);
    // Everybody has it: nobody stays chosen.
    await waitFor(() => expect(screen.queryByRole('toolbar', { name: 'Chosen people' })).toBeNull());
  });

  it('says who got it and who did not, and keeps those chosen for another try with the same id', async () => {
    const answers = [results(['done', 'failed', 'missing'])];
    const fake = list(three, { [SEVERAL]: () => (answers.length > 0 ? { results: answers.shift(), summaryRecorded: true } : problem(500, 'internal')) });
    const user = userEvent.setup();
    renderPanel('/users', fake);
    const dialog = await chooseAll(user);
    await user.click(within(dialog).getByRole('button', { name: 'Send to 3 people' }));
    await waitFor(() => expect(within(dialog).queryByRole('spinbutton')).toBeNull());
    for (const name of ['Nika', 'Mina']) expect(within(dialog).getByText(name)).toBeTruthy();
    expect(screen.queryByText(/people got/)).toBeNull();
    await user.click(within(dialog).getAllByRole('button').at(-1)!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(screen.getByRole('toolbar', { name: 'Chosen people' })).getByText('1 person')).toBeTruthy();
  });

  it('takes a repeat after a lost answer as given: it closes, and nobody stays chosen to be given it again', async () => {
    const answers: unknown[] = [problem(503, 'service_unavailable'), problem(409, 'conflict', { reason: 'duplicate_request' })];
    const fake = list(three, { [SEVERAL]: () => answers.shift() });
    const user = userEvent.setup();
    renderPanel('/users', fake);
    const dialog = await chooseAll(user);
    const send = within(dialog).getByRole('button', { name: 'Send to 3 people' });
    await user.click(send);
    expect(await screen.findByText('The service is busy. Try again in a moment.')).toBeTruthy();
    await user.click(send);
    expect(await screen.findByText('This gift had been sent already')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('toolbar', { name: 'Chosen people' })).toBeNull();
    const [a, b] = fake.of(SEVERAL).map((call) => call.body as Record<string, unknown>);
    expect(b!['requestId']).toBe(a!['requestId']);
  });

  it('is not offered without the right to act on several and to give', async () => {
    for (const permissions of [['users.read', 'users.gift'], ['users.read', 'users.bulk', 'users.warn']] as const) {
      signInAs(adminWith(permissions, ['admin']));
      const user = userEvent.setup();
      const { unmount } = renderPanel('/users', list(three));
      await screen.findByText('Ava');
      const choose = screen.queryByRole('button', { name: 'Choose several' });
      if (choose) {
        await user.click(choose);
        await user.click(screen.getByRole('checkbox', { name: 'Everybody on this page' }));
      }
      expect(screen.queryByRole('button', { name: 'Give a gift' })).toBeNull();
      unmount();
      resetPanel();
    }
  });
});

describe('a gift for a group', () => {
  const PREVIEW = 'GET /v1/admin/gifts/preview';
  const GIVE = 'POST /v1/admin/gifts';
  const preview = (people: number, extra: Partial<AdminGroupGiftPreview> = {}): AdminGroupGiftPreview => ({ people, tooMany: false, lately: 0, ...extra });
  const given = groupGiftOf('7', { state: 'running', endedAt: null, people: 40, given: 0, leftOut: 0 });
  const cities = { items: [{ id: 112931, name: { en: 'Tehran', fa: 'تهران' }, people: 2_400 }] };
  const page = (extra: Record<string, Handler> = {}) =>
    api({
      'GET /v1/admin/users': () => ({ items: [person('avaaaaaaaaaaa', { name: 'Ava' })], nextCursor: null }),
      'GET /v1/admin/users/cities': () => cities,
      'GET /v1/admin/gifts': () => ({ items: [given], nextCursor: null }),
      [PREVIEW]: (call) => preview(call.query['gender'] === 'woman' ? 40 : 90),
      [GIVE]: () => [201, { gift: given }],
      ...extra,
    });
  const totalButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'See the total' });

  async function open(user: UserEvent, name = 'A gift for all of these') {
    await user.click(await screen.findByRole('button', { name }));
    return screen.findByRole('dialog', { name: 'A gift for a group' });
  }

  it('starts from the chips of the list, counts at every change, and gives only once the total is typed', async () => {
    const fake = page();
    const user = userEvent.setup();
    const { router } = renderPanel('/users?gender=woman', fake);
    const dialog = await open(user);
    expect(await within(dialog).findByText('40 people get the gift')).toBeTruthy();
    expect(fake.of(PREVIEW).at(-1)!.query).toEqual({ gender: 'woman' });
    // Three super likes at most to each of a group, and it says so: «+» is not just dead.
    expect(within(dialog).getByRole<HTMLInputElement>('spinbutton').value).toBe('3');
    expect(within(dialog).getByText('each gets at most 3')).toBeTruthy();
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'More' }).disabled).toBe(true);
    await user.click(within(dialog).getByRole('button', { name: 'Less' }));
    await user.click(totalButton());
    expect(within(dialog).getByText('80 super likes')).toBeTruthy();
    expect(within(dialog).getByText('For 40 people, 2 super likes each')).toBeTruthy();
    expect(within(dialog).getByText(/^After you start it you have 15 seconds to change your mind\./)).toBeTruthy();
    const start = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Start' });
    expect(start.disabled).toBe(true);
    const typed = within(dialog).getByRole('textbox', { name: 'Type 80 to confirm' });
    await user.type(typed, '40');
    expect(start.disabled).toBe(true);
    await user.clear(typed);
    await user.type(typed, '۸۰');
    expect(start.disabled).toBe(false);
    expect(fake.of(GIVE)).toHaveLength(0);
    await user.click(start);
    expect(await screen.findByText('The gift is on its way')).toBeTruthy();
    const body = fake.of(GIVE)[0]!.body as Record<string, unknown>;
    expect(body).toMatchObject({ filter: { gender: 'woman' }, people: 40, confirm: 80, what: 'superlike', amount: 2 });
    expect(body['requestId']).toMatch(UUID);
    // Where it is on its way, and can be stopped.
    await waitFor(() => expect(`${router.state.location.pathname}${router.state.location.search}`).toBe('/revenue/grants?tab=group'));
  });

  it('says when it is for everybody, when nobody is left, when they are too many and who had one lately', async () => {
    let now = preview(90, { lately: 12 });
    const user = userEvent.setup();
    renderPanel('/users', page({ [PREVIEW]: () => now }));
    const dialog = await open(user, 'A gift for everybody');
    expect(await within(dialog).findByText('90 people get the gift')).toBeTruthy();
    expect(within(dialog).getByText('Everybody who is active')).toBeTruthy();
    expect(within(dialog).getByText('12 people had a group’s gift in the last 30 days and are left out this time.')).toBeTruthy();
    now = preview(0);
    await user.click(within(dialog).getByRole('button', { name: 'New this week' }));
    expect(await within(dialog).findByText('There is nobody in this group to give a gift to.')).toBeTruthy();
    expect(totalButton().disabled).toBe(true);
    now = preview(GROUP_GIFT_PEOPLE_MAX, { tooMany: true });
    await user.click(within(dialog).getByRole('button', { name: 'New this week' }));
    expect(await within(dialog).findByText(`This group has more than ${GROUP_GIFT_PEOPLE_MAX} people. Make it smaller by city, women or men.`)).toBeTruthy();
    expect(totalButton().disabled).toBe(true);
  });

  it('counts again when the group grew meanwhile, and asks for the new total', async () => {
    let people = 40;
    const fake = page({
      [PREVIEW]: () => preview(people),
      [GIVE]: () => {
        people = 41;
        return problem(409, 'conflict', { reason: 'gift_changed' });
      },
    });
    const user = userEvent.setup();
    renderPanel('/users?gender=woman', fake);
    const dialog = await open(user);
    await within(dialog).findByText('40 people get the gift');
    await user.click(totalButton());
    await user.type(within(dialog).getByRole('textbox'), '120');
    await user.click(within(dialog).getByRole('button', { name: 'Start' }));
    expect(await screen.findByText('The group has grown meanwhile. Look at the new number and confirm again.')).toBeTruthy();
    expect(await within(dialog).findByText('41 people get the gift')).toBeTruthy();
    await waitFor(() => expect(totalButton().disabled).toBe(false));
    await user.click(totalButton());
    expect(within(dialog).getByRole<HTMLInputElement>('textbox', { name: 'Type 123 to confirm' }).value).toBe('');
  });

  it('takes a repeat after a lost answer as begun, and shows it on its way', async () => {
    const answers: unknown[] = [problem(503, 'service_unavailable'), problem(409, 'conflict', { reason: 'duplicate_request' })];
    const fake = page({ [GIVE]: () => answers.shift() });
    const user = userEvent.setup();
    const { router } = renderPanel('/users?gender=woman', fake);
    const dialog = await open(user);
    await within(dialog).findByText('40 people get the gift');
    await user.click(totalButton());
    await user.type(within(dialog).getByRole('textbox'), '120');
    const start = within(dialog).getByRole('button', { name: 'Start' });
    await user.click(start);
    expect(await screen.findByText('The service is busy. Try again in a moment.')).toBeTruthy();
    await user.click(start);
    expect(await screen.findByText('The gift is on its way')).toBeTruthy();
    await waitFor(() => expect(`${router.state.location.pathname}${router.state.location.search}`).toBe('/revenue/grants?tab=group'));
    const [a, b] = fake.of(GIVE).map((call) => call.body as Record<string, unknown>);
    expect(b!['requestId']).toBe(a!['requestId']);
  });

  it('words another one still on its way', async () => {
    const user = userEvent.setup();
    renderPanel('/users?gender=woman', page({ [GIVE]: () => problem(409, 'conflict', { reason: 'gift_running' }) }));
    const dialog = await open(user);
    await within(dialog).findByText('40 people get the gift');
    await user.click(totalButton());
    await user.type(within(dialog).getByRole('textbox'), '120');
    await user.click(within(dialog).getByRole('button', { name: 'Start' }));
    expect(await screen.findByText('A gift to a group is on its way right now. Wait until it is done, or stop it.')).toBeTruthy();
    // The total stands: nothing of it was wrong.
    expect(within(dialog).getByText('120 super likes')).toBeTruthy();
  });

  it('is the owner’s alone, and never for people complained of or stopped', async () => {
    const holder = { ...OWNER, permissions: [...OWNER.permissions, 'reports.read' as const, 'users.shadowban' as const] };
    for (const view of ['complaint=1', 'filter=banned', 'city=112931&filter=suspended']) {
      signInAs(holder);
      const { unmount } = renderPanel(`/users?${view}`, page());
      await screen.findByText('Ava');
      expect(screen.queryByRole('button', { name: /^A gift for (everybody|all of these)$/ }), view).toBeNull();
      unmount();
      resetPanel();
    }
    signInAs(adminWith(['users.read', 'users.gift', 'users.bulk', 'billing.read'], ['admin']));
    const fake = page();
    renderPanel('/users', fake);
    await screen.findByText('Ava');
    expect(screen.queryByRole('button', { name: 'A gift for everybody' })).toBeNull();
    expect(fake.of(PREVIEW)).toHaveLength(0);
  });
});
