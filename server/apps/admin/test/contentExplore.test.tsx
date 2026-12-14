import { expandGrants, type AdminConfigItem, type AppConfig } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { tabsFormOf, tabsOf, tabsProblem } from '../src/lib/exploreTabs';
import { v } from './appFixtures';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, type Call } from './panel';

/**
 * `/content/explore`: the app's Explore tabs (`explore.tabs`), read with
 * `config.read` and written with `content.write`, saved whole with the
 * version read; a saved tab keeps its id.
 */

const TABS: AppConfig['explore.tabs'] = [
  { id: 'top', kind: 'top', goal: null, feature: null, enabled: true, label: { en: 'Top picks', fa: 'برترین‌ها' } },
  { id: 'visitors', kind: 'visitors', goal: null, feature: 'profile_views', enabled: true, label: { en: 'Visitors' } },
  { id: 'marriage', kind: 'goal', goal: 2, feature: null, enabled: false, label: { en: 'Marriage' } },
];

const stored = (value: AppConfig['explore.tabs'] = TABS, version = v('explore')): AdminConfigItem => ({
  key: 'explore.tabs',
  value,
  version,
  write: 'content.write',
  updatedAt: null,
  updatedBy: null,
});

function api(puts: Call[] = [], handlers: Record<string, (call: Call) => unknown> = {}) {
  return fakeApi({
    'GET /v1/admin/config': () => ({ items: [stored()] }),
    'PUT /v1/admin/config/explore.tabs': (call) => {
      puts.push(call);
      return { item: stored((call.body as { value: AppConfig['explore.tabs'] }).value, v('explore-2')) };
    },
    'GET /v1/admin/stats/live': () => ({}),
    ...handlers,
  });
}

const ADMIN = adminWith(expandGrants(['content.*', 'config.*', 'dashboard.read']), ['admin']);
const READER = adminWith(expandGrants(['config.read', 'dashboard.read']), ['analyst']);
const MARKETING = adminWith(expandGrants(['campaigns.*', 'content.read', 'dashboard.read']), ['marketing']);

beforeEach(() => {
  resetPanel();
});

describe('the Explore tabs form', () => {
  it('keeps a goal only on a goal tab and the visitors tab behind profile views', () => {
    const form = tabsFormOf(TABS);
    expect(form.every((tab) => tab.saved)).toBe(true);
    expect(tabsOf(form)).toEqual(TABS);
    const changed = tabsOf([
      { ...form[0]!, kind: 'goal', goal: null },
      { ...form[1]!, feature: null },
      { ...form[2]!, kind: 'new', goal: 3, label: { en: ' New ', fa: '', tr: '' } },
    ]);
    expect(changed[0]!.goal).toBe(2);
    expect(changed[1]!.feature).toBe('profile_views');
    expect(changed[2]).toMatchObject({ kind: 'new', goal: null, label: { en: 'New' } });
  });

  it('names what keeps the list from being saved', () => {
    const form = tabsFormOf(TABS);
    expect(tabsProblem(form)).toBeNull();
    expect(tabsProblem([...form, { ...form[0]!, saved: false }])).toEqual({ key: 'explore.problem.duplicate', index: 3 });
    expect(tabsProblem([{ ...form[0]!, id: 'Top' }])).toEqual({ key: 'explore.problem.id', index: 0 });
    expect(tabsProblem([{ ...form[0]!, id: 'x' }])).toEqual({ key: 'explore.problem.id', index: 0 });
    expect(tabsProblem([{ ...form[0]!, label: { en: ' ', fa: '', tr: '' } }])).toEqual({ key: 'explore.problem.label', index: 0 });
    // One tab at most lists the week's collection, and it has no goal.
    const weekly = { ...form[0]!, id: 'weekly', kind: 'collection' as const, goal: 2, saved: false };
    expect(tabsProblem([...form, weekly])).toBeNull();
    expect(tabsProblem([...form, weekly, { ...weekly, id: 'weekly_2' }])).toEqual({ key: 'explore.problem.collection', index: 4 });
    expect(tabsOf([weekly])[0]!.goal).toBeNull();
  });
});

