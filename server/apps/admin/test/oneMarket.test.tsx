import { expandGrants, type AdminFlagRules } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as BrandModule from '@/lib/brand';
import { translate } from '../src/i18n/translate';
import { flagRuleChips } from '../src/lib/flags';
import { cdnView, mediaView, configList, configSaved, providersView, rtcView, STORED, v } from './appFixtures';
import { announcementOf, announcementSummaryOf, marketer, settingsOf } from './growthFixtures';
import { adminWith, fakeApi, renderPanel, resetPanel, signInAs, type Call } from './panel';
import { statsHandlers } from './statsFixtures';
import { member, pool, primary } from './storageFixtures';

/**
 * A brand of one language, one store and one country (src/lib/market.ts): a
 * text is asked for once and no page names a language, a store or a country,
 * while what is stored in another language stays as it is. The other tests
 * run with three languages, both stores and every country.
 */

vi.mock('@/lib/brand', async (original) => {
  const { brand } = await original<typeof BrandModule>();
  return { brand: { ...brand, locales: ['fa'], defaultLocale: 'fa', stores: { bazaar: {} }, countries: ['IR'] } };
});

const OWNER = adminWith(expandGrants(['*']), ['superadmin']);

beforeEach(() => {
  resetPanel();
  signInAs(marketer);
});

const names = () => screen.queryAllByText(/^(فارسی|English|Türkçe|کافه‌بازار|گوگل‌پلی|Cafe Bazaar|Google Play|هر دو)$/);

