/**
 * The second brand the tests build the site for: stores live, signing
 * certificates, Google sign-in, Persian first, its own gradient, and home
 * page copy (highlights, a screenshot) that the site no longer shows.
 */
export const FIXTURE_BRAND_ID = 'webtest';
export const FIXTURE_APP_NAME = 'Fixture Name';
export const FIXTURE_SITE = 'https://fixture.example';
export const FIXTURE_API_ORIGIN = 'https://api.deletion.test';
export const FIXTURE_GOOGLE_CLIENT_ID = '123456789012-abcdefghijklmnopqrstuvwxyz012345.apps.googleusercontent.com';
export const FIXTURE_GRACE_DAYS = 14;
export const FIXTURE_SUPPORT_CLOSED_DAYS = 400;
/** The other periods a deployment changed, as the image passes them: the backups' age first. */
export const FIXTURE_PERIODS = 'backupDays=21,unmatchedDays=9, clipDays=5';
/** Two storage processors and the company of the text messages for the privacy page: made-up names and countries in every locale. */
export const FIXTURE_PROCESSORS = [
  { name: 'Store North', country: { en: 'Country One', fa: 'کشور یک', tr: 'Birinci Ülke' }, encrypted: true, holds: 'photos' },
  { name: 'Store South', country: { en: 'Country Two', fa: 'کشور دو', tr: 'İkinci Ülke' }, encrypted: false, holds: ['photos', 'backups'] },
  { name: 'Text West', country: { en: 'Country Three', fa: 'کشور سه', tr: 'Üçüncü Ülke' }, encrypted: false, holds: 'sms' },
] as const;
/** Who runs the fixture brand, their address and the law of its terms, as the legal pages name them. */
export const FIXTURE_OPERATOR = { en: 'Example Person', fa: 'شخص نمونه', tr: 'Örnek Kişi' } as const;
export const FIXTURE_ADDRESS = { en: '1 Example Street', fa: 'خیابان نمونه، پلاک ۱', tr: 'Örnek Sokak 1' } as const;
export const FIXTURE_LAW = { en: 'The law of Exampleland applies.', fa: 'قانون کشور نمونه حاکم است.', tr: 'Örnek Ülke hukuku geçerlidir.' } as const;
/** The first day of a Persian year, so the page's own calendar shows. */
export const FIXTURE_IN_FORCE_SINCE = '2027-03-21';
export const FIXTURE_PLAY_PACKAGE = 'com.example.fixture';
export const FIXTURE_BAZAAR_PACKAGE = 'com.example.fixture.bz';
export const FIXTURE_PLAY_LISTING = 'https://play.google.com/store/apps/details?id=com.example.fixture';
export const FIXTURE_BAZAAR_LISTING = 'https://cafebazaar.ir/app/com.example.fixture.bz';
export const FIXTURE_PLAY_CERTS = [`${'AB:'.repeat(31)}01`, `${'cd:'.repeat(31)}02`];
export const FIXTURE_BAZAAR_CERT = `${'EF:'.repeat(31)}03`;
export const FIXTURE_SCREENSHOT = 'site/shot.png';
export const FIXTURE_HIGHLIGHT = 'Highlight one';
export const FIXTURE_BRAND_COLOR = '#3346C8';
/** The fixture's light gradient: start and end its own, the middle stop left out (the brand colour stands in). */
export const FIXTURE_GRADIENT = { start: '#0A7A5C', end: '#1F4FD1' };

export function fixtureBrand(template: Record<string, unknown>): Record<string, unknown> {
  const android = template['android'] as Record<string, unknown>;
  const localized = (en: string, fa: string, tr: string) => ({ en, fa, tr });
  return {
    ...template,
    id: FIXTURE_BRAND_ID,
    appName: FIXTURE_APP_NAME,
    shortName: 'Fixture',
    defaultLocale: 'fa',
    locales: ['fa', 'en', 'tr'],
    android: {
      ...android,
      applicationId: { play: FIXTURE_PLAY_PACKAGE, bazaar: FIXTURE_BAZAAR_PACKAGE },
      signingCertSha256: { play: FIXTURE_PLAY_CERTS, bazaar: FIXTURE_BAZAAR_CERT },
      googleWebClientId: '',
    },
    domains: { api: 'api.fixture.example', links: 'link.fixture.example', legal: 'fixture.example' },
    colors: {
      brand: { light: FIXTURE_BRAND_COLOR, dark: '#9DAAFF' },
      onBrand: { light: '#FFFFFF', dark: '#0B1240' },
      gradientStart: { light: FIXTURE_GRADIENT.start, dark: '#3DDCB0' },
      gradientEnd: { light: FIXTURE_GRADIENT.end, dark: '#7FA0FF' },
    },
    stores: {
      play: { listingUrl: FIXTURE_PLAY_LISTING, live: true },
      bazaar: { listingUrl: FIXTURE_BAZAAR_LISTING, live: true },
    },
    legal: {
      privacyUrl: 'https://fixture.example/privacy',
      termsUrl: 'https://fixture.example/terms',
      guidelinesUrl: 'https://fixture.example/rules',
      deleteAccountUrl: 'https://fixture.example/account/delete',
      childSafetyUrl: 'https://fixture.example/child-safety',
      supportUrl: 'https://fixture.example/help',
      supportEmail: 'help@fixture.example',
      securityEmail: 'security@fixture.example',
      processors: FIXTURE_PROCESSORS,
      operator: FIXTURE_OPERATOR,
      address: FIXTURE_ADDRESS,
      law: FIXTURE_LAW,
      inForceSince: FIXTURE_IN_FORCE_SINCE,
    },
    site: {
      highlights: [{ title: localized(FIXTURE_HIGHLIGHT, 'نکته‌ی یک', 'Birinci'), body: localized('Body one', 'متن یک', 'Metin bir') }],
      screenshots: [{ file: FIXTURE_SCREENSHOT, alt: localized('The deck', 'کارت‌ها', 'Kartlar') }],
    },
  };
}
