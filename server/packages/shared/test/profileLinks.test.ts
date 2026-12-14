import { describe, expect, it } from 'vitest';
import { appConfigFallbacks, appConfigKeys, parseAppConfig } from '../src/appConfig.js';
import { configSchema } from '../src/api/config.js';
import { openedProfileCardSchema, ownProfileSchema, profileCardSchema } from '../src/api/common.js';
import { profilePatchSchema } from '../src/api/me.js';
import {
  INSTAGRAM_HANDLE_PATTERN,
  PROFILE_LINK_INPUT_MAX,
  SPOTIFY_LINK_PATTERN,
  instagramUrl,
  isInstagramHandle,
  isSpotifyLink,
  normalizeInstagram,
  normalizeProfileLink,
  normalizeSpotify,
  profileLinksSchema,
  shownProfileLinks,
  spotifyUrl,
} from '../src/profileLinks.js';

const TRACK = '4uLU6hMCjMI75M1A2tKUQC';

describe('Instagram', () => {
  it('takes a handle as typed, with @, or as an address, and keeps it in lower case', () => {
    const forms = [
      'sara.k_92',
      '@sara.k_92',
      '  @Sara.K_92  ',
      'SARA.K_92',
      'instagram.com/sara.k_92',
      'instagram.com/sara.k_92/',
      'www.instagram.com/sara.k_92',
      'm.instagram.com/sara.k_92',
      'http://instagram.com/sara.k_92',
      'https://instagram.com/sara.k_92',
      'https://www.instagram.com/Sara.K_92/',
      'HTTPS://WWW.INSTAGRAM.COM/sara.k_92',
      'https://www.instagram.com/sara.k_92?igsh=MWd2ZXQ1bnNhZnR4&utm_source=qr',
      'https://www.instagram.com/sara.k_92/?hl=en',
      'https://www.instagram.com/sara.k_92#top',
      'https://instagram.com/sara.k_92/reels/',
      'https://instagram.com//sara.k_92',
    ];
    for (const form of forms) expect(normalizeInstagram(form), form).toBe('sara.k_92');
    expect(normalizeInstagram('a')).toBe('a');
    expect(normalizeInstagram('_')).toBe('_');
    expect(normalizeInstagram('a'.repeat(30))).toBe('a'.repeat(30));
    expect(normalizeInstagram('a.b.c_1')).toBe('a.b.c_1');
  });

  it('refuses the pages of the site, a missing handle and other hosts', () => {
    const refused = [
      'https://www.instagram.com/p/C1a2b3c4d5e/',
      'https://www.instagram.com/reel/C1a2b3c4d5e/',
      'https://www.instagram.com/reels/C1a2b3c4d5e/',
      'https://www.instagram.com/stories/sara.k_92/3141592653589793238/',
      'https://www.instagram.com/explore/tags/tehran/',
      'https://www.instagram.com/accounts/login/',
      'https://www.instagram.com/tv/C1a2b3c4d5e/',
      'https://www.instagram.com/direct/inbox/',
      'instagram.com/P/abc',
      'https://www.instagram.com/',
      'https://www.instagram.com',
      'instagram.com?x=1',
      'https://instagram.com/#sara',
      'https://instagram.com.evil.example/sara',
      'https://evil.example/instagram.com/sara',
      'https://notinstagram.com/sara',
      'ftp://instagram.com/sara',
      'https://www.facebook.com/sara',
      'https://instagr.am/sara',
    ];
    for (const form of refused) expect(normalizeInstagram(form), form).toBeNull();
  });

  it('holds the handle to its format', () => {
    const refused = ['', '   ', '@', '@@sara', '.sara', 'sara.', 'sa..ra', 'sara k', 'sara-k', 'sara!', 'سارا', 'a'.repeat(31), '@' + 'a'.repeat(31), 'sara/k', 'sara@k'];
    for (const form of refused) expect(normalizeInstagram(form), JSON.stringify(form)).toBeNull();
  });

  it('refuses an input longer than the guard before parsing it', () => {
    const long = `https://www.instagram.com/sara.k_92?${'x'.repeat(PROFILE_LINK_INPUT_MAX)}`;
    expect(long.length).toBeGreaterThan(PROFILE_LINK_INPUT_MAX);
    expect(normalizeInstagram(long)).toBeNull();
    expect(normalizeInstagram(`${' '.repeat(PROFILE_LINK_INPUT_MAX)}sara`)).toBeNull();
    const prefix = 'https://www.instagram.com/sara.k_92?';
    const fits = `${prefix}${'x'.repeat(PROFILE_LINK_INPUT_MAX - prefix.length)}`;
    expect(fits.length).toBe(PROFILE_LINK_INPUT_MAX);
    expect(normalizeInstagram(fits)).toBe('sara.k_92');
  });

  it('matches the stored pattern exactly where the normalizer does', () => {
    for (const ok of ['a', '_', '1', 'a.b', 'a_b.c', 'a'.repeat(30), '_.a']) expect(INSTAGRAM_HANDLE_PATTERN.test(ok), ok).toBe(true);
    for (const bad of ['', '.', '.a', 'a.', 'a..b', 'A', 'a b', 'a'.repeat(31), 'a-b']) expect(isInstagramHandle(bad), bad).toBe(false);
  });
});

