import { adminChange, adminChangesSince, type ChangeRow, type ChangesRead } from '@app/db';
import {
  controlIds,
  controlKey,
  controlOf,
  controlProblem,
  ownValue,
  readControls,
  rowsAt,
  sameControl,
  storedEnd,
  wireTime,
  zonedDate,
  type AdminChange,
  type AdminChangePart,
  type ChangeKind,
  type ChangeWay,
  type ControlId,
  type ControlState,
  type ControlValue,
} from '@app/shared';
import { HttpProblem } from '../lib/problem.js';
import { controlPermission, controlRowKeys, type ControlWrite, type ControlsNow } from './controlWrites.js';
import { adminConflict, fieldInvalid } from './problems.js';
import { adminRefOf } from './refs.js';

/**
 * The history of the control centre, read from the audit log: rows of one
 * publish are one change, each with the controls it moved, their values
 * before and after, and whether each can be taken back now.
 */

/** The audit actions that are changes, by what the history calls them; `config.update` is about controls or another setting. */
const kindOf: Readonly<Record<string, Exclude<ChangeKind, 'controls'>>> = {
  'config.update': 'setting',
  'social.settings': 'setting',
  'referral.settings': 'setting',
  'plan.create': 'plans',
  'plan.update': 'plans',
  'plan.archive': 'plans',
  'plan.unarchive': 'plans',
  'plan.reorder': 'plans',
  'product.create': 'products',
  'product.update': 'products',
  'product.activate': 'products',
  'product.deactivate': 'products',
  'app_text.set': 'texts',
  'app_text.reset': 'texts',
};
export const changeActions: readonly string[] = Object.keys(kindOf);

/** Rows that are one line of the history. */
export interface ChangeGroup {
  id: string;
  /** Newest first. */
  rows: ChangeRow[];
  /** Saves of one kind, person and day in a row are one line (plans, products, texts); null: the line is one publish. */
  fold: string | null;
}

function foldOf(row: ChangeRow): string | null {
  const kind = kindOf[row.action];
  return kind === undefined || kind === 'setting' ? null : `${kind}/${row.admin?.id ?? ''}/${zonedDate(row.atMs)}`;
}

/**
 * The lines of a page, from rows read newest first; `more`: older rows than
 * these may exist. The page ends where no publish is cut in two (all rows of
 * one come after its id), so it may hold a line more, or fewer, than asked.
 */
export function changeGroups(rows: readonly ChangeRow[], limit: number, more: boolean): { groups: ChangeGroup[]; beforeId: string | null } {
  const groups: ChangeGroup[] = [];
  const byId = new Map<string, ChangeGroup>();
  let lowest: bigint | null = null;
  let whole: { groups: number; beforeId: string } | null = null;
  for (const [i, row] of rows.entries()) {
    const id = row.batch ?? row.id;
    const fold = foldOf(row);
    const last = groups.at(-1);
    const group = byId.get(id) ?? (fold !== null && last?.fold === fold ? last : undefined);
    if (group) group.rows.push(row);
    else {
      const made = { id, rows: [row], fold };
      groups.push(made);
      byId.set(id, made);
    }
    if (lowest === null || BigInt(id) < lowest) lowest = BigInt(id);
    const next = rows[i + 1];
    if (next ? BigInt(next.id) >= lowest : more) continue;
    whole = { groups: groups.length, beforeId: row.id };
    if (next && groups.length >= limit && (fold === null || foldOf(next) !== fold)) return { groups, beforeId: row.id };
  }
  if (!more || whole === null) return { groups, beforeId: more ? (rows.at(-1)?.id ?? null) : null };
  return { groups: groups.slice(0, whole.groups), beforeId: whole.beforeId };
}

/** What the controls stand on now, of rows as they are stored. */
export function standing(stored: Readonly<Record<string, unknown>>, nowMs: number): (id: ControlId) => ControlState {
  const { rows, ends } = rowsAt(stored, nowMs);
  const { values } = readControls(rows);
  return (id) => {
    const end = ends.get(id);
    return { value: values[id], ...(end && { until: storedEnd(end).until }) };
  };
}

function sameState(id: ControlId, a: ControlState, b: ControlState): boolean {
  const own = ownValue(id);
  const value = (state: ControlState) => state.value ?? own;
  if (!sameControl(value(a), value(b))) return false;
  // On its own value nothing ends; without an end, or with an open one, it stands until somebody changes it.
  return sameControl(value(a), own) || momentOf(a) === momentOf(b);
}
const momentOf = ({ until }: ControlState) => (typeof until === 'string' ? Date.parse(until) : null);

function wayBack(id: ControlId, before: ControlState, after: ControlState, current: ControlState, nowMs: number): ChangeWay {
  const until = momentOf(before);
  if (until !== null && until <= nowMs && !sameControl(before.value ?? ownValue(id), ownValue(id))) return 'over';
  if (sameState(id, current, before)) return 'same';
  if (!sameState(id, current, after)) return 'changed';
  if (before.value !== null && controlProblem(id, before.value) !== null) return 'gone';
  return 'yes';
}

/**
 * What a row held for a control where that does not fit any more: a bound
 * that moved, a choice that went. Undefined for what never was a value of
 * its kind: the app's own counted then.
 */
