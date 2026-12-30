import { describe, expect, it } from 'vitest';
import {
  ADMIN_CONFIG_BOUNDS,
  adminConfigKeys,
  adminConflictReasons,
  adminFaceQueueSchema,
  adminFaceRejectRequestSchema,
  adminQueueFaceSchema,
  appConfigFallbacks,
  auditActions,
  configSchema,
  FACE_CHECK_DEFAULT,
  FACE_CHECK_KEEP_DAYS,
  FACE_CHECK_MAX_BYTES,
  faceCheckStates,
  parseAppConfigValue,
  problem,
  pushPayload,
  realtimePayloads,
  serverTextPrefixes,
  verificationPrompt,
  verificationRejectReason,
  verificationSchema,
  verificationTicketSchema,
  verificationUploadSchema,
  verificationUploadTicketSchema,
} from '../src/index.js';

const CHECK = '1287390234923412345';
const AT = '2026-11-06T09:14:03.120Z';

describe('profile.face_check', () => {
  it('is a switch, 1 to 30 whole days and the super like, off at 7 days without a row, with the panel\'s bound', () => {
    expect(parseAppConfigValue('profile.face_check', { enabled: true, keep_days: 30, super_like: false })).toEqual({ enabled: true, keep_days: 30, super_like: false });
    for (const bad of [
      { enabled: true, keep_days: 0, super_like: true },
      { enabled: true, keep_days: 31, super_like: true },
      { enabled: true, keep_days: 1.5, super_like: true },
      { enabled: 'on', keep_days: 7, super_like: true },
      { enabled: true, keep_days: 7 },
      { enabled: true, keep_days: 7, super_like: true, extra: 1 },
    ]) {
      expect(() => parseAppConfigValue('profile.face_check', bad), JSON.stringify(bad)).toThrow(/profile\.face_check/);
    }
    expect(appConfigFallbacks['profile.face_check']).toEqual({ enabled: false, keep_days: 7, super_like: true });
    expect(FACE_CHECK_DEFAULT).toEqual({ enabled: false, keep_days: 7, super_like: true });
    expect(ADMIN_CONFIG_BOUNDS.faceCheckKeepDays).toEqual(FACE_CHECK_KEEP_DAYS);
    expect(adminConfigKeys['profile.face_check']).toEqual({ write: 'config.write' });
  });

  it('reaches the apps as `verification`, off when an older server leaves it out, and with neither the days nor the super like', () => {
    const field = configSchema.shape.verification;
    expect(field.parse(undefined)).toEqual({ enabled: false });
    expect(field.parse({ enabled: true, keep_days: 7, super_like: true })).toEqual({ enabled: true });
  });
});

