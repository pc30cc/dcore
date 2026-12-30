import type { AdminCampaignSummary } from '@app/shared';
import { ChevronDown, ChevronLeft, ChevronRight, Megaphone, Plus, SearchX, Settings2 } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsScroller, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/i18n/useI18n';
import { campaignFilters, isCampaignFilter, localDayText, useCampaigns, wallTimeText, type CampaignFilter } from '@/lib/campaigns';
import { formatDate, formatDateTime, formatNumber, formatTime } from '@/lib/format';
import { useListKeys } from '@/lib/listKeys';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { ListKeysHint } from '../users/parts';
import { CampaignRulesDialog } from './CampaignRulesDialog';
import { CampaignStatusBadge } from './parts';

/**
 * `/growth/campaigns`: every push campaign, newest first, by state
 * (`?status=`); the sending rules in a dialog; a new draft for writers.
 * J and K move through the rows, Enter opens one.
 */
export function CampaignsPage() {
  const { t, dir } = useI18n();
  const { me } = useSession();
  const writer = can(me, 'campaigns.write');
  const [params, setParams] = useSearchParams();
  const raw = params.get('status');
  const filter: CampaignFilter = isCampaignFilter(raw) ? raw : 'all';
  const campaigns = useCampaigns(filter);
  const items = campaigns.data?.pages.flatMap((page) => page.items) ?? [];
  const [rules, setRules] = useState(false);
  const more = campaigns.hasNextPage;

  const newButton = (main: boolean) => (
    <Button asChild variant={main ? 'default' : 'outline'} gradient={main}>
      <Link to="/growth/campaigns/new">
        <Plus aria-hidden="true" />
        {t('campaigns.new')}
      </Link>
    </Button>
  );

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        title={t('campaigns.title')}
        actions={
          <>
            <Button variant="outline" onClick={() => setRules(true)}>
              <Settings2 aria-hidden="true" />
              {t('campaigns.rules')}
            </Button>
            {writer && newButton(true)}
          </>
        }
      />
      <Tabs value={filter} onValueChange={(value) => isCampaignFilter(value) && setParams(value === 'all' ? {} : { status: value }, { replace: true })} dir={dir} className="min-w-0 gap-0">
        <Card data-list-scope="" className="gap-0 overflow-hidden py-0">
          <div className="border-b px-4 py-3.5">
            <TabsScroller value={filter} className="min-w-0">
              <TabsList aria-label={t('campaigns.title')}>
                {campaignFilters.map((f) => (
                  <TabsTrigger key={f} value={f}>
                    {t(`campaigns.filter.${f}`)}
                  </TabsTrigger>
                ))}
              </TabsList>
            </TabsScroller>
          </div>
          <TabsContent value={filter} className="flex flex-col">
            {campaigns.isPending ? (
              <TableSkeleton rows={6} />
            ) : campaigns.isError && items.length === 0 ? (
              <div className="p-4">
                <LoadError error={campaigns.error} onRetry={() => void campaigns.refetch()} />
              </div>
            ) : items.length === 0 ? (
              filter === 'all' ? (
                <EmptyState icon={Megaphone} title={t('campaigns.empty')} action={writer ? newButton(false) : undefined} />
              ) : (
                <EmptyState icon={SearchX} title={t('campaigns.emptyFilter')} />
              )
            ) : (
              <CampaignTable rows={items} />
            )}
            {campaigns.isError && items.length > 0 && (
              <div className="border-t p-4">
                <LoadError error={campaigns.error} onRetry={() => void campaigns.fetchNextPage()} />
              </div>
            )}
            {items.length > 0 && (
              <div className={cn('items-center justify-between gap-3 border-t px-4 py-3', more ? 'flex' : 'hidden md:flex')}>
                <ListKeysHint className="hidden md:flex" />
                {more && (
                  <Button variant="outline" size="sm" className="ms-auto" onClick={() => void campaigns.fetchNextPage()} disabled={campaigns.isFetchingNextPage}>
                    <ChevronDown aria-hidden="true" />
                    {t('common.loadMore')}
                  </Button>
                )}
              </div>
            )}
          </TabsContent>
        </Card>
      </Tabs>
      {rules && <CampaignRulesDialog onClose={() => setRules(false)} />}
    </div>
  );
}

