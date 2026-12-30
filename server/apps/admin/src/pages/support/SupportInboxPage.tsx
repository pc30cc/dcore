import type { AdminSupportTag, AdminTicketSummary, AdminTicketView } from '@app/shared';
import { Archive, CheckCircle2, Hourglass, Inbox, Search, SearchX, Tag, UserCheck, X, type LucideIcon } from 'lucide-react';
import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import type { Tone } from '@/components/ui/icon-chip';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { Translate } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { formatPlain } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { useSearchHint } from '@/lib/searchHints';
import { can } from '@/lib/session';
import {
  categoryFilters,
  dueView,
  isTicketView,
  lateness,
  searchTarget,
  searchTickets,
  supportCategories,
  teamViews,
  ticketListOf,
  ticketListQuery,
  ticketViews,
  useIsTeam,
  useNow,
  useSupportTags,
  useTickets,
  type TicketList as List,
} from '@/lib/support';
import { showToast } from '@/lib/toast';
import { useSelectedInView } from '@/lib/useSelectedInView';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { GrantsLoading, More } from '../revenue/GrantsLoading';
import { Chip } from '../users/Chip';
import { ListKeysHint } from '../users/parts';
import { TicketList } from './TicketList';

/** What an empty view shows: work that is done in green, the rest quiet. */
const EMPTY: Readonly<Record<AdminTicketView, { icon: LucideIcon; tone: Tone }>> = {
  queue: { icon: CheckCircle2, tone: 'green' },
  unassigned: { icon: UserCheck, tone: 'green' },
  mine: { icon: Inbox, tone: 'neutral' },
  waiting: { icon: Hourglass, tone: 'neutral' },
  closed: { icon: Archive, tone: 'neutral' },
};

/**
 * `/support`: who waits for an answer, those who wait too long first; one
 * press from there is the talk. Its head answers «is anybody waiting». A
 * view a tab, a topic and a tag a chip (in the address, so a list can be
 * kept and come back to); a name finds that person's requests, and is
 * never put there. The list reads itself again while it is looked at. J
 * and K move through it, Enter opens a request.
 */
