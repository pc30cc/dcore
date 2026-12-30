import {
  CRASH_BUILD_MAX,
  CRASH_FAULT_DAYS,
  CRASH_LIST_DAYS,
  CRASH_STACK_MAX,
  adminCrashDetailSchema,
  adminCrashSolvedSchema,
  adminCrashesPageSchema,
  configSchema,
} from '@app/shared';
import { newCrashesLastHour } from '@app/shared/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { call, json, migratedDatabase, problemExt, rows, seedUser, setAppConfig, statements, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, installAuditFailure, lastAudit, refuseAudit, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * Crash reports: the app's side (no sign-in; nothing a person wrote and
 * nobody's id is kept, whatever the body holds; the limits, the switch) and
 * the panel's (the faults of a build, a fault's page, solved in a build and
 * back by itself, the audit rows).
 */

const DAY = 86_400_000;
const today = () => new Date().toISOString().slice(0, 10);

/** What an exception's message, a thread's name or a path could hold. */
const PERSONAL = ['سلام عزیزم', '09123456789', '+989123456789', 'sara.example@mail.test', '7c9e6679-7425-40de-944b-e07fc1f90ae7', '1287390234923417850', 'https://example.com/u/sara'];

interface Report {
  kind: string;
  build: number;
  buildName?: string;
  store: string;
  osVersion?: string;
  maker?: string;
  model?: string;
  freeMemoryMb?: number;
  lowMemory?: boolean;
  openSeconds?: number;
  screen?: string;
  at?: string;
  stack: string;
  [extra: string]: unknown;
}

const stackAt = (method: string, line = 12) => ['java.lang.IllegalStateException', `\tat ${method}(SourceFile:${line})`, '\tat android.os.Handler.dispatchMessage(Handler.java:106)'].join('\n');

const report = (extra: Partial<Report> = {}): Report => ({
  kind: 'crash',
  build: 42,
  buildName: '1.4.2',
  store: 'bazaar',
  osVersion: '14',
  maker: 'samsung',
  model: 'SM-A546E',
  freeMemoryMb: 412,
  openSeconds: 184,
  screen: 'Conversation',
  stack: stackAt('a.b.c.d'),
  ...extra,
});

