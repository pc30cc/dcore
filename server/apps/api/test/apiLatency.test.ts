import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { API_LATENCY_BUCKETS, apiLatencyBucket, apiLatencyMinute, createKeys, type ApiLatencySurface } from '@app/shared/server';
import Fastify, { type FastifyBaseLogger, type FastifyInstance, type FastifyRequest } from 'fastify';
import { Redis } from 'ioredis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiApp } from '../src/app.js';
import { API_LATENCY_WARN_EVERY_MS, ApiLatencyRecorder, apiLatencyPlugin } from '../src/plugins/apiLatency.js';
import { ClientPolicyHolder, OPEN_POLICY } from '../src/plugins/client.js';
import { ADMIN_ORIGIN, TEST_REDIS_URL, hasInfrastructure, testApp, testConfig } from './support.js';

/**
 * The API's response time: what the hooks count (matched routes only, by
 * surface, with their 5xx and 429, and a request the client left before the
 * answer, once; never a probe, a route marked `latency: false` or a CORS
 * preflight) and how a process flushes it to kv-core (one MULTI, the keys'
 * expiry, a failure dropped with a rare warning, a last flush on close).
 */

const NOW = Date.parse('2026-11-27T09:58:30.000Z');
const MINUTE = apiLatencyMinute(NOW);
/** An app's requests carry X-Client; every version is let in. */
const CLIENT = { 'x-client': 'play/1' };
const policy = new ClientPolicyHolder();
policy.set(OPEN_POLICY);

let app: ApiApp | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

/** How long the stalled routes take to answer; the client leaves well before. */
const STALL_MS = 600;
const LEAVE_MS = 150;

async function started(env: Record<string, string> = {}, more?: (api: ApiApp) => void): Promise<ApiApp> {
  app = await testApp(testConfig(env), { clientPolicy: policy, apiLatency: { now: () => NOW, flushMs: 0 } });
  more?.(app);
  app.get('/v1/test/ok', { config: { pgBudget: 0 } }, async () => ({ ok: true }));
  app.get('/v1/test/slow', { config: { pgBudget: 0 } }, async () => {
    await sleep(30);
    return {};
  });
  // GET and POST: a POST's JSON body is read before the handler stalls.
  for (const url of ['/v1/test/stall', '/v1/admin/test/stall']) {
    app.route({ method: ['GET', 'POST'], url, config: { pgBudget: 0 }, handler: async () => {
      await sleep(STALL_MS);
      return {};
    } });
  }
  app.route({ method: ['GET', 'POST'], url: '/v1/test/stall-held', config: { pgBudget: 0, latency: false }, handler: async () => {
    await sleep(STALL_MS);
    return {};
  } });
  app.post('/v1/test/ok', { config: { pgBudget: 0 } }, async (request) => ({ got: request.body }));
  app.route({ method: ['GET', 'POST'], url: '/v1/test/broken', config: { pgBudget: 0 }, handler: async () => {
    throw new Error('broken on purpose');
  } });
  app.get('/v1/test/busy', { config: { pgBudget: 0 } }, async (_request, reply) => reply.code(429).send({}));
  app.route({ method: ['GET', 'POST'], url: '/v1/test/held', config: { pgBudget: 0, latency: false }, handler: async () => ({}) });
  app.get('/v1/admin/test/ok', { config: { pgBudget: 0 } }, async () => ({}));
  app.post('/v1/webhooks/test', { config: { pgBudget: 0 } }, async () => ({}));
  await app.ready();
  return app;
}

/** The counts waiting for the next flush, of one surface in the test's minute. */
function pending(surface: ApiLatencySurface) {
  return app!.apiLatency.peek().find((entry) => entry.surface === surface && entry.minute === MINUTE)?.counts;
}

