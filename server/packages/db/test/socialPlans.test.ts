import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  adminRemoveSocialPlan,
  adminUserSocial,
  cancelSocialPlan,
  createPool,
  decideSocialPlanRequest,
  deleteSocialPlans,
  endSocialPlans,
  instrumentPool,
  mySocialPlans,
  postSocialPlan,
  requestSocialPlan,
  runMigrations,
  socialPlanCandidates,
  socialPlanRequests,
  withdrawSocialPlanRequest,
  type Pool,
} from '../src/index.js';
import { createTempDatabase, hasDatabase, type TempDatabase } from './support.js';

/**
 * Social plans (0055): posting under the host's social profile (the place,
 * the open plans allowed), asking to join through the visibility rule, the
 * host's answer (the conversation made once with source 5, or reused; full
 * at capacity), withdrawing, cancelling, the own plans and the requests as
 * the host reads them, the worker's candidates, the sweep, the purge and
 * the panel's removal.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));

// Resolution-7 cells: two neighbours in one resolution-5 cell, and one about 69 km away.
const HOME = { cell: '608692970719281151', lat: 37.77352, lng: -122.41827 };
const NEXT = { cell: '608692970819944447', lat: 37.76423, lng: -122.39314 };
const FAR = { cell: '608693228970967039', lat: 37.33034, lng: -121.87734 };
const HOME_R5 = BigInt('0x85283083fffffff').toString();
const HOUR = 3_600_000;

describe.skipIf(!hasDatabase)('social plans SQL', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let pool: Pool;

  beforeAll(async () => {
    db = await createTempDatabase();
    client = new pg.Client({ connectionString: db.url });
    await client.connect();
    await client.query('CREATE EXTENSION IF NOT EXISTS postgis');
    for (const role of ['app_rw', 'app_ro', 'app_maint']) {
      if ((await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount) continue;
      await client.query(`CREATE ROLE ${role} NOLOGIN`).catch(() => undefined);
    }
    await runMigrations({ connectionString: db.url, directory: MIGRATIONS, log: { info: () => undefined, warn: () => undefined } });
    pool = instrumentPool(createPool({ connectionString: db.url, applicationName: 'db-social-plans-test', max: 3 }));
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
  });

  beforeEach(async () => {
    await client.query('DELETE FROM social_plans');
  });

  const scalar = async <T>(text: string, params: unknown[] = []): Promise<T> => (await client.query<{ v: T }>(text, params)).rows[0]!.v;
  const nextId = () => scalar<string>('SELECT id_next()::text AS v');

  interface PersonOptions {
    at?: typeof HOME;
    test?: boolean;
    purposes?: number;
    line?: string;
    social?: boolean;
    place?: boolean;
  }

  /** An active person with two approved photos, a place and (unless `social: false`) social mode on with a profile. */
  async function person(options: PersonOptions = {}): Promise<string> {
    const at = options.at ?? HOME;
    const id = await scalar<string>(
      `INSERT INTO users (id, birth_date, status, gender, onboarding_step, flags, country)
       VALUES (id_next(), DATE '1995-03-01', 3, 1, 50, $1, 'US') RETURNING id::text AS v`,
      [options.test ? 1 : 0],
    );
    await client.query(`INSERT INTO profiles (user_id, display_name, completeness, mode_social) VALUES ($1, 'p', 80, $2)`, [id, options.social !== false]);
    if (options.place !== false) {
      await client.query(
        `INSERT INTO user_locations (user_id, home_h3, source, country, home_geo)
         VALUES ($1, $2, 1, 'US', ST_SetSRID(ST_MakePoint($4, $3), 4326)::geography)`,
        [id, at.cell, at.lat, at.lng],
      );
    }
    for (let position = 0; position < 2; position += 1) {
      await client.query(`INSERT INTO photos (id, user_id, position, status) VALUES (id_next(), $1, $2, 3)`, [id, position]);
    }
    if (options.social !== false) {
      await client.query(`INSERT INTO social_profiles (user_id, purposes, on_map, line) VALUES ($1, $2, true, $3)`, [id, options.purposes ?? 1, options.line ?? null]);
    }
    return id;
  }

  /** A plan of `hostId` posted through the function, `hours` ahead. */
  async function plan(hostId: string, options: { hours?: number; capacity?: number; purpose?: number; maxOpen?: number | null } = {}): Promise<string> {
    const id = await nextId();
    const out = await postSocialPlan(pool, {
      id,
      hostId,
      purpose: options.purpose ?? 1,
      title: 'Friday hike',
      note: 'An easy trail.',
      startsAtMs: Date.now() + (options.hours ?? 2) * HOUR,
      capacity: options.capacity ?? 2,
      maxOpen: options.maxOpen === undefined ? null : options.maxOpen,
    });
    expect(out.outcome).toBe('posted');
    return id;
  }

  const block = (a: string, b: string) =>
    client.query(`INSERT INTO blocks (user_lo, user_hi, blocked_by) VALUES (least($1::bigint, $2::bigint), greatest($1::bigint, $2::bigint), 1)`, [a, b]);
  const ask = (planId: string, userId: string, message: string | null = null) => requestSocialPlan(pool, { planId, userId, message });
  const decide = async (planId: string, hostId: string, userId: string, accept: boolean) =>
    decideSocialPlanRequest(pool, { planId, hostId, userId, accept, matchId: await nextId() });
  /** Moves a plan's start (and its posting, to keep the table's check) by `hours` from now. */
  const startAt = (planId: string, hours: number) =>
    client.query(`UPDATE social_plans SET created_at = now() + make_interval(hours => $2::integer) - interval '1 hour', starts_at = now() + make_interval(hours => $2::integer) WHERE id = $1`, [
      planId,
      hours,
    ]);

  it('posts a plan in the host’s effective cell, under the open plans allowed, and refuses one without a profile or a place', async () => {
    const host = await person({ purposes: 3, line: 'Weekend hikes.' });
    const id = await nextId();
    const starts = Date.now() + 2 * HOUR;
    const out = await postSocialPlan(pool, { id, hostId: host, purpose: 2, title: 'Hike', note: null, startsAtMs: starts, capacity: 3, maxOpen: 2 });
    expect(out).toEqual({ outcome: 'posted', cityId: null, hostVer: expect.any(Number) as number, purposes: 3, line: 'Weekend hikes.' });
    expect((await client.query('SELECT h3_r7::text, h3_r5::text, country, status, going FROM social_plans WHERE id = $1', [id])).rows[0]).toEqual({
      h3_r7: HOME.cell,
      h3_r5: HOME_R5,
      country: 'US',
      status: 1,
      going: 0,
    });

    await plan(host, { hours: 5, maxOpen: 2 });
    const quota = await postSocialPlan(pool, { id: await nextId(), hostId: host, purpose: 1, title: 'x', note: null, startsAtMs: starts, capacity: 1, maxOpen: 2 });
    expect(quota.outcome).toBe('quota');
    if (quota.outcome === 'quota') expect(Math.abs(quota.resetsAtMs - (starts + 6 * HOUR))).toBeLessThan(1_000);
    // No limit for a test account (null).
    await plan(host, { maxOpen: null });
    // A cancelled plan frees its place.
    await client.query('UPDATE social_plans SET status = 3 WHERE host_id = $1', [host]);
    await plan(host, { maxOpen: 1 });

    const none = await person({ social: false });
    expect((await postSocialPlan(pool, { id: await nextId(), hostId: none, purpose: 1, title: 'x', note: null, startsAtMs: starts, capacity: 1, maxOpen: 3 })).outcome).toBe('no_profile');
    const nowhere = await person({ place: false });
    expect((await postSocialPlan(pool, { id: await nextId(), hostId: nowhere, purpose: 1, title: 'x', note: null, startsAtMs: starts, capacity: 1, maxOpen: 3 })).outcome).toBe('no_place');
  });

  it('refuses rows its checks rule out', async () => {
    const host = await person();
    const id = await plan(host);
    const fails = (text: string, params: unknown[]) =>
      client.query(text, params).then(
        () => 'ok',
        (error: { code?: string }) => error.code,
      );
    const insert = (title: string, startsIn: string, capacity = 2) =>
      fails(
        `INSERT INTO social_plans (id, host_id, purpose, title, starts_at, h3_r7, country, geo, capacity)
         VALUES (id_next(), $1, 1, $2, now() + $3::interval, $4, 'US', ST_SetSRID(ST_MakePoint(0, 0), 4326)::geography, $5)`,
        [host, title, startsIn, HOME.cell, capacity],
      );
    expect(await insert('Two\nlines', '2 hours')).toBe('23514');
    expect(await insert(' padded', '2 hours')).toBe('23514');
    expect(await insert('Soon', '10 minutes')).toBe('23514');
    expect(await insert('Late', '15 days')).toBe('23514');
    expect(await insert('Many', '2 hours', 11)).toBe('23514');
    expect(await insert('Fine', '2 hours')).toBe('ok');
    expect(await fails('UPDATE social_plans SET going = 3 WHERE id = $1', [id])).toBe('23514');
    expect(await fails('UPDATE social_plans SET status = 2 WHERE id = $1', [id])).toBe('23514');
    expect(await fails('UPDATE social_plans SET status = 5 WHERE id = $1', [id])).toBe('23514');
    expect(await fails('UPDATE social_plans SET status = 5, remove_reason = 2 WHERE id = $1', [id])).toBe('ok');
    const guest = await person();
    expect(await fails(`INSERT INTO social_plan_requests (plan_id, user_id, status) VALUES ($1, $2, 2)`, [id, guest])).toBe('23514');
    expect(await fails(`INSERT INTO social_plan_requests (plan_id, user_id, message) VALUES ($1, $2, ' hi')`, [id, guest])).toBe('23514');
  });

  it('takes a request through the visibility rule, once, and again after withdrawing', async () => {
    const host = await person();
    const guest = await person({ at: NEXT });
    const id = await plan(host, { capacity: 1 });

    const asked = await ask(id, guest, 'Count me in');
    expect(asked).toEqual({ outcome: 'requested', hostId: host, startsAtMs: expect.any(Number) as number, notify: true });
    expect(await ask(id, guest)).toEqual({ outcome: 'already', status: 1 });
    expect(await ask(id, host)).toEqual({ outcome: 'not_found' });
    expect(await ask(await nextId(), guest)).toEqual({ outcome: 'not_found' });

    expect(await withdrawSocialPlanRequest(pool, id, guest)).toEqual({ outcome: 'withdrawn', startsAtMs: asked.outcome === 'requested' ? asked.startsAtMs : 0 });
    expect(await withdrawSocialPlanRequest(pool, id, guest)).toEqual({ outcome: 'none' });
    expect((await ask(id, guest, 'Again')).outcome).toBe('requested');
    expect(await scalar<string>('SELECT message AS v FROM social_plan_requests WHERE plan_id = $1 AND user_id = $2', [id, guest])).toBe('Again');

    // A shadowbanned asker is kept silently: the host is not told.
    const quiet = await person();
    await client.query('UPDATE users SET is_shadowbanned = true WHERE id = $1', [quiet]);
    expect(await ask(id, quiet)).toMatchObject({ outcome: 'requested', notify: false });

    // Blocked either way, a host out of social mode, or an ended conversation: no plan.
    const blocked = await person();
    await block(host, blocked);
    expect(await ask(id, blocked)).toEqual({ outcome: 'not_found' });
    const ended = await person();
    await client.query(
      `INSERT INTO matches (id, user_lo, user_hi, source, state, ended_at, ended_by) VALUES (id_next(), least($1::bigint, $2::bigint), greatest($1::bigint, $2::bigint), 1, 2, now(), 1)`,
      [host, ended],
    );
    expect(await ask(id, ended)).toEqual({ outcome: 'not_found' });
    const late = await person();
    await client.query('UPDATE profiles SET mode_social = false WHERE user_id = $1', [host]);
    expect(await ask(id, late)).toEqual({ outcome: 'not_found' });
    await client.query('UPDATE profiles SET mode_social = true WHERE user_id = $1', [host]);

    // Full: no new request; ended (6 h after the start): none at all.
    await client.query('UPDATE social_plans SET going = 1, status = 2 WHERE id = $1', [id]);
    expect(await ask(id, late)).toEqual({ outcome: 'full' });
    await client.query('UPDATE social_plans SET going = 0, status = 1 WHERE id = $1', [id]);
    await startAt(id, -5);
    expect((await ask(id, late)).outcome).toBe('requested');
    await startAt(id, -7);
    expect(await ask(id, await person())).toEqual({ outcome: 'not_found' });
  });

  it('accepts once (the conversation made with source 5), declines, and refuses the other answer after', async () => {
    const host = await person();
    const one = await person({ at: NEXT });
    const two = await person({ at: NEXT });
    const three = await person({ at: NEXT });
    const id = await plan(host, { capacity: 1 });
    for (const guest of [one, two, three]) expect((await ask(id, guest)).outcome).toBe('requested');

    const matchId = await nextId();
    const accepted = await decideSocialPlanRequest(pool, { planId: id, hostId: host, userId: one, accept: true, matchId });
    expect(accepted).toMatchObject({ outcome: 'accepted', chatId: matchId, going: 1, status: 2, match: { id: matchId, source: 5, state: 1, created: true } });
    if (accepted.outcome === 'accepted') expect(accepted.match?.loCard).not.toBeNull();
    expect(await scalar<number>('SELECT source::int AS v FROM matches WHERE id = $1', [matchId])).toBe(5);
    expect(await decide(id, host, one, true)).toEqual({ outcome: 'again', chatId: matchId });
    expect(await decide(id, host, one, false)).toEqual({ outcome: 'conflict' });
    expect(await decide(id, host, two, true)).toEqual({ outcome: 'full' });

    expect(await decide(id, host, two, false)).toEqual({ outcome: 'declined', startsAtMs: expect.any(Number) as number });
    expect(await decide(id, host, two, false)).toMatchObject({ outcome: 'declined' });
    expect(await decide(id, host, two, true)).toEqual({ outcome: 'conflict' });
    expect(await withdrawSocialPlanRequest(pool, id, two)).toEqual({ outcome: 'answered' });

    // Not the host's plan, the host themself, or a person the host may not see.
    expect(await decide(id, one, three, true)).toEqual({ outcome: 'not_found' });
    expect(await decide(id, host, host, true)).toEqual({ outcome: 'not_found' });
    await block(host, three);
    expect(await decide(id, host, three, false)).toEqual({ outcome: 'not_found' });
  });

  it('reuses an active conversation, and opens none past an ended one', async () => {
    const host = await person();
    const friend = await person();
    const gone = await person();
    const id = await plan(host);
    expect((await ask(id, friend)).outcome).toBe('requested');
    expect((await ask(id, gone)).outcome).toBe('requested');
    const chat = await nextId();
    await client.query(`INSERT INTO matches (id, user_lo, user_hi, source) VALUES ($1, least($2::bigint, $3::bigint), greatest($2::bigint, $3::bigint), 1)`, [chat, host, friend]);
    expect(await decide(id, host, friend, true)).toEqual({ outcome: 'accepted', chatId: chat, match: null, going: 1, status: 1, startsAtMs: expect.any(Number) as number });
    await client.query(
      `INSERT INTO matches (id, user_lo, user_hi, source, state, ended_at, ended_by) VALUES (id_next(), least($1::bigint, $2::bigint), greatest($1::bigint, $2::bigint), 1, 2, now(), 1)`,
      [host, gone],
    );
    expect(await decide(id, host, gone, true)).toEqual({ outcome: 'not_found' });
    expect(await scalar<number>('SELECT going::int AS v FROM social_plans WHERE id = $1', [id])).toBe(1);
  });

  it('reads the own plans and the requests as the host sees them', async () => {
    const host = await person();
    const one = await person({ at: NEXT, purposes: 2, line: 'New in town.' });
    const two = await person({ at: NEXT });
    const hidden = await person();
    const later = await plan(host, { hours: 5 });
    const soon = await plan(host, { hours: 1 });
    const past = await plan(host, { hours: 3 });
    await startAt(past, -7);
    for (const guest of [one, two, hidden]) expect((await ask(soon, guest)).outcome).toBe('requested');
    await client.query(`UPDATE social_plan_requests SET created_at = now() - interval '1 minute' WHERE user_id = $1`, [one]);
    expect((await decide(soon, host, two, true)).outcome).toBe('accepted');
    await block(host, hidden);

    const mine = await mySocialPlans(pool, host, 50);
    expect(mine.hosting.map((p) => p.id)).toEqual([soon, later]);
    expect(mine.hosting[0]).toMatchObject({ hostId: host, going: 1, pending: 1, myRequest: null, distanceM: 0, hostDistanceM: 0 });
    expect(mine.joined).toEqual([]);
    const guest = await mySocialPlans(pool, one, 50);
    expect(guest.joined.map((p) => [p.id, p.myRequest])).toEqual([[soon, 1]]);
    expect(guest.joined[0]!.distanceM).toBeGreaterThan(0);
    expect(await mySocialPlans(pool, hidden, 50)).toEqual({ hosting: [], joined: [] });

    await cancelSocialPlan(pool, later, host);
    expect((await mySocialPlans(pool, host, 50)).hosting.map((p) => [p.id, p.status])).toEqual([
      [soon, 1],
      [later, 3],
    ]);

    const requests = await socialPlanRequests(pool, soon, host, 100);
    expect(requests?.map((r) => [r.userId, r.status])).toEqual([
      [one, 1],
      [two, 2],
    ]);
    expect(requests?.[0]).toMatchObject({ purposes: 2, line: 'New in town.', message: null });
    expect(requests?.[0]!.distanceM).toBeGreaterThan(0);
    expect(await socialPlanRequests(pool, soon, one, 100)).toBeNull();
    expect(await socialPlanRequests(pool, await nextId(), host, 100)).toBeNull();
  });

  it('lists the plans near a viewer for the worker, soonest first, through the visibility rule both ways', async () => {
    const viewer = await person();
    const host = await person({ at: NEXT, purposes: 3, line: 'Coffee?' });
    const friend = await person();
    const far = await person({ at: FAR });
    const tester = await person({ test: true });
    const blocked = await person();
    const parted = await person();
    const later = await plan(host, { hours: 4 });
    const soon = await plan(host, { hours: 1, purpose: 2 });
    const full = await plan(friend, { hours: 2, capacity: 1 });
    const cancelled = await plan(friend, { hours: 3 });
    const started = await plan(friend, { hours: 3 });
    const own = await plan(viewer);
    await plan(far);
    await plan(tester);
    await plan(blocked);
    await plan(parted);
    await block(viewer, blocked);
    await client.query(
      `INSERT INTO matches (id, user_lo, user_hi, source, state, ended_at, ended_by) VALUES (id_next(), least($1::bigint, $2::bigint), greatest($1::bigint, $2::bigint), 1, 2, now(), 1)`,
      [viewer, parted],
    );
    // An active conversation with the host is no bar.
    await client.query(`INSERT INTO matches (id, user_lo, user_hi, source) VALUES (id_next(), least($1::bigint, $2::bigint), greatest($1::bigint, $2::bigint), 1)`, [viewer, friend]);
    const other = await person();
    expect((await ask(full, other)).outcome).toBe('requested');
    expect((await decide(full, friend, other, true)).outcome).toBe('accepted');
    await cancelSocialPlan(pool, cancelled, friend);
    await startAt(started, -1);
    expect((await ask(later, viewer)).outcome).toBe('requested');

    const search = (purpose: number | null = null) =>
      socialPlanCandidates(pool, {
        viewerId: viewer,
        res: 5,
        cells: [HOME_R5],
        center: { lat: HOME.lat, lng: HOME.lng },
        radiusM: 25_000,
        purpose,
        limit: 60,
      });
    const rows = await search();
    expect(rows.map((r) => r.id)).toEqual([soon, full, later]);
    expect(rows.map((r) => r.id)).not.toContain(own);
    expect(rows[0]).toMatchObject({ hostId: host, hostPurposes: 3, hostLine: 'Coffee?', purpose: 2, title: 'Friday hike', status: 1, myRequest: null });
    expect(rows[0]!.distanceM).toBeGreaterThan(0);
    expect(rows[0]!.hostDistanceM).toBe(rows[0]!.distanceM);
    expect(rows[1]).toMatchObject({ status: 2, going: 1, capacity: 1 });
    expect(rows[2]).toMatchObject({ myRequest: 1 });
    expect((await search(2)).map((r) => r.id)).toEqual([soon]);

    // The host leaving social mode takes the plans out; the viewer blocked by the host too.
    await client.query('UPDATE profiles SET mode_social = false WHERE user_id = $1', [host]);
    expect((await search()).map((r) => r.id)).toEqual([full]);
    await client.query('UPDATE profiles SET mode_social = true WHERE user_id = $1', [host]);
    await block(host, viewer);
    expect((await search()).map((r) => r.id)).toEqual([full]);

    // A test viewer sees test hosts only.
    const testViewer = await person({ test: true });
    const testRows = await socialPlanCandidates(pool, { viewerId: testViewer, res: 5, cells: [HOME_R5], center: { lat: HOME.lat, lng: HOME.lng }, radiusM: 25_000, purpose: null, limit: 60 });
    expect(testRows.map((r) => r.hostId)).toEqual([tester]);
  });

  it('cancels a plan, naming the guests going', async () => {
    const host = await person();
    const one = await person();
    const two = await person();
    const id = await plan(host);
    expect((await ask(id, one)).outcome).toBe('requested');
    expect((await ask(id, two)).outcome).toBe('requested');
    expect((await decide(id, host, one, true)).outcome).toBe('accepted');
    expect(await cancelSocialPlan(pool, id, one)).toEqual({ outcome: 'missing' });
    expect(await cancelSocialPlan(pool, id, host)).toEqual({ outcome: 'cancelled', guests: [one], startsAtMs: expect.any(Number) as number });
    expect(await cancelSocialPlan(pool, id, host)).toEqual({ outcome: 'unchanged' });
    expect(await cancelSocialPlan(pool, await nextId(), host)).toEqual({ outcome: 'missing' });
    expect(await ask(id, await person())).toEqual({ outcome: 'not_found' });
  });

  it('ends plans 6 h after their start and deletes them, with their requests, 30 days after the end', async () => {
    const host = await person();
    const guest = await person();
    const running = await plan(host);
    const over = await plan(host);
    const old = await plan(host);
    expect((await ask(old, guest)).outcome).toBe('requested');
    await startAt(over, -7);
    await client.query(
      `UPDATE social_plans SET created_at = now() - interval '32 days', starts_at = now() - interval '31 days' WHERE id = $1`,
      [old],
    );
    expect(await endSocialPlans(pool, 6, 100)).toBe(2);
    expect((await client.query('SELECT id::text, status FROM social_plans ORDER BY starts_at')).rows).toEqual([
      { id: old, status: 4 },
      { id: over, status: 4 },
      { id: running, status: 1 },
    ]);
    expect(await endSocialPlans(pool, 6, 100)).toBe(0);
    expect(await deleteSocialPlans(pool, 6, 30, 100)).toBe(1);
    expect(await scalar<number>('SELECT count(plan_id)::int AS v FROM social_plan_requests')).toBe(0);
    expect((await client.query('SELECT id::text FROM social_plans ORDER BY starts_at')).rows.map((r: { id: string }) => r.id)).toEqual([over, running]);
  });

  it('forgets a purged account’s plans and requests, giving their places back', async () => {
    const host = await person();
    const guest = await person();
    const kept = await plan(host, { capacity: 1 });
    const theirs = await plan(guest);
    expect((await ask(kept, guest)).outcome).toBe('requested');
    expect((await decide(kept, host, guest, true)).outcome).toBe('accepted');
    expect(await scalar<number>('SELECT status::int AS v FROM social_plans WHERE id = $1', [kept])).toBe(2);

    await client.query(`UPDATE users SET status = 7, deleted_at = now() - interval '400 days' WHERE id = $1`, [guest]);
    expect(await scalar<{ outcome: string }>('SELECT account_purge($1) AS v', [guest])).toMatchObject({ outcome: 'purged' });
    expect(await scalar<number>('SELECT count(id)::int AS v FROM social_plans WHERE id = $1', [theirs])).toBe(0);
    expect(await scalar<number>('SELECT count(plan_id)::int AS v FROM social_plan_requests WHERE user_id = $1', [guest])).toBe(0);
    expect((await client.query('SELECT status, going FROM social_plans WHERE id = $1', [kept])).rows[0]).toEqual({ status: 1, going: 0 });
  });

  it('reads a person’s plans for the panel and removes one with a kind-7 record', async () => {
    const host = await person();
    const one = await person();
    const two = await person();
    const id = await plan(host, { capacity: 3 });
    const older = await plan(host, { hours: 1 });
    expect((await ask(id, one)).outcome).toBe('requested');
    expect((await ask(id, two)).outcome).toBe('requested');
    expect((await decide(id, host, one, true)).outcome).toBe('accepted');

    const read = await adminUserSocial(pool, host);
    expect(read?.plans.map((p) => p.id)).toEqual([id, older]);
    expect(read?.plans[0]).toMatchObject({ purpose: 1, title: 'Friday hike', note: 'An easy trail.', capacity: 3, going: 1, status: 1, removeReason: null, pending: 1, requests: 2 });

    const actionId = await nextId();
    const removed = await adminRemoveSocialPlan(pool, { userId: host, planId: id, reasonCode: 2, reasonText: 'Offensive', actionId, adminId: null });
    expect(removed).toEqual({ outcome: 'removed', before: 1, guests: [one], startsAtMs: expect.any(Number) as number, actionId });
    expect((await client.query('SELECT kind, note, reason_code FROM moderation_actions WHERE id = $1', [actionId])).rows[0]).toEqual({ kind: 7, note: 'social_plan', reason_code: 2 });
    expect((await adminUserSocial(pool, host))?.plans[0]).toMatchObject({ id, status: 5, removeReason: 2 });
    expect(await adminRemoveSocialPlan(pool, { userId: host, planId: id, reasonCode: 2, reasonText: 'x', actionId: await nextId(), adminId: null })).toEqual({ outcome: 'unchanged' });
    expect(await adminRemoveSocialPlan(pool, { userId: one, planId: older, reasonCode: 2, reasonText: 'x', actionId: await nextId(), adminId: null })).toEqual({ outcome: 'missing' });
    expect(await adminRemoveSocialPlan(pool, { userId: '999999999', planId: older, reasonCode: 2, reasonText: 'x', actionId: await nextId(), adminId: null })).toEqual({
      outcome: 'missing_user',
    });
    expect(await ask(id, await person())).toEqual({ outcome: 'not_found' });
  });
});
