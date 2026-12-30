import { REPORT_ANSWER_MS, type AdminReportSummary } from '@app/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { sendDecisions } from '../src/lib/decisions';
import { decideReport, rowsByPerson } from '../src/lib/reports';
import { setSingleKeys } from '../src/lib/singleKeys';
import { MOD, moderator, page, person, reportSummary } from './moderationFixtures';
import { adminWith, fakeApi, renderPanel, resetPanel, signInAs } from './panel';
import { live } from './statsFixtures';

/**
 * `/moderation/reports`: who complains about whom, each in a sentence, the
 * most urgent first and where somebody may be in danger before all others;
 * one row a person.
 */

beforeEach(() => {
  resetPanel();
  signInAs(moderator);
});

const MIN = 60_000;
/** A complaint of `agoMs` before now, about somebody of its own unless the overrides say who. */
const filed = (n: number, agoMs: number, overrides: Partial<AdminReportSummary> = {}) =>
  reportSummary(`50${n}`, { filedAt: new Date(Date.now() - agoMs).toISOString(), reported: person(n, `Person ${n}`), ...overrides });
const list = (items: AdminReportSummary[], more: { waiting?: number; oldestAt?: string } = {}) => fakeApi({ 'GET /v1/admin/reports': () => ({ ...page(items), ...more }) });
/** Every row, by its link's words. */
const rows = () => within(screen.getByRole('main')).getAllByRole('listitem').map((row) => within(row).getByRole('link'));
const first = async (text: RegExp) => within(await screen.findByRole('main')).findByRole('link', { name: text });

function listApi() {
  return fakeApi({
    'GET /v1/admin/reports': (call) => {
      const view = call.query['view'];
      if (view === 'resolved') return page([reportSummary('301', { status: 'actioned', resolution: 'ban', resolvedAt: '2026-11-25T12:00:00.000Z' })]);
      if (view === 'mine') return page([reportSummary('302', { assignee: { id: moderator.id, displayName: moderator.displayName }, status: 'in_review' })]);
      if (call.query['cursor'] === 'more') return page([filed(5, 5 * MIN, { priority: 20, reason: 'spam' })]);
      return page([filed(3, 90 * MIN, { priority: 100, reason: 'child_safety', evidence: 'collecting' }), filed(4, 3 * 60 * MIN)], 'more');
    },
  });
}

