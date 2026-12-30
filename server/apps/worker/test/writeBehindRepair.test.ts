import { randomBytes } from 'node:crypto';
import { createPool, missingPartitionOf, type Pool } from '@app/db';
import { idFloor, idTime } from '@app/shared';
import { FakeRealtimePublisher, IdGenerator, createKeys, createPublicIds, parseMessageEntry, utcDay } from '@app/shared/server';
import type { Redis } from 'ioredis';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  classifyWriteBehindError,
  defaultConsumers,
  isPartitionParent,
  likeBatchHandler,
  loadConfig,
  loadPartitionParents,
  messageBatchHandler,
  outsideEntries,
  probeDatabase,
  startBatchConsumer,
  startStreamConsumer,
  streamIdMs,
  type BatchConsumer,
  type JobContext,
  type StreamConsumer,
  type StreamDelivery,
} from '../src/index.js';
import { FakePhotoModerator } from '../src/photos/moderation.js';
import type { WorkerServices } from '../src/services.js';
import { ensureGroupRoles, hasDatabase, loginRole, migratedDatabase, type TestDatabase } from './db.js';
import { TEST_REDIS_URL, baseEnv, connect, eventually, hasRedis } from './support.js';

/**
 * Write-behind durability on the real migrations as the worker's role
 * (app_rw and app_maint): a row whose partition is missing is retried, the
 * partition made (a past period inside the retention too) and the row
 * written, nothing dead-lettered; a row outside that range dead-lettered
 * after five deliveries; a batch's entry-by-entry retry that repairs
 * nothing again and logs once, and counts no shortfall; and the consumers'
 * record (`ops:wb:<stream>`) the alert checks read.
 */
