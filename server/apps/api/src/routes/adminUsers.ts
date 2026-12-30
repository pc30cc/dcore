import {
  adminPeopleCities,
  adminUserActions,
  adminUserAudit,
  adminUserConsents,
  adminUserDetails,
  adminUserDevices,
  adminUserList,
  adminUserPhotos,
  adminUserPurchases,
  adminUserReports,
  adminUserSearchByDevice,
  adminUserSearchByPhone,
  adminUserSearchByText,
  adminUserSessions,
  adminUserStats,
  adminUserView,
  adminUserWallet,
  type AdminCityCount,
  type AdminUserHit,
  type AdminUserStatsRow,
} from '@app/db';
import {
  ADMIN_USER_STATS_DAYS,
  ADMIN_USER_STATS_MATCHES,
  PUBLIC_UID_PATTERN,
  adminActionPageSchema,
  adminPeopleCitiesSchema,
  adminReasonsSchema,
  adminReportPageSchema,
  adminUserConsentsSchema,
  adminUserDetailSchema,
  adminUserDetailsSchema,
  adminUserDevicesSchema,
  adminUserListQuerySchema,
  adminUserListSchema,
  adminUserPhotosSchema,
  adminUserPurchasesSchema,
  adminUserReportsQuerySchema,
  adminUserSearchRequestSchema,
  adminUserSearchResultSchema,
  adminUserSessionsSchema,
  adminUserStatsSchema,
  adminUserWalletSchema,
  auditPageSchema,
  consentKind,
  gender as genderCodes,
  idSchema,
  integrity,
  ledgerReason,
  matchSource,
  pageQuerySchema,
  photoModFlags,
  photoRejectReason,
  photoStatus,
  platform,
  productKind,
  publicUidSchema,
  purchaseState,
  requestStatus,
  revokeReason,
  sessionIntegrity,
  store as storeCodes,
  subscriptionStatus,
  walletItem,
  wireTime,
  type AdminUserStats,
} from '@app/shared';
import { hashDomains, readQuotas, tokenHash } from '@app/shared/server';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { adminWrite } from '../admin/audit.js';
import { pageOf, readCursorKey } from '../admin/cursors.js';
import { takeAdminLimit } from '../admin/limits.js';
import { moneyOf, peopleOf, personFactsOf, productGivesOf, seenOf } from '../admin/people.js';
import { reasonsOf } from '../admin/reasons.js';
import {
  actionOf,
  adminRefOf,
  auditEntryOf,
  callerMay,
  noSuchUser,
  photoUrls,
  readUserParam,
  reportSummaryOf,
  userDetailOf,
  userReadScope,
  userRefOf,
} from '../admin/refs.js';
import { normalizePhone } from '../auth/otp.js';
import { scrubbed } from '../lib/dbErrors.js';
import { adminForbidden, fieldInvalid } from '../admin/problems.js';
import { cityLabelsOf, userDetailsOf } from '../admin/userDetails.js';
import { PHONE_LOOKUP_LIMIT, PHONE_LOOKUPS_PER_HOUR } from './adminDeviceBans.js';

/**
 * The admin panel's reads of people:
 *
 *   GET  /v1/admin/users                  newest first: by city, woman or man, new this week, with a plan, not liked yet,
 *                                         with an open complaint (any of them together), or one state (?filter=)
 *   GET  /v1/admin/users/cities           the cities people live in, the fullest first
 *   POST /v1/admin/users/search           public id, phone, order id, purchase token or name (the text in the body, never a URL);
 *                                         a phone, order or token lookup is audited and metered (30/h per admin, with the
 *                                         device-ban lookup); `by: "device"`: a device id (moderation.read), audited and
 *                                         metered the same way
 *   GET  /v1/admin/users/{id}             the page's header and profile
 *   GET  /v1/admin/users/{id}/details     preferences, place (city and country names), profile answers and settings
 *   GET  /v1/admin/users/{id}/{photos,reports,moderation,purchases,wallet,devices,sessions,consents,audit}
 *   GET  /v1/admin/users/{id}/stats       likes, matches, requests and conversations in figures (and the quota counters)
 *   GET  /v1/admin/moderation/reasons     every reason with the text a person reads (0 statements)
 *
 * `{id}` is the person's public id. What a role reads beyond `users.read`
 * (shadowbans, notes, holds, linked accounts) follows its other permissions
 * (`userReadScope`). One statement each; a purged account
 * (a tombstone) is 404 here and absent from every list. The phone number
 * is never in these answers (POST /users/{id}/reveal-phone, audited), nor a
 * message body (the chats routes, adminUserChats.ts, read those), a token or
 * a hash.
 */

