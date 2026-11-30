import { randomBytes } from 'node:crypto';
import { contentFieldImpact, createPool, instrumentPool, statementCounter, type Pool } from '@app/db';
import {
  CATALOGUE_BUMP_GAP_MS,
  FakeRealtimePublisher,
  FIELDS_RESYNC_DELAY_MS,
  FIELDS_RESYNC_JOB_ID,
  IdGenerator,
  createKeys,
  createPublicIds,
  markFieldsDirty,
  requestCatalogueBump,
} from '@app/shared/server';
import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fieldsResyncJob } from '../src/content/fieldsResync.js';
import { loadConfig, type JobContext } from '../src/index.js';
import { FakePhotoModerator } from '../src/photos/moderation.js';
import type { WorkerServices } from '../src/services.js';
import { ensureGroupRoles, hasDatabase, loginRole, migratedDatabase, type TestDatabase } from './db.js';
import { generateDataset } from './deckData.js';
import { TEST_REDIS_URL, baseEnv, connect, hasRedis } from './support.js';

/**
 * `maint/fields-resync` over a 50,000-person discovery table: the walk in
 * chunks that writes no row when nothing changed, a filter place turned off
 * and on again, the marker kept for a retry and moved by a save during the
 * walk, the coalesced card version bump, the deletion of sensitive answers
 * given without the consent, and the lease.
 */

const PEOPLE = Number(process.env['FIELDS_TEST_PEOPLE'] ?? 50_000);

/** The pool, with `hook` run before each query (a rejection fails that query). */
function hooked(target: Pool, hook: (text: string) => Promise<void>): Pool {
  const query = target.query.bind(target) as (...args: unknown[]) => Promise<unknown>;
  return new Proxy(target, {
    get(object, property, receiver): unknown {
      if (property !== 'query') return Reflect.get(object, property, receiver) as unknown;
      return async (statement: unknown, ...rest: unknown[]) => {
        await hook(typeof statement === 'string' ? statement : String((statement as { text?: string }).text ?? ''));
        return query(statement, ...rest);
      };
    },
  });
}
const CHOICE_SLOT = 5;
const SENSITIVE_CONSENT = 4;

