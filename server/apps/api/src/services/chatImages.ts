import { IMAGE_MAX_SIDE, IMAGE_MIN_SIDE } from '@app/shared';
import { imageFormatOf, type ImageSummary } from '@app/shared/server';
import { encode as encodeBlurhash } from 'blurhash';
import sharp from 'sharp';

/**
 * A photo sent in a chat, from the uploaded file to what the other person
 * fetches: turned upright (EXIF orientation applied), scaled down to fit
 * {@link IMAGE_MAX_SIDE}, re-encoded as WebP with no metadata at all (no
 * EXIF, so no position, camera or time; no XMP; no ICC profile, the pixels
 * converted to sRGB), and a blurhash for the bubble while it loads. The other
 * person's phone never decodes the uploaded bytes themselves.
 *
 * Only JPEG and WebP are decoded, recognised by their bytes before the
 * decoder sees them (libvips would also open SVG, PDF, TIFF and others).
 * Each photo is a few hundred milliseconds of one thread at most, so a
 * process prepares a few at a time ({@link ChatImagePreparer}).
 */

/** A phone's largest photos are 200 megapixels; the app sends at most 1600 px a side, so anything this large is not from it. */
export const CHAT_IMAGE_MAX_PIXELS = 50_000_000;
const WEBP_QUALITY = 80;

// libvips' own cache keeps decoded images for reuse; nothing here reads a photo twice.
sharp.cache(false);

export type ChatImageRefusal = 'format' | 'decode' | 'too_large' | 'too_small';

export class ChatImageError extends Error {
  readonly reason: ChatImageRefusal;

  constructor(reason: ChatImageRefusal, cause?: unknown) {
    super(`chat photo not usable: ${reason}`, cause === undefined ? undefined : { cause });
    this.name = 'ChatImageError';
    this.reason = reason;
  }
}

export interface PreparedChatImage extends ImageSummary {
  body: Buffer;
}

export async function prepareChatImage(input: Uint8Array): Promise<PreparedChatImage> {
  const format = imageFormatOf(input.subarray(0, 16));
  if (!format) throw new ChatImageError('format');
  const open = () => sharp(input, { failOn: 'error', limitInputPixels: CHAT_IMAGE_MAX_PIXELS, autoOrient: true });
  let meta;
  try {
    meta = await open().metadata();
  } catch (error) {
    const tooLarge = error instanceof Error && /pixel limit/i.test(error.message);
    throw new ChatImageError(tooLarge ? 'too_large' : 'decode', error);
  }
  if (`image/${meta.format}` !== format) throw new ChatImageError('format');
  const width = meta.autoOrient?.width ?? meta.width;
  const height = meta.autoOrient?.height ?? meta.height;
  if (!width || !height) throw new ChatImageError('decode');
  if (width * height > CHAT_IMAGE_MAX_PIXELS) throw new ChatImageError('too_large');
  if (Math.min(width, height) < IMAGE_MIN_SIDE) throw new ChatImageError('too_small');

  try {
    // No keepMetadata/withMetadata: the encoder writes pixels only.
    const { data, info } = await open()
      .resize({ width: IMAGE_MAX_SIDE, height: IMAGE_MAX_SIDE, fit: 'inside', withoutEnlargement: true })
      .toColourspace('srgb')
      .webp({ quality: WEBP_QUALITY, effort: 4 })
      .toBuffer({ resolveWithObject: true });
    const bw = info.width >= info.height ? 32 : Math.max(8, Math.round((32 * info.width) / info.height));
    const bh = info.width >= info.height ? Math.max(8, Math.round((32 * info.height) / info.width)) : 32;
    const small = await sharp(data).resize(bw, bh, { fit: 'fill' }).flatten({ background: '#ffffff' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const blurhash = encodeBlurhash(
      new Uint8ClampedArray(small.data.buffer, small.data.byteOffset, small.data.length),
      small.info.width,
      small.info.height,
      info.width >= info.height ? 4 : 3,
      info.width >= info.height ? 3 : 4,
    );
    return { body: data, mime: 'image/webp', width: info.width, height: info.height, blurhash };
  } catch (error) {
    throw new ChatImageError('decode', error);
  }
}

/**
 * At most {@link limit} photos prepared at once in this process; the rest
 * wait their turn, up to {@link waitMs}, then are refused (the app retries).
 */
export class ChatImagePreparer {
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(
    private readonly limit = 2,
    private readonly waitMs = 10_000,
  ) {}

  /** Null when no turn came in time. */
  async prepare(input: Uint8Array): Promise<PreparedChatImage | null> {
    if (!(await this.turn())) return null;
    try {
      return await prepareChatImage(input);
    } finally {
      this.running -= 1;
      this.waiting.shift()?.();
    }
  }

  private turn(): Promise<boolean> {
    if (this.running < this.limit) {
      this.running += 1;
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const go = () => {
        clearTimeout(timer);
        this.running += 1;
        resolve(true);
      };
      const timer = setTimeout(() => {
        const at = this.waiting.indexOf(go);
        if (at >= 0) this.waiting.splice(at, 1);
        resolve(false);
      }, this.waitMs);
      this.waiting.push(go);
    });
  }
}
