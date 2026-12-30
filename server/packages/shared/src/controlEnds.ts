import { appConfigFallbacks, appConfigSchemas, type AppConfigKey, type AppConfigValue } from './appConfig.js';
import { zonedDate, zonedDayStart } from './exploreCollections.js';
import {
  brakeIds,
  controlEndKey,
  controlIds,
  controlKey,
  controlOf,
  controlOfEndKey,
  isClosed,
  ownValue,
  readControls,
  sameControl,
  type BrakeId,
  type ControlId,
  type ControlValue,
  type ControlValues,
} from './controls.js';

/**
 * Switches that go back to the app's own by themselves: a brake that is
 * closed for three hours, a switch that is published until midnight.
 *
 * The moment lies beside the value, in a row of its own (`until.<control>`,
 * {@link controlEndKey}): an older setting keeps its shape, and a build that
 * knows nothing of ends still reads the value. Nobody has to come and put
 * the value back. Whoever reads the rows judges them as they are read
 * ({@link rowsAt}), and from that moment on the app's own value counts. The
 * job that tidies the rows afterwards may come late, or never.
 *
 * What cannot be read never closes anything: a value, an end or a setting
 * that holds a control and does not parse stands on the app's own, and its
 * control is named in `refused`. The rest is read all the same, so whatever
 * is changed after it is felt.
 */

export interface ControlEnd {
  /** Epoch ms; null: it stands until somebody changes it. */
  readonly untilMs: number | null;
  /** When it left the app's own value; null: not known. */
  readonly sinceMs: number | null;
  /** The admin who did that (`admin_users.id`); null: not known. */
  readonly by: number | null;
}

/** An end as its row holds it. */
export interface StoredEnd {
  until: string | null;
  since: string | null;
  by: number | null;
}

export function storedEnd(end: ControlEnd): StoredEnd {
  const time = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
  return { until: time(end.untilMs), since: time(end.sinceMs), by: end.by };
}

/** The moment a stored time names; undefined when it names none. */
function momentOf(value: unknown): number | undefined {
  const ms = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) ? Date.parse(value) : Number.NaN;
  return Number.isFinite(ms) ? ms : undefined;
}

/** A stored end, or null when it does not say when. */
export function readEnd(value: unknown): ControlEnd | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const { until, since, by } = value as Record<string, unknown>;
  const untilMs = until === null ? null : momentOf(until);
  if (untilMs === undefined) return null;
  return { untilMs, sinceMs: momentOf(since) ?? null, by: typeof by === 'number' && Number.isInteger(by) ? by : null };
}

/** The settings that hold a control and have no fallback, as the database was given them. */
const givenSettings: { readonly [K in AppConfigKey]?: AppConfigValue<K> } = {
  'app.maintenance': { enabled: false, message: {} },
  'calls.enabled': { audio: true, video: true },
  'chat.gif': { enabled: false, dailySearchCap: 20_000 },
  'chat.view_once_days': 14,
  'onboarding.waitlist': { enabled: false },
};

/** Every setting that holds a control: as the app has it, and the controls in it. */
const controlSettings = [...new Set(controlIds.flatMap((id) => controlOf(id).setting?.key ?? []))].map((key) => ({
  key,
  own: appConfigFallbacks[key] ?? givenSettings[key],
  inside: controlIds.filter((id) => controlKey(id) === key),
}));

export interface RowsNow {
  /** The rows as they count at that moment, the ends' own rows left out. */
  readonly rows: Readonly<Record<string, unknown>>;
  /** The ends that stand, by their switch. */
  readonly ends: ReadonlyMap<ControlId, ControlEnd>;
  /** The switches whose time is over while their rows still say otherwise. */
  readonly over: readonly ControlId[];
  /** The controls that stand on the app's own because what is stored for them cannot be read. */
  readonly refused: readonly ControlId[];
  /** When the next one goes back, epoch ms; null: none does. */
  readonly nextEndMs: number | null;
}

/** The stored rows (`app_config`, by key) as they count at `nowMs`. */
export function rowsAt(stored: Readonly<Record<string, unknown>>, nowMs: number): RowsNow {
  const rows: Record<string, unknown> = {};
  const endRows: [ControlId, unknown][] = [];
  for (const [key, value] of Object.entries(stored)) {
    const id = controlOfEndKey(key);
    if (id === null) rows[key] = value;
    else endRows.push([id, value]);
  }
  const refused = new Set<ControlId>(mend(rows));
  const ends = new Map<ControlId, ControlEnd>();
  const over: ControlId[] = [];
  let nextEndMs: number | null = null;
  for (const [id, value] of endRows) {
    // A switch on its own value has nothing to go back from.
    if (readControls(rows, [id]).values[id] === ownValue(id)) continue;
    const end = readEnd(value);
    if (end !== null && (end.untilMs === null || end.untilMs > nowMs)) {
      ends.set(id, end);
      if (end.untilMs !== null) nextEndMs = Math.min(nextEndMs ?? end.untilMs, end.untilMs);
      continue;
    }
    if (end === null) refused.add(id);
    else over.push(id);
    const row = rowWith(id, rows[controlKey(id)], null);
    if (row === undefined) delete rows[controlKey(id)];
    else rows[controlKey(id)] = row;
  }
  for (const id of readControls(rows).refused) refused.add(id);
  return { rows, ends, over, refused: controlIds.filter((id) => refused.has(id)), nextEndMs };
}

