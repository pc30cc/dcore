import type { AdminUserDetail, AdminUserDetails, Locale } from '@app/shared';
import { Bell, ListChecks, MapPin, Settings, SlidersHorizontal } from 'lucide-react';
import type { ReactNode } from 'react';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { templateName } from '@/lib/appearance';
import { rangeText } from '@/lib/content';
import { factsOf, formatDate, formatNumber, languageName, listOf, localized, regionName } from '@/lib/format';
import { useUserTab } from '@/lib/queries';
import { SectionCard } from '../SectionCard';

type Details = AdminUserDetails;
type Place = NonNullable<Details['place']['home']>;
type Answer = Details['fields']['items'][number];
type Notifications = Details['settings']['notifications'];

const sourceText: Readonly<Record<NonNullable<Place['source']>, MessageKey>> = {
  gps: 'details.place.gps',
  city: 'details.place.chosen',
  network: 'details.place.network',
};

const notificationText: Readonly<Record<keyof Notifications, MessageKey>> = {
  messages: 'details.notify.messages',
  matches: 'details.notify.matches',
  likes: 'details.notify.likes',
  calls: 'details.notify.calls',
  offers: 'details.notify.offers',
  previews: 'details.notify.previews',
};

/** A number in the panel's digits, in centimetres when that is its unit. */
function amount(value: number, unit: string | undefined, locale: Locale): string {
  return unit === 'cm' ? new Intl.NumberFormat(locale, { style: 'unit', unit: 'centimeter', unitDisplay: 'short' }).format(value) : formatNumber(value, locale);
}

/** The unit a range is written in: centimetres, or a plain number. */
function rangeUnit(unit: string | undefined): 'cm' | null {
  return unit === 'cm' ? unit : null;
}

/** An option's name in the panel's language (its number when the catalogue has no name for it). */
function optionName(option: { id: number; label: Partial<Record<string, string>> }, locale: Locale): string {
  return localized(option.label, locale, formatNumber(option.id, locale));
}

function kilometres(value: number, locale: Locale): string {
  return new Intl.NumberFormat(locale, { style: 'unit', unit: 'kilometer', unitDisplay: 'short' }).format(value);
}

/**
 * The details tab: what the person set in the app and the server stores,
 * read only (`GET /v1/admin/users/{id}/details`). The place is a city and a
 * country, never a point; answers the role may not read are counted.
 */
export function DetailsTab({ user }: { user: AdminUserDetail }) {
  const { t } = useI18n();
  const tab = useUserTab<Details>(user.id, 'details', `/v1/admin/users/${user.id}/details`);
  if (tab.isPending) return <TableSkeleton rows={6} />;
  if (tab.isError) return <LoadError error={tab.error} onRetry={() => void tab.refetch()} />;
  const details = tab.data;
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <SectionCard icon={SlidersHorizontal} title={t('details.preferences')} flush>
        <Preferences preferences={details.preferences} />
      </SectionCard>
      <SectionCard icon={MapPin} title={t('details.place')} flush>
        <PlaceRows place={details.place} />
      </SectionCard>
      <SectionCard icon={ListChecks} title={t('details.fields')} flush>
        <Fields fields={details.fields} />
      </SectionCard>
      <div className="grid content-start gap-6">
        <SectionCard icon={Settings} title={t('details.settings')} flush>
          <SettingsRows settings={details.settings} />
        </SectionCard>
        <SectionCard icon={Bell} title={t('details.notifications')} flush>
          <Rows>
            {(Object.keys(notificationText) as (keyof Notifications)[]).map((key) => (
              <Row key={key} label={t(notificationText[key])}>
                <Switch on={details.settings.notifications[key]} />
              </Row>
            ))}
          </Rows>
        </SectionCard>
      </div>
    </div>
  );
}

