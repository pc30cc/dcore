import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  adminBannedTermList,
  adminBannedTermStarterLoad,
  adminCreateBannedTerm,
  adminDeleteBannedTerm,
  adminUpdateBannedTerm,
  configSnapshot,
  createPool,
  runMigrations,
  withTransaction,
  type BannedTermInput,
  type MigrationLog,
  type Pool,
} from '../src/index.js';
import { createTempDatabase, hasDatabase, requireSetup, type TempDatabase } from './support.js';

/**
 * Migration 0085 on a database at 0084 with banned terms in it: the dry run
 * changes nothing; the real run gives a word room for a row per severity,
 * each with its places, and keeps the rows there; the file run again changes
 * nothing. Then what must never happen: a word with two severities in one
 * place. And the queries that write a word with all its rows at once.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const FILE = '0085_content_rules.sql';
const quiet: MigrationLog = { info: () => undefined, warn: () => undefined };

/** The bits of banned_terms.scope. */
const NAME = 1;
const ABOUT = 2;
const PROMPTS = 4;
const MESSAGES = 8;
const JOB = 16;

describe.skipIf(!hasDatabase)('migration 0085: the content rules', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let pool: Pool;
  let ready = false;
  const dir = mkdtempSync(join(tmpdir(), 'mig-0085-'));

  async function value<T>(text: string, values: unknown[] = []): Promise<T> {
    const { rows } = await client.query(text, values);
    if (rows[0] === undefined) throw new Error(`no row: ${text}`);
    return Object.values(rows[0] as Record<string, T>)[0] as T;
  }

  async function refused(text: string, values: unknown[] = []): Promise<string | undefined> {
    try {
      await client.query(text, values);
      return undefined;
    } catch (error) {
      return (error as { constraint?: string }).constraint ?? (error as Error).message;
    }
  }

  const termRows = async () =>
    (await client.query<{ id: number; term: string; severity: number; scope: number; locale: string | null; is_active: boolean }>(`SELECT id, term, severity, scope, locale, is_active FROM banned_terms ORDER BY id`)).rows;
  /** The key's columns, and the unique indexes that hold a word to one severity a place. */
  const keys = () =>
    value<string[]>(
      `SELECT array_agg(indexname || ': ' || regexp_replace(indexdef, '^.* USING btree ', '') ORDER BY indexname) FROM pg_indexes WHERE tablename = 'banned_terms' AND indexname <> 'banned_terms_pkey'`,
    );
  const oids = () => value<string[]>(`SELECT array_agg(indexrelid::text ORDER BY indexrelid) FROM pg_index WHERE indrelid = 'banned_terms'::regclass`);

  const write = <T>(run: (tx: Parameters<Parameters<typeof withTransaction>[1]>[0]) => Promise<T>) => withTransaction(pool, run);
  const word = (term: string, rules: BannedTermInput['rules'], more: Partial<BannedTermInput> = {}): BannedTermInput & { adminId: null } => ({
    term,
    matchKind: 2,
    locale: 'fa',
    active: true,
    rules,
    adminId: null,
    ...more,
  });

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
    await client.query(
      `INSERT INTO banned_terms (term, match_kind, severity, scope, locale, is_active)
       VALUES ('scam', 1, 2, 14, 'en', true), ('scam', 1, 3, 31, NULL, true), ('rude', 2, 1, 8, NULL, false)`,
    );
    pool = createPool({ connectionString: db.url, applicationName: 'db-test', max: 2 });
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
    rmSync(dir, { recursive: true, force: true });
  });

  it('dry-runs without a change, gives a word a row per severity, keeps the rows there, and runs again without effect', async (ctx) => {
    if (!ready) ctx.skip();
    const before = await termRows();
    expect(await keys()).toEqual(['banned_terms_key: (term, match_kind, locale) NULLS NOT DISTINCT']);
    copyFileSync(join(MIGRATIONS, FILE), join(dir, FILE));
    const dry = await runMigrations({ connectionString: db.url, directory: dir, log: quiet, dryRun: true });
    expect(dry.applied.map((f) => f.name)).toEqual([FILE]);
    expect(await keys()).toHaveLength(1);

    const up = await runMigrations({ connectionString: db.url, directory: dir, log: quiet });
    expect(up.applied.map((f) => f.name)).toEqual([FILE]);
    expect(await keys()).toEqual([
      'banned_terms_about_key: (term, match_kind, locale) NULLS NOT DISTINCT WHERE (((scope)::integer & 2) <> 0)',
      'banned_terms_job_key: (term, match_kind, locale) NULLS NOT DISTINCT WHERE (((scope)::integer & 16) <> 0)',
      'banned_terms_key: (term, match_kind, locale, scope) NULLS NOT DISTINCT',
      'banned_terms_messages_key: (term, match_kind, locale) NULLS NOT DISTINCT WHERE (((scope)::integer & 8) <> 0)',
      'banned_terms_name_key: (term, match_kind, locale) NULLS NOT DISTINCT WHERE (((scope)::integer & 1) <> 0)',
      'banned_terms_prompts_key: (term, match_kind, locale) NULLS NOT DISTINCT WHERE (((scope)::integer & 4) <> 0)',
    ]);
    expect(await termRows()).toEqual(before);

    // The file by itself again: the same indexes, the same rows.
    const indexes = await oids();
    await client.query(readFileSync(join(MIGRATIONS, FILE), 'utf8'));
    expect(await oids()).toEqual(indexes);
    expect(await termRows()).toEqual(before);
  });

  it('never lets a word have two severities in one place, in any pair of overlapping scopes', async (ctx) => {
    if (!ready) ctx.skip();
    const add = (scope: number, severity = 1, more: { term?: string; match?: number; locale?: string | null } = {}) =>
      refused(`INSERT INTO banned_terms (term, match_kind, severity, scope, locale) VALUES ($1, $2, $3, $4, $5)`, [more.term ?? 'overlap', more.match ?? 1, severity, scope, more.locale ?? null]);
    expect(await add(NAME | ABOUT | PROMPTS | JOB, 3)).toBeUndefined();
    // Another severity in the place that is left: the second row of the word.
    expect(await add(MESSAGES, 1)).toBeUndefined();
    for (let scope = 1; scope <= 31; scope += 1) expect(await add(scope, 2), `scope ${scope}`).toMatch(/^banned_terms_/);
    // Another match, another language, or none against one: other words.
    expect(await add(31, 2, { match: 2 })).toBeUndefined();
    expect(await add(31, 2, { locale: 'fa' })).toBeUndefined();
    // Every bit has its index: each place alone, twice.
    for (const place of [NAME, ABOUT, PROMPTS, MESSAGES, JOB]) {
      const term = `place${place}`;
      expect(await add(place, 1, { term })).toBeUndefined();
      expect(await add(31, 3, { term }), `place ${place}`).toMatch(/^banned_terms_\w+_key$/);
    }
    // A row moved into a place its word already has is refused too.
    expect(await refused(`UPDATE banned_terms SET scope = 9 WHERE term = 'overlap' AND match_kind = 1 AND locale IS NULL AND severity = 1`)).toBe('banned_terms_name_key');
    await client.query(`DELETE FROM banned_terms WHERE term LIKE 'overlap' OR term LIKE 'place%'`);
  });

  it('still takes the words of an API that predates it: one row a word, a repeat skipped, an overlap refused', async (ctx) => {
    if (!ready) ctx.skip();
    const old = (scope: number) =>
      client.query(`INSERT INTO banned_terms (term, match_kind, severity, scope, locale) VALUES ('oldpath', 1, 2, $1, 'en') ON CONFLICT ON CONSTRAINT banned_terms_key DO NOTHING`, [scope]);
    expect((await old(14)).rowCount).toBe(1);
    expect((await old(14)).rowCount).toBe(0);
    await expect(old(8)).rejects.toMatchObject({ code: '23505' });
    await client.query(`DELETE FROM banned_terms WHERE term = 'oldpath'`);
  });

  it('adds a word with its rows at once, one word a line, and no second word of the same text, match and language', async (ctx) => {
    if (!ready) ctx.skip();
    const rules = [
      { severity: 1, scope: MESSAGES },
      { severity: 3, scope: NAME | ABOUT | PROMPTS | JOB },
    ];
    const created = await write((tx) => adminCreateBannedTerm(tx, word('صیغه', rules)));
    expect(created).toMatchObject({ term: 'صیغه', matchKind: 2, locale: 'fa', active: true, rules, createdBy: null });
    // Whatever its places: the word is there.
    expect(await write((tx) => adminCreateBannedTerm(tx, word('صیغه', [{ severity: 2, scope: ABOUT }])))).toBeNull();
    expect(await write((tx) => adminCreateBannedTerm(tx, word('صیغه', [{ severity: 2, scope: ABOUT }], { locale: null })))).not.toBeNull();
    const listed = await adminBannedTermList(pool, { q: 'صیغه', limit: 10 });
    expect(listed.map((t) => [t.locale, t.rules])).toEqual([
      [null, [{ severity: 2, scope: ABOUT }]],
      ['fa', rules],
    ]);
    expect(listed[1]).toEqual(created);
    // Overlapping rules are refused by the table, whatever the caller asked.
    await expect(
      write((tx) =>
        adminCreateBannedTerm(
          tx,
          word('twice', [
            { severity: 1, scope: MESSAGES | NAME },
            { severity: 3, scope: NAME },
          ]),
        ),
      ),
    ).rejects.toMatchObject({ code: '23505' });
    expect((await adminBannedTermList(pool, { q: 'twice', limit: 10 }))).toEqual([]);
    // The API processes read every row: the word is refused in an about and asked about in a message.
    const read = await configSnapshot(pool);
    expect(read.bannedTerms.filter((t) => t.term === 'صیغه' && t.locale === 'fa').map((t) => [t.severity, t.scope])).toEqual([
      [1, MESSAGES],
      [3, NAME | ABOUT | PROMPTS | JOB],
    ]);
  });

  it('pages the words by their first row, whole', async (ctx) => {
    if (!ready) ctx.skip();
    for (const n of [1, 2, 3]) {
      await write((tx) =>
        adminCreateBannedTerm(
          tx,
          word(`page${n}`, [
            { severity: 1, scope: MESSAGES },
            { severity: 2, scope: ABOUT },
            { severity: 3, scope: NAME },
          ]),
        ),
      );
    }
    const first = await adminBannedTermList(pool, { q: 'page', limit: 2 });
    expect(first.map((t) => [t.term, t.rules.length])).toEqual([
      ['page3', 3],
      ['page2', 3],
    ]);
    const next = await adminBannedTermList(pool, { q: 'page', beforeId: first.at(-1)!.id, limit: 2 });
    expect(next.map((t) => [t.term, t.rules.length])).toEqual([['page1', 3]]);
  });

  it('changes every row of a word together, keeps its id, and leaves it as it was where another word is in the way', async (ctx) => {
    if (!ready) ctx.skip();
    const created = (await write((tx) =>
      adminCreateBannedTerm(
        tx,
        word('moving', [
          { severity: 1, scope: MESSAGES },
          { severity: 3, scope: NAME | ABOUT },
        ]),
      ),
    ))!;
    const updated = async (patch: Partial<BannedTermInput>) => {
      const result = await write((tx) => adminUpdateBannedTerm(tx, created.id, patch));
      if (result.outcome !== 'updated') throw new Error(result.outcome);
      expect(await adminBannedTermList(pool, { q: result.after.term, limit: 5 })).toEqual([result.after]);
      return result.after;
    };
    // The places swapped between the severities, then three severities, then one.
    const swapped = [
      { severity: 1, scope: NAME | ABOUT },
      { severity: 3, scope: MESSAGES },
    ];
    expect(await updated({ rules: [...swapped].reverse() })).toEqual({ ...created, rules: swapped });
    const three = [
      { severity: 1, scope: JOB },
      { severity: 2, scope: ABOUT | MESSAGES },
      { severity: 3, scope: NAME },
    ];
    expect(await updated({ rules: three })).toEqual({ ...created, rules: three });
    expect(await updated({ term: 'moved', active: false })).toEqual({ ...created, term: 'moved', active: false, rules: three });
    expect(await updated({ rules: [{ severity: 2, scope: 31 }], active: true })).toEqual({ ...created, term: 'moved', rules: [{ severity: 2, scope: 31 }] });
    expect(await value<number>(`SELECT count(*)::int FROM banned_terms WHERE term IN ('moving', 'moved')`)).toBe(1);
    // Onto the word of another line, whatever its places.
    await write((tx) => adminCreateBannedTerm(tx, word('taken', [{ severity: 1, scope: JOB }])));
    expect((await write((tx) => adminUpdateBannedTerm(tx, created.id, { term: 'taken' }))).outcome).toBe('conflict');
    expect((await write((tx) => adminUpdateBannedTerm(tx, created.id, { rules: [{ severity: 2, scope: 31 }] }))).outcome).toBe('unchanged');
  });

  it('removes a word with all its rows, by the id of any of them', async (ctx) => {
    if (!ready) ctx.skip();
    const created = (await write((tx) =>
      adminCreateBannedTerm(
        tx,
        word('leaving', [
          { severity: 1, scope: MESSAGES },
          { severity: 3, scope: NAME },
        ]),
      ),
    ))!;
    const last = await value<string>(`SELECT max(id)::text FROM banned_terms WHERE term = 'leaving'`);
    expect(last).not.toBe(created.id);
    expect(await write((tx) => adminDeleteBannedTerm(tx, last))).toEqual(created);
    expect(await value<number>(`SELECT count(*)::int FROM banned_terms WHERE term = 'leaving'`)).toBe(0);
    expect(await write((tx) => adminDeleteBannedTerm(tx, created.id))).toBeNull();
  });

  it('loads the starter words that are missing, with their rows, and leaves the ones there as the panel left them', async (ctx) => {
    if (!ready) ctx.skip();
    await client.query(`DELETE FROM banned_terms`);
    await client.query(`INSERT INTO banned_terms (term, match_kind, severity, scope, locale, is_active) VALUES ('kept', 2, 1, 8, 'fa', false)`);
    const both = [
      { severity: 1, scope: MESSAGES },
      { severity: 3, scope: NAME },
    ];
    const terms = [word('zulu', both), word('kept', both), word('alpha', both, { locale: null })];
    const added = await write((tx) => adminBannedTermStarterLoad(tx, { terms, adminId: null }));
    expect(added.map((t) => [t.term, t.locale, t.rules])).toEqual([
      ['zulu', 'fa', both],
      ['alpha', null, both],
    ]);
    expect(await write((tx) => adminBannedTermStarterLoad(tx, { terms, adminId: null }))).toEqual([]);
    expect((await termRows()).filter((r) => r.term === 'kept').map((r) => [r.severity, r.scope, r.is_active])).toEqual([[1, 8, false]]);
  });

  it('keeps two admins who save the same word at the same moment to one of them', async (ctx) => {
    if (!ready) ctx.skip();
    const save = (severity: number) => write((tx) => adminCreateBannedTerm(tx, word('race', [{ severity, scope: severity === 1 ? MESSAGES : NAME }])));
    const results = await Promise.all([save(1), save(3)]);
    expect(results.filter((r) => r !== null)).toHaveLength(1);
    expect(await value<number>(`SELECT count(*)::int FROM banned_terms WHERE term = 'race'`)).toBe(1);
  });
});
