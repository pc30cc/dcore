import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { androidApplicationId, brandServes, searchedCountries, toPublicBrand } from '@app/shared';
import { BrandError, TEMPLATE_BRAND_ID, findBrandsDir, loadBrand } from '../src/index.js';

const brandsDir = findBrandsDir(import.meta.dirname);
const tmp = mkdtempSync(path.join(os.tmpdir(), 'brands-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

interface TemplateJson extends Record<string, unknown> {
  android: Record<string, unknown> & { package: string };
  domains: Record<string, unknown> & { api: string };
}

function readTemplate(): TemplateJson {
  return JSON.parse(readFileSync(path.join(brandsDir, TEMPLATE_BRAND_ID, 'brand.json'), 'utf8')) as TemplateJson;
}

function writeBrand(id: string, data: unknown): void {
  mkdirSync(path.join(tmp, id), { recursive: true });
  writeFileSync(path.join(tmp, id, 'brand.json'), JSON.stringify(data));
}

describe('loadBrand', () => {
  it('validates the template brand', () => {
    const brand = loadBrand({ brandId: TEMPLATE_BRAND_ID, brandsDir });
    expect(brand.id).toBe(TEMPLATE_BRAND_ID);
    expect(brand.locales).toContain(brand.defaultLocale);
    const pub = toPublicBrand(brand);
    expect(pub).not.toHaveProperty('ios');
    expect(pub.legal.supportEmail).toContain('@');
  });

  it('rejects an invalid brand with every issue listed', () => {
    const template = JSON.parse(readFileSync(path.join(brandsDir, TEMPLATE_BRAND_ID, 'brand.json'), 'utf8')) as Record<string, unknown>;
    writeBrand('broken', { ...template, id: 'broken', defaultLocale: 'de', colors: { brand: { light: 'red', dark: '#000000' } } });
    let message = '';
    try {
      loadBrand({ brandId: 'broken', brandsDir: tmp });
    } catch (error) {
      expect(error).toBeInstanceOf(BrandError);
      message = (error as Error).message;
    }
    expect(message).toMatch(/defaultLocale/);
    expect(message).toMatch(/colors\.brand\.light: must be #RRGGBB/);
    expect(message).toMatch(/colors\.onBrand/);
  });

  it('serves the countries it names, and every country when it names none', () => {
    const everywhere = loadBrand({ brandId: TEMPLATE_BRAND_ID, brandsDir });
    expect(toPublicBrand(everywhere)).not.toHaveProperty('countries');
    expect(brandServes(everywhere, 'TR')).toBe(true);
    expect(searchedCountries(everywhere, undefined)).toBeUndefined();
    expect(searchedCountries(everywhere, 'TR')).toEqual(['TR']);

    writeBrand('one-country', { ...readTemplate(), id: 'one-country', countries: ['IR'] });
    const iran = loadBrand({ brandId: 'one-country', brandsDir: tmp });
    expect(toPublicBrand(iran).countries).toEqual(['IR']);
    expect([brandServes(iran, 'IR'), brandServes(iran, 'TR')]).toEqual([true, false]);
    expect(searchedCountries(iran, undefined)).toEqual(['IR']);
    expect(searchedCountries(iran, 'IR')).toEqual(['IR']);
    expect(searchedCountries(iran, 'TR')).toEqual([]);

    for (const [i, countries] of [[], ['iran'], ['IR', 'IR']].entries()) {
      writeBrand(`countries-${i}`, { ...readTemplate(), id: `countries-${i}`, countries });
      expect(() => loadBrand({ brandId: `countries-${i}`, brandsDir: tmp }), JSON.stringify(countries)).toThrow(/countries/);
    }
  });

  it('rejects a brand whose id does not match its folder', () => {
    const template = JSON.parse(readFileSync(path.join(brandsDir, TEMPLATE_BRAND_ID, 'brand.json'), 'utf8')) as Record<string, unknown>;
    writeBrand('folder', { ...template, id: 'other' });
    expect(() => loadBrand({ brandId: 'folder', brandsDir: tmp })).toThrow(/expected "folder"/);
  });

  it('reads the store, signing and site settings', () => {
    const template = readTemplate();
    const fingerprint = 'ab:'.repeat(31) + 'cd';
    writeBrand('stores', {
      ...template,
      id: 'stores',
      android: { ...template.android, applicationId: { play: 'com.example.play' }, signingCertSha256: { play: fingerprint, bazaar: [] } },
      stores: { play: { listingUrl: 'https://play.google.com/store/apps/details?id=com.example.play', live: true }, bazaar: {} },
    });
    const brand = loadBrand({ brandId: 'stores', brandsDir: tmp });
    expect(brand.android?.signingCertSha256?.play).toEqual([fingerprint.toUpperCase()]);
    expect(brand.stores?.bazaar?.live).toBe(false);
    expect(androidApplicationId(brand, 'play')).toBe('com.example.play');
    expect(androidApplicationId(brand, 'bazaar')).toBe(template.android.package);
    const pub = toPublicBrand(brand);
    expect(pub.stores.play).toEqual({ live: true, listingUrl: 'https://play.google.com/store/apps/details?id=com.example.play' });
    expect(pub.apiDomain).toBe(template.domains.api);
    expect(pub).not.toHaveProperty('android');
  });

  it('rejects a live store without a listing, a bad fingerprint and asset paths outside the brand', () => {
    const template = readTemplate();
    writeBrand('badstores', {
      ...template,
      id: 'badstores',
      android: { ...template.android, signingCertSha256: { play: ['AB:CD'] } },
      stores: { bazaar: { live: true } },
      site: { screenshots: [{ file: '../other/shot.png', alt: { en: 'x' } }] },
    });
    let message = '';
    try {
      loadBrand({ brandId: 'badstores', brandsDir: tmp });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/stores\.bazaar\.listingUrl: a live store needs listingUrl/);
    expect(message).toMatch(/android\.signingCertSha256\.play/);
    expect(message).toMatch(/site\.screenshots\.0\.file/);
  });

  it('rejects path tricks in the brand id', () => {
    expect(() => loadBrand({ brandId: '../etc', brandsDir })).toThrow(BrandError);
  });

  it('reads the storage processors the privacy page lists, and keeps them off the public brand', () => {
    const template = readTemplate();
    const legal = template['legal'] as Record<string, unknown>;
    const country = { en: 'Country One', fa: 'کشور یک', tr: 'Birinci Ülke' };
    writeBrand('processors', { ...template, id: 'processors', legal: { ...legal, processors: [{ name: 'Store North', country, encrypted: true, holds: 'photos' }] } });
    const brand = loadBrand({ brandId: 'processors', brandsDir: tmp });
    // One hold reads as a list of one.
    expect(brand.legal.processors).toEqual([{ name: 'Store North', country, encrypted: true, holds: ['photos'] }]);
    expect(toPublicBrand(brand).legal).not.toHaveProperty('processors');
    // The template's own entry is neutral and valid; a brand may leave the list out.
    expect(loadBrand({ brandId: TEMPLATE_BRAND_ID, brandsDir }).legal.processors?.length).toBe(1);
    const { processors: _omitted, ...withoutProcessors } = legal;
    writeBrand('noprocessors', { ...template, id: 'noprocessors', legal: withoutProcessors });
    expect(loadBrand({ brandId: 'noprocessors', brandsDir: tmp }).legal.processors).toBeUndefined();

    writeBrand('badprocessors', {
      ...template,
      id: 'badprocessors',
      legal: {
        ...legal,
        processors: [
          { name: 'Store North', country: { en: 'Country One' }, encrypted: true, holds: 'photos' },
          { name: 'Store South', country, encrypted: 'yes', holds: [] },
          { name: 'Store West', country, encrypted: false, holds: ['videos'], region: 'x' },
        ],
      },
    });
    let message = '';
    try {
      loadBrand({ brandId: 'badprocessors', brandsDir: tmp });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/legal\.processors\.0\.country/);
    expect(message).toMatch(/legal\.processors\.1\.encrypted/);
    expect(message).toMatch(/legal\.processors\.1\.holds/);
    expect(message).toMatch(/legal\.processors\.2/);
  });

  it('reads who runs the app, the law of the terms and the day the legal pages come into force, and keeps them off the public brand', () => {
    const template = readTemplate();
    const legal = template['legal'] as Record<string, unknown>;
    const line = (en: string, fa: string, tr: string) => ({ en, fa, tr });
    const filled = {
      operator: line('Example Person', 'شخص نمونه', 'Örnek Kişi'),
      address: line('1 Example Street', 'خیابان نمونه', 'Örnek Sokak 1'),
      law: line('The law of Exampleland applies.', 'قانون کشور نمونه حاکم است.', 'Örnek Ülke hukuku geçerlidir.'),
      inForceSince: '2027-03-21',
    };
    const country = line('Country One', 'کشور یک', 'Birinci Ülke');
    writeBrand('legalnames', {
      ...template,
      id: 'legalnames',
      legal: { ...legal, ...filled, processors: [{ name: 'Text West', country, encrypted: false, holds: 'sms' }] },
    });
    const brand = loadBrand({ brandId: 'legalnames', brandsDir: tmp });
    expect(brand.legal).toMatchObject(filled);
    // The company that sends the text messages is one of the processors.
    expect(brand.legal.processors?.[0]?.holds).toEqual(['sms']);
    for (const name of Object.keys(filled)) expect(toPublicBrand(brand).legal, name).not.toHaveProperty(name);
    // The template leaves them out: nobody's name, address or law is made up in the repository.
    for (const name of Object.keys(filled)) expect(loadBrand({ brandId: TEMPLATE_BRAND_ID, brandsDir }).legal, name).not.toHaveProperty(name);

    // Written in every language or left out, and a real day.
    writeBrand('badlegalnames', {
      ...template,
      id: 'badlegalnames',
      legal: { ...legal, operator: { en: 'Example Person' }, address: line(' ', 'خیابان نمونه', 'Örnek Sokak 1'), law: 'The law of Exampleland applies.', inForceSince: '21-03-2027' },
    });
    let message = '';
    try {
      loadBrand({ brandId: 'badlegalnames', brandsDir: tmp });
    } catch (error) {
      expect(error).toBeInstanceOf(BrandError);
      message = (error as Error).message;
    }
    for (const field of ['operator', 'address', 'law', 'inForceSince']) expect(message, field).toMatch(new RegExp(`legal\\.${field}`));
  });

  it('refuses a storage processor that lists a hold twice (the privacy page prints the list as given)', () => {
    const template = readTemplate();
    const legal = template['legal'] as Record<string, unknown>;
    const country = { en: 'Country One', fa: 'کشور یک', tr: 'Birinci Ülke' };
    writeBrand('twiceprocessors', {
      ...template,
      id: 'twiceprocessors',
      legal: {
        ...legal,
        processors: [
          { name: 'Store North', country, encrypted: true, holds: ['backups', 'photos'] },
          { name: 'Store South', country, encrypted: true, holds: ['photos', 'photos', 'backups', 'backups'] },
        ],
      },
    });
    let message = '';
    try {
      loadBrand({ brandId: 'twiceprocessors', brandsDir: tmp });
    } catch (error) {
      expect(error).toBeInstanceOf(BrandError);
      message = (error as Error).message;
    }
    expect(message).toMatch(/legal\.processors\.1\.holds: lists a value more than once/);
    expect(message).not.toMatch(/legal\.processors\.0/);
  });
});
