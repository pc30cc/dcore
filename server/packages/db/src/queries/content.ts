import { z } from 'zod';
import { execute, many, maybeOne, one, sql, type SqlFragment } from '../query.js';
import { adminEpochMs, adminRefRow, adminRefSql, msOf } from './adminShared.js';
import { defineQuery } from './define.js';

/**
 * The content catalogues as the admin panel edits them: profile fields,
 * prompts and the text overrides (`i18n_strings`, brand 0), and the history
 * of a text from the audit log. Catalogues are small (at most 200 fields and
 * 500 prompts, both capped at creation) and ordered by hand, so they are
 * read whole; the overrides of one locale are bounded by the text
 * catalogue. Writes take the caller's transaction (its audit row goes in
 * the same one).
 */

const i18n = z.record(z.string(), z.unknown());
const option = z.looseObject({ id: z.number().int().min(1).max(255), i18n: i18n.optional(), active: z.boolean().optional() });

const fieldRow = z.object({
  id: z.number().int().positive(),
  key: z.string(),
  type: z.number().int().min(1).max(5),
  sort: z.number().int(),
  filterSlot: z.number().int().nullable(),
  maxChoices: z.number().int().nullable(),
  active: z.boolean(),
  required: z.boolean(),
  public: z.boolean(),
  filterable: z.boolean(),
  premiumFilter: z.boolean(),
  sensitive: z.boolean(),
  purge: z.boolean(),
  discoveryColumn: z.string().nullable(),
  numMin: z.number().int().nullable(),
  numMax: z.number().int().nullable(),
  unit: z.string().nullable(),
  i18n,
  options: z.array(option).nullable(),
  rev: z.number().int().positive(),
  updatedAtMs: adminEpochMs,
  updatedBy: adminRefRow.nullable(),
});
export type ContentFieldRow = z.infer<typeof fieldRow>;

/** A field as the panel reads it (alias `f`). */
const fieldRowSql = sql`jsonb_build_object(
  'id', f.id, 'key', f.key, 'type', f.type, 'sort', f.sort, 'filterSlot', f.filter_slot, 'maxChoices', f.max_choices,
  'active', f.is_active, 'required', f.is_required, 'public', f.is_public, 'filterable', f.is_filterable,
  'premiumFilter', f.is_premium_filter, 'sensitive', f.is_sensitive, 'purge', f.purge_unconsented,
  'discoveryColumn', f.discovery_column, 'numMin', f.num_min, 'numMax', f.num_max, 'unit', f.unit,
  'i18n', f.i18n, 'options', f.options, 'rev', f.rev,
  'updatedAtMs', ${msOf(sql`f.updated_at`)}, 'updatedBy', ${adminRefSql(sql`f.updated_by`)})`;

/** The catalogue, in its order (`limit` caps the read: the catalogue's own cap plus one). */
export const contentFieldList = defineQuery({ name: 'content.fieldList', statements: 1 }, async (db, limit: number): Promise<ContentFieldRow[]> => {
  const rows = await many<{ item: unknown }>(db, sql`SELECT ${fieldRowSql} AS item FROM profile_field_defs f ORDER BY f.sort, f.id LIMIT ${limit}`);
  return rows.map((r) => fieldRow.parse(r.item));
});

/** What a field's row holds besides its key and its slot (the caller works it out; the rules are checked before and by the table). */
export interface ContentFieldWrite {
  i18n: Record<string, unknown>;
  options: unknown[] | null;
  maxChoices: number | null;
  numMin: number | null;
  numMax: number | null;
  unit: string | null;
  discoveryColumn: string | null;
  required: boolean;
  public: boolean;
  filterable: boolean;
  premiumFilter: boolean;
  sensitive: boolean;
  purge: boolean;
  active: boolean;
}

/** The filter places (profile_field_defs.filter_slot 1..127). */
const FILTER_SLOT_COUNT = 127;

/** The lowest filter place no field holds (NULL when all of them are taken). */
const freeSlotSql = sql`(SELECT min(s)::smallint FROM generate_series(1, ${FILTER_SLOT_COUNT}::integer) s
                          WHERE NOT EXISTS (SELECT 1 FROM profile_field_defs o WHERE o.filter_slot = s))`;

/**
 * A new field, last in the order, with a filter place when it is a choice
 * filter; null when the catalogue holds `max` fields already. A taken key,
 * a taken height column or a filter place taken meanwhile is a unique
 * violation (the caller answers it).
 */
