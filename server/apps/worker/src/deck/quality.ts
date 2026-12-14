import { shadowbannedIds, writeDiscoveryRates, type DiscoveryRates } from '@app/db';
import { decisionFields, decisionTotals, replaceShadowbanned, staleDecisionFields, type DecisionTotals } from '@app/shared/server';
import { releaseLease, takeLease } from '../lease.js';
import type { JobContext } from '../queues/types.js';
import { deckSettingsOf } from './settings.js';

/**
 * `quality` (queue `maint`, hourly, under the lease `pq:lease`): the like
 * rates of discovery from the decision counters the swipes keep in Valkey
 * (`deck/quality.ts` of the shared package).
 *
 * 1. `sb:ids` is rebuilt from PostgreSQL (one statement: the shadowbanned
 *    accounts but the purged ones), always with its member 0, so the set
 *    exists even with nobody shadowbanned (the counting script counts
 *    nothing while it is missing): a set that was lost or went stale heals
 *    here. A shadowban given or lifted between the read and the RENAME is
 *    right again at the next run.
 * 2. The priors, once per run: everyone's counters of the last four like
 *    weeks (`pq:all`), mR = likes received per decision received and
 *    mG = likes made per decision made, each {@link QUALITY_PRIOR_MEAN}
 *    while its denominator is under {@link QUALITY_PRIOR_MIN}, then clamped
 *    to {@link QUALITY_MEAN_MIN}-{@link QUALITY_MEAN_MAX}.
 * 3. `SPOP pq:dirty` {@link QUALITY_BATCH} at a time until it is empty:
 *    each person's last four weeks (one pipeline per batch, which also
 *    deletes the fields of the weeks before), then the Bayesian rates
 *    pR = (L + k · mR) / (R + k) and pG = (G + k · mG) / (M + k),
 *    k = `deck.quality_prior`, each stored relative to everyone's:
 *    quality = round(1000 · pR / (pR + mR)) and
 *    giving = round(1000 · pG / (pG + mG)), clamped to 0-1000. 500 is
 *    exactly the average and what a person with no decision gets (the
 *    columns' default, so an unrated person ranks with the average ones);
 *    the top is 1000 / (1 + mean). One UPDATE per batch, its ids sorted
 *    ascending, changes only the rows whose values move (people not in
 *    discovery are left out by its join). A batch that fails goes back into
 *    `pq:dirty`.
 *
 * Statements: one for `sb:ids` and one per batch (the settings come from the
 * process's cached snapshot). A person who comes back into discovery keeps
 * the defaults until their next decision received or made. A failed run gives
 * the lease back, so the queue's retry can run.
 */

export const QUALITY_LEASE_MS = 55 * 60_000;
export const QUALITY_BATCH = 1_000;
/** A run stops after this many batches; the next run takes the rest. */
export const QUALITY_MAX_BATCHES = 2_000;
/** A prior's denominator below this takes {@link QUALITY_PRIOR_MEAN} instead of everyone's rate. */
export const QUALITY_PRIOR_MIN = 1_000;
export const QUALITY_PRIOR_MEAN = 0.3;
/** A prior's bounds: a mean of 0 or 1 would make every value 0 or 500 alike (or divide by zero). */
export const QUALITY_MEAN_MIN = 0.01;
export const QUALITY_MEAN_MAX = 0.99;
/** The value of a person exactly at everyone's average, and of one with no decision. */
export const QUALITY_AVERAGE = 500;
const ID = /^[1-9][0-9]{0,18}$/;

export interface QualityPriors {
  /** Likes received per decision received (everyone's), clamped. */
  mR: number;
  /** Likes made per decision made (everyone's), clamped. */
  mG: number;
}

/** A prior's mean held to {@link QUALITY_MEAN_MIN}-{@link QUALITY_MEAN_MAX} ({@link QUALITY_PRIOR_MEAN} when it is no number). */
export function clampMean(mean: number): number {
  if (!Number.isFinite(mean)) return QUALITY_PRIOR_MEAN;
  return Math.min(QUALITY_MEAN_MAX, Math.max(QUALITY_MEAN_MIN, mean));
}

export function qualityPriors(all: DecisionTotals): QualityPriors {
  return {
    mR: clampMean(all.r >= QUALITY_PRIOR_MIN ? all.l / all.r : QUALITY_PRIOR_MEAN),
    mG: clampMean(all.m >= QUALITY_PRIOR_MIN ? all.g / all.m : QUALITY_PRIOR_MEAN),
  };
}

