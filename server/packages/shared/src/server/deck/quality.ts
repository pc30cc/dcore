import type { ChainableCommander, Redis } from 'ioredis';
import { likeWeek, type KeyBuilder } from '../kv/keys.js';
import { luaScript, queueScript, scriptReplied } from '../kv/scripts.js';

/**
 * The decision counters behind `discovery.quality` (how often a person is
 * liked: likes received per decision received) and `discovery.giving` (how
 * often they like: likes made per decision made), each stored by the quality
 * job relative to everyone's rate (500 is exactly the average), kv-core:
 *
 * - `pq:<uid>`: a hash per person, per like week `w` ({@link likeWeek}):
 *   `w:r` decisions received (likes, super likes and passes on the person),
 *   `w:l` likes and super likes received, `w:m` decisions made, `w:g` likes
 *   and super likes made; its lifetime starts again at every write;
 * - `pq:all`: the same fields for everyone (the priors);
 * - `pq:dirty`: the people whose counters moved since the quality job read
 *   them (the swiper and every target of a batch).
 *
 * A batch's decisions (its accepted swipes on people it took out of the
 * swiper's deck queue) are counted by one script (`pq.lua`) sent in the
 * batch's counter MULTI, so counting costs no round trip and no statement.
 * The script counts nothing for a swiper in `sb:ids` (the shadowbanned ids),
 * nor for anyone while `sb:ids` does not exist: once built it always holds
 * the member {@link SHADOWBANNED_SENTINEL} (no user has id 0), so a missing
 * set is one not built yet or lost. The moderation effects add and remove a
 * person there (a shadowban adds the sentinel too), the purge removes them,
 * and the quality job rebuilds the whole set every hour.
 */

/** The member `sb:ids` always holds once built (no user has id 0): the set's existence is what the counting script checks. */
export const SHADOWBANNED_SENTINEL = '0';

/** Lifetime of a person's counters and of the priors, from their last write. */
export const DECISIONS_TTL_SECONDS = 35 * 86_400;
/** Like weeks the quality job reads: the current one and the three before it. */
export const QUALITY_WEEKS = 4;
/** Weeks before those whose fields the quality job deletes (older ones cannot outlive the counters' lifetime). */
export const QUALITY_STALE_WEEKS = 6;
/** The four counters of a week, in the order the job reads them. */
export const DECISION_FIELDS = ['r', 'l', 'm', 'g'] as const;
export type DecisionField = (typeof DECISION_FIELDS)[number];

const decisionsScript = luaScript(new URL('./pq.lua', import.meta.url), 'pq', null);

/** One accepted swipe of a batch: its target, and whether it was a like or a super like. */
export interface SwipeDecision {
  targetId: string;
  liked: boolean;
}

/** The keys and arguments of a batch's `pq.lua` call. */
export interface DecisionsCall {
  keys: string[];
  args: string[];
}

/** A batch's call (null when it has no decision). */
export function decisionsCall(keys: KeyBuilder, swiperId: string, decisions: readonly SwipeDecision[], now: number): DecisionsCall | null {
  if (decisions.length === 0) return null;
  return {
    keys: [keys.shadowbanned(), keys.decisionsAll(), keys.decisionsDirty(), keys.decisions(swiperId), ...decisions.map((d) => keys.decisions(d.targetId))],
    args: [swiperId, String(likeWeek(now)), String(DECISIONS_TTL_SECONDS), ...decisions.flatMap((d) => [d.targetId, d.liked ? '1' : '0'])],
  };
}

/** Adds a batch's call to a MULTI or a pipeline (EVALSHA: no round trip of its own). */
export function queueDecisions(chain: ChainableCommander, call: DecisionsCall): void {
  queueScript(chain, decisionsScript, call.keys, call.args);
}

/** The decisions a queued call counted (0 for a shadowbanned swiper, and while `sb:ids` does not exist); its error thrown; run again with EVAL on NOSCRIPT. */
export async function decisionsReplied(redis: Redis, call: DecisionsCall, reply: [Error | null, unknown] | undefined): Promise<number> {
  return Number(await scriptReplied(redis, decisionsScript, call.keys, call.args, reply));
}

/** The like weeks the quality job reads at `now`, oldest first. */
export function qualityWeeks(now: number): number[] {
  const w = likeWeek(now);
  return Array.from({ length: QUALITY_WEEKS }, (_, i) => w - (QUALITY_WEEKS - 1) + i);
}

/** The fields the quality job reads at `now`: `<week>:<field>` for each of {@link qualityWeeks} and {@link DECISION_FIELDS}. */
export function decisionFields(now: number): string[] {
  return qualityWeeks(now).flatMap((w) => DECISION_FIELDS.map((f) => `${w}:${f}`));
}

/** The fields of the {@link QUALITY_STALE_WEEKS} weeks before {@link qualityWeeks}: no longer read, deleted by the job. */
export function staleDecisionFields(now: number): string[] {
  const first = qualityWeeks(now)[0]!;
  return Array.from({ length: QUALITY_STALE_WEEKS }, (_, i) => first - QUALITY_STALE_WEEKS + i).flatMap((w) => DECISION_FIELDS.map((f) => `${w}:${f}`));
}

export interface DecisionTotals {
  /** Decisions received. */
  r: number;
  /** Likes and super likes received. */
  l: number;
  /** Decisions made. */
  m: number;
  /** Likes and super likes made. */
  g: number;
}

/** Sums the values of {@link decisionFields} (as HMGET returns them) per counter; a missing or unreadable value counts 0. */
export function decisionTotals(values: readonly (string | null)[]): DecisionTotals {
  const totals: DecisionTotals = { r: 0, l: 0, m: 0, g: 0 };
  values.forEach((value, i) => {
    const n = Number(value ?? 0);
    if (Number.isFinite(n) && n > 0) totals[DECISION_FIELDS[i % DECISION_FIELDS.length]!] += n;
  });
  return totals;
}

/**
 * A shadowban given (true) or lifted (false): the person's swipes stop or
 * start counting. A shadowban adds {@link SHADOWBANNED_SENTINEL} with the
 * person, so the set it makes is one the counting script reads.
 */
export async function markShadowbanned(redis: Redis, keys: KeyBuilder, userId: string, shadowbanned: boolean): Promise<void> {
  if (shadowbanned) await redis.sadd(keys.shadowbanned(), SHADOWBANNED_SENTINEL, userId);
  else await redis.srem(keys.shadowbanned(), userId);
}

/**
 * Replaces `sb:ids` with `ids` and {@link SHADOWBANNED_SENTINEL} at once:
 * they are written to a key of their own, then RENAMEd over it, in one
 * MULTI, so the set exists after every rebuild, also with nobody
 * shadowbanned.
 */
export async function replaceShadowbanned(redis: Redis, keys: KeyBuilder, ids: readonly string[], chunk = 1_000): Promise<void> {
  const target = keys.shadowbanned();
  const next = keys.shadowbannedRebuild();
  const tx = redis.multi();
  tx.del(next);
  tx.sadd(next, SHADOWBANNED_SENTINEL);
  for (let i = 0; i < ids.length; i += chunk) tx.sadd(next, ...ids.slice(i, i + chunk));
  tx.rename(next, target);
  const replies = await tx.exec();
  const failed = replies?.find(([error]) => error !== null)?.[0];
  if (!replies || failed) throw failed ?? new Error('sb:ids rebuild aborted');
}
