import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  accountView,
  adminClearProfileLinks,
  adminUserView,
  createPool,
  exportAccount,
  noChange,
  profileCards,
  profileFor,
  runMigrations,
  writeProfile,
  type Pool,
} from '../src/index.js';
import { createTempDatabase, hasDatabase, requireSetup, type TempDatabase } from './support.js';

/**
 * Migration 0057 on the real migrations: profiles.instagram and
 * profiles.spotify hold only the reduced forms (their checks), the edit's
 * one statement writes and removes them without touching the card's
 * version, the owner's view, the panel's view and the export carry them,
 * the card never does, an opened profile carries them only within an active
 * conversation and only as asked, and the panel's clear is one statement
 * with its kind-7 record.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const TRACK = 'track:4uLU6hMCjMI75M1A2tKUQC';
const BOTH = { instagram: true, spotify: true };

describe.skipIf(!hasDatabase)('profile links (migration 0057)', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let pool: Pool;

  beforeAll(async () => {
    db = await createTempDatabase();
    client = new pg.Client({ connectionString: db.url });
    await client.connect();
    try {
      await client.query('CREATE EXTENSION IF NOT EXISTS postgis');
    } catch {
      requireSetup(false, 'PostGIS cannot be created in a new database');
      return;
    }
    await runMigrations({ connectionString: db.url, directory: MIGRATIONS, log: { info: () => undefined, warn: () => undefined } });
    pool = createPool({ connectionString: db.url, applicationName: 'db-links-test', max: 2 });
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
  });

  const scalar = async <T>(text: string, params: unknown[] = []): Promise<T> => (await client.query<{ v: T }>(text, params)).rows[0]!.v;

  async function person(): Promise<string> {
    const id = await scalar<string>(
      `INSERT INTO users (id, birth_date, status, gender, onboarding_step, country) VALUES (id_next(), '1994-02-03', 3, 1, 50, 'TR') RETURNING id::text AS v`,
    );
    await client.query(`INSERT INTO profiles (user_id, display_name, text_state) VALUES ($1, 'Sam', 2)`, [id]);
    await client.query(`INSERT INTO photos (id, user_id, position, status) VALUES (id_next(), $1, 0, 3)`, [id]);
    return id;
  }

  async function refused(column: 'instagram' | 'spotify', value: string): Promise<string | undefined> {
    const id = await person();
    try {
      await client.query(`UPDATE profiles SET ${column} = $2 WHERE user_id = $1`, [id, value]);
      return undefined;
    } catch (error) {
      return (error as { constraint?: string }).constraint;
    }
  }

  const write = (id: string, links: { instagram?: string | null; spotify?: string | null }) =>
    writeProfile(pool, id, {
      about: noChange(),
      jobTitle: noChange(),
      intention: noChange(),
      ...(links.instagram !== undefined ? { instagram: { set: true as const, value: links.instagram } } : {}),
      ...(links.spotify !== undefined ? { spotify: { set: true as const, value: links.spotify } } : {}),
    });

  it('holds only the reduced forms', async () => {
    for (const bad of ['Sara.K', '@sara', '.sara', 'sara.', 'sa..ra', 'a'.repeat(31), '', 'sara k', 'sara-k', 'instagram.com/sara']) {
      expect(await refused('instagram', bad), bad).toBe('profiles_instagram_format');
    }
    for (const good of ['sara.k_92', 'a', '_', 'a'.repeat(30), '_sara_', 's.a.r.a']) expect(await refused('instagram', good), good).toBeUndefined();

    for (const bad of [
      'track:4uLU6hMCjMI75M1A2tKUQ',
      'track:4uLU6hMCjMI75M1A2tKUQCx',
      'episode:4uLU6hMCjMI75M1A2tKUQC',
      'show:4uLU6hMCjMI75M1A2tKUQC',
      'track:4uLU6hMCjMI75M1A2tKUQ-',
      'Track:4uLU6hMCjMI75M1A2tKUQC',
      'user:',
      `user:${'a'.repeat(65)}`,
      'user:sara k',
      'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC',
      '4uLU6hMCjMI75M1A2tKUQC',
    ]) {
      expect(await refused('spotify', bad), bad).toBe('profiles_spotify_format');
    }
    for (const good of [TRACK, 'artist:0OdUWJ0sBjDrqHygGUXeCF', 'album:1A2GTWGtFfWp7KSQTwWOyo', 'playlist:37i9dQZF1DXcBWIGoYBM5M', 'user:Sara.K-92_x']) {
      expect(await refused('spotify', good), good).toBeUndefined();
    }
  });

  it('writes and removes them in the edit, leaving the card and its version alone', async () => {
    const id = await person();
    const version = await scalar<number>('SELECT version AS v FROM profiles WHERE user_id = $1', [id]);

    expect(await write(id, { instagram: 'sara.k_92', spotify: TRACK })).toEqual({ profile: true });
    expect(await scalar('SELECT jsonb_build_object($$i$$, instagram, $$s$$, spotify) AS v FROM profiles WHERE user_id = $1', [id])).toEqual({
      i: 'sara.k_92',
      s: TRACK,
    });
    expect(await scalar<number>('SELECT version AS v FROM profiles WHERE user_id = $1', [id])).toBe(version);

    // One left as it is when the edit does not name it.
    await write(id, { instagram: null });
    expect(await scalar('SELECT jsonb_build_object($$i$$, instagram, $$s$$, spotify) AS v FROM profiles WHERE user_id = $1', [id])).toEqual({
      i: null,
      s: TRACK,
    });

    const view = await accountView(pool, id);
    expect(view.kind === 'account' && view.view.profile).toMatchObject({ spotify: TRACK });
    expect(view.kind === 'account' && view.view.profile && 'instagram' in view.view.profile).toBe(false);

    const cards = await profileCards(pool, [id]);
    expect(JSON.stringify(cards.get(id))).not.toContain('track:');
    expect(JSON.stringify(cards.get(id))).not.toMatch(/instagram|spotify/);
    expect(await scalar<number>('SELECT version AS v FROM profiles WHERE user_id = $1', [id])).toBe(version);
  });

  it('carries them on an opened profile only within an active conversation, and only as asked', async () => {
    const [viewer, target, stranger] = [await person(), await person(), await person()];
    await write(target, { instagram: 'sara.k_92', spotify: TRACK });

    // No conversation: none.
    expect(await profileFor(pool, stranger, target, 30, BOTH)).toMatchObject({ visible: true, links: null });

    await client.query(
      `INSERT INTO matches (id, user_lo, user_hi, source) VALUES (id_next(), least($1::bigint, $2::bigint), greatest($1::bigint, $2::bigint), 3)`,
      [viewer, target],
    );
    expect(await profileFor(pool, viewer, target, 30, BOTH)).toMatchObject({ visible: true, links: { instagram: 'sara.k_92', spotify: TRACK } });
    expect((await profileFor(pool, viewer, target, 30, { instagram: false, spotify: true })).links).toEqual({ spotify: TRACK });
    expect((await profileFor(pool, viewer, target, 30, { instagram: true, spotify: false })).links).toEqual({ instagram: 'sara.k_92' });
    expect((await profileFor(pool, viewer, target, 30)).links).toBeNull();
    expect(JSON.stringify((await profileFor(pool, viewer, target, 30, BOTH)).card)).not.toMatch(/instagram|spotify|sara\.k_92/);

    // Only the turned-off one is set: none.
    await write(target, { spotify: null });
    expect((await profileFor(pool, viewer, target, 30, { instagram: false, spotify: true })).links).toBeNull();

    // Ended: not visible, and no links.
    await client.query(
      `UPDATE matches SET state = 2, ended_at = now(), ended_by = 1
        WHERE user_lo = least($1::bigint, $2::bigint) AND user_hi = greatest($1::bigint, $2::bigint)`,
      [viewer, target],
    );
    expect(await profileFor(pool, viewer, target, 30, BOTH)).toMatchObject({ visible: false, links: null });
  });

  it('clears both in one statement for the panel, with a kind-7 record, and exports them', async () => {
    const id = await person();
    await write(id, { instagram: 'sara.k_92', spotify: TRACK });
    expect((await adminUserView(pool, id))?.profile).toMatchObject({ instagram: 'sara.k_92', spotify: TRACK });

    const exported = await exportAccount(pool, id);
    expect(exported?.data['profile']).toMatchObject({ instagram: 'sara.k_92', spotify: TRACK });

    const actionId = await scalar<string>('SELECT id_next()::text AS v');
    const cleared = await adminClearProfileLinks(pool, { userId: id, reasonCode: 1, reasonText: 'Contact details', actionId, adminId: null });
    expect(cleared).toMatchObject({ outcome: 'cleared', before: { instagram: true, spotify: true }, actionId });
    expect(cleared.outcome === 'cleared' && cleared.view.id).toBe(id);
    expect(await scalar('SELECT jsonb_build_object($$k$$, kind, $$n$$, note, $$r$$, reason_code) AS v FROM moderation_actions WHERE id = $1', [actionId])).toEqual({
      k: 7,
      n: 'profile_links',
      r: 1,
    });
    expect((await adminUserView(pool, id))?.profile).toMatchObject({ instagram: null, spotify: null });
    const after = await exportAccount(pool, id);
    expect(after?.data['profile']).not.toHaveProperty('instagram');

    expect(await adminClearProfileLinks(pool, { userId: id, reasonCode: 1, reasonText: 'x', actionId: '1', adminId: null })).toMatchObject({ outcome: 'unchanged' });
    expect(await adminClearProfileLinks(pool, { userId: '999999999', reasonCode: 1, reasonText: 'x', actionId: '1', adminId: null })).toEqual({ outcome: 'missing' });

    // Only one set: `before` says which.
    await write(id, { spotify: TRACK });
    const second = await scalar<string>('SELECT id_next()::text AS v');
    expect(await adminClearProfileLinks(pool, { userId: id, reasonCode: 2, reasonText: 'Offensive', actionId: second, adminId: null })).toMatchObject({
      outcome: 'cleared',
      before: { instagram: false, spotify: true },
    });
  });

  it('seeds the switch with both on', async () => {
    expect(await scalar(`SELECT value AS v FROM app_config WHERE key = 'profile.links'`)).toEqual({ instagram: true, spotify: true });
  });
});
