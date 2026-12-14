import { expandGrants } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { field, prompt } from './contentFixtures';
import { page } from './moderationFixtures';
import { adminWith, fakeApi, renderPanel, resetPanel, signInAs } from './panel';

/**
 * The content area in the navigation: Profile fields, Prompts and App texts
 * in the Product group after Appearance, and Collections and Help, for the roles
 * holding `content.read` (the owner, admin, marketing); `/content` opens the fields.
 * Each address refuses the others without asking the API.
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
    'GET /v1/admin/fields': () => ({ items: [field(1)] }),
    'GET /v1/admin/prompts': () => ({ items: [prompt(1)] }),
    'GET /v1/admin/i18n': () => page([]),
    'GET /v1/admin/stats/live': () => ({}),
  });

const links = () =>
  within(screen.getAllByRole('navigation', { name: 'Sections' })[0]!)
    .getAllByRole('link')
    .map((link) => [link.textContent?.trim(), link.getAttribute('href')] as const);

beforeEach(() => {
  resetPanel();
});

describe('the content area in the navigation', () => {
  it.each(['superadmin', 'admin', 'marketing'])('gives a %s the three pages after Appearance', async (role) => {
    as(role);
    renderPanel('/content/prompts', api());
    expect(await screen.findByRole('heading', { level: 1, name: 'Prompts' })).toBeTruthy();
    const all = links();
    const at = all.findIndex(([, href]) => href === '/content/fields');
    expect(all.slice(at, at + 3)).toEqual([
      ['Profile fields', '/content/fields'],
      ['Prompts', '/content/prompts'],
      ['App texts', '/content/i18n'],
    ]);
    // The placeholder is gone.
    expect(all.find(([, href]) => href === '/content')).toBeUndefined();
    // Explore's weekly collections, for content.read; the Explore tabs, a setting of the app, for config.read.
    expect(all).toContainEqual(['Collections', '/content/collections']);
    // The app's help page, for content.read.
    expect(all).toContainEqual(['Help', '/content/help']);
    expect(all.some(([, href]) => href === '/content/explore')).toBe(role !== 'marketing');
  });

  it('opens the fields at /content', async () => {
    as('superadmin');
    const { router } = renderPanel('/content', api());
    expect(await screen.findByRole('heading', { level: 1, name: 'Profile fields' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/content/fields');
  });

  it('gives marketing the pages read-only', async () => {
    as('marketing');
    renderPanel('/content/fields', api());
    expect(await screen.findByText('Education')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New field' })).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it.each(['moderator', 'support', 'finance', 'analyst'])('hides them from a %s and refuses their addresses', async (role) => {
    as(role);
    const fake = api();
    renderPanel('/content/i18n', fake);
    expect(await screen.findByText('No access')).toBeTruthy();
    const hrefs = links().map(([, href]) => href);
    for (const path of ['/content/fields', '/content/prompts', '/content/i18n', '/content/collections', '/content/help']) expect(hrefs).not.toContain(path);
    await waitFor(() => expect(fake.of('GET /v1/admin/i18n')).toHaveLength(0));
    expect(fake.of('GET /v1/admin/fields')).toHaveLength(0);
  });

  it('names them in Persian', async () => {
    as('superadmin');
    renderPanel('/content/fields', api(), { locale: 'fa' });
    const nav = (await screen.findAllByRole('navigation', { name: 'بخش‌ها' }))[0]!;
    for (const word of ['فیلدهای پروفایل', 'پرسش‌ها', 'متن‌های اپ']) expect(within(nav).getByText(word)).toBeTruthy();
  });
});
