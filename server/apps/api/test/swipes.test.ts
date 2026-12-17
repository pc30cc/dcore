import { readFileSync } from 'node:fs';
import { conversationSchema, likesPageSchema, quickPassesPageSchema, swipesResponseSchema, viewsPageSchema, type Conversation } from '@app/shared';
import { DECISIONS_TTL_SECONDS, FakeRealtimePublisher, likeWeek, nudgeMember, readShowCounts, replaceShadowbanned, showBucket, spamHour, utcDay } from '@app/shared/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, json, migratedDatabase, row, rows, seedUser, setAppConfig, startHarness, statements, type Harness, type SeededUser, type TestDatabase } from './accountSupport.js';
import { eventsOf, startPipeline, type Pipeline } from './socialSupport.js';
import { hasInfrastructure } from './support.js';

/** The counting script's source, as `@app/shared/server` reads it (Valkey names a script by the SHA-1 of its source). */
const DECISIONS_SCRIPT_SOURCE = readFileSync(new URL('../../../packages/shared/src/server/deck/pq.lua', import.meta.url), 'utf8');

/**
 * The swipe path end to end: the API (quotas, the like script, the match
 * fast path, the lists) with the worker's stream consumers running beside it
 * on the same database and Valkey prefix. Statement counts are the pool's
 * (`x-pg-statements`), with every route's budget enforced.
 */

