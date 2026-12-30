import type { AdminReviewDecide, AdminReviewDecision, AdminReviewItem, AdminReviewPart, AdminReviewPeople, AdminTextItem, Locale } from '@app/shared';
import { REVIEW_PEOPLE_PAGE } from '@app/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import type { MessageKey } from '@/i18n/messages';
import type { Translate } from '@/i18n/translate';
import { apiRequest } from './api';
import { listOf } from './format';
import { ApiError } from './http';
import { conflictText, videoConflictText } from './problemText';
import { reviewKeys } from './profileReviews';
import { changePages, queryClient, queryKeys } from './queries';
import { showToast } from './toast';
import { motionBehavior } from './useSelectedInView';
import { answerMark, type WordPart } from './words';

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

/** A recorded answer that waits is judged by the ear: where it stands on the card. */
export const voiceKey = (uid: string, position: number) => `voice:${uid}:${position}`;
/** One of somebody's waiting texts: where it stands on the card. */
export const wordKey = (uid: string, part: WordPart) => `word:${uid}:${part}`;
/** The same among what was read or heard: with what stands in it (`WordPiece.mark`), so that a text written anew was not read yet. */
export const readKey = (key: string, marks: readonly string[]) => [key, ...marks].join('\n');

export interface Unseen {
  photos: string[];
  clip: string | null;
  words: string[];
  voices: string[];
  /** Where the first of them is on the card ({@link partKey}); null: nothing is left to look at. */
  first: string | null;
}

export type Words = Pick<AdminTextItem, 'about' | 'job' | 'prompts' | 'opener'>;

/** Of somebody's waiting texts: those not read yet, and the recorded answers not played yet. */
function unreadOf(uid: string, { about, job, prompts, opener }: Words, seen: (key: string) => boolean, among: (part: WordPart) => boolean = () => true): Pick<Unseen, 'words' | 'voices'> {
  const answers = prompts.filter((prompt) => prompt.status === 'checking' && among(prompt.position));
  const parts: { part: WordPart; marks: string[] }[] = [
    { part: 'profile', marks: [about, job].flatMap((it) => (it?.state === 'checking' ? [it.text] : [])) },
    ...answers.map((prompt) => ({ part: prompt.position, marks: [answerMark(prompt)] })),
    { part: 'opener', marks: opener?.status === 'checking' ? [opener.text] : [] },
  ];
  return {
    words: parts.filter(({ part, marks }) => marks.length > 0 && among(part) && !seen(readKey(wordKey(uid, part), marks))).map(({ part }) => wordKey(uid, part)),
    voices: answers.filter((prompt) => prompt.voice?.url && !seen(readKey(voiceKey(uid, prompt.position), [answerMark(prompt)]))).map((prompt) => voiceKey(uid, prompt.position)),
  };
}

/** What of these parts still has to be looked at before they can be accepted together. */
export function unseenOf(uid: string, parts: readonly AdminReviewPart[], seen: (key: string) => boolean): Unseen {
  const photos: string[] = [];
  let clip: string | null = null;
  let unread: Pick<Unseen, 'words' | 'voices'> = { words: [], voices: [] };
  for (const part of parts) {
    const key = partKey(uid, part);
    if (part.kind === 'photo' && !seen(key)) photos.push(key);
    if (part.kind === 'video' && !seen(key)) clip = key;
    if (part.kind === 'text') unread = unreadOf(uid, part, seen);
  }
  return { photos, clip, ...unread, first: photos[0] ?? clip ?? unread.words[0] ?? unread.voices[0] ?? null };
}

/** The same of the texts alone (`among`: of some of them). */
export function unseenWords(uid: string, words: Words, seen: (key: string) => boolean, among?: (part: WordPart) => boolean): Unseen {
  const unread = unreadOf(uid, words, seen, among);
  return { photos: [], clip: null, ...unread, first: unread.words[0] ?? unread.voices[0] ?? null };
}

/** What is left to look at, in one line. */
export function unseenText({ photos, clip, words, voices }: Unseen, t: Translate, locale: Locale): string {
  const missing = [
    ...(photos.length > 0 ? [t('reviewPeople.photos', { count: photos.length })] : []),
    ...(clip ? [t('reviewPeople.clip')] : []),
    ...(words.length > 0 ? [t('reviewPeople.texts', { count: words.length })] : []),
  ];
  return [...(missing.length > 0 ? [t('reviewPeople.unseen', { what: listOf(missing, locale) })] : []), ...(voices.length > 0 ? [t('reviewPeople.unheard', { count: voices.length })] : [])].join(t('reviewPeople.and'));
}

/** Brings what still has to be looked at (`first` of {@link Unseen}) into view, with the focus on it. */
export function lookAt(card: Element | null, key: string): void {
  const target = card?.querySelector<HTMLElement>(`[data-look="${CSS.escape(key)}"]`);
  target?.scrollIntoView?.({ block: 'center', behavior: motionBehavior() });
  target?.focus({ preventScroll: true });
}

/** «All is well»: every part but the face check, which is a press of its own. */
export const acceptance = (parts: readonly AdminReviewPart[]): AdminReviewDecision[] => parts.flatMap(({ kind, id }) => (kind === 'face' ? [] : [{ kind, id, decision: 'approve' as const }]));

/** What the yes to all that is left is called: once a part was refused, it is one to the rest. */
export const yesOf = (parts: readonly { pressed: { reason: string | null } | null }[]): MessageKey => (parts.some((it) => it.pressed !== null && it.pressed.reason !== null) ? 'reviewPeople.rest' : 'reviewPeople.all');

/** Takes decided parts out of the people read, and whoever has nothing left waiting. Somebody who came with two pages stays as they were read last. */
export function dropParts(uid: string, keys: ReadonlySet<string>): void {
  changePages<AdminReviewPeople>(peopleKey, (pages) => {
    const read = pages.flatMap((page) => page.items).findLast((item) => item.user.id === uid);
    if (!read) return pages;
    const parts = read.parts.filter((part) => !keys.has(partKey(uid, part)));
    return pages.map((page) => ({
      ...page,
      items: page.items.flatMap((item): AdminReviewItem[] => {
        if (item.user.id !== uid) return [item];
        return item === read && parts.length > 0 ? [{ ...item, parts }] : [];
      }),
      waiting: Math.max(0, page.waiting - (parts.length > 0 ? 0 : 1)),
    }));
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
    const words = first?.kind === 'photo' ? conflictText : videoConflictText;
    showToast((t) => (first && words(new ApiError(409, 'conflict', '', [], { reason: first.why }), t)) ?? t('queue.alreadyDecided'), 'info', 8_000);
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
