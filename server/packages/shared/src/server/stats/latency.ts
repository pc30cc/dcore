/**
 * The API's response time: a histogram per surface and UTC minute that every
 * API process adds to kv-core (`apilat:<surface>:<minute>`, a hash, 2 hours)
 * and the worker's stats/live job folds into the snapshot. Only the pure
 * parts live here: the surfaces, the buckets, the hash's fields and the
 * percentiles read back from the buckets.
 *
 * A minute is `floor(ms / 60 000)`, minutes since the Unix epoch (UTC).
 */

export const apiLatencySurfaces = ['app', 'admin'] as const;
export type ApiLatencySurface = (typeof apiLatencySurfaces)[number];

/** The buckets' upper bounds in ms (a duration equal to a bound is in its bucket); a 17th bucket holds everything over the last. */
export const API_LATENCY_BOUNDS_MS = [5, 10, 25, 50, 75, 100, 150, 250, 400, 600, 1_000, 1_500, 2_500, 4_000, 6_000, 10_000] as const;
export const API_LATENCY_BUCKETS = API_LATENCY_BOUNDS_MS.length + 1;
/** A percentile that falls in the last bucket reads as this, marked `capped`. */
export const API_LATENCY_CAP_MS = 10_000;

/** How long a minute's hash is kept (every flush sets it again). */
export const API_LATENCY_TTL_SECONDS = 7_200;
/** How often a process adds what it counted (and once more on close). */
export const API_LATENCY_FLUSH_MS = 10_000;
/**
 * A minute is complete this long after it ends: every process has flushed it
 * by then (the 10 s flush, its 1 s time-out, and room for the clocks of the
 * API's hosts and the worker's to differ by a few seconds).
 */
export const API_LATENCY_SETTLE_MS = 25_000;
/** The complete minutes the snapshot carries. */
export const API_LATENCY_WINDOW_MINUTES = 60;
/** The complete minutes the summary covers. */
export const API_LATENCY_RECENT_MINUTES = 5;

const MINUTE_MS = 60_000;
const ADMIN_PREFIX = '/v1/admin/';

/** The hash's fields: `n` requests, `e` answered 5xx, `t` answered 429, `b0`…`b16` the buckets. */
export const API_LATENCY_FIELDS = { requests: 'n', serverErrors: 'e', throttled: 't' } as const;
export const apiLatencyBucketField = (index: number): string => `b${index}`;

/** A matched route's surface: `admin` for a route under `/v1/admin/`, `app` for every other one. */
export function apiLatencySurface(routeUrl: string): ApiLatencySurface {
  return routeUrl.startsWith(ADMIN_PREFIX) ? 'admin' : 'app';
}

/** The UTC minute of a time (minutes since the epoch). */
export function apiLatencyMinute(ms: number): number {
  return Math.floor(ms / MINUTE_MS);
}

/** The start of a minute, in ms. */
export function apiLatencyMinuteStart(minute: number): number {
  return minute * MINUTE_MS;
}

/** The newest minute that is complete at `now` (it ended at least API_LATENCY_SETTLE_MS ago). */
export function apiLatencyLastComplete(now: number): number {
  return apiLatencyMinute(now - API_LATENCY_SETTLE_MS) - 1;
}

/** The bucket of a duration: the first whose bound it does not pass; 16 (over 10 s) past the last. Not a number, or negative: 0. */
export function apiLatencyBucket(durationMs: number): number {
  if (Number.isNaN(durationMs) || durationMs <= API_LATENCY_BOUNDS_MS[0]) return 0;
  const index = API_LATENCY_BOUNDS_MS.findIndex((bound) => durationMs <= bound);
  return index < 0 ? API_LATENCY_BOUNDS_MS.length : index;
}

export interface ApiLatencyCounts {
  /** API_LATENCY_BUCKETS counts. */
  buckets: number[];
  requests: number;
  serverErrors: number;
  throttled: number;
}

export function emptyApiLatencyCounts(): ApiLatencyCounts {
  return { buckets: Array.from({ length: API_LATENCY_BUCKETS }, () => 0), requests: 0, serverErrors: 0, throttled: 0 };
}

