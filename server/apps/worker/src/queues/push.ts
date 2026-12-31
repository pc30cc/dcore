import { pushTargetsOf } from '@app/db';
import { idTime, notifyFlags, pushPayload, type PushPayload } from '@app/shared';
import { chatKeys, countPendingLikes, messageAfterUnsent, pushId } from '@app/shared/server';
import { DelayedError, type Job } from 'bullmq';
import { z } from 'zod';
import { deliverPush, noWay, pushWaysOf, reachable, type PushDevice } from '../push/deliver.js';
import { deckSettingsOf, isBraked } from '../deck/settings.js';
import {
  likeText,
  matchText,
  messageText,
  nudgeText,
  pushLocale,
  pushOverridesOf,
  referralRewardText,
  reportOutcomeText,
  requestText,
  socialText,
  supportText,
  photosText,
  renewalText,
  verificationText,
} from '../push/texts.js';
import type { JobContext, QueueDefinition } from './types.js';

/**
 * Pushes (queue `push`, job `send`): one job per push, with a deterministic
 * id (`send.<kind>.<...>`), so a second add while one waits or runs is a
 * no-op (a like push waits half a minute and collapses a burst of likes into
 * one; a burst of messages is collapsed before its job is added, by the
 * sender's `push:m:` window). A support answer (`send.support.<messageId>`)
 * says only that the team answered and follows no push switch; an invite's reward
 * (`send.referral.<inviteeId>`) names nobody and follows none either, nor
 * does a closed report's outcome to its reporter (`send.report.<reportId>`:
 * whether something was done, never what or to whom) or a face check's
 * (`send.verification.<checkId>`: that it is there, never what it was about
 * or what it said); social
 * mode's pushes (a wave, a plan's request, acceptance, cancellation or
 * removal) name nobody and follow the matches switch; a reminder of a quiet turn or of a new match nobody wrote in
 * (`send.nudge.<conversationId>.<uid>.<day>`, queued by the chat sweep) follows the messages or the matches switch and
 * names the other person only with previews. The job reads where the push goes (one
 * statement: the person's push switches, language and devices with a live
 * session), builds the text in each device's language and sends it through
 * FCM, and into the list of a phone that asks for its news itself, under
 * one id made from the job (`deliverPush`). Nothing else is stored about the
 * push itself.
 *
 * - A message push waits until its message is MESSAGE_PUSH_SETTLE_MS old,
 *   then looks again: no push while the person has that conversation on
 *   screen (`view:<uid>`, set by the app's read receipts), once they read
 *   past it on another device, once its sender took it back, or once the
 *   conversation ended. A push left out that way gives its `push:m:` window
 *   back, so the next message after the person looked away is pushed. Where
 *   a later message waits unread behind one taken back, the push is about
 *   that one, and shows no words: that message had no push of its own.
 * - Retries go only where the push did not go yet (the job records the
 *   devices FCM took it for and the ones whose list holds it), so a retry
 *   never alerts a phone twice. Whatever makes the last attempt fail (FCM,
 *   PostgreSQL or Valkey away), the text a push would have shown and the
 *   names in it are dropped from the job before it is kept as failed. A
 *   phone that has the push in its list needs no FCM in the end: the job is
 *   done, however long Google was away.
 * - A dead token is cleared on its device row (`deliverPush`).
 * - While the brake on every push is closed only what somebody waits for goes
 *   ({@link alwaysGoes}); the rest is left out, not sent later.
 */

export const PUSH_QUEUE = 'push';

/** A message push waits this long after its message, so a reader who has the thread on screen is not pushed. */
export const MESSAGE_PUSH_SETTLE_MS = 1_500;

const ID = z.string().regex(/^[1-9][0-9]{0,18}$/);

