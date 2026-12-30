import { createHash } from 'node:crypto';
import { campaignChunk, campaignFinish, campaignRead, campaignsDue, campaignStart, campaignStats, campaignTargets, type CampaignRow } from '@app/db';
import { CAMPAIGN_LIMITS, CAMPAIGN_MEMORY_SHARE, campaignSegmentArgs, campaignSendMode, campaignStatus, pushPayload, type AppConfig } from '@app/shared';
import {
  CAMPAIGN_COUNTERS_TTL_SECONDS,
  CAMPAIGN_WORK_TTL_SECONDS,
  afterQuiet,
  campaignBrakes,
  campaignOpenKey,
  campaignOpenSig,
  countersOf,
  jobId,
  keepCampaign,
  localDayKey,
  pauseCampaigns,
  popDueRecipients,
  pushId,
  returnedOf,
  takeDailyCaps,
  utcDay,
  zonedInstant,
  type CampaignCounter,
  type CampaignCounters,
} from '@app/shared/server';
import { addJob } from '../deck/enqueue.js';
import { deckSettingsOf, isBraked } from '../deck/settings.js';
import { takeLease } from '../lease.js';
import { deliverPush, noWay, pushWaysOf, reachable, type PushDevice } from '../push/deliver.js';
import { pushLocale } from '../push/texts.js';
import type { JobContext } from '../queues/types.js';
import { cityZones } from './zones.js';

/**
 * Push campaigns in the worker (queue `campaigns`, concurrency 1). No
 * recipient is ever written to PostgreSQL: the walk queues people in Valkey
 * by the time their push is due, the sends pop them, and counters become the
 * campaign's results.
 *
 * - `tick` (every 30 s, lease 25 s): looks at the campaigns due in `cmp:due`.
 *   A scheduled one starts (one statement) unless three are sending, the
 *   day's starts reached `max_per_day`, or kv-core uses more than 60 % of its
 *   memory (it waits, and the panel shows why). A sending one gets a `send`
 *   job when people are due, and ends (one statement) once its walk is done
 *   and its queue empty. A cancelled one is cleared. No statement otherwise.
 * - `prepare`: the walk of the opted-in accounts (`campaign_chunk()`, 5,000
 *   index entries a statement, 20 a run, resumable from `cmp:<id>:pc`); each
 *   chunk's people, counters and cursor go in one MULTI, so a retry never
 *   counts twice. A person's zone is their home city's, else their country's,
 *   else UTC; "now" and "at" wait for the end of the local quiet hours;
 *   "local" is the wall time in that zone (more than an hour past: late).
 *   While kv-core is above the memory share the walk pauses (the next run
 *   in 5 minutes), so a large audience cannot fill it after the start. A
 *   stored audience that does not parse ends the campaign as failed.
 * - `send`: pops due people in batches of 500 (paced by `rate_per_minute`
 *   shared by the sending campaigns), checks them again (one statement a
 *   batch; the base rule and the segment's home cities), counts the person's local day against the daily cap, samples
 *   those not active today (at most 20,000, to measure who came back), and
 *   pushes to each device in its language (else the account's), through FCM
 *   and into the list of a phone that asks for its news itself. A batch
 *   whose checks fail before any push goes back on the queue with its caps
 *   given back, and the job is retried.
 * - `send` and `prepare` that find the campaign cancelled set its cancel
 *   marker (the API's own may have failed), so the tick clears it.
 * - While a brake on campaigns is closed nothing starts, and a campaign on
 *   its way stops before its next batch or chunk. Each is marked `paused` in
 *   `cmp:hold` and stays so when the brake opens again: only its page lets it
 *   go on (or cancels it). It counts from that moment then (`cmp:resumed`):
 *   the wait makes nobody late, and whoever's quiet hours have begun since
 *   gets it after them.
 * - `results` (24, 48 and 72 h after the end, then 73 h for the final
 *   figures): the sample against `la:<day>`; the final run keeps the counts
 *   in the row (one statement). "Came back" stays unmeasured while no
 *   daily active set of those days exists.
 * - `test`: one push to a test account's devices of the campaign's store,
 *   nothing counted; it carries campaign id 0 and no open proof, so its open
 *   is never counted.
 * - Every push of a send carries the recipient's open proof (`openSig`, a MAC
 *   of the campaign and the person under a key derived from the public-id
 *   key), which the open report must send back for the open to count.
 * - `sweep` (hourly, lease 50 min): re-arms scheduled campaigns a lost
 *   `cmp:due` entry would leave behind, ends as failed a sending campaign
 *   whose counters Valkey lost (never sending twice), rebuilds the running set.
 */

