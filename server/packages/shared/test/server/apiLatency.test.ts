import { describe, expect, it } from 'vitest';
import { adminStatsLiveSchema } from '../../src/index.js';
import {
  API_LATENCY_BOUNDS_MS,
  API_LATENCY_BUCKETS,
  API_LATENCY_CAP_MS,
  API_LATENCY_SETTLE_MS,
  addApiLatency,
  apiLatencyBucket,
  apiLatencyCountsOf,
  apiLatencyFieldsOf,
  apiLatencyLastComplete,
  apiLatencyMinute,
  apiLatencyMinuteStart,
  apiLatencyPercentile,
  apiLatencySurface,
  countApiLatency,
  createKeys,
  emptyApiLatencyCounts,
  statsLiveSnapshotSchema,
} from '../../src/server/index.js';

/** Buckets from `{ index: count }`, every other one 0. */
function buckets(entries: Readonly<Record<number, number>>): number[] {
  return Array.from({ length: API_LATENCY_BUCKETS }, (_, i) => entries[i] ?? 0);
}

describe('the API latency buckets', () => {
  it('has 17 buckets: 16 bounds from 5 ms to 10 s, and one over', () => {
    expect(API_LATENCY_BOUNDS_MS).toEqual([5, 10, 25, 50, 75, 100, 150, 250, 400, 600, 1000, 1500, 2500, 4000, 6000, 10000]);
    expect(API_LATENCY_BUCKETS).toBe(17);
    expect(API_LATENCY_CAP_MS).toBe(10_000);
  });

  it('puts a duration equal to a bound in that bucket, and anything past it in the next', () => {
    API_LATENCY_BOUNDS_MS.forEach((bound, i) => {
      expect(apiLatencyBucket(bound), `${bound}`).toBe(i);
      expect(apiLatencyBucket(bound + 0.001), `${bound}+`).toBe(i + 1);
    });
    expect(apiLatencyBucket(0)).toBe(0);
    expect(apiLatencyBucket(0.2)).toBe(0);
    expect(apiLatencyBucket(10_000.001)).toBe(16);
    expect(apiLatencyBucket(3_600_000)).toBe(16);
    // Nothing that is not a duration goes past the first bucket.
    expect(apiLatencyBucket(-1)).toBe(0);
    expect(apiLatencyBucket(Number.NaN)).toBe(0);
  });

  it('counts requests, 5xx answers and 429 answers, and writes only the fields that are not zero', () => {
    const counts = emptyApiLatencyCounts();
    countApiLatency(counts, 3, 200);
    countApiLatency(counts, 30, 404);
    countApiLatency(counts, 30, 429);
    countApiLatency(counts, 12_000, 503);
    countApiLatency(counts, 700, 500);
    expect(counts).toEqual({ buckets: buckets({ 0: 1, 3: 2, 10: 1, 16: 1 }), requests: 5, serverErrors: 2, throttled: 1 });
    expect(apiLatencyFieldsOf(counts)).toEqual([
      ['n', 5],
      ['e', 2],
      ['t', 1],
      ['b0', 1],
      ['b3', 2],
      ['b10', 1],
      ['b16', 1],
    ]);
    expect(apiLatencyFieldsOf(emptyApiLatencyCounts())).toEqual([]);
  });

  it('counts a request the client left before the answer in n and the bucket of the time it had taken, and nowhere else', () => {
    const counts = emptyApiLatencyCounts();
    countApiLatency(counts, 30_000, null);
    countApiLatency(counts, 700, null);
    expect(counts).toEqual({ buckets: buckets({ 10: 1, 16: 1 }), requests: 2, serverErrors: 0, throttled: 0 });
  });

  it('reads a minute’s hash back; a missing or malformed field counts 0', () => {
    const counts = emptyApiLatencyCounts();
    countApiLatency(counts, 80, 200);
    countApiLatency(counts, 80, 502);
    const hash = Object.fromEntries(apiLatencyFieldsOf(counts).map(([field, n]) => [field, String(n)]));
    expect(apiLatencyCountsOf(hash)).toEqual(counts);
    expect(apiLatencyCountsOf({ n: 'x', e: '-2', t: '1.5', b4: '7', other: '9' })).toEqual({ buckets: buckets({ 4: 7 }), requests: 0, serverErrors: 0, throttled: 0 });
    expect(apiLatencyCountsOf(null)).toEqual(emptyApiLatencyCounts());
    const sum = emptyApiLatencyCounts();
    addApiLatency(sum, counts);
    addApiLatency(sum, counts);
    expect(sum).toEqual({ buckets: buckets({ 5: 4 }), requests: 4, serverErrors: 2, throttled: 0 });
  });
});

