import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  adminClearSocialLine,
  adminUserSocial,
  createPool,
  hideReceivedWave,
  instrumentPool,
  receivedWaves,
  runMigrations,
  saveSocialProfile,
  socialCandidates,
  socialHomeOf,
  socialMapCounts,
  socialProfileOf,
  socialViewer,
  socialWave,
  sweepSocialWaves,
  type Pool,
} from '../src/index.js';
import { createTempDatabase, hasDatabase, type TempDatabase } from './support.js';

/**
 * Social mode (0051): social_discovery kept by its triggers, the profile's
 * one-statement save, the worker's candidates through the visibility rule,
 * a wave and a wave back (the match, source 5), the waves received, the map
 * counts, the sweep, the purge and the panel's reads.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));

// Resolution-7 cells: two neighbours in one resolution-5 cell, and one about 69 km away.
const HOME = { cell: '608692970719281151', lat: 37.77352, lng: -122.41827 };
const NEXT = { cell: '608692970819944447', lat: 37.76423, lng: -122.39314 };
const FAR = { cell: '608693228970967039', lat: 37.33034, lng: -121.87734 };
const HOME_R5 = BigInt('0x85283083fffffff').toString();

describe.skipIf(!hasDatabase)('social mode SQL', () => {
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
    pool = instrumentPool(createPool({ connectionString: db.url, applicationName: 'db-social-test', max: 3 }));
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
  });

  beforeEach(async () => {
    await client.query('DELETE FROM social_waves');
    await client.query('DELETE FROM social_profiles');
  });

  const scalar = async <T>(text: string, params: unknown[] = []): Promise<T> => (await client.query<{ v: T }>(text, params)).rows[0]!.v;
  const listed = async (id: string) => (await scalar<number>('SELECT count(user_id)::int AS v FROM social_discovery WHERE user_id = $1', [id])) === 1;
  /** A save that is not refused for its line's contact details. */
  async function saveSocial(w: Parameters<typeof saveSocialProfile>[1]) {
    const saved = await saveSocialProfile(pool, w);
    if (saved === 'contact') throw new Error('the line was refused');
    return saved;
  }

  interface PersonOptions {
    at?: typeof HOME;
    photos?: number;
    test?: boolean;
    purposes?: number;
    onMap?: boolean;
    line?: string;
    social?: boolean;
    hideDistance?: boolean;
  }

  /** An active person with two approved photos, a place and (unless `social: false`) social mode on with a profile. */
  async function person(options: PersonOptions = {}): Promise<string> {
    const at = options.at ?? HOME;
    const id = await scalar<string>(
      `INSERT INTO users (id, birth_date, status, gender, onboarding_step, flags, country)
       VALUES (id_next(), DATE '1995-03-01', 3, 1, 50, $1, 'US') RETURNING id::text AS v`,
      [options.test ? 1 : 0],
    );
    await client.query(`INSERT INTO profiles (user_id, display_name, completeness, mode_social, hide_distance) VALUES ($1, 'p', 80, $2, $3)`, [
      id,
      options.social !== false,
      options.hideDistance === true,
    ]);
    await client.query(
      `INSERT INTO user_locations (user_id, home_h3, source, country, home_geo)
       VALUES ($1, $2, 1, 'US', ST_SetSRID(ST_MakePoint($4, $3), 4326)::geography)`,
      [id, at.cell, at.lat, at.lng],
    );
    for (let position = 0; position < (options.photos ?? 2); position += 1) {
      await client.query(`INSERT INTO photos (id, user_id, position, status) VALUES (id_next(), $1, $2, 3)`, [id, position]);
    }
    if (options.social !== false) {
      await client.query(`INSERT INTO social_profiles (user_id, purposes, on_map, line) VALUES ($1, $2, $3, $4)`, [
        id,
        options.purposes ?? 1,
        options.onMap ?? true,
        options.line ?? null,
      ]);
    }
    return id;
  }

  const near = (viewerId: string, extra: { purpose?: number; radiusM?: number } = {}) =>
    socialCandidates(pool, {
      viewerId,
      near: true,
      res: 5,
      cells: [HOME_R5],
      center: { lat: HOME.lat, lng: HOME.lng },
      radiusM: extra.radiusM ?? 25_000,
      purpose: extra.purpose ?? null,
      limit: 60,
    });

  it('keeps social_discovery with its sources: mode, incognito, photos, shadowban, map flag and travel', async () => {
    const id = await person({ onMap: false });
    expect(await listed(id)).toBe(true);
    expect(await scalar<number>('SELECT flags::int AS v FROM social_discovery WHERE user_id = $1', [id]) & 2).toBe(0);

    await client.query('UPDATE social_profiles SET on_map = true WHERE user_id = $1', [id]);
    expect(await scalar<number>('SELECT flags::int AS v FROM social_discovery WHERE user_id = $1', [id]) & 2).toBe(2);

    await client.query('UPDATE profiles SET incognito = true WHERE user_id = $1', [id]);
    expect(await listed(id)).toBe(false);
    await client.query('UPDATE profiles SET incognito = false WHERE user_id = $1', [id]);
    expect(await listed(id)).toBe(true);

    await client.query('UPDATE profiles SET mode_social = false WHERE user_id = $1', [id]);
    expect(await listed(id)).toBe(false);
    await client.query('UPDATE profiles SET mode_social = true WHERE user_id = $1', [id]);
    expect(await listed(id)).toBe(true);

    await client.query('DELETE FROM photos WHERE user_id = $1 AND position = 1', [id]);
    expect(await listed(id)).toBe(false);
    await client.query(`INSERT INTO photos (id, user_id, position, status) VALUES (id_next(), $1, 1, 3)`, [id]);
    expect(await listed(id)).toBe(true);

    await client.query('UPDATE users SET is_shadowbanned = true WHERE id = $1', [id]);
    expect(await listed(id)).toBe(false);
    await client.query('UPDATE users SET is_shadowbanned = false WHERE id = $1', [id]);

    await client.query(
      `UPDATE user_locations SET travel_until = now() + interval '1 day', travel_h3 = $2, travel_country = 'US',
              travel_geo = ST_SetSRID(ST_MakePoint($4, $3), 4326)::geography
        WHERE user_id = $1`,
      [id, FAR.cell, FAR.lat, FAR.lng],
    );
    expect(await scalar<string>('SELECT h3_r7::text AS v FROM social_discovery WHERE user_id = $1', [id])).toBe(FAR.cell);

    await client.query('UPDATE social_profiles SET purposes = 6 WHERE user_id = $1', [id]);
    expect(await scalar<number>('SELECT purposes::int AS v FROM social_discovery WHERE user_id = $1', [id])).toBe(6);

    // Active today reaches the social row too.
    await client.query(`UPDATE social_discovery SET active_on = current_date - 3 WHERE user_id = $1`, [id]);
    await client.query('SELECT users_mark_active(ARRAY[$1::bigint], current_date)', [id]);
    expect(await scalar<boolean>('SELECT active_on = current_date AS v FROM social_discovery WHERE user_id = $1', [id])).toBe(true);
  });

  it('refuses a profile with no purpose, four of them, or a line on two lines', async () => {
    const id = await person({ social: false });
    const insert = (purposes: number, line: string | null) =>
      client.query('INSERT INTO social_profiles (user_id, purposes, line) VALUES ($1, $2, $3)', [id, purposes, line]).then(
        () => 'ok',
        (error: { code?: string }) => error.code,
      );
    expect(await insert(0, null)).toBe('23514');
    expect(await insert(15, null)).toBe('23514');
    expect(await insert(1, 'one\ntwo')).toBe('23514');
    expect(await insert(1, ' padded')).toBe('23514');
    expect(await insert(7, 'Coffee and a walk')).toBe('ok');
  });

  it('saves the switch and the profile in one statement, keeping the purposes when none are given', async () => {
    const id = await person({ social: false });
    expect(await socialProfileOf(pool, id)).toEqual({ on: false, profile: null });

    // Off without purposes: only the switch.
    expect(await saveSocialProfile(pool, { userId: id, on: false, purposes: null, onMap: true, line: null })).toEqual({ on: false, profile: null });
    expect(await scalar<boolean>('SELECT mode_social AS v FROM profiles WHERE user_id = $1', [id])).toBe(false);

    const saved = await saveSocial({ userId: id, on: true, purposes: 5, onMap: false, line: 'Morning runs' });
    expect(saved?.on).toBe(true);
    expect(saved?.profile).toMatchObject({ purposes: 5, onMap: false, line: 'Morning runs', lineRejectReason: null });
    expect(await listed(id)).toBe(true);

    const off = await saveSocial({ userId: id, on: false, purposes: null, onMap: false, line: 'Morning runs' });
    expect(off?.profile?.purposes).toBe(5);
    expect(await listed(id)).toBe(false);
    expect(await socialProfileOf(pool, id)).toMatchObject({ on: false, profile: { purposes: 5, line: 'Morning runs' } });

    // A line with contact details: never refused while turning off or staying off; refused, nothing written, when
    // the save turns social mode on, or changes the line while it stays on; a line kept as stored while on goes.
    const contact = 'Call 0912 345 6789';
    expect(await saveSocial({ userId: id, on: false, purposes: null, onMap: false, line: contact })).toMatchObject({ on: false, profile: { line: contact } });
    expect(await saveSocialProfile(pool, { userId: id, on: true, purposes: null, onMap: false, line: contact, lineContact: true })).toBe('contact');
    expect(await socialProfileOf(pool, id)).toMatchObject({ on: false, profile: { line: contact } });
    expect(await listed(id)).toBe(false);
    await saveSocial({ userId: id, on: true, purposes: null, onMap: false, line: 'Morning runs' });
    expect(await saveSocialProfile(pool, { userId: id, on: true, purposes: 3, onMap: true, line: contact, lineContact: true })).toBe('contact');
    expect(await socialProfileOf(pool, id)).toMatchObject({ on: true, profile: { purposes: 5, onMap: false, line: 'Morning runs' } });
    await pool.query('UPDATE social_profiles SET line = $2 WHERE user_id = $1', [id, contact]);
    expect(await saveSocial({ userId: id, on: true, purposes: 3, onMap: true, line: contact, lineContact: true })).toMatchObject({ on: true, profile: { purposes: 3, line: contact } });
    expect(await saveSocial({ userId: id, on: false, purposes: null, onMap: true, line: contact, lineContact: true })).toMatchObject({ on: false });
    expect(await listed(id)).toBe(false);

    expect(await saveSocialProfile(pool, { userId: '999999999', on: true, purposes: 1, onMap: true, line: null })).toBeNull();
  });

  it('lists members nearby through the visibility rule, nearest first, by purpose and by cell', async () => {
    const viewer = await person();
    const close = await person({ purposes: 1 | 2, line: 'Coffee after work?' });
    const next = await person({ at: NEXT, purposes: 2, onMap: false });
    const far = await person({ at: FAR });
    const hidden = await person({ at: NEXT, hideDistance: true });
    const tester = await person({ test: true });
    const blocked = await person();
    const matched = await person();
    const offMode = await person();
    await client.query('UPDATE profiles SET mode_social = false WHERE user_id = $1', [offMode]);
    await client.query(
      `INSERT INTO blocks (user_lo, user_hi, blocked_by) VALUES (least($1::bigint, $2::bigint), greatest($1::bigint, $2::bigint), 1)`,
      [viewer, blocked],
    );
    await client.query(
      `INSERT INTO matches (id, user_lo, user_hi, source) VALUES (id_next(), least($1::bigint, $2::bigint), greatest($1::bigint, $2::bigint), 1)`,
      [viewer, matched],
    );
    await client.query('INSERT INTO social_waves (from_id, to_id) VALUES ($1, $2)', [next, viewer]);

    const rows = await near(viewer);
    const ids = rows.map((r) => r.userId);
    expect(ids).toEqual(expect.arrayContaining([close, next, hidden]));
    for (const out of [viewer, far, tester, blocked, matched, offMode]) expect(ids).not.toContain(out);
    // Nearest first, the hidden distance last.
    expect(ids.indexOf(close)).toBeLessThan(ids.indexOf(next));
    expect(ids.at(-1)).toBe(hidden);
    expect(rows.find((r) => r.userId === next)?.waved).toBe(true);
    expect(rows.find((r) => r.userId === close)).toMatchObject({ waved: false, line: 'Coffee after work?' });
    expect(rows.find((r) => r.userId === next)?.line).toBeNull();

    expect((await near(viewer, { purpose: 2 })).map((r) => r.userId).sort()).toEqual([close, next].sort());

    // By cell: only people on the map.
    const inCell = await socialCandidates(pool, {
      viewerId: viewer,
      near: false,
      res: 7,
      cells: [NEXT.cell],
      center: { lat: HOME.lat, lng: HOME.lng },
      radiusM: null,
      purpose: null,
      limit: 60,
    });
    expect(inCell.map((r) => r.userId)).toEqual([hidden]);

    // A test viewer sees test accounts only.
    const testViewer = await person({ test: true });
    expect((await near(testViewer)).map((r) => r.userId)).toEqual([tester]);

    expect(await socialViewer(pool, viewer)).toEqual({ cell: HOME.cell, test: false, on: true });
    expect(await socialHomeOf(pool, viewer)).toEqual({ cell: HOME.cell, hiderCells: [] });
  });

  it('waves, refuses a second one, and opens the chat on a wave back (source 5), both rows gone', async () => {
    const a = await person();
    const b = await person();
    const stranger = await person({ social: false });

    expect(await socialWave(pool, { fromId: a, toId: stranger, matchId: '1' })).toEqual({ outcome: 'not_found' });
    expect(await socialWave(pool, { fromId: a, toId: b, matchId: '1' })).toEqual({ outcome: 'waved', notify: true });
    expect(await socialWave(pool, { fromId: a, toId: b, matchId: '1' })).toEqual({ outcome: 'already' });

    const matchId = await scalar<string>('SELECT id_next()::text AS v');
    const back = await socialWave(pool, { fromId: b, toId: a, matchId });
    expect(back.outcome).toBe('matched');
    if (back.outcome !== 'matched') return;
    expect(back.match).toMatchObject({ id: matchId, source: 5, state: 1, created: true });
    expect(back.match.loCard).not.toBeNull();
    expect(await scalar<number>('SELECT count(from_id)::int AS v FROM social_waves')).toBe(0);
    expect(await scalar<number>('SELECT source::int AS v FROM matches WHERE id = $1', [matchId])).toBe(5);

    expect(await socialWave(pool, { fromId: a, toId: b, matchId: '1' })).toEqual({ outcome: 'chat', matchId });
    await client.query('UPDATE matches SET state = 2, ended_at = now(), ended_by = 1 WHERE id = $1', [matchId]);
    expect(await socialWave(pool, { fromId: a, toId: b, matchId: '1' })).toEqual({ outcome: 'not_found' });
  });

  it("keeps a shadowbanned sender's wave back unmatched and tells nobody", async () => {
    const a = await person();
    const b = await person();
    expect((await socialWave(pool, { fromId: a, toId: b, matchId: '1' })).outcome).toBe('waved');
    await client.query('UPDATE users SET is_shadowbanned = true WHERE id = $1', [b]);
    const matchId = await scalar<string>('SELECT id_next()::text AS v');
    // b may still see a, but a may not see b: no match, the wave is kept silently.
    expect(await socialWave(pool, { fromId: b, toId: a, matchId })).toEqual({ outcome: 'waved', notify: false });
    expect(await scalar<number>('SELECT count(id)::int AS v FROM matches WHERE id = $1', [matchId])).toBe(0);
    await client.query('UPDATE users SET is_shadowbanned = false WHERE id = $1', [b]);
  });

  it('lists the waves received newest first, visible senders only, and hides one', async () => {
    const me = await person();
    const one = await person({ line: 'Hi there', purposes: 4 });
    const two = await person({ at: FAR });
    const banned = await person();
    await client.query(`INSERT INTO social_waves (from_id, to_id, created_at) VALUES ($1, $3, now() - interval '2 hours'), ($2, $3, now() - interval '1 hour'), ($4, $3, now())`, [
      one,
      two,
      me,
      banned,
    ]);
    await client.query('UPDATE users SET status = 6 WHERE id = $1', [banned]);

    const first = await receivedWaves(pool, { userId: me, before: null, limit: 1 });
    expect(first.map((r) => r.fromId)).toEqual([two, one]);
    expect(first[0]!.distanceM).toBeGreaterThan(60_000);
    const rest = await receivedWaves(pool, { userId: me, before: { atMs: first[0]!.atMs, fromId: first[0]!.fromId }, limit: 5 });
    expect(rest).toEqual([expect.objectContaining({ fromId: one, purposes: 4, line: 'Hi there' })]);
    expect(rest[0]!.distanceM).toBe(0);

    expect(await hideReceivedWave(pool, me, one)).toBe(true);
    expect(await hideReceivedWave(pool, me, one)).toBe(false);
    expect((await receivedWaves(pool, { userId: me, before: null, limit: 5 })).map((r) => r.fromId)).toEqual([two]);
  });

  it('counts the map per cell without test accounts, sweeps old waves and forgets a purged account', async () => {
    await client.query('DELETE FROM social_discovery');
    const a = await person({ at: HOME });
    await person({ at: HOME, onMap: false });
    await person({ at: NEXT });
    await person({ at: HOME, test: true });
    const counts = await socialMapCounts(pool);
    const home = counts.find((c) => c.r7 === HOME.cell);
    expect(home).toMatchObject({ onMap: 1, members: 2 });
    expect(counts.find((c) => c.r7 === NEXT.cell)).toMatchObject({ onMap: 1, members: 1 });
    expect(counts.reduce((n, c) => n + c.members, 0)).toBe(3);

    const b = await person();
    await client.query(`INSERT INTO social_waves (from_id, to_id, created_at) VALUES ($1, $2, now() - interval '31 days'), ($2, $1, now())`, [a, b]);
    expect(await sweepSocialWaves(pool, 30, 100)).toBe(1);
    expect(await scalar<number>('SELECT count(from_id)::int AS v FROM social_waves')).toBe(1);

    // The real purge: a deleted account past its grace becomes a tombstone (status 8).
    await client.query(`UPDATE users SET status = 7, deleted_at = now() - interval '400 days' WHERE id = $1`, [b]);
    expect(await scalar<{ outcome: string }>('SELECT account_purge($1) AS v', [b])).toMatchObject({ outcome: 'purged' });
    expect(await scalar<number>('SELECT count(from_id)::int AS v FROM social_waves')).toBe(0);
    expect(await scalar<number>('SELECT count(user_id)::int AS v FROM social_profiles WHERE user_id = $1', [b])).toBe(0);
    expect(await listed(b)).toBe(false);
  });

  it('reads a person for the panel and clears the line with a kind-7 record', async () => {
    const id = await person({ line: 'Call me on 0912', purposes: 3 });
    const other = await person();
    await client.query('INSERT INTO social_waves (from_id, to_id) VALUES ($1, $2)', [id, other]);
    expect(await adminUserSocial(pool, id)).toMatchObject({ on: true, listed: true, wavesSent: 1, wavesReceived: 0, profile: { line: 'Call me on 0912', purposes: 3 } });

    const actionId = await scalar<string>('SELECT id_next()::text AS v');
    expect(await adminClearSocialLine(pool, { userId: id, reasonCode: 1, reasonText: 'Contact details', actionId, adminId: null })).toEqual({
      outcome: 'cleared',
      length: 15,
      actionId,
    });
    expect(await scalar<string>(`SELECT note AS v FROM moderation_actions WHERE id = $1 AND kind = 7`, [actionId])).toBe('social_line');
    expect(await socialProfileOf(pool, id)).toMatchObject({ profile: { line: null, lineRejectReason: 1 } });
    expect(await adminClearSocialLine(pool, { userId: id, reasonCode: 1, reasonText: 'x', actionId: '1', adminId: null })).toEqual({ outcome: 'unchanged' });
    expect(await adminClearSocialLine(pool, { userId: '999999999', reasonCode: 1, reasonText: 'x', actionId: '1', adminId: null })).toEqual({ outcome: 'missing' });

    // A new line forgets the reason.
    const saved = await saveSocial({ userId: id, on: true, purposes: null, onMap: true, line: 'Coffee lover' });
    expect(saved?.profile).toMatchObject({ line: 'Coffee lover', lineRejectReason: null });
    expect(await adminUserSocial(pool, '999999999')).toBeNull();
  });
});