function CampaignTable({ rows }: { rows: readonly AdminCampaignSummary[] }) {
  const { t, dir, locale } = useI18n();
  const navigate = useNavigate();
  const open = (campaign: AdminCampaignSummary) => void navigate(`/growth/campaigns/${campaign.id}`);
  const { rowProps } = useListKeys({ items: rows, open });
  const Chevron = dir === 'rtl' ? ChevronLeft : ChevronRight;
  const figure = (value: number | undefined) => (value === undefined ? <span className="text-muted-foreground">{t('common.none')}</span> : formatNumber(value, locale));
  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>{t('campaigns.col.name')}</TableHead>
          <TableHead>{t('campaigns.col.status')}</TableHead>
          <TableHead className="hidden sm:table-cell">{t('campaigns.col.when')}</TableHead>
          <TableHead className="hidden text-end md:table-cell">{t('campaigns.col.sent')}</TableHead>
          <TableHead className="hidden text-end md:table-cell">{t('campaigns.col.opened')}</TableHead>
          <td aria-hidden="true" className="hidden w-10 sm:table-cell" />
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((campaign, index) => (
          <TableRow key={campaign.id} {...rowProps(index)} className="cursor-pointer" onClick={(event) => !(event.target as HTMLElement).closest('a') && open(campaign)}>
            <TableCell className="min-w-44 py-3.5 align-top whitespace-normal">
              <Link to={`/growth/campaigns/${campaign.id}`} data-list-primary="" className="block w-fit max-w-full rounded-sm font-semibold break-words text-foreground hover:underline">
                <bdi>{campaign.name}</bdi>
              </Link>
              <span className="mt-1 flex flex-wrap items-center gap-1.5">
                <Badge variant="secondary">{t(`store.${campaign.store}`)}</Badge>
                {/* Without its column (a phone) the time sits under the name. */}
                <span className="text-xs text-muted-foreground sm:hidden">
                  <When campaign={campaign} inline />
                </span>
              </span>
            </TableCell>
            <TableCell className="py-3.5 align-top">
              <CampaignStatusBadge status={campaign.status} hold={campaign.hold} />
            </TableCell>
            <TableCell className="hidden py-3.5 align-top text-[0.8125rem] sm:table-cell">
              <When campaign={campaign} />
            </TableCell>
            <TableCell className="hidden py-3.5 text-end align-top tabular-nums md:table-cell">{figure(campaign.results?.sent)}</TableCell>
            <TableCell className="hidden py-3.5 text-end align-top tabular-nums md:table-cell">{figure(campaign.results?.opened)}</TableCell>
            <TableCell aria-hidden="true" className="hidden w-10 py-3.5 align-top text-muted-foreground sm:table-cell">
              <Chevron className="mt-0.5 size-4" />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/**
 * When a campaign goes: its first instant over the way it is sent; a
 * local-time campaign by its own day and time (each person gets it at that
 * hour of their own day, so it is never turned into the admin's zone); a
 * draft by the way only.
 */
function When({ campaign, inline = false }: { campaign: AdminCampaignSummary; inline?: boolean }) {
  const { t, locale } = useI18n();
  const mode = t(`campaignSendMode.${campaign.mode}`);
  if (!campaign.startsAt || campaign.status === 'draft') return <span className="text-muted-foreground">{mode}</span>;
  if (campaign.mode === 'local' && campaign.local) {
    const at = t('campaign.when.localValue', { date: localDayText(campaign.local.date, locale), time: wallTimeText(campaign.local.time, locale) });
    if (inline) return <span>{at}</span>;
    return (
      <span className="grid gap-0.5">
        <span className="whitespace-nowrap text-secondary-foreground">{at}</span>
        <span className="text-muted-foreground">{mode}</span>
      </span>
    );
  }
  const at = formatDateTime(campaign.startsAt, locale);
  if (inline) return <span>{at}</span>;
  return (
    <time dateTime={campaign.startsAt} className="grid gap-0.5">
      <span className="whitespace-nowrap text-secondary-foreground">{formatDate(campaign.startsAt, locale)}</span>
      <span className="whitespace-nowrap text-muted-foreground">{formatTime(campaign.startsAt, locale)}</span>
    </time>
  );
}
