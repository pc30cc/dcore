import { locales, type Locale } from '../../locale.js';

/**
 * The panel's text overrides of one process: the shared rows (brand 0)
 * under the active brand's rows, per locale (`fa-IR` counts as `fa`).
 */

export interface TextRow {
  brandId: number;
  locale: string;
  key: string;
  value: string;
}

export function mergeStrings(rows: readonly TextRow[], activeBrandId: number | undefined): Map<Locale, Record<string, string>> {
  const out = new Map<Locale, Record<string, string>>(locales.map((locale) => [locale, {}]));
  // Shared rows (brand 0) first, so the active brand's rows win.
  const ordered = [...rows].sort((a, b) => (a.brandId === 0 ? 0 : 1) - (b.brandId === 0 ? 0 : 1));
  for (const row of ordered) {
    if (row.brandId !== 0 && row.brandId !== activeBrandId) continue;
    const locale = row.locale.split('-')[0] as Locale;
    const bucket = out.get(locale);
    if (bucket) bucket[row.key] = row.value;
  }
  return out;
}
