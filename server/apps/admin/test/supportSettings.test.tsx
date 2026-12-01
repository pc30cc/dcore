import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { fakeApi, problem, renderPanel, resetPanel, signInAs, type Handler } from './panel';
import { agent, MINA, reader, replyOf, settingsOf, tagOf, TAGS, writer } from './supportFixtures';

/**
 * `/support/settings`: the response times (a save names the version it was
 * built from), the saved replies (one language at least, an edit sends only
 * what changed, a delete asks first) and the tags; read-only without
 * `support.manage`.
 */

beforeEach(() => {
  resetPanel();
  signInAs(agent);
});

function api(handlers: Record<string, Handler> = {}) {
  return fakeApi({
    'GET /v1/admin/support/settings': () => settingsOf(),
    'GET /v1/admin/support/replies': () => ({ items: [replyOf('501'), replyOf('502', { title: 'Thanks', category: null, sort: 5, body: { tr: 'Teşekkürler' } })] }),
    'GET /v1/admin/support/tags': () => ({ items: TAGS }),
    ...handlers,
  });
}

const main = () => within(screen.getByRole('main'));

describe('the response times', () => {
  it('saves every number with the version it was read at; an empty category uses the default', async () => {
    const fake = api({ 'PUT /v1/admin/support/settings': (call) => settingsOf({ ...(call.body as object), version: 'v2-bbbbbbbbbbbbbbbbbbbb', updatedAt: '2026-11-30T09:00:00.000Z', updatedBy: MINA }) });
    const user = userEvent.setup();
    renderPanel('/support/settings', fake);
    const hours = await screen.findByRole('textbox', { name: 'Answer within (hours)' });
    expect((hours as HTMLInputElement).value).toBe('24');
    expect(screen.getByText('Closed requests are deleted after 730 days.')).toBeTruthy();
    const safety = screen.getByRole('textbox', { name: 'Safety' });
    expect((safety as HTMLInputElement).value).toBe('4');
    // An empty category shows the default as its placeholder.
    expect(screen.getByRole('textbox', { name: 'Payments' }).getAttribute('placeholder')).toBe('24');
    await user.clear(hours);
    await user.type(hours, '۱۲');
    await user.clear(safety);
    await user.type(screen.getByRole('textbox', { name: 'Privacy and data' }), '8');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fake.of('PUT /v1/admin/support/settings')).toHaveLength(1));
    expect(fake.of('PUT /v1/admin/support/settings')[0]!.body).toEqual({ baseVersion: 'v1-aaaaaaaaaaaaaaaaaaaa', defaultHours: 12, categoryHours: { privacy: 8 }, autoCloseDays: 7, maxOpen: 3 });
    // The card starts again from the saved version, naming who changed it.
    expect(await screen.findByText('Mina Karimi')).toBeTruthy();
  });

  it('marks a number out of range at its field and sends nothing', async () => {
    const fake = api();
    const user = userEvent.setup();
    renderPanel('/support/settings', fake);
    const days = await screen.findByRole('textbox', { name: 'Close after no reply (days)' });
    await user.clear(days);
    await user.type(days, '90');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Between 1 and 60.')).toBeTruthy();
    expect(fake.of('PUT /v1/admin/support/settings')).toHaveLength(0);
  });

  it('says the server’s out-of-range refusal at its field, with its range, and keeps the form', async () => {
    const fake = api({
      'PUT /v1/admin/support/settings': () =>
        problem(422, 'field_invalid', {
          errors: [
            { pointer: '/categoryHours/safety', code: 'out_of_range', message: 'Use a number from 1 to 168.' },
            { pointer: '/maxOpen', code: 'out_of_range', message: 'Use a number from 1 to 10.' },
          ],
        }),
    });
    const user = userEvent.setup();
    renderPanel('/support/settings', fake);
    const safety = await screen.findByRole('textbox', { name: 'Safety' });
    await user.clear(safety);
    await user.type(safety, '6');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fake.of('PUT /v1/admin/support/settings')).toHaveLength(1));
    // Each field names its own range, under it; no other notice (every issue has its field).
    const safetyError = await screen.findByText('Between 1 and 168.');
    expect(safety.getAttribute('aria-invalid')).toBe('true');
    expect(safety.getAttribute('aria-describedby')).toContain(safetyError.id);
    const max = screen.getByRole('textbox', { name: 'Max open requests per person' });
    expect(max.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Between 1 and 10.')).toBeTruthy();
    expect(screen.queryByText(/Use a number from/)).toBeNull();
    expect((safety as HTMLInputElement).value).toBe('6');
  });

  it('says a refusal of a field this card does not hold as a notice', async () => {
    const fake = api({ 'PUT /v1/admin/support/settings': () => problem(422, 'field_invalid', { errors: [{ pointer: '/somethingNew', code: 'out_of_range', message: 'x' }] }) });
    const user = userEvent.setup();
    renderPanel('/support/settings', fake);
    const max = await screen.findByRole('textbox', { name: 'Max open requests per person' });
    await user.clear(max);
    await user.type(max, '4');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Check this value.')).toBeTruthy();
  });

  it('reloads settings changed meanwhile and says so', async () => {
    let version = 'v1-aaaaaaaaaaaaaaaaaaaa';
    const fake = api({
      'GET /v1/admin/support/settings': () => settingsOf({ version, defaultHours: version === 'v1-aaaaaaaaaaaaaaaaaaaa' ? 24 : 36 }),
      'PUT /v1/admin/support/settings': () => {
        version = 'v9-cccccccccccccccccccc';
        return problem(409, 'conflict', { reason: 'support_settings_changed' });
      },
    });
    const user = userEvent.setup();
    renderPanel('/support/settings', fake);
    const max = await screen.findByRole('textbox', { name: 'Max open requests per person' });
    await user.clear(max);
    await user.type(max, '5');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('The settings changed meanwhile and were reloaded.')).toBeTruthy();
    await waitFor(() => expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Answer within (hours)' }).value).toBe('36'));
  });
});