export const contentFieldCreate = defineQuery(
  { name: 'content.fieldCreate', statements: 1 },
  async (tx, input: { key: string; type: number; write: ContentFieldWrite; assignSlot: boolean; adminId: number | null; max: number }): Promise<ContentFieldRow | null> => {
    const w = input.write;
    const row = await maybeOne<{ item: unknown }>(
      tx,
      sql`WITH f AS (
            INSERT INTO profile_field_defs (updated_by, type, sort, filter_slot, max_choices, is_active, is_required, is_public,
                                            is_filterable, is_premium_filter, is_sensitive, purge_unconsented, key, discovery_column,
                                            i18n, options, num_min, num_max, unit)
            SELECT ${input.adminId}::integer, ${input.type}::smallint,
                   (SELECT coalesce(max(o.sort), -1) + 1 FROM profile_field_defs o)::smallint,
                   ${input.assignSlot ? freeSlotSql : sql`NULL::smallint`}, ${w.maxChoices}::smallint, ${w.active}, ${w.required},
                   ${w.public}, ${w.filterable}, ${w.premiumFilter}, ${w.sensitive}, ${w.purge}, ${input.key}::text,
                   ${w.discoveryColumn}::text, ${JSON.stringify(w.i18n)}::jsonb, ${w.options === null ? null : JSON.stringify(w.options)}::jsonb,
                   ${w.numMin}::integer, ${w.numMax}::integer, ${w.unit}::text
             WHERE (SELECT count(o.id) FROM profile_field_defs o) < ${input.max}
            RETURNING *)
          SELECT ${fieldRowSql} AS item FROM f`,
    );
    return row ? fieldRow.parse(row.item) : null;
  },
);

/** The field, locked for the rest of the transaction; null when there is none. */
export const contentFieldLock = defineQuery({ name: 'content.fieldLock', statements: 1 }, async (tx, fieldId: number): Promise<ContentFieldRow | null> => {
  const row = await maybeOne<{ item: unknown }>(tx, sql`SELECT ${fieldRowSql} AS item FROM profile_field_defs f WHERE f.id = ${fieldId}::smallint FOR UPDATE`);
  return row ? fieldRow.parse(row.item) : null;
});

/**
 * Writes the field's new state (its revision bumped) when it differs from
 * the stored one; null when nothing changed. `assignSlot` gives a choice
 * field that has none the lowest free filter place.
 */
export const contentFieldUpdate = defineQuery(
  { name: 'content.fieldUpdate', statements: 1 },
  async (tx, input: { id: number; write: ContentFieldWrite; assignSlot: boolean; adminId: number | null }): Promise<ContentFieldRow | null> => {
    const w = input.write;
    const slot: SqlFragment = input.assignSlot ? sql`coalesce(d.filter_slot, ${freeSlotSql})` : sql`d.filter_slot`;
    const row = await maybeOne<{ item: unknown }>(
      tx,
      sql`WITH f AS (
            UPDATE profile_field_defs d
               SET filter_slot = ${slot}, max_choices = ${w.maxChoices}::smallint, is_active = ${w.active}, is_required = ${w.required},
                   is_public = ${w.public}, is_filterable = ${w.filterable}, is_premium_filter = ${w.premiumFilter},
                   is_sensitive = ${w.sensitive}, purge_unconsented = ${w.purge}, discovery_column = ${w.discoveryColumn}::text,
                   i18n = ${JSON.stringify(w.i18n)}::jsonb, options = ${w.options === null ? null : JSON.stringify(w.options)}::jsonb,
                   num_min = ${w.numMin}::integer, num_max = ${w.numMax}::integer, unit = ${w.unit}::text,
                   rev = d.rev + 1, updated_at = now(), updated_by = ${input.adminId}::integer
             WHERE d.id = ${input.id}::smallint
               AND (${slot}, d.max_choices, d.is_active, d.is_required, d.is_public, d.is_filterable, d.is_premium_filter,
                    d.is_sensitive, d.purge_unconsented, d.discovery_column, d.i18n, d.options, d.num_min, d.num_max, d.unit)
                   IS DISTINCT FROM
                   (d.filter_slot, ${w.maxChoices}::smallint, ${w.active}, ${w.required}, ${w.public}, ${w.filterable}, ${w.premiumFilter},
                    ${w.sensitive}, ${w.purge}, ${w.discoveryColumn}::text, ${JSON.stringify(w.i18n)}::jsonb,
                    ${w.options === null ? null : JSON.stringify(w.options)}::jsonb, ${w.numMin}::integer, ${w.numMax}::integer, ${w.unit}::text)
            RETURNING d.*)
          SELECT ${fieldRowSql} AS item FROM f`,
    );
    return row ? fieldRow.parse(row.item) : null;
  },
);

