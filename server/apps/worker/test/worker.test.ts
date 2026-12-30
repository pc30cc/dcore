import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Redis } from 'ioredis';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { queuePrefix, queueRetention, type QueueName } from '@app/shared/server';
import { Queue } from 'bullmq';
import { defaultQueues, heartbeatKey, loadConfig, publishToStream, startWorker, systemQueue, type QueueDefinition } from '../src/index.js';
import { TEST_REDIS_URL, baseEnv, connect, eventually, hasRedis } from './support.js';

describe('config', () => {
  it('derives the queue prefix and a worker id', () => {
    const config = loadConfig({ ...baseEnv(), REDIS_URL: 'redis://localhost:6379', REDIS_KEY_PREFIX: 'stage:' });
    expect(config.queuePrefix).toBe('stage:bull');
    expect(config.workerId).toMatch(/^[A-Za-z0-9._-]+-\d+$/);
    expect(loadConfig({ ...baseEnv(), REDIS_URL: 'redis://localhost:6379', WORKER_ID: 'w-1' }).workerId).toBe('w-1');
  });

  it('reads the alert channels (none: no channel, Persian texts)', () => {
    expect(loadConfig({ ...baseEnv(), REDIS_URL: 'redis://localhost:6379' }).alerts).toEqual({ telegram: null, webhookUrl: null, locale: 'fa' });
    expect(loadConfig({ ...baseEnv(), REDIS_URL: 'redis://localhost:6379', ALERT_WEBHOOK_URL: 'https://hooks.example.test/w', ALERT_LOCALE: 'tr' }).alerts).toEqual({
      telegram: null,
      webhookUrl: 'https://hooks.example.test/w',
      locale: 'tr',
    });
    expect(() => loadConfig({ ...baseEnv(), REDIS_URL: 'redis://localhost:6379', ALERT_TELEGRAM_CHAT_ID: '12345' })).toThrow(/ALERT_TELEGRAM_CHAT_ID/);
  });
});

describe.skipIf(!hasRedis)('worker runtime (redis-server)', () => {
  let admin: Redis;
  const prefix = `t${randomBytes(4).toString('hex')}:`;

  beforeAll(() => {
    admin = connect();
  });
  afterAll(async () => {
    const keys = await admin.keys(`${prefix}*`);
    if (keys.length > 0) await admin.del(...keys);
    await admin.quit();
  });

  it('runs scheduled jobs and stream consumers, then stops cleanly', async () => {
    const config = loadConfig({ ...baseEnv(), REDIS_URL: TEST_REDIS_URL ?? '', REDIS_KEY_PREFIX: prefix, WORKER_ID: 'test-worker' });
    const ticks: string[] = [];
    const probe: QueueDefinition = {
      name: 'probe',
      schedules: [{ id: 'tick', name: 'tick', repeat: { every: 150 } }],
      async process(job) {
        ticks.push(job.name);
        return null;
      },
    };
    const received: string[] = [];
    const stream = `${prefix}events`;
    const runtime = await startWorker(config, {
      logger: pino({ level: 'silent' }),
      queues: [probe, systemQueue],
      consumers: [
        {
          stream,
          group: 'workers',
          blockMs: 100,
          handler: async (entry) => {
            received.push(entry.fields['kind'] ?? '');
          },
        },
      ],
    });
    try {
      await eventually(() => ticks.length >= 2);
      await eventually(async () => (await admin.exists(stream)) === 1);
      await publishToStream(admin, stream, { kind: 'hello' });
      await eventually(() => received.includes('hello'));
      await eventually(async () => (await admin.get(heartbeatKey(prefix))) !== null, 10_000);
      const beat = JSON.parse((await admin.get(heartbeatKey(prefix))) ?? '{}') as { workerId?: string };
      expect(beat.workerId).toBe('test-worker');
    } finally {
      await runtime.stop();
    }
  });
});

