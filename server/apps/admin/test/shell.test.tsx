// The panel's frame: the search over everything (Ctrl+K, ⌘K), the trail in the top bar, the phone's bar and what is behind it, and J/K/Enter in a list.
import { expandGrants } from '@app/shared';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../src/i18n/I18nProvider';
import { useListKeys } from '../src/lib/listKeys';
import { setSingleKeys } from '../src/lib/singleKeys';
import { foldText, isApple, isPaletteKey, sectionOf } from '../src/lib/palette';
import { adminWith, fakeApi, renderPanel, resetPanel, signInAs } from './panel';
import { live } from './statsFixtures';
import { settingsOf } from './supportFixtures';
import { summary } from './userFixtures';

beforeEach(() => {
  resetPanel();
});

const users = { 'GET /v1/admin/users': () => ({ items: [], nextCursor: null }) };
const agent = () => signInAs(adminWith(expandGrants(['users.read', 'support.*', 'dashboard.read']), ['support']));

describe('the search over the panel', () => {
  it('opens with Ctrl+K, lists the pages the admin may open, filters as they type and opens one with Enter', async () => {
    agent();
    const { router } = renderPanel('/users', fakeApi(users));
    await screen.findByRole('heading', { level: 1, name: 'People' });

    await userEvent.keyboard('{Control>}k{/Control}');
    const dialog = await screen.findByRole('dialog', { name: 'Search the panel' });
    const options = () => within(dialog).getAllByRole('option').map((option) => option.textContent);
    expect(options().some((text) => text?.startsWith('People'))).toBe(true);
    expect(options().some((text) => text?.startsWith('Support'))).toBe(true);
    // A page the role does not reach is not offered.
    expect(options().some((text) => text?.startsWith('Plans'))).toBe(false);
    expect(options().some((text) => text?.startsWith('Audit log'))).toBe(false);

    const box = within(dialog).getByRole('combobox');
    expect(document.activeElement).toBe(box);
    await userEvent.type(box, 'supp');
    // The page called so, then the place's other page, then the way to the people of that name.
    expect(options()).toEqual(['Support', 'Ready answers and timesSupport', 'Look for “supp” among the people']);
    const first = within(dialog).getAllByRole('option')[0]!;
    expect(first.getAttribute('aria-selected')).toBe('true');
    expect(box.getAttribute('aria-activedescendant')).toBe(first.id);
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/support'));
    expect(screen.queryByRole('dialog', { name: 'Search the panel' })).toBeNull();
  });

  it('moves with the arrow keys, says when nothing matches and closes with Escape', async () => {
    agent();
    const { router } = renderPanel('/users', fakeApi(users));
    await screen.findByRole('heading', { level: 1, name: 'People' });
    await userEvent.click(screen.getAllByRole('button', { name: /^Search a control/ })[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'Search the panel' });
    const selected = () => within(dialog).getAllByRole('option').find((option) => option.getAttribute('aria-selected') === 'true')?.textContent;
    expect(selected()).toMatch(/^Dashboard/);
    expect(within(dialog).getByRole('combobox').getAttribute('aria-expanded')).toBe('true');
    await userEvent.keyboard('{ArrowDown}');
    expect(selected()).toMatch(/^People/);
    await userEvent.keyboard('{ArrowUp}{ArrowUp}');
    // Up from the first wraps to the last (the agent's last place is the statistics).
    expect(selected()).toMatch(/^Right now/);

    await userEvent.type(within(dialog).getByRole('combobox'), 'zzz');
    // Nothing of the panel is called so; the way to the people stays.
    expect(within(dialog).getByText('Nothing matches “zzz”.')).toBeTruthy();
    expect(within(dialog).getAllByRole('option').map((option) => option.textContent)).toEqual(['Look for “zzz” among the people']);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(router.state.location.pathname).toBe('/users');
  });

  it('shows ⌘K on a Mac and Ctrl K elsewhere, and only that pair with the K key opens it, whatever the layout types there', () => {
    expect(isApple('MacIntel')).toBe(true);
    expect(isApple('iPhone')).toBe(true);
    expect(isApple('Win32')).toBe(false);
    expect(isApple('Linux x86_64')).toBe(false);
    const key = (init: Partial<KeyboardEvent>) => ({ key: 'k', code: 'KeyK', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...init });
    const elsewhere = false;
    const mac = true;
    expect(isPaletteKey(key({ ctrlKey: true }), elsewhere)).toBe(true);
    expect(isPaletteKey(key({ metaKey: true, key: 'K' }), mac)).toBe(true);
    // A Persian layout types ن on the K key.
    expect(isPaletteKey(key({ ctrlKey: true, key: 'ن' }), elsewhere)).toBe(true);
    expect(isPaletteKey(key({ metaKey: true, key: 'ن' }), mac)).toBe(true);
    // On a Mac, Ctrl+K stays the text field's own (delete to the end of the line); elsewhere the system key is not the shortcut.
    expect(isPaletteKey(key({ ctrlKey: true }), mac)).toBe(false);
    expect(isPaletteKey(key({ metaKey: true }), elsewhere)).toBe(false);
    expect(isPaletteKey(key({ ctrlKey: true, metaKey: true }), elsewhere)).toBe(false);
    expect(isPaletteKey(key({}), elsewhere)).toBe(false);
    expect(isPaletteKey(key({ ctrlKey: true, shiftKey: true }), elsewhere)).toBe(false);
    expect(isPaletteKey(key({ ctrlKey: true, key: 'j', code: 'KeyJ' }), elsewhere)).toBe(false);
    // An event without the key's place (a synthetic one) goes by the letter.
    expect(isPaletteKey(key({ ctrlKey: true, code: '' }), elsewhere)).toBe(true);
    expect(isPaletteKey(key({ ctrlKey: true, code: '', key: 'ن' }), elsewhere)).toBe(false);
  });

  it('opens from a Persian layout, and stands down while another dialog is open', async () => {
    agent();
    renderPanel('/users', fakeApi(users));
    await screen.findByRole('heading', { level: 1, name: 'People' });
    // A dialog with typed text in it (a ban's reason): Ctrl+K must not lead away from it.
    const other = document.createElement('div');
    other.setAttribute('role', 'dialog');
    other.setAttribute('data-state', 'open');
    document.body.append(other);
    act(() => {
      fireEvent.keyDown(document.body, { key: 'ن', code: 'KeyK', ctrlKey: true });
    });
    expect(screen.queryByRole('dialog', { name: 'Search the panel' })).toBeNull();
    other.remove();
    act(() => {
      fireEvent.keyDown(document.body, { key: 'ن', code: 'KeyK', ctrlKey: true });
    });
    expect(await screen.findByRole('dialog', { name: 'Search the panel' })).toBeTruthy();
    // Its own shortcut closes it again.
    act(() => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'k', code: 'KeyK', ctrlKey: true });
    });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Search the panel' })).toBeNull());
  });

  it('says how much the query finds, or that nothing does, in a status', async () => {
    // Without users.read there is no way to the people: nothing found leaves nothing listed.
    signInAs(adminWith(expandGrants(['support.*', 'dashboard.read']), ['custom']));
    renderPanel('/me/security', fakeApi({ 'GET /v1/admin/me/sessions': () => ({ items: [] }) }));
    await screen.findByRole('heading', { level: 1, name: 'Security and sessions' });
    const opener = screen.getAllByRole('button', { name: /^Search a control/ })[0]!;
    await userEvent.click(opener);
    const dialog = await screen.findByRole('dialog', { name: 'Search the panel' });
    const box = within(dialog).getByRole('combobox');
    await userEvent.type(box, 'supp');
    expect(within(dialog).getByRole('status').textContent).toBe('Found: 2');
    await userEvent.type(box, 'zzz');
    expect(within(dialog).getByRole('status').textContent).toBe('Nothing matches “suppzzz”.');
    // No empty listbox left to announce, no option the field points at, and it no longer says it is expanded.
    expect(within(dialog).queryByRole('listbox')).toBeNull();
    expect(box.hasAttribute('aria-activedescendant')).toBe(false);
    expect(box.getAttribute('aria-expanded')).toBe('false');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Focus goes back to what opened it.
    expect(document.activeElement).toBe(opener);
  });

  it('finds a person by name a moment after the typing stops, and opens their page', async () => {
    agent();
    const api = fakeApi({ ...users, 'POST /v1/admin/users/search': () => ({ items: [summary('aaaaaaaaaaaaa', { name: 'Sara Ahmadi' })] }) });
    const { router } = renderPanel('/users', api);
    await screen.findByRole('heading', { level: 1, name: 'People' });
    await userEvent.keyboard('{Control>}k{/Control}');
    const dialog = await screen.findByRole('dialog', { name: 'Search the panel' });
    await userEvent.type(within(dialog).getByRole('combobox'), 'sar');
    const person = await within(dialog).findByRole('option', { name: /Sara Ahmadi/ });
    // Asked once, for what was typed in the end, and never in the address.
    expect(api.of('POST /v1/admin/users/search').map((call) => [call.body, call.query])).toEqual([[{ q: 'sar' }, {}]]);
    await userEvent.click(person);
    await waitFor(() => expect(router.state.location.pathname).toBe('/users/aaaaaaaaaaaaa'));
  });

  it('takes a number to the people’s page to be looked up there, and never asks for it letter by letter', async () => {
    agent();
    const api = fakeApi({ ...users, 'GET /v1/admin/tickets': () => ({ items: [], nextCursor: null }), 'POST /v1/admin/users/search': () => ({ items: [summary('aaaaaaaaaaaaa', { name: 'Sara Ahmadi' })] }) });
    const { router } = renderPanel('/support', api);
    await screen.findByRole('heading', { level: 1, name: 'Requests' });
    await userEvent.keyboard('{Control>}k{/Control}');
    const dialog = await screen.findByRole('dialog', { name: 'Search the panel' });
    await userEvent.type(within(dialog).getByRole('combobox'), '09121112233');
    await userEvent.click(within(dialog).getByRole('option', { name: 'Look for “09121112233” among the people' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/users'));
    // Asked for once, there; it went with the visit, not in the address, and is forgotten after it.
    await waitFor(() => expect(api.of('POST /v1/admin/users/search').map((call) => (call.body as { q: string }).q)).toEqual(['09121112233']));
    expect(await screen.findByRole('link', { name: /Sara Ahmadi/ })).toBeTruthy();
    expect(router.state.location.search).toBe('');
    await waitFor(() => expect(router.state.location.state).toBeNull());
  });

  it('folds the letters people type either way', () => {
    expect(foldText('می‌شود  ك')).toBe('میشود ک');
    expect(foldText('آدم‌ها')).toBe(foldText('ادمها'));
    expect(foldText('جزئیات')).toBe(foldText('جزییات'));
    expect(foldText('İSTATİSTİK')).toBe('istatistik');
  });
});

describe('the top bar', () => {
  it('names the place and the page, the page alone where the place has no other, and links back from a deeper page', async () => {
    agent();
    const view = renderPanel('/users', fakeApi(users));
    await screen.findByRole('heading', { level: 1, name: 'People' });
    const trail = () => screen.getByRole('navigation', { name: 'Where you are' });
    // The place and its only page go by one name: it stands there once.
    expect(within(trail()).getAllByText('People').map((it) => it.getAttribute('aria-current'))).toEqual(['page']);
    view.unmount();
    const two = renderPanel('/support/settings', fakeApi({ 'GET /v1/admin/support/settings': () => settingsOf(), 'GET /v1/admin/support/tags': () => ({ items: [] }), 'GET /v1/admin/support/replies': () => ({ items: [] }) }));
    await screen.findByRole('heading', { level: 1, name: 'Ready answers and times' });
    expect(within(trail()).getByText('Support')).toBeTruthy();
    expect(within(trail()).getByText('Ready answers and times').getAttribute('aria-current')).toBe('page');
    two.unmount();
    renderPanel('/support/12', fakeApi({}));
    await waitFor(() => expect(within(trail()).getByRole('link', { name: 'Requests' }).getAttribute('href')).toBe('/support'));
    // A phone, which has no trail to press, has the way back beside the name.
    expect(screen.getByRole('link', { name: 'Back to Requests' }).getAttribute('href')).toBe('/support');
    expect(sectionOf('/support/123', [{ path: '' }, { path: 'support' }, { path: 'support/settings' }])?.path).toBe('support');
    expect(sectionOf('/support/settings', [{ path: '' }, { path: 'support' }, { path: 'support/settings' }])?.path).toBe('support/settings');
    expect(sectionOf('/', [{ path: '' }, { path: 'users' }])?.path).toBe('');
    expect(sectionOf('/nowhere', [{ path: '' }, { path: 'users' }])).toBeNull();
  });

  it('leads with the place only from 1280 wide, so the page’s own name keeps its room; a phone reads the place, its pages stand under it', async () => {
    agent();
    renderPanel('/support', fakeApi({ 'GET /v1/admin/tickets': () => ({ items: [], nextCursor: null }) }));
    await screen.findByRole('heading', { level: 1, name: 'Requests' });
    const trail = screen.getByRole('navigation', { name: 'Where you are' });
    // Under its place's name a page goes by its short one, never «Support › Support».
    const [place, page] = ['Support', 'Requests'].map((name) => within(trail).getByText(name).closest('li')!);
    expect(place!.className.split(' ')).toEqual(expect.arrayContaining(['lg:hidden', 'xl:block', 'max-lg:text-foreground']));
    expect(page!.className.split(' ')).toContain('max-lg:hidden');
    const tabs = screen.getByRole('navigation', { name: 'Support' });
    expect(tabs.className.split(' ')).toContain('lg:hidden');
    expect(within(tabs).getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href'), link.getAttribute('aria-current')])).toEqual([
      ['Requests', '/support', 'page'],
      ['Ready answers and times', '/support/settings', null],
    ]);
    // The search: its full field from 1280 wide, its icon below that (at 1024 the field left the page's name 70 px).
    const header = within(screen.getByRole('banner'));
    const both = header.getAllByRole('button', { name: 'Search a control, a person, a page' });
    expect(both).toHaveLength(2);
    const field = both.find((b) => b.textContent.includes('Search a control'))!;
    const icon = both.find((b) => b !== field)!;
    expect(field.className.split(' ')).toEqual(expect.arrayContaining(['hidden', 'xl:flex']));
    expect(field.className).not.toMatch(/(^| )md:flex/);
    expect(icon.className.split(' ')).toContain('xl:hidden');
    expect(icon.className).not.toMatch(/(^| )md:hidden/);
  });

  it('opens a new page at its top; a change of query string or going back leaves the scroll to the page and the browser', async () => {
    agent();
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    const { router } = renderPanel('/users', fakeApi({ ...users, 'GET /v1/admin/support/requests': () => ({ items: [], nextCursor: null }) }));
    await screen.findByRole('heading', { level: 1, name: 'People' });
    expect(scrollTo).not.toHaveBeenCalled();
    // The router commits a page in a transition: the next page is drawn once its code has loaded.
    await act(async () => {
      await router.navigate('/support');
    });
    await screen.findByRole('heading', { level: 1, name: 'Requests' });
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo).toHaveBeenLastCalledWith(0, 0);
    await act(async () => {
      await router.navigate('/support?view=closed');
    });
    await waitFor(() => expect(router.state.location.search).toBe('?view=closed'));
    expect(scrollTo).toHaveBeenCalledTimes(1);
    await act(async () => {
      await router.navigate(-1);
    });
    await act(async () => {
      await router.navigate(-1);
    });
    await screen.findByRole('heading', { level: 1, name: 'People' });
    expect(router.state.location.pathname).toBe('/users');
    expect(scrollTo).toHaveBeenCalledTimes(1);
    scrollTo.mockRestore();
  });

  it('keeps the places in the menu, each with its icon, and the search with its shortcut', async () => {
    agent();
    renderPanel('/users', fakeApi(users));
    await screen.findByRole('heading', { level: 1, name: 'People' });
    const nav = screen.getByRole('navigation', { name: 'Sections' });
    for (const link of within(nav).getAllByRole('link')) expect(link.querySelector('svg'), link.textContent ?? '').not.toBeNull();
    const jump = screen.getAllByRole('button', { name: /^Search a control/ })[0]!;
    expect(jump.querySelectorAll('kbd')).toHaveLength(2);
  });
});

