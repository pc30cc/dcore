import type { AdminTicketDetail, AdminTicketMessage, Locale } from '@app/shared';
import {
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  CheckCircle2,
  ChevronUp,
  FlaskConical,
  Hash,
  Languages,
  MessagesSquare,
  MoreHorizontal,
  ShieldCheck,
  ShoppingBag,
  StickyNote,
  UserCheck,
  UserMinus,
  UserRound,
  Lock,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { ChatBubble } from '@/components/chat/ChatBubble';
import { CopyId } from '@/components/CopyId';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { Avatar } from '@/components/UserRef';
import { useI18n } from '@/i18n/useI18n';
import { formatDateTime, languageName } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { useFromList } from '@/lib/listState';
import { problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { can } from '@/lib/session';
import { storeTicket, supportKeys, ticketIdValid, ticketTitle, updateTicket, useNow, useTicket, useTicketMessages, type TicketChange } from '@/lib/support';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { savedToast } from '@/lib/users';
import { cn } from '@/lib/utils';
import { SectionCard } from '../users/SectionCard';
import { CategoryBadge, DueChip, Fact, TicketStatusBadge } from './parts';
import { TicketComposer } from './TicketComposer';
import { DetailsCard, HistoryCard, PersonCard } from './TicketSideCards';

/** `/support/:id`: one request, its conversation and internal notes, the composer, the person and the request's details. */
export function TicketPage() {
  const { t } = useI18n();
  const { id = '' } = useParams();
  const ticket = useTicket(id);
  if (ticket.isSuccess) return <TicketView ticket={ticket.data} />;
  const code = ticket.isError ? asApiError(ticket.error).code : null;
  // A number the API does not know, or one that is not a request number at all: nothing to retry.
  const missing = !ticketIdValid(id) || code === 'not_found' || code === 'validation_failed';
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        eyebrow={<BackToInbox />}
        crumb={t('ticket.crumb')}
        title={missing ? t('ticket.notFound') : ticket.isPending ? <Skeleton className="h-8 w-64" aria-hidden="true" /> : t('ticket.title')}
      />
      {!missing && ticket.isPending && <TicketSkeleton />}
      {ticket.isError && !missing && <LoadError error={ticket.error} onRetry={() => void ticket.refetch()} />}
    </div>
  );
}

/** The page's two columns while the request is read: the thread and the side cards as quiet blocks. */
function TicketSkeleton() {
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="rounded-xl border bg-card shadow-card">
        <TableSkeleton rows={5} />
      </div>
      <div className="hidden gap-4 lg:grid lg:content-start">
        <Skeleton className="h-44 rounded-xl" />
        <Skeleton className="h-56 rounded-xl" />
      </div>
    </div>
  );
}

function BackToInbox() {
  const { t, dir } = useI18n();
  const from = useFromList();
  const Back = dir === 'rtl' ? ArrowRight : ArrowLeft;
  return (
    <Link to={`/support${from}`} className="inline-flex items-center gap-1.5 rounded-sm transition-colors hover:text-foreground">
      <Back className="size-4" aria-hidden="true" />
      {t('support.title')}
    </Link>
  );
}

/** A change of a request (status, category, assignee, tags) from the rev it was read at; a refusal is worded and the request read again. */
function useTicketChange(ticket: AdminTicketDetail) {
  const [busy, setBusy] = useState(false);
  async function change(body: Omit<TicketChange, 'rev'>): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    try {
      const result = await updateTicket(ticket.id, {
        rev: ticket.rev,
        ...body,
      });
      storeTicket(result.ticket);
      savedToast(result.sideEffects);
      return true;
    } catch (error) {
      const failure = asApiError(error);
      showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
      // It moved, closed or the account went meanwhile: the page shows it as it is now.
      if (failure.code === 'conflict')
        void queryClient.invalidateQueries({
          queryKey: supportKeys.ticket(ticket.id),
        });
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, change };
}

