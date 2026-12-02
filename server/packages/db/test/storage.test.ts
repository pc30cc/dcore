import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  adminDecidePhoto,
  configSnapshot,
  createPool,
  deletePhoto,
  instrumentPool,
  purgePhotos,
  runMigrations,
  statementCounter,
  storageConfig,
  storageDeleteClaim,
  storageDeleteHeads,
  storageDeleteSettle,
  storageLedgerAdd,
  storageMarkDirty,
  storagePhotoStates,
  storageRecopyClaim,
  storageRecopyDone,
  storageTargetsOf,
  storageTick,
  storageTickHeads,
  type MigrationLog,
  type Pool,
} from '../src/index.js';
import { createTempDatabase, hasDatabase, requireSetup, type TempDatabase } from './support.js';

/**
 * Migration 0042 (the storage pool) and its queries on the real migrations:
 * the seeded member 0 and pool row, the checks, uniqueness and grants; the
 * deletion ledger written inside the statements that delete, purge, reject
 * or hide (deletePhoto, account_purge_photos, photo_decide, the users
 * trigger), `copies_until`; the delete batch's claim, settle and heads
 * statements (two connections for the races), the tick, re-copy requests,
 * the walk's photo states and the views the API and the worker load.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const FILE = '0042_storage_pool.sql';
const GROUP_ROLES = ['app_rw', 'app_ro', 'app_maint'] as const;
const quiet: MigrationLog = { info: () => undefined, warn: () => undefined };
const MINUTE = 60_000;
const DAY = 86_400_000;

async function sqlState(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

async function ensureRoles(client: pg.Client): Promise<boolean> {
  for (const role of GROUP_ROLES) {
    const { rowCount } = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
    if (rowCount) continue;
    try {
      await client.query(`CREATE ROLE ${role} NOLOGIN`);
    } catch {
      return false;
    }
  }
  return true;
}

describe.skipIf(!hasDatabase)('storage pool (migration 0042)', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let other: pg.Client;
  let pool: Pool;
  let ready = false;
  let roles = false;
  let seq = 0;

  beforeAll(async () => {
    db = await createTempDatabase();
    client = new pg.Client({ connectionString: db.url });
    await client.connect();
    try {
      await client.query('CREATE EXTENSION IF NOT EXISTS postgis');
      ready = true;
    } catch {
      ready = false;
    }
    requireSetup(ready, 'PostGIS cannot be created in a new database');
    if (!ready) return;
    roles = await ensureRoles(client);
    requireSetup(roles, 'the group roles cannot be created');
    await runMigrations({ connectionString: db.url, directory: MIGRATIONS, log: quiet });
    other = new pg.Client({ connectionString: db.url });
    await other.connect();
    pool = instrumentPool(createPool({ connectionString: db.url, applicationName: 'db-test', max: 4 }));
  }, 90_000);

  afterAll(async () => {
    await pool?.end();
    await other?.end();
    await client?.end();
    await db?.drop();
  });

  async function rows<T>(text: string, values: unknown[] = []): Promise<T[]> {
    return (await client.query(text, values)).rows as T[];
  }

  async function value<T>(text: string, values: unknown[] = []): Promise<T> {
    const [row] = await rows<Record<string, T>>(text, values);
    if (row === undefined) throw new Error(`no row: ${text}`);
    return Object.values(row)[0] as T;
  }

  /** Every member but 0, every ledger row and re-copy request, every hold: each test starts from member 0 alone. */
  async function resetPool(): Promise<void> {
    await client.query('DELETE FROM storage_delete_targets');
    await client.query('DELETE FROM storage_deletes');
    await client.query('DELETE FROM storage_recopy');
    await client.query('DELETE FROM storage_places');
    await client.query('DELETE FROM storage_member_state WHERE member_id <> 0');
    await client.query('DELETE FROM storage_members WHERE id <> 0');
    await client.query(`UPDATE storage_member_state SET walk_needed_at = NULL, walk_reason = NULL WHERE member_id = 0`);
    await client.query(`UPDATE legal_holds SET released_at = now() WHERE released_at IS NULL`);
  }

  interface MemberOptions {
    status?: number;
    everOn?: boolean;
    encrypt?: boolean;
    /** SQL for copies_until (`now() - interval '1 day'`), or null. */
    copiesUntil?: string | null;
    name?: string;
  }

  async function member(id: number, options: MemberOptions = {}): Promise<void> {
    const status = options.status ?? 2;
    const encrypt = options.encrypt ?? false;
    await client.query(
      `INSERT INTO storage_members (id, kind, preset, status, ever_on, copies_until, name, location, encrypt, copies, secrets, data_key)
       VALUES ($1, 1, 1, $2, $3, ${options.copiesUntil ?? 'NULL'}, $4, $5, $6, $7, $8, $9)`,
      [
        id,
        status,
        options.everOn ?? status !== 1,
        options.name ?? `mirror ${id}`,
        JSON.stringify({ endpoint: 'https://s3.example.com', region: 'auto', privateBucket: `p${id}`, mediaBucket: `m${id}` }),
        encrypt,
        encrypt ? 2 : 1,
        status === 4 ? null : Buffer.from('{}'),
        encrypt && status !== 4 && status !== 5 ? Buffer.alloc(16, 7) : null,
      ],
    );
    await client.query('INSERT INTO storage_member_state (member_id) VALUES ($1)', [id]);
  }

  async function user(status = 3): Promise<string> {
    if (status === 8) {
      return value<string>(`INSERT INTO users (id, status, deleted_at) VALUES (id_next(), 8, now()) RETURNING id::text`);
    }
    return value<string>(
      `INSERT INTO users (id, birth_date, status, gender, onboarding_step, country, deleted_at)
       VALUES (id_next(), '1995-03-01', $1, 2, 30, 'TR', CASE WHEN $1::smallint = 7 THEN now() END) RETURNING id::text`,
      [status],
    );
  }

  interface PhotoOptions {
    status?: number;
    width?: number | null;
    flags?: number;
    blobVer?: number;
    /** SQL for the photo's id time (`now() - interval '2 days'`); default now. */
    at?: string;
  }

  const positions = new Map<string, number>();
  async function photo(userId: string, options: PhotoOptions = {}): Promise<string> {
    const position = positions.get(userId) ?? 0;
    positions.set(userId, position + 1);
    const status = options.status ?? 3;
    seq += 1;
    return value<string>(
      `INSERT INTO photos (id, user_id, position, status, width, height, mod_flags, reject_reason, blob_ver)
       VALUES (id_floor(${options.at ?? 'now()'}) + $7, $1, $2, $3, $4, $4, $5, CASE WHEN $3::smallint = 4 THEN 2 END, $6)
       RETURNING id::text`,
      [userId, position, status, options.width === undefined ? 1080 : options.width, options.flags ?? 0, options.blobVer ?? 1, seq],
    );
  }

  async function head(photoId: string): Promise<{ kind: number; user_id: string | null; blob_ver: number; sha256: unknown } | undefined> {
    const [row] = await rows<{ kind: number; user_id: string | null; blob_ver: number; sha256: unknown }>(
      'SELECT kind, user_id::text AS user_id, blob_ver, sha256 FROM storage_deletes WHERE photo_id = $1',
      [photoId],
    );
    return row;
  }

  async function targets(photoId: string): Promise<number[]> {
    return (await storageTargetsOf(pool, photoId)).map((t) => t.memberId);
  }

  async function makeDue(memberId?: number): Promise<void> {
    await client.query(
      `UPDATE storage_delete_targets SET not_before = now() - interval '1 minute' WHERE ($1::smallint IS NULL OR member_id = $1)`,
      [memberId ?? null],
    );
  }

  async function hold(userId: string): Promise<void> {
    await client.query(`INSERT INTO legal_holds (id, user_id, kind) VALUES (id_next(), $1, 1)`, [userId]);
  }

  beforeEach(async (ctx) => {
    if (!ready) ctx.skip();
    await resetPool();
  });

  it('seeds member 0 and the pool row, and nothing else', async () => {
    const [m0] = await rows<Record<string, unknown>>('SELECT id, kind, preset, status, ever_on, name, location, encrypt, copies, secrets FROM storage_members');
    expect(m0).toEqual({ id: 0, kind: 1, preset: 1, status: 2, ever_on: true, name: 'deployment', location: { source: 'env' }, encrypt: false, copies: 1, secrets: null });
    const [p] = await rows<{ deployment_id: string; primary_id: number; rev: string }>('SELECT deployment_id, primary_id, rev FROM storage_pool');
    expect(p!.deployment_id).toMatch(/^[0-9a-f]{32}$/);
    expect(p!.primary_id).toBe(0);
    expect(p!.rev).toBe('1');
    expect(await value<number>('SELECT count(*)::int FROM storage_pool')).toBe(1);
    expect(await value<number>('SELECT count(*)::int FROM storage_member_state WHERE member_id = 0')).toBe(1);
    for (const table of ['storage_deletes', 'storage_delete_targets', 'storage_recopy', 'storage_places']) {
      expect(await value<number>(`SELECT count(*)::int FROM ${table}`), table).toBe(0);
    }
    expect(await value<string>(`SELECT tgname FROM pg_trigger WHERE tgname = 'users_storage_status'`)).toBe('users_storage_status');
  });

  it('refuses rows that break the members’, pool’s, places’ and ledger’s checks', async () => {
    const insert = (id: number, location: object, extra: { status?: number; secrets?: boolean; encrypt?: boolean; dataKey?: boolean; name?: string } = {}) =>
      client.query(
        `INSERT INTO storage_members (id, kind, status, name, location, encrypt, secrets, data_key) VALUES ($1, 1, $2, $3, $4, $5, $6, $7)`,
        [id, extra.status ?? 1, extra.name ?? `m${id}`, JSON.stringify(location), extra.encrypt ?? false, extra.secrets === false ? null : Buffer.from('{}'), extra.dataKey ? Buffer.alloc(8) : null],
      );
    const panel = { endpoint: 'https://s3.example.com' };
    // Only member 0 reads the environment.
    expect(await sqlState(insert(9, { source: 'env' }))).toBe('23514');
    // A panel member keeps sealed secrets until removed; a retired store has none.
    expect(await sqlState(insert(9, panel, { secrets: false }))).toBe('23514');
    expect(await sqlState(insert(9, panel, { secrets: false, status: 4 }))).toBeUndefined();
    expect(await sqlState(insert(10, { source: 'env-old', places: [] }, { secrets: false, status: 5 }))).toBeUndefined();
    // An encrypted member keeps its data key until removed or abandoned (crypto-shred).
    expect(await sqlState(insert(11, panel, { encrypt: true }))).toBe('23514');
    expect(await sqlState(insert(11, panel, { encrypt: true, dataKey: true }))).toBeUndefined();
    expect(await sqlState(client.query('UPDATE storage_members SET data_key = NULL WHERE id = 11'))).toBe('23514');
    expect(await sqlState(client.query('UPDATE storage_members SET data_key = NULL, status = 5 WHERE id = 11'))).toBeUndefined();
    // Member 0 is plain and keeps every size.
    expect(await sqlState(client.query('UPDATE storage_members SET encrypt = true WHERE id = 0'))).toBe('23514');
    expect(await sqlState(client.query('UPDATE storage_members SET copies = 2 WHERE id = 0'))).toBe('23514');
    // Names: 1-40 characters, no control characters.
    expect(await sqlState(insert(12, panel, { name: 'a\nb' }))).toBe('23514');
    expect(await sqlState(insert(12, panel, { name: 'x'.repeat(41) }))).toBe('23514');
    expect(await sqlState(client.query(`UPDATE storage_members SET kind = 3 WHERE id = 0`))).toBe('23514');
    // One pool row with a 32-hex deployment id.
    expect(await sqlState(client.query(`INSERT INTO storage_pool (id, deployment_id) VALUES (2, repeat('a', 32))`))).toBe('23514');
    expect(await sqlState(client.query(`UPDATE storage_pool SET deployment_id = 'XYZ'`))).toBe('23514');
    // Places are SHA-256 hex; marks 32 hex.
    expect(await sqlState(client.query(`INSERT INTO storage_places (place, member_id, role) VALUES ('s3|host|443||b', 0, 2)`))).toBe('23514');
    expect(await sqlState(client.query(`UPDATE storage_member_state SET mark = 'nope' WHERE member_id = 0`))).toBe('23514');
    // Ledger rows.
    expect(await sqlState(client.query(`INSERT INTO storage_deletes (photo_id, blob_ver, kind) VALUES (1, 1, 3)`))).toBe('23514');
    await client.query(`INSERT INTO storage_deletes (photo_id, blob_ver, kind) VALUES (1, 1, 1)`);
    expect(await sqlState(client.query(`INSERT INTO storage_delete_targets (member_id, photo_id, last_error) VALUES (0, 1, 14)`))).toBe('23514');
    expect(await sqlState(client.query(`INSERT INTO storage_delete_targets (member_id, photo_id) VALUES (0, 2)`))).toBe('23503');
    // A head is never removed under its targets (no cascade).
    await client.query(`INSERT INTO storage_delete_targets (member_id, photo_id) VALUES (0, 1)`);
    expect(await sqlState(client.query(`DELETE FROM storage_deletes WHERE photo_id = 1`))).toBe('23503');
  });

  it('keeps names unique among members not removed, and a place with one member, an abandoned one included', async () => {
    await member(1, { name: 'Bucket A' });
    expect(await sqlState(member(2, { name: 'bucket a' }))).toBe('23505');
    await client.query('UPDATE storage_members SET status = 4, secrets = NULL WHERE id = 1');
    await member(2, { name: 'bucket a' });

    const place = 'a'.repeat(64);
    await client.query(`INSERT INTO storage_places (place, member_id, role) VALUES ($1, 0, 2)`, [place]);
    expect(await sqlState(client.query(`INSERT INTO storage_places (place, member_id, role) VALUES ($1, 2, 2)`, [place]))).toBe('23505');
    await member(3, { status: 5 });
    const abandoned = 'b'.repeat(64);
    await client.query(`INSERT INTO storage_places (place, member_id, role) VALUES ($1, 3, 3)`, [abandoned]);
    expect(await sqlState(client.query(`INSERT INTO storage_places (place, member_id, role) VALUES ($1, 2, 3)`, [abandoned]))).toBe('23505');
  });

  it('gives the analytics role no secret, location, place, certificate or ledger row, and the API group its DML and functions', async (ctx) => {
    if (!roles) ctx.skip();
    const column = (table: string, name: string) =>
      value<boolean>(`SELECT has_column_privilege('app_ro', $1, $2, 'SELECT')`, [table, name]);
    for (const name of ['id', 'kind', 'preset', 'status', 'ever_on', 'encrypt', 'copies', 'created_at']) {
      expect(await column('storage_members', name), name).toBe(true);
    }
    for (const name of ['name', 'location', 'settings', 'fingerprints', 'secrets', 'data_key', 'copies_until', 'updated_by']) {
      expect(await column('storage_members', name), name).toBe(false);
    }
    for (const name of ['member_id', 'synced_at', 'dirty_at', 'dirty_reason', 'walk_needed_at']) {
      expect(await column('storage_member_state', name), name).toBe(true);
    }
    for (const name of ['mark', 'cert_seen', 'cert_pem', 'places_hash', 'walk', 'last_test', 'notice', 'bucket_verdict']) {
      expect(await column('storage_member_state', name), name).toBe(false);
    }
    for (const table of ['storage_pool', 'storage_places', 'storage_deletes', 'storage_delete_targets', 'storage_recopy']) {
      expect(await value<boolean>(`SELECT has_table_privilege('app_ro', $1, 'SELECT')`, [table]), table).toBe(false);
    }
    for (const table of ['storage_members', 'storage_pool', 'storage_places', 'storage_member_state', 'storage_deletes', 'storage_delete_targets', 'storage_recopy']) {
      for (const what of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
        expect(await value<boolean>(`SELECT has_table_privilege('app_rw', $1, $2)`, [table, what]), `${table} ${what}`).toBe(true);
      }
    }
    const execute = (role: string, fn: string) => value<boolean>(`SELECT has_function_privilege($1, $2, 'EXECUTE')`, [role, fn]);
    const ledger = 'storage_ledger_add(smallint, bigint, bigint[], smallint[], jsonb[])';
    const dirty = 'storage_mark_dirty(smallint[], smallint)';
    expect(await execute('app_rw', ledger)).toBe(true);
    expect(await execute('app_rw', dirty)).toBe(true);
    expect(await execute('app_ro', ledger)).toBe(false);
    expect(await execute('app_ro', dirty)).toBe(false);
    // The replaced functions keep their grants.
    expect(await execute('app_rw', 'account_purge_photos(bigint, bigint[])')).toBe(true);
    expect(await execute('app_rw', 'photo_decide(bigint, integer, boolean, smallint, bigint, text, smallint)')).toBe(true);
    expect(await execute('app_ro', 'account_purge_photos(bigint, bigint[])')).toBe(false);
  });

  it('deletePhoto owes the delete to the primary and every member ever on, in its one statement', async () => {
    await member(1, { status: 2 });
    await member(2, { status: 1, everOn: true, copiesUntil: `now() + interval '2 minutes'` });
    await member(3, { status: 1, everOn: false });
    await member(4, { status: 4, everOn: true });
    await member(5, { status: 5, everOn: true });
    const u = await user();
    const kept = await photo(u);
    const gone = await photo(u, { blobVer: 3 });
    const before = Date.now();
    const { result, tally } = await statementCounter.measure(() => deletePhoto(pool, u, gone, 1));
    expect(tally.statements).toBe(1);
    expect(result).toEqual({ kind: 'deleted', blobVer: 3 });
    expect(await head(gone)).toMatchObject({ kind: 1, user_id: u, blob_ver: 3, sha256: null });
    expect(await targets(gone)).toEqual([0, 1, 2, 5]);
    for (const t of await storageTargetsOf(pool, gone)) {
      expect(t.notBeforeMs - before).toBeGreaterThan(9 * MINUTE);
      expect(t.notBeforeMs - before).toBeLessThan(11 * MINUTE);
      expect(t.attempts).toBe(0);
    }
    // Refused by the minimum: nothing deleted, nothing owed.
    expect((await deletePhoto(pool, u, kept, 1)).kind).toBe('minimum');
    expect(await head(kept)).toBeUndefined();
    // Only member 0: its target alone.
    await client.query('DELETE FROM storage_member_state WHERE member_id <> 0');
    await client.query('DELETE FROM storage_delete_targets');
    await client.query('DELETE FROM storage_deletes');
    await client.query('DELETE FROM storage_members WHERE id <> 0');
    const v = await user(1);
    const alone = await photo(v);
    expect((await deletePhoto(pool, v, alone, 9)).kind).toBe('deleted');
    expect(await targets(alone)).toEqual([0]);
  });

  it('account_purge_photos owes kind 1 for the rows it deletes; its count is unchanged', async () => {
    await member(1);
    const u = await user(8);
    const a = await photo(u);
    const b = await photo(u, { status: 4, width: null });
    const { result, tally } = await statementCounter.measure(() => purgePhotos(pool, u, [a, b]));
    expect(tally.statements).toBe(1);
    expect(result).toBe(2);
    for (const id of [a, b]) {
      expect(await head(id)).toMatchObject({ kind: 1, user_id: u });
      expect(await targets(id)).toEqual([0, 1]);
    }
    // Not a tombstone: nothing deleted, nothing owed.
    const live = await user();
    const c = await photo(live);
    expect(await purgePhotos(pool, live, [c])).toBe(0);
    expect(await head(c)).toBeUndefined();
  });

  it('photo_decide: a rejection owes kind 2 to the mirrors only, an approval of the rejected photo takes it back', async () => {
    const u = await user();
    const early = await photo(u);
    // No mirror ever on: no head.
    const decide = (photoId: string, approve: boolean) =>
      adminDecidePhoto(pool, { photoId, adminId: null, approve, reasonCode: approve ? null : 7, actionId: approve ? null : String(BigInt(photoId) + 1n), reasonText: approve ? null : 'r', expect: null });
    expect((await decide(early, false)).outcome).toBe('decided');
    expect(await head(early)).toBeUndefined();

    await member(1);
    await member(2, { status: 1, everOn: false });
    const approved = await photo(u);
    const waiting = await photo(u, { status: 2 });
    const { result, tally } = await statementCounter.measure(() => decide(approved, false));
    expect(tally.statements).toBe(1);
    expect(result.outcome).toBe('decided');
    expect(await head(approved)).toMatchObject({ kind: 2, user_id: u });
    expect(await targets(approved)).toEqual([1]);
    await decide(waiting, false);
    expect(await targets(waiting)).toEqual([1]);
    // Rejected again for another reason: no second write.
    await client.query(`UPDATE storage_delete_targets SET attempts = 3 WHERE photo_id = $1`, [waiting]);
    await adminDecidePhoto(pool, { photoId: waiting, adminId: null, approve: false, reasonCode: 2, actionId: String(BigInt(waiting) + 2n), reasonText: 'r', expect: null });
    expect((await storageTargetsOf(pool, waiting))[0]!.attempts).toBe(3);

    // The approval of a rejected photo: its targets, then its head.
    expect((await decide(approved, true)).outcome).toBe('decided');
    expect(await targets(approved)).toEqual([]);
    expect(await head(approved)).toBeUndefined();
    // An approval of a photo in review writes nothing.
    const review = await photo(u, { status: 2, flags: 1 });
    await decide(review, true);
    expect(await head(review)).toBeUndefined();
    // The approval of a rejected photo while its account is suspended or banned keeps the targets: it is not
    // served, so the mirrors still owe its delete (review r1 #6).
    const banned = await user();
    const kept = await photo(banned);
    await decide(kept, false);
    await client.query(`UPDATE users SET status = 6 WHERE id = $1`, [banned]);
    expect((await decide(kept, true)).outcome).toBe('decided');
    expect(await targets(kept)).toEqual([1]);
    expect(await head(kept)).toMatchObject({ kind: 2 });
  });

  it('merges kind 1 over kind 2: the primary joins, the version is the greatest, the earlier target keeps its time', async () => {
    await member(1);
    const u = await user();
    await photo(u);
    const p = await photo(u, { blobVer: 2 });
    await adminDecidePhoto(pool, { photoId: p, adminId: null, approve: false, reasonCode: 7, actionId: String(BigInt(p) + 1n), reasonText: 'r', expect: null });
    await client.query(`UPDATE storage_delete_targets SET not_before = now() - interval '1 hour', attempts = 2 WHERE photo_id = $1`, [p]);
    await client.query(`UPDATE photos SET blob_ver = 4 WHERE id = $1`, [p]);
    expect((await deletePhoto(pool, u, p, 0)).kind).toBe('deleted');
    expect(await head(p)).toMatchObject({ kind: 1, blob_ver: 4, user_id: u });
    const byMember = await storageTargetsOf(pool, p);
    expect(byMember.map((t) => t.memberId)).toEqual([0, 1]);
    expect(byMember[1]!.attempts).toBe(2);
    expect(byMember[1]!.notBeforeMs).toBeLessThan(Date.now());
    // A kind 2 after a kind 1 changes nothing.
    await storageLedgerAdd(pool, 2, u, [{ photoId: p, blobVer: 1 }]);
    expect(await head(p)).toMatchObject({ kind: 1, blob_ver: 4 });
  });

  it('the users trigger: a ban or suspension owes kind 2 for photos with variants, a lift or restore asks for re-copies', async () => {
    // No mirror ever on: a ban writes nothing.
    const quietUser = await user();
    await photo(quietUser);
    await client.query('UPDATE users SET status = 6 WHERE id = $1', [quietUser]);
    expect(await value<number>('SELECT count(*)::int FROM storage_deletes')).toBe(0);

    await member(1);
    const u = await user();
    const shown = await photo(u);
    const labelled = await photo(u, { status: 2, flags: 1 });
    const rejected = await photo(u, { status: 4, width: null });
    const processing = await photo(u, { status: 1, width: null });
    await client.query('UPDATE users SET status = 6 WHERE id = $1', [u]);
    expect(await targets(shown)).toEqual([1]);
    expect(await targets(labelled)).toEqual([1]);
    expect(await head(shown)).toMatchObject({ kind: 2, user_id: u });
    expect(await head(rejected)).toBeUndefined();
    expect(await head(processing)).toBeUndefined();
    // 6 → 5: still hidden, nothing new.
    const heads = await value<number>('SELECT count(*)::int FROM storage_deletes');
    await client.query('UPDATE users SET status = 5 WHERE id = $1', [u]);
    expect(await value<number>('SELECT count(*)::int FROM storage_deletes')).toBe(heads);
    expect(await value<number>('SELECT count(*)::int FROM storage_recopy')).toBe(0);
    // The lift: a re-copy request, due now.
    await client.query('UPDATE users SET status = 3 WHERE id = $1', [u]);
    expect(await value<boolean>('SELECT not_before <= now() FROM storage_recopy WHERE user_id = $1', [u])).toBe(true);
    // A request leased by the job (later not_before) is made due again by a new move.
    await client.query(`UPDATE storage_recopy SET not_before = now() + interval '5 minutes' WHERE user_id = $1`, [u]);
    await client.query('UPDATE users SET status = 5 WHERE id = $1', [u]);
    await client.query('UPDATE users SET status = 3 WHERE id = $1', [u]);
    expect(await value<boolean>('SELECT not_before <= now() FROM storage_recopy WHERE user_id = $1', [u])).toBe(true);

    // A deletion writes nothing; a restore to 1-4 asks for re-copies; a restore that lands in 6 owes kind 2.
    const d = await user();
    const dPhoto = await photo(d);
    await client.query(`UPDATE users SET status = 7, deleted_at = now() WHERE id = $1`, [d]);
    expect(await head(dPhoto)).toBeUndefined();
    await client.query(`UPDATE users SET status = 3, deleted_at = NULL WHERE id = $1`, [d]);
    expect(await value<number>('SELECT count(*)::int FROM storage_recopy WHERE user_id = $1', [d])).toBe(1);
    const e = await user(7);
    const ePhoto = await photo(e);
    await client.query(`UPDATE users SET status = 6, deleted_at = NULL WHERE id = $1`, [e]);
    expect(await head(ePhoto)).toMatchObject({ kind: 2 });
    expect(await targets(ePhoto)).toEqual([1]);
    expect(await value<number>('SELECT count(*)::int FROM storage_recopy WHERE user_id = $1', [e])).toBe(0);
    // 1-4 → 1-4 writes nothing.
    const f = await user(2);
    await client.query('UPDATE users SET status = 3 WHERE id = $1', [f]);
    expect(await value<number>('SELECT count(*)::int FROM storage_recopy WHERE user_id = $1', [f])).toBe(0);
  });

  it('copies_until: a photo newer than a member’s turn-off or abandon is not owed to it', async () => {
    await member(1);
    await member(5, { status: 1, everOn: true, copiesUntil: `now() - interval '1 day'` });
    await member(6, { status: 5, everOn: true, copiesUntil: `now() - interval '1 day'` });
    const u = await user();
    await photo(u, { at: `now() - interval '3 days'` });
    const old = await photo(u, { at: `now() - interval '2 days'` });
    const fresh = await photo(u);
    await deletePhoto(pool, u, old, 0);
    await deletePhoto(pool, u, fresh, 0);
    expect(await targets(old)).toEqual([0, 1, 5, 6]);
    expect(await targets(fresh)).toEqual([0, 1]);
  });

  it('the claim defers held kind 1 a day, returns held kind 2, drops kind 2 of a photo served again and leases the rest', async () => {
    await member(1);
    const heldUser = await user();
    await hold(heldUser);
    const heldGone = await photo(heldUser);
    const heldRejected = await photo(heldUser);
    await photo(heldUser);
    await deletePhoto(pool, heldUser, heldGone, 0);
    await adminDecidePhoto(pool, { photoId: heldRejected, adminId: null, approve: false, reasonCode: 7, actionId: String(BigInt(heldRejected) + 1n), reasonText: 'r', expect: null });

    const banned = await user();
    const bannedPhoto = await photo(banned);
    await client.query('UPDATE users SET status = 6 WHERE id = $1', [banned]);
    await client.query('UPDATE users SET status = 3 WHERE id = $1', [banned]); // lifted: served again

    const plain = await user();
    const plainGone = await photo(plain);
    await photo(plain);
    await deletePhoto(pool, plain, plainGone, 0);

    // Not due yet (the 10-minute grace): nothing claimed.
    expect((await storageDeleteClaim(pool, 1, 200)).act).toEqual([]);
    await makeDue(1);
    const before = Date.now();
    const { result: claim, tally } = await statementCounter.measure(() => storageDeleteClaim(pool, 1, 200));
    expect(tally.statements).toBe(1);
    expect(claim.deferred).toBe(1);
    expect(claim.dropped).toEqual([bannedPhoto]);
    expect(claim.act.map((t) => t.photoId).sort()).toEqual([heldRejected, plainGone].sort());
    expect(claim.act.find((t) => t.photoId === heldRejected)).toMatchObject({ kind: 2, held: true, unhashed: true });
    expect(claim.act.find((t) => t.photoId === plainGone)).toMatchObject({ kind: 1, held: false });

    const [deferred] = await storageTargetsOf(pool, heldGone).then((list) => list.filter((t) => t.memberId === 1));
    expect(deferred!.notBeforeMs - before).toBeGreaterThan(DAY - MINUTE);
    expect(deferred!.attempts).toBe(0);
    for (const id of [heldRejected, plainGone]) {
      const t = (await storageTargetsOf(pool, id)).find((x) => x.memberId === 1)!;
      expect(t.notBeforeMs - before).toBeGreaterThan(4 * MINUTE);
      expect(t.notBeforeMs - before).toBeLessThan(6 * MINUTE);
    }
    expect(await targets(bannedPhoto)).toEqual([]);
    // Leased: a second claim gets nothing.
    expect((await storageDeleteClaim(pool, 1, 200)).act).toEqual([]);
    // The primary's targets are its own: claimed apart.
    await makeDue(0);
    const primary = await storageDeleteClaim(pool, 0, 200);
    expect(primary.act.map((t) => t.photoId)).toEqual([plainGone]);
    expect(primary.deferred).toBe(1);
  });

  it('two claims at once for one member return disjoint targets', async () => {
    await member(1);
    const u = await user();
    // Heads of photo rows already gone (the ledger never needs the row).
    const ids = (await rows<{ id: string }>(`SELECT (id_floor(now() - make_interval(mins => g)) + g)::text AS id FROM generate_series(1, 60) g`)).map((r) => r.id);
    await storageLedgerAdd(pool, 1, u, ids.map((photoId) => ({ photoId, blobVer: 1 })));
    await makeDue(1);
    const [a, b] = await Promise.all([storageDeleteClaim(pool, 1, 40), storageDeleteClaim(pool, 1, 40)]);
    const first = a.act.map((t) => t.photoId);
    const second = b.act.map((t) => t.photoId);
    expect(first.filter((id) => second.includes(id))).toEqual([]);
    expect([...first, ...second].sort()).toEqual([...ids].sort());
  });

  it('a claim limited to kind 1 leaves kind-2 targets due, unleased and unattempted', async () => {
    await member(1);
    const u = await user();
    const gone = await photo(u);
    const rejected = await photo(u);
    await photo(u);
    await deletePhoto(pool, u, gone, 0);
    await adminDecidePhoto(pool, { photoId: rejected, adminId: null, approve: false, reasonCode: 7, actionId: String(BigInt(rejected) + 1n), reasonText: 'r', expect: null });
    await makeDue(1);
    const { result: claim, tally } = await statementCounter.measure(() => storageDeleteClaim(pool, 1, 200, { kinds: [1] }));
    expect(tally.statements).toBe(1);
    expect(claim).toEqual({ act: [expect.objectContaining({ photoId: gone, kind: 1 })], dropped: [], deferred: 0 });
    const [left] = await rows<{ attempts: number; due: boolean }>(`SELECT attempts, not_before <= now() AS due FROM storage_delete_targets WHERE member_id = 1 AND photo_id = $1`, [rejected]);
    expect(left).toEqual({ attempts: 0, due: true });
    // Every kind again: the kind-2 target is claimed.
    expect((await storageDeleteClaim(pool, 1, 200)).act.map((t) => [t.photoId, t.kind])).toEqual([[rejected, 2]]);
  });

  it('the settle removes proven targets, backs off the others, defers held ones without an attempt, records hashes and the next wake', async () => {
    await member(1);
    const u = await user();
    const ids: string[] = [];
    for (let i = 0; i < 4; i += 1) ids.push(await photo(u));
    await storageLedgerAdd(pool, 1, u, ids.map((photoId) => ({ photoId, blobVer: 1 })));
    const [proven, failed, missing, later] = ids as [string, string, string, string];
    await client.query(`UPDATE storage_delete_targets SET not_before = now() + interval '3 hours' WHERE photo_id = $1`, [later]);
    await client.query(`UPDATE storage_deletes SET sha256 = '{"1080": "aa"}' WHERE photo_id = $1`, [missing]);
    const before = Date.now();
    const { result, tally } = await statementCounter.measure(() =>
      storageDeleteSettle(pool, 1, {
        proven: [proven],
        failed: [{ photoId: failed, error: 2 }],
        heldMissing: [missing],
        hashes: [
          { photoId: failed, sha256: { '1080': 'bb' } },
          { photoId: missing, sha256: { '1080': 'cc' } },
        ],
      }),
    );
    expect(tally.statements).toBe(1);
    expect(result).toMatchObject({ proven: 1, failed: 1, heldMissing: 1, hashed: 1 });
    expect(await targets(proven)).toEqual([0]);
    const f = (await storageTargetsOf(pool, failed)).find((t) => t.memberId === 1)!;
    expect(f).toMatchObject({ attempts: 1, lastError: 2 });
    expect(f.notBeforeMs - before).toBeGreaterThan(MINUTE);
    expect(f.notBeforeMs - before).toBeLessThan(3 * MINUTE);
    const m = (await storageTargetsOf(pool, missing)).find((t) => t.memberId === 1)!;
    expect(m.attempts).toBe(0);
    expect(m.notBeforeMs - before).toBeGreaterThan(DAY - MINUTE);
    expect((await head(failed))!.sha256).toEqual({ '1080': 'bb' });
    expect((await head(missing))!.sha256).toEqual({ '1080': 'aa' });
    // The member's earliest open target is the backed-off one.
    expect(result.nextAtMs).toBe(f.notBeforeMs);
    // The back-off grows to 6 hours at most.
    await client.query(`UPDATE storage_delete_targets SET attempts = 20 WHERE member_id = 1 AND photo_id = $1`, [failed]);
    await storageDeleteSettle(pool, 1, { proven: [], failed: [{ photoId: failed, error: 13 }], heldMissing: [], hashes: [] });
    const capped = (await storageTargetsOf(pool, failed)).find((t) => t.memberId === 1)!;
    expect(capped.notBeforeMs - Date.now()).toBeGreaterThan(6 * 3_600_000 - MINUTE);
    expect(capped.notBeforeMs - Date.now()).toBeLessThan(6 * 3_600_000 + MINUTE);
    // Nothing left: no next wake.
    await client.query('DELETE FROM storage_delete_targets WHERE member_id = 1 AND photo_id <> $1', [failed]);
    expect((await storageDeleteSettle(pool, 1, { proven: [failed], failed: [], heldMissing: [], hashes: [] })).nextAtMs).toBeNull();
  });

  it('the heads statement removes a head after its last target, and keeps one a ledger write raced into (23503)', async () => {
    const u = await user();
    const a = await photo(u);
    const b = await photo(u);
    await storageLedgerAdd(pool, 1, u, [a, b].map((photoId) => ({ photoId, blobVer: 1 })));
    await storageDeleteSettle(pool, 0, { proven: [a], failed: [], heldMissing: [], hashes: [] });
    expect(await storageDeleteHeads(pool, [a, b])).toBe(1);
    expect(await head(a)).toBeUndefined();
    expect(await head(b)).toBeDefined();

    // The race: the settle proved b's last target; before the heads statement
    // deletes the head, another statement owes b again (uncommitted, then
    // committed while the heads statement waits on the head's row).
    await storageDeleteSettle(pool, 0, { proven: [b], failed: [], heldMissing: [], hashes: [] });
    await member(1);
    await other.query('BEGIN');
    await other.query(`SELECT storage_ledger_add(1::smallint, $1::bigint, ARRAY[$2::bigint], ARRAY[1::smallint])`, [u, b]);
    const heads = storageDeleteHeads(pool, [b]);
    // Wait until the heads statement is blocked on the row lock.
    for (let i = 0; i < 100; i += 1) {
      const waiting = await value<number>(
        `SELECT count(*)::int FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%DELETE FROM storage_deletes%'`,
      );
      if (waiting > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await other.query('COMMIT');
    expect(await heads).toBeNull();
    expect(await head(b)).toBeDefined();
    expect(await targets(b)).toEqual([0, 1]);
    // Committed before the heads statement: it simply sees the targets.
    expect(await storageDeleteHeads(pool, [b])).toBe(0);
  });

  it('the tick deletes removed members’ targets, unlinks people owed only to abandoned stores, and sums each member', async () => {
    await member(1);
    await member(7, { status: 5, everOn: true });
    const u = await user();
    const v = await user();
    const w = await user();
    const onlyAbandoned = await photo(u);
    const alsoMirror = await photo(v);
    const heldOnly = await photo(w);
    await hold(w);
    // Heads owed by hand: one to the abandoned member alone, one to it and a mirror, one of a held person.
    await client.query(`INSERT INTO storage_deletes (photo_id, user_id, blob_ver, kind) VALUES ($1, $2, 1, 2), ($3, $4, 1, 2), ($5, $6, 1, 2)`, [
      onlyAbandoned, u, alsoMirror, v, heldOnly, w,
    ]);
    await client.query(`INSERT INTO storage_delete_targets (member_id, photo_id) VALUES (7, $1), (7, $2), (1, $2), (7, $3)`, [onlyAbandoned, alsoMirror, heldOnly]);
    // A removed member's target (written while its remove committed).
    await member(8, { status: 4 });
    const removedPhoto = await photo(v);
    await client.query(`INSERT INTO storage_deletes (photo_id, user_id, blob_ver, kind) VALUES ($1, $2, 1, 2)`, [removedPhoto, v]);
    await client.query(`INSERT INTO storage_delete_targets (member_id, photo_id, not_before) VALUES (8, $1, now() - interval '1 hour')`, [removedPhoto]);
    // A due re-copy request.
    await client.query(`INSERT INTO storage_recopy (user_id) VALUES ($1)`, [v]);
    await client.query(`UPDATE storage_member_state SET dirty_at = now(), walk_needed_at = now() WHERE member_id = 1`);

    const { result: tick, tally } = await statementCounter.measure(() => storageTick(pool));
    expect(tally.statements).toBe(1);
    expect(tick.removedTargets).toBe(1);
    expect(tick.unlinked).toBe(1);
    expect(tick.recopyDue).toBe(true);
    expect(await head(onlyAbandoned)).toMatchObject({ user_id: null });
    expect(await head(alsoMirror)).toMatchObject({ user_id: v });
    expect(await head(heldOnly)).toMatchObject({ user_id: w });
    expect(await targets(removedPhoto)).toEqual([]);
    expect(tick.members.map((m) => m.id)).toEqual([0, 1, 7]);
    const seven = tick.members.find((m) => m.id === 7)!;
    expect(seven).toMatchObject({ status: 5, open: 3, held: 1 });
    expect(seven.oldestMs).not.toBeNull();
    expect(seven.nextAtMs! - tick.nowMs).toBeGreaterThan(9 * MINUTE);
    const one = tick.members.find((m) => m.id === 1)!;
    expect(one).toMatchObject({ open: 1, held: 0 });
    expect(one.dirtyAtMs).not.toBeNull();
    expect(one.walkNeededAtMs).not.toBeNull();
    expect(tick.members.find((m) => m.id === 0)).toMatchObject({ open: 0, held: 0, nextAtMs: null, oldestMs: null });

    // Statement 2: the head left without a target goes.
    const second = await statementCounter.measure(() => storageTickHeads(pool));
    expect(second.tally.statements).toBe(1);
    expect(second.result).toBe(1);
    expect(await head(removedPhoto)).toBeUndefined();
    expect(await storageTickHeads(pool)).toBe(0);
  });

  it('storage_mark_dirty owes a full sync walk to the members named', async () => {
    await member(1);
    await member(2);
    const { result, tally } = await statementCounter.measure(() => storageMarkDirty(pool, [1, 9], 2));
    expect(tally.statements).toBe(1);
    expect(result).toBe(1);
    const [row] = await rows<{ walk_reason: number; due: boolean }>(
      `SELECT walk_reason, walk_needed_at > now() - interval '1 minute' AS due FROM storage_member_state WHERE member_id = 1`,
    );
    expect(row).toEqual({ walk_reason: 2, due: true });
    expect(await value<string | null>(`SELECT walk_needed_at::text FROM storage_member_state WHERE member_id = 2`)).toBeNull();
    expect(await storageMarkDirty(pool, [], 1)).toBe(0);
  });

  it('re-copy requests: claimed with the account’s served photos under a lease, deleted unless asked again meanwhile', async () => {
    await member(1);
    const u = await user();
    const shown = await photo(u);
    await photo(u, { status: 4, width: null });
    await photo(u, { status: 2, flags: 8 });
    const v = await user();
    await client.query(`INSERT INTO storage_recopy (user_id) VALUES ($1), ($2)`, [u, v]);
    await client.query(`INSERT INTO storage_recopy (user_id, not_before) VALUES ($1, now() + interval '1 hour')`, [await user()]);
    const { result: claims, tally } = await statementCounter.measure(() => storageRecopyClaim(pool, 50));
    expect(tally.statements).toBe(1);
    expect(claims.map((c) => c.userId).sort()).toEqual([u, v].sort());
    expect(claims.find((c) => c.userId === u)!.photos).toEqual([{ photoId: shown, blobVer: 1 }]);
    expect(claims.find((c) => c.userId === v)!.photos).toEqual([]);
    expect(await storageRecopyClaim(pool, 50)).toEqual([]);
    // Asked again for v while leased: v stays.
    await client.query(`UPDATE storage_recopy SET not_before = least(not_before, now()) WHERE user_id = $1`, [v]);
    expect(await storageRecopyDone(pool, claims)).toBe(1);
    expect(await value<number>('SELECT count(*)::int FROM storage_recopy WHERE user_id = $1', [v])).toBe(1);
    expect(await value<number>('SELECT count(*)::int FROM storage_recopy WHERE user_id = $1', [u])).toBe(0);
  });

  it('photo states: served, version, head, hold and target per id, in the order given, in one statement', async () => {
    await member(1);
    const u = await user();
    const shown = await photo(u, { blobVer: 2 });
    const labelled = await photo(u, { status: 2, flags: 1 });
    const gone = await photo(u);
    await photo(u);
    await deletePhoto(pool, u, gone, 0);
    await hold(u);
    const { result, tally } = await statementCounter.measure(() => storagePhotoStates(pool, 1, [gone, shown, labelled, '99', shown]));
    expect(tally.statements).toBe(1);
    expect(result.memberStatus).toBe(2);
    expect(result.photos.map((p) => p.photoId)).toEqual([gone, shown, labelled, '99']);
    expect(result.photos[0]).toMatchObject({ present: false, served: false, headKind: 1, held: true, targeted: true });
    expect(result.photos[1]).toMatchObject({ present: true, blobVer: 2, status: 3, variants: true, account: 3, served: true, headKind: null, targeted: false });
    expect(result.photos[2]).toMatchObject({ present: true, served: false, status: 2 });
    expect(result.photos[3]).toMatchObject({ present: false, headKind: null, held: false, targeted: false });
    expect((await storagePhotoStates(pool, 42, [])).memberStatus).toBeNull();
  });

  it('the API’s snapshot carries the pool without secrets; the worker’s view carries everything of members not removed', async () => {
    await member(1, { encrypt: true });
    await member(2, { status: 4 });
    await client.query(`INSERT INTO storage_places (place, member_id, role) VALUES ($1, 1, 1), ($2, 1, 2)`, ['c'.repeat(64), 'd'.repeat(64)]);
    await client.query(`UPDATE storage_member_state SET mark = $1, tested_version = 'v1' WHERE member_id = 1`, ['e'.repeat(32)]);
    const snapshot = await configSnapshot(pool);
    expect(snapshot.storage).toEqual({
      rev: 1,
      primaryId: 0,
      members: [
        { id: 0, kind: 1, preset: 1, status: 2, encrypt: false, copies: 1, name: 'deployment', everOn: true, retired: false },
        { id: 1, kind: 1, preset: 1, status: 2, encrypt: true, copies: 2, name: 'mirror 1', everOn: true, retired: false },
      ],
    });
    expect(JSON.stringify(snapshot.storage)).not.toMatch(/example\.com|secrets|location|fingerprint/);

    const { result: view, tally } = await statementCounter.measure(() => storageConfig(pool));
    expect(tally.statements).toBe(1);
    expect(view.deploymentId).toMatch(/^[0-9a-f]{32}$/);
    expect(view.primaryId).toBe(0);
    expect(view.members.map((m) => m.id)).toEqual([0, 1]);
    const one = view.members[1]!;
    expect(one).toMatchObject({ kind: 1, preset: 1, status: 2, everOn: true, encrypt: true, copies: 2, mark: 'e'.repeat(32), testedVersion: 'v1' });
    expect(Buffer.isBuffer(one.secrets)).toBe(true);
    expect(one.dataKey?.length).toBe(16);
    expect(one.places).toEqual([
      { place: 'c'.repeat(64), role: 1 },
      { place: 'd'.repeat(64), role: 2 },
    ]);
    expect(view.members[0]).toMatchObject({ location: { source: 'env' }, secrets: null, places: [] });
  });

  it('records the SHA-256 of a held head with the ledger write, once', async () => {
    await member(1);
    const u = await user();
    const p = await photo(u);
    expect(await storageLedgerAdd(pool, 1, u, [{ photoId: p, blobVer: 1, sha256: { '1080': 'ab' } }])).toBe(2);
    expect((await head(p))!.sha256).toEqual({ '1080': 'ab' });
    expect(await storageLedgerAdd(pool, 1, u, [{ photoId: p, blobVer: 1, sha256: { '1080': 'cd' } }])).toBe(0);
    expect((await head(p))!.sha256).toEqual({ '1080': 'ab' });
    // A repeated id in one call is one head.
    const q = await photo(u);
    await storageLedgerAdd(pool, 1, u, [{ photoId: q, blobVer: 1 }, { photoId: q, blobVer: 3, sha256: {} }]);
    expect(await head(q)).toMatchObject({ blob_ver: 3, sha256: {} });
    await expect(client.query(`SELECT storage_ledger_add(3::smallint, 1, ARRAY[1::bigint], ARRAY[1::smallint])`)).rejects.toMatchObject({ code: '22023' });
  });
});

