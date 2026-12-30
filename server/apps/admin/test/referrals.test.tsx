import type { AdminReferralSettings, AdminReferralStats, AdminUserReferral } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { marketer, VERSION } from './growthFixtures';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, type Handler } from './panel';
import { personApi, readOnlyAdmin, SARA } from './userFixtures';

/**
 * `/growth/referrals`: the settings (a save sends every value with the
 * version read; a refusal lands at its field; a change meanwhile reloads;
 * face verification offered only while the face check is on; read-only without
 * `campaigns.write`), the counts of the last days with the top inviters
 * (linked to their pages for a reader of people only), the area's
 * navigation, and a person's invites on their page.
 */

beforeEach(() => {
  resetPanel();
  signInAs(marketer);
});

function settingsOf(overrides: Partial<AdminReferralSettings> = {}): AdminReferralSettings {
  return {
    version: VERSION,
    enabled: false,
    qualify: 'approved',
    inviterReward: { item: 'boost', quantity: 1 },
    inviteeReward: { item: 'boost', quantity: 1 },
    capPer30Days: 10,
    claimDays: 7,
    pendingDays: 30,
    verificationAvailable: false,
    ...overrides,
  };
}

const zero = { self: 0, same_device: 0, inviter_inactive: 0, cap_reached: 0, invitee_left: 0, inviter_hidden: 0 };
const MINA_REF = { id: 'minaaaaaaaaaa', name: 'Mina', status: 'active' as const };

function statsOf(from: string, to: string): AdminReferralStats {
  return {
    from,
    to,
    days: [
      { day: from, claimed: 1, rewarded: 0, refused: zero, expired: 0 },
      { day: to, claimed: 4, rewarded: 2, refused: { ...zero, same_device: 1, cap_reached: 1 }, expired: 3 },
    ],
    totals: { claimed: 5, rewarded: 2, refused: { ...zero, same_device: 1, cap_reached: 1 }, expired: 3 },
    topInviters: [{ user: MINA_REF, invited: 4, rewarded: 2 }],
  };
}

function api(handlers: Record<string, Handler> = {}) {
  return fakeApi({
    'GET /v1/admin/referrals/settings': () => settingsOf(),
    'GET /v1/admin/referrals/stats': (call) => statsOf(call.query.from!, call.query.to!),
    ...handlers,
  });
}

const save = () => screen.getByRole('button', { name: 'Save changes' });
const field = (name: string) => screen.getByRole<HTMLInputElement>('textbox', { name });

