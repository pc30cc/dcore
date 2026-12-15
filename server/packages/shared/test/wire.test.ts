import { describe, expect, it } from 'vitest';
import {
  ADMIN_CONFIG_BOUNDS,
  BROADCAST_CHANNEL,
  BULK_USERS_MAX,
  adminBulkSchemas,
  auditActions,
  grantCovers,
  isRestrictedPermission,
  ID_EPOCH_MS,
  appConfigFallbacks,
  NUDGE_AFTER_HOURS,
  QUICK_PASS_MS,
  composeId,
  idFloor,
  idParts,
  idTime,
  locationUpdateSchema,
  otpPrefixCap,
  parseAppConfigValue,
  preferencesPatchSchema,
  preferencesSchema,
  problem,
  reportCopiesChat,
  reportRequestSchema,
  myReportsQuerySchema,
  myReportsSchema,
  problemSchemaFor,
  pushDataSchema,
  pushPayload,
  likeItemSchema,
  messageRequestItemSchema,
  realtimePayloads,
  realtimeEnvelope,
  realtimeTokenSchema,
  smsProvidersFor,
  userChannel,
} from '../src/index.js';

describe('ids', () => {
  it('matches the SQL layout', () => {
    const id = composeId({ ms: ID_EPOCH_MS + 1_000, generator: 5, sequence: 7 });
    // (1000 << 22) | (5 << 12) | 7, as id_floor/id_ms compute it in SQL.
    expect(id).toBe((1_000n << 22n) | (5n << 12n) | 7n);
    expect(idParts(id)).toEqual({ ms: ID_EPOCH_MS + 1_000, generator: 5, sequence: 7 });
    expect(idTime(id.toString()).getTime()).toBe(ID_EPOCH_MS + 1_000);
    expect(idFloor(ID_EPOCH_MS + 1_000)).toBe(1_000n << 22n);
    expect(idFloor(0)).toBe(0n);
  });

  it('refuses parts out of range', () => {
    expect(() => composeId({ ms: ID_EPOCH_MS - 1, generator: 0, sequence: 0 })).toThrow(RangeError);
    expect(() => composeId({ ms: ID_EPOCH_MS, generator: 1024, sequence: 0 })).toThrow(RangeError);
    expect(() => composeId({ ms: ID_EPOCH_MS, generator: 0, sequence: 4096 })).toThrow(RangeError);
    expect(() => idParts(0n)).toThrow(RangeError);
  });
});

describe('problems with extension members', () => {
  it('writes the members at the top level and validates them', () => {
    const doc = problem('otp_invalid', { requestId: 'r', extensions: { attemptsLeft: 2 } });
    expect(doc).toMatchObject({ code: 'otp_invalid', status: 400, attemptsLeft: 2 });
    expect(problemSchemaFor('otp_invalid').parse(doc)).toEqual(doc);
    expect(() => problemSchemaFor('otp_invalid').parse({ ...doc, extra: 1 })).toThrow();
  });

  it('gives text_refused an optional reason, contact only', () => {
    const named = problem('text_refused', { detail: 'x', extensions: { reason: 'contact' } });
    expect(problemSchemaFor('text_refused').parse(named)).toMatchObject({ code: 'text_refused', status: 422, reason: 'contact' });
    expect(problemSchemaFor('text_refused').parse(problem('text_refused'))).not.toHaveProperty('reason');
    expect(() => problemSchemaFor('text_refused').parse({ ...named, reason: 'money' })).toThrow();
  });

  it('gives line_rejected an optional reason, contact only, with the field it names', () => {
    const errors = [{ in: 'body' as const, pointer: '/note', code: 'contact', message: 'x' }];
    const named = problem('line_rejected', { detail: 'x', errors, extensions: { reason: 'contact' } });
    expect(problemSchemaFor('line_rejected').parse(named)).toMatchObject({ code: 'line_rejected', status: 422, reason: 'contact', errors });
    expect(problemSchemaFor('line_rejected').parse(problem('line_rejected', { detail: 'x' }))).not.toHaveProperty('reason');
    expect(() => problemSchemaFor('line_rejected').parse({ ...named, reason: 'banned_term' })).toThrow();
  });

  it('gives field_invalid an optional reason, job_incomplete only', () => {
    const errors = [{ in: 'body' as const, pointer: '/jobTitle', code: 'job_incomplete', message: 'x' }];
    const named = problem('field_invalid', { detail: 'x', errors, extensions: { reason: 'job_incomplete' } });
    expect(problemSchemaFor('field_invalid').parse(named)).toMatchObject({ code: 'field_invalid', status: 422, reason: 'job_incomplete', errors });
    expect(problemSchemaFor('field_invalid').parse(problem('field_invalid', { errors }))).not.toHaveProperty('reason');
    expect(() => problemSchemaFor('field_invalid').parse({ ...named, reason: 'contact' })).toThrow();
  });

  it('never lets an extension replace a standard member', () => {
    expect(() => problem('maintenance', { extensions: { status: 200 } })).toThrow(TypeError);
  });
});

