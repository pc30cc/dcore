import * as DialogPrimitive from '@radix-ui/react-dialog';
import { ChevronDown, ChevronLeft, ChevronRight, Keyboard, LogOut, Menu, Search, ShieldCheck, TriangleAlert, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, NavigationType, NavLink, Outlet, useLocation, useNavigate, useNavigationType } from 'react-router';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Kbd } from '@/components/ui/kbd';
import { useI18n } from '@/i18n/useI18n';
import { logout } from '@/lib/auth';
import { brand } from '@/lib/brand';
import { useReturnFocus } from '@/lib/dialogFocus';
import { OPEN_DIALOG } from '@/lib/listKeys';
import { isApple, isPaletteKey, sectionOf, type PaletteEntry } from '@/lib/palette';
import { sectionGroups, type Section } from '@/lib/sections';
import { can, isOwner } from '@/lib/session';
import { setSingleKeys, useSingleKeys } from '@/lib/singleKeys';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { BrandMark } from './BrandMark';
import { CommandPalette } from './CommandPalette';
import { usePageCrumb } from './pageCrumb';
import { Preferences } from './Preferences';
import { Toaster } from './Toaster';

/**
 * The panel's frame: a light sidebar on the reading-start side (left in
 * English, right in Persian, through logical properties only) with the
 * sections the admin's roles reach, grouped, each with its icon; a top bar
 * with where the page is (group, section, the page's own name), the jump-to
 * palette (Ctrl+K, ⌘K on a Mac), the language and theme pickers and the
 * admin's menu. On small screens the sidebar is a modal drawer (focus held
 * inside, Escape closes it, the page behind inert), which also holds the
 * language and theme pickers on a phone. While the API
 * signs admins in without a second factor (`totpRequired` false in
 * /v1/admin/me) a warning bar stays under the top bar on every page.
 */