describe.skipIf(!hasDatabase || !hasRedis)('maint/fields-resync (PostgreSQL, Valkey)', () => {
  let db: TestDatabase;
  let worker: Awaited<ReturnType<typeof loginRole>>;
  let pool: Pool;
  let redis: Redis;
  let ids: IdGenerator;
  let base: Omit<JobContext, 'services'>;
  let services: WorkerServices;
  let choiceField: number;
  let heightField: number;
  const prefix = `t${randomBytes(4).toString('hex')}:`;
  const keys = createKeys(prefix);

  /** A context whose settings are read afresh (each services object has its own settings source). */
  const fresh = (overrides: Partial<WorkerServices> = {}): JobContext => ({ ...base, services: { ...services, ...overrides } });
  const sql = async <T>(text: string, values: unknown[] = []) => (await db.admin.query(text, values)).rows as T[];
  const discoveryStamp = async () =>
    (await sql<{ n: string; stamp: string }>(`SELECT count(*)::text AS n, md5(string_agg(xmin::text, ',' ORDER BY user_id)) AS stamp FROM discovery`))[0]!;
  const slotRows = async () =>
    Number((await sql<{ n: string }>(`SELECT count(*)::text AS n FROM discovery WHERE EXISTS (SELECT 1 FROM unnest(attrs) a WHERE a / 256 = $1)`, [CHOICE_SLOT]))[0]!.n);
  const heightRows = async () => Number((await sql<{ n: string }>(`SELECT count(*)::text AS n FROM discovery WHERE height_cm IS NOT NULL`))[0]!.n);

  beforeAll(async () => {
    await ensureGroupRoles();
    worker = await loginRole(['app_rw', 'app_maint']);
    db = await migratedDatabase();
    const [choice] = await sql<{ id: number }>(
      `INSERT INTO profile_field_defs (type, key, filter_slot, is_filterable, options)
       VALUES (1, 'pets', ${CHOICE_SLOT}, true, '[{"id": 1}, {"id": 2}, {"id": 3}]') RETURNING id`,
    );
    const [height] = await sql<{ id: number }>(
      `INSERT INTO profile_field_defs (type, key, discovery_column, is_filterable, num_min, num_max) VALUES (4, 'height', 'height_cm', true, 120, 230) RETURNING id`,
    );
    choiceField = choice!.id;
    heightField = height!.id;
    await generateDataset(db.admin, { count: PEOPLE, fields: { choiceFieldId: choiceField, heightFieldId: heightField } });
    pool = instrumentPool(createPool({ connectionString: db.urlFor(worker.name, worker.password), applicationName: 'fields-test', max: 3 }), statementCounter);
    redis = connect();
    ids = new IdGenerator({ redis, keyPrefix: prefix });
    await ids.start();
    const env = baseEnv();
    services = {
      pg: pool,
      cache: redis,
      ids,
      keys,
      publicIds: createPublicIds(env['ID_PUBLIC_KEY']!, env['ID_BILLING_KEY']!),
      realtime: new FakeRealtimePublisher(),
      media: null,
      photoModerator: new FakePhotoModerator({ autoApprove: false }),
    };
    const config = loadConfig({ ...env, DATABASE_URL: db.url, REDIS_URL: TEST_REDIS_URL ?? '', REDIS_KEY_PREFIX: prefix, WORKER_ID: 'fields-test' });
    base = { config, redis, log: pino({ level: 'silent' }) };
  }, 600_000);

  afterAll(async () => {
    await ids?.stop();
    await pool?.end();
    const left = await redis.keys(`${prefix}*`);
    if (left.length > 0) await redis.del(...left);
    await redis?.quit();
    await db?.drop();
    await worker?.drop();
  });

  it('costs a few reads when nothing is due, and none once the settings are loaded', async () => {
    const context = fresh();
    expect(await fieldsResyncJob(context)).toEqual({ leased: true, chunks: 0, purgedFields: 0, purgedUsers: 0, bumped: false, again: null });
    const { tally } = await statementCounter.measure(() => fieldsResyncJob(context));
    expect(tally.statements).toBe(0);
  });

  it(`walks ${PEOPLE.toLocaleString('en')} people in chunks of 1,000 when marked, writing no row that would not change`, async () => {
    const before = await discoveryStamp();
    expect(Number(before.n)).toBeGreaterThan(PEOPLE * 0.8);
    const filled = await slotRows();
    expect(filled).toBeGreaterThan(0);
    await markFieldsDirty(redis, keys);
    const started = performance.now();
    const { result, tally } = await statementCounter.measure(() => fieldsResyncJob(fresh(), undefined, { pauseMs: 0 }));
    const ms = performance.now() - started;
    expect(result.chunks).toBe(Math.floor(Number(before.n) / 1000) + 1);
    // The settings snapshot, then one statement per chunk.
    expect(tally.statements).toBe(result.chunks + 1);
    expect(await discoveryStamp()).toEqual(before);
    expect(await redis.exists(keys.catalogueDirty())).toBe(0);
    expect(result.again).toBeNull();
    // A measured bound, far above what the walk takes here.
    expect(ms).toBeLessThan(120_000);
    console.info(`fields-resync: ${before.n} discovery rows in ${result.chunks} chunks, ${Math.round(ms)} ms`);
  }, 300_000);

  it('counts the answers of a field everyone answered exactly, from its index, within an admin read', async () => {
    const started = performance.now();
    const impact = await contentFieldImpact(pool, choiceField, SENSITIVE_CONSENT, 0);
    const ms = performance.now() - started;
    const [answered] = await sql<{ n: string }>(`SELECT count(*)::text AS n FROM profile_field_values WHERE field_id = $1`, [choiceField]);
    expect(impact.answers).toEqual({ count: Number(answered!.n), estimate: false, capped: false });
    expect(impact.withoutConsent.count).toBeGreaterThan(0);
    expect(ms).toBeLessThan(5_000);
    console.info(`fields impact: ${answered!.n} answers counted in ${Math.round(ms)} ms`);
  });

  it('keeps a field made private, or no longer a filter, out of the deck\'s columns although it keeps its place', async () => {
    const filled = await slotRows();
    const tall = await heightRows();
    expect(filled).toBeGreaterThan(0);
    // The choice field stops being a filter; the height field is made private (which takes its filter too).
    await sql(`UPDATE profile_field_defs SET is_filterable = false, is_premium_filter = false WHERE id = $1`, [choiceField]);
    await sql(`UPDATE profile_field_defs SET is_public = false, is_filterable = false, is_premium_filter = false WHERE id = $1`, [heightField]);
    expect((await sql<{ filter_slot: number }>(`SELECT filter_slot FROM profile_field_defs WHERE id = $1`, [choiceField]))[0]!.filter_slot).toBe(CHOICE_SLOT);
    await markFieldsDirty(redis, keys);
    await fieldsResyncJob(fresh(), undefined, { pauseMs: 0, chunk: 5_000 });
    expect(await slotRows()).toBe(0);
    expect(await heightRows()).toBe(0);
    // A filter again (the height field cannot be public again; its column is taken back by making it a filter in place).
    await sql(`UPDATE profile_field_defs SET is_filterable = true WHERE id = $1`, [choiceField]);
    await sql(`ALTER TABLE profile_field_defs DISABLE TRIGGER profile_field_defs_rules`);
    await sql(`UPDATE profile_field_defs SET is_public = true, is_filterable = true WHERE id = $1`, [heightField]);
    await sql(`ALTER TABLE profile_field_defs ENABLE TRIGGER profile_field_defs_rules`);
    await markFieldsDirty(redis, keys);
    await fieldsResyncJob(fresh(), undefined, { pauseMs: 0, chunk: 5_000 });
    expect(await slotRows()).toBe(filled);
    expect(await heightRows()).toBe(tall);
  }, 300_000);

  it('takes a filter place off the deck when the field is turned off, and back when it is on again', async () => {
    const filled = await slotRows();
    const tall = await heightRows();
    expect(tall).toBeGreaterThan(0);
    await sql(`UPDATE profile_field_defs SET is_active = false WHERE id = ANY($1::smallint[])`, [[choiceField, heightField]]);
    await markFieldsDirty(redis, keys);
    await fieldsResyncJob(fresh(), undefined, { pauseMs: 0, chunk: 5_000 });
    expect(await slotRows()).toBe(0);
    expect(await heightRows()).toBe(0);
    await sql(`UPDATE profile_field_defs SET is_active = true WHERE id = ANY($1::smallint[])`, [[choiceField, heightField]]);
    await markFieldsDirty(redis, keys);
    await fieldsResyncJob(fresh(), undefined, { pauseMs: 0, chunk: 5_000 });
    expect(await slotRows()).toBe(filled);
    expect(await heightRows()).toBe(tall);
  }, 300_000);

  it('keeps the marker when the walk fails, and arms itself again when a save came in during the walk', async () => {
    const failing = hooked(pool, (text) => (text.includes('discovery_resync') ? Promise.reject(new Error('connection lost')) : Promise.resolve()));
    await markFieldsDirty(redis, keys, 1_234);
    await expect(fieldsResyncJob(fresh({ pg: failing }), undefined, { pauseMs: 0 })).rejects.toThrow(/connection lost/);
    expect(await redis.get(keys.catalogueDirty())).toBe('1234');
    // The lease was given back: the retry runs.
    expect(await redis.exists(keys.jobLease('fields-resync'))).toBe(0);

    // A save while the walk runs (here, on its first chunk) leaves the marker set: the job is armed for the quiet time after it.
    let saved = false;
    const saving = hooked(pool, async (text) => {
      if (text.includes('discovery_resync') && !saved) {
        saved = true;
        await markFieldsDirty(redis, keys);
      }
    });
    const queue = new Queue('maint', { connection: redis, prefix: base.config.queuePrefix });
    try {
      const result = await fieldsResyncJob(fresh({ pg: saving }), undefined, { pauseMs: 0, chunk: 10_000 });
      expect(result.again).toBe(FIELDS_RESYNC_DELAY_MS);
      const armed = await queue.getJob(FIELDS_RESYNC_JOB_ID);
      expect(armed?.name).toBe('fields-resync');
      expect(armed?.opts.delay).toBe(FIELDS_RESYNC_DELAY_MS);
      expect(await armed?.isDelayed()).toBe(true);
      await armed?.remove();
    } finally {
      await queue.close();
    }
    expect(await redis.exists(keys.catalogueDirty())).toBe(1);
    await redis.del(keys.catalogueDirty());
  }, 300_000);

  it('survives a run killed mid-walk: the marker stays, the lease runs out, and the next run walks on from where it stopped', async () => {
    await markFieldsDirty(redis, keys, 5_678);
    const chunk = 5_000;
    let calls = 0;
    let hang: ((error: Error) => void) | null = null;
    // The third chunk never answers: the process "dies" there (nothing renews its lease or deletes the marker).
    const dying = hooked(pool, (text) => {
      if (!text.includes('discovery_resync')) return Promise.resolve();
      calls += 1;
      return calls === 3 ? new Promise<void>((_resolve, reject) => (hang = reject)) : Promise.resolve();
    });
    const abandoned = fieldsResyncJob(fresh({ pg: dying }), undefined, { pauseMs: 0, chunk, leaseMs: 8_000 });
    try {
      await expect.poll(() => calls, { timeout: 60_000 }).toBe(3);
      expect(await redis.get(keys.catalogueDirty())).toBe('5678');
      expect(await redis.get(keys.catalogueWalkCursor())).toMatch(/^5678\|\d+$/);
      // Nothing renews the dead run's lease: it runs out, and the next run takes it.
      await expect.poll(async () => redis.exists(keys.jobLease('fields-resync')), { timeout: 20_000, interval: 250 }).toBe(0);
      const total = Math.floor(Number((await discoveryStamp()).n) / chunk) + 1;
      const next = await fieldsResyncJob(fresh(), undefined, { pauseMs: 0, chunk });
      expect(next.leased).toBe(true);
      // It carried on after the two chunks the dead run finished.
      expect(next.chunks).toBe(total - 2);
      expect(await redis.exists(keys.catalogueDirty())).toBe(0);
      expect(await redis.exists(keys.catalogueWalkCursor())).toBe(0);
    } finally {
      // The dead run wakes up: it fails, and leaves the new state and the lease alone.
      (hang as ((error: Error) => void) | null)?.(new Error('connection lost'));
      await expect(abandoned).rejects.toThrow(/connection lost/);
    }
    expect(await redis.exists(keys.catalogueDirty())).toBe(0);
    expect(await redis.exists(keys.jobLease('fields-resync'))).toBe(0);
  }, 300_000);

  it('renews its lease after every chunk, so a long walk is never taken over', async () => {
    await markFieldsDirty(redis, keys);
    const slow = hooked(pool, (text) => (text.includes('discovery_resync') ? new Promise((resolve) => setTimeout(resolve, 100)) : Promise.resolve()));
    const run = fieldsResyncJob(fresh({ pg: slow }), undefined, { pauseMs: 0, chunk: 1_000, leaseMs: 2_000 });
    try {
      // Twice the lease's own life later, another run still finds it held.
      await new Promise((resolve) => setTimeout(resolve, 4_500));
      expect(await redis.set(keys.jobLease('fields-resync'), 'contender', 'PX', 60_000, 'NX')).toBeNull();
    } finally {
      const done = await run;
      expect(done.leased).toBe(true);
      expect(done.chunks).toBeGreaterThan(10);
    }
    expect(await redis.exists(keys.jobLease('fields-resync'))).toBe(0);
  }, 300_000);

  it('applies a card version bump the gate held back once the gate opens, armed for then', async () => {
    const t0 = Date.now();
    const first = await requestCatalogueBump(redis, keys, t0);
    expect(first.bumped).toBe(true);
    const version = Number(await redis.get(keys.catalogueVersion()));
    const held = await requestCatalogueBump(redis, keys, t0 + 1_000);
    expect(held).toMatchObject({ bumped: false, pending: true });
    const queue = new Queue('maint', { connection: redis, prefix: base.config.queuePrefix });
    try {
      const early = await fieldsResyncJob(fresh());
      expect(early.bumped).toBe(false);
      expect(early.again).toBeGreaterThan(CATALOGUE_BUMP_GAP_MS - 60_000);
      expect(early.again).toBeLessThanOrEqual(CATALOGUE_BUMP_GAP_MS);
      expect(Number(await redis.get(keys.catalogueVersion()))).toBe(version);
      const armed = await queue.getJob(FIELDS_RESYNC_JOB_ID);
      expect(await armed?.isDelayed()).toBe(true);
      await armed?.remove();
      // The gate's ten minutes pass.
      await redis.del(keys.catalogueBumpGate());
      const due = await fieldsResyncJob(fresh(), undefined, { now: () => t0 + CATALOGUE_BUMP_GAP_MS + 1_000 });
      expect(due).toMatchObject({ bumped: true, again: null });
      expect(Number(await redis.get(keys.catalogueVersion()))).toBeGreaterThan(version);
      expect(await redis.exists(keys.catalogueBumpPending())).toBe(0);
      expect(await queue.getJob(FIELDS_RESYNC_JOB_ID)).toBeUndefined();
    } finally {
      await queue.close();
    }
  });

  it('deletes the answers of a field made sensitive from people without the consent, once', async () => {
    const people = await sql<{ id: string }>(`SELECT id::text FROM users ORDER BY id LIMIT 3`);
    const [consenting, plain, other] = people.map((p) => p.id) as [string, string, string];
    const [field] = await sql<{ id: number }>(
      `INSERT INTO profile_field_defs (type, key, is_sensitive, options) VALUES (1, 'faith', true, '[{"id": 1}, {"id": 2}]') RETURNING id`,
    );
    const faith = field!.id;
    await sql(`INSERT INTO profile_field_values (user_id, field_id, opt) SELECT unnest($1::bigint[]), $2, 1`, [[consenting, plain, other], faith]);
    await sql(`INSERT INTO user_consents (user_id, kind, version) VALUES ($1, $2, 1)`, [consenting, SENSITIVE_CONSENT]);
    await sql(`INSERT INTO user_consents (user_id, kind, version, accepted_at, withdrawn_at) VALUES ($1, $2, 1, now() - interval '1 day', now())`, [other, SENSITIVE_CONSENT]);
    await sql(`UPDATE profile_field_defs SET purge_unconsented = true WHERE id = $1`, [faith]);
    const configVersion = Number((await redis.incr(keys.configVersion())));
    const meBefore = await redis.get(keys.meVersion(plain));
    await redis.del(keys.profilesChanged());

    const result = await fieldsResyncJob(fresh(), undefined, { pauseMs: 0, chunk: 10_000 });
    expect(result).toMatchObject({ purgedFields: 1, purgedUsers: 2, chunks: 0 });
    const left = await sql<{ user_id: string }>(`SELECT user_id::text FROM profile_field_values WHERE field_id = $1`, [faith]);
    expect(left.map((r) => r.user_id)).toEqual([consenting]);
    expect((await sql<{ purge_unconsented: boolean }>(`SELECT purge_unconsented FROM profile_field_defs WHERE id = $1`, [faith]))[0]!.purge_unconsented).toBe(false);
    expect(Number(await redis.get(keys.configVersion()))).toBeGreaterThan(configVersion);
    expect(await redis.get(keys.meVersion(plain))).not.toBe(meBefore);
    // Prepared decks rebuild the purged people's cards; the consenting one's card did not change.
    expect(await redis.zscore(keys.profilesChanged(), plain)).not.toBeNull();
    expect(await redis.zscore(keys.profilesChanged(), other)).not.toBeNull();
    expect(await redis.zscore(keys.profilesChanged(), consenting)).toBeNull();
    // Done: the next run finds no mark.
    expect(await fieldsResyncJob(fresh(), undefined, { pauseMs: 0 })).toMatchObject({ purgedFields: 0, purgedUsers: 0 });
  }, 300_000);

  it('arms the fixed job again over one the queue kept as failed', async () => {
    const queue = new Queue('maint', { connection: redis, prefix: base.config.queuePrefix });
    try {
      // The fixed job used up its attempts (here, one) and is kept as failed.
      await queue.add('fields-resync', {}, { jobId: FIELDS_RESYNC_JOB_ID, attempts: 1, removeOnFail: { age: 604_800 } });
      const connection = redis.duplicate({ maxRetriesPerRequest: null });
      const failing = new Worker('maint', () => Promise.reject(new Error('statement timeout')), { connection, prefix: base.config.queuePrefix });
      try {
        await expect.poll(async () => (await queue.getJob(FIELDS_RESYNC_JOB_ID))?.getState(), { timeout: 15_000 }).toBe('failed');
      } finally {
        await failing.close();
        await connection.quit();
      }
      // A save during a walk asks for the job again: the failed one would swallow a plain add.
      await markFieldsDirty(redis, keys, 1);
      let saved = false;
      const saving = hooked(pool, async (text) => {
        if (text.includes('discovery_resync') && !saved) {
          saved = true;
          await markFieldsDirty(redis, keys, 2);
        }
      });
      const result = await fieldsResyncJob(fresh({ pg: saving }), undefined, { pauseMs: 0, chunk: 10_000 });
      expect(result.again).toBe(FIELDS_RESYNC_DELAY_MS);
      const armed = await queue.getJob(FIELDS_RESYNC_JOB_ID);
      expect(await armed?.getState()).toBe('delayed');
      await armed?.remove();
    } finally {
      await queue.close();
    }
    await redis.del(keys.catalogueDirty());
  }, 300_000);

  it('runs one at a time: a held lease skips the run', async () => {
    await redis.set(keys.jobLease('fields-resync'), 'elsewhere', 'PX', 60_000);
    await markFieldsDirty(redis, keys);
    expect(await fieldsResyncJob(fresh())).toMatchObject({ leased: false, chunks: 0 });
    expect(await redis.exists(keys.catalogueDirty())).toBe(1);
    await redis.del(keys.jobLease('fields-resync'), keys.catalogueDirty());
  });
});