export const CHUNK_SCAN = 5_000;
export const CHUNKS_PER_RUN = 20;
export const SEND_BATCH = 500;
export const SEND_RUN_MS = 25_000;
const SEND_PARALLEL = 50;
const TICK_LEASE_MS = 25_000;
const SWEEP_LEASE_MS = 50 * 60_000;
const LATE_LOCAL_MS = 3_600_000;
/** How long a walk waits while kv-core is above the memory share. */
const MEMORY_WAIT_MS = 5 * 60_000;
/** How often a campaign that a brake stopped is looked at. */
const PAUSED_LOOK_MS = 60_000;
/** The campaign id a test push carries: the app opens its destination and never reports it. */
export const TEST_PUSH_CAMPAIGN_ID = '0';
const CANCELLED = campaignStatus.code('cancelled');
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** When the results runs go, after the end (the last one keeps the final figures). */
export const RESULT_DELAYS_MS = [24 * HOUR_MS, 48 * HOUR_MS, 72 * HOUR_MS, 73 * HOUR_MS] as const;

type Message = Record<string, { title: string; body: string } | undefined>;

/** The text of a device: its language's, else the account's; null when the campaign has neither. */
export function textFor(message: Message, deviceLocale: string | null | undefined, accountLocale: string): { title: string; body: string } | null {
  for (const locale of [deviceLocale ? pushLocale(deviceLocale) : null, pushLocale(accountLocale)]) {
    const text = locale ? message[locale] : undefined;
    if (text && text.title.trim() !== '' && text.body.trim() !== '') return { title: text.title, body: text.body };
  }
  return null;
}

function quietOf(settings: AppConfig['campaigns.settings']): { start: number; end: number } | null {
  return settings.quiet_start === null || settings.quiet_end === null ? null : { start: settings.quiet_start, end: settings.quiet_end };
}

/** When a person's push is due (null: a local time already more than an hour past for them). */
export function dueOf(row: Pick<CampaignRow, 'sendMode' | 'scheduledAtMs' | 'localDate' | 'localMinute' | 'startedAtMs'>, zone: string, nowMs: number, quiet: { start: number; end: number } | null): number | null {
  if (row.sendMode === campaignSendMode.code('local') && row.localDate !== null && row.localMinute !== null) {
    const at = zonedInstant(row.localDate, row.localMinute, zone);
    if (at < nowMs - LATE_LOCAL_MS) return null;
    return Math.max(at, nowMs);
  }
  const base = row.sendMode === campaignSendMode.code('at') && row.scheduledAtMs !== null ? row.scheduledAtMs : (row.startedAtMs ?? nowMs);
  return afterQuiet(base, zone, quiet);
}

/** The figures a campaign keeps; the openers never above the people counted as sent (as the admin wire reads them). */
export function statsOf(c: CampaignCounters, opened: number, final: boolean): Record<string, unknown> {
  return {
    targeted: c.targeted,
    noDevice: c.noDevice,
    noText: c.noText,
    capped: c.capped,
    skipped: c.skipped,
    late: c.late,
    failed: c.failed,
    sent: c.sent,
    devices: c.devices,
    opened: Math.min(opened, c.sent),
    tracked: c.tracked,
    returned: returnedOf(c, c.checks > 0),
    final,
  };
}

function trackHash(campaignId: string, userId: string): number {
  return createHash('sha256').update(`${campaignId}:${userId}`).digest().readUInt32BE(0);
}

async function figures(context: JobContext, id: string): Promise<{ counters: CampaignCounters; opened: number; exists: boolean }> {
  const k = context.services.keys;
  const replies = await context.redis.multi().hgetall(k.campaignCounters(id)).pfcount(k.campaignOpens(id)).exec();
  const hash = (replies?.[0]?.[1] ?? {}) as Record<string, string>;
  return { counters: countersOf(hash), opened: Number(replies?.[1]?.[1] ?? 0) || 0, exists: Object.keys(hash).length > 0 };
}

