import { randomBytes, randomInt } from 'node:crypto';
import { createPool, creditWallet, instrumentPool, statementCounter, type Pool } from '@app/db';
import { userChannel, type Entitlements } from '@app/shared';
import { accountJobIds, accountJobNames, FakeRealtimePublisher, IdGenerator, createKeys, createPublicIds, queuePrefix } from '@app/shared/server';
import { Queue, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, type JobContext } from '../src/index.js';
import { FakePhotoModerator } from '../src/photos/moderation.js';
import { accountQueue } from '../src/queues/account.js';
import { referralCheckJob, referralSweepJob } from '../src/queues/referral.js';
import type { WorkerServices } from '../src/services.js';
import { ensureGroupRoles, hasDatabase, loginRole, migratedDatabase, type TestDatabase } from './db.js';
import { TEST_REDIS_URL, baseEnv, connect, hasRedis } from './support.js';

/**
 * Invite claims decided by the worker as the application's role runs them:
 * a qualified invitee rewards both people once (wallet_ledger reason 5,
 * store 0), the inviter hears `entitlement` and gets the reward push; an
 * unqualified one waits; an inviter not active, an invitee who left, an
 * inviter past the cap and one whose number the invitee hides from are
 * refused with their reasons (the invitee still rewarded in the last two,
 * the last inviter told nothing); an old claim expires; a second check or a retry
 * rewards nothing more; the daily sweep expires, refuses and queues checks
 * under its lease.
 */

const DAY = 86_400_000;
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';

