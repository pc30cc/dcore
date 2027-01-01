import { randomBytes } from 'node:crypto';
import { createPool, instrumentPool, statementCounter, visibleLikers, type Pool } from '@app/db';
import { userChannel, type RealtimeEnvelope } from '@app/shared';
import {
  FakePushSender,
  FakeRealtimePublisher,
  IdGenerator,
  countPendingLikes,
  createKeys,
  createPublicIds,
  holdRequest,
  readPendingLikes,
  runLikeScript,
  safetyJobNames,
  type LikeScriptInput,
} from '@app/shared/server';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  closeSocialQueues,
  likeBatchHandler,
  loadConfig,
  matchEntryHandler,
  safetyQueue,
  sendPushJob,
  startBatchConsumer,
  startStreamConsumer,
  type JobContext,
  type LikeBatchStats,
  type MatchStats,
} from '../src/index.js';
import { lkRebuildJob } from '../src/deck/likeBuckets.js';
import { shownJob } from '../src/queues/shown.js';
import { FakePhotoModerator } from '../src/photos/moderation.js';
import { ensureGroupRoles, hasDatabase, loginRole, migratedDatabase, type TestDatabase } from './db.js';
import { TEST_REDIS_URL, baseEnv, connect, eventually, hasRedis } from './support.js';

/**
 * Hidden from people I know, the worker's part: the `hidden-lists` job that
 * takes a person out of what was prepared for whoever has the number they
 * hide, and what the one with the number is told of a like of theirs
 * (nothing, and no number of his goes up). `she` hides, `he` is hidden from.
 */