async function memoryTight(context: JobContext): Promise<boolean> {
  const info = await context.redis.info('memory');
  const used = Number(/used_memory:(\d+)/.exec(info)?.[1] ?? 0);
  const max = Number(/maxmemory:(\d+)/.exec(info)?.[1] ?? 0);
  return max > 0 && used > max * CAMPAIGN_MEMORY_SHARE;
}

function nextUtcMidnight(nowMs: number): number {
  return Math.floor(nowMs / DAY_MS) * DAY_MS + DAY_MS;
}

/**
 * A campaign the worker finds cancelled: its marker (the API sets it after
 * the commit, which may have failed) and an immediate look by the tick,
 * whose cancelled path keeps the figures, clears the queue and queues the
 * results.
 */
async function markCancelled(context: JobContext, id: string): Promise<void> {
  const k = context.services.keys;
  await context.redis.multi().set(k.campaignCancelled(id), '1', 'EX', CAMPAIGN_WORK_TTL_SECONDS).zadd(k.campaignDue(), 0, id).exec();
}

/**
 * Whether a brake on campaigns is closed. What this process holds may be
 * seconds old, so a closed one is looked up once more: a campaign that
 * somebody let go on right after opening the brake is not stopped again by
 * what was before.
 */
async function brakeClosed({ redis, services, log }: JobContext): Promise<boolean> {
  const source = deckSettingsOf(services, redis, log);
  return isBraked(await source.get(), ...campaignBrakes) && isBraked(await source.get({ fresh: true }), ...campaignBrakes);
}

/**
 * Whether a brake holds the campaign: one that is closed now, or one that was
 * closed since it began. The second reads the mark the first left, which goes
 * only when somebody lets the campaign go on.
 */
async function heldByBrake(context: JobContext, id: string): Promise<boolean> {
  const { redis, services } = context;
  if (!(await brakeClosed(context))) return (await redis.hget(services.keys.campaignHold(), id)) === 'paused';
  await pauseCampaigns(redis, services.keys, [id]);
  return true;
}

/** The moment a campaign that a brake had stopped was let go on; 0: it never stood still. */
async function resumedAtOf(context: JobContext, id: string): Promise<number> {
  return Number(await context.redis.hget(context.services.keys.campaignResumed(), id)) || 0;
}

/** A batch taken off the queue whose checks failed before any push: back on the queue at its due times, its caps given back. */
async function putBack(context: JobContext, id: string, batch: readonly [string, number][], capKeys: readonly string[]): Promise<void> {
  const k = context.services.keys;
  const multi = context.redis.multi();
  if (batch.length > 0) multi.zadd(k.campaignQueue(id), ...batch.flatMap(([uid, due]) => [due, uid])).expire(k.campaignQueue(id), CAMPAIGN_WORK_TTL_SECONDS);
  for (const key of capKeys) multi.decr(key);
  await multi.exec();
}

/** After the end or a cancel: the work keys go, the sample is fixed, the results runs are queued. */
async function wrapUp(context: JobContext, id: string): Promise<void> {
  const { redis, config } = context;
  const k = context.services.keys;
  const sampled = await redis.zcard(k.campaignTracked(id));
  await redis
    .multi()
    .hset(k.campaignCounters(id), 'sampled', String(sampled))
    .srem(k.campaignRunning(), id)
    .zrem(k.campaignDue(), id)
    .hdel(k.campaignHold(), id)
    .hdel(k.campaignResumed(), id)
    .del(k.campaignQueue(id), k.campaignCursor(id), k.campaignPrepared(id))
    .exec();
  for (const [i, delayMs] of RESULT_DELAYS_MS.entries()) {
    await addJob(redis, config.queuePrefix, 'campaigns', 'results', jobId('results', id, i + 1), { campaignId: id, k: i + 1 }, { delayMs, attempts: 3, backoffMs: 600_000 });
  }
}

