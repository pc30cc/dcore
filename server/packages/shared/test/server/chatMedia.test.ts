import { describe, expect, it } from 'vitest';
import { chatMediaUploadSchema, sendMessageSchema, VOICE_MAX_MS } from '../../src/api/chat.js';
import { composeId } from '../../src/ids.js';
import {
  audioContainerMatches,
  chatMediaKey,
  chatMediaPrefix,
  createPublicIds,
  decodeImageBody,
  decodeVoiceBody,
  encodeImageBody,
  encodeVoiceBody,
  FakeObjectStorage,
  isViewOnce,
  messageOf,
  parseMediaIntent,
  parseMessageEntry,
  parseViewOnceDueMember,
  parseViewOnceRecord,
  previewOf,
  messageEntryFields,
  VIEW_ONCE_EXPIRED_MARK,
  viewOnceClearJobSchema,
  viewOnceDueMember,
  viewOnceJobIds,
  viewOnceOpenedAt,
  viewOnceOpenedJobSchema,
  viewOnceStateOf,
} from '../../src/server/index.js';

const ids = createPublicIds(Buffer.alloc(32, 7).toString('base64url'), Buffer.alloc(32, 9).toString('base64url'));
const at = Date.UTC(2026, 10, 6, 9, 14, 3, 120);
const idAt = (ms: number, seq = 0) => composeId({ ms, generator: 3, sequence: seq }).toString();

describe('voice messages', () => {
  it('keep their recording under the conversation, and a summary as the body', () => {
    expect(chatMediaKey('77', '555')).toBe('m/77/555');
    expect(chatMediaKey('77', '555').startsWith(chatMediaPrefix('77'))).toBe(true);
    const body = encodeVoiceBody({ mime: 'audio/mp4', durationMs: 7_420 });
    expect(decodeVoiceBody(body)).toEqual({ mime: 'audio/mp4', durationMs: 7_420 });
    for (const bad of [null, '', 'hi', '{"v":2,"mt":"audio/mp4","ms":1000}', '{"v":1,"mt":"audio/wav","ms":1000}', `{"v":1,"mt":"audio/ogg","ms":${VOICE_MAX_MS + 1}}`, '{"v":1,"mt":"audio/ogg","ms":1000,"x":1}']) {
      expect(decodeVoiceBody(bad)).toBeNull();
    }
  });

  it('render as their recording: its id, type and length, never a URL, a ref or the summary', () => {
    const sender = '123456789';
    const body = encodeVoiceBody({ mime: 'audio/ogg', durationMs: 1_500 });
    const stored = { id: idAt(at), matchId: '77', senderId: sender, refId: '555', kind: 3, flags: 0, body };
    const voice = messageOf({ publicIds: ids }, stored);
    expect(voice).toEqual({ id: idAt(at), conversationId: '77', senderId: ids.user.encode(sender), kind: 'voice', media: { id: '555', mime: 'audio/ogg', durationMs: 1_500 }, at: '2026-11-06T09:14:03.120Z' });
    // Taken back or hidden: the kind alone.
    expect(messageOf({ publicIds: ids }, { ...stored, flags: 8, body: null })).toEqual({ id: idAt(at), conversationId: '77', senderId: ids.user.encode(sender), kind: 'voice', at: '2026-11-06T09:14:03.120Z' });
    expect(messageOf({ publicIds: ids }, { ...stored, flags: 2 }).media).toBeUndefined();
    // The list preview never carries the summary.
    expect(previewOf({ kind: 3, body })).toBe('');
    expect(previewOf({ kind: 2, body })).toBe('');
    // Through the stream as any message.
    const fields = messageEntryFields(stored);
    const record: Record<string, string> = {};
    for (let i = 0; i < fields.length; i += 2) record[fields[i]!] = fields[i + 1]!;
    expect(parseMessageEntry(record)).toEqual(stored);
  });

  it('are sent naming their upload only, within the limits', () => {
    const clientId = '9f1c1b0e-34c5-4f71-9a51-5d0b8a4e8d11';
    expect(sendMessageSchema.safeParse({ clientId, kind: 'voice', mediaId: '555' }).success).toBe(true);
    expect(sendMessageSchema.safeParse({ clientId, kind: 'voice' }).success).toBe(false);
    expect(sendMessageSchema.safeParse({ clientId, kind: 'voice', mediaId: '555', body: 'x' }).success).toBe(false);
    expect(sendMessageSchema.safeParse({ clientId, kind: 'voice', mediaId: '555', refId: '1' }).success).toBe(false);
    const upload = { kind: 'voice', mime: 'audio/mp4', bytes: 40_000, durationMs: 5_000 };
    expect(chatMediaUploadSchema.safeParse(upload).success).toBe(true);
    for (const bad of [{ mime: 'audio/mpeg' }, { bytes: 10 }, { bytes: 2_500_001 }, { durationMs: 400 }, { durationMs: 120_001 }, { kind: 'image' }]) {
      expect(chatMediaUploadSchema.safeParse({ ...upload, ...bad }).success).toBe(false);
    }
  });

  it('read their intent only when it is one', () => {
    const intent = { u: '1', m: '77', mt: 'audio/mp4', b: 4_000, ms: 2_000, t: at };
    expect(parseMediaIntent(JSON.stringify(intent))).toEqual(intent);
    expect(parseMediaIntent(JSON.stringify({ ...intent, s: '99' }))?.s).toBe('99');
    for (const bad of [null, '', 'nope', JSON.stringify({ ...intent, mt: 'audio/wav' }), JSON.stringify({ ...intent, u: 'x' })]) expect(parseMediaIntent(bad)).toBeNull();
  });

  it('are the container they claim: MPEG-4 by its ftyp box, Ogg by its capture pattern', () => {
    const mp4 = Uint8Array.from([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]);
    const ogg = new TextEncoder().encode('OggS\u0000\u0002');
    expect(audioContainerMatches('audio/mp4', mp4)).toBe(true);
    expect(audioContainerMatches('audio/ogg', ogg)).toBe(true);
    expect(audioContainerMatches('audio/mp4', ogg)).toBe(false);
    expect(audioContainerMatches('audio/ogg', mp4)).toBe(false);
    expect(audioContainerMatches('audio/mp4', mp4.slice(0, 7))).toBe(false);
    expect(audioContainerMatches('audio/ogg', new Uint8Array())).toBe(false);
  });

  it('are sniffed by their first bytes only (the fake store as S3 would)', async () => {
    const storage = new FakeObjectStorage();
    await storage.putObject('uploads', 'm/77/555', new Uint8Array(1_000).fill(7), { contentType: 'audio/mp4' });
    expect((await storage.getObject('uploads', 'm/77/555', { firstBytes: 64 }))?.length).toBe(64);
    expect(await storage.getObject('uploads', 'm/77/556', { firstBytes: 64 })).toBeNull();
  });
});

