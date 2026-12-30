import { z } from 'zod';
import { localeSchema } from './locale.js';

/**
 * A person's opening question («بهترین چای زندگیت کجا بود؟»): one line of
 * their own that is the first card of a new chat and stands over the field
 * when somebody writes to them (`/v1/me/opener`,
 * `GET /v1/profiles/{id}/opener`). Here: its longest length, its switch
 * (app_config `profile.opener`) and the questions the app offers to start
 * from (app_config `profile.opener_ideas`, edited on the panel's prompts
 * page).
 */

/** The longest question, in characters (code points, as `profile_openers.text` counts them). */
export const OPENER_MAX = 120;

/** The switch without a stored row: on. */
export const OPENER_DEFAULT = { enabled: true } as const;
export const openerSwitchSchema = z.object({ enabled: z.boolean() });
export type OpenerSwitch = z.infer<typeof openerSwitchSchema>;

/** How many questions the app offers. */
export const OPENER_IDEAS_COUNT = { min: 3, max: 6 } as const;

/** One question per locale; a Persian or an English one is required (the fallbacks every reader uses). */
const openerIdeaSchema = z
  .partialRecord(
    localeSchema,
    z
      .string()
      .trim()
      .min(1)
      .max(OPENER_MAX)
      .regex(/^[^\p{Cc}]*$/u, 'must not contain control characters'),
  )
  .refine((idea) => idea.fa !== undefined || idea.en !== undefined, 'a Persian or an English text is required');
export type OpenerIdea = z.infer<typeof openerIdeaSchema>;

export const openerIdeasSchema = z.array(openerIdeaSchema).min(OPENER_IDEAS_COUNT.min).max(OPENER_IDEAS_COUNT.max);

/** The questions offered until the panel saves its own. */
export const OPENER_IDEAS_DEFAULT: readonly { fa: string; en: string; tr: string }[] = [
  {
    fa: 'بهترین چای زندگیت کجا بود؟',
    en: 'Where did you have the best tea of your life?',
    tr: 'Hayatının en güzel çayını nerede içtin?',
  },
  {
    fa: 'اگه فردا تعطیل بود، کجا می\u200cرفتی؟',
    en: 'If tomorrow were a day off, where would you go?',
    tr: 'Yarın tatil olsa nereye giderdin?',
  },
  {
    fa: 'آخرین آهنگی که هی تکرارش کردی چی بود؟',
    en: 'Which song did you last play on repeat?',
    tr: 'En son hangi şarkıyı tekrar tekrar dinledin?',
  },
  {
    fa: 'اهل صبح زودی یا آخر شب؟',
    en: 'Early mornings or late nights?',
    tr: 'Sabahçı mısın, gececi mi?',
  },
  {
    fa: 'کدوم غذا همیشه حالت رو خوب می\u200cکنه؟',
    en: 'Which food always cheers you up?',
    tr: 'Hangi yemek keyfini hep yerine getirir?',
  },
  {
    fa: 'این هفته چی از ته دل خندوندت؟',
    en: 'What really made you laugh this week?',
    tr: 'Bu hafta seni en çok ne güldürdü?',
  },
];

/** A question as it is stored: one line, every run of white space one space. */
export function openerLine(input: string): string {
  return input.replace(/\s+/gu, ' ').trim();
}
