import type { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STORAGE_RECENT_MAX, STORAGE_RECENT_MS } from '../../../src/api/adminStorage.js';
import {
  STORAGE_APPROVAL_COPY_DELAY_MS,
  createKeys,
  newStorageWalkId,
  parseStorageAlert,
  parseStorageRecent,
  pushStorageRecent,
  storageAlertFields,
  storageCopyDataSchema,
  storageJobIds,
  storageMarkDataSchema,
  storageWalkDataSchema,
} from '../../../src/server/index.js';
import { dropPrefix, hasRedis, testPrefix, testRedis } from '../support.js';

const T0 = Date.parse('2026-11-30T00:00:00Z');
const DAY = 24 * 3_600_000;

describe('st:alert', () => {
  it('reads the oldest target per member and the dashboard notices; skips anything malformed', () => {
    const alert = parseStorageAlert({
      '0': String(T0),
      '3': String(T0 + 5),
      '04': String(T0),
      '7': 'soon',
      '8': '-1',
      'n:3': JSON.stringify([{ code: 'moved', at: T0 }, { code: 'nonsense', at: T0 }]),
      'n:4': JSON.stringify({ code: 'place_changed', at: T0, count: 2 }),
      'n:5': '{not json',
      'n:6': JSON.stringify([{ code: 'other', at: T0 }]),
      other: '1',
    });
    expect([...alert.oldest.entries()]).toEqual([
      [0, T0],
      [3, T0 + 5],
    ]);
    expect(alert.notices.get(3)).toEqual([{ code: 'moved', at: T0 }]);
    expect(alert.notices.get(4)).toEqual([{ code: 'place_changed', at: T0, count: 2 }]);
    expect(alert.notices.has(5)).toBe(false);
    expect(alert.notices.has(6)).toBe(false);
    expect(parseStorageAlert(null)).toEqual({ oldest: new Map(), apart: new Map(), notices: new Map() });
    // A member kept out of the alert (abandoned, an old deployment store) keeps its oldest under `a:<id>`.
    expect([...parseStorageAlert({ 'a:5': String(T0), 'a:x': '1', 'a:6': 'soon' }).apart.entries()]).toEqual([[5, T0]]);
  });

  it('writes a member\'s fields: the oldest target and only the notices the dashboard repeats', () => {
    expect(storageAlertFields(2, T0 + 0.7, [{ code: 'moved', at: T0 }, { code: 'orphan_brake', at: T0 }])).toEqual({
      set: { '2': String(T0), 'n:2': JSON.stringify([{ code: 'moved', at: T0 }]) },
      remove: ['a:2'],
    });
    expect(storageAlertFields(2, null, [{ code: 'held_missing', at: T0 }])).toEqual({ set: {}, remove: ['a:2', '2', 'n:2'] });
    // Kept apart: its oldest under `a:<id>`, never in the alert's own field.
    expect(storageAlertFields(5, T0, [], { apart: true })).toEqual({ set: { 'a:5': String(T0) }, remove: ['5', 'n:5'] });
    const round = storageAlertFields(9, T0, [{ code: 'primary_versioning', at: T0 }]);
    const parsed = parseStorageAlert(round.set);
    expect(parsed.oldest.get(9)).toBe(T0);
    expect(parsed.notices.get(9)).toEqual([{ code: 'primary_versioning', at: T0 }]);
  });
});

