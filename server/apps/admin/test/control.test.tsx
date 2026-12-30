import { CONTROL_NOTE_MAX, controlIds, controlOf, controlScreens, ownValue, type AdminControlChange, type ControlId, type ControlScreen, type ControlValue, type Locale } from '@app/shared';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { controlIcons, screenIcons } from '../src/components/control/icons';
import { rowId } from '../src/components/control/row';
import { amount, controlHint, controlTitle, partName, partsOf, screenName, valueText, type NumberControlId } from '../src/components/control/words';
import type { Looked } from '../src/components/preview/looked';
import { PhonePreview } from '../src/components/preview/PhonePreview';
import { I18nProvider } from '../src/i18n/I18nProvider';
import { messages } from '../src/i18n/messages';
import { translate, type Translate } from '../src/i18n/translate';
import { changeControl, controlDraft, draftedValues, dropDraft } from '../src/lib/controls';
import { signedOut } from '../src/lib/session';
import { resetToastsForTests } from '../src/lib/toast';
import { changeOf, partOf } from './brakeFixtures';
import { centreIds, controlItem as item, controlsApi, permissionOf } from './controlFixtures';
import { adminWith, problem, renderPanel, resetPanel, signInAs, wholeText } from './panel';

/**
 * `/control`, the control centre: the controls of each place of the app,
 * the draft that waits until it is published, one write for all of it, and
 * the phone beside the page that wears it.
 */

const translator = (locale: Locale): Translate => (key, values) => translate(locale, key, values);
const row = (id: ControlId) => within(document.getElementById(rowId(id))!);
const pressable = (button: HTMLElement) => !(button as HTMLButtonElement).disabled;
/** The page with its rows there. */
const loaded = (id: ControlId) => waitFor(() => expect(document.getElementById(rowId(id))).not.toBeNull());
const capsule = () => document.querySelector<HTMLElement>('[data-slot="save-capsule"]');
const place = (name: RegExp) => fireEvent.click(screen.getByRole('tab', { name }));
const review = async () => {
  fireEvent.click(within(capsule()!).getByRole('button', { name: 'Look and publish' }));
  return within(await screen.findByRole('dialog', { name: 'Have a look before it goes out' }));
};

