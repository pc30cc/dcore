import { encodeCursor } from '@app/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, json, migratedDatabase, row, seedUser, statements, type SeededUser, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, lastAudit, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The growth area: campaigns (drafts, checks, scheduling, cancel, test
 * sends, the estimate, the sending rules), feature flags (writes and their
 * effect on `GET /v1/me`, plans rule included), the deck's settings and
 * preview, the app's open report, and the marketing consent that turns the
 * offers switch on with it.
 */

describe.skipIf(!hasInfrastructure)('admin growth: campaigns, flags, deck', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  const jobs = new MemoryJobProducer();
  let chief: AdminSession;
  let marketing: AdminSession;
  let support: AdminSession;
  let counter = 0;
  const unique = (word: string) => `${word}${(counter += 1)}`;

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db, {}, { jobs });
    chief = await adminAs(h, 'superadmin');
    marketing = await adminAs(h, 'marketing');
    support = await adminAs(h, 'support');
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const as = (who: AdminSession, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown) =>
    admin(h, url, method === 'GET' ? undefined : (body ?? {}), { token: who.accessToken, method });

  async function draft(who: AdminSession = chief, extra: Record<string, unknown> = {}): Promise<{ id: string; rev: number }> {
    const res = await as(who, 'POST', '/v1/admin/campaigns', { name: unique('Spring '), message: { en: { title: 'Hello', body: 'New people near you' } }, ...extra });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<{ campaign: { id: string; rev: number } }>().campaign;
  }

  /** An opted-in person (consent, offers bit) with a push device of the store and a live session. */
  async function optedIn(options: { store?: 1 | 2; country?: string } = {}): Promise<SeededUser> {
    const user = await seedUser(h, { store: options.store ?? 2, country: options.country ?? 'IR' });
    await db.sql.query(`UPDATE users SET notify_flags = notify_flags | 16 WHERE id = $1`, [user.id]);
    await db.sql.query(`INSERT INTO user_consents (user_id, kind, version) VALUES ($1, 6, 1)`, [user.id]);
    await db.sql.query(`UPDATE devices SET push_token = $2::text, push_token_hash = sha256(convert_to($2::text, 'UTF8')) WHERE id = $1`, [user.deviceId, `token-${user.id}`]);
    return user;
  }

  async function waitFor(check: () => boolean): Promise<void> {
    for (let i = 0; i < 300 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(check()).toBe(true);
  }

  it('creates a draft with defaults, changes only what differs, and refuses stale or locked writes', async () => {
    const res = await as(marketing, 'POST', '/v1/admin/campaigns', { name: 'Defaults' });
    expect(res.statusCode, res.body).toBe(201);
    const c = res.json<{ campaign: Record<string, unknown> & { id: string; rev: number } }>().campaign;
    expect(c).toMatchObject({ status: 'draft', rev: 1, link: { to: 'discover' }, timing: { mode: 'now' }, dailyCap: 1, ttlHours: 24, results: null });
    expect(c['audience']).toEqual({ store: 'play', countries: [], genders: [], plans: [], inactiveDays: { min: null, max: null } });

    const same = await as(marketing, 'PATCH', `/v1/admin/campaigns/${c.id}`, { baseRev: 1, name: 'Defaults' });
    expect(same.statusCode, same.body).toBe(200);
    expect(same.json<{ campaign: { rev: number } }>().campaign.rev).toBe(1);

    const changed = await as(marketing, 'PATCH', `/v1/admin/campaigns/${c.id}`, { baseRev: 1, dailyCap: 2, link: { to: 'plans' } });
    expect(changed.statusCode, changed.body).toBe(200);
    expect(changed.json<{ campaign: { rev: number; link: unknown } }>().campaign).toMatchObject({ rev: 2, link: { to: 'plans' } });
    const audit = await lastAudit(db, { action: 'campaign.update', targetType: 8, targetId: c.id });
    expect(audit?.detail).toMatchObject({ changed: ['link', 'dailyCap'], before: { dailyCap: 1 }, after: { dailyCap: 2 } });

    const staleRes = await as(marketing, 'PATCH', `/v1/admin/campaigns/${c.id}`, { baseRev: 1, name: 'Late' });
    expect(staleRes.statusCode).toBe(409);
    expect(json(staleRes)['reason']).toBe('stale');
    expect((await as(support, 'POST', '/v1/admin/campaigns', { name: 'Not mine' })).statusCode).toBe(403);
  });

  it('checks texts against the audience store, plans and ranges at the field', async () => {
    const c = await draft();
    const bad = await as(chief, 'PATCH', `/v1/admin/campaigns/${c.id}`, {
      baseRev: c.rev,
      message: { en: { title: 'Now on Cafe Bazaar', body: 'x' }, fa: { title: 'Only a title', body: '' } },
      audience: { store: 'play', countries: [], genders: [], plans: ['nope'], inactiveDays: { min: 9, max: 3 } },
    });
    expect(bad.statusCode, bad.body).toBe(422);
    const codes = json(bad)['errors'] as { pointer: string; code: string }[];
    expect(codes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ pointer: '/message/en/title', code: 'store_named' }),
        expect.objectContaining({ pointer: '/message/fa', code: 'text_pair' }),
        expect.objectContaining({ pointer: '/audience/plans/0', code: 'unknown_plan' }),
        expect.objectContaining({ pointer: '/audience/inactiveDays', code: 'inactive_range' }),
      ]),
    );
    // A campaign for Play may name Play.
    const own = await as(chief, 'PATCH', `/v1/admin/campaigns/${c.id}`, { baseRev: c.rev, message: { en: { title: 'Now on Google Play', body: 'x' } } });
    expect(own.statusCode, own.body).toBe(200);
  });

  it('schedules after the whole check, arms the tick, and cancels', async () => {
    const empty = await as(chief, 'POST', '/v1/admin/campaigns', { name: unique('Empty ') });
    const e = empty.json<{ campaign: { id: string; rev: number } }>().campaign;
    const refused = await as(chief, 'POST', `/v1/admin/campaigns/${e.id}/schedule`, { baseRev: e.rev });
    expect(refused.statusCode).toBe(422);
    expect((json(refused)['errors'] as { code: string }[])[0]?.code).toBe('text_required');

    const past = await draft(chief, { timing: { mode: 'at', at: new Date(Date.now() - 60_000).toISOString() } });
    const pastRes = await as(chief, 'POST', `/v1/admin/campaigns/${past.id}/schedule`, { baseRev: past.rev });
    expect((json(pastRes)['errors'] as { code: string; pointer: string }[])[0]).toMatchObject({ code: 'time_past', pointer: '/timing/at' });

    const tomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    const night = await draft(chief, { timing: { mode: 'local', date: tomorrow, time: '23:30' } });
    const nightRes = await as(chief, 'POST', `/v1/admin/campaigns/${night.id}/schedule`, { baseRev: night.rev });
    expect((json(nightRes)['errors'] as { code: string }[]).map((x) => x.code)).toContain('in_quiet_hours');

    const c = await draft(marketing);
    const ok = await as(marketing, 'POST', `/v1/admin/campaigns/${c.id}/schedule`, { baseRev: c.rev });
    expect(ok.statusCode, ok.body).toBe(200);
    const scheduled = ok.json<{ campaign: { status: string; rev: number; startsAt: string }; sideEffects: string }>();
    expect(scheduled).toMatchObject({ campaign: { status: 'scheduled' }, sideEffects: 'done' });
    expect(await h.redis.zscore(h.app.keys.campaignDue(), c.id)).not.toBeNull();
    const locked = await as(marketing, 'PATCH', `/v1/admin/campaigns/${c.id}`, { baseRev: scheduled.campaign.rev, name: 'Too late' });
    expect(json(locked)['reason']).toBe('campaign_locked');

    const cancel = await as(marketing, 'POST', `/v1/admin/campaigns/${c.id}/cancel`, { baseRev: scheduled.campaign.rev });
    expect(cancel.statusCode, cancel.body).toBe(200);
    expect(cancel.json<{ campaign: { status: string; cancelledBy: unknown } }>().campaign.status).toBe('cancelled');
    expect(await h.redis.get(h.app.keys.campaignCancelled(c.id))).toBe('1');
    expect((await as(marketing, 'POST', `/v1/admin/campaigns/${c.id}/cancel`, { baseRev: scheduled.campaign.rev + 1 })).statusCode).toBe(409);

    const list = await as(marketing, 'GET', '/v1/admin/campaigns?status=ended&limit=1');
    expect(list.statusCode).toBe(200);
    expect(list.json<{ items: { id: string; status: string }[] }>().items[0]).toMatchObject({ id: c.id, status: 'cancelled' });
    expect(statements(list)).toBe(1);
  });

  it('estimates the audience from the opted-in people, once per revision', async () => {
    await optedIn({ country: 'IR' });
    await optedIn({ country: 'IR' });
    await optedIn({ country: 'TR' });
    const plain = await seedUser(h, { store: 2 });
    await db.sql.query(`UPDATE devices SET push_token = 'no-consent', push_token_hash = sha256('no-consent'::bytea) WHERE id = $1`, [plain.deviceId]);
    const c = await draft(chief, { audience: { store: 'bazaar', countries: ['IR'], genders: [], plans: [], inactiveDays: { min: null, max: null } } });
    const res = await as(chief, 'GET', `/v1/admin/campaigns/${c.id}/audience`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ estimate: 2, reachable: 2, exact: true, byLanguage: { fa: 0, en: 2, tr: 0 } });
    expect(statements(res)).toBe(2);
    const again = await as(chief, 'GET', `/v1/admin/campaigns/${c.id}/audience`);
    expect(statements(again)).toBe(1);
  });

  it('holds estimates to 30 an hour per admin on a cache miss, and fails closed without Valkey', async () => {
    const busy = await adminAs(h, 'superadmin');
    const c = await draft(busy);
    const key = h.app.keys.campaignEstimate(c.id, c.rev);
    for (let i = 0; i < 30; i += 1) {
      await h.app.cache.del(key);
      expect((await as(busy, 'GET', `/v1/admin/campaigns/${c.id}/audience`)).statusCode).toBe(200);
    }
    // A cached answer costs no estimate and is never held.
    expect((await as(busy, 'GET', `/v1/admin/campaigns/${c.id}/audience`)).statusCode).toBe(200);
    await h.app.cache.del(key);
    const limited = await as(busy, 'GET', `/v1/admin/campaigns/${c.id}/audience`);
    expect(limited.statusCode).toBe(429);
    expect(statements(limited)).toBe(1);
    vi.spyOn(h.app.limits, 'take').mockRejectedValueOnce(new Error('valkey down'));
    expect((await as(chief, 'GET', `/v1/admin/campaigns/${c.id}/audience`)).statusCode).toBe(503);
  });

  it('refuses control and format characters in texts, names and notes at their field', async () => {
    const pointers = async (res: Awaited<ReturnType<typeof as>>) => {
      expect(res.statusCode, res.body).toBe(400);
      return (json(res)['errors'] as { pointer: string }[]).map((e) => e.pointer);
    };
    expect(await pointers(await as(chief, 'POST', '/v1/admin/campaigns', { name: 'Nul', message: { en: { title: 'Hi\u0000', body: 'x' } } }))).toContain('/message/en/title');
    expect(await pointers(await as(chief, 'POST', '/v1/admin/campaigns', { name: 'Nul\u0000' }))).toContain('/name');
    expect(await pointers(await as(chief, 'POST', '/v1/admin/campaigns', { name: 'Bidi', message: { fa: { title: '\u202eسلام', body: 'x' } } }))).toContain('/message/fa/title');
    expect(await pointers(await as(chief, 'POST', '/v1/admin/campaigns', { name: 'Two\nlines' }))).toContain('/name');
    expect(await pointers(await as(chief, 'POST', '/v1/admin/campaigns', { name: 'Bell', message: { en: { title: 'Hi', body: 'ring\u0007' } } }))).toContain('/message/en/body');
    expect(await pointers(await as(chief, 'PUT', '/v1/admin/flags/probe.nul', { description: 'note\u0000', enabled: false, percent: 0, rules: {} }))).toContain('/description');
    // A text may break lines; Persian keeps its joiners.
    const ok = await as(chief, 'POST', '/v1/admin/campaigns', { name: 'می\u200cخواهی', message: { en: { title: 'Hi', body: 'Two\nlines' } } });
    expect(ok.statusCode, ok.body).toBe(201);
  });

  it('reads ids beyond the column as no campaign, and a cursor beyond it as a bad cursor', async () => {
    expect((await as(chief, 'GET', '/v1/admin/campaigns/3000000000')).statusCode).toBe(404);
    expect((await as(chief, 'GET', '/v1/admin/campaigns/3000000000/audience')).statusCode).toBe(404);
    expect((await as(chief, 'PATCH', '/v1/admin/campaigns/3000000000', { baseRev: 1, name: 'x' })).statusCode).toBe(404);
    expect((await as(chief, 'POST', '/v1/admin/campaigns/3000000000/schedule', { baseRev: 1 })).statusCode).toBe(404);
    expect((await as(chief, 'POST', '/v1/admin/campaigns/3000000000/cancel', { baseRev: 1 })).statusCode).toBe(404);
    expect((await as(chief, 'POST', '/v1/admin/campaigns', { name: 'Copy', copyFrom: '3000000000' })).statusCode).toBe(404);
    const bad = await as(chief, 'GET', `/v1/admin/campaigns?cursor=${encodeCursor({ id: '9999999999' })}`);
    expect(bad.statusCode).toBe(400);
    expect((json(bad)['errors'] as { pointer: string }[])[0]?.pointer).toBe('/cursor');
  });

  it('sends a test push to test accounts only', async () => {
    const c = await draft();
    const person = await seedUser(h);
    const refused = await as(chief, 'POST', `/v1/admin/campaigns/${c.id}/test`, { user: person.publicUid });
    expect((json(refused)['errors'] as { code: string }[])[0]?.code).toBe('not_test_account');
    await db.sql.query('UPDATE users SET flags = 1 WHERE id = $1', [person.id]);
    const before = jobs.jobs.length;
    const ok = await as(chief, 'POST', `/v1/admin/campaigns/${c.id}/test`, { user: person.publicUid });
    expect(ok.statusCode, ok.body).toBe(202);
    expect(jobs.jobs.length).toBe(before + 1);
    expect(jobs.jobs.at(-1)).toMatchObject({ queue: 'campaigns', name: 'test', data: { campaignId: c.id, userId: person.id } });
    expect((await lastAudit(db, { action: 'campaign.test', targetType: 8, targetId: c.id }))?.detail).toEqual({ to: person.publicUid });
  });

  it('counts every test try against the limit and tells nothing about the account', async () => {
    const busy = await adminAs(h, 'marketing');
    const c = await draft(busy);
    const ordinary = await seedUser(h);
    const leaving = await seedUser(h);
    await db.sql.query('UPDATE users SET status = 7, deleted_at = now() WHERE id = $1', [leaving.id]);
    const answers = new Set<string>();
    for (const user of [ordinary.publicUid, leaving.publicUid, 'aaaaaaaaaaaaa']) {
      const res = await as(busy, 'POST', `/v1/admin/campaigns/${c.id}/test`, { user });
      answers.add(`${res.statusCode} ${(json(res)['errors'] as { pointer: string; code: string }[])[0]?.code}`);
    }
    expect([...answers]).toEqual(['422 not_test_account']);
    for (let i = 3; i < 20; i += 1) expect((await as(busy, 'POST', `/v1/admin/campaigns/${c.id}/test`, { user: ordinary.publicUid })).statusCode).toBe(422);
    const limited = await as(busy, 'POST', `/v1/admin/campaigns/${c.id}/test`, { user: ordinary.publicUid });
    expect(limited.statusCode).toBe(429);
    expect(statements(limited)).toBe(0);
  });

  it('names the plans for the roles that build campaigns and flags, and lists a local campaign by its own date and time', async () => {
    const rules = await as(marketing, 'GET', '/v1/admin/campaign-settings');
    expect(statements(rules)).toBe(1);
    const plans = rules.json<{ plans: { key: string; names: Record<string, string>; rank: number }[] }>().plans;
    expect(plans.map((p) => p.key)).toEqual(expect.arrayContaining(['free', 'plus']));
    expect(plans.find((p) => p.key === 'plus')?.names).toHaveProperty('en');
    const flags = await as(chief, 'GET', '/v1/admin/flags');
    expect(flags.json<{ plans: { key: string }[] }>().plans.map((p) => p.key)).toEqual(plans.map((p) => p.key));

    const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    const c = await draft(marketing, { timing: { mode: 'local', date: day, time: '09:00' } });
    expect((await as(marketing, 'POST', `/v1/admin/campaigns/${c.id}/schedule`, { baseRev: c.rev })).statusCode).toBe(200);
    const list = await as(marketing, 'GET', '/v1/admin/campaigns?status=scheduled');
    const row = list.json<{ items: { id: string; mode: string; local?: { date: string; time: string }; startsAt: string }[] }>().items.find((i) => i.id === c.id)!;
    expect(row).toMatchObject({ mode: 'local', local: { date: day, time: '09:00' } });
    // startsAt is that wall time at UTC+14: the day before in UTC.
    expect(row.startsAt.slice(0, 10) < day).toBe(true);
  });

  it('keeps the sending rules, the rate for config.write holders only', async () => {
    const read = (await as(marketing, 'GET', '/v1/admin/campaign-settings')).json<{ version: string; quietHours: { start: string; end: string }; ratePerMinute: number; maxPerDay: number }>();
    expect(read).toMatchObject({ quietHours: { start: '22:00', end: '09:00' }, ratePerMinute: 5000, maxPerDay: 3 });
    const empty = await as(marketing, 'PUT', '/v1/admin/campaign-settings', { baseVersion: read.version, quietHours: { start: '10:00', end: '10:00' }, ratePerMinute: 5000, maxPerDay: 3 });
    expect((json(empty)['errors'] as { code: string }[])[0]?.code).toBe('quiet_empty');
    const rate = await as(marketing, 'PUT', '/v1/admin/campaign-settings', { baseVersion: read.version, quietHours: read.quietHours, ratePerMinute: 6000, maxPerDay: 3 });
    expect(rate.statusCode).toBe(403);
    const days = await as(marketing, 'PUT', '/v1/admin/campaign-settings', { baseVersion: read.version, quietHours: null, ratePerMinute: 5000, maxPerDay: 2 });
    expect(days.statusCode, days.body).toBe(200);
    expect(days.json()).toMatchObject({ quietHours: null, maxPerDay: 2 });
    const stale = await as(chief, 'PUT', '/v1/admin/campaign-settings', { baseVersion: read.version, quietHours: null, ratePerMinute: 7000, maxPerDay: 2 });
    expect(json(stale)['reason']).toBe('settings_changed');
    const back = await as(chief, 'PUT', '/v1/admin/campaign-settings', { baseVersion: days.json<{ version: string }>().version, quietHours: read.quietHours, ratePerMinute: 5000, maxPerDay: 3 });
    expect(back.statusCode).toBe(200);
  });

  it('writes flags, keeps the server flags apart, and evaluates them in GET /v1/me', async () => {
    const key = 'x.split';
    const created = await as(chief, 'PUT', `/v1/admin/flags/${key}`, { description: 'Half', enabled: true, percent: 100, rules: { countries: ['IR'], stores: ['bazaar'], minVersion: 100 } });
    expect(created.statusCode, created.body).toBe(200);
    const flag = created.json<{ flag: { id: string; rev: number }; created: boolean }>();
    expect(flag.created).toBe(true);
    expect((await as(chief, 'PUT', `/v1/admin/flags/${key}`, { description: '', enabled: true, percent: 1, rules: {} })).json()).toMatchObject({ reason: 'flag_exists' });
    const named = await as(chief, 'PUT', '/v1/admin/flags/google.play.offer', { description: '', enabled: true, percent: 1, rules: {} });
    expect((json(named)['errors'] as { code: string }[])[0]?.code).toBe('flag_key_named');
    const server = await as(chief, 'PUT', '/v1/admin/flags/deck.trial', { description: '', enabled: false, percent: 10, rules: { minVersion: 2 } });
    expect((json(server)['errors'] as { code: string }[])[0]?.code).toBe('rule_unsupported');
    expect((await as(chief, 'PUT', '/v1/admin/flags/deck.trial', { description: '', enabled: true, percent: 100, rules: {} })).statusCode).toBe(200);
    expect((json(await as(chief, 'DELETE', '/v1/admin/flags/deck.trial', { baseRev: 1 }))['errors'] as { code: string }[])[0]?.code).toBe('flag_known');
    const list = (await as(chief, 'GET', '/v1/admin/flags')).json<{ items: { key: string; server: boolean }[]; catalog: { key: string }[] }>();
    expect(list.items.map((f) => [f.key, f.server])).toEqual(expect.arrayContaining([['deck.trial', true], ['x.split', false]]));
    expect(list.catalog.map((f) => f.key)).toEqual(['deck.trial']);
    await waitFor(() => h.app.cfg.get().flags.some((f) => f.key === key) && h.app.cfg.get().flags.some((f) => f.key === 'deck.trial'));

    const person = await seedUser(h, { country: 'IR' });
    const me = await call(h, '/v1/me', { token: person.token, client: 'bazaar/120' });
    expect(me.json<{ flags: Record<string, boolean> }>().flags).toEqual({ [key]: true });
    expect(statements(me)).toBe(1);
    const old = await call(h, '/v1/me', { token: person.token, client: 'bazaar/99' });
    expect(old.json<{ flags: Record<string, boolean> }>().flags[key]).toBe(false);

    // A plans rule: the session's plan decides, and the ETag moves with it.
    const ruled = await as(chief, 'PUT', `/v1/admin/flags/${key}`, { baseRev: flag.flag.rev, description: 'Plus only', enabled: true, percent: 100, rules: { plans: ['plus'] } });
    expect(ruled.statusCode, ruled.body).toBe(200);
    await waitFor(() => h.app.cfg.get().flagsNeedPlan && h.app.cfg.get().plans.some((p) => p.key === 'plus'));
    const free = await call(h, '/v1/me', { token: person.token });
    expect(free.json<{ flags: Record<string, boolean> }>().flags[key]).toBe(false);
    const planId = (await row<{ id: number }>(db, `SELECT id FROM plans WHERE key = 'plus'`)).id;
    await db.sql.query(`INSERT INTO subscriptions (user_id, started_at, expires_at, plan_id, store, status) VALUES ($1, now(), now() + interval '1 day', $2, 0, 4)`, [person.id, planId]);
    await h.redis.incr(h.app.keys.entitlementsVersion(person.id));
    const plus = await call(h, '/v1/me', { token: person.token });
    expect(plus.json<{ flags: Record<string, boolean> }>().flags[key]).toBe(true);
    expect(plus.headers['etag']).not.toBe(free.headers['etag']);

    const removed = await as(chief, 'DELETE', `/v1/admin/flags/${key}`, { baseRev: ruled.json<{ flag: { rev: number } }>().flag.rev });
    expect(removed.statusCode).toBe(204);
    expect((await lastAudit(db, { action: 'flag.delete', targetType: 12, targetId: flag.flag.id }))?.detail).toMatchObject({ key });
  });

  it('saves the deck settings key by key within bounds', async () => {
    const read = (await as(chief, 'GET', '/v1/admin/deck')).json<{
      version: string;
      weights: Record<string, number>;
      trialWeights: null;
      refill: { queueSize: number; refillBelow: number; fetchLimit: number; maxIdleDays: number; idleSteps: number[] };
      passReturnDays: number;
      trialFlag: { exists: boolean };
    }>();
    expect(read.weights).toMatchObject({ dist: 1, boost: 2, shuffle: 0.6 });
    expect(read.refill).toEqual({ queueSize: 200, refillBelow: 30, fetchLimit: 600, maxIdleDays: 45, idleSteps: [3, 14] });
    const body = { baseVersion: read.version, weights: read.weights, trialWeights: null, refill: read.refill, passReturnDays: read.passReturnDays };
    const bad = await as(chief, 'PUT', '/v1/admin/deck', { ...body, weights: { ...read.weights, load: 11 }, refill: { ...read.refill, refillBelow: 300, idleSteps: [14, 3] } });
    expect((json(bad)['errors'] as { code: string; pointer: string }[]).map((e) => `${e.pointer} ${e.code}`)).toEqual(
      expect.arrayContaining(['/weights/load out_of_range', '/refill/refillBelow refill_below', '/refill/idleSteps steps_order']),
    );
    const ok = await as(chief, 'PUT', '/v1/admin/deck', { ...body, trialWeights: { ...read.weights, recip: 2.345 }, passReturnDays: 21 });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json<{ trialWeights: Record<string, number>; passReturnDays: number }>()).toMatchObject({ trialWeights: { recip: 2.35 }, passReturnDays: 21 });
    const audits = await db.sql.query<{ key: string }>(`SELECT detail ->> 'key' AS key FROM audit_log WHERE action = 'config.update' AND detail ->> 'key' LIKE 'deck.%' ORDER BY id`);
    expect(audits.rows.map((r) => r.key)).toEqual(['deck.pass_return_days', 'deck.weights_trial']);
    expect(json(await as(chief, 'PUT', '/v1/admin/deck', body))['reason']).toBe('settings_changed');
  });

  it("previews a person's deck for the admin who asked only", async () => {
    const viewer = await seedUser(h, { name: 'Viewer' });
    const other = await seedUser(h, { name: 'Candidate' });
    const hides = await seedUser(h, { name: 'Hides distance' });
    expect((await as(marketing, 'POST', '/v1/admin/deck/preview', { user: viewer.publicUid })).statusCode).toBe(403);
    const started = await as(chief, 'POST', '/v1/admin/deck/preview', { user: viewer.publicUid });
    expect(started.statusCode, started.body).toBe(202);
    const { previewId } = started.json<{ previewId: string }>();
    expect(jobs.jobs.at(-1)).toMatchObject({ queue: 'deck', name: 'preview', data: { previewId, userId: viewer.id } });
    const pending = await as(chief, 'GET', `/v1/admin/deck/preview/${previewId}`);
    expect(pending.json()).toEqual({ status: 'pending' });
    expect(statements(pending)).toBe(0);
    const ready = {
      status: 'ready',
      adminId: chief.account.id,
      userId: viewer.id,
      store: 'bazaar',
      trial: false,
      pool: 4,
      seenDropped: 1,
      filteredOut: 0,
      likersHidden: 2,
      current: [
        { u: other.id, score: 1.234, parts: { dist: 1, load: -0.2, active: 0.434 }, d: '5', boosted: false },
        // A stored score that does not match its parts is not sent: the wire's is their sum.
        { u: hides.id, score: 9.876, parts: { dist: null, active: 0.5, comp: 0.256 }, d: null, boosted: false },
      ],
      proposed: null,
    };
    await h.app.cache.set(h.app.keys.deckPreview(previewId), JSON.stringify(ready));
    const res = await as(chief, 'GET', `/v1/admin/deck/preview/${previewId}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      status: 'ready',
      viewer: { id: viewer.publicUid },
      likersHidden: 2,
      current: [
        { user: { id: other.publicUid, name: 'Candidate' }, rank: 1, score: 1.23, parts: { dist: 1, load: -0.2, active: 0.43, comp: 0 }, distance: '5' },
        { user: { id: hides.publicUid }, rank: 2, score: 0.76, parts: { dist: null, active: 0.5, comp: 0.26 }, distance: null },
      ],
    });
    // Score minus the other parts: the band's term, and nothing for someone who hides their distance.
    for (const e of res.json<{ current: { score: number; parts: Record<string, number | null> }[] }>().current) {
      const others = Object.entries(e.parts).reduce((sum, [key, value]) => (key === 'dist' ? sum : sum + (value ?? 0)), 0);
      expect(e.score - others).toBeCloseTo(e.parts['dist'] ?? 0, 9);
    }
    expect(res.body).not.toContain(other.id);
    expect(res.body).not.toContain('"km"');
    expect((await as(await adminAs(h, 'superadmin'), 'GET', `/v1/admin/deck/preview/${previewId}`)).statusCode).toBe(404);
  });

  it('counts an opened push only for a campaign that sent, with no statement', async () => {
    const person = await seedUser(h);
    const unknown = await call(h, '/v1/campaigns/999999/opened', { method: 'POST', token: person.token });
    expect(unknown.statusCode).toBe(204);
    expect(statements(unknown)).toBe(0);
    expect(await h.redis.exists(h.app.keys.campaignOpens('999999'))).toBe(0);
    await h.redis.hset(h.app.keys.campaignCounters('42'), 'sent', '1');
    expect((await call(h, '/v1/campaigns/42/opened', { method: 'POST', token: person.token })).statusCode).toBe(204);
    expect(await h.redis.pfcount(h.app.keys.campaignOpens('42'))).toBe(1);
  });

  it('turns the offers switch on and off with the marketing consent', async () => {
    const person = await seedUser(h);
    const flags = async () => (await row<{ f: number }>(db, 'SELECT notify_flags AS f FROM users WHERE id = $1', [person.id])).f;
    expect((await flags()) & 16).toBe(0);
    const on = await call(h, '/v1/me/consents/marketing_push', { method: 'PUT', token: person.token, body: { version: 1, accepted: true } });
    expect(on.statusCode, on.body).toBe(200);
    expect(statements(on)).toBe(1);
    expect((await flags()) & 16).toBe(16);
    await call(h, '/v1/me/consents/marketing_push', { method: 'PUT', token: person.token, body: { version: 1, accepted: false } });
    expect((await flags()) & 16).toBe(0);
    await call(h, '/v1/me/consents/sensitive_fields', { method: 'PUT', token: person.token, body: { version: 1, accepted: true } });
    expect((await flags()) & 16).toBe(0);
  });

  it('never moves the offers switch through the notifications PATCH', async () => {
    const person = await seedUser(h);
    const flags = async () => (await row<{ f: number }>(db, 'SELECT notify_flags AS f FROM users WHERE id = $1', [person.id])).f;
    const consent = async () => row<{ withdrawn: boolean | null }>(db, 'SELECT withdrawn_at IS NOT NULL AS withdrawn FROM user_consents WHERE user_id = $1 AND kind = 6', [person.id]);
    const patch = (body: unknown) => call(h, '/v1/me/notifications', { method: 'PATCH', token: person.token, body });
    // Not set without the consent.
    expect((await patch({ offers: true })).statusCode).toBe(400);
    expect((await flags()) & 16).toBe(0);
    await call(h, '/v1/me/consents/marketing_push', { method: 'PUT', token: person.token, body: { version: 1, accepted: true } });
    // Not cleared without withdrawing it.
    expect((await patch({ offers: false, messages: false })).statusCode).toBe(400);
    expect((await flags()) & 16).toBe(16);
    expect((await consent()).withdrawn).toBe(false);
    // The other switches still move, and the answer shows the consent's bit.
    const ok = await patch({ messages: false });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ messages: false, offers: true });
  });
});
