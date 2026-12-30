import { screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { placesOf } from '../src/lib/sections';
import { adminWith, fakeApi, menuLinks, pagesOfOpenPlace, renderPanel, resetPanel, signInAs } from './panel';
import { detail, fault, overview } from './crashFixtures';
import { pagesOf, signInRole as as } from './roles';
import { HOLDERS, ROLES, alerts, backups, health, news, partitions, queues, streams } from './systemFixtures';

/**
 * The system area in the menu: Jobs and health and the app's crashes at the
 * head of the technical place (`system.read`), Roles after Admins
 * (`admins.read`), among the seeded roles all held by the owner role alone;
 * `/system` opens the jobs page. Each address refuses the others without
 * asking the API.
 */

const api = () =>
  fakeApi({
    'GET /v1/admin/system/health': () => health(),
    'GET /v1/admin/system/queues': () => queues(),
    'GET /v1/admin/system/streams': () => streams(),
    'GET /v1/admin/system/partitions': () => partitions(),
    'GET /v1/admin/system/backups': () => backups(),
    'GET /v1/admin/system/alerts': () => alerts(),
    'GET /v1/admin/system/news': () => news(),
    'GET /v1/admin/system/crashes': () => ({ items: [fault()], nextCursor: null, overview: overview() }),
    'GET /v1/admin/system/crashes/7': () => detail(),
    'GET /v1/admin/roles': () => ({ items: ROLES }),
    'GET /v1/admin/roles/holders': () => HOLDERS,
  });

beforeEach(() => {
  resetPanel();
});

describe('the system area in the navigation', () => {
  it('gives the owner Jobs and health and the crashes first, and Roles after Admins', async () => {
    as('superadmin');
    renderPanel('/system/roles', api());
    expect(await screen.findByRole('heading', { level: 1, name: 'Roles' })).toBeTruthy();
    const pages = await pagesOfOpenPlace();
    expect(pages.slice(0, 2)).toEqual([
      ['Jobs and health', '/system/jobs'],
      ['Crashes', '/system/crashes'],
    ]);
    const admins = pages.findIndex(([, href]) => href === '/system/admins');
    expect(pages[admins + 1]).toEqual(['Roles', '/system/roles']);
  });

  it('opens the jobs page at /system', async () => {
    as('superadmin');
    const { router } = renderPanel('/system', api());
    expect(await screen.findByRole('heading', { level: 1, name: 'Jobs and health' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/system/jobs');
  });

  it.each(['admin', 'moderator', 'support', 'finance', 'marketing', 'analyst'])('hides them from a %s and refuses their addresses', async (role) => {
    as(role);
    const fake = api();
    for (const address of ['/system/crashes', '/system/crashes/7']) {
      const view = renderPanel(address, fake);
      expect(await screen.findByText('No access'), address).toBeTruthy();
      view.unmount();
    }
    renderPanel('/system/jobs', fake);
    expect(await screen.findByText('No access')).toBeTruthy();
    expect(pagesOf(role)).not.toContain('/system/jobs');
    expect(pagesOf(role)).not.toContain('/system/crashes');
    expect(pagesOf(role)).not.toContain('/system/roles');
    expect(fake.calls.filter((call) => call.path.startsWith('/v1/admin/system/crashes'))).toHaveLength(0);
    await waitFor(() => expect(fake.of('GET /v1/admin/system/health')).toHaveLength(0));
    expect(fake.of('GET /v1/admin/system/queues')).toHaveLength(0);
    expect(fake.of('GET /v1/admin/system/backups')).toHaveLength(0);
  });

  it('opens Roles alone to an admin holding admins.read, and Jobs and health and Crashes alone with system.read', async () => {
    signInAs(adminWith(['admins.read'], ['ops']));
    const fake = api();
    const view = renderPanel('/system/jobs', fake);
    expect(await screen.findByText('No access')).toBeTruthy();
    // The technical place is there, and leads to the first page of it they may open.
    expect((await menuLinks()).map(([, href]) => href)).toEqual(['/system/admins']);
    view.unmount();
    const ops = adminWith(['system.read'], ['ops']);
    expect(placesOf(ops).flatMap((place) => place.sections.map((section) => section.path))).toEqual(['', 'system/jobs', 'system/crashes']);
    signInAs(ops);
    renderPanel('/system/roles', fake);
    expect(await screen.findByText('No access')).toBeTruthy();
    expect((await menuLinks()).map(([, href]) => href)).toEqual(['/system/jobs']);
    expect(fake.of('GET /v1/admin/roles/holders')).toHaveLength(0);
  });

  it('names them in Persian', async () => {
    as('superadmin');
    renderPanel('/system/jobs', api(), { locale: 'fa' });
    expect((await pagesOfOpenPlace('بخش‌ها')).map(([name]) => name)).toEqual(['سلامت سرور', 'خطاهای اپ', 'پیامک و سرویس‌ها', 'آدرس‌های سرور', 'همکارها', 'نقش‌ها و اجازه‌ها', 'کارهای همکارها', 'کلیدهای آزمایش']);
  });
});
