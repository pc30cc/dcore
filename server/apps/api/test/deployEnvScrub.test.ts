import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEPLOY, composeEnv, composeServices } from './deploySupport.js';

/**
 * The images' start step (deploy/scripts/env-scrub.sh): a container keeps only
 * the variables its compose service declares (deploy/env/<service>.keep), the
 * image's own ENV names and PATH, HOME, HOSTNAME, TERM, whatever the platform
 * hands it (a stack-wide env_file gives every container every variable). It
 * runs before tini or the server and execs it, so PID 1's environment is the
 * scrubbed one. Every image of the stack starts through it, and so do the
 * health checks and the scripts run with docker exec (pg-backup, pg-roles),
 * which get the container's whole environment. Until their own scrub has run
 * those hold every variable, so they run as root (each image's USER) and the
 * service as a user of its own, switched to after the scrub: a non-root
 * process cannot read another uid's /proc/<pid>/environ.
 */

const SCRUB = join(DEPLOY, 'scripts/env-scrub.sh');
const SCRUB_PATH = '/usr/local/bin/env-scrub';
/** A PEM-like value over several lines, one of which looks like a variable. */
const PEM = ['-----BEGIN PRIVATE KEY-----', 'MC4CAQAwBQYDK2VwBCIEIA==', 'LOOKS_LIKE_A_NAME=only part of the value', '-----END PRIVATE KEY-----'].join('\n');
/** Names a POSIX shell may add to its children's environment by itself. */
const SHELL_NAMES = new Set(['PWD', 'OLDPWD', 'SHLVL', '_']);
/** Prints the process environment as JSON (the command env-scrub runs). */
const PRINT_ENV = [process.execPath, '-e', 'process.stdout.write(JSON.stringify(process.env))'];

let work: string;
let runs = 0;

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), 'env-scrub-'));
});
afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

interface Scrub {
  status: number | null;
  pid: number;
  stdout: string;
  stderr: string;
}

/** Runs env-scrub with exactly `env` (plus ENV_SCRUB_DIR at fresh keep files), then `command`, under `shell`. */
function scrub(env: Record<string, string>, command: string[], keep: { service?: string | null; image?: string | null } = {}, shell = 'sh'): Scrub {
  const dir = join(work, `keep-${++runs}`);
  mkdirSync(dir);
  const service = keep.service === undefined ? 'PROVIDER_KEYS\n# a comment\n  KEEP_ME  \n\nKEEP_PEM\n' : keep.service;
  const image = keep.image === undefined ? 'NODE_ENV\n' : keep.image;
  if (service !== null) writeFileSync(join(dir, 'service.keep'), service);
  if (image !== null) writeFileSync(join(dir, 'image.keep'), image);
  const run = spawnSync(shell, [SCRUB, ...command], {
    env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', ENV_SCRUB_DIR: dir, ...env },
    encoding: 'utf8',
  });
  return { status: run.status, pid: run.pid, stdout: run.stdout, stderr: run.stderr };
}

function envOf(run: Scrub): Record<string, string> {
  expect(run.stderr).toBe('');
  expect(run.status).toBe(0);
  const env = JSON.parse(run.stdout) as Record<string, string>;
  for (const name of SHELL_NAMES) delete env[name];
  return env;
}

const DIRTY = {
  DATA_KEYS: '{"1":"data-key-not-real"}',
  HASH_PEPPERS: '{"1":"pepper-not-real"}',
  PROVIDER_KEYS: '{"1":"provider-key-not-real"}',
  KEEP_ME: '1',
  KEEP_PEM: PEM,
  DROP_PEM: PEM,
  NODE_ENV: 'production',
  SERVICE_PASSWORD_PGOWNER: 'generated-not-real',
};

