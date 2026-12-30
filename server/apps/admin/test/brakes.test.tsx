import { readFileSync } from 'node:fs';
import path from 'node:path';
import { brakeIds, type BrakeId } from '@app/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { compile } from 'tailwindcss';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rowId } from '../src/components/control/row';
import { controlTitle } from '../src/components/control/words';
import { translate, type Translate } from '../src/i18n/translate';
import { queryClient } from '../src/lib/queries';
import { statsKeys } from '../src/lib/stats';
import { resetToastsForTests } from '../src/lib/toast';
import { brakesApi, changeOf, EVENING, HOUR, MADE, MINUTE, partOf, SAM, shut, withWaysOut } from './brakeFixtures';
import { adminWith, problem, renderPanel, resetPanel, signInAs, wholeText } from './panel';
import { signInRole } from './roles';

/**
 * `/control/brakes`, one row a thing that can be closed for a time, and the
 * red line that stands on every page while something is closed: for how
 * long is chosen before the button, nothing else ends it but its time or a
 * hand, and only who may change the settings finds a button.
 */

const en: Translate = (key, values) => translate('en', key, values);
const row = (id: BrakeId) => document.getElementById(rowId(id))!;
const inRow = (id: BrakeId) => within(row(id));
const isShut = (id: BrakeId) => row(id).hasAttribute('data-closed');
const there = () => waitFor(() => expect(row('app.closed')).not.toBeNull());
const strip = () => document.querySelector<HTMLElement>('[data-slot="brake-strip"]');
const lead = () => document.querySelector('[data-slot="page-header"] p')?.textContent;
const notices = () => screen.getByRole('status').textContent;
/** Lets the server's clock and this one move on; what counts down looks at it once a second. */
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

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