describe('view-once photos', () => {
  const sender = '123456789';
  const summary = { mime: 'image/webp' as const, width: 800, height: 600, blurhash: 'LEHV6nWB2yk8pyo0adR*.7kCMdnj' };
  const DAY = 86_400_000;

  it('keep "vo":1 in their body beside flag 16, and read as one from either', () => {
    const body = encodeImageBody({ ...summary, viewOnce: true });
    expect(JSON.parse(body)).toEqual({ v: 1, mt: 'image/webp', w: 800, h: 600, bh: summary.blurhash, vo: 1 });
    expect(decodeImageBody(body)).toEqual({ ...summary, viewOnce: true });
    expect(decodeImageBody(encodeImageBody(summary))).toEqual(summary);
    expect(decodeImageBody(JSON.stringify({ v: 1, mt: 'image/webp', w: 8, h: 8, bh: summary.blurhash, vo: 2 }))).toBeNull();
    expect(isViewOnce({ kind: 2, flags: 16, body: null })).toBe(true);
    expect(isViewOnce({ kind: 2, flags: 0, body })).toBe(true);
    expect(isViewOnce({ kind: 2, flags: 0, body: encodeImageBody(summary) })).toBe(false);
    expect(isViewOnce({ kind: 3, flags: 16, body: null })).toBe(false);
  });

  it('render without size or placeholder, opened from the flag or a mark, expired when swept or past their days', () => {
    const stored = { id: idAt(at), matchId: '77', senderId: sender, refId: '555', kind: 2, flags: 16, body: encodeImageBody({ ...summary, viewOnce: true }) };
    const base = { id: idAt(at), conversationId: '77', senderId: ids.user.encode(sender), kind: 'image', at: '2026-11-06T09:14:03.120Z' };
    const now = at + 60_000;
    const read = (extra: Record<string, unknown> = {}) => ({ publicIds: ids, viewOnce: { now, days: 14, ...extra } });
    expect(messageOf(read(), stored)).toEqual({ ...base, media: { id: '555', mime: 'image/webp', viewOnce: true } });
    expect(messageOf(read(), { ...stored, flags: 16 | 32 }).media).toEqual({ id: '555', mime: 'image/webp', viewOnce: true, opened: true });
    expect(messageOf(read({ marks: new Map([['555', String(at + 1_000)]]) }), stored).media).toMatchObject({ opened: true });
    expect(messageOf(read({ marks: new Map([['555', VIEW_ONCE_EXPIRED_MARK]]) }), stored).media).toMatchObject({ expired: true });
    expect(messageOf(read(), { ...stored, flags: 16 | 64 }).media).toMatchObject({ expired: true });
    // Opened, then its file deleted: opened for good.
    expect(messageOf(read({ now: at + 40 * DAY }), { ...stored, flags: 16 | 32 | 64 }).media).toEqual({ id: '555', mime: 'image/webp', viewOnce: true, opened: true });
    expect(messageOf(read({ now: at + 14 * DAY }), stored).media).toMatchObject({ expired: true });
    expect(messageOf(read({ now: at + 14 * DAY - 1 }), stored).media).not.toHaveProperty('expired');
    expect(messageOf(read({ now: at + 3 * DAY, days: 2 }), stored).media).toMatchObject({ expired: true });
    // A list's copy has no body: the flag says it is one. A history page's taken-back photo has none either: no media.
    expect(messageOf(read({ listCopy: true }), { ...stored, body: null }).media).toEqual({ id: '555', mime: 'image/webp', viewOnce: true });
    expect(messageOf(read(), { ...stored, body: null }).media).toBeUndefined();
    expect(messageOf(read(), { ...stored, flags: 16 | 8, body: null }).media).toBeUndefined();
    expect(messageOf(read(), { ...stored, flags: 16 | 2 }).media).toBeUndefined();
    // A photo that is not one keeps its size and placeholder.
    expect(messageOf(read(), { ...stored, flags: 0, body: encodeImageBody(summary) }).media).toEqual({ id: '555', mime: 'image/webp', w: 800, h: 600, blurhash: summary.blurhash });
  });

  it('read their state from a mark that is a time, and nothing else', () => {
    expect(viewOnceOpenedAt(String(at))).toBe(at);
    for (const mark of [null, undefined, '', 'x', '0', '-5', '12a', '99999999999999999']) expect(viewOnceOpenedAt(mark)).toBeNull();
    expect(viewOnceStateOf({ id: idAt(at), flags: 16, refId: '555' }, { now: at, marks: new Map([['555', 'junk']]) })).toBe('new');
  });

  it('keep a record, a due member and job data the worker can trust', () => {
    expect(parseViewOnceRecord(JSON.stringify({ m: '77', i: '88', s: '99' }))).toEqual({ m: '77', i: '88', s: '99' });
    expect(parseViewOnceRecord(JSON.stringify({ m: '77', i: '88', s: '99', u: 1 }))?.u).toBe(1);
    for (const bad of [null, '', 'x', JSON.stringify({ m: '77', i: '88' }), JSON.stringify({ m: 'a', i: '88', s: '99' })]) expect(parseViewOnceRecord(bad)).toBeNull();
    expect(parseViewOnceDueMember(viewOnceDueMember('77', '555', '88'))).toEqual({ matchId: '77', mediaId: '555', messageId: '88' });
    expect(parseViewOnceDueMember('77:555')).toBeNull();
    expect(viewOnceJobIds.opened('555')).toBe('view-once.555');
    expect(viewOnceJobIds.clear('555')).toBe('view-once-clear.555');
    expect(viewOnceOpenedJobSchema.safeParse({ matchId: '77', messageId: '88', mediaId: '555', openedAtMs: at }).success).toBe(true);
    expect(viewOnceClearJobSchema.safeParse({ matchId: '77', messageId: '88' }).success).toBe(false);
  });

  it('are sent only as photos', () => {
    const send = { clientId: '3d2c1b0a-9f8e-4d7c-8b6a-5f4e3d2c1b0a', kind: 'image', mediaId: '1287390234923417942', viewOnce: true };
    expect(sendMessageSchema.safeParse(send).success).toBe(true);
    expect(sendMessageSchema.safeParse({ ...send, kind: 'voice' }).success).toBe(false);
    expect(sendMessageSchema.safeParse({ clientId: send.clientId, kind: 'text', body: 'hi', viewOnce: true }).success).toBe(false);
    expect(sendMessageSchema.safeParse({ clientId: send.clientId, kind: 'text', body: 'hi' }).success).toBe(true);
  });
});
