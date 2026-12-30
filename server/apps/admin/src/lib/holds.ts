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
function whatOf(t: Translate, hold: Pick<AdminHold, 'user' | 'conversationId'>): string {
  if (!hold.user) return t('holds.what.chat');
  return t(hold.conversationId ? 'holds.what.both' : 'holds.what.account', { name: nameOf(t, hold.user) });
}

/** "Kept since 3 May: the account of Nina, because somebody was threatened."; of one that ended, from when until when. */
export function holdSentence(t: Translate, hold: AdminHold, locale: Locale): string {
  const said = { what: whatOf(t, hold), date: formatDate(hold.createdAt, locale), why: t(BECAUSE[hold.kind]) };
  return hold.releasedAt ? t('holds.said', { ...said, end: formatDate(hold.releasedAt, locale) }) : t('holds.says', said);
}

/** What else is known of a hold: who placed or ended it, whose case it is, and which authority was told. */
export function holdFacts(t: Translate, hold: AdminHold, locale: Locale): string[] {
  const { filing, authorityRef: ours } = hold;
  const theirs = filing?.externalRef ?? null;
  return [
    hold.releasedAt ? hold.releasedBy && t('holds.endedBy', { name: hold.releasedBy.displayName }) : hold.createdBy ? t('holds.by', { name: hold.createdBy.displayName }) : t('holds.byApp'),
    // Without a complaint to open, the number is the only way to say which chat.
    !hold.user && !hold.reportId && hold.conversationId && t('holds.chatNumber', { id: hold.conversationId }),
    filing && t('holds.told', { date: formatDate(filing.filedAt, locale), authority: t(`authority.${filing.authority}` as MessageKey) }),
    ours && t('holds.case', { number: ours }),
    theirs && theirs !== ours && t('holds.case', { number: theirs }),
  ].filter((fact): fact is string => typeof fact === 'string' && fact !== '');
}
