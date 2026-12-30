import { adminChatPassUntil, insertPersonAuditRow } from '@app/db';
import {
  CHAT_PASS_MINUTES,
  adminUserExportQuerySchema,
  adminUserExportStartedSchema,
  adminUserExportStatusSchema,
  idTime,
  publicUidSchema,
  wireTime,
  type AdminUserExportStatus,
} from '@app/shared';
import {
  ACCOUNT_QUEUE,
  ADMIN_EXPORT_CONTENTS,
  ADMIN_EXPORT_LIMIT,
  ADMIN_EXPORT_LINK_SECONDS,
  ADMIN_EXPORT_RECORD_SECONDS,
  EXPORT_JOB,
  EXPORT_LINK_MIN_SECONDS,
  EXPORT_PENDING_MAX_SECONDS,
  accountJobAttempts,
  adminExportContentsKey,
  adminExportEarlier,
  adminExportObjectKey,
  adminExportRequestValue,
  exportJobId,
  parseAdminExportRecord,
  parseAdminExportRequest,
  swapValue,
  type AdminExportContents,
  type AdminExportRequest,
  type KeptValue,
} from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { AuditTrail, actorOf, type AuditEntry } from '../admin/audit.js';
import { takeAdminLimit } from '../admin/limits.js';
import { adminForbidden } from '../admin/problems.js';
import { callerMay, noSuchUser, readUserParam } from '../admin/refs.js';
import { nextId } from '../auth/sessions.js';
import { HttpProblem } from '../lib/problem.js';
import { adminIdOf } from './adminAuth.js';
import { exportCitiesOf } from './dataExport.js';

/**
 * A copy of a person's data for the team, built by the worker's
 * `account/export` job in its admin mode (own keys, own object prefix,
 * nothing announced to the person, the archive removed a day after it was
 * stored, and with the account's data when it is deleted or purged):
 *
 *   POST /v1/admin/users/{id}/export   asks for one (users.export; audited `user.export`)
 *   GET  /v1/admin/users/{id}/export   where the latest one is; `?link=true` also signs a
 *                                      download link for a minute (audited `user.export_link`)
 *
 * What goes in beyond the account follows the asking admin's permissions:
 * the person's messages with `users.chats` and only while that admin has the
 * person's chats open (`user.view_chats`, adminUserChats.ts: the copy is no
 * way round that door), their support requests with `support.read`, the
 * reports they filed with `reports.read`
 * ({@link AdminExportContents}). Each set of contents has its
 * own request, `exp:a:<uid>:<contents>` (set here, compare-and-swap, so two
 * admins asking at once for the same contents start one export), and record,
 * `exp:a:r:<uid>:<contents>`; an admin whose permissions put in other
 * contents starts an export of their own. A link to an archive is signed only
 * for a reader whose permissions, and open door, cover what it holds. One
 * statement, the audit row (which also refuses a deleted account and reads
 * the admin's display name), and the person's cached account view (for the
 * names of their cities, in their own language) with its statement on a
 * miss; none for a read without a link. A role that reads chats costs one
 * more each time: whether this admin has them open.
 */

const userParams = z.object({ id: publicUidSchema });

/** A request this soon after the last one of the same contents is the same request. */
export const ADMIN_EXPORT_REPEAT_MS = 2 * 60_000;
/** At most one export of a person with the same contents this often (a failed one aside). */
export const ADMIN_EXPORT_EVERY_MS = 3_600_000;

export type AdminExportState =
  | { status: 'none' }
  | { status: 'pending' | 'failed'; request: AdminExportRequest }
  | { status: 'ready'; request: AdminExportRequest; expiresAtMs: number };

/**
 * What the two keys say at `nowMs`: `ready` while the requested export's
 * archive has at least {@link EXPORT_LINK_MIN_SECONDS} left; `failed` when
 * the job gave it up, or when it is not stored
 * {@link EXPORT_PENDING_MAX_SECONDS} after the request; `pending` before
 * that; else (no request, or its archive is gone) `none`.
 */