describe('the referral settings', () => {
  it('shows the settings and saves every value with the version read', async () => {
    const fake = api({ 'PUT /v1/admin/referrals/settings': (call) => settingsOf({ ...(call.body as object), version: 'ccccccccccccccccccccc3' }) });
    const user = userEvent.setup();
    renderPanel('/growth/referrals', fake);
    expect(await screen.findByRole('heading', { level: 1, name: 'Referrals' })).toBeTruthy();
    expect((await screen.findByRole<HTMLInputElement>('textbox', { name: 'Rewards per inviter in 30 days' })).value).toBe('10');
    expect((save() as HTMLButtonElement).disabled).toBe(true);

    await user.click(screen.getByRole('switch', { name: 'Invites on' }));
    await user.selectOptions(screen.getAllByRole('combobox', { name: 'Item' })[0]!, 'superlike');
    const quantity = screen.getAllByRole<HTMLInputElement>('textbox', { name: 'Quantity' })[1]!;
    await user.clear(quantity);
    await user.type(quantity, '3');
    await user.clear(field('Days to claim a code'));
    await user.type(field('Days to claim a code'), '14');
    await user.click(save());
    await waitFor(() => expect(fake.of('PUT /v1/admin/referrals/settings')).toHaveLength(1));
    expect(fake.of('PUT /v1/admin/referrals/settings')[0]!.body).toEqual({
      baseVersion: VERSION,
      enabled: true,
      qualify: 'approved',
      inviterReward: { item: 'superlike', quantity: 1 },
      inviteeReward: { item: 'boost', quantity: 3 },
      capPer30Days: 10,
      claimDays: 14,
      pendingDays: 30,
    });
    expect(await screen.findByText('Referral settings saved.')).toBeTruthy();
  });

  it('checks the bounds before asking, and places a refusal of the server at its field', async () => {
    const fake = api({ 'PUT /v1/admin/referrals/settings': () => problem(422, 'validation_failed', { errors: [{ pointer: '/pendingDays', code: 'too_big', message: 'too big' }] }) });
    const user = userEvent.setup();
    renderPanel('/growth/referrals', fake);
    const cap = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Rewards per inviter in 30 days' });
    await user.clear(cap);
    await user.type(cap, '500');
    await user.click(save());
    expect(await screen.findByText('Use a number from 1 to 100.')).toBeTruthy();
    expect(fake.of('PUT /v1/admin/referrals/settings')).toHaveLength(0);
    await user.clear(cap);
    await user.type(cap, '20');
    await user.click(save());
    expect(await screen.findByText('Use a number from 1 to 90.')).toBeTruthy();
    expect(field('Days a claim waits').getAttribute('aria-invalid')).toBe('true');
  });

  it('offers face verification only while the face check is on, and says where it is turned on', async () => {
    renderPanel('/growth/referrals', api());
    const qualify = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'An invited account qualifies when' });
    const verified = within(qualify).getByRole<HTMLOptionElement>('option', { name: 'Its face is verified' });
    expect(verified.disabled).toBe(true);
    expect(screen.getByText('The face check is off. Turn it on in the app settings first.')).toBeTruthy();
  });

  it('reloads settings saved meanwhile', async () => {
    let version = VERSION;
    const fake = api({
      'GET /v1/admin/referrals/settings': () => settingsOf({ version, claimDays: version === VERSION ? 7 : 5 }),
      'PUT /v1/admin/referrals/settings': () => {
        version = 'ddddddddddddddddddddd4';
        return problem(409, 'conflict', { reason: 'settings_changed' });
      },
    });
    const user = userEvent.setup();
    renderPanel('/growth/referrals', fake);
    const days = await screen.findByRole('textbox', { name: 'Days to claim a code' });
    await user.clear(days);
    await user.type(days, '3');
    await user.click(save());
    expect(await screen.findByText('Someone else saved these settings. The page shows theirs now.')).toBeTruthy();
    await waitFor(() => expect(field('Days to claim a code').value).toBe('5'));
  });

  it('is read-only without campaigns.write', async () => {
    signInAs(adminWith(['campaigns.read'], ['custom']));
    renderPanel('/growth/referrals', api());
    expect(await screen.findByText('Read only')).toBeTruthy();
    expect((await screen.findByRole('textbox', { name: 'Days to claim a code' })).matches(':disabled')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
  });
});

describe('the referral counts', () => {
  it('shows each day and the totals, newest first, by reason, and the top inviters without a link for a reader of the growth pages alone', async () => {
    const fake = api();
    renderPanel('/growth/referrals', fake);
    const total = await screen.findByText('Total (2 refused)');
    const cells = within(total.closest('tr')!).getAllByRole('cell').map((cell) => cell.textContent);
    expect(cells).toEqual(['Total (2 refused)', '5', '2', '1', '0', '1', '0', '0', '3']);
    const query = fake.of('GET /v1/admin/referrals/stats')[0]!.query;
    expect(Date.parse(`${query.to}T00:00:00Z`) - Date.parse(`${query.from}T00:00:00Z`)).toBe(29 * 86_400_000);
    expect(screen.getByText('Mina')).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Mina/ })).toBeNull();
  });

  it('asks for the range chosen', async () => {
    const fake = api();
    const user = userEvent.setup();
    renderPanel('/growth/referrals', fake);
    await screen.findByText('Total (2 refused)');
    await user.click(screen.getByRole('radio', { name: '7 days' }));
    const span = () => {
      const query = fake.of('GET /v1/admin/referrals/stats').at(-1)!.query;
      return Date.parse(`${query.to}T00:00:00Z`) - Date.parse(`${query.from}T00:00:00Z`);
    };
    await waitFor(() => expect(span()).toBe(6 * 86_400_000));
  });

  it('links an inviter to their page for a reader of people', async () => {
    signInAs(adminWith(['campaigns.read', 'users.read'], ['custom']));
    renderPanel('/growth/referrals', api());
    const link = await screen.findByRole('link', { name: /Mina/ });
    expect(link.getAttribute('href')).toBe('/users/minaaaaaaaaaa');
  });
});

