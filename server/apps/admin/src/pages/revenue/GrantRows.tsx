import { REVENUE_NOTE_MAX, type AdminGrant, type AdminGrantResult, type AdminUserRef, type AdminWalletAdjustment } from '@app/shared';
import { CalendarX2, Gem, PencilLine } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Field } from '@/components/form/Field';
import { Avatar } from '@/components/UserRef';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { IconChip } from '@/components/ui/icon-chip';
import { Textarea } from '@/components/ui/textarea';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { apiRequest } from '@/lib/api';
import { factSeparator, formatDate, formatNumber, joinFacts, unbreakable } from '@/lib/format';
import { giftText } from '@/lib/gifts';
import { giftsChanged, grantEndable, grantReason, grantShownEnd, grantTone } from '@/lib/grants';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { usePlans } from '@/lib/queries';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { StatePill, WalletItemChip } from './parts';

const DAY_MS = 86_400_000;

/** The columns of a wide page: the face, who, what, why, how it stands; the last one is there only in a list where something can be done. */
const COLUMNS = {
  who: { quiet: 'md:grid-cols-[2.75rem_minmax(0,0.8fr)_minmax(0,1.2fr)_minmax(0,1.3fr)_6rem]', acts: 'md:grid-cols-[2.75rem_minmax(0,0.8fr)_minmax(0,1.2fr)_minmax(0,1.3fr)_6rem_10.5rem]' },
  what: { quiet: 'md:grid-cols-[2.75rem_minmax(0,1.2fr)_minmax(0,1.4fr)_6rem]', acts: 'md:grid-cols-[2.75rem_minmax(0,1.2fr)_minmax(0,1.4fr)_6rem_10.5rem]' },
} as const;

interface GivenRowProps {
  user: AdminUserRef | null;
  icon: ReactNode;
  what: ReactNode;
  under: ReactNode;
  why: string | null;
  by: ReactNode;
  mark?: ReactNode;
  action?: ReactNode;
  /** Some row of this list has an action, so every row leaves its place. */
  acts?: boolean;
}

/**
 * One thing that was given: to whom (their face; on their own page the
 * thing's picture instead), what, for how long, why and by whom. A row on
 * a wide page, a card on a phone.
 */
export function GivenRow({ user, icon, what, under, why, by, mark, action, acts = false }: GivenRowProps) {
  const { t } = useI18n();
  const gone = user?.status === 'purged';
  const name = gone ? t('chats.deletedAccount') : (user?.name ?? t('users.noName'));
  return (
    <li
      className={cn(
        'grid grid-cols-[2.75rem_minmax(0,1fr)_auto] items-start gap-x-3.5 px-4 py-3.5 sm:px-5 md:min-h-17 md:items-center md:py-3',
        COLUMNS[user ? 'who' : 'what'][acts ? 'acts' : 'quiet'],
      )}
    >
      <span className={cn('grid size-11 place-items-center', user && 'max-md:row-span-3')}>{user ? <Avatar url={user.photoUrl} size={44} /> : icon}</span>
      {user &&
        (gone ? (
          <span className="truncate text-[0.9375rem] leading-6 font-medium text-muted-foreground">{name}</span>
        ) : (
          <Link to={`/users/${user.id}`} dir="auto" className={cn('flex w-fit max-w-full items-center rounded-sm text-[0.9375rem] leading-6 font-semibold hover:underline max-sm:-my-2 max-sm:min-h-10 max-sm:min-w-10', !user.name && 'font-medium text-muted-foreground')}>
            <span className="truncate">{name}</span>
          </Link>
        ))}
      <span className={cn('grid min-w-0', user && 'max-md:col-start-2 max-md:col-end-4')}>
        <span className={cn('leading-6 font-medium', user ? 'text-sm' : 'text-[0.9375rem] font-semibold')}>{what}</span>
        <span className="text-[0.8125rem] leading-[1.6] text-muted-foreground">{under}</span>
      </span>
      <span className="grid min-w-0 text-[0.8125rem] leading-[1.6] max-md:col-start-2 max-md:col-end-4 max-md:mt-1">
        {why && (
          <span dir="auto" title={why} className="line-clamp-2 w-fit max-w-full break-words text-secondary-foreground">
            {why}
          </span>
        )}
        <span className="text-muted-foreground">{by}</span>
      </span>
      {mark && <span className="justify-self-end max-md:col-start-3 max-md:row-start-1">{mark}</span>}
      {action && <span className="max-md:col-start-2 max-md:col-end-4 max-md:-ms-3 max-md:mt-1 md:col-start-[-2] md:justify-self-end">{action}</span>}
    </li>
  );
}

/** A grant's period; each date keeps its words together, so a narrow column breaks only between the two dates. */
function periodText(grant: AdminGrant, t: ReturnType<typeof useI18n>['t'], locale: ReturnType<typeof useI18n>['locale']): string {
  return t('grants.period', { from: unbreakable(formatDate(grant.startsAt, locale)), to: unbreakable(formatDate(grantShownEnd(grant), locale)) });
}

