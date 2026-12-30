import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { sendDecisions } from '../src/lib/decisions';
import { appeal, moderator, page, person, reader } from './moderationFixtures';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs } from './panel';
import { action } from './userFixtures';

/**
 * `/moderation/appeals`: one appeal at a time, their words beside the
 * decision they are about. Both answers carry a message in the language the
 * person reads, and wait ten seconds.
 */

beforeEach(() => {
  resetPanel();
  signInAs(moderator);
});

const LIVE = { selector: 'p[aria-live]' };
const key = (code: string, k: string) => act(() => void fireEvent.keyDown(document.activeElement ?? window, { code, key: k }));
const pane = () => screen.getByRole('region', { name: 'Appeal under review' });
const leave = () => act(() => sendDecisions());
const button = (name: RegExp) => within(pane()).getByRole('button', { name });

function appealsApi(extra: Record<string, () => unknown> = {}) {
  const decided = appeal('42', { status: 'overturned', decisionText: 'We looked again; the ban is lifted.', decidedAt: '2026-11-25T11:00:00.000Z', decidedBy: { id: '3', displayName: 'Mina' } });
  return fakeApi({
    'GET /v1/admin/appeals': (call) => (call.query['status'] === 'decided' ? page([decided]) : page([appeal('41', { locale: 'en' })])),
    'POST /v1/admin/appeals/41/uphold': () => ({ appeal: appeal('41', { status: 'upheld' }), sideEffects: 'done' }),
    'POST /v1/admin/appeals/41/overturn': () => ({ appeal: appeal('41', { status: 'overturned' }), sideEffects: 'done' }),
    ...extra,
  });
}
const notices = () => screen.getAllByRole('status').map((note) => note.textContent).join('\n');
const posts = (api: ReturnType<typeof fakeApi>) => api.calls.filter((call) => call.method === 'POST').map((call) => [call.path, call.body]);

