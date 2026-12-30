import type { AdminUserDetail, AdminUserSession } from '@app/shared';
import { KeyRound } from 'lucide-react';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { formatDate, formatDateTime, formatPlain, joinFacts } from '@/lib/format';
import { useUserTab } from '@/lib/queries';
import { useNow } from '@/lib/support';
import { since } from '@/lib/when';
import { StatePill } from '@/pages/revenue/parts';
import { RecordList, ROW } from './parts';

/** When and where somebody signed in, and how each of those ended. */
export function SignIns({ user }: { user: AdminUserDetail }) {
  const { t, locale } = useI18n();
  const now = useNow();
  const read = useUserTab<{ items: AdminUserSession[] }>(user.id, 'sessions', `/v1/admin/users/${user.id}/sessions`);
  const items = read.data?.items ?? [];
  return (
    <RecordList read={read} icon={KeyRound} empty={t('sessions.empty')} count={items.length}>
      {items.map((s) => (
        <li key={s.id} className={ROW}>
          <span className="grid min-w-0 flex-1">
            <span className="text-sm leading-6 font-semibold">{formatDateTime(s.createdAt, locale)}</span>
            <span className="text-[0.8125rem] leading-[1.6] text-muted-foreground">
              {joinFacts(
                [
                  t(`store.${s.store}` as MessageKey),
                  ...(s.appVersion === null ? [] : [t('sessions.version', { version: formatPlain(s.appVersion, locale) })]),
                  t(`sessionIntegrity.${s.integrity ?? 'none'}` as MessageKey),
                  ...(s.revokedAt ? [] : [t('sessions.used', { when: since(s.refreshedAt, now, t) })]),
                ],
                locale,
              )}
            </span>
          </span>
          {s.revokedAt ? (
            <span className="grid shrink-0 justify-items-end gap-1">
              <StatePill tone="gray">{s.revokeReason ? t(`revokeReason.${s.revokeReason}` as MessageKey) : t('sessions.over')}</StatePill>
              <span className="text-xs text-muted-foreground">{formatDate(s.revokedAt, locale)}</span>
            </span>
          ) : (
            <StatePill tone="green">{t('sessions.active')}</StatePill>
          )}
        </li>
      ))}
    </RecordList>
  );
}
