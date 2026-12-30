import { crashPrune } from '@app/db';
import { deckSettingsOf } from '../deck/settings.js';
import { takeLease } from '../lease.js';
import type { JobContext } from './types.js';

/**
 * `crash-sweep` (queue `maint`, daily, under a lease): the app's faults
 * nothing has reported for `crash.reports.keep_days`, deleted, and of the
 * others the days, builds and stacks older than that. It runs with the
 * reports switched off too: what is kept still ages.
 */

const DAY_MS = 86_400_000;
const LEASE_MS = 10 * 60_000;

export interface CrashSweepResult {
  leased: boolean;
  faults: number;
  days: number;
  stacks: number;
}

export async function crashSweepJob(context: JobContext, now: number = Date.now()): Promise<CrashSweepResult> {
  const { config, services, redis, log } = context;
  if (!(await takeLease(redis, services.keys.jobLease('maint-crash-sweep'), LEASE_MS, config.workerId))) return { leased: false, faults: 0, days: 0, stacks: 0 };
  const { crashReports } = await deckSettingsOf(services, redis, log).get();
  const pruned = await crashPrune(services.pg, now - crashReports.keep_days * DAY_MS);
  log.info({ ...pruned, keepDays: crashReports.keep_days }, 'crash-sweep: done');
  return { leased: true, ...pruned };
}
