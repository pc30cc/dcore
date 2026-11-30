import { supportAutoClose, supportClosePurged, supportPurge } from '@app/db';
import { realtimeEnvelope, userChannel, wireTime } from '@app/shared';
import { releaseLease, takeLease } from '../lease.js';
import type { JobContext } from './types.js';

/**
 * `account/support-sweep` (daily, 02:47 UTC, under a lease): three batched
 * steps over the support requests, each an index range of migration 0041,
 * the days read inside each statement from app_config.
 *
 * 1. Requests waiting for the person with no word from them for
 *    `support.settings.auto_close_days` close (reason `no reply`); each
 *    person hears `support` in realtime (best effort: a failed publish is
 *    logged and the sweep goes on; the app reads the state when the screen
 *    opens).
 * 2. Requests not closed whose account was erased close (reason `account
 *    deleted`); nobody is told.
 * 3. Closed requests past `retention.support_closed_days` are deleted with
 *    their messages, never those of a person under an active legal hold.
 *
 * Each step takes SUPPORT_SWEEP_BATCH rows at a time, at most
 * SUPPORT_SWEEP_BATCHES batches a run; what is left waits for the next day.
 * A run that fails gives its lease back before it throws, so the queue's
 * retry (10 and 20 minutes later) runs the steps again instead of finding
 * the lease held; the run shows as failed until a retry finishes.
 */

export const SUPPORT_SWEEP_BATCH = 500;
export const SUPPORT_SWEEP_BATCHES = 20;
const SUPPORT_SWEEP_LEASE_MS = 30 * 60_000;
export const SUPPORT_SWEEP_JOB = 'support-sweep';

export interface SupportSweepResult {
  leased: boolean;
  /** Closed for no reply. */
  closed: number;
  /** Closed because the account was erased. */
  purgedAccounts: number;
  /** Deleted after their retention. */
  deleted: number;
}

async function batches(step: () => Promise<number>, batch: number, most: number): Promise<number> {
  let total = 0;
  for (let i = 0; i < most; i += 1) {
    const done = await step();
    total += done;
    if (done < batch) break;
  }
  return total;
}

export async function supportSweepJob(context: JobContext, options: { batch?: number; batches?: number } = {}): Promise<SupportSweepResult> {
  const { services, config, log } = context;
  const batch = options.batch ?? SUPPORT_SWEEP_BATCH;
  const most = options.batches ?? SUPPORT_SWEEP_BATCHES;
  const lease = services.keys.jobLease(SUPPORT_SWEEP_JOB);
  if (!(await takeLease(context.redis, lease, SUPPORT_SWEEP_LEASE_MS, config.workerId))) {
    return { leased: false, closed: 0, purgedAccounts: 0, deleted: 0 };
  }
  try {
    return await sweep(context, batch, most);
  } catch (error) {
    await releaseLease(context.redis, lease, config.workerId).catch((released: unknown) => log.warn({ err: released }, 'support sweep: the lease was not given back'));
    throw error;
  }
}

async function sweep(context: JobContext, batch: number, most: number): Promise<SupportSweepResult> {
  const { services, log } = context;
  const closed = await batches(
    async () => {
      const rows = await supportAutoClose(services.pg, batch);
      const realtime = services.realtime;
      if (realtime) {
        const at = wireTime(Date.now());
        for (const row of rows) {
          try {
            const envelope = realtimeEnvelope('support', services.ids.nextId(), Date.now(), { ticketId: row.id, at, reply: false });
            await realtime.publish(userChannel(services.publicIds.user.encode(row.userId)), envelope);
          } catch (error) {
            log.warn({ err: error, ticketId: row.id }, 'support sweep: the closing was not announced');
          }
        }
      }
      return rows.length;
    },
    batch,
    most,
  );
  const purgedAccounts = await batches(async () => (await supportClosePurged(services.pg, batch)).length, batch, most);
  const deleted = await batches(async () => (await supportPurge(services.pg, batch)).length, batch, most);
  log.info({ closed, purgedAccounts, deleted }, 'support sweep: done');
  return { leased: true, closed, purgedAccounts, deleted };
}
