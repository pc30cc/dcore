import type { AdminPurchaseListItem, AdminPurchaseSearchResult, AdminPurchaseSummary, AppStore, PurchaseMatch } from '@app/shared';
import { ChevronDown, ChevronLeft, ChevronRight, ListFilter, PlugZap, Receipt, Search, SearchX, X } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/i18n/useI18n';
import { apiRequest } from '@/lib/api';
import { asciiDigits, formatDate } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { listState } from '@/lib/listState';
import { problemText } from '@/lib/problemText';
import { isPurchaseState, matchText, purchaseStates, purchaseStores, usePurchases, type PurchaseState } from '@/lib/purchases';
import { useSearchHint } from '@/lib/searchHints';
import { showToast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { PersonCell, PurchaseStateDot } from './parts';

interface Results {
  items: AdminPurchaseSummary[];
  matchedBy: PurchaseMatch | null;
}

/**
 * `/revenue/purchases`: a store's purchases newest first (`?store=`, one
 * state at a time `?state=`), and a search by purchase id, person, order
 * id or purchase token whose text stays in this page (posted in a body,
 * never in the address or the browser's history). One card: the stores as
 * its tabs, the state and the search in its top bar, the table, the footer.
 */
export function PurchasesPage() {
  const { t, dir } = useI18n();
  const hint = useSearchHint('purchases');
  const [params, setParams] = useSearchParams();
  const store: AppStore = params.get('store') === 'bazaar' ? 'bazaar' : 'play';
  const rawState = params.get('state');
  const state: PurchaseState | null = isPurchaseState(rawState) ? rawState : null;
  const purchases = usePurchases(store, state);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Results | null>(null);
  const [searching, setSearching] = useState(false);
  /** Moves when a search ends (cleared, or its box emptied): an answer that arrives after that is dropped. */
  const searchEpoch = useRef(0);

  function view(next: { store?: AppStore; state?: PurchaseState | null }) {
    const nextStore = next.store ?? store;
    const nextState = next.state === undefined ? state : next.state;
    const entries: Record<string, string> = {};
    if (nextStore !== 'play') entries.store = nextStore;
    if (nextState) entries.state = nextState;
    setParams(entries, { replace: true });
  }

  async function search(event: FormEvent) {
    event.preventDefault();
    // Ids typed on a Persian keyboard count; a token or an order id is taken as typed otherwise.
    const q = asciiDigits(query.trim());
    if (!q || searching) return;
    setSearching(true);
    const epoch = searchEpoch.current;
    try {
      const found = await apiRequest<AdminPurchaseSearchResult>('/v1/admin/purchases/search', { method: 'POST', body: { q } });
      if (epoch === searchEpoch.current) setResults(found);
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
  const failed = results === null && purchases.isError;
  const more = results === null && purchases.hasNextPage;
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader icon={Receipt} title={t('purchases.title')} description={t('purchases.intro')} />
      {results === null && first?.connected === false && (
        <Alert variant="warning">
          <PlugZap aria-hidden="true" />
          <AlertDescription>{t('purchases.storeOff')}</AlertDescription>
        </Alert>
      )}
      <Tabs
        value={store}
        onValueChange={(value) => {
          clear();
          view({ store: value as AppStore });
        }}
        dir={dir}
        className="min-w-0 gap-0"
      >
        <Card className="gap-0 overflow-hidden py-0">
          <div className="flex flex-col gap-3 border-b px-4 py-3.5 lg:flex-row lg:items-center lg:gap-4">
            {/* On a phone the state filter takes its own row when the store tabs leave it too little room for its words. */}
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 sm:flex-nowrap sm:gap-3 lg:flex-1">
              <TabsList aria-label={t('purchases.col.store')}>
                {purchaseStores.map((code) => (
                  <TabsTrigger key={code} value={code}>
                    {t(`store.${code}`)}
                  </TabsTrigger>
                ))}
              </TabsList>
              <span className="relative block max-w-56 min-w-44 flex-1 sm:w-56 sm:flex-none">
                <ListFilter className="pointer-events-none absolute start-2.5 top-1/2 z-10 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                <NativeSelect
                  aria-label={t('purchases.col.state')}
                  className="h-10 ps-8 pe-8"
                  value={state ?? ''}
                  disabled={results !== null}
                  onChange={(event) =>
                    view({
                      state: isPurchaseState(event.target.value) ? event.target.value : null,
                    })
                  }
                >
                  <option value="">{t('purchases.state.all')}</option>
                  {purchaseStates.map((code) => (
                    <option key={code} value={code}>
                      {t(`purchaseState.${code}`)}
                    </option>
                  ))}
                </NativeSelect>
              </span>
            </div>
            {/* On a phone the search comes first (its hint is the longest line of the bar). */}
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
                className={cn('h-10 ps-9 max-sm:h-12', results !== null ? 'pe-32 max-sm:pe-36' : 'pe-24 max-sm:pe-28')}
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
          <TabsContent value={store} className="flex flex-col">
            {results?.matchedBy && (
              <div className="flex items-center gap-2 border-b bg-muted/50 px-5 py-2.5">
                <Badge variant="info">
                  <Search aria-hidden="true" />
                  {t(matchText[results.matchedBy])}
                </Badge>
              </div>
            )}
            {failed && !purchases.data ? (
              <div className="p-4">
                <LoadError error={purchases.error} onRetry={() => void purchases.refetch()} />
              </div>
            ) : results === null && purchases.isPending ? (
              <TableSkeleton rows={8} />
            ) : rows.length === 0 ? (
              results !== null ? (
                <EmptyState icon={SearchX} title={t('purchases.noMatch')} />
              ) : (
                <EmptyState icon={state ? ListFilter : Receipt} title={state ? t('purchases.emptyFiltered') : t('purchases.empty')} />
              )
            ) : (
              <PurchaseTable rows={rows} searched={results !== null} />
            )}
            {failed && purchases.data && (
              <div className="border-t p-4">
                <LoadError error={purchases.error} onRetry={() => void purchases.refetch()} />
              </div>
            )}
            {more && (
              <div className="flex justify-center border-t px-4 py-3">
                <Button variant="outline" size="sm" onClick={() => void purchases.fetchNextPage()} disabled={purchases.isFetchingNextPage}>
                  <ChevronDown aria-hidden="true" />
                  {t('common.loadMore')}
                </Button>
              </div>
            )}
          </TabsContent>
        </Card>
      </Tabs>
    </div>
  );
}

/**
 * The list's rows carry no order id (it never pairs order ids with people in
 * bulk); a search's do, and only then is the column shown.
 */
function PurchaseTable({ rows, searched }: { rows: readonly (AdminPurchaseListItem | AdminPurchaseSummary)[]; searched: boolean }) {
  const { t, locale, dir } = useI18n();
  const navigate = useNavigate();
  // The purchase's page goes back to this store and state.
  const state = listState(useLocation().search);
  const Chevron = dir === 'rtl' ? ChevronLeft : ChevronRight;
  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>{t('purchases.col.product')}</TableHead>
          <TableHead>{t('purchases.col.person')}</TableHead>
          <TableHead className="hidden sm:table-cell">{t('purchases.col.state')}</TableHead>
          <TableHead className="hidden sm:table-cell">{t('purchases.col.purchased')}</TableHead>
          <TableHead className="hidden md:table-cell">{t('purchases.col.expires')}</TableHead>
          {searched && <TableHead className="hidden lg:table-cell">{t('purchases.col.order')}</TableHead>}
          <td aria-hidden="true" className="hidden w-10 sm:table-cell" />
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((p) => (
          <TableRow key={p.id} className="cursor-pointer" onClick={(event) => !(event.target as HTMLElement).closest('a') && void navigate(`/revenue/purchases/${p.id}`, { state })}>
            <TableCell className="max-w-72 py-3.5">
              <span className="grid justify-items-start gap-1.5">
                <Link
                  to={`/revenue/purchases/${p.id}`}
                  state={state}
                  dir="ltr"
                  className="max-w-full truncate rounded-sm font-mono text-[0.8125rem] font-semibold text-foreground hover:text-primary hover:underline"
                  title={p.basePlanId ? `${p.productId} · ${p.basePlanId}` : p.productId}
                >
                  {p.productId}
                  {p.basePlanId && <span className="font-normal text-muted-foreground"> {p.basePlanId}</span>}
                  {p.quantity > 1 && <span> {t('purchases.quantity', { count: p.quantity })}</span>}
                </Link>
                <span className="flex flex-wrap gap-1">
                  <Badge variant="outline">{t(`productKind.${p.kind}`)}</Badge>
                  {searched && <Badge variant="outline">{t(`store.${p.store}`)}</Badge>}
                  {p.isTest && <Badge variant="secondary">{t('purchases.test')}</Badge>}
                </span>
                {/* On a phone the state and the day sit here (their columns are hidden). */}
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-secondary-foreground sm:hidden">
                  <PurchaseStateDot state={p.state} />
                  <span className="whitespace-nowrap">{formatDate(p.purchasedAt, locale)}</span>
                </span>
              </span>
            </TableCell>
            <TableCell className="max-w-56">
              {/* An unclaimed purchase's state already says "no account". */}
              <PersonCell user={p.user} compact />
            </TableCell>
            <TableCell className="hidden sm:table-cell">
              <PurchaseStateDot state={p.state} />
            </TableCell>
            <TableCell className="hidden whitespace-nowrap text-secondary-foreground sm:table-cell">{formatDate(p.purchasedAt, locale)}</TableCell>
            <TableCell className="hidden whitespace-nowrap text-secondary-foreground md:table-cell">{p.expiresAt ? formatDate(p.expiresAt, locale) : t('common.none')}</TableCell>
            {searched && (
              <TableCell className="hidden lg:table-cell">
                {/* The cell keeps the page's direction (start-aligned under its header); only the id reads left to right. */}
                <span className="block max-w-48 truncate font-mono text-xs text-muted-foreground" title={orderIdOf(p) ?? undefined}>
                  {orderIdOf(p) ? <bdi dir="ltr">{orderIdOf(p)}</bdi> : t('common.none')}
                </span>
              </TableCell>
            )}
            <TableCell aria-hidden="true" className="hidden w-10 text-muted-foreground sm:table-cell">
              <Chevron className="size-4" />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function orderIdOf(row: AdminPurchaseListItem | AdminPurchaseSummary): string | null {
  return 'orderId' in row ? row.orderId : null;
}
