import type { AdminChatPass, AdminChatPassRequest } from '@app/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { apiRequest } from './api';
import { queryClient, queryKeys } from './queries';

/**
 * Somebody's private chats are closed until this admin says why they open
 * them (the owner says nothing: looking is enough); that is written down, and opens them for this admin alone and for
 * half an hour (the server keeps the time and refuses every read without
 * it). Whether they are open is never taken from what was read before, and
 * what was read of them does not stay in the page's memory once they close.
 */

const key = (id: string) => queryKeys.userTab(id, 'chat-pass');
const path = (id: string) => `/v1/admin/users/${id}/chats/pass`;

/** Where the file of a photo or voice message is read. */
export const chatFilePath = (id: string, conversationId: string, messageId: string) => `/v1/admin/users/${id}/chats/${conversationId}/media/${messageId}`;

/** Not sooner than this after a look: a clock that runs ahead of the server's would otherwise ask without end. */
const AGAIN_MS = 5_000;

/** Whether the chats are open to this admin, until when, and what would open them; asked again when the time is up. */
export function useChatPass(id: string, enabled: boolean) {
  const query = useQuery({
    queryKey: key(id),
    enabled,
    staleTime: 0,
    gcTime: 0,
    queryFn: ({ signal }) => apiRequest<AdminChatPass>(path(id), { signal }),
    refetchInterval: ({ state }) => (state.data?.until ? Math.max(AGAIN_MS, Date.parse(state.data.until) - Date.now() + 1_000) : false),
  });
  const closed = query.data?.until === null;
  // Closed again: what was read of them goes too.
  useEffect(() => {
    if (closed) forgetChats(id);
  }, [closed, id]);
  return query;
}

/** This long before the owner's half hour ends it is renewed, so that what they read stays on the screen. */
const RENEW_BEFORE_MS = 60_000;

/** The owner's own way in: opened as they look, and again while they go on looking (not for a page left in the background). */
export function useOwnPass(id: string, pass: AdminChatPass | undefined): { error: unknown; retry: () => void } {
  const [error, setError] = useState<unknown>(null);
  const until = pass?.until ?? null;
  const waits = pass?.mayWrite === true && error === null;
  useEffect(() => {
    if (!waits) return;
    const timer = setTimeout(
      () => {
        if (until !== null && document.hidden) return;
        openChats(id, { why: 'reason' }).catch((failure: unknown) => setError(failure));
      },
      until === null ? 0 : Math.max(0, Date.parse(until) - Date.now() - RENEW_BEFORE_MS),
    );
    return () => clearTimeout(timer);
  }, [waits, until, id]);
  return { error, retry: () => setError(null) };
}

/** Opens them, with the reason that is kept. */
export async function openChats(id: string, why: AdminChatPassRequest): Promise<void> {
  queryClient.setQueryData(key(id), await apiRequest<AdminChatPass>(path(id), { method: 'POST', body: why }));
  void queryClient.invalidateQueries({ queryKey: queryKeys.userTab(id, 'audit') });
}

/** Asks again whether they are open: a read of them was refused. */
export function askPassAgain(id: string): void {
  void queryClient.invalidateQueries({ queryKey: key(id) });
}

function forgetChats(id: string): void {
  queryClient.removeQueries({ queryKey: queryKeys.userChats(id) });
  queryClient.removeQueries({ queryKey: queryKeys.userChatRequests(id) });
  queryClient.removeQueries({ queryKey: ['user', id, 'chat'] });
}
