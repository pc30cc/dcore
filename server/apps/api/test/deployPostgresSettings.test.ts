import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DEPLOY } from './deploySupport.js';

/**
 * PostgreSQL's settings: the compose file passes the checkpoint, planner, I/O and autovacuum settings as fixed `-c`
 * pairs and max_wal_size, work_mem and maintenance_work_mem from the stack's variables; deploy/coolify/check.sh
 * (step 15) refuses a file where one is missing, repeated or changed, a size without its unit or under PostgreSQL's
 * least, and shared files whose defaults moved. deploy/postgres/roles.sh grants TEMPORARY to the owner role only.
 */
const ROOT = join(DEPLOY, '..');
const COMPOSE = join(DEPLOY, 'coolify/docker-compose.yml');
const EXAMPLE = join(DEPLOY, 'coolify/.env.example');
const LINE =
  "check: the PostgreSQL settings reach the server's command (checkpoints, planner, I/O, autovacuum; max_wal_size, work_mem and maintenance_work_mem from the stack's variables)";
const FIXED = {
  checkpoint_timeout: '15min',
  random_page_cost: '1.1',
  effective_io_concurrency: '200',
  track_io_timing: 'on',
  autovacuum_max_workers: '4',
  autovacuum_naptime: '30s',
  autovacuum_vacuum_cost_limit: '2000',
  autovacuum_work_mem: '256MB',
};
const SIZED = { max_wal_size: ['PG_MAX_WAL_SIZE', '4GB'], work_mem: ['PG_WORK_MEM', '16MB'], maintenance_work_mem: ['PG_MAINTENANCE_WORK_MEM', '512MB'] } as const;

/** check.sh needs the docker CLI with its compose plugin (no daemon). */
const hasCompose = spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' }).status === 0;

/** The postgres service's `-c` pairs, as written in the compose file. */
function settings(compose: string): Map<string, string[]> {
  const start = compose.indexOf('\n  postgres:\n');
  const block = compose.slice(start, compose.indexOf('\n  kv-core:\n', start));
  const lines = block.slice(block.indexOf('    command:\n')).split('\n');
  const found = new Map<string, string[]>();
  for (let i = 0; i < lines.length - 1; i += 1) {
    if (lines[i]!.trim() !== '- -c') continue;
    const pair = lines[i + 1]!.trim().replace(/^- /, '');
    const at = pair.indexOf('=');
    found.set(pair.slice(0, at), [...(found.get(pair.slice(0, at)) ?? []), pair.slice(at + 1)]);
  }
  return found;
}

