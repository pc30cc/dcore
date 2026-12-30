import type { AdminDeviceBan } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { banCauses, fullNumber } from '../src/lib/deviceBans';
import { page, person } from './moderationFixtures';
import { SARA, detail } from './userFixtures';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs } from './panel';

const writer = adminWith(['moderation.read', 'moderation.device_bans'], ['moderator']);
const readOnly = adminWith(['moderation.read'], ['support']);
/** Reads people too: they are found by name, and their page is a press away. */
const peopleWriter = adminWith(['users.read', 'moderation.read', 'moderation.device_bans'], ['moderator']);
const owner = adminWith(['moderation.read', 'moderation.device_bans', 'moderation.device_bans_auto'], ['superadmin']);
const PHONE_FORMAT = 'Write the number with its country code, like +44 7700 900123.';

const NINA = person(1, 'Nina');

function ban(id: string, overrides: Partial<AdminDeviceBan> = {}): AdminDeviceBan {
  return {
    id,
    kind: 'device',
    store: 'bazaar',
    reason: 'Ban evasion ring',
    createdAt: '2026-11-20T10:00:00.000Z',
    createdBy: { id: '4', displayName: 'Mina Mod' },
    expiresAt: null,
    active: true,
    user: NINA,
    actionId: '55',
    ...overrides,
  };
}

/** One person's phones and number, closed by one decision. */
const NINAS = [ban('11'), ban('10', { store: 'play' }), ban('9', { kind: 'phone', store: null })];
/** A number an admin typed: nobody is known by it. */
const TYPED = ban('8', { kind: 'phone', store: null, user: null, actionId: null, reason: 'Many accounts', expiresAt: '2027-01-08T10:00:00.000Z' });
/** What the server closed by itself at a sign-up under 18: a phone and a number, at one moment. */
const UNDER_AGE = (['device', 'phone'] as const).map((kind, i) =>
  ban(String(7 - i), { kind, store: kind === 'device' ? 'play' : null, user: null, actionId: null, createdBy: null, reason: 'under_age', createdAt: '2026-11-18T10:00:00.000Z', expiresAt: '2027-11-18T10:00:00.000Z' }),
);
const OVER = ban('5', { kind: 'phone', store: null, user: null, actionId: null, reason: 'Calls at night', createdAt: '2026-10-01T10:00:00.000Z', expiresAt: '2026-11-01T10:00:00.000Z', active: false });

function bansApi(extra: Record<string, Parameters<typeof fakeApi>[0][string]> = {}) {
  return fakeApi({
    'GET /v1/admin/device-bans': () => page([...NINAS, TYPED, ...UNDER_AGE, OVER]),
    'POST /v1/admin/device-bans/search': () => ({ items: [ban('12', { kind: 'phone', store: null, reason: 'Found by its number' })] }),
    'POST /v1/admin/device-bans': () => [201, { items: [ban('13')] }],
    'POST /v1/admin/device-bans/open': (call) => ({ opened: (call.body as { ids: string[] }).ids }),
    ...extra,
  });
}

beforeEach(() => {
  resetPanel();
  signInAs(writer);
});

/** The rows of the list, as they are read. */
async function rows(): Promise<HTMLElement[]> {
  const read = () => screen.getAllByRole('listitem').filter((item) => /^(Blocked|Was blocked):/.test(item.textContent ?? ''));
  await waitFor(() => expect(read()).not.toHaveLength(0));
  return read();
}
const box = () => within(screen.getByRole('search')).getByRole<HTMLInputElement>('textbox', { name: 'Phone number' });