describe('st:recent', () => {
  it('shows the last 7 days, newest first as stored, and skips malformed entries', () => {
    const list = [
      JSON.stringify({ at: T0, action: 'create', memberName: 'Mirror' }),
      '{broken',
      JSON.stringify({ at: T0, action: 'deleted', memberName: 'Mirror' }),
      JSON.stringify({ at: T0 - STORAGE_RECENT_MS - 1, action: 'on', memberName: 'Old' }),
      JSON.stringify({ at: T0 - DAY, action: 'keys', memberName: 'Backup' }),
    ];
    expect(parseStorageRecent(list, T0)).toEqual([
      { at: T0, action: 'create', memberName: 'Mirror' },
      { at: T0 - DAY, action: 'keys', memberName: 'Backup' },
    ]);
    expect(parseStorageRecent(undefined, T0)).toEqual([]);
  });

  describe.skipIf(!hasRedis)('in Valkey', () => {
    let redis: Redis;
    const prefix = testPrefix();
    const keys = createKeys(prefix);

    beforeAll(() => {
      redis = testRedis();
    });
    afterAll(async () => {
      await dropPrefix(redis, prefix);
      redis.disconnect();
    });

    it('keeps the newest entries only, and refuses an entry that is not one', async () => {
      for (let i = 0; i < STORAGE_RECENT_MAX + 5; i += 1) {
        await pushStorageRecent(redis, keys, { at: T0 + i, action: 'settings', memberName: `M${i}` });
      }
      const stored = await redis.lrange(keys.storageRecent(), 0, -1);
      expect(stored).toHaveLength(STORAGE_RECENT_MAX);
      const shown = parseStorageRecent(stored, T0 + 100);
      expect(shown[0]?.memberName).toBe(`M${STORAGE_RECENT_MAX + 4}`);
      expect(shown.at(-1)?.memberName).toBe('M5');
      await expect(pushStorageRecent(redis, keys, { at: T0, action: 'settings', memberName: '' })).rejects.toThrow();
      expect(await redis.llen(keys.storageRecent())).toBe(STORAGE_RECENT_MAX);
    });
  });
});

describe('storage job ids and data', () => {
  it('names every job with job-id-safe parts', () => {
    expect(storageJobIds.copy(2, '901', 3, 'p')).toBe('copy.2.901.3.p');
    expect(storageJobIds.copy(2, '901', 3, { approvedAtMs: T0 })).toBe(`copy.2.901.3.a${T0}`);
    expect(storageJobIds.copy(2, '901', 3, { recopyAtMs: T0 })).toBe(`copy.2.901.3.r${T0}`);
    expect(storageJobIds.deleteWake(4, T0 + 59_999)).toBe(storageJobIds.deleteWake(4, T0));
    expect(storageJobIds.deleteWake(4, T0 + 60_000)).not.toBe(storageJobIds.deleteWake(4, T0));
    expect(storageJobIds.test(1, T0)).toBe(`test.1.${T0}`);
    expect(storageJobIds.mark(0, T0)).toBe(`mark.0.${T0}`);
    const walkId = newStorageWalkId(T0);
    expect(storageJobIds.walk(5, walkId, 2)).toBe(`walk.5.${walkId}.2`);
    expect(() => storageJobIds.copy(2, '9:1', 1, 'p')).toThrow(TypeError);
    expect(STORAGE_APPROVAL_COPY_DELAY_MS).toBeGreaterThan(5 * 60_000);
  });

  it('makes walk ids that sort by start time and never repeat', () => {
    const ids = new Set<string>();
    for (let i = 0; i < 200; i += 1) ids.add(newStorageWalkId(T0));
    expect(ids.size).toBe(200);
    expect(newStorageWalkId(T0) < newStorageWalkId(T0 + 1_000)).toBe(true);
    for (const id of ids) expect(storageWalkDataSchema.safeParse({ memberId: 1, walkId: id, mode: 'sync', reason: 'turn_on' }).success).toBe(true);
  });

  it('checks the data each job carries', () => {
    expect(storageCopyDataSchema.safeParse({ memberId: 1, photoId: '12', blobVer: 1, origin: 'a' }).success).toBe(true);
    expect(storageCopyDataSchema.safeParse({ memberId: 1, photoId: '012', blobVer: 1, origin: 'a' }).success).toBe(false);
    expect(storageCopyDataSchema.safeParse({ memberId: 1, photoId: '12', blobVer: 0, origin: 'p' }).success).toBe(false);
    expect(storageWalkDataSchema.parse({ memberId: 1, walkId: newStorageWalkId(T0), mode: 'empty', reason: 'remove' }).run).toBe(0);
    expect(storageWalkDataSchema.safeParse({ memberId: 1, walkId: 'X', mode: 'sync', reason: 'turn_on' }).success).toBe(false);
    expect(storageMarkDataSchema.safeParse({ memberId: 0, reason: 'same_store', requestedAtMs: T0 }).success).toBe(true);
    expect(storageMarkDataSchema.safeParse({ memberId: 0, reason: 'later', requestedAtMs: T0 }).success).toBe(false);
  });
});