const userParams = z.object({ id: publicUidSchema });
// The shared id schema also checks the value fits in 63 bits: a cursor is unsigned, and a bigger number would fail the ::bigint cast.
const idCursor = z.object({ id: idSchema });
const readCursor = (cursor: string | undefined): string | null => readCursorKey(idCursor, cursor)?.id ?? null;
const paged = <R extends { id: string }, T>(rows: readonly R[], limit: number, map: (row: R) => T) => pageOf(rows, limit, map, (row) => ({ id: row.id }));

/** The cities to choose from: so many of the fullest, counted again after so long. */
const CITIES_MAX = 500;
const CITIES_KEPT_MS = 5 * 60_000;

const storeName = (code: number) => (code === 0 ? null : storeCodes.name(code));
const ms = (value: number | null) => (value === null ? null : wireTime(value));

function modFlagNames(mask: number): string[] {
  return photoModFlags.names.filter((name) => (mask & photoModFlags.code(name)) !== 0);
}

/** Rows per code of a column, as the stats tab names them (a code without a name is left out). */
function tallyOf<N extends string, K extends string>(counts: readonly { code: number; n: number }[], nameOf: (code: number) => N | undefined, keys: Readonly<Record<N, K>>): Record<K, number> {
  const out = Object.fromEntries(Object.values<K>(keys).map((key) => [key, 0])) as Record<K, number>;
  for (const { code, n } of counts) {
    const name = nameOf(code);
    if (name !== undefined) out[keys[name]] += n;
  }
  return out;
}

const SOURCE_KEYS = { like: 'like', super_like: 'superLike', request: 'request', item_like: 'itemLike', social: 'social' } as const;
const REQUEST_KEYS = { pending: 'pending', accepted: 'accepted', declined: 'declined', expired: 'expired', withdrawn: 'withdrawn' } as const;

function statsOf(row: AdminUserStatsRow, quotas: { likes: number; superlikes: number } | null, windows: { likesDays: number; keptDays: number }): AdminUserStats {
  const m = row.matches;
  const requests = (counts: AdminUserStatsRow['requests']['sent']) => tallyOf(counts, (code) => requestStatus.nameOrUndefined(code), REQUEST_KEYS);
  return {
    likes: {
      received: row.likes.received,
      superReceived: row.likes.superReceived,
      windowDays: windows.likesDays,
      givenToday: quotas?.likes ?? null,
      superGivenThisWeek: quotas?.superlikes ?? null,
    },
    matches: {
      total: m.total,
      active: m.active,
      bySource: tallyOf(m.sources, (code) => matchSource.nameOrUndefined(code), SOURCE_KEYS),
      ended: { byThem: m.endedByThem, byOther: m.endedByOther, byBlock: m.endedByBlock, byBanOrDeletion: m.endedByAccount, byAdmin: m.endedByAdmin },
    },
    requests: { sent: requests(row.requests.sent), received: requests(row.requests.received), keptDays: windows.keptDays },
    conversations: row.conversations,
  };
}

