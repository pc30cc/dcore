import {
  adminAssignReport,
  adminBanFromUser,
  adminCloseReports,
  adminCreateHold,
  adminEvidencePhotos,
  adminHoldAndFile,
  adminHoldList,
  adminReleaseHold,
  adminReportChat,
  adminReportDetail,
  adminReportList,
  adminReportsWaiting,
  adminRevokeModeration,
  evidenceRecordingOf,
  type AdminEvidenceItem,
  type AdminReportCursor,
  type ChatSnapshot,
  type EvidencePhotoRow,
  type CloseReportsOutcome,
  type ModerationEffect,
  type PoolClient,
  type ToldReporter,
} from '@app/db';
import {
  ACTION_RESOLUTIONS,
  CLOSE_RESOLUTIONS,
  adminEvidenceSchema,
  adminHoldAndFileRequestSchema,
  adminHoldAndFileSchema,
  adminHoldCreateRequestSchema,
  adminHoldListQuerySchema,
  adminHoldPageSchema,
  adminHoldReleaseRequestSchema,
  adminHoldSchema,
  adminReportAssignRequestSchema,
  adminReportCloseRequestSchema,
  adminReportCloseSchema,
  adminReportDetailSchema,
  adminReportListQuerySchema,
  adminReportListSchema,
  adminReportPenaltyRequestSchema,
  adminReportPenaltySchema,
  adminReportSummarySchema,
  deviceBanKind,
  filingAuthority,
  idSchema,
  idTime,
  isDangerReport,
  legalHoldKind,
  moderationReason,
  messageKind,
  photoStatus,
  reportContext,
  reportReason,
  reportResolution,
  reportStatus,
  requestStatus,
  spamDetectorSchema,
  textState,
  wireTime,
  type AdminEvidence,
  type AdminPenaltyKind,
  type AdminReportDetail,
  type AdminReportFiling,
  type AdminReportPenalty,
  type EvidenceRole,
  type ReporterOutcome,
  type ReportResolution,
} from '@app/shared';
import {
  CHAT_IMAGE_MAX_BYTES,
  decodeCallLineBody,
  decodeGifBody,
  decodeImageBody,
  decodeVoiceBody,
  evidenceMediaKey,
  FLAG,
  gifMediaUrl,
  isViewOnce,
  jobId,
  KIND,
  quietDetector,
  VOICE_RECORDING_MAX_BYTES,
} from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { adminWrite, type AuditTrail } from '../admin/audit.js';
import { exactTimeKeySchema, pageOf, readCursorKey } from '../admin/cursors.js';
import { adminModeration, afterCommit, withIdLease } from '../admin/effects.js';
import { takeAdminLimit } from '../admin/limits.js';
import { PENALTY_PERMISSION, PENALTY_PG_BUDGET, checkPenaltyEnd, penaltyAfterCommit, recordPenalty } from '../admin/penalties.js';
import { englishReason } from '../admin/reasons.js';
import {
  accountStateOf,
  actionOf,
  actionVisible,
  adminRefOf,
  callerMay,
  filingOf,
  holdOf,
  messageFlagNames,
  photoUrls,
  promptQuestion,
  removedBanAuditOf,
  reportSummaryOf,
  resolutionVisible,
  userReadScope,
} from '../admin/refs.js';
import { adminConflict, fieldInvalid } from '../admin/problems.js';
import { nextId } from '../auth/sessions.js';
import { HttpProblem } from '../lib/problem.js';
import type { ConfigSnapshot } from '../services/cfg.js';
import { gifOriginOf } from '../services/gif/index.js';
import { adminIdOf } from './adminAuth.js';
import { createdBanAuditOf } from './adminDeviceBans.js';

/**
 * Reports, their evidence and legal holds in the admin panel:
 *
 *   GET  /v1/admin/reports?view=queue|mine|unassigned|resolved
 *   GET  /v1/admin/reports/{id}                  the report's page (never chat messages)
 *   POST /v1/admin/reports/{id}/evidence         the chat snapshots, audited (reports.view_chat; 60/h per admin)
 *   POST /v1/admin/reports/{id}/evidence/{messageId}/recording
 *                                                the copy of a voice message the report kept, audited (reports.view_chat; 120/h per admin)
 *   POST /v1/admin/reports/{id}/assign           { to, from }
 *   POST /v1/admin/reports/{id}/resolve          { resolution (with an action), note?, sameTarget? }
 *   POST /v1/admin/reports/{id}/dismiss          { resolution (without one), note?, sameTarget? }
 *   POST /v1/admin/reports/{id}/penalty          { kind: warn|suspend|ban|shadowban, reason, reasonText?, endsAt?, note?, sameTarget?, signIn? }
 *                                                the person it is about warned, suspended or banned, and the report closed with it
 *   POST /v1/admin/reports/{id}/hold-and-file    { authority, externalRef? }
 *   GET  /v1/admin/holds?state=active|released
 *   POST /v1/admin/holds                         { user?, conversationId?, reportId?, kind, authorityRef? }
 *   POST /v1/admin/holds/{id}/release            { reason }
 *
 * Each write is one statement and its audit rows. A close that ends a
 * person's report as actioned or dismissed marks it told in the same
 * statement (reporter_notified, once; never a duplicate close or a
 * detector's report), and after the commit each newly told report gets one
 * push job (`send.report.<reportId>`) saying only whether something was
 * done: a failed enqueue is logged and the close stands. The reported
 * person hears only of an action an admin takes on them (the user routes,
 * with `reportId`; or `penalty`, which closes the report and takes the
 * action in one transaction: of two admins at once the second is told that
 * it is closed, and nobody is punished twice for it). A hold changes nothing
 * the person sees: every purge path asks legal_hold_active() first.
 */

