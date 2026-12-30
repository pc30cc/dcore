import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { queryClient, queryKeys } from '../src/lib/queries';
import { personPlaceOf } from '../src/lib/users';
import { adminWith, owner, plan, planList, problem, renderPanel, resetPanel, signInAs, type Handler } from './panel';
import { ADMIN, action, detail, fullAdmin, moderatorAdmin, openMore, personApi, READ, readOnlyAdmin, SARA, summary } from './userFixtures';

/**
 * `/users/:id`: who somebody is at a glance, four parts, each read when it
 * is opened, and what a role does not cover not there at all.
 */

beforeEach(() => {
  resetPanel();
  signInAs(moderatorAdmin);
});

const PERSON = `GET /v1/admin/users/${SARA}`;
const MODERATION = `${PERSON}/moderation`;

function pageApi(extra: Record<string, Handler> = {}) {
  return personApi({
    [PERSON]: () => detail({ shadowbanned: true, heldNow: true, standing: [action('51')], openReports: { count: 0, more: false } }),
    [`${PERSON}/photos`]: () => ({
      items: [
        { id: '7', position: 0, status: 'approved', modFlags: [], hasFace: true, width: 1080, height: 1350, uploadedAt: '2026-11-20T10:00:00.000Z', decidedAt: null, decidedBy: null },
        { id: '8', position: 1, status: 'rejected', rejectReason: 'nudity', modFlags: ['nudity'], hasFace: true, width: 1080, height: 1350, uploadedAt: '2026-11-20T10:00:00.000Z', decidedAt: null, decidedBy: null },
      ],
    }),
    [MODERATION]: () => ({
      items: [action('51'), action('50', { kind: 'shadowban', reason: 'spam', reasonText: 'Your account sent spam or unwanted promotion.', note: 'link farm', standing: false, revokedAt: '2026-11-22T09:00:00.000Z' })],
      nextCursor: null,
    }),
    ...extra,
  });
}

/** A part of the record, opened by its heading's button. */
async function openPart(user: ReturnType<typeof userEvent.setup>, name: string | RegExp) {
  await user.click(await screen.findByRole('tab', { name: /^Record/ }));
  const head = await screen.findByRole('button', { name });
  if (head.getAttribute('aria-expanded') === 'false') await user.click(head);
  return head;
}

/** A button of the page itself (the frame has a «More» of its own). */
const button = (name: string | RegExp) => within(screen.getByRole('main')).queryByRole('button', { name });

/** What an element says, its unbreakable spaces read as spaces. */
const plain = (element: Element) => element.textContent.replaceAll('\u00a0', ' ');

/** The value of a fact, by its name. */
const valueOf = (label: string) => screen.getByText(label, { selector: 'dt' }).nextElementSibling;

