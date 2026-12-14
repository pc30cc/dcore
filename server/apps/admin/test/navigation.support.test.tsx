import { expandGrants } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { page } from './moderationFixtures';
import { adminWith, fakeApi, renderPanel, resetPanel, signInAs } from './panel';
import { detailOf, settingsOf, summaryOf } from './supportFixtures';
import { detail, SARA } from './userFixtures';

/**
 * The support area in the navigation: Support in the Operations group for
 * the roles holding `support.read` (the owner, admin, support), without the
 * "Soon" placeholder; its three addresses refuse the other roles without
 * asking the API. The person's page gains a Support tab, and the audit log
 * links a request's rows to it.
 */

const SEEDED_GRANTS: Readonly<Record<string, readonly string[]>> = {
  superadmin: ['*'],
  admin: ['users.*', 'moderation.*', 'reports.*', 'appeals.*', 'content.*', 'billing.read', 'config.*', 'campaigns.*', 'support.*', 'dashboard.read', 'audit.read', 'billing.catalog', 'users.chats', 'users.bulk', 'dashboard.revenue'],
  moderator: ['users.read', 'moderation.*', 'reports.*', 'appeals.*', 'dashboard.read', 'users.warn', 'users.suspend', 'users.ban', 'users.shadowban', 'users.lift', 'users.revoke_sessions'],
  support: ['users.read', 'support.*', 'dashboard.read'],
  finance: ['users.read', 'billing.*', 'dashboard.read', 'dashboard.revenue'],
  marketing: ['campaigns.*', 'content.read', 'dashboard.read'],
  analyst: ['dashboard.read', 'dashboard.revenue'],
};

const as = (role: string) => signInAs(adminWith(expandGrants(SEEDED_GRANTS[role]!), [role]));

const api = () =>
  fakeApi({
    'GET /v1/admin/tickets': () => page([summaryOf('12')]),
    'GET /v1/admin/tickets/12': () => detailOf('12'),
    'GET /v1/admin/support/tags': () => ({ items: [] }),
    'GET /v1/admin/support/settings': () => settingsOf(),
    'GET /v1/admin/support/replies': () => ({ items: [] }),
    'GET /v1/admin/support/agents': () => ({ items: [] }),
    'GET /v1/admin/stats/live': () => ({}),
    [`GET /v1/admin/users/${SARA}`]: () => detail(),
    [`GET /v1/admin/users/${SARA}/tickets`]: () => page([summaryOf('12'), summaryOf('13', { subject: null, category: 'safety', status: 'answered', dueAt: undefined })]),
  });

const links = () =>
  within(screen.getAllByRole('navigation', { name: 'Sections' })[0]!)
    .getAllByRole('link')
    .map((link) => [link.textContent?.trim(), link.getAttribute('href')] as const);

beforeEach(() => {
  resetPanel();
});

describe('the support area in the navigation', () => {
  it.each(['superadmin', 'admin', 'support'])('gives a %s the inbox, without the placeholder', async (role) => {
    as(role);
    renderPanel('/support', api());
    expect(await screen.findByRole('heading', { level: 1, name: 'Support' })).toBeTruthy();
    const support = links().find(([, href]) => href === '/support');
    // The built page: the link carries its name alone, no "Soon".
    expect(support?.[0]).toBe('Support');
  });

  it.each(['moderator', 'finance', 'marketing', 'analyst'])('hides it from a %s and refuses its addresses without asking the API', async (role) => {
    as(role);
    const fake = api();
    for (const path of ['/support', '/support/settings', '/support/12']) {
      resetPanel();
      as(role);
      renderPanel(path, fake);
      expect((await screen.findAllByText('No access')).length).toBeGreaterThan(0);
      expect(links().map(([, href]) => href)).not.toContain('/support');
    }
    await waitFor(() => expect(fake.calls.filter((call) => call.path.startsWith('/v1/admin/tickets') || call.path.startsWith('/v1/admin/support'))).toHaveLength(0));
  });

  it('matches the settings before a request number', async () => {
    as('support');
    renderPanel('/support/settings', api());
    expect(await screen.findByRole('heading', { level: 1, name: 'Support settings' })).toBeTruthy();
  });

  it('names it in Persian', async () => {
    as('support');
    renderPanel('/support', api(), { locale: 'fa' });
    expect(await screen.findByRole('heading', { level: 1, name: 'پشتیبانی' })).toBeTruthy();
    const nav = (await screen.findAllByRole('navigation', { name: 'بخش‌ها' }))[0]!;
    expect(within(nav).getByText('پشتیبانی')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'در انتظار پاسخ' })).toBeTruthy();
  });
});

