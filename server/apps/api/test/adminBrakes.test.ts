import { randomUUID } from 'node:crypto';
import {
  adminBrakeListSchema,
  adminBrakesResultSchema,
  adminStatsLiveSchema,
  brakeIds,
  configSchema,
  isClosed,
  purchaseResultSchema,
  restoreResultSchema,
  sentRequestBodySchema,
  storeProductsSchema,
  verificationTicketSchema,
  zonedDate,
  type AdminBrake,
  type BrakeId,
  type BrakeTime,
} from '@app/shared';
import { CdnUrlSigner, FakeGoogleIdTokenVerifier, FakeObjectStorage, FakeRealtimePublisher, FakeSmsSender, FakeStoreVerifier, reviewCodeHash, type MediaStore } from '@app/shared/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuthSettingsHolder } from '../src/auth/settings.js';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, json, migratedDatabase, problemExt, row, rows, seedUser, setAppConfig, startHarness, statements, type SeededUser, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { device, phone, post, settingsWith, signInWithPhone, type AuthHarness } from './authSupport.js';
import { seedPhoto } from './moderationSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The brakes as an admin closes them and as the app then meets them, on
 * PostgreSQL and Valkey. No worker runs beside these tests: what closes, and
 * what opens again when its time is over, does so in the API alone.
 */
const HOUR = 3_600_000;