/** Every field, locked, in id order (a reorder names them all). */
export const contentFieldLockAll = defineQuery({ name: 'content.fieldLockAll', statements: 1 }, async (tx): Promise<ContentFieldRow[]> => {
  const rows = await many<{ item: unknown }>(tx, sql`SELECT ${fieldRowSql} AS item FROM profile_field_defs f ORDER BY f.id FOR UPDATE`);
  return rows.map((r) => fieldRow.parse(r.item));
});

/** Gives each id its place in `ids` (0, 1, ...) where it differs; the number of rows moved. */
export const contentFieldOrder = defineQuery({ name: 'content.fieldOrder', statements: 1 }, async (tx, ids: readonly number[]): Promise<number> => {
  const rows = await many<{ id: number }>(
    tx,
    sql`UPDATE profile_field_defs d SET sort = (o.n - 1)::smallint
          FROM unnest(${ids}::smallint[]) WITH ORDINALITY AS o(id, n)
         WHERE d.id = o.id AND d.sort <> o.n - 1
        RETURNING d.id`,
  );
  return rows.length;
});

// ─── A field change's cost, for the panel's confirms ──────────────────────

/** Discovery up to this size is counted exactly; above it `pg_class.reltuples` gives an estimate (a cost line only). */
export const CONTENT_EXACT_BYTES = 16 * 1024 * 1024;
/** Answers are always counted, up to this many (an index-only walk of `profile_field_values_field_idx`); more reads as "more than". */
export const CONTENT_COUNT_CAP = 100_000;

const countRow = z.object({ count: z.coerce.number().int().min(0), estimate: z.boolean(), capped: z.boolean() });
export const contentFieldImpactSchema = z.object({ found: z.boolean(), listed: countRow, answers: countRow, withoutConsent: countRow });
export type ContentFieldImpact = z.infer<typeof contentFieldImpactSchema>;

/**
 * The people in decks (discovery rows: each one's filter row and card are
 * rebuilt when the field goes off or private), the field's answers, and the
 * answers of people without the sensitive-fields consent (what making it
 * sensitive deletes). One statement. The answers are counted, never
 * estimated (the sensitive confirm names what an irreversible delete
 * removes): a walk of the field's index entries, stopped past `cap`, with
 * one consent probe per answer. Discovery is counted while it is at most
 * `exactBytes`, else read from `pg_class.reltuples`.
 */
export const contentFieldImpact = defineQuery(
  { name: 'content.fieldImpact', statements: 1 },
  async (db, fieldId: number, sensitiveConsent: number, exactBytes: number = CONTENT_EXACT_BYTES, cap: number = CONTENT_COUNT_CAP): Promise<ContentFieldImpact> => {
    const noConsent = sql`NOT EXISTS (SELECT 1 FROM user_consents k
                                       WHERE k.user_id = v.user_id AND k.kind = ${sensitiveConsent}::smallint AND k.withdrawn_at IS NULL)`;
    const capped = (where: SqlFragment) =>
      sql`(SELECT count(s.one) FROM (SELECT 1 AS one FROM profile_field_values v WHERE v.field_id = ${fieldId}::smallint AND ${where} LIMIT ${cap + 1}::integer) s)`;
    const counted = (n: SqlFragment) => sql`jsonb_build_object('estimate', false, 'capped', ${n} > ${cap}::integer, 'count', least(${n}, ${cap}::integer))`;
    const row = await one<{ impact: unknown }>(
      db,
      sql`WITH s AS (SELECT pg_relation_size('discovery') <= ${exactBytes}::bigint AS listed_exact),
               n AS (SELECT ${capped(sql`true`)} AS answers, ${capped(noConsent)} AS without_consent)
          SELECT jsonb_build_object(
                   'found', EXISTS (SELECT 1 FROM profile_field_defs f WHERE f.id = ${fieldId}::smallint),
                   'listed', jsonb_build_object('estimate', NOT s.listed_exact, 'capped', false, 'count',
                      CASE WHEN s.listed_exact THEN (SELECT count(d.user_id) FROM discovery d)
                           ELSE (SELECT round(greatest(c.reltuples, 0)) FROM pg_class c WHERE c.oid = 'discovery'::regclass) END),
                   'answers', ${counted(sql`n.answers`)},
                   'withoutConsent', ${counted(sql`n.without_consent`)}) AS impact
            FROM s, n`,
    );
    return contentFieldImpactSchema.parse(row.impact);
  },
);

