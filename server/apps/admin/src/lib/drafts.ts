import type { Locale } from '@app/shared';
import { useSyncExternalStore } from 'react';
import { onSessionChange, sessionState } from './session';
import { newClientId } from './support';

/**
 * What was written into a support request and not sent yet: a look at the
 * person's page, or at another request, and it still stands there. It is
 * kept in the page's memory alone, never in the browser's storage, by the
 * admin who wrote it; it goes when they sign out or the page is closed.
 */

export type DraftKind = 'message' | 'note';

export interface Unsent {
  text: string;
  /** Names the next send, so one tried twice is written once. */
  clientId: string;
  /** The messages the talk held when it was first sent; null before that. A reply found later that is not among them is this one. */
  held: ReadonlySet<string> | null;
  /** The language of a ready answer in it that is not the person's. */
  fallback: Locale | null;
}

export interface Draft {
  kind: DraftKind;
  message: Unsent;
  note: Unsent;
}

const drafts = new Map<string, Draft>();
const listeners = new Set<() => void>();

const blank = (): Unsent => ({ text: '', clientId: newClientId(), held: null, fallback: null });
const key = (ticketId: string) => `${sessionState().me?.id ?? ''} ${ticketId}`;

onSessionChange(() => {
  const { status } = sessionState();
  // A session that only ran out comes back to the same words.
  if (status === 'signedOut' || status === 'unknown') drafts.clear();
});

function draftOf(ticketId: string): Draft {
  const held = drafts.get(key(ticketId));
  if (held) return held;
  const fresh: Draft = { kind: 'message', message: blank(), note: blank() };
  drafts.set(key(ticketId), fresh);
  return fresh;
}

function store(ticketId: string, next: Draft): void {
  drafts.set(key(ticketId), next);
  for (const listener of listeners) listener();
}

/** Changes what stands in one of a request's two drafts. It holds for a page left meanwhile too: an answer that comes late still empties it. */
export function changeDraft(ticketId: string, kind: DraftKind, change: Partial<Unsent>): void {
  const draft = draftOf(ticketId);
  store(ticketId, { ...draft, [kind]: { ...draft[kind], ...change } });
}

/** Sent: the draft is empty, and what is written next is another message. */
export function emptyDraft(ticketId: string, kind: DraftKind): void {
  changeDraft(ticketId, kind, blank());
}

/** The next words are a reply, or a note for the team. */
export function chooseDraft(ticketId: string, kind: DraftKind): void {
  store(ticketId, { ...draftOf(ticketId), kind });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useDraft(ticketId: string): Draft {
  return useSyncExternalStore(subscribe, () => draftOf(ticketId));
}
