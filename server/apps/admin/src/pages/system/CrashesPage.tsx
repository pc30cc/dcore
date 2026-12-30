import type { AdminCrashFault, AdminCrashOverview } from '@app/shared';
import { Bug, ChevronDown, ChevronLeft, ChevronRight, CircleCheck, ListFilter, Package, PowerOff } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { HBars } from '@/components/charts/HBars';
import { StatsCard } from '@/components/charts/StatsCard';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Segmented } from '@/components/ui/segmented';
import { NativeSelect } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useI18n } from '@/i18n/useI18n';
import { buildText, crashDaysCsv, crashFilterOf, crashFilterParams, crashKinds, crashKindText, crashListStates, crashListStateText, useCrashes, type CrashFilter } from '@/lib/crashes';
import { formatDateTime, formatNumber, unbreakable } from '@/lib/format';
import { listState } from '@/lib/listState';
import { cardState } from '@/lib/stats';
import { cn } from '@/lib/utils';
import { DaysCard, FaultName, FaultPlace, KindBadge, StateBadge } from './crashes/parts';

/** The newest builds drawn beside the days (the filter lists every one the answer names). */
const BUILDS_DRAWN = 5;

/**
 * `/system/crashes` (`system.read`): the app's crashes and the times it
 * stopped answering, one row per fault, the newest build's first and the
 * most reported of a build before the others. Above them, the reports of
 * the last days and the builds they came from. The state, the kind and the
 * build are in the page's address; nothing here is about a person.
 */
export function CrashesPage() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const filter = crashFilterOf(params);
  const crashes = useCrashes(filter);
  const overview = crashes.data?.pages[0]?.overview;
  const rows = crashes.data?.pages.flatMap((page) => page.items) ?? [];

  const view = (next: Partial<CrashFilter>) => setParams(crashFilterParams({ ...filter, ...next }), { replace: true });

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader icon={Bug} title={t('nav.crashes')} description={t('crashes.intro')} />
      {overview?.enabled === false && (
        <Alert variant="warning">
          <PowerOff aria-hidden="true" />
          <AlertDescription>{t('crashes.off')}</AlertDescription>
        </Alert>
      )}
      {overview && overview.builds.length > 0 && (
        <div className="grid min-w-0 grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <DaysCard title={t('crashes.days.title', { count: overview.days.length })} days={overview.days} file={crashDaysCsv(overview.days)} height={220} />
          <BuildsCard builds={overview.builds} />
        </div>
      )}
      <Card className="gap-0 overflow-hidden py-0">
        <Filters filter={filter} builds={overview?.builds ?? []} onChange={view} />
        {crashes.isError && !crashes.data ? (
          <div className="p-4">
            <LoadError error={crashes.error} onRetry={() => void crashes.refetch()} />
          </div>
        ) : crashes.isPending ? (
          <TableSkeleton rows={8} />
        ) : rows.length === 0 ? (
          <NoFaults filter={filter} any={(overview?.builds.length ?? 0) > 0} />
        ) : (
          <div className={cn('transition-opacity', crashes.isPlaceholderData && 'opacity-60')} aria-busy={crashes.isPlaceholderData}>
            <FaultTable rows={rows} overview={overview} filter={filter} />
          </div>
        )}
        {crashes.isError && crashes.data && (
          <div className="border-t p-4">
            <LoadError error={crashes.error} onRetry={() => void crashes.refetch()} />
          </div>
        )}
        {crashes.hasNextPage && (
          <div className="flex justify-center border-t px-4 py-3">
            <Button variant="outline" size="sm" onClick={() => void crashes.fetchNextPage()} disabled={crashes.isFetchingNextPage}>
              <ChevronDown aria-hidden="true" />
              {t('common.loadMore')}
            </Button>
          </div>
        )}
        {overview && rows.length > 0 && <p className="border-t px-5 py-3 text-xs leading-relaxed text-muted-foreground">{t('crashes.kept', { days: overview.keepDays })}</p>}
      </Card>
    </div>
  );
}

