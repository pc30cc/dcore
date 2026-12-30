import type { AccountStatus, AdminUserSummary } from '@app/shared';
import { BadgeCheck, CornerDownLeft, EyeOff, FlaskConical } from 'lucide-react';
import { Badge, StatusDot } from '@/components/ui/badge';
import { Kbd } from '@/components/ui/kbd';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { useSingleKeys } from '@/lib/singleKeys';
import { statusTone } from '@/lib/users';
import { cn } from '@/lib/utils';

const STATUS_VARIANT = { green: 'success', amber: 'warning', red: 'destructive', gray: 'muted', blue: 'info' } as const;

/** An account's state as a pill with its dot. */
export function StatusBadge({ status, className }: { status: AccountStatus; className?: string | undefined }) {
  const { t } = useI18n();
  return (
    <Badge variant={STATUS_VARIANT[statusTone[status]]} dot className={className}>
      {t(`status.account.${status}` as MessageKey)}
    </Badge>
  );
}

/**
 * How a person stands, in one word: the state of their account, and
 * «hidden» for an account that would otherwise look like any other (told
 * only to the roles that may know). Somebody in good standing gets a quiet
 * dot; whatever needs a look gets its colour.
 */
export function StandingWord({ person, className }: { person: Pick<AdminUserSummary, 'status' | 'shadowbanned'>; className?: string }) {
  const { t } = useI18n();
  if (person.shadowbanned && (person.status === 'active' || person.status === 'snoozed')) {
    return (
      <Badge variant="warning" dot className={className}>
        {t('user.badge.shadowbanned')}
      </Badge>
    );
  }
  if (person.status === 'active')
    return (
      <StatusDot tone="green" className={cn('text-[0.8125rem] text-secondary-foreground', className)}>
        {t('status.account.active')}
      </StatusDot>
    );
  return <StatusBadge status={person.status} className={className} />;
}

/** The marks a person carries besides the state: verified, shadowbanned (to the roles that see it), a test account. */
export function PersonMarks({ verified, shadowbanned, test }: { verified: boolean; shadowbanned: boolean; test: boolean }) {
  const { t } = useI18n();
  return (
    <>
      {verified && (
        <Badge>
          <BadgeCheck aria-hidden="true" />
          {t('user.badge.verified')}
        </Badge>
      )}
      {shadowbanned && (
        <Badge variant="warning">
          <EyeOff aria-hidden="true" />
          {t('user.badge.shadowbanned')}
        </Badge>
      )}
      {test && (
        <Badge variant="outline">
          <FlaskConical aria-hidden="true" />
          {t('user.badge.test')}
        </Badge>
      )}
    </>
  );
}

/** The keys of a list (J and K move, Enter opens) as key caps; the sentence for a screen reader, alone where the list is `quiet`. */
export function ListKeysHint({ className, quiet = false }: { className?: string; quiet?: boolean }) {
  const { t } = useI18n();
  // Turned off in the account menu: no keys, so no hint.
  if (!useSingleKeys()) return null;
  if (quiet) return <p className="sr-only">{t('listKeys.hint')}</p>;
  return (
    <p className={cn('items-center gap-3 text-xs text-muted-foreground', className)}>
      <span className="sr-only">{t('listKeys.hint')}</span>
      <span aria-hidden="true" className="inline-flex items-center gap-1.5">
        <Kbd>J</Kbd>
        <Kbd>K</Kbd>
        {t('palette.keys.move')}
      </span>
      <span aria-hidden="true" className="inline-flex items-center gap-1.5">
        <Kbd>
          <CornerDownLeft className="size-3" />
        </Kbd>
        {t('palette.keys.open')}
      </span>
    </p>
  );
}
