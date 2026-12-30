import {
  adminEvidenceSchema,
  adminHoldAndFileSchema,
  adminReportCloseSchema,
  adminReportDetailSchema,
  adminReportListSchema,
  adminReportPenaltySchema,
  adminReportSummarySchema,
  encodeCursor,
  idTime,
  problemSchemaFor,
  wireTime,
} from '@app/shared';
import { CdnUrlSigner, FakeObjectStorage, FakeRealtimePublisher, type MediaStore } from '@app/shared/server';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { VIEW_CHAT_PER_HOUR } from '../src/routes/adminReports.js';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { json, migratedDatabase, row, seedUser, setAppConfig, statements, type SeededUser, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, auditRows, installAuditFailure, refuseAudit, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { seedAction, seedEvidenceReport, seedMatch, seedPhone, seedPhoto, seedReport } from './moderationSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * Reports in the admin panel, on PostgreSQL and Valkey: the four views and
 * their cursors (each from its index), a report's page (its filings, the
 * photos they name as they are now, holds, filing, actions, other reports,
 * history), the chat evidence (audited; the sender as a role; nothing
 * audited when nothing is shown), assignment races, closing with and
 * without an action, and filing with an authority (with the holds it
 * places).
 */

const ADMIN_IP = '93.184.216.34';
const REPORT_TARGET = 3;
const HOLD_TARGET = 16;

