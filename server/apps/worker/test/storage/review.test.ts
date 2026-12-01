import { deletePhoto, storageCheckRecorded } from '@app/db';
import { envMemberPlaces, newStorageWalkId, photoUploadKey, photoVariantKey, storageJobIds, storageMarkKey, utcDay, type StorageWalkData } from '@app/shared/server';
import { DelayedError, Queue } from 'bullmq';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { deleteJob } from '../../src/storage/deletes.js';
import { deleteWithProof } from '../../src/storage/members.js';
import { isoWeek } from '../../src/storage/common.js';
import { recopyJob } from '../../src/storage/recopy.js';
import { dailyJob, weeklyJob } from '../../src/storage/schedule.js';
import { walkJob, type WalkResult } from '../../src/storage/walk.js';
import { hasDatabase } from '../db.js';
import { hasRedis } from '../support.js';
import {
  applied,
  approve,
  bench,
  copy,
  deletes,
  drainQueues,
  due,
  fakeJob,
  hold,
  mirror,
  person,
  photo,
  queued,
  reject,
  release,
  setStatus,
  stateOf,
  targets,
  turnOff,
  type Bench,
} from './support.js';

/**
 * Regressions of the first review round (St1): deletes sent only after the
 * member's mark answered (D4.4), marks checked by every orphan and empty run,
 * walks that resume where they stopped and yield to a waiting delete chain,
 * the empty walk's last step finishing after an interruption, the ledger
 * across an approval during a ban, held claims, the schedulers' leases, the
 * re-copy delay, the deployment store's start under several processes, and
 * Valkey records dropped with their member.
 */

const DAY_MS = 86_400_000;