describe('cautions outside a conversation', () => {
  const at = '2026-12-01T10:00:00.000Z';
  const peer = { id: 'ek7mb2qz5rwyd', name: 'Sahar', photo: null, verified: false };
  const request = { id: '1287390234923435001', peer, body: 'Text me on Telegram', status: 'pending', at };

  it('lets a request item, the request event and a like item carry one of the four cautions, or none', () => {
    for (const caution of ['harsh', 'money', 'link', 'contact'] as const) {
      expect(messageRequestItemSchema.parse({ ...request, caution }).caution).toBe(caution);
      expect(realtimePayloads.request.parse({ request: { id: request.id, from: peer, body: request.body, caution, at } }).request.caution).toBe(caution);
      expect(likeItemSchema.parse({ kind: 'like', comment: 'Hi', caution }).caution).toBe(caution);
    }
    expect(messageRequestItemSchema.parse(request)).not.toHaveProperty('caution');
    expect(likeItemSchema.parse({ kind: 'like', comment: 'Hi' })).not.toHaveProperty('caution');
  });

  it('refuses a caution it does not know', () => {
    expect(() => messageRequestItemSchema.parse({ ...request, caution: 'spam' })).toThrow();
    expect(() => likeItemSchema.parse({ kind: 'like', comment: 'Hi', caution: 'rude' })).toThrow();
  });
});

describe('push payloads', () => {
  it('builds a notification with its tag, channel and TTL', () => {
    const push = pushPayload('message', { conversationId: '12', messageId: '34' }, { text: { title: 'New message', body: '' } });
    expect(push).toMatchObject({
      kind: 'notification',
      channel: 'messages',
      tag: 'c:12',
      ttlSeconds: 86_400,
      visibility: 'private',
      data: { type: 'message', conversationId: '12', messageId: '34' },
    });
  });

  it('builds a data-only ring collapsed per call', () => {
    const push = pushPayload('call_incoming', {
      callId: '9',
      conversationId: '12',
      kind: 'audio',
      peerName: 'Sam',
      expiresAt: '2026-11-06T09:15:45.000Z',
    });
    expect(push).toMatchObject({ kind: 'data', priority: 'high', ttlSeconds: 45, collapseKey: 'call:9' });
    expect(push.title).toBeUndefined();
  });

  it('builds a report outcome: the account channel for three days, one notification per report, naming nobody', () => {
    const push = pushPayload('report_outcome', { reportId: '122804992858927105', outcome: 'actioned' }, { text: { title: 'Your report was reviewed', body: 'Thanks.' } });
    expect(push).toEqual({
      type: 'report_outcome',
      kind: 'notification',
      priority: 'normal',
      channel: 'account',
      ttlSeconds: 3 * 86_400,
      data: { type: 'report_outcome', reportId: '122804992858927105', outcome: 'actioned' },
      tag: 'report:122804992858927105',
      collapseKey: undefined,
      visibility: undefined,
      title: 'Your report was reviewed',
      body: 'Thanks.',
    });
    expect(pushDataSchema.parse({ type: 'report_outcome', reportId: '7', outcome: 'reviewed' })).toEqual({ type: 'report_outcome', reportId: '7', outcome: 'reviewed' });
    // Which action, whom it was about, or who filed it never rides along.
    const text = { text: { title: 'x', body: 'y' } };
    expect(() => pushPayload('report_outcome', { reportId: '7', outcome: 'banned' } as never, text)).toThrow();
    expect(() => pushPayload('report_outcome', { reportId: '7', outcome: 'actioned', resolution: 'ban' } as never, text)).toThrow();
    expect(() => pushPayload('report_outcome', { reportId: '7', outcome: 'actioned', target: 'abcdefghijklm' } as never, text)).toThrow();
    expect(() => pushPayload('report_outcome', { reportId: 'x', outcome: 'actioned' }, text)).toThrow();
    expect(() => pushPayload('report_outcome', { reportId: '7', outcome: 'actioned' })).toThrow(TypeError);
  });

  it('refuses keys the contract does not list, text on a data push, and a campaign without a TTL', () => {
    expect(() => pushPayload('like', { total: '3', phone: '+98' } as never, { text: { title: 'x', body: 'y' } })).toThrow();
    expect(() => pushPayload('call_cancel', { callId: '9', reason: 'declined' }, { text: { title: 'x', body: 'y' } })).toThrow(TypeError);
    expect(() => pushPayload('offer', { campaignId: '1', deeplink: '/store' }, { text: { title: 'x', body: 'y' } })).toThrow(RangeError);
    expect(pushPayload('offer', { campaignId: '1', deeplink: '/store' }, { text: { title: 'x', body: 'y' }, ttlSeconds: 3_600 }).ttlSeconds).toBe(3_600);
  });
});

