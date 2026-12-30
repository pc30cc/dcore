import { readFileSync } from 'node:fs';
import { encodeCursor } from '@app/shared';
import { campaignOpenKey, campaignOpenSig } from '@app/shared/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, json, migratedDatabase, row, rows, seedUser, statements, type SeededUser, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, lastAudit, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The growth area: campaigns (drafts, checks, scheduling, cancel, what a
 * brake stopped and how it goes on, test sends, the estimate, home-city
 * audiences and their city search, the sending rules), feature flags (writes and their effect on `GET /v1/me`,
 * plans rule included), the deck's settings and preview, the app's open
 * report, and the marketing consent that turns the offers switch on with it.
 */

const TEHRAN = 112931;
const TABRIZ = 113646;
const ISTANBUL = 745044;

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

  /** The person's home city (the cell and point are any valid ones). */
  async function home(user: SeededUser, city: number): Promise<void> {
    await db.sql.query(
      `INSERT INTO user_locations (user_id, home_h3, home_city_id, source, country, home_geo)
       VALUES ($1, '608692970769612799', $2, 2, 'IR', ST_SetSRID(ST_MakePoint(-122.42, 37.77), 4326)::geography)`,
      [user.id, city],
    );
  }

  const audience = (extra: Record<string, unknown> = {}) => ({ store: 'bazaar', countries: ['IR'], genders: [], plans: [], inactiveDays: { min: null, max: null }, ...extra });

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

  it('marks what a brake stops as it closes, and lets a campaign go on only when somebody says so and it is open again', async () => {
    type Campaign = { id: string; rev: number; status: string; hold?: string };
    const { keys } = h.app;
    const brakes = async (way: 'close' | 'open', id = 'open.campaigns') => {
      const res = await as(chief, 'POST', `/v1/admin/brakes/${way}`, way === 'close' ? { ids: [id], for: 'open' } : { ids: [id] });
      expect(res.statusCode, res.body).toBe(200);
    };
    const read = async (id: string) => (await as(marketing, 'GET', `/v1/admin/campaigns/${id}`)).json<{ campaign: Campaign }>().campaign;
    const listed = async (id: string) => {
      const res = await as(marketing, 'GET', '/v1/admin/campaigns?limit=50');
      expect(statements(res)).toBe(1);
      return res.json<{ items: Campaign[] }>().items.find((item) => item.id === id);
    };
    const goOn = (id: string, baseRev: number, who = marketing) => as(who, 'POST', `/v1/admin/campaigns/${id}/resume`, { baseRev });
    const scheduled = async (timing: Record<string, unknown> = { mode: 'now' }): Promise<Campaign> => {
      const c = await draft(chief, { timing });
      const res = await as(marketing, 'POST', `/v1/admin/campaigns/${c.id}/schedule`, { baseRev: c.rev });
      expect(res.statusCode, res.body).toBe(200);
      return res.json<{ campaign: Campaign }>().campaign;
    };
    const [going, due] = [await scheduled(), await scheduled()];
    const later = await scheduled({ mode: 'at', at: new Date(Date.now() + 2 * 86_400_000).toISOString() });
    // The worker has begun with the first.
    await db.sql.query(`UPDATE push_campaigns SET status = 3, started_at = now() WHERE id = $1`, [going.id]);
    await h.redis.sadd(keys.campaignRunning(), going.id);
    await h.redis.hset(keys.campaignCounters(going.id), { targeted: '900', sent: '300' });

    await brakes('close');
    expect(await h.redis.hmget(keys.campaignHold(), going.id, due.id, later.id)).toEqual(['paused', 'paused', null]);
    expect(await h.redis.sismember(keys.campaignRunning(), going.id)).toBe(0);
    expect(await read(going.id)).toMatchObject({ status: 'sending', hold: 'paused', results: { targeted: 900, sent: 300 } });
    expect(await read(due.id)).toMatchObject({ status: 'scheduled', hold: 'paused' });
    expect(await read(later.id)).not.toHaveProperty('hold');
    // The list says it too: whoever comes back to them looks for the ones that stand still.
    expect(await listed(going.id)).toMatchObject({ status: 'sending', hold: 'paused', results: { sent: 300 } });
    expect(await listed(due.id)).toMatchObject({ status: 'scheduled', hold: 'paused' });
    expect(await listed(later.id)).not.toHaveProperty('hold');

    const shut = await goOn(going.id, going.rev);
    expect(shut.statusCode).toBe(409);
    expect(json(shut)['reason']).toBe('brake_closed');
    // The brake on every push stops them as well.
    await brakes('close', 'open.pushes');
    await brakes('open');
    expect((await goOn(going.id, going.rev)).statusCode).toBe(409);
    await brakes('open', 'open.pushes');
    // Open, and still waiting: nothing but a person's word lets it go on.
    expect(await read(going.id)).toMatchObject({ hold: 'paused' });

    expect((await goOn(going.id, going.rev, support)).statusCode).toBe(403);
    expect(json(await goOn(going.id, going.rev + 1))['reason']).toBe('stale');
    const since = Date.now();
    const on = await goOn(going.id, going.rev);
    expect(on.statusCode, on.body).toBe(200);
    expect(on.json<{ campaign: Campaign }>().campaign).toMatchObject({ status: 'sending', rev: going.rev });
    expect(on.json<{ campaign: Campaign }>().campaign).not.toHaveProperty('hold');
    expect(await listed(going.id)).not.toHaveProperty('hold');
    expect(await h.redis.sismember(keys.campaignRunning(), going.id)).toBe(1);
    expect(Number(await h.redis.hget(keys.campaignResumed(), going.id))).toBeGreaterThanOrEqual(since);
    expect((await lastAudit(db, { action: 'campaign.resume', targetType: 8, targetId: going.id }))?.detail).toEqual({ from: 'sending' });
    // A second press, or a second person: nothing more to do, and no second row.
    expect((await goOn(going.id, going.rev, chief)).statusCode).toBe(200);
    expect(await rows(db, `SELECT 1 FROM audit_log WHERE action = 'campaign.resume' AND target_id = $1`, [going.id])).toHaveLength(1);

    // The other is cancelled instead; what has ended never goes on.
    expect((await as(marketing, 'POST', `/v1/admin/campaigns/${due.id}/cancel`, { baseRev: due.rev })).statusCode).toBe(200);
    expect(json(await goOn(due.id, due.rev + 1))['reason']).toBe('campaign_locked');
    expect((await goOn('3000000000', 1)).statusCode).toBe(404);
    for (const c of [going, later]) await as(chief, 'POST', `/v1/admin/campaigns/${c.id}/cancel`, { baseRev: c.rev });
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

  it('names home cities beside countries: stored sorted, answered named, checked against the table and the countries, copied', async () => {
    const res = await as(marketing, 'POST', '/v1/admin/campaigns', { name: unique('Cities '), audience: audience({ cities: [TABRIZ, TEHRAN] }) });
    expect(res.statusCode, res.body).toBe(201);
    type Named = { id: string; rev: number; audience: { cities?: number[] }; cities?: { id: number; name: string; country: string }[] };
    const c = res.json<{ campaign: Named }>().campaign;
    expect(c.audience.cities).toEqual([TEHRAN, TABRIZ]);
    expect(c.cities).toEqual([
      { id: TEHRAN, name: 'Tehran', country: 'IR', region: 'Tehran' },
      { id: TABRIZ, name: 'Tabriz', country: 'IR', region: 'East Azerbaijan' },
    ]);
    expect((await row<{ segment: Record<string, unknown> }>(db, 'SELECT segment FROM push_campaigns WHERE id = $1', [c.id])).segment['cities']).toEqual([TEHRAN, TABRIZ]);

    // The page draws them in the admin's language without a search, in the one statement of the read.
    const read = await admin(h, `/v1/admin/campaigns/${c.id}`, undefined, { token: marketing.accessToken, language: 'fa' });
    expect(read.statusCode, read.body).toBe(200);
    expect(statements(read)).toBe(1);
    expect(read.json<{ campaign: Named }>().campaign.cities?.map((city) => city.name)).toEqual(['تهران', 'تبریز']);

    // A city outside the named countries, and one the table does not hold, at their place in the list.
    const wrong = await as(marketing, 'PATCH', `/v1/admin/campaigns/${c.id}`, { baseRev: c.rev, audience: audience({ countries: ['TR'], cities: [ISTANBUL, TEHRAN, 999_999_999] }) });
    expect(wrong.statusCode, wrong.body).toBe(422);
    expect((json(wrong)['errors'] as { pointer: string; code: string }[]).map((e) => `${e.pointer} ${e.code}`)).toEqual(['/audience/cities/1 city_country', '/audience/cities/2 city_unknown']);
    // A repeat, or more than 50, is refused by the schema.
    const repeated = await as(marketing, 'PATCH', `/v1/admin/campaigns/${c.id}`, { baseRev: c.rev, audience: audience({ cities: [TEHRAN, TEHRAN] }) });
    expect(repeated.statusCode).toBe(400);
    const many = Array.from({ length: 51 }, (_, i) => 1_000 + i);
    expect((await as(marketing, 'PATCH', `/v1/admin/campaigns/${c.id}`, { baseRev: c.rev, audience: audience({ cities: many }) })).statusCode).toBe(400);
    // Without countries, any city of the table.
    const anywhere = await as(marketing, 'PATCH', `/v1/admin/campaigns/${c.id}`, { baseRev: c.rev, audience: audience({ countries: [], cities: [ISTANBUL, TEHRAN] }) });
    expect(anywhere.statusCode, anywhere.body).toBe(200);
    const moved = anywhere.json<{ campaign: Named }>().campaign;
    expect(moved.cities?.map((city) => city.country)).toEqual(['IR', 'TR']);

    // Copying a campaign copies its cities.
    const copy = await as(marketing, 'POST', '/v1/admin/campaigns', { name: unique('Cities copy '), copyFrom: c.id });
    expect(copy.statusCode, copy.body).toBe(201);
    expect(copy.json<{ campaign: Named }>().campaign).toMatchObject({ audience: { countries: [], cities: [TEHRAN, ISTANBUL] }, cities: [{ id: TEHRAN }, { id: ISTANBUL }] });

    // No cities (or an empty list) is every city: nothing stored, nothing answered, as before.
    const none = await as(marketing, 'PATCH', `/v1/admin/campaigns/${c.id}`, { baseRev: moved.rev, audience: audience({ cities: [] }) });
    expect(none.statusCode, none.body).toBe(200);
    const plain = none.json<{ campaign: Named }>().campaign;
    expect(plain.audience).not.toHaveProperty('cities');
    expect(plain).not.toHaveProperty('cities');
    expect((await row<{ segment: Record<string, unknown> }>(db, 'SELECT segment FROM push_campaigns WHERE id = $1', [c.id])).segment).not.toHaveProperty('cities');
  });

  it('estimates a city audience from the home cities only, in the same statements', async () => {
    const tabriz = [await optedIn({ country: 'IR' }), await optedIn({ country: 'IR' })];
    const tehran = await optedIn({ country: 'IR' });
    // Opted in, in the country, without a home city: never in a city audience.
    await optedIn({ country: 'IR' });
    for (const person of tabriz) await home(person, TABRIZ);
    await home(tehran, TEHRAN);
    const c = await draft(chief, { audience: audience({ cities: [TABRIZ] }) });
    const res = await as(chief, 'GET', `/v1/admin/campaigns/${c.id}/audience`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ estimate: 2, reachable: 2, exact: true, byLanguage: { fa: 0, en: 2, tr: 0 } });
    expect(statements(res)).toBe(2);
    const both = await draft(chief, { audience: audience({ cities: [TABRIZ, TEHRAN] }) });
    expect((await as(chief, 'GET', `/v1/admin/campaigns/${both.id}/audience`)).json()).toMatchObject({ estimate: 3, exact: true });
  });

  it("searches the city table for the audience's picker: the app's matching, at most 20, in the admin's language, no statement, 60 a minute", async () => {
    const searcher = await adminAs(h, 'marketing');
    const persian = await admin(h, '/v1/admin/cities?q=tabr', undefined, { token: searcher.accessToken, language: 'fa' });
    expect(persian.statusCode, persian.body).toBe(200);
    expect(statements(persian)).toBe(0);
    expect(persian.json<{ items: unknown[] }>().items[0]).toEqual({ id: TABRIZ, name: 'تبریز', country: 'IR', region: 'آذربایجان شرقی' });
    const wide = await as(searcher, 'GET', '/v1/admin/cities?q=a');
    expect(wide.json<{ items: unknown[] }>().items).toHaveLength(20);
    expect(wide.json<{ items: unknown[] }>().items).toEqual(h.app.cities.search('a', 'en'));
    const turkey = await as(searcher, 'GET', '/v1/admin/cities?q=a&country=TR');
    expect(turkey.json<{ items: { country: string }[] }>().items.every((city) => city.country === 'TR')).toBe(true);
    expect((await as(searcher, 'GET', '/v1/admin/cities?q=')).statusCode).toBe(400);
    expect((await as(support, 'GET', '/v1/admin/cities?q=a')).statusCode).toBe(403);
    // Three searches counted above (a refused query never reaches the limit).
    for (let i = 3; i < 60; i += 1) expect((await as(searcher, 'GET', '/v1/admin/cities?q=teh')).statusCode).toBe(200);
    const limited = await as(searcher, 'GET', '/v1/admin/cities?q=teh');
    expect(limited.statusCode).toBe(429);
    expect(statements(limited)).toBe(0);
  });

  it("lists a city's nearby places: its country only, nearest first, within 30 km, at most 40, in the admin's language, no statement", async () => {
    type Nearby = { items: { id: number; name: string; country: string; km: number }[] };
    const reader = await adminAs(h, 'marketing');
    const cities = h.app.cities;
    /** What the route should answer: the table's entries within 30 km of the city, by a scan of those around it. */
    const expected = (id: number, locale: 'en' | 'fa' = 'en') => {
      const city = cities.get(id)!;
      return cities
        .within(city, 30)
        .filter((near) => near.city.id !== id && near.city.country === city.country)
        .map((near) => ({ ...cities.hitOf(near.city, locale), km: Math.round(near.km) }));
    };

    const persian = await admin(h, `/v1/admin/cities/${TEHRAN}/nearby`, undefined, { token: reader.accessToken, language: 'fa' });
    expect(persian.statusCode, persian.body).toBe(200);
    expect(statements(persian)).toBe(0);
    expect(persian.headers['cache-control']).toBe('no-store');
    const tehran = persian.json<Nearby>().items;
    expect(tehran.length).toBeGreaterThan(10);
    expect(tehran).toEqual(expected(TEHRAN, 'fa'));
    expect(tehran.map((city) => city.id)).not.toContain(TEHRAN);
    expect(tehran.every((city, i) => city.country === 'IR' && Number.isInteger(city.km) && city.km <= 30 && (i === 0 || tehran[i - 1]!.km <= city.km))).toBe(true);
    expect(tehran.some((city) => /[؀-ۿ]/.test(city.name))).toBe(true);

    // A border city: the other country's entries around it are left out.
    const shenzhen = 1795565;
    expect(cities.within(cities.get(shenzhen)!, 30).some((near) => near.city.country === 'HK')).toBe(true);
    const border = (await as(reader, 'GET', `/v1/admin/cities/${shenzhen}/nearby`)).json<Nearby>().items;
    expect(border.length).toBeGreaterThan(0);
    expect(border).toEqual(expected(shenzhen));
    expect(border.every((city) => city.country === 'CN')).toBe(true);
    // Only the other country's entries around it: none.
    const juarez = 4013708;
    expect(cities.within(cities.get(juarez)!, 30).length).toBeGreaterThan(1);
    expect((await as(reader, 'GET', `/v1/admin/cities/${juarez}/nearby`)).json<Nearby>()).toEqual({ items: [] });

    // A dense metro area: the 40 nearest.
    const paris = 2988507;
    expect(expected(paris).length).toBeGreaterThan(40);
    const dense = (await as(reader, 'GET', `/v1/admin/cities/${paris}/nearby`)).json<Nearby>().items;
    expect(dense).toEqual(expected(paris).slice(0, 40));

    // An id the table does not hold, and no id at all.
    const unknown = await as(reader, 'GET', '/v1/admin/cities/999999999/nearby');
    expect(unknown.statusCode).toBe(404);
    expect(json(unknown)['code']).toBe('not_found');
    expect(statements(unknown)).toBe(0);
    expect((await as(reader, 'GET', '/v1/admin/cities/abc/nearby')).statusCode).toBe(400);
    expect((await as(support, 'GET', `/v1/admin/cities/${TEHRAN}/nearby`)).statusCode).toBe(403);
  });

  it('counts nearby reads and searches in one limit of 60 a minute per admin', async () => {
    const picker = await adminAs(h, 'marketing');
    for (let i = 0; i < 30; i += 1) expect((await as(picker, 'GET', '/v1/admin/cities?q=teh')).statusCode).toBe(200);
    for (let i = 0; i < 30; i += 1) expect((await as(picker, 'GET', `/v1/admin/cities/${TEHRAN}/nearby`)).statusCode).toBe(200);
    const limited = await as(picker, 'GET', `/v1/admin/cities/${TABRIZ}/nearby`);
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
    expect(statements(limited)).toBe(0);
    expect((await as(picker, 'GET', '/v1/admin/cities?q=tab')).statusCode).toBe(429);
    // Another admin has a limit of their own.
    expect((await as(marketing, 'GET', `/v1/admin/cities/${TABRIZ}/nearby`)).statusCode).toBe(200);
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
      refill: { queueSize: number; refillBelow: number; fetchLimit: number; maxIdleDays: number; idleSteps: number[]; likerChance: number; dailyShowCap: number };
      passReturnDays: number;
      qualityPrior: number;
      defaults: { qualityPrior: number };
      trialFlag: { exists: boolean };
    }>();
    expect(read.weights).toMatchObject({ dist: 1, boost: 2, shuffle: 0.6 });
    // The seeded row has neither the liker chance nor the show cap: both read as neutral.
    expect(read.refill).toEqual({ queueSize: 200, refillBelow: 30, fetchLimit: 600, maxIdleDays: 45, idleSteps: [3, 14], likerChance: 0, dailyShowCap: 0 });
    // No row: the like-rate prior reads as its default.
    expect(read.qualityPrior).toBe(20);
    expect(read.defaults.qualityPrior).toBe(20);
    const body = { baseVersion: read.version, weights: read.weights, trialWeights: null, refill: read.refill, passReturnDays: read.passReturnDays, qualityPrior: read.qualityPrior };
    const bad = await as(chief, 'PUT', '/v1/admin/deck', {
      ...body,
      weights: { ...read.weights, load: 11 },
      refill: { ...read.refill, refillBelow: 300, idleSteps: [14, 3], likerChance: 1.5, dailyShowCap: 19 },
    });
    expect((json(bad)['errors'] as { code: string; pointer: string }[]).map((e) => `${e.pointer} ${e.code}`)).toEqual(
      expect.arrayContaining([
        '/weights/load out_of_range',
        '/refill/refillBelow refill_below',
        '/refill/idleSteps steps_order',
        '/refill/likerChance out_of_range',
        '/refill/dailyShowCap out_of_range',
      ]),
    );
    const over = await as(chief, 'PUT', '/v1/admin/deck', { ...body, refill: { ...read.refill, likerChance: -0.01, dailyShowCap: 100_001 } });
    expect((json(over)['errors'] as { code: string; pointer: string }[]).map((e) => `${e.pointer} ${e.code}`).sort()).toEqual(['/refill/dailyShowCap out_of_range', '/refill/likerChance out_of_range']);
    const ok = await as(chief, 'PUT', '/v1/admin/deck', { ...body, trialWeights: { ...read.weights, recip: 2.345 }, passReturnDays: 21 });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json<{ trialWeights: Record<string, number>; passReturnDays: number }>()).toMatchObject({ trialWeights: { recip: 2.35 }, passReturnDays: 21 });
    const audits = await db.sql.query<{ key: string }>(`SELECT detail ->> 'key' AS key FROM audit_log WHERE action = 'config.update' AND detail ->> 'key' LIKE 'deck.%' ORDER BY id`);
    expect(audits.rows.map((r) => r.key)).toEqual(['deck.pass_return_days', 'deck.weights_trial']);
    expect(json(await as(chief, 'PUT', '/v1/admin/deck', body))['reason']).toBe('settings_changed');
  });

  it('answers the version a read right after gives, so the next save goes through, also over a stored row of eight weights', async () => {
    type Deck = { version: string; weights: Record<string, number>; trialWeights: Record<string, number> | null; refill: Record<string, unknown>; passReturnDays: number; qualityPrior: number };
    // The weights row as seeded: eight keys, boost and shuffle from the code's defaults.
    const first = (await as(chief, 'GET', '/v1/admin/deck')).json<Deck>();
    const eight = Object.fromEntries(Object.entries(first.weights).filter(([key]) => key !== 'boost' && key !== 'shuffle'));
    await db.sql.query(`UPDATE public.app_config SET value = $1::jsonb WHERE key = 'deck.weights'`, [JSON.stringify(eight)]);
    const storedWeights = async () => (await row<{ v: Record<string, number> }>(db, `SELECT value AS v FROM public.app_config WHERE key = 'deck.weights'`)).v;
    const deckAudits = async () => Number((await row<{ n: string }>(db, `SELECT count(*)::text AS n FROM audit_log WHERE action = 'config.update' AND detail ->> 'key' LIKE 'deck.%'`)).n);
    const get = async () => (await as(chief, 'GET', '/v1/admin/deck')).json<Deck>();
    const put = (base: Deck, change: Partial<Omit<Deck, 'version'>> = {}) =>
      as(chief, 'PUT', '/v1/admin/deck', {
        baseVersion: base.version,
        weights: base.weights,
        trialWeights: base.trialWeights,
        refill: base.refill,
        passReturnDays: base.passReturnDays,
        qualityPrior: base.qualityPrior,
        ...change,
      });

    const read = await get();
    expect(read.weights).toMatchObject({ boost: 2, shuffle: 0.6 });
    // A save of another key: the weights row is left as it is, and the answer's version is the one a read gives.
    const saved = await put(read, { passReturnDays: read.passReturnDays + 1 });
    expect(saved.statusCode, saved.body).toBe(200);
    const answer = saved.json<Deck>();
    expect(Object.keys(await storedWeights()).sort()).toEqual(Object.keys(eight).sort());
    const again = await get();
    expect(answer.version).toBe(again.version);
    expect(answer).toEqual(again);
    // The page keeps the answer as its base: its next save goes through without a reload.
    const second = await put(answer, { refill: { ...answer.refill, queueSize: 210 } });
    expect(second.statusCode, second.body).toBe(200);
    expect(second.json<Deck>().version).toBe((await get()).version);
    // An unchanged save (the ten weights against the stored eight included) writes nothing and answers the same version.
    const audits = await deckAudits();
    const before = await row<{ at: string }>(db, `SELECT max(updated_at)::text AS at FROM public.app_config WHERE key LIKE 'deck.%'`);
    const unchanged = await put(second.json<Deck>());
    expect(unchanged.statusCode, unchanged.body).toBe(200);
    expect(unchanged.json<Deck>().version).toBe((await get()).version);
    expect(await deckAudits()).toBe(audits);
    expect((await row<{ at: string }>(db, `SELECT max(updated_at)::text AS at FROM public.app_config WHERE key LIKE 'deck.%'`)).at).toBe(before.at);
    expect(Object.keys(await storedWeights()).sort()).toEqual(Object.keys(eight).sort());
    // A save that changes a weight writes the full set, and the answer still reads back the same.
    const weighted = await put(unchanged.json<Deck>(), { weights: { ...first.weights, dist: 1.5 } });
    expect(weighted.statusCode, weighted.body).toBe(200);
    expect(weighted.json<Deck>().version).toBe((await get()).version);
    expect(Object.keys(await storedWeights())).toHaveLength(10);
    // Put back what the other tests expect.
    const back = await put(weighted.json<Deck>(), { weights: first.weights, passReturnDays: read.passReturnDays, refill: read.refill });
    expect(back.statusCode, back.body).toBe(200);
  });

  it('saves the liker chance (two decimals) and the daily show cap (0 or 20 to 100000) in the refill row, in the version, and the API reads them', async () => {
    type Deck = { version: string; weights: Record<string, number>; trialWeights: Record<string, number> | null; refill: Record<string, unknown>; passReturnDays: number; qualityPrior: number };
    const get = async () => (await as(chief, 'GET', '/v1/admin/deck')).json<Deck>();
    const put = (base: Deck, refill: Record<string, unknown>) =>
      as(chief, 'PUT', '/v1/admin/deck', {
        baseVersion: base.version,
        weights: base.weights,
        trialWeights: base.trialWeights,
        refill: { ...base.refill, ...refill },
        passReturnDays: base.passReturnDays,
        qualityPrior: base.qualityPrior,
      });
    const storedRefill = async () => (await row<{ v: Record<string, unknown> }>(db, `SELECT value AS v FROM public.app_config WHERE key = 'deck.refill'`)).v;
    const read = await get();
    expect(read.refill).toMatchObject({ likerChance: 0, dailyShowCap: 0 });

    const saved = await put(read, { likerChance: 0.254, dailyShowCap: 400 });
    expect(saved.statusCode, saved.body).toBe(200);
    const answer = saved.json<Deck>();
    expect(answer.refill).toMatchObject({ likerChance: 0.25, dailyShowCap: 400 });
    expect(answer.version).not.toBe(read.version);
    expect(answer.version).toBe((await get()).version);
    expect(await storedRefill()).toMatchObject({ liker_chance: 0.25, daily_show_cap: 400 });
    expect((await lastAudit(db, { action: 'config.update', targetType: 6 }))?.detail).toMatchObject({ key: 'deck.refill', after: { liker_chance: 0.25, daily_show_cap: 400 } });
    for (let i = 0; i < 300 && h.app.cfg.get().app['deck.refill'].daily_show_cap !== 400; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(h.app.cfg.get().app['deck.refill']).toMatchObject({ liker_chance: 0.25, daily_show_cap: 400 });

    // The show cap's edges: off, and the lowest and highest numbers.
    for (const cap of [0, 20, 100_000]) {
      const edge = await put(await get(), { dailyShowCap: cap });
      expect(edge.statusCode, edge.body).toBe(200);
      expect(edge.json<Deck>().refill['dailyShowCap']).toBe(cap);
    }
    // Back to neutral.
    const back = await put(await get(), { likerChance: 0, dailyShowCap: 0 });
    expect(back.statusCode, back.body).toBe(200);
    expect(await storedRefill()).toMatchObject({ liker_chance: 0, daily_show_cap: 0 });
  });

  it('saves the like-rate prior (deck.quality_prior, 1 to 1000) in its own row, in the version, and the API reads it', async () => {
    type Deck = { version: string; weights: Record<string, number>; trialWeights: Record<string, number> | null; refill: Record<string, unknown>; passReturnDays: number; qualityPrior: number };
    const get = async () => (await as(chief, 'GET', '/v1/admin/deck')).json<Deck>();
    const put = (base: Deck, change: Partial<Omit<Deck, 'version'>> = {}) =>
      as(chief, 'PUT', '/v1/admin/deck', {
        baseVersion: base.version,
        weights: base.weights,
        trialWeights: base.trialWeights,
        refill: base.refill,
        passReturnDays: base.passReturnDays,
        qualityPrior: base.qualityPrior,
        ...change,
      });
    const storedRow = async () => (await rows<{ v: unknown }>(db, `SELECT value AS v FROM public.app_config WHERE key = 'deck.quality_prior'`, [])).map((r) => r.v);
    const read = await get();
    expect(read.qualityPrior).toBe(20);
    // Saving the default over no row writes nothing.
    const same = await put(read);
    expect(same.statusCode, same.body).toBe(200);
    expect(await storedRow()).toEqual([]);

    for (const bad of [0, 1_001, -5]) {
      const refused = await put(read, { qualityPrior: bad });
      expect((json(refused)['errors'] as { code: string; pointer: string }[]).map((e) => `${e.pointer} ${e.code}`), String(bad)).toEqual(['/qualityPrior out_of_range']);
    }
    expect((await put(read, { qualityPrior: 2.5 })).statusCode).toBe(400);
    const { qualityPrior: _left, ...without } = { baseVersion: read.version, weights: read.weights, trialWeights: read.trialWeights, refill: read.refill, passReturnDays: read.passReturnDays, qualityPrior: 1 };
    expect((await as(chief, 'PUT', '/v1/admin/deck', without)).statusCode).toBe(400);
    expect(await storedRow()).toEqual([]);

    for (const edge of [1, 1_000, 35]) {
      const saved = await put(await get(), { qualityPrior: edge });
      expect(saved.statusCode, saved.body).toBe(200);
      expect(saved.json<Deck>().qualityPrior).toBe(edge);
      expect(saved.json<Deck>().version).toBe((await get()).version);
    }
    expect(await storedRow()).toEqual([35]);
    expect((await lastAudit(db, { action: 'config.update', targetType: 6 }))?.detail).toMatchObject({ key: 'deck.quality_prior', before: 1_000, after: 35 });
    for (let i = 0; i < 300 && h.app.cfg.get().app['deck.quality_prior'] !== 35; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(h.app.cfg.get().app['deck.quality_prior']).toBe(35);

    // All five keys at once: five locked reads, five writes and the audit row, inside the route's budget.
    const now = await get();
    const all = await put(now, {
      weights: { ...now.weights, dist: now.weights['dist'] === 2 ? 3 : 2 },
      trialWeights: { ...now.weights, recip: 1.5 },
      refill: { ...now.refill, queueSize: 205 },
      passReturnDays: now.passReturnDays + 1,
      qualityPrior: 36,
    });
    expect(all.statusCode, all.body).toBe(200);
    expect(statements(all)).toBe(11);
    // Put back what the other tests expect.
    const back = await put(all.json<Deck>(), { weights: read.weights, trialWeights: read.trialWeights, refill: read.refill, passReturnDays: read.passReturnDays, qualityPrior: 20 });
    expect(back.statusCode, back.body).toBe(200);
    expect(back.json<Deck>().qualityPrior).toBe(20);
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
        { u: other.id, score: 1.234, parts: { dist: 1, load: -0.2, active: 0.434 }, d: '5', boosted: false, g: 417 },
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
      // Stored before the show cap: none capped.
      capped: 0,
      current: [
        // The like-giving rate beside the parts (0-1); null in an entry stored without it.
        { user: { id: other.publicUid, name: 'Candidate' }, rank: 1, score: 1.23, parts: { dist: 1, load: -0.2, active: 0.43, comp: 0 }, giving: 0.42, distance: '5' },
        { user: { id: hides.publicUid }, rank: 2, score: 0.76, parts: { dist: null, active: 0.5, comp: 0.26 }, giving: null, distance: null },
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
    await h.app.cache.set(h.app.keys.deckPreview(previewId), JSON.stringify({ ...ready, capped: 3 }));
    expect((await as(chief, 'GET', `/v1/admin/deck/preview/${previewId}`)).json()).toMatchObject({ status: 'ready', capped: 3 });
  });

  it('lists the figures the campaign page shows: live until the results are final, then the stored ones, read in one pipeline', async () => {
    type Figures = { sent: number; opened: number } | null;
    const ended = await draft();
    const sending = await draft();
    const final = await draft();
    const place = (id: string, status: number, stats: Record<string, unknown>) =>
      db.sql.query(
        `UPDATE push_campaigns SET status = $2::smallint, starts_at = now() - interval '2 hours', started_at = now() - interval '2 hours',
                finished_at = CASE WHEN $2::smallint = 3 THEN NULL ELSE now() - interval '1 hour' END, stats = $3::jsonb WHERE id = $1::integer`,
        [id, status, JSON.stringify(stats)],
      );
    // Ended, not final: the end of the send kept opened 0; two people opened it since.
    await place(ended.id, 4, { targeted: 3, sent: 2, devices: 2, opened: 0, tracked: 1, returned: null, final: false });
    await place(sending.id, 3, {});
    // Final: the stored figures, whatever Valkey still holds.
    await place(final.id, 4, { targeted: 6, sent: 5, devices: 5, opened: 4, tracked: 2, returned: 1, final: true });
    const k = h.app.keys;
    await h.redis.hset(k.campaignCounters(ended.id), { targeted: '3', sent: '2', devices: '2', tracked: '1' });
    await h.redis.pfadd(k.campaignOpens(ended.id), 'p1', 'p2');
    await h.redis.hset(k.campaignCounters(sending.id), { targeted: '4', sent: '1', devices: '1' });
    await h.redis.pfadd(k.campaignOpens(sending.id), 'p3');
    await h.redis.hset(k.campaignCounters(final.id), { targeted: '6', sent: '9', devices: '9' });
    await h.redis.pfadd(k.campaignOpens(final.id), 'p4', 'p5', 'p6', 'p7', 'p8', 'p9', 'p10');

    // Valkey: one pipeline for the page's rows, and no command of a campaign's own sent outside it.
    const pipelines = vi.spyOn(h.app.redis, 'pipeline');
    const multis = vi.spyOn(h.app.redis, 'multi');
    const direct = (['hgetall', 'hget', 'pfcount', 'exists'] as const).map((name) => vi.spyOn(h.app.redis, name));
    await as(chief, 'GET', '/v1/admin/campaigns?status=draft&limit=50');
    const [p0, m0] = [pipelines.mock.calls.length, multis.mock.calls.length];
    const list = await as(chief, 'GET', '/v1/admin/campaigns?limit=50');
    expect(list.statusCode, list.body).toBe(200);
    expect(statements(list)).toBe(1);
    expect(pipelines.mock.calls.length - p0).toBe(1);
    expect(multis.mock.calls.length - m0).toBe(0);
    for (const spy of direct) expect(spy.mock.calls.filter((args) => args.some((a) => String(a).includes('cmp:')))).toEqual([]);
    vi.restoreAllMocks();

    const items = list.json<{ items: { id: string; status: string; results: Figures }[] }>().items;
    const listed = (id: string) => items.find((i) => i.id === id)?.results;
    expect(listed(ended.id)).toEqual({ sent: 2, opened: 2 });
    expect(listed(sending.id)).toEqual({ sent: 1, opened: 1 });
    expect(listed(final.id)).toEqual({ sent: 5, opened: 4 });
    // Every campaign of the list reads as on its own page.
    for (const item of items) {
      const page = (await as(chief, 'GET', `/v1/admin/campaigns/${item.id}`)).json<{ campaign: { results: Figures } }>().campaign.results;
      expect(item.results, `campaign ${item.id} (${item.status})`).toEqual(page ? { sent: page.sent, opened: page.opened } : null);
    }
  });

  it('never shows more openers than people sent to, on the list and on the page alike', async () => {
    type Figures = { sent: number; opened: number } | null;
    const ended = await draft();
    const sending = await draft();
    const place = (id: string, status: number, stats: Record<string, unknown>) =>
      db.sql.query(
        `UPDATE push_campaigns SET status = $2::smallint, starts_at = now() - interval '2 hours', started_at = now() - interval '2 hours',
                finished_at = CASE WHEN $2::smallint = 3 THEN NULL ELSE now() - interval '1 hour' END, stats = $3::jsonb WHERE id = $1::integer`,
        [id, status, JSON.stringify(stats)],
      );
    const k = h.app.keys;
    // Ended, not final: one person counted as sent, two openers (a delivery counted as failed that still arrived).
    await place(ended.id, 4, { targeted: 2, sent: 1, failed: 1, opened: 0, final: false });
    await h.redis.hset(k.campaignCounters(ended.id), { targeted: '2', sent: '1', failed: '1', devices: '1' });
    await h.redis.pfadd(k.campaignOpens(ended.id), 'p1', 'p2');
    // Sending: a person opened before their batch's counts were written.
    await place(sending.id, 3, {});
    await h.redis.hset(k.campaignCounters(sending.id), { targeted: '3' });
    await h.redis.pfadd(k.campaignOpens(sending.id), 'p3');

    const items = (await as(chief, 'GET', '/v1/admin/campaigns?limit=50')).json<{ items: { id: string; results: Figures }[] }>().items;
    const page = async (id: string) => (await as(chief, 'GET', `/v1/admin/campaigns/${id}`)).json<{ campaign: { results: { sent: number; opened: number } } }>().campaign.results;
    expect(items.find((i) => i.id === ended.id)?.results).toEqual({ sent: 1, opened: 1 });
    expect(await page(ended.id)).toMatchObject({ sent: 1, opened: 1, failed: 1 });
    expect(items.find((i) => i.id === sending.id)?.results).toEqual({ sent: 0, opened: 0 });
    expect(await page(sending.id)).toMatchObject({ sent: 0, opened: 0 });
  });

  it('counts an open only with the proof of a person the campaign was sent to, always 204, with no statement', async () => {
    const recipient = await seedUser(h);
    const other = await seedUser(h);
    // A second recipient, whose own proof comes in shapes that are not the app's body (20 reports a minute each).
    const second = await seedUser(h);
    // The worker signs each push with the same derivation from the public-id key both processes hold.
    const key = campaignOpenKey(h.app.config.ids.publicKey);
    const id = '424242';
    const proof = (who: SeededUser, campaign = id) => campaignOpenSig(key, campaign, who.id);
    const opened = (who: SeededUser, body?: unknown, campaign = id) =>
      call(h, `/v1/campaigns/${campaign}/opened`, { method: 'POST', token: who.token, ...(body === undefined ? {} : { body }) });
    // A body sent as written (JSON text that is no object, or another media type the parsers take).
    const sent = (who: SeededUser, text: string, type = 'application/json') =>
      call(h, `/v1/campaigns/${id}/opened`, { method: 'POST', token: who.token, body: text, headers: { 'content-type': type } });
    // The app's body as the shared request fixture has it, carrying the given proof under the fixture's own keys.
    const fixture = JSON.parse(readFileSync(new URL('../../../packages/shared/fixtures/requests/campaign-opened.json', import.meta.url), 'utf8')) as Record<string, unknown>;
    const asTheApp = (sig: string) => Object.fromEntries(Object.keys(fixture).map((name) => [name, sig]));
    const openers = () => h.redis.pfcount(h.app.keys.campaignOpens(id));
    const quiet = (label: string, res: Awaited<ReturnType<typeof opened>>) => {
      expect(res.statusCode, `${label}: ${res.body}`).toBe(204);
      expect(statements(res), label).toBe(0);
    };

    // A campaign that never sent: even the right proof plants nothing.
    quiet('never sent', await opened(recipient, { openSig: proof(recipient) }));
    expect(await h.redis.exists(h.app.keys.campaignOpens(id))).toBe(0);

    await h.redis.hset(h.app.keys.campaignCounters(id), 'sent', '1');
    quiet('no body (an older app)', await opened(recipient));
    quiet('no proof', await opened(recipient, {}));
    quiet('a wrong proof', await opened(recipient, { openSig: 'AAAAAAAAAAAAAAAA' }));
    quiet('a malformed proof', await opened(recipient, { openSig: 'not a proof' }));
    quiet('a proof of another type', await opened(recipient, { openSig: 12 }));
    quiet('an overlong proof', await opened(recipient, { openSig: `${proof(recipient)}${'x'.repeat(300)}` }));
    quiet("the proof of another campaign", await opened(recipient, { openSig: proof(recipient, '424243') }));
    quiet("a non-recipient with a recipient's proof", await opened(other, { openSig: proof(recipient) }));
    quiet('a non-recipient without one', await opened(other, {}));
    // Any body the parsers take answers 204: JSON that is no object, the proof sent bare, plain text.
    for (const text of ['[]', `["${proof(second)}"]`, '"x"', `"${proof(second)}"`, '42', 'true', 'null']) {
      quiet(`the JSON body ${text}`, await sent(second, text));
    }
    quiet('a plain-text body', await sent(second, proof(second), 'text/plain'));
    // The request fixture's own proof is nobody's here.
    quiet('the request fixture', await opened(recipient, fixture));
    expect(await openers()).toBe(0);

    // The recipient's own proof, in the body the app builds, counts them, once however often it comes.
    quiet('the recipient', await opened(recipient, asTheApp(proof(recipient))));
    expect(await openers()).toBe(1);
    quiet('the recipient again', await opened(recipient, { openSig: proof(recipient) }));
    expect(await openers()).toBe(1);
    // A key beside the proof is ignored.
    quiet('the second recipient, with a key beside the proof', await opened(second, { openSig: proof(second), at: 1 }));
    expect(await openers()).toBe(2);
    // A test push carries campaign id 0, which the route never takes.
    expect((await opened(recipient, {}, '0')).statusCode).toBe(400);
    expect(await h.redis.exists(h.app.keys.campaignOpens('0'))).toBe(0);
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
