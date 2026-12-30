import { randomUUID } from 'node:crypto';
import {
  adminSupportAgentsSchema,
  adminSupportReplyListSchema,
  adminSupportReplyResultSchema,
  adminSupportSettingsSchema,
  adminSupportTagListSchema,
  adminSupportTagResultSchema,
  adminTicketDetailSchema,
  adminTicketMessagesPageSchema,
  adminTicketPageSchema,
  adminTicketReplyResultSchema,
  adminTicketSearchResultSchema,
  adminTicketStartResultSchema,
  adminTicketUpdateResultSchema,
  adminUserPurchasesSchema,
  encodeCursor,
  supportMessagesPageSchema,
  supportTicketBodySchema,
  supportTicketsPageSchema,
  type AdminTicketDetail,
} from '@app/shared';
import { FakeRealtimePublisher } from '@app/shared/server';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SUPPORT_LIST_PER_MINUTE, SUPPORT_TICKET_READS_PER_MINUTE, TICKET_STARTS_PER_HOUR } from '../src/routes/adminSupport.js';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, migratedDatabase, row, seedUser, statements, type SeededUser, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, auditRows, lastAudit, seedAdmin, signIn, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The panel's support area: the inbox views and their pages, a request's
 * page, replies (the person's realtime event and the generic push after
 * the commit, never the words), notes (nothing reaches anyone), send and
 * close on a matching rev, changes of status, category, assignee and tags,
 * the user page's tab, the settings (A's settings rows, `config.update`),
 * saved replies, tags and agents, who may do what, and one or two
 * statements per route.
 */

