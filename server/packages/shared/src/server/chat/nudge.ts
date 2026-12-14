import type { AppConfig } from '../../appConfig.js';
import { jobId } from '../queues.js';
import { KIND } from './messages.js';

/**
 * Quiet-turn reminders, armed in kv-core and taken by the worker's
 * `chat/nudge-sweep`.
 *
 * `nudge:due` is a sorted set: member `<m>:<uid>:t` (it is `<uid>`'s turn
 * in conversation `<m>`) or `<m>:<uid>:m` (a new match `<uid>` has not
 * written in yet), score the time it is due (ms). The send script arms the
 * recipient's `t` and takes the sender's `t` and `m` (and, when the message
 * reaches the recipient, the recipient's `m`) in the same step as the
 * append; a match's announcement adds both people's `m` (NX: a repeated
 * announcement keeps the first time). Nothing else removes a member: the
 * sweep checks every one it takes against the conversation as it is then.
 */

export type NudgeMemberKind = 't' | 'm';

/** Message kinds after which it is the other person's turn (a call line, a reaction or an unsend changes no turn). */
export const NUDGE_TURN_KINDS: readonly number[] = [KIND.text, KIND.image, KIND.voice, KIND.gif, KIND.likeNote];

export function isTurnKind(kind: number): boolean {
  return NUDGE_TURN_KINDS.includes(kind);
}

const ID = /^[1-9][0-9]{0,18}$/;

export function nudgeMember(matchId: string, userId: string, kind: NudgeMemberKind): string {
  return `${matchId}:${userId}:${kind}`;
}

export interface NudgeMember {
  matchId: string;
  userId: string;
  kind: NudgeMemberKind;
}

/** A member of `nudge:due`, or null for anything else (dropped by the sweep). */
export function parseNudgeMember(member: string): NudgeMember | null {
  const [matchId, userId, kind, extra] = member.split(':');
  if (extra !== undefined || !matchId || !userId || !ID.test(matchId) || !ID.test(userId)) return null;
  if (kind !== 't' && kind !== 'm') return null;
  return { matchId, userId, kind };
}

/** A turn (or a match) older than this gets no reminder. */
export const NUDGE_MAX_AGE_MS = 7 * 86_400_000;
/** One reminder per person in this window (`nudge:day:<uid>`, SET NX EX). */
export const NUDGE_DAY_SECONDS = 86_400;
/** Members one sweep run takes. */
export const NUDGE_SWEEP_BATCH = 500;
/** The recipient's night, in their zone: minutes after midnight (start inclusive, end exclusive). */
export const NUDGE_QUIET = { start: 22 * 60, end: 9 * 60 } as const;

/** When a reminder armed at `nowMs` is due; null while reminders are off. */
export function nudgeDueAt(setting: AppConfig['chat.nudge'] | undefined, nowMs: number): number | null {
  if (!setting?.enabled) return null;
  return nowMs + setting.afterHours * 3_600_000;
}

/** The push job's id: one per conversation, recipient and UTC day. */
export function nudgeJobId(matchId: string, userId: string, day: string): string {
  return jobId('send', 'nudge', matchId, userId, day);
}
