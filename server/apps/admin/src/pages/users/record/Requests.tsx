import type { AdminUserDetail } from '@app/shared';
import { LifeBuoy } from 'lucide-react';
import { Link } from 'react-router';
import { useI18n } from '@/i18n/useI18n';
import { joinFacts } from '@/lib/format';
import { ticketTitle, useNow, useUserTickets } from '@/lib/support';
import { since } from '@/lib/when';
import { TicketStatusBadge } from '@/pages/support/parts';
import { RecordList, ROW } from './parts';

/** What somebody asked the team, newest first; each opens its talk. */
export function Requests({ user }: { user: AdminUserDetail }) {
  const { t, locale } = useI18n();
  const now = useNow();
  const pages = useUserTickets(user.id);
  const items = pages.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <RecordList read={pages} icon={LifeBuoy} empty={t('user.support.empty')} count={items.length}>
      {items.map((ticket) => (
        <li key={ticket.id} className="grid">
          <Link to={`/support/${ticket.id}`} className={`${ROW} transition-colors duration-160 ease-standard hover:bg-accent`}>
            <span className="grid min-w-0 flex-1">
              <bdi className="text-sm leading-6 font-semibold break-words">{ticketTitle(ticket, t)}</bdi>
              <span className="text-[0.8125rem] leading-[1.6] text-muted-foreground">
                {joinFacts([...(ticket.subject ? [t(`supportCategory.${ticket.category}`)] : []), since(ticket.lastMessageAt, now, t), ...(ticket.assignee ? [ticket.assignee.displayName] : [])], locale)}
              </span>
            </span>
            <TicketStatusBadge status={ticket.status} />
          </Link>
        </li>
      ))}
    </RecordList>
  );
}
