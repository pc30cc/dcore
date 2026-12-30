import { screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { announcementOf, announcementSummaryOf, campaignOf, deckOf, flagListOf, growthReader, settingsOf, summaryOf } from './growthFixtures';
import { page } from './moderationFixtures';
import { adminWith, fakeApi, pagesOfOpenPlace, renderPanel, resetPanel, signInAs } from './panel';
import { pagesOf, signInRole as as } from './roles';

/**
 * The growth area in the menu: Push campaigns and Announcements in the news
 * place for the roles holding `campaigns.read` (the owner, admin, marketing),
 * Deck in the control centre and Feature flags at the end of the technical
 * place for `config.read` (the owner, admin); each address refuses the other
 * roles without asking the API, and `/growth` opens the first page the role
 * may see. The audit log links a campaign's rows to it and a flag's or the
 * deck's to their pages.
 */

const api = () =>
  fakeApi({
    'GET /v1/admin/campaigns': () => ({ items: [summaryOf('8')], nextCursor: null }),
    'GET /v1/admin/campaigns/8': () => ({ campaign: campaignOf('8') }),
    'GET /v1/admin/campaign-settings': () => settingsOf(),
    'GET /v1/admin/announcements': () => ({ items: [announcementSummaryOf('8')], nextCursor: null }),
    'GET /v1/admin/announcements/8': () => ({ announcement: announcementOf('8') }),
    'GET /v1/admin/flags': () => flagListOf([]),
    'GET /v1/admin/deck': () => deckOf(),
    'GET /v1/admin/plans': () => ({ items: [], catalog: { flags: [], quotas: [] } }),
  });

const growthCalls = (fake: ReturnType<typeof api>) => fake.calls.filter((call) => /^\/v1\/admin\/(campaigns|campaign-settings|announcements|flags|deck)/.test(call.path));

beforeEach(() => {
  resetPanel();
});

describe('the growth area in the navigation', () => {
  it.each(['superadmin', 'admin'])('gives a %s the news, the deck in the control centre and the flags among the technical pages', async (role) => {
    as(role);
    const view = renderPanel('/growth/campaigns', api());
    expect(await screen.findByRole('heading', { level: 1, name: 'Push campaigns' })).toBeTruthy();
    expect(await pagesOfOpenPlace()).toEqual([
      ['Push campaigns', '/growth/campaigns'],
      ['Announcements', '/growth/announcements'],
    ]);
    view.unmount();
    const deck = renderPanel('/growth/deck', api());
    await screen.findByRole('heading', { level: 1, name: 'Deck' });
    const control = await pagesOfOpenPlace();
    const at = control.findIndex(([, href]) => href === '/growth/deck');
    expect(control.slice(at, at + 3)).toEqual([
      ['Deck', '/growth/deck'],
      ['Referrals', '/growth/referrals'],
      ['Social mode', '/growth/social'],
    ]);
    deck.unmount();
    renderPanel('/growth/flags', api());
    await screen.findByRole('heading', { level: 1, name: 'Feature flags' });
    expect((await pagesOfOpenPlace()).at(-1)).toEqual(['Feature flags', '/growth/flags']);
  });

  it('gives marketing the campaigns and the announcements only, and refuses the flags and the deck without asking the API', async () => {
    as('marketing');
    const fake = api();
    renderPanel('/growth/campaigns', fake);
    expect(await screen.findByRole('heading', { level: 1, name: 'Push campaigns' })).toBeTruthy();
    expect((await pagesOfOpenPlace()).map(([, href]) => href)).toEqual(['/growth/campaigns', '/growth/announcements']);
    expect(pagesOf('marketing')).not.toContain('/growth/flags');
    expect(pagesOf('marketing')).not.toContain('/growth/deck');
    for (const path of ['/growth/flags', '/growth/deck']) {
      resetPanel();
      as('marketing');
      renderPanel(path, fake);
      expect((await screen.findAllByText('No access')).length).toBeGreaterThan(0);
    }
    await waitFor(() => expect(fake.calls.filter((call) => call.path.startsWith('/v1/admin/flags') || call.path.startsWith('/v1/admin/deck'))).toHaveLength(0));
  });

  it.each(['moderator', 'support', 'finance', 'analyst'])('hides it from a %s and refuses its addresses without asking the API', async (role) => {
    const fake = api();
    for (const path of ['/growth', '/growth/campaigns', '/growth/campaigns/new', '/growth/campaigns/8', '/growth/announcements', '/growth/announcements/new', '/growth/announcements/8', '/growth/flags', '/growth/deck']) {
      resetPanel();
      as(role);
      renderPanel(path, fake);
      expect((await screen.findAllByText('No access')).length).toBeGreaterThan(0);
    }
    expect(pagesOf(role).filter((href) => href.startsWith('/growth'))).toEqual([]);
    await waitFor(() => expect(growthCalls(fake)).toHaveLength(0));
  });

  it('refuses a new campaign to a role that only reads them', async () => {
    signInAs(growthReader);
    const fake = api();
    renderPanel('/growth/campaigns/new', fake);
    expect((await screen.findAllByText('No access')).length).toBeGreaterThan(0);
  });

  it('opens the first page the role may see at /growth', async () => {
    as('marketing');
    const first = renderPanel('/growth', api());
    await waitFor(() => expect(first.router.state.location.pathname).toBe('/growth/campaigns'));
    first.unmount();
    resetPanel();
    signInAs(adminWith(['config.read'], ['custom']));
    const second = renderPanel('/growth', api());
    await waitFor(() => expect(second.router.state.location.pathname).toBe('/growth/flags'));
  });

  it('matches "new" before a campaign’s id', async () => {
    as('marketing');
    const fake = api();
    renderPanel('/growth/campaigns/new', fake);
    expect(await screen.findByRole('heading', { level: 1, name: 'New campaign' })).toBeTruthy();
    expect(fake.calls.filter((call) => call.path === '/v1/admin/campaigns/new')).toHaveLength(0);
  });

  it('matches "new" before an announcement’s id', async () => {
    as('marketing');
    const fake = api();
    renderPanel('/growth/announcements/new', fake);
    expect(await screen.findByRole('heading', { level: 1, name: 'New announcement' })).toBeTruthy();
    expect(fake.calls.filter((call) => call.path === '/v1/admin/announcements/new')).toHaveLength(0);
  });

  it('names it in Persian', async () => {
    as('admin');
    renderPanel('/growth/campaigns', api(), { locale: 'fa' });
    expect(await screen.findByRole('heading', { level: 1, name: 'اعلان به مردم' })).toBeTruthy();
    expect((await pagesOfOpenPlace('بخش‌ها')).map(([name]) => name)).toEqual(['اعلان به مردم', 'بنر و پیام داخل اپ']);
  });
});

describe('the audit log', () => {
  const rows = () =>
    page([
      { id: '4', at: '2026-11-29T10:00:00.000Z', admin: { id: '9', displayName: 'Staff Admin' }, action: 'campaign.schedule', targetType: 'campaign', targetRef: '8', ip: null, detail: { rev: 3 } },
      { id: '3', at: '2026-11-29T09:00:00.000Z', admin: { id: '9', displayName: 'Staff Admin' }, action: 'flag.update', targetType: 'feature_flag', targetRef: '41', ip: null, detail: { key: 'chat.voice_notes' } },
      { id: '2', at: '2026-11-29T08:00:00.000Z', admin: { id: '9', displayName: 'Staff Admin' }, action: 'config.update', targetType: 'config', targetRef: null, ip: null, detail: { key: 'deck.weights', before: {}, after: {} } },
      { id: '1', at: '2026-11-29T07:00:00.000Z', admin: { id: '9', displayName: 'Staff Admin' }, action: 'config.update', targetType: 'config', targetRef: null, ip: null, detail: { key: 'campaigns.settings', before: {}, after: {} } },
    ]);
  const auditApi = () => fakeApi({ 'GET /v1/admin/audit': rows, 'GET /v1/admin/audit/admins': () => ({ items: [] }) });

  it('links a campaign’s rows to it, a flag’s to the flags by its key, and the settings to their pages', async () => {
    signInAs(adminWith(['audit.read', 'campaigns.read', 'config.read'], ['custom']));
    renderPanel('/system/audit', auditApi());
    const campaign = await screen.findByRole('link', { name: '8' });
    expect(campaign.getAttribute('href')).toBe('/growth/campaigns/8');
    expect(within(campaign.closest('tr')!).getByText('Campaign scheduled')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'chat.voice_notes' }).getAttribute('href')).toBe('/growth/flags');
    expect(screen.getByRole('link', { name: 'deck.weights' }).getAttribute('href')).toBe('/growth/deck');
    expect(screen.getByRole('link', { name: 'campaigns.settings' }).getAttribute('href')).toBe('/growth/campaigns');
  });

  it('shows the names alone to an auditor who reads neither', async () => {
    signInAs(adminWith(['audit.read'], ['custom']));
    renderPanel('/system/audit', auditApi());
    expect(await screen.findByText('chat.voice_notes')).toBeTruthy();
    expect(screen.queryByRole('link', { name: '8' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'chat.voice_notes' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'deck.weights' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'campaigns.settings' })).toBeNull();
  });
});
