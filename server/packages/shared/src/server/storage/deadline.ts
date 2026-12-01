/**
 * Deadlines of storage work. BullMQ has no job deadline, so every run makes
 * its own signal ({@link runDeadline}) and hands it to every provider call,
 * where it is combined with the call's own timeout ({@link callSignal}); no
 * run waits on a provider past its deadline, and no run holds a database
 * transaction across a network call.
 */

export const STORAGE_DEADLINES = {
  /** A TCP or TLS connect. */
  connectMs: 5_000,
  copyRunMs: 2 * 60_000,
  deleteBatchMs: 2 * 60_000,
  walkRunMs: 2 * 60_000,
  recopyRunMs: 60_000,
  sweepRunMs: 2 * 60_000,
  checkRunMs: 5 * 60_000,
  testMs: 60_000,
} as const;

/** A run that went past its deadline (the abort reason of its signal). */
export class StorageDeadlineError extends Error {
  readonly code = 'deadline' as const;

  constructor() {
    super('the run reached its deadline');
    this.name = 'StorageDeadlineError';
  }
}

export interface RunDeadline {
  /** Aborted at the deadline, or when the parent signal aborts. */
  readonly signal: AbortSignal;
  readonly expiresAt: number;
  remaining(): number;
  /** Clears the timer (call when the run ends early). */
  dispose(): void;
}

/** A run's deadline: `ms` from now, also ended by a parent signal (the worker shutting down). */
export function runDeadline(ms: number, parent?: AbortSignal): RunDeadline {
  if (!Number.isFinite(ms) || ms <= 0) throw new RangeError('a deadline is a positive number of milliseconds');
  const controller = new AbortController();
  const expiresAt = Date.now() + ms;
  const timer = setTimeout(() => controller.abort(new StorageDeadlineError()), ms);
  timer.unref?.();
  const onParent = () => controller.abort(parent?.reason);
  if (parent?.aborted) controller.abort(parent.reason);
  else parent?.addEventListener('abort', onParent, { once: true });
  return {
    signal: controller.signal,
    expiresAt,
    remaining: () => Math.max(0, expiresAt - Date.now()),
    dispose: () => {
      clearTimeout(timer);
      parent?.removeEventListener('abort', onParent);
    },
  };
}

/** A provider call's signal: the run's, combined with the call's own timeout. */
export function callSignal(run: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return run ? AbortSignal.any([run, timeout]) : timeout;
}

/** Waits `ms`, or rejects when the signal aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new StorageDeadlineError());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason instanceof Error ? signal.reason : new StorageDeadlineError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
