import { z } from 'zod';
import { VOICE_MIN_BYTES, voiceMimeSchema, type VoiceMime } from '../../api/chat.js';
import { VOICE_PROMPT_MAX_BYTES, VOICE_PROMPT_MAX_MS, VOICE_PROMPT_MIN_MS } from '../../api/me.js';
import type { KeyBuilder } from '../kv/keys.js';
import { jobId } from '../queues.js';

/**
 * Voice prompts: a profile prompt answered with a recording.
 *
 * The app uploads to the private bucket, `vu/<owner>/<mediaId>` (`<owner>`
 * the account's public id, so every file of an account is one prefix and no
 * internal id reaches a link), leaving an intent in kv-core,
 * `vpi:<mediaId>` (JSON: uploader `u`, type `mt`, size `b`, length `ms`,
 * when `t`), kept {@link VOICE_PROMPT_INTENT_TTL_SECONDS}. The profile edit
 * that names it within {@link VOICE_PROMPT_SET_WINDOW_MS} checks the file
 * (its size and container), copies it to the media bucket at
 * `vp/<owner>/<mediaId>` (behind the CDN; only signed links reach it) and
 * stores the id, type and length on the prompt's row. Cards and the
 * account's own view link the copy; other people get it only once a
 * moderator approved the prompt.
 *
 * `photo/voice-prompt-sweep` deletes what no prompt names: the upload
 * ({@link VOICE_PROMPT_SWEEP_DELAY_MS} after the ticket) and a recording a
 * later edit replaced or removed. The account purge deletes both prefixes.
 */

export const VOICE_PROMPT_UPLOAD_TTL_SECONDS = 15 * 60;
/** A recording is set on a prompt within this long of its upload, or not at all. */
export const VOICE_PROMPT_SET_WINDOW_MS = 100 * 60_000;
export const VOICE_PROMPT_INTENT_TTL_SECONDS = 3 * 3_600;
/** The sweep of an upload runs after its set window. */
export const VOICE_PROMPT_SWEEP_DELAY_MS = 120 * 60_000;
export const VOICE_PROMPT_CACHE_CONTROL = 'public, max-age=31536000, immutable';
/** The largest recording a reader takes from storage. */
export const VOICE_PROMPT_READ_MAX_BYTES = VOICE_PROMPT_MAX_BYTES;

export function voicePromptUploadKey(owner: string, mediaId: string): string {
  return `vu/${owner}/${mediaId}`;
}

export function voicePromptKey(owner: string, mediaId: string): string {
  return `vp/${owner}/${mediaId}`;
}

/** Every file of one account: its uploads (private bucket) and its recordings (media bucket). */
export function voicePromptPrefixes(owner: string): { uploads: string; recordings: string } {
  return { uploads: `vu/${owner}/`, recordings: `vp/${owner}/` };
}

export function voicePromptKeys(keys: KeyBuilder) {
  return { intent: (mediaId: string) => keys.raw('vpi', mediaId) };
}

export const voicePromptIntentSchema = z.object({
  u: z.string().regex(/^[1-9][0-9]{0,18}$/),
  mt: voiceMimeSchema,
  b: z.number().int().min(VOICE_MIN_BYTES).max(VOICE_PROMPT_MAX_BYTES),
  ms: z.number().int().min(VOICE_PROMPT_MIN_MS).max(VOICE_PROMPT_MAX_MS),
  t: z.number().int().nonnegative(),
});
export type VoicePromptIntent = z.infer<typeof voicePromptIntentSchema>;

export function parseVoicePromptIntent(raw: string | null | undefined): VoicePromptIntent | null {
  if (!raw) return null;
  try {
    const parsed = voicePromptIntentSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** profile_prompts.audio_mt: the recording's type as stored. */
const MIME_CODES: Record<VoiceMime, number> = { 'audio/mp4': 1, 'audio/ogg': 2 };

export function voiceMimeCode(mime: VoiceMime): number {
  return MIME_CODES[mime];
}

export function voiceMimeOf(code: number | null | undefined): VoiceMime | undefined {
  return code === 1 ? 'audio/mp4' : code === 2 ? 'audio/ogg' : undefined;
}

const ID = z.string().regex(/^[1-9][0-9]{0,18}$/);

/** `photo/voice-prompt-sweep`: delete the upload, and the recording unless a prompt of the account names it. */
export const voicePromptSweepJobSchema = z.object({ userId: ID, mediaId: ID });
export type VoicePromptSweepJob = z.infer<typeof voicePromptSweepJobSchema>;

export const voicePromptJobIds = {
  /** After the upload's set window. */
  upload: (mediaId: string) => jobId('voice-prompt-sweep', mediaId, 'upload'),
  /** Once an edit replaced or removed it. */
  dropped: (mediaId: string) => jobId('voice-prompt-sweep', mediaId, 'dropped'),
};
