import { createHash, randomBytes } from 'node:crypto';
import { deletePhoto, statementCounter } from '@app/db';
import { ProviderError, photoVariantKey, storageMarkKey, type StorageCallOptions, type StoredObjectInfo } from '@app/shared/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkJob, heldCheck } from '../../src/storage/check.js';
import { hasDatabase } from '../db.js';
import { hasRedis } from '../support.js';
import { bench, copy, drainQueues, fakeJob, hold, mirror, person, photo, queued, release, runTest, stateOf, type Bench } from './support.js';

/**
 * Regressions of the second review round (St1): the held check stopping at
 * its run's end inside a page (a normal stop, resumed by the next run, each
 * missing copy counted once), and the deployment store's `location_conflict`
 * notice (cleared by the next check or Test that finds its place clean, and
 * naming the members whose marks are there).
 */

const SIZES = [320, 640, 1080] as const;

describe.skipIf(!hasDatabase || !hasRedis)('St1 review round 2 (PostgreSQL, Valkey, fake stores)', () => {
  let b: Bench;

  beforeAll(async () => {
    b = await bench();
    expect(await b.pool.startPrimary()).toBe('ready');
  }, 120_000);

  beforeEach(async () => {
    await drainQueues(b);
    // Each test sees only its own held heads.
    await b.db.admin.query(`UPDATE legal_holds SET released_at = now() WHERE released_at IS NULL`);
  });

  afterAll(async () => {
    await b?.close();
  });

  /** The SHA-256 record of a photo's variants on the primary now (what the ledger keeps for a held head). */
  const primaryHashes = (photoId: string): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const size of SIZES) {
      const body = b.primary.inner.objects.get(`media/${photoVariantKey(photoId, 1, size)}`)?.body;
      if (body) out[String(size)] = createHash('sha256').update(body).digest('hex');
    }
    return out;
  };

  /** Held people's photos (six to a person), deleted: held kind-1 heads with their SHA-256 records, in id order. */
  async function heldPhotos(count: number, before?: (photos: string[]) => Promise<void>): Promise<{ release: () => Promise<void>; photos: string[] }> {
    const owners: string[] = [];
    const photos: string[] = [];
    for (let i = 0; i < count; i += 1) {
      if (i % 6 === 0) owners.push(await person(b));
      photos.push(await photo(b, owners[owners.length - 1]!));
    }
    await before?.(photos);
    const holds: string[] = [];
    for (const owner of owners) holds.push(await hold(b, owner));
    for (const [i, p] of photos.entries()) expect(await deletePhoto(b.pg, owners[Math.floor(i / 6)]!, p, 0)).toMatchObject({ kind: 'deleted' });
    for (const p of photos) await b.db.admin.query(`UPDATE storage_deletes SET sha256 = $2 WHERE photo_id = $1`, [p, JSON.stringify(primaryHashes(p))]);
    return {
      photos,
      release: async () => {
        for (const id of holds) await release(b, id);
      },
    };
  }

  /** Wraps the primary's HEAD (restored by the returned function). */
  function onPrimaryHead(fn: (bucket: string, key: string) => void): () => void {
    const original = b.primary.headObject.bind(b.primary);
    b.primary.headObject = async (bucket: string, key: string, options?: StorageCallOptions): Promise<StoredObjectInfo | null> => {
      fn(bucket, key);
      return original(bucket, key, options);
    };
    return () => {
      b.primary.headObject = original;
    };
  }

  const noticesOf = async (memberId: number): Promise<{ code: string; count?: number; members?: number[] }[]> => {
    const raw = (await stateOf(b, memberId))['notice'];
    return (Array.isArray(raw) ? raw : raw ? [raw] : []) as { code: string; count?: number; members?: number[] }[];
  };

  // ─── the held check (#1) ────────────────────────────────────────────────

  it('a held check cut inside a page stops normally: its sample is recorded, the next run goes on after the heads finished in order, each missing copy is counted once, and heldCheckedAt is written once the last head is seen (review r2 #1)', async () => {
    const m = await mirror(b);
    const { release: releaseHolds, photos } = await heldPhotos(12, async (photos) => {
      expect((await copy(b, m.id, photos[5]!)).outcome).toBe('copied');
    });
    // Two heads miss a copy nothing can restore; one misses a copy the mirror holds.
    for (const p of [photos[2]!, photos[8]!]) await b.primary.inner.deleteObject('media', photoVariantKey(p, 1, 640));
    await b.primary.inner.deleteObject('media', photoVariantKey(photos[5]!, 1, 320));

    // Another worker process runs the day's check and starts to stop during its tenth HEAD of a held copy: the calls
    // in flight are cut (each fake call waits a little and honours its signal), and no head is started after that.
    const other = b.sibling('storage-test-other');
    const held = new Set(photos.flatMap((p) => SIZES.map((size) => photoVariantKey(p, 1, size))));
    let heads = 0;
    const restore = onPrimaryHead((bucket, key) => {
      if (bucket === 'media' && held.has(key) && (heads += 1) === 10) other.stopping();
    });
    b.primary.delayMs = 5;
    let first: Awaited<ReturnType<typeof checkJob>>;
    try {
      first = await checkJob(fakeJob('check', { memberId: 0, run: 0 }), { ...b.context, services: { ...b.context.services, storage: other } });
    } finally {
      restore();
      b.primary.delayMs = 0;
      await other.close();
    }
    expect(first).toMatchObject({ outcome: 'checked' });

    // A normal stop: the continuation is queued from the last head of the leading run of finished heads.
    const next = (await queued(b, 'storage')).find((j) => j.name === 'check' && j.data['held']);
    expect(next?.data['run']).toBe(1);
    const progress = next!.data['held'] as { after: string | null; missing: number; restored: number };
    const seen = (p: string) => progress.after !== null && BigInt(p) <= BigInt(progress.after);
    expect(progress.after === null || photos.includes(progress.after)).toBe(true);
    expect(seen(photos[11]!)).toBe(false);
    expect(first.heldMissing).toBe([photos[2]!, photos[8]!].filter(seen).length);
    expect(progress.missing).toBe(first.heldMissing);
    // The run's sample is recorded; the held check is not done, so there is no heldCheckedAt yet (and no notice).
    const cut = (await stateOf(b, 0))['last_check'] as Record<string, unknown>;
    expect(cut['at']).toEqual(expect.any(Number));
    expect(cut['heldCheckedAt']).toBeUndefined();
    expect((await noticesOf(0)).map((n) => n.code)).not.toContain('held_missing');

    // The next run sees the rest: every missing copy counted once, the restorable one restored once and audited once.
    const second = await checkJob(fakeJob('check', next!.data), b.context);
    expect(second).toMatchObject({ outcome: 'checked', heldMissing: 2, heldRestored: 1 });
    expect((await queued(b, 'storage')).filter((j) => j.name === 'check' && j.data['held'] && j.id !== next!.id)).toEqual([]);
    expect(((await stateOf(b, 0))['last_check'] as { heldCheckedAt?: number }).heldCheckedAt).toBeGreaterThan(0);
    expect((await noticesOf(0)).find((n) => n.code === 'held_missing')).toMatchObject({ count: 2 });
    expect(b.primary.has('media', photoVariantKey(photos[5]!, 1, 320))).toBe(true);
    const { rows } = await b.db.admin.query<{ detail: Record<string, unknown> }>(`SELECT detail FROM audit_log WHERE action = 'storage.held_restore'`);
    expect(rows.map((r) => r.detail)).toEqual([{ source: m.id, count: 1 }]);
    await releaseHolds();
  }, 60_000);

  it('a held check starts no head with too little of its run left, and the next run goes on from the last head finished (review r2 #1)', async () => {
    const { release: releaseHolds, photos } = await heldPhotos(8);
    await b.primary.inner.deleteObject('media', photoVariantKey(photos[6]!, 1, 1080));
    const view = b.pool.view()!;
    let heads = 0;
    const restore = onPrimaryHead(() => {
      heads += 1;
    });
    let first: Awaited<ReturnType<typeof heldCheck>>;
    try {
      first = await heldCheck(b.pool, view, b.context, new AbortController().signal, () => (heads < 6 ? 60_000 : 0));
    } finally {
      restore();
    }
    // Heads in flight finish; none starts after the run is nearly over.
    expect(first.complete).toBe(false);
    expect(first.after).not.toBeNull();
    expect(photos.indexOf(first.after!)).toBeLessThan(6);
    expect(first.missing).toBe(0);
    const second = await heldCheck(b.pool, view, b.context, new AbortController().signal, () => 60_000, first);
    expect(second).toMatchObject({ complete: true, missing: 1, startedAtMs: first.startedAtMs });
    await releaseHolds();
  });

  it('a call failing inside a held check ends it with that error, after the heads in flight are done and their restores audited (review r2 #1)', async () => {
    const m = await mirror(b);
    const { release: releaseHolds, photos } = await heldPhotos(2, async (photos) => {
      expect((await copy(b, m.id, photos[0]!)).outcome).toBe('copied');
    });
    await b.primary.inner.deleteObject('media', photoVariantKey(photos[0]!, 1, 640));
    const failing = new Set(SIZES.map((size) => photoVariantKey(photos[1]!, 1, size)));
    const restore = onPrimaryHead((_bucket, key) => {
      if (failing.has(key)) throw new ProviderError('s3', 'head 500 InternalError', { status: 500, retryable: true, code: 'InternalError' });
    });
    try {
      await expect(heldCheck(b.pool, b.pool.view()!, b.context, new AbortController().signal, () => 60_000)).rejects.toThrow('InternalError');
    } finally {
      restore();
    }
    expect(b.primary.has('media', photoVariantKey(photos[0]!, 1, 640))).toBe(true);
    const { rows } = await b.db.admin.query<{ detail: Record<string, unknown> }>(`SELECT detail FROM audit_log WHERE action = 'storage.held_restore' AND (detail->>'source')::int = $1`, [m.id]);
    expect(rows.map((r) => r.detail)).toEqual([{ source: m.id, count: 1 }]);
    await releaseHolds();
  });

  // ─── the deployment store's place (#2) ─────────────────────────────────

  it('the deployment store\'s location_conflict names the member whose mark is at its place, names none for a foreign mark, and is cleared by the next start, daily check or Test that finds its place clean (review r2 #2)', async () => {
    const m = await mirror(b);
    const view = b.pool.view()!;
    const mark = (await stateOf(b, m.id))['mark'] as string;
    const body = new TextEncoder().encode(JSON.stringify({ v: 1 }));
    const alias = storageMarkKey(view.deploymentId, mark);
    const foreign = storageMarkKey(randomBytes(16).toString('hex'), randomBytes(16).toString('hex'));
    const conflict = async () => (await noticesOf(0)).find((n) => n.code === 'location_conflict');
    const check = async () => expect(await checkJob(fakeJob('check', { memberId: 0, run: 0 }), b.context)).toMatchObject({ outcome: 'checked' });

    // The mirror's mark at the deployment store's place (an alias of it): the start refuses and names the mirror.
    await b.primary.inner.putObject('media', alias, body, { contentType: 'application/json' });
    expect(await b.pool.startPrimary()).toBe('conflict');
    expect(await conflict()).toMatchObject({ members: [m.id] });
    // Gone again: the next start clears the notice.
    await b.primary.inner.deleteObject('media', alias);
    expect(await b.pool.startPrimary()).toBe('ready');
    expect(await conflict()).toBeUndefined();

    // The daily check sets it the same way, and a foreign deployment's mark beside it names nobody.
    await b.primary.inner.putObject('media', alias, body, { contentType: 'application/json' });
    await check();
    expect(await conflict()).toMatchObject({ members: [m.id] });
    await b.primary.inner.putObject('uploads', foreign, body, { contentType: 'application/json' });
    await check();
    expect((await conflict())?.members).toBeUndefined();
    expect(await conflict()).toBeDefined();
    // Both gone: the next daily check clears it (no worker restart).
    await b.primary.inner.deleteObject('media', alias);
    await b.primary.inner.deleteObject('uploads', foreign);
    await check();
    expect(await conflict()).toBeUndefined();

    // A panel member holding one of the deployment store's places is named too, and the notice goes with it.
    const { rows } = await b.db.admin.query<{ place: string }>(`SELECT place FROM storage_places WHERE member_id = 0 AND role = 2`);
    const place = rows[0]!.place;
    await b.db.admin.query(`UPDATE storage_places SET member_id = $2 WHERE place = $1`, [place, m.id]);
    await b.pool.refresh(true);
    await check();
    expect(await conflict()).toMatchObject({ members: [m.id] });
    await b.db.admin.query(`UPDATE storage_places SET member_id = 0 WHERE place = $1`, [place]);
    await b.pool.refresh(true);
    await check();
    expect(await conflict()).toBeUndefined();

    // A Test of the deployment store reads its place the same way: it sets the notice, and a later one clears it.
    await b.primary.inner.putObject('media', alias, body, { contentType: 'application/json' });
    const failed = await runTest(b, 0);
    expect(failed.steps?.find((s) => s.step === 'marks')).toMatchObject({ ok: false, code: 'location_taken' });
    expect(await conflict()).toMatchObject({ members: [m.id] });
    await b.primary.inner.deleteObject('media', alias);
    const passed = await runTest(b, 0);
    expect(passed.steps?.find((s) => s.step === 'marks')).toMatchObject({ ok: true });
    expect(await conflict()).toBeUndefined();
    // Its last notice cleared, the column is empty again (no entry is left behind by a clear).
    expect((await stateOf(b, 0))['notice']).toBeNull();
  }, 60_000);

  it('a daily check that finds a member\'s place clean clears its stale location_conflict within its two statements, keeping its other notices (review r2 #2)', async () => {
    const m = await mirror(b);
    await b.db.admin.query(`UPDATE storage_member_state SET notice = $2::jsonb WHERE member_id = $1`, [
      m.id,
      JSON.stringify([{ code: 'location_conflict', at: 1 }, { code: 'orphan_brake', at: 2, count: 3 }]),
    ]);
    const { result, tally } = await statementCounter.measure(() => checkJob(fakeJob('check', { memberId: m.id, run: 0 }), b.context));
    expect(result).toMatchObject({ outcome: 'checked' });
    // The sample and the record (the plan's two per member per day): the clear rides the record.
    expect(tally.statements).toBe(2);
    expect((await stateOf(b, m.id))['notice']).toEqual([{ code: 'orphan_brake', at: 2, count: 3 }]);
  });
});