const reportParams = z.object({ id: idSchema });
/** An open view counts its reports up to this many. */
const WAITING_CAP = 10_000;
const recordingParams = z.object({ id: idSchema, messageId: idSchema });
const holdParams = z.object({ id: idSchema });
const openCursor = z.object({ p: z.number().int().min(0).max(100), id: idSchema });
const closedCursor = z.object({ at: exactTimeKeySchema, id: idSchema });
const idCursor = z.object({ id: idSchema });

const noSuchReport = () => new HttpProblem('not_found', { detail: 'No such report.' });
/** Audited chat views per admin and hour (the other sensitive view, the phone, allows 20). */
export const VIEW_CHAT_PER_HOUR = 60;
/** Audited recordings played per admin and hour (a chat can hold several). */
export const LISTEN_PER_HOUR = 120;
/** Photos of reports' evidence one admin may open an hour. */
export const PHOTOS_PER_HOUR = 120;

/** The filings of a report's evidence (its chat aside), with the photos they name as they are now. */
function filingsOf(app: FastifyInstance, cfg: ConfigSnapshot, items: readonly AdminEvidenceItem[], photos: ReadonlyMap<string, EvidencePhotoRow>): AdminReportFiling[] {
  const photoRef = (id: string, size: 'url' | 'thumbUrl') => {
    const now = photos.get(id);
    if (!now) return { id };
    const status = photoStatus.nameOrUndefined(now.status);
    const link = status && status !== 'processing' ? photoUrls(app, id, now.blobVer)[size] : undefined;
    return { id, ...(status ? { status } : {}), ...(link ? { [size]: link } : {}) };
  };
  return items.map((item) => {
    const profile = item.profile;
    return {
      id: item.reportId,
      at: wireTime(item.atMs),
      context: reportContext.nameOrUndefined(item.context) ?? 'profile',
      reason: reportReason.nameOrUndefined(item.reason) ?? 'other',
      details: item.details ?? null,
      ...(item.conversationId ? { conversationId: item.conversationId } : {}),
      messages: item.messageIds?.length ?? 0,
      ...(item.callId ? { callId: item.callId } : {}),
      ...(item.photo ? { photo: photoRef(item.photo.id, 'url') } : {}),
      ...(profile
        ? {
            profile: {
              name: profile.name ?? null,
              about: profile.about ?? null,
              job: profile.job ?? null,
              textState: textState.nameOrUndefined(profile.textState) ?? null,
              prompts: (profile.prompts ?? []).map((p) => ({
                promptId: p.promptId,
                question: promptQuestion(cfg, p.promptId),
                answer: p.answer ?? null,
                status: textState.nameOrUndefined(p.status) ?? null,
              })),
              ...(profile.opener ? { opener: { text: profile.opener.text, status: textState.nameOrUndefined(profile.opener.status) ?? null } } : {}),
              photos: (profile.photos ?? []).map((id) => photoRef(id, 'thumbUrl')),
            },
          }
        : {}),
    };
  });
}

function evidencePhotoIds(items: readonly AdminEvidenceItem[]): string[] {
  const ids = new Set<string>();
  for (const item of items) {
    if (item.photo) ids.add(item.photo.id);
    for (const id of item.profile?.photos ?? []) ids.add(id);
  }
  return [...ids];
}

/** A photo message of the evidence: its size, and for a view-once photo that it is one and whether its file was gone when the evidence was taken. */
function photoOf(m: { kind: number; flags?: number | undefined; body?: string | null | undefined }, photo: { width: number; height: number }): NonNullable<AdminEvidence['chat'][number]['messages'][number]['photo']> {
  const out: NonNullable<AdminEvidence['chat'][number]['messages'][number]['photo']> = { width: photo.width, height: photo.height };
  const flags = m.flags ?? 0;
  if (isViewOnce({ kind: m.kind, flags, body: m.body ?? null })) {
    out.viewOnce = true;
    if ((flags & FLAG.viewOnceCleared) !== 0) out.cleared = true;
  }
  return out;
}

