import { latestGoesBack, ownValue, type AdminChange, type AdminChangePart, type ControlId, type OrderValue } from '@app/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changePage, changeSentence, isClosing, stoodAt } from '../src/components/control/changeWords';
import { controlTitle } from '../src/components/control/words';
import { translate, type Translate } from '../src/i18n/translate';
import { closedAt } from '../src/lib/brakes';
import { mayGoBack } from '../src/lib/changes';
import { clockSkew } from '../src/lib/clock';
import { dayHeading, momentText } from '../src/lib/moments';
import { resetToastsForTests } from '../src/lib/toast';
import { changeOf, EVENING, HOUR, MINA, MINUTE, partOf, SAM, withWaysOut } from './brakeFixtures';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, wholeText, type Handler } from './panel';
import { signInRole } from './roles';

/**
 * `/control/changes`: every publish as one sentence, by day, and the way
 * back for each part of it. A part goes back only while nobody changed it
 * since; what cannot says why, and what somebody did meanwhile is said with
 * who and when and a way to look at it.
 */

const en: Translate = (key, values) => translate('en', key, values);
const fa: Translate = (key, values) => translate('fa', key, values);
const ago = (ms: number) => new Date(EVENING - ms).toISOString();
const from = (ms: number) => new Date(EVENING + ms).toISOString();
const DAY = 24 * HOUR;