describe('the user page', () => {
  it('says who this is at a glance: name, age, city, plan and until when, last visit, standing and every mark', async () => {
    const api = pageApi({
      [PERSON]: () =>
        detail({
          shadowbanned: true,
          heldNow: true,
          test: true,
          verified: true,
          age: 31,
          city: { en: 'Shiraz', fa: 'شیراز' },
          plan: { key: 'premium', names: { en: 'Premium', fa: 'پرمیوم' }, until: '2027-02-10T10:00:00.000Z', renews: false },
          lastSeenAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
          standing: [action('51')],
        }),
    });
    renderPanel(`/users/${SARA}`, api);
    const name = await screen.findByRole('heading', { level: 1, name: /Sara Ahmadi/ });
    const head = within(name.closest('header')!);
    expect(name.closest('header')!.textContent).toContain('age 31 · Woman');
    expect(valueOf('City')?.textContent).toBe('Shiraz');
    expect(valueOf('Plan')?.textContent).toBe('PremiumUntil Feb 10, 2027');
    expect(valueOf('Last here')?.textContent).toBe('2 hours ago');
    expect(head.getByText('Verified')).toBeTruthy();
    expect(head.getByText('Test account')).toBeTruthy();
    expect(head.getAllByText('Hidden').length).toBeGreaterThan(0);
    expect(head.getByText('Legal hold')).toBeTruthy();
    // The id is handed on by a button that names it; nobody has to read it.
    expect(head.getByRole('button', { name: `Copy ID ${SARA}` }).textContent).toBe('Copy ID');
    expect(head.queryByText(SARA)).toBeNull();
  });

  it('shows the texts with what waits or was refused marked, and the photos; reads no other part', async () => {
    const api = pageApi();
    renderPanel(`/users/${SARA}`, api);
    expect(await screen.findByText('I like mountains')).toBeTruthy();
    expect(screen.getByText('Tea at sunrise')).toBeTruthy();
    expect(screen.getAllByText('Waiting').length).toBeGreaterThan(0);
    // An approved text carries no mark: only what needs a look does.
    expect(screen.queryByText('Approved')).toBeNull();
    expect(await screen.findByText('Nudity or sexual')).toBeTruthy();
    for (const part of ['moderation', 'stats', 'purchases', 'wallet', 'devices', 'sessions', 'consents', 'audit', 'reports']) expect(api.of(`${PERSON}/${part}`), part).toHaveLength(0);
  });

  it('keeps the photos when reading them again fails, says so and reads them again on a press', async () => {
    let late = false;
    const photo = { id: '7', position: 0, status: 'review', modFlags: [], hasFace: true, width: 1080, height: 1350, uploadedAt: '2026-11-20T10:00:00.000Z', decidedAt: null, decidedBy: null };
    const api = pageApi({ [`${PERSON}/photos`]: () => (late ? problem(429, 'rate_limited') : { items: [photo] }) });
    renderPanel(`/users/${SARA}`, api);
    const card = (await screen.findByRole('heading', { name: 'Photos' })).closest('section')!;
    expect(await within(card).findByRole('button', { name: /^Look at photo 1/ })).toBeTruthy();
    late = true;
    await act(() => queryClient.invalidateQueries({ queryKey: queryKeys.userTab(SARA, 'photos') }));
    expect(await within(card).findByRole('alert')).toBeTruthy();
    expect(within(card).getByRole('button', { name: /^Look at photo 1/ })).toBeTruthy();
    late = false;
    await userEvent.setup().click(within(card).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(within(card).queryByRole('alert')).toBeNull());
  });

  it('opens a photo large by a press, and decides there with the state the page shows', async () => {
    const api = pageApi({ 'POST /v1/admin/moderation/photos/8/approve': () => ({ photo: {}, sideEffects: 'done' }) });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, api);
    await user.click(await screen.findByRole('button', { name: 'Look at photo 2 · Rejected' }));
    const look = await screen.findByRole('dialog', { name: 'Sara Ahmadi: photo 2 of 2' });
    await user.keyboard('{ArrowRight}');
    expect(await screen.findByRole('dialog', { name: 'Sara Ahmadi: photo 1 of 2' })).toBeTruthy();
    await user.keyboard('{ArrowLeft}');
    await screen.findByRole('dialog', { name: 'Sara Ahmadi: photo 2 of 2' });
    await user.click(within(look).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(api.of('POST /v1/admin/moderation/photos/8/approve')[0]?.body).toEqual({ from: 'rejected' }));
    expect(await screen.findByText('Approved.')).toBeTruthy();
  });

  it('reads a part when it is first opened, with its name in the address', async () => {
    const api = pageApi();
    const user = userEvent.setup();
    const { router } = renderPanel(`/users/${SARA}`, api);
    await user.click(await screen.findByRole('tab', { name: 'Record' }));
    // Something stands against them: that part is open already.
    expect(await screen.findByText('link farm', { exact: false })).toBeTruthy();
    expect(screen.getAllByText('Shadowban').length).toBeGreaterThan(0);
    expect(router.state.location.search).toBe('?tab=record');
    expect(api.of(MODERATION).length).toBeGreaterThan(0);
    expect(api.of(`${PERSON}/sessions`)).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /^What the team did/ })).toBeNull();
    // Another part is one more press; both stay open.
    await openPart(user, /^Sign-ins/);
    await waitFor(() => expect(router.state.location.search).toBe('?tab=record&part=sessions'));
    expect(api.of(`${PERSON}/sessions`).length).toBeGreaterThan(0);
    expect(screen.getByText('link farm', { exact: false })).toBeTruthy();
  });

  it('opens the complaints first while one is not answered, and says so on the tab', async () => {
    const api = pageApi({
      [PERSON]: () => detail({ standing: [action('51')], openReports: { count: 2, more: false } }),
      [`${PERSON}/reports`]: () => ({ items: [], nextCursor: null }),
    });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, api);
    await user.click(await screen.findByRole('tab', { name: 'Record · 2 open complaints' }));
    expect(await screen.findByRole('button', { name: /^Complaints/, expanded: true })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Warnings and decisions/, expanded: false })).toBeTruthy();
    expect(api.of(MODERATION)).toHaveLength(0);
  });

  it('shows the phone only to a role holding users.view_phone', async () => {
    renderPanel(`/users/${SARA}`, pageApi());
    await screen.findByRole('heading', { name: /Sara Ahmadi/ });
    expect(screen.queryByRole('button', { name: 'Show phone' })).toBeNull();
  });

  it('reveals the number through the audited route, and keeps it out of the address and the browser’s storage', async () => {
    signInAs(fullAdmin);
    const api = pageApi({ [`POST /v1/admin/users/${SARA}/reveal-phone`]: () => ({ phone: '+989121234567' }) });
    const user = userEvent.setup();
    const { router } = renderPanel(`/users/${SARA}`, api);
    await user.click(await screen.findByRole('button', { name: 'Show phone' }));
    expect(await screen.findByText('+989121234567')).toBeTruthy();
    expect(api.of(`POST /v1/admin/users/${SARA}/reveal-phone`)).toHaveLength(1);
    expect(router.state.location.search).not.toContain('989');
    expect(JSON.stringify([{ ...window.localStorage }, { ...window.sessionStorage }])).not.toContain('989');
    await user.click(screen.getByRole('tab', { name: 'Record' }));
    expect(await screen.findByRole('button', { name: /^What the team did/ })).toBeTruthy();
  });

  it('offers a read-only role nothing to do, and shows it no part it may not read', async () => {
    signInAs(readOnlyAdmin);
    const api = pageApi({ [PERSON]: () => detail({ openReports: { count: 2, more: false }, standing: [action('51')], verified: true }) });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, api);
    await screen.findByRole('heading', { name: /Sara Ahmadi/ });
    for (const name of ['Give a gift', 'Message', 'More', 'Approve texts', 'Take the warning back', 'Correct the birth date']) expect(button(name), name).toBeNull();
    // Not even that there are complaints.
    await user.click(screen.getByRole('tab', { name: 'Record' }));
    await screen.findByRole('button', { name: /^Warnings and decisions/ });
    for (const name of [/^Complaints/, /^Support requests/, /^What the team did/]) expect(screen.queryByRole('button', { name })).toBeNull();
    expect(screen.queryByText(/open complaint/)).toBeNull();
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    expect(screen.queryByRole('link', { name: /^Private chats/ })).toBeNull();
  });

  it('lets the owner make a test account after a question', async () => {
    signInAs({ ...owner, permissions: [...ADMIN, 'users.test_account'] });
    const api = pageApi({ [`POST /v1/admin/users/${SARA}/test-account`]: () => ({ user: detail({ test: true }), sideEffects: 'done' }) });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, api);
    await user.click((await openMore(user)).getByRole('button', { name: /^Make test account/ }));
    const confirm = await screen.findByRole('alertdialog');
    expect(api.of(`POST /v1/admin/users/${SARA}/test-account`)).toHaveLength(0);
    await user.click(within(confirm).getByRole('button', { name: 'Make test account' }));
    await waitFor(() => expect(api.of(`POST /v1/admin/users/${SARA}/test-account`)[0]?.body).toEqual({ test: true }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
  });

  it('makes no test account for an admin who is not the owner', async () => {
    signInAs(adminWith([...ADMIN, 'users.test_account']));
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, pageApi());
    const more = await openMore(user);
    expect(more.getByRole('button', { name: /^Warn/ })).toBeTruthy();
    expect(more.queryByRole('button', { name: /test account/ })).toBeNull();
  });

  it('speaks Persian, right to left', async () => {
    renderPanel(`/users/${SARA}`, pageApi({ [PERSON]: () => detail({ shadowbanned: true, heldNow: true, standing: [action('51')], age: 31, city: { en: 'Shiraz', fa: 'شیراز' } }) }), { locale: 'fa' });
    const name = await screen.findByRole('heading', { name: /Sara Ahmadi/ });
    expect(document.documentElement.dir).toBe('rtl');
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['پروفایل', 'فعالیت', 'پول', 'پرونده۲']);
    expect(screen.getByRole('tab', { name: 'پرونده، ۲ شکایت بی‌جواب' })).toBeTruthy();
    const head = name.closest('header')!;
    expect(head.textContent).toContain('۳۱ ساله، زن');
    expect(within(head).getAllByText('پنهان').length).toBeGreaterThan(0);
    expect(within(head).getByText('نگه‌داری قانونی')).toBeTruthy();
    expect(within(head).getByRole('button', { name: 'بیشتر' })).toBeTruthy();
    // No Latin digit in what the head says.
    expect(head.textContent).not.toMatch(/[0-9]/);
  });
});

