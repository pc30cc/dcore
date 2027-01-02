import type { AdminChatSummary } from '@app/shared';
import { Badge } from '@/components/ui/badge';
import type { MessageKey } from '@/i18n/messages';
import type { Translate } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';

/** Who the other person of a conversation is: their name, or that the account is gone or never had one. */
// eslint-disable-next-line react-refresh/only-export-components
export function otherName(other: AdminChatSummary['other'], t: Translate): string {
  if (other.status === 'purged') return t('chats.deletedAccount');
  return other.name ?? t('users.noName');
}

/** The address of a conversation on the person's page; none: of the list. */
// eslint-disable-next-line react-refresh/only-export-components
export function chatSearch(conversationId?: string): string {
  return conversationId === undefined ? '?tab=chats' : `?tab=chats&c=${conversationId}`;
}

/** How many messages a conversation holds, as far as they could be counted. */
// eslint-disable-next-line react-refresh/only-export-components
export function messageCount(chat: AdminChatSummary, t: Translate): string {
  if (chat.messages.more) return t('chats.countMore', { count: chat.messages.count });
  // The read of the messages not saved yet stopped before them all: at least this many.
  if (!chat.countComplete) return t('chats.countAtLeast', { count: chat.messages.count });
  return t('chats.count', { count: chat.messages.count });
}

/**
 * What is not usual about a conversation: a complaint about it, how it
 * ended, whom it is hidden from, that it is kept for the law, that it began
 * with a message before a match. `allHeld`: the person whose chats these are
 * is under a hold, so all of them are, and the page's head says so once.
 */
export function ChatBadges({ chat, allHeld }: { chat: AdminChatSummary; allHeld: boolean }) {
  const { t } = useI18n();
  const hidden = chat.state === 'active' && chat.visibility;
  return (
    <span className="flex flex-wrap items-center gap-1.5 empty:hidden">
      {chat.reported && <Badge variant="destructive">{t('chats.reported')}</Badge>}
      {chat.state !== 'active' && <Badge variant="muted">{t(`chats.state.${chat.state}` as MessageKey)}</Badge>}
      {chat.held && !allHeld && <Badge variant="destructive">{t('user.badge.held')}</Badge>}
      {hidden && !hidden.otherSeesSubject && <Badge variant="warning">{t('chats.hiddenFromOther')}</Badge>}
      {hidden && !hidden.subjectSeesOther && <Badge variant="warning">{t('chats.hiddenFromSubject')}</Badge>}
      {chat.source === 'request' && <Badge variant="muted">{t('chats.fromRequest')}</Badge>}
    </span>
  );
}

/** A next page that did not come, under what is already there. */
export function PageError({ error }: { error: unknown }) {
  const failure = asApiError(error);
  return (
    <p role="alert" className="border-t px-4 py-2.5 text-center text-xs text-destructive">
      <Worded text={(t, lang) => problemText(failure, t, lang)} />
    </p>
  );
}
