import net from 'node:net';
import { adminStorageRemove, deletePhoto } from '@app/db';
import {
  BREAKER_CLOSED,
  ftpVariantPath,
  newStorageWalkId,
  openObject,
  photoVariantKey,
  sealedObjectAad,
  storageJobIds,
  storageMarkKey,
  storageProbeKey,
  type StorageWalkData,
} from '@app/shared/server';
import { DelayedError } from 'bullmq';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { checkJob } from '../../src/storage/check.js';
import { markJob } from '../../src/storage/mark.js';
import { sweepJob } from '../../src/storage/sweep.js';
import { walkJob, type WalkResult } from '../../src/storage/walk.js';
import { hasDatabase } from '../db.js';
import { hasRedis } from '../support.js';
import { hasOpenssl, makeTestCerts, type TestCerts } from './certs.js';
import { FakeFtpServer, type FakeFtpOptions } from './fakeFtp.js';
import {
  addFtpMember,
  bench,
  copy,
  deletes,
  editMember,
  fakeJob,
  person,
  photo,
  queued,
  runTest,
  stateOf,
  targets,
  turnOn,
  type Bench,
  type FtpMemberInput,
} from './support.js';

/**
 * FTP members in the pool (PostgreSQL, Valkey, the scripted FTP server):
 * the Test's FTP steps (D26) with a pinned certificate read before USER
 * (D12), copies encrypted by default and of the largest size only (O12,
 * D19), deletes closed only by FTP proofs (D14: R2-7, R3-2, V12, V7), the
 * sweep's `tmp_stuck`, walks over leaf folders (sync, orphans, empty with
 * RMD), and new keys reaching another chroot (V26).
 */

const ROOT = '/srv';
const DAY_MS = 86_400_000;

