// The redesigned frame: the jump-to palette (Ctrl+K, ⌘K), the trail in the top bar, and J/K/Enter in a list.
import { expandGrants } from '@app/shared';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../src/i18n/I18nProvider';
import { useListKeys } from '../src/lib/listKeys';
import { setSingleKeys } from '../src/lib/singleKeys';
import { filterEntries, foldText, isApple, isPaletteKey, sectionOf } from '../src/lib/palette';
import { adminWith, fakeApi, renderPanel, resetPanel, signInAs } from './panel';
import { summary } from './userFixtures';

beforeEach(() => {
  resetPanel();
});

const users = { 'GET /v1/admin/users': () => ({ items: [], nextCursor: null }) };
const agent = () => signInAs(adminWith(expandGrants(['users.read', 'support.*', 'dashboard.read']), ['support']));

describe('the jump-to palette', () => {
  it('opens with Ctrl+K, lists the sections the admin may open, filters as they type and opens one with Enter', async () => {
    agent();
    const { router } = renderPanel('/users', fakeApi(users));
    await screen.findByRole('heading', { level: 1, name: 'Users' });

    await userEvent.keyboard('{Control>}k{/Control}');
    const dialog = await screen.findByRole('dialog', { name: 'Jump to a section' });
    const options = () => within(dialog).getAllByRole('option').map((option) => option.textContent);
    expect(options().some((text) => text?.startsWith('Users'))).toBe(true);
    expect(options().some((text) => text?.startsWith('Support'))).toBe(true);
    // A section the role does not reach is not offered.
    expect(options().some((text) => text?.startsWith('Plans'))).toBe(false);
    expect(options().some((text) => text?.startsWith('Audit log'))).toBe(false);

    const box = within(dialog).getByRole('combobox');
    expect(document.activeElement).toBe(box);
    await userEvent.type(box, 'supp');
    expect(options()).toHaveLength(1);
    expect(within(dialog).getByRole('option').getAttribute('aria-selected')).toBe('true');
    expect(box.getAttribute('aria-activedescendant')).toBe(within(dialog).getByRole('option').id);
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/support'));
    expect(screen.queryByRole('dialog', { name: 'Jump to a section' })).toBeNull();
  });

  it('moves with the arrow keys, says when nothing matches and closes with Escape', async () => {
    agent();
    const { router } = renderPanel('/users', fakeApi(users));
    await screen.findByRole('heading', { level: 1, name: 'Users' });
    await userEvent.click(screen.getAllByRole('button', { name: /Jump to/ })[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'Jump to a section' });
    const selected = () => within(dialog).getAllByRole('option').find((option) => option.getAttribute('aria-selected') === 'true')?.textContent;
    expect(selected()).toMatch(/^Dashboard/);
    expect(within(dialog).getByRole('combobox').getAttribute('aria-expanded')).toBe('true');
    await userEvent.keyboard('{ArrowDown}');
    expect(selected()).toMatch(/^Statistics/);
    await userEvent.keyboard('{ArrowUp}{ArrowUp}');
    // Up from the first wraps to the last (the agent's last section is Support).
    expect(selected()).toMatch(/^Support/);

    await userEvent.type(within(dialog).getByRole('combobox'), 'zzz');
    expect(within(dialog).queryAllByRole('option')).toHaveLength(0);
    expect(within(dialog).getByText('No section matches “zzz”.')).toBeTruthy();
    // Nothing listed: the combobox no longer says it is expanded.
    expect(within(dialog).getByRole('combobox').getAttribute('aria-expanded')).toBe('false');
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
    await screen.findByRole('heading', { level: 1, name: 'Users' });
    // A dialog with typed text in it (a ban's reason): Ctrl+K must not lead away from it.
    const other = document.createElement('div');
    other.setAttribute('role', 'dialog');
    other.setAttribute('data-state', 'open');
    document.body.append(other);
    act(() => {
      fireEvent.keyDown(document.body, { key: 'ن', code: 'KeyK', ctrlKey: true });
    });
    expect(screen.queryByRole('dialog', { name: 'Jump to a section' })).toBeNull();
    other.remove();
    act(() => {
      fireEvent.keyDown(document.body, { key: 'ن', code: 'KeyK', ctrlKey: true });
    });
    expect(await screen.findByRole('dialog', { name: 'Jump to a section' })).toBeTruthy();
    // Its own shortcut closes it again.
    act(() => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'k', code: 'KeyK', ctrlKey: true });
    });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Jump to a section' })).toBeNull());
  });

  it('says how many sections the query leaves, or that none matches, in a status', async () => {
    agent();
    renderPanel('/users', fakeApi(users));
    await screen.findByRole('heading', { level: 1, name: 'Users' });
    const opener = screen.getAllByRole('button', { name: /Jump to/ })[0]!;
    await userEvent.click(opener);
    const dialog = await screen.findByRole('dialog', { name: 'Jump to a section' });
    const box = within(dialog).getByRole('combobox');
    await userEvent.type(box, 'supp');
    expect(within(dialog).getByRole('status').textContent).toBe('Sections found: 1');
    await userEvent.type(box, 'zzz');
    expect(within(dialog).getByRole('status').textContent).toBe('No section matches “suppzzz”.');
    // No empty listbox left to announce, and no option the field points at.
    expect(within(dialog).queryByRole('listbox')).toBeNull();
    expect(box.hasAttribute('aria-activedescendant')).toBe(false);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Focus goes back to what opened it.
    expect(document.activeElement).toBe(opener);
  });

  it('finds a section by its Persian name with either form of ی and ک, by its group, and by its path', () => {
    const entries = [
      { path: 'users', name: 'کاربران', group: 'عملیات' },
      { path: 'support', name: 'پشتیبانی', group: 'عملیات' },
      { path: 'system/jobs', name: 'کارها و سلامت سیستم', group: 'سیستم' },
    ];
    const find = (query: string) => filterEntries(entries, query, (entry) => [entry.name, entry.group]).map((entry) => entry.path);
    expect(find('')).toEqual(['users', 'support', 'system/jobs']);
    expect(find('كار')).toEqual(['users', 'system/jobs']);
    expect(find('سلامت')).toEqual(['system/jobs']);
    expect(find('عملیات')).toEqual(['users', 'support']);
    expect(find('jobs')).toEqual(['system/jobs']);
    expect(foldText('می‌شود  ك')).toBe('میشود ک');
  });

  it('finds a Turkish section by its name typed in lower case, with or without the dotted and dotless i', () => {
    const entries = [
      { path: 'moderation/appeals', name: 'İtirazlar', group: 'Moderasyon' },
      { path: 'stats', name: 'İstatistikler', group: 'Genel bakış' },
      { path: 'content/fields', name: 'İçerik', group: 'Uygulama' },
      { path: 'users', name: 'Kullanıcılar', group: 'İşlemler' },
    ];
    const find = (query: string) => filterEntries(entries, query, (entry) => [entry.name, entry.group]).map((entry) => entry.path);
    expect(find('itiraz')).toEqual(['moderation/appeals']);
    expect(find('İtiraz')).toEqual(['moderation/appeals']);
    expect(find('istat')).toEqual(['stats']);
    expect(find('içerik')).toEqual(['content/fields']);
    expect(find('işlem')).toEqual(['users']);
    expect(find('kullanici')).toEqual(['users']);
    expect(find('KULLANICI')).toEqual(['users']);
  });
});

