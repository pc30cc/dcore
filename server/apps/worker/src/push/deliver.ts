import { clearDeadPushToken } from '@app/db';
import { appDrawnPush, type PushPayload } from '@app/shared';
import { countEvents, type PushSender } from '@app/shared/server';
import type { JobContext } from '../queues/types.js';
import { asks, newsSettingsOf, putAll, tellQuiet, type NewsSettings } from './news.js';

/**
 * Sending one push to a person's devices, by the ways each has: FCM for one
 * with a token, and the list of one that asks for its news itself
 * (news.ts), or both, under one id, so the phone shows it once. Such a
 * phone draws its pushes itself, so FCM gets the same data its list holds.
 *
 * What FCM's answers mean for each device: accepted, worth a retry later
 * (429, 5xx, the network), dead (the token is cleared on its row, so nothing
 * is sent to it again), or refused for another reason (logged by status
 * only; a push token never reaches a log). The day's accepted and failed
 * sends are counted for the dashboard's provider health (`ev:push_ok`,
 * `ev:push_fail`); what the phones took from their lists is counted as they
 * ask.
 */

export interface PushDevice {
  id: string;
  /** Its FCM token; null for a phone that only asks. */
  token: string | null;
  locale?: string | null | undefined;
  /** How it asks for its news itself (devices.news; 0: not at all). */
  news?: number | undefined;
}

/** The ways a push can take now. */
export interface PushWays {
  /** Null while FCM is not set up. */
  sender: PushSender | null;
  news: NewsSettings;
}

export async function pushWaysOf(context: Pick<JobContext, 'services' | 'redis' | 'log'>): Promise<PushWays> {
  return { sender: context.services.push ?? null, news: await newsSettingsOf(context) };
}

/** Neither way exists: nothing can be sent to anybody. */
export const noWay = (ways: PushWays): boolean => ways.sender === null && !ways.news.enabled;

/** Whether a push can go to this device by one of the ways. */
export function reachable(ways: PushWays, device: Pick<PushDevice, 'token' | 'news'>): boolean {
  return (device.token !== null && ways.sender !== null) || (ways.news.enabled && asks(device));
}

/** One push to a person's devices. */
export interface Push<D extends PushDevice = PushDevice> {
  /** Whose devices these are: their quiet connections are told. */
  userId: string;
  /** Its id (`pushId`), the same on both ways and for every attempt. */
  id: string;
  devices: readonly D[];
  payloadOf: (device: D) => PushPayload;
  /** In a phone's list: what it takes the place of, when that is not its tag, and when it is of no use any more, when that is before its TTL runs out. */
  slot?: string | undefined;
  expiresMs?: number | undefined;
  /** What earlier attempts did: the devices FCM took it for, and those whose list holds it. */
  sent?: ReadonlySet<string> | undefined;
  put?: ReadonlySet<string> | undefined;
}

export interface Delivery {
  /** Devices it went to, by either way. */
  reached: string[];
  /** Devices FCM accepted the push for. */
  sent: string[];
  /** Devices whose own list holds it. */
  put: string[];
  /** Devices whose push may still succeed by a way it did not take yet (a later attempt uses that way only). */
  retry: string[];
  /** Devices whose token was dead and is now cleared. */
  cleared: number;
  /** Devices FCM refused for good for another reason. */
  refused: number;
}

/**
 * A token FCM no longer knows: cleared on its device row (only while the row
 * still holds that token), and the device's cached registration fingerprint
 * dropped, so the app's next report writes again instead of being taken
 * for "unchanged". Never throws: a token left behind is found dead again by
 * the next push.
 */
export async function releaseDeadToken(context: Pick<JobContext, 'services' | 'redis' | 'log'>, deviceId: string, token: string): Promise<boolean> {
  const { services, redis, log } = context;
  let cleared: boolean;
  try {
    cleared = await clearDeadPushToken(services.pg, deviceId, token);
  } catch (error) {
    log.warn({ err: error, deviceId }, 'push: a dead token could not be cleared');
    return false;
  }
  await redis.del(services.keys.device(deviceId)).catch((error: unknown) => log.warn({ err: error, deviceId }, 'push: device fingerprint not dropped'));
  return cleared;
}

/**
 * Sends a push to every device by each way it did not take yet, all at once
 * (a person has a handful). The phones' own lists come first and their quiet
 * connections are told while FCM is asked, so a push never waits there for a
 * Google that does not answer. Never throws for an FCM answer.
 */
export async function deliverPush<D extends PushDevice>(context: Pick<JobContext, 'services' | 'redis' | 'log'>, ways: PushWays, push: Push<D>): Promise<Delivery> {
  const { sender, news } = ways;
  const delivery: Delivery = { reached: [], sent: [], put: [], retry: [], cleared: 0, refused: 0 };
  const listed = await putAll(context, { ...push, devices: news.enabled ? push.devices.filter((device) => asks(device) && !push.put?.has(device.id)) : [] });
  delivery.put = listed.put;
  const again = new Set(listed.retry);
  let unanswered = 0;
  const byToken = sender ? push.devices.filter((device): device is D & { token: string } => device.token !== null && !push.sent?.has(device.id)) : [];
  await Promise.all([
    listed.tell && news.live ? tellQuiet(context, push.userId, push.id) : undefined,
    ...byToken.map(async (device) => {
      const payload = push.payloadOf(device);
      const outcome = await sender!.send(device.token, news.enabled && asks(device) ? appDrawnPush(payload, push.id) : payload);
      if (outcome.ok) {
        delivery.sent.push(device.id);
      } else if (outcome.unregistered) {
        if (await releaseDeadToken(context, device.id, device.token)) delivery.cleared += 1;
      } else if (outcome.retryable) {
        unanswered += 1;
        again.add(device.id);
      } else {
        delivery.refused += 1;
        context.log.warn({ status: outcome.status, error: outcome.error, type: payload.type }, 'push refused');
      }
    }),
  ]);
  delivery.retry = [...again];
  delivery.reached = [...new Set([...delivery.sent, ...delivery.put])];
  // Provider health: accepted versus worth a retry or refused (a dead token is the device's, not FCM's).
  countPushes(context, delivery.sent.length, unanswered + delivery.refused);
  return delivery;
}

/** Counts sends for the provider health (`ev:push_ok`, `ev:push_fail`); never awaited. */
export function countPushes(context: Pick<JobContext, 'redis' | 'services' | 'log'>, ok: number, failed: number): void {
  if (ok <= 0 && failed <= 0) return;
  countEvents(context.redis, context.services.keys, { push_ok: Math.max(0, ok), push_fail: Math.max(0, failed) }).catch((error: unknown) =>
    context.log.debug({ err: error }, 'push outcome not counted'),
  );
}

/** Tallies send outcomes: accepted, and failed (a dead token is the device's, not FCM's). */
export function pushTally(): { add(outcome: { ok: boolean; unregistered?: boolean | undefined }): void; ok: number; failed: number } {
  const tally = {
    ok: 0,
    failed: 0,
    add(outcome: { ok: boolean; unregistered?: boolean | undefined }) {
      if (outcome.ok) tally.ok += 1;
      else if (!outcome.unregistered) tally.failed += 1;
    },
  };
  return tally;
}