describe('blocked numbers and phones', () => {
  it('has a row for each decision: whose and what, why, since when, until when and by whom', async () => {
    const api = bansApi();
    renderPanel('/moderation/device-bans', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'Blocked numbers and phones' })).toBeTruthy();
    const [ninas, typed, young, over, ...rest] = await rows();
    expect(rest).toHaveLength(0);
    // Three bans of one decision are one row, and two phones are "phone".
    expect(ninas!.textContent).toContain('Blocked: Nina’s phone and phone number.');
    expect(ninas!.textContent).toContain('Ban evasion ring');
    expect(ninas!.textContent).toMatch(/Since Nov 20, 2026, for good.*Blocked by Mina Mod/);
    expect(typed!.textContent).toContain('Blocked: a phone number.');
    expect(typed!.textContent).toContain('From Nov 20, 2026 to Jan 8, 2027');
    expect(young!.textContent).toContain('Blocked: a phone and a phone number.');
    expect(young!.textContent).toContain('Under 18 at sign-up');
    expect(young!.textContent).toContain('Blocked automatically');
    expect(over!.textContent).toContain('Was blocked: a phone number.');
    expect(api.of('GET /v1/admin/device-bans')[0]?.query).toEqual({ limit: '50' });
  });

  it('keeps what is over without a way to open it, and what the server closed by itself for the owner', async () => {
    const first = renderPanel('/moderation/device-bans', bansApi());
    const [ninas, typed, young, over] = await rows();
    expect(within(ninas!).getByRole('button', { name: 'Unblock' })).toBeTruthy();
    expect(within(typed!).getByRole('button', { name: 'Unblock' })).toBeTruthy();
    expect(within(young!).queryByRole('button')).toBeNull();
    expect(young!.textContent).toContain('Only the owner can unblock it');
    expect(within(over!).queryByRole('button')).toBeNull();
    first.unmount();

    signInAs(owner);
    renderPanel('/moderation/device-bans', bansApi());
    const again = await rows();
    expect(within(again[2]!).getByRole('button', { name: 'Unblock' })).toBeTruthy();
    expect(again[2]!.textContent).not.toContain('Only the owner');
    expect(within(again[3]!).queryByRole('button')).toBeNull();
  });

  it('leads to the person for a role that reads people', async () => {
    signInAs(peopleWriter);
    renderPanel('/moderation/device-bans', bansApi());
    const [ninas, typed] = await rows();
    expect(within(ninas!).getByRole('link', { name: 'See their page' }).getAttribute('href')).toBe(`/users/${NINA.id}`);
    expect(within(typed!).queryByRole('link')).toBeNull();
  });

  it('shows a reader the list with nothing to change', async () => {
    signInAs(readOnly);
    renderPanel('/moderation/device-bans', bansApi());
    for (const row of await rows()) expect(within(row).queryByRole('button')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Block a number or a phone' })).toBeNull();
  });

  it('keeps bans apart that another decision made: another record, another end, another moment', () => {
    expect(banCauses([ban('3'), ban('2', { actionId: '56' }), ban('1', { expiresAt: '2027-01-01T00:00:00.000Z' })])).toHaveLength(3);
    const alone = (id: string, createdAt: string) => ban(id, { user: null, actionId: null, kind: 'phone', store: null, createdAt });
    expect(banCauses([alone('3', '2026-11-20T10:00:00.000Z'), alone('2', '2026-11-20T10:00:01.000Z')])).toHaveLength(2);
  });
});

