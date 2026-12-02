import { deletePhoto } from '@app/db';
import { newStorageWalkId, photoVariantKey, storageJobIds, storageProbeKey, type StorageWalkData } from '@app/shared/server';
import { DelayedError } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { walkJob, type WalkResult } from '../../src/storage/walk.js';
import { hasDatabase } from '../db.js';
import { hasRedis } from '../support.js';
import { addMember, applied, bench, copy, fakeJob, hold, mirror, person, photo, queued, reject, runTest, stateOf, targets, turnOff, turnOn, type Bench } from './support.js';

/**
 * The walks (D9-D12): a sync walk merges the primary's listing with the
 * member's and copies what is missing or of another size (readiness only
 * when every process held the turn-on first), a failed inline copy goes to
 * the repair set, a repair walk empties it and clears `dirty_at`, an orphan
 * walk deletes only what it saw twice a week apart (with its brakes; the
 * primary's are only reported), and an empty walk deletes everything of
 * ours, the mark last, then removes the member (held copies wait). A walk
 * asked for under a rev its process has not loaded reads the pool again
 * before it stops on a member its old view shows off; a run whose next run
 * waits (a back-off, held keys) records until when.
 */

const DAY_MS = 86_400_000;

describe.skipIf(!hasDatabase || !hasRedis)('the storage walks (PostgreSQL, Valkey, fake stores)', () => {
  let b: Bench;

  beforeAll(async () => {
    b = await bench();
    expect(await b.pool.startPrimary()).toBe('ready');
  }, 120_000);

  afterAll(async () => {
    await b?.close();
  });

  const onMirror = (store: { has(bucket: string, key: string): boolean }, memberId: number, photoId: string) =>
    [320, 640, 1080].filter((size) => store.has(`med${memberId}`, photoVariantKey(photoId, 1, size as 320)));
  /** An id of a photo made `ageMs` ago that has no row. */
  const idAged = (ageMs: number) => (BigInt(b.ids.nextId()) - (BigInt(ageMs) << 22n)).toString();

  /** Runs a walk to its end (each run's successor is the job it queued), or until it waits. */
  async function walk(memberId: number, mode: StorageWalkData['mode'], options: { timestamp?: number; maxRuns?: number; reason?: StorageWalkData['reason']; from?: Record<string, unknown> } = {}) {
    const walkId = options.from ? String(options.from['walkId']) : newStorageWalkId();
    let data: Record<string, unknown> = options.from ?? { memberId, walkId, mode, reason: options.reason ?? 'tick', run: 0 };
    const results: WalkResult[] = [];
    for (let i = 0; i < (options.maxRuns ?? 10); i += 1) {
      const job = fakeJob('walk', data, options.timestamp ? { timestamp: options.timestamp } : {});
      let result: WalkResult;
      try {
        result = await walkJob(job, b.context);
      } catch (error) {
        if (error instanceof DelayedError) return { walkId, results, delayedUntil: job.delayedUntil ?? null, last: null };
        throw error;
      }
      results.push(result);
      if (result.outcome !== 'ran' || result.done) return { walkId, results, delayedUntil: null, last: result };
      const run = Number(data['run']) + 1;
      const next = (await queued(b, 'storage')).find((j) => j.id === storageJobIds.walk(memberId, walkId, run));
      if (!next) throw new Error(`run ${run} was not queued`);
      // A run queued for later (a back-off, a day's wait for held keys) is where this drive stops.
      if (next.delayMs > 60_000) return { walkId, results, delayedUntil: null, last: result, nextDelayMs: next.delayMs };
      data = next.data;
    }
    return { walkId, results, delayedUntil: null, last: results[results.length - 1] ?? null };
  }

  // ─── sync and repair ────────────────────────────────────────────────────

  it('copies what a mirror lacks or holds at another size, skips what it may not hold, and grants readiness', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const missing = await photo(b, user);
    const present = await photo(b, user);
    const truncated = await photo(b, user);
    const rejected = await photo(b, user);
    const labelled = await photo(b, user, { status: 2, flags: 1 });
    await copy(b, m.id, present);
    await copy(b, m.id, truncated);
    await reject(b, rejected);
    await m.store.inner.putObject(`med${m.id}`, photoVariantKey(truncated, 1, 640), Buffer.from('short'), { contentType: 'image/webp' });
    // A full sync walk is owed from before this walk.
    await b.db.admin.query(`UPDATE storage_member_state SET walk_needed_at = now() - interval '1 minute', walk_reason = 1 WHERE member_id = $1`, [m.id]);
    await applied(b);
    const puts = m.store.calls['put'] ?? 0;

    const run = await walk(m.id, 'sync');
    expect(run.last).toMatchObject({ outcome: 'ran', done: true, failed: 0 });
    expect(onMirror(m.store, m.id, missing)).toEqual([320, 640, 1080]);
    expect(Buffer.from(m.store.inner.objects.get(`med${m.id}/${photoVariantKey(truncated, 1, 640)}`)!.body)).toEqual(
      Buffer.from(b.primary.inner.objects.get(`media/${photoVariantKey(truncated, 1, 640)}`)!.body),
    );
    expect(onMirror(m.store, m.id, rejected)).toEqual([]);
    expect(onMirror(m.store, m.id, labelled)).toEqual([]);
    // Only what was missing or different was written: three sizes of one photo, one of another (and nothing of `present`).
    expect((m.store.calls['put'] ?? 0) - puts).toBe(4);
    const state = await stateOf(b, m.id);
    expect(state['synced_at']).not.toBeNull();
    expect(state['synced_from']).toBe(0);
    expect(state['walk_needed_at']).toBeNull();
    expect(state['walk_reason']).toBeNull();
    expect(state['walk']).toMatchObject({ id: run.walkId, mode: 'sync', done: true });
    // The lease went with the walk.
    expect(await b.redis.exists(b.keys.storageWalkLease(m.id))).toBe(0);
  });

  it('waits for every process to hold a turn-on before it starts, and grants no readiness when it started without that', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const p = await photo(b, user);
    await b.redis.del(b.keys.providersApplied());
    const waiting = await walk(m.id, 'sync');
    expect(waiting.last).toBeNull();
    expect(waiting.delayedUntil).toBeGreaterThan(Date.now());
    // After its wait it runs, copies, and does not grant readiness.
    // A turn-on's walk takes the member over (the earlier walk only waited for readiness).
    const late = await walk(m.id, 'sync', { timestamp: Date.now() - 3 * 60_000, reason: 'turn_on' });
    expect(late.last).toMatchObject({ outcome: 'ran', done: true });
    expect(onMirror(m.store, m.id, p)).toEqual([320, 640, 1080]);
    expect((await stateOf(b, m.id))['synced_at']).toBeNull();
  });

  it('sends a failed inline copy to the repair set (dirty_at), and a repair walk copies it and clears dirty_at', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const p = await photo(b, user);
    const gone = await photo(b, user);
    await applied(b);
    m.store.failing = { code: 'InternalError', status: 500 };
    m.store.failOn = new Set(['put']);
    const failed = await walk(m.id, 'sync');
    expect(failed.last).toMatchObject({ outcome: 'ran', done: true });
    const entries = (await b.pool.lanes.repair.sample(m.id, 1_000)).map((e) => e.photoId);
    expect(entries).toEqual(expect.arrayContaining([p, gone]));
    let state = await stateOf(b, m.id);
    expect(state['dirty_at']).not.toBeNull();
    expect(state['dirty_reason']).toBe(1);

    m.store.failing = null;
    m.store.failOn = null;
    // One entry no longer needs a copy: the repair walk drops it.
    await deletePhoto(b.pg, user, gone, 0);
    const repaired = await walk(m.id, 'repair');
    expect(repaired.last).toMatchObject({ outcome: 'ran', done: true });
    expect(onMirror(m.store, m.id, p)).toEqual([320, 640, 1080]);
    expect(onMirror(m.store, m.id, gone)).toEqual([]);
    expect(await b.pool.lanes.repair.size(m.id)).toBe(0);
    state = await stateOf(b, m.id);
    expect(state['dirty_at']).toBeNull();
    expect(state['dirty_reason']).toBeNull();
  });

  it('stops a sync or repair walk of a member that is off, and of the primary', async () => {
    const m = await mirror(b);
    await b.db.admin.query(`UPDATE storage_members SET status = 1 WHERE id = $1`, [m.id]);
    await b.pool.refresh(true);
    expect((await walk(m.id, 'sync')).last).toEqual({ outcome: 'stopped', reason: 'off' });
    expect((await walk(0, 'repair')).last).toEqual({ outcome: 'stopped', reason: 'off' });
  });

  // ─── a turn-on read before this process loaded it ────────────────────────

  const poolRev = async () => Number((await b.db.admin.query<{ rev: string }>(`SELECT rev FROM storage_pool WHERE id = 1`)).rows[0]!.rev);
  /** A member that passed its Test and is still off in this process's view. */
  async function tested(): Promise<{ id: number; store: Awaited<ReturnType<typeof addMember>>['store'] }> {
    const added = await addMember(b, {});
    await b.pool.refresh(true);
    const test = await runTest(b, added.id);
    if (!test.ok) throw new Error(`the Test failed: ${JSON.stringify(test.steps)}`);
    return added;
  }

  it('reads the pool again when a turn-on\'s walk finds its member off in a view older than the turn-on, then copies', async () => {
    const m = await tested();
    const p = await photo(b, await person(b));
    // The API turned it on (the rev moved); this process has not loaded that yet.
    await turnOn(b, m.id);
    const rev = await poolRev();
    expect(b.pool.view()!.rev).toBeLessThan(rev);
    expect(b.pool.view()!.members.get(m.id)!.status).toBe('off');
    await applied(b);
    const run = await walk(m.id, 'sync', { from: { memberId: m.id, walkId: newStorageWalkId(), mode: 'sync', reason: 'turn_on', run: 0, rev } });
    expect(run.last).toMatchObject({ outcome: 'ran', done: true });
    expect(onMirror(m.store, m.id, p)).toEqual([320, 640, 1080]);
    expect(b.pool.view()!.rev).toBeGreaterThanOrEqual(rev);
    expect((await stateOf(b, m.id))['synced_at']).not.toBeNull();
  });

  it('stops at once a walk whose member is off in the rev it was asked for, read again or not', async () => {
    const m = await tested();
    // Off in the current rev, in a view that is current: no read, no wait.
    const current = await walk(m.id, 'sync', { from: { memberId: m.id, walkId: newStorageWalkId(), mode: 'sync', reason: 'turn_on', run: 0, rev: b.pool.view()!.rev } });
    expect(current.last).toEqual({ outcome: 'stopped', reason: 'off' });
    expect(current.delayedUntil).toBeNull();
    // Turned on and off again before this process loaded either: the view read again still has it off.
    await turnOn(b, m.id);
    await turnOff(b, m.id, { now: true });
    const rev = await poolRev();
    const reread = await walk(m.id, 'repair', { from: { memberId: m.id, walkId: newStorageWalkId(), mode: 'repair', reason: 'tick', run: 0, rev } });
    expect(reread.last).toEqual({ outcome: 'stopped', reason: 'off' });
    expect(reread.delayedUntil).toBeNull();
    expect(b.pool.view()!.rev).toBe(rev);
  });

  it('stops as before a walk without a rev (a job added before the field), without reading the pool again', async () => {
    const m = await tested();
    await turnOn(b, m.id);
    const stale = b.pool.view()!.rev;
    const run = await walk(m.id, 'sync', { reason: 'turn_on' });
    expect(run.last).toEqual({ outcome: 'stopped', reason: 'off' });
    expect(b.pool.view()!.rev).toBe(stale);
    await b.pool.refresh(true);
    await turnOff(b, m.id, { now: true });
    await b.pool.refresh(true);
  });

  it('waits a few seconds for a rev the read does not give yet, for at most two minutes, then stops (no loop)', async () => {
    const m = await tested();
    const ahead = (await poolRev()) + 5;
    const data = { memberId: m.id, walkId: newStorageWalkId(), mode: 'sync', reason: 'turn_on', run: 0, rev: ahead };
    const young = await walk(m.id, 'sync', { from: data });
    expect(young.last).toBeNull();
    expect(young.delayedUntil).toBeGreaterThan(Date.now());
    expect(young.delayedUntil).toBeLessThanOrEqual(Date.now() + 10_000);
    const old = await walk(m.id, 'sync', { from: data, timestamp: Date.now() - 3 * 60_000 });
    expect(old.last).toEqual({ outcome: 'stopped', reason: 'off' });
  });

  it('carries the rev a run worked under to the next run', async () => {
    const m = await mirror(b);
    const user = await person(b);
    for (let i = 0; i < 2; i += 1) await photo(b, user);
    await applied(b);
    // A delete chain waiting for a permit makes the run hand its place over and queue the next one.
    await b.redis.set(b.keys.storageDeleteWaiting(m.id), '1', 'PX', 60_000);
    const walkId = newStorageWalkId();
    const result = await walkJob(fakeJob('walk', { memberId: m.id, walkId, mode: 'sync', reason: 'tick', run: 0 }), b.context);
    expect(result).toMatchObject({ outcome: 'ran', done: false });
    const next = (await queued(b, 'storage')).find((j) => j.id === storageJobIds.walk(m.id, walkId, 1));
    expect(next?.data['rev']).toBe(b.pool.view()!.rev);
    await b.redis.del(b.keys.storageDeleteWaiting(m.id));
  });

  // ─── orphans ────────────────────────────────────────────────────────────

  it('deletes an orphan only at its second sighting in another week, by its proof, never a young one or one the primary still has', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const kept = await photo(b, user);
    await copy(b, m.id, kept);
    const orphan = idAged(3 * DAY_MS);
    const onBoth = idAged(3 * DAY_MS);
    const young = idAged(60 * 60_000);
    const put = (store: { inner: { putObject: (b: string, k: string, body: Uint8Array, o: { contentType: string }) => Promise<void> } }, bucket: string, id: string) =>
      store.inner.putObject(bucket, photoVariantKey(id, 1, 320), Buffer.from(`x-${id}`), { contentType: 'image/webp' });
    await put(m.store, `med${m.id}`, orphan);
    await put(m.store, `med${m.id}`, onBoth);
    await put(b.primary, 'media', onBoth);
    await put(m.store, `med${m.id}`, young);

    const first = await walk(m.id, 'orphans');
    expect(first.last).toMatchObject({ outcome: 'ran', done: true, deleted: 0 });
    const seen = await b.redis.hgetall(b.keys.storageOrphans(m.id));
    expect(Object.keys(seen).sort()).toEqual([onBoth, orphan].sort());
    // A week later (the sighting moved back by hand).
    await b.redis.hset(b.keys.storageOrphans(m.id), orphan, String(Date.now() - 8 * DAY_MS), onBoth, String(Date.now() - 8 * DAY_MS));
    const second = await walk(m.id, 'orphans');
    expect(second.last).toMatchObject({ outcome: 'ran', done: true, deleted: 1 });
    expect(m.store.has(`med${m.id}`, photoVariantKey(orphan, 1, 320))).toBe(false);
    expect(m.store.has(`med${m.id}`, photoVariantKey(onBoth, 1, 320))).toBe(true);
    expect(m.store.has(`med${m.id}`, photoVariantKey(young, 1, 320))).toBe(true);
    expect(onMirror(m.store, m.id, kept)).toEqual([320, 640, 1080]);
    expect(await b.redis.hexists(b.keys.storageOrphans(m.id), orphan)).toBe(0);
    await b.primary.inner.deleteObject('media', photoVariantKey(onBoth, 1, 320));
  });

  it('only reports the primary\'s orphans', async () => {
    const orphan = idAged(3 * DAY_MS);
    await b.primary.inner.putObject('media', photoVariantKey(orphan, 1, 320), Buffer.from('x'), { contentType: 'image/webp' });
    await b.redis.hset(b.keys.storageOrphans(0), orphan, String(Date.now() - 8 * DAY_MS));
    const run = await walk(0, 'orphans');
    expect(run.last).toMatchObject({ outcome: 'ran', done: true, deleted: 0 });
    expect(b.primary.has('media', photoVariantKey(orphan, 1, 320))).toBe(true);
    expect((await stateOf(b, 0))['walk']).toMatchObject({ mode: 'orphans', orphans: 1 });
    await b.primary.inner.deleteObject('media', photoVariantKey(orphan, 1, 320));
  });

  it('brakes when the orphans are too many (a wrong or emptied database), deleting nothing and leaving a notice', async () => {
    const m = await mirror(b);
    const ids = Array.from({ length: 25 }, () => idAged(3 * DAY_MS));
    for (const id of ids) await m.store.inner.putObject(`med${m.id}`, photoVariantKey(id, 1, 320), Buffer.from('x'), { contentType: 'image/webp' });
    for (const id of ids) await b.redis.hset(b.keys.storageOrphans(m.id), id, String(Date.now() - 8 * DAY_MS));
    const run = await walk(m.id, 'orphans');
    expect(run.last).toMatchObject({ outcome: 'ran', done: true, deleted: 0 });
    for (const id of ids) expect(m.store.has(`med${m.id}`, photoVariantKey(id, 1, 320))).toBe(true);
    expect(JSON.stringify((await stateOf(b, m.id))['notice'])).toContain('orphan_brake');
    expect((await stateOf(b, m.id))['walk']).toMatchObject({ error: 'orphan_brake' });
  });

  it('brakes on a listing far newer than the database', async () => {
    const m = await mirror(b);
    const future = (BigInt(b.ids.nextId()) + (BigInt(3 * DAY_MS) << 22n)).toString();
    await m.store.inner.putObject(`med${m.id}`, photoVariantKey(future, 1, 320), Buffer.from('x'), { contentType: 'image/webp' });
    const run = await walk(m.id, 'orphans');
    expect(run.last).toMatchObject({ outcome: 'ran', done: true, deleted: 0 });
    expect(m.store.has(`med${m.id}`, photoVariantKey(future, 1, 320))).toBe(true);
    expect((await stateOf(b, m.id))['walk']).toMatchObject({ error: 'orphan_brake' });
  });

  // ─── empty ──────────────────────────────────────────────────────────────

  async function emptying(memberId: number): Promise<void> {
    await b.db.admin.query(`UPDATE storage_members SET status = 3, copies_until = now() WHERE id = $1`, [memberId]);
    await b.db.admin.query(`UPDATE storage_pool SET rev = rev + 1 WHERE id = 1`);
    await b.pool.refresh(true);
  }

  it('empties a member being removed: every copy and stray probe by its proof, the mark last, then the member is removed', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const photos = [await photo(b, user), await photo(b, user)];
    for (const p of photos) await copy(b, m.id, p);
    await deletePhoto(b.pg, user, photos[0]!, 0);
    expect(await targets(b, photos[0]!)).toContain(m.id);
    // A Test cut short left its probe in the private bucket.
    await m.store.inner.putObject(`priv${m.id}`, storageProbeKey(Date.now() - 2 * 3_600_000, 'abcdefghijklmnop'), Buffer.from('p'), { contentType: 'application/octet-stream' });
    await emptying(m.id);

    const run = await walk(m.id, 'empty');
    expect(run.last).toMatchObject({ outcome: 'ran', done: true });
    expect(m.store.keys(`med${m.id}`)).toEqual([]);
    expect(m.store.keys(`priv${m.id}`)).toEqual([]);
    const { rows } = await b.db.admin.query<{ status: number; secrets: Buffer | null; data_key: Buffer | null }>(`SELECT status, secrets, data_key FROM storage_members WHERE id = $1`, [m.id]);
    expect(rows[0]).toEqual({ status: 4, secrets: null, data_key: null });
    expect(await targets(b, photos[0]!)).not.toContain(m.id);
    const places = await b.db.admin.query(`SELECT 1 FROM storage_places WHERE member_id = $1`, [m.id]);
    expect(places.rowCount).toBe(0);
    await b.pool.refresh(true);
    expect(b.pool.view()!.members.get(m.id)?.status ?? 'removed').toBe('removed');
  });

  it('ends an empty walk once a later pass proves every delete, though an earlier pass left one unproven', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const photos = [await photo(b, user), await photo(b, user)];
    for (const p of photos) await copy(b, m.id, p);
    await emptying(m.id);
    // The store answers this delete but keeps the copy (the HEAD that proves it finds it still there).
    const stuck = `med${m.id}/${photoVariantKey(photos[0]!, 1, 320)}`;
    m.store.sticky.add(stuck);

    const first = await walk(m.id, 'empty');
    expect(first.last).toMatchObject({ outcome: 'ran', done: false });
    expect(first.nextDelayMs).toBeGreaterThanOrEqual(60 * 60_000 - 60_000);
    expect(m.store.keys(`med${m.id}`, 'p/')).toEqual([photoVariantKey(photos[0]!, 1, 320)]);
    expect(first.last).toMatchObject({ failed: 2 });
    // The record says until when the walk waits (the page shows it waiting, not running).
    const backingOff = (await stateOf(b, m.id))['walk'] as { done: boolean; endedAt: number | null; waitUntil: number | null };
    expect(backingOff).toMatchObject({ done: false, endedAt: null });
    expect(backingOff.waitUntil).toBeGreaterThan(Date.now() + 59 * 60_000);
    expect(backingOff.waitUntil).toBeLessThanOrEqual(Date.now() + 60 * 60_000);

    // The store deletes it now: the next pass proves every delete and the walk ends, whatever the earlier pass left.
    m.store.sticky.delete(stuck);
    const waiting = (await queued(b, 'storage')).filter((j) => j.name === 'walk' && j.data['walkId'] === first.walkId && j.delayMs > 60_000);
    expect(waiting).toHaveLength(1);
    // While its breaker is open the run that was due waits again, and says until when.
    await b.db.admin.query(`UPDATE storage_member_state SET walk = walk || '{"waitUntil": 1}'::jsonb WHERE member_id = $1`, [m.id]);
    await b.pool.lanes.breaker.report(m.id, 'auth', 'auth');
    const held = await walk(m.id, 'empty', { from: waiting[0]!.data, maxRuns: 1 });
    expect(held.delayedUntil).toBeGreaterThan(Date.now() + 59 * 60_000);
    expect(((await stateOf(b, m.id))['walk'] as { waitUntil: number }).waitUntil).toBeGreaterThan(Date.now() + 59 * 60_000);
    await b.pool.lanes.breaker.close(m.id);
    const second = await walk(m.id, 'empty', { from: waiting[0]!.data });
    expect(second.last).toMatchObject({ outcome: 'ran', done: true });
    expect(m.store.keys(`med${m.id}`)).toEqual([]);
    const { rows } = await b.db.admin.query<{ status: number }>(`SELECT status FROM storage_members WHERE id = $1`, [m.id]);
    expect(rows[0]!.status).toBe(4);
    // The walk ran and ended: it waits no more.
    expect((await stateOf(b, m.id))['walk']).toMatchObject({ done: true, waitUntil: null });
  });

  it('keeps a held person\'s copy and the mark while emptying, and comes back a day later', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const p = await photo(b, user);
    const other = await photo(b, user);
    await copy(b, m.id, p);
    await copy(b, m.id, other);
    await hold(b, user);
    await deletePhoto(b.pg, user, p, 0);
    await emptying(m.id);

    const run = await walk(m.id, 'empty', { maxRuns: 5 });
    expect(run.last).toMatchObject({ outcome: 'ran', done: false });
    expect(run.nextDelayMs).toBeGreaterThanOrEqual(DAY_MS - 60_000);
    // The pass deleted the rest, then the held key keeps the walk waiting a day.
    expect(onMirror(m.store, m.id, p)).toEqual([320, 640, 1080]);
    expect(onMirror(m.store, m.id, other)).toEqual([]);
    const view = b.pool.view()!;
    const mark = view.members.get(m.id)!.mark!;
    expect(m.store.keys(`med${m.id}`, 'st-id/').some((k) => k.endsWith(`.${mark}`))).toBe(true);
    const { rows } = await b.db.admin.query<{ status: number }>(`SELECT status FROM storage_members WHERE id = $1`, [m.id]);
    expect(rows[0]!.status).toBe(3);
    // The walk's next run is queued a day later (the earlier runs' jobs are this drive's own).
    const waiting = (await queued(b, 'storage')).filter((j) => j.name === 'walk' && j.data['walkId'] === run.walkId && j.delayMs > 60_000);
    expect(waiting).toHaveLength(1);
    expect((await stateOf(b, m.id))['walk']).toMatchObject({ mode: 'empty', done: false, held: 3 });
    expect(((await stateOf(b, m.id))['walk'] as { waitUntil: number }).waitUntil).toBeGreaterThan(Date.now() + DAY_MS - 60_000);
  });
});