export const pushJobSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('like'), userId: ID }),
  z.object({ type: z.literal('match'), userId: ID, conversationId: ID, peerName: z.string().max(200).optional() }),
  z.object({
    type: z.literal('message'),
    userId: ID,
    conversationId: ID,
    messageId: ID,
    senderName: z.string().max(200).optional(),
    preview: z.string().max(400).optional(),
    /** A view-once photo: with previews, the push names it as one. */
    viewOnce: z.literal(true).optional(),
  }),
  z.object({ type: z.literal('request'), userId: ID, requestId: ID }),
  // A quiet turn (`turn`) or a new match nobody wrote in (`match`), queued by `chat/nudge-sweep`
  // (`send.nudge.<conversationId>.<uid>.<day>`); `peerName` is said only with previews on.
  z.object({ type: z.literal('nudge'), userId: ID, conversationId: ID, kind: z.enum(['turn', 'match']), peerName: z.string().max(200).optional() }),
  // An answer from the support team: generic words only, never the answer.
  z.object({ type: z.literal('support'), userId: ID, ticketId: ID }),
  // An invite's reward reached the inviter's wallet: generic words, naming nobody.
  z.object({ type: z.literal('referral_reward'), userId: ID }),
  // A report the person filed was closed (`send.report.<reportId>`): whether something was done, never what or to whom.
  z.object({ type: z.literal('report_outcome'), userId: ID, reportId: ID, outcome: z.enum(['actioned', 'reviewed']) }),
  // A face check has its answer (`send.verification.<checkId>`): generic words, the same for a yes and a no.
  z.object({ type: z.literal('verification'), userId: ID }),
  // The photos were looked at (`send.photos.<photoId>.<in|out>`): shown from now on, or another photo is needed.
  z.object({ type: z.literal('photos'), userId: ID, shown: z.boolean() }),
  // A plan that should have renewed ended (`send.renewal.<purchaseId>`).
  z.object({ type: z.literal('renewal'), userId: ID }),
  // Social mode, naming nobody: a wave received (`send.social.<uid>.<hour>`, one an hour at most); a request to join
  // the person's plan (`send.social.plan.<planId>.<hour>`, one an hour at most per plan); the host accepted the
  // person (`send.social.accepted.<planId>.<uid>`); a plan the person was going to was cancelled
  // (`send.social.cancelled.<planId>.<uid>`); with `reason` (the panel's words of it in each language), the person's
  // own plan was removed by the team (`send.social.removed.<planId>`).
  z.object({
    type: z.literal('social'),
    userId: ID,
    kind: z.enum(['wave', 'plan_request', 'plan_accepted', 'plan_cancelled']),
    planId: ID.optional(),
    reason: z.object({ en: z.string().min(1).max(300), fa: z.string().min(1).max(300), tr: z.string().min(1).max(300) }).optional(),
  }),
]);
export type PushJob = z.infer<typeof pushJobSchema>;

/** What a job keeps of its own progress: the devices FCM already took, and the ones whose own list holds the push. */
const progressSchema = z.object({ sent: z.array(ID).max(256).optional(), put: z.array(ID).max(256).optional() });

export type PushSkipReason = 'no_sender' | 'no_account' | 'switched_off' | 'no_devices' | 'nothing_pending' | 'viewing' | 'read' | 'unsent' | 'ended' | 'paused';

export type PushResult =
  | { outcome: 'sent'; devices: number; failed: number; cleared: number }
  | { outcome: 'skipped'; reason: PushSkipReason };

/** What the processor needs of BullMQ's job (tests pass a stand-in). */
export type PushJobRun = Pick<Job, 'name' | 'data'> & Partial<Pick<Job, 'id' | 'timestamp' | 'attemptsMade' | 'opts' | 'moveToDelayed' | 'updateData'>>;

export interface PushJobOptions {
  /** The clock of the settle wait (tests move it). */
  now?: (() => number) | undefined;
  settleMs?: number | undefined;
}

/**
 * The push switch each type follows; a support answer, an invite's reward, a report's outcome and a face check's follow none (the phone's
 * account channel can be muted). A reminder follows the switch of its channel: messages for a turn, matches for a match.
 */
