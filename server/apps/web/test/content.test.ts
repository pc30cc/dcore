import { readFileSync } from 'node:fs';
import path from 'node:path';
import { locales, placeholders, type Locale, type StorageProcessor } from '@app/shared';
import { describe, expect, it } from 'vitest';
import { deletion } from '../src/content/deletion';
import { home } from '../src/content/home';
import { operatorTexts } from '../src/content/operator';
import { sitePages } from '../src/content/pages';
import type { ContentSection } from '../src/content/types';
import { ui } from '../src/content/ui';
import { processorTexts } from '../src/content/processors';
import { deletionStrings } from '../src/lib/deletionStrings';
import { bodyBlocks, brandValues, documentSlugs, listBlocks, listItems, paragraphs, processorItems } from '../src/lib/i18n';
import { periodNames } from '../src/lib/periods';
import { segments } from '../src/lib/richText';
import { allPaths, listedPaths, unlocalizedRedirects } from '../src/lib/routes';

// Brand values, and the paragraphs and list items brand.json writes (`{operator}`, `{law}`, `{processors}`).
const known = new Set([...Object.keys(brandValues('en')), ...bodyBlocks, ...listBlocks]);
/** The privacy page's sections the tests speak of, by their place. */
const PERMISSIONS = 3;
const WHO_SEES = 5;

function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === 'object') return Object.values(value).flatMap(strings);
  return [];
}

/** The shape of a value: the same keys, list lengths and string positions in every locale. */
function shape(value: unknown): unknown {
  if (typeof value === 'string') return 'string';
  if (Array.isArray(value)) return value.map(shape);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, shape(v)]));
  }
  return value;
}

const sectionShape = (sections: readonly ContentSection[]) =>
  sections.map((section) => [section.body.length, section.list?.length ?? 0, section.ordered ?? false, section.faq?.length ?? 0]);

