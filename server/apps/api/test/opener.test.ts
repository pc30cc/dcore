import {
  adminTextDecisionSchema,
  adminTextQueueSchema,
  adminUserDetailSchema,
  configSchema,
  OPENER_DEFAULT,
  OPENER_IDEAS_DEFAULT,
  ownOpenerSchema,
  problemSchemaFor,
  profileOpenerSchema,
  realtimePayloads,
  type FieldIssue,
} from '@app/shared';
import { FakeRealtimePublisher } from '@app/shared/server';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OPENER_WRITES_PER_HOUR } from '../src/routes/opener.js';
import { call, json, migratedDatabase, problemExt, row, rows, seedUser, setAppConfig, statements, type SeededUser, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, auditRows, stableProblem, startAdminHarness, type AdminHarness } from './adminSupport.js';
import { eventsOf } from './chatSupport.js';
import { profileVersion, reloadConfig, seedMatch } from './moderationSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The opening question end to end on PostgreSQL and Valkey: the owner's
 * writes (the checks of a prompt answer, the same question again, a name
 * first, the hourly limit), who reads somebody else's (the rule of an opened
 * profile, approved only, one statement), the switch, the configuration
 * document with the suggested questions, and the panel's queue and
 * decisions with what the person then hears.
 */

const QUESTION = 'بهترین چای زندگیت کجا بود؟';
const OTHER = 'اگه یه روز کامل وقت داشتی، کجا می‌رفتی؟';
const ADMIN_IP = '93.184.216.34';

