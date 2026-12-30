import type { AdminBulkKind, AdminBulkResult, AdminUserFilter, AdminUserSearchResult, AdminUserSummary } from '@app/shared';
import { ArrowDown, ChevronDown, ChevronLeft, ChevronRight, Search, SearchX, Users, X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { listState } from '@/lib/listState';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsScroller, TabsTrigger } from '@/components/ui/tabs';
import { UserRef } from '@/components/UserRef';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { apiRequest } from '@/lib/api';
import { BULK_USERS_MAX, BULK_USERS_MIN, failedOnly, heldBulkKinds, noneChosen, pageChoice, toggleChosen, togglePage, type Chosen } from '@/lib/bulk';
import { asciiDigits, formatDate, formatDateTime, regionName } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { useListKeys } from '@/lib/listKeys';
import { problemText } from '@/lib/problemText';
import { queryClient, queryKeys, useUsers } from '@/lib/queries';
import { useSearchHint } from '@/lib/searchHints';
import { showToast } from '@/lib/toast';
import { can } from '@/lib/session';
import { isUserFilter, userFilters } from '@/lib/users';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { BulkDialog } from './BulkDialog';
import { ListKeysHint, PersonMarks, StatusBadge } from './parts';

type Found = AdminUserSearchResult['items'][number];
type Row = AdminUserSummary & {
  matchedBy?: Found['matchedBy'];
  device?: Found['device'];
};

/** What a search looks for: a person (id, phone, order or name) or a device id. */
type SearchBy = 'person' | 'device';

/** The search's body: `by` only for a device id (without it the server searches as it always has). */
function searchBody(q: string, by: SearchBy): { q: string; by?: 'device' } {
  return by === 'device' ? { q, by: 'device' } : { q };
}

/** The bar's word for each bulk kind: the person page's menu words. */
const bulkWords: Readonly<Record<AdminBulkKind, MessageKey>> = {
  warn: 'action.menu.warn',
  suspend: 'action.menu.suspend',
  ban: 'action.menu.ban',
  shadowban: 'action.menu.shadowban',
  'revoke-sessions': 'action.menu.signOut',
};

/** The words a visit brings from the search over the panel; null when it brings none. */
function askedOf(state: unknown): string | null {
  const search = typeof state === 'object' && state !== null && 'search' in state ? state.search : null;
  return typeof search === 'string' && search.trim() !== '' ? search : null;
}

/**
 * `/users`: people newest first, a filter (in the URL, as the tabs of the
 * list's card), and a search (never in the URL). J and K move through the
 * rows, Enter opens one. With users.bulk and an action's own permission,
 * each row has a box: the people chosen (kept across "Load more", dropped
 * by another filter or search, at most 50) take one action at once.
 */
