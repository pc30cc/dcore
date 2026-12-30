import { REPORT_ANSWER_HOURS, type AdminStatsLive, type Permission } from '@app/shared';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  ChartLine,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Flag,
  Heart,
  HeartHandshake,
  Hourglass,
  Image as ImageIcon,
  Inbox,
  LifeBuoy,
  MessageCircle,
  Phone,
  Receipt,
  Scale,
  ScanFace,
  TriangleAlert,
  Type,
  UserPlus,
  Video,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { StatTile } from '@/components/charts/StatsCard';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHead } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { IconChip, type Tone } from '@/components/ui/icon-chip';
import { Skeleton } from '@/components/ui/skeleton';
import { HeroTile, SplitBar } from '@/components/ui/tile';
import type { MessageKey } from '@/i18n/messages';
import { hasMessage, type Translate } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { formatNumber, formatTime, joinFacts } from '@/lib/format';
import { PROVIDER_ALERT, STREAM_ALERT_MS } from '@/lib/health';
import { can } from '@/lib/session';
import { formatMoney, formatPercent, formatSpan, ratio, useStatsLive } from '@/lib/stats';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { StorageHealth } from '@/pages/app/storage/StorageCard';
import { ApiHealth } from './ApiHealth';

/** A table row's header cell (a code attribute, kept out of the JSX). */
const ROW = 'row';

/** A middle dot between facts stays with the fact before it, so a wrapped line never starts with it. */
const keepDot = (text: string) => text.replace(/ · /g, '\u00a0· ');

/** The tiles' categories: people violet, likes and matches pink, reports red, conversations blue. */
const TONE = { people: 'violet', likes: 'pink', talk: 'blue', reports: 'red', quiet: 'neutral', ok: 'green' } as const satisfies Record<string, Tone>;

/**
 * `/stats/now`: today's figures (UTC), read again every 30 s while the tab
 * is visible: people online and active, today's activity, the review queues,
 * the background service and its queues, and the providers' calls. Money
 * only with `dashboard.revenue`. Figures the background service counts read
 * "—" with "Waiting for the background service" while it is not running or
 * has written none in the last 150 seconds (the server leaves them out).
 */
export function DashboardPage() {
  const { t } = useI18n();
  const { me } = useSession();
  const live = useStatsLive();
  const data = live.data;
  const revenue = can(me, 'dashboard.revenue');

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        title={t('nav.stats.now')}
        meta={
          <>
            <span>{t('dashboard.today')}</span>
            {data && live.isError && (
              <span className="flex items-center gap-1.5 font-medium text-warning" role="status">
                <TriangleAlert className="size-3.5" aria-hidden="true" />
                {t('dashboard.stale')}
              </span>
            )}
          </>
        }
        actions={
          <Button variant="outline" asChild>
            <Link to="/stats">
              <ChartLine aria-hidden="true" />
              {t('dashboard.statsLink')}
            </Link>
          </Button>
        }
      />
      {live.isPending ? (
        <DashboardSkeleton />
      ) : !data ? (
        <LoadError error={live.error} onRetry={() => void live.refetch()} />
      ) : (
        <Dashboard data={data} revenue={revenue} />
      )}
    </div>
  );
}

/** The tiles' grid: the hero across two columns and two rows on a wide screen, a full row above the tiles below that. */
const TILES = 'grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 xl:grid-cols-5';
const HERO_SPAN = 'col-span-2 sm:col-span-3 xl:col-span-2 xl:row-span-2';

function DashboardSkeleton() {
  const { t } = useI18n();
  return (
    <div className="grid gap-4 lg:gap-5" aria-busy="true">
      <span className="sr-only">{t('common.loading')}</span>
      <div className={TILES}>
        <Skeleton aria-hidden="true" className={cn(HERO_SPAN, 'h-52 rounded-2xl xl:h-auto')} />
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} aria-hidden="true" className="h-[8.5rem] rounded-xl" />
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2 lg:gap-5">
        <Skeleton aria-hidden="true" className="h-80 rounded-xl" />
        <Skeleton aria-hidden="true" className="h-80 rounded-xl" />
      </div>
    </div>
  );
}

