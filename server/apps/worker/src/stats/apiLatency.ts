import {
  API_LATENCY_RECENT_MINUTES,
  API_LATENCY_WINDOW_MINUTES,
  addApiLatency,
  apiLatencyCountsOf,
  apiLatencyLastComplete,
  apiLatencyMinuteStart,
  apiLatencyPercentile,
  apiLatencySurfaces,
  emptyApiLatencyCounts,
  type ApiLatencyCounts,
  type ApiLatencySurface,
  type KeyBuilder,
  type StatsApiSnapshot,
} from '@app/shared/server';
import type { Redis } from 'ioredis';

/**
 * The API's response time for the stats/live snapshot: the 60 last complete
 * minutes (a minute is complete 25 s after it ends, when every API process
 * has flushed it: the 10 s flush, its 1 s time-out and room for the hosts'
 * clocks to differ) of both surfaces, read in one pipeline of HGETALLs of
 * `apilat:<surface>:<minute>`. A minute without a hash (no request, or one
 * already expired) counts as zero.
 */

/** The minutes read at `now`, oldest first: the API_LATENCY_WINDOW_MINUTES last complete ones. */
export function apiLatencyWindow(now: number): number[] {
  const last = apiLatencyLastComplete(now);
  return Array.from({ length: API_LATENCY_WINDOW_MINUTES }, (_, i) => last - API_LATENCY_WINDOW_MINUTES + 1 + i);
}

/** Rounds a percentile to whole ms. */
const whole = (ms: number) => Math.round(ms);

/**
 * The snapshot field from each surface's counts per minute of `window`
 * (index-aligned; a missing minute is zero): the 5 last minutes summed
 * (null without a request) and each minute's requests, p95 (null without a
 * request; `capped` when it is over 10 s, its figure 10 000 a floor) and
 * server errors.
 */
export function foldApiLatency(window: readonly number[], counts: Readonly<Record<ApiLatencySurface, readonly (ApiLatencyCounts | undefined)[]>>): StatsApiSnapshot {
  return {
    surfaces: apiLatencySurfaces.map((surface) => {
      const perMinute = window.map((_, i) => counts[surface][i] ?? emptyApiLatencyCounts());
      const recent = emptyApiLatencyCounts();
      for (const minute of perMinute.slice(-API_LATENCY_RECENT_MINUTES)) addApiLatency(recent, minute);
      const p50 = apiLatencyPercentile(recent.buckets, 0.5);
      const p95 = apiLatencyPercentile(recent.buckets, 0.95);
      const p99 = apiLatencyPercentile(recent.buckets, 0.99);
      const last5 =
        recent.requests > 0 && p50 && p95 && p99
          ? {
              requests: recent.requests,
              p50: whole(p50.ms),
              p95: whole(p95.ms),
              p99: whole(p99.ms),
              capped: p50.capped || p95.capped || p99.capped,
              serverErrors: recent.serverErrors,
              throttled: recent.throttled,
            }
          : null;
      return {
        surface,
        last5,
        minutes: perMinute.map((minute, i) => {
          const p = minute.requests > 0 ? apiLatencyPercentile(minute.buckets, 0.95) : null;
          return {
            at: new Date(apiLatencyMinuteStart(window[i]!)).toISOString(),
            requests: minute.requests,
            p95: p ? whole(p.ms) : null,
            capped: p?.capped ?? false,
            serverErrors: minute.serverErrors,
          };
        }),
      };
    }),
  };
}

/** Reads the window of both surfaces in one pipeline and folds it. A reply that failed reads as a minute without requests. */
export async function readApiLatency(redis: Redis, keys: KeyBuilder, now: number): Promise<StatsApiSnapshot> {
  const window = apiLatencyWindow(now);
  const pipeline = redis.pipeline();
  for (const surface of apiLatencySurfaces) for (const minute of window) pipeline.hgetall(keys.apiLatency(surface, minute));
  const replies = (await pipeline.exec()) ?? [];
  const counts = Object.fromEntries(
    apiLatencySurfaces.map((surface, s) => [
      surface,
      window.map((_, i) => {
        const [error, value] = replies[s * window.length + i] ?? [null, null];
        return apiLatencyCountsOf(error === null ? (value as Record<string, string> | null) : null);
      }),
    ]),
  ) as Record<ApiLatencySurface, ApiLatencyCounts[]>;
  return foldApiLatency(window, counts);
}