async function until(check: () => boolean | Promise<boolean>, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`condition not met within ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe.skipIf(!hasInfrastructure)('swipes, likes and conversations (PostgreSQL, Valkey)', () => {
  let db: TestDatabase;
  let h: Harness;
  let realtime: FakeRealtimePublisher;
  let jobs: MemoryJobProducer;
  let pipeline: Pipeline;

  beforeAll(async () => {
    db = await migratedDatabase();
    realtime = new FakeRealtimePublisher();
    jobs = new MemoryJobProducer();
    h = await startHarness(db, {}, { realtime, jobs });
    await h.redis.set(h.app.keys.likesReady(), '1');
    pipeline = await startPipeline(h, realtime);
  }, 90_000);

  afterAll(async () => {
    await pipeline?.stop();
    await h?.close();
    await db?.drop();
  });

  const seeded: SeededUser[] = [];

  async function person(name = 'Sam', options: Parameters<typeof seedUser>[1] = {}): Promise<SeededUser> {
    const user = await seedUser(h, { name, ...options });
    seeded.push(user);
    return user;
  }

  async function swipe(user: SeededUser, swipes: unknown[]) {
    return call(h, '/v1/swipes', { method: 'POST', token: user.token, body: { swipes } });
  }

  async function likeOf(user: SeededUser, target: SeededUser, extra: Record<string, unknown> = {}) {
    return swipe(user, [{ target: target.publicUid, action: 'like', ...extra }]);
  }

  function resultOf(response: Awaited<ReturnType<typeof swipe>>, index = 0) {
    expect(response.statusCode, response.body).toBe(200);
    const body = swipesResponseSchema.parse(response.json());
    return body.results[index]!;
  }

  /** The caller's account view and plan cached, as on any request after the first. */
  async function warm(user: SeededUser): Promise<void> {
    const response = await call(h, '/v1/conversations', { token: user.token });
    expect(response.statusCode).toBe(200);
    await swipe(user, [{ target: h.app.publicIds.user.encode(h.app.ids.nextId()), action: 'pass' }]);
    // The pass above is on no dealt card, so it runs no counting script: load it here, as an earlier batch would
    // have on a running server, so a fresh server's first counted batch is not an EVAL fallback's extra trip.
    await h.app.redis.script('LOAD', DECISIONS_SCRIPT_SOURCE);
  }

  async function setPlanFeature(plan: string, feature: string, value: unknown): Promise<void> {
    await h.db.sql.query(
      `UPDATE plan_features SET value = $3::jsonb FROM plans WHERE plans.id = plan_features.plan_id AND plans.key = $1 AND plan_features.feature = $2`,
      [plan, feature, JSON.stringify(value)],
    );
    const before = h.app.cfg.peek()?.version ?? 0;
    const version = await h.redis.incr(`${h.prefix}cfg:v`);
    await h.redis.publish(`${h.prefix}cfg:changed`, String(version));
    await until(() => (h.app.cfg.peek()?.version ?? before) === version, 5_000);
  }

  async function matchCount(a: SeededUser, b: SeededUser): Promise<number> {
    return Number(
      (await row<{ n: string }>(db, `SELECT count(*)::text AS n FROM matches WHERE user_lo = least($1::bigint, $2::bigint) AND user_hi = greatest($1::bigint, $2::bigint)`, [a.id, b.id])).n,
    );
  }

  describe('budgets', () => {
    it('costs no statement for a pass and none for a like, one for a match, and answers the conversation', async () => {
      const a = await person('Ava');
      const b = await person('Ben');
      await warm(a);
      await warm(b);
      const pass = await swipe(a, [{ target: h.app.publicIds.user.encode(h.app.ids.nextId()), action: 'pass' }]);
      expect(resultOf(pass).result).toBe('passed');
      expect(statements(pass)).toBe(0);

      const liked = await likeOf(a, b, { comment: 'Hi there' });
      expect(resultOf(liked).result).toBe('liked');
      expect(statements(liked)).toBe(0);

      const matched = await likeOf(b, a);
      const result = resultOf(matched);
      expect(statements(matched)).toBe(1);
      expect(result.result).toBe('matched');
      const conversation = conversationSchema.parse(result.conversation);
      expect(conversation).toMatchObject({ peer: { id: a.publicUid, name: 'Ava' }, state: 'active', source: 'like', lastMessage: null, unread: 0 });
      expect(await matchCount(a, b)).toBe(1);
      // The swipe left the deck and the seen filter; the quota counted it.
      expect(json(matched)['quotas']).toMatchObject({ likes: { limit: 25, used: 1 } });

      // The worker announces it to both, once, under the match id.
      await until(() => [a, b].every((u) => eventsOf(realtime, u.publicUid, 'conversation').some((e) => e.id === conversation.id)));
      expect(eventsOf(realtime, a.publicUid, 'conversation').filter((e) => e.id === conversation.id)).toHaveLength(1);
      expect(eventsOf(realtime, b.publicUid, 'conversation').filter((e) => e.id === conversation.id)).toHaveLength(1);
    });

    it('arms both people’s reminder of a new match, once, and none while chat.nudge is off', async () => {
      const due = h.app.keys.nudgeDue();
      const armed = (matchId: string, user: SeededUser) => h.app.redis.zscore(due, nudgeMember(matchId, user.id, 'm'));
      const a = await person('Eli');
      const b = await person('Fay');
      await likeOf(a, b);
      const t0 = Date.now();
      const matched = resultOf(await likeOf(b, a));
      expect(matched.result).toBe('matched');
      const id = matched.conversation!.id;
      const scores = [Number(await armed(id, a)), Number(await armed(id, b))];
      for (const score of scores) {
        expect(score).toBeGreaterThanOrEqual(t0 + 24 * 3_600_000);
        expect(score).toBeLessThanOrEqual(Date.now() + 24 * 3_600_000);
      }
      // The worker announces it again from the stream: the times stay the API's.
      await until(() => [a, b].every((u) => eventsOf(realtime, u.publicUid, 'conversation').some((e) => e.id === id)));
      expect([Number(await armed(id, a)), Number(await armed(id, b))]).toEqual(scores);

      try {
        await setAppConfig(h, 'chat.nudge', { enabled: false, afterHours: 24 });
        const c = await person('Gus');
        const d = await person('Hana');
        await likeOf(c, d);
        const off = resultOf(await likeOf(d, c));
        expect(off.result).toBe('matched');
        await until(() => [c, d].every((u) => eventsOf(realtime, u.publicUid, 'conversation').some((e) => e.id === off.conversation!.id)));
        expect(await armed(off.conversation!.id, c)).toBeNull();
        expect(await armed(off.conversation!.id, d)).toBeNull();
      } finally {
        await setAppConfig(h, 'chat.nudge', { enabled: true, afterHours: 24 });
      }
    });

    it('lists conversations from Valkey with no statement, rebuilds a lost list in one, and answers 304 for its version', async () => {
      const a = await person('Cleo');
      const b = await person('Dan');
      await warm(a);
      await warm(b);
      await likeOf(a, b);
      const m = resultOf(await likeOf(b, a));
      const id = m.conversation!.id;

      const first = await call(h, '/v1/conversations', { token: a.token });
      expect(first.statusCode).toBe(200);
      const etag = String(first.headers['etag']);
      const items = (json(first)['items'] as Conversation[]).map((c) => c.id);
      expect(items).toContain(id);
      // Peer summaries were read once; now everything is warm.
      const warmList = await call(h, '/v1/conversations', { token: a.token });
      expect(statements(warmList)).toBe(0);
      const cached = await call(h, '/v1/conversations', { token: a.token, headers: { 'if-none-match': etag } });
      expect(cached.statusCode).toBe(304);
      expect(statements(cached)).toBe(0);

      // Valkey lost the list: rebuilt in one statement (visibility and peer cards included).
      await h.redis.del(h.app.keys.conversationList(a.id));
      const rebuilt = await call(h, '/v1/conversations', { token: a.token });
      expect(statements(rebuilt)).toBe(1);
      expect((json(rebuilt)['items'] as Conversation[]).find((c) => c.id === id)).toMatchObject({ peer: { id: b.publicUid, name: 'Dan' }, lastMessage: null });
      const again = await call(h, '/v1/conversations', { token: a.token });
      expect(statements(again)).toBe(0);
    });

    it('unmatches in one statement: out of both lists, conversation_end to both, the purge queued', async () => {
      const a = await person('Eve');
      const b = await person('Finn');
      const c = await person('Gus');
      await likeOf(a, b);
      const id = resultOf(await likeOf(b, a)).conversation!.id;
      await warm(a);
      const versionBefore = (await call(h, '/v1/conversations', { token: b.token })).headers['etag'];

      const outsider = await call(h, `/v1/conversations/${id}`, { method: 'DELETE', token: c.token });
      expect(outsider.statusCode).toBe(404);
      const gone = await call(h, `/v1/conversations/${id}`, { method: 'DELETE', token: a.token });
      expect(gone.statusCode).toBe(204);
      expect(statements(gone)).toBe(1);
      expect((await row<{ state: number }>(db, `SELECT state FROM matches WHERE id = $1`, [id])).state).toBe(2);
      expect((await call(h, `/v1/conversations/${id}`, { method: 'DELETE', token: b.token })).statusCode).toBe(404);
      for (const u of [a, b]) {
        expect(eventsOf(realtime, u.publicUid, 'conversation_end').map((e) => (e.d as { conversationId: string }).conversationId)).toContain(id);
        const list = await call(h, '/v1/conversations', { token: u.token });
        expect((json(list)['items'] as Conversation[]).map((x) => x.id)).not.toContain(id);
      }
      expect((await call(h, '/v1/conversations', { token: b.token })).headers['etag']).not.toBe(versionBefore);
      const purge = jobs.jobs.find((j) => j.queue === 'account' && j.name === 'unmatch-purge' && j.data['matchId'] === id);
      expect(purge?.options.delayMs).toBe(7 * 86_400_000);
    });

    it('opens a profile in one statement, and answers 404 for a blocked, gone or unknown person', async () => {
      const a = await person('Hana');
      const b = await person('Ivo');
      const c = await person('Jon');
      await warm(a);
      const open = await call(h, `/v1/profiles/${b.publicUid}`, { token: a.token });
      expect(open.statusCode).toBe(200);
      expect(statements(open)).toBe(1);
      expect(json(open)).toMatchObject({ id: b.publicUid, name: 'Ivo', gender: 'man' });
      expect(JSON.stringify(json(open))).not.toContain(b.id);
      const [lo, hi] = BigInt(a.id) < BigInt(c.id) ? [a.id, c.id] : [c.id, a.id];
      await db.sql.query(`INSERT INTO blocks (user_lo, user_hi, blocked_by) VALUES ($1, $2, 1)`, [lo, hi]);
      expect((await call(h, `/v1/profiles/${c.publicUid}`, { token: a.token })).statusCode).toBe(404);
      await db.sql.query(`UPDATE users SET status = 6 WHERE id = $1`, [b.id]);
      expect((await call(h, `/v1/profiles/${b.publicUid}`, { token: a.token })).statusCode).toBe(404);
      expect((await call(h, `/v1/profiles/aaaaaaaaaaaaa`, { token: a.token })).statusCode).toBe(404);
      // The viewer's own id: no statement.
      const own = await call(h, `/v1/profiles/${a.publicUid}`, { token: a.token });
      expect([own.statusCode, statements(own)]).toEqual([404, 0]);
    });
  });

  describe('mutual likes at the same moment', () => {
    it('gives exactly 100 matches for 200 parallel mutual likes over 100 pairs, and one conversation event per person per match', async () => {
      const people = await Promise.all(Array.from({ length: 200 }, (_, i) => person(`P${i}`)));
      const pairs = Array.from({ length: 100 }, (_, i) => [people[2 * i]!, people[2 * i + 1]!] as const);
      const announcedBefore = pipeline.matches.announced;
      const responses = await Promise.all(pairs.flatMap(([a, b]) => [likeOf(a, b), likeOf(b, a)]));
      const results = responses.map((r) => resultOf(r));
      expect(results.filter((r) => r.result === 'matched')).toHaveLength(100);
      expect(results.filter((r) => r.result === 'liked')).toHaveLength(100);
      const matchIds = new Set(results.filter((r) => r.result === 'matched').map((r) => r.conversation!.id));
      expect(matchIds.size).toBe(100);
      for (const [a, b] of pairs) expect(await matchCount(a, b)).toBe(1);

      await until(() => pipeline.matches.announced - announcedBefore >= 100, 30_000);
      for (const p of people) {
        const events = eventsOf(realtime, p.publicUid, 'conversation');
        expect(events, p.publicUid).toHaveLength(1);
        expect(matchIds.has(events[0]!.id)).toBe(true);
        expect(events[0]!.d).toMatchObject({ reason: 'matched' });
      }
      // And a match push for each person.
      await until(async () => {
        const n = await h.redis.eval(`return #redis.call('KEYS', ARGV[1])`, 0, `${h.prefix}bull:push:send.match.*`);
        return Number(n) >= 200;
      });
    }, 60_000);
  });

  describe('quotas', () => {
    it('stops free likes at the plan value with quota and when they come back', async () => {
      await setPlanFeature('free', 'daily_likes', 3);
      try {
        const a = await person('Kit');
        const targets = Array.from({ length: 4 }, () => h.app.publicIds.user.encode(h.app.ids.nextId()));
        const response = await swipe(a, targets.map((target) => ({ target, action: 'like' })));
        const body = swipesResponseSchema.parse(response.json());
        expect(body.results.map((r) => r.result)).toEqual(['liked', 'liked', 'liked', 'quota']);
        const tomorrow = new Date(Math.floor(Date.now() / 86_400_000 + 1) * 86_400_000).toISOString();
        expect(body.quotas.likes).toEqual({ limit: 3, used: 3, resetsAt: tomorrow });
        // A test account is outside quotas.
        const tester = await person('Lex');
        await db.sql.query(`UPDATE users SET flags = 1 WHERE id = $1`, [tester.id]);
        await h.redis.del(h.app.keys.meVersion(tester.id));
        const free = swipesResponseSchema.parse((await swipe(tester, targets.map((target) => ({ target, action: 'like' })))).json());
        expect(free.results.every((r) => r.result === 'liked')).toBe(true);
        expect(free.quotas.likes?.limit).toBe(-1);
      } finally {
        await setPlanFeature('free', 'daily_likes', 25);
      }
    });

    it('takes super likes from the weekly quota, then from the wallet in one transaction, then answers quota', async () => {
      const a = await person('Mia');
      const targets = Array.from({ length: 4 }, () => h.app.publicIds.user.encode(h.app.ids.nextId()));
      await warm(a);
      const first = await swipe(a, [{ target: targets[0], action: 'superlike' }]);
      expect(resultOf(first).result).toBe('liked');
      expect(statements(first)).toBe(0);
      // The weekly one is spent and the wallet is empty: one statement found nothing to spend.
      const empty = await swipe(a, [{ target: targets[1], action: 'superlike' }]);
      expect(resultOf(empty).result).toBe('quota');
      expect(statements(empty)).toBe(1);
      expect(json(empty)['quotas']).toMatchObject({ superlikes: { limit: 1, used: 1 } });

      await db.sql.query(`INSERT INTO wallet_balances (user_id, item, store, balance) VALUES ($1, 1, 2, 2)`, [a.id]);
      const paid = await swipe(a, [{ target: targets[2], action: 'superlike', comment: 'Wow' }]);
      expect(resultOf(paid).result).toBe('liked');
      expect(statements(paid)).toBe(3);
      const target2 = h.app.publicIds.user.decodeId(targets[2]!)!;
      // The like row is durable at once, with its ledger row; the stream's copy inserts nothing later.
      const like = await row<{ id: string; kind: number; comment: string }>(db, `SELECT id::text, kind, comment FROM likes WHERE target_id = $1 AND actor_id = $2`, [target2, a.id]);
      expect(like).toMatchObject({ kind: 2, comment: 'Wow' });
      expect(await rows(db, `SELECT delta, balance_after, reason, store FROM wallet_ledger WHERE user_id = $1 AND ref_id = $2`, [a.id, like.id])).toEqual([
        { delta: -1, balance_after: 1, reason: 2, store: 2 },
      ]);
      await until(async () => Number((await row<{ n: string }>(db, `SELECT count(*)::text AS n FROM likes WHERE actor_id = $1 AND target_id = $2`, [a.id, target2])).n) === 1);
      // A super like already pending is not charged again.
      const repeat = await swipe(a, [{ target: targets[2], action: 'superlike' }]);
      expect(resultOf(repeat).result).toBe('duplicate');
      expect((await row<{ balance: number }>(db, `SELECT balance FROM wallet_balances WHERE user_id = $1`, [a.id])).balance).toBe(1);
    });

    it('refuses a whole request past the hourly cap, and a refused comment before anything happens', async () => {
      const a = await person('Nia');
      const passes = Array.from({ length: 20 }, () => ({ target: h.app.publicIds.user.encode(h.app.ids.nextId()), action: 'pass' }));
      for (let i = 0; i < 30; i += 1) expect((await swipe(a, passes)).statusCode).toBe(200);
      const over = await swipe(a, passes.slice(0, 1));
      expect(over.statusCode).toBe(429);
      expect(json(over)).toMatchObject({ code: 'rate_limited' });
      expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);

      const b = await person('Oli');
      await db.sql.query(`INSERT INTO banned_terms (term, match_kind, severity, scope) VALUES ('scamlink', 1, 3, 8)`);
      const version = await h.redis.incr(`${h.prefix}cfg:v`);
      await h.redis.publish(`${h.prefix}cfg:changed`, String(version));
      await until(() => h.app.cfg.peek()?.version === version, 5_000);
      const refused = await swipe(b, [
        { target: h.app.publicIds.user.encode(h.app.ids.nextId()), action: 'like' },
        { target: h.app.publicIds.user.encode(h.app.ids.nextId()), action: 'like', comment: 'visit scamlink now' },
      ]);
      expect(refused.statusCode).toBe(422);
      expect(json(refused)).toMatchObject({ code: 'text_refused' });
      expect(await h.redis.get(h.app.keys.quota('likes', b.id, new Date().toISOString().slice(0, 10).replaceAll('-', '')))).toBeNull();
    });

    it('lets only active accounts swipe', async () => {
      const snoozed = await person('Pia', { status: 4 });
      const onboarding = await seedUser(h, { status: 1 });
      const target = h.app.publicIds.user.encode(h.app.ids.nextId());
      expect(json(await swipe(snoozed, [{ target, action: 'like' }]))).toMatchObject({ code: 'snoozed' });
      expect(json(await swipe(onboarding, [{ target, action: 'like' }]))).toMatchObject({ code: 'onboarding_incomplete' });
      expect(json(await call(h, '/v1/likes', { token: snoozed.token }))).toMatchObject({ code: 'snoozed' });
    });
  });

  describe('who liked me', () => {
    async function photo(user: SeededUser, blurhash: string): Promise<void> {
      await db.sql.query(`INSERT INTO photos (id, user_id, position, status, width, height, blurhash, blob_ver) VALUES ($1, $2, 0, 3, 1080, 1350, $3, 1)`, [
        h.app.ids.nextId(),
        user.id,
        blurhash,
      ]);
    }

    it('shows a free plan blurhashes, super likes and the day\'s one open like, in one statement; see-likes the cards and comments in two', async () => {
      const me = await person('Quinn');
      const plain = await person('Ray');
      const open = await person('Sia');
      const superLiker = await person('Tom');
      const hidden = await person('Uma');
      await photo(plain, 'LKO2?U%2Tw=w]~RBVZRi};RPxuwH');
      await photo(open, 'L6PZfSi_.AyE_3t7t7R**0o#DgR4');
      await likeOf(plain, me, { comment: 'Hello Quinn' });
      await likeOf(open, me);
      await swipe(superLiker, [{ target: me.publicUid, action: 'superlike', item: { kind: 'prompt', ref: '3' }, comment: 'Great answer' }]);
      await likeOf(hidden, me);
      // The like writer tells me once the likes are durable: one event each, the super liker named, one push for all.
      await until(() => eventsOf(realtime, me.publicUid, 'like').length === 4);
      const likeEvents = eventsOf(realtime, me.publicUid, 'like');
      expect(likeEvents.map((e) => (e.d as { kind: string }).kind).sort()).toEqual(['like', 'like', 'like', 'superlike']);
      const superEvent = likeEvents.find((e) => (e.d as { kind: string }).kind === 'superlike')!;
      expect((superEvent.d as { from?: { name: string } }).from?.name).toBe('Tom');
      expect(likeEvents.filter((e) => e !== superEvent).every((e) => (e.d as { from?: unknown }).from === undefined)).toBe(true);
      expect(await h.redis.exists(`${h.prefix}bull:push:send.like.${me.id}`)).toBe(1);
      expect(jobs.jobs.filter((j) => j.queue === 'push')).toHaveLength(0);
      await db.sql.query(`UPDATE users SET status = 6 WHERE id = $1`, [hidden.id]);
      await warm(me);

      const page = await call(h, '/v1/likes', { token: me.token });
      expect(page.statusCode).toBe(200);
      expect(statements(page)).toBe(1);
      const body = likesPageSchema.parse(page.json());
      expect(body.total).toBe(4);
      expect(body.items).toHaveLength(3);
      // Super likes first, with the card.
      expect(body.items[0]).toMatchObject({ kind: 'superlike', liker: { id: superLiker.publicUid, superliked: true, likesYou: true } });
      expect(body.items[0]!.comment).toBeUndefined();
      const opened = body.items.filter((i) => i.kind === 'like' && i.liker);
      const blurred = body.items.filter((i) => i.kind === 'like' && !i.liker);
      expect(opened).toHaveLength(1);
      expect(blurred).toHaveLength(1);
      // A placeholder, never the liker's own blurhash (their card in the deck carries it, which would name them).
      expect(blurred[0]!.blurhash).toHaveLength(6);
      for (const hash of ['LKO2?U%2Tw=w]~RBVZRi};RPxuwH', 'L6PZfSi_.AyE_3t7t7R**0o#DgR4']) expect(blurred[0]!.blurhash).not.toBe(hash);
      const shownHashes = [...opened, body.items[0]!].flatMap((i) => i.liker?.photos.map((p) => p.blurhash) ?? []);
      expect(shownHashes).not.toContain(blurred[0]!.blurhash);
      // The reveal stays the same for the day.
      const again = likesPageSchema.parse((await call(h, '/v1/likes', { token: me.token })).json());
      expect(again.items.find((i) => i.kind === 'like' && i.liker)?.liker?.id).toBe(opened[0]!.liker!.id);

      // see-likes (a plus subscription in this store): every card, the liked item and the comment.
      await db.sql.query(`INSERT INTO subscriptions (user_id, started_at, expires_at, plan_id, store, status) VALUES ($1, now(), now() + interval '30 days', 2, 0, 4)`, [me.id]);
      await h.app.cache.del(h.app.keys.entitlements(me.id, 2));
      await until(async () => Number((await row<{ n: string }>(db, `SELECT count(*)::text AS n FROM likes WHERE target_id = $1`, [me.id])).n) === 4);
      await call(h, '/v1/likes', { token: me.token });
      const paid = await call(h, '/v1/likes', { token: me.token });
      expect(statements(paid)).toBe(2);
      const full = likesPageSchema.parse(paid.json());
      expect(full.items.every((i) => i.liker)).toBe(true);
      expect(full.items[0]).toMatchObject({ kind: 'superlike', item: { kind: 'prompt', ref: '3' }, comment: 'Great answer' });
      expect(full.items.find((i) => i.liker?.id === plain.publicUid)).toMatchObject({ comment: 'Hello Quinn', liker: { likesYou: true } });
      // Pages of one follow each other to the end, each liker once.
      const walked: string[] = [];
      let cursor: string | null = null;
      do {
        const pageOfOne = likesPageSchema.parse((await call(h, `/v1/likes?limit=1${cursor ? `&cursor=${cursor}` : ''}`, { token: me.token })).json());
        walked.push(...pageOfOne.items.map((i) => i.liker!.id));
        cursor = pageOfOne.nextCursor;
      } while (cursor);
      expect(walked).toEqual(full.items.map((i) => i.liker!.id));
      expect((await call(h, '/v1/likes?cursor=bad!', { token: me.token })).statusCode).toBe(400);

      // A pass on a liker takes them off the list; a like back is a match.
      await swipe(me, [{ target: plain.publicUid, action: 'pass' }]);
      expect(likesPageSchema.parse((await call(h, '/v1/likes', { token: me.token })).json()).total).toBe(3);
      expect(resultOf(await likeOf(me, open)).result).toBe('matched');
      const after = likesPageSchema.parse((await call(h, '/v1/likes', { token: me.token })).json());
      expect(after.items.map((i) => i.liker?.id)).toEqual([superLiker.publicUid]);
    });
  });

  describe('Second Look', () => {
    it('keeps passed likers: placeholders on the free plan, cards and what they liked with second_look, a like back matches', async () => {
      const me = await person('Vera');
      const plain = await person('Will');
      const superLiker = await person('Xan');
      await likeOf(plain, me, { comment: 'Hi Vera' });
      await swipe(superLiker, [{ target: me.publicUid, action: 'superlike' }]);
      await warm(me);
      expect(resultOf(await swipe(me, [{ target: plain.publicUid, action: 'pass' }])).result).toBe('passed');
      expect(resultOf(await swipe(me, [{ target: superLiker.publicUid, action: 'pass' }])).result).toBe('passed');
      expect(likesPageSchema.parse((await call(h, '/v1/likes', { token: me.token })).json()).total).toBe(0);

      // The free plan: the count and placeholders, nobody named, one statement.
      const free = await call(h, '/v1/likes/second-look', { token: me.token });
      expect(free.statusCode).toBe(200);
      expect(statements(free)).toBe(1);
      const blurred = likesPageSchema.parse(free.json());
      expect(blurred.total).toBe(2);
      expect(blurred.items).toHaveLength(2);
      expect(blurred.items.every((i) => !i.liker && i.blurhash?.length === 6 && i.kind === 'like' && !i.comment)).toBe(true);
      expect((await call(h, `/v1/profiles/${plain.publicUid}`, { token: me.token })).json<{ likesYou?: boolean }>().likesYou).toBeFalsy();

      // second_look (a plus subscription in this store): the cards, the newest pass first, with the comment and the kind.
      await db.sql.query(`INSERT INTO subscriptions (user_id, started_at, expires_at, plan_id, store, status) VALUES ($1, now(), now() + interval '30 days', 2, 0, 4)`, [me.id]);
      await h.app.cache.del(h.app.keys.entitlements(me.id, 2));
      await until(async () => Number((await row<{ n: string }>(db, `SELECT count(*)::text AS n FROM likes WHERE target_id = $1`, [me.id])).n) === 2);
      await call(h, '/v1/likes/second-look', { token: me.token });
      const paid = await call(h, '/v1/likes/second-look', { token: me.token });
      expect(statements(paid)).toBe(2);
      const open = likesPageSchema.parse(paid.json());
      expect(open.items.map((i) => i.liker?.id)).toEqual([superLiker.publicUid, plain.publicUid]);
      expect(open.items[0]).toMatchObject({ kind: 'superlike', liker: { likesYou: true, superliked: true } });
      expect(open.items[1]).toMatchObject({ kind: 'like', comment: 'Hi Vera', liker: { likesYou: true } });
      expect((await call(h, `/v1/profiles/${plain.publicUid}`, { token: me.token })).json()).toMatchObject({ likesYou: true });
      const first = likesPageSchema.parse((await call(h, '/v1/likes/second-look?limit=1', { token: me.token })).json());
      expect(first.items.map((i) => i.liker?.id)).toEqual([superLiker.publicUid]);
      const second = likesPageSchema.parse((await call(h, `/v1/likes/second-look?limit=1&cursor=${first.nextCursor}`, { token: me.token })).json());
      expect(second.items.map((i) => i.liker?.id)).toEqual([plain.publicUid]);
      expect(second.nextCursor).toBeNull();
      expect((await call(h, '/v1/likes/second-look?cursor=bad!', { token: me.token })).statusCode).toBe(400);

      // A like from Second Look is a match; a pass from it is final.
      expect(resultOf(await likeOf(me, plain)).result).toBe('matched');
      expect(resultOf(await swipe(me, [{ target: superLiker.publicUid, action: 'pass' }])).result).toBe('passed');
      const after = likesPageSchema.parse((await call(h, '/v1/likes/second-look', { token: me.token })).json());
      expect(after).toMatchObject({ total: 0, items: [], nextCursor: null });
    });
  });

  describe('comment cautions', () => {
    it('gives each comment its caution on read, on the likes page and in Second Look, banned terms included', async () => {
      await db.sql.query(`INSERT INTO banned_terms (term, match_kind, severity, scope) VALUES ('harshcomment', 2, 2, 8), ('doubtcomment', 2, 1, 8)`);
      const version = await h.redis.incr(`${h.prefix}cfg:v`);
      await h.redis.publish(`${h.prefix}cfg:changed`, String(version));
      await until(() => h.app.cfg.peek()?.version === version, 5_000);
      const me = await person('Yara');
      const cases: [comment: string, caution: string | null][] = [
        ['Double your money with my USDT plan', 'money'],
        ['More photos at yarafan.example.com', 'link'],
        ['Text me on +90 532 123 45 67', 'contact'],
        ['you harshcomment', 'harsh'],
        ['a doubtcomment here', 'harsh'],
        ['Lovely smile', null],
      ];
      const likers: SeededUser[] = [];
      for (const [i, [comment]] of cases.entries()) {
        const liker = await person(`Liker${i}`);
        likers.push(liker);
        expect(resultOf(await likeOf(liker, me, { comment })).result, comment).toBe('liked');
      }
      await db.sql.query(`INSERT INTO subscriptions (user_id, started_at, expires_at, plan_id, store, status) VALUES ($1, now(), now() + interval '30 days', 2, 0, 4)`, [me.id]);
      await h.app.cache.del(h.app.keys.entitlements(me.id, 2));
      await until(async () => Number((await row<{ n: string }>(db, `SELECT count(*)::text AS n FROM likes WHERE target_id = $1`, [me.id])).n) === cases.length);
      await warm(me);
      await call(h, '/v1/likes', { token: me.token });
      const page = await call(h, '/v1/likes', { token: me.token });
      expect(page.statusCode, page.body).toBe(200);
      // No statement more than the comments' own read.
      expect(statements(page)).toBe(2);
      const items = likesPageSchema.parse(page.json()).items;
      for (const [i, [comment, caution]] of cases.entries()) {
        const item = items.find((it) => it.liker?.id === likers[i]!.publicUid);
        expect(item, comment).toMatchObject({ comment });
        if (caution === null) expect(item, comment).not.toHaveProperty('caution');
        else expect(item?.caution, comment).toBe(caution);
      }
      // Passed, the likers move to Second Look with the same cautions.
      const passes = await swipe(me, likers.map((l) => ({ target: l.publicUid, action: 'pass' })));
      expect(passes.statusCode, passes.body).toBe(200);
      const second = likesPageSchema.parse((await call(h, '/v1/likes/second-look', { token: me.token })).json()).items;
      for (const [i, [comment, caution]] of cases.entries()) {
        const item = second.find((it) => it.liker?.id === likers[i]!.publicUid);
        expect(item, comment).toMatchObject({ comment });
        if (caution === null) expect(item, comment).not.toHaveProperty('caution');
        else expect(item?.caution, comment).toBe(caution);
      }
      // A placeholder carries neither the comment nor its caution.
      await db.sql.query(`DELETE FROM subscriptions WHERE user_id = $1`, [me.id]);
      await h.app.cache.del(h.app.keys.entitlements(me.id, 2));
      const blurred = likesPageSchema.parse((await call(h, '/v1/likes/second-look', { token: me.token })).json()).items;
      expect(blurred.length).toBe(cases.length);
      for (const item of blurred) {
        expect(item).not.toHaveProperty('comment');
        expect(item).not.toHaveProperty('caution');
      }
    });
  });

  describe('quick passes', () => {
    it('keeps a quick pass of someone who had not liked the passer, lists it per plan in one statement, and forgets it on a like or a block', async () => {
      const me = await person('Quinn');
      const first = await person('Rhea');
      const second = await person('Saul');
      const liker = await person('Tara');
      const slow = await person('Uma');
      const liked = await person('Vic');
      await likeOf(liker, me);
      await warm(me);
      await warm(slow);

      // Two quick passes on people who never liked: kept. A quick pass on a pending liker goes to Second Look's likers
      // as before; a pass without the flag keeps nothing; the flag on a like means nothing.
      const passes = await swipe(me, [
        { target: first.publicUid, action: 'pass', quick: true },
        { target: liker.publicUid, action: 'pass', quick: true },
        { target: slow.publicUid, action: 'pass' },
        { target: liked.publicUid, action: 'like', quick: true },
      ]);
      expect(passes.statusCode, passes.body).toBe(200);
      expect(swipesResponseSchema.parse(passes.json()).results.map((r) => r.result)).toEqual(['passed', 'passed', 'passed', 'liked']);
      expect(statements(passes)).toBe(0);
      await new Promise((resolve) => setTimeout(resolve, 5));
      const later = await swipe(me, [{ target: second.publicUid, action: 'pass', quick: true }]);
      expect(statements(later)).toBe(0);
      expect((await h.redis.zrange(h.app.keys.quickPasses(me.id), '0', '-1')).sort()).toEqual([first.id, second.id].sort());
      expect(likesPageSchema.parse((await call(h, '/v1/likes/second-look?kind=likers', { token: me.token })).json()).total).toBe(1);
      expect(likesPageSchema.parse((await call(h, '/v1/likes/second-look', { token: me.token })).json()).total).toBe(1);

      // Nobody passed quickly: no statement.
      const empty = await call(h, '/v1/likes/second-look?kind=quick', { token: slow.token });
      expect(empty.statusCode, empty.body).toBe(200);
      expect(statements(empty)).toBe(0);
      expect(quickPassesPageSchema.parse(empty.json())).toEqual({ total: 0, items: [], nextCursor: null });

      // The free plan: the count and placeholders, one statement.
      const free = await call(h, '/v1/likes/second-look?kind=quick', { token: me.token });
      expect(free.statusCode, free.body).toBe(200);
      expect(statements(free)).toBe(1);
      const blurred = quickPassesPageSchema.parse(free.json());
      expect(blurred.total).toBe(2);
      expect(blurred.items).toHaveLength(2);
      expect(blurred.items.every((i) => !i.card && i.blurhash?.length === 6 && i.at.length > 0)).toBe(true);

      // second_look: the cards, the newest pass first, still one statement; pages by cursor.
      await db.sql.query(`INSERT INTO subscriptions (user_id, started_at, expires_at, plan_id, store, status) VALUES ($1, now(), now() + interval '30 days', 2, 0, 4)`, [me.id]);
      await h.app.cache.del(h.app.keys.entitlements(me.id, 2));
      await call(h, '/v1/likes/second-look?kind=quick', { token: me.token });
      const paid = await call(h, '/v1/likes/second-look?kind=quick', { token: me.token });
      expect(statements(paid)).toBe(1);
      const open = quickPassesPageSchema.parse(paid.json());
      expect(open.items.map((i) => i.card?.id)).toEqual([second.publicUid, first.publicUid]);
      expect(open.items.every((i) => !i.blurhash)).toBe(true);
      const page1 = quickPassesPageSchema.parse((await call(h, '/v1/likes/second-look?kind=quick&limit=1', { token: me.token })).json());
      expect(page1.items.map((i) => i.card?.id)).toEqual([second.publicUid]);
      const page2 = quickPassesPageSchema.parse((await call(h, `/v1/likes/second-look?kind=quick&limit=1&cursor=${page1.nextCursor}`, { token: me.token })).json());
      expect(page2.items.map((i) => i.card?.id)).toEqual([first.publicUid]);
      expect(page2.nextCursor).toBeNull();
      expect((await call(h, '/v1/likes/second-look?kind=quick&cursor=bad!', { token: me.token })).statusCode).toBe(400);
      expect((await call(h, '/v1/likes/second-look?kind=other', { token: me.token })).statusCode).toBe(400);

      // A like of the person, from anywhere, and a block take them out.
      expect(resultOf(await likeOf(me, second)).result).toBe('liked');
      expect((await call(h, '/v1/blocks', { method: 'POST', token: me.token, body: { target: first.publicUid } })).statusCode).toBe(204);
      expect(quickPassesPageSchema.parse((await call(h, '/v1/likes/second-look?kind=quick', { token: me.token })).json())).toEqual({ total: 0, items: [], nextCursor: null });
    });

    it('ignores the flag while deck.quick_pass_ms is 0', async () => {
      const me = await person('Wes');
      const other = await person('Xia');
      await warm(me);
      await db.sql.query(`INSERT INTO public.app_config (key, value) VALUES ('deck.quick_pass_ms', '0'::jsonb) ON CONFLICT (key) DO UPDATE SET value = '0'::jsonb`);
      await setAppConfig(h, 'deck.quick_pass_ms', 0);
      try {
        expect(h.app.cfg.get().app['deck.quick_pass_ms']).toBe(0);
        expect(resultOf(await swipe(me, [{ target: other.publicUid, action: 'pass', quick: true }])).result).toBe('passed');
        expect(await h.redis.exists(h.app.keys.quickPasses(me.id))).toBe(0);
      } finally {
        await db.sql.query(`DELETE FROM public.app_config WHERE key = 'deck.quick_pass_ms'`);
        await setAppConfig(h, 'deck.quick_pass_ms', null);
      }
      expect(h.app.cfg.get().app['deck.quick_pass_ms']).toBe(1_500);
    });
  });

  describe('decision counters', () => {
    beforeAll(async () => {
      // `sb:ids` as the quality job's rebuild leaves it with nobody shadowbanned (only its member 0): the script counts.
      await replaceShadowbanned(h.app.redis, h.app.keys, []);
    });

    /**
     * The kv-core round trips `run` makes: one list of command names per pipeline or MULTI sent, one per command sent
     * alone; a call of the counting script (the one EVALSHA naming `pq:all`) is listed as `pq`.
     */
    async function coreTrips(run: () => Promise<unknown>): Promise<string[][]> {
      const redis = h.app.redis;
      const original = redis.sendCommand;
      const trips: string[][] = [];
      const byStream = new Map<object, string[]>();
      redis.sendCommand = function (this: typeof redis, ...args: Parameters<typeof original>) {
        const [command, stream] = args as unknown as [{ name: string; args: unknown[] }, object | undefined];
        const name = command.args.some((arg) => String(arg) === h.app.keys.decisionsAll()) ? 'pq' : command.name;
        if (stream) {
          let trip = byStream.get(stream);
          if (!trip) {
            trip = [];
            byStream.set(stream, trip);
            trips.push(trip);
          }
          trip.push(name);
        } else trips.push([name]);
        return original.apply(this, args);
      };
      try {
        await run();
      } finally {
        redis.sendCommand = original;
      }
      return trips;
    }

    /** Puts people at the end of a swiper's deck queue (kv-cache), as a refill does. */
    async function deal(who: SeededUser, ...people: SeededUser[]): Promise<void> {
      await h.app.cache.rpush(h.app.keys.deckQueue(who.id), ...people.map((p) => p.id));
    }

    /** Runs `run` while every kv-cache pipeline that takes people out of a deck queue fails as a whole. */
    async function deckDown<T>(run: () => Promise<T>): Promise<T> {
      const cache = h.app.cache;
      const original = cache.pipeline;
      cache.pipeline = function (this: typeof cache, ...args: Parameters<typeof original>) {
        const queued = original.apply(this, args);
        const lrem = queued.lrem.bind(queued) as (...values: unknown[]) => unknown;
        const exec = queued.exec.bind(queued);
        let deck = false;
        Object.assign(queued, {
          lrem: (...values: unknown[]) => {
            deck = true;
            lrem(...values);
            return queued;
          },
          exec: () => (deck ? Promise.reject(new Error('kv-cache is down')) : exec()),
        });
        return queued;
      };
      try {
        return await run();
      } finally {
        delete (cache as { pipeline?: unknown }).pipeline;
        if (cache.pipeline !== original) cache.pipeline = original;
      }
    }

    const counters = (who: SeededUser) => h.redis.hgetall(h.app.keys.decisions(who.id));
    const everyone = async () => {
      const all = await h.redis.hgetall(h.app.keys.decisionsAll());
      const sum = (field: string) => Object.entries(all).reduce((n, [key, value]) => (key.endsWith(`:${field}`) ? n + Number(value) : n), 0);
      return { r: sum('r'), l: sum('l'), m: sum('m'), g: sum('g') };
    };
    /** Everything under `pq:` (each key with its content), to show a batch wrote none of it. */
    const decisionKeys = async () => {
      const found = (await h.redis.keys(`${h.prefix}pq:*`)).sort();
      return Promise.all(
        found.map(async (key) => [key, (await h.redis.type(key)) === 'set' ? (await h.redis.smembers(key)).sort() : await h.redis.hgetall(key)] as const),
      );
    };
    /** The swiper's swipes in the hour `hour` and the next one (`sp:sw`, the like-burst detector's): a test takes less than an hour. */
    const hourSwipes = async (who: SeededUser, hour: number) =>
      Number((await h.redis.hget(h.app.keys.spamSwipes(who.id, hour), 'n')) ?? 0) + Number((await h.redis.hget(h.app.keys.spamSwipes(who.id, hour + 1), 'n')) ?? 0);
    const week = () => likeWeek(Date.now());

    it('counts both sides of each accepted swipe on a dealt card and everyone’s, in the counter MULTI: no statement, no round trip of its own', async () => {
      const me = await person('Darya');
      const [b, c, d] = [await person('Bahar'), await person('Cyra'), await person('Dena')];
      await warm(me);
      await deal(me, b, c, d);
      const before = await everyone();

      let response: Awaited<ReturnType<typeof swipe>> | undefined;
      const trips = await coreTrips(async () => {
        response = await swipe(me, [
          { target: b.publicUid, action: 'like' },
          { target: c.publicUid, action: 'superlike' },
          { target: d.publicUid, action: 'pass' },
        ]);
      });
      expect(response!.statusCode, response!.body).toBe(200);
      expect(swipesResponseSchema.parse(response!.json()).results.map((r) => r.result)).toEqual(['liked', 'liked', 'passed']);
      expect(statements(response!)).toBe(0);
      // One script call, sent inside the MULTI of the day counters and the hour of swipes; no trip of its own.
      const withScript = trips.filter((trip) => trip.includes('pq'));
      expect(withScript).toHaveLength(1);
      expect(withScript[0]![0]).toBe('multi');
      expect(withScript[0]).toContain('incrby');
      expect(withScript[0]!.filter((name) => name === 'pq')).toHaveLength(1);
      // The MULTI that carries it is the one of the day counters (the only one with INCRBY).
      expect(trips.filter((trip) => trip.includes('incrby'))).toEqual(withScript);

      const w = String(week());
      // The three decisions here; the pass of `warm` (an id that is no person, in no deck) counted none.
      expect(await counters(me)).toEqual({ [`${w}:m`]: '3', [`${w}:g`]: '2' });
      expect(await counters(b)).toEqual({ [`${w}:r`]: '1', [`${w}:l`]: '1' });
      expect(await counters(c)).toEqual({ [`${w}:r`]: '1', [`${w}:l`]: '1' });
      expect(await counters(d)).toEqual({ [`${w}:r`]: '1' });
      const after = await everyone();
      expect({ r: after.r - before.r, l: after.l - before.l, m: after.m - before.m, g: after.g - before.g }).toEqual({ r: 3, l: 2, m: 3, g: 2 });
      expect(await h.redis.smismember(h.app.keys.decisionsDirty(), me.id, b.id, c.id, d.id)).toEqual([1, 1, 1, 1]);
      const ttl = await h.redis.ttl(h.app.keys.decisions(b.id));
      expect(ttl).toBeGreaterThan(DECISIONS_TTL_SECONDS - 60);
      expect(ttl).toBeLessThanOrEqual(DECISIONS_TTL_SECONDS);

      // A resend and a quota refusal are no decisions (the refused card stays in the deck).
      const resent = await swipe(me, [{ target: b.publicUid, action: 'like' }]);
      expect(resultOf(resent).result).toBe('duplicate');
      const e = await person('Elnaz');
      await deal(me, e);
      await h.redis.set(h.app.keys.quota('likes', me.id, utcDay(Date.now())), '1000000', 'EX', 3_600);
      try {
        expect(resultOf(await swipe(me, [{ target: e.publicUid, action: 'like' }])).result).toBe('quota');
      } finally {
        await h.redis.del(h.app.keys.quota('likes', me.id, utcDay(Date.now())));
      }
      expect(await h.app.cache.lrange(h.app.keys.deckQueue(me.id), 0, -1)).toEqual([e.id]);
      expect(await counters(b)).toEqual({ [`${w}:r`]: '1', [`${w}:l`]: '1' });
      expect(await counters(e)).toEqual({});
      expect(await counters(me)).toEqual({ [`${w}:m`]: '3', [`${w}:g`]: '2' });
    });

    it('counts a pass on a dealt card once: the same pass again in a second request counts nothing there, the hour still does', async () => {
      const me = await person('Golnar');
      const t = await person('Hasti');
      await warm(me);
      await deal(me, t);
      const hour = spamHour(Date.now());
      const swipesBefore = await hourSwipes(me, hour);
      expect(resultOf(await swipe(me, [{ target: t.publicUid, action: 'pass' }])).result).toBe('passed');
      const w = String(week());
      expect(await counters(t)).toEqual({ [`${w}:r`]: '1' });
      expect(await counters(me)).toEqual({ [`${w}:m`]: '1' });

      const before = await decisionKeys();
      const trips = await coreTrips(async () => expect(resultOf(await swipe(me, [{ target: t.publicUid, action: 'pass' }])).result).toBe('passed'));
      expect(await counters(t)).toEqual({ [`${w}:r`]: '1' });
      expect(await counters(me)).toEqual({ [`${w}:m`]: '1' });
      expect(await decisionKeys()).toEqual(before);
      // No script sent; the day counters and the hour of swipes count both passes as before.
      expect(trips.some((trip) => trip.includes('pq'))).toBe(false);
      expect(trips.filter((trip) => trip.includes('incrby'))).toHaveLength(1);
      expect((await hourSwipes(me, hour)) - swipesBefore).toBe(2);
    });

    it('counts nothing for a pass on an id that is no person: no pq key for it, nothing under pq: at all', async () => {
      const me = await person('Ilka');
      await warm(me);
      const stranger = h.app.ids.nextId();
      // The id decodes; a pass on it is accepted as any pass is.
      const before = await decisionKeys();
      const response = await swipe(me, [{ target: h.app.publicIds.user.encode(stranger), action: 'pass' }]);
      expect(resultOf(response).result).toBe('passed');
      expect(statements(response)).toBe(0);
      expect(await h.redis.exists(h.app.keys.decisions(stranger))).toBe(0);
      expect(await h.redis.sismember(h.app.keys.decisionsDirty(), stranger)).toBe(0);
      expect(await decisionKeys()).toEqual(before);
    });

    it('counts nothing for a like or a pass on someone not in the deck queue (Explore, an opened profile), whose swipes still stand', async () => {
      const me = await person('Jaleh');
      const [dealt, x, y] = [await person('Kimia'), await person('Lale'), await person('Mina')];
      await warm(me);
      // Someone else is in the deck; the two swiped are not (met in Explore).
      await deal(me, dealt);
      const before = await decisionKeys();
      const hour = spamHour(Date.now());
      const swipesBefore = await hourSwipes(me, hour);
      const response = await swipe(me, [
        { target: x.publicUid, action: 'like' },
        { target: y.publicUid, action: 'pass' },
      ]);
      expect(swipesResponseSchema.parse(response.json()).results.map((r) => r.result)).toEqual(['liked', 'passed']);
      for (const who of [me, x, y, dealt]) expect(await counters(who), who.publicUid).toEqual({});
      expect(await decisionKeys()).toEqual(before);
      expect(await h.app.cache.lrange(h.app.keys.deckQueue(me.id), 0, -1)).toEqual([dealt.id]);
      // The hour of swipes counts them as before.
      expect((await hourSwipes(me, hour)) - swipesBefore).toBe(2);
      // The like stands: the pair matches when the other likes back.
      expect(resultOf(await likeOf(x, me)).result).toBe('matched');
    });

    it('counts no decision of a batch whose deck pipeline failed, and still answers 200', async () => {
      const me = await person('Nasim');
      const [a, b] = [await person('Omid'), await person('Pari')];
      await warm(me);
      await deal(me, a, b);
      const before = await decisionKeys();
      const response = await deckDown(() =>
        swipe(me, [
          { target: a.publicUid, action: 'pass' },
          { target: b.publicUid, action: 'like' },
        ]),
      );
      expect(response.statusCode, response.body).toBe(200);
      expect(swipesResponseSchema.parse(response.json()).results.map((r) => r.result)).toEqual(['passed', 'liked']);
      expect(statements(response)).toBe(0);
      expect(h.logs.some((line) => line.includes('swipes: deck not updated'))).toBe(true);
      for (const who of [me, a, b]) expect(await counters(who), who.publicUid).toEqual({});
      expect(await decisionKeys()).toEqual(before);
      // Nothing was taken out of the queue.
      expect(await h.app.cache.lrange(h.app.keys.deckQueue(me.id), 0, -1)).toEqual([a.id, b.id]);
    });

    it('counts nothing for a test account or a shadowbanned swiper, whose swipes still stand', async () => {
      const tester = await person('Tara');
      await h.db.sql.query(`UPDATE users SET flags = 1 WHERE id = $1`, [tester.id]);
      const shadowed = await person('Shiva');
      const [x, y] = [await person('Xena'), await person('Yara')];
      await h.redis.sadd(h.app.keys.shadowbanned(), shadowed.id);
      await warm(shadowed);
      await deal(tester, x, y);
      await deal(shadowed, x, y);
      const before = await everyone();

      const tested = await swipe(tester, [
        { target: x.publicUid, action: 'like' },
        { target: y.publicUid, action: 'pass' },
      ]);
      expect(swipesResponseSchema.parse(tested.json()).results.map((r) => r.result)).toEqual(['liked', 'passed']);
      const shadowSwipe = await swipe(shadowed, [
        { target: x.publicUid, action: 'like' },
        { target: y.publicUid, action: 'pass' },
      ]);
      expect(swipesResponseSchema.parse(shadowSwipe.json()).results.map((r) => r.result)).toEqual(['liked', 'passed']);
      expect(statements(shadowSwipe)).toBe(0);

      for (const who of [tester, shadowed, x, y]) expect(await counters(who), who.publicUid).toEqual({});
      expect(await everyone()).toEqual(before);
      expect(await h.redis.smismember(h.app.keys.decisionsDirty(), tester.id, shadowed.id, x.id, y.id)).toEqual([0, 0, 0, 0]);

      // The shadowban lifted (the set keeps its member 0): counted again.
      await h.redis.srem(h.app.keys.shadowbanned(), shadowed.id);
      expect(await h.redis.smembers(h.app.keys.shadowbanned())).toEqual(['0']);
      const z = await person('Zhila');
      await deal(shadowed, z);
      expect(resultOf(await swipe(shadowed, [{ target: z.publicUid, action: 'pass' }])).result).toBe('passed');
      expect(await counters(z)).toEqual({ [`${week()}:r`]: '1' });
    });
  });

  describe('daily show cap', () => {
    async function refillConfig(): Promise<Record<string, unknown>> {
      return (await row<{ value: Record<string, unknown> }>(db, `SELECT value FROM public.app_config WHERE key = 'deck.refill'`, [])).value;
    }

    /** How many cache pipelines `run` opens (each one round trip). */
    async function cachePipelines(run: () => Promise<unknown>): Promise<number> {
      const cache = h.app.cache;
      const original = cache.pipeline;
      let opened = 0;
      cache.pipeline = function (this: typeof cache, ...args: Parameters<typeof original>) {
        opened += 1;
        return original.apply(this, args);
      };
      try {
        await run();
      } finally {
        delete (cache as { pipeline?: unknown }).pipeline;
        if (cache.pipeline !== original) cache.pipeline = original;
      }
      return opened;
    }

    it('counts a show of each person swiped in the deck pipeline only while the cap is on, and never fails a swipe for it', async () => {
      const me = await person('Yusuf');
      const other = await person('Zoe');
      const a = await person('Aram');
      const b = await person('Bita');
      const c = await person('Cyrus');
      await warm(me);
      await warm(other);
      const stored = await refillConfig();
      const showKeys = async () => (await h.app.cache.keys(`${h.app.keys.showCounts(utcDay(Date.now()), 0).slice(0, -1)}*`)).length;

      // Off (0): nothing written.
      expect(stored['daily_show_cap'] ?? 0).toBe(0);
      const before = await showKeys();
      const offTrips = await cachePipelines(async () => expect(resultOf(await swipe(me, [{ target: a.publicUid, action: 'pass' }])).result).toBe('passed'));
      expect(await showKeys()).toBe(before);
      expect((await readShowCounts(h.app.cache, h.app.keys, [a.id], Date.now())).size).toBe(0);

      await setAppConfig(h, 'deck.refill', { ...stored, daily_show_cap: 50 });
      try {
        // On: the same pipelines (no round trip of its own), one show per person swiped.
        const onTrips = await cachePipelines(async () => expect(resultOf(await swipe(me, [{ target: b.publicUid, action: 'pass' }])).result).toBe('passed'));
        expect(onTrips).toBe(offTrips);
        const liked = await swipe(me, [{ target: c.publicUid, action: 'like' }]);
        expect(resultOf(liked).result).toBe('liked');
        expect(statements(liked)).toBe(0);
        await swipe(other, [
          { target: b.publicUid, action: 'like' },
          { target: c.publicUid, action: 'pass' },
        ]);
        const counts = await readShowCounts(h.app.cache, h.app.keys, [a.id, b.id, c.id], Date.now());
        expect(Object.fromEntries(counts)).toEqual({ [b.id]: 2, [c.id]: 2 });
        const ttl = await h.app.cache.ttl(h.app.keys.showCounts(utcDay(Date.now()), showBucket(b.id)));
        expect(ttl).toBeGreaterThan(172_700);
        expect(ttl).toBeLessThanOrEqual(172_800);

        // A Valkey error on the counter is logged; the swipe stands.
        const brokenKey = h.app.keys.showCounts(utcDay(Date.now()), showBucket(a.id));
        await h.app.cache.del(brokenKey);
        await h.app.cache.set(brokenKey, 'not a hash');
        try {
          const broken = await swipe(other, [{ target: a.publicUid, action: 'pass' }]);
          expect(resultOf(broken).result).toBe('passed');
          expect(h.logs.some((line) => line.includes('swipes: shows not counted'))).toBe(true);
        } finally {
          await h.app.cache.del(brokenKey);
        }
      } finally {
        await setAppConfig(h, 'deck.refill', stored);
      }
    });
  });

  describe('profile views', () => {
    it('keeps who opened a profile, placeholders on the free plan and cards with profile_views; incognito and blocked viewers are left out', async () => {
      const me = await person('Dina');
      const fromDeck = await person('Emre');
      const fromList = await person('Fara');
      const hidden = await person('Gus');
      const blocked = await person('Hale');
      const looked = await person('Ivo');
      expect(resultOf(await swipe(fromDeck, [{ target: me.publicUid, action: 'pass', opened: true }])).result).toBe('passed');
      // A swipe on a card that was not opened is no view.
      await swipe(looked, [{ target: me.publicUid, action: 'pass' }]);
      expect((await call(h, `/v1/profiles/${me.publicUid}`, { token: fromList.token })).statusCode).toBe(200);
      // A viewer in incognito leaves no view; one who blocks (or is blocked) leaves the list.
      await db.sql.query(`INSERT INTO subscriptions (user_id, started_at, expires_at, plan_id, store, status) VALUES ($1, now(), now() + interval '30 days', 2, 0, 4)`, [hidden.id]);
      await h.app.cache.del(h.app.keys.entitlements(hidden.id, 2));
      const incognito = await call(h, '/v1/me/settings', { method: 'PATCH', token: hidden.token, body: { incognito: true } });
      expect(incognito.statusCode, incognito.body).toBe(200);
      await swipe(hidden, [{ target: me.publicUid, action: 'like', opened: true }]);
      await swipe(blocked, [{ target: me.publicUid, action: 'pass', opened: true }]);
      expect((await call(h, '/v1/blocks', { method: 'POST', token: me.token, body: { target: blocked.publicUid } })).statusCode).toBe(204);
      await warm(me);

      const free = await call(h, '/v1/views', { token: me.token });
      expect(free.statusCode).toBe(200);
      expect(statements(free)).toBe(1);
      const blurred = viewsPageSchema.parse(free.json());
      expect(blurred.total).toBe(2);
      expect(blurred.items).toHaveLength(2);
      expect(blurred.items.every((i) => !i.viewer && i.blurhash?.length === 6)).toBe(true);

      await db.sql.query(`INSERT INTO subscriptions (user_id, started_at, expires_at, plan_id, store, status) VALUES ($1, now(), now() + interval '30 days', 2, 0, 4)`, [me.id]);
      await h.app.cache.del(h.app.keys.entitlements(me.id, 2));
      const open = viewsPageSchema.parse((await call(h, '/v1/views', { token: me.token })).json());
      expect(open.items.map((i) => i.viewer?.id)).toEqual([fromList.publicUid, fromDeck.publicUid]);
      const first = viewsPageSchema.parse((await call(h, '/v1/views?limit=1', { token: me.token })).json());
      const second = viewsPageSchema.parse((await call(h, `/v1/views?limit=1&cursor=${first.nextCursor}`, { token: me.token })).json());
      expect([...first.items, ...second.items].map((i) => i.viewer?.id)).toEqual([fromList.publicUid, fromDeck.publicUid]);
      expect(second.nextCursor).toBeNull();
      expect((await call(h, '/v1/views?cursor=bad!', { token: me.token })).statusCode).toBe(400);
    });
  });

  describe('priority likes', () => {
    it('puts a like sent with priority_likes first in the likes, after super likes, and pages through it', async () => {
      const me = await person('Yara');
      const early = await person('Zed');
      const premium = await person('Abe');
      const late = await person('Bea');
      const superLiker = await person('Cyd');
      await db.sql.query(`INSERT INTO subscriptions (user_id, started_at, expires_at, plan_id, store, status) VALUES ($1, now(), now() + interval '30 days', 3, 0, 4)`, [premium.id]);
      await likeOf(early, me);
      expect(resultOf(await likeOf(premium, me)).result).toBe('liked');
      await likeOf(late, me);
      await swipe(superLiker, [{ target: me.publicUid, action: 'superlike' }]);
      expect(await h.redis.zscore(h.app.keys.likesPriority(me.id), premium.id)).not.toBeNull();
      expect(await h.redis.zscore(h.app.keys.likesPriority(me.id), late.id)).toBeNull();

      await db.sql.query(`INSERT INTO subscriptions (user_id, started_at, expires_at, plan_id, store, status) VALUES ($1, now(), now() + interval '30 days', 2, 0, 4)`, [me.id]);
      await h.app.cache.del(h.app.keys.entitlements(me.id, 2));
      const page = likesPageSchema.parse((await call(h, '/v1/likes', { token: me.token })).json());
      expect(page.items.map((i) => i.liker?.id)).toEqual([superLiker.publicUid, premium.publicUid, late.publicUid, early.publicUid]);
      const walked: string[] = [];
      let cursor: string | null = null;
      do {
        const one = likesPageSchema.parse((await call(h, `/v1/likes?limit=1${cursor ? `&cursor=${cursor}` : ''}`, { token: me.token })).json());
        walked.push(...one.items.map((i) => i.liker!.id));
        cursor = one.nextCursor;
      } while (cursor);
      expect(walked).toEqual(page.items.map((i) => i.liker!.id));
    });
  });

  describe('who hears of a like', () => {
    async function likesWritten(actor: SeededUser, target: SeededUser): Promise<number> {
      return Number((await row<{ n: string }>(db, `SELECT count(*)::text AS n FROM likes WHERE actor_id = $1 AND target_id = $2`, [actor.id, target.id])).n);
    }

    async function quietFor(target: SeededUser): Promise<void> {
      expect(eventsOf(realtime, target.publicUid, 'like'), target.publicUid).toHaveLength(0);
      expect(await h.redis.exists(`${h.prefix}bull:push:send.like.${target.id}`)).toBe(0);
    }

    it('tells nobody of a like from someone they blocked, a shadowbanned or test account, or an ex, and names none of them', async () => {
      const blocker = await person('Bora');
      const blocked = await person('Bert');
      expect((await call(h, '/v1/blocks', { method: 'POST', token: blocker.token, body: { target: blocked.publicUid } })).statusCode).toBe(204);
      // The person blocked cannot tell: the answer is the one any like gets.
      expect(resultOf(await swipe(blocked, [{ target: blocker.publicUid, action: 'superlike', comment: 'Why?' }])).result).toBe('liked');

      const shadowTarget = await person('Sela');
      const shadow = await person('Shade');
      await db.sql.query(`UPDATE users SET is_shadowbanned = true WHERE id = $1`, [shadow.id]);
      expect(resultOf(await swipe(shadow, [{ target: shadowTarget.publicUid, action: 'superlike' }])).result).toBe('liked');

      const testTarget = await person('Real');
      const tester = await person('Tester');
      await db.sql.query(`UPDATE users SET flags = flags | 1 WHERE id = $1`, [tester.id]);
      await h.redis.del(h.app.keys.meVersion(tester.id));
      expect(resultOf(await swipe(tester, [{ target: testTarget.publicUid, action: 'superlike' }])).result).toBe('liked');

      const exTarget = await person('Esma');
      const ex = await person('Exa');
      await likeOf(ex, exTarget);
      const id = resultOf(await likeOf(exTarget, ex)).conversation!.id;
      expect((await call(h, `/v1/conversations/${id}`, { method: 'DELETE', token: exTarget.token })).statusCode).toBe(204);
      // The first like is told when the writer takes it in an earlier batch than the like back, and folded into the
      // match when both share one: only what follows the re-like below is judged.
      await until(async () => (await likesWritten(ex, exTarget)) === 1 && (await likesWritten(exTarget, ex)) === 1);
      await new Promise((resolve) => setTimeout(resolve, 400));
      const exToldBefore = eventsOf(realtime, exTarget.publicUid, 'like').length;
      const exPushBefore = await h.redis.exists(`${h.prefix}bull:push:send.like.${exTarget.id}`);
      // More than a week later: the matched-pair marker is gone, the like reaches the stream.
      await h.redis.del(h.app.keys.likesMatched(ex.id, exTarget.id));
      expect(resultOf(await swipe(ex, [{ target: exTarget.publicUid, action: 'superlike' }])).result).toBe('liked');

      // A like the writer does tell, written after the others: once it is told, the others were judged.
      const control = await person('Cora');
      const fan = await person('Fan');
      await likeOf(fan, control);
      await until(() => eventsOf(realtime, control.publicUid, 'like').length === 1);
      for (const [actor, target, rows] of [
        [shadow, shadowTarget, 1],
        [tester, testTarget, 1],
        [ex, exTarget, 2],
      ] as const) {
        await until(async () => (await likesWritten(actor, target)) === rows);
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
      for (const target of [blocker, shadowTarget, testTarget]) await quietFor(target);
      expect(eventsOf(realtime, exTarget.publicUid, 'like'), exTarget.publicUid).toHaveLength(exToldBefore);
      expect(await h.redis.exists(`${h.prefix}bull:push:send.like.${exTarget.id}`)).toBe(exPushBefore);
      // The blocked person's like is nowhere: not in the blocker's bucket, not written.
      expect(likesPageSchema.parse((await call(h, '/v1/likes', { token: blocker.token })).json()).total).toBe(0);
      expect(await likesWritten(blocked, blocker)).toBe(0);
      const published = JSON.stringify(realtime.published);
      for (const name of ['Bert', 'Shade', 'Tester', 'Exa']) expect(published).not.toContain(`"name":"${name}"`);
    });

    it('charges a super like resent to a full bucket once, and two copies at the same moment once', async () => {
      const buyer = await person('Buyer');
      await db.sql.query(`INSERT INTO wallet_balances (user_id, item, store, balance) VALUES ($1, 1, 2, 5)`, [buyer.id]);
      // The weekly super like goes elsewhere first.
      expect(resultOf(await swipe(buyer, [{ target: h.app.publicIds.user.encode(h.app.ids.nextId()), action: 'superlike' }])).result).toBe('liked');
      const balance = async () => (await row<{ balance: number }>(db, `SELECT balance FROM wallet_balances WHERE user_id = $1`, [buyer.id])).balance;
      const week = Math.floor((Math.floor(Date.now() / 86_400_000) + 3) / 7);
      const popular = await person('Popular');
      await h.redis.set(h.app.keys.likesInFull(popular.id, week), '1');
      expect(resultOf(await swipe(buyer, [{ target: popular.publicUid, action: 'superlike' }])).result).toBe('liked');
      expect(await balance()).toBe(4);
      const resent = await swipe(buyer, [{ target: popular.publicUid, action: 'superlike' }]);
      expect(resultOf(resent).result).toBe('duplicate');
      expect(statements(resent)).toBe(0);
      expect(await balance()).toBe(4);

      const other = await person('Other');
      await h.redis.set(h.app.keys.likesInFull(other.id, week), '1');
      const both = await Promise.all([0, 1].map(() => swipe(buyer, [{ target: other.publicUid, action: 'superlike' }])));
      expect(both.map((r) => resultOf(r).result).sort()).toEqual(['duplicate', 'liked']);
      expect(await balance()).toBe(3);
      await until(async () => (await likesWritten(buyer, other)) === 1);
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(await likesWritten(buyer, popular)).toBe(1);
      expect(await likesWritten(buyer, other)).toBe(1);
      expect(Number((await row<{ n: string }>(db, `SELECT count(*)::text AS n FROM wallet_ledger WHERE user_id = $1 AND reason = 2`, [buyer.id])).n)).toBe(2);
    });

    it('refuses a comment with a control character before anything happens', async () => {
      const a = await person('Nul');
      const b = await person('Target');
      const refused = await likeOf(a, b, { comment: 'hi\u0000there' });
      expect(refused.statusCode).toBe(400);
      expect(json(refused)).toMatchObject({ code: 'validation_failed', errors: [{ pointer: '/swipes/0/comment' }] });
      expect(await h.redis.get(h.app.keys.quota('likes', a.id, new Date().toISOString().slice(0, 10).replaceAll('-', '')))).toBeNull();
      expect(resultOf(await likeOf(a, b, { comment: 'two\nlines' })).result).toBe('liked');
    });
  });

  describe('incognito', () => {
    it('shows a person in incognito only to those they liked, and takes them out of decks prepared before', async () => {
      const shy = await person('Incognita');
      const stranger = await person('Stranger');
      const liked = await person('Chosen');
      await warm(stranger);
      expect((await call(h, `/v1/profiles/${shy.publicUid}`, { token: stranger.token })).statusCode).toBe(200);
      await db.sql.query(`INSERT INTO subscriptions (user_id, started_at, expires_at, plan_id, store, status) VALUES ($1, now(), now() + interval '30 days', 2, 0, 4)`, [shy.id]);
      await h.app.cache.del(h.app.keys.entitlements(shy.id, 2));
      const on = await call(h, '/v1/me/settings', { method: 'PATCH', token: shy.token, body: { incognito: true } });
      expect(on.statusCode, on.body).toBe(200);
      expect(await h.redis.zscore(h.app.keys.accountsHidden(), shy.id)).not.toBeNull();

      const hidden = await call(h, `/v1/profiles/${shy.publicUid}`, { token: stranger.token });
      expect(hidden.statusCode).toBe(404);
      expect(statements(hidden)).toBe(1);
      // Someone they liked sees them (the like is in PostgreSQL once the writer ran).
      await likeOf(shy, liked);
      await until(async () => Number((await row<{ n: string }>(db, `SELECT count(*)::text AS n FROM likes WHERE actor_id = $1 AND target_id = $2`, [shy.id, liked.id])).n) === 1);
      expect((await call(h, `/v1/profiles/${shy.publicUid}`, { token: liked.token })).statusCode).toBe(200);
      expect((await call(h, `/v1/profiles/${shy.publicUid}`, { token: stranger.token })).statusCode).toBe(404);
    });
  });

  describe('a Valkey loss in the middle', () => {
    it('falls back to the PostgreSQL look-up until lk:ready is back, losing and duplicating no match', async () => {
      const [a1, b1, a2, b2, a3, b3] = await Promise.all(['A1', 'B1', 'A2', 'B2', 'A3', 'B3'].map((n) => person(n)));
      await likeOf(a1!, b1!);
      await likeOf(a3!, b3!);
      // Both likes are durable before the loss.
      await until(async () => Number((await row<{ n: string }>(db, `SELECT count(*)::text AS n FROM likes WHERE actor_id = ANY ($1::bigint[])`, [[a1!.id, a3!.id]])).n) === 2);
      // The loss: every key of this deployment (the suite shares a server with others, so not FLUSHALL here; the FLUSHALL suite runs on a server of its own).
      const keys = await h.redis.keys(`${h.prefix}*`);
      await h.redis.del(...keys);
      expect(await h.redis.exists(h.app.keys.likesReady())).toBe(0);

      // The like back finds the earlier one in PostgreSQL: a check, then the match.
      const back = await likeOf(b1!, a1!);
      expect(resultOf(back).result).toBe('matched');
      // The account view and the plan were lost too (1 each), the look-up (1), the INSERT (1).
      expect(statements(back)).toBe(4);
      // Two people who like each other after the loss: the second finds the first in the bucket.
      expect(resultOf(await likeOf(a2!, b2!)).result).toBe('liked');
      expect(resultOf(await likeOf(b2!, a2!)).result).toBe('matched');
      for (const [x, y] of [
        [a1!, b1!],
        [a2!, b2!],
      ] as const) {
        expect(await matchCount(x, y)).toBe(1);
      }
    });
  });

  it('never sends a raw user id in any answer of this suite, the opaque cursors included', () => {
    expect(seeded.length).toBeGreaterThan(200);
    // Cursors are base64url JSON: decoded, they must not name anyone by raw id either.
    const cursors = h.bodies.flatMap((body) => [...body.matchAll(/"nextCursor":"([A-Za-z0-9_-]+)"/g)].map((m) => Buffer.from(m[1]!, 'base64url').toString('utf8')));
    expect(cursors.length).toBeGreaterThan(0);
    const bodies = [...h.bodies, ...cursors].join('\n');
    for (const user of seeded) expect(bodies.includes(user.id), user.publicUid).toBe(false);
    const published = JSON.stringify(realtime.published);
    for (const user of seeded) expect(published.includes(user.id), user.publicUid).toBe(false);
  });
});