/** The Bayesian rate p = (hits + k · mean) / (total + k) (the mean itself without data or weight). */
export function bayesRate(hits: number, total: number, k: number, mean: number): number {
  const weight = Math.max(0, k);
  return total + weight > 0 ? (hits + weight * mean) / (total + weight) : mean;
}

/**
 * The stored value of a rate relative to everyone's: round(1000 · p / (p + mean)) with p = {@link bayesRate}, the
 * mean clamped ({@link clampMean}), the result clamped to 0-1000. No data gives exactly {@link QUALITY_AVERAGE}; a
 * person at the mean gives it too; the top (p = 1) is 1000 / (1 + mean).
 */
export function relativeRate(hits: number, total: number, k: number, mean: number): number {
  const m = clampMean(mean);
  const p = Math.max(0, bayesRate(hits, total, k, m));
  return Math.min(1_000, Math.max(0, Math.round((1_000 * p) / (p + m))));
}

/** A person's quality and giving from their totals, the priors and `k`. */
export function qualityRates(own: DecisionTotals, priors: QualityPriors, k: number): { quality: number; giving: number } {
  return { quality: relativeRate(own.l, own.r, k, priors.mR), giving: relativeRate(own.g, own.m, k, priors.mG) };
}

export interface QualityResult {
  leased: boolean;
  /** Shadowbanned people in `sb:ids` after the rebuild (its member 0 not counted). */
  shadowbanned: number;
  /** People whose rates were worked out. */
  people: number;
  /** Discovery rows whose values changed. */
  written: number;
  batches: number;
}

function check(replies: [Error | null, unknown][] | null): [Error | null, unknown][] {
  if (!replies) throw new Error('quality: the pipeline was discarded');
  const failed = replies.find(([error]) => error !== null)?.[0];
  if (failed) throw failed;
  return replies;
}

export async function qualityJob(context: JobContext, now: number = Date.now()): Promise<QualityResult> {
  const { services, redis, config, log } = context;
  const { keys, pg } = services;
  const lease = keys.qualityLease();
  if (!(await takeLease(redis, lease, QUALITY_LEASE_MS, config.workerId))) return { leased: false, shadowbanned: 0, people: 0, written: 0, batches: 0 };
  try {
    const banned = await shadowbannedIds(pg);
    await replaceShadowbanned(redis, keys, banned);

    const k = (await deckSettingsOf(services, redis, log).get({ fresh: true })).qualityPrior;
    const fields = decisionFields(now);
    const stale = staleDecisionFields(now);
    const all = check(await redis.pipeline().hmget(keys.decisionsAll(), ...fields).hdel(keys.decisionsAll(), ...stale).exec());
    const priors = qualityPriors(decisionTotals(all[0]![1] as (string | null)[]));

    let people = 0;
    let written = 0;
    let batches = 0;
    while (batches < QUALITY_MAX_BATCHES) {
      const popped = await redis.spop(keys.decisionsDirty(), QUALITY_BATCH);
      if (popped.length === 0) break;
      batches += 1;
      const ids = popped.filter((id) => ID.test(id));
      if (ids.length === 0) continue;
      try {
        const pipeline = redis.pipeline();
        for (const id of ids) pipeline.hmget(keys.decisions(id), ...fields).hdel(keys.decisions(id), ...stale);
        const replies = check(await pipeline.exec());
        const rates: DiscoveryRates[] = ids.map((userId, i) => ({ userId, ...qualityRates(decisionTotals(replies[2 * i]![1] as (string | null)[]), priors, k) }));
        written += await writeDiscoveryRates(pg, rates);
        people += ids.length;
      } catch (error) {
        // Read again by the next run (or this one's retry).
        await redis.sadd(keys.decisionsDirty(), ...ids).catch((err: unknown) => log.error({ err }, 'quality: a failed batch was not queued again; its people wait for their next decision'));
        throw error;
      }
    }
    log.info({ shadowbanned: banned.length, people, written, batches, k, mR: priors.mR, mG: priors.mG }, 'quality: like rates written');
    return { leased: true, shadowbanned: banned.length, people, written, batches };
  } catch (error) {
    await releaseLease(redis, lease, config.workerId).catch(() => undefined);
    throw error;
  }
}
