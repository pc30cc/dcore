import {
  adminFieldImpactSchema,
  adminFieldListSchema,
  adminFieldOrderResultSchema,
  adminFieldResultSchema,
  adminPromptImpactSchema,
  adminPromptListSchema,
  adminPromptResultSchema,
  adminResyncResultSchema,
  configSchema,
  problemSchemaFor,
  type AdminField,
} from '@app/shared';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { renderCard } from '../src/services/cards.js';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, migratedDatabase, row, seedUser, statements, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, auditRows, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The field and prompt catalogues in the admin panel: every route with its
 * statement budget, its audit row and its permission; the catalogue's rules
 * (fixed key, kind and "sensitive", private for good, options turned off
 * and never removed, filter places kept, one height column, the caps); the
 * stale-edit check; the cost read; and what a saved change does: the app's
 * configuration, the coalesced card version bump, the debounced filters
 * job, the sign-up and profile and filter rules the app meets.
 */

const FIELD_TARGET = 19;
const PROMPT_TARGET = 20;

describe.skipIf(!hasInfrastructure)('admin: profile fields and prompts', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  const jobs = new MemoryJobProducer();
  let owner: AdminSession;
  let marketing: AdminSession;
  let moderator: AdminSession;
  let counter = 0;
  const unique = (word: string) => `${word}${(counter += 1)}`;

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db, {}, { jobs });
    owner = await adminAs(h, 'superadmin');
    marketing = await adminAs(h, 'marketing');
    moderator = await adminAs(h, 'moderator');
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
    (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown): Promise<LightMyRequestResponse> =>
      admin(h, url, body ?? (method === 'GET' || method === 'DELETE' ? undefined : {}), { token: session.accessToken, method });
  const go = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown) => as(owner)(method, url, body);

  async function create(body: Record<string, unknown>): Promise<AdminField> {
    const res = await go('POST', '/v1/admin/fields', { key: unique('field_'), labels: { en: 'A field' }, ...body });
    expect(res.statusCode, res.body).toBe(201);
    return adminFieldResultSchema.parse(res.json()).field;
  }
  const choice = (body: Record<string, unknown> = {}) =>
    create({ kind: 'single', options: [{ labels: { en: 'One', fa: 'یک' } }, { labels: { en: 'Two' } }], ...body });
  const patch = (field: { id: number; rev: number }, body: Record<string, unknown>) => go('PATCH', `/v1/admin/fields/${field.id}`, { baseRev: field.rev, ...body });
  const code = (res: LightMyRequestResponse) => (res.json<{ errors?: { code: string; pointer: string }[] }>().errors ?? [])[0];
  const config = async (store: 'play' | 'bazaar', locale: 'en' | 'fa' | 'tr') => {
    // The process loads the announced configuration in the background: wait for it.
    for (let i = 0; i < 100; i += 1) {
      const doc = configSchema.parse((await call(h, `/v1/config?store=${store}&locale=${locale}`)).json());
      if (doc.v === Number((await h.redis.get(`${h.prefix}cfg:v`)) ?? '0')) return doc;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('the configuration did not reload');
  };

  it('creates a field with the defaults, a filter place and its audit row, in two statements', async () => {
    const res = await go('POST', '/v1/admin/fields', {
      key: 'pets',
      kind: 'single',
      labels: { fa: 'حیوان خانگی', en: 'Pets' },
      options: [{ labels: { en: 'Cat' } }, { labels: { en: 'Dog' } }, { labels: { en: 'Fish' }, active: false }],
      filterable: true,
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(statements(res)).toBe(2);
    const { field, sideEffects } = adminFieldResultSchema.parse(res.json());
    expect(sideEffects).toBe('done');
    expect(field).toMatchObject({
      key: 'pets',
      kind: 'single',
      public: true,
      filterable: true,
      premiumFilter: true,
      sensitive: false,
      active: true,
      rev: 1,
      options: [
        { id: 1, labels: { en: 'Cat' }, active: true },
        { id: 2, labels: { en: 'Dog' }, active: true },
        { id: 3, labels: { en: 'Fish' }, active: false },
      ],
      updatedBy: { id: String(owner.account.id) },
    });
    const audit = await auditRows(db, { action: 'field.create', targetType: FIELD_TARGET, targetId: field.id });
    expect(audit).toHaveLength(1);
    // A new field touches no card and no discovery row.
    expect(jobs.jobs).toEqual([]);
    // It is in the app's document at once, paid as a filter, its turned-off option left out.
    const doc = await config('play', 'fa');
    expect(doc.catalog.fields.find((f) => f.key === 'pets')).toEqual({
      id: field.id,
      key: 'pets',
      label: 'حیوان خانگی',
      kind: 'single',
      options: [
        { id: 1, label: 'Cat' },
        { id: 2, label: 'Dog' },
      ],
      private: false,
      filterable: true,
      premium: true,
      sensitive: false,
      required: false,
    });
    // Defaults per kind: a text field is private, a multiple-choice one takes three.
    expect((await create({ kind: 'text' })).public).toBe(false);
    expect((await create({ kind: 'multi', options: [{ labels: { en: 'A' } }] })).maxChoices).toBe(3);
  });

  it('refuses each broken rule at its property, and a taken key or height column', async () => {
    const refused = async (body: Record<string, unknown>, expected: string, pointer: string) => {
      const res = await go('POST', '/v1/admin/fields', { key: unique('bad_'), labels: { en: 'Bad' }, ...body });
      expect(res.statusCode, res.body).toBe(422);
      expect(code(res)).toMatchObject({ code: expected, pointer });
    };
    await refused({ kind: 'single' }, 'options_required', '/options');
    await refused({ kind: 'single', options: [{ labels: { en: 'A' }, active: false }] }, 'options_required', '/options');
    await refused({ kind: 'single', options: [{ labels: { en: 'A' } }], maxChoices: 2 }, 'max_choices_kind', '/maxChoices');
    await refused({ kind: 'number' }, 'range_invalid', '/min');
    await refused({ kind: 'number', min: 10, max: 5 }, 'range_invalid', '/max');
    await refused({ kind: 'text', unit: 'cm' }, 'unit_kind', '/unit');
    await refused({ kind: 'single', options: [{ labels: { en: 'A' } }], heightFilter: true }, 'height_kind', '/heightFilter');
    await refused({ kind: 'number', min: 100, max: 250, heightFilter: true, sensitive: true }, 'height_sensitive', '/heightFilter');
    await refused({ kind: 'single', options: [{ labels: { en: 'A' } }], required: true, sensitive: true }, 'required_rule', '/required');
    await refused({ kind: 'country', required: true }, 'required_rule', '/required');
    await refused({ kind: 'place', required: true }, 'required_rule', '/required');
    await refused({ kind: 'text', public: true }, 'text_must_be_private', '/public');
    await refused({ kind: 'number', min: 1, max: 9, filterable: true }, 'filter_kind', '/filterable');
    await refused({ kind: 'single', options: [{ labels: { en: 'A' } }], filterable: true, public: false }, 'filter_needs_public', '/filterable');
    await refused({ kind: 'single', options: [{ labels: { en: 'A' } }], premiumFilter: true }, 'premium_needs_filter', '/premiumFilter');
    // A label in Persian or English is required (the schema's own refusal).
    expect((await go('POST', '/v1/admin/fields', { key: 'nolabel', kind: 'text', labels: { tr: 'Yalnız' } })).statusCode).toBe(400);

    await create({ key: 'taken_key', kind: 'text' });
    const again = await go('POST', '/v1/admin/fields', { key: 'taken_key', kind: 'text', labels: { en: 'Again' } });
    expect(again.statusCode).toBe(409);
    expect(problemSchemaFor('conflict').parse(again.json())).toMatchObject({ reason: 'key_taken' });
    const first = await create({ kind: 'number', min: 120, max: 230, unit: 'cm', heightFilter: true, filterable: true });
    const second = await go('POST', '/v1/admin/fields', { key: unique('height_'), kind: 'number', labels: { en: 'Height' }, min: 100, max: 200, heightFilter: true });
    expect(second.statusCode).toBe(409);
    expect(problemSchemaFor('conflict').parse(second.json())).toMatchObject({ reason: 'height_taken' });
    // The height filter is never made sensitive (its number is copied to discovery).
    expect(code(await patch(first, { sensitive: true }))).toMatchObject({ code: 'height_sensitive', pointer: '/heightFilter' });
    // The column moves when the first field lets go of it.
    expect((await patch(first, { heightFilter: false, filterable: false, active: false })).statusCode).toBe(200);
  });

  it('edits on the revision read: options kept, private for good, sensitive for good, stale refused, nothing written for no change', async () => {
    const field = await choice();
    // Stale.
    const stale = await patch({ id: field.id, rev: field.rev + 1 }, { active: false });
    expect(stale.statusCode).toBe(409);
    expect(problemSchemaFor('conflict').parse(stale.json())).toMatchObject({ reason: 'stale' });
    // An option removed is refused; a new one is numbered after the highest.
    expect(code(await patch(field, { options: [{ id: 1, labels: { en: 'One' }, active: true }] }))).toMatchObject({ code: 'option_missing' });
    const grown = await patch(field, {
      options: [
        { id: 2, labels: { en: 'Two' }, active: false },
        { id: 1, labels: { en: 'One' }, active: true },
        { labels: { en: 'Three' }, active: true },
      ],
    });
    expect(grown.statusCode, grown.body).toBe(200);
    expect(statements(grown)).toBe(3);
    const after = adminFieldResultSchema.parse(grown.json()).field;
    expect(after.options.map((o) => [o.id, o.active])).toEqual([
      [2, false],
      [1, true],
      [3, true],
    ]);
    expect(after.rev).toBe(field.rev + 1);
    const update = (await auditRows(db, { action: 'field.update', targetType: FIELD_TARGET, targetId: field.id })).at(-1)!;
    expect(update.detail).toMatchObject({ changed: ['options'] });
    // The same body again changes nothing: no row, no announcement.
    const version = await h.redis.get(`${h.prefix}cfg:v`);
    const same = await patch(after, { options: after.options.map((o) => ({ id: o.id, labels: o.labels, active: o.active })) });
    expect(same.statusCode).toBe(200);
    expect(adminFieldResultSchema.parse(same.json()).field.rev).toBe(after.rev);
    expect(await auditRows(db, { action: 'field.update', targetType: FIELD_TARGET, targetId: field.id })).toHaveLength(1);
    expect(await h.redis.get(`${h.prefix}cfg:v`)).toBe(version);
    // Private for good; the filter goes with it.
    const filter = await choice({ filterable: true });
    const privateField = adminFieldResultSchema.parse((await patch(filter, { public: false })).json()).field;
    expect(privateField).toMatchObject({ public: false, filterable: false, premiumFilter: false });
    expect(code(await patch(privateField, { public: true }))).toMatchObject({ code: 'private_fixed', pointer: '/public' });
    // Sensitive for good, and never asked at sign-up.
    const asked = await choice({ required: true });
    const sensitive = adminFieldResultSchema.parse((await patch(asked, { sensitive: true })).json()).field;
    expect(sensitive).toMatchObject({ sensitive: true, required: false, purging: true });
    expect(code(await patch(sensitive, { sensitive: false }))).toMatchObject({ code: 'sensitive_fixed' });
    // The key and the kind are not in the body at all.
    expect((await patch(sensitive, { key: 'other' })).statusCode).toBe(400);
    expect((await go('PATCH', '/v1/admin/fields/9999', { baseRev: 1, active: false })).statusCode).toBe(404);
  });

  it('keeps a filter place for the field\'s life and walks the filters once, two minutes after the first save', async () => {
    const field = await choice();
    const filtered = adminFieldResultSchema.parse((await patch(field, { filterable: true })).json()).field;
    const slot = (await row<{ filter_slot: number }>(db, 'SELECT filter_slot FROM profile_field_defs WHERE id = $1', [field.id])).filter_slot;
    expect(slot).toBeGreaterThan(0);
    expect(await h.redis.get(`${h.prefix}cat:dirty`)).not.toBeNull();
    expect(jobs.jobs.filter((j) => j.name === 'fields-resync')).toEqual([
      { queue: 'maint', name: 'fields-resync', id: 'fields-resync', data: {}, options: { delayMs: 120_000, attempts: 3, backoffMs: 60_000, transient: true } },
    ]);
    // Off and on again: the place stays, and a second save adds no second job.
    const off = adminFieldResultSchema.parse((await patch(filtered, { filterable: false })).json()).field;
    await patch(off, { filterable: true });
    expect((await row<{ filter_slot: number }>(db, 'SELECT filter_slot FROM profile_field_defs WHERE id = $1', [field.id])).filter_slot).toBe(slot);
    expect(jobs.jobs.filter((j) => j.name === 'fields-resync')).toHaveLength(1);
    // "Rebuild filters": audited, the walk armed at once.
    jobs.jobs.length = 0;
    const resync = await go('POST', '/v1/admin/fields/resync');
    expect(resync.statusCode).toBe(202);
    expect(statements(resync)).toBe(1);
    expect(jobs.jobs.map((j) => [j.id, j.options.delayMs])).toEqual([['fields-resync', 0]]);
    expect(await auditRows(db, { action: 'field.resync' })).toHaveLength(1);
  });

  it('walks the filters again when a filter is made private or switched off, and makes an existing field a paid filter unless told', async () => {
    const field = await choice();
    // Turned into a filter by an edit: paid, as a new filter is.
    const filter = adminFieldResultSchema.parse((await patch(field, { filterable: true })).json()).field;
    expect(filter.premiumFilter).toBe(true);
    const free = adminFieldResultSchema.parse((await patch(await choice(), { filterable: true, premiumFilter: false })).json()).field;
    expect(free.premiumFilter).toBe(false);
    await h.redis.del(`${h.prefix}cat:dirty`);
    jobs.jobs.length = 0;
    // Made private: it keeps its place, and the walk takes its answers out of discovery.
    expect((await patch(filter, { public: false })).statusCode).toBe(200);
    expect(await h.redis.get(`${h.prefix}cat:dirty`)).not.toBeNull();
    expect(jobs.jobs.filter((j) => j.name === 'fields-resync').map((j) => [j.id, j.options.delayMs])).toEqual([['fields-resync', 120_000]]);
    // Its filter switched off: the same.
    await h.redis.del(`${h.prefix}cat:dirty`);
    jobs.jobs.length = 0;
    expect((await patch(free, { filterable: false })).statusCode).toBe(200);
    expect(await h.redis.get(`${h.prefix}cat:dirty`)).not.toBeNull();
    expect(jobs.jobs.map((j) => j.id)).toEqual(['fields-resync']);
  });

  it('runs "Rebuild filters" now when a save armed the walk, and replaces a job the queue kept as failed', async () => {
    await patch(await choice(), { filterable: true });
    expect(jobs.jobs.map((j) => [j.id, j.options.delayMs])).toEqual([['fields-resync', 120_000]]);
    // Waiting for the quiet time: made to run now.
    expect((await go('POST', '/v1/admin/fields/resync')).statusCode).toBe(202);
    expect(jobs.jobs.map((j) => [j.id, j.options.delayMs])).toEqual([['fields-resync', 0]]);
    // Its attempts used up: the queue keeps it under the fixed id, and a plain add would be swallowed.
    jobs.fail('fields-resync');
    const res = await go('POST', '/v1/admin/fields/resync');
    expect(adminResyncResultSchema.parse(res.json()).sideEffects).toBe('done');
    expect(jobs.jobs.map((j) => [j.id, j.options.delayMs, j.failed ?? false])).toEqual([['fields-resync', 0, false]]);
    // A save after a failed run arms it again too.
    jobs.fail('fields-resync');
    await patch(await choice(), { filterable: true });
    expect(jobs.jobs.map((j) => [j.id, j.options.delayMs, j.failed ?? false])).toEqual([['fields-resync', 120_000, false]]);
  });

  it('bumps the card version at once when a field goes off, and holds a second bump behind the gate', async () => {
    const one = await choice();
    const two = await choice();
    const before = await h.redis.get(`${h.prefix}cfg:catv`);
    await patch(one, { active: false });
    const bumped = await h.redis.get(`${h.prefix}cfg:catv`);
    expect(bumped).not.toBe(before);
    expect(await h.redis.pttl(`${h.prefix}cat:catv:gate`)).toBeGreaterThan(590_000);
    expect(jobs.jobs).toEqual([]);
    // Within ten minutes: no new version, a pending bump, the job armed for when the gate opens.
    await patch(two, { public: false });
    expect(await h.redis.get(`${h.prefix}cfg:catv`)).toBe(bumped);
    expect(await h.redis.get(`${h.prefix}cat:catv:pending`)).toBe('1');
    expect(jobs.jobs.map((j) => j.id)).toEqual(['fields-resync']);
    expect(jobs.jobs[0]!.options.delayMs).toBeGreaterThan(590_000);
    // A field made sensitive meanwhile: the job runs two minutes from now, not behind the gate.
    const sensitive = adminFieldResultSchema.parse((await patch(await choice(), { sensitive: true })).json());
    expect(sensitive.sideEffects).toBe('done');
    expect(jobs.jobs.map((j) => [j.id, j.options.delayMs])).toEqual([['fields-resync', 120_000]]);
  });

  it('shows a cached card only what the catalogue shows', () => {
    const card = {
      v: 3,
      name: 'Sam',
      gender: 1,
      verified: false,
      photos: [],
      prompts: [{ p: 1, a: 'Yes' }, { p: 2, a: 'No' }],
      fields: [{ f: 10, o: 1 }, { f: 11, o: 2 }, { f: 12, n: 180 }, { f: 13, o: 1 }],
    };
    const deps = { publicIds: h.app.publicIds, cities: h.app.cities, media: null };
    const catalogue = {
      fieldsById: new Map([
        [10, { active: true, public: true }],
        [11, { active: true, public: false }],
        [12, { active: false, public: true }],
        // Made sensitive: off every card until the answers given without the consent are deleted.
        [13, { active: true, public: true, purge: true }],
      ]),
      promptsById: new Map([
        [1, { active: true }],
        [2, { active: false }],
      ]),
    };
    const all = renderCard(deps, '123', card, {}, 'en');
    expect(all.fields.map((f) => f.fieldId)).toEqual([10, 11, 12, 13]);
    const shown = renderCard({ ...deps, catalogue }, '123', card, {}, 'en');
    expect(shown.fields.map((f) => f.fieldId)).toEqual([10]);
    expect(shown.prompts.map((p) => p.promptId)).toEqual([1]);
  });

  it('writes a place answer’s name for the reader of the card, and leaves out one the tables no longer hold', () => {
    const card = { v: 1, name: 'Sam', gender: 1, verified: false, photos: [], prompts: [], fields: [{ f: 20, t: 'c:112931' }, { f: 21, t: 'p:4' }, { f: 22, t: 'c:745044' }, { f: 23, t: 'IR' }] };
    const catalogue = {
      fieldsById: new Map(([[20, 'place'], [21, 'place'], [22, 'place'], [23, 'country']] as const).map(([id, kind]) => [id, { active: true, public: true, kind }])),
      promptsById: new Map(),
    };
    const fieldsIn = (locale: 'fa' | 'tr') => renderCard({ publicIds: h.app.publicIds, cities: h.app.cities, media: null, catalogue }, '123', card, {}, locale).fields;
    expect(fieldsIn('fa')).toEqual([
      { fieldId: 20, text: 'c:112931', place: 'تهران' },
      { fieldId: 21, text: 'p:4', place: 'اصفهان' },
      { fieldId: 23, text: 'IR' },
    ]);
    expect(fieldsIn('tr').map((f) => f.place)).toEqual(['Tehran', 'İsfahan', undefined]);
  });

  it('counts what turning off, private or sensitive costs, exactly on a small table', async () => {
    const field = await choice();
    const people = [await seedUser(h, { name: 'Ana' }), await seedUser(h, { name: 'Ben' })];
    await db.sql.query(`INSERT INTO user_consents (user_id, kind, version) VALUES ($1, 4, 1)`, [people[0]!.id]);
    for (const p of people) await db.sql.query(`INSERT INTO profile_field_values (user_id, field_id, opt) VALUES ($1, $2, 1)`, [p.id, field.id]);
    const res = await go('GET', `/v1/admin/fields/${field.id}/impact`);
    expect(res.statusCode).toBe(200);
    expect(statements(res)).toBe(1);
    expect(adminFieldImpactSchema.parse(res.json())).toEqual({
      listed: { count: expect.any(Number) as number, estimate: false, capped: false },
      answers: { count: 2, estimate: false, capped: false },
      withoutConsent: { count: 1, estimate: false, capped: false },
    });
    expect((await go('GET', '/v1/admin/fields/9999/impact')).statusCode).toBe(404);
  });

  it('counts what turning a prompt off costs, in one statement', async () => {
    const made = await go('POST', '/v1/admin/prompts', { texts: { en: 'A habit' } });
    const prompt = adminPromptResultSchema.parse(made.json()).prompt;
    const res = await go('GET', `/v1/admin/prompts/${prompt.id}/impact`);
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(1);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(adminPromptImpactSchema.parse(res.json())).toEqual({ listed: { count: expect.any(Number) as number, estimate: false, capped: false } });
    expect((await go('GET', '/v1/admin/prompts/9999/impact')).statusCode).toBe(404);
    expect((await as(moderator)('GET', `/v1/admin/prompts/${prompt.id}/impact`)).statusCode).toBe(403);
    expect((await as(marketing)('GET', `/v1/admin/prompts/${prompt.id}/impact`)).statusCode).toBe(200);
  });

  it('orders the catalogue by every id, refuses a partial or stale list, and changes nothing for the same order', async () => {
    const list = adminFieldListSchema.parse((await go('GET', '/v1/admin/fields')).json()).items;
    expect(list.length).toBeGreaterThan(2);
    const reversed = list.map((f) => f.id).reverse();
    const res = await go('PUT', '/v1/admin/fields/order', { ids: reversed });
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(3);
    expect(adminFieldOrderResultSchema.parse(res.json()).items.map((f) => f.id)).toEqual(reversed);
    expect(adminFieldListSchema.parse((await go('GET', '/v1/admin/fields')).json()).items.map((f) => f.id)).toEqual(reversed);
    const rows = await auditRows(db, { action: 'field.reorder' });
    expect(rows.at(-1)!.detail).toMatchObject({ after: reversed });
    const partial = await go('PUT', '/v1/admin/fields/order', { ids: reversed.slice(1) });
    expect(partial.statusCode).toBe(409);
    const same = await go('PUT', '/v1/admin/fields/order', { ids: reversed });
    expect(same.statusCode).toBe(200);
    expect(await auditRows(db, { action: 'field.reorder' })).toHaveLength(rows.length);
  });

  it('lets marketing read and not write, and the moderator neither', async () => {
    expect((await as(marketing)('GET', '/v1/admin/fields')).statusCode).toBe(200);
    expect((await as(marketing)('GET', '/v1/admin/prompts')).statusCode).toBe(200);
    expect((await as(marketing)('POST', '/v1/admin/fields', { key: 'nope', kind: 'text', labels: { en: 'No' } })).statusCode).toBe(403);
    expect((await as(marketing)('POST', '/v1/admin/fields/resync')).statusCode).toBe(403);
    expect((await as(moderator)('GET', '/v1/admin/fields')).statusCode).toBe(403);
    const list = await go('GET', '/v1/admin/fields');
    expect(list.statusCode).toBe(200);
    expect(statements(list)).toBe(1);
    expect(list.headers['cache-control']).toBe('no-store');
  });

  it('prompts: text or voice, edits on the revision read, off takes the answers off cards', async () => {
    const res = await go('POST', '/v1/admin/prompts', { texts: { fa: 'یک روز خوب', en: 'A good day' } });
    expect(res.statusCode, res.body).toBe(201);
    expect(statements(res)).toBe(2);
    const { prompt } = adminPromptResultSchema.parse(res.json());
    expect(prompt).toMatchObject({ kind: 'text', active: true, rev: 1, texts: { fa: 'یک روز خوب', en: 'A good day' } });
    expect(await auditRows(db, { action: 'prompt.create', targetType: PROMPT_TARGET, targetId: prompt.id })).toHaveLength(1);
    const voice = await go('POST', '/v1/admin/prompts', { texts: { en: 'Say it' }, kind: 'voice' });
    expect(voice.statusCode, voice.body).toBe(201);
    const spoken = adminPromptResultSchema.parse(voice.json()).prompt;
    expect(spoken).toMatchObject({ kind: 'voice', active: true, texts: { en: 'Say it' } });
    expect((await auditRows(db, { action: 'prompt.create', targetType: PROMPT_TARGET, targetId: spoken.id }))[0]?.detail).toMatchObject({ after: { kind: 'voice' } });
    expect(await row<{ kind: number }>(db, `SELECT kind FROM prompt_defs WHERE id = $1`, [spoken.id])).toEqual({ kind: 2 });
    expect((await go('POST', '/v1/admin/prompts', { texts: { en: 'x'.repeat(121) } })).statusCode).toBe(400);

    const stale = await go('PATCH', `/v1/admin/prompts/${prompt.id}`, { baseRev: 9, active: false });
    expect(problemSchemaFor('conflict').parse(stale.json())).toMatchObject({ reason: 'stale' });
    const off = await go('PATCH', `/v1/admin/prompts/${prompt.id}`, { baseRev: 1, active: false });
    expect(off.statusCode).toBe(200);
    expect(statements(off)).toBe(3);
    expect(adminPromptResultSchema.parse(off.json()).prompt).toMatchObject({ active: false, rev: 2 });
    expect((await auditRows(db, { action: 'prompt.update', targetType: PROMPT_TARGET, targetId: prompt.id })).at(-1)!.detail).toMatchObject({ changed: ['active'] });
    // Off in the app's document; the answer refused for a new one.
    const doc = await config('bazaar', 'en');
    expect(doc.catalog.prompts.map((p) => p.id)).not.toContain(prompt.id);
    const user = await seedUser(h, { name: 'Cy' });
    const answer = await call(h, '/v1/me/profile', { method: 'PATCH', token: user.token, body: { prompts: [{ position: 0, promptId: prompt.id, answer: 'A walk' }] } });
    expect(answer.statusCode).toBe(422);

    const list = adminPromptListSchema.parse((await go('GET', '/v1/admin/prompts')).json()).items;
    await go('POST', '/v1/admin/prompts', { texts: { en: 'Another' } });
    const ids = [...adminPromptListSchema.parse((await go('GET', '/v1/admin/prompts')).json()).items.map((p) => p.id)].reverse();
    const order = await go('PUT', '/v1/admin/prompts/order', { ids });
    expect(order.statusCode).toBe(200);
    expect(statements(order)).toBe(3);
    expect(list.length).toBeGreaterThan(0);
  });

  it('takes effect in the app: number ranges, a field off can be cleared, free filters without the plan, a required field added later', async () => {
    const height = await create({ key: 'height_cm', kind: 'number', min: 120, max: 230, unit: 'cm', heightFilter: true, filterable: true, premiumFilter: false });
    const smoking = await choice({ key: 'smoking', filterable: true });
    const doc = await config('play', 'en');
    expect(doc.catalog.fields.find((f) => f.id === height.id)).toMatchObject({ min: 120, max: 230, unit: 'cm', premium: false, filterable: true });
    const user = await seedUser(h, { name: 'Dee', interestedIn: 2 });
    const profile = (body: Record<string, unknown>) => call(h, '/v1/me/profile', { method: 'PATCH', token: user.token, body });
    const outside = await profile({ fields: [{ fieldId: height.id, number: 250 }] });
    expect(outside.statusCode, outside.body).toBe(422);
    expect((await profile({ fields: [{ fieldId: height.id, number: 180 }] })).statusCode).toBe(200);
    // Turned off: no new answer, but the old one can be cleared.
    await patch(height, { active: false, filterable: false });
    await config('play', 'en');
    expect((await profile({ fields: [{ fieldId: height.id, number: 181 }] })).statusCode).toBe(422);
    expect((await profile({ fields: [{ fieldId: height.id }] })).statusCode).toBe(200);
    expect(await row<{ n: string }>(db, 'SELECT count(*)::text AS n FROM profile_field_values WHERE user_id = $1', [user.id])).toEqual({ n: '0' });
    // A free filter is kept without the plan; a paid one needs it.
    const free = adminFieldResultSchema.parse((await patch(smoking, { premiumFilter: false })).json()).field;
    await config('play', 'en');
    const prefs = (filters: Record<string, number[]>) => call(h, '/v1/me/preferences', { method: 'PATCH', token: user.token, body: { filters } });
    expect((await prefs({ smoking: [1] })).statusCode).toBe(200);
    await patch(free, { premiumFilter: true });
    await config('play', 'en');
    expect((await prefs({ smoking: [1] })).statusCode).toBe(403);
    // A required field added later holds a sign-up at its finish.
    await create({ kind: 'single', options: [{ labels: { en: 'A' } }], required: true });
    await config('play', 'en');
    const newcomer = await seedUser(h, { name: 'Eve', status: 1 });
    const basics = { birthDate: '1995-03-02', gender: 'woman', consents: { terms: 1, privacy: 1, guidelines: 1 } };
    expect((await call(h, '/v1/me/basics', { method: 'PUT', token: newcomer.token, body: basics })).statusCode).toBe(200);
    const finish = await call(h, '/v1/me/profile', { method: 'PATCH', token: newcomer.token, body: { onboardingStep: 30 } });
    expect(finish.statusCode, finish.body).toBe(422);
    const issues = finish.json<{ errors: { code: string; message: string }[] }>().errors;
    expect(issues.filter((issue) => issue.code === 'fields')).toHaveLength(1);
  });
});