beforeEach(() => {
  resetPanel();
  dropDraft();
  signInAs(adminWith(['config.read', 'config.write', 'content.read', 'content.write']));
});
afterEach(() => {
  act(() => resetToastsForTests());
  dropDraft();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the control centre', () => {
  it('shows a place of the app at a time, and sends nothing before it is published', async () => {
    const api = controlsApi();
    renderPanel('/control/chats', api);
    await screen.findByRole('tab', { name: 'Chats, 13 controls', selected: true });
    expect(document.getElementById(rowId('seasons'))).toBeNull();
    expect(capsule()).toBeNull();

    fireEvent.click(row('calls.video').getByRole('switch', { name: 'Video calls' }));
    expect(row('calls.video').getByRole('switch').getAttribute('aria-checked')).toBe('false');
    expect(row('calls.video').getByText(/^On/).textContent).toBe('OnOff');
    expect(capsule()?.textContent).toContain('1 change');
    // A place with something waiting says so.
    expect(screen.getByRole('tab', { name: 'Chats, 13 controls (not published yet)' })).toBeTruthy();
    expect(api.sent()).toEqual([]);

    const dialog = await review();
    expect(dialog.getByText('Video calls')).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(capsule()).toBeNull());
    expect(api.sent()).toEqual([[{ id: 'calls.video', value: false, baseVersion: 'v1-calls.video' }]]);
    await screen.findByText('1 change is out.');
    expect(row('calls.video').getByRole('switch').getAttribute('aria-checked')).toBe('false');
    expect(row('calls.video').queryByText('Back to how it came')).toBeTruthy();
  });

  it('takes a change out again when it says what the phones follow, and sends the app’s own as no value', async () => {
    const api = controlsApi({ 'chat.gif': { value: true, changed: true, updatedAt: '2026-12-30T09:00:00.000Z', updatedBy: { id: '4', displayName: 'Mina' } } });
    renderPanel('/control/chats', api);
    await loaded('calls.voice');
    const gif = row('chat.gif').getByRole('switch');
    expect(row('chat.gif').getByText(/^Changed .* by Mina$/)).toBeTruthy();
    fireEvent.click(gif);
    expect(capsule()?.textContent).toContain('1 change');
    fireEvent.click(gif);
    expect(capsule()).toBeNull();
    fireEvent.click(row('chat.gif').getByRole('button', { name: 'Back to how it came' }));
    const dialog = await review();
    expect(dialog.getByText('Off (how it came)')).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(api.sent()).toEqual([[{ id: 'chat.gif', value: null, baseVersion: 'v1-chat.gif' }]]));
  });

  it('keeps the draft when somebody else was faster, and shows their value', async () => {
    let first = true;
    const api = controlsApi({}, (call) => {
      if (first) {
        first = false;
        api.kept.set('chat.view_once_days', item('chat.view_once_days', { value: 3, changed: true, version: 'v9' }));
        return problem(409, 'conflict', { reason: 'settings_changed' });
      }
      const { changes } = call.body as { changes: AdminControlChange[] };
      return { items: changes.map((change) => item(change.id, { value: change.value, changed: true, version: 'v10' })), change: '900' };
    });
    renderPanel('/control/chats', api);
    await loaded('calls.voice');
    fireEvent.click(row('chat.view_once_days').getByRole('button', { name: 'More' }));
    const dialog = await review();
    fireEvent.click(dialog.getByRole('button', { name: 'Publish' }));
    await dialog.findByText(/Somebody else changed one of these/);
    await dialog.findByText('3 days');
    expect(dialog.getByText('15 days')).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(capsule()).toBeNull());
    expect(api.sent().map((changes) => changes[0]?.baseVersion)).toEqual(['v1-chat.view_once_days', 'v9']);
  });

  it('names the control the API refused', async () => {
    const api = controlsApi({}, () => problem(422, 'field_invalid', { errors: [{ pointer: '/changes/1/value', message: 'no', code: 'invalid' }] }));
    renderPanel('/control/chats', api);
    await loaded('calls.voice');
    fireEvent.click(row('calls.voice').getByRole('switch'));
    fireEvent.click(row('chat.nudge').getByRole('switch'));
    const dialog = await review();
    fireEvent.click(dialog.getByRole('button', { name: 'Publish' }));
    await dialog.findByText(wholeText('“Reminder of a message left unanswered” was not taken. Check its value.'));
    expect(controlDraft().size).toBe(2);
  });

  it('wants an agreement for what changes for everybody at once', async () => {
    renderPanel('/control/signup', controlsApi());
    await loaded('signup.waitlist');
    fireEvent.click(row('signup.waitlist').getByRole('switch'));
    const dialog = await review();
    expect(pressable(dialog.getByRole('button', { name: 'Publish' }))).toBe(false);
    fireEvent.click(dialog.getByRole('checkbox'));
    expect(pressable(dialog.getByRole('button', { name: 'Publish' }))).toBe(true);
  });

  it('is published under a name, and one press in the notice takes all of it back', async () => {
    const undone = changeOf('901', [partOf('chat.gif', { before: true, after: false }), partOf('chat.view_once_days', { before: 15, after: 14 })], { undoes: '900' });
    const api = controlsApi({}, undefined, { 'POST /v1/admin/changes/900/undo': () => ({ change: undone }) });
    renderPanel('/control/chats', api);
    await loaded('chat.gif');
    fireEvent.click(row('chat.gif').getByRole('switch'));
    fireEvent.click(row('chat.view_once_days').getByRole('button', { name: 'More' }));
    const dialog = await review();
    const name = dialog.getByRole<HTMLInputElement>('textbox', { name: 'Give it a name (optional)' });
    expect(name.maxLength).toBe(CONTROL_NOTE_MAX);
    expect(dialog.getByText('You find it under this name in “Changes”.')).toBeTruthy();
    fireEvent.change(name, { target: { value: '  For the holidays ' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(capsule()).toBeNull());
    expect((api.of('PUT /v1/admin/controls')[0]!.body as { note?: string }).note).toBe('For the holidays');
    const notice = within(screen.getByRole('status', { name: '' }));
    await notice.findByText('2 changes are out.');
    fireEvent.click(notice.getByRole('button', { name: 'Take back' }));
    await notice.findByText('2 changes taken back.');
    expect(api.of('POST /v1/admin/changes/900/undo').map((call) => call.body)).toEqual([{ ids: ['chat.gif', 'chat.view_once_days'] }]);
    // The settings are read again: the page says what stands now.
    await waitFor(() => expect(api.of('GET /v1/admin/controls').length).toBeGreaterThan(1));
  });

  it('says in the notice’s place why it could not be taken back, with the way to look', async () => {
    const at = new Date().toISOString();
    const api = controlsApi({}, undefined, {
      'POST /v1/admin/changes/900/undo': () => problem(409, 'conflict', { reason: 'changed_since', changed: { control: 'chat.gif', admin: 'Sam', at } }),
      'GET /v1/admin/changes': () => ({ items: [], nextCursor: null }),
    });
    const { router } = renderPanel('/control/chats', api);
    await loaded('chat.gif');
    fireEvent.click(row('chat.gif').getByRole('switch'));
    fireEvent.click((await review()).getByRole('button', { name: 'Publish' }));
    const notice = within(screen.getByRole('status', { name: '' }));
    fireEvent.click(await notice.findByRole('button', { name: 'Take back' }));
    await waitFor(() => expect(screen.getByRole('status', { name: '' }).textContent).toMatch(/^Sam changed it again today at .*Taking it back would undo that too, so have a look first\./));
    fireEvent.click(notice.getByRole('button', { name: 'Look' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/control/changes'));
  });

  it('may end by itself, a switch only: at midnight or at a day and a time of Tehran’s', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-30T14:00:00.000Z') });
    const api = controlsApi();
    renderPanel('/control/chats', api);
    await loaded('chat.gif');
    fireEvent.click(row('chat.gif').getByRole('switch'));
    fireEvent.click(row('calls.video').getByRole('switch'));
    fireEvent.click(row('chat.nudge').getByRole('switch'));
    fireEvent.click(row('chat.view_once_days').getByRole('button', { name: 'More' }));
    const dialog = await review();
    const until = (id: ControlId) => dialog.queryByRole('combobox', { name: `Until when: ${controlTitle(translator('en'), id)}` });
    // For good, unless somebody says otherwise; a number has no end.
    expect((until('chat.gif') as HTMLSelectElement).value).toBe('always');
    expect(until('chat.view_once_days')).toBeNull();
    fireEvent.change(until('chat.gif')!, { target: { value: 'midnight' } });
    fireEvent.change(until('calls.video')!, { target: { value: 'at' } });
    expect(dialog.getAllByText('After that it is as the app came with it again, by itself.')).toHaveLength(2);
    // Tomorrow at nine, as it stands; earlier than now is no end.
    const day = dialog.getByLabelText<HTMLInputElement>('Day');
    const time = dialog.getByLabelText<HTMLSelectElement>('Time');
    expect([day.value, time.value]).toEqual(['2026-12-31', '09:00']);
    fireEvent.change(day, { target: { value: '2026-12-30' } });
    expect(dialog.getByText('That time is over. Choose a later one.')).toBeTruthy();
    expect(pressable(dialog.getByRole('button', { name: 'Publish' }))).toBe(false);
    fireEvent.change(day, { target: { value: '' } });
    expect(dialog.getByText('Choose a day and a time.')).toBeTruthy();
    fireEvent.change(day, { target: { value: '2027-01-02' } });
    fireEvent.change(time, { target: { value: '18:30' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(api.sent()).toHaveLength(1));
    expect(Object.fromEntries(api.sent()[0]!.map(({ id, until: end }) => [id, end]))).toEqual({
      'chat.gif': '2026-12-30T20:30:00.000Z',
      'calls.video': '2027-01-02T15:00:00.000Z',
      'chat.nudge': undefined,
      'chat.view_once_days': undefined,
    });
    // Without a name there is none in the history either.
    expect(api.of('PUT /v1/admin/controls')[0]!.body).not.toHaveProperty('note');
  });

  it('says until when a switch stays, and reads it again the moment it goes back by itself', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: Date.parse('2026-12-30T14:00:00.000Z') });
    const api = controlsApi({ 'calls.video': { value: false, changed: true, until: '2026-12-30T14:05:00.000Z' } });
    renderPanel('/control/chats', api);
    await loaded('calls.video');
    expect(row('calls.video').getByText('Goes back by itself today at 5:35 PM')).toBeTruthy();
    const { length } = api.of('GET /v1/admin/controls');
    await act(() => vi.advanceTimersByTimeAsync(4 * 60_000));
    expect(api.of('GET /v1/admin/controls')).toHaveLength(length);
    api.kept.set('calls.video', item('calls.video', { version: 'v2' }));
    await act(() => vi.advanceTimersByTimeAsync(62_000));
    await waitFor(() => expect(row('calls.video').getByRole('switch').getAttribute('aria-checked')).toBe('true'));
    expect(row('calls.video').queryByText(/^Goes back by itself/)).toBeNull();
    // Nothing ends any more: no timer goes on.
    await act(() => vi.advanceTimersByTimeAsync(3 * 60_000));
    expect(api.of('GET /v1/admin/controls')).toHaveLength(length + 1);
  });

  it('is for looking without the permission a control needs, control by control', async () => {
    signInAs(adminWith(['config.read']));
    renderPanel('/control/chats', controlsApi());
    await screen.findByText('You can look at the controls. Changing them needs another role.');
    await loaded('chat.view_once_days');
    expect(screen.queryAllByRole('switch')).toEqual([]);
    expect(row('chat.view_once_days').getByText('14 days')).toBeTruthy();
    act(() => signInAs(adminWith(['config.read', 'content.write'])));
    place(/^Home/);
    const open = controlIds.filter((id) => controlOf(id).screen === 'home' && permissionOf(id) === 'content.write');
    expect(open.length).toBeGreaterThan(0);
    // Its hand is there: sentences begin with a button, whatever goes on and off with a switch.
    for (const id of open) expect(row(id).queryAllByRole(controlOf(id).kind === 'sentences' ? 'button' : 'switch').length).toBeGreaterThan(0);
  });

  it('keeps what waits while another page is open, and forgets it at a sign-out', async () => {
    const { router } = renderPanel('/control/chats', controlsApi());
    await loaded('calls.voice');
    fireEvent.click(row('calls.voice').getByRole('switch'));
    await act(() => router.navigate('/content/pictures'));
    // The page before stays until the next one is there.
    await waitFor(() => expect(capsule()).toBeNull());
    await act(() => router.navigate('/control/chats'));
    await waitFor(() => expect(capsule()?.textContent).toContain('1 change'));
    act(() => signedOut());
    expect(controlDraft().size).toBe(0);
  });

  it('asks before the tab is closed with something waiting', async () => {
    renderPanel('/control/chats', controlsApi());
    await loaded('calls.voice');
    const leave = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(leave()).toBe(false);
    fireEvent.click(row('calls.voice').getByRole('switch'));
    expect(leave()).toBe(true);
    fireEvent.click(within(capsule()!).getByRole('button', { name: 'Drop' }));
    expect(leave()).toBe(false);
  });
});

describe('the hands of the controls', () => {
  it('take a number typed in Persian digits, and bring one past its bounds back to them', async () => {
    renderPanel('/control/chats', controlsApi());
    await loaded('calls.voice');
    const days = row('chat.view_once_days').getByRole('spinbutton');
    fireEvent.focus(days);
    fireEvent.change(days, { target: { value: '۲۱' } });
    fireEvent.blur(days);
    expect((days as HTMLInputElement).value).toBe('21 days');
    fireEvent.focus(days);
    fireEvent.change(days, { target: { value: '400' } });
    fireEvent.keyDown(days, { key: 'Enter' });
    expect((days as HTMLInputElement).value).toBe('30 days');
    expect(pressable(row('chat.view_once_days').getByRole('button', { name: 'More' }))).toBe(false);
    expect(controlDraft().get('chat.view_once_days')).toBe(30);
  });

  it('say of a control under a switch that is off that it does nothing', async () => {
    renderPanel('/control/chats', controlsApi());
    await loaded('calls.voice');
    const words = 'It does nothing while “Reminder of a message left unanswered” is off.';
    expect(row('chat.nudge_hours').queryByText(words)).toBeNull();
    fireEvent.click(row('chat.nudge').getByRole('switch'));
    expect(row('chat.nudge_hours').getByText(words)).toBeTruthy();
  });

  it('move a part of an order a step, keep the ones that stay, and stop before too little is left', async () => {
    renderPanel('/control/everywhere', controlsApi());
    await loaded('tabs.order');
    const bar = await row('tabs.order').findByRole('list', { name: 'The bar at the bottom' });
    const parts = () => within(bar).getAllByRole('listitem').map((part) => part.dataset['part']);
    expect(parts()).toEqual(['home', 'discover', 'likes', 'chats', 'settings']);
    fireEvent.click(within(bar).getByRole('button', { name: 'Move Likes up' }));
    expect(parts()).toEqual(['home', 'likes', 'discover', 'chats', 'settings']);
    // Four of the five always stay; the fifth has a switch.
    expect(within(bar).getAllByText('Always there')).toHaveLength(4);
    fireEvent.click(within(bar).getByRole('switch', { name: 'Show Likes' }));
    expect(controlDraft().get('tabs.order')).toEqual({ order: ['home', 'likes', 'discover', 'chats', 'settings'], off: ['likes'] });
    expect(row('tabs.order').getByText('On: 4 of 5.', { exact: false })).toBeTruthy();
  });

  it('move a part with the keyboard alone', async () => {
    renderPanel('/control/everywhere', controlsApi());
    await loaded('tabs.order');
    const bar = await row('tabs.order').findByRole('list', { name: 'The bar at the bottom' });
    // jsdom has no layout: each row is given its place, or the keyboard finds no neighbour.
    within(bar).getAllByRole('listitem').forEach((part, at) => {
      part.getBoundingClientRect = () => ({ x: 0, y: at * 54, top: at * 54, left: 0, right: 300, bottom: at * 54 + 48, width: 300, height: 48, toJSON: () => null });
    });
    const grip = within(bar).getByRole('button', { name: 'Pick up Home' });
    grip.focus();
    fireEvent.keyDown(grip, { code: 'Space' });
    await screen.findByText('Home picked up, place 1 of 5.');
    await act(() => new Promise((done) => setTimeout(done, 20)));
    fireEvent.keyDown(grip, { code: 'ArrowDown' });
    await screen.findByText('Home is over place 2 of 5.');
    fireEvent.keyDown(grip, { code: 'Space' });
    await waitFor(() => expect(controlDraft().get('tabs.order')).toMatchObject({ order: ['discover', 'home', 'likes', 'chats', 'settings'] }));
  });

  it('take a page of the app by its name alone, say which address leads nowhere, and forget one that is emptied', async () => {
    const api = controlsApi();
    renderPanel('/control/everywhere', api);
    await loaded('brand.links');
    const field = (name: string) => row('brand.links').getByRole<HTMLInputElement>('textbox', { name });
    fireEvent.change(field('Instagram'), { target: { value: '@app.ir' } });
    // As it is typed until the field is left; the draft has the address already.
    expect(field('Instagram').value).toBe('@app.ir');
    expect(controlDraft().get('brand.links')).toEqual({ instagram: 'https://www.instagram.com/app.ir' });
    fireEvent.blur(field('Instagram'));
    expect(field('Instagram').value).toBe('@app.ir');
    expect(row('brand.links').getByRole('link', { name: 'Open Instagram' }).getAttribute('href')).toBe('https://www.instagram.com/app.ir');

    fireEvent.change(field('Telegram'), { target: { value: 'https://instagram.com/app' } });
    // Not a mistake while it is being typed.
    expect(row('brand.links').queryByRole('status')).toBeNull();
    fireEvent.blur(field('Telegram'));
    expect(row('brand.links').getByRole('status').textContent).toContain('The address of Telegram is not right.');
    expect(field('Telegram').getAttribute('aria-invalid')).toBe('true');
    expect(row('brand.links').queryByRole('link', { name: 'Open Telegram' })).toBeNull();
    const wrong = await review();
    expect(wrong.getByText('The address of Telegram is not right.')).toBeTruthy();
    expect(pressable(wrong.getByRole('button', { name: 'Publish' }))).toBe(false);
    fireEvent.click(wrong.getByRole('button', { name: 'Not yet' }));

    fireEvent.change(field('Telegram'), { target: { value: 't.me/app_fa' } });
    fireEvent.keyDown(field('Telegram'), { key: 'Enter' });
    fireEvent.blur(field('Telegram'));
    expect(row('brand.links').queryByRole('status')).toBeNull();
    const dialog = await review();
    expect(dialog.getByText('Instagram \u2066@app.ir\u2069 and Telegram \u2066@app_fa\u2069')).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(api.sent()).toEqual([[{ id: 'brand.links', value: { instagram: 'https://www.instagram.com/app.ir', telegram: 'https://t.me/app_fa' }, baseVersion: 'v1-brand.links' }]]));

    for (const name of ['Instagram', 'Telegram']) {
      fireEvent.change(field(name), { target: { value: '' } });
      fireEvent.blur(field(name));
    }
    expect(controlDraft().get('brand.links')).toBeNull();
  });
});

