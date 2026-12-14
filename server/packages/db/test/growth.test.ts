import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { campaignChunk, campaignEstimate, campaignTargets, createPool, instrumentPool, runMigrations, statementCounter, type Pool } from '../src/index.js';
import { createTempDatabase, hasDatabase, type TempDatabase } from './support.js';

/**
 * Growth's SQL: the campaign walk over the opted-in index (eligibility,
 * chunk boundaries, one statement each), the estimate, the send-time check,
 * home-city segments in all three, the campaign table's rules and the
 * 200-flag cap.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const CELL = '608692970769612799';
const POINT = 'ST_SetSRID(ST_MakePoint(-122.42, 37.77), 4326)::geography';
const TEHRAN = 112931;
const TABRIZ = 113646;

describe.skipIf(!hasDatabase)('growth SQL', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let pool: Pool;
  let next = 1_000_000_000_000n;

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
    pool = instrumentPool(createPool({ connectionString: db.url, applicationName: 'db-growth-test', max: 2 }));
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
  });

  async function person(options: { offers?: boolean; consent?: boolean; test?: boolean; store?: number; token?: boolean; country?: string } = {}): Promise<string> {
    next += 1n;
    const id = String(next);
    const device = String(next + 500_000_000n);
    await client.query(`INSERT INTO users (id, status, birth_date, gender, country, flags, notify_flags) VALUES ($1, 3, '1990-01-01', 1, $2, $3, $4)`, [
      id,
      options.country ?? 'IR',
      options.test ? 1 : 0,
      options.offers === false ? 15 : 31,
    ]);
    await client.query(
      `INSERT INTO devices (id, user_id, app_version, platform, store, fingerprint_hash, locale, push_token, push_token_hash)
       VALUES ($1, $2, 1, 1, $3, $4, 'fa', $5::text, CASE WHEN $5::text IS NULL THEN NULL ELSE sha256(convert_to($5::text, 'UTF8')) END)`,
      [device, id, options.store ?? 2, randomBytes(32), options.token === false ? null : `t${id}`],
    );
    await client.query(`INSERT INTO sessions (id, user_id, device_id, expires_at, store, refresh_hash) VALUES ($1, $2, $3, now() + interval '1 day', $4, $5)`, [
      String(next + 900_000_000n),
      id,
      device,
      options.store ?? 2,
      randomBytes(32),
    ]);
    if (options.consent !== false) await client.query(`INSERT INTO user_consents (user_id, kind, version) VALUES ($1, 6, 1)`, [id]);
    return id;
  }

  const segment = { store: 2, countries: null, genders: null, plans: null, inactiveMin: null, inactiveMax: null, cities: null };

  /** The person's home: a city of the bundled table (the cell and point are any valid ones). */
  async function home(id: string, city: number): Promise<void> {
    await client.query(`INSERT INTO user_locations (user_id, home_h3, home_city_id, source, country, home_geo) VALUES ($1, $2, $3, 1, 'IR', ${POINT})`, [id, CELL, city]);
  }

  it('walks only opted-in eligible people of the store, in chunks by id, one statement each', async () => {
    const a = await person();
    const b = await person({ token: false });
    await person({ offers: false });
    await person({ consent: false });
    await person({ test: true });
    await person({ store: 1 });
    const c = await person({ country: 'TR' });
    const { result, tally } = await statementCounter.measure(() => campaignChunk(pool, segment, '0', 2));
    expect(tally.statements).toBe(1);
    // Two index entries read (offers on); among them a (pushable) and b (no token).
    expect(result.scanned).toBe(2);
    expect(result.rows.map((r) => [r.u, r.d])).toEqual([
      [a, true],
      [b, false],
    ]);
    const rest = await campaignChunk(pool, { ...segment, countries: ['IR'] }, result.lastId!, 100);
    expect(rest.rows.map((r) => r.u)).not.toContain(c);
    const all = await campaignChunk(pool, segment, '0', 100);
    expect(all.rows.map((r) => r.u)).toEqual([a, b, c]);
    expect(all.rows[0]).toMatchObject({ l: 'en', dl: 'fa', co: 'IR', c: null });

    const estimate = await campaignEstimate(pool, segment, 20_000);
    expect(estimate).toEqual({ exact: true, matched: 3, reachable: 2, fa: 2, en: 0, tr: 0 });

    const targets = await campaignTargets(pool, [a, b, c], 2, false, null);
    expect(targets.map((t) => [t.u, t.d.length])).toEqual([
      [a, 1],
      [b, 0],
      [c, 1],
    ]);
    await client.query(`UPDATE user_consents SET withdrawn_at = now() WHERE user_id = $1`, [a]);
    expect((await campaignTargets(pool, [a], 2, false, null)).map((t) => t.u)).toEqual([]);
  });

  it('keeps only people of the named home cities in the walk, the estimate and the send-time check, in the statements they already run', async () => {
    const inTehran = await person();
    const inTabriz = await person();
    const unplaced = await person();
    const visiting = await person();
    await home(inTehran, TEHRAN);
    await home(inTabriz, TABRIZ);
    // At home in Tabriz, on a stay in Tehran: only the home city counts.
    await home(visiting, TABRIZ);
    await client.query(
      `UPDATE user_locations SET travel_until = now() + interval '1 day', travel_h3 = home_h3, travel_geo = home_geo, travel_country = 'IR', travel_city_id = $2 WHERE user_id = $1`,
      [visiting, TEHRAN],
    );
    const tehran = { ...segment, cities: [TEHRAN] };

    const { result: walk, tally: walked } = await statementCounter.measure(() => campaignChunk(pool, tehran, '0', 1_000));
    expect(walked.statements).toBe(1);
    expect(walk.rows.map((r) => [r.u, r.c])).toEqual([[inTehran, TEHRAN]]);
    // The scan still reads every opted-in index entry: the city is a condition on the people it finds.
    const everyone = await campaignChunk(pool, segment, '0', 1_000);
    expect(walk.scanned).toBe(everyone.scanned);
    expect(everyone.rows.map((r) => r.u)).toEqual(expect.arrayContaining([inTehran, inTabriz, unplaced, visiting]));
    expect((await campaignChunk(pool, { ...segment, cities: [TABRIZ, TEHRAN] }, '0', 1_000)).rows.map((r) => r.u)).toEqual([inTehran, inTabriz, visiting]);
    // With the countries: both conditions hold.
    expect((await campaignChunk(pool, { ...tehran, countries: ['TR'] }, '0', 1_000)).rows).toEqual([]);
    expect((await campaignChunk(pool, { ...tehran, countries: ['IR'] }, '0', 1_000)).rows.map((r) => r.u)).toEqual([inTehran]);

    const { result: exact, tally: estimated } = await statementCounter.measure(() => campaignEstimate(pool, tehran, 20_000));
    expect(estimated.statements).toBe(1);
    expect(exact).toEqual({ exact: true, matched: 1, reachable: 1, fa: 1, en: 0, tr: 0 });
    // Sampled (exact up to 2 here): the same buckets as without a city, then only the city's people.
    const reltuples = Number((await client.query<{ n: number }>(`SELECT reltuples AS n FROM pg_class WHERE relname = 'users_offers_idx'`)).rows[0]!.n);
    const k = Math.min(1024, Math.max(1, Math.ceil((1024 * 2) / Math.max(reltuples, 3))));
    const kept = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM unnest($1::bigint[]) id WHERE (hashint8(id) & 1023) < $2`, [[inTehran], k])).rows[0]!.n;
    expect(await campaignEstimate(pool, tehran, 2)).toMatchObject({ exact: false, matched: Math.round((kept * 1024) / k), reachable: Math.round((kept * 1024) / k) });

    const { result: still, tally: checked } = await statementCounter.measure(() => campaignTargets(pool, [inTehran, inTabriz, unplaced, visiting], 2, false, [TEHRAN]));
    expect(checked.statements).toBe(1);
    expect(still.map((t) => t.u)).toEqual([inTehran]);
    // Moved home since the walk: the check at send time leaves them out.
    await client.query(`UPDATE user_locations SET home_city_id = $2 WHERE user_id = $1`, [inTehran, TABRIZ]);
    expect(await campaignTargets(pool, [inTehran], 2, false, [TEHRAN])).toEqual([]);
    expect((await campaignTargets(pool, [inTehran], 2, false, null)).map((t) => t.u)).toEqual([inTehran]);
  });

  it('samples the estimate on the opted-in index above its exact size, scaled by the buckets kept', async () => {
    // At least three opted-in accounts exist (the walk above); exact up to 2 makes it sample.
    const all = await campaignChunk(pool, segment, '0', 1_000);
    const reltuples = Number((await client.query<{ n: number }>(`SELECT reltuples AS n FROM pg_class WHERE relname = 'users_offers_idx'`)).rows[0]!.n);
    const k = Math.min(1024, Math.max(1, Math.ceil((1024 * 2) / Math.max(reltuples, 3))));
    const kept = (await client.query<{ id: string }>(`SELECT id::text FROM unnest($1::bigint[]) id WHERE (hashint8(id) & 1023) < $2`, [all.rows.map((r) => r.u), k])).rows.map((r) => r.id);
    const pushable = all.rows.filter((r) => r.d && kept.includes(r.u)).length;
    const { result, tally } = await statementCounter.measure(() => campaignEstimate(pool, segment, 2));
    expect(tally.statements).toBe(1);
    expect(result).toMatchObject({ exact: false, matched: Math.round((kept.length * 1024) / k), reachable: Math.round((pushable * 1024) / k) });
    // The sample's ids come from the opted-in index (with the planner kept off a table scan, as on a large table).
    await client.query('SET enable_seqscan = off');
    try {
      const plan = (await client.query<{ 'QUERY PLAN': string }>(`EXPLAIN SELECT o.id FROM users o WHERE (o.notify_flags & 16) <> 0 AND (hashint8(o.id) & 1023) < 100`)).rows;
      expect(plan.map((r) => r['QUERY PLAN']).join('\n')).toMatch(/users_offers_idx/);
    } finally {
      await client.query('RESET enable_seqscan');
    }
  });

  it('keeps the campaign rules and refuses the 201st flag', async () => {
    await expect(client.query(`INSERT INTO push_campaigns (name, message, status) VALUES ('x', '{}', 2)`)).rejects.toThrow(/push_campaigns_starts/);
    await expect(client.query(`INSERT INTO push_campaigns (name, message, send_mode) VALUES ('x', '{}', 3)`)).rejects.toThrow(/push_campaigns_local/);
    await expect(client.query(`INSERT INTO push_campaigns (name, message, segment) VALUES ('x', '{}', '{"store": 3}')`)).rejects.toThrow(/push_campaigns_store/);
    await expect(client.query(`INSERT INTO push_campaigns (name, message, deeplink) VALUES ('x', '{}', 'https://example.com')`)).rejects.toThrow(/deeplink/);
    await client.query(`INSERT INTO feature_flags (key) SELECT 'f' || g FROM generate_series(1, 200) g`);
    await expect(client.query(`INSERT INTO feature_flags (key) VALUES ('one.more')`)).rejects.toMatchObject({ code: 'P0001', hint: 'too_many_flags' });
    await client.query(`UPDATE feature_flags SET is_enabled = true WHERE key = 'f1'`);
  });
});
