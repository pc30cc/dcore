import type { AdminAction, AdminUserDetail } from '@app/shared';
import { EyeOff, ShieldAlert, ShieldOff, TriangleAlert, Undo2, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { ActionDialog } from '@/components/moderation/ActionDialog';
import { Button } from '@/components/ui/button';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { formatDate, joinFacts } from '@/lib/format';
import { storeUser } from '@/lib/queries';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';
import { reasonLabel, savedToast } from '@/lib/users';
import { cn } from '@/lib/utils';

/** What stands against somebody, the heaviest first: how it is said, and the way back's own words. */
const KINDS: Readonly<Partial<Record<AdminAction['kind'], { icon: LucideIcon; is: MessageKey; back: MessageKey }>>> = {
  ban: { icon: ShieldOff, is: 'user.standing.ban', back: 'user.standing.ban.back' },
  suspension: { icon: ShieldAlert, is: 'user.standing.suspension', back: 'user.standing.suspension.back' },
  shadowban: { icon: EyeOff, is: 'user.standing.shadowban', back: 'user.standing.shadowban.back' },
  warning: { icon: TriangleAlert, is: 'user.standing.warning', back: 'user.standing.warning.back' },
};
const ORDER = Object.keys(KINDS);

/**
 * What holds a person back, right under who they are: that they are banned,
 * suspended or hidden, why, until when and by whom, each with its way back
 * for a role that may take it. Red for what keeps them out, amber for a
 * mere warning.
 */
export function StandingCard({ user }: { user: AdminUserDetail }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const [lifting, setLifting] = useState<AdminAction | null>(null);
  const standing = user.standing.filter((action) => KINDS[action.kind]).sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  if (standing.length === 0) return null;
  const mild = standing.every((action) => action.kind === 'warning');
  const mayLift = can(me, 'users.lift') && user.status !== 'deleted';
  return (
    <section aria-label={t('user.section.standing')} className={cn('overflow-hidden rounded-2xl border shadow-card', mild ? 'border-warning/25 bg-warning-soft' : 'border-destructive/25 bg-destructive-soft')}>
      <ul className={cn('divide-y', mild ? 'divide-warning/15' : 'divide-destructive/15')}>
        {standing.map((action) => {
          const { icon: Icon, is, back } = KINDS[action.kind]!;
          const until = action.kind === 'warning' ? formatDate(action.startsAt, locale) : action.endsAt ? t('user.standing.until', { date: formatDate(action.endsAt, locale) }) : t('user.standing.forever');
          return (
            <li key={action.id} className="flex flex-wrap items-center gap-x-3.5 gap-y-3 px-4 py-3.5 sm:px-5">
              <span className={cn('grid size-10 shrink-0 place-items-center rounded-xl bg-card [&_svg]:size-5', action.kind === 'warning' ? 'text-warning' : 'text-destructive')}>
                <Icon aria-hidden="true" />
              </span>
              <span className="grid min-w-0 flex-1 basis-48">
                <span className="text-[0.9375rem] leading-6 font-semibold text-foreground">{t(is)}</span>
                <span className="text-[0.8125rem] leading-[1.6] text-secondary-foreground">
                  {joinFacts([t(reasonLabel(action)), until, ...(action.admin ? [t('user.standing.by', { name: action.admin.displayName })] : [])], locale)}
                </span>
              </span>
              {mayLift && (
                <Button variant="outline" className="max-sm:w-full" onClick={() => setLifting(action)}>
                  <Undo2 className="rtl:-scale-x-100" aria-hidden="true" />
                  {t(back)}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {lifting && (
        <ActionDialog
          kind="lift"
          // The one that was pressed stands first: the dialog opens on it.
          user={{ ...user, standing: [lifting, ...user.standing.filter((action) => action.id !== lifting.id)] }}
          onClose={() => setLifting(null)}
          onDone={(result) => {
            setLifting(null);
            storeUser(result.user, ['moderation', 'audit']);
            savedToast(result.sideEffects);
          }}
        />
      )}
    </section>
  );
}
