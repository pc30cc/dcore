import { accountDeletionPagePath, interpolate, textDirection, type Locale, type StorageProcessor } from '@app/shared';
import { processorTexts } from '../content/processors';
import { brand, brandConfig } from './brand';
import { settings } from './settings';

/** Text pages with sections (content/pages.ts). */
export const documentSlugs = ['privacy', 'terms', 'community-guidelines', 'child-safety', 'support'] as const;
export type DocumentSlug = (typeof documentSlugs)[number];

/**
 * The pages the apps open. Their header and footer carry no store or
 * download link, and they link only to each other, so neither store build
 * leads its users to the other store through them.
 */
export const appPageIds = [...documentSlugs, 'delete-account', 'delete-account/verify', 'delete-account/done'] as const;
export type AppPageId = (typeof appPageIds)[number];

/** The download page: the only one that shows stores. The apps never link it. */
export const publicPageIds = ['download'] as const;
export type PublicPageId = (typeof publicPageIds)[number];

/** The pages built in every brand locale. The home is not one of them (`homePath`). */
export type PageId = AppPageId | PublicPageId;
export const pageIds: readonly PageId[] = [...publicPageIds, ...appPageIds];

/**
 * The site's home: one English page at `/`, which every `/<locale>/` shows
 * too (canonical to `/`). It links nowhere and shows no store.
 */
export const homePath = '/';

export function localeHomePath(locale: Locale): string {
  return `/${locale}/`;
}

/** The app-facing pages every footer lists. */
export const footerPageIds = [...documentSlugs, 'delete-account'] as const satisfies readonly AppPageId[];
export type FooterPageId = (typeof footerPageIds)[number];

/** Steps of the deletion flow that make no sense on their own: not indexed, not in the sitemap. */
export const unlistedPageIds: readonly PageId[] = ['delete-account/verify', 'delete-account/done'];

export function isAppFacing(id: PageId): id is AppPageId {
  return (appPageIds as readonly string[]).includes(id);
}

export function pagePath(locale: Locale, id: PageId): string {
  return `/${locale}/${id}/`;
}

/** The values every text may use: `{appName}`, `{supportEmail}` and so on. */
export function brandValues(locale: Locale): Record<string, string> {
  return {
    appName: brand.appName,
    supportEmail: brand.legal.supportEmail,
    siteHost: brand.legalDomain,
    deleteAccountPath: accountDeletionPagePath(locale, 'request'),
    supportPath: pagePath(locale, 'support'),
    // Numbers in the locale's own digits (Persian digits in Persian text).
    graceDays: new Intl.NumberFormat(locale).format(settings.deletionGraceDays),
    supportClosedDays: new Intl.NumberFormat(locale).format(settings.supportClosedDays),
  };
}

/**
 * List items that stand for several: a list item that is exactly
 * `{processors}` becomes one item per storage processor of the brand
 * (`brand.legal.processors`), or one line saying they will be listed.
 */
export const listBlocks = ['processors'] as const;

/** One line per processor (name, country, what it holds, the encrypted note), or the line for none. */
export function processorItems(locale: Locale, processors: readonly StorageProcessor[] = brandConfig.legal.processors ?? []): string[] {
  const texts = processorTexts[locale];
  if (processors.length === 0) return [texts.none];
  return processors.map((processor) => {
    const line = interpolate(texts.line, {
      name: processor.name,
      country: processor.country[locale],
      holds: processor.holds.map((hold) => texts.holds[hold]).join(texts.and),
    });
    return processor.encrypted ? interpolate(texts.encrypted, { line }) : line;
  });
}

/** A section's list as the page shows it: `{processors}` expanded, every other item as it is. */
export function listItems(locale: Locale, items: readonly string[], processors?: readonly StorageProcessor[]): string[] {
  return items.flatMap((item) => (item === '{processors}' ? processorItems(locale, processors) : [item]));
}

export function fill(locale: Locale, template: string): string {
  return interpolate(template, brandValues(locale));
}

export function dir(locale: Locale): 'rtl' | 'ltr' {
  return textDirection(locale);
}
