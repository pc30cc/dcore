import { createHmac, hkdfSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CAMPAIGN_OPEN_SIG,
  adminConfigKeys,
  adminFlagWriteSchema,
  campaignDeeplink,
  campaignIdSchema,
  campaignOpenedBodySchema,
  campaignTextSchema,
  deckPreviewBandNearKm,
  deckPreviewDistanceOf,
  deckPreviewDistances,
  campaignLinkOf,
  campaignTextNamesStore,
  dedicatedConfigKeys,
  flagKeyNamesStore,
  inQuietWindow,
  isLockedResource,
  pushDataSchema,
  pushPayload,
} from '../../src/index.js';
import {
  afterQuiet,
  appTexts,
  campaignOpenKey,
  campaignOpenSig,
  campaignOpenSigMatches,
  flagApplies,
  flagBucket,
  localDayKey,
  zonedInstant,
  zoneOffsetMs,
} from '../../src/server/index.js';

describe('growth rules', () => {
  it('keep the flag bucket of GET /v1/me (sha256 of "<key>:<user id>", first four bytes mod 100)', () => {
    expect(flagBucket('x.test', '1287390234923410099')).toBe(flagBucket('x.test', '1287390234923410099'));
    const buckets = new Set(Array.from({ length: 400 }, (_, i) => flagBucket('x.test', String(1_000_000 + i))));
    expect(buckets.size).toBeGreaterThan(90);
    const on = (rules: unknown, subject: Parameters<typeof flagApplies>[1]) => flagApplies({ key: 'k', enabled: true, rolloutPct: 100, rules }, subject);
    expect(on({ countries: ['IR'], stores: [2], min_version: 10, max_version: 20 }, { userId: '1', country: 'IR', storeCode: 2, versionCode: 15 })).toBe(true);
    expect(on({ max_version: 20 }, { userId: '1', versionCode: 21 })).toBe(false);
    expect(on({ plans: ['plus'] }, { userId: '1' })).toBe(false);
    expect(on({ plans: ['plus'] }, { userId: '1', planKey: 'plus' })).toBe(true);
    expect(flagApplies({ key: 'k', enabled: true, rolloutPct: 0, rules: {} }, { userId: '1' })).toBe(false);
  });

  it('band preview distances, and refuse control and format characters in campaign texts and flag notes', () => {
    expect([0, 4.9, 5, 9.99, 24, 49, 99, 100, 1_500].map((km) => deckPreviewDistanceOf(km))).toEqual(['5', '5', '10', '10', '25', '50', '100', 'far', 'far']);
    expect(deckPreviewDistanceOf(null)).toBeNull();
    // Each band's near edge is the previous bound (0 for the first).
    expect(deckPreviewDistances.map((band) => deckPreviewBandNearKm(band))).toEqual([0, 5, 10, 25, 50, 100]);
    expect(campaignTextSchema.safeParse({ title: 'Hi\u0000', body: 'x' }).success).toBe(false);
    expect(campaignTextSchema.safeParse({ title: '\u202eHi', body: 'x' }).success).toBe(false);
    expect(campaignTextSchema.safeParse({ title: 'Two\nlines', body: 'x' }).success).toBe(false);
    expect(campaignTextSchema.safeParse({ title: 'Hi', body: 'Two\nlines' }).success).toBe(true);
    expect(campaignTextSchema.safeParse({ title: 'می\u200cخواهی', body: 'x' }).success).toBe(true);
    expect(adminFlagWriteSchema.safeParse({ description: 'a\u0007', enabled: true, percent: 1, rules: {} }).success).toBe(false);
    expect(campaignIdSchema.safeParse('2147483647').success).toBe(true);
    expect(campaignIdSchema.safeParse('2147483648').success).toBe(false);
  });

  it('keep flag keys neutral and campaign texts to their own store', () => {
    expect(flagKeyNamesStore('google.play.offer')).toBe(true);
    expect(flagKeyNamesStore('cafe_bazaar_promo')).toBe(true);
    expect(flagKeyNamesStore('x.new_chat')).toBe(false);
    expect(flagKeyNamesStore('bazaar.promo')).toBe(true);
    expect(flagKeyNamesStore('x.bazaar_only')).toBe(true);
    expect(flagKeyNamesStore('x.bazaars')).toBe(false);
    expect(campaignTextNamesStore('Now on Google Play', 'play')).toBe(false);
    expect(campaignTextNamesStore('Now on Google Play', 'bazaar')).toBe(true);
    expect(campaignTextNamesStore('بیا در کافه بازار', 'play')).toBe(true);
    expect(campaignTextNamesStore('Get it on myket', 'bazaar')).toBe(true);
  });

  it('round-trip the in-app destinations and read unknown paths as Discover', () => {
    expect(campaignDeeplink({ to: 'plans', plan: 'plus' })).toBe('/store?plan=plus');
    expect(campaignLinkOf('/store?plan=plus')).toEqual({ to: 'plans', plan: 'plus' });
    expect(campaignLinkOf('/store?offer=spring')).toEqual({ to: 'plans' });
    expect(campaignLinkOf('/profile/edit')).toEqual({ to: 'profile_edit' });
    expect(campaignLinkOf('/nowhere')).toEqual({ to: 'discover' });
  });

  it('keep the offer push fixture the app reads on a destination of the closed set', () => {
    const offer = JSON.parse(readFileSync(new URL('../../fixtures/push/offer.json', import.meta.url), 'utf8')) as { deeplink: string };
    expect(campaignDeeplink(campaignLinkOf(offer.deeplink))).toBe(offer.deeplink);
    expect(campaignLinkOf(offer.deeplink)).toEqual({ to: 'plans', plan: 'plus' });
  });

  it('prove a campaign open with a MAC of the campaign and the recipient under a key derived from the public-id key', () => {
    const secret = Buffer.alloc(32, 7).toString('base64url');
    const key = campaignOpenKey(secret);
    // HKDF-SHA256 under its own label: never the public-id key itself.
    expect(key.equals(Buffer.from(hkdfSync('sha256', Buffer.alloc(32, 7), Buffer.alloc(0), 'campaign-open-sig/v1', 32)))).toBe(true);
    expect(key.equals(Buffer.from(secret, 'base64url'))).toBe(false);
    const sig = campaignOpenSig(key, '42', '1287390234923410099');
    expect(sig).toBe(createHmac('sha256', key).update('42:1287390234923410099').digest().subarray(0, 12).toString('base64url'));
    expect(sig).toMatch(CAMPAIGN_OPEN_SIG);
    expect(sig).not.toContain('1287390234923410099');
    expect(campaignOpenSig(key, '42', '1287390234923410099')).toBe(sig);
    // Only this person's proof for this campaign matches, under this key.
    expect(campaignOpenSigMatches(key, '42', '1287390234923410099', sig)).toBe(true);
    expect(campaignOpenSigMatches(key, '42', '1287390234923410098', sig)).toBe(false);
    expect(campaignOpenSigMatches(key, '43', '1287390234923410099', sig)).toBe(false);
    expect(campaignOpenSigMatches(campaignOpenKey(Buffer.alloc(32, 8).toString('base64url')), '42', '1287390234923410099', sig)).toBe(false);
    // Anything malformed is no proof, without an exception.
    for (const bad of [undefined, null, 42, '', sig.slice(1), `${sig}A`, `${sig.slice(0, 15)}=`, sig.toUpperCase() === sig ? sig.toLowerCase() : sig.toUpperCase()]) {
      expect(campaignOpenSigMatches(key, '42', '1287390234923410099', bad)).toBe(false);
    }
    expect(() => campaignOpenKey('short')).toThrow(RangeError);
  });

  it('carry the open proof in the offer push and the open report as the fixtures show it, and never in a test push', () => {
    const read = (path: string) => JSON.parse(readFileSync(new URL(`../../fixtures/${path}`, import.meta.url), 'utf8')) as Record<string, string>;
    const offer = read('push/offer.json');
    const body = read('requests/campaign-opened.json');
    expect(offer['openSig']).toMatch(CAMPAIGN_OPEN_SIG);
    expect(campaignOpenedBodySchema.parse(body)).toEqual({ openSig: offer['openSig'] });
    expect(pushDataSchema.parse(offer)).toEqual(offer);
    // A campaign push carries it; the test push (campaign 0) goes without one.
    const text = { title: 'a', body: 'b' };
    expect(pushPayload('offer', { campaignId: '42', deeplink: '/', openSig: offer['openSig'] }, { text, ttlSeconds: 60 }).data).toEqual({ type: 'offer', campaignId: '42', deeplink: '/', openSig: offer['openSig'] });
    expect(pushPayload('offer', { campaignId: '0', deeplink: '/' }, { text, ttlSeconds: 60 }).data).toEqual({ type: 'offer', campaignId: '0', deeplink: '/' });
    expect(() => pushPayload('offer', { campaignId: '42', deeplink: '/', openSig: 'not a proof' }, { text, ttlSeconds: 60 })).toThrow();
    expect(campaignOpenedBodySchema.safeParse({}).success).toBe(false);
    expect(campaignOpenedBodySchema.safeParse({ openSig: offer['openSig'], userId: '1' }).success).toBe(false);
  });

  it('own their settings keys apart from the generic settings route, and lock the offers switch texts', () => {
    expect(dedicatedConfigKeys.filter((key) => Object.hasOwn(adminConfigKeys, key))).toEqual([]);
    expect(isLockedResource('settings_notifications_offers')).toBe(true);
    expect(Object.hasOwn(appTexts, 'settings_notifications_offers')).toBe(true);
    // The switch's supporting line is a notification channel text: never in the catalogue, so never overridden.
    expect(Object.hasOwn(appTexts, 'push_channel_offers_about')).toBe(false);
  });
});

