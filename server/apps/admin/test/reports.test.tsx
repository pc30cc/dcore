import { REPORT_ANSWER_MS } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { setSingleKeys } from '../src/lib/singleKeys';
import { adminWith, fakeApi, renderPanel, resetPanel, signInAs } from './panel';
import { moderator, page, reportSummary } from './moderationFixtures';

beforeEach(() => {
  resetPanel();
  signInAs(moderator);
});

function listApi() {
  return fakeApi({
    'GET /v1/admin/reports': (call) => {
      const view = call.query['view'];
      if (view === 'resolved') return page([reportSummary('301', { status: 'actioned', resolution: 'ban', resolvedAt: '2026-11-25T12:00:00.000Z' })]);
      if (view === 'mine') return page([reportSummary('302', { assignee: { id: '9', displayName: 'Mina Moderator' }, status: 'in_review' })]);
      if (call.query['cursor'] === 'more') return page([reportSummary('305', { priority: 20, reason: 'spam' })]);
      return page(
        [reportSummary('303', { priority: 100, reason: 'child_safety', reporter: null, evidence: 'collecting' }), reportSummary('304')],
        'more',
      );
    },
  });
}

describe('the reports page', () => {
  it('shows the queue most urgent first, the automatic reporter and the evidence still collecting', async () => {
    const api = listApi();
    renderPanel('/moderation/reports', api);
    expect(await screen.findByText('Child safety')).toBeTruthy();
    const rows = screen.getAllByRole('row').slice(1);
    // In its column, and with the reason for a phone.
    expect(within(rows[0]!).getAllByText('100')).toHaveLength(2);
    expect(within(rows[0]!).getByText('Automatic')).toBeTruthy();
    expect(within(rows[0]!).getByText('Collecting')).toBeTruthy();
    expect(within(rows[1]!).getByText('Reporter Two')).toBeTruthy();
    expect(api.of('GET /v1/admin/reports')[0]?.query).toMatchObject({ view: 'queue', limit: '25' });
  });

  it('names the detector of an automatic report in place of a reporter', async () => {
    const api = fakeApi({
      'GET /v1/admin/reports': () =>
        page([
          reportSummary('311', { reason: 'spam', reporter: null, detector: 'like_burst' }),
          reportSummary('312', { reason: 'spam', reporter: null, detector: 'copied_messages' }),
          reportSummary('313', { reason: 'scam', reporter: null, detector: 'early_links' }),
          reportSummary('314', { reason: 'fake', reporter: null, detector: 'shared_device' }),
        ]),
    });
    renderPanel('/moderation/reports', api);
    expect(await screen.findByText('Automatic: like burst')).toBeTruthy();
    expect(screen.getByText('Automatic: copied messages')).toBeTruthy();
    expect(screen.getByText('Automatic: links in new conversations')).toBeTruthy();
    expect(screen.getByText('Automatic: several accounts on one phone')).toBeTruthy();
    expect(screen.queryByText('Automatic')).toBeNull();
  });

  it('names the detectors in Persian and Turkish', async () => {
    const api = fakeApi({
      'GET /v1/admin/reports': () =>
        page([
          reportSummary('311', { reason: 'spam', reporter: null, detector: 'like_burst' }),
          reportSummary('312', { reason: 'spam', reporter: null, detector: 'copied_messages' }),
          reportSummary('313', { reason: 'scam', reporter: null, detector: 'early_links' }),
          reportSummary('314', { reason: 'fake', reporter: null, detector: 'shared_device' }),
        ]),
    });
    renderPanel('/moderation/reports', api, { locale: 'fa' });
    expect(await screen.findByText('خودکار: لایک انبوه')).toBeTruthy();
    expect(screen.getByText('خودکار: پیام تکراری')).toBeTruthy();
    expect(screen.getByText('خودکار: لینک در گفتگوهای تازه')).toBeTruthy();
    expect(screen.getByText('خودکار: چند حساب روی یک گوشی')).toBeTruthy();
    resetPanel();
    signInAs(moderator);
    window.localStorage.clear();
    renderPanel('/moderation/reports', api, { locale: 'tr' });
    expect(await screen.findByText('Otomatik: toplu beğeni')).toBeTruthy();
    expect(screen.getByText('Otomatik: kopya mesajlar')).toBeTruthy();
    expect(screen.getByText('Otomatik: yeni sohbetlerde bağlantılar')).toBeTruthy();
    expect(screen.getByText('Otomatik: tek telefonda birden çok hesap')).toBeTruthy();
  });

  it('loads more with the cursor', async () => {
    const api = listApi();
    renderPanel('/moderation/reports', api);
    await screen.findByText('Child safety');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('Spam')).toBeTruthy();
    expect(api.of('GET /v1/admin/reports').at(-1)?.query['cursor']).toBe('more');
  });

  it('switches views in the URL; the closed view shows how each was closed', async () => {
    const api = listApi();
    const user = userEvent.setup();
    const { router } = renderPanel('/moderation/reports', api);
    await screen.findByText('Child safety');
    await user.click(screen.getByRole('tab', { name: 'Mine' }));
    expect(await screen.findByText('Mina Moderator')).toBeTruthy();
    expect(router.state.location.search).toBe('?view=mine');
    await user.click(screen.getByRole('tab', { name: 'Closed' }));
    expect(await screen.findByRole('columnheader', { name: 'Resolution' })).toBeTruthy();
    expect(screen.getByText('Ban')).toBeTruthy();
    expect(router.state.location.search).toBe('?view=resolved');
    await user.click(screen.getByRole('tab', { name: 'Queue' }));
    expect(router.state.location.search).toBe('');
  });

  it('opens a report from its row', async () => {
    const api = listApi();
    const { router } = renderPanel('/moderation/reports', api);
    await screen.findByText('Child safety');
    await userEvent.setup().click(screen.getByText('Child safety'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/moderation/reports/303'));
  });

  it('opens a report from the keyboard: the reason is a link named with the person, before the people’s links', async () => {
    const user = userEvent.setup();
    const { router } = renderPanel('/moderation/reports', listApi());
    const link = await screen.findByRole('link', { name: 'Child safety report on Reported One' });
    expect(link.getAttribute('href')).toBe('/moderation/reports/303');
    const row = link.closest('tr')!;
    const links = within(row).getAllByRole('link');
    expect(links[0]).toBe(link);
    // A long name is cut in the list, and whole on hover.
    expect(within(row).getByText('Reported One').getAttribute('title')).toBe('Reported One');
    link.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/moderation/reports/303'));
  });

  it('is closed to a role without reports.read, with no request', async () => {
    signInAs(adminWith(['users.read'], ['support']));
    const api = listApi();
    renderPanel('/moderation/reports', api);
    expect(await screen.findByText('No access')).toBeTruthy();
    expect(api.of('GET /v1/admin/reports')).toHaveLength(0);
  });

  it('is right to left in Persian, with the glossary words', async () => {
    renderPanel('/moderation/reports', listApi(), { locale: 'fa' });
    expect(await screen.findByRole('heading', { name: 'گزارش‌ها' })).toBeTruthy();
    expect(document.documentElement.dir).toBe('rtl');
    expect(screen.getByRole('tab', { name: 'سپرده به من' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'بسته‌شده' })).toBeTruthy();
    expect(await screen.findByText('ایمنی کودکان')).toBeTruthy();
    // «بخش», not «محل» (a place).
    expect(screen.getByRole('columnheader', { name: 'بخش' })).toBeTruthy();
  });
});

describe('the reports list: time to answer', () => {
  const MIN = 60_000;
  /** A report filed `agoMs` before now. */
  const filed = (id: string, agoMs: number, overrides: Parameters<typeof reportSummary>[1] = {}) => reportSummary(id, { filedAt: new Date(Date.now() - agoMs).toISOString(), ...overrides });

  it('shows each open report’s time left, or how far past its answer time it is, in the order the server gave', async () => {
    const api = fakeApi({
      'GET /v1/admin/reports': () =>
        page([
          filed('501', 3 * 60 * MIN, { reason: 'spam' }),
          filed('502', REPORT_ANSWER_MS - 90 * MIN, { reason: 'scam', status: 'in_review' }),
          filed('503', REPORT_ANSWER_MS + 5 * 60 * MIN, { reason: 'fake' }),
        ]),
    });
    renderPanel('/moderation/reports', api);
    await screen.findByText('Spam');
    expect(screen.getByRole('columnheader', { name: 'Answer by' })).toBeTruthy();
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows.map((row) => within(row).getAllByRole('link')[0]!.getAttribute('href'))).toEqual(['/moderation/reports/501', '/moderation/reports/502', '/moderation/reports/503']);
    // In its column, and with the reason for a phone; green, amber within two hours, red once past.
    const chips = (row: HTMLElement) => within(row).getAllByText(/^(Due in|Overdue by) /);
    expect(chips(rows[0]!).map((chip) => chip.textContent)).toEqual(['Due in 21 hr', 'Due in 21 hr']);
    expect(chips(rows[1]!)[0]!.textContent).toBe('Due in 1 hr 30 min');
    expect(chips(rows[2]!)[0]!.textContent).toBe('Overdue by 5 hr');
    const tone = (row: HTMLElement) => chips(row)[0]!.closest('[data-slot="badge"]')!.className;
    expect(tone(rows[2]!)).not.toBe(tone(rows[0]!));
    expect(tone(rows[1]!)).not.toBe(tone(rows[0]!));
  });

  it('shows no time to answer on closed reports', async () => {
    const api = fakeApi({ 'GET /v1/admin/reports': () => page([filed('511', REPORT_ANSWER_MS * 2, { status: 'actioned', resolution: 'ban', resolvedAt: new Date().toISOString() })]) });
    renderPanel('/moderation/reports?view=resolved', api);
    await screen.findByRole('columnheader', { name: 'Resolution' });
    expect(screen.queryByRole('columnheader', { name: 'Answer by' })).toBeNull();
    expect(screen.queryByText(/^(Due in|Overdue by) /)).toBeNull();
  });
});

