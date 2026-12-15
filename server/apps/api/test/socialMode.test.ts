import {
  adminSocialLineClearResultSchema,
  adminSocialSettingsSchema,
  adminSocialStatsSchema,
  adminUserSocialSchema,
  configSchema,
  realtimePayloads,
  socialCardSchema,
  socialMapSchema,
  socialPeoplePageSchema,
  socialProfileSchema,
  socialWavesPageSchema,
  userChannel,
} from '@app/shared';
import { FakeRealtimePublisher, cellCentre, cellDisk, cellIdToHex, holdsContactDetails, homeCell, parentCell, utcDay } from '@app/shared/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, migratedDatabase, problemExt, row, rows, seedUser, setAppConfig, statements, type SeededUser, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, auditRows, lastAudit, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * Social mode against PostgreSQL and Valkey: the config document's part,
 * the own social profile and its refusals, the map read from the worker's
 * snapshot (the resolution by the box, at most 400 cells, the viewer's own
 * r5 centre, no statement once cached), the people from the list the worker
 * prepared, waves (the push, the quota, a wave back opening the
 * conversation), and the panel's settings, counts and a person's social
 * profile with the line cleared.
 */

const DAY = 86_400_000;
const HOME = homeCell({ lat: 35.6892, lng: 51.389 });
const NEAR = homeCell({ lat: 35.72, lng: 51.42 });
const MASHHAD = homeCell({ lat: 36.2972, lng: 59.6067 });
const TILES = 'https://tiles.example.com/{z}/{x}/{y}.png';
const SETTINGS = {
  enabled: true,
  purposes: [
    { id: 1, enabled: true, label: { en: 'Sport', fa: 'ورزش', tr: 'Spor' } },
    { id: 2, enabled: true, label: { en: 'Coffee', fa: 'قهوه' } },
    { id: 3, enabled: false, label: { en: 'City walks' } },
  ],
  map: { tiles: TILES, attribution: '© OpenStreetMap contributors', max_zoom: 17 },
  daily_waves: 50,
  list_radius_km: 25,
};

