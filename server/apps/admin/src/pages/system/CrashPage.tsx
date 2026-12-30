import type { AdminCrashDetail } from '@app/shared';
import { ArrowLeft, ArrowRight, Bug, CalendarRange, ChartColumn, CircleCheck, CircleDot, MemoryStick, Package, RotateCcw, Smartphone } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { HBars } from '@/components/charts/HBars';
import { StatsCard, StatTile } from '@/components/charts/StatsCard';
import { Field } from '@/components/form/Field';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHead } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { inDigitsOf, numberInput } from '@/lib/appConfigForm';
import { buildOf, buildText, crashDaysCsv, crashIdValid, crashKeys, crashName, solveCrash, useCrash } from '@/lib/crashes';
import { formatDateTime, formatNumber, formatPlain, unbreakable } from '@/lib/format';
import { asApiError, type ApiError } from '@/lib/http';
import { useFromList } from '@/lib/listState';
import { problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { can } from '@/lib/session';
import { cardState, formatPercent } from '@/lib/stats';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { CodeName, DaysCard, FaultPlace, KindBadge, StateBadge } from './crashes/parts';
import { StackCard } from './crashes/StackCard';

/**
 * `/system/crashes/:id` (`system.read`): a fault of the app: how often, on
 * which builds and days, on which phones, Android versions and screens, and
 * its newest stacks. With `system.write` it can be said to be solved in a
 * build that has not reported it; the first report of that build or a newer
 * one brings it back by itself.
 */
export function CrashPage() {
  const { t } = useI18n();
  const { id = '' } = useParams();
  const crash = useCrash(id);
  if (crash.data) return <Fault fault={crash.data} />;
  const missing = !crashIdValid(id) || (crash.error as ApiError | null)?.status === 404;
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader title={t('crashes.crumb')} crumb={t('crashes.crumb')} eyebrow={<BackToCrashes />} />
      {missing ? (
        <Card className="py-0">
          <EmptyState icon={Bug} title={t('crashes.notFound')} body={t('crashes.notFoundBody')} />
        </Card>
      ) : crash.isError ? (
        <LoadError error={crash.error} onRetry={() => void crash.refetch()} />
      ) : (
        <Card className="gap-0 py-0" aria-busy="true">
          <TableSkeleton rows={6} />
        </Card>
      )}
    </div>
  );
}

/** Back to the list, at the filter it was opened from. */
function BackToCrashes() {
  const { t, dir } = useI18n();
  const Arrow = dir === 'rtl' ? ArrowRight : ArrowLeft;
  return (
    <Link to={`/system/crashes${useFromList()}`} className="inline-flex items-center gap-1.5 rounded-sm transition-colors hover:text-foreground">
      <Arrow className="size-4" aria-hidden="true" />
      {t('nav.crashes')}
    </Link>
  );
}

