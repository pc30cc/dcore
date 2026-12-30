import { createHash } from 'node:crypto';
import { findBrandsDir, loadBrand, TEMPLATE_BRAND_ID } from '@app/config';
import { BROADCAST_CHANNEL, cityListSchema, locationResultSchema, meSchema, PUBLIC_UID_PATTERN, realtimeTokenSchema, travelResultSchema } from '@app/shared';
import { cellCentre, haversineKm, homeCell, IRAN_CITIES } from '@app/shared/server';
import { jwtVerify } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CityIndex, foldName, iranCities } from '../src/services/cities.js';
import { hasInfrastructure } from './support.js';
import { REALTIME_SECRET, call, migratedDatabase, problemExt, row, rows, seedUser, setAppConfig, startHarness, statements, type Harness, type SeededUser, type TestDatabase } from './accountSupport.js';

/** The bundled city table (no infrastructure needed). */
describe('city table', () => {
  const cities = CityIndex.bundled();

  it('finds cities by any of their names, best match first', () => {
    expect(cities.size).toBeGreaterThan(30_000);
    expect(cities.search('tehr', 'en')[0]).toEqual({ id: 112931, name: 'Tehran', country: 'IR', region: 'Tehran' });
    expect(cities.search('تهر', 'fa')[0]).toEqual({ id: 112931, name: 'تهران', country: 'IR', region: 'تهران' });
    expect(cities.search('istanbul', 'tr')[0]).toEqual({ id: 745044, name: 'İstanbul', country: 'TR' });
    expect(cities.search('İstanbul', 'en')[0]?.id).toBe(745044);
    expect(cities.search('استانبول', 'fa')[0]?.name).toBe('استانبول');
    expect(cities.search('a', 'en', ['TR']).every((c) => c.country === 'TR')).toBe(true);
    expect(cities.search('a', 'en')).toHaveLength(20);
    expect(cities.search('zzzzqqq', 'en')).toEqual([]);
  });

  it('holds Iran’s cities once, each with its province, found by an older or another name too', () => {
    const iran = iranCities();
    expect(iran).toHaveLength(IRAN_CITIES.length);
    expect(iran.every((city) => cities.get(city.id)?.province === city.province)).toBe(true);
    // The other countries' table holds none of them a second time.
    expect(cities.search('شیراز', 'fa', ['IR']).filter((c) => c.name === 'شیراز')).toHaveLength(1);
    expect(cities.search('کاشان', 'fa', ['IR'])[0]).toMatchObject({ name: 'کاشان', region: 'اصفهان' });
    expect(cities.search('kashan', 'tr', ['IR'])[0]).toMatchObject({ name: 'Kashan', region: 'İsfahan' });
    expect(cities.search('باختران', 'fa', ['IR'])[0]).toMatchObject({ name: 'کرمانشاه', region: 'کرمانشاه' });
    expect(cities.search('istanbul', 'fa', ['IR'])).toEqual([]);
    expect(cities.search('istanbul', 'fa', [])).toEqual([]);
  });

  it('gives a point the city its people would name: a capital reaches over the small towns behind it, and they keep their own streets', () => {
    const named = (lat: number, lng: number, countries?: string[]) => cities.cityAt({ lat, lng }, countries)?.fa;
    // The south, the north, the west and the east of Tehran.
    for (const [lat, lng] of [[35.592, 51.436], [35.804, 51.434], [35.745, 51.2], [35.735, 51.545]] as const) expect(named(lat, lng), `${lat} ${lng}`).toBe('تهران');
    expect(named(35.93, 51.525)).toBe('فشم');
    expect(named(35.846, 50.94)).toBe('کرج');
    expect(named(36.31, 59.37)).toBe('طرقبه');
    expect(named(29.8, 52.5)).toBe('صدرا');
    // Every city's own middle is its own.
    expect(iranCities().filter((city) => cities.cityAt(city, ['IR'])?.id !== city.id)).toEqual([]);
    // A desert is in no city, and a town across the border is nobody's when only Iran is served.
    expect(named(33.6, 54.6, ['IR'])).toBeUndefined();
    expect(cities.cityAt({ lat: 41.01, lng: 28.95 }, ['IR'])).toBeUndefined();
    expect(cities.cityAt({ lat: 41.01, lng: 28.95 })?.country).toBe('TR');
  });

  it('folds case, diacritics and Arabic letter forms', () => {
    expect(foldName('İzmir')).toBe('izmir');
    expect(foldName('Şanlıurfa')).toBe('sanliurfa');
    expect(foldName('كرمان')).toBe(foldName('کرمان'));
    expect(foldName('شهر‌کرد')).toBe('شهر کرد');
  });

  it('names the nearest city of a point, and nothing far from every city', () => {
    const near = cities.nearest({ lat: 35.7, lng: 51.4 }, 40);
    expect(near?.city.id).toBe(112931);
    expect(near?.km).toBeLessThan(5);
    expect(cities.nearest({ lat: -45, lng: -140 }, 400)).toBeUndefined();
  });

  it('lists every city within a distance of a point, nearest first, as a scan of the whole table would', () => {
    const tehran = cities.get(112931)!;
    const near = cities.within(tehran, 30);
    expect(near[0]).toEqual({ city: tehran, km: 0 });
    expect(near.length).toBeGreaterThan(10);
    expect(near.every((hit, i) => hit.km <= 30 && (i === 0 || near[i - 1]!.km <= hit.km))).toBe(true);
    expect(cities.within({ lat: -45, lng: -140 }, 30)).toEqual([]);

    // A made-up table clustered around hard places: the antimeridian, the far north, both poles.
    let seed = 7;
    const random = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
    const centres = [
      { lat: 0, lng: 179.9 },
      { lat: -12, lng: -179.95 },
      { lat: 41, lng: 29 },
      { lat: 70, lng: 10 },
      { lat: 89.8, lng: 0 },
      { lat: -89.9, lng: 45 },
    ];
    const records = centres.flatMap((centre, c) =>
      Array.from({ length: 400 }, (_, i) => {
        const lat = Math.max(-90, Math.min(89.999, centre.lat + (random() - 0.5) * 3));
        const lng = ((((centre.lng + (random() - 0.5) * 6 + 180) % 360) + 360) % 360) - 180;
        return { id: c * 1000 + i + 1, lat, lng, country: 'XX', population: i, name: `Place ${c}-${i}`, fa: '', tr: '', en: '' };
      }),
    );
    const made = new CityIndex(records);
    for (const centre of centres) {
      for (const km of [0, 5, 30, 120, 400]) {
        const scan = records
          .map((city) => ({ city, km: haversineKm(centre, city) }))
          .filter((hit) => hit.km <= km)
          .sort((a, b) => a.km - b.km || a.city.id - b.city.id)
          .map((hit) => hit.city.id);
        expect(made.within(centre, km).map((hit) => hit.city.id), `${centre.lat},${centre.lng} ${km} km`).toEqual(scan);
      }
    }
  });
});

