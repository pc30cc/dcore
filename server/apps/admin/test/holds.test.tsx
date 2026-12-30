import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs } from './panel';
import { hold, moderator, page, person } from './moderationFixtures';
import { detail } from './userFixtures';

beforeEach(() => {
  resetPanel();
  signInAs(moderator);
});

const ALONE = hold('71', {
  kind: 'child_safety',
  user: null,
  conversationId: '5001',
  reportId: null,
  createdBy: null,
  authorityRef: null,
  filing: { authority: 'ncmec', externalRef: 'CT-1234', filedAt: '2026-11-25T09:00:00.000Z', filedBy: null },
});
const ENDED = hold('72', { kind: 'threat', releasedAt: '2026-11-25T10:00:00.000Z', releasedBy: { id: '4', displayName: 'Rana Releaser' }, releasedReason: 'The case was closed.' });

function holdsApi(extra: Record<string, (call: { query: Record<string, string>; body: unknown }) => unknown> = {}) {
  return fakeApi({
    'GET /v1/admin/holds': (call) => (call.query['state'] === 'released' ? page([ENDED]) : page([ALONE, hold('70')])),
    'POST /v1/admin/holds/70/release': () => hold('70', { releasedAt: '2026-11-25T12:00:00.000Z' }),
    'POST /v1/admin/holds': () => [201, hold('73')],
    ...extra,
  });
}

/** The rows of the list, as they are read. */
async function rows(): Promise<HTMLElement[]> {
  const read = () => screen.getAllByRole('listitem').filter((item) => item.textContent?.startsWith('Kept'));
  await waitFor(() => expect(read()).not.toHaveLength(0));
  return read();
}

describe('what is kept for the law', () => {
  it('says each in a sentence: what is kept, since when and why, with who placed it, its case and which authority was told', async () => {
    const api = holdsApi();
    renderPanel('/moderation/holds', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'Legal holds' })).toBeTruthy();
    const [chat, account] = await rows();
    expect(chat!.textContent).toContain('Kept since Nov 24, 2026: a chat, because a child is involved.');
    // Nothing leads to this chat, so its number is there.
    expect(chat!.textContent).toMatch(/Kept automatically.*Chat number 5001.*NCMEC CyberTipline was told on Nov 25, 2026.*Case number CT-1234/);
    expect(within(chat!).queryByRole('link')).toBeNull();
    expect(account!.textContent).toContain('Kept since Nov 24, 2026: the account of Held Person, because');
    expect(account!.textContent).toMatch(/Kept by Mina.*Case number REQ-7/);
    expect(within(account!).getByRole('link', { name: 'See the report' }).getAttribute('href')).toBe('/moderation/reports/900');
    expect(api.of('GET /v1/admin/holds')[0]?.query).toMatchObject({ state: 'active', limit: '25' });
  });

  it('names both when an account and a chat are kept, and leads to the person where there is no complaint', async () => {
    signInAs(adminWith(['reports.read', 'reports.hold', 'users.read']));
    renderPanel('/moderation/holds', holdsApi({ 'GET /v1/admin/holds': () => page([hold('70', { conversationId: '5001', reportId: null })]) }));
    const [row] = await rows();
    expect(row!.textContent).toContain('the account of Held Person and one chat');
    // The person leads to it: no number of a chat in the way.
    expect(row!.textContent).not.toContain('5001');
    expect(within(row!).getByRole('link', { name: 'See their page' }).getAttribute('href')).toBe(`/users/${person(1).id}`);
  });

  it('shows no way to a page the role cannot read', async () => {
    signInAs(adminWith(['reports.hold']));
    renderPanel('/moderation/holds', holdsApi());
    for (const row of await rows()) expect(within(row).queryByRole('link')).toBeNull();
  });

  it('shows the ones that ended: from when until when, by whom and why, with nothing to press', async () => {
    const { router } = renderPanel('/moderation/holds', holdsApi());
    await rows();
    await userEvent.setup().click(screen.getByRole('radio', { name: 'Ended' }));
    await screen.findByText('The case was closed.');
    const [row] = await rows();
    expect(row!.textContent).toContain('Kept from Nov 24, 2026 to Nov 25, 2026: the account of Held Person, because somebody was threatened.');
    expect(row!.textContent).toContain('Ended by Rana Releaser');
    expect(router.state.location.search).toBe('?state=released');
    expect(screen.queryByRole('button', { name: 'End it' })).toBeNull();
  });

  it('ends one only with a reason, after saying what that lets happen', async () => {
    const api = holdsApi();
    const user = userEvent.setup();
    renderPanel('/moderation/holds', api);
    const row = (await rows())[1]!;
    await user.click(within(row).getByRole('button', { name: 'End it' }));
    const dialog = await screen.findByRole('dialog', { name: 'End this hold?' });
    // Which one, what it means, and a button that does not look harmless.
    expect(dialog.textContent).toContain('the account of Held Person');
    expect(dialog.textContent).toContain('does not come back');
    const end = within(dialog).getByRole('button', { name: 'End it' });
    expect(end.className).toContain('bg-destructive');
    await user.click(end);
    expect(await within(dialog).findByText('Required.')).toBeTruthy();
    expect(api.of('POST /v1/admin/holds/70/release')).toHaveLength(0);
    await user.type(within(dialog).getByLabelText('Why does it end?'), '  The request was withdrawn. ');
    await user.click(end);
    await waitFor(() => expect(api.of('POST /v1/admin/holds/70/release')).toHaveLength(1));
    expect(api.of('POST /v1/admin/holds/70/release')[0]?.body).toEqual({ reason: 'The request was withdrawn.' });
    expect(await screen.findByText('The hold has ended.')).toBeTruthy();
    // The list is read again.
    await waitFor(() => expect(api.of('GET /v1/admin/holds').length).toBeGreaterThan(1));
  });

  it('keeps the dialog and what was written when ending it is refused', async () => {
    const user = userEvent.setup();
    renderPanel('/moderation/holds', holdsApi({ 'POST /v1/admin/holds/70/release': () => problem(503, 'service_unavailable') }));
    await user.click(within((await rows())[1]!).getByRole('button', { name: 'End it' }));
    const dialog = await screen.findByRole('dialog', { name: 'End this hold?' });
    await user.type(within(dialog).getByLabelText('Why does it end?'), 'Closed.');
    await user.click(within(dialog).getByRole('button', { name: 'End it' }));
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'End it' })).toHaveProperty('disabled', false));
    expect(within(dialog).getByLabelText('Why does it end?')).toHaveProperty('value', 'Closed.');
  });

  it('writes a case number as it was typed: free text in its own direction', async () => {
    const user = userEvent.setup();
    const ref = 'پرونده ۱۴۰۵/۸۷۲۳۱-ب';
    renderPanel(
      '/moderation/holds',
      holdsApi({ 'GET /v1/admin/holds': () => page([hold('70', { authorityRef: ref, filing: { authority: 'police', externalRef: ref, filedAt: '2026-11-25T09:00:00.000Z', filedBy: null } })]) }),
    );
    // The same number of ours and of theirs is said once.
    const shown = await screen.findByText(ref);
    expect(shown.tagName).toBe('BDI');
    await user.click(screen.getByRole('button', { name: 'New hold' }));
    const dialog = await screen.findByRole('dialog', { name: 'New hold' });
    expect(within(dialog).getByLabelText(/Case number/).getAttribute('dir')).toBe('auto');
  });

  it('says what the page is for while nothing is kept', async () => {
    renderPanel('/moderation/holds', holdsApi({ 'GET /v1/admin/holds': () => page([]) }));
    expect(await screen.findByText('Nothing is kept')).toBeTruthy();
    expect(screen.getByText(/When the police or a court ask/)).toBeTruthy();
  });
});

