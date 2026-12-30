import type { AdminUserDetail, Permission } from '@app/shared';
import { Flag, Gavel, KeyRound, LifeBuoy, ScrollText, Smartphone, UserCog, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type ComponentType } from 'react';
import { Badge } from '@/components/ui/badge';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { formatNumber } from '@/lib/format';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';
import { recordParts, type RecordPart } from '@/lib/users';
import { Fold, Folds } from '../Fold';
import { Complaints } from '../record/Complaints';
import { Consents } from '../record/Consents';
import { Doings } from '../record/Doings';
import { Handsets } from '../record/Handsets';
import { Requests } from '../record/Requests';
import { SignIns } from '../record/SignIns';
import { ModerationTab } from './ModerationTab';

const PARTS: Readonly<Record<RecordPart, { icon: LucideIcon; needs?: Permission; body: ComponentType<{ user: AdminUserDetail }> }>> = {
  moderation: { icon: Gavel, body: ModerationTab },
  reports: { icon: Flag, needs: 'reports.read', body: Complaints },
  support: { icon: LifeBuoy, needs: 'support.read', body: Requests },
  devices: { icon: Smartphone, body: Handsets },
  sessions: { icon: KeyRound, body: SignIns },
  consents: { icon: ScrollText, body: Consents },
  audit: { icon: UserCog, needs: 'audit.read', body: Doings },
};

/** The part that has something to say today: a complaint nobody answered, or what stands against them. */
function pressing(user: AdminUserDetail, shown: readonly RecordPart[]): RecordPart | null {
  if (user.openReports.count > 0 && shown.includes('reports')) return 'reports';
  return user.standing.length > 0 ? 'moderation' : null;
}

/**
 * All that was ever written down about somebody, in parts that open on a
 * press: each is read when it is first opened, and more than one may be
 * open. The one that has something to say today is open already. The
 * address names the last one opened, and an address that names one goes to
 * it. A part this admin's role does not cover is not there.
 */
export function RecordTab({ user, part, onPart }: { user: AdminUserDetail; part: RecordPart | null; onPart: (part: RecordPart | null) => void }) {
  const { t } = useI18n();
  const { me } = useSession();
  const shown = recordParts.filter((it) => PARTS[it].needs === undefined || can(me, PARTS[it].needs));
  const asked = part !== null && shown.includes(part) ? part : null;
  const [open, setOpen] = useState<ReadonlySet<RecordPart>>(() => {
    const first = asked ?? pressing(user, shown);
    return new Set(first === null ? [] : [first]);
  });
  const arrival = useRef<HTMLElement>(null);
  // Somebody who came for one part finds it before them; one opened here is where they pressed.
  const [cameFor] = useState(asked);
  useEffect(() => {
    if (cameFor !== null && cameFor !== shown[0]) arrival.current?.scrollIntoView?.({ block: 'start' });
    // Once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function toggle(it: RecordPart) {
    const next = new Set(open);
    if (!next.delete(it)) next.add(it);
    setOpen(next);
    onPart(next.has(it) ? it : null);
  }

  return (
    <Folds>
      {shown.map((it) => {
        const { icon, body: Body } = PARTS[it];
        const waiting = it === 'reports' && user.openReports.count > 0;
        return (
          <Fold
            key={it}
            {...(it === cameFor ? { ref: arrival } : {})}
            icon={icon}
            title={t(`user.record.${it}` as MessageKey)}
            hint={t(`user.record.${it}.hint` as MessageKey)}
            aside={waiting && <OpenComplaints user={user} />}
            open={open.has(it)}
            onToggle={() => toggle(it)}
          >
            <Body user={user} />
          </Fold>
        );
      })}
    </Folds>
  );
}

/** How many complaints about somebody nobody has answered yet; `short` shows the number alone (a screen reader hears the words). */
export function OpenComplaints({ user, short = false }: { user: AdminUserDetail; short?: boolean }) {
  const { t, locale } = useI18n();
  const { count, more } = user.openReports;
  const words = t(more ? 'user.openReports.many' : 'user.openReports', { count });
  if (!short) return <Badge variant="destructive">{words}</Badge>;
  return (
    <Badge variant="destructive" className="px-1.5 tabular-nums">
      <span aria-hidden="true">{more ? t('user.openReports.more', { count }) : formatNumber(count, locale)}</span>
      <span className="sr-only">{words}</span>
    </Badge>
  );
}
