import type { AdminUserDetail } from '@app/shared';
import { LifeBuoy } from 'lucide-react';
import { Link } from 'react-router';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useI18n } from '@/i18n/useI18n';
import { formatDateTime } from '@/lib/format';
import { ticketTitle, useUserTickets } from '@/lib/support';
import { CategoryBadge, TicketStatusDot } from '@/pages/support/parts';
import { Empty, More, Panel } from './RecordTabs';

/** A person's support requests, newest filed first; each opens its page. */
export function SupportTab({ user }: { user: AdminUserDetail }) {
  const { t, locale } = useI18n();
  const pages = useUserTickets(user.id);
  const items = pages.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <Panel>
      {pages.isPending ? (
        <TableSkeleton rows={3} />
      ) : pages.isError && items.length === 0 ? (
        <div className="p-4">
          <LoadError error={pages.error} onRetry={() => void pages.refetch()} />
        </div>
      ) : items.length === 0 ? (
        <Empty icon={LifeBuoy} text={t('user.support.empty')} />
      ) : (
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>{t('support.col.request')}</TableHead>
              <TableHead className="hidden sm:table-cell">{t('support.col.status')}</TableHead>
              <TableHead className="hidden md:table-cell">{t('support.col.category')}</TableHead>
              <TableHead className="hidden md:table-cell">{t('support.col.assignee')}</TableHead>
              <TableHead className="hidden sm:table-cell">{t('support.col.activity')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((ticket) => (
              <TableRow key={ticket.id}>
                <TableCell className="max-w-0 min-w-40 whitespace-normal">
                  <Link to={`/support/${ticket.id}`} className="block rounded-md font-semibold break-words hover:underline">
                    <bdi>{ticketTitle(ticket, t)}</bdi>
                  </Link>
                  {/* On a phone the status sits under the title (its column is hidden). */}
                  <TicketStatusDot status={ticket.status} className="mt-1 text-xs sm:hidden" />
                </TableCell>
                <TableCell className="hidden sm:table-cell">
                  <TicketStatusDot status={ticket.status} />
                </TableCell>
                <TableCell className="hidden md:table-cell">
                  <CategoryBadge category={ticket.category} />
                </TableCell>
                <TableCell className="hidden text-sm md:table-cell">{ticket.assignee ? <bdi>{ticket.assignee.displayName}</bdi> : <span className="text-muted-foreground">{t('common.none')}</span>}</TableCell>
                <TableCell className="hidden text-sm whitespace-nowrap text-muted-foreground tabular-nums sm:table-cell">{formatDateTime(ticket.lastMessageAt, locale)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <More show={pages.hasNextPage} busy={pages.isFetchingNextPage} onMore={() => void pages.fetchNextPage()} />
    </Panel>
  );
}
