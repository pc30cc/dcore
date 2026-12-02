import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EX_CONFIG, MASTER_KEY_VARIABLES, refuseMasterKeys, type EnvGuardOutput } from '../src/envGuard.js';

/**
 * The worker never runs with the API's master keys: its image's start step
 * removes them, and the process itself refuses them in production (exit 78)
 * before it reads anything else. Outside production (a local .env shared with
 * the API) it deletes them and warns.
 */

const VALUE = 'master-key-value-not-real-6c1f';

class Exited extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}

function recorder(): { error: string[]; warn: string[]; output: EnvGuardOutput } {
  const error: string[] = [];
  const warn: string[] = [];
  return {
    error,
    warn,
    output: {
      error: (line) => error.push(line),
      warn: (line) => warn.push(line),
      exit: (code) => {
        throw new Exited(code);
      },
    },
  };
}

function exitOf(run: () => void): number | null {
  try {
    run();
  } catch (error) {
    if (error instanceof Exited) return error.code;
    throw error;
  }
  return null;
}

describe('refuseMasterKeys', () => {
  it('stops a production worker that holds DATA_KEYS: exit 78 and one line naming the variable, never its value', () => {
    const io = recorder();
    const env: NodeJS.ProcessEnv = { NODE_ENV: 'production', DATA_KEYS: `{"1":"${VALUE}"}`, PROVIDER_KEYS: '{"1":"provider"}' };
    expect(exitOf(() => refuseMasterKeys(env, io.output))).toBe(78);
    expect(EX_CONFIG).toBe(78);
    expect(io.error).toHaveLength(1);
    expect(io.error[0]).toContain('DATA_KEYS');
    expect(io.error[0]).not.toContain(VALUE);
    expect(io.error[0]).not.toContain('PROVIDER_KEYS');
    expect(io.warn).toEqual([]);
  });

  it.each(MASTER_KEY_VARIABLES)('refuses %s in production', (name) => {
    const io = recorder();
    expect(exitOf(() => refuseMasterKeys({ NODE_ENV: 'production', [name]: VALUE }, io.output))).toBe(78);
    expect(io.error.join('\n')).toContain(name);
    expect(io.error.join('\n')).not.toContain(VALUE);
  });

  it('names every master key present in one line, an empty one included', () => {
    const io = recorder();
    expect(exitOf(() => refuseMasterKeys({ NODE_ENV: 'production', HASH_PEPPERS: VALUE, AUTH_JWT_PRIVATE_KEY: VALUE, DATA_KEY_ID: '' }, io.output))).toBe(78);
    expect(io.error).toHaveLength(1);
    for (const name of ['HASH_PEPPERS', 'AUTH_JWT_PRIVATE_KEY', 'DATA_KEY_ID']) expect(io.error[0]).toContain(name);
  });

  it('lets a production worker without them start, its own keys untouched', () => {
    const io = recorder();
    const env: NodeJS.ProcessEnv = { NODE_ENV: 'production', PROVIDER_KEYS: '{"1":"provider"}', PROVIDER_KEY_ID: '1', REDIS_URL: 'redis://kv-core:6379/0' };
    const before = { ...env };
    expect(exitOf(() => refuseMasterKeys(env, io.output))).toBeNull();
    expect(env).toEqual(before);
    expect([...io.error, ...io.warn]).toEqual([]);
  });

  it.each([['development'], ['test'], [undefined]])('outside production (NODE_ENV %s) deletes them and warns, naming them without values', (nodeEnv) => {
    const io = recorder();
    const env: NodeJS.ProcessEnv = { DATA_KEYS: VALUE, ORIGINS_SIGNING_KEY: VALUE, PROVIDER_KEYS: '{"1":"provider"}' };
    if (nodeEnv !== undefined) env['NODE_ENV'] = nodeEnv;
    expect(exitOf(() => refuseMasterKeys(env, io.output))).toBeNull();
    expect(env['DATA_KEYS']).toBeUndefined();
    expect(env['ORIGINS_SIGNING_KEY']).toBeUndefined();
    expect('DATA_KEYS' in env).toBe(false);
    expect(env['PROVIDER_KEYS']).toBe('{"1":"provider"}');
    expect(io.error).toEqual([]);
    expect(io.warn).toHaveLength(1);
    expect(io.warn[0]).toContain('DATA_KEYS');
    expect(io.warn[0]).toContain('ORIGINS_SIGNING_KEY');
    expect(io.warn[0]).not.toContain(VALUE);
  });
});

describe('the worker process', () => {
  const app = fileURLToPath(new URL('..', import.meta.url));

  it('calls the guard first in main()', () => {
    const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    const body = source.slice(source.indexOf('async function main(): Promise<void> {'));
    const firstStatement = body
      .split('\n')
      .slice(1)
      .map((line) => line.trim())
      .find((line) => line !== '' && !line.startsWith('//'));
    expect(firstStatement).toBe('refuseMasterKeys();');
  });

  it('started in production with DATA_KEYS, exits 78 with the guard\'s line before reading its configuration', () => {
    const run = spawnSync(fileURLToPath(new URL('../node_modules/.bin/tsx', import.meta.url)), ['--conditions=@app/source', 'src/main.ts'], {
      cwd: app,
      env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', NODE_ENV: 'production', DATA_KEYS: `{"1":"${VALUE}"}` },
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(run.status, run.stderr).toBe(78);
    expect(run.stderr).toContain('worker: refusing to start');
    expect(run.stderr).toContain('DATA_KEYS');
    expect(run.stderr).not.toContain(VALUE);
    // The configuration (which would also stop with 78) was never read.
    expect(run.stderr).not.toContain('Invalid configuration');
  }, 60_000);
});