describe.skipIf(!hasDatabase)('migration 0042 on a database at 0041 with data', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let ready = false;
  const dir = mkdtempSync(join(tmpdir(), 'mig-0042-'));

  beforeAll(async () => {
    db = await createTempDatabase();
    client = new pg.Client({ connectionString: db.url });
    await client.connect();
    try {
      await client.query('CREATE EXTENSION IF NOT EXISTS postgis');
      ready = true;
    } catch {
      ready = false;
    }
    requireSetup(ready, 'PostGIS cannot be created in a new database');
    if (!ready) return;
    for (const name of readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql') && n < FILE)) copyFileSync(join(MIGRATIONS, name), join(dir, name));
    await runMigrations({ connectionString: db.url, directory: dir, log: quiet });
  }, 90_000);

  afterAll(async () => {
    await client?.end();
    await db?.drop();
    rmSync(dir, { recursive: true, force: true });
  });

  async function value<T>(text: string, values: unknown[] = []): Promise<T> {
    const { rows } = await client.query(text, values);
    return Object.values(rows[0] as Record<string, T>)[0] as T;
  }

  it('applies over existing accounts, photos and audit rows, and the replaced functions keep working', async (ctx) => {
    if (!ready) ctx.skip();
    const u = await value<string>(`INSERT INTO users (id, birth_date, status, gender, country) VALUES (id_next(), '1990-01-01', 3, 1, 'TR') RETURNING id::text`);
    const banned = await value<string>(`INSERT INTO users (id, birth_date, status, gender, country) VALUES (id_next(), '1990-01-01', 6, 1, 'TR') RETURNING id::text`);
    const p = await value<string>(`INSERT INTO photos (id, user_id, position, status, width, height) VALUES (id_next(), $1, 0, 3, 1080, 1080) RETURNING id::text`, [u]);
    await client.query(`INSERT INTO photos (id, user_id, position, status, width, height) VALUES (id_next(), $1, 1, 3, 1080, 1080)`, [u]);
    await client.query(`INSERT INTO photos (id, user_id, position, status, width, height) VALUES (id_next(), $1, 0, 3, 1080, 1080)`, [banned]);
    await client.query(`INSERT INTO audit_log (id, target_type, action) VALUES (id_next(), 22, 'audit.export')`);
    const photosBefore = await value<number>('SELECT count(*)::int FROM photos');

    copyFileSync(join(MIGRATIONS, FILE), join(dir, FILE));
    const result = await runMigrations({ connectionString: db.url, directory: dir, log: quiet });
    expect(result.applied.map((file) => file.name)).toEqual([FILE]);

    expect(await value<number>('SELECT count(*)::int FROM photos')).toBe(photosBefore);
    expect(await value<number>('SELECT count(*)::int FROM storage_members')).toBe(1);
    expect(await value<number>('SELECT count(*)::int FROM storage_deletes')).toBe(0);
    expect(await value<number>('SELECT count(*)::int FROM storage_recopy')).toBe(0);
    expect(await value<string>(`SELECT col_description('audit_log'::regclass, (SELECT attnum FROM pg_attribute WHERE attrelid = 'audit_log'::regclass AND attname = 'target_type'))`)).toMatch(/23 storage\.$/);
    await client.query(`INSERT INTO audit_log (id, target_type, target_id, action) VALUES (id_next(), 23, 1, 'audit.export')`);

    // The replaced photo_decide on an existing photo: decided as before, and owed to member 0's mirrors (none).
    const out = await value<{ outcome: string }>(`SELECT photo_decide($1::bigint, NULL, false, 7::smallint, id_next(), 'r', 3::smallint)`, [p]);
    expect(out.outcome).toBe('decided');
    expect(await value<number>('SELECT count(*)::int FROM storage_deletes')).toBe(0);
    // A lift of the banned account asks for re-copies.
    await client.query('UPDATE users SET status = 3 WHERE id = $1', [banned]);
    expect(await value<number>('SELECT count(*)::int FROM storage_recopy WHERE user_id = $1', [banned])).toBe(1);
    // A second run applies nothing.
    expect((await runMigrations({ connectionString: db.url, directory: dir, log: quiet })).applied).toEqual([]);
  });
});
