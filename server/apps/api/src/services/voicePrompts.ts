import { wireTime, type VoicePromptTicket, type VoicePromptUpload } from '@app/shared';
import {
  audioContainerMatches,
  MEDIA_SNIFF_BYTES,
  parseVoicePromptIntent,
  VOICE_PROMPT_CACHE_CONTROL,
  VOICE_PROMPT_INTENT_TTL_SECONDS,
  VOICE_PROMPT_READ_MAX_BYTES,
  VOICE_PROMPT_SET_WINDOW_MS,
  VOICE_PROMPT_SWEEP_DELAY_MS,
  VOICE_PROMPT_UPLOAD_TTL_SECONDS,
  voiceMimeCode,
  voicePromptJobIds,
  voicePromptKey,
  voicePromptKeys,
  voicePromptUploadKey,
  type MediaStore,
  type VoicePromptIntent,
} from '@app/shared/server';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { nextId } from '../auth/sessions.js';
import { HttpProblem } from '../lib/problem.js';

/** A recording checked and copied for a prompt: what its row stores. */
export interface ClaimedRecording {
  id: string;
  mt: number;
  ms: number;
}

function unavailable(cause: unknown): HttpProblem {
  return new HttpProblem('service_unavailable', { detail: 'Send the request again in a moment.', headers: { 'retry-after': '2' }, cause });
}

function uploadMissing(pointer: string, message: string): HttpProblem {
  return new HttpProblem('upload_missing', { detail: message, errors: [{ in: 'body', pointer, code: 'upload_missing', message }] });
}

/**
 * Voice prompts' recordings (see the shared `voicePrompts` module): the
 * upload ticket, and the check and copy a profile edit makes before it
 * stores a recording on a prompt. No database statement.
 */
export class VoicePromptRecordings {
  constructor(
    private readonly app: FastifyInstance,
    private readonly log: FastifyBaseLogger,
  ) {}

  private store(): MediaStore {
    if (!this.app.media) {
      throw new HttpProblem('service_unavailable', { detail: 'Voice prompts are not available; try again shortly.', headers: { 'retry-after': '30' } });
    }
    return this.app.media;
  }

  private owner(userId: string): string {
    return this.app.publicIds.user.encode(userId);
  }

  /** A presigned PUT for one recording, held to its type, size and length; the upload is swept after its set window. */
  async ticket(userId: string, req: VoicePromptUpload): Promise<VoicePromptTicket> {
    const { app } = this;
    const store = this.store();
    const mediaId = nextId(app);
    const intent: VoicePromptIntent = { u: userId, mt: req.mime, b: req.bytes, ms: req.durationMs, t: Date.now() };
    await app.redis.set(voicePromptKeys(app.keys).intent(mediaId), JSON.stringify(intent), 'EX', VOICE_PROMPT_INTENT_TTL_SECONDS).catch((error: unknown) => {
      throw unavailable(error);
    });
    const upload = await store.storage.presignPut({
      bucket: store.privateBucket,
      key: voicePromptUploadKey(this.owner(userId), mediaId),
      contentType: req.mime,
      contentLength: req.bytes,
      expiresInSeconds: VOICE_PROMPT_UPLOAD_TTL_SECONDS,
    });
    await app.jobs
      .add('photo', 'voice-prompt-sweep', voicePromptJobIds.upload(mediaId), { userId, mediaId }, { delayMs: VOICE_PROMPT_SWEEP_DELAY_MS, attempts: 5, backoffMs: 60_000 })
      // Not fatal: an upload never set then waits for the account's purge.
      .catch((error: unknown) => this.log.error({ err: error }, 'voice prompt: upload sweep not queued'));
    return { mediaId, upload: { url: upload.url, method: 'PUT', headers: upload.headers, expiresAt: wireTime(upload.expiresAt.getTime()) } };
  }

  /**
   * The recording an edit names: uploaded by this account within its set
   * window, the stored file the size announced and of its container. It is
   * copied to the media bucket (a retry copies it again: same key, same
   * bytes); the row the edit then writes is what keeps it. A file that is
   * something else is deleted with its intent.
   */
  async claim(userId: string, mediaId: string, pointer: string): Promise<ClaimedRecording> {
    const { app } = this;
    const store = this.store();
    const intentKey = voicePromptKeys(app.keys).intent(mediaId);
    const intent = parseVoicePromptIntent(
      await app.redis.get(intentKey).catch((error: unknown) => {
        throw unavailable(error);
      }),
    );
    if (intent?.u !== userId || Date.now() - intent.t > VOICE_PROMPT_SET_WINDOW_MS) {
      throw uploadMissing(pointer, 'Upload the recording first (it is set within 100 minutes of its upload).');
    }
    const owner = this.owner(userId);
    const uploadKey = voicePromptUploadKey(owner, mediaId);
    let bytes: Uint8Array | null;
    try {
      const info = await store.storage.headObject(store.privateBucket, uploadKey);
      if (!info) throw uploadMissing(pointer, 'The recording has not been uploaded yet.');
      bytes = info.size === intent.b ? await store.storage.getObject(store.privateBucket, uploadKey, { maxBytes: VOICE_PROMPT_READ_MAX_BYTES }) : null;
    } catch (error) {
      if (error instanceof HttpProblem) throw error;
      throw unavailable(error);
    }
    if (bytes?.length !== intent.b || !audioContainerMatches(intent.mt, bytes.subarray(0, MEDIA_SNIFF_BYTES))) {
      await store.storage.deleteObject(store.privateBucket, uploadKey).catch((error: unknown) => this.log.warn({ err: error }, 'voice prompt: refused file not deleted'));
      await app.redis.del(intentKey).catch(() => undefined);
      throw new HttpProblem('unsupported_media_type', { detail: 'The file is not a recording of the type announced.' });
    }
    try {
      await store.storage.putObject(store.mediaBucket, voicePromptKey(owner, mediaId), bytes, { contentType: intent.mt, cacheControl: VOICE_PROMPT_CACHE_CONTROL });
    } catch (error) {
      throw unavailable(error);
    }
    return { id: mediaId, mt: voiceMimeCode(intent.mt), ms: intent.ms };
  }

  /**
   * After the edit committed: the uploads it used are no longer needed, and
   * the recordings it replaced or removed are swept (unless a prompt names
   * them again, or a legal hold keeps the account). Failures are logged: the
   * upload sweep and the account's purge come later anyway.
   */
  async settled(userId: string, used: readonly string[], dropped: readonly string[]): Promise<void> {
    const store = this.app.media;
    if (!store) return;
    const owner = this.owner(userId);
    for (const mediaId of used) {
      await store.storage.deleteObject(store.privateBucket, voicePromptUploadKey(owner, mediaId)).catch((error: unknown) => this.log.warn({ err: error }, 'voice prompt: upload not deleted'));
    }
    for (const mediaId of dropped) {
      await this.app.jobs
        .add('photo', 'voice-prompt-sweep', voicePromptJobIds.dropped(mediaId), { userId, mediaId }, { attempts: 10, backoffMs: 60_000 })
        .catch((error: unknown) => this.log.error({ err: error }, 'voice prompt: sweep of a replaced recording not queued'));
    }
  }
}
