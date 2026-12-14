import {
  API_LATENCY_FLUSH_MS,
  API_LATENCY_TTL_SECONDS,
  apiLatencyFieldsOf,
  apiLatencyMinute,
  apiLatencySurface,
  countApiLatency,
  emptyApiLatencyCounts,
  type ApiLatencyCounts,
  type ApiLatencySurface,
  type KeyBuilder,
} from '@app/shared/server';
import type { FastifyBaseLogger, FastifyReply, FastifyRequest, RouteOptions } from 'fastify';
import fp from 'fastify-plugin';
import type { Redis } from 'ioredis';

/**
 * The API's response time: every request of a matched route counts in an
 * in-memory histogram per surface (`admin` under `/v1/admin/`, `app` for
 * every other route, webhooks included) and UTC minute, with its 5xx and
 * 429: when it is answered (`onResponse`, from `reply.elapsedTime`), or
 * when the client leaves before the answer (the time it had taken then, in
 * `n` and its bucket only), so a stall that outlasts the clients' time-outs
 * still shows. A request counts once, whichever comes first. The client's
 * leaving is read from its response closing unfinished (`reply.raw`
 * `'close'` with `writableFinished` false), which fires for every method:
 * Fastify's `onRequestAbort` fires only while the request's body is still
 * unread, so it misses a POST whose body was read (kept as well; the
 * count-once guard makes it harmless). A normal answer closes after it
 * finished, so its `'close'` never counts.
 *
 * Every 10 s, and once on close, the process adds what it counted to
 * kv-core in one `MULTI` (`HINCRBY apilat:<surface>:<minute>` per non-zero
 * field, `EXPIRE … 7200` per key), so no key is ever left without its
 * expiry. A request never waits on that: a failed flush drops its counts
 * (health figures, never retried) and warns at most once per 5 minutes.
 *
 * Not counted: an unknown path (no route) and a route that says
 * `config: { latency: false }`: the liveness and readiness probes, and the
 * CORS preflights (the CORS plugin's `OPTIONS *`, which answers any path and
 * is marked here, and every explicit `OPTIONS` route, which says so itself:
 * routes/publicDeletion.ts). No route of this API holds a request open (no
 * stream, no long poll); one that does says `latency: false` as well.
 */

declare module 'fastify' {
  interface FastifyContextConfig {
    /** false: the route's time is not the API's response time (a probe, a preflight, a request held open); it is not counted. */
    latency?: boolean;
  }
  interface FastifyInstance {
    apiLatency: ApiLatencyRecorder;
  }
  interface FastifyRequest {
    /** The surface the request counts in, from its route (read once, on arrival); null: not counted, or counted already. */
    apiLatencySurface: ApiLatencySurface | null;
    /** Its reply, whose clock gives the time a request the client left had taken. */
    apiLatencyReply: FastifyReply | null;
  }
}

/** Warn about failed flushes at most this often. */
export const API_LATENCY_WARN_EVERY_MS = 300_000;
/** The close flush gives up after this (a Valkey that does not answer must not hold the shutdown). */
const CLOSE_FLUSH_TIMEOUT_MS = 2_000;

/** The counts of one surface and minute, waiting for the next flush. */
export interface ApiLatencyPending {
  surface: ApiLatencySurface;
  minute: number;
  counts: ApiLatencyCounts;
}

export interface ApiLatencyRecorderOptions {
  redis: Redis;
  keys: KeyBuilder;
  log: FastifyBaseLogger;
  now?: (() => number) | undefined;
  warnEveryMs?: number | undefined;
}

/** The counts of one process since its last flush, and the flush. */
export class ApiLatencyRecorder {
  private pending = new Map<string, ApiLatencyPending>();
  private flushing: Promise<void> | null = null;
  private lastWarnMs = Number.NEGATIVE_INFINITY;
  private readonly now: () => number;
  private readonly warnEveryMs: number;

  constructor(private readonly options: ApiLatencyRecorderOptions) {
    this.now = options.now ?? Date.now;
    this.warnEveryMs = options.warnEveryMs ?? API_LATENCY_WARN_EVERY_MS;
  }

  /**
   * One request of `surface` that took `durationMs`, counted in the minute it
   * ended: answered with `status`, or null when the client left before the
   * answer.
   */
  record(surface: ApiLatencySurface, durationMs: number, status: number | null): void {
    const minute = apiLatencyMinute(this.now());
    const id = `${surface}:${minute}`;
    let entry = this.pending.get(id);
    if (!entry) {
      entry = { surface, minute, counts: emptyApiLatencyCounts() };
      this.pending.set(id, entry);
    }
    countApiLatency(entry.counts, durationMs, status);
  }

  /** What has not been flushed yet (tests). */
  peek(): readonly ApiLatencyPending[] {
    return [...this.pending.values()];
  }

