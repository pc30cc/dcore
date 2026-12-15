import { randomUUID } from 'node:crypto';
import { composeId, idTime, meSchema, ownProfileSchema, SPAM_DEFAULT } from '@app/shared';
import { announceMatch, chatKeys, FakeRealtimePublisher, type SendRecord } from '@app/shared/server';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, json, migratedDatabase, problemExt, row, seedUser, setAppConfig, startHarness, statements, type Harness, type SeededUser, type TestDatabase } from './accountSupport.js';
import { matchOf } from './chatSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The named patterns without any banned term. A text message asks "are you
 * sure?" (409 `confirm_required`) for money in any conversation and for a
 * link or a contact while the conversation is early, only in a conversation
 * the sender can write in; the token answers only its own question (this
 * conversation, this category), its resend is sent risky, never warned (its
 * caution stays the pattern's), and the pattern is not asked again in that
 * conversation (`cnfp:`, read only when a pattern would ask); a banned term
 * decides first (a confirmed severity-1 term is warned); the switch
 * `spam.confirmPatterns` turns the question off; a message request is never
 * asked. A profile text (name, about, job title, prompt answer) holding a
 * link, a contact (a handle too) or payment details (a card number, an
 * IBAN, a wallet address) is refused with `reason: "contact"`, only when it
 * is edited; a moved answer keeps its state, and one waiting for a check, or
 * with a severity-2 term, waits for it. Payment details ask as money and
 * count for early links. No path gains a statement.
 */

const MONEY = 'send me usdt please';
const LINK = 'see kimsplace.me';
const PHONE = 'call 0912 345 6789';
const EMAIL = 'kim@example.org';

describe.skipIf(!hasInfrastructure)('safety defaults without any admin term (PostgreSQL, Valkey)', () => {
  let db: TestDatabase;
  let h: Harness;
  const realtime = new FakeRealtimePublisher();
  const jobs = new MemoryJobProducer();
  const seeded: SeededUser[] = [];

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startHarness(db, {}, { realtime, jobs });
    await db.sql.query(`INSERT INTO banned_terms (match_kind, severity, scope, term) VALUES (2, 3, 8, 'scamword'), (2, 2, 8, 'harshword'), (2, 1, 8, 'doubtword')`);
    // The value as seeded, stored without the switch: it reads as on.
    await setAppConfig(h, 'spam', { likeBurst: { minSwipes: 200, ratio: 0.95 }, copied: { conversations: 8 }, autoShadowban: false });
    expect(h.app.cfg.get().app.spam.confirmPatterns).toBe(true);
  }, 90_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  async function person(name: string): Promise<SeededUser> {
    const user = await seedUser(h, { name });
    seeded.push(user);
    return user;
  }

  let sequence = 0;
  /** A conversation between two people, made `agoMs` ago (its id carries the time), its state warm. */
  async function conversation(a: SeededUser, b: SeededUser, agoMs = 0): Promise<string> {
    let id: string;
    if (agoMs === 0) {
      id = (await matchOf(h, a.id, b.id)).id;
    } else {
      const [lo, hi] = BigInt(a.id) < BigInt(b.id) ? [a.id, b.id] : [b.id, a.id];
      sequence += 1;
      id = composeId({ ms: Date.now() - agoMs, generator: 9, sequence }).toString();
      await db.sql.query(`INSERT INTO matches (id, user_lo, user_hi, source, flags) VALUES ($1, $2, $3, 1, 3)`, [id, lo, hi]);
      await announceMatch(h.app.redis, h.app.keys, { id, lo, hi, state: 1, flags: 3, source: 1, createdMs: idTime(id).getTime() });
    }
    // A plain first message: the conversation and the sender's name for the push are read here, not later.
    expect((await send(a, id, 'hi')).statusCode).toBe(201);
    return id;
  }

  async function pair(agoMs = 0): Promise<{ a: SeededUser; b: SeededUser; id: string }> {
    const a = await person('Kim');
    const b = await person('Lou');
    return { a, b, id: await conversation(a, b, agoMs) };
  }

  function send(user: SeededUser, conversationId: string, body: string, more: { clientId?: string; confirm?: string } = {}): Promise<LightMyRequestResponse> {
    return call(h, `/v1/conversations/${conversationId}/messages`, { method: 'POST', token: user.token, body: { clientId: more.clientId ?? randomUUID(), kind: 'text', body, confirm: more.confirm } });
  }

  /** The question a send got: its category and token, at no statement. */
  function asked(res: LightMyRequestResponse): { category: string; token: string } {
    expect(res.statusCode, res.body).toBe(409);
    expect(statements(res)).toBe(0);
    const ext = problemExt('confirm_required', res.json());
    return { category: ext['category'] as string, token: ext['confirmToken'] as string };
  }

  /** The flags a send stored (its retry record, written with the append), at no statement. */
  async function sentFlags(user: SeededUser, res: LightMyRequestResponse, clientId?: string): Promise<number> {
    expect(res.statusCode, res.body).toBe(201);
    expect(statements(res)).toBe(0);
    const id = clientId ?? (json(res)['message'] as { clientId: string }).clientId;
    const record = await h.redis.get(chatKeys(h.app.keys).sendOnce(user.id, id));
    expect(record).not.toBeNull();
    return (JSON.parse(record!) as SendRecord).f;
  }

  const confirmedKey = (user: SeededUser, conversationId: string, pattern: string) => `${h.prefix}cnfp:${user.id}:${conversationId}:${pattern}`;

  describe('messages', () => {
    it('asks each pattern in a new conversation with its category, money in an old one too, links and contacts never there', async () => {
      const { a, id } = await pair();
      for (const [body, category] of [
        [MONEY, 'money'],
        ['my wallet is at kimsplace.me', 'money'],
        [LINK, 'links'],
        ['https://example.org/x', 'links'],
        [PHONE, 'contact'],
        ['۰۹۱۲ ۳۴۵ ۶۷۸۹', 'contact'],
        [EMAIL, 'contact'],
        ['card 6037 9975 9988 6745', 'money'],
        ['IR12 0170 0000 0012 3456 7890 01', 'money'],
        ['t.me/kimsplace', 'links'],
        ['(0912) 345 6789', 'contact'],
        ['\uff10\uff19\uff11\uff12\uff13\uff14\uff15\uff16\uff17\uff18\uff19', 'contact'],
      ]) {
        expect(asked(await send(a, id, body!)).category, body).toBe(category);
      }
      // A plain text, a sum in thousands groups, a date and a word ending in `.me` ask nothing.
      expect(await sentFlags(a, await send(a, id, 'see you at six'))).toBe(0);
      expect(await sentFlags(a, await send(a, id, 'rent is 100.000.000 toman'))).toBe(0);
      expect(await sentFlags(a, await send(a, id, 'on 12.05.2024 10:30'))).toBe(0);
      expect(await sentFlags(a, await send(a, id, 'nice to meet you.me too'))).toBe(0);
      // Another pair (the sends of one conversation are rate limited): a hidden messenger host, a handle,
      // a wallet address and a request for money ask; opening hours and a technology name do not.
      const more = await pair();
      for (const [body, category] of [
        ['t[.]me/kimsplace', 'links'],
        ['ig: kim_k', 'contact'],
        ['usdt to TJRabPrwbZy45sbavfcjinPJC18kjpRTv8', 'money'],
        ['send me 50 dollars', 'money'],
      ]) {
        expect(asked(await send(more.a, more.id, body!)).category, body).toBe(category);
      }
      expect(await sentFlags(more.a, await send(more.a, more.id, 'open 0800 1200 1600 2000'))).toBe(0);
      expect(await sentFlags(more.a, await send(more.a, more.id, 'ASP.NET/C# developer'))).toBe(0);

      // Older than spam.earlyLinks.hours (48): money still asks, a link or a contact is only flagged.
      const late = await pair(72 * 3_600_000);
      expect(asked(await send(late.a, late.id, MONEY)).category).toBe('money');
      for (const body of [LINK, PHONE, EMAIL]) expect(await sentFlags(late.a, await send(late.a, late.id, body)), body).toBe(1);
      // A conversation just under the line is still early.
      const early = await pair(47 * 3_600_000);
      expect(asked(await send(early.a, early.id, LINK)).category).toBe('links');
      expect(await h.redis.keys(`${h.prefix}cnfp:*`)).toEqual([]);
    });

    it('sends the resend with the token risky, never warned, and asks no more for that pattern in that conversation', async () => {
      const { a, b, id } = await pair();
      const clientId = randomUUID();
      const first = asked(await send(a, id, MONEY, { clientId }));
      expect(first.category).toBe('money');
      // The same question again without the token, or with a wrong one: the same token.
      expect(asked(await send(a, id, MONEY, { clientId })).token).toBe(first.token);
      expect(asked(await send(a, id, MONEY, { clientId, confirm: 'not-the-token' })).token).toBe(first.token);
      const confirmed = await send(a, id, MONEY, { clientId, confirm: first.token });
      expect(await sentFlags(a, confirmed, clientId)).toBe(1);
      expect((json(confirmed)['message'] as { caution?: string }).caution).toBe('money');
      // The mark, for 30 days, under the person, the conversation and the pattern.
      expect(await h.redis.get(confirmedKey(a, id, 'money'))).toBe('1');
      const ttl = await h.redis.ttl(confirmedKey(a, id, 'money'));
      expect(ttl).toBeGreaterThan(30 * 86_400 - 60);
      expect(ttl).toBeLessThanOrEqual(30 * 86_400);
      // The outbox's retry gets the same message back.
      const retry = await send(a, id, MONEY, { clientId, confirm: first.token });
      expect([retry.statusCode, statements(retry)]).toEqual([200, 0]);

      // The second message of the pattern is sent at once, flagged only.
      expect(await sentFlags(a, await send(a, id, 'my wallet is open'))).toBe(1);
      // Another pattern asks.
      expect(asked(await send(a, id, LINK)).category).toBe('links');
      // The other person, and the same person in another conversation, are asked.
      expect(asked(await send(b, id, MONEY)).category).toBe('money');
      const elsewhere = await conversation(a, await person('Max'));
      expect(asked(await send(a, elsewhere, MONEY)).category).toBe('money');
      expect(await h.redis.keys(`${h.prefix}cnfp:*`)).toEqual([confirmedKey(a, id, 'money')]);
      await h.redis.del(confirmedKey(a, id, 'money'));
    });

    it('asks again, with a new token, a resend in another conversation or whose text now asks something else', async () => {
      const { a, id } = await pair();
      const other = await conversation(a, await person('Una'));
      const clientId = randomUUID();
      const money = asked(await send(a, id, MONEY, { clientId }));
      // The token of a question about money in one conversation answers nothing in another one…
      const there = asked(await send(a, other, MONEY, { clientId, confirm: money.token }));
      expect(there.category).toBe('money');
      expect(there.token).not.toBe(money.token);
      // …nor a text that now asks about a link, nor one with a severity-1 term, nor the link again after the term.
      const link = asked(await send(a, other, LINK, { clientId, confirm: there.token }));
      expect(link.category).toBe('links');
      expect(link.token).not.toBe(there.token);
      const term = asked(await send(a, other, 'a doubtword at kimsplace.me', { clientId, confirm: link.token }));
      expect(term.category).toBe('banned_term');
      expect(term.token).not.toBe(link.token);
      const again = asked(await send(a, other, LINK, { clientId, confirm: term.token }));
      expect(again.category).toBe('links');
      expect(again.token).not.toBe(term.token);
      // Answered with its own question's token, it is sent, and only the category asked is marked.
      expect(await sentFlags(a, await send(a, other, LINK, { clientId, confirm: again.token }), clientId)).toBe(1);
      expect(await h.redis.keys(`${h.prefix}cnfp:*`)).toEqual([confirmedKey(a, other, 'link')]);
      await h.redis.del(confirmedKey(a, other, 'link'));
    });

    it('asks in a cold conversation at one statement, the read of its state, and at none once it is warm', async () => {
      const a = await person('Ida');
      const b = await person('Jon');
      const { id } = await matchOf(h, a.id, b.id);
      const clientId = randomUUID();
      const cold = await send(a, id, MONEY, { clientId });
      expect([cold.statusCode, statements(cold)]).toEqual([409, 1]);
      const question = problemExt('confirm_required', cold.json());
      expect(question['category']).toBe('money');
      // Warm now: the same question again reads nothing.
      expect(asked(await send(a, id, MONEY, { clientId })).token).toBe(question['confirmToken']);
    });

    it('answers a conversation the sender is not in, or one that ended, 404 before any question', async () => {
      const { a, b, id } = await pair();
      const stranger = await person('Vic');
      const clientId = randomUUID();
      for (const body of [MONEY, LINK, 'a doubtword']) {
        const res = await send(stranger, id, body, { clientId });
        expect([res.statusCode, json(res)['code']], body).toEqual([404, 'not_found']);
      }
      expect((await call(h, `/v1/conversations/${id}`, { method: 'DELETE', token: b.token })).statusCode).toBe(204);
      for (const body of [MONEY, LINK, 'a doubtword']) {
        const res = await send(a, id, body, { clientId });
        expect([res.statusCode, json(res)['code']], body).toEqual([404, 'not_found']);
      }
      expect(await h.redis.exists(`${h.prefix}cnf:${stranger.id}:${clientId}`, `${h.prefix}cnf:${a.id}:${clientId}`)).toBe(0);
    });

    it('reads no confirmation mark unless a pattern would ask, and one read when one would', async () => {
      const { a, id } = await pair();
      const late = await pair(72 * 3_600_000);
      const get = vi.spyOn(h.app.redis, 'get');
      const mget = vi.spyOn(h.app.redis, 'mget');
      const reads = () => [...get.mock.calls, ...mget.mock.calls].filter((args) => (args as unknown[]).some((arg) => String(arg).includes('cnfp:'))).length;
      try {
        expect(await sentFlags(a, await send(a, id, 'see you at six'))).toBe(0);
        expect(await sentFlags(a, await send(a, id, 'rent is 100.000.000 toman'))).toBe(0);
        for (const body of [LINK, PHONE, EMAIL]) expect(await sentFlags(late.a, await send(late.a, late.id, body)), body).toBe(1);
        // A severity-1 term is asked before any pattern is looked up.
        expect(asked(await send(a, id, `${MONEY}, doubtword`)).category).toBe('banned_term');
        expect(reads()).toBe(0);
        asked(await send(a, id, MONEY));
        expect(reads()).toBe(1);
        // Several patterns that would ask: still one read.
        asked(await send(a, id, 'usdt at kimsplace.me'));
        expect(reads()).toBe(2);
      } finally {
        get.mockRestore();
        mget.mockRestore();
      }
    });

    it('counts a card number or an IBAN sent in a new conversation for early links, money words alone never', async () => {
      const { a, id } = await pair();
      const other = await conversation(a, await person('Wes'));
      const key = h.app.keys.spamEarlyLinks(a.id);
      const confirmed = async (conversationId: string, body: string): Promise<number> => {
        const clientId = randomUUID();
        const question = asked(await send(a, conversationId, body, { clientId }));
        expect(question.category, body).toBe('money');
        return sentFlags(a, await send(a, conversationId, body, { clientId, confirm: question.token }), clientId);
      };
      expect(await confirmed(id, 'send usdt to my wallet')).toBe(1);
      expect(await h.redis.pfcount(key)).toBe(0);
      // Money is confirmed in that conversation: the card number is sent at once, and counts.
      expect(await sentFlags(a, await send(a, id, 'card 6037 9975 9988 6745'))).toBe(1);
      expect(await h.redis.pfcount(key)).toBe(1);
      expect(await confirmed(other, 'IR120170000000123456789001')).toBe(1);
      expect(await h.redis.pfcount(key)).toBe(2);
      await h.redis.del(confirmedKey(a, id, 'money'), confirmedKey(a, other, 'money'));
    });

    it('asks a text of several patterns for the first one not yet confirmed, in order', async () => {
      const { a, id } = await pair();
      const text = 'usdt at kimsplace.com or 0912 345 6789';
      for (const [category, pattern] of [
        ['money', 'money'],
        ['links', 'link'],
        ['contact', 'contact'],
      ]) {
        const clientId = randomUUID();
        const question = asked(await send(a, id, text, { clientId }));
        expect(question.category).toBe(category);
        expect(await sentFlags(a, await send(a, id, text, { clientId, confirm: question.token }), clientId)).toBe(1);
        expect(await h.redis.exists(confirmedKey(a, id, pattern!))).toBe(1);
      }
      // All three confirmed: nothing asks.
      expect(await sentFlags(a, await send(a, id, text))).toBe(1);
      await h.redis.del(['money', 'link', 'contact'].map((pattern) => confirmedKey(a, id, pattern)));
    });

    it('lets a banned term decide first', async () => {
      const { a, id } = await pair();
      const refused = await send(a, id, `${MONEY}, scamword`);
      expect([refused.statusCode, json(refused)['code'], statements(refused)]).toEqual([422, 'message_refused', 0]);
      // Severity 1 asks with banned_term; confirmed, the message is warned (harsh) and the pattern is not marked.
      const clientId = randomUUID();
      const term = asked(await send(a, id, `${MONEY}, doubtword`, { clientId }));
      expect(term.category).toBe('banned_term');
      const termSent = await send(a, id, `${MONEY}, doubtword`, { clientId, confirm: term.token });
      expect(await sentFlags(a, termSent, clientId)).toBe(1 | 4);
      expect((json(termSent)['message'] as { caution?: string }).caution).toBe('harsh');
      expect(await h.redis.exists(confirmedKey(a, id, 'money'))).toBe(0);
      // Severity 2 lets the text through flagged: the pattern still asks, and its confirm adds no warning.
      const harsh = randomUUID();
      const money = asked(await send(a, id, `${MONEY}, harshword`, { clientId: harsh }));
      expect(money.category).toBe('money');
      const harshSent = await send(a, id, `${MONEY}, harshword`, { clientId: harsh, confirm: money.token });
      expect(await sentFlags(a, harshSent, harsh)).toBe(1 | 128);
      expect((json(harshSent)['message'] as { caution?: string }).caution).toBe('harsh');
      await h.redis.del(confirmedKey(a, id, 'money'));
    });

    it('asks nothing while the switch is off', async () => {
      const { a, id } = await pair();
      await setAppConfig(h, 'spam', { ...SPAM_DEFAULT, confirmPatterns: false });
      try {
        for (const body of [MONEY, LINK, PHONE, EMAIL]) expect(await sentFlags(a, await send(a, id, body)), body).toBe(1);
        // A banned term still asks.
        expect(asked(await send(a, id, 'a doubtword')).category).toBe('banned_term');
        expect(await h.redis.keys(`${h.prefix}cnfp:*`)).toEqual([]);
      } finally {
        await setAppConfig(h, 'spam', SPAM_DEFAULT);
      }
      expect(asked(await send(a, id, MONEY)).category).toBe('money');
    });

    it('never asks about a message request, at the statements of a plain one', async () => {
      const sender = await person('Ned');
      await db.sql.query(`INSERT INTO wallet_balances (user_id, item, store, balance) VALUES ($1, 4, 0, 10)`, [sender.id]);
      expect((await call(h, '/v1/me/entitlements', { token: sender.token })).statusCode).toBe(200);
      const request = async (body: string): Promise<LightMyRequestResponse> => {
        const to = await person('Oda');
        const sent = await call(h, '/v1/message-requests', { method: 'POST', token: sender.token, body: { to: to.publicUid, body, clientId: randomUUID() } });
        expect(sent.statusCode, sent.body).toBe(201);
        return sent;
      };
      // The week's gift, then a paid one: the next paid one is the line.
      await request('Hello there');
      await request('Good morning');
      const counts = [statements(await request('Nice to meet you')), statements(await request(MONEY)), statements(await request(`${MONEY}, ${EMAIL}`))];
      expect(counts).toEqual([2, 2, 2]);
      expect(await h.redis.keys(`${h.prefix}cnfp:*`)).toEqual([]);
    });
  });

  describe('profile texts', () => {
    async function prompts(): Promise<[number, number]> {
      const { id: p1 } = await row<{ id: number }>(db, `INSERT INTO prompt_defs (i18n) VALUES ('{"en": "One"}') RETURNING id`);
      const { id: p2 } = await row<{ id: number }>(db, `INSERT INTO prompt_defs (i18n) VALUES ('{"en": "Two"}') RETURNING id`);
      // The catalogue is read again with the configuration.
      await setAppConfig(h, 'spam', SPAM_DEFAULT);
      return [p1, p2];
    }

    const patch = (user: SeededUser, body: Record<string, unknown>) => call(h, '/v1/me/profile', { method: 'PATCH', token: user.token, body });

    it('refuses a phone number, an e-mail address, a link, a handle, a card number or an IBAN in each text with reason contact, at no statement', async () => {
      const [p1] = await prompts();
      const user = await person('Pia');
      expect((await call(h, '/v1/me', { token: user.token })).statusCode).toBe(200);
      for (const text of [
        '0912 345 6789',
        '+90 532 123 45 67',
        '۰۹۱۲ ۳۴۵ ۶۷۸۹',
        '۰۹۱۲\u200c۳۴۵\u200c۶۷۸۹',
        '+۹۰ ۵۳۲ ۱۲۳ ۴۵ ۶۷',
        'pia@example.org',
        'piasplace.me',
        't.me/pia',
        't[.]me/pia',
        '6037 9975 9988 6745',
        'IR120170000000123456789001',
        '@pia_k',
        'ig: pia_k',
        'https://example.org/p',
        'www.example.org',
      ]) {
        for (const body of [{ displayName: `Pia ${text}` }, { about: `Find me: ${text}` }, { jobTitle: `Designer ${text}` }, { prompts: [{ position: 0, promptId: p1, answer: `Write to ${text}` }] }]) {
          const res = await patch(user, body);
          expect(res.statusCode, JSON.stringify(body)).toBe(422);
          expect(problemExt('text_refused', res.json())).toMatchObject({ code: 'text_refused', reason: 'contact' });
          expect(statements(res)).toBe(0);
        }
      }
      // A name that is itself a domain, a handle in the about, a wallet address in the job title.
      for (const body of [
        { displayName: 'Sara.me' },
        { about: 'Write to @pia_k' },
        { about: 'telegram id pia_k' },
        { jobTitle: 'Trader 0x71C7656EC7ab88b098defB751B7401B5f6d8976F' },
        { jobTitle: 'Trader TJRabPrwbZy45sbavfcjinPJC18kjpRTv8' },
        { jobTitle: 'Engineer at acme.com' },
      ]) {
        const res = await patch(user, body);
        expect([res.statusCode, json(res)['reason'], statements(res)], JSON.stringify(body)).toEqual([422, 'contact', 0]);
      }
      const profile = meSchema.parse((await call(h, '/v1/me', { token: user.token })).json()).profile;
      expect(profile).toMatchObject({ name: 'Pia' });
      expect(profile).not.toHaveProperty('about');
      expect(profile?.prompts).toEqual([]);
    });

    it('takes money words and sums in thousands groups, at the statements of a plain edit', async () => {
      const [p1, p2] = await prompts();
      const user = await person('Rae');
      expect((await call(h, '/v1/me', { token: user.token })).statusCode).toBe(200);
      const plain = await patch(user, { about: 'Maps and coffee', jobTitle: 'Designer', prompts: [{ position: 0, promptId: p1, answer: 'Night trains' }] });
      expect(plain.statusCode, plain.body).toBe(200);
      const money = await patch(user, {
        displayName: 'Rae Wallet',
        about: 'Paid in usdt; rent is 100.000.000 toman',
        jobTitle: 'Crypto designer',
        prompts: [{ position: 1, promptId: p2, answer: '1,000,000,000 reasons' }],
      });
      expect(money.statusCode, money.body).toBe(200);
      // Warm view: the edit, the fresh view and the stored completeness.
      expect([statements(plain), statements(money)]).toEqual([3, 3]);
      expect(ownProfileSchema.parse(money.json())).toMatchObject({ name: 'Rae Wallet', about: 'Paid in usdt; rent is 100.000.000 toman', job: 'Crypto designer' });
      // A technology name, a year list and a messenger's name without a handle are not contact details.
      const tech = await patch(user, { jobTitle: 'ASP.NET/C# developer', about: 'Socket.IO/Node since 2019 2020 2021 2022; on telegram too' });
      expect(tech.statusCode, tech.body).toBe(200);
      expect(ownProfileSchema.parse(tech.json())).toMatchObject({ job: 'ASP.NET/C# developer' });
    });

    it('leaves a saved text alone until it is edited', async () => {
      const [p1, p2] = await prompts();
      const user = await person('Sol kimsplace.me');
      await db.sql.query(`UPDATE profiles SET about = 'Call 0912 345 6789', job_title = 'sol@example.org' WHERE user_id = $1`, [user.id]);
      await db.sql.query(`INSERT INTO profile_prompts (user_id, position, prompt_id, status, answer) VALUES ($1, 0, $2, 2, 'see www.example.org')`, [user.id, p1]);
      expect((await call(h, '/v1/me', { token: user.token })).statusCode).toBe(200);
      const same = await patch(user, {
        displayName: 'Sol kimsplace.me',
        about: 'Call 0912 345 6789',
        jobTitle: 'sol@example.org',
        prompts: [{ position: 0, promptId: p1, answer: 'see www.example.org' }],
        intention: 'marriage',
      });
      expect(same.statusCode, same.body).toBe(200);
      // An answer the profile holds, moved to another position: not checked again.
      const moved = await patch(user, { prompts: [{ position: 2, promptId: p1, answer: 'see www.example.org' }] });
      expect(moved.statusCode, moved.body).toBe(200);
      // Edited, each is checked.
      for (const body of [
        { displayName: 'Sol solsplace.me' },
        { about: 'Call 0912 345 6780' },
        { jobTitle: 'sol2@example.org' },
        { prompts: [{ position: 2, promptId: p1, answer: 'see www.example.net' }] },
        { prompts: [{ position: 1, promptId: p2, answer: 'see www.example.net' }] },
      ]) {
        const res = await patch(user, body);
        expect([res.statusCode, json(res)['reason']], JSON.stringify(body)).toEqual([422, 'contact']);
      }
    });

    it('keeps a moved answer\'s state: a rejected one stays rejected and is checked again, an approved one stays approved unchecked', async () => {
      const [pA, pB] = await prompts();
      const [pC, pD] = await prompts();
      const user = await person('Tea');
      await db.sql.query(
        `INSERT INTO profile_prompts (user_id, position, prompt_id, status, answer, reject_reason)
         VALUES ($1, 0, $2, 3, 'Night trains', 1), ($1, 1, $3, 2, 'Call 0912 345 6789', NULL), ($1, 2, $4, 3, 'see www.example.org', 1)`,
        [user.id, pA, pB, pC],
      );
      const before = meSchema.parse((await call(h, '/v1/me', { token: user.token })).json()).profile!.prompts;
      const rejected = before.find((p) => p.position === 0)!;
      expect(rejected).toMatchObject({ status: 'rejected', answer: 'Night trains' });
      expect(rejected.rejectReason).toEqual(expect.any(String));
      // A rejected answer holding a link is checked again where it moves.
      const link = await patch(user, { prompts: [{ position: 2, promptId: pD, answer: 'see www.example.org' }] });
      expect([link.statusCode, json(link)['reason'], statements(link)]).toEqual([422, 'contact', 0]);
      // A rejected answer moved to another prompt stays rejected, with its reason.
      const moved = await patch(user, { prompts: [{ position: 0, promptId: pD, answer: 'Night trains' }] });
      expect(moved.statusCode, moved.body).toBe(200);
      expect(ownProfileSchema.parse(moved.json()).prompts.find((p) => p.position === 0)).toMatchObject({
        status: 'rejected',
        answer: 'Night trains',
        rejectReason: rejected.rejectReason,
      });
      // An approved answer holding a phone number moves unchecked and stays approved.
      const approved = await patch(user, { prompts: [{ position: 1, promptId: pA, answer: 'Call 0912 345 6789' }] });
      expect(approved.statusCode, approved.body).toBe(200);
      expect(ownProfileSchema.parse(approved.json()).prompts.find((p) => p.position === 1)).toMatchObject({ status: 'approved', answer: 'Call 0912 345 6789' });
      const rows = await db.sql.query<{ position: number; status: number; reject_reason: number | null }>(
        `SELECT position, status, reject_reason FROM profile_prompts WHERE user_id = $1 ORDER BY position`,
        [user.id],
      );
      expect(rows.rows).toEqual([
        { position: 0, status: 3, reject_reason: 1 },
        { position: 1, status: 2, reject_reason: null },
        { position: 2, status: 3, reject_reason: 1 },
      ]);
    });

    it('keeps a moved answer that waits for a check waiting, and sends a moved approved one with a severity-2 term to the check', async () => {
      await db.sql.query(`INSERT INTO banned_terms (match_kind, severity, scope, term) VALUES (2, 2, 4, 'roughanswer')`);
      // Read again with the configuration, the terms too.
      const [pA, pB] = await prompts();
      const [pC, pD] = await prompts();
      const user = await person('Uma');
      await db.sql.query(
        `INSERT INTO profile_prompts (user_id, position, prompt_id, status, answer) VALUES ($1, 0, $2, 1, 'Quiet mornings'), ($1, 1, $3, 2, 'Long roughanswer walks')`,
        [user.id, pA, pB],
      );
      expect((await call(h, '/v1/me', { token: user.token })).statusCode).toBe(200);
      const waiting = await patch(user, { prompts: [{ position: 2, promptId: pC, answer: 'Quiet mornings' }] });
      expect(waiting.statusCode, waiting.body).toBe(200);
      expect(ownProfileSchema.parse(waiting.json()).prompts.find((q) => q.position === 2)).toMatchObject({ status: 'checking', answer: 'Quiet mornings' });
      const rough = await patch(user, { prompts: [{ position: 0, promptId: pD, answer: 'Long roughanswer walks' }] });
      expect(rough.statusCode, rough.body).toBe(200);
      expect(ownProfileSchema.parse(rough.json()).prompts.find((q) => q.position === 0)).toMatchObject({ status: 'checking', answer: 'Long roughanswer walks' });
      const rows = await db.sql.query<{ position: number; prompt_id: number; status: number }>(
        `SELECT position, prompt_id, status FROM profile_prompts WHERE user_id = $1 ORDER BY position`,
        [user.id],
      );
      expect(rows.rows).toEqual([
        { position: 0, prompt_id: pD, status: 1 },
        { position: 1, prompt_id: pB, status: 2 },
        { position: 2, prompt_id: pC, status: 1 },
      ]);
    });
  });

  it('leaks no raw user id in any answer of the suite', () => {
    for (const user of seeded) for (const body of h.bodies) expect(body.includes(`"${user.id}"`), 'a response holds a raw user id').toBe(false);
  });
});
