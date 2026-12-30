import { screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { fakeApi, pagesOfOpenPlace, planList, renderPanel, resetPanel } from './panel';
import { pagesOf, SEEDED_ROLES, signInRole } from './roles';

/**
 * The revenue area in the menu: Purchases and Gifts and corrections, after
 * the plans and the prices in the money place, for every seeded role that
 * reads billing (finance, admin, the owner); hidden from the others, and
 * their addresses refused to them.
 */

const READERS = ['superadmin', 'admin', 'finance'];

beforeEach(() => {
  resetPanel();
});

const api = () =>
  fakeApi({
    'GET /v1/admin/purchases': () => ({ items: [], nextCursor: null, connected: false, person: null }),
    'GET /v1/admin/grants': () => ({ items: [], nextCursor: null }),
    'GET /v1/admin/plans': () => planList([]),
    'GET /v1/admin/users': () => ({ items: [], nextCursor: null }),
  });

describe('the revenue area in the navigation', () => {
  it.each(READERS)('gives a %s Purchases and Gifts and corrections, after the prices', async (role) => {
    signInRole(role);
    renderPanel('/revenue/purchases', api());
    expect(await screen.findByRole('heading', { level: 1, name: 'Purchases' })).toBeTruthy();
    expect(await pagesOfOpenPlace()).toEqual([
      ['Plans', '/revenue/plans'],
      ['Packs and prices', '/revenue/products'],
      ['Purchases', '/revenue/purchases'],
      ['Gifts and corrections', '/revenue/grants'],
    ]);
  });

  it.each(SEEDED_ROLES.filter((role) => !READERS.includes(role)))('hides both from a %s, and refuses their addresses', async (role) => {
    signInRole(role);
    const fake = api();
    renderPanel('/revenue/grants', fake);
    expect(await screen.findByText('No access')).toBeTruthy();
    expect(pagesOf(role).filter((href) => href.startsWith('/revenue'))).toEqual([]);
    await waitFor(() => expect(fake.of('GET /v1/admin/grants')).toHaveLength(0));
  });

  it('names both in Persian', async () => {
    signInRole('finance');
    renderPanel('/revenue/grants', api(), { locale: 'fa' });
    expect((await pagesOfOpenPlace('بخش‌ها')).map(([name]) => name)).toEqual(['اشتراک‌ها', 'بسته‌ها و قیمت‌ها', 'خریدها', 'هدیه‌ها']);
  });
});