const FLAG = {
  like: notifyFlags.code('likes'),
  match: notifyFlags.code('matches'),
  message: notifyFlags.code('messages'),
  request: notifyFlags.code('messages'),
  support: null,
  referral_reward: null,
  report_outcome: null,
  verification: null,
  photos: null,
  renewal: null,
  // A wave is the start of a match: the matches switch.
  social: notifyFlags.code('matches'),
} as const;
const NUDGE_FLAG = { turn: notifyFlags.code('messages'), match: notifyFlags.code('matches') } as const;
const PREVIEWS = notifyFlags.code('previews');

/**
 * What goes while the brake on every push is closed: what somebody wrote to
 * the person, and what happened to their account, their money, their report
 * or a plan of theirs. The calls ring from a queue of their own.
 */
function alwaysGoes(data: PushJob): boolean {
  switch (data.type) {
    case 'message':
    case 'request':
    case 'support':
    case 'referral_reward':
    case 'report_outcome':
    case 'verification':
    case 'photos':
    case 'renewal':
      return true;
    case 'social':
      return data.kind === 'plan_cancelled';
    case 'like':
    case 'match':
    case 'nudge':
      return false;
  }
}

export class PushRetryError extends Error {
  constructor(failed: number) {
    super(`${failed} push(es) failed and may succeed later`);
    this.name = 'PushRetryError';
  }
}

function newer(a: string, b: string): boolean {
  return a.length !== b.length ? a.length > b.length : a > b;
}

/**
 * Whether a message push is still due, from Valkey only: the conversation
 * has not ended, the message was not taken back, the person does not have
 * the conversation on screen and has not read past the message. When it is
 * not due, the person's `push:m:` window of the conversation is given back.
 * `about`: the message the push is about, a later one when the job's own was
 * taken back.
 */
async function messageStillDue(
  context: JobContext,
  data: Extract<PushJob, { type: 'message' }>,
): Promise<{ verdict: 'due' | 'viewing' | 'read' | 'unsent' | 'ended'; about: string }> {
  const { redis, services } = context;
  const c = chatKeys(services.keys);
  const replies = await redis
    .pipeline()
    .exists(services.keys.matchEnded(data.conversationId))
    .get(c.viewing(data.userId))
    .hmget(services.keys.matchState(data.conversationId), 'lo', 'hi')
    .hmget(c.readPointers(data.conversationId), 'lo', 'hi')
    .exists(services.keys.newsUnsent(data.messageId))
    .exec();
  const failed = replies?.find(([error]) => error !== null)?.[0];
  if (!replies || failed) throw failed ?? new Error('the push re-check got no answer');
  const ended = replies[0]![1] === 1;
  const viewing = replies[1]![1] as string | null;
  const [lo, hi] = replies[2]![1] as (string | null)[];
  const [readLo, readHi] = replies[3]![1] as (string | null)[];
  const side = data.userId === lo ? 'lo' : data.userId === hi ? 'hi' : null;
  const readUpTo = (side === 'lo' ? readLo : side === 'hi' ? readHi : null) ?? null;
  let about = data.messageId;
  let verdict: 'due' | 'viewing' | 'read' | 'unsent' | 'ended' = 'due';
  if (ended) verdict = 'ended';
  else if (viewing === data.conversationId) verdict = 'viewing';
  else if (replies[4]![1] === 1) {
    const later = side && (await messageAfterUnsent(redis, services.keys, { conversationId: data.conversationId, messageId: data.messageId, side, readUpTo }));
    if (later) about = later;
    else verdict = 'unsent';
  } else if (readUpTo && !newer(data.messageId, readUpTo)) verdict = 'read';
  if (verdict === 'viewing' || verdict === 'read' || verdict === 'unsent') {
    await redis.del(c.messagePush(data.conversationId, data.userId)).catch((error: unknown) => context.log.warn({ err: error }, 'push: collapse window not given back'));
  }
  return { verdict, about };
}

