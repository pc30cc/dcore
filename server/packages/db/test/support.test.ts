import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  adminSupportReplyCreate,
  adminSupportReplyUpdate,
  adminSupportTagCreate,
  adminSupportTagUpdate,
  adminTicketDetail,
  adminTicketList,
  adminTicketListStatement,
  adminTicketReply,
  adminTicketUpdate,
  createPool,
  exportSupport,
  instrumentPool,
  runMigrations,
  statementCounter,
  supportAutoClose,
  supportCloseOwn,
  supportClosePurged,
  supportFile,
  supportOwnMessages,
  supportOwnReply,
  supportOwnTickets,
  supportPurge,
  type AdminTicketListOptions,
  type Pool,
  type SupportFileInput,
} from '../src/index.js';
import { createTempDatabase, hasDatabase, type TempDatabase } from './support.js';

/**
 * Migration 0041 and the support queries: the CHECKs that keep a request's
 * state whole (an answer due only while open, a closing reason only when
 * closed, at most 5 tags, a note always by an admin), a bare insert still
 * valid, the analytics role kept from what people wrote, one statement per
 * query, the person's filing, reading, reply and close, the panel's reply,
 * note and change, the inbox's keyset pages and the index each view and
 * filter reads, the daily sweep (auto-close, erased accounts, retention, a
 * legal hold kept), the person's writes against a concurrent team write,
 * and the migration's fill of rows written before it.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const HOURS = { '1': 24, '2': 24, '3': 4, '4': 24, '5': 24, '6': 24, '7': 24 };

describe.skipIf(!hasDatabase)('support (migration 0041)', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let pool: Pool;
  let roles = false;
  let adminId: number;

  const sqlState = async (statement: Promise<unknown>): Promise<string | undefined> => {
    try {
      await statement;
      return undefined;
    } catch (error) {
      return (error as { code?: string }).code;
    }
  };
  const value = async <T>(text: string, values: unknown[] = []): Promise<T> => (await client.query<{ v: T }>(text, values)).rows[0]!.v;
  const nextId = () => value<string>('SELECT id_next()::text AS v');

  async function person(status = 3): Promise<string> {
    const id = await value<string>(`INSERT INTO users (id, birth_date, status, gender, onboarding_step, country) VALUES (id_next(), '1994-02-03', $1, 1, 50, 'TR') RETURNING id::text AS v`, [status]);
    await client.query(`INSERT INTO profiles (user_id, display_name, text_state) VALUES ($1, 'Sam', 2)`, [id]);
    return id;
  }

  async function file(userId: string, overrides: Partial<SupportFileInput> = {}) {
    return supportFile(pool, {
      userId,
      ticketId: await nextId(),
      messageId: await nextId(),
      category: 2,
      subject: 'Plan',
      body: 'I paid but the plan does not show.',
      store: 1,
      locale: 'fa',
      dueHours: 24,
      maxOpen: 3,
      perDay: 5,
      clientId: null,
      ...overrides,
    });
  }

  /** Waits until `waiting` sessions of this database wait on a lock. */
  async function lockWaits(waiting: number): Promise<void> {
    for (let i = 0; i < 200; i += 1) {
      const n = await value<number>(`SELECT count(*)::integer AS v FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
      if (n >= waiting) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`no ${waiting} lock waits`);
  }

  async function ticketOf(userId: string): Promise<string> {
    const filed = await file(userId);
    if (filed.outcome !== 'created') throw new Error(filed.outcome);
    return filed.ticket.id;
  }

  beforeAll(async () => {
    db = await createTempDatabase();
    client = new pg.Client({ connectionString: db.url });
    await client.connect();
    await client.query('CREATE EXTENSION IF NOT EXISTS postgis');
    roles = true;
    for (const role of ['app_rw', 'app_ro', 'app_maint']) {
      if ((await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount) continue;
      try {
        await client.query(`CREATE ROLE ${role} NOLOGIN`);
      } catch {
        roles = false;
      }
    }
    await runMigrations({ connectionString: db.url, directory: MIGRATIONS, log: { info: () => undefined, warn: () => undefined } });
    pool = instrumentPool(createPool({ connectionString: db.url, applicationName: 'db-test', max: 2 }));
    adminId = await value<number>(`INSERT INTO admin_users (email, display_name, password_hash) VALUES ('s@example.com', 'Sara', '$argon2id$x') RETURNING id AS v`);
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
  });

  it('keeps a request whole with its CHECKs, and a bare insert valid', async () => {
    const user = await person();
    // The deletion test's insert (defaults): open, due in 24 hours.
    const bare = await value<string>(`INSERT INTO support_tickets (id, user_id, subject) VALUES (id_next(), $1, 'help') RETURNING id::text AS v`, [user]);
    const row = (await client.query<Record<string, unknown>>(`SELECT status, due_at IS NOT NULL AS due, closed_reason, rev, tags FROM support_tickets WHERE id = $1`, [bare])).rows[0];
    expect(row).toEqual({ status: 1, due: true, closed_reason: null, rev: 0, tags: [] });
    const insert = (columns: string, values: string) => client.query(`INSERT INTO support_tickets (id, user_id, ${columns}) VALUES (id_next(), $1, ${values})`, [user]);
    // Waiting for the person with an answer due; closed without a reason; open without a due time.
    expect(await sqlState(insert('status', '2'))).toBe('23514');
    expect(await sqlState(insert('status, closed_at, due_at', `3, now(), NULL`))).toBe('23514');
    expect(await sqlState(insert('status, due_at', `1, NULL`))).toBe('23514');
    expect(await sqlState(insert('category', '8'))).toBe('23514');
    expect(await sqlState(insert('tags', `'{1,2,3,4,5,6}'`))).toBe('23514');
    expect(await sqlState(insert('store', '3'))).toBe('23514');
    expect(await sqlState(insert('locale', `'de'`))).toBe('23514');
    await insert('status, due_at, closed_at, closed_reason', `3, NULL, now(), 1`);
    await insert('status, due_at', `2, NULL`);
    // A note is an admin's; a client id once per request.
    expect(await sqlState(client.query(`INSERT INTO support_messages (id, ticket_id, kind, body) VALUES (id_next(), $1, 2, 'note')`, [bare]))).toBe('23514');
    await client.query(`INSERT INTO support_messages (id, ticket_id, kind, body, author_admin) VALUES (id_next(), $1, 2, 'note', $2)`, [bare, adminId]);
    const clientId = randomUUID();
    await client.query(`INSERT INTO support_messages (id, ticket_id, body, client_id) VALUES (id_next(), $1, 'a', $2)`, [bare, clientId]);
    expect(await sqlState(client.query(`INSERT INTO support_messages (id, ticket_id, body, client_id) VALUES (id_next(), $1, 'b', $2)`, [bare, clientId]))).toBe('23505');
    // Tags: names unique in any case, one line.
    await client.query(`INSERT INTO support_tags (name) VALUES ('Refund')`);
    expect(await sqlState(client.query(`INSERT INTO support_tags (name) VALUES ('refund')`))).toBe('23505');
    expect(await sqlState(client.query(`INSERT INTO support_tags (name) VALUES (E'two\\nlines')`))).toBe('23514');
    expect(await sqlState(client.query(`INSERT INTO support_replies (id, title, body) VALUES (id_next(), 't', '{}')`))).toBe('23514');
  });

  it('keeps what people wrote out of the analytics role, and lets the app role write the new tables', async () => {
    if (!roles) return;
    const col = async (table: string, name: string) =>
      (await client.query<{ v: boolean }>(`SELECT has_column_privilege('app_ro', $1, $2, 'SELECT') AS v`, [table, name])).rows[0]!.v;
    for (const name of ['store', 'locale', 'due_at', 'first_response_at', 'closed_reason', 'rev', 'tags', 'status', 'category']) expect(await col('support_tickets', name), name).toBe(true);
    for (const name of ['subject', 'client_id']) expect(await col('support_tickets', name), name).toBe(false);
    expect(await col('support_messages', 'kind')).toBe(true);
    for (const name of ['body', 'client_id', 'attachments']) expect(await col('support_messages', name), name).toBe(false);
    expect(await col('support_tags', 'name')).toBe(true);
    expect((await client.query(`SELECT has_table_privilege('app_ro', 'support_replies', 'SELECT') AS v`)).rows[0]).toEqual({ v: false });
    for (const table of ['support_replies', 'support_tags']) {
      for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
        expect((await client.query(`SELECT has_table_privilege('app_rw', $1, $2) AS v`, [table, privilege])).rows[0], `${table} ${privilege}`).toEqual({ v: true });
      }
    }
  });

  it('sends one statement per query', async () => {
    const user = await person();
    const measured = async (fn: () => Promise<unknown>) => (await statementCounter.measure(fn)).tally.statements;
    const ticket = await ticketOf(user);
    expect(await measured(() => file(user))).toBe(1);
    expect(await measured(() => supportOwnTickets(pool, user, { beforeId: null, limit: 21 }))).toBe(1);
    expect(await measured(() => supportOwnMessages(pool, user, ticket, { beforeId: null, limit: 51 }))).toBe(1);
    expect(await measured(() => supportOwnReply(pool, { userId: user, ticketId: ticket, messageId: '1', body: 'x', clientId: null, hoursByCode: HOURS }).catch(() => null))).toBe(1);
    expect(await measured(() => supportCloseOwn(pool, user, ticket))).toBe(1);
    expect(await measured(() => adminTicketList(pool, { view: 'queue', adminId, limit: 21 }))).toBe(1);
    expect(await measured(() => adminTicketDetail(pool, ticket, { messages: 51, others: 5, history: 20 }))).toBe(1);
    expect(await measured(() => supportAutoClose(pool, 10))).toBe(1);
    expect(await measured(() => supportPurge(pool, 10))).toBe(1);
    expect(await measured(() => exportSupport(pool, user))).toBe(1);
  });

  it('files a request once per client id, up to the open cap, with its answer due by its category', async () => {
    const user = await person();
    const clientId = randomUUID();
    const first = await file(user, { clientId, category: 3, dueHours: 4 });
    expect(first.outcome).toBe('created');
    if (first.outcome !== 'created') return;
    const due = await value<number>(`SELECT round(extract(epoch FROM due_at - now()) / 3600)::integer AS v FROM support_tickets WHERE id = $1`, [first.ticket.id]);
    expect(due).toBe(4);
    expect(await value<string>(`SELECT store || ':' || locale AS v FROM support_tickets WHERE id = $1`, [first.ticket.id])).toBe('1:fa');
    // The same client id: the same request, nothing written.
    const again = await file(user, { clientId, body: 'Other text' });
    expect(again).toEqual({ outcome: 'existing', ticket: first.ticket });
    expect(await value<number>(`SELECT count(*)::integer AS v FROM support_messages WHERE ticket_id = $1`, [first.ticket.id])).toBe(1);
    await file(user);
    await file(user);
    expect(await file(user)).toEqual({ outcome: 'limit', open: 3 });
    // A closed one does not count.
    await supportCloseOwn(pool, user, first.ticket.id);
    expect((await file(user)).outcome).toBe('created');
  });

  it('files at most perDay in 24 hours, counting only the requests filed', async () => {
    const user = await person();
    const clientId = randomUUID();
    expect((await file(user, { clientId, perDay: 2 })).outcome).toBe('created');
    // A resend and a refusal at the open cap write nothing and count nothing.
    expect((await file(user, { clientId, perDay: 2 })).outcome).toBe('existing');
    expect((await file(user, { maxOpen: 1, perDay: 2 })).outcome).toBe('limit');
    expect((await file(user, { perDay: 2 })).outcome).toBe('created');
    const refused = await file(user, { perDay: 2 });
    expect(refused.outcome).toBe('daily');
    if (refused.outcome !== 'daily') return;
    expect(refused.retryAfterMs).toBeGreaterThan(86_000_000);
    expect(refused.retryAfterMs).toBeLessThanOrEqual(86_400_000);
    // Filed more than 24 hours ago: out of the window.
    const old = await person();
    await client.query(
      `INSERT INTO support_tickets (id, user_id, status, due_at, closed_at, closed_reason)
       SELECT id_floor(now() - interval '25 hours') + g, $1, 3, NULL, now(), 1 FROM generate_series(1, 2) g`,
      [old],
    );
    expect((await file(old, { perDay: 2 })).outcome).toBe('created');
  });

  it('pages the person’s requests and messages, clears the answer mark on the first page and never shows a note', async () => {
    const user = await person();
    const other = await person();
    const tickets = [await ticketOf(user), await ticketOf(user), await ticketOf(user)];
    await ticketOf(other);
    const page1 = await supportOwnTickets(pool, user, { beforeId: null, limit: 2 });
    expect(page1.items.map((t) => t.id)).toEqual([tickets[2], tickets[1]]);
    expect(page1.anyUnread).toBe(false);
    const page2 = await supportOwnTickets(pool, user, { beforeId: page1.items[1]!.id, limit: 2 });
    expect(page2.items.map((t) => t.id)).toEqual([tickets[0]]);
    expect(page2.anyUnread).toBeNull();

    const ticket = tickets[0]!;
    const reply = await adminTicketReply(pool, { ticketId: ticket, messageId: await nextId(), adminId, kind: 1, body: 'We fixed it.', close: false, rev: null, clientId: null });
    expect(reply.outcome).toBe('written');
    // The answer is on the oldest request, past the first page: the first page says so; another person's list does not.
    expect(await supportOwnTickets(pool, user, { beforeId: null, limit: 2 })).toMatchObject({ items: [{ unread: false }, { unread: false }], anyUnread: true });
    expect((await supportOwnTickets(pool, other, { beforeId: null, limit: 2 })).anyUnread).toBe(false);
    await adminTicketReply(pool, { ticketId: ticket, messageId: await nextId(), adminId, kind: 2, body: 'Refunded by hand.', close: false, rev: null, clientId: null });
    expect(await supportOwnMessages(pool, other, ticket, { beforeId: null, limit: 10 })).toBeNull();
    const firstPage = await supportOwnMessages(pool, user, ticket, { beforeId: null, limit: 1 });
    expect(firstPage?.ticket).toMatchObject({ status: 2, unread: true });
    expect(firstPage?.items.map((m) => [m.staff, m.body])).toEqual([[true, 'We fixed it.']]);
    expect(await value<boolean>(`SELECT unread_by_user AS v FROM support_tickets WHERE id = $1`, [ticket])).toBe(false);
    const older = await supportOwnMessages(pool, user, ticket, { beforeId: firstPage!.items[0]!.id, limit: 10 });
    expect(older?.ticket).toBeNull();
    expect(older?.items.map((m) => m.staff)).toEqual([false]);
    expect(JSON.stringify(await exportSupport(pool, user))).not.toContain('Refunded by hand.');
  });

  it('reopens a request the person writes on, refuses a closed one and replays a client id', async () => {
    const user = await person();
    const ticket = await ticketOf(user);
    await client.query(`UPDATE support_tickets SET category = 3 WHERE id = $1`, [ticket]);
    await adminTicketReply(pool, { ticketId: ticket, messageId: await nextId(), adminId, kind: 1, body: 'Answer', close: false, rev: null, clientId: null });
    const clientId = randomUUID();
    const sent = await supportOwnReply(pool, { userId: user, ticketId: ticket, messageId: await nextId(), body: 'Thanks, one more thing', clientId, hoursByCode: HOURS });
    expect(sent.outcome).toBe('sent');
    if (sent.outcome !== 'sent') return;
    expect(sent.ticket.status).toBe(1);
    // Due by the safety hours (4), not the default.
    expect(await value<number>(`SELECT round(extract(epoch FROM due_at - now()) / 3600)::integer AS v FROM support_tickets WHERE id = $1`, [ticket])).toBe(4);
    const replay = await supportOwnReply(pool, { userId: user, ticketId: ticket, messageId: await nextId(), body: 'again', clientId, hoursByCode: HOURS });
    expect(replay).toMatchObject({ outcome: 'replay', message: { id: sent.message.id } });
    expect((await supportCloseOwn(pool, user, ticket))?.closed).toBe(true);
    expect((await supportCloseOwn(pool, user, ticket))?.closed).toBe(false);
    expect(await value<number>(`SELECT closed_reason AS v FROM support_tickets WHERE id = $1`, [ticket])).toBe(2);
    expect((await supportOwnReply(pool, { userId: user, ticketId: ticket, messageId: await nextId(), body: 'x', clientId: null, hoursByCode: HOURS })).outcome).toBe('closed');
    expect((await supportOwnReply(pool, { userId: await person(), ticketId: ticket, messageId: await nextId(), body: 'x', clientId: null, hoursByCode: HOURS })).outcome).toBe('missing');
  });

  it('answers from the panel: assigns the replier, closes on a matching rev only, keeps notes off the request', async () => {
    const user = await person();
    const ticket = await ticketOf(user);
    const note = await adminTicketReply(pool, { ticketId: ticket, messageId: await nextId(), adminId, kind: 2, body: 'Checking', close: false, rev: null, clientId: null });
    expect(note).toMatchObject({ outcome: 'written', before: { status: 1, assignee: null }, after: { status: 1, assignee: null } });
    const rev = await value<number>(`SELECT rev AS v FROM support_tickets WHERE id = $1`, [ticket]);
    expect(rev).toBe(0);
    expect((await adminTicketReply(pool, { ticketId: ticket, messageId: await nextId(), adminId, kind: 1, body: 'Done', close: true, rev: 5, clientId: null })).outcome).toBe('changed');
    const closed = await adminTicketReply(pool, { ticketId: ticket, messageId: await nextId(), adminId, kind: 1, body: 'Done', close: true, rev: 0, clientId: null });
    expect(closed).toMatchObject({ outcome: 'written', after: { status: 3, assignee: adminId } });
    if (closed.outcome !== 'written') return;
    expect(closed.ticket).toMatchObject({ preview: 'Done', lastFromStaff: true, closedReason: 1, rev: 1 });
    expect((await adminTicketReply(pool, { ticketId: ticket, messageId: await nextId(), adminId, kind: 1, body: 'More', close: false, rev: null, clientId: null })).outcome).toBe('closed');
    // A note on a closed request, and on an erased account's.
    expect((await adminTicketReply(pool, { ticketId: ticket, messageId: await nextId(), adminId, kind: 2, body: 'Closed it', close: false, rev: null, clientId: null })).outcome).toBe('written');
    const gone = await person();
    const goneTicket = await ticketOf(gone);
    await client.query(`UPDATE users SET status = 8, deleted_at = now(), birth_date = NULL, gender = NULL, country = NULL WHERE id = $1`, [gone]);
    expect((await adminTicketReply(pool, { ticketId: goneTicket, messageId: await nextId(), adminId, kind: 1, body: 'x', close: false, rev: null, clientId: null })).outcome).toBe('purged');
    expect((await adminTicketReply(pool, { ticketId: goneTicket, messageId: await nextId(), adminId, kind: 2, body: 'x', close: false, rev: null, clientId: null })).outcome).toBe('written');
    const detail = await adminTicketDetail(pool, ticket, { messages: 51, others: 5, history: 20 });
    expect(detail?.messages.map((m) => [m.kind, m.body])).toEqual([[2, 'Closed it'], [1, 'Done'], [2, 'Checking'], [1, 'I paid but the plan does not show.']]);
    expect(detail?.firstResponseAtMs).toBeGreaterThan(0);
  });

  it('changes status, category, assignee and tags on a matching rev, and only when something differs', async () => {
    const user = await person();
    const ticket = await ticketOf(user);
    const base = { ticketId: ticket, status: null, category: null, assigneeGiven: false, assignee: null, tags: null, hoursByCode: HOURS };
    const tag = await adminSupportTagCreate(pool, 'VIP', 50);
    const off = await adminSupportTagCreate(pool, 'Old', 50);
    await adminSupportTagUpdate(pool, off!.id, { active: false });
    expect((await adminTicketUpdate(pool, { ...base, rev: 3, category: 5 })).outcome).toBe('changed');
    expect((await adminTicketUpdate(pool, { ...base, rev: 0, category: 2 })).outcome).toBe('unchanged');
    expect(await adminTicketUpdate(pool, { ...base, rev: 0, tags: [tag!.id, off!.id] })).toEqual({ outcome: 'bad_tags', tags: [off!.id] });
    expect((await adminTicketUpdate(pool, { ...base, rev: 0, assigneeGiven: true, assignee: 9_999 })).outcome).toBe('unknown_admin');
    const moved = await adminTicketUpdate(pool, { ...base, rev: 0, category: 3, assigneeGiven: true, assignee: adminId, tags: [tag!.id] });
    expect(moved).toMatchObject({ outcome: 'updated', ticket: { category: 3, assignee: { id: String(adminId) }, tags: [tag!.id], rev: 1 }, agentRoles: [] });
    // Closed by the team, then opened again: due by the category's hours.
    expect(await adminTicketUpdate(pool, { ...base, rev: 1, status: 3 })).toMatchObject({ outcome: 'updated', ticket: { status: 3, closedReason: 1 } });
    expect(await adminTicketUpdate(pool, { ...base, rev: 2, status: 1 })).toMatchObject({ outcome: 'updated', ticket: { status: 1 } });
    expect(await value<number>(`SELECT round(extract(epoch FROM due_at - now()) / 3600)::integer AS v FROM support_tickets WHERE id = $1`, [ticket])).toBe(4);
    // A tag turned off stays on a request that carries it.
    await adminSupportTagUpdate(pool, tag!.id, { active: false });
    expect((await adminTicketUpdate(pool, { ...base, rev: 3, category: 1 })).outcome).toBe('updated');
    // An erased account's request may be closed, never opened again.
    await client.query(`UPDATE users SET status = 8, deleted_at = now(), birth_date = NULL, gender = NULL, country = NULL WHERE id = $1`, [user]);
    expect((await adminTicketUpdate(pool, { ...base, rev: 4, status: 2 })).outcome).toBe('purged');
    expect((await adminTicketUpdate(pool, { ...base, rev: 4, status: 3 })).outcome).toBe('updated');
  });

  it('starts the quiet days of a request marked waiting from the change, so the sweep does not close it that night', async () => {
    const user = await person();
    const ticket = await ticketOf(user);
    // Nobody answered; the person wrote 8 days ago.
    await client.query(`UPDATE support_tickets SET last_message_at = now() - interval '8 days' WHERE id = $1`, [ticket]);
    const base = { ticketId: ticket, category: null, assigneeGiven: false, assignee: null, tags: null, hoursByCode: HOURS };
    expect(await adminTicketUpdate(pool, { ...base, rev: 0, status: 2 })).toMatchObject({ outcome: 'updated', ticket: { status: 2 } });
    expect(await value<boolean>(`SELECT last_message_at > now() - interval '1 minute' AS v FROM support_tickets WHERE id = $1`, [ticket])).toBe(true);
    expect((await supportAutoClose(pool, 100)).map((r) => r.id)).not.toContain(ticket);
    expect(await value<number>(`SELECT status AS v FROM support_tickets WHERE id = $1`, [ticket])).toBe(2);
    // A change that keeps it waiting leaves the clock alone.
    await client.query(`UPDATE support_tickets SET last_message_at = now() - interval '3 days' WHERE id = $1`, [ticket]);
    await adminTicketUpdate(pool, { ...base, rev: 1, status: null, category: 4 });
    expect(await value<boolean>(`SELECT last_message_at < now() - interval '2 days' AS v FROM support_tickets WHERE id = $1`, [ticket])).toBe(true);
  });

  it('keeps the team’s close when the person closes at the same moment, and an answer saved meanwhile unread', async () => {
    const user = await person();
    const ticket = await ticketOf(user);
    const other = new pg.Client({ connectionString: db.url });
    await other.connect();
    try {
      // The team closes it and holds the row; the person's close waits for it.
      await other.query('BEGIN');
      await other.query(`UPDATE support_tickets SET status = 3, due_at = NULL, closed_at = now(), closed_reason = 1, rev = rev + 1 WHERE id = $1`, [ticket]);
      const closing = supportCloseOwn(pool, user, ticket);
      await lockWaits(1);
      await other.query('COMMIT');
      const closed = await closing;
      expect(closed).toMatchObject({ closed: false, ticket: { status: 3 } });
      expect((await client.query(`SELECT closed_reason, rev FROM support_tickets WHERE id = $1`, [ticket])).rows[0]).toEqual({ closed_reason: 1, rev: 1 });

      // An unread answer, then a second one saved while the person's first page waits for the row.
      const second = await ticketOf(user);
      await adminTicketReply(pool, { ticketId: second, messageId: await nextId(), adminId, kind: 1, body: 'First answer', close: false, rev: null, clientId: null });
      await other.query('BEGIN');
      await other.query(`UPDATE support_tickets SET unread_by_user = true, last_message_at = now(), rev = rev + 1 WHERE id = $1`, [second]);
      await other.query(`INSERT INTO support_messages (id, ticket_id, author_admin, body) VALUES (id_next(), $1, $2, 'Second answer')`, [second, adminId]);
      const reading = supportOwnMessages(pool, user, second, { beforeId: null, limit: 10 });
      await lockWaits(1);
      await other.query('COMMIT');
      const page = await reading;
      expect(page?.items.map((m) => m.body)).not.toContain('Second answer');
      expect(await value<boolean>(`SELECT unread_by_user AS v FROM support_tickets WHERE id = $1`, [second])).toBe(true);
      // The next read shows it and marks it seen.
      expect((await supportOwnMessages(pool, user, second, { beforeId: null, limit: 10 }))?.items[0]?.body).toBe('Second answer');
      expect(await value<boolean>(`SELECT unread_by_user AS v FROM support_tickets WHERE id = $1`, [second])).toBe(false);
    } finally {
      await other.query('ROLLBACK').catch(() => undefined);
      await other.end();
    }
  });

  it('pages each inbox view in its index order without repeats', async () => {
    await client.query(`DELETE FROM support_tickets`);
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) ids.push(await ticketOf(await person()));
    // Due times one hour apart, newest first in creation: the queue reads them most urgent first.
    for (const [n, ticket] of ids.entries()) await client.query(`UPDATE support_tickets SET due_at = now() + make_interval(hours => $2) WHERE id = $1`, [ticket, 10 - n]);
    const walk = async (view: 'queue' | 'unassigned' | 'mine' | 'waiting' | 'closed') => {
      const seen: string[] = [];
      let cursor: { at: string; id: string } | null = null;
      for (;;) {
        const rows: { ticket: { id: string }; key: string }[] = await adminTicketList(pool, { view, adminId, cursor, limit: 2 });
        seen.push(...rows.map((r) => r.ticket.id));
        if (rows.length < 2) return seen;
        cursor = { at: rows.at(-1)!.key, id: rows.at(-1)!.ticket.id };
      }
    };
    expect(await walk('queue')).toEqual([...ids].reverse());
    await client.query(`UPDATE support_tickets SET assigned_to = $2 WHERE id = $1`, [ids[0], adminId]);
    expect(await walk('unassigned')).toEqual([...ids].reverse().filter((id) => id !== ids[0]));
    expect(await walk('mine')).toEqual([ids[0]]);
    await client.query(`UPDATE support_tickets SET status = 2, due_at = NULL, last_message_at = now() - make_interval(mins => $2) WHERE id = $1`, [ids[1], 1]);
    await client.query(`UPDATE support_tickets SET status = 2, due_at = NULL, last_message_at = now() - make_interval(mins => $2) WHERE id = $1`, [ids[2], 2]);
    expect(await walk('waiting')).toEqual([ids[1], ids[2]]);
    await client.query(`UPDATE support_tickets SET status = 3, due_at = NULL, closed_at = now(), closed_reason = 1 WHERE id = ANY($1::bigint[])`, [[ids[3], ids[4]]]);
    expect((await walk('closed')).sort()).toEqual([ids[3], ids[4]].sort());
    expect((await adminTicketList(pool, { view: 'queue', adminId, category: 3, limit: 10 })).length).toBe(0);
  });

  it('serves every inbox view and filter from an index, the tag filter from the tags index', async () => {
    await client.query(`DELETE FROM support_tickets`);
    const user = await person();
    const tag = (await adminSupportTagCreate(pool, 'Plan check', 50))!.id;
    // A closed backlog without tags, open, assigned and waiting requests, and three tagged ones.
    await client.query(
      `INSERT INTO support_tickets (id, user_id, status, category, due_at, closed_at, closed_reason, last_message_at)
       SELECT id_next(), $1, 3, 1 + g % 7, NULL, now() - make_interval(mins => g), 1, now() - make_interval(mins => g) FROM generate_series(1, 4000) g`,
      [user],
    );
    await client.query(`INSERT INTO support_tickets (id, user_id, status, category, due_at) SELECT id_next(), $1, 1, 1 + g % 7, now() + make_interval(mins => g) FROM generate_series(1, 300) g`, [user]);
    await client.query(`UPDATE support_tickets SET assigned_to = $1 WHERE id IN (SELECT id FROM support_tickets WHERE status = 1 ORDER BY id LIMIT 100)`, [adminId]);
    await client.query(`INSERT INTO support_tickets (id, user_id, status, category, due_at, last_message_at) SELECT id_next(), $1, 2, 1 + g % 7, NULL, now() - make_interval(mins => g) FROM generate_series(1, 300) g`, [user]);
    await client.query(`UPDATE support_tickets SET tags = ARRAY[$1]::smallint[] WHERE id IN (SELECT id FROM support_tickets WHERE status = 3 ORDER BY id LIMIT 3)`, [tag]);
    await client.query('ANALYZE support_tickets');
    const plan = async (options: Omit<AdminTicketListOptions, 'adminId' | 'limit'>): Promise<string> => {
      await client.query('BEGIN');
      try {
        await client.query('SET LOCAL enable_seqscan = off');
        const query = adminTicketListStatement({ ...options, adminId, limit: 21 }).toQuery();
        const { rows } = await client.query<{ 'QUERY PLAN': string }>(`EXPLAIN ${query.text}`, query.values);
        return rows.map((r) => r['QUERY PLAN']).join('\n');
      } finally {
        await client.query('ROLLBACK');
      }
    };
    const viewIndex = { queue: 'support_tickets_queue_idx', unassigned: 'support_tickets_unassigned_idx', mine: 'support_tickets_assignee_idx', waiting: 'support_tickets_waiting_idx', closed: 'support_tickets_closed_idx' } as const;
    for (const [view, index] of Object.entries(viewIndex) as [keyof typeof viewIndex, string][]) {
      expect(await plan({ view }), view).toContain(index);
      // A category narrows one of the open views' own indexes (which one the planner takes depends on the sizes).
      if (view !== 'closed') expect(await plan({ view, category: 2 }), `${view} + category`).not.toMatch(/Seq Scan on support_tickets/);
      expect(await plan({ view, tag }), `${view} + tag`).toContain('support_tickets_tags_idx');
    }
    // A tag nobody carries reads nothing of the closed backlog.
    const missing = await plan({ view: 'closed', tag: 32_000 });
    expect(missing).toContain('support_tickets_tags_idx');
    expect(missing).not.toContain('support_tickets_closed_idx');
  });

  it('fills rows written before 0041: open ones due from their last message by category, closed ones closed by the team', async () => {
    const older = await createTempDatabase();
    const folder = await mkdtemp(join(tmpdir(), 'mig-0040-'));
    const silent = { info: () => undefined, warn: () => undefined };
    const other = new pg.Client({ connectionString: older.url });
    try {
      for (const name of await readdir(MIGRATIONS)) if (name.endsWith('.sql') && name < '0041') await copyFile(join(MIGRATIONS, name), join(folder, name));
      await other.connect();
      await other.query('CREATE EXTENSION IF NOT EXISTS postgis');
      await runMigrations({ connectionString: older.url, directory: folder, log: silent });
      const user = (await other.query<{ id: string }>(`INSERT INTO users (id, birth_date, status, gender, onboarding_step, country) VALUES (id_next(), '1994-02-03', 3, 1, 50, 'TR') RETURNING id::text`)).rows[0]!.id;
      const insert = async (status: number, category: number, daysAgo: number) =>
        (
          await other.query<{ id: string }>(
            `INSERT INTO support_tickets (id, user_id, status, category, last_message_at, closed_at)
             VALUES (id_next(), $1, $2::smallint, $3::smallint, now() - make_interval(days => $4::integer), CASE WHEN $2::smallint = 3 THEN now() END) RETURNING id::text`,
            [user, status, category, daysAgo],
          )
        ).rows[0]!.id;
      const safety = await insert(1, 3, 5);
      const billing = await insert(1, 2, 5);
      const waiting = await insert(2, 15, 1);
      const closed = await insert(3, 15, 9);
      await runMigrations({ connectionString: older.url, directory: MIGRATIONS, log: silent });
      const rows = new Map(
        (
          await other.query<{ id: string; overdue_h: number | null; closed_reason: number | null; category: number }>(
            `SELECT id::text, round(extract(epoch FROM due_at - last_message_at) / 3600)::integer AS overdue_h, closed_reason, category FROM support_tickets`,
          )
        ).rows.map((r) => [r.id, r]),
      );
      // Due 4 and 24 hours after the last message: long past, so at the top of the queue.
      expect(rows.get(safety)).toMatchObject({ overdue_h: 4, closed_reason: null, category: 3 });
      expect(rows.get(billing)).toMatchObject({ overdue_h: 24, closed_reason: null, category: 2 });
      expect(rows.get(waiting)).toMatchObject({ overdue_h: null, closed_reason: null, category: 7 });
      expect(rows.get(closed)).toMatchObject({ overdue_h: null, closed_reason: 1, category: 7 });
      // A bare insert afterwards owes its answer in 24 hours.
      const bare = (await other.query<{ h: number }>(`INSERT INTO support_tickets (id, user_id) VALUES (id_next(), $1) RETURNING round(extract(epoch FROM due_at - now()) / 3600)::integer AS h`, [user])).rows[0]!.h;
      expect(bare).toBe(24);
      expect((await other.query(`SELECT column_default FROM information_schema.columns WHERE table_name = 'support_tickets' AND column_name = 'closed_reason'`)).rows[0]).toEqual({ column_default: null });
    } finally {
      await other.end().catch(() => undefined);
      await older.drop();
      await rm(folder, { recursive: true, force: true });
    }
  }, 120_000);

  it('sweeps: closes waiting requests after the quiet days, closes erased accounts’ requests, deletes closed ones after retention but under a legal hold', async () => {
    await client.query(`DELETE FROM support_tickets`);
    await client.query(`UPDATE public.app_config SET value = '{"default_hours": 24, "category_hours": {}, "auto_close_days": 7, "max_open": 3}' WHERE key = 'support.settings'`);
    await client.query(`UPDATE public.app_config SET value = '30' WHERE key = 'retention.support_closed_days'`);
    const user = await person();
    const quiet = await ticketOf(user);
    const recent = await ticketOf(user);
    await client.query(`UPDATE support_tickets SET status = 2, due_at = NULL, last_message_at = now() - interval '8 days' WHERE id = $1`, [quiet]);
    await client.query(`UPDATE support_tickets SET status = 2, due_at = NULL, last_message_at = now() - interval '6 days' WHERE id = $1`, [recent]);
    expect(await supportAutoClose(pool, 10)).toEqual([{ id: quiet, userId: user }]);
    expect(await value<number>(`SELECT closed_reason AS v FROM support_tickets WHERE id = $1`, [quiet])).toBe(3);

    const gone = await person();
    const goneTicket = await ticketOf(gone);
    await client.query(`UPDATE users SET status = 8, deleted_at = now(), birth_date = NULL, gender = NULL, country = NULL WHERE id = $1`, [gone]);
    expect(await supportClosePurged(pool, 10)).toEqual([goneTicket]);
    expect(await value<number>(`SELECT closed_reason AS v FROM support_tickets WHERE id = $1`, [goneTicket])).toBe(4);

    const held = await person();
    const heldTicket = await ticketOf(held);
    await client.query(`UPDATE support_tickets SET status = 3, due_at = NULL, closed_at = now() - interval '31 days', closed_reason = 1 WHERE id = ANY($1::bigint[])`, [[quiet, heldTicket]]);
    await client.query(`INSERT INTO legal_holds (id, user_id, kind) VALUES (id_next(), $1, 2)`, [held]);
    expect(await supportPurge(pool, 10)).toEqual([quiet]);
    expect(await value<number>(`SELECT count(*)::integer AS v FROM support_messages WHERE ticket_id = $1`, [quiet])).toBe(0);
    // The held person's closed request stays past its retention, and goes once the hold is released.
    expect(await value<number>(`SELECT count(*)::integer AS v FROM support_tickets WHERE id = $1`, [heldTicket])).toBe(1);
    await client.query(`UPDATE legal_holds SET released_at = now() WHERE user_id = $1`, [held]);
    expect(await supportPurge(pool, 10)).toEqual([heldTicket]);
  });

  it('keeps saved replies at their cap and writes an edit only when it differs', async () => {
    const one = await adminSupportReplyCreate(pool, { id: await nextId(), adminId, title: 'Refund', category: 2, sort: 0, body: { fa: 'سلام {name}' }, max: 2 });
    expect(one).toMatchObject({ title: 'Refund', category: 2, body: { fa: 'سلام {name}' }, updatedBy: { id: String(adminId) } });
    await adminSupportReplyCreate(pool, { id: await nextId(), adminId, title: 'Two', category: null, sort: 1, body: { en: 'Hi' }, max: 2 });
    expect(await adminSupportReplyCreate(pool, { id: await nextId(), adminId, title: 'Three', category: null, sort: 1, body: { en: 'Hi' }, max: 2 })).toBeNull();
    expect((await adminSupportReplyUpdate(pool, { id: one!.id, adminId, title: 'Refund' }))?.after).toBeNull();
    const changed = await adminSupportReplyUpdate(pool, { id: one!.id, adminId, category: null, body: { fa: 'سلام {name}', en: 'Hello {name}' } });
    expect(changed?.after).toMatchObject({ category: null, body: { en: 'Hello {name}' } });
    expect(await adminSupportReplyUpdate(pool, { id: '1', adminId, title: 'x' })).toBeNull();
  });
});
