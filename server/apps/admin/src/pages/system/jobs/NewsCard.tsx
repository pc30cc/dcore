import type { AdminSystemNews } from '@app/shared';
import type { UseQueryResult } from '@tanstack/react-query';
import { BellOff, Clock, RadioTower, Send, Unplug, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { CardBody } from '@/components/ui/card';
import { useI18n } from '@/i18n/useI18n';
import { formatNumber, formatTime } from '@/lib/format';
import { ServiceTile } from './HealthCard';
import { CardQuery, SystemCard } from './parts';

/**
 * How the phones hear of their news: through Google, by asking the server
 * now and then, or over a quiet connection, each with how many phones use it
 * and how many pushes went by it today (UTC); and the phones none of these
 * reaches. Only phones signed in with notifications on are counted, and one
 * with two ways is counted under each. The count is up to ten minutes old.
 */
export function NewsCard({ query }: { query: UseQueryResult<AdminSystemNews> }) {
  const { t, locale } = useI18n();
  const counted = query.data?.phones?.at;
  return (
    <SystemCard
      title={t('jobs.news.title')}
      icon={RadioTower}
      action={counted && <span className="text-xs text-muted-foreground tabular-nums">{t('jobs.news.counted', { time: formatTime(counted, locale) })}</span>}
    >
      <CardQuery query={query} rows={2}>
        {(news) => (
          <CardBody className="grid gap-4">
            <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">{t('jobs.news.about')}</p>
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <Way icon={Send} label={t('jobs.news.google')} phones={news.phones?.token ?? null} pushes={news.pushes?.fcm ?? null} />
              <Way
                icon={Clock}
                label={t('jobs.news.checks', { minutes: news.settings.checkMinutes })}
                phones={news.phones?.checks ?? null}
                pushes={news.pushes?.checks ?? null}
                off={!news.settings.enabled}
              />
              <Way
                icon={RadioTower}
                label={t('jobs.news.live')}
                phones={news.phones?.live ?? null}
                pushes={news.pushes?.live ?? null}
                off={!news.settings.enabled || !news.settings.live}
              />
              <Way icon={BellOff} label={t('jobs.news.neither')} phones={news.phones?.neither ?? null} />
            </ul>
            {!news.settings.enabled ? (
              <Note icon={Unplug}>{t('jobs.news.off')}</Note>
            ) : (
              news.phones !== null && news.phones.both > 0 && <p className="text-xs leading-relaxed text-muted-foreground">{t('jobs.news.both', { count: formatNumber(news.phones.both, locale) })}</p>
            )}
          </CardBody>
        )}
      </CardQuery>
    </SystemCard>
  );
}

/** One way: how many phones use it, and what went by it today; a switched-off one says so. */
function Way({ icon, label, phones, pushes, off = false }: { icon: LucideIcon; label: string; phones: number | null; pushes?: number | null; off?: boolean }) {
  const { t, locale } = useI18n();
  const unknown = <span className="text-sm text-muted-foreground">{t('jobs.news.unknown')}</span>;
  return (
    <ServiceTile
      icon={icon}
      label={label}
      below={pushes !== undefined && <span className="text-xs text-muted-foreground tabular-nums">{pushes === null ? t('jobs.news.pushesUnknown') : t('jobs.news.pushes', { count: formatNumber(pushes, locale) })}</span>}
    >
      {phones === null ? unknown : <span className="text-sm font-semibold tabular-nums">{t('jobs.news.phones', { count: formatNumber(phones, locale) })}</span>}
      {off && <Badge variant="muted">{t('jobs.news.wayOff')}</Badge>}
    </ServiceTile>
  );
}

function Note({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <p className="flex items-start gap-2 text-sm leading-relaxed text-warning">
      <Icon className="mt-1 size-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}
