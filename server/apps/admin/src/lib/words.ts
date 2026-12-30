import type { AdminCaughtTexts, AdminTextItem, Locale, TextState } from '@app/shared';
import type { Translate } from '@/i18n/translate';
import { localized } from './format';

/**
 * Somebody's words as they are judged: the about, the job, each answer
 * under the question it answers, the opening question. The about and the
 * job share one state, so they are refused together (`part`).
 */

/** What a refusal of words can name: the about with the job, an answer by its place, the opening question. */
export type WordPart = 'profile' | 'opener' | number;

export interface WordPiece {
  key: string;
  part: WordPart;
  /** What stands in it ({@link answerMark}): written anew it is another text, to be read again. */
  mark: string;
  /** The question over it. */
  label: string;
  text: string | null;
  voice?: AdminTextItem['prompts'][number]['voice'];
  state: TextState;
  /** Where the words of the banned list stand in it. */
  caught?: readonly (readonly [number, number])[] | undefined;
}

type Words = Pick<AdminTextItem, 'about' | 'job' | 'prompts' | 'opener'> & { caught?: AdminCaughtTexts | undefined };

/** An answer as it stands: to another question, in other words or recorded anew it is another one. (A recording by its file: its link is signed on every read.) */
export const answerMark = ({ promptId, answer, voice }: AdminTextItem['prompts'][number]): string => `${promptId} ${answer ?? voice?.url?.split('?')[0] ?? ''}`;

export function wordPieces(words: Words, t: Translate, locale: Locale): WordPiece[] {
  const { about, job, prompts, opener, caught } = words;
  return [
    ...(about ? [{ key: 'about', part: 'profile' as const, mark: about.text, label: t('user.field.about'), text: about.text, state: about.state, caught: caught?.about }] : []),
    ...(job ? [{ key: 'job', part: 'profile' as const, mark: job.text, label: t('user.field.job'), text: job.text, state: job.state, caught: caught?.job }] : []),
    ...prompts.map((prompt) => ({
      key: `prompt-${prompt.position}`,
      part: prompt.position,
      mark: answerMark(prompt),
      label: localized(prompt.question, locale, t('texts.part.prompt', { n: prompt.position + 1 })),
      text: prompt.answer,
      voice: prompt.voice,
      state: prompt.status,
      caught: caught?.prompts?.find((it) => it.position === prompt.position)?.ranges,
    })),
    ...(opener ? [{ key: 'opener', part: 'opener' as const, mark: opener.text, label: t('texts.part.opener'), text: opener.text, state: opener.status, caught: caught?.opener }] : []),
  ];
}

/** The parts of these pieces that wait, each once, in their order. */
export const waitingParts = (pieces: readonly WordPiece[]): WordPart[] => [...new Set(pieces.filter((piece) => piece.state === 'checking').map((piece) => piece.part))];

/** The parts refused, as the API takes them. */
export function refusedPieces(parts: readonly WordPart[]): { profile?: true; prompts?: number[]; opener?: true } {
  const prompts = parts.filter((part) => typeof part === 'number').sort((a, b) => a - b);
  return { ...(parts.includes('profile') ? { profile: true } : {}), ...(prompts.length > 0 ? { prompts } : {}), ...(parts.includes('opener') ? { opener: true } : {}) };
}
