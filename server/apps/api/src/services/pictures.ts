import { createHash } from 'node:crypto';
import { PICTURE_LIMITS, type PictureUploadMime } from '@app/shared';
import { imageFormatOf } from '@app/shared/server';
import { encode as encodeBlurhash } from 'blurhash';
import sharp from 'sharp';

/**
 * A picture of the panel's library: from the uploaded file to what phones
 * fetch. Turned upright, scaled down to fit, re-encoded as WebP with no
 * metadata at all (no position, camera or time), and named by its content.
 * Only JPEG, PNG and WebP are decoded, recognised by their bytes before the
 * decoder sees them (libvips would also open SVG, PDF, TIFF and others).
 */

const MAX_PIXELS = 60_000_000;
/** The first quality whose result is small enough for a phone on mobile data; the last one is taken as it comes. */
const QUALITIES = [82, 74, 64] as const;
const GOOD_BYTES = 450 * 1024;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export type PictureRefusal = 'format' | 'unreadable' | 'too_large' | 'too_small';

export class PictureError extends Error {
  readonly reason: PictureRefusal;

  constructor(reason: PictureRefusal, cause?: unknown) {
    super(`picture not usable: ${reason}`, cause === undefined ? undefined : { cause });
    this.name = 'PictureError';
    this.reason = reason;
  }
}

export interface PreparedPicture {
  /** The first half of the bytes' SHA-256, in hex. */
  hash: string;
  width: number;
  height: number;
  blurhash: string;
  data: Buffer;
}

function formatOf(input: Uint8Array): PictureUploadMime | null {
  return PNG.every((byte, i) => input[i] === byte) ? 'image/png' : imageFormatOf(input.subarray(0, 16));
}

export async function preparePicture(input: Uint8Array): Promise<PreparedPicture> {
  const format = formatOf(input);
  if (!format) throw new PictureError('format');
  const open = () => sharp(input, { failOn: 'error', limitInputPixels: MAX_PIXELS, autoOrient: true });
  let meta;
  try {
    meta = await open().metadata();
  } catch (error) {
    throw new PictureError(error instanceof Error && /pixel limit/i.test(error.message) ? 'too_large' : 'unreadable', error);
  }
  if (`image/${meta.format}` !== format) throw new PictureError('format');
  const side = Math.min(meta.width ?? 0, meta.height ?? 0);
  if (side < PICTURE_LIMITS.minSide) throw new PictureError('too_small');

  try {
    const pixels = await open()
      .resize({ width: PICTURE_LIMITS.width, height: PICTURE_LIMITS.height, fit: 'inside', withoutEnlargement: true })
      .toColourspace('srgb')
      .png({ compressionLevel: 1 })
      .toBuffer({ resolveWithObject: true });
    let data: Buffer = Buffer.alloc(0);
    for (const quality of QUALITIES) {
      // No keepMetadata/withMetadata: the encoder writes pixels only.
      data = await sharp(pixels.data).webp({ quality, effort: 5 }).toBuffer();
      if (data.length <= GOOD_BYTES) break;
    }
    return {
      hash: createHash('sha256').update(data).digest('hex').slice(0, 32),
      width: pixels.info.width,
      height: pixels.info.height,
      blurhash: await blurhashOf(data, pixels.info.width, pixels.info.height),
      data,
    };
  } catch (error) {
    throw new PictureError('unreadable', error);
  }
}

async function blurhashOf(data: Buffer, width: number, height: number): Promise<string> {
  const wide = width >= height;
  const small = await sharp(data)
    .resize(wide ? 32 : Math.max(8, Math.round((32 * width) / height)), wide ? Math.max(8, Math.round((32 * height) / width)) : 32, { fit: 'fill' })
    .flatten({ background: '#ffffff' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return encodeBlurhash(new Uint8ClampedArray(small.data.buffer, small.data.byteOffset, small.data.length), small.info.width, small.info.height, wide ? 4 : 3, wide ? 3 : 4);
}

/**
 * The pictures this process has served lately, so a new season's picture that
 * every phone asks for at once is one read of the database: at most
 * `maxBytes` of them, the one asked for longest ago goes first, and requests
 * for one that is being read wait for that read.
 */
export class PictureShelf {
  private readonly held = new Map<string, Buffer>();
  private readonly reading = new Map<string, Promise<Buffer | null>>();
  private bytes = 0;

  constructor(
    private readonly read: (hash: string) => Promise<Buffer | null>,
    private readonly maxBytes = 24 * 1024 * 1024,
  ) {}

  get(hash: string): Promise<Buffer | null> {
    const held = this.held.get(hash);
    if (held) {
      this.held.delete(hash);
      this.held.set(hash, held);
      return Promise.resolve(held);
    }
    let reading = this.reading.get(hash);
    if (!reading) {
      reading = this.read(hash)
        .then((data) => {
          if (data) this.put(hash, data);
          return data;
        })
        .finally(() => this.reading.delete(hash));
      this.reading.set(hash, reading);
    }
    return reading;
  }

  forget(hash: string): void {
    this.bytes -= this.held.get(hash)?.length ?? 0;
    this.held.delete(hash);
  }

  private put(hash: string, data: Buffer): void {
    if (data.length > this.maxBytes) return;
    this.held.set(hash, data);
    this.bytes += data.length;
    for (const [oldest, bytes] of this.held) {
      if (this.bytes <= this.maxBytes) break;
      this.held.delete(oldest);
      this.bytes -= bytes.length;
    }
  }
}