export function SupportInboxPage() {
  const { t, dir, locale } = useI18n();
  const { me } = useSession();
  const hint = useSearchHint('support');
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const list = ticketListOf(params);
  const tickets = useTickets(list);
  const tags = useSupportTags();
  const team = useIsTeam();
  const items = tickets.data?.pages.flatMap((page) => page.items) ?? [];

  const [query, setQuery] = useState('');
  const [results, setResults] = useState<AdminTicketSummary[] | null>(null);
  const [searching, setSearching] = useState(false);
  /** Moves when a search ends: an answer that arrives after that is dropped. */
  const epoch = useRef(0);

  const strip = useRef<HTMLDivElement>(null);
  const shown = results === null ? list.view : '';
  useSelectedInView(strip, shown, locale);
  // Whose a request is matters once more than one person answers; an address that asks for it is answered all the same.
  const views = ticketViews.filter((view) => team || !teamViews.includes(view) || view === list.view);

  function show(next: Partial<List>) {
    setParams(ticketListQuery({ ...list, ...next }), { replace: true });
  }

  function endSearch() {
    epoch.current += 1;
    setQuery('');
    setResults(null);
  }

  async function search(event: FormEvent) {
    event.preventDefault();
    if (query.trim() === '' || searching) return;
    const target = searchTarget(query);
    if ('open' in target) return void navigate(target.open);
    // A phone number is looked up among the people, where every look is counted and written down.
    if ('phone' in target && can(me, 'users.read')) return void navigate('/users', { state: { search: target.phone } });
    const asked = (epoch.current += 1);
    setSearching(true);
    try {
      const found = await searchTickets(query.trim());
      if (asked === epoch.current) setResults(found);
    } catch (error) {
      showToast((t, lang) => problemText(asApiError(error), t, lang), 'error', 6_000);
    } finally {
      setSearching(false);
    }
  }

  const rows = results ?? items;
  const failed = results === null && tickets.isError;
  const narrowed = list.category !== null || list.tag !== null;
  const card = (
    <section data-list-scope="" aria-label={t('support.title')} className="overflow-hidden rounded-2xl border bg-card shadow-card">
      {results !== null && (
        <p role="status" className={rows.length === 0 ? 'sr-only' : 'border-b px-4 py-3 text-[0.8125rem] leading-[1.7] text-muted-foreground sm:px-5'}>
          {t('support.search.found', { count: results.length })}
        </p>
      )}
      {failed && !tickets.data ? (
        <div className="p-4">
          <LoadError error={tickets.error} onRetry={() => void tickets.refetch()} />
        </div>
      ) : results === null && tickets.isPending ? (
        <GrantsLoading />
      ) : rows.length === 0 ? (
        results !== null ? (
          <EmptyState icon={SearchX} title={t('support.search.none')} />
        ) : narrowed ? (
          <EmptyState
            icon={SearchX}
            title={t('support.empty.filtered')}
            action={
              <Button variant="outline" onClick={() => show({ category: null, tag: null })}>
                {t('users.chips.clear')}
              </Button>
            }
          />
        ) : (
          <EmptyState icon={EMPTY[list.view].icon} tone={EMPTY[list.view].tone} title={t(`support.empty.${list.view}`)} />
        )
      ) : (
        <TicketList rows={rows} label={t('support.title')} tags={tags.data?.items} team={team} late={results === null && dueView(list.view)} mixed={results !== null || list.view === 'mine'} />
      )}
      {failed && tickets.data && (
        <div className="border-t p-4">
          <LoadError error={tickets.error} onRetry={() => void tickets.refetch()} />
        </div>
      )}
      <More show={results === null && tickets.hasNextPage} busy={tickets.isFetchingNextPage} onMore={() => void tickets.fetchNextPage()} />
      {rows.length > 0 && <ListKeysHint quiet />}
    </section>
  );

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader title={t('support.title')} description={<Answer list={list} rows={items} pending={tickets.isPending} failed={tickets.isError} more={tickets.hasNextPage} searching={results !== null} />} />
      <Tabs value={shown} onValueChange={(view) => isTicketView(view) && (endSearch(), show({ view }))} dir={dir} className="min-w-0 gap-0">
        <form role="search" onSubmit={(event) => void search(event)} className="relative w-full lg:max-w-2xl">
          <Search className="pointer-events-none absolute start-4 top-1/2 size-[18px] -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          {/* A text box, not type=search: the browser's own clear button would empty the box but leave the results. */}
          <Input
            type="text"
            enterKeyHint="search"
            value={query}
            onChange={(event) => (event.target.value === '' ? endSearch() : setQuery(event.target.value))}
            placeholder={hint.placeholder}
            aria-label={t('common.search')}
            {...hint.description}
            autoComplete="off"
            spellCheck={false}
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
        {/* The views, then what makes them smaller, in one strip that stays at the head of the page. */}
        <div className="sticky top-(--shell-head) z-20 -mx-4 mt-2 bg-background/92 py-2 backdrop-blur-md sm:-mx-6 lg:-mx-10">
          <div ref={strip} className="flex items-center gap-2 overflow-x-auto px-4 py-1 [scrollbar-width:none] sm:px-6 lg:px-10">
            <TabsList aria-label={t('support.title')} className="shrink-0">
              {views.map((view) => (
                <TabsTrigger key={view} value={view} className="h-9.5 rounded-full px-3.5 max-sm:h-10.5">
                  {t(`support.view.${view}`)}
                </TabsTrigger>
              ))}
            </TabsList>
            <Narrow list={list} tags={tags.data?.items} onChange={show} disabled={results !== null} />
          </div>
        </div>
        {results !== null ? <div className="pt-1">{card}</div> : <TabsContent value={list.view} className="pt-1">{card}</TabsContent>}
      </Tabs>
    </div>
  );
}