describe('zone arithmetic', () => {
  it('finds instants of wall times, also across DST and at the edges of the day line', () => {
    expect(new Date(zonedInstant('2026-03-21', 9 * 60, 'Asia/Tehran')).toISOString()).toBe('2026-03-21T05:30:00.000Z');
    expect(new Date(zonedInstant('2026-07-01', 9 * 60, 'America/New_York')).toISOString()).toBe('2026-07-01T13:00:00.000Z');
    expect(new Date(zonedInstant('2026-01-15', 9 * 60, 'America/New_York')).toISOString()).toBe('2026-01-15T14:00:00.000Z');
    // 02:30 does not exist on 2026-03-08 in New York: the time after the gap.
    expect(new Date(zonedInstant('2026-03-08', 150, 'America/New_York')).toISOString()).toBe('2026-03-08T07:30:00.000Z');
    // 01:30 happens twice on 2026-11-01: the first one (EDT).
    expect(new Date(zonedInstant('2026-11-01', 90, 'America/New_York')).toISOString()).toBe('2026-11-01T05:30:00.000Z');
    expect(new Date(zonedInstant('2026-06-10', 600, 'Etc/GMT-14')).toISOString()).toBe('2026-06-09T20:00:00.000Z');
    expect(new Date(zonedInstant('2026-06-10', 600, 'Pacific/Kiritimati')).toISOString()).toBe('2026-06-09T20:00:00.000Z');
    expect(zoneOffsetMs(Date.parse('2026-06-10T00:00:00Z'), 'Europe/Istanbul')).toBe(3 * 3_600_000);
    expect(localDayKey(Date.parse('2026-06-10T22:00:00Z'), 'Asia/Tehran')).toBe('20260611');
  });

  it('moves a time inside the quiet hours to their end, across midnight', () => {
    const quiet = { start: 22 * 60, end: 9 * 60 };
    expect(inQuietWindow(23 * 60, quiet)).toBe(true);
    expect(inQuietWindow(8 * 60, quiet)).toBe(true);
    expect(inQuietWindow(12 * 60, quiet)).toBe(false);
    expect(inQuietWindow(12 * 60, null)).toBe(false);
    expect(new Date(afterQuiet(Date.parse('2026-06-10T03:00:00Z'), 'UTC', quiet)).toISOString()).toBe('2026-06-10T09:00:00.000Z');
    expect(new Date(afterQuiet(Date.parse('2026-06-10T23:00:00Z'), 'UTC', quiet)).toISOString()).toBe('2026-06-11T09:00:00.000Z');
    expect(afterQuiet(Date.parse('2026-06-10T12:00:00Z'), 'UTC', quiet)).toBe(Date.parse('2026-06-10T12:00:00Z'));
  });
});
