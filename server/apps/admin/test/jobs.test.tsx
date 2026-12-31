import { alertKinds, backupOnlyHere, expandGrants, type AdminBackupRun, type AdminSystemAlerts, type AdminSystemBackups, type AdminSystemHealth } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { messages } from '../src/i18n/messages';
import { formatDateTime, formatTime, unbreakable } from '../src/lib/format';
import { formatBytes, formatPeriodLength, formatShortSpan, localMinuteOf } from '../src/lib/system';
import { adminWith, fakeApi, isolatedIn, problem, renderPanel, resetPanel, signInAs, wholeText, type Call } from './panel';
import { alerts, alertsNotSetUp, backups, deadLetter, health, news, partitions, queues, run, streams, task } from './systemFixtures';

/**
 * `/system/jobs` (`system.read`): health, how the phones get their pushes,
 * saving queues and their failed
 * entries, job queues and their failed groups, scheduled tasks and Run now,
 * partitions, backups, alerts; each card read on its own; actions with
 * `system.write` only; nothing that names a person.
 */

const OWNER = adminWith(expandGrants(['*']), ['superadmin']);

beforeEach(() => {
  resetPanel();
  signInAs(OWNER);
});

function api(handlers: Record<string, (call: Call) => unknown> = {}) {
  return fakeApi({
    'GET /v1/admin/system/health': () => health(),
    'GET /v1/admin/system/queues': () => queues(),
    'GET /v1/admin/system/streams': () => streams(),
    'GET /v1/admin/system/partitions': () => partitions(),
    'GET /v1/admin/system/backups': () => backups(),
    'GET /v1/admin/system/alerts': () => alerts(),
    'GET /v1/admin/system/news': () => news(),
    'GET /v1/admin/system/streams/like/dead-letters': (call) =>
      call.query['cursor']
        ? { items: [deadLetter('1764320000000-0', { reason: 'malformed', kind: null })], nextCursor: null }
        : { items: [deadLetter('1764323000000-0'), deadLetter('1764322000000-1', { kind: 'superlike', deliveries: 3, reason: 'deliveries' })], nextCursor: 'next' },
    ...handlers,
  });
}

/** A row's cell under the column named `column` (the phone's copies of the figures sit in the first cell). */
function cellOf(row: HTMLElement, column: string): HTMLElement {
  const table = row.closest('table')!;
  const index = [...table.querySelectorAll('thead th')].findIndex((th) => th.textContent === column);
  expect(index, column).toBeGreaterThanOrEqual(0);
  return row.querySelectorAll('td')[index] as HTMLElement;
}

/** A card of the page by its title, once its read has answered (or failed). */
async function card(title: string, { loaded = true } = {}) {
  const heading = await screen.findByRole('heading', { level: 2, name: title });
  const section = heading.closest('section')!;
  if (loaded) await waitFor(() => expect(section.querySelector('[aria-busy="true"]')).toBeNull());
  return within(section);
}

