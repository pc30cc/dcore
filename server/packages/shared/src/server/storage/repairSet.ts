import type { Redis } from 'ioredis';
import type { KeyBuilder } from '../kv/keys.js';
import { luaScript, runScript } from '../kv/scripts.js';

/**
 * A member's repair set (`st:dirty:<id>`): photo versions whose copy could
 * not be made now (breaker open, no permit free, the member slow or needing
 * a Test, the last attempt failed). Bounded: at most `STORAGE_REPAIR_CAP`
 * entries (50,000, about 3 MB; kv-core never evicts, and a full instance
 * stops every queue). Past the cap nothing more is added and
 * `st:dirtyover:<id>` is set once; the one call that set it owes a full sync
 * walk (`storage_mark_dirty`), which finds every missing copy by a listing
 * merge and clears the flag when it starts.
 */

export const STORAGE_REPAIR_CAP_DEFAULT = 50_000;

export interface RepairEntry {
  photoId: string;
  blobVer: number;
}

export function repairEntryKey(entry: RepairEntry): string {
  if (!/^[1-9][0-9]{0,18}$/.test(entry.photoId) || !Number.isInteger(entry.blobVer) || entry.blobVer < 1 || entry.blobVer > 32_767) {
    throw new TypeError('not a photo version');
  }
  return `${entry.photoId}.${entry.blobVer}`;
}

export function parseRepairEntry(text: string): RepairEntry | null {
  const m = /^([1-9][0-9]{0,18})\.([1-9][0-9]{0,4})$/.exec(text);
  if (!m || Number(m[2]) > 32_767) return null;
  return { photoId: m[1]!, blobVer: Number(m[2]) };
}

const script = luaScript(new URL('./repairSet.lua', import.meta.url), 'storage-repair-add', 2);

export class StorageRepairSet {
  constructor(
    private readonly redis: Redis,
    private readonly keys: KeyBuilder,
    private readonly cap = STORAGE_REPAIR_CAP_DEFAULT,
  ) {}

  /** Adds entries up to the cap; `overflowed` is true for the one call that set the overflow flag (it owes `storage_mark_dirty`). */
  async add(memberId: number, entries: readonly RepairEntry[]): Promise<{ added: number; overflowed: boolean }> {
    if (entries.length === 0) return { added: 0, overflowed: false };
    const raw = (await runScript(this.redis, script, [this.keys.storageRepair(memberId), this.keys.storageRepairOverflow(memberId)], [this.cap, ...entries.map(repairEntryKey)])) as [number, number];
    return { added: Number(raw[0]), overflowed: Number(raw[1]) === 1 };
  }

  /** Up to `count` entries to work on (a repair run takes at most 500). */
  async sample(memberId: number, count: number): Promise<RepairEntry[]> {
    const raw = await this.redis.srandmember(this.keys.storageRepair(memberId), count);
    return raw.map(parseRepairEntry).filter((entry): entry is RepairEntry => entry !== null);
  }

  async remove(memberId: number, entries: readonly RepairEntry[]): Promise<void> {
    if (entries.length > 0) await this.redis.srem(this.keys.storageRepair(memberId), ...entries.map(repairEntryKey));
  }

  async size(memberId: number): Promise<number> {
    return this.redis.scard(this.keys.storageRepair(memberId));
  }

  async overflowed(memberId: number): Promise<boolean> {
    return (await this.redis.exists(this.keys.storageRepairOverflow(memberId))) === 1;
  }

  /** A sync walk starting clears the overflow flag (it will find every missing copy). */
  async clearOverflow(memberId: number): Promise<void> {
    await this.redis.del(this.keys.storageRepairOverflow(memberId));
  }
}
