import {
  adminAnnouncementCopy,
  adminAnnouncementDelete,
  adminAnnouncementEnd,
  adminAnnouncementGet,
  adminAnnouncementInsert,
  adminAnnouncementList,
  adminAnnouncementPublish,
  adminAnnouncementUpdate,
  type AnnouncementChange,
  type AnnouncementPatch,
  type AnnouncementRow,
  type AnnouncementValues,
} from '@app/db';
import {
  ANNOUNCEMENT_LIMITS,
  adminAnnouncementCreateSchema,
  adminAnnouncementListQuerySchema,
  adminAnnouncementPageSchema,
  adminAnnouncementParamsSchema,
  adminAnnouncementResultSchema,
  adminAnnouncementRevSchema,
  adminAnnouncementUpdateSchema,
  announcementAudienceStoredSchema,
  announcementEvents,
  announcementIdSchema,
  announcementKind,
  announcementLanguages,
  announcementStatus,
  announcementTextNamesStore,
  announcementTextsStoredSchema,
  campaignIdFits,
  campaignLinkSchema,
  locales,
  store as storeCodes,
  wireTime,
  type AdminAnnouncement,
  type AnnouncementAudience,
  type AnnouncementCounts,
  type AnnouncementKind,
  type AnnouncementTexts,
  type CampaignLinkWire,
} from '@app/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf, adminWrite } from '../admin/audit.js';
import { stableJson } from '../admin/configRules.js';
import { pageOf, readCursorKey } from '../admin/cursors.js';
import { fieldsInvalid } from '../admin/growth.js';
import { adminConflict } from '../admin/problems.js';
import { adminRefOf } from '../admin/refs.js';
import { dbErrorInfo } from '../lib/dbErrors.js';
import { HttpProblem } from '../lib/problem.js';

/**
 * In-app announcements (a banner or a dialog the app shows):
 *
 *   GET    /v1/admin/announcements               campaigns.read   newest first, ?status=draft|published|ended
 *   GET    /v1/admin/announcements/{id}          campaigns.read   with about how many people saw, tapped and closed it
 *   POST   /v1/admin/announcements               campaigns.write  a draft (or a copy of another announcement)
 *   PATCH  /v1/admin/announcements/{id}          campaigns.write  a draft's or a published one's fields, at its rev
 *   POST   /v1/admin/announcements/{id}/publish  campaigns.write  the draft is checked whole and published
 *   POST   /v1/admin/announcements/{id}/end      campaigns.write  a published one ends (final)
 *   DELETE /v1/admin/announcements/{id}          campaigns.write  a draft only
 *
 * The live ones (published, not past their end; at most 10, the table's
 * trigger) reach the apps through the configuration documents, so every
 * save announces a new `cfg:v` after its commit. Each write is one
 * statement and its audit row: the statement locks the row, writes only
 * when the row is in the state and at the rev the caller read, and returns
 * it before and after; the checks of the result run before the commit, so
 * a refused save leaves nothing. A stale `baseRev` answers 409 `stale`, an
 * ended announcement 409 `announcement_locked`.
 */

const DAY_MS = 86_400_000;
const DEFAULT_DAYS = 7;

const listCursor = z.object({ id: announcementIdSchema });

interface Fields {
  name: string;
  kind: AnnouncementKind;
  store: 'play' | 'bazaar' | null;
  texts: AnnouncementTexts;
  link: CampaignLinkWire | null;
  audience: AnnouncementAudience;
  startsAt: string;
  endsAt: string;
  dismissible: boolean;
}

const DEFAULT_AUDIENCE: AnnouncementAudience = { plans: 'any', minVersion: null, maxVersion: null };

const storeName = (code: number | null): Fields['store'] => (code === 1 ? 'play' : code === 2 ? 'bazaar' : null);

/** A stored row's fields as the wire reads them (a stored value that does not parse reads as its default). */
function fieldsOf(row: AnnouncementRow): Fields {
  const texts: AnnouncementTexts = {};
  const stored = announcementTextsStoredSchema.safeParse(row.texts);
  if (stored.success) {
    for (const locale of locales) {
      const text = stored.data[locale];
      if (text) texts[locale] = { title: text.title, body: text.body, ...(text.action ? { action: text.action } : {}) };
    }
  }
  const link = row.link === null ? null : campaignLinkSchema.safeParse(row.link);
  const audience = announcementAudienceStoredSchema.safeParse(row.audience);
  return {
    name: row.name,
    kind: announcementKind.nameOrUndefined(row.kind) ?? 'banner',
    store: storeName(row.store),
    texts,
    link: link?.success ? link.data : null,
    audience: audience.success ? audience.data : DEFAULT_AUDIENCE,
    startsAt: wireTime(row.startsAtMs),
    endsAt: wireTime(row.endsAtMs),
    dismissible: row.dismissible,
  };
}

