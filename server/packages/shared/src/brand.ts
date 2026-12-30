import { z } from 'zod';
import { localeSchema } from './locale.js';

/**
 * The shape of `brands/<id>/brand.json`. No brand name, colour or domain is
 * written in code: build tools and the API read it from here. Objects are
 * loose so a platform can add its own keys (store-specific settings, say)
 * without a schema change here; the keys listed are the ones code relies on.
 */
const hexColor = z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'must be #RRGGBB');
const themedColor = z.object({ light: hexColor, dark: hexColor });
const hostname = z
  .string()
  .regex(/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, 'must be a lowercase host name');
const httpsUrl = z.url({ protocol: /^https$/ });
/** A short text per locale; a locale may be missing (the default locale's is used). */
const localizedText = z.partialRecord(localeSchema, z.string().min(1));

/** What a company of `brand.legal.processors` keeps or is handed: member photos, database backups, the text messages it sends. */
export const processorHolds = ['photos', 'backups', 'sms'] as const;
export type ProcessorHold = (typeof processorHolds)[number];

/** One line of a legal page in every locale (who runs the app, their address, the law): written in full or left out, never in one language only. */
const legalLine = z.record(localeSchema, z.string().trim().min(1).max(300));

/**
 * A company that stores or handles data for the brand, as the privacy page
 * names it: its name, its country in every locale, whether it holds only
 * encrypted copies, and what it holds (one value or a list, each value once:
 * the page prints the list as given). Real entries come from the
 * deployment's own brand.json, never from the repository.
 */
const storageProcessor = z.strictObject({
  name: z.string().trim().min(1).max(80),
  country: z.record(localeSchema, z.string().trim().min(1).max(60)),
  encrypted: z.boolean(),
  holds: z
    .union([z.enum(processorHolds).transform((hold) => [hold]), z.array(z.enum(processorHolds)).min(1)])
    .refine((holds) => new Set(holds).size === holds.length, 'lists a value more than once'),
});
export type StorageProcessor = z.infer<typeof storageProcessor>;

/** The two stores the Android app ships in. */
export const storeIds = ['play', 'bazaar'] as const;
export type StoreId = (typeof storeIds)[number];

/** An Android application id, as Gradle accepts it. */
const applicationId = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/, 'must be an Android application id');

/**
 * SHA-256 certificate fingerprints, `AA:BB:…` (32 bytes), as the stores show
 * them; one or several per store (a rotated key, an extra signing key).
 * Normalised to upper case.
 */
