import type { Redis } from 'ioredis';
import type { SpamDetector } from '../../api/adminUsers.js';
import { idTime } from '../../ids.js';
import type { StatsCounterName } from '../../stats.js';
import { holdsContactDetails, type PatternText } from '../chat/cautions.js';
import { decisionsCall, decisionsReplied, queueDecisions, type SwipeDecision } from '../deck/quality.js';
import { utcDay, type KeyBuilder } from '../kv/keys.js';
import { luaScript, runScript } from '../kv/scripts.js';
import { STATS_COUNTER_TTL_SECONDS } from '../stats/counters.js';

/**
 * The automatic spam detectors' Valkey side (kv-core):
 *
 * - like burst: a person's swipes and likes of the hour (`sp:sw:<uid>:<hour>`,
 *   a hash `n`, `l`, 2 h), counted in the same MULTI as the dashboard's day
 *   counters, so a swipe costs no extra round trip;
 * - copied messages: one text's conversations (`sp:cp:<uid>:<hash>`), added
 *   by the send script itself (`chat/send.lua`);
 * - early links: the people a person sent a link or a contact to, in new
 *   conversations and message requests (`sp:el:<uid>`, user ids, so a
 *   request and then its conversation count once), added by the send script
 *   and by the MULTI that keeps a sent request's record;
 * - the firing check (`sp:quiet`, `sp:fired`): one script, run only when a
 *   count crosses its threshold.
 *
 * Nothing here reads PostgreSQL; the report a firing files is the caller's
 * one statement (the shared-device check's one read is the sign-up's).
 */

/** Lifetime of a person's hour of swipes. */
export const SPAM_SWIPES_TTL_SECONDS = 2 * 3_600;
/** A detector files at most once a day per person. */
export const SPAM_FIRED_TTL_SECONDS = 86_400;
/** After a detector's report is closed with no violation, it stays quiet on the person this long. */
export const SPAM_QUIET_TTL_SECONDS = 14 * 86_400;
/** A text shorter than this (code points, trimmed) is not counted. */
export const COPIED_MIN_CHARS = 20;
/** The normalised text keeps this many code points. */
export const COPIED_KEEP_CHARS = 200;
/** A copied-messages report's sample keeps this many code points. */
export const COPIED_SAMPLE_MAX = 300;
/** reports.priority of a detector's report. */
export const DETECTOR_PRIORITY = 40;
/** reports.priority of a shared-device report. */
export const SHARED_DEVICE_PRIORITY = 30;
/** How long a person's early-links conversations are counted (`sp:el`), from the first. */
export const EARLY_LINKS_WINDOW_SECONDS = 86_400;

const fireScript = luaScript(new URL('./spamFire.lua', import.meta.url), 'spam-fire', 2);

/** The hour a swipe counts in (hours since the epoch). */
export function spamHour(now: number): number {
  return Math.floor(now / 3_600_000);
}

/**
 * What the copied-messages detector compares: compatibility form, lower
 * case, without digits, spaces, punctuation, symbols, emoji and their
 * joiners and selectors, and the invisible format characters; the first
 * {@link COPIED_KEEP_CHARS} code points. Empty when nothing is left.
 */
// The class lists lone combining marks (the keycap, the variation selectors) on purpose.
const COPIED_DROPPED = /[\p{N}\p{Z}\s\p{P}\p{S}\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\p{Cf}\p{Cc}\u20e3\ufe00-\ufe0f]/gu;

export function normaliseCopiedText(text: string): string {
  const kept = text.normalize('NFKC').toLowerCase().replace(COPIED_DROPPED, '');
  return Array.from(kept).slice(0, COPIED_KEEP_CHARS).join('');
}

/** Whether a sent text is one the copied-messages detector counts (long enough, and something left once normalised). */
export function copiedTextCounts(text: string): boolean {
  return Array.from(text.trim()).length >= COPIED_MIN_CHARS && normaliseCopiedText(text) !== '';
}

