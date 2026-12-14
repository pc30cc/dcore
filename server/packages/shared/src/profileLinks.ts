import { z } from 'zod';

/**
 * Two outside links of a profile, `instagram` and `spotify`, reduced on
 * write to one stored form each (the same rules as the CHECKs of
 * `profiles.instagram` and `profiles.spotify`, migration 0057):
 *
 * - instagram: the handle in lower case, 1 to 30 of `a-z 0-9 . _`, not
 *   starting or ending with a dot, no two dots in a row;
 * - spotify: `<type>:<id>`, the type one of user, artist, track, album or
 *   playlist; a user id is 1 to 64 of `A-Z a-z 0-9 . _ -` (its case kept),
 *   the others a base62 id of 22 characters.
 *
 * The normalizers take what a person typed or pasted (a handle, `@handle`,
 * an address, a `spotify:` URI) and return the stored form, or null when
 * the input is none of them. A client builds the addresses again from the
 * stored forms ({@link instagramUrl}, {@link spotifyUrl}).
 */

export const profileLinkKinds = ['instagram', 'spotify'] as const;
export type ProfileLinkKind = (typeof profileLinkKinds)[number];

/** The longest input looked at: anything longer is refused before it is parsed. */
export const PROFILE_LINK_INPUT_MAX = 300;

/** A stored Instagram handle. */
export const INSTAGRAM_HANDLE_PATTERN = /^(?!\.)(?!.*\.\.)[a-z0-9._]{0,29}[a-z0-9_]$/;

export const spotifyLinkTypes = ['user', 'artist', 'track', 'album', 'playlist'] as const;
export type SpotifyLinkType = (typeof spotifyLinkTypes)[number];

/** A stored Spotify link, `<type>:<id>`. */
export const SPOTIFY_LINK_PATTERN = /^(?:user:[A-Za-z0-9._-]{1,64}|(?:artist|track|album|playlist):[A-Za-z0-9]{22})$/;

const SPOTIFY_USER_ID = /^[A-Za-z0-9._-]{1,64}$/;
const SPOTIFY_BASE62_ID = /^[A-Za-z0-9]{22}$/;

/**
 * First path segments of instagram.com that are pages of the site, never a
 * person: a post, a reel, a story, the search, the account settings and the
 * like.
 */
export const INSTAGRAM_RESERVED_PATHS: ReadonlySet<string> = new Set([
  'p',
  'reel',
  'reels',
  'tv',
  'stories',
  'explore',
  'accounts',
  'direct',
  'about',
  'developer',
  'legal',
  'privacy',
  'terms',
  'web',
  'emails',
  'session',
  'challenge',
  'login',
  'signup',
  'oauth',
  'api',
  'graphql',
  'static',
  'invites',
  'press',
  'help',
]);