/** What turning a prompt off costs (the people in decks whose cached cards are rebuilt): counted while discovery is small, else estimated. */
export const contentPromptImpact = defineQuery(
  { name: 'content.promptImpact', statements: 1 },
  async (db, promptId: number, exactBytes: number = CONTENT_EXACT_BYTES): Promise<{ found: boolean; listed: z.infer<typeof countRow> }> => {
    const row = await one<{ impact: unknown }>(
      db,
      sql`SELECT jsonb_build_object(
                   'found', EXISTS (SELECT 1 FROM prompt_defs p WHERE p.id = ${promptId}::smallint),
                   'listed', jsonb_build_object('estimate', NOT s.listed_exact, 'capped', false, 'count',
                      CASE WHEN s.listed_exact THEN (SELECT count(d.user_id) FROM discovery d)
                           ELSE (SELECT round(greatest(c.reltuples, 0)) FROM pg_class c WHERE c.oid = 'discovery'::regclass) END)) AS impact
            FROM (SELECT pg_relation_size('discovery') <= ${exactBytes}::bigint AS listed_exact) s`,
    );
    return z.object({ found: z.boolean(), listed: countRow }).parse(row.impact);
  },
);

// ─── Prompts ─────────────────────────────────────────────────────────────

const promptRow = z.object({
  id: z.number().int().positive(),
  kind: z.number().int().min(1).max(2),
  sort: z.number().int(),
  active: z.boolean(),
  i18n,
  rev: z.number().int().positive(),
  updatedAtMs: adminEpochMs,
  updatedBy: adminRefRow.nullable(),
});
export type ContentPromptRow = z.infer<typeof promptRow>;

const promptRowSql = sql`jsonb_build_object(
  'id', p.id, 'kind', p.kind, 'sort', p.sort, 'active', p.is_active, 'i18n', p.i18n, 'rev', p.rev,
  'updatedAtMs', ${msOf(sql`p.updated_at`)}, 'updatedBy', ${adminRefSql(sql`p.updated_by`)})`;

export const contentPromptList = defineQuery({ name: 'content.promptList', statements: 1 }, async (db, limit: number): Promise<ContentPromptRow[]> => {
  const rows = await many<{ item: unknown }>(db, sql`SELECT ${promptRowSql} AS item FROM prompt_defs p ORDER BY p.sort, p.id LIMIT ${limit}`);
  return rows.map((r) => promptRow.parse(r.item));
});

/** A new prompt, last in the order; null when the catalogue holds `max` prompts already. */
export const contentPromptCreate = defineQuery(
  { name: 'content.promptCreate', statements: 1 },
  async (tx, input: { kind: number; i18n: Record<string, unknown>; active: boolean; adminId: number | null; max: number }): Promise<ContentPromptRow | null> => {
    const row = await maybeOne<{ item: unknown }>(
      tx,
      sql`WITH p AS (
            INSERT INTO prompt_defs (updated_by, kind, sort, is_active, i18n)
            SELECT ${input.adminId}::integer, ${input.kind}::smallint, (SELECT coalesce(max(o.sort), -1) + 1 FROM prompt_defs o)::smallint,
                   ${input.active}, ${JSON.stringify(input.i18n)}::jsonb
             WHERE (SELECT count(o.id) FROM prompt_defs o) < ${input.max}
            RETURNING *)
          SELECT ${promptRowSql} AS item FROM p`,
    );
    return row ? promptRow.parse(row.item) : null;
  },
);

export const contentPromptLock = defineQuery({ name: 'content.promptLock', statements: 1 }, async (tx, promptId: number): Promise<ContentPromptRow | null> => {
  const row = await maybeOne<{ item: unknown }>(tx, sql`SELECT ${promptRowSql} AS item FROM prompt_defs p WHERE p.id = ${promptId}::smallint FOR UPDATE`);
  return row ? promptRow.parse(row.item) : null;
});

