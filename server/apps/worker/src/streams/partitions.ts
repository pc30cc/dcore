import { ensurePartitionsFor, maintainPartitions, missingPartitionOf, partitionParents, partitionsOutside, type Queryable } from '@app/db';
import type { JobContext } from '../queues/types.js';
import type { StreamDelivery } from './consumer.js';

/**
 * A write-behind insert refused because no partition takes its row (23514
 * from `ExecFindPartition` on a registered parent) is retried, never given
 * up: the classifier calls it `failed` (the entry stays pending, so the
 * watermark holds), and before the retry the writer repairs that parent
 * once, at most once a minute per parent across every process
 * (`wb:pmaint:<parent>`, SET NX PX), each step its own statement as the
 * worker's role (`app_maint`): `partitions_maintain(parent)` (the current
 * period and the ones ahead), then `partition_ensure_for()` for the periods
 * of the batch's rows (at most {@link PARTITION_REPAIR_PERIODS}, the newest),
 * which also makes a past period still inside the retention (the worker was
 * down longer than the periods made ahead). When the repair ran, the insert
 * is tried once more at once; otherwise, or when it still finds no
 * partition, the error goes back to the consumer, which keeps the entries
 * pending and claims them again later (its entry-by-entry retry of such a
 * batch does not repair again: `repair: false`). A row outside that range
 * gets no partition: once its entry was delivered five times
 * ({@link outsideEntries}, the consumer's `outside`), it goes to the
 * dead-letter stream, so the stream's watermark moves on.
 *
 * The registered parents are read once and kept for
 * {@link PARTITION_PARENTS_TTL_MS} (the classifier, which cannot read, asks
 * the copy the writer loaded before rethrowing).
 */

export const PARTITION_REPAIR_EVERY_MS = 60_000;
export const PARTITION_REPAIR_PERIODS = 4;
export const PARTITION_PARENTS_TTL_MS = 10 * 60_000;

const DAY_MS = 86_400_000;

let parents: { names: ReadonlySet<string>; at: number } | null = null;

/** Whether `table` is a registered partitioned parent, as last read (false before the first read). */
export function isPartitionParent(table: string): boolean {
  return parents?.names.has(table) ?? false;
}

/** The registered parents, read again once the copy is older than {@link PARTITION_PARENTS_TTL_MS}. */
export async function loadPartitionParents(db: Queryable, now: number = Date.now()): Promise<ReadonlySet<string>> {
  if (parents && now - parents.at < PARTITION_PARENTS_TTL_MS) return parents.names;
  const names = new Set(await partitionParents(db));
  parents = { names, at: now };
  return names;
}

/** A refusal for a missing partition of a registered parent (from the copy last read). */
export function isMissingPartition(error: unknown): boolean {
  return missingPartitionOf(error, isPartitionParent) !== null;
}

export interface PartitionRepairOptions {
  /** The times (epoch ms) of the rows the write carries: their periods are made when missing. */
  times: () => readonly number[];
  /** false: rethrow without repairing (an entry retried alone after its batch's repair). */
  repair?: boolean | undefined;
}

/** Runs `write`; after a missing partition, repairs that parent (rate-limited) and tries once more. */
export async function withPartitionRepair<T>(context: JobContext, write: () => Promise<T>, options: PartitionRepairOptions): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (missingPartitionOf(error, () => true) === null) throw error;
    // The classifier reads the copy: load it before the error goes back (a failed read throws its own error).
    await loadPartitionParents(context.services.pg);
    const parent = missingPartitionOf(error, isPartitionParent);
    if (parent === null || options.repair === false) throw error;
    if (!(await repairPartitions(context, parent, options.times()))) throw error;
    return write();
  }
}

/** The distinct UTC days of these times, as ISO strings (a period starts on a UTC day). */
function daysOf(times: readonly number[]): string[] {
  return [...new Set(times.map((t) => Math.floor(t / DAY_MS) * DAY_MS))].map((t) => new Date(t).toISOString());
}

/** Repairs `parent` unless another writer did within the minute; true when it ran. */
export async function repairPartitions(context: JobContext, parent: string, times: readonly number[] = []): Promise<boolean> {
  const { services, redis, log, config } = context;
  let slot: string | null;
  try {
    slot = await redis.set(services.keys.writeBehindPartitionRepair(parent), config.workerId, 'PX', PARTITION_REPAIR_EVERY_MS, 'NX');
  } catch (error) {
    log.warn({ err: error, parent }, 'write-behind: a row found no partition; no repair asked (Valkey)');
    return false;
  }
  if (slot !== 'OK') return false;
  try {
    const actions = await maintainPartitions(services.pg, parent);
    const days = daysOf(times);
    const forRows = days.length > 0 ? await ensurePartitionsFor(services.pg, parent, days, PARTITION_REPAIR_PERIODS) : [];
    const all = [...actions, ...forRows];
    log.warn(
      {
        parent,
        ensured: all.filter((a) => a.action === 'ensure').length,
        deferred: all.filter((a) => a.action === 'ensure_deferred').length,
        outside: forRows.filter((a) => a.action === 'outside').length,
      },
      'write-behind: a row found no partition; partitions repaired',
    );
    return true;
  } catch (error) {
    log.error({ err: error, parent }, 'write-behind: a row found no partition; partition repair failed');
    return false;
  }
}

/**
 * Of these entries of `parent` (the time of each one's row by `timeOf`; an
 * entry whose time cannot be read is left out), the ids whose row no
 * partition will ever take: `partition_outside()` for its exact time (older
 * than the retention, or past the periods made ahead; the rule
 * `partition_ensure_for()` goes by). A read: nothing is made (the repair
 * keeps its pace). One statement.
 */
export async function outsideEntries(
  context: JobContext,
  parent: string,
  entries: readonly StreamDelivery[],
  timeOf: (fields: Record<string, string>) => number,
): Promise<string[]> {
  const timed: { id: string; at: string }[] = [];
  for (const entry of entries) {
    let at: number;
    try {
      at = timeOf(entry.fields);
    } catch {
      continue;
    }
    if (Number.isFinite(at)) timed.push({ id: entry.id, at: new Date(at).toISOString() });
  }
  if (timed.length === 0) return [];
  const outside = await partitionsOutside(
    context.services.pg,
    parent,
    timed.map((t) => t.at),
  );
  return timed.filter((_, i) => outside[i] === true).map((t) => t.id);
}
