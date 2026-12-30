import type { AdminUserDetails, Locale } from '@app/shared';
import { Telescope } from 'lucide-react';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { rangeText } from '@/lib/content';
import { listOf, localized } from '@/lib/format';
import { Fact, Facts } from '../Facts';
import { SectionCard } from '../SectionCard';
import { optionName } from './answers';

type Preferences = NonNullable<AdminUserDetails['preferences']>;

function kilometres(value: number, locale: Locale): string {
  return new Intl.NumberFormat(locale, { style: 'unit', unit: 'kilometer', unitDisplay: 'short' }).format(value);
}

/**
 * Whom a person wants to see: woman or man, how old, how far, and then
 * only what narrows it further. A choice left open is not listed; what this
 * role may not read is counted.
 */
export function LooksForCard({ preferences: p }: { preferences: Preferences }) {
  const { t, locale } = useI18n();
  return (
    <SectionCard icon={Telescope} title={t('details.preferences')} flush>
      <Facts>
        <Fact label={t('details.pref.interestedIn')}>
          {listOf(
            p.interestedIn.map((g) => t(`gender.${g}` as MessageKey)),
            locale,
          )}
        </Fact>
        <Fact label={t('details.pref.ages')}>{rangeText(p.ageMin, p.ageMax, null, locale)}</Fact>
        <Fact label={t('details.pref.distance')}>{p.wholeCountry ? t('details.pref.wholeCountry') : t('details.pref.within', { distance: kilometres(p.maxDistanceKm, locale) })}</Fact>
        {p.intents.length > 0 && (
          <Fact label={t('user.field.intention')}>
            {listOf(
              p.intents.map((i) => t(`intention.${i}` as MessageKey)),
              locale,
            )}
          </Fact>
        )}
        {p.verifiedOnly && <Fact label={t('details.pref.verifiedOnly')}>{t('common.yes')}</Fact>}
        {p.activeWithinDays > 0 && <Fact label={t('details.pref.activeWithin')}>{t('details.pref.activeDays', { count: p.activeWithinDays })}</Fact>}
        {p.filters.map((filter) => (
          <Fact key={filter.key} label={<bdi>{localized(filter.label, locale, filter.key)}</bdi>}>
            <bdi>
              {filter.range
                ? rangeText(filter.range.min, filter.range.max, filter.unit === 'cm' ? filter.unit : null, locale)
                : listOf(
                    (filter.options ?? []).map((option) => optionName(option, locale)),
                    locale,
                  ) || t('common.none')}
            </bdi>
          </Fact>
        ))}
      </Facts>
      {p.hiddenFilters > 0 && <p className="border-t px-4 py-3 text-[0.8125rem] text-muted-foreground sm:px-5">{t('details.pref.filtersHidden', { count: p.hiddenFilters })}</p>}
    </SectionCard>
  );
}