describe('the addresses of the tabs there were', () => {
  it('lead to where each of them is now', () => {
    const place = (query: string) => personPlaceOf(new URLSearchParams(query));
    expect(place('')).toEqual({ tab: 'profile', part: null });
    expect(place('tab=details')).toEqual({ tab: 'profile', part: null });
    expect(place('tab=stats')).toEqual({ tab: 'activity', part: null });
    for (const tab of ['purchases', 'wallet']) expect(place(`tab=${tab}`)).toEqual({ tab: 'money', part: null });
    for (const part of ['moderation', 'reports', 'support', 'devices', 'sessions', 'consents', 'audit'] as const) {
      expect(place(`tab=${part}`)).toEqual({ tab: 'record', part });
      expect(place(`tab=record&part=${part}`)).toEqual({ tab: 'record', part });
    }
    expect(place('tab=nothing')).toEqual({ tab: 'profile', part: null });
    expect(place('tab=record&part=nothing')).toEqual({ tab: 'record', part: null });
  });

  it('open the part they named, and go to it', async () => {
    const into = vi.spyOn(Element.prototype, 'scrollIntoView');
    const api = pageApi({ [`${PERSON}/consents`]: () => ({ items: [{ kind: 'terms', version: 3, acceptedAt: '2026-11-20T10:00:00.000Z', withdrawnAt: null }] }) });
    renderPanel(`/users/${SARA}?tab=consents`, api);
    expect(await screen.findByRole('button', { name: /^Agreements/, expanded: true })).toBeTruthy();
    expect(await screen.findByText('version 3 · agreed on Nov 20, 2026')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Warnings and decisions/, expanded: false })).toBeTruthy();
    expect(into).toHaveBeenCalled();
    into.mockRestore();
  });

  it('send the old chats tab to the chats’ own page, and only a role that may go there', async () => {
    signInAs(adminWith([...READ, 'users.chats']));
    const api = pageApi({ [`${PERSON}/chats/pass`]: () => ({ until: null, mayWrite: false, reports: [], tickets: [] }) });
    const { router, unmount } = renderPanel(`/users/${SARA}?tab=chats&c=900`, api);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/users/${SARA}/chats`));
    expect(router.state.location.search).toBe('?c=900');
    unmount();
    resetPanel();
    signInAs(readOnlyAdmin);
    const reader = pageApi();
    const there = renderPanel(`/users/${SARA}?tab=chats`, reader);
    expect(await screen.findByText('I like mountains')).toBeTruthy();
    expect(there.router.state.location.pathname).toBe(`/users/${SARA}`);
    expect(reader.calls.filter((call) => call.path.includes('/chats'))).toHaveLength(0);
  });

  it('read nothing a role may not read, whatever part they name', async () => {
    signInAs(readOnlyAdmin);
    const api = pageApi();
    for (const part of ['audit', 'reports', 'support']) {
      const { unmount } = renderPanel(`/users/${SARA}?tab=${part}`, api);
      expect(await screen.findByRole('button', { name: /^Sign-ins/ })).toBeTruthy();
      expect(screen.getByRole('tab', { name: 'Record' }).getAttribute('aria-selected')).toBe('true');
      unmount();
    }
    for (const read of ['audit', 'reports', 'tickets']) expect(api.of(`${PERSON}/${read}`), read).toHaveLength(0);
  });
});

describe('the user page: the way back, and somebody who is not there', () => {
  it('keeps the way back while the person loads, and names an unknown one without a retry', async () => {
    let answer: (value: unknown) => void = () => undefined;
    const slow = personApi({ [PERSON]: () => new Promise((resolve) => (answer = resolve)) });
    const { unmount } = renderPanel(`/users/${SARA}`, slow);
    expect(await within(screen.getByRole('main')).findByRole('link', { name: 'People' })).toBeTruthy();
    await act(async () => answer(detail()));
    expect(await screen.findByRole('heading', { name: /Sara Ahmadi/ })).toBeTruthy();
    unmount();
    renderPanel('/users/zzzzzzzzzzzzz', personApi({ 'GET /v1/admin/users/zzzzzzzzzzzzz': () => problem(404, 'not_found') }));
    expect(await screen.findByRole('heading', { name: 'No such person' })).toBeTruthy();
    expect(within(screen.getByRole('main')).getByRole('link', { name: 'People' }).getAttribute('href')).toBe('/users');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('stays as it is, with what is being written, when reading them again fails; not when they may not be seen any more', async () => {
    let answer: unknown = null;
    const api = pageApi({ [PERSON]: () => answer ?? detail() });
    const user = userEvent.setup();
    signInAs(adminWith([...ADMIN, 'users.gift'], ['admin']));
    renderPanel(`/users/${SARA}`, api);
    await user.click(await within(await screen.findByRole('main')).findByRole('button', { name: 'Give a gift' }));
    const note = await screen.findByRole<HTMLInputElement>('textbox', { name: /^Why\?/ });
    await user.type(note, 'Contest winner');
    answer = problem(503, 'service_unavailable');
    void queryClient.invalidateQueries({ queryKey: queryKeys.user(SARA) });
    // Given up after the third try, and the page has drawn that.
    await waitFor(() => expect(queryClient.getQueryState(queryKeys.user(SARA))).toMatchObject({ status: 'error', fetchStatus: 'idle' }), { timeout: 8_000 });
    await act(() => new Promise((drawn) => setTimeout(drawn, 50)));
    expect(note.isConnected && note.value).toBe('Contest winner');
    expect(screen.queryByText('The service is busy. Try again in a moment.')).toBeNull();
    answer = problem(403, 'forbidden', { reason: 'role' });
    void queryClient.invalidateQueries({ queryKey: queryKeys.user(SARA) });
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(note.isConnected).toBe(false);
  }, 20_000);

  it('goes back to the list as it was narrowed, from the page and from the bar of a narrow screen', async () => {
    const api = personApi({ 'GET /v1/admin/users': () => ({ items: [summary(SARA, { name: 'Sara Ahmadi' })], nextCursor: null }) });
    const user = userEvent.setup();
    renderPanel('/users?gender=woman&new=1', api);
    await user.click(await screen.findByText('Sara Ahmadi'));
    await screen.findByRole('heading', { level: 1, name: /Sara Ahmadi/ });
    const back = screen.getAllByRole('link').filter((link) => link.getAttribute('href') === '/users?gender=woman&new=1');
    // The link over the page, and the arrow of the bar.
    expect(back.length).toBeGreaterThanOrEqual(2);
  });
});

describe('the user page: what stands on record', () => {
  it('names the parts a text rejection took, and gives a sign-out no reason', async () => {
    const api = pageApi({
      [MODERATION]: () => ({
        items: [
          action('62', { kind: 'sessions_revoked', reason: 'other', reasonText: '', note: null, standing: false }),
          action('61', { kind: 'text_rejected', reason: 'contact_details', note: 'about/job, prompt 1, prompt 3', standing: false }),
          action('60', { kind: 'text_rejected', reason: 'offensive', note: 'name', standing: false }),
          action('59', { kind: 'lift', reason: 'spam', reasonText: 'Lifted.', standing: false }),
        ],
        nextCursor: null,
      }),
    });
    renderPanel(`/users/${SARA}?tab=moderation`, api);
    expect(await screen.findByText('Signed out everywhere')).toBeTruthy();
    expect(screen.queryByText('Other')).toBeNull();
    expect(screen.getByText('About and job')).toBeTruthy();
    expect(screen.getByText('Prompt 1')).toBeTruthy();
    expect(screen.getByText('Prompt 3')).toBeTruthy();
    expect(screen.getByText('Display name')).toBeTruthy();
    expect(screen.queryByText(/about\/job/)).toBeNull();
    expect(screen.queryByText('name')).toBeNull();
    // The lift's default text is no note.
    expect(screen.queryByText('Lifted.')).toBeNull();
  });

  it('shows no note line for a lift whose text was withheld from the caller', async () => {
    const api = pageApi({
      [MODERATION]: () => ({
        items: [
          action('64', { kind: 'lift', reason: 'spam', reasonText: '', standing: false }),
          action('63', { kind: 'lift', reason: 'spam', reasonText: 'Reporter withdrew.', standing: false }),
        ],
        nextCursor: null,
      }),
    });
    renderPanel(`/users/${SARA}?tab=moderation`, api);
    expect(await screen.findByText('Reporter withdrew.')).toBeTruthy();
    // One note line: the lift with a text; the one sent empty has none.
    expect(screen.getAllByText('Note:', { exact: false })).toHaveLength(1);
  });

  it('says why the verified mark was taken back, in the words of who took it', async () => {
    const api = pageApi({
      [MODERATION]: () => ({
        items: [
          action('66', { kind: 'verification_revoked', reason: 'other', reasonText: 'The photos have changed since', note: null, standing: false }),
          action('65', { kind: 'verification_revoked', reason: 'other', reasonText: '', note: null, standing: false }),
        ],
        nextCursor: null,
      }),
    });
    renderPanel(`/users/${SARA}?tab=moderation`, api);
    expect(await screen.findByText('The photos have changed since')).toBeTruthy();
    // «Other» is only what the record holds beside the words; a role the words are not for has no empty line.
    expect(screen.queryByText('Other')).toBeNull();
    expect(screen.getAllByText('Note:', { exact: false })).toHaveLength(1);
  });

  it('switches complaints about them and made by them as tabs, with the arrow keys', async () => {
    const api = pageApi({ [`${PERSON}/reports`]: () => ({ items: [], nextCursor: null }) });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}?tab=reports`, api);
    const received = await screen.findByRole('tab', { name: 'About them' });
    expect(received.getAttribute('aria-selected')).toBe('true');
    received.focus();
    await user.keyboard('{ArrowRight}');
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Made by them' }).getAttribute('aria-selected')).toBe('true'));
    await waitFor(() => expect(api.of(`${PERSON}/reports`).at(-1)?.query['side']).toBe('filed'));
    expect(new Set(api.of(`${PERSON}/reports`).map((c) => c.query['side']))).toEqual(new Set(['received', 'filed']));
  });

  it('opens a complaint on its own page, and says who made it', async () => {
    const report = { id: '801', reason: 'harassment', status: 'open', filedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(), reporter: { id: 'leooooooooooo', name: 'Leo Brandt', status: 'active' }, reported: { id: SARA, name: 'Sara Ahmadi', status: 'active' } };
    renderPanel(`/users/${SARA}?tab=reports`, pageApi({ [`${PERSON}/reports`]: () => ({ items: [report], nextCursor: null }) }));
    const row = await screen.findByRole('link', { name: /Harassment/ });
    expect(row.getAttribute('href')).toBe('/moderation/reports/801');
    // Told in hours at any time of the day: «yesterday» would hang on when Tehran's midnight was.
    expect(row.textContent).toContain('By Leo Brandt · 3 hours ago');
  });

  it('keeps what is there when the next page does not come, and says that it did not', async () => {
    signInAs(fullAdmin);
    const user = userEvent.setup();
    const entry = { id: '90', at: '2026-11-22T09:00:00.000Z', admin: { id: '5', displayName: 'Mina' }, action: 'user.warn', target: 'user', targetId: SARA, detail: null, ip: null };
    renderPanel(
      `/users/${SARA}?tab=record`,
      pageApi({ [`${PERSON}/audit`]: ({ query }) => (query['cursor'] ? problem(429, 'rate_limited') : { items: [entry], nextCursor: 'c2' }) }),
    );
    const head = await openPart(user, /^What the team did/);
    const part = head.closest('section')!;
    await user.click(await within(part).findByRole('button', { name: 'Load more' }));
    expect(await within(part).findByRole('alert')).toBeTruthy();
    expect(within(part).getByText(/Mina/)).toBeTruthy();
    // And it can be asked for again.
    expect(within(part).getByRole<HTMLButtonElement>('button', { name: 'Load more' }).disabled).toBe(false);
  });

  it('isolates each string of an audit detail, so a Persian value keeps its direction', async () => {
    signInAs(fullAdmin);
    const api = pageApi({
      [`${PERSON}/audit`]: () => ({
        items: [{ id: '9', at: '2026-11-26T08:00:00.000Z', admin: { id: '3', displayName: 'Mina' }, action: 'user.warn', targetType: 'user', targetRef: null, user: SARA, ip: null, detail: { reasonText: 'پیام فرستاده شد.' } }],
        nextCursor: null,
      }),
    });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}?tab=audit`, api);
    const row = await screen.findByRole('button', { name: /Mina/ });
    expect(screen.queryByText('"پیام فرستاده شد."')).toBeNull();
    await user.click(row);
    const value = await screen.findByText('"پیام فرستاده شد."');
    expect(value.tagName).toBe('BDI');
  });

  it('writes the version of a phone in Persian digits, and who else was seen on it', async () => {
    const api = pageApi({
      [`${PERSON}/devices`]: () => ({
        items: [{ id: '5', platform: 'android', store: 'bazaar', appVersion: 120, integrity: 'strong', locale: null, updatedAt: '2026-11-25T10:00:00.000Z', disabledAt: null, push: true, linked: [summary('ccccccccccccc', { name: 'Zeynep Kaya' })] }],
      }),
    });
    renderPanel(`/users/${SARA}?tab=devices`, api, { locale: 'fa' });
    expect(await screen.findByText('۱۲۰')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Zeynep Kaya/ }).getAttribute('href')).toBe('/users/ccccccccccccc');
  });

  it('gives each phone its id to copy, and looks for everybody on it without the id in the address', async () => {
    const device = (id: string, version: number) => ({ id, platform: 'android', store: 'bazaar', appVersion: version, integrity: 'unknown', locale: 'fa', updatedAt: '2026-11-25T10:00:00.000Z', disabledAt: null, push: true, linked: [] });
    const api = pageApi({
      [`${PERSON}/devices`]: () => ({ items: [device('501', 120), device('502', 121)] }),
      'GET /v1/admin/users': () => ({ items: [], nextCursor: null }),
      'POST /v1/admin/users/search': () => ({ items: [{ ...summary('bbbbbbbbbbbbb', { name: 'Owner Person' }), matchedBy: 'device', device: { id: '501', lastUsedAt: '2026-12-01T10:00:00.000Z' } }] }),
    });
    const user = userEvent.setup();
    const { router } = renderPanel(`/users/${SARA}?tab=devices`, api);
    expect(await screen.findByRole('button', { name: 'Copy ID 501' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy ID 502' })).toBeTruthy();
    await user.click(screen.getAllByRole('button', { name: 'Accounts on this phone' })[0]!);
    expect(await screen.findByText('Owner Person')).toBeTruthy();
    expect(api.of('POST /v1/admin/users/search')[0]?.body).toEqual({ q: '501', by: 'device' });
    expect(router.state.location.pathname + router.state.location.search).toBe('/users');
    await waitFor(() => expect(router.state.location.state).toBeNull());
  });

  it('does not offer the accounts of a phone to a role that may not see linked accounts', async () => {
    signInAs(readOnlyAdmin);
    renderPanel(
      `/users/${SARA}?tab=devices`,
      pageApi({ [`${PERSON}/devices`]: () => ({ items: [{ id: '501', platform: 'android', store: 'bazaar', appVersion: 120, integrity: 'unknown', locale: 'fa', updatedAt: '2026-11-25T10:00:00.000Z', disabledAt: null, push: true, linked: [] }] }) }),
    );
    await screen.findByRole('button', { name: 'Copy ID 501' });
    expect(screen.queryByRole('button', { name: 'Accounts on this phone' })).toBeNull();
  });
});

describe('the user page’s sign-ins', () => {
  const session = (id: string, integrity: 'strong' | 'basic' | 'failed' | 'none' | null) => ({
    id,
    createdAt: '2026-11-20T10:00:00.000Z',
    refreshedAt: '2026-11-21T10:00:00.000Z',
    expiresAt: '2027-02-19T10:00:00.000Z',
    revokedAt: null,
    revokeReason: null,
    store: 'play',
    appVersion: 120,
    deviceId: '5',
    integrity,
  });

  it.each([
    ['en', ['sound phone', 'ordinary phone', 'suspicious phone', 'phone not checked', 'phone not checked']],
    ['fa', ['گوشی سالم', 'گوشی معمولی', 'گوشی مشکوک', 'گوشی بررسی نشد', 'گوشی بررسی نشد']],
    ['tr', ['sağlam telefon', 'sıradan telefon', 'şüpheli telefon', 'telefon kontrol edilmedi', 'telefon kontrol edilmedi']],
  ] as const)('say what is known of the phone of each (%s), one without a check as not checked', async (locale, words) => {
    const api = pageApi({
      [`${PERSON}/sessions`]: () => ({ items: [session('15', 'strong'), session('14', 'basic'), session('13', 'failed'), session('12', 'none'), session('11', null)] }),
    });
    renderPanel(`/users/${SARA}?tab=sessions`, api, { locale });
    const rows = await waitFor(() => {
      const found = screen.getAllByRole('listitem').filter((row) => /120|۱۲۰/.test(row.textContent));
      expect(found).toHaveLength(5);
      return found;
    });
    for (const [i, row] of rows.entries()) expect(row.textContent).toContain(words[i]);
  });
});

describe('what is known of a person', () => {
  it('says languages and plans by their names, and names no country', async () => {
    signInAs(adminWith([...ADMIN, 'billing.read']));
    const api = pageApi({
      [PERSON]: () => detail({ locale: 'tr-DE', country: 'DE' }),
      [`${PERSON}/purchases`]: () => ({
        subscriptions: [{ store: 'bazaar', plan: 'plus', status: 'renewing', startedAt: '2026-11-01T10:00:00.000Z', expiresAt: '2026-12-01T10:00:00.000Z', autoRenew: true }],
        items: [],
      }),
      [`${PERSON}/wallet`]: () => ({ balances: [], ledger: { items: [], nextCursor: null } }),
      'GET /v1/admin/grants': () => ({ items: [], nextCursor: null }),
      'GET /v1/admin/plans': () => planList([plan('plus', { names: { en: 'Plus', fa: 'پلاس' } })]),
      [`${PERSON}/devices`]: () => ({
        items: [{ id: '5', platform: 'android', store: 'bazaar', appVersion: 120, integrity: 'unknown', locale: 'tr-DE', updatedAt: '2026-11-25T10:00:00.000Z', disabledAt: null, push: true, linked: [] }],
      }),
    });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, api);
    expect(await screen.findByText('Turkish')).toBeTruthy();
    // Under «City» stands a city or nothing, never a country; nor does a phone's own country stand beside a language.
    expect(screen.queryByText(/Germany/)).toBeNull();
    await user.click(screen.getByRole('tab', { name: 'Money' }));
    expect(await screen.findByText('Plus')).toBeTruthy();
    expect(screen.queryByText('plus')).toBeNull();
    expect(screen.getByText('Renews itself')).toBeTruthy();
    await openPart(user, /^Phones/);
    expect(await screen.findByText('120')).toBeTruthy();
    expect(screen.getAllByText('Turkish').length).toBeGreaterThan(0);
    expect(screen.queryByText(/Germany/)).toBeNull();
  });

  it('shows where the app was installed from and its campaign, as read-only lines', async () => {
    renderPanel(`/users/${SARA}`, pageApi({ [PERSON]: () => detail({ installSource: 'bazaar', installCampaign: { source: 'site', name: 'spring_26' } }) }));
    await screen.findByText('Installed from', { selector: 'dt' });
    expect(valueOf('Installed from')?.textContent).toBe('Cafe Bazaar');
    const campaign = valueOf('Install campaign');
    expect(campaign?.textContent).toBe('site / — / spring_26');
    expect(campaign?.querySelector('[dir="ltr"]')).not.toBeNull();
    expect(campaign?.querySelector('button, input, a')).toBeNull();
    expect(valueOf('Installed from')?.querySelector('button, input, a')).toBeNull();
  });

  it('shows an account without an install source as Unknown, and no line for a campaign there never was', async () => {
    renderPanel(`/users/${SARA}`, pageApi({ [PERSON]: () => detail({ installSource: null, installCampaign: null }) }));
    await screen.findByText('Installed from', { selector: 'dt' });
    expect(valueOf('Installed from')?.textContent).toBe('Unknown');
    expect(screen.queryByText('Install campaign', { selector: 'dt' })).toBeNull();
  });
});

describe('the user page’s money', () => {
  const FINANCE = [...READ, 'billing.read', 'billing.write', 'billing.grant', 'billing.refund'] as const;
  const purchases = () => ({
    subscriptions: [{ store: 'bazaar', plan: 'plus', status: 'until_expiry', startedAt: '2026-11-20T10:00:00.000Z', expiresAt: '2026-12-20T10:00:00.000Z', autoRenew: false }],
    spent: [{ micros: '5490000000000', currency: 'IRR' }],
    items: [
      { id: '700', store: 'bazaar', productId: 'sub.plus', basePlanId: 'm1', kind: 'subscription', state: 'active', quantity: 1, purchasedAt: '2026-11-20T10:00:00.000Z', expiresAt: '2026-12-20T10:00:00.000Z', orderId: 'B.1', isTest: false, gives: { plan: 'plus', period: 'P1M', names: { en: 'Plus', fa: 'پلاس' } }, paid: { micros: '2490000000000', currency: 'IRR' } },
      { id: '699', store: 'play', productId: 'old.thing', basePlanId: null, kind: 'consumable', state: 'revoked', quantity: 1, purchasedAt: '2026-10-20T10:00:00.000Z', expiresAt: null, orderId: 'GPA.1', isTest: true, paid: { micros: '0', currency: 'IRR' } },
    ],
  });
  const grants = () => ({
    items: [
      { id: '9', user: { id: SARA, name: 'Sara Ahmadi', status: 'active' }, plan: 'plus', startsAt: '2026-11-22T10:00:00.000Z', endsAt: '2027-12-22T10:00:00.000Z', state: 'active', reason: 'Outage', grantedBy: { id: '1', displayName: 'Leila' }, revokedAt: null, revokedBy: null, revokeReason: null },
    ],
    nextCursor: null,
  });
  const wallet = () => ({
    balances: [
      { item: 'superlike', store: null, balance: 5 },
      { item: 'superlike', store: 'bazaar', balance: 3 },
    ],
    ledger: { items: [{ id: '3', at: '2026-11-25T10:00:00.000Z', item: 'superlike', store: null, delta: 5, balanceAfter: 5, reason: 'gift', admin: { id: '1', displayName: 'Leila' }, note: 'Bug report thanks' }], nextCursor: null },
  });
  const moneyApi = (extra: Record<string, Handler> = {}) =>
    pageApi({
      [PERSON]: () => detail(),
      [`${PERSON}/purchases`]: purchases,
      [`${PERSON}/wallet`]: wallet,
      'GET /v1/admin/grants': grants,
      'GET /v1/admin/plans': () => planList([plan('plus', { names: { en: 'Plus', fa: 'پلاس' } })]),
      ...extra,
    });

  it('says what they have, what they paid in all and for each, and opens a purchase', async () => {
    signInAs(adminWith([...FINANCE]));
    const api = moneyApi();
    renderPanel(`/users/${SARA}?tab=purchases`, api, { locale: 'fa' });
    const link = await screen.findByRole('link', { name: /^پلاس، / });
    expect(link.getAttribute('href')).toBe('/revenue/purchases/700');
    // In toman, with its state beside it.
    expect(plain(link)).toContain('۲۴۹٬۰۰۰ تومان');
    expect(plain(screen.getByText('تا امروز پرداخته').closest('p')!)).toContain('۵۴۹٬۰۰۰ تومان');
    // What the store alone knows is said by the store's own name for it, and a trial purchase says so.
    const back = screen.getByRole('link', { name: /old\.thing/ });
    expect(back.textContent).toContain('آزمایشی');
    // Its money went back: that is said, and no amount of nothing.
    expect(back.textContent).not.toContain('تومان');
    expect(screen.getByRole('tabpanel').textContent).not.toMatch(/[0-9]/);
  });

  it('lists the plan days given with their way back, by permission, and asks for this person’s alone', async () => {
    signInAs(adminWith([...FINANCE]));
    const api = moneyApi();
    renderPanel(`/users/${SARA}?tab=money`, api);
    const given = (await screen.findByRole('heading', { name: 'Subscription days given to them' })).closest('section')!;
    expect((await within(given).findAllByText(/Outage/)).length).toBeGreaterThan(0);
    expect(within(given).getByRole('button', { name: 'End now' })).toBeTruthy();
    expect(api.of('GET /v1/admin/grants')[0]!.query).toMatchObject({ state: 'all', user: SARA });
    // Their gift is given from the head of the page, with them already in it.
    await userEvent.setup().click(screen.getByRole('button', { name: 'Give a gift' }));
    const dialog = await screen.findByRole('dialog', { name: 'A gift for Sara Ahmadi' });
    expect(within(dialog).queryByRole('textbox', { name: /Search|Name/ })).toBeNull();
  });

  it('keeps the balances and the days given when an older page of either does not come', async () => {
    signInAs(adminWith([...FINANCE]));
    const user = userEvent.setup();
    const late = (first: () => object): Handler => ({ query }) => (query['cursor'] ? problem(429, 'rate_limited') : first());
    renderPanel(
      `/users/${SARA}?tab=money`,
      moneyApi({
        [`${PERSON}/wallet`]: late(() => ({ ...wallet(), ledger: { ...wallet().ledger, nextCursor: 'c2' } })),
        'GET /v1/admin/grants': late(() => ({ ...grants(), nextCursor: 'c2' })),
      }),
    );
    const given = (await screen.findByRole('heading', { name: 'Subscription days given to them' })).closest('section')!;
    await user.click(await within(given).findByRole('button', { name: 'Load more' }));
    expect(await within(given).findByRole('alert')).toBeTruthy();
    expect(within(given).getAllByText(/Outage/).length).toBeGreaterThan(0);
    const head = await screen.findByRole('button', { name: /^What came in and went out/ });
    await user.click(head);
    const ledger = head.closest('section')!;
    await user.click(within(ledger).getByRole('button', { name: 'Load more' }));
    expect(await within(ledger).findByRole('alert')).toBeTruthy();
    expect(within(ledger).getByText('Bug report thanks')).toBeTruthy();
    // What is left was read: it does not go because an older line could not be.
    const left = screen.getByRole('heading', { name: 'What is left' }).closest('section')!;
    expect(within(left).getByText('Super likes').closest('li')!.textContent).toMatch(/^Super likes8/);
    expect(within(left).queryByRole('alert')).toBeNull();
  });

  it('keeps the plan, what is left and the days given when reading them again fails, and says so of each', async () => {
    signInAs(adminWith([...FINANCE]));
    let late = false;
    const orLate =
      (answer: () => unknown): Handler =>
      () =>
        late ? problem(429, 'rate_limited') : answer();
    renderPanel(`/users/${SARA}?tab=money`, moneyApi({ [`${PERSON}/purchases`]: orLate(purchases), [`${PERSON}/wallet`]: orLate(wallet), 'GET /v1/admin/grants': orLate(grants) }));
    const card = (name: string) => screen.getByRole('heading', { name }).closest('section')!;
    expect(await screen.findByText('Paid so far')).toBeTruthy();
    expect((await within((await screen.findByRole('heading', { name: 'Subscription days given to them' })).closest('section')!).findAllByText(/Outage/)).length).toBeGreaterThan(0);
    late = true;
    await act(() => Promise.all([queryClient.invalidateQueries({ queryKey: queryKeys.user(SARA) }), queryClient.invalidateQueries({ queryKey: ['grants'] })]));
    for (const name of ['Subscription', 'What is left', 'Subscription days given to them']) expect(await within(card(name)).findByRole('alert'), name).toBeTruthy();
    expect(within(card('Subscription')).getByText('Paid so far')).toBeTruthy();
    expect(within(card('What is left')).getByText('Super likes').closest('li')!.textContent).toMatch(/^Super likes8/);
    expect(within(card('Subscription days given to them')).getAllByText(/Outage/).length).toBeGreaterThan(0);
  });

  it('shows what was bought, but no link, no plan days and no buttons to a role without billing', async () => {
    signInAs(readOnlyAdmin);
    const api = moneyApi();
    renderPanel(`/users/${SARA}?tab=purchases`, api);
    expect(await screen.findByText('Plus · 1 month')).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Plus/ })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Subscription days given to them' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Correct a balance' })).toBeNull();
    expect(api.of('GET /v1/admin/grants')).toHaveLength(0);
    expect(api.of('GET /v1/admin/plans')).toHaveLength(0);
  });

  it('counts what is left of each thing, bought and given apart, and keeps the ledger with its notes folded', async () => {
    signInAs(adminWith([...READ, 'users.gift', 'billing.read']));
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}?tab=wallet`, moneyApi());
    const left = (await screen.findByRole('heading', { name: 'What is left' })).closest('section')!;
    const superlikes = (await within(left).findByText('Super likes')).closest('li')!;
    expect(superlikes.textContent).toMatch(/^Super likes8/);
    expect(superlikes.textContent).toMatch(/: 5.*Cafe Bazaar: 3/);
    expect(screen.queryByText('Bug report thanks')).toBeNull();
    await user.click(await screen.findByRole('button', { name: /^What came in and went out/ }));
    expect(await screen.findByText('Bug report thanks')).toBeTruthy();
    // A gift giver gives; putting a balance right is the money role's.
    expect(screen.queryByRole('button', { name: 'Correct a balance' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Give a gift' })).toBeTruthy();
  });
});