describe.skipIf(!hasDatabase || !hasRedis || !hasOpenssl)('FTP members in the storage pool', () => {
  let b: Bench;
  let certs: TestCerts;
  const servers: FakeFtpServer[] = [];

  beforeAll(async () => {
    certs = makeTestCerts();
    b = await bench({ ftpVerifyCa: [certs.ca.cert] });
    expect(await b.pool.startPrimary()).toBe('ready');
  }, 120_000);

  afterEach(async () => {
    for (const s of servers.splice(0)) {
      b.ftpPorts.delete(s.port);
      await s.close();
    }
  });

  afterAll(async () => {
    await b?.close();
  });

  async function ftpServer(options: Partial<FakeFtpOptions> = {}): Promise<FakeFtpServer> {
    const s = new FakeFtpServer({
      tls: { key: certs.leaf.key, cert: certs.leaf.cert },
      users: { mirror: { password: 'mirror-pass', root: ROOT }, other: { password: 'other-pass', root: '/other' } },
      ...options,
    });
    await s.start();
    b.ftpPorts.add(s.port);
    servers.push(s);
    return s;
  }

  /** An FTP member that passed its Test and is on. */
  async function ftpMirror(s: FakeFtpServer, input: Partial<FtpMemberInput> = {}): Promise<{ id: number; folder: string }> {
    const added = await addFtpMember(b, { port: s.port, ...input });
    await b.pool.refresh(true);
    const test = await runTest(b, added.id);
    if (!test.ok) throw new Error(`the Test failed: ${JSON.stringify(test.steps)}`);
    await turnOn(b, added.id);
    await b.pool.refresh(true);
    return { id: added.id, folder: `${ROOT}${input.folder ?? `/backup${added.id}`}` };
  }

  const leafOf = (path: string) => path.slice(0, path.lastIndexOf('/'));

  async function walk(memberId: number, mode: StorageWalkData['mode'], maxRuns = 10) {
    const walkId = newStorageWalkId();
    let data: Record<string, unknown> = { memberId, walkId, mode, reason: 'tick', run: 0 };
    let last: WalkResult | null = null;
    for (let i = 0; i < maxRuns; i += 1) {
      const job = fakeJob('walk', data);
      try {
        last = await walkJob(job, b.context);
      } catch (error) {
        if (error instanceof DelayedError) return { last, delayed: true, nextDelayMs: 0 };
        throw error;
      }
      if (last.outcome !== 'ran' || last.done) return { last, delayed: false, nextDelayMs: 0 };
      const run = Number(data['run']) + 1;
      const next = (await queued(b, 'storage')).find((j) => j.id === storageJobIds.walk(memberId, walkId, run));
      if (!next) throw new Error(`run ${run} was not queued`);
      if (next.delayMs > 60_000) return { last, delayed: false, nextDelayMs: next.delayMs };
      data = next.data;
    }
    return { last, delayed: false, nextDelayMs: 0 };
  }

  it('passes the Test step by step, writes its mark in the folder and records the listing mode and tested version (D26)', async () => {
    const s = await ftpServer();
    const m = await addFtpMember(b, { port: s.port });
    await b.pool.refresh(true);
    const result = await runTest(b, m.id);
    expect(result.ok).toBe(true);
    expect(result.steps!.map((step) => step.step)).toEqual(['connect', 'tls', 'login', 'folder', 'marks', 'places', 'dedicated', 'write', 'rename', 'renameOver', 'read', 'list', 'delete', 'rmd', 'rate']);
    const state = await stateOf(b, m.id);
    const view = b.pool.view()!;
    expect(state['tested_version']).toBe(view.members.get(m.id)!.settingsVersion);
    expect(state['last_test']).toMatchObject({ ok: true, listMode: 'list-a', dedicated: true });
    const mark = state['mark'] as string;
    expect(s.has(`${ROOT}/backup${m.id}/${storageMarkKey(view.deploymentId, mark)}`)).toBe(true);
    // Every probe and temporary file of the Test is gone, and so are their folders.
    expect(s.under(`${ROOT}/backup${m.id}`)).toEqual([`${ROOT}/backup${m.id}/${storageMarkKey(view.deploymentId, mark)}`]);
    expect(s.dirs.has(`${ROOT}/backup${m.id}/st-probe`)).toBe(false);
    // An FTP member is encrypted and keeps the largest size by default (O12).
    expect(view.members.get(m.id)).toMatchObject({ kind: 'ftp', encrypt: true, copies: 'largest' });
  });

  it('leaves the breaker of an FTP store that is off as it was when its Test fails (refused login: auth)', async () => {
    const s = await ftpServer();
    const m = await addFtpMember(b, { port: s.port, password: 'not-the-password' });
    await b.pool.refresh(true);
    const result = await runTest(b, m.id);
    expect(result.ok).toBe(false);
    expect(result.steps!.find((step) => !step.ok)).toMatchObject({ step: 'login' });
    expect(await b.pool.lanes.breaker.read(m.id)).toEqual(BREAKER_CLOSED);
  });

  it('pins: reads the presented certificate before USER and keeps it as the anchor; another certificate fails tls with nothing sent (D12)', async () => {
    const s = await ftpServer({ tls: { key: certs.selfSigned.key, cert: certs.selfSigned.cert } });
    const pinned = await addFtpMember(b, { port: s.port, settings: { tls: 'pin', certSha256: certs.selfSigned.opensslFingerprint } });
    await b.pool.refresh(true);
    expect((await runTest(b, pinned.id)).ok).toBe(true);
    const state = await stateOf(b, pinned.id);
    expect(String(state['cert_pem'])).toContain('BEGIN CERTIFICATE');
    expect(String(state['cert_seen'])).toContain('BEGIN CERTIFICATE');
    expect(JSON.stringify(state['last_test'])).not.toContain(certs.selfSigned.sha256);

    const commandsBefore = s.stats.commands.length;
    const wrong = await addFtpMember(b, { port: s.port, folder: '/elsewhere', settings: { tls: 'pin', certSha256: certs.sibling.sha256 } });
    await b.pool.refresh(true);
    const result = await runTest(b, wrong.id);
    expect(result.ok).toBe(false);
    expect(result.steps!.slice(0, 2)).toMatchObject([
      { step: 'connect', ok: true },
      { step: 'tls', ok: false, code: 'cert_untrusted' },
    ]);
    expect(s.stats.commands.slice(commandsBefore).filter((c) => c.startsWith('USER') || c === 'PASS')).toEqual([]);
    const wrongState = await stateOf(b, wrong.id);
    expect(wrongState['cert_pem']).toBeNull();
    expect(String(wrongState['cert_seen'])).toContain('BEGIN CERTIFICATE');
  });

  /** A server that answers the greeting, then misbehaves: resets after 220, or answers 234 to AUTH TLS and stalls. */
  async function rawServer(mode: 'reset' | 'stall'): Promise<{ port: number; close(): Promise<void> }> {
    const sockets = new Set<net.Socket>();
    const server = net.createServer((socket) => {
      sockets.add(socket);
      socket.on('error', () => undefined);
      socket.write('220 ready\r\n');
      if (mode === 'reset') {
        setTimeout(() => socket.resetAndDestroy(), 20);
        return;
      }
      socket.on('data', (chunk) => {
        if (chunk.toString('latin1').startsWith('AUTH TLS')) socket.write('234 go ahead\r\n');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as net.AddressInfo).port;
    b.ftpPorts.add(port);
    return {
      port,
      close: async () => {
        b.ftpPorts.delete(port);
        for (const socket of sockets) socket.destroy();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      },
    };
  }

  it('pin capture: a connection reset after the greeting fails connect and the process survives (review r1 #1)', async () => {
    const raw = await rawServer('reset');
    try {
      const m = await addFtpMember(b, { port: raw.port, folder: '/reset', settings: { tls: 'pin', certSha256: certs.selfSigned.opensslFingerprint, timeoutMs: 2_000 } });
      await b.pool.refresh(true);
      const result = await runTest(b, m.id);
      expect(result.ok).toBe(false);
      expect(result.steps!.slice(0, 1)).toMatchObject([{ step: 'connect', ok: false, code: 'connection' }]);
      expect(await b.pool.lanes.semaphore.inUse(m.id)).toBe(0);
      expect(b.pool.lanes.connectionsOpen(m.id)).toBe(0);
    } finally {
      await raw.close();
    }
  });

  it('pin capture: a server that answers 234 and never starts TLS ends the Test with tls: timeout and gives the permit back (review r1 #2)', async () => {
    const raw = await rawServer('stall');
    try {
      const m = await addFtpMember(b, { port: raw.port, folder: '/stall', settings: { tls: 'pin', certSha256: certs.selfSigned.opensslFingerprint, timeoutMs: 1_000 } });
      await b.pool.refresh(true);
      const started = Date.now();
      const result = await runTest(b, m.id);
      expect(Date.now() - started).toBeLessThan(10_000);
      expect(result.ok).toBe(false);
      expect(result.steps!.slice(0, 2)).toMatchObject([
        { step: 'connect', ok: true },
        { step: 'tls', ok: false, code: 'timeout' },
      ]);
      expect(await b.pool.lanes.semaphore.inUse(m.id)).toBe(0);
      expect(b.pool.lanes.connectionsOpen(m.id)).toBe(0);
    } finally {
      await raw.close();
    }
  });

  it('refuses a folder holding our photo names before a first turn-on (V29)', async () => {
    const s = await ftpServer();
    const m = await addFtpMember(b, { port: s.port });
    s.put(`${ROOT}/backup${m.id}/${ftpVariantPath('210000000000000000', 1, 1080)}`, 'old copy');
    await b.pool.refresh(true);
    const result = await runTest(b, m.id);
    expect(result.steps!.find((step) => step.step === 'dedicated')).toMatchObject({ ok: false, code: 'foreign_data' });
  });

  it('copies sealed (33 bytes more) and of the largest size only, opened only under its own name (O12, D19)', async () => {
    const s = await ftpServer();
    const m = await ftpMirror(s);
    const user = await person(b);
    const p = await photo(b, user);
    expect(await copy(b, m.id, p)).toEqual({ outcome: 'copied' });
    const name = ftpVariantPath(p, 1, 1080);
    expect(s.under(`${m.folder}/p`)).toEqual([`${m.folder}/${name}`]);
    expect(s.under(`${m.folder}/tmp`)).toEqual([]);
    const original = Buffer.from(`v1-1080-${p}`);
    const sealed = s.files.get(`${m.folder}/${name}`)!;
    expect(sealed.length).toBe(original.length + 33);
    const view = b.pool.view()!;
    const member = view.members.get(m.id)!;
    expect(openObject(member.dataKey!, sealedObjectAad(view.deploymentId, m.id, photoVariantKey(p, 1, 1080)), sealed).equals(original)).toBe(true);
    expect(() => openObject(member.dataKey!, sealedObjectAad(view.deploymentId, m.id, photoVariantKey(p, 1, 640)), sealed)).toThrow();
    // A second copy finds it present and writes nothing.
    const stors = s.stats.commands.filter((c) => c.startsWith('STOR')).length;
    expect(await copy(b, m.id, p)).toEqual({ outcome: 'present' });
    expect(s.stats.commands.filter((c) => c.startsWith('STOR')).length).toBe(stors);
  });

  it('closes a delete only by its FTP proof; a DELE answering 550, an unreadable folder or a temporary file left keep the target open (R2-7, R3-2, V12, V7)', async () => {
    const s = await ftpServer();
    const m = await ftpMirror(s);
    const user = await person(b);
    const [ok, refused, unreadable, temp] = [await photo(b, user), await photo(b, user), await photo(b, user), await photo(b, user)];
    for (const p of [ok, refused, unreadable, temp]) await copy(b, m.id, p);
    const path = (p: string) => `${m.folder}/${ftpVariantPath(p, 1, 1080)}`;
    s.deleRefuses.add(path(refused));
    s.deleRefuses.add(path(unreadable));
    for (const p of [ok, refused, unreadable, temp]) await deletePhoto(b.pg, user, p, 0);
    for (const p of [ok, refused, unreadable, temp]) expect(await targets(b, p)).toContain(m.id);
    // A temporary file of one photo that cannot be deleted.
    const stuckTemp = `${m.folder}/tmp/${temp}.1.1080.${Date.now().toString(36)}-abcdEFGH.part`;
    s.put(stuckTemp, 'partial');
    s.deleRefuses.add(stuckTemp);

    // First the ordinary case alone (the others share its leaf folder, so they are run after).
    const result = await deletes(b, m.id);
    expect(result).toMatchObject({ outcome: 'done', proven: 1, failed: 3 });
    expect(await targets(b, ok)).not.toContain(m.id);
    expect(s.has(path(ok))).toBe(false);
    for (const p of [refused, unreadable, temp]) expect(await targets(b, p)).toContain(m.id);
    expect(s.has(path(refused))).toBe(true);
    const errors = await b.db.admin.query<{ photo_id: string; last_error: number }>(`SELECT photo_id, last_error FROM storage_delete_targets WHERE member_id = $1 ORDER BY photo_id`, [m.id]);
    expect(Object.fromEntries(errors.rows.map((r) => [r.photo_id, r.last_error]))).toEqual({ [refused]: 1, [unreadable]: 1, [temp]: 11 });

    // The folder becomes unreadable (vsftpd: an empty listing saying so, SIZE 550): nothing in it is proven.
    s.deleRefuses.delete(path(refused));
    s.unreadable.add(leafOf(path(unreadable)));
    s.sizeHidden.add(leafOf(path(unreadable)));
    const second = await deletes(b, m.id);
    expect(second).toMatchObject({ outcome: 'done', proven: 0 });
    for (const p of [refused, unreadable, temp]) expect(await targets(b, p)).toContain(m.id);

    // Readable again, the refusals lifted: every target closes by its proof.
    s.unreadable.clear();
    s.sizeHidden.clear();
    s.deleRefuses.clear();
    const third = await deletes(b, m.id);
    expect(third).toMatchObject({ outcome: 'done', proven: 3, failed: 0 });
    expect(await targets(b, temp)).not.toContain(m.id);
    expect(s.under(`${m.folder}/tmp`)).toEqual([]);
  });

  it('sweeps old probes and temporary files by their proof and counts what stays as tmp_stuck (V7)', async () => {
    const s = await ftpServer();
    const m = await ftpMirror(s);
    const old = (Date.now() - 2 * 3_600_000).toString(36);
    const young = Date.now().toString(36);
    const probe = `${m.folder}/${storageProbeKey(Date.now() - 2 * 3_600_000, 'abcdefghijklmnop')}`;
    const oldTemp = `${m.folder}/tmp/210000000000000000.1.1080.${old}-abcdEFGH.part`;
    const oldBatchProbe = `${m.folder}/tmp/${old}-abcdEFGH.probe`;
    const stuck = `${m.folder}/tmp/210000000000000001.1.1080.${old}-stuckTMP.part`;
    const youngTemp = `${m.folder}/tmp/210000000000000002.1.1080.${young}-youngTMP.part`;
    for (const path of [probe, oldTemp, oldBatchProbe, stuck, youngTemp]) s.put(path, 'x');
    s.deleRefuses.add(stuck);
    const result = await sweepJob(fakeJob('sweep', { memberId: m.id, run: 0 }), b.context);
    expect(result).toMatchObject({ outcome: 'swept', deleted: 3, stuck: 1 });
    expect(s.has(probe) || s.has(oldTemp) || s.has(oldBatchProbe)).toBe(false);
    expect(s.has(stuck)).toBe(true);
    expect(s.has(youngTemp)).toBe(true);
    expect((await stateOf(b, m.id))['last_sweep']).toMatchObject({ ok: false, tmpStuck: 1 });
    // The temporary files were found by `LIST -a`.
    expect(s.stats.commands).toContain(`LIST -a /backup${m.id}/tmp`);
  });

  it('a sync walk merges leaf listings and copies what is missing or of another size; a capped leaf falls back to SIZE', async () => {
    const s = await ftpServer();
    const m = await ftpMirror(s);
    const user = await person(b);
    const [present, missing, truncated] = [await photo(b, user), await photo(b, user), await photo(b, user)];
    await copy(b, m.id, present);
    await copy(b, m.id, truncated);
    s.put(`${m.folder}/${ftpVariantPath(truncated, 1, 1080)}`, 'short');
    await b.redis.hset(b.keys.providersApplied(), 'worker:storage-test', JSON.stringify({ atMs: Date.now(), storage: { rev: b.pool.view()!.rev } }));
    const leaf = `/backup${m.id}/${leafOf(ftpVariantPath(missing, 1, 1080))}`;
    const listsBefore = s.stats.commands.filter((c) => c === `LIST -a ${leaf}`).length;
    const run = await walk(m.id, 'sync');
    expect(run.last).toMatchObject({ outcome: 'ran', done: true });
    for (const p of [present, missing, truncated]) {
      expect(s.files.get(`${m.folder}/${ftpVariantPath(p, 1, 1080)}`)?.length).toBe(`v1-1080-${p}`.length + 33);
    }
    // One listing of the leaf for the whole page (the ids land in one leaf).
    expect(s.stats.commands.filter((c) => c === `LIST -a ${leaf}`).length - listsBefore).toBeLessThanOrEqual(2);

    // A capped leaf is never taken as complete: SIZE says what is there.
    s.listCap = 1;
    s.files.delete(`${m.folder}/${ftpVariantPath(missing, 1, 1080)}`);
    const sizesBefore = s.stats.commands.filter((c) => c.startsWith('SIZE')).length;
    const again = await walk(m.id, 'sync');
    expect(again.last).toMatchObject({ outcome: 'ran', done: true });
    expect(s.has(`${m.folder}/${ftpVariantPath(missing, 1, 1080)}`)).toBe(true);
    expect(s.stats.commands.filter((c) => c.startsWith('SIZE')).length).toBeGreaterThan(sizesBefore);
    s.listCap = null;
  });

  it('the daily check reads sizes by SIZE (never a listing), sends a missing copy to the repair set and writes a different one again', async () => {
    const s = await ftpServer();
    const m = await ftpMirror(s);
    const user = await person(b);
    // An older photo without variants (never sampled) widens the id range the sample's random starts fall in.
    await photo(b, user, { ageMs: 6 * 3_600_000, variants: false });
    const aged = 61 * 60_000;
    const [kept, lost, changed] = [await photo(b, user, { ageMs: aged }), await photo(b, user, { ageMs: aged }), await photo(b, user, { ageMs: aged })];
    for (const p of [kept, lost, changed]) await copy(b, m.id, p);
    s.files.delete(`${m.folder}/${ftpVariantPath(lost, 1, 1080)}`);
    s.put(`${m.folder}/${ftpVariantPath(changed, 1, 1080)}`, 'not the copy');
    const listsBefore = s.stats.commands.filter((c) => c.startsWith('LIST') && c.includes('/p/')).length;
    // The sample starts at random ids: the check runs until it has met both.
    const seen = { missing: 0, mismatched: 0 };
    for (let i = 0; i < 30 && (seen.missing === 0 || seen.mismatched === 0); i += 1) {
      const result = await checkJob(fakeJob('check', { memberId: m.id, run: 0 }), b.context);
      expect(result).toMatchObject({ outcome: 'checked' });
      if (result.outcome === 'checked') {
        seen.missing += result.missing ?? 0;
        seen.mismatched += result.mismatched ?? 0;
      }
    }
    expect(seen.missing).toBeGreaterThanOrEqual(1);
    expect(seen.mismatched).toBe(1);
    expect(s.stats.commands.filter((c) => c.startsWith('LIST') && c.includes('/p/')).length).toBe(listsBefore);
    expect(await b.pool.lanes.repair.sample(m.id, 10)).toEqual([{ photoId: lost, blobVer: 1 }]);
    expect(s.files.get(`${m.folder}/${ftpVariantPath(changed, 1, 1080)}`)?.length).toBe(`v1-1080-${changed}`.length + 33);
    await b.pool.lanes.repair.remove(m.id, [{ photoId: lost, blobVer: 1 }]);
  });

  it('deletes an FTP orphan only at its second sighting, by its proof', async () => {
    const s = await ftpServer();
    const m = await ftpMirror(s);
    const orphan = (BigInt(b.ids.nextId()) - (BigInt(3 * DAY_MS) << 22n)).toString();
    const path = `${m.folder}/${ftpVariantPath(orphan, 1, 1080)}`;
    s.put(path, 'orphan');
    const first = await walk(m.id, 'orphans');
    expect(first.last).toMatchObject({ outcome: 'ran', done: true, deleted: 0 });
    expect(await b.redis.hexists(b.keys.storageOrphans(m.id), orphan)).toBe(1);
    await b.redis.hset(b.keys.storageOrphans(m.id), orphan, String(Date.now() - 8 * DAY_MS));
    const second = await walk(m.id, 'orphans');
    expect(second.last).toMatchObject({ outcome: 'ran', done: true, deleted: 1 });
    expect(s.has(path)).toBe(false);
  });

  it('empties an FTP member: every copy by its proof, our folders by RMD, the mark last, then the member is removed (D18)', async () => {
    const s = await ftpServer();
    const m = await ftpMirror(s);
    const user = await person(b);
    for (const p of [await photo(b, user), await photo(b, user)]) await copy(b, m.id, p);
    s.put(`${m.folder}/tmp/210000000000000009.1.1080.${Date.now().toString(36)}-leftOVER.part`, 'x');
    s.put(`${m.folder}/${storageProbeKey(Date.now(), 'abcdefghijklmnop')}`, 'p');
    // Something that is not ours stays, and keeps the member until it is gone.
    s.put(`${m.folder}/notes.txt`, 'a file that is not ours');
    await b.db.admin.query(`UPDATE storage_members SET status = 3, copies_until = now() WHERE id = $1`, [m.id]);
    await b.db.admin.query(`UPDATE storage_pool SET rev = rev + 1 WHERE id = 1`);
    await b.pool.refresh(true);
    const run = await walk(m.id, 'empty');
    expect(run.last).toMatchObject({ outcome: 'ran', done: true });
    expect(s.under(m.folder)).toEqual([`${m.folder}/notes.txt`]);
    for (const folder of ['p', 'tmp', 'st-probe', 'st-id']) expect(s.dirs.has(`${m.folder}/${folder}`)).toBe(false);
    const { rows } = await b.db.admin.query<{ status: number }>(`SELECT status FROM storage_members WHERE id = $1`, [m.id]);
    expect(rows[0]!.status).toBe(4);
  });

  it('adds the same folder again after an FTP store never turned on was removed: its released mark stays, the new store passes its Test and empties (fu-dec1 St-a)', async () => {
    const s = await ftpServer();
    const first = await addFtpMember(b, { port: s.port, folder: '/again' });
    await b.pool.refresh(true);
    expect((await runTest(b, first.id)).ok).toBe(true);
    const deploymentId = b.pool.view()!.deploymentId;
    const oldMark = `${ROOT}/again/${storageMarkKey(deploymentId, (await stateOf(b, first.id))['mark'] as string)}`;
    expect(s.has(oldMark)).toBe(true);
    // Removed without a walk (never turned on): its place is freed, its mark stays in st-id.
    await adminStorageRemove(b.db.admin, { id: first.id, mode: 'removed', adminId: null });
    await b.pool.refresh(true);
    const second = await addFtpMember(b, { port: s.port, folder: '/again' });
    await b.pool.refresh(true);
    const test = await runTest(b, second.id);
    expect(test.ok, JSON.stringify(test.steps)).toBe(true);
    expect(s.has(oldMark)).toBe(true);
    // Emptied: our folders go by RMD; st-id keeps the released mark, and a listing of only that proves ours gone.
    await b.db.admin.query(`UPDATE storage_members SET status = 3, copies_until = now() WHERE id = $1`, [second.id]);
    await b.db.admin.query(`UPDATE storage_pool SET rev = rev + 1 WHERE id = 1`);
    await b.pool.refresh(true);
    const run = await walk(second.id, 'empty');
    expect(run.last).toMatchObject({ outcome: 'ran', done: true });
    expect(s.under(`${ROOT}/again`)).toEqual([oldMark]);
    const { rows } = await b.db.admin.query<{ status: number }>(`SELECT status FROM storage_members WHERE id = $1`, [second.id]);
    expect(rows[0]!.status).toBe(4);
  });

  it('keeps an emptying member while a folder of ours holds a file that is not ours (not_empty)', async () => {
    const s = await ftpServer();
    const m = await ftpMirror(s);
    const user = await person(b);
    const p = await photo(b, user);
    await copy(b, m.id, p);
    const leaf = leafOf(`${m.folder}/${ftpVariantPath(p, 1, 1080)}`);
    s.put(`${leaf}/.nas-index`, 'x');
    await b.db.admin.query(`UPDATE storage_members SET status = 3, copies_until = now() WHERE id = $1`, [m.id]);
    await b.db.admin.query(`UPDATE storage_pool SET rev = rev + 1 WHERE id = 1`);
    await b.pool.refresh(true);
    const run = await walk(m.id, 'empty');
    expect(run.last).toMatchObject({ outcome: 'ran', done: false });
    expect((await stateOf(b, m.id))['walk']).toMatchObject({ mode: 'empty', error: 'not_empty' });
    expect(s.has(`${leaf}/.nas-index`)).toBe(true);
    const { rows } = await b.db.admin.query<{ status: number }>(`SELECT status FROM storage_members WHERE id = $1`, [m.id]);
    expect(rows[0]!.status).toBe(3);
  });

  it('new keys reaching another chroot: Needs a Test, the Test finds no mark, a new mark is refused, every target stays open (V26)', async () => {
    const s = await ftpServer();
    const m = await ftpMirror(s);
    const user = await person(b);
    const p = await photo(b, user);
    await copy(b, m.id, p);
    await deletePhoto(b.pg, user, p, 0);
    await editMember(b, m.id, { secrets: { username: 'other', password: 'other-pass' } });
    await b.pool.refresh(true);
    expect(await deletes(b, m.id)).toEqual({ outcome: 'skipped', reason: 'needs_test' });
    const test = await runTest(b, m.id);
    expect(test.ok).toBe(false);
    expect(test.steps!.find((step) => step.step === 'marks')).toMatchObject({ ok: false, code: 'mark_missing' });
    const view = b.pool.view()!;
    await expect(markJob(fakeJob('mark', { memberId: m.id, reason: 'reset', requestedAtMs: Date.now(), settingsVersion: view.members.get(m.id)!.settingsVersion }), b.context)).rejects.toMatchObject({
      code: 'credentials_changed',
    });
    expect(await deletes(b, m.id)).toEqual({ outcome: 'skipped', reason: 'needs_test' });
    expect(await targets(b, p)).toContain(m.id);
    expect(s.has(`${m.folder}/${ftpVariantPath(p, 1, 1080)}`)).toBe(true);
  });
});
