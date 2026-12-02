import { storageMarkDirty, storageTick, storageTickHeads, type StorageHealthInput } from '@app/db';
import { newStorageWalkId, parseStorageAlert, storageAlertFields, type StorageView } from '@app/shared/server';
import type { JobContext } from '../queues/types.js';
import { takeLease } from '../lease.js';
import { isoWeek, storageOf } from './common.js';
import { memberGate, probeMember } from './members.js';
import { wakeRecopy } from './recopy.js';
import { addWeeklyJob } from './schedule.js';
import { startWalk } from './walk.js';
import { wakeDeletes } from './deletes.js';

/**
 * The tick (every 10 minutes, `storage-ctl/tick`, one run per period across
 * processes): two statements. (1) Per member its open targets, the oldest
 * one no hold names, its walk state; whether a re-copy is due; and in the
 * same statement the targets of removed members go, heads owed only to
 * abandoned or retired stores of a person no hold names lose their user
 * id, and the lanes' health (`st:hl`: last success, first failure since) is
 * folded in. (2) Heads no target refers to (a refused heads statement left
 * them). Then in Valkey only: `st:alert`, delete wakes for members with due
 * targets, the re-copy wake, a repair or sync walk for members that need
 * one, the breakers' half-open probes, the outbound guard's blocked set,
 * the deployment store's start checks when they did not finish, and on
 * Sundays the weekly run when it did not happen.
 */

export const TICK_EVERY_MS = 10 * 60_000;
const UNLINK_CURSOR_TTL_S = 7 * 86_400;

/** The unlink page's start (`<userId>:<photoId>` in Valkey), or null to start from the first head. */
function parseUnlinkCursor(raw: string | null): { userId: string; photoId: string } | null {
  const match = raw ? /^([0-9]{1,20}):([0-9]{1,20})$/.exec(raw) : null;
  return match ? { userId: match[1]!, photoId: match[2]! } : null;
}

export interface TickResult {
  outcome: 'ticked' | 'skipped';
  /** false: another process held this round's lease (the jobs page shows the run as skipped). */
  leased?: false;
  members?: number;
  wakes?: number;
  walks?: number;
  heads?: number | null;
  removedTargets?: number;
  shreddedTargets?: number;
  unlinked?: number;
}

async function healthOf(context: JobContext, view: StorageView): Promise<{ inputs: StorageHealthInput[]; walkOff: Map<number, number> }> {
  const pool = context.services.storage!;
  const inputs: StorageHealthInput[] = [];
  const walkOff = new Map<number, number>();
  for (const member of view.members.values()) {
    const health = await pool.lanes.health(member.id).catch(() => null);
    if (!health) continue;
    if (health.walkOffUntil !== null) walkOff.set(member.id, health.walkOffUntil);
    if (health.okAtMs !== null || health.failAtMs !== null) inputs.push({ memberId: member.id, okAtMs: health.okAtMs, okVersion: health.okVersion, failAtMs: health.failAtMs });
  }
  return { inputs, walkOff };
}