describe.skipIf(!hasInfrastructure)('social mode', () => {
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
  async function person(options: { name: string; cell?: string; social?: boolean; purposes?: number; line?: string; onMap?: boolean; hideDistance?: boolean }): Promise<Person> {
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
      await db.sql.query(`INSERT INTO social_profiles (user_id, purposes, on_map, line) VALUES ($1, $2, $3, $4)`, [
        user.id,
        options.purposes ?? 1,
        options.onMap ?? true,
        options.line ?? null,
      ]);
    }
    const { version } = await row<{ version: number }>(db, `SELECT version FROM profiles WHERE user_id = $1`, [user.id]);
    return { ...user, version };
  }

  const as = (who: AdminSession, method: 'GET' | 'PUT' | 'POST', url: string, body?: unknown) => admin(h, url, body, { token: who.accessToken, method });
  const wave = (from: SeededUser, to: SeededUser | string) => call(h, '/v1/social/waves', { method: 'POST', token: from.token, body: { to: typeof to === 'string' ? to : to.publicUid } });
  const round = (n: number) => Math.round(n * 1e5) / 1e5;
  /** Reads the own view once, so a count of statements is the route's own. */
  const warm = async (user: SeededUser) => expect((await call(h, '/v1/me', { token: user.token })).statusCode).toBe(200);

  // ─── The config document ───

  it('carries the mode in the config document: the offered purposes in the request language and the map', async () => {
    const fa = configSchema.parse((await call(h, '/v1/config?store=bazaar&locale=fa')).json());
    expect(fa.social).toEqual({
      enabled: true,
      purposes: [
        { id: 1, label: 'ورزش' },
        { id: 2, label: 'قهوه' },
      ],
      map: { tiles: TILES, attribution: '© OpenStreetMap contributors', maxZoom: 17 },
      plans: false,
    });
    const tr = configSchema.parse((await call(h, '/v1/config?store=play&locale=tr', { client: 'play/120' })).json());
    // A language without its own label reads the English one.
    expect(tr.social.purposes).toEqual([
      { id: 1, label: 'Spor' },
      { id: 2, label: 'Coffee' },
    ]);

    await setAppConfig(h, 'social.settings', { ...SETTINGS, enabled: false, map: null });
    const off = configSchema.parse((await call(h, '/v1/config?store=bazaar&locale=en')).json());
    expect(off.social).toMatchObject({ enabled: false, map: null, plans: false });
    await setAppConfig(h, 'social.settings', SETTINGS);
  });

  // ─── The own profile ───

  it('keeps the own social profile and refuses what it cannot keep', async () => {
    const me = await person({ name: 'Ava', social: false });
    const put = (body: Record<string, unknown>) => call(h, '/v1/me/social', { method: 'PUT', token: me.token, body });
    await warm(me);
    const first = await call(h, '/v1/me/social', { token: me.token });
    expect(first.statusCode, first.body).toBe(200);
    expect(statements(first)).toBe(1);
    expect(first.headers['cache-control']).toBe('private, no-store');
    expect(socialProfileSchema.parse(first.json())).toEqual({ on: false, purposes: [], onMap: true });

    const saved = await put({ on: true, purposes: [2, 1], line: '  Coffee after work?  ', onMap: false });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(statements(saved)).toBe(1);
    expect(saved.json()).toEqual({ on: true, purposes: [1, 2], line: 'Coffee after work?', onMap: false });
    expect((await call(h, '/v1/me/social', { token: me.token })).json()).toEqual({ on: true, purposes: [1, 2], line: 'Coffee after work?', onMap: false });
    expect(await row(db, `SELECT purposes, flags & 2 AS on_map FROM social_discovery WHERE user_id = $1`, [me.id])).toEqual({ purposes: 3, on_map: 0 });

    const refused = async (body: Record<string, unknown>, status: number, code: string) => {
      const res = await put(body);
      expect(res.statusCode, JSON.stringify(body)).toBe(status);
      expect(res.json()).toMatchObject({ code });
    };
    await refused({ on: true, purposes: [], onMap: true }, 422, 'field_invalid');
    await refused({ on: true, purposes: [3], onMap: true }, 422, 'field_invalid');
    await refused({ on: true, purposes: [9], onMap: true }, 422, 'field_invalid');
    await refused({ on: true, purposes: [1, 1], onMap: true }, 422, 'field_invalid');
    await refused({ on: true, purposes: [1, 2, 4, 5], onMap: true }, 400, 'validation_failed');
    await refused({ on: true, purposes: [1], line: 'x'.repeat(141), onMap: true }, 400, 'validation_failed');

    await db.sql.query(`INSERT INTO banned_terms (term, match_kind, severity, scope) VALUES ('scamlink', 1, 3, 2)`);
    await setAppConfig(h, 'social.settings', SETTINGS);
    await refused({ on: true, purposes: [1], line: 'visit scamlink now', onMap: true }, 422, 'line_rejected');
    expect((await call(h, '/v1/me/social', { token: me.token })).json()).toMatchObject({ line: 'Coffee after work?' });
    // A link or a contact: refused with the reason and the field named; money words alone are let through.
    for (const line of ['See ava.example.com', 'Call 0912 345 6789', 'ava@example.org', 'https://example.org/ava']) {
      const res = await put({ on: true, purposes: [1, 2], line, onMap: false });
      expect(res.statusCode, line).toBe(422);
      expect(problemExt('line_rejected', res.json()), line).toMatchObject({ reason: 'contact', errors: [{ pointer: '/line', code: 'contact' }] });
    }
    expect((await call(h, '/v1/me/social', { token: me.token })).json()).toMatchObject({ line: 'Coffee after work?' });
    const money = await put({ on: true, purposes: [1, 2], line: 'Coffee is on me, cash or usdt', onMap: false });
    expect(money.statusCode, money.body).toBe(200);
    expect(money.json()).toMatchObject({ line: 'Coffee is on me, cash or usdt' });

    // Off: out of the lists at once, the purposes kept for next time (none given keeps them), the line cleared.
    const off = await put({ on: false, purposes: [], onMap: true });
    expect(off.json()).toEqual({ on: false, purposes: [1, 2], onMap: true });
    expect(await rows(db, `SELECT 1 FROM social_discovery WHERE user_id = $1`, [me.id])).toEqual([]);

    await setAppConfig(h, 'social.settings', { ...SETTINGS, enabled: false });
    await refused({ on: true, purposes: [1], onMap: true }, 409, 'social_disabled');
    await setAppConfig(h, 'social.settings', SETTINGS);
    expect((await call(h, '/v1/me/social')).statusCode).toBe(401);
  });

  // ─── The map ───


  it('refuses a link or a contact in a line changed, or in a save that turns social mode on: a stored one is saved again unchanged, and social mode turns off', async () => {
    // Stored before contact details were refused (written here by hand).
    const stored = 'Telegram: @hal_runs';
    expect(holdsContactDetails(stored)).toBe(true);
    const me = await person({ name: 'Hal', purposes: 3, line: stored });
    const put = (body: Record<string, unknown>) => call(h, '/v1/me/social', { method: 'PUT', token: me.token, body });
    const lineNow = async () => (await row<{ line: string | null }>(db, `SELECT line FROM social_profiles WHERE user_id = $1`, [me.id])).line;
    const contact = (res: Awaited<ReturnType<typeof put>>) => {
      expect(res.statusCode, res.body).toBe(422);
      expect(problemExt('line_rejected', res.json())).toMatchObject({ reason: 'contact', errors: [{ pointer: '/line', code: 'contact' }] });
    };
    await warm(me);

    // Saved again as it is (another switch changed), in the one statement.
    const again = await put({ on: true, purposes: [1, 2], line: stored, onMap: false });
    expect(again.statusCode, again.body).toBe(200);
    expect(statements(again)).toBe(1);
    expect(again.json()).toEqual({ on: true, purposes: [1, 2], line: stored, onMap: false });
    // Changed to another line with a contact: refused, nothing written.
    contact(await put({ on: true, purposes: [1, 2], line: 'Call 0912 345 6789', onMap: false }));
    expect(await lineNow()).toBe(stored);
    // Turned off with it: never refused.
    const off = await put({ on: false, purposes: [1, 2], line: stored, onMap: false });
    expect(off.statusCode, off.body).toBe(200);
    expect(off.json()).toMatchObject({ on: false, line: stored });
    // Turned on again with it: refused (the line is shown again), still off; with another line it goes.
    contact(await put({ on: true, purposes: [1, 2], line: stored, onMap: false }));
    expect((await call(h, '/v1/me/social', { token: me.token })).json()).toMatchObject({ on: false, line: stored });
    const on = await put({ on: true, purposes: [1, 2], line: 'Runs by the river', onMap: false });
    expect(on.statusCode, on.body).toBe(200);
    expect(on.json()).toMatchObject({ on: true, line: 'Runs by the river' });
    contact(await put({ on: true, purposes: [1, 2], line: 'Runs, call 0912 345 6789', onMap: false }));
    expect(await lineNow()).toBe('Runs by the river');
  });
  it('answers the map from the snapshot at the box resolution, with the viewer’s own r5 centre, without a statement once cached', async () => {
    const viewer = await person({ name: 'Map' });
    const off = await person({ name: 'Off', social: false });
    const r3 = cellIdToHex(parentCell(HOME, 3));
    const farR3 = cellIdToHex(parentCell(MASHHAD, 3));
    const homeR5 = cellIdToHex(parentCell(HOME, 5));
    const nearR5 = cellIdToHex(parentCell(NEAR, 5));
    const r5Counts: Record<string, number> = { [homeR5]: 2 };
    r5Counts[nearR5] = (r5Counts[nearR5] ?? 0) + 1;
    await h.app.cache.hset(h.app.keys.socialMapIndex(), { [r3]: 3, [farR3]: 1 });
    await h.app.cache.hset(h.app.keys.socialMapCells(r3), { [cellIdToHex(HOME)]: 2, [cellIdToHex(NEAR)]: 1 });
    await h.app.cache.hset(h.app.keys.socialMapCells(r3, 5), r5Counts);
    await h.app.cache.hset(h.app.keys.socialMapCells(farR3), { [cellIdToHex(MASHHAD)]: 1 });
    await h.app.cache.hset(h.app.keys.socialMapCells(farR3, 5), { [cellIdToHex(parentCell(MASHHAD, 5))]: 1 });
    const map = (who: SeededUser, bbox: string) => call(h, `/v1/social/map?bbox=${bbox}`, { token: who.token });
    const centre = cellCentre(HOME);
    const box = (d: number) => [centre.lng - d, centre.lat - d, centre.lng + d, centre.lat + d].map((n) => n.toFixed(4)).join(',');

    await warm(viewer);
    const cold = await map(viewer, box(0.1));
    expect(cold.statusCode, cold.body).toBe(200);
    expect(statements(cold)).toBe(1);
    const near = socialMapSchema.parse(cold.json());
    const homeR5Centre = cellCentre(parentCell(HOME, 5));
    const nearCentre = cellCentre(NEAR);
    expect(near).toEqual({
      res: 7,
      cells: [
        { id: cellIdToHex(HOME), lat: round(centre.lat), lng: round(centre.lng), count: 2 },
        { id: cellIdToHex(NEAR), lat: round(nearCentre.lat), lng: round(nearCentre.lng), count: 1 },
      ],
      me: { lat: round(homeR5Centre.lat), lng: round(homeR5Centre.lng) },
    });
    const cached = await map(viewer, box(0.1));
    expect(statements(cached)).toBe(0);
    expect(cached.json()).toEqual(near);

    const region = socialMapSchema.parse((await map(viewer, box(1))).json());
    expect(region.res).toBe(5);
    expect(region.cells.reduce((sum, c) => sum + c.count, 0)).toBe(3);
    const country = socialMapSchema.parse((await map(viewer, '44,25,63,40')).json());
    expect(country.res).toBe(3);
    expect(country.cells.map((c) => [c.id, c.count])).toEqual([
      [r3, 3],
      [farR3, 1],
    ]);
    // Nobody's position or id: a cell and a number only.
    expect(Object.keys(country.cells[0]!).sort()).toEqual(['count', 'id', 'lat', 'lng']);

    for (const bad of ['60,30,50,40', '50,40,60,30', '-181,0,10,10', '0,-91,10,10']) {
      const res = await map(viewer, bad);
      expect(res.statusCode, bad).toBe(400);
      expect(res.json()).toMatchObject({ code: 'bbox_invalid' });
    }
    expect((await map(viewer, 'nope')).json()).toMatchObject({ code: 'validation_failed' });
    expect((await map(off, box(0.1))).json()).toMatchObject({ code: 'social_off' });
  });

  it('answers at most 400 cells, the most populated, and 60 maps a minute per account', async () => {
    const viewer = await person({ name: 'Wide' });
    const disk = cellDisk(parentCell(HOME, 3), 12);
    expect(disk.length).toBeGreaterThan(400);
    await h.app.cache.del(h.app.keys.socialMapIndex());
    await h.app.cache.hset(h.app.keys.socialMapIndex(), Object.fromEntries(disk.map((cell, i) => [cellIdToHex(cell), i + 1])));
    const res = await call(h, '/v1/social/map?bbox=-180,-90,180,90', { token: viewer.token });
    const cells = socialMapSchema.parse(res.json()).cells;
    expect(cells).toHaveLength(400);
    expect(cells[0]!.count).toBe(disk.length);
    expect(cells.at(-1)!.count).toBe(disk.length - 399);
    await h.app.cache.del(h.app.keys.socialMapIndex());

    for (let i = 1; i < 60; i += 1) expect((await call(h, '/v1/social/map?bbox=50,35,52,36', { token: viewer.token })).statusCode).toBe(200);
    const limited = await call(h, '/v1/social/map?bbox=50,35,52,36', { token: viewer.token });
    expect(limited.statusCode).toBe(429);
  });

  // ─── People ───

  it('asks the worker for a list while there is none and checks the cell and the purpose', async () => {
    const viewer = await person({ name: 'Vic' });
    const first = await call(h, '/v1/social/people', { token: viewer.token });
    expect(first.statusCode, first.body).toBe(200);
    expect(socialPeoplePageSchema.parse(first.json())).toEqual({ cards: [], building: true });
    expect(jobs.jobs).toHaveLength(1);
    expect(jobs.jobs[0]).toMatchObject({ queue: 'deck', name: 'social', data: { userId: viewer.id } });
    expect(jobs.jobs[0]!.id).toMatch(new RegExp(`^social\\.${viewer.id}\\.near\\.0\\.[0-9]+$`));

    const cell = cellIdToHex(NEAR);
    await call(h, `/v1/social/people?cell=${cell}&purpose=2`, { token: viewer.token });
    expect(jobs.jobs[1]).toMatchObject({ queue: 'deck', name: 'social', data: { userId: viewer.id, cell, purpose: 2 } });
    expect(jobs.jobs[1]!.id).toMatch(new RegExp(`^social\\.${viewer.id}\\.${cell}\\.2\\.[0-9]+$`));

    const invalid = async (query: string) => {
      const res = await call(h, `/v1/social/people?${query}`, { token: viewer.token });
      expect(res.statusCode, query).toBe(422);
      expect(res.json()).toMatchObject({ code: 'field_invalid' });
    };
    await invalid(`cell=${cellIdToHex(parentCell(HOME, 4))}`);
    await invalid('purpose=3');
    await invalid('purpose=9');
    expect((await call(h, '/v1/social/people?cell=nope', { token: viewer.token })).statusCode).toBe(400);
    const off = await person({ name: 'Ola', social: false });
    expect((await call(h, '/v1/social/people', { token: off.token })).json()).toMatchObject({ code: 'social_off' });
  });

  it('pages through the prepared list: purposes offered now, the line, a wave received, people hidden or lines changed since', async () => {
    const viewer = await person({ name: 'Vera' });
    const ada = await person({ name: 'Ada', cell: NEAR, purposes: 3, line: 'Coffee after work?' });
    const bea = await person({ name: 'Bea', cell: NEAR, purposes: 1 | 4 });
    const cem = await person({ name: 'Cem', cell: NEAR, purposes: 2, line: 'Old line' });
    const gone = await person({ name: 'Gone', cell: NEAR });
    const builtAt = Date.now();
    const entries = [
      [ada.id, ada.version, 4.2, 3, 0, 'Coffee after work?'],
      [gone.id, gone.version, 4.2, 1, 0, null],
      [bea.id, bea.version, 4.2, 1 | 4, 1, null],
      [cem.id, cem.version, null, 2, 0, 'Old line'],
    ];
    await h.app.cache.set(h.app.keys.socialList(viewer.id, 'near.0'), JSON.stringify({ b: builtAt, e: entries }), 'EX', 600);
    await h.redis.zadd(h.app.keys.accountsHidden(), Date.now(), gone.id);
    await h.redis.zadd(h.app.keys.socialLineChanged(), Date.now(), cem.id);

    const cold = await call(h, '/v1/social/people?limit=2', { token: viewer.token });
    expect(cold.statusCode, cold.body).toBe(200);
    const first = socialPeoplePageSchema.parse(cold.json());
    for (const card of first.cards) socialCardSchema.strict().parse(card);
    expect(first.cards.map((c) => c.name)).toEqual(['Ada', 'Bea']);
    expect(first.cards[0]).toMatchObject({ id: ada.publicUid, purposes: [1, 2], line: 'Coffee after work?', distance: { km: 4 } });
    expect(first.cards[0]!.wavedAtYou).toBeUndefined();
    // Purpose 3 is turned off: not shown.
    expect(first.cards[1]).toMatchObject({ id: bea.publicUid, purposes: [1], wavedAtYou: true });
    expect(first.cards[1]!.line).toBeUndefined();
    expect(first.nextCursor).toBeDefined();

    const second = socialPeoplePageSchema.parse((await call(h, `/v1/social/people?limit=2&cursor=${first.nextCursor}`, { token: viewer.token })).json());
    expect(second.cards.map((c) => c.name)).toEqual(['Cem']);
    // The line changed after the list was built, and Cem hides the distance.
    expect(second.cards[0]!.line).toBeUndefined();
    expect(second.cards[0]!.distance).toBeUndefined();
    expect(second.nextCursor).toBeUndefined();

    const again = await call(h, '/v1/social/people?limit=2', { token: viewer.token });
    expect(statements(again)).toBe(0);
    expect(jobs.jobs).toEqual([]);
    expect((await call(h, '/v1/social/people?cursor=bad!', { token: viewer.token })).statusCode).toBe(400);

    // A viewer hiding their own distance sees none.
    const shy = await person({ name: 'Shy', hideDistance: true });
    await h.app.cache.set(h.app.keys.socialList(shy.id, 'near.0'), JSON.stringify({ b: builtAt, e: entries }), 'EX', 600);
    const shown = socialPeoplePageSchema.parse((await call(h, '/v1/social/people', { token: shy.token })).json());
    expect(shown.cards.length).toBeGreaterThan(0);
    for (const card of shown.cards) expect(card.distance).toBeUndefined();
  });

  // ─── Waves ───

  it('sends a wave with one push an hour, lists the waves received and hides one', async () => {
    const ana = await person({ name: 'Ana' });
    const ben = await person({ name: 'Ben', cell: NEAR });
    const cyd = await person({ name: 'Cyd', cell: NEAR });

    await warm(ana);
    await warm(ben);
    const sent = await wave(ana, ben);
    expect(sent.statusCode, sent.body).toBe(200);
    expect(statements(sent)).toBe(1);
    expect(sent.json()).toEqual({});
    const pushes = () => jobs.jobs.filter((j) => j.queue === 'push' && (j.data as { userId?: string }).userId === ben.id);
    expect(pushes()).toHaveLength(1);
    expect(pushes()[0]).toMatchObject({ name: 'send', data: { type: 'social', userId: ben.id, kind: 'wave' } });
    expect(pushes()[0]!.id).toMatch(new RegExp(`^send\\.social\\.${ben.id}\\.[0-9]+$`));
    expect(Number(await h.redis.get(h.app.keys.socialDay('waves', utcDay(Date.now()))))).toBeGreaterThanOrEqual(1);

    const again = await wave(ana, ben);
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ code: 'already_waved' });
    expect((await wave(cyd, ben)).statusCode).toBe(200);
    // Still one push within the hour.
    expect(pushes()).toHaveLength(1);

    const list = await call(h, '/v1/social/waves?limit=1', { token: ben.token });
    expect(list.statusCode, list.body).toBe(200);
    expect(statements(list)).toBeLessThanOrEqual(2);
    const page = socialWavesPageSchema.parse(list.json());
    expect(page.cards.map((c) => c.name)).toEqual(['Cyd']);
    expect(page.cards[0]).toMatchObject({ id: cyd.publicUid, wavedAtYou: true, purposes: [1] });
    const next = socialWavesPageSchema.parse((await call(h, `/v1/social/waves?limit=1&cursor=${page.nextCursor}`, { token: ben.token })).json());
    expect(next.cards.map((c) => c.name)).toEqual(['Ana']);
    expect(next.cards[0]!.distance).toBeDefined();
    expect(next.nextCursor).toBeUndefined();

    const hidden = await call(h, `/v1/social/waves/${ana.publicUid}`, { method: 'DELETE', token: ben.token });
    expect(hidden.statusCode).toBe(204);
    expect(socialWavesPageSchema.parse((await call(h, '/v1/social/waves', { token: ben.token })).json()).cards.map((c) => c.name)).toEqual(['Cyd']);
    // The sender is not told; waving again is refused only while the wave is kept.
    expect((await wave(ana, ben)).statusCode).toBe(200);

    const off = await person({ name: 'Out', social: false });
    for (const to of [off.publicUid, ana.publicUid, h.app.publicIds.user.encode(h.app.ids.nextId())]) {
      const res = await wave(ana, to);
      expect(res.statusCode, to).toBe(404);
    }
    expect((await wave(off, ana)).json()).toMatchObject({ code: 'social_off' });
  });

  it('opens the conversation (source 5) on a wave back, announced to both with the match push', async () => {
    const dev = await person({ name: 'Dev' });
    const eda = await person({ name: 'Eda', cell: NEAR });
    expect((await wave(eda, dev)).statusCode).toBe(200);
    const back = await wave(dev, eda);
    expect(back.statusCode, back.body).toBe(200);
    const { conversationId } = back.json<{ chat: { conversationId: string } }>().chat;
    expect(await row(db, `SELECT source, state FROM matches WHERE id = $1`, [conversationId])).toEqual({ source: 5, state: 1 });
    expect(await rows(db, `SELECT 1 FROM social_waves WHERE from_id IN ($1, $2) AND to_id IN ($1, $2)`, [dev.id, eda.id])).toEqual([]);

    for (const [viewer, peer] of [
      [dev, eda],
      [eda, dev],
    ] as const) {
      const events = realtime.on(userChannel(viewer.publicUid)).filter((e) => e.t === 'conversation');
      expect(events).toHaveLength(1);
      expect(events[0]!.id).toBe(conversationId);
      const payload = realtimePayloads.conversation.parse(events[0]!.d);
      expect(payload).toMatchObject({ reason: 'matched', conversation: { id: conversationId, source: 'social', peer: { id: peer.publicUid } } });
      const push = jobs.jobs.find((j) => j.queue === 'push' && j.id === `send.match.${conversationId}.${viewer.id}`);
      expect(push?.data).toMatchObject({ type: 'match', userId: viewer.id, conversationId });
    }
    expect(Number(await h.redis.get(h.app.keys.socialDay('chats', utcDay(Date.now()))))).toBeGreaterThanOrEqual(1);

    // Waving again opens the same conversation, and costs no wave.
    expect((await wave(eda, dev)).json()).toEqual({ chat: { conversationId } });
  });

  it('counts waves a day against the setting, a refused one given back', async () => {
    await setAppConfig(h, 'social.settings', { ...SETTINGS, daily_waves: 2 });
    const fay = await person({ name: 'Fay' });
    const g1 = await person({ name: 'Gul' });
    const g2 = await person({ name: 'Gus' });
    const g3 = await person({ name: 'Guy' });
    expect((await wave(fay, g1)).statusCode).toBe(200);
    expect((await wave(fay, g1)).statusCode).toBe(409);
    expect((await wave(fay, g2)).statusCode).toBe(200);
    const over = await wave(fay, g3);
    expect(over.statusCode).toBe(429);
    const ext = problemExt('quota_exceeded', over.json());
    expect(ext).toMatchObject({ feature: 'social_waves', canBuy: false });
    expect(Date.parse(ext['resetsAt'] as string)).toBe(Date.parse(`${new Date(Date.now() + DAY).toISOString().slice(0, 10)}T00:00:00Z`));
    await setAppConfig(h, 'social.settings', SETTINGS);
  });

  // ─── The panel ───

  it('reads and saves the settings at their version, audited, and refuses a template that is not https', async () => {
    const read = await as(marketing, 'GET', '/v1/admin/social/settings');
    expect(read.statusCode, read.body).toBe(200);
    const settings = adminSocialSettingsSchema.parse(read.json());
    expect(settings).toMatchObject({ enabled: true, dailyWaves: 50, listRadiusKm: 25, map: { tiles: TILES, maxZoom: 17 } });
    expect(settings.purposes.map((p) => [p.id, p.enabled])).toEqual([
      [1, true],
      [2, true],
      [3, false],
    ]);
    expect((await as(support, 'GET', '/v1/admin/social/settings')).statusCode).toBe(403);

    const { version, ...fields } = settings;
    const body = { ...fields, baseVersion: version, dailyWaves: 30, purposes: [...fields.purposes, { id: 7, enabled: true, label: { en: 'Board games', fa: 'بازی رومیزی' } }] };
    const saved = await as(marketing, 'PUT', '/v1/admin/social/settings', body);
    expect(saved.statusCode, saved.body).toBe(200);
    expect(adminSocialSettingsSchema.parse(saved.json())).toMatchObject({ dailyWaves: 30 });
    expect((await row<{ value: unknown }>(db, `SELECT value FROM app_config WHERE key = 'social.settings'`)).value).toMatchObject({
      daily_waves: 30,
      map: { tiles: TILES, max_zoom: 17 },
    });
    expect((await lastAudit(db, { action: 'social.settings' }))?.detail).toMatchObject({ key: 'social.settings', before: { daily_waves: 50 }, after: { daily_waves: 30 } });
    // The app reads the new purpose once the announcement is loaded (within moments).
    let last: unknown;
    for (let i = 0; i < 300; i += 1) {
      last = configSchema.parse((await call(h, '/v1/config?store=bazaar&locale=fa')).json()).social.purposes.at(-1);
      if ((last as { id: number }).id === 7) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(last).toEqual({ id: 7, label: 'بازی رومیزی' });

    const stale = await as(marketing, 'PUT', '/v1/admin/social/settings', body);
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ reason: 'settings_changed' });
    const fresh = adminSocialSettingsSchema.parse((await as(marketing, 'GET', '/v1/admin/social/settings')).json());
    for (const tiles of ['http://tiles.example.com/{z}/{x}/{y}.png', 'https://tiles.example.com/{z}/{x}.png']) {
      const res = await as(marketing, 'PUT', '/v1/admin/social/settings', { ...body, baseVersion: fresh.version, map: { ...fields.map!, tiles } });
      expect(res.statusCode, tiles).toBe(400);
    }
    const twice = await as(marketing, 'PUT', '/v1/admin/social/settings', { ...body, baseVersion: fresh.version, purposes: [fields.purposes[0], fields.purposes[0]] });
    expect(twice.statusCode).toBe(400);
    await setAppConfig(h, 'social.settings', SETTINGS);
  });

  it('counts members, waves and chats a day from the counters and the last snapshot', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - DAY).toISOString().slice(0, 10);
    const from = new Date(Date.now() - 6 * DAY).toISOString().slice(0, 10);
    const compact = (day: string) => day.replaceAll('-', '');
    await h.redis.set(h.app.keys.socialDay('members', compact(yesterday)), '40');
    await h.redis.set(h.app.keys.socialDay('waves', compact(yesterday)), '12');
    await h.redis.set(h.app.keys.socialDay('chats', compact(yesterday)), '3');
    await h.app.cache.set(h.app.keys.socialMapMeta(), JSON.stringify({ at: Date.now(), members: 42, onMap: 30 }));

    const res = await as(marketing, 'GET', `/v1/admin/social/stats?from=${from}&to=${today}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(0);
    const stats = adminSocialStatsSchema.parse(res.json());
    expect(stats.days).toHaveLength(7);
    expect(stats.days.at(-2)).toEqual({ day: yesterday, members: 40, waves: 12, chats: 3, plans: 0, requests: 0, accepted: 0 });
    expect(stats.days[0]).toEqual({ day: from, members: null, waves: 0, chats: 0, plans: 0, requests: 0, accepted: 0 });
    expect(stats.totals.waves).toBe(stats.days.reduce((sum, d) => sum + d.waves, 0));
    expect(stats.now).toMatchObject({ members: 42, onMap: 30 });

    expect((await as(marketing, 'GET', `/v1/admin/social/stats?from=${today}&to=${from}`)).statusCode).toBe(400);
    const long = new Date(Date.now() - 100 * DAY).toISOString().slice(0, 10);
    expect((await as(marketing, 'GET', `/v1/admin/social/stats?from=${long}&to=${today}`)).statusCode).toBe(400);
    const tomorrow = new Date(Date.now() + DAY).toISOString().slice(0, 10);
    expect((await as(marketing, 'GET', `/v1/admin/social/stats?from=${today}&to=${tomorrow}`)).statusCode).toBe(400);
    expect((await as(support, 'GET', `/v1/admin/social/stats?from=${from}&to=${today}`)).statusCode).toBe(403);
  });

  it('shows a person’s social profile and clears the line with a reason, never writing the line in the audit log', async () => {
    const line = 'Call me on 0912 000 0000';
    const hal = await person({ name: 'Hal', purposes: 1 | 2, line });
    const ida = await person({ name: 'Ida', cell: NEAR });
    expect((await wave(ida, hal)).statusCode).toBe(200);

    const read = await as(support, 'GET', `/v1/admin/users/${hal.publicUid}/social`);
    expect(read.statusCode, read.body).toBe(200);
    expect(adminUserSocialSchema.parse(read.json())).toMatchObject({
      profile: { on: true, purposes: [1, 2], line, onMap: true },
      listed: true,
      wavesSent: 0,
      wavesReceived: 1,
    });
    const never = await person({ name: 'Jon', social: false });
    expect((await as(support, 'GET', `/v1/admin/users/${never.publicUid}/social`)).json()).toEqual({ profile: null, listed: false, wavesSent: 0, wavesReceived: 0, plans: [] });
    expect((await as(marketing, 'GET', `/v1/admin/users/${hal.publicUid}/social`)).statusCode).toBe(403);
    expect((await as(chief, 'GET', `/v1/admin/users/${h.app.publicIds.user.encode(h.app.ids.nextId())}/social`)).statusCode).toBe(404);

    const clear = (who: AdminSession) => as(who, 'POST', `/v1/admin/users/${hal.publicUid}/social/clear-line`, { reason: 'contact_details' });
    expect((await clear(support)).statusCode).toBe(403);
    const cleared = await clear(chief);
    expect(cleared.statusCode, cleared.body).toBe(200);
    expect(adminSocialLineClearResultSchema.parse(cleared.json())).toMatchObject({
      social: { profile: { line: null, lineRejectReason: 'contact_details', purposes: [1, 2] }, listed: true },
      sideEffects: 'done',
    });
    const audit = await auditRows(db, { action: 'user.social_line_clear', targetId: hal.id });
    expect(audit).toHaveLength(1);
    expect(audit[0]!.detail).toMatchObject({ before: { length: line.length }, reason: 'contact_details' });
    expect(JSON.stringify(audit[0]!.detail)).not.toContain('0912');
    expect(await row(db, `SELECT kind, note FROM moderation_actions WHERE user_id = $1 ORDER BY id DESC LIMIT 1`, [hal.id])).toEqual({ kind: 7, note: 'social_line' });
    expect(await h.redis.zscore(h.app.keys.socialLineChanged(), hal.id)).not.toBeNull();
    const told = socialProfileSchema.parse((await call(h, '/v1/me/social', { token: hal.token })).json());
    expect(told).toMatchObject({ on: true, purposes: [1, 2], onMap: true });
    expect(told.line).toBeUndefined();
    expect(told.lineRejectReason?.length).toBeGreaterThan(0);

    // Again: nothing to clear, nothing audited.
    expect((await clear(chief)).statusCode).toBe(200);
    expect(await auditRows(db, { action: 'user.social_line_clear', targetId: hal.id })).toHaveLength(1);
    expect((await as(chief, 'POST', `/v1/admin/users/${hal.publicUid}/social/clear-line`, { reason: 'nope' })).statusCode).toBe(400);

    // A new line ends the notice.
    const rewritten = await call(h, '/v1/me/social', { method: 'PUT', token: hal.token, body: { on: true, purposes: [1, 2], line: 'Coffee after work?', onMap: true } });
    expect(rewritten.statusCode, rewritten.body).toBe(200);
    expect(rewritten.json()).toEqual({ on: true, purposes: [1, 2], line: 'Coffee after work?', onMap: true });
  });
});
