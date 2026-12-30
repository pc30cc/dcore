import type { Locale } from '../../locale.js';
import { placeRefOf, provinceOf } from '../../places.js';
import { IRAN_CITIES, type IranCityRow } from './iran.js';

let byId: ReadonlyMap<number, IranCityRow> | undefined;

/** A city of Iran by its id; undefined for one the table does not hold. */
export function iranCityOf(id: number): IranCityRow | undefined {
  byId ??= new Map(IRAN_CITIES.map((row) => [row[0], row]));
  return byId.get(id);
}

/** What a place answer's code (`p:4`, `c:112931`) is called in `locale`; null for one the tables do not hold. */
export function placeNameOf(code: string, locale: Locale): string | null {
  const place = placeRefOf(code);
  if (place === null) return null;
  if (place.kind === 'province') return provinceOf(place.id)?.[locale] ?? null;
  const city = iranCityOf(place.id);
  if (city === undefined) return null;
  return locale === 'fa' ? city[2] : city[3];
}