describe('the top bar', () => {
  it('names the group and the section of the page, and links back to the section from a deeper page', async () => {
    agent();
    renderPanel('/users', fakeApi(users));
    await screen.findByRole('heading', { level: 1, name: 'Users' });
    const trail = screen.getByRole('navigation', { name: 'Where you are' });
    expect(within(trail).getByText('Operations')).toBeTruthy();
    expect(within(trail).getByText('Users').getAttribute('aria-current')).toBe('page');
    expect(sectionOf('/support/123', [{ path: '' }, { path: 'support' }, { path: 'support/settings' }])?.path).toBe('support');
    expect(sectionOf('/support/settings', [{ path: '' }, { path: 'support' }, { path: 'support/settings' }])?.path).toBe('support/settings');
    expect(sectionOf('/', [{ path: '' }, { path: 'users' }])?.path).toBe('');
    expect(sectionOf('/nowhere', [{ path: '' }, { path: 'users' }])).toBeNull();
  });

  it('shows the group only from 1280 wide, so the page’s own name keeps its room beside the header’s tools', async () => {
    agent();
    renderPanel('/users', fakeApi(users));
    await screen.findByRole('heading', { level: 1, name: 'Users' });
    const trail = screen.getByRole('navigation', { name: 'Where you are' });
    const group = within(trail).getByText('Operations');
    expect(group.className.split(' ')).toEqual(expect.arrayContaining(['hidden', 'xl:block']));
    expect(group.className).not.toMatch(/(^| )sm:block/);
    // The search: its full field from 1280 wide, its icon below that (at 1024 the field left the page's name 70 px).
    const header = within(screen.getByRole('banner'));
    const both = header.getAllByRole('button', { name: 'Jump to…' });
    expect(both).toHaveLength(2);
    const field = both.find((b) => (b.textContent ?? '').includes('Jump to'))!;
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
    await screen.findByRole('heading', { level: 1, name: 'Users' });
    expect(scrollTo).not.toHaveBeenCalled();
    // The router commits a page in a transition: the next page is drawn once its code has loaded.
    await act(async () => {
      await router.navigate('/support');
    });
    await screen.findByRole('heading', { level: 1, name: 'Support' });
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
    await screen.findByRole('heading', { level: 1, name: 'Users' });
    expect(router.state.location.pathname).toBe('/users');
    expect(scrollTo).toHaveBeenCalledTimes(1);
    scrollTo.mockRestore();
  });

  it('keeps the sections in the sidebar, each with its icon, and the jump-to button with its shortcut', async () => {
    agent();
    renderPanel('/users', fakeApi(users));
    await screen.findByRole('heading', { level: 1, name: 'Users' });
    const nav = screen.getAllByRole('navigation', { name: 'Sections' })[0]!;
    for (const link of within(nav).getAllByRole('link')) expect(link.querySelector('svg'), link.textContent ?? '').not.toBeNull();
    const jump = screen.getAllByRole('button', { name: /Jump to/ })[0]!;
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

describe('the drawer on a narrow screen', () => {
  it('is a modal dialog: focus goes in, Escape closes it and focus comes back to the menu button; it holds the language and theme pickers', async () => {
    agent();
    renderPanel('/users', fakeApi(users));
    await screen.findByRole('heading', { level: 1, name: 'Users' });
    const menu = screen.getByRole('button', { name: 'Open navigation' });
    expect(menu.getAttribute('aria-expanded')).toBe('false');
    await userEvent.click(menu);
    const drawer = await screen.findByRole('dialog', { name: 'Sections' });
    expect(drawer.contains(document.activeElement)).toBe(true);
    expect(within(drawer).getByRole('navigation', { name: 'Sections' })).toBeTruthy();
    expect(within(drawer).getByRole('radiogroup', { name: 'Theme' })).toBeTruthy();
    expect(within(drawer).getByRole('combobox', { name: 'Language' })).toBeTruthy();
    // The page behind is out of reach while it is open.
    expect(screen.queryByRole('button', { name: 'Open navigation' })).toBeNull();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Sections' })).toBeNull());
    expect(document.activeElement).toBe(menu);
  });

  it('keeps the account menu to the account (no pickers inside a menu) and names its button by what it shows', async () => {
    agent();
    renderPanel('/users', fakeApi(users));
    await screen.findByRole('heading', { level: 1, name: 'Users' });
    const account = screen.getByRole('button', { name: /Your account/ });
    await userEvent.click(account);
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('radiogroup')).toBeNull();
    expect(within(menu).queryByRole('combobox')).toBeNull();
  });

  it('turns the single-key shortcuts off and on from the account menu, keeps the choice, and hides the list keys hint', async () => {
    agent();
    renderPanel('/users', fakeApi({ 'GET /v1/admin/users': () => ({ items: [summary('aaaaaaaaaaaaa', { name: 'Sara Ahmadi' })], nextCursor: null }) }));
    await screen.findByRole('heading', { level: 1, name: 'Users' });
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
    await screen.findByRole('heading', { level: 1, name: 'Users' });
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
