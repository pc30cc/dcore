import type { AdminField } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { field, height, job } from './contentFixtures';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, wholeText } from './panel';

const writer = adminWith(['content.read', 'content.write'], ['admin']);
const reader = adminWith(['content.read'], ['marketing']);

const list = (items: AdminField[]) => ({ items });

function fieldsApi(extra: Record<string, Parameters<typeof fakeApi>[0][string]> = {}, items: AdminField[] = [field(1), height(2), job(3), field(4, { key: 'pets', labels: { en: 'Pets' }, active: false, filterable: false, premiumFilter: false })]) {
  return fakeApi({ 'GET /v1/admin/fields': () => list(items), ...extra });
}

const rows = async () => (await screen.findAllByRole('row')).slice(1);

beforeEach(() => {
  resetPanel();
  signInAs(writer);
});

describe('the profile fields page', () => {
  it('lists the catalogue in its order: name, key, what it is, its type, options or range, on or off', async () => {
    renderPanel('/content/fields', fieldsApi());
    expect(await screen.findByRole('heading', { level: 1, name: 'Profile fields' })).toBeTruthy();
    const [education, tall, work, pets] = await rows();
    expect(within(education!).getByText('Education')).toBeTruthy();
    expect(within(education!).getByText('field_1').getAttribute('dir')).toBe('ltr');
    expect(within(education!).getByText('Paid filter')).toBeTruthy();
    expect(within(education!).getByText('One choice')).toBeTruthy();
    // Options the app offers (one is turned off).
    expect(within(education!).getByText('2 options')).toBeTruthy();
    expect(within(tall!).getByText('Height filter')).toBeTruthy();
    expect(within(tall!).getByText('140–220 cm')).toBeTruthy();
    expect(within(work!).getByText('Private')).toBeTruthy();
    expect(within(work!).getByText('Short text')).toBeTruthy();
    expect(within(pets!).getByRole('switch', { name: 'On: Pets' }).getAttribute('aria-checked')).toBe('false');
    expect(pets!.className).toContain('text-muted-foreground');
    expect(screen.getByRole('columnheader', { name: 'Status' })).toBeTruthy();
    // On a phone, the type and the options columns are hidden.
    expect(screen.getByRole('columnheader', { name: 'Type' }).className).toContain('hidden sm:table-cell');
    expect(screen.getByRole('columnheader', { name: 'Options' }).className).toContain('hidden lg:table-cell');
  });

  it('shows a reader the states in words, a View menu, and no way to change anything', async () => {
    signInAs(reader);
    const user = userEvent.setup();
    renderPanel('/content/fields', fieldsApi());
    const [education] = await rows();
    expect(within(education!).queryByRole('switch')).toBeNull();
    expect(within(education!).getByText('On')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New field' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Change order' })).toBeNull();
    await user.click(within(education!).getByRole('button', { name: 'Actions for Education' }));
    await user.click(await screen.findByRole('menuitem', { name: 'View' }));
    const dialog = await screen.findByRole('dialog', { name: 'Field' });
    expect(within(dialog).getByDisplayValue('Education').hasAttribute('readonly')).toBe(true);
    expect(within(dialog).queryByRole('button', { name: 'Save changes' })).toBeNull();
  });

  it('says how to start when the catalogue is empty, and retries a failed read', async () => {
    let fail = true;
    const api = fakeApi({ 'GET /v1/admin/fields': () => (fail ? problem(404, 'not_found') : list([])) });
    const user = userEvent.setup();
    renderPanel('/content/fields', api);
    expect(await screen.findByText('It could not be loaded')).toBeTruthy();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No fields yet.')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'New field' })).toHaveLength(1);
  });

  it('adds a field: the type decides the parts and the switches that can be on; the body names every property', async () => {
    const api = fieldsApi({ 'POST /v1/admin/fields': (call) => [201, { field: field(9, call.body as Partial<AdminField>), sideEffects: 'done' }] });
    const user = userEvent.setup();
    renderPanel('/content/fields', api);
    await rows();
    await user.click(screen.getAllByRole('button', { name: 'New field' })[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'New field' });
    // A short text is private, so it is no filter either.
    await user.click(within(dialog).getByRole('radio', { name: 'Short text' }));
    expect(within(dialog).getByRole('switch', { name: 'Shown on profile' }).getAttribute('aria-checked')).toBe('false');
    expect(within(dialog).getByRole('switch', { name: 'Shown on profile' }).hasAttribute('disabled')).toBe(true);
    expect(within(dialog).getByText('Text answers stay private.')).toBeTruthy();
    expect(within(dialog).queryByText('Options')).toBeNull();
    // A number has a range and may be the height filter.
    await user.click(within(dialog).getByRole('radio', { name: 'Number' }));
    expect(within(dialog).getByRole('switch', { name: 'Filter in Discover' }).hasAttribute('disabled')).toBe(true);
    await user.click(within(dialog).getByRole('switch', { name: 'Height filter in Discover' }));
    expect(within(dialog).getByRole('switch', { name: 'Filter in Discover' }).hasAttribute('disabled')).toBe(false);
    // Nothing is sent while the form has a problem: the key and the range are marked at their inputs.
    await user.click(within(dialog).getByRole('button', { name: 'Add field' }));
    expect(within(dialog).getByText('Use a–z, 0–9 and _, starting with a letter, 2–40 characters.')).toBeTruthy();
    expect(within(dialog).getByText('Use whole numbers.')).toBeTruthy();
    expect(within(dialog).getByText('Write a Persian or an English text.')).toBeTruthy();
    expect(api.of('POST /v1/admin/fields')).toHaveLength(0);
    await user.type(within(dialog).getByLabelText('Key'), 'height');
    await user.type(within(dialog).getByLabelText('فارسی'), 'قد');
    await user.type(within(dialog).getByLabelText('English'), 'Height');
    await user.type(within(dialog).getByLabelText('Lowest'), '۱۴۰');
    await user.type(within(dialog).getByLabelText('Highest'), '220');
    await user.selectOptions(within(dialog).getByLabelText('Unit'), 'cm');
    await user.click(within(dialog).getByRole('switch', { name: 'Filter in Discover' }));
    await user.click(within(dialog).getByRole('switch', { name: 'Needs a paid plan' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add field' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.of('POST /v1/admin/fields')[0]?.body).toEqual({
      key: 'height',
      kind: 'number',
      labels: { fa: 'قد', en: 'Height' },
      required: false,
      public: true,
      filterable: true,
      premiumFilter: false,
      sensitive: false,
      active: true,
      min: 140,
      max: 220,
      unit: 'cm',
      heightFilter: true,
    });
    expect(await screen.findByText('Saved.')).toBeTruthy();
  });

  it('warns at creation which fields are sensitive, and keeps a sensitive field out of sign-up', async () => {
    const user = userEvent.setup();
    renderPanel('/content/fields', fieldsApi());
    await rows();
    await user.click(screen.getAllByRole('button', { name: 'New field' })[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'New field' });
    expect(within(dialog).getByText('Religion, orientation, health or ethnicity: make the field sensitive.')).toBeTruthy();
    await user.click(within(dialog).getByRole('switch', { name: 'Required at sign-up' }));
    await user.click(within(dialog).getByRole('switch', { name: 'Sensitive' }));
    expect(within(dialog).getByRole('switch', { name: 'Required at sign-up' }).getAttribute('aria-checked')).toBe('false');
    expect(within(dialog).getByRole('switch', { name: 'Required at sign-up' }).hasAttribute('disabled')).toBe(true);
  });

  it('shows the server’s refusals at their inputs: a key taken, no filter places left', async () => {
    let answer: [number, unknown] = problem(409, 'conflict', { reason: 'key_taken' });
    const api = fieldsApi({ 'POST /v1/admin/fields': () => answer });
    const user = userEvent.setup();
    renderPanel('/content/fields', api);
    await rows();
    await user.click(screen.getAllByRole('button', { name: 'New field' })[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'New field' });
    await user.type(within(dialog).getByLabelText('Key'), 'education');
    await user.type(within(dialog).getByLabelText('English'), 'Education');
    await user.type(within(dialog).getByRole('textbox', { name: 'Option 1, English' }), 'Diploma');
    await user.click(within(dialog).getByRole('button', { name: 'Add field' }));
    expect(await within(dialog).findByText('A field with this key exists.')).toBeTruthy();
    answer = problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '/filterable', code: 'slots_full', message: 'x' }] });
    await user.click(within(dialog).getByRole('button', { name: 'Add field' }));
    expect(await within(dialog).findByText('No filter places are left.')).toBeTruthy();
  });

  it('edits a field: the body holds what moved and the revision; saved options are turned off, never removed', async () => {
    const api = fieldsApi({ 'PATCH /v1/admin/fields/1': () => ({ field: field(1, { rev: 4, labels: { fa: 'تحصیلات', en: 'Studies', tr: 'Eğitim' } }), sideEffects: 'done' }) });
    const user = userEvent.setup();
    renderPanel('/content/fields', api);
    const [education] = await rows();
    await user.click(within(education!).getByRole('button', { name: 'Actions for Education' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit field' });
    expect(within(dialog).queryByLabelText('Key')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Remove option 1' })).toBeNull();
    const english = within(dialog).getByDisplayValue('Education');
    await user.clear(english);
    await user.type(english, 'Studies');
    await user.click(within(dialog).getByRole('switch', { name: 'Offered: option 2' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add option' }));
    await user.type(within(dialog).getByRole('textbox', { name: 'Option 4, فارسی' }), 'کاردانی');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.of('PATCH /v1/admin/fields/1')[0]?.body).toEqual({
      baseRev: 3,
      labels: { fa: 'تحصیلات', en: 'Studies', tr: 'Eğitim' },
      options: [
        { id: 1, labels: { fa: 'دیپلم', en: 'High school', tr: 'Lise' }, active: true },
        { id: 2, labels: { fa: 'کارشناسی', en: 'Bachelor’s degree', tr: 'Lisans' }, active: false },
        { id: 3, labels: { fa: 'دکترا', en: 'Doctorate' }, active: false },
        { labels: { fa: 'کاردانی' }, active: true },
      ],
    });
    expect(await screen.findByText('Studies')).toBeTruthy();
  });

  it('reloads the field when another admin saved it first', async () => {
    let fresh = false;
    const api = fakeApi({
      'GET /v1/admin/fields': () => list([fresh ? field(1, { rev: 5, labels: { en: 'Schooling' } }) : field(1)]),
      'PATCH /v1/admin/fields/1': () => {
        fresh = true;
        return problem(409, 'conflict', { reason: 'stale' });
      },
    });
    const user = userEvent.setup();
    renderPanel('/content/fields', api);
    const [education] = await rows();
    await user.click(within(education!).getByRole('button', { name: 'Actions for Education' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit field' });
    await user.click(within(dialog).getByRole('switch', { name: 'Required at sign-up' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(wholeText('Someone changed this field. It was reloaded.'))).toBeTruthy();
    expect(await within(dialog).findByDisplayValue('Schooling')).toBeTruthy();
    expect(within(dialog).getByRole('switch', { name: 'Required at sign-up' }).getAttribute('aria-checked')).toBe('false');
  });

  it('turns a field off after a confirm that names the decks re-checked ("about" for an estimate)', async () => {
    const api = fieldsApi({
      'GET /v1/admin/fields/1/impact': () => ({ listed: { count: 48210, estimate: true, capped: false }, answers: { count: 9000, estimate: false, capped: false }, withoutConsent: { count: 0, estimate: false, capped: false } }),
      'PATCH /v1/admin/fields/1': () => ({ field: field(1, { active: false, rev: 4 }), sideEffects: 'done' }),
    });
    const user = userEvent.setup();
    renderPanel('/content/fields', api);
    const [education] = await rows();
    await user.click(within(education!).getByRole('switch', { name: 'On: Education' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Turn this field off?' });
    expect(within(confirm).getByText('It leaves profiles and filters; answers are kept.')).toBeTruthy();
    expect(await within(confirm).findByText('Cards of about 48,210 people in Discover are checked again.')).toBeTruthy();
    expect(api.of('PATCH /v1/admin/fields/1')).toHaveLength(0);
    await user.click(within(confirm).getByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(api.of('PATCH /v1/admin/fields/1')[0]?.body).toEqual({ baseRev: 3, active: false }));
    await waitFor(() => expect(screen.getByRole('switch', { name: 'On: Education' }).getAttribute('aria-checked')).toBe('false'));
  });

  it('asks before an edit that cannot be taken back: private for good, sensitive with the answers it deletes', async () => {
    const api = fieldsApi({
      'GET /v1/admin/fields/1/impact': () => ({ listed: { count: 1200, estimate: false, capped: false }, answers: { count: 300, estimate: false, capped: false }, withoutConsent: { count: 87, estimate: false, capped: false } }),
      'PATCH /v1/admin/fields/1': () => ({ field: field(1, { public: false, filterable: false, premiumFilter: false, sensitive: true, rev: 4 }), sideEffects: 'done' }),
    });
    const user = userEvent.setup();
    renderPanel('/content/fields', api);
    const [education] = await rows();
    await user.click(within(education!).getByRole('button', { name: 'Actions for Education' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit field' });
    await user.click(within(dialog).getByRole('switch', { name: 'Shown on profile' }));
    // A private field has no filter.
    expect(within(dialog).getByRole('switch', { name: 'Filter in Discover' }).getAttribute('aria-checked')).toBe('false');
    await user.click(within(dialog).getByRole('switch', { name: 'Sensitive' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    // Both changes at once: the question names both.
    const confirm = await screen.findByRole('alertdialog', { name: 'Make this field private and sensitive?' });
    expect(within(confirm).getByText('It leaves every profile at once and can never be public again.')).toBeTruthy();
    expect(await within(confirm).findByText('The answers of 87 people who have not agreed to sensitive fields are deleted; this cannot be undone.')).toBeTruthy();
    expect(within(confirm).getByText('Cards of 1,200 people in Discover are checked again.')).toBeTruthy();
    await user.click(within(confirm).getByRole('button', { name: 'Make private and sensitive' }));
    await waitFor(() =>
      expect(api.of('PATCH /v1/admin/fields/1')[0]?.body).toEqual({ baseRev: 3, public: false, filterable: false, premiumFilter: false, sensitive: true }),
    );
  });

  it('opens an edit with the cursor after the Persian name, nothing selected, and Save off until something differs', async () => {
    const user = userEvent.setup();
    renderPanel('/content/fields', fieldsApi());
    const [education] = await rows();
    await user.click(within(education!).getByRole('button', { name: 'Actions for Education' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit field' });
    const persian = within(dialog).getByDisplayValue<HTMLInputElement>('تحصیلات');
    await waitFor(() => expect(document.activeElement).toBe(persian));
    expect([persian.selectionStart, persian.selectionEnd]).toEqual([7, 7]);
    const save = within(dialog).getByRole('button', { name: 'Save changes' });
    expect(save.hasAttribute('disabled')).toBe(true);
    // The first key goes after the name, not in its place.
    await user.keyboard('ی');
    expect(persian.value).toBe('تحصیلاتی');
    expect(save.hasAttribute('disabled')).toBe(false);
    // Back to the field as loaded: nothing to save.
    await user.keyboard('{Backspace}');
    expect(save.hasAttribute('disabled')).toBe(true);
    const required = within(dialog).getByRole('switch', { name: 'Required at sign-up' });
    await user.click(required);
    expect(save.hasAttribute('disabled')).toBe(false);
    await user.click(required);
    expect(save.hasAttribute('disabled')).toBe(true);
    await user.click(within(dialog).getByRole('switch', { name: 'Offered: option 2' }));
    expect(save.hasAttribute('disabled')).toBe(false);
  });

  it('opens a new field on its key with Add field on, as before (the form is checked when added)', async () => {
    const user = userEvent.setup();
    renderPanel('/content/fields', fieldsApi());
    await rows();
    await user.click(screen.getAllByRole('button', { name: 'New field' })[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'New field' });
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByLabelText('Key')));
    expect(within(dialog).getByRole('button', { name: 'Add field' }).hasAttribute('disabled')).toBe(false);
  });

  it('keeps a saved private field private and a sensitive one sensitive', async () => {
    const user = userEvent.setup();
    renderPanel('/content/fields', fieldsApi({}, [field(1, { public: false, filterable: false, premiumFilter: false, sensitive: true })]));
    const [row] = await rows();
    await user.click(within(row!).getByRole('button', { name: 'Actions for Education' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit field' });
    expect(within(dialog).getByRole('switch', { name: 'Shown on profile' }).hasAttribute('disabled')).toBe(true);
    expect(within(dialog).getByText('A private field stays private.')).toBeTruthy();
    expect(within(dialog).getByRole('switch', { name: 'Sensitive' }).hasAttribute('disabled')).toBe(true);
  });

  it('puts the fields in a new order with one request naming every id', async () => {
    const api = fieldsApi({ 'PUT /v1/admin/fields/order': (call) => ({ items: [height(2), field(1), job(3)], sideEffects: 'done', ids: (call.body as { ids: number[] }).ids }) }, [field(1), height(2), job(3)]);
    const user = userEvent.setup();
    renderPanel('/content/fields', api);
    await rows();
    await user.click(screen.getByRole('button', { name: 'Change order' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change order' });
    expect(within(dialog).getByRole('button', { name: 'Save order' }).hasAttribute('disabled')).toBe(true);
    await user.click(within(dialog).getByRole('button', { name: 'Move Education down' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save order' }));
    await waitFor(() => expect(api.of('PUT /v1/admin/fields/order')[0]?.body).toEqual({ ids: [2, 1, 3] }));
    expect(await screen.findByText('Order saved.')).toBeTruthy();
    const [first] = await rows();
    expect(within(first!).getByText('Height')).toBeTruthy();
  });

  it('rebuilds the filters from the page’s menu', async () => {
    const api = fieldsApi({ 'POST /v1/admin/fields/resync': () => [202, { sideEffects: 'done' }] });
    const user = userEvent.setup();
    renderPanel('/content/fields', api);
    await rows();
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Rebuild filters' }));
    expect(await screen.findByText('Filters are being rebuilt.')).toBeTruthy();
    expect(api.of('POST /v1/admin/fields/resync')).toHaveLength(1);
  });

  it('turns a field off from its dialog through the same confirm, with the cost, and sends the exact body', async () => {
    const api = fieldsApi({
      'GET /v1/admin/fields/1/impact': () => ({ listed: { count: 48210, estimate: true, capped: false }, answers: { count: 0, estimate: false, capped: false }, withoutConsent: { count: 0, estimate: false, capped: false } }),
      'PATCH /v1/admin/fields/1': () => ({ field: field(1, { active: false, rev: 4 }), sideEffects: 'done' }),
    });
    const user = userEvent.setup();
    renderPanel('/content/fields', api);
    const [education] = await rows();
    await user.click(within(education!).getByRole('button', { name: 'Actions for Education' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit field' });
    await user.click(within(dialog).getByRole('switch', { name: 'On' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Turn this field off?' });
    expect(within(confirm).getByText('It leaves profiles and filters; answers are kept.')).toBeTruthy();
    expect(await within(confirm).findByText('Cards of about 48,210 people in Discover are checked again.')).toBeTruthy();
    expect(api.of('PATCH /v1/admin/fields/1')).toHaveLength(0);
    await user.click(within(confirm).getByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(api.of('PATCH /v1/admin/fields/1')[0]?.body).toEqual({ baseRev: 3, active: false }));
  });

  it('says it is counting while the cost loads, and goes on without a count when it cannot be read', async () => {
    let release: (() => void) | null = null;
    const api = fieldsApi({
      'GET /v1/admin/fields/1/impact': () =>
        new Promise((resolve) => {
          release = () => resolve(problem(503, 'unavailable'));
        }),
    });
    const user = userEvent.setup();
    renderPanel('/content/fields', api);
    const [education] = await rows();
    await user.click(within(education!).getByRole('button', { name: 'Actions for Education' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit field' });
    await user.click(within(dialog).getByRole('switch', { name: 'Sensitive' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Make this field sensitive?' });
    expect(await within(confirm).findByText('Counting…')).toBeTruthy();
    expect(within(confirm).getByRole('button', { name: 'Make sensitive' }).hasAttribute('disabled')).toBe(true);
    await waitFor(() => expect(release).not.toBeNull());
    release!();
    // Not retried (a retry would wait a second or more): the line without a number comes at once, and the button can be pressed.
    expect(await within(confirm).findByText('The answers of people who have not agreed to sensitive fields are deleted; this cannot be undone.')).toBeTruthy();
    expect(within(confirm).queryByText('Counting…')).toBeNull();
    expect(within(confirm).getByRole('button', { name: 'Make sensitive' }).hasAttribute('disabled')).toBe(false);
  });

  it('names a count stopped at its cap as "more than"', async () => {
    const api = fieldsApi({
      'GET /v1/admin/fields/1/impact': () => ({ listed: { count: 1200, estimate: false, capped: false }, answers: { count: 100000, estimate: false, capped: true }, withoutConsent: { count: 100000, estimate: false, capped: true } }),
    });
    const user = userEvent.setup();
    renderPanel('/content/fields', api);
    const [education] = await rows();
    await user.click(within(education!).getByRole('button', { name: 'Actions for Education' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit field' });
    await user.click(within(dialog).getByRole('switch', { name: 'Sensitive' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Make this field sensitive?' });
    expect(await within(confirm).findByText('The answers of more than 100,000 people who have not agreed to sensitive fields are deleted; this cannot be undone.')).toBeTruthy();
  });

  it('makes an existing field a paid filter when its filter is turned on, as the server does', async () => {
    const api = fieldsApi(
      { 'PATCH /v1/admin/fields/4': (call) => ({ field: field(4, { key: 'pets', labels: { en: 'Pets' }, ...(call.body as Partial<AdminField>), rev: 4 }), sideEffects: 'done' }) },
      [field(4, { key: 'pets', labels: { en: 'Pets' }, filterable: false, premiumFilter: false })],
    );
    const user = userEvent.setup();
    renderPanel('/content/fields', api);
    const [pets] = await rows();
    await user.click(within(pets!).getByRole('button', { name: 'Actions for Pets' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit field' });
    await user.click(within(dialog).getByRole('switch', { name: 'Filter in Discover' }));
    expect(within(dialog).getByRole('switch', { name: 'Needs a paid plan' }).getAttribute('aria-checked')).toBe('true');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(api.of('PATCH /v1/admin/fields/4')[0]?.body).toEqual({ baseRev: 3, filterable: true, premiumFilter: true }));
  });

  it('says why a rule cannot move, and puts each switch beside its own words', async () => {
    const user = userEvent.setup();
    renderPanel('/content/fields', fieldsApi({}, [field(1, { sensitive: true, public: false, filterable: false, premiumFilter: false })]));
    const [row] = await rows();
    await user.click(within(row!).getByRole('button', { name: 'Actions for Education' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit field' });
    const hintOf = (name: string) => {
      const control = within(dialog).getByRole('switch', { name });
      return (control.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
    };
    expect(hintOf('Required at sign-up')).toContain('A field asked at sign-up is not sensitive and not a country.');
    expect(hintOf('Filter in Discover')).toContain('A filter is shown on profiles.');
    expect(hintOf('Sensitive')).toContain('A sensitive field stays sensitive.');
    // The switch comes first in its row, the label right after it.
    const required = within(dialog).getByRole('switch', { name: 'Required at sign-up' });
    expect(required.parentElement!.firstElementChild).toBe(required);
    // A short text or a number that is not the height filter cannot filter at all.
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getAllByRole('button', { name: 'New field' })[0]!);
    const fresh = await screen.findByRole('dialog', { name: 'New field' });
    await user.click(within(fresh).getByRole('radio', { name: 'Number' }));
    const filter = within(fresh).getByRole('switch', { name: 'Filter in Discover' });
    expect(document.getElementById((filter.getAttribute('aria-describedby') ?? '').split(' ')[0]!)?.textContent).toBe('Filters are choice fields and the height field.');
    await user.click(within(fresh).getByRole('radio', { name: 'Country' }));
    const asked = within(fresh).getByRole('switch', { name: 'Required at sign-up' });
    expect(document.getElementById(asked.getAttribute('aria-describedby') ?? '')?.textContent).toBe('A field asked at sign-up is not sensitive and not a country.');
  });

  it('moves the focus to the first problem, announces it, and keeps the height filter out of sensitive fields', async () => {
    const user = userEvent.setup();
    const api = fieldsApi();
    renderPanel('/content/fields', api);
    await rows();
    await user.click(screen.getAllByRole('button', { name: 'New field' })[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'New field' });
    await user.click(within(dialog).getByRole('radio', { name: 'Number' }));
    await user.click(within(dialog).getByRole('switch', { name: 'Height filter in Discover' }));
    await user.click(within(dialog).getByRole('switch', { name: 'Sensitive' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add field' }));
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByLabelText('Key')));
    expect(within(dialog).getAllByRole('alert').map((node) => node.textContent)).toEqual(
      expect.arrayContaining(['Write a Persian or an English text.', 'Use whole numbers.', 'The height filter cannot be a sensitive field.']),
    );
    expect(api.of('POST /v1/admin/fields')).toHaveLength(0);
  });

  it('writes each language of a name on its own row, the language beside its input', async () => {
    const user = userEvent.setup();
    renderPanel('/content/fields', fieldsApi());
    await rows();
    await user.click(screen.getAllByRole('button', { name: 'New field' })[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'New field' });
    for (const language of ['فارسی', 'English', 'Türkçe']) {
      const input = within(dialog).getByLabelText(language);
      expect(input.parentElement!.className).toContain('grid-cols-[4.5rem_minmax(0,1fr)]');
    }
    // An option's inputs are named after the option, the language shown beside each.
    const option = within(dialog).getByRole('textbox', { name: 'Option 1, English' });
    expect(option.parentElement!.textContent).toContain('English');
  });

  it('keeps an off entry’s arrows in their normal colour, and keeps the focus in the list at its ends', async () => {
    const user = userEvent.setup();
    renderPanel('/content/fields', fieldsApi());
    await rows();
    await user.click(screen.getByRole('button', { name: 'Change order' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change order' });
    const up = within(dialog).getByRole('button', { name: 'Move Pets up' });
    expect(up.closest('li')!.className).not.toContain('text-muted-foreground');
    expect(within(dialog).getByText('Pets').closest('span.truncate')!.className).toContain('text-muted-foreground');
    const tallUp = within(dialog).getByRole('button', { name: 'Move Height up' });
    await user.click(tallUp);
    // At the top the pressed arrow is disabled: the entry's other arrow has the focus.
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Move Height down' })));
    expect(tallUp.hasAttribute('disabled')).toBe(true);
  });

  it('shows a Turkish panel the English name of a field without Turkish, as the app does', async () => {
    renderPanel('/content/fields', fieldsApi({}, [field(1, { labels: { fa: 'ورزش', en: 'Exercise' } })]), { locale: 'tr' });
    const [row] = await rows();
    expect(within(row!).getByText('Exercise')).toBeTruthy();
    expect(within(row!).queryByText('ورزش')).toBeNull();
  });

  it('reads in Persian with Persian digits', async () => {
    renderPanel('/content/fields', fieldsApi(), { locale: 'fa' });
    expect(await screen.findByRole('heading', { level: 1, name: 'فیلدهای پروفایل' })).toBeTruthy();
    const [education, tall] = await rows();
    expect(within(education!).getByText('تحصیلات')).toBeTruthy();
    expect(within(education!).getByText('۲ گزینه')).toBeTruthy();
    expect(within(tall!).getByText('۱۴۰–۲۲۰ سانتی‌متر')).toBeTruthy();
  });
});
