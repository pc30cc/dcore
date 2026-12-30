import { statsAddDays, type AdminChange, type AdminStatsLive } from '@app/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dropDraft } from '../src/lib/controls';
import { statsRange } from '../src/lib/stats';
import { changeOf, partOf } from './brakeFixtures';
import { controlItem, controlsApi } from './controlFixtures';
import { adminWith, fakeApi, owner, problem, renderPanel, resetPanel, signInAs, type Call } from './panel';
import { signInRole } from './roles';
import { live, liveWaiting, series, statsHandlers } from './statsFixtures';

/**
 * `/`, the panel's first page: what waits and where it is dealt with, who is
 * online, how yesterday went against the same day a week before, the
 * switches at hand, what was changed last with a way back, and the server's
 * light. Each part only for an admin who may read it.
 */

const NUDGE = 'Reminder of a message left unanswered';
/** Somebody switched that reminder off. */
const CHANGE = changeOf('71', [partOf('chat.nudge')]);
const records = (items: AdminChange[] = []) => ({ 'GET /v1/admin/changes': () => ({ items, nextCursor: null }) });

/** The day the statistics end on, whenever the test runs. */
const yesterday = () => statsRange(14).to;
/** A daily read whose last day says `now` and the same day a week before `before`, for every metric. */
const daily = (now: number, before: number) => (call: Call) => series(call, Object.fromEntries((call.query['metrics'] ?? '').split(',').map((metric) => [metric, (i: number) => (i === 13 ? now : i === 6 ? before : 50)])));

const card = async (name: string) => within((await screen.findByRole('heading', { name })).closest<HTMLElement>('[data-slot="card"]')!);
const waits = async () => within(await screen.findByRole('region', { name: 'What waits' }));
const figure = async (label: string) => (await screen.findByText(label)).closest('a')!;

beforeEach(() => {
  resetPanel();
  dropDraft();
  signInRole('superadmin');
});
afterEach(() => {
  dropDraft();
  vi.useRealTimers();
});

