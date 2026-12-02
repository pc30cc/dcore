import { STORAGE_REQUEST_ALTERED } from '@app/shared';
import {
  PHOTO_VARIANT_CACHE_CONTROL,
  PHOTO_VARIANT_MIME,
  ProviderError,
  newStorageWalkId,
  photoVariantKey,
  storageImageProbeKey,
  storageMarkKey,
  storageNameTime,
  type RepairEntry,
} from '@app/shared/server';
import pino from 'pino';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { toRepairSet, variantPutOptions } from '../../src/storage/copy.js';
import { COPY_FAILURE_MESSAGE, CopyFailureLog, copyFailureFacts, copyStep } from '../../src/storage/failures.js';
import { BREAKER_OPENED_MESSAGE } from '../../src/storage/lanes.js';
import { deleteWithProof } from '../../src/storage/members.js';
import { sweepJob } from '../../src/storage/sweep.js';
import { refusesForRate } from '../../src/storage/test.js';
import { walkJob } from '../../src/storage/walk.js';
import { hasDatabase } from '../db.js';
import { hasRedis } from '../support.js';
import { ENDPOINT, addMember, bench, copy, fakeJob, mirror, person, photo, runTest, stateOf, turnOn, type Bench } from './support.js';

/**
 * The Test's `images` step (the copy's own calls on a photo-named probe) and
 * the warn lines of failing copies. An address in front of a bucket that
 * breaks signed requests for image names (a CDN forwarding a signed HEAD of a
 * `.webp` key as a GET) passes every plain probe while every copy is refused:
 * the step names it `request_altered`, so such a store is never turned on:
 * at once for a HEAD refused while a plain name's HEAD answers 404 (such a
 * front may alter only some HEADs), and for an answer about the deleted probe
 * while its plain twin is proven gone (a caching front). Only then: a key
 * refused the action on plain names too (no ListBucket included), ArvanCloud's
 * refusal that does not repeat (its rate limit), a store that keeps deleted
 * keys readable and an address the build derives keep their own code.
 * Copies that fail write one warn line (per member and minute for jobs,
 * the minute's held ones at its end; per run for walks), and the breaker's
 * opening writes one whatever reported it, naming no key, photo, account,
 * address or secret.
 */

type Line = Record<string, unknown> & { msg?: string };

const lines: Line[] = [];
const log = pino({ level: 'warn' }, { write: (chunk: string) => void lines.push(JSON.parse(chunk) as Line) });

const copyLines = () => lines.filter((l) => l.msg === COPY_FAILURE_MESSAGE);
const breakerLines = () => lines.filter((l) => l.msg === BREAKER_OPENED_MESSAGE);
const PLAIN_STEPS = ['marks', 'places', 'dedicated', 'write', 'read', 'list', 'delete', 'gone'];

