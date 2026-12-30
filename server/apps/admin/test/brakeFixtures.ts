import { brakeEnd, brakeIds, ownValue, type AdminBrake, type AdminBrakeList, type AdminBrakesClose, type AdminChange, type AdminChangePart, type AdminRef, type BrakeId, type ControlId } from '@app/shared';
import { vi } from 'vitest';
import { permissionOf } from './controlFixtures';
import { fakeApi, type Call, type Handler } from './panel';
import { live } from './statsFixtures';

/** The brakes and the history of changes as the admin API answers them, for the tests of their pages and of the line on every page. */

/** A Wednesday evening in Tehran: 17:30 on 9 Dey 1405. */
export const EVENING = Date.parse('2026-12-30T14:00:00.000Z');
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

export const MINA: AdminRef = { id: '4', displayName: 'Mina' };
export const SAM: AdminRef = { id: '7', displayName: 'Sam' };

/** One that is closed, by Mina, for as long as `leftMs` says (null: until somebody opens it). */
export const shut = (leftMs: number | null, over: Partial<AdminBrake> = {}): Partial<AdminBrake> => ({
  closed: true,
  until: leftMs === null ? null : new Date(Date.now() + leftMs).toISOString(),
  since: new Date(Date.now() - 10 * MINUTE).toISOString(),
  closedBy: MINA,
  ...over,
});

/** jsdom plays no motion, so a dialog is gone at once: here one that closes has a way out to play, as in a browser. */
export function withWaysOut(): void {
  const styles = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((node, pseudo) => Object.defineProperty(styles(node, pseudo), 'animationName', { get: () => (node.getAttribute('data-state') === 'closed' ? 'exit' : 'enter') }));
}

/** The id a change made by the API below has in the history. */
export const MADE = '900';

/**
 * The API's side of the brakes: it closes and opens what it is asked to,
 * and what is closed stands in the live figures too, as the frame reads
 * them on every page. `others` answer the page's other questions.
 */
export function brakesApi(over: Partial<Record<BrakeId, Partial<AdminBrake>>> = {}, others: Record<string, Handler> = {}, reminds = true) {
  const kept = new Map(brakeIds.map((id): [BrakeId, AdminBrake] => [id, { id, closed: false, until: null, since: null, closedBy: null, ...over[id] }]));
  let message: AdminBrakeList['message'] = {};
  const now = () => new Date().toISOString();
  const list = (): AdminBrakeList => ({ at: now(), items: [...kept.values()], message, codes: { numberDaily: 5, iranHourly: 5_000 }, reminds });
  const closed = () => [...kept.values()].flatMap(({ id, closed: is, until }) => (is ? [{ id, until }] : []));
  const api = fakeApi({
    'GET /v1/admin/stats/live': () => live({ at: now(), queues: null, closed: closed() }),
    'GET /v1/admin/brakes': list,
    'POST /v1/admin/brakes/close': ({ body }: Call) => {
      const { ids, for: time, message: words } = body as AdminBrakesClose;
      const end = brakeEnd(time, Date.now());
      for (const id of ids) kept.set(id, { ...kept.get(id)!, closed: true, until: end === null ? null : new Date(end).toISOString(), since: kept.get(id)!.since ?? now(), closedBy: MINA });
      if (words) message = words;
      return { ...list(), change: MADE };
    },
    'POST /v1/admin/brakes/open': ({ body }: Call) => {
      for (const id of (body as { ids: BrakeId[] }).ids) kept.set(id, { id, closed: false, until: null, since: null, closedBy: null });
      return { ...list(), change: MADE };
    },
    ...others,
  });
  /** The questions that cost the server something of their own: the live figures are asked for anyway. */
  const asked = () => api.calls.filter((call) => call.path !== '/v1/admin/stats/live').map((call) => `${call.method} ${call.path}`);
  return { ...api, kept, asked };
}

export function partOf(id: ControlId, over: Partial<AdminChangePart> = {}): AdminChangePart {
  const own = ownValue(id);
  return { id, before: own, after: typeof own === 'boolean' ? !own : own, back: 'yes', write: permissionOf(id), ...over };
}

export function changeOf(id: string, parts: AdminChangePart[], over: Partial<AdminChange> = {}): AdminChange {
  return { id, at: new Date(EVENING - HOUR).toISOString(), admin: MINA, kind: 'controls', parts, ...over };
}
