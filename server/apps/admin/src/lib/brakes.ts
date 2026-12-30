import { type AdminBrakeList, type AdminBrakesClose, type AdminBrakesResult, type AdminStatsLive, type BrakeId, type BrakeTime } from '@app/shared';
import { useQuery } from '@tanstack/react-query';
import { apiRequest } from './api';
import { CHANGES_KEY } from './changes';
import { clockSkew, useNow } from './clock';
import { queryClient } from './queries';
import { can } from './session';
import { statsKeys, useStatsLive } from './stats';
import { useSession } from './useSession';

/**
 * The brakes: what can be closed in ten seconds, and what is closed now.
 *
 * What is closed comes with the question the light beside the account asks
 * anyway (`/v1/admin/stats/live`, every half a minute), so the bar on every
 * page costs no question of its own. The page of the brakes reads the rest
 * (since when, by whom) once, and again when that answer says otherwise.
 */

export const BRAKES_KEY = ['app', 'brakes'] as const;

export function useBrakes() {
  return useQuery({
    queryKey: BRAKES_KEY,
    queryFn: ({ signal }) => apiRequest<AdminBrakeList>('/v1/admin/brakes', { signal }),
  });
}

/** A brake that is closed, by the server's clock: when it opens by itself, and how long that is from now. */
export interface ClosedNow {
  id: BrakeId;
  /** Epoch ms; null: somebody has to open it. */
  untilMs: number | null;
  leftMs: number | null;
}

/** Those of a list that are closed at `nowMs`: one whose time is up is open, whether or not it was read again since. */
export function closedAt(list: readonly { id: string; until: string | null }[] | undefined, nowMs: number): ClosedNow[] {
  return (list ?? []).flatMap(({ id, until }) => {
    const untilMs = until === null ? null : Date.parse(until);
    if (untilMs !== null && !(untilMs > nowMs)) return [];
    return [{ id: id as BrakeId, untilMs, leftMs: untilMs === null ? null : untilMs - nowMs }];
  });
}

/** What is closed right now, for the bar on every page; counted down once a second while something is. */
export function useClosedNow(): { closed: ClosedNow[]; nowMs: number } {
  const { me } = useSession();
  const live = useStatsLive(can(me, 'dashboard.read'));
  const list = live.data?.closed;
  const now = useNow((list?.length ?? 0) > 0);
  const nowMs = now + clockSkew(live.data?.at, live.dataUpdatedAt);
  return { closed: closedAt(list, nowMs), nowMs };
}

/** Closes brakes for a time; `message` are the closed app's words, with `app.closed` only. Answers the change's place in the history. */
export async function closeBrakes(ids: readonly BrakeId[], time: BrakeTime, message?: AdminBrakesClose['message']): Promise<string | null> {
  return settle(await apiRequest<AdminBrakesResult>('/v1/admin/brakes/close', { method: 'POST', body: { ids, for: time, ...(message && { message }) } }));
}

export async function openBrakes(ids: readonly BrakeId[]): Promise<string | null> {
  return settle(await apiRequest<AdminBrakesResult>('/v1/admin/brakes/open', { method: 'POST', body: { ids } }));
}

/** Takes the answer into what is on the page already, the bar included; whatever else shows one of these settings is read again. */
function settle({ change, ...list }: AdminBrakesResult): string | null {
  queryClient.setQueryData<AdminBrakeList>(BRAKES_KEY, list);
  const live = queryClient.getQueryState(statsKeys.live);
  if (live?.data !== undefined) {
    const closed = list.items.flatMap(({ id, closed: shut, until }) => (shut ? [{ id, until }] : []));
    // Its own time stays: the server's clock is read off the moment the answer came in.
    queryClient.setQueryData<AdminStatsLive>(statsKeys.live, (held) => held && { ...held, closed }, { updatedAt: live.dataUpdatedAt });
  }
  void queryClient.invalidateQueries({ queryKey: CHANGES_KEY });
  void queryClient.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] === BRAKES_KEY[0] && queryKey[1] !== BRAKES_KEY[1] });
  return change;
}
