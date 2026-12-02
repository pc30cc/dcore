import { newStorageWalkId, photoVariantKey, storageJobIds, type StorageWalkData } from '@app/shared/server';
import { DelayedError } from 'bullmq';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { recopyJob } from '../../src/storage/recopy.js';
import { tickJob } from '../../src/storage/tick.js';
import { walkJob, type WalkResult } from '../../src/storage/walk.js';
import { hasDatabase } from '../db.js';
import { hasRedis } from '../support.js';
import { applied, bench, copy, drainQueues, fakeJob, mirror, person, photo, queued, setStatus, stateOf, type Bench } from './support.js';

/**
 * Behaviour the storage pool already has, pinned end to end against fake
 * stores: the monthly sync walk copies at half the member's rate (one more
 * rate token per copy), an account restored after a mirror was turned on
 * during its deletion reaches that mirror through its re-copy, and a member
 * whose `dirty_at` outlived its repair set (an enqueue that failed, or a set
 * drained or lost) gets a full sync walk from the tick.
 */

describe.skipIf(!hasDatabase || !hasRedis)('storage pins (PostgreSQL, Valkey, fake stores)', () => {
  let b: Bench;

  beforeAll(async () => {
    b = await bench();
    expect(await b.pool.startPrimary()).toBe('ready');
  }, 120_000);

  beforeEach(async () => {
    await drainQueues(b);
  });

  afterAll(async () => {
    await b?.close();
  });

  const onMirror = (store: { has(bucket: string, key: string): boolean }, memberId: number, photoId: string) =>
    [320, 640, 1080].filter((size) => store.has(`med${memberId}`, photoVariantKey(photoId, 1, size as 320)));

  /** Runs a walk run by run (each run's successor is the job it queued) until it ends or waits. */
  async function walk(memberId: number, mode: StorageWalkData['mode'], reason: StorageWalkData['reason']): Promise<WalkResult[]> {
    const walkId = newStorageWalkId();
    let data: Record<string, unknown> = { memberId, walkId, mode, reason, run: 0 };
    const results: WalkResult[] = [];
    for (let i = 0; i < 20; i += 1) {
      let result: WalkResult;
      try {
        result = await walkJob(fakeJob('walk', data), b.context);
      } catch (error) {
        if (error instanceof DelayedError) return results;
        throw error;
      }
      results.push(result);
      if (result.outcome !== 'ran' || result.done) return results;
      const run = Number(data['run']) + 1;
      const next = (await queued(b, 'storage')).find((j) => j.id === storageJobIds.walk(memberId, walkId, run));
      if (!next || next.delayMs > 60_000) return results;
      data = next.data;
    }
    return results;
  }

  /** The rate tokens taken for one member while `work` runs (every caller: the driver's calls and the walk's own). */
  async function tokensFor(memberId: number, work: () => Promise<unknown>): Promise<number> {
    const rate = b.pool.lanes.rate;
    const take = rate.take.bind(rate);
    let taken = 0;
    rate.take = async (...args: Parameters<typeof take>) => {
      if (args[0] === memberId) taken += 1;
      return take(...args);
    };
    try {
      await work();
    } finally {
      rate.take = take;
    }
    return taken;
  }

  it('copies at half the member\'s rate in the monthly sync walk: one more rate token per copy than another sync walk of the same photos', async () => {
    const user = await person(b);
    const photos = [await photo(b, user), await photo(b, user), await photo(b, user)];
    const other = await mirror(b);
    const monthly = await mirror(b);
    await applied(b);

    let plain: WalkResult[] = [];
    const plainTokens = await tokensFor(other.id, async () => {
      plain = await walk(other.id, 'sync', 'resync');
    });
    let slow: WalkResult[] = [];
    const slowTokens = await tokensFor(monthly.id, async () => {
      slow = await walk(monthly.id, 'sync', 'monthly');
    });
    const copiedIn = (results: WalkResult[]) => results.reduce((sum, r) => sum + (r.outcome === 'ran' ? r.copied : 0), 0);
    expect(slow.at(-1)).toMatchObject({ outcome: 'ran', done: true, failed: 0 });
    expect(plain.at(-1)).toMatchObject({ outcome: 'ran', done: true, failed: 0 });
    expect(copiedIn(slow)).toBe(photos.length);
    expect(copiedIn(plain)).toBe(photos.length);
    for (const p of photos) {
      expect(onMirror(monthly.store, monthly.id, p)).toEqual([320, 640, 1080]);
      expect(onMirror(other.store, other.id, p)).toEqual([320, 640, 1080]);
    }
    expect(slowTokens - plainTokens).toBe(photos.length);
  }, 60_000);

  it('copies an account restored after a mirror was turned on during its deletion to that mirror, through its re-copy', async () => {
    const user = await person(b);
    const p = await photo(b, user);
    // In deletion (not served): a mirror turned on meanwhile owes nothing of it, and its sync walk copies nothing of it.
    await setStatus(b, user, 7);
    const m = await mirror(b);
    await applied(b);
    expect((await walk(m.id, 'sync', 'resync')).at(-1)).toMatchObject({ outcome: 'ran', done: true });
    expect(onMirror(m.store, m.id, p)).toEqual([]);

    // Restored: a re-copy request, whose copies go to every mirror on, this one included.
    await setStatus(b, user, 3);
    await b.db.admin.query(`UPDATE storage_recopy SET not_before = now() - interval '1 second' WHERE user_id = $1`, [user]);
    expect(await recopyJob(fakeJob('recopy', {}), b.context)).toMatchObject({ outcome: 'done', accounts: 1 });
    const copies = (await queued(b, 'storage')).filter((j) => j.name === 'copy' && j.data['photoId'] === p);
    expect(copies.map((j) => j.data['memberId'])).toContain(m.id);
    expect((await copy(b, m.id, p)).outcome).toBe('copied');
    expect(onMirror(m.store, m.id, p)).toEqual([320, 640, 1080]);
    expect((await b.db.admin.query(`SELECT 1 FROM storage_recopy WHERE user_id = $1`, [user])).rowCount).toBe(0);
  }, 60_000);

  it('starts a full sync walk from the tick for a member whose dirty_at outlived its repair set, and that walk ends the need', async () => {
    const m = await mirror(b);
    await applied(b);
    expect((await walk(m.id, 'sync', 'resync')).at(-1)).toMatchObject({ outcome: 'ran', done: true });
    expect(await stateOf(b, m.id)).toMatchObject({ walk_needed_at: null, dirty_at: null });
    // Copies owed to the repair set that never reached it (or a set drained or lost): dirty_at says so, the set is empty.
    await b.db.admin.query(`UPDATE storage_member_state SET dirty_at = now() - interval '1 minute', dirty_reason = 1 WHERE member_id = $1`, [m.id]);
    expect(await b.pool.lanes.repair.size(m.id)).toBe(0);
    await b.redis.del(b.keys.jobLease('storage-tick'), b.keys.storageWalkLease(m.id));

    expect(await tickJob(b.context)).toMatchObject({ outcome: 'ticked' });
    const walks = (await queued(b, 'storage')).filter((j) => j.name === 'walk' && j.data['memberId'] === m.id);
    expect(walks.map((j) => [j.data['mode'], j.data['reason']])).toEqual([['sync', 'tick']]);
    expect(await stateOf(b, m.id)).toMatchObject({ walk_reason: 3 });
    expect((await stateOf(b, m.id))['walk_needed_at']).not.toBeNull();

    // The walk the tick started runs to its end and the member needs none any more.
    const user = await person(b);
    const p = await photo(b, user);
    let data: Record<string, unknown> = walks[0]!.data;
    for (let i = 0; i < 20; i += 1) {
      const result = await walkJob(fakeJob('walk', data), b.context);
      if (result.outcome !== 'ran' || result.done) break;
      const next = (await queued(b, 'storage')).find((j) => j.id === storageJobIds.walk(m.id, String(data['walkId']), Number(data['run']) + 1));
      if (!next) break;
      data = next.data;
    }
    expect(onMirror(m.store, m.id, p)).toEqual([320, 640, 1080]);
    expect((await stateOf(b, m.id))['walk_needed_at']).toBeNull();
    await b.redis.del(b.keys.jobLease('storage-tick'));
  }, 60_000);
});
