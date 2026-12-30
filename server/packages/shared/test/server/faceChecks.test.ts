import { describe, expect, it } from 'vitest';
import {
  FACE_CHECK_CLIP_MAX_BYTES,
  FACE_CHECK_SEND_TTL_SECONDS,
  FACE_CHECK_UPLOAD_MARGIN_SECONDS,
  FACE_CHECK_UPLOAD_TTL_SECONDS,
  FACE_SWEEP_EVERY_MS,
  faceCheckClipKey,
  faceCheckJobIds,
  faceCheckPrefixes,
  faceCheckUploadKey,
  faceProcessJobSchema,
  pushText,
  pushTemplates,
  queueJobs,
} from '../../src/server/index.js';

const CHECK = '1287390234923412345';
const OWNER = 'bq3vx7k2mze4a';

describe('the clip of a face check', () => {
  it('has two keys under two prefixes of the account, neither of them another file\'s', () => {
    const prefixes = faceCheckPrefixes(OWNER);
    expect(prefixes).toEqual({ uploads: `fcu/${OWNER}/`, clips: `fc/${OWNER}/` });
    expect(faceCheckUploadKey(OWNER, CHECK)).toBe(`fcu/${OWNER}/${CHECK}`);
    expect(faceCheckClipKey(OWNER, CHECK)).toBe(`fc/${OWNER}/${CHECK}.mp4`);
    expect(faceCheckUploadKey(OWNER, CHECK).startsWith(prefixes.clips)).toBe(false);
  });

  it('takes the file 15 minutes, waits an hour for it to be sent, and is swept well within a day', () => {
    expect(FACE_CHECK_UPLOAD_TTL_SECONDS).toBe(900);
    expect(FACE_CHECK_SEND_TTL_SECONDS).toBeGreaterThan(FACE_CHECK_UPLOAD_TTL_SECONDS + FACE_CHECK_UPLOAD_MARGIN_SECONDS);
    expect(FACE_CHECK_SEND_TTL_SECONDS * 1_000 + FACE_SWEEP_EVERY_MS).toBeLessThan(86_400_000);
    // 15 s at 2.5 Mbit/s, and the rate control's buffer.
    expect(FACE_CHECK_CLIP_MAX_BYTES).toBeGreaterThan((15 * 2_500_000 + 5_000_000) / 8);
  });

  it('runs in the video queue, its job named by the check alone', () => {
    expect(queueJobs.video).toEqual(expect.arrayContaining(['face-process', 'face-sweep']));
    expect(faceCheckJobIds.process(CHECK)).toBe(`face-process.${CHECK}`);
    expect(faceProcessJobSchema.parse({ checkId: CHECK, userId: CHECK, key: 'fcu/a/1' })).toEqual({ checkId: CHECK, userId: CHECK });
    expect(faceProcessJobSchema.safeParse({ checkId: CHECK }).success).toBe(false);
  });
});

describe('the push of a decision', () => {
  it('says that an answer is there, never what was looked at or how it went', () => {
    expect(pushText('push.verification.title', 'fa', undefined)).toBe('نتیجه‌ی بررسیت آماده‌ست');
    for (const key of ['push.verification.title', 'push.verification.body'] as const) {
      for (const text of Object.values(pushTemplates[key])) expect(text, key).not.toMatch(/face|photo|video|badge|verif|چهره|صورت|عکس|ویدیو|تأیید|نشان|yüz|fotoğraf|video|rozet|onay/i);
    }
  });
});
