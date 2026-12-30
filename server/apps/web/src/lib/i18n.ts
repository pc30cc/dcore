import { accountDeletionPagePath, interpolate, textDirection, type Brand, type Locale, type StorageProcessor } from '@app/shared';
import { operatorTexts } from '../content/operator';
import { processorTexts } from '../content/processors';
import { brand, brandConfig } from './brand';
import { periodNames } from './periods';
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
  // Numbers in the locale's own digits (Persian digits in Persian text).
  const number = (value: number): string => new Intl.NumberFormat(locale).format(value);
  return {
    appName: brand.appName,
    supportEmail: brand.legal.supportEmail,
    siteHost: brand.legalDomain,
    deleteAccountPath: accountDeletionPagePath(locale, 'request'),
    supportPath: pagePath(locale, 'support'),
    graceDays: number(settings.deletionGraceDays),
    supportClosedDays: number(settings.supportClosedDays),
    ...Object.fromEntries(periodNames.map((name) => [name, number(settings.periods[name])])),
  };
}

/** Paragraphs that stand for what brand.json says: who runs the app, and the law of the terms. */
export const bodyBlocks = ['operator', 'law'] as const;

type LegalNames = Pick<Brand['legal'], 'operator' | 'address' | 'law'>;

function operatorParagraphs(locale: Locale, legal: LegalNames): string[] {
  const texts = operatorTexts[locale];
  if (!legal.operator) return [texts.none];
  return [
    interpolate(texts.named, { appName: brand.appName, operator: legal.operator[locale] }),
    ...(legal.address ? [interpolate(texts.address, { address: legal.address[locale] })] : []),
  ];
}

/**
 * A section's paragraphs as the page shows them: `{operator}` becomes who
 * runs the app and their address, or a line saying they will be written
 * there; `{law}` becomes the brand's sentence on it, or nothing.
 */
export function paragraphs(locale: Locale, body: readonly string[], legal: LegalNames = brandConfig.legal): string[] {
  return body.flatMap((text) => {
    if (text === '{operator}') return operatorParagraphs(locale, legal);
    if (text === '{law}') return legal.law ? [legal.law[locale]] : [];
    return [text];
  });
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