export async function campaignTick(context: JobContext, nowMs: number = Date.now()): Promise<{ leased: boolean; started: number; finished: number; sends: number; held: number }> {
  const { redis, services, config } = context;
  const k = services.keys;
  const out = { leased: false, started: 0, finished: 0, sends: 0, held: 0 };
  if (!(await takeLease(redis, k.jobLease('campaign-tick'), TICK_LEASE_MS, config.workerId))) return out;
  out.leased = true;
  const due = await redis.zrangebyscore(k.campaignDue(), '-inf', nowMs, 'LIMIT', 0, 20);
  if (due.length === 0) return out;
  const braked = await brakeClosed(context);
  const settings = (await deckSettingsOf(services, redis, context.log).get()).campaigns;
  for (const id of due) {
    const r = await redis
      .multi()
      .exists(k.campaignCancelled(id))
      .exists(k.campaignCounters(id))
      .exists(k.campaignPrepared(id))
      .zcard(k.campaignQueue(id))
      .zrange(k.campaignQueue(id), '0', '0', 'WITHSCORES')
      .hget(k.campaignHold(), id)
      .exec();
    const cancelled = Number(r?.[0]?.[1]) === 1;
    const started = Number(r?.[1]?.[1]) === 1;
    const prepared = Number(r?.[2]?.[1]) === 1;
    const queued = Number(r?.[3]?.[1] ?? 0);
    const next = (r?.[4]?.[1] as string[] | undefined)?.[1];
    if (cancelled) {
      if (started) {
        const f = await figures(context, id);
        await campaignStats(services.pg, id, statsOf(f.counters, f.opened, false));
        await wrapUp(context, id);
      } else {
        await redis.multi().zrem(k.campaignDue(), id).hdel(k.campaignHold(), id).hdel(k.campaignResumed(), id).exec();
      }
      continue;
    }
    const sentAll = started && prepared && queued === 0;
    if (!sentAll && (braked || r?.[5]?.[1] === 'paused')) {
      if (braked) await pauseCampaigns(redis, k, [id]);
      await keepCampaign(redis, k, id);
      await redis.zadd(k.campaignDue(), nowMs + PAUSED_LOOK_MS, id);
      out.held += 1;
      continue;
    }
    if (!started) {
      let hold: 'busy' | 'daily_limit' | 'memory' | null = null;
      let retryAt = nowMs + 60_000;
      const day = utcDay(nowMs);
      if ((await redis.scard(k.campaignRunning())) >= CAMPAIGN_LIMITS.sendingMax) hold = 'busy';
      else if (Number((await redis.get(k.campaignStarts(day))) ?? 0) >= settings.max_per_day) {
        hold = 'daily_limit';
        retryAt = nextUtcMidnight(nowMs);
      } else if (await memoryTight(context)) {
        hold = 'memory';
        retryAt = nowMs + 5 * 60_000;
      }
      if (hold) {
        out.held += 1;
        await redis.multi().hset(k.campaignHold(), id, hold).zadd(k.campaignDue(), retryAt, id).exec();
        continue;
      }
      // Before the start, so that a brake closed meanwhile leaves its mark on it.
      await redis.hdel(k.campaignHold(), id);
      const row = await campaignStart(services.pg, id);
      if (!row) {
        await redis.multi().zrem(k.campaignDue(), id).hdel(k.campaignHold(), id).exec();
        continue;
      }
      await redis
        .multi()
        .hset(k.campaignCounters(id), 'targeted', '0', 'startedAt', String(row.startedAtMs ?? nowMs))
        .expire(k.campaignCounters(id), CAMPAIGN_COUNTERS_TTL_SECONDS)
        .sadd(k.campaignRunning(), id)
        .incr(k.campaignStarts(day))
        .expire(k.campaignStarts(day), 2 * 86_400)
        .zadd(k.campaignDue(), String(nowMs + 60_000), id)
        .exec();
      await addJob(redis, config.queuePrefix, 'campaigns', 'prepare', jobId('prepare', id, 0), { campaignId: id, n: 0 }, { attempts: 5, backoffMs: 60_000 });
      out.started += 1;
      continue;
    }
    const nextDue = next === undefined ? null : Number(next);
    if (sentAll) {
      const f = await figures(context, id);
      await campaignFinish(services.pg, id, 4, statsOf(f.counters, f.opened, false));
      await wrapUp(context, id);
      out.finished += 1;
      continue;
    }
    if (nextDue !== null && nextDue <= nowMs) {
      await addJob(redis, config.queuePrefix, 'campaigns', 'send', jobId('send', id, Math.floor(nowMs / 30_000)), { campaignId: id }, { attempts: 3, backoffMs: 30_000 });
      out.sends += 1;
    }
    // Looked at again on the next tick while it works, else when its next person is due.
    const look = nextDue !== null && nextDue > nowMs && prepared ? nextDue : nowMs + 30_000;
    await redis.zadd(k.campaignDue(), look, id);
  }
  return out;
}

