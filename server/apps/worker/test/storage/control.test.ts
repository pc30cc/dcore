import { randomBytes } from 'node:crypto';
import type { StorageConfig } from '@app/config';
import { deletePhoto, statementCounter } from '@app/db';
import { photoVariantKey, storageMarkKey, storageProbeKey, type MediaStore } from '@app/shared/server';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { markJob, StorageMarkRefused } from '../../src/storage/mark.js';
import { StoragePool } from '../../src/storage/pool.js';
import { sweepJob } from '../../src/storage/sweep.js';
import { tickJob } from '../../src/storage/tick.js';
import { hasDatabase } from '../db.js';
import { hasRedis } from '../support.js';
import {
  ControlledStorage,
  addMember,
  bench,
  copy,
  drainQueues,
  fakeJob,
  mirror,
  person,
  photo,
  queued,
  runTest,
  stateOf,
  type Bench,
} from './support.js';

/**
 * The control lane and the pool's own state: member 0 at start (D5: its
 * mark, a changed place kept as a retired member, a foreign mark refused),
 * the Test (each step, the mark, the places, foreign data before a first
 * turn-on), a new mark only under the settings the old one was seen with,
 * the tick (two statements, wakes and walks), the sweep of stale probes, and
 * the lanes (a member that never answers holds up nobody else).
 */

const rev = async (b: Bench) => Number((await b.db.admin.query<{ rev: string }>(`SELECT rev FROM storage_pool WHERE id = 1`)).rows[0]!.rev);
const otherDeployment = (id: string) => [...id].map((c) => (c === 'f' ? '0' : 'f')).join('');

