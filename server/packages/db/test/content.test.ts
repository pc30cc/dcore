import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  clearPurgeMarks,
  configSnapshot,
  contentFieldCreate,
  contentFieldImpact,
  contentFieldList,
  contentFieldLock,
  contentFieldUpdate,
  contentTextDelete,
  contentTextHistory,
  contentTextRows,
  contentTextSet,
  createPool,
  insertAuditRows,
  instrumentPool,
  purgeAnswersOf,
  purgeCandidates,
  runMigrations,
  statementCounter,
  withTransaction,
  type ContentFieldWrite,
  type Pool,
} from '../src/index.js';
import { createTempDatabase, hasDatabase, type TempDatabase } from './support.js';

/**
 * Migration 0040: the field catalogue's rules (each CHECK refuses its case,
 * the trigger keeps a key, a type, "sensitive", "private" and a filter slot
 * fixed), one height column, cards without the answers of a prompt that is
 * off, the analytics view without inactive fields, the new columns readable
 * by the analytics role; and the content queries (create with a free slot,
 * an update that changes nothing writes nothing, the cost read, the purge of
 * unconsented answers, overrides and their history).
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const SENSITIVE = 4;

const base: ContentFieldWrite = {
  i18n: { en: 'Pets' },
  options: [{ id: 1, i18n: { en: 'Cat' }, active: true }, { id: 2, i18n: { en: 'Dog' }, active: true }],
  maxChoices: null,
  numMin: null,
  numMax: null,
  unit: null,
  discoveryColumn: null,
  required: false,
  public: true,
  filterable: false,
  premiumFilter: false,
  sensitive: false,
  purge: false,
  active: true,
};

describe.skipIf(!hasDatabase)('content catalogue (migration 0040)', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let pool: Pool;
  let roles = false;

  const sqlState = async (statement: Promise<unknown>): Promise<string | undefined> => {
    try {
      await statement;
      return undefined;
    } catch (error) {
      return (error as { code?: string }).code;
    }
  };
  const hint = async (statement: Promise<unknown>): Promise<string | undefined> => {
    try {
      await statement;
      return undefined;
    } catch (error) {
      return (error as { hint?: string }).hint;
    }
  };

  async function person(options: { consent?: boolean } = {}): Promise<string> {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO users (id, birth_date, status, gender, onboarding_step, country) VALUES (id_next(), '1994-02-03', 3, 1, 50, 'TR') RETURNING id::text`,
    );
    const id = rows[0]!.id;
    await client.query(`INSERT INTO profiles (user_id, display_name, text_state) VALUES ($1, 'Sam', 2)`, [id]);
    if (options.consent) await client.query(`INSERT INTO user_consents (user_id, kind, version) VALUES ($1, $2, 1)`, [id, SENSITIVE]);
    return id;
  }

  beforeAll(async () => {
    db = await createTempDatabase();
    client = new pg.Client({ connectionString: db.url });
    await client.connect();
    await client.query('CREATE EXTENSION IF NOT EXISTS postgis');
    roles = true;
    for (const role of ['app_rw', 'app_ro', 'app_maint']) {
      if ((await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount) continue;
      try {
        await client.query(`CREATE ROLE ${role} NOLOGIN`);
      } catch {
        roles = false;
      }
    }
    await runMigrations({ connectionString: db.url, directory: MIGRATIONS, log: { info: () => undefined, warn: () => undefined } });
    pool = instrumentPool(createPool({ connectionString: db.url, applicationName: 'db-test', max: 2 }));
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
  });

  it('refuses each broken rule with its CHECK', async () => {
    const insert = (columns: string, values: string) => client.query(`INSERT INTO profile_field_defs (${columns}) VALUES (${values})`);
    expect(await sqlState(insert('type, key, num_min, num_max', `4, 'r1', 10, 5`))).toBe('23514');
    expect(await sqlState(insert('type, key, num_min', `4, 'r2', 10`))).toBe('23514');
    expect(await sqlState(insert('type, key, options, num_min, num_max', `1, 'r3', '[]', 1, 2`))).toBe('23514');
    expect(await sqlState(insert('type, key, unit', `3, 'r4', 'cm'`))).toBe('23514');
    expect(await sqlState(insert('type, key, unit', `4, 'r5', 'kg'`))).toBe('23514');
    expect(await sqlState(insert('type, key, is_required, is_sensitive, is_public', `3, 'r6', true, true, false`))).toBe('23514');
    expect(await sqlState(insert('type, key, is_required', `5, 'r7', true`))).toBe('23514');
    // A place (0109) is asked at sign-up no more than a country is, and there is no kind after it.
    expect(await sqlState(insert('type, key, is_required', `6, 'r16', true`))).toBe('23514');
    expect(await sqlState(insert('type, key', `7, 'r17'`))).toBe('23514');
    expect(await sqlState(insert('type, key, is_public', `3, 'r8', true`))).toBe('23514');
    expect(await sqlState(insert('type, key, options, is_filterable, is_public', `1, 'r9', '[]', true, false`))).toBe('23514');
    expect(await sqlState(insert('type, key, is_filterable', `4, 'r10', true`))).toBe('23514');
    expect(await sqlState(insert('type, key, is_filterable, is_public', `3, 'r11', true, false`))).toBe('23514');
    expect(await sqlState(insert('type, key, options, is_premium_filter', `1, 'r12', '[]', true`))).toBe('23514');
    expect(await sqlState(insert('type, key, options, purge_unconsented', `1, 'r13', '[]', true`))).toBe('23514');
    expect(await sqlState(insert('type, key, filter_slot', `4, 'r14', 3`))).toBe('23514');
    // The height filter is never sensitive (its number is copied to discovery, which the analytics role reads).
    expect(await sqlState(insert('type, key, num_min, num_max, discovery_column, is_sensitive', `4, 'r15', 100, 200, 'height_cm', true`))).toBe('23514');
    // What holds: a height filter, a choice filter with its slot, a private text, a sensitive choice.
    await insert('type, key, num_min, num_max, unit, discovery_column, is_filterable', `4, 'ok_height', 120, 230, 'cm', 'height_cm', true`);
    await insert('type, key, options, is_filterable, is_premium_filter, filter_slot', `1, 'ok_choice', '[]', true, true, 9`);
    await insert('type, key, is_public', `3, 'ok_text', false`);
    await insert('type, key', `6, 'ok_place'`);
    await insert('type, key, options, is_sensitive', `1, 'ok_sensitive', '[]', true`);
    // One height column.
    expect(await sqlState(insert('type, key, num_min, num_max, discovery_column', `4, 'height_two', 100, 200, 'height_cm'`))).toBe('23505');
  });

  it('keeps a key, a type, "sensitive", "private" and a slot as saved; a filter switched off keeps its slot', async () => {
    const id = Number((await client.query<{ id: number }>(`SELECT id FROM profile_field_defs WHERE key = 'ok_choice'`)).rows[0]!.id);
    const update = (set: string) => client.query(`UPDATE profile_field_defs SET ${set} WHERE id = $1`, [id]);
    expect(await hint(update(`key = 'renamed'`))).toBe('key_fixed');
    expect(await hint(update(`type = 2, max_choices = 2`))).toBe('kind_fixed');
    expect(await hint(update(`filter_slot = 10`))).toBe('slot_fixed');
    // The filter goes off: the slot stays (the CHECK no longer asks for a filter).
    await update(`is_filterable = false, is_premium_filter = false`);
    expect((await client.query(`SELECT filter_slot FROM profile_field_defs WHERE id = $1`, [id])).rows[0]).toEqual({ filter_slot: 9 });
    // Private for good, sensitive for good.
    await update(`is_public = false`);
    expect(await hint(update(`is_public = true`))).toBe('private_fixed');
    const sensitive = (await client.query<{ id: number }>(`SELECT id FROM profile_field_defs WHERE key = 'ok_sensitive'`)).rows[0]!.id;
    expect(await hint(client.query(`UPDATE profile_field_defs SET is_sensitive = false WHERE id = $1`, [sensitive]))).toBe('sensitive_fixed');
  });

  it('leaves the answers of a prompt that is off out of the card, and the rest in', async () => {
    const uid = await person();
    const on = (await client.query<{ id: number }>(`INSERT INTO prompt_defs (i18n) VALUES ('{"en": "On"}') RETURNING id`)).rows[0]!.id;
    const off = (await client.query<{ id: number }>(`INSERT INTO prompt_defs (i18n) VALUES ('{"en": "Off"}') RETURNING id`)).rows[0]!.id;
    await client.query(`INSERT INTO profile_prompts (user_id, position, prompt_id, status, answer) VALUES ($1, 0, $2, 2, 'Yes'), ($1, 1, $3, 2, 'No')`, [uid, on, off]);
    const card = async () => (await client.query<{ c: { prompts: { p: number }[] } }>(`SELECT profile_card($1) AS c`, [uid])).rows[0]!.c.prompts.map((p) => p.p);
    expect(await card()).toEqual([on, off]);
    await client.query(`UPDATE prompt_defs SET is_active = false WHERE id = $1`, [off]);
    expect(await card()).toEqual([on]);
  });

  it('shows the analytics view only fields that are on and not sensitive', async (ctx) => {
    if (!roles) ctx.skip();
    const uid = await person({ consent: true });
    const ids = (
      await client.query<{ id: number; key: string }>(
        `INSERT INTO profile_field_defs (type, key, options, is_active, is_sensitive)
         VALUES (1, 'view_on', '[{"id": 1}]', true, false), (1, 'view_off', '[{"id": 1}]', false, false), (1, 'view_sens', '[{"id": 1}]', true, true)
         RETURNING id, key`,
      )
    ).rows;
    for (const f of ids) await client.query(`INSERT INTO profile_field_values (user_id, field_id, opt) VALUES ($1, $2, 1)`, [uid, f.id]);
    const seen = (await client.query<{ field_id: number }>(`SELECT field_id FROM field_values_ro WHERE user_id = $1`, [uid])).rows.map((r) => r.field_id);
    expect(seen).toEqual([ids.find((f) => f.key === 'view_on')!.id]);
    const column = async (table: string, name: string) =>
      (await client.query<{ v: boolean }>(`SELECT has_column_privilege('app_ro', $1, $2, 'SELECT') AS v`, [table, name])).rows[0]!.v;
    for (const name of ['num_min', 'num_max', 'unit', 'rev', 'purge_unconsented']) expect(await column('profile_field_defs', name), name).toBe(true);
    for (const name of ['updated_by', 'rev']) expect(await column('prompt_defs', name), name).toBe(true);
    expect((await client.query(`SELECT has_table_privilege('app_ro', 'profile_field_values', 'SELECT') AS v`)).rows[0]).toEqual({ v: false });
  });

  it('creates a field last, with the lowest free slot; an update that changes nothing writes nothing', async () => {
    const created = await withTransaction(pool, (tx) =>
      contentFieldCreate(tx, { key: 'pets', type: 1, write: { ...base, filterable: true, premiumFilter: true }, assignSlot: true, adminId: null, max: 200 }),
    );
    expect(created).not.toBeNull();
    expect(created!.filterSlot).toBe(1);
    const list = await contentFieldList(pool, 201);
    expect(list.at(-1)!.key).toBe('pets');
    expect(created!.sort).toBe(Math.max(...list.map((f) => f.sort)));
    expect(created!.rev).toBe(1);

    const unchanged = await withTransaction(pool, async (tx) => {
      const locked = await contentFieldLock(tx, created!.id);
      return contentFieldUpdate(tx, { id: locked!.id, write: { ...base, filterable: true, premiumFilter: true }, assignSlot: true, adminId: null });
    });
    expect(unchanged).toBeNull();
    const changed = await withTransaction(pool, (tx) =>
      contentFieldUpdate(tx, { id: created!.id, write: { ...base, filterable: true, premiumFilter: false }, assignSlot: true, adminId: null }),
    );
    expect(changed).toMatchObject({ rev: 2, premiumFilter: false, filterSlot: 1 });
    // The catalogue's cap: nothing is written past it.
    expect(await withTransaction(pool, (tx) => contentFieldCreate(tx, { key: 'over', type: 3, write: { ...base, options: null, public: false }, assignSlot: false, adminId: null, max: 1 }))).toBeNull();
  });

  it('counts a field\'s answers exactly at any table size (a field answered after ANALYZE included), up to its cap', async () => {
    const field = (await client.query<{ id: number }>(`INSERT INTO profile_field_defs (type, key, options) VALUES (1, 'cost', '[{"id": 1}]') RETURNING id`)).rows[0]!.id;
    const consented = await person({ consent: true });
    const withdrawn = await person({ consent: true });
    await client.query(`UPDATE user_consents SET withdrawn_at = now() WHERE user_id = $1`, [withdrawn]);
    const others = [await person(), await person(), await person()];
    for (const uid of [consented, withdrawn, ...others]) await client.query(`INSERT INTO profile_field_values (user_id, field_id, opt) VALUES ($1, $2, 1)`, [uid, field]);
    const exact = await contentFieldImpact(pool, field, SENSITIVE);
    expect(exact).toEqual({
      found: true,
      listed: { count: 0, estimate: false, capped: false },
      answers: { count: 5, estimate: false, capped: false },
      // A withdrawn consent is no consent.
      withoutConsent: { count: 4, estimate: false, capped: false },
    });
    // The statistics are taken, then a field is made and answered: the planner knows nothing of it.
    await client.query('ANALYZE profile_field_values, user_consents, users, discovery');
    const late = (await client.query<{ id: number }>(`INSERT INTO profile_field_defs (type, key, options) VALUES (1, 'late', '[{"id": 1}]') RETURNING id`)).rows[0]!.id;
    for (const uid of [consented, ...others]) await client.query(`INSERT INTO profile_field_values (user_id, field_id, opt) VALUES ($1, $2, 1)`, [uid, late]);
    // Above the size where discovery is counted: discovery is estimated, the answers still counted.
    const large = await contentFieldImpact(pool, late, SENSITIVE, -1);
    expect(large.listed.estimate).toBe(true);
    expect(large.answers).toEqual({ count: 4, estimate: false, capped: false });
    expect(large.withoutConsent).toEqual({ count: 3, estimate: false, capped: false });
    // Counting stops past the cap.
    expect((await contentFieldImpact(pool, late, SENSITIVE, -1, 2)).withoutConsent).toEqual({ count: 2, estimate: false, capped: true });
    // Served by the field's index, which holds the consent probe's user id too (an index-only walk on a large table).
    expect((await client.query(`SELECT indexdef FROM pg_indexes WHERE indexname = 'profile_field_values_field_idx'`)).rows[0]).toEqual({
      indexdef: 'CREATE INDEX profile_field_values_field_idx ON public.profile_field_values USING btree (field_id, user_id)',
    });
  });

  it('deletes the answers of people without the consent, chunk by chunk, and clears the mark', async () => {
    const field = (
      await client.query<{ id: number }>(`INSERT INTO profile_field_defs (type, key, options, is_sensitive, purge_unconsented) VALUES (1, 'faith', '[{"id": 1}]', true, true) RETURNING id`)
    ).rows[0]!.id;
    const kept = await person({ consent: true });
    const withdrawn = await person({ consent: true });
    await client.query(`UPDATE user_consents SET withdrawn_at = now() WHERE user_id = $1`, [withdrawn]);
    const gone = await person();
    for (const uid of [kept, withdrawn, gone]) await client.query(`INSERT INTO profile_field_values (user_id, field_id, opt) VALUES ($1, $2, 1)`, [uid, field]);
    const versionOf = async (uid: string) => Number((await client.query<{ v: number }>(`SELECT version AS v FROM profiles WHERE user_id = $1`, [uid])).rows[0]!.v);
    const before = await versionOf(gone);
    // Read only: the candidates of every chunk, nothing deleted yet.
    const candidates: string[] = [];
    let after: string | null = null;
    let chunks = 0;
    do {
      const { result: chunk, tally } = await statementCounter.measure(() => purgeCandidates(pool, { fieldIds: [field], consentKind: SENSITIVE, after, limit: 2 }));
      expect(tally.statements).toBe(1);
      candidates.push(...chunk.users);
      after = chunk.last;
      chunks += 1;
    } while (after !== null);
    expect(chunks).toBeGreaterThan(1);
    expect(candidates.sort()).toEqual([withdrawn, gone].sort());
    expect((await client.query(`SELECT 1 FROM profile_field_values WHERE field_id = $1`, [field])).rowCount).toBe(3);
    // The delete checks the consent again: a candidate who consented meanwhile keeps the answer.
    await client.query(`UPDATE user_consents SET withdrawn_at = NULL WHERE user_id = $1`, [withdrawn]);
    const { result: users, tally } = await statementCounter.measure(() => purgeAnswersOf(pool, { fieldIds: [field], consentKind: SENSITIVE, userIds: [...candidates, kept] }));
    expect(tally.statements).toBe(1);
    expect(users).toEqual([gone]);
    const left = (await client.query<{ user_id: string }>(`SELECT user_id::text FROM profile_field_values WHERE field_id = $1 ORDER BY user_id`, [field])).rows.map((r) => r.user_id);
    expect(left).toEqual([kept, withdrawn].sort());
    expect(await purgeAnswersOf(pool, { fieldIds: [field], consentKind: SENSITIVE, userIds: [gone] })).toEqual([]);
    expect(await versionOf(gone)).toBe(before + 1);
    expect(await clearPurgeMarks(pool, [field])).toEqual([field]);
    expect(await clearPurgeMarks(pool, [field])).toEqual([]);
    const snapshot = await configSnapshot(pool);
    expect(snapshot.fields.find((f) => f.id === field)).toMatchObject({ purge: false, sensitive: true, numMin: null, unit: null });
  });

  it('stores an override once, removes it, and reads its history from the audit log', async () => {
    const set = (value: string) => withTransaction(pool, (tx) => contentTextSet(tx, { locale: 'fa', key: 'app.deck_filters', value, adminId: null }));
    expect(await set('فیلترهای جستجو')).toMatchObject({ before: null, after: { key: 'app.deck_filters', value: 'فیلترهای جستجو' } });
    expect(await set('فیلترهای جستجو')).toMatchObject({ before: 'فیلترهای جستجو', after: null });
    expect((await contentTextRows(pool, 'fa', 100)).map((r) => r.key)).toEqual(['app.deck_filters']);
    expect(await contentTextRows(pool, 'en', 100)).toEqual([]);
    expect(await withTransaction(pool, (tx) => contentTextDelete(tx, 'fa', 'app.deck_filters'))).toBe('فیلترهای جستجو');
    expect(await withTransaction(pool, (tx) => contentTextDelete(tx, 'fa', 'app.deck_filters'))).toBeNull();

    const targetId = '123456789';
    await withTransaction(pool, (tx) =>
      insertAuditRows(tx, [
        { id: null, adminId: null, sessionId: null, ip: null, targetType: 13, targetId, action: 'app_text.set', detail: { locale: 'fa', key: 'app.a', before: null, after: 'x' } },
        { id: null, adminId: null, sessionId: null, ip: null, targetType: 13, targetId, action: 'app_text.set', detail: { locale: 'en', key: 'app.a', before: null, after: 'y' } },
        { id: null, adminId: null, sessionId: null, ip: null, targetType: 13, targetId, action: 'app_text.reset', detail: { locale: 'fa', key: 'app.a', before: 'x', after: null } },
      ]),
    );
    const history = await contentTextHistory(pool, { targetType: 13, targetId, locale: 'fa', key: 'app.a', beforeId: null, limit: 10 });
    expect(history.map((h) => [h.action, h.before, h.after])).toEqual([
      ['app_text.reset', 'x', null],
      ['app_text.set', null, 'x'],
    ]);
    const older = await contentTextHistory(pool, { targetType: 13, targetId, locale: 'fa', key: 'app.a', beforeId: history[0]!.id, limit: 10 });
    expect(older.map((h) => h.action)).toEqual(['app_text.set']);
  });
});
