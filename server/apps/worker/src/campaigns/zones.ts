import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { isTimeZone } from '@app/shared/server';
import { z } from 'zod';

/**
 * Where a person's day is, for campaign timing: the IANA zone of their home
 * city (`data/city-zones.json.gz`, the same GeoNames ids as the API's city
 * table, built by `src/scripts/build-city-zones.ts`), else the zone most of
 * their country lives in, else UTC. Nothing about the person's device is
 * read or stored for it.
 */

export const CITY_ZONES_FILE = new URL('../../data/city-zones.json.gz', import.meta.url);

const documentSchema = z.object({
  zones: z.array(z.string()),
  countries: z.record(z.string().regex(/^[A-Z]{2}$/), z.number().int().nonnegative()),
  cities: z.array(z.number().int()),
});

export class CityZones {
  private readonly byCity = new Map<number, string>();
  private readonly byCountry = new Map<string, string>();

  constructor(document: z.infer<typeof documentSchema>) {
    const zones = document.zones.map((zone) => (isTimeZone(zone) ? zone : null));
    let id = 0;
    for (let i = 0; i + 1 < document.cities.length; i += 2) {
      id += document.cities[i]!;
      const zone = zones[document.cities[i + 1]!];
      if (zone) this.byCity.set(id, zone);
    }
    for (const [country, index] of Object.entries(document.countries)) {
      const zone = zones[index];
      if (zone) this.byCountry.set(country, zone);
    }
  }

  static load(file: URL = CITY_ZONES_FILE): CityZones {
    return new CityZones(documentSchema.parse(JSON.parse(gunzipSync(readFileSync(file)).toString('utf8'))));
  }

  get cityCount(): number {
    return this.byCity.size;
  }

  /** The zone of a home city, else of a country, else UTC. */
  zoneOf(cityId: number | null | undefined, country: string | null | undefined): string {
    return (cityId !== null && cityId !== undefined ? this.byCity.get(cityId) : undefined) ?? (country ? this.byCountry.get(country) : undefined) ?? 'UTC';
  }
}

let shared: CityZones | null = null;

/** The process's table (read once, on first use). */
export function cityZones(): CityZones {
  shared ??= CityZones.load();
  return shared;
}