/** A sample of a sent text for the report's evidence. */
export function copiedSample(text: string): string {
  return Array.from(text.trim()).slice(0, COPIED_SAMPLE_MAX).join('');
}

/**
 * Whether a text counts for early links: it holds contact details
 * (`holdsContactDetails`: an address, a domain, a handle, a phone number,
 * an e-mail address, a card number, an IBAN or a crypto address), whatever
 * else it holds; money words and requests alone never count. It takes the
 * text, or the text the send prepared once (`preparePatternText`).
 */
export function earlyLinkText(text: string | PatternText): boolean {
  return holdsContactDetails(text);
}

/** Whether a conversation is new for early links: its match (the id carries its time) younger than `hours`. */
export function earlyConversation(matchId: string, hours: number, now: number = Date.now()): boolean {
  return now - idTime(matchId).getTime() < hours * 3_600_000;
}

export interface SentRequestRecord {
  /** The request's retry record (`idem:req:<uid>:<clientId>`), set with its lifetime. */
  key: string;
  value: string;
  ttlSeconds: number;
}

/**
 * A sent message request's record (a plain `SET`) and, when `early` is given
 * (its text has a link or a contact), its target joining the sender's
 * early-links count (`sp:el:<uid>`, the window set by its first member) in
 * the same round trip: one MULTI. Returns the count when the target was new
 * to it, else 0.
 */
export async function keepSentRequest(
  redis: Redis,
  keys: KeyBuilder,
  record: SentRequestRecord,
  early?: { userId: string; targetId: string },
): Promise<number> {
  if (!early) {
    await redis.set(record.key, record.value, 'EX', record.ttlSeconds);
    return 0;
  }
  const key = keys.spamEarlyLinks(early.userId);
  const replies = await redis
    .multi()
    .set(record.key, record.value, 'EX', record.ttlSeconds)
    .pfadd(key, early.targetId)
    .expire(key, EARLY_LINKS_WINDOW_SECONDS, 'NX')
    .pfcount(key)
    .exec();
  if (!replies) throw new Error('sent request: the transaction was discarded');
  const failed = replies.find(([error]) => error !== null)?.[0];
  if (failed) throw failed;
  return Number(replies[1]?.[1]) === 1 ? Number(replies[3]?.[1]) : 0;
}

/**
 * Targets of texts with a link or a contact sent outside a conversation (a
 * like's comment) joining the sender's early-links count (`sp:el:<uid>`, the
 * window set by its first member): one MULTI. Returns the count after the
 * last target that was new to it, else 0.
 */
export async function countEarlyLinks(redis: Redis, keys: KeyBuilder, userId: string, targetIds: readonly string[]): Promise<number> {
  if (targetIds.length === 0) return 0;
  const key = keys.spamEarlyLinks(userId);
  const multi = redis.multi();
  for (const targetId of targetIds) multi.pfadd(key, targetId).expire(key, EARLY_LINKS_WINDOW_SECONDS, 'NX').pfcount(key);
  const replies = await multi.exec();
  if (!replies) throw new Error('early links: the transaction was discarded');
  const failed = replies.find(([error]) => error !== null)?.[0];
  if (failed) throw failed;
  let count = 0;
  for (let i = 0; i < targetIds.length; i += 1) {
    if (Number(replies[i * 3]?.[1]) === 1) count = Number(replies[i * 3 + 2]?.[1]);
  }
  return count;
}

export interface SwipeCounts {
  like: number;
  superlike: number;
  pass: number;
}

export interface HourOfSwipes {
  /** Swipes of the hour, this batch included. */
  swipes: number;
  /** Likes and super likes of the hour, this batch included. */
  likes: number;
}

/** The hour's totals after a batch, and the decision counters' failure when they failed (the rest was counted). */
export interface CountedSwipes extends HourOfSwipes {
  decisionsError?: unknown;
}