/**
 * Puts a setting that holds a control and does not parse on the app's own,
 * part by part; answers the controls that are named for it. A part that is no
 * control is told by the switch beside it, but not by a brake: what somebody
 * closed stays closed.
 */
function mend(rows: Record<string, unknown>): ControlId[] {
  const named: ControlId[] = [];
  for (const { key, own, inside } of controlSettings) {
    const row = rows[key];
    const fits = (value: unknown) => appConfigSchemas[key].safeParse(value).success;
    if (row === undefined || fits(row)) continue;
    if (own === null || typeof own !== 'object') {
      rows[key] = own;
      named.push(...inside);
      continue;
    }
    let whole: Record<string, unknown> = { ...own };
    for (const part of Object.keys(own)) {
      const said: unknown = row !== null && typeof row === 'object' ? (row as Record<string, unknown>)[part] : undefined;
      const tried = { ...whole, [part]: said };
      if (fits(tried)) {
        whole = tried;
        continue;
      }
      const here = inside.filter((id) => controlOf(id).setting?.at === part);
      named.push(...(here.length > 0 ? here : inside.filter((id) => !controlOf(id).brake)));
    }
    rows[key] = whole;
  }
  return named;
}

/**
 * A control's row with `value` in it (null: the app's own): the value itself
 * (`undefined`: the row goes), or the setting it is a part of with only that
 * part changed. A setting's row never goes.
 */
export function rowWith(id: ControlId, row: unknown, value: ControlValue | null): unknown {
  const { setting } = controlOf(id);
  if (!setting) return value === null || sameControl(value, ownValue(id)) ? undefined : value;
  if (setting.at === undefined) return value ?? ownValue(id);
  return { ...((row ?? appConfigFallbacks[setting.key]) as Record<string, unknown> | undefined), [setting.at]: value ?? ownValue(id) };
}

/** A brake that is closed: since when (null: not known), until when (null: until somebody opens it) and by whom. */
export interface ClosedBrake extends ControlEnd {
  readonly id: BrakeId;
}

/** The brakes that are closed in judged values, in the page's order. */
export function closedBrakes(values: ControlValues, ends: ReadonlyMap<ControlId, ControlEnd>): ClosedBrake[] {
  return brakeIds.filter((id) => isClosed(id, values)).map((id) => ({ id, ...(ends.get(id) ?? { untilMs: null, sinceMs: null, by: null }) }));
}

/** For how long a brake may be closed: an hour, three, until nine tomorrow morning in Tehran, or until somebody opens it. */
export const brakeTimes = ['hour', 'three_hours', 'morning', 'open'] as const;
export type BrakeTime = (typeof brakeTimes)[number];

const HOUR_MS = 3_600_000;

/** When a brake closed at `nowMs` for `time` opens by itself; null: somebody has to open it. */
export function brakeEnd(time: BrakeTime, nowMs: number): number | null {
  switch (time) {
    case 'hour':
      return nowMs + HOUR_MS;
    case 'three_hours':
      return nowMs + 3 * HOUR_MS;
    case 'morning':
      return zonedDayStart(zonedDate(nowMs + 24 * HOUR_MS)) + 9 * HOUR_MS;
    case 'open':
      return null;
  }
}

/**
 * What to write so that the stored rows say what counts at `nowMs` already:
 * the switches whose time is over on the app's own, their ends gone, and with
 * them the ends of switches that are on the app's own anyway.
 */
export interface TidyRows {
  /** The switches that went back. */
  readonly over: readonly ControlId[];
  readonly save: readonly { key: string; value: unknown }[];
  readonly remove: readonly string[];
}

export function tidyRows(stored: Readonly<Record<string, unknown>>, nowMs: number): TidyRows {
  const { over, ends } = rowsAt(stored, nowMs);
  const rows = { ...stored };
  const keys = new Set(over.map(controlKey));
  for (const id of over) rows[controlKey(id)] = rowWith(id, rows[controlKey(id)], null);
  const remove = Object.keys(stored).filter((key) => {
    const id = controlOfEndKey(key);
    // An end that cannot be read stays: it is somebody's to look at, and closes nothing.
    return id !== null && !ends.has(id) && (over.includes(id) || sameControl(readControls(stored, [id]).values[id], ownValue(id)));
  });
  return {
    over,
    save: [...keys].filter((key) => rows[key] !== undefined).map((key) => ({ key, value: rows[key] })),
    remove: [...remove, ...[...keys].filter((key) => rows[key] === undefined)],
  };
}

/** What a control stands on: its value, and its end where it has one (`until` null: somebody has to change it). */
export interface ControlState {
  readonly value: ControlValue | null;
  readonly until?: string | null | undefined;
}

/** What a control stands on in the stored rows, with no judgement of the time: an end that is over is still named. */
export function stateIn(stored: Readonly<Record<string, unknown>>, id: ControlId): ControlState {
  const value = readControls(stored, [id]).values[id];
  const end = Object.hasOwn(stored, controlEndKey(id)) && !sameControl(value, ownValue(id)) ? readEnd(stored[controlEndKey(id)]) : null;
  return end === null ? { value } : { value, until: storedEnd(end).until };
}
