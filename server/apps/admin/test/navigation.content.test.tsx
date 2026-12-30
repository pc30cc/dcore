import { screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { field, prompt } from './contentFixtures';
import { page } from './moderationFixtures';
import { fakeApi, pagesOfOpenPlace, renderPanel, resetPanel } from './panel';
import { pagesOf, signInRole as as } from './roles';

/**
 * The content area in the menu: the app's pictures and words, Profile fields,
 * Prompts and Collections in the control centre and Help beside support, for
 * the roles holding `content.read` (the owner, admin, marketing); `/content`
 * opens the fields. Each address refuses the others without asking the API.
 */

const api = () =>
  fakeApi({
    'GET /v1/admin/fields': () => ({ items: [field(1)] }),
    'GET /v1/admin/prompts': () => ({ items: [prompt(1)] }),
    'GET /v1/admin/i18n': () => page([]),
  });

beforeEach(() => {
  resetPanel();
});

describe('the content area in the navigation', () => {
  it.each(['superadmin', 'admin', 'marketing'])('gives a %s the pages that say what the app shows, in the control centre', async (role) => {
    as(role);
    renderPanel('/content/prompts', api());
    expect(await screen.findByRole('heading', { level: 1, name: 'Prompts' })).toBeTruthy();
    const pages = await pagesOfOpenPlace();
    const at = pages.findIndex(([, href]) => href === '/content/fields');
    expect(pages.slice(at, at + 2)).toEqual([
      ['Profile fields', '/content/fields'],
      ['Prompts', '/content/prompts'],
    ]);
    const pictures = pages.findIndex(([, href]) => href === '/content/pictures');
    expect(pages[pictures + 1]).toEqual(['App texts', '/content/i18n']);
    // Explore's weekly collections, for content.read; the Explore tabs, a setting of the app, for config.read.
    expect(pages).toContainEqual(['Collections', '/content/collections']);
    expect(pages.some(([, href]) => href === '/content/explore')).toBe(role !== 'marketing');
    // The app's help page, for content.read, stands beside the requests it spares.
    expect(pagesOf(role)).toContain('/content/help');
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
    for (const path of ['/content/fields', '/content/prompts', '/content/i18n', '/content/pictures', '/content/collections', '/content/help']) expect(pagesOf(role)).not.toContain(path);
    await waitFor(() => expect(fake.of('GET /v1/admin/i18n')).toHaveLength(0));
    expect(fake.of('GET /v1/admin/fields')).toHaveLength(0);
  });

  it('names them in Persian', async () => {
    as('superadmin');
    renderPanel('/content/fields', api(), { locale: 'fa' });
    expect((await pagesOfOpenPlace('بخش‌ها')).map(([name]) => name)).toEqual(expect.arrayContaining(['مشخصات پروفایل', 'پرسش‌ها', 'نوشته‌های اپ', 'عکس‌های اپ', 'انتخاب این هفته']));
  });
});
