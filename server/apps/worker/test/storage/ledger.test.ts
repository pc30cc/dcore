import { createHash } from 'node:crypto';
import { deletePhoto, purgePhotos, statementCounter } from '@app/db';
import { photoUploadKey, photoVariantKey, storageMarkKey } from '@app/shared/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkJob } from '../../src/storage/check.js';
import { hasDatabase } from '../db.js';
import { hasRedis } from '../support.js';
import {
  addMember,
  approve,
  bench,
  copy,
  deletes,
  due,
  fakeJob,
  head,
  hold,
  mirror,
  person,
  photo,
  reject,
  release,
  runTest,
  setStatus,
  stateOf,
  targets,
  turnOff,
  turnOn,
  type Bench,
} from './support.js';

/**
 * The deletion ledger in the worker (D13-D15), against fake stores: every
 * delete path ends in a proof (the key HEADs 404 while the member's own mark
 * answers in that bucket before and after), legal holds keep what they must,
 * rejected photos and suspended or banned accounts' photos leave the mirrors
 * while the primary keeps them, and nothing closes a target but a proof.
 */

describe.skipIf(!hasDatabase || !hasRedis)('the deletion ledger (PostgreSQL, Valkey, fake stores)', () => {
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
  const onPrimary = (photoId: string) => [320, 640, 1080].filter((size) => b.primary.has('media', photoVariantKey(photoId, 1, size as 320)));
  /** The SHA-256 record of a photo's variants on the primary now (what the ledger keeps for a held head). */
  const primaryHashes = async (photoId: string): Promise<Record<string, string>> => {
    const out: Record<string, string> = {};
    for (const size of [320, 640, 1080] as const) {
      const body = b.primary.inner.objects.get(`media/${photoVariantKey(photoId, 1, size)}`)?.body;
      if (body) out[String(size)] = createHash('sha256').update(body).digest('hex');
    }
    return out;
  };

  // ─── holds, rejections and bans first ───────────────────────────────────

  it('keeps every stored size of a held person\'s deleted photo on the primary and the mirror, and deletes it everywhere after the release', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const p = await photo(b, user);
    expect((await copy(b, m.id, p)).outcome).toBe('copied');
    const holdId = await hold(b, user);
    expect(await deletePhoto(b.pg, user, p, 0)).toMatchObject({ kind: 'deleted' });
    expect(await targets(b, p)).toEqual([0, m.id]);

    // Held kind 1: never acted on, on any member; a day later without an attempt.
    for (const id of [0, m.id]) expect(await deletes(b, id)).toMatchObject({ outcome: 'done', proven: 0, deferred: 1 });
    expect(onPrimary(p)).toEqual([320, 640, 1080]);
    expect(onMirror(m.store, m.id, p)).toEqual([320, 640, 1080]);
    expect(b.primary.has('uploads', photoUploadKey(p))).toBe(true);
    const { rows } = await b.db.admin.query<{ attempts: number }>(`SELECT attempts FROM storage_delete_targets WHERE photo_id = $1`, [p]);
    expect(rows.every((r) => r.attempts === 0)).toBe(true);

    await release(b, holdId);
    for (const id of [0, m.id]) expect(await deletes(b, id)).toMatchObject({ outcome: 'done', proven: 1 });
    expect(onPrimary(p)).toEqual([]);
    expect(onMirror(m.store, m.id, p)).toEqual([]);
    expect(b.primary.has('uploads', photoUploadKey(p))).toBe(false);
    expect(await targets(b, p)).toEqual([]);
    expect(await head(b, p)).toBeNull();
  });

  it('takes a held person\'s rejected photo (reason minor) off the mirror once the primary holds it, records its SHA-256, and keeps it on the primary', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const p = await photo(b, user);
    await copy(b, m.id, p);
    await hold(b, user);
    await reject(b, p, 7);
    // Kind 2: the mirrors only (every mirror ever on), never the primary.
    expect(await targets(b, p)).toContain(m.id);
    expect(await targets(b, p)).not.toContain(0);
    expect(await deletes(b, m.id)).toMatchObject({ outcome: 'done', proven: 1 });
    expect(onMirror(m.store, m.id, p)).toEqual([]);
    expect(onPrimary(p)).toEqual([320, 640, 1080]);
    // The head stays while other mirrors still owe it; its SHA-256 of the primary's variants was recorded when it was seen held.
    const record = await head(b, p);
    expect(record?.kind).toBe(2);
    expect(Object.keys(record?.sha256 ?? {}).sort()).toEqual(['1080', '320', '640']);
  });

  it('defers a held rejected photo whose primary copy is missing, raises held_missing, restores it from the mirror when the bytes match, then deletes the mirror\'s copy', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const p = await photo(b, user);
    await copy(b, m.id, p);
    const holdId = await hold(b, user);
    await reject(b, p, 7);
    // The head is seen held once with the primary complete: its hashes are recorded.
    await b.db.admin.query(`UPDATE storage_deletes SET sha256 = $2 WHERE photo_id = $1`, [p, JSON.stringify(await primaryHashes(p))]);
    await b.primary.inner.deleteObject('media', photoVariantKey(p, 1, 640));
    expect(await deletes(b, m.id)).toMatchObject({ outcome: 'done', proven: 0, held: 1 });
    expect(onMirror(m.store, m.id, p)).toEqual([320, 640, 1080]);
    expect(JSON.stringify((await stateOf(b, 0))['notice'])).toContain('held_missing');

    // The daily check of the primary restores it from the mirror (the bytes are the recorded ones) and audits it.
    const checked = await checkJob(fakeJob('check', { memberId: 0, run: 0 }), b.context);
    expect(checked).toMatchObject({ outcome: 'checked', heldMissing: 0, heldRestored: 1 });
    expect(onPrimary(p)).toEqual([320, 640, 1080]);
    const { rows: audit } = await b.db.admin.query<{ action: string; target_type: number; admin_id: number | null; detail: Record<string, unknown> }>(
      `SELECT action, target_type, admin_id, detail FROM audit_log WHERE action = 'storage.held_restore'`,
    );
    expect(audit).toEqual([{ action: 'storage.held_restore', target_type: 23, admin_id: null, detail: { source: m.id, count: 1 } }]);
    expect(JSON.stringify((await stateOf(b, 0))['notice'] ?? null)).not.toContain('held_missing');
    expect(((await stateOf(b, 0))['last_check'] as { heldCheckedAt?: number }).heldCheckedAt).toBeGreaterThan(0);

    // Now the mirror's copy goes.
    expect(await deletes(b, m.id)).toMatchObject({ outcome: 'done', proven: 1 });
    expect(onMirror(m.store, m.id, p)).toEqual([]);
    await release(b, holdId);
  });

  it('refuses to restore a held copy from an unencrypted mirror whose bytes differ, and keeps the notice', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const p = await photo(b, user);
    await copy(b, m.id, p);
    const holdId = await hold(b, user);
    await reject(b, p, 7);
    await b.db.admin.query(`UPDATE storage_deletes SET sha256 = $2 WHERE photo_id = $1`, [p, JSON.stringify(await primaryHashes(p))]);
    await b.primary.inner.deleteObject('media', photoVariantKey(p, 1, 1080));
    await m.store.inner.putObject(`med${m.id}`, photoVariantKey(p, 1, 1080), Buffer.from('tampered'), { contentType: 'image/webp' });
    const checked = await checkJob(fakeJob('check', { memberId: 0, run: 0 }), b.context);
    expect(checked).toMatchObject({ heldRestored: 0, heldMissing: 1 });
    expect(b.primary.has('media', photoVariantKey(p, 1, 1080))).toBe(false);
    expect(JSON.stringify((await stateOf(b, 0))['notice'])).toContain('held_missing');
    await release(b, holdId);
    await b.db.admin.query(`UPDATE storage_member_state SET notice = NULL WHERE member_id = 0`);
  });

  it('accepts a held copy from an encrypted member by its tag', async () => {
    const m = await mirror(b, { encrypt: true });
    const user = await person(b);
    const p = await photo(b, user);
    expect((await copy(b, m.id, p)).outcome).toBe('copied');
    // Encrypted, largest size only: 33 bytes more than the plain variant.
    expect(m.store.keys(`med${m.id}`, `p/${p}/`)).toEqual([`p/${p}/1/1080.webp`]);
    const stored = m.store.inner.objects.get(`med${m.id}/p/${p}/1/1080.webp`)!.body;
    const plain = b.primary.inner.objects.get(`media/p/${p}/1/1080.webp`)!.body;
    expect(stored.length).toBe(plain.length + 33);
    const holdId = await hold(b, user);
    await reject(b, p, 7);
    await b.db.admin.query(`UPDATE storage_deletes SET sha256 = $2 WHERE photo_id = $1`, [p, JSON.stringify(await primaryHashes(p))]);
    await b.primary.inner.deleteObject('media', photoVariantKey(p, 1, 1080));
    expect(await checkJob(fakeJob('check', { memberId: 0, run: 0 }), b.context)).toMatchObject({ heldRestored: 1, heldMissing: 0 });
    expect(Buffer.from(b.primary.inner.objects.get(`media/p/${p}/1/1080.webp`)!.body)).toEqual(Buffer.from(plain));
    await release(b, holdId);
  });

  it('takes a rejected photo off every mirror after the grace and keeps it on the primary; approving it again copies it back', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const p = await photo(b, user);
    await copy(b, m.id, p);
    await reject(b, p, 2);
    // The grace: nothing is due for 10 minutes.
    expect(await deletes(b, m.id, { makeDue: false })).toMatchObject({ outcome: 'done', proven: 0, batches: 0 });
    expect(await deletes(b, m.id)).toMatchObject({ outcome: 'done', proven: 1 });
    expect(onMirror(m.store, m.id, p)).toEqual([]);
    expect(onPrimary(p)).toEqual([320, 640, 1080]);
    await approve(b, p);
    expect(await targets(b, p)).toEqual([]);
    expect((await copy(b, m.id, p)).outcome).toBe('copied');
    expect(onMirror(m.store, m.id, p)).toEqual([320, 640, 1080]);
  });

  it('takes a banned account\'s photos (under 18) off the mirror and keeps them on the primary; the lift copies them back', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const p = await photo(b, user);
    const review = await photo(b, user, { status: 2 });
    await copy(b, m.id, p);
    await copy(b, m.id, review);
    await setStatus(b, user, 6);
    for (const id of [p, review]) {
      expect(await targets(b, id)).toContain(m.id);
      expect(await targets(b, id)).not.toContain(0);
    }
    // While banned, no new copy.
    expect(await copy(b, m.id, p)).toMatchObject({ outcome: 'skipped', reason: 'not_served' });
    expect(await deletes(b, m.id)).toMatchObject({ outcome: 'done', proven: 2 });
    expect(onMirror(m.store, m.id, p)).toEqual([]);
    expect(onPrimary(p)).toEqual([320, 640, 1080]);

    await setStatus(b, user, 3);
    const { recopyJob } = await import('../../src/storage/recopy.js');
    const ran = await recopyJob(fakeJob('recopy', {}), b.context);
    expect(ran).toMatchObject({ outcome: 'done', accounts: 1 });
    expect(ran.copies).toBeGreaterThanOrEqual(2);
    for (const id of [p, review]) expect((await copy(b, m.id, id)).outcome).toBe('copied');
    expect(onMirror(m.store, m.id, p)).toEqual([320, 640, 1080]);
    // A suspension does the same.
    await setStatus(b, user, 5);
    expect(await targets(b, p)).toContain(m.id);
    expect(await targets(b, p)).not.toContain(0);
  });

  // ─── proofs ─────────────────────────────────────────────────────────────

  it('closes a purge\'s targets on the primary and the mirror only by their proof, the upload\'s with the private bucket\'s mark', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const p = await photo(b, user);
    await copy(b, m.id, p);
    await setStatus(b, user, 7);
    await setStatus(b, user, 8);
    expect(await purgePhotos(b.pg, user, [p])).toBe(1);
    expect(await targets(b, p)).toEqual(expect.arrayContaining([0, m.id]));
    // The mirror's media bucket lies about a delete: nothing proven there, the target stays.
    m.store.sticky.add(`med${m.id}/${photoVariantKey(p, 1, 320)}`);
    expect(await deletes(b, m.id)).toMatchObject({ outcome: 'done', proven: 0, failed: 1 });
    expect(await targets(b, p)).toEqual(expect.arrayContaining([0, m.id]));
    m.store.sticky.clear();
    const { result, tally } = await statementCounter.measure(() => deletes(b, 0));
    expect(result).toMatchObject({ outcome: 'done', batches: 1 });
    expect(result.outcome === 'done' && result.proven).toBeGreaterThanOrEqual(1);
    // The make-due helper's write is its own; the chain is three statements per batch (claim, settle, heads) and a last empty claim.
    expect(tally.statements).toBeLessThanOrEqual(5);
    expect(b.primary.has('uploads', photoUploadKey(p))).toBe(false);
    expect(await deletes(b, m.id)).toMatchObject({ proven: 1 });
    for (const other of (await targets(b, p)).filter((id) => id !== m.id && id !== 0)) await deletes(b, other);
    expect(await targets(b, p)).toEqual([]);
    expect(await head(b, p)).toBeNull();
  });

  it('proves nothing while the member\'s own mark is missing (a HEAD 404 from the wrong place is no proof)', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const p = await photo(b, user);
    await copy(b, m.id, p);
    await deletePhoto(b.pg, user, p, 0);
    const view = b.pool.view()!;
    const markKey = storageMarkKey(view.deploymentId, view.members.get(m.id)!.mark!);
    await m.store.inner.deleteObject(`med${m.id}`, markKey);
    expect(await deletes(b, m.id)).toMatchObject({ outcome: 'done', proven: 0, failed: 1 });
    expect(await targets(b, p)).toContain(m.id);
    // The missing mark opened the breaker: the next wake skips the member.
    expect(await deletes(b, m.id)).toMatchObject({ outcome: 'skipped', reason: 'breaker' });
  });

  it('proves nothing on a member whose bucket keeps versions, read again when the verdict is a day old', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const p = await photo(b, user);
    await copy(b, m.id, p);
    await deletePhoto(b.pg, user, p, 0);
    await turnOff(b, m.id);
    await b.pool.refresh(true);
    m.store.inner.versioning.set(`med${m.id}`, 'Enabled');
    // The last verdict is more than a day old: read again before the batch.
    await b.redis.set(b.keys.storageVerdict(m.id), JSON.stringify({ at: Date.now() - 2 * 86_400_000, verdict: 'off' }));
    expect(await deletes(b, m.id)).toMatchObject({ outcome: 'done', proven: 0, failed: 1 });
    expect(onMirror(m.store, m.id, p)).toEqual([320, 640, 1080]);
    expect(((await stateOf(b, m.id))['bucket_verdict'] as { verdict: string }).verdict).toBe('versioning_on');
  });

  it('keeps the primary\'s targets open while its bucket keeps versions, with the primary_versioning notice', async () => {
    const user = await person(b);
    const p = await photo(b, user);
    await deletePhoto(b.pg, user, p, 0);
    b.primary.inner.versioning.set('media', 'Suspended');
    await b.redis.del(b.keys.storageVerdict(0));
    expect(await deletes(b, 0)).toMatchObject({ outcome: 'done', proven: 0 });
    expect(await targets(b, p)).toContain(0);
    expect(JSON.stringify((await stateOf(b, 0))['notice'])).toContain('primary_versioning');
    b.primary.inner.versioning.delete('media');
    await b.redis.del(b.keys.storageVerdict(0));
    await deletes(b, 0);
    expect(await targets(b, p)).not.toContain(0);
    expect(JSON.stringify((await stateOf(b, 0))['notice'] ?? null)).not.toContain('primary_versioning');
  });

  it('backs off an unreachable member and keeps its targets (never closed by an error)', async () => {
    const m = await mirror(b, { timeoutMs: 1_000 });
    const user = await person(b);
    const p = await photo(b, user);
    await copy(b, m.id, p);
    await deletePhoto(b.pg, user, p, 0);
    m.store.failing = { code: 'refused', status: 0 };
    expect(await deletes(b, m.id)).toMatchObject({ outcome: 'done', proven: 0 });
    const { rows } = await b.db.admin.query<{ attempts: number; last_error: number; later: boolean }>(
      `SELECT attempts, last_error, not_before > now() + interval '1 minute' AS later FROM storage_delete_targets WHERE photo_id = $1 AND member_id = $2`,
      [p, m.id],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ attempts: 1, later: true });
    expect(rows[0]!.last_error).toBeGreaterThan(0);
    m.store.failing = null;
  });

  it('runs one delete chain per member: two jobs at once delete and prove each key once', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const photos = [];
    for (let i = 0; i < 3; i += 1) {
      const p = await photo(b, user);
      await copy(b, m.id, p);
      photos.push(p);
    }
    for (const p of photos) await deletePhoto(b.pg, user, p, 0);
    const before = m.store.calls['delete'] ?? 0;
    // Both jobs start together on due targets (one making them due first could let the other finish before it starts).
    await due(b, m.id);
    const [one, two] = await Promise.all([deletes(b, m.id, { makeDue: false }), deletes(b, m.id, { makeDue: false })]);
    const outcomes = [one, two].map((r) => r.outcome).sort();
    expect(outcomes).toEqual(['done', 'skipped']);
    expect((m.store.calls['delete'] ?? 0) - before).toBe(3 * 3);
    for (const p of photos) expect(await targets(b, p)).not.toContain(m.id);
  });

  it('attempts an abandoned member only on its weekly retry, and owes it nothing of a photo made after its abandon', async () => {
    const m = await mirror(b);
    const user = await person(b);
    const p = await photo(b, user);
    await copy(b, m.id, p);
    await turnOff(b, m.id, { now: true });
    await b.db.admin.query(`UPDATE storage_members SET status = 5 WHERE id = $1`, [m.id]);
    await b.pool.refresh(true);
    await deletePhoto(b.pg, user, p, 0);
    expect(await targets(b, p)).toContain(m.id);
    expect(await deletes(b, m.id)).toMatchObject({ outcome: 'skipped', reason: 'abandoned' });
    expect(await deletes(b, m.id, { weekly: true })).toMatchObject({ outcome: 'done', proven: 1 });
    const later = await photo(b, user);
    await deletePhoto(b.pg, user, later, 0);
    expect(await targets(b, later)).toContain(0);
    expect(await targets(b, later)).not.toContain(m.id);
  });

  it('crypto-shreds an encrypted member at its abandon: its targets close and its copies no longer open', async () => {
    const m = await mirror(b, { encrypt: true });
    const user = await person(b);
    const p = await photo(b, user);
    await copy(b, m.id, p);
    await turnOff(b, m.id, { now: true });
    await deletePhoto(b.pg, user, p, 0);
    expect(await targets(b, p)).toContain(m.id);
    // The API's abandon (shred): data key wiped, targets closed in its statement.
    await b.db.admin.query(`WITH m AS (UPDATE storage_members SET status = 5, data_key = NULL WHERE id = $1 RETURNING id) DELETE FROM storage_delete_targets t USING m WHERE t.member_id = m.id`, [m.id]);
    await b.pool.refresh(true);
    expect(await targets(b, p)).not.toContain(m.id);
    const view = b.pool.view()!;
    // Its copies can never be opened again; its driver still serves "Empty and remove".
    expect(view.members.get(m.id)!.dataKey).toBeNull();
    expect(view.members.get(m.id)!.driver).not.toBeNull();

    // Review r1 #10: a delete after the shred owes nothing to the shredded member (a photo older than its stop).
    const older = await photo(b, user);
    await b.db.admin.query(`UPDATE storage_members SET copies_until = now() + interval '1 day' WHERE id = $1`, [m.id]);
    await deletePhoto(b.pg, user, older, 0);
    expect(await targets(b, older)).not.toContain(m.id);
    expect(await targets(b, older)).toContain(0);
    // A target that reached it anyway (written while the abandon committed) is closed by the tick as shredded.
    await b.db.admin.query(`INSERT INTO storage_delete_targets (member_id, photo_id) VALUES ($1, $2)`, [m.id, older]);
    const { storageTick } = await import('@app/db');
    const tick = await storageTick(b.pg, []);
    expect(tick.shreddedTargets).toBe(1);
    expect(await targets(b, older)).not.toContain(m.id);
  });

  it('keeps a target owed to a member turned on between a delete and the view\'s load', async () => {
    const m = await addMember(b, {});
    await b.pool.refresh(true);
    await runTest(b, m.id);
    const user = await person(b);
    const p = await photo(b, user);
    // On in the database, not yet in this process's view.
    await turnOn(b, m.id);
    await deletePhoto(b.pg, user, p, 0);
    expect(await targets(b, p)).toEqual(expect.arrayContaining([0, m.id]));
    await b.pool.refresh(true);
    expect(await deletes(b, m.id)).toMatchObject({ outcome: 'done', proven: 1 });
  });
});