/** Texts trimmed; a language with nothing written is left out, an empty label is no button. */
function cleanTexts(texts: AnnouncementTexts): AnnouncementTexts {
  const out: AnnouncementTexts = {};
  for (const locale of locales) {
    const text = texts[locale];
    if (!text) continue;
    const title = text.title.trim();
    const body = text.body.trim();
    const action = text.action?.trim() ?? '';
    if (title !== '' || body !== '' || action !== '') out[locale] = { title, body, ...(action !== '' ? { action } : {}) };
  }
  return out;
}

/** A link as stored: a plan only with `plans`. */
const cleanLink = (link: CampaignLinkWire | null): CampaignLinkWire | null => (link === null ? null : link.to === 'plans' ? link : { to: link.to });

/** The wire fields sent, in stored form (absent: kept). */
function patchOf(f: Partial<Fields>): AnnouncementPatch {
  const out: AnnouncementPatch = {};
  if (f.name !== undefined) out.name = f.name;
  if (f.kind !== undefined) out.kind = announcementKind.code(f.kind);
  if (f.store !== undefined) out.store = f.store === null ? null : storeCodes.code(f.store);
  if (f.texts !== undefined) out.texts = cleanTexts(f.texts);
  if (f.link !== undefined) out.link = cleanLink(f.link);
  if (f.audience !== undefined) out.audience = f.audience;
  if (f.startsAt !== undefined) out.startsAt = f.startsAt;
  if (f.endsAt !== undefined) out.endsAt = f.endsAt;
  if (f.dismissible !== undefined) out.dismissible = f.dismissible;
  return out;
}

const valuesOf = (f: Fields): AnnouncementValues => patchOf(f) as AnnouncementValues;

interface Problem {
  pointer: string;
  code: string;
  message: string;
}

const ENDS_BEFORE_START: Problem = { pointer: '/endsAt', code: 'ends_before_start', message: 'The end must come after the start.' };
const ENDS_TOO_FAR: Problem = { pointer: '/endsAt', code: 'ends_too_far', message: `At most ${ANNOUNCEMENT_LIMITS.spanDays} days after the start.` };

/** The window's own rules (every save). */
function windowProblems(startsAt: string, endsAt: string): Problem[] {
  const starts = Date.parse(startsAt);
  const ends = Date.parse(endsAt);
  if (ends <= starts) return [ENDS_BEFORE_START];
  if (ends - starts > ANNOUNCEMENT_LIMITS.spanDays * DAY_MS) return [ENDS_TOO_FAR];
  return [];
}

/**
 * Every rule of a save; `live` adds those of a published announcement (a
 * text in at least one language, an end still ahead).
 */
function problemsOf(app: FastifyInstance, f: Fields, live: { nowMs: number } | null): Problem[] {
  const plans = new Set(app.cfg.get().plans.map((p) => p.key));
  const problems: Problem[] = [];
  const texts = cleanTexts(f.texts);
  for (const locale of locales) {
    const text = texts[locale];
    if (!text) continue;
    if (text.title === '' || text.body === '') problems.push({ pointer: `/texts/${locale}`, code: 'text_pair', message: 'A title needs its text, and a text its title.' });
    for (const part of ['title', 'body', 'action'] as const) {
      const value = text[part];
      if (value !== undefined && value !== '' && announcementTextNamesStore(value, f.store)) {
        problems.push({ pointer: `/texts/${locale}/${part}`, code: 'store_named', message: 'The text names a store the build does not show.' });
      }
    }
  }
  if (f.link?.to === 'plans' && f.link.plan !== undefined && !plans.has(f.link.plan)) problems.push({ pointer: '/link/plan', code: 'unknown_plan', message: 'No such plan.' });
  const { minVersion, maxVersion } = f.audience;
  if (minVersion !== null && maxVersion !== null && minVersion > maxVersion) {
    problems.push({ pointer: '/audience/maxVersion', code: 'version_range', message: 'The lowest version is above the highest.' });
  }
  problems.push(...windowProblems(f.startsAt, f.endsAt));
  if (live) {
    if (announcementLanguages(texts).length === 0) problems.push({ pointer: '/texts', code: 'text_required', message: 'Write a title and text in at least one language.' });
    if (Date.parse(f.endsAt) <= live.nowMs) problems.push({ pointer: '/endsAt', code: 'ends_in_past', message: 'The end has passed.' });
  }
  return problems;
}