describe('keeping an account', () => {
  async function opened(api: ReturnType<typeof holdsApi>) {
    const user = userEvent.setup();
    renderPanel('/moderation/holds', api);
    await rows();
    await user.click(screen.getByRole('button', { name: 'New hold' }));
    const dialog = await screen.findByRole('dialog', { name: 'New hold' });
    return { user, dialog, keep: () => user.click(within(dialog).getByRole('button', { name: 'Keep it' })) };
  }

  it('finds the person by name, and sends whom, why and the case', async () => {
    signInAs(adminWith(['reports.read', 'reports.hold', 'users.read']));
    const nina = person(4, 'Nina');
    const api = holdsApi({ 'POST /v1/admin/users/search': () => ({ items: [nina, person(5, 'Ninette')] }) });
    const { user, dialog, keep } = await opened(api);
    await user.type(within(dialog).getByLabelText('Whose account?'), 'Nin');
    await user.click(await within(dialog).findByRole('button', { name: 'Nina' }));
    expect(within(dialog).getByText('The account is kept')).toBeTruthy();
    await user.click(within(dialog).getByRole('radio', { name: 'Somebody was threatened' }));
    await user.type(within(dialog).getByLabelText(/Case number/), 'REQ-9');
    await keep();
    await waitFor(() => expect(api.of('POST /v1/admin/holds')).toHaveLength(1));
    expect(api.of('POST /v1/admin/holds')[0]?.body).toEqual({ kind: 'threat', user: nina.id, authorityRef: 'REQ-9' });
    // The name went in a body, never in an address.
    expect(api.calls.every((call) => !JSON.stringify(call.query).includes('Nin'))).toBe(true);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('lets another be chosen after the wrong one was pressed', async () => {
    signInAs(adminWith(['reports.read', 'reports.hold', 'users.read']));
    const { user, dialog } = await opened(holdsApi({ 'POST /v1/admin/users/search': () => ({ items: [person(4, 'Nina')] }) }));
    await user.type(within(dialog).getByLabelText('Whose account?'), 'Nin');
    await user.click(await within(dialog).findByRole('button', { name: 'Nina' }));
    await user.click(within(dialog).getByRole('button', { name: 'Choose somebody else' }));
    expect(within(dialog).getByLabelText('Whose account?')).toHaveProperty('value', '');
  });

  it('sends nothing without a reason and somebody', async () => {
    const api = holdsApi();
    const { dialog, keep } = await opened(api);
    await keep();
    expect(await within(dialog).findByText('Required.')).toBeTruthy();
    expect(within(dialog).getByText('Choose somebody, or write the number of a chat.')).toBeTruthy();
    expect(api.of('POST /v1/admin/holds')).toHaveLength(0);
  });

  it('keeps a chat alone by its number, typed in either digits', async () => {
    const api = holdsApi();
    const { user, dialog, keep } = await opened(api);
    await user.click(within(dialog).getByText('Do you have the number of a chat?'));
    await user.type(within(dialog).getByLabelText('Number of the chat'), '۵۰۰۱');
    await user.click(within(dialog).getByRole('radio', { name: 'The police or a court asked for it' }));
    await keep();
    await waitFor(() => expect(api.of('POST /v1/admin/holds')).toHaveLength(1));
    expect(api.of('POST /v1/admin/holds')[0]?.body).toEqual({ kind: 'authority', conversationId: '5001' });
  });

  it('shows whom a typed ID names before anything is sent, and says when it names nobody', async () => {
    signInAs(adminWith(['reports.read', 'reports.hold', 'users.read']));
    const known = detail({ id: 'abcdefghijkl2', name: 'Sara' });
    const api = holdsApi({ 'GET /v1/admin/users/abcdefghijkl2': () => known, 'GET /v1/admin/users/zzzzzzzzzzzzz': () => problem(404, 'not_found') });
    const { user, dialog, keep } = await opened(api);
    const box = within(dialog).getByLabelText('Whose account?');
    await user.type(box, 'zzzzzzzzzzzzz');
    expect(await within(dialog).findByText('Nobody has this ID.')).toBeTruthy();
    await user.click(within(dialog).getByRole('radio', { name: 'Somebody was threatened' }));
    await keep();
    expect(api.of('POST /v1/admin/holds')).toHaveLength(0);
    await user.clear(box);
    await user.type(box, 'ABCDEFGHIJKL۲');
    expect(await within(dialog).findByText('Sara')).toBeTruthy();
    await keep();
    await waitFor(() => expect(api.of('POST /v1/admin/holds')).toHaveLength(1));
    expect(api.of('POST /v1/admin/holds')[0]?.body).toEqual({ kind: 'threat', user: 'abcdefghijkl2' });
  });

  it('takes an ID from a role that reads nobody’s page, and puts the refusal where it was typed', async () => {
    signInAs(adminWith(['reports.read', 'reports.hold']));
    const api = holdsApi({ 'POST /v1/admin/holds': () => problem(422, 'validation_failed', { errors: [{ pointer: '/user', code: 'unknown_user', message: 'No such user.' }] }) });
    const { user, dialog, keep } = await opened(api);
    await user.type(within(dialog).getByLabelText('Whose account?'), 'zzzzzzzzzzzzz');
    await user.click(within(dialog).getByRole('radio', { name: 'Somebody was threatened' }));
    await keep();
    expect(await within(dialog).findByText('No such person.')).toBeTruthy();
    expect(api.of('POST /v1/admin/holds')[0]?.body).toEqual({ kind: 'threat', user: 'zzzzzzzzzzzzz' });
    expect(screen.getByRole('dialog', { name: 'New hold' })).toBeTruthy();
  });
});

describe('who may open the page', () => {
  it('is closed to a role without reports.hold, with no request', async () => {
    signInAs(adminWith(['users.read', 'reports.read'], ['support']));
    const api = holdsApi();
    renderPanel('/moderation/holds', api);
    expect(await screen.findByText('No access')).toBeTruthy();
    expect(api.of('GET /v1/admin/holds')).toHaveLength(0);
  });

  it('is right to left in Persian', async () => {
    renderPanel('/moderation/holds', holdsApi(), { locale: 'fa' });
    expect(await screen.findByRole('heading', { name: 'نگه‌داری قانونی' })).toBeTruthy();
    expect(document.documentElement.dir).toBe('rtl');
    expect(await screen.findByRole('button', { name: 'نگه‌داری تازه' })).toBeTruthy();
    expect((await screen.findAllByRole('button', { name: 'تمامش کن' })).length).toBe(2);
  });
});
