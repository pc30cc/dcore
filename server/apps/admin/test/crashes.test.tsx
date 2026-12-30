import { expandGrants, type AdminCrashDetail, type AdminCrashFault, type AdminCrashesPage } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { File as DiskFile } from 'node:buffer';
import { gzipSync } from 'node:zlib';
import { beforeEach, describe, expect, it } from 'vitest';
import { messages } from '../src/i18n/messages';
import { translate, type Translate } from '../src/i18n/translate';
import { buildOf, buildText, crashCopy, crashFilterOf, crashFilterParams, crashIdValid, crashKindText, crashName, crashPlace } from '../src/lib/crashes';
import { formatDateTime } from '../src/lib/format';
import { MAPPING, STACKS, detail, fault, overview, sample } from './crashFixtures';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, wholeText, type Call } from './panel';

/**
 * `/system/crashes` and `/system/crashes/:id` (`system.read`): the faults of
 * the newest build first with their figures, the filters in the address, a
 * fault's page with where it happens and its stacks (left to right, copied,
 * read with a mapping chosen from the disk that is sent nowhere), and
 * "solved in build N" with `system.write` only.
 */

const OWNER = adminWith(expandGrants(['*']), ['superadmin']);
const LIST = 'GET /v1/admin/system/crashes';
const ONE = 'GET /v1/admin/system/crashes/7';
const SOLVED = 'PUT /v1/admin/system/crashes/7/solved';

/** A file as a browser hands it over: jsdom's own cannot be read as a stream. */
const onDisk = (content: string | Uint8Array, name = 'mapping.txt') => new DiskFile([content], name) as unknown as File;

const kept = STACKS.folded.kept.join('\n');
const readable = STACKS.folded.readable.join('\n');

beforeEach(() => {
  resetPanel();
  signInAs(OWNER);
});

const FAULTS: AdminCrashFault[] = [
  fault(),
  fault({ id: '9', kind: 'anr', error: null, place: 'c.a', reports: 5, days: 1, phones: 2, firstBuild: 42, lastBuild: 42, lastBuildReports: 5 }),
  fault({ id: '5', kind: 'memory', error: null, place: 'Conversation', reports: 1200, days: 31, phones: 100, lastBuild: 41, lastBuildReports: 900, state: 'returned', solvedBuild: 40 }),
];

const page = (over: Partial<AdminCrashesPage> = {}): AdminCrashesPage => ({ items: FAULTS, nextCursor: null, overview: overview(), ...over });

const api = (handlers: Record<string, (call: Call) => unknown> = {}) => fakeApi({ [LIST]: () => page(), [ONE]: () => detail(), ...handlers });

/** The stack as it is on screen, without the end of its last line. */
const stackOnScreen = () => screen.getByRole('region', { name: 'Stack trace' }).textContent.trimEnd();

const faultRows = async () => {
  await screen.findByRole('link', { name: 'IllegalStateException' });
  return screen.getAllByRole('row').filter((row) => row.querySelector('a[href^="/system/crashes/"]'));
};

describe('the words and numbers of a crash', () => {
  const t: Translate = (key, values) => translate('en', key, values);

  it('names a fault by its error, else by what happened, and its place by its frame or its screen', () => {
    expect(crashName({ kind: 'crash', error: 'java.lang.IllegalStateException' }, t)).toEqual({ text: 'IllegalStateException', code: true });
    expect(crashName({ kind: 'anr', error: null }, t)).toEqual({ text: 'Not answering', code: false });
    expect(crashPlace({ place: 'a.b.c' }, t)).toEqual({ text: 'a.b.c', code: true });
    expect(crashPlace({ place: 'Conversation' }, t)).toEqual({ text: 'Conversation screen', code: false });
    expect(crashPlace({ place: null }, t)).toBeNull();
  });

  it('writes a build with its name, in the panel’s digits, and reads one typed in any digits', () => {
    expect(buildText(42, '1.4.2', 'en')).toBe('1.4.2 (42)');
    expect(buildText(42, '1.4.2', 'fa')).toBe('۱.۴.۲ (۴۲)');
    // A report without a build name carries the number in its place.
    expect(buildText(39, '39', 'en')).toBe('39');
    expect(buildText(39, undefined, 'fa')).toBe('۳۹');
    expect([buildOf(' ۴۳ '), buildOf('43'), buildOf('0'), buildOf('4.3'), buildOf(''), buildOf('2100000001')]).toEqual([43, 43, null, null, null, null]);
    expect([crashIdValid('7'), crashIdValid('0'), crashIdValid('x7')]).toEqual([true, false, false]);
  });

  it('keeps the filter in the address, and takes a word it does not know as none', () => {
    const filter = { state: 'all', kind: 'anr', build: 42 } as const;
    expect(crashFilterOf(new URLSearchParams(crashFilterParams(filter)))).toEqual(filter);
    expect(crashFilterParams({ state: 'open', kind: null, build: null })).toEqual({});
    expect(crashFilterOf(new URLSearchParams('state=gone&kind=toString&build=-4'))).toEqual({ state: 'open', kind: null, build: null });
  });

  it('copies the kind, the build and the phone before the stack, and nothing about a person', () => {
    expect(crashCopy({ kind: 'crash' }, sample(), kept)).toBe(`crash, build 1.4.2 (42)\nsamsung SM-A546E, Android 14, Conversation\n\n${kept}`);
    expect(crashCopy({ kind: 'crash' }, sample({ phone: null, android: null, screen: null }), 'x')).toBe('crash, build 1.4.2 (42)\n\nx');
  });
});

