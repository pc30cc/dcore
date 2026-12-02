import { randomBytes } from 'node:crypto';
import { adminStorageRemove, deletePhoto } from '@app/db';
import { newStorageWalkId, photoVariantKey, storageJobIds, storageMarkKey, type ListObjectsOptions, type ListObjectsResult } from '@app/shared/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PROOF_CHUNK } from '../../src/storage/members.js';
import { walkJob, type WalkResult } from '../../src/storage/walk.js';
import { hasDatabase } from '../db.js';
import { hasRedis } from '../support.js';
import { addMember, bench, copy, deletes, drainQueues, fakeJob, mirror, person, photo, queued, reject, runTest, stateOf, targets, type Bench } from './support.js';

/**
 * Storage follow-ups: a store never turned on is removed without being
 * emptied, so its Test's mark may stay at its place; that mark is released
 * (ours, no member's), and the same place can be added, tested and emptied
 * again. An empty walk already running on a member that turns out to be the
 * deployment store under another spelling stops deleting as soon as the
 * deployment store's notice names it. While that notice names no member, a
 * mirror's delete chain takes only what is gone everywhere.
 */

const MEDIA = 'media';

describe.skipIf(!hasDatabase || !hasRedis)('storage follow-ups (PostgreSQL, Valkey, fake stores)', () => {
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

  const noticesOf = async (memberId: number): Promise<{ code: string; members?: number[] }[]> => {
    const raw = (await stateOf(b, memberId))['notice'];
    return (Array.isArray(raw) ? raw : raw ? [raw] : []) as { code: string; members?: number[] }[];
  };

  async function emptying(memberId: number): Promise<void> {
    await b.db.admin.query(`UPDATE storage_members SET status = 3, copies_until = now() WHERE id = $1`, [memberId]);
    await b.db.admin.query(`UPDATE storage_pool SET rev = rev + 1 WHERE id = 1`);
    await b.pool.refresh(true);
  }

  /** Runs an empty walk (or another) run by run (each run's successor is the job it queued) until it ends or waits (a back-off). */
  async function emptyWalk(memberId: number, maxRuns = 10, mode: 'empty' | 'orphans' = 'empty'): Promise<WalkResult | null> {
    const walkId = newStorageWalkId();
    let data: Record<string, unknown> = { memberId, walkId, mode, reason: mode === 'empty' ? 'remove' : 'tick', run: 0 };
    let last: WalkResult | null = null;
    for (let i = 0; i < maxRuns; i += 1) {
      last = await walkJob(fakeJob('walk', data), b.context);
      if (last.outcome !== 'ran' || last.done) return last;
      const run = Number(data['run']) + 1;
      const next = (await queued(b, 'storage')).find((j) => j.id === storageJobIds.walk(memberId, walkId, run));
      if (!next || next.delayMs > 60_000) return last;
      data = next.data;
    }
    return last;
  }

  // ─── St-a: a store never turned on, removed, and its place added again ──────

  it('adds the same place again after a store never turned on was removed: its old mark is released, the new store passes its Test and empties (fu-dec1 St-a)', async () => {
    const first = await addMember(b, { buckets: ['privr', 'medr'] });
    const place = first.store;
    await b.pool.refresh(true);
    expect((await runTest(b, first.id)).ok).toBe(true);
    const deploymentId = b.pool.view()!.deploymentId;
    const oldMark = storageMarkKey(deploymentId, (await stateOf(b, first.id))['mark'] as string);
    expect(place.has('medr', oldMark)).toBe(true);

    // Removed as the panel's direct removal writes it (no walk: the store may be out of reach), its places freed.
    await adminStorageRemove(b.db.admin, { id: first.id, mode: 'removed', adminId: null });
    await b.pool.refresh(true);
    expect(b.pool.view()!.members.has(first.id)).toBe(false);

    // The same buckets at the same endpoint: the insert takes the freed places, and the old mark is still there.
    const second = await addMember(b, { buckets: ['privr', 'medr'] });
    b.stores.set(second.id, place);
    await b.pool.refresh(true);
    const test = await runTest(b, second.id);
    expect(test.ok, JSON.stringify(test.steps)).toBe(true);
    expect(test.steps?.find((s) => s.step === 'marks')).toMatchObject({ ok: true });
    expect(place.has('medr', oldMark)).toBe(true);
    expect((await noticesOf(second.id)).map((n) => n.code)).not.toContain('location_conflict');
    const newMark = storageMarkKey(deploymentId, (await stateOf(b, second.id))['mark'] as string);
    expect(newMark).not.toBe(oldMark);

    // The released mark is neither another member's nor a reason to keep listing: the empty walk ends, the store is
    // removed, and only the released mark is left (it is never deleted).
    await emptying(second.id);
    const result = await emptyWalk(second.id);
    expect(result).toMatchObject({ outcome: 'ran', done: true });
    const { rows } = await b.db.admin.query<{ status: number }>(`SELECT status FROM storage_members WHERE id = $1`, [second.id]);
    expect(rows[0]!.status).toBe(4);
    expect(place.has('medr', newMark)).toBe(false);
    expect(place.keys('medr').filter((k) => k.startsWith('st-id/'))).toEqual([oldMark]);
  }, 60_000);

  it('keeps a mark its Test wrote only in part: the next Test writes the same one, and a removal releases it (review r1)', async () => {
    const deploymentId = b.pool.view()!.deploymentId;
    /** The store refuses our mark in its media bucket (a key that may write only the other one); the private put goes through. */
    const refuseMediaMark = (store: Bench['primary'], media: string) => {
      const put = store.putObject.bind(store);
      store.putObject = async (bucket, key, body, options) => {
        if (bucket === media && key.startsWith('st-id/')) throw new Error('refused');
        return put(bucket, key, body, options);
      };
      return () => {
        store.putObject = put;
      };
    };
    const pendingOf = async (memberId: number) => ((await stateOf(b, memberId))['last_test'] as { pendingMark?: string } | null)?.pendingMark;
    const marksIn = (store: Bench['primary'], bucket: string) => store.keys(bucket).filter((k) => k.startsWith('st-id/'));

    // A Test that stops half way: the mark is in the private bucket only, the member has none, the mark is kept.
    const first = await addMember(b, { buckets: ['privh', 'medh'] });
    await b.pool.refresh(true);
    let restore = refuseMediaMark(first.store, 'medh');
    expect((await runTest(b, first.id)).ok).toBe(false);
    restore();
    const half = await pendingOf(first.id);
    expect(half).toMatch(/^[0-9a-f]{32}$/);
    expect((await stateOf(b, first.id))['mark']).toBeNull();
    expect(marksIn(first.store, 'privh')).toEqual([storageMarkKey(deploymentId, half!)]);
    expect(marksIn(first.store, 'medh')).toEqual([]);
    // Its next Test takes that mark as its own (not another member's), writes it everywhere and records it.
    const again = await runTest(b, first.id);
    expect(again.ok, JSON.stringify(again.steps)).toBe(true);
    expect((await stateOf(b, first.id))['mark']).toBe(half);
    expect(await pendingOf(first.id)).toBeUndefined();
    expect(marksIn(first.store, 'medh')).toEqual([storageMarkKey(deploymentId, half!)]);
    expect((await noticesOf(first.id)).map((n) => n.code)).not.toContain('location_conflict');

    // Removed without its mark recorded (a store never turned on): the part written is released, and the same place
    // can be added again.
    const second = await addMember(b, { buckets: ['privk', 'medk'] });
    const place = second.store;
    await b.pool.refresh(true);
    restore = refuseMediaMark(place, 'medk');
    expect((await runTest(b, second.id)).ok).toBe(false);
    restore();
    const left = await pendingOf(second.id);
    expect(left).toMatch(/^[0-9a-f]{32}$/);
    await adminStorageRemove(b.db.admin, { id: second.id, mode: 'removed', adminId: null });
    const third = await addMember(b, { buckets: ['privk', 'medk'] });
    b.stores.set(third.id, place);
    await b.pool.refresh(true);
    const test = await runTest(b, third.id);
    expect(test.ok, JSON.stringify(test.steps)).toBe(true);
    expect((await noticesOf(third.id)).map((n) => n.code)).not.toContain('location_conflict');
    expect(marksIn(place, 'privk')).toContain(storageMarkKey(deploymentId, left!));
    expect((await stateOf(b, third.id))['mark']).not.toBe(left);
  }, 60_000);

  // ─── St-c: an empty walk on an alias of the deployment store ─────────────────

  it('stops an empty walk running on an alias of the deployment store as soon as the deployment store\'s notice names it, deleting nothing more (fu-dec1 St-c)', async () => {
    // The deployment store's own buckets under another endpoint: another place to the pool, the same objects.
    const alias = await addMember(b, { buckets: ['uploads', MEDIA] });
    b.stores.set(alias.id, b.primary);
    const deploymentId = b.pool.view()!.deploymentId;
    const aliasMark = randomBytes(16).toString('hex');
    // Its Test wrote its mark there before the deployment store's start, which then wrote none of its own.
    for (const bucket of ['uploads', MEDIA]) {
      for (const key of b.primary.keys(bucket, 'st-id/')) await b.primary.inner.deleteObject(bucket, key);
      await b.primary.inner.putObject(bucket, storageMarkKey(deploymentId, aliasMark), Buffer.from('{"v":1}'), { contentType: 'application/json' });
    }
    // It passed its Test under its current settings (the walk's gate), with that mark.
    await b.pool.refresh(true);
    const version = b.pool.view()!.members.get(alias.id)!.settingsVersion;
    await b.db.admin.query(`UPDATE storage_member_state SET mark = $2, tested_version = $3, mark_seen_version = $3 WHERE member_id = $1`, [alias.id, aliasMark, version]);
    const user = await person(b);
    const photos = [await photo(b, user), await photo(b, user)];
    const variants = photos.flatMap((p) => [320, 640, 1080].map((size) => photoVariantKey(p, 1, size as 320)));
    await emptying(alias.id);
    const conflictOn = async () =>
      b.db.admin.query(`UPDATE storage_member_state SET notice = $1::jsonb WHERE member_id = 0`, [JSON.stringify([{ code: 'location_conflict', at: Date.now(), members: [alias.id] }])]);
    const conflictOff = async () => b.db.admin.query(`UPDATE storage_member_state SET notice = NULL WHERE member_id = 0`);

    // Named before a run starts: the run deletes nothing and says why.
    await conflictOn();
    expect(await emptyWalk(alias.id)).toMatchObject({ outcome: 'ran', done: false });
    for (const key of variants) expect(b.primary.has(MEDIA, key)).toBe(true);
    expect((await noticesOf(alias.id)).map((n) => n.code)).toContain('location_conflict');
    expect((await stateOf(b, alias.id))['walk']).toMatchObject({ mode: 'empty', done: false, error: 'location_conflict', deleted: 0 });

    // Named while a run is already listing (the deployment store's daily check found the alias meanwhile): the page
    // it listed is not deleted.
    await conflictOff();
    await b.db.admin.query(`UPDATE storage_member_state SET notice = NULL WHERE member_id = $1`, [alias.id]);
    const original = b.primary.listObjects.bind(b.primary);
    let named = false;
    b.primary.listObjects = async (bucket: string, options?: ListObjectsOptions): Promise<ListObjectsResult> => {
      if (!named && bucket === MEDIA && options?.prefix?.startsWith('p/')) {
        named = true;
        await conflictOn();
      }
      return original(bucket, options);
    };
    try {
      expect(await emptyWalk(alias.id)).toMatchObject({ outcome: 'ran', done: false });
    } finally {
      b.primary.listObjects = original;
    }
    expect(named).toBe(true);
    for (const key of variants) expect(b.primary.has(MEDIA, key)).toBe(true);
    expect((await stateOf(b, alias.id))['walk']).toMatchObject({ done: false, error: 'location_conflict', deleted: 0 });
    expect((await noticesOf(alias.id)).map((n) => n.code)).toContain('location_conflict');

    // Named between two chunks of one page (the notice is read again before each chunk of 50): the chunk already
    // sent is gone, nothing after it.
    await conflictOff();
    await b.db.admin.query(`UPDATE storage_member_state SET notice = NULL WHERE member_id = $1`, [alias.id]);
    // 20 photos, 60 variants (more than one chunk): four more of the first person's (six at most), three more people.
    for (const [index, count] of [4, 5, 5, 4].entries()) {
      const owner = index === 0 ? user : await person(b);
      for (let i = 0; i < count; i += 1) photos.push(await photo(b, owner));
    }
    const all = photos.flatMap((p) => [320, 640, 1080].map((size) => photoVariantKey(p, 1, size as 320)));
    expect(all.length).toBeGreaterThan(PROOF_CHUNK);
    const originalDelete = b.primary.deleteObject.bind(b.primary);
    let deleted = 0;
    b.primary.deleteObject = async (bucket: string, key: string, options?: Parameters<typeof originalDelete>[2]): Promise<void> => {
      await originalDelete(bucket, key, options);
      if (bucket === MEDIA && key.startsWith('p/')) {
        deleted += 1;
        if (deleted === PROOF_CHUNK) await conflictOn();
      }
    };
    try {
      expect(await emptyWalk(alias.id)).toMatchObject({ outcome: 'ran', done: false });
    } finally {
      b.primary.deleteObject = originalDelete;
    }
    expect(deleted).toBe(PROOF_CHUNK);
    expect(all.filter((key) => b.primary.has(MEDIA, key))).toHaveLength(all.length - PROOF_CHUNK);
    expect((await stateOf(b, alias.id))['walk']).toMatchObject({ done: false, error: 'location_conflict', deleted: PROOF_CHUNK });
    expect((await noticesOf(alias.id)).map((n) => n.code)).toContain('location_conflict');
    await conflictOff();
  }, 60_000);

  it('deletes nothing through a member the deployment store\'s notice names: its targets stay open until the notice is gone (review r1)', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const p = await photo(b, user);
    await copy(b, m.id, p);
    await reject(b, p, 7);
    expect(await targets(b, p)).toContain(m.id);
    const named = async (members: number[] | null) =>
      b.db.admin.query(`UPDATE storage_member_state SET notice = $1::jsonb WHERE member_id = 0`, [
        members ? JSON.stringify([{ code: 'location_conflict', at: Date.now(), members }]) : null,
      ]);

    await named([m.id]);
    expect(await deletes(b, m.id)).toEqual({ outcome: 'skipped', reason: 'location_conflict' });
    expect(await targets(b, p)).toContain(m.id);
    expect(onMirror(m.store, m.id, p)).toEqual([320, 640, 1080]);
    const wake = (await queued(b, 'storage')).find((j) => j.name === 'delete' && j.data['memberId'] === m.id);
    expect(wake?.delayMs).toBeGreaterThan(50 * 60_000);

    // Another member named: this one's chain goes on.
    await named([m.id + 1]);
    expect(await deletes(b, m.id)).toMatchObject({ outcome: 'done', proven: 1 });
    expect(onMirror(m.store, m.id, p)).toEqual([]);
    await named(null);
  }, 60_000);

  it('deletes only what is gone everywhere through a mirror while the deployment store\'s notice names no member: a rejected photo it keeps stays on the mirror until the notice clears', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const rejected = await photo(b, user);
    const gone = await photo(b, user);
    await copy(b, m.id, rejected);
    await copy(b, m.id, gone);
    await reject(b, rejected, 7);
    expect(await deletePhoto(b.pg, user, gone, 0)).toMatchObject({ kind: 'deleted' });
    expect(await targets(b, rejected)).toContain(m.id);
    expect(await targets(b, gone)).toContain(m.id);
    const unnamed = async (on: boolean) =>
      b.db.admin.query(`UPDATE storage_member_state SET notice = $1::jsonb WHERE member_id = 0`, [on ? JSON.stringify([{ code: 'location_conflict', at: Date.now() }]) : null]);
    const targetOf = async (photoId: string) =>
      (await b.db.admin.query<{ attempts: number; due: boolean }>(`SELECT attempts, not_before <= now() AS due FROM storage_delete_targets WHERE member_id = $1 AND photo_id = $2`, [m.id, photoId])).rows[0];

    // A mark at the deployment store's place that no member carries: this mirror may be that place under another
    // spelling. The gone photo (deleted on the deployment store too) is proven and closed; the rejected one, kept
    // there as evidence, is neither claimed nor attempted, and its copy stays.
    await unnamed(true);
    expect(await deletes(b, m.id)).toMatchObject({ outcome: 'done', proven: 1, failed: 0, dropped: 0, deferred: 0 });
    expect(await targets(b, gone)).not.toContain(m.id);
    expect(onMirror(m.store, m.id, gone)).toEqual([]);
    expect(await targetOf(rejected)).toEqual({ attempts: 0, due: true });
    expect(onMirror(m.store, m.id, rejected)).toEqual([320, 640, 1080]);

    // The notice cleared: the rejected photo's copy goes too.
    await unnamed(false);
    expect(await deletes(b, m.id)).toMatchObject({ outcome: 'done', proven: 1 });
    expect(await targetOf(rejected)).toBeUndefined();
    expect(onMirror(m.store, m.id, rejected)).toEqual([]);
  }, 60_000);

  it('ends an orphan walk quietly while the deployment store\'s notice names no member, and holds it back when it names this one (review r1)', async () => {
    const m = await mirror(b);
    const health = async () => b.redis.hget(b.keys.storageHealth(m.id), 'walkOffUntil');
    await b.redis.hdel(b.keys.storageHealth(m.id), 'walkOffUntil');
    const notice = async (members?: number[]) =>
      b.db.admin.query(`UPDATE storage_member_state SET notice = $1::jsonb WHERE member_id = 0`, [JSON.stringify([{ code: 'location_conflict', at: Date.now(), ...(members ? { members } : {}) }])]);

    // A mark at the deployment store's place that no member carries: this mirror's places may well be clean. Its
    // orphan walk ends for the week (nothing deleted), with no notice on it and no back-off of its other walks.
    await notice();
    expect(await emptyWalk(m.id, 10, 'orphans')).toMatchObject({ outcome: 'ran', done: true, deleted: 0 });
    expect((await stateOf(b, m.id))['walk']).toMatchObject({ mode: 'orphans', done: true, error: 'location_conflict' });
    expect((await noticesOf(m.id)).map((n) => n.code)).not.toContain('location_conflict');
    expect(await health()).toBeNull();

    // Named: this mirror is the deployment store's place under another spelling; its walk waits with its notice set.
    await notice([m.id]);
    expect(await emptyWalk(m.id, 10, 'orphans')).toMatchObject({ outcome: 'ran', done: false });
    expect((await noticesOf(m.id)).map((n) => n.code)).toContain('location_conflict');
    expect(Number(await health())).toBeGreaterThan(Date.now());
    await b.db.admin.query(`UPDATE storage_member_state SET notice = NULL WHERE member_id IN (0, $1)`, [m.id]);
    await b.redis.hdel(b.keys.storageHealth(m.id), 'walkOffUntil');
  }, 60_000);
});