function chatOf(snapshots: readonly ChatSnapshot[], reporterId: string | null, targetId: string, named: ReadonlySet<string>, gifOrigin: string | null): AdminEvidence['chat'] {
  // The raw sender never leaves: who wrote it, as the report sees them.
  const role = (senderId: string): EvidenceRole => (senderId === reporterId ? 'reporter' : senderId === targetId ? 'reported' : 'other');
  return snapshots.map((s) => ({
    filingId: s.filingId,
    conversationId: s.conversationId ?? null,
    takenAt: wireTime(s.takenAtMs),
    messages: (s.messages ?? []).map((m) => {
      // A call line's body is its stored summary, never text: it goes as `call`; a voice message's, as `voice`; a photo's, as `photo`.
      const line = m.kind === KIND.call ? decodeCallLineBody(m.body ?? null) : null;
      const voice = m.kind === KIND.voice ? decodeVoiceBody(m.body ?? null) : null;
      const photo = m.kind === KIND.image ? decodeImageBody(m.body ?? null) : null;
      // A GIF keeps its id (the body's first part); the panel shows it through the media route the app reads.
      const gif = m.kind === KIND.gif ? decodeGifBody(m.body ?? null) : null;
      const noText = m.kind === KIND.call || m.kind === KIND.voice || m.kind === KIND.image;
      return {
        id: m.id,
        from: role(m.senderId),
        kind: messageKind.nameOrUndefined(m.kind) ?? 'text',
        flags: messageFlagNames(m.flags),
        body: noText ? null : gif ? gif.id : (m.body ?? null),
        ...(line ? { call: { kind: line.kind, outcome: line.outcome, durationSeconds: line.durationSeconds } } : {}),
        ...(voice ? { voice: { durationMs: voice.durationMs } } : {}),
        ...(photo ? { photo: photoOf(m, photo) } : {}),
        ...(gif
          ? {
              gif: {
                id: gif.id,
                ...(gifOrigin ? { url: gifMediaUrl(gifOrigin, gif.id, 'anim') } : {}),
                ...(gif.w !== undefined && gif.h !== undefined ? { width: gif.w, height: gif.h } : {}),
              },
            }
          : {}),
        at: wireTime(m.atMs),
        late: m.fromStream === true,
        named: named.has(m.id),
      };
    }),
    requests: (s.requests ?? []).map((r) => ({
      id: r.requestId,
      from: role(r.senderId),
      status: requestStatus.nameOrUndefined(r.status) ?? 'pending',
      body: r.body ?? null,
      at: wireTime(r.atMs),
    })),
  }));
}

/** The record kind (moderation_actions.kind) a penalty resolution stands for. */
const PENALTY_OF_RESOLUTION: Partial<Record<ReportResolution, number>> = { warning: 1, suspension: 2, ban: 3, shadowban: 4 };
/** How a report reads that was closed with each penalty. */
const RESOLUTION_OF_PENALTY = { warn: 'warning', suspend: 'suspension', ban: 'ban', shadowban: 'shadowban' } as const satisfies Record<AdminPenaltyKind, ReportResolution>;

type Closed = Extract<CloseReportsOutcome, { outcome: 'closed' }> & { lifted: ModerationEffect[] };

/**
 * Closes a report (with `sameTarget`, its like too) inside the caller's
 * transaction, one audit row each, and lifts a detector's shadowban that
 * held until it was decided. `penalty`: the record a resolution naming one
 * must find (null: the caller writes it itself).
 */
async function closeIn(
  app: FastifyInstance,
  request: FastifyRequest,
  tx: PoolClient,
  trail: AuditTrail,
  input: { reportId: string; status: 3 | 4 | 5; resolution: ReportResolution; note: string | null; sameTarget: boolean; penalty: number | null },
): Promise<Closed> {
  const { reportId, status, resolution, note, sameTarget } = input;
  const adminId = adminIdOf(request);
  const closed = await adminCloseReports(tx, {
    reportId,
    status,
    resolution: reportResolution.code(resolution),
    adminId,
    sameTarget,
    retentionDays: app.cfg.get().app['retention.report_evidence_days'],
    penaltyKind: input.penalty,
  });
  if (closed.outcome === 'missing') throw noSuchReport();
  if (closed.outcome === 'closed_already') throw adminConflict('already_closed', 'Already closed.');
  // A report never reads "closed with a ban" (or a warning, a suspension, a shadowban) that was not taken.
  if (closed.outcome === 'no_action') throw fieldInvalid('/resolution', 'action_not_taken', 'No such action was taken on this person since the report.');
  for (const report of closed.reports) {
    trail.record({
      action: status === 3 ? 'report.resolve' : 'report.dismiss',
      target: 'report',
      targetId: report.id,
      detail: { status: reportStatus.name(status), resolution, note, sameTarget },
    });
  }
  // A detector's shadowban holds until its report is decided: any close but a shadowban lifts it, as the close.
  const lifted: ModerationEffect[] = [];
  if (resolution !== 'shadowban') {
    for (const actionId of closed.automaticShadowbans) {
      if (request.pgTally?.budget !== undefined) request.pgTally.budget += 1;
      const written = await adminRevokeModeration(tx, actionId, nextId(app), { adminId });
      const outcome = written.outcome;
      if (outcome.outcome !== 'revoked' || outcome.already) continue;
      for (const ban of outcome.deviceBans) trail.record(removedBanAuditOf(app, outcome.userId, actionId, ban, 'lift'));
      trail.record({
        action: 'user.lift',
        target: 'user',
        targetId: outcome.userId,
        detail: {
          actionId,
          kind: 'shadowban',
          liftId: null,
          reasonText: null,
          reportId,
          automatic: true,
          before: accountStateOf(outcome.before),
          after: accountStateOf(outcome.after),
          deviceBansRemoved: outcome.deviceBans.length,
        },
      });
      lifted.push(outcome);
    }
  }
  return { ...closed, lifted };
}