describe('the brakes', () => {
  it('lie open, one row a thing: what people see while it is closed, what goes on, and one button', async () => {
    const api = brakesApi();
    renderPanel('/control/brakes', api);
    await there();
    for (const id of brakeIds) {
      expect(isShut(id), id).toBe(false);
      expect(row(id).textContent, id).toContain(controlTitle(en, id));
      expect(row(id).textContent, id).toContain('While closed, ');
      expect(row(id).textContent, id).not.toContain(id);
      expect(inRow(id).getAllByRole('button').map((button) => button.getAttribute('aria-label')), id).toEqual([`Close: ${controlTitle(en, id)}`]);
    }
    expect(document.querySelectorAll('[data-slot="brake-row"]')).toHaveLength(brakeIds.length);
    expect(lead()).toMatch(/^Everything is open\./);
    expect(strip()).toBeNull();
    // How soon it works, in words.
    const soon = screen.getByRole('region', { name: 'How soon it works' }).textContent;
    expect(soon).toContain('On the server at once.');
    expect(soon).toContain('On open phones within 2 to 10 minutes.');
    // How many are in the app stands where closing the whole of it is decided.
    expect(row('app.closed').textContent).toContain('1,384 people are in the app right now.');
    expect(new Set(api.asked())).toEqual(new Set(['GET /v1/admin/brakes']));
  });

  it('promise an hourly reminder only where one can be sent', async () => {
    const how = async () => (await screen.findByRole('region', { name: 'How soon it works' })).textContent;
    const view = renderPanel('/control/brakes', brakesApi());
    expect(await how()).toContain('a reminder comes every hour.');
    view.unmount();
    resetPanel();
    signInRole('admin');
    renderPanel('/control/brakes', brakesApi({}, {}, false));
    expect(await how()).toContain('No hourly reminder comes');
    expect(await how()).not.toContain('a reminder comes every hour.');
  });

  it('close for a time that is chosen before the button, three hours if nobody chooses', async () => {
    const api = brakesApi();
    renderPanel('/control/brakes', api);
    await there();
    fireEvent.click(inRow('open.sales').getByRole('button', { name: 'Close: Sales' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Close “Sales”?' }));
    const times = dialog.getAllByRole<HTMLInputElement>('radio');
    expect(times.map((time) => [time.closest('label')!.textContent, time.checked])).toEqual([
      ['1 hourtoday at 6:30 PM', false],
      ['3 hourstoday at 8:30 PM', true],
      ['Until tomorrow morningtomorrow at 9:00 AM', false],
      ['Until I open itdoes not open by itself', false],
    ]);
    // Nothing is closed by looking.
    expect(api.of('POST /v1/admin/brakes/close')).toHaveLength(0);
    fireEvent.click(times[2]!);
    fireEvent.click(dialog.getByRole('button', { name: 'Close: Sales' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.of('POST /v1/admin/brakes/close').map((call) => call.body)).toEqual([{ ids: ['open.sales'], for: 'morning' }]);
    expect(isShut('open.sales')).toBe(true);
    expect(row('open.sales').textContent).toContain('Closed');
    expect(row('open.sales').textContent).toContain('Since today at 5:30 PM, by Mina');
    expect(row('open.sales').textContent).toContain('15:30:00');
    expect(row('open.sales').textContent).toContain('Opens by itself tomorrow at 9:00 AM');
    expect(notices()).toContain('Closed: Sales.');
    expect(lead()).toBe('Closed now: Sales. The rest of the app works as ever.');
    // The line on every page stands here too, without a second way to where one is.
    expect(strip()!.textContent).toContain('Closed: Sales');
    expect(isShut('open.signups')).toBe(false);
  });

  it('offer to close the sign-ups with the photos, because nobody finishes signing up without one', async () => {
    const api = brakesApi();
    renderPanel('/control/brakes?close=open.uploads', api);
    const dialog = within(await screen.findByRole('dialog', { name: 'Close “New photos and videos”?' }));
    const too = dialog.getByRole<HTMLInputElement>('checkbox', { name: 'Close new sign-ups too' });
    expect(too.checked).toBe(false);
    fireEvent.click(too);
    fireEvent.click(dialog.getByRole('button', { name: 'Close: New photos and videos' }));
    await waitFor(() => expect(isShut('open.uploads') && isShut('open.signups')).toBe(true));
    expect(api.of('POST /v1/admin/brakes/close').map((call) => call.body)).toEqual([{ ids: ['open.uploads', 'open.signups'], for: 'three_hours' }]);
    expect(notices()).toContain('Closed: New photos and videos and New sign-ups.');
    // Two are named, more are counted.
    expect(lead()).toContain('New sign-ups and New photos and videos');
  });

  it('do not offer it when the sign-ups are closed already', async () => {
    renderPanel('/control/brakes?close=open.uploads', brakesApi({ 'open.signups': shut(HOUR) }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Close “New photos and videos”?' }));
    expect(dialog.queryByRole('checkbox')).toBeNull();
  });

  it('say that closed sign-ups go on costing codes, how many, and where that is set for who may', async () => {
    const view = renderPanel('/control/brakes?close=open.signups', brakesApi());
    const dialog = await screen.findByRole('dialog', { name: 'Close “New sign-ups”?' });
    expect(dialog.textContent).toContain('It does not save the cost of codes');
    expect(dialog.textContent).toContain('Their limits are 5 a day for each number and 5,000 an hour for all of Iran.');
    expect(within(dialog).getByText('It works at once.')).toBeTruthy();
    // An admin of the settings does not read the services' accounts.
    expect(within(dialog).queryByRole('link')).toBeNull();
    view.unmount();
    resetPanel();
    signInRole('superadmin');
    renderPanel('/control/brakes?close=open.signups', brakesApi());
    const owners = within(await screen.findByRole('dialog', { name: 'Close “New sign-ups”?' }));
    expect(owners.getByRole('link', { name: 'Which numbers get a code' }).getAttribute('href')).toBe('/app/providers');
  });

  it('close the whole app with the owner’s own words, which stay for the next time', async () => {
    const api = brakesApi();
    renderPanel('/control/brakes?close=app.closed', api);
    const dialog = within(await screen.findByRole('dialog', { name: 'Close “The whole app”?' }));
    expect(dialog.getByText('1,384 people are in the app right now.')).toBeTruthy();
    fireEvent.change(dialog.getByRole('textbox', { name: 'What people read, in Persian (optional)' }), { target: { value: '  تا یک ساعت دیگر برمی‌گردیم  ' } });
    fireEvent.click(dialog.getByRole('radio', { name: /^1 hour/ }));
    fireEvent.click(dialog.getByRole('button', { name: 'Close: The whole app' }));
    await waitFor(() => expect(isShut('app.closed')).toBe(true));
    expect(api.of('POST /v1/admin/brakes/close').map((call) => call.body)).toEqual([{ ids: ['app.closed'], for: 'hour', message: { fa: 'تا یک ساعت دیگر برمی‌گردیم' } }]);
    expect(lead()).toBe('The whole app is closed now.');
    // What it says to people stands here for as long; who is in the app does not.
    expect(row('app.closed').textContent).toContain('People read this now: “تا یک ساعت دیگر برمی‌گردیم”');
    expect(row('app.closed').textContent).not.toContain('in the app right now');
    fireEvent.click(await inRow('app.closed').findByRole('button', { name: 'Keep closed longer: The whole app' }));
    const again = within(await screen.findByRole('dialog', { name: 'How long does “The whole app” stay closed?' }));
    expect(again.getByRole<HTMLTextAreaElement>('textbox').value).toBe('تا یک ساعت دیگر برمی‌گردیم');
  });

  it('count down to their moment and lie open then, with nobody there', async () => {
    const api = brakesApi({ 'open.sales': shut(90_000), 'calls.video': shut(null, { closedBy: null }) });
    renderPanel('/control/brakes', api);
    await there();
    const { length } = api.asked();
    expect(row('open.sales').textContent).toContain('1:30until it opens');
    expect(row('calls.video').textContent).toContain('Stays closed until you open it');
    expect(row('calls.video').textContent).toContain('Since today at 5:20 PM');
    later(30_000);
    await waitFor(() => expect(row('open.sales').textContent).toContain('1:00until it opens'));
    later(MINUTE);
    await waitFor(() => expect(isShut('open.sales')).toBe(false));
    expect(inRow('open.sales').getByRole('button', { name: 'Close: Sales' })).toBeTruthy();
    // The other waits for a hand.
    expect(isShut('calls.video')).toBe(true);
    expect(strip()!.textContent).toContain('Closed: Video calls');
    expect(api.asked()).toHaveLength(length);
  });

  it('that wait for a hand can be given an end, which is not called longer', async () => {
    const api = brakesApi({ 'calls.video': shut(null) });
    renderPanel('/control/brakes', api);
    await there();
    expect(inRow('calls.video').queryByRole('button', { name: /^Keep closed longer/ })).toBeNull();
    fireEvent.click(inRow('calls.video').getByRole('button', { name: 'Let it open by itself: Video calls' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'How long does “Video calls” stay closed?' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Keep it closed' }));
    await waitFor(() => expect(row('calls.video').textContent).toContain('3:00:00until it opens'));
    expect(api.of('POST /v1/admin/brakes/close').map((call) => call.body)).toEqual([{ ids: ['calls.video'], for: 'three_hours' }]);
    expect(await inRow('calls.video').findByRole('button', { name: 'Keep closed longer: Video calls' })).toBeTruthy();
  });

  it('open at once with one press, and the notice takes that back', async () => {
    const closing = changeOf('901', [partOf('open.sales')], { undoes: MADE });
    const api = brakesApi({ 'open.sales': shut(HOUR) }, { [`POST /v1/admin/changes/${MADE}/undo`]: () => ({ change: closing }) });
    renderPanel('/control/brakes', api);
    await there();
    fireEvent.click(inRow('open.sales').getByRole('button', { name: 'Open: Sales' }));
    await waitFor(() => expect(isShut('open.sales')).toBe(false));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.of('POST /v1/admin/brakes/open').map((call) => call.body)).toEqual([{ ids: ['open.sales'] }]);
    const status = within(screen.getByRole('status'));
    expect(status.getByText(wholeText('Open again: Sales.'))).toBeTruthy();
    fireEvent.click(status.getByRole('button', { name: 'Take back' }));
    await status.findByText(wholeText('Taken back: Sales.'));
    expect(api.of(`POST /v1/admin/changes/${MADE}/undo`).map((call) => call.body)).toEqual([{ ids: ['open.sales'] }]);
  });

  it('say that a campaign waits for a word of its own when the brake of the campaigns opens', async () => {
    renderPanel('/control/brakes', brakesApi({ 'open.campaigns': shut(HOUR) }));
    await there();
    fireEvent.click(inRow('open.campaigns').getByRole('button', { name: 'Open: Push campaigns' }));
    await waitFor(() => expect(notices()).toContain('A campaign that had stopped waits on its own page until you let it go on.'));
  });

  it('let the question leave as it stood, and ask the next one anew', async () => {
    withWaysOut();
    renderPanel('/control/brakes', brakesApi());
    await there();
    fireEvent.click(inRow('open.uploads').getByRole('button', { name: 'Close: New photos and videos' }));
    const dialog = await screen.findByRole('dialog', { name: 'Close “New photos and videos”?' });
    fireEvent.click(within(dialog).getByRole('radio', { name: /^1 hour/ }));
    fireEvent.click(within(dialog).getByRole('checkbox'));
    const stood = () => [...dialog.querySelectorAll('h2, legend, label, footer p')].map((node) => node.textContent);
    const before = stood();
    expect(before.length).toBeGreaterThan(6);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close: New photos and videos' }));
    await waitFor(() => expect(dialog.getAttribute('data-state')).toBe('closed'));
    await waitFor(() => expect(isShut('open.signups')).toBe(true));
    expect(dialog.isConnected).toBe(true);
    expect(stood()).toEqual(before);
    fireEvent.click(document.querySelector<HTMLElement>(`[id="${rowId('open.sales')}"] button`)!);
    const next = await screen.findByRole('dialog', { name: 'Close “Sales”?' });
    expect(within(next).getByRole<HTMLInputElement>('radio', { name: /^3 hours/ }).checked).toBe(true);
    expect(within(next).getByRole<HTMLButtonElement>('button', { name: 'Close: Sales' }).disabled).toBe(false);
  });

  it('say in the dialog what was refused, and close nothing', async () => {
    const api = brakesApi({}, { 'POST /v1/admin/brakes/close': () => problem(429, 'rate_limited') });
    renderPanel('/control/brakes?close=open.sales', api);
    const dialog = within(await screen.findByRole('dialog', { name: 'Close “Sales”?' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Close: Sales' }));
    expect(await dialog.findByRole('alert')).toBeTruthy();
    expect(isShut('open.sales')).toBe(false);
    expect(dialog.getByRole<HTMLButtonElement>('button', { name: 'Close: Sales' }).disabled).toBe(false);
  });

  it('bring a refusal into sight, which a long question has under the buttons of a phone', async () => {
    const intoView = vi.spyOn(Element.prototype, 'scrollIntoView');
    renderPanel('/control/brakes?close=open.signups', brakesApi({}, { 'POST /v1/admin/brakes/close': () => problem(429, 'rate_limited') }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Close “New sign-ups”?' }));
    intoView.mockClear();
    fireEvent.click(dialog.getByRole('button', { name: 'Close: New sign-ups' }));
    const refusal = await dialog.findByRole('alert');
    const brought = () => intoView.mock.contexts.filter((node) => node === refusal).length;
    const asItCame = brought();
    expect(asItCame).toBeGreaterThan(0);
    expect(intoView).toHaveBeenLastCalledWith({ block: 'nearest' });
    // Whatever is done after it leaves the sheet where it stands.
    fireEvent.click(dialog.getAllByRole('radio')[0]!);
    expect(brought()).toBe(asItCame);
  });

  it('are only looked at by who may not change the settings: no button, and no dialog by a link', async () => {
    signInAs(adminWith(['config.read', 'dashboard.read'], ['viewer']));
    const api = brakesApi({ 'open.sales': shut(HOUR), 'open.pushes': shut(null) });
    renderPanel('/control/brakes?close=open.uploads', api);
    await there();
    for (const id of brakeIds) expect(inRow(id).queryAllByRole('button'), id).toEqual([]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('You can look at the brakes. Closing and opening needs another role.')).toBeTruthy();
    expect(row('open.sales').textContent).toContain('1:00:00');
    // Not «until you open it» to somebody who cannot.
    expect(row('open.pushes').textContent).toContain('Stays closed until somebody opens it');
    expect(within(strip()!).queryByRole('button')).toBeNull();
  });

  it('are read again when somebody else closed one meanwhile', async () => {
    const api = brakesApi();
    renderPanel('/control/brakes', api);
    await there();
    const { length } = api.asked();
    api.kept.set('calls.voice', { ...api.kept.get('calls.voice')!, ...shut(HOUR, { closedBy: SAM }) });
    later(MINUTE);
    await act(() => queryClient.invalidateQueries({ queryKey: statsKeys.live }));
    await waitFor(() => expect(isShut('calls.voice')).toBe(true));
    expect(row('calls.voice').textContent).toContain('by Sam');
    expect(api.asked().slice(length)).toEqual(['GET /v1/admin/brakes']);
  });

  it('are led to by a link, which glows once', async () => {
    renderPanel('/control/brakes#open.first_messages', brakesApi());
    await waitFor(() => expect(row('open.first_messages')?.className).toContain('row-found'));
    expect(row('open.sales').className).not.toContain('row-found');
  });

  it('count whoever is in the app with a verb that is right for one and for many', async () => {
    const { live } = await import('./statsFixtures');
    for (const [online, said] of [[1, 'الان ۱ نفر در اپ دارید.'], [1384, 'الان ۱٬۳۸۴ نفر در اپ دارید.']] as const) {
      const view = renderPanel('/control/brakes', brakesApi({}, { 'GET /v1/admin/stats/live': () => live({ online }) }), { locale: 'fa' });
      await waitFor(() => expect(row('app.closed')?.textContent).toContain(said));
      view.unmount();
      resetPanel();
      signInRole('admin');
    }
  });

  it('read as a Persian sentence, in Tehran’s time and with its digits', async () => {
    renderPanel('/control/brakes', brakesApi({ 'open.sales': shut(3 * HOUR, { closedBy: { id: '4', displayName: 'نگار' } }) }), { locale: 'fa' });
    await there();
    expect(row('open.sales').textContent).toContain('نگار امروز ساعت ۱۷:۲۰ آن را بست.');
    expect(row('open.sales').textContent).toContain('۳:۰۰:۰۰');
    expect(row('open.sales').textContent).toContain('امروز ساعت ۲۰:۳۰ خودش باز می‌شود');
    expect(inRow('open.sales').getByRole('button', { name: 'باز کن: فروش' }).textContent).toBe('باز کن');
    expect(inRow('open.sales').getByRole('button', { name: 'بیشتر بسته بماند: فروش' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('ترمز');
  });
});

describe('the red line on every page', () => {
  const page = '/me/security';

  it('is not there while everything is open', async () => {
    renderPanel(page, brakesApi());
    await screen.findByRole('navigation', { name: 'Sections' });
    await waitFor(() => expect(queryClient.getQueryData(statsKeys.live)).toBeDefined());
    expect(strip()).toBeNull();
  });

  it('names what is closed and until when, opens it with one press, and asks nothing of its own', async () => {
    const api = brakesApi({ 'open.first_messages': shut(HOUR) });
    renderPanel(page, api);
    await waitFor(() => expect(strip()).not.toBeNull());
    expect(strip()!.textContent).toBe('Closed: Messages before a match1:00:00opens today at 6:30 PMOpen');
    expect(within(strip()!).getByRole('link', { name: 'Closed: Messages before a match' }).getAttribute('href')).toBe('/control/brakes#open.first_messages');
    expect(api.asked().filter((call) => call.includes('brakes'))).toEqual([]);
    fireEvent.click(within(strip()!).getByRole('button', { name: 'Open: Messages before a match' }));
    await waitFor(() => expect(strip()).toBeNull());
    expect(api.of('POST /v1/admin/brakes/open').map((call) => call.body)).toEqual([{ ids: ['open.first_messages'] }]);
  });

  it('counts several, names them, and leads to their page', async () => {
    renderPanel(page, brakesApi({ 'open.sales': shut(HOUR), 'open.uploads': shut(null) }));
    await waitFor(() => expect(strip()).not.toBeNull());
    expect(strip()!.textContent).toContain('2 things are closed');
    expect(strip()!.textContent).toContain('New photos and videos and Sales');
    expect(within(strip()!).queryByRole('button')).toBeNull();
    expect(within(strip()!).getByRole('link', { name: 'To the brakes' }).getAttribute('href')).toBe('/control/brakes');
  });

  it('is gone the moment the time is up', async () => {
    renderPanel(page, brakesApi({ 'open.sales': shut(5_000) }));
    await waitFor(() => expect(strip()).not.toBeNull());
    later(4_000);
    await waitFor(() => expect(strip()!.textContent).toContain('0:01'));
    later(1_000);
    await waitFor(() => expect(strip()).toBeNull());
  });

  it('tells a helper what is closed, without a button or a way to a page they do not have', async () => {
    signInRole('support');
    renderPanel(page, brakesApi({ 'open.sales': shut(HOUR) }));
    await waitFor(() => expect(strip()).not.toBeNull());
    expect(strip()!.textContent).toContain('Closed: Sales');
    expect(within(strip()!).queryByRole('button')).toBeNull();
    expect(within(strip()!).queryByRole('link')).toBeNull();
  });

  it('names several to a helper on a phone too: the page that lists them is not theirs', async () => {
    signInRole('support');
    renderPanel(page, brakesApi({ 'open.sales': shut(HOUR), 'open.uploads': shut(null) }));
    await waitFor(() => expect(strip()).not.toBeNull());
    expect(strip()!.textContent).toContain('2 things are closed');
    expect(within(strip()!).getByText('New photos and videos and Sales').className).not.toContain('sr-only');
  });

  it('steps aside with the bar of places while something is typed on a phone, whatever they wear themselves', async () => {
    renderPanel(page, brakesApi({ 'open.sales': shut(HOUR) }));
    await waitFor(() => expect(strip()).not.toBeNull());
    const css = readFileSync(path.resolve(import.meta.dirname, '../src/index.css'), 'utf8');
    const [, which, how] = /:focus\) \{\s*--shell-foot: 0px;\s*& ([^{]+) \{([^}]+)\}/.exec(css)!;
    const aside = [...document.querySelectorAll<HTMLElement>(which!)];
    expect(aside.map((each) => each.dataset.slot).sort()).toEqual(['brake-strip', 'phone-bar']);
    // The rule is in the base layer: what a class of theirs sets too (they are both `flex`) wins over it.
    const { build } = await compile('@theme { --breakpoint-lg: 64rem; } @tailwind utilities;');
    const own = build(aside.flatMap((each) => [...each.classList]));
    expect(own).toMatch(/\sdisplay: flex;/);
    for (const [property] of how!.matchAll(/[a-z-]+(?=:)/g)) expect(own).not.toMatch(new RegExp(`\\s${property}:`));
  });

  it('counts by the server’s clock on a phone whose own is ten minutes behind', async () => {
    const api = brakesApi({ 'open.sales': shut(HOUR) });
    const answered = new Date(EVENING).toISOString();
    vi.setSystemTime(EVENING - 10 * MINUTE);
    const { live } = await import('./statsFixtures');
    renderPanel(page, brakesApi({}, { 'GET /v1/admin/stats/live': () => live({ at: answered, queues: null, closed: [{ id: 'open.sales', until: api.kept.get('open.sales')!.until }] }) }));
    await waitFor(() => expect(strip()).not.toBeNull());
    expect(strip()!.textContent).toContain('1:00:00');
  });
});