export async function campaignPrepare(context: JobContext, data: { campaignId: string; n: number }, nowMs: number = Date.now()): Promise<{ outcome: string; chunks: number }> {
  const { redis, services, config } = context;
  const k = services.keys;
  const id = data.campaignId;
  const row = await campaignRead(services.pg, id);
  if (row?.status !== 3) {
    if (row?.status === CANCELLED) await markCancelled(context, id);
    return { outcome: 'not_sending', chunks: 0 };
  }
  const args = campaignSegmentArgs(row.segment);
  if (!args) {
    context.log.error({ campaignId: id }, 'campaign: the stored audience does not parse; it ends as failed and sends nothing');
    await campaignPrepareFailed(context, id);
    return { outcome: 'bad_segment', chunks: 0 };
  }
  const quiet = quietOf((await deckSettingsOf(services, redis, context.log).get()).campaigns);
  const message = row.message as Message;
  const zones = cityZones();
  const resumedAt = await resumedAtOf(context, id);
  for (let i = 0; i < CHUNKS_PER_RUN; i += 1) {
    if ((await redis.exists(k.campaignCancelled(id))) === 1) return { outcome: 'cancelled', chunks: i };
    if (await heldByBrake(context, id)) {
      // The walk stands where it is and looks again, until the campaign is let go on or cancelled.
      await addJob(redis, config.queuePrefix, 'campaigns', 'prepare', jobId('prepare', id, data.n + 1), { campaignId: id, n: data.n + 1 }, { delayMs: PAUSED_LOOK_MS, attempts: 5, backoffMs: 60_000 });
      return { outcome: 'paused', chunks: i };
    }
    if (await memoryTight(context)) {
      context.log.warn({ campaignId: id }, 'campaign: kv-core is above its memory share; the walk waits');
      await addJob(redis, config.queuePrefix, 'campaigns', 'prepare', jobId('prepare', id, data.n + 1), { campaignId: id, n: data.n + 1 }, { delayMs: MEMORY_WAIT_MS, attempts: 5, backoffMs: 60_000 });
      return { outcome: 'held', chunks: i };
    }
    const after = (await redis.get(k.campaignCursor(id))) ?? '0';
    const chunk = await campaignChunk(services.pg, args, after, CHUNK_SCAN);
    const add: (string | number)[] = [];
    const counts: Partial<Record<CampaignCounter, number>> = { targeted: 0, noDevice: 0, noText: 0, late: 0 };
    for (const person of chunk.rows) {
      counts.targeted! += 1;
      if (!person.d) {
        counts.noDevice! += 1;
        continue;
      }
      if (!textFor(message, person.dl, person.l)) {
        counts.noText! += 1;
        continue;
      }
      const due = dueOf(row, zones.zoneOf(person.c, person.co), nowMs, quiet) ?? (resumedAt || null);
      if (due === null) {
        counts.late! += 1;
        continue;
      }
      add.push(due, person.u);
    }
    const multi = redis.multi();
    if (add.length > 0) multi.zadd(k.campaignQueue(id), ...add).expire(k.campaignQueue(id), CAMPAIGN_WORK_TTL_SECONDS);
    for (const [name, value] of Object.entries(counts)) if (value) multi.hincrby(k.campaignCounters(id), name, value);
    if (chunk.lastId) multi.set(k.campaignCursor(id), chunk.lastId, 'EX', CAMPAIGN_WORK_TTL_SECONDS);
    if (chunk.scanned < CHUNK_SCAN) multi.set(k.campaignPrepared(id), '1', 'EX', CAMPAIGN_WORK_TTL_SECONDS).zadd(k.campaignDue(), nowMs, id);
    await multi.exec();
    if (chunk.scanned < CHUNK_SCAN) return { outcome: 'prepared', chunks: i + 1 };
  }
  await addJob(redis, config.queuePrefix, 'campaigns', 'prepare', jobId('prepare', id, data.n + 1), { campaignId: id, n: data.n + 1 }, { attempts: 5, backoffMs: 60_000 });
  return { outcome: 'continued', chunks: CHUNKS_PER_RUN };
}

/** A walk that failed for good: the campaign ends as failed with what it counted. */
export async function campaignPrepareFailed(context: JobContext, campaignId: string): Promise<void> {
  const f = await figures(context, campaignId);
  await campaignFinish(context.services.pg, campaignId, 6, statsOf(f.counters, f.opened, false));
  await wrapUp(context, campaignId);
}