describe('the appeals page', () => {
  it('shows an open appeal beside the decision it is about, with what the person was told and their record', async () => {
    const api = appealsApi({
      'GET /v1/admin/appeals': () => page([appeal('41', { action: action('61', { kind: 'ban', reason: 'harassment', reasonText: 'You harassed other members.', note: 'Four people complained.', reportId: '21', appeal: null }) })]),
    });
    renderPanel('/moderation/appeals', api);
    expect(await screen.findByText('I did not do this, please look again.')).toBeTruthy();
    expect(screen.getByText('Appeal 1 of 1', LIVE)).toBeTruthy();
    // How long the oldest has waited, more than a day: late.
    expect(screen.getByText(/^Oldest waiting /).closest('[data-slot="badge"], span')).toBeTruthy();
    const card = within(pane());
    expect(card.getByText('Appealing Person')).toBeTruthy();
    expect(card.getByText(/^Ban/).textContent).toBe('Ban: Harassment');
    expect(card.getByText(/permanent/i).textContent).toMatch(/2026 · Permanent · by /i);
    expect(card.getByText('You harassed other members.')).toBeTruthy();
    expect(card.getByText('Four people complained.')).toBeTruthy();
    expect(card.getByRole('link', { name: 'See the complaint' }).getAttribute('href')).toBe('/moderation/reports/21');
    expect(card.getByText('1 other record')).toBeTruthy();
    expect(card.getByText('Please be kind.')).toBeTruthy();
    expect(button(/^Reject/)).toBeTruthy();
    expect(button(/^Accept/)).toBeTruthy();
    expect(api.of('GET /v1/admin/appeals')[0]?.query).toMatchObject({ status: 'open', limit: '20' });
  });

  it('accepts with the message to the person, which waits its ten seconds, and the appeal leaves the queue', async () => {
    const api = appealsApi();
    const user = userEvent.setup();
    renderPanel('/moderation/appeals', api);
    await screen.findByText('Appeal 1 of 1', LIVE);
    await user.click(button(/^Accept/));
    const dialog = within(await screen.findByRole('dialog', { name: 'Accept the appeal of Appealing Person' }));
    // What it does stands before the press.
    expect(dialog.getByText('They read this message and can use the app again at once. The chats that ended with the ban do not come back.')).toBeTruthy();
    const field = dialog.getByLabelText<HTMLTextAreaElement>(/Message to Appealing Person/);
    expect(field.value).toMatch(/^We looked at your case again and you were right\./);
    await user.clear(field);
    await user.click(dialog.getByRole('button', { name: 'Accept the appeal' }));
    expect(dialog.getByText('Required.')).toBeTruthy();
    expect(field.getAttribute('aria-invalid')).toBe('true');
    await user.type(field, 'We looked again; the ban is lifted.');
    await user.click(dialog.getByRole('button', { name: 'Accept the appeal' }));
    expect(await screen.findByText('No appeal is waiting')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Last decision' }).textContent).toContain('Appeal of Appealing Person accepted');
    // Nothing has happened to anybody yet.
    expect(posts(api)).toEqual([]);
    await leave();
    expect(posts(api)).toEqual([['/v1/admin/appeals/41/overturn', { text: 'We looked again; the ban is lifted.' }]]);
  });

  it('refuses with its own words, and takes it back within the ten seconds', async () => {
    const api = appealsApi();
    const user = userEvent.setup();
    renderPanel('/moderation/appeals', api);
    await screen.findByText('Appeal 1 of 1', LIVE);
    const refuse = async () => {
      key('KeyR', 'r');
      const dialog = within(await screen.findByRole('dialog', { name: 'Refuse the appeal of Appealing Person' }));
      expect(dialog.getByText('They read this message, and the decision stays.')).toBeTruthy();
      await user.click(dialog.getByRole('button', { name: 'Refuse the appeal' }));
      await screen.findByText('No appeal is waiting');
    };
    await refuse();
    key('KeyZ', 'z');
    expect(await screen.findByText('Appeal 1 of 1', LIVE)).toBeTruthy();
    await leave();
    expect(posts(api)).toEqual([]);
    await refuse();
    await leave();
    expect(posts(api)).toEqual([['/v1/admin/appeals/41/uphold', { text: 'We looked at your case again. The decision stays, because what happened is against the rules of the app.' }]]);
  });

  it('writes the answer in the language the person reads, and in its direction', async () => {
    const user = userEvent.setup();
    renderPanel('/moderation/appeals', appealsApi({ 'GET /v1/admin/appeals': () => page([appeal('41', { locale: 'fa-IR' })]) }));
    await screen.findByText('Appeal 1 of 1', LIVE);
    await user.click(button(/^Reject/));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText('Persian')).toBeTruthy();
    const field = dialog.getByLabelText<HTMLTextAreaElement>(/Message to Appealing Person/);
    expect(field.value).toMatch(/^پرونده‌ی شما را دوباره دیدیم/);
    expect(field.getAttribute('lang')).toBe('fa');
    expect(field.getAttribute('dir')).toBe('rtl');
  });

  it('cannot refuse an appeal whose penalty is gone already', async () => {
    const lifted = action('61', { kind: 'suspension', revokedAt: '2026-11-25T10:00:00.000Z', standing: false, appeal: null });
    const user = userEvent.setup();
    renderPanel('/moderation/appeals', appealsApi({ 'GET /v1/admin/appeals': () => page([appeal('41', { action: lifted })]) }));
    await screen.findByText('Appeal 1 of 1', LIVE);
    expect(within(pane()).getByText('This restriction is gone already; the appeal can only be accepted.')).toBeTruthy();
    expect((button(/^Reject/) as HTMLButtonElement).disabled).toBe(true);
    key('KeyR', 'r');
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(button(/^Accept/));
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });

  it('says that somebody else decided it, and keeps it out of the queue', async () => {
    const api = appealsApi({ 'POST /v1/admin/appeals/41/uphold': () => problem(409, 'conflict', { detail: 'Already decided.', reason: 'already_decided' }) });
    const user = userEvent.setup();
    renderPanel('/moderation/appeals', api);
    await screen.findByText('Appeal 1 of 1', LIVE);
    await user.click(button(/^Reject/));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Refuse the appeal' }));
    await screen.findByText('No appeal is waiting');
    await leave();
    expect(await screen.findByText('Already decided.')).toBeTruthy();
    expect(screen.getByText('No appeal is waiting')).toBeTruthy();
    expect(posts(api)).toHaveLength(1);
  });

  it('brings one back that could not be sent, and says so', async () => {
    const user = userEvent.setup();
    renderPanel('/moderation/appeals', appealsApi({ 'POST /v1/admin/appeals/41/uphold': () => problem(503, 'service_unavailable') }));
    await screen.findByText('Appeal 1 of 1', LIVE);
    await user.click(button(/^Reject/));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Refuse the appeal' }));
    await screen.findByText('No appeal is waiting');
    await leave();
    await waitFor(() => expect(notices()).toContain('“Appeal of Appealing Person refused” was not recorded and is waiting again.'));
    expect(await screen.findByText('Appeal 1 of 1', LIVE)).toBeTruthy();
  });

  it('shows the answered ones with what we said, by whom and when, and no buttons', async () => {
    const { router } = renderPanel('/moderation/appeals', appealsApi());
    await screen.findByText('I did not do this, please look again.');
    await userEvent.setup().click(screen.getByRole('radio', { name: 'Answered' }));
    const said = await screen.findByText('We looked again; the ban is lifted.');
    expect(screen.getByText('Accepted')).toBeTruthy();
    expect(said.nextElementSibling?.textContent).toMatch(/Mina · .*2026/);
    expect(router.state.location.search).toBe('?status=decided');
    expect(screen.queryByRole('button', { name: /^Reject|^Accept/ })).toBeNull();
  });

  it('offers no decision to a reader', async () => {
    signInAs(reader);
    renderPanel('/moderation/appeals', appealsApi());
    await screen.findByText('I did not do this, please look again.');
    expect(screen.queryByRole('button', { name: /^Reject|^Accept/ })).toBeNull();
    key('KeyA', 'a');
    key('KeyR', 'r');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('is closed to a role without appeals.read, with no request', async () => {
    signInAs(adminWith(['users.read'], ['support']));
    const api = appealsApi();
    renderPanel('/moderation/appeals', api);
    expect(await screen.findByText('No access')).toBeTruthy();
    expect(api.of('GET /v1/admin/appeals')).toHaveLength(0);
  });

  it('speaks Turkish', async () => {
    const user = userEvent.setup();
    renderPanel('/moderation/appeals', appealsApi({ 'GET /v1/admin/appeals': () => page([appeal('41')]) }), { locale: 'tr' });
    expect(await screen.findByRole('heading', { name: 'İtirazlar' })).toBeTruthy();
    expect(await screen.findByText('1 kayıt daha')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /^Reddet/ }));
    const dialog = within(await screen.findByRole('dialog', { name: 'İtirazı reddet: Appealing Person' }));
    expect(dialog.getByLabelText<HTMLTextAreaElement>(/Appealing Person/).value).toMatch(/^Durumunuzu yeniden inceledik\./);
  });
});

