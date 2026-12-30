import type { AdminReviewDecide, AdminReviewDecision, AdminReviewItem, AdminReviewPart, AdminReviewPeople } from '@app/shared';
import { REVIEW_PEOPLE_PAGE } from '@app/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import { apiRequest } from './api';
import { conflictText } from './problemText';
import { ApiError } from './http';
import { queryClient, queryKeys } from './queries';
import { reviewKeys } from './profileReviews';
import { showToast } from './toast';
import type { WordPart } from './words';

/**
 * Judging a person once (`/moderation/people`): the people with anything
 * waiting, each with all of it. A part is named here as the queue it would
 * otherwise wait in names it, so what is decided in one is out of the other.
 */

export const peopleKey = ['reviewPeople'] as const;

export function useReviewPeople() {
  return useInfiniteQuery({
    queryKey: peopleKey,
    initialPageParam: null as string | null,
    getNextPageParam: (last: AdminReviewPeople) => last.nextCursor,
    queryFn: ({ pageParam, signal }) => {
      const query = new URLSearchParams({ limit: String(REVIEW_PEOPLE_PAGE) });
      if (pageParam) query.set('cursor', pageParam);
      return apiRequest<AdminReviewPeople>(`/v1/admin/moderation/people?${query.toString()}`, { signal });
    },
  });
}

/** The words and the new profile are one thing each of a person; the rest has ids of its own. */
export const partKey = (uid: string, part: { kind: AdminReviewPart['kind']; id: string }): string => (part.kind === 'text' || part.kind === 'profile' ? `${part.kind}:${uid}` : `${part.kind}:${part.id}`);

/** A recorded answer that waits is judged by the ear: its key among what has to be played. */
export const voiceKey = (uid: string, position: number) => `voice:${uid}:${position}`;
/** One of somebody's waiting texts, among what has to be read. */
export const wordKey = (uid: string, part: WordPart) => `word:${uid}:${part}`;

export interface Unseen {
  photos: string[];
  clip: string | null;
  words: string[];
  voices: string[];
  /** Where the first of them is on the card ({@link partKey}); null: nothing is left to look at. */
  first: string | null;
}

/** What of these parts still has to be looked at before they can be accepted together. */
export function unseenOf(uid: string, parts: readonly AdminReviewPart[], seen: (key: string) => boolean): Unseen {
  const photos: string[] = [];
  const words: string[] = [];
  const voices: string[] = [];
  let clip: string | null = null;
  for (const part of parts) {
    const key = partKey(uid, part);
    if (part.kind === 'photo' && !seen(key)) photos.push(key);
    if (part.kind === 'video' && !seen(key)) clip = key;
    if (part.kind === 'text') {
      const waits: WordPart[] = [...(part.about?.state === 'checking' || part.job?.state === 'checking' ? (['profile'] as const) : []), ...(part.opener?.status === 'checking' ? (['opener'] as const) : [])];
      for (const prompt of part.prompts) {
        if (prompt.status !== 'checking') continue;
        waits.push(prompt.position);
        const voice = voiceKey(uid, prompt.position);
        if (prompt.voice?.url && !seen(voice)) voices.push(voice);
      }
      words.push(...waits.map((it) => wordKey(uid, it)).filter((it) => !seen(it)));
    }
  }
  return { photos, clip, words, voices, first: photos[0] ?? clip ?? words[0] ?? voices[0] ?? null };
}

/** «All is well»: every part but the face check, which is a press of its own. */
export const acceptance = (parts: readonly AdminReviewPart[]): AdminReviewDecision[] => parts.flatMap(({ kind, id }) => (kind === 'face' ? [] : [{ kind, id, decision: 'approve' as const }]));

/** Takes decided parts out of the people read, and whoever has nothing left waiting. */
export function dropParts(uid: string, keys: ReadonlySet<string>): void {
  queryClient.setQueryData<{ pages: AdminReviewPeople[]; pageParams: unknown[] }>(peopleKey, (data) => {
    if (!data) return data;
    let left = 0;
    const pages = data.pages.map((page) => ({
      ...page,
      items: page.items.flatMap((item): AdminReviewItem[] => {
        if (item.user.id !== uid) return [item];
        const parts = item.parts.filter((part) => !keys.has(partKey(uid, part)));
        if (parts.length > 0) return [{ ...item, parts }];
        left++;
        return [];
      }),
    }));
    return { ...data, pages: pages.map((page) => ({ ...page, waiting: Math.max(0, page.waiting - left) })) };
  });
}

/** The lists that hold the same things: read again when they are opened next. */
function elsewhere(uid: string): void {
  for (const queryKey of [queryKeys.photoQueue, queryKeys.videoQueue, queryKeys.faceQueue, queryKeys.textQueue, reviewKeys.queue('waiting'), ['user', uid]]) void queryClient.invalidateQueries({ queryKey });
}

/**
 * Sends the parts pressed of one person. A part somebody else had decided,
 * or that the person changed, is told once; one that was not written is told
 * too. It answers the keys that are to be judged again (`again`), and those
 * whose press did not count (`stale`: what stands is somebody else's word).
 */
export async function sendParts(uid: string, parts: readonly AdminReviewDecision[]): Promise<{ again: string[]; stale: string[] }> {
  let results: AdminReviewDecide['results'];
  try {
    ({ results } = await apiRequest<AdminReviewDecide>(`/v1/admin/moderation/people/${uid}/decide`, { method: 'POST', body: { parts }, keepalive: true }));
  } catch (error) {
    // The account was deleted meanwhile: there is nobody to judge.
    if (!(error instanceof ApiError) || error.code !== 'not_found') throw error;
    showToast((t) => t('reviewPeople.gone'), 'info', 6_000);
    results = parts.map(({ kind, id }) => ({ kind, id, outcome: 'done' }));
  }
  const failed = results.filter((it) => it.outcome === 'failed');
  const stale = results.filter((it) => it.outcome === 'stale');
  const changed = stale.filter((it) => it.why === 'stale');
  if (failed.length > 0) showToast((t) => t('reviewPeople.failed', { count: failed.length }), 'error', 10_000);
  if (stale.length > 0) {
    const [first] = stale;
    showToast((t) => (first && conflictText(new ApiError(409, 'conflict', '', [], { reason: first.why }), t)) ?? t('queue.alreadyDecided'), 'info', 8_000);
  }
  if (results.some((it) => it.sideEffects === 'failed')) showToast((t) => t('common.sideEffectsLate'), 'info', 6_000);
  const again = [...failed, ...changed].map((it) => partKey(uid, it));
  dropParts(uid, new Set(results.map((it) => partKey(uid, it)).filter((key) => !again.includes(key))));
  // Words that changed are read as they are now.
  if (changed.length > 0) void queryClient.invalidateQueries({ queryKey: peopleKey });
  elsewhere(uid);
  return { again, stale: stale.map((it) => partKey(uid, it)) };
}

const warmed = new Set<string>();

/** Asks for the pictures of whoever comes next, once each, so they are there when they are shown. */
export function warmUp(urls: readonly (string | undefined)[]): void {
  for (const url of urls) {
    if (url === undefined || warmed.has(url)) continue;
    warmed.add(url);
    new Image().src = url;
  }
}

/** The pictures a card opens with. */
export const picturesOf = (item: AdminReviewItem | undefined): (string | undefined)[] => [
  ...(item?.parts ?? []).map((part) => (part.kind === 'photo' ? part.url : part.kind === 'video' ? part.posterUrl : undefined)),
  ...(item?.photos ?? []).map((photo) => photo.thumbUrl),
];