export interface SendOptions {
  /** The tracked sample's size (tests lower it). */
  trackedSample?: number;
}

export async function campaignSend(context: JobContext, data: { campaignId: string }, clock: () => number = Date.now, options: SendOptions = {}): Promise<Record<string, number | string>> {
  const { redis, services } = context;
  const k = services.keys;
  const id = data.campaignId;
  const ways = await pushWaysOf(context);
  if (noWay(ways)) return { outcome: 'no_sender' };
  const row = await campaignRead(services.pg, id);
  if (row?.status !== 3) {
    if (row?.status === CANCELLED) await markCancelled(context, id);
    return { outcome: 'not_sending' };
  }
  const args = campaignSegmentArgs(row.segment);
  if (!args) {
    context.log.error({ campaignId: id }, 'campaign: the stored audience does not parse; it ends as failed and sends nothing');
    await campaignPrepareFailed(context, id);
    return { outcome: 'bad_segment' };
  }
  const trackedSample = options.trackedSample ?? CAMPAIGN_LIMITS.trackedSample;
  const settings = (await deckSettingsOf(services, redis, context.log).get()).campaigns;
  const resumedAt = await resumedAtOf(context, id);
  const quietHours = quietOf(settings);
  const running = Math.max(1, await redis.scard(k.campaignRunning()));
  let budget = Math.max(1, Math.floor(settings.rate_per_minute / 2 / running));
  const started = clock();
  const ttlMs = row.ttlHours * HOUR_MS;
  const message = row.message as Message;
  const store = args.store;
  const zones = cityZones();
  // Each recipient's open proof: the API counts an open only with the proof of the person signed in.
  const openKey = campaignOpenKey(context.config.ids.publicKey);
  const totals: Record<string, number> = { popped: 0 };
  while (budget > 0 && clock() - started < SEND_RUN_MS) {
    if ((await redis.exists(k.campaignCancelled(id))) === 1) break;
    if (await heldByBrake(context, id)) break;
    const now = clock();
    const batch = await popDueRecipients(redis, k, id, now, Math.min(SEND_BATCH, budget));
    if (batch.length === 0) break;
    budget -= batch.length;
    totals['popped']! += batch.length;
    const c: Partial<Record<CampaignCounter, number>> = {};
    const add = (name: CampaignCounter, n: number) => {
      if (n > 0) c[name] = (c[name] ?? 0) + n;
    };
    const dueById = new Map(batch.map(([uid, due]) => [uid, Math.max(due, resumedAt)]));
    // Nobody has been pushed until the deliveries below: a failure here puts the batch back (never sent twice, never lost).
    let capKeys: string[] = [];
    let go: Awaited<ReturnType<typeof campaignTargets>>;
    try {
      const fresh = [...dueById].filter(([, due]) => due + ttlMs > now).map(([uid]) => uid);
      add('late', batch.length - fresh.length);
      // The home cities again: someone who moved since the walk is skipped.
      const found = (await campaignTargets(services.pg, fresh, store, false, args.cities))
        .map((t) => ({ ...t, d: t.d.filter((d) => reachable(ways, d)) }))
        .filter((t) => t.d.length > 0);
      add('skipped', fresh.length - found.length);
      // Due while it stood still, and in their quiet hours by now: back on the queue, for the end of those.
      const wakesAt = new Map<string, number>();
      for (const t of found) {
        const at = dueById.get(t.u)! <= resumedAt ? afterQuiet(now, zones.zoneOf(t.c, t.co), quietHours) : now;
        if (at > now) wakesAt.set(t.u, at);
      }
      if (wakesAt.size > 0) await redis.zadd(k.campaignQueue(id), ...[...wakesAt].flatMap(([uid, at]) => [at, uid]));
      const targets = found.filter((t) => !wakesAt.has(t.u));
      const people = targets.map((t) => ({ userId: t.u, day: localDayKey(now, zones.zoneOf(t.c, t.co)) }));
      const allowed = await takeDailyCaps(redis, k, people, row.dailyCap);
      capKeys = people.filter((_, i) => allowed[i]).map((p) => k.campaignPersonDay(p.userId, p.day));
      go = targets.filter((_, i) => allowed[i]);
      add('capped', targets.length - go.length);
      if (go.length > 0) {
        const active = await redis.smismember(k.activeDay(utcDay(now)), ...go.map((t) => t.u));
        const quiet = go.filter((_, i) => active[i] === 0);
        if (quiet.length > 0) {
          add('tracked', quiet.length);
          const members = quiet.flatMap((t) => [trackHash(id, t.u), t.u] as (string | number)[]);
          await redis
            .multi()
            .zadd(k.campaignTracked(id), ...members)
            .zremrangebyrank(k.campaignTracked(id), trackedSample, -1)
            .expire(k.campaignTracked(id), CAMPAIGN_WORK_TTL_SECONDS)
            .exec();
        }
      }
    } catch (error) {
      await putBack(context, id, batch, capKeys).catch((putError: unknown) =>
        context.log.error({ err: putError, campaignId: id, people: batch.length }, 'campaign: a failed batch could not be put back'),
      );
      throw error;
    }
    for (let i = 0; i < go.length; i += SEND_PARALLEL) {
      await Promise.all(
        go.slice(i, i + SEND_PARALLEL).map(async (t) => {
          const devices: PushDevice[] = t.d.filter((d) => textFor(message, d.locale, t.l) !== null);
          if (devices.length === 0) {
            add('noText', 1);
            return;
          }
          const ttlSeconds = Math.max(60, Math.floor(((dueById.get(t.u) ?? now) + ttlMs - now) / 1_000));
          const delivery = await deliverPush(context, ways, {
            userId: t.u,
            id: pushId(`offer.${id}.${t.u}`, now),
            devices,
            payloadOf: (d) =>
              pushPayload('offer', { campaignId: id, deeplink: row.deeplink, openSig: campaignOpenSig(openKey, id, t.u) }, { text: textFor(message, d.locale, t.l)!, ttlSeconds }),
          });
          add('devices', delivery.reached.length);
          add('cleared', delivery.cleared);
          add(delivery.reached.length > 0 ? 'sent' : 'failed', 1);
        }),
      );
    }
    const multi = redis.multi();
    for (const [name, value] of Object.entries(c)) {
      multi.hincrby(k.campaignCounters(id), name, value);
      totals[name] = (totals[name] ?? 0) + value;
    }
    await multi.exec();
  }
  return { outcome: 'sent', ...totals };
}

