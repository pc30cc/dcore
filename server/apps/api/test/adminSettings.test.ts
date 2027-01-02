import { randomUUID } from 'node:crypto';
import { adminConfigListSchema, adminConfigResultSchema, adminConfigKeyList, configSchema, SEASONS_DEFAULT, type AdminConfigItem, type AppConfig } from '@app/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkConfigRules, parseConfigValue, settingsVersion, stableJson } from '../src/admin/configRules.js';
import { HttpProblem } from '../src/lib/problem.js';
import { call, migratedDatabase, row, seedUser, statements, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, lastAudit, seedAdmin, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { matchOf } from './chatSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The admin panel's app settings (`/v1/admin/config`): the allow-list, the
 * permission of each key (config.legal and config.providers are the
 * superadmin's), versions, the rules beyond the schemas, and the effects in the
 * same process right after a save (maintenance, minimum version, limits),
 * with in-app deletion, the session refresh and logout still answered
 * during maintenance.
 */

describe.skipIf(!hasInfrastructure)('admin: app settings', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  let superadmin: AdminSession;
  let adminRole: AdminSession;
  let support: AdminSession;

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db);
    superadmin = await adminAs(h, 'superadmin');
    adminRole = await adminAs(h, 'admin');
    support = await adminAs(h, 'support');
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  const read = async (session: AdminSession, keys?: string) => {
    const res = await admin(h, `/v1/admin/config${keys ? `?keys=${keys}` : ''}`, undefined, { token: session.accessToken });
    return { res, items: res.statusCode === 200 ? adminConfigListSchema.parse(res.json()).items : [] };
  };
  const item = async (key: string): Promise<AdminConfigItem> => (await read(superadmin, key)).items[0]!;
  const put = (session: AdminSession, key: string, value: unknown, baseVersion: string) =>
    admin(h, `/v1/admin/config/${key}`, { value, baseVersion }, { token: session.accessToken, method: 'PUT' });
  /** Saves `value` from the current version and waits until this process loaded it. */
  const save = async (key: string, value: unknown) => {
    const res = await put(superadmin, key, value, (await item(key)).version);
    expect(res.statusCode, res.body).toBe(200);
    for (let i = 0; i < 300; i += 1) {
      const loaded = (h.app.cfg.peek()?.app as Record<string, unknown> | undefined)?.[key];
      if (stableJson(loaded) === stableJson(value)) return res;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`${key} was not loaded`);
  };
  const cfgVersion = async () => Number((await h.redis.get(`${h.prefix}cfg:v`)) ?? '0');
  const fieldOf = (res: { json: () => unknown }) => (res.json() as { errors?: { pointer: string; code: string }[] }).errors?.[0];

  beforeEach(async () => {
    await save('app.maintenance', { enabled: false, message: {} }).catch(() => undefined);
  });

  it('reads every allow-listed key in one statement, with who may write it', async () => {
    const { res, items } = await read(superadmin);
    expect(res.statusCode).toBe(200);
    expect(statements(res)).toBe(1);
    expect(items.map((i) => i.key)).toEqual(adminConfigKeyList);
    const write = Object.fromEntries(items.map((i) => [i.key, i.write]));
    expect(write['app.maintenance']).toBe('config.write');
    expect(write['legal.versions']).toBe('config.legal');
    expect(write['auth.sms_routing']).toBe('config.providers');
    expect(write['retention.deleted_account_days']).toBeNull();
    expect((await read(superadmin, 'calls.enabled,signup.countries')).items.map((i) => i.key)).toEqual(['calls.enabled', 'signup.countries']);
    expect((await read(superadmin, 'calls.enabled,auth.otp')).res.statusCode).toBe(400);
    expect((await read(support)).res.statusCode).toBe(403);
  });

  it('writes a key with its audit row; an unchanged save writes nothing and announces nothing', async () => {
    const before = await item('calls.enabled');
    const res = await put(superadmin, 'calls.enabled', { audio: true, video: false }, before.version);
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBeLessThanOrEqual(3);
    const saved = adminConfigResultSchema.parse(res.json()).item;
    expect(saved.value).toEqual({ audio: true, video: false });
    expect(saved.version).not.toBe(before.version);
    expect(saved.updatedBy?.id).toBe(String(superadmin.account.id));
    const audit = await lastAudit(db, { action: 'config.update', targetType: 6 });
    expect(audit?.detail).toMatchObject({ key: 'calls.enabled', after: { audio: true, video: false } });
    // The stale version: refused, nothing written.
    const stale = await put(superadmin, 'calls.enabled', { audio: false, video: false }, before.version);
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ code: 'conflict', reason: 'settings_changed' });
    // The same value again: no row, no announcement.
    const version = await cfgVersion();
    const count = (await row<{ n: number }>(db, `SELECT count(*)::int AS n FROM audit_log WHERE action = 'config.update'`)).n;
    const again = await put(superadmin, 'calls.enabled', { video: false, audio: true }, saved.version);
    expect(again.statusCode).toBe(200);
    expect((await row<{ n: number }>(db, `SELECT count(*)::int AS n FROM audit_log WHERE action = 'config.update'`)).n).toBe(count);
    expect(await cfgVersion()).toBe(version);
    await save('calls.enabled', { audio: true, video: true });
  });

  it('holds each key to its permission: legal values and the SMS routing are the superadmin\'s, the restore period is read-only', async () => {
    const maintenance = await item('app.maintenance');
    expect((await put(adminRole, 'app.maintenance', { enabled: false, message: { en: 'Back soon' } }, maintenance.version)).statusCode).toBe(200);
    const legal = await item('legal.versions');
    const refused = await put(adminRole, 'legal.versions', legal.value, legal.version);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ reason: 'role' });
    const routing = await item('auth.sms_routing');
    expect((await put(adminRole, 'auth.sms_routing', routing.value, routing.version)).statusCode).toBe(403);
    for (const key of ['retention.unsent_body_hours', 'safety.child_safety_contact']) {
      const current = await item(key);
      expect((await put(adminRole, key, current.value, current.version)).statusCode, key).toBe(403);
    }
    const restore = await item('retention.deleted_account_days');
    const readOnly = await put(superadmin, 'retention.deleted_account_days', 20, restore.version);
    expect(readOnly.statusCode).toBe(403);
    expect(readOnly.json()).toMatchObject({ reason: 'read_only' });
    expect((await put(superadmin, 'auth.otp', {}, restore.version)).statusCode).toBe(404);
    // The superadmin writes the legal values.
    const raised = await put(superadmin, 'legal.versions', { ...(legal.value as object), terms: (legal.value as { terms: number }).terms + 1 }, legal.version);
    expect(raised.statusCode, raised.body).toBe(200);
  });

  it('lets the content writers change the Explore tabs and holds them to their schema', async () => {
    const tabs = await item('explore.tabs');
    expect(tabs.write).toBe('content.write');
    const value = tabs.value as AppConfig['explore.tabs'];
    const reordered = [...value].reverse();
    expect((await put(support, 'explore.tabs', reordered, tabs.version)).statusCode).toBe(403);
    const res = await put(adminRole, 'explore.tabs', reordered, tabs.version);
    expect(res.statusCode, res.body).toBe(200);
    const now = await item('explore.tabs');
    expect(now.value).toEqual(reordered);
    const goal = value.find((tab) => tab.kind === 'goal')!;
    const visitors = value.find((tab) => tab.kind === 'visitors')!;
    // One id twice, a goal tab without its goal, the visitors tab open to every plan: refused.
    for (const bad of [[...reordered, reordered[0]], [{ ...goal, goal: null }], [{ ...visitors, feature: null }]]) {
      expect((await put(adminRole, 'explore.tabs', bad, now.version)).statusCode, JSON.stringify(bad)).toBe(422);
    }
    await save('explore.tabs', value);
  });

  it('lets the content writers set the photo rules, the minutes between none and a week', async () => {
    const rules = await item('photos.rules');
    expect(rules).toMatchObject({ write: 'content.write', value: { dress: false, alert_minutes: 120 } });
    // The team that decides photos reads them with the reasons, never here.
    const moderator = await adminAs(h, 'moderator');
    expect((await read(moderator, 'photos.rules')).res.statusCode).toBe(403);
    expect((await put(moderator, 'photos.rules', { dress: true, alert_minutes: 0 }, rules.version)).statusCode).toBe(403);
    for (const alert_minutes of [-1, 10_081]) {
      const res = await put(adminRole, 'photos.rules', { dress: true, alert_minutes }, rules.version);
      expect(res.statusCode, String(alert_minutes)).toBe(422);
      expect(fieldOf(res)).toMatchObject({ pointer: '/value/alert_minutes', code: 'out_of_range' });
    }
    expect((await put(adminRole, 'photos.rules', { dress: 'yes', alert_minutes: 5 }, rules.version)).statusCode).toBe(422);
    const res = await put(adminRole, 'photos.rules', { dress: true, alert_minutes: 45 }, rules.version);
    expect(res.statusCode, res.body).toBe(200);
    expect((await lastAudit(db, { action: 'config.update', targetType: 6 }))?.detail).toMatchObject({ key: 'photos.rules', before: rules.value, after: { dress: true, alert_minutes: 45 } });
    // Every process of the API has it at once: the reasons a reviewer is offered follow.
    for (let i = 0; i < 300 && !h.app.cfg.peek()?.app['photos.rules'].dress; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    const reasons = await admin(h, '/v1/admin/moderation/reasons', undefined, { token: moderator.accessToken });
    expect(reasons.json()).toMatchObject({ photoRules: { dress: true, alertMinutes: 45 } });
    await save('photos.rules', rules.value);
  });

  it('lets the content writers set the weekly collections, each a public choice field and answers still offered', async () => {
    const make = async (body: object) => {
      const res = await admin(h, '/v1/admin/fields', body, { token: superadmin.accessToken });
      expect(res.statusCode, res.body).toBe(201);
    };
    const one = [{ labels: { en: 'One' } }];
    await make({ key: 'coll_travel', kind: 'multi', maxChoices: 3, labels: { en: 'Travel' }, options: [{ labels: { en: 'Backpacking' } }, { labels: { en: 'Road trips' } }, { labels: { en: 'Cruises' }, active: false }] });
    await make({ key: 'coll_secret', kind: 'single', labels: { en: 'Secret' }, public: false, options: one });
    await make({ key: 'coll_faith', kind: 'single', labels: { en: 'Faith' }, sensitive: true, options: one });
    await make({ key: 'coll_job', kind: 'text', labels: { en: 'Job' }, public: false });
    await make({ key: 'coll_off', kind: 'single', labels: { en: 'Off' }, active: false, options: one });
    // The rules read the catalogue this process loaded.
    for (let i = 0; i < 300 && !h.app.cfg.peek()?.fieldsByKey.has('coll_off'); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));

    const current = await item('explore.collections');
    expect(current).toMatchObject({ write: 'content.write', value: [] });
    const travelers = { id: 'travelers', enabled: true, label: { en: 'Travelers' }, field: 'coll_travel', options: [1, 2], from: null, until: null };
    // Read with content.read when only content keys are asked for; written with content.write.
    const marketing = await adminAs(h, 'marketing');
    const asked = await read(marketing, 'explore.collections,explore.tabs');
    expect(asked.res.statusCode, asked.res.body).toBe(200);
    expect(asked.items.map((i) => i.key)).toEqual(['explore.collections', 'explore.tabs']);
    expect((await read(marketing, 'explore.collections,calls.enabled')).res.statusCode).toBe(403);
    expect((await read(marketing)).res.statusCode).toBe(403);
    expect((await read(support, 'explore.collections')).res.statusCode).toBe(403);
    expect((await put(marketing, 'explore.collections', [travelers], current.version)).statusCode).toBe(403);

    for (const [bad, pointer, code] of [
      [{ ...travelers, field: 'nothing' }, '/value/0/field', 'unknown_field'],
      [{ ...travelers, field: 'coll_secret', options: [1] }, '/value/0/field', 'field_private'],
      [{ ...travelers, field: 'coll_faith', options: [1] }, '/value/0/field', 'field_sensitive'],
      [{ ...travelers, field: 'coll_job', options: [1] }, '/value/0/field', 'field_not_choice'],
      [{ ...travelers, field: 'coll_off', options: [1] }, '/value/0/field', 'field_off'],
      [{ ...travelers, options: [1, 9] }, '/value/0/options/1', 'unknown_option'],
      [{ ...travelers, options: [3] }, '/value/0/options/0', 'option_off'],
    ] as const) {
      const res = await put(adminRole, 'explore.collections', [travelers, { ...bad, id: 'bad' }], current.version);
      expect(res.statusCode, JSON.stringify(bad)).toBe(422);
      expect(fieldOf(res), code).toMatchObject({ pointer: pointer.replace('/value/0', '/value/1'), code });
    }
    // The schema: a window ending before it starts, one id twice, a collection without answers.
    for (const bad of [[{ ...travelers, from: '2026-12-20', until: '2026-12-19' }], [travelers, travelers], [{ ...travelers, options: [] }]]) {
      expect((await put(adminRole, 'explore.collections', bad, current.version)).statusCode, JSON.stringify(bad)).toBe(422);
    }
    const value = [travelers, { ...travelers, id: 'winter', enabled: false, label: { fa: 'زمستان' }, from: '2026-12-20', until: '2027-01-03' }];
    const res = await put(adminRole, 'explore.collections', value, current.version);
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBeLessThanOrEqual(3);
    expect(adminConfigResultSchema.parse(res.json()).item.value).toEqual(value);
    expect((await lastAudit(db, { action: 'config.update', targetType: 6 }))?.detail).toMatchObject({ key: 'explore.collections', after: value });

    // The Explore tabs: one lists the week's collection at most, without a goal.
    const tabs = await item('explore.tabs');
    const weekly = { id: 'weekly', kind: 'collection', goal: null, feature: null, enabled: true, label: { en: 'Weekly' } };
    const list = tabs.value as unknown[];
    expect((await put(adminRole, 'explore.tabs', [...list, weekly, { ...weekly, id: 'weekly_2' }], tabs.version)).statusCode).toBe(422);
    expect((await put(adminRole, 'explore.tabs', [...list, { ...weekly, goal: 2 }], tabs.version)).statusCode).toBe(422);
    expect((await put(adminRole, 'explore.tabs', [...list, weekly], tabs.version)).statusCode).toBe(200);
    await save('explore.tabs', list);
    await save('explore.collections', []);
  });

  it('lets the content writers set the seasons of the year, and the app reads today\'s on its own', async () => {
    const seasons = await item('app.seasons');
    // Nothing is stored until the panel saves: the first set of the shared package applies.
    expect(seasons).toMatchObject({ write: 'content.write', value: null });
    const value = SEASONS_DEFAULT;
    const marketing = await adminAs(h, 'marketing');
    expect((await read(marketing, 'app.seasons')).res.statusCode).toBe(200);
    expect((await put(marketing, 'app.seasons', value, seasons.version)).statusCode).toBe(403);

    // What the phones get: only what is on, in their language, with its days counted.
    const config = async (locale: string) => configSchema.parse((await call(h, `/v1/config?store=bazaar&locale=${locale}`)).json());
    const nowruz = (await config('fa')).seasons.find((season) => season.id === 'nowruz')!;
    expect(nowruz).toMatchObject({ mood: 'bright', motif: 'petals' });
    expect(nowruz.days.length).toBeGreaterThan(0);

    const one = value.list.find((season) => season.id === 'nowruz')!;
    // One id twice, half a light, a day the calendar does not have, a picture from somewhere else.
    for (const bad of [[one, one], [{ ...one, lights: ['#2FA36B'] }], [{ ...one, when: { kind: 'persian', month: 13, day: 1, days: 1 } }], [{ ...one, picture: 'https://elsewhere.example.org/a.webp' }]]) {
      expect((await put(adminRole, 'app.seasons', { ...value, list: bad }, seasons.version)).statusCode, JSON.stringify(bad)).toBe(422);
    }
    await save('app.seasons', { enabled: true, list: [{ ...one, name: { fa: 'عید' } }] });
    expect((await config('fa')).seasons.map((season) => [season.id, season.name])).toEqual([['nowruz', 'عید']]);
    await save('app.seasons', { ...value, enabled: false });
    expect((await config('fa')).seasons).toEqual([]);
    await save('app.seasons', value);
  });

  it('shows the poems until a content writer turns one off', async () => {
    const config = async () => configSchema.parse((await call(h, '/v1/config?store=bazaar&locale=fa')).json());
    expect((await config()).poems).toEqual({ daily: true, couplet: true });
    const poems = await item('app.poems');
    expect(poems).toMatchObject({ write: 'content.write' });
    expect((await put(support, 'app.poems', { daily: false, couplet: true }, poems.version)).statusCode).toBe(403);
    expect((await put(adminRole, 'app.poems', { daily: false }, poems.version)).statusCode).toBe(422);
    await save('app.poems', { daily: false, couplet: true });
    expect((await config()).poems).toEqual({ daily: false, couplet: true });
    await save('app.poems', { daily: true, couplet: true });
  });

  it('serves the emergency numbers in every configuration document, as saved', async () => {
    const stored = await item('safety.emergency');
    expect(stored.write).toBe('config.write');
    const seeded = {
      numbers: {
        IR: [
          { kind: 'police', number: '110' },
          { kind: 'ambulance', number: '115' },
          { kind: 'fire', number: '125' },
        ],
        TR: [{ kind: 'emergency', number: '112' }],
      },
      fallback: [{ kind: 'emergency', number: '112' }],
    };
    expect(stored.value).toEqual(seeded);
    expect(configSchema.parse((await call(h, '/v1/config?store=bazaar&locale=fa')).json()).safety).toEqual(seeded);
    expect((await put(support, 'safety.emergency', seeded, stored.version)).statusCode).toBe(403);
    for (const bad of [
      { ...seeded, fallback: [] },
      { ...seeded, numbers: { ir: seeded.numbers.TR } },
      { ...seeded, numbers: { DE: [{ kind: 'emergency', number: '1' }] } },
      { ...seeded, numbers: { DE: [{ kind: 'coast_guard', number: '112' }] } },
      { ...seeded, numbers: { DE: Array.from({ length: 5 }, () => ({ kind: 'emergency', number: '112' })) } },
    ]) {
      expect((await put(adminRole, 'safety.emergency', bad, stored.version)).statusCode, JSON.stringify(bad)).toBe(422);
    }
    const next = { numbers: { ...seeded.numbers, DE: [{ kind: 'emergency', number: '112' }, { kind: 'helpline', number: '+49*116#' }] }, fallback: seeded.fallback };
    const res = await put(adminRole, 'safety.emergency', next, stored.version);
    expect(res.statusCode, res.body).toBe(200);
    expect((await lastAudit(db, { action: 'config.update', targetType: 6 }))?.detail).toMatchObject({ key: 'safety.emergency', after: next });
    await save('safety.emergency', next);
    for (const [store, locale] of [['play', 'en'], ['bazaar', 'fa']] as const) {
      expect(configSchema.parse((await call(h, `/v1/config?store=${store}&locale=${locale}`)).json()).safety).toEqual(next);
    }
    await save('safety.emergency', seeded);
  });

  it('refuses values outside the schemas and the panel\'s bounds, at their field', async () => {
    const versions = await item('app.min_version');
    const below = await put(superadmin, 'app.min_version', { cafe_bazaar: { required: 10, recommended: 5 }, google_play: { required: 0, recommended: 0 } }, versions.version);
    expect(below.statusCode).toBe(422);
    expect(fieldOf(below)).toMatchObject({ pointer: '/value/cafe_bazaar/recommended', code: 'below_required' });
    const tooHigh = await put(superadmin, 'app.min_version', { cafe_bazaar: { required: 2_100_000_001, recommended: 2_100_000_001 }, google_play: { required: 0, recommended: 0 } }, versions.version);
    expect(fieldOf(tooHigh)).toMatchObject({ pointer: '/value/cafe_bazaar/required', code: 'out_of_range' });
    const unsent = await item('retention.unsent_body_hours');
    expect(fieldOf(await put(superadmin, 'retention.unsent_body_hours', 500, unsent.version))).toMatchObject({ pointer: '/value', code: 'out_of_range' });
    const legal = await item('legal.versions');
    const lowered = await put(superadmin, 'legal.versions', { ...(legal.value as object), privacy: 0 }, legal.version);
    // The stored schema refuses 0 too; the panel's bound answers first, at the field.
    expect(fieldOf(lowered)).toMatchObject({ pointer: '/value/privacy', code: 'out_of_range' });
    expect(fieldOf(await put(superadmin, 'legal.versions', { ...(legal.value as object), terms: 0 }, legal.version))).toMatchObject({ pointer: '/value/terms', code: 'out_of_range' });
    // The stored schema holds unmatched messages to 1..90 itself: 0 and 91 still answer the panel's out_of_range.
    const unmatched = await item('retention.unmatched_messages_days');
    for (const value of [0, 91]) {
      expect(fieldOf(await put(superadmin, 'retention.unmatched_messages_days', value, unmatched.version)), String(value)).toMatchObject({ pointer: '/value', code: 'out_of_range' });
    }
    expect(fieldOf(await put(superadmin, 'retention.unmatched_messages_days', 1.5, unmatched.version))).toMatchObject({ pointer: '/value', code: 'invalid' });
    const evidence = await item('retention.report_evidence_days');
    expect(fieldOf(await put(superadmin, 'retention.report_evidence_days', 0, evidence.version))).toMatchObject({ pointer: '/value', code: 'out_of_range' });
    expect(fieldOf(await put(superadmin, 'app.min_version', { cafe_bazaar: { required: -1, recommended: 0 }, google_play: { required: 0, recommended: 0 } }, versions.version))).toMatchObject({ pointer: '/value/cafe_bazaar/required', code: 'out_of_range' });
    const value = legal.value as { terms: number; privacy: number; guidelines: number };
    if (value.privacy > 1) expect(fieldOf(await put(superadmin, 'legal.versions', { ...value, privacy: value.privacy - 1 }, legal.version))?.code).toBe('version_lowered');
    const limits = await item('limits.rates');
    const rates = limits.value as Record<string, number>;
    expect(fieldOf(await put(superadmin, 'limits.rates', { ...rates, reports_per_day: 0 }, limits.version))).toMatchObject({ pointer: '/value/reports_per_day', code: 'out_of_range' });
    expect(fieldOf(await put(superadmin, 'limits.rates', { ...rates, swipes_per_hour: 10 }, limits.version))).toMatchObject({ pointer: '/value/swipes_per_hour', code: 'out_of_range' });
    // Reports never below the shipped 10 a day (a safety path); the other caps stay near what shipped.
    for (const [field, value] of [
      ['reports_per_day', 9],
      ['reports_per_day', 51],
      ['messages_per_minute', 121],
      ['messages_per_conversation', 41],
      ['swipes_per_hour', 1_201],
    ] as const) {
      expect(fieldOf(await put(superadmin, 'limits.rates', { ...rates, [field]: value }, limits.version)), `${field} ${value}`).toMatchObject({ pointer: `/value/${field}`, code: 'out_of_range' });
    }
    for (const [field, value] of [
      ['reports_per_day', 10],
      ['messages_per_minute', 120],
      ['swipes_per_hour', 1_200],
    ] as const) {
      const next = { ...(rates as AppConfig['limits.rates']), [field]: value };
      expect(() => checkConfigRules('limits.rates', null, next, { production: true }), `${field} ${value}`).not.toThrow();
    }
    const countries = await item('signup.countries');
    const twice = await put(superadmin, 'signup.countries', { default: { allowed: true }, countries: [{ code: 'TR', allowed: true, unit: 'km', language: 'tr' }, { code: 'TR', allowed: false, unit: 'km', language: null }] }, countries.version);
    expect(twice.statusCode).toBe(422);
  });

  it('saves the quiet-turn reminder within its 6 to 72 hours, audited, and the API arms with it', async () => {
    const stored = await item('chat.nudge');
    expect(stored.value).toEqual({ enabled: true, afterHours: 24 });
    expect(stored.write).toBe('config.write');
    for (const hours of [5, 73]) {
      expect(fieldOf(await put(superadmin, 'chat.nudge', { enabled: true, afterHours: hours }, stored.version)), String(hours)).toMatchObject({ pointer: '/value/afterHours', code: 'out_of_range' });
    }
    expect(fieldOf(await put(superadmin, 'chat.nudge', { enabled: true, afterHours: 12.5 }, stored.version))).toMatchObject({ pointer: '/value/afterHours', code: 'invalid' });
    expect((await put(support, 'chat.nudge', { enabled: false, afterHours: 12 }, stored.version)).statusCode).toBe(403);
    const next = { enabled: false, afterHours: 12 };
    const res = await put(adminRole, 'chat.nudge', next, stored.version);
    expect(res.statusCode, res.body).toBe(200);
    expect((await lastAudit(db, { action: 'config.update', targetType: 6 }))?.detail).toMatchObject({ key: 'chat.nudge', after: next });
    await save('chat.nudge', { enabled: true, afterHours: 6 });
    expect(h.app.cfg.get().app['chat.nudge']).toEqual({ enabled: true, afterHours: 6 });
    await save('chat.nudge', stored.value);
  });

  it("saves the face check's switch within its 1 to 30 days, audited, and the app config follows it", async () => {
    const stored = await item('profile.face_check');
    expect(stored.value).toEqual({ enabled: false, keep_days: 7, super_like: true });
    expect(stored.write).toBe('config.write');
    for (const days of [0, 31]) {
      expect(fieldOf(await put(superadmin, 'profile.face_check', { enabled: true, keep_days: days, super_like: true }, stored.version)), String(days)).toMatchObject({ pointer: '/value/keep_days', code: 'out_of_range' });
    }
    expect((await put(support, 'profile.face_check', { enabled: true, keep_days: 7, super_like: true }, stored.version)).statusCode).toBe(403);
    const told = async () => configSchema.parse((await call(h, '/v1/config?store=bazaar&locale=fa')).json()).verification;
    expect(await told()).toEqual({ enabled: false });
    const next = { enabled: true, keep_days: 14, super_like: false };
    const res = await put(adminRole, 'profile.face_check', next, stored.version);
    expect(res.statusCode, res.body).toBe(200);
    expect((await lastAudit(db, { action: 'config.update', targetType: 6 }))?.detail).toMatchObject({ key: 'profile.face_check', before: stored.value, after: next });
    await save('profile.face_check', { ...next, keep_days: 30 });
    expect(await told()).toEqual({ enabled: true });
    await save('profile.face_check', stored.value);
    expect(await told()).toEqual({ enabled: false });
  });

  it('saves how news goes without FCM and how crash reports are taken, within their bounds, and the app config carries both', async () => {
    const config = async () => configSchema.parse((await call(h, '/v1/config?store=bazaar&locale=en')).json());
    const news = await item('news.settings');
    expect(news).toMatchObject({ value: { enabled: true, check_minutes: 15, live: true }, write: 'config.write' });
    for (const minutes of [14, 721]) {
      expect(fieldOf(await put(superadmin, 'news.settings', { enabled: true, check_minutes: minutes, live: true }, news.version)), String(minutes)).toMatchObject({ pointer: '/value/check_minutes', code: 'out_of_range' });
    }
    expect((await put(support, 'news.settings', { enabled: false, check_minutes: 15, live: true }, news.version)).statusCode).toBe(403);
    const slower = { enabled: true, check_minutes: 60, live: false };
    expect((await put(adminRole, 'news.settings', slower, news.version)).statusCode).toBe(200);
    expect((await lastAudit(db, { action: 'config.update', targetType: 6 }))?.detail).toMatchObject({ key: 'news.settings', after: slower });
    await save('news.settings', { ...slower, check_minutes: 30 });
    expect((await config()).news).toEqual({ enabled: true, checkMinutes: 30, live: false });
    await save('news.settings', news.value);

    const crash = await item('crash.reports');
    expect(crash).toMatchObject({ value: { enabled: true, per_day: 5, keep_days: 90 }, write: 'config.write' });
    expect(fieldOf(await put(superadmin, 'crash.reports', { enabled: true, per_day: 51, keep_days: 90 }, crash.version))).toMatchObject({ pointer: '/value/per_day', code: 'out_of_range' });
    expect(fieldOf(await put(superadmin, 'crash.reports', { enabled: true, per_day: 5, keep_days: 6 }, crash.version))).toMatchObject({ pointer: '/value/keep_days', code: 'out_of_range' });
    expect((await put(support, 'crash.reports', { enabled: false, per_day: 5, keep_days: 90 }, crash.version)).statusCode).toBe(403);
    await save('crash.reports', { enabled: false, per_day: 3, keep_days: 30 });
    // How long they are kept is the server's own business.
    expect((await config()).crashReports).toEqual({ enabled: false, perDay: 3 });
    await save('crash.reports', crash.value);
  });

  it('saves the quick-pass threshold from 0 (off) to 5000 ms, absent until then (1500 served), and the app config carries it', async () => {
    const stored = await item('deck.quick_pass_ms');
    expect(stored.value).toBeNull();
    expect(stored.write).toBe('config.write');
    expect(h.app.cfg.get().app['deck.quick_pass_ms']).toBe(1_500);
    for (const ms of [-1, 5_001]) {
      expect(fieldOf(await put(superadmin, 'deck.quick_pass_ms', ms, stored.version)), String(ms)).toMatchObject({ pointer: '/value', code: 'out_of_range' });
    }
    expect(fieldOf(await put(superadmin, 'deck.quick_pass_ms', 12.5, stored.version))).toMatchObject({ pointer: '/value', code: 'invalid' });
    expect((await put(support, 'deck.quick_pass_ms', 800, stored.version)).statusCode).toBe(403);
    const res = await put(adminRole, 'deck.quick_pass_ms', 800, stored.version);
    expect(res.statusCode, res.body).toBe(200);
    expect((await lastAudit(db, { action: 'config.update', targetType: 6 }))?.detail).toMatchObject({ key: 'deck.quick_pass_ms', before: null, after: 800 });
    await save('deck.quick_pass_ms', 0);
    expect(configSchema.parse((await call(h, '/v1/config?store=bazaar&locale=en')).json()).limits.quickPassMs).toBe(0);
    await save('deck.quick_pass_ms', 1_500);
    expect(configSchema.parse((await call(h, '/v1/config?store=bazaar&locale=en')).json()).limits.quickPassMs).toBe(1_500);
  });

  it('never routes to the test SMS provider in production', () => {
    const routing = { routes: [{ prefix: '+98', providers: ['kavenegar', 'fake'] as const }], default: ['fake'] as const };
    expect(() => checkConfigRules('auth.sms_routing', null, { routes: [{ prefix: '+98', providers: [...routing.routes[0]!.providers] }], default: [] }, { production: true })).toThrow(HttpProblem);
    try {
      checkConfigRules('auth.sms_routing', null, { routes: [], default: [...routing.default] }, { production: true });
      expect.unreachable();
    } catch (error) {
      expect((error as HttpProblem).init?.errors?.[0]).toMatchObject({ pointer: '/value/default/0', code: 'fake_provider' });
    }
    expect(() => checkConfigRules('auth.sms_routing', null, { routes: [], default: ['fake'] }, { production: false })).not.toThrow();
    expect(settingsVersion({ b: 1, a: [1, { d: 2, c: 3 }] })).toBe(settingsVersion({ a: [1, { c: 3, d: 2 }], b: 1 }));
    expect(settingsVersion(undefined)).not.toBe(settingsVersion({}));
  });

  it('applies at once: maintenance answers 503 but deletion, the refresh and logout still answer; a higher minimum answers 426', async () => {
    const person = await seedUser(h, { name: 'Maintained' });
    await save('app.maintenance', { enabled: true, message: { en: 'Back soon' } });
    const me = await call(h, '/v1/me', { token: person.token });
    expect(me.statusCode).toBe(503);
    expect(me.json()).toMatchObject({ code: 'maintenance', message: 'Back soon' });
    expect((await call(h, '/v1/config?store=bazaar&locale=en')).statusCode).toBe(200);
    expect((await call(h, '/v1/me/deletion/preflight', { token: person.token })).statusCode).not.toBe(503);
    expect((await call(h, '/v1/auth/refresh', { method: 'POST', body: { refreshToken: 'not-a-token-at-all-0000000000000000000000000' } })).statusCode).not.toBe(503);
    const leaving = await seedUser(h, { name: 'Leaving' });
    expect((await call(h, '/v1/auth/logout', { method: 'POST', token: leaving.token, body: {} })).statusCode).not.toBe(503);
    await save('app.maintenance', { enabled: false, message: {} });
    expect((await call(h, '/v1/me', { token: person.token })).statusCode).toBe(200);
    await save('app.min_version', { cafe_bazaar: { required: 500, recommended: 500 }, google_play: { required: 0, recommended: 0 } });
    const old = await call(h, '/v1/me', { token: person.token, client: 'bazaar/120' });
    expect(old.statusCode).toBe(426);
    expect((await call(h, '/v1/me', { token: person.token, client: 'play/120' })).statusCode).toBe(200);
    expect((await call(h, '/v1/me/deletion/preflight', { token: person.token, client: 'bazaar/120' })).statusCode).not.toBe(426);
    await save('app.min_version', { cafe_bazaar: { required: 0, recommended: 0 }, google_play: { required: 0, recommended: 0 } });
  });

  it('takes the per-person limits from the panel: reports, message sends and swipes', async () => {
    const rates = (await item('limits.rates')).value as Record<string, number>;
    // Reports: 12 a day instead of the shipped 10.
    await save('limits.rates', { ...rates, reports_per_day: 12 });
    const reporter = await seedUser(h, { name: 'Reporter' });
    const target = await seedUser(h, { name: 'Target' });
    const report = () => call(h, '/v1/reports', { method: 'POST', token: reporter.token, body: { target: target.publicUid, context: 'profile', reason: 'scam' } });
    for (let i = 0; i < 12; i += 1) expect((await report()).statusCode, `report ${i + 1}`).toBe(202);
    expect((await report()).statusCode).toBe(429);
    // Messages: 5 per conversation in 10 s.
    await save('limits.rates', { ...rates, messages_per_conversation: 5 });
    const ava = await seedUser(h, { name: 'Ava' });
    const ben = await seedUser(h, { name: 'Ben' });
    const match = await matchOf(h, ava.id, ben.id);
    const send = (n: number) => call(h, `/v1/conversations/${match.id}/messages`, { method: 'POST', token: ava.token, body: { clientId: randomUUID(), kind: 'text', body: `m${n}` } });
    for (let i = 0; i < 5; i += 1) expect((await send(i)).statusCode, `message ${i + 1}`).toBe(201);
    expect((await send(5)).statusCode).toBe(429);
    // Swipes: 60 an hour; a batch past the cap is refused whole.
    await save('limits.rates', { ...rates, swipes_per_hour: 60 });
    const swiper = await seedUser(h, { name: 'Swiper' });
    const passes = (n: number) => Array.from({ length: n }, () => ({ target: h.app.publicIds.user.encode(h.app.ids.nextId()), action: 'pass' }));
    const swipe = (batch: { target: string; action: string }[]) => call(h, '/v1/swipes', { method: 'POST', token: swiper.token, body: { swipes: batch } });
    for (let i = 0; i < 3; i += 1) expect((await swipe(passes(20))).statusCode, `batch ${i + 1}`).toBe(200);
    const over = await swipe(passes(1));
    expect(over.statusCode).toBe(429);
    expect(over.json()).toMatchObject({ code: 'rate_limited' });
    await save('limits.rates', rates);
  });

  it('closes sign-up in a country: the location step and the sign-up finish refuse it, people already in are not held back', async () => {
    await save('signup.countries', { default: { allowed: true }, countries: [{ code: 'IR', allowed: false, unit: 'km', language: 'fa' }] });
    const signingUp = await seedUser(h, { status: 1, country: null });
    const place = (token: string) => call(h, '/v1/me/location', { method: 'PUT', token, body: { source: 'gps', lat: 35.7, lng: 51.4 } });
    const refused = await place(signingUp.token);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ code: 'country_not_supported' });
    expect(statements(refused)).toBeLessThanOrEqual(2);
    const active = await seedUser(h, { name: 'Already in' });
    expect((await place(active.token)).statusCode).toBe(200);
    // A country listed as open, and every other one by default.
    await save('signup.countries', { default: { allowed: false }, countries: [{ code: 'IR', allowed: true, unit: 'km', language: 'fa' }] });
    expect((await place(signingUp.token)).statusCode).toBe(200);
    await save('signup.countries', { default: { allowed: true }, countries: [] });
  });

  it('shows distances in the unit of the account\'s country (GET /v1/me), kilometres where it is not listed', async () => {
    const home = await seedUser(h, { name: 'Unit at home' });
    const away = await seedUser(h, { name: 'Unit away', country: 'TR' });
    const me = (token: string) => call(h, '/v1/me', { token });
    const unitOf = async (token: string) => {
      const res = await me(token);
      expect(res.statusCode, res.body).toBe(200);
      return res.json<{ distanceUnit?: string }>().distanceUnit;
    };
    expect(await unitOf(home.token)).toBe('km');
    const etag = (await me(home.token)).headers.etag;
    await save('signup.countries', { default: { allowed: true }, countries: [{ code: 'IR', allowed: true, unit: 'mi', language: null }] });
    expect(await unitOf(home.token)).toBe('mi');
    expect(await unitOf(away.token)).toBe('km');
    // The answer a phone holds is not taken as current: the ETag follows the settings, and a warm read stays free.
    const warm = await me(home.token);
    expect(warm.headers.etag).not.toBe(etag);
    expect(statements(warm)).toBe(0);
    expect((await call(h, '/v1/me', { token: home.token, headers: { 'if-none-match': String(etag) } })).statusCode).toBe(200);
    await save('signup.countries', { default: { allowed: true }, countries: [] });
    expect(await unitOf(home.token)).toBe('km');
  });

  it('asks for the second factor on the superadmin-only writes while one is required', async () => {
    const guard = h.app.requireMfa;
    const request = (mfa: boolean | undefined) => ({ principal: { kind: 'admin', subject: '1', sessionId: '1', roles: ['superadmin'], mfa } }) as unknown as FastifyRequest;
    const reply = {} as FastifyReply;
    await expect(guard(request(false), reply)).rejects.toMatchObject({ code: 'forbidden', init: { extensions: { reason: 'mfa_required' } } });
    await expect(guard(request(true), reply)).resolves.toBeUndefined();
    h.app.adminAuth.totpRequired = false;
    try {
      await expect(guard(request(false), reply)).resolves.toBeUndefined();
    } finally {
      h.app.adminAuth.totpRequired = true;
    }
    expect(h.app.routesRequiringMfa().sort()).toEqual(
      [
        'GET /v1/admin/providers',
        'PUT /v1/admin/providers/:kind',
        'DELETE /v1/admin/providers/:kind',
        'GET /v1/admin/providers/cdn',
        'PUT /v1/admin/providers/cdn',
        'POST /v1/admin/providers/cdn/check',
        'GET /v1/admin/providers/media',
        'POST /v1/admin/providers/media/backup',
        'PUT /v1/admin/providers/media/:vendor',
        'POST /v1/admin/providers/media/:vendor/check',
        'POST /v1/admin/providers/media/:vendor/state',
        'GET /v1/admin/providers/rtc',
        'PUT /v1/admin/providers/rtc',
        // app: the storage pool (owner role only as well)
        'GET /v1/admin/storage',
        'POST /v1/admin/storage/members',
        'PUT /v1/admin/storage/members/:id',
        'POST /v1/admin/storage/members/:id/test',
        'PUT /v1/admin/storage/members/:id/state',
        'PUT /v1/admin/storage/members/:id/backups',
        'POST /v1/admin/storage/members/:id/resync',
        'POST /v1/admin/storage/members/:id/remove',
        'POST /v1/admin/storage/members/:id/mark',
        // system: the role editor and the jobs page's actions
        'PUT /v1/admin/roles/:key/permissions',
        'POST /v1/admin/system/dead-letters/delete',
        'POST /v1/admin/system/jobs/retry',
        'POST /v1/admin/system/jobs/remove',
        'POST /v1/admin/system/tasks/run',
        'POST /v1/admin/system/alerts/mute',
        'POST /v1/admin/system/alerts/test',
        'PUT /v1/admin/system/crashes/:id/solved',
        // users: the same action on many people at once
        'POST /v1/admin/users/bulk/warn',
        'POST /v1/admin/users/bulk/suspend',
        'POST /v1/admin/users/bulk/ban',
        'POST /v1/admin/users/bulk/shadowban',
        'POST /v1/admin/users/bulk/revoke-sessions',
        'POST /v1/admin/users/bulk/gift',
        'POST /v1/admin/gifts',
        // app: the review numbers
        'POST /v1/admin/review-accounts',
        'DELETE /v1/admin/review-accounts/:id',
        // content: the starter fields and prompts
        'POST /v1/admin/fields/starter',
        // moderation: the starter terms
        'POST /v1/admin/terms/starter',
      ].sort(),
    );
  });
});

