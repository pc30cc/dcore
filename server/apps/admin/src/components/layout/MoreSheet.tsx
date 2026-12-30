import { LogOut, ShieldCheck, UserRound } from 'lucide-react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useI18n } from '@/i18n/useI18n';
import { logout } from '@/lib/auth';
import { focusContent, useReturnFocus } from '@/lib/dialogFocus';
import type { Place } from '@/lib/sections';
import { waitingOf, type Waiting } from '@/lib/waiting';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { Preferences } from './Preferences';
import { WaitingPill } from './WaitingPill';

/**
 * Behind the bar's «More» on a phone: every place of the panel as a tile,
 * then the language, the theme and the admin's own account.
 */
export function MoreSheet({ open, onOpenChange, places, here, waiting }: { open: boolean; onOpenChange: (open: boolean) => void; places: readonly Place[]; here: Place | null; waiting: ReadonlyMap<string, Waiting> }) {
  const { t } = useI18n();
  const { me } = useSession();
  // The bar's button that opens it stands outside: it has the focus back when the sheet closes.
  const focus = useReturnFocus();
  const close = () => onOpenChange(false);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-shell-overlay=""
        aria-describedby={undefined}
        onOpenAutoFocus={(event) => {
          focus.onOpenAutoFocus();
          focusContent(event);
        }}
        onCloseAutoFocus={focus.onCloseAutoFocus}
        className="gap-5 outline-none max-sm:px-4.5 lg:hidden"
      >
        <DialogHeader>
          <DialogTitle>{t('frame.more.title')}</DialogTitle>
        </DialogHeader>
        <nav aria-label={t('frame.more.title')}>
          <ul className="grid grid-cols-3 gap-2.5">
            {places.map((place) => {
              const Icon = place.icon;
              const on = place.key === here?.key;
              const waits = waitingOf(place, waiting);
              return (
                <li key={place.key} className="grid">
                  <Link
                    to={`/${place.sections[0]?.path ?? ''}`}
                    aria-current={on ? 'true' : undefined}
                    onClick={close}
                    className={cn(
                      'relative grid content-start justify-items-center gap-2 rounded-2xl border bg-card px-1.5 pt-4 pb-3 text-center text-[0.8125rem] leading-5 font-semibold text-secondary-foreground shadow-card transition-[background-color,scale] duration-160 ease-standard hover:bg-accent active:scale-[0.98] dark:bg-muted',
                      on && 'border-primary-line bg-primary-soft text-primary dark:bg-primary-soft',
                    )}
                  >
                    <Icon className="size-6" strokeWidth={1.75} aria-hidden="true" />
                    <span>{t(place.label)}</span>
                    {waits && <WaitingPill waiting={waits} className="absolute end-2 top-2" />}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        <Preferences className="justify-between" />
        {me && (
          <div className="grid gap-1 border-t pt-4">
            <div className="flex items-center gap-3 pb-2">
              <span className="grid size-10 shrink-0 place-items-center rounded-full bg-primary-soft text-primary">
                <UserRound className="size-5" aria-hidden="true" />
              </span>
              <span className="grid min-w-0 leading-tight">
                <span className="truncate text-sm font-semibold">{me.displayName}</span>
                <span className="truncate text-xs text-muted-foreground" dir="ltr">
                  {me.email}
                </span>
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <Button variant="secondary" asChild className="max-sm:h-11">
                <Link to="/me/security" onClick={close}>
                  <ShieldCheck aria-hidden="true" />
                  {t('account.security')}
                </Link>
              </Button>
              <Button variant="secondary" className="max-sm:h-11" onClick={() => void logout()}>
                <LogOut className="rtl:-scale-x-100" aria-hidden="true" />
                {t('account.signOut')}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
