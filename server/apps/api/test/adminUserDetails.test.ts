import { randomBytes } from 'node:crypto';
import { adminUserDetailsSchema, adminUserSearchResultSchema, problemSchemaFor, type AdminUserDetails } from '@app/shared';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { migratedDatabase, row, seedUser, setAppConfig, statements, type SeededUser, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, auditRows, startAdminHarness, type AdminHarness } from './adminSupport.js';
import { reloadConfig } from './moderationSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The user page's details tab (`GET /v1/admin/users/{id}/details`) and the
 * search by device id (`POST /v1/admin/users/search { by: "device" }`) on
 * PostgreSQL and Valkey.
 */

const CELL = '608692970769612799';
const POINT = 'ST_SetSRID(ST_MakePoint(-122.42, 37.77), 4326)::geography';
const TEHRAN = 112931;
const ISTANBUL = 745044;
/** On: "verified only" means something. */
const FACE_CHECK = { enabled: true, keep_days: 7, super_like: true };

describe.skipIf(!hasInfrastructure)('admin: the details tab and the search by device', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  const tokens = new Map<string, string>();
  const bodies: string[] = [];
  const rawIds: string[] = [];
  let nia: SeededUser;
  let fresh: SeededUser;
  let deleted: SeededUser;
  let purged: SeededUser;
  const fields: Record<string, number> = {};

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db);
    await setAppConfig(h, 'profile.face_check', FACE_CHECK);
    for (const role of ['superadmin', 'support', 'moderator', 'marketing']) tokens.set(role, (await adminAs(h, role)).accessToken);

    const define = async (key: string, columns: Record<string, unknown>) => {
      const names = ['key', ...Object.keys(columns)];
      const values = [key, ...Object.values(columns).map((v) => (typeof v === 'object' && v !== null ? JSON.stringify(v) : v))];
      const params = names.map((_, i) => `$${i + 1}`).join(', ');
      fields[key] = (await row<{ id: number }>(db, `INSERT INTO profile_field_defs (${names.join(', ')}) VALUES (${params}) RETURNING id`, values)).id;
    };
    const option = (id: number, i18n: Record<string, string>, active = true) => ({ id, i18n, active });
    await define('kids', {
      type: 1,
      sort: 1,
      is_filterable: true,
      i18n: { en: 'Children', fa: 'فرزند', tr: 'Çocuk' },
      options: [option(1, { en: 'Have', fa: 'دارم' }), option(2, { en: 'Want' })],
    });
    await define('tongues', {
      type: 2,
      sort: 2,
      max_choices: 3,
      i18n: { en: 'Languages' },
      options: [option(1, { en: 'Persian' }), option(2, { en: 'Turkish' }), option(3, { en: 'English' }, false)],
    });
    await define('height', { type: 4, sort: 3, is_filterable: true, discovery_column: 'height_cm', num_min: 120, num_max: 230, unit: 'cm', i18n: { en: 'Height' } });
    await define('nickname', { type: 3, sort: 4, is_public: false, i18n: { en: 'Nickname' } });
    await define('faith', { type: 1, sort: 5, is_sensitive: true, is_filterable: true, i18n: { en: 'Faith' }, options: [option(1, { en: 'Some' })] });
    await define('origin', { type: 5, sort: 6, i18n: { en: 'From' } });
    await define('roots', { type: 6, sort: 7, i18n: { en: 'Roots' } });
    await define('gone', { type: 6, sort: 8, i18n: { en: 'Gone' } });
    // Made sensitive while answered: the answers of people without the consent are still being deleted.
    await define('diet', { type: 1, sort: 9, is_sensitive: true, purge_unconsented: true, i18n: { en: 'Diet' }, options: [option(1, { en: 'Plain' })] });
    await reloadConfig(h);

    nia = await seedUser(h, { name: 'Nia' });
    fresh = await seedUser(h, { status: 1 });
    deleted = await seedUser(h, { status: 7 });
    purged = await seedUser(h, { status: 8 });
    for (const u of [nia, fresh, deleted, purged]) rawIds.push(u.id);
    await db.sql.query(`UPDATE users SET locale = 'fa', notify_flags = $2 WHERE id = $1`, [nia.id, 1 | 2]);
    await db.sql.query(`UPDATE profiles SET incognito = true, accept_calls = false, hide_age = true WHERE user_id = $1`, [nia.id]);
    // Women and non-binary people, 25-40, 50 km, serious, verified only, three filters (one on a sensitive field), active within 3 days.
    await db.sql.query(
      `INSERT INTO preferences (user_id, interested_in, age_min, age_max, max_distance_km, intents, flags, filters, active_within)
       VALUES ($1, 10, 25, 40, 50, 2, 2, '{"kids": [1], "height": [160, 190], "faith": [1]}', 3)`,
      [nia.id],
    );
    await db.sql.query(
      `INSERT INTO profile_field_values (user_id, field_id, opt, opts, num, txt) VALUES
         ($1, $2, 2, NULL, NULL, NULL), ($1, $3, NULL, '{3,1}', NULL, NULL), ($1, $4, NULL, NULL, 172, NULL),
         ($1, $5, NULL, NULL, NULL, 'Nini'), ($1, $6, 1, NULL, NULL, NULL), ($1, $7, NULL, NULL, NULL, 'TR'),
         ($1, $8, 1, NULL, NULL, NULL), ($1, $9, NULL, NULL, NULL, 'p:4'), ($1, $10, NULL, NULL, NULL, 'c:9')`,
      [nia.id, fields.kids, fields.tongues, fields.height, fields.nickname, fields.faith, fields.origin, fields.diet, fields.roots, fields.gone],
    );
    await db.sql.query(
      `INSERT INTO user_locations (user_id, home_h3, home_city_id, source, country, home_geo, travel_until, travel_h3, travel_city_id, travel_country, travel_geo)
       VALUES ($1, $2, $3, 2, 'IR', ${POINT}, now() + interval '3 days', $2, $4, 'TR', ${POINT})`,
      [nia.id, CELL, TEHRAN, ISTANBUL],
    );
  }, 120_000);

  afterAll(async () => {
    // People are public ids on the admin wire: no seeded raw id in any answer of the suite.
    for (const id of rawIds) for (const body of bodies) expect(body.includes(id), `raw id ${id} in a response`).toBe(false);
    await h?.close();
    await db?.drop();
  });

  async function get(url: string, role = 'superadmin'): Promise<LightMyRequestResponse> {
    const response = await admin(h, url, undefined, { token: tokens.get(role)! });
    bodies.push(response.body);
    return response;
  }

  async function details(user: SeededUser, role = 'superadmin'): Promise<{ value: AdminUserDetails; body: string }> {
    const response = await get(`/v1/admin/users/${user.publicUid}/details`, role);
    expect(response.statusCode, response.body).toBe(200);
    expect(statements(response)).toBe(1);
    expect(response.headers['cache-control']).toBe('no-store');
    return { value: adminUserDetailsSchema.parse(response.json()), body: response.body };
  }

  it('shows "verified only" as the deck takes it: not while the face check is off', async () => {
    expect((await details(nia)).value.preferences?.verifiedOnly).toBe(true);
    await setAppConfig(h, 'profile.face_check', { ...FACE_CHECK, enabled: false });
    try {
      expect((await details(nia)).value.preferences?.verifiedOnly).toBe(false);
    } finally {
      await setAppConfig(h, 'profile.face_check', FACE_CHECK);
    }
  });

  describe('the details tab', () => {
    it('answers the preferences, the place, every answer and the settings in one statement, uncached and unaudited', async () => {
      const audits = async () => (await row<{ n: string }>(db, `SELECT count(*)::text AS n FROM audit_log`)).n;
      const before = await audits();
      const { value } = await details(nia);
      expect(await audits()).toBe(before);
      expect(value).toEqual({
        preferences: {
          interestedIn: ['woman', 'nonbinary'],
          ageMin: 25,
          ageMax: 40,
          maxDistanceKm: 50,
          wholeCountry: false,
          verifiedOnly: true,
          intents: ['serious'],
          activeWithinDays: 3,
          filters: [
            { key: 'kids', label: { en: 'Children', fa: 'فرزند', tr: 'Çocuk' }, options: [{ id: 1, label: { en: 'Have', fa: 'دارم' } }] },
            // In the stored object's key order (jsonb: shorter keys first).
            { key: 'faith', label: { en: 'Faith' }, options: [{ id: 1, label: { en: 'Some' } }] },
            { key: 'height', label: { en: 'Height' }, range: { min: 160, max: 190 }, unit: 'cm' },
          ],
          hiddenFilters: 0,
        },
        place: {
          home: { city: expect.objectContaining({ en: 'Tehran', fa: 'تهران' }) as unknown, country: 'IR', source: 'city' },
          travel: { city: expect.objectContaining({ en: 'Istanbul' }) as unknown, country: 'TR', until: expect.any(String) as string },
        },
        fields: {
          items: [
            { id: fields.kids, key: 'kids', label: { en: 'Children', fa: 'فرزند', tr: 'Çocuk' }, kind: 'single', public: true, sensitive: false, options: [{ id: 2, label: { en: 'Want' } }] },
            {
              id: fields.tongues,
              key: 'tongues',
              label: { en: 'Languages' },
              kind: 'multi',
              public: true,
              sensitive: false,
              options: [
                { id: 3, label: { en: 'English' } },
                { id: 1, label: { en: 'Persian' } },
              ],
            },
            { id: fields.height, key: 'height', label: { en: 'Height' }, kind: 'number', public: true, sensitive: false, number: 172, unit: 'cm' },
            { id: fields.nickname, key: 'nickname', label: { en: 'Nickname' }, kind: 'text', public: false, sensitive: false, text: 'Nini' },
            { id: fields.faith, key: 'faith', label: { en: 'Faith' }, kind: 'single', public: true, sensitive: true, options: [{ id: 1, label: { en: 'Some' } }] },
            { id: fields.origin, key: 'origin', label: { en: 'From' }, kind: 'country', public: true, sensitive: false, country: 'TR' },
            { id: fields.roots, key: 'roots', label: { en: 'Roots' }, kind: 'place', public: true, sensitive: false, place: { fa: 'اصفهان', en: 'Isfahan', tr: 'İsfahan' } },
            // A place the tables no longer hold: its field without a name.
            { id: fields.gone, key: 'gone', label: { en: 'Gone' }, kind: 'place', public: true, sensitive: false },
          ],
          hidden: 0,
        },
        settings: {
          incognito: true,
          hideAge: true,
          hideDistance: false,
          showOnline: true,
          showBirthday: false,
          acceptCalls: false,
          modeRomance: true,
          snoozed: false,
          template: 'default',
          notifications: { messages: true, matches: true, likes: false, calls: false, offers: false, previews: false },
          language: 'fa',
          distanceUnit: 'km',
          hiddenContacts: 0,
        },
      });
    });

    it('counts the phone numbers a person hides from, and says nothing else of them on either person’s page', async () => {
      const [hers, nobodys] = [randomBytes(32), randomBytes(32)];
      const hidden = [h.app.ids.nextId(), h.app.ids.nextId()];
      await db.sql.query(`INSERT INTO hidden_contacts (id, owner_id, viewer_id, subject_hash) VALUES ($1, $2, $3, $4), ($5, $2, NULL, $6)`, [
        hidden[0],
        nia.id,
        fresh.id,
        hers,
        hidden[1],
        nobodys,
      ]);
      try {
        const owner = await details(nia, 'support');
        expect(owner.value.settings.hiddenContacts).toBe(2);
        // Whoever signs in with one of the numbers: not a word of it.
        const holder = await details(fresh);
        expect(holder.value.settings.hiddenContacts).toBe(0);
        for (const { body } of [owner, holder]) {
          for (const told of [...hidden, ...[hers, nobodys].flatMap((hash) => [hash.toString('hex'), hash.toString('base64')])]) expect(body.includes(told), told).toBe(false);
        }
        expect(owner.body.includes(fresh.publicUid)).toBe(false);
        expect(holder.body.includes(nia.publicUid)).toBe(false);
      } finally {
        await db.sql.query(`DELETE FROM hidden_contacts WHERE owner_id = $1`, [nia.id]);
      }
    });

    it('leaves private answers, sensitive fields and filters on them out for a role without moderation.read, counting them', async () => {
      const { value } = await details(nia, 'support');
      expect(value.fields.items.map((f) => f.key)).toEqual(['kids', 'tongues', 'height', 'origin', 'roots', 'gone']);
      expect(value.fields.hidden).toBe(2);
      // What a person asks for tells their own answer: a filter on a sensitive field is hidden like the answer.
      expect(value.preferences?.filters.map((f) => f.key)).toEqual(['kids', 'height']);
      expect(value.preferences?.hiddenFilters).toBe(1);
      expect(JSON.stringify(value)).not.toMatch(/Nini|Faith|Some|Diet|Plain/);
      // A moderator holds moderation.read: everything but the answers still being deleted.
      const moderator = (await details(nia, 'moderator')).value;
      expect(moderator.fields.hidden).toBe(0);
      expect(moderator.preferences?.hiddenFilters).toBe(0);
      expect(JSON.stringify(moderator)).not.toMatch(/Diet|Plain/);
    });

    it('never carries a coordinate, a cell or a city id', async () => {
      for (const role of ['superadmin', 'support']) {
        const { body } = await details(nia, role);
        expect(body).not.toMatch(/"(lat|lng|lon|latitude|longitude|cell|cells|h3|geo|point|cityId|homeH3|travelH3)"/i);
        // No coordinate-looking number: every number is a whole one, and no string holds a decimal (times aside).
        const leaves: unknown[] = [];
        const walk = (value: unknown): void => {
          if (Array.isArray(value)) value.forEach(walk);
          else if (value !== null && typeof value === 'object') Object.values(value).forEach(walk);
          else leaves.push(value);
        };
        walk(JSON.parse(body));
        expect(leaves.filter((v) => typeof v === 'number' && !Number.isInteger(v))).toEqual([]);
        expect(leaves.filter((v) => typeof v === 'string' && !/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(v) && /\d\.\d/.test(v))).toEqual([]);
        // No cell, no city id, nor the stored point.
        for (const value of [CELL, String(TEHRAN), String(ISTANBUL), '122.42', '37.77']) expect(body.includes(value), value).toBe(false);
      }
    });

    it('drops a stay that ended, and answers an account before onboarding and a deleted one', async () => {
      await db.sql.query(`UPDATE user_locations SET travel_until = now() - interval '1 minute' WHERE user_id = $1`, [nia.id]);
      try {
        expect((await details(nia)).value.place.travel).toBeNull();
      } finally {
        await db.sql.query(`UPDATE user_locations SET travel_until = now() + interval '3 days' WHERE user_id = $1`, [nia.id]);
      }
      for (const user of [fresh, deleted]) {
        const { value } = await details(user);
        expect(value.preferences).toBeNull();
        expect(value.place).toEqual({ home: null, travel: null });
        expect(value.fields).toEqual({ items: [], hidden: 0 });
        expect(value.settings).toMatchObject({ incognito: false, snoozed: false, language: 'en', distanceUnit: expect.any(String) as string });
      }
    });

    it('answers 404 for a purged or unknown person, and 403 without users.read', async () => {
      for (const id of [purged.publicUid, h.app.publicIds.user.encode('99999999999999')]) {
        const response = await get(`/v1/admin/users/${id}/details`);
        expect(response.statusCode, response.body).toBe(404);
        problemSchemaFor('not_found').parse(response.json());
      }
      const refused = await get(`/v1/admin/users/${nia.publicUid}/details`, 'marketing');
      expect(refused.statusCode).toBe(403);
    });
  });

  describe('the search by device', () => {
    let owner: SeededUser;
    let twin: SeededUser;
    let triplet: SeededUser;
    let stranger: SeededUser;

    /** A device of `user` with the key of `like`'s device, last written `minutesAgo`. */
    async function sameKey(user: SeededUser, like: SeededUser, minutesAgo: number): Promise<string> {
      const id = h.app.ids.nextId();
      await db.sql.query(
        `INSERT INTO devices (id, user_id, app_version, platform, store, fingerprint_hash, locale, updated_at)
         SELECT $1, $2, 100, 1, 2, d.fingerprint_hash, 'en', now() - make_interval(mins => $4) FROM devices d WHERE d.id = $3`,
        [id, user.id, like.deviceId, minutesAgo],
      );
      return id;
    }

    beforeAll(async () => {
      owner = await seedUser(h, { name: 'Owner One' });
      twin = await seedUser(h, { name: 'Twin Two' });
      triplet = await seedUser(h, { name: 'Triplet Three' });
      stranger = await seedUser(h, { name: 'Stranger' });
      const gone = await seedUser(h, { status: 8 });
      for (const u of [owner, twin, triplet, stranger, gone]) rawIds.push(u.id);
      // Seeded devices and sessions are from now: the others' devices of the same key were used earlier.
      await db.sql.query(`UPDATE devices SET updated_at = now() - interval '2 days' WHERE user_id = ANY($1::bigint[])`, [[twin.id, triplet.id]]);
      await db.sql.query(`UPDATE sessions SET refreshed_at = now() - interval '2 days' WHERE user_id = ANY($1::bigint[])`, [[twin.id, triplet.id]]);
      await sameKey(twin, owner, 90);
      await sameKey(triplet, owner, 30);
      await sameKey(gone, owner, 5);
    });

    async function byDevice(q: string, role = 'moderator', token?: string): Promise<LightMyRequestResponse> {
      const response = await admin(h, '/v1/admin/users/search', { q, by: 'device' }, { token: token ?? tokens.get(role)! });
      bodies.push(response.body);
      return response;
    }

    it("finds the device's account first, then every account with a device of the same key by last use, each with that device", async () => {
      const before = (await auditRows(db, { action: 'user.search', targetType: 0 })).length;
      const response = await byDevice(owner.deviceId);
      expect(response.statusCode, response.body).toBe(200);
      expect(statements(response)).toBe(2);
      const { items } = adminUserSearchResultSchema.parse(response.json());
      expect(items.map((i) => [i.id, i.matchedBy])).toEqual([
        [owner.publicUid, 'device'],
        [triplet.publicUid, 'device'],
        [twin.publicUid, 'device'],
      ]);
      expect(items[0]!.device?.id).toBe(owner.deviceId);
      const used = items.map((i) => Date.parse(i.device!.lastUsedAt));
      expect(used[1]!).toBeGreaterThan(used[2]!);
      expect(Date.now() - used[1]!).toBeGreaterThanOrEqual(29 * 60_000);
      // The other accounts' own (older) devices are not the ones named.
      expect(items[1]!.device?.id).not.toBe(triplet.deviceId);
      // The lookup is on the record: how many, never the id.
      const rows = (await auditRows(db, { action: 'user.search', targetType: 0 })).slice(before);
      expect(rows.map((r) => r.detail)).toEqual([{ by: 'device', hits: 3 }]);
      expect(JSON.stringify(rows)).not.toContain(owner.deviceId);
      // A device of no one is found as nothing, and is recorded all the same.
      expect(adminUserSearchResultSchema.parse((await byDevice('99999999999')).json()).items).toEqual([]);
      expect((await auditRows(db, { action: 'user.search', targetType: 0 })).slice(before).map((r) => r.detail)).toEqual([
        { by: 'device', hits: 3 },
        { by: 'device', hits: 0 },
      ]);
    });

    it('refuses a role without moderation.read (403) and text that is not an id (422), recording and metering neither', async () => {
      const before = (await auditRows(db, { action: 'user.search', targetType: 0 })).length;
      const take = vi.spyOn(h.app.limits, 'take');
      try {
        const refused = await byDevice(owner.deviceId, 'support');
        expect(refused.statusCode).toBe(403);
        expect(problemSchemaFor('forbidden').parse(refused.json())).toMatchObject({ reason: 'role' });
        for (const q of ['abc', '0', '-5', '99999999999999999999']) {
          const response = await byDevice(q);
          expect(response.statusCode, q).toBe(422);
          expect(problemSchemaFor('field_invalid').parse(response.json()).errors).toEqual([expect.objectContaining({ pointer: '/q', code: 'not_an_id' })]);
        }
        expect(take).not.toHaveBeenCalled();
      } finally {
        take.mockRestore();
      }
      expect((await auditRows(db, { action: 'user.search', targetType: 0 })).length).toBe(before);
      // Without `by`, the same text is a search as before (no device hit).
      const plain = await admin(h, '/v1/admin/users/search', { q: owner.deviceId }, { token: tokens.get('support')! });
      expect(plain.statusCode).toBe(200);
      expect(adminUserSearchResultSchema.parse(plain.json()).items.every((i) => i.matchedBy !== 'device' && i.device === undefined)).toBe(true);
    });

    it('shares the 30-an-hour budget of the phone lookups, and fails closed', async () => {
      const busy = await adminAs(h, 'moderator');
      for (let i = 0; i < 29; i += 1) expect((await byDevice(owner.deviceId, 'moderator', busy.accessToken)).statusCode, String(i)).toBe(200);
      expect((await admin(h, '/v1/admin/users/search', { q: '+989121110099' }, { token: busy.accessToken })).statusCode).toBe(200);
      const limited = await byDevice(owner.deviceId, 'moderator', busy.accessToken);
      expect(limited.statusCode).toBe(429);
      expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
      vi.spyOn(h.app.limits, 'take').mockRejectedValueOnce(new Error('valkey down'));
      expect((await byDevice(owner.deviceId)).statusCode).toBe(503);
    });
  });
});