describe.skipIf(!hasInfrastructure)('admin: the brakes', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  let auth: AuthHarness;
  let owner: AdminSession;
  let second: AdminSession;
  let support: AdminSession;
  const play = new FakeStoreVerifier('play');

  beforeAll(async () => {
    db = await migratedDatabase();
    await db.sql.query(`UPDATE store_products SET is_active = true WHERE product_id IN ('sub.plus', 'cons.superlike.5', 'cons.dm.5')`);
    await db.sql.query(`UPDATE store_products SET list_price_minor = 150000000, list_currency = 'IRR' WHERE store = 1 AND product_id IN ('sub.plus', 'cons.superlike.5', 'cons.dm.5')`);
    const media: MediaStore = {
      storage: new FakeObjectStorage(),
      privateBucket: 'uploads',
      mediaBucket: 'media',
      urls: new CdnUrlSigner({ baseUrl: 'https://cdn.test.invalid', signingKey: 'brakes-test-cdn-signing-key-0123456789', scheme: 'hmac' }),
    };
    const sms = { kavenegar: new FakeSmsSender('kavenegar'), smsir: new FakeSmsSender('smsir'), telnyx: new FakeSmsSender('telnyx') };
    const settings = new AuthSettingsHolder(settingsWith());
    h = await startAdminHarness(
      db,
      {},
      {
        media,
        jobs: new MemoryJobProducer(),
        realtime: new FakeRealtimePublisher(),
        store: { verifiers: { play } },
        authServices: { smsSenders: Object.values(sms), google: new FakeGoogleIdTokenVerifier(), authSettings: settings },
      },
    );
    auth = { ...h, sms, settings } as unknown as AuthHarness;
    owner = await adminAs(h, 'superadmin');
    second = await adminAs(h, 'admin');
    support = await adminAs(h, 'support');
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  const send = (url: string, body: unknown, session = owner) => admin(h, url, body, { token: session.accessToken });
  const close = (ids: readonly BrakeId[], time: BrakeTime = 'three_hours', session = owner, message?: Record<string, string>) =>
    send('/v1/admin/brakes/close', { ids, for: time, ...(message && { message }) }, session);
  const open = (ids: readonly BrakeId[], session = owner) => send('/v1/admin/brakes/open', { ids }, session);
  const list = async (session = owner) => {
    const res = await admin(h, '/v1/admin/brakes', undefined, { token: session.accessToken });
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(1);
    return adminBrakeListSchema.parse(res.json());
  };
  const brake = async (id: BrakeId): Promise<AdminBrake> => (await list()).items.find((item) => item.id === id)!;
  /** Closes what the test is about, and proves that it took. */
  const closed = async (...ids: BrakeId[]) => {
    const res = await close(ids);
    expect(res.statusCode, res.body).toBe(200);
  };
  const config = async (locale = 'fa') => {
    const res = await h.app.inject({ url: `/v1/config?store=play&locale=${locale}`, headers: { 'x-client': 'play/120' } });
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(0);
    return { document: configSchema.parse(res.json()), etag: String(res.headers['etag']), cache: String(res.headers['cache-control']) };
  };
  const live = async () => {
    const res = await admin(h, '/v1/admin/stats/live', undefined, { token: owner.accessToken });
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(0);
    return adminStatsLiveSchema.parse(res.json());
  };
  const audit = () =>
    rows<{ admin_id: number | null; detail: Record<string, unknown> }>(db, `SELECT admin_id, detail FROM audit_log WHERE action = 'config.update' ORDER BY id DESC LIMIT 10`);
  const fa = { 'accept-language': 'fa' };

  afterEach(async () => {
    const shut = (await list()).items.filter((item) => item.closed).map(({ id }) => id);
    if (shut.length > 0) expect((await open(shut)).statusCode).toBe(200);
  });

  it('are all open until somebody closes one, for a time chosen beforehand, with who and since when', async () => {
    const before = await list();
    expect(before.items.map((item) => item.id)).toEqual([...brakeIds]);
    expect(before.items.every((item) => !item.closed && item.until === null && item.since === null && item.closedBy === null)).toBe(true);
    // Codes go out whatever is closed: how many at most stands beside the brakes.
    const { caps } = h.app.authSettings.get();
    expect(before.codes).toEqual({ numberDaily: caps.phone_daily, iranHourly: caps.prefix_hourly['+98'] ?? caps.prefix_hourly['default'] });
    // Whether somebody is reminded of a closed one: only where a channel for alerts is set up, and here none is.
    expect(before.reminds).toBe(false);
    const channel = vi.spyOn(h.app.alerts, 'enabled', 'get').mockReturnValue(true);
    expect((await list()).reminds).toBe(true);
    channel.mockRestore();

    const res = await close(['open.signups', 'calls.video']);
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBeLessThanOrEqual(7);
    const answer = adminBrakesResultSchema.parse(res.json());
    expect(answer.change).not.toBeNull();
    const now = Date.parse(answer.at);
    for (const id of ['open.signups', 'calls.video'] as const) {
      const item = answer.items.find((candidate) => candidate.id === id)!;
      expect(item).toMatchObject({ closed: true, closedBy: { id: String(owner.account.id) } });
      expect(Math.abs(Date.parse(item.until!) - now - 3 * HOUR)).toBeLessThan(5_000);
      expect(Math.abs(Date.parse(item.since!) - now)).toBeLessThan(5_000);
    }
    expect(answer.items.filter((item) => item.closed)).toHaveLength(2);
    // One publish, one line for each row that moved; the call beside it is as it was.
    const lines = await audit();
    expect(lines[0]!.detail['batch']).toBe(answer.change);
    expect(lines[1]!.detail['batch']).toBe(answer.change);
    expect(lines.slice(0, 2).map((line) => line.detail['key']).sort()).toEqual(['calls.enabled', 'control.open.signups']);
    expect((await row<{ value: unknown }>(db, `SELECT value FROM app_config WHERE key = 'calls.enabled'`)).value).toEqual({ audio: true, video: false });
    // This process has it at once, before the answer: no wait here.
    expect((await live()).closed).toEqual([
      { id: 'open.signups', until: answer.items.find((item) => item.id === 'open.signups')!.until },
      { id: 'calls.video', until: answer.items.find((item) => item.id === 'calls.video')!.until },
    ]);

    // Longer, by somebody else: the new time counts, and it still says who closed it.
    const longer = await close(['open.signups'], 'open', second);
    expect(adminBrakesResultSchema.parse(longer.json()).items.find((item) => item.id === 'open.signups')).toMatchObject({
      closed: true,
      until: null,
      since: answer.items.find((item) => item.id === 'open.signups')!.since,
      closedBy: { id: String(owner.account.id) },
    });

    const opened = await open(['open.signups', 'calls.video'], second);
    expect(opened.statusCode, opened.body).toBe(200);
    expect((await live()).closed).toEqual([]);
    expect(await rows(db, `SELECT key FROM app_config WHERE key LIKE 'until.%' OR key LIKE 'control.open.%'`)).toEqual([]);
    // Opening what is open writes nothing.
    const lineCount = (await audit()).length;
    expect(adminBrakesResultSchema.parse((await open(['open.signups'])).json()).change).toBeNull();
    expect(await audit()).toHaveLength(lineCount);
  });

  it('go on saying who closed one on the page of the settings, when somebody else gives it an end here', async () => {
    const [calls] = (await admin(h, '/v1/admin/config?keys=calls.enabled', undefined, { token: second.accessToken })).json<{ items: { version: string }[] }>().items;
    const put = await admin(h, '/v1/admin/config/calls.enabled', { value: { audio: true, video: false }, baseVersion: calls!.version }, { token: second.accessToken, method: 'PUT' });
    expect(put.statusCode, put.body).toBe(200);
    const before = await brake('calls.video');
    expect(before).toMatchObject({ closed: true, until: null, closedBy: { id: String(second.account.id) } });
    expect(before.since).not.toBeNull();

    expect((await close(['calls.video'], 'hour')).statusCode).toBe(200);
    const after = await brake('calls.video');
    expect(after.until).not.toBeNull();
    expect(after).toMatchObject({ closed: true, since: before.since, closedBy: before.closedBy });
  });

  it('take an hour, or nine tomorrow morning in Tehran', async () => {
    const hour = adminBrakesResultSchema.parse((await close(['open.pushes'], 'hour')).json());
    expect(Math.abs(Date.parse(hour.items.at(-1)!.until!) - Date.now() - HOUR)).toBeLessThan(5_000);
    const morning = adminBrakesResultSchema.parse((await close(['open.pushes'], 'morning')).json());
    const until = morning.items.at(-1)!.until!;
    expect(new Date(until).toISOString()).toBe(new Date(`${zonedDate(Date.now() + 24 * HOUR)}T09:00:00+03:30`).toISOString());
  });

  it('never ask who was faster: two at once are both done, and the last word counts', async () => {
    const both = await Promise.all([close(['open.uploads'], 'hour'), close(['open.uploads', 'open.sales'], 'open', second), close(['open.uploads'], 'three_hours')]);
    expect(both.map((res) => res.statusCode)).toEqual([200, 200, 200]);
    const answers = both.map((res) => adminBrakesResultSchema.parse(res.json()));
    expect(new Set(answers.map((answer) => answer.change)).size).toBe(3);
    // The one with the highest id was written last.
    const last = answers.reduce((a, b) => (BigInt(a.change!) > BigInt(b.change!) ? a : b));
    expect((await brake('open.uploads')).until).toBe(last.items.find((item) => item.id === 'open.uploads')!.until);
    expect((await brake('open.sales')).closed).toBe(true);
  });

  it('are felt by the other processes too when the one that closed it dies the moment it was saved', async () => {
    // It looks for a new version on its own, as the worker does; nobody tells it of this one.
    const other = await startHarness(db, { REDIS_KEY_PREFIX: h.prefix }, { accountServices: { configPollMs: 50 } });
    const announce = vi.spyOn(h.app.cfg, 'announce').mockRejectedValue(new Error('the process died here'));
    try {
      expect(isClosed('open.sales', other.app.cfg.get().controls)).toBe(false);
      expect((await close(['open.sales'], 'open')).statusCode).toBe(500);
      expect((await brake('open.sales')).closed).toBe(true);
      await expect.poll(() => isClosed('open.sales', other.app.cfg.get().controls), { timeout: 3_000 }).toBe(true);
    } finally {
      announce.mockRestore();
      await other.app.close();
      await other.redis.quit();
    }
  });

  it('are for who may change the settings, and are no settings of the control centre', async () => {
    expect((await admin(h, '/v1/admin/brakes', undefined, { token: support.accessToken })).statusCode).toBe(403);
    expect((await close(['open.sales'], 'hour', support)).statusCode).toBe(403);
    expect((await open(['open.sales'], support)).statusCode).toBe(403);
    expect((await brake('open.sales')).closed).toBe(false);
    // The version of a control nobody changed, as this one is: nothing else about the write is wrong.
    const { items } = (await admin(h, '/v1/admin/controls', undefined, { token: owner.accessToken })).json<{ items: { id: string; version: string }[] }>();
    expect(items.some(({ id }) => id === 'open.sales')).toBe(false);
    const baseVersion = items.find(({ id }) => id === 'tabs.first')!.version;
    const put = await admin(h, '/v1/admin/controls', { changes: [{ id: 'open.sales', value: false, baseVersion }] }, { token: owner.accessToken, method: 'PUT' });
    expect(put.statusCode, put.body).toBe(422);
    expect(put.json<{ errors: { pointer: string }[] }>().errors.map(({ pointer }) => pointer)).toEqual(['/changes/0/id']);
    expect((await brake('open.sales')).closed).toBe(false);
    expect((await send('/v1/admin/brakes/close', { ids: ['open.sales'], for: 'week' })).statusCode).toBe(400);
    expect((await send('/v1/admin/brakes/close', { ids: ['open.sales'], for: 'hour', message: { fa: 'سلام' } })).statusCode).toBe(422);
  });

  it('sign-ups: a right code makes no new account, and opens those there are; the reviewers’ numbers get in', async () => {
    const known = phone();
    const first = await signInWithPhone(auth, known);
    expect(first.statusCode, first.body).toBe(200);
    await closed('open.signups');
    const until = (await brake('open.signups')).until;

    const people = async () => (await row<{ n: number }>(db, 'SELECT count(*)::int AS n FROM users')).n;
    const before = await people();
    const stranger = phone();
    // The code goes out as ever, so nobody learns who has an account.
    const refused = await signInWithPhone(auth, stranger);
    expect(refused.statusCode, refused.body).toBe(403);
    expect(problemExt('paused', refused.json())).toMatchObject({ part: 'signups', until });
    expect(json(refused)['detail']).toMatch(/ثبت‌نام/);
    expect(await people()).toBe(before);

    await h.redis.del(h.app.keys.otpResendWait(h.app.otp.phoneKeyHash(known)));
    const again = await signInWithPhone(auth, known);
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json<{ user: { id: string } }>().user.id).toBe(first.json<{ user: { id: string } }>().user.id);

    // A reviewer signs up, and sends a photo while uploads are closed as well.
    await closed('open.uploads');
    const reviewer = phone('us');
    await setAppConfig(h, 'auth.review_accounts', [{ phone_hash: h.app.otp.phoneKeyHash(reviewer), otp_hash: reviewCodeHash(h.app.secrets.hasher, '135790') }]);
    const start = await post(auth, '/v1/auth/otp/start', { phone: reviewer, locale: 'en' });
    const verify = await post(auth, '/v1/auth/otp/verify', { challengeId: start.json<{ challengeId: string }>().challengeId, code: '135790', ...device('en') });
    expect(verify.statusCode, verify.body).toBe(200);
    const { accessToken } = verify.json<{ accessToken: string }>();
    const ticket = await h.app.inject({
      method: 'POST',
      url: '/v1/me/photos',
      headers: { 'x-client': 'play/120', authorization: `Bearer ${accessToken}` },
      payload: { position: 0, mime: 'image/jpeg', bytes: 2_000 },
    });
    expect(ticket.statusCode, ticket.body).toBe(201);

    expect((await open(['open.signups'])).statusCode).toBe(200);
    await h.redis.del(h.app.keys.otpResendWait(h.app.otp.phoneKeyHash(stranger)));
    const later = await signInWithPhone(auth, stranger);
    expect(later.statusCode, later.body).toBe(200);
  });

  it('uploads: no ticket for a photo, a profile video or a face clip, and what is there stays', async () => {
    await setAppConfig(h, 'profile.video', { enabled: true, maxSeconds: 15 });
    await setAppConfig(h, 'profile.face_check', { enabled: true, keep_days: 7, super_like: true });
    const user = await seedUser(h, { name: 'Ana', store: 1, interestedIn: 2 });
    await seedPhoto(h, user.id, { position: 0, status: 3 });
    const as = { token: user.token, client: 'play/120', headers: fa };
    const started = verificationTicketSchema.parse((await call(h, '/v1/me/verification', { method: 'POST', ...as })).json());
    await closed('open.uploads');
    const tickets = [
      await call(h, '/v1/me/photos', { method: 'POST', ...as, body: { position: 1, mime: 'image/jpeg', bytes: 2_000 } }),
      await call(h, '/v1/me/video', { method: 'POST', ...as, body: { mime: 'video/mp4', bytes: 4_096, durationMs: 9_000 } }),
      await call(h, '/v1/me/verification', { method: 'POST', ...as }),
      await call(h, `/v1/me/verification/${started.checkId}/upload`, { method: 'POST', ...as, body: { bytes: 4_096 } }),
    ];
    for (const res of tickets) {
      expect(res.statusCode, res.body).toBe(403);
      expect(problemExt('paused', res.json())).toMatchObject({ part: 'uploads' });
      expect(statements(res)).toBeLessThanOrEqual(1);
    }
    expect((await row<{ n: number }>(db, 'SELECT count(*)::int AS n FROM photos WHERE user_id = $1', [user.id])).n).toBe(1);
    await open(['open.uploads']);
    expect((await call(h, '/v1/me/photos', { method: 'POST', ...as, body: { position: 1, mime: 'image/jpeg', bytes: 2_000 } })).statusCode).toBe(201);
    expect((await call(h, `/v1/me/verification/${started.checkId}/upload`, { method: 'POST', ...as, body: { bytes: 4_096 } })).statusCode).toBe(201);
  });

  it('letters before a match: refused before anything is counted or paid, and their packs rest', async () => {
    const [a, b, c] = [await seedUser(h, { name: 'Ava', store: 1 }), await seedUser(h, { name: 'Ben', store: 1 }), await seedUser(h, { name: 'Cem', store: 1 })];
    await db.sql.query(`INSERT INTO wallet_balances (user_id, item, store, balance) VALUES ($1, 4, 0, 3)`, [a.id]);
    const wallet = async () => (await row<{ balance: number }>(db, `SELECT balance FROM wallet_balances WHERE user_id = $1 AND item = 4`, [a.id])).balance;
    const letter = (from: SeededUser, to: SeededUser, clientId = randomUUID()) =>
      call(h, '/v1/message-requests', { method: 'POST', token: from.token, client: 'play/120', headers: fa, body: { to: to.publicUid, body: 'سلام', clientId } });
    const clientId = randomUUID();
    const sent = await letter(a, b, clientId);
    expect(sent.statusCode, sent.body).toBe(201);
    const { request } = sentRequestBodySchema.parse(sent.json());
    const counted = async () => (await h.redis.keys(`${h.prefix}*${a.id}*`)).filter((key) => key.includes('dm')).sort();
    const values = async () => Promise.all((await counted()).map(async (key) => [key, await h.redis.get(key)]));
    const before = await values();
    expect(before.length).toBeGreaterThan(0);
    const packs = async () => {
      const res = await call(h, '/v1/store/products', { token: a.token, client: 'play/120' });
      return { items: storeProductsSchema.parse(res.json()).consumables.map((item) => item.productId), etag: String(res.headers['etag']) };
    };
    const onSale = await packs();
    expect(onSale.items).toEqual(['cons.superlike.5', 'cons.dm.5']);

    await closed('open.first_messages');
    const refusals = [
      await letter(a, c),
      await call(h, `/v1/message-requests/${request.id}/messages`, { method: 'POST', token: a.token, client: 'play/120', headers: fa, body: { body: 'هستی؟', clientId: randomUUID() } }),
    ];
    for (const res of refusals) {
      expect(res.statusCode, res.body).toBe(403);
      expect(problemExt('paused', res.json())).toMatchObject({ part: 'first_messages' });
    }
    expect(await values()).toEqual(before);
    expect(await wallet()).toBe(3);
    // One that went through before is answered as it was, however often the app asks.
    expect((await letter(a, b, clientId)).statusCode).toBe(200);
    const resting = await packs();
    expect(resting.items).toEqual(['cons.superlike.5']);
    expect(resting.etag).not.toBe(onSale.etag);
    // Accepting one makes a match, and matches write to each other.
    expect((await call(h, `/v1/message-requests/${request.id}/accept`, { method: 'POST', token: b.token, client: 'play/120' })).statusCode).toBe(201);

    await open(['open.first_messages']);
    expect((await letter(a, c)).statusCode).toBe(201);
    expect(await packs()).toEqual(onSale);
  });

  it('sales: the catalogue is empty and says why; what was paid is verified and given, and restored', async () => {
    const u = await seedUser(h, { name: 'Sam', store: 1 });
    const as = { token: u.token, client: 'play/120', headers: fa };
    const accountRef = h.app.publicIds.billing.encode(u.id);
    const products = async (headers: Record<string, string> = {}) => call(h, '/v1/store/products', { ...as, headers: { ...fa, ...headers } });
    const offered = await products();
    expect(storeProductsSchema.parse(offered.json()).subscriptions.length).toBeGreaterThan(0);
    await closed('open.sales');

    const res = await products({ 'if-none-match': String(offered.headers['etag']) });
    expect(res.statusCode).toBe(200);
    const body = storeProductsSchema.parse(res.json());
    expect(body).toMatchObject({ paused: true, plans: [], subscriptions: [], consumables: [], until: (await brake('open.sales')).until });
    expect(body.message).toMatch(/یه کم بعد/);
    expect(body.preview).toBeUndefined();
    expect(res.headers['etag']).toBeUndefined();

    const buy = (token: string, productId: string, kind: 'subscription' | 'consumable') =>
      call(h, '/v1/store/play/purchases', { method: 'POST', ...as, body: { productId, purchaseToken: token, kind } });
    play.put('brakes-sub-token-0001', { kind: 'subscription', productId: 'sub.plus', basePlanId: 'm1', accountRef, needsAcknowledge: true, expiresAtMs: Date.now() + 30 * 24 * HOUR });
    const paid = await buy('brakes-sub-token-0001', 'sub.plus', 'subscription');
    expect(paid.statusCode, paid.body).toBe(200);
    expect(purchaseResultSchema.parse(paid.json())).toMatchObject({ purchase: { state: 'active' }, entitlements: { plan: 'plus' } });
    play.put('brakes-cons-token-0001', { kind: 'consumable', productId: 'cons.superlike.5', accountRef });
    const pack = await buy('brakes-cons-token-0001', 'cons.superlike.5', 'consumable');
    expect(pack.statusCode, pack.body).toBe(200);
    expect(purchaseResultSchema.parse(pack.json()).entitlements.wallet.superlike).toBe(5);
    const restored = await call(h, '/v1/store/restore', { method: 'POST', ...as, body: { purchases: [{ productId: 'sub.plus', purchaseToken: 'brakes-sub-token-0001', kind: 'subscription' }] } });
    expect(restored.statusCode, restored.body).toBe(200);
    expect(restoreResultSchema.parse(restored.json()).results[0]).toMatchObject({ state: 'active' });

    // What is used up is no reason to buy now.
    const broke = await seedUser(h, { name: 'Bo', store: 1 });
    const empty = await call(h, '/v1/boosts', { method: 'POST', token: broke.token, client: 'play/120', body: { kind: 'boost' } });
    expect(empty.statusCode, empty.body).toBe(429);
    expect(json(empty)).toMatchObject({ code: 'quota_exceeded', canBuy: false });

    await open(['open.sales']);
    expect((await products({ 'if-none-match': String(offered.headers['etag']) })).statusCode).toBe(304);
  });

  it('the whole app: closed with its words and its end, while the panel goes on', async () => {
    const res = await close(['app.closed'], 'hour', owner, { fa: 'داریم چیزی را بهتر می‌کنیم.' });
    expect(res.statusCode, res.body).toBe(200);
    const until = (await brake('app.closed')).until!;
    const u = await seedUser(h, { name: 'Sam', store: 1 });
    const refused = await call(h, '/v1/me', { token: u.token, client: 'play/120', headers: fa });
    expect(refused.statusCode).toBe(503);
    expect(problemExt('maintenance', refused.json())).toMatchObject({ message: 'داریم چیزی را بهتر می‌کنیم.', until });
    expect((await config()).document.maintenance).toEqual({ enabled: true, message: 'داریم چیزی را بهتر می‌کنیم.', until });
    // Its words stay for the next time; the setting they lie in keeps its other languages.
    await open(['app.closed']);
    expect((await call(h, '/v1/me', { token: u.token, client: 'play/120' })).statusCode).toBe(200);
    expect((await list()).message).toEqual({ fa: 'داریم چیزی را بهتر می‌کنیم.' });
    await close(['app.closed'], 'hour', owner, { en: 'Back soon.', fa: '' });
    expect((await list()).message).toEqual({ en: 'Back soon.' });
  });

  it('tell the phones what is closed and until when, in the owner’s words where there are some', async () => {
    const quiet = await config();
    expect(quiet.document.paused).toBeUndefined();
    expect(quiet.cache).toBe('public, max-age=300');
    await closed('open.signups', 'open.sales', 'calls.voice', 'open.campaigns', 'open.pushes');
    const shut = await config();
    expect(shut.etag).not.toBe(quiet.etag);
    const until = (await brake('open.signups')).until;
    expect(shut.document.paused?.map(({ part }) => part)).toEqual(['signups', 'sales', 'voice_calls']);
    expect(shut.document.paused?.[0]?.until).toBe(until);
    expect(shut.document.paused?.[0]?.text).toMatch(/ثبت‌نام/);
    expect(shut.document.calls).toEqual({ audio: false, video: true });
    expect((await config('en')).document.paused?.[0]!.text).toMatch(/new sign-ups/i);
    await open(['open.signups', 'open.sales', 'calls.voice']);
    // The two that are left are the server's: what the phones read is what it was.
    expect((await config()).etag).toBe(quiet.etag);
  });

  it('open by themselves the moment the time is over, with nobody and no worker there to do it', async () => {
    await closed('open.signups', 'open.uploads', 'open.first_messages', 'open.sales', 'calls.voice', 'calls.video', 'app.closed', 'open.pushes', 'open.campaigns');
    const end = Date.now() + 1_200;
    await db.sql.query(`UPDATE app_config SET value = jsonb_set(value, '{until}', to_jsonb($1::text)) WHERE key LIKE 'until.%'`, [new Date(end).toISOString()]);
    await h.app.cfg.announce();
    const u = await seedUser(h, { name: 'Sam', store: 1 });
    const me = () => call(h, '/v1/me', { token: u.token, client: 'play/120' });
    for (let i = 0; i < 100 && h.app.cfg.peek()?.nextEndMs !== end; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    const shut = await me();
    expect(shut.statusCode).toBe(503);
    expect(Number(shut.headers['retry-after'])).toBeLessThanOrEqual(2);
    expect((await config()).cache).toMatch(/max-age=[01]$/);
    expect((await live()).closed).toHaveLength(9);
    const version = h.app.cfg.peek()!.version;

    await new Promise((resolve) => setTimeout(resolve, end - Date.now() + 5));
    // Not a statement, not a new version: the same rows, read at another moment.
    expect((await live()).closed).toEqual([]);
    const { document } = await config();
    expect(document).toMatchObject({ maintenance: { enabled: false }, calls: { audio: true, video: true } });
    expect(document.paused).toBeUndefined();
    expect(h.app.cfg.peek()!.version).toBe(version);
    expect((await me()).statusCode).toBe(200);
    expect((await call(h, '/v1/me/photos', { method: 'POST', token: u.token, client: 'play/120', body: { position: 0, mime: 'image/jpeg', bytes: 2_000 } })).statusCode).toBe(201);
    expect((await signInWithPhone(auth, phone())).statusCode).toBe(200);
    // The rows still say closed; every page of the panel says what counts.
    expect(await rows(db, `SELECT key FROM app_config WHERE key LIKE 'until.%'`)).toHaveLength(9);
    expect((await list()).items.every((item) => !item.closed)).toBe(true);
    const old = await admin(h, '/v1/admin/config?keys=app.maintenance,calls.enabled', undefined, { token: owner.accessToken });
    expect(old.json<{ items: { value: unknown }[] }>().items.map((item) => item.value)).toEqual([expect.objectContaining({ enabled: false }), { audio: true, video: true }]);
    // Closing it anew starts a new time, with who closes it now.
    await close(['open.signups'], 'hour', second);
    expect(await brake('open.signups')).toMatchObject({ closed: true, closedBy: { id: String(second.account.id) } });
    // And the settings' own page writes over what is over like over anything else.
    const calls = old.json<{ items: { version: string }[] }>().items[1]!;
    const put = await admin(h, '/v1/admin/config/calls.enabled', { value: { audio: false, video: true }, baseVersion: calls.version }, { token: owner.accessToken, method: 'PUT' });
    expect(put.statusCode, put.body).toBe(200);
    expect(await brake('calls.voice')).toMatchObject({ closed: true, until: null, closedBy: { id: String(owner.account.id) } });
    await db.sql.query(`DELETE FROM app_config WHERE key LIKE 'until.%' OR key LIKE 'control.open.%'`);
    await db.sql.query(`UPDATE app_config SET value = '{"audio": true, "video": true}' WHERE key = 'calls.enabled'`);
    await db.sql.query(`UPDATE app_config SET value = '{"enabled": false, "message": {}}' WHERE key = 'app.maintenance'`);
    await h.app.cfg.reload();
  });

  it('never close for what cannot be read: it is named, and goes back to the app’s own with one press', async () => {
    await db.sql.query(
      `INSERT INTO app_config (key, value) VALUES ('control.open.signups', '"maybe"'), ('control.open.sales', 'false'), ('until.open.sales', '{"until": "soon"}')`,
    );
    await db.sql.query(`UPDATE app_config SET value = '{"enabled": "yes", "message": {"fa": "بسته‌ایم"}}' WHERE key = 'app.maintenance'`);
    await db.sql.query(`UPDATE app_config SET value = '{"audio": 0, "video": false}' WHERE key = 'calls.enabled'`);
    await h.app.cfg.reload();
    const { document } = await config();
    expect(document.maintenance).toEqual({ enabled: false, message: 'بسته‌ایم' });
    expect(document.calls).toEqual({ audio: true, video: false });
    expect(document.paused?.map(({ part }) => part)).toEqual(['video_calls']);
    const unread = ['app.closed', 'open.signups', 'calls.voice', 'open.sales'];
    expect([...(await live()).unread!].sort()).toEqual([...unread].sort());
    expect((await signInWithPhone(auth, phone())).statusCode).toBe(200);

    expect((await send('/v1/admin/controls/mend', { ids: unread }, support)).statusCode).toBe(403);
    // One that can be read is no business of this: it is left alone.
    const res = await send('/v1/admin/controls/mend', { ids: [...unread, 'calls.video'] });
    expect(res.statusCode, res.body).toBe(200);
    expect((await live()).unread).toEqual([]);
    expect((await row<{ value: unknown }>(db, `SELECT value FROM app_config WHERE key = 'app.maintenance'`)).value).toEqual({ enabled: false, message: { fa: 'بسته‌ایم' } });
    expect((await row<{ value: unknown }>(db, `SELECT value FROM app_config WHERE key = 'calls.enabled'`)).value).toEqual({ audio: true, video: false });
    expect(await rows(db, `SELECT key FROM app_config WHERE key IN ('control.open.signups', 'control.open.sales', 'until.open.sales')`)).toEqual([]);
    expect((await audit()).slice(0, 4).every((line) => line.detail['mended'] === true)).toBe(true);
  });

  it('are felt while another setting cannot be read, which is named and goes back the same way', async () => {
    await db.sql.query(`UPDATE app_config SET value = '"many"' WHERE key = 'chat.view_once_days'`);
    await closed('open.uploads');
    const now = await live();
    expect(now.closed!.map(({ id }) => id)).toEqual(['open.uploads']);
    expect(now.unread).toEqual(['chat.view_once_days']);
    expect((await config()).document.paused?.map(({ part }) => part)).toEqual(['uploads']);

    const res = await send('/v1/admin/controls/mend', { ids: ['chat.view_once_days'] });
    expect(res.statusCode, res.body).toBe(200);
    expect((await row<{ value: unknown }>(db, `SELECT value FROM app_config WHERE key = 'chat.view_once_days'`)).value).toBe(14);
    expect((await live()).unread).toEqual([]);
    expect((await audit())[0]!.detail).toMatchObject({ key: 'chat.view_once_days', before: 'many', after: 14, mended: true });
  });

  it('cost the phones nothing when only the server’s own changed', async () => {
    const before = await config();
    const items = (await admin(h, '/v1/admin/controls', undefined, { token: owner.accessToken })).json<{ items: { id: string; version: string; value: unknown }[] }>().items;
    const nudge = items.find((item) => item.id === 'chat.nudge')!;
    const put = await admin(h, '/v1/admin/controls', { changes: [{ id: 'chat.nudge', value: !nudge.value, baseVersion: nudge.version }] }, { token: owner.accessToken, method: 'PUT' });
    expect(put.statusCode, put.body).toBe(200);
    await closed('open.campaigns');
    const after = await config();
    expect(after.etag).toBe(before.etag);
    expect(after.document.v).toBeGreaterThan(before.document.v);
    const same = await h.app.inject({ url: '/v1/config?store=play&locale=fa', headers: { 'x-client': 'play/120', 'if-none-match': before.etag } });
    expect(same.statusCode).toBe(304);
    // Nor are they told to come and look: the newest version with news for them is an older one.
    const told = await h.redis.hgetall(`${h.prefix}cfg:pub`);
    expect(Number(told['s'])).toBe(after.document.v);
    expect(Number(told['v'])).toBeLessThan(after.document.v);
  });
});
