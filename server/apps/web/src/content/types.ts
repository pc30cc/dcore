import type { Locale } from '@app/shared';

export type Localized<T> = Readonly<Record<Locale, T>>;

export interface Question {
  question: string;
  answer: string;
}

export interface ContentSection {
  heading: string;
  /**
   * Paragraphs. `{appName}`, `{supportEmail}` and the other brand values are
   * filled at build time. One that is exactly `{operator}` or `{law}` stands
   * for what brand.json says of it (`paragraphs` in lib/i18n.ts).
   */
  body: readonly string[];
  /**
   * An optional list after the paragraphs; `ordered` for steps. An item that
   * is exactly `{processors}` stands for the brand's storage processors, one
   * item each (`listItems` in lib/i18n.ts).
   */
  list?: readonly string[];
  ordered?: boolean;
  /** Questions and answers, shown as disclosures (they open without JavaScript). */
  faq?: readonly Question[];
}

export interface PageContent {
  title: string;
  /** For <meta name="description"> and the page's lead paragraph. */
  description: string;
  sections: readonly ContentSection[];
}

export interface SitePage {
  /** A legal text says whether it is in force yet (components/LegalNotice.astro). */
  legal: boolean;
  content: Localized<PageContent>;
}