describe('env-scrub', () => {
  it('keeps the service\'s names, the image\'s names and PATH; drops DATA_KEYS and everything else; multi-line values stay intact', () => {
    const env = envOf(scrub(DIRTY, PRINT_ENV));
    expect(Object.keys(env).sort()).toEqual(['KEEP_ME', 'KEEP_PEM', 'NODE_ENV', 'PATH', 'PROVIDER_KEYS']);
    expect(env['KEEP_PEM']).toBe(PEM);
    expect(env['PROVIDER_KEYS']).toBe(DIRTY.PROVIDER_KEYS);
    expect(env['DATA_KEYS']).toBeUndefined();
    expect(env['ENV_SCRUB_DIR']).toBeUndefined();
  });

  it('gives `env` the same environment (the shell\'s own tools)', () => {
    const run = scrub(DIRTY, ['env']);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('KEEP_ME=1\n');
    expect(run.stdout).toContain('PROVIDER_KEYS=');
    expect(run.stdout).toContain(`KEEP_PEM=${PEM}\n`);
    expect(run.stdout).not.toMatch(/^DATA_KEYS=/m);
    expect(run.stdout).not.toMatch(/^HASH_PEPPERS=/m);
    expect(run.stdout).not.toMatch(/^SERVICE_PASSWORD_PGOWNER=/m);
    expect(run.stdout.split(PEM)).toHaveLength(2);
  });

  it('keeps PATH, HOME, HOSTNAME and TERM without listing them', () => {
    const env = envOf(scrub({ HOME: '/home/node', HOSTNAME: 'c1', TERM: 'xterm', OTHER: 'x' }, PRINT_ENV, { service: '', image: '' }));
    expect(Object.keys(env).sort()).toEqual(['HOME', 'HOSTNAME', 'PATH', 'TERM']);
  });

  it('with ENV_SCRUB_ONLY=1 prints the kept names that are set, and runs nothing', () => {
    const marker = join(work, 'only-ran');
    const run = scrub({ ...DIRTY, ENV_SCRUB_ONLY: '1' }, ['touch', marker]);
    expect(run.status).toBe(0);
    expect(run.stdout.trim().split('\n')).toEqual(['KEEP_ME', 'KEEP_PEM', 'NODE_ENV', 'PATH', 'PROVIDER_KEYS']);
    expect(existsSync(marker)).toBe(false);
  });

  it('replaces itself with the command: the PID stays (tini as PID 1 starts scrubbed)', () => {
    const run = scrub(DIRTY, ['sh', '-c', 'echo "$$"']);
    expect(run.status).toBe(0);
    expect(Number(run.stdout.trim())).toBe(run.pid);
  });

  it('refuses to start without its keep files, or with a line that is not a name, and runs nothing', () => {
    const marker = join(work, 'refused-ran');
    for (const keep of [{ service: null }, { image: null }, { service: 'KEEP_ME\nDATA KEYS\n' }, { service: '1BAD\n' }]) {
      const run = scrub(DIRTY, ['touch', marker], keep);
      expect(run.status, JSON.stringify(keep)).toBe(78);
      expect(run.stderr).toMatch(/^env-scrub: /);
      // The secret-like values (KEEP_ME's "1" can be part of the random temp path the message names).
      for (const value of Object.values(DIRTY).filter((v) => v.length > 3)) expect(run.stderr).not.toContain(value);
      expect(existsSync(marker)).toBe(false);
    }
    expect(scrub(DIRTY, []).status).toBe(64);
  });

  it('cannot be steered by a variable named like its internals, and does not keep one', () => {
    const env = envOf(scrub({ ...DIRTY, __es_keep: ' DATA_KEYS ', __es_dir: '/nowhere', __es_names: 'KEEP_ME', __es_cr: 'x' }, PRINT_ENV));
    expect(Object.keys(env).sort()).toEqual(['KEEP_ME', 'KEEP_PEM', 'NODE_ENV', 'PATH', 'PROVIDER_KEYS']);
  });

  it('reads keep files saved with CRLF line ends, tabs and trailing comments', () => {
    const env = envOf(scrub(DIRTY, PRINT_ENV, { service: 'KEEP_ME\r\n\tPROVIDER_KEYS # the panel\'s keys\r\n\r\n', image: '' }));
    expect(Object.keys(env).sort()).toEqual(['KEEP_ME', 'PATH', 'PROVIDER_KEYS']);
  });

  it('behaves the same under bash as sh (the MinIO and mc images\' /bin/sh)', () => {
    const env = envOf(scrub(DIRTY, PRINT_ENV, {}, 'bash'));
    delete env['SHLVL'];
    expect(Object.keys(env).sort()).toEqual(['KEEP_ME', 'KEEP_PEM', 'NODE_ENV', 'PATH', 'PROVIDER_KEYS']);
    expect(env['KEEP_PEM']).toBe(PEM);
    expect(scrub(DIRTY, ['touch', join(work, 'bash-refused')], { service: '1BAD\n' }, 'bash').status).toBe(78);
  });

  it('needs nothing but the shell and env (the MinIO and mc images have no sed or grep)', () => {
    const bin = join(work, 'only-env');
    mkdirSync(bin);
    const envPath = spawnSync('sh', ['-c', 'command -v env'], { encoding: 'utf8' }).stdout.trim();
    symlinkSync(envPath, join(bin, 'env'));
    for (const shell of ['/bin/sh', '/bin/bash']) {
      const run = scrub({ ...DIRTY, PATH: bin }, [envPath], {}, shell);
      expect(run.stderr, shell).toBe('');
      expect(run.status, shell).toBe(0);
      expect(run.stdout, shell).toContain('KEEP_ME=1\n');
      expect(run.stdout, shell).not.toMatch(/^DATA_KEYS=/m);
    }
  });

  it('stops (78) and runs nothing when env cannot run: an empty listing would keep everything', () => {
    const marker = join(work, 'no-env-ran');
    for (const shell of ['/bin/sh', '/bin/bash']) {
      const run = scrub({ ...DIRTY, PATH: join(work, 'no-such-dir') }, ['/bin/sh', '-c', `: > '${marker}'; /usr/bin/env`], {}, shell);
      expect(run.status, shell).toBe(78);
      expect(run.stderr, shell).toContain('env-scrub: cannot run env to list the environment; not starting with the full environment');
      expect(run.stdout, shell).toBe('');
      expect(existsSync(marker), shell).toBe(false);
      const image = spawnSync(shell, [SCRUB, '--image-keep'], { env: { PATH: join(work, 'no-such-dir'), ZED: 'z' }, encoding: 'utf8' });
      expect(image.status, shell).toBe(78);
      expect(image.stdout, shell).toBe('');
    }
  });

  it('under bash, a multi-line value with a line naming a readonly special does not stop the start, and the specials bash passes on (SHELLOPTS, BASHOPTS) are left out', () => {
    const multi = ['line one', 'UID=5', 'EUID=6', 'PPID=7', 'SHELLOPTS=x', 'BASHOPTS=y', 'BASH_VERSINFO=z', 'last'].join('\n');
    const specials = { UID: 'uid-not-real', EUID: 'euid-not-real', PPID: '7', SHELLOPTS: 'braceexpand', BASHOPTS: 'cmdhist' };
    for (const shell of ['bash', 'sh']) {
      const env = envOf(scrub({ ...DIRTY, ...specials, MULTI: multi, KEEP_MULTI: multi }, PRINT_ENV, { service: 'KEEP_ME\nKEEP_MULTI\n', image: '' }, shell));
      expect(Object.keys(env).sort(), shell).toEqual(['KEEP_ME', 'KEEP_MULTI', 'PATH']);
      expect(env['KEEP_MULTI'], shell).toBe(multi);
    }
    // A readonly name that is kept stays as the shell passes it on.
    const kept = scrub({ ...DIRTY, UID: 'uid-kept' }, PRINT_ENV, { service: 'UID\n', image: '' }, 'bash');
    expect(kept.status).toBe(0);
    expect((JSON.parse(kept.stdout) as Record<string, string>)['UID']).toBe('uid-kept');
  });

  it('an environment SHELLOPTS turning on xtrace or verbose prints no value (bash, and bash as sh as in the MinIO and mc images), and the command starts scrubbed', () => {
    // bash runs in POSIX mode when invoked as sh.
    const asSh = join(work, 'bash-as-sh');
    mkdirSync(asSh);
    symlinkSync(spawnSync('sh', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim(), join(asSh, 'sh'));
    // The dropped values (DROP_PEM's lines are KEEP_PEM's, which is kept).
    const dropped = { DROP_MULTI: 'drop-line-one-not-real\nDROP_LINE=drop-line-two-not-real' };
    const secrets = [DIRTY.DATA_KEYS, DIRTY.HASH_PEPPERS, DIRTY.SERVICE_PASSWORD_PGOWNER, ...dropped.DROP_MULTI.split('\n')];
    for (const shell of ['bash', join(asSh, 'sh'), 'sh']) {
      for (const options of ['xtrace', 'xtrace:verbose', 'verbose']) {
        const label = `${shell} SHELLOPTS=${options}`;
        const run = scrub({ ...DIRTY, ...dropped, SHELLOPTS: options }, PRINT_ENV, {}, shell);
        expect(run.status, label).toBe(0);
        for (const value of secrets) expect(run.stdout + run.stderr, label).not.toContain(value);
        // At most the trace of the line that turns tracing off, and the script's own source.
        expect(run.stderr, label).not.toMatch(/^\++ (?!set \+xv$)/m);
        const env = JSON.parse(run.stdout) as Record<string, string>;
        for (const name of [...SHELL_NAMES, 'SHLVL']) delete env[name];
        expect(Object.keys(env).sort(), label).toEqual(['KEEP_ME', 'KEEP_PEM', 'NODE_ENV', 'PATH', 'PROVIDER_KEYS']);
      }
    }
    // The other modes read the environment too.
    for (const args of [['--image-keep'], []]) {
      const run = scrub({ ...DIRTY, ...dropped, SHELLOPTS: 'xtrace', ENV_SCRUB_ONLY: '1' }, args, {}, join(asSh, 'sh'));
      expect(run.status, args.join(' ')).toBe(0);
      for (const value of secrets) expect(run.stdout + run.stderr, args.join(' ')).not.toContain(value);
    }
  });

  it('functions the environment defines (bash imports BASH_FUNC_<name>%%, also as sh) do not replace env, printf, read or sort', () => {
    const asSh = join(work, 'bash-as-sh-functions');
    mkdirSync(asSh);
    symlinkSync(spawnSync('sh', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim(), join(asSh, 'sh'));
    const functions = {
      // An env that lists nothing would keep everything; the others would print or skip.
      'BASH_FUNC_env%%': '() { :; }',
      'BASH_FUNC_printf%%': '() { builtin echo "FUNCTION_RAN $*" >&2; }',
      'BASH_FUNC_read%%': '() { return 1; }',
      'BASH_FUNC_sort%%': '() { builtin echo FUNCTION_RAN; }',
      'BASH_FUNC_unset%%': '() { builtin echo FUNCTION_RAN >&2; }',
    };
    for (const shell of [join(asSh, 'sh'), 'sh']) {
      const run = scrub({ ...DIRTY, ...functions }, PRINT_ENV, {}, shell);
      expect(run.stderr, shell).not.toContain('FUNCTION_RAN');
      const env = envOf(run);
      // A name that is not a variable name cannot be unset by a shell, so such
      // entries pass (keep Coolify's names to [A-Z0-9_]); the functions the
      // scrub removed are no longer exported.
      const names = Object.keys(env).sort();
      expect(names.filter((name) => !name.startsWith('BASH_FUNC_')), shell).toEqual(['KEEP_ME', 'KEEP_PEM', 'NODE_ENV', 'PATH', 'PROVIDER_KEYS']);
      expect(names.filter((name) => /^BASH_FUNC_(env|printf|read|sort)%%$/.test(name)), shell).toEqual([]);
      const only = scrub({ ...DIRTY, ...functions, ENV_SCRUB_ONLY: '1' }, [], {}, shell);
      expect(only.status, shell).toBe(0);
      expect(only.stderr, shell).toBe('');
      // bash sets HOSTNAME (and TERM) itself as shell variables, which this listing reads.
      expect(only.stdout.trim().split('\n').filter((name) => name !== 'HOSTNAME' && name !== 'TERM'), shell).toEqual(['KEEP_ME', 'KEEP_PEM', 'NODE_ENV', 'PATH', 'PROVIDER_KEYS']);
    }
  });

  it('--image-keep prints the names of its environment, sorted, without the builder\'s proxies, and needs no keep file', () => {
    const run = spawnSync('sh', [SCRUB, '--image-keep'], {
      env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', ZED: 'z', ALPHA: '1', http_proxy: 'x', HTTPS_PROXY: 'x', No_Proxy: 'x', ALL_PROXY: 'x', ftp_proxy: 'x', NODE_ENV: 'production', ENV_SCRUB_DIR: '/nowhere' },
      encoding: 'utf8',
    });
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    const names = run.stdout.trim().split('\n').filter((name) => !SHELL_NAMES.has(name));
    expect(names).toEqual(['ALPHA', 'ENV_SCRUB_DIR', 'NODE_ENV', 'PATH', 'ZED']);
    expect(run.stdout).not.toContain('production');
  });

  it('--image-keep leaves out the platform\'s SERVICE_* and COOLIFY_* build variables, so no image keeps another service\'s password', () => {
    // Coolify's "Inject Build Args to Dockerfile" adds an ARG for each build-time variable to every stage, generated
    // passwords included; the keep step then sees them in its environment.
    const injected = {
      SERVICE_PASSWORD_PGOWNER: 'generated-not-real',
      SERVICE_PASSWORD_64_MEDIASIGN: 'generated-not-real-64',
      SERVICE_USER_MINIO: 'generated-user-not-real',
      SERVICE_URL_API_8080: 'https://api.example.invalid',
      COOLIFY_FQDN: 'api.example.invalid',
    };
    for (const shell of ['sh', 'bash']) {
      const run = spawnSync(shell, [SCRUB, '--image-keep'], {
        env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', NODE_ENV: 'production', BRAND: 'main', ...injected },
        encoding: 'utf8',
      });
      expect(run.status, shell).toBe(0);
      expect(run.stderr, shell).toBe('env-scrub: --image-keep left out 5 platform build variable(s) (SERVICE_*, COOLIFY_*)\n');
      const names = run.stdout.trim().split('\n').filter((name) => !SHELL_NAMES.has(name));
      expect(names, shell).toEqual(['BRAND', 'NODE_ENV', 'PATH']);
      for (const value of Object.values(injected)) expect(run.stdout + run.stderr, shell).not.toContain(value);
    }
    // A service that needs one of them keeps it through its own keep file; the scrub drops the rest at start.
    const image = 'NODE_ENV\nBRAND\n';
    const env = envOf(scrub({ ...DIRTY, ...injected }, PRINT_ENV, { service: 'SERVICE_URL_API_8080\n', image }));
    expect(Object.keys(env).sort()).toEqual(['NODE_ENV', 'PATH', 'SERVICE_URL_API_8080']);
  });

  it('--image-keep leaves out the credentials among the injected build variables (every variable of the stack), so no image keeps a master key; the images\' own names stay', () => {
    // The same injection hands the keep step every build-time variable of the stack: here every variable of
    // .env.example, plus the API's other signing secrets and lower-case names.
    const stack = readFileSync(join(DEPLOY, 'coolify/.env.example'), 'utf8')
      .split('\n')
      .flatMap((line) => /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(line)?.[1] ?? []);
    const credentials = [
      ...MASTER_KEYS,
      'PROVIDER_KEYS',
      'S3_SECRET_ACCESS_KEY',
      'ID_PUBLIC_KEY',
      'ID_BILLING_KEY',
      'FCM_SERVICE_ACCOUNT_JSON',
      'PLAY_SERVICE_ACCOUNT_JSON',
      'SMS_KAVENEGAR_API_KEY',
      'SMS_SMSIR_API_KEY',
      'SMS_TELNYX_API_KEY',
      'BAZAAR_PISHKHAN_API_TOKEN',
      'BAZAAR_CLIENT_SECRET',
      'BAZAAR_REFRESH_TOKEN',
      'CDN_SIGNING_KEY',
      'PG_ANALYST_PASSWORD',
      'BACKUP_S3_SECRET_ACCESS_KEY',
      'ALERT_TELEGRAM_BOT_TOKEN',
      'ALERT_WEBHOOK_URL',
    ];
    expect(stack).toEqual(expect.arrayContaining(credentials));
    const extra = ['AUTH_JWT_SECRET', 'AUTH_JWT_PREVIOUS_SECRET', 'db_password', 'api_token', 'Mail_Secret'];
    // The base images' own ENV names (node, postgis, nginx, valkey, MinIO; a *_FILE name holds a path) and the
    // Dockerfiles' own.
    const own = [
      'NODE_VERSION', 'YARN_VERSION', 'GOSU_VERSION', 'LANG', 'PG_MAJOR', 'PGDATA', 'NGINX_VERSION', 'NJS_VERSION', 'VALKEY_VERSION',
      'MINIO_ACCESS_KEY_FILE', 'MINIO_SECRET_KEY_FILE', 'MINIO_ROOT_USER_FILE', 'MINIO_ROOT_PASSWORD_FILE', 'MINIO_KMS_SECRET_KEY_FILE',
      'MINIO_UPDATE_MINISIGN_PUBKEY', 'MINIO_CONFIG_ENV_FILE', 'MC_CONFIG_DIR',
      'NODE_ENV', 'LOG_PRETTY', 'BRANDS_DIR', 'HOST', 'PORT', 'UV_THREADPOOL_SIZE',
    ];
    const valueOf = (name: string): string => `value-of-${name.toLowerCase()}-not-real`;
    const build = Object.fromEntries([...stack, ...extra, ...own].map((name) => [name, valueOf(name)]));
    for (const shell of ['sh', 'bash']) {
      const run = spawnSync(shell, [SCRUB, '--image-keep'], { env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', ...build }, encoding: 'utf8' });
      expect(run.status, shell).toBe(0);
      const names = run.stdout.trim().split('\n').filter((name) => !SHELL_NAMES.has(name) && name !== 'SHLVL');
      for (const name of [...credentials, ...extra]) expect(names, `${shell} ${name}`).not.toContain(name);
      expect(names.filter((name) => /^(SERVICE|COOLIFY)_/.test(name)), shell).toEqual([]);
      expect(names, shell).toEqual(expect.arrayContaining(['PATH', ...own]));
      for (const name of Object.keys(build)) expect(run.stdout + run.stderr, `${shell} ${name}`).not.toContain(valueOf(name));
      // stderr counts what was left out, by kind (names never printed).
      const left = Object.keys(build).filter((name) => !names.includes(name));
      const platform = left.filter((name) => /^(SERVICE|COOLIFY)_/.test(name)).length;
      expect(run.stderr, shell).toBe(
        `env-scrub: --image-keep left out ${platform} platform build variable(s) (SERVICE_*, COOLIFY_*)\n` +
          `env-scrub: --image-keep left out ${left.length - platform} build variable(s) named as credentials (keys, passwords, secrets, tokens)\n`,
      );
      // That keep list with a service that keeps only REDIS_URL: the container starts without DATA_KEYS.
      const env = envOf(scrub({ DATA_KEYS: DIRTY.DATA_KEYS, REDIS_URL: 'redis://kv-not-real', NODE_ENV: 'production' }, PRINT_ENV, { service: 'REDIS_URL\n', image: run.stdout }, shell));
      delete env['SHLVL'];
      expect(Object.keys(env).sort(), shell).toEqual(['NODE_ENV', 'PATH', 'REDIS_URL']);
    }
  });
});

interface Stage {
  name: string;
  base: string;
  lines: string[];
}

/** The stages of a Dockerfile: continuation lines joined, comments and blanks dropped. */
function stagesOf(dockerfile: string): Stage[] {
  const text = readFileSync(join(DEPLOY, 'docker', dockerfile), 'utf8').replace(/\\\n/g, ' ');
  const stages: Stage[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const from = /^FROM\s+(\S+)(?:\s+AS\s+(\S+))?/i.exec(line);
    if (from) {
      stages.push({ base: from[1]!, name: from[2] ?? `#${stages.length}`, lines: [] });
      continue;
    }
    stages.at(-1)?.lines.push(line);
  }
  return stages;
}

/** Stage `target` and its ancestors, nearest first. */
function chainOf(stages: Stage[], target: string): Stage[] {
  const chain: Stage[] = [];
  let stage = stages.find((s) => s.name === target);
  while (stage) {
    chain.push(stage);
    const base = stage.base;
    stage = stages.find((s) => s.name === base);
  }
  return chain;
}

function instruction(chain: Stage[], name: string): string | undefined {
  for (const stage of chain) {
    const line = stage.lines.filter((l) => l.toUpperCase().startsWith(`${name} `)).at(-1);
    if (line) return line.slice(name.length + 1).trim();
  }
  return undefined;
}

function keepFile(service: string): string[] {
  return readFileSync(join(DEPLOY, 'env', `${service}.keep`), 'utf8')
    .split('\n')
    .map((line) => line.replace(/#.*/, '').trim())
    .filter((line) => line !== '')
    .sort();
}

const NODE_SERVICES = { api: ['/usr/local/bin/service-entrypoint'], worker: ['/usr/local/bin/service-entrypoint'], migrate: [] } as const;
const SU_EXEC = '/sbin/su-exec';
const CHROOT = '/usr/sbin/chroot';
const MASTER_KEYS = ['DATA_KEYS', 'DATA_KEY_ID', 'HASH_PEPPERS', 'HASH_PEPPER_KID', 'AUTH_JWT_PRIVATE_KEY', 'ORIGINS_SIGNING_KEY'];

describe('the node images start through env-scrub', () => {
  const stages = stagesOf('node.Dockerfile');

  it.each(Object.entries(NODE_SERVICES))('%s: env-scrub, then su-exec to node, then tini, as the ENTRYPOINT; the image\'s user is root', (service, rest) => {
    expect(composeServices()[service]?.build).toMatchObject({ dockerfile: 'deploy/docker/node.Dockerfile', target: service });
    expect(composeServices()[service]?.entrypoint).toBeUndefined();
    const entrypoint = JSON.parse(instruction(chainOf(stages, service), 'ENTRYPOINT') ?? 'null') as string[] | null;
    expect(entrypoint).toEqual([SCRUB_PATH, SU_EXEC, 'node', '/sbin/tini', '--', ...rest]);
    expect(instruction(chainOf(stages, service), 'USER')).toBe('root');
    expect(chainOf(stages, service).flatMap((stage) => stage.lines).filter((line) => /^USER\s/i.test(line))).toEqual(['USER root']);
  });

  it.each(Object.keys(NODE_SERVICES))('%s: the image copies its own keep file and the scrub, and snapshots its ENV names last', (service) => {
    const chain = chainOf(stages, service);
    const copies = chain.flatMap((stage) => stage.lines).filter((line) => /^COPY\s/i.test(line));
    expect(copies.filter((line) => line.endsWith(' /etc/env-scrub/service.keep'))).toEqual([`COPY --chmod=0644 deploy/env/${service}.keep /etc/env-scrub/service.keep`]);
    expect(copies).toContain(`COPY --chmod=0755 deploy/scripts/env-scrub.sh ${SCRUB_PATH}`);
    const own = chain[0]!.lines;
    const snapshot = own.findIndex((line) => line.startsWith(`RUN ${SCRUB_PATH} --image-keep `) && line.includes('> /etc/env-scrub/image.keep'));
    expect(snapshot).toBeGreaterThan(-1);
    expect(own.slice(snapshot).some((line) => /^(ENV|ARG)\s/i.test(line))).toBe(false);
  });

  it('the worker\'s health checks go through the scrub (they run with the container\'s full environment)', () => {
    const healthcheck = instruction(chainOf(stages, 'worker'), 'HEALTHCHECK') ?? '';
    expect(JSON.parse(healthcheck.replace(/^.*?\bCMD\s+/, ''))).toEqual([SCRUB_PATH, 'node', '/app/health.mjs']);
    expect(composeServices()['worker']?.healthcheck?.test).toEqual(['CMD', SCRUB_PATH, 'node', '/app/health.mjs']);
  });
});

describe('the keep files (deploy/env)', () => {
  it.each(Object.keys(composeServices()))('%s.keep lists exactly the service\'s compose environment names', (service) => {
    expect(keepFile(service)).toEqual(Object.keys(composeEnv(service)).sort());
  });

  it('kv-cache and kv-rt have the same list; kv-core adds only what kv-backup reads, and no other service keeps the passphrase or the off-site keys', () => {
    expect(keepFile('kv-rt')).toEqual(keepFile('kv-cache'));
    const backup = ['BACKUP_PASSPHRASE', 'BACKUP_S3_ACCESS_KEY_ID', 'BACKUP_S3_REGION', 'BACKUP_S3_SECRET_ACCESS_KEY'];
    const kvOnly = ['KV_BACKUP_S3_ACCESS_KEY_ID', 'KV_BACKUP_S3_REGION', 'KV_BACKUP_S3_SECRET_ACCESS_KEY', 'KV_BACKUP_S3_URL'];
    expect(keepFile('kv-core')).toEqual([...keepFile('kv-cache'), ...backup, ...kvOnly, 'REDIS_KEY_PREFIX'].sort());
    // pg-backup's own URL stays postgres's: kv-core uploads only to its own.
    expect(keepFile('kv-core')).not.toContain('BACKUP_S3_URL');
    for (const service of Object.keys(composeServices())) {
      const held = keepFile(service).filter((name) => [...backup, ...kvOnly, 'BACKUP_S3_URL'].includes(name));
      if (service === 'postgres') expect(held).toEqual([...backup, 'BACKUP_S3_URL'].sort());
      else if (service === 'kv-core') expect(held).toEqual([...backup, ...kvOnly].sort());
      else expect(held, service).toEqual([]);
    }
  });

  it('each belongs to a compose service', () => {
    const services = Object.keys(composeServices());
    for (const file of readdirSync(join(DEPLOY, 'env'))) {
      expect(file).toMatch(/\.keep$/);
      expect(services).toContain(file.replace(/\.keep$/, ''));
    }
  });

  it('only the api keeps the master keys; PROVIDER_KEYS, the S3 secret and the alert channels\' secrets only api and worker; no raw Coolify secret is kept', () => {
    const apiAndWorker = ['PROVIDER_KEYS', 'S3_SECRET_ACCESS_KEY', 'ALERT_TELEGRAM_BOT_TOKEN', 'ALERT_WEBHOOK_URL'];
    expect(keepFile('api')).toEqual(expect.arrayContaining([...MASTER_KEYS, ...apiAndWorker]));
    expect(keepFile('worker')).toEqual(expect.arrayContaining(apiAndWorker));
    for (const service of Object.keys(composeServices())) {
      if (service !== 'api') expect(keepFile(service).filter((name) => MASTER_KEYS.includes(name)), service).toEqual([]);
      if (service !== 'api' && service !== 'worker') {
        expect(keepFile(service).filter((name) => apiAndWorker.includes(name)), service).toEqual([]);
      }
      expect(keepFile(service).filter((name) => /^SERVICE_(PASSWORD|USER)_/.test(name)), service).toEqual([]);
    }
  });
});

const NGINX_CMD = ['nginx', '-g', 'daemon off;'];

/** su-exec to `user` (alpine images). */
const suExec = (user: string): string[] => [SU_EXEC, user];
/** The nginx images give the container's stdout and stderr (nginx's logs) to nginx's user first, as root. */
const STDIO_OWNER = '/usr/local/bin/stdio-owner';
const stdioTo = (user: string): string[] => [STDIO_OWNER, user];
/** coreutils' chroot to the same root as `uid:gid` (the MinIO and mc images, which have no su-exec). */
const chrootTo = (owner: string): string[] => [CHROOT, `--userspec=${owner}`, '--skip-chdir', '/'];

/**
 * Every service of the stack: its image, the keep file it copies and how it starts. `runsAs` is the user its
 * ENTRYPOINT switches to after the scrub (null: the base image's entrypoint switches itself).
 */
const IMAGES: Record<string, { dockerfile: string; target?: string; keep: string; entrypoint: string[]; cmd?: string[]; runsAs: string | null }> = {
  postgres: { dockerfile: 'postgres.Dockerfile', keep: 'postgres', entrypoint: [SCRUB_PATH, 'pg-start'], cmd: ['postgres'], runsAs: null },
  pgbouncer: { dockerfile: 'pgbouncer.Dockerfile', keep: 'pgbouncer', entrypoint: [SCRUB_PATH, ...suExec('postgres'), '/usr/local/bin/pgbouncer-entrypoint'], cmd: [], runsAs: 'postgres' },
  'kv-core': { dockerfile: 'valkey.Dockerfile', target: 'kv-core', keep: 'kv-core', entrypoint: [SCRUB_PATH, ...suExec('valkey'), 'tini', '--', '/usr/local/bin/kv-start'], cmd: [], runsAs: 'valkey' },
  'kv-cache': { dockerfile: 'valkey.Dockerfile', target: 'kv-cache', keep: 'kv-cache', entrypoint: [SCRUB_PATH, ...suExec('valkey'), 'tini', '--', '/usr/local/bin/kv-start'], cmd: [], runsAs: 'valkey' },
  'kv-rt': { dockerfile: 'valkey.Dockerfile', target: 'kv-rt', keep: 'kv-rt', entrypoint: [SCRUB_PATH, ...suExec('valkey'), 'tini', '--', '/usr/local/bin/kv-start'], cmd: [], runsAs: 'valkey' },
  minio: {
    dockerfile: 'minio.Dockerfile',
    keep: 'minio',
    entrypoint: [SCRUB_PATH, '/usr/local/bin/storage-data-owner', '1000:1000', '/data', ...chrootTo('1000:1000'), '/usr/bin/docker-entrypoint.sh'],
    cmd: ['minio'],
    runsAs: '1000:1000',
  },
  'minio-init': { dockerfile: 'storage-init.Dockerfile', keep: 'minio-init', entrypoint: [SCRUB_PATH, ...chrootTo('65534:65534'), '/bin/sh', '/usr/local/bin/storage-bootstrap'], runsAs: '65534:65534' },
  media: { dockerfile: 'media.Dockerfile', keep: 'media', entrypoint: [SCRUB_PATH, ...stdioTo('nginx'), ...suExec('nginx'), '/docker-entrypoint.sh'], cmd: NGINX_CMD, runsAs: 'nginx' },
  migrate: { dockerfile: 'node.Dockerfile', target: 'migrate', keep: 'migrate', entrypoint: [SCRUB_PATH, ...suExec('node'), '/sbin/tini', '--'], runsAs: 'node' },
  api: { dockerfile: 'node.Dockerfile', target: 'api', keep: 'api', entrypoint: [SCRUB_PATH, ...suExec('node'), '/sbin/tini', '--', '/usr/local/bin/service-entrypoint'], runsAs: 'node' },
  worker: { dockerfile: 'node.Dockerfile', target: 'worker', keep: 'worker', entrypoint: [SCRUB_PATH, ...suExec('node'), '/sbin/tini', '--', '/usr/local/bin/service-entrypoint'], runsAs: 'node' },
  centrifugo: { dockerfile: 'centrifugo.Dockerfile', keep: 'centrifugo', entrypoint: [SCRUB_PATH, ...suExec('centrifugo'), '/usr/local/bin/centrifugo-start'], cmd: [], runsAs: 'centrifugo' },
  livekit: { dockerfile: 'livekit.Dockerfile', keep: 'livekit', entrypoint: [SCRUB_PATH, ...suExec('65534:65534'), '/usr/local/bin/livekit-start'], cmd: [], runsAs: '65534:65534' },
  admin: { dockerfile: 'static.Dockerfile', target: 'admin', keep: 'admin', entrypoint: [SCRUB_PATH, ...stdioTo('nginx'), ...suExec('nginx'), '/docker-entrypoint.sh'], cmd: NGINX_CMD, runsAs: 'nginx' },
  web: { dockerfile: 'static.Dockerfile', target: 'web', keep: 'web', entrypoint: [SCRUB_PATH, ...stdioTo('nginx'), ...suExec('nginx'), '/docker-entrypoint.sh'], cmd: NGINX_CMD, runsAs: 'nginx' },
};

function imageChain(service: string): Stage[] {
  const image = IMAGES[service]!;
  const stages = stagesOf(image.dockerfile);
  return chainOf(stages, image.target ?? stages.at(-1)!.name);
}

describe('every image of the stack starts through env-scrub', () => {
  it('the table covers every compose service (a new service needs its row)', () => {
    expect(Object.keys(composeServices()).sort()).toEqual(Object.keys(IMAGES).sort());
  });

  it.each(Object.keys(IMAGES))('%s: built from the repository, env-scrub first in its ENTRYPOINT, no compose override', (service) => {
    const image = IMAGES[service]!;
    const compose = composeServices()[service]!;
    expect(compose.build).toMatchObject({ context: '.', dockerfile: `deploy/docker/${image.dockerfile}`, ...(image.target ? { target: image.target } : {}) });
    expect((compose as { image?: string }).image).toBeUndefined();
    expect(compose.entrypoint).toBeUndefined();
    const chain = imageChain(service);
    expect(JSON.parse(instruction(chain, 'ENTRYPOINT') ?? 'null')).toEqual(image.entrypoint);
    // A new ENTRYPOINT clears the base image's CMD: the images that need one give it again.
    if (image.cmd) expect(JSON.parse(chain[0]!.lines.filter((l) => l.startsWith('CMD ')).at(-1)?.slice(4) ?? 'null')).toEqual(image.cmd);
  });

  it.each(Object.keys(IMAGES))('%s: docker exec and health checks run as root (the image\'s USER), the service as a user of its own after the scrub', (service) => {
    const image = IMAGES[service]!;
    const chain = imageChain(service);
    // Set in the file: a base image may set another user (nginx 101, pgbouncer postgres, centrifugo). A compose user
    // would set the service's user and the probes' at once.
    expect(instruction(chain, 'USER')).toBe('root');
    expect((composeServices()[service] as { user?: string }).user).toBeUndefined();
    const entrypoint = JSON.parse(instruction(chain, 'ENTRYPOINT') ?? 'null') as string[];
    const at = entrypoint.findIndex((word) => word === SU_EXEC || word === CHROOT);
    if (image.runsAs === null) {
      expect(at).toBe(-1);
      return;
    }
    expect(at).toBeGreaterThan(0);
    const switchedTo = entrypoint[at] === SU_EXEC ? entrypoint[at + 1]! : entrypoint[at + 1]!.replace(/^--userspec=/, '');
    expect(switchedTo).toBe(image.runsAs);
    expect(switchedTo.split(':')[0]).not.toMatch(/^(root|0)$/);
    // The su-exec images install it; the chroot images use coreutils' own.
    if (entrypoint[at] === SU_EXEC) expect(chain.flatMap((stage) => stage.lines).some((line) => /^RUN apk add --no-cache .*\bsu-exec\b/.test(line))).toBe(true);
  });

  it('postgres switches to its server user in the base image\'s entrypoint, which pg-start runs as a child', () => {
    const start = readFileSync(join(DEPLOY, 'postgres/start.sh'), 'utf8');
    expect(start).toMatch(/^docker-entrypoint\.sh "\$@" &$/m);
  });

  it.each(Object.keys(IMAGES))('%s: the image copies the scrub and its keep file, and snapshots its ENV names after the last ENV', (service) => {
    const image = IMAGES[service]!;
    const chain = imageChain(service);
    const copies = chain.flatMap((stage) => stage.lines).filter((line) => /^COPY\s/i.test(line));
    expect(copies.filter((line) => line.endsWith(' /etc/env-scrub/service.keep'))).toEqual([`COPY --chmod=0644 deploy/env/${image.keep}.keep /etc/env-scrub/service.keep`]);
    expect(copies).toContain(`COPY --chmod=0755 deploy/scripts/env-scrub.sh ${SCRUB_PATH}`);
    const own = chain[0]!.lines;
    const snapshot = own.findIndex((line) => /^RUN\s/.test(line) && line.includes(`${SCRUB_PATH} --image-keep > /etc/env-scrub/image.keep`));
    expect(snapshot).toBeGreaterThan(-1);
    expect(own.slice(snapshot).some((line) => /^(ENV|ARG)\s/i.test(line))).toBe(false);
  });

  it.each([...new Set(Object.values(IMAGES).map((image) => image.dockerfile))])('%s: its build context lets the scrub and the keep files in', (dockerfile) => {
    const ignore = readFileSync(join(DEPLOY, 'docker', `${dockerfile}.dockerignore`), 'utf8').split('\n').map((line) => line.trim());
    const images = Object.values(IMAGES).filter((image) => image.dockerfile === dockerfile);
    const keeps = images.map((image) => image.keep);
    if (ignore[0] === '*') {
      expect(ignore).toContain('!deploy/scripts/env-scrub.sh');
      if (images.some((image) => image.entrypoint.includes(STDIO_OWNER))) expect(ignore).toContain('!deploy/scripts/stdio-owner.sh');
      for (const keep of keeps) expect(ignore).toContain(`!deploy/env/${keep}.keep`);
    } else {
      expect(ignore.filter((line) => /^\/?deploy\/?(\*|$)|^\/?deploy\/(env|scripts)/.test(line))).toEqual([]);
    }
  });

  it.each(Object.keys(IMAGES))('%s: its health checks (compose\'s and the image\'s) run through the scrub', (service) => {
    const test = composeServices()[service]?.healthcheck?.test;
    if (test !== undefined) expect(Array.isArray(test) ? test.slice(0, 2) : test).toEqual(['CMD', SCRUB_PATH]);
    const healthcheck = instruction(imageChain(service), 'HEALTHCHECK');
    if (healthcheck !== undefined) expect((JSON.parse(healthcheck.replace(/^.*?\bCMD\s+/, '')) as string[])[0]).toBe(SCRUB_PATH);
  });

  it('the shell health checks keep their commands, now behind the scrub', () => {
    const shell = (service: string) => composeServices()[service]?.healthcheck?.test;
    expect(shell('postgres')).toEqual(['CMD', SCRUB_PATH, 'sh', '-c', 'test -f /tmp/pg-roles.ok && pg_isready -q -h 127.0.0.1 -U postgres -d app']);
    expect(shell('pgbouncer')).toEqual(['CMD', SCRUB_PATH, 'pg_isready', '-q', '-h', '127.0.0.1', '-p', '6432', '-U', 'app_api', '-d', 'app']);
    for (const kv of ['kv-core', 'kv-cache', 'kv-rt']) {
      expect(shell(kv)).toEqual(['CMD', SCRUB_PATH, 'sh', '-c', 'REDISCLI_AUTH="$$KV_PASSWORD" valkey-cli -p 6379 ping | grep -q PONG']);
    }
    expect(shell('worker')).toEqual(['CMD', SCRUB_PATH, 'node', '/app/health.mjs']);
  });
});

describe('stdio-owner (the nginx images\' start step, as root, before nginx switches to its own user)', () => {
  const STDIO = join(DEPLOY, 'scripts/stdio-owner.sh');

  it('the nginx images ship it', () => {
    for (const dockerfile of ['media.Dockerfile', 'static.Dockerfile']) {
      const text = readFileSync(join(DEPLOY, 'docker', dockerfile), 'utf8');
      expect(text.match(/^COPY --chmod=0755 deploy\/scripts\/stdio-owner\.sh \/usr\/local\/bin\/stdio-owner$/gm), dockerfile).toHaveLength(dockerfile === 'static.Dockerfile' ? 2 : 1);
    }
  });

  it('refuses root or a missing command (exit 64) and runs nothing', () => {
    const marker = join(work, 'stdio-refused-ran');
    for (const args of [['root', 'touch', marker], ['0', 'touch', marker], ['root:root', 'touch', marker], ['nobody']]) {
      const run = spawnSync('sh', [STDIO, ...args], { encoding: 'utf8' });
      expect(run.status, args.join(' ')).toBe(64);
      expect(run.stderr).toMatch(/^stdio-owner: /);
    }
    expect(existsSync(marker)).toBe(false);
  });

  it.skipIf(process.getuid?.() !== 0)('gives the stdout and stderr pipes to the user, then runs the command in its place', () => {
    // A shell pipe, as a container's stdio is (node's own stdio are sockets, which are left as they are).
    const inner = 'stat -L -c %u /proc/self/fd/1 /proc/self/fd/2; echo "parent $PPID"';
    const run = spawnSync('sh', ['-c', `sh '${STDIO}' 65534 sh -c '${inner}' 2>&1 | cat; echo "outer $$"`], { encoding: 'utf8' });
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    const [out, err, parent, outer] = run.stdout.trim().split('\n');
    expect([out, err]).toEqual(['65534', '65534']);
    // exec, not a child: the command's parent is the shell that started stdio-owner.
    expect(parent!.replace('parent ', 'outer ')).toBe(outer);
    // A socket (node's own stdio here) is not a pipe: left to its owner.
    const socket = spawnSync('sh', [STDIO, '65534', 'stat', '-L', '-c', '%u', '/proc/self/fd/1'], { encoding: 'utf8' });
    expect(socket.stdout.trim()).toBe('0');
  });
});

describe('storage-data-owner (MinIO\'s start step, as root, before the server switches to its own user)', () => {
  const OWNER = join(DEPLOY, 'storage/data-owner.sh');
  const asRoot = process.getuid?.() === 0;

  it('the MinIO image ships it, owns /data for its server user, and its build context lets the script in', () => {
    const dockerfile = readFileSync(join(DEPLOY, 'docker/minio.Dockerfile'), 'utf8');
    expect(dockerfile).toContain('COPY --chmod=0755 deploy/storage/data-owner.sh /usr/local/bin/storage-data-owner');
    expect(dockerfile).toMatch(/^RUN install -d -o 1000 -g 1000 -m 0755 \/data /m);
    expect(readFileSync(join(DEPLOY, 'docker/minio.Dockerfile.dockerignore'), 'utf8').split('\n')).toContain('!deploy/storage/data-owner.sh');
  });

  it('refuses root or an owner that is not UID:GID (exit 64), and runs nothing', () => {
    const marker = join(work, 'owner-refused-ran');
    for (const owner of ['0:0', '0:1000', '00:1000', 'root:root', '1000', ':1000', '1000:', '1:2:3', '10a0:1000']) {
      const run = spawnSync('sh', [OWNER, owner, work, 'touch', marker], { encoding: 'utf8' });
      expect(run.status, owner).toBe(64);
      expect(run.stderr, owner).toMatch(/^storage-data-owner: /);
    }
    expect(spawnSync('sh', [OWNER, '1000:1000', join(work, 'no-such-dir'), 'touch', marker]).status).toBe(64);
    expect(existsSync(marker)).toBe(false);
  });

  it.skipIf(!asRoot)('gives a tree a root server wrote to the owner, links themselves only, then runs the command; a directory the owner has is not walked again', () => {
    const dir = mkdtempSync(join(work, 'data-'));
    const target = join(work, 'link-target');
    writeFileSync(target, 'outside');
    mkdirSync(join(dir, 'bucket', '.minio.sys'), { recursive: true });
    for (const name of ['bucket/object', 'bucket/.minio.sys/meta', '.hidden', '..odd']) writeFileSync(join(dir, name), 'x');
    symlinkSync(target, join(dir, 'link'));
    const run = spawnSync('sh', [OWNER, '1000:1000', dir, 'sh', '-c', 'echo "ran as $(id -u)"'], { encoding: 'utf8' });
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(`storage-data-owner: ${dir} now belongs to 1000:1000`);
    expect(run.stdout).toContain('ran as 0');
    for (const name of ['', 'bucket', 'bucket/object', 'bucket/.minio.sys', 'bucket/.minio.sys/meta', '.hidden', '..odd', 'link']) {
      const stat = lstatSync(join(dir, name));
      expect([stat.uid, stat.gid], name).toEqual([1000, 1000]);
    }
    expect(lstatSync(target).uid).toBe(0);

    writeFileSync(join(dir, 'later'), 'x');
    const again = spawnSync('sh', [OWNER, '1000:1000', dir, 'true'], { encoding: 'utf8' });
    expect(again.status).toBe(0);
    expect(again.stdout).toBe('');
    expect(lstatSync(join(dir, 'later')).uid).toBe(0);
  });
});

describe('scripts run with docker exec pass through the scrub themselves', () => {
  /** A psql stand-in that records the environment it ran with (a fixed path: no variable survives to name one). */
  function stubPsql(): { bin: string; out: string } {
    const bin = join(work, `psql-${++runs}`);
    mkdirSync(bin);
    const out = join(bin, 'env.log');
    writeFileSync(join(bin, 'psql'), `#!/bin/sh
cat > /dev/null
{ env; echo ---; } >> '${out}'
`);
    chmodSync(join(bin, 'psql'), 0o755);
    return { bin, out };
  }

  it('pg-roles keeps the postgres service\'s names only, whatever docker exec hands it', () => {
    const { bin, out } = stubPsql();
    const keep = join(work, `keep-${++runs}`);
    mkdirSync(keep);
    writeFileSync(join(keep, 'service.keep'), readFileSync(join(DEPLOY, 'env/postgres.keep')));
    writeFileSync(join(keep, 'image.keep'), '');
    const run = spawnSync('bash', [join(DEPLOY, 'postgres/roles.sh')], {
      env: {
        PATH: `${bin}:${process.env['PATH'] ?? '/usr/bin:/bin'}`,
        ENV_SCRUB_DIR: keep,
        PG_OWNER_PASSWORD: 'owner-password-not-real-0123',
        PG_API_PASSWORD: 'api-password-not-real-01234',
        PG_WORKER_PASSWORD: 'worker-password-not-real-01',
        ...DIRTY,
      },
      encoding: 'utf8',
    });
    expect(run.stderr).toContain('pg-roles: roles, database app and extensions');
    expect(run.status).toBe(0);
    const envs = readFileSync(out, 'utf8').split('---\n').filter((e) => e.trim() !== '');
    expect(envs.length).toBeGreaterThanOrEqual(3);
    for (const env of envs) {
      expect(env).toMatch(/^PG_OWNER_PASSWORD=/m);
      expect(env).not.toMatch(/^(DATA_KEYS|HASH_PEPPERS|PROVIDER_KEYS|KEEP_ME|SERVICE_PASSWORD_PGOWNER)=/m);
    }
  });

  it('pg-backup, pg-restore-drill, pg-roles, pg-backup-prune and kv-backup re-run themselves through the image\'s scrub, marked by an argument', () => {
    for (const script of ['postgres/backup.sh', 'postgres/restore-drill.sh', 'postgres/roles.sh', 'postgres/backup-prune.sh', 'valkey/kv-backup.sh']) {
      const text = readFileSync(join(DEPLOY, script), 'utf8');
      expect(text, script).toContain('if [ "${1:-}" != --scrubbed ]; then');
      expect(text, script).toContain('scrub=/usr/local/bin/env-scrub');
      expect(text, script).toContain('exec /bin/sh "$scrub" "$BASH" "$0" --scrubbed "$@"');
    }
  });
});