describe('Spotify', () => {
  it('takes an open.spotify.com address or a spotify: URI of the five kinds', () => {
    const forms: [string, string][] = [
      [`https://open.spotify.com/track/${TRACK}`, `track:${TRACK}`],
      [`https://open.spotify.com/track/${TRACK}?si=a1b2c3d4e5f64a7b`, `track:${TRACK}`],
      [`https://open.spotify.com/track/${TRACK}/`, `track:${TRACK}`],
      [`https://open.spotify.com/track/${TRACK}#x`, `track:${TRACK}`],
      [`http://open.spotify.com/track/${TRACK}`, `track:${TRACK}`],
      [`open.spotify.com/track/${TRACK}`, `track:${TRACK}`],
      [`  https://open.spotify.com/track/${TRACK}  `, `track:${TRACK}`],
      [`HTTPS://OPEN.SPOTIFY.COM/TRACK/${TRACK}`, `track:${TRACK}`],
      [`https://open.spotify.com/intl-de/track/${TRACK}`, `track:${TRACK}`],
      [`https://open.spotify.com/intl-pt-BR/track/${TRACK}?si=x`, `track:${TRACK}`],
      [`https://open.spotify.com/intl-en-gb/album/${TRACK}`, `album:${TRACK}`],
      ['https://open.spotify.com/artist/0OdUWJ0sBjDrqHygGUXeCF', 'artist:0OdUWJ0sBjDrqHygGUXeCF'],
      ['https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=1', 'playlist:37i9dQZF1DXcBWIGoYBM5M'],
      ['https://open.spotify.com/user/Sara.K-92_x', 'user:Sara.K-92_x'],
      ['https://open.spotify.com/user/spotify', 'user:spotify'],
      [`spotify:track:${TRACK}`, `track:${TRACK}`],
      [`SPOTIFY:Track:${TRACK}`, `track:${TRACK}`],
      ['spotify:artist:0OdUWJ0sBjDrqHygGUXeCF', 'artist:0OdUWJ0sBjDrqHygGUXeCF'],
      ['spotify:album:1DFixLWuPkv3KT3TnV35m3', 'album:1DFixLWuPkv3KT3TnV35m3'],
      ['spotify:playlist:37i9dQZF1DXcBWIGoYBM5M', 'playlist:37i9dQZF1DXcBWIGoYBM5M'],
      ['spotify:user:SaraK', 'user:SaraK'],
    ];
    for (const [input, stored] of forms) expect(normalizeSpotify(input), input).toBe(stored);
  });

  it('refuses other kinds, bad ids and other addresses', () => {
    const refused = [
      `https://open.spotify.com/episode/${TRACK}`,
      `https://open.spotify.com/show/${TRACK}`,
      `https://open.spotify.com/audiobook/${TRACK}`,
      `spotify:episode:${TRACK}`,
      `spotify:show:${TRACK}`,
      `https://open.spotify.com/embed/track/${TRACK}`,
      `https://open.spotify.com/track/${TRACK}/extra`,
      `https://open.spotify.com/track/${TRACK.slice(0, 21)}`,
      `https://open.spotify.com/track/${TRACK}x`,
      `https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKU-C`,
      `spotify:track:${TRACK.slice(0, 21)}`,
      `https://open.spotify.com/intl-deu/track/${TRACK}`,
      `https://open.spotify.com/intl-/track/${TRACK}`,
      `https://open.spotify.com/user/${'a'.repeat(65)}`,
      'https://open.spotify.com/user/sara k',
      'https://open.spotify.com/user/sara!',
      'https://open.spotify.com/user/',
      'https://open.spotify.com/',
      'https://spotify.link/AbCdEf123',
      `https://play.spotify.com/track/${TRACK}`,
      `https://open.spotify.com.evil.example/track/${TRACK}`,
      `https://evil.example/open.spotify.com/track/${TRACK}`,
      `ftp://open.spotify.com/track/${TRACK}`,
      `track:${TRACK}`,
      TRACK,
      'spotify:user:sara:playlist:37i9dQZF1DXcBWIGoYBM5M',
      'spotify:user:',
      '',
      '   ',
    ];
    for (const form of refused) expect(normalizeSpotify(form), form).toBeNull();
  });

  it('keeps the case of a user id and refuses an input longer than the guard', () => {
    expect(normalizeSpotify('https://open.spotify.com/user/AbC.dEf')).toBe('user:AbC.dEf');
    expect(normalizeSpotify(`https://open.spotify.com/track/${TRACK}?si=${'x'.repeat(PROFILE_LINK_INPUT_MAX)}`)).toBeNull();
  });

  it('matches the stored pattern exactly where the normalizer does', () => {
    for (const ok of [`track:${TRACK}`, `album:${TRACK}`, `artist:${TRACK}`, `playlist:${TRACK}`, 'user:a', `user:${'A'.repeat(64)}`, 'user:a.b_c-d']) {
      expect(SPOTIFY_LINK_PATTERN.test(ok), ok).toBe(true);
    }
    for (const bad of [`episode:${TRACK}`, `track:${TRACK}x`, 'track:short', 'user:', `user:${'a'.repeat(65)}`, 'user:a b', `Track:${TRACK}`]) {
      expect(isSpotifyLink(bad), bad).toBe(false);
    }
  });
});

