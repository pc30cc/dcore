import type { AdminUserDetail } from '@app/shared';
import { ArrowLeft, ArrowRight, LockKeyholeOpen, MessagesSquare } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { useI18n } from '@/i18n/useI18n';
import { askPassAgain, useChatPass } from '@/lib/chatPass';
import { formatTime } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { useUser, useUserChatRequests, useUserChats } from '@/lib/queries';
import { showToast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { ChatGate } from './ChatGate';
import { ChatList, RequestList } from './ChatList';
import { Conversation } from './Conversation';

const CONVERSATION_ID = /^[1-9][0-9]{0,18}$/;
/** Tailwind's `lg`: from here the list and the conversation stand side by side. */
const WIDE = '(min-width: 64rem)';

/**
 * `/users/:id/chats`: what somebody wrote to others in private. The door is
 * closed until this admin says why they open it ({@link ChatGate}), and
 * nothing of the chats is read before that; then, for half an hour, they
 * are a list beside the conversation that is open (`?c=`), one or the other
 * on a phone. Every request but the opening is a read.
 */
export function ChatsPage() {
  const { t, locale, dir } = useI18n();
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const user = useUser(id);
  const pass = useChatPass(id, user.isSuccess);
  const name = user.data?.name ?? t('users.noName');
  const Back = dir === 'rtl' ? ArrowRight : ArrowLeft;
  const code = user.isError ? asApiError(user.error).code : null;
  const missing = code === 'not_found' || code === 'validation_failed';
  const until = pass.data?.until ?? null;
  const reading = until !== null && params.get('c') !== null;
  // The time ran out while the page was open: it says so, or the chats would just be gone.
  const wasOpen = useRef(false);
  const shut = pass.data?.until === null;
  useEffect(() => {
    if (shut && wasOpen.current) showToast((t) => t('chats.pass.ended'), 'info', 6_000);
    wasOpen.current = until !== null;
  }, [shut, until]);
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      {/* On a phone an open conversation has the screen to itself; its own head leads back to the list. */}
      <div className={cn(reading && 'max-lg:hidden')}>
        <PageHeader
          eyebrow={
            <Link to={missing ? '/users' : `/users/${id}?tab=activity`} className="inline-flex min-h-8 w-fit items-center gap-1.5 rounded-sm transition-colors hover:text-foreground max-sm:min-h-10">
              <Back className="size-4" aria-hidden="true" />
              {missing || !user.data ? t('users.title') : <bdi>{name}</bdi>}
            </Link>
          }
          title={missing ? t('user.notFound') : t('chats.title')}
          crumb={t('chats.title')}
          {...(until === null
            ? {}
            : {
                meta: (
                  <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    <span className="inline-flex items-center gap-2">
                      <LockKeyholeOpen className="size-4 shrink-0" aria-hidden="true" />
                      {t('chats.pass.open', { time: formatTime(until, locale) })}
                    </span>
                    {user.data?.heldNow && <Badge variant="destructive">{t('user.badge.held')}</Badge>}
                  </span>
                ),
              })}
        />
      </div>
      {missing ? null : user.isError && (!user.data || code === 'forbidden') ? (
        <LoadError error={user.error} onRetry={() => void user.refetch()} />
      ) : pass.isError && !pass.data ? (
        <LoadError error={pass.error} onRetry={() => void pass.refetch()} />
      ) : !user.data || !pass.data ? (
        <TableSkeleton rows={4} />
      ) : until === null ? (
        <ChatGate user={user.data} pass={pass.data} />
      ) : (
        <Chats user={user.data} />
      )}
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
          <div className="sticky top-20 hidden h-[calc(100dvh-15rem)] max-h-[52rem] min-h-[24rem] place-items-center rounded-2xl border border-dashed border-border-strong bg-card/60 lg:grid">
            <EmptyState icon={MessagesSquare} title={t('chats.unselected')} />
          </div>
        ) : (
          <Conversation key={open} user={user} conversationId={open} ready={!chats.isPending} known={items.find((chat) => chat.id === open)} takeFocus={focusOn === open} />
        ))}
    </div>
  );
}
