import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminUserBasics, adminUserDetails, adminUserSearchByDevice, createPool, instrumentPool, runMigrations, statementCounter, type Pool, type Queryable } from '../src/index.js';
import { createTempDatabase, hasDatabase, requireSetup, type TempDatabase } from './support.js';

/**
 * Migration 0063 on the real migrations, from an empty database: users.basics
 * for the support role by name and the admin role through users.*; the correction of a birth date or gender
 * with every copy the deck and the cards read (discovery, social discovery,
 * the profile's version); the details tab's row (never a cell or a point);
 * and the search by device from its indexes. One statement each.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const CELL = '608692970769612799';
const POINT = 'ST_SetSRID(ST_MakePoint(-122.42, 37.77), 4326)::geography';

describe.skipIf(!hasDatabase)('admin user basics, details and the search by device (migration 0063)', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let pool: Pool;
  let counted: Pool;
  let ready = false;

  beforeAll(async () => {
    db = await createTempDatabase();
    client = new pg.Client({ connectionString: db.url });
    await client.connect();
    try {
      await client.query('CREATE EXTENSION IF NOT EXISTS postgis');
      ready = true;
    } catch {
      requireSetup(false, 'PostGIS cannot be created in a new database');
      return;
    }
    await runMigrations({ connectionString: db.url, directory: MIGRATIONS, log: { info: () => undefined, warn: () => undefined } });
    pool = createPool({ connectionString: db.url, applicationName: 'db-test', max: 2 });
    counted = instrumentPool(createPool({ connectionString: db.url, applicationName: 'db-test-basics', max: 1 }), statementCounter);
  }, 60_000);

  afterAll(async () => {
    await counted?.end();
    await pool?.end();
    await client?.end();
    await db?.drop();
  });

  async function scalar<T>(text: string, values: unknown[] = []): Promise<T> {
    const { rows } = await client.query<{ v: T }>(text, values);
    return rows[0]?.v as T;
  }

  const newId = () => scalar<string>(`SELECT id_next()::text AS v`);

  /** A person listed in discovery and in social discovery: born 1994-05-17, a man, with a device of key `key`. */
  async function listed(key = 0): Promise<{ id: string; device: string }> {
    const id = await scalar<string>(`INSERT INTO users (id, status, birth_date, gender, country) VALUES (id_next(), 3, '1994-05-17', 2, 'IR') RETURNING id::text AS v`);
    await client.query(`INSERT INTO profiles (user_id, display_name, mode_social) VALUES ($1, 'Listed', true)`, [id]);
    await client.query(`INSERT INTO preferences (user_id, interested_in) VALUES ($1, 2)`, [id]);
    await client.query(`INSERT INTO user_locations (user_id, home_h3, home_city_id, source, country, home_geo) VALUES ($1, $2, 112931, 2, 'IR', ${POINT})`, [id, CELL]);
    await client.query(`INSERT INTO photos (id, user_id, position, status, width, height) VALUES (id_next(), $1, 0, 3, 10, 10), (id_next(), $1, 1, 3, 10, 10)`, [id]);
    await client.query(`INSERT INTO social_profiles (user_id, purposes) VALUES ($1, 1)`, [id]);
    const device = await deviceOf(id, key);
    return { id, device };
  }

  async function deviceOf(userId: string, key: number, minutesAgo = 0): Promise<string> {
    const fingerprint = Buffer.alloc(32, 7);
    fingerprint.writeUInt32BE(key, 0);
    return scalar<string>(
      `INSERT INTO devices (id, user_id, app_version, platform, store, fingerprint_hash, updated_at)
       VALUES (id_next(), $1, 100, 1, 2, $2, now() - make_interval(mins => $3)) RETURNING id::text AS v`,
      [userId, key === 0 ? null : fingerprint, minutesAgo],
    );
  }

  async function copies(userId: string) {
    const { rows } = await client.query<{ users: string; discovery: string | null; social: string | null; version: number }>(
      `SELECT (SELECT u.birth_date::text || '/' || u.gender FROM users u WHERE u.id = $1) AS users,
              (SELECT d.birth_date::text || '/' || d.gender FROM discovery d WHERE d.user_id = $1) AS discovery,
              (SELECT s.birth_date::text || '/' || s.gender FROM social_discovery s WHERE s.user_id = $1) AS social,
              (SELECT p.version FROM profiles p WHERE p.user_id = $1) AS version`,
      [userId],
    );
    return rows[0]!;
  }

  it('grants users.basics to the support role by name, the admin role through users.*, no other role, and re-runs as a no-op', async (ctx) => {
    if (!ready) ctx.skip();
    const migration = readFileSync(new URL('../migrations/0063_admin_user_basics.sql', import.meta.url), 'utf8');
    const holders = async () =>
      (await client.query<{ key: string }>(`SELECT r.key FROM admin_role_permissions p JOIN admin_roles r ON r.id = p.role_id WHERE p.permission = 'users.basics' ORDER BY r.key`)).rows.map(
        (r) => r.key,
      );
    expect(await holders()).toEqual(['support']);
    expect(await scalar<string>(`SELECT p.permission AS v FROM admin_role_permissions p JOIN admin_roles r ON r.id = p.role_id WHERE r.key = 'admin' AND p.permission = 'users.*'`)).toBe('users.*');
    const before = await scalar<string>(`SELECT count(*)::text AS v FROM admin_role_permissions`);
    await client.query(migration);
    expect(await holders()).toEqual(['support']);
    expect(await scalar<string>(`SELECT count(*)::text AS v FROM admin_role_permissions`)).toBe(before);
    // An admin role whose users.* was taken away gets the permission by name (undone after).
    await client.query('BEGIN');
    try {
      await client.query(`DELETE FROM admin_role_permissions WHERE permission = 'users.*' AND role_id = (SELECT id FROM admin_roles WHERE key = 'admin')`);
      await client.query(migration);
      expect(await holders()).toEqual(['admin', 'support']);
    } finally {
      await client.query('ROLLBACK');
    }
    expect(await holders()).toEqual(['support']);
  });

  it('corrects the birth date and the gender in one statement, every copy with them, and the view of before', async (ctx) => {
    if (!ready) ctx.skip();
    const person = await listed();
    const ticket = await newId();
    await client.query(`INSERT INTO support_tickets (id, user_id) VALUES ($1, $2)`, [ticket, person.id]);
    const before = await copies(person.id);
    expect(before).toMatchObject({ users: '1994-05-17/2', discovery: '1994-05-17/2', social: '1994-05-17/2' });

    const { result, tally } = await statementCounter.measure(() => adminUserBasics(counted, { userId: person.id, birthDate: '1990-03-04', gender: 1, ticketId: ticket }));
    expect(tally.statements).toBe(1);
    expect(result).toMatchObject({ outcome: 'changed', before: { birthDate: '1994-05-17', gender: 2 } });
    // The view was read in the same statement, before the triggers on users moved the profile's version.
    expect(result.outcome === 'changed' && result.view).toMatchObject({ profile: { version: before.version } });
    expect(await copies(person.id)).toEqual({ users: '1990-03-04/1', discovery: '1990-03-04/1', social: '1990-03-04/1', version: before.version + 1 });
    expect(await scalar<number>(`SELECT profile_ver AS v FROM discovery WHERE user_id = $1`, [person.id])).toBe(before.version + 1);
    expect(await scalar<number>(`SELECT profile_ver AS v FROM social_discovery WHERE user_id = $1`, [person.id])).toBe(before.version + 1);

    // One value at a time keeps the other; the same values write nothing.
    expect((await adminUserBasics(pool, { userId: person.id, birthDate: null, gender: 3, ticketId: null })).outcome).toBe('changed');
    expect(await copies(person.id)).toMatchObject({ users: '1990-03-04/3', discovery: '1990-03-04/3' });
    const same = await adminUserBasics(pool, { userId: person.id, birthDate: '1990-03-04', gender: 3, ticketId: null });
    expect(same.outcome).toBe('unchanged');
    expect((await copies(person.id)).version).toBe(before.version + 2);
  });

  it('writes nothing for another person’s support request, an account outside status 2-6, or no account', async (ctx) => {
    if (!ready) ctx.skip();
    const person = await listed();
    const other = await listed();
    const theirs = await newId();
    await client.query(`INSERT INTO support_tickets (id, user_id) VALUES ($1, $2)`, [theirs, other.id]);
    const before = await copies(person.id);
    for (const ticketId of [theirs, await newId()]) {
      expect(await adminUserBasics(pool, { userId: person.id, birthDate: '1990-01-01', gender: 1, ticketId })).toEqual({ outcome: 'not_their_ticket' });
    }
    expect(await copies(person.id)).toEqual(before);

    const onboarding = await scalar<string>(`INSERT INTO users (id, status) VALUES (id_next(), 1) RETURNING id::text AS v`);
    const deleted = await scalar<string>(`INSERT INTO users (id, status, birth_date, gender, deleted_at) VALUES (id_next(), 7, '1990-01-01', 1, now()) RETURNING id::text AS v`);
    const purged = await scalar<string>(`INSERT INTO users (id, status, deleted_at) VALUES (id_next(), 8, now()) RETURNING id::text AS v`);
    for (const [userId, status] of [[onboarding, 1], [deleted, 7], [purged, 8]] as const) {
      expect(await adminUserBasics(pool, { userId, birthDate: '1991-01-01', gender: 2, ticketId: null })).toEqual({ outcome: 'not_editable', status });
    }
    expect(await scalar<string>(`SELECT birth_date::text AS v FROM users WHERE id = $1`, [deleted])).toBe('1990-01-01');
    expect(await adminUserBasics(pool, { userId: await newId(), birthDate: '1991-01-01', gender: null, ticketId: null })).toEqual({ outcome: 'missing' });
  });

  it('reads the details row in one statement, with city ids and the country but no cell or point, for any status but purged', async (ctx) => {
    if (!ready) ctx.skip();
    const person = await listed();
    await client.query(`UPDATE preferences SET age_min = 25, age_max = 40, filters = '{"height": [160, 190]}', active_within = 7 WHERE user_id = $1`, [person.id]);
    await client.query(
      `UPDATE user_locations SET travel_until = now() + interval '1 day', travel_h3 = home_h3, travel_geo = home_geo, travel_country = 'TR', travel_city_id = 745044 WHERE user_id = $1`,
      [person.id],
    );
    const field = await scalar<number>(`INSERT INTO profile_field_defs (type, key, is_public, i18n) VALUES (3, 'motto', false, '{"en": "Motto"}') RETURNING id AS v`);
    await client.query(`INSERT INTO profile_field_values (user_id, field_id, txt) VALUES ($1, $2, 'Carpe diem')`, [person.id, field]);

    const { result, tally } = await statementCounter.measure(() => adminUserDetails(counted, person.id));
    expect(tally.statements).toBe(1);
    expect(result).toEqual({
      status: 3,
      locale: 'en',
      country: 'IR',
      notifyFlags: expect.any(Number) as number,
      profile: { incognito: false, hideAge: false, hideDistance: false, showBirthday: false, showOnline: true, acceptCalls: true, modeMatch: true, uiTemplate: expect.any(Number) as number },
      preferences: { interestedIn: 2, ageMin: 25, ageMax: 40, maxDistanceKm: expect.any(Number) as number, intents: 0, flags: 0, filters: { height: [160, 190] }, activeWithin: 7 },
      location: { cityId: 112931, country: 'IR', source: 2, travel: { cityId: 745044, country: 'TR', untilMs: expect.any(Number) as number } },
      fields: [{ fieldId: field, text: 'Carpe diem' }],
      hiddenContacts: 0,
    });
    expect(JSON.stringify(result)).not.toMatch(/"(h3|geo|lat|lng|lon|cell|homeH3|travelH3|homeGeo|travelGeo|h3R7)"|608692970769612799|122\.42|37\.77/i);

    // A stay that ended is not read; an account in onboarding has nothing but its settings; purged or missing is null.
    await client.query(`UPDATE user_locations SET travel_until = now() - interval '1 minute' WHERE user_id = $1`, [person.id]);
    expect((await adminUserDetails(pool, person.id))?.location).toEqual({ cityId: 112931, country: 'IR', source: 2 });
    const onboarding = await scalar<string>(`INSERT INTO users (id, status) VALUES (id_next(), 1) RETURNING id::text AS v`);
    expect(await adminUserDetails(pool, onboarding)).toEqual({ status: 1, locale: 'en', notifyFlags: expect.any(Number) as number, fields: [], hiddenContacts: 0 });
    // How many numbers they hide from, never which.
    await client.query(`INSERT INTO hidden_contacts (id, owner_id, viewer_id, subject_hash) VALUES (id_next(), $1, $2, $3), (id_next(), $1, NULL, $4)`, [
      onboarding,
      person.id,
      randomBytes(32),
      randomBytes(32),
    ]);
    expect((await adminUserDetails(pool, onboarding))?.hiddenContacts).toBe(2);
    expect((await adminUserDetails(pool, person.id))?.hiddenContacts).toBe(0);
    const purged = await scalar<string>(`INSERT INTO users (id, status, deleted_at) VALUES (id_next(), 8, now()) RETURNING id::text AS v`);
    expect(await adminUserDetails(pool, purged)).toBeNull();
    expect(await adminUserDetails(pool, await newId())).toBeNull();
  });

  it("finds a device's account and the accounts with a device of the same key, in one statement, from the primary key and the key's index", async (ctx) => {
    if (!ready) ctx.skip();
    const owner = await listed(901);
    const twin = await listed();
    const triplet = await listed();
    const twinDevice = await deviceOf(twin.id, 901, 120);
    const tripletOld = await deviceOf(triplet.id, 901, 300);
    const tripletNew = await deviceOf(triplet.id, 901, 30);
    // A refreshed session makes the older device the one last used.
    await client.query(`INSERT INTO sessions (id, user_id, device_id, expires_at, store, refresh_hash, refreshed_at) VALUES (id_next(), $1, $2, now() + interval '1 day', 2, $3, now() - interval '10 minutes')`, [
      triplet.id,
      tripletOld,
      Buffer.alloc(32, 3),
    ]);
    const purged = await scalar<string>(`INSERT INTO users (id, status, deleted_at) VALUES (id_next(), 8, now()) RETURNING id::text AS v`);
    await deviceOf(purged, 901, 1);
    await deviceOf((await listed()).id, 902);

    const { result, tally } = await statementCounter.measure(() => adminUserSearchByDevice(counted, owner.device));
    expect(tally.statements).toBe(1);
    expect(result.map((hit) => [hit.summary.id, hit.matchedBy, hit.device.id])).toEqual([
      [owner.id, 'device', owner.device],
      [triplet.id, 'device', tripletOld],
      [twin.id, 'device', twinDevice],
    ]);
    expect(result[1]!.device.lastUsedAtMs).toBeGreaterThan(result[2]!.device.lastUsedAtMs);
    expect(tripletNew).not.toBe(tripletOld);
    // A device without a key finds its own account only; an unknown id, nobody.
    const lone = await listed();
    expect((await adminUserSearchByDevice(pool, lone.device)).map((hit) => hit.summary.id)).toEqual([lone.id]);
    expect(await adminUserSearchByDevice(pool, await newId())).toEqual([]);

    // The plan reads devices by its primary key and the key's partial index, never a scan of devices or sessions.
    let plan = '';
    const explain: Queryable = {
      async query(config) {
        await client.query('BEGIN');
        try {
          await client.query('SET LOCAL enable_seqscan = off');
          const { rows } = await client.query<{ 'QUERY PLAN': string }>(`EXPLAIN ${config.text}`, config.values);
          plan = rows.map((r) => r['QUERY PLAN']).join('\n');
        } finally {
          await client.query('ROLLBACK');
        }
        return { rows: [], command: 'SELECT', rowCount: 0, oid: 0, fields: [] };
      },
    };
    await adminUserSearchByDevice(explain, owner.device);
    expect(plan).toContain('devices_pkey');
    expect(plan).toContain('devices_fingerprint_idx');
    expect(plan).not.toMatch(/Seq Scan on (devices|sessions)/);
  });
});