describe.skipIf(!hasInfrastructure)('admin: support requests', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  const realtime = new FakeRealtimePublisher();
  const jobs = new MemoryJobProducer();
  let superadmin: AdminSession;
  let agent: AdminSession;

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db, {}, { jobs, realtime });
    superadmin = await adminAs(h, 'superadmin');
    agent = await adminAs(h, 'support');
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  const as = (session: { accessToken: string }, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown) =>
    admin(h, url, body ?? (method === 'GET' || method === 'DELETE' ? undefined : {}), { token: session.accessToken, method });

  async function filed(user: SeededUser, category = 'billing', body = 'The plan does not show.'): Promise<string> {
    const res = await call(h, '/v1/support/tickets', { method: 'POST', token: user.token, body: { category, body } });
    if (res.statusCode !== 201) throw new Error(`file ${res.statusCode}: ${res.body}`);
    return supportTicketBodySchema.parse(res.json()).ticket.id;
  }

  async function detail(ticketId: string, session: AdminSession = agent): Promise<AdminTicketDetail> {
    const res = await as(session, 'GET', `/v1/admin/tickets/${ticketId}`);
    if (res.statusCode !== 200) throw new Error(`detail ${res.statusCode}: ${res.body}`);
    return adminTicketDetailSchema.parse(res.json());
  }

  const code = (res: LightMyRequestResponse) => res.json<{ code: string; reason?: string; errors?: { pointer: string; code: string }[] }>();

  it('pages each inbox view without repeats, filters by category and tag, and refuses a category on the closed view', async () => {
    await db.sql.query(`DELETE FROM support_tickets`);
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) ids.push(await filed(await seedUser(h, { name: `Person ${i}` }), i === 4 ? 'safety' : 'billing'));
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const res = await as(agent, 'GET', `/v1/admin/tickets?limit=2${cursor ? `&cursor=${cursor}` : ''}`);
      expect(res.statusCode, res.body).toBe(200);
      expect(statements(res)).toBe(1);
      const page = adminTicketPageSchema.parse(res.json());
      seen.push(...page.items.map((t) => t.id));
      cursor = page.nextCursor;
    } while (cursor);
    // Safety (4 hours) is the most urgent; then the order filed.
    expect(seen).toEqual([ids[4], ids[0], ids[1], ids[2], ids[3]]);
    const safety = adminTicketPageSchema.parse((await as(agent, 'GET', '/v1/admin/tickets?category=safety')).json());
    expect(safety.items.map((t) => t.id)).toEqual([ids[4]]);
    expect(safety.items[0]).toMatchObject({ status: 'open', lastFrom: 'user', preview: 'The plan does not show.', store: 'bazaar', assignee: null, dueAt: expect.any(String) as string });
    expect(safety.items[0]!.user.name).toBe('Person 4');
    expect((await as(agent, 'GET', '/v1/admin/tickets?view=closed&category=billing')).statusCode).toBe(400);
    expect((await as(agent, 'GET', '/v1/admin/tickets?cursor=bm90LWEtY3Vyc29y')).statusCode).toBe(400);
    const tag = adminSupportTagResultSchema.parse((await as(superadmin, 'POST', '/v1/admin/support/tags', { name: 'Refund' })).json()).tag;
    await db.sql.query(`UPDATE support_tickets SET tags = ARRAY[$2]::smallint[] WHERE id = $1`, [ids[1], tag.id]);
    expect(adminTicketPageSchema.parse((await as(agent, 'GET', `/v1/admin/tickets?tag=${tag.id}`)).json()).items.map((t) => t.id)).toEqual([ids[1]]);
    for (const view of ['mine', 'unassigned', 'waiting', 'closed']) expect((await as(agent, 'GET', `/v1/admin/tickets?view=${view}`)).statusCode, view).toBe(200);
  });

  it('answers a request: the person hears it after the commit, with the push’s generic words only; a note reaches nobody', async () => {
    const user = await seedUser(h, { name: 'Lea' });
    const ticketId = await filed(user, 'billing', 'I paid twice');
    const published = realtime.published.length;
    const queued = jobs.jobs.length;
    const note = await as(agent, 'POST', `/v1/admin/tickets/${ticketId}/messages`, { body: 'Checking the store.', kind: 'note' });
    expect(note.statusCode, note.body).toBe(201);
    expect(statements(note)).toBe(2);
    expect(adminTicketReplyResultSchema.parse(note.json()).ticket).toMatchObject({ status: 'open', assignee: null });
    expect(realtime.published.length).toBe(published);
    expect(jobs.jobs.length).toBe(queued);
    expect((await lastAudit(db, { action: 'ticket.note', targetType: 9, targetId: ticketId }))?.detail).toEqual({ messageId: expect.any(String) as string, chars: 19 });

    const clientId = randomUUID();
    const res = await as(agent, 'POST', `/v1/admin/tickets/${ticketId}/messages`, { body: 'Refunded the second one.', clientId });
    expect(res.statusCode, res.body).toBe(201);
    expect(statements(res)).toBe(2);
    const result = adminTicketReplyResultSchema.parse(res.json());
    expect(result).toMatchObject({ sideEffects: 'done', ticket: { status: 'answered', lastFrom: 'staff', preview: 'Refunded the second one.', assignee: { id: String(agent.account.id) } } });
    expect(result.message).toMatchObject({ kind: 'message', author: { kind: 'staff', admin: { id: String(agent.account.id) } } });
    const event = realtime.published.at(-1)!;
    expect(event.channels).toEqual([`user:#${user.publicUid}`]);
    expect(event.envelope).toMatchObject({ t: 'support', d: { ticketId, reply: true } });
    const job = jobs.jobs.at(-1)!;
    expect(job).toMatchObject({ queue: 'push', name: 'send', id: `send.support.${result.message.id}`, data: { type: 'support', userId: user.id, ticketId } });
    expect(JSON.stringify(job)).not.toContain('Refunded');
    const audit = await lastAudit(db, { action: 'ticket.reply', targetType: 9, targetId: ticketId });
    expect(audit?.detail).toEqual({ messageId: result.message.id, chars: 24, before: { status: 'open', assignee: null }, after: { status: 'answered', assignee: String(agent.account.id) } });
    // A resend is the same message, nothing written or sent again.
    const again = await as(agent, 'POST', `/v1/admin/tickets/${ticketId}/messages`, { body: 'Refunded the second one.', clientId });
    expect(again.statusCode).toBe(200);
    expect(adminTicketReplyResultSchema.parse(again.json()).message.id).toBe(result.message.id);
    expect(jobs.jobs.length).toBe(queued + 1);
    expect(await auditRows(db, { action: 'ticket.reply', targetType: 9, targetId: ticketId })).toHaveLength(1);

    const page = await detail(ticketId);
    expect(page.messages.map((m) => [m.kind, m.body])).toEqual([['message', 'Refunded the second one.'], ['note', 'Checking the store.'], ['message', 'I paid twice']]);
    expect(page).toMatchObject({ canReply: true, firstResponseAt: expect.any(String) as string, messagesCursor: null });
    expect(page.history.map((e) => e.action)).toEqual(['ticket.reply', 'ticket.note']);
    expect(page.history[0]).toMatchObject({ status: 'answered', assignee: { id: String(agent.account.id) } });
    // The person reads the team as the team, never a name, and never the note.
    const read = await call(h, `/v1/support/tickets/${ticketId}/messages`, { token: user.token });
    expect(read.body).not.toContain('Checking the store.');
    expect(read.body).not.toContain(`Admin`);
  });

  it('writes to a person first: they read it in the app as any answer, once however often it is sent, and one talk at a time', async () => {
    const user = await seedUser(h, { name: 'Mina' });
    await db.sql.query(`UPDATE users SET locale = 'fa' WHERE id = $1`, [user.id]);
    const writer = await adminAs(h, 'support');
    const url = `/v1/admin/users/${user.publicUid}/tickets`;
    const queued = jobs.jobs.length;
    const clientId = randomUUID();
    const res = await as(writer, 'POST', url, { body: 'Your photo is a little dark.', clientId });
    expect([res.statusCode, statements(res)], res.body).toEqual([201, 3]);
    const { ticket, sideEffects } = adminTicketStartResultSchema.parse(res.json());
    expect(ticket).toMatchObject({ status: 'answered', category: 'other', subject: 'پیام پشتیبانی', locale: 'fa', lastFrom: 'staff', preview: 'Your photo is a little dark.', assignee: { id: String(writer.account.id) } });
    expect([ticket.dueAt, ticket.waitingSince, sideEffects]).toEqual([undefined, undefined, 'done']);
    const mine = supportTicketsPageSchema.parse((await call(h, '/v1/support/tickets', { token: user.token })).json());
    expect(mine).toMatchObject({ anyUnread: true, items: [{ id: ticket.id, status: 'answered', subject: 'پیام پشتیبانی', unread: 1 }] });
    const thread = supportMessagesPageSchema.parse((await call(h, `/v1/support/tickets/${ticket.id}/messages`, { token: user.token })).json());
    expect(thread.items.map((m) => [m.author, m.body])).toEqual([['staff', 'Your photo is a little dark.']]);
    const push = jobs.jobs.slice(queued).filter((job) => job.queue === 'push');
    expect(push.map((job) => job.data)).toEqual([{ type: 'support', userId: user.id, ticketId: ticket.id }]);
    expect(JSON.stringify(jobs.jobs.slice(queued))).not.toContain('dark');
    const audit = await lastAudit(db, { action: 'ticket.start', targetType: 9, targetId: ticket.id });
    expect(audit?.detail).toEqual({ messageId: expect.any(String) as string, chars: 28 });

    // The same sending again: the same request, no second row.
    const again = await as(writer, 'POST', url, { body: 'Your photo is a little dark.', clientId });
    expect([again.statusCode, adminTicketStartResultSchema.parse(again.json()).ticket.id]).toEqual([200, ticket.id]);
    expect(await auditRows(db, { action: 'ticket.start', targetType: 9, targetId: ticket.id })).toHaveLength(1);
    // While that talk is open the next word goes there.
    const second = await as(writer, 'POST', url, { body: 'And one more thing.', clientId: randomUUID() });
    expect([second.statusCode, code(second).reason]).toEqual([409, 'ticket_open']);
    // The person answers as on any request, and then it is the team's turn.
    expect((await call(h, `/v1/support/tickets/${ticket.id}/messages`, { method: 'POST', token: user.token, body: { body: 'Thank you' } })).statusCode).toBe(201);
    expect(await detail(ticket.id, writer)).toMatchObject({ status: 'open', lastFrom: 'user', firstResponseAt: null, dueAt: expect.any(String) as string });
    // Closed, a new one may begin.
    await db.sql.query(`UPDATE support_tickets SET status = 3, closed_at = now(), closed_reason = 1, due_at = NULL WHERE id = $1`, [ticket.id]);
    expect((await as(writer, 'POST', url, { body: 'And one more thing.', clientId: randomUUID() })).statusCode).toBe(201);
    expect((await row<{ n: number }>(db, 'SELECT count(*)::int AS n FROM support_tickets WHERE user_id = $1', [user.id])).n).toBe(2);
  });

  it('opens one request when two helpers write to the same person at the same moment, and tells the later one', async () => {
    const helpers = [await adminAs(h, 'support'), await adminAs(h, 'support')];
    const people = await Promise.all(Array.from({ length: 6 }, () => seedUser(h)));
    const answers = await Promise.all(
      people.map((person) => Promise.all(helpers.map((helper, i) => as(helper, 'POST', `/v1/admin/users/${person.publicUid}/tickets`, { body: `Hello from ${i}`, clientId: randomUUID() })))),
    );
    for (const pair of answers) {
      expect(pair.map((res) => res.statusCode).sort()).toEqual([201, 409]);
      expect(code(pair.find((res) => res.statusCode === 409)!).reason).toBe('ticket_open');
    }
    const { n } = await row<{ n: number }>(db, 'SELECT count(*)::int AS n FROM support_tickets WHERE user_id = ANY($1::bigint[])', [people.map((person) => person.id)]);
    expect(n).toBe(people.length);
  });

  it('writes to nobody who is gone or leaving, nor for an admin without the right, and only to so many in an hour', async () => {
    const writer = await adminAs(h, 'support');
    const start = (session: AdminSession, user: SeededUser) => as(session, 'POST', `/v1/admin/users/${user.publicUid}/tickets`, { body: 'Hello', clientId: randomUUID() });
    const [leaving, gone, banned] = [await seedUser(h), await seedUser(h), await seedUser(h, { name: 'Banned' })];
    await db.sql.query(`UPDATE users SET status = 7, deleted_at = now() WHERE id = $1`, [leaving.id]);
    await db.sql.query(`UPDATE users SET status = 8, deleted_at = now(), birth_date = NULL, gender = NULL, country = NULL WHERE id = $1`, [gone.id]);
    await db.sql.query(`UPDATE users SET status = 6 WHERE id = $1`, [banned.id]);
    expect(await start(writer, leaving).then((r) => [r.statusCode, code(r).reason])).toEqual([409, 'account_purged']);
    expect((await start(writer, gone)).statusCode).toBe(404);
    expect((await start(await adminAs(h, 'moderator'), banned)).statusCode).toBe(403);
    expect((await row<{ n: number }>(db, 'SELECT count(*)::int AS n FROM support_tickets WHERE user_id = ANY($1::bigint[])', [[leaving.id, gone.id, banned.id]])).n).toBe(0);
    // Somebody banned still reads what the team writes.
    expect((await start(writer, banned)).statusCode).toBe(201);
    // A refusal counts for nothing; a full hour writes to nobody more.
    const hour = h.app.keys.signInIpLimit('ticket-start', String(writer.account.id));
    expect(await h.redis.get(hour)).toBe('1');
    await h.redis.set(hour, String(TICKET_STARTS_PER_HOUR), 'PX', 60_000);
    expect((await start(writer, await seedUser(h))).statusCode).toBe(429);
  });

  it('says who writes at a glance, with the plan they have and the last thing they bought', async () => {
    const user = await seedUser(h, { name: 'Mina' });
    const ticketId = await filed(user);
    expect(await detail(ticketId)).toMatchObject({ person: { id: user.publicUid, name: 'Mina', plan: null, age: expect.any(Number) as number }, lastPurchase: null });
    const purchase = h.app.ids.nextId();
    await db.sql.query(
      `INSERT INTO store_purchases (id, user_id, purchased_at, product_ref, store, kind, state, token_hash, token, quantity)
       SELECT $1, $2, now() - interval '3 days', id, 2, 2, 10, decode(md5($3) || md5($3), 'hex'), $3, 1 FROM store_products WHERE store = 2 AND product_id = 'cons.boost.5'`,
      [purchase, user.id, 'bazaar-token-of-mina-0000000'],
    );
    for (const [event, amount] of [[1, 900_000_000], [10, 300_000_000]] as const) {
      await db.sql.query(
        `INSERT INTO store_events (id, purchase_id, user_id, occurred_at, amount_micros, currency, amount_estimated, store, event, source, state_to) VALUES (id_next(), $1, $2, now(), $3, 'IRR', $4, 2, $5, 1, 10)`,
        [purchase, user.id, amount, event === 1, event],
      );
    }
    await db.sql.query(
      `INSERT INTO subscriptions (user_id, started_at, expires_at, plan_id, store, status, auto_renew) SELECT $1, now(), now() + interval '9 days', id, 0, 1, false FROM plans WHERE key = 'plus'`,
      [user.id],
    );
    const res = await as(agent, 'GET', `/v1/admin/tickets/${ticketId}`);
    expect(statements(res)).toBe(1);
    expect(adminTicketDetailSchema.parse(res.json())).toMatchObject({
      person: { plan: { key: 'plus', renews: false } },
      lastPurchase: { id: purchase, store: 'bazaar', state: 'consumed', gives: { item: 'boost', each: 5 }, paid: { micros: '600000000', currency: 'IRR', estimated: true }, isTest: false },
    });
    expect(res.body).not.toContain(user.id);
    // The same on their page's purchases, with what they paid in all.
    const bought = adminUserPurchasesSchema.parse((await as(agent, 'GET', `/v1/admin/users/${user.publicUid}/purchases`)).json());
    expect(bought.items[0]).toMatchObject({ gives: { item: 'boost', each: 5 }, paid: { micros: '600000000' } });
    expect(bought.spent).toEqual([{ micros: '600000000', currency: 'IRR', estimated: true }]);
    // A role that answers requests but opens no person's page reads the request alone.
    await db.sql.query(`INSERT INTO admin_roles (id, key, names) VALUES (61, 'answers_only', '{"en": "Answers only"}')`);
    await db.sql.query(`INSERT INTO admin_role_permissions (role_id, permission) VALUES (61, 'support.read')`);
    await h.app.adminAuth.roles.reload();
    const alone = await detail(ticketId, await adminAs(h, 'answers_only'));
    expect([alone.person, alone.lastPurchase]).toEqual([undefined, undefined]);
    expect(alone.user.name).toBe('Mina');
  });

  it('counts how long somebody waits from their first message no answer followed', async () => {
    const user = await seedUser(h, { name: 'Waiting' });
    const ticketId = await filed(user);
    const first = (await detail(ticketId)).createdAt;
    expect((await call(h, `/v1/support/tickets/${ticketId}/messages`, { method: 'POST', token: user.token, body: { body: 'Hello?' } })).statusCode).toBe(201);
    expect((await detail(ticketId)).waitingSince).toBe(first);
    expect((await as(agent, 'POST', `/v1/admin/tickets/${ticketId}/messages`, { body: 'Here we are.' })).statusCode).toBe(201);
    expect((await detail(ticketId)).waitingSince).toBeUndefined();
    const again = await call(h, `/v1/support/tickets/${ticketId}/messages`, { method: 'POST', token: user.token, body: { body: 'It still does not show.' } });
    expect(again.statusCode).toBe(201);
    const since = (await detail(ticketId)).waitingSince!;
    expect(Date.parse(since)).toBeGreaterThan(Date.parse(first));
    // An internal note is no answer.
    expect((await as(agent, 'POST', `/v1/admin/tickets/${ticketId}/messages`, { body: 'Asked the store.', kind: 'note' })).statusCode).toBe(201);
    expect((await detail(ticketId)).waitingSince).toBe(since);
  });

  it('finds requests by part of a name, the open ones first, and never writes the name in a log', async () => {
    const one = await seedUser(h, { name: 'Farideh Kamali' });
    const two = await seedUser(h, { name: 'Kamal Other' });
    const closed = await filed(one, 'billing', 'Closed one');
    expect((await as(agent, 'PATCH', `/v1/admin/tickets/${closed}`, { rev: (await detail(closed)).rev, status: 'closed' })).statusCode).toBe(200);
    const open = await filed(one, 'billing', 'Open one');
    await filed(two, 'bug', 'Another person');
    const start = h.logs.length;
    const res = await as(agent, 'POST', '/v1/admin/tickets/search', { q: 'faride' });
    expect(res.statusCode, res.body).toBe(200);
    expect([statements(res), res.headers['cache-control']]).toEqual([1, 'no-store']);
    expect(adminTicketSearchResultSchema.parse(res.json()).items.map((t) => [t.id, t.status])).toEqual([[open, 'open'], [closed, 'closed']]);
    expect(h.logs.slice(start).join('\n')).not.toMatch(/faride|Farideh/i);
    expect(adminTicketSearchResultSchema.parse((await as(agent, 'POST', '/v1/admin/tickets/search', { q: 'qqqqwwww' })).json()).items).toEqual([]);
    expect((await as(agent, 'POST', '/v1/admin/tickets/search', { q: ' ' })).statusCode).toBe(400);
    expect((await as(await adminAs(h, 'finance'), 'POST', '/v1/admin/tickets/search', { q: 'faride' })).statusCode).toBe(403);
  });

  it('says failed when the person could not be reached, and keeps the reply', async () => {
    const user = await seedUser(h);
    const ticketId = await filed(user);
    realtime.failWith = new Error('down');
    try {
      const res = await as(agent, 'POST', `/v1/admin/tickets/${ticketId}/messages`, { body: 'Answer' });
      expect(res.statusCode).toBe(201);
      expect(adminTicketReplyResultSchema.parse(res.json()).sideEffects).toBe('failed');
    } finally {
      realtime.failWith = null;
    }
    expect((await row<{ status: number }>(db, `SELECT status FROM support_tickets WHERE id = $1`, [ticketId])).status).toBe(2);
  });

  it('sends and closes on a matching rev; refuses a reply on a closed request or to an erased account; notes stay possible', async () => {
    const user = await seedUser(h);
    const ticketId = await filed(user);
    const stale = await as(agent, 'POST', `/v1/admin/tickets/${ticketId}/messages`, { body: 'Done', close: true, rev: 7 });
    expect(stale.statusCode).toBe(409);
    expect(code(stale).reason).toBe('ticket_changed');
    expect((await as(agent, 'POST', `/v1/admin/tickets/${ticketId}/messages`, { body: 'Done', close: true })).statusCode).toBe(400);
    expect((await as(agent, 'POST', `/v1/admin/tickets/${ticketId}/messages`, { body: 'Done', kind: 'note', close: true, rev: 0 })).statusCode).toBe(400);
    const closed = await as(agent, 'POST', `/v1/admin/tickets/${ticketId}/messages`, { body: 'Done', close: true, rev: 0 });
    expect(closed.statusCode, closed.body).toBe(201);
    expect(adminTicketReplyResultSchema.parse(closed.json()).ticket).toMatchObject({ status: 'closed', closedReason: 'staff' });
    expect((await lastAudit(db, { action: 'ticket.reply', targetType: 9, targetId: ticketId }))?.detail).toMatchObject({ closed: true, after: { status: 'closed' } });
    const again = await as(agent, 'POST', `/v1/admin/tickets/${ticketId}/messages`, { body: 'One more' });
    expect(again.statusCode).toBe(409);
    expect(code(again).reason).toBe('ticket_closed');
    expect((await as(agent, 'POST', `/v1/admin/tickets/${ticketId}/messages`, { body: 'Closed, refund done', kind: 'note' })).statusCode).toBe(201);

    const gone = await seedUser(h);
    const goneTicket = await filed(gone);
    await db.sql.query(`UPDATE users SET status = 8, deleted_at = now(), birth_date = NULL, gender = NULL, country = NULL WHERE id = $1`, [gone.id]);
    const purged = await as(agent, 'POST', `/v1/admin/tickets/${goneTicket}/messages`, { body: 'Hello?' });
    expect(purged.statusCode).toBe(409);
    expect(code(purged).reason).toBe('account_purged');
    expect((await detail(goneTicket)).canReply).toBe(false);
    expect((await as(agent, 'POST', `/v1/admin/tickets/${goneTicket}/messages`, { body: 'Account erased', kind: 'note' })).statusCode).toBe(201);
    expect((await as(agent, 'POST', `/v1/admin/tickets/1/messages`, { body: 'x' })).statusCode).toBe(404);
  });

  it('changes status, category, assignee and tags on a matching rev, writing nothing when nothing differs', async () => {
    const user = await seedUser(h);
    const ticketId = await filed(user);
    const patch = (body: unknown, session: AdminSession = agent) => as(session, 'PATCH', `/v1/admin/tickets/${ticketId}`, body);
    const same = await patch({ rev: 0, category: 'billing' });
    expect(same.statusCode).toBe(200);
    expect(await auditRows(db, { action: 'ticket.update', targetType: 9, targetId: ticketId })).toHaveLength(0);
    expect(code(await patch({ rev: 4, category: 'bug' })).reason).toBe('ticket_changed');
    expect((await patch({ rev: 0 })).statusCode).toBe(400);
    const finance = await seedAdmin(h, { roles: ['finance'] });
    const notAgent = await patch({ rev: 0, assignee: String(finance.id) });
    expect(notAgent.statusCode).toBe(422);
    expect(code(notAgent).errors?.[0]).toMatchObject({ pointer: '/assignee', code: 'not_an_agent' });
    expect((await row<{ assigned: number | null; rev: number }>(db, `SELECT assigned_to AS assigned, rev FROM support_tickets WHERE id = $1`, [ticketId]))).toEqual({ assigned: null, rev: 0 });
    expect(code(await patch({ rev: 0, assignee: '999999' })).errors?.[0]).toMatchObject({ pointer: '/assignee', code: 'unknown_admin' });
    const off = adminSupportTagResultSchema.parse((await as(superadmin, 'POST', '/v1/admin/support/tags', { name: 'Old label' })).json()).tag;
    await as(superadmin, 'PATCH', `/v1/admin/support/tags/${off.id}`, { active: false });
    const vip = adminSupportTagResultSchema.parse((await as(superadmin, 'POST', '/v1/admin/support/tags', { name: 'VIP' })).json()).tag;
    expect(code(await patch({ rev: 0, tags: [vip.id, off.id] })).errors?.[0]).toMatchObject({ pointer: '/tags/1', code: 'unknown_tag' });
    expect((await patch({ rev: 0, tags: [1, 2, 3, 4, 5, 6] })).statusCode).toBe(400);

    const published = realtime.published.length;
    const queued = jobs.jobs.length;
    const moved = await patch({ rev: 0, category: 'safety', assignee: String(agent.account.id), tags: [vip.id] });
    expect(moved.statusCode, moved.body).toBe(200);
    expect(statements(moved)).toBe(2);
    expect(adminTicketUpdateResultSchema.parse(moved.json()).ticket).toMatchObject({ category: 'safety', tags: [vip.id], rev: 1, assignee: { id: String(agent.account.id) } });
    expect((await lastAudit(db, { action: 'ticket.update', targetType: 9, targetId: ticketId }))?.detail).toEqual({
      changed: ['category', 'assignee', 'tags'],
      before: { category: 'billing', assignee: null, tags: [] },
      after: { category: 'safety', assignee: String(agent.account.id), tags: [vip.id] },
    });
    // No status change: nothing reaches the person.
    expect(realtime.published.length).toBe(published);
    const closed = await patch({ rev: 1, status: 'closed' });
    expect(adminTicketUpdateResultSchema.parse(closed.json()).ticket).toMatchObject({ status: 'closed', closedReason: 'staff' });
    // A status change, not an answer: the person's app reloads but lights no unread dot.
    expect(realtime.published.at(-1)!.envelope).toMatchObject({ t: 'support', d: { ticketId, reply: false } });
    expect(jobs.jobs.length).toBe(queued);
    const reopened = adminTicketUpdateResultSchema.parse((await patch({ rev: 2, status: 'open' })).json()).ticket;
    expect(reopened).toMatchObject({ status: 'open', dueAt: expect.any(String) as string });
    // Opened again: due by the category's hours (safety: 4).
    expect(Math.round((Date.parse(reopened.dueAt!) - Date.now()) / 3_600_000)).toBe(4);
    // A turned-off tag already on the request stays.
    await as(superadmin, 'PATCH', `/v1/admin/support/tags/${vip.id}`, { active: false });
    expect((await patch({ rev: 3, assignee: null })).statusCode).toBe(200);
    expect((await detail(ticketId)).tags).toEqual([vip.id]);
    expect(await detail(ticketId).then((d) => d.history.find((e) => e.action === 'ticket.update' && e.changed?.includes('assignee'))?.assignee)).toBeNull();
  });

  it('answers 400, never a failed cast, to numbers and cursor times out of range', async () => {
    const user = await seedUser(h);
    const ticketId = await filed(user);
    const bad = async (res: LightMyRequestResponse, pointer: string) => {
      expect(res.statusCode, res.body).toBe(400);
      expect(code(res).errors?.map((e) => e.pointer)).toContain(pointer);
    };
    await bad(await as(agent, 'PATCH', `/v1/admin/tickets/${ticketId}`, { rev: 2_147_483_648, category: 'bug' }), '/rev');
    await bad(await as(agent, 'PATCH', `/v1/admin/tickets/${ticketId}`, { rev: 0, assignee: '9999999999' }), '/assignee');
    await bad(await as(agent, 'POST', `/v1/admin/tickets/${ticketId}/messages`, { body: 'Done', close: true, rev: 2_147_483_648 }), '/rev');
    for (const at of ['2026-13-45T25:61:61.000000Z', '2026-02-30T10:00:00.000000Z', '0000-01-01T00:00:00.000000Z']) {
      await bad(await as(agent, 'GET', `/v1/admin/tickets?cursor=${encodeCursor({ at, id: ticketId })}`), '/cursor');
    }
    // A real time is a cursor.
    expect((await as(agent, 'GET', `/v1/admin/tickets?cursor=${encodeCursor({ at: '2026-11-30T10:00:00.123456Z', id: ticketId })}`)).statusCode).toBe(200);
    // Nothing moved.
    expect((await detail(ticketId)).rev).toBe(0);
  });

  it(`lets each admin read ${SUPPORT_TICKET_READS_PER_MINUTE} request pages and ${SUPPORT_LIST_PER_MINUTE} inbox pages a minute`, async () => {
    const user = await seedUser(h);
    const ticketId = await filed(user);
    const one = await adminAs(h, 'support');
    const two = await adminAs(h, 'support');
    for (let i = 0; i < SUPPORT_TICKET_READS_PER_MINUTE; i += 1) expect((await as(one, 'GET', `/v1/admin/tickets/${ticketId}`)).statusCode).toBe(200);
    const refused = await as(one, 'GET', `/v1/admin/tickets/${ticketId}`);
    expect(refused.statusCode).toBe(429);
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    // No HEAD twin with a counter of its own.
    expect((await admin(h, `/v1/admin/tickets/${ticketId}`, undefined, { token: one.accessToken, method: 'HEAD' })).statusCode).toBe(404);
    for (let i = 0; i < SUPPORT_LIST_PER_MINUTE; i += 1) expect((await as(one, 'GET', '/v1/admin/tickets?limit=1')).statusCode).toBe(200);
    expect((await as(one, 'GET', '/v1/admin/tickets?limit=1')).statusCode).toBe(429);
    // Another admin has their own counters.
    expect((await as(two, 'GET', `/v1/admin/tickets/${ticketId}`)).statusCode).toBe(200);
  }, 60_000);

  it('answers a resend that now asks to close what its first attempt left open with ticket_changed, and tells the person again on a resend', async () => {
    const user = await seedUser(h);
    const ticketId = await filed(user);
    const clientId = randomUUID();
    const first = await as(agent, 'POST', `/v1/admin/tickets/${ticketId}/messages`, { body: 'Refunded.', clientId });
    expect(first.statusCode).toBe(201);
    // The answer was lost; the agent tries again with "Send and close" on the rev it read before.
    const retried = await as(agent, 'POST', `/v1/admin/tickets/${ticketId}/messages`, { body: 'Refunded.', clientId, close: true, rev: 0 });
    expect(retried.statusCode).toBe(409);
    expect(code(retried).reason).toBe('ticket_changed');
    expect((await detail(ticketId)).status).toBe('answered');
    // A resend of a send-and-close that went through is the closed request.
    const closeId = randomUUID();
    const closed = await as(agent, 'POST', `/v1/admin/tickets/${ticketId}/messages`, { body: 'Closing.', clientId: closeId, close: true, rev: 1 });
    expect(closed.statusCode, closed.body).toBe(201);
    const again = await as(agent, 'POST', `/v1/admin/tickets/${ticketId}/messages`, { body: 'Closing.', clientId: closeId, close: true, rev: 1 });
    expect(again.statusCode).toBe(200);
    expect(adminTicketReplyResultSchema.parse(again.json()).ticket.status).toBe('closed');
    // A resend while the person cannot be reached says so, as the first attempt would have.
    const other = await filed(await seedUser(h));
    const replyId = randomUUID();
    expect((await as(agent, 'POST', `/v1/admin/tickets/${other}/messages`, { body: 'Hello', clientId: replyId })).statusCode).toBe(201);
    realtime.failWith = new Error('down');
    try {
      const resent = await as(agent, 'POST', `/v1/admin/tickets/${other}/messages`, { body: 'Hello', clientId: replyId });
      expect(resent.statusCode).toBe(200);
      expect(adminTicketReplyResultSchema.parse(resent.json()).sideEffects).toBe('failed');
    } finally {
      realtime.failWith = null;
    }
    // The push job's id is the message's: a resend queues no second push.
    expect(jobs.jobs.filter((job) => job.id.startsWith('send.support.') && (job.data as { ticketId: string }).ticketId === other)).toHaveLength(1);
  });

  it('closes on a retried send and close whose first attempt left the request open, once, when its rev is current; a stale rev writes nothing', async () => {
    const user = await seedUser(h);
    const ticketId = await filed(user);
    const clientId = randomUUID();
    // A plain send went through (rev 0 to 1); its answer was lost, or the agent meant to close.
    const first = await as(agent, 'POST', `/v1/admin/tickets/${ticketId}/messages`, { body: 'Refunded.', clientId });
    expect(first.statusCode).toBe(201);
    const sent = adminTicketReplyResultSchema.parse(first.json());
    expect(sent.ticket).toMatchObject({ status: 'answered', rev: 1 });
    const published = realtime.published.length;
    const queued = jobs.jobs.length;
    // Send and close again with the same client id on the request's current rev: closed now, the message not written twice.
    const closing = await as(agent, 'POST', `/v1/admin/tickets/${ticketId}/messages`, { body: 'Refunded.', clientId, close: true, rev: 1 });
    expect(closing.statusCode, closing.body).toBe(200);
    expect(statements(closing)).toBe(3);
    const closed = adminTicketReplyResultSchema.parse(closing.json());
    expect(closed).toMatchObject({ sideEffects: 'done', message: { id: sent.message.id }, ticket: { status: 'closed', rev: 2 } });
    const page = await detail(ticketId);
    expect(page.status).toBe('closed');
    expect(page.messages.filter((m) => m.kind === 'message' && m.body === 'Refunded.')).toHaveLength(1);
    expect(await row<{ closed_reason: number; closed: boolean }>(db, `SELECT closed_reason, closed_at IS NOT NULL AS closed FROM support_tickets WHERE id = $1`, [ticketId])).toEqual({ closed_reason: 1, closed: true });
    // Its own audit row, as a change of status, beside the one reply row.
    expect(await auditRows(db, { action: 'ticket.reply', targetType: 9, targetId: ticketId })).toHaveLength(1);
    const updates = await auditRows(db, { action: 'ticket.update', targetType: 9, targetId: ticketId });
    expect(updates).toHaveLength(1);
    expect(updates[0]!.detail).toEqual({ changed: ['status'], before: { status: 'answered' }, after: { status: 'closed' } });
    // The person hears the reply again (no second push: the job id is the message's) and the change of status.
    const heard = realtime.published.slice(published).map((e) => e.envelope);
    expect(heard).toEqual([
      expect.objectContaining({ t: 'support', d: expect.objectContaining({ ticketId, reply: true }) as unknown }),
      expect.objectContaining({ t: 'support', d: expect.objectContaining({ ticketId, reply: false }) as unknown }),
    ]);
    expect(jobs.jobs.length).toBe(queued);
    // The same retry once more: the closed request, nothing written.
    const again = await as(agent, 'POST', `/v1/admin/tickets/${ticketId}/messages`, { body: 'Refunded.', clientId, close: true, rev: 1 });
    expect(again.statusCode).toBe(200);
    expect(adminTicketReplyResultSchema.parse(again.json()).ticket).toMatchObject({ status: 'closed', rev: 2 });
    expect(await auditRows(db, { action: 'ticket.update', targetType: 9, targetId: ticketId })).toHaveLength(1);

    // On a stale rev: 409, and nothing is written.
    const other = await filed(await seedUser(h));
    const otherId = randomUUID();
    expect((await as(agent, 'POST', `/v1/admin/tickets/${other}/messages`, { body: 'Hello', clientId: otherId })).statusCode).toBe(201);
    const before = await row<{ rev: number; status: number }>(db, `SELECT rev, status FROM support_tickets WHERE id = $1`, [other]);
    const stale = await as(agent, 'POST', `/v1/admin/tickets/${other}/messages`, { body: 'Hello', clientId: otherId, close: true, rev: 0 });
    expect(stale.statusCode).toBe(409);
    expect(code(stale).reason).toBe('ticket_changed');
    expect(await row<{ rev: number; status: number }>(db, `SELECT rev, status FROM support_tickets WHERE id = $1`, [other])).toEqual(before);
    expect(await auditRows(db, { action: 'ticket.update', targetType: 9, targetId: other })).toHaveLength(0);
  });

  it('refuses a retried send and close once the person wrote after the lost reply, even on the current rev, and writes nothing', async () => {
    const user = await seedUser(h);
    const ticketId = await filed(user);
    const clientId = randomUUID();
    // A plain send went through (rev 0 to 1); its answer was lost.
    const first = await as(agent, 'POST', `/v1/admin/tickets/${ticketId}/messages`, { body: 'Refunded.', clientId });
    expect(first.statusCode).toBe(201);
    // The person writes back: the request is open again (rev 1 to 2).
    const wrote = await call(h, `/v1/support/tickets/${ticketId}/messages`, { method: 'POST', token: user.token, body: { body: 'It still does not show.' } });
    expect(wrote.statusCode, wrote.body).toBe(201);
    const state = () => row<{ rev: number; status: number; closed: boolean }>(db, `SELECT rev, status, closed_at IS NOT NULL AS closed FROM support_tickets WHERE id = $1`, [ticketId]);
    const before = await state();
    expect(before).toEqual({ rev: 2, status: 1, closed: false });
    // The agent's retried send and close, on the rev the page now shows: refused, the request left open for the answer it owes.
    const retried = await as(agent, 'POST', `/v1/admin/tickets/${ticketId}/messages`, { body: 'Refunded.', clientId, close: true, rev: before.rev });
    expect(retried.statusCode, retried.body).toBe(409);
    expect(code(retried).reason).toBe('ticket_changed');
    expect(await state()).toEqual(before);
    expect(await auditRows(db, { action: 'ticket.update', targetType: 9, targetId: ticketId })).toHaveLength(0);
    expect(await auditRows(db, { action: 'ticket.reply', targetType: 9, targetId: ticketId })).toHaveLength(1);
    expect((await detail(ticketId)).status).toBe('open');
  });

  it('leaves the request open when a retried send and close carries an edited text, so the edit goes as its own message and closes it', async () => {
    const user = await seedUser(h);
    const ticketId = await filed(user);
    const clientId = randomUUID();
    // A plain send of the first text went through (rev 0 to 1); its answer was lost.
    const first = await as(agent, 'POST', `/v1/admin/tickets/${ticketId}/messages`, { body: 'Hello', clientId });
    expect(first.statusCode).toBe(201);
    const sent = adminTicketReplyResultSchema.parse(first.json());
    const state = () => row<{ rev: number; status: number; closed: boolean }>(db, `SELECT rev, status, closed_at IS NOT NULL AS closed FROM support_tickets WHERE id = $1`, [ticketId]);
    const before = await state();
    expect(before).toEqual({ rev: 1, status: 2, closed: false });
    const published = realtime.published.length;
    // The agent edited the draft (same client id) and sends and closes on the current rev, then on the one read before.
    for (const rev of [1, 0]) {
      const retried = await as(agent, 'POST', `/v1/admin/tickets/${ticketId}/messages`, { body: 'Hello, here is the fix.', clientId, close: true, rev });
      expect(retried.statusCode, retried.body).toBe(200);
      expect(statements(retried)).toBe(1);
      expect(adminTicketReplyResultSchema.parse(retried.json())).toMatchObject({ message: { id: sent.message.id, body: 'Hello' }, ticket: { status: 'answered', rev: 1 } });
    }
    expect(await state()).toEqual(before);
    expect(await auditRows(db, { action: 'ticket.update', targetType: 9, targetId: ticketId })).toHaveLength(0);
    expect(await auditRows(db, { action: 'ticket.reply', targetType: 9, targetId: ticketId })).toHaveLength(1);
    // The person heard the reply again (as on any resend), and no change of status.
    const heard = realtime.published.slice(published).map((e) => e.envelope);
    expect(heard).toContainEqual(expect.objectContaining({ t: 'support', d: expect.objectContaining({ ticketId, reply: true }) as unknown }));
    expect(heard).not.toContainEqual(expect.objectContaining({ d: expect.objectContaining({ ticketId, reply: false }) as unknown }));
    // The edit as a new message (a new client id) on the current rev: written, and the request closed with it.
    const edit = await as(agent, 'POST', `/v1/admin/tickets/${ticketId}/messages`, { body: 'Hello, here is the fix.', clientId: randomUUID(), close: true, rev: 1 });
    expect(edit.statusCode, edit.body).toBe(201);
    expect(adminTicketReplyResultSchema.parse(edit.json()).ticket).toMatchObject({ status: 'closed', rev: 2 });
    const page = await detail(ticketId);
    expect(page.messages.filter((m) => m.kind === 'message' && m.author.kind === 'staff').map((m) => m.body)).toEqual(['Hello, here is the fix.', 'Hello']);
    expect(await auditRows(db, { action: 'ticket.reply', targetType: 9, targetId: ticketId })).toHaveLength(2);
    expect(await auditRows(db, { action: 'ticket.update', targetType: 9, targetId: ticketId })).toHaveLength(0);
  });

  it('lists a person’s requests on the user page, newest first', async () => {
    const user = await seedUser(h);
    const ids = [await filed(user), await filed(user)];
    const res = await as(agent, 'GET', `/v1/admin/users/${user.publicUid}/tickets`);
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(1);
    expect(adminTicketPageSchema.parse(res.json()).items.map((t) => t.id)).toEqual([ids[1], ids[0]]);
    expect((await as(agent, 'GET', `/v1/admin/users/aaaaaaaaaaaaa/tickets`)).statusCode).toBe(404);
  });

  it('pages a request’s older messages', async () => {
    const user = await seedUser(h);
    const ticketId = await filed(user);
    for (let i = 0; i < 3; i += 1) await as(agent, 'POST', `/v1/admin/tickets/${ticketId}/messages`, { body: `Note ${i}`, kind: 'note' });
    const first = adminTicketMessagesPageSchema.parse((await as(agent, 'GET', `/v1/admin/tickets/${ticketId}/messages?limit=2`)).json());
    expect(first.items.map((m) => m.body)).toEqual(['Note 2', 'Note 1']);
    const second = adminTicketMessagesPageSchema.parse((await as(agent, 'GET', `/v1/admin/tickets/${ticketId}/messages?limit=2&cursor=${first.nextCursor}`)).json());
    expect(second.items.map((m) => m.body)).toEqual(['Note 0', 'The plan does not show.']);
    expect((await as(agent, 'GET', `/v1/admin/tickets/1/messages`)).statusCode).toBe(404);
  });

  it('reads and saves the settings with its version; the next request is due by them', async () => {
    const read = await as(agent, 'GET', '/v1/admin/support/settings');
    expect(statements(read)).toBe(1);
    const settings = adminSupportSettingsSchema.parse(read.json());
    expect(settings).toMatchObject({ defaultHours: 24, categoryHours: { safety: 4 }, autoCloseDays: 7, maxOpen: 3, retentionDays: 730 });
    const before = (await auditRows(db, { action: 'config.update' })).length;
    const body = { baseVersion: settings.version, defaultHours: 12, categoryHours: { safety: 2 }, autoCloseDays: 5, maxOpen: 2 };
    // A number outside its bounds answers out_of_range at its field (as the app settings do), and nothing is written.
    for (const [change, pointer] of [
      [{ defaultHours: 0 }, '/defaultHours'],
      [{ defaultHours: 169 }, '/defaultHours'],
      [{ categoryHours: { bug: 12, safety: 200 } }, '/categoryHours/safety'],
      [{ autoCloseDays: 61 }, '/autoCloseDays'],
      [{ maxOpen: 0 }, '/maxOpen'],
      [{ maxOpen: 11 }, '/maxOpen'],
      // Beyond the safe-integer range too (a plain `.int()` schema would answer 400 there).
      [{ defaultHours: 1e20 }, '/defaultHours'],
      [{ categoryHours: { safety: 2 ** 60 } }, '/categoryHours/safety'],
      [{ autoCloseDays: -1e18 }, '/autoCloseDays'],
    ] as const) {
      const refused = await as(agent, 'PUT', '/v1/admin/support/settings', { ...body, ...change });
      expect(refused.statusCode, pointer).toBe(422);
      expect(code(refused)).toMatchObject({ code: 'field_invalid', errors: [{ pointer, code: 'out_of_range' }] });
      expect(statements(refused)).toBe(0);
    }
    // Not a whole number: the request's schema (400).
    expect((await as(agent, 'PUT', '/v1/admin/support/settings', { ...body, maxOpen: 2.5 })).statusCode).toBe(400);
    expect((await auditRows(db, { action: 'config.update' })).length).toBe(before);
    expect(adminSupportSettingsSchema.parse((await as(agent, 'GET', '/v1/admin/support/settings')).json()).version).toBe(settings.version);
    // The support role holds support.*: it may change the settings.
    const saved = await as(agent, 'PUT', '/v1/admin/support/settings', body);
    expect(saved.statusCode, saved.body).toBe(200);
    expect(statements(saved)).toBe(3);
    expect(adminSupportSettingsSchema.parse(saved.json())).toMatchObject({ defaultHours: 12, maxOpen: 2, updatedBy: { id: String(agent.account.id) } });
    expect((await lastAudit(db, { action: 'config.update' }))?.detail).toMatchObject({ key: 'support.settings', after: { default_hours: 12, category_hours: { safety: 2 } } });
    const stale = await as(superadmin, 'PUT', '/v1/admin/support/settings', body);
    expect(stale.statusCode).toBe(409);
    expect(code(stale).reason).toBe('support_settings_changed');
    const fresh = adminSupportSettingsSchema.parse((await as(superadmin, 'GET', '/v1/admin/support/settings')).json());
    expect(fresh.version).not.toBe(settings.version);
    expect((await as(superadmin, 'PUT', '/v1/admin/support/settings', { ...body, baseVersion: fresh.version })).statusCode).toBe(200);
    expect((await auditRows(db, { action: 'config.update' })).length).toBe(before + 1);
    for (let i = 0; i < 300 && h.app.cfg.get().app['support.settings'].default_hours !== 12; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    const user = await seedUser(h);
    const ticketId = await filed(user, 'bug');
    expect((await row<{ hours: number }>(db, `SELECT round(extract(epoch FROM due_at - now()) / 3600)::integer AS hours FROM support_tickets WHERE id = $1`, [ticketId])).hours).toBe(12);
    await filed(user);
    expect((await call(h, '/v1/support/tickets', { method: 'POST', token: user.token, body: { category: 'other', body: 'Third' } })).statusCode).toBe(422);
    // retention.support_closed_days is the app settings page's (config.legal), within 30 to 3650.
    const retention = (await as(superadmin, 'GET', '/v1/admin/config?keys=retention.support_closed_days')).json<{ items: { version: string; write: string }[] }>().items[0]!;
    expect(retention.write).toBe('config.legal');
    expect((await as(agent, 'PUT', '/v1/admin/config/retention.support_closed_days', { value: 365, baseVersion: retention.version })).statusCode).toBe(403);
    const low = await as(superadmin, 'PUT', '/v1/admin/config/retention.support_closed_days', { value: 10, baseVersion: retention.version });
    expect(low.statusCode).toBe(422);
    expect((await as(superadmin, 'PUT', '/v1/admin/config/retention.support_closed_days', { value: 365, baseVersion: retention.version })).statusCode).toBe(200);
    await db.sql.query(`UPDATE public.app_config SET value = '{"default_hours": 24, "category_hours": {"safety": 4}, "auto_close_days": 7, "max_open": 3}' WHERE key = 'support.settings'`);
  });

  it('puts the saved replies in another order in one write, and refuses the order of a list that is another one by now', async () => {
    await db.sql.query(`DELETE FROM support_replies`);
    const made: string[] = [];
    for (const title of ['A', 'B', 'C']) made.push(adminSupportReplyResultSchema.parse((await as(superadmin, 'POST', '/v1/admin/support/replies', { title, sort: 7, body: { en: title } })).json()).reply.id);
    const put = (who: typeof superadmin, order: unknown) => as(who, 'PUT', '/v1/admin/support/replies/order', { order });
    const titles = async () => adminSupportReplyListSchema.parse((await as(agent, 'GET', '/v1/admin/support/replies')).json()).items.map((item) => item.title);
    expect(await titles()).toEqual(['A', 'B', 'C']);
    const [a, b, c] = made as [string, string, string];
    const res = await put(superadmin, [c, a, b]);
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBeLessThanOrEqual(3);
    const { items } = adminSupportReplyListSchema.parse(res.json());
    expect(items.map((item) => [item.title, item.sort])).toEqual([['C', 0], ['A', 1], ['B', 2]]);
    expect(await titles()).toEqual(['C', 'A', 'B']);
    expect((await lastAudit(db, { action: 'support_reply.order' }))?.detail).toEqual({ moved: 3, replies: 3 });
    // The same order again writes nothing.
    expect((await put(superadmin, [c, a, b])).statusCode).toBe(200);
    expect(await auditRows(db, { action: 'support_reply.order' })).toHaveLength(1);
    // One missing, one that is not there, one twice: another list than the one that is held.
    for (const order of [[c, a], [c, a, b, '99'], [c, a, '99']]) {
      const refused = await put(superadmin, order);
      expect(refused.statusCode).toBe(409);
      expect(code(refused).reason).toBe('support_replies_changed');
    }
    expect((await put(superadmin, [c, c, a])).statusCode).toBe(400);
    expect(await titles()).toEqual(['C', 'A', 'B']);
    expect(await auditRows(db, { action: 'support_reply.order' })).toHaveLength(1);
    // Whoever only answers does not order them.
    const moderator = await adminAs(h, 'moderator');
    expect((await as(moderator, 'PUT', '/v1/admin/support/replies/order', { order: [a, b, c] })).statusCode).toBe(403);
    await db.sql.query(`DELETE FROM support_replies`);
  });

  it('keeps saved replies at their cap, audits each change, and writes nothing for an edit that changes nothing', async () => {
    const create = (body: unknown) => as(superadmin, 'POST', '/v1/admin/support/replies', body);
    const res = await create({ title: 'Refund', category: 'billing', body: { fa: 'سلام {name}، پول برگشت.', en: 'Hi {name}, refunded.' } });
    expect(res.statusCode, res.body).toBe(201);
    expect(statements(res)).toBe(2);
    const reply = adminSupportReplyResultSchema.parse(res.json()).reply;
    expect(reply).toMatchObject({ category: 'billing', sort: 0, updatedBy: { id: String(superadmin.account.id) } });
    expect((await create({ title: 'Empty', body: {} })).statusCode).toBe(400);
    expect((await create({ title: 'Bad', body: { de: 'Hallo' } })).statusCode).toBe(400);
    expect((await as(agent, 'PATCH', `/v1/admin/support/replies/${reply.id}`, { sort: 3 })).statusCode).toBe(200);
    expect(await auditRows(db, { action: 'support_reply.update', targetType: 21, targetId: reply.id })).toHaveLength(1);
    const same = await as(superadmin, 'PATCH', `/v1/admin/support/replies/${reply.id}`, { title: 'Refund', sort: 3 });
    expect(same.statusCode).toBe(200);
    expect(await auditRows(db, { action: 'support_reply.update', targetType: 21, targetId: reply.id })).toHaveLength(1);
    const changed = await as(superadmin, 'PATCH', `/v1/admin/support/replies/${reply.id}`, { category: null, sort: 2 });
    expect(adminSupportReplyResultSchema.parse(changed.json()).reply).toMatchObject({ category: null, sort: 2 });
    expect((await lastAudit(db, { action: 'support_reply.update', targetType: 21, targetId: reply.id }))?.detail).toMatchObject({ changed: ['category', 'sort'] });
    const listed = adminSupportReplyListSchema.parse((await as(agent, 'GET', '/v1/admin/support/replies')).json());
    expect(listed.items.map((r) => r.id)).toContain(reply.id);
    expect((await as(superadmin, 'DELETE', `/v1/admin/support/replies/${reply.id}`)).statusCode).toBe(204);
    expect((await as(superadmin, 'DELETE', `/v1/admin/support/replies/${reply.id}`)).statusCode).toBe(404);
    expect((await lastAudit(db, { action: 'support_reply.delete', targetType: 21, targetId: reply.id }))?.detail).toMatchObject({ before: { title: 'Refund' } });
    await db.sql.query(`INSERT INTO support_replies (id, title, body) SELECT id_next(), 'r' || g, '{"en": "x"}' FROM generate_series(1, 200) g`);
    const full = await create({ title: 'One too many', body: { en: 'x' } });
    expect(full.statusCode).toBe(422);
    expect(code(full).errors?.[0]?.code).toBe('support_full');
    await db.sql.query(`DELETE FROM support_replies`);
  });

  it('keeps tag names unique in any case, at most fifty, and turns tags off instead of deleting them', async () => {
    await db.sql.query(`DELETE FROM support_tags`);
    const created = await as(superadmin, 'POST', '/v1/admin/support/tags', { name: 'Billing issue' });
    expect(created.statusCode).toBe(201);
    const tag = adminSupportTagResultSchema.parse(created.json()).tag;
    const taken = await as(superadmin, 'POST', '/v1/admin/support/tags', { name: 'billing ISSUE' });
    expect(taken.statusCode).toBe(409);
    expect(code(taken).reason).toBe('tag_exists');
    expect((await as(superadmin, 'POST', '/v1/admin/support/tags', { name: 'two\nlines' })).statusCode).toBe(400);
    const renamed = await as(superadmin, 'PATCH', `/v1/admin/support/tags/${tag.id}`, { name: 'Billing' });
    expect(adminSupportTagResultSchema.parse(renamed.json()).tag).toEqual({ id: tag.id, name: 'Billing', active: true });
    expect((await lastAudit(db, { action: 'support_tag.update', targetType: 22, targetId: tag.id }))?.detail).toEqual({ changed: ['name'], before: { name: 'Billing issue', active: true }, after: { name: 'Billing', active: true } });
    await as(superadmin, 'POST', '/v1/admin/support/tags', { name: 'Other' });
    expect(code(await as(superadmin, 'PATCH', `/v1/admin/support/tags/${tag.id}`, { name: 'OTHER' })).reason).toBe('tag_exists');
    expect(adminSupportTagListSchema.parse((await as(agent, 'GET', '/v1/admin/support/tags')).json()).items.map((t) => t.name)).toEqual(['Billing', 'Other']);
    await db.sql.query(`INSERT INTO support_tags (name) SELECT 'tag ' || g FROM generate_series(1, 48) g`);
    expect(code(await as(superadmin, 'POST', '/v1/admin/support/tags', { name: 'Fifty-one' })).errors?.[0]?.code).toBe('support_full');
  });

  it('lists as agents the enabled admins whose roles may answer requests', async () => {
    const disabled = await seedAdmin(h, { roles: ['support'] });
    await db.sql.query(`UPDATE admin_users SET disabled_at = now() WHERE id = $1`, [disabled.id]);
    const finance = await seedAdmin(h, { roles: ['finance'] });
    const res = await as(agent, 'GET', '/v1/admin/support/agents');
    expect(statements(res)).toBe(1);
    const ids = adminSupportAgentsSchema.parse(res.json()).items.map((a) => a.id);
    expect(ids).toContain(String(agent.account.id));
    expect(ids).toContain(String(superadmin.account.id));
    expect(ids).not.toContain(String(disabled.id));
    expect(ids).not.toContain(String(finance.id));
  });

  it('lets the support and admin roles work requests, a read-only role read them, and nobody else in', async () => {
    const user = await seedUser(h);
    const ticketId = await filed(user);
    await db.sql.query(`DELETE FROM support_tags WHERE name LIKE 'tag %'`);
    const adminRole = await adminAs(h, 'admin');
    expect((await as(adminRole, 'POST', `/v1/admin/tickets/${ticketId}/messages`, { body: 'Hi', kind: 'note' })).statusCode).toBe(201);
    expect((await as(adminRole, 'POST', '/v1/admin/support/tags', { name: 'By admin' })).statusCode).toBe(201);
    for (const role of ['moderator', 'finance', 'marketing', 'analyst']) {
      const session = await adminAs(h, role);
      expect((await as(session, 'GET', '/v1/admin/tickets')).statusCode, role).toBe(403);
      expect((await as(session, 'GET', `/v1/admin/tickets/${ticketId}`)).statusCode, role).toBe(403);
    }
    await db.sql.query(`INSERT INTO admin_roles (id, key, names) VALUES (47, 'support_reader', '{"en": "Reader"}') ON CONFLICT (key) DO NOTHING`);
    await db.sql.query(`INSERT INTO admin_role_permissions (role_id, permission) VALUES (47, 'support.read') ON CONFLICT DO NOTHING`);
    await h.app.adminAuth.roles.reload();
    const reader = await signIn(h, await seedAdmin(h, { roles: ['support_reader'] }));
    expect((await as(reader, 'GET', `/v1/admin/tickets/${ticketId}`)).statusCode).toBe(200);
    expect((await as(reader, 'GET', '/v1/admin/support/settings')).statusCode).toBe(200);
    expect((await as(reader, 'POST', `/v1/admin/tickets/${ticketId}/messages`, { body: 'x' })).statusCode).toBe(403);
    expect((await as(reader, 'PATCH', `/v1/admin/tickets/${ticketId}`, { rev: 0, category: 'bug' })).statusCode).toBe(403);
    expect((await as(reader, 'POST', '/v1/admin/support/tags', { name: 'Nope' })).statusCode).toBe(403);
  });
});
