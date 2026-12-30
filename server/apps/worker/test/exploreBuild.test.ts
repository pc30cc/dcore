import { randomBytes } from 'node:crypto';
import { createPool, instrumentPool, statementCounter, type Pool } from '@app/db';
import { DeckFlag, IdGenerator, addSeen, cellCentre, createKeys, createPublicIds, homeCell, likeWeek } from '@app/shared/server';
import { isBirthday } from '@app/shared';
import type { Redis } from 'ioredis';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closeQueues } from '../src/deck/enqueue.js';
import { buildExplore, type ExploreList, type ExploreResult } from '../src/deck/explore.js';
import { loadConfig, type JobContext } from '../src/index.js';
import { FakePhotoModerator } from '../src/photos/moderation.js';
import type { WorkerServices } from '../src/services.js';
import { ensureGroupRoles, hasDatabase, loginRole, migratedDatabase, type TestDatabase } from './db.js';
import { TEST_REDIS_URL, baseEnv, connect, hasRedis } from './support.js';

/**
 * Explore lists (`deck/explore.ts`) against PostgreSQL + PostGIS and Valkey:
 * each tab's order and condition, the deck's rules (seen people, the
 * search area), the online tab's recent activity and show-online switch,
 * the week's collection, a tab behind a plan feature, and the statements a
 * build costs.
 */

