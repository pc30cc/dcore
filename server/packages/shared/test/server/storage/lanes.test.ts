import { describe, expect, it } from 'vitest';
import {
  BREAKER_CLOSED,
  SlowShare,
  StorageDeadlineError,
  breakerStep,
  callSignal,
  parseRepairEntry,
  repairEntryKey,
  runDeadline,
  sleep,
  tokenBucketStep,
  type BreakerEvent,
  type BreakerState,
} from '../../../src/server/index.js';

const MIN = 60_000;
/** Event times are offsets from here (a real clock is never 0). */
const T0 = Date.parse('2026-11-30T00:00:00Z');

function run(events: [BreakerEvent, number][]): { state: BreakerState; probes: boolean[] } {
  let state = { ...BREAKER_CLOSED };
  const probes: boolean[] = [];
  for (const [event, at] of events) {
    const next = breakerStep(state, event, T0 + at);
    state = next.state;
    if (event.type === 'probe') probes.push(next.probe);
  }
  return { state, probes };
}

describe('the breaker (decision table)', () => {
  it('opens after 5 connection failures in a row, not after 5 SlowDown answers', () => {
    const fails = Array.from({ length: 5 }, (_, i): [BreakerEvent, number] => [{ type: 'report', outcome: 'connection', code: 'timeout' }, i]);
    expect(run(fails.slice(0, 4)).state.state).toBe('closed');
    expect(run(fails).state).toMatchObject({ state: 'open', code: 'timeout', probeAt: T0 + 4 + 5 * MIN });
    const slow = Array.from({ length: 10 }, (_, i): [BreakerEvent, number] => [{ type: 'report', outcome: 'throttle' }, i]);
    expect(run(slow).state.state).toBe('closed');
    // A success in between starts the count again.
    expect(run([...fails.slice(0, 4), [{ type: 'report', outcome: 'ok' }, 5], ...fails.slice(0, 4)]).state.state).toBe('closed');
  });

  it('opens at once on auth, a missing bucket or a missing mark', () => {
    for (const outcome of ['auth', 'bucket_missing', 'mark_missing'] as const) {
      expect(run([[{ type: 'report', outcome }, 0]]).state).toMatchObject({ state: 'open', code: outcome });
    }
  });

  it('retries ArvanCloud AccessDenied until 20 in a row over at least 10 minutes', () => {
    const at = (n: number, spanMs: number) => Array.from({ length: n }, (_, i): [BreakerEvent, number] => [{ type: 'report', outcome: 'rate_or_auth' }, Math.round((i * spanMs) / Math.max(1, n - 1))]);
    expect(run(at(19, 20 * MIN)).state.state).toBe('closed');
    expect(run(at(20, 5 * MIN)).state.state).toBe('closed');
    expect(run(at(30, 9 * MIN)).state.state).toBe('closed');
    expect(run(at(20, 10 * MIN)).state).toMatchObject({ state: 'open', code: 'rate_or_auth' });
    expect(run([...at(19, 20 * MIN), [{ type: 'report', outcome: 'ok' }, 20 * MIN + 1], [{ type: 'report', outcome: 'rate_or_auth' }, 21 * MIN]]).state.raFails).toBe(1);
  });

  it('lets one half-open probe through after 5 minutes, then 10, 20 and every 30; a probe success or a Test closes it', () => {
    const open: [BreakerEvent, number] = [{ type: 'report', outcome: 'auth' }, 0];
    const { probes, state } = run([open, [{ type: 'probe' }, 1 * MIN], [{ type: 'probe' }, 5 * MIN], [{ type: 'probe' }, 6 * MIN], [{ type: 'probe' }, 15 * MIN]]);
    expect(probes).toEqual([false, true, false, true]);
    expect(state.probeAt).toBe(T0 + 15 * MIN + 20 * MIN);
    const later = run([open, [{ type: 'probe' }, 5 * MIN], [{ type: 'probe' }, 15 * MIN], [{ type: 'probe' }, 35 * MIN], [{ type: 'probe' }, 65 * MIN]]);
    expect(later.probes).toEqual([true, true, true, true]);
    expect(later.state.probeAt).toBe(T0 + 65 * MIN + 30 * MIN);
    expect(run([open, [{ type: 'probe' }, 5 * MIN], [{ type: 'probe_result', ok: false }, 5 * MIN]]).state.state).toBe('open');
    expect(run([open, [{ type: 'probe' }, 5 * MIN], [{ type: 'probe_result', ok: true }, 5 * MIN]]).state).toEqual(BREAKER_CLOSED);
    expect(run([open, [{ type: 'close' }, 1]]).state).toEqual(BREAKER_CLOSED);
    // An ordinary call's success does not close it.
    expect(run([open, [{ type: 'report', outcome: 'ok' }, 1]]).state.state).toBe('open');
    // No probe while closed.
    expect(run([[{ type: 'probe' }, 0]]).probes).toEqual([false]);
  });
});