describe('PostgreSQL settings', () => {
  it('are passed once each: the fixed ones as they are, the three sizes from the stack\'s variables', () => {
    const found = settings(readFileSync(COMPOSE, 'utf8'));
    for (const [name, value] of Object.entries(FIXED)) expect(found.get(name), name).toEqual([value]);
    for (const [name, [variable, fallback]] of Object.entries(SIZED)) expect(found.get(name), name).toEqual([`\${${variable}:-${fallback}}`]);
    // The settings already there stay.
    expect(found.get('shared_buffers')).toEqual(['${PG_SHARED_BUFFERS:-1GB}']);
    expect(found.get('wal_compression')).toEqual(['lz4']);
    const compose = readFileSync(COMPOSE, 'utf8');
    const postgres = compose.slice(compose.indexOf('\n  postgres:\n'), compose.indexOf('\n  kv-core:\n'));
    expect(postgres).toContain('\n    shm_size: 1g\n');
  });

  it('are named in .env.example with the compose file\'s defaults, and the dedicated host\'s figures in its comment', () => {
    const example = readFileSync(EXAMPLE, 'utf8');
    for (const [variable, fallback] of Object.values(SIZED)) expect(new RegExp(`^${variable}=(.*)$`, 'm').exec(example)?.[1], variable).toBe(fallback);
    for (const figure of ['PG_SHARED_BUFFERS=8GB', 'PG_EFFECTIVE_CACHE_SIZE=24GB', 'PG_MAX_WAL_SIZE=8GB', 'PG_WORK_MEM=16MB', 'PG_MAINTENANCE_WORK_MEM=1GB']) {
      expect(example, figure).toMatch(new RegExp(`^#.*${figure}`, 'm'));
    }
    // The restore drill's room check counts max_wal_size, so the host needs that much more free space for a drill.
    expect(example).toMatch(/^# The restore drill's room check counts max_wal_size too: a drill needs that\n# much more free space on the data volume \(4GB with the default\)\.$/m);
  });

  it('roles.sh grants TEMPORARY to the owner role alone and takes it from the groups on every start', () => {
    const roles = readFileSync(join(DEPLOY, 'postgres/roles.sh'), 'utf8');
    const grants = roles.split('\n').filter((line) => line.includes('TEMPORARY') && !/^\s*(#|--)/.test(line));
    expect(grants).toHaveLength(2);
    expect(grants[0]).toMatch(/GRANT CONNECT, TEMPORARY ON DATABASE %I TO app_owner'/);
    expect(grants[1]).toMatch(/REVOKE TEMPORARY ON DATABASE %I FROM app_rw, app_ro'/);
    expect(roles).toMatch(/GRANT CONNECT ON DATABASE %I TO app_rw, app_ro'/);
  });

  describe.skipIf(!hasCompose)('check.sh step 15', () => {
    const work = mkdtempSync(join(tmpdir(), 'check-pg-'));
    afterAll(() => rmSync(work, { recursive: true, force: true }));
    let copies = 0;

    /** A copy of what check.sh reads (deploy/, brands/, the API's example env) with the compose file and the stack's example edited. */
    const checkCopy = (edit: { compose?: (text: string) => string; example?: (text: string) => string }, stack?: (example: string) => string) => {
      const root = join(work, `root-${++copies}`);
      cpSync(join(ROOT, 'deploy'), join(root, 'deploy'), { recursive: true });
      cpSync(join(ROOT, 'brands'), join(root, 'brands'), { recursive: true });
      mkdirSync(join(root, 'server/apps/api'), { recursive: true });
      cpSync(join(ROOT, 'server/apps/api/.env.example'), join(root, 'server/apps/api/.env.example'));
      for (const [file, change] of [
        ['deploy/coolify/docker-compose.yml', edit.compose],
        ['deploy/coolify/.env.example', edit.example],
      ] as const) {
        if (!change) continue;
        const path = join(root, file);
        const before = readFileSync(path, 'utf8');
        const after = change(before);
        expect(after, file).not.toBe(before);
        writeFileSync(path, after);
      }
      const args = [join(root, 'deploy/coolify/check.sh')];
      if (stack) {
        const file = join(root, 'stack.env');
        writeFileSync(file, stack(readFileSync(EXAMPLE, 'utf8')));
        args.push(file);
      }
      return spawnSync('sh', args, { encoding: 'utf8', timeout: 60_000 });
    };

    it('passes on the repository\'s files, saying so, and with a stack that sets its own sizes', () => {
      const run = spawnSync('sh', [join(DEPLOY, 'coolify/check.sh')], { encoding: 'utf8', timeout: 60_000 });
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout).toContain(LINE);
      const sized = checkCopy({}, (example) => example.replace(/^PG_MAX_WAL_SIZE=.*$/m, 'PG_MAX_WAL_SIZE=8GB').replace(/^PG_MAINTENANCE_WORK_MEM=.*$/m, 'PG_MAINTENANCE_WORK_MEM=1GB'));
      expect(sized.status, sized.stderr).toBe(0);
      expect(sized.stdout).toContain(LINE);
    }, 90_000);

    it('fails when a fixed setting is changed, repeated or missing', () => {
      const run = checkCopy({
        compose: (text) =>
          text
            .replace('      - random_page_cost=1.1\n', '      - random_page_cost=4\n')
            .replace('      - track_io_timing=on\n', '      - track_io_timing=on\n      - -c\n      - track_io_timing=off\n')
            .replace('      - -c\n      - autovacuum_naptime=30s\n', ''),
      });
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("check: with .env.example, postgres's command sets random_page_cost 1 times (random_page_cost=4); expected once, random_page_cost=1.1");
      expect(run.stderr).toContain("check: with .env.example, postgres's command sets track_io_timing 2 times (track_io_timing=on); expected once, track_io_timing=on");
      expect(run.stderr).toContain("check: with .env.example, postgres's command sets autovacuum_naptime 0 times (none); expected once, autovacuum_naptime=30s");
      expect(run.stdout).not.toContain(LINE);
    }, 90_000);

    it('fails when a size does not come from its variable, and when the shared files\' default moves', () => {
      const fixedWal = checkCopy({ compose: (text) => text.replace('      - max_wal_size=${PG_MAX_WAL_SIZE:-4GB}\n', '      - max_wal_size=4GB\n') });
      expect(fixedWal.status).toBe(1);
      expect(fixedWal.stderr).toContain('check: docker-compose.yml does not pass postgres "-c max_wal_size=${PG_MAX_WAL_SIZE:-4GB}" in its command');
      const moved = checkCopy({ example: (text) => text.replace(/^PG_WORK_MEM=.*$/m, 'PG_WORK_MEM=64MB') });
      expect(moved.status).toBe(1);
      expect(moved.stderr).toContain('check: with .env.example, work_mem is 64MB: the shared files keep 16MB');
      expect(moved.stdout).not.toContain(LINE);
    }, 90_000);

    it('fails for a stack whose size has no unit, saying to write it with one', () => {
      const run = checkCopy({}, (example) => example.replace(/^PG_WORK_MEM=.*$/m, 'PG_WORK_MEM=64Mb'));
      expect(run.status).toBe(1);
      expect(run.stderr).toMatch(/check: with \S+stack\.env, work_mem=64Mb \(from PG_WORK_MEM\): write the size as a whole number with its unit, kB, MB, GB or TB \(as 512MB\)/);
      expect(run.stdout).not.toContain(LINE);
    }, 90_000);

    it('fails for a size under what PostgreSQL takes, and passes at that least', () => {
      const under = checkCopy({}, (example) =>
        example
          .replace(/^PG_MAX_WAL_SIZE=.*$/m, 'PG_MAX_WAL_SIZE=16MB')
          .replace(/^PG_WORK_MEM=.*$/m, 'PG_WORK_MEM=32kB')
          .replace(/^PG_MAINTENANCE_WORK_MEM=.*$/m, 'PG_MAINTENANCE_WORK_MEM=512kB'),
      );
      expect(under.status).toBe(1);
      expect(under.stderr).toMatch(/check: with \S+stack\.env, max_wal_size=16MB \(from PG_MAX_WAL_SIZE\): PostgreSQL takes at least 32MB; write 32MB or more/);
      expect(under.stderr).toMatch(/check: with \S+stack\.env, work_mem=32kB \(from PG_WORK_MEM\): PostgreSQL takes at least 64kB; write 64kB or more/);
      expect(under.stderr).toMatch(/check: with \S+stack\.env, maintenance_work_mem=512kB \(from PG_MAINTENANCE_WORK_MEM\): PostgreSQL takes at least 1MB; write 1MB or more/);
      expect(under.stdout).not.toContain(LINE);

      const least = checkCopy({}, (example) =>
        example
          .replace(/^PG_MAX_WAL_SIZE=.*$/m, 'PG_MAX_WAL_SIZE=32MB')
          .replace(/^PG_WORK_MEM=.*$/m, 'PG_WORK_MEM=64kB')
          .replace(/^PG_MAINTENANCE_WORK_MEM=.*$/m, 'PG_MAINTENANCE_WORK_MEM=1MB'),
      );
      expect(least.status, least.stderr).toBe(0);
      expect(least.stdout).toContain(LINE);
    }, 90_000);

    it('fails for an autovacuum_work_mem under 1MB (the repository\'s 256MB passes, above)', () => {
      const run = checkCopy({ compose: (text) => text.replace('      - autovacuum_work_mem=256MB\n', '      - autovacuum_work_mem=512kB\n') });
      expect(run.status).toBe(1);
      expect(run.stderr).toContain('check: with .env.example, autovacuum_work_mem=512kB: PostgreSQL takes at least 1MB; write 1MB or more');
      expect(run.stdout).not.toContain(LINE);
    }, 90_000);
  });
});
