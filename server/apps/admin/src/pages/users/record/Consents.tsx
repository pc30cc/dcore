import type { AdminUserConsent, AdminUserDetail } from '@app/shared';
import { ScrollText } from 'lucide-react';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { formatDate, formatNumber, joinFacts } from '@/lib/format';
import { useUserTab } from '@/lib/queries';
import { StatePill } from '@/pages/revenue/parts';
import { RecordList, ROW } from './parts';

/** What somebody agreed to, which version of it and when, and what they took back. */
export function Consents({ user }: { user: AdminUserDetail }) {
  const { t, locale } = useI18n();
  const read = useUserTab<{ items: AdminUserConsent[] }>(user.id, 'consents', `/v1/admin/users/${user.id}/consents`);
  const items = read.data?.items ?? [];
  return (
    <RecordList read={read} icon={ScrollText} empty={t('consents.empty')} count={items.length}>
      {items.map((c) => (
        <li key={`${c.kind}-${c.version}`} className={ROW}>
          <span className="grid min-w-0 flex-1">
            <span className="text-sm leading-6 font-semibold">{t(`consentKind.${c.kind}` as MessageKey)}</span>
            <span className="text-[0.8125rem] leading-[1.6] text-muted-foreground">
              {joinFacts([t('consents.version', { version: formatNumber(c.version, locale) }), t('consents.accepted', { date: formatDate(c.acceptedAt, locale) })], locale)}
            </span>
          </span>
          {c.withdrawnAt && <StatePill tone="gray">{t('consents.withdrawn', { date: formatDate(c.withdrawnAt, locale) })}</StatePill>}
        </li>
      ))}
    </RecordList>
  );
}
