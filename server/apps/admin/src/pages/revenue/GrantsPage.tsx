import type { AdminWalletAdjustment } from '@app/shared';
import { ChevronDown, Gift, PencilLine, Wallet } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Segmented } from '@/components/ui/segmented';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/i18n/useI18n';
import { formatDate, formatDateTime, formatNumber } from '@/lib/format';
import { mayCorrect, mayGift, useGrants, useWalletAdjustments, type GrantFilter } from '@/lib/grants';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { GrantDialog } from './GrantDialog';
import { GrantTable } from './GrantTable';
import { PersonCell, WalletItemChip } from './parts';
import { WalletAdjustDialog } from './WalletAdjustDialog';

type Tab = 'plans' | 'wallet';
const filters: readonly GrantFilter[] = ['all', 'active'];

/**
 * `/revenue/grants`: plan days given (`?state=active`) and the wallet's
 * admin gifts and corrections (`?tab=wallet`), with the dialogs that make
 * them. One card: the two lists as its tabs, the plan days' filter beside
 * them, the table, the footer.
 */
export function GrantsPage() {
  const { t, dir } = useI18n();
  const { me } = useSession();
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get('tab') === 'wallet' ? 'wallet' : 'plans';
  const filter: GrantFilter = params.get('state') === 'active' ? 'active' : 'all';
  const [open, setOpen] = useState<'grant' | 'wallet' | null>(null);
  const gifts = mayGift(me);
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        icon={Gift}
        title={t('grants.title')}
        description={t('grants.intro')}
        actions={
          gifts && (
            <>
              <Button variant="outline" onClick={() => setOpen('wallet')}>
                <Wallet aria-hidden="true" />
                {t('walletAdjust.new')}
              </Button>
              <Button gradient onClick={() => setOpen('grant')}>
                <Gift aria-hidden="true" />
                {t('grants.new')}
              </Button>
            </>
          )
        }
      />
      <Tabs value={tab} onValueChange={(value) => setParams(value === 'wallet' ? { tab: 'wallet' } : {}, { replace: true })} dir={dir} className="min-w-0 gap-0">
        <Card className="gap-0 overflow-hidden py-0">
          <div className="flex flex-col gap-3 border-b px-4 py-3.5 sm:min-h-[4.125rem] sm:flex-row sm:items-center sm:justify-between">
            <TabsList>
              <TabsTrigger value="plans">{t('grants.tab.plans')}</TabsTrigger>
              <TabsTrigger value="wallet">{t('user.tab.wallet')}</TabsTrigger>
            </TabsList>
            {tab === 'plans' && (
              <Segmented
                className="w-full sm:w-auto sm:min-w-72"
                label={t('grants.filter.label')}
                value={filter}
                options={filters}
                text={(option) => t(`grants.filter.${option}`)}
                onChange={(next) => setParams(next === 'active' ? { state: 'active' } : {}, { replace: true })}
              />
            )}
          </div>
          <TabsContent value="plans" className="flex flex-col">
            {tab === 'plans' && <GrantList filter={filter} canEnd={mayCorrect(me)} />}
          </TabsContent>
          <TabsContent value="wallet" className="flex flex-col">
            {tab === 'wallet' && <Adjustments />}
          </TabsContent>
        </Card>
      </Tabs>
      {open === 'grant' && <GrantDialog person={null} onClose={() => setOpen(null)} />}
      {open === 'wallet' && <WalletAdjustDialog person={null} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** A list's footer: "Load more" while there is more. */
function More({ show, busy, onMore }: { show: boolean; busy: boolean; onMore: () => void }) {
  const { t } = useI18n();
  if (!show) return null;
  return (
    <div className="flex justify-center border-t px-4 py-3">
      <Button variant="outline" size="sm" onClick={onMore} disabled={busy}>
        <ChevronDown aria-hidden="true" />
        {t('common.loadMore')}
      </Button>
    </div>
  );
}

function GrantList({ filter, canEnd }: { filter: GrantFilter; canEnd: boolean }) {
  const { t } = useI18n();
  const grants = useGrants(filter);
  const rows = grants.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <>
      {grants.isError && !grants.data ? (
        <div className="p-4">
          <LoadError error={grants.error} onRetry={() => void grants.refetch()} />
        </div>
      ) : grants.isPending ? (
        <TableSkeleton rows={6} />
      ) : rows.length === 0 ? (
        <EmptyState icon={Gift} title={filter === 'active' ? t('grants.emptyActive') : t('grants.empty')} />
      ) : (
        <GrantTable rows={rows} canEnd={canEnd} />
      )}
      {grants.isError && grants.data && (
        <div className="border-t p-4">
          <LoadError error={grants.error} onRetry={() => void grants.refetch()} />
        </div>
      )}
      <More show={grants.hasNextPage} busy={grants.isFetchingNextPage} onMore={() => void grants.fetchNextPage()} />
    </>
  );
}

function Adjustments() {
  const { t } = useI18n();
  const pages = useWalletAdjustments();
  const rows = pages.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <>
      {pages.isError && !pages.data ? (
        <div className="p-4">
          <LoadError error={pages.error} onRetry={() => void pages.refetch()} />
        </div>
      ) : pages.isPending ? (
        <TableSkeleton rows={6} />
      ) : rows.length === 0 ? (
        <EmptyState icon={Wallet} title={t('walletAdjust.empty')} />
      ) : (
        <AdjustmentTable rows={rows} />
      )}
      {pages.isError && pages.data && (
        <div className="border-t p-4">
          <LoadError error={pages.error} onRetry={() => void pages.refetch()} />
        </div>
      )}
      <More show={pages.hasNextPage} busy={pages.isFetchingNextPage} onMore={() => void pages.fetchNextPage()} />
    </>
  );
}

