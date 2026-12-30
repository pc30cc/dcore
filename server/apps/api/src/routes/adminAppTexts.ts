import { contentTextDelete, contentTextHistory, contentTextRows, contentTextSet, type ContentTextRow } from '@app/db';
import {
  adminAppTextHistoryQuerySchema,
  adminAppTextHistorySchema,
  adminAppTextListQuerySchema,
  adminAppTextPageSchema,
  adminAppTextParamsSchema,
  adminAppTextResultSchema,
  adminAppTextSetSchema,
  appStores,
  appTextGroups,
  auditTarget,
  checkOverride,
  keptParts,
  wireTime,
  type AdminAppText,
  type AppStore,
  type Locale,
} from '@app/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { adminWrite } from '../admin/audit.js';
import { catalogueEffects } from '../admin/contentEffects.js';
import { pageOf, readCursorKey } from '../admin/cursors.js';
import { fieldInvalid } from '../admin/problems.js';
import { adminRefOf } from '../admin/refs.js';
import { i18nTargetId } from '../admin/textTarget.js';
import { HttpProblem } from '../lib/problem.js';
import { textCatalogue, type TextEntry } from '../services/textCatalogue.js';
import { adminIdOf } from './adminAuth.js';

/**
 * The app's and the server's texts in the admin panel (shared rows, brand 0):
 *
 *   GET    /v1/admin/i18n?locale=&q=&group=&changed=&cursor=   every text of the catalogue, with its override
 *   PUT    /v1/admin/i18n/{locale}/{key}                        an override → the text
 *   DELETE /v1/admin/i18n/{locale}/{key}                        back to the default → 204
 *   GET    /v1/admin/i18n/{locale}/{key}/history               its changes, newest first (audit log)
 *
 * `key` is `app.<name>` (every build), `app.<store>.<name>` (one build) or a
 * server key (`push.match.title`). An override keeps its default's format
 * specifiers or placeholders, names no store unless it reaches that store's
 * build only, and never replaces a consent, legal, deletion or payment
 * text (422 `text_locked`). A sentence with a number keeps its number (422
 * `number_missing`) and is one text for every number; where the language
 * words it another way for one, those words are a text of their own
 * (`app.<name>__one`). The list is the catalogue (about 1,600 texts) held in
 * memory, merged with one read of the locale's overrides, and paged by its
 * own order.
 */

const textCursor = z.object({ g: z.number().int().min(0), k: z.string() });
/** A locale's overrides are bounded by the catalogue; the read stops here anyway. */
const ROWS_CAP = 5_000;

const digitPairs = (digits: string) => [...digits].map((d, i): [string, string] => [d, String(i)]);
const DIGITS: Readonly<Record<string, string>> = Object.fromEntries([...digitPairs('۰۱۲۳۴۵۶۷۸۹'), ...digitPairs('٠١٢٣٤٥٦٧٨٩')]);
/** Case and digits folded, so a search in any script's digits finds the text. */
function fold(text: string): string {
  return text.replace(/[۰-۹٠-٩]/g, (d) => DIGITS[d] ?? d).toLocaleLowerCase('en');
}

const groupIndex = new Map(appTextGroups.map((group, index) => [group, index]));

interface Overrides {
  shared: ContentTextRow | null;
  stores: Partial<Record<AppStore, ContentTextRow>>;
}

function overrideOf(row: ContentTextRow) {
  return { value: row.value, updatedAt: wireTime(row.updatedAtMs), updatedBy: adminRefOf(row.updatedBy) };
}

function textOf(entry: TextEntry | null, key: string, locale: Locale, overrides: Overrides, fallbackGroup: TextEntry['group'] = 'general'): AdminAppText {
  const storeDefaults: AdminAppText['storeDefaults'] = {};
  const storeOverrides: AdminAppText['storeOverrides'] = {};
  for (const store of appStores) {
    const own = entry?.storeDefaults[store];
    if (own) storeDefaults[store] = own[locale];
    const row = overrides.stores[store];
    if (row) storeOverrides[store] = overrideOf(row);
  }
  const defaultText = entry ? entry.defaults[locale] : null;
  return {
    key,
    group: entry?.group ?? fallbackGroup,
    source: entry?.source ?? (key.startsWith('app.') ? 'app' : 'server'),
    flavor: entry?.flavor ?? null,
    default: defaultText,
    storeDefaults,
    override: overrides.shared ? overrideOf(overrides.shared) : null,
    storeOverrides,
    placeholders: entry ? keptParts(entry.defaults.en, entry.kind) : [],
    max: entry?.max ?? 4_000,
    locked: entry?.locked ?? false,
    count: entry?.count ?? null,
  };
}