describe.skipIf(!hasDatabase || !hasRedis)('referrals in the worker (PostgreSQL as app_rw, Valkey)', () => {
  let db: TestDatabase;
  let pg: Pool;
  let redis: Redis;
  let ids: IdGenerator;
  let context: JobContext;
  let other: JobContext;
  let role: Awaited<ReturnType<typeof loginRole>>;
  let account: Queue;
  let push: Queue;
  const realtime = new FakeRealtimePublisher();
  const prefix = `t${randomBytes(4).toString('hex')}:`;
  const keys = createKeys(prefix);
  const env = baseEnv();
  const publicIds = createPublicIds(env['ID_PUBLIC_KEY']!, env['ID_BILLING_KEY']!);

  beforeAll(async () => {
    await ensureGroupRoles();
    role = await loginRole(['app_rw']);
    db = await migratedDatabase();
    pg = instrumentPool(createPool({ connectionString: db.urlFor(role.name, role.password), applicationName: 'referral-test', max: 3 }), statementCounter);
    redis = connect();
    ids = new IdGenerator({ redis, keyPrefix: prefix });
    await ids.start();
    const services: WorkerServices = { pg, cache: redis, ids, keys, publicIds, realtime, media: null, photoModerator: new FakePhotoModerator({ autoApprove: false }) };
    const config = loadConfig({ ...env, DATABASE_URL: db.url, REDIS_URL: TEST_REDIS_URL ?? '', REDIS_KEY_PREFIX: prefix, WORKER_ID: 'referral-a' });
    context = { config, redis, log: pino({ level: 'silent' }), services, token: 'test-token' };
    other = { ...context, config: { ...config, workerId: 'referral-b' } };
    account = new Queue('account', { connection: redis, prefix: queuePrefix(prefix) });
    push = new Queue('push', { connection: redis, prefix: queuePrefix(prefix) });
  }, 90_000);

  afterAll(async () => {
    await account?.close();
    await push?.close();
    await ids?.stop();
    await pg?.end();
    const left = await redis.keys(`${prefix}*`);
    if (left.length > 0) await redis.del(...left);
    await redis?.quit();
    await db?.drop();
    await role?.drop();
  });

  beforeEach(async () => {
    await settings({ cap_per_30_days: 10, pending_days: 30 });
    realtime.published.length = 0;
  });

  /** Changes `referral.settings` as the panel does (the row, then `cfg:v`). */
  async function settings(patch: Record<string, unknown>): Promise<void> {
    await db.admin.query(`UPDATE app_config SET value = value || $1::jsonb WHERE key = 'referral.settings'`, [JSON.stringify(patch)]);
    await redis.incr(keys.configVersion());
  }

  async function person(options: { status?: number; photo?: boolean; verified?: boolean } = {}): Promise<string> {
    const id = ids.nextId();
    const status = options.status ?? 3;
    if (status === 8) await db.admin.query(`INSERT INTO users (id, status, deleted_at) VALUES ($1, 8, now())`, [id]);
    else {
      await db.admin.query(
        `INSERT INTO users (id, status, birth_date, gender, is_verified, deleted_at) VALUES ($1, $2, '1993-05-06', 1, $3, CASE WHEN $2::smallint = 7 THEN now() END)`,
        [id, status, options.verified ?? false],
      );
    }
    if (options.photo) {
      await db.admin.query(`INSERT INTO photos (id, user_id, position, status, width, height, blob_ver) VALUES ($1, $2, 0, 3, 1080, 1350, 1)`, [ids.nextId(), id]);
    }
    return id;
  }

  /** The inviter's code row and a claim of the invitee made `daysAgo` days ago (1 pending, or decided as given). */
  async function claim(inviterId: string, inviteeId: string, options: { daysAgo?: number; status?: number; decidedDaysAgo?: number } = {}): Promise<void> {
    const code = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    await db.admin.query(`INSERT INTO referral_codes (user_id, code) VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING`, [inviterId, code]);
    const status = options.status ?? 1;
    await db.admin.query(
      `INSERT INTO referrals (invitee_id, inviter_id, created_at, status, decided_at)
       VALUES ($1, $2, now() - make_interval(days => $3::integer), $4::smallint,
               CASE WHEN $4::smallint = 1 THEN NULL ELSE now() - make_interval(days => $5::integer) END)`,
      [inviteeId, inviterId, options.daysAgo ?? 0, status, options.decidedDaysAgo ?? 0],
    );
  }

  const check = (userId: string, atMs = Date.now()) => referralCheckJob({ data: { userId, atMs } }, context);

  async function state(inviteeId: string): Promise<{ status: number; refuse_reason: number | null; decided: boolean }> {
    const { rows } = await db.admin.query<{ status: number; refuse_reason: number | null; decided: boolean }>(
      `SELECT status, refuse_reason, decided_at IS NOT NULL AS decided FROM referrals WHERE invitee_id = $1`,
      [inviteeId],
    );
    return rows[0]!;
  }

  async function ledger(userId: string): Promise<{ item: number; store: number; delta: number; ref_id: string }[]> {
    const { rows } = await db.admin.query<{ item: number; store: number; delta: number; ref_id: string }>(
      `SELECT item, store, delta, ref_id::text FROM wallet_ledger WHERE user_id = $1 AND reason = 5 ORDER BY id`,
      [userId],
    );
    return rows;
  }

  it('rewards both people once a qualified invitee is checked, tells the inviter, and never twice', async () => {
    await settings({ inviter_reward: { item: 'super_like', quantity: 3 }, invitee_reward: { item: 'boost', quantity: 1 } });
    const inviter = await person({ photo: true });
    const invitee = await person({ photo: true });
    await claim(inviter, invitee);
    // The inviter's Play build has a cached view: it hears the change.
    await redis.set(keys.entitlements(inviter, 1), '{}');

    expect(await check(invitee)).toEqual({ outcome: 'rewarded', published: true, pushed: true });
    expect(await state(invitee)).toEqual({ status: 2, refuse_reason: null, decided: true });
    expect(await ledger(inviter)).toEqual([{ item: 1, store: 0, delta: 3, ref_id: invitee }]);
    expect(await ledger(invitee)).toEqual([{ item: 2, store: 0, delta: 1, ref_id: invitee }]);

    const told = realtime.on(userChannel(publicIds.user.encode(inviter))).filter((e) => e.t === 'entitlement');
    expect(told).toHaveLength(1);
    expect((told[0]!.d as Entitlements).wallet.superlike).toBe(3);
    // The invitee's reward shows with their next read; nothing is published to them.
    expect(realtime.on(userChannel(publicIds.user.encode(invitee)))).toEqual([]);

    const job = await push.getJob(`send.referral.${invitee}`);
    expect(job?.data).toEqual({ type: 'referral_reward', userId: inviter });

    // A second check, or a retry of the first: the claim is no longer pending.
    expect(await check(invitee)).toEqual({ outcome: 'none' });
    expect(await ledger(inviter)).toHaveLength(1);
    expect(await ledger(invitee)).toHaveLength(1);
    // The ledger's partial unique index refuses a second reward for the same invitee.
    await expect(
      creditWallet(pg, { userId: inviter, item: 1, store: 0, quantity: 1, reason: 5, ledgerId: ids.nextId(), refId: invitee, adminId: null }),
    ).rejects.toMatchObject({ code: '23505' });
    await settings({ inviter_reward: { item: 'boost', quantity: 1 } });
  });

  it('leaves an invitee who does not qualify yet waiting, until a photo is approved', async () => {
    const inviter = await person({ photo: true });
    const invitee = await person();
    await claim(inviter, invitee);
    expect(await check(invitee)).toEqual({ outcome: 'waiting' });
    expect(await state(invitee)).toEqual({ status: 1, refuse_reason: null, decided: false });
    // Shadowbanned: still waiting, whatever the photo.
    await db.admin.query(`INSERT INTO photos (id, user_id, position, status, width, height, blob_ver) VALUES ($1, $2, 0, 3, 1080, 1350, 1)`, [ids.nextId(), invitee]);
    await db.admin.query(`UPDATE users SET is_shadowbanned = true WHERE id = $1`, [invitee]);
    expect(await check(invitee)).toEqual({ outcome: 'waiting' });
    await db.admin.query(`UPDATE users SET is_shadowbanned = false WHERE id = $1`, [invitee]);
    expect(await check(invitee)).toMatchObject({ outcome: 'rewarded' });
  });

  it('waits for a verified invitee when the settings ask for it', async () => {
    await settings({ qualify: 'verified' });
    try {
      const inviter = await person({ photo: true });
      const invitee = await person({ photo: true });
      await claim(inviter, invitee);
      expect(await check(invitee)).toEqual({ outcome: 'waiting' });
      await db.admin.query(`UPDATE users SET is_verified = true WHERE id = $1`, [invitee]);
      expect(await check(invitee)).toMatchObject({ outcome: 'rewarded' });
    } finally {
      await settings({ qualify: 'approved' });
    }
  });

  it('refuses when the inviter is not active (reason 3) or the invitee left (reason 5), rewarding nobody', async () => {
    const banned = await person({ status: 6, photo: true });
    const invitee = await person({ photo: true });
    await claim(banned, invitee);
    expect(await check(invitee)).toEqual({ outcome: 'refused', reason: 'inviter_inactive', inviteeRewarded: false });
    expect(await state(invitee)).toEqual({ status: 3, refuse_reason: 3, decided: true });

    const shadow = await person({ photo: true });
    await db.admin.query(`UPDATE users SET is_shadowbanned = true WHERE id = $1`, [shadow]);
    const second = await person({ photo: true });
    await claim(shadow, second);
    expect(await check(second)).toMatchObject({ outcome: 'refused', reason: 'inviter_inactive' });

    const inviter = await person({ photo: true });
    const gone = await person({ status: 7, photo: true });
    await claim(inviter, gone);
    expect(await check(gone)).toEqual({ outcome: 'refused', reason: 'invitee_left', inviteeRewarded: false });
    expect(await state(gone)).toEqual({ status: 3, refuse_reason: 5, decided: true });

    for (const id of [banned, invitee, shadow, second, inviter, gone]) expect(await ledger(id)).toEqual([]);
    expect(await push.getJob(`send.referral.${invitee}`)).toBeUndefined();
  });

  it('refuses past the inviter’s 30-day cap (reason 4), the invitee still rewarded; older rewards do not count', async () => {
    await settings({ cap_per_30_days: 1 });
    const inviter = await person({ photo: true });
    // A reward 40 days ago is outside the window.
    await claim(inviter, await person({ photo: true }), { daysAgo: 45, status: 2, decidedDaysAgo: 40 });
    const first = await person({ photo: true });
    const second = await person({ photo: true });
    await claim(inviter, first);
    await claim(inviter, second);
    expect(await check(first)).toMatchObject({ outcome: 'rewarded' });
    expect(await check(second)).toEqual({ outcome: 'refused', reason: 'cap_reached', inviteeRewarded: true });
    expect(await state(second)).toEqual({ status: 3, refuse_reason: 4, decided: true });
    expect(await ledger(inviter)).toEqual([{ item: 2, store: 0, delta: 1, ref_id: first }]);
    expect(await ledger(second)).toEqual([{ item: 2, store: 0, delta: 1, ref_id: second }]);
    expect(await push.getJob(`send.referral.${second}`)).toBeUndefined();
  });

  it('refuses an inviter whose number the invitee hides from (reason 6): the invitee is rewarded, the inviter gets and hears nothing', async () => {
    const inviter = await person({ photo: true });
    const invitee = await person({ photo: true });
    await claim(inviter, invitee);
    await db.admin.query(`INSERT INTO hidden_contacts (id, owner_id, viewer_id, hash_kid, subject_hash) VALUES ($1, $2, $3, 1, $4)`, [ids.nextId(), invitee, inviter, randomBytes(32)]);
    await redis.set(keys.entitlements(inviter, 1), '{}');
    const version = await redis.get(keys.entitlementsVersion(inviter));
    expect(await check(invitee)).toEqual({ outcome: 'refused', reason: 'inviter_hidden', inviteeRewarded: true });
    expect(await state(invitee)).toEqual({ status: 3, refuse_reason: 6, decided: true });
    expect(await ledger(inviter)).toEqual([]);
    expect(await ledger(invitee)).toEqual([{ item: 2, store: 0, delta: 1, ref_id: invitee }]);
    expect(await push.getJob(`send.referral.${invitee}`)).toBeUndefined();
    expect(realtime.on(userChannel(publicIds.user.encode(inviter)))).toEqual([]);
    expect(await redis.get(keys.entitlements(inviter, 1))).toBe('{}');
    expect(await redis.get(keys.entitlementsVersion(inviter))).toBe(version);

    // The other way round changes nothing: whoever the inviter hides from may still be the one they invited.
    const guest = await person({ photo: true });
    await claim(inviter, guest);
    await db.admin.query(`INSERT INTO hidden_contacts (id, owner_id, viewer_id, hash_kid, subject_hash) VALUES ($1, $2, $3, 1, $4)`, [ids.nextId(), inviter, guest, randomBytes(32)]);
    expect(await check(guest)).toMatchObject({ outcome: 'rewarded' });
    expect(await push.getJob(`send.referral.${guest}`)).toBeDefined();
  });

  it('expires a claim older than pending_days when it is checked', async () => {
    await settings({ pending_days: 5 });
    const inviter = await person({ photo: true });
    const invitee = await person({ photo: true });
    await claim(inviter, invitee, { daysAgo: 6 });
    expect(await check(invitee)).toEqual({ outcome: 'expired' });
    expect(await state(invitee)).toEqual({ status: 4, refuse_reason: null, decided: true });
    expect(await ledger(invitee)).toEqual([]);
  });

  it('is dispatched by the account queue', async () => {
    const inviter = await person({ photo: true });
    const invitee = await person({ photo: true });
    await claim(inviter, invitee);
    const job = { name: accountJobNames.referral, data: { userId: invitee, atMs: Date.now() } } as unknown as Job;
    expect(await accountQueue().process(job as never, context)).toMatchObject({ outcome: 'rewarded' });
  });

  it('sweeps daily under its lease: expires, refuses those who left, queues a check of each qualified claim', async () => {
    await db.admin.query(`DELETE FROM referrals WHERE status = 1`);
    const lease = `${prefix}lease:${accountJobNames.referralSweep}`;
    await redis.del(lease);
    const inviter = await person({ photo: true });
    const old = await person({ photo: true });
    const gone = await person({ status: 8 });
    const ready = await person({ photo: true });
    const readyToo = await person({ photo: true });
    const notYet = await person();
    await claim(inviter, old, { daysAgo: 31 });
    await claim(inviter, gone, { daysAgo: 2 });
    await claim(inviter, ready, { daysAgo: 3 });
    await claim(inviter, readyToo, { daysAgo: 1 });
    await claim(inviter, notYet, { daysAgo: 1 });

    const now = Date.now();
    const out = await referralSweepJob(context, { batch: 1, now: () => now });
    expect(out).toEqual({ leased: true, refused: 1, expired: 1, queued: 2 });
    expect(await state(old)).toEqual({ status: 4, refuse_reason: null, decided: true });
    expect(await state(gone)).toEqual({ status: 3, refuse_reason: 5, decided: true });
    expect(await state(notYet)).toMatchObject({ status: 1 });
    const day = Math.floor(now / DAY) * DAY;
    for (const id of [ready, readyToo]) {
      const job = await account.getJob(accountJobIds.referral(id, day));
      expect(job?.name).toBe('referral');
      expect(job?.data).toEqual({ userId: id, atMs: day });
    }
    expect(await account.getJob(accountJobIds.referral(notYet, day))).toBeUndefined();

    // Another runner while the lease is held does nothing.
    expect(await referralSweepJob(other)).toEqual({ leased: false, refused: 0, expired: 0, queued: 0 });
    await redis.del(lease);
  });
});