/**
 * Adds a batch's accepted swipes to the dashboard's day counters and to the
 * person's hour (`sp:sw`), and the batch's `decisions` to the decision
 * counters (`pq.lua`, see `deck/quality.ts`), in one MULTI; returns the
 * hour's totals after it, or null when the batch counted nothing.
 */
export async function countSwipes(
  redis: Redis,
  keys: KeyBuilder,
  userId: string,
  counts: SwipeCounts,
  now: number = Date.now(),
  decisions: readonly SwipeDecision[] = [],
): Promise<CountedSwipes | null> {
  const swipes = counts.like + counts.superlike + counts.pass;
  if (swipes <= 0) return null;
  const likes = counts.like + counts.superlike;
  const hour = keys.spamSwipes(userId, spamHour(now));
  const multi = redis.multi();
  multi.hincrby(hour, 'n', swipes).hincrby(hour, 'l', likes).expire(hour, SPAM_SWIPES_TTL_SECONDS);
  const day = utcDay(now);
  for (const [name, n] of Object.entries(counts) as [StatsCounterName, number][]) {
    if (!Number.isInteger(n) || n <= 0) continue;
    const key = keys.statsCounter(name, day);
    multi.incrby(key, n).expire(key, STATS_COUNTER_TTL_SECONDS, 'NX');
  }
  // Last, so the replies above keep their places.
  const pq = decisionsCall(keys, userId, decisions, now);
  if (pq) queueDecisions(multi, pq);
  const replies = await multi.exec();
  if (!replies) throw new Error('swipe counters: the transaction was discarded');
  const failed = (pq ? replies.slice(0, -1) : replies).find(([error]) => error !== null)?.[0];
  if (failed) throw failed;
  const counted: CountedSwipes = { swipes: Number(replies[0]?.[1]), likes: Number(replies[1]?.[1]) };
  if (pq) {
    try {
      await decisionsReplied(redis, pq, replies.at(-1));
    } catch (error) {
      counted.decisionsError = error;
    }
  }
  return counted;
}

export interface LikeBurstRule {
  minSwipes: number;
  /** Likes at least this share of the swipes (0.8 to 1). */
  ratio: number;
}

/** Whether an hour's counts are a like burst (the share compared in millionths, so 190 of 200 is 0.95). */
export function isLikeBurst(hour: HourOfSwipes, rule: LikeBurstRule): boolean {
  return hour.swipes >= rule.minSwipes && hour.likes * 1_000_000 >= Math.round(rule.ratio * 1_000_000) * hour.swipes;
}

/** Whether this batch took the hour over the line: a burst after it and none before it. */
export function likeBurstCrossed(after: HourOfSwipes, batch: SwipeCounts, rule: LikeBurstRule): boolean {
  if (!isLikeBurst(after, rule)) return false;
  const before = { swipes: after.swipes - (batch.like + batch.superlike + batch.pass), likes: after.likes - (batch.like + batch.superlike) };
  return !isLikeBurst(before, rule);
}

/** The firing check: true when the detector may file on the person now (no quiet period, not filed in the last day). */
export async function claimDetectorFiring(redis: Redis, keys: KeyBuilder, detector: SpamDetector, userId: string): Promise<boolean> {
  const reply = await runScript(redis, fireScript, [keys.spamQuiet(detector, userId), keys.spamFired(detector, userId)], [SPAM_FIRED_TTL_SECONDS]);
  return Number(reply) === 1;
}

/** Gives the day's firing back (the report was not filed after all). */
export async function releaseDetectorFiring(redis: Redis, keys: KeyBuilder, detector: SpamDetector, userId: string): Promise<void> {
  await redis.del(keys.spamFired(detector, userId));
}

/** The detector stays quiet on the person for {@link SPAM_QUIET_TTL_SECONDS} (a report of it closed with no violation). */
export async function quietDetector(redis: Redis, keys: KeyBuilder, detector: SpamDetector, userId: string): Promise<void> {
  await redis.set(keys.spamQuiet(detector, userId), '1', 'EX', SPAM_QUIET_TTL_SECONDS);
}
