import type { Redis } from 'ioredis';
import type { BrakeId } from '../../controls.js';
import type { KeyBuilder } from '../kv/keys.js';
import { CAMPAIGN_COUNTERS_TTL_SECONDS, CAMPAIGN_WORK_TTL_SECONDS } from './campaigns.js';

/**
 * Campaigns that a brake stopped: those on their way when it closed, and
 * those whose time came while it was closed. Each is marked in `cmp:hold`
 * and out of the running set, so that the others are neither slowed down nor
 * kept waiting by it. The mark outlives the brake: a push that was held back
 * for a reason does not go to thousands of people because a clock ran out.
 * Only the campaign's own page lets it go on, or cancels it.
 *
 * The API marks them as it closes the brake; the worker does the same for
 * whatever it finds while the brake is closed.
 */

/** The brakes that stop campaigns: their own, and the one on the pushes nobody waits for. */
export const campaignBrakes = ['open.campaigns', 'open.pushes'] as const satisfies readonly BrakeId[];

/** Marks campaigns as stopped; what they still have to send stays theirs ({@link keepCampaign}). */
export async function pauseCampaigns(redis: Redis, keys: KeyBuilder, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await redis
    .multi()
    .hset(keys.campaignHold(), Object.fromEntries(ids.map((id) => [id, 'paused'])))
    .srem(keys.campaignRunning(), ...ids)
    .exec();
}

/** Keeps what a stopped campaign still has to send, and its figures, for as long as it is looked at. */
export async function keepCampaign(redis: Redis, keys: KeyBuilder, id: string): Promise<void> {
  await redis
    .multi()
    .expire(keys.campaignQueue(id), CAMPAIGN_WORK_TTL_SECONDS)
    .expire(keys.campaignCursor(id), CAMPAIGN_WORK_TTL_SECONDS)
    .expire(keys.campaignPrepared(id), CAMPAIGN_WORK_TTL_SECONDS)
    .expire(keys.campaignCounters(id), CAMPAIGN_COUNTERS_TTL_SECONDS)
    .exec();
}

/** Marks every campaign that is being sent, and every one whose time has come; answers which. */
export async function pauseDueCampaigns(redis: Redis, keys: KeyBuilder, nowMs: number): Promise<string[]> {
  const [running, due] = await Promise.all([redis.smembers(keys.campaignRunning()), redis.zrangebyscore(keys.campaignDue(), '-inf', nowMs)]);
  const ids = [...new Set([...running, ...due])];
  await pauseCampaigns(redis, keys, ids);
  return ids;
}

/**
 * Lets a stopped campaign go on at the worker's next look (`sending`: it had
 * begun). It counts from this moment then: nobody is late because of the
 * wait, and whoever's quiet hours have begun since gets it after them.
 */
export async function resumeCampaign(redis: Redis, keys: KeyBuilder, id: string, sending: boolean, nowMs: number): Promise<void> {
  const multi = redis.multi().hdel(keys.campaignHold(), id).hset(keys.campaignResumed(), id, String(nowMs)).zadd(keys.campaignDue(), nowMs, id);
  if (sending) multi.sadd(keys.campaignRunning(), id);
  const replies = await multi.exec();
  const failed = replies?.find(([error]) => error !== null)?.[0];
  if (!replies || failed) throw failed ?? new Error('the campaign was not let go on');
}