/** The prompt's texts and switch, when they differ from the stored ones (revision bumped); null when nothing changed. */
export const contentPromptUpdate = defineQuery(
  { name: 'content.promptUpdate', statements: 1 },
  async (tx, input: { id: number; i18n: Record<string, unknown>; active: boolean; adminId: number | null }): Promise<ContentPromptRow | null> => {
    const row = await maybeOne<{ item: unknown }>(
      tx,
      sql`WITH p AS (
            UPDATE prompt_defs d SET i18n = ${JSON.stringify(input.i18n)}::jsonb, is_active = ${input.active},
                                     rev = d.rev + 1, updated_at = now(), updated_by = ${input.adminId}::integer
             WHERE d.id = ${input.id}::smallint AND (d.i18n, d.is_active) IS DISTINCT FROM (${JSON.stringify(input.i18n)}::jsonb, ${input.active})
            RETURNING d.*)
          SELECT ${promptRowSql} AS item FROM p`,
    );
    return row ? promptRow.parse(row.item) : null;
  },
);

export const contentPromptLockAll = defineQuery({ name: 'content.promptLockAll', statements: 1 }, async (tx): Promise<ContentPromptRow[]> => {
  const rows = await many<{ item: unknown }>(tx, sql`SELECT ${promptRowSql} AS item FROM prompt_defs p ORDER BY p.id FOR UPDATE`);
  return rows.map((r) => promptRow.parse(r.item));
});

export const contentPromptOrder = defineQuery({ name: 'content.promptOrder', statements: 1 }, async (tx, ids: readonly number[]): Promise<number> => {
  const rows = await many<{ id: number }>(
    tx,
    sql`UPDATE prompt_defs d SET sort = (o.n - 1)::smallint
          FROM unnest(${ids}::smallint[]) WITH ORDINALITY AS o(id, n)
         WHERE d.id = o.id AND d.sort <> o.n - 1
        RETURNING d.id`,
  );
  return rows.length;
});

// ─── The starter list ─────────────────────────────────────────────────────

/** A starter field as the panel's create path left it (the rules are checked before and by the table). */
export interface ContentStarterField {
  key: string;
  type: number;
  write: ContentFieldWrite;
  /** A choice filter: it takes the next free filter place, or is left out when none is free. */
  assignSlot: boolean;
}

/**
 * Adds the starter fields and prompts that are missing (three statements):
 * both catalogues are locked against other writes for the rest of the
 * transaction (reads go on), then the fields whose key no field has and
 * whose discovery column no field holds are added after the existing ones,
 * in the given order, while the catalogue holds fewer than `maxFields`,
 * each choice filter taking the lowest filter place no field holds (in the
 * given order; one left without a place is not added); then the prompts,
 * in the given order, only when the prompt catalogue holds none. Returns
 * what was added, fields and prompts each in their order.
 */
