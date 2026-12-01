/**
 * Builds the worker's table of time zones (`data/city-zones.json.gz`): the
 * IANA zone of every city of the API's bundled city table
 * (`apps/api/data/cities.json.gz`, the same GeoNames ids), and for each
 * country the zone most of its people live in (by the population of its
 * cities in the GeoNames dumps). Campaigns send at a person's local time
 * from their home city's zone, else their country's, else UTC.
 *
 *   pnpm --filter @app/worker exec tsx src/scripts/build-city-zones.ts \
 *     --dir /path/to/geonames-dumps [--cities ../api/data/cities.json.gz] [--out data/city-zones.json.gz]
 *
 * Reads `cities15000.txt` and `cities5000.txt` (GeoNames, CC BY 4.0; column
 * 18 is the zone). The output is `{ source, built, zones, countries, cities }`:
 * `zones` the zone names, `countries` `{ "<ISO>": <zone index> }`, `cities`
 * a flat list of pairs `[id - previous id, zone index]` in id order.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

interface Args {
  dir: string;
  cities: string;
  out: string;
}

function parseArgs(argv: string[]): Args {
  const here = path.dirname(new URL(import.meta.url).pathname);
  const args: Args = {
    dir: '',
    cities: path.resolve(here, '../../../api/data/cities.json.gz'),
    out: path.resolve(here, '../../data/city-zones.json.gz'),
  };
  for (let i = 0; i < argv.length; i += 2) {
    const value = argv[i + 1] ?? '';
    if (argv[i] === '--dir') args.dir = value;
    else if (argv[i] === '--cities') args.cities = path.resolve(value);
    else if (argv[i] === '--out') args.out = path.resolve(value);
  }
  if (!args.dir) throw new Error('--dir <folder with the GeoNames dumps> is required');
  return args;
}

function zoneKnown(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const zoneOfId = new Map<number, string>();
  const people = new Map<string, Map<string, number>>();
  for (const file of ['cities15000.txt', 'cities5000.txt']) {
    for (const line of readFileSync(path.join(args.dir, file), 'utf8').split('\n')) {
      if (!line) continue;
      const c = line.split('\t');
      const id = Number(c[0]);
      const country = c[8] ?? '';
      const zone = c[17] ?? '';
      if (!id || !/^[A-Z]{2}$/.test(country) || !zone || !zoneKnown(zone)) continue;
      if (zoneOfId.has(id)) continue;
      zoneOfId.set(id, zone);
      const byZone = people.get(country) ?? new Map<string, number>();
      byZone.set(zone, (byZone.get(zone) ?? 0) + (Number(c[14]) || 0));
      people.set(country, byZone);
    }
  }
  const table = JSON.parse(gunzipSync(readFileSync(args.cities)).toString('utf8')) as { rows: [number, ...unknown[]][] };
  const ids = table.rows.map((row) => row[0]).sort((a, b) => a - b);
  const zones: string[] = [];
  const indexOf = new Map<string, number>();
  const index = (zone: string): number => {
    let i = indexOf.get(zone);
    if (i === undefined) {
      i = zones.length;
      zones.push(zone);
      indexOf.set(zone, i);
    }
    return i;
  };
  const countries: Record<string, number> = {};
  for (const country of [...people.keys()].sort()) {
    const best = [...people.get(country)!.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]!;
    countries[country] = index(best[0]);
  }
  const cities: number[] = [];
  let previous = 0;
  let missing = 0;
  for (const id of ids) {
    const zone = zoneOfId.get(id);
    if (!zone) {
      missing += 1;
      continue;
    }
    cities.push(id - previous, index(zone));
    previous = id;
  }
  const document = { source: 'GeoNames (geonames.org), CC BY 4.0', built: new Date().toISOString().slice(0, 10), zones, countries, cities };
  writeFileSync(args.out, gzipSync(Buffer.from(JSON.stringify(document)), { level: 9 }));
  process.stdout.write(`${cities.length / 2} cities (${missing} without a zone), ${Object.keys(countries).length} countries, ${zones.length} zones written to ${args.out}\n`);
}

main();