export function AppShell() {
  const { t, dir } = useI18n();
  const { me } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();
  const crumb = usePageCrumb();
  // A page opened from the menu, a link or the palette starts at its top; back and forward leave the position to the
  // browser. Only the path counts: a filter, a tab or a cursor kept in the query string does not move the page.
  const shownPath = useRef(location.pathname);
  useLayoutEffect(() => {
    if (shownPath.current === location.pathname) return;
    shownPath.current = location.pathname;
    if (navigationType !== NavigationType.Pop) window.scrollTo(0, 0);
  }, [location.pathname, navigationType]);
  const [open, setOpen] = useState(false);
  const [palette, setPalette] = useState(false);
  const drawerFocus = useReturnFocus();

  const groups = useMemo(() => {
    const visible = (item: Section) => (item.owner ? isOwner(me) : item.permission ? can(me, item.permission) : true);
    return sectionGroups.map((group) => ({ label: group.label, items: group.items.filter(visible) })).filter((group) => group.items.length > 0);
  }, [me]);
  const entries = useMemo<PaletteEntry[]>(() => groups.flatMap((group) => group.items.map((item) => ({ ...item, group: group.label }))), [groups]);
  const here = sectionOf(location.pathname, entries);
  const deeper = here !== null && location.pathname.replace(/^\/+|\/+$/g, '') !== here.path;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isPaletteKey(event)) return;
      event.preventDefault();
      // An open dialog keeps the keyboard: leaving the page from it would drop what was typed there. The palette and the drawer do not count.
      if ([...document.querySelectorAll(OPEN_DIALOG)].some((dialog) => !dialog.closest('[data-shell-overlay]'))) return;
      setOpen(false);
      setPalette((shown) => !shown);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // The drawer belongs to narrow screens: widening the window to the sidebar's breakpoint closes it.
  useEffect(() => {
    const wide = window.matchMedia('(min-width: 64rem)');
    const onChange = () => wide.matches && setOpen(false);
    wide.addEventListener('change', onChange);
    return () => wide.removeEventListener('change', onChange);
  }, []);

  const Separator = dir === 'rtl' ? ChevronLeft : ChevronRight;
  const shortcut = isApple() ? '⌘' : 'Ctrl';

  const nav = (
    <nav aria-label={t('nav.label')} className="grid content-start gap-4 px-3 pt-1.5 pb-6">
      {groups.map((group) => (
        <div key={group.label} className="grid gap-px">
          <div className="px-2.5 pt-1 pb-1.5 text-xs font-semibold text-muted-foreground">{t(group.label)}</div>
          {group.items.map(({ path, label, icon: Icon }) => (
            <NavLink
              key={path}
              to={`/${path}`}
              end={path === '' || path === 'system'}
              onClick={() => setOpen(false)}
              className={({ isActive }) =>
                cn(
                  'relative flex min-h-[34px] items-center gap-2.5 rounded-md px-2.5 py-1 text-[0.84375rem] font-medium text-sidebar-foreground transition-colors hover:bg-accent hover:text-foreground max-lg:min-h-10',
                  '[&>svg]:size-[17px] [&>svg]:shrink-0 [&>svg]:text-muted-foreground',
                  isActive &&
                    'bg-sidebar-accent font-semibold text-sidebar-accent-foreground before:absolute before:inset-y-2 before:-start-3 before:w-[3px] before:rounded-e-full before:bg-primary hover:bg-sidebar-accent hover:text-sidebar-accent-foreground [&>svg]:text-sidebar-accent-foreground',
                )
              }
            >
              <Icon strokeWidth={1.75} aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{t(label)}</span>
            </NavLink>
          ))}
        </div>
      ))}
    </nav>
  );

  const brandRow = (
    <div className="flex items-center gap-2.5">
      <BrandMark />
      <div className="grid min-w-0 leading-tight">
        <span className="truncate text-[0.90625rem] font-semibold">{brand.shortName}</span>
        <span className="truncate text-xs text-muted-foreground">{t('shell.admin')}</span>
      </div>
    </div>
  );

  // The guard around the shell opens the sign-in page once the session is gone.
  const signOut = () => logout();
  const singleKeys = useSingleKeys();

  return (
    <div className="flex min-h-dvh">
      {/* The column carries the surface the whole page down; the sidebar inside it stays in view. */}
      <div className="hidden w-[264px] shrink-0 border-e border-sidebar-border bg-sidebar lg:block">
        <aside className="sticky top-0 flex h-dvh flex-col">
          <div className="flex h-[60px] shrink-0 items-center px-5">{brandRow}</div>
          <div className="min-h-0 flex-1 overflow-y-auto">{nav}</div>
        </aside>
      </div>

      <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-[rgb(17_17_20/0.4)] data-[state=open]:animate-in data-[state=open]:fade-in-0 lg:hidden dark:bg-black/60" />
          <DialogPrimitive.Content
            data-shell-overlay=""
            dir={dir}
            aria-describedby={undefined}
            {...drawerFocus}
            className="fixed inset-y-0 start-0 z-40 flex w-[min(18rem,85vw)] flex-col border-e border-sidebar-border bg-sidebar shadow-float lg:hidden"
          >
            <DialogPrimitive.Title className="sr-only">{t('nav.label')}</DialogPrimitive.Title>
            <div className="flex h-[60px] shrink-0 items-center justify-between gap-2 ps-5 pe-2">
              {brandRow}
              <DialogPrimitive.Close asChild>
                <Button variant="ghost" size="icon" aria-label={t('nav.close')}>
                  <X aria-hidden="true" />
                </Button>
              </DialogPrimitive.Close>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">{nav}</div>
            {/* A phone's top bar has no room for them. */}
            <div className="shrink-0 border-t border-sidebar-border px-5 py-4 sm:hidden">
              <Preferences className="flex-wrap" />
            </div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-[60px] items-center gap-2 border-b bg-background/85 px-3 backdrop-blur-md supports-[backdrop-filter]:bg-background/75 sm:gap-3 sm:px-6 lg:px-10">
          <Button variant="ghost" size="icon" className="lg:hidden" onClick={() => setOpen(true)} aria-label={t('nav.open')} aria-haspopup="dialog" aria-expanded={open}>
            <Menu aria-hidden="true" />
          </Button>
          <nav aria-label={t('crumbs.label')} className="min-w-0 flex-1">
            <ol className="flex min-w-0 items-center gap-1.5 text-[0.8125rem] text-muted-foreground">
              {here ? (
                <>
                  {/* The group only from 1280 wide: below that the page's own name needs the room the header's tools leave. */}
                  <li className="hidden shrink-0 xl:block">{t(here.group)}</li>
                  <li aria-hidden="true" className="hidden shrink-0 xl:block">
                    <Separator className="size-3.5 text-border-strong" />
                  </li>
                  <li className="min-w-0 truncate">
                    {deeper ? (
                      <Link to={`/${here.path}`} className="rounded-sm hover:text-foreground">
                        {t(here.label)}
                      </Link>
                    ) : (
                      <span aria-current="page" className="font-semibold text-foreground">
                        {t(here.label)}
                      </span>
                    )}
                  </li>
                  {deeper && crumb && (
                    <>
                      <li aria-hidden="true" className="shrink-0">
                        <Separator className="size-3.5 text-border-strong" />
                      </li>
                      <li aria-current="page" className="min-w-0 truncate font-semibold text-foreground">
                        <bdi>{crumb}</bdi>
                      </li>
                    </>
                  )}
                </>
              ) : (
                <li className="truncate font-semibold text-foreground">{t('app.title')}</li>
              )}
            </ol>
          </nav>
          <div className="flex shrink-0 items-center gap-2">
            {/* The full search field from 1280 wide; below that its icon, so the crumb keeps room for the page's name. */}
            <Button variant="outline" className="hidden h-9 w-64 justify-between px-3 font-normal text-muted-foreground xl:flex" onClick={() => setPalette(true)}>
              <span className="flex items-center gap-2">
                <Search aria-hidden="true" />
                {t('palette.open')}
              </span>
              <span dir="ltr" className="flex items-center gap-1" aria-hidden="true">
                <Kbd>{shortcut}</Kbd>
                <Kbd>K</Kbd>
              </span>
            </Button>
            <Button variant="ghost" size="icon" className="xl:hidden" onClick={() => setPalette(true)} aria-label={t('palette.open')}>
              <Search aria-hidden="true" />
            </Button>
            <Preferences className="hidden sm:flex" />
            {me && (
              <>
                <span aria-hidden="true" className="hidden h-6 w-px bg-border sm:block" />
                <DropdownMenu dir={dir}>
                  <DropdownMenuTrigger asChild>
                    {/* The name it shows from md is its name (what a voice command says); below md it is named "Your account". */}
                    <Button variant="ghost" className="h-10 gap-2 rounded-full ps-1 pe-2">
                      <span className="grid size-8 place-items-center rounded-full bg-primary-soft text-primary">
                        <ShieldCheck className="size-4" aria-hidden="true" />
                      </span>
                      <span className="sr-only md:hidden">{t('account.menu')}</span>
                      <span className="hidden max-w-40 truncate text-sm font-semibold text-foreground md:inline">{me.displayName}</span>
                      <ChevronDown className="hidden size-3.5 text-muted-foreground md:block" aria-hidden="true" />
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
              </>
            )}
          </div>
        </header>
        {me?.totpRequired === false && (
          <div
            role="alert"
            data-shell-warning=""
            className="sticky top-[60px] z-20 flex items-start gap-2 border-b border-warning-dot/30 bg-warning-soft px-4 py-2.5 text-sm font-medium text-warning sm:px-6 lg:px-10"
          >
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>{t('shell.totpOff')}</span>
          </div>
        )}
        <main className="flex-1 px-4 pt-5 pb-12 sm:px-6 lg:px-10 lg:pt-8 lg:pb-14">
          <Outlet />
        </main>
      </div>
      <CommandPalette open={palette} onOpenChange={setPalette} entries={entries} />
      <Toaster />
    </div>
  );
}
