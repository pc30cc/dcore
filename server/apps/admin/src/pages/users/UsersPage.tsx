import type { AdminBulkKind, AdminBulkResult } from '@app/shared';
import { ChevronDown, Gift, ListChecks, Search, SearchX, Users, X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/i18n/useI18n';
import { failedOnly, heldBulkKinds, noneChosen, pageChoice, toggleChosen, togglePage, type Chosen } from '@/lib/bulk';
import { mayGiftGroup, mayGiftMany } from '@/lib/gifts';
import { asApiError } from '@/lib/http';
import { isEverybody, peopleParts, peopleQuery, peopleViewOf, searchPeople, usePeopleList, type FoundPerson, type PeopleView, type SearchBy } from '@/lib/people';
import { problemText } from '@/lib/problemText';
import { queryClient, queryKeys } from '@/lib/queries';
import { useSearchHint } from '@/lib/searchHints';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { userFilters } from '@/lib/users';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { BulkDialog } from './BulkDialog';
import { ChosenBar } from './ChosenBar';
import { GroupGiftDialog } from './gift/GroupGiftDialog';
import { SeveralGiftDialog } from './gift/SeveralGiftDialog';
import { ListKeysHint } from './parts';
import { PeopleChips } from './PeopleChips';
import { PeopleList, type PeopleRow } from './PeopleList';

/** What a visit brings with it: the words of the search over the panel, or a handset's id from a person's page; null when it brings none. */
function askedOf(state: unknown): { q: string; by: SearchBy } | null {
  if (typeof state !== 'object' || state === null || !('search' in state) || typeof state.search !== 'string' || state.search.trim() === '') return null;
  return { q: state.search, by: 'by' in state && state.by === 'device' ? 'device' : 'person' };
}

/**
 * `/users`: everybody, the newest first. A search finds one person (what is
 * typed never stands in the address), the chips make the list smaller (what
 * is chosen does stand there, so a list can be kept and come back to). With
 * the permission for it several people are chosen at once, for a gift or
 * for what the capsule holds behind its dots; the owner gives to everybody
 * the chips have left.
 */
export function UsersPage() {
  const { t } = useI18n();
  const { me } = useSession();
  const hint = useSearchHint('users');
  // The accounts of one handset are the linked accounts: for the roles that see those.
  const handsets = can(me, 'moderation.read');
  // Hidden accounts are named to the roles that may know of them (the API refuses the filter to the others), complaints to those that read them.
  const seesHidden = can(me, 'users.shadowban') || can(me, 'moderation.read');
  const states = userFilters.filter((state) => state !== 'shadowbanned' || seesHidden);
  const parts = peopleParts.filter((part) => part !== 'complaint' || can(me, 'reports.read'));
  const [params, setParams] = useSearchParams();
  const view = allowed(peopleViewOf(params), states, parts);
  const people = usePeopleList(view);

  const bulkKinds = heldBulkKinds(me);
  const giftsMany = mayGiftMany(me);
  const mayChoose = bulkKinds.length > 0 || giftsMany;
  const [choosing, setChoosing] = useState(false);
  const [chosen, setChosen] = useState<Chosen>(noneChosen);
  const [bulk, setBulk] = useState<AdminBulkKind | null>(null);
  const [giving, setGiving] = useState<'several' | 'group' | null>(null);

  const [query, setQuery] = useState('');
  const [results, setResults] = useState<FoundPerson[] | null>(null);
  const [searching, setSearching] = useState(false);
  /** The search shown, asked again after something was done to the people it found. */
  const shownFor = useRef<{ q: string; by: SearchBy } | null>(null);
  /** Moves when a search ends (its box emptied): an answer that arrives after that is dropped. */
  const searchEpoch = useRef(0);

  // What the visit came with is looked up once, then forgotten: it may be a phone number, whose every look is counted and written down.
  const navigate = useNavigate();
  const location = useLocation();
  const { key: visit, search: address } = location;
  const asked = askedOf(location.state as unknown);
  const [taken, setTaken] = useState<string | null>(null);
  if (asked !== null && taken !== visit) {
    setTaken(visit);
    setQuery(asked.by === 'person' ? asked.q : '');
  }
  const lookedUp = useRef<string | null>(null);
  useEffect(() => {
    if (asked === null || lookedUp.current === visit) return;
    lookedUp.current = visit;
    void lookUp(asked.q, asked.by);
    void navigate({ search: address }, { replace: true, state: null });
  });

  async function lookUp(q: string, by: SearchBy) {
    if (q.trim() === '' || searching) return;
    setSearching(true);
    setChosen(noneChosen);
    shownFor.current = { q, by };
    const epoch = searchEpoch.current;
    try {
      const found = await searchPeople(q, by, handsets);
      if (epoch === searchEpoch.current) setResults(found);
    } catch (error) {
      showToast((t, lang) => problemText(asApiError(error), t, lang), 'error', 6_000);
    } finally {
      setSearching(false);
    }
  }

  function endSearch() {
    searchEpoch.current += 1;
    shownFor.current = null;
    setQuery('');
    setResults(null);
    // The people chosen among the results go with them (the list's own stay while no search was shown).
    if (results !== null) setChosen(noneChosen);
  }

  /** An emptied box ends the search, one still under way too: the list comes back. */
  function typed(value: string) {
    setQuery(value);
    if (value === '') endSearch();
  }

  function narrow(next: PeopleView) {
    setChosen(noneChosen);
    setParams(peopleQuery(next), { replace: true });
  }

  /** After something was done to the chosen people: those it failed for stay chosen, and the page is read again. `null`: it had been done before, and that answer was lost. */
  function answered(result: AdminBulkResult | null) {
    const left = result === null ? noneChosen : failedOnly(chosen, result.results);
    setChosen(left);
    if (left.size === 0) setChoosing(false);
    for (const item of result?.results ?? []) if (item.outcome === 'done') void queryClient.invalidateQueries({ queryKey: queryKeys.user(item.user.id) });
    void queryClient.invalidateQueries({ queryKey: ['users'] });
    const again = shownFor.current;
    if (results !== null && again) {
      const epoch = searchEpoch.current;
      void searchPeople(again.q, again.by, handsets)
        .then((found) => {
          if (epoch === searchEpoch.current) setResults(found);
        })
        // The list stays as it was: the next search reads it again.
        .catch(() => undefined);
    }
  }

  const rows: PeopleRow[] = results ?? people.data?.pages.flatMap((page) => page.items) ?? [];
  const failed = results === null && people.isError;
  const more = results === null && people.hasNextPage;
  const everybody = isEverybody(view);
  const page = pageChoice(chosen, rows);
  // A group's gift goes by the same chips, but never by a complaint or by a state of the account.
  const mayGiveAll = results === null && mayGiftGroup(me) && view.complaint === undefined && view.filter === undefined;
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader title={t('users.title')} description={t('users.intro')} />
      <div className="grid grid-cols-1 gap-2">
        <form
          role="search"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            void lookUp(query, 'person');
          }}
          className="relative w-full lg:max-w-2xl"
        >
          <Search className="pointer-events-none absolute start-4 top-1/2 size-[18px] -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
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
            className={cn('h-12 rounded-full ps-11 text-ellipsis shadow-card max-sm:h-13', query !== '' || results !== null ? 'pe-32' : 'pe-24')}
          />
          <span className="absolute inset-y-1.5 end-1.5 flex items-center gap-1">
            {(query !== '' || results !== null) && (
              <Button type="button" variant="ghost" size="icon" className="size-9 rounded-full max-sm:size-10" onClick={endSearch} aria-label={t('users.search.clear')} title={t('users.search.clear')}>
                <X aria-hidden="true" />
              </Button>
            )}
            <Button type="submit" variant="secondary" className="h-9 rounded-full px-4 max-sm:h-10" disabled={searching || !query.trim()}>
              {t('common.search')}
            </Button>
          </span>
        </form>
        <PeopleChips view={view} parts={parts} states={states} onChange={narrow} disabled={results !== null} />
      </div>

      <section data-list-scope="" aria-label={t('users.title')} className={cn('-mt-2 overflow-hidden rounded-2xl border bg-card shadow-card', chosen.size > 0 && 'mb-24')}>
        <div className={results?.length === 0 ? 'sr-only' : 'flex min-h-14 items-center gap-2 border-b py-2 ps-4 pe-2 sm:ps-5 sm:pe-3'}>
          {choosing ? (
            <>
              <label className="flex min-h-10 min-w-0 flex-1 cursor-pointer items-center gap-3.5 text-sm font-medium">
                <input
                  type="checkbox"
                  className="size-5 shrink-0 accent-primary"
                  checked={page.checked}
                  disabled={page.disabled}
                  ref={(box) => {
                    if (box) box.indeterminate = page.indeterminate;
                  }}
                  onChange={() => setChosen((current) => togglePage(current, rows))}
                />
                <span className="truncate">{t('users.bulk.selectPage')}</span>
              </label>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setChoosing(false);
                  setChosen(noneChosen);
                }}
              >
                {t('users.choose.done')}
              </Button>
            </>
          ) : (
            <>
              {/* On a phone the line gives its place to what can be done; a count of what was found keeps it. */}
              <p role="status" className={cn('min-w-0 flex-1 text-[0.8125rem] leading-[1.7] text-muted-foreground', results === null && rows.length > 0 && (mayGiveAll || mayChoose) && 'max-sm:sr-only')}>
                {results !== null ? t('users.list.found', { count: results.length }) : view.unliked ? t('users.list.unliked') : t('users.list.newest')}
              </p>
              {mayGiveAll && rows.length > 0 && (
                <Button variant="ghost" size="sm" className="max-sm:flex-1" onClick={() => setGiving('group')}>
                  <Gift aria-hidden="true" />
                  {t(everybody ? 'gift.group.everybody' : 'gift.group.these')}
                </Button>
              )}
              {mayChoose && rows.length > 0 && (
                <Button variant="ghost" size="sm" className={cn(results === null && 'max-sm:flex-1')} onClick={() => setChoosing(true)}>
                  <ListChecks aria-hidden="true" />
                  {t('users.choose')}
                </Button>
              )}
            </>
          )}
        </div>
        {/* One state at a time: a failed first read is not an empty list. */}
        {failed && !people.data ? (
          <div className="p-4">
            <LoadError error={people.error} onRetry={() => void people.refetch()} />
          </div>
        ) : results === null && people.isPending ? (
          <TableSkeleton rows={8} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={results !== null || !everybody ? SearchX : Users}
            title={t(results !== null ? 'users.noMatch' : everybody ? 'users.empty' : 'users.none')}
            action={
              results === null &&
              !everybody && (
                <Button variant="outline" onClick={() => narrow({})}>
                  {t('users.chips.clear')}
                </Button>
              )
            }
          />
        ) : (
          <PeopleList rows={rows} label={t('users.title')} choice={choosing ? { chosen, toggle: (person, on) => setChosen((current) => toggleChosen(current, person, on)) } : null} />
        )}
        {failed && people.data && (
          <div className="border-t p-4">
            <LoadError error={people.error} onRetry={() => void people.refetch()} />
          </div>
        )}
        {more && (
          <div className="flex justify-center border-t px-4 py-3">
            <Button variant="ghost" onClick={() => void people.fetchNextPage()} disabled={people.isFetchingNextPage}>
              <ChevronDown aria-hidden="true" />
              {t('common.loadMore')}
            </Button>
          </div>
        )}
        {rows.length > 0 && !choosing && <ListKeysHint quiet />}
      </section>

      <ChosenBar count={chosen.size} kinds={bulkKinds} onGive={giftsMany ? () => setGiving('several') : null} onAct={setBulk} onClear={() => setChosen(noneChosen)} />
      {bulk && <BulkDialog kind={bulk} people={[...chosen.values()]} onClose={() => setBulk(null)} onAnswered={answered} />}
      {giving === 'several' && <SeveralGiftDialog people={[...chosen.values()]} onClose={() => setGiving(null)} onAnswered={answered} />}
      {giving === 'group' && <GroupGiftDialog from={view} onClose={() => setGiving(null)} />}
    </div>
  );
}

/** What of a view this role may ask for: an address somebody else sent can hold more. */
function allowed(view: PeopleView, states: readonly string[], parts: readonly string[]): PeopleView {
  const out: PeopleView = { ...view };
  if (out.filter !== undefined && !states.includes(out.filter)) delete out.filter;
  if (out.complaint !== undefined && !parts.includes('complaint')) delete out.complaint;
  return out;
}
