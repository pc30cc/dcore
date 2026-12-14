import { z } from 'zod';
import {
  IMAGE_MAX_BYTES,
  IMAGE_MAX_SIDE,
  IMAGE_MIN_BYTES,
  imageMimeSchema,
  type ImageMime,
  VOICE_MAX_BYTES,
  VOICE_MAX_MS,
  VOICE_MIN_BYTES,
  VOICE_MIN_MS,
  voiceMimeSchema,
  type VoiceMime,
} from '../../api/chat.js';
import type { KeyBuilder } from '../kv/keys.js';
import { jobId } from '../queues.js';

/**
 * A conversation's files: recordings (voice messages) and photos.
 *
 * The file lives in the private bucket under `m/<m>/<mediaId>` (`<m>` the
 * match), so a conversation's files go with it as one prefix. Uploading one
 * leaves an intent in kv-core, `cmd:<mediaId>` (JSON: uploader `u`, match
 * `m`, type `mt`, size `b`, a recording's length `ms`, when `t`, and `s`, the
 * message id, once it was sent), kept {@link MEDIA_INTENT_TTL_SECONDS}; a send within
 * {@link MEDIA_SEND_WINDOW_MS} of the upload is held to it, and the
 * `chat/media-orphan` job ({@link MEDIA_ORPHAN_DELAY_MS} after the upload)
 * deletes a file whose intent was never sent. An unsent voice message
 * leaves `cmx:<mediaId>` (withdrawn) until its file is deleted with the
 * body (`chat/unsend-clear`), so its link is refused at once.
 *
 * The message row holds the recording's id in `ref_id` and a small summary
 * in `body` (type and length, below), from which the wire's `media` is built.
 *
 * A recording a chat report's evidence names is copied to `e/<report>/<mediaId>`
 * when the evidence is taken, so the report keeps it however the
 * conversation ends; it goes with the report's evidence (its sweep).
 */

export function chatMediaKey(matchId: string, mediaId: string): string {
  return `m/${matchId}/${mediaId}`;
}

/** The largest recording a reader takes from storage (the server's limit on an upload). */
export const VOICE_RECORDING_MAX_BYTES = VOICE_MAX_BYTES;

/** The largest photo a reader takes from storage (an upload; what the send keeps is smaller). */
export const CHAT_IMAGE_MAX_BYTES = IMAGE_MAX_BYTES;

/** The largest file of either kind a reader takes from storage. */
export const CHAT_MEDIA_MAX_BYTES = Math.max(VOICE_MAX_BYTES, IMAGE_MAX_BYTES);

/** Every file of one conversation. */
export function chatMediaPrefix(matchId: string): string {
  return `m/${matchId}/`;
}

/** A report's copy of a recording its evidence names. */
export function evidenceMediaKey(reportId: string, mediaId: string): string {
  return `e/${reportId}/${mediaId}`;
}

/** Every recording of one report's evidence. */
export function evidenceMediaPrefix(reportId: string): string {
  return `e/${reportId}/`;
}

export function chatMediaKeys(keys: KeyBuilder) {
  return {
    intent: (mediaId: string) => keys.raw('cmd', mediaId),
    withdrawn: (mediaId: string) => keys.raw('cmx', mediaId),
  };
}

/** The upload link's life. */
export const MEDIA_UPLOAD_TTL_SECONDS = 15 * 60;
/** A recording is sent within this long of its upload, or not at all. */
export const MEDIA_SEND_WINDOW_MS = 100 * 60_000;
/** The orphan check runs after the send window, with a margin for a send in flight. */
export const MEDIA_ORPHAN_DELAY_MS = 120 * 60_000;
export const MEDIA_INTENT_TTL_SECONDS = 3 * 3_600;
/** A member's link to a recording. */
export const MEDIA_LINK_TTL_SECONDS = 10 * 60;
/** How many leading bytes the send reads to check a recording is the audio it claims to be. */
export const MEDIA_SNIFF_BYTES = 64;

const ID = z.string().regex(/^[1-9][0-9]{0,18}$/);

const intentBase = { u: ID, m: ID, t: z.number().int().nonnegative(), s: ID.optional() };

export const mediaIntentSchema = z.union([
  z.object({
    ...intentBase,
    mt: voiceMimeSchema,
    b: z.number().int().min(VOICE_MIN_BYTES).max(VOICE_MAX_BYTES),
    ms: z.number().int().min(VOICE_MIN_MS).max(VOICE_MAX_MS),
  }),
  z.object({
    ...intentBase,
    mt: imageMimeSchema,
    b: z.number().int().min(IMAGE_MIN_BYTES).max(IMAGE_MAX_BYTES),
    /** The re-encoded copy that took the upload's place (its size and summary), once the send made it. */
    p: z
      .object({
        b: z.number().int().positive().max(IMAGE_MAX_BYTES),
        w: z.number().int().min(1).max(IMAGE_MAX_SIDE),
        h: z.number().int().min(1).max(IMAGE_MAX_SIDE),
        bh: z.string().min(6).max(64),
      })
      .optional(),
  }),
]);
export type MediaIntent = z.infer<typeof mediaIntentSchema>;
export type VoiceIntent = Extract<MediaIntent, { ms: number }>;
export type ImageIntent = Exclude<MediaIntent, VoiceIntent>;

