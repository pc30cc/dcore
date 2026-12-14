import { randomBytes } from 'node:crypto';
import { createPool, instrumentPool, statementCounter, type Pool } from '@app/db';
import { FakeRealtimePublisher, IdGenerator, cellCentre, createKeys, createPublicIds, decisionFields, homeCell, likeWeek, staleDecisionFields } from '@app/shared/server';
import type { Redis } from 'ioredis';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closeQueues } from '../src/deck/enqueue.js';
import { buildExplore, type ExploreList } from '../src/deck/explore.js';
import {
  QUALITY_AVERAGE,
  QUALITY_BATCH,
  QUALITY_MEAN_MAX,
  QUALITY_MEAN_MIN,
  QUALITY_PRIOR_MEAN,
  bayesRate,
  clampMean,
  qualityJob,
  qualityPriors,
  qualityRates,
  relativeRate,
} from '../src/deck/quality.js';
import { deckSettingsOf } from '../src/deck/settings.js';
import { loadConfig, type JobContext } from '../src/index.js';
import { FakePhotoModerator } from '../src/photos/moderation.js';
import type { WorkerServices } from '../src/services.js';
import { ensureGroupRoles, hasDatabase, loginRole, migratedDatabase, type TestDatabase } from './db.js';
import { TEST_REDIS_URL, baseEnv, connect, hasRedis } from './support.js';

/**
 * The like rates of discovery (`deck/quality.ts`): the formulas (with and
 * without everyone's priors, the clamps, the value relative to the average),
 * then the hourly job on the real migrations as the worker's role: the
 * shadowbanned ids rebuilt (with their member 0, without purged accounts),
 * the rates read from the decision counters of the last four like weeks and
 * written only where they change, batches of 1000, the lease, the statements
 * a run costs, a failed batch read again, and Explore's "top" tab ordered by
 * the quality written.
 */

