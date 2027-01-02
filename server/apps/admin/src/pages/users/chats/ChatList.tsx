import type { AdminChatRequest, AdminChatSummary } from '@app/shared';
import { Inbox, MessagesSquare } from 'lucide-react';
import { useId, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { LoadError } from '@/components/QueryState';
import { StatusDot } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { Avatar } from '@/components/UserRef';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { formatDate, joinFacts } from '@/lib/format';
import type { useUserChatRequests, useUserChats } from '@/lib/queries';
import { useNow } from '@/lib/support';
import { since } from '@/lib/when';
import { More } from '@/pages/revenue/GrantsLoading';
import { StatePill, type StateTone } from '@/pages/revenue/parts';
import { Fold, Folds } from '../Fold';
import { chatSearch, ChatBadges, messageCount, otherName, PageError } from './parts';

const CARD = 'overflow-hidden rounded-2xl border bg-card text-card-foreground shadow-card';

/** Somebody's conversations, the newest begun first: with whom, when it last moved, how many messages, and what is not usual about it. */
export function ChatList({
  chats,
  items,
  open,
  allHeld,
  onOpen,
}: {
  chats: ReturnType<typeof useUserChats>;
  items: readonly AdminChatSummary[];
  open: string | null;
  allHeld: boolean;
  onOpen: (id: string) => void;
}) {
  const { t } = useI18n();
  const state: unknown = useLocation().state;
  const partial = chats.data?.pages.some((page) => !page.streamComplete) ?? false;
  return (
    <section aria-label={t('chats.title')} className={CARD}>
      {partial && (
        <div className="border-b px-4 py-2.5 sm:px-5">
          <StatusDot tone="amber" className="text-xs whitespace-normal">
            {t('chats.listPartial')}
          </StatusDot>
        </div>
      )}
      {chats.isPending ? (
        <Waiting rows={4} />
      ) : chats.isError && items.length === 0 ? (
        <div className="p-4">
          <LoadError error={chats.error} onRetry={() => void chats.refetch()} />
        </div>
      ) : items.length === 0 ? (
        <EmptyState compact icon={MessagesSquare} title={t('chats.empty')} />
      ) : (
        <ul className="grid gap-0.5 p-1.5" aria-label={t('chats.title')}>
          {items.map((chat) => (
            <li key={chat.id} className="grid">
              <ChatRow chat={chat} open={chat.id === open} allHeld={allHeld} state={state} onOpen={onOpen} />
            </li>
          ))}
        </ul>
      )}
      {chats.isFetchNextPageError && <PageError error={chats.error} />}
      <More show={chats.hasNextPage} busy={chats.isFetchingNextPage} onMore={() => void chats.fetchNextPage()} />
    </section>
  );
}

function ChatRow({ chat, open, allHeld, state, onOpen }: { chat: AdminChatSummary; open: boolean; allHeld: boolean; state: unknown; onOpen: (id: string) => void }) {
  const { t, locale } = useI18n();
  const now = useNow();
  const name = otherName(chat.other, t);
  return (
    <Link
      to={{ search: chatSearch(chat.id) }}
      state={state}
      data-chat={chat.id}
      aria-current={open ? 'true' : undefined}
      onClick={() => onOpen(chat.id)}
      className="flex min-h-16 items-center gap-3.5 rounded-xl px-3 py-2.5 transition-colors duration-160 ease-standard hover:bg-accent aria-[current=true]:bg-primary-soft"
    >
      <Avatar url={chat.other.photoUrl} size={44} />
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="truncate text-[0.9375rem] leading-6 font-semibold" title={name}>
          <bdi>{name}</bdi>
        </span>
        <span className="text-[0.8125rem] leading-[1.6] text-muted-foreground">
          {chat.lastActivityAt && chat.messages.count > 0 ? joinFacts([since(chat.lastActivityAt, now, t), messageCount(chat, t)], locale) : t('chats.noneYet')}
        </span>
        <ChatBadges chat={chat} allHeld={allHeld} />
      </span>
    </Link>
  );
}

function Waiting({ rows }: { rows: number }) {
  const { t } = useI18n();
  return (
    <div className="grid gap-0.5 p-1.5" aria-busy="true">
      <span className="sr-only">{t('common.loading')}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} aria-hidden="true" className="flex min-h-16 items-center gap-3.5 px-3 py-2.5">
          <Skeleton className="size-11 rounded-full" />
          <span className="grid flex-1 gap-2">
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className="h-3 w-36 max-w-full" />
          </span>
        </div>
      ))}
    </div>
  );
}

