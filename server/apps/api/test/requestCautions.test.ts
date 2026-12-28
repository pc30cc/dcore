import { randomUUID } from 'node:crypto';
import { conversationBodySchema, messageRequestsPageSchema, messagesPageSchema, realtimePayloads, sentRequestBodySchema, type Message, type MessageRequestItem } from '@app/shared';
import { FakeRealtimePublisher } from '@app/shared/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, json, migratedDatabase, row, rows, seedUser, setAppConfig, startHarness, statements, type Harness, type SeededUser, type TestDatabase } from './accountSupport.js';
import { eventsOf } from './chatSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * A message request's `caution` end to end: the body screened at send time
 * without a question (a banned term of the messages scope of severity 1 or
 * 2: flags 1 and 128; a risky pattern: 1; severity 3 refused), the flags
 * stored with the request, the caution in the recipient's inbox and
 * `request` event (never in the sender's sent box), and the first message of
 * an accept written with the same flags: its caution in the accept's answer,
 * both `message` events and the history page of both members. A request
 * stored before its flags were kept (flags 0) gets its caution from its
 * body's patterns, at no statement more.
 */

describe.skipIf(!hasInfrastructure)('message request cautions (PostgreSQL, Valkey)', () => {
  let db: TestDatabase;
  let h: Harness;
  const realtime = new FakeRealtimePublisher();

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startHarness(db, {}, { realtime, jobs: new MemoryJobProducer() });
    // Severity 2 (let through), 1 (asked in a conversation, never here) and 3 (refused), for messages.
    await h.db.sql.query(`INSERT INTO banned_terms (match_kind, severity, scope, term) VALUES (2, 2, 8, 'harshword'), (2, 1, 8, 'doubtword'), (2, 3, 8, 'refuseword')`);
    await setAppConfig(h, 'chat.max_body_chars', 2_000);
  }, 90_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  const CASES: [body: string, flags: number, caution: Message['caution'] | null][] = [
    ['send me usdt please', 1, 'money'],
    ['my wallet is at example.com', 1, 'money'],
    ['see example.com', 1, 'link'],
    ['call 0912 345 6789', 1, 'contact'],
    ['x@gmail.com', 1, 'contact'],
    ['you harshword', 1 | 128, 'harsh'],
    ['a doubtword here', 1 | 128, 'harsh'],
    ['you harshword, send usdt', 1 | 128, 'harsh'],
    ['Coffee at six?', 0, null],
  ];

  async function request(from: SeededUser, to: SeededUser, body: string) {
    const sent = await call(h, '/v1/message-requests', { method: 'POST', token: from.token, body: { to: to.publicUid, body, clientId: randomUUID() } });
    expect(sent.statusCode, sent.body).toBe(201);
    return sentRequestBodySchema.parse(sent.json()).request;
  }

  async function box(user: SeededUser, which: 'inbox' | 'sent', pg?: number): Promise<MessageRequestItem[]> {
    const page = await call(h, `/v1/message-requests?box=${which}`, { token: user.token });
    expect(page.statusCode, page.body).toBe(200);
    if (pg !== undefined) expect(statements(page)).toBe(pg);
    return messageRequestsPageSchema.parse(page.json()).items;
  }

  function expectCaution(value: { caution?: Message['caution'] } | undefined, caution: Message['caution'] | null, label: string): void {
    expect(value, label).toBeDefined();
    if (caution === null) expect(value, label).not.toHaveProperty('caution');
    else expect(value?.caution, label).toBe(caution);
  }

  async function storedFlags(requestId: string): Promise<number> {
    return (await row<{ flags: number }>(db, `SELECT flags FROM message_requests WHERE id = $1`, [requestId])).flags;
  }

  it('stores the flags of each body and gives the recipient its caution in the inbox and the event, never the sender', async () => {
    const me = await seedUser(h, { name: 'Mina' });
    const sent: { id: string; sender: SeededUser }[] = [];
    for (const [i, [body]] of CASES.entries()) {
      const sender = await seedUser(h, { name: `Sender${i}` });
      sent.push({ id: (await request(sender, me, body)).id, sender });
    }
    const inbox = await box(me, 'inbox');
    for (const [i, [body, flags, caution]] of CASES.entries()) {
      const { id, sender } = sent[i]!;
      expect(await storedFlags(id), body).toBe(flags);
      const item = inbox.find((r) => r.id === id);
      expectCaution(item, caution, `inbox: ${body}`);
      expect(item?.body).toBe(body);
      const event = eventsOf(realtime, me.publicUid, 'request').find((e) => e.id === id);
      expect(event, `event: ${body}`).toBeDefined();
      expectCaution(realtimePayloads.request.parse(event!.d).request, caution, `event: ${body}`);
      // The sender's own box: the body as sent, no caution.
      const mine = (await box(sender, 'sent')).find((r) => r.id === id);
      expect(mine, `sent: ${body}`).toBeDefined();
      expect(mine, `sent: ${body}`).not.toHaveProperty('caution');
    }
  });

  it('gives a request stored before its flags were kept (flags 0) the caution of its body’s patterns, at no statement more', async () => {
    const me = await seedUser(h, { name: 'Parisa' });
    const old: [body: string, caution: Message['caution'] | null][] = [
      ['see example.com', 'link'],
      ['call 0912 345 6789', 'contact'],
      ['send me usdt please', 'money'],
      // A banned term is not looked for (its matcher ran at the send only).
      ['you harshword', null],
      ['Coffee at six?', null],
    ];
    const ids: string[] = [];
    for (const [i, [body]] of old.entries()) ids.push((await request(await seedUser(h, { name: `Older${i}` }), me, body)).id);
    // The same page read before (the account view then cached): the statements it takes.
    await box(me, 'inbox');
    const before = await call(h, '/v1/message-requests?box=inbox', { token: me.token });
    expect(before.statusCode).toBe(200);
    await db.sql.query(`UPDATE message_requests SET flags = 0 WHERE id = ANY ($1::bigint[])`, [ids]);
    const inbox = await box(me, 'inbox', statements(before));
    for (const [i, [body, caution]] of old.entries()) expectCaution(inbox.find((r) => r.id === ids[i]), caution, `flags 0: ${body}`);
  });

  it('lets a hundred requests through in a day, then none until tomorrow', async () => {
    const from = await seedUser(h, { name: 'Many' });
    const [last, over] = [await seedUser(h, { name: 'Last' }), await seedUser(h, { name: 'Over' })];
    await h.redis.set(h.app.keys.quota('dmcap', from.id, new Date().toISOString().slice(0, 10).replaceAll('-', '')), '99', 'EX', 3_600);
    await request(from, last, 'Coffee at six?');
    const refused = await call(h, '/v1/message-requests', { method: 'POST', token: from.token, body: { to: over.publicUid, body: 'Coffee at six?', clientId: randomUUID() } });
    expect(refused.statusCode).toBe(429);
    expect(json(refused)['code']).toBe('rate_limited');
  });

  it('refuses a body with a term of severity 3 and stores nothing', async () => {
    const me = await seedUser(h, { name: 'Nora' });
    const sender = await seedUser(h, { name: 'Omid' });
    const refused = await call(h, '/v1/message-requests', { method: 'POST', token: sender.token, body: { to: me.publicUid, body: 'a refuseword here', clientId: randomUUID() } });
    expect(refused.statusCode).toBe(422);
    expect(json(refused)).toMatchObject({ code: 'message_refused' });
    expect(await rows(db, `SELECT 1 FROM message_requests WHERE from_id = $1`, [sender.id])).toEqual([]);
    expect(eventsOf(realtime, me.publicUid, 'request')).toEqual([]);
  });

  it('writes the first message of an accept with the request flags, and serves its caution everywhere', async () => {
    for (const [i, [body, flags, caution]] of CASES.entries()) {
      const me = await seedUser(h, { name: `Accepter${i}` });
      const sender = await seedUser(h, { name: `Asker${i}` });
      const sent = await request(sender, me, body);
      const accepted = await call(h, `/v1/message-requests/${sent.id}/accept`, { method: 'POST', token: me.token });
      expect(accepted.statusCode, accepted.body).toBe(201);
      const conversation = conversationBodySchema.parse(accepted.json()).conversation;
      const first = conversation.lastMessage;
      expect(first, body).toMatchObject({ body, kind: 'text', senderId: sender.publicUid });
      expectCaution(first ?? undefined, caution, `answer: ${body}`);
      expect((await row<{ flags: number }>(db, `SELECT flags FROM messages WHERE match_id = $1 AND id = $2`, [conversation.id, first!.id])).flags, body).toBe(flags);
      for (const user of [me, sender]) {
        const event = eventsOf(realtime, user.publicUid, 'message').find((e) => e.id === first!.id);
        expectCaution(event?.d as Message | undefined, caution, `event: ${body}`);
        const history = messagesPageSchema.parse((await call(h, `/v1/conversations/${conversation.id}/messages`, { token: user.token })).json());
        expectCaution(
          history.items.find((m) => m.id === first!.id),
          caution,
          `history: ${body}`,
        );
      }
    }
  });
});
