import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { messages } from '../src/i18n/messages';

/**
 * An app for one country never asks which country, and never names it: its
 * people live in a city, its cities in a province. So whatever says «کشور»
 * or writes a country's name asks the market first (`lib/market.ts`), or is
 * drawn only by a page that asked.
 */

const SRC = resolve(import.meta.dirname, '../src');

/** Drawn only by pages that ask the market themselves. */
const BEHIND: Readonly<Record<string, readonly string[]>> = {
  'lib/appConfigForm.ts': ['pages/app/ConfigCards.tsx'],
  'lib/campaigns.ts': ['pages/growth/CampaignPage.tsx'],
  'lib/problemText.ts': ['pages/growth/CampaignPage.tsx'],
  'pages/growth/CityPicker.tsx': ['pages/growth/CampaignPage.tsx'],
  'pages/growth/CountryPicker.tsx': ['pages/growth/CampaignPage.tsx', 'pages/growth/FlagDialog.tsx'],
  'pages/dashboard/stats/PlacesMap.tsx': ['pages/dashboard/stats/PlacesCard.tsx'],
};

const files = (readdirSync(SRC, { recursive: true, withFileTypes: true }) as unknown as { name: string; parentPath: string; isFile(): boolean }[])
  .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
  .map((entry) => relative(SRC, join(entry.parentPath, entry.name)))
  .filter((file) => !file.startsWith('i18n/'));
const sources = new Map(files.map((file) => [file, readFileSync(join(SRC, file), 'utf8')]));
const asks = (file: string) => /\b(?:onlyCountry|homePrefix|inIran)\b/.test(sources.get(file)!);

/** The files that may show a country where there is only one. */
const loose = (shows: (source: string) => boolean) => files.filter((file) => shows(sources.get(file)!) && !asks(file) && !(file in BEHIND));

describe('an app for one country', () => {
  it('says «کشور» only where the market was asked', () => {
    const said = Object.entries(messages.fa)
      .filter(([, text]) => text.includes('کشور'))
      .map(([key]) => key);
    expect(said.length).toBeGreaterThan(0);
    expect(said.flatMap((key) => loose((source) => source.includes(`'${key}'`)).map((file) => `${key} in ${file}`))).toEqual([]);
  });

  it('names a country only where the market was asked', () => {
    expect(loose((source) => /\bregionName\(/.test(source) && !source.includes('export function regionName('))).toEqual([]);
  });

  it('knows the pages behind which the rest stands', () => {
    for (const [file, pages] of Object.entries(BEHIND)) {
      expect(sources.has(file), file).toBe(true);
      for (const page of pages) expect(asks(page), page).toBe(true);
    }
  });
});
