import type { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_CONFIG_BOUNDS, SPAM_BOUNDS, SPAM_DEFAULT, appConfigFallbacks, parseAppConfigValue, sharedDeviceCounts, sharedDeviceDetails } from '../../src/index.js';
import { composeId } from '../../src/ids.js';
import {
  COPIED_KEEP_CHARS,
  COPIED_MIN_CHARS,
  COPIED_SAMPLE_MAX,
  EARLY_LINKS_WINDOW_SECONDS,
  SPAM_FIRED_TTL_SECONDS,
  SPAM_QUIET_TTL_SECONDS,
  SPAM_SWIPES_TTL_SECONDS,
  claimDetectorFiring,
  copiedSample,
  copiedTextCounts,
  countSwipes,
  createKeys,
  earlyConversation,
  earlyLinkText,
  isLikeBurst,
  keepSentRequest,
  likeBurstCrossed,
  normaliseCopiedText,
  preparePatternText,
  quietDetector,
  releaseDetectorFiring,
  spamHour,
} from '../../src/server/index.js';
import { dropPrefix, hasRedis, testPrefix, testRedis } from './support.js';

/**
 * The automatic spam detectors' shared parts: the setting and its bounds,
 * what the copied-messages detector compares, when an hour of swipes is a
 * like burst (and when a batch crosses into one), and the Valkey side:
 * the hour's counters and the firing check (once a day, quiet after a
 * report closed with no violation).
 */