/** The page's answer: how many wait for the team and how many of them too long; of the other views, what they hold. */
function Answer({ list, rows, pending, failed, more, searching }: { list: List; rows: readonly AdminTicketSummary[]; pending: boolean; failed: boolean; more: boolean; searching: boolean }): ReactNode {
  const { t } = useI18n();
  const now = useNow();
  const narrowed = list.category !== null || list.tag !== null;
  if (list.view === 'queue' && pending) return <span aria-hidden="true" className="inline-block h-4 w-56 max-w-full animate-pulse rounded-md bg-accent align-middle" />;
  if (list.view === 'queue' && failed && rows.length === 0) return null;
  if (list.view === 'queue' && !narrowed) return waiting(rows, more, now, t);
  const said = list.view !== 'queue' ? t(`support.about.${list.view}`) : more ? null : t('support.search.found', { count: rows.length });
  // Of what a search found it says nothing: its line stays, so that nothing under it moves.
  return searching && said ? <span className="invisible">{said}</span> : said;
}

function waiting(rows: readonly AdminTicketSummary[], more: boolean, now: number, t: Translate): string {
  if (rows.length === 0) return t('support.waiting.none');
  const late = rows.filter((ticket) => lateness(ticket, now) === 'late').length;
  const some = t(more ? 'support.waiting.more' : 'support.waiting.some', { count: rows.length });
  // Every one read so far is late and there are more: how many are late is not known.
  return late === 0 || (more && late === rows.length) ? some : `${some} ${t('support.waiting.late', { count: late })}`;
}

/** A topic (not among the closed ones) and a tag, a chip each that opens its choices. */
function Narrow({ list, tags, onChange, disabled }: { list: List; tags: readonly AdminSupportTag[] | undefined; onChange: (next: Partial<List>) => void; disabled: boolean }) {
  const { t, dir, locale } = useI18n();
  // The tags in use first, then the ones turned off (older requests still carry them), each by name.
  const ordered = [...(tags ?? [])].sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
  const tag = ordered.find((it) => it.id === list.tag);
  const topics = categoryFilters(list.view);
  if (!topics && ordered.length === 0 && list.tag === null) return null;
  return (
    <div role="group" aria-label={t('users.chips')} className="flex shrink-0 items-center gap-2 before:mx-1 before:h-5 before:w-px before:bg-border-strong">
      {topics && (
        <DropdownMenu dir={dir}>
          <DropdownMenuTrigger asChild disabled={disabled}>
            <Chip on={list.category !== null} opens>
              {t(list.category === null ? 'support.filter.category' : `supportCategory.${list.category}`)}
            </Chip>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {supportCategories.map((category) => (
              <DropdownMenuCheckboxItem key={category} checked={list.category === category} onCheckedChange={(on) => onChange({ category: on ? category : null })}>
                {t(`supportCategory.${category}`)}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {(ordered.length > 0 || list.tag !== null) && (
        <DropdownMenu dir={dir}>
          <DropdownMenuTrigger asChild disabled={disabled}>
            <Chip on={list.tag !== null} icon={Tag} opens>
              {/* A tag in the address that the list no longer has still shows as chosen. */}
              <bdi className="max-w-40 truncate">{list.tag === null ? t('support.filter.tag') : (tag?.name ?? formatPlain(list.tag, locale))}</bdi>
            </Chip>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-80 overflow-y-auto">
            {ordered.map((it) => (
              <DropdownMenuCheckboxItem key={it.id} checked={it.id === list.tag} onCheckedChange={(on) => onChange({ tag: on ? it.id : null })}>
                <bdi>{it.active ? it.name : t('support.filter.tagOff', { name: it.name })}</bdi>
              </DropdownMenuCheckboxItem>
            ))}
            {list.tag !== null && !tag && (
              <DropdownMenuCheckboxItem checked onCheckedChange={() => onChange({ tag: null })}>
                {formatPlain(list.tag, locale)}
              </DropdownMenuCheckboxItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