/** Whether an intent is a recording's (else a photo's). */
export function isVoiceIntent(intent: MediaIntent): intent is VoiceIntent {
  return 'ms' in intent;
}

/** A stored intent, or null for one that is missing or not one. */
export function parseMediaIntent(raw: string | null | undefined): MediaIntent | null {
  if (!raw) return null;
  try {
    const parsed = mediaIntentSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

// ─── The message body ─────────────────────────────────────────────────────

const voiceBodySchema = z.strictObject({
  v: z.literal(1),
  mt: voiceMimeSchema,
  ms: z.number().int().min(VOICE_MIN_MS).max(VOICE_MAX_MS),
});

export interface VoiceSummary {
  mime: VoiceMime;
  durationMs: number;
}

export function encodeVoiceBody(summary: VoiceSummary): string {
  return JSON.stringify({ v: 1, mt: summary.mime, ms: summary.durationMs });
}

/** The summary of a stored voice message, or null for a body that is not one (removed, or never written). */
export function decodeVoiceBody(body: string | null | undefined): VoiceSummary | null {
  if (!body) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return null;
  }
  const parsed = voiceBodySchema.safeParse(raw);
  return parsed.success ? { mime: parsed.data.mt, durationMs: parsed.data.ms } : null;
}

const imageBodySchema = z.strictObject({
  v: z.literal(1),
  mt: z.literal('image/webp'),
  w: z.number().int().min(1).max(IMAGE_MAX_SIDE),
  h: z.number().int().min(1).max(IMAGE_MAX_SIDE),
  bh: z.string().min(6).max(64),
  /** A view-once photo (also flag 16 on the row). */
  vo: z.literal(1).optional(),
});

/** A photo message as it is kept: the re-encoded copy's type and size, and its placeholder. */
export interface ImageSummary {
  mime: 'image/webp';
  width: number;
  height: number;
  blurhash: string;
  /** A view-once photo: its size and placeholder never leave the server. */
  viewOnce?: true | undefined;
}

export function encodeImageBody(summary: ImageSummary): string {
  const body: Record<string, unknown> = { v: 1, mt: summary.mime, w: summary.width, h: summary.height, bh: summary.blurhash };
  if (summary.viewOnce) body['vo'] = 1;
  return JSON.stringify(body);
}

/** The summary of a stored photo message, or null for a body that is not one (removed, or never written). */
export function decodeImageBody(body: string | null | undefined): ImageSummary | null {
  if (!body) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return null;
  }
  const parsed = imageBodySchema.safeParse(raw);
  if (!parsed.success) return null;
  const summary: ImageSummary = { mime: parsed.data.mt, width: parsed.data.w, height: parsed.data.h, blurhash: parsed.data.bh };
  if (parsed.data.vo === 1) summary.viewOnce = true;
  return summary;
}

/** The type of a stored message's file (a recording's or a photo's), or null for a body that names none. */
export function mediaMimeOf(body: string | null | undefined): VoiceMime | 'image/webp' | null {
  return decodeVoiceBody(body)?.mime ?? decodeImageBody(body)?.mime ?? null;
}

// ─── The file ─────────────────────────────────────────────────────────────

function ascii(bytes: Uint8Array, at: number, text: string): boolean {
  if (bytes.length < at + text.length) return false;
  for (let i = 0; i < text.length; i += 1) if (bytes[at + i] !== text.charCodeAt(i)) return false;
  return true;
}

/**
 * Whether a file's first bytes are the container its type names: an MPEG-4
 * file starts with an `ftyp` box (its size, then `ftyp`), an Ogg stream with
 * `OggS`. Not a full check of the audio: the app plays it with the
 * platform's own decoder, which refuses anything else.
 */
export function audioContainerMatches(mime: VoiceMime, head: Uint8Array): boolean {
  if (mime === 'audio/mp4') return ascii(head, 4, 'ftyp');
  return ascii(head, 0, 'OggS');
}

/**
 * A photo's format by its first bytes (JPEG's SOI marker, WebP's RIFF
 * header), or null for anything else. The decoder only ever sees these two:
 * libvips would also open SVG, PDF, TIFF and others.
 */
export function imageFormatOf(head: Uint8Array): ImageMime | null {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (ascii(head, 0, 'RIFF') && ascii(head, 8, 'WEBP')) return 'image/webp';
  return null;
}

// ─── Jobs ─────────────────────────────────────────────────────────────────

export const chatMediaJobNames = { orphan: 'media-orphan', purge: 'media-purge', evidencePurge: 'evidence-media-purge' } as const;
export const chatMediaJobIds = {
  orphan: (mediaId: string) => jobId('media-orphan', mediaId),
  purge: (matchId: string) => jobId('media-purge', matchId),
  evidencePurge: (reportId: string) => jobId('evidence-media-purge', reportId),
};
export const evidenceMediaPurgeJobSchema = z.object({ reportId: ID });
export const mediaOrphanJobSchema = z.object({ matchId: ID, mediaId: ID });
export type MediaOrphanJob = z.infer<typeof mediaOrphanJobSchema>;
