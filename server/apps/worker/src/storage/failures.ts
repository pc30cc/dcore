import { ProviderError, type StorageViewMember } from '@app/shared/server';
import type { Logger } from 'pino';
import { failureCode } from './common.js';

/**
 * Warn lines for copies that fail: copy jobs (the photo pipeline's, a
 * fan-out's, a re-copy's) and the copies a walk makes inline. A line carries
 * the member id, the failure's class word, the answer's HTTP status and the
 * provider's error word when there was one, the copy's call that failed, and
 * counts: never a key, a photo id, an account id, an address or a secret.
 */

/** The call of a copy that failed: the target's HEAD, the source's HEAD or GET, the sealing, the PUT, the check after it. */
export type CopyStage = 'target_head' | 'source_head' | 'source_get' | 'seal' | 'target_put' | 'target_check';

const stages = new WeakMap<object, CopyStage>();

/** Runs one call of a copy; a failure remembers which call it was (the first one named wins). */
export async function copyStep<T>(stage: CopyStage, fn: () => Promise<T> | T): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (typeof error === 'object' && error !== null && !stages.has(error)) stages.set(error, stage);
    throw error;
  }
}

/** The copy call a failure came from, or null for one thrown outside a copy. */
export function copyStageOf(error: unknown): CopyStage | null {
  return typeof error === 'object' && error !== null ? (stages.get(error) ?? null) : null;
}

/** What a log line may say of a failed copy. */
export interface CopyFailureFacts {
  /** The failure's class word (`auth`, `connection`, `copy_size`...). */
  code: string;
  /** The answer's HTTP status (absent when no answer came). */
  status?: number;
  /** The provider's own error word (`SignatureDoesNotMatch`, `AccessDenied`...), when its answer named one. */
  provider?: string;
  stage?: CopyStage;
}

export function copyFailureFacts(type: StorageViewMember['type'], error: unknown): CopyFailureFacts {
  const facts: CopyFailureFacts = { code: failureCode(type, error) };
  if (error instanceof ProviderError) {
    if (error.status > 0) facts.status = error.status;
    if (error.code && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(error.code) && error.code !== facts.code) facts.provider = error.code;
  }
  const stage = copyStageOf(error);
  if (stage) facts.stage = stage;
  return facts;
}

export const COPY_FAILURE_MESSAGE = 'storage: copies to a store failed';

/** A copy job's warn lines go out at most this often per member and process (the first at once). */
export const COPY_FAILURE_LOG_EVERY_MS = 60_000;

/**
 * The copy jobs' warn line, per process: the first failure of a member is written at once, the next ones at most
 * once a minute, each line counting the failures since the line before (this one included) and how many of them
 * were a job's last attempt (handed to the member's repair set). Failures held inside the minute are written when
 * it ends (a timer, or `flush` when the process stops), with the facts of the last of them, so a count is never lost.
 */
export class CopyFailureLog {
  private readonly members = new Map<number, { lastAtMs: number; failed: number; forGood: number; facts: CopyFailureFacts | null; timer: ReturnType<typeof setTimeout> | null }>();

  constructor(
    private readonly log: Logger,
    private readonly everyMs = COPY_FAILURE_LOG_EVERY_MS,
    private readonly now: () => number = Date.now,
  ) {}

  /** A copy job's attempt failed (`forGood`: it was the job's last). Returns whether a line was written now. */
  failed(memberId: number, facts: CopyFailureFacts, forGood: boolean): boolean {
    const at = this.now();
    let entry = this.members.get(memberId);
    if (!entry) {
      entry = { lastAtMs: 0, failed: 0, forGood: 0, facts: null, timer: null };
      this.members.set(memberId, entry);
    }
    entry.failed += 1;
    if (forGood) entry.forGood += 1;
    entry.facts = facts;
    if (entry.lastAtMs !== 0 && at - entry.lastAtMs < this.everyMs) {
      // Held: written by the end of the minute, unless a later failure past it writes it first.
      if (!entry.timer) {
        entry.timer = setTimeout(() => this.write(memberId), Math.max(0, entry.lastAtMs + this.everyMs - at));
        entry.timer.unref?.();
      }
      return false;
    }
    this.write(memberId);
    return true;
  }

  /** Writes the failures held for every member now (the process is stopping). */
  flush(): void {
    for (const memberId of this.members.keys()) this.write(memberId);
  }

  private write(memberId: number): void {
    const entry = this.members.get(memberId);
    if (!entry) return;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    if (entry.failed === 0) return;
    this.log.warn({ memberId, source: 'job', ...entry.facts, failed: entry.failed, forGood: entry.forGood }, COPY_FAILURE_MESSAGE);
    Object.assign(entry, { lastAtMs: this.now(), failed: 0, forGood: 0, facts: null });
  }
}

/** What one walk run's inline copies came to (one warn line per run when any failed). */
export interface WalkCopyTally {
  tried: number;
  copied: number;
  failed: number;
  /** The first failure's facts. */
  first: CopyFailureFacts | null;
}

export function walkCopyTally(): WalkCopyTally {
  return { tried: 0, copied: 0, failed: 0, first: null };
}

/** A walk run's warn line: written once, at its end, when any of its copies failed. */
export function warnWalkCopies(log: Logger, memberId: number, mode: string, tally: WalkCopyTally): boolean {
  if (tally.failed === 0) return false;
  log.warn({ memberId, source: 'walk', walk: mode, ...(tally.first ?? { code: 'other' }), failed: tally.failed, copied: tally.copied, tried: tally.tried }, COPY_FAILURE_MESSAGE);
  return true;
}
