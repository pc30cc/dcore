import { describe, expect, it } from 'vitest';
import { PROFILE_VIDEO_MAX_BYTES } from '../../src/index.js';
import {
  hasFtypBox,
  parseProfileVideoIntent,
  PROFILE_VIDEO_INTENT_TTL_SECONDS,
  PROFILE_VIDEO_SWEEP_DELAY_MS,
  profileVideoJobIds,
  profileVideoKey,
  profileVideoPosterKey,
  profileVideoPrefixes,
  profileVideoSweepJobSchema,
  profileVideoUploadKey,
  profileVideoUrls,
  queueJobs,
  queueNames,
  retryableJobs,
} from '../../src/server/index.js';

const VIDEO = '1287390234923410240';
const OWNER = 'bq3vx7k2mze4a';

describe('the video queue and its keys', () => {
  it('names the queue, its jobs (retried) and their ids', () => {
    expect(queueNames).toContain('video');
    expect(queueJobs.video).toEqual(['process', 'video-sweep', 'face-process', 'face-sweep']);
    expect(retryableJobs.video).toBe('*');
    expect(profileVideoJobIds.process(VIDEO)).toBe(`process.${VIDEO}`);
    expect(profileVideoJobIds.sweep(VIDEO, 'replaced')).toBe(`video-sweep.${VIDEO}.replaced`);
    expect(profileVideoJobIds.sweep(VIDEO, 'upload')).not.toBe(profileVideoJobIds.sweep(VIDEO, 'deleted'));
  });

  it('sweeps an upload a quarter of an hour after its intent is gone, the sweep naming its reason', () => {
    expect(PROFILE_VIDEO_SWEEP_DELAY_MS).toBe(PROFILE_VIDEO_INTENT_TTL_SECONDS * 1_000 + 15 * 60_000);
    expect(PROFILE_VIDEO_SWEEP_DELAY_MS).toBeGreaterThan(PROFILE_VIDEO_INTENT_TTL_SECONDS * 1_000);
    expect(profileVideoSweepJobSchema.parse({ userId: VIDEO, videoId: VIDEO, reason: 'deleted', waits: 2 })).toEqual({ userId: VIDEO, videoId: VIDEO, reason: 'deleted', waits: 2 });
    for (const bad of [{ userId: VIDEO, videoId: VIDEO }, { userId: VIDEO, videoId: VIDEO, reason: 'gone' }, { userId: VIDEO, videoId: VIDEO, reason: 'upload', waits: -1 }]) {
      expect(profileVideoSweepJobSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('keeps every file of an account under its two prefixes, by public id', () => {
    const prefixes = profileVideoPrefixes(OWNER);
    expect(prefixes).toEqual({ uploads: `pvu/${OWNER}/`, served: `pv/${OWNER}/` });
    expect(profileVideoUploadKey(OWNER, VIDEO).startsWith(prefixes.uploads)).toBe(true);
    expect(profileVideoKey(OWNER, VIDEO)).toBe(`pv/${OWNER}/${VIDEO}.mp4`);
    expect(profileVideoPosterKey(OWNER, VIDEO)).toBe(`pv/${OWNER}/${VIDEO}.webp`);
    expect(profileVideoUrls(null, OWNER, VIDEO)).toBeUndefined();
    const urls = profileVideoUrls({ urls: { url: (key: string) => `https://cdn.example.com/${key}?sig=x` } } as never, OWNER, VIDEO);
    expect(urls).toEqual({ url: `https://cdn.example.com/pv/${OWNER}/${VIDEO}.mp4?sig=x`, posterUrl: `https://cdn.example.com/pv/${OWNER}/${VIDEO}.webp?sig=x` });
  });

  it('reads an intent back only as it was written, and an MP4 by its ftyp box', () => {
    const intent = { u: '1287390234923400001', b: 1_000, ms: 5_000, mx: 15, t: 1 };
    expect(parseProfileVideoIntent(JSON.stringify(intent))).toEqual(intent);
    expect(parseProfileVideoIntent(JSON.stringify({ ...intent, c: 1 }))).toEqual({ ...intent, c: 1 });
    for (const bad of [null, '', '{', JSON.stringify({ ...intent, mx: 31 }), JSON.stringify({ ...intent, b: PROFILE_VIDEO_MAX_BYTES + 1 })]) expect(parseProfileVideoIntent(bad)).toBeNull();
    expect(hasFtypBox(Uint8Array.from([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69]))).toBe(true);
    expect(hasFtypBox(Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]))).toBe(false);
    expect(hasFtypBox(Uint8Array.from([0, 0, 0]))).toBe(false);
  });
});
