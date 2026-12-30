import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { NavigationType, Outlet, useLocation, useNavigationType } from 'react-router';
import { FreshGate } from '@/components/auth/FreshGate';
import { OPEN_DIALOG } from '@/lib/listKeys';
import { isPaletteKey } from '@/lib/palette';
import { placesOf, whereIs } from '@/lib/sections';
import { useSession } from '@/lib/useSession';
import { useWaiting } from '@/lib/waiting';
import { BrakeStrip } from './BrakeStrip';
import { CommandPalette } from './CommandPalette';
import { MoreSheet } from './MoreSheet';
import { PhoneBar } from './PhoneBar';
import { PlaceTabs } from './PlaceTabs';
import { Sidebar } from './Sidebar';
import { Toaster } from './Toaster';
import { TopBar } from './TopBar';

/**
 * The panel's frame, by the places of `lib/sections.ts` this admin may
 * open. A wide screen has the menu at its reading start (left in English,
 * right in Persian, through logical properties only), a phone the bar of
 * glass at its foot, the pages of the open place under the top bar and the
 * rest behind «More». What is closed in the app stands on every page.
 */
export function AppShell() {
  const { me } = useSession();
  const location = useLocation();
  const navigationType = useNavigationType();
  // A page opened from the menu, a link or the palette starts at its top; back and forward leave the position to the
  // browser. Only the path counts: a filter, a tab or a cursor kept in the query string does not move the page.
  const shownPath = useRef(location.pathname);
  useLayoutEffect(() => {
    if (shownPath.current === location.pathname) return;
    shownPath.current = location.pathname;
    if (navigationType !== NavigationType.Pop) window.scrollTo(0, 0);
  }, [location.pathname, navigationType]);
  const [more, setMore] = useState(false);
  const [palette, setPalette] = useState(false);

  const places = useMemo(() => placesOf(me), [me]);
  const waiting = useWaiting();
  const here = useMemo(() => whereIs(location.pathname, places), [location.pathname, places]);
  const deeper = here !== null && location.pathname.replace(/^\/+|\/+$/g, '') !== here.section.path;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isPaletteKey(event)) return;
      event.preventDefault();
      // An open dialog keeps the keyboard: leaving the page from it would drop what was typed there. The palette and «More» do not count.
      if ([...document.querySelectorAll(OPEN_DIALOG)].some((dialog) => !dialog.closest('[data-shell-overlay]'))) return;
      setMore(false);
      setPalette((shown) => !shown);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // «More» belongs to narrow screens: widening the window to the menu's breakpoint closes it.
  useEffect(() => {
    const wide = window.matchMedia('(min-width: 64rem)');
    const onChange = () => wide.matches && setMore(false);
    wide.addEventListener('change', onChange);
    return () => wide.removeEventListener('change', onChange);
  }, []);

  return (
    <div data-shell="" className="flex min-h-dvh">
      <Sidebar places={places} here={here} waiting={waiting} />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar here={here} deeper={deeper} onSearch={() => setPalette(true)} />
        <BrakeStrip />
        {here && !deeper && here.place.sections.length > 1 && <PlaceTabs place={here.place} section={here.section} waiting={waiting} />}
        <main className="flex-1 px-4 pt-5 pb-[calc(var(--shell-foot)+1.75rem+env(safe-area-inset-bottom))] sm:px-6 lg:px-10 lg:pt-8 lg:pb-14">
          <Outlet />
        </main>
      </div>
      <PhoneBar places={places} here={here?.place ?? null} waiting={waiting} more={more} onMore={() => setMore(true)} />
      <MoreSheet open={more} onOpenChange={setMore} places={places} here={here?.place ?? null} waiting={waiting} />
      <CommandPalette open={palette} onOpenChange={setPalette} places={places} />
      <FreshGate />
      <Toaster />
    </div>
  );
}