describe.skipIf(!hasInfrastructure)('admin: app settings with the second factor off (a test stack)', () => {
  let db: TestDatabase;
  let h: AdminHarness;

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db, { ADMIN_TOTP_REQUIRED: 'false' });
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  it('lets a password-only superadmin session write the legal values and providers', async () => {
    const account = await seedAdmin(h, { roles: ['superadmin'] });
    const login = await admin(h, '/v1/admin/auth/login', { email: account.email, password: account.password });
    expect(login.statusCode, login.body).toBe(200);
    const token = login.json<{ session: { accessToken: string } }>().session.accessToken;
    const legal = (await admin(h, '/v1/admin/config?keys=legal.versions', undefined, { token })).json<{ items: AdminConfigItem[] }>().items[0]!;
    const res = await admin(h, '/v1/admin/config/legal.versions', { value: legal.value, baseVersion: legal.version }, { token, method: 'PUT' });
    expect(res.statusCode, res.body).toBe(200);
    expect((await admin(h, '/v1/admin/providers', undefined, { token })).statusCode).toBe(200);
  });
});

describe('admin: app setting bounds', () => {
  const issueOf = (key: Parameters<typeof parseConfigValue>[0], value: unknown) => {
    try {
      parseConfigValue(key, value);
      return null;
    } catch (error) {
      if (!(error instanceof HttpProblem)) throw error;
      return (error.toProblem('r').errors ?? [])[0] ?? null;
    }
  };

  it('answers out_of_range at the field before the stored schema, wherever the schema has a range of its own', () => {
    // Stored schema 1..90, the panel's bounds 1..90: both edges outside answer the panel's code.
    expect(issueOf('retention.unmatched_messages_days', 0)).toMatchObject({ pointer: '/value', code: 'out_of_range' });
    expect(issueOf('retention.unmatched_messages_days', 91)).toMatchObject({ pointer: '/value', code: 'out_of_range' });
    expect(issueOf('retention.unmatched_messages_days', 90)).toBeNull();
    // Positive integers in the stored schemas.
    expect(issueOf('retention.message_requests_days', 0)).toMatchObject({ pointer: '/value', code: 'out_of_range' });
    expect(issueOf('retention.unsent_body_hours', 0)).toMatchObject({ pointer: '/value', code: 'out_of_range' });
    expect(issueOf('retention.report_evidence_days', 0)).toMatchObject({ pointer: '/value', code: 'out_of_range' });
    expect(issueOf('retention.deleted_account_days', 0)).toMatchObject({ pointer: '/value', code: 'out_of_range' });
    expect(issueOf('legal.versions', { terms: 0, privacy: 1, guidelines: 1 })).toMatchObject({ pointer: '/value/terms', code: 'out_of_range' });
    expect(issueOf('legal.versions', { terms: 1, privacy: 1, guidelines: 1_001 })).toMatchObject({ pointer: '/value/guidelines', code: 'out_of_range' });
    expect(issueOf('limits.rates', { swipes_per_hour: 600, messages_per_minute: 60, messages_per_conversation: 0, reports_per_day: 10 })).toMatchObject({
      pointer: '/value/messages_per_conversation',
      code: 'out_of_range',
    });
    expect(issueOf('app.min_version', { cafe_bazaar: { required: 0, recommended: 0 }, google_play: { required: 0, recommended: -1 } })).toMatchObject({
      pointer: '/value/google_play/recommended',
      code: 'out_of_range',
    });
    // Stored schema 6..72 hours, the panel's the same.
    expect(issueOf('chat.nudge', { enabled: true, afterHours: 5 })).toMatchObject({ pointer: '/value/afterHours', code: 'out_of_range' });
    expect(issueOf('chat.nudge', { enabled: true, afterHours: 73 })).toMatchObject({ pointer: '/value/afterHours', code: 'out_of_range' });
    expect(issueOf('chat.nudge', { enabled: false, afterHours: 6 })).toBeNull();
    expect(issueOf('chat.nudge', { enabled: true, afterHours: 72 })).toBeNull();
    // Stored schema 1..30 days, the panel's the same.
    expect(issueOf('profile.face_check', { enabled: true, keep_days: 0, super_like: true })).toMatchObject({ pointer: '/value/keep_days', code: 'out_of_range' });
    expect(issueOf('profile.face_check', { enabled: true, keep_days: 31, super_like: true })).toMatchObject({ pointer: '/value/keep_days', code: 'out_of_range' });
    expect(issueOf('profile.face_check', { enabled: false, keep_days: 30, super_like: false })).toBeNull();
  });

  it('leaves what is not a number in range to the schema', () => {
    expect(issueOf('retention.unmatched_messages_days', 1.5)).toMatchObject({ pointer: '/value', code: 'invalid' });
    expect(issueOf('retention.unmatched_messages_days', '30')).toMatchObject({ pointer: '/value', code: 'invalid' });
    expect(issueOf('legal.versions', { terms: 1, privacy: 1 })).toMatchObject({ pointer: '/value/guidelines', code: 'invalid' });
    expect(issueOf('legal.versions', 'x')).toMatchObject({ pointer: '/value', code: 'invalid' });
    expect(issueOf('app.min_version', { cafe_bazaar: { required: 10, recommended: 5 }, google_play: { required: 0, recommended: 0 } })).toMatchObject({
      pointer: '/value/cafe_bazaar/recommended',
      code: 'below_required',
    });
    expect(issueOf('app.maintenance', { enabled: true, message: {} })).toBeNull();
  });
});
