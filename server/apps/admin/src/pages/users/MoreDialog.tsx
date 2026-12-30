import { BadgeX, Download, EyeOff, FlaskConical, LogOut, Pencil, ShieldAlert, ShieldOff, Trash2, TriangleAlert, type LucideIcon } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { focusContent } from '@/lib/dialogFocus';
import { cn } from '@/lib/utils';

/** What is rarely done with a person, or cannot be done lightly. */
export type MoreAction = 'warn' | 'suspend' | 'shadowban' | 'ban' | 'signOut' | 'rename' | 'unverify' | 'testOn' | 'testOff' | 'export' | 'delete';

const LOOK: Readonly<Record<MoreAction, { icon: LucideIcon; title: MessageKey; line: MessageKey; mirror?: boolean }>> = {
  warn: { icon: TriangleAlert, title: 'action.menu.warn', line: 'user.more.warn' },
  suspend: { icon: ShieldAlert, title: 'action.menu.suspend', line: 'user.more.suspend' },
  shadowban: { icon: EyeOff, title: 'action.menu.shadowban', line: 'user.more.shadowban' },
  ban: { icon: ShieldOff, title: 'action.menu.ban', line: 'user.more.ban' },
  signOut: { icon: LogOut, title: 'action.menu.signOut', line: 'user.more.signOut', mirror: true },
  rename: { icon: Pencil, title: 'action.menu.rename', line: 'user.more.rename' },
  unverify: { icon: BadgeX, title: 'user.unverify', line: 'user.more.unverify' },
  testOn: { icon: FlaskConical, title: 'user.testAccount.on', line: 'user.more.testOn' },
  testOff: { icon: FlaskConical, title: 'user.testAccount.off', line: 'user.more.testOff' },
  export: { icon: Download, title: 'action.menu.export', line: 'user.more.export' },
  delete: { icon: Trash2, title: 'action.menu.delete', line: 'user.more.delete' },
};

/** In groups: what answers a wrong, what tends the account, what ends it. */
const GROUPS: readonly (readonly MoreAction[])[] = [
  ['warn', 'suspend', 'shadowban', 'ban'],
  ['signOut', 'rename', 'unverify', 'testOn', 'testOff', 'export'],
  ['delete'],
];

/**
 * Behind «More» on a person's page: every other thing that can be done with
 * them, each with a line that says what it does to them before it is
 * chosen. Only what this admin may do is there. Choosing one asks what it
 * needs in a dialog of its own; nothing happens here.
 */
export function MoreDialog({ allowed, onChoose, onClose }: { allowed: ReadonlySet<MoreAction>; onChoose: (action: MoreAction) => void; onClose: () => void }) {
  const { t } = useI18n();
  const groups = GROUPS.map((group) => group.filter((action) => allowed.has(action))).filter((group) => group.length > 0);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent wide aria-describedby={undefined} onOpenAutoFocus={focusContent} className="gap-4 outline-none max-sm:px-3">
        <DialogHeader className="max-sm:px-3">
          <DialogTitle>{t('user.more.title')}</DialogTitle>
        </DialogHeader>
        <div className="grid divide-y">
          {groups.map((group) => (
            <ul key={group[0]} className="grid gap-x-3 py-2 first:pt-0 last:pb-0 sm:grid-cols-2">
              {group.map((action) => {
                const { icon: Icon, title, line, mirror = false } = LOOK[action];
                const last = action === 'delete';
                return (
                  <li key={action} className="grid">
                    <button type="button" onClick={() => onChoose(action)} className="flex min-h-16 items-start gap-3.5 rounded-xl px-3 py-2.5 text-start transition-colors duration-160 ease-standard hover:bg-accent">
                      <span className={cn('mt-0.5 grid size-9 shrink-0 place-items-center rounded-[11px] [&_svg]:size-[18px]', last ? 'bg-destructive-soft text-destructive' : 'bg-secondary text-secondary-foreground')}>
                        <Icon className={mirror ? 'rtl:-scale-x-100' : undefined} aria-hidden="true" />
                      </span>
                      <span className="grid min-w-0">
                        <span className={cn('text-[0.9375rem] leading-6 font-semibold', last && 'text-destructive')}>{t(title)}</span>
                        <span className="text-[0.8125rem] leading-[1.6] text-muted-foreground">{t(line)}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
