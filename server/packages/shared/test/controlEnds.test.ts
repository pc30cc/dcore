import { describe, expect, it } from 'vitest';
import {
  appConfigSchemas,
  appControlIds,
  brakeEnd,
  brakeIds,
  closedBrakes,
  controlEndKey,
  controlIds,
  controlOf,
  controlOfEndKey,
  controlScreens,
  isBrakeId,
  isClosed,
  ownValue,
  readControls,
  readEnd,
  rowWith,
  rowsAt,
  stateIn,
  storedEnd,
  tidyRows,
} from '../src/index.js';

const NOW = Date.parse('2026-12-30T10:00:00.000Z');
const HOUR = 3_600_000;
const end = (untilMs: number | null, by: number | null = 7) => storedEnd({ untilMs, sinceMs: NOW - HOUR, by });
/** What the first migration leaves in the database. */
const seeded = { 'calls.enabled': { audio: true, video: true }, 'app.maintenance': { enabled: false, message: {} } };

describe('the brakes', () => {
  it('are switches of one screen that are open to begin with, and nothing the app has to know of', () => {
    expect([...brakeIds].sort()).toEqual(controlIds.filter((id) => controlOf(id).brake).sort());
    for (const id of brakeIds) {
      expect(controlOf(id).kind, id).toBe('switch');
      expect(isBrakeId(id)).toBe(true);
      expect(isClosed(id, readControls({}).values), id).toBe(false);
      expect(appControlIds, id).not.toContain(id);
    }
    expect(isBrakeId('tabs.order')).toBe(false);
    expect(controlScreens).toContain('brakes');
  });

  it('are closed when they stand on anything but their own', () => {
    const { values } = readControls({ ...seeded, 'control.open.sales': false, 'app.maintenance': { enabled: true, message: {} } });
    expect(closedBrakes(values, new Map()).map(({ id }) => id)).toEqual(['app.closed', 'open.sales']);
  });

  it('keep their end in a row whose key the database takes', () => {
    for (const id of brakeIds) {
      expect(controlEndKey(id)).toMatch(/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/);
      expect(controlOfEndKey(controlEndKey(id))).toBe(id);
    }
    expect(controlOfEndKey('until.nothing')).toBeNull();
    expect(controlOfEndKey('control.open.sales')).toBeNull();
  });
});

describe('a switch with an end', () => {
  it('stands until that moment and not a moment longer, without anybody touching the rows', () => {
    const rows = { ...seeded, 'control.open.signups': false, 'until.open.signups': end(NOW + HOUR) };
    const before = rowsAt(rows, NOW + HOUR - 1);
    expect(isClosed('open.signups', readControls(before.rows).values)).toBe(true);
    expect(before.ends.get('open.signups')).toEqual({ untilMs: NOW + HOUR, sinceMs: NOW - HOUR, by: 7 });
    expect(before).toMatchObject({ over: [], refused: [], nextEndMs: NOW + HOUR });
    // The ends' rows are nobody's setting.
    expect(Object.keys(before.rows)).not.toContain('until.open.signups');

    const after = rowsAt(rows, NOW + HOUR);
    expect(isClosed('open.signups', readControls(after.rows).values)).toBe(false);
    expect(after.rows).toEqual(seeded);
    expect(after).toMatchObject({ over: ['open.signups'], refused: [], nextEndMs: null });
    expect(after.ends.size).toBe(0);
  });

  it('gives back only its own part of a setting', () => {
    const rows = { 'calls.enabled': { audio: false, video: false }, 'until.calls.voice': end(NOW - 1), 'until.calls.video': end(null) };
    const { rows: now, over, ends, nextEndMs } = rowsAt(rows, NOW);
    expect(now['calls.enabled']).toEqual({ audio: true, video: false });
    expect(over).toEqual(['calls.voice']);
    expect(ends.get('calls.video')).toMatchObject({ untilMs: null });
    expect(nextEndMs).toBeNull();
    // The message the app shows while it is closed stays for the next time.
    const closed = { 'app.maintenance': { enabled: true, message: { fa: 'کمی بعد' } }, 'until.app.closed': end(NOW - 1) };
    expect(rowsAt(closed, NOW).rows['app.maintenance']).toEqual({ enabled: false, message: { fa: 'کمی بعد' } });
  });

  it('names the next one to go back', () => {
    const rows = { ...seeded, 'control.open.sales': false, 'until.open.sales': end(NOW + 3 * HOUR), 'control.open.uploads': false, 'until.open.uploads': end(NOW + HOUR) };
    expect(rowsAt(rows, NOW).nextEndMs).toBe(NOW + HOUR);
    expect(rowsAt(rows, NOW + 2 * HOUR).nextEndMs).toBe(NOW + 3 * HOUR);
  });

  it('has nothing to go back from once somebody set it back by hand', () => {
    const rows = { ...seeded, 'until.calls.voice': end(NOW - 1) };
    expect(rowsAt(rows, NOW)).toMatchObject({ rows: seeded, over: [], nextEndMs: null });
  });
});

