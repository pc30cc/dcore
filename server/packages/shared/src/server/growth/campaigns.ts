import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import { CAMPAIGN_OPEN_SIG } from '../../push.js';
import { luaScript, runScript } from '../kv/scripts.js';
import type { KeyBuilder } from '../kv/keys.js';
import type { Redis } from 'ioredis';

/**
 * Campaign state in Valkey (kv-core): the queue of recipients by due time,
 * the counters that become the results, the openers, the tracked sample, the
 * per-person daily cap. No per-recipient row is ever written to PostgreSQL.
 */

/** TTL of a campaign's queue, cursor and tracked sample (s). */
export const CAMPAIGN_WORK_TTL_SECONDS = 4 * 86_400;
/** TTL of a campaign's counters and openers (s). */
export const CAMPAIGN_COUNTERS_TTL_SECONDS = 30 * 86_400;
/** TTL of a person's daily cap counter (s). */
export const CAMPAIGN_CAP_TTL_SECONDS = 2 * 86_400;

/** The counters a campaign keeps (`cmp:<id>:n`). */
export const campaignCounterNames = [
  'targeted',
  'noDevice',
  'noText',
  'capped',
  'skipped',
  'late',
  'failed',
  'sent',
  'devices',
  'cleared',
  'tracked',
  'sampled',
  'found',
  /** Results runs done ("came back" is measured once one ran). */
  'checks',
] as const;
export type CampaignCounter = (typeof campaignCounterNames)[number];
export type CampaignCounters = Record<CampaignCounter, number>;

export function emptyCounters(): CampaignCounters {
  return Object.fromEntries(campaignCounterNames.map((name) => [name, 0])) as CampaignCounters;
}

/** Counters from a `HGETALL` (missing ones 0). */
export function countersOf(hash: Record<string, string> | null | undefined): CampaignCounters {
  const out = emptyCounters();
  if (hash) for (const name of campaignCounterNames) out[name] = Math.max(0, Number(hash[name] ?? 0) || 0);
  return out;
}

/** "Came back": the found share of the sample, scaled to everyone tracked; null when nothing could be measured. */
export function returnedOf(counters: Pick<CampaignCounters, 'tracked' | 'sampled' | 'found'>, measured: boolean): number | null {
  if (!measured) return null;
  if (counters.sampled === 0) return 0;
  return Math.round((counters.found * counters.tracked) / counters.sampled);
}

const popScript = luaScript(new URL('./pop.lua', import.meta.url), 'campaign-pop', 1);
const capScript = luaScript(new URL('./cap.lua', import.meta.url), 'campaign-cap', null);
const openScript = luaScript(new URL('./open.lua', import.meta.url), 'campaign-open', 2);

/** Takes up to `count` recipients due by `nowMs` off the queue: `[uid, dueMs]` pairs. */
export async function popDueRecipients(redis: Redis, keys: KeyBuilder, campaignId: string, nowMs: number, count: number): Promise<[string, number][]> {
  const flat = (await runScript(redis, popScript, [keys.campaignQueue(campaignId)], [nowMs, count])) as string[];
  const out: [string, number][] = [];
  for (let i = 0; i < flat.length; i += 2) out.push([flat[i]!, Number(flat[i + 1])]);
  return out;
}

/** Counts one campaign push per person against their local day's cap; true where it may go. */
export async function takeDailyCaps(redis: Redis, keys: KeyBuilder, people: readonly { userId: string; day: string }[], cap: number): Promise<boolean[]> {
  if (people.length === 0) return [];
  const replies = (await runScript(
    redis,
    capScript,
    people.map((p) => keys.campaignPersonDay(p.userId, p.day)),
    [cap, CAMPAIGN_CAP_TTL_SECONDS],
  )) as number[];
  return replies.map((r) => Number(r) === 1);
}

/** The HKDF label of the open proof's key: no other key is derived from the same secret under it. */
const OPEN_SIG_LABEL = 'campaign-open-sig/v1';
const OPEN_SIG_BYTES = 12;

/**
 * The key of campaign open proofs, derived with HKDF-SHA256 from the public-id key (`ID_PUBLIC_KEY`, base64url,
 * which the API and the worker both hold) under its own label, so the proof reveals nothing of that key and
 * neither use can stand in for the other.
 */
export function campaignOpenKey(publicIdKey: string): Buffer {
  const secret = Buffer.from(publicIdKey, 'base64url');
  if (secret.length < 32) throw new RangeError('the open proof key needs a secret of at least 32 bytes');
  return Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), OPEN_SIG_LABEL, 32));
}

/** A recipient's open proof of one campaign: HMAC-SHA256 of `<campaign id>:<user id>`, its first 12 bytes in base64url (16 characters). */
export function campaignOpenSig(key: Buffer, campaignId: string, userId: string): string {
  return createHmac('sha256', key).update(`${campaignId}:${userId}`).digest().subarray(0, OPEN_SIG_BYTES).toString('base64url');
}

/** Whether a proof the app sent back is this person's for this campaign (constant time; anything malformed is not). */
export function campaignOpenSigMatches(key: Buffer, campaignId: string, userId: string, sig: unknown): boolean {
  if (typeof sig !== 'string' || !CAMPAIGN_OPEN_SIG.test(sig)) return false;
  return timingSafeEqual(Buffer.from(campaignOpenSig(key, campaignId, userId)), Buffer.from(sig));
}

/** Records an app's open of a campaign push; false when the campaign never sent (nothing written). */
export async function recordCampaignOpen(redis: Redis, keys: KeyBuilder, campaignId: string, userId: string): Promise<boolean> {
  const done = await runScript(redis, openScript, [keys.campaignCounters(campaignId), keys.campaignOpens(campaignId)], [userId, CAMPAIGN_COUNTERS_TTL_SECONDS]);
  return Number(done) === 1;
}