describe.skipIf(!hasInfrastructure)('the opening question', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  const realtime = new FakeRealtimePublisher();
  const tokens = new Map<string, string>();

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db, {}, { realtime });
    for (const role of ['admin', 'moderator', 'support']) tokens.set(role, (await adminAs(h, role)).accessToken);
    await db.sql.query(`INSERT INTO banned_terms (match_kind, severity, scope, term) VALUES (1, 3, 4, 'refusedword'), (1, 2, 4, 'flaggedword'), (1, 3, 2, 'aboutonly')`);
    await reloadConfig(h);
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  const person = (name = 'Sara'): Promise<SeededUser> => seedUser(h, { name });

  function put(user: SeededUser, text: unknown, locale = 'fa'): Promise<LightMyRequestResponse> {
    return call(h, '/v1/me/opener', { method: 'PUT', token: user.token, body: { text }, headers: { 'accept-language': locale } });
  }

  async function own(user: SeededUser, locale = 'fa') {
    const res = await call(h, '/v1/me/opener', { token: user.token, headers: { 'accept-language': locale } });
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(1);
    expect(res.headers['cache-control']).toBe('no-store');
    return ownOpenerSchema.parse(res.json());
  }

  /** Somebody else's question, with the viewer's own view cached as on any request after the first. */
  async function read(viewer: SeededUser, target: SeededUser): Promise<LightMyRequestResponse> {
    expect((await call(h, '/v1/me', { token: viewer.token })).statusCode).toBe(200);
    return call(h, `/v1/profiles/${target.publicUid}/opener`, { token: viewer.token });
  }

  const stored = (user: SeededUser) => rows<{ text: string; status: number; reject_reason: number | null }>(db, `SELECT text, status, reject_reason FROM profile_openers WHERE user_id = $1`, [user.id]);

  async function switchedOff(run: () => Promise<void>): Promise<void> {
    await setAppConfig(h, 'profile.opener', { enabled: false });
    try {
      await run();
    } finally {
      await setAppConfig(h, 'profile.opener', OPENER_DEFAULT);
    }
  }

  describe('the account’s own', () => {
    it('writes one line, answers it, and takes it away: one statement each', async () => {
      const sara = await person();
      expect(await own(sara)).toEqual({});
      const saved = await put(sara, '  بهترین چای\n زندگیت   کجا بود؟ ');
      expect(saved.statusCode, saved.body).toBe(200);
      expect(statements(saved)).toBe(1);
      expect(ownOpenerSchema.parse(saved.json())).toEqual({ opener: { text: QUESTION, status: 'approved' } });
      expect(await own(sara)).toEqual({ opener: { text: QUESTION, status: 'approved' } });
      const replaced = await put(sara, OTHER);
      expect(json(replaced)).toEqual({ opener: { text: OTHER, status: 'approved' } });
      expect(await stored(sara)).toEqual([{ text: OTHER, status: 2, reject_reason: null }]);

      const gone = await call(h, '/v1/me/opener', { method: 'DELETE', token: sara.token });
      expect(gone.statusCode).toBe(204);
      expect(statements(gone)).toBe(1);
      expect(await own(sara)).toEqual({});
      // Taking away what is not there is no error.
      expect((await call(h, '/v1/me/opener', { method: 'DELETE', token: sara.token })).statusCode).toBe(204);
    });

    it('refuses a question without a letter, one over 120 characters, and a body without one', async () => {
      const sara = await person();
      for (const text of ['', '   ', '\n\u200c\n', '؟؟ 🧿', 'چ'.repeat(121), 7, null]) expect((await put(sara, text)).statusCode, JSON.stringify(text)).toBe(400);
      expect((await call(h, '/v1/me/opener', { method: 'PUT', token: sara.token, body: {} })).statusCode).toBe(400);
      expect(await stored(sara)).toEqual([]);
      expect((await put(sara, 'چ'.repeat(120))).statusCode).toBe(200);
    });

    it('refuses a banned word, a link and a contact, and leaves the question there as it was', async () => {
      const sara = await person();
      await put(sara, QUESTION);
      const banned = await put(sara, 'do you like refusedword ?');
      expect(banned.statusCode).toBe(422);
      expect(problemExt('text_refused', banned.json())).not.toHaveProperty('reason');
      for (const text of ['به تلگرامم پیام بده؟ t.me/sara', 'شماره‌م ۰۹۱۲۳۴۵۶۷۸۹ زنگ می‌زنی؟', 'sara@example.com کجا بود؟', 'سایت example.com رو دیدی؟']) {
        const res = await put(sara, text);
        expect(res.statusCode, text).toBe(422);
        expect(problemExt('text_refused', res.json())['reason'], text).toBe('contact');
      }
      expect(await stored(sara)).toEqual([{ text: QUESTION, status: 2, reject_reason: null }]);
      // The question is checked as a prompt answer: a word refused in the about text only is none of its business.
      expect((await put(sara, 'aboutonly?')).statusCode).toBe(200);
    });

    it('needs the name first, as the other profile parts do', async () => {
      const blank = await seedUser(h, {});
      const res = await put(blank, QUESTION);
      expect(res.statusCode).toBe(422);
      expect((problemSchemaFor('field_invalid').parse(res.json()) as { errors?: FieldIssue[] }).errors?.[0]?.pointer).toBe('/displayName');
      expect(await own(blank)).toEqual({});
    });

    it('is closed to a suspended account, and limits the changes in an hour', async () => {
      const restricted = await seedUser(h, { name: 'Sara', scope: 'restricted', status: 5 });
      expect((await put(restricted, QUESTION)).statusCode).toBe(403);
      expect((await call(h, '/v1/me/opener')).statusCode).toBe(401);

      const eager = await person();
      let last = 200;
      for (let i = 0; i < OPENER_WRITES_PER_HOUR; i += 1) last = (await put(eager, `سؤال ${i}؟`)).statusCode;
      expect(last).toBe(200);
      const over = await put(eager, QUESTION);
      expect(over.statusCode).toBe(429);
      expect(problemSchemaFor('rate_limited').parse(over.json()).code).toBe('rate_limited');
      expect((await stored(eager))[0]!.text).toBe(`سؤال ${OPENER_WRITES_PER_HOUR - 1}؟`);
    });
  });

  describe('somebody else’s', () => {
    it('is read by whoever may open the profile, in one statement, and only once it is approved', async () => {
      const [viewer, target] = [await person('Viewer'), await person('Target')];
      const none = await read(viewer, target);
      expect(none.statusCode).toBe(200);
      expect(statements(none)).toBe(1);
      expect(profileOpenerSchema.parse(none.json())).toEqual({});

      await put(target, QUESTION);
      const res = await read(viewer, target);
      expect(statements(res)).toBe(1);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(profileOpenerSchema.parse(res.json())).toEqual({ opener: { text: QUESTION } });

      await put(target, 'what is your flaggedword ?');
      expect((await own(target)).opener?.status).toBe('checking');
      const waiting = await read(viewer, target);
      expect(waiting.statusCode).toBe(200);
      expect(waiting.json()).toEqual({});
    });

    it('answers the same 404 for an ended conversation, a block, a deleted account, the own id and an unknown one', async () => {
      const [viewer, target] = [await person('Viewer'), await person('Target')];
      await put(target, QUESTION);
      const matchId = await seedMatch(h, viewer.id, target.id);
      expect((await read(viewer, target)).json()).toEqual({ opener: { text: QUESTION } });
      expect((await call(h, `/v1/conversations/${matchId}`, { method: 'DELETE', token: viewer.token })).statusCode).toBe(204);
      const ended = await read(viewer, target);
      expect(ended.statusCode).toBe(404);
      expect(ended.body).not.toContain('چای');

      const blocker = await person('Blocker');
      await put(blocker, QUESTION);
      expect((await call(h, '/v1/blocks', { method: 'POST', token: blocker.token, body: { target: viewer.publicUid } })).statusCode).toBeLessThan(300);
      const deleted = await person('Deleted');
      await put(deleted, QUESTION);
      await db.sql.query(`UPDATE users SET status = 7, deleted_at = now() WHERE id = $1`, [deleted.id]);
      for (const other of [blocker, deleted, viewer]) expect((await read(viewer, other)).statusCode).toBe(404);
      expect((await call(h, '/v1/profiles/not-a-real-id/opener', { token: viewer.token })).statusCode).toBeGreaterThanOrEqual(400);
      // The same body for each, so the answer never says which it was.
      const [first, ...others] = await Promise.all([target, blocker, deleted].map(async (other) => stableProblem(await read(viewer, other))));
      for (const other of others) expect(other).toEqual(first);
    });

    it('is read by a paused account in its conversations only: it is refused everybody else’s profile', async () => {
      const [paused, friend, stranger] = [await person('Paused'), await person('Friend'), await person('Stranger')];
      for (const other of [friend, stranger]) await put(other, QUESTION);
      await seedMatch(h, paused.id, friend.id);
      expect((await call(h, '/v1/me/settings', { method: 'PATCH', token: paused.token, body: { snoozed: true } })).statusCode).toBe(200);
      expect((await read(paused, friend)).json()).toEqual({ opener: { text: QUESTION } });
      expect(problemSchemaFor('snoozed').parse((await call(h, `/v1/profiles/${stranger.publicUid}`, { token: paused.token })).json()).code).toBe('snoozed');
      const res = await read(paused, stranger);
      expect(res.statusCode, res.body).toBe(404);
      expect(statements(res)).toBe(1);
      expect(res.body).not.toContain('چای');
    });
  });

  describe('the switch', () => {
    it('off: nothing is read or written, the question stays stored, and it can still be taken away', async () => {
      const [viewer, target] = [await person('Viewer'), await person('Target')];
      await put(target, QUESTION);
      await switchedOff(async () => {
        for (const res of [await call(h, '/v1/me/opener', { token: target.token }), await put(target, OTHER), await read(viewer, target)]) {
          expect(res.statusCode).toBe(403);
          expect(problemSchemaFor('opener_off').parse(res.json()).code).toBe('opener_off');
        }
        expect(await stored(target)).toEqual([{ text: QUESTION, status: 2, reject_reason: null }]);
        expect((await call(h, '/v1/me/opener', { method: 'DELETE', token: target.token })).statusCode).toBe(204);
        expect(await stored(target)).toEqual([]);
        const doc = configSchema.parse((await call(h, '/v1/config?store=bazaar&locale=fa')).json());
        expect(doc.opener).toEqual({ enabled: false, maxLength: 120, ideas: [] });
      });
    });

    it('is in the configuration with the suggested questions in the phone’s language, on when nothing is stored', async () => {
      for (const locale of ['fa', 'en', 'tr'] as const) {
        const doc = configSchema.parse((await call(h, `/v1/config?store=bazaar&locale=${locale}`)).json());
        expect(doc.opener).toEqual({ enabled: true, maxLength: 120, ideas: OPENER_IDEAS_DEFAULT.map((idea) => idea[locale]) });
      }
      await db.sql.query(`INSERT INTO app_config (key, value) VALUES ('profile.opener_ideas', $1)`, [
        JSON.stringify([{ fa: 'یک؟', en: 'One?' }, { fa: 'دو؟' }, { en: 'Three?' }]),
      ]);
      await db.sql.query(`DELETE FROM app_config WHERE key = 'profile.opener'`);
      try {
        await reloadConfig(h);
        const doc = configSchema.parse((await call(h, '/v1/config?store=bazaar&locale=tr')).json());
        // A question not written in the phone's language shows in English, else in Persian.
        expect(doc.opener).toEqual({ enabled: true, maxLength: 120, ideas: ['One?', 'دو؟', 'Three?'] });
      } finally {
        await db.sql.query(`DELETE FROM app_config WHERE key = 'profile.opener_ideas'`);
        await db.sql.query(`INSERT INTO app_config (key, value) VALUES ('profile.opener', '{"enabled": true}') ON CONFLICT (key) DO NOTHING`);
        await reloadConfig(h);
      }
    });
  });

  describe('the panel', () => {
    const send = (method: 'GET' | 'POST', url: string, body?: unknown, role = 'moderator') => admin(h, url, body, { method, token: tokens.get(role)!, ip: ADMIN_IP });

    it('queues a flagged question, and a rejection takes it off with a reason in the person’s language', async () => {
      const [viewer, sara] = [await person('Viewer'), await person()];
      const flagged = await put(sara, 'favourite flaggedword ?');
      expect(ownOpenerSchema.parse(flagged.json()).opener).toEqual({ text: 'favourite flaggedword ?', status: 'checking' });

      const queue = adminTextQueueSchema.parse((await send('GET', '/v1/admin/moderation/texts?limit=50')).json());
      const item = queue.items.find((i) => i.user.id === sara.publicUid);
      expect(item?.opener).toEqual({ text: 'favourite flaggedword ?', status: 'checking' });
      expect(item?.version).toBe(await profileVersion(h, sara.id));

      const res = await send('POST', `/v1/admin/moderation/texts/${sara.publicUid}/reject`, { version: item!.version, reason: 'sexual', opener: true });
      expect(res.statusCode, res.body).toBe(200);
      expect(statements(res)).toBe(2);
      expect(adminTextDecisionSchema.parse(res.json()).texts.opener).toEqual({ text: 'favourite flaggedword ?', status: 'rejected', rejectReason: 'sexual' });

      const shown = (await own(sara)).opener!;
      expect(shown).toMatchObject({ status: 'rejected' });
      expect(shown.rejectReason).toMatch(/[\u0600-\u06ff]/);
      const heard = realtimePayloads.profile.parse(eventsOf(realtime, sara.publicUid, 'profile').at(-1)!.d);
      expect(heard.opener?.status).toBe('rejected');
      expect((await read(viewer, sara)).json()).toEqual({});
      // Sent again word for word it stays rejected; another one starts over.
      expect(json(await put(sara, 'favourite flaggedword ?'))).toMatchObject({ opener: { status: 'rejected' } });
      expect(json(await put(sara, QUESTION))).toEqual({ opener: { text: QUESTION, status: 'approved' } });

      expect(await row(db, `SELECT kind, note FROM moderation_actions WHERE user_id = $1`, [sara.id])).toEqual({ kind: 7, note: 'opening question' });
      const audit = await auditRows(db, { action: 'text.reject', targetId: sara.id });
      expect(audit).toHaveLength(1);
      expect(audit[0]!.detail).toMatchObject({ reason: 'sexual', parts: { opener: true }, before: { opener: { status: 1 } }, after: { opener: { status: 3 } } });
      // An audit row says what was decided, never what the person wrote.
      expect(JSON.stringify(audit[0]!.detail)).not.toContain('flaggedword');
    });

    it('approves it with everything else that waits, and refuses one that is not there or not the one that was read', async () => {
      const [viewer, sara] = [await person('Viewer'), await person()];
      const none = await send('POST', `/v1/admin/moderation/texts/${sara.publicUid}/reject`, { version: await profileVersion(h, sara.id), reason: 'other', opener: true });
      expect(none.statusCode).toBe(422);
      expect((problemSchemaFor('field_invalid').parse(none.json()) as { errors?: FieldIssue[] }).errors).toEqual([expect.objectContaining({ pointer: '/opener', code: 'not_a_part' })]);

      await put(sara, 'first flaggedword ?');
      const read1 = await profileVersion(h, sara.id);
      await put(sara, 'second flaggedword ?');
      const stale = await send('POST', `/v1/admin/moderation/texts/${sara.publicUid}/approve`, { version: read1 });
      expect(stale.statusCode).toBe(409);
      expect((await send('POST', `/v1/admin/moderation/texts/${sara.publicUid}/approve`, { version: await profileVersion(h, sara.id) }, 'support')).statusCode).toBe(403);
      const res = await send('POST', `/v1/admin/moderation/texts/${sara.publicUid}/approve`, { version: await profileVersion(h, sara.id) });
      expect(res.statusCode, res.body).toBe(200);
      expect((await read(viewer, sara)).json()).toEqual({ opener: { text: 'second flaggedword ?' } });
      const page = adminUserDetailSchema.parse((await send('GET', `/v1/admin/users/${sara.publicUid}`)).json());
      expect(page.profile?.opener).toEqual({ text: 'second flaggedword ?', status: 'approved' });
    });
  });
});