describe('the appeals: keys', () => {
  const three = () => page(['First', 'Second', 'Third'].map((name, i) => appeal(`4${i + 1}`, { user: { ...person(5 + i, `${name} Person`), status: 'banned' } })));

  it('moves with J and K; A and R only open the answer, and the keys belong to its field', async () => {
    const api = appealsApi({ 'GET /v1/admin/appeals': three });
    const user = userEvent.setup();
    renderPanel('/moderation/appeals', api);
    expect(await screen.findByText('Appeal 1 of 3', LIVE)).toBeTruthy();
    key('KeyJ', 'j');
    expect(within(pane()).getByText('Second Person')).toBeTruthy();
    expect(screen.getByText('Appeal 2 of 3', LIVE)).toBeTruthy();
    key('KeyJ', 'j');
    key('KeyK', 'k');
    expect(within(pane()).getByText('Second Person')).toBeTruthy();
    key('KeyA', 'a');
    const dialog = within(await screen.findByRole('dialog', { name: 'Accept the appeal of Second Person' }));
    const field = dialog.getByLabelText<HTMLTextAreaElement>(/Message to Second Person/);
    await user.clear(field);
    await user.type(field, 'jkar');
    expect(field.value).toBe('jkar');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('Appeal 2 of 3', LIVE)).toBeTruthy();
    expect(posts(api)).toEqual([]);
  });
});