describe('the account’s own reports', () => {
  it('lists each with its state and, once closed, when; nothing about whom it named', () => {
    const page = {
      items: [
        { id: '124581429953703937', filedAt: '2026-12-10T18:42:07.512Z', context: 'social', reason: 'other', state: 'open' },
        { id: '123714058321932289', filedAt: '2026-12-08T09:15:30.000Z', context: 'profile', reason: 'fake', state: 'actioned', decidedAt: '2026-12-09T11:02:44.120Z' },
      ],
    };
    expect(myReportsSchema.parse(page)).toEqual(page);
    const first = page.items[0]!;
    expect(() => myReportsSchema.parse({ items: [{ ...first, state: 'dismissed' }] })).toThrow();
    expect(() => myReportsSchema.parse({ items: [{ ...first, state: 'duplicate' }] })).toThrow();
    expect(() => myReportsSchema.parse({ items: [{ ...first, id: 'abc' }] })).toThrow();
    expect(() => myReportsSchema.parse({ items: Array.from({ length: 51 }, () => first) })).toThrow();
    // A target never rides along (the schema drops what it does not know; the contract test holds the fixtures to it strictly).
    expect(myReportsSchema.parse({ items: [{ ...first, target: 'abcdefghijklm' }] }).items[0]).not.toHaveProperty('target');
  });

  it('takes a limit of 1 to 50, 20 when none is given', () => {
    expect(myReportsQuerySchema.parse({})).toEqual({ limit: 20 });
    expect(myReportsQuerySchema.parse({ limit: '50' })).toEqual({ limit: 50 });
    for (const limit of ['0', '51', '2.5', 'x']) expect(() => myReportsQuerySchema.parse({ limit }), limit).toThrow();
  });
});

describe('realtime envelopes', () => {
  it('builds an envelope and strips what the contract does not have', () => {
    const envelope = realtimeEnvelope('conversation_end', '1287390234923417613', Date.UTC(2026, 10, 6), {
      conversationId: '1287390234923400001',
      reason: 'block',
    } as never);
    expect(envelope).toEqual({
      t: 'conversation_end',
      v: 1,
      id: '1287390234923417613',
      at: '2026-11-06T00:00:00.000Z',
      d: { conversationId: '1287390234923400001' },
    });
  });

  it('refuses a payload that misses a field', () => {
    expect(() => realtimeEnvelope('typing', '1', 0, { conversationId: '1' } as never)).toThrow();
  });

  it('names the personal channel by public id only', () => {
    expect(userChannel('bq3vx7k2mze4a')).toBe('user:#bq3vx7k2mze4a');
    expect(() => userChannel('1287390234923417613')).toThrow(TypeError);
  });

  it('names one shared channel, in its own namespace, that the token answer may carry', () => {
    expect(BROADCAST_CHANNEL).toBe('cfg:all');
    const base = { wsUrl: 'wss://rt.example.com/connection/websocket', token: 't', expiresAt: '2026-11-06T00:00:00.000Z', channel: userChannel('bq3vx7k2mze4a') };
    expect(realtimeTokenSchema.parse({ ...base, broadcast: BROADCAST_CHANNEL }).broadcast).toBe(BROADCAST_CHANNEL);
    expect(realtimeTokenSchema.parse(base).broadcast).toBeUndefined();
    // Never another person's channel or one outside the shared namespace.
    for (const broadcast of [userChannel('bq3vx7k2mze4a'), 'all', 'cfg:', 'user:all']) expect(realtimeTokenSchema.safeParse({ ...base, broadcast }).success, broadcast).toBe(false);
  });
});