function outgrown(id: ControlId, row: unknown): ControlValue | undefined {
  const { kind, setting } = controlOf(id);
  const value: unknown = setting?.at === undefined ? row : (row as Record<string, unknown> | null)?.[setting.at];
  switch (kind) {
    case 'number':
      return typeof value === 'number' ? value : undefined;
    case 'choice':
      return typeof value === 'string' ? value : undefined;
    case 'sentences':
      return Array.isArray(value) && value.every((item): item is string => typeof item === 'string') ? value : undefined;
    default:
      return undefined;
  }
}

/** The controls a row moved. */
function movedIn(row: ChangeRow): { id: ControlId; before: ControlState; after: ControlState }[] {
  const { key } = row;
  if (key === null || row.action !== 'config.update') return [];
  const ids = controlIds.filter((id) => controlKey(id) === key);
  if (ids.length === 0) return [];
  const read = (value: unknown) => readControls(value === null || value === undefined ? {} : { [key]: value }, ids);
  const [was, is] = [read(row.before), read(row.after)];
  if (row.mended) return ids.filter((id) => was.refused.includes(id) || !sameControl(was.values[id], is.values[id])).map((id) => ({ id, before: { value: ownValue(id) }, after: { value: ownValue(id) } }));
  return ids
    .filter((id) => !sameControl(was.values[id], is.values[id]) || row.ends?.[id] !== undefined)
    .map((id) => {
      const moved = row.ends?.[id];
      return {
        id,
        before: { value: (was.refused.includes(id) ? outgrown(id, row.before) : undefined) ?? was.values[id], ...(moved?.before !== undefined && { until: moved.before }) },
        after: { value: is.values[id], ...(moved?.after !== undefined && { until: moved.after }) },
      };
    });
}

/** One line of the history. */
export function changeOf(group: ChangeGroup, now: (id: ControlId) => ControlState, nowMs: number): AdminChange {
  const [newest] = group.rows as [ChangeRow, ...ChangeRow[]];
  const said = <K extends 'note' | 'undoes'>(name: K) => group.rows.find((row) => row[name] !== null)?.[name] ?? undefined;
  const parts = group.rows
    .flatMap((row) => movedIn(row).map((moved) => ({ ...moved, mended: row.mended })))
    .sort((a, b) => controlIds.indexOf(a.id) - controlIds.indexOf(b.id))
    .map(({ id, before, after, mended }): AdminChangePart => ({
      id,
      before: before.value,
      after: after.value,
      ...(before.until !== undefined && { untilBefore: before.until }),
      ...(after.until !== undefined && { untilAfter: after.until }),
      back: mended ? 'same' : wayBack(id, before, after, now(id), nowMs),
      write: controlPermission(id),
    }));
  const kind = parts.length > 0 ? 'controls' : (kindOf[newest.action] ?? 'setting');
  const [note, undoes] = [said('note'), said('undoes')];
  return {
    id: group.id,
    at: wireTime(newest.atMs),
    admin: adminRefOf(newest.admin),
    kind,
    ...(note && { note }),
    parts,
    ...(kind === 'setting' && { setting: newest.key ?? newest.action }),
    ...(group.fold !== null && { count: group.rows.length }),
    ...(group.rows.some((row) => row.mended) && { mended: true as const }),
    ...(undoes && { undoes }),
  };
}

/** One publish by its id; null: there is none. */
export function oneChange(id: string, { rows, stored }: ChangesRead, nowMs: number): AdminChange | null {
  return rows.length === 0 ? null : changeOf({ id, rows, fold: null }, standing(stored, nowMs), nowMs);
}

/** The newest rows about a setting that are looked through for who changed a part of it. */
const SINCE_READ = 50;

/**
 * The writes that take `ids` of a publish back to what they were before it:
 * refused where somebody changed one of them since (409 `changed_since`,
 * with who and when; it is also what the second of two people gets), where
 * it was closed for a time that is over (`time_over`), or held a value that
 * does not fit any more (`value_gone`).
 */
export async function writesBack(changeId: string, ids: readonly ControlId[], now: ControlsNow): Promise<ControlWrite[]> {
  const nowMs = Date.now();
  const { rows } = await adminChange(now.tx, changeId, controlRowKeys);
  const change = oneChange(changeId, { rows, stored: { ...now.stored } }, nowMs);
  if (!change || change.parts.length === 0) throw new HttpProblem('not_found', { detail: 'No such change of controls.' });
  const since = await adminChangesSince(now.tx, [...new Set(ids.map(controlKey))], rows[0]!.id, SINCE_READ);
  const writes: ControlWrite[] = [];
  for (const [i, id] of ids.entries()) {
    const part = change.parts.find((candidate) => candidate.id === id);
    if (!part) throw fieldInvalid(`/ids/${i}`, 'invalid', 'That change did not move this control.');
    if (part.back === 'over') throw adminConflict('time_over', 'It was closed for a time that is over.');
    if (part.back === 'gone') throw adminConflict('value_gone', 'The value it had does not fit any more.');
    const later = since.find((row) => movedIn(row).some((moved) => moved.id === id));
    if (part.back !== 'yes' || later) {
      throw adminConflict('changed_since', 'This was changed since; look at what it says now.', {
        changed: { control: id, admin: later?.admin?.displayName ?? null, at: later ? wireTime(later.atMs) : null },
      });
    }
    writes.push({ id, value: part.before, untilMs: typeof part.untilBefore === 'string' ? Date.parse(part.untilBefore) : null });
  }
  return writes;
}