/** An instagram.com address: any scheme or none, `www.` or `m.`, then its path (captured), query and fragment. */
const INSTAGRAM_ADDRESS = /^(?:https?:\/\/)?(?:www\.|m\.)?instagram\.com(\/[^?#]*)?(?:[?#].*)?$/i;

/** An open.spotify.com address: any scheme or none, an optional `intl-xx` or `intl-xx-yy` segment, the type and the id. */
const SPOTIFY_ADDRESS = /^(?:https?:\/\/)?open\.spotify\.com\/(?:intl-[a-z]{2}(?:-[a-z]{2})?\/)?([a-z]+)\/([^/?#]+)\/?(?:[?#].*)?$/i;

/** A `spotify:` URI of one of the five types. */
const SPOTIFY_URI = /^spotify:([a-z]+):([^:/?#\s]+)$/i;

function withinLength(input: string): boolean {
  return input.length > 0 && input.length <= PROFILE_LINK_INPUT_MAX;
}

/** Whether a value is a stored Instagram handle. */
export function isInstagramHandle(value: string): boolean {
  return INSTAGRAM_HANDLE_PATTERN.test(value);
}

/** Whether a value is a stored Spotify link. */
export function isSpotifyLink(value: string): boolean {
  return SPOTIFY_LINK_PATTERN.test(value);
}

/**
 * The stored handle of what was typed: `handle`, `@handle` or an
 * instagram.com address (only its first path segment, which must not be a
 * page of the site); null otherwise.
 */
export function normalizeInstagram(input: string): string | null {
  if (!withinLength(input)) return null;
  const text = input.trim();
  let candidate: string;
  const address = INSTAGRAM_ADDRESS.exec(text);
  if (address) {
    // Only the first path segment names the person; an address without one names nobody.
    const first = (address[1] ?? '').split('/').find((segment) => segment.length > 0);
    if (!first || INSTAGRAM_RESERVED_PATHS.has(first.toLowerCase())) return null;
    candidate = first;
  } else {
    candidate = text.startsWith('@') ? text.slice(1) : text;
  }
  const handle = candidate.toLowerCase();
  return isInstagramHandle(handle) ? handle : null;
}

function spotifyOf(type: string, id: string): string | null {
  const kind = type.toLowerCase();
  if (!(spotifyLinkTypes as readonly string[]).includes(kind)) return null;
  const valid = kind === 'user' ? SPOTIFY_USER_ID.test(id) : SPOTIFY_BASE62_ID.test(id);
  return valid ? `${kind}:${id}` : null;
}

/**
 * The stored `<type>:<id>` of what was pasted: an open.spotify.com address
 * (with or without `intl-xx/`, the query and fragment dropped) or a
 * `spotify:` URI, of a user, artist, track, album or playlist; null
 * otherwise (an episode, a show, a short link).
 */
export function normalizeSpotify(input: string): string | null {
  if (!withinLength(input)) return null;
  const text = input.trim();
  const match = SPOTIFY_ADDRESS.exec(text) ?? SPOTIFY_URI.exec(text);
  if (!match) return null;
  return spotifyOf(match[1] ?? '', match[2] ?? '');
}

/** The stored form of a link of either kind (null: not one). */
export function normalizeProfileLink(kind: ProfileLinkKind, input: string): string | null {
  return kind === 'instagram' ? normalizeInstagram(input) : normalizeSpotify(input);
}

/** The address of a stored handle. */
export function instagramUrl(handle: string): string {
  return `https://instagram.com/${handle}`;
}

/** The address of a stored `<type>:<id>`. */
export function spotifyUrl(link: string): string {
  const at = link.indexOf(':');
  return `https://open.spotify.com/${link.slice(0, at)}/${link.slice(at + 1)}`;
}

/** The links on the wire (`OwnProfile.links`, an opened card's `links`): only the ones set. */
export const profileLinksSchema = z.object({
  instagram: z.string().regex(INSTAGRAM_HANDLE_PATTERN, 'must be a stored Instagram handle').optional(),
  spotify: z.string().regex(SPOTIFY_LINK_PATTERN, 'must be a stored Spotify link').optional(),
});
export type ProfileLinks = z.infer<typeof profileLinksSchema>;

/** Which links the configuration has on (app_config `profile.links`; `GET /v1/config` `profileLinks`). */
export const profileLinksSwitchSchema = z.object({ instagram: z.boolean(), spotify: z.boolean() });
export type ProfileLinksSwitch = z.infer<typeof profileLinksSwitchSchema>;

/** Both on: the value when app_config holds none. */
export const PROFILE_LINKS_DEFAULT: ProfileLinksSwitch = { instagram: true, spotify: true };

/**
 * The links as a reader is given them: the stored values of the kinds the
 * configuration has on; undefined when none is left.
 */
export function shownProfileLinks(
  stored: { instagram?: string | null | undefined; spotify?: string | null | undefined },
  on: ProfileLinksSwitch,
): ProfileLinks | undefined {
  const out: ProfileLinks = {};
  if (on.instagram && stored.instagram) out.instagram = stored.instagram;
  if (on.spotify && stored.spotify) out.spotify = stored.spotify;
  return out.instagram === undefined && out.spotify === undefined ? undefined : out;
}