describe('the saved replies', () => {
  it('lists them with their languages; a new one needs a text in one language at least', async () => {
    const fake = api({ 'POST /v1/admin/support/replies': (call) => [201, { reply: replyOf('600', call.body as object) }] });
    const user = userEvent.setup();
    renderPanel('/support/settings', fake);
    expect(await screen.findByText('Refund steps')).toBeTruthy();
    expect(screen.getAllByText('Any category').length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: 'Add reply' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add reply' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Title' }), 'Photo review');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await within(dialog).findByText('Write the text in at least one language.')).toBeTruthy();
    expect(fake.of('POST /v1/admin/support/replies')).toHaveLength(0);
    await user.click(within(dialog).getByRole('tab', { name: 'English' }));
    await user.type(within(dialog).getByRole('textbox', { name: 'Text in English' }), 'Hi {{name}, your photo is in review.');
    expect(within(dialog).getByText(`${'Hi {name}, your photo is in review.'.length}/4000`)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/support/replies')).toHaveLength(1));
    expect(fake.of('POST /v1/admin/support/replies')[0]!.body).toEqual({ title: 'Photo review', category: null, sort: 0, body: { en: 'Hi {name}, your photo is in review.' } });
  });

  it('sends only what changed, and deletes after asking', async () => {
    const fake = api({
      'PATCH /v1/admin/support/replies/501': (call) => ({ reply: replyOf('501', call.body as object) }),
      'DELETE /v1/admin/support/replies/501': () => [204, undefined],
    });
    const user = userEvent.setup();
    renderPanel('/support/settings', fake);
    await user.click(await screen.findByRole('button', { name: 'Edit Refund steps' }));
    let dialog = await screen.findByRole('dialog', { name: 'Edit reply' });
    await user.clear(within(dialog).getByRole('textbox', { name: 'Order' }));
    await user.type(within(dialog).getByRole('textbox', { name: 'Order' }), '-5');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(fake.of('PATCH /v1/admin/support/replies/501')).toHaveLength(1));
    expect(fake.of('PATCH /v1/admin/support/replies/501')[0]!.body).toEqual({ sort: -5 });

    await user.click(await screen.findByRole('button', { name: 'Edit Refund steps' }));
    dialog = await screen.findByRole('dialog', { name: 'Edit reply' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Delete this saved reply?' });
    expect(within(confirm).getByText('“Refund steps” will no longer be offered.')).toBeTruthy();
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(fake.of('DELETE /v1/admin/support/replies/501')).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText('Refund steps')).toBeNull());
  });

  it('says when the list is full', async () => {
    const fake = api({ 'POST /v1/admin/support/replies': () => problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '', code: 'support_full', message: 'full' }] }) });
    const user = userEvent.setup();
    renderPanel('/support/settings', fake);
    await user.click(await screen.findByRole('button', { name: 'Add reply' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: 'Title' }), 'One more');
    await user.type(within(dialog).getByRole('textbox', { name: 'Text in Persian' }), 'متن');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await within(dialog).findByText('The list is full. Remove one first.')).toBeTruthy();
  });
});

