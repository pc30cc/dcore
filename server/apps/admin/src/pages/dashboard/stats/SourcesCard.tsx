import { statsInstallSources } from '@app/shared';
import { Smartphone } from 'lucide-react';
import { HBars } from '@/components/charts/HBars';
import { StatsCard } from '@/components/charts/StatsCard';
import { useI18n } from '@/i18n/useI18n';
import { formatNumber } from '@/lib/format';
import { installSourceKeys } from '@/lib/installSource';
import { cardState, csvName, formatPercent, ratio, useStatsSources, type StatsRange } from '@/lib/stats';

/** The card's name in its CSV file's name. */
const CSV = 'install-sources';

/** The sign-ups of the range by the store the app was installed from (`dashboard.revenue`). */
export function SourcesCard({ range, className }: { range: StatsRange; className?: string | undefined }) {
  const { t, locale } = useI18n();
  const query = useStatsSources(range, true);
  const data = query.data;
  const all = data ? statsInstallSources.reduce((sum, source) => sum + data.total[source], 0) : 0;
  const share = (n: number) => formatPercent(ratio(n, all) ?? 0, locale);
  return (
    <StatsCard
      title={t('stats.sources.title')}
      icon={Smartphone}
      className={className}
      state={cardState(query)}
      empty={!data || all === 0}
      file={csvName(CSV, range)}
      table={
        data && {
          columns: [{ label: t('stats.col.day'), kind: 'day' }, ...statsInstallSources.map((source) => ({ label: t(installSourceKeys[source]), kind: 'count' as const }))],
          rows: data.days.map((day) => [day.day, ...statsInstallSources.map((source) => day.signups[source])]),
        }
      }
    >
      {data && (
        <HBars
          max={Math.max(0, ...statsInstallSources.map((source) => data.total[source]))}
          rows={statsInstallSources.map((source) => ({
            key: source,
            label: t(installSourceKeys[source]),
            value: data.total[source],
            text: t('stats.sources.row', { count: formatNumber(data.total[source], locale), share: share(data.total[source]) }),
          }))}
        />
      )}
    </StatsCard>
  );
}
