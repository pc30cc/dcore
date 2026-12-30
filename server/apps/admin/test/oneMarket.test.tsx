import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as BrandModule from '@/lib/brand';
import { announcementOf, announcementSummaryOf, marketer, settingsOf } from './growthFixtures';
import { fakeApi, renderPanel, resetPanel, signInAs } from './panel';

/**
 * A brand of one language and one store (src/lib/market.ts): a text is asked
 * for once and no page names a language or a store, while what is stored in
 * another language stays as it is. The other tests run with three languages
 * and both stores.
 */

vi.mock('@/lib/brand', async (original) => {
  const { brand } = await original<typeof BrandModule>();
  return { brand: { ...brand, locales: ['fa'], defaultLocale: 'fa', stores: { bazaar: {} } } };
});

beforeEach(() => {
  resetPanel();
  signInAs(marketer);
});

const names = () => screen.queryAllByText(/^(فارسی|English|Türkçe|کافه‌بازار|گوگل‌پلی|Cafe Bazaar|Google Play|هر دو)$/);

describe('a market of one language and one store', () => {
  it('says so', async () => {
    const market = await import('@/lib/market');
    expect(market.textLanguages).toEqual(['fa']);
    expect(market.onlyLanguage).toBe('fa');
    expect(market.stores).toEqual(['bazaar']);
    expect(market.onlyStore).toBe('bazaar');
  });

  it('asks for an announcement’s text once, for its own store', async () => {
    const fake = fakeApi({
      'GET /v1/admin/campaign-settings': () => settingsOf(),
      'POST /v1/admin/announcements': (call) => [201, { announcement: announcementOf('41', { ...(call.body as object), rev: 1 }) }],
      'GET /v1/admin/announcements/41': () => ({ announcement: announcementOf('41') }),
    });
    const user = userEvent.setup();
    renderPanel('/growth/announcements/new', fake, { locale: 'fa' });
    const title = await screen.findByRole('textbox', { name: 'عنوان' });
    expect(screen.queryAllByRole('tab')).toEqual([]);
    expect(names()).toEqual([]);
    await user.type(screen.getByRole('textbox', { name: 'نام (فقط همکارها می‌بینند)' }), 'یلدا');
    await user.type(title, 'شب یلدا');
    await user.type(screen.getByRole('textbox', { name: 'متن' }), 'سوپرلایک دو برابر');
    await user.click(screen.getByRole('button', { name: 'ذخیره‌ی پیش‌نویس' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/announcements')).toHaveLength(1));
    expect(fake.of('POST /v1/admin/announcements')[0]!.body).toMatchObject({ store: 'bazaar', texts: { fa: { title: 'شب یلدا', body: 'سوپرلایک دو برابر' } } });
  });

  it('keeps a text stored in another language', async () => {
    const fake = fakeApi({
      'GET /v1/admin/campaign-settings': () => settingsOf(),
      'GET /v1/admin/announcements/8': () => ({ announcement: announcementOf('8', { texts: { en: { title: 'Yalda', body: 'Twice the super likes' } } }) }),
      'PATCH /v1/admin/announcements/8': (call) => ({ announcement: announcementOf('8', { ...(call.body as object), rev: 3 }) }),
    });
    const user = userEvent.setup();
    renderPanel('/growth/announcements/8', fake, { locale: 'fa' });
    await user.type(await screen.findByRole('textbox', { name: 'عنوان' }), 'شب یلدا');
    await user.type(screen.getByRole('textbox', { name: 'متن' }), 'سوپرلایک دو برابر');
    await user.click(screen.getByRole('button', { name: 'ذخیره‌ی پیش‌نویس' }));
    await waitFor(() => expect(fake.of('PATCH /v1/admin/announcements/8')).toHaveLength(1));
    expect(fake.of('PATCH /v1/admin/announcements/8')[0]!.body).toEqual({
      baseRev: 2,
      texts: { en: { title: 'Yalda', body: 'Twice the super likes' }, fa: { title: 'شب یلدا', body: 'سوپرلایک دو برابر' } },
    });
  });

  it('names neither in the list', async () => {
    const fake = fakeApi({ 'GET /v1/admin/announcements': () => ({ items: [announcementSummaryOf('5', { name: 'یلدا', store: 'bazaar', languages: ['fa'] })], nextCursor: null }) });
    renderPanel('/growth/announcements', fake, { locale: 'fa' });
    const row = (await screen.findByRole('link', { name: 'یلدا' })).closest('tr')!;
    expect(within(row).getByText('بنر')).toBeTruthy();
    expect(names()).toEqual([]);
  });
});
