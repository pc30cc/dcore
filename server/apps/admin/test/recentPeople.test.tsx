import { PUBLIC_UID_PATTERN } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { PERSON_ID } from '../src/lib/recentPeople';
import { signedOut } from '../src/lib/session';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, type Handler } from './panel';
import { detail, details, READ } from './userFixtures';

/**
 * The people an admin opened last, on top of the search over the panel and
 * of a gift that has nobody yet: kept in this browser alone, as public ids
 * and nothing else, one admin's, and gone when that admin signs out.
 */

const KEY = 'admin.recentPeople';
const id = (letter: string) => letter.repeat(13);
const NAMES: Readonly<Record<string, string>> = { a: 'Ava Rad', b: 'Babak Nik', c: 'Cyrus Amin', d: 'Dana Karimi', e: 'Elham Sadr', f: 'Farid Noori' };
const agent = adminWith([...READ, 'users.gift'], ['support']);
const kept = () => window.localStorage.getItem(KEY);

function api(extra: Record<string, Handler> = {}) {
  const people = Object.entries(NAMES).flatMap(([letter, name]): [string, Handler][] => [
    [`GET /v1/admin/users/${id(letter)}`, () => detail({ id: id(letter), name, city: { en: 'Shiraz' }, age: 31 })],
    [`GET /v1/admin/users/${id(letter)}/photos`, () => ({ items: [] })],
    [`GET /v1/admin/users/${id(letter)}/details`, () => details()],
  ]);
  return fakeApi({ ...Object.fromEntries(people), 'GET /v1/admin/users': () => ({ items: [], nextCursor: null }), 'POST /v1/admin/users/search': () => ({ items: [] }), ...extra });
}

/** Opens each person's page, one after another. */
async function visit(letters: string, fake = api()) {
  const { router, unmount } = renderPanel('/users', fake);
  for (const letter of letters) {
    await router.navigate(`/users/${id(letter)}`);
    await screen.findByRole('heading', { level: 1, name: new RegExp(NAMES[letter] ?? 'No such person') });
  }
  unmount();
}

/** The search over the panel, opened on another page. */
async function openPalette(fake: ReturnType<typeof api>) {
  const view = renderPanel('/', fake);
  await screen.findByRole('navigation', { name: 'Sections' });
  await userEvent.keyboard('{Control>}k{/Control}');
  const dialog = await screen.findByRole('dialog', { name: 'Search the panel' });
  return { ...view, dialog, options: () => within(dialog).getAllByRole('option').map((option) => option.textContent) };
}

beforeEach(() => {
  resetPanel();
  window.localStorage.removeItem(KEY);
  signInAs(agent);
});