describe.skipIf(!hasDatabase || !hasRedis)('hidden contacts: the worker (PostgreSQL as app_rw, Valkey)', () => {
  let db: TestDatabase;
  let pg: Pool;
  let redis: Redis;
  let ids: IdGenerator;
  let context: JobContext;
  let role: Awaited<ReturnType<typeof loginRole>>;
  const realtime = new FakeRealtimePublisher();
  const push = new FakePushSender();
  const prefix = `t${randomBytes(4).toString('hex')}:`;
  const keys = createKeys(prefix);
  const env = baseEnv();
  const publicIds = createPublicIds(env['ID_PUBLIC_KEY']!, env['ID_BILLING_KEY']!);
  const extra: Redis[] = [];

  beforeAll(async () => {
    await ensureGroupRoles();
    role = await loginRole(['app_rw']);
    db = await migratedDatabase();
    pg = instrumentPool(createPool({ connectionString: db.urlFor(role.name, role.password), applicationName: 'hide-test', max: 4 }), statementCounter);
    redis = connect();
    ids = new IdGenerator({ redis, keyPrefix: prefix });
    await ids.start();
    const config = loadConfig({ ...env, DATABASE_URL: db.url, REDIS_URL: TEST_REDIS_URL ?? '', REDIS_KEY_PREFIX: prefix, WORKER_ID: 'hide-test' });
    context = {
      config,
      redis,
      log: pino({ level: 'silent' }),
      token: 'test-token',
      services: { pg, cache: redis, ids, keys, publicIds, realtime, media: null, photoModerator: new FakePhotoModerator({ autoApprove: false }), push },
    };
    await redis.set(keys.likesReady(), '1');
  }, 90_000);

  afterAll(async () => {
    await closeSocialQueues(redis);
    await Promise.allSettled(extra.map((c) => c.quit()));
    await ids?.stop();
    await pg?.end();
    const left = await redis.keys(`${prefix}*`);
    if (left.length > 0) await redis.del(...left);
    await redis?.quit();
    await db?.drop();
    await role?.drop();
  });

  beforeEach(() => {
    realtime.published.length = 0;
    push.sent.length = 0;
  });

  /** An active member who signs in with a phone number. */
  async function person(name = 'Sam Lee'): Promise<string> {
    const id = ids.nextId();
    await db.admin.query(`INSERT INTO users (id, status, birth_date, gender, country, onboarding_step) VALUES ($1, 3, DATE '1994-05-17', 2, 'IR', 30)`, [id]);
    await db.admin.query(`INSERT INTO profiles (user_id, display_name) VALUES ($1, $2)`, [id, name]);
    await db.admin.query(`INSERT INTO auth_identities (id, user_id, provider, subject_hash) VALUES ($1, $2, 1, $3)`, [ids.nextId(), id, randomBytes(32)]);
    return id;
  }

  /** `owner` hides the number `viewer` signs in with (null: a number of nobody's); the row's id. */
  async function hide(owner: string, viewer: string | null): Promise<string> {
    const id = ids.nextId();
    await db.admin.query(
      `INSERT INTO hidden_contacts (id, owner_id, viewer_id, subject_hash)
       VALUES ($1, $2, $3, coalesce((SELECT i.subject_hash FROM auth_identities i WHERE i.user_id = $3 AND i.provider = 1), $4))`,
      [id, owner, viewer, randomBytes(32)],
    );
    return id;
  }

  const count = async (text: string, values: unknown[]) => Number((await db.admin.query<{ n: string }>(text, values)).rows[0]!.n);

  /** Every key of this suite that names one of these people, with its value. */
  async function stateOf(...people: string[]): Promise<Record<string, unknown>> {
    const state: Record<string, unknown> = {};
    for (const key of (await redis.keys(`${prefix}*`)).filter((k) => people.some((id) => k.split(':').includes(id))).sort()) {
      const type = await redis.type(key);
      state[key.slice(prefix.length)] =
        type === 'string' ? await redis.get(key) : type === 'list' ? await redis.lrange(key, 0, -1) : type === 'hash' ? await redis.hgetall(key) : type === 'set' ? (await redis.smembers(key)).sort() : type;
    }
    return state;
  }

  const hiddenLists = (data: Record<string, unknown>) =>
    safetyQueue.process({ name: safetyJobNames.hiddenLists, id: 'hidden-lists.test', data } as unknown as Parameters<typeof safetyQueue.process>[0], context);

  /** A deck, Explore and social lists and a map's count as they are prepared for a person. */
  async function prepare(userId: string, people: readonly string[]): Promise<void> {
    await redis.rpush(keys.deckQueue(userId), ...people);
    await redis.hset(keys.deckMeta(userId), Object.fromEntries(people.map((id) => [id, '1'])));
    await redis.set(keys.exploreList(userId, 'top'), JSON.stringify({ b: Date.now(), e: people.map((id) => [id, 1, 3, 0]) }));
    await redis.set(keys.socialList(userId, 'near'), JSON.stringify({ b: Date.now(), e: people.map((id) => [id, 1, 3, 0]) }));
    await redis.set(keys.socialHome(userId), '1');
  }

  describe('the hidden-lists job', () => {
    it('takes her out of what is prepared for the one with the number, and moves nothing of hers', async () => {
      const [she, he, other] = [await person(), await person(), await person()];
      await prepare(he, [other, she]);
      await prepare(she, [he, other]);
      const contactId = await hide(she, he);
      const hers = await stateOf(she);
      expect(Object.keys(hers).length).toBeGreaterThanOrEqual(5);

      const { result, tally } = await statementCounter.measure(() => hiddenLists({ contactId }));
      expect(result).toEqual({ done: true });
      expect(tally.statements).toBe(1);
      expect(await redis.lrange(keys.deckQueue(he), 0, -1)).toEqual([other]);
      expect(await redis.hkeys(keys.deckMeta(he))).toEqual([other]);
      // His lists hold her until they are made anew: every read of them asks this mark first.
      for (const mark of [keys.exploreOutdated(he), keys.socialOutdated(he)]) expect(Number(await redis.get(mark))).toBeGreaterThan(Date.now() - 5_000);
      expect(await redis.exists(keys.socialHome(he))).toBe(0);

      expect(await stateOf(she)).toEqual(hers);
      expect(realtime.published).toEqual([]);
      // Again, as a retry does: nothing more.
      expect(await hiddenLists({ contactId })).toEqual({ done: true });
      expect(await redis.lrange(keys.deckQueue(he), 0, -1)).toEqual([other]);
    });

    it('answers alike, for one statement, for a number of nobody’s and one she took off meanwhile, and touches nobody', async () => {
      const [she, he] = [await person(), await person()];
      await prepare(he, [she]);
      const nobodys = await hide(she, null);
      const gone = await hide(she, he);
      await db.admin.query(`DELETE FROM hidden_contacts WHERE id = $1`, [gone]);
      const before = await stateOf(she, he, '0');
      for (const contactId of [nobodys, gone, ids.nextId()]) {
        const { result, tally } = await statementCounter.measure(() => hiddenLists({ contactId }));
        expect(result).toEqual({ done: true });
        expect(tally.statements).toBe(1);
      }
      expect(await stateOf(she, he, '0')).toEqual(before);
    });

    it('drops all that was prepared for a person who has another number now', async () => {
      const [he, other] = [await person(), await person()];
      await prepare(he, [other]);
      const others = await stateOf(other);
      const { result, tally } = await statementCounter.measure(() => hiddenLists({ userId: he }));
      expect(result).toEqual({ done: true });
      expect(tally.statements).toBe(0);
      expect(await redis.exists(keys.deckQueue(he), keys.deckMeta(he), keys.socialHome(he))).toBe(0);
      for (const mark of [keys.exploreOutdated(he), keys.socialOutdated(he)]) expect(Number(await redis.get(mark))).toBeGreaterThan(Date.now() - 5_000);
      expect(await stateOf(other)).toEqual(others);
    });

    it('takes a row or a person, never both nor anything else', async () => {
      for (const data of [{}, { contactId: 'nine' }, { contactId: '9', userId: '9' }, { contactId: '9', phone: '+989120000000' }]) await expect(hiddenLists(data)).rejects.toThrow();
    });
  });

  describe('a like of hers', () => {
    function connection(): Redis {
      const c = connect();
      extra.push(c);
      return c;
    }
    const like = (actorId: string, targetId: string, more: Partial<LikeScriptInput> = {}): LikeScriptInput => ({
      actorId,
      targetId,
      likeId: ids.nextId(),
      kind: 1,
      itemKind: 0,
      matchId: ids.nextId(),
      noteIds: [ids.nextId(), ids.nextId()],
      prepaid: false,
      bucketCap: 3_000,
      ...more,
    });
    /** Sends the likes in turn, each with the script's answer, and runs both writers until they are through. */
    async function written(...likes: [LikeScriptInput, string][]): Promise<{ likes: LikeBatchStats; matches: MatchStats }> {
      const stats = { likes: { batches: 0, rows: 0, inserted: 0, checked: 0, matched: 0, told: 0 }, matches: { entries: 0, announced: 0, skipped: 0 } };
      for (const [input, answer] of likes) expect(await runLikeScript(redis, keys, input)).toBe(answer);
      const likeWriter = startBatchConsumer({ redis: connection(), stream: keys.stream('like'), group: 'pg', consumer: 'hide-test', blockMs: 100, lingerMs: 0, handler: likeBatchHandler(context, stats.likes) });
      const matchWriter = startStreamConsumer({
        redis: connection(),
        stream: keys.stream('match'),
        group: 'pg',
        consumer: 'hide-test',
        startId: '0',
        blockMs: 100,
        concurrency: 1,
        handler: matchEntryHandler(context, { graceMs: 0, stats: stats.matches }),
      });
      await eventually(() => stats.likes.rows >= likes.length, 10_000);
      await eventually(() => stats.matches.entries >= stats.likes.matched + likes.filter(([, answer]) => answer === 'match').length, 10_000);
      await Promise.all([likeWriter.stop(), matchWriter.stop()]);
      return stats;
    }
    const heard = (userId: string): RealtimeEnvelope[] => realtime.on(userChannel(publicIds.user.encode(userId)));
    /** Who waits for a person's answer, as their likes page reads it. */
    const waiting = async (userId: string): Promise<string[]> => (await readPendingLikes(redis, keys, userId)).buckets.flatMap((b) => b.likers).sort();
    async function pushesFor(userId: string): Promise<unknown[]> {
      const q = new Queue('push', { connection: redis, prefix: context.config.queuePrefix });
      try {
        return (await q.getJobs(['delayed', 'waiting', 'active', 'completed', 'failed'])).map((job) => job.data as { userId?: string }).filter((data) => data.userId === userId);
      } finally {
        await q.close();
      }
    }
    /** A signed-in phone, so a push has somewhere to go. */
    async function phoneOf(userId: string): Promise<void> {
      const deviceId = ids.nextId();
      await db.admin.query(
        `INSERT INTO devices (id, user_id, app_version, platform, store, locale, push_token, push_token_hash) VALUES ($1, $2, 100, 1, 2, 'fa', $3::text, sha256(convert_to($3::text, 'UTF8')))`,
        [deviceId, userId, `token-${userId}`],
      );
      await db.admin.query(`INSERT INTO sessions (id, user_id, device_id, expires_at, store, refresh_hash) VALUES ($1, $2, $3, now() + interval '30 days', 2, $4)`, [
        ids.nextId(),
        userId,
        deviceId,
        randomBytes(32),
      ]);
    }
    const told = async (userId: string) => {
      const outcome = await sendPushJob({ name: 'send', id: 'send.test', data: { type: 'like', userId }, attemptsMade: 0, opts: {} } as never, context);
      return { outcome, total: (push.sent.at(-1)?.payload as { data?: { total?: string } } | undefined)?.data?.total };
    };

    it('is written and told to nobody: no event, no push, and not a word of it in the number of the next one', async () => {
      const [she, fan, he] = [await person('Nia'), await person('Ava'), await person('Bo')];
      await hide(she, he);
      await phoneOf(he);
      const alone = await written([like(she, he, { kind: 2 }), 'liked']);
      expect(alone.likes).toMatchObject({ rows: 1, inserted: 1, told: 0 });
      expect(await count(`SELECT count(*) AS n FROM likes WHERE actor_id = $1 AND target_id = $2`, [she, he])).toBe(1);
      expect(heard(he)).toEqual([]);
      expect(await pushesFor(he)).toEqual([]);
      // A like push that was queued before she hid the number: nobody waits for him.
      expect((await told(he)).outcome).toEqual({ outcome: 'skipped', reason: 'nothing_pending' });
      expect(push.sent).toEqual([]);

      await written([like(fan, he), 'liked']);
      expect(heard(he).map((e) => [e.t, (e.d as { total: number }).total])).toEqual([['like', 1]]);
      expect(await pushesFor(he)).toHaveLength(1);
      const { outcome, total } = await told(he);
      expect(outcome).toMatchObject({ outcome: 'sent' });
      expect(total).toBe('1');
      // Taken off the list again, she counts like anybody.
      await db.admin.query(`DELETE FROM hidden_contacts WHERE owner_id = $1`, [she]);
      expect((await told(he)).total).toBe('2');
    });

    it('is told to him she does not hide from, and his of her is told to her as ever', async () => {
      const [she, he, friend] = [await person('Nia'), await person('Bo'), await person('Cal')];
      await hide(she, he);
      await written([like(she, friend), 'liked'], [like(he, she), 'liked']);
      expect(heard(friend).map((e) => e.t)).toEqual(['like']);
      expect(heard(she).map((e) => [e.t, (e.d as { total: number }).total])).toEqual([['like', 1]]);
    });

    const picture = async (userId: string, status: number, position: number): Promise<string> => {
      const id = ids.nextId();
      await db.admin.query(`INSERT INTO photos (id, user_id, position, status, width, height, blob_ver) VALUES ($1, $2, $3, $4, 1080, 1350, 1)`, [id, userId, position, status]);
      return id;
    };
    const decided = async (userId: string, photoId: string, approved: boolean) => {
      await db.admin.query(`UPDATE photos SET status = $2, reject_reason = $3 WHERE id = $1`, [photoId, approved ? 3 : 4, approved ? null : 1]);
      return shownJob({ data: { userId, photoId, approved } }, context);
    };

    it('waits while the photos of who sent it are not approved, and is told with the approval that shows them', async () => {
      const [she, fan, he] = [await person('Nia'), await person('Ava'), await person('Bo')];
      const [first, second] = [await picture(she, 2, 0), await picture(she, 2, 1)];
      expect((await written([like(she, he), 'liked'])).likes).toMatchObject({ inserted: 1, told: 0 });
      const letter = ids.nextId();
      await db.admin.query(`INSERT INTO message_requests (id, from_id, to_id, body, status) VALUES ($1, $2, $3, 'hi', 1)`, [letter, she, he]);
      await holdRequest(redis, keys, she, letter);
      expect(heard(he)).toEqual([]);
      expect(await pushesFor(he)).toEqual([]);
      // Kept all the same, so a like back makes the match; but no list and no number has her.
      expect(await waiting(he)).toEqual([she]);
      expect((await visibleLikers(pg, he, [she], 10)).hiders).toEqual([she]);
      await written([like(fan, he), 'liked']);
      expect(heard(he).map((e) => (e.d as { total: number }).total)).toEqual([1]);

      expect(await decided(she, first, true)).toEqual({ outcome: 'unchanged' });
      expect(await pushesFor(she)).toEqual([]);
      expect(await decided(she, second, true)).toEqual({ outcome: 'shown', likes: 1, requests: 1 });
      expect(await pushesFor(she)).toEqual([{ type: 'photos', userId: she, shown: true }]);
      expect(await pushesFor(he)).toContainEqual({ type: 'request', userId: he, requestId: letter });
      expect((await visibleLikers(pg, he, [she], 10)).people.map((p) => p.id)).toEqual([she]);
      expect((await countPendingLikes(redis, keys, he)).total).toBe(2);
      // Once: a later photo says nothing again.
      expect(await decided(she, await picture(she, 2, 2), true)).toEqual({ outcome: 'shown', likes: 0, requests: 0 });
      expect(await pushesFor(she)).toHaveLength(1);
    });

    it('does not keep a mutual like from becoming a match', async () => {
      const [she, he] = [await person('Nia'), await person('Bo')];
      await picture(she, 2, 0);
      await written([like(she, he), 'liked'], [like(he, she), 'match']);
      expect(await count(`SELECT count(*) AS n FROM matches WHERE user_lo IN ($1, $2) AND user_hi IN ($1, $2)`, [she, he])).toBe(1);
    });

    it('is not what a refused photo ends: the person hears once that another one is needed', async () => {
      const she = await person('Nia');
      const [first, second] = [await picture(she, 2, 0), await picture(she, 2, 1)];
      await phoneOf(she);
      expect(await decided(she, first, false)).toEqual({ outcome: 'unseen' });
      expect(await decided(she, second, false)).toEqual({ outcome: 'unchanged' });
      expect(await pushesFor(she)).toEqual([{ type: 'photos', userId: she, shown: false }]);
      await sendPushJob({ name: 'send', id: 'send.photos', data: { type: 'photos', userId: she, shown: false }, attemptsMade: 0, opts: {} } as never, context);
      expect(push.sent.at(-1)?.payload).toMatchObject({ data: { type: 'account' }, title: 'یه عکس دیگه بذار' });
    });

    /** The two of them, each with an inbox at its cap, so a like back is found by the writer and not by the script. */
    async function crowded(): Promise<{ she: string; he: string; cap: { bucketCap: number } }> {
      const [she, he] = [await person('Nia'), await person('Bo')];
      const cap = { bucketCap: 1 };
      await written([like(await person(), she, cap), 'liked'], [like(await person(), he, cap), 'liked']);
      realtime.published.length = 0;
      await hide(she, he);
      return { she, he, cap };
    }
    const matches = (a: string, b: string) => count(`SELECT count(*) AS n FROM matches WHERE $1 IN (user_lo, user_hi) AND $2 IN (user_lo, user_hi)`, [a, b]);

    it('makes the match when he had liked her before, found in Valkey or by the writer', async () => {
      const [she, he] = [await person('Nia'), await person('Bo')];
      await hide(she, he);
      const plain = await written([like(he, she), 'liked'], [like(she, he), 'match']);
      expect(plain.matches).toMatchObject({ announced: 1 });
      expect(await matches(she, he)).toBe(1);
      for (const id of [she, he]) expect(heard(id).map((e) => e.t)).toContain('conversation');

      const full = await crowded();
      const late = await written([like(full.he, full.she, full.cap), 'liked'], [like(full.she, full.he, full.cap), 'check']);
      expect(late.likes).toMatchObject({ checked: 1, matched: 1 });
      expect(await matches(full.she, full.he)).toBe(1);
    });

    it('makes none when he comes second, from a card he still has, and neither hears a word', async () => {
      const [she, he] = [await person('Nia'), await person('Bo')];
      await hide(she, he);
      const plain = await written([like(she, he), 'liked'], [like(he, she), 'match']);
      expect(plain.matches).toMatchObject({ entries: 1, announced: 0, skipped: 1 });
      expect(await matches(she, he)).toBe(0);
      expect([...heard(she), ...heard(he)]).toEqual([]);

      const full = await crowded();
      const late = await written([like(full.she, full.he, full.cap), 'liked'], [like(full.he, full.she, full.cap), 'check']);
      expect(late.matches).toMatchObject({ announced: 0 });
      expect(await matches(full.she, full.he)).toBe(0);
      expect([...heard(full.she), ...heard(full.he)]).toEqual([]);
    });

    it('leaves no trace of his later like with her: he likes her, she liked him and they did not match would name his number', async () => {
      const [she, he, fan, friend] = [await person('Nia'), await person('Bo'), await person('Ava'), await person('Cal')];
      await hide(she, he);
      // Only his inbox is at its cap: his like looks like a first one to the script, which puts him among hers.
      const cap = { bucketCap: 1 };
      await written([like(await person(), he, cap), 'liked'], [like(await person(), friend, cap), 'liked']);
      realtime.published.length = 0;
      const late = await written([like(she, he, cap), 'liked'], [like(fan, she), 'liked'], [like(he, she, { kind: 2 }), 'check']);
      expect(late.matches).toMatchObject({ announced: 0 });
      expect(await matches(she, he)).toBe(0);
      expect(await waiting(she)).toEqual([fan]);
      expect(heard(she).map((e) => [e.t, (e.d as { total: number }).total])).toEqual([['like', 1]]);
      expect(heard(he)).toEqual([]);

      // Somebody she does not hide from, found the same way, is the match it always was.
      await written([like(she, friend, cap), 'liked'], [like(friend, she), 'check']);
      expect(await matches(she, friend)).toBe(1);
      expect(await waiting(she)).toEqual([fan]);

      // Nor does it come back when the inboxes are lost and made again from the likes kept; hers waits with him, unseen.
      await redis.del(keys.likesReady(), ...(await redis.keys(`${prefix}lkin:*`)));
      expect(await lkRebuildJob(context)).toMatchObject({ outcome: 'rebuilt' });
      expect(await waiting(she)).toEqual([fan]);
      expect(await waiting(he)).toContain(she);
    });

    it('makes none of his later like when hers is looked up after it: one batch holds both', async () => {
      const { she, he, cap } = await crowded();
      // Her inbox is past its cap too: whether he had liked her is the writer's to find, and by then he has, after her.
      await written([like(await person(), she, cap), 'liked']);
      realtime.published.length = 0;
      const both = await written([like(she, he, cap), 'check'], [like(he, she, cap), 'check']);
      expect(both.likes).toMatchObject({ batches: 1, rows: 2, checked: 2 });
      expect(both.matches).toMatchObject({ announced: 0 });
      expect(await matches(she, he)).toBe(0);
      expect([...heard(she), ...heard(he)]).toEqual([]);

      // The same two the other way round: his came first, so hers is the answer to it, and a match.
      const again = await crowded();
      await written([like(await person(), again.she, cap), 'liked']);
      const hers = await written([like(again.he, again.she, cap), 'liked'], [like(again.she, again.he, cap), 'check']);
      expect(hers.likes).toMatchObject({ batches: 1, rows: 2, checked: 1, matched: 1 });
      expect(await matches(again.she, again.he)).toBe(1);

      // And when his own entry is looked up as well: hers makes the match, once.
      const last = await crowded();
      await written([like(await person(), last.she, cap), 'liked'], [like(await person(), last.he, cap), 'liked']);
      const two = await written([like(last.he, last.she, cap), 'check'], [like(last.she, last.he, cap), 'check']);
      expect(two.likes).toMatchObject({ batches: 1, rows: 2, checked: 2, matched: 1 });
      expect(two.matches).toMatchObject({ entries: 1, announced: 1 });
      expect(await matches(last.she, last.he)).toBe(1);
    });
  });
});
