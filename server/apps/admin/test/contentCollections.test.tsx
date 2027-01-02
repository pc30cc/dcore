import { expandGrants, type AdminConfigItem, type AdminField, type AppConfig } from '@app/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { collectionsFormOf, collectionsOf, collectionsProblem, eligibleFields, hasCollectionTab, thisWeek } from '../src/lib/exploreCollections';
import { v } from './appFixtures';
import { field, job } from './contentFixtures';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, type Call } from './panel';

/**
 * `/content/collections`: Explore's weekly collections (`explore.collections`),
 * read with `content.read` and written with `content.write`, saved whole
 * with the version read; each made from a choice field shown on profiles
 * and some of its options; this week's one named at the top.
 */

type Collections = AppConfig['explore.collections'];

const TRAVEL: AdminField = field(4, {
  key: 'travel',
  kind: 'multi',
  labels: { en: 'Travel', fa: 'سفر' },
  options: [
    { id: 1, labels: { en: 'Backpacking' }, active: true },
    { id: 2, labels: { en: 'Road trips' }, active: true },
    { id: 3, labels: { en: 'Cruises' }, active: false },
  ],
  maxChoices: 3,
});
const RELIGION = field(5, { key: 'religion', labels: { en: 'Religion' }, sensitive: true });
const PETS = field(6, { key: 'pets', labels: { en: 'Pets' }, public: false });
const FIELDS: AdminField[] = [field(1), TRAVEL, job(3), RELIGION, PETS];

const COLLECTIONS: Collections = [
  { id: 'travelers', enabled: true, label: { en: 'Travelers', fa: 'اهل سفر' }, field: 'travel', options: [1, 3], from: null, until: null },
  { id: 'graduates', enabled: false, label: { en: 'Graduates' }, field: 'field_1', options: [2], from: null, until: null },
];

const TABS: AppConfig['explore.tabs'] = [
  { id: 'top', kind: 'top', goal: null, feature: null, enabled: true, label: { en: 'Top picks' } },
  { id: 'weekly', kind: 'collection', goal: null, feature: null, enabled: true, label: { en: 'This week' } },
];

const configItem = (key: 'explore.collections' | 'explore.tabs', value: unknown, version: string): AdminConfigItem => ({
  key,
  value,
  version,
  write: 'content.write',
  updatedAt: null,
  updatedBy: null,
});

function api(puts: Call[] = [], { collections = COLLECTIONS, tabs = TABS, handlers = {} }: { collections?: Collections; tabs?: AppConfig['explore.tabs']; handlers?: Record<string, (call: Call) => unknown> } = {}) {
  return fakeApi({
    'GET /v1/admin/config': () => ({ items: [configItem('explore.collections', collections, v('collections')), configItem('explore.tabs', tabs, v('tabs'))] }),
    'GET /v1/admin/fields': () => ({ items: FIELDS }),
    'PUT /v1/admin/config/explore.collections': (call) => {
      puts.push(call);
      return { item: configItem('explore.collections', (call.body as { value: Collections }).value, v('collections-2')) };
    },
    ...handlers,
  });
}

const ADMIN = adminWith(expandGrants(['content.*', 'config.*', 'dashboard.read']), ['admin']);
const MARKETING = adminWith(expandGrants(['campaigns.*', 'content.read', 'dashboard.read']), ['marketing']);
const SUPPORT = adminWith(expandGrants(['users.read', 'support.*', 'dashboard.read']), ['support']);