const sha256Fingerprint = z
  .string()
  .regex(/^([0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2}$/, 'must be a SHA-256 fingerprint (32 colon-separated hex bytes)')
  .transform((value) => value.toUpperCase());
const fingerprints = z.union([sha256Fingerprint.transform((value) => [value]), z.array(sha256Fingerprint)]);

/** A Google OAuth web client id; empty means not configured. */
const googleClientId = z.union([
  z.literal(''),
  z.string().regex(/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/, 'must be a Google OAuth client id'),
]);

/** Firebase's public client values for one Android app (what google-services.json carries); empty until set up. */
const firebaseClient = z
  .looseObject({
    projectId: z.string(),
    projectNumber: z.string().regex(/^[0-9]*$/, 'must be digits'),
    appId: z.string(),
    apiKey: z.string(),
  })
  .partial();

/** A store listing: where its page is, whether the app is published there, where users manage subscriptions. */
const storeListing = z
  .looseObject({
    listingUrl: httpsUrl.optional(),
    /** Shown on the website only once the app is published there. */
    live: z.boolean().default(false),
    /** The store's subscription centre, for "deleting does not cancel your subscription". */
    subscriptionsUrl: httpsUrl.optional(),
  })
  .refine((store) => !store.live || store.listingUrl !== undefined, {
    message: 'a live store needs listingUrl',
    path: ['listingUrl'],
  });

/** A file inside the brand's own folder: relative, no `..`, an image type the website can serve. */
const brandAssetPath = z
  .string()
  .regex(/^(?!.*(^|\/)\.\.?(\/|$))[A-Za-z0-9_][A-Za-z0-9_./-]*\.(png|jpe?g|webp)$/, 'must be a relative .png, .jpg or .webp path in the brand folder');

/** Every value of a headline marks its emphasised words with pairs of `*`. */
const pairedAsterisks = (texts: Partial<Record<string, string>>) => Object.values(texts).every((text) => ((text ?? '').match(/\*/g)?.length ?? 0) % 2 === 0);

/** The welcome screen's texts per locale (`{appName}` allowed; the headline's `*emphasis*` in pairs). */
export const welcomeTextLimits = { eyebrow: 60, headline: 160, subtitle: 400 } as const;
const welcomeTexts = (max: number) => z.partialRecord(localeSchema, z.string().min(1).max(max));
const welcomeHeadline = welcomeTexts(welcomeTextLimits.headline).refine(pairedAsterisks, 'every headline needs its "*" in pairs');
export const welcomeGradientSchema = z.object({ top: hexColor, middle: hexColor, bottom: hexColor });
/** Each welcome text's languages, with its bounds (the panel's write and the stored override share them). */
export const welcomeTextSchemas = {
  eyebrow: welcomeTexts(welcomeTextLimits.eyebrow),
  headline: welcomeHeadline,
  subtitle: welcomeTexts(welcomeTextLimits.subtitle),
} as const;
export const welcomeTextKeys = ['eyebrow', 'headline', 'subtitle'] as const;
export type WelcomeTextKey = (typeof welcomeTextKeys)[number];

/**
 * The signed-out welcome (`brand.json` `welcome`): the app ships these and
 * the pictures named in `images` (files in `brands/<id>/welcome/`);
 * `GET /v1/config` sends the texts and colours again, with the panel's
 * overrides (app_config `brand.welcome`) on top.
 */
export const brandWelcomeSchema = z.looseObject({
  eyebrow: welcomeTexts(welcomeTextLimits.eyebrow).optional(),
  headline: welcomeHeadline.optional(),
  subtitle: welcomeTexts(welcomeTextLimits.subtitle).optional(),
  gradient: welcomeGradientSchema.optional(),
  images: z
    .array(z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]*\.(png|jpg|jpeg|webp)$/, 'must be a .png, .jpg or .webp file name in the brand\'s welcome folder'))
    .max(16)
    .default([]),
});
export type BrandWelcome = z.infer<typeof brandWelcomeSchema>;

/**
 * The panel's overrides of the welcome (app_config `brand.welcome`): any
 * text per locale, the colours, and picture URLs (`https`, the brand's own
 * licensed pictures on the CDN, never a member's photo). What is absent comes
 * from brand.json.
 */
export const welcomeOverrideSchema = z.strictObject({
  eyebrow: welcomeTextSchemas.eyebrow.optional(),
  headline: welcomeTextSchemas.headline.optional(),
  subtitle: welcomeTextSchemas.subtitle.optional(),
  gradient: welcomeGradientSchema.optional(),
  images: z.array(httpsUrl.max(500)).max(16).optional(),
});
export type WelcomeOverride = z.infer<typeof welcomeOverrideSchema>;

/**
 * What the app needs to trust the signed origins document (`GET /v1/origins`
 * and its published copies): the public keys it accepts, by id (two during a
 * rotation), and the `https` URLs where copies are published, tried when the
 * API cannot be reached. The private key is the API's `ORIGINS_SIGNING_KEY`.
 */
export const brandOriginsSchema = z
  .looseObject({
    publicKeys: z
      .array(
        z.strictObject({
          kid: z.string().regex(/^[A-Za-z0-9._-]{1,32}$/),
          /** Ed25519, 32 bytes in base64url. */
          key: z.string().regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/, 'must be an Ed25519 public key (32 bytes, base64url)'),
        }),
      )
      .max(2)
      .default([])
      .refine((keys) => new Set(keys.map((key) => key.kid)).size === keys.length, 'a key id is listed twice'),
    bootstrap: z.array(httpsUrl.max(300)).max(8).default([]),
  })
  .default({ publicKeys: [], bootstrap: [] });
export type BrandOrigins = z.infer<typeof brandOriginsSchema>;