describe('location updates', () => {
  it('takes a position, or a city alone', () => {
    expect(locationUpdateSchema.safeParse({ lat: 35.7, lng: 51.4, source: 'gps' }).success).toBe(true);
    expect(locationUpdateSchema.safeParse({ source: 'city', cityId: 112931 }).success).toBe(true);
    expect(locationUpdateSchema.safeParse({ source: 'city' }).success).toBe(false);
    expect(locationUpdateSchema.safeParse({ source: 'gps', lat: 35.7 }).success).toBe(false);
    expect(locationUpdateSchema.safeParse({ source: 'gps', lat: 95, lng: 0 }).success).toBe(false);
  });
});

describe('app_config helpers', () => {
  const routing = parseAppConfigValue('auth.sms_routing', {
    routes: [
      { prefix: '+98', providers: ['kavenegar', 'smsir'] },
      { prefix: '+9891', providers: ['smsir'] },
    ],
    default: ['telnyx'],
  });

  it('routes a number by its longest prefix, else by default', () => {
    expect(smsProvidersFor(routing, '+989351234567')).toEqual(['kavenegar', 'smsir']);
    expect(smsProvidersFor(routing, '+989121234567')).toEqual(['smsir']);
    expect(smsProvidersFor(routing, '+905321234567')).toEqual(['telnyx']);
    expect(smsProvidersFor({ ...routing, default: [] }, '+15551234567')).toEqual([]);
  });

  it('caps a prefix by its longest listed prefix', () => {
    const caps = parseAppConfigValue('auth.otp_caps', {
      resend_seconds: 60,
      phone_daily: 5,
      ip_hourly: 10,
      install_daily: 5,
      verify_ip_hourly: 30,
      prefix_hourly: { '+98': 5000, default: 200 },
    });
    expect(otpPrefixCap(caps, '+989121234567')).toEqual({ prefix: '+98', cap: 5000 });
    expect(otpPrefixCap(caps, '+15551234567')).toEqual({ prefix: 'default', cap: 200 });
  });

  it('refuses a bad value with the key in the message', () => {
    expect(() => parseAppConfigValue('auth.otp', { length: 3, ttl_seconds: 300, max_attempts: 5 })).toThrow(/auth\.otp/);
    expect(() => parseAppConfigValue('auth.sms_routing', { routes: [{ prefix: '98', providers: ['fake'] }], default: [] })).toThrow();
  });
});

describe('the quiet-turn reminder push', () => {
  it('is a private notification on the messages channel for a turn, tagged like the conversation, for 12 hours', () => {
    const push = pushPayload('nudge', { conversationId: '12', kind: 'turn' }, { text: { title: 'A conversation is waiting for you', body: 'It’s your turn to reply.' } });
    expect(push).toEqual({
      type: 'nudge',
      kind: 'notification',
      priority: 'normal',
      channel: 'messages',
      ttlSeconds: 12 * 3_600,
      data: { type: 'nudge', conversationId: '12', kind: 'turn' },
      tag: 'c:12',
      collapseKey: undefined,
      visibility: 'private',
      title: 'A conversation is waiting for you',
      body: 'It’s your turn to reply.',
    });
  });

  it('goes on the matches channel with the match tag for a match nobody wrote in', () => {
    const push = pushPayload('nudge', { conversationId: '12', kind: 'match' }, { text: { title: 'Say hello', body: 'b' } });
    expect(push).toMatchObject({ channel: 'matches', tag: 'm:12', ttlSeconds: 43_200, data: { type: 'nudge', conversationId: '12', kind: 'match' } });
  });

  it('refuses another kind, a missing conversation, an extra key and a missing text', () => {
    const text = { text: { title: 'x', body: 'y' } };
    expect(() => pushPayload('nudge', { conversationId: '12', kind: 'like' } as never, text)).toThrow();
    expect(() => pushPayload('nudge', { kind: 'turn' } as never, text)).toThrow();
    expect(() => pushPayload('nudge', { conversationId: '12', kind: 'turn', peerName: 'Sam' } as never, text)).toThrow();
    expect(() => pushPayload('nudge', { conversationId: '12', kind: 'turn' })).toThrow(TypeError);
    expect(pushDataSchema.parse({ type: 'nudge', conversationId: '7', kind: 'match' })).toEqual({ type: 'nudge', conversationId: '7', kind: 'match' });
  });
});

