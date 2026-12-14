import type { AdminUserExportStarted, AdminUserExportStatus } from '@app/shared';
import { useQuery } from '@tanstack/react-query';
import { apiRequest } from './api';
import { queryClient, queryKeys } from './queries';

/**
 * A person's data export as the panel reads it: the latest one's state
 * (read again every few seconds while it is being built), asking for one,
 * and a download link asked for just before it is opened (each link is
 * audited by the API, so the state read never asks for one, and is valid for
 * a minute: it is opened as soon as it arrives).
 */

export const EXPORT_POLL_MS = 5_000;

const pathOf = (id: string) => `/v1/admin/users/${encodeURIComponent(id)}/export`;

export const exportKey = (id: string) => queryKeys.userTab(id, 'export');

export function useUserExport(id: string, enabled: boolean) {
  return useQuery({
    queryKey: exportKey(id),
    enabled,
    queryFn: ({ signal }) => apiRequest<AdminUserExportStatus>(pathOf(id), { signal }),
    refetchInterval: (query) => (query.state.data?.status === 'pending' ? EXPORT_POLL_MS : false),
  });
}

/** Asks for an export (or gets back the one with the same contents asked within two minutes); the state is read again. */
export async function askUserExport(id: string): Promise<AdminUserExportStarted> {
  const started = await apiRequest<AdminUserExportStarted>(pathOf(id), { method: 'POST' });
  await queryClient.invalidateQueries({ queryKey: exportKey(id) });
  return started;
}

/** A fresh download link (valid for a minute: open it at once); null when the archive is no longer ready (the state is read again). */
export async function userExportLink(id: string): Promise<string | null> {
  const { url, urlExpiresAt: _until, ...state } = await apiRequest<AdminUserExportStatus>(`${pathOf(id)}?link=true`);
  // The state as read now; the link itself is not kept.
  queryClient.setQueryData<AdminUserExportStatus>(exportKey(id), state);
  return url ?? null;
}
