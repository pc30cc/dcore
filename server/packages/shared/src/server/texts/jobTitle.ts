import { normalisePatternText } from '../chat/cautions.js';

/** Fewest letters (`\p{L}`) a job title holds. */
export const JOB_TITLE_MIN_LETTERS = 2;

/** Words that are only a form of address, never a job on their own (compared lower-cased, after `normalisePatternText`). */
const TITLE_WORDS: ReadonlySet<string> = new Set(['mr', 'mrs', 'ms', 'dr', 'آقا', 'خانم', 'آقای', 'bay', 'bayan']);

/** Words a job title does not end with: a preposition or a conjunction left without what follows it. */
const DANGLING_WORDS: ReadonlySet<string> = new Set(['in', 'at', 'of', 'for', 'and', 'the', 'در', 'و', 'از', 'به', 'با', 've', 'ile']);

/** The words of a text: runs of letters, marks and digits, a zero-width non-joiner inside a word kept. */
function wordsOf(text: string): string[] {
  const words = normalisePatternText(text).toLowerCase().match(/[\p{L}\p{M}\p{N}\u200c]+/gu) ?? [];
  return words.map((w) => w.replace(/^\u200c+|\u200c+$/g, '')).filter((w) => w.length > 0);
}

/**
 * Why a job title is not a complete one, or null: `job_incomplete` when it
 * has fewer than {@link JOB_TITLE_MIN_LETTERS} letters, is only a form of
 * address (`Mr`, `Dr`, «خانم», `Bay`, ...) or ends with a word that waits
 * for another (`at`, «در», `ve`, ...). The text is the trimmed title.
 */
export function jobTitleProblem(text: string): 'job_incomplete' | null {
  const letters = normalisePatternText(text).match(/\p{L}/gu)?.length ?? 0;
  if (letters < JOB_TITLE_MIN_LETTERS) return 'job_incomplete';
  const words = wordsOf(text);
  if (words.length === 0) return 'job_incomplete';
  if (words.every((w) => TITLE_WORDS.has(w))) return 'job_incomplete';
  if (DANGLING_WORDS.has(words[words.length - 1]!)) return 'job_incomplete';
  return null;
}
