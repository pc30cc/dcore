import type { AdminAppText } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { override, text } from './contentFixtures';
import { page } from './moderationFixtures';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, wholeText } from './panel';

const writer = adminWith(['content.read', 'content.write'], ['admin']);
const reader = adminWith(['content.read'], ['marketing']);

const BLOCK = text('app.chat_block_title');
const COMPOSER = text('app.chat_composer_hint', { default: 'Send a message…', placeholders: [], override: override('Write a message…'), storeOverrides: { bazaar: override('Say hello…', '2026-11-29T10:00:00.000Z') } });
const PRIVACY = text('app.privacy_notice_title', { group: 'auth', default: 'Your privacy', placeholders: [], locked: true });
const STORE = text('app.store_name', { group: 'store', default: 'Google Play', placeholders: [], flavor: 'play' });
const OLD = text('app.welcome_tagline_old', { group: 'general', default: null, placeholders: [], override: override('Real people') });
const PUSH = text('push.match.named', { group: 'push', source: 'server', default: 'You and {name} matched.', placeholders: ['{name}'], max: 300 });

function textsApi(extra: Record<string, Parameters<typeof fakeApi>[0][string]> = {}, items: AdminAppText[] = [BLOCK, COMPOSER, PRIVACY, STORE, OLD, PUSH]) {
  return fakeApi({
    'GET /v1/admin/i18n': (call) => (call.query['cursor'] ? page([text('app.chat_counter', { default: '%1$s/%2$s', placeholders: ['%1$s', '%2$s'] })]) : page(items, 'c1')),
    ...extra,
  });
}

const rows = async () => (await screen.findAllByRole('row')).slice(1);
const open = async (user: ReturnType<typeof userEvent.setup>, key: string) => {
  await user.click(await screen.findByRole('button', { name: new RegExp(key.replace(/\./g, '\\.')) }));
  return screen.findByRole('dialog', { name: key });
};

beforeEach(() => {
  resetPanel();
  signInAs(writer);
});