describe('a market of one language, one store and one country', () => {
  it('says so', async () => {
    const market = await import('@/lib/market');
    expect(market.textLanguages).toEqual(['fa']);
    expect(market.onlyLanguage).toBe('fa');
    expect(market.stores).toEqual(['bazaar']);
    expect(market.onlyStore).toBe('bazaar');
    expect(market.onlyCountry).toBe('IR');
    expect(market.inIran).toBe(true);
  });

  it('asks for a province or a city where another market asks for a country', async () => {
    const { fieldKinds } = await import('@/lib/content');
    expect(fieldKinds).toEqual(['single', 'multi', 'number', 'text', 'place']);
    const user = userEvent.setup();
    signInAs(adminWith(['content.read', 'content.write'], ['admin']));
    renderPanel('/content/fields', fakeApi({ 'GET /v1/admin/fields': () => ({ items: [] }) }), { locale: 'fa' });
    await user.click(await screen.findByRole('button', { name: 'فیلد جدید' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('radio', { name: 'کشور' })).toBeNull();
    await user.click(within(dialog).getByRole('radio', { name: 'استان و شهر' }));
    // Chosen from the app's own list, in the profile's editor: never a step of signing up, and no filter.
    expect(within(dialog).getByRole('switch', { name: 'اجباری در ثبت‌نام' }).hasAttribute('disabled')).toBe(true);
  });

  it('chooses who a campaign is for by city, a city told with its province', async () => {
    const fake = fakeApi({
      'GET /v1/admin/campaign-settings': () => settingsOf(),
      'GET /v1/admin/cities': () => ({ items: [{ id: 118063, name: 'سبزوار', country: 'IR', region: 'خراسان رضوی' }] }),
      'GET /v1/admin/cities/118063/nearby': () => ({ items: [] }),
    });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/new', fake, { locale: 'fa' });
    const cities = await screen.findByRole('group', { name: 'شهرها' });
    expect(screen.queryByRole('group', { name: 'کشورها' })).toBeNull();
    await user.type(within(cities).getByRole('searchbox'), 'سبز');
    await user.click(await within(cities).findByRole('button', { name: /سبزوار.*خراسان رضوی/ }));
    expect(within(cities).getByText('سبزوار')).toBeTruthy();
    expect(screen.queryByText('ایران')).toBeNull();
    // Women and men: what the app knows.
    expect(within(screen.getByRole('group', { name: 'جنسیت' })).getAllByRole('checkbox')).toHaveLength(2);
  });

  it('keeps one list of emergency numbers, for everybody', async () => {
    const puts: Call[] = [];
    const fake = fakeApi({
      'GET /v1/admin/config': configList(),
      'GET /v1/admin/review-accounts': () => ({ items: [], max: 50, codeLength: 6 }),
      'GET /v1/admin/moderation/profiles': () => ({ items: [], nextCursor: null }),
      'PUT /v1/admin/config/safety.emergency': configSaved(puts),
    });
    const user = userEvent.setup();
    signInAs(OWNER);
    renderPanel('/app/config', fake, { locale: 'fa' });
    const title = await screen.findByText('شماره‌های اضطراری', { selector: '[data-slot="card-title"]' });
    const card = within(title.closest<HTMLElement>('[data-slot="card"]')!);
    // No country has a code, a name or a card of its own here.
    expect(screen.queryByText('کشورها', { selector: '[data-slot="card-title"]' })).toBeNull();
    expect(card.queryByRole('textbox', { name: 'کد کشور' })).toBeNull();
    expect(card.getAllByRole<HTMLInputElement>('textbox', { name: 'شماره' }).map((input) => input.value)).toEqual(['۱۱۰', '۱۱۵', '۱۲۵']);
    await user.click(card.getByRole('button', { name: 'افزودن شماره' }));
    await user.selectOptions(card.getAllByRole('combobox', { name: 'نوع شماره' })[3]!, 'helpline');
    await user.type(card.getAllByRole('textbox', { name: 'شماره' })[3]!, '۱۲۳');
    await user.click(card.getByRole('button', { name: 'ذخیره' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    const numbers = [...STORED['safety.emergency'].numbers['IR']!, { kind: 'helpline', number: '123' }];
    // The country's own, and what somebody the app could not place is offered; another country's stay as they are.
    expect(puts[0]!.body).toEqual({ value: { numbers: { ...STORED['safety.emergency'].numbers, IR: numbers }, fallback: numbers }, baseVersion: v('safety.emergency') });
  });

  it('asks no country for the sign-in codes and the calls', async () => {
    const codes: Call[] = [];
    const calls: Call[] = [];
    const user = userEvent.setup();
    signInAs(OWNER);
    renderPanel(
      '/app/providers',
      fakeApi({
        'GET /v1/admin/providers': () => providersView(),
        'GET /v1/admin/providers/rtc': () => rtcView(),
        'GET /v1/admin/providers/cdn': () => cdnView(),
        'GET /v1/admin/providers/media': () => mediaView(),
        'GET /v1/admin/config': configList(),
        'GET /v1/admin/storage': () => pool([primary(), member()]),
        'PUT /v1/admin/config/auth.sms_routing': configSaved(codes),
        'PUT /v1/admin/providers/rtc': (call) => {
          calls.push(call);
          return rtcView({ version: v('rtc-2'), countries: ['*'] });
        },
      }),
      { locale: 'fa' },
    );
    const card = async (title: string) => within((await screen.findByText(title, { selector: '[data-slot="card-title"]' })).closest<HTMLElement>('[data-slot="card"]')!);

    // The services for one kind of number, in their order; what is stored for other numbers stays.
    const sms = await card('پیامک کد ورود');
    expect(sms.queryByRole('textbox', { name: 'پیش‌شماره' })).toBeNull();
    expect(sms.queryByRole('group', { name: 'شماره‌های دیگر' })).toBeNull();
    const services = within(sms.getByRole('group', { name: 'پیامک کد ورود' }));
    await user.click(services.getByRole('button', { name: /زودتر امتحان شود/ }));
    await user.click(sms.getByRole('button', { name: 'ذخیره' }));
    await waitFor(() => expect(codes).toHaveLength(1));
    expect(codes[0]!.body).toEqual({
      value: { routes: [{ prefix: '+98', providers: ['smsir', 'kavenegar'] }], default: STORED['auth.sms_routing'].default },
      baseVersion: v('auth.sms_routing'),
    });

    // The relay carries everybody, or those inside the country.
    const network = await card('شبکه‌ی تماس');
    expect(network.queryByRole('textbox', { name: 'کشورهای رله' })).toBeNull();
    expect(network.getByRole('radio', { name: 'تماس‌های داخل ایران' }).getAttribute('aria-checked')).toBe('true');
    await user.click(network.getByRole('radio', { name: 'همه‌ی تماس‌ها' }));
    await user.click(network.getByRole('button', { name: 'ذخیره' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]!.body).toMatchObject({ countries: ['*'] });
    expect(screen.queryByText(/کشور/)).toBeNull();
  });

  it('never leaves the sign-in codes without a service', async () => {
    const codes: Call[] = [];
    const user = userEvent.setup();
    signInAs(OWNER);
    renderPanel(
      '/app/providers',
      fakeApi({
        'GET /v1/admin/providers': () => providersView(),
        'GET /v1/admin/providers/rtc': () => rtcView(),
        'GET /v1/admin/providers/cdn': () => cdnView(),
        'GET /v1/admin/providers/media': () => mediaView(),
        'GET /v1/admin/config': configList({ 'auth.sms_routing': { routes: [], default: ['smsir'] } }),
        'GET /v1/admin/storage': () => pool([primary(), member()]),
        'PUT /v1/admin/config/auth.sms_routing': configSaved(codes),
      }),
      { locale: 'fa' },
    );
    const sms = within((await screen.findByText('پیامک کد ورود', { selector: '[data-slot="card-title"]' })).closest<HTMLElement>('[data-slot="card"]')!);
    await user.click(within(sms.getByRole('group', { name: 'پیامک کد ورود' })).getByRole('button', { name: /^حذف/ }));
    expect(sms.getByText('هیچ سرویسی انتخاب نشده')).toBeTruthy();
    await user.click(sms.getByRole('button', { name: 'ذخیره' }));
    expect(sms.getByText('دست‌کم یک سرویس‌دهنده اضافه کنید.')).toBeTruthy();
    expect(codes).toHaveLength(0);
  });

  it('says nothing of a rule that names the country itself', () => {
    const chips = (countries: AdminFlagRules['countries']) => flagRuleChips({ countries, stores: ['bazaar'] }, (key, values) => translate('fa', key, values), 'fa', (plan) => plan);
    expect(chips(['IR'])).toEqual(['کافه‌بازار']);
    // Another country leaves everybody out: that is said.
    expect(chips(['TR'])).toHaveLength(2);
  });

  it('takes a review number the way it is said', async () => {
    const added: Call[] = [];
    const user = userEvent.setup();
    signInAs(OWNER);
    renderPanel(
      '/app/config',
      fakeApi({
        'GET /v1/admin/config': configList(),
        'GET /v1/admin/review-accounts': () => ({ items: [], max: 50, codeLength: 6 }),
        'GET /v1/admin/moderation/profiles': () => ({ items: [], nextCursor: null }),
        'POST /v1/admin/review-accounts': (call) => {
          added.push(call);
          return [201, { items: [{ id: 'a1b2c3d4e5f6', label: 'بازبینی بازار', tail: '89', addedAt: null }], max: 50, codeLength: 6 }];
        },
      }),
      { locale: 'fa' },
    );
    const number = await screen.findByRole('textbox', { name: 'شماره‌ی موبایل' });
    const form = within(number.closest('form')!);
    await user.type(form.getByRole('textbox', { name: 'برچسب' }), 'بازبینی بازار');
    await user.type(number, '+۱ ۴۱۵ ۵۵۵ ۰۱۰۰');
    await user.click(form.getByRole('button', { name: 'افزودن' }));
    expect(form.getByText('شماره را کامل بنویسید، مثل ۰۹۱۲۳۴۵۶۷۸۹.')).toBeTruthy();
    expect(added).toHaveLength(0);
    await user.clear(number);
    await user.type(number, '۰۹۱۲ ۳۴۵ ۶۷۸۹');
    await user.click(form.getByRole('button', { name: 'افزودن' }));
    await waitFor(() => expect(added).toHaveLength(1));
    expect(added[0]!.body).toMatchObject({ phone: '۰۹۱۲ ۳۴۵ ۶۷۸۹' });
  });

  it('counts people by city beside a map of the provinces', async () => {
    signInAs(OWNER);
    renderPanel('/stats', fakeApi(statsHandlers), { locale: 'fa' });
    const title = await screen.findByText('پروفایل‌های فعال به تفکیک مکان', { selector: '[data-slot="card-title"]' });
    const card = within(title.closest<HTMLElement>('[data-slot="card"]')!);
    const map = await card.findByRole('img');
    expect(map.querySelectorAll('path[data-province]')).toHaveLength(31);
    expect(map.querySelectorAll('circle[data-city]')).toHaveLength(2);
    expect(card.queryByRole('radio', { name: 'کشورها' })).toBeNull();
    expect(within(card.getByRole('row', { name: /مشهد/ })).getByText('خراسان رضوی')).toBeTruthy();
    expect(screen.queryByText('ایران')).toBeNull();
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
