import type { AdminSupportTag, SupportCategory, SupportClosedReason, SupportTicketStatus } from '@app/shared';
import { Clock } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Badge, StatusDot } from '@/components/ui/badge';
import { useI18n } from '@/i18n/useI18n';
import { DUE_SOON_MS, formatDue, dueState, ticketStatusTone } from '@/lib/support';
import { cn } from '@/lib/utils';

/** The pieces the support pages share: a request's status, its due time, its category, its tags, a fact of its head. */

const TONE_VARIANT = {
  amber: 'warning',
  blue: 'info',
  gray: 'muted',
  red: 'destructive',
  green: 'success',
} as const;

function statusWords(status: SupportTicketStatus, closedReason: SupportClosedReason | undefined, t: ReturnType<typeof useI18n>['t']): string {
  return status === 'closed' && closedReason ? t(`ticketClosed.${closedReason}`) : t(`ticketStatus.${status}`);
}

/** A request's status as a dot and a word (a line of a history); a closed one says who or what closed it. */
export function TicketStatusDot({ status, closedReason, className }: { status: SupportTicketStatus; closedReason?: SupportClosedReason | undefined; className?: string }) {
  const { t } = useI18n();
  return (
    <StatusDot tone={ticketStatusTone[status]} className={cn(className)}>
      {statusWords(status, closedReason, t)}
    </StatusDot>
  );
}

/** A request's status as a soft pill with its dot (a list's row, the page's head); a closed one says who or what closed it ("Closed by the team"). */
export function TicketStatusBadge({ status, closedReason, className }: { status: SupportTicketStatus; closedReason?: SupportClosedReason | undefined; className?: string }) {
  const { t } = useI18n();
  return (
    <Badge variant={TONE_VARIANT[ticketStatusTone[status]]} dot className={className}>
      {statusWords(status, closedReason, t)}
    </Badge>
  );
}

/** When the team's answer is due, as a pill: in words (never colour alone), red once late, amber within two hours; on one line. */
export function DueChip({ dueAt, now, className }: { dueAt: string; now: number; className?: string }) {
  const { t, locale } = useI18n();
  const due = dueState(dueAt, now);
  // Minutes only where they matter: within the amber two hours and once late.
  const time = formatDue(due.ms, locale, {
    minutes: due.overdue || due.ms < DUE_SOON_MS,
  });
  return (
    <Badge variant={TONE_VARIANT[due.tone]} className={cn('tabular-nums', due.overdue && 'font-semibold', className)}>
      <Clock aria-hidden="true" />
      <time dateTime={dueAt}>{due.overdue ? t('support.due.over', { time }) : t('support.due.in', { time })}</time>
    </Badge>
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

/** A marker no sentence holds: where a fact's value goes in its words. */
const SLOT = '';

/**
 * One fact of a page's head: a quiet icon, then the sentence with its value
 * in the stronger ink ("Opened **9 Nov, 19:40**"). `words` is the sentence
 * with its value's place (`t('ticket.language', { language })`): the value
 * lands wherever the language puts it.
 */
export function Fact({ icon: Icon, words, value, className }: { icon: LucideIcon; words?: (slot: string) => string; value: ReactNode; className?: string }) {
  const [before = '', after = ''] = words ? words(SLOT).split(SLOT) : [];
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1.5', className)}>
      <Icon className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
      <span className="min-w-0">
        {before}
        <span className="font-semibold text-secondary-foreground">{value}</span>
        {after}
      </span>
    </span>
  );
}
