import { randomUUID } from 'node:crypto';
import {
  configSchema,
  supportMessageBodySchema,
  supportMessagesPageSchema,
  supportTicketBodySchema,
  supportTicketsPageSchema,
} from '@app/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, json, migratedDatabase, problemExt, row, seedUser, setAppConfig, startHarness, statements, type Harness, type SeededUser, type TestDatabase } from './accountSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The person's support requests in the app (`/v1/support/*`): filing (the
 * category's answer time, the build and language kept, a resend answered
 * once, the open cap, the daily limit), who may file (suspended and banned
 * accounts yes, a deleted one in its grace no), the person's list and
 * messages (the first page marks the team's answers seen; notes never
 * show), writing again (a waiting request needs the team again; a closed
 * one is refused), closing, text rules, one statement per route, no raw id.
 */

describe.skipIf(!hasInfrastructure)('support requests in the app', () => {
  let db: TestDatabase;
  let h: Harness;
  let adminId: number;

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startHarness(db);
    adminId = (await row<{ id: number }>(db, `INSERT INTO admin_users (email, display_name, password_hash) VALUES ('team@example.com', 'Team Member', '$argon2id$x') RETURNING id`)).id;
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  const file = (user: SeededUser, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
    call(h, '/v1/support/tickets', { method: 'POST', token: user.token, body, headers });

  async function filed(user: SeededUser, category = 'billing'): Promise<string> {
    const res = await file(user, { category, body: 'The plan I bought does not show.' });
    expect(res.statusCode, res.body).toBe(201);
    return supportTicketBodySchema.parse(res.json()).ticket.id;
  }

  /** A team answer the person has not seen yet (as the panel writes it). */
  async function answer(ticketId: string, body = 'It shows now.', kind = 1): Promise<void> {
    await db.sql.query(`INSERT INTO support_messages (id, ticket_id, author_admin, kind, body) VALUES ($1, $2, $3, $4, $5)`, [h.app.ids.nextId(), ticketId, adminId, kind, body]);
    if (kind === 1) await db.sql.query(`UPDATE support_tickets SET status = 2, due_at = NULL, unread_by_user = true, last_message_at = now() WHERE id = $1`, [ticketId]);
  }

  it('files a request in one statement: the category’s answer time, the build and the language kept', async () => {
    const user = await seedUser(h, { name: 'Sam', store: 1 });
    const res = await file(user, { category: 'safety', subject: 'Someone bothers me', body: 'Line one\nLine two' }, { 'accept-language': 'fa-IR' });
    expect(res.statusCode, res.body).toBe(201);
    expect(statements(res)).toBe(1);
    const { ticket } = supportTicketBodySchema.parse(res.json());
    expect(ticket).toMatchObject({ category: 'safety', subject: 'Someone bothers me', status: 'open', unread: 0 });
    const stored = await row<{ store: number; locale: string; hours: number; body: string }>(
      db,
      `SELECT t.store, t.locale, round(extract(epoch FROM t.due_at - now()) / 3600)::integer AS hours, m.body
         FROM support_tickets t JOIN support_messages m ON m.ticket_id = t.id WHERE t.id = $1`,
      [ticket.id],
    );
    expect(stored).toEqual({ store: 1, locale: 'fa', hours: 4, body: 'Line one\nLine two' });
  });

  it('answers a resend with the same client id once, and caps open requests (a closed one does not count)', async () => {
    const user = await seedUser(h);
    const clientId = randomUUID();
    const first = await file(user, { category: 'bug', body: 'It crashes', clientId });
    const again = await file(user, { category: 'bug', body: 'It crashes', clientId });
    expect(first.statusCode).toBe(201);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual(first.json());
    expect((await row<{ n: number }>(db, `SELECT count(*)::integer AS n FROM support_tickets WHERE user_id = $1`, [user.id])).n).toBe(1);
    await filed(user);
    await filed(user);
    const fourth = await file(user, { category: 'other', body: 'One more' });
    expect(fourth.statusCode).toBe(422);
    expect(problemExt('limit_reached', fourth.json())).toMatchObject({ code: 'limit_reached', limit: 3 });
    // A closed request leaves room for a new one (another person: the five a day are spent above).
    const next = await seedUser(h);
    const ids = [await filed(next), await filed(next), await filed(next)];
    expect((await call(h, `/v1/support/tickets/${ids[0]}/close`, { method: 'POST', token: next.token })).statusCode).toBe(200);
    expect((await file(next, { category: 'other', body: 'Now it fits' })).statusCode).toBe(201);
  });

  it('files at most five a day, counting only the requests filed: a resend, a refusal or a retry never counts', async () => {
    const user = await seedUser(h);
    const close = async (id: string) => expect((await call(h, `/v1/support/tickets/${id}/close`, { method: 'POST', token: user.token })).statusCode).toBe(200);
    const clientId = randomUUID();
    const first = await file(user, { category: 'other', body: 'Try 0', clientId });
    expect(first.statusCode).toBe(201);
    // The same filing sent again three times (a lost answer, the app's own retries): one request.
    for (let i = 0; i < 3; i += 1) expect((await file(user, { category: 'other', body: 'Try 0', clientId })).statusCode).toBe(200);
    const ids = [supportTicketBodySchema.parse(first.json()).ticket.id, await filed(user), await filed(user)];
    // Refused at the open cap: these count neither.
    for (let i = 0; i < 3; i += 1) expect((await file(user, { category: 'other', body: `Refused ${i}` })).statusCode).toBe(422);
    for (const id of ids) await close(id);
    const later = [await filed(user), await filed(user)];
    for (const id of later) await close(id);
    // Five filed in 24 hours: the sixth waits until the first leaves the window.
    const sixth = await file(user, { category: 'other', body: 'Sixth' });
    expect(sixth.statusCode).toBe(429);
    expect(statements(sixth)).toBe(1);
    expect(json(sixth)['code']).toBe('rate_limited');
    const retryAfter = Number(sixth.headers['retry-after']);
    expect(retryAfter).toBeGreaterThan(86_000);
    expect(retryAfter).toBeLessThanOrEqual(86_400);
    // Five filed more than 24 hours ago do not count.
    const earlier = await seedUser(h);
    await db.sql.query(
      `INSERT INTO support_tickets (id, user_id, status, due_at, closed_at, closed_reason)
       SELECT id_floor(now() - interval '25 hours') + g, $1, 3, NULL, now(), 1 FROM generate_series(1, 5) g`,
      [earlier.id],
    );
    expect((await file(earlier, { category: 'other', body: 'Next day' })).statusCode).toBe(201);
  });

  it('lets a suspended, banned or onboarding person file, never a deleted account in its grace period', async () => {
    for (const [status, scope] of [[5, 'restricted'], [6, 'restricted'], [1, 'full']] as const) {
      const user = await seedUser(h, { status, scope });
      expect((await file(user, { category: 'account', body: 'Why?' })).statusCode, `status ${status}`).toBe(201);
    }
    const deleted = await seedUser(h, { status: 7, scope: 'restore' });
    const refused = await file(deleted, { category: 'account', body: 'Help' });
    expect(refused.statusCode).toBe(403);
    expect(json(refused)['code']).toBe('account_deleted');
  });

  it('refuses text that cannot be stored', async () => {
    let user = await seedUser(h);
    let sent = 0;
    for (const body of [
      { category: 'other', body: '   ' },
      { category: 'other', body: 'a\u0007b' },
      { category: 'other', body: 'x'.repeat(4_001) },
      { category: 'other', body: 'ok', subject: 'two\nlines' },
      { category: 'unknown', body: 'ok' },
      { category: 'other', body: 'ok', extra: true },
    ]) {
      // A fresh person now and then: each one's filing route counter stays far from its cap.
      if ((sent += 1) % 5 === 0) user = await seedUser(h);
      const res = await file(user, body);
      expect(res.statusCode, JSON.stringify(body).slice(0, 60)).toBe(400);
    }
    expect((await file(user, { category: 'other', body: '🙂'.repeat(4_000) })).statusCode).toBe(201);
  });

  it('lists the person’s own requests newest first, a page at a time', async () => {
    const user = await seedUser(h);
    const other = await seedUser(h);
    const ids = [await filed(user), await filed(user), await filed(user)];
    await filed(other);
    const first = await call(h, '/v1/support/tickets?limit=2', { token: user.token });
    expect(statements(first)).toBe(1);
    expect(first.headers['cache-control']).toBe('no-store');
    const page = supportTicketsPageSchema.parse(first.json());
    expect(page.items.map((t) => t.id)).toEqual([ids[2], ids[1]]);
    const second = supportTicketsPageSchema.parse((await call(h, `/v1/support/tickets?limit=2&cursor=${page.nextCursor}`, { token: user.token })).json());
    expect(second).toEqual({ items: [expect.objectContaining({ id: ids[0] })], nextCursor: null });
    expect((await call(h, '/v1/support/tickets?cursor=bm90LWEtY3Vyc29y', { token: user.token })).statusCode).toBe(400);
  });

  it('says on the first page whether any request has an unseen answer, past that page too, in the same statement', async () => {
    const user = await seedUser(h);
    const other = await seedUser(h);
    const old = await filed(user);
    await filed(user);
    await filed(user);
    // Only the oldest request has an answer the person has not seen: it is past the first page.
    await answer(old);
    await answer(await filed(other));
    const first = await call(h, '/v1/support/tickets?limit=2', { token: user.token });
    expect(statements(first)).toBe(1);
    const page = supportTicketsPageSchema.parse(first.json());
    expect(page.items.map((t) => t.unread)).toEqual([0, 0]);
    expect(page.anyUnread).toBe(true);
    // A later page does not repeat it.
    const second = await call(h, `/v1/support/tickets?limit=2&cursor=${page.nextCursor}`, { token: user.token });
    expect(statements(second)).toBe(1);
    expect(second.json()).not.toHaveProperty('anyUnread');
    expect(supportTicketsPageSchema.parse(second.json()).items).toEqual([expect.objectContaining({ id: old, unread: 1 })]);
    // Once that answer is read, nothing is unseen; another person's answer never counts.
    expect((await call(h, `/v1/support/tickets/${old}/messages`, { token: user.token })).statusCode).toBe(200);
    expect(supportTicketsPageSchema.parse((await call(h, '/v1/support/tickets?limit=2', { token: user.token })).json()).anyUnread).toBe(false);
    const fresh = await seedUser(h);
    expect((await call(h, '/v1/support/tickets', { token: fresh.token })).json()).toEqual({ items: [], nextCursor: null, anyUnread: false });
  });

  it('reads the messages newest first, marks the team’s answers seen on the first page, and never shows a note', async () => {
    const user = await seedUser(h);
    const ticketId = await filed(user);
    await answer(ticketId, 'Only the team reads this.', 2);
    await answer(ticketId);
    const listed = supportTicketsPageSchema.parse((await call(h, '/v1/support/tickets', { token: user.token })).json());
    expect(listed.items[0]).toMatchObject({ id: ticketId, status: 'answered', unread: 1 });
    const res = await call(h, `/v1/support/tickets/${ticketId}/messages?limit=1`, { token: user.token });
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(1);
    const page = supportMessagesPageSchema.parse(res.json());
    expect(page.ticket).toMatchObject({ id: ticketId, unread: 0 });
    expect(page.items).toEqual([expect.objectContaining({ author: 'staff', body: 'It shows now.' })]);
    expect(Object.keys(page.items[0]!).sort()).toEqual(['at', 'author', 'body', 'id']);
    const older = supportMessagesPageSchema.parse((await call(h, `/v1/support/tickets/${ticketId}/messages?cursor=${page.nextCursor}`, { token: user.token })).json());
    expect(older.ticket).toBeUndefined();
    expect(older.items.map((m) => m.author)).toEqual(['user']);
    expect(res.body + JSON.stringify(older)).not.toContain('Only the team reads this.');
    expect(res.body).not.toContain('Team Member');
    expect(supportTicketsPageSchema.parse((await call(h, '/v1/support/tickets', { token: user.token })).json()).items[0]!.unread).toBe(0);
    const stranger = await seedUser(h);
    expect((await call(h, `/v1/support/tickets/${ticketId}/messages`, { token: stranger.token })).statusCode).toBe(404);
  });

  it('writes again: a request the team answered needs it again; a resend is answered once; a closed one is refused', async () => {
    const user = await seedUser(h);
    const ticketId = await filed(user, 'safety');
    await answer(ticketId);
    const clientId = randomUUID();
    const sent = await call(h, `/v1/support/tickets/${ticketId}/messages`, { method: 'POST', token: user.token, body: { body: 'Still there', clientId } });
    expect(sent.statusCode, sent.body).toBe(201);
    expect(statements(sent)).toBe(1);
    const body = supportMessageBodySchema.parse(sent.json());
    expect(body.ticket.status).toBe('open');
    expect(body.message).toMatchObject({ author: 'user', body: 'Still there' });
    const stored = await row<{ hours: number; rev: number }>(db, `SELECT round(extract(epoch FROM due_at - now()) / 3600)::integer AS hours, rev FROM support_tickets WHERE id = $1`, [ticketId]);
    expect(stored).toEqual({ hours: 4, rev: 1 });
    const replay = await call(h, `/v1/support/tickets/${ticketId}/messages`, { method: 'POST', token: user.token, body: { body: 'Still there', clientId } });
    expect(replay.statusCode).toBe(200);
    expect(supportMessageBodySchema.parse(replay.json()).message.id).toBe(body.message.id);
    const closed = await call(h, `/v1/support/tickets/${ticketId}/close`, { method: 'POST', token: user.token });
    expect(closed.statusCode).toBe(200);
    expect(supportTicketBodySchema.parse(closed.json()).ticket).toMatchObject({ status: 'closed', closedAt: expect.any(String) as string });
    expect((await call(h, `/v1/support/tickets/${ticketId}/close`, { method: 'POST', token: user.token })).json()).toEqual(closed.json());
    expect((await row<{ reason: number }>(db, `SELECT closed_reason AS reason FROM support_tickets WHERE id = $1`, [ticketId])).reason).toBe(2);
    const refused = await call(h, `/v1/support/tickets/${ticketId}/messages`, { method: 'POST', token: user.token, body: { body: 'Hello?' } });
    expect(refused.statusCode).toBe(409);
    expect(problemExt('ticket_closed', refused.json())).toMatchObject({ code: 'ticket_closed' });
    const stranger = await seedUser(h);
    expect((await call(h, `/v1/support/tickets/${ticketId}/messages`, { method: 'POST', token: stranger.token, body: { body: 'x' } })).statusCode).toBe(404);
    expect((await call(h, `/v1/support/tickets/${ticketId}/close`, { method: 'POST', token: stranger.token })).statusCode).toBe(404);
  });

  it('offers the categories in /v1/config in each language, the panel’s word first', async () => {
    const read = async (locale: string) => configSchema.parse((await call(h, `/v1/config?store=bazaar&locale=${locale}`)).json()).catalog.supportCategories;
    expect((await read('en')).map((c) => c.key)).toEqual(['account', 'billing', 'safety', 'bug', 'privacy', 'feedback', 'other']);
    expect((await read('fa')).find((c) => c.key === 'billing')?.label).toBe('پرداخت و اشتراک');
    expect((await read('tr')).find((c) => c.key === 'bug')?.label).toBe('Uygulamada bir sorun');
    await db.sql.query(`INSERT INTO i18n_strings (brand_id, locale, key, value) VALUES (0, 'en', 'catalog.support.billing', 'Money matters')`);
    await setAppConfig(h, 'support.settings', { default_hours: 24, category_hours: { safety: 4 }, auto_close_days: 7, max_open: 3 });
    expect((await read('en')).find((c) => c.key === 'billing')?.label).toBe('Money matters');
  });

  it('names no person by raw id in any answer', async () => {
    const users = await row<{ ids: string[] }>(db, `SELECT array_agg(id::text) AS ids FROM users`);
    for (const body of h.bodies) for (const id of users.ids) expect(body).not.toContain(`"${id}"`);
  });
});
