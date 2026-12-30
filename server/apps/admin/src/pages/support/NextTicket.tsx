import type { AdminTicketSummary } from '@app/shared';
import { CheckCircle2, ChevronRight } from 'lucide-react';
import { Link } from 'react-router';
import { Avatar } from '@/components/UserRef';
import { useI18n } from '@/i18n/useI18n';
import { listState } from '@/lib/listState';
import { useNow } from '@/lib/support';
import { Waits } from './parts';

/** Who waits next, a press away, once this one no longer does; or that nobody does. */
export function NextTicket({ next, from }: { next: AdminTicketSummary | null; from: string }) {
  const { t } = useI18n();
  const now = useNow();
  if (!next)
    return (
      <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-xl bg-muted px-3.5 py-2.5 text-sm">
        <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden="true" />
        <span className="flex-1">{t('ticket.next.none')}</span>
        <Link to={`/support${from}`} className="inline-flex items-center rounded-sm font-medium text-primary underline-offset-4 hover:underline max-sm:min-h-10">
          {t('ticket.next.back')}
        </Link>
      </p>
    );
  return (
    <Link to={`/support/${next.id}`} state={listState(from)} className="flex min-h-14 items-center gap-3 rounded-xl bg-muted px-3.5 py-2 transition-colors duration-160 ease-standard hover:bg-accent">
      <Avatar url={next.user.photoUrl} size={36} />
      <span className="grid min-w-0 flex-1">
        <span className="text-xs leading-5 text-muted-foreground">{t('ticket.next')}</span>
        <span className="flex min-w-0 items-center gap-2">
          <bdi className="truncate text-[0.9375rem] leading-6 font-semibold">{next.user.name ?? t('users.noName')}</bdi>
          <Waits ticket={next} now={now} className="shrink-0" />
        </span>
      </span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground rtl:-scale-x-100" aria-hidden="true" />
    </Link>
  );
}