describe('the crash list', () => {
  it('shows the faults in the order the server gives, with their figures, and leads to each one', async () => {
    const fake = api();
    const { router } = renderPanel('/system/crashes', fake);
    const rows = await faultRows();
    expect(rows.map((row) => row.querySelector('a')!.textContent)).toEqual(['IllegalStateException', 'Not answering', 'Out of memory']);
    expect(fake.of(LIST).at(-1)!.query).toEqual({ state: 'open', limit: '25' });

    const first = within(rows[0]!);
    // The class and the frame are code, read left to right whatever the panel's direction.
    expect(first.getByText('IllegalStateException').getAttribute('dir')).toBe('ltr');
    expect(first.getByText('a.a').getAttribute('dir')).toBe('ltr');
    expect(first.getByText('Crash')).toBeTruthy();
    expect(first.getAllByRole('cell').map((cell) => cell.textContent).slice(1, 6)).toEqual(['1.4.2 (42)21 reports', '34', '3', '5', formatDateTime('2026-12-30T09:14:03.120Z', 'en')]);
    expect(within(rows[2]!).getByText('Conversation screen')).toBeTruthy();
    expect(within(rows[2]!).getByText('Back again')).toBeTruthy();
    expect(within(rows[2]!).getAllByText('1,200')).toHaveLength(1);
    // Only a fault that older builds never had is new in this one.
    expect(rows.map((row) => within(row).queryByText('New in this build') !== null)).toEqual([false, true, false]);

    await userEvent.click(first.getByRole('link', { name: 'IllegalStateException' }));
    expect(router.state.location.pathname).toBe('/system/crashes/7');
  });

  it('draws the last days and the builds, each with its table', async () => {
    renderPanel('/system/crashes', api());
    const dayCard = (await screen.findByText('Reports in the last 14 days')).closest<HTMLElement>('[data-slot="card"]')!;
    expect(within(dayCard).getByText('51 reports')).toBeTruthy();
    const buildCard = screen.getByText('Newest builds').closest<HTMLElement>('[data-slot="card"]')!;
    expect(within(buildCard).getByText('1.4.2 (42)')).toBeTruthy();
    expect(within(buildCard).getByText('26 reports, 3 crashes')).toBeTruthy();
    expect(within(buildCard).getByText('6 reports, 1 crash')).toBeTruthy();
    expect(screen.getByText(/^A crash stays here until 90 days after its last report\./)).toBeTruthy();
  });

  it('filters by state, kind and build through the address, and asks the server for them', async () => {
    const user = userEvent.setup();
    const fake = api();
    const { router } = renderPanel('/system/crashes?state=gone', fake);
    await faultRows();
    await user.click(screen.getByRole('radio', { name: 'Solved' }));
    await waitFor(() => expect(router.state.location.search).toBe('?state=solved'));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Kind' }), 'Not answering');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Build' }), '1.4.1 (41)');
    await waitFor(() => expect(router.state.location.search).toBe('?state=solved&kind=anr&build=41'));
    await waitFor(() => expect(fake.of(LIST).at(-1)!.query).toEqual({ state: 'solved', kind: 'anr', build: '41', limit: '25' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Build' }), 'Every build');
    await waitFor(() => expect(router.state.location.search).toBe('?state=solved&kind=anr'));
  });

  it('keeps a build of the address that is older than the ones listed', async () => {
    renderPanel('/system/crashes?build=12', api());
    await faultRows();
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Build' }).selectedOptions[0]!.textContent).toBe('12');
  });

  it('reads on where the page ended', async () => {
    const fake = api({ [LIST]: (call) => (call.query['cursor'] ? { items: [fault({ id: '3', error: 'java.lang.NullPointerException' })], nextCursor: null } : page({ nextCursor: 'more' })) });
    renderPanel('/system/crashes', fake);
    await faultRows();
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByRole('link', { name: 'NullPointerException' })).toBeTruthy();
    expect(fake.of(LIST).at(-1)!.query).toMatchObject({ cursor: 'more' });
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    expect(await faultRows()).toHaveLength(4);
  });

  it('says that reports are off, so an empty list never reads as an app without crashes', async () => {
    renderPanel('/system/crashes', api({ [LIST]: () => page({ items: [], overview: overview({ enabled: false, builds: [], days: overview().days.map((day) => ({ ...day, reports: 0 })) }) }) }));
    expect(await screen.findByText(/^Crash reports are off/)).toBeTruthy();
  });

  it('says why nothing is listed: none yet, none open, none solved, none that fits', async () => {
    const empty = (builds: boolean) => api({ [LIST]: () => page({ items: [], overview: builds ? overview() : overview({ builds: [] }) }) });
    const expectations: [string, boolean, string][] = [
      ['/system/crashes', false, 'No crash has been reported yet'],
      ['/system/crashes', true, 'No open crash is left'],
      ['/system/crashes?state=solved', true, 'No crash is marked solved yet'],
      ['/system/crashes?kind=native', true, 'No crash matches these filters'],
    ];
    for (const [path, builds, words] of expectations) {
      const view = renderPanel(path, empty(builds));
      expect(await screen.findByText(words), path).toBeTruthy();
      view.unmount();
      resetPanel();
      signInAs(OWNER);
    }
  });

  it('is closed to whoever does not hold system.read, and asks nothing for them', async () => {
    signInAs(adminWith(['audit.read', 'config.read'], ['ops']));
    const fake = api();
    const view = renderPanel('/system/crashes', fake);
    expect(await screen.findByText('No access')).toBeTruthy();
    view.unmount();
    renderPanel('/system/crashes/7', fake);
    expect(await screen.findByText('No access')).toBeTruthy();
    expect(fake.calls.filter((call) => call.path.includes('crashes'))).toEqual([]);
  });
});

