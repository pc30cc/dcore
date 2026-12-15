import type { AdminField, AdminPrompt, AdminStarterResult } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { field, height, prompt } from './contentFixtures';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs } from './panel';

const writer = adminWith(['content.read', 'content.write'], ['admin']);
const reader = adminWith(['content.read'], ['marketing']);

const list = <T,>(items: T[]) => ({ items });
const rows = async () => (await screen.findAllByRole('row')).slice(1);

const pets = (id: number) => field(id, { key: 'pets', labels: { fa: 'حیوان خانگی', en: 'Pets', tr: 'Evcil hayvan' }, filterable: false, premiumFilter: false });
const voice = (id: number) => prompt(id, { kind: 'voice', texts: { fa: 'صدای من وقتی…', en: 'My voice when…', tr: 'Sesim…' } });

function result(overrides: Partial<AdminStarterResult> = {}): AdminStarterResult {
  return { fields: [], prompts: [], skipped: { fields: [], prompts: 0 }, sideEffects: 'done', ...overrides };
}

function starterApi(answer: () => unknown, fields: AdminField[] = [], prompts: AdminPrompt[] = []) {
  return fakeApi({
    'GET /v1/admin/fields': () => list(fields),
    'GET /v1/admin/prompts': () => list(prompts),
    'POST /v1/admin/fields/starter': answer,
  });
}

beforeEach(() => {
  resetPanel();
  signInAs(writer);
});

describe('the starter list on the profile fields page', () => {
  it('is offered to a writer in the empty list', async () => {
    renderPanel('/content/fields', starterApi(() => result()));
    expect(await screen.findByText('No fields yet.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add starter list' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'New field' })).toBeTruthy();
  });

  it('is offered to a writer in the page’s menu once the list has fields', async () => {
    const user = userEvent.setup();
    renderPanel('/content/fields', starterApi(() => result(), [field(1)]));
    await rows();
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Add starter list' }));
    expect(await screen.findByRole('alertdialog', { name: 'Add the starter list?' })).toBeTruthy();
  });

  it('is not offered to a role without the write permission', async () => {
    signInAs(reader);
    renderPanel('/content/fields', starterApi(() => result()));
    expect(await screen.findByText('No fields yet.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add starter list' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
  });

  it('is not offered to a role without the write permission once the list has fields', async () => {
    signInAs(reader);
    renderPanel('/content/fields', starterApi(() => result(), [field(1)]));
    await rows();
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add starter list' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Add starter list' })).toBeNull();
  });

  it('asks first, sends nothing when cancelled, then lists what was added and what was left out', async () => {
    const api = starterApi(() =>
      result({
        fields: [field(5, { key: 'education' }), height(6), pets(7)],
        prompts: [prompt(11), voice(12)],
        skipped: { fields: ['religion'], prompts: 0 },
      }),
    );
    const user = userEvent.setup();
    renderPanel('/content/fields', api);
    await user.click(await screen.findByRole('button', { name: 'Add starter list' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Add the starter list?' });
    expect(within(confirm).getByText(/Fields already here stay as they are/)).toBeTruthy();
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(api.of('POST /v1/admin/fields/starter')).toHaveLength(0);
    // Focus is back on the button that opened it.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add starter list' }));

    await user.click(screen.getByRole('button', { name: 'Add starter list' }));
    await user.click(within(await screen.findByRole('alertdialog', { name: 'Add the starter list?' })).getByRole('button', { name: 'Add' }));
    const done = await screen.findByRole('dialog', { name: 'Starter list added' });
    expect(api.of('POST /v1/admin/fields/starter')).toHaveLength(1);
    const added = within(done).getByRole('region', { name: '3 fields added' });
    expect(within(added).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Educationeducation', 'Heightheight', 'Petspets']);
    const asked = within(done).getByRole('region', { name: '2 prompts added' });
    expect(within(asked).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['My ideal day off is…', 'My voice when…Voice']);
    const left = within(done).getByRole('region', { name: '1 field left out' });
    expect(within(left).getByText('religion').getAttribute('dir')).toBe('ltr');
    expect(within(left).getByText('A field with the same key or the height filter is here already, no filter place is free, or there is no room.')).toBeTruthy();

    // Closed, the new fields are in the list as the press answered them.
    await user.click(within(done).getAllByRole('button', { name: 'Close' }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // The empty list's button is gone with the list filled: focus goes to the head's menu button.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More actions' })));
    const [education, tall, animals] = await rows();
    expect(within(education!).getByText('Education')).toBeTruthy();
    expect(within(tall!).getByText('Height')).toBeTruthy();
    expect(within(animals!).getByText('Pets')).toBeTruthy();
  });

  it('says so when nothing was missing', async () => {
    const api = starterApi(() => result({ skipped: { fields: ['education', 'height'], prompts: 18 } }), [field(1, { key: 'education' }), height(2)]);
    const user = userEvent.setup();
    renderPanel('/content/fields', api);
    await rows();
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Add starter list' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Add' }));
    const none = await screen.findByRole('dialog', { name: 'Nothing to add' });
    expect(within(none).getByText('The starter fields are here already (or there is no room for more), and prompts are added only to an empty list.')).toBeTruthy();
    expect(within(none).queryByRole('region')).toBeNull();
    await user.click(within(none).getAllByRole('button', { name: 'Close' }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More actions' })));
  });

  it('shows the problem and no result when the press fails', async () => {
    const api = starterApi(() => problem(503, 'service_unavailable'));
    const user = userEvent.setup();
    renderPanel('/content/fields', api);
    await user.click(await screen.findByRole('button', { name: 'Add starter list' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('The service is busy. Try again in a moment.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('writes the button and the result in Persian', async () => {
    const api = starterApi(() => result({ fields: [field(5)], prompts: [prompt(11)] }));
    const user = userEvent.setup();
    renderPanel('/content/fields', api, { locale: 'fa' });
    await user.click(await screen.findByRole('button', { name: 'افزودن فهرست آماده' }));
    await user.click(within(await screen.findByRole('alertdialog', { name: 'فهرست آماده افزوده شود؟' })).getByRole('button', { name: 'افزودن' }));
    const done = await screen.findByRole('dialog', { name: 'فهرست آماده افزوده شد' });
    expect(within(done).getByText('تحصیلات')).toBeTruthy();
  });
});
