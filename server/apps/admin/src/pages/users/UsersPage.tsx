import type { AdminUserFilter, AdminUserSearchResult, AdminUserSummary } from '@app/shared';
import { ArrowDown, ChevronDown, ChevronLeft, ChevronRight, Search, SearchX, Users, X } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { listState } from '@/lib/listState';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsScroller, TabsTrigger } from '@/components/ui/tabs';
import { UserRef } from '@/components/UserRef';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { apiRequest } from '@/lib/api';
import { asciiDigits, formatDate, regionName } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { useListKeys } from '@/lib/listKeys';
import { problemText } from '@/lib/problemText';
import { useUsers } from '@/lib/queries';
import { useSearchHint } from '@/lib/searchHints';
import { showToast } from '@/lib/toast';
import { can } from '@/lib/session';
import { isUserFilter, userFilters } from '@/lib/users';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { ListKeysHint, PersonMarks, StatusBadge } from './parts';

type Row = AdminUserSummary & {
  matchedBy?: AdminUserSearchResult['items'][number]['matchedBy'];
};

/**
 * `/users`: people newest first, a filter (in the URL, as the tabs of the
 * list's card), and a search (never in the URL). J and K move through the
 * rows, Enter opens one.
 */
export function UsersPage() {
  const { t, dir } = useI18n();
  const hint = useSearchHint('users');
  const { me } = useSession();
  // Shadowbans are shown to the roles that may see them only (the API refuses the filter to the others).
  const seesShadowbans = can(me, 'users.shadowban') || can(me, 'moderation.read');
  const filters = userFilters.filter((f) => f !== 'shadowbanned' || seesShadowbans);
  const [params, setParams] = useSearchParams();
  const raw = params.get('filter');
  const filter: AdminUserFilter | null = isUserFilter(raw) && filters.includes(raw) ? raw : null;
  const users = useUsers(filter);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Row[] | null>(null);
  const [searching, setSearching] = useState(false);
  /** Moves when a search ends (cleared, or its box emptied): an answer that arrives after that is dropped. */
  const searchEpoch = useRef(0);

  async function search(event: FormEvent) {
    event.preventDefault();
    // Ids and order numbers typed on a Persian keyboard count (phones the server reads either way).
    const q = asciiDigits(query.trim());
    if (!q || searching) return;
    setSearching(true);
    const epoch = searchEpoch.current;
    try {
      const found = await apiRequest<AdminUserSearchResult>('/v1/admin/users/search', { method: 'POST', body: { q } });
      if (epoch === searchEpoch.current) setResults(found.items);
    } catch (error) {
      showToast((t, lang) => problemText(asApiError(error), t, lang), 'error', 6_000);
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

  const rows: Row[] = results ?? users.data?.pages.flatMap((page) => page.items) ?? [];
  const failed = results === null && users.isError;
  const view = filter ?? 'all';
  const views = ['all', ...filters] as const;
  const more = results === null && users.hasNextPage;
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader icon={Users} title={t('users.title')} description={t('users.intro')} />
      <Tabs
        value={view}
        onValueChange={(value) => setParams(isUserFilter(value) ? { filter: value } : {}, { replace: true })}
        dir={dir}
        className="min-w-0 gap-0"
      >
        <Card data-list-scope="" className="gap-0 overflow-hidden py-0">
          <div className="flex flex-col gap-3 border-b px-4 py-3.5 lg:flex-row lg:items-center lg:gap-4">
            {/* On a phone the search comes first (its hint is long in some languages) and the filters scroll under it. */}
            <TabsScroller value={view} className="min-w-0 lg:-mx-1 lg:flex-1 lg:px-1">
              <TabsList aria-label={t('users.filter.label')}>
                {views.map((f) => (
                  <TabsTrigger key={f} value={f} disabled={results !== null}>
                    {t(`users.filter.${f}` as MessageKey)}
                  </TabsTrigger>
                ))}
              </TabsList>
            </TabsScroller>
            <form role="search" className="relative order-first min-w-0 lg:order-none lg:w-[22rem] lg:shrink-0" onSubmit={(event) => void search(event)}>
              <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              {/* A text box, not type=search: the browser's own clear button would empty the box but leave the results. */}
              <Input
                type="text"
                enterKeyHint="search"
                value={query}
                onChange={(event) => typed(event.target.value)}
                placeholder={hint.placeholder}
                aria-label={t('common.search')}
                {...hint.description}
                autoComplete="off"
                className={cn('h-10 text-ellipsis ps-9 max-sm:h-12', results !== null ? 'pe-32 max-sm:pe-36' : 'pe-24 max-sm:pe-28')}
              />
              <span className="absolute inset-y-1 end-1 flex items-center gap-1">
                {results !== null && (
                  <Button type="button" variant="ghost" size="icon" className="size-8" onClick={clear} aria-label={t('users.search.clear')}>
                    <X aria-hidden="true" />
                  </Button>
                )}
                <Button type="submit" variant="secondary" size="sm" className="h-8" disabled={searching || !query.trim()}>
                  {t('common.search')}
                </Button>
              </span>
            </form>
          </div>
          <TabsContent value={view} className="flex flex-col">
            {/* One state at a time: a failed first read is not an empty list. */}
            {failed && !users.data ? (
              <div className="p-4">
                <LoadError error={users.error} onRetry={() => void users.refetch()} />
              </div>
            ) : results === null && users.isPending ? (
              <TableSkeleton rows={6} />
            ) : rows.length === 0 ? (
              <EmptyState icon={results !== null ? SearchX : Users} title={results !== null ? t('users.noMatch') : t('users.empty')} />
            ) : (
              <UserTable rows={rows} sorted={results === null} />
            )}
            {failed && users.data && (
              <div className="border-t p-4">
                <LoadError error={users.error} onRetry={() => void users.refetch()} />
              </div>
            )}
            {rows.length > 0 && (
              <div className={cn('items-center justify-between gap-3 border-t px-4 py-3', more ? 'flex' : 'hidden md:flex')}>
                <ListKeysHint className="hidden md:flex" />
                {more && (
                  <Button variant="outline" size="sm" className="ms-auto" onClick={() => void users.fetchNextPage()} disabled={users.isFetchingNextPage}>
                    <ChevronDown aria-hidden="true" />
                    {t('common.loadMore')}
                  </Button>
                )}
              </div>
            )}
          </TabsContent>
        </Card>
      </Tabs>
    </div>
  );
}

function UserTable({ rows, sorted }: { rows: readonly Row[]; sorted: boolean }) {
  const { t, locale, dir } = useI18n();
  const navigate = useNavigate();
  // The person's page goes back to this filter.
  const state = listState(useLocation().search);
  const { rowProps } = useListKeys({ items: rows, open: (row) => void navigate(`/users/${row.id}`, { state }) });
  const Chevron = dir === 'rtl' ? ChevronLeft : ChevronRight;
  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>{t('users.col.person')}</TableHead>
          <TableHead>{t('users.col.status')}</TableHead>
          <TableHead className="hidden md:table-cell">{t('users.col.country')}</TableHead>
          <TableHead className="hidden sm:table-cell" aria-sort={sorted ? 'descending' : undefined}>
            <span className="inline-flex items-center gap-1">
              {t('users.col.joined')}
              {sorted && <ArrowDown className="size-3.5" aria-hidden="true" />}
            </span>
          </TableHead>
          <TableHead className="hidden lg:table-cell">{t('users.col.lastActive')}</TableHead>
          <td aria-hidden="true" className="hidden w-10 sm:table-cell" />
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((user, index) => (
          <TableRow
            key={user.id}
            {...rowProps(index)}
            className="cursor-pointer"
            onClick={(event) => !(event.target as HTMLElement).closest('a') && void navigate(`/users/${user.id}`, { state })}
          >
            <TableCell className="max-w-64 min-w-44 py-3.5">
              <UserRef user={user} state={state} size={36} />
            </TableCell>
            <TableCell>
              <span className="flex flex-wrap items-center gap-1.5">
                <StatusBadge status={user.status} />
                <PersonMarks verified={user.verified} shadowbanned={user.shadowbanned} test={user.test} />
                {user.matchedBy && <span className="text-xs text-muted-foreground">{t(`users.match.${user.matchedBy}` as MessageKey)}</span>}
              </span>
            </TableCell>
            <TableCell className="hidden text-secondary-foreground md:table-cell">{user.country ? regionName(user.country, locale) : t('common.none')}</TableCell>
            <TableCell className="hidden whitespace-nowrap text-secondary-foreground sm:table-cell">{formatDate(user.createdAt, locale)}</TableCell>
            <TableCell className="hidden whitespace-nowrap text-secondary-foreground lg:table-cell">
              {user.lastActiveOn ? formatDate(`${user.lastActiveOn}T12:00:00.000Z`, locale) : t('common.none')}
            </TableCell>
            <TableCell aria-hidden="true" className="hidden w-10 text-muted-foreground sm:table-cell">
              <Chevron className="size-4" />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