function Preferences({ preferences }: { preferences: Details['preferences'] }) {
  const { t, locale } = useI18n();
  if (preferences === null) return <EmptyState compact icon={SlidersHorizontal} title={t('details.noPreferences')} />;
  return (
    <Rows>
      <Row label={t('details.pref.interestedIn')}>
        {listOf(preferences.interestedIn.map((g) => t(`gender.${g}` as MessageKey)), locale)}
      </Row>
      <Row label={t('details.pref.ages')}>{rangeText(preferences.ageMin, preferences.ageMax, null, locale)}</Row>
      <Row label={t('details.pref.distance')}>{preferences.wholeCountry ? t('details.pref.wholeCountry') : kilometres(preferences.maxDistanceKm, locale)}</Row>
      <Row label={t('details.pref.verifiedOnly')}>
        <Switch on={preferences.verifiedOnly} />
      </Row>
      <Row label={t('user.field.intention')}>
        {preferences.intents.length > 0 ? listOf(preferences.intents.map((i) => t(`intention.${i}` as MessageKey)), locale) : t('details.pref.any')}
      </Row>
      <Row label={t('details.pref.activeWithin')}>
        {preferences.activeWithinDays === 0 ? t('details.pref.activeAny') : t('details.pref.activeDays', { count: preferences.activeWithinDays })}
      </Row>
      <div className="grid gap-2 py-3">
        <dt className="text-[0.8125rem] text-muted-foreground">{t('details.pref.filters')}</dt>
        <dd className="min-w-0">
          {preferences.filters.length === 0 && preferences.hiddenFilters === 0 && <span className="text-sm text-muted-foreground">{t('common.none')}</span>}
          {preferences.filters.length > 0 && (
            <ul className="grid gap-1.5 text-sm">
              {preferences.filters.map((filter) => (
                <li key={filter.key} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
                  <span dir="auto" className="text-secondary-foreground">
                    {localized(filter.label, locale, filter.key)}
                  </span>
                  <span dir="auto" className="font-medium">
                    {filter.range ? rangeText(filter.range.min, filter.range.max, rangeUnit(filter.unit), locale) : listOf((filter.options ?? []).map((option) => optionName(option, locale)), locale) || t('common.none')}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {preferences.hiddenFilters > 0 && <p className="mt-1.5 text-xs text-muted-foreground">{t('details.pref.filtersHidden', { count: preferences.hiddenFilters })}</p>}
        </dd>
      </div>
    </Rows>
  );
}

function PlaceRows({ place }: { place: Details['place'] }) {
  const { t, locale } = useI18n();
  if (place.home === null && place.travel === null) return <EmptyState compact icon={MapPin} title={t('details.place.none')} />;
  const cityName = (city: Place['city']) => (city ? localized(city, locale, t('common.none')) : t('common.none'));
  return (
    <Rows>
      {place.home && (
        <>
          <Row label={t('details.place.city')}>{cityName(place.home.city)}</Row>
          <Row label={t('users.col.country')}>{regionName(place.home.country, locale)}</Row>
          {place.home.source && <Row label={t('details.place.source')}>{t(sourceText[place.home.source])}</Row>}
        </>
      )}
      {place.travel && (
        <Row label={t('details.place.travel')}>
          {t('details.place.travelUntil', {
            city: factsOf([cityName(place.travel.city), regionName(place.travel.country, locale)], locale),
            date: formatDate(place.travel.until, locale),
          })}
        </Row>
      )}
    </Rows>
  );
}

function Fields({ fields }: { fields: Details['fields'] }) {
  const { t } = useI18n();
  return (
    <>
      {fields.items.length === 0 ? (
        <EmptyState compact icon={ListChecks} title={t('details.fields.empty')} />
      ) : (
        <Rows>
          {fields.items.map((answer) => (
            <FieldRow key={answer.id} answer={answer} />
          ))}
        </Rows>
      )}
      {fields.hidden > 0 && <p className="border-t px-5 py-3 text-xs text-muted-foreground">{t('details.fields.hidden', { count: fields.hidden })}</p>}
    </>
  );
}

function FieldRow({ answer }: { answer: Answer }) {
  const { t, locale } = useI18n();
  let value: string;
  if (answer.options !== undefined) value = listOf(answer.options.map((option) => optionName(option, locale)), locale);
  else if (answer.number !== undefined) value = amount(answer.number, answer.unit, locale);
  else if (answer.country !== undefined) value = regionName(answer.country, locale);
  else value = answer.text ?? '';
  return (
    <div className="grid gap-1.5 border-b py-3 last:border-b-0">
      <dt className="flex flex-wrap items-center gap-2 text-[0.8125rem] text-muted-foreground">
        <span dir="auto">{localized(answer.label, locale, answer.key)}</span>
        <Badge variant="outline">{answer.public ? t('details.fields.public') : t('details.fields.private')}</Badge>
        {answer.sensitive && <Badge variant="warning">{t('details.fields.sensitive')}</Badge>}
      </dt>
      <dd dir="auto" className="min-w-0 text-sm font-medium break-words whitespace-pre-wrap">
        {value || t('common.none')}
      </dd>
    </div>
  );
}

function SettingsRows({ settings }: { settings: Details['settings'] }) {
  const { t, locale } = useI18n();
  const template =
    settings.template === 'default'
      ? t('details.settings.templateDefault')
      : settings.template === 'system'
        ? t('details.settings.templateSystem')
        : t(templateName[settings.template]);
  return (
    <Rows>
      <Row label={t('user.field.locale')}>
        {languageName(settings.language, locale)}{' '}
        <span dir="ltr" className="font-mono text-xs text-muted-foreground">
          {settings.language}
        </span>
      </Row>
      <Row label={t('details.settings.distanceUnit')}>{t(settings.distanceUnit === 'mi' ? 'appConfig.countries.unit.mi' : 'appConfig.countries.unit.km')}</Row>
      <Row label={t('details.settings.template')}>{template}</Row>
      <Row label={t('status.account.snoozed')}>
        <Switch on={settings.snoozed} />
      </Row>
      <Row label={t('details.settings.modeRomance')}>
        <Switch on={settings.modeRomance} />
      </Row>
      <Row label={t('plan.flag.incognito')}>
        <Switch on={settings.incognito} />
      </Row>
      <Row label={t('details.settings.hideAge')}>
        <Switch on={settings.hideAge} />
      </Row>
      <Row label={t('details.settings.hideDistance')}>
        <Switch on={settings.hideDistance} />
      </Row>
      <Row label={t('details.settings.showOnline')}>
        <Switch on={settings.showOnline} />
      </Row>
      <Row label={t('details.settings.showBirthday')}>
        <Switch on={settings.showBirthday} />
      </Row>
      <Row label={t('details.settings.acceptCalls')}>
        <Switch on={settings.acceptCalls} />
      </Row>
      <Row label={t('details.settings.hiddenContacts')}>
        <span className={settings.hiddenContacts > 0 ? undefined : 'text-muted-foreground'}>{t('details.settings.hiddenNumbers', { count: settings.hiddenContacts })}</span>
      </Row>
    </Rows>
  );
}

function Rows({ children }: { children: ReactNode }) {
  return <dl className="grid px-5 py-2 text-sm">{children}</dl>;
}

/** One fact: its name at the start, the value at the end, a hairline between rows. */
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-4 border-b py-2 last:border-b-0">
      <dt className="shrink-0 text-[0.8125rem] text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-end font-medium break-words">{children}</dd>
    </div>
  );
}

/** A stored switch, read only: on or off in words. */
function Switch({ on }: { on: boolean }) {
  const { t } = useI18n();
  return <span className={on ? undefined : 'text-muted-foreground'}>{on ? t('details.on') : t('details.off')}</span>;
}