function check(app: FastifyInstance, f: Fields, live: { nowMs: number } | null): void {
  const problems = problemsOf(app, f, live);
  if (problems.length > 0) throw fieldsInvalid(problems);
}

const notFound = () => new HttpProblem('not_found', { detail: 'No such announcement.' });
/** A path or copy id: one beyond the column's range names no announcement (404, never a statement). */
const announcementId = (id: string): string => {
  if (!campaignIdFits(id)) throw notFound();
  return id;
};
const stale = () => adminConflict('stale', 'The announcement changed since it was read.');
const locked = (detail: string) => adminConflict('announcement_locked', detail);

/** The database's refusals of a write as the panel reads them; anything else is thrown as it is. */
function refusalOf(error: unknown): unknown {
  const info = dbErrorInfo(error);
  if (info?.code === 'P0001' && (error as { hint?: unknown }).hint === 'too_many_announcements') {
    return adminConflict('too_many', `At most ${ANNOUNCEMENT_LIMITS.liveMax} announcements are published and not past their end at once.`);
  }
  // A change of one end of the window, checked against the stored other end.
  if (info?.code === '23514' && info.constraint === 'announcements_window') return fieldsInvalid([ENDS_BEFORE_START]);
  if (info?.code === '23514' && info.constraint === 'announcements_span') return fieldsInvalid([ENDS_TOO_FAR]);
  return error;
}

/** Runs a write, its refusals by the database answered as the panel reads them. */
async function writing<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw refusalOf(error);
  }
}

/** About how many people did each, while kept; null for a draft or when Valkey cannot be read. */
async function countsOf(app: FastifyInstance, request: FastifyRequest, row: AnnouncementRow): Promise<AnnouncementCounts | null> {
  if (row.status === announcementStatus.code('draft')) return null;
  try {
    const pipe = app.redis.pipeline();
    for (const event of announcementEvents) pipe.pfcount(app.keys.announcementEvents(row.id, event));
    const replies = (await pipe.exec()) ?? [];
    const out = {} as AnnouncementCounts;
    announcementEvents.forEach((event, i) => {
      const [error, value] = replies[i] ?? [new Error('no reply'), null];
      if (error) throw error;
      out[event] = Number(value) || 0;
    });
    return out;
  } catch (error) {
    request.log.warn({ err: error }, 'announcements: counts unreadable');
    return null;
  }
}

function announcementOf(row: AnnouncementRow, counts: AnnouncementCounts | null): AdminAnnouncement {
  return {
    id: row.id,
    rev: row.rev,
    status: announcementStatus.nameOrUndefined(row.status) ?? 'draft',
    ...fieldsOf(row),
    createdAt: wireTime(row.createdAtMs),
    updatedAt: wireTime(row.updatedAtMs),
    ...(row.publishedAtMs !== null ? { publishedAt: wireTime(row.publishedAtMs), publishedBy: adminRefOf(row.publishedBy) } : {}),
    ...(row.endedAtMs !== null ? { endedAt: wireTime(row.endedAtMs), endedBy: adminRefOf(row.endedBy) } : {}),
    createdBy: adminRefOf(row.createdBy),
    updatedBy: adminRefOf(row.updatedBy),
    counts,
  };
}

/** The new `cfg:v` after a commit, so the apps' documents follow. */
async function announced(app: FastifyInstance, request: FastifyRequest): Promise<'done' | 'failed'> {
  if (await app.cfg.announce()) return 'done';
  request.log.warn('announcements: saved; the announcement of the change is retried in the background');
  return 'failed';
}

/** The row a write found, or the refusal: missing (404), not in `allowed` (409 locked), at another rev (409 stale). */
function found(change: AnnouncementChange, baseRev: number | null, allowed: readonly number[], lockedDetail: string): AnnouncementRow {
  const before = change.before;
  if (!before) throw notFound();
  if (!allowed.includes(before.status)) throw locked(lockedDetail);
  if (baseRev !== null && before.rev !== baseRev) throw stale();
  return before;
}

const DRAFT = announcementStatus.code('draft');
const PUBLISHED = announcementStatus.code('published');