describe('the token bucket (decision table)', () => {
  it('holds one second of tokens and says how long to wait', () => {
    let bucket = null as ReturnType<typeof tokenBucketStep>['bucket'] | null;
    const waits: number[] = [];
    for (let i = 0; i < 21; i += 1) {
      const step = tokenBucketStep(bucket, 1_000, 20);
      bucket = step.bucket;
      waits.push(step.waitMs);
    }
    expect(waits.slice(0, 20).every((w) => w === 0)).toBe(true);
    expect(waits[20]).toBe(50);
    // 100 ms later, two tokens came back.
    const after = tokenBucketStep(bucket, 1_100, 20);
    expect(after.waitMs).toBe(0);
    expect(after.bucket.tokens).toBeCloseTo(1, 5);
    // A clock behind the bucket's never refills it.
    expect(tokenBucketStep({ tokens: 0, ts: 2_000 }, 1_500, 20).waitMs).toBe(50);
  });
});

describe('slow members', () => {
  it('give members whose median call is over 5 s at most half of the slots', () => {
    let now = 1_000_000;
    const share = new SlowShare({ slots: 8, now: () => now });
    for (let i = 0; i < 5; i += 1) share.record(1, 14_000);
    for (let i = 0; i < 5; i += 1) share.record(2, 200);
    expect(share.isSlow(1)).toBe(true);
    expect(share.isSlow(2)).toBe(false);
    expect(share.median(1)).toBe(14_000);
    const releases = [share.tryEnter(1), share.tryEnter(1), share.tryEnter(1), share.tryEnter(1)];
    expect(releases.every((r) => r !== null)).toBe(true);
    expect(share.tryEnter(1)).toBeNull();
    expect(share.slowRunning).toBe(4);
    // A healthy member always enters.
    for (let i = 0; i < 10; i += 1) expect(share.tryEnter(2)).not.toBeNull();
    releases[0]!();
    releases[0]!();
    expect(share.slowRunning).toBe(3);
    expect(share.tryEnter(1)).not.toBeNull();
    // Samples older than five minutes no longer count.
    now += 6 * MIN;
    expect(share.median(1)).toBeNull();
    expect(share.isSlow(1)).toBe(false);
  });

  it('keeps at least one slot for slow members of a one-slot process', () => {
    const share = new SlowShare({ slots: 1 });
    expect(share.slowLimit).toBe(1);
    expect(() => new SlowShare({ slots: 0 })).toThrow(RangeError);
  });
});

describe('repair set entries', () => {
  it('are photo versions', () => {
    expect(repairEntryKey({ photoId: '1287390234923410099', blobVer: 2 })).toBe('1287390234923410099.2');
    expect(parseRepairEntry('1287390234923410099.2')).toEqual({ photoId: '1287390234923410099', blobVer: 2 });
    expect(parseRepairEntry('x.2')).toBeNull();
    expect(parseRepairEntry('1.40000')).toBeNull();
    expect(() => repairEntryKey({ photoId: '01', blobVer: 1 })).toThrow(TypeError);
  });
});

describe('run deadlines', () => {
  it('abort the run at its deadline and reach every call signal', async () => {
    const deadline = runDeadline(30);
    const call = callSignal(deadline.signal, 10_000);
    await expect(sleep(1_000, call)).rejects.toBeInstanceOf(StorageDeadlineError);
    expect(deadline.signal.aborted).toBe(true);
    expect(deadline.remaining()).toBe(0);
  });

  it('end with the parent signal, and clear when disposed', async () => {
    const parent = new AbortController();
    const deadline = runDeadline(60_000, parent.signal);
    parent.abort(new Error('shutting down'));
    expect(deadline.signal.aborted).toBe(true);
    const quiet = runDeadline(10);
    quiet.dispose();
    await sleep(30);
    expect(quiet.signal.aborted).toBe(false);
    expect(() => runDeadline(0)).toThrow(RangeError);
    await expect(sleep(5, callSignal(undefined, 1))).rejects.toBeDefined();
  });
});
