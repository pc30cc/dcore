import { createHash } from 'node:crypto';
import { brandSchema, type Brand, type PublicBrand } from '@app/shared';
import { describe, expect, it } from 'vitest';
import { assetLinks } from '../src/lib/assetLinks';
import { brand, brandConfig, lightColor, lightGradient } from '../src/lib/brand';
import { contentSecurityPolicy, scriptHash } from '../src/lib/csp';
import { readSettings, SettingsError } from '../src/lib/settings';
import { PLAY_SUBSCRIPTIONS_URL, liveStores, storeOrder, subscriptionCentres } from '../src/lib/stores';

const fingerprint = (byte: string) => `${`${byte}:`.repeat(31)}${byte}`;

function brandWith(android: Record<string, unknown>): Brand {
  return brandSchema.parse({ ...brandConfig, android: { package: 'com.example.app', ...android } });
}

describe('assetLinks', () => {
  it('lists both store packages with their certificates', () => {
    const brand = brandWith({
      applicationId: { play: 'com.example.play', bazaar: 'com.example.bazaar' },
      signingCertSha256: { play: [fingerprint('aa'), fingerprint('BB')], bazaar: fingerprint('cc') },
    });
    expect(assetLinks(brand)).toEqual([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: { namespace: 'android_app', package_name: 'com.example.play', sha256_cert_fingerprints: [fingerprint('AA'), fingerprint('BB')] },
      },
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: { namespace: 'android_app', package_name: 'com.example.bazaar', sha256_cert_fingerprints: [fingerprint('CC')] },
      },
    ]);
  });

  it('merges the stores of one application id and drops a store without certificates', () => {
    const brand = brandWith({ signingCertSha256: { play: [fingerprint('AA')], bazaar: [fingerprint('AA'), fingerprint('DD')] } });
    expect(assetLinks(brand)).toEqual([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: { namespace: 'android_app', package_name: 'com.example.app', sha256_cert_fingerprints: [fingerprint('AA'), fingerprint('DD')] },
      },
    ]);
    expect(assetLinks(brandWith({ signingCertSha256: { play: [], bazaar: [fingerprint('EE')] } }))).toHaveLength(1);
  });

  it('is empty when brand.json has no certificates', () => {
    expect(assetLinks(brandWith({}))).toEqual([]);
    expect(assetLinks(brandWith({ signingCertSha256: { play: [], bazaar: [] } }))).toEqual([]);
    expect(assetLinks(brandConfig)).toEqual([]);
  });
});

describe('build settings', () => {
  it('defaults to the brand API, no Google button, 30 days of grace and 730 days for closed support requests', () => {
    expect(readSettings({}, brandConfig)).toEqual({
      apiOrigin: `https://${brandConfig.domains.api}`,
      googleWebClientId: undefined,
      deletionGraceDays: 30,
      supportClosedDays: 730,
    });
  });

  it('takes an API origin, plain http only for localhost', () => {
    expect(readSettings({ PUBLIC_API_ORIGIN: 'https://staging-api.example.com/' }, brandConfig).apiOrigin).toBe('https://staging-api.example.com');
    expect(readSettings({ PUBLIC_API_ORIGIN: 'http://localhost:3000' }, brandConfig).apiOrigin).toBe('http://localhost:3000');
    expect(() => readSettings({ PUBLIC_API_ORIGIN: 'http://api.example.com' }, brandConfig)).toThrow(SettingsError);
    expect(() => readSettings({ PUBLIC_API_ORIGIN: 'https://api.example.com/v1' }, brandConfig)).toThrow(/without a path/);
    expect(() => readSettings({ PUBLIC_API_ORIGIN: 'api.example.com' }, brandConfig)).toThrow(/not a URL/);
  });

  it('checks the Google client id and the grace period', () => {
    const id = '123-abc.apps.googleusercontent.com';
    expect(readSettings({ PUBLIC_GOOGLE_WEB_CLIENT_ID: id }, brandConfig).googleWebClientId).toBe(id);
    expect(readSettings({}, brandWith({ googleWebClientId: id })).googleWebClientId).toBe(id);
    expect(() => readSettings({ PUBLIC_GOOGLE_WEB_CLIENT_ID: 'not-a-client' }, brandConfig)).toThrow(SettingsError);
    expect(readSettings({ PUBLIC_DELETION_GRACE_DAYS: '14' }, brandConfig).deletionGraceDays).toBe(14);
    expect(() => readSettings({ PUBLIC_DELETION_GRACE_DAYS: '0' }, brandConfig)).toThrow(SettingsError);
    expect(() => readSettings({ PUBLIC_DELETION_GRACE_DAYS: '2.5' }, brandConfig)).toThrow(SettingsError);
  });

  it('reads the days a closed support request is kept: 730 by default, whole days from 30 to 3650', () => {
    expect(readSettings({}, brandConfig).supportClosedDays).toBe(730);
    expect(readSettings({ PUBLIC_SUPPORT_CLOSED_DAYS: ' 365 ' }, brandConfig).supportClosedDays).toBe(365);
    expect(readSettings({ PUBLIC_SUPPORT_CLOSED_DAYS: '30' }, brandConfig).supportClosedDays).toBe(30);
    expect(readSettings({ PUBLIC_SUPPORT_CLOSED_DAYS: '3650' }, brandConfig).supportClosedDays).toBe(3650);
    for (const bad of ['29', '3651', '2.5', 'two years', '-730']) {
      expect(() => readSettings({ PUBLIC_SUPPORT_CLOSED_DAYS: bad }, brandConfig), bad).toThrow(SettingsError);
    }
  });
});

