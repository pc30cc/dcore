import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';
import { deviceNews, type DeviceNews } from '../../codes.js';
import { ID_EPOCH_MS, composeId, idTime } from '../../ids.js';
import { NEWS_KEEP_MS, NEWS_LIST_MAX } from '../../news.js';
import { appDrawnPush, type PushPayload } from '../../push.js';
import { chatKeys } from '../chat/keys.js';
import type { KeyBuilder } from '../kv/keys.js';
import { luaScript, runScript } from '../kv/scripts.js';

/**
 * The pushes that wait for a phone which asks for them itself
 * (`news:<device id>`, kv-core; the steps and the shape: news.lua). The
 * worker puts every push it sends to such a phone in its list as well, with
 * the id FCM's copy carries; `GET /v1/devices/current/news` hands them out
 * and lets go of what the phone has.
 */

/** Nothing is put by for a phone that neither registered nor asked for this long: it is gone. */
export const NEWS_ASK_SECONDS = 14 * 86_400;
/** How long a message taken back is remembered: as long as a push about it may wait. */
export const NEWS_UNSENT_SECONDS = NEWS_KEEP_MS / 1_000;

const script = luaScript(new URL('./news.lua', import.meta.url), 'news', 2);

function run(redis: Redis, keys: KeyBuilder, deviceId: string, args: readonly (string | number)[]): Promise<unknown> {
  return runScript(redis, script, [keys.news(deviceId), keys.newsAsk(deviceId)], args);
}

/**
 * The id of a push, the same however often it is made and whichever way it
 * goes: a positive 63-bit id of the time it was decided at, with 22 bits of
 * a hash of its name (its job; a call; a campaign and a person) where other
 * ids hold their generator and sequence. Of two pushes the later one has the
 * greater id.
 */
export function pushId(name: string, atMs: number): string {
  const bits = createHash('sha256').update(name).digest().readUInt32BE(0) >>> 10;
  return composeId({ ms: Math.max(Math.floor(atMs), ID_EPOCH_MS + 1), generator: bits >>> 12, sequence: bits & 0xfff }).toString();
}

/** A push as it is put by. */
export interface NewsPush {
  id: string;
  /** What it takes the place of: its tag, a call's ring, else itself. */
  slot: string;
  /** When it is of no use any more (epoch ms); never past three days. */
  expiresMs: number;
  data: Record<string, string>;
  /** Its body once the message it is about was taken back ({@link messageAfterUnsent}); absent: the one in `data` says nothing of it. */
  plainBody?: string | undefined;
}

/** The slot of a call's ring, which its stop takes over. */
export const ringSlot = (callId: string): string => `ring:${callId}`;

/** The ids of a call's ring and of its stop, from the call's id alone: the stop's is the later one, so a ring that comes late never takes its place. */
export function ringPushIds(callId: string): { ring: string; stop: string } {
  const placedMs = Math.max(idTime(callId).getTime(), ID_EPOCH_MS + 1);
  return { ring: pushId(`ring.${callId}`, placedMs), stop: pushId(`ring-stop.${callId}`, placedMs + 1) };
}

/** The entry of a push sent now under `id`; `expiresMs`: for one that ends before its TTL (a ring). */
export function newsPush(payload: PushPayload, id: string, nowMs: number, options: { slot?: string | undefined; expiresMs?: number | undefined } = {}): NewsPush {
  return {
    id,
    slot: options.slot ?? payload.tag ?? id,
    expiresMs: Math.min(options.expiresMs ?? nowMs + payload.ttlSeconds * 1_000, nowMs + NEWS_KEEP_MS),
    data: appDrawnPush(payload, id).data,
    plainBody: payload.plainBody,
  };
}

/** The phone registered as one that asks: its list is ready for the next push. */
export async function openNews(redis: Redis, keys: KeyBuilder, deviceId: string): Promise<void> {
  await run(redis, keys, deviceId, ['open', NEWS_ASK_SECONDS]);
}

/** Everything kept for these phones' news. */
export const newsKeys = (keys: KeyBuilder, deviceIds: readonly string[]): string[] => deviceIds.flatMap((id) => [keys.news(id), keys.newsAsk(id)]);

/** Phones that ask no more (signed out, or no longer said so): what waited for them goes. */
export async function forgetNews(redis: Redis, keys: KeyBuilder, deviceIds: readonly string[]): Promise<void> {
  if (deviceIds.length > 0) await redis.del(...newsKeys(keys, deviceIds));
}

/** What {@link putNews} did: `gone`, no phone asked for this list for a long time; `older`, a newer push holds the slot. */
export type NewsPut = 'put' | 'same' | 'older' | 'gone';

function entryArgs(push: NewsPush, way: number, nowMs: number): (string | number)[] {
  // No type has a key of this name, and the phone is never told it.
  return [nowMs, NEWS_LIST_MAX, push.slot, push.id, push.expiresMs, way, JSON.stringify({ ...push.data, plainBody: push.plainBody })];
}

