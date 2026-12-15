import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPool, type Pool } from '@app/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEPLOY } from './deploySupport.js';

/**
 * The monthly restore drill (deploy/postgres/restore-drill.sh, pg-restore-drill in the postgres image) against the
 * TEST_DATABASE_URL server: real pg_dump and gpg make the encrypted backups as pg-backup names them, the script
 * restores the newest into <db>_drill with the real gpg and pg_restore, checks it against the live database and
 * records one restore_drills row (migration 0070). The scratch database is gone after every run.
 */

const DRILL = join(DEPLOY, 'postgres/restore-drill.sh');
const MIGRATIONS = fileURLToPath(new URL('../../../packages/db/migrations', import.meta.url));
const TEST_DATABASE_URL = process.env['TEST_DATABASE_URL'];
const HOUR = 3_600_000;

/** The client tools of the server's major version (the dump format must be one pg_restore reads). */
const TOOLS = ((): { path: string } | null => {
  if (!TEST_DATABASE_URL) return null;
  const has = (command: string) => spawnSync('sh', ['-c', `command -v ${command}`], { encoding: 'utf8' }).status === 0;
  if (!has('psql') || !has('gpg') || !has('gpgconf')) return null;
  const version = spawnSync('psql', ['--no-psqlrc', '-tAc', 'SHOW server_version_num', TEST_DATABASE_URL], { encoding: 'utf8' });
  const major = Math.floor(Number(version.stdout.trim()) / 10_000);
  if (version.status !== 0 || !Number.isInteger(major) || major < 10) return null;
  const own = `/usr/lib/postgresql/${major}/bin`;
  const path = existsSync(join(own, 'pg_restore')) ? `${own}:${process.env['PATH'] ?? '/usr/bin:/bin'}` : (process.env['PATH'] ?? '/usr/bin:/bin');
  const restore = spawnSync('pg_restore', ['--version'], { encoding: 'utf8', env: { PATH: path } });
  const dump = spawnSync('pg_dump', ['--version'], { encoding: 'utf8', env: { PATH: path } });
  const majorOf = (out: string) => Number(/\(PostgreSQL\) (\d+)/.exec(out)?.[1] ?? 0);
  return restore.status === 0 && dump.status === 0 && majorOf(restore.stdout) >= major && majorOf(dump.stdout) >= major ? { path } : null;
})();

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

interface DrillRow {
  outcome: number;
  backup_ms: string | null;
  size_bytes: string | null;
  restore_ms: number | null;
  restored_users: string | null;
  restored_matches: string | null;
  restored_purchases: string | null;
  started_ms: string;
  finished_ms: string;
}

