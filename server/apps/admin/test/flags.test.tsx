import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { configWriter, flagListOf, flagOf, growthReader } from './growthFixtures';
import { fakeApi, problem, renderPanel, resetPanel, signInAs, type Handler } from './panel';

/**
 * `/growth/flags`: the flags with their share and rules, the server's flags
 * not created yet, the switch (with the revision read), a new or changed
 * flag (checked here first, refusals at their fields), a delete behind a
 * confirmation; read-only without `config.write`.
 */

beforeEach(() => {
  resetPanel();
  signInAs(configWriter);
});

const VOICE = flagOf('chat.voice_notes', { description: 'Voice notes in chat', percent: 50, rev: 3, rules: { countries: ['IR', 'TR'], minVersion: 120, maxVersion: 200 } });
const REVEAL = flagOf('likes.reveal_motion', { enabled: false, rules: { stores: ['bazaar'] } });

function api(handlers: Record<string, Handler> = {}) {
  return fakeApi({
    'GET /v1/admin/flags': () => flagListOf([VOICE, REVEAL]),
    ...handlers,
  });
}

const dialog = () => within(screen.getByRole('dialog'));
const rowOf = (key: string) => screen.getByText(key).closest('tr')!;

describe('the flag list', () => {
  it('shows each flag’s state, share and rules, and the server’s flags not created yet', async () => {
    renderPanel('/growth/flags', api());
    expect(await screen.findByText('chat.voice_notes')).toBeTruthy();
    const voice = within(rowOf('chat.voice_notes'));
    expect(voice.getByText('Voice notes in chat')).toBeTruthy();
    expect(voice.getAllByText('50%').length).toBeGreaterThan(0);
    expect(voice.getAllByText('2 countries').length).toBeGreaterThan(0);
    expect(voice.getAllByText('Versions 120–200').length).toBeGreaterThan(0);
    expect(within(rowOf('likes.reveal_motion')).getAllByText('Cafe Bazaar').length).toBeGreaterThan(0);
    const trial = within(rowOf('deck.trial'));
    expect(trial.getByText('Not created')).toBeTruthy();
    expect(trial.getByText('Server')).toBeTruthy();
    expect(trial.getByRole('button', { name: 'Create' })).toBeTruthy();
  });

  it('says there are none', async () => {
    renderPanel('/growth/flags', fakeApi({ 'GET /v1/admin/flags': () => ({ items: [], catalog: [] }) }));
    expect(await screen.findByText('No flags yet.')).toBeTruthy();
  });

  it('turns a flag off with the revision read, keeping the rest', async () => {
    const fake = api({ 'PUT /v1/admin/flags/chat.voice_notes': (call) => ({ flag: { ...VOICE, ...(call.body as object), rev: 4 }, created: false }) });
    const user = userEvent.setup();
    renderPanel('/growth/flags', fake);
    await user.click(await screen.findByRole('switch', { name: 'chat.voice_notes on' }));
    await waitFor(() => expect(fake.of('PUT /v1/admin/flags/chat.voice_notes')).toHaveLength(1));
    expect(fake.of('PUT /v1/admin/flags/chat.voice_notes')[0]!.body).toEqual({ baseRev: 3, description: 'Voice notes in chat', enabled: false, percent: 50, rules: VOICE.rules });
    await waitFor(() => expect(screen.getByRole('switch', { name: 'chat.voice_notes on' }).getAttribute('aria-checked')).toBe('false'));
  });

  it('reloads a flag changed meanwhile', async () => {
    const fake = api({ 'PUT /v1/admin/flags/chat.voice_notes': () => problem(409, 'conflict', { reason: 'stale' }) });
    const user = userEvent.setup();
    renderPanel('/growth/flags', fake);
    await user.click(await screen.findByRole('switch', { name: 'chat.voice_notes on' }));
    expect(await screen.findByText('Someone else changed this flag; it was loaded again.')).toBeTruthy();
    await waitFor(() => expect(fake.of('GET /v1/admin/flags').length).toBeGreaterThan(1));
  });

  it('deletes an app flag after a confirmation, with the revision read', async () => {
    const fake = api({ 'DELETE /v1/admin/flags/chat.voice_notes': () => undefined });
    const user = userEvent.setup();
    renderPanel('/growth/flags', fake);
    await user.click(await screen.findByRole('button', { name: 'Actions for chat.voice_notes' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    const confirm = within(screen.getByRole('alertdialog'));
    expect(confirm.getByText('The app will treat it as off.')).toBeTruthy();
    await user.click(confirm.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(fake.of('DELETE /v1/admin/flags/chat.voice_notes')).toHaveLength(1));
    expect(fake.of('DELETE /v1/admin/flags/chat.voice_notes')[0]!.body).toEqual({ baseRev: 3 });
    expect(await screen.findByText('Flag deleted.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('chat.voice_notes')).toBeNull());
  });

  it('offers no delete for a server flag', async () => {
    const fake = api({ 'GET /v1/admin/flags': () => flagListOf([flagOf('deck.trial', { server: true, percent: 10 })]) });
    const user = userEvent.setup();
    renderPanel('/growth/flags', fake);
    await user.click(await screen.findByRole('button', { name: 'Actions for deck.trial' }));
    expect(await screen.findByRole('menuitem', { name: 'Edit' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).toBeNull();
  });

  it('is read-only without config.write', async () => {
    signInAs(growthReader);
    renderPanel('/growth/flags', api());
    expect(await screen.findByText('chat.voice_notes')).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(within(rowOf('likes.reveal_motion')).getByText('Off')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New flag' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Actions for chat.voice_notes' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Create' })).toBeNull();
  });
});

describe('the flag dialog', () => {
  it('checks a new key first, then creates the flag without a revision', async () => {
    const fake = api({ 'PUT /v1/admin/flags/profile.video_intro': (call) => [201, { flag: flagOf('profile.video_intro', call.body as object), created: true }] });
    const user = userEvent.setup();
    renderPanel('/growth/flags', fake);
    await user.click(await screen.findByRole('button', { name: 'New flag' }));
    const key = dialog().getByRole('textbox', { name: 'Key' });
    await user.type(key, 'x');
    await user.click(dialog().getByRole('button', { name: 'Create' }));
    expect(await dialog().findByText('Use lowercase letters, digits, dots and _ (2 to 64).')).toBeTruthy();
    await user.clear(key);
    await user.type(key, 'Profile.Video_Intro');
    expect((key as HTMLInputElement).value).toBe('profile.video_intro');
    await user.type(dialog().getByRole('textbox', { name: 'Note' }), 'Short intro video');
    await user.click(dialog().getByRole('switch'));
    await user.click(dialog().getByRole('button', { name: '10%' }));
    await user.click(dialog().getByRole('checkbox', { name: 'Google Play' }));
    await user.type(dialog().getByRole('textbox', { name: 'Lowest version code' }), '150');
    await user.click(dialog().getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(fake.of('PUT /v1/admin/flags/profile.video_intro')).toHaveLength(1));
    expect(fake.of('PUT /v1/admin/flags/profile.video_intro')[0]!.body).toEqual({ description: 'Short intro video', enabled: true, percent: 10, rules: { stores: ['play'], minVersion: 150 } });
    expect(await screen.findByText('Flag saved.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says a key exists', async () => {
    const fake = api({ 'PUT /v1/admin/flags/chat.voice_notes': () => problem(409, 'conflict', { reason: 'flag_exists' }) });
    const user = userEvent.setup();
    renderPanel('/growth/flags', fake);
    await user.click(await screen.findByRole('button', { name: 'New flag' }));
    await user.type(dialog().getByRole('textbox', { name: 'Key' }), 'chat.voice_notes');
    await user.click(dialog().getByRole('button', { name: 'Create' }));
    expect(await dialog().findByText('This key exists.')).toBeTruthy();
  });

  it('refuses a version range upside down, and a share above 100, without sending', async () => {
    const fake = api();
    const user = userEvent.setup();
    renderPanel('/growth/flags', fake);
    await user.click(await screen.findByRole('button', { name: 'Actions for chat.voice_notes' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    const min = dialog().getByRole('textbox', { name: 'Lowest version code' });
    expect((min as HTMLInputElement).value).toBe('120');
    await user.clear(min);
    await user.type(min, '300');
    const share = dialog().getByRole('textbox', { name: 'Share of people (%)' });
    await user.clear(share);
    await user.type(share, '150');
    await user.click(dialog().getByRole('button', { name: 'Save' }));
    expect(await dialog().findByText("The lowest version can't be above the highest.")).toBeTruthy();
    expect(dialog().getByText('Use a number from 0 to 100.')).toBeTruthy();
    expect(fake.calls.filter((call) => call.method === 'PUT')).toHaveLength(0);
  });

  it('saves a change with the revision read and the key fixed', async () => {
    const fake = api({ 'PUT /v1/admin/flags/chat.voice_notes': (call) => ({ flag: { ...VOICE, ...(call.body as object), rev: 4 }, created: false }) });
    const user = userEvent.setup();
    renderPanel('/growth/flags', fake);
    await user.click(await screen.findByRole('button', { name: 'Actions for chat.voice_notes' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    expect(dialog().getByRole('textbox', { name: 'Key' }).hasAttribute('readonly')).toBe(true);
    const max = dialog().getByRole('textbox', { name: 'Highest version code' });
    await user.clear(max);
    await user.click(dialog().getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fake.of('PUT /v1/admin/flags/chat.voice_notes')).toHaveLength(1));
    expect(fake.of('PUT /v1/admin/flags/chat.voice_notes')[0]!.body).toEqual({ baseRev: 3, description: 'Voice notes in chat', enabled: true, percent: 50, rules: { countries: ['IR', 'TR'], minVersion: 120 } });
  });

  it('opens Edit from the row menu on the note without selecting it, and gives focus back to the menu', async () => {
    const fake = api();
    const user = userEvent.setup();
    renderPanel('/growth/flags', fake);
    const trigger = await screen.findByRole('button', { name: 'Actions for chat.voice_notes' });
    trigger.focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('menuitem', { name: 'Edit' });
    await user.keyboard('{Enter}');
    const note = await dialog().findByRole<HTMLInputElement>('textbox', { name: 'Note' });
    await waitFor(() => expect(document.activeElement).toBe(note));
    expect(note.selectionStart).toBe(note.value.length);
    expect(note.selectionEnd).toBe(note.value.length);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Actions for chat.voice_notes' })));
  });

  it('names the plans of a rule from the list it reads, without billing.read', async () => {
    const fake = api({ 'GET /v1/admin/flags': () => flagListOf([flagOf('x.plus', { rules: { plans: ['plus'] } })]) });
    renderPanel('/growth/flags', fake);
    const row = (await screen.findByText('x.plus')).closest('tr')!;
    expect(within(row).getAllByText('Plus').length).toBeGreaterThan(0);
    expect(fake.of('GET /v1/admin/plans')).toHaveLength(0);
  });

  it('creates a server flag with its given key and only the rules the server checks', async () => {
    const fake = api({ 'PUT /v1/admin/flags/deck.trial': (call) => [201, { flag: flagOf('deck.trial', { ...(call.body as object), server: true }), created: true }] });
    const user = userEvent.setup();
    renderPanel('/growth/flags', fake);
    await user.click(await within(await screen.findByText('deck.trial').then((cell) => cell.closest('tr')!)).findByRole('button', { name: 'Create' }));
    expect(dialog().getByRole<HTMLInputElement>('textbox', { name: 'Key' }).value).toBe('deck.trial');
    expect(dialog().getByText('Server')).toBeTruthy();
    expect(dialog().queryByRole('textbox', { name: 'Lowest version code' })).toBeNull();
    await user.click(dialog().getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(fake.of('PUT /v1/admin/flags/deck.trial')).toHaveLength(1));
    expect(fake.of('PUT /v1/admin/flags/deck.trial')[0]!.body).toEqual({ description: '', enabled: false, percent: 100, rules: {} });
  });

  it('puts the server’s refusal at its field', async () => {
    const fake = api({ 'PUT /v1/admin/flags/chat.voice_notes': () => problem(422, 'field_invalid', { errors: [{ pointer: '/rules/maxVersion', code: 'version_range', message: 'range' }] }) });
    const user = userEvent.setup();
    renderPanel('/growth/flags', fake);
    await user.click(await screen.findByRole('button', { name: 'Actions for chat.voice_notes' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    await user.click(dialog().getByRole('button', { name: 'Save' }));
    expect(await dialog().findByText("The lowest version can't be above the highest.")).toBeTruthy();
    expect(dialog().getByRole('textbox', { name: 'Highest version code' }).getAttribute('aria-invalid')).toBe('true');
  });
});

describe('in Persian', () => {
  it('writes shares and versions in Persian digits', async () => {
    renderPanel('/growth/flags', api(), { locale: 'fa' });
    expect(await screen.findByText('chat.voice_notes')).toBeTruthy();
    const voice = within(rowOf('chat.voice_notes'));
    expect(voice.getAllByText('۵۰٪').length).toBeGreaterThan(0);
    expect(voice.getAllByText('۲ کشور').length).toBeGreaterThan(0);
  });
});