const line = (id: string) => document.getElementById(`change-${id}`)!;
const inLine = (id: string) => within(line(id));
const there = () => waitFor(() => expect(document.querySelector('[data-slot="change"]')).not.toBeNull());
const glows = (id: string) => line(id).className.includes('row-found');
const buttonsOf = (id: string) => inLine(id).queryAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: EVENING });
  resetPanel();
  signInRole('admin');
});
afterEach(() => {
  act(() => resetToastsForTests());
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** The history as the API keeps it: pages of it, and an undo that puts a new line at its head. */
function historyApi(items: AdminChange[], others: Record<string, Handler> = {}) {
  const kept = [...items];
  const undo = (id: string, ids: readonly ControlId[]) => {
    const taken = kept.find((change) => change.id === id)!;
    const parts = taken.parts.filter((part) => ids.includes(part.id)).map((part): AdminChangePart => ({ ...part, before: part.after, after: part.before }));
    const change = changeOf('990', parts, { at: ago(0), admin: MINA, undoes: id });
    kept.unshift(change);
    return { change };
  };
  const api = fakeApi({
    'GET /v1/admin/changes': () => ({ items: latestGoesBack(kept), nextCursor: null }),
    ...Object.fromEntries(items.map(({ id }) => [`POST /v1/admin/changes/${id}/undo`, ({ body }) => undo(id, (body as { ids: ControlId[] }).ids)] satisfies [string, Handler])),
    ...others,
  });
  return { ...api, kept, undone: (id: string) => api.of(`POST /v1/admin/changes/${id}/undo`).map((call) => call.body) };
}

describe('the history', () => {
  it('says each publish in a sentence, by day, with who and when and what it was and became', async () => {
    const api = historyApi([
      changeOf('13', [partOf('open.sales', { untilAfter: from(2 * HOUR) })], { at: ago(HOUR) }),
      changeOf('12', [partOf('chat.view_once_days', { before: 14, after: 7 })], { at: ago(2 * HOUR), admin: SAM, note: 'Shorter for the holidays' }),
      changeOf('11', [partOf('calls.video')], { at: ago(DAY) }),
      changeOf('10', [partOf('chat.gif'), partOf('chat.nudge')], { at: ago(3 * DAY) }),
    ]);
    renderPanel('/control/changes', api);
    await there();
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual(['Today', 'Yesterday', 'Sunday, December 27']);
    expect(within(screen.getByRole('region', { name: 'Today' })).getAllByRole('listitem').map((item) => item.id)).toEqual(['change-13', 'change-12']);

    expect(line('13').textContent).toContain('Closed: Sales');
    expect(line('13').textContent).toContain('Mina · 4:30 PM');
    expect(line('13').textContent).toContain('Open');
    expect(line('13').textContent).toContain('Closed, until today at 7:30 PM');
    // A name somebody gave stands over what happened.
    const said = [...line('12').querySelectorAll('p')].map((p) => p.textContent);
    expect(said.slice(0, 3)).toEqual(['Shorter for the holidays', 'Changed: Time to open a view-once photo', 'Sam · 3:30 PM']);
    expect(line('12').textContent).toContain('14 days');
    expect(line('12').textContent).toContain('7 days');
    expect(line('11').textContent).toContain('Closed: Video calls');
    expect(line('10').textContent).toContain('2 controls of “Chats” changed');
    // Never a list of codes.
    for (const id of ['13', '12', '11', '10']) expect(line(id).textContent, id).not.toMatch(/open\.|calls\.|chat\./);
    expect(new Set(api.calls.map((call) => `${call.method} ${call.path}`))).toEqual(new Set(['GET /v1/admin/changes']));
  });

  it('takes one back with one press, and says so', async () => {
    const api = historyApi([changeOf('12', [partOf('chat.view_once_days', { before: 14, after: 7 })])]);
    renderPanel('/control/changes', api);
    await there();
    fireEvent.click(inLine('12').getByRole('button', { name: 'Take back: Time to open a view-once photo' }));
    await waitFor(() => expect(line('990')).not.toBeNull());
    expect(api.undone('12')).toEqual([{ ids: ['chat.view_once_days'] }]);
    expect(within(screen.getByRole('status')).getByText(wholeText('Taken back: Time to open a view-once photo.'))).toBeTruthy();
    // The undo is a line of its own that can be taken back too; the one it undid has nothing left to go back to.
    expect(line('990').textContent).toContain('Taken back: Time to open a view-once photo');
    expect(buttonsOf('990')).toEqual(['Take back: Time to open a view-once photo']);
    expect(line('12').textContent).toContain('Mina changed it again today at 5:30 PM.');
    expect(buttonsOf('12')).toEqual(['Look at Time to open a view-once photo']);
  });

  it('says where a campaign waits when what it stopped for is open again', async () => {
    const waits = 'A campaign that had stopped waits on its own page until you let it go on.';
    for (const [parts, said] of [
      [[partOf('open.campaigns')], 'Taken back: Push campaigns.'],
      [[partOf('open.pushes'), partOf('open.sales')], '2 changes taken back.'],
    ] as const) {
      const view = renderPanel('/control/changes', historyApi([changeOf('12', [...parts])]));
      await there();
      fireEvent.click(inLine('12').getByRole('button', { name: parts.length === 1 ? 'Take back: Push campaigns' : 'Take all back' }));
      await waitFor(() => expect(screen.getByRole('status').textContent).toContain(`${said} ${waits}`));
      view.unmount();
      act(() => resetToastsForTests());
      resetPanel();
      signInRole('admin');
    }
    // Sales have nothing that waits.
    renderPanel('/control/changes', historyApi([changeOf('12', [partOf('open.sales')])]));
    await there();
    fireEvent.click(inLine('12').getByRole('button', { name: 'Take back: Sales' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Taken back: Sales.'));
    expect(screen.getByRole('status').textContent).not.toContain(waits);
  });

  it('takes back a part and leaves its neighbours, or all of it at once', async () => {
    const parts = [partOf('chat.gif'), partOf('chat.nudge'), partOf('poem.daily')];
    const api = historyApi([changeOf('10', parts)]);
    renderPanel('/control/changes', api);
    await there();
    expect(line('10').textContent).toContain('3 controls changed, in Chats and Home');
    expect(buttonsOf('10')).toHaveLength(4);
    fireEvent.click(inLine('10').getAllByRole('button').find((button) => button.getAttribute('aria-label')?.includes('GIF'))!);
    await waitFor(() => expect(line('990')).not.toBeNull());
    expect(api.undone('10')).toEqual([{ ids: ['chat.gif'] }]);
    fireEvent.click(await inLine('10').findByRole('button', { name: 'Take all back' }));
    // «All» is what still can go back.
    await waitFor(() => expect(api.undone('10')).toEqual([{ ids: ['chat.gif'] }, { ids: ['chat.nudge', 'poem.daily'] }]));
  });

  it('says who changed it since when somebody was faster, and leads to what they did', async () => {
    const theirs = changeOf('14', [partOf('calls.video', { before: false, after: true })], { at: ago(MINUTE), admin: SAM });
    const mine = changeOf('13', [partOf('calls.video')]);
    const api = historyApi([mine], {
      'POST /v1/admin/changes/13/undo': () => {
        api.kept.unshift(theirs);
        return problem(409, 'conflict', { reason: 'changed_since', changed: { control: 'calls.video', admin: 'Sam', at: theirs.at } });
      },
    });
    renderPanel('/control/changes', api);
    await there();
    fireEvent.click(inLine('13').getByRole('button', { name: 'Take back: Video calls' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'This cannot simply be taken back' }));
    expect(dialog.getByText(wholeText('Sam changed it again today at 5:29 PM. Taking it back would undo that too, so have a look first.'))).toBeTruthy();
    await waitFor(() => expect(document.getElementById('change-14')).not.toBeNull());
    fireEvent.click(dialog.getByRole('button', { name: 'Have a look' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(glows('14')).toBe(true);
    expect(glows('13')).toBe(false);
    // And the older one is not offered again.
    expect(buttonsOf('13')).toEqual(['Look at Video calls']);
  });

  it('keeps what a refusal says until it is gone from the screen', async () => {
    withWaysOut();
    const api = historyApi([changeOf('13', [partOf('calls.video')])], {
      'POST /v1/admin/changes/13/undo': () => problem(409, 'conflict', { reason: 'changed_since', changed: { control: 'calls.video', admin: 'Sam', at: ago(MINUTE) } }),
    });
    renderPanel('/control/changes', api);
    await there();
    fireEvent.click(inLine('13').getByRole('button', { name: 'Take back: Video calls' }));
    const dialog = await screen.findByRole('dialog', { name: 'This cannot simply be taken back' });
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]!);
    await waitFor(() => expect(dialog.getAttribute('data-state')).toBe('closed'));
    expect(dialog.isConnected).toBe(true);
    expect(within(dialog).getByText(wholeText('Sam changed it again today at 5:29 PM. Taking it back would undo that too, so have a look first.'))).toBeTruthy();
  });

  it('asks before something is closed for everybody again, and for how long', async () => {
    const opened = changeOf('13', [partOf('open.sales', { before: false, after: true, untilBefore: from(2 * HOUR) })]);
    const api = historyApi([opened]);
    renderPanel('/control/changes', api);
    await there();
    expect(line('13').textContent).toContain('Opened: Sales');
    fireEvent.click(inLine('13').getByRole('button', { name: 'Take back: Sales' }));
    const asked = within(await screen.findByRole('alertdialog', { name: 'Close “Sales” again?' }));
    expect(asked.getByText('It stays closed until today at 7:30 PM.')).toBeTruthy();
    expect(api.undone('13')).toEqual([]);
    fireEvent.click(asked.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(api.undone('13')).toEqual([{ ids: ['open.sales'] }]));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('says why a part has no way back, without a button', async () => {
    renderPanel(
      '/control/changes',
      historyApi([
        changeOf('13', [partOf('open.sales', { before: false, after: true, back: 'over' })]),
        changeOf('12', [partOf('chat.gif', { back: 'same' })]),
        changeOf('11', [partOf('chat.view_once_days', { before: 90, after: 14, back: 'gone' })]),
        changeOf('10', [partOf('chat.nudge', { back: 'changed' })]),
      ]),
    );
    await there();
    expect(line('13').textContent).toContain('The time it was closed for is over.');
    expect(line('12').textContent).toContain('It is as it was before again.');
    expect(line('11').textContent).toContain('What it was before does not fit the app any more.');
    expect(line('10').textContent).toContain('It was changed again after this.');
    for (const id of ['13', '12', '11', '10']) expect(buttonsOf(id), id).toEqual([]);
  });

  it('names what was changed on other pages with a link, and offers no way back there', async () => {
    renderPanel(
      '/control/changes',
      historyApi([
        changeOf('14', [], { kind: 'plans', count: 3 }),
        changeOf('13', [], { kind: 'texts', count: 1, admin: SAM }),
        changeOf('12', [], { kind: 'setting', setting: 'photos.rules' }),
        changeOf('11', [], { kind: 'setting', setting: 'auth.sms_routing' }),
      ]),
    );
    await there();
    expect(line('14').textContent).toContain('“Plans” was changed 3 times');
    expect(inLine('14').getByRole('link', { name: 'Look at Plans' }).getAttribute('href')).toBe('/revenue/plans');
    expect(inLine('13').getByRole('link').getAttribute('href')).toBe('/content/i18n');
    expect(inLine('12').getByRole('link').getAttribute('href')).toBe('/moderation/photos');
    // A page of a permission this admin does not have is named, and not led to.
    expect(line('11').textContent).toContain('was changed');
    expect(inLine('11').queryByRole('link')).toBeNull();
    for (const id of ['14', '13', '12', '11']) expect(buttonsOf(id), id).toEqual([]);
  });

  it('names nobody where something went back by itself or could not be read', async () => {
    renderPanel(
      '/control/changes',
      historyApi([
        changeOf('13', [partOf('open.sales', { before: false, after: true, back: 'over', write: null })], { admin: null }),
        changeOf('12', [partOf('calls.video', { before: null, after: null, back: 'gone' })], { mended: true }),
      ]),
    );
    await there();
    expect(line('13').textContent).toContain('Its time was up and it opened: Sales');
    expect(line('13').textContent).not.toContain('Mina');
    expect(line('12').textContent).toContain('Could not be read and went back to the app’s own: Video calls');
    expect(buttonsOf('12')).toEqual([]);
  });

  it('offers only what this admin may change', async () => {
    // The day's poem is among the app's contents, the GIFs among its settings.
    const both = [changeOf('10', [partOf('chat.gif'), partOf('poem.daily')])];
    signInAs(adminWith(['config.read', 'dashboard.read'], ['viewer']));
    const view = renderPanel('/control/changes', historyApi(both));
    await there();
    expect(buttonsOf('10')).toEqual([]);
    // Nor does the page ask a reader to take something back.
    expect(screen.queryByText(/take back just that/)).toBeNull();
    expect(screen.getByText('What was changed in the app, when and by whom.')).toBeTruthy();
    view.unmount();
    resetPanel();
    signInAs(adminWith(['config.read', 'content.write'], ['editor']));
    renderPanel('/control/changes', historyApi(both));
    await there();
    expect(buttonsOf('10')).toEqual([`Take back: ${controlTitle(en, 'poem.daily')}`]);
    expect(screen.getByText(/take back just that/)).toBeTruthy();
  });

  it('knows across its pages what was changed last, and joins a line the end of a page cut in two', async () => {
    const texts = (id: string, count: number) => changeOf(id, [], { kind: 'texts', count, at: ago(2 * HOUR) });
    const first = [changeOf('30', [partOf('calls.video', { before: false, after: true })], { admin: SAM }), texts('29', 2)];
    const second = [texts('20', 3), changeOf('19', [partOf('calls.video')], { at: ago(DAY) })];
    const api = fakeApi({ 'GET /v1/admin/changes': ({ query }) => (query.cursor === 'c1' ? { items: second, nextCursor: null } : { items: first, nextCursor: 'c1' }) });
    renderPanel('/control/changes', api);
    await there();
    expect(line('29').textContent).toContain('was changed 2 times');
    fireEvent.click(screen.getByRole('button', { name: 'Older ones' }));
    await waitFor(() => expect(line('19')).not.toBeNull());
    expect(line('29').textContent).toContain('was changed 5 times');
    expect(document.getElementById('change-20')).toBeNull();
    // The server says of the second page what it knew of it alone; the first says somebody came after.
    expect(line('19').textContent).toContain('Sam changed it again today at 4:30 PM.');
    expect(buttonsOf('19')).toEqual(['Look at Video calls']);
    fireEvent.click(inLine('19').getByRole('button', { name: 'Look at Video calls' }));
    expect(glows('30')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Older ones' })).toBeNull();
  });

  it('shows a list as it was and as it became, under each other', async () => {
    const own = ownValue('tabs.order') as OrderValue;
    renderPanel('/control/changes', historyApi([changeOf('10', [partOf('tabs.order', { before: null, after: { ...own, order: [...own.order].reverse() } })])]));
    await there();
    const rows = [...line('10').querySelectorAll('dl > div')].map((row) => [row.querySelector('dt')!.textContent, row.querySelector('dd')!.textContent]);
    expect(rows.map(([side]) => side)).toEqual(['Before', 'After']);
    // Nothing was stored before: the app's own order stood.
    expect(rows[0]![1]).toMatch(/^Home.*Settings$/);
    expect(rows[1]![1]).toMatch(/^Settings.*Home$/);
  });

  it('is led to by a link to one change, which glows once', async () => {
    renderPanel('/control/changes#12', historyApi([changeOf('13', [partOf('chat.nudge')]), changeOf('12', [partOf('chat.gif')])]));
    await waitFor(() => expect(line('12') && glows('12')).toBe(true));
    expect(glows('13')).toBe(false);
  });

  it('says that nothing was changed yet, and what goes there', async () => {
    renderPanel('/control/changes', historyApi([]));
    await screen.findByText('Nothing was changed yet');
    expect(screen.getByText('Whatever is changed in the control centre comes here, and can be taken back.')).toBeTruthy();
  });

  it('tells a failed read apart from an empty history, and reads again', async () => {
    let broken = true;
    renderPanel('/control/changes', fakeApi({ 'GET /v1/admin/changes': () => (broken ? problem(400, 'validation_failed') : { items: [changeOf('12', [partOf('chat.gif')])], nextCursor: null }) }));
    const again = await screen.findByRole('button', { name: 'Try again' });
    broken = false;
    fireEvent.click(again);
    await there();
  });

  it('reads as Persian sentences', async () => {
    renderPanel('/control/changes', historyApi([changeOf('13', [partOf('open.sales', { untilAfter: from(2 * HOUR) })], { admin: { id: '4', displayName: 'نگار' } }), changeOf('12', [partOf('chat.gif'), partOf('chat.nudge')], { at: ago(DAY) })]), { locale: 'fa' });
    await there();
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual(['امروز', 'دیروز']);
    expect(line('13').textContent).toContain('بسته تا امروز ساعت ۱۹:۳۰');
    expect(line('12').textContent).toContain('عوض شد');
    expect(line('13').textContent).not.toMatch(/[0-9a-zA-Z·]/);
  });
});

describe('what a change says', () => {
  const say = (change: AdminChange) => changeSentence(en, 'en', change);
  const only = (id: ControlId, over: Partial<AdminChangePart>, change: Partial<AdminChange> = {}) => say(changeOf('1', [partOf(id, over)], change));

  it('is one sentence for each thing that can happen', () => {
    expect(only('open.sales', {})).toBe('Closed: Sales');
    expect(only('open.sales', { before: false, after: null })).toBe('Opened: Sales');
    expect(only('open.sales', { before: false, after: false, untilAfter: from(HOUR) })).toBe('Another time to open: Sales');
    expect(only('app.closed', { before: null, after: true })).toBe('Closed: The whole app');
    expect(only('chat.gif', { before: null, after: true })).toMatch(/^Switched on: /);
    expect(only('chat.gif', { before: true, after: null })).toMatch(/^Switched off: /);
    expect(only('chat.view_once_days', { after: 3 })).toBe('Changed: Time to open a view-once photo');
    expect(only('open.sales', { before: false, after: true }, { undoes: '5' })).toBe('Taken back: Sales');
    expect(only('chat.gif', { before: true, after: false }, { admin: null })).toMatch(/^Its time was up and it went back: /);
    expect(say(changeOf('1', [partOf('open.sales'), partOf('open.uploads')]))).toBe('Closed: Sales and New photos and videos');
    expect(say(changeOf('1', [partOf('open.sales'), partOf('chat.gif')]))).toMatch(/^2 controls changed, in /);
    expect(say(changeOf('1', [partOf('open.sales'), partOf('open.uploads'), partOf('chat.gif')], { undoes: '4' }))).toBe('3 changes were taken back');
    expect(say(changeOf('1', [], { kind: 'products' }))).toBe('“Packs and prices” was changed');
  });

  it('is red only where something was closed', () => {
    const is = (...parts: AdminChangePart[]) => isClosing(changeOf('1', parts));
    expect(is(partOf('open.sales'))).toBe(true);
    expect(is(partOf('open.sales'), partOf('open.uploads'))).toBe(true);
    expect(is(partOf('open.sales', { before: false, after: true }))).toBe(false);
    expect(is(partOf('open.sales', { before: false, after: false }))).toBe(false);
    expect(is(partOf('open.sales'), partOf('chat.gif'))).toBe(false);
    expect(is(partOf('chat.gif'))).toBe(false);
    expect(isClosing(changeOf('1', [], { kind: 'plans' }))).toBe(false);
  });

  it('leads a setting that is no control to the page it is changed on', () => {
    const path = (setting: string) => changePage(changeOf('1', [], { kind: 'setting', setting }))?.path;
    expect(path('deck.quick_pass_ms')).toBe('app/config');
    expect(path('deck.weights')).toBe('growth/deck');
    expect(path('providers.sms')).toBe('app/providers');
    expect(path('brand')).toBe('app/brand');
    expect(path('something.new')).toBe('app/config');
    expect(changePage(changeOf('1', [partOf('open.sales')]))).toBeUndefined();
  });

  it('says a value in the control’s own words, with the moment it ends', () => {
    expect(stoodAt(fa, 'fa', 'open.sales', false, from(16 * HOUR), EVENING)).toBe('بسته تا فردا ساعت ۹:۳۰');
    expect(stoodAt(fa, 'fa', 'open.sales', null, null, EVENING)).toBe('باز');
    expect(stoodAt(en, 'en', 'app.closed', null, null, EVENING)).toBe('Open');
    expect(stoodAt(en, 'en', 'chat.view_once_days', 14, null, EVENING)).toBe('14 days');
  });
});

describe('what can go back', () => {
  it('is only the last change of a control, whatever the server knew of one page', () => {
    const back = (changes: AdminChange[]) => latestGoesBack(changes).map((change) => change.parts.map((part) => part.back));
    expect(back([changeOf('3', [partOf('chat.gif')]), changeOf('2', [partOf('chat.gif'), partOf('chat.nudge')]), changeOf('1', [partOf('chat.nudge')])])).toEqual([['yes'], ['changed', 'yes'], ['changed']]);
    // What is as it was before again stays that.
    expect(back([changeOf('3', [partOf('chat.gif')]), changeOf('2', [partOf('chat.gif', { back: 'same' })])])).toEqual([['yes'], ['same']]);
  });

  it('is offered to who may change that part', () => {
    const may = (permissions: Parameters<typeof adminWith>[0], part: AdminChangePart) => mayGoBack(adminWith(permissions), part);
    expect(may(['config.write'], partOf('open.sales'))).toBe(true);
    expect(may(['config.read'], partOf('open.sales'))).toBe(false);
    expect(may(['config.write'], partOf('open.sales', { back: 'changed' }))).toBe(false);
    expect(may(['config.write'], partOf('open.sales', { write: null }))).toBe(false);
    expect(mayGoBack(null, partOf('open.sales'))).toBe(false);
  });
});

describe('times', () => {
  it('are Tehran’s, beside today', () => {
    // 23:10 in Tehran: what is tomorrow there is tomorrow, whatever the clock of the reader says.
    const night = Date.parse('2026-12-30T19:40:00.000Z');
    expect(momentText(fa, night, night, 'fa')).toBe('امروز ساعت ۲۳:۱۰');
    expect(momentText(fa, night + HOUR, night, 'fa')).toBe('فردا ساعت ۰:۱۰');
    expect(momentText(fa, night - DAY, night, 'fa')).toBe('دیروز ساعت ۲۳:۱۰');
    expect(momentText(fa, night + 3 * DAY, night, 'fa')).toBe('۱۲ دی ساعت ۲۳:۱۰');
    expect(momentText(en, night + 3 * DAY, night, 'en')).toBe('January 2, 2027 at 11:10 PM');
    expect(dayHeading(fa, night - 3 * DAY, night, 'fa')).toBe('یکشنبه، ۶ دی');
    expect(dayHeading(en, night, night, 'en')).toBe('Today');
  });

  it('of a brake are the server’s: what is over is open, whoever read it when', () => {
    const list = [
      { id: 'open.sales', until: from(1_000) },
      { id: 'open.uploads', until: null },
      { id: 'calls.video', until: from(0) },
    ];
    expect(closedAt(list, EVENING)).toEqual([
      { id: 'open.sales', untilMs: EVENING + 1_000, leftMs: 1_000 },
      { id: 'open.uploads', untilMs: null, leftMs: null },
    ]);
    expect(closedAt(list, EVENING + 1_000).map((it) => it.id)).toEqual(['open.uploads']);
    expect(closedAt(undefined, EVENING)).toEqual([]);
    expect(clockSkew(from(0), EVENING - 10 * MINUTE)).toBe(10 * MINUTE);
    expect(clockSkew(from(0), EVENING + 5_000)).toBe(-5_000);
    // Nothing answered yet, or an answer without a time: this machine's clock.
    expect(clockSkew(undefined, EVENING)).toBe(0);
    expect(clockSkew(from(0), 0)).toBe(0);
  });
});
