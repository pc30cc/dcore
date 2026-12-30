import { expandGrants } from '@app/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messages } from '../src/i18n/messages';
import { saveBlob } from '../src/lib/download';
import { formatTime } from '../src/lib/format';
import { formatMs, LIVE_POLL_MS } from '../src/lib/stats';
import { adminWith, fakeApi, owner, problem, renderPanel, resetPanel, signInAs } from './panel';

/** The owner as the API describes it: every permission (`*` expanded). */
const theOwner = { ...owner, permissions: expandGrants(['*']) };
import { API_NORMAL, apiLive, live, liveWaiting } from './statsFixtures';

vi.mock('../src/lib/download', async (original) => ({ ...(await original<object>()), saveBlob: vi.fn() }));

/**
 * `/stats/now`: today's figures from `GET /v1/admin/stats/live` (no database read),
 * read again every 30 s; money only with dashboard.revenue; queue rows open
 * their pages only for an admin who may; nothing else is requested.
 */

beforeEach(() => {
  resetPanel();
  signInAs(theOwner);
});

afterEach(() => {
  vi.useRealTimers();
});

const liveApi = (answer: () => unknown = () => live()) => fakeApi({ 'GET /v1/admin/stats/live': answer });

/** The tile named `label`: a stat tile, or the online-now hero (whose second figures are terms of a list). */
function tile(label: string): HTMLElement {
  return screen.getByText(label, { selector: 'div, dt' }).closest<HTMLElement>('[data-slot="stat-tile"], [data-slot="hero-tile"]')!;
}

/** The card whose heading is `name`. */
async function cardOf(name: string): Promise<HTMLElement> {
  return (await screen.findByRole('heading', { name })).closest<HTMLElement>('[data-slot="card"]')!;
}

