import { createHash } from 'node:crypto';
import { flagRulesOf } from '../../growth.js';

/**
 * Feature flag evaluation, the same in the API (`GET /v1/me`) and the
 * worker (`deck.trial`). A person is in a flag's rollout when
 * `sha256("<key>:<raw user id>")`'s first four bytes, big-endian, mod 100 are
 * below its percent: the bucket never moves for a person, and each flag
 * splits people independently.
 */

export function flagBucket(key: string, userId: string): number {
  return idBucket(key, userId, 100);
}

/** `sha256("<label>:<id>")`'s first four bytes, big-endian, mod `buckets`: a stable bucket of an id, apart per label. */
export function idBucket(label: string, id: string, buckets: number): number {
  return createHash('sha256').update(`${label}:${id}`).digest().readUInt32BE(0) % buckets;
}

export interface FlagRow {
  key: string;
  enabled: boolean;
  rolloutPct: number;
  rules: unknown;
}

export interface FlagSubject {
  /** The raw user id. */
  userId: string;
  /** The account's country, else its location's. */
  country?: string | null | undefined;
  /** The session's store code (1 Play, 2 Bazaar). */
  storeCode?: number | undefined;
  /** The build's version code (the API only; the worker has none). */
  versionCode?: number | undefined;
  /** The best plan held (`free` when none); a plans rule without it is off. */
  planKey?: string | undefined;
}

/** Whether `flag` is on for `subject`: enabled, inside the rollout, and every rule it names holds. */
export function flagApplies(flag: FlagRow, subject: FlagSubject): boolean {
  if (!flag.enabled || flagBucket(flag.key, subject.userId) >= flag.rolloutPct) return false;
  const rules = flagRulesOf(flag.rules);
  if (rules.countries && (!subject.country || !rules.countries.includes(subject.country))) return false;
  if (rules.stores && (subject.storeCode === undefined || !rules.stores.includes(subject.storeCode))) return false;
  if (rules.min_version !== undefined && (subject.versionCode === undefined || subject.versionCode < rules.min_version)) return false;
  if (rules.max_version !== undefined && (subject.versionCode === undefined || subject.versionCode > rules.max_version)) return false;
  if (rules.plans && (subject.planKey === undefined || !rules.plans.includes(subject.planKey))) return false;
  return true;
}

/** Whether a flag names a plans rule (its evaluation needs the session's plan). */
export function flagNeedsPlan(flag: FlagRow): boolean {
  return flag.enabled && flagRulesOf(flag.rules).plans !== undefined;
}
