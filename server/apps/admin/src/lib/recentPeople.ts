import type { AdminUserDetail } from '@app/shared';
import { useQueries } from '@tanstack/react-query';
import { useEffect } from 'react';
import { apiRequest } from './api';
import { queryKeys } from './queries';
import { onSessionChange, sessionState } from './session';
import { readPreference, writePreference } from './storage';
import { useSession } from './useSession';

/**
 * The people this admin opened last, offered again by the search over the
 * panel and by a gift that has nobody yet. They are kept in this browser
 * alone, as public ids and nothing else: who they are is asked when they
 * are shown. They are one admin's, and go when that admin signs out.
 */

const STORAGE_KEY = 'admin.recentPeople';
const MOST = 5;
/** What a public id looks like (`PUBLIC_UID_PATTERN`), written out: the search stands in the panel's first load, which leaves the wire's schemas to the pages. */
export const PERSON_ID = /^[a-z2-7]{13}$/;

interface Kept {
  admin: string;
  people: readonly unknown[];
}

function read(admin: string): string[] {
  try {
    const kept = JSON.parse(readPreference(STORAGE_KEY) ?? '') as Partial<Kept>;
    if (kept.admin !== admin || !Array.isArray(kept.people)) return [];
    return kept.people.filter((id): id is string => typeof id === 'string' && PERSON_ID.test(id)).slice(0, MOST);
  } catch {
    return [];
  }
}

const write = (admin: string, people: readonly string[]) => writePreference(STORAGE_KEY, people.length === 0 ? '' : JSON.stringify({ admin, people } satisfies Kept));

/** Puts somebody first among them. */
function remember(id: string): void {
  const admin = sessionState().me?.id;
  if (admin === undefined || !PERSON_ID.test(id)) return;
  write(admin, [id, ...read(admin).filter((it) => it !== id)].slice(0, MOST));
}

/** Takes somebody out: there is no such account any more. */
function forget(id: string): void {
  const admin = sessionState().me?.id;
  if (admin !== undefined) write(admin, read(admin).filter((it) => it !== id));
}

// Nobody signed in by their own wish: whom they looked at is nobody else's business.
onSessionChange(() => {
  const { status, byUser } = sessionState();
  if (status === 'signedOut' && byUser) writePreference(STORAGE_KEY, '');
});

/** Remembers whose page this is once it is known that they are there, and forgets who is not; `null` while nobody knows. */
export function useRemembered(id: string, there: boolean | null): void {
  useEffect(() => {
    if (there === null) return;
    if (there) remember(id);
    else forget(id);
  }, [id, there]);
}

/** The people opened last, the latest first, by who they are now; whoever cannot be read (any more) is left out. */
export function useRecentPeople(enabled: boolean): AdminUserDetail[] {
  const { me } = useSession();
  const ids = enabled && me ? read(me.id) : [];
  const people = useQueries({
    queries: ids.map((id) => ({
      queryKey: queryKeys.user(id),
      queryFn: ({ signal }: { signal: AbortSignal }) => apiRequest<AdminUserDetail>(`/v1/admin/users/${id}`, { signal }),
      staleTime: 300_000,
      retry: false,
    })),
  });
  return people.flatMap(({ data }) => (data && data.status !== 'purged' ? [data] : []));
}