describe('the person\'s side', () => {
  it('starts with an id, two movements and until when the clip may be sent', () => {
    const ticket = { checkId: CHECK, prompts: ['turn_left', 'smile'], expiresAt: AT };
    expect(verificationTicketSchema.parse(ticket)).toEqual(ticket);
    for (const prompts of [['smile'], ['smile', 'blink', 'turn_left'], ['smile', 'wave']]) {
      expect(verificationTicketSchema.safeParse({ ...ticket, prompts }).success, prompts.join()).toBe(false);
    }
    expect(verificationPrompt.names).toEqual(['turn_right', 'turn_left', 'smile', 'blink']);
  });

  it('gets its upload link for a size it says, once there is a clip to measure', () => {
    expect(verificationUploadSchema.parse({ bytes: 1_712_345 })).toEqual({ bytes: 1_712_345 });
    for (const bytes of [0, -1, 1.5, '1712345', undefined]) expect(verificationUploadSchema.safeParse({ bytes }).success, String(bytes)).toBe(false);
    const upload = { url: 'https://s3.example.com/p', method: 'PUT', headers: { 'Content-Type': 'video/mp4', 'Content-Length': '1712345' }, expiresAt: AT };
    expect(verificationUploadTicketSchema.parse({ upload })).toEqual({ upload });
    expect(FACE_CHECK_MAX_BYTES).toBe(2_500_000);
  });

  it('says where the check stands in six words, and says why it was refused as a word and a sentence', () => {
    expect(faceCheckStates).toEqual(['none', 'started', 'pending', 'verified', 'refused', 'lapsed']);
    for (const state of faceCheckStates) expect(verificationSchema.parse({ state, superLike: false })).toEqual({ state, superLike: false });
    expect(verificationSchema.safeParse({ state: 'approved', superLike: false }).success).toBe(false);
    const refused = { state: 'refused', sentAt: AT, decidedAt: AT, reason: 'several_people', reasonText: 'More than one person was in the clip.', nextStartAt: AT, superLike: true };
    expect(verificationSchema.parse(refused)).toEqual(refused);
    // Whatever a builder adds by mistake (the clip's place, the reviewer) does not leave.
    expect(verificationSchema.parse({ ...refused, key: 'fc/a/1.mp4', reviewedBy: 3 })).toEqual(refused);
    // The same words over realtime.
    for (const state of faceCheckStates) expect(realtimePayloads.profile.parse({ verification: state })).toEqual({ verification: state });
  });

  it('has a word of its own for each refusal', () => {
    expect(problem('main_photo_required')).toMatchObject({ status: 422, code: 'main_photo_required' });
    expect(problem('already_verified')).toMatchObject({ status: 409, code: 'already_verified' });
    expect(problem('face_check_open')).toMatchObject({ status: 409, code: 'face_check_open' });
  });

  it('pushes the news of a decision with neither the outcome nor the reason in it, and hidden on a locked phone', () => {
    const push = pushPayload('verification', {}, { text: { title: 'a', body: 'b' } });
    expect(push).toMatchObject({ kind: 'notification', channel: 'account', visibility: 'private', tag: 'verification', data: { type: 'verification' } });
    expect(Object.keys(push.data)).toEqual(['type']);
    for (const extra of [{ outcome: 'verified' }, { reason: 'unclear' }, { checkId: CHECK }]) {
      expect(() => pushPayload('verification', extra as never, { text: { title: 'a', body: 'b' } }), JSON.stringify(extra)).toThrow();
    }
  });
});

describe('the panel\'s side', () => {
  const item = {
    id: CHECK,
    prompts: ['smile', 'turn_right'],
    durationMs: 9_100,
    sentAt: AT,
    expiresAt: AT,
    photos: [{ id: '1287390234923410011', position: 0, width: 1080, height: 1440 }],
    earlier: [{ id: '1287390234923410012', status: 'rejected', reason: 'unclear', sentAt: AT, decidedAt: AT }],
    user: { id: 'bq3vx7k2mze4a', name: 'Test', status: 'active', age: 27, gender: 'woman', country: 'IR', verified: false },
  };

  it('lists a check with its movements, the photos and the earlier ones, and never where the clip is', () => {
    const parsed = adminQueueFaceSchema.safeParse({ ...item, url: 'https://s3.example.com/fc/a/1.mp4', clip: 'fc/a/1.mp4' });
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    expect(JSON.stringify(parsed.data)).not.toMatch(/fc\/|\.mp4/);
    expect(adminFaceQueueSchema.parse({ items: [], nextCursor: null, waiting: 0 })).toEqual({ items: [], nextCursor: null, waiting: 0 });
  });

  it('refuses with a reason of the list, and writes three words of its own to the audit log', () => {
    expect(adminFaceRejectRequestSchema.parse({ reason: 'prompts_not_followed' })).toEqual({ reason: 'prompts_not_followed' });
    expect(adminFaceRejectRequestSchema.safeParse({ reason: 'ugly' }).success).toBe(false);
    expect(adminFaceRejectRequestSchema.safeParse({}).success).toBe(false);
    expect(verificationRejectReason.names).toEqual(['not_same_person', 'prompts_not_followed', 'unclear', 'several_people', 'unreadable', 'other']);
    expect(auditActions).toEqual(expect.arrayContaining(['verification.view_clip', 'verification.approve', 'verification.reject']));
    expect(adminConflictReasons).toEqual(expect.arrayContaining(['already_decided', 'photo_changed', 'check_expired']));
    expect(serverTextPrefixes).toContain('face.reject.');
  });
});
