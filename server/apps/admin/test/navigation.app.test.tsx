import { screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { cdnView, mediaView, brandView, configList, providersView, rtcView } from './appFixtures';
import { fakeApi, pagesOfOpenPlace, renderPanel, resetPanel } from './panel';
import { pagesOf, signInRole as as } from './roles';
import { pool as storagePool } from './storageFixtures';

/**
 * The app area in the menu: App settings and Brand in the control centre for
 * whoever reads the configuration, Providers in the technical place for the
 * owner alone (a restricted permission); New profiles in Review, after the
 * text queue, for whoever reads moderation. Each address refuses the others
 * without asking the API.
 */

const api = () =>
  fakeApi({
    'GET /v1/admin/config': configList(),
    'GET /v1/admin/brand': () => brandView(),
    'GET /v1/admin/providers': () => providersView(),
    'GET /v1/admin/providers/rtc': () => rtcView(),
    'GET /v1/admin/providers/cdn': () => cdnView(),
    'GET /v1/admin/providers/media': () => mediaView(),
    'GET /v1/admin/moderation/profiles': () => ({
      items: [],
      nextCursor: null,
    }),
    'GET /v1/admin/storage': () => storagePool(),
  });

beforeEach(() => {
  resetPanel();
});

describe('the app area in the navigation', () => {
  it('gives the owner Brand after Appearance and App settings at the end of the control centre, Providers after the jobs and the crashes, and New profiles after the daily work of the review place', async () => {
    as('superadmin');
    const view = renderPanel('/app/config', api());
    expect(await screen.findByRole('heading', { level: 1, name: 'App settings' })).toBeTruthy();
    const control = await pagesOfOpenPlace();
    expect(control.at(-1)).toEqual(['App settings', '/app/config']);
    const look = control.findIndex(([, href]) => href === '/app/appearance');
    expect(control[look + 1]).toEqual(['Brand', '/app/brand']);
    view.unmount();

    const technical = renderPanel('/app/providers', api());
    expect(await screen.findByRole('heading', { level: 1, name: 'Providers' })).toBeTruthy();
    expect((await pagesOfOpenPlace()).slice(0, 3)).toEqual([
      ['Jobs and health', '/system/jobs'],
      ['Crashes', '/system/crashes'],
      ['Providers', '/app/providers'],
    ]);
    technical.unmount();

    renderPanel('/moderation/profiles', api());
    expect(await screen.findByRole('heading', { level: 1, name: 'New profiles' })).toBeTruthy();
    const review = await pagesOfOpenPlace();
    // Most new profiles are judged on their person's card: their own page comes after what is done every day.
    const appeals = review.findIndex(([, href]) => href === '/moderation/appeals');
    expect(review[appeals + 1]).toEqual(['New profiles', '/moderation/profiles']);
  });

  it('gives the admin role the settings, the brand and the queue, but not the providers, whose address it is refused', async () => {
    as('admin');
    const fake = api();
    renderPanel('/app/providers', fake);
    expect(await screen.findByText('No access')).toBeTruthy();
    expect(pagesOf('admin')).toEqual(expect.arrayContaining(['/app/config', '/app/brand', '/moderation/profiles']));
    expect(pagesOf('admin')).not.toContain('/app/providers');
    await waitFor(() => expect(fake.of('GET /v1/admin/providers')).toHaveLength(0));
  });

  it('gives a moderator the queue and none of the settings', async () => {
    as('moderator');
    const fake = api();
    renderPanel('/moderation/profiles', fake);
    expect(await screen.findByRole('heading', { level: 1, name: 'New profiles' })).toBeTruthy();
    expect((await pagesOfOpenPlace()).map(([, href]) => href)).toContain('/moderation/profiles');
    expect(pagesOf('moderator')).not.toContain('/app/config');
    expect(pagesOf('moderator')).not.toContain('/app/brand');
  });

  it.each(['support', 'finance', 'marketing', 'analyst'])('hides all four from a %s, and refuses their addresses', async (role) => {
    as(role);
    const fake = api();
    renderPanel('/app/config', fake);
    expect(await screen.findByText('No access')).toBeTruthy();
    for (const href of ['/app/config', '/app/brand', '/app/providers', '/moderation/profiles']) expect(pagesOf(role), href).not.toContain(href);
    await waitFor(() => expect(fake.of('GET /v1/admin/config')).toHaveLength(0));
  });

  it('names them in Persian', async () => {
    as('superadmin');
    const view = renderPanel('/app/brand', api(), { locale: 'fa' });
    const names = async () => (await pagesOfOpenPlace('بخش‌ها')).map(([name]) => name);
    expect(await names()).toEqual(expect.arrayContaining(['نام و آدرس‌ها', 'تنظیمات دیگر']));
    view.unmount();
    const technical = renderPanel('/app/providers', api(), { locale: 'fa' });
    expect(await names()).toContain('پیامک و سرویس‌ها');
    technical.unmount();
    renderPanel('/moderation/profiles', api(), { locale: 'fa' });
    expect(await names()).toContain('پروفایل‌های تازه');
  });

  it('opens the storage page from the providers for the owner, under the Providers item', async () => {
    as('superadmin');
    const fake = api();
    const { router } = renderPanel('/app/providers/storage', fake);
    expect(await screen.findByRole('heading', { level: 1, name: 'Storage' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/app/providers/storage');
    const providers = within(screen.getAllByRole('navigation', { name: 'Sections' })[0]!).getByRole('link', { name: 'Providers' });
    expect(providers.getAttribute('aria-current')).toBe('page');
    await waitFor(() => expect(fake.of('GET /v1/admin/storage').length).toBeGreaterThan(0));
  });

  it('refuses the storage address to the admin role without asking the API', async () => {
    as('admin');
    const fake = api();
    renderPanel('/app/providers/storage', fake);
    expect(await screen.findByText('No access')).toBeTruthy();
    await waitFor(() => expect(fake.of('GET /v1/admin/storage')).toHaveLength(0));
  });
});
