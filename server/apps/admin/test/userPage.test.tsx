import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { adminWith, fakeApi, owner, plan, planList, problem, renderPanel, resetPanel, signInAs } from './panel';
import { ADMIN, action, detail, fullAdmin, moderatorAdmin, READ, readOnlyAdmin, SARA, summary } from './userFixtures';

beforeEach(() => {
  resetPanel();
  signInAs(moderatorAdmin);
});

function pageApi(extra: Record<string, () => unknown> = {}) {
  return fakeApi({
    [`GET /v1/admin/users/${SARA}`]: () => detail({ shadowbanned: true, heldNow: true, standing: [action('51')] }),
    [`GET /v1/admin/users/${SARA}/photos`]: () => ({
      items: [
        { id: '7', position: 0, status: 'approved', modFlags: [], hasFace: true, width: 1080, height: 1350, uploadedAt: '2026-11-20T10:00:00.000Z', decidedAt: null, decidedBy: null },
        { id: '8', position: 1, status: 'rejected', rejectReason: 'nudity', modFlags: ['nudity'], hasFace: true, width: 1080, height: 1350, uploadedAt: '2026-11-20T10:00:00.000Z', decidedAt: null, decidedBy: null },
      ],
    }),
    [`GET /v1/admin/users/${SARA}/moderation`]: () => ({
      items: [action('51'), action('50', { kind: 'shadowban', reason: 'spam', reasonText: 'Your account sent spam or unwanted promotion.', note: 'link farm', standing: false, revokedAt: '2026-11-22T09:00:00.000Z' })],
      nextCursor: null,
    }),
    ...extra,
  });
}