export async function tickJob(context: JobContext): Promise<TickResult> {
  const found = storageOf(context);
  if (!found) return { outcome: 'skipped' };
  const { pool, view } = found;
  if (!(await takeLease(context.redis, context.services.keys.jobLease('storage-tick'), TICK_EVERY_MS - 60_000, context.config.workerId))) return { outcome: 'skipped', leased: false };
  // The deployment store's start checks, while they have not ended ready: from 10 minutes apart, backing off to hourly.
  if (pool.primaryRetryDue()) pool.notePrimaryStart(await pool.startPrimary());
  await pool.guard.refreshBlocked().catch((error: unknown) => context.log.warn({ err: error }, 'storage: the blocked addresses were not read again'));

  const { inputs, walkOff } = await healthOf(context, view);
  const unlinkKey = pool.keys.storageUnlinkCursor();
  const cursor = parseUnlinkCursor(await pool.redis.get(unlinkKey).catch(() => null));
  const tick = await storageTick(pool.pg, inputs, cursor);
  await (tick.unlinkCursor ? pool.redis.set(unlinkKey, `${tick.unlinkCursor.userId}:${tick.unlinkCursor.photoId}`, 'EX', UNLINK_CURSOR_TTL_S) : pool.redis.del(unlinkKey)).catch(() => undefined);
  const heads = await storageTickHeads(pool.pg);
  const now = tick.nowMs;
  // A view behind the pool's rev (a read that failed and a missed move): read it again.
  if (tick.poolRev > view.rev) await pool.refresh();

  // st:alert: the oldest open non-held target of members that are not abandoned or retired.
  const { redis, keys } = pool;
  const alert = parseStorageAlert(await redis.hgetall(keys.storageAlert()));
  const multi = redis.multi();
  const present = new Set<number>();
  for (const row of tick.members) {
    present.add(row.id);
    const member = view.members.get(row.id);
    const apart = row.status === 5 || member?.source === 'retired';
    // Members kept apart get their oldest in `a:<id>`: their card shows it, the banner does not (D27).
    const fields = storageAlertFields(row.id, row.oldestMs, alert.notices.get(row.id) ?? [], { apart });
    if (Object.keys(fields.set).length > 0) multi.hset(keys.storageAlert(), fields.set);
    if (fields.remove.length > 0) multi.hdel(keys.storageAlert(), ...fields.remove);
  }
  for (const id of new Set([...alert.oldest.keys(), ...alert.apart.keys(), ...alert.notices.keys()])) {
    if (!present.has(id)) multi.hdel(keys.storageAlert(), String(id), `n:${id}`, `a:${id}`);
  }
  await multi.exec();

  let wakes = 0;
  let walks = 0;
  for (const row of tick.members) {
    const member = view.members.get(row.id);
    if (!member) continue;
    const callable = memberGate(member) === null;
    // Due targets: a wake (abandoned members only on their weekly retry).
    if (callable && row.status !== 5 && row.nextAtMs !== null && row.nextAtMs <= now + TICK_EVERY_MS) {
      await wakeDeletes(context, row.id, row.nextAtMs);
      wakes += 1;
    }
    if ((await pool.lanes.breaker.read(row.id)).state === 'open') await probeMember(pool, view, member).catch(() => false);
    if (row.status !== 2 || row.id === view.primaryId || !callable) continue;
    if ((walkOff.get(row.id) ?? 0) > now) continue;
    if ((await redis.exists(keys.storageWalkLease(row.id))) > 0) continue;
    const repairSize = await pool.lanes.repair.size(row.id);
    // The rev the member was read on under: a walk run by a process that has not loaded it reads the pool again.
    if (repairSize > 0) {
      await startWalk(context, row.id, newStorageWalkId(now), 'repair', 'tick', tick.poolRev);
      walks += 1;
    } else if (row.syncedAtMs === null || row.walkNeededAtMs !== null) {
      await startWalk(context, row.id, newStorageWalkId(now), 'sync', 'tick', tick.poolRev);
      walks += 1;
    } else if (row.dirtyAtMs !== null) {
      // The repair set is gone while dirty_at says it had entries (Valkey lost it): only a full sync walk repairs that.
      await storageMarkDirty(pool.pg, [row.id], 3);
      await startWalk(context, row.id, newStorageWalkId(now), 'sync', 'tick', tick.poolRev);
      walks += 1;
    }
  }
  if (tick.recopyDue) await wakeRecopy(context, now);

  // Sundays after 06:00 UTC: the weekly run if it did not happen.
  const day = new Date(now);
  if (day.getUTCDay() === 0 && day.getUTCHours() >= 6) {
    const lease = keys.jobLease(`storage-weekly-${isoWeek(now)}`);
    if ((await redis.exists(lease)) === 0) await addWeeklyJob(context, now);
  }
  return { outcome: 'ticked', members: tick.members.length, wakes, walks, heads, removedTargets: tick.removedTargets, shreddedTargets: tick.shreddedTargets, unlinked: tick.unlinked };
}