describe('finding a control', () => {
  it('searches names, hints and parts in every place, and says when there is none', async () => {
    renderPanel('/control', controlsApi());
    await loaded('seasons');
    const field = screen.getByRole('searchbox', { name: 'Search the controls' });
    fireEvent.change(field, { target: { value: 'hafez' } });
    await waitFor(() => expect(document.getElementById(rowId('poem.couplet'))).not.toBeNull());
    expect(document.getElementById(rowId('poem.daily'))).not.toBeNull();
    expect(document.getElementById(rowId('calls.voice'))).toBeNull();
    fireEvent.change(field, { target: { value: 'nothing like it' } });
    await screen.findByText('No control has that in its name.');
    fireEvent.click(screen.getByRole('button', { name: 'Clear the search' }));
    await waitFor(() => expect(document.getElementById(rowId('seasons'))).not.toBeNull());
  });

  it('keeps the changed ones, or the ones that are off', async () => {
    renderPanel('/control', controlsApi({ 'chat.view_once_days': { value: 3, changed: true } }));
    await loaded('seasons');
    const shown = () => controlIds.filter((id) => document.getElementById(rowId(id)));
    fireEvent.click(screen.getByRole('radio', { name: 'Changed' }));
    await waitFor(() => expect(shown()).toEqual(['chat.view_once_days']));
    fireEvent.click(screen.getByRole('radio', { name: 'Off' }));
    await waitFor(() => expect(shown()).toEqual(centreIds.filter((id) => ownValue(id) === false)));
  });

  it('is led to by a link, and leads on to the pages of a place', async () => {
    renderPanel('/control/chats#chat.gif', controlsApi());
    await loaded('calls.voice');
    expect(document.getElementById(rowId('chat.gif'))!.className).toContain('row-found');
    act(() => signInAs(adminWith(['config.read', 'campaigns.read'])));
    place(/^Discover/);
    const more = within(screen.getByRole('region', { name: 'Discover' }));
    expect(more.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['/growth/deck', '/content/explore', '/growth/social']);
  });
});

