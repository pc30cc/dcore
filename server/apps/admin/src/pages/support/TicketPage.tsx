import type { AdminTicketDetail } from '@app/shared';
import { ArrowLeft, ArrowRight, ChevronDown, FlaskConical, Inbox, MoreHorizontal, UserCheck } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { PageHeader } from '@/components/layout/PageHeader';
import { setPageCrumb } from '@/components/layout/pageCrumb';
import { LoadError } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { Avatar } from '@/components/UserRef';
import { useI18n } from '@/i18n/useI18n';
import { focusContent } from '@/lib/dialogFocus';
import { factSeparator } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { useKeyboardRoom } from '@/lib/keyboard';
import { listState, useFromList } from '@/lib/listState';
import { planName } from '@/lib/people';
import { problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { can } from '@/lib/session';
import { storeTicket, supportKeys, ticketIdValid, ticketTitle, updateTicket, useIsTeam, useNextTicket, useNow, useTicket, type TicketChange } from '@/lib/support';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { savedToast } from '@/lib/users';
import { cn } from '@/lib/utils';
import { GiftDialog } from '../users/gift/GiftDialog';
import { CategoryBadge, TicketStatusBadge, Waits } from './parts';
import { Thread } from './Thread';
import { TicketComposer } from './TicketComposer';
import { TicketSide, type TicketSideProps } from './TicketSide';

/** On a phone the talk is the screen: from the bar over it to the bar under it, or to the keyboard. */
const PAGE = 'mx-auto grid max-w-6xl grid-cols-1 gap-6 max-lg:-mx-4 max-lg:-mt-5 max-lg:-mb-7 sm:max-lg:-mx-6 lg:-mb-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start';
/** As tall as what is left of the window, so that what is written stands at its foot and the talk moves inside it. */
const TALK =
  'group/talk flex min-w-0 flex-col overflow-hidden bg-card text-card-foreground h-[calc(100dvh-var(--shell-head)-var(--shell-foot)-max(var(--keyboard,0px),env(safe-area-inset-bottom)))] lg:sticky lg:top-[calc(var(--shell-head)+2rem)] lg:h-[calc(100dvh-var(--shell-head)-4rem-var(--keyboard,0px))] lg:min-h-[28rem] lg:rounded-2xl lg:border lg:shadow-card';

/**
 * `/support/:id`: the talk with one person, and beside it (on a phone behind
 * their name) who they are, their plan and what they bought last. Nobody
 * goes back to the list between two answers: the next one who waits is
 * offered here.
 */
export function TicketPage() {
  const { t } = useI18n();
  const { id = '' } = useParams();
  const ticket = useTicket(id);
  if (ticket.data) return <TicketView key={id} ticket={ticket.data} />;
  const code = ticket.isError ? asApiError(ticket.error).code : null;
  // A number nothing goes by, or one that is no number of a request at all: nothing to try again.
  if (!ticketIdValid(id) || code === 'not_found' || code === 'validation_failed') return <Missing />;
  if (ticket.isError)
    return (
      <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
        <PageHeader title={t('ticket.title')} />
        <LoadError error={ticket.error} onRetry={() => void ticket.refetch()} />
      </div>
    );
  return <Loading />;
}

function Missing() {
  const { t } = useI18n();
  const from = useFromList();
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader title={t('ticket.notFound')} />
      <div className="rounded-2xl border bg-card shadow-card">
        <EmptyState
          icon={Inbox}
          title={t('ticket.notFound')}
          action={
            <Button variant="outline" asChild>
              <Link to={`/support${from}`}>{t('ticket.next.back')}</Link>
            </Button>
          }
        />
      </div>
    </div>
  );
}

/** The talk's shape while it is read: nothing moves when it comes. */
function Loading() {
  const { t } = useI18n();
  return (
    <div className={PAGE} aria-busy="true">
      <h1 className="sr-only">{t('ticket.title')}</h1>
      <div className={TALK} aria-hidden="true">
        <div className="flex min-h-16 items-center gap-3 border-b px-4 sm:px-5">
          <Skeleton className="size-10 rounded-full lg:hidden" />
          <span className="grid flex-1 gap-2">
            <Skeleton className="h-4 w-44 max-w-full" />
            <Skeleton className="h-3 w-28" />
          </span>
        </div>
        <div className="grid flex-1 content-end gap-3 p-4 sm:px-5">
          <Skeleton className="h-16 w-3/5 justify-self-start rounded-xl" />
          <Skeleton className="h-12 w-1/2 justify-self-end rounded-xl" />
          <Skeleton className="h-20 w-2/3 justify-self-start rounded-xl" />
        </div>
        <div className="border-t p-4 sm:px-5">
          <Skeleton className="h-24 rounded-2xl" />
        </div>
      </div>
      <div className="grid content-start gap-4 max-lg:hidden" aria-hidden="true">
        <Skeleton className="h-64 rounded-2xl" />
        <Skeleton className="h-56 rounded-2xl" />
      </div>
    </div>
  );
}