function Dashboard({ data, revenue }: { data: AdminStatsLive; revenue: boolean }) {
  const { t, locale } = useI18n();
  const count = (value: number | null) => (value === null ? null : formatNumber(value, locale));
  const waiting = data.snapshotAt === null ? t('dashboard.waiting') : undefined;
  return (
    <>
      <div className={TILES}>
        <OnlineHero data={data} />
        <StatTile icon={UserPlus} accent={TONE.people} label={t('dashboard.tile.signups')} value={count(data.signupsToday)} sub={waiting} />
        <StatTile icon={HeartHandshake} accent={TONE.likes} label={t('dashboard.tile.matches')} value={count(data.matchesToday)} sub={waiting} />
        <StatTile
          icon={Heart}
          accent={TONE.likes}
          label={t('dashboard.tile.likes')}
          value={count(data.likesToday)}
          sub={keepDot(t('dashboard.tile.likesSub', { superlikes: formatNumber(data.superlikesToday, locale), passes: formatNumber(data.passesToday, locale) }))}
        />
        <StatTile icon={MessageCircle} accent={TONE.talk} label={t('dashboard.tile.messages')} value={count(data.messagesToday)} />
        <StatTile
          icon={Phone}
          accent={TONE.talk}
          label={t('dashboard.tile.calls')}
          value={count(data.callsToday)}
          sub={keepDot(
            data.callsAnsweredToday === null
              ? t('dashboard.tile.callsLive', { live: formatNumber(data.callsLive, locale) })
              : t('dashboard.tile.callsSub', { answered: formatNumber(data.callsAnsweredToday, locale), live: formatNumber(data.callsLive, locale) }),
          )}
        />
        <StatTile icon={Flag} accent={TONE.reports} label={t('dashboard.tile.reports')} value={count(data.reportsToday)} sub={waiting} />
      </div>
      {/* Two columns that stack on their own (no shared rows, so a short card leaves no hole); one column on a phone, in reading order. */}
      <div className="grid items-start gap-4 lg:grid-cols-2 lg:gap-5">
        <div className="grid min-w-0 gap-4 lg:gap-5">
          <ReviewCard data={data} />
          <ProvidersCard data={data} />
        </div>
        <div className="grid min-w-0 gap-4 lg:gap-5">
          <HealthCard data={data} />
          {revenue && <RevenueToday data={data} />}
        </div>
      </div>
    </>
  );
}

/**
 * People online now, in the brand's gradient (the one gradient surface of
 * the screen): the figure large, then people active today and calls in
 * progress. Every text on it keeps the gradient's own colour (white), the
 * hierarchy is size and weight.
 */
function OnlineHero({ data }: { data: AdminStatsLive }) {
  const { t, locale } = useI18n();
  return (
    <HeroTile className={HERO_SPAN}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="text-base font-semibold">{t('dashboard.tile.online')}</div>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-black/15 px-2.5 py-1 text-xs font-medium">
          <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
          {t('dashboard.updated', { time: formatTime(data.at, locale) })}
        </span>
      </div>
      <div className="grid gap-1.5">
        <div className="text-[3.25rem] leading-none font-bold tabular-nums sm:text-[3.75rem]">{data.online === null ? '—' : formatNumber(data.online, locale)}</div>
        {data.snapshotAt === null && <div className="text-sm font-medium">{t('dashboard.waiting')}</div>}
      </div>
      <dl className="grid grid-cols-2 gap-4 border-t border-current/30 pt-4">
        <div className="grid min-w-0 gap-0.5">
          <dt className="truncate text-[0.8125rem] font-medium">{t('dashboard.tile.active')}</dt>
          <dd className="text-2xl font-bold tabular-nums">{formatNumber(data.activeToday, locale)}</dd>
        </div>
        <div className="grid min-w-0 gap-0.5">
          <dt className="truncate text-[0.8125rem] font-medium">{t('dashboard.hero.callsNow')}</dt>
          <dd className="text-2xl font-bold tabular-nums">{formatNumber(data.callsLive, locale)}</dd>
        </div>
      </dl>
    </HeroTile>
  );
}

/** One line in place of a card's content while the background service has written nothing. */
function Waiting() {
  const { t } = useI18n();
  return <EmptyState compact icon={Hourglass} title={t('dashboard.waiting')} />;
}

