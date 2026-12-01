import { s3BatchProven, storageMarkKey, type HeadResult, type StorageBucket, type StorageView, type StorageViewMember } from '@app/shared/server';
import { memberNeedsTest } from './common.js';
import { FtpMemberDriver, ftpDeleteWithProof } from './ftp.js';
import type { StoragePool } from './pool.js';

/**
 * What decides whether a member is worked on now, and the breaker's
 * half-open probe (the member's own mark, in each of its buckets).
 */

/** Why a member gets no call now (null: it may be called). */
export type MemberGate = 'no_driver' | 'retired' | 'unreadable' | 'needs_test' | null;

export function memberGate(member: StorageViewMember): MemberGate {
  if (member.source === 'retired') return 'retired';
  if (member.source === 'unreadable') return 'unreadable';
  if (!member.driver) return 'no_driver';
  if (memberNeedsTest(member)) return 'needs_test';
  return null;
}

/** The member's own mark key, or null when none is recorded. */
export function ownMarkOf(view: StorageView, member: StorageViewMember): string | null {
  return member.mark ? storageMarkKey(view.deploymentId, member.mark) : null;
}

/** Whether the member's own mark answers in a bucket (HEAD 200 / SIZE 213): the positive control of a proof. */
export async function markAnswers(view: StorageView, member: StorageViewMember, bucket: StorageBucket, signal?: AbortSignal): Promise<boolean> {
  const key = ownMarkOf(view, member);
  if (!key || !member.driver) return false;
  try {
    return (await member.driver.head(bucket, key, { signal })) !== null;
  } catch {
    return false;
  }
}

/**
 * When a member's breaker is open: one half-open probe across every process (the breaker hands it to one caller per
 * interval). A member whose keys or settings changed since its last passing Test is never closed by a probe. Returns
 * whether the breaker is closed now.
 */
export async function probeMember(pool: StoragePool, view: StorageView, member: StorageViewMember, signal?: AbortSignal): Promise<boolean> {
  const state = await pool.lanes.breaker.read(member.id);
  if (state.state === 'closed') return true;
  if (memberGate(member) !== null || !member.mark) return false;
  if (!(await pool.lanes.breaker.claimProbe(member.id))) return false;
  let ok = true;
  for (const bucket of member.driver!.buckets) {
    if (!(await markAnswers(view, member, bucket, signal))) {
      ok = false;
      break;
    }
  }
  const after = await pool.lanes.breaker.probeResult(member.id, ok);
  return after.state === 'closed';
}

/** Whether the breaker lets a member's work through now (a probe is tried when it is open). */
export async function breakerLets(pool: StoragePool, view: StorageView, member: StorageViewMember, signal?: AbortSignal): Promise<boolean> {
  const state = await pool.lanes.breaker.read(member.id);
  if (state.state === 'closed') return true;
  return probeMember(pool, view, member, signal);
}

/** Names deleted under one pair of mark controls (D14); the deadline is checked between chunks. */
export const PROOF_CHUNK = 50;
/** A delete page stops starting a chunk this long before its run's deadline. */
const PROOF_MARGIN_MS = 15_000;

export interface ProofResult {
  /** Names proven gone. */
  proven: Set<string>;
  /** How many names from the start of the list were handled (the rest were not tried: the run ran short). */
  attempted: number;
  /** The member's own mark did not answer at a chunk's start or end (the breaker has heard it). */
  markLost: boolean;
  /** `allowed` said no before a chunk: the names after it were not tried. */
  held: boolean;
}

/**
 * Deletes names of our grammar in one bucket with the proof (D4.4, D14), in chunks of {@link PROOF_CHUNK}: per
 * chunk the member's own mark in that bucket answers first (none answering: no DELETE is sent at all), each name is
 * deleted and then HEADs 404, and the mark answers again. A chunk whose end control fails proves none of its names.
 * A missing mark is reported to the breaker. No chunk starts with less than 15 s left of `remaining`, so a page cut
 * short by its run's deadline keeps the proofs of the chunks it finished and says how far it got. `allowed`, when
 * given, is asked before each chunk (S3) or before each folder once {@link PROOF_CHUNK} names were handled since its
 * last answer (FTP); a no stops the work there (`held`).
 */
export async function deleteWithProof(
  pool: StoragePool,
  view: StorageView,
  member: StorageViewMember,
  bucket: StorageBucket,
  names: readonly string[],
  signal?: AbortSignal,
  remaining?: () => number,
  allowed?: () => Promise<boolean>,
): Promise<ProofResult> {
  const out: ProofResult = { proven: new Set(), attempted: 0, markLost: false, held: false };
  if (names.length === 0 || !member.driver) return out;
  const stop = () => (remaining ? remaining() < PROOF_MARGIN_MS : false) || signal?.aborted === true;
  if (member.driver instanceof FtpMemberDriver) {
    // FTP: listings that read their folders, SIZE 550, the mark at both ends (D14), in one connection.
    const ownMark = ownMarkOf(view, member);
    const result = await member.driver.withSession({ signal }, (session) => ftpDeleteWithProof(session, { ownMark, names, signal, stop, allowed, allowedEvery: PROOF_CHUNK }), 'delete');
    out.proven = result.proven;
    out.markLost = result.markLost && !signal?.aborted;
    out.held = result.held;
    while (out.attempted < names.length && result.handled.has(names[out.attempted]!)) out.attempted += 1;
    if (out.markLost) await pool.lanes.breaker.report(member.id, 'mark_missing', 'mark_missing').catch(() => undefined);
    return out;
  }
  for (let at = 0; at < names.length; at += PROOF_CHUNK) {
    if (at > 0 && stop()) break;
    if (allowed && !(await allowed())) {
      out.held = true;
      break;
    }
    const chunk = names.slice(at, at + PROOF_CHUNK);
    if (!(await markAnswers(view, member, bucket, signal))) {
      // The positive control failed before anything was sent: no DELETE in this bucket.
      out.markLost = !signal?.aborted;
      break;
    }
    const heads: { bucket: StorageBucket; name: string; result: HeadResult }[] = [];
    for (const name of chunk) {
      try {
        await member.driver.delete(bucket, name, { signal });
        heads.push({ bucket, name, result: (await member.driver.head(bucket, name, { signal })) === null ? 'absent' : 'present' });
      } catch {
        heads.push({ bucket, name, result: 'error' });
      }
    }
    out.attempted = at + chunk.length;
    if (!(await markAnswers(view, member, bucket, signal))) {
      out.markLost = !signal?.aborted;
      break;
    }
    for (const proven of s3BatchProven({ [bucket]: { start: true, end: true } }, heads)) out.proven.add(proven.slice(bucket.length + 1));
  }
  if (out.markLost) await pool.lanes.breaker.report(member.id, 'mark_missing', 'mark_missing').catch(() => undefined);
  return out;
}