describe.skipIf(!hasInfrastructure)('admin: reports', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  const realtime = new FakeRealtimePublisher();
  const media: MediaStore = {
    storage: new FakeObjectStorage(),
    privateBucket: 'uploads',
    mediaBucket: 'media',
    urls: new CdnUrlSigner({ baseUrl: 'https://cdn.test.invalid', signingKey: 'admin-reports-cdn-signing-key-012345', scheme: 'hmac' }),
  };
  const jobs = new MemoryJobProducer();
  const admins = new Map<string, AdminSession>();
  const rawIds: string[] = [];
  const bodies: string[] = [];

  beforeAll(async () => {
    db = await migratedDatabase();
    await installAuditFailure(db);
    h = await startAdminHarness(db, {}, { jobs, realtime, media });
    for (const role of ['superadmin', 'admin', 'moderator', 'support', 'analyst']) admins.set(role, await adminAs(h, role));
    admins.set('moderator2', await adminAs(h, 'moderator'));
  }, 120_000);

  afterAll(async () => {
    for (const id of rawIds) for (const body of bodies) expect(body.includes(id), `raw id ${id} in a response`).toBe(false);
    await h?.close();
    await db?.drop();
  });

  beforeEach(async () => {
    await refuseAudit(db);
  });

  async function person(name: string): Promise<SeededUser> {
    const user = await seedUser(h, { name });
    rawIds.push(user.id);
    return user;
  }

  const tokenOf = (role: string) => admins.get(role)!.accessToken;
  const idOf = (role: string) => String(admins.get(role)!.account.id);

  async function get(url: string, role = 'moderator'): Promise<LightMyRequestResponse> {
    const response = await admin(h, url, undefined, { token: tokenOf(role), ip: ADMIN_IP });
    bodies.push(response.body);
    return response;
  }

  async function post(url: string, body: unknown = {}, role = 'moderator'): Promise<LightMyRequestResponse> {
    const response = await admin(h, url, body, { token: tokenOf(role), method: 'POST', ip: ADMIN_IP });
    bodies.push(response.body);
    return response;
  }

  const errorOf = (res: LightMyRequestResponse): unknown => {
    problemSchemaFor('field_invalid').parse(res.json());
    return (json(res)['errors'] as unknown[])[0];
  };

  const reportRow = (id: string) =>
    row<{ status: number; resolution: number | null; assigned_to: number | null; resolved_by: number | null; purge_days: number | null }>(
      db,
      `SELECT status, resolution, assigned_to, resolved_by, round(extract(epoch FROM evidence_purge_at - resolved_at) / 86400)::integer AS purge_days FROM reports WHERE id = $1`,
      [id],
    );

  // ─── Lists ────────────────────────────────────────────────────────────

  describe('lists', () => {
    it('shows the queue most urgent first, paged by (priority, id); mine and unassigned; closed newest first', async () => {
      await db.sql.query(`UPDATE reports SET status = 4, resolved_at = now() - interval '10 days' WHERE status IN (1, 2)`);
      const target = await person('Listed');
      const reporter = await person('Lister');
      const urgent = await seedReport(h, { targetId: target.id, reason: 8, priority: 100 });
      const middle = await seedReport(h, { targetId: target.id, reporterId: reporter.id, priority: 60 });
      const middleToo = await seedReport(h, { targetId: target.id, priority: 60 });
      const low = await seedReport(h, { targetId: target.id, priority: 20 });

      const first = await get('/v1/admin/reports?limit=2');
      expect(first.statusCode, first.body).toBe(200);
      expect(statements(first)).toBe(2);
      const page = adminReportListSchema.parse(first.json());
      expect(page.items.map((r) => r.id)).toEqual([urgent, middle]);
      // Everything that waits, and since when the first of it: the one filed first, not the most urgent.
      expect(page).toMatchObject({ waiting: 4, oldestAt: wireTime(idTime(urgent)) });
      expect(page.items[0]).toMatchObject({ reason: 'child_safety', reported: { id: target.publicUid }, reporter: null, assignee: null, evidence: 'complete', filed: false });
      expect(page.items[1]?.reporter?.id).toBe(reporter.publicUid);
      const second = adminReportListSchema.parse((await get(`/v1/admin/reports?limit=2&cursor=${page.nextCursor}`)).json());
      expect(second.items.map((r) => r.id)).toEqual([middleToo, low]);

      expect((await post(`/v1/admin/reports/${middle}/assign`, { to: idOf('moderator'), from: null })).statusCode).toBe(200);
      const mine = adminReportListSchema.parse((await get('/v1/admin/reports?view=mine')).json());
      expect(mine).toMatchObject({ items: [{ id: middle }], waiting: 1, oldestAt: wireTime(idTime(middle)) });
      expect((await get('/v1/admin/reports?view=mine', 'admin')).json()).toEqual({ items: [], nextCursor: null, waiting: 0 });
      const free = adminReportListSchema.parse((await get('/v1/admin/reports?view=unassigned')).json());
      expect([free.items.map((r) => r.id), free.waiting]).toEqual([[urgent, middleToo, low], 3]);

      await post(`/v1/admin/reports/${low}/dismiss`, { resolution: 'no_violation' });
      await post(`/v1/admin/reports/${urgent}/resolve`, { resolution: 'content_removed' });
      const done = await get('/v1/admin/reports?view=resolved&limit=1');
      expect(statements(done)).toBe(1);
      const closed = adminReportListSchema.parse(done.json());
      expect(closed.waiting).toBeUndefined();
      expect(closed.items.map((r) => [r.id, r.status, r.resolution])).toEqual([[urgent, 'actioned', 'content_removed']]);
      const older = adminReportListSchema.parse((await get(`/v1/admin/reports?view=resolved&limit=1&cursor=${closed.nextCursor}`)).json());
      expect(older.items.map((r) => [r.id, r.status, r.resolution])).toEqual([[low, 'dismissed', 'no_violation']]);
      // A cursor of the open views is not one of the closed view.
      expect((await get(`/v1/admin/reports?view=resolved&cursor=${page.nextCursor}`)).statusCode).toBe(400);
      // A hand-made cursor whose time is no time: 400 at the cursor, never a failed cast.
      const madeUp = await get(`/v1/admin/reports?view=resolved&cursor=${encodeCursor({ at: '2026-13-45T25:61:61.000000Z', id: urgent })}`);
      expect(madeUp.statusCode).toBe(400);
      expect(madeUp.json<{ errors?: { pointer: string }[] }>().errors?.[0]?.pointer).toBe('/cursor');
    });

    it('is for the roles holding reports.read', async () => {
      expect((await get('/v1/admin/reports', 'admin')).statusCode).toBe(200);
      const refused = await get('/v1/admin/reports', 'support');
      expect(refused.statusCode).toBe(403);
      problemSchemaFor('forbidden').parse(refused.json());
      expect((await get('/v1/admin/reports', 'analyst')).statusCode).toBe(403);
      expect((await admin(h, '/v1/admin/reports')).statusCode).toBe(401);
    });
  });

  // ─── A report's page and its evidence ─────────────────────────────────

  describe('report page', () => {
    async function chatReport() {
      const reported = await person('Reported Person');
      const reporter = await person('Reporter Person');
      const matchId = await seedMatch(h, reported.id, reporter.id);
      const photo = await seedPhoto(h, reported.id, { status: 3 });
      const prompt = Number((await row<{ id: number }>(db, `INSERT INTO prompt_defs (kind, i18n) VALUES (1, '{"en": "A good day", "fa": "یک روز خوب"}') RETURNING id`)).id);
      const filingId = h.app.ids.nextId();
      const nowMs = Date.now();
      const reportId = await seedEvidenceReport(h, {
        targetId: reported.id,
        reporterId: reporter.id,
        matchId,
        context: 2,
        reason: 2,
        details: 'They kept writing after I asked them to stop.',
        evidence: {
          v: 1,
          items: [
            {
              reportId: filingId,
              atMs: nowMs - 60_000,
              context: 2,
              reason: 2,
              details: 'They kept writing after I asked them to stop.',
              conversationId: matchId,
              messageIds: ['1001', '1002'],
              profile: { name: 'Reported Person', about: 'Hi', textState: 2, prompts: [{ promptId: prompt, answer: 'Tea', status: 2 }], photos: [photo, '999999999999'] },
            },
          ],
          chat: [
            {
              filingId,
              conversationId: matchId,
              takenAtMs: nowMs - 30_000,
              messages: [
                { id: '1001', senderId: reported.id, kind: 1, flags: 1, body: 'Answer me', atMs: nowMs - 120_000 },
                { id: '1002', senderId: reporter.id, kind: 1, flags: 0, body: 'Please stop', atMs: nowMs - 110_000 },
                { id: '1003', senderId: reported.id, kind: 2, flags: 0, atMs: nowMs - 100_000, fromStream: true },
              ],
            },
          ],
        },
      });
      return { reported, reporter, matchId, photo, prompt, filingId, reportId };
    }

    it('shows the filings with the profile as it was and the photos as they are, without the chat; two statements', async () => {
      const r = await chatReport();
      const other = await seedReport(h, { targetId: r.reported.id, reason: 7 });
      const res = await get(`/v1/admin/reports/${r.reportId}`);
      expect(res.statusCode, res.body).toBe(200);
      expect(statements(res)).toBe(2);
      const detail = adminReportDetailSchema.parse(res.json());
      expect(detail).toMatchObject({
        id: r.reportId,
        reason: 'harassment',
        context: 'chat',
        details: 'They kept writing after I asked them to stop.',
        conversationId: r.matchId,
        holds: [],
        filing: null,
        actions: [],
        otherOpen: [{ id: other }],
        history: [],
      });
      expect(detail.childSafetyContact).toBeUndefined();
      expect(detail.filings).toHaveLength(1);
      expect(detail.filings[0]).toMatchObject({ id: r.filingId, context: 'chat', reason: 'harassment', messages: 2, conversationId: r.matchId });
      expect(detail.filings[0]?.profile).toMatchObject({
        name: 'Reported Person',
        about: 'Hi',
        textState: 'approved',
        prompts: [{ promptId: r.prompt, answer: 'Tea', status: 'approved' }],
        photos: [{ id: r.photo, status: 'approved' }, { id: '999999999999' }],
      });
      expect(detail.filings[0]?.profile?.photos[0]?.thumbUrl).toMatch(/^https:\/\/cdn\.test\.invalid\//);
      // No message of the chat is on the page.
      expect(res.body).not.toContain('Answer me');
      expect(res.body).not.toContain('Please stop');
      // A report naming no photo is one statement.
      const plain = await seedReport(h, { targetId: r.reported.id });
      expect(statements(await get(`/v1/admin/reports/${plain}`))).toBe(1);
      expect((await get('/v1/admin/reports/99999999999')).statusCode).toBe(404);
    });

    it('names whom to contact for a child-safety report, when set', async () => {
      const target = await person('Child Safety Target');
      const report = await seedReport(h, { targetId: target.id, reason: 8 });
      expect(adminReportDetailSchema.parse((await get(`/v1/admin/reports/${report}`)).json()).childSafetyContact).toBeUndefined();
      await setAppConfig(h, 'safety.child_safety_contact', { name: 'Safety Desk', email: 'safety@example.com' });
      expect(adminReportDetailSchema.parse((await get(`/v1/admin/reports/${report}`)).json()).childSafetyContact).toEqual({ name: 'Safety Desk', email: 'safety@example.com' });
      await setAppConfig(h, 'safety.child_safety_contact', { name: null, email: null });
    });

    it('says what was decided about the person besides, and the language they read; the record only to a caller who may read people', async () => {
      const u = await person('With A Record');
      await db.sql.query(`UPDATE users SET locale = 'fa-IR' WHERE id = $1`, [u.id]);
      const report = await seedReport(h, { targetId: u.id });
      const other = await seedReport(h, { targetId: u.id, reason: 7 });
      const warned = await seedAction(h, u.id, 1, 'Be kind.');
      const hidden = await seedAction(h, u.id, 4, 'Spam.', { reportId: other });
      const here = await seedAction(h, u.id, 1, 'On this one.', { reportId: report });
      const page = async (role: string) => {
        const res = await get(`/v1/admin/reports/${report}`, role);
        expect(res.statusCode, res.body).toBe(200);
        expect(statements(res)).toBeLessThanOrEqual(2);
        return adminReportDetailSchema.parse(res.json());
      };
      const seen = await page('moderator');
      expect(seen.locale).toBe('fa-IR');
      expect(seen.actions.map((a) => a.id)).toEqual([here]);
      expect(seen.record!.map((a) => [a.id, a.kind, a.reasonText])).toEqual([
        [hidden, 'shadowban', 'Spam.'],
        [warned, 'warning', 'Be kind.'],
      ]);
      // No danger here: no numbers to call.
      expect(seen.emergency).toBeUndefined();

      await db.sql.query(`INSERT INTO admin_roles (id, key, names) VALUES (45, 'complaints_only', '{"en": "Complaints only"}'), (46, 'complaints_people', '{"en": "Complaints and people"}') ON CONFLICT (key) DO NOTHING`);
      await db.sql.query(`INSERT INTO admin_role_permissions (role_id, permission) VALUES (45, 'reports.read'), (46, 'reports.read'), (46, 'users.read') ON CONFLICT DO NOTHING`);
      await h.app.adminAuth.roles.reload();
      for (const role of ['complaints_only', 'complaints_people']) admins.set(role, await adminAs(h, role));
      expect((await page('complaints_only')).record).toBeUndefined();
      // Whoever may not see shadowbans is not told of one here either.
      expect((await page('complaints_people')).record!.map((a) => a.id)).toEqual([warned]);
    });

    it('names whom to call for a report of danger: where whoever filed it lives, else the numbers of any country', async () => {
      const target = await person('Dangerous');
      await db.sql.query(`UPDATE users SET country = 'TR' WHERE id = $1`, [target.id]);
      const reporter = await person('Afraid');
      const emergency = async (reportId: string) => adminReportDetailSchema.parse((await get(`/v1/admin/reports/${reportId}`)).json()).emergency;
      const threat = await seedReport(h, { targetId: target.id, reporterId: reporter.id, reason: 6 });
      const numbers = await emergency(threat);
      expect(numbers).toEqual({
        country: 'IR',
        numbers: [
          { kind: 'police', number: '110' },
          { kind: 'ambulance', number: '115' },
          { kind: 'fire', number: '125' },
        ],
      });
      // Nobody filed it (a detector): the reported person's country.
      expect(await emergency(await seedReport(h, { targetId: target.id, reason: 8 }))).toEqual({ country: 'TR', numbers: [{ kind: 'emergency', number: '112' }] });
      await db.sql.query(`UPDATE users SET country = 'DE' WHERE id = $1`, [reporter.id]);
      expect(await emergency(threat)).toEqual({ country: 'DE', numbers: [{ kind: 'emergency', number: '112' }] });
      expect(await emergency(await seedReport(h, { targetId: reporter.id, reporterId: target.id, reason: 2 }))).toBeUndefined();
    });

    it('shows the chat only through the audited evidence view, the senders as roles', async () => {
      const r = await chatReport();
      const res = await post(`/v1/admin/reports/${r.reportId}/evidence`);
      expect(res.statusCode, res.body).toBe(200);
      expect(statements(res)).toBe(2);
      expect(res.headers['cache-control']).toBe('no-store');
      const evidence = adminEvidenceSchema.parse(res.json());
      expect(evidence.chat).toHaveLength(1);
      // The filing named 1001 and 1002.
      expect(evidence.chat[0]?.messages.map((m) => [m.from, m.kind, m.body, m.flags, m.late, m.named])).toEqual([
        ['reported', 'text', 'Answer me', ['risky'], false, true],
        ['reporter', 'text', 'Please stop', [], false, true],
        ['reported', 'image', null, [], true, false],
      ]);
      expect(res.body).not.toContain(r.reported.id);
      expect(res.body).not.toContain(r.reporter.id);
      const audits = await auditRows(db, { action: 'report.view_chat', targetType: REPORT_TARGET, targetId: r.reportId });
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({ ip: ADMIN_IP, session_id: admins.get('moderator')!.sessionId, detail: { snapshots: 1, messages: 3 } });
      expect(JSON.stringify(audits[0]?.detail)).not.toContain('Answer me');
    });

    it('writes nothing when there is no chat to show, and shows nothing when the audit row is refused', async () => {
      const target = await person('No Chat');
      const plain = await seedReport(h, { targetId: target.id });
      const none = await post(`/v1/admin/reports/${plain}/evidence`);
      expect(adminEvidenceSchema.parse(none.json()).chat).toEqual([]);
      expect(statements(none)).toBe(1);
      expect(await auditRows(db, { action: 'report.view_chat', targetId: plain })).toEqual([]);

      const r = await chatReport();
      await refuseAudit(db, 'report.view_chat');
      const refused = await post(`/v1/admin/reports/${r.reportId}/evidence`);
      expect(refused.statusCode).toBe(500);
      expect(refused.body).not.toContain('Answer me');
      expect(await auditRows(db, { action: 'report.view_chat', targetId: r.reportId })).toEqual([]);
      expect((await post(`/v1/admin/reports/${r.reportId}/evidence`, {}, 'support')).statusCode).toBe(403);
      expect((await post('/v1/admin/reports/99999999999/evidence')).statusCode).toBe(404);
    });

    it('reads at most 60 chats an hour per admin, counting only the views it shows; fails closed', async () => {
      const r = await chatReport();
      const plain = await seedReport(h, { targetId: r.reported.id });
      const busy = await adminAs(h, 'moderator');
      const view = (reportId: string) => admin(h, `/v1/admin/reports/${reportId}/evidence`, {}, { token: busy.accessToken, method: 'POST', ip: ADMIN_IP });
      // Nothing shown (no chat, no such report) counts nothing.
      for (let i = 0; i < 5; i += 1) {
        expect((await view(plain)).statusCode).toBe(200);
        expect((await view('99999999999')).statusCode).toBe(404);
      }
      for (let i = 0; i < VIEW_CHAT_PER_HOUR; i += 1) expect((await view(r.reportId)).statusCode).toBe(200);
      const limited = await view(r.reportId);
      expect(limited.statusCode).toBe(429);
      problemSchemaFor('rate_limited').parse(limited.json());
      expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
      expect(limited.body).not.toContain('Answer me');
      expect((await auditRows(db, { action: 'report.view_chat', targetId: r.reportId })).filter((a) => a.admin_id === busy.account.id)).toHaveLength(VIEW_CHAT_PER_HOUR);
      // Another admin has their own count; Valkey down refuses the view.
      expect((await post(`/v1/admin/reports/${r.reportId}/evidence`)).statusCode).toBe(200);
      vi.spyOn(h.app.limits, 'take').mockRejectedValueOnce(new Error('valkey down'));
      expect((await post(`/v1/admin/reports/${r.reportId}/evidence`)).statusCode).toBe(503);
    });

    it('plays a voice message the report kept, each play audited; nothing else, and nothing without its row', async () => {
      const reported = await person('Voice Reported');
      const reporter = await person('Voice Reporter');
      const matchId = await seedMatch(h, reported.id, reporter.id);
      const filingId = h.app.ids.nextId();
      const nowMs = Date.now();
      const voiceBody = JSON.stringify({ v: 1, mt: 'audio/mp4', ms: 7_420 });
      const reportId = await seedEvidenceReport(h, {
        targetId: reported.id,
        reporterId: reporter.id,
        matchId,
        context: 2,
        evidence: {
          v: 1,
          items: [{ reportId: filingId, atMs: nowMs - 60_000, context: 2, reason: 2, conversationId: matchId, messageIds: [] }],
          chat: [
            {
              filingId,
              conversationId: matchId,
              takenAtMs: nowMs - 30_000,
              messages: [
                { id: '2001', senderId: reported.id, kind: 3, flags: 0, refId: '7001', body: voiceBody, atMs: nowMs - 120_000 },
                { id: '2002', senderId: reported.id, kind: 3, flags: 0, refId: '7002', body: voiceBody, atMs: nowMs - 110_000 },
                { id: '2003', senderId: reporter.id, kind: 1, flags: 0, body: 'Stop sending these', atMs: nowMs - 100_000 },
              ],
            },
          ],
        },
      });
      const bytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 77, 52, 65, 32, 1, 2, 3, 4]);
      await media.storage.putObject('uploads', `e/${reportId}/7001`, bytes, { contentType: 'audio/mp4' });

      // The evidence shows a voice message by its length, never its stored summary.
      const shown = adminEvidenceSchema.parse((await post(`/v1/admin/reports/${reportId}/evidence`)).json());
      expect(shown.chat[0]?.messages.map((m) => [m.kind, m.body, m.voice ?? null])).toEqual([
        ['voice', null, { durationMs: 7_420 }],
        ['voice', null, { durationMs: 7_420 }],
        ['text', 'Stop sending these', null],
      ]);

      const play = await post(`/v1/admin/reports/${reportId}/evidence/2001/recording`);
      expect(play.statusCode, play.body).toBe(200);
      expect(statements(play)).toBe(2);
      expect(play.headers['content-type']).toBe('audio/mp4');
      expect(play.headers['cache-control']).toBe('no-store');
      expect(new Uint8Array(play.rawPayload)).toEqual(bytes);
      const audits = await auditRows(db, { action: 'report.listen_recording', targetType: REPORT_TARGET, targetId: reportId });
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({ ip: ADMIN_IP, session_id: admins.get('moderator')!.sessionId, detail: { messageId: '2001' } });

      // A text message, a message of another report, a copy that is gone: 404, nothing written.
      expect((await post(`/v1/admin/reports/${reportId}/evidence/2003/recording`)).statusCode).toBe(404);
      expect((await post(`/v1/admin/reports/${reportId}/evidence/2002/recording`)).statusCode).toBe(404);
      const other = await seedReport(h, { targetId: reported.id });
      expect((await post(`/v1/admin/reports/${other}/evidence/2001/recording`)).statusCode).toBe(404);
      expect(await auditRows(db, { action: 'report.listen_recording', targetId: reportId })).toHaveLength(1);
      // Without the permission, nothing; with the audit row refused, no bytes.
      expect((await post(`/v1/admin/reports/${reportId}/evidence/2001/recording`, {}, 'support')).statusCode).toBe(403);
      await refuseAudit(db, 'report.listen_recording');
      const refused = await post(`/v1/admin/reports/${reportId}/evidence/2001/recording`);
      expect(refused.statusCode).toBe(500);
      expect(refused.headers['content-type']).not.toBe('audio/mp4');
      expect(await auditRows(db, { action: 'report.listen_recording', targetId: reportId })).toHaveLength(1);
    });

    it('shows a photo message the report kept, each view audited; never as a recording, and nothing without its row', async () => {
      const reported = await person('Photo Reported');
      const reporter = await person('Photo Reporter');
      const matchId = await seedMatch(h, reported.id, reporter.id);
      const filingId = h.app.ids.nextId();
      const nowMs = Date.now();
      const photoBody = JSON.stringify({ v: 1, mt: 'image/webp', w: 800, h: 600, bh: 'LEHV6nWB2yk8pyo0adR*.7kCMdnj' });
      const reportId = await seedEvidenceReport(h, {
        targetId: reported.id,
        reporterId: reporter.id,
        matchId,
        context: 2,
        evidence: {
          v: 1,
          items: [{ reportId: filingId, atMs: nowMs - 60_000, context: 2, reason: 2, conversationId: matchId, messageIds: [] }],
          chat: [
            {
              filingId,
              conversationId: matchId,
              takenAtMs: nowMs - 30_000,
              messages: [
                { id: '3001', senderId: reported.id, kind: 2, flags: 0, refId: '8001', body: photoBody, atMs: nowMs - 120_000 },
                { id: '3002', senderId: reporter.id, kind: 1, flags: 0, body: 'Please stop', atMs: nowMs - 100_000 },
              ],
            },
          ],
        },
      });
      const bytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 24, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1, 2, 3, 4]);
      await media.storage.putObject('uploads', `e/${reportId}/8001`, bytes, { contentType: 'image/webp' });

      // The evidence shows a photo by its size, never its stored summary.
      const shown = adminEvidenceSchema.parse((await post(`/v1/admin/reports/${reportId}/evidence`)).json());
      expect(shown.chat[0]?.messages.map((m) => [m.kind, m.body, m.photo ?? null])).toEqual([
        ['image', null, { width: 800, height: 600 }],
        ['text', 'Please stop', null],
      ]);

      const view = await post(`/v1/admin/reports/${reportId}/evidence/3001/photo`);
      expect(view.statusCode, view.body).toBe(200);
      expect(statements(view)).toBe(2);
      expect(view.headers['content-type']).toBe('image/webp');
      expect(view.headers['cache-control']).toBe('no-store');
      expect(new Uint8Array(view.rawPayload)).toEqual(bytes);
      const audits = await auditRows(db, { action: 'report.view_photo', targetType: REPORT_TARGET, targetId: reportId });
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({ ip: ADMIN_IP, session_id: admins.get('moderator')!.sessionId, detail: { messageId: '3001' } });

      // A text message, a photo asked as a recording, another report: 404, nothing written.
      expect((await post(`/v1/admin/reports/${reportId}/evidence/3002/photo`)).statusCode).toBe(404);
      expect((await post(`/v1/admin/reports/${reportId}/evidence/3001/recording`)).statusCode).toBe(404);
      const other = await seedReport(h, { targetId: reported.id });
      expect((await post(`/v1/admin/reports/${other}/evidence/3001/photo`)).statusCode).toBe(404);
      expect(await auditRows(db, { action: 'report.view_photo', targetId: reportId })).toHaveLength(1);
      expect(await auditRows(db, { action: 'report.listen_recording', targetId: reportId })).toHaveLength(0);
      expect((await post(`/v1/admin/reports/${reportId}/evidence/3001/photo`, {}, 'support')).statusCode).toBe(403);
      await refuseAudit(db, 'report.view_photo');
      const refused = await post(`/v1/admin/reports/${reportId}/evidence/3001/photo`);
      expect(refused.statusCode).toBe(500);
      expect(refused.headers['content-type']).not.toBe('image/webp');
      expect(await auditRows(db, { action: 'report.view_photo', targetId: reportId })).toHaveLength(1);
    });

    it('labels a view-once photo of the evidence, and says when its file was gone before the report kept it', async () => {
      const reported = await person('Once Reported');
      const reporter = await person('Once Reporter');
      const matchId = await seedMatch(h, reported.id, reporter.id);
      const filingId = h.app.ids.nextId();
      const nowMs = Date.now();
      const body = JSON.stringify({ v: 1, mt: 'image/webp', w: 800, h: 600, bh: 'LEHV6nWB2yk8pyo0adR*.7kCMdnj', vo: 1 });
      const reportId = await seedEvidenceReport(h, {
        targetId: reported.id,
        reporterId: reporter.id,
        matchId,
        context: 2,
        evidence: {
          v: 1,
          items: [{ reportId: filingId, atMs: nowMs - 60_000, context: 2, reason: 2, conversationId: matchId, messageIds: [] }],
          chat: [
            {
              filingId,
              conversationId: matchId,
              takenAtMs: nowMs - 30_000,
              messages: [
                // Kept within the day, opened or not; one deleted before the evidence was taken.
                { id: '4001', senderId: reported.id, kind: 2, flags: 16, refId: '8101', body, atMs: nowMs - 120_000 },
                { id: '4002', senderId: reported.id, kind: 2, flags: 16 | 32, refId: '8102', body, atMs: nowMs - 110_000 },
                { id: '4003', senderId: reported.id, kind: 2, flags: 16 | 32 | 64, refId: '8103', body, atMs: nowMs - 100_000 },
                { id: '4004', senderId: reported.id, kind: 2, flags: 16 | 64, refId: '8104', body, atMs: nowMs - 90_000 },
              ],
            },
          ],
        },
      });
      const shown = adminEvidenceSchema.parse((await post(`/v1/admin/reports/${reportId}/evidence`)).json());
      expect(shown.chat[0]?.messages.map((m) => [m.id, m.body, m.photo ?? null, m.flags])).toEqual([
        ['4001', null, { width: 800, height: 600, viewOnce: true }, ['view_once']],
        ['4002', null, { width: 800, height: 600, viewOnce: true }, ['view_once', 'view_once_opened']],
        ['4003', null, { width: 800, height: 600, viewOnce: true, cleared: true }, ['view_once', 'view_once_opened', 'view_once_cleared']],
        ['4004', null, { width: 800, height: 600, viewOnce: true, cleared: true }, ['view_once', 'view_once_cleared']],
      ]);
      // The copy the report kept is shown as any photo (audited); none kept: 404.
      await media.storage.putObject('uploads', `e/${reportId}/8101`, new Uint8Array([0x52, 0x49, 0x46, 0x46, 8, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]), { contentType: 'image/webp' });
      expect((await post(`/v1/admin/reports/${reportId}/evidence/4001/photo`)).statusCode).toBe(200);
      expect((await post(`/v1/admin/reports/${reportId}/evidence/4003/photo`)).statusCode).toBe(404);
    });

    it('lists who did what when in its history, never an address or an audit detail', async () => {
      const r = await chatReport();
      expect((await post(`/v1/admin/reports/${r.reportId}/evidence`)).statusCode).toBe(200);
      expect((await post(`/v1/admin/reports/${r.reportId}/assign`, { to: idOf('moderator'), from: null })).statusCode).toBe(200);
      const res = await get(`/v1/admin/reports/${r.reportId}`);
      const detail = adminReportDetailSchema.parse(res.json());
      expect(detail.history.map((e) => e.action)).toEqual(['report.assign', 'report.view_chat']);
      for (const entry of json(res)['history'] as Record<string, unknown>[]) expect(Object.keys(entry).sort()).toEqual(['action', 'admin', 'at', 'id']);
      expect(res.body).not.toContain(ADMIN_IP);
      expect(res.body).not.toContain('"snapshots"');
    });
  });

  // ─── Assignment ───────────────────────────────────────────────────────

  describe('assign', () => {
    it('takes a report once: two admins at the same time, one wins, the other is told someone else took it', async () => {
      const target = await person('Race Target');
      const report = await seedReport(h, { targetId: target.id });
      const [a, b] = await Promise.all([
        post(`/v1/admin/reports/${report}/assign`, { to: idOf('moderator'), from: null }),
        post(`/v1/admin/reports/${report}/assign`, { to: idOf('moderator2'), from: null }, 'moderator2'),
      ]);
      expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
      const winner = a.statusCode === 200 ? a : b;
      expect(statements(winner)).toBe(2);
      const summary = adminReportSummarySchema.parse(winner.json());
      expect(summary.status).toBe('in_review');
      const loser = a.statusCode === 409 ? a : b;
      expect(json(loser)['detail']).toBe('Someone else took it.');
      expect(await auditRows(db, { action: 'report.assign', targetType: REPORT_TARGET, targetId: report })).toHaveLength(1);
    });

    it('gives back, refuses a disabled admin (422) and a closed report (409); the same assignment twice changes nothing', async () => {
      const target = await person('Assign Target');
      const report = await seedReport(h, { targetId: target.id });
      await post(`/v1/admin/reports/${report}/assign`, { to: idOf('moderator'), from: null });
      const same = await post(`/v1/admin/reports/${report}/assign`, { to: idOf('moderator'), from: idOf('moderator') });
      expect(same.statusCode).toBe(200);
      expect(statements(same)).toBe(1);
      const disabled = await adminAs(h, 'moderator');
      await db.sql.query(`UPDATE admin_users SET disabled_at = now() WHERE id = $1`, [disabled.account.id]);
      expect(errorOf(await post(`/v1/admin/reports/${report}/assign`, { to: String(disabled.account.id), from: idOf('moderator') }))).toMatchObject({ pointer: '/to', code: 'unknown_admin' });
      const back = await post(`/v1/admin/reports/${report}/assign`, { to: null, from: idOf('moderator') });
      expect(adminReportSummarySchema.parse(back.json())).toMatchObject({ status: 'open', assignee: null });
      expect((await auditRows(db, { action: 'report.assign', targetId: report })).map((r) => r.detail)).toEqual([
        { before: { assignee: null, status: 'open' }, after: { assignee: idOf('moderator'), status: 'in_review' } },
        { before: { assignee: idOf('moderator'), status: 'in_review' }, after: { assignee: null, status: 'open' } },
      ]);
      await post(`/v1/admin/reports/${report}/dismiss`, { resolution: 'duplicate' });
      expect((await post(`/v1/admin/reports/${report}/assign`, { to: idOf('moderator'), from: null })).statusCode).toBe(409);
      expect((await post(`/v1/admin/reports/${report}/assign`, { to: idOf('moderator'), from: null }, 'support')).statusCode).toBe(403);
    });
  });

  // ─── Closing ──────────────────────────────────────────────────────────

  describe('resolve and dismiss', () => {
    it('closes with an action, the person’s other open reports too when asked; the evidence is emptied after the retention', async () => {
      const target = await person('Close Target');
      const one = await seedReport(h, { targetId: target.id });
      const two = await seedReport(h, { targetId: target.id });
      // Never swept along: a threat report and one of another reason.
      const threat = await seedReport(h, { targetId: target.id, reason: 6 });
      const spam = await seedReport(h, { targetId: target.id, reason: 7 });
      // "Closed with a suspension" needs the suspension: none taken yet is a 422 that closes nothing.
      const early = await post(`/v1/admin/reports/${one}/resolve`, { resolution: 'suspension', sameTarget: true });
      expect(errorOf(early)).toMatchObject({ pointer: '/resolution', code: 'action_not_taken' });
      expect((await reportRow(one)).status).toBe(1);
      await seedAction(h, target.id, 2, 'Suspended for a week.', { reportId: one });
      const res = await post(`/v1/admin/reports/${one}/resolve`, { resolution: 'suspension', note: 'Suspended for a week.', sameTarget: true });
      expect(res.statusCode, res.body).toBe(200);
      expect(statements(res)).toBe(2);
      const body = adminReportCloseSchema.parse(res.json());
      expect(body.items.map((r) => [r.id, r.status, r.resolution])).toEqual([
        [one, 'actioned', 'suspension'],
        [two, 'actioned', 'suspension'],
      ]);
      for (const open of [threat, spam]) expect((await reportRow(open)).status).toBe(1);
      expect(await reportRow(one)).toMatchObject({ status: 3, resolution: 2, resolved_by: Number(idOf('moderator')), purge_days: 365 });
      for (const id of [one, two]) {
        const audits = await auditRows(db, { action: 'report.resolve', targetType: REPORT_TARGET, targetId: id });
        expect(audits.map((a) => a.detail)).toEqual([{ status: 'actioned', resolution: 'suspension', note: 'Suspended for a week.', sameTarget: true }]);
      }
      expect(json(await post(`/v1/admin/reports/${one}/dismiss`, { resolution: 'no_violation' }))['detail']).toBe('Already closed.');
    });

    it('closes a person’s reports from two admins at the same time: one closes them all, the other is told they are closed', async () => {
      for (let round = 0; round < 5; round += 1) {
        const target = await person(`Close Race ${round}`);
        const first = await seedReport(h, { targetId: target.id });
        const second = await seedReport(h, { targetId: target.id });
        const third = await seedReport(h, { targetId: target.id });
        const [a, b] = await Promise.all([
          post(`/v1/admin/reports/${first}/resolve`, { resolution: 'other_action', sameTarget: true }),
          post(`/v1/admin/reports/${third}/dismiss`, { resolution: 'no_violation', sameTarget: true }, 'moderator2'),
        ]);
        expect([a.statusCode, b.statusCode].sort(), `${a.body} ${b.body}`).toEqual([200, 409]);
        const loser = a.statusCode === 409 ? a : b;
        expect(json(loser)['detail']).toBe('Already closed.');
        const winner = adminReportCloseSchema.parse((a.statusCode === 200 ? a : b).json());
        expect(winner.items.map((r) => r.id).sort()).toEqual([first, second, third].sort());
        const statuses = await Promise.all([first, second, third].map(async (id) => (await reportRow(id)).status));
        expect(new Set(statuses).size).toBe(1);
      }
    });

    it('closes without an action (a duplicate is its own status); a resolution of the other group is refused', async () => {
      const target = await person('Dismiss Target');
      const dup = await seedReport(h, { targetId: target.id });
      const keep = await seedReport(h, { targetId: target.id });
      expect(errorOf(await post(`/v1/admin/reports/${dup}/dismiss`, { resolution: 'ban' }))).toMatchObject({ pointer: '/resolution', code: 'resolution_is_action' });
      expect(errorOf(await post(`/v1/admin/reports/${dup}/resolve`, { resolution: 'no_violation' }))).toMatchObject({ pointer: '/resolution', code: 'resolution_not_action' });
      const res = await post(`/v1/admin/reports/${dup}/dismiss`, { resolution: 'duplicate' });
      expect(adminReportCloseSchema.parse(res.json()).items.map((r) => [r.id, r.status])).toEqual([[dup, 'duplicate']]);
      expect((await reportRow(keep)).status).toBe(1);
      expect((await post('/v1/admin/reports/99999999999/dismiss', { resolution: 'other' })).statusCode).toBe(404);
      expect((await post(`/v1/admin/reports/${keep}/dismiss`, { resolution: 'other' }, 'support')).statusCode).toBe(403);
    });

    it('shows a role that reads and closes reports but may not see shadowbans no shadowban resolution, and answers its shadowban close alike either way', async () => {
      await db.sql.query(`INSERT INTO admin_roles (id, key, names) VALUES (42, 'report_closer', '{"en": "Report closer"}') ON CONFLICT (key) DO NOTHING`);
      await db.sql.query(`INSERT INTO admin_role_permissions (role_id, permission) VALUES (42, 'users.read'), (42, 'reports.read'), (42, 'reports.resolve') ON CONFLICT DO NOTHING`);
      await h.app.adminAuth.roles.reload();
      admins.set('report_closer', await adminAs(h, 'report_closer'));

      const hidden = await person('Quietly Hidden');
      const closed = await seedReport(h, { targetId: hidden.id });
      const stillOpen = await seedReport(h, { targetId: hidden.id, reason: 7 });
      await seedAction(h, hidden.id, 4, 'Spam.', { reportId: closed });
      expect((await post(`/v1/admin/reports/${closed}/resolve`, { resolution: 'shadowban' })).statusCode).toBe(200);
      const plain = await person('Not Hidden');
      const plainReport = await seedReport(h, { targetId: plain.id });

      // The moderator reads the resolution as it is.
      expect(adminReportDetailSchema.parse((await get(`/v1/admin/reports/${closed}`)).json()).resolution).toBe('shadowban');

      const detail = await get(`/v1/admin/reports/${closed}`, 'report_closer');
      expect(detail.statusCode, detail.body).toBe(200);
      const page = adminReportDetailSchema.parse(detail.json());
      expect(page).toMatchObject({ resolution: 'other_action', reported: { id: hidden.publicUid } });
      expect(page.actions.map((a) => a.kind)).not.toContain('shadowban');
      expect(detail.body).not.toContain('shadowban');
      const resolved = await get('/v1/admin/reports?view=resolved&limit=100', 'report_closer');
      expect(adminReportListSchema.parse(resolved.json()).items.find((r) => r.id === closed)?.resolution).toBe('other_action');
      expect(resolved.body).not.toContain('shadowban');
      const tab = await get(`/v1/admin/users/${hidden.publicUid}/reports?side=received`, 'report_closer');
      expect(tab.statusCode, tab.body).toBe(200);
      expect(adminReportListSchema.parse(tab.json()).items.find((r) => r.id === closed)?.resolution).toBe('other_action');
      expect(tab.body).not.toContain('shadowban');

      // Closing as "shadowban" is refused before anything is read: the same answer for a shadowbanned person and for one who is not.
      const onHidden = await post(`/v1/admin/reports/${stillOpen}/resolve`, { resolution: 'shadowban' }, 'report_closer');
      const onPlain = await post(`/v1/admin/reports/${plainReport}/resolve`, { resolution: 'shadowban' }, 'report_closer');
      expect([onHidden.statusCode, onPlain.statusCode]).toEqual([422, 422]);
      expect(errorOf(onHidden)).toEqual(errorOf(onPlain));
      expect(errorOf(onHidden)).toMatchObject({ pointer: '/resolution', code: 'resolution_not_allowed' });
      expect(statements(onHidden)).toBe(0);
      for (const id of [stillOpen, plainReport]) expect((await reportRow(id)).status).toBe(1);

      // Another action closes as usual, and its answer names no shadowban either.
      const other = await post(`/v1/admin/reports/${stillOpen}/resolve`, { resolution: 'other_action' }, 'report_closer');
      expect(other.statusCode, other.body).toBe(200);
      expect(adminReportCloseSchema.parse(other.json()).items.map((r) => [r.id, r.resolution])).toEqual([[stillOpen, 'other_action']]);
    });

    it('fills the actions and the record of a report up to their limit for a role that may not see shadowbans', async () => {
      await db.sql.query(`INSERT INTO admin_roles (id, key, names) VALUES (44, 'report_reader', '{"en": "Report reader"}') ON CONFLICT (key) DO NOTHING`);
      await db.sql.query(`INSERT INTO admin_role_permissions (role_id, permission) VALUES (44, 'users.read'), (44, 'reports.read') ON CONFLICT DO NOTHING`);
      await h.app.adminAuth.roles.reload();
      admins.set('report_reader', await adminAs(h, 'report_reader'));
      const u = await person('Many Warnings');
      const report = await seedReport(h, { targetId: u.id });
      // Oldest first: a warning, a shadowban, then 49 warnings; the page holds the 50 newest.
      const oldest = await seedAction(h, u.id, 1, 'First.', { reportId: report });
      const shadow = await seedAction(h, u.id, 4, 'Spam.', { reportId: report });
      const recent: string[] = [];
      for (let i = 0; i < 49; i += 1) recent.unshift(await seedAction(h, u.id, 1, `Warning ${i}.`, { reportId: report }));
      const actions = async (role: string) => adminReportDetailSchema.parse((await get(`/v1/admin/reports/${report}`, role)).json()).actions.map((a) => a.id);
      expect(await actions('report_reader')).toEqual([...recent, oldest]);
      expect(await actions('moderator')).toEqual([...recent, shadow]);
      // What was decided besides, on the page of another report: one line fewer would say that something is hidden.
      const again = await seedAction(h, u.id, 4, 'Spam again.');
      const other = await seedReport(h, { targetId: u.id });
      const record = async (role: string) => adminReportDetailSchema.parse((await get(`/v1/admin/reports/${other}`, role)).json()).record!.map((a) => a.id);
      expect(await record('report_reader')).toEqual(recent.slice(0, 10));
      expect(await record('moderator')).toEqual([again, ...recent.slice(0, 9)]);
    });

    it('tells the reporter of a person’s report once, after the commit, whether something was done; nobody for a duplicate or a detector’s report', async () => {
      const target = await person('Told Target');
      const [ana, ben, cem] = [await person('Told Ana'), await person('Told Ben'), await person('Told Cem')];
      const outcomes = (reportId: string) => jobs.jobs.filter((job) => job.queue === 'push' && job.data['reportId'] === reportId);
      const notified = async (id: string) => (await row<{ v: boolean }>(db, `SELECT reporter_notified AS v FROM reports WHERE id = $1`, [id])).v;

      const actioned = await seedReport(h, { targetId: target.id, reporterId: ana.id, reason: 7 });
      const res = await post(`/v1/admin/reports/${actioned}/resolve`, { resolution: 'content_removed' });
      expect(res.statusCode, res.body).toBe(200);
      // The mark rides on the close's own statement: still the close and its audit rows.
      expect(statements(res)).toBe(2);
      expect(adminReportCloseSchema.parse(res.json()).items.map((r) => [r.id, r.reporterNotified])).toEqual([[actioned, true]]);
      expect(outcomes(actioned)).toEqual([
        {
          queue: 'push',
          name: 'send',
          id: `send.report.${actioned}`,
          data: { type: 'report_outcome', userId: ana.id, reportId: actioned, outcome: 'actioned' },
          options: { attempts: 3, backoffMs: 5_000 },
        },
      ]);
      expect(adminReportDetailSchema.parse((await get(`/v1/admin/reports/${actioned}`)).json()).reporterNotified).toBe(true);

      const dismissed = await seedReport(h, { targetId: target.id, reporterId: ben.id, reason: 7 });
      expect((await post(`/v1/admin/reports/${dismissed}/dismiss`, { resolution: 'no_violation' })).statusCode).toBe(200);
      expect(outcomes(dismissed).map((job) => [job.id, job.data])).toEqual([
        [`send.report.${dismissed}`, { type: 'report_outcome', userId: ben.id, reportId: dismissed, outcome: 'reviewed' }],
      ]);

      // A duplicate close tells nobody (the report it repeats does), and neither does a detector's report.
      const duplicate = await seedReport(h, { targetId: target.id, reporterId: cem.id, reason: 7 });
      const dup = await post(`/v1/admin/reports/${duplicate}/dismiss`, { resolution: 'duplicate' });
      expect(adminReportCloseSchema.parse(dup.json()).items.map((r) => [r.id, r.reporterNotified])).toEqual([[duplicate, false]]);
      const detector = await seedReport(h, { targetId: target.id, reason: 7 });
      expect((await post(`/v1/admin/reports/${detector}/resolve`, { resolution: 'content_removed' })).statusCode).toBe(200);
      for (const id of [duplicate, detector]) {
        expect(outcomes(id)).toEqual([]);
        expect(await notified(id)).toBe(false);
      }
      expect(adminReportDetailSchema.parse((await get(`/v1/admin/reports/${duplicate}`)).json()).reporterNotified).toBe(false);

      // Closing the person's other open reports tells each person who filed one.
      const batch = await person('Told Batch');
      const first = await seedReport(h, { targetId: batch.id, reporterId: ana.id });
      const second = await seedReport(h, { targetId: batch.id, reporterId: cem.id });
      const auto = await seedReport(h, { targetId: batch.id });
      const all = await post(`/v1/admin/reports/${first}/dismiss`, { resolution: 'not_enough_evidence', sameTarget: true });
      expect(all.statusCode, all.body).toBe(200);
      expect(adminReportCloseSchema.parse(all.json()).items.map((r) => [r.id, r.reporterNotified])).toEqual([
        [first, true],
        [second, true],
        [auto, false],
      ]);
      expect([first, second, auto].map((id) => outcomes(id).map((job) => [job.id, job.data['userId'], job.data['outcome']]))).toEqual([
        [[`send.report.${first}`, ana.id, 'reviewed']],
        [[`send.report.${second}`, cem.id, 'reviewed']],
        [],
      ]);
    });

    it('closes all the same when the push cannot be queued: the report reads told, and the failure is only logged', async () => {
      const target = await person('Told Offline');
      const reporter = await person('Told Reporter');
      const report = await seedReport(h, { targetId: target.id, reporterId: reporter.id });
      const logged = h.logs.length;
      jobs.failWith = new Error('valkey down');
      try {
        const res = await post(`/v1/admin/reports/${report}/resolve`, { resolution: 'other_action' });
        expect(res.statusCode, res.body).toBe(200);
        expect(adminReportCloseSchema.parse(res.json()).items).toMatchObject([{ id: report, status: 'actioned', reporterNotified: true }]);
      } finally {
        jobs.failWith = null;
      }
      const failure = h.logs.slice(logged).find((line) => line.includes('after-commit side failed'));
      expect(failure).toContain('"step":"report_outcome"');
      expect(failure).toContain(`"reportId":"${report}"`);
      expect(await reportRow(report)).toMatchObject({ status: 3 });
      expect(jobs.jobs.filter((job) => job.data['reportId'] === report)).toEqual([]);
    });

    it('rolls back with a refused audit row', async () => {
      const target = await person('Close Refused');
      const report = await seedReport(h, { targetId: target.id });
      await refuseAudit(db, 'report.dismiss');
      expect((await post(`/v1/admin/reports/${report}/dismiss`, { resolution: 'other' })).statusCode).toBe(500);
      expect(await reportRow(report)).toMatchObject({ status: 1, resolution: null, resolved_by: null, purge_days: null });
      await refuseAudit(db, 'report.resolve');
      expect((await post(`/v1/admin/reports/${report}/resolve`, { resolution: 'content_removed', sameTarget: true })).statusCode).toBe(500);
      expect(await reportRow(report)).toMatchObject({ status: 1, resolution: null });
      await refuseAudit(db, 'report.assign');
      expect((await post(`/v1/admin/reports/${report}/assign`, { to: idOf('moderator'), from: null })).statusCode).toBe(500);
      expect(await reportRow(report)).toMatchObject({ status: 1, assigned_to: null });
      // A close that rolled back tells nobody.
      const filed = await seedReport(h, { targetId: target.id, reporterId: (await person('Close Refused Reporter')).id, reason: 7 });
      await refuseAudit(db, 'report.dismiss');
      expect((await post(`/v1/admin/reports/${filed}/dismiss`, { resolution: 'no_violation' })).statusCode).toBe(500);
      expect(await row<{ v: boolean }>(db, `SELECT reporter_notified AS v FROM reports WHERE id = $1`, [filed])).toEqual({ v: false });
      expect(jobs.jobs.filter((job) => job.data['reportId'] === filed)).toEqual([]);
    });
  });

  // ─── A penalty that closes the report ─────────────────────────────────

  describe('penalty', () => {
    const userRow = (id: string) => row<{ status: number; shadow: boolean }>(db, `SELECT status, is_shadowbanned AS shadow FROM users WHERE id = $1`, [id]);
    const records = async (userId: string) =>
      (await db.sql.query<{ kind: number; report: string | null }>(`SELECT kind, report_id::text AS report FROM moderation_actions WHERE user_id = $1 ORDER BY id`, [userId])).rows.map((r) => [r.kind, r.report]);
    const words = { reason: 'harassment', reasonText: 'You harassed other members.' };
    const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

    it('punishes and closes in one transaction: the record names the report, each has its audit row, and whoever filed it is told', async () => {
      const cases = [
        { body: { kind: 'warn', ...words, note: 'First time.' }, kind: 1, resolution: 'warning', status: 3, action: 'user.warn' },
        { body: { kind: 'suspend', ...words, endsAt: inDays(7) }, kind: 2, resolution: 'suspension', status: 5, action: 'user.suspend' },
        { body: { kind: 'ban', ...words }, kind: 3, resolution: 'ban', status: 6, action: 'user.ban' },
      ] as const;
      const reporter = await person('Penalty Reporter');
      for (const it of cases) {
        const target = await person(`Penalty ${it.body.kind}`);
        const report = await seedReport(h, { targetId: target.id, reporterId: reporter.id, reason: 2 });
        const res = await post(`/v1/admin/reports/${report}/penalty`, it.body);
        expect(res.statusCode, res.body).toBe(200);
        expect(statements(res)).toBe(3);
        const answer = adminReportPenaltySchema.parse(res.json());
        expect(answer.items.map((r) => [r.id, r.status, r.resolution, r.reporterNotified])).toEqual([[report, 'actioned', it.resolution, true]]);
        expect(answer.action).toMatchObject({ kind: it.resolution, reason: 'harassment', reasonText: words.reasonText, reportId: report, standing: true });
        expect(answer.sideEffects).toBe('done');
        expect(await records(target.id)).toEqual([[it.kind, report]]);
        expect((await userRow(target.id)).status).toBe(it.status);
        const closed = await auditRows(db, { action: 'report.resolve', targetType: REPORT_TARGET, targetId: report });
        expect(closed.map((a) => a.detail)).toEqual([{ status: 'actioned', resolution: it.resolution, note: 'note' in it.body ? it.body.note : null, sameTarget: false }]);
        const taken = await auditRows(db, { action: it.action, targetId: target.id });
        expect(taken.map((a) => (a.detail!)['reportId'])).toEqual([report]);
        expect(jobs.jobs.filter((job) => job.data['reportId'] === report).map((job) => job.data)).toEqual([{ type: 'report_outcome', userId: reporter.id, reportId: report, outcome: 'actioned' }]);
      }
    });

    it('two admins at the same time: one punishes, the other is told it is closed, and nobody is punished twice', async () => {
      for (let round = 0; round < 5; round += 1) {
        const target = await person(`Penalty Race ${round}`);
        const report = await seedReport(h, { targetId: target.id });
        const [a, b] = await Promise.all([
          post(`/v1/admin/reports/${report}/penalty`, { kind: 'warn', ...words }),
          post(`/v1/admin/reports/${report}/penalty`, { kind: 'ban', ...words }, 'moderator2'),
        ]);
        expect([a.statusCode, b.statusCode].sort(), `${a.body} ${b.body}`).toEqual([200, 409]);
        expect(json(a.statusCode === 409 ? a : b)).toMatchObject({ code: 'conflict', reason: 'already_closed' });
        expect(await records(target.id)).toEqual([[a.statusCode === 200 ? 1 : 3, report]]);
      }
    });

    it('bans what the person signs in with too, when asked: tied to the ban, for as long, each with its audit row', async () => {
      const target = await person('Penalty Sign In');
      await seedPhone(h, target.id, '+989121112233');
      const report = await seedReport(h, { targetId: target.id });
      const endsAt = inDays(30);
      const res = await post(`/v1/admin/reports/${report}/penalty`, { kind: 'ban', ...words, endsAt, signIn: true });
      expect(res.statusCode, res.body).toBe(200);
      expect(statements(res)).toBe(4);
      const { action } = adminReportPenaltySchema.parse(res.json());
      const bans = await db.sql.query<{ id: string; kind: number; reason: string; expires_at: Date }>(`SELECT id::text AS id, kind, reason, expires_at FROM device_bans WHERE action_id = $1 ORDER BY kind`, [action.id]);
      expect(bans.rows.map((b) => [b.kind, b.reason, b.expires_at.toISOString()])).toEqual([
        [1, 'moderation:harassment', endsAt],
        [2, 'moderation:harassment', endsAt],
      ]);
      for (const ban of bans.rows) expect(await auditRows(db, { action: 'device_ban.create', targetId: ban.id })).toHaveLength(1);
      // Not asked for, not done.
      const plain = await person('Penalty Plain Ban');
      await post(`/v1/admin/reports/${await seedReport(h, { targetId: plain.id })}/penalty`, { kind: 'ban', ...words });
      expect(await row<{ n: number }>(db, `SELECT count(*)::integer AS n FROM device_bans b JOIN moderation_actions m ON m.id = b.action_id WHERE m.user_id = $1`, [plain.id])).toEqual({ n: 0 });
    });

    it('closes the like of it too when asked, never a report of danger', async () => {
      const target = await person('Penalty Many');
      const first = await seedReport(h, { targetId: target.id });
      const like = await seedReport(h, { targetId: target.id });
      const threat = await seedReport(h, { targetId: target.id, reason: 6 });
      const res = await post(`/v1/admin/reports/${first}/penalty`, { kind: 'warn', ...words, sameTarget: true });
      expect(adminReportPenaltySchema.parse(res.json()).items.map((r) => r.id)).toEqual([first, like]);
      expect((await reportRow(threat)).status).toBe(1);
      expect(await records(target.id)).toEqual([[1, first]]);
    });

    it('hides somebody from the others without a word, and lifts a detector’s own hiding with any other penalty', async () => {
      const quiet = await person('Penalty Quiet');
      const report = await seedReport(h, { targetId: quiet.id });
      const res = await post(`/v1/admin/reports/${report}/penalty`, { kind: 'shadowban', reason: 'spam' });
      expect(res.statusCode, res.body).toBe(200);
      expect(await userRow(quiet.id)).toEqual({ status: 3, shadow: true });
      // A message to somebody who is never told is refused.
      expect((await post(`/v1/admin/reports/${await seedReport(h, { targetId: quiet.id, reason: 7 })}/penalty`, { kind: 'shadowban', ...words })).statusCode).toBe(400);

      const caught = await person('Penalty Caught');
      const auto = await seedReport(h, { targetId: caught.id, reason: 7 });
      await seedAction(h, caught.id, 4, 'Spam.', { reportId: auto });
      const warned = await post(`/v1/admin/reports/${auto}/penalty`, { kind: 'warn', ...words });
      expect(warned.statusCode, warned.body).toBe(200);
      expect(statements(warned)).toBe(4);
      expect(await userRow(caught.id)).toEqual({ status: 3, shadow: false });
      expect((await auditRows(db, { action: 'user.lift', targetId: caught.id })).map((a) => (a.detail!)['automatic'])).toEqual([true]);
    });

    it('is refused before anything is read to a role without the penalty’s own permission, or the bans’', async () => {
      await db.sql.query(`INSERT INTO admin_roles (id, key, names) VALUES (47, 'warner', '{"en": "Warner"}'), (48, 'banner', '{"en": "Banner"}') ON CONFLICT (key) DO NOTHING`);
      await db.sql.query(
        `INSERT INTO admin_role_permissions (role_id, permission) VALUES (47, 'reports.read'), (47, 'reports.resolve'), (47, 'users.warn'), (48, 'reports.resolve'), (48, 'users.ban') ON CONFLICT DO NOTHING`,
      );
      await h.app.adminAuth.roles.reload();
      for (const role of ['warner', 'banner']) admins.set(role, await adminAs(h, role));
      const target = await person('Penalty Refused');
      const report = await seedReport(h, { targetId: target.id });
      const url = `/v1/admin/reports/${report}/penalty`;
      for (const [body, role] of [
        [{ kind: 'suspend', ...words, endsAt: inDays(7) }, 'warner'],
        [{ kind: 'ban', ...words }, 'warner'],
        [{ kind: 'shadowban', reason: 'spam' }, 'warner'],
        [{ kind: 'ban', ...words, signIn: true }, 'banner'],
        [{ kind: 'warn', ...words }, 'support'],
      ] as const) {
        const res = await post(url, body, role);
        expect(res.statusCode, res.body).toBe(403);
        expect(statements(res)).toBe(0);
      }
      expect(await reportRow(report)).toMatchObject({ status: 1 });
      expect(await records(target.id)).toEqual([]);
      expect((await post(url, { kind: 'warn', ...words }, 'warner')).statusCode).toBe(200);
    });

    it('writes nothing for an account that was erased meanwhile, an end in the past, no such report or a refused audit row', async () => {
      const gone = await person('Penalty Gone');
      const report = await seedReport(h, { targetId: gone.id });
      await db.sql.query(`DELETE FROM profiles WHERE user_id = $1`, [gone.id]);
      await db.sql.query(`UPDATE users SET status = 8, birth_date = NULL, gender = NULL, country = NULL, deleted_at = now() WHERE id = $1`, [gone.id]);
      const erased = await post(`/v1/admin/reports/${report}/penalty`, { kind: 'ban', ...words });
      expect([erased.statusCode, json(erased)['reason']]).toEqual([409, 'account_purged']);
      expect(await reportRow(report)).toMatchObject({ status: 1, resolution: null });

      const target = await person('Penalty Kept');
      const open = await seedReport(h, { targetId: target.id, reporterId: (await person('Penalty Kept Reporter')).id });
      expect(errorOf(await post(`/v1/admin/reports/${open}/penalty`, { kind: 'suspend', ...words, endsAt: inDays(-1) }))).toMatchObject({ pointer: '/endsAt', code: 'ends_in_past' });
      expect((await post('/v1/admin/reports/99999999999/penalty', { kind: 'warn', ...words })).statusCode).toBe(404);
      for (const action of ['report.resolve', 'user.warn']) {
        await refuseAudit(db, action);
        expect((await post(`/v1/admin/reports/${open}/penalty`, { kind: 'warn', ...words })).statusCode).toBe(500);
        expect(await reportRow(open)).toMatchObject({ status: 1, resolution: null });
        expect(await records(target.id)).toEqual([]);
      }
      expect(jobs.jobs.filter((job) => job.data['reportId'] === open)).toEqual([]);
    });
  });

  // ─── Filing ───────────────────────────────────────────────────────────

  describe('hold and file', () => {
    it('files once and holds the account and the conversation; the hold’s kind follows the report', async () => {
      const reported = await person('Filed Target');
      const reporter = await person('Filed Reporter');
      const matchId = await seedMatch(h, reported.id, reporter.id);
      const report = await seedEvidenceReport(h, { targetId: reported.id, reporterId: reporter.id, matchId, reason: 6 });
      const res = await post(`/v1/admin/reports/${report}/hold-and-file`, { authority: 'police', externalRef: 'CASE-2026-77' });
      expect(res.statusCode, res.body).toBe(200);
      expect(statements(res)).toBe(2);
      const body = adminHoldAndFileSchema.parse(res.json());
      expect(body.filing).toMatchObject({ authority: 'police', externalRef: 'CASE-2026-77', filedBy: { id: idOf('moderator') } });
      expect(body.holds.map((h) => [h.kind, h.user?.id ?? null, h.conversationId]).sort()).toEqual(
        [
          ['threat', null, matchId],
          ['threat', reported.publicUid, null],
        ].sort(),
      );
      expect(body.holds.every((h) => h.filing?.authority === 'police' && h.reportId === report)).toBe(true);
      const filed = await auditRows(db, { action: 'report.file', targetType: REPORT_TARGET, targetId: report });
      expect(filed).toHaveLength(1);
      expect(filed[0]?.detail).toMatchObject({ authority: 'police', externalRef: 'CASE-2026-77' });
      expect([...((filed[0]?.detail?.['holds'] as string[] | undefined) ?? [])].sort()).toEqual(body.holds.map((x) => x.id).sort());
      for (const hold of body.holds) {
        const created = await auditRows(db, { action: 'hold.create', targetType: HOLD_TARGET, targetId: hold.id });
        expect(created).toHaveLength(1);
        expect(JSON.stringify(created[0]?.detail)).not.toContain(reported.id);
      }
      const again = await post(`/v1/admin/reports/${report}/hold-and-file`, { authority: 'police' });
      expect(again.statusCode).toBe(409);
      expect(json(again)['detail']).toBe('Already filed.');
      const page = adminReportDetailSchema.parse((await get(`/v1/admin/reports/${report}`)).json());
      expect(page.filing?.authority).toBe('police');
      expect(page.holds).toHaveLength(2);
      expect(page.filed).toBe(true);
      expect(page.history.map((e) => e.action)).toEqual(['report.file']);
    });

    it('keeps the automatic child-safety holds and adds none twice', async () => {
      const reported = await person('Child Safety Filed');
      const report = await seedEvidenceReport(h, { targetId: reported.id, reason: 8 });
      await db.sql.query(`INSERT INTO legal_holds (id, user_id, report_id, kind) VALUES ($1, $2, $3, 1)`, [h.app.ids.nextId(), reported.id, report]);
      const body = adminHoldAndFileSchema.parse((await post(`/v1/admin/reports/${report}/hold-and-file`, { authority: 'ncmec' })).json());
      expect(body.holds.map((h) => [h.kind, h.createdBy])).toEqual([['child_safety', null]]);
      const created = (await auditRows(db, { action: 'hold.create', targetType: HOLD_TARGET })).filter((a) => a.detail?.['reportId'] === report);
      expect(created).toEqual([]);
    });

    it('rolls back with a refused audit row: no filing, no hold', async () => {
      const reported = await person('Filing Refused');
      const report = await seedReport(h, { targetId: reported.id });
      for (const action of ['hold.create', 'report.file']) {
        await refuseAudit(db, action);
        expect((await post(`/v1/admin/reports/${report}/hold-and-file`, { authority: 'other' })).statusCode).toBe(500);
      }
      expect((await row<{ n: number }>(db, `SELECT ((SELECT count(*) FROM report_filings WHERE report_id = $1) + (SELECT count(*) FROM legal_holds WHERE report_id = $1))::integer AS n`, [report])).n).toBe(0);
      expect((await post(`/v1/admin/reports/${report}/hold-and-file`, { authority: 'other' }, 'support')).statusCode).toBe(403);
      expect((await post('/v1/admin/reports/99999999999/hold-and-file', { authority: 'other' })).statusCode).toBe(404);
    });
  });

  it('keeps an evidence purge time a day apart per retention day', async () => {
    await setAppConfig(h, 'retention.report_evidence_days', 30);
    const target = await person('Short Retention');
    const report = await seedReport(h, { targetId: target.id });
    await post(`/v1/admin/reports/${report}/dismiss`, { resolution: 'not_enough_evidence' });
    expect((await reportRow(report)).purge_days).toBe(30);
    await setAppConfig(h, 'retention.report_evidence_days', 365);
  });
});
