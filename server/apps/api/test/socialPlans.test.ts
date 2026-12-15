import {
  adminSocialPlanRemoveResultSchema,
  adminSocialSettingsSchema,
  adminSocialStatsSchema,
  adminUserSocialSchema,
  configSchema,
  realtimePayloads,
  socialMyPlansSchema,
  socialPlanAnswerSchema,
  socialPlanRequestsSchema,
  socialPlanSchema,
  socialPlansPageSchema,
  userChannel,
  type SocialPlan,
} from '@app/shared';
import { FakeRealtimePublisher, cellCentre, homeCell, utcDay } from '@app/shared/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, migratedDatabase, problemExt, row, rows, seedUser, setAppConfig, statements, type SeededUser, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, auditRows, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * Social plans against PostgreSQL and Valkey: the config switch, posting
 * and its refusals (the start, the text, the open plans a host may have),
 * the list the worker prepares read with each plan's live state, asking to
 * join (one push an hour per plan, the daily quota, withdrawing), the
 * host's answer (the conversation made once with source 5, or reused; full
 * at capacity), cancelling, the end 6 h after the start, the visibility
 * rule with the host, and the panel's settings, counts and removal.
 */

const HOUR = 3_600_000;
const DAY = 86_400_000;
const HOME = homeCell({ lat: 35.6892, lng: 51.389 });
const NEAR = homeCell({ lat: 35.72, lng: 51.42 });
const SETTINGS = {
  enabled: true,
  purposes: [
    { id: 1, enabled: true, label: { en: 'Sport', fa: 'ورزش', tr: 'Spor' } },
    { id: 2, enabled: true, label: { en: 'Coffee', fa: 'قهوه' } },
    { id: 3, enabled: false, label: { en: 'City walks' } },
  ],
  map: null,
  daily_waves: 50,
  list_radius_km: 25,
  plans: { enabled: true, max_open: 3, daily_requests: 20 },
};