export function adminExportStateOf(requested: string | null, record: string | null, nowMs: number): AdminExportState {
  const request = parseAdminExportRequest(requested);
  if (!request) return { status: 'none' };
  const stored = parseAdminExportRecord(record);
  if (stored?.id === request.id) {
    if ('failed' in stored) return { status: 'failed', request };
    return stored.exp - nowMs >= EXPORT_LINK_MIN_SECONDS * 1_000 ? { status: 'ready', request, expiresAtMs: stored.exp } : { status: 'none' };
  }
  return nowMs - idTime(request.id).getTime() < EXPORT_PENDING_MAX_SECONDS * 1_000 ? { status: 'pending', request } : { status: 'failed', request };
}

/**
 * What a new request meets in the state of its own contents: the export to
 * give back (the same request within {@link ADMIN_EXPORT_REPEAT_MS}), a
 * refusal (another within {@link ADMIN_EXPORT_EVERY_MS}; seconds to wait), or
 * null (a new one may start). A failed export holds neither.
 */
export function adminExportRepeatOf(state: AdminExportState, nowMs: number): { exportId: string } | { retryAfterSeconds: number } | null {
  if (state.status !== 'pending' && state.status !== 'ready') return null;
  const age = nowMs - idTime(state.request.id).getTime();
  if (age < ADMIN_EXPORT_REPEAT_MS) return { exportId: state.request.id };
  if (age < ADMIN_EXPORT_EVERY_MS) return { retryAfterSeconds: Math.max(1, Math.ceil((ADMIN_EXPORT_EVERY_MS - age) / 1_000)) };
  return null;
}

/**
 * The export `GET` shows: the one of the reader's own contents unless it reads
 * `none` (what asking would give back, and an archive the reader may open),
 * else the latest of the other contents (by its id), else `none`.
 */
export function adminExportShownOf(own: AdminExportState, others: readonly AdminExportState[]): AdminExportState {
  if (own.status !== 'none') return own;
  let shown: AdminExportState = { status: 'none' };
  for (const state of others) {
    if (state.status === 'none') continue;
    if (shown.status === 'none' || BigInt(state.request.id) > BigInt(shown.request.id)) shown = state;
  }
  return shown;
}

/** What this caller's export of this person holds: their own permissions decide it, and for the messages whether they have the person's chats open. */
async function contentsOf(app: FastifyInstance, request: FastifyRequest, userId: string): Promise<AdminExportContents> {
  const messages = callerMay(app, request, 'users.chats') && (await adminChatPassUntil(app.pg, adminIdOf(request), userId, CHAT_PASS_MINUTES)) !== null;
  return { messages, support: callerMay(app, request, 'support.read'), reports: callerMay(app, request, 'reports.read') };
}

interface StoredExport {
  /** `exp:a:<uid>:<contents>` as it is, with what is left of its life. */
  request: KeptValue | null;
  record: string | null;
}

async function readExport(app: FastifyInstance, userId: string, contents: string): Promise<StoredExport> {
  const key = app.keys.adminExportRequest(userId, contents);
  const replies = await app.redis.multi().get(key).pttl(key).get(app.keys.adminExportRecord(userId, contents)).exec();
  if (!replies) throw new Error('admin export: the read was not run');
  for (const [error] of replies) if (error) throw error;
  const [[, requested], [, ttl], [, record]] = replies as [[null, string | null], [null, number], [null, string | null]];
  // A key without an expiry (never written so) keeps the record's life when put back.
  const ttlMs = ttl > 0 ? ttl : ADMIN_EXPORT_RECORD_SECONDS * 1_000;
  return { request: requested === null ? null : { value: requested, ttlMs }, record };
}

/** The state of the export of every set of contents at `nowMs`, in one read; `own` is the one of `contents`. */
async function readExports(app: FastifyInstance, userId: string, contents: string, nowMs: number): Promise<{ own: AdminExportState; others: AdminExportState[] }> {
  const parts = ADMIN_EXPORT_CONTENTS.map(adminExportContentsKey);
  const values = await app.redis.mget(...parts.flatMap((part) => [app.keys.adminExportRequest(userId, part), app.keys.adminExportRecord(userId, part)]));
  const states = parts.map((part, i) => ({ part, state: adminExportStateOf(values[2 * i] ?? null, values[2 * i + 1] ?? null, nowMs) }));
  return { own: states.find((s) => s.part === contents)!.state, others: states.filter((s) => s.part !== contents).map((s) => s.state) };
}

