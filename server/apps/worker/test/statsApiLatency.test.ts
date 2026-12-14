import {
  apiLatencyFieldsOf,
  apiLatencyMinute,
  apiLatencyMinuteStart,
  countApiLatency,
  createKeys,
  emptyApiLatencyCounts,
  statsLiveSnapshotSchema,
  type ApiLatencyCounts,
} from '@app/shared/server';
import type { Redis } from 'ioredis';
import { describe, expect, it } from 'vitest';
import { apiLatencyWindow, foldApiLatency, readApiLatency } from '../src/stats/apiLatency.js';

/**
 * The stats/live job's response time: the 60 last complete minutes of both
 * surfaces (a minute is complete 25 s after it ends), a missing minute read
 * as zero, the last 5 minutes summed into the percentiles, a minute whose
 * p95 is over 10 s marked capped.
 */

const at = (iso: string) => Date.parse(iso);
const minuteOf = (iso: string) => apiLatencyMinute(at(iso));

/** A surface's minutes with only `index` counted. */
function only(index: number, minute: ApiLatencyCounts): (ApiLatencyCounts | undefined)[] {
  const out: (ApiLatencyCounts | undefined)[] = [];
  out[index] = minute;
  return out;
}

/** `n` requests of `ms` each answered `status`. */
function counts(...batches: readonly (readonly [n: number, ms: number, status?: number])[]): ApiLatencyCounts {
  const out = emptyApiLatencyCounts();
  for (const [n, ms, status = 200] of batches) for (let i = 0; i < n; i += 1) countApiLatency(out, ms, status);
  return out;
}

describe('the response time window', () => {
  it('ends at the newest minute that ended at least 25 s ago, 60 minutes oldest first', () => {
    const early = apiLatencyWindow(at('2026-11-27T10:00:24.999Z'));
    expect(early).toHaveLength(60);
    expect(early.at(-1)).toBe(minuteOf('2026-11-27T09:58:00.000Z'));
    expect(early[0]).toBe(minuteOf('2026-11-27T08:59:00.000Z'));
    expect(early.every((minute, i) => i === 0 || minute === early[i - 1]! + 1)).toBe(true);
    // 15 s past the minute is not enough (an API host's clock may be behind, its flush late).
    expect(apiLatencyWindow(at('2026-11-27T10:00:15.000Z')).at(-1)).toBe(minuteOf('2026-11-27T09:58:00.000Z'));
    // From 25 s past the minute, the minute that just ended is in.
    expect(apiLatencyWindow(at('2026-11-27T10:00:25.000Z')).at(-1)).toBe(minuteOf('2026-11-27T09:59:00.000Z'));
  });
});

