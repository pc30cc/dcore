import { randomBytes } from 'node:crypto';
import {
  adminReferralSettingsSchema,
  adminReferralStatsSchema,
  adminUserReferralSchema,
  composeId,
  configSchema,
  problemSchemaFor,
  referralInfoSchema,
  type ErrorCode,
} from '@app/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scopeOf } from '../src/auth/sessions.js';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { drawReferralCodes, normalizeReferralCode, REFERRAL_ALPHABET } from '../src/services/referrals.js';
import { call, migratedDatabase, row, rows, seedUser, setAppConfig, statements, type SeededUser, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, lastAudit, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { seedPhoto } from './moderationSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * Invites: the app's read (the code made once, the link, the counts, the
 * claim window) and its claim (each refusal, the same-device claim stored
 * refused, the check queued, ten an hour), the config document's switch,
 * and the panel's settings, counts and a person's invite.
 */

const DAY = 86_400_000;
const SETTINGS = {
  enabled: true,
  qualify: 'approved',
  inviter_reward: { item: 'super_like', quantity: 2 },
  invitee_reward: { item: 'boost', quantity: 1 },
  cap_per_30_days: 10,
  claim_days: 7,
  pending_days: 30,
};

describe('invite codes', () => {
  it('are drawn from the 30 symbols, 8 at a time', () => {
    const codes = drawReferralCodes(50);
    expect(REFERRAL_ALPHABET).toHaveLength(30);
    for (const code of codes) expect(code).toMatch(/^[2-9A-HJKMNP-TV-Z]{8}$/);
    expect(new Set(codes).size).toBe(50);
  });

  it('are read whatever their case, spaces and dashes, and without a store referrer’s prefix', () => {
    expect(normalizeReferralCode(' k7m2-q9tx ')).toBe('K7M2Q9TX');
    expect(normalizeReferralCode('ref_K7M2Q9TX')).toBe('K7M2Q9TX');
    expect(normalizeReferralCode('K7M2 Q9TX')).toBe('K7M2Q9TX');
  });
});

describe.skipIf(!hasInfrastructure)('invites (API)', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  const jobs = new MemoryJobProducer();
  let chief: AdminSession;
  let marketing: AdminSession;
  let support: AdminSession;
  let seq = 0;

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db, {}, { jobs });
    chief = await adminAs(h, 'superadmin');
    marketing = await adminAs(h, 'marketing');
    support = await adminAs(h, 'support');
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  const problemOf = (code: ErrorCode, body: unknown) => problemSchemaFor(code).parse(body);
  const readInvite = (user: SeededUser) => call(h, '/v1/me/referral', { token: user.token });
  const claim = (user: SeededUser, code: string) => call(h, '/v1/me/referral/claim', { method: 'POST', token: user.token, body: { code } });

  const as = (who: AdminSession, method: 'GET' | 'PUT' | 'POST', url: string, body?: unknown) => admin(h, url, body, { token: who.accessToken, method });

  /** An account signed up `days` ago, with a device and a session (the id carries the sign-up time). */
  async function seedOld(days: number): Promise<SeededUser> {
    seq += 1;
    const id = composeId({ ms: Date.now() - days * DAY, generator: 1000, sequence: seq }).toString();
    const deviceId = h.app.ids.nextId();
    const sessionId = h.app.ids.nextId();
    await h.db.sql.query(`INSERT INTO users (id, status, birth_date, gender, country, onboarding_step) VALUES ($1, 3, '1994-05-17', 2, 'IR', 0)`, [id]);
    await h.db.sql.query(`INSERT INTO devices (id, user_id, app_version, platform, store, fingerprint_hash, locale) VALUES ($1, $2, 100, 1, 2, $3, 'en')`, [deviceId, id, randomBytes(32)]);
    await h.db.sql.query(`INSERT INTO sessions (id, user_id, device_id, expires_at, store, refresh_hash) VALUES ($1, $2, $3, now() + interval '30 days', 2, $4)`, [sessionId, id, deviceId, randomBytes(32)]);
    const publicUid = h.app.publicIds.user.encode(id);
    const { token } = await h.app.tokens.issue({ kind: 'app', subject: publicUid, sessionId, deviceId, storeCode: 2, scope: 'full' });
    return { id, publicUid, deviceId, sessionId, token };
  }

  async function codeOf(user: SeededUser): Promise<string> {
    const res = await readInvite(user);
    expect(res.statusCode).toBe(200);
    return referralInfoSchema.parse(res.json()).code;
  }

  it('makes the code on the first read only, with the link, the rewards and (while on) the claim window', async () => {
    const user = await seedUser(h, { name: 'Ava' });
    const first = await readInvite(user);
    expect(first.statusCode).toBe(200);
    expect(statements(first)).toBe(2);
    const info = referralInfoSchema.parse(first.json());
    expect(info).toMatchObject({ enabled: false, invited: 0, rewarded: 0, waiting: 0, qualify: 'approved', month: { limit: 10, given: 0 }, rewards: { inviter: { item: 'boost', quantity: 1 }, invitee: { item: 'boost', quantity: 1 } } });
    expect(info.link).toBe(`https://link.example.com/i/${info.code}`);
    expect(info.claimUntil).toBeUndefined();
    expect(first.headers['cache-control']).toBe('no-store');

    const again = await readInvite(user);
    expect(statements(again)).toBe(1);
    expect(referralInfoSchema.parse(again.json()).code).toBe(info.code);

    await setAppConfig(h, 'referral.settings', SETTINGS);
    const on = referralInfoSchema.parse((await readInvite(user)).json());
    expect(on).toMatchObject({ enabled: true, code: info.code, rewards: { inviter: { item: 'superlike', quantity: 2 }, invitee: { item: 'boost', quantity: 1 } } });
    const until = Date.parse(on.claimUntil!);
    const signedUp = Number(BigInt(user.id) >> 22n) + 1_767_225_600_000;
    expect(until).toBe(signedUp + 7 * DAY);
  });

  it('carries the switch in the config document', async () => {
    await setAppConfig(h, 'referral.settings', { ...SETTINGS, enabled: false });
    const off = configSchema.parse((await call(h, '/v1/config?store=bazaar&locale=en')).json());
    expect(off.referral).toEqual({ enabled: false });
    await setAppConfig(h, 'referral.settings', SETTINGS);
    const on = configSchema.parse((await call(h, '/v1/config?store=play&locale=fa', { client: 'play/120' })).json());
    expect(on.referral).toEqual({ enabled: true });
  });

  it('answers every refusal with its code, then claims once and queues the check', async () => {
    await setAppConfig(h, 'referral.settings', SETTINGS);
    const inviter = await seedUser(h, { name: 'Ben' });
    const code = await codeOf(inviter);
    const invitee = await seedUser(h);

    const unknown = await claim(invitee, 'ZZZZZZZZ');
    expect(unknown.statusCode).toBe(404);
    expect(problemOf('referral_code_unknown', unknown.json()).code).toBe('referral_code_unknown');
    expect((await claim(invitee, 'not a code')).statusCode).toBe(404);

    const self = await claim(inviter, code);
    expect(self.statusCode).toBe(422);
    expect(problemOf('referral_self', self.json()).code).toBe('referral_self');

    const late = await seedOld(10);
    const tooLate = await claim(late, code);
    expect(tooLate.statusCode).toBe(410);
    expect(problemOf('referral_too_late', tooLate.json()).code).toBe('referral_too_late');

    const before = jobs.jobs.length;
    const ok = await claim(invitee, ` ${code.toLowerCase().slice(0, 4)}-${code.slice(4)} `);
    expect(ok.statusCode).toBe(204);
    expect(statements(ok)).toBe(1);
    const queued = jobs.jobs.slice(before);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ queue: 'account', name: 'referral', data: { userId: invitee.id } });
    expect(queued[0]!.id).toMatch(new RegExp(`^referral\\.${invitee.id}\\.\\d+$`));
    expect(await row(db, `SELECT status, refuse_reason FROM referrals WHERE invitee_id = $1`, [invitee.id])).toEqual({ status: 1, refuse_reason: null });

    const twice = await claim(invitee, code);
    expect(twice.statusCode).toBe(409);
    expect(problemOf('referral_claimed', twice.json()).code).toBe('referral_claimed');

    // The invitee's own window closed with the claim; the inviter's counts moved.
    expect(referralInfoSchema.parse((await readInvite(invitee)).json()).claimUntil).toBeUndefined();
    expect(referralInfoSchema.parse((await readInvite(inviter)).json())).toMatchObject({ invited: 1, rewarded: 0, waiting: 1 });

    // Off: every code is unknown.
    await setAppConfig(h, 'referral.settings', { ...SETTINGS, enabled: false });
    expect((await claim(await seedUser(h), code)).statusCode).toBe(404);
    await setAppConfig(h, 'referral.settings', SETTINGS);
  });

  it('takes a code from someone who has not finished signing up: the app asks for it as the last question', async () => {
    await setAppConfig(h, 'referral.settings', SETTINGS);
    const inviter = await seedUser(h);
    const code = await codeOf(inviter);
    // With the session such an account gets when it signs in.
    const newcomer = await seedUser(h, { status: 1, scope: scopeOf(1)! });
    const info = referralInfoSchema.parse((await readInvite(newcomer)).json());
    expect(info).toMatchObject({ enabled: true, rewards: { invitee: { item: 'boost', quantity: 1 } } });
    expect(info.claimUntil).toBeDefined();
    expect((await claim(newcomer, code)).statusCode).toBe(204);
    expect(await row(db, `SELECT status, refuse_reason FROM referrals WHERE invitee_id = $1`, [newcomer.id])).toEqual({ status: 1, refuse_reason: null });
    expect(referralInfoSchema.parse((await readInvite(inviter)).json())).toMatchObject({ invited: 1, rewarded: 0, waiting: 1 });
  });

  it('accepts a claim from the inviter’s own device and stores it refused (same device), queueing nothing', async () => {
    await setAppConfig(h, 'referral.settings', SETTINGS);
    const inviter = await seedUser(h);
    const code = await codeOf(inviter);
    const invitee = await seedUser(h);
    // The invitee's phone is one the inviter signed in from.
    await h.db.sql.query(`UPDATE devices SET fingerprint_hash = (SELECT fingerprint_hash FROM devices WHERE id = $1) WHERE id = $2`, [inviter.deviceId, invitee.deviceId]);
    const before = jobs.jobs.length;
    const res = await claim(invitee, code);
    expect(res.statusCode).toBe(204);
    expect(jobs.jobs.length).toBe(before);
    expect(await row(db, `SELECT status, refuse_reason, decided_at IS NOT NULL AS decided FROM referrals WHERE invitee_id = $1`, [invitee.id])).toEqual({
      status: 3,
      refuse_reason: 2,
      decided: true,
    });
    expect(referralInfoSchema.parse((await readInvite(inviter)).json())).toMatchObject({ invited: 1, rewarded: 0 });
  });

  it('says how many of the month’s rewards were given and, once all are, when there is room again', async () => {
    await setAppConfig(h, 'referral.settings', { ...SETTINGS, cap_per_30_days: 1, qualify: 'verified' });
    const inviter = await seedUser(h);
    const code = await codeOf(inviter);
    const invitee = await seedUser(h);
    expect((await claim(invitee, code)).statusCode).toBe(204);
    const waits = referralInfoSchema.parse((await readInvite(inviter)).json());
    expect(waits).toMatchObject({ waiting: 1, qualify: 'verified' });
    expect(waits.month).toEqual({ limit: 1, given: 0 });

    await h.db.sql.query(`UPDATE referrals SET status = 2, decided_at = now() - interval '3 days', created_at = now() - interval '4 days' WHERE invitee_id = $1`, [invitee.id]);
    const res = await readInvite(inviter);
    expect(statements(res)).toBe(1);
    const full = referralInfoSchema.parse(res.json());
    expect(full).toMatchObject({ invited: 1, rewarded: 1, waiting: 0, month: { limit: 1, given: 1 } });
    expect(Math.abs(Date.parse(full.month.opensAt!) - (Date.now() + 27 * DAY))).toBeLessThan(60_000);
    await setAppConfig(h, 'referral.settings', SETTINGS);
  });

  it('allows ten claims an hour per account', async () => {
    await setAppConfig(h, 'referral.settings', SETTINGS);
    const user = await seedUser(h);
    for (let i = 0; i < 10; i += 1) expect((await claim(user, 'ZZZZZZZZ')).statusCode).toBe(404);
    const limited = await claim(user, 'ZZZZZZZZ');
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ code: 'rate_limited' });
  });

  it('needs a session', async () => {
    expect((await call(h, '/v1/me/referral')).statusCode).toBe(401);
    expect((await call(h, '/v1/me/referral/claim', { method: 'POST', body: { code: 'K7M2Q9TX' } })).statusCode).toBe(401);
  });

  it('queues a check when the panel approves a photo of a young account, never of an old one', async () => {
    const young = await seedUser(h);
    const old = await seedOld(200);
    const approve = (photo: string) => as(chief, 'POST', `/v1/admin/moderation/photos/${photo}/approve`, { from: 'review' });
    const before = jobs.jobs.length;
    expect((await approve(await seedPhoto(h, young.id))).statusCode).toBe(200);
    expect(jobs.jobs.slice(before).filter((j) => j.name === 'referral').map((j) => j.data)).toEqual([expect.objectContaining({ userId: young.id })]);
    const after = jobs.jobs.length;
    expect((await approve(await seedPhoto(h, old.id))).statusCode).toBe(200);
    expect(jobs.jobs.slice(after).filter((j) => j.name === 'referral')).toEqual([]);
  });

  // ─── The panel ───

  it('reads and saves the settings at their version, audited, and refuses what the server cannot do', async () => {
    await setAppConfig(h, 'referral.settings', SETTINGS);
    const read = await as(marketing, 'GET', '/v1/admin/referrals/settings');
    expect(read.statusCode).toBe(200);
    const settings = adminReferralSettingsSchema.parse(read.json());
    expect(settings).toMatchObject({ enabled: true, qualify: 'approved', inviterReward: { item: 'superlike', quantity: 2 }, capPer30Days: 10, verificationAvailable: false });
    expect((await as(support, 'GET', '/v1/admin/referrals/settings')).statusCode).toBe(403);

    const { version, verificationAvailable: _shown, ...fields } = settings;
    const body = { ...fields, baseVersion: version, inviteeReward: { item: 'dm', quantity: 3 }, claimDays: 14 };
    const saved = await as(marketing, 'PUT', '/v1/admin/referrals/settings', body);
    expect(saved.statusCode).toBe(200);
    expect(adminReferralSettingsSchema.parse(saved.json())).toMatchObject({ inviteeReward: { item: 'dm', quantity: 3 }, claimDays: 14 });
    expect((await row<{ value: unknown }>(db, `SELECT value FROM app_config WHERE key = 'referral.settings'`)).value).toMatchObject({
      invitee_reward: { item: 'direct_message', quantity: 3 },
      claim_days: 14,
    });
    const audit = await lastAudit(db, { action: 'referral.settings' });
    expect(audit?.detail).toMatchObject({ key: 'referral.settings', before: { claim_days: 7 }, after: { claim_days: 14 } });

    // A stale version, a value out of range, the face-verification mode.
    const stale = await as(marketing, 'PUT', '/v1/admin/referrals/settings', body);
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ reason: 'settings_changed' });
    const fresh = adminReferralSettingsSchema.parse((await as(marketing, 'GET', '/v1/admin/referrals/settings')).json());
    expect((await as(marketing, 'PUT', '/v1/admin/referrals/settings', { ...body, baseVersion: fresh.version, capPer30Days: 101 })).statusCode).toBe(400);
    const verified = await as(marketing, 'PUT', '/v1/admin/referrals/settings', { ...body, baseVersion: fresh.version, qualify: 'verified' });
    expect(verified.statusCode).toBe(422);
    expect(verified.json()).toMatchObject({ errors: [{ pointer: '/qualify', code: 'verification_unavailable' }] });
    // With the face check on, an invite may wait for the badge.
    await setAppConfig(h, 'profile.face_check', { enabled: true, keep_days: 7, super_like: true });
    try {
      const open = adminReferralSettingsSchema.parse((await as(marketing, 'GET', '/v1/admin/referrals/settings')).json());
      expect(open.verificationAvailable).toBe(true);
      const taken = await as(marketing, 'PUT', '/v1/admin/referrals/settings', { ...body, baseVersion: open.version, qualify: 'verified' });
      expect(taken.statusCode, taken.body).toBe(200);
      expect(adminReferralSettingsSchema.parse(taken.json()).qualify).toBe('verified');
    } finally {
      await setAppConfig(h, 'profile.face_check', { enabled: false, keep_days: 7, super_like: true });
    }
    await setAppConfig(h, 'referral.settings', SETTINGS);
  });

  it('counts each day of a range and names its top inviters', async () => {
    await setAppConfig(h, 'referral.settings', SETTINGS);
    const top = await seedUser(h, { name: 'Cleo' });
    const code = await codeOf(top);
    const a = await seedUser(h);
    const b = await seedUser(h);
    const hider = await seedUser(h);
    expect((await claim(a, code)).statusCode).toBe(204);
    expect((await claim(b, code)).statusCode).toBe(204);
    expect((await claim(hider, code)).statusCode).toBe(204);
    await h.db.sql.query(`UPDATE referrals SET status = 2, decided_at = now() WHERE invitee_id = $1`, [a.id]);
    await h.db.sql.query(`UPDATE referrals SET status = 3, refuse_reason = 4, decided_at = now() WHERE invitee_id = $1`, [b.id]);
    await h.db.sql.query(`UPDATE referrals SET status = 3, refuse_reason = 6, decided_at = now() WHERE invitee_id = $1`, [hider.id]);

    const today = new Date().toISOString().slice(0, 10);
    const from = new Date(Date.now() - 6 * DAY).toISOString().slice(0, 10);
    const res = await as(marketing, 'GET', `/v1/admin/referrals/stats?from=${from}&to=${today}`);
    expect(res.statusCode).toBe(200);
    expect(statements(res)).toBe(2);
    const stats = adminReferralStatsSchema.parse(res.json());
    expect(stats.days).toHaveLength(7);
    expect(stats.days.at(-1)!.day).toBe(today);
    const all = await rows<{ status: number; refuse_reason: number | null }>(db, `SELECT status, refuse_reason FROM referrals`);
    expect(stats.totals.claimed).toBe(all.length);
    expect(stats.totals.rewarded).toBe(all.filter((r) => r.status === 2).length);
    expect(stats.totals.refused.cap_reached).toBe(1);
    expect(stats.totals.refused.same_device).toBe(all.filter((r) => r.refuse_reason === 2).length);
    expect(stats.totals.refused.inviter_hidden).toBe(1);
    expect(stats.topInviters[0]).toMatchObject({ user: { id: top.publicUid, name: 'Cleo' }, invited: 3, rewarded: 1 });
    // No code in a list.
    expect(res.body).not.toContain(code);

    const backwards = await as(marketing, 'GET', `/v1/admin/referrals/stats?from=${today}&to=${from}`);
    expect(backwards.statusCode).toBe(400);
    const long = new Date(Date.now() - 100 * DAY).toISOString().slice(0, 10);
    expect((await as(marketing, 'GET', `/v1/admin/referrals/stats?from=${long}&to=${today}`)).statusCode).toBe(400);
  });

  it('shows a person’s invite on their page: code, who invited them, how many they invited', async () => {
    await setAppConfig(h, 'referral.settings', SETTINGS);
    const inviter = await seedUser(h, { name: 'Dana' });
    const code = await codeOf(inviter);
    const invitee = await seedUser(h, { name: 'Eli' });
    expect((await claim(invitee, code)).statusCode).toBe(204);

    const res = await as(chief, 'GET', `/v1/admin/users/${invitee.publicUid}/referral`);
    expect(res.statusCode).toBe(200);
    expect(adminUserReferralSchema.parse(res.json())).toMatchObject({ code: null, invitedBy: { user: { id: inviter.publicUid, name: 'Dana' }, status: 'pending', refuseReason: null, decidedAt: null }, invited: 0 });
    const own = adminUserReferralSchema.parse((await as(chief, 'GET', `/v1/admin/users/${inviter.publicUid}/referral`)).json());
    expect(own).toEqual({ code, invitedBy: null, invited: 1, rewarded: 0 });

    // Refused because the inviter's code was used up: the page says so. Because the invited hides from the inviter: it says no reason.
    const decided = async (reason: number) => {
      await h.db.sql.query(`UPDATE referrals SET status = 3, refuse_reason = $2, decided_at = now() WHERE invitee_id = $1`, [invitee.id, reason]);
      return as(chief, 'GET', `/v1/admin/users/${invitee.publicUid}/referral`);
    };
    expect((await decided(4)).json()).toMatchObject({ invitedBy: { status: 'refused', refuseReason: 'cap_reached' } });
    const hidden = await decided(6);
    expect(hidden.json()).toMatchObject({ invitedBy: { status: 'refused', refuseReason: null } });
    expect(hidden.body).not.toContain('hidden');

    // Growth without the people pages, and the people pages without growth, read nothing.
    expect((await as(marketing, 'GET', `/v1/admin/users/${inviter.publicUid}/referral`)).statusCode).toBe(403);
    expect((await as(support, 'GET', `/v1/admin/users/${inviter.publicUid}/referral`)).statusCode).toBe(403);
    expect((await as(chief, 'GET', `/v1/admin/users/${h.app.publicIds.user.encode(h.app.ids.nextId())}/referral`)).statusCode).toBe(404);
  });
});
