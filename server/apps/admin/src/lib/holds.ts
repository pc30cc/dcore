import type { AdminHold, LegalHoldKind, Locale } from '@app/shared';
import type { MessageKey } from '@/i18n/messages';
import type { Translate } from '@/i18n/translate';
import { formatDate } from './format';
import { nameOf } from './moderation';

/** Legal holds in the panel's words: what is kept, since when, and why. */

/** Why something is kept, as the end of a sentence. */
const BECAUSE: Readonly<Record<LegalHoldKind, MessageKey>> = {
  child_safety: 'holds.because.child_safety',
  threat: 'holds.because.threat',
  authority: 'holds.because.authority',
};

/** What a hold keeps: an account, a chat, or both. */
export function holdWhat(t: Translate, hold: Pick<AdminHold, 'user' | 'conversationId'>): string {
  if (!hold.user) return t('holds.what.chat');
  return t(hold.conversationId ? 'holds.what.both' : 'holds.what.account', { name: nameOf(t, hold.user) });
}

/** "The account of Nina is kept since 3 May, because somebody was threatened." */
export const holdSentence = (t: Translate, hold: AdminHold, locale: Locale): string => t('holds.says', { what: holdWhat(t, hold), date: formatDate(hold.createdAt, locale), why: t(BECAUSE[hold.kind]) });