/** After the commit: whoever filed one hears what became of it, and the lifted shadowbans take effect. */
async function afterClose(app: FastifyInstance, request: FastifyRequest, reportId: string, closed: Closed): Promise<void> {
  await tellReporters(app, request, closed.told);
  for (const effect of closed.lifted) {
    await afterCommit(request, 'moderation effects', () => adminModeration(app).effects(effect), { reportId });
  }
}

async function closeReport(app: FastifyInstance, request: FastifyRequest, reportId: string, kind: 'resolve' | 'dismiss', body: { resolution: ReportResolution; note?: string | undefined; sameTarget?: boolean | undefined }) {
  const group: readonly ReportResolution[] = kind === 'resolve' ? ACTION_RESOLUTIONS : CLOSE_RESOLUTIONS;
  if (!group.includes(body.resolution)) {
    throw kind === 'resolve'
      ? fieldInvalid('/resolution', 'resolution_not_action', 'This resolution closes a report without an action.')
      : fieldInvalid('/resolution', 'resolution_is_action', 'This resolution closes a report with an action.');
  }
  const scope = userReadScope(app, request);
  // Refused before any read: whether the person is shadowbanned decides nothing for a caller who may not know it.
  if (resolutionVisible(body.resolution, scope) !== body.resolution) throw fieldInvalid('/resolution', 'resolution_not_allowed', 'This resolution is not open to this role.');
  const status = kind === 'resolve' ? 3 : body.resolution === 'duplicate' ? 5 : 4;
  const result = await adminWrite(app, request, (tx, trail) =>
    closeIn(app, request, tx, trail, {
      reportId,
      status,
      resolution: body.resolution,
      note: body.note ? body.note : null,
      sameTarget: body.sameTarget ?? false,
      penalty: PENALTY_OF_RESOLUTION[body.resolution] ?? null,
    }),
  );
  await afterClose(app, request, reportId, result);
  // A detector's report closed with no violation: that detector stays quiet on the person for a while.
  if (body.resolution === 'no_violation') {
    for (const row of result.reports) {
      const detector = spamDetectorSchema.safeParse(row.detector);
      if (detector.success) await afterCommit(request, 'detector quiet', () => quietDetector(app.redis, app.keys, detector.data, row.reported.id), { reportId: row.id });
    }
  }
  return { items: result.reports.map((row) => reportSummaryOf(app, row, scope)) };
}

/** After the commit: one push job per report the close marked told, under the report's own id (added at most once). */
async function tellReporters(app: FastifyInstance, request: FastifyRequest, told: readonly ToldReporter[]): Promise<void> {
  for (const report of told) {
    const outcome: ReporterOutcome = report.status === 3 ? 'actioned' : 'reviewed';
    await afterCommit(
      request,
      'report_outcome',
      () => app.jobs.add('push', 'send', jobId('send', 'report', report.reportId), { type: 'report_outcome', userId: report.reporterId, reportId: report.reportId, outcome }, { attempts: 3, backoffMs: 5_000 }),
      { reportId: report.reportId },
    );
  }
}

