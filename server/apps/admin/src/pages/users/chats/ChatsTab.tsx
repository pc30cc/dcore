import type { AdminUserDetail } from '@app/shared';
import { LockKeyholeOpen, MessagesSquare } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { EmptyState } from '@/components/ui/empty-state';
import { useI18n } from '@/i18n/useI18n';
import { askPassAgain, useChatPass, useOwnPass } from '@/lib/chatPass';
import { formatTime } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { useUserChatRequests, useUserChats } from '@/lib/queries';
import { showToast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { ChatGate } from './ChatGate';
import { ChatList, RequestList } from './ChatList';
import { Conversation } from './Conversation';

const CONVERSATION_ID = /^[1-9][0-9]{0,18}$/;
/** Tailwind's `lg`: from here the list and the conversation stand side by side. */
const WIDE = '(min-width: 64rem)';

/**
 * What somebody wrote to others in private, a part of their page
 * (`?tab=chats`): a list beside the conversation that is open (`&c=`), one
 * or the other on a phone. The owner walks in, and that is written down by
 * itself; for anybody else the door is closed until they say why they open
 * it ({@link ChatGate}), and nothing of the chats is read before that.
 * Every request but the opening is a read.
 */
export function ChatsTab({ user }: { user: AdminUserDetail }) {
  const { t, locale } = useI18n();
  const pass = useChatPass(user.id, true);
  const own = useOwnPass(user.id, pass.data);
  const until = pass.data?.until ?? null;
  const mayWrite = pass.data?.mayWrite ?? false;
  // The time ran out while they were open: it says so, or the chats would just be gone.
  const wasOpen = useRef(false);
  const shut = pass.data?.until === null;
  useEffect(() => {
    if (shut && wasOpen.current && !mayWrite) showToast((t) => t('chats.pass.ended'), 'info', 6_000);
    wasOpen.current = until !== null;
  }, [shut, until, mayWrite]);
  if (pass.isError && !pass.data) return <LoadError error={pass.error} onRetry={() => void pass.refetch()} />;
  if (until === null && own.error !== null) return <LoadError error={own.error} onRetry={own.retry} />;
  if (!pass.data || (until === null && mayWrite)) return <TableSkeleton rows={4} />;
  if (until === null) return <ChatGate user={user} pass={pass.data} />;
  return (
    <div className="grid grid-cols-1 gap-4">
      {!mayWrite && (
        <p className="inline-flex items-center gap-2 text-[0.8125rem] text-muted-foreground">
          <LockKeyholeOpen className="size-4 shrink-0" aria-hidden="true" />
          {t('chats.pass.open', { time: formatTime(until, locale) })}
        </p>
      )}
      <Chats user={user} />
    </div>
  );
}

function Chats({ user }: { user: AdminUserDetail }) {
  const { t } = useI18n();
  const [params] = useSearchParams();
  const raw = params.get('c');
  const open = raw !== null && CONVERSATION_ID.test(raw) ? raw : null;
  const chats = useUserChats(user.id);
  const requests = useUserChatRequests(user.id);
  const items = useMemo(() => chats.data?.pages.flatMap((page) => page.items) ?? [], [chats.data]);
  const list = useRef<HTMLDivElement>(null);
  // A row opened on a phone moves the focus into the conversation that takes the list's place.
  const [focusOn, setFocusOn] = useState<string | null>(null);

  // The half hour ended while something was being read: the door closes.
  const refused = [chats.error, requests.error].some((error) => error !== null && asApiError(error).reason === 'chat_pass_needed');
  useEffect(() => {
    if (refused) askPassAgain(user.id);
  }, [refused, user.id]);

  // Back to the list on a phone: the focus goes back to the row that was open (its conversation is gone).
  const previous = useRef(open);
  useEffect(() => {
    const before = previous.current;
    previous.current = open;
    if (open !== null || before === null) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    list.current?.querySelector<HTMLElement>(`[data-chat="${before}"]`)?.focus();
  }, [open]);

  const none = chats.isSuccess && items.length === 0;
  // The conversation takes the list's place on a phone only while it is there.
  const pane = open !== null && !none;
  return (
    <div className={cn('grid grid-cols-1 gap-5', !none && 'lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] lg:items-start')}>
      <div ref={list} className={cn('grid min-w-0 gap-5', pane && 'max-lg:hidden')}>
        <ChatList chats={chats} items={items} open={open} allHeld={user.heldNow} onOpen={(id) => setFocusOn(window.matchMedia?.(WIDE).matches ? null : id)} />
        <RequestList requests={requests} />
      </div>
      {!none &&
        (open === null ? (
          <div className="sticky top-[calc(var(--shell-head)+3.75rem)] hidden h-[calc(100dvh-var(--shell-head)-5.5rem)] max-h-[52rem] min-h-[24rem] place-items-center rounded-2xl border border-dashed border-border-strong bg-card/60 lg:grid">
            <EmptyState icon={MessagesSquare} title={t('chats.unselected')} />
          </div>
        ) : (
          <Conversation key={open} user={user} conversationId={open} ready={!chats.isPending} known={items.find((chat) => chat.id === open)} takeFocus={focusOn === open} />
        ))}
    </div>
  );
}
