import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DEPLOY, composeServices } from './deploySupport.js';

/**
 * Container logs: every compose service writes json-file logs rotated at 20 MB with 5 files kept, set once as a
 * YAML anchor every other service names; deploy/coolify/check.sh (step 14) refuses a file that differs.
 */
const COMPOSE = join(DEPLOY, 'coolify/docker-compose.yml');
const ROOT = join(DEPLOY, '..');
const LOGGING = { driver: 'json-file', options: { 'max-size': '20m', 'max-file': '5' } };
const LINE = 'check: every service logs with json-file, rotated at 20m with 5 files kept (one anchor)';

/** check.sh needs the docker CLI with its compose plugin (no daemon). */
const hasCompose = spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' }).status === 0;

describe('container logs', () => {
  it('every service logs with json-file, max-size 20m, max-file 5, from one anchor the others name', () => {
    const services = composeServices() as Record<string, { logging?: unknown }>;
    expect(Object.keys(services).length).toBeGreaterThan(10);
    for (const [name, service] of Object.entries(services)) expect(service.logging, name).toEqual(LOGGING);
    const text = readFileSync(COMPOSE, 'utf8');
    expect(text.match(/^ {4}logging: &logging\s*$/gm)).toHaveLength(1);
    expect(text.match(/^ {4}logging: \*logging\s*$/gm)).toHaveLength(Object.keys(services).length - 1);
    expect(text.match(/^ {4}logging:/gm)).toHaveLength(Object.keys(services).length);
  });

  describe.skipIf(!hasCompose)('check.sh step 14', () => {
    const work = mkdtempSync(join(tmpdir(), 'check-logging-'));
    afterAll(() => rmSync(work, { recursive: true, force: true }));
    let copies = 0;

    /** A copy of what check.sh reads (deploy/, brands/, the API's example env) with the compose file edited. */
    const checkCopy = (edit: (compose: string) => string) => {
      const root = join(work, `root-${++copies}`);
      cpSync(join(ROOT, 'deploy'), join(root, 'deploy'), { recursive: true });
      cpSync(join(ROOT, 'brands'), join(root, 'brands'), { recursive: true });
      mkdirSync(join(root, 'server/apps/api'), { recursive: true });
      cpSync(join(ROOT, 'server/apps/api/.env.example'), join(root, 'server/apps/api/.env.example'));
      const compose = join(root, 'deploy/coolify/docker-compose.yml');
      const before = readFileSync(compose, 'utf8');
      const after = edit(before);
      expect(after).not.toBe(before);
      writeFileSync(compose, after);
      return spawnSync('sh', [join(root, 'deploy/coolify/check.sh')], { encoding: 'utf8', timeout: 60_000 });
    };
    /** The block of one service, edited. */
    const inService = (compose: string, service: string, edit: (block: string) => string) => {
      const start = compose.indexOf(`\n  ${service}:\n`);
      expect(start).toBeGreaterThan(-1);
      // Up to the next top-level key or service (the last service ends at `volumes:`).
      const next = compose.slice(start + 1).search(/\n {0,2}[a-z-]+:\n/) + start + 1;
      expect(next).toBeGreaterThan(start + 1);
      return compose.slice(0, start) + edit(compose.slice(start, next)) + compose.slice(next);
    };

    it('passes on the repository\'s file, saying so', () => {
      const run = spawnSync('sh', [join(DEPLOY, 'coolify/check.sh')], { encoding: 'utf8', timeout: 60_000 });
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout).toContain(LINE);
    }, 90_000);

    it('fails naming a service whose logging differs, and a service without the alias', () => {
      const run = checkCopy((compose) =>
        inService(inService(compose, 'kv-rt', (block) => block.replace('    logging: *logging\n', '    logging:\n      driver: local\n')), 'media', (block) =>
          block.replace('    logging: *logging\n', ''),
        ),
      );
      expect(run.status).toBe(1);
      expect(run.stderr).toContain('check: kv-rt does not log with the json-file driver, max-size 20m and max-file 5 (driver, max-size, max-file, other options: local - - 0)');
      expect(run.stderr).toMatch(/^check: media does not log with the json-file driver/m);
      expect(run.stderr).toContain('found 1 anchors, 12 aliases and 1 other logging keys for 15 services');
      expect(run.stderr).not.toMatch(/^check: (postgres|kv-core|api) does not log/m);
      expect(run.stdout).not.toContain(LINE);
    }, 90_000);

    it('fails for every service when the anchor keeps fewer files, and when a second anchor appears', () => {
      const fewer = checkCopy((compose) => compose.replace('        max-file: "5"\n', '        max-file: "3"\n'));
      expect(fewer.status).toBe(1);
      for (const service of Object.keys(composeServices())) {
        expect(fewer.stderr).toContain(`check: ${service} does not log with the json-file driver, max-size 20m and max-file 5 (driver, max-size, max-file, other options: json-file 20m 3 0)`);
      }
      const second = checkCopy((compose) =>
        inService(compose, 'web', (block) => block.replace('    logging: *logging\n', '    logging: &logging\n      driver: json-file\n      options:\n        max-size: "20m"\n        max-file: "5"\n')),
      );
      expect(second.status).toBe(1);
      expect(second.stderr).not.toMatch(/does not log with/);
      expect(second.stderr).toContain('found 2 anchors, 13 aliases and 0 other logging keys for 15 services');
    }, 120_000);
  });
});