describe('the dashboard', () => {
  it('shows today’s figures in tiles, and nothing but the live read is requested', async () => {
    const api = liveApi();
    renderPanel('/stats/now', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'Right now' })).toBeTruthy();
    expect(await screen.findByText('1,384')).toBeTruthy();
    expect(within(tile('Online now')).getByText('1,384')).toBeTruthy();
    expect(within(tile('Active today')).getByText('2,954')).toBeTruthy();
    expect(within(tile('Sign-ups')).getByText('187')).toBeTruthy();
    expect(within(tile('Matches')).getByText('2,391')).toBeTruthy();
    expect(within(tile('Likes')).getByText('21,837')).toBeTruthy();
    expect(within(tile('Likes')).getByText('702 super likes · 33,015 passes')).toBeTruthy();
    expect(within(tile('Calls')).getByText('268 answered · 5 now')).toBeTruthy();
    expect(within(tile('Reports filed')).getByText('41')).toBeTruthy();
    expect(screen.getByText('Today (UTC)')).toBeTruthy();
    expect(new Set(api.calls.map((call) => call.path))).toEqual(new Set(['/v1/admin/stats/live']));
  });

  it('puts people online now, active today and calls now on the one gradient tile', async () => {
    renderPanel('/stats/now', liveApi());
    expect(await screen.findByText('1,384')).toBeTruthy();
    const hero = tile('Online now');
    expect(hero.dataset['slot']).toBe('hero-tile');
    expect(hero.className).toContain('bg-brand-gradient');
    expect(tile('Active today')).toBe(hero);
    expect(within(hero).getByText('2,954')).toBeTruthy();
    expect(within(hero).getByText('Calls now').nextElementSibling?.textContent).toBe('5');
    expect(within(hero).getByText(`Updated ${new Intl.DateTimeFormat('en', { timeStyle: 'short' }).format(new Date('2026-11-27T09:59:30.000Z'))}`)).toBeTruthy();
    // The only gradient surface of the screen.
    expect(document.querySelectorAll('.bg-brand-gradient')).toHaveLength(1);
  });

  it('tints the tiles by what they count: people violet, likes and matches pink, reports red', async () => {
    renderPanel('/stats/now', liveApi());
    expect(await screen.findByText('1,384')).toBeTruthy();
    const chip = (label: string) => tile(label).querySelector('[data-slot="icon-chip"]')!.className;
    expect(chip('Sign-ups')).toContain('bg-tint-violet-soft');
    expect(chip('Matches')).toContain('bg-tint-pink-soft');
    expect(chip('Likes')).toContain('bg-tint-pink-soft');
    expect(chip('Reports filed')).toContain('bg-destructive-soft');
    // Each tinted tile has its very light wash; the chips and washes are decorative.
    for (const label of ['Sign-ups', 'Matches', 'Likes', 'Messages', 'Calls', 'Reports filed']) {
      expect(tile(label).querySelector('[data-slot="wash"]')).toBeTruthy();
      expect(tile(label).querySelector('[data-slot="icon-chip"]')!.getAttribute('aria-hidden')).toBe('true');
    }
  });

  it('opens the full statistics from the head of the page', async () => {
    renderPanel('/stats/now', liveApi());
    expect(await screen.findByText('1,384')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Full statistics' }).getAttribute('href')).toBe('/stats');
  });

  it('writes Persian digits in Persian', async () => {
    renderPanel('/stats/now', liveApi(), { locale: 'fa' });
    expect(await screen.findByRole('heading', { level: 1, name: messages.fa['nav.stats.now'] })).toBeTruthy();
    expect(await screen.findByText('۱٬۳۸۴')).toBeTruthy();
    expect(screen.getByText('۲٬۹۵۴')).toBeTruthy();
    expect(screen.getByText('۷۰۲ سوپرلایک، ۳۳٬۰۱۵ رد')).toBeTruthy();
    expect(document.documentElement.dir).toBe('rtl');
  });

  it('shows today’s revenue per currency, with the estimate marked, only with dashboard.revenue', async () => {
    renderPanel('/stats/now', liveApi());
    const card = await cardOf('Revenue today');
    expect(within(card).getByText('$312.47')).toBeTruthy();
    // Rials are said in toman.
    expect(within(card).getByText('4,172,000 toman')).toBeTruthy();
    expect(card.textContent).not.toMatch(/IRR|rial/i);
    expect(within(card).getAllByText('Estimate')).toHaveLength(1);
  });

  it('shows every currency of the day, none left out (amounts of different currencies are not compared)', async () => {
    const revenueToday = [
      { currency: 'INR', amountMicros: '84000000000', estimated: false },
      { currency: 'IRR', amountMicros: '41720000000000', estimated: true },
      { currency: 'TRY', amountMicros: '2900000000', estimated: false },
      { currency: 'USD', amountMicros: '312470000', estimated: false },
    ];
    renderPanel('/stats/now', liveApi(() => live({ revenueToday })));
    const card = await cardOf('Revenue today');
    const lines = within(card).getAllByRole('listitem');
    expect(lines).toHaveLength(4);
    expect(within(card).getByText('$312.47')).toBeTruthy();
    expect(within(card).getByText(/84,000/)).toBeTruthy();
    expect(within(card).getByText(/2,900/)).toBeTruthy();
  });

  it('has no revenue card for a role without dashboard.revenue', async () => {
    signInAs(adminWith(expandGrants(['users.read', 'moderation.*', 'reports.*', 'appeals.*', 'dashboard.read']), ['moderator']));
    // The API leaves revenueToday out for such a role.
    const { revenueToday: _omitted, ...answer } = live();
    renderPanel('/stats/now', liveApi(() => answer));
    expect(await screen.findByText('1,384')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Revenue today' })).toBeNull();
    expect(screen.queryByText('$312.47')).toBeNull();
  });

  it('links each review queue to its page only for an admin who may open it', async () => {
    signInAs(adminWith(['dashboard.read', 'moderation.read', 'support.read']));
    renderPanel('/stats/now', liveApi());
    const card = await cardOf('Waiting for review');
    expect(within(card).getByRole('link', { name: /Photos/ }).getAttribute('href')).toBe('/moderation/photos');
    expect(within(card).getByRole('link', { name: /Videos/ }).getAttribute('href')).toBe('/moderation/videos');
    expect(within(card).getByRole('link', { name: /Face checks/ }).getAttribute('href')).toBe('/moderation/faces');
    expect(within(card).getByRole('link', { name: /Texts/ }).getAttribute('href')).toBe('/moderation/texts');
    // No reports.read, no appeals.read: plain rows.
    expect(within(card).queryByRole('link', { name: /Open reports/ })).toBeNull();
    expect(within(card).queryByRole('link', { name: /Appeals/ })).toBeNull();
    // Beside open reports: the urgent ones and those past their answer time.
    expect(within(card).getByText('2 urgent · 3 over 24 h')).toBeTruthy();
    // Support requests open the inbox (support.read); a capped count reads "10,000+".
    expect(within(card).getByRole('link', { name: /Support requests/ }).getAttribute('href')).toBe('/support');
    expect(within(card).getByText('10,000+')).toBeTruthy();
    // A row without a link keeps the chevron's place, so its count lines up with the linked rows'.
    const rows = within(card).getAllByRole('listitem');
    for (const row of rows) expect(row.querySelectorAll('[data-chevron][aria-hidden="true"]')).toHaveLength(1);
  });

  it('says how long the oldest photo has waited, in red once past the minutes set, and nothing when none waits or it is unknown', async () => {
    signInAs(adminWith(['dashboard.read', 'moderation.read']));
    const answer = live();
    const at = (minutes: number) => new Date(Date.parse(answer.at) - minutes * 60_000).toISOString();
    for (const [photoWait, words, late] of [
      [{ since: at(90), alertMinutes: 120 }, 'Oldest: 1.5 hr', false],
      [{ since: at(121), alertMinutes: 120 }, 'Oldest: 2 hr', true],
      // 0 minutes: the warning is off, the time stays.
      [{ since: at(3_000), alertMinutes: 0 }, 'Oldest: 2.1 days', false],
      [{ since: null, alertMinutes: 120 }, null, false],
      [null, null, false],
    ] as const) {
      const view = renderPanel('/stats/now', liveApi(() => live({ queues: { ...answer.queues!, photoWait } })));
      const row = within(await cardOf('Waiting for review')).getByRole('link', { name: /Photos/ });
      if (words === null) expect(within(row).queryByText(/Oldest/)).toBeNull();
      else expect(within(row).getByText(words).className.includes('text-destructive'), words).toBe(late);
      view.unmount();
      resetPanel();
      signInAs(adminWith(['dashboard.read', 'moderation.read']));
    }
  });

  it('leaves the video row out while the snapshot has no video count (an older worker wrote it)', async () => {
    signInAs(adminWith(['dashboard.read', 'moderation.read']));
    const answer = live();
    renderPanel('/stats/now', liveApi(() => ({ ...answer, queues: { ...answer.queues, videos: null } })));
    const card = await cardOf('Waiting for review');
    expect(within(card).getByRole('link', { name: /Photos/ })).toBeTruthy();
    expect(within(card).queryByText('Videos')).toBeNull();
  });

  it('leaves the face check row out while the check is off, when the snapshot does not count it', async () => {
    signInAs(adminWith(['dashboard.read', 'moderation.read']));
    const answer = live();
    renderPanel('/stats/now', liveApi(() => ({ ...answer, queues: { ...answer.queues, faces: null } })));
    const card = await cardOf('Waiting for review');
    expect(within(card).getByRole('link', { name: /Videos/ })).toBeTruthy();
    expect(within(card).queryByText('Face checks')).toBeNull();
  });

  /** The live answer with these urgent and overdue report counts (null: a snapshot an older worker wrote). */
  const reportQueues = (urgent: number, overdue: number | null) => {
    const base = live();
    return live({ queues: { ...base.queues!, urgentReports: { count: urgent, more: false }, overdueReports: overdue === null ? null : { count: overdue, more: false } } });
  };

  it('shows the open reports past their answer time beside the open reports, in red', async () => {
    renderPanel('/stats/now', liveApi(() => reportQueues(0, 3)));
    const card = await cardOf('Waiting for review');
    expect(within(card).getByText('3 over 24 h').className).toContain('text-destructive');
    expect(within(card).queryByText(/urgent/)).toBeNull();
  });

  it('says nothing of reports past their answer time when there are none, or the snapshot does not know', async () => {
    renderPanel('/stats/now', liveApi(() => reportQueues(0, null)));
    const card = await cardOf('Waiting for review');
    expect(within(card).getByText('23')).toBeTruthy();
    expect(within(card).queryByText(/over 24 h|urgent/)).toBeNull();
  });

  it('shows the background service, the saving queues and the busy job queues, failures in red', async () => {
    renderPanel('/stats/now', liveApi());
    const card = await cardOf('System health');
    expect(within(card).getByText('Running, seen ' + new Intl.DateTimeFormat('en', { timeStyle: 'short' }).format(new Date('2026-11-27T09:59:10.000Z')))).toBeTruthy();
    const streams = within(card).getByRole('table', { name: 'Saving queues' });
    const msg = within(streams).getByRole('row', { name: /Messages/ });
    expect(within(msg).getByText('1').className).toContain('text-destructive');
    expect(within(msg).getByText('2 min').className).toContain('text-destructive');
    const jobs = within(card).getByRole('table', { name: 'Jobs' });
    expect(within(jobs).getByRole('rowheader', { name: 'Photos' })).toBeTruthy();
    expect(within(jobs).getByRole('rowheader', { name: 'Push notifications' })).toBeTruthy();
    // An idle queue is left out.
    expect(within(jobs).queryByRole('rowheader', { name: 'Maintenance' })).toBeNull();
    // The owner reads the jobs page: the card links to it.
    expect(within(card).getByRole('link', { name: 'Jobs and health' }).getAttribute('href')).toBe('/system/jobs');
  });

  it('counts under Waiting what waits to be saved, delivered or not, as the jobs page counts In queue', async () => {
    renderPanel(
      '/stats/now',
      liveApi(() =>
        live({
          streams: [
            // The writer stopped reading: nothing being saved, five not delivered yet.
            { name: 'like', length: 5, waiting: 5, pending: 0, dead: 0, lagMs: 4_000 },
            { name: 'match', length: 10, waiting: 0, pending: 0, dead: 0, lagMs: 0 },
            // Unknown: no reader group, or a snapshot written before the count was recorded.
            { name: 'msg', length: 3, waiting: null, pending: 1, dead: 0, lagMs: null },
          ],
        }),
      ),
    );
    const card = await cardOf('System health');
    const streams = within(card).getByRole('table', { name: 'Saving queues' });
    const waiting = (name: RegExp) => within(within(streams).getByRole('row', { name })).getAllByRole('cell')[0]!.textContent;
    expect(waiting(/Likes/)).toBe('5');
    expect(waiting(/Matches/)).toBe('0');
    expect(waiting(/Messages/)).toBe('—');
  });

  it('links the health card to the jobs page only for an admin who may read it', async () => {
    signInAs(adminWith(['dashboard.read']));
    renderPanel('/stats/now', liveApi());
    const card = await cardOf('System health');
    expect(within(card).queryByRole('link')).toBeNull();
  });

  it('names each job queue in the panel’s language, and one this build has no words for by its code', async () => {
    const queues = ['system', 'account', 'safety', 'chat', 'maint', 'iap', 'stats', 'reels'];
    const answer = () => live({ jobs: queues.map((queue) => ({ queue, waiting: 1, active: 0, delayed: 0, failed: 0 })) });
    const expected = {
      en: ['System', 'Accounts', 'Safety', 'Chats', 'Maintenance', 'Store purchases', 'Statistics'],
      fa: ['سیستم', 'حساب‌ها', 'ایمنی', 'گفتگوها', 'نگه‌داشت', 'خریدها', 'آمار'],
      tr: ['Sistem', 'Hesaplar', 'Güvenlik', 'Sohbetler', 'Bakım', 'Mağaza satın almaları', 'İstatistikler'],
    } as const;
    for (const locale of ['en', 'fa', 'tr'] as const) {
      const view = renderPanel('/stats/now', liveApi(answer), { locale });
      const card = await cardOf(messages[locale]['dashboard.health.title']);
      const jobs = within(card).getByRole('table', { name: messages[locale]['dashboard.health.jobs'] });
      const names = within(jobs).getAllByRole('rowheader');
      expect(names.map((name) => name.textContent)).toEqual([...expected[locale], 'reels']);
      // Words read as words; only the unknown code keeps the code's type.
      expect(names.slice(0, -1).every((name) => !name.className.includes('font-mono'))).toBe(true);
      expect(names.at(-1)!.className).toContain('font-mono');
      // On a phone the names give way (a long word may break), never the figures: the table stays inside the card.
      for (const name of names) expect(name.className.split(' ')).toEqual(expect.arrayContaining(['wrap-anywhere', 'hyphens-auto']));
      const figures = [...within(jobs).getAllByRole('columnheader'), ...within(jobs).getAllByRole('cell')].filter((cell) => cell.textContent !== '');
      for (const figure of figures) expect(figure.className.split(' ')).toEqual(expect.arrayContaining(['ps-2', 'sm:ps-3', 'whitespace-nowrap']));
      view.unmount();
      resetPanel();
      signInAs(theOwner);
    }
  });

  it('shows the providers’ calls today with their failure rate', async () => {
    renderPanel('/stats/now', liveApi());
    const card = await cardOf('Providers today');
    const sms = within(card).getByRole('row', { name: /SMS codes/ });
    expect(within(sms).getByText('271')).toBeTruthy();
    expect(within(sms).getByText('2.2%')).toBeTruthy();
    const store = within(card).getByRole('row', { name: /Store checks/ });
    expect(within(store).getByText('—')).toBeTruthy();
    // Under each provider, its successes and failures as a bar (hidden from screen readers: the figures say it).
    const bars = card.querySelectorAll('[data-slot="split-bar"]');
    expect(bars).toHaveLength(3);
    for (const bar of bars) expect(bar.closest('[aria-hidden="true"]')).toBeTruthy();
    expect(bars[0]!.querySelectorAll('span')).toHaveLength(2);
    // Nothing called yet: an empty track.
    expect(bars[2]!.querySelectorAll('span')).toHaveLength(0);
  });

  it('marks a failure rate worth a look in a red pill', async () => {
    renderPanel('/stats/now', liveApi(() => live({ providers: [{ name: 'sms', ok: 90, failed: 10 }, { name: 'push', ok: 10, failed: 0 }, { name: 'store', ok: 0, failed: 0 }] })));
    const card = await cardOf('Providers today');
    const sms = within(card).getByRole('row', { name: /SMS codes/ });
    expect(within(sms).getByText('10%').className).toContain('text-destructive');
    expect(within(sms).getByText('10').className).toContain('bg-destructive-soft');
    expect(within(within(card).getByRole('row', { name: /Push/ })).getByText('0%').className).not.toContain('text-destructive');
  });

  it('says it waits for the background service when there is no snapshot, and that the service is not running', async () => {
    renderPanel('/stats/now', liveApi(() => liveWaiting()));
    expect(await screen.findByText('Not running')).toBeTruthy();
    expect(within(tile('Online now')).getByText('—')).toBeTruthy();
    expect(within(tile('Online now')).getByText('Waiting for the background service')).toBeTruthy();
    expect(within(tile('Sign-ups')).getByText('—')).toBeTruthy();
    expect(within(tile('Sign-ups')).getByText('Waiting for the background service')).toBeTruthy();
    // The counters of the API itself are still shown.
    expect(within(tile('Likes')).getByText('21,837')).toBeTruthy();
    const review = screen.getByRole('heading', { name: 'Waiting for review' }).closest<HTMLElement>('[data-slot="card"]')!;
    expect(within(review).getByText('Waiting for the background service')).toBeTruthy();
  });

  it('shows why the first read failed, with a retry', async () => {
    renderPanel('/stats/now', liveApi(() => problem(403, 'forbidden', { reason: 'role' })));
    expect(await screen.findByText('It could not be loaded')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('reads again every 30 s, and keeps the last figures with a note when a read fails', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let fail = false;
    const api = liveApi(() => (fail ? problem(503, 'service_unavailable') : live()));
    renderPanel('/stats/now', api);
    expect(await screen.findByText('1,384')).toBeTruthy();
    const reads = () => api.of('GET /v1/admin/stats/live').length;
    const first = reads();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIVE_POLL_MS);
    });
    await waitFor(() => expect(reads()).toBeGreaterThan(first));
    fail = true;
    await act(async () => {
      // The failed read and its retries.
      await vi.advanceTimersByTimeAsync(LIVE_POLL_MS + 10_000);
    });
    expect(await screen.findByText('Not updated; trying again')).toBeTruthy();
    expect(screen.getByText('1,384')).toBeTruthy();
  });
});

