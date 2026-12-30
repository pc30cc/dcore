import { screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import type { AdminBulkItem, AdminUserSummary } from '@app/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { bulkBody, bulkLanguages, bulkProblems, failedOnly, heldBulkKinds, noneChosen, outcomeCounts, pageChoice, toggleChosen, togglePage, typedCount, type BulkForm } from '../src/lib/bulk';
import { adminWith, fakeApi, renderPanel, resetPanel, signInAs, type Call } from './panel';
import { ADMIN, MODERATOR, READ, moderatorAdmin, reasons, summary } from './userFixtures';

/** Several people at once in the list: the rules, the boxes, the capsule, the two steps and the answer. */

const BULK_ADMIN = adminWith([...ADMIN, 'users.bulk'], ['admin']);
const FA_SPAM = 'از حساب شما پیام\u200cهای ناخواسته یا تبلیغاتی فرستاده شده است.';
const EN_SPAM = 'Your account sent spam or unwanted promotion.';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A public id per index: 13 letters. */
const pid = (i: number) => `qqqqqqqqqqq${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}`;
const many = (count: number, from = 0) => Array.from({ length: count }, (_, i) => summary(pid(from + i), { name: `Person ${from + i + 1}` }));

beforeEach(() => {
  resetPanel();
  signInAs(BULK_ADMIN);
});

describe('bulk rules', () => {
  const form: BulkForm = { reason: 'spam', messages: { fa: ' پیام ', en: ' Stop. ' }, until: '7d', date: '', note: '' };
  const now = Date.parse('2026-12-12T10:00:00.000Z');
  const people = [summary(pid(0)), summary(pid(1))];

  it('holds a kind only with users.bulk and the kind’s own permission', () => {
    expect(heldBulkKinds(moderatorAdmin)).toEqual([]);
    expect(heldBulkKinds(adminWith([...READ, 'users.bulk']))).toEqual([]);
    expect(heldBulkKinds(adminWith([...READ, 'users.bulk', 'users.warn']))).toEqual(['warn']);
    expect(heldBulkKinds(BULK_ADMIN)).toEqual(['warn', 'suspend', 'ban', 'shadowban', 'revoke-sessions']);
  });

  it('chooses in order up to 50, and a page at once', () => {
    let chosen = noneChosen;
    for (const person of many(51)) chosen = toggleChosen(chosen, person, true);
    expect(chosen.size).toBe(50);
    expect([...chosen.keys()].at(0)).toBe(pid(0));
    expect(chosen.has(pid(50))).toBe(false);
    expect(toggleChosen(chosen, summary(pid(3)), false).size).toBe(49);
    const page = many(3, 100);
    expect(pageChoice(noneChosen, page)).toEqual({ checked: false, indeterminate: false, disabled: false });
    const one = toggleChosen(noneChosen, page[1]!, true);
    expect(pageChoice(one, page)).toEqual({ checked: false, indeterminate: true, disabled: false });
    const all = togglePage(one, page);
    expect([...all.keys()]).toEqual([page[1]!.id, page[0]!.id, page[2]!.id]);
    expect(pageChoice(all, page).checked).toBe(true);
    expect(togglePage(all, page).size).toBe(0);
    // A full choice: another page's box is off; a page with some chosen takes them out.
    expect(pageChoice(chosen, page).disabled).toBe(true);
    expect(togglePage(chosen, many(2, 0)).size).toBe(48);
  });

  it('counts the languages the people read, as the server decides each one', () => {
    const readers = [summary(pid(0), { locale: 'fa' }), summary(pid(1), { locale: 'en-US' }), summary(pid(2), { locale: 'de' }), summary(pid(3), { locale: 'tr' }), summary(pid(4), { locale: 'fa-IR' })];
    expect(bulkLanguages(readers)).toEqual([
      { language: 'en', count: 2 },
      { language: 'fa', count: 2 },
      { language: 'tr', count: 1 },
    ]);
  });

  it('asks for the reason, a message in each language and the end, by kind', () => {
    expect(bulkProblems('warn', { ...form, reason: '', messages: { en: 'x', fa: ' ' } }, ['en', 'fa'], now)).toEqual({ reason: 'form.required', 'message.fa': 'form.required' });
    expect(bulkProblems('suspend', { ...form, until: '' }, ['en', 'fa'], now)).toEqual({ until: 'action.error.until' });
    expect(bulkProblems('shadowban', { ...form, messages: {} }, ['en'], now)).toEqual({});
    expect(bulkProblems('revoke-sessions', { ...form, reason: '' }, ['en'], now)).toEqual({});
  });

  it('builds the exact body of each kind', () => {
    const input = { requestId: 'r-1', people, languages: ['en', 'fa'] as const, confirm: 2, now };
    expect(bulkBody('warn', form, input)).toEqual({ requestId: 'r-1', users: [pid(0), pid(1)], confirm: 2, reason: 'spam', reasonTexts: { en: 'Stop.', fa: 'پیام' } });
    expect(bulkBody('suspend', { ...form, note: ' wave ' }, input)).toEqual({
      requestId: 'r-1',
      users: [pid(0), pid(1)],
      confirm: 2,
      reason: 'spam',
      reasonTexts: { en: 'Stop.', fa: 'پیام' },
      endsAt: '2026-12-19T10:00:00.000Z',
      note: 'wave',
    });
    expect(bulkBody('ban', { ...form, until: 'permanent' }, input)).toEqual({ requestId: 'r-1', users: [pid(0), pid(1)], confirm: 2, reason: 'spam', reasonTexts: { en: 'Stop.', fa: 'پیام' } });
    expect(bulkBody('shadowban', form, input)).toEqual({ requestId: 'r-1', users: [pid(0), pid(1)], confirm: 2, reason: 'spam', endsAt: '2026-12-19T10:00:00.000Z' });
    expect(bulkBody('revoke-sessions', { ...form, note: 'phones' }, input)).toEqual({ requestId: 'r-1', users: [pid(0), pid(1)], confirm: 2, note: 'phones' });
  });

  it('reads the typed count in Latin, Persian and Arabic digits, and nothing else', () => {
    expect(typedCount(' 12 ')).toBe(12);
    expect(typedCount('۱۲')).toBe(12);
    expect(typedCount('٣')).toBe(3);
    expect(typedCount('12a')).toBeNull();
    expect(typedCount('')).toBeNull();
    expect(typedCount('-2')).toBeNull();
  });

  it('keeps the failed people chosen and counts each outcome', () => {
    const chosen = togglePage(noneChosen, many(3));
    const results: AdminBulkItem[] = [
      { user: { id: pid(0), status: 'banned', name: 'A' }, outcome: 'done', actionId: '1', sideEffects: 'done' },
      { user: { id: pid(1), status: 'active', name: 'B' }, outcome: 'failed' },
      { user: { id: pid(2) }, outcome: 'missing' },
    ];
    expect([...failedOnly(chosen, results).keys()]).toEqual([pid(1)]);
    expect(outcomeCounts(results)).toEqual({ done: 1, already: 0, missing: 1, failed: 1 });
  });
});

describe('the users page: bulk actions', () => {
  function list(items: AdminUserSummary[], extra: Record<string, (call: Call) => unknown> = {}) {
    return fakeApi({
      'GET /v1/admin/users': (call) => (call.query['cursor'] === 'c2' ? { items: many(2, 200), nextCursor: null } : { items, nextCursor: 'c2' }),
      'GET /v1/admin/moderation/reasons': () => reasons,
      ...extra,
    });
  }

  /** «Choose several», which puts a box before each person, and the box of the whole page. */
  async function choosePage(user: UserEvent) {
    await user.click(await screen.findByRole('button', { name: 'Choose several' }));
    await user.click(screen.getByRole('checkbox', { name: 'Everybody on this page' }));
  }
  /** What stands behind the capsule's dots. */
  async function act(user: UserEvent, name: string, words = { bar: 'Chosen people', more: 'More' }) {
    await user.click(within(screen.getByRole('toolbar', { name: words.bar })).getByRole('button', { name: words.more }));
    await user.click(await screen.findByRole('menuitem', { name }));
    return screen.findByRole('dialog');
  }

  it('shows no boxes to a role without users.bulk, nor to one with users.bulk and no action', async () => {
    signInAs(adminWith(MODERATOR, ['moderator']));
    const { unmount } = renderPanel('/users', list(many(2)));
    await screen.findByText('Person 1');
    expect(screen.queryByRole('button', { name: 'Choose several' })).toBeNull();
    expect(screen.queryAllByRole('checkbox')).toEqual([]);
    unmount();
    resetPanel();
    signInAs(adminWith([...READ, 'users.bulk'], ['support']));
    renderPanel('/users', list(many(2)));
    await screen.findByText('Person 1');
    expect(screen.queryByRole('button', { name: 'Choose several' })).toBeNull();
    expect(screen.queryAllByRole('checkbox')).toEqual([]);
  });

  it('chooses people, keeps them across Load more, and drops them with another filter or a search', async () => {
    const api = list(many(3), { 'POST /v1/admin/users/search': () => ({ items: many(1) }) });
    const user = userEvent.setup();
    const { router } = renderPanel('/users', api);
    // A row is a way to somebody's page until several are wanted: then it has a box.
    await screen.findByText('Person 1');
    expect(screen.queryAllByRole('checkbox')).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Choose several' }));
    await user.click(screen.getByRole('checkbox', { name: 'Choose Person 1' }));
    // A press chooses; it does not open the person.
    expect(router.state.location.pathname).toBe('/users');
    const bar = screen.getByRole('toolbar', { name: 'Chosen people' });
    expect(within(bar).getByText('1 person')).toBeTruthy();
    expect(within(bar).getByText('At least 2 people')).toBeTruthy();
    expect(within(bar).getByRole<HTMLButtonElement>('button', { name: 'More' }).disabled).toBe(true);
    await user.click(screen.getByRole('checkbox', { name: 'Choose Person 3' }));
    expect(within(bar).getByText('2 people')).toBeTruthy();
    // What is rare or hard is behind one button, the two that shut somebody out last.
    await user.click(within(bar).getByRole('button', { name: 'More' }));
    expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual(['Warn', 'Sign out everywhere', 'Shadowban', 'Suspend', 'Ban']);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    await user.click(await screen.findByRole('checkbox', { name: 'Choose Person 201' }));
    expect(within(bar).getByText('3 people')).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Choose Person 1' }).checked).toBe(true);
    // The page's box: some chosen reads as half; a click takes in the rest.
    const page = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Everybody on this page' });
    expect(page.indeterminate).toBe(true);
    await user.click(page);
    expect(within(screen.getByRole('toolbar')).getByText('5 people')).toBeTruthy();
    // Another chip, a search, the end of a search and «Done» each begin with nobody chosen.
    const gone = () => waitFor(() => expect(screen.queryByRole('toolbar')).toBeNull());
    await user.click(within(screen.getByRole('group', { name: 'Make the list smaller' })).getByRole('button', { name: 'Women' }));
    await gone();
    await user.click(await screen.findByRole('checkbox', { name: 'Choose Person 2' }));
    expect(screen.getByRole('toolbar')).toBeTruthy();
    await user.type(within(screen.getByRole('search')).getByRole('textbox', { name: 'Search' }), 'Person');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await gone();
    await user.click(await screen.findByRole('checkbox', { name: 'Choose Person 1' }));
    await user.click(screen.getByRole('button', { name: 'Clear search' }));
    await gone();
    await user.click(await screen.findByRole('checkbox', { name: 'Choose Person 2' }));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await gone();
    expect(screen.queryAllByRole('checkbox')).toEqual([]);
  });

  it('stays under a press while the search has the focus: on a phone the capsule would move up as soon as the field lost it', async () => {
    const user = userEvent.setup();
    renderPanel('/users', list(many(2)));
    await choosePage(user);
    const field = within(screen.getByRole('search')).getByRole('textbox', { name: 'Search' });
    await user.click(field);
    const clear = within(screen.getByRole('toolbar', { name: 'Chosen people' })).getByRole('button', { name: 'Choose nobody' });
    await user.pointer({ keys: '[MouseLeft>]', target: clear });
    expect(document.activeElement).toBe(field);
    await user.pointer({ keys: '[/MouseLeft]', target: clear });
    await waitFor(() => expect(screen.queryByRole('toolbar')).toBeNull());
  });

  it('gives nobody the look of a chosen person but the chosen: not the row pressed last, taken back again', async () => {
    const user = userEvent.setup();
    renderPanel('/users', list(many(2)));
    await user.click(await screen.findByRole('button', { name: 'Choose several' }));
    const box = screen.getByRole('checkbox', { name: 'Choose Person 1' });
    // What of a row (its item or its label) is tinted now: a class, or one that counts while the row is the one reached last.
    const tinted = () => [box.closest('li')!, box.closest('label')!].some((it) => it.classList.contains('bg-primary-soft') || (it.hasAttribute('data-active') && it.classList.contains('data-active:bg-primary-soft')));
    expect(tinted()).toBe(false);
    await user.click(box);
    expect(tinted()).toBe(true);
    await user.click(box);
    expect(document.activeElement).toBe(box);
    expect(tinted()).toBe(false);
  });

  it('stops at 50: the other boxes are off, with a line saying so', async () => {
    const user = userEvent.setup();
    renderPanel('/users', list(many(52)));
    await choosePage(user);
    const bar = screen.getByRole('toolbar', { name: 'Chosen people' });
    expect(within(bar).getByText('50 people')).toBeTruthy();
    expect(within(bar).getByText('At most 50 people at a time')).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Choose Person 50' }).checked).toBe(true);
    const over = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Choose Person 51' });
    expect(over.checked).toBe(false);
    expect(over.disabled).toBe(true);
    // One taken out: a box is free again.
    await user.click(screen.getByRole('checkbox', { name: 'Choose Person 50' }));
    expect(over.disabled).toBe(false);
    expect(within(bar).queryByText('At most 50 people at a time')).toBeNull();
  });

  it('warns in two steps: a message per language with its readers, the review confirmed in Persian digits, then the outcomes', async () => {
    const people = [summary(pid(0), { name: 'Sara Ahmadi', locale: 'fa' }), summary(pid(1), { name: 'Leo Brandt', locale: 'en' }), summary(pid(2), { name: 'Reza Karimi', locale: 'fa-IR', shadowbanned: true })];
    const api = list(people, {
      'POST /v1/admin/users/bulk/warn': () => ({
        bulkId: '9001',
        results: [
          { user: { id: pid(0), status: 'active', name: 'Sara Ahmadi' }, outcome: 'done', actionId: '71', sideEffects: 'done' },
          { user: { id: pid(1), status: 'active', name: 'Leo Brandt' }, outcome: 'failed' },
          { user: { id: pid(2) }, outcome: 'missing' },
        ],
        summaryRecorded: true,
      }),
    });
    const user = userEvent.setup();
    renderPanel('/users', api);
    await choosePage(user);
    const dialog = await act(user, 'Warn');
    expect(within(dialog).getByRole('heading', { name: 'Warn 3 people' })).toBeTruthy();
    // One message per language the people read, with how many read it; filled from the reason.
    const english = within(dialog).getByLabelText<HTMLTextAreaElement>(/Message to 1 person/);
    const persian = within(dialog).getByLabelText<HTMLTextAreaElement>(/Message to 2 people/);
    expect(within(dialog).getByText('English')).toBeTruthy();
    expect(within(dialog).getByText('Persian')).toBeTruthy();
    expect(persian.dir).toBe('rtl');
    await user.click(within(dialog).getByRole('button', { name: 'Review' }));
    expect(within(dialog).getAllByText('Required.').length).toBeGreaterThan(0);
    await user.selectOptions(within(dialog).getByLabelText('Reason'), 'spam');
    await waitFor(() => expect(persian.value).toBe(FA_SPAM));
    expect(english.value).toBe(EN_SPAM);
    await user.clear(english);
    await user.type(english, 'No links, please.');
    await user.type(within(dialog).getByLabelText(/Internal note/), 'link wave');
    await user.click(within(dialog).getByRole('button', { name: 'Review' }));

    // The review: the people with their state, what happens, the count to type.
    const review = within(dialog).getByRole('list');
    expect(within(review).getByText('Sara Ahmadi')).toBeTruthy();
    expect(within(review).getByText('Reza Karimi')).toBeTruthy();
    expect(within(review).getAllByText('Active')).toHaveLength(3);
    expect(within(review).getByText('Hidden')).toBeTruthy();
    expect(within(dialog).getByText('Each person gets a warning (Spam) and reads the message in their language. They can appeal it.')).toBeTruthy();
    const confirm = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Confirm' });
    expect(confirm.disabled).toBe(true);
    const typed = within(dialog).getByLabelText('Type 3 to confirm');
    await user.type(typed, '4');
    expect(confirm.disabled).toBe(true);
    await user.clear(typed);
    await user.type(typed, '۳');
    expect(confirm.disabled).toBe(false);
    expect(confirm.className).not.toContain('bg-destructive');
    expect(api.of('POST /v1/admin/users/bulk/warn')).toHaveLength(0);
    const reads = api.of('GET /v1/admin/users').length;
    await user.click(confirm);

    await waitFor(() => expect(api.of('POST /v1/admin/users/bulk/warn')).toHaveLength(1));
    const { requestId, ...body } = api.of('POST /v1/admin/users/bulk/warn')[0]!.body as { requestId: string };
    expect(requestId).toMatch(UUID);
    expect(body).toEqual({
      users: [pid(0), pid(1), pid(2)],
      confirm: 3,
      reason: 'spam',
      reasonTexts: { en: 'No links, please.', fa: FA_SPAM },
      note: 'link wave',
    });
    // The answer: each outcome counted, the people it was not done for, the failed one kept.
    const counts = await within(dialog).findByText('Not done');
    expect(counts).toBeTruthy();
    const outcome = (word: string) => within(dialog).getAllByText(word)[0]!.closest('div')!.querySelector('dd')!.textContent;
    expect([outcome('Done'), outcome('Already so'), outcome('Not found'), outcome('Failed')]).toEqual(['1', '0', '1', '1']);
    expect(within(dialog).getByText('Leo Brandt')).toBeTruthy();
    expect(within(dialog).queryByText('Sara Ahmadi')).toBeNull();
    expect(within(dialog).getByText('The people it failed for stay chosen, so you can try again.')).toBeTruthy();
    await waitFor(() => expect(api.of('GET /v1/admin/users').length).toBeGreaterThan(reads));
    await user.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(screen.getByRole('toolbar')).getByText('1 person')).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Choose Leo Brandt' }).checked).toBe(true);
  });

  it('asks for a red confirm for a suspension, with its end in the review, and a new request id for each dialog', async () => {
    const api = list(many(2), {
      'POST /v1/admin/users/bulk/suspend': () => ({
        bulkId: '9002',
        results: [
          { user: { id: pid(0), status: 'suspended', name: 'Person 1' }, outcome: 'done', actionId: '81', sideEffects: 'done' },
          { user: { id: pid(1), status: 'banned', name: 'Person 2' }, outcome: 'already' },
        ],
        summaryRecorded: false,
      }),
    });
    const user = userEvent.setup();
    renderPanel('/users', api);
    await choosePage(user);
    const dialog = await act(user, 'Suspend');
    await user.selectOptions(within(dialog).getByLabelText('Reason'), 'harassment');
    await user.click(within(dialog).getByRole('button', { name: 'Review' }));
    expect(within(dialog).getByText('Choose when it ends.')).toBeTruthy();
    await user.selectOptions(within(dialog).getByLabelText('Until'), '3d');
    await user.click(within(dialog).getByRole('button', { name: 'Review' }));
    expect(within(dialog).getByText(/^Each person is suspended \(Harassment\) until .+, signed out, and reads the message in their language\./)).toBeTruthy();
    await user.type(within(dialog).getByLabelText('Type 2 to confirm'), '2');
    const confirm = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Confirm' });
    expect(confirm.className).toContain('bg-destructive');
    // Back keeps what was filled, and the count is typed again.
    await user.click(within(dialog).getByRole('button', { name: 'Back' }));
    expect(within(dialog).getByLabelText<HTMLSelectElement>('Until').value).toBe('3d');
    await user.click(within(dialog).getByRole('button', { name: 'Review' }));
    expect(within(dialog).getByLabelText<HTMLInputElement>('Type 2 to confirm').value).toBe('');
    await user.type(within(dialog).getByLabelText('Type 2 to confirm'), '2');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(api.of('POST /v1/admin/users/bulk/suspend')).toHaveLength(1));
    const first = api.of('POST /v1/admin/users/bulk/suspend')[0]!.body as { requestId: string; endsAt: string; reasonTexts: Record<string, string> };
    expect(Math.abs(Date.parse(first.endsAt) - (Date.now() + 3 * 86_400_000))).toBeLessThan(60_000);
    expect(first.reasonTexts).toEqual({ en: 'You harassed or bullied other members.' });
    expect(await within(dialog).findByText('Each person’s entry is in the audit log; the entry for the whole request was not written.')).toBeTruthy();
    await user.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]!);
    // Nobody failed: nobody stays chosen.
    await waitFor(() => expect(screen.queryByRole('toolbar')).toBeNull());
    await choosePage(user);
    const again = await act(user, 'Suspend');
    await user.selectOptions(within(again).getByLabelText('Reason'), 'harassment');
    await user.selectOptions(within(again).getByLabelText('Until'), '1d');
    await user.click(within(again).getByRole('button', { name: 'Review' }));
    await user.type(within(again).getByLabelText('Type 2 to confirm'), '2');
    await user.click(within(again).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(api.of('POST /v1/admin/users/bulk/suspend')).toHaveLength(2));
    expect((api.of('POST /v1/admin/users/bulk/suspend')[1]!.body as { requestId: string }).requestId).not.toBe(first.requestId);
  });

  it('signs out with a note only, and shadowbans without a message', async () => {
    const answer = (status: string) => () => ({
      bulkId: '9003',
      results: [
        { user: { id: pid(0), status, name: 'Person 1' }, outcome: 'done', actionId: '91', sideEffects: 'done' },
        { user: { id: pid(1), status, name: 'Person 2' }, outcome: 'done', actionId: '92', sideEffects: 'failed' },
      ],
      summaryRecorded: true,
    });
    const api = list(many(2), { 'POST /v1/admin/users/bulk/revoke-sessions': answer('active'), 'POST /v1/admin/users/bulk/shadowban': answer('active') });
    const user = userEvent.setup();
    renderPanel('/users', api);
    await choosePage(user);
    const dialog = await act(user, 'Sign out everywhere');
    expect(within(dialog).getByRole('heading', { name: 'Sign 2 people out everywhere' })).toBeTruthy();
    expect(within(dialog).queryByLabelText('Reason')).toBeNull();
    await user.type(within(dialog).getByLabelText(/Internal note/), 'stolen phones');
    await user.click(within(dialog).getByRole('button', { name: 'Review' }));
    await user.type(within(dialog).getByLabelText('Type 2 to confirm'), '2');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(api.of('POST /v1/admin/users/bulk/revoke-sessions')).toHaveLength(1));
    const { requestId, ...signOut } = api.of('POST /v1/admin/users/bulk/revoke-sessions')[0]!.body as { requestId: string };
    expect(requestId).toMatch(UUID);
    expect(signOut).toEqual({ users: [pid(0), pid(1)], confirm: 2, note: 'stolen phones' });
    expect(await within(dialog).findByText('Saved. Some updates in the app will be late.')).toBeTruthy();
    await user.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]!);

    await choosePage(user);
    const shadow = await act(user, 'Shadowban');
    expect(within(shadow).queryByLabelText(/Message to/)).toBeNull();
    await user.selectOptions(within(shadow).getByLabelText('Reason'), 'fake');
    await user.click(within(shadow).getByRole('button', { name: 'Review' }));
    expect(within(shadow).getByText('Each person is shadowbanned (Fake profile) for good, and nobody is told. Anyone shadowbanned already is left as they are.')).toBeTruthy();
    await user.type(within(shadow).getByLabelText('Type 2 to confirm'), '2');
    await user.click(within(shadow).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(api.of('POST /v1/admin/users/bulk/shadowban')).toHaveLength(1));
    const { requestId: shadowId, ...shadowBody } = api.of('POST /v1/admin/users/bulk/shadowban')[0]!.body as { requestId: string };
    expect(shadowId).toMatch(UUID);
    expect(shadowId).not.toBe(requestId);
    expect(shadowBody).toEqual({ users: [pid(0), pid(1)], confirm: 2, reason: 'fake' });
  });

  it('speaks Persian: the count in Persian digits, typed in them too', async () => {
    const api = list(many(2), {
      'POST /v1/admin/users/bulk/ban': () => ({
        bulkId: '9004',
        results: many(2).map((p, i) => ({ user: { id: p.id, status: 'banned', name: p.name }, outcome: 'done', actionId: String(100 + i), sideEffects: 'done' })),
        summaryRecorded: true,
      }),
    });
    const user = userEvent.setup();
    renderPanel('/users', api, { locale: 'fa' });
    await user.click(await screen.findByRole('button', { name: 'انتخاب چند نفر' }));
    await user.click(screen.getByRole('checkbox', { name: 'همه‌ی این صفحه' }));
    const bar = screen.getByRole('toolbar', { name: 'آدم‌های انتخاب‌شده' });
    expect(within(bar).getByText('۲ نفر')).toBeTruthy();
    const dialog = await act(user, 'برای همیشه بیرون', { bar: 'آدم‌های انتخاب‌شده', more: 'کارهای دیگر' });
    expect(within(dialog).getByRole('heading', { name: 'بیرون کردن ۲ نفر' })).toBeTruthy();
    await user.selectOptions(within(dialog).getByLabelText('دلیل'), 'spam');
    await user.click(within(dialog).getByRole('button', { name: 'بازبینی' }));
    await user.type(within(dialog).getByLabelText('برای تأیید، عدد ۲ را بنویسید'), '۲');
    await user.click(within(dialog).getByRole('button', { name: 'تأیید' }));
    await waitFor(() => expect(api.of('POST /v1/admin/users/bulk/ban')).toHaveLength(1));
    expect(api.of('POST /v1/admin/users/bulk/ban')[0]!.body).toMatchObject({ confirm: 2, reason: 'spam', reasonTexts: { en: EN_SPAM } });
  });
});
