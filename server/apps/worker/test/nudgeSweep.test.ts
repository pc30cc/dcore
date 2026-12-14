import { randomBytes } from 'node:crypto';
import { createPool, instrumentPool, statementCounter, type Pool } from '@app/db';
import { composeId } from '@app/shared';
import { FakeRealtimePublisher, IdGenerator, chatKeys, createKeys, createPublicIds, nudgeJobId, nudgeMember, utcDay } from '@app/shared/server';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig, type JobContext } from '../src/index.js';
import { FakePhotoModerator } from '../src/photos/moderation.js';
import { NUDGE_SWEEP_EVERY_MS, nudgeKindOf, nudgeSweepJob, type NudgeSweepResult } from '../src/queues/nudge.js';
import type { WorkerServices } from '../src/services.js';
import { ensureGroupRoles, hasDatabase, loginRole, migratedDatabase, type TestDatabase } from './db.js';
import { TEST_REDIS_URL, baseEnv, connect, hasRedis } from './support.js';

/**
 * The quiet-turn reminder sweep (`chat/nudge-sweep`) against PostgreSQL and
 * Valkey: a due turn gets its push, and every rule that drops a member, puts
 * it back for the morning or keeps a second one from going out the same day
 * is checked as the conversation is when the sweep runs.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The next time of day (UTC) after now: 10:00 is daytime in Tehran (13:30), 22:00 is night there (01:30). */
function nextUtc(hour: number): number {
  const d = new Date();
  const at = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hour);
  return at > Date.now() ? at : at + DAY;
}

describe('which reminder a member still is', () => {
  const t = { matchId: '1', userId: '2', kind: 't' as const };
  const m = { matchId: '1', userId: '2', kind: 'm' as const };
  it('is the turn while the newest message is the other person’s and moves the turn', () => {
    expect(nudgeKindOf(t, '3', { senderId: '3', kind: 1 })).toBe('turn');
    expect(nudgeKindOf(t, '3', { senderId: '3', kind: 6 })).toBe('turn');
    expect(nudgeKindOf(t, '3', { senderId: '2', kind: 1 })).toBeNull();
    // A call line, a reaction or an unsend moves no turn.
    for (const kind of [5, 7, 8]) expect(nudgeKindOf(t, '3', { senderId: '3', kind }), String(kind)).toBeNull();
    expect(nudgeKindOf(t, '3', null)).toBeNull();
  });

  it('is the match while nobody wrote, and a turn when the other person’s like note opened it', () => {
    expect(nudgeKindOf(m, '3', null)).toBe('match');
    expect(nudgeKindOf(m, '3', { senderId: '3', kind: 6 })).toBe('turn');
    expect(nudgeKindOf(m, '3', { senderId: '3', kind: 1 })).toBeNull();
    expect(nudgeKindOf(m, '3', { senderId: '2', kind: 6 })).toBeNull();
  });
});