describe('the people opened last', () => {
  it('are kept as ids and nothing else, the latest first, five at most', async () => {
    await visit('abcdefb');
    expect(JSON.parse(kept()!)).toEqual({ admin: agent.id, people: ['b', 'f', 'e', 'd', 'c'].map(id) });
    // No name, no city, no phone: only what an address of the panel says too.
    for (const word of [...Object.values(NAMES), 'Shiraz']) expect(JSON.stringify({ ...window.localStorage })).not.toContain(word);
  });

  it('stand on top of the search before a word is typed, and Enter opens the last one', async () => {
    await visit('ab');
    const fake = api();
    const { dialog, options, router } = await openPalette(fake);
    await waitFor(() => expect(options().slice(0, 2)).toEqual(['Babak Nikage 31 · Woman · Shiraz', 'Ava Radage 31 · Woman · Shiraz']));
    expect(within(dialog).getByText('People you opened last')).toBeTruthy();
    // Under them every page, as before.
    expect(within(dialog).getByText('Pages')).toBeTruthy();
    expect(options()[2]).toBe('People');
    // A word typed asks for something else: they step aside.
    await userEvent.type(within(dialog).getByRole('combobox'), 'aud');
    expect(options().some((text) => text?.includes('Babak'))).toBe(false);
    expect(within(dialog).queryByText('People you opened last')).toBeNull();
    await userEvent.clear(within(dialog).getByRole('combobox'));
    await waitFor(() => expect(options()[0]).toContain('Babak'));
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe(`/users/${id('b')}`));
  });

  it('make way for a number, which is not said to match nothing: nobody has looked yet, and the way to look is right there', async () => {
    await visit('a');
    const fake = api();
    const { dialog, options, router } = await openPalette(fake);
    const field = within(dialog).getByRole('combobox');
    for (const number of ['09123456789', '۰۹۱۲ ۳۴۵', 'pay_9912']) {
      await userEvent.clear(field);
      await userEvent.type(field, number);
      await waitFor(() => expect(options()).toEqual([`Look for “${number}” among the people`]));
      expect(within(dialog).queryByText(/Nothing matches/)).toBeNull();
    }
    // It is asked once Enter says so, never while it is typed, and never stands in an address.
    expect(fake.of('POST /v1/admin/users/search')).toHaveLength(0);
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(fake.of('POST /v1/admin/users/search')).toHaveLength(1));
    expect(router.state.location.pathname + router.state.location.search).toBe('/users');
    // A word nobody is called by was looked for: that it matches nothing is true.
    await userEvent.keyboard('{Control>}k{/Control}');
    await userEvent.type(await screen.findByRole('combobox', { name: 'Search the panel' }), 'zzz');
    expect(await screen.findByText('Nothing matches “zzz”.')).toBeTruthy();
  });

  it('are forgotten once there is no such account, and left out while they cannot be read', async () => {
    const gone = { [`GET /v1/admin/users/${id('a')}`]: () => problem(404, 'not_found'), [`GET /v1/admin/users/${id('b')}`]: () => problem(500, 'internal') };
    await visit('abc');
    // Another day: nothing of them is in the page's memory any more.
    resetPanel();
    signInAs(agent);
    const { options, router } = await openPalette(api(gone));
    await waitFor(() => expect(options()[0]).toContain('Cyrus Amin'));
    expect(options().some((text) => /Ava|Babak/.test(text ?? ''))).toBe(false);
    // The page of the one who is gone takes them out for good; one that only failed stays.
    await userEvent.keyboard('{Escape}');
    await router.navigate(`/users/${id('a')}`);
    await screen.findByRole('heading', { name: 'No such person' });
    await waitFor(() => expect((JSON.parse(kept()!) as { people: string[] }).people).toEqual(['c', 'b'].map(id)));
  });

  it('are one admin’s alone, and nobody’s after they sign out', async () => {
    await visit('ab');
    // Another admin at the same browser sees none of them.
    resetPanel();
    signInAs({ ...agent, id: '77', email: 'other@example.com' });
    const fake = api();
    const { options, unmount } = await openPalette(fake);
    expect(options()[0]).toBe('People');
    expect(fake.calls.some((call) => call.path.startsWith('/v1/admin/users/'))).toBe(false);
    unmount();
    // A session that ends by itself leaves them for the same admin's next one; a sign-out does not.
    resetPanel();
    signInAs(agent);
    signedOut('expired');
    expect(kept()).toContain(id('a'));
    signInAs(agent);
    signedOut('signedOut', true);
    expect(kept()).toBe('');
  });

  it('are not read for a role that reads no people, nor from what somebody else wrote there', async () => {
    window.localStorage.setItem(KEY, JSON.stringify({ admin: agent.id, people: [id('a'), '../../admins', 7, 'SARA'] }));
    signInAs(adminWith(['billing.read'], ['analyst']));
    const none = api();
    const first = await openPalette(none);
    expect(none.calls.some((call) => call.path.startsWith('/v1/admin/users'))).toBe(false);
    first.unmount();
    resetPanel();
    signInAs(agent);
    const fake = api();
    const { options } = await openPalette(fake);
    await waitFor(() => expect(options()[0]).toContain('Ava Rad'));
    expect([...new Set(fake.calls.filter((call) => call.path.startsWith('/v1/admin/users/')).map((call) => call.path))]).toEqual([`/v1/admin/users/${id('a')}`]);
    // What counts as an id there is what counts as one everywhere.
    expect(PERSON_ID).toEqual(PUBLIC_UID_PATTERN);
  });

  it('are offered by a gift that has nobody yet', async () => {
    await visit('ab');
    signInAs(adminWith([...READ, 'users.gift', 'billing.read'], ['admin']));
    renderPanel('/revenue/grants', api({ 'GET /v1/admin/grants': () => ({ items: [], nextCursor: null }), 'GET /v1/admin/plans': () => ({ items: [], catalog: { flags: [], quotas: [] } }) }));
    await userEvent.click(await screen.findByRole('button', { name: 'Give a gift' }));
    const finder = await screen.findByRole('dialog', { name: 'A gift for whom?' });
    await userEvent.click(await within(finder).findByRole('button', { name: /Ava Rad/ }));
    expect(await screen.findByRole('dialog', { name: 'A gift for Ava Rad' })).toBeTruthy();
  });
});
