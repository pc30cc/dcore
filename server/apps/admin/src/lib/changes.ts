import { isBrakeId, type AdminChange, type AdminChangePage, type AdminChangePart, type AdminChangeUndoResult, type AdminMe, type ControlId } from '@app/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { apiRequest } from './api';
import { queryClient } from './queries';
import { can } from './session';
import { statsKeys } from './stats';

/**
 * What was changed in the app, by whom and when (`/v1/admin/changes`), and
 * the way back. The server says of each part whether it can go back; what
 * is refused all the same, because somebody was faster, is said with who
 * and when, and the list is read again.
 */

export const CHANGES_KEY = ['changes'] as const;
/** Enough for a week of an ordinary app on one page. */
const PAGE = 30;

const read = (query: Record<string, string>, signal: AbortSignal) => apiRequest<AdminChangePage>(`/v1/admin/changes?${new URLSearchParams(query).toString()}`, { signal });

/** The whole history, newest first, a page at a time. */
export function useChanges() {
  return useInfiniteQuery({
    queryKey: [...CHANGES_KEY, 'all'],
    initialPageParam: null as string | null,
    getNextPageParam: (last: AdminChangePage) => last.nextCursor,
    queryFn: ({ pageParam, signal }) => read({ limit: String(PAGE), ...(pageParam && { cursor: pageParam }) }, signal),
  });
}

/** The newest few, for a card. */
export function useLastChanges(count: number) {
  return useQuery({
    queryKey: [...CHANGES_KEY, 'last', count],
    queryFn: async ({ signal }) => (await read({ limit: String(count) }, signal)).items,
  });
}

/** Whether this admin may take a part back now: it can go back, and what it changes is theirs to change. */
export function mayGoBack(me: AdminMe | null, part: AdminChangePart): boolean {
  return part.back === 'yes' && part.write !== null && can(me, part.write);
}

/** Takes parts of a change back, all or none; answers the change that did it, which can be taken back too. */
export async function undoChange(id: string, ids: readonly ControlId[]): Promise<AdminChange> {
  try {
    const { change } = await apiRequest<AdminChangeUndoResult>(`/v1/admin/changes/${id}/undo`, { method: 'POST', body: { ids } });
    // Every page that shows one of the settings reads it again, and the bar on every page what is closed.
    void queryClient.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] === 'app' || queryKey[0] === 'content' });
    if (ids.some(isBrakeId)) void queryClient.invalidateQueries({ queryKey: statsKeys.live });
    return change;
  } finally {
    // Refused or not, the list says something else now.
    void queryClient.invalidateQueries({ queryKey: CHANGES_KEY });
  }
}
