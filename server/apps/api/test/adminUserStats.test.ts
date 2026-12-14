import { adminUserStatsSchema, problemSchemaFor, type AdminUserStats } from '@app/shared';
import { quotaKey, useQuota } from '@app/shared/server';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { migratedDatabase, row, seedUser, statements, type SeededUser, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, startAdminHarness, type AdminHarness } from './adminSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The user page's figures (`GET /v1/admin/users/{id}/stats`) on PostgreSQL
 * and Valkey: the shape with every name filled, the quota counters from
 * kv-core (0 without a key, null when Valkey fails), one statement, no
 * caching, 404 for a purged or unknown person and 403 without `users.read`.
 */

describe.skipIf(!hasInfrastructure)("admin: a person's figures", () => {
  let db: TestDatabase;
  let h: AdminHarness;
  const tokens = new Map<string, string>();
  const bodies: string[] = [];
  const rawIds: string[] = [];
  let sara: SeededUser;
  let quiet: SeededUser;
  let purged: SeededUser;

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db);
    for (const role of ['superadmin', 'support', 'marketing', 'analyst']) tokens.set(role, (await adminAs(h, role)).accessToken);
    sara = await seedUser(h, { name: 'Sara Ahmadi' });
    quiet = await seedUser(h, { name: 'Quiet One' });
    purged = await seedUser(h, { status: 8 });
    const others: SeededUser[] = [];
    for (let i = 0; i < 4; i += 1) others.push(await seedUser(h, { name: `Other ${i}` }));
    for (const u of [sara, quiet, purged, ...others]) rawIds.push(u.id);
    const [a, b, c, d] = others as [SeededUser, SeededUser, SeededUser, SeededUser];

    // Two likes and a super like received, one like given (not counted).
    for (const [actor, kind] of [[a, 1], [b, 1], [c, 2]] as const) {
      await db.sql.query(`INSERT INTO likes (target_id, actor_id, id, kind) VALUES ($1, $2, id_next(), $3)`, [sara.id, actor.id, kind]);
    }
    await db.sql.query(`INSERT INTO likes (target_id, actor_id, id, kind) VALUES ($1, $2, id_next(), 1)`, [d.id, sara.id]);
    // Matches: a super like the other one wrote first in and Sara answered, a mutual like Sara started, one Sara unmatched.
    const pair = (x: string, y: string) => (BigInt(x) < BigInt(y) ? [x, y] : [y, x]);
    const matchIds: string[] = [];
    for (const [other, source, state] of [[a, 2, 1], [b, 1, 1], [c, 4, 2]] as const) {
      const id = h.app.ids.nextId();
      const [lo, hi] = pair(sara.id, other.id);
      await db.sql.query(
        `INSERT INTO matches (id, user_lo, user_hi, source, state, ended_at, ended_by)
         VALUES ($1, $2, $3, $4, $5::smallint, CASE WHEN $5::smallint > 1 THEN now() END,
                 CASE WHEN $5::smallint > 1 THEN CASE WHEN $2::bigint = $6::bigint THEN 1 ELSE 2 END END)`,
        [id, lo, hi, source, state, sara.id],
      );
      matchIds.push(id);
    }
    const say = (matchId: string, sender: string, ms: number) =>
      db.sql.query(`INSERT INTO messages (match_id, id, sender_id, kind, body) VALUES ($1, $1::bigint + ($2::bigint << 22), $3, 1, 'x')`, [matchId, ms, sender]);
    await say(matchIds[0]!, a.id, 5);
    await say(matchIds[0]!, sara.id, 9);
    await say(matchIds[1]!, sara.id, 5);
    // Requests: one sent and accepted, one received and pending.
    for (const [from, to, status] of [[sara, d, 2], [d, sara, 1]] as const) {
      await db.sql.query(`INSERT INTO message_requests (id, from_id, to_id, status, decided_at, body) VALUES (id_next(), $1, $2, $3::smallint, CASE WHEN $3::smallint <> 1 THEN now() END, 'hi')`, [
        from.id,
        to.id,
        status,
      ]);
    }
    // Today's likes and this week's super likes, as the swipe path counts them.
    await h.redis.set(quotaKey(h.app.keys, 'likes', sara.id), '7');
    await h.redis.set(quotaKey(h.app.keys, 'superlikes', sara.id), '2');
  }, 120_000);

  afterAll(async () => {
    // People are public ids on the admin wire: no seeded raw id in any answer of the suite.
    for (const id of rawIds) for (const body of bodies) expect(body.includes(id), `raw id ${id} in a response`).toBe(false);
    await h?.close();
    await db?.drop();
  });

  async function get(url: string, role: string | null = 'superadmin'): Promise<LightMyRequestResponse> {
    const response = await admin(h, url, undefined, role === null ? {} : { token: tokens.get(role)! });
    bodies.push(response.body);
    return response;
  }

  async function stats(user: SeededUser, role = 'superadmin'): Promise<AdminUserStats> {
    const response = await get(`/v1/admin/users/${user.publicUid}/stats`, role);
    expect(response.statusCode, response.body).toBe(200);
    expect(statements(response)).toBe(1);
    expect(response.headers['cache-control']).toBe('no-store');
    return adminUserStatsSchema.parse(response.json());
  }

  it("answers a person's figures, every name filled, in one statement, uncached and unaudited", async () => {
    const audits = async () => (await row<{ n: string }>(db, `SELECT count(*)::text AS n FROM audit_log`)).n;
    const before = await audits();
    const value = await stats(sara);
    expect(await audits()).toBe(before);
    expect(value).toEqual({
      likes: { received: 3, superReceived: 1, windowDays: h.app.cfg.get().app['likes.window_days'], givenToday: 7, superGivenThisWeek: 2 },
      matches: {
        total: 3,
        active: 2,
        bySource: { like: 1, superLike: 1, request: 0, itemLike: 1, social: 0 },
        ended: { byThem: 1, byOther: 0, byBlock: 0, byBanOrDeletion: 0, byAdmin: 0 },
      },
      requests: {
        sent: { pending: 0, accepted: 1, declined: 0, expired: 0, withdrawn: 0 },
        received: { pending: 1, accepted: 0, declined: 0, expired: 0, withdrawn: 0 },
        keptDays: h.app.cfg.get().app['retention.message_requests_days'],
      },
      conversations: { matches: 3, withMessages: 2, bothWrote: 1, startedByThem: 1, replyRate: 1 },
    });
  });

  it('reads 0 for a counter that has no key, and counts an unlimited plan’s likes too', async () => {
    const before = await stats(quiet);
    expect(before.likes).toMatchObject({ received: 0, superReceived: 0, givenToday: 0, superGivenThisWeek: 0 });
    expect(before.conversations).toEqual({ matches: 0, withMessages: 0, bothWrote: 0, startedByThem: 0, replyRate: null });
    // The swipe path counts with a limit of -1 for a plan without one (and for test accounts): the counter moves all the same.
    await useQuota(h.app.redis, h.app.keys, 'likes', quiet.id, -1);
    await useQuota(h.app.redis, h.app.keys, 'superlikes', quiet.id, -1);
    expect((await stats(quiet)).likes).toMatchObject({ givenToday: 1, superGivenThisWeek: 1 });
  });

  /** Spies on kv-core's MGET and tells the quota read (two keys of `quota`) from the session checks. */
  function spyOnQuotaRead(fail: boolean) {
    const redis = h.app.redis;
    const original = redis.mget.bind(redis) as (...keys: string[]) => Promise<(string | null)[]>;
    const quotaPrefix = quotaKey(h.app.keys, 'likes', sara.id).split(':').slice(0, 2).join(':');
    const isQuota = (args: unknown[]) => args.some((key) => typeof key === 'string' && key.startsWith(quotaPrefix));
    let quotaReads = 0;
    const spy = vi.spyOn(redis, 'mget').mockImplementation(((...args: string[]) => {
      if (!isQuota(args)) return original(...args);
      quotaReads += 1;
      return fail ? Promise.reject(new Error('valkey down')) : original(...args);
    }) as typeof redis.mget);
    return { reads: () => quotaReads, restore: () => spy.mockRestore() };
  }

  it('gives null counters when Valkey fails, and the database figures all the same', async () => {
    const quota = spyOnQuotaRead(true);
    try {
      const value = await stats(sara);
      expect(value.likes).toMatchObject({ received: 3, givenToday: null, superGivenThisWeek: null });
      expect(value.matches.total).toBe(3);
      expect(quota.reads()).toBe(1);
    } finally {
      quota.restore();
    }
    expect(h.logs.some((line) => line.includes('quota counters unreadable'))).toBe(true);
  });

  it('answers 404 for a purged or unknown person without reading Valkey, and 400 for a non-id', async () => {
    const quota = spyOnQuotaRead(false);
    try {
      for (const id of [purged.publicUid, h.app.publicIds.user.encode('99999999999999')]) {
        const response = await get(`/v1/admin/users/${id}/stats`);
        expect(response.statusCode, response.body).toBe(404);
        problemSchemaFor('not_found').parse(response.json());
      }
      expect(quota.reads()).toBe(0);
    } finally {
      quota.restore();
    }
    expect((await get('/v1/admin/users/123/stats')).statusCode).toBe(400);
  });

  it('is read with users.read only', async () => {
    expect((await stats(sara, 'support')).matches.total).toBe(3);
    for (const role of ['marketing', 'analyst']) {
      const response = await get(`/v1/admin/users/${sara.publicUid}/stats`, role);
      expect(response.statusCode, role).toBe(403);
      problemSchemaFor('forbidden').parse(response.json());
    }
    expect((await get(`/v1/admin/users/${sara.publicUid}/stats`, null)).statusCode).toBe(401);
  });
});
