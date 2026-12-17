import { describe, expect, it } from 'vitest';
import {
  ADMIN_CONFIG_BOUNDS,
  adminConfigKeys,
  adminConflictReasons,
  adminVideoRejectRequestSchema,
  appConfigFallbacks,
  configSchema,
  ownProfileSchema,
  parseAppConfigValue,
  problem,
  profileCardSchema,
  PROFILE_VIDEO_DEFAULT,
  PROFILE_VIDEO_MAX_BYTES,
  PROFILE_VIDEO_MAX_SECONDS,
  profileVideoMaxMs,
  profileVideoTicketSchema,
  profileVideoUploadSchema,
  realtimePayloads,
  serverTextPrefixes,
} from '../src/index.js';

const VIDEO = '1287390234923410240';

describe('profile.video', () => {
  it('is a switch and 5 to 30 whole seconds, off at 15 without a row, with the panel\'s bound', () => {
    expect(parseAppConfigValue('profile.video', { enabled: true, maxSeconds: 30 })).toEqual({ enabled: true, maxSeconds: 30 });
    expect(parseAppConfigValue('profile.video', { enabled: false, maxSeconds: 5 })).toEqual({ enabled: false, maxSeconds: 5 });
    for (const bad of [{ enabled: true, maxSeconds: 4 }, { enabled: true, maxSeconds: 31 }, { enabled: true, maxSeconds: 7.5 }, { enabled: 'on', maxSeconds: 15 }, { enabled: true }, { enabled: true, maxSeconds: 15, extra: 1 }]) {
      expect(() => parseAppConfigValue('profile.video', bad), JSON.stringify(bad)).toThrow(/profile\.video/);
    }
    expect(appConfigFallbacks['profile.video']).toEqual({ enabled: false, maxSeconds: 15 });
    expect(PROFILE_VIDEO_DEFAULT).toEqual({ enabled: false, maxSeconds: 15 });
    expect(ADMIN_CONFIG_BOUNDS.profileVideoMaxSeconds).toEqual(PROFILE_VIDEO_MAX_SECONDS);
    expect(adminConfigKeys['profile.video']).toEqual({ write: 'content.write' });
  });

  it('reaches the apps in /v1/config, off when an older server leaves it out', () => {
    const field = configSchema.shape.profileVideo;
    expect(field.parse({ enabled: true, maxSeconds: 20 })).toEqual({ enabled: true, maxSeconds: 20 });
    expect(field.parse(undefined)).toEqual({ enabled: false, maxSeconds: 15 });
  });
});

describe('the upload ticket', () => {
  it('takes an MP4 of 1 byte to 25 MiB and 1 s to the longest switch plus a second', () => {
    const ok = { mime: 'video/mp4', bytes: 8_421_337, durationMs: 12_480 };
    expect(profileVideoUploadSchema.parse(ok)).toEqual(ok);
    expect(PROFILE_VIDEO_MAX_BYTES).toBe(26_214_400);
    expect(profileVideoMaxMs(15)).toBe(16_000);
    for (const bad of [
      { ...ok, mime: 'video/quicktime' },
      { ...ok, bytes: 0 },
      { ...ok, bytes: PROFILE_VIDEO_MAX_BYTES + 1 },
      { ...ok, durationMs: 999 },
      { ...ok, durationMs: profileVideoMaxMs(30) + 1 },
    ]) {
      expect(profileVideoUploadSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    const ticket = { videoId: VIDEO, upload: { url: 'https://s3.example.com/p', method: 'PUT', headers: { 'Content-Type': 'video/mp4' }, expiresAt: '2026-11-06T10:14:03.120Z' } };
    expect(profileVideoTicketSchema.parse(ticket)).toEqual(ticket);
  });
});

describe('the own view, the card and the profile event', () => {
  it('carries the own video in any state and an approved one on the card, and neither when absent', () => {
    const own = ownProfileSchema.shape.video.unwrap();
    expect(own.parse({ id: VIDEO, status: 'processing' })).toEqual({ id: VIDEO, status: 'processing' });
    expect(own.parse({ id: VIDEO, status: 'rejected', rejectReason: 'Not approved' })).toMatchObject({ rejectReason: 'Not approved' });
    expect(own.safeParse({ id: VIDEO, status: 'waiting' }).success).toBe(false);
    const card = profileCardSchema.shape.video.unwrap();
    expect(card.safeParse({ url: 'https://cdn.example.com/pv/a/1.mp4', posterUrl: 'https://cdn.example.com/pv/a/1.webp', w: 720, h: 1280, durationMs: 9_960 }).success).toBe(true);
    expect(card.safeParse({ url: 'https://cdn.example.com/pv/a/1.mp4', w: 720, h: 1280, durationMs: 9_960 }).success).toBe(false);
    expect(realtimePayloads.profile.parse({ video: { id: VIDEO, status: 'approved' } })).toEqual({ video: { id: VIDEO, status: 'approved' } });
  });

  it('answers 403 profile_video_off while the switch is off', () => {
    expect(problem('profile_video_off')).toMatchObject({ status: 403, code: 'profile_video_off', title: 'Profile video is off' });
  });
});

describe('the panel\'s decisions', () => {
  it('decides with a reason a person reads, never one only the checks give, and says when a rejected video cannot come back', () => {
    expect(adminVideoRejectRequestSchema.parse({ reason: 'nudity', from: 'review' })).toEqual({ reason: 'nudity', from: 'review' });
    expect(adminConflictReasons).toContain('files_gone');
    expect(serverTextPrefixes).toContain('video.reject.');
  });
});
