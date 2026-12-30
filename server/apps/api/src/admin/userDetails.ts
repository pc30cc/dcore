import type { AdminUserDetailsRow } from '@app/db';
import { distanceUnitOf, locales, locationSource, wireTime, type AdminUserDetails } from '@app/shared';
import { placeNameOf } from '@app/shared/server';
import type { ConfigSnapshot, FieldDefinition } from '../services/cfg.js';
import type { CityIndex } from '../services/cities.js';
import { notificationsOf, preferencesOf, settingsOf } from '../services/me.js';

/**
 * The user page's details tab from its row (`adminUserDetails`): the
 * catalogue's labels in every language they have (the panel shows its
 * own), city names from the in-memory index. Nothing here reads or returns
 * a point, a cell or a city id.
 */

type Labels = AdminUserDetails['fields']['items'][number]['label'];
type OptionLabel = NonNullable<AdminUserDetails['fields']['items'][number]['options']>[number];

export interface UserDetailsContext {
  cfg: ConfigSnapshot;
  cities: CityIndex;
  /** The caller holds moderation.read: private answers and the answers of sensitive fields are shown. */
  hiddenShown: boolean;
  now: number;
}

function labelsOf(i18n: Record<string, unknown>): Labels {
  const out: Labels = {};
  for (const locale of ['fa', 'en', 'tr'] as const) {
    const value = i18n[locale];
    if (typeof value === 'string' && value.length > 0) out[locale] = value;
  }
  return out;
}

/** The options of a field the ids name, in the order given; an id the catalogue lacks is left out. */
function optionsOf(def: FieldDefinition, ids: readonly number[]): OptionLabel[] {
  const out: OptionLabel[] = [];
  for (const optionId of ids) {
    const option = def.options.find((o) => o.id === optionId);
    if (option) out.push({ id: optionId, label: labelsOf(option.i18n) });
  }
  return out;
}

/** A city's names in the panel's languages; null for none, or one the city list lacks. */
export function cityLabelsOf(cities: CityIndex, cityId: number | null | undefined): Labels | null {
  const city = cityId === undefined || cityId === null ? undefined : cities.get(cityId);
  if (!city) return null;
  const out: Labels = {};
  if (city.fa) out.fa = city.fa;
  if (city.en || city.name) out.en = city.en || city.name;
  if (city.tr) out.tr = city.tr;
  return out;
}

/** A place answer's province or city in the panel's languages; null for none, and for one the table no longer holds. */
function placeOf(code: string | undefined): Labels | null {
  if (code === undefined || placeNameOf(code, 'en') === null) return null;
  return Object.fromEntries(locales.map((locale) => [locale, placeNameOf(code, locale)!]));
}

type Filters = NonNullable<AdminUserDetails['preferences']>['filters'];

/** A filter on a private or sensitive field is left out (and counted) without moderation.read, like the person's own answer to it. */
function filtersOf(filters: Readonly<Record<string, readonly number[]>>, ctx: UserDetailsContext): { filters: Filters; hiddenFilters: number } {
  const out: Filters = [];
  let hiddenFilters = 0;
  for (const [key, values] of Object.entries(filters)) {
    const def = ctx.cfg.fieldsByKey.get(key);
    if (!def) {
      out.push({ key, label: {} });
      continue;
    }
    if ((!def.public || def.sensitive) && !ctx.hiddenShown) {
      hiddenFilters += 1;
      continue;
    }
    const label = labelsOf(def.i18n);
    if (def.kind === 'number') {
      const [min, max] = values;
      out.push({ key, label, ...(min !== undefined && max !== undefined ? { range: { min, max } } : {}), ...(def.unit ? { unit: def.unit } : {}) });
    } else {
      out.push({ key, label, options: optionsOf(def, values) });
    }
  }
  return { filters: out, hiddenFilters };
}

function fieldsOf(rows: AdminUserDetailsRow['fields'], ctx: UserDetailsContext): AdminUserDetails['fields'] {
  const items: AdminUserDetails['fields']['items'] = [];
  let hidden = 0;
  const known = rows
    .map((row) => ({ row, def: ctx.cfg.fieldsById.get(row.fieldId) }))
    .filter((x): x is { row: (typeof rows)[number]; def: FieldDefinition } => x.def !== undefined)
    .sort((a, b) => a.def.sort - b.def.sort || a.def.id - b.def.id);
  for (const { row, def } of known) {
    // Answers still being deleted (people without the sensitive-fields consent) are shown to nobody, as on cards.
    if (def.purge) continue;
    if ((!def.public || def.sensitive) && !ctx.hiddenShown) {
      hidden += 1;
      continue;
    }
    const base = { id: def.id, key: def.key, label: labelsOf(def.i18n), kind: def.kind, public: def.public, sensitive: def.sensitive };
    switch (def.kind) {
      case 'single':
        items.push({ ...base, options: optionsOf(def, row.option === undefined ? [] : [row.option]) });
        break;
      case 'multi':
        items.push({ ...base, options: optionsOf(def, row.options ?? []) });
        break;
      case 'number':
        items.push({ ...base, ...(row.number !== undefined ? { number: row.number } : {}), ...(def.unit ? { unit: def.unit } : {}) });
        break;
      case 'country':
        items.push({ ...base, ...(row.text !== undefined ? { country: row.text } : {}) });
        break;
      case 'place': {
        const place = placeOf(row.text);
        items.push({ ...base, ...(place ? { place } : {}) });
        break;
      }
      case 'text':
        items.push({ ...base, ...(row.text !== undefined ? { text: row.text } : {}) });
        break;
    }
  }
  return { items, hidden };
}

export function userDetailsOf(row: AdminUserDetailsRow, ctx: UserDetailsContext): AdminUserDetails {
  const prefs = preferencesOf(row, ctx.cfg);
  const loc = row.location;
  const travel = loc?.travel && loc.travel.untilMs > ctx.now ? loc.travel : undefined;
  return {
    preferences: prefs ? { ...prefs, ...filtersOf(prefs.filters, ctx) } : null,
    place: {
      home: loc ? { city: cityLabelsOf(ctx.cities, loc.cityId), country: loc.country, source: locationSource.nameOrUndefined(loc.source) ?? null } : null,
      travel: travel ? { city: cityLabelsOf(ctx.cities, travel.cityId), country: travel.country, until: wireTime(travel.untilMs) } : null,
    },
    fields: fieldsOf(row.fields, ctx),
    settings: {
      ...settingsOf(row),
      notifications: notificationsOf(row.notifyFlags),
      language: row.locale,
      distanceUnit: distanceUnitOf(ctx.cfg.app['signup.countries'], loc?.country ?? row.country),
      hiddenContacts: row.hiddenContacts,
    },
  };
}