describe('the person’s Support tab', () => {
  it('lists their requests for a reader of support, each opening its page', async () => {
    as('support');
    const fake = api();
    const user = userEvent.setup();
    const { router } = renderPanel(`/users/${SARA}`, fake);
    await user.click(await screen.findByRole('tab', { name: 'Support' }));
    expect(router.state.location.search).toBe('?tab=support');
    const link = await screen.findByRole('link', { name: 'Charged twice' });
    expect(link.getAttribute('href')).toBe('/support/12');
    expect(screen.getAllByText('Safety').length).toBeGreaterThan(0);
    expect(fake.of(`GET /v1/admin/users/${SARA}/tickets`)[0]!.query).toMatchObject({ limit: '20' });
  });

  it('says when there are none', async () => {
    as('support');
    const fake = fakeApi({ [`GET /v1/admin/users/${SARA}`]: () => detail(), [`GET /v1/admin/users/${SARA}/tickets`]: () => page([]) });
    renderPanel(`/users/${SARA}?tab=support`, fake);
    expect(await screen.findByText('No support requests.')).toBeTruthy();
  });

  it('is not offered without support.read', async () => {
    as('moderator');
    renderPanel(`/users/${SARA}?tab=support`, api());
    expect(await screen.findByRole('tab', { name: 'Profile' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Support' })).toBeNull();
  });
});

describe('the audit log', () => {
  const rows = () =>
    page([
      { id: '3', at: '2026-11-29T09:00:00.000Z', admin: { id: '9', displayName: 'Staff Admin' }, action: 'ticket.reply', targetType: 'ticket', targetRef: '12', ip: null, detail: { messageId: '900', chars: 31 } },
      { id: '2', at: '2026-11-29T08:00:00.000Z', admin: { id: '9', displayName: 'Staff Admin' }, action: 'support_tag.create', targetType: 'support_tag', targetRef: '4', ip: null, detail: null },
      { id: '1', at: '2026-11-29T07:00:00.000Z', admin: { id: '9', displayName: 'Staff Admin' }, action: 'support_reply.delete', targetType: 'support_reply', targetRef: '501', ip: null, detail: null },
    ]);

  it('links a request’s rows to it and the saved replies’ and tags’ rows to the settings, for a reader of support', async () => {
    signInAs(adminWith(['audit.read', 'support.read'], ['custom']));
    renderPanel('/system/audit', fakeApi({ 'GET /v1/admin/audit': rows, 'GET /v1/admin/audit/admins': () => ({ items: [] }) }));
    const request = await screen.findByRole('link', { name: '12' });
    expect(request.getAttribute('href')).toBe('/support/12');
    expect(within(request.closest('tr')!).getByText('Replied to a request')).toBeTruthy();
    expect(screen.getByRole('link', { name: '4' }).getAttribute('href')).toBe('/support/settings');
    expect(screen.getByRole('link', { name: '501' }).getAttribute('href')).toBe('/support/settings');
  });

  it('links a save of the support settings to their page for a reader of support, and to nothing without it', async () => {
    const settingsRows = () =>
      page([{ id: '5', at: '2026-11-29T10:00:00.000Z', admin: { id: '9', displayName: 'Staff Admin' }, action: 'config.update', targetType: 'config', targetRef: null, ip: null, detail: { key: 'support.settings', before: {}, after: {} } }]);
    signInAs(adminWith(['audit.read', 'support.read'], ['custom']));
    const view = renderPanel('/system/audit', fakeApi({ 'GET /v1/admin/audit': settingsRows, 'GET /v1/admin/audit/admins': () => ({ items: [] }) }));
    expect((await screen.findByRole('link', { name: 'support.settings' })).getAttribute('href')).toBe('/support/settings');
    view.unmount();
    resetPanel();
    // Without support.read (config.read alone is not it): the key, no link.
    signInAs(adminWith(['audit.read', 'config.read'], ['custom']));
    renderPanel('/system/audit', fakeApi({ 'GET /v1/admin/audit': settingsRows, 'GET /v1/admin/audit/admins': () => ({ items: [] }) }));
    expect(await screen.findByText('support.settings')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'support.settings' })).toBeNull();
  });

  it('shows the ids alone to an auditor who does not read support', async () => {
    signInAs(adminWith(['audit.read'], ['custom']));
    renderPanel('/system/audit', fakeApi({ 'GET /v1/admin/audit': rows, 'GET /v1/admin/audit/admins': () => ({ items: [] }) }));
    expect(await screen.findByText('12')).toBeTruthy();
    expect(screen.queryByRole('link', { name: '12' })).toBeNull();
  });
});