describe('a fault’s page', () => {
  const open = async (one: Partial<AdminCrashDetail> = {}, handlers: Record<string, (call: Call) => unknown> = {}, options: { locale?: 'fa' } = {}) => {
    const fake = api({ [ONE]: () => detail(one), ...handlers });
    const view = renderPanel('/system/crashes/7', fake, options);
    await screen.findByRole('heading', { level: 1, name: one.error === null ? messages.en[crashKindText[one.kind ?? 'crash']] : 'IllegalStateException' });
    return { fake, view };
  };
  const parts = () => within(screen.getByText('Where it happens').closest<HTMLElement>('[data-slot="card"]')!);

  it('says how often, on which builds and where it happens', async () => {
    await open();
    expect(screen.getByText('21 in the last build')).toBeTruthy();
    // 17 of its 34 reports came from phones short of memory.
    expect(screen.getByText('50%')).toBeTruthy();
    const where = parts();
    for (const name of ['samsung SM-A546E', 'Xiaomi 2201117TG', 'Android 14', 'Android 8.1.0', 'Conversation', 'Cafe Bazaar', 'Google Play']) expect(where.getByText(name), name).toBeTruthy();
    // The phones past the ones told apart are together.
    expect(where.getByText('The rest').closest('li')?.textContent).toContain('5 reports');
    expect(screen.getByText('In which builds')).toBeTruthy();
    expect(screen.getByText('Reports in the last 30 days')).toBeTruthy();
  });

  it('shows the newest stack left to right, the others by their build and time, and copies the one on screen', async () => {
    const user = userEvent.setup();
    await open({ samples: [sample(), sample({ id: '69', build: 41, buildName: '1.4.1', happenedAt: '2026-12-29T21:40:00.000Z', phone: null, freeMemoryMb: null, openSeconds: null, stack: 'b\n\tat c.a(SourceFile:3)', lowMemory: true })] });
    const stack = screen.getByRole('region', { name: 'Stack trace' });
    expect(stack.getAttribute('dir')).toBe('ltr');
    expect(stack.className).toContain('font-mono');
    expect(stackOnScreen()).toBe(kept);
    expect(screen.getByText('412 MB')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Copy the stack' }));
    expect(await navigator.clipboard.readText()).toBe(`crash, build 1.4.2 (42)\nsamsung SM-A546E, Android 14, Conversation\n\n${kept}`);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Which report' }), '69');
    expect(stackOnScreen()).toBe('b\n\tat c.a(SourceFile:3)');
    expect(screen.getByText('Low')).toBeTruthy();
    expect(screen.queryByText('412 MB')).toBeNull();
  });

  it('says so when a report carries no stack', async () => {
    await open({ kind: 'memory', error: null, place: 'Conversation', samples: [sample({ stack: '' })] });
    expect(screen.getByText('This report has no stack')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Copy the stack' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Choose mapping.txt' })).toBeNull();
  });

  it('reads the stack with the build’s mapping, here alone: nothing of the file is sent', async () => {
    const user = userEvent.setup();
    const { fake } = await open({ samples: [sample(), sample({ id: '69', build: 41, buildName: '1.4.1' })] });
    const sent = fake.calls.length;
    const input = screen.getByLabelText('Choose mapping.txt', { selector: 'input' });
    await user.upload(input, onDisk(gzipSync(MAPPING), 'mapping.txt.gz'));
    await waitFor(() => expect(stackOnScreen()).toBe(readable));
    await user.click(screen.getByRole('button', { name: 'Copy the stack' }));
    expect(await navigator.clipboard.readText()).toContain(readable);
    await user.click(screen.getByRole('radio', { name: 'Shortened' }));
    expect(stackOnScreen()).toBe(kept);
    await user.click(screen.getByRole('radio', { name: 'Readable' }));
    // The mapping belongs to one build: another build's stack is not read with it.
    await user.selectOptions(screen.getByRole('combobox', { name: 'Which report' }), '69');
    expect(stackOnScreen()).toBe(kept);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Which report' }), '70');
    expect(stackOnScreen()).toBe(readable);
    await user.click(screen.getByRole('button', { name: 'Close the file' }));
    expect(stackOnScreen()).toBe(kept);
    expect(fake.calls).toHaveLength(sent);
  });

  it('says what is wrong with a file that does not fit, and takes the next one', async () => {
    const user = userEvent.setup();
    await open({ samples: [sample({ stack: 'java.lang.IllegalStateException\n\tat a.a(r8-map-id-0123456:2)' })] });
    const choose = (text: string) => user.upload(screen.getByLabelText('Choose mapping.txt', { selector: 'input' }), onDisk(text));
    await choose('a shopping list');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('This file is not a mapping.txt, or it is damaged.'));
    await choose(MAPPING);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('This file belongs to another build.'));
    await choose(MAPPING.replaceAll('eacaeea', '0123456'));
    await waitFor(() => expect(stackOnScreen()).toBe('java.lang.IllegalStateException\n\tat app.sample.Loader.fail(Loader.java:24)'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('gives the command that does the same outside the panel', async () => {
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByRole('button', { name: 'Copy the command' }));
    expect(await navigator.clipboard.readText()).toBe('retrace mapping.txt stack.txt');
  });

  it('is said to be solved in the next build, or one typed in Persian digits', async () => {
    const user = userEvent.setup();
    let now = detail();
    const { fake } = await open(
      {},
      {
        [ONE]: () => now,
        [SOLVED]: (call) => {
          const { build } = call.body as { build: number };
          now = detail({ state: 'solved', solvedBuild: build, solvedAt: '2026-12-30T10:00:00.000Z', solvedBy: { id: '1', displayName: 'Sara Owner' } });
          return { fault: fault({ state: 'solved', solvedBuild: build }) };
        },
      },
    );
    await user.click(screen.getByRole('button', { name: 'Solved' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    const field = dialog.getByLabelText('Build number');
    expect((field as HTMLInputElement).value).toBe('43');
    // A build that reported it is refused at the field, before anything is sent.
    await user.clear(field);
    await user.type(field, '42');
    await user.click(dialog.getByRole('button', { name: 'Solved' }));
    expect(await dialog.findByText('Build 42 itself reported this crash; enter a newer one.')).toBeTruthy();
    await user.clear(field);
    await user.type(field, 'next');
    await user.click(dialog.getByRole('button', { name: 'Solved' }));
    expect(await dialog.findByText('Enter the build as a number.')).toBeTruthy();
    expect(fake.of(SOLVED)).toHaveLength(0);
    await user.clear(field);
    await user.type(field, '۴۴');
    await user.click(dialog.getByRole('button', { name: 'Solved' }));
    expect(await screen.findByText(wholeText(`Sara Owner said it is solved in build 44 (${formatDateTime('2026-12-30T10:00:00.000Z', 'en')}). If that build or a newer one reports it, it opens again by itself.`))).toBeTruthy();
    expect(fake.of(SOLVED).map((call) => call.body)).toEqual([{ build: 44 }]);
    expect(screen.getByText('Solved in build 44')).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('shows the build that reported it in the meantime at the field', async () => {
    const user = userEvent.setup();
    let now = detail();
    await open(
      {},
      {
        [ONE]: () => now,
        [SOLVED]: () => {
          now = detail({ lastBuild: 43, lastBuildReports: 1 });
          return problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '/build', code: 'already_reported', message: 'That build reported it.' }] });
        },
      },
    );
    await user.click(screen.getByRole('button', { name: 'Solved' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    await user.click(dialog.getByRole('button', { name: 'Solved' }));
    expect(await dialog.findByText('Build 43 itself reported this crash; enter a newer one.')).toBeTruthy();
  });

  it('can be opened again', async () => {
    const user = userEvent.setup();
    const { fake } = await open({ state: 'solved', solvedBuild: 43, solvedAt: '2026-12-30T10:00:00.000Z', solvedBy: null }, { [SOLVED]: () => ({ fault: fault() }) });
    // The one who said so is gone: their name is not made up.
    expect(screen.getByText(/^It is marked solved in build 43/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Open again' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Open again' }));
    await waitFor(() => expect(fake.of(SOLVED).map((call) => call.body)).toEqual([{ build: null }]));
  });

  it('says that a newer build brought it back', async () => {
    await open({ state: 'returned', solvedBuild: 42, lastBuild: 44, returnedAt: '2026-12-30T08:00:00.000Z' });
    expect(screen.getByText(`It was said to be solved in build 42, but build 44 reported it again (${formatDateTime('2026-12-30T08:00:00.000Z', 'en')}).`)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Solved' })).toBeTruthy();
  });

  it('offers no change without system.write', async () => {
    signInAs(adminWith(['system.read'], ['ops']));
    await open();
    expect(screen.queryByRole('button', { name: 'Solved' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open again' })).toBeNull();
    // Reading the stack needs nothing more than the page.
    expect(screen.getByRole('button', { name: 'Choose mapping.txt' })).toBeTruthy();
  });

  it('says that a fault is gone, for one the server does not know and for an address that is none', async () => {
    const fake = api({ [ONE]: () => problem(404, 'not_found') });
    const view = renderPanel('/system/crashes/7', fake);
    expect(await screen.findByText('This crash was not found')).toBeTruthy();
    view.unmount();
    renderPanel('/system/crashes/nothing', fake);
    expect(await screen.findByText('This crash was not found')).toBeTruthy();
    expect(fake.calls.filter((call) => call.path.endsWith('/nothing'))).toEqual([]);
  });

  it('goes back to the list at the filter it was opened from', async () => {
    const { router } = renderPanel('/system/crashes?state=all&kind=crash', api());
    await userEvent.click((await faultRows())[0]!.querySelector('a')!);
    await screen.findByRole('heading', { level: 1, name: 'IllegalStateException' });
    await userEvent.click(within(screen.getByRole('main')).getAllByRole('link', { name: 'Crashes' })[0]!);
    expect(`${router.state.location.pathname}${router.state.location.search}`).toBe('/system/crashes?state=all&kind=crash');
  });

  it('reads in Persian with its own digits, the code and the stack still left to right', async () => {
    await open({}, {}, { locale: 'fa' });
    const fa = messages.fa;
    expect(document.documentElement.dir).toBe('rtl');
    const stack = screen.getByRole('region', { name: fa['crashes.stack.title'] });
    expect(stack.getAttribute('dir')).toBe('ltr');
    // The lines of the code stay as the program has them.
    expect(stack.textContent.trimEnd()).toBe(kept);
    expect(screen.getByRole('heading', { level: 1 }).querySelector('[dir="ltr"]')?.textContent).toBe('IllegalStateException');
    expect(screen.getAllByText('۱.۴.۲ (۴۲)').length).toBeGreaterThan(0);
    expect(screen.getByText('۲۱ در آخرین نسخه')).toBeTruthy();
    expect(screen.getByText('اندروید ۸.۱.۰')).toBeTruthy();
  });
});