/** The builds that reported last, the newest first, by how much. */
function BuildsCard({ builds }: { builds: AdminCrashOverview['builds'] }) {
  const { t, locale } = useI18n();
  const drawn = builds.slice(0, BUILDS_DRAWN);
  return (
    <StatsCard
      icon={Package}
      title={t('crashes.builds.title')}
      state={cardState()}
      empty={drawn.length === 0}
      table={{
        columns: [
          { label: t('crashes.col.build'), kind: 'text' },
          { label: t('crashes.col.reports'), kind: 'count' },
          { label: t('crashes.col.faults'), kind: 'count' },
        ],
        rows: builds.map((row) => [buildText(row.build, row.name, locale), row.reports, row.faults]),
      }}
    >
      <HBars
        rows={drawn.map((row) => ({
          key: String(row.build),
          label: buildText(row.build, row.name, locale),
          value: row.reports,
          text: t('crashes.builds.row', { reports: formatNumber(row.reports, locale), faults: formatNumber(row.faults, locale) }),
        }))}
        max={Math.max(1, ...drawn.map((row) => row.reports))}
        narrow
      />
    </StatsCard>
  );
}

function Filters({ filter, builds, onChange }: { filter: CrashFilter; builds: AdminCrashOverview['builds']; onChange: (next: Partial<CrashFilter>) => void }) {
  const { t, locale } = useI18n();
  const id = useId();
  // A build named in the address may be older than the ones the answer lists.
  const known = filter.build === null || builds.some((row) => row.build === filter.build);
  return (
    <div className="flex flex-col gap-3 border-b px-4 py-3.5 lg:flex-row lg:items-center lg:justify-between lg:gap-4">
      <Segmented
        label={t('crashes.filter.state')}
        value={filter.state}
        options={crashListStates}
        text={(state) => t(crashListStateText[state])}
        onChange={(state) => onChange({ state })}
        className="lg:w-80"
      />
      <div className="grid grid-cols-2 gap-2 sm:flex sm:gap-3">
        <FilterSelect id={`${id}-kind`} label={t('crashes.filter.kind')}>
          {(control) => (
            <NativeSelect {...control} value={filter.kind ?? ''} onChange={(event) => onChange({ kind: crashKinds.find((kind) => kind === event.target.value) ?? null })}>
              <option value="">{t('crashes.filter.kind.all')}</option>
              {crashKinds.map((kind) => (
                <option key={kind} value={kind}>
                  {t(crashKindText[kind])}
                </option>
              ))}
            </NativeSelect>
          )}
        </FilterSelect>
        <FilterSelect id={`${id}-build`} label={t('crashes.filter.build')}>
          {(control) => (
            <NativeSelect {...control} value={filter.build ?? ''} onChange={(event) => onChange({ build: event.target.value === '' ? null : Number(event.target.value) })}>
              <option value="">{t('crashes.filter.build.all')}</option>
              {!known && filter.build !== null && <option value={filter.build}>{buildText(filter.build, null, locale)}</option>}
              {builds.map((row) => (
                <option key={row.build} value={row.build}>
                  {buildText(row.build, row.name, locale)}
                </option>
              ))}
            </NativeSelect>
          )}
        </FilterSelect>
      </div>
    </div>
  );
}

function FilterSelect({ id, label, children }: { id: string; label: string; children: (control: { id: string; 'aria-label': string; className: string }) => ReactNode }) {
  return (
    <span className="relative block min-w-0 sm:w-48">
      {/* Two of them share a phone's row: the words need the icon's place. */}
      <ListFilter className="pointer-events-none absolute start-2.5 top-1/2 z-10 size-4 -translate-y-1/2 text-muted-foreground max-sm:hidden" aria-hidden="true" />
      {children({ id, 'aria-label': label, className: 'h-10 pe-8 sm:ps-8' })}
    </span>
  );
}

function NoFaults({ filter, any }: { filter: CrashFilter; any: boolean }) {
  const { t } = useI18n();
  if (filter.kind !== null || filter.build !== null) return <EmptyState icon={ListFilter} title={t('crashes.empty.filtered')} />;
  if (!any) return <EmptyState icon={Bug} title={t('crashes.empty.none')} body={t('crashes.empty.noneBody')} />;
  if (filter.state === 'solved') return <EmptyState icon={CircleCheck} title={t('crashes.empty.solved')} />;
  return <EmptyState icon={CircleCheck} tone="green" title={t('crashes.empty.open')} />;
}

