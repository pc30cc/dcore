import type {
  AdminStorageBackups,
  AdminStorageCreate,
  AdminStorageMark,
  AdminStorageMember,
  AdminStoragePool,
  AdminStorageRemove,
  AdminStorageState,
  AdminStorageUpdate,
  AdminStorageWrite,
} from '@app/shared';
import { useQuery } from '@tanstack/react-query';
import { apiRequest } from './api';
import { asApiError } from './http';
import { queryClient } from './queries';

/**
 * The storage pool's reads and writes (`/v1/admin/storage*`, the owner only,
 * with the second factor while one is required). The page reads the whole
 * pool in one request; every write answers the member as it is now (without
 * its pending deletes, which only the page's read counts), which replaces
 * the one the page holds, and the pool is read again after it.
 */

export const storageKeys = {
  pool: ['storage', 'pool'] as const,
};

/** The page reads the pool again this often while a walk runs or a store is being emptied. */
export const STORAGE_POLL_MS = 10_000;
/** A Test is polled this often until its result arrives. */
export const TEST_POLL_MS = 2_000;
/** A Test that has not answered after this long is reported as waiting (the worker may be down). */
export const TEST_WAIT_MS = 90_000;

/** Whether something on the page moves by itself (a walk running, a store being emptied, one starting). */
export function poolBusy(pool: AdminStoragePool | undefined): boolean {
  return (pool?.members ?? []).some(
    (member) => member.status === 'emptying' || member.starting === true || member.walk?.running === true || (member.walk !== null && !member.walk.done && member.walk.endedAt === null),
  );
}

/** The pool; `poll` overrides the page's own refresh (a Test dialog waits for its result). */
export function useStoragePool({ enabled = true, poll }: { enabled?: boolean; poll?: number | false } = {}) {
  return useQuery({
    queryKey: storageKeys.pool,
    enabled,
    queryFn: ({ signal }) => apiRequest<AdminStoragePool>('/v1/admin/storage', { signal }),
    refetchInterval: (query) => (poll !== undefined && poll !== false ? poll : poolBusy(query.state.data) ? STORAGE_POLL_MS : false),
  });
}

/** A member as a write answered it, in the pool the page holds (its pending deletes kept from the last read). */
export function storeStorageMember(member: AdminStorageMember): void {
  queryClient.setQueryData<AdminStoragePool>(storageKeys.pool, (pool) => {
    if (!pool) return pool;
    const held = pool.members.find((m) => m.id === member.id);
    const merged = { ...member, pendingDeletes: member.pendingDeletes ?? held?.pendingDeletes ?? null };
    return held ? { ...pool, members: pool.members.map((m) => (m.id === member.id ? merged : m)) } : { ...pool, members: [...pool.members, merged] };
  });
}

/** Reads the pool again (after every write, and after a refusal that says the page is behind). */
export function refreshStoragePool(): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: storageKeys.pool });
}

async function written(request: Promise<AdminStorageWrite>): Promise<AdminStorageMember> {
  const answer = await request;
  storeStorageMember(answer.member);
  void refreshStoragePool();
  return answer.member;
}

const memberPath = (id: number) => `/v1/admin/storage/members/${id}`;

export function createStorageMember(body: AdminStorageCreate): Promise<AdminStorageMember> {
  return written(apiRequest<AdminStorageWrite>('/v1/admin/storage/members', { method: 'POST', body }));
}

export function saveStorageMember(id: number, body: AdminStorageUpdate): Promise<AdminStorageMember> {
  return written(apiRequest<AdminStorageWrite>(memberPath(id), { method: 'PUT', body }));
}

export function setStorageMemberState(id: number, body: AdminStorageState): Promise<AdminStorageMember> {
  return written(apiRequest<AdminStorageWrite>(`${memberPath(id)}/state`, { method: 'PUT', body }));
}

/** The database backup copies to a store on or off (on: the store is on, with a fresh passing Test). */
export function setStorageMemberBackups(id: number, body: AdminStorageBackups): Promise<AdminStorageMember> {
  return written(apiRequest<AdminStorageWrite>(`${memberPath(id)}/backups`, { method: 'PUT', body }));
}

export function removeStorageMember(id: number, body: AdminStorageRemove): Promise<AdminStorageMember> {
  return written(apiRequest<AdminStorageWrite>(`${memberPath(id)}/remove`, { method: 'POST', body }));
}

export function markStorageMember(id: number, body: AdminStorageMark): Promise<AdminStorageMember> {
  return written(apiRequest<AdminStorageWrite>(`${memberPath(id)}/mark`, { method: 'POST', body }));
}

/** Queues a Test (the worker runs it); the answer says when, so the page waits for a later result. */
export async function testStorageMember(id: number): Promise<{ queuedAt: string }> {
  const answer = await apiRequest<{ memberId: number; queuedAt: string }>(`${memberPath(id)}/test`, { method: 'POST', body: {} });
  void refreshStoragePool();
  return { queuedAt: answer.queuedAt };
}

/** Starts a sync walk of a store that is on. */
export async function resyncStorageMember(id: number, baseVersion: string): Promise<void> {
  await apiRequest<{ memberId: number; walkId: string }>(`${memberPath(id)}/resync`, { method: 'POST', body: { baseVersion } });
  void refreshStoragePool();
}

/** Whether a refusal says the page held an older member (the pool is read again; the dialog closes). */
export function storageChanged(error: unknown): boolean {
  const failure = asApiError(error);
  return failure.code === 'conflict' && failure.reason === 'storage_changed';
}

/** Whether a Test result is newer than `since` (an ISO time: the moment it was asked for, or the last result before it). */
export function testedSince(member: AdminStorageMember | undefined, since: string): boolean {
  const at = member?.lastTest?.at;
  return at !== undefined && Date.parse(at) > Date.parse(since);
}