describe.skipIf(!hasInfrastructure)('crash reports', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  let owner: AdminSession;
  let phones = 0;
  let tests = 0;
  /** Every test calls from an address of its own: the limit of one address and minute is not what they are about. */
  let address = '198.51.100.1';

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db);
    owner = await adminAs(h, 'superadmin');
    await installAuditFailure(db);
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    address = `198.51.100.${(tests += 1)}`;
    await db.sql.query('TRUNCATE app_faults CASCADE');
    const spent = await h.redis.keys(`${h.prefix}crash:*`);
    if (spent.length > 0) await h.redis.del(...spent);
  });

  /** One report as the app sends it: no token, its build in the header. */
  const send = (body: unknown, options: { client?: string | null; token?: string } = {}) =>
    h.app.inject({
      method: 'POST',
      url: '/v1/events/crash',
      remoteAddress: address,
      headers: { ...(options.client === null ? {} : { 'x-client': options.client ?? 'bazaar/42' }), ...(options.token ? { authorization: `Bearer ${options.token}` } : {}) },
      payload: body as Record<string, unknown>,
    });
  /** The same from a phone of its own, so the limit of one phone does not count. */
  const sendFromAnother = (extra: Partial<Report> = {}) => send(report({ ...extra, model: `Phone ${(phones += 1)}` }));
  const get = (url: string, session: AdminSession = owner) => admin(h, url, undefined, { token: session.accessToken });
  const solve = (id: string, build: number | null, session: AdminSession = owner) => admin(h, `/v1/admin/system/crashes/${id}/solved`, { build }, { token: session.accessToken, method: 'PUT' });
  const list = async (query = '') => {
    const res = await get(`/v1/admin/system/crashes${query}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(1);
    return adminCrashesPageSchema.parse(res.json());
  };
  const detail = async (id: string) => {
    const res = await get(`/v1/admin/system/crashes/${id}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(1);
    return adminCrashDetailSchema.parse(res.json());
  };
  /** Everything the database keeps about crashes, as one text. */
  const kept = async () =>
    JSON.stringify(
      await Promise.all(
        ['app_faults', 'app_fault_builds', 'app_fault_days', 'app_fault_facets', 'app_fault_samples'].map((table) => rows(db, `SELECT to_jsonb(t) AS row FROM ${table} t`)),
      ),
    );

  describe('from the app', () => {
    it('counts a report of a phone that never signed in, in one statement', async () => {
      const res = await send(report());
      expect(res.statusCode, res.body).toBe(204);
      expect(res.body).toBe('');
      expect(statements(res)).toBe(1);
      const page = await list();
      expect(page.items).toHaveLength(1);
      expect(page.items[0]).toMatchObject({ kind: 'crash', error: 'java.lang.IllegalStateException', place: 'a.b.c.d', reports: 1, days: 1, phones: 1, firstBuild: 42, lastBuild: 42, lastBuildReports: 1, state: 'open', solvedBuild: null });
      const fault = await detail(page.items[0]!.id);
      expect(fault.samples).toEqual([
        expect.objectContaining({ build: 42, buildName: '1.4.2', store: 'bazaar', phone: 'samsung SM-A546E', android: '14', screen: 'Conversation', freeMemoryMb: 412, lowMemory: false, openSeconds: 184, stack: stackAt('a.b.c.d') }),
      ]);
    });

    it('keeps no word somebody wrote, no e-mail, no number and no id, wherever they stand in the body', async () => {
      const said = PERSONAL.join(' ');
      const res = await send({
        ...report({
          buildName: 'sara.example@mail.test',
          osVersion: '09123456789',
          maker: 'سلام عزیزم',
          model: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
          screen: 'سلام عزیزم',
          stack: [
            `java.lang.IllegalStateException: ${said}`,
            ...PERSONAL.flatMap((word) => [word, `\tat ${word}`, `\tat a.b.c.d(${word})`, `Caused by: ${word}`]),
            `\tat a.b.c.d(SourceFile:12) ${said}`,
            `Caused by: java.io.IOException: ${said}`,
            '\tat a.b.e(SourceFile:3)',
          ].join('\n'),
        }),
        message: said,
        phoneNumber: '09123456789',
        userId: '1287390234923417850',
        installId: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
        thread: said,
      });
      expect(res.statusCode, res.body).toBe(204);
      const all = await kept();
      for (const word of PERSONAL) expect(all).not.toContain(word);
      expect(all).not.toMatch(/sara|mail\.test|9123456789|عزیزم|7c9e6679|1287390234923417850/);
      const [fault] = (await list()).items;
      // The cause is what went wrong: its own frame names the fault.
      expect(fault).toMatchObject({ error: 'java.io.IOException', place: 'a.b.e' });
      expect((await detail(fault!.id)).samples[0]).toMatchObject({
        buildName: '42',
        phone: null,
        android: null,
        screen: null,
        // A frame whose place is no file name keeps its method alone.
        stack: ['java.lang.IllegalStateException', ...PERSONAL.map(() => '\tat a.b.c.d(Unknown Source)'), 'Caused by: java.io.IOException', '\tat a.b.e(SourceFile:3)'].join('\n'),
      });
      const logged = h.logs.join('\n');
      expect(logged).not.toMatch(/sara\.example|09123456789|7c9e6679|عزیزم/);
    });

    it('is one fault whatever line it stood on, with a count for each build, day, phone and Android', async () => {
      await sendFromAnother({ stack: stackAt('a.b.c.d', 12) });
      await sendFromAnother({ stack: stackAt('a.b.c.d', 99), build: 43, buildName: '1.4.3', osVersion: '10', store: 'play' });
      await sendFromAnother({ stack: stackAt('a.b.c.d', 7), build: 43, buildName: '1.4.3', osVersion: '10', at: new Date(Date.now() - DAY).toISOString() });
      const [fault, ...others] = (await list()).items;
      expect(others).toEqual([]);
      expect(fault).toMatchObject({ reports: 3, days: 2, phones: 3, firstBuild: 42, lastBuild: 43, lastBuildReports: 2 });
      const page = await detail(fault!.id);
      expect(page.builds.map((b) => [b.build, b.name, b.reports])).toEqual([
        [43, '1.4.3', 2],
        [42, '1.4.2', 1],
      ]);
      expect(page.where.androids).toEqual([
        { value: '10', reports: 2 },
        { value: '14', reports: 1 },
      ]);
      expect(page.where.stores).toEqual([
        { value: 'bazaar', reports: 2 },
        { value: 'play', reports: 1 },
      ]);
      expect(page.dayReports).toHaveLength(CRASH_FAULT_DAYS);
      expect(page.dayReports.at(-1)).toEqual({ day: today(), reports: 2 });
      expect(page.dayReports.at(-2)?.reports).toBe(1);
      expect(page.dayReports.slice(0, -2).every((d) => d.reports === 0)).toBe(true);
    });

    it('takes five a day from one address and phone, and says when to come back', async () => {
      for (let i = 0; i < 5; i += 1) expect((await send(report())).statusCode).toBe(204);
      const sixth = await send(report({ stack: stackAt('x.y.z') }));
      expect(sixth.statusCode).toBe(429);
      expect(problemExt('rate_limited', sixth.json())).toMatchObject({ code: 'rate_limited' });
      expect(Number(sixth.headers['retry-after'])).toBeGreaterThan(86_000);
      expect(statements(sixth)).toBe(0);
      // Another phone behind the same address is another source.
      expect((await sendFromAnother()).statusCode).toBe(204);
      expect((await list()).items.map((f) => f.reports)).toEqual([6]);
      // The source is kept as a keyed hash: neither the address nor the phone is in a key.
      const keys = (await h.redis.keys(`${h.prefix}crash:*`)).join('\n');
      expect(keys).toContain('crash:');
      expect(keys).not.toMatch(/198\.51\.100|samsung|SM-A546E/);
    });

    /** Reports from one address, each naming a phone of its own, thirty a minute as the server lets them in; how many were taken. */
    async function flood(reports: number, of: (i: number) => Partial<Report> = () => ({})): Promise<number> {
      let taken = 0;
      for (let from = 0; from < reports; from += 30) {
        const minutes = await h.redis.keys(`${h.prefix}rl:*`);
        if (minutes.length > 0) await h.redis.del(...minutes);
        const codes = await Promise.all(Array.from({ length: Math.min(30, reports - from) }, async (_, i) => (await sendFromAnother(of(from + i))).statusCode));
        expect(codes.every((code) => code === 204 || code === 429)).toBe(true);
        taken += codes.filter((code) => code === 204).length;
      }
      return taken;
    }

    it('one address naming one phone after another gets a tenth of what is taken from everybody, and the others go on', async () => {
      expect(await flood(330)).toBe(300);
      expect((await list()).items.map((f) => f.reports)).toEqual([300]);
      const refused = await sendFromAnother();
      expect(refused.statusCode).toBe(429);
      expect(Number(refused.headers['retry-after'])).toBeLessThanOrEqual(3_600);
      address = '203.0.113.7';
      expect((await sendFromAnother()).statusCode).toBe(204);
      expect(await h.redis.get(h.app.keys.crashAll())).toBe('301');
      expect((await h.redis.keys(`${h.prefix}crash:*`)).join('\n')).not.toMatch(/198\.51\.100|203\.0\.113/);
    }, 30_000);

    it('one address making up faults adds ten an hour, and its reports of known ones still count', async () => {
      await sendFromAnother({ stack: stackAt('known.a.b') });
      const own = address;
      address = '203.0.113.8';
      expect(await flood(25, (i) => ({ stack: stackAt(`made.up.f${String.fromCharCode(97 + i)}`) }))).toBe(25);
      const faults = async () => (await rows<{ place: string; reports: string }>(db, 'SELECT place, reports FROM app_faults')).map((f) => [f.place, Number(f.reports)]);
      expect(await faults()).toHaveLength(11);
      expect((await sendFromAnother({ stack: stackAt('known.a.b') })).statusCode).toBe(204);
      expect(await faults()).toContainEqual(['known.a.b', 2]);
      // A phone elsewhere meets a fault nobody told of yet: that one is kept.
      address = own;
      await sendFromAnother({ stack: stackAt('real.a.b') });
      expect(await faults()).toContainEqual(['real.a.b', 1]);
    });

    it('stops at the ceiling for everybody together, and takes nothing more from the phone that met it', async () => {
      await h.redis.set(h.app.keys.crashAll(), '3000', 'PX', 600_000);
      const res = await sendFromAnother();
      expect(res.statusCode).toBe(429);
      expect(Number(res.headers['retry-after'])).toBeLessThanOrEqual(600);
      expect((await list()).items).toEqual([]);
      await h.redis.del(h.app.keys.crashAll());
      // The refused report took nothing from its own phone's five.
      for (let i = 0; i < 5; i += 1) expect((await send(report({ model: `Phone ${phones}` }))).statusCode).toBe(204);
    });

    it('off means off: refused, nothing kept, and the app is told not to send', async () => {
      const documentOf = async () => configSchema.parse(json(await call(h, '/v1/config?store=bazaar&locale=fa'))).crashReports;
      expect(await documentOf()).toEqual({ enabled: true, perDay: 5 });
      await setAppConfig(h, 'crash.reports', { enabled: false, per_day: 5, keep_days: 90 });
      const res = await send(report());
      expect(res.statusCode).toBe(403);
      expect(json(res)).toMatchObject({ code: 'crash_reports_off' });
      expect(statements(res)).toBe(0);
      expect(await documentOf()).toEqual({ enabled: false, perDay: 5 });
      // The panel says so too: an empty list must not read as an app without crashes.
      expect((await list()).overview).toMatchObject({ enabled: false, keepDays: 90 });
      await setAppConfig(h, 'crash.reports', { enabled: true, per_day: 2, keep_days: 90 });
      expect(await documentOf()).toEqual({ enabled: true, perDay: 2 });
      expect([(await send(report())).statusCode, (await send(report())).statusCode, (await send(report())).statusCode]).toEqual([204, 204, 429]);
      await setAppConfig(h, 'crash.reports', { enabled: true, per_day: 5, keep_days: 90 });
    });

    it('hears a build that must be updated, and during maintenance: that is when it matters', async () => {
      await setAppConfig(h, 'app.min_version', { cafe_bazaar: { required: 500, recommended: 500 }, google_play: { required: 500, recommended: 500 } });
      await setAppConfig(h, 'app.maintenance', { enabled: true, message: { fa: 'x' } });
      try {
        expect((await call(h, '/v1/legal/versions', { client: 'bazaar/42' })).statusCode).not.toBe(200);
        expect((await send(report(), { client: 'bazaar/42' })).statusCode).toBe(204);
        expect((await send(report(), { client: null })).statusCode).toBe(204);
      } finally {
        await setAppConfig(h, 'app.maintenance', { enabled: false, message: {} });
        await setAppConfig(h, 'app.min_version', { cafe_bazaar: { required: 0, recommended: 0 }, google_play: { required: 0, recommended: 0 } });
      }
    });

    it('is no sign of use, and says nothing about the person signed in', async () => {
      const user = await seedUser(h, { name: 'Tester', gender: 1, interestedIn: 2 });
      const presence = async () => (await h.redis.keys(`${h.prefix}*`)).filter((key) => /:(ls|act|la|pres)[:]?/.test(key.slice(h.prefix.length - 1))).sort();
      const before = await presence();
      expect((await send(report(), { token: user.token })).statusCode).toBe(204);
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(await presence()).toEqual(before);
      const all = await kept();
      for (const id of [user.id, user.publicUid, user.deviceId, user.sessionId]) expect(all).not.toContain(id);
    });

    it('counts a time that cannot be as now', async () => {
      for (const at of [new Date(Date.now() + 3 * DAY).toISOString(), new Date(Date.now() - 400 * DAY).toISOString(), 'yesterday']) expect((await sendFromAnother({ at })).statusCode).toBe(204);
      const { overview } = await list();
      expect(overview).toMatchObject({ enabled: true, keepDays: 90 });
      expect(overview!.days).toHaveLength(CRASH_LIST_DAYS);
      expect(overview!.days.at(-1)).toEqual({ day: today(), reports: 3 });
      expect(overview!.builds).toEqual([{ build: 42, name: '1.4.2', faults: 1, reports: 3 }]);
    });

    it('refuses what is not a report, and a stack over the limit', async () => {
      expect((await send({ ...report(), kind: 'sad' })).statusCode).toBe(400);
      expect((await send({ ...report(), build: 0 })).statusCode).toBe(400);
      expect((await send({ ...report(), stack: undefined })).statusCode).toBe(400);
      expect((await send(report({ stack: 'x'.repeat(CRASH_STACK_MAX + 1) }))).statusCode).toBe(400);
      expect((await send(report({ stack: 'x'.repeat(3 * CRASH_STACK_MAX) }))).statusCode).toBe(413);
      expect((await list()).items).toEqual([]);
      // A full stack fits, its line breaks escaped.
      const frame = '\tat a.b.c.d(SourceFile:12)\n';
      expect((await send(report({ stack: `java.lang.StackOverflowError\n${frame.repeat(500)}` }))).statusCode).toBe(204);
    });

    it('an app ended for want of memory has no stack: its fault is named after the screen', async () => {
      expect((await sendFromAnother({ kind: 'memory', stack: '', screen: 'Deck', lowMemory: true })).statusCode).toBe(204);
      const [fault] = (await list()).items;
      expect(fault).toMatchObject({ kind: 'memory', error: null, place: 'Deck' });
      expect((await detail(fault!.id)).lowMemory).toBe(1);
    });

    it('counts a new fault for the alert, and gives a report back when it could not be kept', async () => {
      await sendFromAnother();
      await sendFromAnother();
      const [fault] = (await list()).items;
      expect(await newCrashesLastHour(h.redis, h.app.keys, Date.now())).toEqual([{ faultId: fault!.id, reports: 2 }]);

      vi.spyOn(h.app.pg, 'query').mockRejectedValueOnce(Object.assign(new Error('down'), { code: '57P01' }));
      const failed = await send(report());
      expect(failed.statusCode).toBeGreaterThanOrEqual(500);
      for (let i = 0; i < 5; i += 1) expect((await send(report())).statusCode).toBe(204);
      expect((await send(report())).statusCode).toBe(429);
    });

    it('is refused while Valkey cannot count: a flood is what the limits are for', async () => {
      vi.spyOn(h.app.limits, 'take').mockRejectedValueOnce(new Error('gone'));
      const res = await send(report());
      expect(res.statusCode).toBe(503);
      expect(res.headers['retry-after']).toBe('60');
      expect(statements(res)).toBe(0);
    });
  });

  describe('on the panel', () => {
    it('lists the newest build\'s faults first, by how often it reports them, page by page', async () => {
      for (let i = 0; i < 3; i += 1) await sendFromAnother({ build: 41, stack: stackAt('old.a.b') });
      await sendFromAnother({ build: 42, stack: stackAt('rare.a.b') });
      for (let i = 0; i < 2; i += 1) await sendFromAnother({ build: 42, stack: stackAt('often.a.b') });
      const first = await list('?limit=2');
      expect(first.items.map((f) => f.place)).toEqual(['often.a.b', 'rare.a.b']);
      expect(first.overview!.builds.map((b) => [b.build, b.faults, b.reports])).toEqual([
        [42, 2, 3],
        [41, 1, 3],
      ]);
      const second = await list(`?limit=2&cursor=${first.nextCursor!}`);
      expect(second.items.map((f) => f.place)).toEqual(['old.a.b']);
      expect(second.nextCursor).toBeNull();
      expect(second.overview).toBeUndefined();
      expect((await list('?build=41')).items.map((f) => [f.place, f.reports])).toEqual([['old.a.b', 3]]);
      const one = await list('?build=42&limit=1');
      expect((await list(`?build=42&limit=1&cursor=${one.nextCursor!}`)).items.map((f) => f.place)).toEqual(['rare.a.b']);
      expect((await list('?kind=anr')).items).toEqual([]);
      const broken = await get('/v1/admin/system/crashes?cursor=abc');
      expect(broken.statusCode).toBe(400);
      expect((await get('/v1/admin/system/crashes')).headers['cache-control']).toBe('no-store');
    });

    it('marks a fault solved in a newer build, writes who did it, and the fault comes back by itself', async () => {
      await sendFromAnother({ build: 42 });
      const id = (await list()).items[0]!.id;
      const early = await solve(id, 42);
      expect(early.statusCode).toBe(422);
      expect(json(early)['errors']).toEqual([expect.objectContaining({ pointer: '/build', code: 'already_reported' })]);
      expect(await lastAudit(db, { action: 'crash.solve' })).toBeNull();

      const done = await solve(id, 43);
      expect(done.statusCode, done.body).toBe(200);
      expect(statements(done)).toBe(2);
      expect(adminCrashSolvedSchema.parse(done.json()).fault).toMatchObject({ id, state: 'solved', solvedBuild: 43 });
      expect(await lastAudit(db, { action: 'crash.solve' })).toMatchObject({ admin_id: owner.account.id, target_type: 26, target_id: id, detail: { build: 43, was: null } });
      expect((await list()).items).toEqual([]);
      expect((await list('?state=solved')).items.map((f) => f.id)).toEqual([id]);
      expect((await detail(id)).solvedBy).toMatchObject({ id: String(owner.account.id) });

      // Again the same: nothing to change, nothing written.
      const again = await solve(id, 43);
      expect(again.statusCode).toBe(200);
      expect(statements(again)).toBe(1);

      // The build that was to carry the fix is not out yet: an older one still reports it.
      await sendFromAnother({ build: 42 });
      expect((await list('?state=solved')).items.map((f) => f.state)).toEqual(['solved']);
      await sendFromAnother({ build: 43 });
      expect((await list()).items.map((f) => [f.id, f.state])).toEqual([[id, 'returned']]);

      const open = await solve(id, null);
      expect(open.statusCode, open.body).toBe(200);
      expect(adminCrashSolvedSchema.parse(open.json()).fault).toMatchObject({ state: 'open', solvedBuild: null });
      expect(await lastAudit(db, { action: 'crash.reopen' })).toMatchObject({ target_type: 26, target_id: id, detail: { was: 43 } });
    });

    it('lets every fault be marked solved, whatever build a report named: there is always a newer one', async () => {
      expect((await send(report({ build: CRASH_BUILD_MAX }))).statusCode).toBe(400);
      expect((await send(report({ build: CRASH_BUILD_MAX - 1 }))).statusCode).toBe(204);
      const [fault] = (await list()).items;
      expect(fault).toMatchObject({ lastBuild: CRASH_BUILD_MAX - 1, state: 'open' });
      const done = await solve(fault!.id, CRASH_BUILD_MAX);
      expect(done.statusCode, done.body).toBe(200);
      expect((await list()).items).toEqual([]);
    });

    it('needs the area to read and the write permission to decide; no audit row, no change', async () => {
      await sendFromAnother();
      const id = (await list()).items[0]!.id;
      const reader = await adminAs(h, 'support');
      expect((await get('/v1/admin/system/crashes', reader)).statusCode).toBe(403);
      expect((await get(`/v1/admin/system/crashes/${id}`, reader)).statusCode).toBe(403);
      expect((await solve(id, 43, reader)).statusCode).toBe(403);
      expect((await admin(h, '/v1/admin/system/crashes')).statusCode).toBe(401);

      await refuseAudit(db, 'crash.solve');
      expect((await solve(id, 43)).statusCode).toBeGreaterThanOrEqual(500);
      await refuseAudit(db);
      expect((await list()).items[0]).toMatchObject({ state: 'open', solvedBuild: null });
    });

    it('says so when the fault is gone', async () => {
      expect((await get('/v1/admin/system/crashes/999')).statusCode).toBe(404);
      expect((await solve('999', 43)).statusCode).toBe(404);
      expect((await get('/v1/admin/system/crashes/abc')).statusCode).toBe(400);
    });
  });
});