describe('the list of complaints', () => {
  it('says each in a sentence, where and how long ago, in the server’s order', async () => {
    const api = listApi();
    renderPanel('/moderation/reports', api);
    await first(/Person 3/);
    expect(rows().map((row) => row.textContent)).toEqual([
      'Reporter Two says Person 3 is a danger to childrenIn the chat · 1 hour ago · The messages are still being collected.',
      'Reporter Two says Person 4 harassed themIn the chat · 3 hours ago',
    ]);
    expect(api.of('GET /v1/admin/reports')[0]?.query).toMatchObject({ view: 'queue', limit: '25' });
  });

  it('says the threat of somebody about whom something else has a higher number: danger does not hide behind «1 more»', async () => {
    const same = { reported: person(1, 'Person 1') };
    renderPanel('/moderation/reports', list([filed(1, MIN, { ...same, priority: 95, reason: 'under_18' }), filed(2, MIN, { ...same, priority: 85, reason: 'threat' }), filed(3, MIN, { priority: 60, reason: 'scam' })]));
    await first(/Person 1/);
    const urgent = screen.getByRole('heading', { name: 'These first: somebody may be in danger' }).closest('section')!;
    expect(within(urgent).getAllByRole('link').map((row) => row.getAttribute('href'))).toEqual(['/moderation/reports/502']);
    expect(rows().map((row) => row.getAttribute('href'))).toEqual(['/moderation/reports/502', '/moderation/reports/503']);
    expect(rows()[0]!.textContent).toMatch(/threatened them.*1 more about them$/);
  });

  it('puts first where somebody may be in danger, whatever its number, under its own heading', async () => {
    renderPanel('/moderation/reports', list([filed(1, MIN, { priority: 90, reason: 'under_18' }), filed(2, MIN, { priority: 80, reason: 'threat' }), filed(3, MIN, { priority: 60, reason: 'scam' })]));
    await first(/Person 2/);
    const urgent = screen.getByRole('heading', { name: 'These first: somebody may be in danger' }).closest('section')!;
    expect(within(urgent).getAllByRole('link').map((row) => row.getAttribute('href'))).toEqual(['/moderation/reports/502']);
    const others = screen.getByRole('heading', { name: 'The other reports' }).closest('section')!;
    expect(within(others).getAllByRole('link').map((row) => row.getAttribute('href'))).toEqual(['/moderation/reports/501', '/moderation/reports/503']);
  });

  it('has no headings while nobody is in danger', async () => {
    renderPanel('/moderation/reports', list([filed(1, MIN)]));
    await first(/Person 1/);
    expect(within(screen.getByRole('main')).queryByRole('heading', { level: 2 })).toBeNull();
  });

  it('shows one row a person: their most urgent complaint, and how many more there are', async () => {
    const same = { reported: person(1, 'Person 1') };
    const items = [filed(1, MIN, { reason: 'scam', ...same }), filed(2, MIN), filed(3, MIN, { reason: 'spam', ...same }), filed(4, MIN, { reason: 'fake', ...same })];
    expect(rowsByPerson(items).map(({ report, more }) => [report.id, more])).toEqual([['501', 2], ['502', 0]]);
    renderPanel('/moderation/reports', list(items));
    expect((await first(/Person 1/)).textContent).toMatch(/is a scammer.*2 more about them$/);
    expect(rows()).toHaveLength(2);
  });

  const automatic = () =>
    list([
      filed(1, MIN, { reason: 'spam', reporter: null, detector: 'like_burst' }),
      filed(2, MIN, { reason: 'spam', reporter: null, detector: 'copied_messages' }),
      filed(3, MIN, { reason: 'scam', reporter: null, detector: 'early_links' }),
      filed(4, MIN, { reason: 'fake', reporter: null, detector: 'shared_device' }),
      filed(5, MIN, { reason: 'spam', reporter: null }),
    ]);
  const sentences = () => rows().map((row) => row.querySelector('.font-semibold')!.textContent);

  it('says what the app noticed by itself where nobody complained', async () => {
    renderPanel('/moderation/reports', automatic());
    await first(/Person 1/);
    expect(sentences()).toEqual([
      'Person 1 liked a great many people in a short time',
      'Person 2 sent the same message to many people',
      'Person 3 sends links or contacts in new chats',
      'There are several accounts on the phone of Person 4',
      'The app noticed something about Person 5',
    ]);
  });

  it('says it in Persian and Turkish too', async () => {
    const { unmount } = renderPanel('/moderation/reports', automatic(), { locale: 'fa' });
    await first(/Person 1/);
    expect(sentences().slice(0, 2)).toEqual(['Person 1 در زمان کوتاهی به آدم‌های خیلی زیادی لایک داده', 'Person 2 یک پیام را برای آدم‌های زیادی فرستاده']);
    unmount();
    resetPanel();
    signInAs(moderator);
    window.localStorage.clear();
    renderPanel('/moderation/reports', automatic(), { locale: 'tr' });
    await first(/Person 1/);
    expect(sentences().every((line) => line && !/liked|sent|sends|noticed|several/.test(line))).toBe(true);
  });

  it('says how many wait and since when the first of them', async () => {
    renderPanel('/moderation/reports', list([filed(1, 26 * 60 * MIN)], { waiting: 7, oldestAt: new Date(Date.now() - 26 * 60 * MIN).toISOString() }));
    expect(await screen.findByText('7 reports wait')).toBeTruthy();
    expect(screen.getByText(/^Oldest waiting 1 day/)).toBeTruthy();
  });

  it('loads more with the cursor', async () => {
    const api = listApi();
    renderPanel('/moderation/reports', api);
    await first(/Person 3/);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Load more' }));
    expect(await first(/Person 5/)).toBeTruthy();
    expect(api.of('GET /v1/admin/reports').at(-1)?.query['cursor']).toBe('more');
  });

  it('switches views in the address; the closed view says what came of each and when', async () => {
    const user = userEvent.setup();
    const { router } = renderPanel('/moderation/reports', listApi());
    await first(/Person 3/);
    await user.click(screen.getByRole('radio', { name: 'With me' }));
    expect((await first(/Reported One/)).textContent).toMatch(/With you/);
    expect(router.state.location.search).toBe('?view=mine');
    await user.click(screen.getByRole('radio', { name: 'Closed' }));
    await waitFor(() => expect(rows()[0]!.textContent).toMatch(/harassed themBan · .*2026$/));
    expect(router.state.location.search).toBe('?view=resolved');
    await user.click(screen.getByRole('radio', { name: 'Waiting' }));
    expect(router.state.location.search).toBe('');
  });

  it('opens a complaint from anywhere on its row, by hand and by keyboard', async () => {
    const user = userEvent.setup();
    const { router } = renderPanel('/moderation/reports', listApi());
    const row = await first(/^Reporter Two says Person 3 is a danger to children/);
    expect(row.getAttribute('href')).toBe('/moderation/reports/503');
    row.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/moderation/reports/503'));
    await act(() => router.navigate('/moderation/reports'));
    await user.click(within(await first(/Person 4/)).getByText(/3 hours ago/));
    await waitFor(() => expect(router.state.location.pathname).toBe('/moderation/reports/504'));
  });

  it('leaves out what was decided and waits its ten seconds, counts it as done, and has it back with «Undo»', async () => {
    const items = [filed(1, MIN), filed(2, MIN)];
    const api = fakeApi({ 'GET /v1/admin/reports': () => ({ ...page(items), waiting: 2, oldestAt: items[0]!.filedAt }), 'POST /v1/admin/reports/501/dismiss': () => ({ items: [items[0]] }) });
    renderPanel('/moderation/reports', api);
    await first(/Person 1/);
    const decide = () => act(() => decideReport({ report: items[0]!, path: '/v1/admin/reports/501/dismiss', body: { resolution: 'no_violation' }, text: () => 'Closed', onUndo: () => undefined }));
    decide();
    expect(rows()).toHaveLength(1);
    expect(screen.getByText('1 report waits')).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Undo' }));
    expect(rows()).toHaveLength(2);
    expect(api.calls.filter((call) => call.method === 'POST')).toHaveLength(0);
    decide();
    await act(() => sendDecisions());
    expect(api.of('POST /v1/admin/reports/501/dismiss')).toHaveLength(1);
    expect(rows()).toHaveLength(1);
    expect(screen.getByText('1 report waits')).toBeTruthy();
  });

  it('says when none is left, and leads to the next work', async () => {
    signInAs(adminWith([...MOD, 'dashboard.read'], ['moderator']));
    renderPanel('/moderation/reports', fakeApi({ 'GET /v1/admin/reports': () => page([]), 'GET /v1/admin/stats/live': () => live() }));
    expect(await screen.findByText('No report is left')).toBeTruthy();
    const main = within(screen.getByRole('main'));
    const next = await main.findByRole('link', { name: /\d/ });
    // Never back to the list that was just finished.
    expect(next.getAttribute('href')).toMatch(/^\/moderation\/(?!reports)/);
    expect(main.queryByText(/reports? waits?$/)).toBeNull();
  });

  it('says what an empty view of one’s own is for', async () => {
    renderPanel('/moderation/reports?view=mine', list([]));
    expect(await screen.findByText('No report is with you')).toBeTruthy();
    expect(screen.getByText('Open one from “Waiting” and choose “I am on it”.')).toBeTruthy();
  });

  it('is closed to a role without reports.read, with no request', async () => {
    signInAs(adminWith(['users.read'], ['support']));
    const api = listApi();
    renderPanel('/moderation/reports', api);
    expect(await screen.findByText('No access')).toBeTruthy();
    expect(api.of('GET /v1/admin/reports')).toHaveLength(0);
  });

  it('is right to left in Persian, in plain words', async () => {
    renderPanel('/moderation/reports', listApi(), { locale: 'fa' });
    expect(await screen.findByRole('heading', { name: 'شکایت‌ها' })).toBeTruthy();
    expect(document.documentElement.dir).toBe('rtl');
    for (const name of ['در انتظار', 'دست من', 'تمام‌شده']) expect(screen.getByRole('radio', { name })).toBeTruthy();
    expect((await first(/Person 4/)).textContent).toBe('Reporter Two می‌گوید Person 4 آزارش دادهدر گفتگو، ۳ ساعت پیش');
  });
});

