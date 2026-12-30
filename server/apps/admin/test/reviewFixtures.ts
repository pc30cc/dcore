import type { AdminReviewDecide, AdminReviewDecideRequest, AdminReviewItem, AdminReviewPart, AdminReviewPeople } from '@app/shared';
import type { Call } from './panel';
import { person } from './moderationFixtures';

/** The people of `/moderation/people` as the admin API answers them. */

const HOUR = 3_600_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();

type Part<K extends AdminReviewPart['kind']> = Extract<AdminReviewPart, { kind: K }>;

export const photoPart = (id: string, position = 0, more: Partial<Part<'photo'>> = {}): Part<'photo'> => ({
  kind: 'photo',
  id,
  at: ago(3),
  position,
  modFlags: [],
  hasFace: true,
  width: 1080,
  height: 1350,
  url: `https://cdn.test/p/${id}-1080.webp`,
  thumbUrl: `https://cdn.test/p/${id}-320.webp`,
  ...more,
});

export const clipPart = (id: string, more: Partial<Part<'video'>> = {}): Part<'video'> => ({
  kind: 'video',
  id,
  at: ago(3),
  modFlags: [],
  durationMs: 10_000,
  width: 720,
  height: 1280,
  url: `https://cdn.test/pv/${id}.mp4`,
  posterUrl: `https://cdn.test/pv/${id}.webp`,
  ...more,
});

export const facePart = (id: string, more: Partial<Part<'face'>> = {}): Part<'face'> => ({ kind: 'face', id, at: ago(3), prompts: ['turn_right', 'smile'], durationMs: 5_000, expiresAt: ago(-160), ...more });

export const wordsPart = (id: string, more: Partial<Part<'text'>> = {}): Part<'text'> => ({
  kind: 'text',
  id,
  at: ago(3),
  about: { text: 'Find me on insta, I am rarely here', state: 'checking' },
  job: { text: 'Tailor', state: 'checking' },
  prompts: [{ position: 0, promptId: 4, question: { en: 'A good day', fa: 'یک روز خوب' }, answer: 'Rain and tea', status: 'checking' }],
  caught: { about: [[11, 16]] },
  ...more,
});

export const doorPart = (id: string, more: Partial<Part<'profile'>> = {}): Part<'profile'> => ({ kind: 'profile', id, at: ago(3), rounds: 1, decision: null, ...more });

/** Person `n` with these parts waiting. */
export function reviewed(n: number, parts: AdminReviewPart[], more: Partial<Omit<AdminReviewItem, 'user'>> & { user?: Partial<AdminReviewItem['user']> } = {}): AdminReviewItem {
  const { user, ...rest } = more;
  return {
    user: { ...person(n), age: 29, gender: 'woman', country: 'IR', verified: false, birthYear: { persian: 1376, gregorian: 1997 }, city: { en: 'Shiraz', fa: 'شیراز' }, joinedAt: ago(30), locale: 'fa', ...user },
    waitingSince: ago(3),
    parts,
    photos: [],
    ...rest,
  };
}

export const peoplePage = (items: AdminReviewItem[], waiting = items.length, nextCursor: string | null = null): AdminReviewPeople => ({ items, nextCursor, waiting, ...(items[0] ? { oldestAt: items[0].waitingSince } : {}) });

/** The answer to a decision: every part done, but for what `but` says of one (`kind:id`). */
export const decided =
  (but: Record<string, Partial<AdminReviewDecide['results'][number]>> = {}) =>
  (call: Call): AdminReviewDecide => ({
    results: (call.body as AdminReviewDecideRequest).parts.map(({ kind, id }) => ({ kind, id, outcome: 'done', sideEffects: 'done', ...but[`${kind}:${id}`] })),
  });

/** What the refusal sheets ask: the app's own words, and the photo rules. */
export const reasons = (dress = false) => ({
  moderation: [],
  photo: [{ reason: 'no_face', texts: { fa: 'چهره‌ات در عکس دیده نمی‌شود.', en: 'Your face is not in the photo.', tr: 'Yüzün görünmüyor.' } }],
  text: [],
  photoRules: { dress, alertMinutes: 120 },
});