describe.skipIf(!hasInfrastructure)('social plans', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  const jobs = new MemoryJobProducer();
  const realtime = new FakeRealtimePublisher();
  const rawIds: string[] = [];
  let chief: AdminSession;
  let marketing: AdminSession;
  let support: AdminSession;

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db, {}, { jobs, realtime });
    chief = await adminAs(h, 'superadmin');
    marketing = await adminAs(h, 'marketing');
    support = await adminAs(h, 'support');
    await setAppConfig(h, 'social.settings', SETTINGS);
  }, 120_000);
  afterAll(async () => {
    for (const id of rawIds) for (const body of h?.bodies ?? []) expect(body.includes(`"${id}"`), `raw id ${id} in a response`).toBe(false);
    await h?.close();
    await db?.drop();
  });
  beforeEach(() => {
    jobs.jobs.length = 0;
  });

  type Person = SeededUser & { version: number };

  /** An active person with a place and two approved photos, in social mode unless `social` is false. */
  async function person(options: { name: string; cell?: string; social?: boolean; purposes?: number; line?: string; hideDistance?: boolean }): Promise<Person> {
    const user = await seedUser(h, { name: options.name, gender: 1, interestedIn: 4, country: 'IR' });
    rawIds.push(user.id);
    const cell = options.cell ?? HOME;
    const centre = cellCentre(cell);
    const social = options.social !== false;
    await db.sql.query(`UPDATE profiles SET text_state = 2, about = 'Hello', mode_social = $2, hide_distance = $3 WHERE user_id = $1`, [
      user.id,
      social,
      options.hideDistance === true,
    ]);
    await db.sql.query(
      `INSERT INTO user_locations (user_id, home_h3, source, country, home_geo) VALUES ($1, $2, 1, 'IR', ST_SetSRID(ST_MakePoint($3, $4), 4326)::geography)`,
      [user.id, cell, centre.lng, centre.lat],
    );
    for (let position = 0; position < 2; position += 1) {
      await db.sql.query(
        `INSERT INTO photos (id, user_id, position, status, width, height, blurhash, blob_ver) VALUES ($1, $2, $3, 3, 1080, 1350, 'L6PZfSi_.AyE', 1)`,
        [h.app.ids.nextId(), user.id, position],
      );
    }
    if (social) {
      await db.sql.query(`INSERT INTO social_profiles (user_id, purposes, on_map, line) VALUES ($1, $2, true, $3)`, [user.id, options.purposes ?? 1, options.line ?? null]);
    }
    const { version } = await row<{ version: number }>(db, `SELECT version FROM profiles WHERE user_id = $1`, [user.id]);
    return { ...user, version };
  }

  const iso = (ms: number) => new Date(ms).toISOString();
  const post = (host: SeededUser, body: Record<string, unknown> = {}) =>
    call(h, '/v1/social/plans', {
      method: 'POST',
      token: host.token,
      body: { purpose: 1, title: 'Friday hike', note: 'An easy trail.', startsAt: iso(Date.now() + 2 * HOUR), capacity: 2, ...body },
    });
  const posted = async (host: SeededUser, body: Record<string, unknown> = {}): Promise<SocialPlan> => {
    const res = await post(host, body);
    expect(res.statusCode, res.body).toBe(201);
    return socialPlanAnswerSchema.parse(res.json()).plan;
  };
  const ask = (guest: SeededUser, planId: string, message?: string) =>
    call(h, `/v1/social/plans/${planId}/requests`, { method: 'POST', token: guest.token, body: message === undefined ? {} : { message } });
  const withdraw = (guest: SeededUser, planId: string) => call(h, `/v1/social/plans/${planId}/requests`, { method: 'DELETE', token: guest.token });
  const decide = (host: SeededUser, planId: string, guest: SeededUser, decision: 'accept' | 'decline') =>
    call(h, `/v1/social/plans/${planId}/requests/${guest.publicUid}`, { method: 'POST', token: host.token, body: { decision } });
  const cancel = (host: SeededUser, planId: string) => call(h, `/v1/social/plans/${planId}`, { method: 'DELETE', token: host.token });
  const mine = async (who: SeededUser) => {
    const res = await call(h, '/v1/social/plans/mine', { token: who.token });
    expect(res.statusCode, res.body).toBe(200);
    return socialMyPlansSchema.parse(res.json());
  };
  const requestsOf = (host: SeededUser, planId: string) => call(h, `/v1/social/plans/${planId}/requests`, { token: host.token });
  const pushesTo = (userId: string) => jobs.jobs.filter((j) => j.queue === 'push' && (j.data as { userId?: string }).userId === userId);
  const live = (planId: string) => h.redis.hgetall(h.app.keys.socialPlan(planId));
  const block = async (a: SeededUser, b: SeededUser) => {
    const [lo, hi] = BigInt(a.id) < BigInt(b.id) ? [a.id, b.id] : [b.id, a.id];
    await db.sql.query(`INSERT INTO blocks (user_lo, user_hi, blocked_by) VALUES ($1, $2, 1)`, [lo, hi]);
  };
  const as = (who: AdminSession, method: 'GET' | 'PUT' | 'POST', url: string, body?: unknown) => admin(h, url, body, { token: who.accessToken, method });
  /** Reads the own view once, so a count of statements is the route's own. */
  const warm = async (user: SeededUser) => expect((await call(h, '/v1/me', { token: user.token })).statusCode).toBe(200);
  const today = () => utcDay(Date.now());

  // ─── The config document ───

  it('carries the plans switch in the config document, true only with social mode on', async () => {
    const on = configSchema.parse((await call(h, '/v1/config?store=bazaar&locale=en')).json());
    expect(on.social.plans).toBe(true);
    await setAppConfig(h, 'social.settings', { ...SETTINGS, plans: { ...SETTINGS.plans, enabled: false } });
    expect(configSchema.parse((await call(h, '/v1/config?store=bazaar&locale=en')).json()).social.plans).toBe(false);
    await setAppConfig(h, 'social.settings', { ...SETTINGS, enabled: false });
    expect(configSchema.parse((await call(h, '/v1/config?store=bazaar&locale=en')).json()).social).toMatchObject({ enabled: false, plans: false });
    await setAppConfig(h, 'social.settings', SETTINGS);
  });

  // ─── Posting ───

  it('posts a plan in the host’s cell, shown like a card, and refuses what it cannot keep', async () => {
    const hana = await person({ name: 'Hana', purposes: 1 | 2, line: 'Weekend hikes.' });
    const startsAt = iso(Date.now() + 3 * HOUR);
    await warm(hana);
    const res = await post(hana, { title: '  Friday hike  ', note: ' An easy trail.\nBring water. ', startsAt, capacity: 4 });
    expect(res.statusCode, res.body).toBe(201);
    expect(statements(res)).toBeLessThanOrEqual(2);
    const plan = socialPlanAnswerSchema.parse(res.json()).plan;
    socialPlanSchema.strict().parse(plan);
    expect(plan).toMatchObject({
      purpose: 1,
      title: 'Friday hike',
      note: 'An easy trail.\nBring water.',
      startsAt,
      capacity: 4,
      going: 0,
      status: 'open',
      mine: true,
      pending: 0,
      distance: { km: 2, lessThan: true },
      host: { id: hana.publicUid, name: 'Hana', purposes: [1, 2], line: 'Weekend hikes.' },
    });
    expect(plan.myRequest).toBeUndefined();
    expect(await row(db, `SELECT host_id::text, status, going, capacity, purpose, h3_r7 = $2 AS in_cell FROM social_plans WHERE id = $1`, [plan.id, HOME])).toEqual({
      host_id: hana.id,
      status: 1,
      going: 0,
      capacity: 4,
      purpose: 1,
      in_cell: true,
    });
    expect(await live(plan.id)).toEqual({ s: '1', g: '0' });
    expect(Number(await h.redis.get(h.app.keys.socialDay('plans', today())))).toBeGreaterThanOrEqual(1);
    expect((await mine(hana)).hosting.map((p) => p.id)).toEqual([plan.id]);

    const refused = async (body: Record<string, unknown>, status: number, code: string) => {
      const out = await post(hana, body);
      expect(out.statusCode, JSON.stringify(body)).toBe(status);
      expect(out.json()).toMatchObject({ code });
    };
    await refused({ purpose: 3 }, 422, 'field_invalid');
    await refused({ startsAt: iso(Date.now() + 10 * 60_000) }, 422, 'field_invalid');
    await refused({ startsAt: iso(Date.now() + 15 * DAY) }, 422, 'field_invalid');
    await refused({ title: 'Two\nlines' }, 400, 'validation_failed');
    await refused({ title: 'Bell\u0007' }, 422, 'field_invalid');
    await refused({ note: 'Odd\u2028break' }, 422, 'field_invalid');
    await refused({ capacity: 11 }, 400, 'validation_failed');
    await refused({ capacity: 0 }, 400, 'validation_failed');
    await refused({ title: 'x'.repeat(61) }, 400, 'validation_failed');
    await db.sql.query(`INSERT INTO banned_terms (term, match_kind, severity, scope) VALUES ('scamlink', 1, 3, 2)`);
    await setAppConfig(h, 'social.settings', SETTINGS);
    await refused({ note: 'visit scamlink now' }, 422, 'line_rejected');
    await refused({ title: 'scamlink hike' }, 422, 'line_rejected');
    // A link or a contact in the title or the note: refused with the reason and the field named.
    const contacts: [field: 'title' | 'note', text: string][] = [
      ['title', 'Hike, see hike.example.com'],
      ['title', 'Call 0912 345 6789'],
      ['note', 'Write to hana@example.org first.'],
      ['note', 'Details at https://example.org/hike'],
    ];
    for (const [field, text] of contacts) {
      const res = await post(hana, { [field]: text });
      expect(res.statusCode, text).toBe(422);
      expect(problemExt('line_rejected', res.json()), text).toMatchObject({ reason: 'contact', errors: [{ pointer: `/${field}`, code: 'contact' }] });
    }
    expect(await rows(db, `SELECT 1 FROM social_plans WHERE host_id = $1`, [hana.id])).toHaveLength(1);

    const off = await person({ name: 'Omid', social: false });
    expect((await post(off)).json()).toMatchObject({ code: 'social_off' });
    await setAppConfig(h, 'social.settings', { ...SETTINGS, plans: { ...SETTINGS.plans, enabled: false } });
    const closed = await post(hana);
    expect(closed.statusCode).toBe(409);
    expect(closed.json()).toMatchObject({ code: 'social_disabled' });
    await setAppConfig(h, 'social.settings', SETTINGS);
    expect((await call(h, '/v1/social/plans/mine')).statusCode).toBe(401);
  });

  it('keeps a host to the open plans the setting allows, until the soonest one ends', async () => {
    await setAppConfig(h, 'social.settings', { ...SETTINGS, plans: { ...SETTINGS.plans, max_open: 2 } });
    const host = await person({ name: 'Ilya' });
    const soonest = Date.now() + HOUR;
    await posted(host, { startsAt: iso(soonest) });
    const second = await posted(host, { startsAt: iso(Date.now() + 5 * HOUR) });
    const over = await post(host);
    expect(over.statusCode).toBe(429);
    const ext = problemExt('quota_exceeded', over.json());
    expect(ext).toMatchObject({ feature: 'social_plans', canBuy: false });
    expect(Math.abs(Date.parse(ext['resetsAt'] as string) - (soonest + 6 * HOUR))).toBeLessThan(1_000);
    // A cancelled plan frees its place.
    expect((await cancel(host, second.id)).statusCode).toBe(204);
    expect((await post(host)).statusCode).toBe(201);
    await setAppConfig(h, 'social.settings', SETTINGS);
  });

  // ─── The list ───

  it('asks the worker for a list while there is none and checks the purpose', async () => {
    const viewer = await person({ name: 'Vic' });
    const first = await call(h, '/v1/social/plans', { token: viewer.token });
    expect(first.statusCode, first.body).toBe(200);
    expect(socialPlansPageSchema.parse(first.json())).toEqual({ plans: [], building: true });
    expect(jobs.jobs).toHaveLength(1);
    expect(jobs.jobs[0]).toMatchObject({ queue: 'deck', name: 'social', data: { userId: viewer.id, plans: true } });
    expect(jobs.jobs[0]!.id).toMatch(new RegExp(`^social\\.${viewer.id}\\.plans\\.0\\.[0-9]+$`));
    await call(h, '/v1/social/plans?purpose=2', { token: viewer.token });
    expect(jobs.jobs[1]).toMatchObject({ queue: 'deck', name: 'social', data: { userId: viewer.id, plans: true, purpose: 2 } });
    expect(jobs.jobs[1]!.id).toMatch(new RegExp(`^social\\.${viewer.id}\\.plans\\.2\\.[0-9]+$`));

    for (const query of ['purpose=3', 'purpose=9']) {
      const res = await call(h, `/v1/social/plans?${query}`, { token: viewer.token });
      expect(res.statusCode, query).toBe(422);
      expect(res.json()).toMatchObject({ code: 'field_invalid' });
    }
    expect((await call(h, '/v1/social/plans?purpose=16', { token: viewer.token })).statusCode).toBe(400);
    const off = await person({ name: 'Ola', social: false });
    expect((await call(h, '/v1/social/plans', { token: off.token })).json()).toMatchObject({ code: 'social_off' });
  });

  it('pages through the prepared list with each plan’s live state, leaving out hosts hidden, blocked or gone since', async () => {
    const viewer = await person({ name: 'Vera' });
    const ada = await person({ name: 'Ada', cell: NEAR, purposes: 3, line: 'Coffee after work?' });
    const bea = await person({ name: 'Bea', cell: NEAR, hideDistance: true });
    const gone = await person({ name: 'Gone', cell: NEAR });
    const blk = await person({ name: 'Blok', cell: NEAR });
    const a1 = await posted(ada, { purpose: 2, startsAt: iso(Date.now() + HOUR) });
    const g1 = await posted(gone, { startsAt: iso(Date.now() + 2 * HOUR) });
    const k1 = await posted(blk, { startsAt: iso(Date.now() + 2 * HOUR) });
    const b1 = await posted(bea, { startsAt: iso(Date.now() + 3 * HOUR), note: undefined });
    const a2 = await posted(ada, { startsAt: iso(Date.now() + 4 * HOUR) });
    expect((await ask(viewer, a1.id)).statusCode).toBe(200);
    expect((await cancel(ada, a2.id)).statusCode).toBe(204);
    await h.redis.zadd(h.app.keys.accountsHidden(), Date.now(), gone.id);
    await block(viewer, blk);
    await h.redis.set(h.app.keys.likesBlocked(viewer.id, blk.id), '1');

    const entry = (plan: SocialPlan, host: Person, extra: { hk?: number | null; k?: number | null; hp?: number; hl?: string | null } = {}) => ({
      i: plan.id,
      h: host.id,
      v: host.version,
      hk: extra.hk === undefined ? 4.2 : extra.hk,
      hp: extra.hp ?? 1,
      hl: extra.hl ?? null,
      p: plan.purpose,
      t: plan.title,
      n: plan.note ?? null,
      s: Date.parse(plan.startsAt),
      c: null,
      k: extra.k === undefined ? 4.2 : extra.k,
      cap: plan.capacity,
      g: 0,
      st: 1,
      r: 0,
    });
    const builtAt = Date.now();
    const entries = [
      entry(a1, ada, { hp: 3, hl: 'Coffee after work?' }),
      entry(g1, gone),
      entry(k1, blk),
      entry(b1, bea, { hk: null, k: null }),
      entry(a2, ada, { hp: 3 }),
    ];
    await h.app.cache.set(h.app.keys.socialList(viewer.id, 'plans:all'), JSON.stringify({ b: builtAt, e: entries }), 'EX', 600);

    const cold = await call(h, '/v1/social/plans?limit=2', { token: viewer.token });
    expect(cold.statusCode, cold.body).toBe(200);
    const first = socialPlansPageSchema.parse(cold.json());
    for (const plan of first.plans) socialPlanSchema.strict().parse(plan);
    expect(first.plans.map((p) => p.id)).toEqual([a1.id, b1.id]);
    expect(first.plans[0]).toMatchObject({
      purpose: 2,
      title: 'Friday hike',
      status: 'open',
      myRequest: 'pending',
      distance: { km: 4 },
      host: { id: ada.publicUid, name: 'Ada', purposes: [1, 2], line: 'Coffee after work?', distance: { km: 4 } },
    });
    expect(first.plans[0]!.mine).toBeUndefined();
    // Bea hides her distance: neither hers nor the plan's.
    expect(first.plans[1]!.distance).toBeUndefined();
    expect(first.plans[1]!.host.distance).toBeUndefined();
    expect(first.plans[1]!.note).toBeUndefined();
    expect(first.nextCursor).toBeDefined();
    const again = await call(h, '/v1/social/plans?limit=2', { token: viewer.token });
    expect(statements(again)).toBe(0);
    expect(jobs.jobs.filter((j) => j.queue === 'deck')).toEqual([]);

    // The cancelled plan is left out by its live state.
    const second = socialPlansPageSchema.parse((await call(h, `/v1/social/plans?limit=2&cursor=${first.nextCursor}`, { token: viewer.token })).json());
    expect(second.plans).toEqual([]);
    expect(second.nextCursor).toBeUndefined();
    expect((await call(h, '/v1/social/plans?cursor=bad!', { token: viewer.token })).statusCode).toBe(400);

    // A plan filled since the list was built reads full; one withdrawn from reads no request.
    expect((await withdraw(viewer, a1.id)).statusCode).toBe(204);
    await h.redis.hset(h.app.keys.socialPlan(a1.id), { s: '2', g: '2' });
    const now = socialPlansPageSchema.parse((await call(h, '/v1/social/plans?limit=1', { token: viewer.token })).json());
    expect(now.plans[0]).toMatchObject({ id: a1.id, status: 'full', going: 2 });
    expect(now.plans[0]!.myRequest).toBeUndefined();

    // A viewer hiding their own distance sees none.
    const shy = await person({ name: 'Shy', hideDistance: true });
    await h.app.cache.set(h.app.keys.socialList(shy.id, 'plans:all'), JSON.stringify({ b: builtAt, e: entries }), 'EX', 600);
    const shown = socialPlansPageSchema.parse((await call(h, '/v1/social/plans', { token: shy.token })).json());
    expect(shown.plans.length).toBeGreaterThan(0);
    for (const plan of shown.plans) {
      expect(plan.distance).toBeUndefined();
      expect(plan.host.distance).toBeUndefined();
    }
  });

  // ─── Asking to join ───

  it('asks to join with one push an hour per plan, lists the requests to the host, withdraws and asks again', async () => {
    const host = await person({ name: 'Hadi' });
    const g1 = await person({ name: 'Gita', cell: NEAR, purposes: 2, line: 'New in town.' });
    const g2 = await person({ name: 'Goli', cell: NEAR });
    const plan = await posted(host);
    jobs.jobs.length = 0;

    await warm(g1);
    const asked = await ask(g1, plan.id, '  Count me in  ');
    expect(asked.statusCode, asked.body).toBe(200);
    expect(statements(asked)).toBe(1);
    expect(asked.json()).toEqual({ status: 'pending' });
    expect(pushesTo(host.id)).toHaveLength(1);
    expect(pushesTo(host.id)[0]).toMatchObject({ name: 'send', data: { type: 'social', userId: host.id, kind: 'plan_request', planId: plan.id } });
    expect(pushesTo(host.id)[0]!.id).toMatch(new RegExp(`^send\\.social\\.plan\\.${plan.id}\\.[0-9]+$`));
    expect(await live(plan.id)).toMatchObject({ [`r:${g1.id}`]: '1' });
    expect(Number(await h.redis.get(h.app.keys.socialDay('plan_requests', today())))).toBeGreaterThanOrEqual(1);

    const twice = await ask(g1, plan.id);
    expect(twice.statusCode).toBe(409);
    expect(twice.json()).toMatchObject({ code: 'already_requested' });
    // A join message with a contact: refused before anything is kept.
    const contact = await ask(g2, plan.id, 'Text me first: 0912 345 6789');
    expect(contact.statusCode).toBe(422);
    expect(problemExt('line_rejected', contact.json())).toMatchObject({ reason: 'contact', errors: [{ pointer: '/message', code: 'contact' }] });
    expect(await live(plan.id)).not.toHaveProperty(`r:${g2.id}`);
    expect((await ask(g2, plan.id)).statusCode).toBe(200);
    // Still one push within the hour.
    expect(pushesTo(host.id)).toHaveLength(1);
    expect((await ask(host, plan.id)).statusCode).toBe(404);
    expect((await ask(g1, String(h.app.ids.nextId()))).statusCode).toBe(404);
    expect((await ask(g1, plan.id, 'x'.repeat(201))).statusCode).toBe(400);
    expect((await ask(g1, plan.id, 'Ring\u0007')).json()).toMatchObject({ code: 'field_invalid' });

    const read = await requestsOf(host, plan.id);
    expect(read.statusCode, read.body).toBe(200);
    expect(statements(read)).toBeLessThanOrEqual(2);
    const list = socialPlanRequestsSchema.parse(read.json());
    expect(list.requests.map((r) => [r.user.id, r.status, r.message])).toEqual([
      [g2.publicUid, 'pending', undefined],
      [g1.publicUid, 'pending', 'Count me in'],
    ]);
    expect(list.requests[1]!.user).toMatchObject({ name: 'Gita', purposes: [2], line: 'New in town.' });
    expect(list.requests[1]!.user.distance?.km).toBeGreaterThan(2);
    expect((await requestsOf(g1, plan.id)).statusCode).toBe(404);
    expect((await requestsOf(host, String(h.app.ids.nextId()))).statusCode).toBe(404);
    expect((await mine(host)).hosting.find((p) => p.id === plan.id)).toMatchObject({ pending: 2, going: 0 });
    expect((await mine(g1)).joined.map((p) => [p.id, p.myRequest, p.mine])).toEqual([[plan.id, 'pending', undefined]]);

    expect((await withdraw(g2, plan.id)).statusCode).toBe(204);
    expect(await live(plan.id)).toMatchObject({ [`r:${g2.id}`]: '4' });
    expect(socialPlanRequestsSchema.parse((await requestsOf(host, plan.id)).json()).requests.map((r) => r.user.id)).toEqual([g1.publicUid]);
    expect((await mine(g2)).joined).toEqual([]);
    expect((await withdraw(g2, plan.id)).statusCode).toBe(204);
    expect((await ask(g2, plan.id, 'Me again')).statusCode).toBe(200);
    expect(socialPlanRequestsSchema.parse((await requestsOf(host, plan.id)).json()).requests[0]).toMatchObject({ user: { id: g2.publicUid }, message: 'Me again' });
  });

  it('counts requests to join a day against the setting, a refused one given back', async () => {
    await setAppConfig(h, 'social.settings', { ...SETTINGS, plans: { ...SETTINGS.plans, daily_requests: 2 } });
    const host = await person({ name: 'Kian' });
    const guest = await person({ name: 'Lale' });
    const plans = [await posted(host), await posted(host), await posted(host)];
    expect((await ask(guest, plans[0]!.id)).statusCode).toBe(200);
    expect((await ask(guest, plans[0]!.id)).statusCode).toBe(409);
    expect((await ask(guest, String(h.app.ids.nextId()))).statusCode).toBe(404);
    expect((await ask(guest, plans[1]!.id)).statusCode).toBe(200);
    const over = await ask(guest, plans[2]!.id);
    expect(over.statusCode).toBe(429);
    const ext = problemExt('quota_exceeded', over.json());
    expect(ext).toMatchObject({ feature: 'social_plan_requests', canBuy: false });
    expect(Date.parse(ext['resetsAt'] as string)).toBe(Date.parse(`${new Date(Date.now() + DAY).toISOString().slice(0, 10)}T00:00:00Z`));
    await setAppConfig(h, 'social.settings', SETTINGS);
  });

  // ─── The host's answer ───

  it('accepts a request once: the conversation (source 5) announced to both, the guest pushed, full at capacity', async () => {
    const host = await person({ name: 'Mina' });
    const g1 = await person({ name: 'Nima', cell: NEAR });
    const g2 = await person({ name: 'Ora', cell: NEAR });
    const g3 = await person({ name: 'Pari', cell: NEAR });
    const plan = await posted(host, { capacity: 1 });
    expect((await ask(g1, plan.id)).statusCode).toBe(200);
    expect((await ask(g2, plan.id)).statusCode).toBe(200);
    jobs.jobs.length = 0;

    await warm(host);
    const accepted = await decide(host, plan.id, g1, 'accept');
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect(statements(accepted)).toBe(1);
    const { conversationId } = accepted.json<{ chat: { conversationId: string } }>().chat;
    expect(await row(db, `SELECT source, state FROM matches WHERE id = $1`, [conversationId])).toEqual({ source: 5, state: 1 });
    for (const [viewer, peer] of [
      [host, g1],
      [g1, host],
    ] as const) {
      const events = realtime.on(userChannel(viewer.publicUid)).filter((e) => e.t === 'conversation');
      expect(events).toHaveLength(1);
      const payload = realtimePayloads.conversation.parse(events[0]!.d);
      expect(payload).toMatchObject({ reason: 'matched', conversation: { id: conversationId, source: 'social', peer: { id: peer.publicUid } } });
    }
    // The guest is told by the plan's push, not the match push.
    expect(jobs.jobs.filter((j) => j.id.startsWith('send.match.'))).toEqual([]);
    expect(pushesTo(g1.id).map((j) => [j.id, j.data])).toEqual([
      [`send.social.accepted.${plan.id}.${g1.id}`, { type: 'social', userId: g1.id, kind: 'plan_accepted', planId: plan.id }],
    ]);
    expect(await row(db, `SELECT status, going FROM social_plans WHERE id = $1`, [plan.id])).toEqual({ status: 2, going: 1 });
    expect(await live(plan.id)).toMatchObject({ s: '2', g: '1', [`r:${g1.id}`]: '2' });
    expect(Number(await h.redis.get(h.app.keys.socialDay('plan_accepted', today())))).toBeGreaterThanOrEqual(1);

    // Again: the same conversation, nothing announced twice.
    expect((await decide(host, plan.id, g1, 'accept')).json()).toEqual({ chat: { conversationId } });
    expect(realtime.on(userChannel(g1.publicUid)).filter((e) => e.t === 'conversation')).toHaveLength(1);
    expect(pushesTo(g1.id)).toHaveLength(1);

    const full = await ask(g3, plan.id);
    expect(full.statusCode).toBe(409);
    expect(full.json()).toMatchObject({ code: 'plan_full' });
    expect((await decide(host, plan.id, g2, 'accept')).json()).toMatchObject({ code: 'plan_full' });

    const declined = await decide(host, plan.id, g2, 'decline');
    expect(declined.statusCode, declined.body).toBe(200);
    expect(declined.json()).toEqual({});
    expect(pushesTo(g2.id)).toEqual([]);
    expect(await live(plan.id)).toMatchObject({ [`r:${g2.id}`]: '3' });
    expect((await decide(host, plan.id, g2, 'decline')).statusCode).toBe(200);
    expect((await decide(host, plan.id, g2, 'accept')).json()).toMatchObject({ code: 'conflict' });
    expect((await decide(host, plan.id, g1, 'decline')).json()).toMatchObject({ code: 'conflict' });
    expect((await withdraw(g1, plan.id)).json()).toMatchObject({ code: 'conflict' });
    expect((await decide(g1, plan.id, g2, 'accept')).statusCode).toBe(404);
    expect((await decide(host, plan.id, g3, 'accept')).statusCode).toBe(404);
    expect((await decide(host, plan.id, host, 'accept')).statusCode).toBe(404);

    expect((await mine(host)).hosting.find((p) => p.id === plan.id)).toMatchObject({ status: 'full', going: 1, pending: 0, mine: true });
    expect((await mine(g1)).joined.find((p) => p.id === plan.id)).toMatchObject({ status: 'full', myRequest: 'accepted' });
    expect((await mine(g2)).joined.find((p) => p.id === plan.id)).toMatchObject({ myRequest: 'declined' });
    const answers = socialPlanRequestsSchema.parse((await requestsOf(host, plan.id)).json()).requests;
    expect(answers.map((r) => [r.user.id, r.status]).sort()).toEqual(
      [
        [g1.publicUid, 'accepted'],
        [g2.publicUid, 'declined'],
      ].sort(),
    );
  });

  it('reuses the conversation two waves opened', async () => {
    const host = await person({ name: 'Reza' });
    const guest = await person({ name: 'Sara', cell: NEAR });
    const wave = (from: SeededUser, to: SeededUser) => call(h, '/v1/social/waves', { method: 'POST', token: from.token, body: { to: to.publicUid } });
    expect((await wave(host, guest)).statusCode).toBe(200);
    const { conversationId } = (await wave(guest, host)).json<{ chat: { conversationId: string } }>().chat;
    const plan = await posted(host);
    expect((await ask(guest, plan.id)).statusCode).toBe(200);
    const accepted = await decide(host, plan.id, guest, 'accept');
    expect(accepted.json()).toEqual({ chat: { conversationId } });
    const [lo, hi] = BigInt(host.id) < BigInt(guest.id) ? [host.id, guest.id] : [guest.id, host.id];
    expect(await rows(db, `SELECT id FROM matches WHERE user_lo = $1 AND user_hi = $2`, [lo, hi])).toHaveLength(1);
    expect(realtime.on(userChannel(guest.publicUid)).filter((e) => e.t === 'conversation')).toHaveLength(1);
    expect(await row(db, `SELECT going FROM social_plans WHERE id = $1`, [plan.id])).toEqual({ going: 1 });
  });

  it('keeps a plan from people the host cannot see, or who cannot see the host, both ways', async () => {
    const host = await person({ name: 'Tara' });
    const guest = await person({ name: 'Umid', cell: NEAR });
    const other = await person({ name: 'Vali', cell: NEAR });
    const plan = await posted(host);
    expect((await ask(guest, plan.id)).statusCode).toBe(200);
    await block(guest, host);
    expect(socialPlanRequestsSchema.parse((await requestsOf(host, plan.id)).json()).requests).toEqual([]);
    expect((await decide(host, plan.id, guest, 'accept')).statusCode).toBe(404);
    expect((await mine(host)).hosting.find((p) => p.id === plan.id)).toMatchObject({ pending: 0 });
    expect((await mine(guest)).joined).toEqual([]);
    await withdraw(guest, plan.id);
    expect((await ask(guest, plan.id)).statusCode).toBe(404);

    // A host out of social mode has no plan to ask for.
    await db.sql.query(`UPDATE profiles SET mode_social = false WHERE user_id = $1`, [host.id]);
    expect((await ask(other, plan.id)).statusCode).toBe(404);
    await db.sql.query(`UPDATE profiles SET mode_social = true WHERE user_id = $1`, [host.id]);
    // No body at all asks without a message.
    const bare = await call(h, `/v1/social/plans/${plan.id}/requests`, { method: 'POST', token: other.token });
    expect(bare.statusCode, bare.body).toBe(200);
    expect(socialPlanRequestsSchema.parse((await requestsOf(host, plan.id)).json()).requests.map((r) => [r.user.id, r.message])).toEqual([[other.publicUid, undefined]]);
  });

  // ─── Cancelling and ending ───

  it('cancels a plan: the guests going told, pending requests ended silently', async () => {
    const host = await person({ name: 'Yas' });
    const g1 = await person({ name: 'Zal', cell: NEAR });
    const g2 = await person({ name: 'Ayla', cell: NEAR });
    const plan = await posted(host);
    expect((await ask(g1, plan.id)).statusCode).toBe(200);
    expect((await ask(g2, plan.id)).statusCode).toBe(200);
    expect((await decide(host, plan.id, g1, 'accept')).statusCode).toBe(200);
    jobs.jobs.length = 0;

    expect((await cancel(g1, plan.id)).statusCode).toBe(404);
    const res = await cancel(host, plan.id);
    expect(res.statusCode, res.body).toBe(204);
    expect(pushesTo(g1.id).map((j) => [j.id, j.data])).toEqual([
      [`send.social.cancelled.${plan.id}.${g1.id}`, { type: 'social', userId: g1.id, kind: 'plan_cancelled', planId: plan.id }],
    ]);
    expect(pushesTo(g2.id)).toEqual([]);
    expect(await live(plan.id)).toMatchObject({ s: '3' });
    expect((await mine(host)).hosting.find((p) => p.id === plan.id)).toMatchObject({ status: 'cancelled' });
    expect((await mine(g1)).joined.find((p) => p.id === plan.id)).toMatchObject({ status: 'cancelled', myRequest: 'accepted' });
    expect((await ask(await person({ name: 'Late' }), plan.id)).statusCode).toBe(404);
    expect((await cancel(host, plan.id)).statusCode).toBe(204);
    expect(pushesTo(g1.id)).toHaveLength(1);
    expect((await cancel(host, String(h.app.ids.nextId()))).statusCode).toBe(404);
  });

  it('ends a plan 6 h after its start: asked to join until then, gone from the own plans after', async () => {
    const host = await person({ name: 'Bora' });
    const guest = await person({ name: 'Cana', cell: NEAR });
    const started = await posted(host);
    const ended = await posted(host);
    await db.sql.query(`UPDATE social_plans SET created_at = now() - interval '3 hours', starts_at = now() - interval '1 hour' WHERE id = $1`, [started.id]);
    await db.sql.query(`UPDATE social_plans SET created_at = now() - interval '9 hours', starts_at = now() - interval '7 hours' WHERE id = $1`, [ended.id]);
    expect((await ask(guest, started.id)).statusCode).toBe(200);
    expect((await ask(guest, ended.id)).statusCode).toBe(404);
    const own = await mine(host);
    expect(own.hosting.map((p) => p.id)).toEqual([started.id]);
    expect(own.hosting[0]!.status).toBe('open');
    expect((await mine(guest)).joined.map((p) => p.id)).toEqual([started.id]);
    expect((await cancel(host, ended.id)).statusCode).toBe(204);
    expect(await row(db, `SELECT status FROM social_plans WHERE id = $1`, [ended.id])).toEqual({ status: 1 });
  });

  // ─── The panel ───

  it('reads and saves the plans settings, keeping them when a save leaves them out', async () => {
    const read = adminSocialSettingsSchema.parse((await as(marketing, 'GET', '/v1/admin/social/settings')).json());
    expect(read.plans).toEqual({ enabled: true, maxOpen: 3, dailyRequests: 20 });
    const { version, ...fields } = read;
    const saved = await as(marketing, 'PUT', '/v1/admin/social/settings', { ...fields, baseVersion: version, plans: { enabled: false, maxOpen: 5, dailyRequests: 40 } });
    expect(saved.statusCode, saved.body).toBe(200);
    const after = adminSocialSettingsSchema.parse(saved.json());
    expect(after.plans).toEqual({ enabled: false, maxOpen: 5, dailyRequests: 40 });
    expect((await row<{ value: { plans: unknown } }>(db, `SELECT value FROM app_config WHERE key = 'social.settings'`)).value.plans).toEqual({
      enabled: false,
      max_open: 5,
      daily_requests: 40,
    });
    const { plans: _plans, version: next, ...rest } = after;
    const kept = await as(marketing, 'PUT', '/v1/admin/social/settings', { ...rest, baseVersion: next, dailyWaves: 40 });
    expect(kept.statusCode, kept.body).toBe(200);
    expect(adminSocialSettingsSchema.parse(kept.json()).plans).toEqual({ enabled: false, maxOpen: 5, dailyRequests: 40 });
    const latest = adminSocialSettingsSchema.parse(kept.json());
    for (const plans of [
      { enabled: true, maxOpen: 21, dailyRequests: 20 },
      { enabled: true, maxOpen: 0, dailyRequests: 20 },
      { enabled: true, maxOpen: 3, dailyRequests: 501 },
    ]) {
      const res = await as(marketing, 'PUT', '/v1/admin/social/settings', { ...rest, baseVersion: latest.version, plans });
      expect(res.statusCode, JSON.stringify(plans)).toBe(400);
    }
    await setAppConfig(h, 'social.settings', SETTINGS);
  });

  it('counts plans, requests and acceptances a day', async () => {
    const day = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - DAY).toISOString().slice(0, 10);
    const compact = (d: string) => d.replaceAll('-', '');
    await h.redis.set(h.app.keys.socialDay('plans', compact(yesterday)), '4');
    await h.redis.set(h.app.keys.socialDay('plan_requests', compact(yesterday)), '9');
    await h.redis.set(h.app.keys.socialDay('plan_accepted', compact(yesterday)), '2');
    const res = await as(marketing, 'GET', `/v1/admin/social/stats?from=${yesterday}&to=${day}`);
    expect(res.statusCode, res.body).toBe(200);
    const stats = adminSocialStatsSchema.parse(res.json());
    expect(stats.days[0]).toMatchObject({ day: yesterday, plans: 4, requests: 9, accepted: 2 });
    expect(stats.totals.plans).toBe(stats.days.reduce((sum, d) => sum + d.plans, 0));
    expect(stats.totals.requests).toBe(stats.days.reduce((sum, d) => sum + d.requests, 0));
    expect(stats.totals.accepted).toBe(stats.days.reduce((sum, d) => sum + d.accepted, 0));
  });

  it('shows a person’s plans and removes one with the reason, the host told why and the guests that it is cancelled', async () => {
    const host = await person({ name: 'Dena' });
    const g1 = await person({ name: 'Emre', cell: NEAR });
    const g2 = await person({ name: 'Fara', cell: NEAR });
    const plan = await posted(host, { title: 'Picnic by the lake', note: 'Bring snacks.', capacity: 3 });
    expect((await ask(g1, plan.id)).statusCode).toBe(200);
    expect((await ask(g2, plan.id)).statusCode).toBe(200);
    expect((await decide(host, plan.id, g1, 'accept')).statusCode).toBe(200);

    const read = await as(support, 'GET', `/v1/admin/users/${host.publicUid}/social`);
    expect(read.statusCode, read.body).toBe(200);
    expect(adminUserSocialSchema.parse(read.json()).plans).toEqual([
      {
        id: plan.id,
        purpose: 1,
        title: 'Picnic by the lake',
        note: 'Bring snacks.',
        startsAt: plan.startsAt,
        createdAt: expect.any(String) as string,
        capacity: 3,
        going: 1,
        status: 'open',
        pending: 1,
        requests: 2,
      },
    ]);
    jobs.jobs.length = 0;

    const remove = (who: AdminSession, user: SeededUser, planId: string) =>
      as(who, 'POST', `/v1/admin/users/${user.publicUid}/social/plans/${planId}/remove`, { reason: 'offensive' });
    expect((await remove(support, host, plan.id)).statusCode).toBe(403);
    expect((await remove(chief, g1, plan.id)).statusCode).toBe(404);
    const removed = await remove(chief, host, plan.id);
    expect(removed.statusCode, removed.body).toBe(200);
    expect(adminSocialPlanRemoveResultSchema.parse(removed.json())).toMatchObject({
      social: { plans: [{ id: plan.id, status: 'removed', removeReason: 'offensive', going: 1 }] },
      sideEffects: 'done',
    });
    const audit = await auditRows(db, { action: 'social.plan_remove', targetId: host.id });
    expect(audit).toHaveLength(1);
    expect(audit[0]!.detail).toMatchObject({ planId: plan.id, before: { status: 'open' }, reason: 'offensive' });
    expect(JSON.stringify(audit[0]!.detail)).not.toContain('Picnic');
    expect(await row(db, `SELECT kind, note FROM moderation_actions WHERE user_id = $1 ORDER BY id DESC LIMIT 1`, [host.id])).toEqual({ kind: 7, note: 'social_plan' });
    expect(await row(db, `SELECT status, remove_reason FROM social_plans WHERE id = $1`, [plan.id])).toEqual({ status: 5, remove_reason: 2 });
    expect(await live(plan.id)).toMatchObject({ s: '5' });

    const told = pushesTo(host.id);
    expect(told).toHaveLength(1);
    expect(told[0]!.id).toBe(`send.social.removed.${plan.id}`);
    expect(told[0]!.data).toMatchObject({ type: 'social', userId: host.id, kind: 'plan_cancelled', planId: plan.id });
    const reason = (told[0]!.data as { reason: Record<string, string> }).reason;
    expect(Object.keys(reason).sort()).toEqual(['en', 'fa', 'tr']);
    for (const text of Object.values(reason)) expect(text.length).toBeGreaterThan(0);
    expect(pushesTo(g1.id).map((j) => [j.id, j.data])).toEqual([
      [`send.social.cancelled.${plan.id}.${g1.id}`, { type: 'social', userId: g1.id, kind: 'plan_cancelled', planId: plan.id }],
    ]);
    expect(pushesTo(g2.id)).toEqual([]);
    expect((await mine(host)).hosting.find((p) => p.id === plan.id)).toMatchObject({ status: 'cancelled' });
    expect((await ask(await person({ name: 'Gale' }), plan.id)).statusCode).toBe(404);

    // Again: nothing to remove, nothing audited or pushed.
    expect((await remove(chief, host, plan.id)).statusCode).toBe(200);
    expect(await auditRows(db, { action: 'social.plan_remove', targetId: host.id })).toHaveLength(1);
    expect(pushesTo(host.id)).toHaveLength(1);
    expect((await remove(chief, host, String(h.app.ids.nextId()))).statusCode).toBe(404);
    expect((await as(chief, 'POST', `/v1/admin/users/${host.publicUid}/social/plans/${plan.id}/remove`, { reason: 'nope' })).statusCode).toBe(400);
    expect((await as(chief, 'POST', `/v1/admin/users/${h.app.publicIds.user.encode(h.app.ids.nextId())}/social/plans/${plan.id}/remove`, { reason: 'offensive' })).statusCode).toBe(404);
  });
});