describe('the reports list: keys', () => {
  const three = () => page([reportSummary('401', { reason: 'spam' }), reportSummary('402', { reason: 'scam' }), reportSummary('403', { reason: 'fake' })]);
  const reasonLink = (reason: string) => screen.getByRole('link', { name: `${reason} report on Reported One` });
  const rowOf = (reason: string) => reasonLink(reason).closest('tr')!;

  it('moves through the reports with J and K, marks the row reached and opens it with Enter, keeping the view for the way back', async () => {
    const user = userEvent.setup();
    const { router } = renderPanel('/moderation/reports?view=mine', fakeApi({ 'GET /v1/admin/reports': three }));
    await screen.findByText('Fake profile');
    expect(screen.getByText('J and K move through the list, Enter opens')).toBeTruthy();
    await user.keyboard('j');
    // Focus lands on the report's own link (the reason), not a person's.
    expect(document.activeElement).toBe(reasonLink('Spam'));
    expect(rowOf('Spam').getAttribute('data-active')).toBe('true');
    await user.keyboard('jj');
    expect(document.activeElement).toBe(reasonLink('Fake profile'));
    await user.keyboard('j');
    expect(document.activeElement).toBe(reasonLink('Fake profile'));
    await user.keyboard('k');
    expect(document.activeElement).toBe(reasonLink('Scam or fraud'));
    expect(rowOf('Fake profile').hasAttribute('data-active')).toBe(false);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/moderation/reports/402'));
    expect(router.state.location.state).toEqual({ from: '?view=mine' });
  });

  it('starts from the last report with K, and leaves the keys to a field in a dialog and to a modifier', async () => {
    const user = userEvent.setup();
    renderPanel('/moderation/reports', fakeApi({ 'GET /v1/admin/reports': three }));
    await screen.findByText('Fake profile');
    // The jump-to palette: a dialog with a field.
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
    expect(document.activeElement).toBe(reasonLink('Fake profile'));
  });

  it('does nothing, and shows no hint, while the single-key shortcuts are off', async () => {
    const user = userEvent.setup();
    setSingleKeys(false);
    try {
      renderPanel('/moderation/reports', fakeApi({ 'GET /v1/admin/reports': three }));
      await screen.findByText('Fake profile');
      expect(screen.queryByText('J and K move through the list, Enter opens')).toBeNull();
      await user.keyboard('j');
      expect(document.querySelector('[data-active]')).toBeNull();
    } finally {
      setSingleKeys(true);
    }
  });
});