describe.skipIf(!hasDatabase || !hasRedis)('the reminder sweep (PostgreSQL, Valkey)', () => {
  let db: TestDatabase;
  let pg: Pool;
  let redis: Redis;
  let ids: IdGenerator;
  let services: WorkerServices;
  let context: JobContext;
  let push: Queue;
  let role: Awaited<ReturnType<typeof loginRole>>;
  const prefix = `t${randomBytes(4).toString('hex')}:`;
  const keys = createKeys(prefix);
  const c = chatKeys(keys);
  const env = baseEnv();
  const publicIds = createPublicIds(env['ID_PUBLIC_KEY']!, env['ID_BILLING_KEY']!);
  const noon = nextUtc(10);

  beforeAll(async () => {
    await ensureGroupRoles();
    role = await loginRole(['app_rw']);
    db = await migratedDatabase();
    pg = instrumentPool(createPool({ connectionString: db.urlFor(role.name, role.password), applicationName: 'nudge-test', max: 4 }), statementCounter);
    redis = connect();
    ids = new IdGenerator({ redis, keyPrefix: prefix });
    await ids.start();
    services = { pg, cache: redis, ids, keys, publicIds, realtime: new FakeRealtimePublisher(), media: null, photoModerator: new FakePhotoModerator({ autoApprove: false }) };
    const config = loadConfig({ ...env, DATABASE_URL: db.url, REDIS_URL: TEST_REDIS_URL ?? '', REDIS_KEY_PREFIX: prefix, WORKER_ID: 'nudge-test' });
    context = { config, redis, log: pino({ level: 'silent' }), services, token: 'test-token' };
    push = new Queue('push', { connection: redis, prefix: config.queuePrefix });
  }, 90_000);

  afterAll(async () => {
    await push?.close();
    await ids?.stop();
    await pg?.end();
    const left = await redis.keys(`${prefix}*`);
    if (left.length > 0) await redis.del(...left);
    await redis?.quit();
    await db?.drop();
    await role?.drop();
  });

  async function person(name = 'Sam Lee', options: { flags?: number; country?: string } = {}): Promise<string> {
    const id = ids.nextId();
    await db.admin.query(
      `INSERT INTO users (id, status, birth_date, gender, country, onboarding_step, notify_flags) VALUES ($1, 3, DATE '1994-05-17', 2, $2, 30, $3)`,
      [id, options.country ?? 'IR', options.flags ?? 15],
    );
    await db.admin.query(`INSERT INTO profiles (user_id, display_name) VALUES ($1, $2)`, [id, name]);
    return id;
  }

  async function conversation(options: { recipient?: { name?: string; flags?: number }; peerName?: string; matchId?: string } = {}) {
    const recipient = await person(options.recipient?.name ?? 'Ben Karimi', options.recipient);
    const peer = await person(options.peerName ?? 'Ava Moradi');
    const [lo, hi] = BigInt(recipient) < BigInt(peer) ? [recipient, peer] : [peer, recipient];
    const id = options.matchId ?? ids.nextId();
    await db.admin.query(`INSERT INTO matches (id, user_lo, user_hi, source) VALUES ($1, $2, $3, 1)`, [id, lo, hi]);
    return { id, lo, hi, recipient, peer };
  }

  /** The conversation's newest message as the send script leaves it in `lm:`. */
  async function last(matchId: string, sender: string, kind = 1, id = ids.nextId()): Promise<string> {
    await redis.hset(c.lastMessage(matchId), { id, s: sender, k: kind, r: '', f: 0, p: 'hi' });
    return id;
  }

  async function arm(matchId: string, userId: string, kind: 't' | 'm', at = noon - HOUR): Promise<string> {
    const member = nudgeMember(matchId, userId, kind);
    await redis.zadd(keys.nudgeDue(), at, member);
    return member;
  }

  async function sweep(now = noon, ctx: JobContext = context): Promise<NudgeSweepResult> {
    await redis.del(keys.jobLease('chat-nudge-sweep'));
    return nudgeSweepJob(ctx, { now: () => now });
  }

  const jobOf = (matchId: string, userId: string, at = noon) => push.getJob(nudgeJobId(matchId, userId, utcDay(at)));

  it('queues the push of a due turn once, takes the member and the day, and costs one statement for the batch', async () => {
    const s = await conversation();
    await last(s.id, s.peer);
    const member = await arm(s.id, s.recipient, 't');
    const { result, tally } = await statementCounter.measure(() => sweep());
    expect(result).toMatchObject({ leased: true, taken: 1, queued: 1, deferred: 0, dropped: {}, statements: 1 });
    expect(tally.statements).toBe(1);
    const job = await jobOf(s.id, s.recipient);
    expect(job?.id).toBe(`send.nudge.${s.id}.${s.recipient}.${utcDay(noon)}`);
    // Previews off: the job carries no name.
    expect(job?.data).toEqual({ type: 'nudge', userId: s.recipient, conversationId: s.id, kind: 'turn' });
    expect(job?.opts.attempts).toBe(3);
    expect(await redis.zscore(keys.nudgeDue(), member)).toBeNull();
    expect(await redis.ttl(keys.nudgeDay(s.recipient))).toBeGreaterThan(86_400 - 60);
    // The lease keeps a second run of the period from doing anything.
    expect((await nudgeSweepJob(context, { now: () => noon })).leased).toBe(false);
  });

  it('carries the other person’s first name only for a person with previews on', async () => {
    const s = await conversation({ recipient: { flags: 15 | 32 }, peerName: 'Ava Moradi' });
    await last(s.id, s.peer);
    await arm(s.id, s.recipient, 't');
    expect((await sweep()).queued).toBe(1);
    expect((await jobOf(s.id, s.recipient))?.data).toEqual({ type: 'nudge', userId: s.recipient, conversationId: s.id, kind: 'turn', peerName: 'Ava' });
  });

  it('reminds a new match nobody wrote in, and the person a like note was written to', async () => {
    const quiet = await conversation();
    await redis.hset(c.lastMessage(quiet.id), { id: '0', s: '', k: 0, r: '', f: 0, p: '' });
    await arm(quiet.id, quiet.recipient, 'm');
    const noted = await conversation();
    await last(noted.id, noted.peer, 6);
    await arm(noted.id, noted.recipient, 'm');
    // The note's author owes nothing.
    await arm(noted.id, noted.peer, 'm');
    const result = await sweep();
    expect(result).toMatchObject({ taken: 3, queued: 2, dropped: { not_turn: 1 } });
    expect((await jobOf(quiet.id, quiet.recipient))?.data).toMatchObject({ kind: 'match' });
    expect((await jobOf(noted.id, noted.recipient))?.data).toMatchObject({ kind: 'turn' });
  });

  it('reads the newest message from PostgreSQL when its Valkey copy is gone, in the same one statement', async () => {
    const answered = await conversation();
    await db.admin.query(`INSERT INTO messages (match_id, id, sender_id, kind, body) VALUES ($1, $2, $3, 1, 'hi')`, [answered.id, ids.nextId(), answered.peer]);
    await db.admin.query(`INSERT INTO messages (match_id, id, sender_id, kind, body) VALUES ($1, $2, $3, 1, 'hello')`, [answered.id, ids.nextId(), answered.recipient]);
    await arm(answered.id, answered.recipient, 't');
    const waiting = await conversation();
    await db.admin.query(`INSERT INTO messages (match_id, id, sender_id, kind, body) VALUES ($1, $2, $3, 1, 'hi')`, [waiting.id, ids.nextId(), waiting.peer]);
    await arm(waiting.id, waiting.recipient, 't');
    const empty = await conversation();
    await arm(empty.id, empty.recipient, 'm');
    const { result, tally } = await statementCounter.measure(() => sweep());
    expect(result).toMatchObject({ taken: 3, queued: 2, dropped: { not_turn: 1 }, statements: 1 });
    expect(tally.statements).toBe(1);
    expect(await jobOf(waiting.id, waiting.recipient)).toBeTruthy();
    expect(await jobOf(empty.id, empty.recipient)).toBeTruthy();
    expect(await jobOf(answered.id, answered.recipient)).toBeUndefined();
  });

  it('drops a member whose turn moved or whose conversation ended', async () => {
    const moved = await conversation();
    await last(moved.id, moved.recipient);
    await arm(moved.id, moved.recipient, 't');
    const called = await conversation();
    await last(called.id, called.peer, 5);
    await arm(called.id, called.recipient, 't');
    const tombstoned = await conversation();
    await last(tombstoned.id, tombstoned.peer);
    await redis.set(keys.matchEnded(tombstoned.id), '1', 'EX', 3_600);
    await arm(tombstoned.id, tombstoned.recipient, 't');
    const unmatched = await conversation();
    await last(unmatched.id, unmatched.peer);
    await db.admin.query(`UPDATE matches SET state = 2, ended_at = now(), ended_by = 3 WHERE id = $1`, [unmatched.id]);
    await arm(unmatched.id, unmatched.recipient, 't');
    const stranger = await conversation();
    await last(stranger.id, stranger.peer);
    await arm(stranger.id, await person(), 't');
    await redis.zadd(keys.nudgeDue(), noon - HOUR, 'not-a-member');
    const result = await sweep();
    expect(result).toMatchObject({ taken: 6, queued: 0, dropped: { not_turn: 2, ended: 1, gone: 2, invalid: 1 } });
  });

  it('drops a member when either person is blocked, banned, deleted, snoozed or shadowbanned (can_see both ways)', async () => {
    const cases: [string, (s: { recipient: string; peer: string; lo: string; hi: string }) => Promise<unknown>][] = [
      ['block', (s) => db.admin.query(`INSERT INTO blocks (user_lo, user_hi, blocked_by) VALUES ($1, $2, 1)`, [s.lo, s.hi])],
      ['ban', (s) => db.admin.query(`UPDATE users SET status = 6 WHERE id = $1`, [s.peer])],
      ['deletion', (s) => db.admin.query(`UPDATE users SET status = 7, deleted_at = now() WHERE id = $1`, [s.peer])],
      ['snooze', (s) => db.admin.query(`UPDATE users SET status = 4 WHERE id = $1`, [s.recipient])],
      ['shadowban', (s) => db.admin.query(`UPDATE users SET is_shadowbanned = true WHERE id = $1`, [s.peer])],
    ];
    for (const [, apply] of cases) {
      const s = await conversation();
      await last(s.id, s.peer);
      await arm(s.id, s.recipient, 't');
      await apply(s);
    }
    expect(await sweep()).toMatchObject({ taken: cases.length, queued: 0, dropped: { hidden: cases.length } });
  });

  it('drops a turn older than 7 days, a match older than 7 days, a muted conversation and a switch turned off', async () => {
    const stale = await conversation();
    await last(stale.id, stale.peer, 1, composeId({ ms: noon - 8 * DAY, generator: 1, sequence: 1 }).toString());
    await arm(stale.id, stale.recipient, 't');
    const oldMatch = await conversation({ matchId: composeId({ ms: noon - 8 * DAY, generator: 1, sequence: 2 }).toString() });
    await redis.hset(c.lastMessage(oldMatch.id), { id: '0', s: '', k: 0, r: '', f: 0, p: '' });
    await arm(oldMatch.id, oldMatch.recipient, 'm');
    const muted = await conversation();
    await db.admin.query(`UPDATE matches SET flags = flags | CASE WHEN user_lo = $2 THEN 4 ELSE 8 END WHERE id = $1`, [muted.id, muted.recipient]);
    await last(muted.id, muted.peer);
    await arm(muted.id, muted.recipient, 't');
    const noMessages = await conversation({ recipient: { flags: 15 & ~1 } });
    await last(noMessages.id, noMessages.peer);
    await arm(noMessages.id, noMessages.recipient, 't');
    const noMatches = await conversation({ recipient: { flags: 15 & ~2 } });
    await arm(noMatches.id, noMatches.recipient, 'm');
    const result = await sweep();
    expect(result).toMatchObject({ taken: 5, queued: 0, dropped: { old: 2, muted: 1, switched_off: 2 } });
  });

  it('drops a member whose person has the conversation on screen, or already had a reminder today', async () => {
    const viewing = await conversation();
    await last(viewing.id, viewing.peer);
    await redis.set(c.viewing(viewing.recipient), viewing.id, 'EX', 60);
    await arm(viewing.id, viewing.recipient, 't');
    const capped = await conversation();
    await last(capped.id, capped.peer);
    await redis.set(keys.nudgeDay(capped.recipient), '1', 'EX', 3_600);
    await arm(capped.id, capped.recipient, 't');
    expect(await sweep()).toMatchObject({ taken: 2, queued: 0, dropped: { viewing: 1, capped: 1 } });
    expect(await redis.zscore(keys.nudgeDue(), nudgeMember(capped.id, capped.recipient, 't'))).toBeNull();
  });

  it('sends one reminder a day to a person owed several, the oldest due first', async () => {
    const first = await conversation();
    await last(first.id, first.peer);
    await arm(first.id, first.recipient, 't', noon - 2 * HOUR);
    const peer = await person('Cleo');
    const second = ids.nextId();
    const [lo, hi] = BigInt(first.recipient) < BigInt(peer) ? [first.recipient, peer] : [peer, first.recipient];
    await db.admin.query(`INSERT INTO matches (id, user_lo, user_hi, source) VALUES ($1, $2, $3, 1)`, [second, lo, hi]);
    await last(second, peer);
    await arm(second, first.recipient, 't', noon - HOUR);
    expect(await sweep()).toMatchObject({ taken: 2, queued: 1, dropped: { capped: 1 } });
    expect(await jobOf(first.id, first.recipient)).toBeTruthy();
    expect(await jobOf(second, first.recipient)).toBeUndefined();
  });

  it('puts a member back for the end of the person’s night, as campaigns place their day', async () => {
    const night = nextUtc(22);
    const s = await conversation();
    await last(s.id, s.peer);
    const member = await arm(s.id, s.recipient, 't', night - HOUR);
    expect(await sweep(night)).toMatchObject({ taken: 1, queued: 0, deferred: 1 });
    // 09:00 in Tehran (UTC+3:30) is 05:30 UTC the next morning.
    const morning = Number(await redis.zscore(keys.nudgeDue(), member));
    expect(new Date(morning).toISOString().slice(11, 16)).toBe('05:30');
    expect(morning - night).toBe(7.5 * HOUR);
    expect(await redis.exists(keys.nudgeDay(s.recipient))).toBe(0);
    // Taken again in the morning, it goes out.
    expect(await sweep(morning + 60_000)).toMatchObject({ taken: 1, queued: 1 });
    expect(await jobOf(s.id, s.recipient, morning + 60_000)).toBeTruthy();
  });

  it('takes only what is due, and leaves a member armed again after it was taken', async () => {
    const s = await conversation();
    await last(s.id, s.peer);
    const later = await arm(s.id, s.recipient, 't', noon + NUDGE_SWEEP_EVERY_MS);
    expect(await sweep()).toMatchObject({ taken: 0, queued: 0 });
    expect(Number(await redis.zscore(keys.nudgeDue(), later))).toBe(noon + NUDGE_SWEEP_EVERY_MS);
    await redis.zrem(keys.nudgeDue(), later);
  });

  it('drops what it takes while chat.nudge is off', async () => {
    const s = await conversation();
    await last(s.id, s.peer);
    await arm(s.id, s.recipient, 't');
    await db.admin.query(`UPDATE public.app_config SET value = '{"enabled": false, "afterHours": 24}' WHERE key = 'chat.nudge'`);
    try {
      // Services of their own: the settings are read afresh.
      const result = await sweep(noon, { ...context, services: { ...services } });
      expect(result).toMatchObject({ taken: 1, queued: 0, dropped: { off: 1 }, statements: 0 });
      expect(await jobOf(s.id, s.recipient)).toBeUndefined();
      expect(await redis.zcard(keys.nudgeDue())).toBe(0);
    } finally {
      await db.admin.query(`UPDATE public.app_config SET value = '{"enabled": true, "afterHours": 24}' WHERE key = 'chat.nudge'`);
    }
  });
});
