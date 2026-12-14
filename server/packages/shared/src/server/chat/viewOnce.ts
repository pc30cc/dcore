import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { KeyBuilder } from '../kv/keys.js';
import { jobId } from '../queues.js';
import { chatKeys } from './keys.js';

/**
 * View-once photos: a photo message (kind 2) with flag 16 and `"vo":1` in
 * its body, whose file the recipient fetches once, through
 * `POST /v1/conversations/:id/media/:mediaId/open` (a link valid 60 s from
 * the first opening); `GET .../media/:mediaId` never serves it.
 *
 * kv-core:
 * - `vo:<mediaId>`: the first opening's time (ms), set once (`SET NX`), 30
 *   days; `x` once the daily sweep found it unopened past
 *   `chat.view_once_days` (also `SET NX`, so an opening and the sweep never
 *   both win).
 * - `vom:<mediaId>` JSON {m, i, s, u?}: the conversation, the message and its
 *   sender, written before the send's append (a send that ends in a replay
 *   writes the kept message's again), and `u` once the sender took it back.
 *   It is what the open and the media link read (no statement), kept
 *   {@link VIEW_ONCE_RECORD_TTL_SECONDS} and again by every clear that a
 *   legal hold delays.
 * - `vo:due` sorted set, member `<m>:<mediaId>:<messageId>`, score the send
 *   time (ms): photos nobody opened yet, for the sweep; an opening or an
 *   unsend takes its member out.
 *
 * The row is changed rarely, by the worker only:
 * - `chat/view-once` (`view-once.<mediaId>`), queued by the first opening:
 *   once `wb:msg` is durable past the message, flag 32 (opened) with one
 *   UPDATE, and `chat/view-once-clear` queued for 24 h after the opening;
 * - `chat/view-once-clear` (`view-once-clear.<mediaId>`): flags 32 and 64
 *   (opened, file deleted) with one UPDATE, then the file is deleted; while
 *   a legal hold names the conversation or either person, nothing changes
 *   and the job looks again a day later;
 * - `chat/view-once-sweep` (daily, under a lease): photos unopened past
 *   `chat.view_once_days` get the `x` mark, flag 64 (one UPDATE per batch)
 *   and their files deleted; held ones keep their file and stay in
 *   `vo:due` until the hold is released.
 */

export function viewOnceKeys(keys: KeyBuilder) {
  return {
    mark: (mediaId: string) => keys.raw('vo', mediaId),
    record: (mediaId: string) => keys.raw('vom', mediaId),
    due: () => keys.raw('vo', 'due'),
  };
}

/** How long the opening mark is kept (the row's flag 32 is written well within it). */
export const VIEW_ONCE_MARK_TTL_SECONDS = 30 * 86_400;
/** How long the record is kept: past the longest `chat.view_once_days` (30), its clear and a margin. */
export const VIEW_ONCE_RECORD_TTL_SECONDS = 45 * 86_400;
/** The opened photo's file is deleted this long after the first opening. */
export const VIEW_ONCE_CLEAR_DELAY_MS = 24 * 3_600_000;
/** A file a legal hold keeps is looked at again this often. */
export const VIEW_ONCE_HOLD_RECHECK_MS = 24 * 3_600_000;
/** Photos per sweep statement. */
export const VIEW_ONCE_SWEEP_BATCH = 500;

const ID = z.string().regex(/^[1-9][0-9]{0,18}$/);

export const viewOnceRecordSchema = z.object({ m: ID, i: ID, s: ID, u: z.literal(1).optional() });
export type ViewOnceRecord = z.infer<typeof viewOnceRecordSchema>;

export function parseViewOnceRecord(raw: string | null | undefined): ViewOnceRecord | null {
  if (!raw) return null;
  try {
    const parsed = viewOnceRecordSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** The member of `vo:due` of one photo. */
export function viewOnceDueMember(matchId: string, mediaId: string, messageId: string): string {
  return `${matchId}:${mediaId}:${messageId}`;
}

export function parseViewOnceDueMember(member: string): { matchId: string; mediaId: string; messageId: string } | null {
  const m = /^([1-9][0-9]{0,18}):([1-9][0-9]{0,18}):([1-9][0-9]{0,18})$/.exec(member);
  return m ? { matchId: m[1]!, mediaId: m[2]!, messageId: m[3]! } : null;
}

/** The `vo:` marks of these photos, by media id (one MGET; none for an empty list). */
export async function readViewOnceMarks(core: Redis, keys: KeyBuilder, mediaIds: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = [...new Set(mediaIds)];
  if (ids.length === 0) return out;
  const v = viewOnceKeys(keys);
  const values = await core.mget(...ids.map((id) => v.mark(id)));
  ids.forEach((id, i) => {
    const value = values[i];
    if (typeof value === 'string') out.set(id, value);
  });
  return out;
}

const LIST_FLAGS = `if redis.call('HGET', KEYS[1], 'id') == ARGV[1] then
  local f = tonumber(redis.call('HGET', KEYS[1], 'f') or '0') or 0
  redis.call('HSET', KEYS[1], 'f', bit.bor(f, tonumber(ARGV[2])))
  return 1
end
return 0`;

/** The list's copy of the newest message (`lm:<m>`) gets these flag bits when it is still this message. */
export async function addListFlags(core: Redis, keys: KeyBuilder, matchId: string, messageId: string, bits: number): Promise<boolean> {
  return Number(await core.eval(LIST_FLAGS, 1, chatKeys(keys).lastMessage(matchId), messageId, String(bits))) === 1;
}

// ─── Jobs ─────────────────────────────────────────────────────────────────

export const viewOnceJobNames = { opened: 'view-once', clear: 'view-once-clear', sweep: 'view-once-sweep' } as const;

export const viewOnceJobIds = {
  opened: (mediaId: string) => jobId('view-once', mediaId),
  clear: (mediaId: string) => jobId('view-once-clear', mediaId),
};

export const viewOnceOpenedJobSchema = z.object({ matchId: ID, messageId: ID, mediaId: ID, openedAtMs: z.number().int().nonnegative() });
export type ViewOnceOpenedJob = z.infer<typeof viewOnceOpenedJobSchema>;

export const viewOnceClearJobSchema = z.object({ matchId: ID, messageId: ID, mediaId: ID });
export type ViewOnceClearJob = z.infer<typeof viewOnceClearJobSchema>;