describe('site content', () => {
  it('has every document in every locale with the same structure', () => {
    for (const slug of documentSlugs) {
      const page = sitePages[slug];
      for (const locale of locales) {
        expect(page.content[locale].title.trim(), `${slug}/${locale}`).not.toBe('');
        expect(sectionShape(page.content[locale].sections), `${slug}/${locale}`).toEqual(sectionShape(page.content.en.sections));
      }
    }
  });

  it('asks for a number as people write it in Iran where the app is for Iran alone', () => {
    const country = /country|کشور|ülke/i;
    for (const locale of locales) {
      expect(strings(deletionStrings(locale, null)).filter((text) => country.test(text)), locale).toHaveLength(2);
      expect(strings(deletionStrings(locale, 'TR')), locale).toEqual(strings(deletion[locale]));
      const home = deletionStrings(locale, 'IR');
      expect([home.phoneHint, home.errors.phone_invalid].filter((text) => country.test(text)), locale).toEqual([]);
      expect(home.phoneHint, locale).toMatch(/0912|۰۹۱۲/);
      expect(home.errors.phone_invalid, locale).toMatch(/0912|۰۹۱۲/);
      expect(home.title, locale).toBe(deletion[locale].title);
    }
  });

  it('has every UI and deletion text in every locale', () => {
    for (const locale of locales) {
      expect(shape(ui[locale]), `ui/${locale}`).toEqual(shape(ui.en));
      expect(shape(deletion[locale]), `deletion/${locale}`).toEqual(shape(deletion.en));
      expect(sectionShape(deletion[locale].sections)).toEqual(sectionShape(deletion.en.sections));
    }
  });

  it('says on the privacy page, in every locale, that staff may view messages when needed', () => {
    for (const locale of locales) {
      const sections = sitePages.privacy.content[locale].sections;
      // "Who sees what": members, the staff's view of messages, what a moderator sees, support, staff notes, the authorities.
      expect(sections[WHO_SEES]?.body, locale).toHaveLength(6);
    }
    expect(sitePages.privacy.content.en.sections[WHO_SEES]?.body[1]).toBe('Our staff may view messages when this is needed to keep the service safe or to comply with the law.');
  });

  it('names every period the server deletes by on the privacy page, the same ones in every locale', () => {
    const named = (locale: Locale) => new Set(strings(sitePages.privacy.content[locale]).flatMap((text) => placeholders(text)));
    for (const locale of locales) {
      for (const period of [...periodNames, 'graceDays', 'supportClosedDays']) expect(named(locale).has(period), `${locale}: {${period}}`).toBe(true);
      expect([...named(locale)].sort(), locale).toEqual([...named('en')].sort());
    }
  });

  it('explains each thing the app asks the phone for, and the app asks for nothing the page denies', () => {
    const manifest = readFileSync(path.resolve(import.meta.dirname, '..', '..', '..', '..', 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8');
    const asks = (permission: string) => new RegExp(`<uses-permission\\s[^>]*"android\\.permission\\.${permission}"`).test(manifest);
    // Camera, microphone, photos, notifications, location, contacts: one sentence each.
    for (const locale of locales) expect(sitePages.privacy.content[locale].sections[PERMISSIONS]?.list, locale).toHaveLength(6);
    const words = sitePages.privacy.content.en.sections[PERMISSIONS]!.list!.map((item) => item.split(':')[0]);
    expect(words).toEqual(['Camera', 'Microphone', 'Photos', 'Notifications', 'Location', 'Contacts']);
    for (const permission of ['CAMERA', 'RECORD_AUDIO', 'POST_NOTIFICATIONS', 'ACCESS_COARSE_LOCATION']) expect(asks(permission), permission).toBe(true);
    // "Only the approximate one, and only while the app is open", "no access to your gallery", "never reads your phone book".
    for (const permission of [
      'ACCESS_FINE_LOCATION',
      'ACCESS_BACKGROUND_LOCATION',
      'READ_MEDIA_IMAGES',
      'READ_MEDIA_VIDEO',
      'READ_EXTERNAL_STORAGE',
      'READ_CONTACTS',
      'READ_PHONE_STATE',
      'READ_SMS',
      'RECEIVE_SMS',
      'READ_CALL_LOG',
    ]) {
      expect(asks(permission), permission).toBe(false);
    }
  });

  it('says 18 and over, and promises nobody a marriage', () => {
    const adults: Record<Locale, string> = { en: '18 and over only', fa: 'فقط بالای ۱۸ سال', tr: 'Yalnızca 18 yaş ve üzeri' };
    const marriage: Record<Locale, RegExp> = { en: /marri|wedding|spouse/i, fa: /ازدواج|همسر|عقد/, tr: /evlil|evlen|nikah/i };
    const noPromise: Record<Locale, string> = { en: 'We make no promise', fa: 'هیچ قولی نمی‌دهیم', tr: 'söz vermeyiz' };
    for (const locale of locales) {
      for (const slug of ['privacy', 'terms'] as const) {
        expect(sitePages[slug].content[locale].sections.map((section) => section.heading), `${slug}/${locale}`).toContain(adults[locale]);
      }
      // The only sentence that names it is the one that promises none.
      const naming = strings([documentSlugs.map((slug) => sitePages[slug].content[locale]), ui[locale], deletion[locale], home]).filter((text) => marriage[locale].test(text));
      expect(naming, locale).toHaveLength(1);
      expect(naming[0], locale).toContain(noPromise[locale]);
    }
    const terms = strings(sitePages.terms.content.fa).join('\n');
    expect(terms).toContain('آشنایی');
    expect(terms).toContain('دوست‌یابی');
  });

  it('says who runs the app and by which law from brand.json, or that the name is still to come', () => {
    const line = (en: string, fa: string, tr: string): Record<Locale, string> => ({ en, fa, tr });
    const operator = line('Example Person', 'شخص نمونه', 'Örnek Kişi');
    const address = line('1 Example Street', 'خیابان نمونه، پلاک ۱', 'Örnek Sokak 1');
    const law = line('The law of Exampleland applies.', 'قانون کشور نمونه حاکم است.', 'Örnek Ülke hukuku geçerlidir.');
    const body = ['Before.', '{operator}', '{law}', 'After.'];
    for (const locale of locales) {
      expect(shape(operatorTexts[locale]), locale).toEqual(shape(operatorTexts.en));
      // Nothing written yet: one honest line for the name, and no word of a law.
      expect(paragraphs(locale, body, {}), locale).toEqual(['Before.', operatorTexts[locale].none, 'After.']);
      const full = paragraphs(locale, body, { operator, address, law });
      expect(full, locale).toHaveLength(5);
      expect(full[1], locale).toContain(operator[locale]);
      expect(full[2], locale).toContain(address[locale]);
      expect(full[3], locale).toBe(law[locale]);
      // An address alone says nothing: nobody is named to live there.
      expect(paragraphs(locale, ['{operator}'], { address }), locale).toEqual([operatorTexts[locale].none]);
    }
    // Both pages of the agreement say it.
    for (const slug of ['privacy', 'terms'] as const) {
      for (const locale of locales) {
        const bodies = sitePages[slug].content[locale].sections.flatMap((section) => section.body);
        expect(bodies.filter((text) => text === '{operator}'), `${slug}/${locale}`).toHaveLength(1);
      }
    }
    for (const locale of locales) expect(sitePages.terms.content[locale].sections.flatMap((section) => section.body), locale).toContain('{law}');
  });

  it('uses only placeholders the build can fill', () => {
    for (const text of [...strings(sitePages), ...strings(ui), ...strings(deletion), ...strings(home)]) {
      if (text === ui.en.inForce || text === ui.fa.inForce || text === ui.tr.inForce) continue; // `{date}`: lib/legal.ts
      for (const name of placeholders(text)) expect(known.has(name), `{${name}} in "${text}"`).toBe(true);
    }
  });

  it('names the app on the child safety page through {appName}, in every locale', () => {
    for (const locale of locales) {
      const page = sitePages['child-safety'].content[locale];
      expect(page.title).toContain('{appName}');
      expect(page.description).toContain('{appName}');
      // A contact for child safety, as the store requires.
      expect(strings(page.sections).some((text) => text.includes('{supportEmail}'))).toBe(true);
    }
  });

  it('lists every page in every brand locale and forwards unlocalized paths', () => {
    expect(allPaths()).toContain('/en/delete-account/');
    expect(allPaths()).toContain('/fa/delete-account/verify/');
    expect(allPaths()).toContain('/tr/download/');
    expect(allPaths()).toContain('/fa/child-safety/');
    expect(allPaths()).toEqual(expect.arrayContaining(['/', '/en/', '/fa/', '/tr/']));
    expect(listedPaths()).not.toContain('/en/delete-account/done/');
    // The home is listed once, at `/`; its copies at `/<locale>/` are not.
    expect(listedPaths().filter((path) => path === '/')).toHaveLength(1);
    for (const locale of locales) expect(listedPaths()).not.toContain(`/${locale}/`);
    expect(new Set(listedPaths()).size).toBe(listedPaths().length);
    const redirects = unlocalizedRedirects();
    expect(redirects).toContainEqual({ path: 'privacy', id: 'privacy' });
    expect(redirects).toContainEqual({ path: 'delete-account', id: 'delete-account' });
    // The template brand's guidelines URL is /guidelines.
    expect(redirects).toContainEqual({ path: 'guidelines', id: 'community-guidelines' });
    expect(redirects.some((r) => r.path.includes('verify'))).toBe(false);
  });

  it('fills numbers in the locale’s own digits', () => {
    expect(brandValues('fa')['graceDays']).toBe('۳۰');
    expect(brandValues('en')['graceDays']).toBe('30');
    // Closed support requests are kept 730 days unless PUBLIC_SUPPORT_CLOSED_DAYS says otherwise.
    expect(brandValues('fa')['supportClosedDays']).toBe('۷۳۰');
    expect(brandValues('en')['supportClosedDays']).toBe('730');
    expect(brandValues('tr')['supportClosedDays']).toBe('730');
  });

  /** What the privacy page must say in every locale. */
  const privacySentences: Record<Locale, Record<string, string>> = {
    en: {
      support: 'Support requests you send in the app: the topic, your messages, the app version and language.',
      activityDays: 'The days you open the app (a date on your account, and for three days in a cache)',
      reviewMessage: 'When we review a new profile we may send you a message about it',
      supportTeam: 'Our support team reads your requests; internal notes are never shown to you.',
      staffNotes: 'Staff may grant, correct or refund purchases and keep an internal note of why',
      supportKept: 'Closed support requests are deleted {supportClosedDays} days after they close',
      deletion: 'A deleted photo is deleted from every copy, normally within an hour',
      rejected: 'Photos we reject, and the photos of suspended or banned accounts, stay only on our main store',
    },
    fa: {
      support: 'درخواست‌های پشتیبانی که در اپ می‌فرستید',
      activityDays: 'روزهایی که اپ را باز می‌کنید',
      reviewMessage: 'وقتی پروفایل تازه‌ای را بررسی می‌کنیم',
      supportTeam: 'یادداشت‌های داخلی هرگز به شما نشان داده نمی‌شوند',
      staffNotes: 'دلیل آن را در یادداشتی داخلی ثبت کنند',
      supportKept: '{supportClosedDays} روز پس از بسته شدن حذف می‌شوند',
      deletion: 'عکسی که حذف می‌شود از همه‌ی نسخه‌ها پاک می‌شود',
      rejected: 'فقط در مخزن اصلی ما می‌مانند',
    },
    tr: {
      support: 'Uygulamada gönderdiğin destek talepleri',
      activityDays: 'Uygulamayı açtığın günler',
      reviewMessage: 'Yeni bir profili incelediğimizde',
      supportTeam: 'iç notlar sana asla gösterilmez',
      staffNotes: 'nedenini bir iç notta tutar',
      supportKept: 'kapandıktan {supportClosedDays} gün sonra silinir',
      deletion: 'Silinen bir fotoğraf tüm kopyalardan',
      rejected: 'yalnızca ana depomuzda kalır',
    },
  };

  it('tells on the privacy page, in every locale, about support, activity days, staff notes, review messages, photo deletion and rejected photos', () => {
    expect(sitePages.privacy.legal).toBe(true);
    for (const locale of locales) {
      const text = strings(sitePages.privacy.content[locale]).join('\n');
      for (const [name, sentence] of Object.entries(privacySentences[locale])) expect(text, `${locale}: ${name}`).toContain(sentence);
      // A deletion is ours to do: never "deleted or removed by us".
      expect(text.toLowerCase(), locale).not.toContain('removed by us');
      // One list item stands for the storage processors.
      expect(strings(sitePages.privacy.content[locale]).filter((item) => item === '{processors}'), locale).toHaveLength(1);
    }
  });

  it('lists the storage processors by name and country in every locale, or says they will be listed', () => {
    const processors: StorageProcessor[] = [
      { name: 'Store North', country: { en: 'Country One', fa: 'کشور یک', tr: 'Birinci Ülke' }, encrypted: true, holds: ['photos'] },
      { name: 'Store South', country: { en: 'Country Two', fa: 'کشور دو', tr: 'İkinci Ülke' }, encrypted: false, holds: ['photos', 'backups'] },
    ];
    expect(processorItems('en', processors)).toEqual([
      'Store North (Country One): photos; encrypted copies only',
      'Store South (Country Two): photos and database backups',
    ]);
    for (const locale of locales) {
      const lines = processorItems(locale, processors);
      expect(lines, locale).toHaveLength(2);
      for (const [i, processor] of processors.entries()) {
        expect(lines[i], locale).toContain(processor.name);
        expect(lines[i], locale).toContain(processor.country[locale]);
      }
      // Only the first holds encrypted copies only.
      const note = processorTexts[locale].encrypted.replace('{line}', '');
      expect(lines[0]!.endsWith(note), locale).toBe(true);
      expect(lines[1]!.endsWith(note), locale).toBe(false);
      // No processor named: the line that says they will be listed.
      expect(processorItems(locale, []), locale).toEqual([processorTexts[locale].none]);
      expect(listItems(locale, ['a', '{processors}', 'b'], []), locale).toEqual(['a', processorTexts[locale].none, 'b']);
      expect(listItems(locale, ['{processors}'], processors), locale).toEqual(lines);
    }
  });

  it('has every processor text in every locale', () => {
    for (const locale of locales) expect(shape(processorTexts[locale]), locale).toEqual(shape(processorTexts.en));
  });
});

describe('segments', () => {
  it('links e-mail addresses and site paths without HTML in the content', () => {
    expect(segments('Write to a@b.test or see /en/x/.', { emails: ['a@b.test'], paths: ['/en/x/'] })).toEqual([
      { kind: 'text', value: 'Write to ' },
      { kind: 'email', value: 'a@b.test' },
      { kind: 'text', value: ' or see ' },
      { kind: 'link', value: '/en/x/', href: '/en/x/' },
      { kind: 'text', value: '.' },
    ]);
  });
});