function Fault({ fault }: { fault: AdminCrashDetail }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const [open, setOpen] = useState<'solve' | 'reopen' | null>(null);
  const name = crashName(fault, t);
  const number = (value: number) => formatNumber(value, locale);
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        title={
          name.code ? (
            <bdi dir="ltr" title={fault.error ?? undefined} className="line-clamp-2 font-mono break-words whitespace-normal rtl:text-right">
              <CodeName text={name.text} />
            </bdi>
          ) : (
            name.text
          )
        }
        crumb={t('crashes.crumb')}
        eyebrow={<BackToCrashes />}
        description={fault.place === null ? undefined : <FaultPlace fault={fault} className="text-[0.8125rem] break-words" />}
        meta={
          <>
            <KindBadge fault={fault} />
            <StateBadge fault={fault} />
            <span>{t('crashes.seen', { first: unbreakable(formatDateTime(fault.firstSeenAt, locale)), last: unbreakable(formatDateTime(fault.lastSeenAt, locale)) })}</span>
          </>
        }
        actions={
          can(me, 'system.write') &&
          (fault.state === 'solved' ? (
            <Button variant="outline" onClick={() => setOpen('reopen')}>
              <CircleDot aria-hidden="true" />
              {t('crashes.reopen')}
            </Button>
          ) : (
            <Button onClick={() => setOpen('solve')}>
              <CircleCheck aria-hidden="true" />
              {t('crashes.solve')}
            </Button>
          ))
        }
      />
      <Standing fault={fault} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile icon={ChartColumn} label={t('crashes.col.reports')} value={number(fault.reports)} sub={t('crashes.tile.lastBuild', { count: number(fault.lastBuildReports) })} />
        <StatTile icon={CalendarRange} label={t('crashes.tile.days')} value={number(fault.days)} />
        <StatTile icon={Smartphone} label={t('crashes.tile.phones')} value={number(fault.phones)} />
        <StatTile
          icon={MemoryStick}
          label={t('crashes.tile.memory')}
          value={formatPercent(fault.reports === 0 ? 0 : fault.lowMemory / fault.reports, locale, 0)}
          sub={t('crashes.reports', { count: number(fault.lowMemory) })}
        />
      </div>
      <StackCard fault={fault} />
      <div className="grid min-w-0 grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <DaysCard title={t('crashes.days.title', { count: fault.dayReports.length })} days={fault.dayReports} file={crashDaysCsv(fault.dayReports, fault.id)} />
        <FaultBuilds builds={fault.builds} />
      </div>
      <Where fault={fault} />
      {open === 'solve' && <SolveDialog fault={fault} onClose={() => setOpen(null)} />}
      {open === 'reopen' && <ReopenDialog fault={fault} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** Who said it is solved, and that a newer build brought it back. */
function Standing({ fault }: { fault: AdminCrashDetail }) {
  const { t, locale } = useI18n();
  if (fault.solvedBuild === null) return null;
  const build = fault.solvedBuild;
  if (fault.state === 'returned') {
    return (
      <Alert variant="warning">
        <RotateCcw aria-hidden="true" />
        <AlertDescription>{t('crashes.returned', { build, last: fault.lastBuild, time: fault.returnedAt === null ? t('common.none') : formatDateTime(fault.returnedAt, locale) })}</AlertDescription>
      </Alert>
    );
  }
  const time = fault.solvedAt === null ? t('common.none') : formatDateTime(fault.solvedAt, locale);
  const by = fault.solvedBy?.displayName;
  return (
    <Alert variant="success">
      <CircleCheck aria-hidden="true" />
      <AlertDescription>
        <Worded text={(say) => (by === undefined ? say('crashes.solvedSome', { build, time }) : say('crashes.solvedBy', { name: by, build, time }))} />
      </AlertDescription>
    </Alert>
  );
}

function FaultBuilds({ builds }: { builds: AdminCrashDetail['builds'] }) {
  const { t, locale } = useI18n();
  const drawn = builds.slice(0, 8);
  return (
    <StatsCard
      icon={Package}
      title={t('crashes.faultBuilds.title')}
      state={cardState()}
      empty={drawn.length === 0}
      table={{
        columns: [
          { label: t('crashes.col.build'), kind: 'text' },
          { label: t('crashes.col.reports'), kind: 'count' },
          { label: t('crashes.col.lastSeen'), kind: 'text' },
        ],
        rows: builds.map((row) => [buildText(row.build, row.name, locale), row.reports, formatDateTime(row.lastSeenAt, locale)]),
      }}
    >
      <HBars
        rows={drawn.map((row) => ({ key: String(row.build), label: buildText(row.build, row.name, locale), value: row.reports, text: t('crashes.reports', { count: formatNumber(row.reports, locale) }) }))}
        max={Math.max(1, ...drawn.map((row) => row.reports))}
        narrow
      />
    </StatsCard>
  );
}

/** The phones, the Android versions, the screens and the stores the reports came from, the most reported first. */
function Where({ fault }: { fault: AdminCrashDetail }) {
  const { t, locale } = useI18n();
  const { phones, androids, screens, stores } = fault.where;
  const parts = [
    { key: 'phones', title: t('crashes.where.phones'), rows: phones, name: (value: string) => value },
    { key: 'androids', title: t('crashes.where.androids'), rows: androids, name: (value: string) => `${t('devices.android')} ${inDigitsOf(value, locale)}` },
    { key: 'screens', title: t('crashes.where.screens'), rows: screens, name: (value: string) => value },
    { key: 'stores', title: t('crashes.where.stores'), rows: stores, name: (value: string) => t(value === 'play' ? 'store.play' : 'store.bazaar') },
  ].filter((part) => part.rows.length > 0);
  if (parts.length === 0) return null;
  return (
    <section>
      <Card className="gap-0 overflow-hidden py-0">
        <CardHead icon={Smartphone} title={t('crashes.where.title')} />
        <CardBody className="grid gap-x-10 gap-y-7 lg:grid-cols-2">
          {parts.map((part) => (
            <div key={part.key} className="grid min-w-0 content-start gap-3">
              <h3 className="text-sm font-semibold">{part.title}</h3>
              <HBars
                rows={part.rows.map((row) => ({
                  key: row.value || 'rest',
                  // The ones past the hundred told apart are counted together, without a name.
                  label: row.value === '' ? t('crashes.where.rest') : part.name(row.value),
                  value: row.reports,
                  text: t('crashes.reports', { count: formatNumber(row.reports, locale) }),
                }))}
                max={Math.max(1, ...part.rows.map((row) => row.reports))}
                narrow
              />
            </div>
          ))}
        </CardBody>
      </Card>
    </section>
  );
}

/** "Solved in build N": a build newer than every one that reported it, the next one suggested. */
function SolveDialog({ fault, onClose }: { fault: AdminCrashDetail; onClose: () => void }) {
  const { t, locale } = useI18n();
  const [typed, setTyped] = useState(() => formatPlain(fault.lastBuild + 1, locale));
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function solve() {
    const build = buildOf(typed);
    if (build === null) return setProblem('invalid');
    if (build <= fault.lastBuild) return setProblem('reported');
    setBusy(true);
    try {
      await solveCrash(fault.id, build);
      showToast((say) => say('crashes.solved', { build }));
      onClose();
    } catch (error) {
      const failure = asApiError(error);
      if (failure.errors.some((issue) => issue.code === 'already_reported')) {
        // That build reported it in the meantime: the page behind shows it.
        setProblem('reported');
        void queryClient.invalidateQueries({ queryKey: crashKeys.all });
      } else showToast((say, lang) => problemText(failure, say, lang), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ConfirmDialog
      open
      onOpenChange={(next) => !next && onClose()}
      title={t('crashes.solve.title')}
      description={t('crashes.solve.about')}
      confirmLabel={t('crashes.solve')}
      busy={busy}
      onConfirm={() => void solve()}
    >
      <Field
        id="crash-solved-build"
        label={t('crashes.solve.build')}
        hint={t('crashes.solve.hint', { build: fault.lastBuild })}
        error={problem === null ? undefined : problem === 'reported' ? t('crashes.solve.reported', { build: fault.lastBuild }) : t('crashes.solve.invalid')}
      >
        {(control) => (
          <Input
            {...control}
            {...numberInput}
            className="w-40 tabular-nums"
            value={typed}
            onChange={(event) => {
              setTyped(event.target.value);
              setProblem(null);
            }}
          />
        )}
      </Field>
    </ConfirmDialog>
  );
}

function ReopenDialog({ fault, onClose }: { fault: AdminCrashDetail; onClose: () => void }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);

  async function reopen() {
    setBusy(true);
    try {
      await solveCrash(fault.id, null);
      showToast((say) => say('crashes.reopened'));
      onClose();
    } catch (error) {
      const failure = asApiError(error);
      showToast((say, lang) => problemText(failure, say, lang), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ConfirmDialog
      open
      onOpenChange={(next) => !next && onClose()}
      title={t('crashes.reopen.title')}
      description={t('crashes.reopen.about')}
      confirmLabel={t('crashes.reopen')}
      busy={busy}
      onConfirm={() => void reopen()}
    />
  );
}
