import { controlIds, controlOf, ownValue, type AdminControl, type AdminControlChange, type AdminControlList, type ControlId, type ControlValue, type ControlValues, type LinksValue, type OrderValue } from '@app/shared';
import { useQuery } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { apiRequest } from './api';
import { queryClient } from './queries';
import { sessionState, subscribeSession } from './session';

/**
 * The control centre's data: every control with what the phones follow now
 * (`/v1/admin/controls`), and the draft, what was changed here and is not
 * published yet. The draft lives beside the pages, not in one: leaving the
 * control centre and coming back finds it where it was.
 */

export const CONTROLS_KEY = ['app', 'controls'] as const;

export function useControls(enabled = true) {
  return useQuery({
    queryKey: CONTROLS_KEY,
    enabled,
    queryFn: ({ signal }) => apiRequest<AdminControlList>('/v1/admin/controls', { signal }),
  });
}

// ─── Values ─────────────────────────────────────────────────────────────────

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((item, i) => item === b[i]);
const isOrder = (value: OrderValue | LinksValue): value is OrderValue => Array.isArray(value['order']);

/** Whether two values of a control say the same (the parts left out have no order of their own). */
export function sameControl(a: ControlValue | null, b: ControlValue | null): boolean {
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return a === b;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && sameList(a, b);
  if (isOrder(a) && isOrder(b)) return sameList(a.order, b.order) && sameList([...a.off].sort(), [...b.off].sort());
  const [one, other] = [Object.entries(a), new Map(Object.entries(b))];
  return one.length === other.size && one.every(([page, address]) => other.get(page) === address);
}

/** Whether a value is what the app does by itself. */
export function isOwn(id: ControlId, value: ControlValue | null): boolean {
  return sameControl(value, ownValue(id));
}

// ─── The draft ──────────────────────────────────────────────────────────────

/** What each changed control shall say; null: the app's own again. */
export type ControlDraft = ReadonlyMap<ControlId, ControlValue | null>;

const EMPTY: ControlDraft = new Map();
let draft: ControlDraft = EMPTY;
let writer: string | null = null;
const listeners = new Set<() => void>();

function setDraft(next: ControlDraft): void {
  if (next === draft) return;
  draft = next.size === 0 ? EMPTY : next;
  for (const listener of listeners) listener();
}

// A draft is one admin's: gone with a sign-out, and with somebody else's sign-in; a session that only ran out keeps it.
subscribeSession(() => {
  const { status, me } = sessionState();
  if (status === 'signedOut' || (me !== null && writer !== null && me.id !== writer)) setDraft(EMPTY);
  if (me !== null) writer = me.id;
});

export function controlDraft(): ControlDraft {
  return draft;
}

export function useControlDraft(): ControlDraft {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    controlDraft,
    controlDraft,
  );
}

/** Takes a value into the draft, or out of it when it is what the phones follow already. */
export function changeControl(item: AdminControl, value: ControlValue | null): void {
  const next = new Map(draft);
  const said = value ?? ownValue(item.id);
  if (sameControl(said, item.value)) next.delete(item.id);
  else next.set(item.id, isOwn(item.id, said) ? null : said);
  setDraft(next);
}

export function dropDraft(ids?: readonly ControlId[]): void {
  if (ids === undefined) return setDraft(EMPTY);
  setDraft(new Map([...draft].filter(([id]) => !ids.includes(id))));
}

/** What a control says on the page: the draft's word, else what the phones follow. */
export function drafted(item: AdminControl, from: ControlDraft): ControlValue | null {
  return from.has(item.id) ? (from.get(item.id) ?? ownValue(item.id)) : item.value;
}

/** Every control's value as the page shows it (the phone beside it draws from them). */
export function draftedValues(items: readonly AdminControl[], from: ControlDraft): ControlValues {
  const own = controlIds.map((id): [ControlId, ControlValue | null] => [id, ownValue(id)]);
  const said = items.map((item): [ControlId, ControlValue | null] => [item.id, drafted(item, from)]);
  return Object.fromEntries([...own, ...said]) as unknown as ControlValues;
}

/** The switch a control lies under, while that one is off; null: it counts. */
export function switchedOffAbove(id: ControlId, values: ControlValues): ControlId | null {
  const above = controlOf(id).under as ControlId | undefined;
  return above !== undefined && values[above] === false ? above : null;
}

// ─── Publishing ─────────────────────────────────────────────────────────────

/** The draft as one write; a control this read does not have is left out. */
export function changesOf(items: readonly AdminControl[], from: ControlDraft): AdminControlChange[] {
  return items.flatMap((item) => (from.has(item.id) ? [{ id: item.id, value: from.get(item.id) ?? null, baseVersion: item.version }] : []));
}

/** Publishes changes, all or none; what was published leaves the draft, and every page that shows one of the settings reads it again. */
export async function publishControls(changes: readonly AdminControlChange[]): Promise<void> {
  const { items } = await apiRequest<AdminControlList>('/v1/admin/controls', { method: 'PUT', body: { changes } });
  const saved = new Map(items.map((item) => [item.id, item]));
  queryClient.setQueryData<AdminControlList>(CONTROLS_KEY, (list) => list && { items: list.items.map((item) => saved.get(item.id) ?? item) });
  dropDraft(changes.map((change) => change.id));
  // The controls themselves are answered above; what stands under their key (the last changes) and every other page of the app's settings are read again.
  void queryClient.invalidateQueries({ predicate: ({ queryKey }) => (queryKey[0] === CONTROLS_KEY[0] && (queryKey[1] !== CONTROLS_KEY[1] || queryKey.length > CONTROLS_KEY.length)) || queryKey[0] === 'content' });
}
