import { ChevronDown, Keyboard, LogOut, ShieldCheck, UserRound } from 'lucide-react';
import { useNavigate } from 'react-router';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useI18n } from '@/i18n/useI18n';
import { logout } from '@/lib/auth';
import { setSingleKeys, useSingleKeys } from '@/lib/singleKeys';
import { useSession } from '@/lib/useSession';

/**
 * The admin's own menu. While the server signs admins in without a second
 * step (`totpRequired` false in /v1/admin/me) its picture wears a dot, and
 * its first line says why (the first page of the panel says it in full).
 */
export function AccountMenu() {
  const { t, dir } = useI18n();
  const { me } = useSession();
  const navigate = useNavigate();
  const singleKeys = useSingleKeys();
  if (!me) return null;
  const factorOff = me.totpRequired === false;
  // The guard around the frame opens the sign-in page once the session is gone.
  const signOut = () => logout();
  return (
    <DropdownMenu dir={dir}>
      <DropdownMenuTrigger asChild>
        {/* The name it shows from 1280 wide is its name (what a voice command says); below that it is named "Your account". */}
        <Button variant="ghost" className="h-10 gap-2 rounded-full px-1 has-[>svg]:px-1 xl:pe-2.5">
          <span className="relative grid size-8 place-items-center rounded-full bg-primary-soft text-primary">
            <UserRound className="size-[18px]" aria-hidden="true" />
            {factorOff && <span aria-hidden="true" className="absolute -end-0.5 -top-0.5 size-2.5 rounded-full bg-warning-dot ring-2 ring-background" />}
          </span>
          <span className="sr-only xl:hidden">{t('account.menu')}</span>
          <span className="hidden max-w-40 truncate text-sm font-semibold text-foreground xl:inline">{me.displayName}</span>
          <ChevronDown className="hidden size-3.5 text-muted-foreground xl:block" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="grid justify-items-start gap-0.5">
          <span className="truncate font-semibold">{me.displayName}</span>
          <span className="max-w-full truncate text-xs font-normal text-muted-foreground" dir="ltr">
            {me.email}
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {factorOff && (
          <DropdownMenuLabel className="flex items-center gap-2 text-xs font-medium text-warning">
            <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-warning-dot" />
            {t('frame.account.factorOff')}
          </DropdownMenuLabel>
        )}
        <DropdownMenuItem onSelect={() => void navigate('/me/security')}>
          <ShieldCheck aria-hidden="true" />
          {t('account.security')}
        </DropdownMenuItem>
        {/* J/K in the lists (users, support, reports, appeals), A/R/J/K in the queues; off for voice typing (stays open to show the change). */}
        <DropdownMenuCheckboxItem checked={singleKeys} onCheckedChange={(on) => setSingleKeys(on === true)} onSelect={(event) => event.preventDefault()}>
          <Keyboard aria-hidden="true" />
          {t('account.singleKeys')}
        </DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void signOut()}>
          <LogOut className="rtl:-scale-x-100" aria-hidden="true" />
          {t('account.signOut')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