describe('what cannot be read', () => {
  it('never closes anything, and is named', () => {
    const own = readControls({}).values;
    const broken: Record<string, unknown>[] = [
      { 'control.open.signups': 'no' },
      { 'control.open.signups': false, 'until.open.signups': 'soon' },
      { 'control.open.signups': false, 'until.open.signups': { until: 'tomorrow', since: null, by: null } },
      { 'control.open.signups': false, 'until.open.signups': { until: 1_766_000_000_000 } },
    ];
    for (const row of broken) {
      const { rows, refused } = rowsAt({ ...seeded, ...row }, NOW);
      expect(readControls(rows).values, JSON.stringify(row)).toEqual(own);
      expect(refused, JSON.stringify(row)).toEqual(['open.signups']);
    }
  });

  it('is mended part by part where a setting without a fallback holds it, so no process stops for it', () => {
    expect(rowsAt({ ...seeded, 'calls.enabled': { audio: 'x', video: false } }, NOW)).toMatchObject({
      rows: { 'calls.enabled': { audio: true, video: false } },
      refused: ['calls.voice'],
    });
    expect(rowsAt({ ...seeded, 'app.maintenance': 'closed' }, NOW)).toMatchObject({
      rows: { 'app.maintenance': { enabled: false, message: {} } },
      refused: ['app.closed'],
    });
  });

  it('is mended in every setting that holds a control, so that the changes after it are felt', () => {
    // Nothing here is as the app has it, so what stays and what goes back tell apart.
    const changed: Record<string, unknown> = {
      'calls.enabled': { audio: false, video: false },
      'app.maintenance': { enabled: true, message: { fa: 'کمی بعد' } },
      'chat.gif': { enabled: true, dailySearchCap: 5 },
      'chat.view_once_days': 3,
      'chat.nudge': { enabled: false, afterHours: 48 },
      'profile.links': { instagram: false, spotify: false },
      'profile.video': { enabled: true, maxSeconds: 9 },
      'profile.face_check': { enabled: true, keep_days: 3, super_like: false },
      'onboarding.waitlist': { enabled: true },
      'app.seasons': { enabled: false, list: [] },
      'app.poems': { daily: false, couplet: false },
      'safety.hide': { enabled: false, per_day: 5, max: 50 },
    };
    const held = controlIds.filter((id) => controlOf(id).setting);
    expect(Object.keys(changed).sort()).toEqual([...new Set(held.map((id) => controlOf(id).setting!.key))].sort());
    expect(rowsAt(changed, NOW)).toMatchObject({ rows: changed, refused: [] });
    for (const id of held) {
      const { key, at } = controlOf(id).setting!;
      const broken = at === undefined ? 'x' : { ...(changed[key] as object), [at]: 'x' };
      const own = at === undefined ? ownValue(id) : { ...(changed[key] as object), [at]: ownValue(id) };
      expect(rowsAt({ ...changed, [key]: broken }, NOW), id).toMatchObject({ rows: { ...changed, [key]: own }, refused: [id] });
      // Also when nothing of it can be read.
      const { rows, refused } = rowsAt({ ...changed, [key]: ['x'] }, NOW);
      expect(appConfigSchemas[key].safeParse(rows[key]).success, id).toBe(true);
      expect(readControls(rows, [id]).values[id], id).toBe(ownValue(id));
      expect(refused, id).toContain(id);
    }
  });

  it('is told by the switch beside it when it is no control itself', () => {
    const seasons = { enabled: true, list: [{ id: 'of_tomorrow', when: { kind: 'comet' } }] };
    const { rows, refused } = rowsAt({ ...seeded, 'app.seasons': seasons }, NOW);
    expect(appConfigSchemas['app.seasons'].safeParse(rows['app.seasons']).success).toBe(true);
    expect(refused).toEqual(['seasons']);
    // The words of the closed app are no reason to open it: it is closed, with the app's own.
    expect(rowsAt({ ...seeded, 'app.maintenance': { enabled: true, message: 'x' } }, NOW)).toMatchObject({
      rows: { 'app.maintenance': { enabled: true, message: {} } },
      refused: [],
    });
  });

  it('is an end only when it says so', () => {
    expect(readEnd({ until: null, since: null, by: null })).toEqual({ untilMs: null, sinceMs: null, by: null });
    expect(readEnd({ until: '2026-12-30T10:00:00.000Z' })).toEqual({ untilMs: NOW, sinceMs: null, by: null });
    for (const value of [null, undefined, 3, 'x', [], {}, { until: '' }, { until: '30/12/2026' }]) expect(readEnd(value), JSON.stringify(value)).toBeNull();
  });
});