describe('the tags', () => {
  it('adds, renames and turns a tag off; a name in use is said at the field', async () => {
    let taken = true;
    const fake = api({
      'POST /v1/admin/support/tags': (call) => (taken ? problem(409, 'conflict', { reason: 'tag_exists' }) : [201, { tag: tagOf(9, (call.body as { name: string }).name) }]),
      'PATCH /v1/admin/support/tags/2': (call) => ({ tag: { ...tagOf(2, 'urgent'), ...(call.body as object) } }),
    });
    const user = userEvent.setup();
    renderPanel('/support/settings', fake);
    await user.click(await screen.findByRole('button', { name: 'Add tag' }));
    let dialog = await screen.findByRole('dialog', { name: 'Add tag' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Refund');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await within(dialog).findByText('This tag exists.')).toBeTruthy();
    taken = false;
    await user.clear(within(dialog).getByRole('textbox', { name: 'Name' }));
    await user.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'chargeback');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await main().findByText('chargeback')).toBeTruthy();

    await user.click(main().getByRole('switch', { name: 'urgent on' }));
    await waitFor(() => expect(fake.of('PATCH /v1/admin/support/tags/2')[0]!.body).toEqual({ active: false }));
    await user.click(main().getByRole('button', { name: 'Rename urgent' }));
    dialog = await screen.findByRole('dialog', { name: 'Rename' });
    await user.clear(within(dialog).getByRole('textbox', { name: 'Name' }));
    await user.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'priority');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(fake.of('PATCH /v1/admin/support/tags/2').at(-1)!.body).toEqual({ name: 'priority' }));
  });

  it('says when the most tags are there', async () => {
    const fake = api({ 'POST /v1/admin/support/tags': () => problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '', code: 'support_full', message: 'full' }] }) });
    const user = userEvent.setup();
    renderPanel('/support/settings', fake);
    await user.click(await screen.findByRole('button', { name: 'Add tag' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'one more');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await within(dialog).findByText('You have the most tags allowed.')).toBeTruthy();
  });
});

describe('without support.manage', () => {
  it.each([
    ['a reader', reader],
    ['an agent without settings', writer],
  ])('shows %s everything read-only', async (_who, admin) => {
    signInAs(admin);
    renderPanel('/support/settings', api());
    expect(await screen.findByText('Refund steps')).toBeTruthy();
    expect(screen.getByText('Read only')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Answer within (hours)' }).matches(':disabled')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add reply' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add tag' })).toBeNull();
    expect(main().queryByRole('switch')).toBeNull();
    // A saved reply opens to be read.
    await userEvent.setup().click(screen.getByRole('button', { name: 'Refund steps' }));
    const dialog = await screen.findByRole('dialog', { name: 'Saved reply' });
    // Its inputs are disabled: the focus still goes inside the dialog (Radix's own), never stays behind it.
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    expect(within(dialog).queryByRole('button', { name: 'Save changes' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Delete' })).toBeNull();
  });
});
