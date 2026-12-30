// What a page asks of a brand without zod (`brandSchema` lives in `brand.ts`), so a bundle that takes only these leaves zod out.

/** The two stores the Android app ships in. */
export const storeIds = ['play', 'bazaar'] as const;
export type StoreId = (typeof storeIds)[number];

/** The one country a brand is for, or null where it is for several: with one, a country is never named and a number needs no code of it. */
export function onlyCountryOf(brand: { countries?: readonly string[] | undefined }): string | null {
  return brand.countries?.length === 1 ? (brand.countries[0] ?? null) : null;
}
