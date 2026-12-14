import { randomBytes } from 'node:crypto';
import { createPool, instrumentPool, statementCounter, type Pool } from '@app/db';
import { socialListKey, socialPlansListKey } from '@app/shared';
import {
  IdGenerator,
  cellCentre,
  cellIdToHex,
  createKeys,
  createPublicIds,
  homeCell,
  parentCell,
  socialPlansListSchema,
  utcDay,
  type SocialPlansList,
} from '@app/shared/server';
import type { Redis } from 'ioredis';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closeQueues } from '../src/deck/enqueue.js';
import { SOCIAL_LIST_WAVED, buildSocialList, type SocialList } from '../src/deck/social.js';
import { socialMapJob, socialSweepJob } from '../src/deck/socialMap.js';
import { buildSocialPlansList } from '../src/deck/socialPlans.js';
import { loadConfig, type JobContext } from '../src/index.js';
import { FakePhotoModerator } from '../src/photos/moderation.js';
import type { WorkerServices } from '../src/services.js';
import { ensureGroupRoles, hasDatabase, loginRole, migratedDatabase, type TestDatabase } from './db.js';
import { TEST_REDIS_URL, baseEnv, connect, hasRedis } from './support.js';

/**
 * Social mode in the worker against PostgreSQL + PostGIS and Valkey: the
 * `social` list of a viewer (nearby by distance, or one cell's people on the
 * map, a purpose, a wave received, the line, distances left out where they
 * are hidden, three statements at most), the map's snapshot (counts per
 * cell at three resolutions, nobody named, test accounts left out), a
 * viewer's plans list (soonest first, through the visibility rule, no
 * distance for a host hiding theirs) and the sweep of old waves and plans.
 */

