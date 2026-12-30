import type { PublicBrand, StoreId } from '@app/shared';

declare global {
  /** What the build keeps of the brand (vite.config.ts): names, colours, fonts, languages, the countries it is for and which stores it is in; never a host. */
  const __BRAND__: Pick<PublicBrand, 'id' | 'appName' | 'shortName' | 'colors' | 'fonts' | 'defaultLocale' | 'locales' | 'countries'> & { stores: Partial<Record<StoreId, object>> };
  /** The panel's default language at build time (vite.config.ts: ADMIN_DEFAULT_LOCALE, else Persian); a deployment's /config.js wins. */
  const __ADMIN_DEFAULT_LOCALE__: string;

  interface ImportMetaEnv {
    /** A development server's API origin (default http://localhost:8080); a built panel reads /config.js instead. */
    readonly VITE_API_BASE_URL?: string;
  }
}

export {};