export function UsersPage() {
  const { t, dir } = useI18n();
  const { me } = useSession();
  // A device id finds the accounts of one device and its twins: the linked-accounts view (moderation.read).
  const findsDevices = can(me, 'moderation.read');
  const [chosenBy, setChosenBy] = useState<SearchBy>('person');
  const by: SearchBy = findsDevices ? chosenBy : 'person';
  const personHint = useSearchHint('users');
  const deviceHint = useSearchHint('usersDevice');
  const hint = by === 'device' ? deviceHint : personHint;
  // Shadowbans are shown to the roles that may see them only (the API refuses the filter to the others).
  const seesShadowbans = can(me, 'users.shadowban') || can(me, 'moderation.read');
  const filters = userFilters.filter((f) => f !== 'shadowbanned' || seesShadowbans);
  const [params, setParams] = useSearchParams();
  const raw = params.get('filter');
  const filter: AdminUserFilter | null = isUserFilter(raw) && filters.includes(raw) ? raw : null;
  const users = useUsers(filter);
  const bulkKinds = heldBulkKinds(me);
  const [chosen, setChosen] = useState<Chosen>(noneChosen);
  const [bulk, setBulk] = useState<AdminBulkKind | null>(null);
  /** The text of the search shown (and what it looked for), read again after a bulk action. */
  const searched = useRef('');
  const searchedBy = useRef<SearchBy>('person');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Row[] | null>(null);
  const [searching, setSearching] = useState(false);
  /** Moves when a search ends (cleared, or its box emptied): an answer that arrives after that is dropped. */
  const searchEpoch = useRef(0);

  // What the search over the panel was asked for comes with the visit, never in the address (it may be a phone number): looked up once, then forgotten.
  const navigate = useNavigate();
  const location = useLocation();
  const { key: visit, search: address } = location;
  const asked = askedOf(location.state as unknown);
  const [taken, setTaken] = useState<string | null>(null);
  if (asked !== null && taken !== visit) {
    setTaken(visit);
    setQuery(asked);
    setChosenBy('person');
  }
  const box = useRef<HTMLFormElement>(null);
  /** The visit already looked up: a phone number's search is counted and written down, so one visit asks once. */
  const lookedUp = useRef<string | null>(null);
  useEffect(() => {
    if (asked === null || lookedUp.current === visit) return;
    lookedUp.current = visit;
    box.current?.requestSubmit();
    void navigate({ search: address }, { replace: true, state: null });
  }, [asked, visit, address, navigate]);

  async function search(event: FormEvent) {
    event.preventDefault();
    // Ids and order numbers typed on a Persian keyboard count (phones the server reads either way).
    const q = asciiDigits(query.trim());
    if (!q || searching) return;
    setSearching(true);
    setChosen(noneChosen);
    searched.current = q;
    searchedBy.current = by;
    const epoch = searchEpoch.current;
    try {
      const found = await apiRequest<AdminUserSearchResult>('/v1/admin/users/search', { method: 'POST', body: searchBody(q, by) });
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
    // The people chosen among the results go with them (the list's own stay while no search was shown).
    if (results !== null) setChosen(noneChosen);
  }

  /** After a bulk action: the failed people stay chosen, the list (or the search) is read again. */
  function answered(result: AdminBulkResult) {
    setChosen((current) => failedOnly(current, result.results));
    for (const item of result.results) if (item.outcome === 'done') void queryClient.invalidateQueries({ queryKey: queryKeys.user(item.user.id) });
    void queryClient.invalidateQueries({ queryKey: ['users'] });
    if (results !== null && searched.current) {
      const epoch = searchEpoch.current;
      void apiRequest<AdminUserSearchResult>('/v1/admin/users/search', { method: 'POST', body: searchBody(searched.current, searchedBy.current) })
        .then((found) => {
          if (epoch === searchEpoch.current) setResults(found.items);
        })
        // The list stays as it was: the next search reads it again.
        .catch(() => undefined);
    }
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
        onValueChange={(value) => {
          setChosen(noneChosen);
          setParams(isUserFilter(value) ? { filter: value } : {}, { replace: true });
        }}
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
            <form
              ref={box}
              role="search"
              className={cn('order-first flex min-w-0 flex-col gap-2 sm:flex-row lg:order-none lg:shrink-0', findsDevices ? 'lg:w-[32rem]' : 'lg:w-[22rem]')}
              onSubmit={(event) => void search(event)}
            >
              {/* Device ids for the roles that see linked accounts; on a phone the choice sits above the box. */}
              {findsDevices && (
                <div className="sm:w-36 sm:shrink-0">
                  <NativeSelect aria-label={t('users.search.by')} className="h-10 max-sm:h-12" value={by} onChange={(event) => setChosenBy(event.target.value === 'device' ? 'device' : 'person')}>
                    <option value="person">{t('users.search.by.person')}</option>
                    <option value="device">{t('users.search.by.device')}</option>
                  </NativeSelect>
                </div>
              )}
              <div className="relative min-w-0 flex-1">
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
              </div>
            </form>
          </div>
          {bulkKinds.length > 0 && chosen.size > 0 && (
            <div role="toolbar" aria-label={t('users.bulk.bar')} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b bg-primary-soft px-4 py-2.5">
              <span className="text-sm font-medium tabular-nums" aria-live="polite">
                {t('users.bulk.selected', { count: chosen.size })}
              </span>
              <Button variant="ghost" size="sm" onClick={() => setChosen(noneChosen)}>
                {t('users.bulk.clear')}
              </Button>
              <span className="flex flex-wrap gap-2 sm:ms-auto">
                {bulkKinds.map((kind) => (
                  <Button key={kind} variant={kind === 'ban' || kind === 'suspend' ? 'destructive' : 'outline'} size="sm" disabled={chosen.size < BULK_USERS_MIN} onClick={() => setBulk(kind)}>
                    {t(bulkWords[kind])}
                  </Button>
                ))}
              </span>
              {chosen.size < BULK_USERS_MIN && <p className="w-full text-xs text-muted-foreground">{t('users.bulk.min', { min: BULK_USERS_MIN })}</p>}
              {chosen.size >= BULK_USERS_MAX && <p className="w-full text-xs text-muted-foreground">{t('users.bulk.cap', { max: BULK_USERS_MAX })}</p>}
            </div>
          )}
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
              <UserTable
                rows={rows}
                sorted={results === null}
                choice={
                  bulkKinds.length > 0
                    ? { chosen, toggle: (user, on) => setChosen((current) => toggleChosen(current, user, on)), togglePage: () => setChosen((current) => togglePage(current, rows)) }
                    : null
                }
              />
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
      {bulk && (
        <BulkDialog
          kind={bulk}
          people={[...chosen.values()]}
          onClose={() => setBulk(null)}
          onAnswered={answered}
        />
      )}
    </div>
  );
}

interface RowChoice {
  chosen: Chosen;
  toggle: (user: AdminUserSummary, on: boolean) => void;
  togglePage: () => void;
}

function UserTable({ rows, sorted, choice }: { rows: readonly Row[]; sorted: boolean; choice: RowChoice | null }) {
  const { t, locale, dir } = useI18n();
  const navigate = useNavigate();
  // The person's page goes back to this filter.
  const state = listState(useLocation().search);
  const { rowProps } = useListKeys({ items: rows, open: (row) => void navigate(`/users/${row.id}`, { state }) });
  const Chevron = dir === 'rtl' ? ChevronLeft : ChevronRight;
  const page = choice ? pageChoice(choice.chosen, rows) : null;
  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          {choice && page && (
            <TableHead className="w-10">
              <input
                type="checkbox"
                aria-label={t('users.bulk.selectPage')}
                className="size-4 accent-primary align-middle"
                checked={page.checked}
                disabled={page.disabled}
                ref={(box) => {
                  if (box) box.indeterminate = page.indeterminate;
                }}
                onChange={choice.togglePage}
              />
            </TableHead>
          )}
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
            onClick={(event) => !(event.target as HTMLElement).closest('a, [data-choice]') && void navigate(`/users/${user.id}`, { state })}
          >
            {choice && (
              <TableCell className="w-10" data-choice="">
                <input
                  type="checkbox"
                  aria-label={t('users.bulk.choose', { name: user.name ?? t('users.noName') })}
                  className="size-4 accent-primary align-middle"
                  checked={choice.chosen.has(user.id)}
                  disabled={!choice.chosen.has(user.id) && choice.chosen.size >= BULK_USERS_MAX}
                  onChange={(event) => choice.toggle(user, event.target.checked)}
                />
              </TableCell>
            )}
            <TableCell className="max-w-64 min-w-44 py-3.5">
              <UserRef user={user} state={state} size={36} />
            </TableCell>
            <TableCell>
              <span className="flex flex-wrap items-center gap-1.5">
                <StatusBadge status={user.status} />
                <PersonMarks verified={user.verified} shadowbanned={user.shadowbanned} test={user.test} />
                {user.matchedBy && <span className="text-xs text-muted-foreground">{t(`users.match.${user.matchedBy}` as MessageKey)}</span>}
                {user.device && <span className="text-xs text-muted-foreground">{t('users.deviceUsed', { date: formatDateTime(user.device.lastUsedAt, locale) })}</span>}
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
