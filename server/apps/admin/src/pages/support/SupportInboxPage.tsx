import type { AdminSupportTag, AdminTicketSummary, AdminTicketView, SupportCategory } from '@app/shared';
import { Archive, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, FlaskConical, Hourglass, Inbox, Search, SearchX, Settings, UserCheck } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import type { Tone } from '@/components/ui/icon-chip';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsScroller, TabsTrigger } from '@/components/ui/tabs';
import { UserRef } from '@/components/UserRef';
import { useI18n } from '@/i18n/useI18n';
import { formatDate, formatDateTime, formatTime } from '@/lib/format';
import { useListKeys } from '@/lib/listKeys';
import { listState } from '@/lib/listState';
import { useSearchHint } from '@/lib/searchHints';
import { categoryFilters, dueView, isSupportCategory, isTicketView, searchTarget, supportCategories, tagParam, ticketTitle, ticketViews, useNow, useSupportTags, useTickets } from '@/lib/support';
import { cn } from '@/lib/utils';
import { RefreshButton } from '../moderation/QueueParts';
import { ListKeysHint } from '../users/parts';
import { CategoryBadge, DueChip, TagChips, TicketStatusBadge } from './parts';

/**
 * `/support`: the team's inbox. A view per tab (`?view=`), a category and a
 * tag (`?category=`, `?tag=`); the search box opens a request by its number
 * or a person's Support tab by public id, and puts no text in the address.
 * J and K move through the requests, Enter opens one.
 */
