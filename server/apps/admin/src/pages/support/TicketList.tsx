import type { AdminSupportTag, AdminTicketSummary } from '@app/shared';
import { ChevronRight, FlaskConical, UserCheck } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import { StatusDot } from '@/components/ui/badge';
import { Avatar } from '@/components/UserRef';
import { useI18n } from '@/i18n/useI18n';
import { formatDateTime } from '@/lib/format';
import { useListKeys } from '@/lib/listKeys';
import { listState } from '@/lib/listState';
import { lateness, useNow } from '@/lib/support';
import { cn } from '@/lib/utils';
import { since } from '@/lib/when';
import { CategoryBadge, TagChips, TicketStatusBadge, Waits } from './parts';

/**
 * Requests as a messenger shows its talks, a row each: who wrote, what it is
 * about, its last line, and at the end how long they have waited. A row
 * opens the talk. With `late` those who wait longer than the team promised
 * stand first, under a head of their own. With `mixed` (what a search found,
 * an admin's own requests) an answered or a closed one says that it is.
 */
export function TicketList({
  rows,
  label,
  tags,
  team,
  late = false,
  mixed = false,
}: {
  rows: readonly AdminTicketSummary[];
  label: string;
  tags: readonly AdminSupportTag[] | undefined;
  /** More than one person answers here: a row says whose it is. */
  team: boolean;
  late?: boolean;
  mixed?: boolean;
}) {
  const { t } = useI18n();
  const id = useId();
  // The talk goes back to this list as it is now, and on to the next of it.
  const state = listState(useLocation().search);
  const { rowProps } = useListKeys({ items: rows });
  const now = useNow();
  const row = (ticket: AdminTicketSummary, index: number) => (
    <li key={ticket.id} {...rowProps(index)} className="scroll-mt-32 data-active:bg-primary-soft">
      <TicketRow ticket={ticket} now={now} state={state} tags={tags} team={team} mixed={mixed} />
    </li>
  );
  const over = late ? rows.filter((ticket) => lateness(ticket, now) === 'late').length : 0;
  // Nobody waits too long: no heads, only the list.
  if (over === 0)
    return (
      <ul aria-label={label} className="divide-y">
        {rows.map(row)}
      </ul>
    );
  return (
    <div className="divide-y">
      <Head id={`${id}-late`}>
        <StatusDot tone="red" className="font-semibold text-destructive">
          {t('support.late')}
        </StatusDot>
      </Head>
      <ul aria-labelledby={`${id}-late`} className="divide-y">
        {rows.slice(0, over).map(row)}
      </ul>
      {over < rows.length && (
        <>
          <Head id={`${id}-time`}>{t('support.inTime')}</Head>
          <ul aria-labelledby={`${id}-time`} className="divide-y">
            {rows.slice(over).map((ticket, index) => row(ticket, over + index))}
          </ul>
        </>
      )}
    </div>
  );
}

function Head({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h2 id={id} className="flex min-h-9 items-center bg-muted/40 px-4 text-xs font-medium text-muted-foreground sm:px-5">
      {children}
    </h2>
  );
}

function TicketRow({ ticket, now, state, tags, team, mixed }: { ticket: AdminTicketSummary; now: number; state: unknown; tags: readonly AdminSupportTag[] | undefined; team: boolean; mixed: boolean }) {
  const { t } = useI18n();
  const subject = ticket.subject?.trim() || null;
  const danger = ticket.category === 'safety';
  // Without a subject the topic's word stands in for it, and is not said twice.
  const title = subject ?? (danger ? null : t(`supportCategory.${ticket.category}`));
  return (
    <Link
      to={`/support/${ticket.id}`}
      state={state}
      className="grid min-h-17 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3.5 px-4 py-3 transition-colors duration-160 ease-standard hover:bg-accent sm:px-5 md:grid-cols-[auto_minmax(0,1fr)_1rem]"
    >
      <Avatar url={ticket.user.photoUrl} size={44} className="max-md:self-start" />
      <span className="grid min-w-0 gap-0.5">
        <span className="flex min-w-0 items-center gap-2">
          <span dir="auto" title={ticket.user.name ?? undefined} className={cn('min-w-0 truncate text-[0.9375rem] leading-6 font-semibold', !ticket.user.name && 'font-medium text-muted-foreground')}>
            {ticket.user.name ?? t('users.noName')}
          </span>
          {ticket.test && <FlaskConical role="img" aria-label={t('support.test')} className="size-3.5 shrink-0 text-muted-foreground" />}
          {(danger || subject) && <CategoryBadge category={ticket.category} className={cn(!danger && 'max-md:hidden')} />}
          <TagChips ids={ticket.tags} tags={tags} className="flex-nowrap overflow-hidden max-lg:hidden" />
          <span className="ms-auto flex shrink-0 items-center gap-3 ps-1">
            {team && ticket.assignee && (
              <span className="inline-flex max-w-40 items-center gap-1.5 text-[0.8125rem] text-muted-foreground max-lg:hidden" title={t('ticket.assignedTo', { name: ticket.assignee.displayName })}>
                <UserCheck className="size-3.5 shrink-0" aria-hidden="true" />
                <bdi className="truncate">{ticket.assignee.displayName}</bdi>
              </span>
            )}
            {/* As wide in every row, so that whose they are stand under each other. */}
            <span className="flex justify-end lg:min-w-32">
              <Moment ticket={ticket} now={now} mixed={mixed} />
            </span>
          </span>
        </span>
        <span className="grid min-w-0 text-[0.8125rem] leading-[1.7] md:flex md:gap-x-2.5">
          {title && (
            <span className="truncate font-medium text-secondary-foreground md:max-w-[45%] md:shrink-0">
              <bdi>{title}</bdi>
            </span>
          )}
          {ticket.preview && (
            // The panel's direction for the line, the message's own inside it: a word before it never changes its order.
            <span className="truncate text-muted-foreground">
              {ticket.lastFrom === 'staff' && <span>{t('support.preview.staffPrefix')} </span>}
              <bdi>{ticket.preview}</bdi>
            </span>
          )}
        </span>
      </span>
      <ChevronRight className="size-4 text-muted-foreground max-md:hidden rtl:-scale-x-100" aria-hidden="true" />
    </Link>
  );
}

/** The end of a row: how long they wait; of an answered or a closed one when that was, and which of the two where a list holds both. */
function Moment({ ticket, now, mixed }: { ticket: AdminTicketSummary; now: number; mixed: boolean }) {
  const { t, locale } = useI18n();
  if (ticket.status === 'open') return <Waits ticket={ticket} now={now} />;
  if (mixed) return <TicketStatusBadge status={ticket.status} />;
  const at = ticket.closedAt ?? ticket.lastMessageAt;
  return (
    <time dateTime={at} title={formatDateTime(at, locale)} className="text-[0.8125rem] leading-6 whitespace-nowrap text-muted-foreground">
      {since(at, now, t)}
    </time>
  );
}
