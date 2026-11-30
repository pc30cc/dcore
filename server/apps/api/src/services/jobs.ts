import { jobId, queuePrefix, queueRetention, type ActiveQueueName, type JobName } from '@app/shared/server';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';

/**
 * Adding jobs to the worker's queues (BullMQ) from a request. Job ids are
 * deterministic (`jobId(name, ...parts)`), so a retried request adds
 * nothing twice; every job carries its queue's retention.
 *
 * A BullMQ queue checks its connection once, when it is created, and stays
 * broken if Valkey was down then; queues are therefore made on first use,
 * only on a ready connection, and dropped after a failed add so the next
 * add makes a fresh one.
 */

export interface JobOptions {
  /** Run no earlier than this many milliseconds from now. */
  delayMs?: number | undefined;
  /** Attempts in all (default 1). */
  attempts?: number | undefined;
  /** Exponential backoff between attempts, starting at this many milliseconds. */
  backoffMs?: number | undefined;
  /** Removed once it completes (failures are kept as usual), so the same fixed id can be added again at once. */
  transient?: boolean | undefined;
}

/** What arming a fixed-id job did: added anew, a delayed one made to run now, or one already waiting left as it is. */
export type ArmOutcome = 'added' | 'promoted' | 'waiting';

export interface JobProducer {
  /** Adds a job the worker runs (`queueJobs`); throws when Valkey cannot take it. */
  add<Q extends ActiveQueueName>(queue: Q, name: JobName<Q>, id: string, data: Record<string, unknown>, options?: JobOptions): Promise<void>;
  /**
   * Arms a job kept under a fixed id: one the queue still keeps as failed
   * or finished is removed and added again (an add would be swallowed by
   * the id); a delayed one runs now when `delayMs` is 0, else keeps its
   * time; one waiting or running is left. Throws when Valkey cannot take it.
   */
  arm<Q extends ActiveQueueName>(queue: Q, name: JobName<Q>, id: string, data: Record<string, unknown>, options?: JobOptions): Promise<ArmOutcome>;
  close(): Promise<void>;
}

export class JobsUnavailableError extends Error {
  constructor(cause: unknown) {
    super('the job queue cannot be reached', { cause });
    this.name = 'JobsUnavailableError';
  }
}

export class BullJobProducer implements JobProducer {
  private readonly redis: Redis;
  private readonly prefix: string;
  private readonly queues = new Map<ActiveQueueName, Queue>();

  constructor(options: { redis: Redis; keyPrefix: string }) {
    this.redis = options.redis;
    this.prefix = queuePrefix(options.keyPrefix);
  }

  private queue(name: ActiveQueueName): Queue {
    const existing = this.queues.get(name);
    if (existing) return existing;
    if (this.redis.status !== 'ready') throw new JobsUnavailableError(new Error(`redis is ${this.redis.status}`));
    const queue = new Queue(name, { connection: this.redis, prefix: this.prefix });
    // Errors also reach the caller of add(); without a listener they would be thrown as events.
    queue.on('error', () => undefined);
    this.queues.set(name, queue);
    return queue;
  }

  async add<Q extends ActiveQueueName>(queue: Q, name: JobName<Q>, id: string, data: Record<string, unknown>, options: JobOptions = {}): Promise<void> {
    const retention = queueRetention(queue);
    const target = this.queue(queue);
    try {
      await target.add(name, data, {
        jobId: id,
        removeOnComplete: options.transient ? true : retention.removeOnComplete,
        removeOnFail: retention.removeOnFail,
        ...(options.delayMs ? { delay: options.delayMs } : {}),
        ...(options.attempts ? { attempts: options.attempts } : {}),
        ...(options.backoffMs ? { backoff: { type: 'exponential', delay: options.backoffMs } } : {}),
      });
    } catch (error) {
      this.queues.delete(queue);
      // The connection is the app's: closing the queue leaves it open.
      await target.close().catch(() => undefined);
      throw new JobsUnavailableError(error);
    }
  }

  async arm<Q extends ActiveQueueName>(queue: Q, name: JobName<Q>, id: string, data: Record<string, unknown>, options: JobOptions = {}): Promise<ArmOutcome> {
    const target = this.queue(queue);
    try {
      const kept = await target.getJob(id);
      if (kept) {
        const state = await kept.getState();
        if (state === 'delayed') {
          if (options.delayMs) return 'waiting';
          // Moved to waiting unless it left the delayed set meanwhile (then it runs anyway).
          await kept.promote().catch(() => undefined);
          return 'promoted';
        }
        if (state !== 'failed' && state !== 'completed' && state !== 'unknown') return 'waiting';
        if (state !== 'unknown') await kept.remove();
      }
    } catch (error) {
      this.queues.delete(queue);
      await target.close().catch(() => undefined);
      throw new JobsUnavailableError(error);
    }
    await this.add(queue, name, id, data, options);
    return 'added';
  }

  async close(): Promise<void> {
    const queues = [...this.queues.values()];
    this.queues.clear();
    await Promise.allSettled(queues.map((q) => q.close()));
  }
}

export interface RecordedJob {
  queue: ActiveQueueName;
  name: string;
  id: string;
  data: Record<string, unknown>;
  options: JobOptions;
  /** Kept as failed (its attempts used up), as BullMQ keeps one under its id. */
  failed?: boolean;
}

/** Keeps jobs in memory (tests): one per id, as BullMQ does while a job is kept. */
export class MemoryJobProducer implements JobProducer {
  readonly jobs: RecordedJob[] = [];
  failWith: Error | null = null;

  async add<Q extends ActiveQueueName>(queue: Q, name: JobName<Q>, id: string, data: Record<string, unknown>, options: JobOptions = {}): Promise<void> {
    if (this.failWith) throw new JobsUnavailableError(this.failWith);
    if (this.jobs.some((job) => job.queue === queue && job.id === id)) return;
    this.jobs.push({ queue, name, id, data, options });
  }

  async arm<Q extends ActiveQueueName>(queue: Q, name: JobName<Q>, id: string, data: Record<string, unknown>, options: JobOptions = {}): Promise<ArmOutcome> {
    if (this.failWith) throw new JobsUnavailableError(this.failWith);
    const index = this.jobs.findIndex((job) => job.queue === queue && job.id === id);
    const kept = this.jobs[index];
    if (kept && !kept.failed) {
      if (options.delayMs || !kept.options.delayMs) return 'waiting';
      kept.options = { ...kept.options, delayMs: 0 };
      return 'promoted';
    }
    if (kept) this.jobs.splice(index, 1);
    await this.add(queue, name, id, data, options);
    return 'added';
  }

  /** The kept job under this id used up its attempts (tests). */
  fail(id: string): void {
    for (const job of this.jobs) if (job.id === id) job.failed = true;
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

export { jobId };