function unavailable(cause?: unknown): HttpProblem {
  return new HttpProblem('service_unavailable', { detail: 'Send the request again in a moment.', headers: { 'retry-after': '5' }, cause });
}

/** One audit row about the person (refused for a deleted account), as an admin write records it. */
async function auditPersonRow(app: FastifyInstance, request: FastifyRequest, userId: string, entry: AuditEntry): Promise<{ written: boolean; adminName: string | null }> {
  const trail = new AuditTrail(actorOf(request), () => nextId(app));
  trail.record(entry);
  return insertPersonAuditRow(app.pg, userId, trail.rows[0]!);
}

export const adminUserExportRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];

  app.post(
    '/v1/admin/users/:id/export',
    {
      preHandler: app.requirePermission('users.export'),
      // Whether the caller has the person's chats open, and the audit row.
      config: { pgBudget: 2 },
      schema: { tags, summary: "A copy of a person's data for the team (audited)", params: userParams, response: { 202: adminUserExportStartedSchema } },
    },
    async (request, reply) => {
      const userId = readUserParam(app, request.params.id);
      if (!app.media) throw new HttpProblem('service_unavailable', { detail: 'Exports are not available now.', headers: { 'retry-after': '60' } });
      reply.header('cache-control', 'no-store');
      // The contents decide which export this is: one asked for with other contents never stands in for it.
      const contents = await contentsOf(app, request, userId);
      const part = adminExportContentsKey(contents);
      const key = app.keys.adminExportRequest(userId, part);
      const answer = (exportId: string) => reply.code(202).send({ exportId, status: 'pending' as const });
      const refuseOrRepeat = (state: AdminExportState) => {
        const repeat = adminExportRepeatOf(state, Date.now());
        if (repeat && 'retryAfterSeconds' in repeat) {
          throw new HttpProblem('rate_limited', {
            detail: 'One export of a person an hour.',
            retryAfterSeconds: repeat.retryAfterSeconds,
            headers: { 'retry-after': String(repeat.retryAfterSeconds) },
          });
        }
        return repeat;
      };

      const before = await readExport(app, userId, part).catch((error: unknown) => {
        throw unavailable(error);
      });
      const repeat = refuseOrRepeat(adminExportStateOf(before.request?.value ?? null, before.record, Date.now()));
      if (repeat) return answer(repeat.exportId);

      const exportId = nextId(app);
      const adminId = adminIdOf(request);
      const { messages, support, reports } = contents;
      const ticket = await takeAdminLimit(app, request, ADMIN_EXPORT_LIMIT.name, ADMIN_EXPORT_LIMIT.perDay, ADMIN_EXPORT_LIMIT.windowMs);
      const kept = ADMIN_EXPORT_RECORD_SECONDS * 1_000;
      // The export replaced (and those it named) stay named while their archives may be kept: a deletion removes them all.
      const earlier = adminExportEarlier(parseAdminExportRequest(before.request?.value), Date.now());
      const requestValue = (name?: string) =>
        adminExportRequestValue({ id: exportId, by: name ? { id: adminId, name } : { id: adminId }, m: messages, s: support, r: reports, ...(earlier.length > 0 ? { p: earlier } : {}) });
      const reserved = requestValue();

      // Reserved before the audit row, so two admins asking at once write one row and start one export.
      let taken: boolean;
      try {
        taken = await swapValue(app.redis, key, before.request?.value ?? null, { value: reserved, ttlMs: kept });
      } catch (error) {
        await ticket.refund();
        throw unavailable(error);
      }
      if (!taken) {
        await ticket.refund();
        const current = await readExport(app, userId, part).catch((error: unknown) => {
          throw unavailable(error);
        });
        const other = refuseOrRepeat(adminExportStateOf(current.request?.value ?? null, current.record, Date.now()));
        if (other) return answer(other.exportId);
        throw unavailable();
      }

      /** Puts back what the key held, when it still holds the reservation; never throws. */
      const giveBack = async (held: string) => {
        await swapValue(app.redis, key, held, before.request).catch((error: unknown) => request.log.warn({ err: error }, 'admin export: the request was not put back'));
        await ticket.refund();
      };

      let audit: { written: boolean; adminName: string | null };
      try {
        audit = await auditPersonRow(app, request, userId, { action: 'user.export', target: 'user', targetId: userId, detail: { exportId, messages, support, reports } });
      } catch (error) {
        await giveBack(reserved);
        throw error;
      }
      if (!audit.written) {
        await giveBack(reserved);
        throw noSuchUser();
      }

      let held = reserved;
      if (audit.adminName) {
        const named = requestValue(audit.adminName);
        if (await swapValue(app.redis, key, reserved, { value: named, ttlMs: kept }).catch(() => false)) held = named;
      }

      try {
        const cities = await exportCitiesOf(app, request, userId);
        await app.jobs.add(ACCOUNT_QUEUE, EXPORT_JOB, exportJobId(exportId), { userId, exportId, admin: { adminId, messages, support, reports }, ...(cities ? { cities } : {}) }, accountJobAttempts.export);
      } catch (error) {
        // Not queued: the person's hour and the admin's count are not used up (the audit row stays: it was asked).
        await giveBack(held);
        throw unavailable(error);
      }
      return answer(exportId);
    },
  );

  app.get(
    '/v1/admin/users/:id/export',
    {
      preHandler: app.requirePermission('users.export'),
      // Whether the caller has the person's chats open, and the audit row.
      config: { pgBudget: 2 },
      schema: {
        tags,
        summary: "Where the latest export of a person's data is; with link=true, a download link (audited)",
        params: userParams,
        querystring: adminUserExportQuerySchema,
        response: { 200: adminUserExportStatusSchema },
      },
    },
    async (request, reply): Promise<AdminUserExportStatus> => {
      const userId = readUserParam(app, request.params.id);
      const media = app.media;
      if (!media) throw new HttpProblem('service_unavailable', { detail: 'Exports are not available now.', headers: { 'retry-after': '60' } });
      // The answer changes as the job moves, and may carry a link: never kept by a cache.
      reply.header('cache-control', 'no-store');
      const may = await contentsOf(app, request, userId);
      const now = Date.now();
      const { own, others } = await readExports(app, userId, adminExportContentsKey(may), now).catch((error: unknown) => {
        throw unavailable(error);
      });
      const state = adminExportShownOf(own, others);
      if (state.status === 'none') return { status: 'none' };
      const { request: asked } = state;
      const status: AdminUserExportStatus = {
        status: state.status,
        exportId: asked.id,
        requestedAt: wireTime(idTime(asked.id)),
        requestedBy: { id: String(asked.by.id), displayName: asked.by.name ?? '' },
        messages: asked.m,
        support: asked.s,
        reports: asked.r === true,
      };
      if (state.status !== 'ready') return status;
      status.expiresAt = wireTime(state.expiresAtMs);
      if (request.query.link !== 'true') return status;
      // An archive with the person's messages, or their support requests, opens only for a reader who may read them.
      if (asked.m && !may.messages) {
        throw callerMay(app, request, 'users.chats')
          ? adminForbidden('chat_pass_needed', 'This export holds the person’s messages: open their chats first.')
          : adminForbidden('chats_restricted', 'This export holds the person’s messages.');
      }
      if (asked.s && !may.support) throw adminForbidden('support_restricted', 'This export holds the person’s support requests.');
      if (asked.r === true && !may.reports) throw adminForbidden('reports_restricted', 'This export holds the reports the person filed.');
      // A presigned link is a bearer URL: whoever holds it reads the archive until it ends, as if they held the
      // file itself. So it is short-lived (the panel opens it at once) and signed per request, each with its audit row.
      const seconds = Math.min(ADMIN_EXPORT_LINK_SECONDS, Math.floor((state.expiresAtMs - now) / 1_000));
      const audit = await auditPersonRow(app, request, userId, { action: 'user.export_link', target: 'user', targetId: userId, detail: { exportId: asked.id } });
      if (!audit.written) throw noSuchUser();
      const link = await media.storage.presignGet({ bucket: media.privateBucket, key: adminExportObjectKey(asked.id), expiresInSeconds: seconds });
      status.url = link.url;
      status.urlExpiresAt = wireTime(link.expiresAt);
      return status;
    },
  );
};