/** Days of a plan that were given; with billing.grant a running or coming one can be ended now. */
export function GrantRows({ rows, showPerson = true, canEnd }: { rows: readonly AdminGrant[]; showPerson?: boolean; canEnd: boolean }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const plans = usePlans(can(me, 'billing.read')).data?.items ?? [];
  const [ending, setEnding] = useState<AdminGrant | null>(null);
  const acts = canEnd && rows.some((grant) => grantEndable(grant.state));
  const textOf = (grant: AdminGrant) => giftText(t, { what: 'plan_days', plan: grant.plan, amount: Math.max(1, Math.round((Date.parse(grant.endsAt) - Date.parse(grant.startsAt)) / DAY_MS)) }, plans, locale);
  return (
    <>
      <ul className="divide-y">
        {rows.map((grant) => (
          <GivenRow
            key={grant.id}
            user={showPerson ? grant.user : null}
            icon={<IconChip icon={Gem} tone="violet" />}
            what={textOf(grant)}
            under={periodText(grant, t, locale)}
            why={grantReason(grant)}
            by={
              <>
                {grant.grantedBy && <bdi>{grant.grantedBy.displayName}</bdi>}
                {grant.state === 'revoked' && (
                  <span className="block">
                    {t('gift.row.endedEarly')} {joinFacts([...(grant.revokedBy ? [grant.revokedBy.displayName] : []), ...(grant.revokeReason ? [grant.revokeReason] : [])], locale)}
                  </span>
                )}
              </>
            }
            acts={acts}
            mark={<StatePill tone={grantTone[grant.state]}>{t(`grants.state.${grant.state}` as MessageKey)}</StatePill>}
            action={
              canEnd &&
              grantEndable(grant.state) && (
                <Button variant="ghost" size="sm" className="hover:bg-destructive-soft hover:text-destructive md:-me-2" onClick={() => setEnding(grant)}>
                  <CalendarX2 aria-hidden="true" />
                  {t('grants.end')}
                </Button>
              )
            }
          />
        ))}
      </ul>
      {ending && <EndGrantDialog key={ending.id} grant={ending} what={textOf(ending)} onClose={() => setEnding(null)} />}
    </>
  );
}

/** What was added to wallets by hand, or taken out of them: gifts, and corrections with their own mark. */
export function WalletRows({ rows, showPerson = true }: { rows: readonly AdminWalletAdjustment[]; showPerson?: boolean }) {
  const { t, locale } = useI18n();
  return (
    <ul className="divide-y">
      {rows.map((row) => {
        const gift = row.reason === 'gift';
        const n = Math.abs(row.delta);
        const item = t(`walletItem.${row.item}` as MessageKey);
        return (
          <GivenRow
            key={row.id}
            user={showPerson ? row.user : null}
            icon={<WalletItemChip item={row.item} />}
            what={gift ? giftText(t, { what: row.item, amount: n }, [], locale) : t(row.delta > 0 ? 'gift.row.added' : 'gift.row.taken', { item, n })}
            under={joinFacts([t('gift.row.after', { n: formatNumber(row.balanceAfter, locale) }), ...(row.store ? [t(`store.${row.store}` as MessageKey)] : [])], locale)}
            why={row.note}
            by={
              <>
                {row.admin && (
                  <>
                    <bdi>{row.admin.displayName}</bdi>
                    {factSeparator(locale)}
                  </>
                )}
                {formatDate(row.at, locale)}
              </>
            }
            mark={
              !gift && (
                <Badge variant="secondary">
                  <PencilLine aria-hidden="true" />
                  {t('walletAdjust.kind.correction')}
                </Badge>
              )
            }
          />
        );
      })}
    </ul>
  );
}

/** Ends a grant now, with the admin's reason (kept on the grant; the person never sees it). */
function EndGrantDialog({ grant, what, onClose }: { grant: AdminGrant; what: string; onClose: () => void }) {
  const { t, locale } = useI18n();
  const id = useId();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const name = grant.user.status === 'purged' ? t('chats.deletedAccount') : (grant.user.name ?? t('users.noName'));

  async function end() {
    if (busy || !reason.trim()) return;
    setBusy(true);
    try {
      const result = await apiRequest<AdminGrantResult>(`/v1/admin/grants/${grant.id}`, { method: 'DELETE', body: { reason: reason.trim() } });
      showToast((t) => t(result.sideEffects === 'failed' ? 'common.sideEffectsLate' : 'grants.ended'));
      giftsChanged(grant.user.id);
      onClose();
    } catch (error) {
      const failure = asApiError(error);
      showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
      if (failure.reason === 'grant_ended' || failure.status === 404) {
        giftsChanged(grant.user.id);
        onClose();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && !busy && onClose()}
      title={t('grants.end.title')}
      description={
        <>
          {/* Whose days and which: the person, the gift, its days. */}
          <span className="flex items-center gap-3 rounded-xl bg-muted px-3.5 py-3">
            <Avatar url={grant.user.photoUrl} size={40} />
            <span className="grid min-w-0">
              <bdi className="truncate font-semibold text-foreground">{name}</bdi>
              <span className="text-[0.8125rem] text-secondary-foreground">{joinFacts([what, periodText(grant, t, locale)], locale)}</span>
            </span>
          </span>
          <p>{t(grant.state === 'scheduled' ? 'grants.end.bodyScheduled' : 'grants.end.bodyActive')}</p>
        </>
      }
      confirmLabel={t('grants.end')}
      destructive
      busy={busy}
      confirmDisabled={!reason.trim()}
      onConfirm={() => void end()}
    >
      <Field id={`${id}-reason`} label={t('gift.why')} hint={t('gift.why.hint')}>
        {(control) => <Textarea {...control} dir="auto" rows={2} maxLength={REVENUE_NOTE_MAX} value={reason} onChange={(event) => setReason(event.target.value)} />}
      </Field>
    </ConfirmDialog>
  );
}
