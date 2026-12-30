import { randomUUID } from 'node:crypto';
import {
  ADMIN_FRESH_MINUTES,
  GROUP_GIFT_PEOPLE_MAX,
  GROUP_GIFT_WAIT_SECONDS,
  adminBulkResultSchema,
  adminGiftResultSchema,
  adminGroupGiftListSchema,
  adminGroupGiftPreviewSchema,
  adminGroupGiftResultSchema,
} from '@app/shared';
import { FakeRealtimePublisher, FakeStoreVerifier } from '@app/shared/server';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GROUP_GIFTS_PER_HOUR } from '../src/routes/adminGifts.js';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, migratedDatabase, row, rows, seedUser, statements, type SeededUser, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, auditRows, installAuditFailure, lastAudit, refuseAudit, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * Gifts from the panel, end to end: one person's (the wallet or the days of
 * a plan, their row, the event their app hears, the request done once), the
 * same gift to several chosen people, and a gift to a group: the owner's
 * alone, counted first, begun with everybody frozen, stopped; and every cap
 * of it held by the server whatever is asked.
 */

const DAY = 86_400_000;
const USER = 1;

describe.skipIf(!hasInfrastructure)('admin: gifts', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  const jobs = new MemoryJobProducer();
  const realtime = new FakeRealtimePublisher();
  let owner: AdminSession;
  let adminRole: AdminSession;
  let finance: AdminSession;
  let support: AdminSession;

  beforeAll(async () => {
    db = await migratedDatabase();
    await installAuditFailure(db);
    h = await startAdminHarness(db, {}, { jobs, realtime, store: { verifiers: { play: new FakeStoreVerifier('play') } } });
    owner = await adminAs(h, 'superadmin');
    adminRole = await adminAs(h, 'admin');
    finance = await adminAs(h, 'finance');
    support = await adminAs(h, 'support');
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  beforeEach(async () => {
    realtime.published.length = 0;
    jobs.jobs.length = 0;
    await refuseAudit(db);
  });

  const send = (session: AdminSession, method: 'GET' | 'POST', url: string, body?: unknown) => admin(h, url, body, { token: session.accessToken, method });
  const person = () => seedUser(h, { store: 1, name: 'Receiver' });
  const gift = (session: AdminSession, user: SeededUser, body: Record<string, unknown>) => send(session, 'POST', `/v1/admin/users/${user.publicUid}/gift`, { requestId: randomUUID(), ...body });
  const fault = (res: LightMyRequestResponse) => {
    const body = res.json<{ reason?: string; errors?: { pointer: string; code: string }[] }>();
    return [res.statusCode, body.errors?.[0]?.pointer ?? null, body.errors?.[0]?.code ?? body.reason ?? null];
  };
  const held = async (userId: string, item = 1) =>
    (await rows<{ balance: number }>(db, 'SELECT balance FROM wallet_balances WHERE user_id = $1 AND item = $2 AND store = 0', [userId, item]))[0]?.balance ?? 0;
  const told = (u: SeededUser) => realtime.published.filter((p) => p.envelope.t === 'entitlement' && p.channels.some((c) => c.endsWith(u.publicUid)));

  // ─── One person ─────────────────────────────────────────────────────────

  describe('to one person', () => {
    it('gives something for the wallet in three statements: their row, the audit’s, and the app they have open hears it', async () => {
      const u = await person();
      expect((await call(h, '/v1/me/entitlements', { token: u.token, client: 'play/120' })).statusCode).toBe(200);
      const res = await gift(finance, u, { what: 'superlike', amount: 5, note: 'Waited two days for an answer' });
      expect(res.statusCode, res.body).toBe(201);
      expect(statements(res)).toBeLessThanOrEqual(4);
      expect(adminGiftResultSchema.parse(res.json())).toEqual({ given: { what: 'superlike', amount: 5, plan: null, balanceAfter: 5 }, sideEffects: 'done' });
      expect(await held(u.id)).toBe(5);
      expect(told(u)).toHaveLength(1);
      const audit = await lastAudit(db, { action: 'wallet.gift', targetType: USER, targetId: u.id });
      expect(audit).toMatchObject({ admin_id: finance.account.id, detail: { item: 'superlike', balance: 'gifts', delta: 5, balanceAfter: 5, note: 'Waited two days for an answer' } });
    });

    it('gives every kind the app has, and needs no reason', async () => {
      const u = await person();
      for (const [i, what] of (['superlike', 'boost', 'spotlight', 'dm'] as const).entries()) {
        expect((await gift(finance, u, { what, amount: i + 1 })).statusCode, what).toBe(201);
        expect(await held(u.id, i + 1), what).toBe(i + 1);
      }
      expect((await lastAudit(db, { action: 'wallet.gift', targetType: USER, targetId: u.id }))?.detail).toMatchObject({ item: 'dm', note: null });
    });

    it('begins the days of a plan after those they have, with the jobs that end and begin them', async () => {
      const u = await person();
      const first = adminGiftResultSchema.parse((await gift(finance, u, { what: 'plan_days', plan: 'plus', amount: 30 })).json()).given;
      const again = await gift(finance, u, { what: 'plan_days', plan: 'plus', amount: 7 });
      expect(again.statusCode, again.body).toBe(201);
      expect(statements(again)).toBeLessThanOrEqual(6);
      const second = adminGiftResultSchema.parse(again.json()).given;
      expect(second.startsAt).toBe(first.endsAt);
      expect(Date.parse(second.endsAt!) - Date.parse(second.startsAt!)).toBe(7 * DAY);
      const at = jobs.jobs.filter((j) => j.queue === 'iap' && j.name === 'sub-end').map((j) => j.data['atMs']);
      expect(at).toEqual([Date.parse(first.endsAt!) + 1_000, Date.parse(second.endsAt!) + 1_000, Date.parse(second.startsAt!)]);
      expect((await lastAudit(db, { action: 'grant.create', targetType: USER, targetId: u.id }))?.detail).toMatchObject({ plan: 'plus', days: 7, startsAt: second.startsAt, endsAt: second.endsAt, reason: null });
      // The list of grants shows both, with a dash where nobody wrote why.
      const grants = (await send(finance, 'GET', `/v1/admin/grants?user=${u.publicUid}`)).json<{ items: { reason: string }[] }>().items;
      expect(grants.map((g) => g.reason)).toEqual(['\u2014', '\u2014']);
    });

    it('does a request once, and once more only when it wrote nothing', async () => {
      const u = await person();
      const body = { requestId: randomUUID(), what: 'boost', amount: 1 };
      await refuseAudit(db, 'wallet.gift');
      expect((await gift(finance, u, body)).statusCode).toBe(500);
      await refuseAudit(db);
      expect((await gift(finance, u, body)).statusCode).toBe(201);
      expect(fault(await gift(finance, u, body))).toEqual([409, null, 'duplicate_request']);
      expect(await held(u.id, 2)).toBe(1);
    });

    it('refuses what is too much, unknown or half said, and a person who is not there', async () => {
      const u = await person();
      expect(fault(await gift(finance, u, { what: 'plan_days', plan: 'plus', amount: 367 }))).toEqual([422, '/amount', 'gift_too_big']);
      expect((await gift(finance, u, { what: 'superlike', amount: 1_001 })).statusCode).toBe(400);
      expect((await gift(finance, u, { what: 'superlike', amount: 0 })).statusCode).toBe(400);
      expect((await gift(finance, u, { what: 'money', amount: 1 })).statusCode).toBe(400);
      expect((await gift(finance, u, { what: 'plan_days', amount: 3 })).statusCode).toBe(400);
      expect((await gift(finance, u, { what: 'superlike', plan: 'plus', amount: 3 })).statusCode).toBe(400);
      expect(fault(await gift(finance, u, { what: 'plan_days', plan: 'free', amount: 3 }))).toEqual([422, '/plan', 'free_plan']);
      expect(fault(await gift(finance, u, { what: 'plan_days', plan: 'nosuchplan', amount: 3 }))).toEqual([422, '/plan', 'unknown_plan']);
      const gone = await seedUser(h, { status: 8 });
      expect((await gift(finance, gone, { what: 'superlike', amount: 1 })).statusCode).toBe(404);
      expect(await held(u.id)).toBe(0);
    });

    it('is for who may give: nobody else', async () => {
      const u = await person();
      for (const role of ['moderator', 'marketing', 'analyst']) {
        const res = await gift(await adminAs(h, role), u, { what: 'superlike', amount: 1 });
        expect(res.statusCode, role).toBe(403);
      }
      expect(await held(u.id)).toBe(0);
      expect((await gift(adminRole, u, { what: 'superlike', amount: 1 })).statusCode).toBe(201);
    });
  });

  // ─── Several chosen people ──────────────────────────────────────────────

  describe('to several chosen people', () => {
    const bulk = (session: AdminSession, users: readonly SeededUser[], body: Record<string, unknown>) =>
      send(session, 'POST', '/v1/admin/users/bulk/gift', { requestId: randomUUID(), users: users.map((u) => u.publicUid), confirm: users.length, ...body });

    it('gives each the same once, each with a row that names the request, and one row for the request', async () => {
      const chosen = [await person(), await person(), await person()];
      const gone = await seedUser(h, { status: 8 });
      const body = { requestId: randomUUID(), what: 'superlike', amount: 3, note: 'The night the app was down' };
      const res = await bulk(adminRole, [...chosen, gone], body);
      expect(res.statusCode, res.body).toBe(200);
      const out = adminBulkResultSchema.parse(res.json());
      expect(out.results.map((r) => r.outcome)).toEqual(['done', 'done', 'done', 'missing']);
      expect(await Promise.all(chosen.map((u) => held(u.id)))).toEqual([3, 3, 3]);
      for (const u of chosen) {
        const [audit] = await auditRows(db, { action: 'wallet.gift', targetType: USER, targetId: u.id });
        expect(audit?.detail).toMatchObject({ item: 'superlike', delta: 3, note: 'The night the app was down', bulkId: out.bulkId });
      }
      expect((await lastAudit(db, { action: 'user.bulk' }))?.detail).toEqual({ bulkId: out.bulkId, kind: 'gift', requested: 4, done: 3, already: 0, missing: 1, failed: 0 });
      // The same request again gives nobody anything.
      expect(fault(await bulk(adminRole, [...chosen, gone], body))).toEqual([409, null, 'duplicate_request']);
      expect(await Promise.all(chosen.map((u) => held(u.id)))).toEqual([3, 3, 3]);
    });

    it('gives days of a plan to each after what they have', async () => {
      const chosen = [await person(), await person()];
      await gift(finance, chosen[1]!, { what: 'plan_days', plan: 'plus', amount: 10 });
      expect((await bulk(adminRole, chosen, { what: 'plan_days', plan: 'plus', amount: 31 })).statusCode).toBe(200);
      const ends = await rows<{ user_id: string; days: number }>(
        db,
        `SELECT user_id::text, round(extract(epoch FROM max(ends_at) - now()) / 86400)::integer AS days FROM entitlement_grants WHERE user_id = ANY($1::bigint[]) GROUP BY user_id ORDER BY days`,
        [chosen.map((u) => u.id)],
      );
      expect(ends).toEqual([{ user_id: chosen[0]!.id, days: 31 }, { user_id: chosen[1]!.id, days: 41 }]);
    });

    it('holds what each may be given, the typed count, and who may do it', async () => {
      const chosen = [await person(), await person()];
      for (const [what, amount, plan] of [['superlike', 11], ['boost', 4], ['spotlight', 4], ['dm', 11], ['plan_days', 32, 'plus']] as const) {
        expect(fault(await bulk(adminRole, chosen, { what, amount, ...(plan ? { plan } : {}) })), what).toEqual([422, '/amount', 'gift_too_big']);
      }
      expect(fault(await bulk(adminRole, chosen, { what: 'superlike', amount: 1, confirm: 3 }))).toEqual([400, '/confirm', 'confirm_mismatch']);
      for (const session of [finance, support]) expect((await bulk(session, chosen, { what: 'superlike', amount: 1 })).statusCode).toBe(403);
      expect(await Promise.all(chosen.map((u) => held(u.id)))).toEqual([0, 0]);
    });
  });

  // ─── A group ────────────────────────────────────────────────────────────

  describe('to a group', () => {
    // Each test its own owner: gifts to groups are counted by the hour.
    beforeEach(async () => {
      owner = await adminAs(h, 'superadmin');
    });

    /** Everybody but `count` new women is a man from now on, and no gift runs. */
    async function women(count: number): Promise<string[]> {
      await db.sql.query(`UPDATE gift_groups SET state = 3, ended_at = now() WHERE state = 1`);
      await db.sql.query(`UPDATE users SET gender = 2 WHERE gender = 1`);
      const made = await rows<{ id: string }>(db, `INSERT INTO users (id, status, birth_date, gender) SELECT id_next(), 3, '1994-04-04', 1 FROM generate_series(1, $1::integer) RETURNING id::text AS id`, [count]);
      return made.map((r) => r.id);
    }
    const preview = async (query: string, session = owner) => adminGroupGiftPreviewSchema.parse((await send(session, 'GET', `/v1/admin/gifts/preview${query}`)).json());
    const start = (session: AdminSession, people: number, body: Record<string, unknown> = {}) => {
      const amount = Number(body['amount'] ?? 2);
      return send(session, 'POST', '/v1/admin/gifts', { requestId: randomUUID(), filter: { gender: 'woman' }, people, confirm: people * amount, what: 'superlike', amount, ...body });
    };
    const stop = (session: AdminSession, id: string) => send(session, 'POST', `/v1/admin/gifts/${id}/stop`);
    const startedOf = (res: LightMyRequestResponse) => {
      expect(res.statusCode, res.body).toBe(201);
      return adminGroupGiftResultSchema.parse(res.json()).gift;
    };

    it('counts first, freezes everybody it finds, and is given by a job that starts some seconds later', async () => {
      const ids = await women(3);
      expect(await preview('?gender=woman')).toEqual({ people: 3, tooMany: false, lately: 0 });
      const res = await start(owner, 3, { note: 'A holiday' });
      expect(statements(res)).toBe(3);
      const begun = startedOf(res);
      expect(begun).toMatchObject({ state: 'running', filter: { gender: 'woman' }, city: null, what: 'superlike', amount: 2, plan: null, people: 3, given: 0, leftOut: 0, note: 'A holiday', givenBy: { id: String(owner.account.id) } });
      const waiting = await rows<{ user_id: string; state: number }>(db, `SELECT user_id::text, state FROM gift_group_people WHERE gift_id = $1 ORDER BY user_id`, [begun.id]);
      expect(waiting).toEqual(ids.map((id) => ({ user_id: id, state: 1 })));
      // Nobody has anything yet: the worker gives it.
      expect(await held(ids[0]!)).toBe(0);
      const job = jobs.jobs.find((j) => j.queue === 'account' && j.name === 'gift-group');
      expect(job).toMatchObject({ data: { giftId: begun.id }, options: { delayMs: GROUP_GIFT_WAIT_SECONDS * 1_000 } });
      // The row says what was given to how many, and names none of them.
      const audit = await lastAudit(db, { action: 'gift.group' });
      expect(audit?.detail).toEqual({ giftId: begun.id, filter: { gender: 'woman' }, what: 'superlike', amount: 2, plan: null, people: 3, total: 6, note: 'A holiday' });
      const listed = adminGroupGiftListSchema.parse((await send(finance, 'GET', '/v1/admin/gifts')).json());
      expect(listed.items[0]).toMatchObject({ id: begun.id, state: 'running', people: 3 });
    });

    it('stops at once, and only once', async () => {
      const ids = await women(4);
      const begun = startedOf(await start(owner, 4));
      const res = await stop(owner, begun.id);
      expect(res.statusCode, res.body).toBe(200);
      expect(adminGroupGiftResultSchema.parse(res.json()).gift).toMatchObject({ id: begun.id, state: 'stopped', given: 0, people: 4, stoppedBy: { id: String(owner.account.id) } });
      expect((await lastAudit(db, { action: 'gift.group_stop' }))?.detail).toEqual({ giftId: begun.id, given: 0, people: 4 });
      expect((await row<{ n: number }>(db, `SELECT count(*)::integer AS n FROM gift_group_people WHERE gift_id = $1`, [begun.id])).n).toBe(0);
      expect(fault(await stop(owner, begun.id))).toEqual([409, null, 'gift_ended']);
      expect((await stop(owner, h.app.ids.nextId())).statusCode).toBe(404);
      expect(await held(ids[0]!)).toBe(0);
      // Nobody was given anything: a new one reaches all of them.
      expect(await preview('?gender=woman')).toEqual({ people: 4, tooMany: false, lately: 0 });
    });

    it('runs one at a time and does a request once', async () => {
      await women(2);
      const body = { requestId: randomUUID() };
      const begun = startedOf(await start(owner, 2, body));
      expect(fault(await start(owner, 2))).toEqual([409, null, 'gift_running']);
      expect(fault(await start(owner, 2, body))).toEqual([409, null, 'duplicate_request']);
      expect((await stop(owner, begun.id)).statusCode).toBe(200);
      expect(fault(await start(owner, 2, body))).toEqual([409, null, 'duplicate_request']);
      expect((await row<{ n: number }>(db, `SELECT count(*)::integer AS n FROM gift_groups WHERE request_id = $1`, [body.requestId])).n).toBe(1);
    });

    it('gives a person at most three super likes, one boost or seven days', async () => {
      await women(2);
      const over = async (body: Record<string, unknown>) => fault(await start(owner, 2, body));
      expect(await over({ amount: 4 })).toEqual([422, '/amount', 'gift_too_big']);
      expect(await over({ what: 'boost', amount: 2 })).toEqual([422, '/amount', 'gift_too_big']);
      expect(await over({ what: 'plan_days', plan: 'plus', amount: 8 })).toEqual([422, '/amount', 'gift_too_big']);
      for (const what of ['spotlight', 'dm']) expect((await start(owner, 2, { what, amount: 1 })).statusCode, what).toBe(400);
      for (const body of [{ amount: 3 }, { what: 'boost', amount: 1 }, { what: 'plan_days', plan: 'plus', amount: 7 }]) {
        const begun = startedOf(await start(owner, 2, body));
        expect((await stop(owner, begun.id)).statusCode).toBe(200);
      }
    });

    it('takes no more people than were counted, none for nobody, and the total typed', async () => {
      await women(3);
      expect(fault(await start(owner, 2))).toEqual([409, null, 'gift_changed']);
      expect(fault(await start(owner, 3, { confirm: 5 }))).toEqual([400, '/confirm', 'confirm_mismatch']);
      expect(fault(await start(owner, 3, { filter: { gender: 'nonbinary' } }))).toEqual([422, '/filter', 'gift_nobody']);
      // A complaint is no reason for a gift: the filter does not take it.
      expect((await start(owner, 3, { filter: { complaint: true } })).statusCode).toBe(400);
      expect((await row<{ n: number }>(db, `SELECT count(*)::integer AS n FROM gift_groups WHERE state = 1`)).n).toBe(0);
    });

    it(`reaches at most ${GROUP_GIFT_PEOPLE_MAX} people`, async () => {
      await women(GROUP_GIFT_PEOPLE_MAX + 1);
      expect(await preview('?gender=woman')).toEqual({ people: GROUP_GIFT_PEOPLE_MAX, tooMany: true, lately: 0 });
      expect(fault(await start(owner, GROUP_GIFT_PEOPLE_MAX))).toEqual([422, '/filter', 'gift_too_many']);
      expect((await start(owner, GROUP_GIFT_PEOPLE_MAX + 1)).statusCode).toBe(400);
      await db.sql.query(`UPDATE users SET gender = 2 WHERE id = (SELECT max(id) FROM users WHERE gender = 1)`);
      expect(startedOf(await start(owner, GROUP_GIFT_PEOPLE_MAX))).toMatchObject({ people: GROUP_GIFT_PEOPLE_MAX });
    });

    it('leaves out who had one in the last thirty days', async () => {
      const ids = await women(3);
      const begun = startedOf(await start(owner, 3));
      await db.sql.query(`UPDATE gift_group_people SET state = 2, given_at = now() - interval '29 days' WHERE gift_id = $1 AND user_id = $2`, [begun.id, ids[0]]);
      await stop(owner, begun.id);
      expect(await preview('?gender=woman')).toEqual({ people: 2, tooMany: false, lately: 1 });
      const next = startedOf(await start(owner, 2));
      expect(await rows(db, `SELECT user_id::text AS id FROM gift_group_people WHERE gift_id = $1 AND state = 1 ORDER BY user_id`, [next.id])).toEqual(ids.slice(1).map((id) => ({ id })));
      await stop(owner, next.id);
      await db.sql.query(`UPDATE gift_group_people SET given_at = now() - interval '31 days' WHERE user_id = $1`, [ids[0]]);
      expect(await preview('?gender=woman')).toEqual({ people: 3, tooMany: false, lately: 0 });
    });

    it('counts what an owner begins by the hour, not what was refused', async () => {
      await women(2);
      for (let i = 0; i < GROUP_GIFTS_PER_HOUR; i += 1) {
        expect(fault(await start(owner, 1))).toEqual([409, null, 'gift_changed']);
        await stop(owner, startedOf(await start(owner, 2)).id);
      }
      expect((await start(owner, 2)).statusCode).toBe(429);
    });

    it('wants a password or a passkey of the last ten minutes, as a price does, and begins nothing without it', async () => {
      await women(2);
      const late = await adminAs(h, 'superadmin');
      const begun = () => row<{ n: number }>(db, 'SELECT count(*)::integer AS n FROM gift_groups');
      const before = await begun();
      h.clock.now += ADMIN_FRESH_MINUTES * 60_000;
      try {
        expect(fault(await start(late, 2))).toEqual([403, null, 'fresh_required']);
        expect(await begun()).toEqual(before);
      } finally {
        h.clock.now -= ADMIN_FRESH_MINUTES * 60_000;
      }
      expect(h.app.routesRequiringFresh().filter((route) => route.includes('/gifts'))).toEqual(['POST /v1/admin/gifts']);
    });

    it('is the owner’s alone: another role is refused, with nothing counted, begun or stopped', async () => {
      await women(2);
      const begun = startedOf(await start(owner, 2));
      for (const session of [adminRole, finance, support]) {
        for (const res of [await send(session, 'GET', '/v1/admin/gifts/preview?gender=woman'), await start(session, 2), await stop(session, begun.id)]) {
          expect(res.statusCode).toBe(403);
        }
      }
      expect(fault(await start(finance, 2))[2]).toBe('owner_only');
      expect(h.app.routesRequiringOwner().filter((route) => route.includes('/gifts')).sort()).toEqual(['GET /v1/admin/gifts/preview', 'POST /v1/admin/gifts', 'POST /v1/admin/gifts/:id/stop']);
      expect((await send(support, 'GET', '/v1/admin/gifts')).statusCode).toBe(403);
      expect((await row<{ state: number }>(db, `SELECT state FROM gift_groups WHERE id = $1`, [begun.id])).state).toBe(1);
    });
  });
});