describe.skipIf(!hasDatabase || !hasRedis)('social mode (PostgreSQL, Valkey)', () => {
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

  const HOME = homeCell({ lat: 35.6892, lng: 51.389 });
  const NEAR = homeCell({ lat: 35.72, lng: 51.42 });
  const FARTHER = homeCell({ lat: 35.75, lng: 51.5 });
  const MASHHAD = homeCell({ lat: 36.2972, lng: 59.6067 });

  const SETTINGS = {
    enabled: true,
    purposes: [
      { id: 1, enabled: true, label: { en: 'Sport' } },
      { id: 2, enabled: true, label: { en: 'Coffee' } },
    ],
    map: null,
    daily_waves: 50,
    list_radius_km: 25,
    plans: { enabled: true, max_open: 3, daily_requests: 20 },
  };

  /** A context with services of their own: the settings are loaded afresh (after an app_config change). */
  function freshContext(): JobContext {
    return { ...context, services: { ...services } };
  }

  async function settings(value: unknown): Promise<void> {
    await db.admin.query(`UPDATE app_config SET value = $1::jsonb WHERE key = 'social.settings'`, [JSON.stringify(value)]);
    context = freshContext();
  }

  async function person(options: {
    cell: string;
    purposes?: number;
    onMap?: boolean;
    line?: string;
    hideDistance?: boolean;
    test?: boolean;
    social?: boolean;
  }): Promise<string> {
    const id = ids.nextId();
    const centre = cellCentre(options.cell);
    await db.admin.query(
      `INSERT INTO users (id, status, birth_date, gender, country, onboarding_step, last_active_on, flags)
       VALUES ($1, 3, '1996-03-01', 1, 'IR', 50, current_date, $2)`,
      [id, options.test ? 1 : 0],
    );
    await db.admin.query(`INSERT INTO profiles (user_id, display_name, completeness, text_state, hide_distance, mode_social) VALUES ($1, 'N', 90, 2, $2, $3)`, [
      id,
      options.hideDistance ?? false,
      options.social !== false,
    ]);
    await db.admin.query(
      `INSERT INTO user_locations (user_id, home_h3, source, country, home_geo) VALUES ($1, $2, 1, 'IR', ST_SetSRID(ST_MakePoint($3, $4), 4326)::geography)`,
      [id, options.cell, centre.lng, centre.lat],
    );
    await db.admin.query(
      `INSERT INTO photos (id, user_id, position, status, width, height, blurhash, blob_ver)
       VALUES ($1, $3, 0, 3, 1080, 1350, 'L6PZfSi_', 1), ($2, $3, 1, 3, 1080, 1350, 'L6PZfSi_', 1)`,
      [ids.nextId(), ids.nextId(), id],
    );
    await db.admin.query(`INSERT INTO social_profiles (user_id, purposes, on_map, line) VALUES ($1, $2, $3, $4)`, [
      id,
      options.purposes ?? 1,
      options.onMap ?? true,
      options.line ?? null,
    ]);
    return id;
  }

  async function listOf(userId: string, cell?: string, purpose?: number): Promise<SocialList | null> {
    const stored = await redis.get(keys.socialList(userId, socialListKey(cell, purpose)));
    return stored === null ? null : (JSON.parse(stored) as SocialList);
  }

  /** A plan of `hostId` in the host's cell, `hours` ahead. */
  async function planOf(hostId: string, options: { hours?: number; purpose?: number } = {}): Promise<string> {
    const id = ids.nextId();
    await db.admin.query(
      `INSERT INTO social_plans (id, host_id, purpose, title, starts_at, h3_r7, country, geo, capacity)
       SELECT $1, $2, $3, 'Friday hike', now() + make_interval(hours => $4::integer), l.home_h3, l.country, l.home_geo, 2
         FROM user_locations l WHERE l.user_id = $2`,
      [id, hostId, options.purpose ?? 1, options.hours ?? 2],
    );
    return id;
  }

  async function plansOf(userId: string, purpose?: number): Promise<SocialPlansList | null> {
    const stored = await redis.get(keys.socialList(userId, socialPlansListKey(purpose)));
    return stored === null ? null : socialPlansListSchema.parse(JSON.parse(stored));
  }

  let viewer: string;
  let near: string;
  let farther: string;
  let hidden: string;
  let offMap: string;
  let mashhad: string;
  let tester: string;
  let off: string;

  beforeAll(async () => {
    await ensureGroupRoles();
    role = await loginRole(['app_rw']);
    db = await migratedDatabase();
    pg = instrumentPool(createPool({ connectionString: db.urlFor(role.name, role.password), applicationName: 'social-test', max: 2 }), statementCounter);
    redis = connect();
    ids = new IdGenerator({ redis, keyPrefix: prefix });
    await ids.start();
    services = { pg, cache: redis, ids, keys, publicIds, realtime: null, media: null, photoModerator: new FakePhotoModerator({ autoApprove: false }) };
    const config = loadConfig({ ...env, DATABASE_URL: db.url, REDIS_URL: TEST_REDIS_URL ?? '', REDIS_KEY_PREFIX: prefix, WORKER_ID: 'social-test' });
    context = { config, redis, log: pino({ level: 'silent' }), services };
    await settings(SETTINGS);

    viewer = await person({ cell: HOME });
    near = await person({ cell: NEAR, purposes: 1 | 2, line: 'Coffee after work?' });
    farther = await person({ cell: FARTHER, purposes: 2 });
    hidden = await person({ cell: NEAR, hideDistance: true });
    offMap = await person({ cell: NEAR, onMap: false });
    mashhad = await person({ cell: MASHHAD });
    tester = await person({ cell: NEAR, test: true });
    off = await person({ cell: NEAR, social: false });
    await db.admin.query('INSERT INTO social_waves (from_id, to_id) VALUES ($1, $2)', [farther, viewer]);
  }, 120_000);

  beforeEach(async () => {
    const left = [...(await redis.keys(`${prefix}soc:*`)), ...(await redis.keys(`${prefix}socmap:*`)), ...(await redis.keys(`${prefix}lease:*`))];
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

  it('lists the people nearby, nearest first and those hiding their distance last, in three statements at most', async () => {
    // The settings are loaded once per process (one more statement).
    await buildSocialList(context, { userId: viewer, purpose: 2 });
    const { result, tally } = await statementCounter.measure(() => buildSocialList(context, { userId: viewer }));
    expect(result).toMatchObject({ outcome: 'built', listed: 4 });
    expect(tally.statements).toBeLessThanOrEqual(3);
    const list = (await listOf(viewer))!;
    const order = list.e.map(([id]) => id);
    // Off the map still counts nearby; Mashhad is far; a test account, someone with the mode off and the viewer never.
    expect(new Set(order.slice(0, 2))).toEqual(new Set([near, offMap]));
    expect(order.slice(2)).toEqual([farther, hidden]);
    for (const out of [viewer, mashhad, tester, off]) expect(order).not.toContain(out);

    const entry = (id: string) => list.e.find(([e]) => e === id)!;
    const [, version, km, purposes, flags, line] = entry(near);
    expect(version).toBeGreaterThan(0);
    expect(km).toBeGreaterThan(0);
    expect(km).toBeLessThan(8);
    expect(purposes).toBe(1 | 2);
    expect(flags).toBe(0);
    expect(line).toBe('Coffee after work?');
    expect(entry(farther)[4]).toBe(SOCIAL_LIST_WAVED);
    expect(entry(hidden)[2]).toBeNull();
    expect(list.b).toBeGreaterThan(Date.now() - 60_000);
    expect(await redis.ttl(keys.socialList(viewer, socialListKey(undefined, undefined)))).toBeGreaterThan(500);

    // A purpose keeps only the people who chose it.
    expect((await listOf(viewer, undefined, 2))!.e.map(([id]) => id).sort()).toEqual([near, farther].sort());
  });

  it('lists the people on the map of one cell, at r7, r5 or r3', async () => {
    const r7 = cellIdToHex(NEAR);
    expect(await buildSocialList(context, { userId: viewer, cell: r7 })).toMatchObject({ outcome: 'built' });
    const inCell = (await listOf(viewer, r7))!.e.map(([id]) => id);
    // Off the map is never found by cell.
    expect(inCell.sort()).toEqual([near, hidden].sort());

    const r3 = cellIdToHex(parentCell(NEAR, 3));
    await buildSocialList(context, { userId: viewer, cell: r3 });
    const wide = (await listOf(viewer, r3))!.e.map(([id]) => id);
    expect(wide).toEqual(expect.arrayContaining([near, hidden, farther]));
    expect(wide).not.toContain(offMap);
    expect(wide).not.toContain(mashhad);
  });

  it('builds nothing while the switch is off or for a viewer whose mode is off; an empty list without a place', async () => {
    await settings({ ...SETTINGS, enabled: false });
    expect(await buildSocialList(context, { userId: viewer })).toEqual({ outcome: 'disabled' });
    await settings(SETTINGS);
    expect(await buildSocialList(context, { userId: off })).toEqual({ outcome: 'not_eligible', reason: 'mode_off' });
    expect(await buildSocialList(context, { userId: '999999999' })).toEqual({ outcome: 'not_eligible', reason: 'no_account' });
    expect(await listOf(viewer)).toBeNull();

    const nowhere = await person({ cell: HOME });
    await db.admin.query('DELETE FROM user_locations WHERE user_id = $1', [nowhere]);
    expect(await buildSocialList(context, { userId: nowhere })).toMatchObject({ outcome: 'built', listed: 0 });
    expect((await listOf(nowhere))!.e).toEqual([]);
  });

  it('writes the map snapshot: people on the map per cell at r3, r5 and r7, with the totals and the day count', async () => {
    const result = await socialMapJob(context);
    expect(result).toMatchObject({ leased: true });
    // On the map: the viewer, near, farther, hidden (Tehran) and Mashhad's; off the map counts as a member only; the test account nowhere.
    // The viewer is on the map too (the default).
    expect(result).toMatchObject({ onMap: 5, members: 6, r3: 2 });
    const index = await redis.hgetall(keys.socialMapIndex());
    const tehranR3 = cellIdToHex(parentCell(HOME, 3));
    const mashhadR3 = cellIdToHex(parentCell(MASHHAD, 3));
    expect(index).toEqual({ [tehranR3]: '4', [mashhadR3]: '1' });

    const r7 = await redis.hgetall(keys.socialMapCells(tehranR3));
    expect(Number(r7[cellIdToHex(NEAR)])).toBe(2);
    expect(Number(r7[cellIdToHex(FARTHER)])).toBe(1);
    const r5 = await redis.hgetall(keys.socialMapCells(tehranR3, 5));
    expect(Object.values(r5).reduce((sum, n) => sum + Number(n), 0)).toBe(4);
    for (const cell of [...Object.keys(r7), ...Object.keys(r5), ...Object.keys(index)]) expect(cell).toMatch(/^[0-9a-f]{15}$/);
    expect(await redis.ttl(keys.socialMapIndex())).toBeGreaterThan(800);

    const meta = JSON.parse((await redis.get(keys.socialMapMeta()))!) as { at: number; members: number; onMap: number };
    expect(meta).toMatchObject({ members: result.members, onMap: result.onMap });
    expect(await redis.get(keys.socialDay('members', utcDay(Date.now())))).toBe(String(result.members));

    // One run at a time.
    expect((await socialMapJob(context)).leased).toBe(false);
  });

  it('writes no snapshot while the switch is off', async () => {
    await settings({ ...SETTINGS, enabled: false });
    expect(await socialMapJob(context)).toMatchObject({ leased: true, skipped: true });
    expect(await redis.exists(keys.socialMapIndex())).toBe(0);
    await settings(SETTINGS);
  });

  it('lists the plans near a viewer, soonest first, no distance for a host hiding theirs, in three statements at most', async () => {
    const soon = await planOf(near, { hours: 1, purpose: 2 });
    const quiet = await planOf(hidden, { hours: 2 });
    const later = await planOf(farther, { hours: 5 });
    for (const host of [viewer, mashhad, tester, off]) await planOf(host);
    await db.admin.query('INSERT INTO social_plan_requests (plan_id, user_id) VALUES ($1, $2)', [later, viewer]);

    // The settings are loaded once per process (one more statement).
    await buildSocialPlansList(context, { userId: viewer, purpose: 2 });
    const { result, tally } = await statementCounter.measure(() => buildSocialPlansList(context, { userId: viewer }));
    expect(result).toMatchObject({ outcome: 'built', listed: 3, pool: 3 });
    expect(tally.statements).toBeLessThanOrEqual(3);
    const list = (await plansOf(viewer))!;
    expect(list.e.map((e) => e.i)).toEqual([soon, quiet, later]);
    const first = list.e[0]!;
    expect(first).toMatchObject({ h: near, hp: 1 | 2, hl: 'Coffee after work?', p: 2, t: 'Friday hike', n: null, c: null, cap: 2, g: 0, st: 1, r: 0 });
    expect(first.v).toBeGreaterThan(0);
    expect(first.k).toBeGreaterThan(0);
    expect(first.k).toBeLessThan(8);
    expect(first.hk).toBe(first.k);
    expect(list.e[1]).toMatchObject({ h: hidden, hk: null, k: null });
    expect(list.e[2]).toMatchObject({ h: farther, r: 1 });
    // Nothing of a position: the entry's fields only.
    expect(Object.keys(first).sort()).toEqual(['c', 'cap', 'g', 'h', 'hk', 'hl', 'hp', 'i', 'k', 'n', 'p', 'r', 's', 'st', 't', 'v']);
    expect(list.b).toBeGreaterThan(Date.now() - 60_000);
    expect(await redis.ttl(keys.socialList(viewer, socialPlansListKey(undefined)))).toBeGreaterThan(500);

    // A purpose keeps only its plans; a plan cancelled or started is left out of the next list.
    expect((await plansOf(viewer, 2))!.e.map((e) => e.i)).toEqual([soon]);
    await db.admin.query('UPDATE social_plans SET status = 3 WHERE id = $1', [quiet]);
    await db.admin.query(`UPDATE social_plans SET created_at = now() - interval '2 hours', starts_at = now() - interval '1 hour' WHERE id = $1`, [soon]);
    await buildSocialPlansList(context, { userId: viewer });
    expect((await plansOf(viewer))!.e.map((e) => e.i)).toEqual([later]);
  });

  it('builds no plans list while plans or social mode are off, or for a viewer whose mode is off; an empty list without a place', async () => {
    await settings({ ...SETTINGS, plans: { ...SETTINGS.plans, enabled: false } });
    expect(await buildSocialPlansList(context, { userId: viewer })).toEqual({ outcome: 'disabled' });
    await settings({ ...SETTINGS, enabled: false });
    expect(await buildSocialPlansList(context, { userId: viewer })).toEqual({ outcome: 'disabled' });
    await settings(SETTINGS);
    expect(await buildSocialPlansList(context, { userId: off })).toEqual({ outcome: 'not_eligible', reason: 'mode_off' });
    expect(await buildSocialPlansList(context, { userId: '999999999' })).toEqual({ outcome: 'not_eligible', reason: 'no_account' });
    expect(await plansOf(viewer)).toBeNull();

    const nowhere = await person({ cell: HOME });
    await db.admin.query('DELETE FROM user_locations WHERE user_id = $1', [nowhere]);
    expect(await buildSocialPlansList(context, { userId: nowhere })).toMatchObject({ outcome: 'built', listed: 0 });
    expect((await plansOf(nowhere))!.e).toEqual([]);
  });

  it('deletes waves older than 30 days, ends plans 6 h after their start and deletes them 30 days after the end', async () => {
    const a = await person({ cell: HOME });
    const b = await person({ cell: HOME });
    await db.admin.query(`INSERT INTO social_waves (from_id, to_id, created_at) VALUES ($1, $2, now() - interval '31 days'), ($2, $1, now() - interval '2 days')`, [a, b]);
    await db.admin.query('UPDATE social_plans SET status = 3 WHERE status IN (1, 2)');
    const running = await planOf(a);
    const over = await planOf(a);
    const old = await planOf(a);
    await db.admin.query(`UPDATE social_plans SET created_at = now() - interval '8 hours', starts_at = now() - interval '7 hours' WHERE id = $1`, [over]);
    await db.admin.query(`UPDATE social_plans SET created_at = now() - interval '32 days', starts_at = now() - interval '31 days' WHERE id = $1`, [old]);
    await db.admin.query('INSERT INTO social_plan_requests (plan_id, user_id) VALUES ($1, $2)', [old, b]);
    expect(await socialSweepJob(context)).toEqual({ leased: true, deleted: 1, chunks: 3, plansEnded: 2, plansDeleted: 1 });
    const { rows } = await db.admin.query<{ from_id: string }>('SELECT from_id::text FROM social_waves WHERE from_id IN ($1, $2)', [a, b]);
    expect(rows.map((r) => r.from_id)).toEqual([b]);
    const plans = await db.admin.query<{ id: string; status: number }>('SELECT id::text, status FROM social_plans WHERE host_id = $1 ORDER BY starts_at', [a]);
    expect(plans.rows).toEqual([
      { id: over, status: 4 },
      { id: running, status: 1 },
    ]);
    expect((await db.admin.query('SELECT 1 FROM social_plan_requests WHERE plan_id = $1', [old])).rowCount).toBe(0);
    // One run at a time.
    expect((await socialSweepJob(context)).leased).toBe(false);
  });
});