export const brandSchema = z
  .looseObject({
    id: z.string().regex(/^[a-z0-9_][a-z0-9_-]{0,39}$/),
    appName: z.string().min(1).max(30),
    shortName: z.string().min(1).max(12),
    /**
     * The countries the brand is for (ISO 3166-1 alpha-2). With one, nobody is
     * asked for a country anywhere: the app and the panel speak of its
     * provinces and cities, and a position or a city elsewhere is answered
     * `country_not_supported`. Absent: every country.
     */
    countries: z
      .array(z.string().regex(/^[A-Z]{2}$/, 'must be an ISO 3166-1 alpha-2 code'))
      .min(1)
      .max(250)
      .refine((codes) => new Set(codes).size === codes.length, 'lists a country more than once')
      .optional(),
    /** The one-line pitch on the website's home page. */
    tagline: localizedText.optional(),
    /** The website's meta description, and what the app is on its home page. */
    description: localizedText.optional(),
    ios: z.looseObject({ bundleId: z.string().min(1) }).optional(),
    android: z
      .looseObject({
        package: z.string().min(1),
        applicationId: z.looseObject({ bazaar: applicationId.optional(), play: applicationId.optional() }).optional(),
        /** The certificates each store signs the app with (Play app signing certificate, the Bazaar key). */
        signingCertSha256: z.looseObject({ bazaar: fingerprints.optional(), play: fingerprints.optional() }).optional(),
        /** Google sign-in's web client id (play build sign-in, the website's deletion page). */
        googleWebClientId: googleClientId.optional(),
        firebase: z.looseObject({ bazaar: firebaseClient.optional(), play: firebaseClient.optional() }).optional(),
      })
      .optional(),
    domains: z.looseObject({
      api: hostname,
      links: hostname,
      legal: hostname,
      realtime: hostname.optional(),
      rtc: hostname.optional(),
      cdn: hostname.optional(),
      admin: hostname.optional(),
    }),
    stores: z.looseObject({ play: storeListing.optional(), bazaar: storeListing.optional() }).optional(),
    legal: z.looseObject({
      privacyUrl: httpsUrl,
      termsUrl: httpsUrl,
      guidelinesUrl: httpsUrl,
      deleteAccountUrl: httpsUrl,
      childSafetyUrl: httpsUrl.optional(),
      supportUrl: httpsUrl.optional(),
      supportEmail: z.email(),
      /** Where security reports go (security.txt); the support address when unset. */
      securityEmail: z.email().optional(),
      /** The storage processors the privacy page lists; without them it says they will be listed. */
      processors: z.array(storageProcessor).max(12).optional(),
      /** Who runs the app, a person or a company, as the legal pages name them; without it they say the name will be written there. */
      operator: legalLine.optional(),
      /** The operator's postal address, beside the name. */
      address: legalLine.optional(),
      /** The law and the court of the terms, one sentence; without it the terms name none. */
      law: legalLine.optional(),
      /** The day the legal pages come into force (YYYY-MM-DD). Until it is set each of them says it is a draft. */
      inForceSince: z.iso.date().optional(),
    }),
    /** The website's product copy. Everything here is shown as written (with `{appName}` filled in). */
    site: z
      .looseObject({
        /** What the app offers, a few short points on the home page. */
        highlights: z.array(z.looseObject({ title: localizedText, body: localizedText })).max(8).default([]),
        /** Screenshots on the home page: files in the brand folder, with their alternative text. */
        screenshots: z.array(z.looseObject({ file: brandAssetPath, alt: localizedText })).max(8).default([]),
      })
      .optional(),
    welcome: brandWelcomeSchema.optional(),
    origins: brandOriginsSchema,
    colors: z.looseObject({ brand: themedColor, onBrand: themedColor }),
    fonts: z.looseObject({ latin: z.string().min(1), persian: z.string().min(1) }),
    planNames: z.record(z.string(), z.partialRecord(localeSchema, z.string().min(1))).optional(),
    defaultLocale: localeSchema,
    locales: z.array(localeSchema).min(1),
  })
  .refine((brand) => brand.locales.includes(brand.defaultLocale), {
    message: 'defaultLocale must be one of locales',
    path: ['defaultLocale'],
  });