describe('chat.nudge', () => {
  it('takes a switch and 6 to 72 whole hours', () => {
    expect(parseAppConfigValue('chat.nudge', { enabled: true, afterHours: 24 })).toEqual({ enabled: true, afterHours: 24 });
    expect(parseAppConfigValue('chat.nudge', { enabled: false, afterHours: 6 })).toEqual({ enabled: false, afterHours: 6 });
    expect(parseAppConfigValue('chat.nudge', { enabled: true, afterHours: 72 }).afterHours).toBe(72);
    for (const bad of [{ enabled: true, afterHours: 5 }, { enabled: true, afterHours: 73 }, { enabled: true, afterHours: 12.5 }, { enabled: 'yes', afterHours: 24 }, { enabled: true }, { enabled: true, afterHours: 24, extra: 1 }]) {
      expect(() => parseAppConfigValue('chat.nudge', bad), JSON.stringify(bad)).toThrow(/chat\.nudge/);
    }
  });

  it('has the panel bound the schema has', () => {
    expect(ADMIN_CONFIG_BOUNDS.nudgeAfterHours).toEqual(NUDGE_AFTER_HOURS);
  });

  it('is on after 24 hours when the row is missing', () => {
    expect(appConfigFallbacks['chat.nudge']).toEqual({ enabled: true, afterHours: 24 });
  });
});

describe('deck.quick_pass_ms and the refill\'s new fields', () => {
  it('takes a whole number of ms from 0 (off) to 5000, and 1500 without a row', () => {
    for (const ok of [0, 1, 1_500, 5_000]) expect(parseAppConfigValue('deck.quick_pass_ms', ok)).toBe(ok);
    for (const bad of [-1, 5_001, 12.5, '1500', null]) expect(() => parseAppConfigValue('deck.quick_pass_ms', bad), JSON.stringify(bad)).toThrow(/deck\.quick_pass_ms/);
    expect(appConfigFallbacks['deck.quick_pass_ms']).toBe(1_500);
    expect(ADMIN_CONFIG_BOUNDS.quickPassMs).toEqual(QUICK_PASS_MS);
  });

  it('reads a stored refill without the liker chance or the show cap as neutral (0), and bounds both', () => {
    const stored = { queue_size: 200, refill_below: 30, fetch_limit: 600, max_idle_days: 45, idle_steps: [3, 14] };
    expect(parseAppConfigValue('deck.refill', stored)).toEqual({ ...stored, liker_chance: 0, daily_show_cap: 0 });
    expect(parseAppConfigValue('deck.refill', { ...stored, liker_chance: 0.35, daily_show_cap: 400 })).toMatchObject({ liker_chance: 0.35, daily_show_cap: 400 });
    for (const bad of [{ liker_chance: 1.01 }, { liker_chance: -0.1 }, { daily_show_cap: -1 }, { daily_show_cap: 100_001 }, { daily_show_cap: 2.5 }]) {
      expect(() => parseAppConfigValue('deck.refill', { ...stored, ...bad }), JSON.stringify(bad)).toThrow(/deck\.refill/);
    }
  });
});

describe('preferences: active recently', () => {
  const base = {
    interestedIn: ['woman'],
    ageMin: 23,
    ageMax: 34,
    maxDistanceKm: 50,
    wholeCountry: false,
    verifiedOnly: false,
    intents: [],
    filters: {},
  };

  it('is 0 (anyone), 1, 3 or 7 days, and always present in what the server returns', () => {
    for (const days of [0, 1, 3, 7]) expect(preferencesSchema.parse({ ...base, activeWithinDays: days }).activeWithinDays).toBe(days);
    for (const days of [2, 5, 14, -1, 1.5, null, '3']) expect(() => preferencesSchema.parse({ ...base, activeWithinDays: days }), String(days)).toThrow();
    expect(() => preferencesSchema.parse(base)).toThrow();
  });

  it('may be left out of a change, never set to null', () => {
    expect(preferencesPatchSchema.parse({ ageMin: 25 })).not.toHaveProperty('activeWithinDays');
    expect(preferencesPatchSchema.parse({ activeWithinDays: 0 })).toEqual({ activeWithinDays: 0 });
    expect(preferencesPatchSchema.parse({ activeWithinDays: 7 })).toEqual({ activeWithinDays: 7 });
    for (const days of [2, null]) expect(() => preferencesPatchSchema.parse({ activeWithinDays: days }), String(days)).toThrow();
  });
});