describe.skipIf(!hasInfrastructure)('location, devices and the realtime token', () => {
  let db: TestDatabase;
  let h: Harness;
  /** A position inside Tehran with digits a cell centre never has. */
  const POSITION = { lat: 35.712345, lng: 51.398765 };
  const PUSH_TOKEN = 'fcm-token-ffd39ac1e2b74c5aa8f0-' + 'x'.repeat(100);

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startHarness(db);
  }, 60_000);
  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  describe('PUT /v1/me/location', () => {
    it('keeps the cell and its centre only: one statement for a new cell, none for the same one', async () => {
      const user = await seedUser(h, { name: 'Sam', country: null });
      const first = await call(h, '/v1/me/location', { method: 'PUT', token: user.token, body: { ...POSITION, accuracyM: 30, source: 'gps' } });
      expect(first.statusCode).toBe(200);
      expect(statements(first)).toBe(1);
      expect(locationResultSchema.strict().parse(first.json())).toEqual({ city: { id: 112931, name: 'Tehran' }, country: 'IR' });

      const cell = homeCell(POSITION);
      const centre = cellCentre(cell);
      const stored = await row<{ home_h3: string; lat: number; lng: number; source: number; home_city_id: number; country: string }>(
        db,
        'SELECT home_h3::text, ST_Y(home_geo::geometry) AS lat, ST_X(home_geo::geometry) AS lng, source, home_city_id, country FROM user_locations WHERE user_id = $1',
        [user.id],
      );
      expect(stored).toMatchObject({ home_h3: cell, source: 1, home_city_id: 112931, country: 'IR' });
      expect(stored.lat).toBeCloseTo(centre.lat, 9);
      expect(stored.lng).toBeCloseTo(centre.lng, 9);
      expect(Math.abs(stored.lat - POSITION.lat) + Math.abs(stored.lng - POSITION.lng)).toBeGreaterThan(1e-5);
      // The account's own country is filled in from it.
      expect((await row<{ country: string }>(db, 'SELECT country FROM users WHERE id = $1', [user.id])).country).toBe('IR');
      // The discovery row (if any) carries the same centre; no column anywhere holds the position.
      const raw = await rows<{ table: string }>(
        db,
        `SELECT c.relname AS table FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r'`,
      );
      for (const { table } of raw) {
        const hits = await rows(db, `SELECT 1 FROM public.${table} t WHERE t::text LIKE '%35.7123%' OR t::text LIKE '%51.3987%' LIMIT 1`);
        expect(hits, table).toHaveLength(0);
      }

      // A few metres away, same cell: nothing written, no limit spent.
      const again = await call(h, '/v1/me/location', { method: 'PUT', token: user.token, body: { lat: POSITION.lat + 0.0001, lng: POSITION.lng, source: 'gps' } });
      expect(again.statusCode).toBe(200);
      expect(statements(again)).toBe(0);

      // Another cell within the minute: refused; after it, one statement.
      const moved = { lat: 35.75, lng: 51.25, source: 'gps' };
      const early = await call(h, '/v1/me/location', { method: 'PUT', token: user.token, body: moved });
      expect(early.statusCode).toBe(429);
      expect(early.json()).toMatchObject({ code: 'rate_limited', retryAfterSeconds: expect.any(Number) as number });
      await h.redis.del(`${h.prefix}rl:loc:${user.id}`);
      const later = await call(h, '/v1/me/location', { method: 'PUT', token: user.token, body: moved });
      expect(later.statusCode).toBe(200);
      expect(statements(later)).toBe(1);
      expect((await row<{ home_h3: string }>(db, 'SELECT home_h3::text FROM user_locations WHERE user_id = $1', [user.id])).home_h3).toBe(homeCell(moved as { lat: number; lng: number }));
    });

    it('takes a city picked by hand as its cell, and refuses unknown cities and unserved places', async () => {
      const user = await seedUser(h, { name: 'Ada' });
      const res = await call(h, '/v1/me/location', { method: 'PUT', token: user.token, body: { source: 'city', cityId: 745044 }, headers: { 'accept-language': 'fa' } });
      expect(res.json()).toEqual({ city: { id: 745044, name: 'استانبول' }, country: 'TR' });
      expect((await row<{ source: number; home_city_id: number }>(db, 'SELECT source, home_city_id FROM user_locations WHERE user_id = $1', [user.id]))).toEqual({ source: 2, home_city_id: 745044 });
      const other = await seedUser(h, { name: 'Bo' });
      expect((await call(h, '/v1/me/location', { method: 'PUT', token: other.token, body: { source: 'city', cityId: 1 } })).json()).toMatchObject({ code: 'field_invalid' });
      expect((await call(h, '/v1/me/location', { method: 'PUT', token: other.token, body: { lat: -45, lng: -140, source: 'gps' } })).json()).toMatchObject({ code: 'field_invalid' });
      expect((await call(h, '/v1/me/location', { method: 'PUT', token: other.token, body: { source: 'gps' } })).json()).toMatchObject({ code: 'validation_failed' });
    });
  });

  describe('PUT and DELETE /v1/me/travel', () => {
    const ISTANBUL = 745044;
    const ANKARA = 323786;
    const DAY_MS = 86_400_000;

    async function traveller(name: string, options: { premium?: boolean; home?: boolean } = {}): Promise<SeededUser> {
      const user = await seedUser(h, { name });
      if (options.home !== false) {
        const home = await call(h, '/v1/me/location', { method: 'PUT', token: user.token, body: { ...POSITION, source: 'gps' } });
        expect(home.statusCode, home.body).toBe(200);
      }
      if (options.premium !== false) {
        await db.sql.query(
          `INSERT INTO subscriptions (user_id, started_at, expires_at, plan_id, store, status)
           SELECT $1, now(), now() + interval '30 days', id, 0, 4 FROM plans WHERE key = 'premium'`,
          [user.id],
        );
      }
      return user;
    }

    async function travelRow(user: SeededUser) {
      return row<{ travel_h3: string | null; travel_city_id: number | null; travel_country: string | null; until_ms: string | null; lat: number | null; lng: number | null }>(
        db,
        `SELECT travel_h3::text, travel_city_id, travel_country, floor(extract(epoch FROM travel_until) * 1000)::text AS until_ms,
                ST_Y(travel_geo::geometry) AS lat, ST_X(travel_geo::geometry) AS lng
           FROM user_locations WHERE user_id = $1`,
        [user.id],
      );
    }

    it('places a premium account at the city\'s cell for the days asked, in one statement, and empties its prepared deck', async () => {
      const user = await traveller('Tia');
      await h.app.cache.set(`${h.prefix}deck:${user.id}`, 'x');
      await h.app.cache.set(`${h.prefix}deckm:${user.id}`, 'x');
      const before = Date.now();
      const res = await call(h, '/v1/me/travel', { method: 'PUT', token: user.token, body: { cityId: ISTANBUL, days: 3 }, headers: { 'accept-language': 'fa' } });
      expect(res.statusCode, res.body).toBe(200);
      // Cold: the own view, the plan and the write.
      expect(statements(res)).toBe(3);
      const body = travelResultSchema.strict().parse(res.json());
      expect(body).toMatchObject({ city: { id: 112931, name: 'تهران' }, country: 'IR', source: 'gps', travel: { city: { id: ISTANBUL, name: 'استانبول' } } });
      const until = new Date(body.travel!.until).getTime();
      expect(until).toBeGreaterThanOrEqual(before + 3 * DAY_MS - 1_000);
      expect(until).toBeLessThanOrEqual(Date.now() + 3 * DAY_MS + 1_000);

      const stored = await travelRow(user);
      const city = h.app.cities.get(ISTANBUL)!;
      const cell = homeCell({ lat: city.lat, lng: city.lng });
      expect(stored).toMatchObject({ travel_h3: cell, travel_city_id: ISTANBUL, travel_country: 'TR' });
      expect(Number(stored.until_ms)).toBe(until);
      expect(stored.lat).toBeCloseTo(cellCentre(cell).lat, 9);
      expect(stored.lng).toBeCloseTo(cellCentre(cell).lng, 9);
      expect(await h.app.cache.exists(`${h.prefix}deck:${user.id}`, `${h.prefix}deckm:${user.id}`)).toBe(0);

      // /v1/me tells it (the view was rebuilt after the change).
      const me = meSchema.parse((await call(h, '/v1/me', { token: user.token })).json());
      expect(me.location).toEqual({ city: { id: 112931, name: 'Tehran' }, country: 'IR', source: 'gps', travel: { city: { id: ISTANBUL, name: 'Istanbul' }, until: body.travel!.until } });

      // Warm: the write alone.
      await h.redis.del(`${h.prefix}rl:travel:${user.id}`);
      const again = await call(h, '/v1/me/travel', { method: 'PUT', token: user.token, body: { cityId: ANKARA } });
      expect(again.statusCode, again.body).toBe(200);
      expect(statements(again)).toBe(1);
      const ankara = travelResultSchema.parse(again.json());
      expect(ankara.travel?.city.id).toBe(ANKARA);
      // The default stay is a week.
      expect(new Date(ankara.travel!.until).getTime() - Date.now()).toBeGreaterThan(7 * DAY_MS - 60_000);
    });

    it('allows one change a minute and ten a day', async () => {
      const user = await traveller('Uma');
      expect((await call(h, '/v1/me/travel', { method: 'PUT', token: user.token, body: { cityId: ISTANBUL } })).statusCode).toBe(200);
      const early = await call(h, '/v1/me/travel', { method: 'PUT', token: user.token, body: { cityId: ANKARA } });
      expect(early.statusCode).toBe(429);
      expect(problemExt('rate_limited', early.json())['retryAfterSeconds']).toEqual(expect.any(Number));
      expect((await travelRow(user)).travel_city_id).toBe(ISTANBUL);
      await h.redis.set(`${h.prefix}rl:travel:d:${user.id}`, '10', 'EX', 3_600);
      await h.redis.del(`${h.prefix}rl:travel:${user.id}`);
      const tenth = await call(h, '/v1/me/travel', { method: 'PUT', token: user.token, body: { cityId: ANKARA } });
      expect(tenth.statusCode).toBe(429);
      expect(problemExt('rate_limited', tenth.json())['retryAfterSeconds']).toBeGreaterThan(60);
    });

    it('needs the plan, a home location, a known city in a served country and a stay of 1 to 14 days', async () => {
      const free = await traveller('Vic', { premium: false });
      const refused = await call(h, '/v1/me/travel', { method: 'PUT', token: free.token, body: { cityId: ISTANBUL } });
      expect(refused.statusCode).toBe(403);
      expect(problemExt('entitlement_required', refused.json())['feature']).toBe('travel_mode');
      expect((await travelRow(free)).travel_h3).toBeNull();

      const homeless = await traveller('Wen', { home: false });
      expect((await call(h, '/v1/me/travel', { method: 'PUT', token: homeless.token, body: { cityId: ISTANBUL } })).json()).toMatchObject({ code: 'location_required' });

      const user = await traveller('Xia');
      expect((await call(h, '/v1/me/travel', { method: 'PUT', token: user.token, body: { cityId: 1 } })).json()).toMatchObject({ code: 'field_invalid' });
      for (const body of [{ cityId: ISTANBUL, days: 0 }, { cityId: ISTANBUL, days: 15 }, { cityId: ISTANBUL, lat: 41 }, {}]) {
        expect((await call(h, '/v1/me/travel', { method: 'PUT', token: user.token, body })).statusCode, JSON.stringify(body)).toBe(400);
      }
      const onboarding = await seedUser(h, { name: 'Yan', status: 1 });
      expect((await call(h, '/v1/me/travel', { method: 'PUT', token: onboarding.token, body: { cityId: ISTANBUL } })).json()).toMatchObject({ code: 'onboarding_incomplete' });

      const countries = h.app.cfg.get().app['signup.countries'];
      await setAppConfig(h, 'signup.countries', { ...countries, countries: [...countries.countries.filter((c) => c.code !== 'TR'), { code: 'TR', allowed: false, unit: 'km', language: null }] });
      try {
        const closed = await call(h, '/v1/me/travel', { method: 'PUT', token: user.token, body: { cityId: ISTANBUL } });
        expect(closed.json()).toMatchObject({ code: 'country_not_supported' });
      } finally {
        await setAppConfig(h, 'signup.countries', countries);
      }
      expect((await travelRow(user)).travel_h3).toBeNull();
    });

    it('ends a stay at once without the plan, and writes nothing when none runs', async () => {
      const user = await traveller('Zoe');
      expect((await call(h, '/v1/me/travel', { method: 'PUT', token: user.token, body: { cityId: ISTANBUL } })).statusCode).toBe(200);
      await db.sql.query(`DELETE FROM subscriptions WHERE user_id = $1`, [user.id]);
      await h.app.cache.set(`${h.prefix}deck:${user.id}`, 'x');
      const ended = await call(h, '/v1/me/travel', { method: 'DELETE', token: user.token });
      expect(ended.statusCode, ended.body).toBe(200);
      expect(travelResultSchema.strict().parse(ended.json())).toEqual({ city: { id: 112931, name: 'Tehran' }, country: 'IR', source: 'gps' });
      expect(await travelRow(user)).toMatchObject({ travel_h3: null, travel_city_id: null, travel_country: null, until_ms: null, lat: null });
      expect(await h.app.cache.exists(`${h.prefix}deck:${user.id}`)).toBe(0);
      expect(meSchema.parse((await call(h, '/v1/me', { token: user.token })).json()).location?.travel).toBeUndefined();

      const none = await call(h, '/v1/me/travel', { method: 'DELETE', token: user.token });
      expect(none.statusCode).toBe(200);
      expect(statements(none)).toBe(1);
    });

    it('does not show a stay past its end, before the worker clears it', async () => {
      const user = await traveller('Ari');
      expect((await call(h, '/v1/me/travel', { method: 'PUT', token: user.token, body: { cityId: ISTANBUL, days: 1 } })).statusCode).toBe(200);
      await db.sql.query(`UPDATE user_locations SET travel_until = now() - interval '1 minute' WHERE user_id = $1`, [user.id]);
      await h.redis.incr(`${h.prefix}mev:${user.id}`);
      const me = meSchema.parse((await call(h, '/v1/me', { token: user.token })).json());
      expect(me.location).toEqual({ city: { id: 112931, name: 'Tehran' }, country: 'IR', source: 'gps' });
    });
  });

  describe('a city picked by hand after sign-up', () => {
    it('moves the home once a week; a position from the phone and sign-up are never held back', async () => {
      const user = await seedUser(h, { name: 'Bea' });
      await h.app.cache.set(`${h.prefix}deck:${user.id}`, 'x');
      const first = await call(h, '/v1/me/location', { method: 'PUT', token: user.token, body: { source: 'city', cityId: 745044 } });
      expect(first.statusCode, first.body).toBe(200);
      // Cold: the own view and the write.
      expect(statements(first)).toBe(2);
      expect(await h.app.cache.exists(`${h.prefix}deck:${user.id}`)).toBe(0);
      expect(await h.redis.ttl(`${h.prefix}rl:locm:${user.id}`)).toBeGreaterThan(7 * 86_400 - 60);

      // The same city again changes nothing and is not refused.
      expect((await call(h, '/v1/me/location', { method: 'PUT', token: user.token, body: { source: 'city', cityId: 745044 } })).statusCode).toBe(200);
      await h.redis.del(`${h.prefix}rl:loc:${user.id}`);
      const second = await call(h, '/v1/me/location', { method: 'PUT', token: user.token, body: { source: 'city', cityId: 323786 } });
      expect(second.statusCode).toBe(429);
      expect(problemExt('rate_limited', second.json())['retryAfterSeconds']).toBeGreaterThan(6 * 86_400);
      expect((await row<{ home_city_id: number }>(db, 'SELECT home_city_id FROM user_locations WHERE user_id = $1', [user.id])).home_city_id).toBe(745044);
      // The minute limiter was not spent by the refusal: the phone's position goes through at once.
      const gps = await call(h, '/v1/me/location', { method: 'PUT', token: user.token, body: { ...POSITION, source: 'gps' } });
      expect(gps.statusCode, gps.body).toBe(200);
      expect((await row<{ home_city_id: number; source: number }>(db, 'SELECT home_city_id, source FROM user_locations WHERE user_id = $1', [user.id]))).toEqual({ home_city_id: 112931, source: 1 });

      // An account still signing up picks as often as the minute allows.
      const newcomer = await seedUser(h, { name: 'Cal', status: 1 });
      expect((await call(h, '/v1/me/location', { method: 'PUT', token: newcomer.token, body: { source: 'city', cityId: 745044 } })).statusCode).toBe(200);
      await h.redis.del(`${h.prefix}rl:loc:${newcomer.id}`);
      expect((await call(h, '/v1/me/location', { method: 'PUT', token: newcomer.token, body: { source: 'city', cityId: 323786 } })).statusCode).toBe(200);
      expect(await h.redis.exists(`${h.prefix}rl:locm:${newcomer.id}`)).toBe(0);
    });
  });

  describe('GET /v1/cities', () => {
    it('searches the bundled table in the request language without a statement', async () => {
      const user = await seedUser(h, { name: 'Ida' });
      const res = await call(h, '/v1/cities?q=tabr', { token: user.token, headers: { 'accept-language': 'fa' } });
      expect(res.statusCode).toBe(200);
      expect(statements(res)).toBe(0);
      const list = cityListSchema.strict().parse(res.json());
      expect(list.items[0]).toEqual({ id: 113646, name: 'تبریز', country: 'IR', region: 'آذربایجان شرقی' });
      expect(cityListSchema.parse((await call(h, '/v1/cities?q=a&country=TR', { token: user.token })).json()).items.every((c) => c.country === 'TR')).toBe(true);
      expect((await call(h, '/v1/cities?q=', { token: user.token })).statusCode).toBe(400);
    });
  });

  describe('PUT /v1/devices/current', () => {
    it('writes a change in one transaction and an unchanged state with no statement', async () => {
      const user = await seedUser(h, { name: 'Lu' });
      const body = { pushToken: PUSH_TOKEN, notificationsEnabled: true, appVersion: '1.4.2', locale: 'fa' };
      const first = await call(h, '/v1/devices/current', { method: 'PUT', token: user.token, body, client: 'bazaar/12031' });
      expect(first.statusCode).toBe(204);
      expect(statements(first)).toBe(2);
      const device = await row<{ push_token: string; push_token_hash: Buffer; app_version: number; locale: string; disabled_at: Date | null }>(
        db,
        'SELECT push_token, push_token_hash, app_version, locale, disabled_at FROM devices WHERE id = $1',
        [user.deviceId],
      );
      expect(device).toMatchObject({ push_token: PUSH_TOKEN, app_version: 12031, locale: 'fa', disabled_at: null });
      expect(device.push_token_hash.equals(createHash('sha256').update(PUSH_TOKEN).digest())).toBe(true);

      const same = await call(h, '/v1/devices/current', { method: 'PUT', token: user.token, body, client: 'bazaar/12031' });
      expect(same.statusCode).toBe(204);
      expect(statements(same)).toBe(0);
      // Not even Valkey keeps the token.
      const stored = await h.redis.get(`${h.prefix}dev:${user.deviceId}`);
      expect(stored).not.toContain('fcm');

      // The same token on another account's device (a shared phone) moves there.
      const other = await seedUser(h, { name: 'Mo' });
      const moved = await call(h, '/v1/devices/current', { method: 'PUT', token: other.token, body, client: 'bazaar/12031' });
      expect(moved.statusCode).toBe(204);
      expect((await row<{ push_token: string | null }>(db, 'SELECT push_token FROM devices WHERE id = $1', [user.deviceId])).push_token).toBeNull();
      expect((await row<{ push_token: string | null }>(db, 'SELECT push_token FROM devices WHERE id = $1', [other.deviceId])).push_token).toBe(PUSH_TOKEN);

      // No push on this phone (or notifications off): one statement.
      const none = await call(h, '/v1/devices/current', { method: 'PUT', token: other.token, body: { ...body, pushToken: null, notificationsEnabled: false }, client: 'bazaar/12031' });
      expect(none.statusCode).toBe(204);
      expect(statements(none)).toBe(1);
      const cleared = await row<{ push_token: string | null; disabled_at: Date | null }>(db, 'SELECT push_token, disabled_at FROM devices WHERE id = $1', [other.deviceId]);
      expect(cleared.push_token).toBeNull();
      expect(cleared.disabled_at).not.toBeNull();
    });

    it('refuses a session without its own device row', async () => {
      const user = await seedUser(h, { name: 'Jo' });
      const stranger = await seedUser(h, { name: 'Kai' });
      const { token } = await h.app.tokens.issue({ kind: 'app', subject: user.publicUid, sessionId: user.sessionId, deviceId: stranger.deviceId, storeCode: 2 });
      const body = { pushToken: null, notificationsEnabled: true, appVersion: '1.0.0', locale: 'en' };
      expect((await call(h, '/v1/devices/current', { method: 'PUT', token, body })).statusCode).toBe(404);
      const { token: noDevice } = await h.app.tokens.issue({ kind: 'app', subject: user.publicUid, sessionId: user.sessionId, storeCode: 2 });
      expect((await call(h, '/v1/devices/current', { method: 'PUT', token: noDevice, body })).statusCode).toBe(400);
    });
  });

  describe('POST /v1/realtime/token', () => {
    it('signs a Centrifugo token for the personal channel without a statement', async () => {
      const user = await seedUser(h, { name: 'Rin' });
      const res = await call(h, '/v1/realtime/token', { method: 'POST', token: user.token });
      expect(res.statusCode).toBe(200);
      expect(statements(res)).toBe(0);
      const body = realtimeTokenSchema.strict().parse(res.json());
      expect(body.channel).toBe(`user:#${user.publicUid}`);
      // The shared channel, named by the server so the app never builds it.
      expect(body.broadcast).toBe(BROADCAST_CHANNEL);
      expect(body.wsUrl).toBe('wss://rt.example.com/connection/websocket');
      const { payload, protectedHeader } = await jwtVerify(body.token, new TextEncoder().encode(REALTIME_SECRET), { algorithms: ['HS256'] });
      expect(protectedHeader.alg).toBe('HS256');
      // Exactly these: `channels`, `subs` or `channel` would subscribe past the check, `info` would reach peers.
      expect(Object.keys(payload).sort()).toEqual(['exp', 'iat', 'meta', 'sub']);
      for (const claim of ['channels', 'subs', 'channel', 'info', 'b64info', 'expire_at']) expect(payload, claim).not.toHaveProperty(claim);
      // The session and the access token's issue time, which the subscribe check reads the deny list with.
      const meta = payload['meta'] as Record<string, unknown>;
      expect(Object.keys(meta).sort()).toEqual(['ati', 'sid']);
      expect(meta['sid']).toBe(user.sessionId);
      const [, accessPayload] = user.token.split('.');
      const access = JSON.parse(Buffer.from(accessPayload!, 'base64url').toString('utf8')) as { iat: number };
      expect(meta['ati']).toBe(access.iat);
      expect(payload.sub).toMatch(PUBLIC_UID_PATTERN);
      expect(payload.sub).toBe(user.publicUid);
      expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBe(3_600);
      expect(new Date(body.expiresAt).getTime()).toBe((payload.exp ?? 0) * 1_000);
    });

    it('answers 503 while realtime is not configured', async () => {
      const other = await startHarness(db, { CENTRIFUGO_TOKEN_HMAC_SECRET: undefined });
      try {
        const user = await seedUser(other, { name: 'Zed' });
        expect((await call(other, '/v1/realtime/token', { method: 'POST', token: user.token })).json()).toMatchObject({ code: 'service_unavailable' });
      } finally {
        await other.close();
      }
    });
  });

  describe('privacy', () => {
    it('kept no coordinate, push token or refresh token in any log line of this suite', () => {
      const text = h.logs.join('\n');
      expect(text.length).toBeGreaterThan(0);
      for (const needle of ['35.7123', '51.3987', '35.75', '51.25', 'fcm-token', 'rt1.']) expect(text, needle).not.toContain(needle);
      // Only JSON lines, each with a level.
      for (const line of h.logs) expect(z.object({ level: z.number() }).safeParse(JSON.parse(line)).success).toBe(true);
    });
  });
});