/** The job data's words a push would have shown: never kept with a job that failed for good. */
export const PUSH_TEXT_FIELDS = ['preview', 'senderName', 'peerName', 'peerPhotoUrl', 'reason'] as const;

/**
 * Runs a push job's attempt; when it fails and no attempt is left (and it was
 * not merely put off), the words it carries are dropped from the job first,
 * so the failed set keeps no message text, name or photo link.
 */
export async function dropTextOnLastFailure<T>(
  job: Partial<Pick<Job, 'attemptsMade' | 'opts' | 'updateData'>> & Pick<Job, 'data'>,
  log: JobContext['log'],
  attempt: () => Promise<T>,
): Promise<T> {
  try {
    return await attempt();
  } catch (error) {
    const last = (job.attemptsMade ?? 0) + 1 >= (job.opts?.attempts ?? 1);
    const data = job.data as Record<string, unknown> | null;
    if (last && !(error instanceof DelayedError) && job.updateData && data && PUSH_TEXT_FIELDS.some((field) => field in data)) {
      const next: Record<string, unknown> = { ...data };
      for (const field of PUSH_TEXT_FIELDS) delete next[field];
      await job.updateData(next).catch((e: unknown) => log.warn({ err: e }, 'push: its text was not dropped from the failed job'));
    }
    throw error;
  }
}

export function sendPushJob(job: PushJobRun, context: JobContext, options: PushJobOptions = {}): Promise<PushResult> {
  return dropTextOnLastFailure(job, context.log, () => sendPushOnce(job, context, options));
}