describe('the user page', () => {
  it('shows the header with the public id and every badge, the texts with their states, and the photos', async () => {
    const api = pageApi();
    renderPanel(`/users/${SARA}`, api);
    expect(await screen.findByRole('heading', { name: /Sara Ahmadi/ })).toBeTruthy();
    // The button's name carries the id itself, not only "Copy ID".
    expect(screen.getByRole('button', { name: `Copy ID ${SARA}` }).textContent).toContain(SARA);
    expect(screen.getByText('Shadowbanned')).toBeTruthy();
    expect(screen.getByText('Legal hold')).toBeTruthy();
    expect(screen.getByText('I like mountains')).toBeTruthy();
    expect(screen.getByText('Tea at sunrise')).toBeTruthy();
    expect(screen.getAllByText('Waiting').length).toBeGreaterThan(0);
    expect(await screen.findByText('Nudity or sexual')).toBeTruthy();
    // Only the open tab is read.
    expect(api.of(`GET /v1/admin/users/${SARA}/moderation`)).toHaveLength(0);
  });

  it('reads a tab when it is first opened, with its name in the URL', async () => {
    const api = pageApi();
    const user = userEvent.setup();
    const { router } = renderPanel(`/users/${SARA}`, api);
    await user.click(await screen.findByRole('tab', { name: 'Moderation' }));
    expect(await screen.findByText('link farm', { exact: false })).toBeTruthy();
    expect(screen.getAllByText('Shadowban').length).toBeGreaterThan(0);
    expect(router.state.location.search).toBe('?tab=moderation');
    expect(api.of(`GET /v1/admin/users/${SARA}/moderation`).length).toBeGreaterThan(0);
    expect(screen.queryByRole('tab', { name: 'Audit log' })).toBeNull();
  });

  it('shows the phone only to a role holding users.view_phone, on request, and keeps it out of the URL', async () => {
    renderPanel(`/users/${SARA}`, pageApi());
    await screen.findByRole('heading', { name: /Sara Ahmadi/ });
    expect(screen.queryByRole('button', { name: 'Show phone' })).toBeNull();
  });

  it('reveals the number through the audited route', async () => {
    signInAs(fullAdmin);
    const api = pageApi({ [`POST /v1/admin/users/${SARA}/reveal-phone`]: () => ({ phone: '+989121234567' }) });
    const user = userEvent.setup();
    const { router } = renderPanel(`/users/${SARA}`, api);
    await user.click(await screen.findByRole('button', { name: 'Show phone' }));
    expect(await screen.findByText('+989121234567')).toBeTruthy();
    expect(api.of(`POST /v1/admin/users/${SARA}/reveal-phone`)).toHaveLength(1);
    expect(router.state.location.search).not.toContain('989');
    expect(screen.getByRole('tab', { name: 'Audit log' })).toBeTruthy();
  });

  it('offers no write to a read-only role', async () => {
    signInAs(readOnlyAdmin);
    renderPanel(`/users/${SARA}`, pageApi());
    await screen.findByRole('heading', { name: /Sara Ahmadi/ });
    expect(screen.queryByRole('button', { name: 'Actions' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve texts' })).toBeNull();
    expect(screen.queryByRole('switch', { name: 'Test account' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Reports' })).toBeNull();
  });

  it('lets the owner make a test account after a question', async () => {
    signInAs({ ...owner, permissions: [...ADMIN, 'users.test_account'] });
    const api = pageApi({ [`POST /v1/admin/users/${SARA}/test-account`]: () => ({ user: detail({ test: true }), sideEffects: 'done' }) });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, api);
    await user.click(await screen.findByRole('switch', { name: 'Test account' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(api.of(`POST /v1/admin/users/${SARA}/test-account`)).toHaveLength(0);
    await user.click(within(confirm).getByRole('button', { name: 'Make test account' }));
    await waitFor(() => expect(api.of(`POST /v1/admin/users/${SARA}/test-account`)[0]?.body).toEqual({ test: true }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
  });

  it('is not the test switch of an admin who is not the owner', async () => {
    signInAs(adminWith([...ADMIN, 'users.test_account']));
    renderPanel(`/users/${SARA}`, pageApi());
    await screen.findByRole('heading', { name: /Sara Ahmadi/ });
    expect(screen.queryByRole('switch', { name: 'Test account' })).toBeNull();
  });

  it('speaks Persian, right to left', async () => {
    renderPanel(`/users/${SARA}`, pageApi(), { locale: 'fa' });
    expect(await screen.findByRole('heading', { name: /Sara Ahmadi/ })).toBeTruthy();
    expect(document.documentElement.dir).toBe('rtl');
    expect(screen.getByRole('tab', { name: 'نظارت' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'گزارش‌ها' })).toBeTruthy();
    expect(screen.getByText('پنهان‌شده (بی‌صدا)')).toBeTruthy();
    expect(screen.getByText('نگه‌داری قانونی')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'اقدام‌ها' })).toBeTruthy();
  });
});

describe('the user page: review fixes', () => {
  it('opens the profile, and reads nothing it may not, when the URL names a tab the role cannot open', async () => {
    signInAs(readOnlyAdmin);
    const api = pageApi();
    for (const tab of ['audit', 'reports']) {
      const { unmount } = renderPanel(`/users/${SARA}?tab=${tab}`, api);
      expect(await screen.findByText('I like mountains')).toBeTruthy();
      expect(screen.getByRole('tab', { name: 'Profile' }).getAttribute('aria-selected')).toBe('true');
      unmount();
    }
    expect(api.of(`GET /v1/admin/users/${SARA}/audit`)).toHaveLength(0);
    expect(api.of(`GET /v1/admin/users/${SARA}/reports`)).toHaveLength(0);
  });

  it('keeps the way back while the person loads, and names an unknown one without a retry', async () => {
    let answer: (value: unknown) => void = () => undefined;
    const slow = fakeApi({ [`GET /v1/admin/users/${SARA}`]: () => new Promise((resolve) => (answer = resolve)) });
    const { unmount } = renderPanel(`/users/${SARA}`, slow);
    expect(await within(screen.getByRole('main')).findByRole('link', { name: 'Users' })).toBeTruthy();
    answer(detail());
    expect(await screen.findByRole('heading', { name: /Sara Ahmadi/ })).toBeTruthy();
    unmount();
    renderPanel('/users/zzzzzzzzzzzzz', fakeApi({ 'GET /v1/admin/users/zzzzzzzzzzzzz': () => problem(404, 'not_found') }));
    expect(await screen.findByRole('heading', { name: 'No such person' })).toBeTruthy();
    expect(within(screen.getByRole('main')).getByRole('link', { name: 'Users' }).getAttribute('href')).toBe('/users');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('names the parts a text rejection took, and gives a sign-out no reason', async () => {
    const api = pageApi({
      [`GET /v1/admin/users/${SARA}/moderation`]: () => ({
        items: [
          action('62', { kind: 'sessions_revoked', reason: 'other', reasonText: '', note: null, standing: false }),
          action('61', { kind: 'text_rejected', reason: 'contact_details', note: 'about/job, prompt 1, prompt 3', standing: false }),
          action('60', { kind: 'text_rejected', reason: 'offensive', note: 'name', standing: false }),
          action('59', { kind: 'lift', reason: 'spam', reasonText: 'Lifted.', standing: false }),
        ],
        nextCursor: null,
      }),
    });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, api);
    await user.click(await screen.findByRole('tab', { name: 'Moderation' }));
    expect(await screen.findByText('Signed out everywhere')).toBeTruthy();
    expect(screen.queryByText('Other')).toBeNull();
    expect(screen.getByText('About and job')).toBeTruthy();
    expect(screen.getByText('Prompt 1')).toBeTruthy();
    expect(screen.getByText('Prompt 3')).toBeTruthy();
    expect(screen.getByText('Display name')).toBeTruthy();
    expect(screen.queryByText(/about\/job/)).toBeNull();
    expect(screen.queryByText('name')).toBeNull();
    // The lift's default text is no note.
    expect(screen.queryByText('Lifted.')).toBeNull();
  });

  it('shows no note line for a lift whose text was withheld from the caller', async () => {
    const api = pageApi({
      [`GET /v1/admin/users/${SARA}/moderation`]: () => ({
        items: [
          action('64', { kind: 'lift', reason: 'spam', reasonText: '', standing: false }),
          action('63', { kind: 'lift', reason: 'spam', reasonText: 'Reporter withdrew.', standing: false }),
        ],
        nextCursor: null,
      }),
    });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, api);
    await user.click(await screen.findByRole('tab', { name: 'Moderation' }));
    expect(await screen.findByText('Reporter withdrew.')).toBeTruthy();
    // One note line: the lift with a text; the one sent empty has none.
    expect(screen.getAllByText('Note:', { exact: false })).toHaveLength(1);
  });

  it('shows countries, languages and plans by their names', async () => {
    signInAs(adminWith([...ADMIN, 'billing.read']));
    const api = pageApi({
      [`GET /v1/admin/users/${SARA}`]: () => detail({ locale: 'tr-DE', country: 'DE' }),
      [`GET /v1/admin/users/${SARA}/purchases`]: () => ({
        subscriptions: [{ store: 'bazaar', plan: 'plus', status: 'renewing', startedAt: '2026-11-01T10:00:00.000Z', expiresAt: '2026-12-01T10:00:00.000Z', autoRenew: true }],
        items: [],
      }),
      'GET /v1/admin/plans': () => planList([plan('plus', { names: { en: 'Plus', fa: 'پلاس' } })]),
      [`GET /v1/admin/users/${SARA}/devices`]: () => ({
        items: [{ id: '5', platform: 'android', store: 'bazaar', appVersion: 120, integrity: 'unknown', locale: 'tr-DE', updatedAt: '2026-11-25T10:00:00.000Z', disabledAt: null, push: true, linked: [] }],
      }),
    });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, api);
    expect(await screen.findByText('Germany')).toBeTruthy();
    expect(screen.getByText('Turkish (Germany)')).toBeTruthy();
    await user.click(screen.getByRole('tab', { name: 'Purchases' }));
    expect(await screen.findByText('Plus')).toBeTruthy();
    expect(screen.getByText('plus')).toBeTruthy();
    // The subscription's state is the same soft pill with its dot as a purchase's.
    const state = screen.getByText('Renewing').closest('[data-slot="badge"]');
    expect(state?.querySelector('span[aria-hidden="true"]')).not.toBeNull();
    await user.click(screen.getByRole('tab', { name: 'Devices' }));
    expect(await screen.findByText('120')).toBeTruthy();
    expect(screen.getAllByText('Turkish (Germany)').length).toBeGreaterThan(0);
  });

  it('shows where the app was installed from and its campaign, as read-only lines', async () => {
    const value = (label: string) => screen.getByText(label, { selector: 'dt' }).nextElementSibling;
    renderPanel(`/users/${SARA}`, pageApi({ [`GET /v1/admin/users/${SARA}`]: () => detail({ installSource: 'bazaar', installCampaign: { source: 'site', name: 'spring_26' } }) }));
    await screen.findByText('Installed from', { selector: 'dt' });
    expect(value('Installed from')?.textContent).toBe('Cafe Bazaar');
    const campaign = value('Install campaign');
    expect(campaign?.textContent).toBe('site / — / spring_26');
    expect(campaign?.querySelector('[dir="ltr"]')).not.toBeNull();
    expect(campaign?.querySelector('button, input, a')).toBeNull();
    expect(value('Installed from')?.querySelector('button, input, a')).toBeNull();
  });

  it('shows an account without an install source as Unknown, and no campaign as a dash', async () => {
    renderPanel(`/users/${SARA}`, pageApi({ [`GET /v1/admin/users/${SARA}`]: () => detail({ installSource: null, installCampaign: null }) }));
    const label = await screen.findByText('Installed from', { selector: 'dt' });
    expect(label.nextElementSibling?.textContent).toBe('Unknown');
    expect(screen.getByText('Install campaign', { selector: 'dt' }).nextElementSibling?.textContent).toBe('—');
  });

  it('shows the plan key alone to a role that does not read billing, and reads no plans', async () => {
    signInAs(adminWith(READ, ['support']));
    const api = pageApi({
      [`GET /v1/admin/users/${SARA}/purchases`]: () => ({
        subscriptions: [{ store: 'play', plan: 'plus', status: 'renewing', startedAt: '2026-11-01T10:00:00.000Z', expiresAt: '2026-12-01T10:00:00.000Z', autoRenew: true }],
        items: [],
      }),
    });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, api);
    await user.click(await screen.findByRole('tab', { name: 'Purchases' }));
    expect(await screen.findByText('plus')).toBeTruthy();
    expect(api.of('GET /v1/admin/plans')).toHaveLength(0);
  });

  it('switches received and filed reports as tabs, with the arrow keys', async () => {
    const api = pageApi({ [`GET /v1/admin/users/${SARA}/reports`]: () => ({ items: [], nextCursor: null }) });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, api);
    await user.click(await screen.findByRole('tab', { name: 'Reports' }));
    const received = await screen.findByRole('tab', { name: 'Received' });
    expect(received.getAttribute('aria-selected')).toBe('true');
    received.focus();
    await user.keyboard('{ArrowRight}');
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Filed' }).getAttribute('aria-selected')).toBe('true'));
    await waitFor(() => expect(api.of(`GET /v1/admin/users/${SARA}/reports`).at(-1)?.query['side']).toBe('filed'));
    expect(new Set(api.of(`GET /v1/admin/users/${SARA}/reports`).map((c) => c.query['side']))).toEqual(new Set(['received', 'filed']));
  });

  it('isolates each string of an audit detail, so a Persian value keeps its direction', async () => {
    signInAs(fullAdmin);
    const api = pageApi({
      [`GET /v1/admin/users/${SARA}/audit`]: () => ({
        items: [{ id: '9', at: '2026-11-26T08:00:00.000Z', admin: { id: '3', displayName: 'Mina' }, action: 'user.warn', targetType: 'user', targetRef: null, user: SARA, ip: null, detail: { reasonText: 'پیام فرستاده شد.' } }],
        nextCursor: null,
      }),
    });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, api);
    await user.click(await screen.findByRole('tab', { name: 'Audit log' }));
    await user.click(await screen.findByRole('button', { name: 'Show details' }));
    const value = await screen.findByText('"پیام فرستاده شد."');
    expect(value.tagName).toBe('BDI');
  });

  it('writes the app version in Persian digits', async () => {
    const api = pageApi({
      [`GET /v1/admin/users/${SARA}/devices`]: () => ({
        items: [{ id: '5', platform: 'android', store: 'bazaar', appVersion: 120, integrity: 'unknown', locale: null, updatedAt: '2026-11-25T10:00:00.000Z', disabledAt: null, push: true, linked: [summary('ccccccccccccc')] }],
      }),
    });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, api, { locale: 'fa' });
    expect(await screen.findByText('ایران')).toBeTruthy();
    await user.click(await screen.findByRole('tab', { name: 'دستگاه‌ها' }));
    expect(await screen.findByText('۱۲۰')).toBeTruthy();
  });
});

describe('the user page’s sessions', () => {
  const session = (id: string, integrity: 'strong' | 'basic' | 'failed' | 'none' | null) => ({
    id,
    createdAt: '2026-11-20T10:00:00.000Z',
    refreshedAt: '2026-11-21T10:00:00.000Z',
    expiresAt: '2027-02-19T10:00:00.000Z',
    revokedAt: null,
    revokeReason: null,
    store: 'play',
    appVersion: 120,
    deviceId: '5',
    integrity,
  });

  it.each([
    ['en', 'Device check', ['Strong', 'Basic', 'Failed', 'Not checked', 'Not checked']],
    ['fa', 'بررسی دستگاه', ['قوی', 'پایه', 'ناموفق', 'بررسی\u200cنشده', 'بررسی\u200cنشده']],
    ['tr', 'Cihaz kontrolü', ['Güçlü', 'Temel', 'Başarısız', 'Kontrol edilmedi', 'Kontrol edilmedi']],
  ] as const)('shows each session’s device check (%s), a session without one as not checked', async (locale, column, words) => {
    const api = pageApi({
      [`GET /v1/admin/users/${SARA}/sessions`]: () => ({
        items: [session('15', 'strong'), session('14', 'basic'), session('13', 'failed'), session('12', 'none'), session('11', null)],
      }),
    });
    renderPanel(`/users/${SARA}?tab=sessions`, api, { locale });
    const header = await screen.findByRole('columnheader', { name: column });
    const table = header.closest('table');
    if (!table) throw new Error('no sessions table');
    const at = within(table).getAllByRole('columnheader').indexOf(header);
    const cells = within(table)
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('cell')[at]?.textContent);
    expect(cells).toEqual(words);
  });
});

describe('the user page’s purchases and wallet (revenue)', () => {
  const FINANCE = [...READ, 'billing.read', 'billing.write', 'billing.grant', 'billing.refund'] as const;
  const purchases = () => ({
    subscriptions: [],
    items: [{ id: '700', store: 'play', productId: 'sub.plus', basePlanId: 'm1', kind: 'subscription', state: 'active', quantity: 1, purchasedAt: '2026-11-20T10:00:00.000Z', expiresAt: '2026-12-20T10:00:00.000Z', orderId: 'GPA.1', isTest: false }],
  });
  const grants = () => ({
    items: [
      { id: '9', user: { id: SARA, name: 'Sara Ahmadi', status: 'active' }, plan: 'plus', startsAt: '2026-11-22T10:00:00.000Z', endsAt: '2026-12-22T10:00:00.000Z', state: 'active', reason: 'Outage', grantedBy: { id: '1', displayName: 'Leila' }, revokedAt: null, revokedBy: null, revokeReason: null },
    ],
    nextCursor: null,
  });
  const wallet = () => ({
    balances: [{ item: 'superlike', store: null, balance: 5 }],
    ledger: { items: [{ id: '3', at: '2026-11-25T10:00:00.000Z', item: 'superlike', store: null, delta: 5, balanceAfter: 5, reason: 'gift', admin: { id: '1', displayName: 'Leila' }, note: 'Bug report thanks' }], nextCursor: null },
  });

  it('links each purchase to its page, lists the plan days given and offers the gift buttons, by permission', async () => {
    signInAs(adminWith([...FINANCE]));
    const api = pageApi({
      [`GET /v1/admin/users/${SARA}/purchases`]: purchases,
      'GET /v1/admin/grants': grants,
      'GET /v1/admin/plans': () => planList([plan('plus')]),
    });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}?tab=purchases`, api);
    const link = await screen.findByRole('link', { name: 'sub.plus' });
    expect(link.getAttribute('href')).toBe('/revenue/purchases/700');
    // The state wears the purchases list's coloured dot.
    const state = within(link.closest('tr')!).getByText('Active');
    expect(state.closest('span')?.querySelector('.rounded-full')).toBeTruthy();
    const given = (await screen.findByRole('heading', { name: 'Plan days given' })).closest('section')!;
    expect((await within(given).findAllByText('Outage')).length).toBeGreaterThan(0);
    expect(within(given).getByRole('button', { name: 'End now' })).toBeTruthy();
    expect(api.of('GET /v1/admin/grants')[0]!.query).toMatchObject({ state: 'all', user: SARA });
    await user.click(within(given).getByRole('button', { name: 'Give plan days' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Give plan days to Sara Ahmadi')).toBeTruthy();
    expect(within(dialog).queryByRole('textbox', { name: 'Person ID' })).toBeNull();
  });

  it('shows plain purchases, no plan days and no buttons to a role without billing', async () => {
    signInAs(readOnlyAdmin);
    const api = pageApi({ [`GET /v1/admin/users/${SARA}/purchases`]: purchases });
    renderPanel(`/users/${SARA}?tab=purchases`, api);
    expect(await screen.findByText('sub.plus')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'sub.plus' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Plan days given' })).toBeNull();
    expect(api.of('GET /v1/admin/grants')).toHaveLength(0);
  });

  it('shows the admin’s note in the ledger and the "Adjust wallet" button to a gift giver', async () => {
    signInAs(adminWith([...READ, 'users.gift', 'billing.read']));
    const api = pageApi({ [`GET /v1/admin/users/${SARA}/wallet`]: wallet });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}?tab=wallet`, api);
    expect(await screen.findByText('Bug report thanks')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Adjust wallet' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Adjust the wallet of Sara Ahmadi')).toBeTruthy();
    // users.gift alone: gifts only.
    expect(within(dialog).queryByRole('radio', { name: 'Correction' })).toBeNull();
  });

  it('offers no wallet button to a reader', async () => {
    signInAs(readOnlyAdmin);
    renderPanel(`/users/${SARA}?tab=wallet`, pageApi({ [`GET /v1/admin/users/${SARA}/wallet`]: wallet }));
    expect(await screen.findByText('Bug report thanks')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Adjust wallet' })).toBeNull();
  });
});