describe('reports from social mode', () => {
  const target = 'abcdefghijklm';

  it('are accepted, with the conversation and its messages when one is named', () => {
    expect(reportRequestSchema.parse({ target, context: 'social', reason: 'other' })).toMatchObject({ context: 'social' });
    expect(reportRequestSchema.parse({ target, context: 'social', reason: 'harassment', conversationId: '12', messageIds: ['34'] })).toMatchObject({ conversationId: '12', messageIds: ['34'] });
    expect(() => reportRequestSchema.parse({ target, context: 'social', reason: 'other', messageIds: ['34'] })).toThrow();
    expect(() => reportRequestSchema.parse({ target, context: 'profile', reason: 'other', conversationId: '12', messageIds: ['34'] })).toThrow();
  });

  it('copy the chat as evidence only when they name a conversation; a chat report always does', () => {
    expect(reportCopiesChat('chat', undefined)).toBe(true);
    expect(reportCopiesChat('chat', '12')).toBe(true);
    expect(reportCopiesChat('social', '12')).toBe(true);
    expect(reportCopiesChat('social', undefined)).toBe(false);
    expect(reportCopiesChat('social', null)).toBe(false);
    for (const context of ['profile', 'photo', 'call', undefined] as const) expect(reportCopiesChat(context, '12'), String(context)).toBe(false);
  });
});

describe('bulk actions on people', () => {
  // Public ids: 13 letters, the last two counting.
  const ids = (count: number) => Array.from({ length: count }, (_, i) => `abcdefghijk${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}`);
  const base = (users: string[]) => ({ requestId: '0b8f1d52-3c1e-4f0a-9d6b-2f1e0c9a7b3d', users, confirm: users.length });

  it('takes 2 to 50 people, each once, and what each kind takes', () => {
    expect(adminBulkSchemas.warn.safeParse({ ...base(ids(2)), reason: 'spam', reasonTexts: { fa: 'x', tr: 'y' } }).success).toBe(true);
    expect(adminBulkSchemas.warn.safeParse({ ...base(ids(BULK_USERS_MAX)), reason: 'spam' }).success).toBe(true);
    expect(adminBulkSchemas.warn.safeParse({ ...base(ids(1)), reason: 'spam' }).success).toBe(false);
    expect(adminBulkSchemas.warn.safeParse({ ...base(ids(BULK_USERS_MAX + 1)), reason: 'spam' }).success).toBe(false);
    const [one] = ids(1);
    expect(adminBulkSchemas.warn.safeParse({ ...base([one!, one!]), reason: 'spam' }).success).toBe(false);
    expect(adminBulkSchemas.suspend.safeParse({ ...base(ids(2)), reason: 'spam' }).success).toBe(false);
    expect(adminBulkSchemas.warn.safeParse({ ...base(ids(2)), reason: 'spam', endsAt: '2030-01-01T00:00:00.000Z' }).success).toBe(false);
    expect(adminBulkSchemas.ban.safeParse({ ...base(ids(2)), reason: 'spam', reportId: '1' }).success).toBe(false);
    expect(adminBulkSchemas.shadowban.safeParse({ ...base(ids(2)), reason: 'spam', reasonTexts: { en: 'x' } }).success).toBe(false);
    expect(adminBulkSchemas.warn.safeParse({ ...base(ids(2)), reason: 'spam', reasonTexts: { de: 'x' } }).success).toBe(false);
    expect(adminBulkSchemas['revoke-sessions'].safeParse({ ...base(ids(2)), note: 'n' }).success).toBe(true);
    expect(adminBulkSchemas['revoke-sessions'].safeParse({ ...base(ids(2)), reason: 'spam' }).success).toBe(false);
  });

  it('is a restricted permission (users.* does not cover it) with its own audit action', () => {
    expect(isRestrictedPermission('users.bulk')).toBe(true);
    expect(grantCovers('users.*', 'users.bulk')).toBe(false);
    expect(grantCovers('*', 'users.bulk')).toBe(true);
    expect(auditActions).toContain('user.bulk');
  });
});
