import { STARTER_FIELDS, STARTER_PROMPTS, STARTER_TERMS } from '@app/shared';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migratedDatabase, row, rows, type TestDatabase } from './accountSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The starter lists from the command line (`starter:load`): a new service
 * gets what a profile asks and the banned terms, as the panel's two buttons
 * add them, each with the system's audit row; run again, nothing is added
 * and nothing is recorded.
 */

const API_DIR = fileURLToPath(new URL('..', import.meta.url));
const TSX = fileURLToPath(new URL('../node_modules/.bin/tsx', import.meta.url));

describe.skipIf(!hasInfrastructure)('the starter lists (starter:load)', () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await migratedDatabase();
  }, 60_000);
  afterAll(async () => {
    await db?.drop();
  });

  const run = (env: Record<string, string>, ...args: string[]) =>
    spawnSync(TSX, ['--conditions=@app/source', 'src/scripts/starter-load.ts', ...args], { cwd: API_DIR, env: { PATH: process.env['PATH'] ?? '', ...env }, encoding: 'utf8', timeout: 60_000 });
  const audit = () => rows<{ admin_id: number | null; action: string; detail: unknown }>(db, `SELECT admin_id, action, detail FROM audit_log WHERE action LIKE '%starter_load' ORDER BY action`);

  it('adds both lists once, by the system, and says what it did', async () => {
    const first = run({ DATABASE_URL: db.url });
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toContain(`Fields: ${STARTER_FIELDS.length} added, 0 left out\n`);
    expect(first.stdout).toContain(`Questions: ${STARTER_PROMPTS.length} added, 0 left out\n`);
    expect(first.stdout).toContain(`Banned terms: ${STARTER_TERMS.length} added, 0 there already\n`);
    expect(first.stdout).toContain('Restart the API');
    expect(await rows<{ key: string }>(db, 'SELECT key FROM profile_field_defs WHERE is_active ORDER BY sort')).toEqual(STARTER_FIELDS.map(({ key }) => ({ key })));
    expect(await row(db, 'SELECT count(id)::int AS n FROM prompt_defs')).toEqual({ n: STARTER_PROMPTS.length });
    expect(await row(db, 'SELECT count(DISTINCT (term, match_kind, locale))::int AS n FROM banned_terms WHERE is_active')).toEqual({ n: STARTER_TERMS.length });
    const recorded = [
      { admin_id: null, action: 'content.starter_load', detail: { fields: STARTER_FIELDS.length, prompts: STARTER_PROMPTS.length, skipped: { fields: 0, prompts: 0 } } },
      { admin_id: null, action: 'safety.terms_starter_load', detail: { added: STARTER_TERMS.length, skipped: 0 } },
    ];
    expect(await audit()).toEqual(recorded);

    const again = run({ DATABASE_URL: db.url });
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toContain(`Fields: 0 added, ${STARTER_FIELDS.length} left out`);
    expect(again.stdout).toContain(`Banned terms: 0 added, ${STARTER_TERMS.length} there already\n`);
    expect(again.stdout).not.toContain('Restart the API');
    expect(await audit()).toEqual(recorded);
  });

  it('says what it needs', () => {
    const lost = run({});
    expect(lost.status).toBe(64);
    expect(lost.stderr).toContain('starter-load: environment: DATABASE_URL');
    expect(run({ DATABASE_URL: db.url }, '--fields').stderr).toContain('it takes no arguments');
  });
});
