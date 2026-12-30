import { z } from 'zod';

/**
 * The pictures the panel puts into the app (a season, the welcome, a page
 * with nothing on it yet): uploaded once into the library, then served by
 * the API at a path named by their content, so a phone and every cache in
 * between may keep one for good.
 *
 * A setting holds the path, never a whole address: the app asks the API host
 * it is talking to at that moment, so its pictures come wherever it does.
 */
const PICTURE_PATH = /^\/v1\/pictures\/([0-9a-f]{32})\.webp$/;

/** The last part of a picture's path. */
export const pictureFileSchema = z.string().regex(/^[0-9a-f]{32}\.webp$/);
export const picturePathSchema = z.string().regex(PICTURE_PATH, 'must be a picture of the library');

export function picturePath(hash: string): string {
  return `/v1/pictures/${hash}.webp`;
}

/** The hash a path of the library names; undefined: not such a path. */
export function pictureHashOf(path: string): string | undefined {
  return PICTURE_PATH.exec(path)?.[1];
}

/** Every library picture a setting's value names, wherever in it, with the JSON pointer of each place. */
export function picturesIn(value: unknown, pointer = ''): { pointer: string; hash: string }[] {
  if (typeof value === 'string') {
    const hash = pictureHashOf(value);
    return hash === undefined ? [] : [{ pointer, hash }];
  }
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, part]) => picturesIn(part, `${pointer}/${key}`));
}
