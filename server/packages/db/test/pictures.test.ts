import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createPool,
  instrumentPool,
  pictureData,
  pictureDelete,
  pictureForUpdate,
  pictureInsert,
  pictureList,
  picturesForSetting,
  runMigrations,
  statementCounter,
  withTransaction,
  type Pool,
} from '../src/index.js';
import { createTempDatabase, hasDatabase, type TempDatabase } from './support.js';

/**
 * The panel's pictures (0100): one row a picture whatever it is called, the
 * cap, the settings that show one, and that a setting saved while a delete
 * waits is seen by it.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const HASH = 'a'.repeat(32);
const picture = (hash = HASH, name = 'Spring') => ({ hash, name, width: 1080, height: 720, blurhash: 'LEHV6nWB2yk8', data: Buffer.from(`webp ${hash}`) });

describe.skipIf(!hasDatabase)('the picture library SQL', () => {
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
    pool = instrumentPool(createPool({ connectionString: db.url, applicationName: 'db-pictures-test', max: 3 }));
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
  });

  beforeEach(async () => {
    await client.query('DELETE FROM app_pictures');
    await client.query(`DELETE FROM app_config WHERE key LIKE 'test.%'`);
  });

  const shownBy = (key: string, hash: string) =>
    client.query(`INSERT INTO app_config (key, value) VALUES ($1, jsonb_build_object('list', jsonb_build_array(jsonb_build_object('picture', '/v1/pictures/' || $2::text || '.webp'))))`, [key, hash]);

  it('keeps a picture once, under the name it was added with, and its bytes as they were', async () => {
    const added = await pictureInsert(pool, picture(), null, 10);
    expect(added).toMatchObject({ outcome: 'added', row: { hash: HASH, name: 'Spring', bytes: 37, usedBy: [], createdBy: null } });
    expect(await pictureInsert(pool, picture(HASH, 'Another name'), null, 10)).toEqual({ outcome: 'known', row: added.row });
    const read = await statementCounter.measure(() => pictureData(pool, HASH));
    expect([read.result?.toString(), read.tally.statements]).toEqual([`webp ${HASH}`, 1]);
    expect(await pictureData(pool, 'b'.repeat(32))).toBeNull();
  });

  it('takes no more than it may keep, and still knows the ones it has', async () => {
    await pictureInsert(pool, picture(), null, 1);
    expect(await pictureInsert(pool, picture('b'.repeat(32)), null, 1)).toEqual({ outcome: 'full', row: null });
    expect((await pictureInsert(pool, picture(), null, 1)).outcome).toBe('known');
  });

  it('names the settings that show each, the newest picture first', async () => {
    await pictureInsert(pool, picture(), null, 10);
    await pictureInsert(pool, picture('b'.repeat(32), 'Autumn'), null, 10);
    await shownBy('test.two', HASH);
    await shownBy('test.one', HASH);
    const listed = await statementCounter.measure(() => pictureList(pool, 10));
    expect(listed.result.map((row) => [row.name, row.usedBy])).toEqual([
      ['Autumn', []],
      ['Spring', ['test.one', 'test.two']],
    ]);
    expect(listed.tally.statements).toBe(1);
  });

  it('deletes one only while no setting shows it, one saved a moment ago included', async () => {
    const { row } = await pictureInsert(pool, picture(), null, 10);
    const saving = await pool.connect();
    try {
      await saving.query('BEGIN');
      expect(await picturesForSetting(saving, [HASH, 'c'.repeat(32)])).toEqual([HASH]);
      await saving.query(`INSERT INTO app_config (key, value) VALUES ('test.saving', to_jsonb('/v1/pictures/' || $1::text || '.webp'))`, [HASH]);
      const deleting = withTransaction(pool, async (tx) => {
        expect(await pictureForUpdate(tx, row!.id)).not.toBeNull();
        return pictureDelete(tx, row!.id);
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      await saving.query('COMMIT');
      expect(await deleting).toEqual(['test.saving']);
    } finally {
      saving.release();
    }
    expect(await pictureList(pool, 10)).toHaveLength(1);
    await client.query(`DELETE FROM app_config WHERE key = 'test.saving'`);
    expect(await pictureDelete(pool, row!.id)).toEqual([]);
    expect(await pictureList(pool, 10)).toEqual([]);
    expect(await picturesForSetting(pool, [HASH])).toEqual([]);
  });

  it('refuses a name that is no hash and a row whose bytes are not all there', async () => {
    await expect(pictureInsert(pool, picture('not-a-hash'), null, 10)).rejects.toThrow(/app_pictures_hash_check/);
    await expect(client.query(`INSERT INTO app_pictures (hash, name, width, height, bytes, blurhash, data) VALUES ($1, 'x', 1, 1, 5, 'LEHV6n', 'abc')`, [HASH])).rejects.toThrow(/app_pictures_whole/);
    const { rows } = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM information_schema.column_privileges WHERE table_name = 'app_pictures' AND grantee = 'app_ro' AND column_name = 'data'`);
    expect(rows[0]!.n).toBe(0);
  });
});
