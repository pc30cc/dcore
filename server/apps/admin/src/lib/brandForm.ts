import {
  BRAND_URL_MAX,
  BRAND_WELCOME_IMAGES_MAX,
  brandAppNameValid,
  brandUrlFromOrigin,
  brandUrlOnHosts,
  brandValueKeys,
  locales,
  welcomeTextKeys,
  type AdminBrand,
  type AdminBrandUpdate,
  type AdminWelcomeGradient,
  type AdminWelcomeTexts,
  type BrandValueKey,
  type FieldIssue,
  type Locale,
  type WelcomeTextKey,
} from '@app/shared';
import type { MessageKey } from '@/i18n/messages';
import { whiteContrast } from '@/lib/brandStyle';

/**
 * The brand form: the run-time values the app and the API read (an empty
 * field is brand.json's), the welcome pictures in their order, and the
 * welcome's texts per language (an empty one is brand.json's) and colours
 * (all three empty: brand.json's). The checks are the API's (it checks
 * them again).
 */

export const gradientStops = ['top', 'middle', 'bottom'] as const;
export type GradientStop = (typeof gradientStops)[number];

export interface BrandForm {
  values: Record<BrandValueKey, string>;
  images: { rowId: number; url: string }[];
  welcome: Record<WelcomeTextKey, Record<Locale, string>>;
  gradient: Record<GradientStop, string>;
}

let nextRow = 1;
export const newImageRow = (url = '') => ({ rowId: nextRow++, url });

const textsOf = (texts: AdminWelcomeTexts[WelcomeTextKey]) => Object.fromEntries(locales.map((locale) => [locale, texts[locale] ?? ''])) as Record<Locale, string>;

export function brandFormOf(view: AdminBrand): BrandForm {
  return {
    values: Object.fromEntries(brandValueKeys.map((key) => [key, view.saved[key] ?? ''])) as Record<BrandValueKey, string>,
    images: view.welcomeImages.map((url) => newImageRow(url)),
    welcome: { eyebrow: textsOf(view.welcome.eyebrow), headline: textsOf(view.welcome.headline), subtitle: textsOf(view.welcome.subtitle) },
    gradient: { top: view.gradient?.top ?? '', middle: view.gradient?.middle ?? '', bottom: view.gradient?.bottom ?? '' },
  };
}

const HEX = /^#[0-9a-fA-F]{6}$/;

/** The colours a save sends: null (brand.json's) when all three are empty; undefined when they cannot be sent as they are. */
export function formGradient(form: BrandForm): AdminWelcomeGradient | null | undefined {
  const stops = gradientStops.map((stop) => form.gradient[stop].trim());
  if (stops.every((value) => value === '')) return null;
  if (!stops.every((value) => HEX.test(value))) return undefined;
  return { top: stops[0]!, middle: stops[1]!, bottom: stops[2]! };
}

/** The colours the app shows: the form's when all three are set, else brand.json's (null: none). */
export function effectiveGradient(form: BrandForm, view: Pick<AdminBrand, 'buildWelcome'>): AdminWelcomeGradient | null {
  return formGradient(form) ?? view.buildWelcome.gradient;
}

/** The stops on which white text reads under 4.5:1 (a warning only: the save is not refused). */
export function lowContrastStops(gradient: AdminWelcomeGradient | null): GradientStop[] {
  if (!gradient) return [];
  return gradientStops.filter((stop) => whiteContrast(gradient[stop]) < 4.5);
}

export const brandLabel: Readonly<Record<BrandValueKey, MessageKey>> = {
  appName: 'brand.appName',
  supportEmail: 'brand.supportEmail',
  privacyUrl: 'brand.privacyUrl',
  termsUrl: 'brand.termsUrl',
  guidelinesUrl: 'brand.guidelinesUrl',
  childSafetyUrl: 'brand.childSafetyUrl',
  deleteAccountUrl: 'brand.deleteAccountUrl',
};

export const brandUrlKeys = ['privacyUrl', 'termsUrl', 'guidelinesUrl', 'childSafetyUrl', 'deleteAccountUrl'] as const satisfies readonly BrandValueKey[];

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function httpsUrl(text: string): boolean {
  if (text.length > BRAND_URL_MAX) return false;
  try {
    const url = new URL(text);
    return url.protocol === 'https:' && url.hostname.length > 0;
  } catch {
    return false;
  }
}

/** Where the API takes links and pictures from (the view carries them). */
export type BrandRules = Pick<AdminBrand, 'linkHosts' | 'mediaOrigin'>;

