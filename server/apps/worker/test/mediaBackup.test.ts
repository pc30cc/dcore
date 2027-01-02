import { createPool, type Pool } from '@app/db';
import { FakeObjectStorage, askMediaBackup, createKeys, createPublicIds, mediaBackupKeys, mediaBackupStanding, owedIn, RoutedStorage, type KeyBuilder } from '@app/shared/server';
import type { Redis } from 'ioredis';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MediaBackup, hostPathOf, type MediaBackupOptions } from '../src/media/backup.js';
import { ensureGroupRoles, hasDatabase, loginRole, migratedDatabase, type TestDatabase } from './db.js';
import { baseEnv, connect, hasRedis, uniqueName } from './support.js';

/**
 * The daily backup of the pictures, voices and videos in a folder, and the
 * restore: only what the database names is taken and comes back, as the
 * worker's own database role.
 */

const body = new TextEncoder().encode('RIFF1234WEBP');
const WEBP = { contentType: 'image/webp' };
const DAY = 86_400_000;

describe.skipIf(!hasDatabase || !hasRedis)('the backup of the media', () => {
  let db: TestDatabase;
  let pg: Pool;
  let role: Awaited<ReturnType<typeof loginRole>>;
  let redis: Redis;
  let keys: KeyBuilder;
  let store: FakeObjectStorage;
  let routed: RoutedStorage;
  let dir: string;
  let clock: number;
  const env = baseEnv();
  const publicIds = createPublicIds(env['ID_PUBLIC_KEY']!, env['ID_BILLING_KEY']!);
  const nextId = async () => (await db.admin.query<{ id: string }>('SELECT id_next()::text AS id')).rows[0]!.id;

  beforeAll(async () => {
    await ensureGroupRoles();
    role = await loginRole(['app_rw']);
    db = await migratedDatabase();
    pg = createPool({ connectionString: db.urlFor(role.name, role.password), applicationName: 'media-backup-test', max: 2 });
    redis = connect();
  }, 90_000);
  afterAll(async () => {
    await pg?.end();
    await redis?.quit();
    await db?.drop();
    await role?.drop();
  });
  beforeEach(async () => {
    keys = createKeys(`${uniqueName('mb').toLowerCase()}:`);
    store = new FakeObjectStorage();
    dir = await mkdtemp(path.join(tmpdir(), 'media-backup-'));
    clock = Date.UTC(2027, 0, 2, 3);
    routed = new RoutedStorage({ server: store, buckets: { media: 'media', private: 'uploads' }, owed: owedIn(redis, keys), signer: null });
    return () => rm(dir, { recursive: true, force: true });
  });

  const backup = (more: Partial<MediaBackupOptions> = {}) =>
    new MediaBackup({ dir, keepDays: 14, routed, pg, redis, keys, publicIds, workerId: 'w1', log: pino({ level: 'silent' }), keepFreeBytes: 0, now: () => clock, ...more });
  const state = async () => (await mediaBackupStanding(redis, keys)).state;
  const has = (file: string) => stat(path.join(dir, file)).then(
    () => true,
    () => false,
  );

  async function person(): Promise<string> {
    return (await db.admin.query<{ id: string }>(`INSERT INTO users (id, birth_date, status, gender, onboarding_step) VALUES (id_next(), '1994-02-03', 3, 1, 50) RETURNING id::text`)).rows[0]!.id;
  }
  /** One of each kind, each named by a row: the keys by kind. */
  async function files() {
    const [a, b] = [await person(), await person()];
    const owner = publicIds.user.encode(a);
    const [photo, video, voice, match, sent, once, report, kept] = [await nextId(), await nextId(), await nextId(), await nextId(), await nextId(), await nextId(), await nextId(), await nextId()];
    const q = (text: string, values: unknown[]) => db.admin.query(text, values);
    await q(`INSERT INTO photos (id, user_id, position, status, width, height, blob_ver) VALUES ($1, $2, 0, 3, 10, 10, 2)`, [photo, a]);
    await q(`INSERT INTO profile_videos (id, user_id, status, duration_ms, w, h) VALUES ($1, $2, 3, 900, 10, 10)`, [video, a]);
    const prompt = (await q(`INSERT INTO prompt_defs (kind, i18n) VALUES (2, '{"en": "Q"}') RETURNING id`, [])).rows[0] as { id: number };
    await q(`INSERT INTO profile_prompts (user_id, position, prompt_id, status, audio_id, audio_mt, audio_ms) VALUES ($1, 0, $2, 2, $3, 1, 4000)`, [a, prompt.id, voice]);
    await q(`INSERT INTO matches (id, user_lo, user_hi, source) VALUES ($1, least($2::bigint, $3::bigint), greatest($2::bigint, $3::bigint), 1)`, [match, a, b]);
    await q(`INSERT INTO messages (match_id, id, sender_id, ref_id, kind, flags) VALUES ($1, id_next(), $2, $3, 2, 0), ($1, id_next(), $2, $4, 2, 16)`, [match, a, sent, once]);
    await q(`INSERT INTO reports (id, reporter_id, target_id, context, reason, evidence) VALUES ($1, $2, $3, 1, 2, '{"v": 1}')`, [report, a, b]);
    const named = { photo: `p/${photo}/2/320.webp`, video: `pv/${owner}/${video}.mp4`, voice: `vp/${owner}/${voice}`, sent: `m/${match}/${sent}`, evidence: `e/${report}/${kept}` };
    const other = { old: `p/${photo}/1/320.webp`, once: `m/${match}/${once}`, orphan: `m/${match}/12`, upload: `u/${photo}` };
    for (const key of [named.photo, named.video, named.voice, other.old]) await store.putObject('media', key, body, WEBP);
    for (const key of [named.sent, named.evidence, other.once, other.orphan, other.upload]) await store.putObject('uploads', key, body, WEBP);
    return { named, other, photo, match, sent };
  }
  const placed = (key: string) => `files/${/^[em]\//.test(key) ? 'private' : 'media'}/${key}`;

  it('takes every file the app names, and none it does not: no old version, upload, orphan or view-once photo', async () => {
    const { named, other } = await files();
    await backup().tick();
    for (const key of Object.values(named)) expect(await has(placed(key)), key).toBe(true);
    for (const key of Object.values(other)) expect(await has(placed(key)), key).toBe(false);
    expect(await state()).toMatchObject({ running: null, error: null, last: { at: clock, stored: 8, storedBytes: 8 * body.length, files: 5, bytes: 5 * body.length, missing: 0 } });
    // Nothing is due within the day, and the next one copies nothing again.
    const file = path.join(dir, placed(named.photo));
    await utimes(file, 1, 1);
    clock += DAY - 1;
    await backup().tick();
    expect((await state()).last!.at).toBe(clock - DAY + 1);
    clock += 1;
    await backup().tick();
    expect((await state()).last).toMatchObject({ at: clock, files: 5 });
    expect((await stat(file)).mtimeMs).toBe(1_000);
  });

  it('brings back what was lost, never what a person deleted', async () => {
    const { named, photo } = await files();
    await backup().tick();
    await db.admin.query('DELETE FROM photos WHERE id = $1', [photo]);
    store.objects.clear();
    clock += DAY;
    await backup().tick();
    expect((await state()).last).toMatchObject({ stored: 0, files: 4, missing: 4 });
    expect(await has(placed(named.photo))).toBe(false);
    expect(await has(`gone/2027-01-03/media/${named.photo}`)).toBe(true);

    await askMediaBackup(redis, keys, 'restore');
    await backup().tick();
    expect([...store.objects.keys()].sort()).toEqual([`media/${named.video}`, `media/${named.voice}`, `uploads/${named.sent}`, `uploads/${named.evidence}`].sort());
    expect(store.objects.get(`media/${named.video}`)?.contentType).toBe('image/webp');
    expect(await mediaBackupStanding(redis, keys)).toMatchObject({ asked: null, state: { restored: { files: 4 }, error: null, last: { missing: 0 } } });
  });

  it('after the database went back to an earlier day, that day’s files come back too, for as many days as they are kept', async () => {
    const { named, match, sent } = await files();
    await backup().tick();
    await db.admin.query('UPDATE messages SET flags = flags | 8 WHERE match_id = $1 AND ref_id = $2', [match, sent]);
    await store.deleteObject('uploads', named.sent);
    clock += DAY;
    await backup().tick();
    expect(await has(placed(named.sent))).toBe(false);
    await askMediaBackup(redis, keys, 'restore');
    await backup().tick();
    expect(store.objects.has(`uploads/${named.sent}`)).toBe(false);
    await db.admin.query('UPDATE messages SET flags = 0 WHERE match_id = $1 AND ref_id = $2', [match, sent]);
    await askMediaBackup(redis, keys, 'restore');
    await backup().tick();
    expect(store.objects.has(`uploads/${named.sent}`)).toBe(true);

    clock += 14 * DAY;
    await backup().tick();
    expect(await readdir(path.join(dir, 'gone'))).toEqual(['2027-01-03']);
    clock += DAY;
    await backup().tick();
    expect(await readdir(path.join(dir, 'gone'))).toEqual([]);
  });

  it('a damaged file in the store does not replace the good one for good', async () => {
    const { named } = await files();
    await backup().tick();
    await store.putObject('media', named.photo, new Uint8Array(3), WEBP);
    clock += DAY;
    await backup().tick();
    expect((await readFile(path.join(dir, placed(named.photo)))).length).toBe(3);
    expect((await readFile(path.join(dir, 'gone/2027-01-03/media', named.photo))).length).toBe(body.length);
  });

  it('says why it stopped, keeps the last good one, and tries again in an hour', async () => {
    await files();
    await backup({ keepFreeBytes: Number.MAX_SAFE_INTEGER }).tick();
    expect(await state()).toMatchObject({ error: 'full', last: null, running: null });
    clock += 3_599_999;
    await backup().tick();
    expect((await state()).error).toBe('full');
    clock += 1;
    await backup().tick();
    expect(await state()).toMatchObject({ error: null, last: { files: 5 } });
    store.listObjects = () => Promise.reject(new Error('down'));
    await askMediaBackup(redis, keys, 'backup');
    await backup().tick();
    expect(await state()).toMatchObject({ error: 'failed', last: { files: 5 } });
    await askMediaBackup(redis, keys, 'backup');
    await backup({ dir: path.join(dir, 'nowhere') }).tick();
    expect((await state()).error).toBe('no_folder');
  });

  it('one process at a time, and a run that was cut off starts again', async () => {
    const { named } = await files();
    const names = mediaBackupKeys(keys);
    await redis.set(names.lease(), 'another', 'PX', 60_000);
    await backup().tick();
    expect(await has('files')).toBe(false);
    await redis.del(names.lease());
    await backup().tick();
    store.objects.clear();
    await redis.set(names.state(), JSON.stringify({ ...(await state()), running: { kind: 'restore', seen: 3, moved: 0 } }));
    await backup().tick();
    expect(store.objects.has(`media/${named.photo}`)).toBe(true);
    expect((await state()).running).toBeNull();
  });

  it('nothing the folder or the store holds under a strange name goes anywhere', async () => {
    await store.putObject('media', 'p/../../out/1/320.webp', body, WEBP);
    await mkdir(path.join(dir, 'files/media/p/x'), { recursive: true });
    await writeFile(path.join(dir, 'files/media/p/x/y'), 'z');
    await askMediaBackup(redis, keys, 'restore');
    await backup().tick();
    clock += DAY;
    await backup().tick();
    expect(store.objects.size).toBe(1);
    expect((await readdir(dir)).sort()).toEqual(['files', 'gone', 'tmp']);
    expect(await readdir(path.join(dir, 'files/media/p'))).toEqual([]);
  });

  it('finds where the folder lies on the server', async () => {
    const mounts = path.join(dir, 'mountinfo');
    await writeFile(mounts, '1 2 0:30 / / rw - overlay overlay rw\n7 1 9:3 /var/lib/docker/volumes/app_media-backups/_data /media-backups rw - ext4 /dev/md3 rw\n');
    expect(await hostPathOf('/media-backups', mounts)).toBe('/var/lib/docker/volumes/app_media-backups/_data');
    expect(await hostPathOf('/', mounts)).toBeNull();
    expect(await hostPathOf('/media-backups', path.join(dir, 'none'))).toBeNull();
  });
});
