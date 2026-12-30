import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  adminUserReferral,
  createPool,
  creditWallet,
  instrumentPool,
  referralClaim,
  referralCodeCreate,
  referralDailyCounts,
  referralDecide,
  referralExpire,
  referralPendingLock,
  referralQualifiedPending,
  referralRecentRewards,
  referralRefuseLeft,
  referralTopInviters,
  referralView,
  runMigrations,
  statementCounter,
  withTransaction,
  type Pool,
} from '../src/index.js';
import { createTempDatabase, hasDatabase, type TempDatabase } from './support.js';

/**
 * Invites (0050): the code made once, a claim's verdicts in one statement
 * (the same-device refusal recorded), the decision's locked reads, the
 * sweep's steps and the panel's counts.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));
const DAY = 86_400_000;
const RULES = { pendingDays: 30, cap: 2, windowDays: 30 };

describe.skipIf(!hasDatabase)('referrals SQL', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let pool: Pool;

  beforeAll(async () => {
    db = await createTempDatabase();
    client = new pg.Client({ connectionString: db.url });
    await client.connect();
    await client.query('CREATE EXTENSION IF NOT EXISTS postgis');
    for (const role of ['app_rw', 'app_ro', 'app_maint']) {
      if ((await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount) continue;
      await client.query(`CREATE ROLE ${role} NOLOGIN`).catch(() => undefined);
    }
    await runMigrations({ connectionString: db.url, directory: MIGRATIONS, log: { info: () => undefined, warn: () => undefined } });
    pool = instrumentPool(createPool({ connectionString: db.url, applicationName: 'db-referrals-test', max: 3 }));
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
  });

  beforeEach(async () => {
    await client.query('DELETE FROM wallet_ledger WHERE reason = 5');
    await client.query('DELETE FROM referrals');
    await client.query('DELETE FROM referral_codes');
  });

  const scalar = async <T>(text: string, params: unknown[] = []): Promise<T> => (await client.query<{ v: T }>(text, params)).rows[0]!.v;

  /** An account signed up `ageDays` ago (active by default), with a profile name. */
  async function person(options: { status?: number; ageDays?: number; photo?: boolean; name?: string } = {}): Promise<string> {
    const status = options.status ?? 3;
    const id = await scalar<string>(
      `INSERT INTO users (id, status, birth_date, gender, deleted_at)
       VALUES (id_floor(now() - make_interval(days => $2::integer)) + (1023::bigint << 12) + (nextval('id_seq') % 4096),
               $1::smallint, '1990-01-01', 1, CASE WHEN $1::smallint = 7 THEN now() END)
       RETURNING id::text AS v`,
      [status, options.ageDays ?? 0],
    );
    await client.query(`INSERT INTO profiles (user_id, display_name) VALUES ($1, $2)`, [id, options.name ?? 'Person']);
    if (options.photo) {
      await client.query(`INSERT INTO photos (id, user_id, position, status, width, height, blob_ver) VALUES (id_next(), $1, 0, 3, 1080, 1350, 1)`, [id]);
    }
    return id;
  }

  async function device(userId: string, fingerprint: number, options: { usedDaysAgo?: number } = {}): Promise<string> {
    const ago = options.usedDaysAgo ?? 0;
    const id = await scalar<string>(
      `INSERT INTO devices (id, user_id, app_version, platform, store, fingerprint_hash, updated_at)
       VALUES (id_floor(now() - make_interval(days => $3::integer)) + (1023::bigint << 12) + (nextval('id_seq') % 4096), $1, 10, 1, 1,
               decode(lpad(to_hex($2::integer), 64, '0'), 'hex'), now() - make_interval(days => $3::integer))
       RETURNING id::text AS v`,
      [userId, fingerprint, ago],
    );
    return id;
  }

  const claim = (inviteeId: string, code: string, claimDays = 7) => referralClaim(pool, { inviteeId, code, claimDays, sameDeviceDays: 90 });

  async function codeOf(userId: string, code: string): Promise<string> {
    return (await referralCodeCreate(pool, userId, [code]))!;
  }

  it('makes a code once: the first free candidate, then the same code', async () => {
    const a = await person();
    const b = await person();
    expect(await referralView(pool, a, RULES)).toEqual({ code: null, invited: 0, rewarded: 0, waiting: 0, recent: 0, roomAtMs: null, claimed: false });
    const { result, tally } = await statementCounter.measure(() => referralCodeCreate(pool, a, ['K7M2Q9TX', 'H4WJ8NRB']));
    expect(result).toBe('K7M2Q9TX');
    expect(tally.statements).toBe(1);
    // Taken by another account: the next candidate.
    expect(await referralCodeCreate(pool, b, ['K7M2Q9TX', 'H4WJ8NRB'])).toBe('H4WJ8NRB');
    // An account with a code keeps it.
    expect(await referralCodeCreate(pool, a, ['ZZZZZZZZ'])).toBe('K7M2Q9TX');
    // Every candidate taken: nothing.
    const c = await person();
    expect(await referralCodeCreate(pool, c, ['K7M2Q9TX', 'H4WJ8NRB'])).toBeNull();
    // The table refuses a code that is not one.
    await expect(client.query(`INSERT INTO referral_codes (user_id, code) VALUES ($1, 'K7M2Q9T0')`, [c])).rejects.toThrow(/check/);
  });

  it('answers each claim verdict in one statement, storing only pending and same-device claims', async () => {
    const inviter = await person({ name: 'Ava' });
    const code = await codeOf(inviter, 'K7M2Q9TX');
    const invitee = await person();
    const late = await person({ ageDays: 10 });

    expect(await claim(invitee, 'ZZZZZZZZ')).toBe('unknown');
    expect(await claim(inviter, code)).toBe('self');
    expect(await claim(late, code)).toBe('too_late');
    expect(await claim(late, code, 14)).toBe('pending');

    const { result, tally } = await statementCounter.measure(() => claim(invitee, code));
    expect(result).toBe('pending');
    expect(tally.statements).toBe(1);
    expect(await claim(invitee, code)).toBe('claimed');
    expect(await referralView(pool, invitee, RULES)).toMatchObject({ claimed: true });
    expect(await referralView(pool, inviter, RULES)).toEqual({ code, invited: 2, rewarded: 0, waiting: 2, recent: 0, roomAtMs: null, claimed: false });
    const rows = await client.query(`SELECT status, refuse_reason, decided_at IS NULL AS open FROM referrals WHERE invitee_id = $1`, [invitee]);
    expect(rows.rows).toEqual([{ status: 1, refuse_reason: null, open: true }]);

    // An erased inviter's code names nobody.
    const gone = await person({ status: 7 });
    expect(await claim(await person(), await codeOf(gone, 'H4WJ8NRB'))).toBe('unknown');
  });

  it('records a claim from a device the inviter used in the last 90 days as refused (reason 2)', async () => {
    const inviter = await person();
    const code = await codeOf(inviter, 'K7M2Q9TX');
    await device(inviter, 7);
    await device(inviter, 8, { usedDaysAgo: 200 });
    const sameDevice = await person();
    await device(sameDevice, 7);
    expect(await claim(sameDevice, code)).toBe('same_device');
    expect((await client.query(`SELECT status, refuse_reason, decided_at IS NOT NULL AS decided FROM referrals WHERE invitee_id = $1`, [sameDevice])).rows).toEqual([
      { status: 3, refuse_reason: 2, decided: true },
    ]);
    expect(await claim(sameDevice, code)).toBe('claimed');

    // A device the inviter last used 200 days ago (and no session since) does not count.
    const oldDevice = await person();
    await device(oldDevice, 8);
    expect(await claim(oldDevice, code)).toBe('pending');
  });

  it('reads a pending claim under its locks, counts recent rewards and decides once', async () => {
    const inviter = await person();
    const code = await codeOf(inviter, 'K7M2Q9TX');
    const invitee = await person({ photo: true });
    await claim(invitee, code);
    const { result, tally } = await statementCounter.measure(() =>
      withTransaction(pool, async (tx) => {
        const pending = await referralPendingLock(tx, invitee);
        const recent = await referralRecentRewards(tx, inviter, 30);
        const decided = await referralDecide(tx, invitee, 2, null);
        await creditWallet(tx, { userId: invitee, item: 2, store: 0, quantity: 1, reason: 5, ledgerId: await scalar<string>('SELECT id_next()::text AS v'), refId: invitee, adminId: null });
        return { pending, recent, decided };
      }),
    );
    expect(tally.statements).toBe(4);
    expect(result.pending).toMatchObject({ inviteeId: invitee, inviterId: inviter, inviteeStatus: 3, inviteeApprovedPhoto: true, inviterStatus: 3, inviterShadowbanned: false });
    expect(result.recent).toBe(0);
    expect(result.decided).toBe(true);
    expect(await referralPendingLock(pool, invitee)).toBeNull();
    expect(await referralDecide(pool, invitee, 4, null)).toBe(false);
    expect(await referralRecentRewards(pool, inviter, 30)).toBe(1);
    expect(await referralView(pool, inviter, RULES)).toEqual({ code, invited: 1, rewarded: 1, waiting: 0, recent: 1, roomAtMs: null, claimed: false });
    // One reward per person and invited account.
    await expect(
      creditWallet(pool, { userId: invitee, item: 2, store: 0, quantity: 1, reason: 5, ledgerId: await scalar<string>('SELECT id_next()::text AS v'), refId: invitee, adminId: null }),
    ).rejects.toThrow(/wallet_ledger_referral_once_idx/);
    // The table's rules: a refusal names its reason, a decision its time.
    await expect(client.query(`UPDATE referrals SET status = 3, decided_at = now() WHERE invitee_id = $1`, [invitee])).rejects.toThrow(/referrals_refused/);
    await expect(client.query(`UPDATE referrals SET status = 1 WHERE invitee_id = $1`, [invitee])).rejects.toThrow(/referrals_decided/);
  });

  it('says what waits without telling why a claim came to nothing, and when a full month has room again', async () => {
    const inviter = await person();
    const code = await codeOf(inviter, 'K7M2Q9TX');
    /** An invited person whose claim was made and decided so many days ago. */
    const invited = async (status: number, reason: number | null, madeAgo: number, decidedAgo: number | null = status === 1 ? null : 0) => {
      const id = await person();
      await client.query(
        `INSERT INTO referrals (invitee_id, inviter_id, status, refuse_reason, created_at, decided_at)
         VALUES ($1, $2, $3, $4, now() - make_interval(days => $5::integer), now() - make_interval(days => $6::integer))`,
        [id, inviter, status, reason, madeAgo, decidedAgo],
      );
    };
    const view = () => referralView(pool, inviter, RULES);
    await invited(1, null, 2);
    expect(await view()).toMatchObject({ invited: 1, waiting: 1 });
    // The same phone, the inviter not active, the invited person gone, the number hidden: each reads like the one who waits.
    for (const reason of [2, 3, 5, 6]) await invited(3, reason, 2);
    expect(await view()).toMatchObject({ invited: 5, rewarded: 0, waiting: 5 });
    // Past the days a claim may wait they are over like any other, the one the sweep has yet to expire too.
    for (const reason of [2, 6]) await invited(3, reason, 31);
    await invited(1, null, 31);
    await invited(4, null, 40);
    expect(await view()).toMatchObject({ invited: 9, waiting: 5 });

    // A reward before the window, two in it: full, until the older of the two leaves it.
    await invited(2, null, 50, 31);
    await invited(2, null, 40, 20);
    expect(await view()).toMatchObject({ rewarded: 2, recent: 1, roomAtMs: null });
    await invited(2, null, 5, 1);
    const { result, tally } = await statementCounter.measure(view);
    expect(tally.statements).toBe(1);
    expect(result).toMatchObject({ code, rewarded: 3, recent: 2, waiting: 5 });
    expect(Math.abs(result.roomAtMs! - (Date.now() + 10 * DAY))).toBeLessThan(60_000);
    // Refused for the cap: said by the full month, so it waits for nothing.
    await invited(3, 4, 1);
    expect(await view()).toMatchObject({ invited: 13, waiting: 5, recent: 2 });
    // A cap lowered under what was given: room once enough of them have left.
    expect((await referralView(pool, inviter, { ...RULES, cap: 1 })).roomAtMs).toBeGreaterThan(Date.now() + 28 * DAY);
  });

  it('sweeps: refuses claims of accounts that left, expires old ones, lists qualified ones', async () => {
    const inviter = await person();
    const code = await codeOf(inviter, 'K7M2Q9TX');
    const left = await person();
    const old = await person();
    const ready = await person({ photo: true });
    const waiting = await person();
    for (const invitee of [left, old, ready, waiting]) expect(await claim(invitee, code)).toBe('pending');
    await client.query(`UPDATE users SET status = 7, deleted_at = now() WHERE id = $1`, [left]);
    await client.query(`UPDATE referrals SET created_at = now() - interval '31 days' WHERE invitee_id = $1`, [old]);

    expect(await referralRefuseLeft(pool, 10)).toEqual([left]);
    expect(await referralExpire(pool, 30, 10)).toEqual([old]);
    expect(await referralExpire(pool, 30, 10)).toEqual([]);
    const page = await referralQualifiedPending(pool, { verified: false, after: null, limit: 10 });
    expect(page.map((p) => p.inviteeId)).toEqual([ready]);
    expect(await referralQualifiedPending(pool, { verified: false, after: page[0]!.cursor, limit: 10 })).toEqual([]);
    expect(await referralQualifiedPending(pool, { verified: true, after: null, limit: 10 })).toEqual([]);
    const states = await client.query<{ id: string; status: number; refuse_reason: number | null }>(`SELECT invitee_id::text AS id, status, refuse_reason FROM referrals ORDER BY created_at`);
    expect(Object.fromEntries(states.rows.map((r) => [r.id, [r.status, r.refuse_reason]]))).toEqual({
      [old]: [4, null],
      [left]: [3, 5],
      [ready]: [1, null],
      [waiting]: [1, null],
    });
  });

  it('counts the panel’s days and top inviters, and a person’s invite', async () => {
    const ava = await person({ name: 'Ava' });
    const ben = await person({ name: 'Ben' });
    const avaCode = await codeOf(ava, 'K7M2Q9TX');
    const benCode = await codeOf(ben, 'H4WJ8NRB');
    const a1 = await person();
    const a2 = await person();
    const b1 = await person();
    await claim(a1, avaCode);
    await claim(a2, avaCode);
    await claim(b1, benCode);
    await referralDecide(pool, a1, 2, null);
    await referralDecide(pool, b1, 3, 4);

    const today = new Date();
    const from = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
    const day = new Date(from).toISOString().slice(0, 10);
    const counts = await referralDailyCounts(pool, from, from + DAY);
    expect(counts).toEqual(
      expect.arrayContaining([
        { day, kind: 'claimed', status: null, reason: null, n: 3 },
        { day, kind: 'decided', status: 2, reason: null, n: 1 },
        { day, kind: 'decided', status: 3, reason: 4, n: 1 },
      ]),
    );
    expect(counts).toHaveLength(3);
    expect(await referralDailyCounts(pool, from - 2 * DAY, from - DAY)).toEqual([]);

    const top = await referralTopInviters(pool, from, from + DAY, 20);
    expect(top.map((t) => [t.user.id, t.user.name, t.invited, t.rewarded])).toEqual([
      [ava, 'Ava', 2, 1],
      [ben, 'Ben', 1, 0],
    ]);
    expect(await referralTopInviters(pool, from, from + DAY, 1)).toHaveLength(1);

    const ofA1 = await adminUserReferral(pool, a1);
    expect(ofA1).toMatchObject({ found: true, code: null, invited: 0, rewarded: 0, invitedBy: { user: { id: ava, name: 'Ava' }, status: 2, reason: null } });
    expect(ofA1.invitedBy!.decidedAtMs).toBeGreaterThan(0);
    expect(await adminUserReferral(pool, ava)).toEqual({ found: true, code: avaCode, invitedBy: null, invited: 2, rewarded: 1 });
    expect((await adminUserReferral(pool, '123')).found).toBe(false);
  });
});
