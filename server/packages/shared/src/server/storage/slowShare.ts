/**
 * Slow members inside one process. A member whose provider calls took more
 * than 5 s at the median over the last 5 minutes is slow; slow members
 * together hold at most half of the process's storage slots
 * (`STORAGE_CONCURRENCY`, 8 by default, so 4). A slow member's job past that
 * share does not wait: its copy goes to the repair set, its other work
 * re-arms once in 30 s. Healthy members' copies, deletes and Tests therefore
 * always find slots. (A dead member holds none: its breaker is open.)
 */

export const SLOW_SHARE_RULES = {
  windowMs: 5 * 60_000,
  slowMedianMs: 5_000,
  /** Samples kept per member (the newest). */
  maxSamples: 200,
} as const;

interface Sample {
  at: number;
  ms: number;
}

export class SlowShare {
  private readonly samples = new Map<number, Sample[]>();
  private slowInFlight = 0;
  private readonly slots: number;
  private readonly now: () => number;

  constructor(options: { slots: number; now?: () => number }) {
    if (!Number.isInteger(options.slots) || options.slots < 1) throw new RangeError('slots must be at least 1');
    this.slots = options.slots;
    this.now = options.now ?? Date.now;
  }

  /** How many slots slow members may hold together. */
  get slowLimit(): number {
    return Math.max(1, Math.floor(this.slots / 2));
  }

  /** Records one provider call's duration. */
  record(memberId: number, ms: number): void {
    const list = this.samples.get(memberId) ?? [];
    list.push({ at: this.now(), ms });
    if (list.length > SLOW_SHARE_RULES.maxSamples) list.splice(0, list.length - SLOW_SHARE_RULES.maxSamples);
    this.samples.set(memberId, list);
  }

  /** The median call time over the window (null without samples). */
  median(memberId: number): number | null {
    const since = this.now() - SLOW_SHARE_RULES.windowMs;
    const list = (this.samples.get(memberId) ?? []).filter((s) => s.at >= since);
    if (list.length === 0) return null;
    const sorted = list.map((s) => s.ms).sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  }

  isSlow(memberId: number): boolean {
    const median = this.median(memberId);
    return median !== null && median > SLOW_SHARE_RULES.slowMedianMs;
  }

  /**
   * A run's entry: healthy members always enter; a slow member only while slow members hold fewer than half of the
   * slots. Returns the release to call when the run ends, or null (the run does not start).
   */
  tryEnter(memberId: number): (() => void) | null {
    if (!this.isSlow(memberId)) return () => undefined;
    if (this.slowInFlight >= this.slowLimit) return null;
    this.slowInFlight += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.slowInFlight -= 1;
    };
  }

  /** Slow members' runs in flight now. */
  get slowRunning(): number {
    return this.slowInFlight;
  }
}