describe.skipIf(!hasDatabase || !hasRedis)('St1 review round 1 (PostgreSQL, Valkey, fake stores)', () => {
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
  async function walk(memberId: number, mode: StorageWalkData['mode'], options: { maxRuns?: number; reason?: StorageWalkData['reason']; walkId?: string; between?: (run: number) => Promise<void> } = {}) {
    const walkId = options.walkId ?? newStorageWalkId();
    let data: Record<string, unknown> = { memberId, walkId, mode, reason: options.reason ?? 'tick', run: 0 };
    const results: WalkResult[] = [];
    for (let i = 0; i < (options.maxRuns ?? 20); i += 1) {
      const job = fakeJob('walk', data);
      let result: WalkResult;
      try {
        result = await walkJob(job, b.context);
      } catch (error) {
        if (error instanceof DelayedError) return { walkId, results, delayed: true, nextDelayMs: 0 };
        throw error;
      }
      results.push(result);
      if (result.outcome !== 'ran' || result.done) return { walkId, results, delayed: false, nextDelayMs: 0 };
      const run = Number(data['run']) + 1;
      const next = (await queued(b, 'storage')).find((j) => j.id === storageJobIds.walk(memberId, walkId, run));
      if (!next) throw new Error(`run ${run} was not queued`);
      if (next.delayMs > 60_000) return { walkId, results, delayed: false, nextDelayMs: next.delayMs };
      await options.between?.(run);
      data = next.data;
    }
    return { walkId, results, delayed: false, nextDelayMs: 0 };
  }

  async function emptying(memberId: number): Promise<void> {
    await b.db.admin.query(`UPDATE storage_members SET status = 3, copies_until = now() WHERE id = $1`, [memberId]);
    await b.db.admin.query(`UPDATE storage_pool SET rev = rev + 1 WHERE id = 1`);
    await b.pool.refresh(true);
  }

  // ─── D4.4: no DELETE before the member's own mark answered ──────────────

  it('a missing mark sends no DELETE: the delete chain and every walk delete prove nothing and call nothing (review r1 #8, #46)', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const p = await photo(b, user);
    await copy(b, m.id, p);
    await deletePhoto(b.pg, user, p, 0);
    const mark = storageMarkKey(b.pool.view()!.deploymentId, b.pool.view()!.members.get(m.id)!.mark!);
    await m.store.inner.deleteObject(`med${m.id}`, mark);
    const before = m.store.calls['delete'] ?? 0;
    const result = await deletes(b, m.id);
    expect(result).toMatchObject({ outcome: 'done', proven: 0 });
    expect((m.store.calls['delete'] ?? 0) - before).toBe(0);
    expect(onMirror(m.store, m.id, p)).toEqual([320, 640, 1080]);
    expect(await targets(b, p)).toContain(m.id);
    // The walks' own deletes: nothing sent either, and the breaker heard it.
    await b.pool.lanes.breaker.close(m.id);
    const proof = await deleteWithProof(b.pool, b.pool.view()!, b.pool.view()!.members.get(m.id)!, 'media', [photoVariantKey(p, 1, 320)]);
    expect(proof).toMatchObject({ attempted: 0, markLost: true });
    expect(proof.proven.size).toBe(0);
    expect((m.store.calls['delete'] ?? 0) - before).toBe(0);
    expect((await b.pool.lanes.breaker.read(m.id)).state).toBe('open');
    await b.pool.lanes.breaker.close(m.id);
  });

  it('an orphan walk stops at a foreign or other member\'s mark before deleting anything (review r1 #47)', async () => {
    const m = await mirror(b);
    const orphan = (BigInt(b.ids.nextId()) - (BigInt(3 * DAY_MS) << 22n)).toString();
    await m.store.inner.putObject(`med${m.id}`, photoVariantKey(orphan, 1, 320), Buffer.from('x'), { contentType: 'image/webp' });
    await b.redis.hset(b.keys.storageOrphans(m.id), orphan, String(Date.now() - 8 * DAY_MS));
    // Another deployment's mark appears in the bucket.
    await m.store.inner.putObject(`med${m.id}`, storageMarkKey('c'.repeat(32), 'd'.repeat(32)), Buffer.from('{"v":1}'), { contentType: 'application/json' });
    const before = m.store.calls['delete'] ?? 0;
    const run = await walk(m.id, 'orphans');
    expect(run.results.at(-1) ?? null).toMatchObject({ outcome: 'ran', done: false, deleted: 0 });
    expect((m.store.calls['delete'] ?? 0) - before).toBe(0);
    expect(m.store.has(`med${m.id}`, photoVariantKey(orphan, 1, 320))).toBe(true);
    expect((await stateOf(b, m.id))['walk']).toMatchObject({ error: 'foreign_deployment' });
    expect(JSON.stringify((await stateOf(b, m.id))['notice'])).toContain('location_conflict');
    await m.store.inner.deleteObject(`med${m.id}`, storageMarkKey('c'.repeat(32), 'd'.repeat(32)));
    await b.pool.lanes.breaker.close(m.id);
  });

  it('another member\'s mark appearing in the middle of an empty walk stops it at its next run (review r1 #47)', async () => {
    const m = await mirror(b);
    const user = await person(b);
    // Enough copies for more than one run of 20 pages would take long; a continuation run is forced instead.
    const photos = [await photo(b, user), await photo(b, user)];
    for (const p of photos) await copy(b, m.id, p);
    await emptying(m.id);
    const deployment = b.pool.view()!.deploymentId;
    const stranger = storageMarkKey(deployment, 'e'.repeat(32));
    const run = await walk(m.id, 'empty', {
      maxRuns: 3,
      between: async () => {
        await m.store.inner.putObject(`med${m.id}`, stranger, Buffer.from('{"v":1}'), { contentType: 'application/json' });
      },
    });
    // The first run's pass deleted (a second pass follows); the next run found the stranger's mark and stopped.
    expect(run.results.length).toBeGreaterThanOrEqual(1);
    const { rows } = await b.db.admin.query<{ status: number }>(`SELECT status FROM storage_members WHERE id = $1`, [m.id]);
    expect(rows[0]!.status).toBe(3);
    expect((await stateOf(b, m.id))['walk']).toMatchObject({ error: 'location_taken' });
    await m.store.inner.deleteObject(`med${m.id}`, stranger);
    await b.pool.lanes.breaker.close(m.id);
  });

  it('a member holding one of the deployment store\'s places is never emptied: its walk stops before any delete (review r1 #48)', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const p = await photo(b, user);
    await copy(b, m.id, p);
    // The deployment's S3_* moved onto this member's media bucket (the API refuses such a member at create and at turn-on).
    const media = envMemberPlaces(b.context.config.storage!).find((place) => place.role === 'media')!;
    await b.db.admin.query(`UPDATE storage_places SET member_id = $1 WHERE place = $2`, [m.id, media.hash]);
    await emptying(m.id);
    expect(b.pool.holdsPrimaryPlace(m.id)).toBe(true);
    const before = m.store.calls['delete'] ?? 0;
    const run = await walk(m.id, 'empty', { maxRuns: 1 });
    expect(run.results[0]).toMatchObject({ outcome: 'ran', done: false });
    expect((m.store.calls['delete'] ?? 0) - before).toBe(0);
    expect(onMirror(m.store, m.id, p)).toEqual([320, 640, 1080]);
    expect((await stateOf(b, m.id))['walk']).toMatchObject({ error: 'location_conflict' });
    const { rows } = await b.db.admin.query<{ status: number }>(`SELECT status FROM storage_members WHERE id = $1`, [m.id]);
    expect(rows[0]!.status).toBe(3);
    await b.db.admin.query(`UPDATE storage_places SET member_id = 0 WHERE place = $1`, [media.hash]);
    await b.db.admin.query(`UPDATE storage_members SET status = 1 WHERE id = $1`, [m.id]);
    await b.db.admin.query(`UPDATE storage_pool SET rev = rev + 1 WHERE id = 1`);
    await b.pool.refresh(true);
  });

  // ─── walks ──────────────────────────────────────────────────────────────

  it('a sync walk cut short inside a page resumes there: every key is copied and readiness is recorded once, at the end (review r1 #7)', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const photos: string[] = [];
    for (let i = 0; i < 6; i += 1) photos.push(await photo(b, user));
    await applied(b);
    const walkId = newStorageWalkId();
    // Copies are slow, and a delete chain starts waiting while the first page is being copied: the run stops early.
    m.store.delayMs = 100;
    const waitKey = b.keys.storageDeleteWaiting(m.id);
    const flag = setTimeout(() => void b.redis.set(waitKey, '1', 'PX', 60_000), 500);
    const first = await walkJob(fakeJob('walk', { memberId: m.id, walkId, mode: 'sync', reason: 'turn_on', run: 0 }), b.context);
    clearTimeout(flag);
    await b.redis.del(waitKey);
    m.store.delayMs = 0;
    expect(first).toMatchObject({ outcome: 'ran', done: false });
    // The primary also lists the photos of the tests before this one: counted by key, the first run copied some, not all.
    const copiedFirst = m.store.keys(`med${m.id}`, 'p/').length;
    expect(copiedFirst).toBeGreaterThan(0);
    expect(copiedFirst).toBeLessThan(b.primary.keys('media', 'p/').length);
    expect((await stateOf(b, m.id))['synced_at']).toBeNull();
    const next = (await queued(b, 'storage')).find((j) => j.id === storageJobIds.walk(m.id, walkId, 1));
    expect(next).toBeDefined();
    const second = await walkJob(fakeJob('walk', next!.data), b.context);
    expect(second).toMatchObject({ outcome: 'ran', done: true });
    for (const p of photos) expect(onMirror(m.store, m.id, p)).toEqual([320, 640, 1080]);
    expect((await stateOf(b, m.id))['synced_at']).not.toBeNull();
  }, 30_000);

  it('a delete wake during a running sync walk gets a permit and proves its targets within one walk run (review r1 #11, #17)', async () => {
    const m = await mirror(b, { concurrency: 1 });
    const user = await person(b);
    const gone = await photo(b, user);
    await copy(b, m.id, gone);
    await deletePhoto(b.pg, user, gone, 0);
    await due(b, m.id);
    // A sync walk of this member holds its only permit for a slow run.
    m.store.delayMs = 150;
    for (let i = 0; i < 4; i += 1) await photo(b, user);
    await applied(b);
    const walkRun = walkJob(fakeJob('walk', { memberId: m.id, walkId: newStorageWalkId(), mode: 'sync', reason: 'turn_on', run: 0 }), b.context);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const chain = await deleteJob(fakeJob('delete', { memberId: m.id }), b.context);
    m.store.delayMs = 0;
    await walkRun;
    expect(chain).toMatchObject({ outcome: 'done', proven: 1 });
    expect(await targets(b, gone)).not.toContain(m.id);
  }, 30_000);

  it('a delete batch never runs more requests at once than the permits it holds, and leaves one free (review r1 #26)', async () => {
    const m = await mirror(b, { concurrency: 2 });
    const owned: [string, string][] = [];
    for (let i = 0; i < 8; i += 1) {
      const user = i % 4 === 0 ? await person(b) : owned[owned.length - 1]![0];
      const p = await photo(b, user);
      await copy(b, m.id, p);
      owned.push([user, p]);
    }
    for (const [user, p] of owned) await deletePhoto(b.pg, user, p, 0);
    m.store.delayMs = 20;
    m.store.peakActive = 0;
    try {
      expect(await deletes(b, m.id)).toMatchObject({ outcome: 'done', proven: 8 });
    } finally {
      m.store.delayMs = 0;
    }
    // Concurrency 2: the chain's one permit, the other left for a Test or a copy.
    expect(m.store.peakActive).toBe(1);
  }, 30_000);

  it('finishes an empty walk interrupted after its marks were deleted: the next run removes the member (review r1 #12)', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const p = await photo(b, user);
    await copy(b, m.id, p);
    await emptying(m.id);
    // The removal is refused once (the database went away right after the marks were deleted).
    const pg = b.pool.pg as unknown as { query: (...args: unknown[]) => Promise<unknown> };
    const original = pg.query.bind(pg);
    let refused = 0;
    pg.query = async (...args: unknown[]) => {
      const text = typeof args[0] === 'string' ? args[0] : String((args[0] as { text?: string }).text ?? '');
      if (refused === 0 && text.includes('UPDATE storage_members SET status = 4')) {
        refused += 1;
        throw new Error('connection lost');
      }
      return original(...args);
    };
    let first;
    try {
      first = await walk(m.id, 'empty');
    } finally {
      pg.query = original;
    }
    expect(refused).toBe(1);
    expect(first.nextDelayMs).toBeGreaterThan(0);
    // Its marks are gone already.
    expect(m.store.keys(`med${m.id}`, 'st-id/')).toEqual([]);
    const next = (await queued(b, 'storage'))
      .filter((j) => j.name === 'walk' && j.data['walkId'] === first.walkId)
      .sort((x, y) => Number(y.data['run']) - Number(x.data['run']))[0];
    expect(next?.data['carry']).toMatchObject({ finishing: true });
    // The breaker heard nothing it should not; the next run finishes without the marks.
    const done = await walkJob(fakeJob('walk', next!.data), b.context);
    expect(done).toMatchObject({ outcome: 'ran', done: true });
    const { rows } = await b.db.admin.query<{ status: number }>(`SELECT status FROM storage_members WHERE id = $1`, [m.id]);
    expect(rows[0]!.status).toBe(4);
    // Its Valkey records went with it (review r1 #28).
    expect(await b.redis.exists(b.keys.storageRepair(m.id), b.keys.storageHealth(m.id), b.keys.storageBreaker(m.id), b.keys.storageOrphans(m.id))).toBe(0);
  });

  it('a scheduled walk waits for the member\'s running walk instead of taking it over; an owner\'s walk takes over (review r1 #18, #52)', async () => {
    const m = await mirror(b);
    await b.redis.set(b.keys.storageWalkLease(m.id), 'orphan-walk', 'PX', 60_000);
    const monthly = await walk(m.id, 'sync', { reason: 'monthly' });
    expect(monthly.delayed).toBe(true);
    expect(await b.redis.get(b.keys.storageWalkLease(m.id))).toBe('orphan-walk');
    await applied(b);
    const resync = await walk(m.id, 'sync', { reason: 'resync' });
    expect(resync.results.at(-1)).toMatchObject({ outcome: 'ran', done: true });
    await b.redis.del(b.keys.storageWalkLease(m.id));
  });

  // ─── the ledger ─────────────────────────────────────────────────────────

  it('an approval during a ban keeps the ban\'s kind-2 targets, and the copy is deleted (review r1 #6)', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const p = await photo(b, user);
    await copy(b, m.id, p);
    await setStatus(b, user, 6);
    expect(await targets(b, p)).toContain(m.id);
    await reject(b, p);
    await approve(b, p);
    // Still banned: still owed off the mirror.
    expect(await targets(b, p)).toContain(m.id);
    expect(await deletes(b, m.id)).toMatchObject({ outcome: 'done', proven: 1 });
    expect(onMirror(m.store, m.id, p)).toEqual([]);
  });

  it('a claim of held kind-1 targets only does not end the chain: a normal target behind 200 held ones is proven in the same run (review r1 #21)', async () => {
    const m = await mirror(b);
    const heldUser = await person(b);
    await hold(b, heldUser);
    // One at a time (a person has six places): each deleted at once, its kind-1 head held.
    for (let i = 0; i < 201; i += 1) await deletePhoto(b.pg, heldUser, await photo(b, heldUser, { variants: false }), 0);
    await due(b, m.id);
    // The normal target is due last.
    const user = await person(b);
    const p = await photo(b, user);
    await copy(b, m.id, p);
    await deletePhoto(b.pg, user, p, 0);
    await b.db.admin.query(`UPDATE storage_delete_targets SET not_before = now() - interval '1 millisecond' WHERE member_id = $1 AND photo_id = $2`, [m.id, p]);
    const result = await deleteJob(fakeJob('delete', { memberId: m.id }), b.context);
    expect(result).toMatchObject({ outcome: 'done', proven: 1 });
    expect((result as { deferred: number }).deferred).toBeGreaterThanOrEqual(201);
    expect(await targets(b, p)).not.toContain(m.id);
  }, 60_000);

  it('queues a lift\'s re-copies past a kind-2 batch that may be in flight (review r1 #13, #22)', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const p = await photo(b, user);
    await copy(b, m.id, p);
    await setStatus(b, user, 5);
    await setStatus(b, user, 3);
    await b.db.admin.query(`UPDATE storage_recopy SET not_before = now() - interval '1 second'`);
    expect(await recopyJob(fakeJob('recopy', {}), b.context)).toMatchObject({ outcome: 'done', accounts: 1 });
    const copies = (await queued(b, 'storage')).filter((j) => j.name === 'copy' && j.data['photoId'] === p);
    expect(copies.map((j) => j.data['memberId'])).toContain(m.id);
    for (const job of copies) expect(job.delayMs).toBeGreaterThanOrEqual(6 * 60_000);
  });

  it('a failed addBulk of a lift\'s re-copies leaves the requests to come back after their lease (review r1 #50)', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const p = await photo(b, user);
    await copy(b, m.id, p);
    await setStatus(b, user, 6);
    await setStatus(b, user, 3);
    await b.db.admin.query(`UPDATE storage_recopy SET not_before = now() - interval '1 second' WHERE user_id = $1`, [user]);
    const original = Queue.prototype.addBulk;
    Queue.prototype.addBulk = async function refused() {
      throw new Error('valkey down');
    } as typeof original;
    try {
      await expect(recopyJob(fakeJob('recopy', {}), b.context)).rejects.toThrow('valkey down');
    } finally {
      Queue.prototype.addBulk = original;
    }
    // Leased, not lost: nothing is due for the lease's 5 minutes, then the request comes back.
    const leased = await b.db.admin.query<{ later: boolean }>(`SELECT not_before > now() AS later FROM storage_recopy WHERE user_id = $1`, [user]);
    expect(leased.rows).toEqual([{ later: true }]);
    expect(await recopyJob(fakeJob('recopy', {}), b.context)).toMatchObject({ accounts: 0 });
    await b.db.admin.query(`UPDATE storage_recopy SET not_before = now() - interval '1 second' WHERE user_id = $1`, [user]);
    expect(await recopyJob(fakeJob('recopy', {}), b.context)).toMatchObject({ outcome: 'done', accounts: 1 });
    expect((await queued(b, 'storage')).some((j) => j.name === 'copy' && j.data['photoId'] === p && j.data['memberId'] === m.id)).toBe(true);
    expect((await b.db.admin.query(`SELECT 1 FROM storage_recopy WHERE user_id = $1`, [user])).rowCount).toBe(0);
  });

  it('a held person\'s deleted photo survives the Sunday orphan walk on the mirror (review r1 #50)', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const holdId = await hold(b, user);
    const p = await photo(b, user);
    await copy(b, m.id, p);
    await deletePhoto(b.pg, user, p, 0);
    const first = await walk(m.id, 'orphans', { reason: 'tick' });
    expect(first.results.at(-1)).toMatchObject({ outcome: 'ran', done: true });
    // The sighting a week old: a second walk still keeps it while the primary holds it.
    const sightings = await b.redis.hgetall(b.keys.storageOrphans(m.id));
    for (const id of Object.keys(sightings)) await b.redis.hset(b.keys.storageOrphans(m.id), id, String(Date.now() - 8 * DAY_MS));
    const second = await walk(m.id, 'orphans', { reason: 'tick' });
    expect(second.results.at(-1)).toMatchObject({ outcome: 'ran', done: true });
    expect(onMirror(m.store, m.id, p)).toEqual([320, 640, 1080]);
    await release(b, holdId);
  });

  it('a sync walk never deletes: a stray copy on the mirror stays, and no DELETE is sent (review r1 #50)', async () => {
    const m = await mirror(b);
    const stray = photoVariantKey('210000000000000001', 1, 320);
    await m.store.inner.putObject(`med${m.id}`, stray, Buffer.from('stray'), { contentType: 'image/webp' });
    const before = m.store.calls['delete'] ?? 0;
    await applied(b);
    const run = await walk(m.id, 'sync', { reason: 'resync' });
    expect(run.results.at(-1)).toMatchObject({ outcome: 'ran', done: true });
    expect((m.store.calls['delete'] ?? 0) - before).toBe(0);
    expect(m.store.has(`med${m.id}`, stray)).toBe(true);
  });

  // ─── the schedulers ─────────────────────────────────────────────────────

  it('a daily run whose day leases are held already is a skipped run (leased: false), not a done one with nothing queued', async () => {
    const day = utcDay(Date.now());
    const leases = ['check', 'sweep'].map((part) => b.keys.jobLease(`storage-${part}-${day}`));
    const held = await Promise.all(leases.map((key) => b.redis.set(key, 'another-worker', 'PX', 60_000, 'NX')));
    try {
      // Only meaningful when this test holds both leases itself (no earlier run of the day in this file).
      expect(held).toEqual(['OK', 'OK']);
      expect(await dailyJob(fakeJob('daily', {}), b.context)).toEqual({ outcome: 'skipped', leased: false });
      expect(await dailyJob(fakeJob('daily', { part: 'check' }), b.context)).toEqual({ outcome: 'skipped', leased: false });
    } finally {
      await b.redis.del(...leases);
    }
  });

  it('a "Run now" of the weekly run never uses up the week\'s scheduled run, and a failing run gives its lease back (review r1 #25)', async () => {
    const weekLease = b.keys.jobLease(`storage-weekly-${isoWeek(Date.now())}`);
    await b.redis.del(weekLease);
    expect(await weeklyJob(fakeJob('weekly', {}), b.context)).toMatchObject({ outcome: 'queued' });
    expect(await b.redis.exists(weekLease)).toBe(0);
    // A second "Run now" the same day finds the day's lease held: a skipped run (the jobs page greys it), not a done one.
    expect(await weeklyJob(fakeJob('weekly', {}), b.context)).toEqual({ outcome: 'skipped', leased: false });
    // A scheduled run that fails after taking its lease gives it back (its retry runs).
    const view = b.pool.view()!;
    const broken = {
      ...view,
      members: {
        get: (id: number) => view.members.get(id),
        values: () => {
          throw new Error('broken view');
        },
      },
    };
    const context = { ...b.context, services: { ...b.context.services, storagePool: broken } } as unknown as typeof b.context;
    const scheduled = Object.assign(fakeJob('weekly', {}), { repeatJobKey: 'weekly' });
    await expect(weeklyJob(scheduled, context)).rejects.toThrow('broken view');
    expect(await b.redis.exists(weekLease)).toBe(0);
  });

  // ─── the deployment store's start ───────────────────────────────────────

  it('two processes starting at once record one mark (review r1 #23)', async () => {
    await b.db.admin.query(`UPDATE storage_member_state SET mark = NULL, places_hash = NULL WHERE member_id = 0`);
    for (const key of b.primary.keys('media', 'st-id/')) await b.primary.inner.deleteObject('media', key);
    for (const key of b.primary.keys('uploads', 'st-id/')) await b.primary.inner.deleteObject('uploads', key);
    await b.pool.refresh(true);
    const [one, two] = await Promise.all([b.pool.startPrimary(), b.pool.startPrimary()]);
    expect([one, two].filter((r) => r === 'ready')).toHaveLength(1);
    expect(b.primary.keys('media', 'st-id/')).toHaveLength(1);
    expect(b.primary.keys('uploads', 'st-id/')).toHaveLength(1);
    const { rows } = await b.db.admin.query<{ mark: string }>(`SELECT mark FROM storage_member_state WHERE member_id = 0`);
    expect(b.primary.keys('media', 'st-id/')[0]).toContain(rows[0]!.mark);
    expect(await b.pool.startPrimary()).toBe('ready');
  });

  // ─── the photo pipeline and holds ───────────────────────────────────────

  it('a photo deleted before processing under a hold keeps its upload until the release; then the ledger removes it (review r1 #14)', async () => {
    const { processPhotoJob } = await import('../../src/queues/photo.js');
    const user = await person(b);
    const holdId = await hold(b, user);
    const p = await photo(b, user, { variants: false, status: 1 });
    await deletePhoto(b.pg, user, p, 0);
    expect(await targets(b, p)).toContain(0);
    const job = fakeJob('process', { photoId: p, waits: 9 });
    expect(await processPhotoJob(job as never, b.context)).toMatchObject({ outcome: 'skipped', reason: 'no_row' });
    expect(b.primary.has('uploads', photoUploadKey(p))).toBe(true);
    // Held: the primary's kind-1 target waits.
    await deletes(b, 0);
    expect(b.primary.has('uploads', photoUploadKey(p))).toBe(true);
    await release(b, holdId);
    expect(await deletes(b, 0)).toMatchObject({ outcome: 'done' });
    expect(b.primary.has('uploads', photoUploadKey(p))).toBe(false);
    expect(await targets(b, p)).not.toContain(0);
  });

  // ─── the pool's view ────────────────────────────────────────────────────

  it('a failed read of the pool is tried again at the next check, without another move (review r1 #16)', async () => {
    const pg = b.pool.pg as unknown as { query: (...args: unknown[]) => Promise<unknown> };
    const original = pg.query.bind(pg);
    let failed = 0;
    pg.query = async (...args: unknown[]) => {
      const text = typeof args[0] === 'string' ? args[0] : String((args[0] as { text?: string }).text ?? '');
      if (failed === 0 && text.includes('FROM storage_pool')) {
        failed += 1;
        throw new Error('pool exhausted');
      }
      return original(...args);
    };
    try {
      expect(await b.pool.reload(true)).toBe(false);
    } finally {
      pg.query = original;
    }
    expect(await b.pool.reload(true)).toBe(true);
  });

  // ─── the held check ─────────────────────────────────────────────────────

  it('a check record merges into the last one: a run without the held check keeps the last heldCheckedAt (review r1 #20)', async () => {
    await storageCheckRecorded(b.pg, { memberId: 0, lastCheck: { at: 1, heldCheckedAt: 12_345 } });
    await storageCheckRecorded(b.pg, { memberId: 0, lastCheck: { at: 2, sampled: 3 } });
    expect((await stateOf(b, 0))['last_check']).toMatchObject({ at: 2, sampled: 3, heldCheckedAt: 12_345 });
  });

  // ─── Valkey records ─────────────────────────────────────────────────────

  it('a member turned off loses its repair set (review r1 #28)', async () => {
    const m = await mirror(b);
    await b.pool.lanes.toRepair(m.id, [{ photoId: '210000000000000000', blobVer: 1 }]);
    const { forgetStorageMember } = await import('@app/shared/server');
    await turnOff(b, m.id);
    await forgetStorageMember(b.redis, b.keys, m.id, 'off');
    expect(await b.pool.lanes.repair.size(m.id)).toBe(0);
  });
});