export const contentStarterLoad = defineQuery(
  { name: 'content.starterLoad', statements: 3 },
  async (
    tx,
    input: {
      fields: readonly ContentStarterField[];
      prompts: readonly { kind: number; i18n: Record<string, unknown> }[];
      adminId: number | null;
      maxFields: number;
    },
  ): Promise<{ fields: ContentFieldRow[]; prompts: ContentPromptRow[] }> => {
    await execute(tx, sql`LOCK TABLE profile_field_defs, prompt_defs IN SHARE ROW EXCLUSIVE MODE`);
    const given = input.fields.map((f, index) => ({
      n: index + 1,
      key: f.key,
      type: f.type,
      slot: f.assignSlot,
      max_choices: f.write.maxChoices,
      is_active: f.write.active,
      is_required: f.write.required,
      is_public: f.write.public,
      is_filterable: f.write.filterable,
      is_premium_filter: f.write.premiumFilter,
      is_sensitive: f.write.sensitive,
      purge_unconsented: f.write.purge,
      discovery_column: f.write.discoveryColumn,
      i18n: f.write.i18n,
      options: f.write.options,
      num_min: f.write.numMin,
      num_max: f.write.numMax,
      unit: f.write.unit,
    }));
    const fieldRows = await many<{ item: unknown }>(
      tx,
      sql`WITH given AS (
            SELECT g.*
              FROM jsonb_to_recordset(${JSON.stringify(given)}::jsonb) AS g(
                     n integer, key text, type smallint, slot boolean, max_choices smallint, is_active boolean, is_required boolean,
                     is_public boolean, is_filterable boolean, is_premium_filter boolean, is_sensitive boolean, purge_unconsented boolean,
                     discovery_column text, i18n jsonb, options jsonb, num_min integer, num_max integer, unit text)),
          fresh AS (
            SELECT g.*, row_number() OVER (PARTITION BY g.slot ORDER BY g.n) AS slot_place
              FROM given g
             WHERE NOT EXISTS (SELECT 1 FROM profile_field_defs o WHERE o.key = g.key)
               AND (g.discovery_column IS NULL OR NOT EXISTS (SELECT 1 FROM profile_field_defs o WHERE o.discovery_column = g.discovery_column))),
          free AS (
            SELECT s::smallint AS filter_slot, row_number() OVER (ORDER BY s) AS slot_place
              FROM generate_series(1, ${FILTER_SLOT_COUNT}::integer) s
             WHERE NOT EXISTS (SELECT 1 FROM profile_field_defs o WHERE o.filter_slot = s)),
          -- Filters take the free places first (in list order); one left without a place is dropped before the
          -- room is counted, so it never uses up a place in the catalogue.
          slotted AS (
            SELECT x.*, fr.filter_slot, row_number() OVER (ORDER BY x.n) AS sort_place
              FROM fresh x LEFT JOIN free fr ON x.slot AND fr.slot_place = x.slot_place
             WHERE NOT x.slot OR fr.filter_slot IS NOT NULL),
          placed AS (
            SELECT p.*
              FROM slotted p
             WHERE p.sort_place <= ${input.maxFields}::integer - (SELECT count(o.id) FROM profile_field_defs o)),
          f AS (
            INSERT INTO profile_field_defs (updated_by, type, sort, filter_slot, max_choices, is_active, is_required, is_public,
                                            is_filterable, is_premium_filter, is_sensitive, purge_unconsented, key, discovery_column,
                                            i18n, options, num_min, num_max, unit)
            SELECT ${input.adminId}::integer, p.type, ((SELECT coalesce(max(o.sort), -1) FROM profile_field_defs o) + p.sort_place)::smallint,
                   p.filter_slot, p.max_choices, p.is_active, p.is_required, p.is_public, p.is_filterable, p.is_premium_filter,
                   p.is_sensitive, p.purge_unconsented, p.key, p.discovery_column, p.i18n, p.options, p.num_min, p.num_max, p.unit
              FROM placed p
             ORDER BY p.n
            RETURNING *)
          SELECT ${fieldRowSql} AS item FROM f ORDER BY f.sort, f.id`,
    );
    const prompts = input.prompts.map((p, index) => ({ n: index + 1, kind: p.kind, i18n: p.i18n }));
    const promptRows = await many<{ item: unknown }>(
      tx,
      sql`WITH p AS (
            INSERT INTO prompt_defs (updated_by, kind, sort, is_active, i18n)
            SELECT ${input.adminId}::integer, g.kind, (g.n - 1)::smallint, true, g.i18n
              FROM jsonb_to_recordset(${JSON.stringify(prompts)}::jsonb) AS g(n integer, kind smallint, i18n jsonb)
             WHERE NOT EXISTS (SELECT 1 FROM prompt_defs o)
             ORDER BY g.n
            RETURNING *)
          SELECT ${promptRowSql} AS item FROM p ORDER BY p.sort, p.id`,
    );
    return { fields: fieldRows.map((r) => fieldRow.parse(r.item)), prompts: promptRows.map((r) => promptRow.parse(r.item)) };
  },
);

// ─── Text overrides (brand 0) ─────────────────────────────────────────────

const textRow = z.object({ key: z.string(), value: z.string(), updatedAtMs: adminEpochMs, updatedBy: adminRefRow.nullable() });
export type ContentTextRow = z.infer<typeof textRow>;

const textRowSql = sql`jsonb_build_object('key', s.key, 'value', s.value, 'updatedAtMs', ${msOf(sql`s.updated_at`)}, 'updatedBy', ${adminRefSql(sql`s.updated_by`)})`;

