import type { AdminBulkKind } from '@app/shared';
import { Ban, CirclePause, Ellipsis, EyeOff, Gift, LogOut, TriangleAlert, X, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { BULK_USERS_MAX, BULK_USERS_MIN } from '@/lib/bulk';
import { keepsField } from '@/lib/keyboard';

/** Each bulk action by the word and the picture of the person page's own menu. */
const ACTIONS: Readonly<Record<AdminBulkKind, { label: MessageKey; icon: LucideIcon; hard?: true }>> = {
  warn: { label: 'action.menu.warn', icon: TriangleAlert },
  'revoke-sessions': { label: 'action.menu.signOut', icon: LogOut },
  shadowban: { label: 'action.menu.shadowban', icon: EyeOff },
  suspend: { label: 'action.menu.suspend', icon: CirclePause, hard: true },
  ban: { label: 'action.menu.ban', icon: Ban, hard: true },
};
const ORDER: readonly AdminBulkKind[] = ['warn', 'revoke-sessions', 'shadowban', 'suspend', 'ban'];

/**
 * What can be done with the people who are chosen, in a capsule over the
 * foot of the page: a gift for each of them, and behind the dots what is
 * rare or hard. It is there from the first one chosen; two are needed.
 */
export function ChosenBar({ count, kinds, onGive, onAct, onClear }: { count: number; kinds: readonly AdminBulkKind[]; onGive: (() => void) | null; onAct: (kind: AdminBulkKind) => void; onClear: () => void }) {
  const { t, dir } = useI18n();
  if (count === 0) return null;
  const few = count < BULK_USERS_MIN;
  const shown = ORDER.filter((kind) => kinds.includes(kind));
  const soft = shown.filter((kind) => !ACTIONS[kind].hard);
  const hard = shown.filter((kind) => ACTIONS[kind].hard);
  const item = (kind: AdminBulkKind) => {
    const { label, icon: Icon, hard: red } = ACTIONS[kind];
    return (
      <DropdownMenuItem key={kind} destructive={red === true} onSelect={() => onAct(kind)}>
        <Icon aria-hidden="true" />
        {t(label)}
      </DropdownMenuItem>
    );
  };
  return (
    <div className="pointer-events-none fixed inset-x-3.5 bottom-[calc(var(--shell-foot,0px)+0.875rem+env(safe-area-inset-bottom))] z-30 flex justify-center lg:start-[264px] lg:end-0 lg:bottom-5">
      <div
        role="toolbar"
        aria-label={t('users.bulk.bar')}
        onMouseDown={keepsField}
        className="glass pointer-events-auto flex h-[60px] w-full max-w-xl animate-in items-center gap-1 rounded-full ps-2 pe-2 duration-240 ease-enter fade-in-0 slide-in-from-bottom-6 sm:h-16 sm:w-auto sm:gap-2 sm:pe-2.5"
      >
        <Button type="button" variant="ghost" size="icon" onClick={onClear} aria-label={t('users.bulk.clear')} title={t('users.bulk.clear')} className="size-11 rounded-full max-sm:size-11">
          <X aria-hidden="true" />
        </Button>
        <p aria-live="polite" className="grid min-w-0 pe-2 leading-tight sm:pe-4">
          <span className="truncate text-[0.9375rem] font-bold">{t('users.bulk.selected', { count })}</span>
          {few && <span className="truncate text-xs text-muted-foreground">{t('users.bulk.min', { min: BULK_USERS_MIN })}</span>}
          {count >= BULK_USERS_MAX && <span className="truncate text-xs text-muted-foreground">{t('users.bulk.cap', { max: BULK_USERS_MAX })}</span>}
        </p>
        <span className="ms-auto flex items-center gap-1 sm:gap-2">
          {shown.length > 0 && (
            <DropdownMenu dir={dir}>
              <DropdownMenuTrigger asChild disabled={few}>
                <Button type="button" variant="ghost" className="h-11 rounded-full px-3 text-secondary-foreground max-sm:h-11 sm:px-4">
                  <Ellipsis aria-hidden="true" />
                  {t('users.bulk.more')}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="center" side="top" sideOffset={12}>
                {soft.map(item)}
                {soft.length > 0 && hard.length > 0 && <DropdownMenuSeparator />}
                {hard.map(item)}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {onGive && (
            <Button type="button" gradient disabled={few} onClick={onGive} className="h-11 rounded-full px-5 font-bold max-sm:h-11 sm:px-6">
              <Gift aria-hidden="true" />
              {t('gift.give')}
            </Button>
          )}
        </span>
      </div>
    </div>
  );
}
