import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { useI18n } from '@/i18n/useI18n';
import { useFromList } from '@/lib/listState';
import { isApple } from '@/lib/palette';
import type { Place, Section } from '@/lib/sections';
import { cn } from '@/lib/utils';
import { AccountMenu } from './AccountMenu';
import { HealthDot } from './HealthDot';
import { usePageCrumb } from './pageCrumb';

/**
 * The bar over every page: where it is, the search over everything (Ctrl+K,
 * ⌘K on a Mac), the server's light and the admin's own menu. A wide screen
 * reads the whole way (the place, the page, the person or thing it is
 * about); a phone only the last of it, with the way back beside it on a
 * page deeper than its section.
 */
export function TopBar({ here, deeper, onSearch }: { here: { place: Place; section: Section } | null; deeper: boolean; onSearch: () => void }) {
  const { t, dir } = useI18n();
  const crumb = usePageCrumb();
  const from = useFromList();
  const Separator = dir === 'rtl' ? ChevronLeft : ChevronRight;
  const Back = dir === 'rtl' ? ArrowRight : ArrowLeft;
  const shortcut = isApple() ? '⌘' : 'Ctrl';
  const many = here !== null && here.place.sections.length > 1;
  const named = deeper && crumb !== null;
  // Under its place's name a page goes by its short one: «پشتیبانی ‹ درخواست‌ها».
  const page = here && t((many && here.section.short) || here.section.label);
  return (
    <header className="sticky top-0 z-30 flex h-(--shell-bar) items-center gap-2 border-b bg-background/85 px-4 backdrop-blur-md backdrop-saturate-115 sm:gap-3 sm:px-6 lg:px-10">
      {here && deeper && (
        <Button variant="ghost" size="icon" asChild className="-ms-2 lg:hidden">
          <Link to={`/${here.section.path}${from}`} aria-label={t('frame.back', { name: page ?? '' })}>
            <Back aria-hidden="true" />
          </Link>
        </Button>
      )}
      <nav aria-label={t('crumbs.label')} className="min-w-0 flex-1">
        <ol className="flex min-w-0 items-center gap-1.5 text-[0.8125rem] text-muted-foreground max-lg:text-[0.9375rem]">
          {here ? (
            <>
              {many && (
                <>
                  {/* The place: on a phone the name of the bar (its pages stand right under it), from 1280 wide the head of the trail. */}
                  <li className={cn('shrink-0 max-lg:font-semibold max-lg:text-foreground lg:hidden xl:block', deeper && 'max-lg:hidden')}>{t(here.place.label)}</li>
                  <li aria-hidden="true" className="hidden shrink-0 xl:block">
                    <Separator className="size-3.5 text-border-strong" />
                  </li>
                </>
              )}
              <li className={cn('min-w-0 truncate', (named || (many && !deeper)) && 'max-lg:hidden')}>
                {deeper ? (
                  <Link to={`/${here.section.path}`} className="rounded-sm hover:text-foreground max-lg:font-semibold max-lg:text-foreground">
                    {page}
                  </Link>
                ) : (
                  <span aria-current="page" className="font-semibold text-foreground">
                    {page}
                  </span>
                )}
              </li>
              {named && (
                <>
                  <li aria-hidden="true" className="shrink-0 max-lg:hidden">
                    <Separator className="size-3.5 text-border-strong" />
                  </li>
                  <li aria-current="page" className="min-w-0 truncate font-semibold text-foreground">
                    <bdi className="block w-fit max-w-full truncate">{crumb}</bdi>
                  </li>
                </>
              )}
            </>
          ) : (
            <li className="truncate font-semibold text-foreground">{t('app.title')}</li>
          )}
        </ol>
      </nav>
      <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
        {/* The full search field from 1280 wide; below that its icon, so the page's name keeps its room. */}
        <Button variant="outline" className="hidden h-[38px] min-w-[300px] justify-between gap-4 px-3 font-normal text-muted-foreground has-[>svg]:px-3 xl:flex" onClick={onSearch}>
          <span className="flex items-center gap-2.5">
            <Search aria-hidden="true" />
            {t('palette.open')}
          </span>
          <span dir="ltr" className="flex items-center gap-1" aria-hidden="true">
            <Kbd>{shortcut}</Kbd>
            <Kbd>K</Kbd>
          </span>
        </Button>
        <Button variant="ghost" size="icon" className="xl:hidden" onClick={onSearch} aria-label={t('palette.open')}>
          <Search aria-hidden="true" />
        </Button>
        <HealthDot />
        <AccountMenu />
      </div>
    </header>
  );
}