describe('the spam setting', () => {
  it('has the panel’s bounds and a default inside them', () => {
    expect(ADMIN_CONFIG_BOUNDS.spam).toEqual(SPAM_BOUNDS);
    expect(SPAM_BOUNDS).toEqual({
      likeBurstMinSwipes: { min: 50, max: 2_000 },
      likeBurstRatio: { min: 0.8, max: 1 },
      copiedConversations: { min: 3, max: 50 },
      earlyLinksConversations: { min: 2, max: 20 },
      earlyLinksHours: { min: 1, max: 168 },
      sharedDeviceAccounts: { min: 2, max: 20 },
      sharedDeviceDays: { min: 1, max: 365 },
    });
    expect(parseAppConfigValue('spam', SPAM_DEFAULT)).toEqual({
      likeBurst: { minSwipes: 200, ratio: 0.95 },
      copied: { conversations: 8 },
      earlyLinks: { conversations: 4, hours: 48 },
      sharedDevice: { accounts: 3, days: 30 },
      autoShadowban: false,
      confirmPatterns: true,
    });
    expect(appConfigFallbacks.spam).toEqual(SPAM_DEFAULT);
  });

  it('reads the early-links and shared-device thresholds and the confirm switch as their defaults in a value stored without them', () => {
    const stored = { likeBurst: { minSwipes: 300, ratio: 0.9 }, copied: { conversations: 12 }, autoShadowban: true };
    const parsed = parseAppConfigValue('spam', stored);
    expect(parsed).toEqual({ ...stored, earlyLinks: { conversations: 4, hours: 48 }, sharedDevice: { accounts: 3, days: 30 }, confirmPatterns: true });
    expect(parseAppConfigValue('spam', { ...stored, confirmPatterns: false }).confirmPatterns).toBe(false);
    // Each read its own copy.
    parsed.earlyLinks.conversations = 9;
    expect(parseAppConfigValue('spam', stored).earlyLinks.conversations).toBe(4);
    expect(parseAppConfigValue('spam', { ...stored, earlyLinks: { conversations: 6, hours: 12 } })).toMatchObject({ earlyLinks: { conversations: 6, hours: 12 }, sharedDevice: { accounts: 3, days: 30 } });
  });

  it('refuses a value out of bounds or with keys of its own', () => {
    const value = (patch: object) => ({ ...SPAM_DEFAULT, ...patch });
    expect(() => parseAppConfigValue('spam', value({ likeBurst: { minSwipes: 49, ratio: 0.95 } }))).toThrow();
    expect(() => parseAppConfigValue('spam', value({ likeBurst: { minSwipes: 200, ratio: 0.79 } }))).toThrow();
    expect(() => parseAppConfigValue('spam', value({ likeBurst: { minSwipes: 200.5, ratio: 0.95 } }))).toThrow();
    expect(() => parseAppConfigValue('spam', value({ copied: { conversations: 51 } }))).toThrow();
    expect(() => parseAppConfigValue('spam', value({ autoShadowban: 'yes' }))).toThrow();
    expect(() => parseAppConfigValue('spam', value({ confirmPatterns: 'no' }))).toThrow();
    expect(() => parseAppConfigValue('spam', value({ confirmPatterns: null }))).toThrow();
    expect(() => parseAppConfigValue('spam', value({ extra: 1 }))).toThrow();
    expect(() => parseAppConfigValue('spam', value({ earlyLinks: { conversations: 1, hours: 48 } }))).toThrow();
    expect(() => parseAppConfigValue('spam', value({ earlyLinks: { conversations: 21, hours: 48 } }))).toThrow();
    expect(() => parseAppConfigValue('spam', value({ earlyLinks: { conversations: 4, hours: 0 } }))).toThrow();
    expect(() => parseAppConfigValue('spam', value({ earlyLinks: { conversations: 4, hours: 169 } }))).toThrow();
    expect(() => parseAppConfigValue('spam', value({ earlyLinks: { conversations: 4 } }))).toThrow();
    expect(() => parseAppConfigValue('spam', value({ earlyLinks: { conversations: 4, hours: 48, extra: 1 } }))).toThrow();
    expect(() => parseAppConfigValue('spam', value({ sharedDevice: { accounts: 1, days: 30 } }))).toThrow();
    expect(() => parseAppConfigValue('spam', value({ sharedDevice: { accounts: 21, days: 30 } }))).toThrow();
    expect(() => parseAppConfigValue('spam', value({ sharedDevice: { accounts: 3, days: 0 } }))).toThrow();
    expect(() => parseAppConfigValue('spam', value({ sharedDevice: { accounts: 3, days: 366 } }))).toThrow();
    expect(() => parseAppConfigValue('spam', value({ sharedDevice: { accounts: 3.5, days: 30 } }))).toThrow();
    expect(parseAppConfigValue('spam', value({ likeBurst: { minSwipes: 2_000, ratio: 1 }, copied: { conversations: 3 }, autoShadowban: true }))).toMatchObject({ autoShadowban: true });
    expect(
      parseAppConfigValue('spam', value({ earlyLinks: { conversations: 2, hours: 1 }, sharedDevice: { accounts: 20, days: 365 } })),
    ).toMatchObject({ earlyLinks: { conversations: 2, hours: 1 }, sharedDevice: { accounts: 20, days: 365 } });
  });
});

