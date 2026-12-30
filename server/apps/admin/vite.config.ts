import { readFileSync } from 'node:fs';
import path from 'node:path';
import { findBrandsDir, loadBrand } from '@app/config';
import { toPublicBrand } from '@app/shared';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig, type Plugin } from 'vite';
import { brandIndexHtml, fontLicenceName, indexHtmlFor, panelLocaleOf, withFontPreload, withMessagesPreload } from './src/i18n/indexHtml';
import { gradientVars, panelColors, persianFamilies } from './src/lib/brandStyle';

/**
 * The brand is read at build time (BRAND=<id>, default the neutral template)
 * and only its names, colours, fonts, languages and the stores it is in reach
 * the bundle; none is written in the code. No host is part of the build: the panel reads its API
 * address at run time from /config.js, which the container writes when it
 * starts (src/lib/runtimeConfig.ts).
 */
const loadedBrand = loadBrand({ brandsDir: findBrandsDir(import.meta.dirname) });
const publicBrand = toPublicBrand(loadedBrand);
const colors = panelColors(loadedBrand.colors);
const brand = {
  id: publicBrand.id,
  appName: publicBrand.appName,
  shortName: publicBrand.shortName,
  colors: { ...publicBrand.colors, brand: colors.brand },
  fonts: publicBrand.fonts,
  defaultLocale: publicBrand.defaultLocale,
  locales: publicBrand.locales,
  // The countries the app is for; absent: every country.
  ...(publicBrand.countries === undefined ? {} : { countries: publicBrand.countries }),
  // Which stores, not how each is set up there: the panel only asks which there are.
  stores: Object.fromEntries(Object.keys(publicBrand.stores).map((id) => [id, {}])),
};

/**
 * The panel's default language (sign-in pages included) for anyone who has
 * not picked one in its menu: ADMIN_DEFAULT_LOCALE (a development server's,
 * and the fallback a built bundle keeps), else Persian. A deployment picks
 * its own at run time (deploy/nginx/admin-runtime.sh); the brand's
 * `defaultLocale` stays the apps' and the website's.
 */
const panelLocale = panelLocaleOf(process.env['ADMIN_DEFAULT_LOCALE'], brand);

/**
 * Puts the brand's title and colour variables (its gradient too, when white
 * text reads on it) and the panel's language into index.html, so the first
 * paint is already branded and in that language, and writes one copy per
 * language of the brand (index.<locale>.html), which the container serves
 * for its ADMIN_DEFAULT_LOCALE. The Persian family is the brand's, then the
 * bundled face (index.css).
 */
function brandHtml(): Plugin {
  const vars = [
    `--brand-light:${brand.colors.brand.light}`,
    `--brand-dark:${brand.colors.brand.dark}`,
    `--on-brand-light:${brand.colors.onBrand.light}`,
    `--on-brand-dark:${brand.colors.onBrand.dark}`,
    `--font-latin:${JSON.stringify(brand.fonts.latin)}`,
    `--font-persian:${persianFamilies(brand.fonts.persian)}`,
    ...gradientVars(colors),
  ].join(';');
  const page = { appName: brand.appName, defaultLocale: brand.defaultLocale, locales: brand.locales, style: `<style>:root{${vars}}</style>` };
  return {
    name: 'brand-html',
    transformIndexHtml(html) {
      return brandIndexHtml(html, page, panelLocale);
    },
  };
}

/** The Persian face's file as the build names it (src/assets/fonts). */
const PERSIAN_FONT_FILE = /(^|\/)vazirmatn-fa-[\w-]+\.woff2$/;

/** A language's strings as the build names their chunk (src/i18n/catalog/<locale>.ts). */
const MESSAGES_CHUNK = /(^|\/)src\/i18n\/catalog\/([a-z]{2})\.ts$/;

/**
 * index.<locale>.html beside the built index.html, for every language of
 * the brand; each page asks for its language's strings early, and the
 * Persian pages for the Persian face. The face's licence (OFL) is written
 * beside it, under the font's own hashed name.
 */
function localePages(): Plugin {
  let base = '/';
  return {
    name: 'locale-pages',
    apply: 'build',
    enforce: 'post',
    configResolved(config) {
      base = config.base;
    },
    generateBundle(_options, bundle) {
      const index = bundle['index.html'];
      if (index?.type !== 'asset') throw new Error('the build wrote no index.html');
      const html = typeof index.source === 'string' ? index.source : new TextDecoder().decode(index.source);
      const font = Object.keys(bundle).find((name) => PERSIAN_FONT_FILE.test(name));
      if (!font) throw new Error('the build wrote no Persian font file');
      // Named after the font's hashed file: /assets/ is cached for a year as immutable, so a new cut brings its own licence file.
      this.emitFile({ type: 'asset', fileName: fontLicenceName(font), source: readFileSync(path.resolve(import.meta.dirname, 'src/assets/fonts/OFL.txt'), 'utf8') });
      const preload = (locale: string) => (locale === 'fa' ? `${base}${font}` : null);
      const strings = new Map<string, string>();
      for (const chunk of Object.values(bundle)) {
        const locale = chunk.type === 'chunk' && chunk.facadeModuleId ? MESSAGES_CHUNK.exec(chunk.facadeModuleId)?.[2] : undefined;
        if (locale) strings.set(locale, `${base}${chunk.fileName}`);
      }
      const page = (source: string, locale: string) => {
        const href = strings.get(locale);
        if (!href) throw new Error(`the build wrote no strings chunk for ${locale}`);
        return withFontPreload(withMessagesPreload(source, href), preload(locale));
      };
      for (const locale of brand.locales) {
        this.emitFile({ type: 'asset', fileName: `index.${locale}.html`, source: page(indexHtmlFor(html, locale, brand.appName), locale) });
      }
      index.source = page(html, panelLocale);
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), brandHtml(), localePages()],
  define: {
    __BRAND__: JSON.stringify(brand),
    __ADMIN_DEFAULT_LOCALE__: JSON.stringify(panelLocale),
  },
  resolve: {
    // Workspace packages are bundled from their TypeScript source.
    conditions: ['@app/source', ...defaultClientConditions],
    alias: { '@': path.resolve(import.meta.dirname, 'src') },
  },
  server: { port: 5173, strictPort: true },
  build: {
    target: 'es2022',
    sourcemap: true,
    chunkSizeWarningLimit: 500,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            // React's renderer in a chunk of its own: the entry stays small and the renderer is cached across releases.
            { name: 'react', test: /[\\/]node_modules[\\/](?:\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/])?(?:react|react-dom|scheduler)[\\/]/ },
            // zod only with the pages that read the wire schemas: never in the first load.
            { name: 'zod', test: /[\\/]node_modules[\\/](?:\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/])?zod[\\/]/ },
          ],
        },
      },
    },
  },
});