async function sendPushOnce(job: PushJobRun, context: JobContext, options: PushJobOptions): Promise<PushResult> {
  const { services, log } = context;
  const data = pushJobSchema.parse(job.data);
  const progress = progressSchema.safeParse(job.data);
  const sentBefore = new Set(progress.success ? (progress.data.sent ?? []) : []);
  const putBefore = new Set(progress.success ? (progress.data.put ?? []) : []);
  const ways = await pushWaysOf(context);
  if (noWay(ways)) return { outcome: 'skipped', reason: 'no_sender' };
  if (!alwaysGoes(data) && isBraked(await deckSettingsOf(services, context.redis, log).get(), 'open.pushes')) return { outcome: 'skipped', reason: 'paused' };

  let total = 0;
  let about = '';
  if (data.type === 'like') {
    // Read now, not when the like was made: the push says how many are waiting.
    total = (await countPendingLikes(context.redis, services.keys, data.userId)).total;
    if (total === 0) return { outcome: 'skipped', reason: 'nothing_pending' };
  }
  if (data.type === 'message') {
    const settleMs = options.settleMs ?? MESSAGE_PUSH_SETTLE_MS;
    const now = (options.now ?? Date.now)();
    const wait = Math.min(idTime(data.messageId).getTime() + settleMs - now, settleMs);
    if (wait > 0 && job.moveToDelayed && context.token) {
      await job.moveToDelayed(Date.now() + wait, context.token);
      throw new DelayedError();
    }
    const still = await messageStillDue(context, data);
    if (still.verdict !== 'due') return { outcome: 'skipped', reason: still.verdict };
    about = still.about;
  }

  const target = await pushTargetsOf(services.pg, data.userId, data.type === 'like');
  if (!target) return { outcome: 'skipped', reason: 'no_account' };
  if (data.type === 'like' && target.hiders.length > 0) {
    // People who have hidden this person's number are neither shown nor counted to them.
    total = (await countPendingLikes(context.redis, services.keys, data.userId, Date.now(), target.hiders)).total;
    if (total === 0) return { outcome: 'skipped', reason: 'nothing_pending' };
  }
  const flag = data.type === 'nudge' ? NUDGE_FLAG[data.kind] : FLAG[data.type];
  if (flag !== null && (target.notifyFlags & flag) === 0) return { outcome: 'skipped', reason: 'switched_off' };
  const devices = target.devices.filter((device) => reachable(ways, device));
  if (devices.length === 0) return { outcome: 'skipped', reason: 'no_devices' };
  const previews = (target.notifyFlags & PREVIEWS) !== 0;
  const texts = await pushOverridesOf(deckSettingsOf(services, context.redis, log), log);

  const payloadOf = (device: PushDevice): PushPayload => {
    const locale = pushLocale(device.locale ?? target.locale);
    const own = texts.get(locale);
    switch (data.type) {
      case 'like':
        return pushPayload('like', { total: String(Math.min(total, 9_999_999_999)) }, { text: likeText(locale, total, own) });
      case 'match':
        return pushPayload('match', { conversationId: data.conversationId }, { text: matchText(locale, previews, data.peerName, own) });
      case 'message': {
        // The job's words are its own message's: one that came later is told without any.
        const plain = messageText(locale, previews, data.senderName, undefined, own);
        const text = about === data.messageId ? messageText(locale, previews, data.senderName, data.preview, own, data.viewOnce === true) : plain;
        return pushPayload('message', { conversationId: data.conversationId, messageId: about }, { text, plainBody: plain.body });
      }
      case 'request':
        return pushPayload('request', { requestId: data.requestId }, { text: requestText(locale, own) });
      case 'nudge':
        return pushPayload('nudge', { conversationId: data.conversationId, kind: data.kind }, { text: nudgeText(locale, data.kind, previews, data.peerName, own) });
      case 'support':
        return pushPayload('support', { ticketId: data.ticketId }, { text: supportText(locale, own) });
      case 'referral_reward':
        return pushPayload('referral_reward', {}, { text: referralRewardText(locale, own) });
      case 'report_outcome':
        return pushPayload('report_outcome', { reportId: data.reportId, outcome: data.outcome }, { text: reportOutcomeText(locale, data.outcome, own) });
      case 'verification':
        return pushPayload('verification', {}, { text: verificationText(locale, own) });
      case 'renewal':
        return pushPayload('account', {}, { text: renewalText(locale, own) });
      case 'photos':
        return pushPayload('account', {}, { text: photosText(locale, data.shown, own) });
      case 'social':
        return pushPayload('social', { kind: data.kind, ...(data.planId ? { planId: data.planId } : {}) }, { text: socialText(locale, data.kind, own, data.reason?.[locale]) });
    }
  };

  const delivery = await deliverPush(context, ways, {
    userId: data.userId,
    id: pushId(job.id ?? data.type, job.timestamp ?? Date.now()),
    devices,
    payloadOf,
    sent: sentBefore,
    put: putBefore,
  });
  const sent = [...sentBefore, ...delivery.sent];
  const put = [...putBefore, ...delivery.put];
  const has = new Set([...sent, ...put]);
  const lastAttempt = (job.attemptsMade ?? 0) + 1 >= (job.opts?.attempts ?? 1);
  if (delivery.retry.length > 0 && !(lastAttempt && delivery.retry.every((id) => has.has(id)))) {
    const next: Record<string, unknown> = { ...(job.data as Record<string, unknown>), sent, ...(put.length > 0 ? { put } : {}) };
    // On the last attempt the words go too, as the failure is thrown (dropTextOnLastFailure).
    if (job.updateData) await job.updateData(next).catch((error: unknown) => log.warn({ err: error }, 'push: progress not recorded'));
    throw new PushRetryError(delivery.retry.length);
  }
  return { outcome: 'sent', devices: devices.length, failed: devices.filter((device) => !has.has(device.id)).length, cleared: delivery.cleared };
}

export const pushQueue: QueueDefinition<unknown, PushResult> = {
  name: PUSH_QUEUE,
  async process(job, context) {
    switch (job.name) {
      case 'send':
        return sendPushJob(job, context);
      default:
        throw new Error(`the push queue has no job named "${job.name}"`);
    }
  },
};
