import { controlOf, controlProblem, controlScreens, type AdminControl, type ControlId, type ControlScreen } from '@app/shared';
import { ChevronRight, Eye, Info, Search, SearchX, Smartphone, X } from 'lucide-react';
import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { ControlRow } from '@/components/control/ControlRow';
import { screenIcons } from '@/components/control/icons';
import { ReviewDialog } from '@/components/control/ReviewDialog';
import { rowId } from '@/components/control/row';
import { SaveCapsule } from '@/components/control/SaveCapsule';
import { controlHint, controlTitle, partName, screenName } from '@/components/control/words';
import { PageHeader } from '@/components/layout/PageHeader';
import type { Looked } from '@/components/preview/looked';
import { LoadError } from '@/components/QueryState';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';
import { useI18n } from '@/i18n/useI18n';
import { changeControl, drafted, draftedValues, dropDraft, isOwn, useControlDraft, useControls } from '@/lib/controls';
import { foldText } from '@/lib/palette';
import { can } from '@/lib/session';
import { useSelectedInView, motionBehavior } from '@/lib/useSelectedInView';
import { useSession } from '@/lib/useSession';
import { useWide } from '@/lib/useWide';
import { cn } from '@/lib/utils';
import { pagesOf } from './places';

/** The phone and its screens come after the page they stand beside. */
const PhonePreview = lazy(() => import('@/components/preview/PhonePreview').then((m) => ({ default: m.PhonePreview })));

const filters = ['all', 'changed', 'off'] as const;
type Filter = (typeof filters)[number];

/** The look the phone wears, kept while the panel is open. */
let lastLook: 'white' | 'neon' = 'white';

/**
 * `/control` and `/control/<place>`: the control centre. The places of the
 * app in a row, the controls of the one that is open under them, and beside
 * them a phone that already wears every change. Nothing reaches the phones
 * before «review and publish» in the capsule at the foot of the page.
 * `/control/chats#chat.gif` opens the place and leads to that control.
 */
