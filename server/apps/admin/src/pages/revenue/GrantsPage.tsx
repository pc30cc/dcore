import { Gem, Gift, PencilLine, Star, UsersRound } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Segmented } from '@/components/ui/segmented';
import { Tabs, TabsContent, TabsList, TabsScroller, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/i18n/useI18n';
import { mayGiftGroup } from '@/lib/gifts';
import { mayCorrect, mayGift, useGrants, useWalletAdjustments, type GrantFilter } from '@/lib/grants';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';
import { GiftDialog } from '@/pages/users/gift/GiftDialog';
import { GroupGiftDialog } from '@/pages/users/gift/GroupGiftDialog';
import { GrantGroups } from './GrantGroups';
import { GrantRows, WalletRows } from './GrantRows';
import { GrantsLoading, More } from './GrantsLoading';
import { WalletAdjustDialog } from './WalletAdjustDialog';

const tabs = ['plans', 'wallet', 'group'] as const;
type Tab = (typeof tabs)[number];
const filters: readonly GrantFilter[] = ['all', 'active'];

/**
 * `/revenue/grants`: everything that was given, in one card with three
 * lists: days of a plan (`?state=active`: the ones not over yet), what went
 * into wallets (`?tab=wallet`) and the gifts to groups (`?tab=group`). The
 * page's one job is to give somebody something; whom, it asks by name.
 */
export function GrantsPage() {
  const { t, dir } = useI18n();
  const { me } = useSession();
  const [params, setParams] = useSearchParams();
  const tab: Tab = tabs.find((it) => it === params.get('tab')) ?? 'plans';
  const filter: GrantFilter = params.get('state') === 'active' ? 'active' : 'all';
  const [open, setOpen] = useState<'gift' | 'group' | 'correct' | null>(null);
  // Whom a gift is for is found by name: for the roles that see people.
  const seesPeople = can(me, 'users.read');
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        title={t('grants.title')}
        description={t('grants.intro')}
        actions={
          <>
            {mayGiftGroup(me) && (
              <Button variant="outline" onClick={() => setOpen('group')}>
                <UsersRound aria-hidden="true" />
                {t('gift.group.title')}
              </Button>
            )}
            {mayGift(me) && seesPeople && (
              <Button gradient onClick={() => setOpen('gift')}>
                <Gift aria-hidden="true" />
                {t('gift.give')}
              </Button>
            )}
          </>
        }
      />
      <Tabs value={tab} onValueChange={(value) => setParams(value === 'plans' ? {} : { tab: value }, { replace: true })} dir={dir} className="min-w-0 gap-0">
        <section className="overflow-hidden rounded-2xl border bg-card shadow-card">
          <div className="flex flex-col gap-3 border-b px-4 py-3.5 sm:min-h-[4.125rem] sm:flex-row sm:items-center sm:justify-between sm:px-5">
            <TabsScroller value={tab} className="sm:mx-0 sm:px-0">
              <TabsList>
                {tabs.map((it) => (
                  <TabsTrigger key={it} value={it}>
                    {t(`grants.tab.${it}`)}
                  </TabsTrigger>
                ))}
              </TabsList>
            </TabsScroller>
            {tab === 'plans' && (
              <Segmented
                className="w-full sm:w-auto sm:min-w-64"
                label={t('grants.filter.label')}
                value={filter}
                options={filters}
                text={(option) => t(`grants.filter.${option}`)}
                onChange={(next) => setParams(next === 'active' ? { state: 'active' } : {}, { replace: true })}
              />
            )}
            {tab === 'wallet' && mayCorrect(me) && seesPeople && (
              <Button variant="ghost" size="sm" className="w-fit sm:-me-2" onClick={() => setOpen('correct')}>
                <PencilLine aria-hidden="true" />
                {t('walletAdjust.new')}
              </Button>
            )}
          </div>
          <TabsContent value="plans">{tab === 'plans' && <PlanDays filter={filter} canEnd={mayCorrect(me)} />}</TabsContent>
          <TabsContent value="wallet">{tab === 'wallet' && <WalletGifts />}</TabsContent>
          <TabsContent value="group">{tab === 'group' && <GrantGroups />}</TabsContent>
        </section>
      </Tabs>
      {open === 'gift' && <GiftDialog person={null} onClose={() => setOpen(null)} />}
      {open === 'group' && <GroupGiftDialog onClose={() => setOpen(null)} />}
      {open === 'correct' && <WalletAdjustDialog person={null} onClose={() => setOpen(null)} />}
    </div>
  );
}

interface Pages<T> {
  data: { pages: readonly { items: readonly T[] }[] } | undefined;
  error: Error | null;
  isError: boolean;
  isPending: boolean;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  refetch: () => unknown;
  fetchNextPage: () => unknown;
}

/** A list in one state at a time: being read, failed, empty, or its rows with the next page under them. */
function List<T>({ pages, empty, children }: { pages: Pages<T>; empty: ReactNode; children: (rows: T[]) => ReactNode }) {
  const rows = pages.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <>
      {pages.isPending ? <GrantsLoading /> : rows.length > 0 ? children(rows) : !pages.isError && empty}
      {pages.isError && (
        <div className="border-t p-4 first:border-t-0">
          <LoadError error={pages.error} onRetry={() => void pages.refetch()} />
        </div>
      )}
      <More show={pages.hasNextPage} busy={pages.isFetchingNextPage} onMore={() => void pages.fetchNextPage()} />
    </>
  );
}

function PlanDays({ filter, canEnd }: { filter: GrantFilter; canEnd: boolean }) {
  const { t } = useI18n();
  return (
    <List pages={useGrants(filter)} empty={<EmptyState icon={Gem} title={t(filter === 'active' ? 'grants.emptyActive' : 'grants.empty')} />}>
      {(rows) => <GrantRows rows={rows} canEnd={canEnd} />}
    </List>
  );
}

function WalletGifts() {
  const { t } = useI18n();
  return (
    <List pages={useWalletAdjustments()} empty={<EmptyState icon={Star} title={t('walletAdjust.empty')} />}>
      {(rows) => <WalletRows rows={rows} />}
    </List>
  );
}