describe.skipIf(!hasDatabase || !hasRedis)('Explore lists (PostgreSQL, Valkey)', () => {
  let db: TestDatabase;
  let pg: Pool;
  let redis: Redis;
  let ids: IdGenerator;
  let services: WorkerServices;
  let context: JobContext;
  let role: Awaited<ReturnType<typeof loginRole>>;
  const prefix = `t${randomBytes(4).toString('hex')}:`;
  const keys = createKeys(prefix);
  const env = baseEnv();
  const publicIds = createPublicIds(env['ID_PUBLIC_KEY']!, env['ID_BILLING_KEY']!);

  const TEHRAN = homeCell({ lat: 35.6892, lng: 51.389 });
  const TEHRAN_NEAR = homeCell({ lat: 35.7, lng: 51.4 });
  const TEHRAN_FAR = homeCell({ lat: 35.8, lng: 51.6 });
  const KARAJ = homeCell({ lat: 35.84, lng: 50.94 });
  const MASHHAD = homeCell({ lat: 36.2972, lng: 59.6067 });

  /** A context with services of their own: the settings are loaded afresh (after an app_config change). */
  function freshContext(): JobContext {
    return { ...context, services: { ...services } };
  }

  async function person(options: {
    cell: string;
    gender?: number;
    interestedIn?: number;
    radiusKm?: number;
    quality?: number;
    intents?: number;
    hideDistance?: boolean;
    showOnline?: boolean;
    id?: string;
  }): Promise<string> {
    const id = options.id ?? ids.nextId();
    const centre = cellCentre(options.cell);
    await db.admin.query(
      `INSERT INTO users (id, status, birth_date, gender, country, onboarding_step, last_active_on)
       VALUES ($1, 3, '1996-03-01', $2, 'IR', 50, current_date)`,
      [id, options.gender ?? 1],
    );
    await db.admin.query(
      `INSERT INTO profiles (user_id, display_name, completeness, text_state, hide_distance, show_online) VALUES ($1, 'N', 90, 2, $2, $3)`,
      [id, options.hideDistance ?? false, options.showOnline ?? true],
    );
    await db.admin.query(
      `INSERT INTO preferences (user_id, interested_in, age_min, age_max, max_distance_km, flags, intents) VALUES ($1, $2, 18, 99, $3, 0, $4)`,
      [id, options.interestedIn ?? 4, options.radiusKm ?? 50, options.intents ?? 0],
    );
    await db.admin.query(
      `INSERT INTO user_locations (user_id, home_h3, source, country, home_geo) VALUES ($1, $2, 1, 'IR', ST_SetSRID(ST_MakePoint($3, $4), 4326)::geography)`,
      [id, options.cell, centre.lng, centre.lat],
    );
    await db.admin.query(
      `INSERT INTO photos (id, user_id, position, status, width, height, blurhash, blob_ver)
       VALUES ($1, $3, 0, 3, 1080, 1350, 'L6PZfSi_', 1), ($2, $3, 1, 3, 1080, 1350, 'L6PZfSi_', 1)`,
      [ids.nextId(), ids.nextId(), id],
    );
    if (options.quality !== undefined) await db.admin.query(`UPDATE discovery SET quality = $2 WHERE user_id = $1`, [id, options.quality]);
    return id;
  }

  async function build(userId: string, tab: string, ctx: JobContext = context): Promise<ExploreResult> {
    return buildExplore(ctx, { userId, tab, store: 2 });
  }

  async function listOf(userId: string, tab: string): Promise<ExploreList | null> {
    const stored = await redis.get(keys.exploreList(userId, tab));
    return stored === null ? null : (JSON.parse(stored) as ExploreList);
  }

  async function listed(userId: string, tab: string): Promise<string[]> {
    const result = await build(userId, tab);
    expect(result.outcome, JSON.stringify(result)).toBe('built');
    return (await listOf(userId, tab))!.e.map(([id]) => id);
  }

  /** The viewer is a woman looking for men; the others are men looking for women. */
  let viewer: string;
  let best: string;
  let good: string;
  let near: string;
  let far: string;
  let hidesDistance: string;
  let karaj: string;
  let mashhad: string;
  let veteran: string;
  let marriage: string;

  beforeAll(async () => {
    await ensureGroupRoles();
    role = await loginRole(['app_rw']);
    db = await migratedDatabase();
    pg = instrumentPool(createPool({ connectionString: db.urlFor(role.name, role.password), applicationName: 'explore-test', max: 2 }), statementCounter);
    redis = connect();
    ids = new IdGenerator({ redis, keyPrefix: prefix });
    await ids.start();
    services = { pg, cache: redis, ids, keys, publicIds, realtime: null, media: null, photoModerator: new FakePhotoModerator({ autoApprove: false }) };
    const config = loadConfig({ ...env, DATABASE_URL: db.url, REDIS_URL: TEST_REDIS_URL ?? '', REDIS_KEY_PREFIX: prefix, WORKER_ID: 'explore-test' });
    context = { config, redis, log: pino({ level: 'silent' }), services };
    await redis.set(keys.likesReady(), '1');

    viewer = await person({ cell: TEHRAN, gender: 1, interestedIn: 1 << 2, radiusKm: 50 });
    const man = (o: Partial<Parameters<typeof person>[0]> = {}) => person({ cell: TEHRAN, gender: 2, interestedIn: 1 << 1, ...o });
    best = await man({ quality: 900, cell: TEHRAN_FAR });
    good = await man({ quality: 700, cell: TEHRAN_FAR });
    near = await man({ quality: 300, cell: TEHRAN_NEAR, showOnline: false });
    far = await man({ quality: 300, cell: TEHRAN_FAR });
    hidesDistance = await man({ quality: 300, cell: TEHRAN, hideDistance: true });
    karaj = await man({ quality: 950, cell: KARAJ });
    mashhad = await man({ quality: 990, cell: MASHHAD });
    // An account made 30 days ago (ids carry their time).
    const [old] = (await db.admin.query(`SELECT (id_floor(now() - interval '30 days') + 4242)::text AS id`)).rows as { id: string }[];
    veteran = await man({ id: old!.id, quality: 300 });
    marriage = await man({ quality: 200, intents: 1 << 2 });
  }, 120_000);

  beforeEach(async () => {
    const left = await redis.keys(`${prefix}xpl:*`);
    if (left.length > 0) await redis.del(...left);
  });

  afterAll(async () => {
    await closeQueues(redis);
    await ids?.stop();
    await pg?.end();
    if (redis) {
      const left = await redis.keys(`${prefix}*`);
      for (let i = 0; i < left.length; i += 1000) await redis.del(...left.slice(i, i + 1000));
      await redis.quit();
    }
    await db?.drop();
    await role?.drop();
  });

  it('lists the best rated within the search area first, in three statements at most', async () => {
    // The settings are loaded once per process (one more statement), then only when `cfg:v` moves.
    await build(viewer, 'nearby');
    const { result, tally } = await statementCounter.measure(() => build(viewer, 'top'));
    expect(result.outcome).toBe('built');
    expect(tally.statements).toBeLessThanOrEqual(3);
    const list = (await listOf(viewer, 'top'))!;
    const order = list.e.map(([id]) => id);
    // Karaj (about 40 km) is within 50 km; Mashhad is not, however well rated.
    expect(order.slice(0, 3)).toEqual([karaj, best, good]);
    expect(order).not.toContain(mashhad);
    expect(order).not.toContain(viewer);
    expect(list.b).toBeGreaterThan(Date.now() - 60_000);
    expect(await redis.ttl(keys.exploreList(viewer, 'top'))).toBeGreaterThan(86_000);
  });

  it('drops people already swiped and marks likers when the plan shows likes', async () => {
    await addSeen(redis, keys, viewer, [best], { returnDays: 30 });
    await redis.sadd(keys.likesInSuper(viewer, likeWeek(Date.now())), good);
    await redis.sadd(keys.likesIn(viewer, likeWeek(Date.now())), good);
    try {
      await build(viewer, 'top');
      const entries = (await listOf(viewer, 'top'))!.e;
      expect(entries.map(([id]) => id)).not.toContain(best);
      const entry = entries.find(([id]) => id === good)!;
      expect(entry[3] & DeckFlag.superliked).toBe(DeckFlag.superliked);
      expect(entry[3] & DeckFlag.likesYou).toBe(DeckFlag.likesYou);
    } finally {
      await redis.del(keys.likesInSuper(viewer, likeWeek(Date.now())), keys.likesIn(viewer, likeWeek(Date.now())));
      const seen = await redis.keys(`${prefix}seen:${viewer}:*`);
      if (seen.length > 0) await redis.del(...seen);
    }
  });

  it('orders nearby by distance and leaves out people who hide theirs', async () => {
    const order = await listed(viewer, 'nearby');
    expect(order).not.toContain(hidesDistance);
    expect(order.indexOf(near)).toBeLessThan(order.indexOf(far));
    const kms = (await listOf(viewer, 'nearby'))!.e.map(([, , km]) => km!);
    expect([...kms].sort((a, b) => a - b)).toEqual(kms);
  });

  it('lists only accounts younger than two weeks as new, newest first', async () => {
    const order = await listed(viewer, 'new');
    expect(order).not.toContain(veteran);
    expect(order).toContain(marriage);
    expect([...order].sort((a, b) => (BigInt(b) > BigInt(a) ? 1 : -1))).toEqual(order);
  });

  it('lists only people with the goal of a goal tab', async () => {
    expect(await listed(viewer, 'marriage')).toEqual([marriage]);
  });

  it('lists as online only people seen in the last minutes who show it', async () => {
    const minute = Math.floor(Date.now() / 60_000) * 60;
    await redis.set(keys.recentlyActive(best), String(minute), 'EX', 3600);
    await redis.set(keys.recentlyActive(near), String(minute), 'EX', 3600);
    await redis.set(keys.recentlyActive(far), String(minute - 3600), 'EX', 3600);
    // near hides when they are online.
    expect(await listed(viewer, 'online')).toEqual([best]);
    // Who is online changes by the quarter hour; every other list is kept a day.
    expect(await redis.ttl(keys.exploreList(viewer, 'online'))).toBeLessThanOrEqual(900);
  });

  it('lists for the week’s collection only people who gave one of its answers, and records the collection', async () => {
    const [travel] = (
      await db.admin.query(`INSERT INTO profile_field_defs (type, key, max_choices, options) VALUES (2, 'travel', 3, '[{"id": 1}, {"id": 2}, {"id": 3, "active": false}]') RETURNING id`)
    ).rows as { id: number }[];
    // best and good answered one of the chosen answers; near only the one turned off since; far nothing.
    await db.admin.query(`INSERT INTO profile_field_values (user_id, field_id, opts) VALUES ($1, $4, '{1,3}'), ($2, $4, '{2}'), ($3, $4, '{3}')`, [best, good, near, travel!.id]);
    const [lo, hi] = BigInt(viewer) < BigInt(karaj) ? [viewer, karaj] : [karaj, viewer];
    await db.admin.query(`INSERT INTO profile_field_values (user_id, field_id, opts) VALUES ($1, $2, '{1}')`, [karaj, travel!.id]);
    // karaj answered too, but blocked the viewer: hidden as everywhere.
    await db.admin.query(`INSERT INTO blocks (user_lo, user_hi, blocked_by) VALUES ($1, $2, $3)`, [lo, hi, lo === karaj ? 1 : 2]);
    const [row] = (await db.admin.query(`SELECT value FROM app_config WHERE key = 'explore.tabs'`)).rows as { value: unknown[] }[];
    const tabs = [...row!.value, { id: 'weekly', kind: 'collection', goal: null, feature: null, enabled: true, label: { en: 'Weekly' } }];
    const collection = { id: 'travelers', enabled: true, label: { en: 'Travelers' }, field: 'travel', options: [1, 2, 3], from: null, until: null };
    const setConfig = async (key: string, value: unknown) => {
      await db.admin.query(`UPDATE app_config SET value = $1 WHERE key = $2`, [JSON.stringify(value), key]);
      await redis.incr(keys.configVersion());
    };
    await setConfig('explore.tabs', tabs);
    await setConfig('explore.collections', [collection]);
    try {
      const ctx = freshContext();
      await build(viewer, 'nearby', ctx);
      const { result, tally } = await statementCounter.measure(() => build(viewer, 'weekly', ctx));
      expect(result.outcome, JSON.stringify(result)).toBe('built');
      expect(tally.statements).toBeLessThanOrEqual(3);
      const list = (await listOf(viewer, 'weekly'))!;
      // Ordered as the top tab: the best rated first.
      expect(list.e.map(([id]) => id)).toEqual([best, good]);
      expect(list.c).toBe('travelers');

      // Its field made private since: nobody is listed by it, and the list still names the collection.
      await db.admin.query(`UPDATE profile_field_defs SET is_public = false WHERE id = $1`, [travel!.id]);
      await redis.incr(keys.configVersion());
      expect(await build(viewer, 'weekly', freshContext())).toMatchObject({ outcome: 'built', listed: 0 });
      expect(await listOf(viewer, 'weekly')).toMatchObject({ e: [], c: 'travelers' });

      // No collection this week: no list.
      await redis.del(keys.exploreList(viewer, 'weekly'));
      await setConfig('explore.collections', [{ ...collection, enabled: false }]);
      expect(await build(viewer, 'weekly', freshContext())).toEqual({ outcome: 'no_tab' });
      expect(await listOf(viewer, 'weekly')).toBeNull();
    } finally {
      await setConfig('explore.tabs', row!.value);
      await setConfig('explore.collections', []);
      await db.admin.query(`DELETE FROM blocks WHERE user_lo = $1 AND user_hi = $2`, [lo, hi]);
      await db.admin.query(`DELETE FROM profile_field_values WHERE field_id = $1`, [travel!.id]);
    }
  });

  it('lists for the birthday tab only people whose birthday it is and who show it', async () => {
    const { result } = await statementCounter.measure(() => build(viewer, 'birthday'));
    expect(result).toMatchObject({ outcome: 'built', listed: 0 });
    // The same Persian day of an earlier year: one to two days around the Gregorian anniversary.
    const now = Date.now();
    const bornToday = [-2, -1, 0, 1, 2]
      .map((n) => {
        const day = new Date(now + n * 86_400_000);
        day.setUTCFullYear(1996);
        return day.toISOString().slice(0, 10);
      })
      .find((date) => isBirthday(date, now))!;
    const dayAfter = new Date(Date.parse(bornToday) + 86_400_000).toISOString().slice(0, 10);
    const born = (id: string, date: string, shown: boolean) =>
      Promise.all([
        db.admin.query(`UPDATE users SET birth_date = $2 WHERE id = $1`, [id, date]),
        db.admin.query(`UPDATE profiles SET show_birthday = $2 WHERE user_id = $1`, [id, shown]),
      ]);
    await born(best, bornToday, true);
    await born(good, bornToday, false);
    await born(near, dayAfter, true);
    try {
      expect(await listed(viewer, 'birthday')).toEqual([best]);
    } finally {
      for (const id of [best, good, near]) await born(id, '1996-03-01', false);
    }
  });

  it('builds nothing for a visitors tab, an unknown one or one behind a feature the plan lacks', async () => {
    expect(await build(viewer, 'visitors')).toEqual({ outcome: 'no_tab' });
    expect(await build(viewer, 'nothing')).toEqual({ outcome: 'no_tab' });
    const [row] = (await db.admin.query(`SELECT value FROM app_config WHERE key = 'explore.tabs'`)).rows as { value: unknown[] }[];
    const tabs = [...row!.value, { id: 'paid', kind: 'top', goal: null, feature: 'second_look', enabled: true, label: { en: 'Paid' } }];
    await db.admin.query(`UPDATE app_config SET value = $1 WHERE key = 'explore.tabs'`, [JSON.stringify(tabs)]);
    await redis.incr(keys.configVersion());
    try {
      expect(await build(viewer, 'paid', freshContext())).toEqual({ outcome: 'locked' });
      expect(await listOf(viewer, 'paid')).toBeNull();
    } finally {
      await db.admin.query(`UPDATE app_config SET value = $1 WHERE key = 'explore.tabs'`, [JSON.stringify(row!.value)]);
      await redis.incr(keys.configVersion());
    }
  });
});