describe.skipIf(!hasDatabase || !hasRedis)('the deployment store at start (D5)', () => {
  let b: Bench;
  const pools: StoragePool[] = [];

  beforeAll(async () => {
    b = await bench();
  }, 120_000);

  afterAll(async () => {
    for (const pool of pools) await pool.close();
    await b?.close();
  });

  /** Another process's pool, started with other deployment-store settings over `store`. */
  function poolWith(env: Partial<StorageConfig>, store: ControlledStorage): StoragePool {
    const base = b.context.config.storage!;
    const merged = { ...base, ...env };
    const media: MediaStore = { storage: store, privateBucket: merged.privateBucket, mediaBucket: merged.mediaBucket, urls: null };
    const pool = new StoragePool({
      pg: b.pg,
      redis: b.redis,
      keys: b.keys,
      log: pino({ level: 'silent' }),
      processId: `storage-test-${pools.length + 2}`,
      flags: b.context.config.storagePool,
      media,
      env: merged,
      sealer: b.sealer,
      objectStorageFor: (id) => b.stores.get(id),
    });
    pools.push(pool);
    return pool;
  }

  const markBody = (store: ControlledStorage, bucket: string, key: string) => JSON.parse(Buffer.from(store.inner.objects.get(`${bucket}/${key}`)!.body).toString('utf8')) as { v: number; places?: string };

  it('refuses to start over another deployment\'s mark at its place, with the location_conflict notice', async () => {
    const view = (await b.pool.refresh(true))!;
    const foreign = storageMarkKey(otherDeployment(view.deploymentId), randomBytes(16).toString('hex'));
    await b.primary.inner.putObject('media', foreign, Buffer.from('{"v":1}'), { contentType: 'application/json' });
    expect(await b.pool.startPrimary()).toBe('conflict');
    expect(b.pool.primaryReady).toBe(false);
    expect(JSON.stringify((await stateOf(b, 0))['notice'])).toContain('location_conflict');
    // Nothing of ours was written over it.
    expect(b.primary.keys('media', 'st-id/')).toEqual([foreign]);
    await b.primary.inner.deleteObject('media', foreign);
  });

  it('writes its mark into both buckets at the first start, naming its places, and finds the same one at the next start', async () => {
    const before = await rev(b);
    expect(await b.pool.startPrimary()).toBe('ready');
    expect(b.pool.primaryReady).toBe(true);
    const state = await stateOf(b, 0);
    expect(state['mark']).toMatch(/^[0-9a-f]{32}$/);
    expect(state['places_hash']).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.stringify(state['notice'] ?? null)).not.toContain('location_conflict');
    const view = b.pool.view()!;
    const key = storageMarkKey(view.deploymentId, state['mark'] as string);
    for (const bucket of ['uploads', 'media']) expect(markBody(b.primary, bucket, key)).toEqual({ v: 1, places: state['places_hash'] });
    const { rows } = await b.db.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM storage_places WHERE member_id = 0`);
    expect(rows[0]!.n).toBeGreaterThanOrEqual(2);
    expect(await rev(b)).toBeGreaterThan(before);

    const puts = b.primary.calls['put'] ?? 0;
    expect(await b.pool.startPrimary()).toBe('ready');
    expect((await stateOf(b, 0))['mark']).toBe(state['mark']);
    expect(b.primary.calls['put'] ?? 0).toBe(puts);
  });

  it('keeps its mark when its place is spelled another way (the same store), rewrites the body and keeps the old place as a retired member', async () => {
    const before = await stateOf(b, 0);
    const pool = poolWith({ endpoint: 'https://primary-two.example.com' }, b.primary);
    expect(await pool.startPrimary()).toBe('ready');
    const after = await stateOf(b, 0);
    expect(after['mark']).toBe(before['mark']);
    expect(after['places_hash']).not.toBe(before['places_hash']);
    const key = storageMarkKey(pool.view()!.deploymentId, after['mark'] as string);
    expect(markBody(b.primary, 'media', key)).toEqual({ v: 1, places: after['places_hash'] });
    const { rows } = await b.db.admin.query<{ id: number; status: number; location: { source: string; reason: string } }>(
      `SELECT id, status, location FROM storage_members WHERE location->>'source' = 'env-old' ORDER BY id`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 5, location: { source: 'env-old', reason: 'place_changed' } });
    expect(JSON.stringify((await stateOf(b, rows[0]!.id))['notice'])).toContain('place_changed');
    expect(pool.view()!.members.get(rows[0]!.id)?.source).toBe('retired');
  });

  it('writes a new mark when the store moved (its mark is not at the new place), and the old place owes what member 0 owed', async () => {
    const user = await person(b);
    const p = await photo(b, user);
    await deletePhoto(b.pg, user, p, 0);
    const before = await stateOf(b, 0);
    const moved = new ControlledStorage();
    const pool = poolWith({ endpoint: 'https://primary-three.example.com', privateBucket: 'uploads3', mediaBucket: 'media3' }, moved);
    expect(await pool.startPrimary()).toBe('ready');
    const after = await stateOf(b, 0);
    expect(after['mark']).not.toBe(before['mark']);
    const key = storageMarkKey(pool.view()!.deploymentId, after['mark'] as string);
    expect(moved.has('uploads3', key)).toBe(true);
    expect(moved.has('media3', key)).toBe(true);
    const { rows } = await b.db.admin.query<{ id: number }>(`SELECT id FROM storage_members WHERE location->>'reason' = 'moved'`);
    expect(rows).toHaveLength(1);
    const owed = await b.db.admin.query<{ member_id: number }>(`SELECT member_id FROM storage_delete_targets WHERE photo_id = $1 ORDER BY member_id`, [p]);
    expect(owed.rows.map((r) => r.member_id)).toEqual([0, rows[0]!.id]);
  });
});

describe.skipIf(!hasDatabase || !hasRedis)('the Test, marks, the tick, the sweep and the lanes (PostgreSQL, Valkey, fake stores)', () => {
  let b: Bench;

  beforeAll(async () => {
    b = await bench();
    expect(await b.pool.startPrimary()).toBe('ready');
  }, 120_000);

  afterAll(async () => {
    await b?.close();
  });

  const failed = (steps: { step: string; ok: boolean; code?: string }[] | undefined) => (steps ?? []).filter((s) => !s.ok).map((s) => `${s.step}:${s.code ?? ''}`);

  // ─── the Test ───────────────────────────────────────────────────────────

  it('passes a fresh member\'s Test step by step: its mark written into both buckets, its settings version recorded, the pool\'s rev moved', async () => {
    const m = await addMember(b, {});
    await b.pool.refresh(true);
    const before = await rev(b);
    const cfg = Number((await b.redis.get(b.keys.configVersion())) ?? 0);
    const test = await runTest(b, m.id);
    expect(test.ok).toBe(true);
    expect(test.steps!.map((s) => s.step)).toEqual(['connect', 'versioning', 'objectLock', 'marks', 'places', 'dedicated', 'write', 'read', 'list', 'delete', 'gone', 'images', 'rate']);
    const state = await stateOf(b, m.id);
    const view = b.pool.view()!;
    expect(state['tested_version']).toBe(view.members.get(m.id)!.settingsVersion);
    expect(state['mark']).toMatch(/^[0-9a-f]{32}$/);
    const key = storageMarkKey(view.deploymentId, state['mark'] as string);
    expect(m.store.has(`priv${m.id}`, key)).toBe(true);
    expect(m.store.has(`med${m.id}`, key)).toBe(true);
    // The probe is gone from both buckets.
    expect(m.store.keys(`priv${m.id}`, 'st-probe/')).toEqual([]);
    expect(m.store.keys(`med${m.id}`, 'st-probe/')).toEqual([]);
    expect(await rev(b)).toBeGreaterThan(before);
    expect(Number(await b.redis.get(b.keys.configVersion()))).toBeGreaterThan(cfg);
    expect(state['last_test']).toMatchObject({ ok: true, dedicated: true });
  });

  it('takes a bucket holding this deployment\'s database backup copies for dedicated, and one holding another deployment\'s for not', async () => {
    const file = 'app-20261213T031700Z.dump.gpg';
    const ours = await addMember(b, {});
    const view = (await b.pool.refresh(true))!;
    await ours.store.inner.putObject(`priv${ours.id}`, `db/${view.deploymentId}/${file}`, Buffer.from('x'), { contentType: 'application/octet-stream' });
    expect((await runTest(b, ours.id)).ok).toBe(true);
    expect((await stateOf(b, ours.id))['last_test']).toMatchObject({ ok: true, dedicated: true });
    const theirs = await addMember(b, {});
    await b.pool.refresh(true);
    await theirs.store.inner.putObject(`priv${theirs.id}`, `db/${otherDeployment(view.deploymentId)}/${file}`, Buffer.from('x'), { contentType: 'application/octet-stream' });
    expect((await runTest(b, theirs.id)).ok).toBe(true);
    expect((await stateOf(b, theirs.id))['last_test']).toMatchObject({ ok: true, dedicated: false });
  });

  it('refuses a member whose buckets hold another deployment\'s mark', async () => {
    const m = await addMember(b, {});
    const view = (await b.pool.refresh(true))!;
    await m.store.inner.putObject(`med${m.id}`, storageMarkKey(otherDeployment(view.deploymentId), randomBytes(16).toString('hex')), Buffer.from('{"v":1}'), { contentType: 'application/json' });
    const test = await runTest(b, m.id);
    expect(test.ok).toBe(false);
    expect(failed(test.steps)).toContain('marks:foreign_deployment');
    expect((await stateOf(b, m.id))['tested_version']).toBeNull();
  });

  it('refuses a member that is another member\'s place under another name, and one that is the deployment store', async () => {
    const first = await mirror(b);
    const alias = await addMember(b, { endpoint: 'https://alias.example.com', buckets: [`priv${first.id}`, `med${first.id}`] });
    b.stores.set(alias.id, first.store);
    await b.pool.refresh(true);
    expect(failed((await runTest(b, alias.id)).steps)).toContain('marks:location_taken');

    const primaryAlias = await addMember(b, { buckets: ['uploads', 'media'] });
    b.stores.set(primaryAlias.id, b.primary);
    await b.pool.refresh(true);
    expect(failed((await runTest(b, primaryAlias.id)).steps)).toContain('marks:location_taken');
    // Neither wrote a mark of its own there.
    expect((await stateOf(b, alias.id))['mark']).toBeNull();
    expect((await stateOf(b, primaryAlias.id))['mark']).toBeNull();
  });

  it('refuses photos of ours in a member never turned on (another installation\'s), and reports a bucket that keeps versions', async () => {
    const m = await addMember(b, {});
    await b.pool.refresh(true);
    await m.store.inner.putObject(`med${m.id}`, photoVariantKey(b.ids.nextId(), 1, 320), Buffer.from('x'), { contentType: 'image/webp' });
    expect(failed((await runTest(b, m.id)).steps)).toEqual(['dedicated:foreign_data']);

    const v = await addMember(b, {});
    await b.pool.refresh(true);
    v.store.inner.versioning.set(`med${v.id}`, 'Enabled');
    const test = await runTest(b, v.id);
    expect(test.ok).toBe(false);
    expect(failed(test.steps)).toContain('versioning:versioning_on');
  });

  it('reports member_busy when every permit of the member is held', async () => {
    const m = await addMember(b, { concurrency: 1 });
    await b.pool.refresh(true);
    expect(await b.pool.lanes.semaphore.acquire(m.id, 'other', 1)).toBe(true);
    try {
      const test = await runTest(b, m.id);
      expect(failed(test.steps)).toEqual(['connect:member_busy']);
    } finally {
      await b.pool.lanes.semaphore.release(m.id, 'other');
    }
  }, 40_000);

  // ─── marks ──────────────────────────────────────────────────────────────

  it('writes a new mark only under the settings version the old one was seen with', async () => {
    const m = await mirror(b);
    const view = b.pool.view()!;
    const member = view.members.get(m.id)!;
    const old = member.mark!;
    for (const bucket of [`priv${m.id}`, `med${m.id}`]) await m.store.inner.deleteObject(bucket, storageMarkKey(view.deploymentId, old));
    expect(failed((await runTest(b, m.id)).steps)).toContain('marks:mark_missing');
    // Another settings version than the request's: refused.
    await expect(markJob(fakeJob('mark', { memberId: m.id, reason: 'reset', requestedAtMs: Date.now(), settingsVersion: 'other' }), b.context)).rejects.toThrow(StorageMarkRefused);
    // The mark was last seen under other settings: refused too.
    await b.db.admin.query(`UPDATE storage_member_state SET mark_seen_version = 'older' WHERE member_id = $1`, [m.id]);
    await expect(markJob(fakeJob('mark', { memberId: m.id, reason: 'reset', requestedAtMs: Date.now(), settingsVersion: member.settingsVersion }), b.context)).rejects.toMatchObject({ code: 'credentials_changed' });
    await b.db.admin.query(`UPDATE storage_member_state SET mark_seen_version = $2 WHERE member_id = $1`, [m.id, member.settingsVersion]);
    expect(await markJob(fakeJob('mark', { memberId: m.id, reason: 'reset', requestedAtMs: Date.now(), settingsVersion: member.settingsVersion }), b.context)).toEqual({ outcome: 'written', memberId: m.id });
    const state = await stateOf(b, m.id);
    expect(state['mark']).not.toBe(old);
    expect(m.store.has(`med${m.id}`, storageMarkKey(view.deploymentId, state['mark'] as string))).toBe(true);
    // Readiness is voided: a full sync walk is owed.
    expect(state['synced_at']).toBeNull();
    expect(state['walk_needed_at']).not.toBeNull();
    expect((await runTest(b, m.id)).ok).toBe(true);
  });

  // ─── the tick ───────────────────────────────────────────────────────────

  it('ticks in two statements, waking due delete chains and starting the walks members owe', async () => {
    await drainQueues(b);
    // A member with a repair set, one never synced, one whose repair set was lost (dirty_at without entries).
    const repair = await mirror(b);
    const fresh = await mirror(b);
    const lost = await mirror(b);
    await b.db.admin.query(`UPDATE storage_member_state SET synced_at = now(), synced_from = 0 WHERE member_id IN (SELECT id FROM storage_members WHERE status = 2)`);
    await b.db.admin.query(`UPDATE storage_member_state SET synced_at = NULL WHERE member_id = $1`, [fresh.id]);
    await b.db.admin.query(`UPDATE storage_member_state SET dirty_at = now(), dirty_reason = 1 WHERE member_id = $1`, [lost.id]);
    await b.pool.lanes.repair.add(repair.id, [{ photoId: b.ids.nextId(), blobVer: 1 }]);
    await b.db.admin.query(`UPDATE storage_member_state SET dirty_at = now(), dirty_reason = 1 WHERE member_id = $1`, [repair.id]);
    // A delete due on the primary and the mirror.
    const user = await person(b);
    const p = await photo(b, user);
    await copy(b, repair.id, p);
    await deletePhoto(b.pg, user, p, 0);
    // A health record: the last good call of the fresh member.
    await b.redis.hset(b.keys.storageHealth(fresh.id), 'okAt', String(Date.now()), 'okVersion', b.pool.view()!.members.get(fresh.id)!.settingsVersion);
    await b.redis.del(b.keys.jobLease('storage-tick'));

    const { result, tally } = await statementCounter.measure(() => tickJob(b.context));
    expect(result).toMatchObject({ outcome: 'ticked' });
    // storageTick and storageTickHeads, plus the lost repair set's one mark.
    expect(tally.statements).toBe(3);
    const jobs = await queued(b, 'storage');
    const walks = jobs.filter((j) => j.name === 'walk');
    expect(walks.find((j) => j.data['memberId'] === repair.id)?.data['mode']).toBe('repair');
    expect(walks.find((j) => j.data['memberId'] === fresh.id)?.data['mode']).toBe('sync');
    expect(walks.find((j) => j.data['memberId'] === lost.id)?.data['mode']).toBe('sync');
    const wakes = jobs.filter((j) => j.name === 'delete').map((j) => j.data['memberId']);
    expect(wakes).toEqual(expect.arrayContaining([0, repair.id]));
    const lostState = await stateOf(b, lost.id);
    expect(lostState['walk_needed_at']).not.toBeNull();
    expect(lostState['walk_reason']).toBe(3);
    expect((await stateOf(b, fresh.id))['last_ok_at']).not.toBeNull();

    // A second tick inside the lease is a no-op; a quiet one is two statements.
    expect(await tickJob(b.context)).toEqual({ outcome: 'skipped', leased: false });
    await b.redis.del(b.keys.jobLease('storage-tick'));
    for (const id of [repair.id, fresh.id, lost.id]) await b.redis.set(b.keys.storageWalkLease(id), 'busy', 'PX', 60_000);
    const quiet = await statementCounter.measure(() => tickJob(b.context));
    expect(quiet.tally.statements).toBe(2);
    for (const id of [repair.id, fresh.id, lost.id]) await b.redis.del(b.keys.storageWalkLease(id));
  });

  // ─── the sweep ──────────────────────────────────────────────────────────

  it('sweeps probes older than an hour by their proof and keeps younger ones', async () => {
    const m = await mirror(b);
    const stale = storageProbeKey(Date.now() - 2 * 3_600_000, 'abcdefghijklmnop');
    const young = storageProbeKey(Date.now() - 60_000, 'qrstuvwxyzabcdef');
    for (const key of [stale, young]) await m.store.inner.putObject(`priv${m.id}`, key, Buffer.from('p'), { contentType: 'application/octet-stream' });
    expect(await sweepJob(fakeJob('sweep', { memberId: m.id, run: 0 }), b.context)).toEqual({ outcome: 'swept', deleted: 1, stuck: 0 });
    expect(m.store.has(`priv${m.id}`, stale)).toBe(false);
    expect(m.store.has(`priv${m.id}`, young)).toBe(true);
    expect((await stateOf(b, m.id))['last_sweep']).toMatchObject({ ok: true, tmpStuck: 0 });
  });

  // ─── the lanes ──────────────────────────────────────────────────────────

  it('lets a healthy member copy while another never answers (each member has its own permits and its own timeout)', async () => {
    const stuck = await mirror(b, { timeoutMs: 1_000 });
    const healthy = await mirror(b);
    const user = await person(b);
    const p = await photo(b, user);
    stuck.store.blackhole = true;
    const started = Date.now();
    const hanging = copy(b, stuck.id, p);
    const done = await copy(b, healthy.id, p);
    const healthyMs = Date.now() - started;
    expect(done).toEqual({ outcome: 'copied' });
    expect(healthyMs).toBeLessThan(900);
    // The stuck member's copy ends at its own timeout, in its repair set.
    expect(await hanging).toEqual({ outcome: 'deferred', reason: 'failed' });
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    expect((await b.pool.lanes.repair.sample(stuck.id, 10)).map((e) => e.photoId)).toEqual([p]);
    // Its own timeout is a connection failure: the breaker counts it and the health record gets its failure time.
    expect((await b.pool.lanes.breaker.read(stuck.id)).fails).toBeGreaterThanOrEqual(1);
    await expect.poll(async () => (await b.pool.lanes.health(stuck.id)).failAtMs).not.toBeNull();
    expect((await b.pool.lanes.breaker.read(healthy.id)).fails).toBe(0);
    stuck.store.blackhole = false;
  }, 30_000);
});
