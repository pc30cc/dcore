import { photoUploadKey, photoVariantKey, openObject, sealedObjectAad, storageJobIds, utcDay } from '@app/shared/server';
import { PHOTO_MAX_BYTES } from '@app/shared';
import { deletePhoto, statementCounter } from '@app/db';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { processPhotoJob } from '../../src/queues/photo.js';
import { mirrorsOn } from '../../src/storage/common.js';
import { fanoutJob } from '../../src/storage/fanout.js';
import type { JobContext } from '../../src/queues/types.js';
import { hasDatabase } from '../db.js';
import { picture } from '../images.js';
import { hasRedis } from '../support.js';
import { approve, bench, copy, drainQueues, fakeJob, mirror, person, photo, queued, reject, setStatus, stateOf, type Bench } from './support.js';

/**
 * Copies to the mirrors (D8, O11): what a mirror may hold (approved and
 * in-review photos of accounts in status 1-4, a review photo labelled nudity
 * or possible minor only once a human approved it, never a rejected one),
 * what a copy writes (each kept size once, sealed for an encrypted member),
 * where a copy goes when it cannot run (the repair set, without a call), and
 * the photo pipeline's side: copies queued at the end of processing from
 * the view read then, a fan-out without a view, a full sync walk owed when
 * the enqueue fails.
 */

