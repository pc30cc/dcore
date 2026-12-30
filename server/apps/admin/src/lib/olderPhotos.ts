import type { AdminQueuePhoto } from '@app/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import { apiRequest } from './api';
import { approvedBeforeOf } from './moderation';
import { queryKeys, type Page } from './queries';
import { readPreference, writePreference } from './storage';

/**
 * The walk through the photos that were approved before a day, for a rule
 * that is newer than they are: the longest approved first, a page at a
 * time. They stay on people's cards meanwhile, and one nothing is pressed
 * on simply stays. Where somebody stopped is kept in their browser, so the
 * walk can be made in many short ones.
 */

export interface Walk {
  /** The day it began (`YYYY-MM-DD`): what was approved from then on was judged by the rule as it is now. */
  day: string;
  /** The page it goes on with; null: the first. */
  cursor: string | null;
  /** How many photos were looked at. */
  seen: number;
  /** Every one was. */
  over: boolean;
}

const STORAGE_KEY = 'admin.olderPhotos';
const PAGE = 24;

export const newWalk = (day: string): Walk => ({ day, cursor: null, seen: 0, over: false });

/** Where this browser's walk stands; null: none was begun. */
export function readWalk(): Walk | null {
  try {
    const held = JSON.parse(readPreference(STORAGE_KEY) ?? 'null') as Partial<Walk> | null;
    if (!held || typeof held.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(held.day)) return null;
    return { day: held.day, cursor: typeof held.cursor === 'string' ? held.cursor : null, seen: Number.isInteger(held.seen) ? Number(held.seen) : 0, over: held.over === true };
  } catch {
    return null;
  }
}

export const keepWalk = (walk: Walk): void => writePreference(STORAGE_KEY, JSON.stringify(walk));

export function useOlderPhotos(walk: Walk) {
  const before = approvedBeforeOf(walk.day);
  return useInfiniteQuery({
    queryKey: [...queryKeys.approvedPhotos(before), walk.cursor],
    enabled: !walk.over,
    initialPageParam: walk.cursor,
    getNextPageParam: (last: Page<AdminQueuePhoto>) => last.nextCursor,
    queryFn: ({ pageParam, signal }) => {
      const query = new URLSearchParams({ approvedBefore: before, limit: String(PAGE) });
      if (pageParam) query.set('cursor', pageParam);
      return apiRequest<Page<AdminQueuePhoto>>(`/v1/admin/moderation/photos?${query.toString()}`, { signal });
    },
  });
}