describe.skipIf(!hasDatabase || !hasRedis)('the Test\'s photo-named step and the failing copies\' log lines (PostgreSQL, Valkey, fake stores)', () => {
  let b: Bench;

  beforeAll(async () => {
    b = await bench({ log });
    expect(await b.pool.startPrimary()).toBe('ready');
  }, 120_000);

  afterAll(async () => {
    await b?.close();
  });

  beforeEach(() => {
    lines.length = 0;
  });

  const step = (result: Awaited<ReturnType<typeof runTest>>, name: string) => result.steps?.find((s) => s.step === name);
  /** The keys of photo-named probes a store was sent a PUT for, with their headers. */
  const imagePuts = (store: { putHeaders: Map<string, { contentType: string; cacheControl: string | undefined }> }) =>
    [...store.putHeaders.entries()].filter(([key]) => /\/st-probe\/[0-9a-z]+-[A-Za-z0-9]{16}\.webp$/.test(key));

  it('passes an address that answers photo-named calls like any other, sending the copy\'s own headers, in the media bucket only', async () => {
    const m = await addMember(b, {});
    await b.pool.refresh(true);
    const result = await runTest(b, m.id);
    expect(result.ok).toBe(true);
    expect(result.steps!.map((s) => s.step)).toEqual(['connect', 'versioning', 'objectLock', 'marks', 'places', 'dedicated', 'write', 'read', 'list', 'delete', 'gone', 'images', 'rate']);
    expect(step(result, 'images')).toMatchObject({ ok: true });
    const puts = imagePuts(m.store);
    expect(puts.map(([key]) => key.split('/')[0])).toEqual([`med${m.id}`]);
    expect(puts[0]![1]).toEqual({ contentType: PHOTO_VARIANT_MIME, cacheControl: PHOTO_VARIANT_CACHE_CONTROL });
    // Deleted and proven gone: no probe is left in either bucket.
    expect(m.store.keys(`med${m.id}`, 'st-probe/')).toEqual([]);
    expect(m.store.keys(`priv${m.id}`, 'st-probe/')).toEqual([]);

    // The same headers as a copy's PUT of a variant.
    await turnOn(b, m.id);
    await b.pool.refresh(true);
    const p = await photo(b, await person(b));
    expect(await copy(b, m.id, p)).toEqual({ outcome: 'copied' });
    expect(m.store.putHeaders.get(`med${m.id}/${photoVariantKey(p, 1, 1080)}`)).toEqual(puts[0]![1]);
  });

  it('sends an encrypted member\'s probe as opaque bytes without a cache header, as its copies are sent', async () => {
    const m = await addMember(b, { encrypt: true });
    await b.pool.refresh(true);
    const result = await runTest(b, m.id);
    expect(step(result, 'images')).toMatchObject({ ok: true });
    const puts = imagePuts(m.store);
    expect(puts).toHaveLength(1);
    expect(puts[0]![1]).toEqual({ contentType: 'application/octet-stream', cacheControl: undefined });
    expect(puts[0]![1]).toEqual(variantPutOptions({ encrypt: true }));
  });

  for (const mode of ['missing', 'all'] as const) {
    it(`fails with request_altered an address whose HEAD of a ${mode === 'missing' ? 'missing ' : ''}photo-named key is refused (a CDN in front), while every plain step passes`, async () => {
      const m = await addMember(b, {});
      m.store.alterImages = mode;
      await b.pool.refresh(true);
      const result = await runTest(b, m.id);
      expect(result.ok).toBe(false);
      expect(step(result, 'images')).toMatchObject({ ok: false, code: STORAGE_REQUEST_ALTERED });
      for (const name of PLAIN_STEPS) expect(step(result, name), name).toMatchObject({ ok: true });
      // A failed Test records no tested version: copies wait and the store is not turned on.
      const state = await stateOf(b, m.id);
      expect(state['tested_version']).toBeNull();
      expect(state['last_test']).toMatchObject({ ok: false });
      expect((state['last_test'] as { steps: { step: string; code?: string }[] }).steps).toContainEqual(expect.objectContaining({ step: 'images', ok: false, code: STORAGE_REQUEST_ALTERED }));
      // The 403s of the altered requests are not a rate limit: no "Throttled" line under it.
      expect(state['last_test']).not.toHaveProperty('rateCodes');
      expect(b.pool.view()!.members.get(m.id)!.testedVersion).not.toBe(b.pool.view()!.members.get(m.id)!.settingsVersion);
      // The copy's first call failed before any PUT, and nothing is left behind.
      if (mode === 'missing') expect(imagePuts(m.store)).toEqual([]);
      expect(m.store.keys(`med${m.id}`, 'st-probe/')).toEqual([]);
    });
  }

  it('keeps the plain code when plain names are refused too (no request_altered for keys that are simply refused)', async () => {
    const m = await addMember(b, {});
    m.store.failing = { code: 'AccessDenied', status: 403 };
    m.store.failOn = new Set(['head']);
    await b.pool.refresh(true);
    const result = await runTest(b, m.id);
    expect(result.ok).toBe(false);
    expect(step(result, 'images')).toMatchObject({ ok: false, code: 'auth' });
    // Those 403s stay listed.
    expect((await stateOf(b, m.id))['last_test']).toMatchObject({ rateCodes: ['accessdenied'] });
  });

  for (const op of ['put', 'delete'] as const) {
    it(`keeps auth for a key refused only ${op === 'put' ? 'PutObject' : 'DeleteObject'}: the same call on a plain name is refused too, so the address is not blamed`, async () => {
      const m = await addMember(b, {});
      m.store.failing = { code: 'AccessDenied', status: 403 };
      m.store.failOn = new Set([op]);
      await b.pool.refresh(true);
      const before = m.store.calls[op] ?? 0;
      const result = await runTest(b, m.id);
      expect(result.ok).toBe(false);
      expect(step(result, op === 'put' ? 'places' : 'delete')).toMatchObject({ ok: false, code: 'auth' });
      expect(step(result, 'images')).toMatchObject({ ok: false, code: 'auth' });
      expect(result.steps!.some((s) => s.code === STORAGE_REQUEST_ALTERED)).toBe(false);
      expect((m.store.calls[op] ?? 0) - before).toBeGreaterThan(0);
      m.store.failing = null;
      m.store.failOn = null;
    });
  }

  it('goes on when ArvanCloud\'s refusal of a photo-named HEAD does not repeat (its rate limit answers 403), and records no request_altered', async () => {
    const m = await addMember(b, { type: 'arvan', endpoint: 'https://s3.limit.example.com' });
    m.store.alterImages = 'once';
    await b.pool.refresh(true);
    const result = await runTest(b, m.id);
    expect(m.store.alterImages).toBeNull();
    expect(step(result, 'images')).toMatchObject({ ok: true });
    expect(result.ok).toBe(true);
    expect(m.store.keys(`med${m.id}`, 'st-probe/')).toEqual([]);
  });

  // ─── a front that alters only some HEADs, or answers from a cache ─────────

  it('reads request_altered at once when the HEAD of a missing photo-named probe is refused on the first try only while the plain HEAD answers 404, and keeps no rate code from it', async () => {
    const m = await addMember(b, {});
    m.store.alterImages = 'once';
    await b.pool.refresh(true);
    const heads = m.store.calls['head'] ?? 0;
    const result = await runTest(b, m.id);
    // The refusal was used up by the first HEAD; a repeat would have passed, so none decides it.
    expect(m.store.alterImages).toBeNull();
    expect(result.ok).toBe(false);
    expect(step(result, 'images')).toMatchObject({ ok: false, code: STORAGE_REQUEST_ALTERED });
    for (const name of PLAIN_STEPS) expect(step(result, name), name).toMatchObject({ ok: true });
    // The step stopped at the copy's first call: no PUT of the probe.
    expect(imagePuts(m.store)).toEqual([]);
    const state = await stateOf(b, m.id);
    expect(state['tested_version']).toBeNull();
    // The altered 403 is not a rate limit: no "Throttled: accessdenied" line.
    expect(state['last_test']).not.toHaveProperty('rateCodes');
    // The image probe's HEAD and the plain control's HEAD, and the plain steps' own (gone: 2 per bucket; places: none here).
    expect((m.store.calls['head'] ?? 0) - heads).toBe(6);
  });

  it('reads request_altered when a caching front answers the HEAD of the deleted photo-named probe while its plain twin, deleted after it, is gone', async () => {
    const m = await addMember(b, {});
    m.store.cacheImages = true;
    await b.pool.refresh(true);
    const result = await runTest(b, m.id);
    expect(result.ok).toBe(false);
    expect(step(result, 'images')).toMatchObject({ ok: false, code: STORAGE_REQUEST_ALTERED });
    for (const name of PLAIN_STEPS) expect(step(result, name), name).toMatchObject({ ok: true });
    // The store itself holds neither the probe nor its twin: only the front's copy answers.
    expect(m.store.keys(`med${m.id}`, 'st-probe/')).toEqual([]);
    expect([...m.store.imageCache.keys()]).toHaveLength(1);
    const state = await stateOf(b, m.id);
    expect(state['tested_version']).toBeNull();
    expect(state['last_test']).not.toHaveProperty('rateCodes');
  });

  it('reads request_altered for the front seen live: some HEADs refused, GET answers cached', async () => {
    const m = await addMember(b, {});
    m.store.alterImages = 'once';
    m.store.cacheImages = true;
    await b.pool.refresh(true);
    const result = await runTest(b, m.id);
    expect(step(result, 'images')).toMatchObject({ ok: false, code: STORAGE_REQUEST_ALTERED });
    expect((await stateOf(b, m.id))['last_test']).not.toHaveProperty('rateCodes');
  });

  it('keeps not_proven, never request_altered, for a store that keeps deleted keys readable (the twin answers too)', async () => {
    const m = await addMember(b, {});
    m.store.keepDeleted = true;
    await b.pool.refresh(true);
    const result = await runTest(b, m.id);
    expect(result.ok).toBe(false);
    expect(step(result, 'gone')).toMatchObject({ ok: false, code: 'not_proven' });
    expect(step(result, 'images')).toMatchObject({ ok: false, code: 'not_proven' });
    expect(result.steps!.some((s) => s.code === STORAGE_REQUEST_ALTERED)).toBe(false);
    m.store.keepDeleted = false;
  });

  it('keeps not_proven, never request_altered, when the photo-named probe is found once after its DELETE and gone when asked again (a delete seen late)', async () => {
    const m = await addMember(b, {});
    m.store.slowImageDeletes = true;
    await b.pool.refresh(true);
    const result = await runTest(b, m.id);
    expect(step(result, 'images')).toMatchObject({ ok: false, code: 'not_proven' });
    for (const name of PLAIN_STEPS) expect(step(result, name), name).toMatchObject({ ok: true });
    expect(m.store.keys(`med${m.id}`, 'st-probe/')).toEqual([]);
  });

  it('keeps not_proven, never request_altered, when the photo-named probe still answers after its DELETE and the plain twin is never read back (replicas that agree late)', async () => {
    const m = await addMember(b, {});
    m.store.lateReplicas = true;
    await b.pool.refresh(true);
    const result = await runTest(b, m.id);
    expect(result.ok).toBe(false);
    for (const name of PLAIN_STEPS) expect(step(result, name), name).toMatchObject({ ok: true });
    // The twin's absence after its DELETE proves no delete when it was never seen first: no front is blamed.
    expect(step(result, 'images')).toMatchObject({ ok: false, code: 'not_proven' });
    expect(result.steps!.some((s) => s.code === STORAGE_REQUEST_ALTERED)).toBe(false);
    expect(m.store.keys(`med${m.id}`, 'st-probe/')).toEqual([]);
  });

  it('keeps ArvanCloud\'s rate-limit rule for its S3 address typed for another type: a photo-named HEAD refused once while the plain HEAD answers 404 is sent again, and the step passes', async () => {
    for (const type of ['generic', 'minio'] as const) {
      const m = await addMember(b, { type, endpoint: 'https://s3.ir-thr-at1.arvanstorage.ir' });
      m.store.alterImages = 'once';
      await b.pool.refresh(true);
      const result = await runTest(b, m.id);
      expect(m.store.alterImages, type).toBeNull();
      expect(step(result, 'images'), type).toMatchObject({ ok: true });
      expect(result.ok, type).toBe(true);
      expect(m.store.keys(`med${m.id}`, 'st-probe/'), type).toEqual([]);
    }
    // A refusal that repeats there still reads request_altered.
    const every = await addMember(b, { type: 'generic', endpoint: 'https://s3.ir-thr-at1.arvanstorage.ir' });
    every.store.alterImages = 'all';
    await b.pool.refresh(true);
    expect(step(await runTest(b, every.id), 'images')).toMatchObject({ ok: false, code: STORAGE_REQUEST_ALTERED });
  });

  it('keeps auth, never request_altered, for a key without ListBucket (the HEAD of any missing key is refused, the plain control too)', async () => {
    const m = await addMember(b, {});
    m.store.headMissingRefused = true;
    await b.pool.refresh(true);
    const result = await runTest(b, m.id);
    expect(result.ok).toBe(false);
    expect(step(result, 'gone')).toMatchObject({ ok: false, code: 'auth' });
    expect(step(result, 'images')).toMatchObject({ ok: false, code: 'auth' });
    expect(result.steps!.some((s) => s.code === STORAGE_REQUEST_ALTERED)).toBe(false);
    // Those 403s are the key's own: they stay listed.
    expect((await stateOf(b, m.id))['last_test']).toMatchObject({ rateCodes: ['accessdenied'] });
  });

  it('never blames an address the build derives for an answer from a cache (not_proven)', async () => {
    const m = await addMember(b, { type: 'arvan' });
    m.store.cacheImages = true;
    await b.pool.refresh(true);
    const result = await runTest(b, m.id);
    expect(step(result, 'images')).toMatchObject({ ok: false, code: 'not_proven' });
  });

  it('never blames an address the build derives (ArvanCloud\'s own S3 address); the same refusals at an ArvanCloud address typed in read request_altered', async () => {
    const derived = await addMember(b, { type: 'arvan' });
    derived.store.alterImages = 'all';
    await b.pool.refresh(true);
    expect(b.pool.detailsOf(derived.id)?.endpoint).toBeNull();
    const plain = await runTest(b, derived.id);
    expect(step(plain, 'images')).toMatchObject({ ok: false });
    expect(step(plain, 'images')!.code).not.toBe(STORAGE_REQUEST_ALTERED);
    for (const name of PLAIN_STEPS) expect(step(plain, name), name).toMatchObject({ ok: true });

    const typed = await addMember(b, { type: 'arvan', endpoint: 'https://s3.tier.example.com' });
    typed.store.alterImages = 'all';
    await b.pool.refresh(true);
    expect(b.pool.detailsOf(typed.id)?.endpoint).not.toBeNull();
    expect(step(await runTest(b, typed.id), 'images')).toMatchObject({ ok: false, code: STORAGE_REQUEST_ALTERED });
  });

  it('takes a leftover photo-named probe for a probe: the bucket stays dedicated and the sweep removes a stale one by its proof', async () => {
    const m = await addMember(b, {});
    const stale = storageImageProbeKey(Date.now() - 2 * 3_600_000, 'abcdefghijklmnop');
    const young = storageImageProbeKey(Date.now() - 60_000, 'qrstuvwxyzabcdef');
    expect(storageNameTime(stale)).toBeLessThan(Date.now() - 3_600_000);
    for (const bucket of [`priv${m.id}`, `med${m.id}`]) {
      for (const key of [stale, young]) await m.store.inner.putObject(bucket, key, Buffer.from('p'), { contentType: PHOTO_VARIANT_MIME });
    }
    await b.pool.refresh(true);
    const result = await runTest(b, m.id);
    expect(result.ok).toBe(true);
    expect((await stateOf(b, m.id))['last_test']).toMatchObject({ dedicated: true });
    await b.pool.refresh(true);
    expect(await sweepJob(fakeJob('sweep', { memberId: m.id, run: 0 }), b.context)).toEqual({ outcome: 'swept', deleted: 2, stuck: 0 });
    for (const bucket of [`priv${m.id}`, `med${m.id}`]) {
      expect(m.store.has(bucket, stale)).toBe(false);
      expect(m.store.has(bucket, young)).toBe(true);
    }
  });

  it('writes one warn line when a mirror\'s copies start failing and one when its breaker opens, naming no key, photo, account, address or secret', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const first = await photo(b, user);
    const second = await photo(b, user);
    // A CDN is put in front of the bucket after the store was turned on.
    m.store.alterImages = 'missing';
    await expect(copy(b, m.id, first, { attempts: 6 })).rejects.toThrow('copy failed: auth');
    expect(copyLines()).toEqual([expect.objectContaining({ memberId: m.id, source: 'job', code: 'auth', status: 403, stage: 'target_head', failed: 1, forGood: 0 })]);
    expect(breakerLines()).toEqual([expect.objectContaining({ memberId: m.id, code: 'auth', heard: 'auth' })]);
    // The breaker is open: the next copy goes to the repair set without a call, and no line is written.
    expect(await copy(b, m.id, second, { attempts: 6 })).toEqual({ outcome: 'deferred', reason: 'breaker' });
    expect(copyLines()).toHaveLength(1);
    expect(breakerLines()).toHaveLength(1);
    // Another failure within the minute (the breaker closed, a 500 on the PUT) is counted, not written.
    await b.pool.lanes.breaker.close(m.id);
    m.store.alterImages = null;
    m.store.failing = { code: 'InternalError', status: 500 };
    m.store.failOn = new Set(['put']);
    expect(await copy(b, m.id, second, { attempts: 6, attemptsMade: 5 })).toEqual({ outcome: 'deferred', reason: 'failed' });
    expect(copyLines()).toHaveLength(1);
    expect(breakerLines()).toHaveLength(1);
    m.store.failing = null;
    m.store.failOn = null;
    // The held failure is written when the minute ends (here: the process stopping), its last attempt counted.
    b.pool.copyFailures.flush();
    expect(copyLines()).toEqual([
      expect.objectContaining({ source: 'job', code: 'auth', failed: 1, forGood: 0 }),
      expect.objectContaining({ memberId: m.id, source: 'job', code: 'other', status: 500, stage: 'target_put', failed: 1, forGood: 1 }),
    ]);
    b.pool.copyFailures.flush();
    expect(copyLines()).toHaveLength(2);

    const text = JSON.stringify(lines);
    for (const secret of [first, second, user, new URL(ENDPOINT).hostname, `key-${m.id}`, `secret-${m.id}`, `med${m.id}`, `priv${m.id}`, 'p/', 'st-probe', '.webp']) {
      expect(text, secret).not.toContain(secret);
    }
  });

  it('writes one warn line per walk run however many of its copies fail, with their counts', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const photos = [await photo(b, user), await photo(b, user), await photo(b, user)];
    const entries: RepairEntry[] = photos.map((photoId) => ({ photoId, blobVer: 1 }));
    await toRepairSet(b.pool, m.id, entries);
    m.store.failing = { code: 'InternalError', status: 500 };
    m.store.failOn = new Set(['put']);
    lines.length = 0;
    const result = await walkJob(fakeJob('walk', { memberId: m.id, walkId: newStorageWalkId(), mode: 'repair', reason: 'tick', run: 0 }), b.context);
    expect(result).toMatchObject({ outcome: 'ran' });
    expect(copyLines()).toEqual([
      expect.objectContaining({ memberId: m.id, source: 'walk', walk: 'repair', code: 'other', status: 500, provider: 'InternalError', stage: 'target_put', failed: 3, copied: 0, tried: 3 }),
    ]);
    // A 500 is not a refusal: the breaker stays closed and writes nothing.
    expect(breakerLines()).toEqual([]);
    const text = JSON.stringify(lines);
    for (const secret of [...photos, user, new URL(ENDPOINT).hostname, `med${m.id}`, 'p/']) expect(text, secret).not.toContain(secret);
    m.store.failing = null;
    m.store.failOn = null;
  });

  it('writes one breaker line when a lost mark opens the breaker outside a driver call (a proven delete), and none while it stays open', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const p = await photo(b, user);
    await copy(b, m.id, p);
    const view = b.pool.view()!;
    await m.store.inner.deleteObject(`med${m.id}`, storageMarkKey(view.deploymentId, view.members.get(m.id)!.mark!));
    lines.length = 0;
    const proof = await deleteWithProof(b.pool, view, view.members.get(m.id)!, 'media', [photoVariantKey(p, 1, 320)]);
    expect(proof).toMatchObject({ attempted: 0, markLost: true });
    expect((await b.pool.lanes.breaker.read(m.id)).state).toBe('open');
    expect(breakerLines()).toEqual([expect.objectContaining({ memberId: m.id, code: 'mark_missing', heard: 'mark_missing' })]);
    // Reported again while open: no second line.
    await deleteWithProof(b.pool, view, view.members.get(m.id)!, 'media', [photoVariantKey(p, 1, 320)]);
    expect(breakerLines()).toHaveLength(1);
    const text = JSON.stringify(lines);
    for (const secret of [p, user, new URL(ENDPOINT).hostname, `med${m.id}`, 'st-id']) expect(text, secret).not.toContain(secret);
    await b.pool.lanes.breaker.close(m.id);

    // A place conflict is reported the same way, and its line names it.
    await b.pool.lanes.breaker.report(m.id, 'mark_missing', 'location_conflict');
    expect(breakerLines()).toEqual([expect.anything(), expect.objectContaining({ memberId: m.id, code: 'mark_missing', heard: 'mark_missing', reported: 'location_conflict' })]);
    await b.pool.lanes.breaker.close(m.id);
  });
});

