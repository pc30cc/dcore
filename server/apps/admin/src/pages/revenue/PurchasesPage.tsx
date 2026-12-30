import { publicUidSchema, type AdminPurchaseSearchResult, type AppStore } from '@app/shared';
import { ChartNoAxesColumn, ChevronDown, PlugZap, Receipt, Search, SearchX, X } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError } from '@/components/QueryState';
import { Avatar } from '@/components/UserRef';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsScroller, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/i18n/useI18n';
import { apiRequest } from '@/lib/api';
import { asciiDigits } from '@/lib/format';
import { ApiError, asApiError } from '@/lib/http';
import { mainStore, otherStores, shopOf, useShop } from '@/lib/products';
import { problemText } from '@/lib/problemText';
import { isPurchaseView, matchText, purchaseViews, usePurchases, viewText, type PurchaseView } from '@/lib/purchases';
import { usePlans } from '@/lib/queries';
import { useSearchHint } from '@/lib/searchHints';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { HelpFold } from './PurchaseHelp';
import { PurchaseRows, PurchaseRowsSkeleton } from './PurchaseRows';

/**
 * `/revenue/purchases`: what people bought, newest first, some of it at a
 * time (`?view=`), or everything one person bought (`?person=`, their public
 * id). The app is sold on Cafe Bazaar; another store is a choice only once
 * it sells something (`?store=`).
 */
export function PurchasesPage() {
  const [params] = useSearchParams();
  const person = publicUidSchema.safeParse(params.get('person'));
  return person.success ? <PersonPurchases key={person.data} id={person.data} /> : <StorePurchases />;
}