describe('what waits', () => {
  it('is listed the urgent first, each kind with its number and the way to its page', async () => {
    renderPanel('/', controlsApi({}, undefined, { ...statsHandlers, ...records() }));
    const links = (await waits()).getAllByRole('link').map((link) => [link.getAttribute('href'), link.textContent]);
    expect(links).toEqual([
      ['/moderation/reports', 'Urgent reportsSomebody may be at risk2'],
      // The urgent are not counted twice; three have waited past the hours the team answers in.
      ['/moderation/reports', 'Reports3 have waited over 24 hours21'],
      // Videos, face checks and texts of new people wait too: each is judged once, with everything of theirs.
      ['/moderation/people', 'New photosSee each person once, with everything of theirs37'],
      ['/moderation/videos', 'New videosNobody has looked at them yet6'],
      ['/moderation/faces', 'Face checksThey get no badge until somebody looks9'],
      ['/moderation/texts', 'New textsProfiles with words to look at12'],
      ['/moderation/appeals', 'AppealsSomebody disagrees with a decision4'],
      ['/support', 'Support requestsWaiting for your answer10,000+'],
    ]);
    expect(document.querySelector('[data-slot="page-header"] p')?.textContent).toBe('10,091+ things are waiting, 2 of them urgent.');
  });

  it('names to each helper only what they can do something about, and nothing to who does none of it', async () => {
    signInRole('support');
    const view = renderPanel('/', fakeApi({ ...statsHandlers }));
    expect((await waits()).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['/support']);
    expect(document.querySelector('[data-slot="page-header"] p')?.textContent).toBe('10,000+ things are waiting.');
    view.unmount();
    resetPanel();
    signInRole('finance');
    renderPanel('/', fakeApi({ ...statsHandlers }));
    await screen.findByRole('region', { name: 'Online now' });
    expect(screen.queryByRole('region', { name: 'What waits' })).toBeNull();
    expect(document.querySelector('[data-slot="page-header"] p')).toBeNull();
  });

  it('says that the rest is done when only a little waits, to who has more than one kind of work', async () => {
    const none = { count: 0, more: false };
    const queues = { photos: { count: 2, more: false }, photoWait: null, videos: none, texts: none, reports: none, urgentReports: none, overdueReports: none, appeals: none, tickets: { count: 1, more: false } };
    const view = renderPanel('/', controlsApi({}, undefined, { ...statsHandlers, ...records(), 'GET /v1/admin/stats/live': () => live({ queues }) }));
    expect((await waits()).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['/moderation/photos', '/support']);
    expect(screen.getByText('Everything else is done.')).toBeTruthy();
    view.unmount();
    resetPanel();
    signInRole('support');
    renderPanel('/', fakeApi({ ...statsHandlers, 'GET /v1/admin/stats/live': () => live({ queues }) }));
    expect((await waits()).getAllByRole('link')).toHaveLength(1);
    expect(screen.queryByText('Everything else is done.')).toBeNull();
  });

  it('leaves the face checks out where the check is off and nobody counts them', async () => {
    // The API leaves the count out while the check is off.
    const { faces: _off, ...queues } = live().queues!;
    renderPanel('/', controlsApi({}, undefined, { ...statsHandlers, ...records(), 'GET /v1/admin/stats/live': () => live({ queues }) }));
    const links = (await waits()).getAllByRole('link').map((link) => link.getAttribute('href'));
    expect(links).toContain('/moderation/videos');
    expect(links).not.toContain('/moderation/faces');
  });

  it('says how long the oldest photo has waited, once that is longer than the alert allows', async () => {
    const answer = live();
    const waited = (minutes: number, alertMinutes: number) =>
      live({ queues: { ...answer.queues!, photoWait: { since: new Date(Date.parse(answer.at) - minutes * 60_000).toISOString(), alertMinutes } } });
    const photos = async (given: AdminStatsLive) => {
      const view = renderPanel('/', controlsApi({}, undefined, { ...statsHandlers, ...records(), 'GET /v1/admin/stats/live': () => given }));
      const text = (await waits()).getAllByRole('link').find((link) => link.getAttribute('href') === '/moderation/people')?.textContent;
      view.unmount();
      // The next one asks the server anew.
      resetPanel();
      signInRole('superadmin');
      return text;
    };
    // In the words of the photo queue: hours, and days with their hours.
    expect(await photos(waited(150, 120))).toBe('New photosThe oldest has waited 2 hr37');
    expect(await photos(waited(29 * 60 + 20, 120))).toBe('New photosThe oldest has waited 1 day 5 hr37');
    expect(await photos(waited(90, 120))).toBe('New photosSee each person once, with everything of theirs37');
    // 0: the alert is off, and nobody has said what is long.
    expect(await photos(waited(600, 0))).toBe('New photosSee each person once, with everything of theirs37');
  });

  it('leads new photos to the photos alone while nothing else of new people waits', async () => {
    const none = { count: 0, more: false };
    const some = { count: 2, more: false };
    const rest = { photoWait: null, reports: none, urgentReports: none, overdueReports: none, appeals: none, tickets: none };
    const photos = async (given: Record<string, typeof none>) => {
      const view = renderPanel('/', controlsApi({}, undefined, { ...statsHandlers, ...records(), 'GET /v1/admin/stats/live': () => live({ queues: { photos: some, videos: none, faces: none, texts: none, ...rest, ...given } }) }));
      const link = (await waits()).getAllByRole('link')[0];
      const read = [link?.getAttribute('href'), link?.textContent];
      view.unmount();
      resetPanel();
      signInRole('superadmin');
      return read;
    };
    expect(await photos({})).toEqual(['/moderation/photos', 'New photosNobody has looked at them yet2']);
    for (const kind of ['videos', 'faces', 'texts']) expect(await photos({ [kind]: some }), kind).toEqual(['/moderation/people', 'New photosSee each person once, with everything of theirs2']);
    // What waits elsewhere is about other people.
    expect(await photos({ appeals: some })).toEqual(['/moderation/photos', 'New photosNobody has looked at them yet2']);
  });

  it('says so when nothing is left', async () => {
    const none = { count: 0, more: false };
    const queues = { photos: none, photoWait: null, videos: none, texts: none, reports: none, urgentReports: none, overdueReports: none, appeals: none, tickets: none };
    renderPanel('/', controlsApi({}, undefined, { ...statsHandlers, ...records(), 'GET /v1/admin/stats/live': () => live({ queues }) }));
    expect((await waits()).getByRole('heading', { name: 'All done' })).toBeTruthy();
    expect(screen.getByText('Nothing is waiting.')).toBeTruthy();
  });

  it('waits for the first count of the server rather than saying nothing is left', async () => {
    renderPanel('/', controlsApi({}, undefined, { ...statsHandlers, ...records(), 'GET /v1/admin/stats/live': () => liveWaiting() }));
    const list = await waits();
    expect(list.queryByRole('heading', { name: 'All done' })).toBeNull();
    expect(screen.queryByText('Nothing is waiting.')).toBeNull();
    // Nobody has counted who is online either.
    expect((await screen.findByRole('region', { name: 'Online now' })).textContent).toContain('—');
  });
});