describe('the response time hook', () => {
  it('counts every answer of a matched route by surface, with its 5xx and 429; webhooks are the app’s', async () => {
    const api = await started();
    for (const url of ['/v1/test/ok', '/v1/test/ok', '/v1/test/broken', '/v1/test/busy']) await api.inject({ method: 'GET', url, headers: CLIENT });
    expect((await api.inject({ method: 'POST', url: '/v1/webhooks/test', headers: CLIENT, payload: {} })).statusCode).toBe(200);
    const admin = await api.inject({ method: 'GET', url: '/v1/admin/test/ok', headers: { origin: ADMIN_ORIGIN } });
    expect(admin.statusCode).toBeLessThan(500);
    expect(pending('app')).toMatchObject({ requests: 5, serverErrors: 1, throttled: 1 });
    expect(pending('admin')).toMatchObject({ requests: 1, serverErrors: 0, throttled: 0 });
    expect(api.apiLatency.peek()).toHaveLength(2);
  });

  it('leaves out an unknown path, a route marked latency: false, the probes and the CORS preflights', async () => {
    const site = 'https://site.test.invalid';
    const api = await started({ SITE_ORIGIN: site });
    expect((await api.inject({ method: 'GET', url: '/v1/nothing/here', headers: CLIENT })).statusCode).toBe(404);
    expect((await api.inject({ method: 'GET', url: '/v1/test/held', headers: CLIENT })).statusCode).toBe(200);
    expect((await api.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
    await api.inject({ method: 'GET', url: '/readyz' });
    const preflight = await api.inject({
      method: 'OPTIONS',
      url: '/v1/admin/test/ok',
      headers: { origin: ADMIN_ORIGIN, 'access-control-request-method': 'GET' },
    });
    expect(preflight.headers['access-control-allow-origin']).toBe(ADMIN_ORIGIN);
    // An explicit OPTIONS route (the website's preflight of account deletion) says latency: false itself.
    const ownPreflight = await api.inject({
      method: 'OPTIONS',
      url: '/v1/public/account-deletion/start',
      headers: { origin: site, 'access-control-request-method': 'POST' },
    });
    expect(ownPreflight.statusCode).toBe(204);
    expect(ownPreflight.headers['access-control-allow-origin']).toBe(site);
    expect(api.apiLatency.peek()).toEqual([]);
  });

  it('takes the time from reply.elapsedTime', async () => {
    const api = await started();
    await api.inject({ method: 'GET', url: '/v1/test/slow', headers: CLIENT });
    const buckets = pending('app')!.buckets;
    expect(buckets).toHaveLength(API_LATENCY_BUCKETS);
    // At least 30 ms: nothing in a bucket under it.
    expect(buckets.slice(0, apiLatencyBucket(30)).every((n) => n === 0)).toBe(true);
    expect(buckets.slice(apiLatencyBucket(30)).reduce((sum, n) => sum + n, 0)).toBe(1);
  });
});

/** A request over a real connection: a GET, or with `body` a POST of it as JSON, sent whole. */
function send(api: Pick<FastifyInstance, 'server'>, url: string, headers: Record<string, string>, body?: unknown): http.ClientRequest {
  const { port } = api.server.address() as AddressInfo;
  const json = body === undefined ? undefined : JSON.stringify(body);
  const request = http.request({
    host: '127.0.0.1',
    port,
    path: url,
    method: json === undefined ? 'GET' : 'POST',
    agent: false,
    headers: json === undefined ? headers : { ...headers, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(json)) },
  });
  request.end(json);
  return request;
}

/** A request (see `send`) that the client gives up on after `ms`, before the answer. */
async function leave(api: ApiApp, url: string, headers: Record<string, string>, ms: number, body?: unknown): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = send(api, url, headers, body);
    request.on('response', () => reject(new Error(`${url} answered before the client left`)));
    request.on('error', () => undefined);
    setTimeout(() => {
      request.destroy();
      resolve();
    }, ms);
  });
}

/** A request (see `send`) read to its end: its status. */
async function answered(api: Pick<FastifyInstance, 'server'>, url: string, headers: Record<string, string>, body?: unknown): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const request = send(api, url, headers, body);
    request.on('error', reject);
    request.on('response', (response) => {
      response.resume();
      response.on('end', () => resolve(response.statusCode ?? 0));
    });
  });
}

/** The requests counted in buckets `from` to `to` (bucket indexes, both included). */
const between = (buckets: readonly number[], from: number, to: number) => buckets.slice(from, to + 1).reduce((sum, n) => sum + n, 0);

