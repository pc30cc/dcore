import type { Redis } from 'ioredis';
import { kvBackupOutcomes, type KvBackupOutcome } from '../../api/adminSystem.js';
import type { KeyBuilder } from '../kv/keys.js';

/** The newest kv-backup run, as deploy/valkey/kv-backup.sh leaves it in the kv-core hash `ops:kvbackup`. */
export interface KvCopyRecord {
  outcome: KvBackupOutcome;
  /** When the run ended (epoch ms). */
  atMs: number;
  /** The encrypted snapshot in bytes; null when the run wrote none. */
  sizeBytes: number | null;
}

const isOutcome = (value: string | undefined): value is KvBackupOutcome => (kvBackupOutcomes as readonly (string | undefined)[]).includes(value);

/** The record from the hash's fields; null when there is none, or it is not one the script writes. */
export function kvCopyOf(fields: Readonly<Record<string, string>>): KvCopyRecord | null {
  const outcome = fields['outcome'];
  const at = Number(fields['at']);
  if (!isOutcome(outcome) || !/^[0-9]{1,16}$/.test(fields['at'] ?? '') || !Number.isSafeInteger(at) || at <= 0) return null;
  const size = fields['size'];
  const sizeBytes = size !== undefined && /^[0-9]{1,16}$/.test(size) && Number.isSafeInteger(Number(size)) ? Number(size) : null;
  return { outcome, atMs: at, sizeBytes };
}

/** One HGETALL of the hash (rejects when kv-core does not answer). */
export async function readKvCopy(redis: Redis, keys: KeyBuilder): Promise<KvCopyRecord | null> {
  return kvCopyOf(await redis.hgetall(keys.opsKvBackup()));
}
