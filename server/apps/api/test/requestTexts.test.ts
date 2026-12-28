import { randomUUID } from 'node:crypto';
import { conversationBodySchema, messageRequestsPageSchema, messagesPageSchema, peerPresenceSchema, REQUEST_TEXTS_MAX, sentRequestBodySchema } from '@app/shared';
import { FakeRealtimePublisher } from '@app/shared/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, json, migratedDatabase, row, seedUser, startHarness, type Harness, type SeededUser, type TestDatabase } from './accountSupport.js';
import { eventsOf } from './chatSupport.js';
import { hasInfrastructure } from './support.js';

/** More than one text in a message request, and what its two sides see of when the other was last here. */

describe.skipIf(!hasInfrastructure)('the texts of a message request (PostgreSQL, Valkey)', () => {
  let db: TestDatabase;
  let h: Harness;
  const realtime = new FakeRealtimePublisher();
  const jobs = new MemoryJobProducer();

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startHarness(db, {}, { realtime, jobs });
  }, 90_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  const fund = (user: SeededUser, balance: number) =>
    h.db.sql.query(`INSERT INTO wallet_balances (user_id, item, store, balance) VALUES ($1, 4, 0, $2) ON CONFLICT (user_id, item, store) DO UPDATE SET balance = $2`, [user.id, balance]);
  const balance = async (user: SeededUser) => (await row<{ balance: number }>(db, `SELECT balance FROM wallet_balances WHERE user_id = $1 AND item = 4`, [user.id])).balance;

  async function start(from: SeededUser, to: SeededUser, body: string) {
    const sent = await call(h, '/v1/message-requests', { method: 'POST', token: from.token, body: { to: to.publicUid, body, clientId: randomUUID() } });
    expect(sent.statusCode, sent.body).toBe(201);
    return sentRequestBodySchema.parse(sent.json()).request;
  }
  const add = (from: SeededUser, id: string, body: string, clientId = randomUUID()) =>
    call(h, `/v1/message-requests/${id}/messages`, { method: 'POST', token: from.token, body: { body, clientId } });
  const box = async (user: SeededUser, which: 'inbox' | 'sent') =>
    messageRequestsPageSchema.parse((await call(h, `/v1/message-requests?box=${which}`, { token: user.token })).json()).items;

  it('adds texts, each paid for, told and shown to both sides, and makes messages of them all', async () => {
    const a = await seedUser(h, { name: 'Ava' });
    const b = await seedUser(h, { name: 'Ben' });
    await fund(a, 5);
    const request = await start(a, b, 'Hi');
    const before = await balance(a);
    const clientId = randomUUID();
    const second = await add(a, request.id, 'How are you?', clientId);
    expect(second.statusCode, second.body).toBe(201);
    expect(sentRequestBodySchema.parse(second.json()).request).toMatchObject({ id: request.id, body: 'Hi', texts: [{ body: 'How are you?' }], status: 'pending' });
    // The same client id again: the same answer, nothing more is written or paid.
    expect((await add(a, request.id, 'How are you?', clientId)).statusCode).toBe(200);
    expect((await add(a, request.id, 'see example.com')).statusCode).toBe(201);
    expect(await balance(a)).toBe(before - 2);

    const [got] = await box(b, 'inbox');
    expect(got).toMatchObject({ id: request.id, body: 'Hi', texts: [{ body: 'How are you?' }, { body: 'see example.com', caution: 'link' }] });
    const [mine] = await box(a, 'sent');
    expect(mine!.texts!.map((t) => [t.body, t.caution])).toEqual([['How are you?', undefined], ['see example.com', undefined]]);
    expect(eventsOf(realtime, b.publicUid, 'request').at(-1)?.d).toMatchObject({ request: { id: request.id, texts: [{ body: 'How are you?' }, { body: 'see example.com' }] } });
    expect(jobs.jobs.filter((j) => j.data['type'] === 'request' && j.data['requestId'] === request.id)).toHaveLength(3);

    const accepted = await call(h, `/v1/message-requests/${request.id}/accept`, { method: 'POST', token: b.token });
    expect(accepted.statusCode, accepted.body).toBe(201);
    const conversation = conversationBodySchema.parse(accepted.json()).conversation;
    expect(conversation).toMatchObject({ unread: 0, lastMessage: { body: 'see example.com' } });
    const page = messagesPageSchema.parse((await call(h, `/v1/conversations/${conversation.id}/messages`, { token: a.token })).json());
    expect(page.items.map((m) => m.body).sort()).toEqual(['Hi', 'How are you?', 'see example.com']);
    expect(page.items.find((m) => m.body === 'see example.com')?.caution).toBe('link');
    expect(eventsOf(realtime, a.publicUid, 'message').slice(-3).map((e) => (e.d as { body: string }).body)).toEqual(['Hi', 'How are you?', 'see example.com']);
    // Accepted: the conversation is the place now.
    expect(json(await add(a, request.id, 'late'))['code']).toBe('already_matched');
  });

  it('asks for a purchase when nothing is left, stops at the most, and is only the sender’s to add to', async () => {
    const a = await seedUser(h, { name: 'Ava' });
    const b = await seedUser(h, { name: 'Ben' });
    const request = await start(a, b, 'Hi');
    await fund(a, 0);
    const broke = await add(a, request.id, 'again');
    expect(broke.statusCode).toBe(429);
    expect(json(broke)).toMatchObject({ code: 'quota_exceeded', feature: 'dm', canBuy: true });
    await fund(a, 50);
    expect((await add(b, request.id, 'not mine')).statusCode).toBe(404);
    for (let i = 0; i < REQUEST_TEXTS_MAX; i += 1) expect((await add(a, request.id, `text ${i}`)).statusCode).toBe(201);
    const left = await balance(a);
    expect(json(await add(a, request.id, 'one too many'))['code']).toBe('limit_reached');
    expect(await balance(a)).toBe(left);
  });

  it('never tells of a decline, and takes nothing for a text nobody is shown', async () => {
    const a = await seedUser(h, { name: 'Ava' });
    const b = await seedUser(h, { name: 'Ben' });
    await fund(a, 5);
    const request = await start(a, b, 'Hi');
    expect((await call(h, `/v1/message-requests/${request.id}/decline`, { method: 'POST', token: b.token })).statusCode).toBe(204);
    const told = eventsOf(realtime, b.publicUid, 'request').length;
    const left = await balance(a);
    const more = await add(a, request.id, 'Still there?');
    expect(more.statusCode, more.body).toBe(201);
    expect(await balance(a)).toBe(left);
    expect(eventsOf(realtime, b.publicUid, 'request')).toHaveLength(told);
    expect(await box(b, 'inbox')).toHaveLength(0);
    expect((await box(a, 'sent'))[0]).toMatchObject({ status: 'pending', texts: [{ body: 'Still there?' }] });
  });

  it('writes and charges a text once, however late or twice at once it is sent again', async () => {
    const a = await seedUser(h, { name: 'Ava' });
    const b = await seedUser(h, { name: 'Ben' });
    await fund(a, 50);
    const first = randomUUID();
    const sent = await call(h, '/v1/message-requests', { method: 'POST', token: a.token, body: { to: b.publicUid, body: 'Hi', clientId: first } });
    const { request } = sentRequestBodySchema.parse(sent.json());
    // Past the free ones, so every new text is paid for.
    for (let i = 0; i < 5; i += 1) expect((await add(a, request.id, `text ${i}`)).statusCode).toBe(201);
    const before = await balance(a);
    const clientId = randomUUID();
    const twice = await Promise.all([add(a, request.id, 'again', clientId), add(a, request.id, 'again', clientId)]);
    expect(twice.every((r) => r.statusCode === 200 || r.statusCode === 201)).toBe(true);
    expect(await balance(a)).toBe(before - 1);
    // The retry records ran out: the text is still known, and so is the request's own.
    const records = (await h.app.redis.keys('*')).filter((k) => k.includes(clientId) || k.includes(first));
    expect(records.length).toBeGreaterThan(0);
    await h.app.redis.del(...records);
    const told = eventsOf(realtime, b.publicUid, 'request').length;
    expect((await add(a, request.id, 'again', clientId)).statusCode).toBe(200);
    expect((await add(a, request.id, 'Hi', first)).statusCode).toBe(200);
    expect(await balance(a)).toBe(before - 1);
    expect(eventsOf(realtime, b.publicUid, 'request')).toHaveLength(told);
    const [mine] = await box(a, 'sent');
    expect(mine!.texts!.map((t) => t.body)).toEqual(['text 0', 'text 1', 'text 2', 'text 3', 'text 4', 'again']);
    // Accepted meanwhile: the same text is answered as written, not turned away to be sent again.
    expect((await call(h, `/v1/message-requests/${request.id}/accept`, { method: 'POST', token: b.token })).statusCode).toBe(201);
    await h.app.redis.del(...(await h.app.redis.keys('*')).filter((k) => k.includes(clientId)));
    const late = await add(a, request.id, 'again', clientId);
    expect(late.statusCode).toBe(200);
    expect(sentRequestBodySchema.parse(late.json()).request.status).toBe('accepted');
    // And the request's own text, sent again as it was first: not turned away as matched.
    await h.app.redis.del(...(await h.app.redis.keys('*')).filter((k) => k.includes(first)));
    const again = await call(h, '/v1/message-requests', { method: 'POST', token: a.token, body: { to: b.publicUid, body: 'Hi', clientId: first } });
    expect(again.statusCode, again.body).toBe(200);
    expect(sentRequestBodySchema.parse(again.json()).request).toMatchObject({ id: request.id, status: 'accepted' });
    expect(await balance(a)).toBe(before - 1);
  });

  it('takes no more texts once the two matched another way, or that match ended', async () => {
    const a = await seedUser(h, { name: 'Ava' });
    const b = await seedUser(h, { name: 'Ben' });
    await fund(a, 5);
    const request = await start(a, b, 'Hi');
    const [lo, hi] = BigInt(a.id) < BigInt(b.id) ? [a.id, b.id] : [b.id, a.id];
    await h.db.sql.query(`INSERT INTO matches (id, user_lo, user_hi, state, source) VALUES ($1, $2, $3, 1, 1)`, [request.id, lo, hi]);
    const left = await balance(a);
    expect(json(await add(a, request.id, 'here?'))['code']).toBe('already_matched');
    await h.db.sql.query(`UPDATE matches SET state = 2, ended_at = now(), ended_by = 2 WHERE id = $1`, [request.id]);
    expect((await add(a, request.id, 'here?')).statusCode).toBe(404);
    expect(await balance(a)).toBe(left);
    expect((await box(b, 'inbox'))[0]!.texts).toBeUndefined();
  });

  it('answers a retry of a request taken back meanwhile with what it is, and sends no other', async () => {
    const a = await seedUser(h, { name: 'Ava' });
    const b = await seedUser(h, { name: 'Ben' });
    const clientId = randomUUID();
    const post = () => call(h, '/v1/message-requests', { method: 'POST', token: a.token, body: { to: b.publicUid, body: 'Hi', clientId } });
    const { request } = sentRequestBodySchema.parse((await post()).json());
    expect((await call(h, `/v1/message-requests/${request.id}`, { method: 'DELETE', token: a.token })).statusCode).toBe(204);
    await h.app.redis.del(...(await h.app.redis.keys('*')).filter((k) => k.includes(clientId)));
    expect(sentRequestBodySchema.parse((await post()).json()).request).toMatchObject({ id: request.id, status: 'withdrawn' });
    expect(await box(b, 'inbox')).toHaveLength(0);
  });

  it('shows no presence on a request that is over', async () => {
    const a = await seedUser(h, { name: 'Ava' });
    const b = await seedUser(h, { name: 'Ben' });
    const request = await start(a, b, 'Hi');
    await box(b, 'inbox');
    expect((await box(a, 'sent'))[0]!.peer.lastSeenAt).toBeDefined();
    expect((await call(h, `/v1/message-requests/${request.id}/accept`, { method: 'POST', token: b.token })).statusCode).toBe(201);
    const [over] = await box(a, 'sent');
    expect(over).toMatchObject({ status: 'accepted' });
    expect(over!.peer.lastSeenAt).toBeUndefined();
    expect(over!.peer.online).toBeUndefined();
  });

  it('tells an open thread whether the other is here', async () => {
    const a = await seedUser(h, { name: 'Ava' });
    const b = await seedUser(h, { name: 'Ben' });
    const other = await seedUser(h, { name: 'Cleo' });
    const request = await start(a, b, 'Hi');
    const { conversation } = conversationBodySchema.parse((await call(h, `/v1/message-requests/${request.id}/accept`, { method: 'POST', token: b.token })).json());
    const path = `/v1/conversations/${conversation.id}/presence`;
    const seen = peerPresenceSchema.parse((await call(h, path, { token: a.token })).json());
    expect(Date.now() - Date.parse(seen.lastSeenAt!)).toBeLessThan(6 * 60_000);
    expect((await call(h, path, { token: other.token })).statusCode).toBe(404);
    expect((await call(h, '/v1/me/settings', { method: 'PATCH', token: b.token, body: { showOnline: false } })).statusCode).toBeLessThan(300);
    expect((await call(h, path, { token: a.token })).json()).toEqual({});
  });

  it('shows when the other was last here only while they show it', async () => {
    const a = await seedUser(h, { name: 'Ava' });
    const b = await seedUser(h, { name: 'Ben' });
    await start(a, b, 'Hi');
    // Any request of theirs counts as being here.
    await box(b, 'inbox');
    const [shown] = await box(a, 'sent');
    expect(Date.now() - Date.parse(shown!.peer.lastSeenAt!)).toBeLessThan(6 * 60_000);
    expect((await box(b, 'inbox'))[0]!.peer.lastSeenAt).toBeDefined();
    expect((await call(h, '/v1/me/settings', { method: 'PATCH', token: b.token, body: { showOnline: false } })).statusCode).toBeLessThan(300);
    const [hidden] = await box(a, 'sent');
    expect(hidden!.peer.lastSeenAt).toBeUndefined();
    expect(hidden!.peer.online).toBeUndefined();
  });
});