describe('a request the client leaves before the answer', () => {
  // A GET (Fastify reports it gone with onRequestAbort too) and a POST whose JSON body was read (only its response's close tells).
  it.each([
    ['a GET', undefined],
    ['a POST whose JSON body was read', { note: 'read before the handler stalls' }],
  ])('counts %s once, in n and the bucket of the time it had taken when the client left, by its surface; never for latency: false', async (_name, body) => {
    const api = await started();
    const record = vi.spyOn(api.apiLatency, 'record');
    await api.listen({ port: 0, host: '127.0.0.1' });
    await Promise.all([
      leave(api, '/v1/test/stall', CLIENT, LEAVE_MS, body),
      leave(api, '/v1/admin/test/stall', { origin: ADMIN_ORIGIN }, LEAVE_MS, body),
      leave(api, '/v1/test/stall-held', CLIENT, LEAVE_MS, body),
    ]);
    await vi.waitFor(() => {
      expect(pending('app')?.requests).toBe(1);
      expect(pending('admin')?.requests).toBe(1);
    });
    for (const surface of ['app', 'admin'] as const) {
      const counts = pending(surface)!;
      // Not an answer: neither a server error nor a refusal.
      expect(counts).toMatchObject({ requests: 1, serverErrors: 0, throttled: 0 });
      // About LEAVE_MS (from the request's start to the client's leaving), well under the handler's STALL_MS.
      expect(between(counts.buckets, apiLatencyBucket(LEAVE_MS - 50), apiLatencyBucket(STALL_MS - 100)), surface).toBe(1);
    }
    // The handlers end after the client left: nothing more is counted (never twice), and the held route never.
    await sleep(STALL_MS + 200);
    expect(pending('app')).toMatchObject({ requests: 1 });
    expect(pending('admin')).toMatchObject({ requests: 1 });
    expect(api.apiLatency.peek()).toHaveLength(2);
    expect(record.mock.calls.map(([surface, , status]) => [surface, status]).sort()).toEqual([
      ['admin', null],
      ['app', null],
    ]);
  });

  it('counts a normal answer once, with its status: a GET and a POST with a JSON body, over a real connection, whose response then closes', async () => {
    const api = await started();
    const record = vi.spyOn(api.apiLatency, 'record');
    await api.listen({ port: 0, host: '127.0.0.1' });
    expect(await answered(api, '/v1/test/ok', CLIENT)).toBe(200);
    expect(await answered(api, '/v1/test/ok', CLIENT, { note: 'a body' })).toBe(200);
    expect(await answered(api, '/v1/test/broken', CLIENT)).toBe(500);
    expect(await answered(api, '/v1/test/broken', CLIENT, { note: 'a body' })).toBe(500);
    expect(await answered(api, '/v1/test/held', CLIENT)).toBe(200);
    expect(await answered(api, '/v1/test/held', CLIENT, { note: 'a body' })).toBe(200);
    // Every response has closed by now; the close after an answer adds nothing.
    await sleep(100);
    expect(pending('app')).toMatchObject({ requests: 4, serverErrors: 2, throttled: 0 });
    expect(api.apiLatency.peek()).toHaveLength(1);
    expect(record.mock.calls.map(([, , status]) => status).sort()).toEqual([200, 200, 500, 500]);
  });

  it('never takes a finished answer for a client gone, even when its count waits on an earlier onResponse hook', async () => {
    const bare = Fastify();
    try {
      bare.decorate('redis', fakeRedis().redis);
      bare.decorate('keys', createKeys('t:'));
      // Ahead of the plugin's hooks, and slow: the answer's response has closed before the plugin's onResponse runs.
      bare.addHook('onResponse', async () => {
        await sleep(30);
      });
      await bare.register(apiLatencyPlugin, { now: () => NOW, flushMs: 0 });
      bare.post('/v1/test/broken', async () => {
        throw new Error('broken on purpose');
      });
      const record = vi.spyOn(bare.apiLatency, 'record');
      await bare.listen({ port: 0, host: '127.0.0.1' });
      expect(await answered(bare, '/v1/test/broken', {}, { note: 'a body' })).toBe(500);
      await vi.waitFor(() => expect(record).toHaveBeenCalledTimes(1));
      await sleep(50);
      expect(record.mock.calls.map(([surface, , status]) => [surface, status])).toEqual([['app', 500]]);
      expect(bare.apiLatency.peek()[0]?.counts).toMatchObject({ requests: 1, serverErrors: 1 });
    } finally {
      await bare.close();
    }
  });

  it('listens for the close only on a counted route: never on latency: false or an unknown path', async () => {
    const listeners = new Map<string, number>();
    const api = await started({}, (api) => {
      // After the plugin's own onRequest: what it has attached.
      api.addHook('onRequest', (request, reply, done) => {
        listeners.set(request.url, reply.raw.listenerCount('close'));
        done();
      });
    });
    for (const url of ['/v1/test/ok', '/v1/test/held', '/v1/nothing/here']) await api.inject({ method: 'GET', url, headers: CLIENT });
    expect(listeners.size).toBe(3);
    expect(listeners.get('/v1/test/ok')).toBe(listeners.get('/v1/test/held')! + 1);
    expect(listeners.get('/v1/nothing/here')).toBe(listeners.get('/v1/test/held'));
  });

  it('never throws from the close: a recorder that fails there leaves the API serving', async () => {
    const api = await started();
    const record = vi.spyOn(api.apiLatency, 'record').mockImplementationOnce(() => {
      throw new Error('a recorder that fails');
    });
    await api.listen({ port: 0, host: '127.0.0.1' });
    await leave(api, '/v1/test/stall', CLIENT, LEAVE_MS, { note: 'a body' });
    await vi.waitFor(() => expect(record).toHaveBeenCalledTimes(1));
    expect(record.mock.calls[0]![2]).toBeNull();
    expect(await answered(api, '/v1/test/ok', CLIENT)).toBe(200);
    expect(pending('app')).toMatchObject({ requests: 1, serverErrors: 0 });
  });

  it('counts an answered request once even when the client is then reported gone, and a gone one once even when it is then answered', async () => {
    const seen: string[] = [];
    let raw: FastifyRequest['raw'] | undefined;
    let release: (() => void) | undefined;
    const api = await started({}, (api) => {
      api.get('/v1/test/kept', { config: { pgBudget: 0 } }, async (request) => {
        raw = request.raw;
        return {};
      });
      api.get('/v1/test/waits', { config: { pgBudget: 0 } }, async (request) => {
        raw = request.raw;
        await new Promise<void>((resolve) => (release = resolve));
        return {};
      });
      // After the plugin's own: they see what it has already done.
      api.addHook('onResponse', async (request) => void seen.push(`answered ${request.url}`));
      api.addHook('onRequestAbort', async (request) => void seen.push(`left ${request.url}`));
    });
    /** What Node reports when the client leaves first: the request aborted, then closed. */
    const clientLeft = (message: NonNullable<typeof raw>) => {
      Object.defineProperty(message, 'aborted', { value: true, configurable: true });
      message.emit('close');
    };

    // Answered, then reported gone.
    expect((await api.inject({ method: 'GET', url: '/v1/test/kept', headers: CLIENT })).statusCode).toBe(200);
    clientLeft(raw!);
    await vi.waitFor(() => expect(seen).toEqual(['answered /v1/test/kept', 'left /v1/test/kept']));
    expect(pending('app')).toMatchObject({ requests: 1, serverErrors: 0 });

    // Gone, then answered.
    raw = undefined;
    const answer = api.inject({ method: 'GET', url: '/v1/test/waits', headers: CLIENT });
    await vi.waitFor(() => expect(raw).toBeDefined());
    clientLeft(raw!);
    await vi.waitFor(() => expect(seen).toContain('left /v1/test/waits'));
    expect(pending('app')).toMatchObject({ requests: 2 });
    release!();
    expect((await answer).statusCode).toBe(200);
    await vi.waitFor(() => expect(seen).toContain('answered /v1/test/waits'));
    expect(pending('app')).toMatchObject({ requests: 2, serverErrors: 0 });
  });
});

