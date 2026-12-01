import type { Redis } from 'ioredis';
import {
  STORAGE_RECENT_MAX,
  STORAGE_RECENT_MS,
  storageNoticeSchema,
  storageRecentSchema,
  type StorageNotice,
  type StorageRecent,
} from '../../api/adminStorage.js';
import type { KeyBuilder } from '../kv/keys.js';

/**
 * The two Valkey records the dashboard reads for the owner without a
 * statement (D25, D27):
 *
 * - `st:alert` (hash): field `<memberId>` holds the epoch ms of the member's
 *   oldest open delete target that no hold names (the primary included,
 *   abandoned and retired members apart); field `n:<memberId>` holds the
 *   member's open notices that the dashboard shows (`moved`, `place_changed`,
 *   `primary_versioning`) as a JSON list; field `a:<memberId>` holds the
 *   oldest open non-held target of an abandoned or retired member, which the
 *   member's card shows and the 7- and 30-day banner leaves out. The delete
 *   chain and the tick write it; a member with nothing waiting has no field.
 * - `st:recent` (list, newest first, at most 20): `{at, action, memberName}`
 *   of the storage changes the owner should notice (a member created or
 *   turned on, keys or settings changed, a new mark, an abandon). Entries
 *   older than 7 days are not shown.
 */

/** The notices the dashboard repeats (the page shows every notice). */
export const STORAGE_DASHBOARD_NOTICES = ['moved', 'place_changed', 'primary_versioning'] as const;

export interface StorageAlert {
  /** Member id → epoch ms of its oldest open, non-held delete target. */
  oldest: Map<number, number>;
  /** The same for abandoned and retired members (shown on their cards, never in the banner). */
  apart: Map<number, number>;
  /** Member id → its notices kept for the dashboard. */
  notices: Map<number, StorageNotice[]>;
}

const MEMBER_FIELD = /^(0|[1-9][0-9]{0,4})$/;
const NOTICE_FIELD = /^n:(0|[1-9][0-9]{0,4})$/;
const APART_FIELD = /^a:(0|[1-9][0-9]{0,4})$/;

/** Reads an `st:alert` hash (as HGETALL returns it); anything malformed is left out. */
export function parseStorageAlert(hash: Record<string, string> | null | undefined): StorageAlert {
  const oldest = new Map<number, number>();
  const apart = new Map<number, number>();
  const notices = new Map<number, StorageNotice[]>();
  for (const [field, value] of Object.entries(hash ?? {})) {
    if (MEMBER_FIELD.test(field)) {
      const ms = Number(value);
      if (Number.isSafeInteger(ms) && ms > 0) oldest.set(Number(field), ms);
      continue;
    }
    const kept = APART_FIELD.exec(field);
    if (kept) {
      const ms = Number(value);
      if (Number.isSafeInteger(ms) && ms > 0) apart.set(Number(kept[1]), ms);
      continue;
    }
    const notice = NOTICE_FIELD.exec(field);
    if (!notice) continue;
    try {
      const parsed = JSON.parse(value) as unknown;
      const list = (Array.isArray(parsed) ? parsed : [parsed]).map((entry) => storageNoticeSchema.safeParse(entry)).filter((r) => r.success).map((r) => r.data);
      if (list.length > 0) notices.set(Number(notice[1]), list);
    } catch {
      // A malformed field is skipped.
    }
  }
  return { oldest, apart, notices };
}

/**
 * The `st:alert` fields of one member: its oldest open non-held target (null: none) and its dashboard notices. A
 * member kept apart (abandoned, retired) has its oldest in `a:<id>` instead, out of the banner.
 */
export function storageAlertFields(memberId: number, oldestMs: number | null, notices: readonly StorageNotice[], options: { apart?: boolean } = {}): { set: Record<string, string>; remove: string[] } {
  const set: Record<string, string> = {};
  const remove: string[] = [];
  const field = options.apart ? `a:${memberId}` : String(memberId);
  remove.push(options.apart ? String(memberId) : `a:${memberId}`);
  if (oldestMs === null) remove.push(field);
  else set[field] = String(Math.floor(oldestMs));
  const shown = notices.filter((n) => (STORAGE_DASHBOARD_NOTICES as readonly string[]).includes(n.code));
  if (shown.length === 0) remove.push(`n:${memberId}`);
  else set[`n:${memberId}`] = JSON.stringify(shown);
  return { set, remove };
}

/** Adds one entry to `st:recent` (newest first, capped). Throws when Valkey cannot take it. */
export async function pushStorageRecent(redis: Redis, keys: KeyBuilder, entry: StorageRecent): Promise<void> {
  const value = JSON.stringify(storageRecentSchema.parse(entry));
  await redis
    .multi()
    .lpush(keys.storageRecent(), value)
    .ltrim(keys.storageRecent(), 0, STORAGE_RECENT_MAX - 1)
    .exec();
}

/** The `st:recent` entries of the last 7 days, newest first (LRANGE's answer). */
export function parseStorageRecent(list: readonly string[] | null | undefined, nowMs: number): StorageRecent[] {
  const out: StorageRecent[] = [];
  for (const raw of list ?? []) {
    try {
      const parsed = storageRecentSchema.safeParse(JSON.parse(raw));
      if (parsed.success && nowMs - parsed.data.at <= STORAGE_RECENT_MS) out.push(parsed.data);
    } catch {
      // A malformed entry is skipped.
    }
  }
  return out.slice(0, STORAGE_RECENT_MAX);
}