describe('early links', () => {
  it('counts a link or a contact, whatever else the text has, and never money words alone', () => {
    for (const text of [
      'see https://example.org/x',
      'find me at www.example.org',
      'my site is example.com',
      'call me on 0912 345 6789',
      'شماره\u200cام ۰۹۱۲۳۴۵۶۷۸۹ است',
      'write to me@example.org',
      'send usdt to my wallet, details on example.io',
    ]) {
      expect(earlyLinkText(text), text).toBe(true);
    }
    for (const text of ['send me usdt to my wallet', 'my paypal is open', 'hello there, how are you?', 'see you at 7']) {
      expect(earlyLinkText(text), text).toBe(false);
    }
  });

  it('counts a messenger link, phone numbers written loosely, payment details and a handle, and never a date, a word ending in .me or a request for money', () => {
    for (const text of [
      't.me/kim',
      't[.]me/kim',
      'wa.me/989123456789',
      'see kimsplace.me',
      '(0912) 345 6789',
      '0912\u200c345\u200c6789',
      '912 345 6789',
      'card 6037 9975 9988 6745',
      'IR12 0170 0000 0012 3456 7890 01',
      'sheba: 120170000000123456789001',
      'usdt to TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
      'ig: john_k',
      '@john_k',
    ]) {
      expect(earlyLinkText(text), text).toBe(true);
      expect(earlyLinkText(preparePatternText(text)), text).toBe(true);
    }
    for (const text of [
      'on 12.05.2024 10:30',
      'nice to meet you.me too',
      'salam.to chetori?',
      'ASP.NET/C# developer',
      'send me usdt, IBAN please',
      'send me 50 dollars',
      'پول قرض بده',
      'do you have insta?',
      '6037 9912 3456 7890',
    ]) {
      expect(earlyLinkText(text), text).toBe(false);
      expect(earlyLinkText(preparePatternText(text)), text).toBe(false);
    }
  });

  it('never counts an amount written in thousands groups, and counts a phone number beside it', () => {
    for (const text of [
      'it costs ۱۰۰.۰۰۰.۰۰۰ تومان',
      'rent is 1.000.000.000 TL a year',
      '100 000 000 toman for the car',
      '۱۰۰٬۰۰۰٬۰۰۰',
      '١٠٠.٠٠٠.٠٠٠',
      'about 1,000,000,000.50',
    ]) {
      expect(earlyLinkText(text), text).toBe(false);
    }
    for (const text of ['09121234567', '+98 912 123 4567', '0912 123 4567', '+90 532 123 45 67', '۰۹۱۲۱۲۳۴۵۶۷', '100 000 000 toman, call 0912 123 4567']) {
      expect(earlyLinkText(text), text).toBe(true);
    }
  });

  it('counts a conversation as new while its match is younger than the hours, from the time its id carries', () => {
    const now = Date.UTC(2026, 11, 12, 10, 0);
    const matchAt = (ms: number) => composeId({ ms, generator: 3, sequence: 1 }).toString();
    expect(earlyConversation(matchAt(now - 47 * 3_600_000), 48, now)).toBe(true);
    expect(earlyConversation(matchAt(now - 48 * 3_600_000 + 1), 48, now)).toBe(true);
    expect(earlyConversation(matchAt(now - 48 * 3_600_000), 48, now)).toBe(false);
    expect(earlyConversation(matchAt(now - 2 * 3_600_000), 1, now)).toBe(false);
  });
});

describe('a shared device', () => {
  it('says its count is a lower bound of the accounts that used the device, and reads it back', () => {
    expect(sharedDeviceDetails(3, 30)).toBe('shared_device: at least 3 accounts used this device in the last 30 days');
    expect(sharedDeviceCounts(sharedDeviceDetails(3, 30))).toEqual({ accounts: 3, days: 30 });
    expect(sharedDeviceCounts(sharedDeviceDetails(20, 365))).toEqual({ accounts: 20, days: 365 });
    for (const other of [null, undefined, '', 'shared_device: 3 accounts made on one phone in 30 days', `${sharedDeviceDetails(3, 30)}.`, 'He keeps writing to me']) {
      expect(sharedDeviceCounts(other), String(other)).toBeNull();
    }
  });
});