function StorePurchases() {
  const { t, dir } = useI18n();
  const { me } = useSession();
  const hint = useSearchHint('purchases');
  const [params, setParams] = useSearchParams();
  const store: AppStore = params.get('store') === 'play' ? 'play' : mainStore;
  const chosen = params.get('view');
  const view: PurchaseView | null = isPurchaseView(chosen) ? chosen : null;
  const purchases = usePurchases({ store, person: null, view });
  const plans = usePlans();
  const shop = useShop();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<AdminPurchaseSearchResult | null>(null);
  const [searching, setSearching] = useState(false);
  /** Moves when a search ends (cleared, or its box emptied): an answer that arrives after that is dropped. */
  const searchEpoch = useRef(0);

  function show(next: { store?: AppStore; view?: PurchaseView | null }) {
    const [nextStore, nextView] = [next.store ?? store, next.view === undefined ? view : next.view];
    setParams({ ...(nextStore === mainStore ? {} : { store: nextStore }), ...(nextView ? { view: nextView } : {}) }, { replace: true });
  }

  async function search(event: FormEvent) {
    event.preventDefault();
    // Numbers typed on a Persian keyboard count; everything else is taken as typed.
    const q = asciiDigits(query.trim());
    if (!q || searching) return;
    setSearching(true);
    const epoch = searchEpoch.current;
    try {
      const found = await apiRequest<AdminPurchaseSearchResult>('/v1/admin/purchases/search', { method: 'POST', body: { q } });
      if (epoch !== searchEpoch.current) return;
      const person = found.matchedBy === 'person' ? found.items[0]?.user : null;
      // A person's own list, with a way back to this one.
      if (person) setParams({ person: person.id });
      else setResults(found);
    } catch (error) {
      const failure = asApiError(error);
      showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
    } finally {
      setSearching(false);
    }
  }

  function clear() {
    searchEpoch.current += 1;
    setQuery('');
    setResults(null);
  }

  /** An emptied box ends the search: the list comes back, and its hint has the whole box (no clear button). */
  function typed(value: string) {
    setQuery(value);
    // Also while a search is in flight: its late answer must not bring the clear button back.
    if (value === '') clear();
  }

  const first = purchases.data?.pages[0];
  const rows = results?.items ?? purchases.data?.pages.flatMap((page) => page.items) ?? [];
  const others = shop.data ? otherStores(shop.data) : [];
  const stores: readonly AppStore[] = store === mainStore || others.includes(store) ? [mainStore, ...others] : [mainStore, store];
  // What stands above the list is known before the list is drawn, and what stands under it waits for its rows: nothing is pushed away.
  const opening = plans.isPending || shop.isPending;
  const connected = first?.connected ?? shopOf(shop.data, store)?.connected;
  const changing = results === null && purchases.isPlaceholderData;
  const loading = results === null && (purchases.isPending || (changing && rows.length === 0));
  const failed = results === null && purchases.isError;
  const storeWord = t(`store.${store}`);
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        icon={Receipt}
        title={t('purchases.title')}
        description={t('purchases.intro')}
        actions={
          can(me, 'dashboard.revenue') && (
            <Button asChild variant="outline">
              <Link to="/stats">
                <ChartNoAxesColumn aria-hidden="true" />
                {t('purchases.sales')}
              </Link>
            </Button>
          )
        }
      />
      {stores.length > 1 && (
        <Segmented
          label={t('products.store')}
          value={store}
          options={stores}
          text={(item) => t(`store.${item}`)}
          onChange={(next) => {
            clear();
            show({ store: next });
          }}
          className="w-fit"
        />
      )}
      {!opening && connected === false && (
        <div className="flex gap-3.5 rounded-2xl bg-warning-soft px-4 py-3.5 text-sm leading-6 font-medium text-warning sm:items-center sm:px-5">
          <PlugZap className="mt-0.5 size-5 shrink-0 sm:mt-0" aria-hidden="true" />
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3.5">
            <span className="min-w-0 flex-1 basis-60">{t('purchases.storeOff', { store: storeWord })}</span>
            {can(me, 'config.providers') && (
              <Link to="/app/providers" className="inline-flex min-h-10 items-center rounded-sm font-semibold underline underline-offset-4">
                {t('shop.connect')}
              </Link>
            )}
          </div>
        </div>
      )}
      {opening ? (
        <Card className="gap-0 overflow-hidden rounded-2xl py-0">
          <PurchaseRowsSkeleton rows={6} />
        </Card>
      ) : (
        <Tabs value={view ?? 'all'} onValueChange={(value) => show({ view: isPurchaseView(value) ? value : null })} dir={dir} className="min-w-0 gap-0">
          <Card className="gap-0 overflow-hidden rounded-2xl py-0">
            <div className="flex flex-col gap-3 border-b px-4 py-3.5 lg:flex-row lg:items-center lg:gap-4">
              <TabsScroller value={view ?? 'all'} className="min-w-0 lg:-mx-1 lg:flex-1 lg:px-1">
                <TabsList aria-label={t('purchases.view.label')}>
                  <TabsTrigger value="all" disabled={results !== null}>
                    {t('purchases.view.all')}
                  </TabsTrigger>
                  {purchaseViews.map((item) => (
                    <TabsTrigger key={item} value={item} disabled={results !== null}>
                      {t(viewText[item].title)}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </TabsScroller>
              {/* On a phone the search comes first, and the choices scroll under it. */}
              <form role="search" className="relative order-first min-w-0 lg:order-none lg:w-[24rem] lg:shrink-0" onSubmit={(event) => void search(event)}>
                <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                {/* A text box, not type=search: the browser's own clear button would empty the box but leave the results. */}
                <Input
                  type="text"
                  enterKeyHint="search"
                  value={query}
                  onChange={(event) => typed(event.target.value)}
                  placeholder={hint.placeholder}
                  aria-label={t('purchases.search.label')}
                  {...hint.description}
                  autoComplete="off"
                  spellCheck={false}
                  className={cn('h-10 text-ellipsis ps-9 max-sm:h-12', results !== null ? 'pe-32 max-sm:pe-36' : 'pe-24 max-sm:pe-28')}
                />
                <span className="absolute inset-y-1 end-1 flex items-center gap-1">
                  {results !== null && (
                    <Button type="button" variant="ghost" size="icon" className="size-8" onClick={clear} aria-label={t('purchases.search.clear')} title={t('purchases.search.clear')}>
                      <X aria-hidden="true" />
                    </Button>
                  )}
                  <Button type="submit" variant="secondary" size="sm" className="h-8" disabled={searching || !query.trim()}>
                    {t('common.search')}
                  </Button>
                </span>
              </form>
            </div>
            <TabsContent value={view ?? 'all'} className="flex flex-col">
              {results?.matchedBy ? (
                <p className="flex border-b px-4 py-2.5 sm:px-5">
                  <Badge variant="info">
                    <Search aria-hidden="true" />
                    {t(matchText[results.matchedBy])}
                  </Badge>
                </p>
              ) : (
                results === null && view && <p className="border-b px-4 py-2.5 text-[0.8125rem] leading-6 text-muted-foreground sm:px-5">{t(viewText[view].about)}</p>
              )}
              {failed && !purchases.data ? (
                <div className="p-4">
                  <LoadError error={purchases.error} onRetry={() => void purchases.refetch()} />
                </div>
              ) : loading ? (
                <PurchaseRowsSkeleton rows={6} />
              ) : rows.length > 0 ? (
                <div aria-busy={changing || undefined} className={cn('transition-opacity duration-160 ease-standard', changing && 'opacity-60')}>
                  <PurchaseRows rows={rows} plans={plans.data?.items ?? []} store={store} />
                </div>
              ) : results !== null ? (
                <EmptyState icon={SearchX} title={t('purchases.noMatch')} body={t('purchases.noMatch.body')} />
              ) : view ? (
                <EmptyState icon={Receipt} title={t('purchases.emptyFiltered')} />
              ) : (
                <EmptyState icon={Receipt} title={t('purchases.none')} body={t('purchases.none.body')} />
              )}
              {results === null && !changing && <More list={purchases} />}
            </TabsContent>
          </Card>
        </Tabs>
      )}
      {!opening && !loading && (
        <>
          {rows.some((row) => row.amount?.estimated) && <p className="px-1 text-[0.8125rem] leading-6 text-muted-foreground">{t('purchases.amount.about', { store: storeWord })}</p>}
          <HelpFold store={store} />
        </>
      )}
    </div>
  );
}

/** What stands under a list: the next page, or why it did not come. */
function More({ list }: { list: ReturnType<typeof usePurchases> }) {
  const { t } = useI18n();
  if (list.isError && list.data) {
    return (
      <div className="border-t p-4">
        <LoadError error={list.error} onRetry={() => void list.refetch()} />
      </div>
    );
  }
  if (!list.hasNextPage) return null;
  return (
    <div className="flex justify-center border-t px-4 py-3">
      <Button variant="outline" size="sm" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>
        <ChevronDown aria-hidden="true" />
        {t('common.loadMore')}
      </Button>
    </div>
  );
}

/** Everything one person bought, whatever the store: from their name on a purchase, or found by their id. */
function PersonPurchases({ id }: { id: string }) {
  const { t } = useI18n();
  const { me } = useSession();
  const purchases = usePurchases({ store: mainStore, person: id, view: null });
  const plans = usePlans();
  const person = purchases.data?.pages[0]?.person ?? null;
  const missing = purchases.error instanceof ApiError && purchases.error.status === 404;
  const rows = purchases.data?.pages.flatMap((page) => page.items) ?? [];
  const name = person === null ? null : person.status === 'purged' ? t('chats.deletedAccount') : (person.name ?? t('users.noName'));
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        crumb={name ?? undefined}
        eyebrow={
          <Link to="/revenue/purchases" className="hover:text-foreground hover:underline max-sm:inline-flex max-sm:min-h-10 max-sm:min-w-10 max-sm:items-center">
            {t('purchases.title')}
          </Link>
        }
        title={
          name !== null ? (
            <span className="flex min-w-0 items-center gap-3">
              <Avatar url={person?.photoUrl} size={40} />
              <span className="truncate">{t('purchases.of', { name })}</span>
            </span>
          ) : purchases.isError ? (
            t(missing ? 'user.notFound' : 'purchases.title')
          ) : (
            <Skeleton className="h-10 w-56" aria-hidden="true" />
          )
        }
        description={missing ? undefined : t('purchases.matched.person')}
        actions={
          person !== null &&
          person.status !== 'purged' &&
          can(me, 'users.read') && (
            <Button asChild variant="outline">
              <Link to={`/users/${person.id}`}>{t('purchases.of.page')}</Link>
            </Button>
          )
        }
      />
      {missing ? null : purchases.isError && !purchases.data ? (
        <LoadError error={purchases.error} onRetry={() => void purchases.refetch()} />
      ) : (
        <Card className="gap-0 overflow-hidden rounded-2xl py-0">
          {purchases.isPending || plans.isPending ? (
            <PurchaseRowsSkeleton rows={3} />
          ) : rows.length === 0 ? (
            <EmptyState icon={Receipt} title={t('purchases.of.none')} />
          ) : (
            <PurchaseRows rows={rows} plans={plans.data?.items ?? []} store={mainStore} mine />
          )}
          <More list={purchases} />
        </Card>
      )}
      {!purchases.isPending && !plans.isPending && <HelpFold store={mainStore} />}
    </div>
  );
}