/** A change of a request (its status, topic, tags, whose it is) from the state it was seen in; a refusal is worded, and the request read again. */
function useTicketChange(ticket: AdminTicketDetail) {
  const [busy, setBusy] = useState(false);
  async function change(body: Omit<TicketChange, 'rev'>): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    try {
      const result = await updateTicket(ticket.id, { rev: ticket.rev, ...body });
      storeTicket(result.ticket);
      // How it stands is seen in the talk itself; what was changed beside it is told.
      if (body.status === undefined || result.sideEffects === 'failed') savedToast(result.sideEffects);
      return true;
    } catch (error) {
      const failure = asApiError(error);
      showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
      // It moved, was closed or the account went meanwhile: the page shows it as it is now.
      if (failure.code === 'conflict') void queryClient.invalidateQueries({ queryKey: supportKeys.ticket(ticket.id) });
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, change };
}

function TicketView({ ticket }: { ticket: AdminTicketDetail }) {
  const { t } = useI18n();
  const { me } = useSession();
  const from = useFromList();
  const writer = can(me, 'support.write');
  const team = useIsTeam();
  const next = useNextTicket(ticket.id, from);
  const { busy, change } = useTicketChange(ticket);
  const [open, setOpen] = useState<'about' | 'gift' | null>(null);
  const title = ticketTitle(ticket, t);
  useKeyboardRoom();
  // The bar over the page ends with what the talk is about: on a phone it is all of its head while one writes.
  useEffect(() => {
    setPageCrumb(title);
    return () => setPageCrumb(null);
  }, [title]);
  const side: TicketSideProps = { ticket, team, writer, busy, change, onGift: () => setOpen('gift') };
  const nextTo = next.next && `/support/${next.next.id}`;
  return (
    <div className={PAGE}>
      <section data-slot="talk" aria-label={title} className={TALK}>
        <Head ticket={ticket} title={title} team={team} next={nextTo} from={from} writer={writer} busy={busy} change={change} onAbout={() => setOpen('about')} />
        <Thread ticket={ticket} team={team} />
        {writer && <TicketComposer ticket={ticket} next={next} from={from} busy={busy} onStatus={(status) => change({ status })} />}
      </section>
      <div className="max-lg:hidden">
        <TicketSide {...side} />
      </div>
      <Dialog open={open === 'about'} onOpenChange={(shown) => setOpen(shown ? 'about' : null)}>
        <DialogContent aria-describedby={undefined} onOpenAutoFocus={focusContent} className="gap-4 outline-none">
          <DialogHeader>
            <DialogTitle>{t('ticket.about')}</DialogTitle>
          </DialogHeader>
          <TicketSide {...side} flat />
        </DialogContent>
      </Dialog>
      {open === 'gift' && ticket.person && <GiftDialog person={{ ...ticket.user, plan: ticket.person.plan }} onClose={() => setOpen(null)} />}
    </div>
  );
}

/**
 * The talk's head. On a wide screen what it is about and how it stands; on
 * a phone the person, and a press on them opens all that is known. While
 * one writes over a phone's keyboard it steps aside for the talk.
 */