describe('the list of complaints: what is late', () => {
  it('marks what is past its answer time, and what nearly is; the others only say how long ago', async () => {
    renderPanel('/moderation/reports', list([filed(1, 3 * 60 * MIN), filed(2, REPORT_ANSWER_MS - 90 * MIN, { status: 'in_review' }), filed(3, REPORT_ANSWER_MS + 5 * 60 * MIN)]));
    await first(/Person 3/);
    const chip = (row: HTMLElement) => within(row).queryByText(/^(Due in|Overdue by) /);
    const [fine, soon, late] = rows() as [HTMLElement, HTMLElement, HTMLElement];
    expect(chip(fine)).toBeNull();
    expect(chip(soon)!.textContent).toBe('Due in 1 hr 30 min');
    expect(chip(late)!.textContent).toBe('Overdue by 5 hr');
    const tone = (row: HTMLElement) => chip(row)!.closest('[data-slot="badge"]')!.className;
    expect(tone(late)).not.toBe(tone(soon));
  });

  it('marks none of the closed ones', async () => {
    renderPanel('/moderation/reports?view=resolved', list([filed(1, REPORT_ANSWER_MS * 2, { status: 'actioned', resolution: 'ban', resolvedAt: new Date().toISOString() })]));
    await first(/Person 1/);
    expect(screen.queryByText(/^(Due in|Overdue by) /)).toBeNull();
  });
});

