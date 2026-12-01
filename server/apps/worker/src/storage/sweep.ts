import { storageSweepRecorded } from '@app/db';
import { STORAGE_DEADLINES, STORAGE_GRAMMAR, STORAGE_QUEUE, runDeadline, storageJobIds, storageMemberDataSchema, storageNameTime, utcDay } from '@app/shared/server';
import type { Job } from 'bullmq';
import type { JobContext } from '../queues/types.js';
import { BUSY_RETRY_MS, NO_VIEW_RETRY_MS, addStorageJob, later, storageOf } from './common.js';
import { enterLane } from './lanes.js';
import { FtpBatch, FtpMemberDriver, ftpMarkAnswers, ftpProveFolder, ftpProveTemps } from './ftp.js';
import { breakerLets, deleteWithProof, memberGate, ownMarkOf } from './members.js';

/**
 * The daily sweep (D17), `storage/sweep` (`sweep.<member>.<yyyymmdd>[.<n>]`):
 * Test probes (`st-probe/`) in every bucket of a member, older than an hour
 * (the age is in the name), deleted with the proof; one record per run.
 * A run that reaches its 2-minute deadline re-arms while work remains. A
 * member that cannot be called (unreadable, breaker open, needing a Test)
 * is recorded as skipped ("Could not sweep since"). The primary's uploads
 * and exports keep their own clean-up (the store's lifecycle rule, the
 * export job). On FTP members also the temporary files of `tmp/`.
 */

const PROBE_AGE_MS = 60 * 60_000;
const PER_RUN_MARGIN_MS = 15_000;

export interface SweepResult {
  outcome: 'swept' | 'skipped' | 'continued';
  deleted?: number;
  stuck?: number;
  reason?: string;
}

export async function sweepJob(job: Job, context: JobContext): Promise<SweepResult> {
  const data = storageMemberDataSchema.parse(job.data);
  const found = storageOf(context);
  if (!found) return later(job, context, NO_VIEW_RETRY_MS);
  const { pool, view } = found;
  const member = view.members.get(data.memberId);
  if (!member || member.source === 'retired') return { outcome: 'skipped', reason: 'no_member' };
  const skip = async (reason: string): Promise<SweepResult> => {
    await storageSweepRecorded(pool.pg, member.id, { at: Date.now(), ok: false, skipped: reason, tmpStuck: 0 });
    return { outcome: 'skipped', reason };
  };
  const gate = memberGate(member);
  if (gate !== null) return skip(gate);
  if (!(await breakerLets(pool, view, member))) return skip('breaker');
  const ticket = await enterLane(pool.lanes, member.id, member.concurrency);
  if (ticket === 'slow' || ticket === 'busy') return later(job, context, BUSY_RETRY_MS);
  const deadline = runDeadline(STORAGE_DEADLINES.sweepRunMs, pool.shutdownSignal);
  let deleted = 0;
  let stuck = 0;
  let more = false;
  if (member.driver instanceof FtpMemberDriver) {
    try {
      const swept = await sweepFtp(member.driver, ownMarkOf(view, member), Date.now() - PROBE_AGE_MS, deadline.signal);
      if (swept.skipped) return skip(swept.skipped);
      await storageSweepRecorded(pool.pg, member.id, { at: Date.now(), ok: swept.stuck === 0, skipped: null, tmpStuck: swept.stuck });
      return { outcome: 'swept', deleted: swept.deleted, stuck: swept.stuck };
    } finally {
      deadline.dispose();
      await ticket.release();
    }
  }
  try {
    const oldest = Date.now() - PROBE_AGE_MS;
    for (const bucket of member.driver!.buckets) {
      let cursor: string | null = null;
      for (;;) {
        if (deadline.remaining() < PER_RUN_MARGIN_MS) {
          more = true;
          break;
        }
        const page = await member.driver!.list(bucket, 'st-probe/', cursor, { signal: deadline.signal });
        const stale = page.items
          .map((i) => i.name)
          .filter((name) => STORAGE_GRAMMAR.probe.test(name) && (storageNameTime(name) ?? Number.POSITIVE_INFINITY) < oldest);
        const proof = await deleteWithProof(pool, view, member, bucket, stale, deadline.signal, () => deadline.remaining());
        deleted += proof.proven.size;
        stuck += proof.attempted - proof.proven.size;
        if (proof.markLost) return skip('mark_missing');
        if (proof.attempted < stale.length) {
          more = true;
          break;
        }
        if (page.next === null) break;
        cursor = page.next;
      }
      if (more) break;
    }
  } finally {
    deadline.dispose();
    await ticket.release();
  }
  if (more) {
    const next = data.run + 1;
    await addStorageJob(context, { queue: STORAGE_QUEUE, name: 'sweep', id: storageJobIds.sweep(member.id, utcDay(Date.now()), next), data: { memberId: member.id, run: next }, attempts: 3, backoffMs: 60_000 });
    return { outcome: 'continued', deleted, stuck };
  }
  await storageSweepRecorded(pool.pg, member.id, { at: Date.now(), ok: stuck === 0, skipped: null, tmpStuck: stuck });
  return { outcome: 'swept', deleted, stuck };
}

/**
 * The FTP sweep (D11, D17): Test probes and probe folders in `st-probe/` and temporary files and batch probes in
 * `tmp/` older than an hour (the age is in the name), each proven gone (`tmp/` by its own probe, `st-probe/` by a
 * listing that read it), the mark answering at both ends. What stays is counted as `tmp_stuck`.
 */
async function sweepFtp(driver: FtpMemberDriver, ownMark: string | null, oldest: number, signal: AbortSignal): Promise<{ deleted: number; stuck: number; skipped?: string }> {
  return driver.withSession({ signal }, async (session) => {
    if (!(await ftpMarkAnswers(session, ownMark, signal))) return { deleted: 0, stuck: 0, skipped: 'mark_missing' };
    const batch = new FtpBatch(session, signal);
    const aged = (name: string) => (storageNameTime(name) ?? Number.POSITIVE_INFINITY) < oldest;
    let deleted = 0;
    let stuck = 0;
    const probes = await batch.list('st-probe');
    if (!probes.missing) {
      const files = probes.entries.filter((e) => !e.dir && STORAGE_GRAMMAR.probe.test(`st-probe/${e.name}`) && aged(`st-probe/${e.name}`)).map((e) => `st-probe/${e.name}`);
      const folders = probes.entries.filter((e) => e.dir && STORAGE_GRAMMAR.ftpProbeFolder.test(`st-probe/${e.name}`) && aged(`st-probe/${e.name}`)).map((e) => `st-probe/${e.name}`);
      // A probe folder goes by RMD, which is its own proof (it removes an empty folder only).
      for (const folder of folders) {
        if ((await session.rmd(folder, signal)) === 250) deleted += 1;
        else stuck += 1;
      }
      if (files.length > 0) {
        const proven = await ftpProveFolder(batch, 'st-probe', files);
        deleted += proven.size;
        stuck += files.length - proven.size;
      }
    }
    const temps = await ftpProveTemps(batch, (leaf) => {
      const name = `tmp/${leaf}`;
      return (STORAGE_GRAMMAR.ftpTemp.test(name) || STORAGE_GRAMMAR.ftpTempProbe.test(name)) && aged(name);
    });
    deleted += temps.gone.size;
    stuck += temps.chosen.length - temps.gone.size;
    if (!(await ftpMarkAnswers(session, ownMark, signal))) return { deleted: 0, stuck: stuck + deleted, skipped: 'mark_missing' };
    return { deleted, stuck };
  }, 'delete');
}