export const adminAnnouncementRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];
  const read = app.requirePermission('campaigns.read');
  const write = app.requirePermission('campaigns.write');

  app.get(
    '/v1/admin/announcements',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'In-app announcements, newest first', querystring: adminAnnouncementListQuerySchema, response: { 200: adminAnnouncementPageSchema } },
    },
    async (request, reply) => {
      const q = request.query;
      const after = readCursorKey(listCursor, q.cursor);
      const rows = await adminAnnouncementList(app.pg, { status: q.status ? announcementStatus.code(q.status) : null, beforeId: after?.id ?? null, limit: q.limit });
      reply.header('cache-control', 'no-store');
      return pageOf(
        rows,
        q.limit,
        (r) => ({
          id: r.id,
          name: r.name,
          kind: announcementKind.nameOrUndefined(r.kind) ?? 'banner',
          status: announcementStatus.nameOrUndefined(r.status) ?? 'draft',
          store: storeName(r.store),
          languages: locales.filter((locale) => r.languages.includes(locale)),
          startsAt: wireTime(r.startsAtMs),
          endsAt: wireTime(r.endsAtMs),
          updatedAt: wireTime(r.updatedAtMs),
        }),
        (r) => ({ id: r.id }),
      );
    },
  );

  app.get(
    '/v1/admin/announcements/:id',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'An announcement with its counts', params: adminAnnouncementParamsSchema, response: { 200: adminAnnouncementResultSchema } },
    },
    async (request, reply) => {
      const row = await adminAnnouncementGet(app.pg, announcementId(request.params.id));
      if (!row) throw notFound();
      reply.header('cache-control', 'no-store');
      return { announcement: announcementOf(row, await countsOf(app, request, row)) };
    },
  );

  app.post(
    '/v1/admin/announcements',
    {
      preHandler: write,
      // The insert (a copy reads its source in the same statement), the audit row.
      config: { pgBudget: 2 },
      schema: { tags, summary: 'A new draft, or a copy of an announcement', body: adminAnnouncementCreateSchema, response: { 201: adminAnnouncementResultSchema } },
    },
    async (request, reply) => {
      const body = request.body;
      const created = await writing(() =>
        adminWrite(app, request, async (tx, trail) => {
          const adminId = actorOf(request).adminId;
          if (body.copyFrom !== undefined) {
            const row = await adminAnnouncementCopy(tx, announcementId(body.copyFrom), body.name, adminId);
            if (!row) throw notFound();
            check(app, fieldsOf(row), null);
            trail.record({ action: 'announcement.create', target: 'announcement', targetId: row.id, detail: { copyFrom: body.copyFrom, name: row.name } });
            return row;
          }
          const nowMs = Date.now();
          const startsAt = body.startsAt ?? wireTime(Math.ceil(nowMs / 60_000) * 60_000);
          const fields: Fields = {
            name: body.name,
            kind: body.kind ?? 'banner',
            store: body.store ?? null,
            texts: body.texts ?? {},
            link: body.link ?? null,
            audience: body.audience ?? DEFAULT_AUDIENCE,
            startsAt,
            endsAt: body.endsAt ?? wireTime(Date.parse(startsAt) + DEFAULT_DAYS * DAY_MS),
            dismissible: body.dismissible ?? true,
          };
          check(app, fields, null);
          const row = await adminAnnouncementInsert(tx, valuesOf(fields), adminId);
          trail.record({ action: 'announcement.create', target: 'announcement', targetId: row.id, detail: { after: fieldsOf(row) } });
          return row;
        }),
      );
      const sideEffects = await announced(app, request);
      return reply.code(201).send({ announcement: announcementOf(created, null), sideEffects });
    },
  );

  app.patch(
    '/v1/admin/announcements/:id',
    {
      preHandler: write,
      // The locked read and the update in one statement, the audit row.
      config: { pgBudget: 2 },
      schema: {
        tags,
        summary: "Change a draft's or a published announcement's fields",
        params: adminAnnouncementParamsSchema,
        body: adminAnnouncementUpdateSchema,
        response: { 200: adminAnnouncementResultSchema },
      },
    },
    async (request) => {
      const { baseRev, ...changes } = request.body;
      const sent = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined)) as Partial<Fields>;
      if (sent.startsAt !== undefined && sent.endsAt !== undefined) {
        const problems = windowProblems(sent.startsAt, sent.endsAt);
        if (problems.length > 0) throw fieldsInvalid(problems);
      }
      const nowMs = Date.now();
      const out = await writing(() =>
        adminWrite(app, request, async (tx, trail) => {
          const change = await adminAnnouncementUpdate(tx, announcementId(request.params.id), baseRev, patchOf(sent), actorOf(request).adminId);
          const before = found(change, baseRev, [DRAFT, PUBLISHED], 'An ended announcement does not change.');
          const after = change.after;
          if (!after) {
            trail.unchanged();
            return { row: before, changed: false };
          }
          const next = fieldsOf(after);
          check(app, next, after.status === PUBLISHED ? { nowMs } : null);
          const prev = fieldsOf(before);
          const changed = (Object.keys(next) as (keyof Fields)[]).filter((key) => stableJson(next[key]) !== stableJson(prev[key]));
          trail.record({
            action: 'announcement.update',
            target: 'announcement',
            targetId: after.id,
            detail: {
              status: announcementStatus.name(after.status),
              changed,
              before: Object.fromEntries(changed.map((k) => [k, prev[k]])),
              after: Object.fromEntries(changed.map((k) => [k, next[k]])),
            },
          });
          return { row: after, changed: true };
        }),
      );
      const sideEffects = out.changed ? await announced(app, request) : undefined;
      return { announcement: announcementOf(out.row, await countsOf(app, request, out.row)), ...(sideEffects ? { sideEffects } : {}) };
    },
  );

  app.post(
    '/v1/admin/announcements/:id/publish',
    {
      preHandler: write,
      // The locked read and the update in one statement, the audit row.
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Publish a draft', params: adminAnnouncementParamsSchema, body: adminAnnouncementRevSchema, response: { 200: adminAnnouncementResultSchema } },
    },
    async (request) => {
      const nowMs = Date.now();
      const out = await writing(() =>
        adminWrite(app, request, async (tx, trail) => {
          const change = await adminAnnouncementPublish(tx, announcementId(request.params.id), request.body.baseRev, actorOf(request).adminId);
          found(change, request.body.baseRev, [DRAFT], 'Only a draft is published.');
          const after = change.after;
          if (!after) throw stale();
          const fields = fieldsOf(after);
          check(app, fields, { nowMs });
          trail.record({
            action: 'announcement.publish',
            target: 'announcement',
            targetId: after.id,
            detail: {
              kind: fields.kind,
              store: fields.store,
              startsAt: fields.startsAt,
              endsAt: fields.endsAt,
              languages: announcementLanguages(fields.texts),
              audience: fields.audience,
            },
          });
          return after;
        }),
      );
      const sideEffects = await announced(app, request);
      return { announcement: announcementOf(out, await countsOf(app, request, out)), sideEffects };
    },
  );

  app.post(
    '/v1/admin/announcements/:id/end',
    {
      preHandler: write,
      // The locked read and the update in one statement, the audit row.
      config: { pgBudget: 2 },
      schema: { tags, summary: 'End a published announcement', params: adminAnnouncementParamsSchema, body: adminAnnouncementRevSchema, response: { 200: adminAnnouncementResultSchema } },
    },
    async (request) => {
      const out = await adminWrite(app, request, async (tx, trail) => {
        const change = await adminAnnouncementEnd(tx, announcementId(request.params.id), request.body.baseRev, actorOf(request).adminId);
        const before = found(change, request.body.baseRev, [PUBLISHED], 'Only a published announcement ends.');
        const after = change.after;
        if (!after) throw stale();
        trail.record({ action: 'announcement.end', target: 'announcement', targetId: after.id, detail: { name: after.name, endsAt: wireTime(before.endsAtMs) } });
        return after;
      });
      const sideEffects = await announced(app, request);
      return { announcement: announcementOf(out, await countsOf(app, request, out)), sideEffects };
    },
  );

  app.delete(
    '/v1/admin/announcements/:id',
    {
      preHandler: write,
      // The locked read and the delete in one statement, the audit row.
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Delete a draft', params: adminAnnouncementParamsSchema },
    },
    async (request, reply) => {
      await adminWrite(app, request, async (tx, trail) => {
        const result = await adminAnnouncementDelete(tx, announcementId(request.params.id));
        const before = found({ before: result.before, after: null }, null, [DRAFT], 'Only a draft is deleted.');
        if (!result.deleted) throw locked('Only a draft is deleted.');
        trail.record({ action: 'announcement.delete', target: 'announcement', targetId: before.id, detail: { before: fieldsOf(before) } });
      });
      await announced(app, request);
      return reply.code(204).send();
    },
  );
};