/** Every currency of the day, by code (amounts of different currencies are not compared, so none is left out). */
function RevenueToday({ data }: { data: AdminStatsLive }) {
  const { t, locale } = useI18n();
  const lines = data.revenueToday ?? [];
  return (
    <Card className="gap-0 py-0">
      <CardHead icon={Receipt} title={t('dashboard.revenue.title')} />
      {data.snapshotAt === null ? (
        <Waiting />
      ) : lines.length === 0 ? (
        <EmptyState compact icon={Receipt} title={t('dashboard.revenue.none')} />
      ) : (
        <ul className="divide-y px-5 py-1">
          {lines.map((line) => (
            <li key={line.currency} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-3.5">
              <span className="min-w-0 text-xl font-bold [overflow-wrap:anywhere] tabular-nums">{formatMoney(line.amountMicros, line.currency, locale)}</span>
              {line.estimated && <Badge variant="muted">{t('dashboard.estimate')}</Badge>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** A row of the review card: its page's icon and name (a link when the admin may open it), its count, and what it adds. */
function Row({
  icon,
  label,
  value,
  zero,
  sub,
  to,
  alert = false,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  zero: boolean;
  sub?: ReactNode;
  to?: string | null;
  alert?: boolean;
}) {
  const { dir } = useI18n();
  const Chevron = dir === 'rtl' ? ChevronLeft : ChevronRight;
  const inner = (
    <>
      <IconChip icon={icon} tone={alert ? TONE.reports : TONE.quiet} />
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="truncate text-sm font-medium">{label}</span>
        {sub && <span className={cn('truncate text-xs', alert ? 'font-medium text-destructive' : 'text-muted-foreground')}>{sub}</span>}
      </span>
      <span className={cn('text-lg font-bold tabular-nums', zero && 'font-semibold text-muted-foreground')}>{value}</span>
      {/* A row without a page keeps the chevron's place, so every count lines up. */}
      {to ? (
        <Chevron data-chevron="" className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      ) : (
        <span data-chevron="" className="size-4 shrink-0" aria-hidden="true" />
      )}
    </>
  );
  const row = 'flex min-h-14 items-center gap-3 rounded-lg px-3 py-2';
  return (
    <li className="py-1">
      {to ? (
        <Link to={to} className={cn(row, 'transition-colors hover:bg-muted')}>
          {inner}
        </Link>
      ) : (
        <div className={row}>{inner}</div>
      )}
    </li>
  );
}

function ReviewCard({ data }: { data: AdminStatsLive }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const q = data.queues;
  const capped = (c: { count: number; more: boolean }) => (c.more ? t('dashboard.countMore', { count: formatNumber(c.count, locale) }) : formatNumber(c.count, locale));
  const link = (path: string, permission: Permission) => (can(me, permission) ? `/${path}` : null);
  // Beside open reports: the urgent ones and those past their answer time (unknown in a snapshot an older worker wrote).
  const overdue = (q?.overdueReports?.count ?? 0) > 0;
  const reportsSub = q
    ? joinFacts(
        [
          q.urgentReports.count > 0 ? t('dashboard.review.urgent', { count: capped(q.urgentReports) }) : null,
          overdue && q.overdueReports ? t('dashboard.review.overdue', { count: capped(q.overdueReports), hours: formatNumber(REPORT_ANSWER_HOURS, locale) }) : null,
        ].filter((part): part is string => part !== null),
        locale,
      ) || undefined
    : undefined;
  // How long the oldest photo has waited, and whether that is past the minutes of the photo rules (0: never).
  const photoSince = q?.photoWait?.since ?? null;
  const photoWaited = photoSince === null ? null : Math.max(0, Date.parse(data.at) - Date.parse(photoSince));
  const photoLine = (q?.photoWait?.alertMinutes ?? 0) * 60_000;
  return (
    <Card className="gap-0 py-0">
      <CardHead icon={Inbox} title={t('dashboard.review.title')} />
      {!q ? (
        <Waiting />
      ) : (
        <ul className="divide-y px-2 py-1.5 [&>li]:mx-1">
          <Row
            icon={ImageIcon}
            label={t('nav.photos')}
            value={capped(q.photos)}
            zero={q.photos.count === 0}
            sub={photoWaited === null ? undefined : t('dashboard.review.oldest', { time: formatSpan(photoWaited / 1_000, locale) })}
            alert={photoWaited !== null && photoLine > 0 && photoWaited > photoLine}
            to={link('moderation/photos', 'moderation.read')}
          />
          {q.videos ? (
            <Row icon={Video} label={t('nav.videos')} value={capped(q.videos)} zero={q.videos.count === 0} to={link('moderation/videos', 'moderation.read')} />
          ) : null}
          {/* Counted while the face check is on. */}
          {q.faces ? (
            <Row icon={ScanFace} label={t('nav.faces')} value={capped(q.faces)} zero={q.faces.count === 0} to={link('moderation/faces', 'moderation.read')} />
          ) : null}
          <Row icon={Type} label={t('nav.texts')} value={capped(q.texts)} zero={q.texts.count === 0} to={link('moderation/texts', 'moderation.read')} />
          <Row
            icon={Flag}
            label={t('dashboard.review.reports')}
            value={capped(q.reports)}
            zero={q.reports.count === 0}
            sub={reportsSub}
            alert={q.urgentReports.count > 0 || overdue}
            to={link('moderation/reports', 'reports.read')}
          />
          <Row icon={Scale} label={t('nav.appeals')} value={capped(q.appeals)} zero={q.appeals.count === 0} to={link('moderation/appeals', 'appeals.read')} />
          <Row icon={LifeBuoy} label={t('dashboard.review.tickets')} value={capped(q.tickets)} zero={q.tickets.count === 0} to={link('support', 'support.read')} />
        </ul>
      )}
    </Card>
  );
}

/** A job queue's words; a queue this build has none for (a newer worker) keeps its code. */
function queueName(queue: string, t: Translate): { name: string; mono?: boolean } {
  const key = `dashboard.queue.${queue}`;
  return hasMessage(key) ? { name: t(key) } : { name: queue, mono: true };
}

function HealthCard({ data }: { data: AdminStatsLive }) {
  const { t, locale, dir } = useI18n();
  const { me } = useSession();
  const jobs = (data.jobs ?? []).filter((job) => job.waiting + job.active + job.delayed + job.failed > 0);
  const jobsLink = can(me, 'system.read');
  const Arrow = dir === 'rtl' ? ArrowLeft : ArrowRight;
  return (
    <Card className="gap-0 py-0">
      <CardHead
        icon={Activity}
        title={t('dashboard.health.title')}
        actions={
          jobsLink ? (
            <Link to="/system/jobs" className="inline-flex items-center gap-1.5 rounded-md text-[0.8125rem] font-semibold text-primary hover:underline">
              {t('nav.system')}
              <Arrow className="size-3.5" aria-hidden="true" />
            </Link>
          ) : undefined
        }
      />
      <CardBody className="grid gap-5">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-xl border bg-muted/60 px-3.5 py-3">
          <span className="flex min-w-0 items-center gap-2.5 text-sm font-semibold">
            <IconChip icon={Cpu} tone={data.worker.alive ? TONE.ok : TONE.reports} />
            {t('dashboard.health.worker')}
          </span>
          {data.worker.alive && data.worker.lastBeatAt ? (
            <Badge variant="success" dot>
              {t('dashboard.health.workerUp', { time: formatTime(data.worker.lastBeatAt, locale) })}
            </Badge>
          ) : (
            <Badge variant="destructive" dot>
              {t('dashboard.health.workerDown')}
            </Badge>
          )}
        </div>
        {/* Storage lines for the owner (the server sends them to owner sessions only). */}
        {data.storage && <StorageHealth storage={data.storage} />}
        {/* Without a snapshot the card says once, below, that it waits for the background service. */}
        <ApiHealth api={data.api} cardWaits={data.snapshotAt === null} />
        {data.snapshotAt === null ? (
          <Waiting />
        ) : (
          <>
            <MiniTable
              title={t('dashboard.health.streams')}
              columns={[t('dashboard.health.col.waiting'), t('dashboard.health.col.delay'), t('dashboard.health.col.failed')]}
              rows={(data.streams ?? []).map((stream) => ({
                key: stream.name,
                name: t(`dashboard.stream.${stream.name}` as MessageKey),
                cells: [
                  // What waits to be saved (not delivered yet, or being saved), as /system/jobs shows it under In queue.
                  { text: stream.waiting === null ? '—' : formatNumber(stream.waiting, locale) },
                  { text: stream.lagMs === null ? '—' : formatSpan(stream.lagMs / 1000, locale), alert: stream.lagMs !== null && stream.lagMs > STREAM_ALERT_MS },
                  { text: formatNumber(stream.dead, locale), alert: stream.dead > 0 },
                ],
              }))}
            />
            {jobs.length === 0 ? (
              <div className="grid gap-1.5">
                <div className="text-xs font-semibold text-muted-foreground">{t('dashboard.health.jobs')}</div>
                <div className="flex items-center gap-2 border-t pt-2.5 text-sm text-muted-foreground">
                  <span aria-hidden="true" className="size-2 rounded-full bg-success-dot" />
                  {t('dashboard.health.idle')}
                </div>
              </div>
            ) : (
              <MiniTable
                title={t('dashboard.health.jobs')}
                columns={[t('dashboard.health.col.waiting'), t('dashboard.health.col.running'), t('dashboard.health.col.scheduled'), t('dashboard.health.col.failed')]}
                rows={jobs.map((job) => ({
                  key: job.queue,
                  ...queueName(job.queue, t),
                  cells: [
                    { text: formatNumber(job.waiting, locale) },
                    { text: formatNumber(job.active, locale) },
                    { text: formatNumber(job.delayed, locale) },
                    { text: formatNumber(job.failed, locale), alert: job.failed > 0 },
                  ],
                }))}
              />
            )}
          </>
        )}
      </CardBody>
    </Card>
  );
}

interface MiniRow {
  key: string;
  name: string;
  mono?: boolean;
  cells: readonly { text: string; alert?: boolean }[];
  /** A thin bar of the row's parts under it (decorative: the figures are the information). */
  bar?: readonly { value: number; tone: Tone }[];
}

/**
 * A small table of a card: a name per row and a few figures, a red pill
 * where something is wrong; the names give way, never the figures, so it
 * fits a phone's card. A row may carry a bar of its parts on a line of its
 * own under it (hidden from screen readers).
 */
function MiniTable({
  title,
  hideTitle = false,
  columns,
  rows,
}: {
  title: string;
  /** The card's title already says it (a screen reader still hears it). */
  hideTitle?: boolean;
  columns: readonly string[];
  rows: readonly MiniRow[];
}) {
  return (
    <table className="w-full text-sm">
      <caption className={cn('pb-1.5 text-start text-xs font-semibold text-muted-foreground', hideTitle && 'sr-only')}>{title}</caption>
      <thead>
        <tr className="text-xs text-muted-foreground">
          <td />
          {columns.map((column) => (
            <th key={column} className="py-1.5 ps-2 text-end font-medium whitespace-nowrap sm:ps-3">
              {column}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.flatMap((row) => {
          const lines = [
            <tr key={row.key} className="border-t">
              <th scope={ROW} className={cn('py-2.5 text-start font-medium hyphens-auto wrap-anywhere', row.bar && 'pb-1.5', row.mono && 'font-mono text-xs')}>
                {row.name}
              </th>
              {row.cells.map((cell, i) => (
                <td key={i} className={cn('py-2.5 ps-2 text-end tabular-nums whitespace-nowrap sm:ps-3', row.bar && 'pb-1.5')}>
                  {cell.alert ? (
                    <span className="inline-flex min-w-6 justify-center rounded-full bg-destructive-soft px-2 py-px font-semibold text-destructive">{cell.text}</span>
                  ) : (
                    cell.text
                  )}
                </td>
              ))}
            </tr>,
          ];
          if (row.bar) {
            lines.push(
              <tr key={`${row.key}-bar`} aria-hidden="true">
                <td colSpan={columns.length + 1} className="pb-3">
                  <SplitBar parts={row.bar} />
                </td>
              </tr>,
            );
          }
          return lines;
        })}
      </tbody>
    </table>
  );
}

function ProvidersCard({ data }: { data: AdminStatsLive }) {
  const { t, locale } = useI18n();
  const title = t('dashboard.providers.title');
  return (
    <Card className="gap-0 py-0">
      <CardHead icon={Zap} title={title} />
      <CardBody className="pt-2">
        <MiniTable
          title={title}
          hideTitle
          columns={[t('stats.provider.col.ok'), t('stats.provider.col.failed'), t('stats.provider.col.rate')]}
          rows={data.providers.map((provider) => {
            const rate = ratio(provider.failed, provider.ok + provider.failed);
            return {
              key: provider.name,
              name: t(`stats.provider.${provider.name}` as MessageKey),
              cells: [
                { text: formatNumber(provider.ok, locale) },
                { text: formatNumber(provider.failed, locale), alert: provider.failed > 0 && (rate ?? 0) >= PROVIDER_ALERT },
                { text: rate === null ? '—' : formatPercent(rate, locale), alert: (rate ?? 0) >= PROVIDER_ALERT },
              ],
              bar: [
                { value: provider.ok, tone: TONE.ok },
                { value: provider.failed, tone: TONE.reports },
              ],
            };
          })}
        />
      </CardBody>
    </Card>
  );
}