beforeEach(() => {
  resetPanel();
  // Wednesday 9 December 2026: its ISO week ends on Monday 14 December, 00:00 in the platform's zone.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-09T10:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the collections form', () => {
  it('offers only the choice fields shown on profiles that are on and not sensitive', () => {
    expect(eligibleFields(FIELDS).map((f) => f.key)).toEqual(['field_1', 'travel']);
    expect(eligibleFields([field(7, { active: false })])).toEqual([]);
  });

  it('keeps the stored list as it is and names what keeps a list from being saved', () => {
    const form = collectionsFormOf(COLLECTIONS);
    expect(collectionsOf(form)).toEqual(COLLECTIONS);
    // A chosen option turned off since (Cruises) keeps the list from being saved.
    expect(collectionsProblem(form, FIELDS)).toEqual({ key: 'collections.problem.optionOff', index: 0 });
    const fixed = form.map((c, i) => (i === 0 ? { ...c, options: [1, 2] } : c));
    expect(collectionsProblem(fixed, FIELDS)).toBeNull();
    const at = (patch: Partial<(typeof form)[number]>) => collectionsProblem([{ ...fixed[0]!, ...patch }], FIELDS);
    expect(at({ id: 'Travel' })).toEqual({ key: 'collections.problem.id', index: 0 });
    expect(collectionsProblem([fixed[0]!, { ...fixed[1]!, id: 'travelers' }], FIELDS)).toEqual({ key: 'collections.problem.duplicate', index: 1 });
    expect(at({ label: { en: ' ', fa: '', tr: '' } })).toEqual({ key: 'collections.problem.label', index: 0 });
    expect(at({ field: 'nothing' })).toEqual({ key: 'collections.problem.field', index: 0 });
    for (const key of ['job', 'religion', 'pets']) expect(at({ field: key }), key).toEqual({ key: 'collections.problem.fieldUnfit', index: 0 });
    expect(at({ options: [] })).toEqual({ key: 'collections.problem.options', index: 0 });
    expect(at({ options: [1, 9] })).toEqual({ key: 'collections.problem.optionOff', index: 0 });
    expect(at({ from: '2026-12-20', until: '2026-12-19' })).toEqual({ key: 'collections.problem.window', index: 0 });
    expect(at({ from: '2026-12-20', until: '2026-12-20' })).toBeNull();
  });

  it('finds this week’s collection as the app does, with its last day', () => {
    const now = Date.now();
    expect(thisWeek(COLLECTIONS, now)).toEqual({ collection: COLLECTIONS[0], lastDay: '2026-12-13' });
    // A window holding today wins, and ends with its last day when that comes first.
    const windowed = { ...COLLECTIONS[1]!, enabled: true, from: '2026-12-01', until: '2026-12-10' };
    expect(thisWeek([COLLECTIONS[0]!, windowed], now)).toEqual({ collection: windowed, lastDay: '2026-12-10' });
    expect(thisWeek(COLLECTIONS.map((c) => ({ ...c, enabled: false })), now)).toBeNull();
    expect(hasCollectionTab(TABS)).toBe(true);
    expect(hasCollectionTab([TABS[0]!, { ...TABS[1]!, enabled: false }])).toBe(false);
  });
});

