import { screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { adminWith, fakeApi, menuLinks, pagesOfOpenPlace, renderPanel, resetPanel, signInAs } from './panel';
import { SEEDED_ROLES, signInRole } from './roles';
import { statsHandlers } from './statsFixtures';

/**
 * The dashboard area in the menu: Today, the first of the places, and the
 * Statistics with their two pages, for every seeded role (each holds
 * dashboard.read); and the first page of a role without it.
 */

beforeEach(() => {
  resetPanel();
});

const pagesApi = () => fakeApi({ ...statsHandlers, 'GET /v1/admin/controls': () => ({ items: [] }), 'GET /v1/admin/audit': () => ({ items: [], nextCursor: null }) });

describe('the dashboard area in the menu', () => {
  it.each(SEEDED_ROLES)('opens Today, first in the menu, for a %s at /', async (role) => {
    signInRole(role);
    renderPanel('/', pagesApi());
    // The page is called by the day it is.
    expect(await screen.findByRole('heading', { level: 1, name: new Intl.DateTimeFormat('en', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date()) })).toBeTruthy();
    expect((await menuLinks())[0]).toEqual(['Today', '/']);
    // A place of one page has no list under it.
    expect(await pagesOfOpenPlace()).toEqual([]);
  });

  it.each(SEEDED_ROLES)('gives a %s the statistics day by day, and today’s figures beside them', async (role) => {
    signInRole(role);
    renderPanel('/stats/now', pagesApi());
    expect(await screen.findByRole('heading', { level: 1, name: 'Right now' })).toBeTruthy();
    expect(await pagesOfOpenPlace()).toEqual([
      ['Day by day', '/stats'],
      ['Right now', '/stats/now'],
    ]);
  });

  it('hides both from a role without dashboard.read and opens its first page instead', async () => {
    signInAs(adminWith(['users.read']));
    const { router } = renderPanel('/', fakeApi({ 'GET /v1/admin/users': () => ({ items: [], nextCursor: null }) }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/users'));
    expect(await menuLinks()).toEqual([['People', '/users']]);
  });

  it('names them in Persian', async () => {
    signInRole('analyst');
    renderPanel('/stats', pagesApi(), { locale: 'fa' });
    expect((await menuLinks('بخش‌ها')).map(([name]) => name)).toEqual(expect.arrayContaining(['امروز', 'آمار']));
    expect((await pagesOfOpenPlace('بخش‌ها')).map(([name]) => name)).toEqual(['روز به روز', 'همین امروز']);
  });
});