// ─── Messages before a match ────────────────────────────────────────────

const TONE: Readonly<Record<AdminChatRequest['status'], StateTone>> = {
  pending: 'amber',
  accepted: 'green',
  declined: 'gray',
  expired: 'gray',
  withdrawn: 'gray',
};

/** What they wrote to people they had not matched with, and what such people wrote to them: under the conversations, open while there are few. */
export function RequestList({ requests }: { requests: ReturnType<typeof useUserChatRequests> }) {
  const { t } = useI18n();
  const heading = useId();
  const [open, setOpen] = useState(true);
  const items = requests.data?.pages.flatMap((page) => page.items) ?? [];
  // Nothing written before a match, or not known yet: no empty box for it.
  if (items.length === 0 && !requests.isError) return null;
  return (
    <Folds>
      <Fold icon={Inbox} title={<span id={heading}>{t('chats.requests.title')}</span>} hint={t('chats.requests.hint')} open={open} onToggle={() => setOpen(!open)}>
        {items.length === 0 ? (
          <div className="p-4">
            <LoadError error={requests.error} onRetry={() => void requests.refetch()} />
          </div>
        ) : (
          <ul className="divide-y" aria-labelledby={heading}>
            {items.map((request) => (
              <li key={request.id}>
                <RequestRow request={request} />
              </li>
            ))}
          </ul>
        )}
        {requests.isFetchNextPageError && <PageError error={requests.error} />}
        <More show={requests.hasNextPage} busy={requests.isFetchingNextPage} onMore={() => void requests.fetchNextPage()} />
      </Fold>
    </Folds>
  );
}

function RequestRow({ request }: { request: AdminChatRequest }) {
  const { t, locale } = useI18n();
  const name = <bdi>{otherName(request.other, t)}</bdi>;
  return (
    <div className="grid gap-2 px-4 py-3.5 text-sm sm:px-5">
      <div className="flex items-center gap-3">
        <Avatar url={request.other.photoUrl} size={36} />
        <span className="grid min-w-0 flex-1">
          <span className="text-xs leading-5 text-muted-foreground">{t(request.direction === 'sent' ? 'chats.requests.to' : 'chats.requests.from')}</span>
          {request.other.status === 'purged' ? (
            <span className="font-medium">{name}</span>
          ) : (
            <Link to={`/users/${request.other.id}`} className="w-fit max-w-full truncate rounded-sm font-semibold underline-offset-4 hover:underline">
              {name}
            </Link>
          )}
        </span>
        <StatePill tone={TONE[request.status]}>{t(`requestStatus.${request.status}` as MessageKey)}</StatePill>
      </div>
      <p dir="auto" className="rounded-xl bg-muted px-3.5 py-2.5 leading-relaxed break-words whitespace-pre-wrap">
        {request.body}
      </p>
      <p className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
        {joinFacts([t('chats.requests.sentAt', { date: formatDate(request.sentAt, locale) }), ...(request.decidedAt ? [t('chats.requests.endedAt', { date: formatDate(request.decidedAt, locale) })] : [])], locale)}
        {request.conversationId && (
          <Link to={{ search: chatSearch(request.conversationId) }} className="inline-flex min-h-8 items-center rounded-sm font-medium text-primary underline-offset-4 hover:underline max-sm:min-h-10">
            {t('chats.requests.open')}
          </Link>
        )}
      </p>
    </div>
  );
}