export function SupportInboxPage() {
  const { t, dir } = useI18n();
  const [params, setParams] = useSearchParams();
  const rawView = params.get('view');
  const view: AdminTicketView = isTicketView(rawView) ? rawView : 'queue';
  const rawCategory = params.get('category');
  const category: SupportCategory | null = categoryFilters(view) && isSupportCategory(rawCategory) ? rawCategory : null;
  const tag = tagParam(params.get('tag'));
  const tickets = useTickets(view, category, tag);
  const tags = useSupportTags();
  const items = tickets.data?.pages.flatMap((page) => page.items) ?? [];
  const filtered = category !== null || tag !== null;
  const more = tickets.hasNextPage;

  /** The address of a view and its filters (`queue` and "all" write nothing; the closed view keeps no category). */
  function show(next: { view?: AdminTicketView; category?: SupportCategory | null; tag?: number | null }) {
    const v = next.view ?? view;
    const c = next.category !== undefined ? next.category : category;
    const g = next.tag !== undefined ? next.tag : tag;
    const out: Record<string, string> = {};
    if (v !== 'queue') out['view'] = v;
    if (c && categoryFilters(v)) out['category'] = c;
    if (g !== null) out['tag'] = String(g);
    setParams(out, { replace: true });
  }

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        title={t('support.title')}
        actions={
          <>
            <RefreshButton onClick={() => void tickets.refetch()} busy={tickets.isFetching} />
            <Button variant="outline" asChild>
              <Link to="/support/settings">
                <Settings aria-hidden="true" />
                {t('support.settings')}
              </Link>
            </Button>
          </>
        }
      />
      <Tabs value={view} onValueChange={(value) => isTicketView(value) && show({ view: value })} dir={dir} className="min-w-0 gap-0">
        <Card data-list-scope="" className="gap-0 overflow-hidden py-0">
          {/* The views at the start, the search at the end (on a phone the search comes first and the views scroll under it). */}
          <div className="flex flex-col gap-3 border-b px-4 py-3.5 lg:flex-row lg:items-start lg:gap-4">
            <TabsScroller value={view} className="min-w-0 lg:-mx-1 lg:flex-1 lg:px-1 lg:py-1">
              <TabsList aria-label={t('support.title')}>
                {ticketViews.map((v) => (
                  <TabsTrigger key={v} value={v}>
                    {t(`support.view.${v}`)}
                  </TabsTrigger>
                ))}
              </TabsList>
            </TabsScroller>
            <SearchBox className="order-first lg:order-none lg:w-[22rem] lg:shrink-0" />
          </div>
          <Filters view={view} category={category} tag={tag} tags={tags.data?.items} onCategory={(c) => show({ category: c })} onTag={(g) => show({ tag: g })} />
          <TabsContent value={view} className="flex flex-col">
            {tickets.isPending ? (
              <TableSkeleton rows={6} />
            ) : tickets.isError && items.length === 0 ? (
              <div className="p-4">
                <LoadError error={tickets.error} onRetry={() => void tickets.refetch()} />
              </div>
            ) : items.length === 0 ? (
              filtered ? (
                <EmptyState icon={SearchX} title={t('support.empty.filtered')} />
              ) : (
                <EmptyState icon={EMPTY[view].icon} tone={EMPTY[view].tone} title={t(`support.empty.${view}`)} />
              )
            ) : (
              <TicketTable rows={items} view={view} tags={tags.data?.items} />
            )}
            {tickets.isError && items.length > 0 && (
              <div className="border-t p-4">
                <LoadError error={tickets.error} onRetry={() => void tickets.fetchNextPage()} />
              </div>
            )}
            {items.length > 0 && (
              <div className={cn('items-center justify-between gap-3 border-t px-4 py-3', more ? 'flex' : 'hidden md:flex')}>
                <ListKeysHint className="hidden md:flex" />
                {more && (
                  <Button variant="outline" size="sm" className="ms-auto" onClick={() => void tickets.fetchNextPage()} disabled={tickets.isFetchingNextPage}>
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

/** What an empty view shows: a done queue in green, the rest quiet. */
const EMPTY: Readonly<Record<AdminTicketView, { icon: LucideIcon; tone: Tone }>> = {
  queue: { icon: CheckCircle2, tone: 'green' },
  unassigned: { icon: UserCheck, tone: 'green' },
  mine: { icon: Inbox, tone: 'neutral' },
  waiting: { icon: Hourglass, tone: 'neutral' },
  closed: { icon: Archive, tone: 'neutral' },
};

/** The box that opens a request by number or a person by public id; what it takes is said under it when the text is neither. */
function SearchBox({ className }: { className?: string }) {
  const { t } = useI18n();
  const hint = useSearchHint('support');
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [invalid, setInvalid] = useState(false);

  function open(event: FormEvent) {
    event.preventDefault();
    const target = searchTarget(query);
    if (!target) {
      setInvalid(true);
      return;
    }
    void navigate(target);
  }

  return (
    <form role="search" className={cn('grid min-w-0 gap-1.5', className)} onSubmit={open} noValidate>
      <div className="relative min-w-0">
        <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input
          type="text"
          enterKeyHint="go"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setInvalid(false);
          }}
          placeholder={hint.placeholder}
          aria-label={t('support.search.label')}
          {...hint.description}
          aria-invalid={invalid}
          aria-describedby={invalid ? 'support-search-invalid' : undefined}
          autoComplete="off"
          spellCheck={false}
          className="h-10 text-ellipsis ps-9 pe-24 max-sm:h-12 max-sm:pe-28"
        />
        <span className="absolute inset-y-1 end-1 flex items-center">
          <Button type="submit" variant="secondary" size="sm" className="h-8" disabled={!query.trim()}>
            {t('support.search.go')}
          </Button>
        </span>
      </div>
      {invalid && (
        <p id="support-search-invalid" className="text-[0.8125rem] text-destructive">
          {t('support.search.invalid')}
        </p>
      )}
    </form>
  );
}

/** The category (not on the closed view) and the tag, each a quiet select with its word before it. */
function Filters({
  view,
  category,
  tag,
  tags,
  onCategory,
  onTag,
}: {
  view: AdminTicketView;
  category: SupportCategory | null;
  tag: number | null;
  tags: readonly AdminSupportTag[] | undefined;
  onCategory: (category: SupportCategory | null) => void;
  onTag: (tag: number | null) => void;
}) {
  const { t } = useI18n();
  // Turned-on tags first, then the turned-off ones (still on older requests), each by name.
  const ordered = [...(tags ?? [])].sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
  const field = 'flex min-w-0 items-center gap-2 text-[0.8125rem] font-medium text-muted-foreground sm:w-60';
  return (
    <div className="grid grid-cols-1 gap-x-6 gap-y-2.5 border-b px-4 py-2.5 min-[420px]:grid-cols-2 sm:flex sm:flex-wrap sm:items-center">
      {categoryFilters(view) && (
        <label className={field}>
          <span className="shrink-0" aria-hidden="true">
            {t('support.filter.category')}
          </span>
          <NativeSelect
            aria-label={t('support.filter.category')}
            value={category ?? ''}
            onChange={(event) => onCategory(isSupportCategory(event.target.value) ? event.target.value : null)}
            className={cn('h-8 text-[0.8125rem] text-foreground', category && 'border-primary-line bg-primary-soft font-medium')}
          >
            <option value="">{t('support.filter.all')}</option>
            {supportCategories.map((code) => (
              <option key={code} value={code}>
                {t(`supportCategory.${code}`)}
              </option>
            ))}
          </NativeSelect>
        </label>
      )}
      <label className={field}>
        <span className="shrink-0" aria-hidden="true">
          {t('support.filter.tag')}
        </span>
        <NativeSelect
          aria-label={t('support.filter.tag')}
          value={tag === null ? '' : String(tag)}
          onChange={(event) => onTag(tagParam(event.target.value))}
          className={cn('h-8 text-[0.8125rem] text-foreground', tag !== null && 'border-primary-line bg-primary-soft font-medium')}
        >
          <option value="">{t('support.filter.all')}</option>
          {/* A tag in the address that the list no longer has still shows as chosen. */}
          {tag !== null && !ordered.some((item) => item.id === tag) && <option value={String(tag)}>{String(tag)}</option>}
          {ordered.map((item) => (
            <option key={item.id} value={String(item.id)}>
              {item.active ? item.name : t('support.filter.tagOff', { name: item.name })}
            </option>
          ))}
        </NativeSelect>
      </label>
    </div>
  );
}

function TicketTable({ rows, view, tags }: { rows: readonly AdminTicketSummary[]; view: AdminTicketView; tags: readonly AdminSupportTag[] | undefined }) {
  const { t, dir } = useI18n();
  const navigate = useNavigate();
  const now = useNow();
  // The request's back link returns to this view and its filters.
  const state = listState(useLocation().search);
  const { rowProps } = useListKeys({
    items: rows,
    open: (ticket) => void navigate(`/support/${ticket.id}`, { state }),
  });
  const due = dueView(view);
  const closed = view === 'closed';
  const Chevron = dir === 'rtl' ? ChevronLeft : ChevronRight;
  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          {due && <TableHead className="hidden w-0 sm:table-cell">{t('support.col.due')}</TableHead>}
          <TableHead>{t('support.col.request')}</TableHead>
          <TableHead>{t('support.col.person')}</TableHead>
          {/* The panel's sidebar takes ~16rem: category and assignee get their columns only on wide screens. */}
          <TableHead className="hidden xl:table-cell">{t('support.col.category')}</TableHead>
          {!due && !closed && <TableHead className="hidden md:table-cell">{t('support.col.status')}</TableHead>}
          {!closed && <TableHead className="hidden xl:table-cell">{t('support.col.assignee')}</TableHead>}
          {closed ? <TableHead className="hidden sm:table-cell">{t('support.col.closed')}</TableHead> : <TableHead className="hidden sm:table-cell">{t('support.col.activity')}</TableHead>}
          <td aria-hidden="true" className="hidden w-10 sm:table-cell" />
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((ticket, index) => {
          const name = ticketTitle(ticket, t);
          return (
            // The request's title is the row's link (keyboard, a new tab); a click elsewhere on the row opens it too.
            <TableRow
              key={ticket.id}
              {...rowProps(index)}
              className="cursor-pointer"
              onClick={(event) => !(event.target as HTMLElement).closest('a') && void navigate(`/support/${ticket.id}`, { state })}
            >
              {due && <TableCell className="hidden w-0 py-4 align-top sm:table-cell">{ticket.dueAt && <DueChip dueAt={ticket.dueAt} now={now} />}</TableCell>}
              <TableCell className="min-w-48 py-4 align-top whitespace-normal lg:min-w-64">
                {/* Without their columns (a phone; the category below wide screens) the due time and the category sit above the title. */}
                <span className="mb-1.5 flex flex-wrap items-center gap-1.5 xl:hidden">
                  {due && ticket.dueAt && <DueChip dueAt={ticket.dueAt} now={now} className="sm:hidden" />}
                  <CategoryBadge category={ticket.category} />
                </span>
                <Link
                  to={`/support/${ticket.id}`}
                  state={state}
                  data-list-primary=""
                  // The visible title leads the name, so a voice command saying it finds the link.
                  aria-label={t('support.openTicket', {
                    title: name,
                    name: ticket.user.name ?? ticket.user.id,
                  })}
                  className="block w-fit max-w-full rounded-sm font-semibold break-words text-foreground hover:underline"
                >
                  <bdi>{name}</bdi>
                </Link>
                {ticket.preview && (
                  // The panel's direction for the line; the message isolated in its own (a prefix never reorders it).
                  <p className="mt-1 line-clamp-2 text-[0.8125rem] leading-relaxed break-words text-muted-foreground">
                    {ticket.lastFrom === 'staff' && <span className="font-medium text-secondary-foreground">{t('support.preview.staffPrefix')} </span>}
                    <bdi>{ticket.preview}</bdi>
                  </p>
                )}
                <TagChips ids={ticket.tags} tags={tags} className="mt-2" />
              </TableCell>
              <TableCell className="max-w-52 py-4 align-top">
                <UserRef user={ticket.user} className="[&>img]:hidden [&>span:first-child]:hidden sm:[&>img]:block sm:[&>span:first-child]:grid" />
                {ticket.test && (
                  <Badge variant="outline" className="mt-1.5">
                    <FlaskConical aria-hidden="true" />
                    {t('support.test')}
                  </Badge>
                )}
              </TableCell>
              <TableCell className="hidden py-4 align-top xl:table-cell">
                <CategoryBadge category={ticket.category} />
              </TableCell>
              {!due && !closed && (
                <TableCell className="hidden py-4 align-top md:table-cell">
                  <TicketStatusBadge status={ticket.status} />
                </TableCell>
              )}
              {!closed && (
                <TableCell className="hidden max-w-36 py-4 align-top text-[0.8125rem] xl:table-cell">
                  {ticket.assignee ? (
                    <span className="block truncate text-secondary-foreground" title={ticket.assignee.displayName}>
                      <bdi>{ticket.assignee.displayName}</bdi>
                    </span>
                  ) : (
                    <span className="text-muted-foreground">{t('common.none')}</span>
                  )}
                </TableCell>
              )}
              {closed ? (
                <TableCell className="hidden py-4 align-top text-[0.8125rem] sm:table-cell">
                  <span className="grid gap-1">
                    {ticket.closedAt ? <When iso={ticket.closedAt} /> : <span className="text-muted-foreground">{t('common.none')}</span>}
                    {ticket.closedReason && <span className="text-xs text-muted-foreground">{t(`ticketClosed.${ticket.closedReason}`)}</span>}
                  </span>
                </TableCell>
              ) : (
                <TableCell className="hidden py-4 align-top text-[0.8125rem] sm:table-cell">
                  <When iso={ticket.lastMessageAt} />
                </TableCell>
              )}
              <TableCell aria-hidden="true" className="hidden w-10 py-4 align-top text-muted-foreground sm:table-cell">
                <Chevron className="mt-0.5 size-4" />
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

/** A time in a narrow column: the date on one line, the time of day under it. */
function When({ iso }: { iso: string }) {
  const { locale } = useI18n();
  return (
    <time dateTime={iso} title={formatDateTime(iso, locale)} className="grid gap-0.5">
      <span className="whitespace-nowrap text-secondary-foreground">{formatDate(iso, locale)}</span>
      <span className="whitespace-nowrap text-muted-foreground">{formatTime(iso, locale)}</span>
    </time>
  );
}