function TicketView({ ticket }: { ticket: AdminTicketDetail }) {
  const { t, locale, dir } = useI18n();
  const { me } = useSession();
  const now = useNow();
  const writer = can(me, 'support.write');
  const { busy, change } = useTicketChange(ticket);
  const closed = ticket.status === 'closed';
  const mine = me !== null && ticket.assignee?.id === me.id;
  // An erased account's request can only be closed (and take notes).
  const live = ticket.canReply;

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        eyebrow={<BackToInbox />}
        crumb={t('ticket.crumb')}
        // The subject is what the person wrote (up to 120 characters): it wraps to two lines, never widens the page.
        title={
          <bdi className="line-clamp-2 break-words whitespace-normal" title={ticketTitle(ticket, t)}>
            {ticketTitle(ticket, t)}
          </bdi>
        }
        meta={
          <>
            {/* The request's state as pills, then its facts, each with its icon; the values in the stronger ink. */}
            <span className="flex flex-wrap items-center gap-1.5">
              <TicketStatusBadge status={ticket.status} closedReason={ticket.closedReason} />
              {ticket.status === 'open' && ticket.dueAt && <DueChip dueAt={ticket.dueAt} now={now} />}
              <CategoryBadge category={ticket.category} />
              {ticket.test && (
                <Badge variant="outline">
                  <FlaskConical aria-hidden="true" />
                  {t('support.test')}
                </Badge>
              )}
            </span>
            <Fact icon={CalendarDays} words={(time) => t('ticket.createdAt', { time })} value={formatDateTime(ticket.createdAt, locale)} />
            {ticket.assignee && <Fact icon={UserRound} words={(name) => t('ticket.assignedTo', { name })} value={<bdi>{ticket.assignee.displayName}</bdi>} />}
            {ticket.store && <Fact icon={ShoppingBag} value={t(`store.${ticket.store}`)} />}
            {ticket.locale && <Fact icon={Languages} words={(language) => t('ticket.language', { language })} value={languageName(ticket.locale, locale)} />}
            <span className="inline-flex items-center gap-1.5">
              <Hash className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              {t('ticket.number')}
              <CopyId value={ticket.id} />
            </span>
          </>
        }
        actions={
          writer && (
            <>
              {!closed && live && (
                <Button variant="outline" disabled={busy || me === null} onClick={() => void change({ assignee: mine ? null : me!.id })}>
                  {mine ? <UserMinus aria-hidden="true" /> : <UserCheck aria-hidden="true" />}
                  {mine ? t('ticket.unassign') : t('ticket.assignToMe')}
                </Button>
              )}
              {!closed && (
                <Button variant="outline" disabled={busy} onClick={() => void change({ status: 'closed' })}>
                  <CheckCircle2 aria-hidden="true" />
                  {t('ticket.close')}
                </Button>
              )}
              {!closed && live && (
                <DropdownMenu dir={dir}>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="icon" disabled={busy} aria-label={t('ticket.more')} title={t('ticket.more')}>
                      <MoreHorizontal aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="min-w-56">
                    {ticket.status === 'open' ? (
                      <DropdownMenuItem onSelect={() => void change({ status: 'answered' })}>{t('ticket.markWaiting')}</DropdownMenuItem>
                    ) : (
                      <DropdownMenuItem onSelect={() => void change({ status: 'open' })}>{t('ticket.markOpen')}</DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </>
          )
        }
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="grid min-w-0 content-start gap-4">
          <ThreadCard ticket={ticket} />
          {/* A closed request's Reopen lives in the composer's notice (the header has none). */}
          {writer && <TicketComposer ticket={ticket} onReopen={() => void change({ status: 'open' })} reopening={busy} />}
        </div>
        <div className="grid min-w-0 content-start gap-4">
          <PersonCard ticket={ticket} />
          <DetailsCard ticket={ticket} writer={writer} busy={busy} change={change} />
          <HistoryCard ticket={ticket} />
        </div>
      </div>
    </div>
  );
}

/** Messages by the day they were written, oldest first; the day's label in the panel's language and calendar. */
function byDay(messages: readonly AdminTicketMessage[], locale: Locale): { label: string; items: AdminTicketMessage[] }[] {
  const day = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' });
  const groups: { label: string; items: AdminTicketMessage[] }[] = [];
  for (const message of messages) {
    const label = day.format(new Date(message.at));
    const last = groups.at(-1);
    if (last?.label === label) last.items.push(message);
    else groups.push({ label, items: [message] });
  }
  return groups;
}

/** The conversation, oldest first and by day: the person at the start, the team at the end, internal notes in amber with their badge. */
function ThreadCard({ ticket }: { ticket: AdminTicketDetail }) {
  const { t, locale } = useI18n();
  const [older, setOlder] = useState(false);
  const pages = useTicketMessages(ticket.id, ticket.messagesCursor, older);
  const earlier = pages.data?.pages.flatMap((page) => page.items) ?? [];
  const seen = new Set<string>();
  // Newest first from the API (the page's 50, then the older pages); drawn oldest first.
  const all = [...ticket.messages, ...earlier].filter((message) => (seen.has(message.id) ? false : (seen.add(message.id), true))).reverse();
  const more = ticket.messagesCursor !== null && (!older || pages.hasNextPage);
  const person = ticket.user.name;

  return (
    <SectionCard title={t('ticket.thread')} icon={MessagesSquare}>
      {more && (
        <div className="text-center">
          <Button
            variant="ghost"
            size="sm"
            disabled={pages.isFetching}
            onClick={() => {
              if (!older) setOlder(true);
              else void pages.fetchNextPage();
            }}
          >
            <ChevronUp aria-hidden="true" />
            {t('ticket.loadOlder')}
          </Button>
        </div>
      )}
      {pages.isError && <LoadError error={pages.error} onRetry={() => void pages.refetch()} />}
      {byDay(all, locale).map((group) => (
        <div key={group.label} className="grid gap-4">
          <h3 className="flex items-center gap-3 text-xs font-medium text-muted-foreground tabular-nums before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
            {group.label}
          </h3>
          <ol className="grid gap-4">
            {group.items.map((message) => (
              <Bubble key={message.id} message={message} person={person} photo={ticket.user.photoUrl} />
            ))}
          </ol>
        </div>
      ))}
      {all.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">{t('common.none')}</p>}
    </SectionCard>
  );
}

/** A round mark beside a team member's bubble: the team's shield, or a note's page in amber. */
function Mark({ note, children }: { note: boolean; children: ReactNode }) {
  return (
    <span aria-hidden="true" className={cn('grid size-8 place-items-center rounded-full [&>svg]:size-4', note ? 'bg-warning-soft text-warning' : 'bg-primary-soft text-primary')}>
      {children}
    </span>
  );
}

function Bubble({ message, person, photo }: { message: AdminTicketMessage; person: string | null; photo: string | undefined }) {
  const { t } = useI18n();
  if (message.author.kind === 'user') {
    return (
      <ChatBubble side="start" tone="start" label={person ? <bdi>{person}</bdi> : t('ticket.author.person')} at={message.at} timeOnly avatar={<Avatar url={photo} size={32} />}>
        {message.body}
      </ChatBubble>
    );
  }
  const name = message.author.admin ? <bdi>{message.author.admin.displayName}</bdi> : t('ticket.author.staffGone');
  const note = message.kind === 'note';
  return (
    <ChatBubble
      side="end"
      tone={note ? 'note' : 'end'}
      label={name}
      badges={
        note && (
          <Badge variant="warning" className="min-h-5 px-2">
            <Lock aria-hidden="true" />
            {t('ticket.note')}
          </Badge>
        )
      }
      at={message.at}
      timeOnly
      avatar={<Mark note={note}>{note ? <StickyNote strokeWidth={1.75} /> : <ShieldCheck strokeWidth={1.75} />}</Mark>}
    >
      {message.body}
    </ChatBubble>
  );
}