export function ControlCentrePage() {
  const { t } = useI18n();
  const query = useControls();
  const draft = useControlDraft();
  const { screen: named } = useParams();
  const { hash } = useLocation();
  const navigate = useNavigate();
  const { me } = useSession();
  const beside = useWide('xl');
  const listId = useId();

  const place: ControlScreen = controlScreens.find((it) => it === named) ?? 'home';
  const [text, setText] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [looked, setLooked] = useState<Looked | null>(null);
  const [found, setFound] = useState<ControlId | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [look, setLook] = useState(lastLook);
  const wanted = useDeferredValue(foldText(text));

  const items = useMemo(() => query.data?.items ?? [], [query.data]);
  const values = useMemo(() => draftedValues(items, draft), [items, draft]);
  const waiting = items.filter((item) => draft.has(item.id));
  const wrong = waiting.some((item) => {
    const value = draft.get(item.id) ?? null;
    return value !== null && controlProblem(item.id, value) !== null;
  });
  const mayChange = items.some((item) => item.write !== null && can(me, item.write));

  const everywhere = wanted !== '' || filter !== 'all';
  const shown = items.filter((item) => {
    if (!everywhere) return controlOf(item.id).screen === place;
    if (filter === 'changed' && !draft.has(item.id) && isOwn(item.id, item.value)) return false;
    if (filter === 'off' && drafted(item, draft) !== false) return false;
    return wanted === '' || wordsOf(item.id).some((word) => foldText(word).includes(wanted));
  });
  const places = everywhere ? controlScreens.filter((it) => shown.some((item) => controlOf(item.id).screen === it)) : [place];
  /** The place the phone shows: of what is looked at, else the open one. */
  const phone = looked !== null && everywhere ? controlOf(looked.id).screen : everywhere ? (places[0] ?? place) : place;

  function wordsOf(id: ControlId): string[] {
    const control = controlOf(id);
    const parts = control.kind === 'order' ? control.parts : control.kind === 'choice' ? control.options : [];
    return [controlTitle(t, id), controlHint(t, id), screenName(t, control.screen), id, ...parts.map((part) => partName(t, id, part))];
  }

  function open(next: ControlScreen, id?: ControlId) {
    setText('');
    setFilter('all');
    setLooked(id === undefined ? null : { id });
    void navigate(`/control/${next}${id === undefined ? '' : `#${id}`}`, { replace: true, preventScrollReset: true });
  }

  const lead = useCallback((id: ControlId, part?: string) => {
    setLooked({ id, part });
    setFound(id);
    bringRow(id);
  }, []);

  /** From the phone or a link: the control's place opens and its row is led to. */
  const pick = (id: ControlId, part?: string) => {
    setPreviewing(false);
    const { screen } = controlOf(id);
    if (everywhere ? !shown.some((item) => item.id === id) : screen !== place) open(screen, id);
    lead(id, part);
  };

  // A link to one control (`#chat.gif`) leads to it once the controls are read.
  const ready = items.length > 0;
  const anchor = decodeURIComponent(hash.slice(1));
  const linked = ready ? items.find((item) => item.id === anchor)?.id : undefined;
  const [followed, setFollowed] = useState<ControlId | undefined>(undefined);
  if (linked !== followed) {
    setFollowed(linked);
    if (linked !== undefined) {
      setLooked({ id: linked });
      setFound(linked);
    }
  }
  useEffect(() => {
    if (linked !== undefined) bringRow(linked);
  }, [linked]);

  // A row that was led to glows once.
  useEffect(() => {
    if (found === null) return;
    const timer = window.setTimeout(() => setFound(null), 1_700);
    return () => window.clearTimeout(timer);
  }, [found]);

  // Closing the tab with something unpublished asks first (leaving the page keeps the draft).
  const holding = draft.size > 0;
  useEffect(() => {
    if (!holding) return;
    const hold = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', hold);
    return () => window.removeEventListener('beforeunload', hold);
  }, [holding]);

  const phoneView = () => (
    <Suspense fallback={<PhoneSkeleton />}>
      <PhonePreview
        screen={phone}
        values={values}
        looked={looked}
        look={look}
        onLook={(next) => {
          lastLook = next;
          setLook(next);
        }}
        onPick={pick}
      />
    </Suspense>
  );

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        title={t('controls.title')}
        description={t('controls.intro')}
        actions={
          !beside && (
            <Button type="button" variant="outline" onClick={() => setPreviewing(true)} disabled={!ready}>
              <Smartphone aria-hidden="true" />
              {t('controls.preview.open')}
            </Button>
          )
        }
      />

      {query.isError && !ready ? (
        <LoadError error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <>
          {ready && !mayChange && (
            <Alert>
              <Info aria-hidden="true" />
              <AlertDescription>{t('controls.readOnly')}</AlertDescription>
            </Alert>
          )}
          <Places items={items} current={everywhere ? null : place} waiting={waiting} onOpen={open} listId={listId} />
          <div className="grid grid-cols-1 items-start gap-8 xl:grid-cols-[minmax(0,1fr)_320px]">
            <div className="grid min-w-0 gap-4 pb-28">
              <div className="flex flex-wrap items-center gap-2.5">
                <SearchField value={text} onChange={setText} />
                <Segmented label={t('controls.filter')} value={filter} options={filters} text={(it) => t(`controls.filter.${it}`)} onChange={setFilter} className="max-sm:w-full" />
              </div>
              <div id={listId} role="tabpanel" aria-label={everywhere ? t('controls.filter') : screenName(t, place)} className="grid gap-4">
                {!ready ? (
                  <PlaceSkeleton />
                ) : places.length === 0 ? (
                  <div className="rounded-2xl border bg-card shadow-card">
                    <EmptyState icon={SearchX} title={t(wanted !== '' ? 'controls.search.none' : filter === 'changed' ? 'controls.filter.changed.none' : 'controls.filter.off.none')} />
                  </div>
                ) : (
                  places.map((screen) => (
                    <PlaceCard key={screen} screen={screen} count={items.filter((item) => controlOf(item.id).screen === screen).length} pages={everywhere ? [] : pagesOf(screen, me)}>
                      {shown
                        .filter((item) => controlOf(item.id).screen === screen)
                        .map((item) => (
                          <ControlRow
                            key={item.id}
                            item={item}
                            draft={draft}
                            values={values}
                            locked={item.write === null || !can(me, item.write)}
                            onChange={(value) => changeControl(item, value)}
                            onLook={(part) => setLooked((was) => (was?.id === item.id && was.part === part ? was : { id: item.id, part }))}
                            found={found === item.id}
                          />
                        ))}
                    </PlaceCard>
                  ))
                )}
              </div>
            </div>
            {beside && <aside className="sticky top-[calc(var(--shell-head)+66px)]">{ready ? phoneView() : <PhoneSkeleton />}</aside>}
          </div>
        </>
      )}

      <SaveCapsule count={waiting.length} onDrop={() => dropDraft()} onReview={() => setReviewing(true)} onPreview={beside ? undefined : () => setPreviewing(true)} note={wrong ? t('controls.capsule.wrong') : null} />
      <ReviewDialog open={reviewing} onOpenChange={setReviewing} items={items} draft={draft} />
      <Dialog open={previewing && !beside} onOpenChange={setPreviewing}>
        <DialogContent className="gap-3 sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('controls.preview.title')}</DialogTitle>
          </DialogHeader>
          {phoneView()}
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** After the row is on the page (another place may have to open first), it comes into the middle of the view. */
function bringRow(id: ControlId): void {
  window.requestAnimationFrame(() => document.getElementById(rowId(id))?.scrollIntoView?.({ block: 'center', behavior: motionBehavior() }));
}

/** The places of the app, as its own bar draws them; one that has something waiting wears a dot. */
function Places({ items, current, waiting, onOpen, listId }: { items: readonly AdminControl[]; current: ControlScreen | null; waiting: readonly AdminControl[]; onOpen: (screen: ControlScreen) => void; listId: string }) {
  const { t, locale } = useI18n();
  const strip = useRef<HTMLDivElement>(null);
  useSelectedInView(strip, current ?? '', locale);
  const stop = current ?? controlScreens[0];
  return (
    <div className="sticky top-(--shell-head) z-20 -mx-4 bg-background/92 py-2 backdrop-blur-md sm:-mx-6 lg:-mx-10">
      <div
        ref={strip}
        role="tablist"
        aria-label={t('controls.screens')}
        className="flex gap-2 overflow-x-auto px-4 py-1 [scrollbar-width:none] sm:px-6 lg:px-10"
        onKeyDown={(event) => {
          const tabs = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
          const at = tabs.indexOf(event.target as HTMLElement);
          const forward = document.documentElement.dir === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
          const back = forward === 'ArrowLeft' ? 'ArrowRight' : 'ArrowLeft';
          const next = event.key === forward ? (at + 1) % tabs.length : event.key === back ? (at - 1 + tabs.length) % tabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
          if (at < 0 || next < 0) return;
          event.preventDefault();
          tabs[next]?.focus();
          tabs[next]?.click();
        }}
      >
        {controlScreens.map((screen) => {
          const Icon = screenIcons[screen];
          const n = items.filter((item) => controlOf(item.id).screen === screen).length;
          const on = screen === current;
          const waits = waiting.some((item) => controlOf(item.id).screen === screen);
          return (
            <button
              key={screen}
              type="button"
              role="tab"
              aria-selected={on}
              aria-controls={listId}
              tabIndex={screen === stop ? 0 : -1}
              onClick={() => onOpen(screen)}
              aria-label={`${n > 0 ? t('controls.chip', { name: screenName(t, screen), n }) : screenName(t, screen)}${waits ? ` (${t('controls.chip.waiting')})` : ''}`}
              className={cn(
                'relative inline-flex h-9.5 shrink-0 items-center gap-2 rounded-full border px-3.5 text-[0.84375rem] font-medium transition-colors duration-160 ease-standard max-sm:h-10.5',
                on ? 'border-transparent bg-foreground text-background' : 'bg-card text-secondary-foreground hover:border-border-strong hover:text-foreground',
              )}
            >
              <Icon className="size-4" strokeWidth={1.9} aria-hidden="true" />
              {screenName(t, screen)}
              {waits && <span aria-hidden="true" className={cn('size-1.5 rounded-full', on ? 'bg-background' : 'bg-primary')} />}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** One place of the app: what it is, its controls, and the pages that hold more of it. */
function PlaceCard({ screen, count, pages, children }: { screen: ControlScreen; count: number; pages: ReturnType<typeof pagesOf>; children: React.ReactNode }) {
  const { t } = useI18n();
  const Icon = screenIcons[screen];
  const name = screenName(t, screen);
  return (
    <section aria-label={name} className="overflow-hidden rounded-2xl border bg-card shadow-card">
      <div className="flex min-h-18 items-center gap-3.5 px-4 py-3 sm:px-5">
        <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary-soft text-primary [&_svg]:size-5">
          <Icon strokeWidth={1.75} />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-base leading-7 font-bold">{name}</h2>
          <p className="text-[0.8125rem] leading-[1.7] text-muted-foreground">{t(`control.screen.${screen}.about`)}</p>
        </div>
        {count > 0 && <span className="shrink-0 text-[0.8125rem] text-muted-foreground max-sm:hidden">{t('controls.count', { n: count })}</span>}
      </div>
      {count > 0 && <div className="divide-y border-t">{children}</div>}
      {pages.length > 0 && (
        <div className="border-t bg-muted/50 px-2 py-2 sm:px-3">
          <h3 className="px-2 pt-1.5 pb-1 text-xs font-semibold text-muted-foreground">{t('controls.pages', { name })}</h3>
          <ul className="grid sm:grid-cols-2">
            {pages.map(({ path, label, icon: PageIcon }) => (
              <li key={path}>
                <Link to={`/${path}`} className="flex min-h-11 items-center gap-3 rounded-lg px-2 text-sm font-medium transition-colors duration-160 ease-standard hover:bg-accent">
                  <PageIcon className="size-[18px] shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate">{t(label)}</span>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground rtl:-scale-x-100" aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function SearchField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { t } = useI18n();
  return (
    <div className="relative min-w-0 flex-1 max-sm:basis-full">
      <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
      <Input type="search" value={value} onChange={(event) => onChange(event.target.value)} aria-label={t('controls.search')} placeholder={t('controls.search')} className="h-10 rounded-full ps-9 pe-10 max-sm:h-11 [&::-webkit-search-cancel-button]:hidden" />
      {value !== '' && (
        <button type="button" onClick={() => onChange('')} aria-label={t('controls.search.clear')} className="absolute end-1.5 top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground">
          <X className="size-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

function PlaceSkeleton() {
  return (
    <div className="grid gap-px overflow-hidden rounded-2xl border bg-card" aria-busy="true">
      {Array.from({ length: 5 }, (_, i) => (
        <div key={i} className="flex h-18 items-center gap-3.5 px-5">
          <Skeleton className="size-9 rounded-[11px]" />
          <span className="grid flex-1 gap-2">
            <Skeleton className="h-3.5 w-1/3" />
            <Skeleton className="h-3 w-2/3" />
          </span>
          <Skeleton className="h-6.5 w-11 rounded-full" />
        </div>
      ))}
    </div>
  );
}

function PhoneSkeleton() {
  return (
    <div className="grid h-[640px] place-items-center rounded-3xl bg-accent text-muted-foreground" aria-busy="true">
      <Eye className="size-6 animate-pulse" aria-hidden="true" />
    </div>
  );
}