/** Every shared override of one locale, by key (the primary key's range; bounded by the text catalogue, capped by `limit`). */
export const contentTextRows = defineQuery({ name: 'content.textRows', statements: 1 }, async (db, locale: string, limit: number): Promise<ContentTextRow[]> => {
  const rows = await many<{ item: unknown }>(
    db,
    sql`SELECT ${textRowSql} AS item FROM i18n_strings s WHERE s.brand_id = 0 AND s.locale = ${locale} ORDER BY s.key LIMIT ${limit}`,
  );
  return rows.map((r) => textRow.parse(r.item));
});

/**
 * Stores an override (one statement): the row before is read under a lock,
 * the new value written only when it differs. `after` null: the same value
 * was stored already. `siblings`: the stored rows of these keys as they were
 * before the statement (the other variants of the same text).
 */
export const contentTextSet = defineQuery(
  { name: 'content.textSet', statements: 1 },
  async (
    tx,
    input: { locale: string; key: string; value: string; adminId: number | null; siblings?: readonly string[] },
  ): Promise<{ before: string | null; after: ContentTextRow | null; siblings: ContentTextRow[] }> => {
    const row = await one<{ before: string | null; after: unknown; siblings: unknown[] | null }>(
      tx,
      sql`WITH old AS (SELECT value FROM i18n_strings WHERE brand_id = 0 AND locale = ${input.locale} AND key = ${input.key} FOR UPDATE),
               s AS (INSERT INTO i18n_strings AS t (brand_id, locale, key, value, updated_by)
                     VALUES (0, ${input.locale}, ${input.key}, ${input.value}, ${input.adminId}::integer)
                     ON CONFLICT (brand_id, locale, key) DO UPDATE
                        SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by
                      WHERE t.value IS DISTINCT FROM EXCLUDED.value
                     RETURNING t.key, t.value, t.updated_at, t.updated_by)
          SELECT (SELECT value FROM old) AS before, (SELECT ${textRowSql} FROM s) AS after,
                 (SELECT jsonb_agg(${textRowSql} ORDER BY s.key) FROM i18n_strings s
                   WHERE s.brand_id = 0 AND s.locale = ${input.locale} AND s.key = ANY(${[...(input.siblings ?? [])]}::text[])) AS siblings`,
    );
    return { before: row.before, after: row.after === null ? null : textRow.parse(row.after), siblings: (row.siblings ?? []).map((r) => textRow.parse(r)) };
  },
);

/** Removes an override; the value it held, or null when there was none. */
export const contentTextDelete = defineQuery(
  { name: 'content.textDelete', statements: 1 },
  async (tx, locale: string, key: string): Promise<string | null> => {
    const row = await maybeOne<{ value: string }>(tx, sql`DELETE FROM i18n_strings WHERE brand_id = 0 AND locale = ${locale} AND key = ${key} RETURNING value`);
    return row?.value ?? null;
  },
);

const historyRow = z.object({
  id: z.string(),
  atMs: adminEpochMs,
  action: z.string(),
  before: z.string().nullable(),
  after: z.string().nullable(),
  admin: adminRefRow.nullable(),
});
export type ContentTextHistoryRow = z.infer<typeof historyRow>;

/**
 * The audit rows of one text, newest first: the target index
 * (`audit_log_target_idx`: type 13 and the text's id), `detail` matched on
 * its locale and key as well (a hashed target id may be shared).
 */
export const contentTextHistory = defineQuery(
  { name: 'content.textHistory', statements: 1 },
  async (db, input: { targetType: number; targetId: string; locale: string; key: string; beforeId: string | null; limit: number }): Promise<ContentTextHistoryRow[]> => {
    const rows = await many<{ item: unknown }>(
      db,
      sql`SELECT jsonb_build_object('id', l.id::text, 'atMs', ${msOf(sql`id_time(l.id)`)}, 'action', l.action, 'before', l.detail->>'before', 'after', l.detail->>'after',
                                    'admin', ${adminRefSql(sql`l.admin_id`)}) AS item
            FROM audit_log l
           WHERE l.target_type = ${input.targetType}::smallint AND l.target_id = ${input.targetId}::bigint
             AND (${input.beforeId}::bigint IS NULL OR l.id < ${input.beforeId}::bigint)
             AND l.detail->>'locale' = ${input.locale} AND l.detail->>'key' = ${input.key}
           ORDER BY l.id DESC
           LIMIT ${input.limit}`,
    );
    return rows.map((r) => historyRow.parse(r.item));
  },
);