describe('the response time fold', () => {
  const window = apiLatencyWindow(at('2026-11-27T10:00:10.000Z'));

  it('reads a missing minute as zero, and has no summary without a request in the last 5 minutes', () => {
    const app: (ApiLatencyCounts | undefined)[] = [];
    app[10] = counts([20, 40]);
    const folded = foldApiLatency(window, { app, admin: [] });
    expect(folded.surfaces.map((surface) => surface.surface)).toEqual(['app', 'admin']);
    const [first, second] = folded.surfaces;
    expect(first!.last5).toBeNull();
    expect(first!.minutes).toHaveLength(60);
    expect(first!.minutes[0]).toEqual({ at: '2026-11-27T08:59:00.000Z', requests: 0, p95: null, capped: false, serverErrors: 0 });
    expect(first!.minutes[10]).toEqual({ at: '2026-11-27T09:09:00.000Z', requests: 20, p95: 49, capped: false, serverErrors: 0 });
    expect(first!.minutes.at(-1)!.at).toBe('2026-11-27T09:58:00.000Z');
    expect(second!.last5).toBeNull();
    expect(second!.minutes.every((minute) => minute.requests === 0 && minute.p95 === null)).toBe(true);
  });

  it('sums the last 5 minutes into requests, percentiles to whole ms, server errors and throttled answers', () => {
    const app: (ApiLatencyCounts | undefined)[] = [];
    // Out of the last 5: not in the summary.
    app[54] = counts([1000, 3000, 500]);
    app[55] = counts([90, 8], [10, 30]);
    app[59] = counts([95, 8], [4, 30, 503], [1, 30, 429]);
    const folded = foldApiLatency(window, { app, admin: [] });
    const last5 = folded.surfaces[0]!.last5!;
    // 185 between 5 and 10 ms, 15 between 25 and 50 ms.
    expect(last5).toEqual({ requests: 200, p50: 8, p95: 33, p99: 47, capped: false, serverErrors: 4, throttled: 1 });
    expect(folded.surfaces[0]!.minutes[54]).toMatchObject({ requests: 1000, serverErrors: 1000 });
    expect(folded.surfaces[0]!.minutes[59]).toMatchObject({ requests: 100, serverErrors: 4 });
    expect(statsLiveSnapshotSchema.shape.api.parse(folded)).toEqual(folded);
  });

  it('marks percentiles over 10 s as capped at 10 000 ms, in the summary and in each minute', () => {
    const folded = foldApiLatency(window, { app: [], admin: only(59, counts([10, 20], [90, 15_000])) });
    expect(folded.surfaces[1]!.last5).toMatchObject({ requests: 100, p50: 10_000, p95: 10_000, p99: 10_000, capped: true });
    expect(folded.surfaces[1]!.minutes[59]).toMatchObject({ requests: 100, p95: 10_000, capped: true });
    expect(folded.surfaces[1]!.minutes[58]).toMatchObject({ requests: 0, p95: null, capped: false });
    // A minute whose p95 is the 10 s bucket's own bound is not capped; one past it is.
    const admin: (ApiLatencyCounts | undefined)[] = [];
    admin[57] = counts([100, 10_000]);
    admin[58] = counts([100, 10_000.5]);
    const edge = foldApiLatency(window, { app: [], admin });
    expect(edge.surfaces[1]!.minutes[57]).toMatchObject({ p95: 9_800, capped: false });
    expect(edge.surfaces[1]!.minutes[58]).toMatchObject({ p95: 10_000, capped: true });
    expect(statsLiveSnapshotSchema.shape.api.parse(folded)).toEqual(folded);
    // Only the 99th percentile is over 10 s: the summary says so.
    const some = foldApiLatency(window, { app: only(59, counts([98, 20], [2, 15_000])), admin: [] });
    expect(some.surfaces[0]!.last5).toMatchObject({ p50: 18, p95: 25, p99: 10_000, capped: true });
  });
});

describe('the response time read', () => {
  it('reads both surfaces’ 60 minutes in one pipeline of HGETALLs; a failed reply reads as no request', async () => {
    const now = at('2026-11-27T10:00:30.000Z');
    const keys = createKeys('t:');
    const window = apiLatencyWindow(now);
    const last = window.at(-1)!;
    const stored = new Map<string, Record<string, string>>([
      [keys.apiLatency('app', last), Object.fromEntries(apiLatencyFieldsOf(counts([60, 40], [2, 700, 500])).map(([field, n]) => [field, String(n)]))],
      [keys.apiLatency('admin', last), { n: '3', b2: '3' }],
    ]);
    const pipelines: string[][] = [];
    const redis = {
      pipeline() {
        const read: string[] = [];
        pipelines.push(read);
        const pipeline = {
          hgetall(key: string) {
            read.push(key);
            return pipeline;
          },
          async exec() {
            return read.map((key) => (key === keys.apiLatency('admin', last) ? [new Error('WRONGTYPE'), null] : [null, stored.get(key) ?? {}]));
          },
        };
        return pipeline;
      },
    } as unknown as Redis;
    const api = await readApiLatency(redis, keys, now);
    expect(pipelines).toHaveLength(1);
    expect(pipelines[0]).toHaveLength(120);
    expect(pipelines[0]![0]).toBe(keys.apiLatency('app', window[0]!));
    expect(pipelines[0]![119]).toBe(keys.apiLatency('admin', last));
    expect(api.surfaces[0]!.last5).toMatchObject({ requests: 62, serverErrors: 2 });
    expect(api.surfaces[0]!.minutes.at(-1)).toEqual({ at: new Date(apiLatencyMinuteStart(last)).toISOString(), requests: 62, p95: 50, capped: false, serverErrors: 2 });
    expect(api.surfaces[1]!.last5).toBeNull();
  });
});