  /**
   * Adds what was counted to kv-core in one MULTI. Never rejects: a failure
   * drops these counts. While a flush is on its way, another waits for it
   * and then sends what was counted meanwhile.
   */
  async flush(): Promise<void> {
    while (this.flushing) await this.flushing;
    if (this.pending.size === 0) return;
    const taken = [...this.pending.values()];
    this.pending = new Map();
    this.flushing = this.send(taken).finally(() => {
      this.flushing = null;
    });
    await this.flushing;
  }

  /** The close flush: bounded, so a Valkey that does not answer cannot hold the shutdown. */
  async close(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([this.flush(), new Promise<void>((resolve) => (timer = setTimeout(resolve, CLOSE_FLUSH_TIMEOUT_MS)))]);
    clearTimeout(timer);
  }

  private async send(taken: readonly ApiLatencyPending[]): Promise<void> {
    const { redis, keys } = this.options;
    try {
      // One transaction: a key's counts and its expiry are applied together or not at all.
      const multi = redis.multi();
      for (const { surface, minute, counts } of taken) {
        const key = keys.apiLatency(surface, minute);
        for (const [field, n] of apiLatencyFieldsOf(counts)) multi.hincrby(key, field, n);
        multi.expire(key, API_LATENCY_TTL_SECONDS);
      }
      const replies = await multi.exec();
      const failed = replies?.find(([error]) => error !== null)?.[0];
      if (failed) throw failed;
      if (!replies) throw new Error('no answer');
    } catch (error) {
      const at = this.now();
      if (at - this.lastWarnMs >= this.warnEveryMs) {
        this.lastWarnMs = at;
        this.options.log.warn({ err: error }, 'api latency: counts not saved (dropped)');
      }
    }
  }
}

export interface ApiLatencyPluginOptions {
  now?: (() => number) | undefined;
  /** How often the counts are flushed (default 10 s); 0: only on close and by hand (tests). */
  flushMs?: number | undefined;
  warnEveryMs?: number | undefined;
}

export const apiLatencyPlugin = fp<ApiLatencyPluginOptions>(
  async (app, options) => {
    const recorder = new ApiLatencyRecorder({ redis: app.redis, keys: app.keys, log: app.log, now: options.now, warnEveryMs: options.warnEveryMs });
    app.decorate('apiLatency', recorder);

    // The CORS plugin's preflight route answers every path, an unknown one too.
    app.addHook('onRoute', (route: RouteOptions) => {
      if (route.url === '*') route.config = { ...route.config, latency: false };
    });

    app.decorateRequest('apiLatencySurface', null);
    app.decorateRequest('apiLatencyReply', null);
    /** The surface of a request not counted yet, now marked counted: the answer or the client's leaving, whichever comes first, counts it; the other finds nothing. */
    const claim = (request: FastifyRequest): ApiLatencySurface | null => {
      const surface = request.apiLatencySurface;
      request.apiLatencySurface = null;
      request.apiLatencyReply = null;
      return surface;
    };
    /** The response closed: unfinished, the client left before the answer (any method, a read body too); finished, `onResponse` has it. Never throws: it runs on the socket's event. */
    const left = (request: FastifyRequest, reply: FastifyReply): void => {
      try {
        if (reply.raw.writableFinished) return;
        const surface = claim(request);
        if (surface !== null) recorder.record(surface, reply.elapsedTime, null);
      } catch {
        // A health figure: never worth an error on the connection's close.
      }
    };
    // On arrival (the first hook but the request id's, which waits on nothing): the route is known, the clock has started.
    app.addHook('onRequest', (request, reply, done) => {
      const { url, config } = request.routeOptions;
      if (url !== undefined && config.latency !== false) {
        request.apiLatencySurface = apiLatencySurface(url);
        request.apiLatencyReply = reply;
        reply.raw.once('close', () => left(request, reply));
      }
      done();
    });
    app.addHook('onResponse', (request, reply, done) => {
      const surface = claim(request);
      if (surface !== null) recorder.record(surface, reply.elapsedTime, reply.statusCode);
      done();
    });
    app.addHook('onRequestAbort', (request, done) => {
      const reply = request.apiLatencyReply;
      const surface = claim(request);
      if (surface !== null && reply !== null) recorder.record(surface, reply.elapsedTime, null);
      done();
    });

    let timer: NodeJS.Timeout | undefined;
    const flushMs = options.flushMs ?? API_LATENCY_FLUSH_MS;
    app.addHook('onReady', async () => {
      if (flushMs <= 0) return;
      timer = setInterval(() => void recorder.flush(), flushMs);
      timer.unref();
    });
    // Before the app's own close hook quits Valkey (onClose hooks run in reverse order of registration).
    app.addHook('onClose', async () => {
      clearInterval(timer);
      await recorder.close();
    });
  },
  { name: 'api-latency', fastify: '5.x' },
);
