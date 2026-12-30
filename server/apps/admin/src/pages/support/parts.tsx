import type { AdminSupportTag, AdminTicketSummary, SupportCategory, SupportClosedReason, SupportTicketStatus } from '@app/shared';
import { Clock } from 'lucide-react';
import { Badge, StatusDot } from '@/components/ui/badge';
import { useI18n } from '@/i18n/useI18n';
import { formatDateTime } from '@/lib/format';
import { DUE_SOON_MS, dueState, formatDue, lateness, ticketStatusTone } from '@/lib/support';
import { cn } from '@/lib/utils';
import { howLong } from '@/lib/when';

/** The pieces the support pages share: how long somebody waits, a request's status, what it is about, its tags; and the due time of the complaints. */

/**
 * How long somebody has waited for an answer, in words: in red once that is
 * longer than the team promised, in amber when it soon will be, otherwise
 * as quiet as the words around it. A row of a list says it in ink alone, a
 * talk's head as a pill (`pill`). The promised time is its tooltip.
 */
export function Waits({ ticket, now, pill = false, className }: { ticket: Pick<AdminTicketSummary, 'waitingSince' | 'lastMessageAt' | 'dueAt'>; now: number; pill?: boolean; className?: string }) {
  const { t, locale } = useI18n();
  const late = lateness(ticket, now);
  const words = t('support.waits', { time: howLong(now - Date.parse(ticket.waitingSince ?? ticket.lastMessageAt), locale) });
  const title = ticket.dueAt ? t('support.dueAt', { time: formatDateTime(ticket.dueAt, locale) }) : undefined;
  if (pill)
    return (
      <Badge variant={late === 'late' ? 'destructive' : late === 'soon' ? 'warning' : 'secondary'} title={title} className={className}>
        <Clock aria-hidden="true" />
        {words}
      </Badge>
    );
  return (
    <span title={title} className={cn('text-[0.8125rem] leading-6 whitespace-nowrap', late === null ? 'text-muted-foreground' : cn('font-medium', late === 'late' ? 'text-destructive' : 'text-warning'), className)}>
      {words}
    </span>
  );
}

const TONE_VARIANT = { amber: 'warning', blue: 'info', gray: 'muted', red: 'destructive', green: 'success' } as const;

/** When an answer is due, as a pill: in words (never colour alone), red once late, amber within two hours; on one line. */
export function DueChip({ dueAt, now, className }: { dueAt: string; now: number; className?: string }) {
  const { t, locale } = useI18n();
  const due = dueState(dueAt, now);
  // Minutes only where they matter: within the amber two hours and once late.
  const time = formatDue(due.ms, locale, { minutes: due.overdue || due.ms < DUE_SOON_MS });
  return (
    <Badge variant={TONE_VARIANT[due.tone]} className={cn('tabular-nums', due.overdue && 'font-semibold', className)}>
      <Clock aria-hidden="true" />
      <time dateTime={dueAt}>{due.overdue ? t('support.due.over', { time }) : t('support.due.in', { time })}</time>
    </Badge>
  );
}

function statusWords(status: SupportTicketStatus, closedReason: SupportClosedReason | undefined, t: ReturnType<typeof useI18n>['t']): string {
  return status === 'closed' && closedReason ? t(`ticketClosed.${closedReason}`) : t(`ticketStatus.${status}`);
}

/** A request's status as a dot and a word (a line of its history); of a closed one, who or what closed it. */
export function TicketStatusDot({ status, closedReason, className }: { status: SupportTicketStatus; closedReason?: SupportClosedReason | undefined; className?: string }) {
  const { t } = useI18n();
  return (
    <StatusDot tone={ticketStatusTone[status]} className={cn(className)}>
      {statusWords(status, closedReason, t)}
    </StatusDot>
  );
}

/** A request's status as a soft pill with its dot. */
export function TicketStatusBadge({ status, closedReason, className }: { status: SupportTicketStatus; closedReason?: SupportClosedReason | undefined; className?: string }) {
  const { t } = useI18n();
  return (
    <Badge variant={TONE_VARIANT[ticketStatusTone[status]]} dot className={className}>
      {statusWords(status, closedReason, t)}
    </Badge>
  );
}

/** What a request is about; somebody's safety stands out. */
export function CategoryBadge({ category, className }: { category: SupportCategory; className?: string }) {
  const { t } = useI18n();
  return (
    <Badge variant={category === 'safety' ? 'destructive' : 'secondary'} className={className}>
      {t(`supportCategory.${category}`)}
    </Badge>
  );
}

/** A request's tags by name (a turned-off one muted); ids the list does not know are left out. */
export function TagChips({ ids, tags, className }: { ids: readonly number[]; tags: readonly AdminSupportTag[] | undefined; className?: string }) {
  const known = ids.map((id) => tags?.find((tag) => tag.id === id)).filter((tag): tag is AdminSupportTag => tag !== undefined);
  if (known.length === 0) return null;
  return (
    <span className={cn('flex min-w-0 flex-wrap gap-1', className)}>
      {known.map((tag) => (
        <Badge key={tag.id} variant={tag.active ? 'outline' : 'muted'} className="max-w-full font-normal" title={tag.name}>
          <bdi className="min-w-0 truncate">{tag.name}</bdi>
        </Badge>
      ))}
    </span>
  );
}
