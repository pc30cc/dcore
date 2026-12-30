import type { AdminSystemHealth } from '@app/shared';
import type { UseQueryResult } from '@tanstack/react-query';
import { Activity, ChevronDown, Cpu, Database, HeartPulse, ImagePlay, Layers, MemoryStick, Server, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { CardBody } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { IconChip } from '@/components/ui/icon-chip';
import { useI18n } from '@/i18n/useI18n';
import { formatDateTime, formatNumber, formatTime, joinFacts, unbreakable } from '@/lib/format';
import { behind, formatBytes, formatLatency, formatShare, memoryTone, queueLabel } from '@/lib/system';
import { cn } from '@/lib/utils';
import { CardQuery, Code, SystemCard, TONE_TEXT } from './parts';

type Health = AdminSystemHealth;
type Valkey = Health['valkey'][number];

/**
 * The database and both Valkey instances (up or down, how fast, Valkey's
 * memory), the job runner's beat, the day's GIF searches sent to the
 * provider against their cap, and the processes heard from in the last
 * 90 seconds: the background workers and the servers, each with the
 * settings version it has loaded (behind the current one in amber).
 */
export function HealthCard({ query }: { query: UseQueryResult<Health> }) {
  const { t } = useI18n();
  return (
    <SystemCard title={t('jobs.health.title')} icon={Activity}>
      <CardQuery query={query} rows={4}>
        {(health) => (
          <CardBody className="grid gap-6">
            <Services health={health} />
            <div className="grid gap-6 lg:grid-cols-2">
              <Workers health={health} />
              <Servers health={health} />
            </div>
          </CardBody>
        )}
      </CardQuery>
    </SystemCard>
  );
}

function Up({ up, latencyMs }: { up: boolean; latencyMs?: number }) {
  const { t, locale } = useI18n();
  return (
    <>
      <Badge variant={up ? 'success' : 'destructive'} dot>
        {t(up ? 'jobs.health.up' : 'jobs.health.down')}
      </Badge>
      {up && latencyMs !== undefined && <span className="text-xs text-muted-foreground tabular-nums">{formatLatency(latencyMs, locale, t)}</span>}
    </>
  );
}

const BAR: Readonly<Record<ReturnType<typeof memoryTone>, string>> = { green: 'bg-success-dot', amber: 'bg-warning-dot', red: 'bg-destructive-dot' };

function Memory({ valkey }: { valkey: Valkey }) {
  const { t, locale } = useI18n();
  if (valkey.usedBytes === null) return null;
  if (valkey.maxBytes === null) {
    return <p className="text-xs text-muted-foreground">{joinFacts([formatBytes(valkey.usedBytes, locale), t('jobs.health.noLimit')], locale)}</p>;
  }
  const share = Math.min(1, valkey.usedBytes / valkey.maxBytes);
  const tone = memoryTone(valkey.usedBytes, valkey.maxBytes);
  const percent = formatShare(share, locale, t);
  return (
    <div className="grid gap-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-xs">
        <span className="text-muted-foreground">{t('jobs.health.memory', { used: formatBytes(valkey.usedBytes, locale), max: formatBytes(valkey.maxBytes, locale) })}</span>
        <span className={cn('tabular-nums', tone === 'green' ? 'font-medium text-muted-foreground' : TONE_TEXT[tone])}>{percent}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-accent" aria-hidden="true">
        <div className={cn('h-full rounded-full', BAR[tone])} style={{ width: `${Math.max(2, share * 100)}%` }} />
      </div>
    </div>
  );
}

/** One of the services the panel and the workers stand on: its chip and name, its state, and what more it says. */
export function ServiceTile({ icon, label, children, below, className }: { icon: LucideIcon; label: string; children: ReactNode; below?: ReactNode; className?: string }) {
  return (
    <li className={cn('grid min-w-0 content-start gap-3 rounded-xl border bg-muted/40 p-3.5', className)}>
      <span className="flex min-w-0 items-center gap-2.5">
        <IconChip icon={icon} />
        <span className="min-w-0 text-sm font-semibold">{label}</span>
      </span>
      <span className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1">{children}</span>
      {below}
    </li>
  );
}

function Services({ health }: { health: Health }) {
  const { t, locale } = useI18n();
  const valkey = (name: Valkey['name']) => health.valkey.find((v) => v.name === name);
  const core = valkey('core');
  const cache = valkey('cache');
  return (
    <ul className={cn('grid gap-3 sm:grid-cols-2', health.gif ? 'xl:grid-cols-5' : 'xl:grid-cols-4')}>
      <ServiceTile icon={Database} label={t('jobs.health.database')}>
        <Up up={health.database.status === 'up'} latencyMs={health.database.latencyMs} />
      </ServiceTile>
      {core && (
        <ServiceTile icon={MemoryStick} label={t('jobs.health.core')} below={core.status === 'up' && <Memory valkey={core} />}>
          <Up up={core.status === 'up'} latencyMs={core.latencyMs} />
        </ServiceTile>
      )}
      {cache && (
        <ServiceTile icon={Layers} label={t('jobs.health.cache')} below={cache.status === 'up' && !cache.sharedWithCore && <Memory valkey={cache} />}>
          {cache.sharedWithCore ? <span className="text-sm text-muted-foreground">{t('jobs.health.shared')}</span> : <Up up={cache.status === 'up'} latencyMs={cache.latencyMs} />}
        </ServiceTile>
      )}
      <ServiceTile icon={HeartPulse} label={t('jobs.health.runner')}>
        {health.heartbeat ? (
          <Badge variant="success" dot>
            {t('jobs.health.beat', { time: formatTime(health.heartbeat.at, locale) })}
          </Badge>
        ) : (
          <Badge variant="destructive" dot>
            {t('jobs.health.noBeat')}
          </Badge>
        )}
      </ServiceTile>
      {health.gif && <GifTile gif={health.gif} />}
    </ul>
  );
}

/** The day's (UTC) GIF searches sent to the provider and the cap past which only kept answers are served. */
function GifTile({ gif }: { gif: NonNullable<Health['gif']> }) {
  const { t, locale } = useI18n();
  const capped = gif.calls !== null && gif.calls >= gif.cap;
  const share = gif.calls === null ? null : gif.cap === 0 ? 1 : Math.min(1, gif.calls / gif.cap);
  return (
    <ServiceTile
      icon={ImagePlay}
      label={t('jobs.health.gif')}
      className="sm:col-span-2 xl:col-span-1"
      below={
        share !== null && (
          <div className="h-1.5 overflow-hidden rounded-full bg-accent" aria-hidden="true">
            <div className={cn('h-full rounded-full', capped ? BAR.red : BAR.green)} style={{ width: `${Math.max(2, share * 100)}%` }} />
          </div>
        )
      }
    >
      {gif.calls === null ? (
        <span className="text-sm text-muted-foreground">{t('jobs.health.gif.unknown')}</span>
      ) : (
        <span className="text-sm tabular-nums">{t('jobs.health.gif.count', { calls: formatNumber(gif.calls, locale), cap: formatNumber(gif.cap, locale) })}</span>
      )}
      {!gif.enabled ? (
        <Badge variant="muted">{t('jobs.health.gif.off')}</Badge>
      ) : (
        capped && (
          <Badge variant="warning" dot>
            {t('jobs.health.gif.capped')}
          </Badge>
        )
      )}
    </ServiceTile>
  );
}

/** A process's seen and start times and its settings version. */
function ProcessFacts({ at, startedAt, cfgVersion, current }: { at: string; startedAt: string; cfgVersion: number | null; current: number | null }) {
  const { t, locale } = useI18n();
  return (
    <>
      <span className="text-xs text-muted-foreground">
        {joinFacts([t('jobs.health.seen', { time: unbreakable(formatTime(at, locale)) }), t('jobs.health.since', { time: unbreakable(formatDateTime(startedAt, locale)) })], locale)}
      </span>
      {cfgVersion !== null && (
        <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {t('jobs.health.settings', { version: cfgVersion })}
          {behind(cfgVersion, current) && (
            <Badge variant="warning" dot>
              {t('jobs.health.behind')}
            </Badge>
          )}
        </span>
      )}
    </>
  );
}

function ProcessList({ title, count, empty, children }: { title: string; count: number; empty: string; children: ReactNode }) {
  const { locale } = useI18n();
  return (
    <div className="grid min-w-0 content-start gap-2.5">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        {title}
        <Badge variant="muted" className="min-w-6 tabular-nums">
          {formatNumber(count, locale)}
        </Badge>
      </h3>
      {count === 0 ? (
        <div className="rounded-xl border border-dashed px-3.5 py-3">
          <Badge variant="destructive" dot>
            {empty}
          </Badge>
        </div>
      ) : (
        <ul className="grid divide-y rounded-xl border">{children}</ul>
      )}
    </div>
  );
}

/** A process heard from: its chip, its name and marks, then its facts. */
function ProcessRow({ icon, name, marks, children }: { icon: LucideIcon; name: string; marks?: ReactNode; children: ReactNode }) {
  return (
    <li className="flex min-w-0 items-start gap-3 px-3.5 py-3">
      <IconChip icon={icon} size="sm" className="mt-0.5" />
      <span className="grid min-w-0 flex-1 gap-1">
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <Code className="text-sm font-medium">{name}</Code>
          {marks}
        </span>
        {children}
      </span>
    </li>
  );
}

function Workers({ health }: { health: Health }) {
  const { t } = useI18n();
  return (
    <ProcessList title={t('jobs.health.workers')} count={health.workers.length} empty={t('jobs.health.workers.none')}>
      {health.workers.map((worker) => (
        <ProcessRow key={worker.name} icon={Cpu} name={worker.name} marks={worker.maint && <Badge variant="secondary">{t('dashboard.queue.maint')}</Badge>}>
          <ProcessFacts at={worker.at} startedAt={worker.startedAt} cfgVersion={worker.cfgVersion} current={health.config.version} />
          {worker.queues.length > 0 && (
            <details className="group text-xs text-muted-foreground">
              <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-sm font-medium select-none hover:text-foreground [&::-webkit-details-marker]:hidden">
                <ChevronDown className="size-3.5 transition-transform group-open:rotate-180" aria-hidden="true" />
                {t('jobs.health.queues', { count: worker.queues.length })}
              </summary>
              <ul className="mt-2 flex flex-wrap gap-1.5">
                {worker.queues.map((queue) => (
                  <li key={queue}>
                    <Badge variant="outline">{queueLabel(queue, t).name}</Badge>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </ProcessRow>
      ))}
    </ProcessList>
  );
}

function Servers({ health }: { health: Health }) {
  const { t } = useI18n();
  return (
    <ProcessList title={t('jobs.health.servers')} count={health.apis.length} empty={t('jobs.health.servers.none')}>
      {health.apis.map((api) => (
        <ProcessRow key={api.name} icon={Server} name={api.name} marks={api.self && <Badge variant="info">{t('jobs.health.self')}</Badge>}>
          <ProcessFacts at={api.at} startedAt={api.startedAt} cfgVersion={api.cfgVersion} current={health.config.version} />
          {api.rolesFailing && (
            <span>
              <Badge variant="destructive" dot>
                {t('jobs.health.rolesFailing')}
              </Badge>
            </span>
          )}
        </ProcessRow>
      ))}
    </ProcessList>
  );
}
