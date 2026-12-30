import type { AdminAction } from '@app/shared';
import { Camera, DoorClosed, EyeOff, Hourglass, LogOut, ScanFace, Smartphone, TriangleAlert, Type, Undo2, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { IconChip, type Tone } from '@/components/ui/icon-chip';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { formatDate, joinFacts } from '@/lib/format';
import { reasonLabel, reasonlessKinds } from '@/lib/users';
import { cn } from '@/lib/utils';

/** The mark of each decision: a warning amber, what keeps somebody out red, the rest quiet. */
const LOOK: Readonly<Record<AdminAction['kind'], readonly [LucideIcon, Tone]>> = {
  warning: [TriangleAlert, 'amber'],
  suspension: [Hourglass, 'red'],
  ban: [DoorClosed, 'red'],
  shadowban: [EyeOff, 'neutral'],
  lift: [Undo2, 'neutral'],
  photo_rejected: [Camera, 'neutral'],
  text_rejected: [Type, 'neutral'],
  verification_revoked: [ScanFace, 'neutral'],
  device_ban: [Smartphone, 'neutral'],
  sessions_revoked: [LogOut, 'neutral'],
};

/** How long a decision keeps somebody out, or that it no longer does; nothing for one that has no length. */
function lengthOf(action: AdminAction, t: (key: MessageKey, values?: Record<string, string>) => string, day: (iso: string) => string): string | null {
  if (action.revokedAt) return t('moderation.lifted', { date: day(action.revokedAt) });
  if (action.kind !== 'suspension' && action.kind !== 'ban' && action.kind !== 'shadowban') return null;
  if (!action.endsAt) return t('common.permanent');
  return t(action.standing ? 'moderation.until' : 'moderation.ended', { date: day(action.endsAt) });
}

/**
 * One decision of the team about somebody, read in one glance: what it was
 * and for what, then when, how long and by whom. `children` stands under it
 * (what the person read of it).
 */
export function PenaltyLine({ action, className, children }: { action: AdminAction; className?: string; children?: ReactNode }) {
  const { t, locale } = useI18n();
  const [Icon, tone] = LOOK[action.kind];
  const day = (iso: string) => formatDate(iso, locale);
  const facts = [day(action.startsAt), lengthOf(action, t, day), action.admin ? t('moderation.by', { name: action.admin.displayName }) : t('common.automatic')];
  return (
    <div className={cn('flex min-w-0 gap-3', className)}>
      <IconChip icon={Icon} tone={action.revokedAt ? 'neutral' : tone} mirror={action.kind === 'lift'} className="mt-0.5" />
      <div className="grid min-w-0 flex-1 content-start gap-0.5">
        <p className="text-[0.9375rem] leading-6 font-semibold">
          {t(`kind.action.${action.kind}` as MessageKey)}
          {!reasonlessKinds.has(action.kind) && <span className="font-medium text-secondary-foreground">{t('moderation.for', { reason: t(reasonLabel(action)) })}</span>}
        </p>
        <p className="text-[0.8125rem] leading-5 text-muted-foreground">
          {joinFacts(
            facts.filter((fact) => fact !== null),
            locale,
          )}
        </p>
        {children}
      </div>
    </div>
  );
}

/** What was decided about somebody before, and what was said to them of it, the newest first. */
export function PenaltyList({ actions, className }: { actions: readonly AdminAction[]; className?: string }) {
  return (
    <ul className={cn('grid gap-4', className)}>
      {actions.map((action) => (
        <li key={action.id}>
          <PenaltyLine action={action}>
            {action.reasonText && (
              <p dir="auto" className="text-[0.8125rem] leading-6 whitespace-pre-wrap text-secondary-foreground">
                {action.reasonText}
              </p>
            )}
          </PenaltyLine>
        </li>
      ))}
    </ul>
  );
}
