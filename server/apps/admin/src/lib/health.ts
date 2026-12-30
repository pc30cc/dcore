import type { AdminStatsLive } from '@app/shared';
import { ratio } from './stats';

/** A failure rate worth a look. */
export const PROVIDER_ALERT = 0.05;
/** From here on a service does not work, it only sometimes does. */
const PROVIDER_DOWN = 0.5;
/** Fewer calls than this say nothing about a service. */
const PROVIDER_CALLS = 20;
/** A saving queue this far behind is worth a look. */
export const STREAM_ALERT_MS = 60_000;

/** How the whole of it is: works, needs a look, has stopped, or nothing is known. */
export type Health = 'ok' | 'slow' | 'down' | 'unknown';

/**
 * The light beside the account, from today's figures: red when the work
 * behind the scenes stands still or a service (text messages, notifications,
 * a store) fails half of the time, amber when one fails now and then or
 * saving is behind.
 */
export function healthOf(live: AdminStatsLive | undefined): Health {
  if (!live) return 'unknown';
  if (!live.worker.alive) return 'down';
  const rates = live.providers.filter(({ ok, failed }) => ok + failed >= PROVIDER_CALLS).map(({ ok, failed }) => ratio(failed, ok + failed) ?? 0);
  if (rates.some((rate) => rate >= PROVIDER_DOWN)) return 'down';
  if (rates.some((rate) => rate >= PROVIDER_ALERT)) return 'slow';
  if ((live.streams ?? []).some((stream) => stream.dead > 0 || (stream.lagMs ?? 0) > STREAM_ALERT_MS)) return 'slow';
  return 'ok';
}