describe.skipIf(!hasDatabase || !hasRedis)('write-behind: missing partitions and the consumers’ record (PostgreSQL, Valkey)', () => {
  let db: TestDatabase;
  let worker: Awaited<ReturnType<typeof loginRole>>;
  let pg: Pool;
  let redis: Redis;
  let ids: IdGenerator;
  let context: JobContext;
  const prefix = `t${randomBytes(4).toString('hex')}:`;
  const keys = createKeys(prefix);
  const extra: Redis[] = [];
  const env = baseEnv();

  beforeAll(async () => {
    await ensureGroupRoles();
    worker = await loginRole(['app_rw', 'app_maint']);
    db = await migratedDatabase();
    pg = createPool({ connectionString: db.urlFor(worker.name, worker.password), applicationName: 'wb-repair-test', max: 4 });
    redis = connect();
    ids = new IdGenerator({ redis, keyPrefix: prefix });
    await ids.start();
    const services: WorkerServices = {
      pg,
      cache: redis,
      ids,
      keys,
      publicIds: createPublicIds(env['ID_PUBLIC_KEY']!, env['ID_BILLING_KEY']!),
      realtime: new FakeRealtimePublisher(),
      media: null,
      photoModerator: new FakePhotoModerator({ autoApprove: false }),
    };
    const config = loadConfig({ ...env, DATABASE_URL: db.url, REDIS_URL: TEST_REDIS_URL ?? '', REDIS_KEY_PREFIX: prefix, WORKER_ID: 'wb-repair-test' });
    context = { config, redis, log: pino({ level: 'silent' }), services };
  }, 90_000);

  afterAll(async () => {
    await Promise.allSettled(extra.map((x) => x.quit()));
    await ids?.stop();
    await pg?.end();
    const left = await redis.keys(`${prefix}*`);
    if (left.length > 0) await redis.del(...left);
    await redis?.quit();
    await db?.drop();
    await worker?.drop();
  });

  function connection(): Redis {
    const x = connect();
    extra.push(x);
    return x;
  }

  async function conversation(): Promise<{ id: string; lo: string; hi: string }> {
    const people: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const id = ids.nextId();
      await db.admin.query(`INSERT INTO users (id, status, birth_date, gender, country, onboarding_step) VALUES ($1, 3, DATE '1993-04-05', 1, 'IR', 30)`, [id]);
      people.push(id);
    }
    const [lo, hi] = BigInt(people[0]!) < BigInt(people[1]!) ? [people[0]!, people[1]!] : [people[1]!, people[0]!];
    const id = ids.nextId();
    await db.admin.query(`INSERT INTO matches (id, user_lo, user_hi, source, flags) VALUES ($1, $2, $3, 1, 3)`, [id, lo, hi]);
    return { id, lo, hi };
  }

  /** Next month's messages partition, dropped (as if maintenance had not run); returns an id inside it. */
  async function dropNextMonth(): Promise<{ name: string; id: string }> {
    const now = new Date();
    const inside = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 3);
    const { rows } = await db.admin.query<{ name: string }>(`SELECT partition_create('messages', $1::timestamptz) AS name`, [new Date(inside).toISOString()]);
    const name = rows[0]!.name;
    await db.admin.query(`DROP TABLE part.${name}`);
    return { name, id: (idFloor(inside) + 7n).toString() };
  }

  async function partitionExists(name: string): Promise<boolean> {
    const { rows } = await db.admin.query<{ n: string | null }>(`SELECT to_regclass(format('part.%I', $1::text))::text AS n`, [name]);
    return rows[0]!.n !== null;
  }

  async function pendingCount(stream: string, group: string): Promise<number> {
    return Number(((await redis.xpending(stream, group)) as [number])[0]);
  }

  async function record(key: string): Promise<Record<string, string>> {
    return redis.hgetall(key);
  }

  function messageWriter(
    options: {
      claimIdleMs?: number;
      claimIntervalMs?: number;
      log?: { warn(d: Record<string, unknown>, m: string): void; error(d: Record<string, unknown>, m: string): void };
      outside?: (entries: readonly StreamDelivery[]) => Promise<readonly string[]>;
    } = {},
    handlerContext: JobContext = context,
  ): BatchConsumer {
    return startBatchConsumer({
      redis: connection(),
      stream: keys.stream('msg'),
      group: 'pg',
      consumer: 'wb-repair-test',
      handler: messageBatchHandler(handlerContext),
      waiting: (error) => missingPartitionOf(error, isPartitionParent) !== null,
      blockMs: 100,
      lingerMs: 0,
      watermarkKey: keys.streamWatermark('msg'),
      recordKey: keys.opsWriteBehind('msg'),
      classify: classifyWriteBehindError,
      probe: () => probeDatabase(context),
      maxDeliveries: 0,
      redactFields: ['b'],
      outside: (entries) => outsideEntries(handlerContext, 'messages', entries, (fields) => idTime(parseMessageEntry(fields).id).getTime()),
      ...options,
    });
  }

  it('calls a row with no partition a failure to retry, not a rejected row', async () => {
    const conv = await conversation();
    const { name, id } = await dropNextMonth();
    const refused = await pg
      .query(`INSERT INTO messages (match_id, id, sender_id, kind, flags, body) VALUES ($1, $2, $3, 1, 0, 'x')`, [conv.id, id, conv.lo])
      .then(() => null, (error: unknown) => error);
    // The classifier asks the registered parents the writer loads before rethrowing.
    await loadPartitionParents(pg);
    expect(missingPartitionOf(refused, isPartitionParent)).toBe('messages');
    expect((refused as { routine?: string }).routine).toBe('ExecFindPartition');
    expect(classifyWriteBehindError(refused)).toBe('failed');
    // A CHECK constraint's refusal is the row's own: still dead-lettered.
    const invalid = await pg
      .query(`INSERT INTO messages (match_id, id, sender_id, kind, flags, body) VALUES ($1, $2, $3, 9, 0, 'x')`, [conv.id, ids.nextId(), conv.lo])
      .then(() => null, (error: unknown) => error);
    expect(missingPartitionOf(invalid, () => true)).toBeNull();
    expect(classifyWriteBehindError(invalid)).toBe('rejected');
    // A partitioned table outside the registry: not a partition the maintenance would make.
    await db.admin.query(`CREATE TABLE wb_unregistered (id bigint NOT NULL) PARTITION BY RANGE (id)`);
    const unregistered = await db.admin.query(`INSERT INTO wb_unregistered (id) VALUES (1)`).then(() => null, (error: unknown) => error);
    expect(missingPartitionOf(unregistered, () => true)).toBe('wb_unregistered');
    expect(missingPartitionOf(unregistered, isPartitionParent)).toBeNull();
    expect(classifyWriteBehindError(unregistered)).toBe('rejected');
    await db.admin.query(`SELECT partition_create('messages', id_time($1::bigint))`, [id]);
    expect(await partitionExists(name)).toBe(true);
  });

  it('retries a message whose month has no partition, never dead-letters it, makes the partition (once a minute) and writes the row', async () => {
    const conv = await conversation();
    const { name, id } = await dropNextMonth();
    // Another writer asked for maintenance a moment ago: this one waits for the next minute.
    const slot = keys.writeBehindPartitionRepair('messages');
    await redis.set(slot, 'another-worker', 'PX', 60_000);
    const entry = await redis.xadd(keys.stream('msg'), '*', 'id', id, 'm', conv.id, 's', conv.lo, 'k', '1', 'r', '', 'f', '0', 'b', 'next month');
    const writer = messageWriter({ claimIdleMs: 200, claimIntervalMs: 100 });
    try {
      // Failed and pending, delivered again and again, the watermark held below it; nothing dead-lettered.
      await eventually(async () => Number((await record(keys.opsWriteBehind('msg')))['deliveries'] ?? 0) >= 3, 10_000);
      expect(await pendingCount(keys.stream('msg'), 'pg')).toBe(1);
      expect(await redis.xlen(keys.streamDead('msg'))).toBe(0);
      expect(await partitionExists(name)).toBe(false);
      const watermark = await redis.get(keys.streamWatermark('msg'));
      expect(watermark === null || BigInt(watermark) <= idFloor(streamIdMs(entry!))).toBe(true);
      expect(await redis.get(slot)).toBe('another-worker');

      // The minute is over: the next delivery has the partitions made, and the row is written.
      await redis.del(slot);
      await eventually(async () => (await db.admin.query(`SELECT 1 FROM messages WHERE match_id = $1 AND id = $2`, [conv.id, id])).rowCount === 1, 10_000);
      expect(await partitionExists(name)).toBe(true);
      expect(await redis.get(slot)).toBe('wb-repair-test');
      expect(await redis.pttl(slot)).toBeGreaterThan(0);
      await eventually(async () => (await pendingCount(keys.stream('msg'), 'pg')) === 0, 5_000);
      expect(await redis.xlen(keys.streamDead('msg'))).toBe(0);
      // With nothing pending any more, the record says so after the next claim pass.
      await eventually(async () => (await record(keys.opsWriteBehind('msg')))['deliveries'] === '0', 5_000);
    } finally {
      await writer.stop();
    }
  });

  it('makes the partition at once when no other writer asked within the minute', async () => {
    const conv = await conversation();
    const { name, id } = await dropNextMonth();
    await redis.del(keys.writeBehindPartitionRepair('messages'));
    await redis.xadd(keys.stream('msg'), '*', 'id', id, 'm', conv.id, 's', conv.lo, 'k', '1', 'r', '', 'f', '0', 'b', 'at once');
    const writer = messageWriter();
    try {
      await eventually(async () => (await db.admin.query(`SELECT 1 FROM messages WHERE match_id = $1 AND id = $2`, [conv.id, id])).rowCount === 1, 10_000);
      expect(await partitionExists(name)).toBe(true);
      expect(await pendingCount(keys.stream('msg'), 'pg')).toBe(0);
      expect(await redis.xlen(keys.streamDead('msg'))).toBe(0);
    } finally {
      await writer.stop();
    }
  });

  it('makes the past month of a row inside the retention; a row older than the retention is dead-lettered after five deliveries', async () => {
    const conv = await conversation();
    // Ids start in 2026, so the retention is shortened here to put a row past it.
    await db.admin.query(`UPDATE partitioned_tables SET retention = interval '3 months' WHERE parent = 'messages'`);
    const now = new Date();
    const pastMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 10);
    const farMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5, 10);
    const monthName = (ms: number) => `messages_p${new Date(ms).toISOString().slice(0, 7).replace('-', '')}01`;
    expect(await partitionExists(monthName(pastMs))).toBe(false);
    const past = (idFloor(pastMs) + 3n).toString();
    const far = (idFloor(farMs) + 3n).toString();
    await redis.del(keys.writeBehindPartitionRepair('messages'), keys.opsWriteBehind('msg'), keys.streamDead('msg'));
    const lines: { level: 'warn' | 'error'; message: string; data: Record<string, unknown> }[] = [];
    const log = {
      warn: (data: Record<string, unknown>, message: string) => void lines.push({ level: 'warn', message, data }),
      error: (data: Record<string, unknown>, message: string) => void lines.push({ level: 'error', message, data }),
    };
    const entries = [
      await redis.xadd(keys.stream('msg'), '*', 'id', past, 'm', conv.id, 's', conv.lo, 'k', '1', 'r', '', 'f', '0', 'b', 'from the past'),
      await redis.xadd(keys.stream('msg'), '*', 'id', far, 'm', conv.id, 's', conv.lo, 'k', '1', 'r', '', 'f', '0', 'b', 'too old'),
    ];
    const writer = messageWriter({ claimIdleMs: 200, claimIntervalMs: 100, log });
    try {
      await eventually(async () => (await db.admin.query(`SELECT 1 FROM messages WHERE match_id = $1 AND id = $2`, [conv.id, past])).rowCount === 1, 10_000);
      expect(await partitionExists(monthName(pastMs))).toBe(true);
      // The row past the retention: no partition is made for it; after five deliveries it is dead-lettered, its body left out.
      await eventually(async () => (await redis.xlen(keys.streamDead('msg'))) === 1, 15_000);
      expect(await partitionExists(monthName(farMs))).toBe(false);
      await eventually(async () => (await pendingCount(keys.stream('msg'), 'pg')) === 0, 5_000);
      const [dead] = (await redis.xrevrange(keys.streamDead('msg'), '+', '-', 'COUNT', 1)) as [string, string[]][];
      const deadFields = Object.fromEntries(dead![1].reduce<[string, string][]>((acc, v, i, all) => (i % 2 === 0 ? [...acc, [v, all[i + 1]!]] : acc), []));
      expect(deadFields).toMatchObject({ id: entries[1], reason: 'rejected' });
      expect(Number(deadFields['deliveries'])).toBeGreaterThanOrEqual(5);
      expect(JSON.stringify(deadFields)).not.toContain('too old');
      expect(deadFields['fields']).toContain(far);
      // One error line for the batch that gave it up.
      const gaveUp = lines.filter((l) => l.message.startsWith('stream entries whose rows no partition will ever take'));
      expect(gaveUp).toHaveLength(1);
      expect(gaveUp[0]).toMatchObject({ level: 'error', data: { size: 1 } });
      expect(Number(gaveUp[0]!.data['deliveries'])).toBeGreaterThanOrEqual(5);
      // Nothing is held below it any more: the watermark moves past it.
      await eventually(async () => {
        const watermark = await redis.get(keys.streamWatermark('msg'));
        return watermark !== null && BigInt(watermark) > idFloor(streamIdMs(entries[1]!));
      }, 10_000);
      expect((await db.admin.query(`SELECT 1 FROM messages WHERE match_id = $1 AND id = $2`, [conv.id, far])).rowCount).toBe(0);
    } finally {
      await writer.stop();
      await db.admin.query(`UPDATE partitioned_tables SET retention = interval '12 months' WHERE parent = 'messages'`);
      // Leave the stream and its dead letters to the other tests.
      await redis.del(keys.opsWriteBehind('msg'), keys.streamDead('msg'));
    }
  });

  it('checks only an entry delivered five times, and leaves a row a partition will take pending', async () => {
    const conv = await conversation();
    const { name, id } = await dropNextMonth();
    const slot = keys.writeBehindPartitionRepair('messages');
    await redis.set(slot, 'another-worker', 'PX', 60_000);
    const asked: number[] = [];
    const entry = await redis.xadd(keys.stream('msg'), '*', 'id', id, 'm', conv.id, 's', conv.lo, 'k', '1', 'r', '', 'f', '0', 'b', 'next month');
    const writer = messageWriter({
      claimIdleMs: 200,
      claimIntervalMs: 100,
      outside: async (entries) => {
        asked.push(entries.length);
        return outsideEntries(context, 'messages', entries, (fields) => idTime(parseMessageEntry(fields).id).getTime());
      },
    });
    try {
      // Not asked before its fifth delivery.
      await eventually(async () => Number((await record(keys.opsWriteBehind('msg')))['deliveries'] ?? 0) >= 3, 10_000);
      expect(asked).toEqual([]);
      // Then on every delivery, one entry each time; next month is inside the range: never dead-lettered.
      await eventually(async () => asked.length >= 2, 15_000);
      expect(asked.every((n) => n === 1)).toBe(true);
      expect(await pendingCount(keys.stream('msg'), 'pg')).toBe(1);
      expect(await redis.xlen(keys.streamDead('msg'))).toBe(0);
      expect(await partitionExists(name)).toBe(false);
    } finally {
      await writer.stop();
      await redis.xack(keys.stream('msg'), 'pg', entry!);
      await redis.xdel(keys.stream('msg'), entry!);
      await redis.del(slot, keys.opsWriteBehind('msg'));
      await db.admin.query(`SELECT partition_create('messages', id_time($1::bigint))`, [id]);
    }
  });

  it('retries a batch that found no partition entry by entry without repairing again, and logs it once with the count', async () => {
    const conv = await conversation();
    const { name, id } = await dropNextMonth();
    // Another writer asked for the repair a moment ago: this batch's own ask is refused, and nothing repairs.
    const slot = keys.writeBehindPartitionRepair('messages');
    await redis.set(slot, 'another-worker', 'PX', 60_000);
    let slotAsks = 0;
    const counting = new Proxy(redis, {
      get(target, prop) {
        if (prop === 'set') {
          return (...args: unknown[]) => {
            if (args[0] === slot) slotAsks += 1;
            return (target.set as (...a: unknown[]) => unknown).apply(target, args);
          };
        }
        const value = Reflect.get(target, prop, target) as unknown;
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
    const lines: { level: 'warn' | 'error'; message: string; data: Record<string, unknown> }[] = [];
    const log = {
      warn: (data: Record<string, unknown>, message: string) => void lines.push({ level: 'warn', message, data }),
      error: (data: Record<string, unknown>, message: string) => void lines.push({ level: 'error', message, data }),
    };
    const waiting = [id, (BigInt(id) + 1n).toString(), (BigInt(id) + 2n).toString()];
    const now = ids.nextId();
    const added: string[] = [];
    for (const row of [...waiting, now]) {
      added.push((await redis.xadd(keys.stream('msg'), '*', 'id', row, 'm', conv.id, 's', conv.lo, 'k', '1', 'r', '', 'f', '0', 'b', 'split'))!);
    }
    const writer = messageWriter({ log }, { ...context, redis: counting });
    try {
      // The row of this month is written on its own; the three of the missing month wait.
      await eventually(async () => (await db.admin.query(`SELECT 1 FROM messages WHERE match_id = $1 AND id = $2`, [conv.id, now])).rowCount === 1, 10_000);
      await eventually(async () => lines.some((l) => l.message.startsWith('stream entries wait')), 5_000);
      expect(await pendingCount(keys.stream('msg'), 'pg')).toBe(3);
      expect(await partitionExists(name)).toBe(false);
      // One ask for the repair (the batch's), none for each entry.
      expect(slotAsks).toBe(1);
      // One line for the batch, with the count; none per entry, and no "retrying it entry by entry".
      const waitLines = lines.filter((l) => l.message.startsWith('stream entries wait'));
      expect(waitLines).toHaveLength(1);
      expect(waitLines[0]).toMatchObject({ level: 'error', data: { size: 4, waiting: 3, source: 'new' } });
      expect(lines.filter((l) => l.message === 'stream entry failed' || l.message.startsWith('stream batch failed'))).toEqual([]);
      expect(await redis.xlen(keys.streamDead('msg'))).toBe(0);
    } finally {
      await writer.stop();
      const left = added.slice(0, 3);
      await redis.xack(keys.stream('msg'), 'pg', ...left);
      await redis.xdel(keys.stream('msg'), ...left);
      await redis.del(slot, keys.opsWriteBehind('msg'));
    }
  });

  it('records the last flush and a fresh batch’s shortfall per day, dropping days older than a week', async () => {
    const conv = await conversation();
    const key = keys.opsWriteBehind('msg');
    await redis.del(key);
    await redis.hset(key, 'shortfall:20200101', '4');
    // The same message already written (an id collision): the fresh batch inserts one row fewer than it carries.
    const taken = ids.nextId();
    await db.admin.query(`INSERT INTO messages (match_id, id, sender_id, kind, flags, body) VALUES ($1, $2, $3, 1, 0, 'first')`, [conv.id, taken, conv.lo]);
    const before = Date.now();
    await redis.xadd(keys.stream('msg'), '*', 'id', taken, 'm', conv.id, 's', conv.hi, 'k', '1', 'r', '', 'f', '0', 'b', 'second');
    await redis.xadd(keys.stream('msg'), '*', 'id', ids.nextId(), 'm', conv.id, 's', conv.hi, 'k', '1', 'r', '', 'f', '0', 'b', 'third');
    const writer = messageWriter();
    try {
      await eventually(async () => (await record(key))[`shortfall:${utcDay(Date.now())}`] === '1', 10_000);
      const fields = await record(key);
      expect(Number(fields['flushedAt'])).toBeGreaterThanOrEqual(before);
      expect(fields['shortfall:20200101']).toBeUndefined();
      // Counts and times only.
      expect(Object.keys(fields).every((f) => f === 'flushedAt' || f === 'deliveries' || /^shortfall:\d{8}$/.test(f))).toBe(true);
    } finally {
      await writer.stop();
    }
  });

  it('counts no shortfall when a like batch’s insert succeeded and a later step threw: its entries re-run on their own', async () => {
    const stream = `${prefix}wb:like-split`;
    const recordKey = `${prefix}ops:wb:test-like-split`;
    const [a, b, c] = [ids.nextId(), ids.nextId(), ids.nextId()];
    const likeIds = [ids.nextId(), ids.nextId()];
    // The mutual-like look-up after the insert fails once: the batch is retried entry by entry.
    let thrown = 0;
    const failingOnce = new Proxy(pg, {
      get(target, prop) {
        if (prop === 'query') {
          return async (config: { text: string; values?: unknown[] }) => {
            if (thrown === 0 && typeof config === 'object' && config.text.includes('AS p(a, t, id)')) {
              thrown += 1;
              throw new Error('look-up failed');
            }
            return (target.query as (q: unknown) => Promise<unknown>)(config);
          };
        }
        const value = Reflect.get(target, prop, target) as unknown;
        return typeof value === 'function' ? (value as (...x: unknown[]) => unknown).bind(target) : value;
      },
    });
    const handlerLines: { msg: string }[] = [];
    const handlerLog = pino({ level: 'warn' }, { write: (line: string) => void handlerLines.push(JSON.parse(line) as { msg: string }) });
    const lines: { level: 'warn' | 'error'; message: string }[] = [];
    const log = {
      warn: (_data: Record<string, unknown>, message: string) => void lines.push({ level: 'warn', message }),
      error: (_data: Record<string, unknown>, message: string) => void lines.push({ level: 'error', message }),
    };
    await redis.xgroup('CREATE', stream, 'pg', '0', 'MKSTREAM');
    await redis.xadd(stream, '*', 'id', likeIds[0]!, 't', b, 'a', a, 'k', '1', 'ik', '0', 'ir', '', 'c', '', 'x', '1', 'w', '0');
    await redis.xadd(stream, '*', 'id', likeIds[1]!, 't', c, 'a', a, 'k', '1', 'ik', '0', 'ir', '', 'c', '', 'x', '0', 'w', '0');
    const writer = startBatchConsumer({
      redis: connection(),
      stream,
      group: 'pg',
      consumer: 'wb-repair-test',
      handler: likeBatchHandler({ ...context, log: handlerLog, services: { ...context.services, pg: failingOnce } }),
      blockMs: 100,
      lingerMs: 0,
      recordKey,
      classify: classifyWriteBehindError,
      probe: () => probeDatabase(context),
      maxDeliveries: 0,
      redactFields: ['c'],
      log,
    });
    try {
      await eventually(async () => (await pendingCount(stream, 'pg')) === 0 && (await record(recordKey))['flushedAt'] !== undefined, 10_000);
      expect(thrown).toBe(1);
      expect(lines.filter((l) => l.message.startsWith('stream batch failed'))).toHaveLength(1);
      const { rows } = await db.admin.query<{ id: string }>(`SELECT id::text AS id FROM likes WHERE actor_id = $1 ORDER BY id`, [a]);
      expect(rows.map((r) => r.id)).toEqual(likeIds);
      // The re-runs found their rows written by the batch's own insert: no shortfall counted, none logged.
      expect(Object.keys(await record(recordKey)).filter((f) => f.startsWith('shortfall:'))).toEqual([]);
      expect(handlerLines.filter((l) => l.msg.startsWith('like batch inserted fewer rows'))).toEqual([]);
    } finally {
      await writer.stop();
      await redis.del(stream, recordKey);
    }
  });

  it('records the highest delivery count still pending, in batch and entry mode, back to 0 once written', async () => {
    for (const mode of ['batch', 'entry'] as const) {
      const stream = `${prefix}wbtest:${mode}`;
      const recordKey = `${prefix}ops:wb:test-${mode}`;
      let failing = true;
      const fail = () => {
        if (failing) throw new Error('not yet');
      };
      const common = {
        redis: connection(),
        stream,
        group: 'g',
        consumer: `rec-${mode}`,
        blockMs: 100,
        claimIdleMs: 100,
        claimIntervalMs: 100,
        maxDeliveries: 0,
        recordKey,
      };
      const consumer: BatchConsumer | StreamConsumer =
        mode === 'batch'
          ? startBatchConsumer({ ...common, lingerMs: 0, handler: async () => fail() })
          : startStreamConsumer({ ...common, startId: '0', handler: async () => fail() });
      try {
        await redis.xadd(stream, '*', 'v', '1');
        await eventually(async () => Number((await record(recordKey))['deliveries'] ?? 0) >= 3, 10_000);
        expect((await record(recordKey))['flushedAt']).toBeUndefined();
        failing = false;
        await eventually(async () => (await record(recordKey))['deliveries'] === '0', 10_000);
        expect(Number((await record(recordKey))['flushedAt'])).toBeGreaterThan(0);
      } finally {
        await consumer.stop();
      }
    }
  });

  it('is kept by every write-behind consumer under ops:wb:<stream>', () => {
    const config = loadConfig({ ...env, REDIS_URL: TEST_REDIS_URL ?? '', REDIS_KEY_PREFIX: prefix });
    expect(defaultConsumers(config).map((c) => [c.stream, c.recordKey])).toEqual([
      [keys.stream('like'), keys.opsWriteBehind('like')],
      [keys.stream('msg'), keys.opsWriteBehind('msg')],
      [keys.stream('match'), keys.opsWriteBehind('match')],
    ]);
  });
});