function List({ open }: { open: (name: string) => void }) {
  const names = ['Sara', 'Arash', 'Kian'];
  const { active, rowProps } = useListKeys({ items: names, open });
  return (
    <div>
      <button type="button">Elsewhere</button>
      <input aria-label="Search" />
      <table>
        <tbody>
          {names.map((name, index) => (
            <tr key={name} {...rowProps(index)}>
              <td>
                <a href={`#${name}`}>{name}</a>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <output>{active ?? 'none'}</output>
    </div>
  );
}

describe('J, K and Enter in a list', () => {
  it('move focus through the rows, mark the row reached, and leave a field and a modifier alone', async () => {
    const open = vi.fn();
    render(
      <MemoryRouter>
        <I18nProvider>
          <List open={open} />
        </I18nProvider>
      </MemoryRouter>,
    );
    const link = (name: string) => screen.getByRole('link', { name });
    await userEvent.keyboard('j');
    expect(document.activeElement).toBe(link('Sara'));
    expect(link('Sara').closest('tr')!.getAttribute('data-active')).toBe('true');
    await userEvent.keyboard('jj');
    expect(document.activeElement).toBe(link('Kian'));
    // The last row stays the last.
    await userEvent.keyboard('j');
    expect(document.activeElement).toBe(link('Kian'));
    await userEvent.keyboard('k');
    expect(document.activeElement).toBe(link('Arash'));
    expect(screen.getByRole('status').textContent).toBe('1');
    expect(link('Kian').closest('tr')!.hasAttribute('data-active')).toBe(false);

    // Typing in a field, or Ctrl+J, moves nothing.
    await userEvent.click(screen.getByRole('textbox', { name: 'Search' }));
    await userEvent.keyboard('j');
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Search' }));
    act(() => {
      fireEvent.keyDown(document.body, { key: 'j', ctrlKey: true });
    });
    expect(screen.getByRole('status').textContent).toBe('1');
    expect(open).not.toHaveBeenCalled();
  });

  it('go by the key’s place, so a Persian layout (ت and ن on J and K) moves too', () => {
    render(
      <MemoryRouter>
        <I18nProvider>
          <List open={vi.fn()} />
        </I18nProvider>
      </MemoryRouter>,
    );
    act(() => {
      fireEvent.keyDown(document.body, { key: 'ت', code: 'KeyJ' });
    });
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Sara' }));
    act(() => {
      fireEvent.keyDown(document.activeElement!, { key: 'ت', code: 'KeyJ' });
    });
    act(() => {
      fireEvent.keyDown(document.activeElement!, { key: 'ن', code: 'KeyK' });
    });
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Sara' }));
    // Another letter on the J key's neighbour does nothing.
    act(() => {
      fireEvent.keyDown(document.activeElement!, { key: 'ل', code: 'KeyL' });
    });
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Sara' }));
  });

  it('act only while focus is in the list or on the page itself, not from a control elsewhere', async () => {
    render(
      <MemoryRouter>
        <I18nProvider>
          <List open={vi.fn()} />
        </I18nProvider>
      </MemoryRouter>,
    );
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
    elsewhere.focus();
    await userEvent.keyboard('j');
    expect(document.activeElement).toBe(elsewhere);
    expect(screen.getByRole('status').textContent).toBe('none');
    // From the page itself (nothing focused) and then inside the list, they move.
    elsewhere.blur();
    await userEvent.keyboard('j');
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Sara' }));
    await userEvent.keyboard('j');
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Arash' }));
  });

  it('do nothing while the single-key shortcuts are turned off, from the page or inside the list', async () => {
    render(
      <MemoryRouter>
        <I18nProvider>
          <List open={vi.fn()} />
        </I18nProvider>
      </MemoryRouter>,
    );
    try {
      setSingleKeys(false);
      await userEvent.keyboard('j');
      expect(document.activeElement).toBe(document.body);
      expect(screen.getByRole('status').textContent).toBe('none');
      screen.getByRole('link', { name: 'Sara' }).focus();
      await userEvent.keyboard('j');
      expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Sara' }));
    } finally {
      setSingleKeys(true);
    }
    await userEvent.keyboard('j');
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Arash' }));
  });
});

describe('the bar of a phone', () => {
  const bar = () => screen.getByRole('navigation', { name: 'Main places' });
  const names = (list: HTMLElement) =>
    within(list)
      .getAllByRole('link')
      .map((link) => [link.textContent, link.getAttribute('href')]);

  it('holds the four places used most that the admin may open, marks the open one, and keeps the rest behind «More»', async () => {
    signInAs(adminWith(expandGrants(['*']), ['superadmin']));
    renderPanel('/users', fakeApi(users));
    await screen.findByRole('heading', { level: 1, name: 'People' });
    expect(names(bar())).toEqual([
      ['Today', '/'],
      ['Review', '/moderation/people'],
      ['People', '/users'],
      ['Control', '/control'],
    ]);
    expect(within(bar()).getByRole('link', { name: 'People' }).getAttribute('aria-current')).toBe('true');
    expect(within(bar()).getByRole('button', { name: 'More' })).toBeTruthy();
  });

  it('gives the room of a place the admin may not open to the next', async () => {
    agent();
    renderPanel('/users', fakeApi(users));
    await screen.findByRole('heading', { level: 1, name: 'People' });
    expect(names(bar())).toEqual([
      ['Today', '/'],
      ['People', '/users'],
      ['Support', '/support'],
      ['Statistics', '/stats'],
    ]);
  });

  it('opens every place in a sheet: focus goes in, Escape closes it and focus comes back; it holds the pickers and the account', async () => {
    agent();
    renderPanel('/users', fakeApi(users));
    await screen.findByRole('heading', { level: 1, name: 'People' });
    const more = within(bar()).getByRole('button', { name: 'More' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    await userEvent.click(more);
    const sheet = await screen.findByRole('dialog', { name: 'All places' });
    // The sheet itself has the focus: its name is read, and no box of it looks chosen.
    expect(document.activeElement).toBe(sheet);
    expect(sheet.contains(document.activeElement)).toBe(true);
    expect(names(within(sheet).getByRole('navigation', { name: 'All places' })).map(([name]) => name)).toEqual(['Today', 'People', 'Support', 'Statistics']);
    expect(within(sheet).getByRole('radiogroup', { name: 'Theme' })).toBeTruthy();
    expect(within(sheet).getByRole('combobox', { name: 'Language' })).toBeTruthy();
    expect(within(sheet).getByRole('link', { name: 'Security and sessions' }).getAttribute('href')).toBe('/me/security');
    expect(within(sheet).getByRole('button', { name: 'Sign out' })).toBeTruthy();
    // The page behind is out of reach while it is open.
    expect(screen.queryByRole('navigation', { name: 'Main places' })).toBeNull();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'All places' })).toBeNull());
    expect(document.activeElement).toBe(more);
  });

  it('closes the sheet with the place chosen in it', async () => {
    agent();
    const { router } = renderPanel('/users', fakeApi({ ...users, 'GET /v1/admin/tickets': () => ({ items: [], nextCursor: null }) }));
    await screen.findByRole('heading', { level: 1, name: 'People' });
    await userEvent.click(within(bar()).getByRole('button', { name: 'More' }));
    const sheet = await screen.findByRole('dialog', { name: 'All places' });
    await userEvent.click(within(sheet).getByRole('link', { name: 'Support' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/support'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

describe('what waits, in the menu', () => {
  const asked = (answer: () => unknown = () => live()) => fakeApi({ ...users, 'GET /v1/admin/stats/live': answer });

  it('stands beside its place, red when something is urgent, and beside each page once the place is open', async () => {
    signInAs(adminWith(expandGrants(['*']), ['superadmin']));
    const view = renderPanel('/users', asked());
    await screen.findByRole('heading', { level: 1, name: 'People' });
    const nav = () => within(screen.getByRole('navigation', { name: 'Sections' }));
    // Photos 37, videos 6, face checks 9, texts 12, reports 23 and appeals 4; some reports are urgent.
    const review = await nav().findByRole('link', { name: /^Review/ });
    await waitFor(() => expect(review.querySelector('[data-slot="waiting"]')).not.toBeNull());
    expect(review.querySelector('[data-slot="waiting"]')!.className).toContain('text-destructive');
    expect(review.textContent).toBe('Review9191 waiting, some urgent');
    expect(nav().getByRole('link', { name: /^Support/ }).textContent).toBe('Support99+99+ waiting');
    expect(nav().getByRole('link', { name: 'People' })).toBeTruthy();
    // The phone's bar: Review wears its own number, «More» what waits behind it.
    const bar = within(screen.getByRole('navigation', { name: 'Main places' }));
    expect(bar.getByRole('link', { name: /^Review/ }).querySelector('[data-slot="waiting"]')).not.toBeNull();
    expect(bar.getByRole('button', { name: /^More/ }).querySelector('[data-slot="waiting"]')).not.toBeNull();
    view.unmount();

    renderPanel('/moderation/reports', fakeApi({ 'GET /v1/admin/reports': () => ({ items: [], nextCursor: null }), 'GET /v1/admin/stats/live': () => live() }));
    await screen.findByRole('heading', { level: 1, name: 'Reports' });
    await waitFor(() => expect(nav().getByRole('link', { name: /^Photos/ }).textContent).toBe('Photos3737 waiting'));
    expect(nav().getByRole('link', { name: /^Reports/ }).textContent).toBe('Reports2323 waiting, some urgent');
    // Open, the place itself no longer adds them up.
    expect(nav().getByRole('link', { name: 'Review' }).querySelector('[data-slot="waiting"]')).toBeNull();
  });

  it('is not asked for a role without the figures', async () => {
    signInAs(adminWith(['users.read'], ['custom']));
    const api = asked();
    renderPanel('/users', api);
    await screen.findByRole('heading', { level: 1, name: 'People' });
    expect(api.of('GET /v1/admin/stats/live')).toHaveLength(0);
    expect(screen.queryByText('Everything is working')).toBeNull();
  });

  it('has a light beside the account that says what is wrong, and leads to the server’s page for whoever reads it', async () => {
    signInAs(adminWith(expandGrants(['*']), ['superadmin']));
    const view = renderPanel('/users', asked());
    const header = () => within(screen.getByRole('banner'));
    // One of the streams is 92 seconds behind with a dead entry.
    expect((await header().findByRole('link', { name: 'Something needs a look' })).getAttribute('href')).toBe('/system/jobs');
    view.unmount();
    resetPanel();
    signInAs(adminWith(['users.read', 'dashboard.read'], ['custom']));
    renderPanel('/users', asked(() => live({ worker: { alive: false, lastBeatAt: null } })));
    expect(await header().findByText('Something has stopped')).toBeTruthy();
    expect(header().queryByRole('link', { name: 'Something has stopped' })).toBeNull();
  });
});

describe('the account menu', () => {
  it('keeps the account menu to the account (no pickers inside a menu) and names its button by what it shows', async () => {
    agent();
    renderPanel('/users', fakeApi(users));
    await screen.findByRole('heading', { level: 1, name: 'People' });
    const account = screen.getByRole('button', { name: /Your account/ });
    await userEvent.click(account);
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('radiogroup')).toBeNull();
    expect(within(menu).queryByRole('combobox')).toBeNull();
  });

  it('turns the single-key shortcuts off and on from the account menu, keeps the choice, and hides the list keys hint', async () => {
    agent();
    renderPanel('/users', fakeApi({ 'GET /v1/admin/users': () => ({ items: [summary('aaaaaaaaaaaaa', { name: 'Sara Ahmadi' })], nextCursor: null }) }));
    await screen.findByRole('heading', { level: 1, name: 'People' });
    expect(await screen.findByText('J and K move through the list, Enter opens')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: /Your account/ }));
    const item = await screen.findByRole('menuitemcheckbox', { name: 'Single-key shortcuts' });
    expect(item.getAttribute('aria-checked')).toBe('true');
    try {
      await userEvent.click(item);
      // The menu stays open to show the change.
      expect(screen.getByRole('menuitemcheckbox', { name: 'Single-key shortcuts' }).getAttribute('aria-checked')).toBe('false');
      expect(window.localStorage.getItem('admin.singleKeys')).toBe('off');
      await userEvent.keyboard('{Escape}');
      expect(screen.queryByText('J and K move through the list, Enter opens')).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: /Your account/ }));
      await userEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Single-key shortcuts' }));
      expect(window.localStorage.getItem('admin.singleKeys')).toBe('on');
    } finally {
      setSingleKeys(true);
    }
  });
});

describe('the theme picker', () => {
  it('is one radio group with one tab stop, moved by the arrow keys', async () => {
    agent();
    renderPanel('/users', fakeApi(users));
    await screen.findByRole('heading', { level: 1, name: 'People' });
    const group = screen.getAllByRole('radiogroup', { name: 'Theme' })[0]!;
    const radios = within(group).getAllByRole('radio');
    expect(radios.map((radio) => radio.getAttribute('tabindex'))).toEqual(radios.map((radio) => (radio.getAttribute('aria-checked') === 'true' ? '0' : '-1')));
    radios.find((radio) => radio.getAttribute('aria-checked') === 'true')!.focus();
    await userEvent.keyboard('{ArrowDown}');
    const checked = within(group)
      .getAllByRole('radio')
      .find((radio) => radio.getAttribute('aria-checked') === 'true');
    expect(document.activeElement).toBe(checked);
  });
});
