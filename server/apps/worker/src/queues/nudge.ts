import { nudgeFacts, statementCounter, type MessageRow, type NudgeCandidate, type NudgeFactsRow } from '@app/db';
import { idTime, notifyFlags } from '@app/shared';
import {
  afterQuiet,
  chatKeys,
  isTurnKind,
  KIND,
  NUDGE_DAY_SECONDS,
  NUDGE_MAX_AGE_MS,
  NUDGE_QUIET,
  NUDGE_SWEEP_BATCH,
  nudgeJobId,
  nudgeMember,
  parseNudgeMember,
  utcDay,
  type NudgeMember,
} from '@app/shared/server';
import { cityZones, type CityZones } from '../campaigns/zones.js';
import { deckSettingsOf } from '../deck/settings.js';
import { takeLease } from '../lease.js';
import { queueJob } from '../social/jobs.js';
import type { JobContext } from './types.js';

/**
 * `nudge-sweep` (queue `chat`, every 5 minutes, under a lease): the
 * reminders of quiet turns that are due (`nudge:due`, armed by the send and
 * match scripts), taken 500 at a time (taking a member removes it, in the
 * same script that reads it, so one armed again meanwhile stays). Each
 * member is checked as the conversation is now, and dropped unless:
 *
 * - `t`: the newest message is the other person's and of a kind that moves
 *   the turn; `m`: there is no message yet (`match`), or the only one is the
 *   other person's like note (a `turn`);
 * - the conversation is active, not ended (`mte:`), not muted by the person;
 * - both may see each other (`pair_visible()`, context 1: blocks, bans,
 *   deletion, snooze, shadowbans; a number hidden from the other changes
 *   nothing in a conversation the two have);
 * - the newest message (or the match) is at most 7 days old;
 * - the person's messages switch is on (`turn`; matches for `match`);
 * - the person does not have the conversation on screen (`view:<uid>`);
 * - no reminder went to the person in the last day (`nudge:day:<uid>`,
 *   taken with SET NX right before the push is queued).
 *
 * A member that passes inside the person's night (22:00 to 09:00 where
 * their home city is, as campaigns read it) goes back into the set for the
 * night's end. The push (`send.nudge.<m>.<uid>.<UTC day>`) is queued with
 * the other person's first name only when the person has previews on.
 *
 * Valkey answers most checks (one pipeline per batch); the rest comes from
 * PostgreSQL in one statement per batch (`nudgeFacts`), with the newest
 * message read there only for conversations whose `lm:` copy is gone.
 * With `chat.nudge` off, the members taken are dropped.
 */

export const NUDGE_SWEEP_EVERY_MS = 5 * 60_000;
/** A run stops after this many batches; the next run takes the rest. */
export const NUDGE_SWEEP_MAX_BATCHES = 20;
/** A member whose push could not be queued is taken again by a later run. */
const RETRY_AFTER_MS = NUDGE_SWEEP_EVERY_MS;

/** Takes the due members (score at most now), at most `limit`, removing what it returns. */
const TAKE_DUE = `local taken = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, tonumber(ARGV[2]))
if #taken > 0 then redis.call('ZREM', KEYS[1], unpack(taken)) end
return taken`;

export type NudgeDropReason =
  | 'invalid'
  | 'off'
  | 'ended'
  | 'viewing'
  | 'capped'
  | 'gone'
  | 'hidden'
  | 'muted'
  | 'not_turn'
  | 'old'
  | 'switched_off';

export interface NudgeSweepResult {
  leased: boolean;
  taken: number;
  queued: number;
  /** Put back for the end of the person's night. */
  deferred: number;
  dropped: Partial<Record<NudgeDropReason, number>>;
  statements: number;
}

export interface NudgeSweepOptions {
  now?: (() => number) | undefined;
  zones?: CityZones | undefined;
}

interface Pending {
  member: string;
  parsed: NudgeMember;
  /** The newest message from `lm:` (null: none); undefined when `lm:` is gone. */
  last: Pick<MessageRow, 'id' | 'senderId' | 'kind'> | null | undefined;
}

const SWITCH = { turn: notifyFlags.code('messages'), match: notifyFlags.code('matches') } as const;
const PREVIEWS = notifyFlags.code('previews');

/** Which reminder a member still is, or null when the turn moved: from the conversation's newest message. */
export function nudgeKindOf(parsed: NudgeMember, peerId: string, last: Pick<MessageRow, 'senderId' | 'kind'> | null): 'turn' | 'match' | null {
  if (parsed.kind === 't') return last !== null && last.senderId === peerId && isTurnKind(last.kind) ? 'turn' : null;
  if (last === null) return 'match';
  // A like's comment opened the conversation: the person it was written to owes the first answer.
  return last.senderId === peerId && last.kind === KIND.likeNote ? 'turn' : null;
}

export async function nudgeSweepJob(context: JobContext, options: NudgeSweepOptions = {}): Promise<NudgeSweepResult> {
  const { services, redis, log } = context;
  const now = options.now ?? Date.now;
  const result: NudgeSweepResult = { leased: false, taken: 0, queued: 0, deferred: 0, dropped: {}, statements: 0 };
  if (!(await takeLease(redis, services.keys.jobLease('chat-nudge-sweep'), NUDGE_SWEEP_EVERY_MS - 30_000, context.config.workerId))) return result;
  result.leased = true;
  const drop = (reason: NudgeDropReason, n = 1) => {
    result.dropped[reason] = (result.dropped[reason] ?? 0) + n;
  };
  const setting = (await statementCounter.detached(() => deckSettingsOf(services, redis, log).get())).nudge;
  const due = services.keys.nudgeDue();
  const c = chatKeys(services.keys);

  for (let batch = 0; batch < NUDGE_SWEEP_MAX_BATCHES; batch += 1) {
    const nowMs = now();
    const taken = (await redis.eval(TAKE_DUE, 1, due, String(nowMs), String(NUDGE_SWEEP_BATCH))) as string[];
    result.taken += taken.length;
    if (taken.length === 0) break;
    if (!setting.enabled) {
      drop('off', taken.length);
    } else {
      await sweepBatch(context, taken, nowMs, options.zones ?? cityZones(), result, drop, c);
    }
    if (taken.length < NUDGE_SWEEP_BATCH) break;
  }
  if (result.taken > 0) log.info(result, 'nudge sweep: done');
  return result;
}