describe('the API latency percentiles', () => {
  it('reads none without a request', () => {
    expect(apiLatencyPercentile(buckets({}), 0.5)).toBeNull();
    expect(apiLatencyPercentile([], 0.95)).toBeNull();
  });

  it('interpolates linearly inside the bucket the rank falls in (the first bucket from 0)', () => {
    // 100 requests between 25 and 50 ms.
    expect(apiLatencyPercentile(buckets({ 3: 100 }), 0.5)).toEqual({ ms: 37.5, capped: false });
    expect(apiLatencyPercentile(buckets({ 3: 100 }), 0.95)).toEqual({ ms: 48.75, capped: false });
    expect(apiLatencyPercentile(buckets({ 0: 10 }), 0.5)).toEqual({ ms: 2.5, capped: false });
    // Half under 5 ms, half between 5 and 10 ms.
    expect(apiLatencyPercentile(buckets({ 0: 50, 1: 50 }), 0.5)).toEqual({ ms: 5, capped: false });
    expect(apiLatencyPercentile(buckets({ 0: 50, 1: 50 }), 0.95)).toEqual({ ms: 9.5, capped: false });
    // Empty buckets between are skipped: the rank falls in the next one that has requests.
    expect(apiLatencyPercentile(buckets({ 1: 90, 12: 10 }), 0.95)).toEqual({ ms: 2000, capped: false });
    expect(apiLatencyPercentile(buckets({ 1: 90, 12: 10 }), 0)).toEqual({ ms: 5, capped: false });
    expect(apiLatencyPercentile(buckets({ 1: 90, 12: 10 }), 1)).toEqual({ ms: 2500, capped: false });
  });

  it('reports a percentile over 10 s as 10 000 ms, capped', () => {
    expect(apiLatencyPercentile(buckets({ 16: 7 }), 0.5)).toEqual({ ms: 10_000, capped: true });
    expect(apiLatencyPercentile(buckets({ 16: 7 }), 0.99)).toEqual({ ms: 10_000, capped: true });
    expect(apiLatencyPercentile(buckets({ 0: 99, 16: 1 }), 0.99)).toEqual({ ms: 5, capped: false });
    expect(apiLatencyPercentile(buckets({ 0: 99, 16: 1 }), 0.995)).toEqual({ ms: 10_000, capped: true });
    // The 10 s bucket itself is not capped.
    expect(apiLatencyPercentile(buckets({ 15: 4 }), 1)).toEqual({ ms: 10_000, capped: false });
  });
});

describe('the API latency surfaces and minutes', () => {
  it('counts a route under /v1/admin/ as the panel’s, every other one (webhooks included) as the app’s', () => {
    expect(apiLatencySurface('/v1/admin/stats/live')).toBe('admin');
    expect(apiLatencySurface('/v1/admin/users/:id')).toBe('admin');
    expect(apiLatencySurface('/v1/me')).toBe('app');
    expect(apiLatencySurface('/v1/webhooks/play')).toBe('app');
    expect(apiLatencySurface('/v1/administrators')).toBe('app');
  });

  it('keys a minute per surface (apilat:<surface>:<minute>)', () => {
    const keys = createKeys('t:');
    expect(keys.apiLatency('app', 29_389_000)).toBe('t:apilat:app:29389000');
    expect(keys.apiLatency('admin', 1)).toBe('t:apilat:admin:1');
  });

  it('calls a minute complete 25 s after it ends (the 10 s flush, its 1 s time-out and the hosts’ clocks)', () => {
    expect(API_LATENCY_SETTLE_MS).toBe(25_000);
    const minute = apiLatencyMinute(Date.parse('2026-11-27T09:58:00.000Z'));
    expect(apiLatencyMinuteStart(minute)).toBe(Date.parse('2026-11-27T09:58:00.000Z'));
    expect(apiLatencyMinute(Date.parse('2026-11-27T09:58:59.999Z'))).toBe(minute);
    expect(apiLatencyLastComplete(Date.parse('2026-11-27T09:59:25.000Z'))).toBe(minute);
    expect(apiLatencyLastComplete(Date.parse('2026-11-27T09:59:24.999Z'))).toBe(minute - 1);
    expect(apiLatencyLastComplete(Date.parse('2026-11-27T09:59:15.000Z'))).toBe(minute - 1);
    expect(apiLatencyLastComplete(Date.parse('2026-11-27T10:00:24.999Z'))).toBe(minute);
  });
});