/** A Valkey stand-in that records each transaction's commands; `fail` makes exec reject, `replyError` makes one reply an error. A plain pipeline is refused. */
function fakeRedis(options: { fail?: Error; replyError?: Error } = {}) {
  const pipelines: string[][][] = [];
  const redis = {
    pipeline() {
      throw new Error('a plain pipeline: the counts and their expiry must go in one MULTI');
    },
    multi() {
      const commands: string[][] = [];
      pipelines.push(commands);
      const pipeline = {
        hincrby(key: string, field: string, n: number) {
          commands.push(['hincrby', key, field, String(n)]);
          return pipeline;
        },
        expire(key: string, seconds: number) {
          commands.push(['expire', key, String(seconds)]);
          return pipeline;
        },
        async exec() {
          if (options.fail) throw options.fail;
          return commands.map((_, i) => (i === 0 && options.replyError ? [options.replyError, null] : [null, 1]));
        },
      };
      return pipeline;
    },
  };
  return { redis: redis as unknown as Redis, pipelines };
}

function recorder(redis: Redis, clock: { now: number }) {
  const warn = vi.fn();
  const log = { warn } as unknown as FastifyBaseLogger;
  return { warn, recorder: new ApiLatencyRecorder({ redis, keys: createKeys('t:'), log, now: () => clock.now }) };
}