export const adminReportRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];
  const read = app.requirePermission('reports.read');
  const hold = app.requirePermission('reports.hold');

  app.get(
    '/v1/admin/reports',
    {
      preHandler: read,
      // The page, and how many wait since when.
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Reports: the queue, mine, unassigned, or closed', querystring: adminReportListQuerySchema, response: { 200: adminReportListSchema } },
    },
    async (request) => {
      const { view, limit, cursor } = request.query;
      let key: AdminReportCursor | null = null;
      if (cursor !== undefined) key = view === 'resolved' ? readCursorKey(closedCursor, cursor) : readCursorKey(openCursor, cursor);
      const adminId = adminIdOf(request);
      const [rows, open] = await Promise.all([
        adminReportList(app.pg, { view, adminId, cursor: key, limit: limit + 1 }),
        view === 'resolved' ? null : adminReportsWaiting(app.pg, { view, adminId, cap: WAITING_CAP }),
      ]);
      const scope = userReadScope(app, request);
      const page = pageOf(
        rows,
        limit,
        (row) => reportSummaryOf(app, row.report, scope),
        (row) => (view === 'resolved' ? { at: row.resolvedKey ?? '', id: row.report.id } : { p: row.priority, id: row.report.id }),
      );
      return open ? { ...page, waiting: open.waiting, ...(open.oldestId === null ? {} : { oldestAt: wireTime(idTime(open.oldestId)) }) } : page;
    },
  );

  app.get(
    '/v1/admin/reports/:id',
    {
      preHandler: read,
      config: { pgBudget: 2 },
      schema: { tags, summary: "A report's page: filings, holds, actions, other reports, history", params: reportParams, response: { 200: adminReportDetailSchema } },
    },
    async (request): Promise<AdminReportDetail> => {
      const cfg = app.cfg.get();
      const scope = userReadScope(app, request);
      const row = await adminReportDetail(app.pg, request.params.id, { withShadowbans: scope.shadow });
      if (!row) throw noSuchReport();
      const ids = evidencePhotoIds(row.items);
      const photos = ids.length > 0 ? await adminEvidencePhotos(app.pg, ids) : [];
      const summary = reportSummaryOf(app, row.report, scope);
      const contact = cfg.app['safety.child_safety_contact'];
      const emergency = cfg.app['safety.emergency'];
      return {
        ...summary,
        details: row.details,
        conversationId: row.conversationId,
        evidenceAt: row.evidenceAtMs === null ? null : wireTime(row.evidenceAtMs),
        filings: filingsOf(app, cfg, row.items, new Map(photos.map((p) => [p.id, p]))),
        holds: row.holds.map((h) => holdOf(app, h)),
        filing: row.filing ? filingOf(row.filing) : null,
        actions: row.actions.filter((a) => actionVisible(a, scope)).map((a) => actionOf(a, scope)),
        otherOpen: row.otherOpen.map((r) => reportSummaryOf(app, r, scope)),
        history: row.history.map((a) => ({ id: a.id, at: wireTime(a.atMs), admin: adminRefOf(a.admin), action: a.action })),
        ...(summary.reason === 'child_safety' && (contact.name || contact.email) ? { childSafetyContact: { name: contact.name, email: contact.email } } : {}),
        locale: row.locale,
        ...(callerMay(app, request, 'users.read') ? { record: row.record.filter((a) => actionVisible(a, scope)).map((a) => actionOf(a, scope)) } : {}),
        ...(isDangerReport(summary.reason) ? { emergency: { country: row.country, numbers: (row.country && emergency.numbers[row.country]) || emergency.fallback } } : {}),
      };
    },
  );

  app.post(
    '/v1/admin/reports/:id/evidence',
    {
      preHandler: app.requirePermission('reports.view_chat'),
      config: { pgBudget: 2 },
      schema: { tags, summary: "A report's chat snapshots (each view is audited)", params: reportParams, response: { 200: adminEvidenceSchema } },
    },
    async (request, reply): Promise<AdminEvidence> => {
      const reportId = request.params.id;
      // Each admin reads at most VIEW_CHAT_PER_HOUR chats an hour; a call that shows nothing gives its count back.
      const ticket = await takeAdminLimit(app, request, 'admin_view_chat', VIEW_CHAT_PER_HOUR);
      let evidence: Awaited<ReturnType<typeof adminReportChat>> = null;
      try {
        evidence = await adminWrite(app, request, async (tx, trail) => {
          const found = await adminReportChat(tx, reportId);
          if (!found) throw noSuchReport();
          if (found.chat.length === 0 && found.sample === null) {
            // Nothing to show is nothing seen: no row.
            trail.unchanged();
          } else {
            const messages = found.chat.reduce((n, s) => n + (s.messages?.length ?? 0) + (s.requests?.length ?? 0), 0);
            trail.record({
              action: 'report.view_chat',
              target: 'report',
              targetId: reportId,
              detail: { snapshots: found.chat.length, messages, ...(found.sample !== null ? { sample: true } : {}) },
            });
          }
          return found;
        });
      } finally {
        // Counted only once committed with its audit row (a 404, a refused row or nothing to show gives it back).
        if (!evidence || (evidence.chat.length === 0 && evidence.sample === null)) await ticket.refund();
      }
      reply.header('cache-control', 'no-store');
      return {
        evidenceAt: evidence.evidenceAtMs === null ? null : wireTime(evidence.evidenceAtMs),
        ...(evidence.sample !== null ? { sample: evidence.sample } : {}),
        chat: chatOf(evidence.chat, evidence.reporterId, evidence.targetId, new Set(evidence.named), gifOriginOf(app)),
      };
    },
  );

  app.post(
    '/v1/admin/reports/:id/evidence/:messageId/recording',
    {
      preHandler: app.requirePermission('reports.view_chat'),
      config: { pgBudget: 2 },
      schema: { tags, summary: "A voice message's recording kept with a report's chat evidence (each play is audited)", params: recordingParams },
    },
    async (request, reply) => {
      const { id: reportId, messageId } = request.params;
      const store = app.media;
      if (!store) throw new HttpProblem('service_unavailable', { detail: 'Recordings are not available; try again shortly.', headers: { 'retry-after': '30' } });
      const ticket = await takeAdminLimit(app, request, 'admin_listen', LISTEN_PER_HOUR);
      let played: { bytes: Uint8Array; mime: string } | null = null;
      try {
        played = await adminWrite(app, request, async (tx, trail) => {
          const found = await evidenceRecordingOf(tx, reportId, messageId);
          // The report kept no such message (or it is a photo), or its copy is gone (the evidence swept, or never copied).
          if (!found || decodeImageBody(found.body)) throw new HttpProblem('not_found', { detail: 'The report keeps no such recording.' });
          let bytes: Uint8Array | null;
          try {
            bytes = await store.storage.getObject(store.privateBucket, evidenceMediaKey(reportId, found.mediaId), { maxBytes: VOICE_RECORDING_MAX_BYTES });
          } catch (error) {
            throw new HttpProblem('service_unavailable', { detail: 'Try again in a moment.', headers: { 'retry-after': '30' }, cause: error });
          }
          if (!bytes) throw new HttpProblem('not_found', { detail: 'The report keeps no such recording.' });
          trail.record({ action: 'report.listen_recording', target: 'report', targetId: reportId, detail: { messageId } });
          return { bytes, mime: decodeVoiceBody(found.body)?.mime ?? 'application/octet-stream' };
        });
      } finally {
        // Counted only once committed with its audit row.
        if (!played) await ticket.refund();
      }
      return reply
        .code(200)
        .header('content-type', played.mime)
        .header('cache-control', 'no-store')
        .header('content-disposition', 'inline')
        .send(Buffer.from(played.bytes.buffer, played.bytes.byteOffset, played.bytes.byteLength));
    },
  );

  app.post(
    '/v1/admin/reports/:id/evidence/:messageId/photo',
    {
      preHandler: app.requirePermission('reports.view_chat'),
      config: { pgBudget: 2 },
      schema: { tags, summary: "A photo message's photo kept with a report's chat evidence (each view is audited)", params: recordingParams },
    },
    async (request, reply) => {
      const { id: reportId, messageId } = request.params;
      const store = app.media;
      if (!store) throw new HttpProblem('service_unavailable', { detail: 'Photos are not available; try again shortly.', headers: { 'retry-after': '30' } });
      const ticket = await takeAdminLimit(app, request, 'admin_evidence_photo', PHOTOS_PER_HOUR);
      let shown: Uint8Array | null = null;
      try {
        shown = await adminWrite(app, request, async (tx, trail) => {
          const found = await evidenceRecordingOf(tx, reportId, messageId);
          // The report kept no such message (or it is a recording), or its copy is gone (the evidence swept, or never copied).
          if (!found || !decodeImageBody(found.body)) throw new HttpProblem('not_found', { detail: 'The report keeps no such photo.' });
          let bytes: Uint8Array | null;
          try {
            bytes = await store.storage.getObject(store.privateBucket, evidenceMediaKey(reportId, found.mediaId), { maxBytes: CHAT_IMAGE_MAX_BYTES });
          } catch (error) {
            throw new HttpProblem('service_unavailable', { detail: 'Try again in a moment.', headers: { 'retry-after': '30' }, cause: error });
          }
          if (!bytes) throw new HttpProblem('not_found', { detail: 'The report keeps no such photo.' });
          trail.record({ action: 'report.view_photo', target: 'report', targetId: reportId, detail: { messageId } });
          return bytes;
        });
      } finally {
        // Counted only once committed with its audit row.
        if (!shown) await ticket.refund();
      }
      return reply
        .code(200)
        // Only the send's own re-encoded copy is ever kept (WebP, no metadata).
        .header('content-type', 'image/webp')
        .header('cache-control', 'no-store')
        .header('content-disposition', 'inline')
        .send(Buffer.from(shown.buffer, shown.byteOffset, shown.byteLength));
    },
  );

  app.post(
    '/v1/admin/reports/:id/assign',
    {
      preHandler: app.requirePermission('reports.assign'),
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Take a report, give it to an admin, or give it back', params: reportParams, body: adminReportAssignRequestSchema, response: { 200: adminReportSummarySchema } },
    },
    async (request) => {
      const reportId = request.params.id;
      const to = request.body.to === null ? null : Number(request.body.to);
      const from = request.body.from === null ? null : Number(request.body.from);
      const report = await adminWrite(app, request, async (tx, trail) => {
        const outcome = await adminAssignReport(tx, { reportId, to, from });
        switch (outcome.outcome) {
          case 'missing':
            throw noSuchReport();
          case 'closed':
            throw adminConflict('already_closed', 'Already closed.');
          case 'unknown_admin':
            throw fieldInvalid('/to', 'unknown_admin', 'No such admin, or the account is disabled.');
          case 'taken':
            throw adminConflict('taken', 'Someone else took it.');
          case 'unchanged':
            trail.unchanged();
            return outcome.report;
          case 'assigned':
            trail.record({
              action: 'report.assign',
              target: 'report',
              targetId: reportId,
              detail: {
                before: { assignee: outcome.before.assignee === null ? null : String(outcome.before.assignee), status: reportStatus.name(outcome.before.status) },
                after: { assignee: to === null ? null : String(to), status: reportStatus.name(outcome.report.status) },
              },
            });
            return outcome.report;
        }
      });
      return reportSummaryOf(app, report, userReadScope(app, request));
    },
  );

  for (const kind of ['resolve', 'dismiss'] as const) {
    app.post(
      `/v1/admin/reports/:id/${kind}`,
      {
        preHandler: app.requirePermission('reports.resolve'),
        config: { pgBudget: 2 },
        schema: {
          tags,
          summary: kind === 'resolve' ? 'Close a report with an action' : 'Close a report without an action',
          params: reportParams,
          body: adminReportCloseRequestSchema,
          response: { 200: adminReportCloseSchema },
        },
      },
      async (request) => closeReport(app, request, request.params.id, kind, request.body),
    );
  }

  const penaltyGuards = {
    warn: app.requirePermission(PENALTY_PERMISSION.warn),
    suspend: app.requirePermission(PENALTY_PERMISSION.suspend),
    ban: app.requirePermission(PENALTY_PERMISSION.ban),
    shadowban: app.requirePermission(PENALTY_PERMISSION.shadowban),
  } as const satisfies Record<AdminPenaltyKind, unknown>;
  const signInGuard = app.requirePermission('moderation.device_bans');

  app.post(
    '/v1/admin/reports/:id/penalty',
    {
      preHandler: app.requirePermission('reports.resolve'),
      // The close and the penalty with its audit rows; a ban of what the person signs in with adds one.
      config: { pgBudget: PENALTY_PG_BUDGET },
      schema: {
        tags,
        summary: 'Warn, suspend or ban the person a report is about, and close the report with it',
        params: reportParams,
        body: adminReportPenaltyRequestSchema,
        response: { 200: adminReportPenaltySchema },
      },
    },
    async (request, reply): Promise<AdminReportPenalty> => {
      const reportId = request.params.id;
      const body = request.body;
      const { kind, reason } = body;
      // What this admin may not do is refused before anything is read.
      await penaltyGuards[kind].call(app, request, reply);
      const signIn = body.kind === 'ban' && body.signIn === true;
      if (signIn) {
        await signInGuard.call(app, request, reply);
        if (request.pgTally?.budget !== undefined) request.pgTally.budget += 1;
      }
      const endsAt = checkPenaltyEnd('endsAt' in body ? body.endsAt : undefined, Date.now());
      const reasonText = body.kind === 'shadowban' ? englishReason(app.cfg.get(), 'moderation', moderationReason.code(reason)) : body.reasonText;
      const note = body.note ? body.note : undefined;
      const adminId = adminIdOf(request);
      const [actionId, banRecordId] = await withIdLease(() => [app.ids.nextId(), app.ids.nextId()] as const);
      const { closed, written } = await adminWrite(app, request, async (tx, trail) => {
        // The report first: it is judged on its locked row, so the penalty is taken once however many press at once.
        const closed = await closeIn(app, request, tx, trail, { reportId, status: 3, resolution: RESOLUTION_OF_PENALTY[kind], note: note ?? null, sameTarget: body.sameTarget ?? false, penalty: null });
        const userId = closed.reports[0]!.reported.id;
        const written = await recordPenalty(tx, trail, { actionId, userId, kind, reason, reasonText, note, endsAt, adminId, reportId }).catch((error: unknown) => {
          // Erased for good since the report was read: there is nobody to punish, and the report stays open.
          if (error instanceof HttpProblem && error.code === 'not_found') throw adminConflict('account_purged', 'The account of this person is erased.');
          throw error;
        });
        if (signIn) {
          const bans = await adminBanFromUser(tx, {
            userId,
            kinds: deviceBanKind.names.map((name) => deviceBanKind.code(name)),
            expiresAt: endsAt ? endsAt.toISOString() : null,
            // Without a note, the reason as a code (the panel's list of bans words it in its reader's language).
            reason: note ? note.slice(0, 500) : `moderation:${reason}`,
            adminId,
            actionId: banRecordId,
            forAction: actionId,
          });
          if (bans.outcome === 'banned') for (const created of bans.bans) trail.record(createdBanAuditOf(app, created));
        }
        return { closed, written };
      });
      await afterClose(app, request, reportId, closed);
      const { reported } = closed.reports[0]!;
      const sideEffects = await penaltyAfterCommit(app, request, written, { actionId, userId: reported.id, publicId: app.publicIds.user.encode(reported.id), endsAt });
      const scope = userReadScope(app, request);
      return { items: closed.reports.map((row) => reportSummaryOf(app, row, scope)), action: actionOf(written.action, scope), sideEffects };
    },
  );

  app.post(
    '/v1/admin/reports/:id/hold-and-file',
    {
      preHandler: hold,
      config: { pgBudget: 2 },
      schema: { tags, summary: 'File a report with an authority and keep what it is about', params: reportParams, body: adminHoldAndFileRequestSchema, response: { 200: adminHoldAndFileSchema } },
    },
    async (request) => {
      const reportId = request.params.id;
      const adminId = adminIdOf(request);
      const externalRef = request.body.externalRef ?? null;
      const [userHoldId, matchHoldId] = await withIdLease(() => [app.ids.nextId(), app.ids.nextId()] as const);
      const filed = await adminWrite(app, request, async (tx, trail) => {
        const outcome = await adminHoldAndFile(tx, { reportId, adminId, authority: filingAuthority.code(request.body.authority), externalRef, userHoldId, matchHoldId });
        if (outcome.outcome === 'missing') throw noSuchReport();
        if (outcome.outcome === 'filed_already') throw adminConflict('already_filed', 'Already filed.');
        trail.record({
          action: 'report.file',
          target: 'report',
          targetId: reportId,
          detail: { authority: request.body.authority, externalRef, holds: outcome.created.map((h) => h.id) },
        });
        for (const h of outcome.created) {
          trail.record({
            action: 'hold.create',
            target: 'legal_hold',
            targetId: h.id,
            detail: {
              kind: legalHoldKind.nameOrUndefined(h.kind) ?? null,
              ...(h.user ? { user: app.publicIds.user.encode(h.user.id) } : {}),
              conversationId: h.conversationId,
              reportId,
              authorityRef: h.authorityRef,
            },
          });
        }
        return outcome;
      });
      return { filing: filingOf(filed.filing), holds: filed.holds.map((h) => holdOf(app, h)) };
    },
  );

  app.get(
    '/v1/admin/holds',
    {
      preHandler: hold,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'Legal holds, newest first: active or released', querystring: adminHoldListQuerySchema, response: { 200: adminHoldPageSchema } },
    },
    async (request) => {
      const { state, limit, cursor } = request.query;
      const key = readCursorKey(idCursor, cursor);
      const rows = await adminHoldList(app.pg, { state, beforeId: key?.id ?? null, limit: limit + 1 });
      return pageOf(rows, limit, (row) => holdOf(app, row), (row) => ({ id: row.id }));
    },
  );

  app.post(
    '/v1/admin/holds',
    {
      preHandler: hold,
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Place a legal hold on an account or a conversation', body: adminHoldCreateRequestSchema, response: { 201: adminHoldSchema } },
    },
    async (request, reply) => {
      const body = request.body;
      if (body.user === undefined && body.conversationId === undefined) throw fieldInvalid('', 'no_target', 'Name a person or a conversation.');
      const userId = body.user === undefined ? null : app.publicIds.user.decodeId(body.user);
      if (body.user !== undefined && userId === null) throw fieldInvalid('/user', 'unknown_user', 'No such person.');
      const adminId = adminIdOf(request);
      const holdId = await withIdLease(() => app.ids.nextId());
      const created = await adminWrite(app, request, async (tx, trail) => {
        const outcome = await adminCreateHold(tx, {
          id: holdId,
          userId,
          matchId: body.conversationId ?? null,
          reportId: body.reportId ?? null,
          kind: legalHoldKind.code(body.kind),
          adminId,
          authorityRef: body.authorityRef ?? null,
        });
        if (outcome.outcome !== 'created') {
          const [pointer, message] =
            outcome.outcome === 'unknown_user' ? ['/user', 'No such person.'] : outcome.outcome === 'unknown_conversation' ? ['/conversationId', 'No such conversation.'] : ['/reportId', 'No such report.'];
          throw fieldInvalid(pointer, outcome.outcome, message);
        }
        trail.record({
          action: 'hold.create',
          target: 'legal_hold',
          targetId: holdId,
          detail: {
            kind: body.kind,
            ...(body.user ? { user: body.user } : {}),
            conversationId: body.conversationId ?? null,
            reportId: body.reportId ?? null,
            authorityRef: body.authorityRef ?? null,
          },
        });
        return outcome.hold;
      });
      reply.code(201);
      return holdOf(app, created);
    },
  );

  app.post(
    '/v1/admin/holds/:id/release',
    {
      preHandler: hold,
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Release a legal hold, with the reason', params: holdParams, body: adminHoldReleaseRequestSchema, response: { 200: adminHoldSchema } },
    },
    async (request) => {
      const holdId = request.params.id;
      const adminId = adminIdOf(request);
      const reason = request.body.reason;
      const released = await adminWrite(app, request, async (tx, trail) => {
        const outcome = await adminReleaseHold(tx, { holdId, adminId, reason });
        if (outcome.outcome === 'missing') throw new HttpProblem('not_found', { detail: 'No such hold.' });
        if (outcome.outcome === 'unchanged') trail.unchanged();
        else trail.record({ action: 'hold.release', target: 'legal_hold', targetId: holdId, detail: { reason } });
        return outcome.hold;
      });
      return holdOf(app, released);
    },
  );

};