describe('stores', () => {
  const base: PublicBrand['stores'] = {
    play: { live: true, listingUrl: 'https://play.example/app' },
    bazaar: { live: false, listingUrl: 'https://bazaar.example/app' },
  };
  const brand = (stores: PublicBrand['stores']) => ({ stores }) as PublicBrand;

  it('shows only live stores, Cafe Bazaar first in Persian', () => {
    expect(storeOrder('fa')).toEqual(['bazaar', 'play']);
    expect(storeOrder('en')).toEqual(['play', 'bazaar']);
    expect(liveStores(brand(base), 'fa')).toEqual([{ id: 'play', listingUrl: 'https://play.example/app' }]);
    expect(liveStores(brand({ ...base, bazaar: { live: true, listingUrl: 'https://bazaar.example/app' } }), 'fa').map((s) => s.id)).toEqual(['bazaar', 'play']);
    expect(liveStores(brand({}), 'en')).toEqual([]);
  });

  it('names a subscription centre for each configured store', () => {
    expect(subscriptionCentres(brand(base), 'en')).toEqual([
      { id: 'play', url: PLAY_SUBSCRIPTIONS_URL },
      { id: 'bazaar', url: undefined },
    ]);
    expect(subscriptionCentres(brand({ bazaar: { live: true, subscriptionsUrl: 'https://bazaar.example/subs' } }), 'en')).toEqual([
      { id: 'bazaar', url: 'https://bazaar.example/subs' },
    ]);
    // A brand that names no store still tells subscribers of both where to cancel.
    expect(subscriptionCentres(brand({}), 'fa').map((c) => c.id)).toEqual(['bazaar', 'play']);
  });
});

describe('content security policy', () => {
  it('allows inline scripts only by hash and forms only to the given origin', () => {
    const source = 'console.log(1)';
    expect(scriptHash(source)).toBe(`'sha256-${createHash('sha256').update(source).digest('base64')}'`);
    const policy = contentSecurityPolicy({ inlineScripts: [source], formAction: ['https://api.example.com'] });
    expect(policy).toContain(`script-src ${scriptHash(source)}`);
    expect(policy).toContain("form-action https://api.example.com 'self'");
    expect(policy).toContain("frame-src 'none'");
    expect(contentSecurityPolicy()).toContain("script-src 'none'");
    expect(contentSecurityPolicy()).toContain("form-action 'none'");
    expect(contentSecurityPolicy({ google: true })).toContain('https://accounts.google.com/gsi/client');
  });
});

describe('brand colours on a light page', () => {
  it('takes a role’s light variant, else the fallback', () => {
    const colors = { gradientStart: { light: '#0A7A5C', dark: '#3DDCB0' }, gradientMid: { dark: '#FFFFFF' }, gradientEnd: '#1F4FD1', odd: { light: 'teal' } };
    expect(lightColor(colors, 'gradientStart', '#000000')).toBe('#0A7A5C');
    expect(lightColor(colors, 'gradientMid', '#123456')).toBe('#123456');
    expect(lightColor(colors, 'gradientEnd', '#123456')).toBe('#123456');
    expect(lightColor(colors, 'odd', '#123456')).toBe('#123456');
    expect(lightColor(colors, 'missing', '#123456')).toBe('#123456');
  });

  it('draws the gradient from the brand’s stops, the brand colour standing in for a missing one', () => {
    expect(lightGradient({ brand: { light: '#3346C8', dark: '#9DAAFF' }, gradientStart: { light: '#0A7A5C', dark: '#000000' } })).toEqual({
      start: '#0A7A5C',
      mid: '#3346C8',
      end: '#3346C8',
    });
    // The template brand names all three.
    expect(lightGradient()).toEqual({ start: '#7B2BFF', mid: '#C21FD0', end: '#E0157A' });
    expect(lightGradient({})).toEqual({ start: brand.colors.brand.light, mid: brand.colors.brand.light, end: brand.colors.brand.light });
  });
});
