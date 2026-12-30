import type { AdminAnnouncementSummary } from '@app/shared';
import { ChevronDown, ChevronLeft, ChevronRight, PanelTop, Plus, SearchX } from 'lucide-react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsScroller, TabsTrigger } from '@/components/ui/tabs';
import { localeNames } from '@/i18n/localeNames';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { announcementFilters, announcementKindWord, announcementPhase, isAnnouncementFilter, useAnnouncements, type AnnouncementFilter } from '@/lib/announcements';
import { formatDateTime } from '@/lib/format';
import { useListKeys } from '@/lib/listKeys';
import { onlyLanguage, onlyStore } from '@/lib/market';
import { useNow } from '@/lib/support';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { ListKeysHint } from '../users/parts';
import { AnnouncementPhaseBadge } from './parts';

const FILTER_WORD: Readonly<Record<AnnouncementFilter, MessageKey>> = {
  all: 'campaigns.filter.all',
  draft: 'campaigns.filter.draft',
  published: 'announcements.filter.published',
  ended: 'campaigns.filter.ended',
};

/**
 * `/growth/announcements`: every in-app announcement, newest first, by
 * state (`?status=`); a new draft for writers. J and K move through the
 * rows, Enter opens one.
 */
export function AnnouncementsPage() {
  const { t, dir } = useI18n();
  const { me } = useSession();
  const writer = can(me, 'campaigns.write');
  const [params, setParams] = useSearchParams();
  const raw = params.get('status');
  const filter: AnnouncementFilter = isAnnouncementFilter(raw) ? raw : 'all';
  const announcements = useAnnouncements(filter);
  const items = announcements.data?.pages.flatMap((page) => page.items) ?? [];
  const more = announcements.hasNextPage;

  const newButton = (main: boolean) => (
    <Button asChild variant={main ? 'default' : 'outline'} gradient={main}>
      <Link to="/growth/announcements/new">
        <Plus aria-hidden="true" />
        {t('announcements.new')}
      </Link>
    </Button>
  );

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader title={t('announcements.title')} actions={writer && newButton(true)} />
      <Tabs value={filter} onValueChange={(value) => isAnnouncementFilter(value) && setParams(value === 'all' ? {} : { status: value }, { replace: true })} dir={dir} className="min-w-0 gap-0">
        <Card data-list-scope="" className="gap-0 overflow-hidden py-0">
          <div className="border-b px-4 py-3.5">
            <TabsScroller value={filter} className="min-w-0">
              <TabsList aria-label={t('announcements.title')}>
                {announcementFilters.map((f) => (
                  <TabsTrigger key={f} value={f}>
                    {t(FILTER_WORD[f])}
                  </TabsTrigger>
                ))}
              </TabsList>
            </TabsScroller>
          </div>
          <TabsContent value={filter} className="flex flex-col">
            {announcements.isPending ? (
              <TableSkeleton rows={6} />
            ) : announcements.isError && items.length === 0 ? (
              <div className="p-4">
                <LoadError error={announcements.error} onRetry={() => void announcements.refetch()} />
              </div>
            ) : items.length === 0 ? (
              filter === 'all' ? (
                <EmptyState icon={PanelTop} title={t('announcements.empty')} action={writer ? newButton(false) : undefined} />
              ) : (
                <EmptyState icon={SearchX} title={t('campaigns.emptyFilter')} />
              )
            ) : (
              <AnnouncementTable rows={items} />
            )}
            {announcements.isError && items.length > 0 && (
              <div className="border-t p-4">
                <LoadError error={announcements.error} onRetry={() => void announcements.fetchNextPage()} />
              </div>
            )}
            {items.length > 0 && (
              <div className={cn('items-center justify-between gap-3 border-t px-4 py-3', more ? 'flex' : 'hidden md:flex')}>
                <ListKeysHint className="hidden md:flex" />
                {more && (
                  <Button variant="outline" size="sm" className="ms-auto" onClick={() => void announcements.fetchNextPage()} disabled={announcements.isFetchingNextPage}>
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

function AnnouncementTable({ rows }: { rows: readonly AdminAnnouncementSummary[] }) {
  const { t, dir, locale } = useI18n();
  const navigate = useNavigate();
  const open = (announcement: AdminAnnouncementSummary) => void navigate(`/growth/announcements/${announcement.id}`);
  const { rowProps } = useListKeys({ items: rows, open });
  const Chevron = dir === 'rtl' ? ChevronLeft : ChevronRight;
  const now = useNow();
  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>{t('campaigns.col.name')}</TableHead>
          <TableHead>{t('campaigns.col.status')}</TableHead>
          <TableHead className="hidden sm:table-cell">{t('announcements.col.window')}</TableHead>
          {!onlyLanguage && <TableHead className="hidden md:table-cell">{t('campaign.languages')}</TableHead>}
          <td aria-hidden="true" className="hidden w-10 sm:table-cell" />
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((announcement, index) => (
          <TableRow key={announcement.id} {...rowProps(index)} className="cursor-pointer" onClick={(event) => !(event.target as HTMLElement).closest('a') && open(announcement)}>
            <TableCell className="min-w-44 py-3.5 align-top whitespace-normal">
              <Link
                to={`/growth/announcements/${announcement.id}`}
                data-list-primary=""
                className="block w-fit max-w-full rounded-sm font-semibold break-words text-foreground hover:underline"
              >
                <bdi>{announcement.name}</bdi>
              </Link>
              <span className="mt-1 flex flex-wrap items-center gap-1.5">
                <Badge variant="secondary">{t(announcementKindWord[announcement.kind])}</Badge>
                {!onlyStore && <Badge variant="secondary">{announcement.store ? t(`store.${announcement.store}`) : t('announcement.store.both')}</Badge>}
              </span>
            </TableCell>
            <TableCell className="py-3.5 align-top">
              <AnnouncementPhaseBadge phase={announcementPhase(announcement, now)} />
            </TableCell>
            <TableCell className="hidden py-3.5 align-top text-[0.8125rem] sm:table-cell">
              <span className="grid gap-0.5">
                <time dateTime={announcement.startsAt} className="whitespace-nowrap text-secondary-foreground">
                  {formatDateTime(announcement.startsAt, locale)}
                </time>
                <time dateTime={announcement.endsAt} className="whitespace-nowrap text-muted-foreground">
                  {t('announcements.until', { time: formatDateTime(announcement.endsAt, locale) })}
                </time>
              </span>
            </TableCell>
            {!onlyLanguage && (
              <TableCell className="hidden py-3.5 align-top text-[0.8125rem] md:table-cell">
                {announcement.languages.length === 0 ? (
                  <span className="text-muted-foreground">{t('common.none')}</span>
                ) : (
                  <span className="flex flex-wrap gap-1.5">
                    {announcement.languages.map((code) => (
                      <Badge key={code} variant="muted">
                        {localeNames[code]}
                      </Badge>
                    ))}
                  </span>
                )}
              </TableCell>
            )}
            <TableCell aria-hidden="true" className="hidden w-10 py-3.5 align-top text-muted-foreground sm:table-cell">
              <Chevron className="mt-0.5 size-4" />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
