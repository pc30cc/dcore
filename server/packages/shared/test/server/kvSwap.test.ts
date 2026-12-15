import type { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { idFloor } from '../../src/index.js';
import {
  ADMIN_EXPORT_CONTENTS,
  ADMIN_EXPORT_EARLIER_MAX,
  ADMIN_EXPORT_RECORD_SECONDS,
  adminExportContentsKey,
  adminExportEarlier,
  adminExportFailedValue,
  adminExportIdsIn,
  adminExportKeysOf,
  adminExportLimitKey,
  adminExportObjectKey,
  adminExportRequestValue,
  adminExportStoredValue,
  createKeys,
  exportDataSchema,
  parseAdminExportRecord,
  parseAdminExportRequest,
  recordAdminExport,
  swapValue,
} from '../../src/server/index.js';
import { dropPrefix, hasRedis, testPrefix, testRedis } from './support.js';

describe('an admin’s export in Valkey (the records)', () => {
  it('reads back what it writes and nothing else', () => {
    const request = { id: '9100', by: { id: 7, name: 'Admin Seven' }, m: true, s: false };
    expect(parseAdminExportRequest(adminExportRequestValue(request))).toEqual(request);
    const earlier = { id: '9100', by: { id: 7 }, m: false, s: true, p: ['9000', '8900'] };
    expect(parseAdminExportRequest(adminExportRequestValue(earlier))).toEqual(earlier);
    const withReports = { id: '9100', by: { id: 7 }, m: true, s: true, r: false };
    expect(parseAdminExportRequest(adminExportRequestValue(withReports))).toEqual(withReports);
    for (const bad of [
      null,
      '',
      'not json',
      '{"id":"9100"}',
      '{"id":"x","by":{"id":7},"m":true,"s":true}',
      '{"id":"9100","by":{"id":7},"m":true}',
      '{"id":"9100","by":{"id":7},"m":true,"s":true,"url":"https://x"}',
      '{"id":"9100","by":{"id":7},"m":true,"s":true,"p":["x"]}',
      '{"id":"9100","by":{"id":7},"m":true,"s":true,"r":"no"}',
    ]) {
      expect(parseAdminExportRequest(bad), String(bad)).toBeNull();
    }
    expect(parseAdminExportRecord(adminExportStoredValue('9100', 1_700_000_000_000))).toEqual({ id: '9100', exp: 1_700_000_000_000 });
    expect(parseAdminExportRecord(adminExportFailedValue('9100'))).toEqual({ id: '9100', failed: true });
    for (const bad of [null, 'nope', '{"id":"9100"}', '{"id":"9100","failed":false}', '{"id":"9100","exp":1,"failed":true}']) {
      expect(parseAdminExportRecord(bad), String(bad)).toBeNull();
    }
  });

  it('keeps the archive under its own prefix, and the job’s data names the admin mode', () => {
    expect(adminExportObjectKey('9100')).toBe('admin-exports/9100.zip');
    expect(() => adminExportObjectKey('../9100')).toThrow(TypeError);
    const data = { userId: '42', exportId: '9100', admin: { adminId: 7, messages: false, support: true }, stored: { key: 'admin-exports/9100.zip', eventId: '9100', expiresAtMs: 1 } };
    expect(exportDataSchema.parse(data)).toEqual(data);
    expect(() => exportDataSchema.parse({ ...data, stored: { ...data.stored, key: 'elsewhere/9100.zip' } })).toThrow();
    expect(() => exportDataSchema.parse({ ...data, admin: { adminId: 0, messages: true, support: true } })).toThrow();
    // What goes in is always said, both ways; the reports too, but in a job queued before they were asked about.
    expect(() => exportDataSchema.parse({ ...data, admin: { adminId: 7, messages: true } })).toThrow();
    const reports = { ...data, admin: { ...data.admin, reports: false } };
    expect(exportDataSchema.parse(reports)).toEqual(reports);
    expect(() => exportDataSchema.parse({ ...data, admin: { ...data.admin, reports: 'no' } })).toThrow();
  });

  it('keeps each set of contents apart, and the daily count where the API counts it', () => {
    const keys = createKeys('app:');
    // The contents with the reports keep the names they had before the reports were asked about.
    expect(ADMIN_EXPORT_CONTENTS.map(adminExportContentsKey)).toEqual(['m1s1', 'm1s0', 'm0s1', 'm0s0', 'm1s1r0', 'm1s0r0', 'm0s1r0', 'm0s0r0']);
    expect(keys.adminExportRequest('42', 'm1s0')).toBe('app:exp:a:42:m1s0');
    expect(keys.adminExportRecord('42', 'm1s0')).toBe('app:exp:a:r:42:m1s0');
    expect(adminExportKeysOf(keys, '42')).toEqual([
      'app:exp:a:42:m1s1',
      'app:exp:a:r:42:m1s1',
      'app:exp:a:42:m1s0',
      'app:exp:a:r:42:m1s0',
      'app:exp:a:42:m0s1',
      'app:exp:a:r:42:m0s1',
      'app:exp:a:42:m0s0',
      'app:exp:a:r:42:m0s0',
      'app:exp:a:42:m1s1r0',
      'app:exp:a:r:42:m1s1r0',
      'app:exp:a:42:m1s0r0',
      'app:exp:a:r:42:m1s0r0',
      'app:exp:a:42:m0s1r0',
      'app:exp:a:r:42:m0s1r0',
      'app:exp:a:42:m0s0r0',
      'app:exp:a:r:42:m0s0r0',
    ]);
    expect(adminExportLimitKey(keys, 7)).toBe(keys.signInIpLimit('admin_user_export', '7'));
  });

  it('names the earlier exports whose archives may still be kept, and finds every export the keys name', () => {
    const now = Date.parse('2026-12-12T12:00:00.000Z');
    const at = (hoursAgo: number) => idFloor(now - hoursAgo * 3_600_000).toString();
    const replaced = { id: at(2), by: { id: 7 }, m: true, s: true, p: [at(3), at(ADMIN_EXPORT_RECORD_SECONDS / 3_600 + 1)] };
    expect(adminExportEarlier(null, now)).toEqual([]);
    // The replaced one and what it named, without the one whose archive is surely gone.
    expect(adminExportEarlier(replaced, now)).toEqual([at(2), at(3)]);
    const many = { ...replaced, p: Array.from({ length: ADMIN_EXPORT_EARLIER_MAX }, (_, i) => at(3 + i / 10)) };
    expect(adminExportEarlier(many, now)).toHaveLength(ADMIN_EXPORT_EARLIER_MAX);
    expect(adminExportEarlier(many, now)[0]).toBe(at(2));
    expect(
      adminExportIdsIn([adminExportRequestValue({ id: '9100', by: { id: 7 }, m: true, s: false, p: ['9000'] }), adminExportStoredValue('9050', 1), adminExportFailedValue('9100'), null, 'junk']).sort(),
    ).toEqual(['9000', '9050', '9100']);
  });
});

describe.skipIf(!hasRedis)('compare-and-swap of a key (Lua)', () => {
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

  it('changes the key only when it holds what was expected, and writes or deletes with a life', async () => {
    const key = keys.adminExportRequest('4242', 'm1s1');
    expect(await swapValue(redis, key, 'something', { value: 'a', ttlMs: 60_000 })).toBe(false);
    expect(await redis.exists(key)).toBe(0);
    expect(await swapValue(redis, key, null, { value: 'a', ttlMs: 60_000 })).toBe(true);
    expect(await redis.get(key)).toBe('a');
    expect(await redis.pttl(key)).toBeGreaterThan(59_000);
    // Expected absent, but it is there: left as it is.
    expect(await swapValue(redis, key, null, { value: 'b', ttlMs: 60_000 })).toBe(false);
    expect(await swapValue(redis, key, 'b', { value: 'c', ttlMs: 60_000 })).toBe(false);
    expect(await redis.get(key)).toBe('a');
    expect(await swapValue(redis, key, 'a', { value: 'b', ttlMs: 5_000 })).toBe(true);
    expect(await redis.get(key)).toBe('b');
    expect(await redis.pttl(key)).toBeLessThanOrEqual(5_000);
    // An empty value is a value, not an absent key.
    expect(await swapValue(redis, key, '', null)).toBe(false);
    expect(await swapValue(redis, key, 'b', null)).toBe(true);
    expect(await redis.exists(key)).toBe(0);
    await expect(swapValue(redis, key, null, { value: 'x', ttlMs: 0 })).rejects.toThrow(RangeError);
  });

  it('writes an admin export’s record only while its request names it, in one step', async () => {
    const contents = { messages: false, support: true, reports: true };
    const request = keys.adminExportRequest('4343', 'm0s1');
    const record = keys.adminExportRecord('4343', 'm0s1');
    const write = (exportId: string) => recordAdminExport(redis, keys, '4343', contents, exportId, adminExportStoredValue(exportId, 1_700_000_000_000));
    // No request (the person's exports were removed): nothing is written.
    expect(await write('9100')).toBe('gone');
    expect(await redis.exists(record)).toBe(0);
    await redis.set(request, adminExportRequestValue({ id: '9200', by: { id: 7 }, m: false, s: true }), 'EX', 60);
    // A later request: its record is left alone.
    expect(await write('9100')).toBe('later');
    expect(await redis.exists(record)).toBe(0);
    expect(await write('9200')).toBe('recorded');
    expect(parseAdminExportRecord(await redis.get(record))).toEqual({ id: '9200', exp: 1_700_000_000_000 });
    expect(await redis.ttl(record)).toBeGreaterThan(ADMIN_EXPORT_RECORD_SECONDS - 60);
    // Another set of contents is another key.
    expect(await recordAdminExport(redis, keys, '4343', { messages: true, support: true, reports: true }, '9200', adminExportFailedValue('9200'))).toBe('gone');
    expect(await recordAdminExport(redis, keys, '4343', { messages: false, support: true, reports: false }, '9200', adminExportFailedValue('9200'))).toBe('gone');
    // Unreadable: left alone.
    await redis.set(request, 'not json', 'EX', 60);
    expect(await write('9200')).toBe('later');
  });
});
