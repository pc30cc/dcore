import type { AdminReportSummary, AdminUserDetail } from '@app/shared';
import { Flag } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Avatar } from '@/components/UserRef';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { joinFacts } from '@/lib/format';
import { useUserPages } from '@/lib/queries';
import { useNow } from '@/lib/support';
import { since } from '@/lib/when';
import { StatePill, type StateTone } from '@/pages/revenue/parts';
import { RecordList, ROW } from './parts';

const STATE: Readonly<Record<AdminReportSummary['status'], StateTone>> = {
  open: 'amber',
  in_review: 'blue',
  actioned: 'green',
  dismissed: 'gray',
  duplicate: 'gray',
};
type Side = 'received' | 'filed';

/** The complaints others made about somebody, and the ones they made; each opens its own page. */
export function Complaints({ user }: { user: AdminUserDetail }) {
  const { t, dir } = useI18n();
  const [side, setSide] = useState<Side>('received');
  return (
    <Tabs value={side} onValueChange={(value) => setSide(value as Side)} dir={dir} className="gap-0">
      <div className="border-b px-4 py-2 sm:px-5">
        <TabsList aria-label={t('user.record.reports')}>
          <TabsTrigger value="received">{t('user.reports.received')}</TabsTrigger>
          <TabsTrigger value="filed">{t('user.reports.filed')}</TabsTrigger>
        </TabsList>
      </div>
      <TabsContent value="received">{side === 'received' && <Side user={user} side="received" />}</TabsContent>
      <TabsContent value="filed">{side === 'filed' && <Side user={user} side="filed" />}</TabsContent>
    </Tabs>
  );
}

function Side({ user, side }: { user: AdminUserDetail; side: Side }) {
  const { t, locale } = useI18n();
  const now = useNow();
  const pages = useUserPages<AdminReportSummary>(user.id, 'reports', `/v1/admin/users/${user.id}/reports?side=${side}`, side);
  const items = pages.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <RecordList read={pages} icon={Flag} empty={t(side === 'received' ? 'user.reports.noneReceived' : 'user.reports.noneFiled')} count={items.length}>
      {items.map((report) => {
        const other = side === 'received' ? report.reporter : report.reported;
        return (
          <li key={report.id} className="grid">
            <Link to={`/moderation/reports/${report.id}`} className={`${ROW} transition-colors duration-160 ease-standard hover:bg-accent`}>
              <Avatar url={other?.photoUrl} size={40} />
              <span className="grid min-w-0 flex-1">
                <span className="text-sm leading-6 font-semibold">{t(`reportReason.${report.reason}` as MessageKey)}</span>
                <span className="text-[0.8125rem] leading-[1.6] text-muted-foreground">
                  {joinFacts([other ? t(side === 'received' ? 'user.reports.by' : 'user.reports.about', { name: other.name ?? t('users.noName') }) : t('common.automatic'), since(report.filedAt, now, t)], locale)}
                </span>
              </span>
              <StatePill tone={STATE[report.status]}>{t(`reportStatus.${report.status}` as MessageKey)}</StatePill>
            </Link>
          </li>
        );
      })}
    </RecordList>
  );
}
