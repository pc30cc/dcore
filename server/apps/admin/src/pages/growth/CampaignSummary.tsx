import { campaignLanguages, type AdminCampaign } from '@app/shared';
import { CalendarClock, MessageSquareText, Users } from 'lucide-react';
import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Card, CardBody, CardHead } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { localeNames } from '@/i18n/localeNames';
import { useI18n } from '@/i18n/useI18n';
import { campaignCitiesOf, campaignLocales, cityLabel, localDayText, useCampaignSettings, usePlanChoices, wallTimeText } from '@/lib/campaigns';
import { formatDateTime, formatNumber, listOf, regionName } from '@/lib/format';
import { onlyCountry } from '@/lib/market';
import { PushCard } from './PushPreview';

/** One line of a summary: the label at the start, the value at the end. */
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b py-2.5 text-sm last:border-b-0">
      <dt className="shrink-0 text-secondary-foreground">{label}</dt>
      <dd className="min-w-0 text-end font-medium break-words">{children}</dd>
    </div>
  );
}

/**
 * A campaign that no longer changes here (scheduled, sending, ended, or a
 * draft seen without the right to edit it), read as it was saved: its
 * pushes per language, where they open, who gets them and when.
 */
export function CampaignSummary({ campaign }: { campaign: AdminCampaign }) {
  const { t, locale } = useI18n();
  const { audience, timing } = campaign;
  const plans = usePlanChoices([...audience.plans, ...(campaign.link.plan ? [campaign.link.plan] : [])], locale, useCampaignSettings().data?.plans);
  const cities = campaignCitiesOf(campaign);
  const written = campaignLanguages(campaign.message);
  const languages = campaignLocales.filter((code) => written.includes(code));
  const n = (value: number) => formatNumber(value, locale);
  const { min, max } = audience.inactiveDays;
  const inactive =
    min !== null && max !== null
      ? t('campaign.inactive.between', { min: n(min), max: n(max) })
      : min !== null
        ? t('campaign.inactive.atLeast', { min: n(min) })
        : max !== null
          ? t('campaign.inactive.atMost', { max: n(max) })
          : t('campaign.inactive.any');
  return (
    <>
      <Card className="gap-0 py-0" data-slot="campaign-summary">
        <CardHead icon={MessageSquareText} tone="violet" title={t('campaign.section.message')} />
        <CardBody className="grid gap-4">
          {languages.length === 0 ? (
            <EmptyState icon={MessageSquareText} title={t('campaign.noMessage')} compact />
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              {languages.map((code) => {
                const text = campaign.message[code];
                return (
                  <div key={code} className="grid content-start gap-2">
                    <span className="text-xs font-medium text-muted-foreground">{localeNames[code]}</span>
                    <PushCard language={code} title={text?.title ?? ''} body={text?.body ?? ''} />
                  </div>
                );
              })}
            </div>
          )}
          <dl>
            <Row label={t('campaign.link')}>
              {t(`campaignLink.${campaign.link.to}`)}
              {campaign.link.plan && <span className="text-muted-foreground"> · {plans.name(campaign.link.plan)}</span>}
            </Row>
          </dl>
        </CardBody>
      </Card>
      <Card className="gap-0 py-0">
        <CardHead icon={Users} tone="blue" title={t('campaign.section.audience')} />
        <CardBody>
          <dl>
            <Row label={t('campaign.store')}>{t(`store.${audience.store}`)}</Row>
            {onlyCountry === null && (
              <Row label={t('campaign.countries')}>{audience.countries.length === 0 ? t('campaign.countries.all') : listOf(audience.countries.map((code) => regionName(code, locale)), locale)}</Row>
            )}
            <Row label={t('campaign.cities')}>{cities.length === 0 ? t('campaign.cities.all') : listOf(cities.map((city) => cityLabel(city, locale, t)), locale)}</Row>
            <Row label={t('campaign.genders')}>{audience.genders.length === 0 ? t('campaign.any') : listOf(audience.genders.map((g) => t(`gender.${g}`)), locale)}</Row>
            <Row label={t('campaign.plans')}>{audience.plans.length === 0 ? t('campaign.any') : listOf(audience.plans.map(plans.name), locale)}</Row>
            <Row label={t('campaign.inactive')}>{inactive}</Row>
          </dl>
        </CardBody>
      </Card>
      <Card className="gap-0 py-0">
        <CardHead icon={CalendarClock} tone="amber" title={t('campaign.section.timing')} />
        <CardBody>
          <dl>
            <Row label={t('campaign.whenRow')}>
              {timing.mode === 'now' ? (
                t('campaignSendMode.now')
              ) : timing.mode === 'at' ? (
                formatDateTime(timing.at, locale)
              ) : (
                <span className="inline-flex flex-wrap items-center justify-end gap-2">
                  {t('campaign.when.localValue', { date: localDayText(timing.date, locale), time: wallTimeText(timing.time, locale) })}
                  <Badge variant="muted">{t('campaignSendMode.local')}</Badge>
                </span>
              )}
            </Row>
            <Row label={t('campaign.dailyCap')}>{n(campaign.dailyCap)}</Row>
            <Row label={t('campaign.ttl')}>{n(campaign.ttlHours)}</Row>
          </dl>
        </CardBody>
      </Card>
    </>
  );
}