/** Puts a push by for a phone; `way`: how it asks (devices.news). A push that is there already stays as it is. */
export async function putNews(redis: Redis, keys: KeyBuilder, deviceId: string, way: number, push: NewsPush, nowMs: number): Promise<NewsPut> {
  return (await run(redis, keys, deviceId, ['put', ...entryArgs(push, way, nowMs)])) as NewsPut;
}

/** What {@link stopNews} did: `removed`, the phone never got it or needs no stop; else the stop was put by. */
export type NewsStop = NewsPut | 'removed';

/**
 * What waits in a slot is over: a phone that never got it hears nothing of
 * it, one that did gets the stop in its place. Without `stop` it only goes.
 */
export async function stopNews(redis: Redis, keys: KeyBuilder, deviceId: string, way: number, slot: string, stop: NewsPush | null, nowMs: number): Promise<NewsStop> {
  const args = stop ? entryArgs({ ...stop, slot }, way, nowMs) : [nowMs, NEWS_LIST_MAX, slot, 0, 0, way, ''];
  return (await run(redis, keys, deviceId, ['stop', ...args])) as NewsStop;
}

/** An entry as the phone's request finds it. */
export interface WaitingNews {
  number: string;
  id: string;
  sentMs: number;
  expiresMs: number;
  /** Handed out before; the phone has not said that it got it. */
  given: boolean;
  data: Record<string, string>;
  /** Its body once the message it is about was taken back; absent: the one in `data`. */
  plainBody?: string | undefined;
}

const ENTRY = /^([0-9]+) ([0-9]+) ([0-9]+) ([0-9]+) ([01]) (.*)$/s;

function waitingOf(value: string): WaitingNews {
  const m = ENTRY.exec(value);
  if (!m) throw new TypeError('news: an entry that no step writes');
  const { plainBody, ...data } = JSON.parse(m[6]!) as Record<string, string>;
  return { number: m[1]!, id: m[2]!, sentMs: Number(m[3]), expiresMs: Number(m[4]), given: m[5] === '1', data, ...(plainBody === undefined ? {} : { plainBody }) };
}

/**
 * A phone asks: what it has (`after`, the last one it got, and everything
 * handed out before it) goes, and what waits is read, oldest first. Nothing
 * is handed out yet: {@link giveNews} does that for what is still of use.
 */
export async function takeNews(redis: Redis, keys: KeyBuilder, deviceId: string, after: string | undefined, nowMs: number): Promise<{ way: DeviceNews; items: WaitingNews[] }> {
  const [way, ...entries] = (await run(redis, keys, deviceId, ['take', nowMs, after ?? '', NEWS_ASK_SECONDS])) as string[];
  return { way: way ? deviceNews.name(Number(way)) : 'none', items: entries.map(waitingOf) };
}

/**
 * Hands out the entries of `give` and drops those of `drop` (by number), as
 * one step: the ones still there, each with whether it is the first time. A
 * call that stopped ringing since {@link takeNews} is not among them.
 */
export async function giveNews(redis: Redis, keys: KeyBuilder, deviceId: string, give: readonly WaitingNews[], drop: readonly WaitingNews[]): Promise<Map<string, { first: boolean }>> {
  const reply = (await run(redis, keys, deviceId, ['give', give.length, ...give.map((e) => e.number), ...drop.map((e) => e.number)])) as string[];
  const out = new Map<string, { first: boolean }>();
  for (let i = 0; i < reply.length; i += 2) out.set(reply[i]!, { first: reply[i + 1] === '1' });
  return out;
}

/** A message its sender took back: a push about it is not sent any more, or not handed out. */
export async function noteUnsent(redis: Redis, keys: KeyBuilder, messageId: string): Promise<void> {
  await redis.set(keys.newsUnsent(messageId), 1, 'EX', NEWS_UNSENT_SECONDS);
}

/**
 * What a push is about once its message was taken back: the newest message
 * that counted for the person after it, while they have not read it and its
 * sender has not taken it back as well. One push speaks for every message of
 * its ten minutes (`push:m:`), so the others must not go with the first.
 * Null: nothing is left to tell.
 */
export async function messageAfterUnsent(redis: Redis, keys: KeyBuilder, unsent: { conversationId: string; messageId: string; side: 'lo' | 'hi'; readUpTo: string | null }): Promise<string | null> {
  const newest = await redis.hget(chatKeys(keys).lastMessage(unsent.conversationId), `u${unsent.side}`);
  if (!newest || BigInt(newest) <= BigInt(unsent.messageId) || (unsent.readUpTo !== null && BigInt(newest) <= BigInt(unsent.readUpTo))) return null;
  return (await redis.exists(keys.newsUnsent(newest))) === 1 ? null : newest;
}
