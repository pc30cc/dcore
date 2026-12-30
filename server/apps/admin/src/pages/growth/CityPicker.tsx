import { CAMPAIGN_LIMITS, type CampaignCity, type Locale } from '@app/shared';
import { MapPin, Plus, Search, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { cityLabel, cityOutside, useCitySearch, useNearbyCities, withNearby } from '@/lib/campaigns';
import { regionName } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';

/** What a city's name is told with: its province where the table knows it, else its country. */
const within = (city: CampaignCity, locale: Locale): string | null => city.region ?? (city.country ? regionName(city.country, locale) : null);

/** How long the typing must pause before the field asks the API (60 searches a minute per admin). */
const PAUSE_MS = 300;

/**
 * The home cities of an audience: the chosen ones as chips (each
 * removable), "every city" when none, and a search field under them whose
 * matches (named in the panel's language, within the chosen countries) are
 * added by a click, up to {@link CAMPAIGN_LIMITS.citiesMax}. A chip of a
 * city outside the chosen countries is marked; `names` (the campaign as last
 * read) names a chip in the panel's current language when it holds that city.
 * Once a city is added from the search, a line under the chips offers its
 * nearby places (its country's within {@link CAMPAIGN_LIMITS.nearbyKm} km);
 * only pressing it adds them, as ordinary chips, as many as fit, and the
 * line then says how many did not fit.
 */
export function CityPicker({
  id,
  label,
  value,
  countries,
  names,
  error,
  onChange,
}: {
  id: string;
  label: string;
  value: readonly CampaignCity[];
  countries: readonly string[];
  names?: readonly CampaignCity[] | undefined;
  error?: string | undefined;
  onChange: (value: CampaignCity[]) => void;
}) {
  const { t, locale } = useI18n();
  const resultsId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState('');
  const [asked, setAsked] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setAsked(typed.trim()), PAUSE_MS);
    return () => clearTimeout(timer);
  }, [typed]);
  const full = value.length >= CAMPAIGN_LIMITS.citiesMax;
  const country = countries.length === 1 ? (countries[0] ?? null) : null;
  const search = useCitySearch(asked, country, !full);
  const found = asked === '' || full ? [] : (search.data ?? []).filter((city) => !cityOutside(city, countries) && !value.some((chosen) => chosen.id === city.id));
  const shown = value.map((city) => names?.find((named) => named.id === city.id) ?? city);
  // The city last added from the search, whose nearby places are offered; how many did not fit once they were added.
  const [offerFor, setOfferFor] = useState<number | null>(null);
  const [leftOut, setLeftOut] = useState(0);
  const nearby = useNearbyCities(offerFor);
  const offered = offerFor !== null && value.some((city) => city.id === offerFor) ? withNearby(value, nearby.data ?? []) : null;
  const offeredCount = offered ? offered.added + offered.left : 0;
  const add = (city: CampaignCity) => {
    onChange([...value, city]);
    setOfferFor(city.id);
    setLeftOut(0);
    setTyped('');
    setAsked('');
    input.current?.focus();
  };
  const addNearby = () => {
    if (!offered) return;
    onChange(offered.cities);
    setOfferFor(null);
    setLeftOut(offered.left);
    if (offered.cities.length < CAMPAIGN_LIMITS.citiesMax) input.current?.focus();
  };
  const remove = (cityId: number) => {
    onChange(value.filter((city) => city.id !== cityId));
    if (cityId === offerFor) setOfferFor(null);
    setLeftOut(0);
  };
  return (
    <div className="grid gap-2" role="group" aria-labelledby={`${id}-label`}>
      <span id={`${id}-label`} className="text-sm font-medium">
        {label}
      </span>
      <div className="flex flex-wrap items-center gap-1.5">
        {shown.length === 0 ? (
          <Badge variant="secondary">
            <MapPin aria-hidden="true" />
            {t('campaign.cities.all')}
          </Badge>
        ) : (
          shown.map((city) => {
            const name = cityLabel(city, locale, t);
            const outside = cityOutside(city, countries);
            return (
              <Badge key={city.id} variant={outside ? 'destructive' : 'default'} className="gap-1 pe-1" title={within(city, locale) ?? undefined}>
                <bdi>{name}</bdi>
                {outside && <span className="sr-only">{t('campaign.cities.outside')}</span>}
                <button
                  type="button"
                  className="grid size-4 place-items-center rounded-full hover:bg-primary/15"
                  aria-label={t('campaign.cities.remove', { name })}
                  onClick={() => remove(city.id)}
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              </Badge>
            );
          })
        )}
      </div>
      <div aria-live="polite" className="empty:hidden">
        {offeredCount > 0 && (
          <Button type="button" variant="link" size="sm" className="whitespace-normal text-start" onClick={addNearby}>
            <Plus aria-hidden="true" />
            {t('campaign.cities.nearby', { count: offeredCount, km: CAMPAIGN_LIMITS.nearbyKm })}
          </Button>
        )}
        {leftOut > 0 && <p className="text-sm text-muted-foreground">{t('campaign.cities.nearbyLeft', { count: leftOut, max: CAMPAIGN_LIMITS.citiesMax })}</p>}
      </div>
      <div className="relative sm:max-w-md">
        <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input
          ref={input}
          id={`${id}-search`}
          type="search"
          dir="auto"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          placeholder={t('campaign.cities.search')}
          aria-label={t('campaign.cities.search')}
          aria-controls={resultsId}
          aria-invalid={Boolean(error)}
          autoComplete="off"
          disabled={full}
          className="h-10 ps-9"
        />
      </div>
      {full && <p className="text-sm text-muted-foreground">{t('campaign.cities.full', { max: CAMPAIGN_LIMITS.citiesMax })}</p>}
      <div id={resultsId} aria-live="polite">
        {found.length > 0 && (
          <ul className="grid max-h-60 content-start overflow-y-auto rounded-lg border sm:max-w-md" aria-label={t('campaign.cities.results')}>
            {found.map((city) => (
              <li key={city.id}>
                <button
                  type="button"
                  className="flex min-h-10 w-full items-center gap-3 px-3 text-start text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
                  aria-label={t('campaign.cities.add', { name: city.name, country: within(city, locale) ?? '' })}
                  onClick={() => add(city)}
                >
                  <Plus className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <bdi className="min-w-0 flex-1 truncate">{city.name}</bdi>
                  <span className="shrink-0 text-xs text-muted-foreground">{within(city, locale)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {asked !== '' && !full && search.isSuccess && !search.isPlaceholderData && found.length === 0 && <p className="text-sm text-muted-foreground">{t('campaign.cities.none')}</p>}
        {asked !== '' && !full && search.isError && (
          <p className="text-sm text-destructive" role="alert">
            <Worded text={(t, lang) => problemText(asApiError(search.error), t, lang)} />
          </p>
        )}
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