describe('copied messages', () => {
  const text = 'Add me on my other account, the link is in my bio';

  it('compares texts without case, digits, spaces, punctuation, emoji or invisible marks', () => {
    const base = normaliseCopiedText(text);
    expect(base).toBe('addmeonmyotheraccountthelinkisinmybio');
    for (const variant of [
      'ADD ME on my other account!!! the link is in my bio',
      'Add me on my other account, the link is in my bio 123',
      'Add me on my other account, the link is in my bio \u{1F60D}\u{1F44D}\u{1F3FD}',
      'Add\u200b me on my other account, the link is in my bio\u200f',
      'Add me on my other account, the link is in my bio 1️⃣ \u{1F1EE}\u{1F1F7}',
      'Ａｄｄ me on my other account, the link is in my bio',
    ]) {
      expect(normaliseCopiedText(variant), variant).toBe(base);
    }
    expect(normaliseCopiedText('Add me on another account, the link is in my bio')).not.toBe(base);
    expect(normaliseCopiedText('سلام، شماره‌ام را در بیو گذاشته‌ام ۰۹۱۲')).toBe(normaliseCopiedText('سلام شماره‌ام را در بیو گذاشته‌ام'));
    expect(Array.from(normaliseCopiedText('a'.repeat(COPIED_KEEP_CHARS + 50)))).toHaveLength(COPIED_KEEP_CHARS);
  });

  it('counts only a text long enough, with something left once normalised', () => {
    expect(copiedTextCounts(text)).toBe(true);
    expect(copiedTextCounts('a'.repeat(COPIED_MIN_CHARS - 1))).toBe(false);
    expect(copiedTextCounts(`  ${'a'.repeat(COPIED_MIN_CHARS - 1)}  `)).toBe(false);
    expect(copiedTextCounts('a'.repeat(COPIED_MIN_CHARS))).toBe(true);
    expect(copiedTextCounts('1234567890 !!! ??? 1234567890 \u{1F600}\u{1F600}\u{1F600}')).toBe(false);
  });

  it('keeps a trimmed sample of at most 300 code points', () => {
    expect(copiedSample(`  ${text}\n`)).toBe(text);
    expect(Array.from(copiedSample('\u{1F600}'.repeat(COPIED_SAMPLE_MAX + 5)))).toHaveLength(COPIED_SAMPLE_MAX);
  });
});

describe('a like burst', () => {
  const rule = { minSwipes: 200, ratio: 0.95 };

  it('is enough swipes of the hour with at least the share of likes, compared exactly', () => {
    expect(isLikeBurst({ swipes: 200, likes: 190 }, rule)).toBe(true);
    expect(isLikeBurst({ swipes: 200, likes: 189 }, rule)).toBe(false);
    expect(isLikeBurst({ swipes: 199, likes: 199 }, rule)).toBe(false);
    expect(isLikeBurst({ swipes: 1_000, likes: 1_000 }, { minSwipes: 50, ratio: 1 })).toBe(true);
    expect(isLikeBurst({ swipes: 1_000, likes: 999 }, { minSwipes: 50, ratio: 1 })).toBe(false);
  });

  it('is crossed only by the batch that makes it one', () => {
    expect(likeBurstCrossed({ swipes: 200, likes: 190 }, { like: 1, superlike: 0, pass: 0 }, rule)).toBe(true);
    expect(likeBurstCrossed({ swipes: 201, likes: 191 }, { like: 1, superlike: 0, pass: 0 }, rule)).toBe(false);
    expect(likeBurstCrossed({ swipes: 210, likes: 200 }, { like: 0, superlike: 0, pass: 10 }, rule)).toBe(false);
    // A batch that takes the hour past the swipes needed crosses it; one already over the line before it does not.
    expect(likeBurstCrossed({ swipes: 220, likes: 210 }, { like: 25, superlike: 5, pass: 0 }, rule)).toBe(true);
    expect(likeBurstCrossed({ swipes: 220, likes: 210 }, { like: 20, superlike: 0, pass: 0 }, rule)).toBe(false);
    expect(likeBurstCrossed({ swipes: 150, likes: 150 }, { like: 10, superlike: 0, pass: 0 }, rule)).toBe(false);
  });

  it('counts the hour since the epoch', () => {
    expect(spamHour(0)).toBe(0);
    expect(spamHour(3_600_000 * 5 + 3_599_999)).toBe(5);
  });
});