/**
 * Adds one request: answered with `status`, or null when the client left
 * before the answer (counted in `n` and the bucket of the time it had taken,
 * so a stall that outlasts the clients' time-outs still shows).
 */
export function countApiLatency(into: ApiLatencyCounts, durationMs: number, status: number | null): void {
  const bucket = apiLatencyBucket(durationMs);
  into.buckets[bucket] = (into.buckets[bucket] ?? 0) + 1;
  into.requests += 1;
  if (status === null) return;
  if (status >= 500) into.serverErrors += 1;
  if (status === 429) into.throttled += 1;
}

/** Adds `from` to `into`. */
export function addApiLatency(into: ApiLatencyCounts, from: ApiLatencyCounts): void {
  for (let i = 0; i < API_LATENCY_BUCKETS; i += 1) into.buckets[i] = (into.buckets[i] ?? 0) + (from.buckets[i] ?? 0);
  into.requests += from.requests;
  into.serverErrors += from.serverErrors;
  into.throttled += from.throttled;
}

/** The hash fields of some counts, zeros left out (what a flush adds with HINCRBY). */
export function apiLatencyFieldsOf(counts: ApiLatencyCounts): [field: string, n: number][] {
  const fields: [string, number][] = [
    [API_LATENCY_FIELDS.requests, counts.requests],
    [API_LATENCY_FIELDS.serverErrors, counts.serverErrors],
    [API_LATENCY_FIELDS.throttled, counts.throttled],
    ...counts.buckets.map((n, i): [string, number] => [apiLatencyBucketField(i), n]),
  ];
  return fields.filter(([, n]) => n > 0);
}

/** A minute's hash read back (HGETALL); a missing or malformed field counts 0. */
export function apiLatencyCountsOf(hash: Readonly<Record<string, string>> | null | undefined): ApiLatencyCounts {
  const read = (field: string) => {
    const n = Number(hash?.[field]);
    return Number.isSafeInteger(n) && n > 0 ? n : 0;
  };
  const counts = emptyApiLatencyCounts();
  counts.buckets = counts.buckets.map((_, i) => read(apiLatencyBucketField(i)));
  counts.requests = read(API_LATENCY_FIELDS.requests);
  counts.serverErrors = read(API_LATENCY_FIELDS.serverErrors);
  counts.throttled = read(API_LATENCY_FIELDS.throttled);
  return counts;
}

export interface ApiLatencyPercentile {
  ms: number;
  /** The percentile is over 10 s: `ms` is 10 000, a floor, not the value. */
  capped: boolean;
}

/**
 * The `q` quantile (0 to 1) of the buckets' durations, interpolated linearly
 * inside the bucket it falls in (the first bucket starts at 0); in the last
 * bucket it is reported as 10 000 ms, `capped`. Null without a count.
 */
export function apiLatencyPercentile(buckets: readonly number[], q: number): ApiLatencyPercentile | null {
  const counts = buckets.map((n) => (Number.isFinite(n) && n > 0 ? n : 0));
  const total = counts.reduce((sum, n) => sum + n, 0);
  if (total === 0) return null;
  const rank = Math.min(1, Math.max(0, q)) * total;
  let below = 0;
  let last = 0;
  for (const [i, n] of counts.entries()) {
    if (n === 0) continue;
    last = i;
    if (below + n >= rank) return within(i, (rank - below) / n);
    below += n;
  }
  return within(last, 1);
}

function within(bucket: number, fraction: number): ApiLatencyPercentile {
  if (bucket >= API_LATENCY_BOUNDS_MS.length) return { ms: API_LATENCY_CAP_MS, capped: true };
  const lower = bucket === 0 ? 0 : API_LATENCY_BOUNDS_MS[bucket - 1]!;
  const upper = API_LATENCY_BOUNDS_MS[bucket]!;
  return { ms: lower + (upper - lower) * Math.min(1, Math.max(0, fraction)), capped: false };
}
