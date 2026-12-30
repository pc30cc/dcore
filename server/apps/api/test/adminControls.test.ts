import { adminControlListSchema, adminControlsResultSchema, configSchema, controlIds, controlOf, ownValue, type AdminControl, type ControlId, type ControlValue, type OrderValue } from '@app/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { stableJson } from '../src/admin/configRules.js';
import { migratedDatabase, row, statements, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The control centre (`/v1/admin/controls`): every control with what the
 * phones follow, one write for all that changed (all of it or none), the way
 * back to the app's own, the parts of older settings kept in those settings,
 * and what `GET /v1/config` then says.
 */
describe.skipIf(!hasInfrastructure)('admin: the control centre', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  let superadmin: AdminSession;
  let support: AdminSession;

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db);
    superadmin = await adminAs(h, 'superadmin');
    support = await adminAs(h, 'support');
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  type Changes = Partial<Record<ControlId, ControlValue | null>>;
  const read = async (session = superadmin) => admin(h, '/v1/admin/controls', undefined, { token: session.accessToken });
  const all = async (): Promise<Record<ControlId, AdminControl>> => {
    const items = adminControlListSchema.parse((await read()).json()).items;
    return Object.fromEntries(items.map((item) => [item.id, item])) as Record<ControlId, AdminControl>;
  };
  const put = async (changes: Changes, versions?: Record<ControlId, AdminControl>, session = superadmin) => {
    const now = versions ?? (await all());
    const body = { changes: Object.entries(changes).map(([id, value]) => ({ id, value, baseVersion: now[id as ControlId].version })) };
    return admin(h, '/v1/admin/controls', body, { token: session.accessToken, method: 'PUT' });
  };
  const config = async () => {
    const res = await h.app.inject({ url: '/v1/config?store=bazaar&locale=fa', headers: { 'x-client': 'bazaar/1' } });
    expect(res.statusCode, res.body).toBe(200);
    return configSchema.parse(res.json());
  };
  /** Until this process serves a configuration that says so. */
  const served = async (says: (document: Awaited<ReturnType<typeof config>>) => unknown, wanted: unknown) => {
    for (let i = 0; i < 300; i += 1) {
      if (stableJson(says(await config())) === stableJson(wanted)) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`the configuration never said ${stableJson(wanted)}, but ${stableJson(says(await config()))}`);
  };
  const audits = async () => (await row<{ n: number }>(db, `SELECT count(*)::int AS n FROM audit_log WHERE action = 'config.update'`)).n;
  const stored = async (key: string) => (await row<{ value: unknown }>(db, `SELECT (SELECT value FROM app_config WHERE key = '${key}') AS value`)).value;

  afterEach(async () => {
    const changed = Object.values(await all()).filter((item) => item.changed);
    if (changed.length > 0) await put(Object.fromEntries(changed.map((item) => [item.id, null])));
  });

  it('reads every control in one statement, each as the app has it until somebody changes it', async () => {
    const res = await read();
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(1);
    const items = await all();
    // What is nothing but a brake has a page and routes of its own (adminBrakes.test.ts).
    const listed = controlIds.filter((id) => controlOf(id).screen !== 'brakes');
    expect(Object.keys(items)).toEqual(listed);
    for (const id of listed) expect(items[id].changed, id).toBe(false);
    expect(items['tabs.order']).toMatchObject({ value: ownValue('tabs.order'), write: 'config.write', updatedAt: null, updatedBy: null });
    expect(items['poem.daily'].write).toBe('content.write');
    expect((await read(support)).statusCode).toBe(403);
    expect((await put({ 'tabs.first': 'discover' }, items, support)).statusCode).toBe(403);
  });

  it('saves all that was changed at once, with who and when, and the phones’ configuration says it', async () => {
    const before = await audits();
    const tabs: OrderValue = { order: ['discover', 'home', 'chats', 'likes', 'settings'], off: ['likes'] };
    const res = await put({ 'tabs.order': tabs, 'tabs.first': 'discover', 'calls.video': false });
    expect(res.statusCode, res.body).toBe(200);
    // The controls' lock, the rows, the values, the audit rows, the end of a call that is closed now, and the answer.
    expect(statements(res)).toBeLessThanOrEqual(6);
    // Both parts of the calls' setting are answered: they share its version.
    const { items: answered, change } = adminControlsResultSchema.parse(res.json());
    expect(answered.map((item) => item.id).sort()).toEqual(['calls.video', 'calls.voice', 'tabs.first', 'tabs.order']);
    const now = await all();
    expect(now['tabs.order']).toMatchObject({ value: tabs, changed: true, updatedBy: { id: String(superadmin.account.id) } });
    expect(now['tabs.order'].updatedAt).not.toBeNull();
    expect(now['calls.voice']).toMatchObject({ value: true, changed: false, version: now['calls.video'].version });
    // One line in the history for each row that moved.
    expect(await audits()).toBe(before + 3);
    const line = await row<{ detail: unknown }>(db, `SELECT detail FROM audit_log WHERE action = 'config.update' AND detail->>'key' = 'control.tabs.order' ORDER BY id DESC LIMIT 1`);
    // They belong together: the history shows them as the one publish they were.
    expect(line.detail).toEqual({ key: 'control.tabs.order', before: null, after: tabs, batch: change });
    const together = await row<{ n: number }>(db, `SELECT count(*)::int AS n FROM audit_log WHERE action = 'config.update' AND detail->>'batch' = '${change}'`);
    expect(together.n).toBe(3);

    await served((c) => c.controls['tabs.order'], tabs);
    const document = await config();
    expect(document.controls['tabs.first']).toBe('discover');
    expect(document.calls).toEqual({ audio: true, video: false });
    expect(document.controls).not.toHaveProperty(['calls.video']);
    expect(document.controls['home.parts']).toEqual(ownValue('home.parts'));
  });

  it('puts a control back to the app’s own: its row goes, and what older settings held stays with them', async () => {
    await put({ 'tabs.first': 'chats', 'poem.daily': false, 'poem.couplet': false });
    expect(await stored('control.tabs.first')).toBe('chats');
    expect(await stored('app.poems')).toEqual({ daily: false, couplet: false });
    const res = await put({ 'tabs.first': null, 'poem.daily': null });
    expect(res.statusCode, res.body).toBe(200);
    expect(await stored('control.tabs.first')).toBeNull();
    expect(await stored('app.poems')).toEqual({ daily: true, couplet: false });
    await served((c) => [c.controls['tabs.first'], c.poems], ['home', { daily: true, couplet: false }]);
  });

  it('keeps nothing of a write whose page is out of date', async () => {
    const old = await all();
    expect((await put({ 'tabs.first': 'discover' }, old)).statusCode).toBe(200);
    const late = await put({ 'tabs.first': 'likes', 'calls.voice': false }, old);
    expect(late.statusCode).toBe(409);
    expect(late.json()).toMatchObject({ code: 'conflict', reason: 'settings_changed' });
    const now = await all();
    expect(now['tabs.first'].value).toBe('discover');
    expect(now['calls.voice'].value).toBe(true);
  });

  it('writes nothing for what was so already, and names what cannot be', async () => {
    const before = await audits();
    expect((await put({ 'tabs.first': null, 'calls.video': true })).statusCode).toBe(200);
    expect(await audits()).toBe(before);

    const field = (res: { json: () => unknown }) => (res.json() as { errors?: { pointer: string; code: string }[] }).errors?.[0];
    const kept = await put({ 'tabs.first': 'chats', 'tabs.order': { order: ['home', 'discover', 'likes', 'chats', 'settings'], off: ['chats'] } });
    expect(kept.statusCode).toBe(422);
    expect(field(kept)).toMatchObject({ pointer: '/changes/1/value', code: 'invalid' });
    const hours = await put({ 'chat.nudge_hours': 100 });
    expect(hours.statusCode).toBe(422);
    expect(field(hours)).toMatchObject({ pointer: '/changes/0/value', code: 'out_of_range' });
    const { version } = (await all())['tabs.first'];
    const twice = { id: 'tabs.first', value: 'likes', baseVersion: version };
    expect((await admin(h, '/v1/admin/controls', { changes: [twice, twice] }, { token: superadmin.accessToken, method: 'PUT' })).statusCode).toBe(422);
    expect((await admin(h, '/v1/admin/controls', { changes: [{ ...twice, id: 'tabs.colour' }] }, { token: superadmin.accessToken, method: 'PUT' })).statusCode).toBeGreaterThanOrEqual(400);
    expect(await audits()).toBe(before);
  });

  it('lets a switch go back by itself at a time that is named with it, and no other control', async () => {
    const versions = await all();
    const { version } = versions['chat.nudge'];
    const write = (change: Record<string, unknown>, note?: string) =>
      admin(h, '/v1/admin/controls', { changes: [change], ...(note !== undefined && { note }) }, { token: superadmin.accessToken, method: 'PUT' });
    const until = new Date(Date.now() + 3_600_000).toISOString();
    const field = (res: { json: () => unknown }) => (res.json() as { errors?: { pointer: string; code: string }[] }).errors?.[0];
    // In the past, on the app's own value, or on what is no switch: refused at its place.
    expect(field(await write({ id: 'chat.nudge', value: false, baseVersion: version, until: new Date(Date.now() - 1_000).toISOString() }))).toMatchObject({ pointer: '/changes/0/until', code: 'ends_in_past' });
    expect(field(await write({ id: 'chat.nudge', value: null, baseVersion: version, until }))).toMatchObject({ pointer: '/changes/0/until', code: 'invalid' });
    expect(field(await write({ id: 'chat.nudge_hours', value: 30, baseVersion: versions['chat.nudge_hours'].version, until }))).toMatchObject({ pointer: '/changes/0/until', code: 'invalid' });

    const res = await write({ id: 'chat.nudge', value: false, baseVersion: version, until }, '  Quiet for an hour  ');
    expect(res.statusCode, res.body).toBe(200);
    expect((await all())['chat.nudge']).toMatchObject({ value: false, changed: true, until: new Date(until).toISOString() });
    const line = await row<{ detail: Record<string, unknown> }>(db, `SELECT detail FROM audit_log WHERE action = 'config.update' ORDER BY id DESC LIMIT 1`);
    expect(line.detail).toMatchObject({ key: 'chat.nudge', note: 'Quiet for an hour', ends: { 'chat.nudge': { after: new Date(until).toISOString() } } });

    // Saved again without a time it stands, until somebody changes it.
    const now = await all();
    expect((await write({ id: 'chat.nudge', value: false, baseVersion: now['chat.nudge'].version })).statusCode).toBe(200);
    expect((await all())['chat.nudge']).not.toHaveProperty('until');
    expect(await stored('until.chat.nudge')).toBeNull();

    // Over: the page shows the app's own, and saving from there is no conflict.
    await write({ id: 'chat.nudge', value: false, baseVersion: (await all())['chat.nudge'].version, until });
    await db.sql.query(`UPDATE app_config SET value = jsonb_set(value, '{until}', to_jsonb(now() - interval '1 second')) WHERE key = 'until.chat.nudge'`);
    const over = await all();
    expect(over['chat.nudge']).toMatchObject({ value: true, changed: false });
    expect((await write({ id: 'chat.nudge', value: false, baseVersion: over['chat.nudge'].version })).statusCode).toBe(200);
    expect((await all())['chat.nudge']).toMatchObject({ value: false, changed: true });
  });

  it('serves the configuration whatever a stored control says', async () => {
    await row(db, `INSERT INTO app_config (key, value) VALUES ('control.tabs.first', '"moon"'), ('control.of.tomorrow', '7') RETURNING key`);
    // Any save makes the processes read the rows again.
    await put({ 'calls.voice': false });
    await served((c) => c.calls, { audio: false, video: true });
    const document = await config();
    expect(document.controls['tabs.first']).toBe('home');
    expect(document.controls).not.toHaveProperty(['of.tomorrow']);
    expect((await all())['tabs.first']).toMatchObject({ value: 'home', changed: false });
    // The panel saves over it as over any other.
    expect((await put({ 'tabs.first': 'likes' })).statusCode).toBe(200);
    await row(db, `DELETE FROM app_config WHERE key = 'control.of.tomorrow' RETURNING key`);
  });
});