describe('the phone beside the page', () => {
  const wide = () => vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('80rem'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));

  it('wears a change before it is published, and leads to the control of what is pressed', async () => {
    wide();
    renderPanel('/control/chats', controlsApi());
    const phone = await screen.findByRole('img', { name: 'The app’s “Chats” with the changes on this page' });
    const spot = (id: ControlId) => phone.querySelector(`[data-control="${id}"]`);
    expect(spot('calls.video')).not.toBeNull();
    expect(spot('chat.gif')).toBeNull();
    fireEvent.click(row('calls.video').getByRole('switch'));
    fireEvent.click(row('chat.gif').getByRole('switch'));
    expect(spot('calls.video')).toBeNull();
    expect(spot('chat.gif')).not.toBeNull();
    fireEvent.click(spot('poem.couplet')!);
    expect(document.getElementById(rowId('poem.couplet'))!.className).toContain('row-found');
    expect(spot('poem.couplet')?.hasAttribute('data-looked')).toBe(true);
  });

  it('marks the part of an order that is touched, on the photo that says it', async () => {
    wide();
    renderPanel('/control/discover', controlsApi());
    const phone = await screen.findByRole('img', { name: 'The app’s “Discover” with the changes on this page' });
    const marked = () => [...phone.querySelectorAll<HTMLElement>('[data-looked]')].map((it) => [it.dataset['control'], it.dataset['part']]);
    fireEvent.pointerDown(row('discover.card_line').getByRole('heading'));
    expect(marked()).toEqual([['discover.card_line', 'online']]);
    const words = await row('discover.card_facts').findByRole('list');
    fireEvent.pointerDown(within(words).getByText('About me'));
    expect(marked()).toEqual([['discover.card_facts', 'about']]);
    fireEvent.click(within(words).getByRole('button', { name: 'Move Answers to questions up' }));
    expect(marked()).toEqual([['discover.card_facts', 'answers']]);
    // How many short facts stand together is said by the photo that shows them.
    fireEvent.pointerDown(row('discover.card_chips').getByRole('heading'));
    expect(marked()).toEqual([['discover.card_facts', 'facts']]);
  });

  it('gets a call while a control of the calls’ own is looked at, with the answers of this page', () => {
    const spot = (values: Partial<Record<ControlId, ControlValue>>, id: ControlId, looked: ControlId = id) => {
      const view = phone('chats', values, { id: looked });
      const text = view.container.querySelector(`[data-control="${id}"]`)?.textContent ?? null;
      view.unmount();
      return text;
    };
    expect(spot({}, 'calls.replies')).toContain('می‌شه پیام بدی؟');
    expect(spot({ 'calls.replies': ['تو جلسه‌ام', 'شب زنگ می‌زنم', 'پیام بده'] }, 'calls.replies')).toContain('تو جلسه‌امشب زنگ می‌زنمپیام بده');
    // Nothing of it otherwise, and no call of a kind that is off.
    expect(spot({}, 'calls.replies', 'chat.gif')).toBeNull();
    expect(spot({ 'calls.video': false }, 'calls.video_buttons_seconds')).toBeNull();
    expect(spot({ 'calls.voice': false, 'calls.video': false }, 'calls.replies')).toBeNull();
  });

  /** What a control changes shows in the scene as a whole, or only while it is looked at. */
  const NO_SPOT: readonly ControlId[] = ['tabs.first'];
  const LOOKED_AT: readonly ControlId[] = ['chat.nudge', 'chat.hints', 'profile.face_check_gift', 'rating.ask', 'signup.answers_skip', 'invite.deck_line'];
  const LOOKED_AT: readonly ControlId[] = ['chat.nudge', 'chat.hints', 'profile.face_check_gift', 'rating.ask', 'signup.answers_skip', 'safety.hide', 'hide.signup'];

  function phone(shown: ControlScreen, values: Partial<Record<ControlId, ControlValue>>, looked: Looked | null) {
    return render(
      <StrictMode>
        <I18nProvider>
          <PhonePreview screen={shown} values={{ ...draftedValues([], new Map()), ...values }} looked={looked} look="white" onLook={() => undefined} onPick={() => undefined} />
        </I18nProvider>
      </StrictMode>,
    );
  }

  it.each(centreIds.filter((id) => !NO_SPOT.includes(id)))('shows where %s is', (id) => {
    const on = Object.fromEntries(controlIds.filter((it) => controlOf(it).kind === 'switch').map((it) => [it, true]));
    const { container } = phone(controlOf(id).screen, on, { id, part: controlOf(id).kind === 'order' ? (ownValue(id) as { order: string[] }).order[1] : undefined });
    const spots = container.querySelectorAll('[data-looked]');
    expect(spots.length).toBeGreaterThan(0);
  });

  it.each(centreIds.filter((id) => controlOf(id).kind === 'switch'))('looks different with %s off', (id) => {
    const { screen: shown } = controlOf(id);
    const looked: Looked | null = LOOKED_AT.includes(id) ? { id } : null;
    const seen = (value: boolean) => {
      const view = phone(shown, { 'profile.video': true, 'profile.face_check': true, [id]: value }, looked);
      const { innerHTML } = view.container;
      view.unmount();
      return innerHTML;
    };
    expect(seen(true)).not.toBe(seen(false));
  });

  it('draws no verified badge anywhere while the face check is off, as the app does', () => {
    const badges = (shown: ControlScreen, on: boolean) => {
      const { container, unmount } = phone(shown, { 'profile.face_check': on }, null);
      const n = [...container.querySelectorAll('path')].filter((path) => path.getAttribute('d')?.startsWith('M12 1.8l2.7 2')).length;
      unmount();
      return n;
    };
    const places: readonly ControlScreen[] = ['discover', 'likes', 'chats', 'profile'];
    expect(places.map((it) => badges(it, true) > 0)).toEqual([true, true, true, true]);
    expect(places.map((it) => badges(it, false))).toEqual([0, 0, 0, 0]);
  });

  it('goes back to the beginning of a chat while the first words are looked at, with what this page says of them', () => {
    const words = (id: ControlId, values: Partial<Record<ControlId, ControlValue>> = {}) => {
      const view = phone('chats', values, { id });
      const row = view.container.querySelector(`[data-control="${id}"]`);
      const seen = { row: row === null ? null : [...row.querySelectorAll('[data-flow]')].map((chip) => chip.getAttribute('data-flow')), all: view.container.textContent };
      view.unmount();
      return seen;
    };
    expect(words('chat.hints').row).toHaveLength(3);
    expect(words('chat.hints', { 'chat.hints': false }).row).toBeNull();
    expect(words('chat.hints_count', { 'chat.hints_count': 1 }).row).toHaveLength(1);
    // The best two of a silent match, and since when it is one.
    expect(words('chat.hints_again_hours').row).toHaveLength(2);
    expect(words('chat.hints_again_hours').all).toContain('دیروز مچ شدین24 hours');
    expect(words('chat.hints_again_hours', { 'chat.hints_again_hours': 6 }).all).toContain('امروز مچ شدین6 hours');
    expect(words('chat.hints_again_hours', { 'chat.hints_again_hours': 72 }).all).toContain('۳ روز پیش مچ شدین72 hours');
    // The sentences of this page, else the app's own.
    expect(words('chat.hint_sentences').row).toEqual(['چای یا قهوه؟', 'کوه یا دریا؟', 'آخر هفته چی‌کاره‌ای؟']);
    expect(words('chat.hint_sentences', { 'chat.hint_sentences': ['سلام، خوبی؟', 'چه خبر؟', 'کجای تهرانی؟', 'اهل کجایی؟'] }).row).toEqual(['سلام، خوبی؟', 'چه خبر؟', 'کجای تهرانی؟']);
  });

  it('opens the invitation while its sentences are looked at, with every one this page has, else the app’s own', () => {
    const page = (values: Partial<Record<ControlId, ControlValue>>, looked: ControlId) => {
      const view = phone('home', values, { id: looked });
      const spot = view.container.querySelector('[data-control="invite.words"]');
      const seen = { sentences: spot?.textContent ?? null, page: view.container.textContent };
      view.unmount();
      return seen;
    };
    const own = page({}, 'invite.words');
    expect(own.sentences).toContain('یه اپ خوب برای آشنایی پیدا کردم. تو هم بیا.');
    expect(own.page).toContain('بلیتت رو بفرست');
    const written = page({ 'invite.words': ['بیا اینجا رو ببین', 'این بلیت مال خودته'] }, 'invite.words');
    expect(written.sentences).toContain('بیا اینجا رو ببیناین بلیت مال خودته');
    expect(written.sentences).not.toContain('یه اپ خوب');
    // Home itself has the way to it, and nothing of the page.
    const home = page({}, 'home.parts');
    expect(home.sentences).toBeNull();
    expect(home.page).toContain('یه بلیت به اسم خودت داری؛ بفرست براشون.');
    expect(home.page).not.toContain('بلیتت رو بفرست');
  });

  it('goes to Discover’s last page while the line that stands there is looked at', () => {
    const line = (looked: ControlId, on = true) => {
      const view = phone('discover', { 'invite.deck_line': on }, { id: looked });
      const seen = [view.container.textContent.includes('فعلاً همه رو دیدی'), view.container.textContent.includes('هنوز اول راهیم؛ دوستات رو دعوت کن')];
      view.unmount();
      return seen;
    };
    expect(line('invite.deck_line')).toEqual([true, true]);
    expect(line('invite.deck_line', false)).toEqual([true, false]);
    expect(line('discover.rewind')).toEqual([false, false]);
  });

  it('opens with the page the app opens with, and orders its bar', () => {
    const first = phone('everywhere', { 'tabs.first': 'discover', 'tabs.order': { order: ['discover', 'home', 'chats', 'likes', 'settings'], off: ['likes'] } }, null);
    const tabs = [...first.container.querySelectorAll('[data-control="tabs.order"][data-part]')].map((tab) => tab.getAttribute('data-part'));
    expect(tabs).toEqual(['discover', 'home', 'chats', 'settings']);
  });

  it('has no glass and nothing drifting where the panel wants less of it', () => {
    const blurred = (value: string) => {
      const view = phone('everywhere', { 'look.effects': value }, null);
      const bar = view.container.querySelector<HTMLElement>('[data-control="tabs.order"]')!;
      const effects = view.container.querySelector<HTMLElement>('[data-screen]')!.dataset['effects'];
      const style = bar.getAttribute('style') ?? '';
      view.unmount();
      return [effects, style.includes('blur(')];
    };
    expect(blurred('full')).toEqual(['full', true]);
    expect(blurred('light')).toEqual(['light', false]);
    expect(blurred('still')).toEqual(['still', false]);
  });

  it('goes to where hiding from people one knows is met: its row in the settings, its page in sign-up', () => {
    const seen = (id: ControlId, values: Partial<Record<ControlId, ControlValue>> = {}) => {
      const view = phone(controlOf(id).screen, values, { id });
      const text = view.container.textContent;
      view.unmount();
      return text;
    };
    expect(seen('safety.hide')).toContain('پنهان از آشناها');
    expect(seen('safety.hide', { 'safety.hide': false })).not.toContain('پنهان از آشناها');
    // Without the offer, and without the whole thing, the first photo comes next.
    expect(seen('hide.signup')).toContain('فامیل و همکارها تو رو نبینن؟');
    for (const off of [{ 'hide.signup': false }, { 'safety.hide': false }] as const) {
      expect(seen('hide.signup', off)).toContain('عکس‌هات رو بذار');
      expect(seen('hide.signup', off)).not.toContain('فامیل و همکارها');
    }
  });

  it('shows the foot of Settings while the app’s own pages are looked at, each one that is given', () => {
    const values = { 'tabs.first': 'discover', 'brand.links': { telegram: 'https://t.me/app', website: 'https://app.example' } };
    const named = (looked: Looked | null) => {
      const view = phone('everywhere', values, looked);
      const { textContent } = view.container;
      view.unmount();
      return ['ما رو دنبال کن', 'تلگرام', 'سایت ما', 'اینستاگرام'].filter((it) => textContent.includes(it));
    };
    expect(named({ id: 'brand.links' })).toEqual(['ما رو دنبال کن', 'تلگرام', 'سایت ما']);
    expect(named({ id: 'tabs.order' })).toEqual([]);
  });
});