describe('the API’s response time on the health card', () => {
  const CHART = 'API: the time 95% of requests stay under, a column a minute over the last hour';

  /** The app's row (`app`) or the panel's line (`admin`) of the health card. */
  async function surfaceOf(surface: 'app' | 'admin', title = 'System health'): Promise<HTMLElement> {
    return (await cardOf(title)).querySelector<HTMLElement>(`[data-api-surface="${surface}"]`)!;
  }
  const figure = (row: HTMLElement, key: string) => row.querySelector<HTMLElement>(`[data-figure="${key}"] dd`)!;

  it('shows the app’s last 5 minutes (requests a minute, median, 95 % under, server errors), then the panel’s on a smaller line', async () => {
    renderPanel('/stats/now', liveApi());
    const row = await surfaceOf('app');
    expect(row.dataset['level']).toBe('ok');
    expect(within(row).getByText('API')).toBeTruthy();
    expect(within(row).getByText('Normal').className).toContain('text-success');
    expect(figure(row, 'rate').textContent).toBe('620');
    expect(figure(row, 'p50').textContent).toBe('42 ms');
    expect(figure(row, 'p95').textContent).toBe('180 ms');
    // The share keeps its one decimal.
    expect(figure(row, 'errors').textContent).toBe('0.1%');
    expect(within(row).getByText('Requests a minute')).toBeTruthy();
    expect(within(row).getByText('95% under')).toBeTruthy();
    expect(row.querySelector('[data-alert]')).toBeNull();
    const card = await cardOf('System health');
    expect(within(card).getByRole('heading', { level: 3, name: 'Response time · last 5 minutes' })).toBeTruthy();
    // The panel's own requests: under 50 in the 5 minutes, so no colour.
    const panel = await surfaceOf('admin');
    expect(panel.dataset['level']).toBe('few');
    expect(within(panel).getByText('Panel')).toBeTruthy();
    expect(within(panel).getByText('Few requests').className).toContain('text-muted-foreground');
    expect(panel.textContent).toContain('Requests a minute 8');
    expect(panel.textContent).toContain('95% under 95 ms');
    expect(panel.textContent).toContain('Server errors 0.0%');
  });

  it.each([
    ['a 95 % time of 800 ms or more', { p95: 950 }, 'amber', 'Needs a look', 'text-warning', { p95: 'amber' }],
    ['1 % server errors', { requests: 2000, serverErrors: 20 }, 'amber', 'Needs a look', 'text-warning', { errors: 'amber' }],
    ['a 95 % time of 2 s or more', { p95: 2400 }, 'red', 'Problem', 'text-destructive', { p95: 'red' }],
    ['5 % server errors', { requests: 1000, serverErrors: 50, p95: 900 }, 'red', 'Problem', 'text-destructive', { p95: 'amber', errors: 'red' }],
  ] as const)('turns %s %s, the figure past its line in a pill with a sign', async (_what, last5, level, word, ink, alerts) => {
    renderPanel('/stats/now', liveApi(() => live({ api: apiLive({ ...API_NORMAL, ...last5 }) })));
    const row = await surfaceOf('app');
    expect(row.dataset['level']).toBe(level);
    expect(within(row).getByText(word).className).toContain(ink);
    for (const key of ['rate', 'p50', 'p95', 'errors']) {
      const alert = figure(row, key).querySelector<HTMLElement>('[data-alert]');
      const expected = (alerts as Readonly<Record<string, string>>)[key];
      expect(alert?.dataset['alert'], key).toBe(expected);
      // Not by colour alone: a warning sign beside the figure.
      if (expected) expect(alert!.querySelector('svg'), key).not.toBeNull();
    }
  });

  it.each([
    ['0.996 % of server errors', { requests: 25_000, serverErrors: 249 }, 'errors', '1.0%', 'amber'],
    ['0.94 % of server errors', { requests: 5_000, serverErrors: 47 }, 'errors', '0.9%', 'ok'],
    ['0.95 % of server errors', { requests: 2_000, serverErrors: 19 }, 'errors', '1.0%', 'amber'],
    ['4.96 % of server errors', { requests: 2_500, serverErrors: 124 }, 'errors', '5.0%', 'red'],
    ['4.94 % of server errors', { requests: 5_000, serverErrors: 247 }, 'errors', '4.9%', 'amber'],
    ['a 95 % time of 799 ms', { p95: 799 }, 'p95', '799 ms', 'ok'],
    ['a 95 % time of 800 ms', { p95: 800 }, 'p95', '800 ms', 'amber'],
    ['a 95 % time of 1,999 ms', { p95: 1_999 }, 'p95', '1.9 sec', 'amber'],
    ['a 95 % time of 2,000 ms', { p95: 2_000 }, 'p95', '2 sec', 'red'],
  ] as const)('decides its colour on the figure as shown: %s reads %s', async (_what, last5, key, shown, level) => {
    renderPanel('/stats/now', liveApi(() => live({ api: apiLive({ ...API_NORMAL, ...last5 }) })));
    const row = await surfaceOf('app');
    expect(figure(row, key).textContent).toBe(shown);
    expect(row.dataset['level']).toBe(level);
    expect(figure(row, key).querySelector<HTMLElement>('[data-alert]')?.dataset['alert']).toBe(level === 'ok' ? undefined : level);
  });

  it('gives no colour under 50 requests, and says when there was no request', async () => {
    renderPanel('/stats/now', liveApi(() => live({ api: apiLive({ ...API_NORMAL, requests: 30, p95: 3000, serverErrors: 10 }, null) })));
    const few = await surfaceOf('app');
    expect(few.dataset['level']).toBe('few');
    expect(within(few).getByText('Few requests').className).toContain('text-muted-foreground');
    expect(few.querySelector('[data-alert]')).toBeNull();
    expect(figure(few, 'p95').textContent).toBe('3 sec');
    const none = await surfaceOf('admin');
    expect(none.dataset['level']).toBe('none');
    expect(within(none).getByText('No requests')).toBeTruthy();
    expect(none.textContent).toContain('—');
  });

  it('reads a 95 % time over 10 s as “over 10 sec”', async () => {
    renderPanel('/stats/now', liveApi(() => live({ api: apiLive({ ...API_NORMAL, p95: 10_000, p99: 10_000, capped: true }, API_NORMAL) })));
    const row = await surfaceOf('app');
    expect(figure(row, 'p95').textContent).toBe('over 10 sec');
    expect(figure(row, 'p50').textContent).toBe('42 ms');
    expect(row.dataset['level']).toBe('red');
  });

  it('shows the app’s row with no request as 0 a minute and dashes', async () => {
    renderPanel('/stats/now', liveApi(() => live({ api: apiLive(null) })));
    const row = await surfaceOf('app');
    expect(row.dataset['level']).toBe('none');
    expect(within(row).getByText('No requests').className).toContain('text-muted-foreground');
    expect(figure(row, 'rate').textContent).toBe('0');
    expect(figure(row, 'p50').textContent).toBe('—');
    expect(figure(row, 'errors').textContent).toBe('—');
  });

  it.each([
    ['an older background service writes none', () => live({ api: null }), true],
    ['there is no snapshot', () => liveWaiting(), false],
  ])('shows dashes and says once that it waits for the background service when %s', async (_when, answer, rowSaysIt) => {
    renderPanel('/stats/now', liveApi(answer));
    const row = await surfaceOf('app');
    expect(row.dataset['level']).toBe('waiting');
    for (const key of ['rate', 'p50', 'p95', 'errors']) expect(figure(row, key).textContent, key).toBe('—');
    expect((await surfaceOf('admin')).textContent).toContain('—');
    const card = await cardOf('System health');
    // Once in the card: in the API's row when only its figures are missing, else where the card says it for everything.
    expect(within(card).getAllByText('Waiting for the background service')).toHaveLength(1);
    expect(within(row).queryByText('Waiting for the background service') !== null).toBe(rowSaysIt);
    expect(within(card).queryByRole('button', { name: 'Last hour' })).toBeNull();
  });

  it('opens the last hour: a column a minute of the 95 % time, minutes with server errors marked (not by colour alone), its table and CSV', async () => {
    const user = userEvent.setup();
    vi.mocked(saveBlob).mockClear();
    renderPanel('/stats/now', liveApi());
    const card = await cardOf('System health');
    const toggle = within(card).getByRole('button', { name: 'Last hour' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    // It names what it opens only while that is there.
    expect(toggle.hasAttribute('aria-controls')).toBe(false);
    await user.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById(toggle.getAttribute('aria-controls')!)).not.toBeNull();
    const chart = within(card).getByRole('img', { name: CHART });
    expect(chart.getAttribute('dir')).toBe('ltr');
    // 60 minutes, one without a request (no column).
    expect(chart.querySelectorAll('[data-minute]')).toHaveLength(59);
    const marked = [...chart.querySelectorAll('[data-marked]')];
    expect(marked.map((column) => column.getAttribute('data-minute'))).toEqual(['2026-11-27T09:56:00.000Z']);
    expect(marked[0]!.querySelector('[data-mark]')).not.toBeNull();
    expect(within(card).getByText('Minute with server errors')).toBeTruthy();

    // The keyboard reads a minute.
    chart.focus();
    await user.keyboard('{End}');
    const tip = document.getElementById(chart.getAttribute('aria-describedby')!)!;
    expect(within(tip).getByText(formatTime('2026-11-27T09:58:00.000Z', 'en'))).toBeTruthy();
    expect(within(tip).getByText('239 ms')).toBeTruthy();
    expect(within(tip).getByText('659')).toBeTruthy();
    // A minute whose 95 % time is over 10 s.
    await user.keyboard('{Home}{ArrowRight>20/}');
    expect(within(tip).getByText(formatTime('2026-11-27T09:19:00.000Z', 'en'))).toBeTruthy();
    expect(within(tip).getByText('over 10 sec')).toBeTruthy();

    const tableToggle = within(card).getByRole('button', { name: 'Show table' });
    expect(tableToggle.hasAttribute('aria-controls')).toBe(false);
    await user.click(tableToggle);
    expect(document.getElementById(tableToggle.getAttribute('aria-controls')!)).not.toBeNull();
    const table = within(card).getByRole('table', { name: CHART });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(61);
    expect(within(rows[0]!).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['Minute', 'Requests', '95% under', 'Server errors']);
    expect(within(rows[1]!).getAllByRole('cell').map((cell) => cell.textContent)).toEqual([formatTime('2026-11-27T08:59:00.000Z', 'en'), '600', '180 ms', '0']);
    expect(within(rows[11]!).getAllByRole('cell').map((cell) => cell.textContent)).toEqual([formatTime('2026-11-27T09:09:00.000Z', 'en'), '0', '—', '0']);
    expect(within(rows[21]!).getAllByRole('cell').map((cell) => cell.textContent)).toEqual([formatTime('2026-11-27T09:19:00.000Z', 'en'), '620', 'over 10 sec', '0']);

    await user.click(within(card).getByRole('button', { name: 'Download CSV' }));
    expect(saveBlob).toHaveBeenCalledTimes(1);
    const [blob, name] = vi.mocked(saveBlob).mock.calls[0]!;
    expect(name).toBe('api-app-20261127T0859Z-20261127T0958Z.csv');
    const lines = new TextDecoder().decode(new Uint8Array(await blob.arrayBuffer()).slice(3)).split('\r\n');
    expect(lines[0]).toBe('Minute,Requests,95% under,Server errors');
    expect(lines[1]).toBe('2026-11-27T08:59:00.000Z,600,180,0');
    expect(lines[11]).toBe('2026-11-27T09:09:00.000Z,0,,0');
    // Over 10 s: the words, not the floor as a figure.
    expect(lines[21]).toBe('2026-11-27T09:19:00.000Z,620,over 10 sec,0');
    expect(lines[58]).toBe('2026-11-27T09:56:00.000Z,657,237,3');

    // The panel's minutes.
    await user.click(within(card).getByRole('radio', { name: 'Panel' }));
    const panelChart = within(card).getByRole('img', { name: 'Panel: the time 95% of requests stay under, a column a minute over the last hour' });
    expect(panelChart.querySelectorAll('[data-marked]')).toHaveLength(0);
  });

  it('writes the figures in Persian digits in Persian, and a minute over 10 s in its words', async () => {
    const user = userEvent.setup();
    renderPanel('/stats/now', liveApi(), { locale: 'fa' });
    const row = await surfaceOf('app', messages.fa['dashboard.health.title']);
    expect(figure(row, 'rate').textContent).toBe('۶۲۰');
    expect(figure(row, 'p50').textContent).not.toMatch(/[0-9]/);
    expect(figure(row, 'errors').textContent).toBe(new Intl.NumberFormat('fa', { style: 'percent', minimumFractionDigits: 1 }).format(0.001));
    expect(within(row).getByText(messages.fa['dashboard.api.state.ok'])).toBeTruthy();
    const card = await cardOf(messages.fa['dashboard.health.title']);
    const toggle = within(card).getByRole('button', { name: messages.fa['dashboard.api.lastHour'] });
    await user.click(toggle);
    const hour = document.getElementById(toggle.getAttribute('aria-controls')!)!;
    await user.click(within(hour).getByRole('button', { name: messages.fa['stats.table.show'] }));
    const rows = within(within(hour).getByRole('table')).getAllByRole('row');
    const over = messages.fa['dashboard.api.over'].replace('{value}', formatMs(10_000, 'fa'));
    expect(within(rows[21]!).getAllByRole('cell')[2]!.textContent).toBe(over);
    expect(over).toMatch(/^بیش از ۱۰ /);
  });
});

describe('the panel’s home', () => {
  it('opens the first page the admin may open when the dashboard is not theirs', async () => {
    signInAs(adminWith(['users.read']));
    const { router } = renderPanel('/', fakeApi({ 'GET /v1/admin/users': () => ({ items: [], nextCursor: null }) }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/users'));
  });

  it('says there is no access when no page is theirs', async () => {
    signInAs(adminWith([]));
    renderPanel('/', fakeApi({}));
    expect(await screen.findByText('No access')).toBeTruthy();
  });
});

describe('the owner’s storage lines on the health card', () => {
  const storage = {
    alert: [{ id: 2, name: 'NAS backup', since: new Date(Date.now() - 9 * 86_400_000).toISOString() }],
    notices: [{ memberId: 3, name: 'deployment-old-3', code: 'moved' as const, at: new Date().toISOString(), count: 120 }],
    recent: [{ at: new Date().toISOString(), action: 'keys' as const, memberName: 'R2 mirror' }],
  };

  it('shows deletes waiting more than 7 days, a moved deployment store and the recent changes', async () => {
    renderPanel('/stats/now', liveApi(() => live({ storage })));
    const card = await cardOf('System health');
    const lines = within(card).getByText('Storage').closest<HTMLElement>('[data-slot="storage-health"]')!;
    const text = lines.textContent.replace(/[\u2066-\u2069]/g, '');
    expect(text).toContain('Deletes have waited more than 7 days on NAS backup.');
    expect(text).toContain('The deployment store changed; the old place may still hold 120 photos.');
    expect(within(lines).getByText('Recent storage changes')).toBeTruthy();
    expect(text).toContain("R2 mirror's keys changed");
  });

  it('has no storage lines when the server sends none (any session but the owner’s)', async () => {
    renderPanel('/stats/now', liveApi(() => live()));
    await cardOf('System health');
    expect(document.querySelector('[data-slot="storage-health"]')).toBeNull();
  });
});