describe('a control’s row with a value in it', () => {
  it('goes when the control has a row of its own and goes back to the app’s', () => {
    expect(rowWith('open.sales', undefined, false)).toBe(false);
    expect(rowWith('open.sales', false, null)).toBeUndefined();
    expect(rowWith('open.sales', false, ownValue('open.sales'))).toBeUndefined();
  });

  it('never goes when it is a setting, and keeps what is beside it', () => {
    expect(rowWith('calls.voice', { audio: true, video: false }, false)).toEqual({ audio: false, video: false });
    expect(rowWith('calls.voice', { audio: false, video: false }, null)).toEqual({ audio: true, video: false });
    for (const id of controlIds.filter((id) => controlOf(id).setting)) expect(rowWith(id, seeded[controlOf(id).setting!.key as keyof typeof seeded], null), id).toBeDefined();
  });
});

describe('what a control stands on', () => {
  it('names the end, also one that is over', () => {
    const rows = { ...seeded, 'control.open.sales': false, 'until.open.sales': end(NOW - HOUR) };
    expect(stateIn(rows, 'open.sales')).toEqual({ value: false, until: new Date(NOW - HOUR).toISOString() });
    expect(stateIn({ ...rows, 'until.open.sales': end(null) }, 'open.sales')).toEqual({ value: false, until: null });
    expect(stateIn(seeded, 'open.sales')).toEqual({ value: true });
    // An end left beside a value that is the app's own says nothing.
    expect(stateIn({ ...seeded, 'until.open.sales': end(null) }, 'open.sales')).toEqual({ value: true });
  });
});

describe('the time a brake is closed for', () => {
  it('is an hour, three, nine tomorrow morning in Tehran, or until somebody opens it', () => {
    // 13:30 in Tehran, on the 9th of Dey.
    expect(brakeEnd('hour', NOW)).toBe(NOW + HOUR);
    expect(brakeEnd('three_hours', NOW)).toBe(NOW + 3 * HOUR);
    expect(brakeEnd('morning', NOW)).toBe(Date.parse('2026-12-31T09:00:00+03:30'));
    expect(brakeEnd('open', NOW)).toBeNull();
    // An hour after midnight it is tomorrow's morning still.
    expect(brakeEnd('morning', Date.parse('2026-12-31T01:00:00+03:30'))).toBe(Date.parse('2027-01-01T09:00:00+03:30'));
  });
});

describe('tidying the rows', () => {
  it('writes what counts already: the own value of what is over, and its end gone', () => {
    const rows = {
      ...seeded,
      'calls.enabled': { audio: false, video: false },
      'until.calls.voice': end(NOW - 1),
      'until.calls.video': end(NOW + 1),
      'control.open.sales': false,
      'until.open.sales': end(NOW),
      'until.open.uploads': end(null),
    };
    const { over, save, remove } = tidyRows(rows, NOW);
    expect(over).toEqual(['calls.voice', 'open.sales']);
    expect(save).toEqual([{ key: 'calls.enabled', value: { audio: true, video: false } }]);
    expect([...remove].sort()).toEqual(['control.open.sales', 'until.calls.voice', 'until.open.sales', 'until.open.uploads']);
  });

  it('leaves alone what still counts and what cannot be read', () => {
    const rows = { ...seeded, 'control.open.sales': false, 'until.open.sales': 'x', 'control.open.uploads': false, 'until.open.uploads': end(null) };
    expect(tidyRows(rows, NOW)).toEqual({ over: [], save: [], remove: [] });
  });
});