function Head({
  ticket,
  title,
  team,
  next,
  from,
  writer,
  busy,
  change,
  onAbout,
}: {
  ticket: AdminTicketDetail;
  title: string;
  team: boolean;
  next: string | null;
  from: string;
  writer: boolean;
  busy: boolean;
  change: TicketSideProps['change'];
  onAbout: () => void;
}) {
  const { t, dir, locale } = useI18n();
  const now = useNow();
  const Back = dir === 'rtl' ? ArrowRight : ArrowLeft;
  const plan = ticket.person?.plan;
  return (
    <header className="flex min-h-16 items-center gap-2 border-b py-2.5 ps-4 pe-2.5 group-has-[textarea:focus]/talk:max-lg:[@media(height<34rem)]:hidden sm:ps-5 sm:pe-3.5 lg:min-h-[4.5rem] lg:gap-3 lg:ps-3">
      <Button variant="ghost" size="icon" asChild className="max-lg:hidden">
        <Link to={`/support${from}`} aria-label={t('frame.back', { name: t('support.title') })} title={t('support.title')}>
          <Back aria-hidden="true" />
        </Link>
      </Button>
      <button type="button" aria-haspopup="dialog" onClick={onAbout} className="-ms-1.5 flex min-w-0 flex-1 items-center gap-3 rounded-xl px-1.5 py-0.5 text-start transition-colors duration-160 ease-standard hover:bg-accent lg:hidden">
        <Avatar url={ticket.user.photoUrl} size={40} />
        <span className="grid min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5">
            <bdi className="truncate text-[0.9375rem] leading-6 font-semibold">{ticket.user.name ?? t('users.noName')}</bdi>
            <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          </span>
          <span className="flex min-w-0 items-center text-[0.8125rem] leading-6 text-muted-foreground">
            {plan && (
              <span className="truncate whitespace-pre">
                {planName(plan, locale)}
                {factSeparator(locale)}
              </span>
            )}
            {ticket.status === 'open' ? <Waits ticket={ticket} now={now} className="shrink-0" /> : <span className="shrink-0">{t(`ticketStatus.${ticket.status}`)}</span>}
          </span>
        </span>
        {ticket.category === 'safety' && <CategoryBadge category={ticket.category} />}
      </button>
      <div className="grid min-w-0 flex-1 gap-1.5 max-lg:sr-only">
        {/* What the person wrote over it, up to 120 letters: two lines of it, never a wider page. */}
        <h1 className="text-card-title font-bold">
          <bdi className="line-clamp-2 w-fit max-w-full break-words" title={title}>
            {title}
          </bdi>
        </h1>
        <p className="flex flex-wrap items-center gap-1.5">
          {ticket.status === 'open' ? <Waits ticket={ticket} now={now} pill /> : <TicketStatusBadge status={ticket.status} closedReason={ticket.closedReason} />}
          {ticket.subject?.trim() && <CategoryBadge category={ticket.category} />}
          {ticket.test && (
            <Badge variant="outline">
              <FlaskConical aria-hidden="true" />
              {t('support.test')}
            </Badge>
          )}
          {team && ticket.assignee && (
            <Badge variant="outline">
              <UserCheck aria-hidden="true" />
              {t('ticket.assignedTo', { name: ticket.assignee.displayName })}
            </Badge>
          )}
        </p>
      </div>
      {next && (
        <Button variant="outline" asChild className="max-lg:hidden">
          <Link to={next} state={listState(from)}>
            {t('ticket.next')}
          </Link>
        </Button>
      )}
      <Menu ticket={ticket} team={team} next={next} from={from} writer={writer} busy={busy} change={change} />
    </header>
  );
}

/** What is done with a request now and then: it needs no answer or needs one still, whose it is, its end, its number. */
function Menu({ ticket, team, next, from, writer, busy, change }: { ticket: AdminTicketDetail; team: boolean; next: string | null; from: string; writer: boolean; busy: boolean; change: TicketSideProps['change'] }): ReactNode {
  const { t, dir } = useI18n();
  const { me } = useSession();
  const live = writer && ticket.status !== 'closed';
  const mine = me !== null && ticket.assignee?.id === me.id;
  return (
    <DropdownMenu dir={dir}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" disabled={busy} aria-label={t('ticket.more')} title={t('ticket.more')}>
          <MoreHorizontal aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        {next && (
          <DropdownMenuItem asChild className="lg:hidden">
            <Link to={next} state={listState(from)}>
              {t('ticket.next')}
            </Link>
          </DropdownMenuItem>
        )}
        {/* An erased account's request is only closed. */}
        {live && ticket.canReply && (
          <DropdownMenuItem onSelect={() => void change({ status: ticket.status === 'open' ? 'answered' : 'open' })}>{t(ticket.status === 'open' ? 'ticket.markWaiting' : 'ticket.markOpen')}</DropdownMenuItem>
        )}
        {live && ticket.canReply && team && me && <DropdownMenuItem onSelect={() => void change({ assignee: mine ? null : me.id })}>{t(mine ? 'ticket.unassign' : 'ticket.assignToMe')}</DropdownMenuItem>}
        {live && <DropdownMenuItem onSelect={() => void change({ status: 'closed' })}>{t('ticket.close')}</DropdownMenuItem>}
        <DropdownMenuSeparator className={cn('first:hidden', !live && 'lg:hidden')} />
        <DropdownMenuItem onSelect={() => void navigator.clipboard?.writeText(ticket.id).then(() => showToast((t) => t('common.copied')))}>{t('ticket.copyNumber')}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