describe('the like-rate formulas', () => {
  it('take everyone’s rates as priors once their denominators reach 1000, else 0.3, clamped to 0.01-0.99', () => {
    expect(qualityPriors({ r: 999, l: 900, m: 999, g: 10 })).toEqual({ mR: QUALITY_PRIOR_MEAN, mG: QUALITY_PRIOR_MEAN });
    expect(qualityPriors({ r: 2_000, l: 800, m: 999, g: 10 })).toEqual({ mR: 0.4, mG: 0.3 });
    expect(qualityPriors({ r: 0, l: 0, m: 4_000, g: 2_000 })).toEqual({ mR: 0.3, mG: 0.5 });
    // Nobody liked, or everyone liked by everyone (and counters that disagree): held inside the bounds.
    expect([QUALITY_MEAN_MIN, QUALITY_MEAN_MAX]).toEqual([0.01, 0.99]);
    expect(qualityPriors({ r: 2_000, l: 0, m: 1_000, g: 1_000 })).toEqual({ mR: 0.01, mG: 0.99 });
    expect(qualityPriors({ r: 1_000, l: 5_000, m: 1_000, g: 0 })).toEqual({ mR: 0.99, mG: 0.01 });
    expect([clampMean(0), clampMean(1), clampMean(0.42), clampMean(Number.NaN), clampMean(Infinity)]).toEqual([0.01, 0.99, 0.42, 0.3, 0.3]);
  });

  it('pull a few decisions towards the prior and many towards the person’s own rate', () => {
    // p = (L + k · m) / (R + k)
    expect(bayesRate(0, 0, 20, 0.3)).toBe(0.3);
    expect(bayesRate(9, 10, 20, 0.4)).toBeCloseTo(17 / 30, 12);
    expect(bayesRate(900, 1_000, 1, 0.4)).toBeCloseTo(900.4 / 1_001, 12);
    // No weight and no data: the mean itself.
    expect(bayesRate(0, 0, 0, 0.3)).toBe(0.3);
  });

  it('store each rate relative to everyone’s: 500 exactly at the average and without data, above and below it, at most 1000 / (1 + mean)', () => {
    // round(1000 · p / (p + m))
    for (const k of [1, 20, 1_000]) for (const m of [0.01, 0.3, 0.5, 0.99]) expect(relativeRate(0, 0, k, m), `k ${k}, m ${m}`).toBe(QUALITY_AVERAGE);
    expect(QUALITY_AVERAGE).toBe(500);
    // Exactly at the mean, whatever the number of decisions.
    expect(relativeRate(30, 100, 20, 0.3)).toBe(500);
    expect(relativeRate(4_000, 10_000, 20, 0.4)).toBe(500);
    // Above and below the average.
    expect(relativeRate(9, 10, 20, 0.4)).toBe(586);
    expect(relativeRate(900, 1_000, 20, 0.4)).toBe(690);
    expect(relativeRate(900, 1_000, 1, 0.4)).toBe(692);
    expect(relativeRate(1, 10, 20, 0.4)).toBe(429);
    expect(relativeRate(0, 1_000_000_000, 20, 0.3)).toBe(0);
    // A few decisions under a heavy prior stay near the average.
    expect(relativeRate(1, 2, 1_000, 0.3)).toBe(500);
    // The top: everyone who decided liked (p tends to 1), about 770 at 0.3.
    for (const m of [0.01, 0.3, 0.5, 0.99]) expect(relativeRate(1_000_000_000, 1_000_000_000, 20, m), `m ${m}`).toBe(Math.round(1_000 / (1 + m)));
    expect(relativeRate(1_000_000_000, 1_000_000_000, 20, 0.3)).toBe(769);
    // A prior of 0 or 1 is clamped: no division by zero, no NaN.
    expect(relativeRate(0, 0, 20, 0)).toBe(500);
    expect(relativeRate(5, 10, 20, 0)).toBe(945);
    expect(relativeRate(0, 10, 20, 0)).toBe(400);
    expect(relativeRate(5, 10, 20, 1)).toBe(455);
    expect(relativeRate(10, 10, 20, 1)).toBe(501);
    expect(relativeRate(0, 0, 20, Number.NaN)).toBe(500);
    expect(relativeRate(0, 0, 0, 0)).toBe(500);
    // Counters that disagree (likes over decisions, or below zero) still give a value inside 0-1000.
    expect(relativeRate(50, 10, 1, 0.3)).toBe(938);
    expect(relativeRate(-50, 10, 1, 0.3)).toBe(0);
    for (const value of [relativeRate(1e12, 1, 1, 0.01), relativeRate(1, 1e12, 1, 0.99)]) {
      expect(Number.isInteger(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1_000);
    }
    expect(qualityRates({ r: 10, l: 9, m: 4, g: 0 }, { mR: 0.4, mG: 0.5 }, 20)).toEqual({ quality: 586, giving: 455 });
    expect(qualityRates({ r: 0, l: 0, m: 0, g: 0 }, { mR: 0.4, mG: 0.5 }, 20)).toEqual({ quality: 500, giving: 500 });
  });
});

describe.skipIf(!hasDatabase || !hasRedis)('the quality job (PostgreSQL, Valkey)', () => {
  let db: TestDatabase;
  let role: Awaited<ReturnType<typeof loginRole>>;
  let pool: Pool;
  let redis: Redis;
  let ids: IdGenerator;
  let services: WorkerServices;
  let context: JobContext;
  const prefix = `t${randomBytes(4).toString('hex')}:`;
  const keys = createKeys(prefix);
  const env = baseEnv();
  const TEHRAN = homeCell({ lat: 35.6892, lng: 51.389 });
  const now = Date.now();
  const w = likeWeek(now);

  /** A person in discovery (or out of it with fewer than two photos). */
  async function person(gender: number, interestedIn: number, photos = 2): Promise<string> {
    const id = ids.nextId();
    const centre = cellCentre(TEHRAN);
    await db.admin.query(
      `INSERT INTO users (id, status, birth_date, gender, country, onboarding_step, last_active_on) VALUES ($1, 3, '1996-03-01', $2, 'IR', 50, current_date)`,
      [id, gender],
    );
    await db.admin.query(`INSERT INTO profiles (user_id, display_name, completeness, text_state) VALUES ($1, 'N', 90, 2)`, [id]);
    await db.admin.query(`INSERT INTO preferences (user_id, interested_in, age_min, age_max, max_distance_km, flags, intents) VALUES ($1, $2, 18, 99, 50, 0, 0)`, [
      id,
      interestedIn,
    ]);
    await db.admin.query(
      `INSERT INTO user_locations (user_id, home_h3, source, country, home_geo) VALUES ($1, $2, 1, 'IR', ST_SetSRID(ST_MakePoint($3, $4), 4326)::geography)`,
      [id, TEHRAN, centre.lng, centre.lat],
    );
    for (let position = 0; position < photos; position += 1) {
      await db.admin.query(
        `INSERT INTO photos (id, user_id, position, status, width, height, blurhash, blob_ver) VALUES ($1, $2, $3, 3, 1080, 1350, 'L6PZfSi_', 1)`,
        [ids.nextId(), id, position],
      );
    }
    return id;
  }

  async function rates(id: string): Promise<{ quality: number; giving: number } | undefined> {
    const { rows } = await db.admin.query<{ quality: number; giving: number }>(`SELECT quality, giving FROM discovery WHERE user_id = $1`, [id]);
    return rows[0];
  }

  /** Counters of week `week` for `id` (`pq:all` with id null). */
  async function counters(id: string | null, week: number, values: { r?: number; l?: number; m?: number; g?: number }): Promise<void> {
    const key = id === null ? keys.decisionsAll() : keys.decisions(id);
    for (const [field, n] of Object.entries(values)) await redis.hincrby(key, `${week}:${field}`, n);
    if (id !== null) await redis.sadd(keys.decisionsDirty(), id);
  }

  async function run() {
    await redis.del(keys.qualityLease());
    return qualityJob(context, now);
  }

  async function setPrior(value: number | null): Promise<void> {
    if (value === null) await db.admin.query(`DELETE FROM app_config WHERE key = 'deck.quality_prior'`);
    else {
      await db.admin.query(`INSERT INTO app_config (key, value) VALUES ('deck.quality_prior', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [JSON.stringify(value)]);
    }
    await redis.incr(keys.configVersion());
  }

  let viewer: string;
  let liked: string;
  let passed: string;
  let quiet: string;
  let outsider: string;

  beforeAll(async () => {
    await ensureGroupRoles();
    role = await loginRole(['app_rw', 'app_maint']);
    db = await migratedDatabase();
    pool = instrumentPool(createPool({ connectionString: db.urlFor(role.name, role.password), applicationName: 'quality-test', max: 2 }), statementCounter);
    redis = connect();
    ids = new IdGenerator({ redis, keyPrefix: prefix });
    await ids.start();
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
    const config = loadConfig({ ...env, DATABASE_URL: db.url, REDIS_URL: TEST_REDIS_URL ?? '', REDIS_KEY_PREFIX: prefix, WORKER_ID: 'quality-test' });
    context = { config, redis, log: pino({ level: 'silent' }), services };
    await redis.set(keys.likesReady(), '1');

    viewer = await person(1, 1 << 2);
    liked = await person(2, 1 << 1);
    passed = await person(2, 1 << 1);
    quiet = await person(2, 1 << 1);
    outsider = await person(2, 1 << 1, 1);
  }, 120_000);

  beforeEach(async () => {
    const left = await redis.keys(`${prefix}pq:*`);
    if (left.length > 0) await redis.del(...left);
    await redis.del(keys.shadowbanned());
    await db.admin.query(`UPDATE discovery SET quality = 500, giving = 500`);
  });

  afterAll(async () => {
    await closeQueues(redis);
    await ids?.stop();
    await pool?.end();
    if (redis) {
      const left = await redis.keys(`${prefix}*`);
      for (let i = 0; i < left.length; i += 1000) await redis.del(...left.slice(i, i + 1000));
      await redis.quit();
    }
    await db?.drop();
    await role?.drop();
  });

  it('writes the rates of the last four weeks with everyone’s priors, in one statement per batch, and nothing when they do not change', async () => {
    // Everyone: likes received per decision received 0.4, likes made per decision made 0.5 (both over 1000 decisions).
    await counters(null, w, { r: 1_200, l: 480, m: 1_200, g: 600 });
    await counters(null, w - 3, { r: 800, l: 320, m: 800, g: 400 });
    // Older than the four weeks: not read, deleted.
    await counters(null, w - 4, { r: 50_000, l: 0, m: 50_000, g: 0 });
    await counters(liked, w, { r: 6, l: 5 });
    await counters(liked, w - 2, { r: 4, l: 4, m: 4 });
    await counters(liked, w - 6, { r: 100, l: 0 });
    await counters(passed, w - 1, { r: 10, l: 1, m: 30, g: 30 });
    await redis.sadd(keys.decisionsDirty(), quiet, outsider);

    await deckSettingsOf(services, redis, context.log).get();
    const { result, tally } = await statementCounter.measure(() => run());
    expect(result).toEqual({ leased: true, shadowbanned: 0, people: 4, written: 2, batches: 1 });
    // The shadowbanned ids, then one UPDATE for the batch.
    expect(tally.statements).toBe(2);
    expect(await redis.scard(keys.decisionsDirty())).toBe(0);
    // k = 20 (the default), mR 0.4, mG 0.5: pR = (9 + 8) / 30, quality round(1000 · pR / (pR + 0.4)); pG = (0 + 10) / 24.
    expect(await rates(liked)).toEqual({ quality: 586, giving: 455 });
    // pR = (1 + 8) / 30 (below the average), pG = (30 + 10) / 50 (above it).
    expect(await rates(passed)).toEqual({ quality: 429, giving: 615 });
    // No decision yet: exactly the average, the columns' default (so not written).
    expect(await rates(quiet)).toEqual({ quality: 500, giving: 500 });
    expect(await rates(viewer)).toEqual({ quality: 500, giving: 500 });
    expect(await rates(outsider)).toBeUndefined();
    // The weeks before the four are deleted; the four stay.
    expect(Object.keys(await redis.hgetall(keys.decisions(liked))).sort()).toEqual([`${w - 2}:l`, `${w - 2}:m`, `${w - 2}:r`, `${w}:l`, `${w}:r`].sort());
    expect(await redis.hexists(keys.decisionsAll(), `${w - 4}:r`)).toBe(0);
    expect(decisionFields(now).every((f) => !staleDecisionFields(now).includes(f))).toBe(true);

    // Under its lease, a second trigger does nothing.
    await redis.sadd(keys.decisionsDirty(), liked);
    expect(await qualityJob(context, now)).toEqual({ leased: false, shadowbanned: 0, people: 0, written: 0, batches: 0 });
    expect(await redis.sismember(keys.decisionsDirty(), liked)).toBe(1);

    // Read again with nothing new: nothing written (the statement still runs, matching no row).
    await redis.sadd(keys.decisionsDirty(), passed, quiet);
    const again = await statementCounter.measure(() => run());
    expect(again.result).toEqual({ leased: true, shadowbanned: 0, people: 3, written: 0, batches: 1 });
    expect(again.tally.statements).toBe(2);

    // An empty queue: the shadowbanned ids only.
    const idle = await statementCounter.measure(() => run());
    expect(idle.result).toEqual({ leased: true, shadowbanned: 0, people: 0, written: 0, batches: 0 });
    expect(idle.tally.statements).toBe(1);
  });

  it('falls back to 0.3 without enough decisions overall, and follows deck.quality_prior', async () => {
    await counters(null, w, { r: 999, l: 999, m: 999, g: 0 });
    await counters(liked, w, { r: 10, l: 10, m: 10, g: 10 });
    await run();
    // p = (10 + 20 · 0.3) / 30, round(1000 · p / (p + 0.3)) (everyone's 999 of 999 would have been 0.99)
    expect(await rates(liked)).toEqual({ quality: 640, giving: 640 });

    await setPrior(1);
    try {
      await redis.sadd(keys.decisionsDirty(), liked);
      await run();
      // p = (10 + 0.3) / 11
      expect(await rates(liked)).toEqual({ quality: 757, giving: 757 });
      await setPrior(1_000);
      await redis.sadd(keys.decisionsDirty(), liked);
      await run();
      // p = (10 + 300) / 1010: near the average
      expect(await rates(liked)).toEqual({ quality: 506, giving: 506 });
    } finally {
      await setPrior(null);
    }
    await redis.sadd(keys.decisionsDirty(), liked);
    await run();
    expect(await rates(liked)).toEqual({ quality: 640, giving: 640 });
  });

  it(`reads the queue ${QUALITY_BATCH} ids at a time`, async () => {
    const strangers = Array.from({ length: QUALITY_BATCH + 300 }, (_, i) => String(900_000_000_000 + i));
    for (let i = 0; i < strangers.length; i += 1_000) await redis.sadd(keys.decisionsDirty(), ...strangers.slice(i, i + 1_000));
    await counters(liked, w, { r: 4, l: 4 });
    await counters(passed, w, { m: 4 });
    // Not ids: dropped.
    await redis.sadd(keys.decisionsDirty(), 'not-an-id', '0');
    await deckSettingsOf(services, redis, context.log).get();
    const { result, tally } = await statementCounter.measure(() => run());
    expect(result).toEqual({ leased: true, shadowbanned: 0, people: strangers.length + 2, written: 2, batches: 2 });
    expect(tally.statements).toBe(1 + 2);
    expect(await redis.scard(keys.decisionsDirty())).toBe(0);
    // No priors yet (0.3): pR = (4 + 6) / 24 for liked, who made no decision (500); passed received none (500), pG = 6 / 24.
    expect(await rates(liked)).toEqual({ quality: 581, giving: 500 });
    expect(await rates(passed)).toEqual({ quality: 500, giving: 455 });
  });

  it('rebuilds the shadowbanned ids at the start of each run with their member 0, replacing a stale set, without purged accounts', async () => {
    const members = async () => (await redis.smembers(keys.shadowbanned())).sort();
    // A purged account keeps its flag: it is not listed.
    const purged = await person(2, 1 << 1, 0);
    await db.admin.query(`UPDATE users SET is_shadowbanned = true, status = 8, deleted_at = now(), birth_date = NULL, gender = NULL, country = NULL WHERE id = $1`, [purged]);
    await redis.sadd(keys.shadowbanned(), '123', liked);
    await db.admin.query(`UPDATE users SET is_shadowbanned = true WHERE id = $1`, [outsider]);
    try {
      const result = await run();
      // The people, not the member 0.
      expect(result.shadowbanned).toBe(1);
      expect(await members()).toEqual(['0', outsider].sort());
    } finally {
      await db.admin.query(`UPDATE users SET is_shadowbanned = false WHERE id = $1`, [outsider]);
    }
    // Nobody shadowbanned: the set stays, holding 0 only (so swipes count).
    expect((await run()).shadowbanned).toBe(0);
    expect(await members()).toEqual(['0']);
    expect(await redis.exists(keys.shadowbannedRebuild())).toBe(0);
    // Lost meanwhile: the next run makes it again.
    await redis.del(keys.shadowbanned());
    await run();
    expect(await members()).toEqual(['0']);
  });

  it('puts a failed batch back in the queue and gives the lease back', async () => {
    await counters(liked, w, { r: 4, l: 4 });
    await redis.set(keys.decisions(passed), 'not a hash');
    await redis.sadd(keys.decisionsDirty(), passed);
    await redis.del(keys.qualityLease());
    await expect(qualityJob(context, now)).rejects.toThrow(/WRONGTYPE/);
    expect((await redis.smembers(keys.decisionsDirty())).sort()).toEqual([liked, passed].sort());
    expect(await redis.exists(keys.qualityLease())).toBe(0);
    expect(await rates(liked)).toEqual({ quality: 500, giving: 500 });
    await redis.del(keys.decisions(passed));
    await qualityJob(context, now);
    expect(await rates(liked)).toEqual({ quality: 581, giving: 500 });
  });

  it('orders Explore’s top tab by the quality written', async () => {
    // passed: liked by most who decided (710); liked: by few (308); quiet: no decision (500, the average).
    await counters(passed, w, { r: 40, l: 38 });
    await counters(liked, w, { r: 40, l: 2 });
    await redis.sadd(keys.decisionsDirty(), quiet);
    await run();
    const order = [passed, quiet, liked];
    const written = await Promise.all(order.map(async (id) => (await rates(id))!.quality));
    expect([...written].sort((a, b) => b - a)).toEqual(written);
    expect(written[0]).toBeGreaterThan(written[1]!);

    expect(await buildExplore(context, { userId: viewer, tab: 'top', store: 2 })).toMatchObject({ outcome: 'built' });
    const stored = await redis.get(keys.exploreList(viewer, 'top'));
    const listed = (JSON.parse(stored!) as ExploreList).e.map(([id]) => id);
    expect(listed).toEqual(order);
  });
});