function FaultTable({ rows, overview, filter }: { rows: readonly AdminCrashFault[]; overview: AdminCrashOverview | undefined; filter: CrashFilter }) {
  const { t, locale, dir } = useI18n();
  const navigate = useNavigate();
  // The fault's page goes back to this filter.
  const state = listState(useLocation().search);
  const Chevron = dir === 'rtl' ? ChevronLeft : ChevronRight;
  const names = new Map(overview?.builds.map((row) => [row.build, row.name]));
  const newest = overview?.builds[0]?.build;
  // Said only where older builds could have had it too.
  const isNew = (fault: AdminCrashFault) => (overview?.builds.length ?? 0) > 1 && fault.state === 'open' && fault.firstBuild === newest && fault.lastBuild === newest;
  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>{t('crashes.col.fault')}</TableHead>
          <TableHead className="hidden sm:table-cell">{t('crashes.col.lastBuild')}</TableHead>
          <TableHead className="hidden text-end sm:table-cell">{t('crashes.col.reports')}</TableHead>
          <TableHead className="hidden text-end md:table-cell">{t('crashes.col.days')}</TableHead>
          <TableHead className="hidden text-end lg:table-cell">{t('crashes.col.phones')}</TableHead>
          <TableHead className="hidden md:table-cell">{t('crashes.col.lastSeen')}</TableHead>
          <td aria-hidden="true" className="hidden w-10 sm:table-cell" />
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((fault) => (
          <TableRow key={fault.id} className="cursor-pointer" onClick={(event) => !(event.target as HTMLElement).closest('a') && void navigate(`/system/crashes/${fault.id}`, { state })}>
            <TableCell className="w-full max-w-0 py-3.5 whitespace-normal">
              <span className="grid min-w-0 justify-items-start gap-1.5">
                <Link to={`/system/crashes/${fault.id}`} state={state} className="flex max-w-full min-w-0 rounded-sm text-sm font-semibold text-foreground hover:text-primary hover:underline">
                  <FaultName fault={fault} className="min-w-0 truncate" />
                </Link>
                <FaultPlace fault={fault} className="block max-w-full truncate text-muted-foreground" />
                <span className="flex flex-wrap gap-1 empty:hidden">
                  <KindBadge fault={fault} />
                  {fault.state !== 'open' && <StateBadge fault={fault} />}
                  {isNew(fault) && <Badge variant="info">{t('crashes.newInBuild')}</Badge>}
                </span>
                <span className="grid gap-0.5 text-xs text-muted-foreground tabular-nums sm:hidden">
                  <span>{t('crashes.row.reports', { reports: formatNumber(fault.reports, locale), days: formatNumber(fault.days, locale) })}</span>
                  <span>{t('crashes.row.lastBuild', { build: buildText(fault.lastBuild, names.get(fault.lastBuild), locale), time: unbreakable(formatDateTime(fault.lastSeenAt, locale)) })}</span>
                </span>
              </span>
            </TableCell>
            <TableCell className="hidden sm:table-cell">
              <span className="grid gap-0.5">
                <span className="text-sm whitespace-nowrap tabular-nums">{buildText(fault.lastBuild, names.get(fault.lastBuild), locale)}</span>
                {filter.build === null && <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">{t('crashes.reports', { count: formatNumber(fault.lastBuildReports, locale) })}</span>}
              </span>
            </TableCell>
            <TableCell className="hidden text-end font-medium tabular-nums sm:table-cell">{formatNumber(fault.reports, locale)}</TableCell>
            <TableCell className="hidden text-end tabular-nums md:table-cell">{formatNumber(fault.days, locale)}</TableCell>
            <TableCell className="hidden text-end tabular-nums lg:table-cell">{formatNumber(fault.phones, locale)}</TableCell>
            <TableCell className="hidden text-sm whitespace-nowrap text-muted-foreground tabular-nums md:table-cell">{formatDateTime(fault.lastSeenAt, locale)}</TableCell>
            <TableCell className="hidden w-10 sm:table-cell">
              <Chevron className="size-4 text-muted-foreground" aria-hidden="true" />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