describe('/content/collections', () => {
  it('names this week’s collection and saves the list whole with the version read', async () => {
    signInAs(ADMIN);
    const puts: Call[] = [];
    const fake = api(puts);
    const user = userEvent.setup();
    renderPanel('/content/collections', fake);
    expect(await screen.findByRole('heading', { level: 1, name: 'Collections' })).toBeTruthy();
    expect(await screen.findByText('This week: Travelers, shown through Sunday, December 13, 2026.')).toBeTruthy();
    // Read once the page shows what it asked for: the heading alone may be drawn before the request leaves.
    expect(fake.of('GET /v1/admin/config')[0]!.query['keys']).toBe('explore.collections,explore.tabs');
    expect(screen.queryByText('No Explore tab lists the week’s collection: add one in Explore tabs to show it.')).toBeNull();

    const travelers = within(screen.getByRole('listitem', { name: 'Travelers' }));
    expect(travelers.getByText('This week')).toBeTruthy();
    // A saved collection keeps its id.
    expect(travelers.getByRole<HTMLInputElement>('textbox', { name: 'Id' }).readOnly).toBe(true);
    const select = travelers.getByRole<HTMLSelectElement>('combobox', { name: 'Profile field' });
    expect(select.value).toBe('travel');
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Education', 'Travel']);
    const answers = within(travelers.getByRole('group', { name: 'Answers (up to 10)' }));
    expect(answers.getAllByRole('checkbox').map((box) => box.parentElement?.textContent)).toEqual(['Backpacking', 'Road trips', 'Cruises (off)']);

    // The turned-off answer keeps the list from being saved, until it is dropped.
    await user.click(answers.getByRole('checkbox', { name: 'Cruises (off)' }));
    expect(answers.queryByRole('checkbox', { name: 'Cruises (off)' })).toBeNull();
    await user.click(answers.getByRole('checkbox', { name: 'Road trips' }));
    const graduates = within(screen.getByRole('listitem', { name: 'Graduates' }));
    expect(graduates.getByText('Off')).toBeTruthy();
    await user.click(graduates.getByRole('switch', { name: 'Shown in the app' }));
    await user.click(graduates.getByRole('button', { name: 'Move Graduates up' }));
    fireEvent.change(graduates.getByLabelText('First day'), { target: { value: '2026-12-20' } });
    fireEvent.change(graduates.getByLabelText('Last day'), { target: { value: '2026-12-26' } });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]!.body).toEqual({
      value: [
        { ...COLLECTIONS[1], enabled: true, from: '2026-12-20', until: '2026-12-26' },
        { ...COLLECTIONS[0], options: [1, 2] },
      ],
      baseVersion: v('collections'),
    });
    expect(await screen.findByText('Saved.')).toBeTruthy();
  });

  it('adds a collection and refuses to save it without a name or an answer', async () => {
    signInAs(ADMIN);
    const puts: Call[] = [];
    const user = userEvent.setup();
    renderPanel('/content/collections', api(puts, { collections: [] }));
    expect(await screen.findByText('No collections: the collection tab stays hidden in the app.')).toBeTruthy();
    expect(screen.getByText('No collection this week: the collection tab is hidden in the app.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Add collection' }));
    const added = within(screen.getByRole('listitem', { name: 'collection_1' }));
    expect(added.getByRole<HTMLInputElement>('textbox', { name: 'Id' }).readOnly).toBe(false);
    expect(added.getByRole<HTMLSelectElement>('combobox', { name: 'Profile field' }).value).toBe('field_1');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(document.body.textContent).toContain(': give it a name in at least one language.'));
    await user.type(added.getByRole('textbox', { name: 'English' }), 'Readers');
    await user.selectOptions(added.getByRole('combobox', { name: 'Profile field' }), 'travel');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(document.body.textContent).toContain('“Readers”: choose at least one answer.'));
    expect(puts).toHaveLength(0);
    await user.click(added.getByRole('checkbox', { name: 'Backpacking' }));
    await user.click(added.getByRole('switch', { name: 'Shown in the app' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]!.body).toEqual({
      value: [{ id: 'collection_1', enabled: true, label: { en: 'Readers' }, field: 'travel', options: [1], from: null, until: null }],
      baseVersion: v('collections'),
    });
  });

  it('says the API’s refusal of a field with the collection it is about', async () => {
    signInAs(ADMIN);
    const user = userEvent.setup();
    renderPanel(
      '/content/collections',
      api([], {
        collections: [{ ...COLLECTIONS[0]!, options: [1] }, COLLECTIONS[1]!],
        handlers: {
          'PUT /v1/admin/config/explore.collections': () => problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '/value/1/field', code: 'field_private', message: 'x' }] }),
        },
      }),
    );
    const graduates = within(await screen.findByRole('listitem', { name: 'Graduates' }));
    await user.click(graduates.getByRole('switch', { name: 'Shown in the app' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(document.body.textContent).toContain('“Graduates”: This field is private: a collection uses a field shown on profiles.'));
  });

  it('says when no Explore tab lists the week’s collection', async () => {
    signInAs(ADMIN);
    renderPanel('/content/collections', api([], { tabs: [TABS[0]!] }));
    expect(await screen.findByText('No Explore tab lists the week’s collection: add one in Explore tabs to show it.')).toBeTruthy();
  });

  it('shows a reader without content.write the list read-only', async () => {
    signInAs(MARKETING);
    const fake = api();
    renderPanel('/content/collections', fake);
    const travelers = within(await screen.findByRole('listitem', { name: 'Travelers' }));
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add collection' })).toBeNull();
    expect(travelers.queryByRole('button', { name: 'Move Travelers down' })).toBeNull();
    expect(travelers.getByRole<HTMLSelectElement>('combobox', { name: 'Profile field' }).disabled).toBe(true);
    expect(fake.of('GET /v1/admin/config')[0]!.query['keys']).toBe('explore.collections,explore.tabs');
  });

  it('is not offered to a role without content.read', async () => {
    signInAs(SUPPORT);
    const fake = api();
    renderPanel('/content/collections', fake);
    expect(await screen.findByText('No access')).toBeTruthy();
    expect(fake.of('GET /v1/admin/config')).toHaveLength(0);
    expect(fake.of('GET /v1/admin/fields')).toHaveLength(0);
  });
});