describe('the copy jobs\' warn line', () => {
  it('writes a member\'s first failure at once, then at most once a minute with the failures counted since', () => {
    const written: Line[] = [];
    const sink = pino({ level: 'warn' }, { write: (chunk: string) => void written.push(JSON.parse(chunk) as Line) });
    let now = 1_000_000;
    const failures = new CopyFailureLog(sink, 60_000, () => now);
    const facts = { code: 'auth', status: 403, stage: 'target_head' as const };
    expect(failures.failed(7, facts, false)).toBe(true);
    now += 10_000;
    expect(failures.failed(7, facts, false)).toBe(false);
    now += 10_000;
    expect(failures.failed(7, facts, true)).toBe(false);
    // Another member has its own minute.
    expect(failures.failed(8, facts, false)).toBe(true);
    now += 45_000;
    expect(failures.failed(7, { code: 'other', status: 500 }, false)).toBe(true);
    expect(written.map(({ memberId, failed, forGood, code }) => ({ memberId, failed, forGood, code }))).toEqual([
      { memberId: 7, failed: 1, forGood: 0, code: 'auth' },
      { memberId: 8, failed: 1, forGood: 0, code: 'auth' },
      { memberId: 7, failed: 3, forGood: 1, code: 'other' },
    ]);
  });

  describe('failures held inside the minute', () => {
    beforeEach(() => {
      vi.useFakeTimers({ now: 5_000_000 });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('are written when the minute ends, once, with their counts and the last one\'s facts', () => {
      const written: Line[] = [];
      const sink = pino({ level: 'warn' }, { write: (chunk: string) => void written.push(JSON.parse(chunk) as Line) });
      const failures = new CopyFailureLog(sink, 60_000, () => Date.now());
      expect(failures.failed(3, { code: 'other', status: 500, stage: 'target_put' }, false)).toBe(true);
      vi.advanceTimersByTime(20_000);
      // A burst of last attempts inside the minute (copies handed to the repair set).
      for (let i = 0; i < 4; i += 1) expect(failures.failed(3, { code: 'throttle', status: 503, stage: 'target_put' }, true)).toBe(false);
      expect(written).toHaveLength(1);
      vi.advanceTimersByTime(39_999);
      expect(written).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(written.map(({ memberId, failed, forGood, code, status }) => ({ memberId, failed, forGood, code, status }))).toEqual([
        { memberId: 3, failed: 1, forGood: 0, code: 'other', status: 500 },
        { memberId: 3, failed: 4, forGood: 4, code: 'throttle', status: 503 },
      ]);
      // Nothing held: no more lines, and the next failure waits for the minute after that line.
      vi.advanceTimersByTime(120_000);
      expect(written).toHaveLength(2);
      expect(failures.failed(3, { code: 'other' }, false)).toBe(true);
      expect(failures.failed(3, { code: 'other' }, false)).toBe(false);
      failures.flush();
      expect(written).toHaveLength(4);
      vi.advanceTimersByTime(60_000);
      expect(written).toHaveLength(4);
    });
  });

  it('names the call that failed, its status and the provider\'s word, never the error\'s text', async () => {
    const error = new ProviderError('s3', 'PUT 403 SignatureDoesNotMatch', { status: 403, retryable: false, code: 'SignatureDoesNotMatch' });
    const thrown = await copyStep('target_put', () => Promise.reject(error)).catch((e: unknown) => e);
    expect(copyFailureFacts('minio', thrown)).toEqual({ code: 'auth', status: 403, provider: 'SignatureDoesNotMatch', stage: 'target_put' });
    // The first call named wins (an inner step's name is kept).
    const inner = await copyStep('target_check', () => copyStep('target_head', () => Promise.reject(new ProviderError('s3', 'HEAD 403', { status: 403, retryable: false, code: null })))).catch((e: unknown) => e);
    expect(copyFailureFacts('minio', inner)).toEqual({ code: 'auth', status: 403, stage: 'target_head' });
    expect(copyFailureFacts('minio', new Error('no driver'))).toEqual({ code: 'other' });
  });
});

describe('a 403 that may be a rate limit', () => {
  it('is ArvanCloud\'s, by its type or by its S3 host typed for another type, and nobody else\'s', () => {
    expect(refusesForRate('arvan', null)).toBe(true);
    expect(refusesForRate('arvan', new URL('https://s3.tier.example.com'))).toBe(true);
    for (const address of ['https://s3.ir-thr-at1.arvanstorage.ir', 'https://S3.IR-TBZ-SH1.ArvanStorage.IR/', 'https://s3.ir-thr-at1.arvanstorage.ir./']) {
      expect(refusesForRate('generic', new URL(address)), address).toBe(true);
      expect(refusesForRate('minio', new URL(address)), address).toBe(true);
    }
    for (const address of ['https://s3.arvanstorage.ir.example.com', 'https://notarvanstorage.ir', 'https://minio.example.com', 'https://storage.example.net']) {
      expect(refusesForRate('generic', new URL(address)), address).toBe(false);
    }
    expect(refusesForRate('generic', null)).toBe(false);
    expect(refusesForRate('r2', null)).toBe(false);
  });
});
