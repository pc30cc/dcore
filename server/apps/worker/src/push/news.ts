import { statementCounter } from '@app/db';
import { NEWS_SETTINGS_DEFAULT, deviceNews, newsChannel, realtimeEnvelope, type AppConfig, type PushPayload } from '@app/shared';
import { newsPush, putNews, stopNews, type AskingDevice } from '@app/shared/server';
import { deckSettingsOf } from '../deck/settings.js';
import type { JobContext } from '../queues/types.js';

/**
 * A push's second way: the list of a phone that asks for its news itself
 * (`news:<device id>`, `GET /v1/devices/current/news`), for the phones FCM
 * does not reach. The same push goes there under the same id, and a phone
 * that keeps a quiet connection is told at once that something waits, so it
 * asks now: a ring reaches it while FCM is still trying. What a phone is
 * told, and what is taken back before it asked, is decided where the push
 * is made; nothing here knows what it says.
 */

export type NewsContext = Pick<JobContext, 'services' | 'redis' | 'log'>;
export type NewsSettings = AppConfig['news.settings'];

const LIVE = deviceNews.code('live');

/** The panel's switch as the worker last read it, outside the job's statement tally; the shipped one when it cannot be read. */
export async function newsSettingsOf(context: NewsContext): Promise<NewsSettings> {
  try {
    return (await statementCounter.detached(() => deckSettingsOf(context.services, context.redis, context.log).get())).news;
  } catch (error) {
    context.log.warn({ err: error }, 'news: the switch could not be read; the shipped setting applies');
    return NEWS_SETTINGS_DEFAULT;
  }
}

/** Whether a phone asks for its news itself. */
export function asks(device: { news?: number | undefined }): boolean {
  return (device.news ?? 0) > 0;
}

/** Where a push goes: the devices that ask, what each is told, and how long it is of use. */
export interface NewsPuts<D> {
  id: string;
  devices: readonly D[];
  payloadOf: (device: D) => PushPayload;
  /** What it takes the place of, when that is not its tag. */
  slot?: string | undefined;
  /** When it is of no use any more, when that is before its TTL runs out. */
  expiresMs?: number | undefined;
}

export interface NewsDelivery {
  /** The devices whose list holds it (or something newer of the same thing). */
  put: string[];
  /** The devices whose list could not be written: worth another try. */
  retry: string[];
  /** A phone with a quiet connection has something new to ask for. */
  tell: boolean;
}

/** Puts a push into the lists of the phones that ask. Never throws; a phone that has not asked for weeks is neither put nor retried. */
export async function putAll<D extends { id: string; news?: number | undefined }>(context: NewsContext, push: NewsPuts<D>): Promise<NewsDelivery> {
  const { redis, services, log } = context;
  const out: NewsDelivery = { put: [], retry: [], tell: false };
  const now = Date.now();
  await Promise.all(
    push.devices.map(async (device) => {
      const way = device.news ?? 0;
      try {
        const done = await putNews(redis, services.keys, device.id, way, newsPush(push.payloadOf(device), push.id, now, { slot: push.slot, expiresMs: push.expiresMs }), now);
        if (done === 'gone') return;
        out.put.push(device.id);
        if (done !== 'older' && way === LIVE) out.tell = true;
      } catch (error) {
        out.retry.push(device.id);
        log.warn({ err: error, deviceId: device.id }, 'news: a push could not be put by');
      }
    }),
  );
  return out;
}

/**
 * Something that waited is over (a call stopped ringing): out of the lists
 * of the phones that had not asked yet, and in its place the stop for those
 * that had, except the device that ended it itself. Never throws. The
 * devices whose list holds the stop now, and whether one of them has a quiet
 * connection to be told on.
 */
export async function stopAll(context: NewsContext, devices: readonly AskingDevice[], slot: string, id: string, stop: PushPayload, exceptDevice: string | undefined): Promise<Omit<NewsDelivery, 'retry'>> {
  const { redis, services, log } = context;
  const now = Date.now();
  const out = { put: [] as string[], tell: false };
  await Promise.all(
    devices.map(async (device) => {
      try {
        const done = await stopNews(redis, services.keys, device.d, device.n, slot, device.d === exceptDevice ? null : newsPush(stop, id, now, { slot }), now);
        if (done === 'put' || done === 'same') out.put.push(device.d);
        if (done === 'put' && device.n === LIVE) out.tell = true;
      } catch (error) {
        log.warn({ err: error, deviceId: device.d }, 'news: a stop could not be put by');
      }
    }),
  );
  return out;
}

/** Tells the person's quiet connections that something waits, under the push's id; never throws (they ask by the clock too). */
export async function tellQuiet(context: NewsContext, userId: string, id: string): Promise<void> {
  const { realtime, publicIds } = context.services;
  if (!realtime) return;
  try {
    await realtime.publish(newsChannel(publicIds.user.encode(userId)), realtimeEnvelope('news', id, Date.now(), {}));
  } catch (error) {
    context.log.warn({ err: error }, 'news: the quiet connections could not be told');
  }
}
