import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { BROADCAST_CHANNEL, realtimeEnvelopeSchema, type RealtimeEnvelope } from '@app/shared';
import { FakeRealtimePublisher, claimConfigBroadcast, confirmConfigBroadcast, createKeys, noteConfigSeen, releaseConfigBroadcast, type KeyBuilder } from '@app/shared/server';
import type { Redis } from 'ioredis';
import pino from 'pino';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ConfigAnnouncer, type ConfigAnnouncerOptions } from '../src/ops/configAnnouncer.js';
import { connect, eventually, hasRedis } from './support.js';

/**
 * The shared channel's config announcements against Valkey, with the
 * realtime publisher faked: moves within the settle time fold into one
 * announcement of the latest version, a move whose message was missed is
 * found by the look, the floor keeps announcements apart, two replicas
 * announce a version once, the last version announced only rises, a lock
 * left without a life is taken over, a version published but not recorded
 * goes out again after the floor, a failed publish is tried again without
 * crashing the loop, a version that says nothing new to the phones is passed
 * over, and stop ends it (giving back a floor claimed as it stopped).
 */

const SETTLE_MS = 200;
const FLOOR_MS = 1_500;
const LOOK_MS = 50;

describe.skipIf(!hasRedis)('worker: config announcements on the shared channel (Valkey)', () => {
  let redis: Redis;
  const running: ConfigAnnouncer[] = [];
  const prefixes: string[] = [];
  let seq = 0;
  const nextId = () => String(1287390234923417600n + BigInt((seq += 1)));

  beforeAll(() => {
    redis = connect();
  });

  afterEach(async () => {
    await Promise.all(running.splice(0).map((a) => a.stop()));
  });

  afterAll(async () => {
    for (const prefix of prefixes) {
      const left = await redis.keys(`${prefix}*`);
      if (left.length > 0) await redis.del(...left);
    }
    redis?.disconnect();
  });

  function deployment(): KeyBuilder {
    const prefix = `t${randomBytes(4).toString('hex')}:`;
    prefixes.push(prefix);
    return createKeys(prefix);
  }

  function announcer(keys: KeyBuilder, realtime: FakeRealtimePublisher, options: Partial<ConfigAnnouncerOptions> = {}): ConfigAnnouncer {
    const made = new ConfigAnnouncer({ redis, keys, realtime, nextId, log: pino({ level: 'silent' }), settleMs: SETTLE_MS, floorMs: FLOOR_MS, lookMs: LOOK_MS, ...options });
    running.push(made);
    made.start();
    return made;
  }

  /** A config save as the panel announces it: the new version, then the message. */
  async function move(keys: KeyBuilder, announce = true): Promise<number> {
    const version = await redis.incr(keys.configVersion());
    if (announce) await redis.publish(keys.configChannel(), String(version));
    return version;
  }

  const sent = (realtime: FakeRealtimePublisher): RealtimeEnvelope[] => realtime.on(BROADCAST_CHANNEL);
  const versions = (realtime: FakeRealtimePublisher): number[] => sent(realtime).map((e) => (e.d as { v: number }).v);

  it('folds the moves of the settle time into one announcement of the latest version, on the shared channel only', async () => {
    const keys = deployment();
    const realtime = new FakeRealtimePublisher();
    const loop = announcer(keys, realtime);
    // Subscribed before the first move.
    await eventually(async () => (await redis.pubsub('NUMSUB', keys.configChannel()))[1] === 1);
    const firstAt = Date.now();
    await move(keys);
    await move(keys);
    const latest = await move(keys);
    await eventually(() => loop.due() !== null);
    await sleep(SETTLE_MS / 2);
    expect(sent(realtime)).toEqual([]);
    await eventually(() => sent(realtime).length === 1, 3_000);
    expect(Date.now() - firstAt).toBeGreaterThanOrEqual(SETTLE_MS - 20);
    expect(versions(realtime)).toEqual([latest]);
    // Exactly the envelope the app reads, and nothing on any other channel.
    const envelope = sent(realtime)[0]!;
    expect(realtimeEnvelopeSchema.parse(envelope)).toEqual(envelope);
    expect(envelope).toMatchObject({ t: 'config', v: 1, d: { v: latest } });
    expect(realtime.published.map((p) => p.channels)).toEqual([[BROADCAST_CHANNEL]]);
    expect(await redis.get(keys.configBroadcastVersion())).toBe(String(latest));
    // Nothing more while nothing moves.
    await sleep(SETTLE_MS + 4 * LOOK_MS);
    expect(sent(realtime)).toHaveLength(1);
    expect(loop.due()).toBeNull();
  });

  it('finds a move whose message was missed at its next look', async () => {
    const keys = deployment();
    const realtime = new FakeRealtimePublisher();
    announcer(keys, realtime, { listen: false });
    const version = await move(keys, false);
    await eventually(() => sent(realtime).length === 1, 3_000);
    expect(versions(realtime)).toEqual([version]);
  });

  it('announces nothing for a deployment whose config never moved', async () => {
    const keys = deployment();
    const realtime = new FakeRealtimePublisher();
    const loop = announcer(keys, realtime);
    await sleep(SETTLE_MS + 4 * LOOK_MS);
    expect(sent(realtime)).toEqual([]);
    expect(loop.due()).toBeNull();
  });

  it('passes over a version that left what the phones read as it was, and announces the next that did not', async () => {
    const keys = deployment();
    const realtime = new FakeRealtimePublisher();
    // What an API process does as it loads a version.
    const seen = (version: number, document: string) => noteConfigSeen(redis, keys, version, document);
    const first = await move(keys, false);
    expect(await seen(first, 'a')).toBe(true);
    announcer(keys, realtime, { floorMs: 1 });
    await eventually(() => sent(realtime).length === 1, 3_000);
    // A setting of the server's own was saved, twice.
    for (let i = 0; i < 2; i += 1) expect(await seen(await move(keys), 'a')).toBe(false);
    await sleep(2 * SETTLE_MS + 6 * LOOK_MS);
    expect(versions(realtime)).toEqual([first]);
    const latest = await move(keys);
    expect(await seen(latest, 'b')).toBe(true);
    // A later save of the server's own hides nothing of what the phones have not heard yet.
    expect(await seen(await move(keys), 'b')).toBe(false);
    await eventually(() => sent(realtime).length === 2, 3_000);
    expect(versions(realtime)).toEqual([first, latest]);
    await sleep(2 * SETTLE_MS + 6 * LOOK_MS);
    expect(sent(realtime)).toHaveLength(2);
  });

  it('keeps announcements a floor apart, and then announces the version reached meanwhile', async () => {
    const keys = deployment();
    const realtime = new FakeRealtimePublisher();
    const loop = announcer(keys, realtime);
    await eventually(async () => (await redis.pubsub('NUMSUB', keys.configChannel()))[1] === 1);
    const first = await move(keys);
    await eventually(() => sent(realtime).length === 1, 3_000);
    const firstAt = Date.now();
    await move(keys);
    const latest = await move(keys);
    // Due after the settle time, then held by the floor until it ends.
    await sleep(SETTLE_MS + 4 * LOOK_MS);
    expect(sent(realtime)).toHaveLength(1);
    expect(loop.due()).not.toBeNull();
    expect(await redis.pttl(keys.configBroadcastLock())).toBeGreaterThan(0);
    await eventually(() => sent(realtime).length === 2, FLOOR_MS + 2_000);
    expect(Date.now() - firstAt).toBeGreaterThanOrEqual(FLOOR_MS - 100);
    expect(versions(realtime)).toEqual([first, latest]);
  });

  it('lets two replicas announce a version once', async () => {
    const keys = deployment();
    const realtime = new FakeRealtimePublisher();
    const a = announcer(keys, realtime);
    const b = announcer(keys, realtime);
    await eventually(async () => (await redis.pubsub('NUMSUB', keys.configChannel()))[1] === 2);
    const version = await move(keys);
    // Both saw the move.
    await eventually(() => a.due() !== null && b.due() !== null);
    await eventually(() => sent(realtime).length === 1, 3_000);
    await sleep(SETTLE_MS + 6 * LOOK_MS);
    expect(versions(realtime)).toEqual([version]);
    // A third process starting later finds the version announced and stays quiet.
    const c = announcer(keys, realtime, { listen: false });
    await sleep(4 * LOOK_MS);
    expect(c.due()).toBeNull();
    expect(sent(realtime)).toHaveLength(1);
  });

  it('only raises the last version announced, and gives the floor back only to its own claim', async () => {
    const keys = deployment();
    await redis.set(keys.configVersion(), '5');
    await redis.set(keys.configBroadcastVersion(), '10');
    // Nothing newer than what was announced: nothing to claim (a lost cfg:v never announces an older version).
    expect(await claimConfigBroadcast(redis, keys, 'a', FLOOR_MS)).toEqual({ state: 'current', version: 5 });
    expect(await confirmConfigBroadcast(redis, keys, 7)).toBe(false);
    expect(await redis.get(keys.configBroadcastVersion())).toBe('10');
    await redis.set(keys.configVersion(), '12');
    expect(await claimConfigBroadcast(redis, keys, 'a', FLOOR_MS)).toEqual({ state: 'claimed', version: 12 });
    const held = await claimConfigBroadcast(redis, keys, 'b', FLOOR_MS);
    expect(held).toMatchObject({ state: 'floor', version: 12 });
    expect(held.state === 'floor' && held.waitMs > 0 && held.waitMs <= FLOOR_MS).toBe(true);
    // Another claim's token gives nothing back.
    expect(await releaseConfigBroadcast(redis, keys, 'b')).toBe(false);
    expect(await redis.get(keys.configBroadcastLock())).toBe('a');
    expect(await confirmConfigBroadcast(redis, keys, 12)).toBe(true);
    expect(await redis.get(keys.configBroadcastVersion())).toBe('12');
    // The lock stays for its floor after an announcement; only a failed one gives it back.
    expect(await redis.pttl(keys.configBroadcastLock())).toBeGreaterThan(0);
    expect(await releaseConfigBroadcast(redis, keys, 'a')).toBe(true);
    expect(await redis.exists(keys.configBroadcastLock())).toBe(0);
    expect(await claimConfigBroadcast(redis, keys, 'c', FLOOR_MS)).toEqual({ state: 'current', version: 12 });
  });

  it('takes over a floor whose lock was left without a time to live', async () => {
    const keys = deployment();
    await redis.set(keys.configVersion(), '3');
    await redis.set(keys.configBroadcastLock(), 'stale');
    expect(await claimConfigBroadcast(redis, keys, 'fresh', FLOOR_MS)).toEqual({ state: 'claimed', version: 3 });
    expect(await redis.get(keys.configBroadcastLock())).toBe('fresh');
    const life = await redis.pttl(keys.configBroadcastLock());
    expect(life).toBeGreaterThan(0);
    expect(life).toBeLessThanOrEqual(FLOOR_MS);
  });

  it('announces again, once the floor ends, a version a process published but did not record', async () => {
    const keys = deployment();
    const realtime = new FakeRealtimePublisher();
    const version = await move(keys, false);
    // The other process claimed and published, then died before `done`: cfg:bv is behind, the floor holds.
    expect(await claimConfigBroadcast(redis, keys, 'dead', FLOOR_MS)).toEqual({ state: 'claimed', version });
    const claimedAt = Date.now();
    announcer(keys, realtime, { listen: false });
    await sleep(SETTLE_MS + 4 * LOOK_MS);
    expect(sent(realtime)).toEqual([]);
    await eventually(() => sent(realtime).length === 1, FLOOR_MS + 2_000);
    expect(Date.now() - claimedAt).toBeGreaterThanOrEqual(FLOOR_MS - 100);
    expect(versions(realtime)).toEqual([version]);
    expect(await redis.get(keys.configBroadcastVersion())).toBe(String(version));
  });

  it('gives the floor back, and publishes nothing, when stopped while its claim is in flight', async () => {
    const keys = deployment();
    const realtime = new FakeRealtimePublisher();
    await move(keys, false);
    const loop = new ConfigAnnouncer({ redis, keys, realtime, nextId, log: pino({ level: 'silent' }), settleMs: 0, floorMs: FLOOR_MS, lookMs: 60_000, listen: false });
    running.push(loop);
    const modes: unknown[] = [];
    const record = (...args: unknown[]) => void modes.push(...args.filter((a) => a === 'claim' || a === 'release'));
    const spies = [vi.spyOn(redis, 'evalsha'), vi.spyOn(redis, 'eval')];
    try {
      loop.moved();
      const step = loop.check();
      // The claim is on its way to Valkey when the process stops.
      await loop.stop();
      await step;
      for (const spy of spies) for (const call of spy.mock.calls) record(...call);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(modes).toEqual(['claim', 'release']);
    expect(await redis.exists(keys.configBroadcastLock())).toBe(0);
    expect(await redis.get(keys.configBroadcastVersion())).toBeNull();
    expect(sent(realtime)).toEqual([]);
  });

  it('logs a failed publish and tries again at the next look with the same event id, without crashing the loop', async () => {
    const keys = deployment();
    const realtime = new FakeRealtimePublisher();
    const failures: unknown[] = [];
    const log = pino({ level: 'warn' }, { write: (line: string) => void failures.push(JSON.parse(line)) });
    const attempts: string[] = [];
    const publish = realtime.publish.bind(realtime);
    realtime.publish = async (channel, envelope) => {
      attempts.push(envelope.id);
      return publish(channel, envelope);
    };
    realtime.failWith = new Error('centrifugo unreachable');
    announcer(keys, realtime, { log, listen: false });
    const version = await move(keys, false);
    await eventually(() => attempts.length >= 2, 3_000);
    expect(sent(realtime)).toEqual([]);
    expect(failures.length).toBeGreaterThanOrEqual(1);
    // The floor was given back, so the retry did not wait for it.
    expect(await redis.get(keys.configBroadcastVersion())).toBeNull();
    realtime.failWith = null;
    await eventually(() => sent(realtime).length === 1, 3_000);
    expect(versions(realtime)).toEqual([version]);
    expect(new Set(attempts).size).toBe(1);
    expect(sent(realtime)[0]!.id).toBe(attempts[0]);
    expect(await redis.get(keys.configBroadcastVersion())).toBe(String(version));
  });

  it('stops cleanly: no timer, no subscriber, nothing announced after stop', async () => {
    const keys = deployment();
    const realtime = new FakeRealtimePublisher();
    const loop = announcer(keys, realtime);
    await eventually(async () => (await redis.pubsub('NUMSUB', keys.configChannel()))[1] === 1);
    await move(keys);
    await eventually(() => loop.due() !== null);
    const started = Date.now();
    await loop.stop();
    expect(Date.now() - started).toBeLessThan(1_500);
    await eventually(async () => (await redis.pubsub('NUMSUB', keys.configChannel()))[1] === 0);
    await move(keys);
    await sleep(SETTLE_MS + 4 * LOOK_MS);
    expect(sent(realtime)).toEqual([]);
    // Stopping twice is harmless.
    await loop.stop();
  });
});