describe.skipIf(!TOOLS)('pg-restore-drill (a real database)', () => {
  const path = TOOLS?.path ?? '';
  let work: string;
  let backups: string;
  let home: string;
  let temp: string;
  let name: string;
  let pool: Pool;
  let runs = 0;
  /** Made here, for these files only. */
  const passphrase = randomBytes(18).toString('base64url');
  const server = new URL(TEST_DATABASE_URL ?? 'postgres://localhost');

  const onServer = async (statement: string) => {
    const admin = createPool({ connectionString: TEST_DATABASE_URL ?? '', applicationName: 'drill-test-admin', max: 1 });
    try {
      return await admin.query<{ n: string }>(statement);
    } finally {
      await admin.end();
    }
  };
  const drillExists = async () => (await onServer(`SELECT count(*)::text AS n FROM pg_database WHERE datname = '${name}_drill'`)).rows[0]!.n === '1';

  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), 'restore-drill-'));
    backups = join(work, 'backups');
    home = join(work, 'home');
    temp = join(work, 'tmp');
    mkdirSync(backups);
    mkdirSync(home, { mode: 0o700 });
    mkdirSync(temp);
    name = `t_drill_${randomBytes(5).toString('hex')}`;
    await onServer(`CREATE DATABASE ${name}`);
    const at = new URL(TEST_DATABASE_URL!);
    at.pathname = `/${name}`;
    pool = createPool({ connectionString: at.toString(), applicationName: 'drill-test', max: 2 });
    // The ledger as the migration runner makes it, the three counted tables, a partitioned one and the drills' table.
    await pool.query(`
      CREATE TABLE public._schema_migrations (
        file_name text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now(),
        duration_ms integer NOT NULL, applied_by text NOT NULL DEFAULT current_user);
      INSERT INTO public._schema_migrations (file_name, sha256, duration_ms) VALUES
        ('0001_init.sql', repeat('a', 64), 5), ('0002_more.sql', repeat('b', 64), 7);
      CREATE TABLE public.users (id bigint PRIMARY KEY);
      CREATE TABLE public.matches (id bigint PRIMARY KEY);
      CREATE TABLE public.store_purchases (id bigint PRIMARY KEY);
      CREATE TABLE public.likes (id bigint, day date) PARTITION BY RANGE (day);
      CREATE TABLE public.likes_p2026 PARTITION OF public.likes FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');
      INSERT INTO public.users VALUES (1), (2), (3);
      INSERT INTO public.matches VALUES (1), (2);
      INSERT INTO public.store_purchases VALUES (1);
    `);
    await pool.query(readFileSync(join(MIGRATIONS, '0070_restore_drills.sql'), 'utf8'));
    ample = dfShim(1_100_000_000, 1_000_000_000);
  });

  afterAll(async () => {
    await pool?.end();
    if (name) {
      await onServer(`ALTER DATABASE ${name}_drill IS_TEMPLATE false`).catch(() => undefined);
      await onServer(`DROP DATABASE IF EXISTS ${name}_drill WITH (FORCE)`);
      await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    }
    if (home) spawnSync('gpgconf', ['--homedir', join(home, '.gnupg'), '--kill', 'gpg-agent']);
    if (work) rmSync(work, { recursive: true, force: true });
  });

  beforeEach(async () => {
    for (const file of readdirSync(backups)) rmSync(join(backups, file));
    await pool.query('DELETE FROM restore_drills');
  });

  /** pg-backup's file name for a backup taken `agoMs` ago (whole seconds). */
  const stampOf = (agoMs: number) => new Date(Math.floor((Date.now() - agoMs) / 1000) * 1000).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  /** A backup of the test database as pg-backup writes it: pg_dump -Fc, encrypted with the passphrase. Returns its path. */
  const backup = (agoMs: number): string => {
    const file = join(backups, `${name}-${stampOf(agoMs)}.dump.gpg`);
    const pass = join(work, 'pass');
    writeFileSync(pass, passphrase, { mode: 0o600 });
    const made = spawnSync(
      'bash',
      [
        '-c',
        'set -o pipefail; pg_dump -Fc --dbname "$1" | gpg --batch --yes --quiet --no-tty --pinentry-mode loopback --no-symkey-cache --passphrase-file "$2" --symmetric --cipher-algo AES256 --compress-algo none --output "$3"',
        'dump',
        `postgres://${server.username}@${server.hostname}:${server.port}/${name}`,
        pass,
        file,
      ],
      { encoding: 'utf8', env: { PATH: path, HOME: home, PGPASSWORD: decodeURIComponent(server.password) } },
    );
    rmSync(pass);
    expect(made.status, made.stderr).toBe(0);
    return file;
  };

  /**
   * A folder with a df stand-in (POSIX output, 1K blocks: the volume's total and available) that also notes its
   * arguments and whether <db>_drill existed when it was asked. Put first on PATH.
   */
  let shims = 0;
  const dfShim = (totalK: number, availK: number, dir = join(work, `shim-${++shims}`)): string => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'df'),
      [
        '#!/bin/sh',
        `printf '%s\\n' "$*" > '${dir}/df.args'`,
        `psql --no-psqlrc -tAq -h "$PGHOST_SOCKET" -p "$PGPORT" -U "$POSTGRES_USER" -d postgres -c "SELECT count(*) FROM pg_database WHERE datname = '${name}_drill'" > '${dir}/df.drill' 2>&1`,
        `printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\\n/dev/test %s %s %s 50%% /\\n' ${totalK} ${totalK - availK} ${availK}`,
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
    return dir;
  };
  /** Room enough on any machine: about 1 TB free of 1.1 TB. */
  let ample = '';

  /** The postgres service's keep file plus the test's connection, folders and the free-space stand-in. */
  const keepDir = (): string => {
    const dir = join(work, `keep-${++runs}`);
    mkdirSync(dir);
    const names = readFileSync(join(DEPLOY, 'env/postgres.keep'), 'utf8');
    writeFileSync(join(dir, 'service.keep'), `${names}\nPGHOST_SOCKET\nPGPORT\nPGPASSWORD\nBACKUP_DIR\nTMPDIR\nENV_SCRUB_DIR\nRESTORE_DRILL_FREE_BYTES\n`);
    writeFileSync(join(dir, 'image.keep'), '');
    return dir;
  };

  /** Starts a drill (PATH: the ample df first, unless `env` names its own); `done` is its end. */
  const launch = (env: Record<string, string> = {}): { child: ChildProcess; done: Promise<Run> } => {
    const merged: Record<string, string> = {
      PATH: `${ample}:${path}`,
      HOME: home,
      TMPDIR: temp,
      ENV_SCRUB_DIR: keepDir(),
      PG_DATABASE: name,
      POSTGRES_USER: server.username,
      PGPASSWORD: decodeURIComponent(server.password),
      PGHOST_SOCKET: server.hostname,
      PGPORT: server.port || '5432',
      BACKUP_DIR: backups,
      BACKUP_PASSPHRASE: passphrase,
      // Dropped by the scrub: the drill never sees it.
      DATA_KEYS: '{"1":"data-key-not-real"}',
      ...env,
    };
    const child = spawn('bash', [DRILL], { env: merged });
    const done = new Promise<Run>((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
      child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
      child.on('error', reject);
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
    return { child, done };
  };
  const drill = (env: Record<string, string> = {}): Promise<Run> => launch(env).done;

  const rows = async () =>
    (
      await pool.query<DrillRow>(
        `SELECT outcome, floor(extract(epoch FROM backup_at) * 1000)::bigint::text AS backup_ms, size_bytes::text, restore_ms,
                restored_users::text, restored_matches::text, restored_purchases::text,
                floor(extract(epoch FROM started_at) * 1000)::bigint::text AS started_ms,
                floor(extract(epoch FROM finished_at) * 1000)::bigint::text AS finished_ms
           FROM restore_drills ORDER BY id`,
      )
    ).rows;

  /** What every run leaves: no scratch database, nothing in its temporary folder, no passphrase or folder printed. */
  const clean = async (run: Run) => {
    expect(await drillExists()).toBe(false);
    expect(readdirSync(temp)).toEqual([]);
    expect(run.stdout + run.stderr).not.toContain(passphrase);
    expect(run.stdout + run.stderr).not.toContain(backups);
    expect(run.stderr).not.toContain('run not recorded');
  };

  it('restores the newest backup into <db>_drill, checks it, drops it and records outcome 0 with the backup\'s time, size, duration and counts', async () => {
    backup(30 * HOUR);
    const newest = backup(2 * HOUR);
    // Not finished, or not of this database's shape: never taken.
    writeFileSync(join(backups, `${name}-${stampOf(0)}.dump.gpg.part`), 'partial');
    writeFileSync(join(backups, `${name}-latest.dump.gpg`), 'not a stamp');
    // A scratch database a stopped run left behind is replaced.
    await onServer(`CREATE DATABASE ${name}_drill`);
    const before = Date.now();
    const run = await drill();
    expect(run.status, run.stderr).toBe(0);
    const stamp = newest.slice(newest.lastIndexOf('-') + 1, -'.dump.gpg'.length);
    expect(run.stdout).toContain(`pg-restore-drill: the backup of ${stamp} (${statSync(newest).size} bytes)`);
    expect(run.stdout).toContain('pg-restore-drill: checks passed (users 3, matches 2, store_purchases 1 restored)');
    expect(run.stdout).toMatch(/^pg-restore-drill: room: \d+ bytes free on the data directory, \d+ needed \(/m);
    expect(run.stderr).toBe('');
    // The leftover was gone before the free space was measured, on the data directory's file system.
    expect(readFileSync(join(ample, 'df.drill'), 'utf8').trim()).toBe('0');
    const dataDir = (await onServer(`SELECT current_setting('data_directory') AS n`)).rows[0]!.n;
    expect(readFileSync(join(ample, 'df.args'), 'utf8')).toBe(`-Pk ${dataDir}\n`);
    await clean(run);
    const [row, ...more] = await rows();
    expect(more).toEqual([]);
    expect(row).toMatchObject({
      outcome: 0,
      size_bytes: String(statSync(newest).size),
      restored_users: '3',
      restored_matches: '2',
      restored_purchases: '1',
    });
    // The backup's own time, from its name.
    expect(new Date(Number(row!.backup_ms)).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')).toBe(stamp);
    expect(row!.restore_ms).toBeGreaterThanOrEqual(0);
    expect(row!.restore_ms).toBeLessThan(Date.now() - before + 1000);
    expect(Number(row!.started_ms)).toBeGreaterThanOrEqual(Math.floor(before / 1000) * 1000);
    expect(Number(row!.started_ms)).toBeLessThanOrEqual(Number(row!.finished_ms));
    // The live database was only read.
    expect((await pool.query('SELECT count(*)::int AS n FROM users')).rows[0]).toEqual({ n: 3 });
  }, 60_000);

  it('no finished backup: outcome 1, nothing restored, a row with no backup (POSTGRES_DB that is not a plain name: postgres instead)', async () => {
    writeFileSync(join(backups, `${name}-${stampOf(0)}.dump.gpg.part`), 'partial');
    const run = await drill({ POSTGRES_DB: 'no such"db' });
    expect(run.status).toBe(1);
    expect(run.stderr).toBe(`pg-restore-drill: no finished backup of ${name} in the backups folder\n`);
    await clean(run);
    expect(await rows()).toMatchObject([{ outcome: 1, backup_ms: null, size_bytes: null, restore_ms: null, restored_users: null, restored_matches: null, restored_purchases: null }]);
  }, 30_000);

  it('a truncated backup and a wrong passphrase: outcome 2, the scratch database dropped', async () => {
    const good = backup(3 * HOUR);
    const cut = join(backups, `${name}-${stampOf(HOUR)}.dump.gpg`);
    const bytes = readFileSync(good);
    writeFileSync(cut, bytes.subarray(0, Math.floor(bytes.length / 2)));
    const truncated = await drill();
    expect(truncated.status).toBe(2);
    expect(truncated.stderr).toContain('pg-restore-drill: the restore failed');
    await clean(truncated);
    rmSync(cut);
    const wrong = await drill({ BACKUP_PASSPHRASE: randomBytes(18).toString('base64url') });
    expect(wrong.status).toBe(2);
    expect(wrong.stderr).toContain('pg-restore-drill: the restore failed');
    await clean(wrong);
    const [first, second] = await rows();
    expect(first).toMatchObject({ outcome: 2, size_bytes: String(Math.floor(bytes.length / 2)), restored_users: null });
    expect(first!.restore_ms).not.toBeNull();
    expect(second).toMatchObject({ outcome: 2, size_bytes: String(bytes.length), restored_users: null });
  }, 60_000);

  it('a restored ledger naming a migration the live one lacks: outcome 3, named on stderr', async () => {
    await pool.query(`INSERT INTO public._schema_migrations (file_name, sha256, duration_ms) VALUES ('0003_gone.sql', repeat('c', 64), 1)`);
    backup(HOUR);
    await pool.query(`DELETE FROM public._schema_migrations WHERE file_name = '0003_gone.sql'`);
    const run = await drill();
    expect(run.status).toBe(3);
    expect(run.stderr).toContain('pg-restore-drill: check failed: the restored ledger names migrations the live database lacks: 0003_gone.sql');
    await clean(run);
    expect(await rows()).toMatchObject([{ outcome: 3, restored_users: '3', restored_matches: '2', restored_purchases: '1' }]);
  }, 60_000);

  it('equal ledgers compare the tables of public (partitions left out); a newer live ledger does not', async () => {
    backup(HOUR);
    // A partition made since the backup (as the daily job makes them ahead): not a difference.
    await pool.query(`CREATE TABLE public.likes_p2027 PARTITION OF public.likes FOR VALUES FROM ('2027-01-01') TO ('2028-01-01')`);
    try {
      const partitioned = await drill();
      expect(partitioned.status, partitioned.stderr).toBe(0);
      expect(partitioned.stderr).toBe('');
      await clean(partitioned);
      await pool.query('CREATE TABLE public.added_since (id int)');
      const differs = await drill();
      expect(differs.status).toBe(3);
      expect(differs.stderr).toBe('pg-restore-drill: check failed: tables missing from the restored database: added_since\n');
      await clean(differs);
      // The live database applied a migration since the backup: its tables may differ.
      await pool.query(`INSERT INTO public._schema_migrations (file_name, sha256, duration_ms) VALUES ('0003_added.sql', repeat('d', 64), 1)`);
      const newer = await drill();
      expect(newer.status, newer.stderr).toBe(0);
      expect(newer.stdout).toContain('pg-restore-drill: the live database has 1 newer migrations: tables not compared');
      await clean(newer);
    } finally {
      await pool.query(
        `DROP TABLE IF EXISTS public.added_since; DROP TABLE public.likes_p2027; DELETE FROM public._schema_migrations WHERE file_name = '0003_added.sql'`,
      );
    }
    expect((await rows()).map((row) => row.outcome)).toEqual([0, 3, 0]);
  }, 60_000);

  it('a counted table restored empty while the live one has rows: outcome 3, named, the counts kept', async () => {
    await pool.query('DELETE FROM public.store_purchases');
    backup(HOUR);
    await pool.query('INSERT INTO public.store_purchases VALUES (1)');
    const run = await drill();
    expect(run.status).toBe(3);
    expect(run.stderr).toBe('pg-restore-drill: check failed: store_purchases: none restored, the live table has rows\n');
    await clean(run);
    expect(await rows()).toMatchObject([{ outcome: 3, restored_users: '3', restored_matches: '2', restored_purchases: '0' }]);
  }, 60_000);

  /** The live database's size and max_wal_size in bytes, and the data directory, as the server gives them now. */
  const liveFigures = async () => {
    const row = (
      await onServer(
        `SELECT pg_database_size('${name}')::text || ' ' || pg_size_bytes(current_setting('max_wal_size'))::text || ' ' || current_setting('data_directory') AS n`,
      )
    ).rows[0]!.n;
    const [size, wal, ...dir] = row.split(' ');
    return { size: Number(size), wal: Number(wal), dataDir: dir.join(' ') };
  };
  /** The figures of a room line: free, needed, the database, max_wal_size and the volume, in bytes. */
  const roomOf = (text: string) => {
    const m = /(\d+) bytes free on the data directory, (\d+) needed \(1\.5 times the database's (\d+) bytes, max_wal_size (\d+) bytes, a tenth of the volume's (\d+) bytes\)/.exec(text);
    expect(m, text).not.toBeNull();
    const [free, need, size, wal, total] = m!.slice(1).map(Number) as [number, number, number, number, number];
    // The rule itself, in whole bytes.
    expect(need).toBe(Math.floor((size * 3) / 2) + wal + Math.floor(total / 10));
    return { free, need, size, wal, total };
  };

  it('needs 1.5 times the live database, max_wal_size and a tenth of the volume free (df\'s 1K blocks read as bytes), measured once a leftover copy is gone: else outcome 4, nothing created', async () => {
    const file = backup(HOUR);
    const size = statSync(file).size;
    const live = await liveFigures();
    const MiB = 1024 * 1024;
    const totalK = 10_000_000;
    // What the rule needs with this volume, give or take the pages the live database gains meanwhile.
    const need = Math.floor((live.size * 3) / 2) + live.wal + Math.floor((totalK * 1024) / 10);
    await onServer(`CREATE DATABASE ${name}_drill`);
    const short = dfShim(totalK, Math.floor((need - 32 * MiB) / 1024));
    const refused = await drill({ PATH: `${short}:${path}` });
    expect(refused.status).toBe(4);
    expect(refused.stderr).toMatch(/^pg-restore-drill: not enough room: .*; nothing restored\n$/);
    const figures = roomOf(refused.stderr);
    expect(figures).toMatchObject({ free: Math.floor((need - 32 * MiB) / 1024) * 1024, wal: live.wal, total: totalK * 1024 });
    expect(Math.abs(figures.size - live.size)).toBeLessThan(MiB);
    // The leftover copy was dropped before the measure, which df was asked of the data directory.
    expect(readFileSync(join(short, 'df.drill'), 'utf8').trim()).toBe('0');
    expect(readFileSync(join(short, 'df.args'), 'utf8')).toBe(`-Pk ${live.dataDir}\n`);
    await clean(refused);
    expect(await rows()).toMatchObject([{ outcome: 4, size_bytes: String(size), restore_ms: null, restored_users: null }]);
    // 32 MiB over it: room enough.
    const roomy = dfShim(totalK, Math.ceil((need + 32 * MiB) / 1024));
    const enough = await drill({ PATH: `${roomy}:${path}` });
    expect(enough.status, enough.stderr).toBe(0);
    expect(roomOf(enough.stdout).free).toBe(Math.ceil((need + 32 * MiB) / 1024) * 1024);
    await clean(enough);
  }, 60_000);

  it('reads the real df of the data directory; RESTORE_DRILL_FREE_BYTES stands in for its free space only', async () => {
    backup(HOUR);
    const live = await liveFigures();
    const real = spawnSync('df', ['-Pk', live.dataDir], { encoding: 'utf8' });
    expect(real.status, real.stderr).toBe(0);
    const totalK = Number(real.stdout.trim().split('\n')[1]!.trim().split(/\s+/)[1]);
    const run = await drill({ PATH: path, RESTORE_DRILL_FREE_BYTES: '1' });
    expect(run.status).toBe(4);
    expect(roomOf(run.stderr)).toMatchObject({ free: 1, wal: live.wal, total: totalK * 1024 });
    await clean(run);
    const nothing = await drill({ PATH: path, RESTORE_DRILL_FREE_BYTES: 'lots' });
    expect(nothing.status).toBe(4);
    expect(nothing.stderr).toBe("pg-restore-drill: the database's size or the data directory's free space could not be read; nothing restored\n");
    await clean(nothing);
  }, 60_000);

  /**
   * A drill held inside its restore: gpg stands still (it notes its pid and environment, then becomes a sleep),
   * pg_restore notes its pid and runs. Resolves once both are there.
   */
  const held = async (env: Record<string, string> = {}) => {
    const dir = dfShim(1_100_000_000, 1_000_000_000);
    const realRestore = spawnSync('sh', ['-c', 'command -v pg_restore'], { encoding: 'utf8', env: { PATH: path } }).stdout.trim();
    writeFileSync(join(dir, 'gpg'), `#!/bin/sh\nenv > '${dir}/gpg.env'\necho $$ > '${dir}/gpg.pid.part' && mv '${dir}/gpg.pid.part' '${dir}/gpg.pid'\nexec sleep 300\n`, { mode: 0o755 });
    writeFileSync(join(dir, 'pg_restore'), `#!/bin/sh\necho $$ > '${dir}/restore.pid.part' && mv '${dir}/restore.pid.part' '${dir}/restore.pid'\nexec '${realRestore}' "$@"\n`, { mode: 0o755 });
    const started = launch({ PATH: `${dir}:${path}`, ...env });
    for (let i = 0; i < 200 && !(existsSync(join(dir, 'gpg.pid')) && existsSync(join(dir, 'restore.pid'))); i++) await new Promise((r) => setTimeout(r, 100));
    expect(existsSync(join(dir, 'gpg.pid')) && existsSync(join(dir, 'restore.pid'))).toBe(true);
    const pids = ['gpg.pid', 'restore.pid'].map((file) => Number(readFileSync(join(dir, file), 'utf8').trim()));
    return { ...started, dir, pids };
  };
  /** Gone, or a zombie nobody has reaped yet. */
  const gone = (pid: number) => !existsSync(`/proc/${pid}`) || /^\d+ \(.*\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8'));
  const lockFree = () => spawnSync('flock', ['-n', DRILL, 'true']).status === 0;

  it.skipIf(spawnSync('sh', ['-c', 'command -v flock']).status !== 0)(
    'a signal stops gpg and pg_restore (their own process group), drops the copy only the superuser could reach, frees the lock and records 5; a second drill meanwhile exits 75 and drops nothing',
    async () => {
      const file = backup(HOUR);
      const role = `t_drill_r_${randomBytes(4).toString('hex')}`;
      const secret = randomBytes(18).toString('base64url');
      await onServer(`CREATE ROLE ${role} LOGIN PASSWORD '${secret}'`);
      const as = (database: string) => {
        const at = new URL(TEST_DATABASE_URL!);
        at.username = role;
        at.password = secret;
        at.pathname = `/${database}`;
        return createPool({ connectionString: at.toString(), applicationName: 'drill-test-role', max: 1 });
      };
      let first: Awaited<ReturnType<typeof held>> | undefined;
      try {
        first = await held({ BACKUP_S3_URL: 'https://storage.invalid/bucket/backups', BACKUP_S3_SECRET_ACCESS_KEY: 'not-a-real-secret-0123456789' });
        expect(lockFree()).toBe(false);
        // PUBLIC has nothing on the copy: a role that may connect to the live database is refused there.
        const acl = (await onServer(`SELECT datacl::text AS n FROM pg_database WHERE datname = '${name}_drill'`)).rows[0]!.n;
        expect(acl).not.toBeNull();
        expect(acl).not.toMatch(/(^|[{,])=/);
        const liveAs = as(name);
        try {
          expect((await liveAs.query<{ n: number }>('SELECT 1 AS n')).rows).toEqual([{ n: 1 }]);
        } finally {
          await liveAs.end();
        }
        const copyAs = as(`${name}_drill`);
        try {
          await expect(copyAs.query('SELECT 1')).rejects.toThrow(/permission denied for database/);
        } finally {
          await copyAs.end().catch(() => undefined);
        }
        // gpg holds neither the passphrase nor an off-site setting.
        const gpgEnv = readFileSync(join(first.dir, 'gpg.env'), 'utf8');
        expect(gpgEnv).not.toMatch(/^(BACKUP_PASSPHRASE|BACKUP_S3_\w+|KV_BACKUP_S3_\w+)=/m);
        expect(gpgEnv).not.toContain(passphrase);
        // Another drill meanwhile: 75, the first one's copy untouched, nothing recorded.
        const second = await drill();
        expect(second).toEqual({ status: 75, stdout: '', stderr: 'pg-restore-drill: another drill is running\n' });
        expect(await drillExists()).toBe(true);
        expect(await rows()).toEqual([]);
        for (const pid of first.pids) expect(gone(pid)).toBe(false);
        first.child.kill('SIGTERM');
        const run = await first.done;
        expect(run.status).toBe(5);
        expect(run.stderr).toBe('pg-restore-drill: interrupted (SIGTERM)\n');
        for (const pid of first.pids) expect(gone(pid), String(pid)).toBe(true);
        expect(lockFree()).toBe(true);
        await clean(run);
        expect(await rows()).toMatchObject([{ outcome: 5, size_bytes: String(statSync(file).size), restore_ms: null, restored_users: null }]);
      } finally {
        if (first?.child.exitCode === null) {
          first.child.kill('SIGTERM');
          await first.done;
        }
        await onServer(`DROP ROLE ${role}`);
      }
    },
    60_000,
  );

  it('a copy that cannot be dropped, after one retry: outcome 6 whatever the run ended with, said on stderr', async () => {
    backup(HOUR);
    const run = await held();
    try {
      // A template database cannot be dropped, FORCE or not.
      await onServer(`ALTER DATABASE ${name}_drill IS_TEMPLATE true`);
    } finally {
      run.child.kill('SIGTERM');
    }
    const result = await run.done;
    try {
      expect(result.status).toBe(6);
      expect(result.stderr).toContain('pg-restore-drill: interrupted (SIGTERM)\n');
      expect(result.stderr.match(/cannot drop a template database/g)).toHaveLength(2);
      expect(result.stderr.trimEnd().split('\n').at(-1)).toBe(`pg-restore-drill: the scratch database ${name}_drill could not be dropped: the copy is left on the disk`);
      expect(await drillExists()).toBe(true);
      expect((await rows()).map((row) => row.outcome)).toEqual([6]);
      for (const pid of run.pids) expect(gone(pid)).toBe(true);
    } finally {
      await onServer(`ALTER DATABASE ${name}_drill IS_TEMPLATE false`).catch(() => undefined);
      await onServer(`DROP DATABASE IF EXISTS ${name}_drill WITH (FORCE)`);
    }
  }, 60_000);

  it('deletes the rows older than 2 years with its own; a database without the table: not recorded, the outcome kept', async () => {
    await pool.query(
      `INSERT INTO restore_drills (started_at, finished_at, outcome) VALUES
         (now() - interval '2 years 1 day', now() - interval '2 years 1 day', 0),
         (now() - interval '2 years' + interval '1 day', now() - interval '2 years' + interval '1 day', 2)`,
    );
    const run = await drill();
    expect(run.status).toBe(1);
    expect((await rows()).map((row) => row.outcome)).toEqual([2, 1]);
    await pool.query('ALTER TABLE restore_drills RENAME TO restore_drills_away');
    try {
      const unrecorded = await drill();
      expect(unrecorded.status).toBe(1);
      expect(unrecorded.stderr.trimEnd().split('\n').at(-1)).toBe('pg-restore-drill: run not recorded');
    } finally {
      await pool.query('ALTER TABLE restore_drills_away RENAME TO restore_drills');
    }
  }, 30_000);

  it('refuses a database name it cannot use, before anything', async () => {
    const run = await drill({ PG_DATABASE: 'App-Live' });
    expect(run.status).toBe(64);
    expect(run.stderr).toBe('pg-restore-drill: PG_DATABASE must be lowercase letters, digits and _ (at most 57)\n');
    expect(await rows()).toEqual([]);
  });
});

describe('pg-restore-drill in the image', () => {
  it('the postgres image ships it as pg-restore-drill next to pg-backup', () => {
    const dockerfile = readFileSync(join(DEPLOY, 'docker/postgres.Dockerfile'), 'utf8');
    expect(dockerfile).toContain('COPY --chmod=0755 deploy/postgres/restore-drill.sh /usr/local/bin/pg-restore-drill');
    expect(readFileSync(join(DEPLOY, 'docker/postgres.Dockerfile.dockerignore'), 'utf8').split('\n')).toContain('!deploy/postgres');
  });
});
