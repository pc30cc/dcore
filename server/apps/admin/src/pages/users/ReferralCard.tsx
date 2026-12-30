import type { AdminUserDetail } from '@app/shared';
import { Gift } from 'lucide-react';
import { LoadError } from '@/components/QueryState';
import { UserRef } from '@/components/UserRef';
import { Badge } from '@/components/ui/badge';
import { useI18n } from '@/i18n/useI18n';
import { formatDate, formatNumber } from '@/lib/format';
import { referralRefusalWord, referralStatusWord, useUserReferral } from '@/lib/referrals';
import { Fact, Facts } from './Facts';
import { SectionCard } from './SectionCard';

const STATUS_TONE = { pending: 'secondary', rewarded: 'success', refused: 'destructive', expired: 'muted' } as const;

/**
 * A person's invites on their page (for a reader of people and of the
 * growth pages), once there is something to say of them: their own code,
 * whose code they claimed and how that claim stands, and how many claimed
 * theirs (and of those, rewarded).
 */
export function ReferralCard({ user }: { user: AdminUserDetail }) {
  const { t, locale } = useI18n();
  const referral = useUserReferral(user.id, true);
  const r = referral.data;
  if (!r && !referral.isError) return null;
  if (r && !r.code && !r.invitedBy && r.invited === 0) return null;
  const by = r?.invitedBy;
  return (
    <SectionCard icon={Gift} title={t('referrals.user.title')} flush>
      {!r ? (
        <div className="p-4">
          <LoadError error={referral.error} onRetry={() => void referral.refetch()} />
        </div>
      ) : (
        <Facts>
          {r.code && (
            <Fact label={t('referrals.user.code')}>
              <span dir="ltr" className="font-mono">
                {r.code}
              </span>
            </Fact>
          )}
          {by && (
            <Fact label={t('referrals.user.invitedBy')}>
              <span className="grid justify-items-end gap-1.5">
                <UserRef user={by.user} />
                <span className="flex flex-wrap items-center justify-end gap-1.5">
                  <Badge variant={STATUS_TONE[by.status]} dot>
                    {t(referralStatusWord[by.status])}
                  </Badge>
                  {by.refuseReason && <span className="text-xs text-muted-foreground">{t(referralRefusalWord[by.refuseReason])}</span>}
                </span>
                <span className="text-xs font-normal text-muted-foreground">{t('referrals.user.claimedAt', { day: formatDate(by.claimedAt, locale) })}</span>
              </span>
            </Fact>
          )}
          <Fact label={t('referrals.user.invited')}>{formatNumber(r.invited, locale)}</Fact>
          {r.invited > 0 && <Fact label={t('referrals.user.rewarded')}>{formatNumber(r.rewarded, locale)}</Fact>}
        </Facts>
      )}
    </SectionCard>
  );
}
