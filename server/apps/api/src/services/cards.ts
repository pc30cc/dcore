import { deckFilterOf, filterApplies, gender, intention, isBirthday, type DeckFilter, type DeckFilterField, type FieldType, type Locale, type ProfileCard } from '@app/shared';
import { photoVariantUrl, placeNameOf, profileVideoUrls, shownDistance, voicePromptKey, type CardSource, type MediaStore, type PublicIds } from '@app/shared/server';
import type { CityIndex } from './cities.js';

/**
 * Someone else's profile card as a viewer receives it, from the cached
 * `profile_card()` JSON (`card:<uid>:<ver>:<catv>`): the public id instead
 * of the raw one, the viewer's rounded distance between cell centres (none
 * when the person hides it), "it is their birthday" on the day (`bd`, set
 * only for people who show it; the date is never sent), the city's name in the viewer's language, and
 * signed CDN links of the approved photos. The internal `hd` and `so` are
 * read and never sent: no distance with `hd`, no "active recently" without
 * `so`. A photo without a link (no CDN configured) is left out rather than
 * sent without one. The approved video (`vd`) is shown only while the
 * catalogue's `profile.video` switch is on and a CDN signs its links: the
 * switch hides every video at once, the rows and files stay.
 */

/**
 * A photo's links: the largest variant, since cards fill the screen, and the
 * 640 one for tiles and narrow screens. Faces and small tiles show the first
 * photo only, so only that one carries the 320.
 */
function photoLinks(media: Pick<MediaStore, 'urls'>, photo: { id: string; bv: number }, first: boolean): Pick<ProfileCard['photos'][number], 'url' | 'small' | 'thumb'> | null {
  const url = photoVariantUrl(media, photo.id, photo.bv, 1080);
  if (!url) return null;
  return { url, small: photoVariantUrl(media, photo.id, photo.bv, 640), ...(first ? { thumb: photoVariantUrl(media, photo.id, photo.bv, 320) } : {}) };
}

export interface CardExtras {
  /** km between the two cell centres; absent or null: no distance. */
  km?: number | null | undefined;
  likesYou?: boolean | undefined;
  superliked?: boolean | undefined;
  /** Active in the last day; shown only when the card's owner shows activity. */
  activeRecently?: boolean | undefined;
}

/**
 * The catalogue a card is shown against: what is on, which fields are
 * public, and which sensitive fields still hold answers of people without
 * the consent (`purge`, until the worker deleted them).
 */
export interface CardCatalogue {
  fieldsById: ReadonlyMap<number, { active: boolean; public: boolean; purge?: boolean | undefined; kind?: FieldType | undefined }>;
  promptsById: ReadonlyMap<number, { active: boolean }>;
  /** The switches a card follows; without them no video is shown. */
  app?: { readonly 'profile.video': { readonly enabled: boolean } } | undefined;
}

export interface CardRenderer {
  publicIds: PublicIds;
  cities: CityIndex;
  media: Pick<MediaStore, 'urls'> | null;
  /**
   * When given, a cached card's fields and prompt answers are kept only
   * while the catalogue still shows them (a field turned off or made
   * private, a prompt turned off leave the card at once, before the cached
   * card is built again under the next catalogue version). A field made
   * sensitive is left off every card until its answers without the consent
   * are deleted: the card does not say who consented, and asking would cost
   * a statement; the deletion moves those people's profile version, so
   * their cards are built again without it before the mark is cleared.
   */
  catalogue?: CardCatalogue | undefined;
}

/** The age a card shows: none when its owner hides it (`profile_card()` leaves it out). */
export function cardAge(card: CardSource): number | undefined {
  return card.age !== undefined && card.age >= 18 ? card.age : undefined;
}

/** The distance a card shows from `km` between the two cell centres: none when its owner hides it (`hd`) or `km` is unknown. */
export function cardDistance(card: CardSource, km: number | null | undefined): ProfileCard['distance'] {
  return card.hd !== true && km !== undefined && km !== null && Number.isFinite(km) ? shownDistance(km) : undefined;
}

/** The card's video as a viewer gets it: approved, the switch on, signed links; otherwise none. */
export function cardVideo(deps: Pick<CardRenderer, 'media' | 'catalogue'>, publicId: string, card: CardSource): ProfileCard['video'] {
  const vd = card.vd;
  if (!vd || deps.catalogue?.app?.['profile.video'].enabled !== true) return undefined;
  if (vd.w <= 0 || vd.h <= 0 || vd.ms <= 0) return undefined;
  const urls = profileVideoUrls(deps.media, publicId, vd.id);
  if (!urls) return undefined;
  return { url: urls.url, posterUrl: urls.posterUrl, w: vd.w, h: vd.h, durationMs: vd.ms, ...(vd.bh ? { blurhash: vd.bh } : {}) };
}