describe('the words of the controls', () => {
  it.each(['en', 'fa', 'tr'] as const)('are all there in %s', (locale) => {
    const t = translator(locale);
    const missing: string[] = [];
    const has = (key: string) => {
      if (!(key in messages[locale])) missing.push(key);
    };
    for (const id of controlIds) {
      const control = controlOf(id);
      has(`control.${id}.title`);
      has(`control.${id}.hint`);
      if (control.kind === 'number') has(`control.${id}.value`);
      for (const part of partsOf(id)) has(`control.${id}.part.${part}`);
      // Each says something of its own, and shows in a review.
      expect(controlTitle(t, id)).not.toBe(controlHint(t, id));
      expect(valueText(t, locale, id, ownValue(id))).not.toContain('control.');
      expect(controlIcons[id]).toBeDefined();
    }
    for (const it of controlScreens) {
      has(`control.screen.${it}`);
      has(`control.screen.${it}.about`);
      expect(screenIcons[it]).toBeDefined();
      expect(screenName(t, it)).not.toBe('');
    }
    expect(missing).toEqual([]);
    // No word of a control that is gone.
    const known = new Set(controlIds.flatMap((id) => [`control.${id}.`]));
    expect(Object.keys(messages[locale]).filter((key) => key.startsWith('control.') && !key.startsWith('control.screen.') && ![...known].some((prefix) => key.startsWith(prefix)))).toEqual([]);
  });

  it('count in Persian digits', () => {
    const t = translator('fa');
    const number = controlIds.find((id) => controlOf(id).kind === 'number') as NumberControlId;
    expect(amount(t, number, 14)).toMatch(/۱۴/);
    expect(partName(t, 'tabs.order', 'home')).toBe('خانه');
  });
});

describe('the draft', () => {
  it('sends the app’s own as no value, and never a control this read does not have', () => {
    const gif = item('chat.gif', { value: true, changed: true });
    changeControl(gif, false);
    expect(controlDraft().get('chat.gif')).toBeNull();
    changeControl(gif, true);
    expect(controlDraft().has('chat.gif')).toBe(false);
  });
});
