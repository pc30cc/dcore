import type { AdminSupportTag, AdminTicketSummary, AdminTicketView, SupportCategory } from '@app/shared';
import { LifeBuoy, Search, Settings } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsScroller, TabsTrigger } from '@/components/ui/tabs';
import { UserRef } from '@/components/UserRef';
import { useI18n } from '@/i18n/useI18n';
import { formatDate, formatDateTime, formatTime } from '@/lib/format';
import { listState } from '@/lib/listState';
import {
  categoryFilters,
  dueView,
  isSupportCategory,
  isTicketView,
  searchTarget,
  supportCategories,
  tagParam,
  ticketTitle,
  ticketViews,
  useNow,
  useSupportTags,
  useTickets,
} from '@/lib/support';
import { EmptyLine, RefreshButton } from '../moderation/QueueParts';
import { CategoryBadge, DueChip, TagChips, TicketStatusDot } from './parts';

/**
 * `/support`: the team's inbox. A view per tab (`?view=`), a category and a
 * tag (`?category=`, `?tag=`); the search box opens a request by its number
 * or a person's Support tab by public id, and puts no text in the address.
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
        icon={LifeBuoy}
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
      <Tabs value={view} onValueChange={(value) => isTicketView(value) && show({ view: value })} dir={dir} className="gap-4">
        <TabsScroller value={view} className="sm:mx-0 sm:px-0">
          <TabsList aria-label={t('support.title')}>
            {ticketViews.map((v) => (
              <TabsTrigger key={v} value={v}>
                {t(`support.view.${v}`)}
              </TabsTrigger>
            ))}
          </TabsList>
        </TabsScroller>
        <TabsContent value={view}>
          <Card className="gap-0 overflow-hidden py-0">
            <FilterBar view={view} category={category} tag={tag} tags={tags.data?.items} onCategory={(c) => show({ category: c })} onTag={(g) => show({ tag: g })} />
            {tickets.isPending ? (
              <TableSkeleton rows={6} />
            ) : tickets.isError && items.length === 0 ? (
              <div className="p-4">
                <LoadError error={tickets.error} onRetry={() => void tickets.refetch()} />
              </div>
            ) : items.length === 0 ? (
              <EmptyLine text={filtered ? t('support.empty.filtered') : t(`support.empty.${view}`)} />
            ) : (
              <TicketTable rows={items} view={view} tags={tags.data?.items} />
            )}
            {tickets.isError && items.length > 0 && (
              <div className="border-t p-4">
                <LoadError error={tickets.error} onRetry={() => void tickets.fetchNextPage()} />
              </div>
            )}
            {tickets.hasNextPage && (
              <div className="border-t p-3 text-center">
                <Button variant="outline" size="sm" onClick={() => void tickets.fetchNextPage()} disabled={tickets.isFetchingNextPage}>
                  {t('common.loadMore')}
                </Button>
              </div>
            )}
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function FilterBar({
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
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [invalid, setInvalid] = useState(false);
  // Turned-on tags first, then the turned-off ones (still on older requests), each by name.
  const ordered = [...(tags ?? [])].sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));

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
    <div className="grid gap-3 border-b p-3 lg:flex lg:items-start">
      <form role="search" className="grid min-w-0 flex-1 gap-1.5" onSubmit={open} noValidate>
        <div className="flex min-w-0 items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              type="text"
              enterKeyHint="go"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setInvalid(false);
              }}
              placeholder={t('support.search.placeholder')}
              aria-label={t('support.search.label')}
              aria-invalid={invalid}
              aria-describedby={invalid ? 'support-search-invalid' : undefined}
              autoComplete="off"
              spellCheck={false}
              className="ps-9"
            />
          </div>
          <Button type="submit" variant="secondary" disabled={!query.trim()}>
            {t('support.search.go')}
          </Button>
        </div>
        {invalid && (
          <p id="support-search-invalid" className="text-sm text-destructive">
            {t('support.search.invalid')}
          </p>
        )}
      </form>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:flex lg:shrink-0">
        {categoryFilters(view) && (
          <label className="flex items-center gap-2 text-sm text-muted-foreground lg:w-56">
            <span className="shrink-0" aria-hidden="true">
              {t('support.filter.category')}
            </span>
            <NativeSelect aria-label={t('support.filter.category')} value={category ?? ''} onChange={(event) => onCategory(isSupportCategory(event.target.value) ? event.target.value : null)}>
              <option value="">{t('support.filter.all')}</option>
              {supportCategories.map((code) => (
                <option key={code} value={code}>
                  {t(`supportCategory.${code}`)}
                </option>
              ))}
            </NativeSelect>
          </label>
        )}
        <label className="flex items-center gap-2 text-sm text-muted-foreground lg:w-52">
          <span className="shrink-0" aria-hidden="true">
            {t('support.filter.tag')}
          </span>
          <NativeSelect aria-label={t('support.filter.tag')} value={tag === null ? '' : String(tag)} onChange={(event) => onTag(tagParam(event.target.value))}>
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
    </div>
  );
}

function TicketTable({ rows, view, tags }: { rows: readonly AdminTicketSummary[]; view: AdminTicketView; tags: readonly AdminSupportTag[] | undefined }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const now = useNow();
  // The request's back link returns to this view and its filters.
  const state = listState(useLocation().search);
  const due = dueView(view);
  const closed = view === 'closed';
  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          {due && <TableHead className="hidden sm:table-cell">{t('support.col.due')}</TableHead>}
          <TableHead>{t('support.col.request')}</TableHead>
          <TableHead>{t('support.col.person')}</TableHead>
          {/* The panel's sidebar takes ~16rem: category and assignee get their columns only on wide screens. */}
          <TableHead className="hidden xl:table-cell">{t('support.col.category')}</TableHead>
          {!due && !closed && <TableHead className="hidden md:table-cell">{t('support.col.status')}</TableHead>}
          {!closed && <TableHead className="hidden xl:table-cell">{t('support.col.assignee')}</TableHead>}
          {closed ? <TableHead className="hidden sm:table-cell">{t('support.col.closed')}</TableHead> : <TableHead className="hidden sm:table-cell">{t('support.col.activity')}</TableHead>}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((ticket) => {
          const name = ticketTitle(ticket, t);
          return (
            // The request's title is the row's link (keyboard, a new tab); a click elsewhere on the row opens it too.
            <TableRow key={ticket.id} className="cursor-pointer" onClick={(event) => !(event.target as HTMLElement).closest('a') && void navigate(`/support/${ticket.id}`, { state })}>
              {due && <TableCell className="hidden align-top sm:table-cell">{ticket.dueAt && <DueChip dueAt={ticket.dueAt} now={now} />}</TableCell>}
              <TableCell className="min-w-44 align-top whitespace-normal">
                {/* Without their columns (a phone; the category below wide screens) the due time and the category sit above the title. */}
                <span className="mb-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 xl:hidden">
                  {due && ticket.dueAt && <DueChip dueAt={ticket.dueAt} now={now} className="text-xs sm:hidden" />}
                  <CategoryBadge category={ticket.category} />
                </span>
                <Link
                  to={`/support/${ticket.id}`}
                  state={state}
                  // The visible title leads the name, so a voice command saying it finds the link.
                  aria-label={t('support.openTicket', { title: name, name: ticket.user.name ?? ticket.user.id })}
                  className="block rounded-md font-medium break-words outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                  <bdi>{name}</bdi>
                </Link>
                {ticket.preview && (
                  // The panel's direction for the line; the message isolated in its own (a prefix never reorders it).
                  <p className="mt-0.5 line-clamp-2 text-sm break-words text-muted-foreground">
                    {ticket.lastFrom === 'staff' && <>{t('support.preview.staffPrefix')} </>}
                    <bdi>{ticket.preview}</bdi>
                  </p>
                )}
                <TagChips ids={ticket.tags} tags={tags} className="mt-1.5" />
              </TableCell>
              <TableCell className="max-w-48 align-top">
                <UserRef user={ticket.user} className="[&>img]:hidden [&>span:first-child]:hidden sm:[&>img]:block sm:[&>span:first-child]:grid" />
                {ticket.test && (
                  <Badge variant="warning" className="mt-1">
                    {t('support.test')}
                  </Badge>
                )}
              </TableCell>
              <TableCell className="hidden align-top xl:table-cell">
                <CategoryBadge category={ticket.category} />
              </TableCell>
              {!due && !closed && (
                <TableCell className="hidden align-top md:table-cell">
                  <TicketStatusDot status={ticket.status} />
                </TableCell>
              )}
              {!closed && (
                <TableCell className="hidden max-w-36 align-top text-sm xl:table-cell">
                  {ticket.assignee ? (
                    <span className="block truncate" title={ticket.assignee.displayName}>
                      <bdi>{ticket.assignee.displayName}</bdi>
                    </span>
                  ) : (
                    <span className="text-muted-foreground">{t('common.none')}</span>
                  )}
                </TableCell>
              )}
              {closed ? (
                <TableCell className="hidden align-top text-sm sm:table-cell">
                  <span className="grid gap-0.5">
                    {ticket.closedAt ? <When iso={ticket.closedAt} /> : <span className="text-muted-foreground">{t('common.none')}</span>}
                    {ticket.closedReason && <span className="text-xs">{t(`ticketClosed.${ticket.closedReason}`)}</span>}
                  </span>
                </TableCell>
              ) : (
                <TableCell className="hidden align-top text-sm sm:table-cell">
                  <When iso={ticket.lastMessageAt} />
                </TableCell>
              )}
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
    <time dateTime={iso} title={formatDateTime(iso, locale)} className="grid text-muted-foreground">
      <span className="whitespace-nowrap">{formatDate(iso, locale)}</span>
      <span className="whitespace-nowrap">{formatTime(iso, locale)}</span>
    </time>
  );
}