/** A row's kind: a gift (the brand's pill) or a correction (a quiet one), each with its mark. */
function KindBadge({ reason, className }: { reason: AdminWalletAdjustment['reason']; className?: string }) {
  const { t } = useI18n();
  const gift = reason === 'gift';
  return (
    <Badge variant={gift ? 'default' : 'secondary'} className={className}>
      {gift ? <Gift aria-hidden="true" /> : <PencilLine aria-hidden="true" />}
      {t(gift ? 'walletAdjust.kind.gift' : 'walletAdjust.kind.correction')}
    </Badge>
  );
}

function AdjustmentTable({ rows }: { rows: readonly AdminWalletAdjustment[] }) {
  const { t, locale } = useI18n();
  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>{t('purchases.col.person')}</TableHead>
          <TableHead>{t('wallet.col.item')}</TableHead>
          <TableHead>{t('wallet.col.change')}</TableHead>
          <TableHead className="hidden sm:table-cell">{t('wallet.col.after')}</TableHead>
          <TableHead className="hidden xl:table-cell">{t('walletAdjust.col.kind')}</TableHead>
          <TableHead className="hidden md:table-cell">{t('grants.col.by')}</TableHead>
          <TableHead className="hidden xl:table-cell">{t('purchase.note')}</TableHead>
          <TableHead className="hidden sm:table-cell">{t('wallet.col.when')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.id}>
            <TableCell className="max-w-56 min-w-0 py-3.5">
              <PersonCell user={row.user} />
            </TableCell>
            <TableCell className="text-sm">
              <span className="flex items-start gap-2.5">
                <WalletItemChip item={row.item} size="sm" className="hidden sm:grid" />
                <span className="grid justify-items-start gap-0.5">
                  <span className="font-medium">{t(`walletItem.${row.item}`)}</span>
                  <span className="text-xs whitespace-nowrap text-muted-foreground">{row.store ? t(`store.${row.store}`) : t('store.admin')}</span>
                  {/* Below xl the kind sits here (its column is hidden), drawn as that column draws it. */}
                  <KindBadge reason={row.reason} className="mt-1 xl:hidden" />
                  {/* On a phone the time. */}
                  <span className="text-xs whitespace-nowrap text-muted-foreground sm:hidden">{formatDate(row.at, locale)}</span>
                </span>
              </span>
            </TableCell>
            <TableCell className="max-w-40 text-sm">
              <span className="grid justify-items-start gap-1">
                <span dir="ltr" className={cn('font-semibold tabular-nums', row.delta > 0 ? 'text-success' : 'text-destructive')}>
                  {row.delta > 0 ? `+${formatNumber(row.delta, locale)}` : formatNumber(row.delta, locale)}
                </span>
                {/* Below xl the note sits here (its column is hidden). */}
                {row.note && (
                  <p dir="auto" className="line-clamp-2 text-xs break-words text-muted-foreground xl:hidden">
                    {row.note}
                  </p>
                )}
              </span>
            </TableCell>
            <TableCell className="hidden text-sm text-secondary-foreground tabular-nums sm:table-cell">{formatNumber(row.balanceAfter, locale)}</TableCell>
            <TableCell className="hidden xl:table-cell">
              <KindBadge reason={row.reason} />
            </TableCell>
            <TableCell className="hidden text-sm md:table-cell">{row.admin ? <bdi>{row.admin.displayName}</bdi> : t('common.none')}</TableCell>
            <TableCell className="hidden max-w-64 xl:table-cell">
              {row.note ? (
                <p dir="auto" className="line-clamp-2 text-sm break-words text-muted-foreground" title={row.note}>
                  {row.note}
                </p>
              ) : (
                <span className="text-muted-foreground">{t('common.none')}</span>
              )}
            </TableCell>
            <TableCell className="hidden text-sm text-secondary-foreground sm:table-cell">{formatDateTime(row.at, locale)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
