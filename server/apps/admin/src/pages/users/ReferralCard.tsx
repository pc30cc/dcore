import type { AdminUserDetail } from '@app/shared';
import { Gift } from 'lucide-react';
import type { ReactNode } from 'react';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { UserRef } from '@/components/UserRef';
import { Badge } from '@/components/ui/badge';
import { useI18n } from '@/i18n/useI18n';
import { formatDate, formatNumber } from '@/lib/format';
import { referralRefusalWord, referralStatusWord, useUserReferral } from '@/lib/referrals';
import { SectionCard } from './SectionCard';

const STATUS_TONE = { pending: 'secondary', rewarded: 'success', refused: 'destructive', expired: 'muted' } as const;

/**
 * A person's invites on their page (for a reader of people and of the
 * growth pages): their own code, whose code they claimed and how that claim
 * stands, and how many claimed theirs (and of those, rewarded).
 */
export function ReferralCard({ user }: { user: AdminUserDetail }) {
  const { t, locale } = useI18n();
  const referral = useUserReferral(user.id, true);
  let body: ReactNode;
  if (referral.isError) {
    body = (
      <div className="p-4">
        <LoadError error={referral.error} onRetry={() => void referral.refetch()} />
      </div>
    );
  } else if (referral.isPending) {
    body = <TableSkeleton rows={3} />;
  } else {
    const r = referral.data;
    const by = r.invitedBy;
    body = (
      <dl className="grid px-5 py-2 text-sm">
        <Row label={t('referrals.user.code')}>
          {r.code ? (
            <span dir="ltr" className="font-mono">
              {r.code}
            </span>
          ) : (
            t('common.none')
          )}
        </Row>
        <Row label={t('referrals.user.invitedBy')}>
          {by ? (
            <span className="grid justify-items-end gap-1.5">
              <UserRef user={by.user} />
              <span className="flex flex-wrap items-center justify-end gap-1.5">
                <Badge variant={STATUS_TONE[by.status]} dot>
                  {t(referralStatusWord[by.status])}
                </Badge>
                {by.refuseReason && <span className="text-xs text-muted-foreground">{t(referralRefusalWord[by.refuseReason])}</span>}
              </span>
              <span className="text-xs text-muted-foreground">{t('referrals.user.claimedAt', { day: formatDate(by.claimedAt, locale) })}</span>
            </span>
          ) : (
            t('common.none')
          )}
        </Row>
        <Row label={t('referrals.user.invited')}>{formatNumber(r.invited, locale)}</Row>
        <Row label={t('referrals.user.rewarded')}>{formatNumber(r.rewarded, locale)}</Row>
      </dl>
    );
  }
  return (
    <SectionCard icon={Gift} title={t('referrals.user.title')} flush>
      {body}
    </SectionCard>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-4 border-b py-2 last:border-b-0">
      <dt className="shrink-0 text-[0.8125rem] text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-end font-medium">{children}</dd>
    </div>
  );
}