describe('the response time flush', () => {
  it('adds every surface and minute in one MULTI: HINCRBY per field that is not zero, EXPIRE 7200 per key', async () => {
    const clock = { now: NOW };
    const fake = fakeRedis();
    const { recorder: r } = recorder(fake.redis, clock);
    r.record('app', 3, 200);
    r.record('app', 120, 503);
    r.record('admin', 40, 429);
    clock.now += 60_000;
    r.record('app', 3, 200);
    await r.flush();
    expect(fake.pipelines).toHaveLength(1);
    expect(fake.pipelines[0]).toEqual([
      ['hincrby', `t:apilat:app:${MINUTE}`, 'n', '2'],
      ['hincrby', `t:apilat:app:${MINUTE}`, 'e', '1'],
      ['hincrby', `t:apilat:app:${MINUTE}`, 'b0', '1'],
      ['hincrby', `t:apilat:app:${MINUTE}`, 'b6', '1'],
      ['expire', `t:apilat:app:${MINUTE}`, '7200'],
      ['hincrby', `t:apilat:admin:${MINUTE}`, 'n', '1'],
      ['hincrby', `t:apilat:admin:${MINUTE}`, 't', '1'],
      ['hincrby', `t:apilat:admin:${MINUTE}`, 'b3', '1'],
      ['expire', `t:apilat:admin:${MINUTE}`, '7200'],
      ['hincrby', `t:apilat:app:${MINUTE + 1}`, 'n', '1'],
      ['hincrby', `t:apilat:app:${MINUTE + 1}`, 'b0', '1'],
      ['expire', `t:apilat:app:${MINUTE + 1}`, '7200'],
    ]);
    expect(r.peek()).toEqual([]);
    // Every key touched has its expiry in the same transaction.
    const touched = new Set(fake.pipelines[0]!.map(([, key]) => key));
    for (const key of touched) expect(fake.pipelines[0]!.filter(([command, k]) => command === 'expire' && k === key), key).toEqual([['expire', key, '7200']]);
    // Nothing counted since: no transaction.
    await r.flush();
    expect(fake.pipelines).toHaveLength(1);
  });

  it('drops the counts of a failed flush without throwing, and warns at most once per 5 minutes', async () => {
    const clock = { now: NOW };
    const fake = fakeRedis({ fail: new Error('Stream isn’t writeable and enableOfflineQueue options is false') });
    const { recorder: r, warn } = recorder(fake.redis, clock);
    r.record('app', 3, 200);
    await expect(r.flush()).resolves.toBeUndefined();
    expect(r.peek()).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![1]).toBe('api latency: counts not saved (dropped)');
    clock.now += API_LATENCY_WARN_EVERY_MS - 1;
    r.record('app', 3, 200);
    await r.flush();
    expect(warn).toHaveBeenCalledTimes(1);
    clock.now += 1;
    r.record('app', 3, 200);
    await r.flush();
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('counts an error reply in the transaction as a failed flush', async () => {
    const fake = fakeRedis({ replyError: new Error('WRONGTYPE') });
    const { recorder: r, warn } = recorder(fake.redis, { now: NOW });
    r.record('admin', 3, 200);
    await r.flush();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('never makes a request wait for a flush, and a Valkey that never answers holds the close for 2 s at most', async () => {
    const api = await started();
    const never = { hincrby: () => never, expire: () => never, exec: () => new Promise(() => undefined) };
    vi.spyOn(api.redis, 'multi').mockImplementation(() => never as unknown as ReturnType<Redis['multi']>);
    await api.inject({ method: 'GET', url: '/v1/test/ok', headers: CLIENT });
    void api.apiLatency.flush();
    const answer = await Promise.race([api.inject({ method: 'GET', url: '/v1/test/ok', headers: CLIENT }), sleep(1_000).then(() => null)]);
    expect(answer?.statusCode).toBe(200);
    expect(pending('app')).toMatchObject({ requests: 1 });
    const closing = Date.now();
    await api.close();
    app = undefined;
    expect(Date.now() - closing).toBeLessThan(4_000);
  });
});

describe.skipIf(!hasInfrastructure)('the response time flush (Valkey)', () => {
  it('adds to the minute’s hash with a 2 hour life, and flushes what is left when the API closes', async () => {
    const config = testConfig({ REDIS_URL: TEST_REDIS_URL ?? '' });
    const api = await testApp(config, { clientPolicy: policy, apiLatency: { now: () => NOW, flushMs: 0 } });
    app = api;
    api.get('/v1/test/ok', { config: { pgBudget: 0 } }, async () => ({ ok: true }));
    await api.ready();
    await vi.waitFor(() => expect(api.redis.status).toBe('ready'), { timeout: 5_000 });
    const key = createKeys(config.redis.keyPrefix).apiLatency('app', MINUTE);
    const reader = new Redis(TEST_REDIS_URL ?? '');
    try {
      await api.inject({ method: 'GET', url: '/v1/test/ok', headers: CLIENT });
      await api.inject({ method: 'GET', url: '/v1/test/ok', headers: CLIENT });
      await api.apiLatency.flush();
      expect(await reader.hget(key, 'n')).toBe('2');
      const ttl = await reader.ttl(key);
      expect(ttl).toBeGreaterThan(7_100);
      expect(ttl).toBeLessThanOrEqual(7_200);
      // A second flush adds to it.
      await api.inject({ method: 'GET', url: '/v1/test/ok', headers: CLIENT });
      await api.apiLatency.flush();
      expect(await reader.hget(key, 'n')).toBe('3');
      // What is counted after the last flush goes on close.
      await api.inject({ method: 'GET', url: '/v1/test/ok', headers: CLIENT });
      await api.close();
      app = undefined;
      const hash = await reader.hgetall(key);
      expect(hash['n']).toBe('4');
      expect(Object.keys(hash).filter((field) => field.startsWith('b')).reduce((sum, field) => sum + Number(hash[field]), 0)).toBe(4);
    } finally {
      await reader.del(key);
      await reader.quit();
    }
  });

  it('leaves no key without its expiry: every key a flush touches has it, one whose counts were refused too', async () => {
    const prefix = `t${Date.now().toString(36)}:`;
    const keys = createKeys(prefix);
    const redis = new Redis(TEST_REDIS_URL ?? '');
    const clock = { now: NOW };
    const warn = vi.fn();
    const r = new ApiLatencyRecorder({ redis, keys, log: { warn } as unknown as FastifyBaseLogger, now: () => clock.now });
    try {
      // A key of the wrong type: its HINCRBY fails inside the transaction, the rest is applied.
      await redis.set(keys.apiLatency('admin', MINUTE), 'not a hash');
      r.record('app', 3, 200);
      r.record('app', 700, 503);
      r.record('admin', 40, 200);
      clock.now += 60_000;
      r.record('app', 12_000, null);
      await r.flush();
      expect(warn).toHaveBeenCalledTimes(1);
      const stored = await redis.keys(`${prefix}apilat:*`);
      expect(stored.sort()).toEqual([keys.apiLatency('admin', MINUTE), keys.apiLatency('app', MINUTE), keys.apiLatency('app', MINUTE + 1)].sort());
      for (const key of stored) {
        const ttl = await redis.ttl(key);
        expect(ttl, key).toBeGreaterThan(7_100);
        expect(ttl, key).toBeLessThanOrEqual(7_200);
      }
      expect(await redis.hgetall(keys.apiLatency('app', MINUTE))).toEqual({ n: '2', e: '1', b0: '1', b10: '1' });
      // The client that left: in n and its bucket only.
      expect(await redis.hgetall(keys.apiLatency('app', MINUTE + 1))).toEqual({ n: '1', b16: '1' });
    } finally {
      const stored = await redis.keys(`${prefix}*`);
      if (stored.length > 0) await redis.del(...stored);
      await redis.quit();
    }
  });
});
