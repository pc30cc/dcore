import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { messages } from '../src/i18n/messages';
import { grantShownEnd } from '../src/lib/grants';
import { resetToastsForTests } from '../src/lib/toast';
import { adminWith, fakeApi, owner, plan, planList, problem, renderPanel, resetPanel, signInAs, wholeText, type Handler } from './panel';
import { adjustmentOf, adminRole, financeAdmin, grantOf, groupGiftOf, OTHER, pageOf, PERSON, personRef } from './revenueFixtures';
import { person } from './userFixtures';

/**
 * `/revenue/grants`: what was given, in three lists: days of a plan (all, or
 * the ones not over yet), what went into wallets, and the gifts to groups;
 * ending days early, putting a balance right and stopping a group's gift.
 * The gift itself is `gifts.test.tsx`.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const WALLET = `GET /v1/admin/users/${PERSON}/wallet`;
const CORRECT = `POST /v1/admin/users/${PERSON}/wallet-adjust`;
const plans = () => planList([plan('free', { rank: 0 }), plan('plus', { rank: 1, names: { en: 'Plus', fa: 'پلاس' } }), plan('premium', { rank: 2, names: { en: 'Premium', fa: 'پریمیوم' } })]);

beforeEach(() => {
  resetPanel();
  resetToastsForTests();
  signInAs(financeAdmin);
});

function api(handlers: Record<string, Handler> = {}) {
  return fakeApi({
    'GET /v1/admin/grants': () =>
      pageOf([
        grantOf('3', { state: 'scheduled', plan: 'premium', user: personRef(OTHER, { name: 'Kaan Demir' }) }),
        grantOf('2'),
        grantOf('1', { state: 'revoked', revokedAt: '2026-11-24T10:00:00.000Z', revokedBy: { id: '5', displayName: 'Reza Tavakoli' }, revokeReason: 'Wrong account' }),
      ]),
    'GET /v1/admin/wallet-adjustments': () => pageOf([adjustmentOf('8'), adjustmentOf('7', { delta: -2, balanceAfter: 1, reason: 'correction', store: 'play', note: 'Double credit' })]),
    'GET /v1/admin/plans': plans,
    'POST /v1/admin/users/search': () => ({ items: [{ ...person(PERSON, { name: 'Daniel Weber', gender: 'man' }), matchedBy: 'name' }] }),
    [WALLET]: () => ({
      balances: [
        { item: 'superlike', store: null, balance: 4 },
        { item: 'boost', store: 'play', balance: 2 },
      ],
      ledger: { items: [], nextCursor: null },
    }),
    ...handlers,
  });
}

/** The rows of the list that is open. */
const rowsOf = async () => within(await screen.findByRole('tabpanel')).findAllByRole('listitem');
/** The one row about somebody, or about some words. */
const rowWith = async (text: string) => (await rowsOf()).find((row) => row.textContent.includes(text))!;