/** The field's problem, by field (`appName`, `privacyUrl`, `images/2`), as message keys: the API's own rules. */
export function brandProblems(form: BrandForm, rules: BrandRules): Record<string, MessageKey> {
  const problems: Record<string, MessageKey> = {};
  const name = form.values.appName;
  if (name !== '' && !brandAppNameValid(name)) problems['appName'] = 'brand.error.name';
  const email = form.values.supportEmail.trim();
  if (email && !EMAIL.test(email)) problems['supportEmail'] = 'brand.error.email';
  for (const key of brandUrlKeys) {
    const text = form.values[key].trim();
    if (text && !httpsUrl(text)) problems[key] = 'brand.error.url';
    else if (text && !brandUrlOnHosts(text, rules.linkHosts)) problems[key] = 'brand.error.host';
  }
  for (const key of welcomeTextKeys) {
    for (const locale of locales) {
      const text = form.welcome[key][locale].trim();
      if (key === 'headline' && ((text.match(/\*/g)?.length ?? 0) % 2 !== 0)) problems[`welcome/${key}/${locale}`] = 'brand.error.asterisks';
    }
  }
  const stops = gradientStops.map((stop) => form.gradient[stop].trim());
  if (stops.some((value) => value !== '')) {
    gradientStops.forEach((stop, i) => {
      if (stops[i] === '') problems[`gradient/${stop}`] = 'brand.error.gradient';
      else if (!HEX.test(stops[i]!)) problems[`gradient/${stop}`] = 'brand.error.color';
    });
  }
  const seen = new Set<string>();
  form.images.forEach((row, i) => {
    const url = row.url.trim();
    if (!httpsUrl(url)) problems[`images/${i}`] = 'brand.error.url';
    else if (!brandUrlFromOrigin(url, rules.mediaOrigin)) problems[`images/${i}`] = 'brand.error.media';
    else if (seen.has(url)) problems[`images/${i}`] = 'brand.error.duplicate';
    seen.add(url);
  });
  return problems;
}

/** The fields that change what the privacy policy and the stores name: they need `config.legal`. */
export const brandLegalFields: readonly BrandValueKey[] = ['supportEmail', ...brandUrlKeys];

/** Whether a save changes a legal value (null and the build's value are the same: brand.json's). */
export function changesLegal(form: BrandForm, initial: BrandForm): boolean {
  return brandLegalFields.some((key) => form.values[key].trim() !== initial.values[key].trim());
}

export function brandBody(form: BrandForm, baseVersion: string): AdminBrandUpdate {
  const text = (key: BrandValueKey) => (key === 'appName' ? form.values.appName : form.values[key].trim()) || null;
  return {
    baseVersion,
    appName: text('appName'),
    supportEmail: text('supportEmail'),
    privacyUrl: text('privacyUrl'),
    termsUrl: text('termsUrl'),
    guidelinesUrl: text('guidelinesUrl'),
    childSafetyUrl: text('childSafetyUrl'),
    deleteAccountUrl: text('deleteAccountUrl'),
    welcomeImages: form.images.map((row) => row.url.trim()),
    welcome: welcomeBody(form),
    gradient: formGradient(form) ?? null,
  };
}

/** The welcome's texts as a save sends them: each language trimmed, an empty one left out (brand.json's). */
function welcomeBody(form: BrandForm): AdminWelcomeTexts {
  const texts = (key: WelcomeTextKey) => {
    const out: Partial<Record<Locale, string>> = {};
    for (const locale of locales) {
      const text = form.welcome[key][locale].trim();
      if (text !== '') out[locale] = text;
    }
    return out;
  };
  return { eyebrow: texts('eyebrow'), headline: texts('headline'), subtitle: texts('subtitle') };
}

/** The fields a save changes, by label, in the form's order (the confirm lists them). */
export function changedBrandFields(form: BrandForm, initial: BrandForm): MessageKey[] {
  const changed: MessageKey[] = brandValueKeys.filter((key) => form.values[key].trim() !== initial.values[key].trim()).map((key) => brandLabel[key]);
  const urls = (f: BrandForm) => f.images.map((row) => row.url.trim()).join('\n');
  if (urls(form) !== urls(initial)) changed.push('brand.welcome.title');
  if (welcomeTextKeys.some((key) => locales.some((locale) => form.welcome[key][locale].trim() !== initial.welcome[key][locale].trim()))) changed.push('brand.greeting.texts');
  if (gradientStops.some((stop) => form.gradient[stop].trim().toLowerCase() !== initial.gradient[stop].trim().toLowerCase())) changed.push('brand.greeting.colors');
  return changed;
}

/** A refusal's field issues, by the form's fields. */
export function brandServerProblems(issues: readonly FieldIssue[]): Record<string, MessageKey> {
  const out: Record<string, MessageKey> = {};
  for (const issue of issues) {
    const path = issue.pointer.replace(/^\//, '');
    if (/^welcome\/(eyebrow|headline|subtitle)(\/|$)/.test(path)) {
      // The headline's pairs are checked across its languages (`/welcome/headline`, code `custom`).
      out[path] = issue.code === 'custom' ? 'brand.error.asterisks' : 'brand.error.text';
      continue;
    }
    if (path.startsWith('gradient')) {
      out[path === 'gradient' ? 'gradient/top' : path] = 'brand.error.color';
      continue;
    }
    const image = /^welcomeImages\/(\d+)$/.exec(path);
    const field = image ? `images/${image[1]}` : path;
    out[field] =
      issue.code === 'duplicate'
        ? 'brand.error.duplicate'
        : issue.code === 'host_not_allowed'
          ? image
            ? 'brand.error.media'
            : 'brand.error.host'
          : field === 'appName'
            ? 'brand.error.name'
            : field === 'supportEmail'
              ? 'brand.error.email'
              : 'brand.error.url';
  }
  return out;
}

export const WELCOME_IMAGES_MAX = BRAND_WELCOME_IMAGES_MAX;

/** Whether a picture may be shown here: the panel's pages load images only from the CDN (the panel's CSP). */
export function previewable(url: string, cdnOrigin: string | null): boolean {
  if (!cdnOrigin) return false;
  try {
    return new URL(url).origin === cdnOrigin;
  } catch {
    return false;
  }
}