export async function campaignResults(context: JobContext, data: { campaignId: string; k: number }, nowMs: number = Date.now()): Promise<{ outcome: string; found: number }> {
  const { redis, services } = context;
  const k = services.keys;
  const id = data.campaignId;
  const hash = await redis.hgetall(k.campaignCounters(id));
  if (Object.keys(hash).length === 0) return { outcome: 'gone', found: 0 };
  const startedAt = Number(hash['startedAt']) || nowMs;
  const days: string[] = [];
  for (let t = startedAt; t <= nowMs + 1 && days.length < 6; t += DAY_MS) days.push(utcDay(t));
  if (!days.includes(utcDay(nowMs))) days.push(utcDay(nowMs));
  const live: string[] = [];
  for (const day of days) if ((await redis.exists(k.activeDay(day))) === 1) live.push(day);
  let found = 0;
  if (live.length > 0) {
    let cursor = '0';
    do {
      const [next, flat] = await redis.zscan(k.campaignTracked(id), cursor, 'COUNT', 1_000);
      cursor = next;
      const ids = flat.filter((_, i) => i % 2 === 0);
      if (ids.length === 0) continue;
      const back = new Set<string>();
      for (const day of live) {
        const seen = await redis.smismember(k.activeDay(day), ...ids);
        ids.forEach((uid, i) => {
          if (seen[i] === 1) back.add(uid);
        });
      }
      if (back.size > 0) {
        await redis.multi().zrem(k.campaignTracked(id), ...back).hincrby(k.campaignCounters(id), 'found', back.size).exec();
        found += back.size;
      }
    } while (cursor !== '0');
  }
  // "Came back" counts as measured only once a daily active set of those days was there to check.
  if (live.length > 0) await redis.hincrby(k.campaignCounters(id), 'checks', 1);
  if (data.k >= RESULT_DELAYS_MS.length) {
    const f = await figures(context, id);
    await campaignStats(services.pg, id, statsOf(f.counters, f.opened, true));
    await redis.del(k.campaignTracked(id));
    return { outcome: 'final', found };
  }
  return { outcome: 'measured', found };
}