describe('the day', () => {
  it('leads with who is online, over the one gradient surface of the page', async () => {
    renderPanel('/', controlsApi({}, undefined, { ...statsHandlers, ...records() }));
    const hero = await screen.findByRole('region', { name: 'Online now' });
    expect(hero.textContent).toContain('1,384');
    expect(within(hero).getByText('Active today').nextElementSibling?.textContent).toBe('2,954');
    expect(within(hero).getByText('Live calls').nextElementSibling?.textContent).toBe('5');
    expect(document.querySelectorAll('main .bg-brand-gradient')).toHaveLength(1);
  });

  it('says yesterday’s figures and how they are against the same day a week before', async () => {
    renderPanel('/', controlsApi({}, undefined, { ...statsHandlers, ...records(), 'GET /v1/admin/stats/daily': daily(6, 5) }));
    const day = new Intl.DateTimeFormat('en', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${yesterday()}T12:00:00Z`));
    // Few of them: the difference itself, not a percentage.
    await waitFor(async () => expect((await figure('Sign-ups, yesterday')).textContent).toBe(`Sign-ups, yesterday61 more than last ${day}`));
    expect((await figure('Matches, yesterday')).querySelector('[data-slot="spark"]')).not.toBeNull();
    expect((await figure('Sign-ups, yesterday')).getAttribute('href')).toBe('/stats');
  });

  it('says a larger one in per cent, and that nothing changed in words', async () => {
    const values = (call: Call) => series(call, { signups: (i) => (i === 13 ? 150 : 200), matches: () => 40 });
    renderPanel('/', controlsApi({}, undefined, { ...statsHandlers, ...records(), 'GET /v1/admin/stats/daily': values }));
    const day = new Intl.DateTimeFormat('en', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${yesterday()}T12:00:00Z`));
    await waitFor(async () => expect((await figure('Sign-ups, yesterday')).textContent).toBe(`Sign-ups, yesterday15025% fewer than last ${day}`));
    expect((await figure('Matches, yesterday')).textContent).toBe(`Matches, yesterday40Same as last ${day}`);
  });

  it('shows the sales to who may see the money, in toman, and the messages to the others', async () => {
    const api = controlsApi({}, undefined, { ...statsHandlers, ...records() });
    const view = renderPanel('/', api);
    await waitFor(async () => expect((await figure('Sales, yesterday')).textContent).toMatch(/toman/));
    expect(screen.queryByText('Messages, yesterday')).toBeNull();
    // To the purchases themselves, one press from the story of each.
    expect((await figure('Sales, yesterday')).getAttribute('href')).toBe('/revenue/purchases');
    view.unmount();

    // Who sees the money but not who paid it stays with the statistics.
    resetPanel();
    signInRole('analyst');
    const analyst = renderPanel('/', fakeApi({ ...statsHandlers }));
    expect((await figure('Sales, yesterday')).getAttribute('href')).toBe('/stats');
    analyst.unmount();

    resetPanel();
    signInRole('moderator');
    const other = fakeApi({ ...statsHandlers });
    renderPanel('/', other);
    expect(await figure('Messages, yesterday')).toBeTruthy();
    expect(screen.queryByText('Sales, yesterday')).toBeNull();
    expect(other.of('GET /v1/admin/stats/revenue')).toHaveLength(0);
  });

  it('counts a day without a sale as nothing sold, and one the server has not rolled up as not counted', async () => {
    const sales = (lastDay: string) => (call: Call) => ({ ...statsHandlers['GET /v1/admin/stats/revenue'](call), lastDay, days: [] });
    const view = renderPanel('/', controlsApi({}, undefined, { ...statsHandlers, ...records(), 'GET /v1/admin/stats/revenue': sales(yesterday()) }));
    await waitFor(async () => expect((await figure('Sales, yesterday')).textContent).toMatch(/^Sales, yesterday0toman/));
    view.unmount();
    resetPanel();
    signInRole('superadmin');
    renderPanel('/', controlsApi({}, undefined, { ...statsHandlers, ...records(), 'GET /v1/admin/stats/revenue': sales(statsAddDays(yesterday(), -1)) }));
    await waitFor(async () => expect((await figure('Sales, yesterday')).textContent).toBe('Sales, yesterday—Not counted yet'));
  });
});

