import type { Redis } from 'ioredis';
import type { KeyBuilder } from '../kv/keys.js';
import { luaScript, runScript } from '../kv/scripts.js';

/**
 * A circuit breaker per pool member, shared by every process (`st:cb:<id>`).
 * It opens after 5 connection-level failures in a row (DNS, refused, timed
 * out, TLS, reset), or at once on an `auth`, `bucket_missing` or
 * `mark_missing` answer. ArvanCloud answers its rate limit with 403
 * AccessDenied, so there that answer (`rate_or_auth`) opens it only after 20
 * in a row spanning at least 10 minutes. Throttling (SlowDown, 429, 503) and
 * other errors never count. While open: copies go to the repair set without
 * a call, delete batches skip the member, walks and checks wait; one
 * half-open probe (the mark's HEAD or SIZE) is let through after 5 minutes,
 * then after 10, 20 and every 30. A probe that succeeds, or a passing Test,
 * closes it; a success of an ordinary call does not (it may have started
 * before the breaker opened).
 *
 * `breakerStep` is the decision table; the Lua script applies the same table
 * atomically in Valkey.
 */

export type BreakerOutcome = 'ok' | 'connection' | 'auth' | 'bucket_missing' | 'mark_missing' | 'rate_or_auth' | 'throttle' | 'other';

export interface BreakerState {
  state: 'closed' | 'open';
  /** Connection-level failures in a row. */
  fails: number;
  /** `rate_or_auth` answers in a row, and when the first of them came. */
  raFails: number;
  raFirstAt: number;
  openedAt: number;
  /** The earliest time of the next half-open probe. */
  probeAt: number;
  probes: number;
  /** Why it opened (an outcome or a connection code). */
  code: string | null;
}

export type BreakerEvent =
  | { type: 'report'; outcome: BreakerOutcome; code?: string | null | undefined }
  | { type: 'probe' }
  | { type: 'probe_result'; ok: boolean }
  | { type: 'close' };

export const BREAKER_RULES = {
  failsToOpen: 5,
  rateOrAuthToOpen: 20,
  rateOrAuthMinSpanMs: 10 * 60_000,
  probeFirstMs: 5 * 60_000,
  probeMaxMs: 30 * 60_000,
} as const;

export const BREAKER_CLOSED: BreakerState = { state: 'closed', fails: 0, raFails: 0, raFirstAt: 0, openedAt: 0, probeAt: 0, probes: 0, code: null };

/** The breaker's decision table: the next state, and whether a `probe` event may probe now. */
export function breakerStep(current: BreakerState, event: BreakerEvent, now: number): { state: BreakerState; probe: boolean } {
  const s = { ...current };
  const open = (why: string): void => {
    Object.assign(s, { state: 'open', openedAt: now, probeAt: now + BREAKER_RULES.probeFirstMs, probes: 0, fails: 0, raFails: 0, raFirstAt: 0, code: why });
  };
  switch (event.type) {
    case 'report': {
      if (s.state !== 'closed') return { state: s, probe: false };
      switch (event.outcome) {
        case 'ok':
          Object.assign(s, { fails: 0, raFails: 0, raFirstAt: 0 });
          break;
        case 'connection':
          s.fails += 1;
          if (s.fails >= BREAKER_RULES.failsToOpen) open(event.code ?? 'connection');
          break;
        case 'auth':
        case 'bucket_missing':
        case 'mark_missing':
          open(event.outcome);
          break;
        case 'rate_or_auth':
          s.raFails += 1;
          if (s.raFirstAt === 0) s.raFirstAt = now;
          if (s.raFails >= BREAKER_RULES.rateOrAuthToOpen && now - s.raFirstAt >= BREAKER_RULES.rateOrAuthMinSpanMs) open('rate_or_auth');
          break;
        case 'throttle':
        case 'other':
          break;
      }
      return { state: s, probe: false };
    }
    case 'probe': {
      if (s.state !== 'open' || now < s.probeAt) return { state: s, probe: false };
      s.probes += 1;
      s.probeAt = now + Math.min(BREAKER_RULES.probeFirstMs * 2 ** s.probes, BREAKER_RULES.probeMaxMs);
      return { state: s, probe: true };
    }
    case 'probe_result':
      return { state: s.state === 'open' && event.ok ? { ...BREAKER_CLOSED } : s, probe: false };
    case 'close':
      return { state: { ...BREAKER_CLOSED }, probe: false };
  }
}

const script = luaScript(new URL('./breaker.lua', import.meta.url), 'storage-breaker', 1);

function parse(raw: unknown): { state: BreakerState; probe: boolean } {
  const r = raw as [string, number, number, number, number, number, number, string, number];
  return {
    state: {
      state: r[0] === 'open' ? 'open' : 'closed',
      fails: Number(r[1]),
      raFails: Number(r[2]),
      raFirstAt: Number(r[3]),
      openedAt: Number(r[4]),
      probeAt: Number(r[5]),
      probes: Number(r[6]),
      code: r[7] === '' ? null : r[7],
    },
    probe: Number(r[8]) === 1,
  };
}

export class StorageBreaker {
  constructor(
    private readonly redis: Redis,
    private readonly keys: KeyBuilder,
  ) {}

  private async run(memberId: number, op: string, now: number, arg = '', code = ''): Promise<{ state: BreakerState; probe: boolean }> {
    return parse(await runScript(this.redis, script, [this.keys.storageBreaker(memberId)], [op, Math.floor(now), arg, code]));
  }

  /** Records a call's outcome (`code`: the connection code that would name an opening). */
  async report(memberId: number, outcome: BreakerOutcome, code: string | null = null, now = Date.now()): Promise<BreakerState> {
    return (await this.run(memberId, 'report', now, outcome, code ?? '')).state;
  }

  /** Whether this caller may send the half-open probe now (at most one per interval across every process). */
  async claimProbe(memberId: number, now = Date.now()): Promise<boolean> {
    return (await this.run(memberId, 'probe', now)).probe;
  }

  /** The probe's result: a success closes the breaker. */
  async probeResult(memberId: number, ok: boolean, now = Date.now()): Promise<BreakerState> {
    return (await this.run(memberId, 'probe_result', now, ok ? '1' : '0')).state;
  }

  /** A passing Test closes it. */
  async close(memberId: number, now = Date.now()): Promise<BreakerState> {
    return (await this.run(memberId, 'close', now)).state;
  }

  async read(memberId: number, now = Date.now()): Promise<BreakerState> {
    return (await this.run(memberId, 'read', now)).state;
  }
}
