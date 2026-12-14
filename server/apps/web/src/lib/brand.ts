import path from 'node:path';
import { findBrandsDir, loadBrand } from '@app/config';
import { toPublicBrand, type Brand, type PublicBrand } from '@app/shared';
import { withPublicHosts } from './publicHosts';

/**
 * The brand this site is built for (BRAND=<id>; the neutral template when
 * unset), from the repository's `brands/` folder or from BRANDS_DIR. Read once
 * per build; an invalid brand.json fails the build.
 */
const brandsDir = process.env['BRANDS_DIR'] ? path.resolve(process.env['BRANDS_DIR']) : findBrandsDir(process.cwd());

/**
 * The whole brand.json, for what only the build needs (store packages, signing certificates, site copy),
 * with the site's public hosts from the build's environment (PUBLIC_SITE_URL, PUBLIC_LINKS_URL; publicHosts.ts).
 */
export const brandConfig: Brand = withPublicHosts(loadBrand({ brandsDir }), { ...(import.meta.env as Record<string, string | undefined>), ...process.env });

/** What the pages show of the brand. */
export const brand: PublicBrand = toPublicBrand(brandConfig);

/** The brand's own folder, where its images are. */
export const brandDir = path.join(brandsDir, brandConfig.id);

/** The site's origin, from the brand's legal domain. */
export const siteOrigin = `https://${brand.legalDomain}`;

/** The brand's colours and faces as the stylesheet's custom properties (the `style` of a page's <html>). */
export const brandStyle = [
  `--brand-light:${brand.colors.brand.light}`,
  `--brand-dark:${brand.colors.brand.dark}`,
  `--on-brand-light:${brand.colors.onBrand.light}`,
  `--on-brand-dark:${brand.colors.onBrand.dark}`,
  `--font-latin:${JSON.stringify(brand.fonts.latin)}`,
  `--font-persian:${JSON.stringify(brand.fonts.persian)}`,
].join(';');

const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;

/**
 * The light variant of a brand.json colour role (`gradientStart` and the
 * like), else `fallback`: only `brand` and `onBrand` are required, the other
 * roles may be left out or malformed.
 */
export function lightColor(colors: Readonly<Record<string, unknown>>, role: string, fallback: string): string {
  const themed = colors[role];
  const light = typeof themed === 'object' && themed !== null ? (themed as Record<string, unknown>)['light'] : undefined;
  return typeof light === 'string' && HEX_COLOR.test(light) ? light : fallback;
}

/** The three stops of the brand's gradient on a light page; each one the brand colour when brand.json names none. */
export function lightGradient(colors: Readonly<Record<string, unknown>> = brandConfig.colors): { start: string; mid: string; end: string } {
  const accent = lightColor(colors, 'brand', brand.colors.brand.light);
  return {
    start: lightColor(colors, 'gradientStart', accent),
    mid: lightColor(colors, 'gradientMid', accent),
    end: lightColor(colors, 'gradientEnd', accent),
  };
}
