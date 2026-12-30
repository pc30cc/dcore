import {
  adminFieldResultSchema,
  adminPromptResultSchema,
  adminStarterResultSchema,
  configSchema,
  FIELDS_MAX,
  FILTER_SLOTS,
  STARTER_FIELDS,
  STARTER_PROMPTS,
  type AdminField,
  type AdminStarterResult,
} from '@app/shared';
import type { FastifyReply, FastifyRequest, LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkFieldRules } from '../src/admin/fieldRules.js';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, migratedDatabase, row, rows, statements, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, auditRows, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * `POST /v1/admin/fields/starter`: the starter fields and prompts that are
 * missing, added in one transaction through the panel's field rules, with
 * one audit row of counts and the configuration announced (no card version
 * move); a press that adds nothing writes and announces nothing. Fields
 * already there (by key, or the height column) are kept as they are, filter
 * places come from the first free ones, the catalogue's cap holds, and the
 * prompts go only into an empty prompt catalogue.
 */

const NONE_TARGET = 0;
const STARTER_KEYS = STARTER_FIELDS.map((field) => field.key);
const LOCALES = ['fa', 'en', 'tr'] as const;

describe.skipIf(!hasInfrastructure)('admin: the starter fields and prompts', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  const jobs = new MemoryJobProducer();
  let owner: AdminSession;
  let counter = 0;
  const unique = (word: string) => `${word}${(counter += 1)}`;

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db, {}, { jobs });
    owner = await adminAs(h, 'superadmin');
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  beforeEach(async () => {
    jobs.jobs.length = 0;
    await h.redis.del(`${h.prefix}cat:dirty`, `${h.prefix}cat:catv:gate`, `${h.prefix}cat:catv:pending`);
  });

  const as =
    (session: AdminSession) =>
    (method: 'GET' | 'POST', url: string, body?: unknown): Promise<LightMyRequestResponse> =>
      admin(h, url, body ?? (method === 'GET' ? undefined : {}), { token: session.accessToken, method });
  const go = (method: 'GET' | 'POST', url: string, body?: unknown) => as(owner)(method, url, body);
  const press = (session: AdminSession = owner) => as(session)('POST', '/v1/admin/fields/starter');
  const pressed = async (): Promise<{ res: LightMyRequestResponse; result: AdminStarterResult }> => {
    const res = await press();
    expect(res.statusCode, res.body).toBe(200);
    return { res, result: adminStarterResultSchema.parse(res.json()) };
  };
  const version = async () => Number((await h.redis.get(`${h.prefix}cfg:v`)) ?? '0');
  /** The catalogue's Valkey side besides the configuration: the filters marker, the card version and its gate. */
  const catalogueMarks = () => h.redis.mget(`${h.prefix}cat:dirty`, `${h.prefix}cfg:catv`, `${h.prefix}cat:catv:pending`);
  const catalogue = async () => ({
    fields: await rows(db, 'SELECT * FROM profile_field_defs ORDER BY id'),
    prompts: await rows(db, 'SELECT * FROM prompt_defs ORDER BY id'),
  });
  /** Both catalogues emptied (no answer refers to them here). */
  const reset = async () => {
    await db.sql.query('DELETE FROM profile_field_defs');
    await db.sql.query('DELETE FROM prompt_defs');
  };
  const config = async (locale: (typeof LOCALES)[number]) => {
    // The process loads the announced configuration in the background: wait for it.
    for (let i = 0; i < 100; i += 1) {
      const doc = configSchema.parse((await call(h, `/v1/config?store=play&locale=${locale}`)).json());
      if (doc.v === (await version())) return doc;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('the configuration did not reload');
  };
  async function create(body: Record<string, unknown>): Promise<AdminField> {
    const res = await go('POST', '/v1/admin/fields', { labels: { en: 'Kept' }, ...body });
    expect(res.statusCode, res.body).toBe(201);
    return adminFieldResultSchema.parse(res.json()).field;
  }

  it('fills an empty catalogue with every starter field and prompt in three languages, by the panel’s rules, in four statements', async () => {
    await reset();
    const before = await version();
    const marks = await catalogueMarks();
    const { res, result } = await pressed();
    expect(statements(res)).toBe(4);
    expect(result.sideEffects).toBe('done');
    expect(result.skipped).toEqual({ fields: [], prompts: 0 });

    // Every field, in the list's order, as the list writes it: labels and options in fa, en and tr, option ids 1..n.
    expect(result.fields.map((f) => f.key)).toEqual(STARTER_KEYS);
    for (const [index, starter] of STARTER_FIELDS.entries()) {
      const field = result.fields[index]!;
      expect(field.kind, starter.key).toBe(starter.kind);
      expect(field.labels, starter.key).toEqual(starter.labels);
      for (const locale of LOCALES) expect(field.labels[locale], `${starter.key} ${locale}`).toBeTruthy();
      expect(field.options, starter.key).toEqual((starter.options ?? []).map((o, n) => ({ id: n + 1, labels: o.labels, active: true })));
      expect(field.maxChoices, starter.key).toBe(starter.kind === 'multi' ? starter.maxChoices : null);
      expect(field.public, starter.key).toBe(true);
      expect(field.required, starter.key).toBe(false);
      expect(field.sensitive, starter.key).toBe(starter.key === 'religion');
      expect(field.filterable, starter.key).toBe(starter.filterable ?? false);
      expect(field.premiumFilter, starter.key).toBe((starter.filterable ?? false) && starter.premiumFilter !== false);
      expect(field.active, starter.key).toBe(true);
      expect(field.heightFilter, starter.key).toBe(starter.key === 'height');
      expect(field.sort, starter.key).toBe(index);
      expect(field.rev, starter.key).toBe(1);
      expect(field.purging, starter.key).toBe(false);
      expect(field.updatedBy, starter.key).toMatchObject({ id: String(owner.account.id) });
      // The panel's own rules hold for what was written.
      expect(() => checkFieldRules({ ...field })).not.toThrow();
    }
    expect(result.fields.find((f) => f.key === 'height')).toMatchObject({ kind: 'number', min: 120, max: 230, unit: 'cm', filterable: true, premiumFilter: true });
    expect(result.fields.find((f) => f.key === 'languages')).toMatchObject({ maxChoices: 5, filterable: true, premiumFilter: false });

    // Every prompt, in its order: 15 text, 3 voice.
    expect(result.prompts.map((p) => [p.kind, p.texts])).toEqual(STARTER_PROMPTS.map((p) => [p.kind, p.texts]));
    expect(result.prompts.filter((p) => p.kind === 'text')).toHaveLength(15);
    expect(result.prompts.filter((p) => p.kind === 'voice')).toHaveLength(3);
    expect(result.prompts.map((p) => p.sort)).toEqual(STARTER_PROMPTS.map((_, n) => n));
    expect(result.prompts.some((p) => p.texts.fa === 'بهترین سفر من…')).toBe(true);

    // The table's rules (0040): filters public, nothing sensitive asked at sign-up, one height column, slots 1..7 in order.
    const stored = await rows<{ key: string; filter_slot: number | null; is_public: boolean; is_filterable: boolean; is_required: boolean; is_sensitive: boolean; discovery_column: string | null }>(
      db,
      'SELECT key, filter_slot, is_public, is_filterable, is_required, is_sensitive, discovery_column FROM profile_field_defs ORDER BY sort',
    );
    expect(stored.filter((f) => f.is_filterable && !f.is_public)).toEqual([]);
    expect(stored.filter((f) => f.is_sensitive && f.is_required)).toEqual([]);
    expect(stored.filter((f) => f.discovery_column !== null).map((f) => [f.key, f.discovery_column])).toEqual([['height', 'height_cm']]);
    expect(stored.filter((f) => f.filter_slot !== null).map((f) => [f.key, f.filter_slot])).toEqual([
      ['education', 1],
      ['languages', 2],
      ['religion', 3],
      ['marital_status', 4],
      ['kids', 5],
      ['family_plans', 6],
      ['migration_plan', 7],
    ]);

    // One audit row, counts only; the configuration announced, no card version move, no walk armed.
    const audit = await auditRows(db, { action: 'content.starter_load' });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ target_type: NONE_TARGET, target_id: null, admin_id: owner.account.id });
    expect(audit[0]!.detail).toEqual({ fields: STARTER_FIELDS.length, prompts: STARTER_PROMPTS.length, skipped: { fields: 0, prompts: 0 } });
    expect(await version()).toBeGreaterThan(before);
    expect(await catalogueMarks()).toEqual(marks);
    expect(jobs.jobs).toEqual([]);

    // The app's document lists them in each language, with their offered options, and the prompts.
    for (const locale of LOCALES) {
      const doc = await config(locale);
      expect(doc.catalog.fields.map((f) => f.key), locale).toEqual(STARTER_KEYS);
      for (const starter of STARTER_FIELDS) {
        const field = doc.catalog.fields.find((f) => f.key === starter.key)!;
        expect(field.label, `${starter.key} ${locale}`).toBe(starter.labels[locale]);
        if (starter.options) expect(field.options, `${starter.key} ${locale}`).toEqual(starter.options.map((o, n) => ({ id: n + 1, label: o.labels[locale] })));
      }
      expect(doc.catalog.fields.find((f) => f.key === 'religion')).toMatchObject({ sensitive: true, filterable: true, premium: true, private: false, required: false });
      expect(doc.catalog.fields.find((f) => f.key === 'languages')).toMatchObject({ filterable: true, premium: false, maxChoices: 5 });
      expect(doc.catalog.fields.find((f) => f.key === 'height')).toMatchObject({ min: 120, max: 230, unit: 'cm', filterable: true, premium: true });
      expect(doc.catalog.prompts.map((p) => [p.text, p.category]), locale).toEqual(STARTER_PROMPTS.map((p) => [p.texts[locale], p.kind === 'voice' ? 'voice' : undefined]));
    }
  });

  it('adds nothing on a second press: no row, no audit row, no announcement', async () => {
    const before = await catalogue();
    const audits = (await auditRows(db, { action: 'content.starter_load' })).length;
    const announced = await version();
    const { res, result } = await pressed();
    expect(statements(res)).toBe(3);
    expect(result).toEqual({ fields: [], prompts: [], skipped: { fields: STARTER_KEYS, prompts: STARTER_PROMPTS.length }, sideEffects: 'done' });
    expect(await catalogue()).toEqual(before);
    expect(await auditRows(db, { action: 'content.starter_load' })).toHaveLength(audits);
    expect(await version()).toBe(announced);
  });

  it('keeps an existing field, height field and prompt as they are, adds the rest after them, and takes the free filter places', async () => {
    await reset();
    const education = await create({
      key: 'education',
      kind: 'single',
      labels: { en: 'School' },
      options: [{ labels: { en: 'Primary' } }, { labels: { en: 'University' } }],
      filterable: true,
    });
    const stature = await create({ key: 'stature', kind: 'number', min: 100, max: 250, unit: 'cm', heightFilter: true, filterable: true });
    const mood = await create({ key: unique('mood_'), kind: 'single', options: [{ labels: { en: 'Calm' } }], filterable: true });
    // A place in the middle is held too (a field saved before), so the starter filters go around it.
    await db.sql.query(
      `INSERT INTO profile_field_defs (type, key, i18n, options, is_filterable, is_premium_filter, filter_slot, sort)
       VALUES (1, 'held', '{"en": "Held"}', '[{"id": 1, "i18n": {"en": "One"}}]', true, true, 4, 3)`,
    );
    const prompt = await go('POST', '/v1/admin/prompts', { texts: { en: 'My own question' } });
    expect(prompt.statusCode, prompt.body).toBe(201);
    const ownPrompt = adminPromptResultSchema.parse(prompt.json()).prompt;
    const kept = await catalogue();

    const { result } = await pressed();
    const added = STARTER_KEYS.filter((key) => key !== 'education' && key !== 'height');
    expect(result.fields.map((f) => f.key)).toEqual(added);
    expect(result.skipped).toEqual({ fields: ['education', 'height'], prompts: STARTER_PROMPTS.length });
    expect(result.prompts).toEqual([]);
    // After the fields that exist (sorts 0-3), in the list's order.
    expect(result.fields.map((f) => f.sort)).toEqual(added.map((_, n) => 4 + n));

    // What was there is untouched: the same rows, the same revisions, the one prompt.
    const after = await catalogue();
    expect(after.fields.filter((f) => [education.id, stature.id, mood.id].includes((f as { id: number }).id) || (f as { key: string }).key === 'held')).toEqual(kept.fields);
    expect(after.prompts).toEqual(kept.prompts);
    expect(after.prompts).toHaveLength(1);
    expect((after.prompts[0] as { id: number }).id).toBe(ownPrompt.id);

    // The filter places: the first free ones, none shared with a field that holds one.
    const slots = await rows<{ key: string; filter_slot: number }>(db, 'SELECT key, filter_slot FROM profile_field_defs WHERE filter_slot IS NOT NULL ORDER BY filter_slot');
    expect(slots.map((s) => [s.key, s.filter_slot])).toEqual([
      ['education', 1],
      [mood.key, 2],
      ['languages', 3],
      ['held', 4],
      ['religion', 5],
      ['marital_status', 6],
      ['kids', 7],
      ['family_plans', 8],
      ['migration_plan', 9],
    ]);
    // The height column stays with the field that held it.
    expect(await rows(db, `SELECT key FROM profile_field_defs WHERE discovery_column = 'height_cm'`)).toEqual([{ key: 'stature' }]);
    expect((await auditRows(db, { action: 'content.starter_load' })).at(-1)!.detail).toEqual({
      fields: added.length,
      prompts: 0,
      skipped: { fields: 2, prompts: STARTER_PROMPTS.length },
    });
  });

  it('brings a catalogue filled by an earlier list to today’s: the press adds the three new fields, and the three that left it are switched off', async () => {
    await reset();
    // As a server filled before holds it: the list without what is new in it, with the fields that have left it.
    const NEW = ['origin_province', 'marital_status', 'migration_plan'];
    const LEFT = ['drinking', 'smoking', 'cannabis'];
    for (const starter of STARTER_FIELDS.filter((f) => !NEW.includes(f.key))) await create(starter);
    const left: AdminField[] = [];
    for (const key of LEFT) left.push(await create({ key, kind: 'single', options: [{ labels: { en: 'Never' } }, { labels: { en: 'Often' } }], filterable: key !== 'cannabis', active: key !== 'cannabis' }));
    const kept = await catalogue();

    const { result } = await pressed();
    expect(result.fields.map((f) => f.key)).toEqual(NEW);
    expect(result.fields.map((f) => [f.active, f.required, f.public])).toEqual(NEW.map(() => [true, false, true]));
    // Two of them filter the cards, in places no field had; what was there is as it was.
    const slots = await rows<{ key: string; filter_slot: number }>(db, 'SELECT key, filter_slot FROM profile_field_defs WHERE filter_slot IS NOT NULL ORDER BY filter_slot');
    expect(new Set(slots.map((s) => s.filter_slot)).size).toBe(slots.length);
    expect(slots.slice(-2).map((s) => s.key)).toEqual(['marital_status', 'migration_plan']);
    expect((await catalogue()).fields.slice(0, kept.fields.length)).toEqual(kept.fields);

    // The panel's switches of the three.
    for (const field of left.filter((f) => f.active)) {
      const res = await admin(h, `/v1/admin/fields/${field.id}`, { baseRev: field.rev, active: false }, { token: owner.accessToken, method: 'PATCH' });
      expect(res.statusCode, res.body).toBe(200);
    }
    // The app now has what a new server's has; only the three new ones stand at the end of the list.
    const shown = (await config('fa')).catalog.fields.map((f) => f.key);
    expect(shown).toEqual([...STARTER_KEYS.filter((key) => !NEW.includes(key)), ...NEW]);
    // A second press brings none of the three back.
    expect((await pressed()).result.fields).toEqual([]);
  });

  it('leaves the height field out while a field has its key, and adds nothing past the catalogue’s cap', async () => {
    await reset();
    // A short text keyed `height` (private, no column) and fillers: five places are left.
    await db.sql.query(`INSERT INTO profile_field_defs (type, key, i18n, is_public) VALUES (3, 'height', '{"en": "Height note"}', false)`);
    await db.sql.query(
      `INSERT INTO profile_field_defs (type, key, i18n, is_public, sort) SELECT 3, 'filler_' || g, '{"en": "Filler"}', false, g FROM generate_series(1, $1::integer) g`,
      [FIELDS_MAX - 6],
    );
    const { result } = await pressed();
    const added = ['education', 'birth_country', 'origin_province', 'languages', 'religion'];
    expect(result.fields.map((f) => f.key)).toEqual(added);
    expect(result.skipped.fields).toEqual(STARTER_KEYS.filter((key) => !added.includes(key)));
    expect(result.prompts).toHaveLength(STARTER_PROMPTS.length);
    expect((await row<{ n: number }>(db, 'SELECT count(id)::int AS n FROM profile_field_defs')).n).toBe(FIELDS_MAX);
    expect(await rows(db, `SELECT key FROM profile_field_defs WHERE discovery_column IS NOT NULL`)).toEqual([]);

    // Full: the next press adds nothing and writes nothing.
    const audits = (await auditRows(db, { action: 'content.starter_load' })).length;
    const again = (await pressed()).result;
    expect(again.fields).toEqual([]);
    expect(again.prompts).toEqual([]);
    expect(await auditRows(db, { action: 'content.starter_load' })).toHaveLength(audits);
  });

  it('leaves out every starter filter while no filter place is free, and a filter left out takes no place in the catalogue', async () => {
    await reset();
    // Every filter place is held, and four places are left in the catalogue.
    await db.sql.query(
      `INSERT INTO profile_field_defs (type, key, i18n, options, is_filterable, is_premium_filter, filter_slot, sort)
       SELECT 1, 'slot_' || g, '{"en": "Slot"}', '[{"id": 1, "i18n": {"en": "One"}}]', true, true, g, g FROM generate_series(1, $1::integer) g`,
      [FILTER_SLOTS],
    );
    await db.sql.query(
      `INSERT INTO profile_field_defs (type, key, i18n, is_public, sort) SELECT 3, 'filler_' || g, '{"en": "Filler"}', false, 200 + g FROM generate_series(1, $1::integer) g`,
      [FIELDS_MAX - FILTER_SLOTS - 4],
    );
    const { result } = await pressed();
    // The first four starter fields that are not choice filters, in the list's order.
    const added = ['birth_country', 'origin_province', 'height', 'personality'];
    expect(result.fields.map((f) => f.key)).toEqual(added);
    expect(result.skipped.fields).toEqual(STARTER_KEYS.filter((key) => !added.includes(key)));
    expect((await row<{ n: number }>(db, 'SELECT count(id)::int AS n FROM profile_field_defs')).n).toBe(FIELDS_MAX);
    // No field was written as a filter without a place.
    expect(await rows(db, `SELECT key FROM profile_field_defs WHERE is_filterable AND type IN (1, 2) AND filter_slot IS NULL`)).toEqual([]);
  });

  it('needs the fields’ write permission and a session opened with the second factor', async () => {
    await reset();
    for (const role of ['marketing', 'moderator']) {
      const res = await press(await adminAs(h, role));
      expect(res.statusCode, role).toBe(403);
    }
    expect(h.app.routesRequiringMfa()).toContain('POST /v1/admin/fields/starter');
    const request = { principal: { kind: 'admin', subject: String(owner.account.id), sessionId: owner.sessionId, roles: ['superadmin'], mfa: false } } as unknown as FastifyRequest;
    await expect(h.app.requireMfa(request, {} as FastifyReply)).rejects.toMatchObject({ code: 'forbidden', init: { extensions: { reason: 'mfa_required' } } });
    const { token } = await h.app.tokens.issue({ kind: 'admin', subject: String(owner.account.id), sessionId: owner.sessionId, roles: ['superadmin'], mfa: false, ttlSeconds: 60 });
    // A token without the second factor is refused by the session check (401) before requireMfa runs, so this
    // shows only that such a token writes nothing; the second factor itself is the requireMfa call above.
    const without = await admin(h, '/v1/admin/fields/starter', {}, { token, method: 'POST' });
    expect(without.statusCode).toBe(401);
    expect(await catalogue()).toEqual({ fields: [], prompts: [] });
    // The admin role holds content.write: it may press.
    expect((await press(await adminAs(h, 'admin'))).statusCode).toBe(200);
  });
});