describe('opening it again', () => {
  it('opens all of it in one press, only with a reason', async () => {
    const api = bansApi();
    const user = userEvent.setup();
    renderPanel('/moderation/device-bans', api);
    await user.click(within((await rows())[0]!).getByRole('button', { name: 'Unblock' }));
    const dialog = await screen.findByRole('dialog', { name: 'Unblock this?' });
    expect(dialog.textContent).toContain('it can be used to sign in');
    await user.click(within(dialog).getByRole('button', { name: 'Unblock' }));
    expect(await within(dialog).findByText('Required.')).toBeTruthy();
    expect(api.of('POST /v1/admin/device-bans/open')).toHaveLength(0);
    await user.type(within(dialog).getByLabelText('Why is it unblocked?'), ' It was her sister. ');
    await user.click(within(dialog).getByRole('button', { name: 'Unblock' }));
    await waitFor(() => expect(api.of('POST /v1/admin/device-bans/open')).toHaveLength(1));
    expect(api.of('POST /v1/admin/device-bans/open')[0]?.body).toEqual({ ids: ['11', '10', '9'], reason: 'It was her sister.' });
    expect(await screen.findByText('Unblocked.')).toBeTruthy();
    await waitFor(() => expect(api.of('GET /v1/admin/device-bans').length).toBeGreaterThan(1));
  });

  it('opens only what is ticked, and nothing when nothing is', async () => {
    const api = bansApi();
    const user = userEvent.setup();
    renderPanel('/moderation/device-bans', api);
    await user.click(within((await rows())[0]!).getByRole('button', { name: 'Unblock' }));
    const dialog = await screen.findByRole('dialog', { name: 'Unblock this?' });
    await user.type(within(dialog).getByLabelText('Why is it unblocked?'), 'Number sold.');
    await user.click(within(dialog).getByRole('checkbox', { name: 'Phone' }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'Phone number' }));
    const error = await within(dialog).findByText('Choose at least one.');
    expect(within(dialog).getByRole('group', { name: 'Which ones?' }).getAttribute('aria-describedby')).toBe(error.id);
    await user.click(within(dialog).getByRole('button', { name: 'Unblock' }));
    expect(api.of('POST /v1/admin/device-bans/open')).toHaveLength(0);
    await user.click(within(dialog).getByRole('checkbox', { name: 'Phone number' }));
    await user.click(within(dialog).getByRole('button', { name: 'Unblock' }));
    await waitFor(() => expect(api.of('POST /v1/admin/device-bans/open')).toHaveLength(1));
    expect(api.of('POST /v1/admin/device-bans/open')[0]?.body).toEqual({ ids: ['9'], reason: 'Number sold.' });
  });

  it('asks for no choice where there is only one thing', async () => {
    const user = userEvent.setup();
    renderPanel('/moderation/device-bans', bansApi());
    await user.click(within((await rows())[1]!).getByRole('button', { name: 'Unblock' }));
    expect(within(await screen.findByRole('dialog')).queryByRole('checkbox')).toBeNull();
  });
});

describe('looking a number up', () => {
  it('takes it the way it is said, never into an address, and shows what is blocked of it', async () => {
    const api = bansApi();
    const user = userEvent.setup();
    const { router } = renderPanel('/moderation/device-bans', api);
    await rows();
    await user.type(box(), '۰۹۱۲ ۱۲۳ ۴۵۶۷{Enter}');
    expect(await screen.findByText('Found by its number')).toBeTruthy();
    expect(await rows()).toHaveLength(1);
    expect(api.of('POST /v1/admin/device-bans/search')[0]?.body).toEqual({ phone: '+989121234567' });
    expect(`${router.state.location.pathname}${router.state.location.search}`).toBe('/moderation/device-bans');
    await user.click(screen.getByRole('button', { name: 'Clear the number' }));
    expect(screen.queryByText('Found by its number')).toBeNull();
    expect(await rows()).toHaveLength(4);
  });

  it.each([
    ['0912 123 4567', '+989121234567'],
    ['۰۹۱۲۱۲۳۴۵۶۷', '+989121234567'],
    ['+98 912 123 4567', '+98 912 123 4567'],
    // Not eleven digits, or another country's way: as it was typed.
    ['0912 123', '0912 123'],
    ['0532 123 45 67', '0532 123 45 67'],
  ])('reads «%s» as %s', (typed, sent) => {
    expect(fullNumber(typed)).toBe(sent);
  });

  it('says when a number is not one, by the field; one without its country code costs no lookup', async () => {
    const api = bansApi({ 'POST /v1/admin/device-bans/search': () => problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '/phone', code: 'phone_invalid', message: 'x' }] }) });
    const user = userEvent.setup();
    renderPanel('/moderation/device-bans', api);
    await rows();
    await user.type(box(), '0532 123 45 67{Enter}');
    const message = await screen.findByText(PHONE_FORMAT);
    expect(box().getAttribute('aria-describedby')).toBe(message.id);
    expect(box().getAttribute('aria-invalid')).toBe('true');
    expect(api.of('POST /v1/admin/device-bans/search')).toHaveLength(0);
    await user.clear(box());
    await user.type(box(), '12{Enter}');
    expect(await screen.findByText(PHONE_FORMAT)).toBeTruthy();
    expect(api.of('POST /v1/admin/device-bans/search')).toHaveLength(1);
  });

  it('says a number is not blocked, and offers to block that very number', async () => {
    const api = bansApi({ 'POST /v1/admin/device-bans/search': () => ({ items: [] }) });
    const user = userEvent.setup();
    renderPanel('/moderation/device-bans', api);
    await rows();
    await user.type(box(), '09121234567{Enter}');
    expect(await screen.findByText('This number is not blocked')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Block' }));
    const dialog = await screen.findByRole('dialog', { name: 'Block a number or a phone' });
    expect(within(dialog).getByLabelText<HTMLInputElement>('Phone number').value).toBe('09121234567');
    await user.type(within(dialog).getByLabelText('Why?'), 'Calls at night');
    await user.click(within(dialog).getByRole('button', { name: 'Block' }));
    await waitFor(() => expect(api.of('POST /v1/admin/device-bans')).toHaveLength(1));
    expect(api.of('POST /v1/admin/device-bans')[0]?.body).toEqual({ from: 'phone', phone: '+989121234567', reason: 'Calls at night' });
    // The whole list again, and an empty box.
    expect(await rows()).toHaveLength(4);
    expect(box().value).toBe('');
  });

  it('lies like every other search in a right-to-left page, with the digits left to right', async () => {
    renderPanel('/moderation/device-bans', bansApi(), { locale: 'fa' });
    const input = await screen.findByRole('textbox', { name: 'شماره‌ی تلفن' });
    expect(input.getAttribute('dir')).toBe('ltr');
    expect(input.className).toContain('rtl:text-right');
    expect(input.parentElement?.querySelector('svg')?.getAttribute('class')).toContain('start-3.5');
  });
});