export const adminUserRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];
  const read = app.requirePermission('users.read');

  app.get(
    '/v1/admin/users',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'People, newest first (each filter from its index)', querystring: adminUserListQuerySchema, response: { 200: adminUserListSchema } },
    },
    async (request) => {
      const { filter, limit, cursor, ...asked } = request.query;
      const scope = userReadScope(app, request);
      if (filter === 'shadowbanned' && !scope.shadow) throw adminForbidden('shadow_hidden', 'Shadowbans are not shown to this role.');
      if (asked.complaint !== undefined && !callerMay(app, request, 'reports.read')) throw adminForbidden('role', 'Whom a complaint is about needs reports.read.', { permissions: ['reports.read'] });
      const rows = await adminUserList(app.pg, {
        filter,
        cityId: asked.city,
        gender: asked.gender === undefined ? undefined : genderCodes.code(asked.gender),
        newcomers: asked.new !== undefined,
        withPlan: asked.plan !== undefined,
        unliked: asked.unliked !== undefined,
        complaint: asked.complaint !== undefined,
        beforeId: readCursor(cursor),
        limit: limit + 1,
      });
      const page = paged(rows, limit, (row) => row);
      return { ...page, items: await peopleOf(app, request, page.items, scope) };
    },
  );

  // A list to choose from, not a figure: counted at most once in five minutes.
  let cities: { at: number; rows: AdminCityCount[] } | null = null;
  app.get(
    '/v1/admin/users/cities',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'The cities people live in, the fullest first', response: { 200: adminPeopleCitiesSchema } },
    },
    async () => {
      if (!cities || Date.now() - cities.at > CITIES_KEPT_MS) cities = { at: Date.now(), rows: await adminPeopleCities(app.pg, CITIES_MAX) };
      return {
        items: cities.rows.flatMap((row) => {
          const name = cityLabelsOf(app.cities, row.cityId);
          return name ? [{ id: row.cityId, name, people: row.people }] : [];
        }),
      };
    },
  );

  app.post(
    '/v1/admin/users/search',
    {
      preHandler: read,
      // A name, id or no hit: 1. A lookup by phone, or a hit by order id or purchase token: the search and its audit row (2).
      config: { pgBudget: 2 },
      schema: {
        tags,
        summary: 'Find people by public id, phone, order id, purchase token, name or device id',
        body: adminUserSearchRequestSchema,
        response: { 200: adminUserSearchResultSchema },
      },
    },
    async (request) => {
      // The text is personal data: it is never logged, here or in the URL, nor kept in the audit row.
      const q = request.body.q;
      const scope = userReadScope(app, request);
      if (request.body.by === 'device') {
        // The accounts sharing a device are the linked accounts: moderation's to read, as on the devices tab.
        if (!scope.linked) throw adminForbidden('role', 'A search by device needs moderation.read.');
        if (!idSchema.safeParse(q).success) throw fieldInvalid('/q', 'not_an_id', 'A device id is a number.');
        const ticket = await takeAdminLimit(app, request, PHONE_LOOKUP_LIMIT, PHONE_LOOKUPS_PER_HOUR);
        try {
          const found = await adminWrite(app, request, async (tx, trail) => {
            const rows = await adminUserSearchByDevice(tx, q);
            // How many, never the id: the row says a lookup was made.
            trail.record({ action: 'user.search', target: 'none', detail: { by: 'device', hits: rows.length } });
            return rows;
          });
          const people = await peopleOf(app, request, found.map((hit) => hit.summary), scope);
          return {
            items: found.map((hit, i) => ({
              ...people[i]!,
              matchedBy: hit.matchedBy,
              device: { id: hit.device.id, lastUsedAt: wireTime(hit.device.lastUsedAtMs) },
            })),
          };
        } catch (error) {
          await ticket.refund();
          throw error;
        }
      }
      let hits: AdminUserHit[];
      const byId = PUBLIC_UID_PATTERN.test(q) ? app.publicIds.user.decodeId(q) : null;
      const e164 = byId === null ? normalizePhone(q) : null;
      if (e164 !== null) {
        // Linking a number to an account: metered (the budget of the device-ban lookup) and audited, as that lookup.
        const ticket = await takeAdminLimit(app, request, PHONE_LOOKUP_LIMIT, PHONE_LOOKUPS_PER_HOUR);
        const hashes = app.secrets.hasher.hashAll(hashDomains.phone, e164).map((h) => h.hash);
        try {
          hits = await adminWrite(app, request, async (tx, trail) => {
            const found = await scrubbed(() => adminUserSearchByPhone(tx, hashes));
            trail.record({ action: 'user.search', target: 'none', detail: { by: 'phone', hits: found.length } });
            return found;
          });
        } catch (error) {
          await ticket.refund();
          throw error;
        }
      } else {
        const token = q.length >= 20 ? Buffer.from(tokenHash(q), 'hex') : null;
        hits = await scrubbed(() => adminUserSearchByText(app.pg, { q, userId: byId, tokenHash: token, names: q.length >= 3 }));
        // A purchase found by its order id or token links it to the account: the same budget, and a row.
        const purchase = hits.filter((hit) => hit.matchedBy === 'order' || hit.matchedBy === 'token');
        if (purchase.length > 0) {
          await takeAdminLimit(app, request, PHONE_LOOKUP_LIMIT, PHONE_LOOKUPS_PER_HOUR);
          await adminWrite(app, request, async (_tx, trail) => {
            trail.record({ action: 'user.search', target: 'none', detail: { by: purchase[0]!.matchedBy, hits: purchase.length } });
          });
        }
      }
      const people = await peopleOf(app, request, hits.map((hit) => hit.summary), scope);
      return { items: hits.map((hit, i) => ({ ...people[i]!, matchedBy: hit.matchedBy })) };
    },
  );

  app.get(
    '/v1/admin/users/:id',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: "A person's page: header, profile, standing actions", params: userParams, response: { 200: adminUserDetailSchema } },
    },
    async (request) => {
      const userId = readUserParam(app, request.params.id);
      const row = await adminUserView(app.pg, userId);
      if (!row) throw noSuchUser();
      return { ...userDetailOf(app, app.cfg.get(), row, userReadScope(app, request)), ...personFactsOf(app, row, await seenOf(app, request, [userId])) };
    },
  );

  app.get(
    '/v1/admin/users/:id/details',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: {
        tags,
        summary: "A person's discovery preferences, place, profile answers and app settings",
        params: userParams,
        response: { 200: adminUserDetailsSchema },
      },
    },
    async (request, reply) => {
      const userId = readUserParam(app, request.params.id);
      const row = await adminUserDetails(app.pg, userId);
      if (!row) throw noSuchUser();
      const details = userDetailsOf(row, { cfg: app.cfg.get(), cities: app.cities, hiddenShown: callerMay(app, request, 'moderation.read'), now: Date.now() });
      reply.header('cache-control', 'no-store');
      return details;
    },
  );

  app.get(
    '/v1/admin/users/:id/photos',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: "Every photo of a person, in any state", params: userParams, response: { 200: adminUserPhotosSchema } },
    },
    async (request) => {
      const userId = readUserParam(app, request.params.id);
      const { found, value } = await adminUserPhotos(app.pg, userId);
      if (!found) throw noSuchUser();
      return {
        items: value.map((ph) => {
          const status = photoStatus.name(ph.status);
          const rejectReason = status === 'rejected' && ph.rejectReason !== null ? (photoRejectReason.nameOrUndefined(ph.rejectReason) ?? 'other') : undefined;
          return {
            id: ph.id,
            position: ph.position,
            status,
            ...(rejectReason ? { rejectReason } : {}),
            modFlags: modFlagNames(ph.modFlags),
            hasFace: ph.hasFace,
            width: ph.width,
            height: ph.height,
            uploadedAt: wireTime(ph.uploadedAtMs),
            decidedAt: ms(ph.decidedAtMs),
            decidedBy: adminRefOf(ph.decidedBy),
            ...(status === 'processing' ? {} : photoUrls(app, ph.id, ph.blobVer)),
          };
        }),
      };
    },
  );

  app.get(
    '/v1/admin/users/:id/reports',
    {
      preHandler: app.requirePermission('reports.read'),
      config: { pgBudget: 1 },
      schema: { tags, summary: 'Reports against a person or filed by them, newest first', params: userParams, querystring: adminUserReportsQuerySchema, response: { 200: adminReportPageSchema } },
    },
    async (request) => {
      const userId = readUserParam(app, request.params.id);
      const { side, limit, cursor } = request.query;
      const { found, value } = await adminUserReports(app.pg, userId, { side, beforeId: readCursor(cursor), limit: limit + 1 });
      if (!found) throw noSuchUser();
      const scope = userReadScope(app, request);
      return paged(value, limit, (row) => reportSummaryOf(app, row, scope));
    },
  );

  app.get(
    '/v1/admin/users/:id/moderation',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: "Every moderation record of a person, newest first", params: userParams, querystring: pageQuerySchema, response: { 200: adminActionPageSchema } },
    },
    async (request) => {
      const userId = readUserParam(app, request.params.id);
      const { limit, cursor } = request.query;
      const scope = userReadScope(app, request);
      const { found, value } = await adminUserActions(app.pg, userId, { beforeId: readCursor(cursor), limit: limit + 1, withShadowbans: scope.shadow });
      if (!found) throw noSuchUser();
      return paged(value, limit, (row) => actionOf(row, scope));
    },
  );

  app.get(
    '/v1/admin/users/:id/purchases',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: "A person's subscriptions and newest purchases (read only)", params: userParams, response: { 200: adminUserPurchasesSchema } },
    },
    async (request) => {
      const userId = readUserParam(app, request.params.id);
      const { found, value } = await adminUserPurchases(app.pg, userId);
      if (!found) throw noSuchUser();
      return {
        subscriptions: value.subscriptions.map((s) => ({
          store: storeName(s.store),
          plan: s.plan,
          status: subscriptionStatus.name(s.status),
          startedAt: wireTime(s.startedAtMs),
          expiresAt: wireTime(s.expiresAtMs),
          autoRenew: s.autoRenew,
        })),
        items: value.items.map((p) => ({
          id: p.id,
          store: storeCodes.name(p.store),
          productId: p.productId,
          kind: productKind.name(p.kind),
          state: purchaseState.name(p.state),
          quantity: p.quantity,
          purchasedAt: wireTime(p.purchasedAtMs),
          expiresAt: ms(p.expiresAtMs),
          orderId: p.orderId,
          autoRenew: p.autoRenew,
          isTest: p.isTest,
          region: p.region,
          gives: productGivesOf(p.gives),
          paid: p.paid === null ? null : moneyOf(p.paid),
        })),
        spent: value.spent.map(moneyOf),
      };
    },
  );

  app.get(
    '/v1/admin/users/:id/wallet',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: "A person's balances and wallet ledger (read only)", params: userParams, querystring: pageQuerySchema, response: { 200: adminUserWalletSchema } },
    },
    async (request) => {
      const userId = readUserParam(app, request.params.id);
      const { limit, cursor } = request.query;
      const { found, value } = await adminUserWallet(app.pg, userId, { beforeId: readCursor(cursor), limit: limit + 1 });
      if (!found) throw noSuchUser();
      // An admin's note on a gift or a correction is the team's: not for a reader who answers the person (support).
      const notes = userReadScope(app, request).notes || callerMay(app, request, 'billing.read');
      return {
        balances: value.balances.map((b) => ({ item: walletItem.name(b.item), store: storeName(b.store), balance: b.balance })),
        ledger: paged(value.ledger, limit, (l) => ({
          id: l.id,
          at: wireTime(l.atMs),
          item: walletItem.name(l.item),
          store: storeName(l.store),
          delta: l.delta,
          balanceAfter: l.balanceAfter,
          reason: ledgerReason.name(l.reason),
          admin: adminRefOf(l.admin),
          note: notes ? l.note : null,
        })),
      };
    },
  );

  app.get(
    '/v1/admin/users/:id/devices',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: "A person's devices and the other accounts seen on them", params: userParams, response: { 200: adminUserDevicesSchema } },
    },
    async (request) => {
      const userId = readUserParam(app, request.params.id);
      const { found, value } = await adminUserDevices(app.pg, userId);
      if (!found) throw noSuchUser();
      const { linked } = userReadScope(app, request);
      return {
        items: value.map((d) => ({
          id: d.id,
          platform: platform.name(d.platform),
          store: storeCodes.name(d.store),
          appVersion: d.appVersion,
          integrity: integrity.name(d.integrity),
          locale: d.locale,
          updatedAt: wireTime(d.updatedAtMs),
          disabledAt: ms(d.disabledAtMs),
          push: d.push,
          // The accounts seen on the device: moderation's to read (ban evasion), not every reader's.
          linked: linked ? d.linked.map((ref) => userRefOf(app, ref)) : [],
        })),
      };
    },
  );

  app.get(
    '/v1/admin/users/:id/sessions',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: "A person's newest 50 sessions", params: userParams, response: { 200: adminUserSessionsSchema } },
    },
    async (request) => {
      const userId = readUserParam(app, request.params.id);
      const { found, value } = await adminUserSessions(app.pg, userId);
      if (!found) throw noSuchUser();
      return {
        items: value.map((s) => ({
          id: s.id,
          createdAt: wireTime(s.createdAtMs),
          refreshedAt: wireTime(s.refreshedAtMs),
          expiresAt: wireTime(s.expiresAtMs),
          revokedAt: ms(s.revokedAtMs),
          revokeReason: s.revokeReason === null ? null : (revokeReason.nameOrUndefined(s.revokeReason) ?? null),
          store: storeCodes.name(s.store),
          appVersion: s.appVersion,
          deviceId: s.deviceId,
          integrity: s.integrity === null ? null : (sessionIntegrity.nameOrUndefined(s.integrity) ?? null),
        })),
      };
    },
  );

  app.get(
    '/v1/admin/users/:id/consents',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: "A person's consent records", params: userParams, response: { 200: adminUserConsentsSchema } },
    },
    async (request) => {
      const userId = readUserParam(app, request.params.id);
      const { found, value } = await adminUserConsents(app.pg, userId);
      if (!found) throw noSuchUser();
      return {
        items: value.map((c) => ({
          kind: consentKind.name(c.kind),
          version: c.version,
          acceptedAt: wireTime(c.acceptedAtMs),
          withdrawnAt: ms(c.withdrawnAtMs),
          store: c.store === null ? null : storeCodes.name(c.store),
        })),
      };
    },
  );

  app.get(
    '/v1/admin/users/:id/stats',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: "A person's figures: likes, matches, message requests and conversations", params: userParams, response: { 200: adminUserStatsSchema } },
    },
    async (request, reply) => {
      const userId = readUserParam(app, request.params.id);
      const cfg = app.cfg.get().app;
      const likesDays = cfg['likes.window_days'];
      const { found, value } = await adminUserStats(app.pg, userId, { likesDays, conversationDays: ADMIN_USER_STATS_DAYS, conversationMatches: ADMIN_USER_STATS_MATCHES });
      if (!found) throw noSuchUser();
      // The day's likes and the week's super likes: one MGET on kv-core; unreadable counters are null, a missing one 0.
      const quotas = await readQuotas(app.redis, app.keys, userId).catch((error: unknown) => {
        request.log.warn({ err: error }, 'admin user stats: quota counters unreadable');
        return null;
      });
      reply.header('cache-control', 'no-store');
      return statsOf(value, quotas, { likesDays, keptDays: cfg['retention.message_requests_days'] });
    },
  );

  app.get(
    '/v1/admin/users/:id/audit',
    {
      preHandler: app.requirePermission('audit.read'),
      config: { pgBudget: 1 },
      schema: { tags, summary: 'The audit rows about a person, newest first', params: userParams, querystring: pageQuerySchema, response: { 200: auditPageSchema } },
    },
    async (request) => {
      const userId = readUserParam(app, request.params.id);
      const { limit, cursor } = request.query;
      const { shadow } = userReadScope(app, request);
      const { found, value } = await adminUserAudit(app.pg, userId, { beforeId: readCursor(cursor), limit: limit + 1, withShadowbans: shadow });
      if (!found) throw noSuchUser();
      const adminDetails = callerMay(app, request, 'admins.read');
      return paged(value, limit, (row) => auditEntryOf(app, row, { adminDetails, shadow }));
    },
  );

  app.get(
    '/v1/admin/moderation/reasons',
    {
      preHandler: read,
      config: { pgBudget: 0 },
      schema: { tags, summary: 'Every moderation, photo and text reason with the text a person reads, per language', response: { 200: adminReasonsSchema } },
    },
    async () => reasonsOf(app.cfg.get()),
  );
};