describe.skipIf(!hasRedis)('the detectors in Valkey', () => {
  let redis: Redis;
  const prefix = testPrefix();
  const keys = createKeys(prefix);

  beforeAll(() => {
    redis = testRedis();
  });
  afterAll(async () => {
    await dropPrefix(redis, prefix);
    await redis.quit();
  });

  it('counts an hour of swipes and likes beside the day’s counters, expiring', async () => {
    const now = Date.UTC(2026, 11, 12, 10, 30);
    expect(await countSwipes(redis, keys, '41', { like: 0, superlike: 0, pass: 0 }, now)).toBeNull();
    expect(await countSwipes(redis, keys, '41', { like: 3, superlike: 1, pass: 2 }, now)).toEqual({ swipes: 6, likes: 4 });
    expect(await countSwipes(redis, keys, '41', { like: 1, superlike: 0, pass: 0 }, now + 60_000)).toEqual({ swipes: 7, likes: 5 });
    // The next hour starts again.
    expect(await countSwipes(redis, keys, '41', { like: 1, superlike: 0, pass: 0 }, now + 3_600_000)).toEqual({ swipes: 1, likes: 1 });
    const ttl = await redis.ttl(keys.spamSwipes('41', spamHour(now)));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(SPAM_SWIPES_TTL_SECONDS);
  });

  it('fires once a day, gives the firing back, and stays quiet after a no-violation close', async () => {
    expect(await claimDetectorFiring(redis, keys, 'like_burst', '42')).toBe(true);
    expect(await claimDetectorFiring(redis, keys, 'like_burst', '42')).toBe(false);
    // Each detector keeps its own day.
    expect(await claimDetectorFiring(redis, keys, 'copied_messages', '42')).toBe(true);
    const fired = await redis.ttl(keys.spamFired('like_burst', '42'));
    expect(fired).toBeGreaterThan(SPAM_FIRED_TTL_SECONDS - 10);
    await releaseDetectorFiring(redis, keys, 'like_burst', '42');
    expect(await claimDetectorFiring(redis, keys, 'like_burst', '42')).toBe(true);

    await quietDetector(redis, keys, 'copied_messages', '43');
    expect(await claimDetectorFiring(redis, keys, 'copied_messages', '43')).toBe(false);
    expect(await claimDetectorFiring(redis, keys, 'like_burst', '43')).toBe(true);
    const quiet = await redis.ttl(keys.spamQuiet('copied_messages', '43'));
    expect(quiet).toBeGreaterThan(SPAM_QUIET_TTL_SECONDS - 10);
  });

  it('keeps a sent request’s record and counts its target for early links in one step, each target once', async () => {
    const record = (n: number) => ({ key: keys.raw('idem', 'req', '44', `c${n}`), value: `{"n":${n}}`, ttlSeconds: 900 });
    // Without a link: the record only.
    expect(await keepSentRequest(redis, keys, record(1))).toBe(0);
    expect(await redis.get(record(1).key)).toBe('{"n":1}');
    expect(await redis.exists(keys.spamEarlyLinks('44'))).toBe(0);
    expect(await keepSentRequest(redis, keys, record(2), { userId: '44', targetId: '501' })).toBe(1);
    // The same target again: not new.
    expect(await keepSentRequest(redis, keys, record(3), { userId: '44', targetId: '501' })).toBe(0);
    expect(await keepSentRequest(redis, keys, record(4), { userId: '44', targetId: '502' })).toBe(2);
    expect(await redis.get(record(4).key)).toBe('{"n":4}');
    const recordTtl = await redis.ttl(record(4).key);
    expect(recordTtl).toBeGreaterThan(890);
    expect(recordTtl).toBeLessThanOrEqual(900);
    // The window runs from the first target: a later one does not move it.
    await redis.expire(keys.spamEarlyLinks('44'), 1_000);
    expect(await keepSentRequest(redis, keys, record(5), { userId: '44', targetId: '503' })).toBe(3);
    expect(await redis.ttl(keys.spamEarlyLinks('44'))).toBeLessThanOrEqual(1_000);
    await redis.del(keys.spamEarlyLinks('45'));
    await keepSentRequest(redis, keys, record(6), { userId: '45', targetId: '501' });
    expect(await redis.ttl(keys.spamEarlyLinks('45'))).toBeGreaterThan(EARLY_LINKS_WINDOW_SECONDS - 10);
  });
});