describe('blocking', () => {
  async function opened(api: ReturnType<typeof bansApi>) {
    const user = userEvent.setup();
    renderPanel('/moderation/device-bans', api);
    await rows();
    await user.click(screen.getByRole('button', { name: 'Block a number or a phone' }));
    const dialog = await screen.findByRole('dialog', { name: 'Block a number or a phone' });
    return { user, dialog, press: () => user.click(within(dialog).getByRole('button', { name: 'Block' })) };
  }

  it('finds the person by name, then asks which of theirs and until when', async () => {
    signInAs(peopleWriter);
    const api = bansApi({ 'POST /v1/admin/users/search': () => ({ items: [NINA] }) });
    const { user, dialog, press } = await opened(api);
    // Nothing of theirs to choose before somebody is.
    expect(within(dialog).queryByRole('checkbox')).toBeNull();
    await press();
    expect(await within(dialog).findByText('Choose somebody.')).toBeTruthy();
    expect(within(dialog).getByText('Required.')).toBeTruthy();
    expect(api.of('POST /v1/admin/device-bans')).toHaveLength(0);
    await user.type(within(dialog).getByLabelText('Who?'), 'Nin');
    await user.click(await within(dialog).findByRole('button', { name: 'Nina' }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'Google account' }));
    await user.click(within(dialog).getByRole('radio', { name: '30 days' }));
    await user.type(within(dialog).getByLabelText('Why?'), 'Ban evasion');
    await press();
    await waitFor(() => expect(api.of('POST /v1/admin/device-bans')).toHaveLength(1));
    const body = api.of('POST /v1/admin/device-bans')[0]?.body as Record<string, unknown>;
    expect(body).toMatchObject({ from: 'user', user: NINA.id, kinds: ['device', 'phone'], reason: 'Ban evasion' });
    const days = (Date.parse(String(body['expiresAt'])) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThanOrEqual(30);
    expect(await screen.findByText('Blocked.')).toBeTruthy();
  });

  it('shows whom a typed ID names before anything of theirs is blocked, and blocks nobody it does not name', async () => {
    signInAs(peopleWriter);
    const api = bansApi({ [`GET /v1/admin/users/${SARA}`]: () => detail(), 'GET /v1/admin/users/nobodyaaaaaaa': () => problem(404, 'not_found') });
    const { user, dialog, press } = await opened(api);
    await user.type(within(dialog).getByLabelText('Why?'), 'Ban evasion');
    await user.type(within(dialog).getByLabelText('Who?'), 'nobodyaaaaaaa');
    expect(await within(dialog).findByText('Nobody has this ID.')).toBeTruthy();
    await press();
    expect(api.of('POST /v1/admin/device-bans')).toHaveLength(0);
    await user.clear(within(dialog).getByLabelText('Who?'));
    await user.type(within(dialog).getByLabelText('Who?'), SARA);
    expect(await within(dialog).findByText('Sara Ahmadi')).toBeTruthy();
    await press();
    await waitFor(() => expect(api.of('POST /v1/admin/device-bans')).toHaveLength(1));
    // For good, and all three, unless something else is chosen.
    expect(api.of('POST /v1/admin/device-bans')[0]?.body).toEqual({ from: 'user', user: SARA, kinds: ['device', 'phone', 'google'], reason: 'Ban evasion' });
  });

  it('shows the API’s refusals at their fields, and keeps what was written', async () => {
    let answer: unknown = problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '/phone', code: 'phone_invalid', message: 'x' }] });
    const api = bansApi({ 'POST /v1/admin/device-bans': () => answer });
    const { user, dialog, press } = await opened(api);
    await user.click(within(dialog).getByRole('radio', { name: 'A number alone' }));
    await user.type(within(dialog).getByLabelText('Why?'), 'Reported many times');
    // Without its country code it is refused here, before anything is sent.
    await user.type(within(dialog).getByLabelText('Phone number'), '0532 123 45 67');
    await press();
    expect(await within(dialog).findByText(PHONE_FORMAT)).toBeTruthy();
    expect(api.of('POST /v1/admin/device-bans')).toHaveLength(0);
    await user.clear(within(dialog).getByLabelText('Phone number'));
    await user.type(within(dialog).getByLabelText('Phone number'), '+98 21 1234');
    await press();
    await waitFor(() => expect(api.of('POST /v1/admin/device-bans')).toHaveLength(1));
    expect(await within(dialog).findByText(PHONE_FORMAT)).toBeTruthy();
    expect(within(dialog).getByLabelText<HTMLTextAreaElement>('Why?').value).toBe('Reported many times');

    answer = problem(404, 'not_found');
    await user.click(within(dialog).getByRole('radio', { name: 'Of a person' }));
    await user.type(within(dialog).getByLabelText('Who?'), 'usernobodyaaa');
    await press();
    expect(await within(dialog).findByText('No such person.')).toBeTruthy();
    answer = problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '/kinds', code: 'nothing_to_ban', message: 'x' }] });
    await press();
    expect(await within(dialog).findByText('This person has none of these.')).toBeTruthy();
    for (const kind of ['Phone', 'Phone number', 'Google account']) await user.click(within(dialog).getByRole('checkbox', { name: kind }));
    await press();
    expect(await within(dialog).findByText('Choose at least one.')).toBeTruthy();
    expect(api.of('POST /v1/admin/device-bans')).toHaveLength(3);
  });

  it('takes the last day in the Persian calendar and shows it in full', async () => {
    const user = userEvent.setup();
    renderPanel('/moderation/device-bans', bansApi(), { locale: 'fa' });
    await user.click(await screen.findByRole('button', { name: 'مسدود کردن شماره یا گوشی' }));
    const dialog = await screen.findByRole('dialog', { name: 'مسدود کردن شماره یا گوشی' });
    await user.click(within(dialog).getByRole('radio', { name: 'تاریخ دلخواه' }));
    await user.type(within(dialog).getByLabelText('تا چه روزی'), '۱۴۰۶/۰۱/۰۱');
    expect(await within(dialog).findByText('یکشنبه، ۱ فروردین ۱۴۰۶')).toBeTruthy();
  });
});

describe('its words', () => {
  it('reads as sentences in Persian', async () => {
    renderPanel('/moderation/device-bans', bansApi(), { locale: 'fa' });
    expect(await screen.findByRole('heading', { level: 1, name: 'شماره‌ها و گوشی‌های مسدود' })).toBeTruthy();
    await screen.findAllByRole('button', { name: 'باز کن' });
    const text = screen.getAllByRole('listitem').map((item) => item.textContent ?? '');
    expect(text.some((row) => row.includes('گوشی و شماره‌ی تلفن Nina مسدود است.'))).toBe(true);
    expect(text.some((row) => row.includes('یک شماره‌ی تلفن مسدود بود.'))).toBe(true);
    expect(text.some((row) => row.includes('هنگام ثبت‌نام زیر ۱۸ سال بود'))).toBe(true);
  });

  it('is in Turkish too', async () => {
    renderPanel('/moderation/device-bans', bansApi(), { locale: 'tr' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Engellenen numaralar ve telefonlar' })).toBeTruthy();
    expect((await screen.findAllByRole('button', { name: 'Engeli kaldır' })).length).toBe(2);
  });
});