/** The keys an entry's overrides are stored under. */
function keysOf(entry: TextEntry): string[] {
  if (entry.source !== 'app' || entry.name === null) return [entry.key];
  return [entry.key, ...entry.reaches.map((store) => `app.${store}.${entry.name!}`)];
}

export const adminAppTextRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];
  const read = app.requirePermission('content.read');
  const write = app.requirePermission('content.write');
  const catalogue = textCatalogue();

  /** The entry a key belongs to, and its stored overrides out of `rows`. */
  function group(rows: readonly ContentTextRow[]): { entry: TextEntry | null; key: string; overrides: Overrides }[] {
    const byEntry = new Map<string, { entry: TextEntry | null; key: string; overrides: Overrides }>();
    for (const entry of catalogue.entries) byEntry.set(entry.key, { entry, key: entry.key, overrides: { shared: null, stores: {} } });
    for (const row of rows) {
      const resolved = catalogue.resolve(row.key);
      if (resolved) {
        const slot = byEntry.get(resolved.entry.key)!;
        if (resolved.store) slot.overrides.stores[resolved.store] = row;
        else slot.overrides.shared = row;
      } else {
        // An override of a text this build no longer has: listed, so it can be reset.
        byEntry.set(row.key, { entry: null, key: row.key, overrides: { shared: row, stores: {} } });
      }
    }
    return [...byEntry.values()];
  }

  app.get(
    '/v1/admin/i18n',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'Texts of the app and the server, with their overrides', querystring: adminAppTextListQuerySchema, response: { 200: adminAppTextPageSchema } },
    },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const { locale, q, group: onlyGroup, changed, cursor, limit } = request.query;
      const after = readCursorKey(textCursor, cursor);
      const rows = await contentTextRows(app.pg, locale, ROWS_CAP);
      const needle = q === undefined ? null : fold(q);
      const items = group(rows)
        // Words this language never reads are left out, unless some were stored before (they can be reset).
        .filter((slot) => !slot.entry?.unread.includes(locale) || slot.overrides.shared !== null || Object.keys(slot.overrides.stores).length > 0)
        .map((slot) => ({ slot, text: textOf(slot.entry, slot.key, locale, slot.overrides) }))
        .filter(({ text }) => onlyGroup === undefined || text.group === onlyGroup)
        .filter(({ text }) => changed === undefined || text.override !== null || Object.keys(text.storeOverrides).length > 0)
        .filter(({ text }) => {
          if (needle === null) return true;
          const haystack = [
            text.key,
            text.default ?? '',
            text.override?.value ?? '',
            ...Object.values(text.storeOverrides).map((o) => o?.value ?? ''),
            ...Object.values(text.storeDefaults).map((d) => d ?? ''),
          ];
          return haystack.some((value) => fold(value).includes(needle));
        })
        .map(({ text }) => ({ text, g: groupIndex.get(text.group) ?? 0 }))
        .sort((a, b) => a.g - b.g || (a.text.key < b.text.key ? -1 : a.text.key > b.text.key ? 1 : 0))
        .filter(({ text, g }) => after === null || g > after.g || (g === after.g && text.key > after.k));
      return pageOf(items.slice(0, limit + 1), limit, (item) => item.text, (item) => ({ g: item.g, k: item.text.key }));
    },
  );

  /** The key's catalogue entry and the rules its override must keep; 404 for a key the catalogue lacks, or this language never reads. */
  function resolved(key: string, locale: Locale) {
    const found = catalogue.resolve(key);
    if (!found || found.entry.unread.includes(locale)) throw new HttpProblem('not_found', { detail: 'No such text.' });
    if (found.entry.locked) {
      throw new HttpProblem('field_invalid', {
        detail: 'This text is never overridden.',
        errors: [{ in: 'params', pointer: '/key', code: 'text_locked', message: 'consent, legal, deletion and payment texts keep their wording' }],
      });
    }
    return found;
  }

  app.put(
    '/v1/admin/i18n/:locale/:key',
    {
      preHandler: write,
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Override a text in one language', params: adminAppTextParamsSchema, body: adminAppTextSetSchema, response: { 200: adminAppTextResultSchema } },
    },
    async (request) => {
      const { locale, key } = request.params;
      const value = request.body.value;
      const found = resolved(key, locale);
      const check = checkOverride({
        defaultText: found.defaultOf('en'),
        localeDefault: found.defaultOf(locale),
        value,
        kind: found.entry.kind,
        max: found.entry.max,
        reaches: found.reaches,
        counted: found.entry.count !== null,
      });
      if (!check.ok) throw fieldInvalid('/value', check.code, `The text cannot be stored (${check.code}).`);
      const adminId = adminIdOf(request);
      const outcome = await adminWrite(app, request, async (tx, trail) => {
        const written = await contentTextSet(tx, { locale, key, value, adminId, siblings: keysOf(found.entry) });
        if (written.after === null) trail.unchanged();
        else {
          trail.record({
            action: 'app_text.set',
            target: 'i18n_string',
            targetId: i18nTargetId(locale, key),
            detail: { locale, key, before: written.before, after: written.after.value },
          });
        }
        return written;
      });
      // The stored rows of the text's variants: the one just written, else the one found as it was.
      const rows = [...outcome.siblings.filter((row) => !(outcome.after && row.key === key)), ...(outcome.after ? [outcome.after] : [])];
      const overrides: Overrides = { shared: null, stores: {} };
      for (const row of rows) {
        const store = catalogue.resolve(row.key)?.store ?? null;
        if (store) overrides.stores[store] = row;
        else overrides.shared = row;
      }
      const sideEffects = outcome.after ? await catalogueEffects(app, request, { announce: true }) : 'done';
      return { text: textOf(found.entry, found.entry.key, locale, overrides), sideEffects };
    },
  );

  app.delete(
    '/v1/admin/i18n/:locale/:key',
    {
      preHandler: write,
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Use the default text again', params: adminAppTextParamsSchema },
    },
    async (request, reply) => {
      const { locale, key } = request.params;
      await adminWrite(app, request, async (tx, trail) => {
        const before = await contentTextDelete(tx, locale, key);
        if (before === null) throw new HttpProblem('not_found', { detail: 'No change to reset.' });
        trail.record({ action: 'app_text.reset', target: 'i18n_string', targetId: i18nTargetId(locale, key), detail: { locale, key, before, after: null } });
      });
      await catalogueEffects(app, request, { announce: true });
      return reply.code(204).send();
    },
  );

  const historyCursor = z.object({ id: z.string().regex(/^[1-9][0-9]{0,18}$/) });

  app.get(
    '/v1/admin/i18n/:locale/:key/history',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: {
        tags,
        summary: 'The changes of a text, newest first',
        params: adminAppTextParamsSchema,
        querystring: adminAppTextHistoryQuerySchema,
        response: { 200: adminAppTextHistorySchema },
      },
    },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const { locale, key } = request.params;
      const { cursor, limit } = request.query;
      const before = readCursorKey(historyCursor, cursor);
      const rows = await contentTextHistory(app.pg, {
        targetType: auditTarget.code('i18n_string'),
        targetId: i18nTargetId(locale, key),
        locale,
        key,
        beforeId: before?.id ?? null,
        limit: limit + 1,
      });
      return pageOf(
        rows,
        limit,
        (row) => ({
          id: row.id,
          at: wireTime(row.atMs),
          admin: adminRefOf(row.admin),
          action: row.action === 'app_text.reset' ? ('app_text.reset' as const) : ('app_text.set' as const),
          before: row.before,
          after: row.after,
        }),
        (row) => ({ id: row.id }),
      );
    },
  );
};
