import type { AdminChatMessage, AdminChatSummary, AdminUserDetail } from '@app/shared';
import { ArrowLeft, ArrowRight, Eye, EyeOff, ImageIcon, Mic, Phone, PhoneMissed, RefreshCw, SmilePlus, Undo2, Video } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import { ChatBubble, ChatLine } from '@/components/chat/ChatBubble';
import { LoadError } from '@/components/QueryState';
import { Badge, StatusDot } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Avatar } from '@/components/UserRef';
import type { MessageKey } from '@/i18n/messages';
import type { Translate } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { askPassAgain } from '@/lib/chatPass';
import { chatFilePath } from '@/lib/chatPass';
import { formatDate, formatDateTime, formatDuration, joinFacts } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { queryClient, queryKeys, useUserChat } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { ChatMedia } from './ChatMedia';
import { chatSearch, ChatBadges, messageCount, otherName, PageError } from './parts';

const QUOTE_MAX = 80;

/**
 * One conversation of somebody, its newest page first and older ones on
 * demand: the person whose page this is at the end, the other one at the
 * start. Photos, voices and GIFs are there as the two of them had them;
 * a view-once photo alone is only named.
 */
export function Conversation({
  user,
  conversationId,
  ready,
  known,
  takeFocus,
}: {
  user: AdminUserDetail;
  conversationId: string;
  /** The list has answered: the first page is read only then (no request for a person without conversations). */
  ready: boolean;
  /** The list's row, so the header shows before the first page arrives. */
  known: AdminChatSummary | undefined;
  /** Opened from the list on a phone: the conversation replaces the list, so it takes the focus. */
  takeFocus: boolean;
}) {
  const { t, locale } = useI18n();
  const query = useUserChat(user.id, conversationId, ready);
  const pages = useMemo(() => query.data?.pages ?? [], [query.data]);
  const chat = pages[0]?.conversation ?? known;
  const section = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const failure = query.isError ? asApiError(query.error) : null;
  const missing = failure !== null && pages.length === 0 && (failure.code === 'not_found' || failure.code === 'validation_failed');

  // The half hour ended before this was read: the door closes.
  const refused = failure?.reason === 'chat_pass_needed';
  useEffect(() => {
    if (refused) askPassAgain(user.id);
  }, [refused, user.id]);

  const items = useMemo(() => {
    const seen = new Set<string>();
    const out: AdminChatMessage[] = [];
    // Older pages first; each page is oldest first.
    for (const page of [...pages].reverse()) {
      for (const message of page.items) {
        if (seen.has(message.id)) continue;
        seen.add(message.id);
        out.push(message);
      }
    }
    return out;
  }, [pages]);
  const byId = useMemo(() => new Map(items.map((message) => [message.id, message])), [items]);
  const days = useMemo(() => {
    const groups: { label: string; items: AdminChatMessage[] }[] = [];
    for (const message of items) {
      const label = formatDate(message.at, locale);
      const last = groups.at(-1);
      if (last?.label === label) last.items.push(message);
      else groups.push({ label, items: [message] });
    }
    return groups;
  }, [items, locale]);

  // The first page opens at its newest message; an older page goes on top without moving what is on screen.
  const shownPages = useRef(0);
  const shownHeight = useRef(0);
  useLayoutEffect(() => {
    const box = scroller.current;
    if (box) {
      if (shownPages.current === 0 && pages.length > 0) box.scrollTop = box.scrollHeight;
      else if (pages.length > shownPages.current) box.scrollTop += box.scrollHeight - shownHeight.current;
      shownHeight.current = box.scrollHeight;
    }
    shownPages.current = box ? pages.length : 0;
  });

  // On a wide screen the pane fits under the page's head; on a phone it is as tall as the window. When it opens
  // partly out of view all the same, the page scrolls it into place (once), so its newest message shows.
  useEffect(() => {
    const element = section.current;
    if (!element) return;
    const box = element.getBoundingClientRect();
    if (box.top < 0 || box.bottom > window.innerHeight) element.scrollIntoView?.({ block: 'start' });
    if (takeFocus) element.focus({ preventScroll: true });
  }, [takeFocus]);

  const subjectName = user.name ?? t('users.noName');
  const name = chat ? otherName(chat.other, t) : '';
  // A page that could not read every message not saved yet says so; one that stopped early goes on with the next.
  const partial = pages.some((page) => page.stream === 'partial');
  const backlog = query.hasNextPage && pages.at(-1)?.stream === 'backlog';

  return (
    <section
      ref={section}
      tabIndex={-1}
      aria-label={chat ? t('chats.conversationWith', { name }) : t('chats.messages')}
      className="flex h-[calc(100dvh-var(--shell-head)-var(--shell-foot)-4.75rem)] max-h-[52rem] min-h-[24rem] min-w-0 scroll-mt-[calc(var(--shell-head)+3.75rem)] flex-col overflow-hidden rounded-2xl border bg-card text-card-foreground shadow-card outline-none lg:sticky lg:top-[calc(var(--shell-head)+3.75rem)] lg:h-[calc(100dvh-var(--shell-head)-5.5rem)]"
    >
      <header className="grid gap-2 border-b px-4 py-3.5 sm:px-5">
        <BackToList />
        {chat ? (
          <ConversationHeader chat={chat} allHeld={user.heldNow} fetching={query.isFetching && !query.isFetchingNextPage} onRefresh={() => void queryClient.resetQueries({ queryKey: queryKeys.userChat(user.id, conversationId) })} />
        ) : missing ? null : (
          <span className="flex items-center gap-3" aria-hidden="true">
            <Skeleton className="size-10 rounded-full" />
            <span className="grid gap-2">
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-3 w-24" />
            </span>
          </span>
        )}
        {partial && (
          <StatusDot tone="amber" className="text-xs whitespace-normal">
            {t('chats.partial')}
          </StatusDot>
        )}
      </header>
      {query.isPending ? (
        <div className="grid flex-1 content-end gap-3 p-4" aria-hidden="true">
          <Skeleton className="h-12 w-2/3 justify-self-start rounded-2xl" />
          <Skeleton className="h-10 w-1/2 justify-self-end rounded-2xl" />
          <Skeleton className="h-16 w-3/5 justify-self-start rounded-2xl" />
        </div>
      ) : missing ? (
        <p className="grid flex-1 place-items-center p-6 text-center text-sm text-muted-foreground">{t('chats.notFound')}</p>
      ) : pages.length === 0 ? (
        <div className="p-4">
          <LoadError error={query.error} onRetry={() => void query.refetch()} />
        </div>
      ) : (
        <div
          ref={scroller}
          role="region"
          aria-label={t('chats.messages')}
          tabIndex={0}
          className="flex-1 overflow-y-auto overscroll-contain px-3 py-5 outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--ring)]! sm:px-5"
        >
          <div className="grid gap-5">
            {query.hasNextPage ? (
              <div className="grid justify-items-center gap-1">
                {backlog && (
                  <StatusDot tone="amber" className="max-w-prose text-center text-xs whitespace-normal">
                    {t('chats.backlog')}
                  </StatusDot>
                )}
                <Button variant="outline" size="sm" onClick={() => void query.fetchNextPage()} disabled={query.isFetchingNextPage}>
                  {t('chats.loadOlder')}
                </Button>
                {query.isFetchNextPageError && <PageError error={query.error} />}
              </div>
            ) : (
              items.length > 0 && <p className="text-center text-xs text-muted-foreground">{t('chats.noOlder')}</p>
            )}
            {items.length === 0 ? (
              // Older pages may still hold messages (a page that stopped early): no "no messages" then.
              !query.hasNextPage && (
                <p className="py-10 text-center text-sm text-muted-foreground">
                  {chat?.retentionDays ? t('chats.retention', { days: chat.retentionDays }) : t('chats.noMessages')}
                </p>
              )
            ) : (
              days.map((group) => (
                <div key={group.label} className="grid gap-3">
                  <h3 className="flex items-center gap-3 text-xs font-medium text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">{group.label}</h3>
                  <ol className="grid gap-2.5">
                    {group.items.map((message) => (
                      <MessageItem key={message.id} message={message} file={chatFilePath(user.id, conversationId, message.id)} names={{ subject: subjectName, other: name }} byId={byId} />
                    ))}
                  </ol>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/** The way back to the list where the list is hidden (below `lg`). */
function BackToList() {
  const { t, dir } = useI18n();
  const state: unknown = useLocation().state;
  const Back = dir === 'rtl' ? ArrowRight : ArrowLeft;
  return (
    <Link to={{ search: chatSearch() }} state={state} className="-mt-1.5 inline-flex min-h-10 w-fit items-center gap-1.5 rounded-sm text-[0.8125rem] font-medium text-muted-foreground transition-colors hover:text-foreground lg:hidden">
      <Back className="size-4" aria-hidden="true" />
      {t('chats.back')}
    </Link>
  );
}

/** Who the other person is (their own page is a press away), how many messages and since when, how it ended, and a fresh read of its newest page. */
function ConversationHeader({ chat, allHeld, fetching, onRefresh }: { chat: AdminChatSummary; allHeld: boolean; fetching: boolean; onRefresh: () => void }) {
  const { t, locale } = useI18n();
  const name = otherName(chat.other, t);
  const title = (
    <span className="truncate" title={name}>
      <bdi>{name}</bdi>
    </span>
  );
  return (
    <div className="flex items-center gap-3">
      <Avatar url={chat.other.photoUrl} size={44} />
      <div className="grid min-w-0 flex-1 gap-1">
        <h2 className="text-card-title flex max-w-full min-w-0 font-bold">
          {chat.other.status === 'purged' ? (
            title
          ) : (
            <Link to={`/users/${chat.other.id}`} className="flex min-w-0 items-center rounded-sm underline-offset-4 hover:underline max-sm:min-h-10 max-sm:min-w-10">
              {title}
            </Link>
          )}
        </h2>
        <p className="text-[0.8125rem] leading-[1.6] text-muted-foreground">
          {joinFacts([t('chats.started', { date: formatDate(chat.startedAt, locale) }), ...(chat.messages.count > 0 ? [messageCount(chat, t)] : [])], locale)}
          {chat.endedAt && <span className="block">{t(chat.endedBy ? (`chats.endedBy.${chat.endedBy}` as MessageKey) : 'chats.ended', { date: formatDateTime(chat.endedAt, locale) })}</span>}
        </p>
        <ChatBadges chat={chat} allHeld={allHeld} />
      </div>
      <Button variant="outline" size="icon" className="self-start" onClick={onRefresh} disabled={fetching} aria-label={t('chats.refresh')} title={t('chats.refresh')}>
        <RefreshCw className={cn(fetching && 'animate-spin motion-reduce:animate-none')} aria-hidden="true" />
      </Button>
    </div>
  );
}

// ─── Messages ───────────────────────────────────────────────────────────

/** A view-once photo: only ever a card here (its file is opened once, by its recipient, in the app). */
const isViewOnce = (message: AdminChatMessage) => message.kind === 'image' && message.flags.includes('view_once');

function quoteOf(message: AdminChatMessage, t: Translate): string | null {
  if (isViewOnce(message)) return t('chats.media.viewOnce');
  if (message.kind === 'image') return t('chats.media.image');
  if (message.kind === 'voice') return t('chats.media.voice');
  if (message.body === null || message.body === '') return null;
  const points = Array.from(message.body);
  return points.length > QUOTE_MAX ? `${points.slice(0, QUOTE_MAX).join('')}…` : message.body;
}

function MessageItem({ message, file, names, byId }: { message: AdminChatMessage; /** Where a photo's or a voice's file is read. */ file: string; names: { subject: string; other: string }; byId: ReadonlyMap<string, AdminChatMessage> }) {
  const { t, locale } = useI18n();
  const name = message.from === 'subject' ? names.subject : names.other;
  const note = message.pending ? t('chats.pending') : undefined;

  if (message.kind === 'call') {
    const call = message.call;
    const Icon = call?.outcome === 'missed' ? PhoneMissed : call?.kind === 'video' ? Video : Phone;
    return (
      <ChatLine icon={Icon} at={message.at} timeOnly note={note}>
        <Worded
          text={(say) => {
            if (!call) return say('chats.call.unknown', { name });
            const what = say(call.kind === 'video' ? 'chats.call.video' : 'chats.call.audio', { name });
            const detail = call.outcome === 'completed' ? formatDuration(call.durationSeconds, locale) : say(`chats.call.${call.outcome}` as MessageKey);
            return say('chats.call.detail', { call: what, detail });
          }}
        />
      </ChatLine>
    );
  }
  if (message.kind === 'reaction') {
    const emoji = message.body ?? '';
    return (
      <ChatLine icon={SmilePlus} at={message.at} timeOnly note={note}>
        <Worded text={(say) => (emoji === '' ? say('chats.line.reactionRemoved', { name }) : say('chats.line.reaction', { name, emoji }))} />
      </ChatLine>
    );
  }
  if (message.kind === 'unsend') {
    const hidden = message.flags.includes('hidden');
    return (
      <ChatLine icon={hidden ? EyeOff : Undo2} mirror={!hidden} at={message.at} timeOnly note={note}>
        <Worded text={(say) => (hidden ? say('chats.line.hidden') : say('chats.line.unsend', { name }))} />
      </ChatLine>
    );
  }

  const removed = message.body === null && message.flags.includes('body_removed');
  // A text's reference is the message it answers; a GIF's is read as one only when that message is loaded
  // (a photo's or a voice message's reference is its upload, a like note's the item liked).
  const target = message.refId === null ? undefined : byId.get(message.refId);
  const reply = message.refId !== null && (message.kind === 'text' || (message.kind === 'gif' && target !== undefined));
  const quote = reply && target ? quoteOf(target, t) : null;
  const badges: ReactNode[] = [];
  if (message.unsentAt && !removed) {
    badges.push(
      <Badge key="unsent" variant="secondary">
        {t('chats.unsentAt', { date: formatDateTime(message.unsentAt, locale) })}
      </Badge>,
    );
  }
  if (message.shadowed) {
    badges.push(
      <Badge key="shadowed" variant="warning">
        {t('chats.shadowed')}
      </Badge>,
    );
  }

  let body: ReactNode = message.body;
  if (isViewOnce(message)) {
    body = (
      <span data-testid="view-once" className="inline-flex items-center gap-1.5 rounded-md border border-dashed border-border px-2.5 py-1.5 text-muted-foreground">
        <Eye className="size-4 shrink-0" aria-hidden="true" />
        {t('chats.media.viewOnce')}
      </span>
    );
  } else if (message.photo || message.voice || message.gif) {
    body = <ChatMedia message={message} file={file} />;
  } else if (!removed && (message.kind === 'image' || message.kind === 'voice')) {
    const Icon = message.kind === 'image' ? ImageIcon : Mic;
    body = (
      <span className="inline-flex items-center gap-1.5 text-muted-foreground">
        <Icon className="size-4 shrink-0" aria-hidden="true" />
        {t(message.kind === 'image' ? 'chats.media.image' : 'chats.media.voice')}
      </span>
    );
  } else if (removed) {
    body = <span className="text-muted-foreground">{message.unsentAt ? t('chats.unsentRemoved') : t('messageFlag.body_removed')}</span>;
  } else if (message.kind === 'gif' && message.body !== null) {
    body = (
      <span dir="ltr" className="font-mono text-xs break-all">
        {message.body}
      </span>
    );
  }

  return (
    <ChatBubble
      side={message.from === 'subject' ? 'end' : 'start'}
      tone={message.from === 'subject' ? 'end' : 'start'}
      label={<bdi>{name}</bdi>}
      kind={message.kind === 'image' || message.kind === 'voice' ? undefined : message.kind}
      flags={message.flags.filter((flag) => flag !== 'body_removed' && flag !== 'view_once')}
      badges={badges}
      quote={
        reply ? (
          <span className="grid gap-0.5 rounded-md border-s-2 border-primary/60 bg-card/70 px-2.5 py-1.5 text-xs text-muted-foreground">
            <span className="font-medium">{t('chats.reply')}</span>
            {quote && (
              <span dir="auto" className="line-clamp-2 break-words">
                {quote}
              </span>
            )}
          </span>
        ) : undefined
      }
      at={message.at}
      timeOnly
      note={note}
    >
      {body}
    </ChatBubble>
  );
}