export type Brand = z.infer<typeof brandSchema>;

/** Whether the brand is for people in `country`; every country when it names none. */
export function brandServes(brand: Pick<Brand, 'countries'>, country: string | null | undefined): boolean {
  return brand.countries === undefined || (country !== null && country !== undefined && brand.countries.includes(country));
}

/** The countries a search of cities keeps to: the brand's own, and the one asked for among them. Absent: all. */
export function searchedCountries(brand: Pick<Brand, 'countries'>, asked?: string): readonly string[] | undefined {
  if (asked === undefined) return brand.countries;
  return brandServes(brand, asked) ? [asked] : [];
}

const publicStoreSchema = z.object({
  listingUrl: z.string().optional(),
  live: z.boolean(),
  subscriptionsUrl: z.string().optional(),
});

/** What a browser, the website or the app may see of a brand. */
export const publicBrandSchema = z.object({
  id: z.string(),
  appName: z.string(),
  shortName: z.string(),
  tagline: z.partialRecord(localeSchema, z.string()),
  description: z.partialRecord(localeSchema, z.string()),
  colors: z.object({ brand: themedColor, onBrand: themedColor }),
  fonts: z.object({ latin: z.string(), persian: z.string() }),
  legal: z.object({
    privacyUrl: z.string(),
    termsUrl: z.string(),
    guidelinesUrl: z.string(),
    deleteAccountUrl: z.string(),
    childSafetyUrl: z.string().optional(),
    supportUrl: z.string().optional(),
    supportEmail: z.string(),
  }),
  /** The stores the brand is configured for; `live` once published there. */
  stores: z.partialRecord(z.enum(storeIds), publicStoreSchema),
  legalDomain: z.string(),
  apiDomain: z.string(),
  defaultLocale: localeSchema,
  locales: z.array(localeSchema),
  /** The countries the brand is for; absent: every country. */
  countries: z.array(z.string()).optional(),
});

export type PublicBrand = z.infer<typeof publicBrandSchema>;
export type PublicStore = z.infer<typeof publicStoreSchema>;

export function toPublicBrand(brand: Brand): PublicBrand {
  const stores: PublicBrand['stores'] = {};
  for (const id of storeIds) {
    const store = brand.stores?.[id];
    if (!store) continue;
    stores[id] = {
      live: store.live,
      ...(store.listingUrl === undefined ? {} : { listingUrl: store.listingUrl }),
      ...(store.subscriptionsUrl === undefined ? {} : { subscriptionsUrl: store.subscriptionsUrl }),
    };
  }
  return {
    id: brand.id,
    appName: brand.appName,
    shortName: brand.shortName,
    tagline: { ...brand.tagline },
    description: { ...brand.description },
    colors: { brand: brand.colors.brand, onBrand: brand.colors.onBrand },
    fonts: { latin: brand.fonts.latin, persian: brand.fonts.persian },
    legal: {
      privacyUrl: brand.legal.privacyUrl,
      termsUrl: brand.legal.termsUrl,
      guidelinesUrl: brand.legal.guidelinesUrl,
      deleteAccountUrl: brand.legal.deleteAccountUrl,
      ...(brand.legal.childSafetyUrl === undefined ? {} : { childSafetyUrl: brand.legal.childSafetyUrl }),
      ...(brand.legal.supportUrl === undefined ? {} : { supportUrl: brand.legal.supportUrl }),
      supportEmail: brand.legal.supportEmail,
    },
    stores,
    legalDomain: brand.domains.legal,
    apiDomain: brand.domains.api,
    defaultLocale: brand.defaultLocale,
    locales: [...brand.locales],
    ...(brand.countries === undefined ? {} : { countries: [...brand.countries] }),
  };
}

/** The application id a store's build is published under: `android.applicationId.<store>`, else `android.package`. */
export function androidApplicationId(brand: Brand, store: StoreId): string | undefined {
  return brand.android?.applicationId?.[store] ?? brand.android?.package;
}
