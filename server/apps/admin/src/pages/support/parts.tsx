import type { AdminSupportTag, SupportCategory, SupportClosedReason, SupportTicketStatus } from '@app/shared';
import { Badge, StatusDot } from '@/components/ui/badge';
import { useI18n } from '@/i18n/useI18n';
import { DUE_SOON_MS, formatDue, dueState, ticketStatusTone } from '@/lib/support';
import { cn } from '@/lib/utils';

/** The pieces the support pages share: a request's status, its due time, its category, its tags. */

/** A request's status; a closed one says who or what closed it ("Closed by the team"), in place of the bare word. */
export function TicketStatusDot({ status, closedReason, className }: { status: SupportTicketStatus; closedReason?: SupportClosedReason | undefined; className?: string }) {
  const { t } = useI18n();
  return (
    <StatusDot tone={ticketStatusTone[status]} className={cn(className)}>
      {status === 'closed' && closedReason ? t(`ticketClosed.${closedReason}`) : t(`ticketStatus.${status}`)}
    </StatusDot>
  );
}

/** When the team's answer is due: in words (never colour alone), red once late, amber within two hours; on one line. */
export function DueChip({ dueAt, now, className }: { dueAt: string; now: number; className?: string }) {
  const { t, locale } = useI18n();
  const due = dueState(dueAt, now);
  // Minutes only where they matter: within the amber two hours and once late.
  const time = formatDue(due.ms, locale, { minutes: due.overdue || due.ms < DUE_SOON_MS });
  return (
    <StatusDot tone={due.tone} className={cn('tabular-nums', due.overdue && 'font-medium text-destructive', className)}>
      <time dateTime={dueAt}>{due.overdue ? t('support.due.over', { time }) : t('support.due.in', { time })}</time>
    </StatusDot>
  );
}

export function CategoryBadge({ category, className }: { category: SupportCategory; className?: string }) {
  const { t } = useI18n();
  return (
    <Badge variant={category === 'safety' ? 'destructive' : 'secondary'} className={className}>
      {t(`supportCategory.${category}`)}
    </Badge>
  );
}

/** A request's tags by name (a turned-off one muted); ids the list does not know are left out. A long name is cut at its cell's edge, whole in its tooltip. */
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
