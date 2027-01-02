import { randomUUID } from 'node:crypto';
import { adminChatPassSchema, problemSchemaFor, type AdminChatPass } from '@app/shared';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHAT_PASSES_PER_HOUR } from '../src/routes/adminUserChats.js';
import { call, migratedDatabase, row, seedUser, statements, type SeededUser, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, auditRows, installAuditFailure, refuseAudit, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { seedMatch } from './moderationSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * A person's private chats are closed until an admin opens them: every read
 * is refused without a pass, however it is asked for; a complaint about that
 * person or a request they began opens them (open, or closed within a month),
 * a written reason only for the owner; the pass is that admin's, about that
 * person, for thirty minutes, and it is the audit row itself: when the row
 * cannot be written nothing opens.
 */

const USER = 1;

describe.skipIf(!hasInfrastructure)("admin: the pass to a person's chats", () => {
  let db: TestDatabase;
  let h: AdminHarness;
  let owner: AdminSession;
  let adminRole: AdminSession;

  beforeAll(async () => {
    db = await migratedDatabase();
    await installAuditFailure(db);
    h = await startAdminHarness(db);
    owner = await adminAs(h, 'superadmin');
    adminRole = await adminAs(h, 'admin');
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  const send = (session: AdminSession, url: string, body?: unknown) => admin(h, url, body, { token: session.accessToken, ...(body === undefined ? {} : { method: 'POST' as const }) });
  const door = (user: SeededUser) => `/v1/admin/users/${user.publicUid}/chats/pass`;
  const readsOf = (user: SeededUser, matchId: string) => [`/v1/admin/users/${user.publicUid}/chats`, `/v1/admin/users/${user.publicUid}/chats/${matchId}`, `/v1/admin/users/${user.publicUid}/chat-requests`];
  const passOf = (res: LightMyRequestResponse): AdminChatPass => adminChatPassSchema.parse(res.json());

  async function pair(name: string): Promise<{ subject: SeededUser; other: SeededUser; matchId: string }> {
    const subject = await seedUser(h, { name });
    const other = await seedUser(h, { name: `${name} other` });
    const matchId = await seedMatch(h, subject.id, other.id);
    await db.sql.query(`INSERT INTO messages (match_id, id, sender_id, kind, body) VALUES ($1, $2, $3, 1, 'A private word')`, [matchId, h.app.ids.nextId(), other.id]);
    return { subject, other, matchId };
  }
  async function complaint(target: SeededUser, options: { status?: number; closedDaysAgo?: number } = {}): Promise<string> {
    const reporter = await seedUser(h, { name: 'Complainer' });
    const id = h.app.ids.nextId();
    await db.sql.query(
      `INSERT INTO reports (id, target_id, reporter_id, status, reason, context, resolution, resolved_at)
       VALUES ($1, $2, $3, $4::smallint, 3, 2, CASE WHEN $4::smallint > 2 THEN 2 END, CASE WHEN $4::smallint > 2 THEN now() - make_interval(days => $5::integer) END)`,
      [id, target.id, reporter.id, options.status ?? 1, options.closedDaysAgo ?? 0],
    );
    return id;
  }
  async function ticket(from: SeededUser, options: { closedDaysAgo?: number } = {}): Promise<string> {
    const id = h.app.ids.nextId();
    const closed = options.closedDaysAgo;
    await db.sql.query(
      `INSERT INTO support_tickets (id, user_id, category, status, due_at, closed_at, closed_reason)
       VALUES ($1, $2, 2, $3::smallint, CASE WHEN $3::smallint = 1 THEN now() + interval '1 day' END,
               CASE WHEN $3::smallint = 3 THEN now() - make_interval(days => $4::integer) END, CASE WHEN $3::smallint = 3 THEN 1 END)`,
      [id, from.id, closed === undefined ? 1 : 3, closed ?? 0],
    );
    return id;
  }
  async function refused(session: AdminSession, user: SeededUser, matchId: string, why: string): Promise<void> {
    for (const url of readsOf(user, matchId)) {
      const res = await send(session, url);
      expect(res.statusCode, `${why}: ${url}`).toBe(403);
      const problem = problemSchemaFor('forbidden').parse(res.json());
      expect((problem as { reason?: string }).reason, why).toBe('chat_pass_needed');
      expect(res.body).not.toContain('private word');
    }
  }

  it('refuses every read without one, to the owner too, and says what would open them', async () => {
    const { subject, matchId } = await pair('Closed');
    await refused(owner, subject, matchId, 'the owner');
    await refused(adminRole, subject, matchId, 'an admin');
    const reportId = await complaint(subject);
    const ticketId = await ticket(subject, { closedDaysAgo: 3 });
    await complaint(subject, { status: 3, closedDaysAgo: 40 });
    const res = await send(adminRole, door(subject));
    expect([res.statusCode, statements(res), res.headers['cache-control']]).toEqual([200, 2, 'no-store']);
    expect(passOf(res)).toMatchObject({ until: null, mayWrite: false, reports: [{ id: reportId, open: true }], tickets: [{ id: ticketId, open: false }] });
    expect(passOf(await send(owner, door(subject)))).toMatchObject({ until: null, mayWrite: true });
    // Nothing was opened by looking at the door.
    await refused(adminRole, subject, matchId, 'after the door');
    expect(await auditRows(db, { action: 'user.view_chats', targetType: USER, targetId: subject.id })).toEqual([]);
  });

  it('opens them from a complaint about that person: for that admin, that person and thirty minutes, with a row', async () => {
    const { subject, other, matchId } = await pair('Report');
    const reportId = await complaint(subject);
    const before = Date.now();
    const res = await send(adminRole, door(subject), { why: 'report', ref: reportId });
    expect([res.statusCode, statements(res)], res.body).toEqual([201, 4]);
    const until = Date.parse(passOf(res).until!);
    expect(until - before).toBeGreaterThan(29 * 60_000);
    expect(until - before).toBeLessThan(31 * 60_000);
    for (const url of readsOf(subject, matchId)) expect((await send(adminRole, url)).statusCode, url).toBe(200);
    expect((await send(adminRole, readsOf(subject, matchId)[1]!)).body).toContain('A private word');
    const rows = await auditRows(db, { action: 'user.view_chats', targetType: USER, targetId: subject.id });
    expect(rows.map((r) => [r.admin_id, r.detail])).toEqual([[adminRole.account.id, { why: 'report', reportId }]]);
    // The person they talk with is another person, and another admin another admin.
    await refused(adminRole, other, matchId, 'the other person');
    await refused(owner, subject, matchId, 'another admin');
    // Thirty minutes later it is shut again.
    await db.sql.query(`UPDATE audit_log SET id = id_floor(now() - interval '31 minutes') WHERE action = 'user.view_chats' AND target_id = $1`, [subject.id]).catch(async () => {
      // The table is append only for everybody: the row is written again as it would have been then.
      await db.sql.query(`ALTER TABLE audit_log DISABLE TRIGGER USER`);
      await db.sql.query(`UPDATE audit_log SET id = id_floor(now() - interval '31 minutes') WHERE action = 'user.view_chats' AND target_id = $1`, [subject.id]);
      await db.sql.query(`ALTER TABLE audit_log ENABLE TRIGGER USER`);
    });
    await refused(adminRole, subject, matchId, 'after thirty minutes');
    expect(passOf(await send(adminRole, door(subject))).until).toBeNull();
  });

  it('opens them from a request of that person, never from somebody else’s, nor from one closed long ago', async () => {
    const { subject, other, matchId } = await pair('Ticket');
    const refusal = async (session: AdminSession, body: Record<string, unknown>) => {
      const res = await send(session, door(subject), body);
      expect(res.statusCode, res.body).toBe(422);
      return res.json<{ errors: { pointer: string; code: string }[] }>().errors.map((e) => [e.pointer, e.code]);
    };
    expect(await refusal(adminRole, { why: 'ticket', ref: await ticket(other) })).toEqual([['/ref', 'not_their_ticket']]);
    expect(await refusal(adminRole, { why: 'report', ref: await complaint(other) })).toEqual([['/ref', 'not_their_report']]);
    expect(await refusal(adminRole, { why: 'report', ref: h.app.ids.nextId() })).toEqual([['/ref', 'not_their_report']]);
    expect(await refusal(owner, { why: 'ticket', ref: await ticket(subject, { closedDaysAgo: 31 }) })).toEqual([['/ref', 'closed_long_ago']]);
    await refused(adminRole, subject, matchId, 'after refusals');
    expect(await auditRows(db, { action: 'user.view_chats', targetType: USER, targetId: subject.id })).toEqual([]);
    const ticketId = await ticket(subject, { closedDaysAgo: 29 });
    expect((await send(adminRole, door(subject), { why: 'ticket', ref: ticketId })).statusCode).toBe(201);
    expect((await send(adminRole, readsOf(subject, matchId)[0]!)).statusCode).toBe(200);
  });

  it('never opens them from a request the team began, the person’s answer to it included', async () => {
    const { subject, matchId } = await pair('Team');
    const begun = await send(adminRole, `/v1/admin/users/${subject.publicUid}/tickets`, { body: 'Is everything fine?', clientId: randomUUID() });
    expect(begun.statusCode, begun.body).toBe(201);
    const ticketId = begun.json<{ ticket: { id: string } }>().ticket.id;
    for (const when of ['begun', 'answered']) {
      expect(passOf(await send(adminRole, door(subject))).tickets, when).toEqual([]);
      const res = await send(adminRole, door(subject), { why: 'ticket', ref: ticketId });
      expect([res.statusCode, res.json<{ errors: { code: string }[] }>().errors.map((e) => e.code)], when).toEqual([422, ['not_their_ticket']]);
      if (when === 'begun') expect((await call(h, `/v1/support/tickets/${ticketId}/messages`, { method: 'POST', token: subject.token, body: { body: 'Yes, thanks' } })).statusCode).toBe(201);
    }
    await refused(adminRole, subject, matchId, 'after writing to them');
    expect(await auditRows(db, { action: 'user.view_chats', targetType: USER, targetId: subject.id })).toEqual([]);
  });

  it('asks the owner for no reason, writes down that it was them, and keeps a note they give', async () => {
    const { subject, matchId } = await pair('Reason');
    const reason = { why: 'reason', note: 'A court asked for this conversation.' };
    const no = await send(adminRole, door(subject), reason);
    expect([no.statusCode, no.json<{ reason: string }>().reason]).toEqual([403, 'owner_only']);
    await refused(adminRole, subject, matchId, 'after a written reason');
    expect((await send(owner, door(subject), { why: 'reason', note: 'short' })).statusCode).toBe(400);
    await refused(owner, subject, matchId, 'after a note too short');
    expect((await send(adminRole, door(subject), { why: 'reason' })).statusCode).toBe(403);
    expect((await send(owner, door(subject), { why: 'reason' })).statusCode).toBe(201);
    expect((await send(owner, door(subject), reason)).statusCode).toBe(201);
    expect((await send(owner, readsOf(subject, matchId)[0]!)).statusCode).toBe(200);
    expect((await auditRows(db, { action: 'user.view_chats', targetType: USER, targetId: subject.id })).map((r) => r.detail)).toEqual([{ why: 'owner' }, reason]);
  });

  it('opens nothing when its row cannot be written, and nothing for a person who is not there', async () => {
    const { subject, matchId } = await pair('Unwritten');
    const reportId = await complaint(subject);
    await refuseAudit(db, 'user.view_chats');
    expect((await send(adminRole, door(subject), { why: 'report', ref: reportId })).statusCode).toBe(500);
    await refuseAudit(db);
    await refused(adminRole, subject, matchId, 'a refused row');
    const nobody = { publicUid: h.app.publicIds.user.encode('123456789012') } as SeededUser;
    expect((await send(owner, door(nobody), { why: 'reason', note: 'Nobody is there at all.' })).statusCode).toBe(404);
    expect((await send(owner, door(nobody))).statusCode).toBe(404);
    expect((await row<{ n: number }>(db, `SELECT count(*)::integer AS n FROM audit_log WHERE action = 'user.view_chats' AND target_id = 123456789012`)).n).toBe(0);
  });

  it('is not for a role without the chats', async () => {
    const { subject } = await pair('Roles');
    const reportId = await complaint(subject);
    for (const role of ['moderator', 'support', 'finance', 'marketing', 'analyst']) {
      const session = await adminAs(h, role);
      expect((await send(session, door(subject))).statusCode, role).toBe(403);
      expect((await send(session, door(subject), { why: 'report', ref: reportId })).statusCode, role).toBe(403);
    }
  });

  it('opens them only from what the role may read itself', async () => {
    const { subject, matchId } = await pair('Half');
    const reportId = await complaint(subject);
    const ticketId = await ticket(subject);
    const taken = await db.sql.query<{ role_id: number; permission: string }>(
      `DELETE FROM admin_role_permissions p USING admin_roles r WHERE r.id = p.role_id AND r.key = 'admin' AND p.permission LIKE 'reports.%' RETURNING p.role_id, p.permission`,
    );
    expect(taken.rows.length).toBeGreaterThan(0);
    await h.app.adminAuth.roles.reload();
    try {
      // The door names no complaint to who reads none, and its number opens nothing either.
      expect(passOf(await send(adminRole, door(subject)))).toMatchObject({ reports: [], tickets: [{ id: ticketId }] });
      const no = await send(adminRole, door(subject), { why: 'report', ref: reportId });
      expect([no.statusCode, no.json<{ reason: string }>().reason]).toEqual([403, 'role']);
      await refused(adminRole, subject, matchId, 'after a complaint they do not read');
      expect(await auditRows(db, { action: 'user.view_chats', targetType: USER, targetId: subject.id })).toEqual([]);
      expect((await send(adminRole, door(subject), { why: 'ticket', ref: ticketId })).statusCode).toBe(201);
    } finally {
      for (const grant of taken.rows) await db.sql.query(`INSERT INTO admin_role_permissions (role_id, permission) VALUES ($1, $2)`, [grant.role_id, grant.permission]);
      await h.app.adminAuth.roles.reload();
    }
    expect((await send(adminRole, door(subject), { why: 'report', ref: reportId })).statusCode).toBe(201);
  });

  it('leaves neither who was opened nor why in the request log, and is counted', async () => {
    const { subject } = await pair('Quiet');
    const session = await adminAs(h, 'admin');
    const ref = await complaint(subject);
    const start = h.logs.length;
    const note = 'zq-pass-marker is why these are read.';
    for (let i = 0; i < CHAT_PASSES_PER_HOUR; i += 1) expect((await send(session, door(subject), { why: 'report', ref })).statusCode).toBe(201);
    expect((await send(session, door(subject), { why: 'report', ref })).statusCode).toBe(429);
    // The owner looks at as many people as they like.
    for (let i = 0; i <= CHAT_PASSES_PER_HOUR; i += 1) expect((await send(owner, door(subject), { why: 'reason', note })).statusCode).toBe(201);
    const lines = h.logs.slice(start);
    expect(lines.filter((line) => line.includes(subject.publicUid) || line.includes(subject.id) || line.includes('zq-pass-marker'))).toEqual([]);
  });
});