describe('plan days given', () => {
  it('says of each gift to whom, what, for which days, why, by whom and how it stands; "End now" only on running and coming ones', async () => {
    renderPanel('/revenue/grants', api());
    expect(await screen.findByRole('heading', { level: 1, name: 'Gifts' })).toBeTruthy();
    const rows = await rowsOf();
    expect(rows).toHaveLength(3);
    const coming = rows[0]!;
    expect(within(coming).getByRole('link', { name: 'Kaan Demir' }).getAttribute('href')).toBe(`/users/${OTHER}`);
    expect(await within(coming).findByText('30 days of Premium')).toBeTruthy();
    expect(within(coming).getByText('Nov 22, 2026 – Dec 22, 2026')).toBeTruthy();
    expect(within(coming).getByText('Beta tester thank-you')).toBeTruthy();
    expect(within(coming).getByText('Leila Moradi')).toBeTruthy();
    expect(within(coming).getByText('Upcoming')).toBeTruthy();
    // Who ended one early, and why, in plain sight (a tooltip reaches no finger and no keyboard).
    const ended = rows[2]!;
    expect(ended.textContent).toContain('Ended early: Reza Tavakoli · Wrong account');
    expect(within(ended).queryByRole('button')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'End now' })).toHaveLength(2);
  });

  it('leaves no lonely dash where nobody said why: the row goes from its days to who gave them', async () => {
    renderPanel('/revenue/grants', api({ 'GET /v1/admin/grants': () => pageOf([grantOf('2', { reason: '\u2014' }), grantOf('3', { reason: 'Down on Friday \u2014 sorry' })]) }));
    const [silent, said] = await rowsOf();
    expect(within(silent!).getByText('Leila Moradi')).toBeTruthy();
    expect(within(silent!).queryByText('\u2014')).toBeNull();
    // What somebody did write stays as they wrote it.
    expect(within(said!).getByText('Down on Friday \u2014 sorry')).toBeTruthy();
  });

  it('shows a grant ended before it began with its planned period, and one ended early with its real end', async () => {
    const before = grantOf('5', { state: 'revoked', startsAt: '2026-11-29T10:00:00.000Z', endsAt: '2026-12-29T10:00:00.000Z', revokedAt: '2026-11-28T10:00:00.000Z' });
    const during = grantOf('6', { state: 'revoked', startsAt: '2026-11-20T10:00:00.000Z', endsAt: '2026-12-20T10:00:00.000Z', revokedAt: '2026-11-25T10:00:00.000Z' });
    expect(grantShownEnd(before)).toBe(before.endsAt);
    expect(grantShownEnd(during)).toBe(during.revokedAt);
    expect(grantShownEnd(grantOf('7'))).toBe(grantOf('7').endsAt);
    renderPanel('/revenue/grants', api({ 'GET /v1/admin/grants': () => pageOf([before, during]) }));
    expect(await screen.findByText('Nov 29, 2026 – Dec 29, 2026')).toBeTruthy();
    expect(screen.getByText('Nov 20, 2026 – Nov 25, 2026')).toBeTruthy();
    expect(screen.queryByText('Nov 29, 2026 – Nov 28, 2026')).toBeNull();
  });

  it('keeps a period’s dates whole, so a narrow column breaks only between the two', async () => {
    renderPanel('/revenue/grants', api());
    const [row] = await rowsOf();
    const date = '[A-Z][a-z]{2}\\u00a0\\d{1,2},\\u00a0\\d{4}';
    expect([...row!.querySelectorAll('span')].some((el) => new RegExp(`^${date} – ${date}$`).test(el.textContent))).toBe(true);
  });

  it('keeps the filter’s words on one line: the segments grow with them from sm', async () => {
    renderPanel('/revenue/grants', api());
    const filter = await screen.findByRole('radiogroup', { name: 'Show' });
    expect(filter.className).toContain('sm:w-auto');
    expect(filter.className).not.toContain('sm:w-72 ');
  });

  it('keeps the filter and the list in the address', async () => {
    const fake = api();
    const user = userEvent.setup();
    const { router } = renderPanel('/revenue/grants', fake);
    await rowsOf();
    await user.click(screen.getByRole('radio', { name: 'Active and upcoming' }));
    await waitFor(() => expect(router.state.location.search).toBe('?state=active'));
    await waitFor(() => expect(fake.of('GET /v1/admin/grants').at(-1)!.query['state']).toBe('active'));
    await user.click(screen.getByRole('tab', { name: 'Super likes and boosts' }));
    await waitFor(() => expect(router.state.location.search).toBe('?tab=wallet'));
    expect(await screen.findByText('Double credit')).toBeTruthy();
    // The filter is of the plan days alone.
    expect(screen.queryByRole('radiogroup', { name: 'Show' })).toBeNull();
  });

  it('says when nothing was given yet, and when nothing is active', async () => {
    const none = { 'GET /v1/admin/grants': () => pageOf([]) };
    const { unmount } = renderPanel('/revenue/grants?state=active', api(none));
    expect((await screen.findByText('No active or upcoming plan days')).closest('[data-slot="empty-state"]')).not.toBeNull();
    unmount();
    resetPanel();
    signInAs(financeAdmin);
    renderPanel('/revenue/grants', api(none));
    expect(await screen.findByText('No plan days given yet')).toBeTruthy();
  });

  it('ends a grant with a reason, and reads the list again', async () => {
    const fake = api({ 'DELETE /v1/admin/grants/2': () => ({ grant: grantOf('2', { state: 'revoked' }), sideEffects: 'done' }) });
    const user = userEvent.setup();
    renderPanel('/revenue/grants', fake);
    await user.click(within(await rowWith('Daniel Weber')).getByRole('button', { name: 'End now' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'End this gift now?' });
    // Whose days, and which.
    expect(within(dialog).getByText('Daniel Weber')).toBeTruthy();
    expect(within(dialog).getByText('30 days of Plus · Nov 22, 2026 – Dec 22, 2026')).toBeTruthy();
    expect(within(dialog).getByText('The days given end now. A plan bought in a store stays.')).toBeTruthy();
    const confirm = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'End now' });
    expect(confirm.disabled).toBe(true);
    await user.type(within(dialog).getByRole('textbox', { name: 'Why?' }), 'Given by mistake');
    await user.click(confirm);
    expect(await screen.findByText('The days given have ended')).toBeTruthy();
    expect(fake.of('DELETE /v1/admin/grants/2')[0]!.body).toEqual({ reason: 'Given by mistake' });
    await waitFor(() => expect(fake.of('GET /v1/admin/grants').length).toBeGreaterThan(1));
  });

  it('says that days still to come are cancelled before they start (the current plan does not end)', async () => {
    const user = userEvent.setup();
    renderPanel('/revenue/grants', api());
    await user.click(within(await rowWith('Kaan Demir')).getByRole('button', { name: 'End now' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Kaan Demir')).toBeTruthy();
    expect(within(dialog).getByText('These days are cancelled before they start.')).toBeTruthy();
    expect(within(dialog).queryByText(/end now\./i)).toBeNull();
  });

  it('words a grant that had ended meanwhile, and closes', async () => {
    const user = userEvent.setup();
    renderPanel('/revenue/grants', api({ 'DELETE /v1/admin/grants/3': () => problem(409, 'conflict', { reason: 'grant_ended' }) }));
    await user.click(within(await rowWith('Kaan Demir')).getByRole('button', { name: 'End now' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.type(within(dialog).getByRole('textbox'), 'x');
    await user.click(within(dialog).getByRole('button', { name: 'End now' }));
    expect(await screen.findByText('These plan days have already ended.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('keeps every fact of a gift in its row at every width: nothing of it hides, nothing is written twice', async () => {
    renderPanel('/revenue/grants', api());
    for (const row of await rowsOf()) {
      expect(within(row).getAllByText('Beta tester thank-you')).toHaveLength(1);
      expect([...row.querySelectorAll('*')].filter((el) => /(^|\s)((sm|md|lg|xl|max-\w+):)?hidden(\s|$)/.test(el.getAttribute('class') ?? ''))).toEqual([]);
    }
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('gives a role that only reads billing no gift, no correction and no "End now"', async () => {
    signInAs(adminWith(['billing.read'], ['analyst']));
    const user = userEvent.setup();
    renderPanel('/revenue/grants', api());
    await rowsOf();
    expect(screen.queryByRole('button', { name: 'Give a gift' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'A gift for a group' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'End now' })).toBeNull();
    await user.click(screen.getByRole('tab', { name: 'Super likes and boosts' }));
    await rowWith('Double credit');
    expect(screen.queryByRole('button', { name: 'Correct a balance' })).toBeNull();
  });

  it('reads in Persian', async () => {
    renderPanel('/revenue/grants', api(), { locale: 'fa' });
    expect(await screen.findByRole('heading', { level: 1, name: 'هدیه‌ها' })).toBeTruthy();
    const rows = await rowsOf();
    expect(within(rows[2]!).getByText('زودتر تمام شد')).toBeTruthy();
    expect(await within(rows[0]!).findByText('۳۰ روز پریمیوم')).toBeTruthy();
    for (const name of ['اشتراک', 'سوپرلایک و بوست', 'گروهی']) expect(screen.getByRole('tab', { name })).toBeTruthy();
    expect(document.body.textContent).not.toContain('·');
  });
});

describe('what went into wallets', () => {
  it('says of each what came or went, what was left, why and when, with a correction marked as one', async () => {
    renderPanel('/revenue/grants?tab=wallet', api());
    const gift = await rowWith('Thanks for the bug report');
    expect(within(gift).getByText('5 super likes')).toBeTruthy();
    expect(within(gift).getByText('Balance after it: 5')).toBeTruthy();
    expect(gift.textContent).toContain('Leila Moradi · Nov 25, 2026');
    // A gift is what one expects here: only a correction has a mark.
    expect(within(gift).queryByText('Correction')).toBeNull();
    const correction = await rowWith('Double credit');
    expect(within(correction).getByText('Super likes: took away 2')).toBeTruthy();
    expect(within(correction).getByText('Balance after it: 1 · Google Play')).toBeTruthy();
    expect(within(correction).getByText('Correction').getAttribute('data-slot')).toBe('badge');
  });

  /** «Correct a balance», and Daniel found by his name. */
  async function correct(user: UserEvent) {
    await user.click(await screen.findByRole('button', { name: 'Correct a balance' }));
    const finder = await screen.findByRole('dialog', { name: 'Whose balance?' });
    await user.type(within(finder).getByRole('textbox', { name: 'Whose balance?' }), 'Dani');
    await user.click(await within(finder).findByRole('button', { name: /Daniel Weber/ }));
    return screen.findByRole('dialog', { name: 'Correct what Daniel Weber has' });
  }

  it('puts a balance right by how many there should be, and sends the difference', async () => {
    const fake = api({ [CORRECT]: () => [201, { entry: adjustmentOf('9', { balanceAfter: 1 }), sideEffects: 'done' }] });
    const user = userEvent.setup();
    renderPanel('/revenue/grants?tab=wallet', fake);
    const dialog = await correct(user);
    // What they have now, at each thing; the balance of a store by its name.
    expect(await within(dialog).findByText('Has 4 now.')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: /Boosts/ }));
    await user.click(within(dialog).getByRole('radio', { name: 'Google Play' }));
    expect(await within(dialog).findByText('Has 2 now.')).toBeTruthy();
    const save = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Correct it' });
    expect(save.disabled).toBe(true);
    await user.click(within(dialog).getByRole('button', { name: 'Less' }));
    expect(within(dialog).getByText('Has 2 now, will have 1.')).toBeTruthy();
    // A correction is explained before anything is sent.
    await user.click(save);
    expect(within(dialog).getByText('Required.')).toBeTruthy();
    expect(fake.of(CORRECT)).toHaveLength(0);
    await user.type(within(dialog).getByRole('textbox', { name: 'Why?' }), 'Fix');
    await user.click(save);
    expect(await screen.findByText(wholeText('Corrected: has 1 now'))).toBeTruthy();
    const body = fake.of(CORRECT)[0]!.body as Record<string, unknown>;
    expect(body).toMatchObject({ kind: 'correction', item: 'boost', balance: 'play', delta: -1, note: 'Fix' });
    expect(body['requestId']).toMatch(UUID);
  });

  it('never asks for less than nothing', async () => {
    const user = userEvent.setup();
    renderPanel('/revenue/grants?tab=wallet', api());
    const dialog = await correct(user);
    const should = await within(dialog).findByRole<HTMLInputElement>('spinbutton', { name: 'How many should there be?' });
    fireEvent.change(should, { target: { value: '-50' } });
    // Fifty is meant by the digits; a minus means nothing here.
    expect(within(dialog).getByText('Has 4 now, will have 50.')).toBeTruthy();
    fireEvent.change(should, { target: { value: '0' } });
    expect(within(dialog).getByText('Has 4 now, will have 0.')).toBeTruthy();
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Less' }).disabled).toBe(true);
  });

  it('reads the balance again when they spent some meanwhile, and says so at the number', async () => {
    let has = 2;
    const fake = api({
      [WALLET]: () => ({ balances: [{ item: 'superlike', store: null, balance: has }], ledger: { items: [], nextCursor: null } }),
      [CORRECT]: () => {
        has = 0;
        return problem(422, 'field_invalid', { errors: [{ pointer: '/delta', code: 'insufficient_balance', message: 'short' }] });
      },
    });
    const user = userEvent.setup();
    renderPanel('/revenue/grants?tab=wallet', fake);
    const dialog = await correct(user);
    await within(dialog).findByText('Has 2 now.');
    await user.click(within(dialog).getByRole('button', { name: 'Less' }));
    await user.type(within(dialog).getByRole('textbox', { name: 'Why?' }), 'Fix');
    await user.click(within(dialog).getByRole('button', { name: 'Correct it' }));
    expect(await within(dialog).findByText('Not enough in this balance.')).toBeTruthy();
    await waitFor(() => expect(within(dialog).getByRole<HTMLInputElement>('spinbutton', { name: 'How many should there be?' }).value).toBe('0'));
    expect(fake.of(CORRECT)).toHaveLength(1);
  });

  it('says when the balance changed but the app could not be told, and takes a repeat as done', async () => {
    let answer: unknown = [201, { entry: adjustmentOf('9'), sideEffects: 'failed' }];
    const fake = api({ [CORRECT]: () => answer });
    const user = userEvent.setup();
    renderPanel('/revenue/grants?tab=wallet', fake);
    for (const [next, words] of [
      [problem(409, 'conflict', { reason: 'duplicate_request' }), 'Saved. Some updates in the app will be late.'],
      [null, 'This was already done.'],
    ] as const) {
      const dialog = await correct(user);
      await within(dialog).findByText('Has 4 now.');
      await user.click(within(dialog).getByRole('button', { name: 'More' }));
      await user.type(within(dialog).getByRole('textbox', { name: 'Why?' }), 'x');
      await user.click(within(dialog).getByRole('button', { name: 'Correct it' }));
      expect(await screen.findByText(words)).toBeTruthy();
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      answer = next;
    }
    expect(screen.queryByText(/^Corrected:/)).toBeNull();
  });

  it('keeps the number across a switch of the panel’s language, in the new digits', async () => {
    const user = userEvent.setup();
    renderPanel('/revenue/grants?tab=wallet', api());
    const dialog = await correct(user);
    const should = await within(dialog).findByRole('spinbutton', { name: 'How many should there be?' });
    fireEvent.change(should, { target: { value: '12' } });
    fireEvent.blur(should);
    fireEvent.change(screen.getByLabelText(messages.en['language.label']), { target: { value: 'fa' } });
    await waitFor(() => expect(within(screen.getByRole('dialog')).getByRole<HTMLInputElement>('spinbutton', { name: messages.fa['walletAdjust.should'] }).value).toBe('۱۲'));
  });

  it('offers the admin role a gift, and neither a correction nor "End now"', async () => {
    signInAs(adminRole);
    const user = userEvent.setup();
    renderPanel('/revenue/grants?tab=wallet', api());
    await rowWith('Double credit');
    expect(screen.queryByRole('button', { name: 'Correct a balance' })).toBeNull();
    await user.click(screen.getByRole('tab', { name: 'Plan days' }));
    await rowWith('Kaan Demir');
    expect(screen.queryByRole('button', { name: 'End now' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Give a gift' })).toBeTruthy();
    // Nor a gift to a group, which is the owner's alone.
    expect(screen.queryByRole('button', { name: 'A gift for a group' })).toBeNull();
  });
});

describe('the gifts to groups', () => {
  const GROUPS = 'GET /v1/admin/gifts';
  beforeEach(() => signInAs({ ...owner, permissions: ['users.read', 'billing.read', 'billing.grant', 'users.gift'] }));

  it('says to whom, what each got, how many it reached and how it stands', async () => {
    renderPanel('/revenue/grants?tab=group', api({ [GROUPS]: () => pageOf([groupGiftOf('2'), groupGiftOf('1', { filter: {}, city: null, what: 'plan_days', plan: 'plus', amount: 7, given: 120, leftOut: 0, note: null })]) }));
    const [women, everybody] = await rowsOf();
    expect(within(women!).getByText('3 super likes each')).toBeTruthy();
    expect(within(women!).getByText('Tehran · Women')).toBeTruthy();
    expect(within(women!).getByText('118 of 120 people')).toBeTruthy();
    expect(within(women!).getByText('2 people were left out: their account was no longer active by then.')).toBeTruthy();
    expect(within(women!).getByText('Happy new year')).toBeTruthy();
    expect(within(women!).getByText('Leila Moradi · Nov 25, 2026')).toBeTruthy();
    expect(within(women!).getByText('Done')).toBeTruthy();
    expect(await within(everybody!).findByText('7 days of Plus each')).toBeTruthy();
    expect(within(everybody!).getByText('Everybody who is active')).toBeTruthy();
    expect(within(everybody!).getByText('Reached 120 people')).toBeTruthy();
    // What is over cannot be stopped.
    expect(screen.queryByRole('button', { name: 'Stop it' })).toBeNull();
  });

  it('shows how far one on its way is, by itself, and stops the rest of it after a question', async () => {
    let now = groupGiftOf('4', { state: 'running', endedAt: null, given: 40, leftOut: 0 });
    const fake = api({
      [GROUPS]: () => pageOf([now]),
      'POST /v1/admin/gifts/4/stop': () => {
        now = { ...now, state: 'stopped' };
        return { gift: now };
      },
    });
    const user = userEvent.setup();
    renderPanel('/revenue/grants?tab=group', fake);
    const bar = await screen.findByRole('progressbar', { name: '40 of 120 people' });
    expect([bar.getAttribute('aria-valuenow'), bar.getAttribute('aria-valuemax')]).toEqual(['40', '120']);
    now = { ...now, given: 80 };
    expect(await screen.findByRole('progressbar', { name: '80 of 120 people' }, { timeout: 5_000 })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Stop it' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Stop the rest of this gift?' });
    expect(within(dialog).getByText('80 people have got it and keep it. The others get nothing.')).toBeTruthy();
    expect(fake.of('POST /v1/admin/gifts/4/stop')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Stop it' }));
    expect(await screen.findByText(wholeText('Stopped. 80 people have it.'))).toBeTruthy();
    expect(await screen.findByText('Stopped')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('progressbar')).toBeNull());
  }, 15_000);

  it('words one that was over before it could be stopped, and lets nobody but the owner stop one', async () => {
    const running = { [GROUPS]: () => pageOf([groupGiftOf('4', { state: 'running', endedAt: null, given: 0, leftOut: 0 })]) };
    const user = userEvent.setup();
    const { unmount } = renderPanel('/revenue/grants?tab=group', api({ ...running, 'POST /v1/admin/gifts/4/stop': () => problem(409, 'conflict', { reason: 'gift_ended' }) }));
    await user.click(await screen.findByRole('button', { name: 'Stop it' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Nobody has got it yet, and nobody will.')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Stop it' }));
    expect(await screen.findByText('This gift is already over.')).toBeTruthy();
    unmount();
    resetPanel();
    signInAs(financeAdmin);
    renderPanel('/revenue/grants?tab=group', api(running));
    expect(await screen.findByRole('progressbar')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stop it' })).toBeNull();
  });

  it('says when there was none yet', async () => {
    renderPanel('/revenue/grants?tab=group', api({ [GROUPS]: () => pageOf([]) }));
    expect(await screen.findByText('No gift to a group yet')).toBeTruthy();
  });
});