describe('the jobs page', () => {
  it('shows the database, both Valkeys with their memory, the job runner and the processes with their settings versions', async () => {
    renderPanel('/system/jobs', api());
    expect(await screen.findByRole('heading', { level: 1, name: 'Jobs and health' })).toBeTruthy();
    const h = await card('Health');
    expect(await h.findByText('Database')).toBeTruthy();
    expect(h.getAllByText('Up').length).toBeGreaterThanOrEqual(3);
    // kv-core at 75 %: amber; the cache at 25 %.
    expect(h.getByText('75%').className).toContain('text-warning');
    expect(h.getByText('25%').className).toContain('text-muted-foreground');
    expect(h.getByText('3 GB of 4 GB')).toBeTruthy();
    expect(h.getByText(/^Last beat /)).toBeTruthy();
    // Workers and servers, by name, the maintenance one marked; the one on an older settings version marked behind.
    expect(h.getByText('worker-a')).toBeTruthy();
    expect(h.getAllByText('Maintenance')[0]!.closest('[data-slot="badge"]')?.className).toContain('bg-secondary');
    expect(h.getAllByText('Settings 41', { exact: false })).toHaveLength(2);
    expect(h.getAllByText('Behind on settings')).toHaveLength(2);
    expect(h.getByText('This one')).toBeTruthy();
    expect(h.getByText('Roles not loaded')).toBeTruthy();
  });

  it('keeps the processes\' seen and start times and a failed group\'s phone-line date-time whole on one line', async () => {
    const user = userEvent.setup();
    renderPanel('/system/jobs', api());
    const h = await card('Health');
    await h.findByText('worker-a');
    const since = unbreakable(formatDateTime('2026-11-27T08:00:00.000Z', 'en'));
    const seen = unbreakable(formatTime('2026-11-28T09:59:50.000Z', 'en'));
    expect(since).not.toContain(' ');
    const facts = h.getAllByText((_, el) => el?.tagName === 'SPAN' && (el.textContent ?? '').startsWith('Seen ') && el.children.length === 0);
    expect(facts.some((el) => el.textContent === `Seen ${seen} · Since ${since}`), facts.map((el) => el.textContent).join(' | ')).toBe(true);
    // Below sm the failed group's newest time sits under its name; it too is unbroken.
    const q = await card('Job queues');
    await user.click(q.getByRole('button', { name: 'Failed jobs of Photos' }));
    const newest = unbreakable(formatDateTime('2026-11-28T09:40:00.000Z', 'en'));
    expect(newest).not.toContain(' ');
    // A function matcher reads the raw text: the default one folds U+00A0 into a space.
    expect(q.getAllByText((_, el) => el?.tagName === 'SPAN' && el.className.includes('sm:hidden') && el.textContent === newest)).toHaveLength(1);
  });

  it('says so in red when nothing runs: no worker, no beat, Valkey down, memory near full', async () => {
    const down: AdminSystemHealth = health({
      heartbeat: null,
      workers: [],
      apis: [],
      valkey: [
        { name: 'core', status: 'up', latencyMs: 1, sharedWithCore: false, usedBytes: 95, maxBytes: 100, policy: 'noeviction' },
        { name: 'cache', status: 'down', latencyMs: 3, sharedWithCore: false, usedBytes: null, maxBytes: null, policy: null },
      ],
    });
    renderPanel('/system/jobs', api({ 'GET /v1/admin/system/health': () => down }));
    const h = await card('Health');
    expect((await h.findByText('No beat')).className).toContain('text-destructive');
    expect(h.getByText('None running').className).toContain('text-destructive');
    expect(h.getByText('None reporting')).toBeTruthy();
    expect(h.getByText('Down').className).toContain('text-destructive');
    expect(h.getByText('95%').className).toContain('text-destructive');
  });

  it('names a cache that is the core itself, and a Valkey without a memory limit', async () => {
    const shared = health({
      valkey: [
        { name: 'core', status: 'up', latencyMs: 1, sharedWithCore: false, usedBytes: 2048, maxBytes: null, policy: 'noeviction' },
        { name: 'cache', status: 'up', latencyMs: 1, sharedWithCore: true, usedBytes: 2048, maxBytes: null, policy: 'noeviction' },
      ],
    });
    renderPanel('/system/jobs', api({ 'GET /v1/admin/system/health': () => shared }));
    const h = await card('Health');
    expect(await h.findByText('Same server as the core')).toBeTruthy();
    expect(h.getByText(wholeText('2 kB · No memory limit'))).toBeTruthy();
  });

  it('shows the day\'s GIF searches against the cap, the cap reached in amber, and the switch off', async () => {
    let view = renderPanel('/system/jobs', api({ 'GET /v1/admin/system/health': () => health({ gif: { day: '2026-11-28', calls: 1_234, cap: 20_000, enabled: true } }) }));
    let h = await card('Health');
    expect(await h.findByText('GIF searches today')).toBeTruthy();
    expect(h.getByText('1,234 of 20,000')).toBeTruthy();
    expect(h.queryByText('Cap reached')).toBeNull();
    view.unmount();
    resetPanel();
    signInAs(OWNER);
    view = renderPanel('/system/jobs', api({ 'GET /v1/admin/system/health': () => health({ gif: { day: '2026-11-28', calls: 500, cap: 500, enabled: true } }) }));
    h = await card('Health');
    expect((await h.findByText('Cap reached')).closest('[data-slot="badge"]')?.className).toContain('warning');
    view.unmount();
    resetPanel();
    signInAs(OWNER);
    view = renderPanel('/system/jobs', api({ 'GET /v1/admin/system/health': () => health({ gif: { day: '2026-11-28', calls: null, cap: 20_000, enabled: false } }) }));
    h = await card('Health');
    expect(await h.findByText('Count not available')).toBeTruthy();
    expect(h.getByText('Off')).toBeTruthy();
    view.unmount();
    resetPanel();
    signInAs(OWNER);
    // An API without the count: no tile.
    renderPanel('/system/jobs', api());
    h = await card('Health');
    await h.findByText('Database');
    expect(h.queryByText('GIF searches today')).toBeNull();
  });

  it('reads the GIF searches in Persian digits', async () => {
    renderPanel('/system/jobs', api({ 'GET /v1/admin/system/health': () => health({ gif: { day: '2026-11-28', calls: 1_234, cap: 20_000, enabled: true } }) }), { locale: 'fa' });
    expect(await screen.findByText('جستجوهای گیف امروز')).toBeTruthy();
    expect(screen.getByText('۱٬۲۳۴ از ۲۰٬۰۰۰')).toBeTruthy();
  });

  it('shows the saving queues with their delay, amber past a minute, and failed entries in red', async () => {
    renderPanel('/system/jobs', api({ 'GET /v1/admin/system/streams': () => streams({ match: { group: false } }) }));
    const s = await card('Saving queues');
    const msg = s.getByRole('row', { name: /Messages/ });
    // The larger of the oldest pending entry and the watermark: 90 s.
    expect(within(msg).getAllByText('2 min').some((cell) => cell.className.includes('text-warning'))).toBe(true);
    const likes = s.getByRole('row', { name: /Likes/ });
    expect(within(likes).getByText('2').className).toContain('text-destructive');
    expect(within(likes).getByRole<HTMLButtonElement>('button', { name: 'View failed entries of Likes' }).disabled).toBe(false);
    expect(within(msg).getByRole<HTMLButtonElement>('button', { name: 'View failed entries of Messages' }).disabled).toBe(true);
    expect(within(s.getByRole('row', { name: /Matches/ })).getByText('No reader yet')).toBeTruthy();
  });

  it('shows under In queue what waits to be saved, and the entries a stream keeps after saving them apart', async () => {
    renderPanel(
      '/system/jobs',
      api({
        'GET /v1/admin/system/streams': () =>
          streams({
            // The live case: ten matches saved and kept until a trim, nothing waiting.
            match: { length: 10, pending: 0, undelivered: 0 },
            // Two being saved and five not delivered yet.
            like: { length: 120, pending: 2, undelivered: 5 },
            // No reader group: what waits is unknown.
            msg: { length: 900, pending: 0, undelivered: null, group: false },
          }),
      }),
    );
    const s = await card('Saving queues');
    const matches = s.getByRole('row', { name: /Matches/ });
    expect(cellOf(matches, 'In queue').textContent).toBe('0');
    expect(cellOf(matches, 'Kept entries').textContent).toBe('10');
    const likes = s.getByRole('row', { name: /Likes/ });
    expect(cellOf(likes, 'In queue').textContent).toBe('7');
    expect(cellOf(likes, 'Being saved').textContent).toBe('2');
    expect(cellOf(likes, 'Kept entries').textContent).toBe('120');
    const msg = s.getByRole('row', { name: /Messages/ });
    expect(cellOf(msg, 'In queue').textContent).toBe('—');
    expect(cellOf(msg, 'Kept entries').textContent).toBe('900');
    // On a phone, under the stream's name: what waits, never the kept entries.
    expect(within(cellOf(matches, 'Queue')).getByText(wholeText('In queue 0'))).toBeTruthy();
    expect(within(cellOf(matches, 'Queue')).queryByText(/Kept entries/)).toBeNull();
    // A secondary figure, shown only where the table fits it (from xl); a table wider than its card scrolls inside it.
    const kept = s.getByRole('columnheader', { name: 'Kept entries' });
    expect(kept.className).toContain('xl:table-cell');
    expect(kept.className).not.toContain('md:table-cell');
    expect(cellOf(matches, 'Kept entries').className).toContain('xl:table-cell');
    // Each card's table is flush with its card and scrolls inside it (the wrapper may shrink below the table's width).
    const containers = [...document.querySelectorAll('section [data-slot="card"] [data-slot="table-container"]')];
    expect(containers.length).toBeGreaterThanOrEqual(3);
    for (const container of containers) {
      expect(container.className.split(' ')).toContain('overflow-x-auto');
      expect(container.parentElement!.className.split(' ')).toContain('min-w-0');
    }
  });

  it('lists failed entries without people or conversations, pages them, and deletes the ticked ones', async () => {
    const fake = api({ 'POST /v1/admin/system/dead-letters/delete': () => ({ deleted: 1, sideEffects: 'done' }) });
    const user = userEvent.setup();
    renderPanel('/system/jobs', fake);
    const s = await card('Saving queues');
    await user.click(s.getByRole('button', { name: 'View failed entries of Likes' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Failed entries: Likes' }));
    expect(await dialog.findByText('Refused by the database')).toBeTruthy();
    expect(dialog.getByText('Super like')).toBeTruthy();
    expect(dialog.getByText('Too many tries')).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Load more' }));
    expect(await dialog.findByText('Malformed')).toBeTruthy();
    expect(fake.of('GET /v1/admin/system/streams/like/dead-letters').at(-1)?.query['cursor']).toBe('next');
    // Delete is off until something is ticked.
    expect(dialog.getByRole<HTMLButtonElement>('button', { name: 'Delete selected (0)' }).disabled).toBe(true);
    const boxes = dialog.getAllByRole('checkbox', { name: /^Select the entry of / });
    await user.click(boxes[1]!);
    await user.click(dialog.getByRole('button', { name: 'Delete selected (1)' }));
    const confirm = within(await screen.findByRole('alertdialog'));
    expect(confirm.getByText('Delete 1 failed entry?')).toBeTruthy();
    await user.click(confirm.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/system/dead-letters/delete')).toHaveLength(1));
    expect(fake.of('POST /v1/admin/system/dead-letters/delete')[0]!.body).toEqual({ stream: 'like', ids: ['1764322000000-1'] });
    expect(await screen.findByText('1 deleted.')).toBeTruthy();
    // The list and the streams are read again.
    await waitFor(() => expect(fake.of('GET /v1/admin/system/streams').length).toBeGreaterThanOrEqual(2));
  });

  it('deletes all failed entries, up to the newest one shown, naming how many', async () => {
    const fake = api({ 'POST /v1/admin/system/dead-letters/delete': () => ({ deleted: 2, sideEffects: 'done' }) });
    const user = userEvent.setup();
    renderPanel('/system/jobs', fake);
    const s = await card('Saving queues');
    await user.click(s.getByRole('button', { name: 'View failed entries of Likes' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(await dialog.findByRole('button', { name: 'Delete all' }));
    const confirm = within(await screen.findByRole('alertdialog'));
    expect(confirm.getByText('Delete all 2 failed entries of Likes?')).toBeTruthy();
    await user.click(confirm.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/system/dead-letters/delete')[0]?.body).toEqual({ stream: 'like', upTo: '1764323000000-0' }));
    expect(await screen.findByText('2 deleted.')).toBeTruthy();
  });

  it('ticks at most 500 entries, the most one delete takes', async () => {
    const many = Array.from({ length: 520 }, (_, i) => deadLetter(`${1764323000000 - i * 1000}-0`));
    const fake = api({
      'GET /v1/admin/system/streams': () => streams({ like: { dead: 520 } }),
      'GET /v1/admin/system/streams/like/dead-letters': () => ({ items: many, nextCursor: null }),
      'POST /v1/admin/system/dead-letters/delete': () => ({ deleted: 500, sideEffects: 'done' }),
    });
    const user = userEvent.setup();
    renderPanel('/system/jobs', fake);
    await user.click((await card('Saving queues')).getByRole('button', { name: 'View failed entries of Likes' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(await dialog.findByRole('checkbox', { name: 'Select all shown' }));
    expect(dialog.getByRole('button', { name: 'Delete selected (500)' })).toBeTruthy();
    const boxes = dialog.getAllByRole<HTMLInputElement>('checkbox', { name: /^Select the entry of / });
    expect(boxes.filter((box) => box.checked)).toHaveLength(500);
    expect(boxes.slice(500).every((box) => box.disabled && !box.checked)).toBe(true);
    await user.click(dialog.getByRole('button', { name: 'Delete selected (500)' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect((fake.of('POST /v1/admin/system/dead-letters/delete')[0]?.body as { ids: string[] }).ids).toHaveLength(500));
  });

  it('says nothing was deleted when the delete failed after its record, and a page that failed to load under the list', async () => {
    const fake = api({
      'GET /v1/admin/system/streams/like/dead-letters': (call) =>
        call.query['cursor'] ? problem(503, 'service_unavailable', { detail: 'The job queues cannot be read right now.' }) : { items: [deadLetter('1764323000000-0')], nextCursor: 'next' },
      'POST /v1/admin/system/dead-letters/delete': () => ({ deleted: 0, sideEffects: 'failed' }),
    });
    const user = userEvent.setup();
    renderPanel('/system/jobs', fake);
    await user.click((await card('Saving queues')).getByRole('button', { name: 'View failed entries of Likes' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(await dialog.findByRole('button', { name: 'Load more' }));
    expect(await dialog.findByText('It could not be loaded')).toBeTruthy();
    expect(dialog.getByRole('button', { name: 'Try again' })).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Delete all' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('Nothing was deleted. Try again.')).toBeTruthy();
  });

  it('opens a queue to its failed groups: retry where a late run is harmless, remove anywhere, with the result worded', async () => {
    const fake = api({
      'POST /v1/admin/system/jobs/retry': () => ({ matched: 7, done: 6, more: false, sideEffects: 'done' }),
      'POST /v1/admin/system/jobs/remove': () => ({ matched: 200, done: 200, more: true, sideEffects: 'done' }),
    });
    const user = userEvent.setup();
    renderPanel('/system/jobs', fake);
    const q = await card('Job queues');
    // Maintenance is paused; a queue without failures has nothing to open.
    expect(within(q.getByRole('row', { name: /Maintenance/ })).getByText('Paused')).toBeTruthy();
    expect(q.queryByRole('button', { name: 'Failed jobs of System' })).toBeNull();
    await user.click(q.getByRole('button', { name: 'Failed jobs of Photos' }));
    expect(q.getByRole('button', { name: 'Failed jobs of Photos' }).getAttribute('aria-expanded')).toBe('true');
    await user.click(q.getByRole('button', { name: 'Retry Photo processing' }));
    const confirm = within(await screen.findByRole('alertdialog'));
    expect(confirm.getByText('Retry 7 failed “Photo processing” jobs?')).toBeTruthy();
    await user.click(confirm.getByRole('button', { name: 'Retry' }));
    // Bounded to the count named (every failed photo job was counted).
    await waitFor(() => expect(fake.of('POST /v1/admin/system/jobs/retry')[0]?.body).toEqual({ queue: 'photo', name: 'process', max: 7 }));
    expect(await screen.findByText('6 of 7 done.')).toBeTruthy();

    await user.click(q.getByRole('button', { name: 'Failed jobs of Push notifications' }));
    // Notifications are never run late: no Retry, a Remove.
    expect(q.queryByRole('button', { name: 'Retry Notification send' })).toBeNull();
    expect(q.getByText('Not retried')).toBeTruthy();
    expect(q.getByText('Counted among the newest 200')).toBeTruthy();
    await user.click(q.getByRole('button', { name: 'Remove Notification send' }));
    // Only the newest 200 were counted: the confirm names no count it cannot keep, but what one remove takes at most.
    const removeConfirm = within(await screen.findByRole('alertdialog'));
    expect(removeConfirm.getByText('Remove up to 500 failed “Notification send” jobs?')).toBeTruthy();
    expect(removeConfirm.queryByText(/200/)).toBeNull();
    await user.click(removeConfirm.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/system/jobs/remove')[0]?.body).toEqual({ queue: 'push', name: 'send' }));
    expect(await screen.findByText('200 done; more remain.')).toBeTruthy();
  });

  it('shows each task’s schedule, next run and last run, and starts a runnable one by hand', async () => {
    const fake = api({ 'POST /v1/admin/system/tasks/run': () => ({ queued: true, jobId: 'partitions.run.29404800', sideEffects: 'done' }) });
    const user = userEvent.setup();
    renderPanel('/system/jobs', fake);
    const tasks = await card('Scheduled tasks');
    const beat = tasks.getByRole('row', { name: /Job runner beat/ });
    expect(within(beat).getAllByText('Every 30 sec').length).toBeGreaterThan(0);
    expect(within(beat).getAllByText('Done').length).toBeGreaterThan(0);
    const partitionsRow = tasks.getByRole('row', { name: /Partitions/ });
    // In the browser's time of day, written as the next run beside it; the cron's UTC on hover.
    const daily = within(partitionsRow).getAllByTitle('3:17 AM UTC');
    expect(daily.length).toBeGreaterThan(0);
    expect(daily[0]!.textContent).toBe(`Daily, ${unbreakable(formatTime('2026-11-29T03:17:00.000Z', 'en'))}`);
    expect(cellOf(partitionsRow, 'Next').textContent).toBe(formatDateTime('2026-11-29T03:17:00.000Z', 'en'));
    expect(within(partitionsRow).getAllByText('Failed, will retry').length).toBeGreaterThan(0);
    expect(within(partitionsRow).getAllByText('DatabaseError:57014').length).toBeGreaterThan(0);
    const likes = tasks.getByRole('row', { name: /Like lists/ });
    expect(within(likes).getAllByText('Every 15 min').length).toBeGreaterThan(0);
    expect(within(likes).getAllByText('Skipped').length).toBeGreaterThan(0);
    const sessions = tasks.getByRole('row', { name: /Old sessions/ });
    expect(within(sessions).getAllByTitle('Sunday 4:41 AM UTC')[0]!.textContent).toMatch(new RegExp(`^Weekly, \\w+ ${unbreakable(formatTime('2026-11-29T04:41:00.000Z', 'en'))}$`));
    // A runnable task whose scheduler is not registered yet says so (it is no task "by hand only").
    expect(within(tasks.getByRole('row', { name: /Publish the host list/ })).getAllByText('Not scheduled').length).toBeGreaterThan(0);
    expect(within(likes).getAllByText('By hand').length).toBeGreaterThan(0);
    // An hourly cron's minute in the browser's zone too (a half-hour zone moves it), the cron's on hover.
    const checks = within(tasks.getByRole('row', { name: /Purchase checks/ }));
    expect(checks.getAllByText(`Hourly, minute ${localMinuteOf(17)}`).length).toBeGreaterThan(0);
    expect(checks.getAllByTitle('Hourly, minute 17 UTC').length).toBeGreaterThan(0);
    // The schedule may wrap between words, never inside its time (a no-break space before AM).
    expect(cellOf(partitionsRow, 'When').className).not.toContain('whitespace-nowrap');
    expect(daily[0]!.textContent).toMatch(/\d\u00a0[AP]M$/);
    // Not runnable: no button.
    expect(tasks.queryByRole('button', { name: 'Run now: Purchase checks' })).toBeNull();
    await user.click(tasks.getByRole('button', { name: 'Run now: Daily figures' }));
    const confirm = within(await screen.findByRole('alertdialog'));
    expect(confirm.getByText('Run “Daily figures” now?')).toBeTruthy();
    await user.click(confirm.getByRole('button', { name: 'Run now' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/system/tasks/run')[0]?.body).toEqual({ queue: 'stats', name: 'rollup' }));
    expect(await screen.findByText('Queued.')).toBeTruthy();
  });

  it('says when this minute’s run was started already', async () => {
    const fake = api({ 'POST /v1/admin/system/tasks/run': () => ({ queued: false, already: true, jobId: 'rollup.run.29404800', sideEffects: 'done' }) });
    const user = userEvent.setup();
    renderPanel('/system/jobs', fake);
    const tasks = await card('Scheduled tasks');
    await user.click(tasks.getByRole('button', { name: 'Run now: Daily figures' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Run now' }));
    expect(await screen.findByText('Already started this minute.')).toBeTruthy();
  });

  it('shows what a run did, and on a phone the last success and the next run under the task', async () => {
    const figures = queues();
    figures.tasks = figures.tasks.map((item) =>
      item.name === 'partitions' ? { ...item, last: { ...item.last!, ok: true, willRetry: false, error: null, manual: true, summary: { leased: true, ensured: 2, dropped: 1, held: 0 } } } : item,
    );
    renderPanel('/system/jobs', api({ 'GET /v1/admin/system/queues': () => figures }));
    const tasks = await card('Scheduled tasks');
    const row = within(tasks.getByRole('row', { name: /Partitions/ }));
    for (const [words, value] of [['Periods made or checked', '2'], ['Partitions removed', '1'], ['Kept for a legal hold', '0']] as const) {
      const label = row.getAllByText(words)[0]!;
      expect(label.nextElementSibling?.textContent).toBe(value);
    }
    for (const key of ['ensured', 'dropped', 'held']) expect(row.queryByText(key)).toBeNull();
    // The lease is not repeated as a figure (the state says it).
    expect(row.queryByText('leased')).toBeNull();
    // The task cell carries the last success and the next run (their columns are hidden below lg).
    const taskCell = within(row.getAllByRole('cell')[0]!);
    expect(taskCell.getByText('Last success')).toBeTruthy();
    expect(taskCell.getByText('Next')).toBeTruthy();
    // The last success has its own column from xl only, so from 1024 px the table fits its card with Run now inside it.
    expect(tasks.getByRole('columnheader', { name: 'Last success' }).className).toContain('xl:table-cell');
    expect(taskCell.getByText('Last success').closest('.xl\\:hidden')).not.toBeNull();
    expect(taskCell.getByText('Next').closest('.lg\\:hidden')).not.toBeNull();
    // Each date-time there stays whole on one line: its spaces are non-breaking.
    for (const label of ['Last success', 'Next']) {
      const value = taskCell.getByText(label).querySelector('span')?.textContent ?? '';
      expect(value, label).toMatch(/\d/);
      expect(value, label).toContain('\u00a0');
      expect(value, label).not.toContain(' ');
    }
  });

  it('words the figures of a Discover filters run in each language, with when it runs again as a length of time', async () => {
    const resync = task('maint', 'fields-resync', {
      every: 600_000,
      last: run({ summary: { leased: true, chunks: 3, purgedFields: 1, purgedUsers: 23, bumped: true, again: 120_000 } }),
      runnable: true,
    });
    const figures = queues({ tasks: [resync, task('maint', 'sessions-cleanup', { last: run({ summary: { leased: true, deleted: 4, chunks: 2, later: 1 } }) })] });
    const cases = [
      {
        locale: 'en',
        title: 'Scheduled tasks',
        task: 'Discover filters',
        words: [
          ['Batches walked', '3'],
          ['Fields with answers deleted', '1'],
          ['Answers deleted (people)', '23'],
          ['Cards checked again', 'Yes'],
          ['Runs again', `${unbreakable('2 min')} later`],
        ],
      },
      {
        locale: 'fa',
        title: 'کارهای زمان‌بندی‌شده',
        task: 'بازسازی فیلترهای کشف',
        words: [
          ['نوبت‌های پردازش', '۳'],
          ['فیلدهایی که پاسخ‌هایشان حذف شد', '۱'],
          ['پاسخ‌های حذف‌شده (نفر)', '۲۳'],
          ['بررسی دوباره‌ی کارت‌ها', 'بله'],
          ['اجرای دوباره', `${unbreakable('۲ دقیقه')} بعد`],
        ],
      },
      {
        locale: 'tr',
        title: 'Zamanlanmış görevler',
        task: 'Keşfet filtreleri',
        words: [
          ['İşlenen parça', '3'],
          ['Yanıtları silinen hassas alan', '1'],
          ['Silinen yanıtlar (kişi)', '23'],
          ['Kartların yeniden denetimi', 'Evet'],
          ['Yeniden çalışma', `${unbreakable('2 dk.')} sonra`],
        ],
      },
    ] as const;
    for (const { locale, title, task: name, words } of cases) {
      const view = renderPanel('/system/jobs', api({ 'GET /v1/admin/system/queues': () => figures }), { locale });
      const tasks = await card(title);
      const row = within(tasks.getByRole('row', { name: new RegExp(name) }));
      for (const [label, value] of words) {
        const shown = row.getAllByText(label)[0]!;
        // Words, in the panel's direction: no code font, no forced left-to-right.
        expect(shown.className).not.toContain('font-mono');
        expect(shown.hasAttribute('dir')).toBe(false);
        expect(shown.nextElementSibling?.textContent).toBe(value);
      }
      // No raw key and no bare milliseconds.
      for (const key of ['chunks', 'purgedFields', 'purgedUsers', 'bumped', 'again']) expect(row.queryByText(key)).toBeNull();
      expect(row.queryByText(/120[,.]?000|۱۲۰٬۰۰۰/)).toBeNull();
      // Another task's figures in its own words; a key this build has no words for keeps it, as code.
      const other = within(tasks.getByRole('row', { name: /Old sessions|نشست‌های قدیمی|Eski oturumların/ }));
      expect(other.queryByText('chunks')).toBeNull();
      expect(other.getAllByText(messages[locale]['jobs.summary.maint.sessions-cleanup.deleted'])[0]!.nextElementSibling?.textContent).toBe(locale === 'fa' ? '۴' : '4');
      expect(other.getAllByText('later')[0]!.className).toContain('font-mono');
      view.unmount();
    }
  });

  it('words every figure of a storage upkeep run in each language, none left as its key', async () => {
    // The figures the worker's storage tick reports (apps/worker/src/storage/tick.ts).
    const keys = ['members', 'wakes', 'walks', 'heads', 'removedTargets', 'shreddedTargets', 'unlinked'] as const;
    const tick = task('storage-ctl', 'tick', { every: 600_000, last: run({ summary: { leased: true, members: 4, wakes: 1, walks: 0, heads: 2, removedTargets: 0, shreddedTargets: 0, unlinked: 0 } }) });
    for (const locale of ['en', 'fa', 'tr'] as const) {
      const view = renderPanel('/system/jobs', api({ 'GET /v1/admin/system/queues': () => queues({ tasks: [tick] }) }), { locale });
      const tasks = await card(messages[locale]['jobs.tasks.title']);
      const row = within(tasks.getByRole('row', { name: new RegExp(messages[locale]['jobs.task.storage-ctl.tick']) }));
      for (const key of keys) {
        expect(row.getAllByText(messages[locale][`jobs.summary.storage-ctl.tick.${key}`])[0]!.className).not.toContain('font-mono');
        expect(row.queryByText(key)).toBeNull();
      }
      view.unmount();
    }
  });

  it('writes a run under a second in milliseconds, 0 ms included', async () => {
    const figures = queues({
      tasks: [
        task('system', 'heartbeat', { every: 30_000, last: run({ durationMs: 0 }) }),
        task('chat', 'read-flush', { every: 60_000, last: run({ durationMs: 999 }) }),
        task('stats', 'live', { every: 60_000, last: run({ durationMs: 1_500 }) }),
      ],
    });
    const view = renderPanel('/system/jobs', api({ 'GET /v1/admin/system/queues': () => figures }));
    let tasks = await card('Scheduled tasks');
    expect(within(tasks.getByRole('row', { name: /Job runner beat/ })).getAllByText(/ · took 0 ms$/).length).toBeGreaterThan(0);
    expect(within(tasks.getByRole('row', { name: /Read receipts/ })).getAllByText(/ · took 999 ms$/).length).toBeGreaterThan(0);
    expect(within(tasks.getByRole('row', { name: /Live figures/ })).getAllByText(/ · took 2 sec$/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/took 0 sec/)).toBeNull();
    view.unmount();

    renderPanel('/system/jobs', api({ 'GET /v1/admin/system/queues': () => figures }), { locale: 'fa' });
    tasks = await card('کارهای زمان‌بندی‌شده');
    // Persian's own comma before the run's length: a "·" beside «۰» would read as a second zero.
    const beat = within(tasks.getByRole('row', { name: /ضربان اجرای کارها/ })).getAllByText(/، در ۰ میلی‌ثانیه$/);
    expect(beat.length).toBeGreaterThan(0);
    for (const line of beat) expect(line.textContent).not.toContain('·');
    expect(screen.queryByText(/در ۰ ثانیه/)).toBeNull();
  });

  it('writes “not run yet” under a task’s name on a phone at the size of the facts beside it', async () => {
    renderPanel('/system/jobs', api());
    const tasks = await card('Scheduled tasks');
    const checks = tasks.getByRole('row', { name: /Purchase checks/ });
    const nameCell = cellOf(checks, 'Task');
    const under = within(nameCell).getAllByText('Not run yet');
    // Under the name, once: the last run at the facts' size (no "Last success: not run yet" after it).
    expect(under).toHaveLength(1);
    expect(within(nameCell).queryByText('Last success')).toBeNull();
    for (const text of under) {
      expect(text.closest('.text-xs, [class*="text-xs"]'), text.outerHTML).not.toBeNull();
      expect(text.className).not.toContain('text-sm');
    }
    // In its own column (wider screens) it keeps the column's size.
    expect(within(cellOf(checks, 'Last run')).getByText('Not run yet').className).toContain('text-sm');
  });

  it('says under 1 ms and under 1 % for a round trip or a share too small to round, never 0', async () => {
    const quick = health({
      database: { status: 'up', latencyMs: 0 },
      valkey: [
        { name: 'core', status: 'up', latencyMs: 0, sharedWithCore: false, usedBytes: 3 * 1024 ** 2, maxBytes: 1024 ** 3, policy: 'noeviction' },
        { name: 'cache', status: 'up', latencyMs: 2, sharedWithCore: false, usedBytes: 512 * 1024 ** 2, maxBytes: 1024 ** 3, policy: 'allkeys-lru' },
      ],
    });
    const view = renderPanel('/system/jobs', api({ 'GET /v1/admin/system/health': () => quick }));
    let h = await card('Health');
    expect((await h.findAllByText('<1 ms')).length).toBe(2);
    expect(h.getByText('2 ms')).toBeTruthy();
    expect(h.getByText('<1%')).toBeTruthy();
    expect(h.getByText('50%')).toBeTruthy();
    expect(h.queryByText('0 ms')).toBeNull();
    expect(h.queryByText('0%')).toBeNull();
    view.unmount();

    renderPanel('/system/jobs', api({ 'GET /v1/admin/system/health': () => quick }), { locale: 'fa' });
    h = await card('سلامت');
    expect((await h.findAllByText('کمتر از ۱ میلی‌ثانیه')).length).toBe(2);
    expect(h.getByText('کمتر از ۱٪')).toBeTruthy();
    expect(h.queryByText('۰ میلی‌ثانیه')).toBeNull();
    expect(h.queryByText('۰٪')).toBeNull();
  });

  it('keeps Run now off for maintenance while no worker runs it', async () => {
    const noMaint = health({ workers: health().workers.map((worker) => ({ ...worker, maint: false })) });
    renderPanel('/system/jobs', api({ 'GET /v1/admin/system/health': () => noMaint }));
    const tasks = await card('Scheduled tasks');
    await waitFor(() => expect(tasks.getByRole<HTMLButtonElement>('button', { name: 'Run now: Partitions' }).disabled).toBe(true));
    // Two maintenance tasks are runnable; each says it under its name (phones) and under its button.
    expect(tasks.getAllByText('No worker runs maintenance').length).toBe(4);
    expect(tasks.getByRole<HTMLButtonElement>('button', { name: 'Run now: Daily figures' }).disabled).toBe(false);
  });

  it('words a refusal of a write (the second factor the deployment requires)', async () => {
    const fake = api({ 'POST /v1/admin/system/tasks/run': () => problem(403, 'forbidden', { reason: 'mfa_required', detail: 'Sign in with your code.' }) });
    const user = userEvent.setup();
    renderPanel('/system/jobs', fake);
    const tasks = await card('Scheduled tasks');
    await user.click(tasks.getByRole('button', { name: 'Run now: Daily figures' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Run now' }));
    expect(await screen.findByText(messages.en['access.mfaRequired'])).toBeTruthy();
  });

  it('shows the partitions: ahead, kept, next removal, estimates; amber below plan or with an old transaction age, red with none for now', async () => {
    renderPanel('/system/jobs', api());
    const p = await card('Partitions');
    const messagesBlock = within(p.getByRole('heading', { level: 3, name: 'Messages' }).closest('section')!);
    expect(messagesBlock.getByText('12 months')).toBeTruthy();
    expect(messagesBlock.getAllByText('1,250,000')).toHaveLength(2);
    expect(messagesBlock.getAllByText('512 MB')).toHaveLength(2);
    expect(messagesBlock.getByText('Partitions (2)')).toBeTruthy();
    // Each partition by its period (from, to), its rows and its size; its name on hover.
    const partition = within(messagesBlock.getByTitle('messages_p20261101'));
    expect(partition.getByText('Nov 1, 2026')).toBeTruthy();
    expect(partition.getByText('Dec 1, 2026')).toBeTruthy();
    expect(partition.getByText('1,250,000')).toBeTruthy();
    expect(within(messagesBlock.getByTitle('messages_p20261201')).getByText('0')).toBeTruthy();
    // Three blocks side by side (lg up) are narrower than four columns: the end of a period (the next row's start) is left out
    // there, and the size too below xl, so the first day and the rows fit with no inner scroll at 1024 (measured from 1024 to
    // 1920 in fa, en and tr). A phone and the one-column widths keep what fits. The scroll stays as a last resort.
    for (const block of p.getAllByRole('heading', { level: 3 }).map((h) => h.closest('section')!)) {
      expect(block.className.split(' ')).toEqual(expect.arrayContaining(['min-w-0', 'grid-cols-1']));
      const table = block.querySelector('table')!;
      expect(table.parentElement!.className.split(' ')).toContain('overflow-x-auto');
      const [from, to, rows, size] = [...table.querySelectorAll('thead th')].map((th) => th.className.split(' '));
      expect(from).not.toContain('hidden');
      expect(rows).not.toContain('hidden');
      expect(to).toEqual(expect.arrayContaining(['hidden', 'sm:table-cell', 'lg:hidden']));
      expect(size).toContain('lg:max-xl:hidden');
      for (const row of table.querySelectorAll('tbody tr')) {
        const cells = [...row.querySelectorAll('td')].map((td) => td.className.split(' '));
        expect(cells[1]).toContain('lg:hidden');
        expect(cells[3]).toContain('lg:max-xl:hidden');
      }
    }
    const likes = within(p.getByRole('heading', { level: 3, name: 'Likes' }).closest('section')!);
    expect(likes.getByText('37 days')).toBeTruthy();
    expect(likes.getByText('Fewer than 4').className).toContain('text-warning');
    expect(likes.getByText('High: check database auto-cleanup (autovacuum)')).toBeTruthy();
    const audit = within(p.getByRole('heading', { level: 3, name: 'Audit log' }).closest('section')!);
    expect(audit.getByText('For good')).toBeTruthy();
    expect(audit.getByText('None for the current period').className).toContain('text-destructive');
  });

  it('reads each card on its own: a queue outage leaves health, streams and partitions shown', async () => {
    renderPanel('/system/jobs', api({ 'GET /v1/admin/system/queues': () => problem(503, 'service_unavailable', { detail: 'The job queues cannot be read right now.' }) }));
    const q = await card('Job queues');
    expect(await q.findByText('It could not be loaded')).toBeTruthy();
    // The scheduled tasks card renders its own refusal on its own schedule: wait for it (under a loaded suite it can come after the queues card's).
    expect(await (await card('Scheduled tasks')).findByText('It could not be loaded')).toBeTruthy();
    expect(await (await card('Partitions')).findByText('Messages')).toBeTruthy();
    expect(await (await card('Health')).findByText('Database')).toBeTruthy();
  });

  it('shows grey rows while a card loads', async () => {
    renderPanel('/system/jobs', api({ 'GET /v1/admin/system/partitions': () => new Promise(() => undefined) }));
    const p = await card('Partitions', { loaded: false });
    expect(p.getByText('Loading…')).toBeTruthy();
  });

  it('offers no action to an admin who may only read it', async () => {
    signInAs(adminWith(['system.read']));
    const user = userEvent.setup();
    renderPanel('/system/jobs', api());
    const q = await card('Job queues');
    await user.click(q.getByRole('button', { name: 'Failed jobs of Photos' }));
    expect(q.queryByRole('button', { name: 'Retry Photo processing' })).toBeNull();
    expect(q.queryByRole('button', { name: 'Remove Photo processing' })).toBeNull();
    expect((await card('Scheduled tasks')).queryByRole('button', { name: /^Run now/ })).toBeNull();
    await user.click((await card('Saving queues')).getByRole('button', { name: 'View failed entries of Likes' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByText('Refused by the database')).toBeTruthy();
    expect(dialog.queryByRole('checkbox')).toBeNull();
    expect(dialog.queryByRole('button', { name: /^Delete/ })).toBeNull();
  });

  it('reads in Persian with Persian digits and in Turkish, no English left', async () => {
    const view = renderPanel('/system/jobs', api(), { locale: 'fa' });
    expect(await screen.findByRole('heading', { level: 1, name: 'سلامت سرور' })).toBeTruthy();
    const h = await card('سلامت');
    expect(await h.findByText('پایگاه داده')).toBeTruthy();
    expect(h.getByText('۷۵٪')).toBeTruthy();
    const tasks = await card('کارهای زمان‌بندی‌شده');
    // One time format: the schedule's hour as the next run writes it (never «۰۳:۱۷» beside «۳:۱۷»).
    const partitionsRow = tasks.getByRole('row', { name: /ساخت و حذف پارتیشن‌ها/ });
    expect(tasks.getAllByTitle('۳:۱۷ UTC')[0]!.textContent).toBe(`هر روز، ساعت ${formatTime('2026-11-29T03:17:00.000Z', 'fa')}`);
    expect(cellOf(partitionsRow, 'بعدی').textContent).toBe(formatDateTime('2026-11-29T03:17:00.000Z', 'fa'));
    expect(formatTime('2026-11-29T03:17:00.000Z', 'fa')).not.toMatch(/^۰/);
    const p = await card('پارتیشن‌ها');
    expect(p.getByText('۱۲ ماه')).toBeTruthy();
    for (const english of ['Health', 'Saving queues', 'Job queues', 'Scheduled tasks', 'Partitions', 'Retry', 'Run now']) expect(screen.queryByText(english)).toBeNull();
    view.unmount();

    renderPanel('/system/jobs', api(), { locale: 'tr' });
    expect(await screen.findByRole('heading', { level: 1, name: 'İşler ve sistem durumu' })).toBeTruthy();
    expect(await card('Kayıt kuyrukları')).toBeTruthy();
    expect(await card('Zamanlanmış görevler')).toBeTruthy();
  });

  it('reads every card again on Refresh', async () => {
    const fake = api();
    const user = userEvent.setup();
    renderPanel('/system/jobs', fake);
    await card('Partitions');
    await card('Job queues');
    await card('Health');
    await card('Saving queues');
    await card('Backups');
    await card('Alerts');
    await card('How pushes reach the phones');
    const before = Object.fromEntries(['health', 'queues', 'streams', 'partitions', 'backups', 'alerts', 'news'].map((path) => [path, fake.of(`GET /v1/admin/system/${path}`).length]));
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => {
      for (const [path, count] of Object.entries(before)) expect(fake.of(`GET /v1/admin/system/${path}`).length, path).toBeGreaterThan(count);
    });
  });
});

describe('how pushes reach the phones', () => {
  const TITLE = 'How pushes reach the phones';
  type Scope = Awaited<ReturnType<typeof card>>;
  /** One way's tile, by its name. */
  const tile = (scope: Scope, name: string) => scope.getByText(name).closest('li')!.textContent;

  it('counts the phones of each way and what went by it today, and says when they were counted', async () => {
    renderPanel('/system/jobs', api());
    const n = await card(TITLE);
    expect(tile(n, 'Through Google')).toBe('Through Google12,400 phones48,200 pushes today');
    expect(tile(n, 'Asks every 15 minutes')).toBe('Asks every 15 minutes3,100 phones9,300 pushes today');
    expect(tile(n, 'Quiet connection')).toBe('Quiet connection240 phones1 push today');
    // Nothing goes to these: no figure of today beside them.
    expect(tile(n, 'Only while the app is open')).toBe('Only while the app is open860 phones');
    expect(n.getByText('1 phone has both Google and a way of their own.')).toBeTruthy();
    expect(n.getByText((_, element) => element?.textContent === `Counted at ${formatTime('2026-11-28T09:54:00.000Z', 'en')}` && element.children.length === 0)).toBeTruthy();
  });

  it('marks a way that is switched off, and says what that means for the phones Google does not reach', async () => {
    const view = renderPanel('/system/jobs', api({ 'GET /v1/admin/system/news': () => news({ settings: { enabled: true, checkMinutes: 30, live: false } }) }));
    let n = await card(TITLE);
    expect(tile(n, 'Asks every 30 minutes')).not.toContain('Off');
    expect(tile(n, 'Quiet connection')).toContain('Off');
    expect(n.queryByText(/^News without Google is off/)).toBeNull();
    view.unmount();
    resetPanel();
    signInAs(OWNER);
    renderPanel('/system/jobs', api({ 'GET /v1/admin/system/news': () => news({ settings: { enabled: false, checkMinutes: 15, live: true } }) }));
    n = await card(TITLE);
    expect(tile(n, 'Asks every 15 minutes')).toContain('Off');
    expect(tile(n, 'Quiet connection')).toContain('Off');
    expect(tile(n, 'Through Google')).not.toContain('Off');
    expect(n.getByText(/^News without Google is off: a phone Google does not reach hears nothing until the app is opened/)).toBeTruthy();
  });

  it('says that a figure is not known, never 0 in its place', async () => {
    renderPanel('/system/jobs', api({ 'GET /v1/admin/system/news': () => news({ phones: null, pushes: null }) }));
    const n = await card(TITLE);
    expect(tile(n, 'Through Google')).toBe('Through GoogleThe count is not availableToday’s count is not available');
    expect(n.queryByText(/\d phones?$/)).toBeNull();
  });

  it('reads in Persian, with its own digits and no Latin letter', async () => {
    renderPanel('/system/jobs', api(), { locale: 'fa' });
    const n = await card('رسیدن اعلان‌ها به گوشی‌ها');
    expect(tile(n, 'هر ۱۵ دقیقه می‌پرسد')).toBe('هر ۱۵ دقیقه می‌پرسد۳٬۱۰۰ گوشیامروز ۹٬۳۰۰ اعلان');
    expect(n.getByText('اعلان گوگل').closest('ul')!.textContent).not.toMatch(/[A-Za-z0-9]/);
  });

  it('is read on its own: its failure leaves the rest of the page, with a retry', async () => {
    renderPanel('/system/jobs', api({ 'GET /v1/admin/system/news': () => problem(503, 'service_unavailable') }));
    const n = await card(TITLE);
    expect(await n.findByText('It could not be loaded')).toBeTruthy();
    expect(await (await card('Health')).findByText('Database')).toBeTruthy();
  });
});

describe('the backups card', () => {
  type Scope = Awaited<ReturnType<typeof card>>;
  const GB = 1024 ** 3;
  /** A text as the default matcher reads it (any run of white space, U+00A0 and U+202F included, as one space). */
  const plain = (text: string) => text.replace(/\s+/g, ' ');
  /** A fact's value (its <dd>) by its label. */
  const fact = (scope: Scope, label: string) => scope.getByText(label, { selector: 'dt' }).nextElementSibling!.textContent;
  const line = (scope: Scope) => scope.getByText((_: string, element: Element | null) => element?.tagName === 'P' && element.hasAttribute('data-state'));
  const runAt = (day: number, outcome: AdminBackupRun['outcome'], offsite: AdminBackupRun['offsite'], sizeBytes?: number): AdminBackupRun => ({
    startedAt: `2026-11-${day}T03:10:00.000Z`,
    finishedAt: `2026-11-${day}T03:11:00.000Z`,
    outcome,
    ...(sizeBytes === undefined ? {} : { sizeBytes }),
    offsite,
  });

  it('says they are up to date, with the last good backup, how long copies are kept and the newest runs in a table that scrolls inside the card', async () => {
    renderPanel('/system/jobs', api());
    const b = await card('Backups');
    const state = line(b);
    expect(state.textContent).toBe('Up to date');
    expect(state.getAttribute('data-state')).toBe('ok');
    expect(state.className).not.toMatch(/text-(warning|destructive)/);
    // The last good backup: its time in the browser's time zone, kept on one line; its size and its off-site copy.
    expect(fact(b, 'Last good backup')).toBe(unbreakable(formatDateTime('2026-11-28T03:12:40.000Z', 'en')));
    expect(fact(b, 'Size')).toBe(formatBytes(3 * GB / 2, 'en'));
    expect(fact(b, 'Size')).toBe('1.5 GB');
    expect(fact(b, 'Off-site copy')).toBe('Uploaded');
    expect(fact(b, 'Kept')).toBe(formatPeriodLength(14, 'day', 'en'));
    expect(fact(b, 'Kept')).toBe('14 days');
    // The card's own Updated and Refresh.
    expect(b.getByText(/^Updated /)).toBeTruthy();
    expect(b.getByRole('button', { name: 'Refresh backups' })).toBeTruthy();
    // The runs, newest first: finished, took, result, size, off-site copy.
    const table = b.getByRole('table');
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    const [newest, failed, empty] = rows as [HTMLElement, HTMLElement, HTMLElement];
    expect(cellOf(newest, 'Finished').textContent).toBe(unbreakable(formatDateTime('2026-11-28T03:12:40.000Z', 'en')));
    expect(cellOf(newest, 'Took').textContent).toBe(formatShortSpan(160_000, 'en'));
    expect(cellOf(newest, 'Result').textContent).toBe('Done');
    expect(cellOf(newest, 'Result').querySelector('[data-slot="badge"]')!.className).toContain('bg-success-soft');
    expect(cellOf(newest, 'Size').textContent).toBe('1.5 GB');
    expect(cellOf(newest, 'Off-site copy').textContent).toBe('Uploaded');
    expect(cellOf(failed, 'Took').textContent).toBe(formatShortSpan(65_000, 'en'));
    expect(cellOf(failed, 'Result').textContent).toBe('Upload failed');
    expect(cellOf(failed, 'Result').querySelector('[data-slot="badge"]')!.className).toContain('bg-destructive-soft');
    expect(cellOf(failed, 'Size').textContent).toBe(formatBytes(1_500_000_000, 'en'));
    expect(cellOf(failed, 'Off-site copy').textContent).toBe('Not uploaded');
    // Under a second in milliseconds; no file, no size.
    expect(cellOf(empty, 'Took').textContent).toBe('400 ms');
    expect(cellOf(empty, 'Result').textContent).toBe('Not written');
    expect(cellOf(empty, 'Size').textContent).toBe('—');
    expect(cellOf(empty, 'Off-site copy').textContent).toBe('Not set up');
    // The table scrolls inside the card, sideways and down past its capped height, under a header that stays on top.
    const box = table.closest('[data-slot="table-container"]')!;
    expect(box.className.split(' ')).toEqual(expect.arrayContaining(['overflow-x-auto', 'overflow-y-auto', 'max-h-[28rem]']));
    expect(box.parentElement!.className.split(' ')).toContain('min-w-0');
    expect(table.querySelector('thead')!.className.split(' ')).toEqual(expect.arrayContaining(['sticky', 'top-0']));
    expect(box.closest('section')!.className.split(' ')).toContain('min-w-0');
  });

  it('says in amber that every copy lies on this server while none went outside in two days, and not once one did', async () => {
    const only = (runs: AdminBackupRun[], stores: AdminSystemBackups['stores'] = []) => backups({ runs, stores });
    const fine = [runAt(28, 'done', 'none', GB), runAt(27, 'done', 'uploaded', GB)];
    expect(backupOnlyHere(only(fine))).toBe(false);
    expect(backupOnlyHere(only([runAt(28, 'done', 'none', GB), runAt(25, 'done', 'uploaded', GB)]))).toBe(true);
    const store = { memberId: 1, name: 'B', on: true, newestAt: '2026-11-28T03:10:00.000Z', sizeBytes: GB, copies: 1, state: 'ok' as const, code: null, triedAt: null };
    expect(backupOnlyHere(only([runAt(28, 'done', 'none', GB)], [store]))).toBe(false);
    expect(backupOnlyHere(only([runAt(28, 'done', 'none', GB)], [{ ...store, newestAt: '2026-11-25T03:10:00.000Z' }]))).toBe(true);
    renderPanel('/system/jobs', api({ 'GET /v1/admin/system/backups': () => only([runAt(28, 'done', 'none', GB)]) }));
    const b = await card('Backups');
    expect(line(b).textContent).toBe('Backed up, but only on this server');
    expect(line(b).className).toContain('text-warning');
  });

  it('says they are late in amber, naming when the last one was made', async () => {
    const late = backups({ state: 'late', lastSuccessAt: '2026-11-26T03:11:00.000Z', runs: [runAt(26, 'done', 'none', GB)] });
    renderPanel('/system/jobs', api({ 'GET /v1/admin/system/backups': () => late }));
    const b = await card('Backups');
    const state = line(b);
    expect(state.textContent).toBe(`Late, last backup ${formatDateTime('2026-11-26T03:11:00.000Z', 'en')}`);
    expect(state.className).toContain('text-warning');
    expect(fact(b, 'Size')).toBe('1 GB');
    expect(fact(b, 'Off-site copy')).toBe('Not set up');
  });

  it('says the last one failed and why: red without a usable off-site copy, amber when the copy was made but old ones stay', async () => {
    const failing = backups({ state: 'failing', lastSuccessAt: '2026-11-20T03:11:00.000Z', runs: backups().runs.slice(1) });
    const view = renderPanel('/system/jobs', api({ 'GET /v1/admin/system/backups': () => failing }));
    let b = await card('Backups');
    expect(line(b).textContent).toBe('Last backup failed: the upload failed');
    expect(line(b).className).toContain('text-destructive');
    // The last good backup is older than the runs listed: its time, but no size or off-site copy to show.
    expect(fact(b, 'Last good backup')).toBe(unbreakable(formatDateTime('2026-11-20T03:11:00.000Z', 'en')));
    expect(fact(b, 'Size')).toBe('—');
    expect(fact(b, 'Off-site copy')).toBe('—');
    view.unmount();

    // Every result and off-site word, each pill in its tone.
    const all = backups({
      state: 'failing',
      runs: [
        runAt(28, 'offsite_kept', 'uploaded', 2048),
        runAt(27, 'prune_failed', 'uploaded', 2048),
        runAt(26, 'offsite_settings', 'not_uploaded', 2048),
        runAt(25, 'upload_failed', 'not_uploaded', 2048),
        runAt(24, 'not_written', 'none'),
        runAt(23, 'done', 'uploaded', 2048),
      ],
      lastSuccessAt: '2026-11-23T03:11:00.000Z',
    });
    renderPanel('/system/jobs', api({ 'GET /v1/admin/system/backups': () => all }));
    b = await card('Backups');
    expect(line(b).textContent).toBe('Last backup failed: the bucket keeps versions or locks files, so old copies stay');
    expect(line(b).className).toContain('text-warning');
    const rows = within(b.getByRole('table')).getAllByRole('row').slice(1);
    const results = rows.map((row) => [cellOf(row, 'Result').textContent, /bg-(\w+)-soft/.exec(cellOf(row, 'Result').querySelector('[data-slot="badge"]')!.className)![1], cellOf(row, 'Off-site copy').textContent]);
    expect(results).toEqual([
      ['Old off-site copies kept', 'warning', 'Uploaded'],
      ['Old copies not removed', 'warning', 'Uploaded'],
      ['Off-site settings unusable', 'destructive', 'Not uploaded'],
      ['Upload failed', 'destructive', 'Not uploaded'],
      ['Not written', 'destructive', 'Not set up'],
      ['Done', 'success', 'Uploaded'],
    ]);
    expect(fact(b, 'Size')).toBe(formatBytes(2048, 'en'));
  });

  it('shows the newest restore drill (when, how it ended, the backup\'s age then, how long it took) and the newest kv-core copy (when, how, its size)', async () => {
    renderPanel('/system/jobs', api());
    const b = await card('Backups');
    const checks = b.getByText('Last restore drill', { selector: 'dt' }).closest('[data-slot="backup-checks"]')!;
    const drill = checks.querySelector<HTMLElement>('[data-line="drill"] dd')!;
    expect(drill.textContent).toBe(`${unbreakable(formatDateTime('2026-11-02T04:21:05.000Z', 'en'))}DoneBackup ${formatShortSpan(64 * 60_000, 'en')} oldTook ${formatShortSpan(245_000, 'en')}`);
    expect(formatShortSpan(64 * 60_000, 'en')).toBe('1.1 hr');
    expect(drill.querySelector('[data-slot="badge"]')!.className).toContain('bg-success-soft');
    const copy = checks.querySelector<HTMLElement>('[data-line="kv-copy"]')!;
    expect(copy.querySelector('dt')!.textContent).toBe('Last Valkey (core) copy');
    expect(copy.querySelector('dd')!.textContent).toBe(`${unbreakable(formatDateTime('2026-11-28T03:41:20.000Z', 'en'))}Done${formatBytes(64 * 1024 * 1024, 'en')}`);
    expect(copy.querySelector('[data-slot="badge"]')!.className).toContain('bg-success-soft');
  });

  it('draws a drill that did not end done in red, a late one in amber, none yet; a kv-core copy failing, late, not set up, or unread', async () => {
    const lines = async (answer: AdminSystemBackups) => {
      const view = renderPanel('/system/jobs', api({ 'GET /v1/admin/system/backups': () => answer }));
      const b = await card('Backups');
      const checks = b.queryByText('Last restore drill', { selector: 'dt' })?.closest('[data-slot="backup-checks"]');
      const read = (line: string) => {
        const dd = checks?.querySelector<HTMLElement>(`[data-line="${line}"] dd`);
        const badge = dd?.querySelector('[data-slot="badge"]');
        return dd === undefined || dd === null ? null : { text: dd.textContent, tone: badge ? /bg-(\w+)-soft|bg-muted/.exec(badge.className)![0] : null };
      };
      const result = { drill: read('drill'), kvCopy: read('kv-copy') };
      view.unmount();
      return result;
    };
    const finished = unbreakable(formatDateTime('2026-11-02T04:21:05.000Z', 'en'));
    const at = unbreakable(formatDateTime('2026-11-28T03:41:20.000Z', 'en'));
    const base = backups();
    // Checks failed: red, with its backup's age and the time the restore took; no room: nothing restored, no duration.
    let seen = await lines(backups({ drill: { ...base.drill!, outcome: 'checks_failed', state: 'failing' }, kvCopy: { ...base.kvCopy!, outcome: 'upload_failed', state: 'failing' } }));
    expect(seen.drill).toEqual({ text: `${finished}Checks failedBackup ${formatShortSpan(64 * 60_000, 'en')} oldTook ${formatShortSpan(245_000, 'en')}`, tone: 'bg-destructive-soft' });
    expect(seen.kvCopy).toEqual({ text: `${at}Upload failed${formatBytes(64 * 1024 * 1024, 'en')}`, tone: 'bg-destructive-soft' });
    seen = await lines(
      backups({
        drill: { startedAt: base.drill!.startedAt, finishedAt: base.drill!.finishedAt, outcome: 'no_room', state: 'failing', backupAt: base.drill!.backupAt!, sizeBytes: GB },
        kvCopy: { at: base.kvCopy!.at, outcome: 'offsite_kept', state: 'failing', sizeBytes: 2048 },
      }),
    );
    expect(seen.drill).toEqual({ text: `${finished}Not enough disk spaceBackup ${formatShortSpan(64 * 60_000, 'en')} old`, tone: 'bg-destructive-soft' });
    expect(seen.kvCopy).toEqual({ text: `${at}Uploaded, but the bucket keeps old versions${formatBytes(2048, 'en')}`, tone: 'bg-warning-soft' });
    // Stopped by a signal; its copy left on the disk: red, as any drill that did not end done.
    seen = await lines(backups({ drill: { ...base.drill!, outcome: 'interrupted', state: 'failing' } }));
    expect(seen.drill).toEqual({ text: `${finished}InterruptedBackup ${formatShortSpan(64 * 60_000, 'en')} oldTook ${formatShortSpan(245_000, 'en')}`, tone: 'bg-destructive-soft' });
    seen = await lines(backups({ drill: { ...base.drill!, outcome: 'copy_left', state: 'failing' } }));
    expect(seen.drill).toEqual({ text: `${finished}Copy left on the diskBackup ${formatShortSpan(64 * 60_000, 'en')} oldTook ${formatShortSpan(245_000, 'en')}`, tone: 'bg-destructive-soft' });
    // No backup found: nothing but when; done but over 35 days ago, amber, saying so; a kv-core copy over 26 hours ago, the same.
    seen = await lines(backups({ drill: { startedAt: base.drill!.startedAt, finishedAt: base.drill!.finishedAt, outcome: 'no_backup', state: 'failing' } }));
    expect(seen.drill).toEqual({ text: `${finished}No backup found`, tone: 'bg-destructive-soft' });
    seen = await lines(backups({ drill: { ...base.drill!, state: 'late' }, kvCopy: { ...base.kvCopy!, state: 'late' } }));
    expect(seen.drill?.text).toBe(`${finished}Over 35 days agoBackup ${formatShortSpan(64 * 60_000, 'en')} oldTook ${formatShortSpan(245_000, 'en')}`);
    expect(seen.drill?.tone).toBe('bg-warning-soft');
    expect(seen.kvCopy).toEqual({ text: `${at}Over 26 hours ago${formatBytes(64 * 1024 * 1024, 'en')}`, tone: 'bg-warning-soft' });
    // None ran yet (neither a drill nor a kv-core copy); a copy that found no place to upload to: not set up; kv-core unread: a dash.
    seen = await lines(backups({ drill: null, kvCopy: null }));
    expect(seen).toEqual({ drill: { text: 'None yet', tone: null }, kvCopy: { text: 'No copy yet', tone: null } });
    seen = await lines(backups({ kvCopy: { at: base.kvCopy!.at, outcome: 'not_set_up', state: 'not_set_up' } }));
    expect(seen.kvCopy).toEqual({ text: 'Not set up', tone: null });
    const { kvCopy: _unread, ...withoutCopy } = backups();
    seen = await lines(withoutCopy);
    expect(seen.kvCopy).toEqual({ text: '—', tone: null });
    // An answer from before these fields: neither line.
    const { drill: _drill, kvCopy: _copy, ...older } = backups();
    expect(await lines(older)).toEqual({ drill: null, kvCopy: null });
  });

  it('says no backup is recorded yet, naming the scheduled task, with no table', async () => {
    const none: AdminSystemBackups = { keepDays: 30, state: 'never', runs: [] };
    renderPanel('/system/jobs', api({ 'GET /v1/admin/system/backups': () => none }));
    const b = await card('Backups');
    expect(line(b).textContent).toBe('No backup recorded yet');
    expect(line(b).className).toContain('text-warning');
    const hint = b.getByText(wholeText('The scheduled task pg-backup records each run here.'));
    expect(isolatedIn(hint)).toEqual(['pg-backup']);
    expect(fact(b, 'Last good backup')).toBe('None yet');
    expect(fact(b, 'Size')).toBe('—');
    expect(fact(b, 'Off-site copy')).toBe('—');
    expect(fact(b, 'Kept')).toBe('30 days');
    expect(b.queryByRole('table')).toBeNull();
  });

  it('lists the stores that take a copy of each backup, each with its newest copy, its size and its state', async () => {
    const withStores = backups({
      stores: [
        { memberId: 1, name: 'R2 mirror', on: true, newestAt: '2026-11-28T03:10:00.000Z', sizeBytes: 3 * GB / 2, copies: 14, state: 'ok', code: null, triedAt: '2026-11-28T03:20:00.000Z' },
        { memberId: 2, name: 'NAS backup', on: true, newestAt: '2026-11-27T03:10:00.000Z', sizeBytes: GB, copies: 13, state: 'failing', code: 'connection', triedAt: '2026-11-28T03:30:00.000Z' },
        { memberId: 4, name: 'New mirror', on: true, newestAt: null, sizeBytes: null, copies: 0, state: 'late', code: null, triedAt: null },
      ],
    });
    renderPanel('/system/jobs', api({ 'GET /v1/admin/system/backups': () => withStores }));
    const b = await card('Backups');
    expect(b.getByText('Copies on storage')).toBeTruthy();
    const items = b.getAllByRole('listitem');
    expect(items.map((item) => item.getAttribute('data-member'))).toEqual(['1', '2', '4']);
    const [mirror, nas, fresh] = items as [HTMLElement, HTMLElement, HTMLElement];
    expect(within(mirror).getByText('R2 mirror').tagName).toBe('BDI');
    expect(within(mirror).getByText('Up to date')).toBeTruthy();
    expect(plain(mirror.textContent)).toContain(plain(`Newest ${unbreakable(formatDateTime('2026-11-28T03:10:00.000Z', 'en'))}, 1.5 GB`));
    expect(within(nas).getByText('Failing')).toBeTruthy();
    expect(nas.textContent).toContain('Connection failed');
    expect(within(fresh).getByText('Late')).toBeTruthy();
    expect(fresh.textContent).not.toContain('Newest');
  });

  it('shows a role other than the owner one line: how many stores take a copy and the worst state, no store named', async () => {
    renderPanel('/system/jobs', api({ 'GET /v1/admin/system/backups': () => backups({ storesSummary: { count: 3, worst: 'failing' } }) }));
    const b = await card('Backups');
    expect(b.getByText('Copies on storage')).toBeTruthy();
    expect(b.queryAllByRole('listitem')).toEqual([]);
    const summary = b.getByText('Copied to 3 stores').closest<HTMLElement>('[data-slot="backup-stores-summary"]')!;
    expect(within(summary).getByText('Failing')).toBeTruthy();
    expect(summary.querySelector('[data-member]')).toBeNull();
  });

  it('draws no summary line when no store is marked, and a summary without a state as a count alone', async () => {
    const view = renderPanel('/system/jobs', api({ 'GET /v1/admin/system/backups': () => backups({ storesSummary: { count: 0, worst: null } }) }));
    expect((await card('Backups')).queryByText('Copies on storage')).toBeNull();
    view.unmount();
    renderPanel('/system/jobs', api({ 'GET /v1/admin/system/backups': () => backups({ storesSummary: { count: 1, worst: null } }) }));
    const b = await card('Backups');
    const line = b.getByText('Copied to 1 store').closest<HTMLElement>('[data-slot="backup-stores-summary"]')!;
    expect(line.querySelector('[data-backup-state]')).toBeNull();
  });

  it('draws no store list when none is marked, or when the answer predates the list', async () => {
    const view = renderPanel('/system/jobs', api({ 'GET /v1/admin/system/backups': () => backups({ stores: [] }) }));
    expect((await card('Backups')).queryByText('Copies on storage')).toBeNull();
    view.unmount();
    renderPanel('/system/jobs', api());
    expect((await card('Backups')).queryByText('Copies on storage')).toBeNull();
  });

  it('shows grey rows while it loads, and its error with a retry on its own', async () => {
    const view = renderPanel('/system/jobs', api({ 'GET /v1/admin/system/backups': () => new Promise(() => undefined) }));
    expect((await card('Backups', { loaded: false })).getByText('Loading…')).toBeTruthy();
    view.unmount();

    renderPanel('/system/jobs', api({ 'GET /v1/admin/system/backups': () => problem(503, 'service_unavailable') }));
    const b = await card('Backups');
    expect(await b.findByText('It could not be loaded')).toBeTruthy();
    expect(b.queryByText(/^Updated /)).toBeNull();
    expect(await (await card('Partitions')).findByText('Messages')).toBeTruthy();
  });

  it('reads the backups again on its own Refresh, and nothing else', async () => {
    const fake = api();
    const user = userEvent.setup();
    renderPanel('/system/jobs', fake);
    const b = await card('Backups');
    await card('Partitions');
    const before = { backups: fake.of('GET /v1/admin/system/backups').length, partitions: fake.of('GET /v1/admin/system/partitions').length };
    await user.click(b.getByRole('button', { name: 'Refresh backups' }));
    await waitFor(() => expect(fake.of('GET /v1/admin/system/backups').length).toBeGreaterThan(before.backups));
    expect(fake.of('GET /v1/admin/system/partitions')).toHaveLength(before.partitions);
  });

  it('reads in Persian with Persian digits, no Latin letter or digit left', async () => {
    renderPanel('/system/jobs', api(), { locale: 'fa' });
    const b = await card(messages.fa['jobs.backups.title']);
    expect(line(b).textContent).toBe(messages.fa['jobs.backups.state.ok']);
    expect(fact(b, messages.fa['jobs.backups.lastGood'])).toBe(unbreakable(formatDateTime('2026-11-28T03:12:40.000Z', 'fa')));
    expect(fact(b, messages.fa['jobs.backups.col.size'])).toBe(formatBytes(3 * GB / 2, 'fa'));
    expect(fact(b, messages.fa['jobs.backups.col.offsite'])).toBe(messages.fa['jobs.backups.offsite.uploaded']);
    expect(fact(b, messages.fa['jobs.backups.kept'])).toBe(formatPeriodLength(14, 'day', 'fa'));
    expect(fact(b, messages.fa['jobs.backups.kept'])).toMatch(/^۱۴ /);
    const rows = within(b.getByRole('table')).getAllByRole('row').slice(1);
    expect(cellOf(rows[1]!, messages.fa['jobs.backups.col.result']).textContent).toBe(messages.fa['jobs.backups.outcome.upload_failed']);
    expect(cellOf(rows[2]!, messages.fa['jobs.backups.col.took']).textContent).toBe(formatShortSpan(400, 'fa'));
    // The drill's and the kv-core copy's lines.
    const drill = b.getByText(messages.fa['jobs.backups.drill'], { selector: 'dt' }).nextElementSibling!.textContent;
    expect(drill).toContain(messages.fa['jobs.backups.drill.outcome.done']);
    expect(drill).toContain(formatShortSpan(245_000, 'fa'));
    expect(b.getByText(messages.fa['jobs.backups.kvCopy'], { selector: 'dt' }).nextElementSibling!.textContent).toContain(formatBytes(64 * 1024 * 1024, 'fa'));
    const text = b.getByRole('heading', { level: 2 }).closest('section')!.textContent;
    expect(plain(text)).not.toMatch(/[A-Za-z0-9]/);
    expect(text).toMatch(/[۰-۹]/);
  });

  it('says «هنوز اجرا نشده» in Persian while no kv-core copy ran, and «تنظیم نشده» only for a run that found it not set up', async () => {
    const line = async (kvCopy: AdminSystemBackups['kvCopy']) => {
      const view = renderPanel('/system/jobs', api({ 'GET /v1/admin/system/backups': () => backups({ kvCopy }) }), { locale: 'fa' });
      const b = await card(messages.fa['jobs.backups.title']);
      const text = b.getByText(messages.fa['jobs.backups.kvCopy'], { selector: 'dt' }).nextElementSibling!.textContent;
      view.unmount();
      return text;
    };
    expect(await line(null)).toBe('هنوز اجرا نشده');
    expect(await line({ at: backups().kvCopy!.at, outcome: 'not_set_up', state: 'not_set_up' })).toBe('تنظیم نشده');
  });
});

describe('the alerts card', () => {
  /** A fact's value (its <dd>) by its label. */
  const fact = (scope: Awaited<ReturnType<typeof card>>, label: string) => scope.getByText(label, { selector: 'dt' }).nextElementSibling!;
  const rowOf = (scope: Awaited<ReturnType<typeof card>>, kind: string) => scope.getByRole('table').querySelector<HTMLElement>(`tr[data-kind="${kind}"]`)!;

  it('shows each channel (set up or not, its last message and failure) and each condition with its line, state, mute and last message', async () => {
    renderPanel('/system/jobs', api());
    const a = await card('Alerts');
    expect(a.getByText(/^Updated /)).toBeTruthy();
    expect(a.getByRole('button', { name: 'Refresh alerts' })).toBeTruthy();
    expect(fact(a, 'Telegram chat').textContent).toBe('Not set up');
    const webhook = fact(a, 'Webhook').textContent;
    expect(webhook).toContain('Set up');
    expect(webhook).toContain(`Last sent ${unbreakable(formatDateTime('2026-11-28T09:40:00.000Z', 'en'))}`);
    expect(webhook).toContain(`Last failure ${unbreakable(formatDateTime('2026-11-28T08:00:00.000Z', 'en'))}: no answer in time`);
    const lines: Record<string, string> = {};
    for (const row of a.getByRole('table').querySelectorAll('tbody tr')) lines[row.getAttribute('data-kind') ?? ''] = row.querySelector('td')!.textContent;
    expect(Object.keys(lines)).toEqual([
      'worker_down',
      'kv_memory',
      'backup',
      'dead_letters',
      'stream_lag',
      'partitions',
      'jobs_failed',
      'kv_down',
      'reports_overdue',
      'photos_waiting',
      'restore_drill',
      'db_down',
      'write_behind_stuck',
      'store_ack',
      'partition_xid_age',
      'app_crash',
      'brake',
      'danger',
      'codes_not_sent',
      'disk',
      'api_down',
    ]);
    expect(lines['worker_down']).toContain('Job runner stoppedNo beat for over 3 minutes');
    expect(lines['kv_memory']).toContain('80% of its memory limit or more');
    expect(lines['backup']).toContain('The last database backup or Valkey (core) copy failed, or none succeeded in 26 hours');
    expect(lines['dead_letters']).toContain('New failed entries in the last 10 minutes');
    expect(lines['stream_lag']).toContain('Over 10,000 in a queue for 5 checks running');
    expect(lines['partitions']).toContain('Partition upkeepFewer than 2 periods made ahead, or a partition kept over 2 days past its drop time');
    expect(lines['jobs_failed']).toContain('Over 20 failed jobs of one name in 10 minutes');
    expect(lines['kv_down']).toContain('Valkey (core) unreachable or refusing writesEach server or worker that cannot reach it, or whose writes it refuses, says so itself');
    expect(lines['reports_overdue']).toContain('Reports past their answer timeAn open report filed over 24 hours ago');
    // photos_waiting's is the photo rules' own.
    expect(lines['photos_waiting']).toContain('Photos waiting too longThe oldest photo in the queue has waited over 90 minutes (set under Photos)');
    expect(lines['restore_drill']).toContain('Restore drillThe last drill did not end done, or none ran in 35 days');
    expect(lines['db_down']).toContain('Database unreachableThe database read failed on 3 checks in a row');
    expect(lines['write_behind_stuck']).toContain(
      'Saving queue stuckAn entry delivered 10 times or more, rows missing from a batch today, no save for 5 minutes while entries wait, or a queue over 1 GB',
    );
    expect(lines['store_ack']).toContain('Play purchase acknowledgementsAn acknowledgement or consume given up or refused today, or a purchase not acknowledged after 48 hours');
    // partition_xid_age's line is the one the checker read (the server's setting plus 50 million).
    expect(lines['partition_xid_age']).toContain('Partition transaction ageDatabase auto-cleanup (autovacuum) is not keeping up: a partition\u2019s transaction age over 250,000,000 (the server\u2019s freeze age plus 50,000,000)');
    expect(lines['app_crash']).toContain('New app crashA crash not seen before (or one that came back) reported over 20 times in an hour');
    expect(lines['brake']).toContain('Something still closedEvery hour while a brake is closed, and once when one opens by itself');
    expect(lines['danger']).toContain('A report of dangerEvery report of a threat or danger to a child');
    expect(lines['codes_not_sent']).toContain('Sign-in codes not going out3 different numbers got no sign-in code in 30 minutes and none was sent since');
    expect(lines['disk']).toContain('80% of the server\'s disk or more is used');
    expect(lines['api_down']).toContain('No API process has reported for 3 minutes');
    const backup = rowOf(a, 'backup');
    expect(backup.getAttribute('data-state')).toBe('firing');
    const state = cellOf(backup, 'State');
    expect(state.querySelector('[data-slot="badge"]')!.textContent).toBe(`Firing since ${unbreakable(formatDateTime('2026-11-28T09:40:00.000Z', 'en'))}`);
    expect(state.querySelector('[data-slot="badge"]')!.className).toContain('bg-destructive-soft');
    expect(state.textContent).toContain(`Muted until ${unbreakable(formatDateTime('2026-11-28T15:40:00.000Z', 'en'))}`);
    expect(cellOf(backup, 'Last sent').textContent).toBe(unbreakable(formatDateTime('2026-11-28T09:40:00.000Z', 'en')));
    // A phone has neither column: the same state stands under the line there, never beside the button.
    const [head, narrow] = [within(a.getByRole('table')).getByRole('columnheader', { name: 'State' }), backup.querySelector('td')!.querySelector('.sm\\:hidden')!];
    for (const cell of [head, state]) expect([...cell.classList]).toEqual(expect.arrayContaining(['hidden', 'sm:table-cell']));
    expect(narrow.textContent).toBe(state.textContent);
    const fine = rowOf(a, 'partitions');
    expect(cellOf(fine, 'State').textContent).toBe('Fine');
    expect(cellOf(fine, 'Last sent').textContent).toBe('—');
  });

  it('names a condition this panel does not know as the server sends it (no blank row), and partition_xid_age before its first read', async () => {
    const base = alerts();
    const kinds = [
      ...base.kinds.map((k) => (k.kind === 'partition_xid_age' ? { ...k, line: null } : k)),
      { kind: 'future_kind', state: 'firing', since: '2026-11-28T09:50:00.000Z', mutedUntil: null, lastSentAt: null },
    ] as unknown as AdminSystemAlerts['kinds'];
    renderPanel('/system/jobs', api({ 'GET /v1/admin/system/alerts': () => ({ ...base, kinds }) }));
    const a = await card('Alerts');
    const unknown = rowOf(a, 'future_kind');
    expect(unknown.querySelector('td .font-semibold')!.textContent).toBe('future_kind');
    const since = `Firing since ${unbreakable(formatDateTime('2026-11-28T09:50:00.000Z', 'en'))}`;
    expect(cellOf(unknown, 'State').textContent).toBe(since);
    // Its name alone, no line; under it what a phone has no column for: the state and the last message.
    expect(unknown.querySelector('td')!.textContent).toBe(`future_kind${since}Last sent —`);
    expect(a.getByRole('button', { name: 'Mute future_kind' })).toBeTruthy();
    // Every row names its condition.
    const rows = [...a.getByRole('table').querySelectorAll('tbody tr')];
    expect(rows).toHaveLength(alertKinds.length + 1);
    for (const row of rows) expect(row.querySelector('td .font-semibold')!.textContent, row.getAttribute('data-kind') ?? '').not.toBe('');
    expect(rowOf(a, 'partition_xid_age').querySelector('td')!.textContent).toContain(
      'Partition transaction ageDatabase auto-cleanup (autovacuum) is not keeping up: a partition\u2019s transaction age over the server\u2019s freeze age plus 50,000,000',
    );
  });

  it('says the photo alert is off at 0 minutes, and names no figure before the settings are read', async () => {
    const base = alerts();
    for (const [line, words] of [
      [0, 'Turned off: no waiting time is set under Photos'],
      [null, 'The oldest photo in the queue has waited longer than the time set under Photos'],
    ] as const) {
      const view = renderPanel('/system/jobs', api({ 'GET /v1/admin/system/alerts': () => ({ ...base, kinds: base.kinds.map((k) => (k.kind === 'photos_waiting' ? { ...k, line } : k)) }) }));
      expect(rowOf(await card('Alerts'), 'photos_waiting').querySelector('td')!.textContent).toContain(`Photos waiting too long${words}`);
      view.unmount();
      resetPanel();
      signInAs(OWNER);
    }
  });

  it('says alerts are not set up, naming the variables, with no table and no action', async () => {
    renderPanel('/system/jobs', api({ 'GET /v1/admin/system/alerts': () => alertsNotSetUp() }));
    const a = await card('Alerts');
    expect(a.getByText('Alerts: not set up')).toBeTruthy();
    const hint = a.getByText(wholeText('Set ALERT_TELEGRAM_BOT_TOKEN with ALERT_TELEGRAM_CHAT_ID, or ALERT_WEBHOOK_URL, on the servers and the background workers; no check runs until then.'));
    expect(isolatedIn(hint)).toEqual(['ALERT_TELEGRAM_BOT_TOKEN', 'ALERT_TELEGRAM_CHAT_ID', 'ALERT_WEBHOOK_URL']);
    expect(a.queryByRole('table')).toBeNull();
    expect(a.queryByRole('button', { name: 'Send test message' })).toBeNull();
  });

  it('says «هشدار: تنظیم نشده» in Persian', async () => {
    renderPanel('/system/jobs', api({ 'GET /v1/admin/system/alerts': () => alertsNotSetUp() }), { locale: 'fa' });
    const a = await card('هشدارها');
    expect(a.getByText('هشدار: تنظیم نشده')).toBeTruthy();
  });

  it('mutes a condition for 1, 6 or 24 hours after a confirmation', async () => {
    const fake = api({ 'POST /v1/admin/system/alerts/mute': () => ({ kind: 'partitions', mutedUntil: '2026-11-29T10:00:00.000Z', sideEffects: 'done' }) });
    const user = userEvent.setup();
    renderPanel('/system/jobs', fake);
    const a = await card('Alerts');
    await user.click(a.getByRole('button', { name: 'Mute Partition upkeep' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(dialog.getByText('Mute “Partition upkeep”?')).toBeTruthy();
    expect(dialog.getByRole('radio', { name: '1 hour' }).getAttribute('aria-checked')).toBe('true');
    expect(dialog.getByRole('radio', { name: '6 hours' })).toBeTruthy();
    await user.click(dialog.getByRole('radio', { name: '24 hours' }));
    const reads = fake.of('GET /v1/admin/system/alerts').length;
    await user.click(dialog.getByRole('button', { name: 'Mute' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/system/alerts/mute')[0]?.body).toEqual({ kind: 'partitions', hours: 24 }));
    expect(await screen.findByText(wholeText(`Muted until ${formatDateTime('2026-11-29T10:00:00.000Z', 'en')}`))).toBeTruthy();
    await waitFor(() => expect(fake.of('GET /v1/admin/system/alerts').length).toBeGreaterThan(reads));
  });

  it('sends a test message after a confirmation, and names the channels that did not take it', async () => {
    let answer: unknown = { channels: [{ name: 'webhook', ok: true, code: null }], sideEffects: 'done' };
    const fake = api({ 'POST /v1/admin/system/alerts/test': () => answer });
    const user = userEvent.setup();
    renderPanel('/system/jobs', fake);
    const a = await card('Alerts');
    await user.click(a.getByRole('button', { name: 'Send test message' }));
    let dialog = within(await screen.findByRole('alertdialog'));
    expect(dialog.getByText('A short test message goes to every channel that is set up (at most 5 an hour per admin).')).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Send test message' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/system/alerts/test')[0]?.body).toEqual({}));
    expect(await screen.findByText('Test message sent')).toBeTruthy();

    answer = { channels: [{ name: 'webhook', ok: false, code: 'http_500' }], sideEffects: 'done' };
    await user.click(a.getByRole('button', { name: 'Send test message' }));
    dialog = within(await screen.findByRole('alertdialog'));
    await user.click(dialog.getByRole('button', { name: 'Send test message' }));
    expect(await screen.findByText(wholeText('Not taken by Webhook (answered HTTP 500)'))).toBeTruthy();

    answer = problem(409, 'conflict', { reason: 'alerts_not_set_up' });
    await user.click(a.getByRole('button', { name: 'Send test message' }));
    dialog = within(await screen.findByRole('alertdialog'));
    await user.click(dialog.getByRole('button', { name: 'Send test message' }));
    expect(await screen.findByText('No alert channel is set up on the servers.')).toBeTruthy();
  });

  it('offers no mute and no test message to an admin who may only read it', async () => {
    signInAs(adminWith(['system.read']));
    renderPanel('/system/jobs', api());
    const a = await card('Alerts');
    expect(a.getByRole('table')).toBeTruthy();
    expect(a.queryByRole('button', { name: /^Mute/ })).toBeNull();
    expect(a.queryByRole('button', { name: 'Send test message' })).toBeNull();
  });

  it('reads in Persian with Persian digits and in Turkish', async () => {
    const view = renderPanel('/system/jobs', api(), { locale: 'fa' });
    const a = await card(messages.fa['jobs.alerts.title']);
    const backup = rowOf(a, 'backup');
    expect(backup.querySelector('td')!.textContent).toContain('۲۶');
    expect(cellOf(backup, messages.fa['jobs.alerts.col.state']).querySelector('[data-slot="badge"]')!.textContent).toBe(
      messages.fa['jobs.alerts.state.firing'].replace('{when}', unbreakable(formatDateTime('2026-11-28T09:40:00.000Z', 'fa'))),
    );
    const text = a.getByRole('table').textContent;
    expect(text).not.toMatch(/[0-9]/);
    expect(rowOf(a, 'stream_lag').textContent).toContain('۱۰٬۰۰۰');
    view.unmount();

    renderPanel('/system/jobs', api(), { locale: 'tr' });
    const tr = await card(messages.tr['jobs.alerts.title']);
    expect(tr.getByText(messages.tr['jobs.alerts.kind.backup'])).toBeTruthy();
  });
});