export async function campaignTest(context: JobContext, data: { campaignId: string; userId: string }): Promise<{ outcome: string; devices: number }> {
  const { services } = context;
  const ways = await pushWaysOf(context);
  if (noWay(ways)) return { outcome: 'no_sender', devices: 0 };
  const row = await campaignRead(services.pg, data.campaignId);
  if (!row) return { outcome: 'gone', devices: 0 };
  const args = campaignSegmentArgs(row.segment);
  if (!args) return { outcome: 'bad_segment', devices: 0 };
  // Only the devices of the campaign's store: its texts were checked for that build alone.
  const [target] = await campaignTargets(services.pg, [data.userId], args.store, true, null);
  const devices: PushDevice[] = (target?.d ?? []).filter((d) => reachable(ways, d));
  if (!target || devices.length === 0) return { outcome: 'no_devices', devices: 0 };
  const message = row.message as Message;
  const fallback = Object.values(message).find((t) => t && t.title.trim() !== '' && t.body.trim() !== '');
  if (!fallback) return { outcome: 'no_text', devices: 0 };
  const delivery = await deliverPush(context, ways, {
    userId: data.userId,
    id: pushId(`offer-test.${data.campaignId}.${data.userId}`, Date.now()),
    devices,
    payloadOf: (d) => pushPayload('offer', { campaignId: TEST_PUSH_CAMPAIGN_ID, deeplink: row.deeplink }, { text: textFor(message, d.locale, target.l) ?? fallback, ttlSeconds: HOUR_MS / 1_000 }),
  });
  return { outcome: 'sent', devices: delivery.reached.length };
}

export async function campaignSweep(context: JobContext, nowMs: number = Date.now()): Promise<{ leased: boolean; armed: number; failed: number; running: number }> {
  const { redis, services, config } = context;
  const k = services.keys;
  const out = { leased: false, armed: 0, failed: 0, running: 0 };
  if (!(await takeLease(redis, k.jobLease('campaign-sweep'), SWEEP_LEASE_MS, config.workerId))) return out;
  out.leased = true;
  const rows = await campaignsDue(services.pg, nowMs + DAY_MS);
  const holds = await redis.hgetall(k.campaignHold());
  const paused = Object.keys(holds).filter((id) => holds[id] === 'paused');
  const sending = new Set<string>();
  for (const row of rows) {
    if (row.status === 2) {
      out.armed += Number(await redis.zadd(k.campaignDue(), 'NX', row.startsAtMs, row.id));
      continue;
    }
    if ((await redis.exists(k.campaignCounters(row.id))) === 0) {
      // Valkey lost the campaign's counters: it ends as failed (never sent twice).
      await campaignFinish(services.pg, row.id, 6, statsOf(countersOf({}), 0, true));
      await redis.multi().zrem(k.campaignDue(), row.id).srem(k.campaignRunning(), row.id).del(k.campaignQueue(row.id), k.campaignCursor(row.id), k.campaignPrepared(row.id)).exec();
      out.failed += 1;
      continue;
    }
    // One that a brake stopped is looked at, and is none of the running ones.
    if (!paused.includes(row.id)) sending.add(row.id);
    await redis.zadd(k.campaignDue(), 'NX', nowMs, row.id);
  }
  const listed = await redis.smembers(k.campaignRunning());
  const multi = redis.multi();
  for (const id of listed) if (!sending.has(id)) multi.srem(k.campaignRunning(), id);
  if (sending.size > 0) multi.sadd(k.campaignRunning(), ...sending);
  await multi.exec();
  // Listed as running, cancelled in PostgreSQL (the cancel's Valkey step failed) and waiting for a person due
  // later: the marker now (status read again, so a start racing this sweep is never touched), and the tick's
  // cancelled path clears its queue and queues its results.
  const standing = new Set(rows.map((row) => row.id));
  for (const id of new Set([...listed, ...paused])) {
    if (standing.has(id)) continue;
    const row = await campaignRead(services.pg, id);
    if (row?.status === CANCELLED && (await redis.exists(k.campaignCancelled(id))) === 0) await markCancelled(context, id);
    // A brake closed in the moment it ended: nothing is left to let go on.
    else if (paused.includes(id)) await redis.hdel(k.campaignHold(), id);
  }
  out.running = sending.size;
  return out;
}