describe('the list of complaints: keys', () => {
  const three = () => list([filed(1, MIN, { reason: 'spam' }), filed(2, MIN, { reason: 'scam' }), filed(3, MIN, { reason: 'fake' })]);
  const row = (n: number) => rows()[n - 1]!;
  const active = (n: number) => row(n).closest('li')!.getAttribute('data-active');

  it('moves through them with J and K, marks the row reached and opens it with Enter, keeping the view for the way back', async () => {
    const user = userEvent.setup();
    const { router } = renderPanel('/moderation/reports?view=mine', three());
    await first(/Person 3/);
    await user.keyboard('j');
    expect(document.activeElement).toBe(row(1));
    expect(active(1)).toBe('true');
    await user.keyboard('jj');
    expect(document.activeElement).toBe(row(3));
    await user.keyboard('j');
    expect(document.activeElement).toBe(row(3));
    await user.keyboard('k');
    expect(document.activeElement).toBe(row(2));
    expect(active(3)).toBeNull();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/moderation/reports/502'));
    expect(router.state.location.state).toEqual({ from: '?view=mine' });
  });

  it('goes on from the urgent ones to the others', async () => {
    const user = userEvent.setup();
    renderPanel('/moderation/reports', list([filed(1, MIN, { reason: 'scam' }), filed(2, MIN, { reason: 'threat' })]));
    await first(/Person 2/);
    await user.keyboard('j');
    expect(document.activeElement!.getAttribute('href')).toBe('/moderation/reports/502');
    await user.keyboard('j');
    expect(document.activeElement!.getAttribute('href')).toBe('/moderation/reports/501');
  });

  it('starts from the last with K, and leaves the keys to a field in a dialog and to a modifier', async () => {
    const user = userEvent.setup();
    renderPanel('/moderation/reports', three());
    await first(/Person 3/);
    // The search over everything: a dialog with a field.
    await user.keyboard('{Control>}k{/Control}');
    const box = await screen.findByRole('combobox');
    await user.keyboard('jk');
    expect((box as HTMLInputElement).value).toBe('jk');
    expect(document.querySelector('[data-active]')).toBeNull();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(document.body);
    await user.keyboard('{Alt>}j{/Alt}');
    expect(document.querySelector('[data-active]')).toBeNull();
    await user.keyboard('k');
    expect(document.activeElement).toBe(row(3));
  });

  it('does nothing, and shows no hint, while the single-key shortcuts are off', async () => {
    const user = userEvent.setup();
    renderPanel('/moderation/reports', list([filed(1, MIN)], { waiting: 1, oldestAt: new Date(Date.now() - MIN).toISOString() }));
    await first(/Person 1/);
    expect(screen.getByText('J and K move through the list, Enter opens')).toBeTruthy();
    act(() => setSingleKeys(false));
    try {
      expect(screen.queryByText('J and K move through the list, Enter opens')).toBeNull();
      await user.keyboard('j');
      expect(document.querySelector('[data-active]')).toBeNull();
    } finally {
      act(() => setSingleKeys(true));
    }
  });
});
