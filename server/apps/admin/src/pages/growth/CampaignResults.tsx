import type { CampaignResults as Results } from '@app/shared';
import { BarChart3, Eye, RotateCcw, Send, Users } from 'lucide-react';
import { StatTile } from '@/components/charts/StatsCard';
import { Badge } from '@/components/ui/badge';
import { Card, CardBody, CardHead } from '@/components/ui/card';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { percentOf } from '@/lib/campaigns';
import { formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';

/** Each figure's tone: people violet, pushes blue, opens pink, comebacks green. */
const TONE = { people: 'violet', sent: 'blue', opened: 'pink', returned: 'green' } as const;

/** Why people of the audience got nothing, in the order the send meets them. */
const NOT_SENT: readonly (readonly [keyof Results, MessageKey])[] = [
  ['noDevice', 'campaign.result.noDevice'],
  ['noText', 'campaign.result.noText'],
  ['capped', 'campaign.result.capped'],
  ['skipped', 'campaign.result.skipped'],
  ['late', 'campaign.result.late'],
  ['failed', 'campaign.result.failed'],
];

/**
 * A campaign's figures (no person is named): the audience when it
 * started, who got it, who opened the app from it, who came back within 3
 * days (an estimate from a sample, measured from the first day after); and
 * why the others got nothing. "Counting" until the figures are kept for
 * good (three days after the end).
 */
export function CampaignResults({ results }: { results: Results }) {
  const { t, locale } = useI18n();
  const n = (value: number) => formatNumber(value, locale);
  const opened = percentOf(results.opened, results.sent, locale);
  const returned = results.returned === null ? null : percentOf(results.returned, results.tracked, locale);
  return (
    <Card className="gap-0 py-0" data-slot="campaign-results">
      <CardHead
        icon={BarChart3}
        tone="violet"
        title={t('campaign.section.results')}
        actions={
          results.final ? (
            <Badge variant="success" dot>
              {t('campaign.result.final')}
            </Badge>
          ) : (
            <Badge variant="info" dot>
              {t('campaign.result.counting')}
            </Badge>
          )
        }
      />
      {/* Columns follow the card's width, not the viewport's: beside the page's aside on a laptop the card is as narrow as on a phone. */}
      <CardBody className="@container grid gap-5">
        {/* A figure stays on one line (a digit alone on a second line reads as another number): two a row only once each has room for nine digits. */}
        <div data-slot="campaign-figures" className="grid grid-cols-1 gap-3 @lg:grid-cols-2 [&_[data-slot=tile-value]]:whitespace-nowrap">
          <StatTile icon={Users} accent={TONE.people} label={t('campaign.result.targeted')} value={n(results.targeted)} />
          <StatTile icon={Send} accent={TONE.sent} label={t('campaign.result.sent')} value={n(results.sent)} />
          <StatTile icon={Eye} accent={TONE.opened} label={t('campaign.result.opened')} value={n(results.opened)} sub={opened ? t('campaign.result.ofSent', { percent: opened }) : undefined} />
          <StatTile
            icon={RotateCcw}
            accent={TONE.returned}
            label={t('campaign.result.returned')}
            value={results.returned === null ? null : n(results.returned)}
            sub={results.returned === null ? t('campaign.result.notMeasured') : returned ? t('campaign.result.ofTracked', { percent: returned }) : undefined}
          />
        </div>
        <div className="grid gap-2">
          <h3 className="text-[0.8125rem] font-semibold text-secondary-foreground">{t('campaign.result.notSent')}</h3>
          <dl data-slot="campaign-not-sent" className="grid grid-cols-1 gap-x-6 @lg:grid-cols-2 @2xl:grid-cols-3">
            {NOT_SENT.map(([field, label]) => {
              const value = results[field] as number;
              return (
                <div key={field} className="flex items-baseline justify-between gap-3 border-b py-2 text-sm">
                  <dt className="min-w-0 text-secondary-foreground">{t(label)}</dt>
                  <dd className={cn('shrink-0 tabular-nums', value === 0 ? 'text-muted-foreground' : 'font-medium')}>{n(value)}</dd>
                </div>
              );
            })}
          </dl>
        </div>
      </CardBody>
    </Card>
  );
}