describe('the links on the wire', () => {
  it('builds the addresses back from the stored forms', () => {
    expect(instagramUrl('sara.k_92')).toBe('https://instagram.com/sara.k_92');
    expect(spotifyUrl(`track:${TRACK}`)).toBe(`https://open.spotify.com/track/${TRACK}`);
    expect(spotifyUrl('user:AbC.dEf')).toBe('https://open.spotify.com/user/AbC.dEf');
    expect(normalizeProfileLink('instagram', '@Sara')).toBe('sara');
    expect(normalizeProfileLink('spotify', `spotify:track:${TRACK}`)).toBe(`track:${TRACK}`);
  });

  it('shows only the stored values of the kinds turned on', () => {
    const stored = { instagram: 'sara', spotify: `track:${TRACK}` };
    expect(shownProfileLinks(stored, { instagram: true, spotify: true })).toEqual(stored);
    expect(shownProfileLinks(stored, { instagram: false, spotify: true })).toEqual({ spotify: `track:${TRACK}` });
    expect(shownProfileLinks(stored, { instagram: false, spotify: false })).toBeUndefined();
    expect(shownProfileLinks({ instagram: null, spotify: undefined }, { instagram: true, spotify: true })).toBeUndefined();
  });

  it('holds the shapes: stored forms only, on the opened card and the own profile, never on a list card', () => {
    expect(profileLinksSchema.safeParse({ instagram: 'sara', spotify: `track:${TRACK}` }).success).toBe(true);
    expect(profileLinksSchema.safeParse({ instagram: '@sara' }).success).toBe(false);
    expect(profileLinksSchema.safeParse({ spotify: `https://open.spotify.com/track/${TRACK}` }).success).toBe(false);
    expect('links' in openedProfileCardSchema.shape).toBe(true);
    expect('links' in ownProfileSchema.shape).toBe(true);
    expect('links' in profileCardSchema.shape).toBe(false);
  });

  it('takes a body with a link to set, one to remove, or none', () => {
    expect(profilePatchSchema.parse({ links: { instagram: '@sara', spotify: null } }).links).toEqual({ instagram: '@sara', spotify: null });
    expect(profilePatchSchema.parse({ links: {} }).links).toEqual({});
    expect(profilePatchSchema.safeParse({ links: { instagram: 5 } }).success).toBe(false);
  });

  it('turns both on when app_config holds no row, and serves the switch in the config document', () => {
    expect(appConfigKeys).toContain('profile.links');
    expect(appConfigFallbacks['profile.links']).toEqual({ instagram: true, spotify: true });
    expect('profileLinks' in configSchema.shape).toBe(true);
    // Every other key missing still throws, naming them; profile.links is never among them.
    expect(() => parseAppConfig([])).toThrow(/app_config is missing/);
    expect(() => parseAppConfig([])).not.toThrow(/profile\.links/);
  });
});