async function sweepBatch(
  context: JobContext,
  taken: readonly string[],
  nowMs: number,
  zones: CityZones,
  result: NudgeSweepResult,
  drop: (reason: NudgeDropReason, n?: number) => void,
  c: ReturnType<typeof chatKeys>,
): Promise<void> {
  const { services, redis, log } = context;
  const parsed: { member: string; parsed: NudgeMember }[] = [];
  for (const member of taken) {
    const p = parseNudgeMember(member);
    if (p) parsed.push({ member, parsed: p });
    else drop('invalid');
  }
  if (parsed.length === 0) return;

  // Valkey first: an ended conversation, the person looking at it, a reminder already sent today, the newest message.
  const pipeline = redis.pipeline();
  for (const { parsed: p } of parsed) {
    pipeline.exists(services.keys.matchEnded(p.matchId));
    pipeline.get(c.viewing(p.userId));
    pipeline.exists(services.keys.nudgeDay(p.userId));
    pipeline.hmget(c.lastMessage(p.matchId), 'id', 's', 'k');
  }
  const replies = (await pipeline.exec()) ?? [];
  const failed = replies.find(([error]) => error !== null)?.[0];
  if (failed) throw failed;
  const pending: Pending[] = [];
  parsed.forEach(({ member, parsed: p }, i) => {
    const [ended, viewing, capped, last] = replies.slice(4 * i, 4 * i + 4).map(([, value]) => value) as [number, string | null, number, (string | null)[]];
    if (ended === 1) return drop('ended');
    if (viewing === p.matchId) return drop('viewing');
    if (capped === 1) return drop('capped');
    const [id, sender, kind] = last;
    const cached = id && /^(0|[1-9][0-9]{0,18})$/.test(id) ? (id === '0' ? null : { id, senderId: sender ?? '', kind: Number(kind ?? 0) }) : undefined;
    pending.push({ member, parsed: p, last: cached });
  });
  if (pending.length === 0) return;

  const candidates: NudgeCandidate[] = pending.map((p) => ({ matchId: p.parsed.matchId, userId: p.parsed.userId, withLast: p.last === undefined }));
  const facts = await nudgeFacts(services.pg, candidates);
  result.statements += 1;
  const byKey = new Map<string, NudgeFactsRow>(facts.map((f) => [`${f.matchId}:${f.userId}`, f]));

  for (const p of pending) {
    const fact = byKey.get(`${p.parsed.matchId}:${p.parsed.userId}`);
    if (fact?.state !== 1) {
      drop('gone');
      continue;
    }
    if (!fact.visible) {
      drop('hidden');
      continue;
    }
    const mutedBit = fact.lo === fact.userId ? 4 : 8;
    if ((fact.flags & mutedBit) !== 0) {
      drop('muted');
      continue;
    }
    const last = p.last === undefined ? fact.last : p.last;
    const kind = nudgeKindOf(p.parsed, fact.peerId, last);
    if (kind === null) {
      drop('not_turn');
      continue;
    }
    const since = idTime(last ? last.id : fact.matchId).getTime();
    if (nowMs - since > NUDGE_MAX_AGE_MS) {
      drop('old');
      continue;
    }
    if ((fact.notifyFlags & SWITCH[kind]) === 0) {
      drop('switched_off');
      continue;
    }
    // At night where the person lives: back into the set for the morning (a later time armed meanwhile wins).
    const at = afterQuiet(nowMs, zones.zoneOf(fact.cityId, fact.country), NUDGE_QUIET);
    if (at > nowMs) {
      await redis.zadd(services.keys.nudgeDue(), 'GT', at, p.member);
      result.deferred += 1;
      continue;
    }
    const day = services.keys.nudgeDay(fact.userId);
    if ((await redis.set(day, '1', 'EX', NUDGE_DAY_SECONDS, 'NX')) !== 'OK') {
      drop('capped');
      continue;
    }
    const first = (fact.notifyFlags & PREVIEWS) !== 0 ? fact.peerName?.trim().split(/\s+/u)[0] : undefined;
    try {
      await queueJob(redis, context.config.queuePrefix, {
        queue: 'push',
        name: 'send',
        id: nudgeJobId(fact.matchId, fact.userId, utcDay(nowMs)),
        data: { type: 'nudge', userId: fact.userId, conversationId: fact.matchId, kind, ...(first ? { peerName: first } : {}) },
        attempts: 3,
        backoffMs: 5_000,
      });
      result.queued += 1;
    } catch (error) {
      // The day is given back and the member taken again by a later run.
      log.warn({ err: error }, 'nudge sweep: push not queued; trying again later');
      await redis.del(day).catch(() => undefined);
      await redis.zadd(services.keys.nudgeDue(), 'GT', nowMs + RETRY_AFTER_MS, nudgeMember(fact.matchId, fact.userId, p.parsed.kind)).catch(() => undefined);
    }
  }
}
