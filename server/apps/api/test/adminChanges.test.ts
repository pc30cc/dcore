import {
  CONTROL_CHANGES_MAX,
  adminBrakesResultSchema,
  adminChangePageSchema,
  adminChangeUndoResultSchema,
  adminControlListSchema,
  adminControlsResultSchema,
  controlIds,
  controlKey,
  controlOf,
  ownValue,
  type AdminChange,
  type AdminControl,
  type BrakeId,
  type ControlId,
  type ControlValue,
} from '@app/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { json, migratedDatabase, row, rows, statements, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The history of the control centre (`/v1/admin/changes`) and the way back:
 * a publish is one line whatever it moved, a part goes back only while
 * nobody changed it since, what lies beside it stays, and taking back is a
 * publish itself.
 */
describe.skipIf(!hasInfrastructure)('admin: the history of changes and the way back', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  let owner: AdminSession;
  let second: AdminSession;
  let support: AdminSession;

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db);
    owner = await adminAs(h, 'superadmin');
    second = await adminAs(h, 'admin');
    support = await adminAs(h, 'support');
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  const all = async (): Promise<Record<ControlId, AdminControl>> => {
    const res = await admin(h, '/v1/admin/controls', undefined, { token: owner.accessToken });
    return Object.fromEntries(adminControlListSchema.parse(res.json()).items.map((item) => [item.id, item])) as Record<ControlId, AdminControl>;
  };
  /** Publishes, and answers the change's id. */
  const publish = async (changes: Partial<Record<ControlId, ControlValue | null>>, options: { note?: string; by?: AdminSession; until?: string } = {}): Promise<string> => {
    const now = await all();
    const body = {
      changes: Object.entries(changes).map(([id, value]) => ({ id, value, baseVersion: now[id as ControlId].version, ...(options.until && { until: options.until }) })),
      ...(options.note && { note: options.note }),
    };
    const res = await admin(h, '/v1/admin/controls', body, { token: (options.by ?? owner).accessToken, method: 'PUT' });
    expect(res.statusCode, res.body).toBe(200);
    return adminControlsResultSchema.parse(res.json()).change!;
  };
  const brakes = async (what: 'close' | 'open', ids: BrakeId[], by = owner): Promise<string> => {
    const res = await admin(h, `/v1/admin/brakes/${what}`, { ids, ...(what === 'close' && { for: 'hour' }) }, { token: by.accessToken });
    expect(res.statusCode, res.body).toBe(200);
    return adminBrakesResultSchema.parse(res.json()).change!;
  };
  const page = async (query = '', by = owner) => {
    const res = await admin(h, `/v1/admin/changes${query}`, undefined, { token: by.accessToken });
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(1);
    return adminChangePageSchema.parse(res.json());
  };
  const one = async (id: string): Promise<AdminChange> => {
    const found = (await page('?limit=50')).items.find((item) => item.id === id);
    expect(found, id).toBeDefined();
    return found!;
  };
  const undo = (id: string, ids: readonly ControlId[], by = owner) => admin(h, `/v1/admin/changes/${id}/undo`, { ids }, { token: by.accessToken });
  const undone = async (id: string, ids: readonly ControlId[], by = owner): Promise<AdminChange> => {
    const res = await undo(id, ids, by);
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBeLessThanOrEqual(9);
    return adminChangeUndoResultSchema.parse(res.json()).change;
  };
  const stored = async (key: string) => (await row<{ value: unknown }>(db, `SELECT (SELECT value FROM app_config WHERE key = '${key}') AS value`)).value;
  const value = async (id: ControlId) => (await all())[id].value;
  const nameOf = async (session: AdminSession) => (await row<{ name: string }>(db, `SELECT display_name AS name FROM admin_users WHERE id = ${session.account.id}`)).name;

  it('shows a publish as one line: who, when, its name, and each control before and after', async () => {
    const id = await publish({ 'tabs.first': 'discover', 'calls.video': false, 'poem.daily': false }, { note: 'Before the holidays' });
    const change = await one(id);
    expect(change).toMatchObject({ kind: 'controls', admin: { id: String(owner.account.id) }, note: 'Before the holidays' });
    expect(Math.abs(Date.parse(change.at) - Date.now())).toBeLessThan(10_000);
    expect(change).not.toHaveProperty('undoes');
    // In the control centre's own order, each with the right it needs.
    expect(change.parts.map((part) => part.id)).toEqual(controlIds.filter((candidate) => ['tabs.first', 'calls.video', 'poem.daily'].includes(candidate)));
    expect(change.parts.find((part) => part.id === 'tabs.first')).toEqual({ id: 'tabs.first', before: 'home', after: 'discover', back: 'yes', write: 'config.write' });
    expect(change.parts.find((part) => part.id === 'poem.daily')).toMatchObject({ before: true, after: false, back: 'yes', write: 'content.write' });
    expect((await admin(h, '/v1/admin/changes', undefined, { token: support.accessToken })).statusCode).toBe(403);
    await undone(id, ['tabs.first', 'calls.video', 'poem.daily']);
  });

  it('takes one part back and leaves its neighbour in the same setting alone', async () => {
    const id = await publish({ 'calls.voice': false, 'calls.video': false });
    expect(await stored('calls.enabled')).toEqual({ audio: false, video: false });
    const back = await undone(id, ['calls.voice'], second);
    expect(await stored('calls.enabled')).toEqual({ audio: true, video: false });
    expect(back).toMatchObject({ undoes: id, admin: { id: String(second.account.id) }, parts: [{ id: 'calls.voice', before: false, after: true, back: 'yes' }] });
    // The line it came from says what is left of it.
    expect((await one(id)).parts.map((part) => [part.id, part.back])).toEqual([
      ['calls.voice', 'same'],
      ['calls.video', 'yes'],
    ]);
    // Taking the way back back.
    const again = await undone(back.id, ['calls.voice']);
    expect(again).toMatchObject({ undoes: back.id, parts: [{ before: true, after: false }] });
    expect(await stored('calls.enabled')).toEqual({ audio: false, video: false });
    await undone(again.id, ['calls.voice']);
    await undone(id, ['calls.video']);
    expect(await stored('calls.enabled')).toEqual({ audio: true, video: true });
  });

  it('refuses a part somebody changed since, and says who and when', async () => {
    const other = 'poem.couplet';
    const id = await publish({ 'tabs.first': 'likes', [other]: false });
    await publish({ 'tabs.first': 'chats' }, { by: second });
    expect((await one(id)).parts.find((part) => part.id === 'tabs.first')!.back).toBe('changed');
    const lines = async () => (await row<{ n: number }>(db, `SELECT count(*)::int AS n FROM audit_log`)).n;
    const before = await lines();
    // All or none: the part that could go back stays as well.
    const res = await undo(id, [other, 'tabs.first']);
    expect(res.statusCode, res.body).toBe(409);
    const problem = res.json<{ reason: string; changed: { control: string; admin: string; at: string } }>();
    expect(problem).toMatchObject({ reason: 'changed_since', changed: { control: 'tabs.first', admin: await nameOf(second) } });
    expect(Math.abs(Date.parse(problem.changed.at) - Date.now())).toBeLessThan(10_000);
    expect(await value('tabs.first')).toBe('chats');
    expect((await one(id)).parts.find((part) => part.id === other)!.back).toBe('yes');
    expect(await lines()).toBe(before);
    await undone(id, [other]);
    await publish({ 'tabs.first': null });
  });

  it('takes back only the last change of a control, also where a later one led to the same value', async () => {
    const id = await publish({ 'tabs.first': 'likes', 'poem.couplet': false });
    await publish({ 'tabs.first': 'chats' });
    const last = await publish({ 'tabs.first': 'likes' }, { by: second });
    expect(await value('tabs.first')).toBe('likes');
    expect(Object.fromEntries((await one(id)).parts.map((part) => [part.id, part.back]))).toEqual({ 'tabs.first': 'changed', 'poem.couplet': 'yes' });
    const res = await undo(id, ['tabs.first']);
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json()).toMatchObject({ reason: 'changed_since', changed: { control: 'tabs.first', admin: await nameOf(second) } });
    await undone(last, ['tabs.first']);
    expect(await value('tabs.first')).toBe('chats');
    // What it moved beside that is still its own to take back.
    await undone(id, ['poem.couplet']);
    await publish({ 'tabs.first': null });
  });

  it('lets one of two people take it back, and tells the other who did', async () => {
    const id = await publish({ 'tabs.first': 'discover' });
    const both = await Promise.all([undo(id, ['tabs.first'], owner), undo(id, ['tabs.first'], second)]);
    expect(both.map((res) => res.statusCode).sort()).toEqual([200, 409]);
    const [won, lost] = both[0].statusCode === 200 ? [owner, both[1]] : [second, both[0]];
    expect(lost.json()).toMatchObject({ reason: 'changed_since', changed: { control: 'tabs.first', admin: await nameOf(won) } });
    expect(await value('tabs.first')).toBe('home');
    expect(await rows(db, `SELECT 1 FROM audit_log WHERE detail->>'undoes' = '${id}'`)).toHaveLength(1);
  });

  it('asks for the right to change what goes back, control by control', async () => {
    const id = await publish({ 'tabs.first': 'discover', 'poem.daily': false });
    // Reads the settings, may change none of them.
    await db.sql.query(`INSERT INTO admin_roles (id, key, names) VALUES (90, 'reader', '{"en": "Reader"}'), (91, 'writer', '{"en": "Writer"}')`);
    await db.sql.query(`INSERT INTO admin_role_permissions (role_id, permission) VALUES (90, 'config.read'), (91, 'config.read'), (91, 'content.write')`);
    await h.app.adminAuth.roles.reload();
    const reader = await adminAs(h, 'reader');
    const writer = await adminAs(h, 'writer');
    expect((await page('', reader)).items[0]!.id).toBe(id);
    for (const part of ['tabs.first', 'poem.daily'] as const) expect((await undo(id, [part], reader)).statusCode, part).toBe(403);
    expect((await undo(id, ['tabs.first', 'poem.daily'], writer)).statusCode).toBe(403);
    expect(await value('poem.daily')).toBe(false);
    await undone(id, ['poem.daily'], writer);
    expect(await value('tabs.first')).toBe('discover');
    await undone(id, ['tabs.first']);
  });

  it('holds the brakes with their ends: opened by hand, closed again for what is left, and never for a time that is over', async () => {
    const id = await brakes('close', ['open.signups', 'calls.voice']);
    const change = await one(id);
    expect(change.parts.map((part) => part.id).sort()).toEqual(['calls.voice', 'open.signups']);
    for (const part of change.parts) {
      expect(part).toMatchObject({ before: true, after: false, back: 'yes' });
      expect(typeof part.untilAfter).toBe('string');
    }
    // Opened from here: the end goes with it, and no setting's row.
    const opened = await undone(id, ['open.signups']);
    expect(opened.parts[0]).toMatchObject({ id: 'open.signups', before: false, after: true, untilBefore: change.parts.find((part) => part.id === 'open.signups')!.untilAfter });
    expect(await rows(db, `SELECT key FROM app_config WHERE key IN ('control.open.signups', 'until.open.signups')`)).toEqual([]);
    // Taking the opening back closes it for what is left of its time.
    const closed = await undone(opened.id, ['open.signups']);
    expect(closed.parts[0]).toMatchObject({ before: true, after: false, untilAfter: opened.parts[0]!.untilBefore });
    const again = await brakes('open', ['open.signups']);
    // Another end is another state: made longer by somebody, it is not this change's any more.
    await admin(h, '/v1/admin/brakes/close', { ids: ['calls.voice'], for: 'open' }, { token: second.accessToken });
    expect((await one(id)).parts.find((part) => part.id === 'calls.voice')!.back).toBe('changed');
    await brakes('open', ['calls.voice']);

    // Its hour passed while it was open: nothing to close it for.
    const past = new Date(Date.now() - 60_000).toISOString();
    await db.sql.query(`UPDATE audit_log SET detail = jsonb_set(detail, '{ends,open.signups,before}', to_jsonb($1::text)) WHERE detail->>'batch' = $2`, [past, again]);
    expect((await one(again)).parts[0]!.back).toBe('over');
    const late = await undo(again, ['open.signups']);
    expect(late.statusCode).toBe(409);
    expect(late.json()).toMatchObject({ reason: 'time_over' });
  });

  it('never takes a setting’s row away, whichever control goes back', async () => {
    // Every control that lies in an older setting: some of those have no value to fall back on, and the server would not start without their row.
    const inSettings = controlIds.filter((id) => controlOf(id).setting && controlOf(id).kind === 'switch' && controlOf(id).screen !== 'brakes');
    expect(inSettings.length).toBeGreaterThan(5);
    expect(inSettings.length).toBeLessThan(CONTROL_CHANGES_MAX);
    const id = await publish(Object.fromEntries(inSettings.map((control) => [control, !ownValue(control)])));
    await undone(id, inSettings);
    const keys = [...new Set(inSettings.map(controlKey))];
    const kept = await rows<{ key: string }>(db, `SELECT key FROM app_config WHERE key = ANY($1::text[])`, [keys]);
    expect(kept.map((item) => item.key).sort()).toEqual([...keys].sort());
    for (const control of inSettings) expect(await value(control), control).toBe(ownValue(control));
    await h.app.cfg.reload();
    expect(h.app.cfg.peek()?.app['calls.enabled']).toEqual({ audio: true, video: true });
    await brakes('close', ['app.closed']);
    await undone(await brakes('open', ['app.closed']), ['app.closed']);
    await brakes('open', ['app.closed']);
    expect(await stored('app.maintenance')).toMatchObject({ enabled: false });
  });

  it('names a value that does not fit any more, and what was no control’s', async () => {
    const id = await publish({ 'chat.nudge_hours': 30 });
    // Saved by a build that allowed more than this one does.
    const saved = (afterHours: unknown) =>
      db.sql.query(`UPDATE audit_log SET detail = jsonb_set(detail, '{before}', $2::jsonb) WHERE detail->>'batch' = $1`, [id, JSON.stringify({ enabled: true, afterHours })]);
    await saved(900_000);
    expect((await one(id)).parts[0]).toMatchObject({ before: 900_000, after: 30, back: 'gone' });
    const refused = await undo(id, ['chat.nudge_hours']);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(json(refused)['reason']).toBe('value_gone');
    expect(await value('chat.nudge_hours')).toBe(30);
    // What was never a value of its kind counted as the app's own then, so that is what it goes back to.
    await saved('thirty');
    expect((await one(id)).parts[0]).toMatchObject({ before: ownValue('chat.nudge_hours'), after: 30, back: 'yes' });
    await publish({ 'chat.nudge_hours': null });
    expect((await undo('123456789', ['tabs.first'])).statusCode).toBe(404);
    expect((await undo(id, ['tabs.first'])).statusCode).toBe(422);
    expect((await undo(id, ['tabs.first', 'tabs.first'])).statusCode).toBe(400);
  });

  it('names what has a history of its own, without its values, and folds what one person saved in a row', async () => {
    const said = async (key: string, text: string, by = owner) => {
      const res = await admin(h, `/v1/admin/i18n/fa/${key}`, { value: text }, { token: by.accessToken, method: 'PUT' });
      expect(res.statusCode, res.body).toBe(200);
    };
    for (const key of ['paused.signups', 'paused.uploads', 'paused.sales']) await said(key, `نوشته‌ی تازه‌ی ${key.length}`);
    const [texts] = (await page('?limit=5')).items;
    expect(texts).toMatchObject({ kind: 'texts', count: 3, parts: [], admin: { id: String(owner.account.id) } });
    expect(JSON.stringify(texts)).not.toContain('نوشته‌ی تازه');
    // The words a person gets while something is closed are the owner's from now on.
    await brakes('close', ['open.signups']);
    const config = await h.app.inject({ url: '/v1/config?store=play&locale=fa', headers: { 'x-client': 'play/120' } });
    expect(config.json<{ paused: { text: string }[] }>().paused[0]!.text).toBe(`نوشته‌ی تازه‌ی ${'paused.signups'.length}`);
    await brakes('open', ['open.signups']);

    const items = (await admin(h, '/v1/admin/config?keys=deck.quick_pass_ms', undefined, { token: owner.accessToken })).json<{ items: { value: unknown; version: string }[] }>().items;
    const put = await admin(h, '/v1/admin/config/deck.quick_pass_ms', { value: 1_237, baseVersion: items[0]!.version }, { token: owner.accessToken, method: 'PUT' });
    expect(put.statusCode, put.body).toBe(200);
    const [setting] = (await page('?limit=5')).items;
    expect(setting).toMatchObject({ kind: 'setting', setting: 'deck.quick_pass_ms', parts: [] });
    expect(JSON.stringify(setting)).not.toContain('1237');
    expect((await undo(setting!.id, ['tabs.first'])).statusCode).toBe(404);
  });

  it('is read page by page, no publish cut in two and none told twice', async () => {
    const made: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      made.push(await publish({ 'tabs.first': i % 2 === 0 ? 'discover' : 'likes', 'calls.voice': i % 2 !== 0, 'poem.daily': i % 2 !== 0 }));
    }
    const seen: AdminChange[] = [];
    let cursor: string | null = null;
    do {
      const { items, nextCursor } = await page(`?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      expect(items.length).toBeGreaterThan(0);
      seen.push(...items);
      cursor = nextCursor;
    } while (cursor !== null && seen.length < 200);
    expect(new Set(seen.map((item) => item.id)).size).toBe(seen.length);
    for (const id of made) expect(seen.find((item) => item.id === id)?.parts, id).toHaveLength(3);
    expect(seen.slice(0, 6).map((item) => item.id)).toEqual([...made].reverse());
    expect((await admin(h, '/v1/admin/changes?cursor=nonsense', undefined, { token: owner.accessToken })).statusCode).toBe(400);
  });
});