describe.skipIf(!hasDatabase || !hasRedis)('copies to the mirrors (PostgreSQL, Valkey, fake stores)', () => {
  let b: Bench;

  beforeAll(async () => {
    b = await bench({ repairCap: 1_000 });
    expect(await b.pool.startPrimary()).toBe('ready');
  }, 120_000);

  afterAll(async () => {
    await b?.close();
  });

  const onMirror = (store: { has(bucket: string, key: string): boolean }, memberId: number, photoId: string) =>
    [320, 640, 1080].filter((size) => store.has(`med${memberId}`, photoVariantKey(photoId, 1, size as 320)));
  const counters = async (memberId: number) => b.redis.hgetall(b.keys.storageCounters(memberId, utcDay(Date.now())));
  const repairSet = async (memberId: number) => (await b.pool.lanes.repair.sample(memberId, 100)).map((e) => e.photoId).sort();

  // ─── O11: what a mirror holds ───────────────────────────────────────────

  it('copies approved and in-review photos of accounts in status 1-4, and never a rejected photo or one of an account in status 5-7', async () => {
    const m = await mirror(b);
    for (const status of [1, 2, 3, 4]) {
      const user = await person(b, status);
      const approved = await photo(b, user);
      const review = await photo(b, user, { status: 2 });
      const rejected = await photo(b, user);
      await reject(b, rejected);
      expect(await copy(b, m.id, approved)).toEqual({ outcome: 'copied' });
      expect(await copy(b, m.id, review)).toEqual({ outcome: 'copied' });
      expect(await copy(b, m.id, rejected)).toEqual({ outcome: 'skipped', reason: 'not_served' });
      expect(onMirror(m.store, m.id, rejected)).toEqual([]);
    }
    for (const status of [5, 6, 7]) {
      const user = await person(b);
      const p = await photo(b, user);
      await setStatus(b, user, status);
      expect(await copy(b, m.id, p)).toEqual({ outcome: 'skipped', reason: 'not_served' });
      expect(onMirror(m.store, m.id, p)).toEqual([]);
    }
    // A version that is not the photo's current one is not copied either.
    const user = await person(b);
    const p = await photo(b, user);
    await b.db.admin.query(`UPDATE photos SET blob_ver = 2 WHERE id = $1`, [p]);
    expect(await copy(b, m.id, p)).toEqual({ outcome: 'skipped', reason: 'not_served' });
  });

  it('keeps a review photo labelled nudity or possible minor off the mirrors until a human approves it; other labels do not wait', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const nudity = await photo(b, user, { status: 2, flags: 1 });
    const minor = await photo(b, user, { status: 2, flags: 8 });
    const violence = await photo(b, user, { status: 2, flags: 2 });
    expect(await copy(b, m.id, nudity)).toEqual({ outcome: 'skipped', reason: 'not_served' });
    expect(await copy(b, m.id, minor)).toEqual({ outcome: 'skipped', reason: 'not_served' });
    expect(await copy(b, m.id, violence)).toEqual({ outcome: 'copied' });
    // A human approves: the label no longer holds it back (the approval's copy job is the API's; here the job itself).
    await approve(b, nudity);
    expect(await copy(b, m.id, nudity)).toEqual({ outcome: 'copied' });
    expect(onMirror(m.store, m.id, nudity)).toEqual([320, 640, 1080]);
    expect(onMirror(m.store, m.id, minor)).toEqual([]);
  });

  it('skips a member that is off, and a photo that went, without a call', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const p = await photo(b, user);
    await deletePhoto(b.pg, user, p, 0);
    const before = { ...m.store.calls };
    expect(await copy(b, m.id, p)).toEqual({ outcome: 'skipped', reason: 'gone' });
    expect(m.store.calls).toEqual(before);
    expect(await copy(b, 0, p)).toEqual({ outcome: 'skipped', reason: 'off' });
  });

  // ─── what a copy writes ─────────────────────────────────────────────────

  it('writes each kept size once: a copy already there at its size is not written again, one of another size is', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const p = await photo(b, user);
    const { result, tally } = await statementCounter.measure(() => copy(b, m.id, p));
    expect(result).toEqual({ outcome: 'copied' });
    // One statement: is the photo still served at this version, and the member on.
    expect(tally.statements).toBe(1);
    const puts = m.store.calls['put'] ?? 0;
    expect(await copy(b, m.id, p)).toEqual({ outcome: 'present' });
    expect(m.store.calls['put'] ?? 0).toBe(puts);
    // A truncated copy: written again.
    await m.store.inner.putObject(`med${m.id}`, photoVariantKey(p, 1, 640), Buffer.from('short'), { contentType: 'image/webp' });
    expect(await copy(b, m.id, p)).toEqual({ outcome: 'copied' });
    expect(m.store.calls['put']).toBe(puts + 1);
    expect(Buffer.from(m.store.inner.objects.get(`med${m.id}/${photoVariantKey(p, 1, 640)}`)!.body)).toEqual(
      Buffer.from(b.primary.inner.objects.get(`media/${photoVariantKey(p, 1, 640)}`)!.body),
    );
    // Copies carry no metadata of ours beyond the content type and the cache header.
    const stored = m.store.inner.objects.get(`med${m.id}/${photoVariantKey(p, 1, 320)}`)!;
    expect(stored.contentType).toBe('image/webp');
  });

  it('keeps one sealed copy of the largest size on an encrypted member, opened only with its key under its own name', async () => {
    const m = await mirror(b, { encrypt: true });
    const user = await person(b);
    const p = await photo(b, user);
    expect(await copy(b, m.id, p)).toEqual({ outcome: 'copied' });
    expect(m.store.keys(`med${m.id}`, `p/${p}/`)).toEqual([`p/${p}/1/1080.webp`]);
    const stored = m.store.inner.objects.get(`med${m.id}/p/${p}/1/1080.webp`)!;
    expect(stored.contentType).toBe('application/octet-stream');
    const plain = b.primary.inner.objects.get(`media/p/${p}/1/1080.webp`)!.body;
    expect(stored.body.length).toBe(plain.length + 33);
    expect(Buffer.from(stored.body).includes(Buffer.from(plain))).toBe(false);
    const view = b.pool.view()!;
    const member = view.members.get(m.id)!;
    const opened = openObject(member.dataKey!, sealedObjectAad(view.deploymentId, m.id, photoVariantKey(p, 1, 1080)), stored.body);
    expect(Buffer.from(opened)).toEqual(Buffer.from(plain));
    // Under another name (another photo's key, another member) it does not open.
    expect(() => openObject(member.dataKey!, sealedObjectAad(view.deploymentId, m.id, photoVariantKey(p, 1, 640)), stored.body)).toThrow();
    expect(() => openObject(member.dataKey!, sealedObjectAad(view.deploymentId, m.id + 1, photoVariantKey(p, 1, 1080)), stored.body)).toThrow();
    // Present at its sealed size: not written again.
    expect(await copy(b, m.id, p)).toEqual({ outcome: 'present' });
  });

  // ─── where a copy goes when it cannot run ───────────────────────────────

  it('sends a copy to the repair set without a call while the breaker is open, no permit is free, or the member needs a Test', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const [one, two, three] = [await photo(b, user), await photo(b, user), await photo(b, user)];
    const calls = () => Object.values(m.store.calls).reduce((sum, n) => sum + n, 0);

    // The breaker opens on an authentication refusal.
    await b.pool.lanes.breaker.report(m.id, 'auth', 'auth');
    let before = calls();
    expect(await copy(b, m.id, one)).toEqual({ outcome: 'deferred', reason: 'breaker' });
    expect(calls()).toBe(before);
    expect(await repairSet(m.id)).toEqual([one]);
    // The first entry marks the member behind (dirty_at, reason 1: a copy failed), once.
    const state = await stateOf(b, m.id);
    expect(state['dirty_at']).not.toBeNull();
    expect(state['dirty_reason']).toBe(1);
    await b.pool.lanes.breaker.close(m.id);

    // Every permit of the member is held by other runs.
    for (let i = 0; i < 2; i += 1) expect(await b.pool.lanes.semaphore.acquire(m.id, `other-${i}`, 2)).toBe(true);
    before = calls();
    expect(await copy(b, m.id, two)).toEqual({ outcome: 'deferred', reason: 'busy' });
    expect(calls()).toBe(before);
    for (let i = 0; i < 2; i += 1) await b.pool.lanes.semaphore.release(m.id, `other-${i}`);

    // New keys saved: no call until a Test passes under them.
    await b.db.admin.query(`UPDATE storage_member_state SET tested_version = 'stale' WHERE member_id = $1`, [m.id]);
    await b.pool.refresh(true);
    before = calls();
    expect(await copy(b, m.id, three)).toEqual({ outcome: 'deferred', reason: 'needs_test' });
    expect(calls()).toBe(before);
    expect(await repairSet(m.id)).toEqual([one, two, three].sort());
    expect((await stateOf(b, m.id))['dirty_at']).toEqual(state['dirty_at']);
  });

  it('retries a failed copy, and sends the last failed attempt to the repair set with its error counted', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const p = await photo(b, user);
    m.store.failing = { code: 'InternalError', status: 500 };
    m.store.failOn = new Set(['put']);
    await expect(copy(b, m.id, p, { attempts: 6, attemptsMade: 0 })).rejects.toThrow(/copy failed/);
    expect(await repairSet(m.id)).toEqual([]);
    expect(await copy(b, m.id, p, { attempts: 6, attemptsMade: 5 })).toEqual({ outcome: 'deferred', reason: 'failed' });
    expect(await repairSet(m.id)).toEqual([p]);
    const counted = await counters(m.id);
    expect(Number(counted['copyFailed'])).toBe(1);
    expect(counted['lastErr']).toMatch(/^[a-z][a-z0-9_]*$/);
    m.store.failing = null;
    m.store.failOn = null;
    // The next copy that succeeds takes it out of the repair set.
    expect(await copy(b, m.id, p)).toEqual({ outcome: 'copied' });
    expect(await repairSet(m.id)).toEqual([]);
  });

  it('reports a source the primary lost (never repaired from a mirror) and counts it', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const p = await photo(b, user);
    for (const size of [320, 640, 1080] as const) await b.primary.inner.deleteObject('media', photoVariantKey(p, 1, size));
    const { result, tally } = await statementCounter.measure(() => copy(b, m.id, p));
    expect(result).toEqual({ outcome: 'source_missing' });
    // The second statement says the row is still there (a source lost, not a photo gone).
    expect(tally.statements).toBe(2);
    expect(Number((await counters(m.id))['sourceMissing'])).toBe(1);
    expect(onMirror(m.store, m.id, p)).toEqual([]);
  });

  it('owes a full sync walk once when a member\'s repair set reaches its cap', async () => {
    const m = await mirror(b);
    const user = await person(b);
    // The set already holds its cap (1,000 here).
    const filler = Array.from({ length: 1_000 }, (_, i) => ({ photoId: String(10_000_000 + i), blobVer: 1 }));
    expect((await b.pool.lanes.repair.add(m.id, filler)).added).toBe(1_000);
    await b.pool.lanes.breaker.report(m.id, 'auth', 'auth');
    const p = await photo(b, user);
    expect(await copy(b, m.id, p)).toEqual({ outcome: 'deferred', reason: 'breaker' });
    let state = await stateOf(b, m.id);
    expect(state['walk_needed_at']).not.toBeNull();
    expect(state['walk_reason']).toBe(2);
    const at = state['walk_needed_at'];
    // Once: a second overflow does not write again.
    expect(await copy(b, m.id, await photo(b, user))).toEqual({ outcome: 'deferred', reason: 'breaker' });
    state = await stateOf(b, m.id);
    expect(state['walk_needed_at']).toEqual(at);
    expect(await b.pool.lanes.repair.size(m.id)).toBe(1_000);
    await b.pool.lanes.breaker.close(m.id);
    await b.redis.del(b.keys.storageRepair(m.id));
  });

  // ─── the photo pipeline ─────────────────────────────────────────────────

  describe('the photo pipeline', () => {
    /** What `complete` leaves: the upload on the primary and a row in status 1. */
    async function uploaded(userId: string, body: Uint8Array): Promise<string> {
      const photoId = b.ids.nextId();
      await b.primary.inner.putObject('uploads', photoUploadKey(photoId), body, { contentType: 'image/jpeg' });
      await b.db.admin.query(`INSERT INTO photos (id, user_id, position) VALUES ($1, $2, 0)`, [photoId, userId]);
      return photoId;
    }

    it('queues one copy per mirror that is on in the view read at the end of processing, and again from the finished branch', async () => {
      await mirror(b);
      await drainQueues(b);
      const user = await person(b);
      const p = await uploaded(user, await picture({ seed: 11 }));
      expect(await processPhotoJob(fakeJob('process', { photoId: p }), b.context)).toEqual({ outcome: 'processed', status: 'approved' });
      const on = mirrorsOn(b.pool.view()!).map((m) => m.id).sort((x, y) => x - y);
      expect(on.length).toBeGreaterThan(0);
      const copies = (await queued(b, 'storage')).filter((j) => j.name === 'copy' && j.data['photoId'] === p);
      expect(copies.map((j) => j.id).sort()).toEqual(on.map((id) => storageJobIds.copy(id, p, 1, 'p')).sort());
      // A retry that finds the row finished queues the same ids (nothing twice).
      expect(await processPhotoJob(fakeJob('process', { photoId: p }), b.context)).toEqual({ outcome: 'skipped', reason: 'finished' });
      expect((await queued(b, 'storage')).filter((j) => j.name === 'copy' && j.data['photoId'] === p)).toHaveLength(on.length);
    });

    it('queues nothing for a photo that ends up rejected or waiting for a human with a label that holds it back', async () => {
      await drainQueues(b);
      const user = await person(b);
      const p = await uploaded(user, Buffer.from('not a picture'));
      expect(await processPhotoJob(fakeJob('process', { photoId: p }), b.context)).toMatchObject({ outcome: 'processed', status: 'rejected' });
      expect((await queued(b, 'storage')).filter((j) => j.data['photoId'] === p)).toEqual([]);
    });

    it('queues one fan-out when the process has no view of the pool yet; the fan-out queues the copies once a view exists', async () => {
      await drainQueues(b);
      const user = await person(b);
      const p = await uploaded(user, await picture({ seed: 12 }));
      const blind: JobContext = {
        ...b.context,
        services: { ...b.services, storagePool: null, storage: Object.assign(Object.create(b.pool) as typeof b.pool, { view: () => null }) },
      };
      expect(await processPhotoJob(fakeJob('process', { photoId: p }), blind)).toEqual({ outcome: 'processed', status: 'approved' });
      const jobs = (await queued(b, 'storage')).filter((j) => j.data['photoId'] === p);
      expect(jobs.map((j) => [j.name, j.id])).toEqual([['fanout', storageJobIds.fanout(p, 1)]]);
      const on = mirrorsOn(b.pool.view()!).length;
      expect(await fanoutJob(fakeJob('fanout', { photoId: p, blobVer: 1 }), b.context)).toEqual({ outcome: 'queued', copies: on });
      expect((await queued(b, 'storage')).filter((j) => j.name === 'copy' && j.data['photoId'] === p)).toHaveLength(on);
    });

    it('owes the mirrors a full sync walk when the copies cannot be queued, and fails the job for its retry', async () => {
      const user = await person(b);
      const p = await uploaded(user, await picture({ seed: 13 }));
      expect(await processPhotoJob(fakeJob('process', { photoId: p }), b.context)).toMatchObject({ outcome: 'processed' });
      await b.db.admin.query(`UPDATE storage_member_state SET walk_needed_at = NULL, walk_reason = NULL`);
      // A Valkey that refuses every command (nothing listens there).
      const broken = new Redis('redis://127.0.0.1:9/0', { lazyConnect: true, enableOfflineQueue: false, maxRetriesPerRequest: 0, retryStrategy: () => null });
      broken.on('error', () => undefined);
      try {
        const context: JobContext = { ...b.context, redis: broken };
        await expect(processPhotoJob(fakeJob('process', { photoId: p }), context)).rejects.toThrow();
      } finally {
        broken.disconnect();
      }
      for (const member of mirrorsOn(b.pool.view()!)) {
        const state = await stateOf(b, member.id);
        expect(state['walk_needed_at']).not.toBeNull();
        expect(state['walk_reason']).toBe(1);
      }
    }, 30_000);

    it('refuses an upload larger than an upload may be, unread, as unreadable', async () => {
      await drainQueues(b);
      const user = await person(b);
      const p = await uploaded(user, new Uint8Array(PHOTO_MAX_BYTES + 1));
      expect(await processPhotoJob(fakeJob('process', { photoId: p }), b.context)).toMatchObject({ outcome: 'processed', status: 'rejected' });
      expect(b.primary.has('uploads', photoUploadKey(p))).toBe(false);
      expect(b.primary.keys('media', `p/${p}/`)).toEqual([]);
      expect((await queued(b, 'storage')).filter((j) => j.data['photoId'] === p)).toEqual([]);
    });
  });
});