describe('/content/explore', () => {
  it('turns a tab on, moves it up and saves the list with the version it read', async () => {
    signInAs(ADMIN);
    const puts: Call[] = [];
    const fake = api(puts);
    const user = userEvent.setup();
    renderPanel('/content/explore', fake);
    expect(await screen.findByRole('heading', { level: 1, name: 'Explore tabs' })).toBeTruthy();
    expect(fake.of('GET /v1/admin/config')[0]!.query['keys']).toBe('explore.tabs');
    const marriage = await screen.findByRole('listitem', { name: 'Marriage' });
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save' });
    expect(save.disabled).toBe(true);
    await user.click(within(marriage).getByRole('switch', { name: 'Shown in the app' }));
    await user.click(within(marriage).getByRole('button', { name: 'Move Marriage up' }));
    // A saved tab keeps its id.
    expect(within(marriage).getByRole<HTMLInputElement>('textbox', { name: 'Id' }).readOnly).toBe(true);
    await user.click(save);
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]!.body).toEqual({
      value: [TABS[0], { ...TABS[2], enabled: true }, TABS[1]],
      baseVersion: v('explore'),
    });
    expect(await screen.findByText('Saved.')).toBeTruthy();
  });

  it('adds a tab and refuses to save it without a name', async () => {
    signInAs(ADMIN);
    const puts: Call[] = [];
    const user = userEvent.setup();
    renderPanel('/content/explore', api(puts));
    await screen.findByRole('listitem', { name: 'Marriage' });
    await user.click(screen.getByRole('button', { name: 'Add tab' }));
    const added = screen.getByRole('listitem', { name: 'tab_4' });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(document.body.textContent).toContain(': give it a name in at least one language.'));
    expect(puts).toHaveLength(0);
    await user.type(within(added).getByRole('textbox', { name: 'English' }), 'Weekend');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    const value = (puts[0]!.body as { value: AppConfig['explore.tabs'] }).value;
    expect(value[3]).toEqual({ id: 'tab_4', kind: 'top', goal: null, feature: null, enabled: false, label: { en: 'Weekend' } });
  });

  it('adds a tab listing the week’s collection, without a goal', async () => {
    signInAs(ADMIN);
    const puts: Call[] = [];
    const user = userEvent.setup();
    renderPanel('/content/explore', api(puts));
    await screen.findByRole('listitem', { name: 'Marriage' });
    await user.click(screen.getByRole('button', { name: 'Add tab' }));
    const added = within(screen.getByRole('listitem', { name: 'tab_4' }));
    const kind = added.getByRole<HTMLSelectElement>('combobox', { name: 'Lists' });
    expect(within(kind).getByRole('option', { name: 'This week’s collection: people with the chosen answers' })).toBeTruthy();
    await user.selectOptions(kind, 'collection');
    expect(added.getByText('Lists the week’s collection from the Collections page. The tab is hidden while there is none, and it takes the collection’s name.')).toBeTruthy();
    expect(added.queryByRole('combobox', { name: 'Goal' })).toBeNull();
    await user.type(added.getByRole('textbox', { name: 'English' }), 'This week');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    const value = (puts[0]!.body as { value: AppConfig['explore.tabs'] }).value;
    expect(value[3]).toEqual({ id: 'tab_4', kind: 'collection', goal: null, feature: null, enabled: false, label: { en: 'This week' } });
  });

  it('says a refusal of the API in the card', async () => {
    signInAs(ADMIN);
    const user = userEvent.setup();
    renderPanel(
      '/content/explore',
      api([], {
        'PUT /v1/admin/config/explore.tabs': () => problem(403, 'forbidden', { reason: 'role' }),
      }),
    );
    const marriage = await screen.findByRole('listitem', { name: 'Marriage' });
    await user.click(within(marriage).getByRole('switch', { name: 'Shown in the app' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Your role does not allow this. Ask the owner if you need it.')).toBeTruthy();
  });

  it('shows a reader without content.write the tabs read-only', async () => {
    signInAs(READER);
    renderPanel('/content/explore', api());
    const top = await screen.findByRole('listitem', { name: 'Top picks' });
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add tab' })).toBeNull();
    expect(within(top).queryByRole('button', { name: 'Move Top picks down' })).toBeNull();
  });

  it('is not offered to a role without config.read', async () => {
    signInAs(MARKETING);
    const fake = api();
    renderPanel('/content/explore', fake);
    expect(await screen.findByText('No access')).toBeTruthy();
    expect(fake.of('GET /v1/admin/config')).toHaveLength(0);
  });
});