export function renderCard(
  deps: CardRenderer,
  userId: string,
  card: CardSource,
  extras: CardExtras,
  locale: Locale,
): ProfileCard {
  const city = card.city !== undefined ? deps.cities.get(card.city) : undefined;
  const photos: ProfileCard['photos'] = [];
  for (const photo of card.photos) {
    if (!deps.media || photo.w === undefined || photo.h === undefined || photo.w <= 0 || photo.h <= 0) continue;
    const links = photoLinks(deps.media, photo, photos.length === 0);
    if (links) photos.push({ id: photo.id, w: photo.w, h: photo.h, blurhash: photo.bh ?? '', ...links });
  }
  const age = cardAge(card);
  const distance = cardDistance(card, extras.km);
  const publicId = deps.publicIds.user.encode(userId);
  const video = cardVideo(deps, publicId, card);
  return {
    id: publicId,
    v: card.v,
    name: card.name,
    ...(age !== undefined ? { age } : {}),
    gender: gender.name(card.gender),
    verified: card.verified,
    ...(card.intention !== undefined ? { intention: intention.name(card.intention) } : {}),
    ...(card.job ? { job: card.job } : {}),
    ...(card.about ? { about: card.about } : {}),
    ...(city ? { city: { id: city.id, name: deps.cities.nameOf(city, locale) } } : {}),
    ...(card.traveling ? { traveling: true as const } : {}),
    ...(distance ? { distance } : {}),
    ...(card.bd !== undefined && isBirthday(card.bd, Date.now()) ? { birthday: true as const } : {}),
    ...(extras.activeRecently && card.so === true ? { activeRecently: true as const } : {}),
    ...(extras.likesYou || extras.superliked ? { likesYou: true as const } : {}),
    ...(extras.superliked ? { superliked: true as const } : {}),
    photos,
    ...(video ? { video } : {}),
    prompts: card.prompts.flatMap((p) => {
      if (deps.catalogue && deps.catalogue.promptsById.get(p.p)?.active !== true) return [];
      // A voice prompt is shown only with a link to its recording (none without a CDN).
      const audioUrl = p.m !== undefined && deps.media?.urls ? deps.media.urls.url(voicePromptKey(publicId, p.m)) : undefined;
      if (p.m !== undefined && !audioUrl) return [];
      return [
        {
          promptId: p.p,
          ...(p.a !== undefined ? { answer: p.a } : {}),
          ...(p.ms !== undefined ? { audioMs: p.ms } : {}),
          ...(audioUrl ? { audioUrl } : {}),
        },
      ];
    }),
    fields: card.fields
      .filter((f) => {
        if (!deps.catalogue) return true;
        const def = deps.catalogue.fieldsById.get(f.f);
        return def !== undefined && def.active && def.public && def.purge !== true;
      })
      .flatMap((f) => {
        // A place is a code in the card and a name for its reader; one the table no longer holds says nothing.
        const place = f.t !== undefined && deps.catalogue?.fieldsById.get(f.f)?.kind === 'place' ? placeNameOf(f.t, locale) : undefined;
        if (place === null) return [];
        return [
          {
            fieldId: f.f,
            ...(f.o !== undefined ? { option: f.o } : {}),
            ...(f.os !== undefined ? { options: f.os } : {}),
            ...(f.n !== undefined ? { number: f.n } : {}),
            ...(f.t !== undefined ? { text: f.t } : {}),
            ...(place !== undefined ? { place } : {}),
          },
        ];
      }),
  };
}

/** A deck filter on a sensitive choice field: the options the viewer asked for (any of them). */
export interface SensitiveFilter {
  fieldId: number;
  options: ReadonlySet<number>;
}

/**
 * The viewer's choice filters (`preferences.filters`: a field key to option
 * ids) on sensitive fields of the catalogue, as the deck's refill applies
 * them (`@app/shared` deckFilters: an active, filterable choice field with
 * a slot; a premium one only while the plan has `advanced_filters`). Deck
 * membership under such a filter tells the answer; once an answer given
 * without the consent is deleted, a card built again must still pass them
 * to stay in the deck. A stored filter the refill ignores (the field turned
 * off, no longer a filter, or premium on a plan without the feature) drops
 * nobody. `paid` is asked only when one of them is premium.
 */
export async function sensitiveFiltersOf(
  filters: Readonly<Record<string, unknown>>,
  fieldsByKey: ReadonlyMap<string, DeckFilterField & { id: number; sensitive: boolean }>,
  paid: () => Promise<boolean>,
): Promise<SensitiveFilter[]> {
  const found: { fieldId: number; options: ReadonlySet<number>; filter: DeckFilter }[] = [];
  for (const [key, values] of Object.entries(filters)) {
    const def = fieldsByKey.get(key);
    if (!def?.sensitive || !Array.isArray(values)) continue;
    const filter = deckFilterOf(def);
    if (filter?.kind !== 'choice') continue;
    const options = new Set(values.filter((v): v is number => typeof v === 'number'));
    if (options.size > 0) found.push({ fieldId: def.id, options, filter });
  }
  const viewer = { paid: found.some((f) => f.filter.premium) && (await paid()) };
  return found.filter((f) => filterApplies(f.filter, viewer)).map(({ fieldId, options }) => ({ fieldId, options }));
}

/** Whether a card's answers pass these filters (a field not answered does not pass, as in the deck's own filters). */
export function passesSensitiveFilters(card: CardSource, filters: readonly SensitiveFilter[]): boolean {
  for (const filter of filters) {
    const answer = card.fields.find((f) => f.f === filter.fieldId);
    const chosen = answer?.o !== undefined ? [answer.o] : (answer?.os ?? []);
    if (!chosen.some((option) => filter.options.has(option))) return false;
  }
  return true;
}