describe.skipIf(!hasRedis)('a clip on the disk of a worker that was killed (redis-server)', () => {
  /** Another process in the middle of a clip: it holds the file in its temporary directory until it is killed. */
  async function working(): Promise<ReturnType<typeof spawn>> {
    const tools = new URL('../src/video/tools.ts', import.meta.url).href;
    const child = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { writeFile } from 'node:fs/promises';
         const { withTempDir } = await import(${JSON.stringify(tools)});
         setInterval(() => {}, 1_000);
         await withTempDir(async (dir) => { await writeFile(dir + '/in', 'a face'); console.log('ready'); await new Promise(() => {}); });`,
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    await once(child.stdout, 'data');
    return child;
  }

  it('goes when a worker starts, and what another one works on stays', async () => {
    const before = process.env['TMPDIR'];
    const root = await mkdtemp(join(tmpdir(), 'left-test-'));
    process.env['TMPDIR'] = root;
    const prefix = `t${randomBytes(4).toString('hex')}:`;
    const children: ReturnType<typeof spawn>[] = [];
    try {
      const killed = await working();
      children.push(killed);
      killed.kill('SIGKILL');
      await once(killed, 'exit');
      const [left] = await readdir(root);
      expect(await readdir(join(root, left!))).toEqual(['in']);
      children.push(await working());
      const busy = (await readdir(root)).find((name) => name !== left);

      const config = loadConfig({ ...baseEnv(), REDIS_URL: TEST_REDIS_URL ?? '', REDIS_KEY_PREFIX: prefix, WORKER_ID: 'left-test' });
      const runtime = await startWorker(config, { logger: pino({ level: 'silent' }), queues: [], consumers: [] });
      await runtime.stop();
      expect(await readdir(root)).toEqual([busy]);
    } finally {
      for (const child of children) child.kill('SIGKILL');
      if (before === undefined) delete process.env['TMPDIR'];
      else process.env['TMPDIR'] = before;
      await rm(root, { recursive: true, force: true });
      const admin = connect();
      const keys = await admin.keys(`${prefix}*`);
      if (keys.length > 0) await admin.del(...keys);
      await admin.quit();
    }
  });
});

describe.skipIf(!hasRedis)('alerts in the worker (redis-server)', () => {
  it('checks under the lease with a channel set up (a database it cannot reach leaves its kinds as they were), and hands the lease back', async () => {
    const prefix = `t${randomBytes(4).toString('hex')}:`;
    const admin = connect();
    const config = loadConfig({ ...baseEnv(), REDIS_URL: TEST_REDIS_URL ?? '', REDIS_KEY_PREFIX: prefix, WORKER_ID: 'alerts-test', ALERT_WEBHOOK_URL: 'https://hooks.example.test/w' });
    const posted: unknown[] = [];
    const runtime = await startWorker(config, {
      logger: pino({ level: 'silent' }),
      queues: [],
      alerts: {
        everyMs: 0,
        fetch: (_input, init) => {
          posted.push(JSON.parse(typeof init?.body === 'string' ? init.body : '{}'));
          return Promise.resolve(new Response('{}', { status: 200 }));
        },
      },
    });
    let stopped = false;
    try {
      expect(runtime.alerts.enabled).toBe(true);
      const tick = await runtime.alerts.tick();
      expect(tick).toEqual({ checked: true, kvDown: false, sent: [] });
      expect(await admin.get(`${prefix}alert:lease`)).not.toBeNull();
      expect(await admin.hexists(`${prefix}alert:state`, 'beat')).toBe(1);
      expect(await admin.hexists(`${prefix}alert:state`, 'backup')).toBe(0);
      expect(posted).toEqual([]);
      await runtime.stop();
      stopped = true;
      expect(await admin.exists(`${prefix}alert:lease`)).toBe(0);
    } finally {
      if (!stopped) await runtime.stop();
      const keys = await admin.keys(`${prefix}*`);
      if (keys.length > 0) await admin.del(...keys);
      await admin.quit();
    }
  });
});

describe.skipIf(!hasRedis)('queue retention (redis-server)', () => {
  it('sets the retention of the shared table on every queue and on every schedule', async () => {
    const prefix = `t${randomBytes(4).toString('hex')}:`;
    const admin = connect();
    const config = loadConfig({ ...baseEnv(), REDIS_URL: TEST_REDIS_URL ?? '', REDIS_KEY_PREFIX: prefix, WORKER_ID: 'retention-test' });
    const definitions = defaultQueues(config);
    expect(definitions.map((d) => d.name)).toEqual(expect.arrayContaining(['system', 'photo', 'maint']));
    const runtime = await startWorker(config, { logger: pino({ level: 'silent' }), queues: definitions });
    let stopped = false;
    try {
      // The process holds an id lease while it runs and frees it when it stops.
      await eventually(async () => (await admin.keys(`${prefix}idgen:*`)).length === 1);
      for (const worker of runtime.workers) {
        const expected = queueRetention(worker.name as QueueName);
        expect(worker.opts.removeOnComplete, worker.name).toEqual(expected.removeOnComplete);
        expect(worker.opts.removeOnFail, worker.name).toEqual(expected.removeOnFail);
        // Nothing is kept forever: a bound on age (and on count except push).
        expect(expected.removeOnComplete.age).toBeLessThanOrEqual(3_600);
        expect(expected.removeOnFail.count).toBeLessThanOrEqual(50_000);
      }
      expect(queueRetention('push').removeOnComplete).toEqual({ age: 600 });
      for (const definition of definitions) {
        if (!definition.schedules) continue;
        const queue = new Queue(definition.name, { connection: admin, prefix: queuePrefix(prefix) });
        try {
          for (const schedule of definition.schedules) {
            const stored = await queue.getJobScheduler(schedule.id);
            const retention = queueRetention(definition.name as QueueName);
            expect(stored?.template?.opts?.removeOnComplete, schedule.id).toEqual(retention.removeOnComplete);
            expect(stored?.template?.opts?.removeOnFail, schedule.id).toEqual(retention.removeOnFail);
            if (schedule.opts?.attempts) expect(stored?.template?.opts?.attempts).toBe(schedule.opts.attempts);
          }
        } finally {
          await queue.close();
        }
      }
      await runtime.stop();
      stopped = true;
      expect(await admin.keys(`${prefix}idgen:*`)).toEqual([]);
    } finally {
      if (!stopped) await runtime.stop();
      const keys = await admin.keys(`${prefix}*`);
      if (keys.length > 0) await admin.del(...keys);
      await admin.quit();
    }
  });
});