/** A brand for one country: nobody is asked for a country, and nobody lives or travels outside it. */
describe.skipIf(!hasInfrastructure)('a brand for Iran alone', () => {
  const ISTANBUL = 745044;
  let db: TestDatabase;
  let h: Harness;

  beforeAll(async () => {
    db = await migratedDatabase();
    const brand = { ...loadBrand({ brandId: TEMPLATE_BRAND_ID, brandsDir: findBrandsDir(import.meta.dirname) }), countries: ['IR'] };
    h = await startHarness(db, {}, { accountServices: { brand } });
  }, 60_000);
  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  const put = (user: SeededUser, url: string, body: unknown) => call(h, url, { method: 'PUT', token: user.token, body, headers: { 'accept-language': 'fa' } });
  const home = (user: SeededUser) => rows<{ home_city_id: number | null; country: string }>(db, 'SELECT home_city_id, country FROM user_locations WHERE user_id = $1', [user.id]);

  it('finds only its own cities, with their provinces', async () => {
    const user = await seedUser(h, { name: 'Ida' });
    const list = async (query: string) => cityListSchema.strict().parse((await call(h, `/v1/cities?q=${encodeURIComponent(query)}`, { token: user.token, headers: { 'accept-language': 'fa' } })).json()).items;
    expect((await list('رشت'))[0]).toMatchObject({ name: 'رشت', country: 'IR', region: 'گیلان' });
    expect(await list('استانبول')).toEqual([]);
    expect(cityListSchema.parse((await call(h, '/v1/cities?q=a&country=TR', { token: user.token })).json()).items).toEqual([]);
  });

  it('keeps a home inside the country and answers country_not_supported outside it, at sign-up and after', async () => {
    for (const status of [1, 3]) {
      const user = await seedUser(h, { name: 'Sam', country: null, status });
      const abroad = await put(user, '/v1/me/location', { lat: 41.01, lng: 28.95, source: 'gps' });
      expect(abroad.statusCode, abroad.body).toBe(403);
      expect(abroad.json()).toMatchObject({ code: 'country_not_supported' });
      expect((await put(user, '/v1/me/location', { source: 'city', cityId: ISTANBUL })).json()).toMatchObject({ code: 'country_not_supported' });
      expect(await home(user)).toEqual([]);
      const here = await put(user, '/v1/me/location', { lat: 35.592, lng: 51.436, source: 'gps' });
      expect(here.json()).toEqual({ city: { id: 112931, name: 'تهران' }, country: 'IR' });
      expect(await home(user)).toEqual([{ home_city_id: 112931, country: 'IR' }]);
    }
  });

  it('names no city in a desert of the country, and the nearest of its own beside a border', async () => {
    const desert = await seedUser(h, { name: 'Dar', country: null });
    expect((await put(desert, '/v1/me/location', { lat: 33.6, lng: 54.6, source: 'gps' })).json()).toEqual({ country: 'IR' });
    // Eleven kilometres from a town across the border, twenty from one on this side.
    const border = await seedUser(h, { name: 'Baz', country: null });
    expect((await put(border, '/v1/me/location', { lat: 39.5, lng: 44.2, source: 'gps' })).json()).toMatchObject({ country: 'IR', city: { name: 'آواجیق' } });
  });

  it('lets nobody travel to a city outside it', async () => {
    const user = await seedUser(h, { name: 'Tia' });
    expect((await put(user, '/v1/me/location', { source: 'city', cityId: 112931 })).statusCode).toBe(200);
    await db.sql.query(
      `INSERT INTO subscriptions (user_id, started_at, expires_at, plan_id, store, status)
       SELECT $1, now(), now() + interval '30 days', id, 0, 4 FROM plans WHERE key = 'premium'`,
      [user.id],
    );
    expect((await put(user, '/v1/me/travel', { cityId: ISTANBUL })).json()).toMatchObject({ code: 'country_not_supported' });
    const shiraz = h.app.cities.search('شیراز', 'fa', ['IR'])[0]!;
    expect((await put(user, '/v1/me/travel', { cityId: shiraz.id })).json()).toMatchObject({ travel: { city: { id: shiraz.id, name: 'شیراز' } } });
  });

  it('asks for no country: a country field is off whatever the catalogue says, a place field stands', async () => {
    await db.sql.query(`INSERT INTO profile_field_defs (type, key, i18n) VALUES (5, 'birth_country', '{"en": "Country of birth"}'), (6, 'origin', '{"en": "From"}')`);
    await h.app.cfg.reload();
    const config = (await call(h, '/v1/config?store=bazaar&locale=en')).json<{ catalog: { fields: { key: string; kind: string }[] } }>();
    expect(config.catalog.fields.map((field) => [field.key, field.kind])).toEqual([['origin', 'place']]);
  });
});
