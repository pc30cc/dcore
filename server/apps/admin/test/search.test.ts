import { brakeIds } from '@app/shared';
import { describe, expect, it } from 'vitest';
import { translate, type Translate } from '../src/i18n/translate';
import { entriesOf, find, type Found } from '../src/lib/search';
import { places } from '../src/lib/sections';

/**
 * The search over the panel (`lib/search.ts`): the words an owner would type
 * for a thing find it among the first few, whatever the page or the control
 * is called.
 */

const inLocale = (locale: 'fa' | 'en' | 'tr'): Translate => (key, values) => translate(locale, key, values);
const NEAR = 6;

/** What a query finds, as addresses: a page's path, or a control's id. */
const finds = (locale: 'fa' | 'en' | 'tr', query: string) =>
  find(entriesOf(places, inLocale(locale), true), query).map((it: Found) => (it.kind === 'page' ? `/${it.section.path}` : it.kind === 'control' ? it.id : it.kind));

/** A word people type, and what they mean by it: every one of these is among the first answers. */
const MEANT: readonly [string, readonly string[]][] = [
  ['قیمت', ['/revenue/products']],
  ['تب', ['tabs.order', 'tabs.first']],
  ['صفحه‌ی خانه', ['home.parts']],
  ['پیام', ['/growth/campaigns', '/growth/announcements']],
  ['عکس', ['/moderation/photos', '/content/pictures']],
  ['رنگ', ['/app/appearance']],
  ['تخفیف', ['/revenue/products', '/growth/campaigns']],
  ['تعمیر', ['/app/config']],
  ['فال', ['poem.daily']],
  ['نوروز', ['seasons']],
  ['پیامک', ['/app/providers']],
  ['درگاه', ['/app/providers', '/revenue/purchases']],
  ['مسدود', ['/users', '/moderation/device-bans']],
  ['اشتراک', ['/revenue/plans']],
  ['نسخه', ['/app/config']],
  ['تماس', ['calls.voice', 'calls.video']],
  ['متن', ['/content/i18n']],
  ['پول', ['/revenue/plans', '/revenue/purchases']],
  ['اعلان', ['/growth/campaigns']],
  ['شکایت', ['/moderation/reports']],
  ['کاربر', ['/users']],
  ['هدیه', ['/revenue/grants']],
  ['لوگو', ['/app/brand']],
  ['سرور', ['/system/jobs', '/hosts']],
  ['حجاب', ['/moderation/photos']],
  ['ببند', ['/control/brakes']],
  ['تعطیل', ['/control/brakes']],
  ['ترمز', ['/control/brakes']],
  ['برگردان', ['/control/changes']],
  ['کی عوض کرد', ['/control/changes']],
  ['تهدید', ['/moderation/reports']],
  // Two words, as they are typed for a job of the review place.
  ['عکس تازه', ['/moderation/people', '/moderation/photos']],
  ['تایید عکس', ['/moderation/people', '/moderation/photos']],
  ['تأیید ویدیو', ['/moderation/videos']],
  ['عکس قدیمی', ['/moderation/photos']],
  ['پروفایل تازه', ['/moderation/people', '/moderation/profiles']],
  ['گزارش تخلف', ['/moderation/reports']],
  ['گوشی مسدود', ['/moderation/device-bans']],
];

describe('the search over the panel', () => {
  it.each(MEANT)('finds what is meant by «%s» among the first answers', (word, meant) => {
    const first = finds('fa', word).slice(0, NEAR);
    for (const target of meant) expect(first, first.join(', ')).toContain(target);
  });

  it('takes Arabic ی and ک, a word without its half-space, and the address of a page', () => {
    expect(finds('fa', 'كارهاي')[0]).toBe('/system/audit');
    expect(finds('fa', 'ادمها')[0]).toBe('/users');
    expect(finds('fa', 'نوشتههای')[0]).toBe('/content/i18n');
    expect(finds('fa', 'device bans')).toContain('/moderation/device-bans');
  });

  it('puts a name that begins with the words before one that holds them, and both before what is only said about a thing', () => {
    const found = finds('en', 'pre');
    // «Premium» is a word people use for the plans; a prompt is called by its own name.
    expect(finds('en', 'support')[0]).toBe('/support');
    expect(finds('en', 'photos')[0]).toBe('/moderation/photos');
    expect(found).not.toContain('/moderation/photos');
  });

  it('finds a Turkish page typed in lower case, with or without the dotted and dotless i', () => {
    for (const word of ['itiraz', 'İtiraz']) expect(finds('tr', word)[0], word).toBe('/moderation/appeals');
    for (const word of ['kullanici', 'KULLANICI', 'kullanıcı']) expect(finds('tr', word)[0], word).toBe('/users');
    expect(finds('tr', 'istat')).toContain('/stats');
  });

  it('lists the pages in the menu’s order for an empty query, and nothing for a word nobody uses', () => {
    expect(finds('fa', '  ')).toEqual(places.flatMap((place) => place.sections.map((section) => `/${section.path}`)));
    expect(finds('fa', 'قققق')).toEqual([]);
  });

  it('offers no control to someone who may not read them', () => {
    const only = find(entriesOf(places, inLocale('fa'), false), 'حافظ');
    expect(only.filter((it) => it.kind === 'control')).toEqual([]);
  });

  it('offers what can be closed as something to do, to who may, and leads where it asks for how long', () => {
    const offered = (query: string, canClose = true) => find(entriesOf(places, inLocale('fa'), true, canClose), query).map((it) => (it.kind === 'control' ? it.to : it.kind === 'page' ? `/${it.section.path}` : it.kind));
    // The thing by its name, and its closing first.
    expect(offered('ثبت‌نام')[0]).toBe('/control/brakes?close=open.signups');
    expect(offered('ثبت‌نام را ببند')[0]).toBe('/control/brakes?close=open.signups');
    expect(offered('عکس').slice(0, NEAR)).toContain('/control/brakes?close=open.uploads');
    expect(offered('فروش')).toContain('/control/brakes?close=open.sales');
    // A word for all of them: their page first, then each.
    const all = offered('ببند');
    expect(all[0]).toBe('/control/brakes');
    expect(brakeIds.filter((id) => all.includes(`/control/brakes?close=${id}`))).toEqual([...brakeIds]);
    // Who only reads finds the rows, and nothing to press.
    expect(offered('ثبت‌نام', false).filter((to) => to.includes('close='))).toEqual([]);
    expect(offered('ثبت‌نام', false)).toContain('/control/brakes#open.signups');
  });

  it('says the words people use for every page, in every language', () => {
    for (const locale of ['fa', 'en', 'tr'] as const) {
      for (const section of places.flatMap((place) => place.sections)) {
        const key = `search.page.${section.path === '' ? 'today' : section.path.replaceAll('/', '.')}`;
        expect(translate(locale, key as Parameters<Translate>[0]), `${locale}:${key}`).not.toBe(key);
      }
    }
  });
});