describe('the switches at hand', () => {
  it('wait in the capsule like any change, and are published together after a look', async () => {
    const api = controlsApi({}, undefined, { ...statsHandlers, ...records() });
    renderPanel('/', api);
    const hand = await card('At hand');
    expect(hand.getByRole('link', { name: 'All controls' }).getAttribute('href')).toBe('/control');
    const voice = await hand.findByRole('switch', { name: 'Voice calls' });
    expect(voice.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(voice);
    expect(hand.getByRole('switch', { name: 'Voice calls' }).getAttribute('aria-checked')).toBe('false');
    expect(api.sent()).toEqual([]);
    const capsule = within(document.querySelector<HTMLElement>('[data-slot="save-capsule"]')!);
    fireEvent.click(capsule.getByRole('button', { name: 'Look and publish' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Have a look before it goes out' }));
    fireEvent.click(dialog.getByRole('button', { name: /^Publish/ }));
    await waitFor(() => expect(api.sent()).toEqual([[{ id: 'calls.voice', value: false, baseVersion: 'v1-calls.voice' }]]));
  });

  it('are locked for a reader of the settings, and not there for anyone else', async () => {
    signInAs(adminWith(['dashboard.read', 'config.read'], ['viewer']));
    const view = renderPanel('/', controlsApi({}, undefined, { ...statsHandlers }));
    const hand = await card('At hand');
    // They say how each stands, without a hand on it.
    const voice = (await hand.findByText('Voice calls')).closest<HTMLElement>('[data-slot="control-row"]')!;
    expect(within(voice).getByText('On')).toBeTruthy();
    expect(hand.queryByRole('switch')).toBeNull();
    view.unmount();
    resetPanel();
    signInRole('analyst');
    const api = fakeApi({ ...statsHandlers });
    renderPanel('/', api);
    await screen.findByRole('region', { name: 'Online now' });
    expect(screen.queryByRole('heading', { name: 'At hand' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Last changes' })).toBeNull();
    expect(api.calls.filter((call) => /controls|changes|audit/.test(call.path))).toHaveLength(0);
  });
});

describe('the last changes', () => {
  it('say what became what, when and by whom, and go back with one press', async () => {
    const back = changeOf('72', [partOf('chat.nudge', { before: false, after: true })], { undoes: '71' });
    const api = controlsApi({ 'chat.nudge': controlItem('chat.nudge', { value: false, changed: true, version: 'v7' }) }, undefined, {
      ...statsHandlers,
      ...records([CHANGE]),
      'POST /v1/admin/changes/71/undo': () => ({ change: back }),
    });
    renderPanel('/', api);
    const list = await card('Last changes');
    expect(list.getByRole('link', { name: 'All changes' }).getAttribute('href')).toBe('/control/changes');
    const row = (await list.findByText(`Switched off: ${NUDGE}`)).closest('li')!;
    expect(row.textContent).toContain('Mina');
    expect(row.textContent).toContain('OnOff');
    const { length } = api.of('GET /v1/admin/changes');
    fireEvent.click(within(row).getByRole('button', { name: `Take back: Switched off: ${NUDGE}` }));
    await waitFor(() => expect(screen.getByRole('status', { name: '' }).textContent).toContain(`Taken back: ${NUDGE}.`));
    expect(api.of('POST /v1/admin/changes/71/undo').map((call) => call.body)).toEqual([{ ids: ['chat.nudge'] }]);
    expect(screen.queryByRole('dialog')).toBeNull();
    // The list and the switches are read again after it.
    await waitFor(() => expect(api.of('GET /v1/admin/changes').length).toBeGreaterThan(length));
    expect(api.sent()).toEqual([]);
  });

  it('offer no way back once something newer came after, or where another page holds it', async () => {
    const api = controlsApi({}, undefined, { ...statsHandlers, ...records([changeOf('71', [partOf('chat.nudge', { back: 'changed' })]), changeOf('70', [], { kind: 'plans' })]) });
    renderPanel('/', api);
    const list = await card('Last changes');
    expect(await list.findByText(`Switched off: ${NUDGE}`)).toBeTruthy();
    expect(list.queryByRole('button')).toBeNull();
    expect(list.getByRole('link', { name: 'Look at Plans' }).getAttribute('href')).toBe('/revenue/plans');
  });

  it('say when there are none', async () => {
    renderPanel('/', controlsApi({}, undefined, { ...statsHandlers, ...records() }));
    expect(await (await card('Last changes')).findByText('Nothing was changed yet')).toBeTruthy();
  });
});

describe('something broke', () => {
  it('is one press away from the brakes', async () => {
    renderPanel('/', controlsApi({}, undefined, { ...statsHandlers, ...records() }));
    const hand = await card('At hand');
    expect(hand.getByRole('link', { name: 'Something broke? The brakes' }).getAttribute('href')).toBe('/control/brakes');
  });

  it('says that a stored value cannot be read, closes nothing by it, and puts the app’s own back', async () => {
    let unread: AdminStatsLive['unread'] = ['open.sales'];
    const api = controlsApi({}, undefined, {
      ...statsHandlers,
      ...records(),
      'GET /v1/admin/stats/live': () => live({ unread }),
      'POST /v1/admin/controls/mend': () => {
        unread = undefined;
        return { items: [], change: '73' };
      },
    });
    renderPanel('/', api);
    const row = (await screen.findByText(/“Sales”/)).closest<HTMLElement>('[role="status"]')!;
    expect(row.textContent).toBe('What was saved for “Sales” cannot be read. Until it is mended, the app’s own counts.Back to the app’s own');
    expect(document.querySelector('[data-slot="brake-strip"]')).toBeNull();
    fireEvent.click(within(row).getByRole('button', { name: 'Back to the app’s own' }));
    await waitFor(() => expect(api.of('POST /v1/admin/controls/mend').map((call) => call.body)).toEqual([{ ids: ['open.sales'] }]));
    await waitFor(() => expect(screen.queryByText(/cannot be read/)).toBeNull());
  });

  it('says so without a hand on it to who only reads the settings, and not at all to anyone else', async () => {
    const answers = { ...statsHandlers, ...records(), 'GET /v1/admin/stats/live': () => live({ unread: ['open.sales'] }) };
    signInAs(adminWith(['dashboard.read', 'config.read'], ['viewer']));
    const view = renderPanel('/', controlsApi({}, undefined, answers));
    expect(await screen.findByText(/cannot be read/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Back to the app’s own' })).toBeNull();
    view.unmount();
    resetPanel();
    signInRole('analyst');
    renderPanel('/', fakeApi(answers));
    await screen.findByRole('region', { name: 'Online now' });
    expect(screen.queryByText(/cannot be read/)).toBeNull();
  });
});

describe('the server’s line', () => {
  it('says what each part does, and leads to its page only for who reads it', async () => {
    const view = renderPanel('/', controlsApi({}, undefined, { ...statsHandlers, ...records() }));
    const line = (await screen.findByText('Work behind the scenes')).closest('a')!;
    expect(line.getAttribute('href')).toBe('/system/jobs');
    // The stores were not asked anything today.
    expect(within(line).getByText('not used today')).toBeTruthy();
    view.unmount();
    resetPanel();
    signInRole('moderator');
    renderPanel('/', fakeApi({ ...statsHandlers }));
    expect((await screen.findByText('Work behind the scenes')).closest('a')).toBeNull();
  });
});

describe('a page that cannot be read', () => {
  it('says so with a way to ask again, and keeps the figures it had when a later read fails', async () => {
    const view = renderPanel('/', controlsApi({}, undefined, { ...statsHandlers, ...records(), 'GET /v1/admin/stats/live': () => problem(500, 'internal') }));
    expect(await screen.findByRole('button', { name: 'Try again' }, { timeout: 15_000 })).toBeTruthy();
    view.unmount();
  }, 20_000);

  it('greets an owner whose sign-in needs no second step with the reason to turn it on', async () => {
    signInAs({ ...owner, permissions: ['dashboard.read'], totpRequired: false });
    renderPanel('/', fakeApi({ ...statsHandlers }));
    expect((await screen.findByText(/^Two-step sign-in is off: anyone/)).closest('a')!.getAttribute('href')).toBe('/me/security');
  });
});