describe('the referrals in the navigation', () => {
  it('is a growth page for a reader of the growth pages, and no page for support', async () => {
    renderPanel('/growth/referrals', api());
    await screen.findByRole('heading', { level: 1, name: 'Referrals' });
    const nav = screen.getAllByRole('navigation', { name: 'Sections' })[0]!;
    expect(within(nav).getByRole('link', { name: 'Referrals' }).getAttribute('href')).toBe('/growth/referrals');

    resetPanel();
    signInAs(readOnlyAdmin);
    const fake = api();
    renderPanel('/growth/referrals', fake);
    expect((await screen.findAllByText('No access')).length).toBeGreaterThan(0);
    expect(fake.calls.filter((call) => call.path.startsWith('/v1/admin/referrals'))).toHaveLength(0);
  });

  it('names it in Persian', async () => {
    renderPanel('/growth/referrals', api(), { locale: 'fa' });
    expect(await screen.findByRole('heading', { level: 1, name: 'دعوت از دوستان' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: '۷ روز' })).toBeTruthy();
  });
});

describe('a person’s invites on their page', () => {
  const referral = (overrides: Partial<AdminUserReferral> = {}): AdminUserReferral => ({
    code: 'K7M2Q9XR',
    invitedBy: { user: MINA_REF, status: 'refused', refuseReason: 'cap_reached', claimedAt: '2026-11-20T10:00:00.000Z', decidedAt: '2026-11-22T10:00:00.000Z' },
    invited: 6,
    rewarded: 4,
    ...overrides,
  });
  const userApi = (handlers: Record<string, Handler> = {}) => personApi({ [`GET /v1/admin/users/${SARA}/referral`]: () => referral(), ...handlers });

  it('shows the code, who invited them and how it stands, and how many they invited', async () => {
    signInAs(adminWith(['users.read', 'campaigns.read'], ['custom']));
    renderPanel(`/users/${SARA}`, userApi());
    expect(await screen.findByText('K7M2Q9XR')).toBeTruthy();
    const card = screen.getByRole('heading', { name: 'Invites' }).closest('section')!;
    expect(within(card).getByText('Mina')).toBeTruthy();
    expect(within(card).getByText('Refused')).toBeTruthy();
    expect(within(card).getByText('Cap reached')).toBeTruthy();
    expect(within(card).getByText('6')).toBeTruthy();
    expect(within(card).getByText('4')).toBeTruthy();
  });

  it('says only that a claim was refused when the API gives no reason', async () => {
    signInAs(adminWith(['users.read', 'campaigns.read'], ['custom']));
    const invitedBy = { ...referral().invitedBy!, refuseReason: null };
    renderPanel(`/users/${SARA}`, userApi({ [`GET /v1/admin/users/${SARA}/referral`]: () => referral({ invitedBy }) }));
    const card = (await screen.findByRole('heading', { name: 'Invites' })).closest('section')!;
    const status = await within(card).findByText('Refused');
    expect(status.closest('dd')!.textContent).toMatch(/^Mina.*Refused.{0,3}Claimed/);
  });

  it('has no card for a person who never opened their invite and claimed no code', async () => {
    signInAs(adminWith(['users.read', 'campaigns.read'], ['custom']));
    const fake = userApi({ [`GET /v1/admin/users/${SARA}/referral`]: () => referral({ code: null, invitedBy: null, invited: 0, rewarded: 0 }) });
    renderPanel(`/users/${SARA}`, fake);
    await screen.findByRole('heading', { name: 'About them' });
    await waitFor(() => expect(fake.of(`GET /v1/admin/users/${SARA}/referral`).length).toBeGreaterThan(0));
    expect(screen.queryByRole('heading', { name: 'Invites' })).toBeNull();
  });

  it('says that the invites could not be read, instead of looking like there are none', async () => {
    signInAs(adminWith(['users.read', 'campaigns.read'], ['custom']));
    renderPanel(`/users/${SARA}`, userApi({ [`GET /v1/admin/users/${SARA}/referral`]: () => problem(500, 'internal') }));
    const card = (await screen.findByRole('heading', { name: 'Invites' }, { timeout: 8_000 })).closest('section')!;
    expect(within(card).getByRole('button', { name: 'Try again' })).toBeTruthy();
  }, 15_000);

  it('is not shown, nor asked for, without the growth pages’ permission', async () => {
    signInAs(readOnlyAdmin);
    const fake = userApi();
    renderPanel(`/users/${SARA}`, fake);
    await screen.findByRole('heading', { name: 'About them' });
    expect(screen.queryByRole('heading', { name: 'Invites' })).toBeNull();
    expect(fake.of(`GET /v1/admin/users/${SARA}/referral`)).toHaveLength(0);
  });
});
