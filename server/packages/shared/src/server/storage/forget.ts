import type { Redis } from 'ioredis';
import type { KeyBuilder } from '../kv/keys.js';

/**
 * The Valkey records a member leaves behind (kv-core is `noeviction`, and
 * member ids are never reused): dropped when they can no longer serve.
 *
 * - `removed` (emptied, or an old deployment store confirmed wiped or the
 *   same store): its repair set and overflow flag, orphan sightings,
 *   breaker, health record, verdict, the delete-waiting flag, its last
 *   backup copy attempt, its pending backup copy names and its `st:alert`
 *   fields. Permits and rate tokens expire on their own.
 * - `abandoned`: the same but the breaker, the last backup copy attempt
 *   (its card keeps the state of the copies left there), the pending backup
 *   copy names (the leftover sweep still reads them) and the `st:alert` fields (its
 *   weekly delete retry still goes through the breaker, and its card shows
 *   the oldest delete it is still owed).
 * - `off`: the repair set and its overflow flag (a turn-on starts with a
 *   full sync walk, which finds every missing copy by itself).
 */
export async function forgetStorageMember(redis: Redis, keys: KeyBuilder, memberId: number, why: 'removed' | 'abandoned' | 'off'): Promise<void> {
  const drop = [keys.storageRepair(memberId), keys.storageRepairOverflow(memberId)];
  if (why !== 'off') drop.push(keys.storageOrphans(memberId), keys.storageHealth(memberId), keys.storageVerdict(memberId), keys.storageDeleteWaiting(memberId));
  if (why === 'removed') drop.push(keys.storageBreaker(memberId), keys.storageBackupAttempt(memberId), keys.storageBackupPending(memberId));
  const multi = redis.multi().del(...drop);
  if (why === 'removed') multi.hdel(keys.storageAlert(), String(memberId), `n:${memberId}`, `a:${memberId}`);
  await multi.exec();
}
