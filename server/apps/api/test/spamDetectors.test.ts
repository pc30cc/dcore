import { randomBytes, randomUUID } from 'node:crypto';
import { StatementCounter, sharedDeviceAccountsStatement } from '@app/db';
import {
  adminEvidenceSchema,
  adminReportDetailSchema,
  adminReportPageSchema,
  composeId,
  conversationBodySchema,
  idTime,
  sentRequestBodySchema,
  sharedDeviceDetails,
} from '@app/shared';
import {
  FakeGoogleIdTokenVerifier,
  FakeRealtimePublisher,
  FakeSmsSender,
  SPAM_QUIET_TTL_SECONDS,
  announceMatch,
  hashDomains,
  reviewCodeHash,
  spamHour,
} from '@app/shared/server';
import type { FastifyInstance, FastifyRequest, LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuthSettingsHolder } from '../src/auth/settings.js';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { SHARED_DEVICE_READ_TIMEOUT_MS, SpamDetectors, afterSignUp } from '../src/services/spam.js';
import { call, migratedDatabase, row, rows, seedUser, setAppConfig, statements, type SeededUser, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, auditRows, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { GOOGLE_CLIENT, settingsWith } from './authSupport.js';
import { matchOf } from './chatSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The automatic spam detectors on the swipe, send, request and sign-up
 * paths: a like burst, copied messages, early links and a shared device,
 * at and under their thresholds; at most one report a day, none while an
 * open one of the same detector stands (for a device, on any of its
 * accounts), none in the quiet period a no-violation close leaves; the
 * copied text normalised; early links counted by person; no statement on a
 * swipe, a send or a request that fires nothing, one read on a sign-up,
 * bounded in time; and the auto-shadowban switch, the shadowban lifted by a
 * close that does not keep it. The reports read in the panel with their
 * detector.
 */

/** The pattern question is off: these sends are counted as they are (the question has its own suite). */
const SPAM = {
  likeBurst: { minSwipes: 50, ratio: 0.95 },
  copied: { conversations: 3 },
  earlyLinks: { conversations: 4, hours: 48 },
  sharedDevice: { accounts: 3, days: 30 },
  autoShadowban: false,
  confirmPatterns: false,
};

interface DetectorReport {
  id: string;
  reporter_id: string | null;
  reason: number;
  context: number;
  priority: number;
  status: number;
  details: string | null;
  evidence: Record<string, unknown>;
}

describe.skipIf(!hasInfrastructure)('automatic spam detectors (PostgreSQL, Valkey)', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  let moderator: AdminSession;
  const realtime = new FakeRealtimePublisher();
  const jobs = new MemoryJobProducer();
  const google = new FakeGoogleIdTokenVerifier();
  const authSettings = new AuthSettingsHolder(settingsWith());

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(
      db,
      { GOOGLE_WEB_CLIENT_ID: GOOGLE_CLIENT },
      { realtime, jobs, authServices: { google, authSettings, smsSenders: [new FakeSmsSender('kavenegar'), new FakeSmsSender('smsir'), new FakeSmsSender('telnyx')] } },
    );
    await h.redis.set(h.app.keys.likesReady(), '1');
    moderator = await adminAs(h, 'moderator');
    await setAppConfig(h, 'spam', SPAM);
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  const reportsOf = (user: { id: string }, detector: string) =>
    rows<DetectorReport>(
      db,
      `SELECT id::text, reporter_id::text, reason, context, priority, status, details, evidence FROM reports
        WHERE target_id = $1 AND reporter_id IS NULL AND evidence ->> 'detector' = $2 ORDER BY id`,
      [user.id, detector],
    );

  const close = (reportId: string, resolution: string, verb: 'dismiss' | 'resolve' = 'dismiss'): Promise<LightMyRequestResponse> =>
    admin(h, `/v1/admin/reports/${reportId}/${verb}`, { resolution }, { token: moderator.accessToken, method: 'POST' });

  const shadowbanned = async (user: SeededUser) => (await row<{ s: boolean }>(db, `SELECT is_shadowbanned AS s FROM users WHERE id = $1`, [user.id])).s;

  // ─── Like burst ───────────────────────────────────────────────────────

  describe('like burst', () => {
    /** A person whose account view and plan are cached, as on any request after the first (a list read, a pass). */
    async function person(name: string): Promise<SeededUser> {
      const user = await seedUser(h, { name });
      expect((await call(h, '/v1/conversations', { token: user.token })).statusCode).toBe(200);
      const pass = await call(h, '/v1/swipes', { method: 'POST', token: user.token, body: { swipes: [{ target: h.app.publicIds.user.encode(h.app.ids.nextId()), action: 'pass' }] } });
      expect(pass.statusCode, pass.body).toBe(200);
      return user;
    }

    /** The person's hour as if they had swiped `swipes` times, `likes` of them likes. */
    async function hourOf(user: SeededUser, swipes: number, likes: number): Promise<void> {
      const key = h.app.keys.spamSwipes(user.id, spamHour(Date.now()));
      await h.redis.hset(key, { n: swipes, l: likes });
      await h.redis.expire(key, 7_200);
    }

    async function like(user: SeededUser, n = 1): Promise<LightMyRequestResponse> {
      const swipes = [];
      for (let i = 0; i < n; i += 1) swipes.push({ target: (await person(`Target${i}`)).publicUid, action: 'like' });
      const res = await call(h, '/v1/swipes', { method: 'POST', token: user.token, body: { swipes } });
      expect(res.statusCode, res.body).toBe(200);
      return res;
    }

    it('files one report as the hour crosses the line, at no statement under it, and costs a swipe nothing more after', async () => {
      const ava = await person('Ava');
      await hourOf(ava, 48, 48);
      const under = await like(ava);
      expect(statements(under)).toBe(0);
      expect(await reportsOf(ava, 'like_burst')).toEqual([]);
      expect(await h.redis.hgetall(h.app.keys.spamSwipes(ava.id, spamHour(Date.now())))).toEqual({ n: '49', l: '49' });

      const at = await like(ava);
      expect(statements(at)).toBe(1);
      const [report, ...more] = await reportsOf(ava, 'like_burst');
      expect(more).toEqual([]);
      expect(report).toMatchObject({ reporter_id: null, reason: 7, context: 1, priority: 40, status: 1, details: 'like_burst: 50 likes of 50 swipes in one hour' });
      expect(report?.evidence).toEqual({ detector: 'like_burst', window: '1h', counts: { swipes: 50, likes: 50 } });
      // Off by default: nobody is shadowbanned.
      expect(await shadowbanned(ava)).toBe(false);

      // Past the line, the next swipe crosses nothing: no check, no statement.
      const past = await like(ava);
      expect(statements(past)).toBe(0);

      // The panel reads it as the detector's.
      const page = adminReportDetailSchema.parse((await admin(h, `/v1/admin/reports/${report!.id}`, undefined, { token: moderator.accessToken })).json());
      expect(page).toMatchObject({ reporter: null, detector: 'like_burst', reason: 'spam' });
      const list = adminReportPageSchema.parse((await admin(h, '/v1/admin/reports?limit=100', undefined, { token: moderator.accessToken })).json());
      expect(list.items.find((r) => r.id === report!.id)?.detector).toBe('like_burst');
    });

    it('fires at most once a day, and never while an open report of the detector stands', async () => {
      const ben = await person('Ben');
      await hourOf(ben, 49, 49);
      expect(statements(await like(ben))).toBe(1);
      expect(await reportsOf(ben, 'like_burst')).toHaveLength(1);

      // The same day: the check refuses before any statement.
      await hourOf(ben, 49, 49);
      expect(statements(await like(ben))).toBe(0);
      expect(await reportsOf(ben, 'like_burst')).toHaveLength(1);

      // The day's mark gone: the statement runs, and files nothing beside the open report.
      await h.redis.del(h.app.keys.spamFired('like_burst', ben.id));
      await hourOf(ben, 49, 49);
      expect(statements(await like(ben))).toBe(1);
      expect(await reportsOf(ben, 'like_burst')).toHaveLength(1);

      // Closed (not as no violation): the next day's burst files again.
      const [open] = await reportsOf(ben, 'like_burst');
      expect((await close(open!.id, 'duplicate')).statusCode).toBe(200);
      await h.redis.del(h.app.keys.spamFired('like_burst', ben.id));
      await hourOf(ben, 49, 49);
      expect(statements(await like(ben))).toBe(1);
      expect(await reportsOf(ben, 'like_burst')).toHaveLength(2);
    });

    it('needs the share of likes as well as the count', async () => {
      const cyrus = await person('Cyrus');
      // 50 swipes, 47 likes: 0.94.
      await hourOf(cyrus, 49, 46);
      expect(statements(await like(cyrus))).toBe(0);
      expect(await reportsOf(cyrus, 'like_burst')).toEqual([]);
      // 51 swipes, 49 likes: 0.9607.
      await hourOf(cyrus, 49, 47);
      expect(statements(await like(cyrus, 2))).toBe(1);
      expect((await reportsOf(cyrus, 'like_burst'))[0]?.evidence).toMatchObject({ counts: { swipes: 51, likes: 49 } });
    });

    it('stays quiet for 14 days after a no-violation close', async () => {
      const dana = await person('Dana');
      await hourOf(dana, 49, 49);
      await like(dana);
      const [report] = await reportsOf(dana, 'like_burst');
      expect((await close(report!.id, 'no_violation')).statusCode).toBe(200);
      const ttl = await h.redis.ttl(h.app.keys.spamQuiet('like_burst', dana.id));
      expect(ttl).toBeGreaterThan(SPAM_QUIET_TTL_SECONDS - 60);
      expect(ttl).toBeLessThanOrEqual(SPAM_QUIET_TTL_SECONDS);
      // Even without the day's mark, the quiet period files nothing (and sends no statement).
      await h.redis.del(h.app.keys.spamFired('like_burst', dana.id));
      await hourOf(dana, 49, 49);
      expect(statements(await like(dana))).toBe(0);
      expect(await reportsOf(dana, 'like_burst')).toHaveLength(1);
      // Only this detector is quiet.
      expect(await h.redis.exists(h.app.keys.spamQuiet('copied_messages', dana.id))).toBe(0);
    });

    it('counts nothing for a test account', async () => {
      const tester = await seedUser(h, { name: 'Tess' });
      await db.sql.query(`UPDATE users SET flags = flags | 1 WHERE id = $1`, [tester.id]);
      expect((await call(h, '/v1/conversations', { token: tester.token })).statusCode).toBe(200);
      await hourOf(tester, 49, 49);
      // A test account likes only test accounts.
      const other = await seedUser(h, { name: 'Tom' });
      await db.sql.query(`UPDATE users SET flags = flags | 1 WHERE id = $1`, [other.id]);
      expect((await call(h, '/v1/conversations', { token: other.token })).statusCode).toBe(200);
      const liked = await call(h, '/v1/swipes', { method: 'POST', token: tester.token, body: { swipes: [{ target: other.publicUid, action: 'like' }] } });
      expect(liked.statusCode, liked.body).toBe(200);
      expect(await h.redis.hget(h.app.keys.spamSwipes(tester.id, spamHour(Date.now())), 'n')).toBe('49');
      expect(await reportsOf(tester, 'like_burst')).toEqual([]);
    });

    describe('with the auto-shadowban on', () => {
      beforeAll(async () => {
        await setAppConfig(h, 'spam', { ...SPAM, autoShadowban: true });
      });
      afterAll(async () => {
        await setAppConfig(h, 'spam', SPAM);
      });

      it('shadowbans as the system with the report, and a no-violation close lifts it', async () => {
        const eli = await person('Eli');
        await hourOf(eli, 49, 49);
        const at = await like(eli);
        // The report, the shadowban, its audit row.
        expect(statements(at)).toBe(3);
        const [report] = await reportsOf(eli, 'like_burst');
        expect(report).toBeDefined();
        expect(await shadowbanned(eli)).toBe(true);
        const action = await row<{ id: string; kind: number; admin_id: number | null; report_id: string | null; reason_code: number; revoked_at: Date | null }>(
          db,
          `SELECT id::text, kind, admin_id, report_id::text, reason_code, revoked_at FROM moderation_actions WHERE user_id = $1`,
          [eli.id],
        );
        expect(action).toMatchObject({ kind: 4, admin_id: null, report_id: report!.id, revoked_at: null });
        const [audit] = await auditRows(db, { action: 'user.shadowban', targetType: 1, targetId: eli.id });
        expect(audit).toMatchObject({ admin_id: null });
        expect(audit?.detail).toMatchObject({ actionId: action.id, reason: 'spam', reportId: report!.id });

        const closed = await close(report!.id, 'no_violation');
        expect(closed.statusCode, closed.body).toBe(200);
        expect(await shadowbanned(eli)).toBe(false);
        expect((await row<{ revoked: boolean }>(db, `SELECT revoked_at IS NOT NULL AS revoked FROM moderation_actions WHERE id = $1`, [action.id])).revoked).toBe(true);
        const [lift] = await auditRows(db, { action: 'user.lift', targetType: 1, targetId: eli.id });
        expect(lift).toMatchObject({ admin_id: moderator.account.id });
        expect(lift?.detail).toMatchObject({ actionId: action.id, kind: 'shadowban', reportId: report!.id, automatic: true });
      });

      it('keeps the shadowban when the report is closed as one', async () => {
        const fay = await person('Fay');
        await hourOf(fay, 49, 49);
        await like(fay);
        const [report] = await reportsOf(fay, 'like_burst');
        const resolved = await close(report!.id, 'shadowban', 'resolve');
        expect(resolved.statusCode, resolved.body).toBe(200);
        expect(await shadowbanned(fay)).toBe(true);
        expect(await auditRows(db, { action: 'user.lift', targetType: 1, targetId: fay.id })).toEqual([]);
      });

      it('files nothing, and shadowbans nobody, beside an open report', async () => {
        const gil = await person('Gil');
        await hourOf(gil, 49, 49);
        await like(gil);
        const [report] = await reportsOf(gil, 'like_burst');
        expect((await close(report!.id, 'no_violation')).statusCode).toBe(200);
        expect(await shadowbanned(gil)).toBe(false);
        // A person's own open report of the detector, then the burst: the transaction writes nothing.
        await h.redis.del(h.app.keys.spamQuiet('like_burst', gil.id), h.app.keys.spamFired('like_burst', gil.id));
        await db.sql.query(`UPDATE reports SET status = 1, resolved_at = NULL, resolution = NULL, evidence_purge_at = NULL WHERE id = $1`, [report!.id]);
        await hourOf(gil, 49, 49);
        await like(gil);
        expect(await reportsOf(gil, 'like_burst')).toHaveLength(1);
        expect(await shadowbanned(gil)).toBe(false);
        expect(Number((await row<{ n: string }>(db, `SELECT count(*)::text AS n FROM moderation_actions WHERE user_id = $1`, [gil.id])).n)).toBe(1);
      });
    });
  });

  // ─── Copied messages ──────────────────────────────────────────────────

  describe('copied messages', () => {
    async function sender(name: string, conversations: number): Promise<{ user: SeededUser; ids: string[] }> {
      const user = await seedUser(h, { name });
      const ids: string[] = [];
      for (let i = 0; i < conversations; i += 1) {
        const peer = await seedUser(h, { name: `${name}Peer${i}` });
        const match = await matchOf(h, user.id, peer.id);
        ids.push(match.id);
        // Each conversation's state read once (the first send's statements), as after any send.
        expect((await send(user, match.id, 'hi')).statusCode).toBe(201);
      }
      return { user, ids };
    }

    const send = (user: SeededUser, conversationId: string, body: string) =>
      call(h, `/v1/conversations/${conversationId}/messages`, { method: 'POST', token: user.token, body: { clientId: randomUUID(), kind: 'text', body } });

    const TEXT = 'Would you like to grab a coffee this weekend?';

    it('files one report when the same text reaches the threshold of conversations, the text normalised; nothing under it', async () => {
      const { user, ids } = await sender('Hana', 4);
      const variants = [TEXT, '  WOULD you like to grab a coffee, this weekend!!! \u{1F642}', 'would you like to grab a coffee this weekend? 2', 'Would you like to grab a coffee this weekend…'];
      const first = await send(user, ids[0]!, variants[0]!);
      expect(first.statusCode, first.body).toBe(201);
      expect(statements(first)).toBe(0);
      // The same conversation again: not a new one.
      expect(statements(await send(user, ids[0]!, variants[0]!))).toBe(0);
      expect(statements(await send(user, ids[1]!, variants[1]!))).toBe(0);
      expect(await reportsOf(user, 'copied_messages')).toEqual([]);

      const third = await send(user, ids[2]!, variants[2]!);
      expect(third.statusCode).toBe(201);
      expect(statements(third)).toBe(1);
      const [report, ...more] = await reportsOf(user, 'copied_messages');
      expect(more).toEqual([]);
      expect(report).toMatchObject({ reporter_id: null, reason: 7, context: 2, priority: 40, status: 1, details: 'copied_messages: the same text in 3 conversations in 24 hours' });
      expect(report?.evidence).toEqual({ detector: 'copied_messages', window: '24h', counts: { conversations: 3 }, sample: variants[2]!.trim() });

      // Past the threshold: the day's mark refuses before any statement.
      expect(statements(await send(user, ids[3]!, variants[3]!))).toBe(0);
      expect(await reportsOf(user, 'copied_messages')).toHaveLength(1);

      // The key names a keyed hash of the text, never the text.
      const keys = await h.redis.keys(`${h.prefix}sp:cp:${user.id}:*`);
      expect(keys).toHaveLength(1);
      expect(keys[0]).toMatch(new RegExp(`sp:cp:${user.id}:[0-9a-f]{32}$`));
      expect(await h.redis.ttl(keys[0]!)).toBeGreaterThan(86_000);

      // The panel shows the sample through the audited evidence view, and the detector's label.
      const evidence = await admin(h, `/v1/admin/reports/${report!.id}/evidence`, {}, { token: moderator.accessToken, method: 'POST' });
      expect(evidence.statusCode, evidence.body).toBe(200);
      expect(adminEvidenceSchema.parse(evidence.json())).toMatchObject({ chat: [], sample: variants[2]!.trim() });
      const [audit] = await auditRows(db, { action: 'report.view_chat', targetType: 3, targetId: report!.id });
      expect(audit?.detail).toMatchObject({ sample: true });
      const page = adminReportDetailSchema.parse((await admin(h, `/v1/admin/reports/${report!.id}`, undefined, { token: moderator.accessToken })).json());
      expect(page.detector).toBe('copied_messages');
    });

    it('does not count a short text, one with nothing left once normalised, nor another text', async () => {
      const { user, ids } = await sender('Iris', 3);
      for (const id of ids) {
        expect(statements(await send(user, id, 'Hello there, friend'))).toBe(0); // 19 characters
        expect(statements(await send(user, id, '1234567890 !!! ??? 0987654321'))).toBe(0);
      }
      expect(await h.redis.keys(`${h.prefix}sp:cp:${user.id}:*`)).toEqual([]);
      expect(statements(await send(user, ids[0]!, TEXT))).toBe(0);
      expect(statements(await send(user, ids[1]!, TEXT))).toBe(0);
      expect(statements(await send(user, ids[2]!, 'Shall we meet for a walk in the park on Friday?'))).toBe(0);
      expect(await reportsOf(user, 'copied_messages')).toEqual([]);
    });

    it('stays quiet after a no-violation close, and never shadowbans', async () => {
      await setAppConfig(h, 'spam', { ...SPAM, autoShadowban: true });
      try {
        const { user, ids } = await sender('Jon', 6);
        for (const id of ids.slice(0, 3)) await send(user, id, TEXT);
        const [report] = await reportsOf(user, 'copied_messages');
        expect(report).toBeDefined();
        expect(await shadowbanned(user)).toBe(false);
        expect((await close(report!.id, 'no_violation')).statusCode).toBe(200);
        expect(await h.redis.exists(h.app.keys.spamQuiet('copied_messages', user.id))).toBe(1);
        await h.redis.del(h.app.keys.spamFired('copied_messages', user.id));
        for (const id of ids.slice(3)) expect(statements(await send(user, id, TEXT))).toBe(0);
        expect(await reportsOf(user, 'copied_messages')).toHaveLength(1);
      } finally {
        await setAppConfig(h, 'spam', SPAM);
      }
    });
  });

  // ─── Early links ──────────────────────────────────────────────────────

  describe('early links', () => {
    const send = (user: SeededUser, conversationId: string, body: string) =>
      call(h, `/v1/conversations/${conversationId}/messages`, { method: 'POST', token: user.token, body: { clientId: randomUUID(), kind: 'text', body } });

    let sequence = 0;
    /** A match made `agoMs` ago (its id carries the time). */
    async function olderMatchOf(a: string, b: string, agoMs: number): Promise<string> {
      const [lo, hi] = BigInt(a) < BigInt(b) ? [a, b] : [b, a];
      sequence += 1;
      const id = composeId({ ms: Date.now() - agoMs, generator: 7, sequence }).toString();
      await db.sql.query(`INSERT INTO matches (id, user_lo, user_hi, source, flags) VALUES ($1, $2, $3, 1, 3)`, [id, lo, hi]);
      await announceMatch(h.app.redis, h.app.keys, { id, lo, hi, state: 1, flags: 3, source: 1, createdMs: idTime(id).getTime() });
      return id;
    }

    /** A person with `conversations` new conversations and `old` ones of 72 hours, each opened by a first text. */
    async function sender(name: string, conversations: number, options: { old?: number; test?: boolean } = {}): Promise<{ user: SeededUser; ids: string[]; old: string[] }> {
      const user = await seedUser(h, { name });
      const open = async (i: number, agoMs: number | null): Promise<string> => {
        const peer = await seedUser(h, { name: `${name}Peer${i}` });
        if (options.test) await db.sql.query(`UPDATE users SET flags = flags | 1 WHERE id = ANY($1::bigint[])`, [[user.id, peer.id]]);
        const id = agoMs === null ? (await matchOf(h, user.id, peer.id)).id : await olderMatchOf(user.id, peer.id, agoMs);
        expect((await send(user, id, 'hi')).statusCode).toBe(201);
        return id;
      };
      const ids: string[] = [];
      for (let i = 0; i < conversations; i += 1) ids.push(await open(i, null));
      const old: string[] = [];
      for (let i = 0; i < (options.old ?? 0); i += 1) old.push(await open(conversations + i, 72 * 3_600_000));
      return { user, ids, old };
    }

    it('files one report when links or contacts reach the threshold of new conversations, at no statement under it', async () => {
      const { user, ids } = await sender('Kim', 5);
      const key = h.app.keys.spamEarlyLinks(user.id);
      const first = await send(user, ids[0]!, 'Find me at kimsplace.me');
      expect(first.statusCode, first.body).toBe(201);
      expect(statements(first)).toBe(0);
      // The same conversation again: not a new one.
      expect(statements(await send(user, ids[0]!, 'Or at www.example.org'))).toBe(0);
      expect(statements(await send(user, ids[1]!, 'Call me on +90 532 123 45 67'))).toBe(0);
      expect(statements(await send(user, ids[2]!, 'Pay in usdt, see kimshop.com'))).toBe(0);
      expect(await h.redis.pfcount(key)).toBe(3);
      expect(await reportsOf(user, 'early_links')).toEqual([]);

      const fourth = await send(user, ids[3]!, 'Write to me: kim@example.org');
      expect(fourth.statusCode, fourth.body).toBe(201);
      expect(statements(fourth)).toBe(1);
      const [report, ...more] = await reportsOf(user, 'early_links');
      expect(more).toEqual([]);
      expect(report).toMatchObject({ reporter_id: null, reason: 4, context: 2, priority: 40, status: 1, details: 'early_links: links or contacts in 4 new conversations in 24 hours' });
      // The latest text only: no conversation and no other account.
      expect(report?.evidence).toEqual({ detector: 'early_links', window: '24h', counts: { conversations: 4 }, sample: 'Write to me: kim@example.org' });

      // Past the threshold: the day's mark refuses before any statement.
      expect(statements(await send(user, ids[4]!, 'Find me at kimsplace.me'))).toBe(0);
      expect(await reportsOf(user, 'early_links')).toHaveLength(1);
      // The count lives a day from its first conversation.
      const ttl = await h.redis.ttl(key);
      expect(ttl).toBeGreaterThan(86_000);
      expect(ttl).toBeLessThanOrEqual(86_400);

      // The panel shows the text through the audited evidence view, and the detector's label.
      const evidence = await admin(h, `/v1/admin/reports/${report!.id}/evidence`, {}, { token: moderator.accessToken, method: 'POST' });
      expect(evidence.statusCode, evidence.body).toBe(200);
      expect(adminEvidenceSchema.parse(evidence.json())).toMatchObject({ chat: [], sample: 'Write to me: kim@example.org' });
      const [audit] = await auditRows(db, { action: 'report.view_chat', targetType: 3, targetId: report!.id });
      expect(audit?.detail).toMatchObject({ sample: true });
      const page = adminReportDetailSchema.parse((await admin(h, `/v1/admin/reports/${report!.id}`, undefined, { token: moderator.accessToken })).json());
      expect(page).toMatchObject({ reporter: null, detector: 'early_links', reason: 'scam' });
      const list = adminReportPageSchema.parse((await admin(h, '/v1/admin/reports?limit=100', undefined, { token: moderator.accessToken })).json());
      expect(list.items.find((r) => r.id === report!.id)?.detector).toBe('early_links');
    });

    it('never counts money words alone, a text with nothing of the kind, nor a conversation older than the hours', async () => {
      const { user, ids, old } = await sender('Lea', 2, { old: 2 });
      const key = h.app.keys.spamEarlyLinks(user.id);
      for (const id of [...ids, ...old]) {
        expect(statements(await send(user, id, 'usdt to my wallet'))).toBe(0);
        expect(statements(await send(user, id, 'See you Friday'))).toBe(0);
      }
      expect(await h.redis.exists(key)).toBe(0);
      // An amount in thousands groups is not a phone number.
      for (const amount of ['It was 1.000.000.000 TL', '۵۰۰٬۰۰۰٬۰۰۰ تومان', '100 000 000 toman', 'usdt 1,250,000']) {
        expect(statements(await send(user, ids[0]!, amount)), amount).toBe(0);
      }
      expect(await h.redis.exists(key)).toBe(0);
      // A link in a conversation of 72 hours (the line is 48): not counted.
      for (const id of old) expect(statements(await send(user, id, 'at leasplace.me'))).toBe(0);
      expect(await h.redis.exists(key)).toBe(0);
      // Money words beside a link count as the link.
      expect(statements(await send(user, ids[0]!, 'paypal: leashop.com'))).toBe(0);
      expect(statements(await send(user, ids[1]!, 'at leasplace.me'))).toBe(0);
      expect(await h.redis.pfcount(key)).toBe(2);
      expect(await reportsOf(user, 'early_links')).toEqual([]);
    });

    it('counts a message request with a link or a contact as a new conversation', async () => {
      const { user, ids } = await sender('Max', 2);
      await db.sql.query(`INSERT INTO wallet_balances (user_id, item, store, balance) VALUES ($1, 4, 0, 10)`, [user.id]);
      expect((await call(h, '/v1/me/entitlements', { token: user.token })).statusCode).toBe(200);
      const targets: SeededUser[] = [];
      for (let i = 0; i < 5; i += 1) targets.push(await seedUser(h, { name: `MaxTarget${i}` }));
      const request = async (to: SeededUser, body: string) => {
        const sent = await call(h, '/v1/message-requests', { method: 'POST', token: user.token, body: { to: to.publicUid, body, clientId: randomUUID() } });
        expect(sent.statusCode, sent.body).toBe(201);
        return sent;
      };
      // The week's gift, then a paid request: the next paid one without a link is the line the others are measured by.
      await request(targets[0]!, 'Hello there');
      await request(targets[1]!, 'Good morning');
      const base = statements(await request(targets[2]!, 'Nice to meet you'));
      const key = h.app.keys.spamEarlyLinks(user.id);
      expect(await h.redis.exists(key)).toBe(0);

      expect(statements(await request(targets[3]!, 'Write to me at maxsplace.me'))).toBe(base);
      expect(await h.redis.pfcount(key)).toBe(1);
      expect(statements(await send(user, ids[0]!, 'at maxsplace.me'))).toBe(0);
      expect(statements(await send(user, ids[1]!, 'max@example.org'))).toBe(0);
      expect(await h.redis.pfcount(key)).toBe(3);
      expect(await reportsOf(user, 'early_links')).toEqual([]);

      const third = await request(targets[4]!, 'Or call +90 532 765 43 21');
      expect(statements(third)).toBe(base + 1);
      const [report, ...more] = await reportsOf(user, 'early_links');
      expect(more).toEqual([]);
      expect(report).toMatchObject({ reason: 4, context: 2, priority: 40, details: 'early_links: links or contacts in 4 new conversations in 24 hours' });
      expect(report?.evidence).toEqual({ detector: 'early_links', window: '24h', counts: { conversations: 4 }, sample: 'Or call +90 532 765 43 21' });
    });

    it('counts a like whose comment holds a link or a contact as a new conversation, once it takes effect', async () => {
      const { user, ids } = await sender('Ivy', 2);
      const key = h.app.keys.spamEarlyLinks(user.id);
      const targets: SeededUser[] = [];
      for (let i = 0; i < 4; i += 1) targets.push(await seedUser(h, { name: `IvyTarget${i}` }));
      const like = async (to: SeededUser, comment?: string) => {
        const res = await call(h, '/v1/swipes', { method: 'POST', token: user.token, body: { swipes: [{ target: to.publicUid, action: 'like', ...(comment === undefined ? {} : { comment }) }] } });
        expect(res.statusCode, res.body).toBe(200);
        return res;
      };
      // The plan cached, as after any earlier swipe.
      const pass = await call(h, '/v1/swipes', { method: 'POST', token: user.token, body: { swipes: [{ target: h.app.publicIds.user.encode(h.app.ids.nextId()), action: 'pass' }] } });
      expect(pass.statusCode, pass.body).toBe(200);
      // A plain comment and money words alone count nothing, at no statement.
      expect(statements(await like(targets[0]!, 'Lovely smile'))).toBe(0);
      expect(statements(await like(targets[1]!, 'usdt to my wallet'))).toBe(0);
      expect(await h.redis.exists(key)).toBe(0);

      expect(statements(await like(targets[2]!, 'More of me at ivysplace.me'))).toBe(0);
      expect(await h.redis.pfcount(key)).toBe(1);
      // A second like on the same person is not a new one.
      expect(statements(await like(targets[2]!, 'Or at ivyshop.com'))).toBe(0);
      expect(statements(await send(user, ids[0]!, 'at ivysplace.me'))).toBe(0);
      expect(await h.redis.pfcount(key)).toBe(2);
      expect(await reportsOf(user, 'early_links')).toEqual([]);

      expect(statements(await send(user, ids[1]!, 'ivy@example.org'))).toBe(0);
      const fourth = await like(targets[3]!, 'Call me on +90 532 765 43 21');
      expect(statements(fourth)).toBe(1);
      const [report, ...more] = await reportsOf(user, 'early_links');
      expect(more).toEqual([]);
      expect(report).toMatchObject({ reason: 4, context: 2, priority: 40, details: 'early_links: links or contacts in 4 new conversations in 24 hours' });
      expect(report?.evidence).toEqual({ detector: 'early_links', window: '24h', counts: { conversations: 4 }, sample: 'Call me on +90 532 765 43 21' });
    });

    it('counts a person once: a request with a link, then a link in the conversation it became', async () => {
      const user = await seedUser(h, { name: 'Pia' });
      const target = await seedUser(h, { name: 'PiaTarget' });
      const key = h.app.keys.spamEarlyLinks(user.id);
      const sent = await call(h, '/v1/message-requests', { method: 'POST', token: user.token, body: { to: target.publicUid, body: 'Write to me at piasplace.me', clientId: randomUUID() } });
      expect(sent.statusCode, sent.body).toBe(201);
      expect(await h.redis.pfcount(key)).toBe(1);

      const request = sentRequestBodySchema.parse(sent.json()).request;
      const accepted = await call(h, `/v1/message-requests/${request.id}/accept`, { method: 'POST', token: target.token });
      expect(accepted.statusCode, accepted.body).toBe(201);
      const conversation = conversationBodySchema.parse(accepted.json()).conversation;
      expect((await send(user, conversation.id, 'Or at piashop.com')).statusCode).toBe(201);
      expect((await send(user, conversation.id, 'Call me on +90 532 123 45 67')).statusCode).toBe(201);
      expect(await h.redis.pfcount(key)).toBe(1);
      // The other side's link counts the sender in the other side's own count.
      expect((await send(target, conversation.id, 'Mine is targetsplace.me')).statusCode).toBe(201);
      expect(await h.redis.pfcount(h.app.keys.spamEarlyLinks(target.id))).toBe(1);
      expect(await reportsOf(user, 'early_links')).toEqual([]);
    });

    it('fires at most once a day, files nothing beside an open report, and stays quiet after a no-violation close', async () => {
      const { user, ids } = await sender('Nia', 7);
      const link = (i: number) => send(user, ids[i]!, `at niasplace${'abcdefg'[i]!}.me`);
      for (const i of [0, 1, 2]) expect(statements(await link(i))).toBe(0);
      expect(statements(await link(3))).toBe(1);
      expect(await reportsOf(user, 'early_links')).toHaveLength(1);

      // The day's mark gone: the statement runs, and files nothing beside the open report.
      await h.redis.del(h.app.keys.spamFired('early_links', user.id));
      expect(statements(await link(4))).toBe(1);
      expect(await reportsOf(user, 'early_links')).toHaveLength(1);

      // Closed (not as no violation): the next day's count files again.
      const [open] = await reportsOf(user, 'early_links');
      expect((await close(open!.id, 'duplicate')).statusCode).toBe(200);
      await h.redis.del(h.app.keys.spamFired('early_links', user.id));
      expect(statements(await link(5))).toBe(1);
      const filed = await reportsOf(user, 'early_links');
      expect(filed).toHaveLength(2);
      expect(filed[1]?.evidence).toMatchObject({ counts: { conversations: 6 } });

      // Closed as no violation: 14 quiet days, even without the day's mark, and no statement.
      expect((await close(filed[1]!.id, 'no_violation')).statusCode).toBe(200);
      const ttl = await h.redis.ttl(h.app.keys.spamQuiet('early_links', user.id));
      expect(ttl).toBeGreaterThan(SPAM_QUIET_TTL_SECONDS - 60);
      expect(ttl).toBeLessThanOrEqual(SPAM_QUIET_TTL_SECONDS);
      await h.redis.del(h.app.keys.spamFired('early_links', user.id));
      expect(statements(await link(6))).toBe(0);
      expect(await reportsOf(user, 'early_links')).toHaveLength(2);
      // Only this detector is quiet.
      expect(await h.redis.exists(h.app.keys.spamQuiet('copied_messages', user.id))).toBe(0);
    });

    it('files nothing for a test account, and counts none of its requests', async () => {
      const { user, ids } = await sender('Oli', 4, { test: true });
      for (const [i, id] of ids.entries()) expect((await send(user, id, `at olisplace${'abcd'[i]!}.me`)).statusCode).toBe(201);
      expect(await reportsOf(user, 'early_links')).toEqual([]);
      const key = h.app.keys.spamEarlyLinks(user.id);
      const before = await h.redis.pfcount(key);
      const target = await seedUser(h, { name: 'OliTarget' });
      await db.sql.query(`UPDATE users SET flags = flags | 1 WHERE id = $1`, [target.id]);
      const sent = await call(h, '/v1/message-requests', { method: 'POST', token: user.token, body: { to: target.publicUid, body: 'at olisplace.me', clientId: randomUUID() } });
      expect(sent.statusCode, sent.body).toBe(201);
      expect(await h.redis.pfcount(key)).toBe(before);
      expect(await reportsOf(user, 'early_links')).toEqual([]);
    });
  });

  // ─── Shared device ────────────────────────────────────────────────────

  describe('shared device', () => {
    const deviceOf = (deviceKey: string) => ({ installId: randomUUID(), deviceKey, device: { model: 'Pixel 8', osVersion: '15', appVersion: '1.2.0', locale: 'en' } });
    const authPost = (url: string, payload: Record<string, unknown>) =>
      h.app.inject({ method: 'POST', url, payload, headers: { 'x-client': 'play/120', 'accept-language': 'en' } });
    /** A build's device key: each install of each build has its own. */
    const newPhone = () => randomBytes(32).toString('hex');

    /** Signs in with Google (a new account unless `sub` is given) on the phone with `deviceKey`. */
    async function signUp(deviceKey: string, sub: string = randomUUID()) {
      const nonce = await authPost('/v1/auth/google/nonce', {});
      expect(nonce.statusCode, nonce.body).toBe(200);
      const n = nonce.json<{ nonceId: string; nonce: string }>();
      const response = await authPost('/v1/auth/google', { idToken: google.mint({ sub, audience: GOOGLE_CLIENT, nonce: n.nonce }), nonceId: n.nonceId, ...deviceOf(deviceKey) });
      expect(response.statusCode, response.body).toBe(200);
      const body = response.json<{ isNew: boolean; user: { id: string } }>();
      return { response, sub, isNew: body.isNew, id: h.app.publicIds.user.decodeId(body.user.id)! };
    }

    it('files one report on the account that makes the third on one phone in 30 days, at one read under the line', async () => {
      const phone = newPhone();
      const first = await signUp(phone);
      expect(first.isNew).toBe(true);
      expect(statements(first.response)).toBe(6);
      const second = await signUp(phone);
      expect(statements(second.response)).toBe(6);
      // Another build's key (another install) is another key: it never counts.
      const elsewhere = await signUp(newPhone());
      expect(statements(elsewhere.response)).toBe(6);
      for (const account of [first, second, elsewhere]) expect(await reportsOf(account, 'shared_device')).toEqual([]);

      const third = await signUp(phone);
      expect(statements(third.response)).toBe(7);
      const [report, ...more] = await reportsOf(third, 'shared_device');
      expect(more).toEqual([]);
      expect(report).toMatchObject({ reporter_id: null, reason: 1, context: 1, priority: 30, status: 1, details: 'shared_device: at least 3 accounts used this device in the last 30 days' });
      // The counts only: no other account.
      expect(report?.evidence).toEqual({ detector: 'shared_device', window: '30d', counts: { accounts: 3 } });
      for (const account of [first, second]) expect(await reportsOf(account, 'shared_device')).toEqual([]);
      const page = adminReportDetailSchema.parse((await admin(h, `/v1/admin/reports/${report!.id}`, undefined, { token: moderator.accessToken })).json());
      expect(page).toMatchObject({ reporter: null, detector: 'shared_device', reason: 'fake' });
      const list = adminReportPageSchema.parse((await admin(h, '/v1/admin/reports?limit=100', undefined, { token: moderator.accessToken })).json());
      expect(list.items.find((r) => r.id === report!.id)?.detector).toBe('shared_device');

      // An existing account signing in again on the phone: no read, no report.
      const again = await signUp(phone, first.sub);
      expect(again).toMatchObject({ isNew: false, id: first.id });
      expect(statements(again.response)).toBe(4);
      expect(await reportsOf(first, 'shared_device')).toEqual([]);
    });

    it('never counts an account older than the days, a test account or a purged one', async () => {
      const phone = newPhone();
      const fingerprint = h.app.secrets.hasher.hash(hashDomains.device, phone).hash;
      const onPhone = async (id: string, status: number, flags = 0) => {
        await db.sql.query(
          `INSERT INTO users (id, status, flags, deleted_at, deleted_via, onboarding_step)
           VALUES ($1, $2, $3, CASE WHEN $2::smallint = 8 THEN now() END, CASE WHEN $2::smallint = 8 THEN 1 END, 0)`,
          [id, status, flags],
        );
        await db.sql.query(`INSERT INTO devices (id, user_id, app_version, platform, store, fingerprint_hash, locale) VALUES ($1, $2, 120, 1, 2, $3, 'en')`, [
          h.app.ids.nextId(),
          id,
          fingerprint,
        ]);
      };
      await onPhone(composeId({ ms: Date.now() - 31 * 86_400_000, generator: 7, sequence: 1 }).toString(), 1);
      await onPhone(h.app.ids.nextId(), 1, 1);
      await onPhone(h.app.ids.nextId(), 8);

      const first = await signUp(phone);
      expect(statements(first.response)).toBe(6);
      const second = await signUp(phone);
      expect(statements(second.response)).toBe(6);
      for (const account of [first, second]) expect(await reportsOf(account, 'shared_device')).toEqual([]);

      // The days are the setting's: over 31 of them the older account counts too (four with it, three without).
      await setAppConfig(h, 'spam', { ...SPAM, sharedDevice: { accounts: 4, days: 32 } });
      try {
        const third = await signUp(phone);
        expect(statements(third.response)).toBe(7);
        const [report] = await reportsOf(third, 'shared_device');
        expect(report).toMatchObject({ details: 'shared_device: at least 4 accounts used this device in the last 32 days' });
        expect(report?.evidence).toEqual({ detector: 'shared_device', window: '32d', counts: { accounts: 4 } });
      } finally {
        await setAppConfig(h, 'spam', SPAM);
      }
    });

    it('files nothing while another account of the device has an open report, and files again once it is closed', async () => {
      const phone = newPhone();
      await signUp(phone);
      await signUp(phone);
      const third = await signUp(phone);
      expect(statements(third.response)).toBe(7);
      const [open, ...more] = await reportsOf(third, 'shared_device');
      expect(more).toEqual([]);

      // The device's later sign-ups add to that report: the read only, nothing filed.
      const later = [await signUp(phone), await signUp(phone)];
      for (const account of later) {
        expect(statements(account.response)).toBe(6);
        expect(await reportsOf(account, 'shared_device')).toEqual([]);
      }

      // Closed: the next sign-up on the device files its own.
      expect((await close(open!.id, 'duplicate')).statusCode).toBe(200);
      const next = await signUp(phone);
      expect(statements(next.response)).toBe(7);
      const [filed] = await reportsOf(next, 'shared_device');
      expect(filed).toMatchObject({ status: 1, details: sharedDeviceDetails(3, 30) });
      expect(filed?.evidence).toEqual({ detector: 'shared_device', window: '30d', counts: { accounts: 3 } });

      // Closed as no violation: the account's quiet days; the device's next account may file again.
      expect((await close(filed!.id, 'no_violation')).statusCode).toBe(200);
      const after = await signUp(phone);
      expect(statements(after.response)).toBe(7);
      expect(await reportsOf(after, 'shared_device')).toHaveLength(1);
    });

    it('adds nothing to the sign-in budget for the report it files; another detector adds its insert', async () => {
      const phone = newPhone();
      await signUp(phone);
      await signUp(phone);
      const user = await seedUser(h, { name: 'Budget' });
      const fingerprints = h.app.secrets.hasher.hashAll(hashDomains.device, phone).map((hash) => hash.hash);
      const app = h.app as unknown as FastifyInstance;
      const signIn = { log: h.app.log, pgTally: StatementCounter.tally(9) } as unknown as FastifyRequest;
      await afterSignUp(app, signIn)(user.id, fingerprints);
      expect(await reportsOf(user, 'shared_device')).toHaveLength(1);
      expect(signIn.pgTally?.budget).toBe(9);

      const send = { log: h.app.log, pgTally: StatementCounter.tally(4) } as unknown as FastifyRequest;
      await new SpamDetectors(app, send).earlyLinks(user.id, SPAM.earlyLinks.conversations, 'at budgetsplace.me');
      expect(await reportsOf(user, 'early_links')).toHaveLength(1);
      expect(send.pgTally?.budget).toBe(5);
    });

    it('neither checks nor counts a review account', async () => {
      const phone = newPhone();
      const first = await signUp(phone);
      expect(statements(first.response)).toBe(6);
      const number = `+1415${String(Date.now() % 10_000_000).padStart(7, '0')}`;
      authSettings.set(settingsWith({ reviewAccounts: [{ phone_hash: h.app.otp.phoneKeyHash(number), otp_hash: reviewCodeHash(h.app.secrets.hasher, '135790') }] }));
      const start = await authPost('/v1/auth/otp/start', { phone: number, locale: 'en' });
      expect(start.statusCode, start.body).toBe(200);
      const review = await authPost('/v1/auth/otp/verify', { challengeId: start.json<{ challengeId: string }>().challengeId, code: '135790', ...deviceOf(phone) });
      expect(review.statusCode, review.body).toBe(200);
      // A new account without the read.
      expect(statements(review)).toBe(5);
      const reviewId = h.app.publicIds.user.decodeId(review.json<{ user: { id: string } }>().user.id)!;
      expect((await row<{ flags: number }>(db, `SELECT flags FROM users WHERE id = $1`, [reviewId])).flags).toBe(1);
      expect(await reportsOf({ id: reviewId }, 'shared_device')).toEqual([]);
      // Nor does it count for the next account on the phone: two, under the line.
      const second = await signUp(phone);
      expect(statements(second.response)).toBe(6);
      expect(await reportsOf(second, 'shared_device')).toEqual([]);
    });

    it('signs up whatever happens to the read, and files nothing then', async () => {
      const phone = newPhone();
      await signUp(phone);
      await signUp(phone);
      const query = h.app.pg.query.bind(h.app.pg);
      const seam = vi.spyOn(h.app.pg, 'query').mockImplementation(((statement: { text: string; values?: unknown[] }) => {
        if (statement.text.includes('fingerprint_hash = ANY')) return Promise.reject(new Error('the read failed'));
        return query(statement);
      }) as never);
      let third: Awaited<ReturnType<typeof signUp>>;
      try {
        third = await signUp(phone);
      } finally {
        seam.mockRestore();
      }
      expect(third.isNew).toBe(true);
      expect(await reportsOf(third, 'shared_device')).toEqual([]);
      expect(h.logs.some((line) => line.includes('spam: shared-device check failed'))).toBe(true);
    });

    it('gives the read half a second: a slow read is a failed one, and the sign-up goes on', async () => {
      const phone = newPhone();
      await signUp(phone);
      await signUp(phone);
      const failures = () => h.logs.filter((line) => line.includes('spam: shared-device check failed')).length;
      const before = failures();
      const timeouts: unknown[] = [];
      const query = h.app.pg.query.bind(h.app.pg);
      const seam = vi.spyOn(h.app.pg, 'query').mockImplementation(((statement: { text: string; values?: unknown[]; query_timeout?: number }) => {
        if (!statement.text.includes('fingerprint_hash = ANY')) return query(statement);
        timeouts.push(statement.query_timeout);
        // The read as slow as the database might be: the same limit on a statement that outlasts it.
        return query({ text: 'SELECT pg_sleep(2)', query_timeout: statement.query_timeout } as { text: string });
      }) as never);
      let third: Awaited<ReturnType<typeof signUp>>;
      const started = Date.now();
      try {
        third = await signUp(phone);
      } finally {
        seam.mockRestore();
      }
      expect(Date.now() - started).toBeLessThan(1_900);
      expect(timeouts).toEqual([SHARED_DEVICE_READ_TIMEOUT_MS]);
      expect(SHARED_DEVICE_READ_TIMEOUT_MS).toBe(500);
      expect(third.isNew).toBe(true);
      expect(await reportsOf(third, 'shared_device')).toEqual([]);
      expect(failures()).toBe(before + 1);
    });

    it('reads the device rows through the fingerprint index', async () => {
      const client = await db.sql.connect();
      try {
        await client.query('BEGIN');
        await client.query('SET LOCAL enable_seqscan = off');
        const query = sharedDeviceAccountsStatement({ userId: h.app.ids.nextId(), fingerprints: [randomBytes(32), randomBytes(32)], days: 30, limit: 3 }).toQuery();
        const { rows: plan } = await client.query<{ 'QUERY PLAN': string }>(`EXPLAIN ${query.text}`, query.values);
        expect(plan.map((r) => r['QUERY PLAN']).join('\n')).toMatch(/devices_fingerprint_idx/);
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    });
  });
});