describe('the app texts page', () => {
  it('lists the texts in the panel’s language: in use, the key, what is changed, locked, one build’s, unknown; Load more sends the cursor', async () => {
    const api = textsApi();
    const user = userEvent.setup();
    renderPanel('/content/i18n', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'App texts' })).toBeTruthy();
    expect(api.of('GET /v1/admin/i18n')[0]?.query).toEqual({ locale: 'en', limit: '50' });
    const [block, composer, privacy, store, old, push] = await rows();
    // What the app fills is a left-to-right chip inside the text.
    const chip = within(block!).getByText('%1$s');
    expect(chip.tagName).toBe('CODE');
    expect(chip.getAttribute('dir')).toBe('ltr');
    expect(within(composer!).getByText('Write a message…')).toBeTruthy();
    expect(within(composer!).getByText('Changed')).toBeTruthy();
    expect(within(composer!).getByText('Changed for Cafe Bazaar')).toBeTruthy();
    expect(within(composer!).getByText('Send a message…')).toBeTruthy();
    expect(within(privacy!).getByText('Locked')).toBeTruthy();
    expect(within(store!).getByText('Only Google Play')).toBeTruthy();
    expect(within(old!).getByText('Not in this version')).toBeTruthy();
    expect(within(push!).getByText('{name}')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('app.chat_counter')).toBeTruthy();
    expect(api.of('GET /v1/admin/i18n').at(-1)?.query).toEqual({ locale: 'en', limit: '50', cursor: 'c1' });
  });

  it('marks the words for one of a sentence with a number, and stops one that lost its number', async () => {
    const LIKES = text('app.paywall_likes', { group: 'paywall', default: '%1$s people like you', count: 'other' });
    const ONE = text('app.paywall_likes__one', { group: 'paywall', default: '%1$s person likes you', count: 'one' });
    const api = textsApi({}, [LIKES, ONE]);
    const user = userEvent.setup();
    renderPanel('/content/i18n', api);
    const [likes, one] = await rows();
    expect(within(likes!).queryByText('Only when the number is 1')).toBeNull();
    expect(within(one!).getByText('Only when the number is 1')).toBeTruthy();
    await user.click(within(likes!).getByRole('button'));
    const dialog = await screen.findByRole('dialog', { name: 'app.paywall_likes' });
    await user.type(within(dialog).getByLabelText('New text'), 'People like you');
    expect(within(dialog).getByText('This sentence lost its number; keep its place.')).toBeTruthy();
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Save changes' }).disabled).toBe(true);
    expect(api.calls.filter((call) => call.method === 'PUT')).toEqual([]);
  });

  it('hides the default and last change columns on a phone, and keeps each row a button', async () => {
    renderPanel('/content/i18n', textsApi());
    const [block] = await rows();
    const classes = (name: string) => screen.getByRole('columnheader', { name }).className.split(/\s+/);
    expect(classes('Default')).toEqual(expect.arrayContaining(['hidden', 'md:table-cell']));
    expect(classes('Last change')).toEqual(expect.arrayContaining(['hidden', 'lg:table-cell']));
    expect(classes('Text')).not.toContain('hidden');
    expect(within(block!).getByRole('button', { name: /app\.chat_block_title/ })).toBeTruthy();
    // The area filter's box is what is sized, so its arrow stays inside it at every width.
    const area = screen.getByRole('combobox', { name: 'Area' });
    expect(area.className).not.toContain('w-auto');
    expect(area.parentElement!.parentElement!.className).toContain('w-full md:w-auto md:min-w-40');
  });

  it('shows a text changed for one store only with that store’s text, and its default beside it', async () => {
    const BROWSE = text('app.chat_list_browse', { default: 'Go to Discover', placeholders: [], storeOverrides: { bazaar: override('See new people') } });
    renderPanel('/content/i18n', textsApi({}, [BROWSE]));
    const [row] = await rows();
    expect(within(row!).getByText('Cafe Bazaar')).toBeTruthy();
    expect(within(row!).getByText('See new people')).toBeTruthy();
    // The Default column names the default (it is changed for a store), not "—".
    const cells = within(row!).getAllByRole('cell');
    expect(cells[1]!.textContent).toBe('Go to Discover');
  });

  it('keeps the language, the search, the area and “changed only” in the address, and says when nothing matches', async () => {
    const api = textsApi({}, []);
    const user = userEvent.setup();
    const { router } = renderPanel('/content/i18n', api);
    expect(await screen.findByText('No text matches.')).toBeTruthy();
    await user.click(screen.getByRole('radio', { name: 'فارسی' }));
    await waitFor(() => expect(router.state.location.search).toBe('?locale=fa'));
    await user.type(screen.getByRole('textbox', { name: 'Search texts' }), 'block{Enter}');
    await waitFor(() => expect(router.state.location.search).toBe('?locale=fa&q=block'));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Area' }), 'chat');
    await user.click(screen.getByRole('switch', { name: 'Changed only' }));
    await waitFor(() => expect(router.state.location.search).toBe('?locale=fa&q=block&group=chat&changed=true'));
    await waitFor(() => expect(api.of('GET /v1/admin/i18n').at(-1)?.query).toEqual({ locale: 'fa', q: 'block', group: 'chat', changed: 'true', limit: '50' }));
    await user.click(screen.getByRole('button', { name: 'Clear the search' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Area' }), '');
    expect(await screen.findByText('No texts changed yet.')).toBeTruthy();
  });

  it('opens a link from the audit log on the text it names', async () => {
    const api = textsApi({}, [BLOCK]);
    renderPanel('/content/i18n?locale=fa&q=app.chat_block_title', api);
    expect(await screen.findByDisplayValue('app.chat_block_title')).toBeTruthy();
    await waitFor(() => expect(api.of('GET /v1/admin/i18n')[0]?.query).toEqual({ locale: 'fa', q: 'app.chat_block_title', limit: '50' }));
  });

  it('writes an override: what must stay, a preview, the rules checked as it is typed, then the exact request', async () => {
    const saved = text('app.chat_block_title', { override: override('Block %1$s now?') });
    const api = textsApi({ 'PUT /v1/admin/i18n/en/app.chat_block_title': () => ({ text: saved, sideEffects: 'done' }) });
    const user = userEvent.setup();
    renderPanel('/content/i18n', api);
    const dialog = await open(user, 'app.chat_block_title');
    expect(within(dialog).getByText('Keep these')).toBeTruthy();
    const value = within(dialog).getByRole('textbox', { name: 'New text' });
    const save = within(dialog).getByRole('button', { name: 'Save changes' });
    expect(save.hasAttribute('disabled')).toBe(true);
    // The default as it is: refused.
    await user.click(within(dialog).getByRole('button', { name: 'Start from default' }));
    expect(within(dialog).getByText('Same as the default.')).toBeTruthy();
    expect(save.hasAttribute('disabled')).toBe(true);
    // A stray % would break the app's formatting.
    await user.clear(value);
    await user.type(value, 'Block 100%% of %1$s?'.replace('%%', '%'));
    expect(within(dialog).getByText('Keep the placeholders as they are.')).toBeTruthy();
    await user.clear(value);
    await user.type(value, 'Block %1$s now?');
    expect(within(dialog).queryByText('Keep the placeholders as they are.')).toBeNull();
    const preview = within(dialog).getByText('Preview').parentElement!;
    expect(within(preview).getByText('%1$s').tagName).toBe('CODE');
    await user.click(save);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.of('PUT /v1/admin/i18n/en/app.chat_block_title')[0]?.body).toEqual({ value: 'Block %1$s now?' });
    expect(await screen.findByText('Saved. Apps show it within minutes.')).toBeTruthy();
    expect(await screen.findByText('now?', { exact: false })).toBeTruthy();
  });

  it('refuses a store’s name in a text of both builds and writes it for that store’s build instead', async () => {
    const api = textsApi({ 'PUT /v1/admin/i18n/en/app.bazaar.chat_composer_hint': () => ({ text: COMPOSER, sideEffects: 'done' }) });
    const user = userEvent.setup();
    renderPanel('/content/i18n', api);
    const dialog = await open(user, 'app.chat_composer_hint');
    // A text with an override per build opens on that build.
    expect(within(dialog).getByRole('radio', { name: 'Cafe Bazaar' }).getAttribute('aria-checked')).toBe('true');
    await user.click(within(dialog).getByRole('radio', { name: 'Both stores' }));
    const value = within(dialog).getByRole('textbox', { name: 'New text' });
    expect((value as HTMLTextAreaElement).value).toBe('Write a message…');
    await user.clear(value);
    await user.type(value, 'Rate us on Cafe Bazaar');
    expect(within(dialog).getByText('Names a store; write the text for that store’s build.')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Write it for Cafe Bazaar' }));
    expect(within(dialog).getByRole('radio', { name: 'Cafe Bazaar' }).getAttribute('aria-checked')).toBe('true');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(api.of('PUT /v1/admin/i18n/en/app.bazaar.chat_composer_hint')[0]?.body).toEqual({ value: 'Rate us on Cafe Bazaar' }));
  });

  it('shows the server’s refusal at the text', async () => {
    const api = textsApi({ 'PUT /v1/admin/i18n/en/push.match.named': () => problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '/value', code: 'placeholder_unknown', message: 'x' }] }) });
    const user = userEvent.setup();
    renderPanel('/content/i18n', api);
    const dialog = await open(user, 'push.match.named');
    await user.type(within(dialog).getByRole('textbox', { name: 'New text' }), 'You and {name} are a match.');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await within(dialog).findByText('This placeholder is not known.')).toBeTruthy();
  });

  it('keeps a locked text’s wording: no text box, no save', async () => {
    const user = userEvent.setup();
    renderPanel('/content/i18n', textsApi());
    const dialog = await open(user, 'app.privacy_notice_title');
    expect(within(dialog).getByText('This text keeps its wording.')).toBeTruthy();
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Save changes' })).toBeNull();
  });

  it('goes back to the default after a confirm', async () => {
    const api = textsApi({ 'DELETE /v1/admin/i18n/en/app.welcome_tagline_old': () => undefined });
    const user = userEvent.setup();
    renderPanel('/content/i18n', api);
    const dialog = await open(user, 'app.welcome_tagline_old');
    // A text this version does not know can only be reset.
    expect(within(dialog).queryByRole('textbox', { name: 'New text' })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Back to default' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Use the default text?' });
    await user.click(within(confirm).getByRole('button', { name: 'Back to default' }));
    await waitFor(() => expect(api.of('DELETE /v1/admin/i18n/en/app.welcome_tagline_old')).toHaveLength(1));
    expect(await screen.findByText('The default text is back.')).toBeTruthy();
  });

  it('reads a text’s history when opened: when, who, before and after, the resets; Load older', async () => {
    const api = textsApi({
      'GET /v1/admin/i18n/en/push.match.named/history': (call) =>
        call.query['cursor']
          ? page([{ id: '7', at: '2026-11-20T08:00:00.000Z', admin: null, action: 'app_text.set', before: null, after: 'First' }])
          : page(
              [
                { id: '9', at: '2026-11-28T09:00:00.000Z', admin: { id: '1', displayName: 'Leila Moradi' }, action: 'app_text.set', before: null, after: 'You and {name} are a match.' },
                { id: '8', at: '2026-11-27T09:00:00.000Z', admin: { id: '1', displayName: 'Leila Moradi' }, action: 'app_text.reset', before: 'Old', after: null },
              ],
              'h1',
            ),
    });
    const user = userEvent.setup();
    renderPanel('/content/i18n', api);
    const dialog = await open(user, 'push.match.named');
    expect(api.of('GET /v1/admin/i18n/en/push.match.named/history')).toHaveLength(0);
    const toggle = within(dialog).getByRole('button', { name: 'History' });
    await user.click(toggle);
    // The toggle controls an element that is there from the moment it opens (loading included).
    expect(document.getElementById(toggle.getAttribute('aria-controls')!)).not.toBeNull();
    const after = await within(dialog).findByText('are a match.', { exact: false });
    // A value is a block in the panel's direction, its text in the text's own direction inside it; "Default" is a panel word.
    const isolate = after.closest('bdi')!;
    expect(isolate.getAttribute('dir')).toBe('ltr');
    expect(isolate.parentElement!.tagName).toBe('P');
    expect(isolate.parentElement!.hasAttribute('dir')).toBe(false);
    const placeholder = within(dialog).getAllByText('Default').find((node) => node.tagName === 'P')!;
    expect(placeholder.hasAttribute('lang')).toBe(false);
    expect(placeholder.hasAttribute('dir')).toBe(false);
    expect(api.of('GET /v1/admin/i18n/en/push.match.named/history')[0]?.query).toEqual({ limit: '20' });
    expect(within(dialog).getAllByText('Leila Moradi')).toHaveLength(2);
    expect(within(dialog).getByText('Old')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Load older' }));
    expect(await within(dialog).findByText('First')).toBeTruthy();
    expect(api.of('GET /v1/admin/i18n/en/push.match.named/history').at(-1)?.query).toEqual({ limit: '20', cursor: 'h1' });
  });

  it('lets a reader read a text and its change, never write one', async () => {
    signInAs(reader);
    const user = userEvent.setup();
    renderPanel('/content/i18n', textsApi());
    const dialog = await open(user, 'app.chat_composer_hint');
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Back to default' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Save changes' })).toBeNull();
    expect(within(dialog).getByText('Say hello…')).toBeTruthy();
    expect(within(dialog).queryByText('Preview')).toBeNull();
  });

  it('reads in Persian', async () => {
    const api = textsApi({}, [text('app.chat_block_title', { default: '%1$s رو مسدود می‌کنی؟' })]);
    renderPanel('/content/i18n', api, { locale: 'fa' });
    expect(await screen.findByRole('heading', { level: 1, name: 'نوشته‌های اپ' })).toBeTruthy();
    expect(api.of('GET /v1/admin/i18n')[0]?.query).toEqual({ locale: 'fa', limit: '50' });
    const [row] = await rows();
    expect(within(row!).getByText(wholeText('%1$s رو مسدود می‌کنی؟')).closest('[lang]')?.getAttribute('dir')).toBe('rtl');
  });
});
