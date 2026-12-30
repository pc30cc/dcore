import {
  adminAssignReport,
  adminCloseReports,
  adminCreateHold,
  adminEvidencePhotos,
  adminHoldAndFile,
  adminHoldList,
  adminReleaseHold,
  adminReportChat,
  adminReportDetail,
  adminReportList,
  adminRevokeModeration,
  evidenceRecordingOf,
  type AdminEvidenceItem,
  type AdminReportCursor,
  type ChatSnapshot,
  type EvidencePhotoRow,
  type ModerationEffect,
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
  adminReportPageSchema,
  adminReportSummarySchema,
  filingAuthority,
  idSchema,
  legalHoldKind,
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
  type AdminReportDetail,
  type AdminReportFiling,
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
import { adminWrite } from '../admin/audit.js';
import { exactTimeKeySchema, pageOf, readCursorKey } from '../admin/cursors.js';
import { adminModeration, afterCommit, withIdLease } from '../admin/effects.js';
import { takeAdminLimit } from '../admin/limits.js';
import {
  accountStateOf,
  actionOf,
  actionVisible,
  adminRefOf,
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
 * with `reportId`). A hold changes nothing the person sees: every purge
 * path asks legal_hold_active() first.
 */

const reportParams = z.object({ id: idSchema });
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
  const adminId = adminIdOf(request);
  const note = body.note ? body.note : null;
  const sameTarget = body.sameTarget ?? false;
  const result = await adminWrite(app, request, async (tx, trail) => {
    const closed = await adminCloseReports(tx, {
      reportId,
      status,
      resolution: reportResolution.code(body.resolution),
      adminId,
      sameTarget,
      retentionDays: app.cfg.get().app['retention.report_evidence_days'],
      penaltyKind: PENALTY_OF_RESOLUTION[body.resolution] ?? null,
    });
    if (closed.outcome === 'missing') throw noSuchReport();
    if (closed.outcome === 'closed_already') throw adminConflict('already_closed', 'Already closed.');
    // A report never reads "closed with a ban" (or a warning, a suspension, a shadowban) that was not taken.
    if (closed.outcome === 'no_action') throw fieldInvalid('/resolution', 'action_not_taken', 'No such action was taken on this person since the report.');
    for (const report of closed.reports) {
      trail.record({
        action: kind === 'resolve' ? 'report.resolve' : 'report.dismiss',
        target: 'report',
        targetId: report.id,
        detail: { status: reportStatus.name(status), resolution: body.resolution, note, sameTarget },
      });
    }
    // A detector's shadowban holds until its report is decided: any close but a shadowban lifts it, as the close.
    const lifted: ModerationEffect[] = [];
    if (body.resolution !== 'shadowban') {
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
  });
  await tellReporters(app, request, result.told);
  for (const effect of result.lifted) {
    await afterCommit(request, 'moderation effects', () => adminModeration(app).effects(effect), { reportId });
  }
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
      config: { pgBudget: 1 },
      schema: { tags, summary: 'Reports: the queue, mine, unassigned, or closed', querystring: adminReportListQuerySchema, response: { 200: adminReportPageSchema } },
    },
    async (request) => {
      const { view, limit, cursor } = request.query;
      let key: AdminReportCursor | null = null;
      if (cursor !== undefined) key = view === 'resolved' ? readCursorKey(closedCursor, cursor) : readCursorKey(openCursor, cursor);
      const rows = await adminReportList(app.pg, { view, adminId: adminIdOf(request), cursor: key, limit: limit + 1 });
      const scope = userReadScope(app, request);
      return pageOf(
        rows,
        limit,
        (row) => reportSummaryOf(app, row.report, scope),
        (row) => (view === 'resolved' ? { at: row.resolvedKey ?? '', id: row.report.id } : { p: row.priority, id: row.report.id }),
      );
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