describe('the live snapshot’s API figures', () => {
  const older = {
    at: '2026-11-27T09:59:00.000Z',
    day: '2026-11-27',
    online: 12,
    testActive: 0,
    db: { signups: 0, matches: 0, calls: 0, callsAnswered: 0, reports: 0, photos: 0, texts: 0, reportsOpen: 0, reportsUrgent: 0, appeals: 0, tickets: 0, revenue: [] },
    streams: [],
    jobs: [],
  };
  const api = {
    surfaces: [
      {
        surface: 'app',
        last5: { requests: 300, p50: 40, p95: 180, p99: 400, capped: false, serverErrors: 1, throttled: 2 },
        minutes: [
          { at: '2026-11-27T09:57:00.000Z', requests: 60, p95: 10_000, capped: true, serverErrors: 0 },
          { at: '2026-11-27T09:58:00.000Z', requests: 60, p95: 170, capped: false, serverErrors: 0 },
        ],
      },
      { surface: 'admin', last5: null, minutes: [{ at: '2026-11-27T09:58:00.000Z', requests: 0, p95: null, capped: false, serverErrors: 0 }] },
    ],
  };

  it('reads null from a snapshot written before they were recorded', () => {
    expect(statsLiveSnapshotSchema.parse(older).api).toBeNull();
    // As the waiting profile videos and face checks.
    expect(statsLiveSnapshotSchema.parse(older).db.videos).toBeNull();
    expect(statsLiveSnapshotSchema.parse(older).db.faces).toBeNull();
  });

  it('does not know how long the oldest photo waited from a snapshot written before that was recorded, and passes it on once it is', () => {
    expect(statsLiveSnapshotSchema.parse(older).db.photoWait).toBeNull();
    const photoWait = { sinceMs: 1_700_000_000_000, alertMinutes: 120 };
    expect(statsLiveSnapshotSchema.parse({ ...older, db: { ...older.db, photoWait } }).db.photoWait).toEqual(photoWait);
  });

  it('carries them as written, a capped minute marked, in the shape the live answer passes on', () => {
    const parsed = statsLiveSnapshotSchema.parse({ ...older, api });
    expect(parsed.api).toEqual(api);
    expect(adminStatsLiveSchema.shape.api.parse(parsed.api)).toEqual(api);
    expect(adminStatsLiveSchema.shape.api.parse(null)).toBeNull();
    // Every minute says whether its p95 is a floor.
    const { capped: _capped, ...withoutCapped } = api.surfaces[0]!.minutes[0]!;
    expect(adminStatsLiveSchema.shape.api.safeParse({ surfaces: [{ ...api.surfaces[0], minutes: [withoutCapped] }] }).success).toBe(false);
  });

  it('reads null from figures it refuses (an unknown surface, a minute without capped), and keeps the rest of the snapshot', () => {
    const streams = [{ name: 'msg', length: 10, waiting: 2, pending: 0, dead: 0, lagMs: 120 }];
    const jobs = [{ queue: 'push', waiting: 4, active: 1, delayed: 0, failed: 0 }];
    const base = { ...older, db: { ...older.db, photos: 3, videos: 1, faces: 1, reportsOpen: 1, reportsOverdue: 0, tickets: 2 }, streams, jobs };
    const unknownSurface = statsLiveSnapshotSchema.safeParse({ ...base, api: { surfaces: [{ ...api.surfaces[0], surface: 'web' }, api.surfaces[1]] } });
    expect(unknownSurface.success).toBe(true);
    const kept = { ...base, db: { ...base.db, photoWait: null }, api: null, disk: null };
    expect(unknownSurface.data).toEqual(kept);
    const { capped: _capped, ...withoutCapped } = api.surfaces[0]!.minutes[0]!;
    const olderShape = statsLiveSnapshotSchema.parse({ ...base, api: { surfaces: [{ ...api.surfaces[0], minutes: [withoutCapped] }] } });
    expect(olderShape).toEqual(kept);
    expect(statsLiveSnapshotSchema.parse({ ...base, api: 'figures' }).api).toBeNull();
    // Only the API figures are forgiven: a broken snapshot still fails.
    expect(statsLiveSnapshotSchema.safeParse({ ...base, jobs: 'none', api }).success).toBe(false);
  });
});
