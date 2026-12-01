import { randomBytes } from 'node:crypto';
import { createKeys, ftpVariantPath, OutboundGuard, storageMarkKey } from '@app/shared/server';
import type { Redis } from 'ioredis';
import pino from 'pino';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { FtpError, FtpMemberDriver, ftpDeleteWithProof, ftpProveTargets, type FtpMemberSettings } from '../../src/storage/ftp.js';
import { StorageLanes, enterLane } from '../../src/storage/lanes.js';
import { connect, hasRedis } from '../support.js';
import { FTP_TEST_HOST, hasOpenssl, makeTestCerts, type TestCerts } from './certs.js';
import { FakeFtpServer, type FakeFtpOptions } from './fakeFtp.js';

/**
 * The FTP driver against the scripted server (in CI under REQUIRE_INTEGRATION):
 * FTPS verified and pinned on control and data connections (D12, R3-5, V28),
 * the write sequence and listings (D11), proofs that a DELE reply, an
 * unreadable folder, a parent-filtered listing, a capped listing or a hidden
 * file cannot fool (D14: R2-7, R3-2, V12, V25, V7), refusals before anything
 * is sent, and open connections never above the permits (V19).
 */

const DEPLOYMENT = 'a'.repeat(32);
const MARK = 'b'.repeat(32);
const OWN_MARK = storageMarkKey(DEPLOYMENT, MARK);
const ROOT = '/srv';
const FOLDER = '/backup';
const PHOTO = '210000000000000000';

function settings(overrides: Partial<FtpMemberSettings> = {}): FtpMemberSettings {
  return { protocol: 'ftps', tls: 'verify', certSha256: null, concurrency: 2, maxCps: 100, listCap: 9_000, timeoutMs: 5_000, ...overrides };
}

describe.skipIf(!hasRedis || !hasOpenssl)('the FTP driver against a scripted server', () => {
  let certs: TestCerts;
  let redis: Redis;
  const prefix = `tftp${randomBytes(3).toString('hex')}:`;
  const servers: FakeFtpServer[] = [];
  const drivers: FtpMemberDriver[] = [];
  let memberSeq = 100;

  beforeAll(() => {
    certs = makeTestCerts();
    redis = connect();
  });

  afterEach(async () => {
    for (const driver of drivers.splice(0)) await driver.close();
    for (const server of servers.splice(0)) await server.close();
  });

  afterAll(async () => {
    const left = await redis.keys(`${prefix}*`);
    if (left.length > 0) await redis.del(...left);
    await redis.quit();
  });

  function lanes(processId = 'p1'): StorageLanes {
    return new StorageLanes({ redis, keys: createKeys(prefix), log: pino({ level: 'silent' }), processId, slots: 8, repairCap: 1_000 });
  }

  async function server(options: Partial<FakeFtpOptions> = {}, setup?: (s: FakeFtpServer) => void): Promise<FakeFtpServer> {
    const s = new FakeFtpServer({ tls: { key: certs.leaf.key, cert: certs.leaf.cert }, users: { mirror: { password: 'mirror-pass', root: ROOT } }, ...options });
    s.mkdirs(`${ROOT}${FOLDER}`);
    s.put(`${ROOT}${FOLDER}/${OWN_MARK}`, '{"v":1}');
    setup?.(s);
    await s.start();
    servers.push(s);
    return s;
  }

  function driver(
    s: FakeFtpServer,
    input: { settings?: Partial<FtpMemberSettings>; certPem?: string | null; verifyCa?: string[] | undefined; allowInsecure?: boolean; lanes?: StorageLanes; memberId?: number; password?: string; username?: string } = {},
  ): FtpMemberDriver {
    const guard = new OutboundGuard({
      lookup: async (host) => {
        if (host !== FTP_TEST_HOST) throw new Error('no such name');
        return [{ address: '127.0.0.1', family: 4 }];
      },
      rule: (address, port) => address === '127.0.0.1' && port === s.port,
      allowInsecure: input.allowInsecure ?? false,
    });
    const d = new FtpMemberDriver({
      memberId: input.memberId ?? memberSeq++,
      location: { host: FTP_TEST_HOST, port: s.port, folder: FOLDER },
      settings: settings(input.settings),
      secrets: { username: input.username ?? 'mirror', password: input.password ?? 'mirror-pass' },
      ownMark: OWN_MARK,
      guard,
      lanes: input.lanes ?? lanes(),
      certPem: input.certPem ?? null,
      verifyCa: 'verifyCa' in input ? input.verifyCa : [certs.ca.cert],
    });
    drivers.push(d);
    return d;
  }

  const variant = (id = PHOTO, size: 320 | 640 | 1080 = 1080) => ftpVariantPath(id, 1, size);
  const at = (name: string) => `${ROOT}${FOLDER}/${name}`;

  it('writes through a temporary file, reads, lists and proves a delete over explicit FTPS verified by name', async () => {
    const s = await server();
    const d = driver(s);
    const body = randomBytes(300);
    await d.put('folder', variant(), body, { contentType: 'application/octet-stream' });
    expect(s.files.get(at(variant()))?.equals(body)).toBe(true);
    expect(s.under(`${ROOT}${FOLDER}/tmp`)).toEqual([]);
    expect(await d.head('folder', variant())).toEqual({ size: 300 });
    expect(Buffer.from((await d.get('folder', variant(), { maxBytes: 4_096 }))!).equals(body)).toBe(true);
    const leaf = variant().slice(0, variant().lastIndexOf('/'));
    const page = await d.list('folder', leaf, null);
    expect(page.complete).toBe(true);
    expect(page.items.map((i) => [i.name, i.size])).toEqual([[variant(), 300]]);
    expect((await d.marks()).marks).toEqual([{ bucket: 'folder', deploymentId: DEPLOYMENT, mark: MARK }]);
    // The write sequence: a temporary file, its size, the rename, the target's size; data protected.
    const commands = s.stats.commands.join('\n');
    expect(commands).toMatch(/STOR \/backup\/tmp\/210000000000000000\.1\.1080\.[0-9a-z]+-[A-Za-z0-9]{8}\.part/);
    expect(commands).toContain('PROT P');
    expect(commands).toContain(`RNTO /backup/${variant()}`);
    expect(commands).toContain('LIST -a /backup/');
    const proof = await d.withSession(undefined, (session) => ftpDeleteWithProof(session, { ownMark: OWN_MARK, names: [variant()] }));
    expect([...proof.proven]).toEqual([variant()]);
    expect(s.has(at(variant()))).toBe(false);
  });

  it('lists with MLSD when FEAT names MLST, and LIST -a otherwise', async () => {
    const s = await server({}, (x) => {
      x.mlsd = true;
      x.put(at(variant()), 'abc');
    });
    const d = driver(s);
    const leaf = variant().slice(0, variant().lastIndexOf('/'));
    const listing = await d.withSession(undefined, (session) => session.list(leaf));
    expect(listing.mode).toBe('mlsd');
    expect(listing.entries).toEqual([{ name: variant().split('/').pop(), size: 3, dir: false }]);
    expect(s.stats.commands.some((c) => c.startsWith('MLSD'))).toBe(true);
  });

  it('pins a self-signed certificate, and a CA-issued leaf on control and data connections (V28)', async () => {
    const self = await server({ tls: { key: certs.selfSigned.key, cert: certs.selfSigned.cert } });
    const pinnedSelf = driver(self, { settings: { tls: 'pin', certSha256: certs.selfSigned.sha256 }, certPem: certs.selfSigned.cert, verifyCa: undefined });
    await pinnedSelf.put('folder', variant(), Buffer.from('one'), { contentType: 'x' });
    expect(self.has(at(variant()))).toBe(true);

    const leaf = await server();
    const pinnedLeaf = driver(leaf, { settings: { tls: 'pin', certSha256: certs.leaf.sha256 }, certPem: certs.leaf.cert, verifyCa: undefined });
    await pinnedLeaf.put('folder', variant(), Buffer.from('two'), { contentType: 'x' });
    expect(Buffer.from((await pinnedLeaf.get('folder', variant(), { maxBytes: 100 }))!).toString()).toBe('two');
  });

  it('refuses another leaf of the same CA under a pin, before USER is sent (V28)', async () => {
    const s = await server({ tls: { key: certs.sibling.key, cert: certs.sibling.cert } });
    const d = driver(s, { settings: { tls: 'pin', certSha256: certs.leaf.sha256 }, certPem: certs.leaf.cert, verifyCa: undefined });
    await expect(d.head('folder', variant())).rejects.toMatchObject({ code: 'cert_untrusted' });
    expect(s.stats.commands.some((c) => c.startsWith('USER') || c === 'PASS')).toBe(false);
    // Verification by name against the system's authorities refuses the test CA too.
    const verify = driver(s, { verifyCa: undefined });
    await expect(verify.head('folder', variant())).rejects.toMatchObject({ code: 'cert_untrusted' });
    // A pin without its recorded certificate connects to nothing.
    const before = s.stats.connections;
    const noAnchor = driver(s, { settings: { tls: 'pin', certSha256: certs.leaf.sha256 }, certPem: null });
    await expect(noAnchor.head('folder', variant())).rejects.toMatchObject({ code: 'cert_untrusted' });
    expect(s.stats.connections).toBe(before);
  });

  it('refuses a data connection presenting another certificate before a byte is written (R3-5)', async () => {
    const s = await server({ dataTls: { key: certs.unrelated.key, cert: certs.unrelated.cert } });
    for (const d of [driver(s), driver(s, { settings: { tls: 'pin', certSha256: certs.leaf.sha256 }, certPem: certs.leaf.cert, verifyCa: undefined })]) {
      await expect(d.put('folder', variant(), randomBytes(64), { contentType: 'x' })).rejects.toMatchObject({ code: 'cert_untrusted', cls: 'connection' });
    }
    // The control connection verified: the user had logged in, the data port's handshake failed.
    expect(s.stats.commands).toContain('PASS');
    expect(s.stats.storBytes).toBe(0);
    expect(s.under(`${ROOT}${FOLDER}/p`)).toEqual([]);
    expect(s.under(`${ROOT}${FOLDER}/tmp`)).toEqual([]);
  });

  it('refuses a PASV reply naming another host', async () => {
    const s = await server({}, (x) => {
      x.epsv = false;
      x.pasvHost = '10.9.8.7';
    });
    await expect(driver(s).put('folder', variant(), randomBytes(16), { contentType: 'x' })).rejects.toMatchObject({ cls: 'connection' });
    expect(s.stats.dataConnections).toBe(0);
    expect(s.under(`${ROOT}${FOLDER}/p`)).toEqual([]);
  });

  it('works over implicit FTPS', async () => {
    const s = await server({ implicit: true });
    const d = driver(s, { settings: { protocol: 'ftps_implicit' } });
    await d.put('folder', variant(), Buffer.from('implicit'), { contentType: 'x' });
    expect(s.files.get(at(variant()))?.toString()).toBe('implicit');
  });

  it('refuses plain FTP without the deployment flag, dialling nothing', async () => {
    const s = await server({ tls: null });
    await expect(driver(s, { settings: { protocol: 'ftp' } }).head('folder', variant())).rejects.toMatchObject({ code: 'insecure_transport' });
    expect(s.stats.connections).toBe(0);
    const allowed = driver(s, { settings: { protocol: 'ftp' }, allowInsecure: true });
    await allowed.put('folder', variant(), Buffer.from('plain'), { contentType: 'x' });
    expect(s.has(at(variant()))).toBe(true);
  });

  it('refuses CR or LF in a credential before anything is sent, and never puts a credential in an error', async () => {
    const s = await server();
    await expect(driver(s, { password: 'pass\r\nDELE /x' }).head('folder', variant())).rejects.toMatchObject({ code: 'invalid' });
    expect(s.stats.connections).toBe(0);
    const secret = 'Wrong-Secret-4471';
    const error = await driver(s, { password: secret, username: 'mirror-user-x' })
      .head('folder', variant())
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'auth', cls: 'auth', reply: 530 });
    const text = `${String(error)} ${JSON.stringify(error)} ${(error as Error).stack ?? ''}`;
    for (const value of [secret, 'mirror-user-x', FTP_TEST_HOST, '127.0.0.1', FOLDER]) expect(text).not.toContain(value);
  });

  it('writes over an existing file where RNTO over a file is refused (the target goes first)', async () => {
    const s = await server({}, (x) => {
      x.rntoOverRefused = true;
    });
    const d = driver(s);
    await d.put('folder', variant(), Buffer.from('first'), { contentType: 'x' });
    await d.put('folder', variant(), Buffer.from('second, longer'), { contentType: 'x' });
    expect(s.files.get(at(variant()))?.toString()).toBe('second, longer');
    expect(s.under(`${ROOT}${FOLDER}/tmp`)).toEqual([]);
  });

  it('a read-only user: a write is refused and its temporary file never stays; nothing is proven gone', async () => {
    const s = await server({ users: { mirror: { password: 'mirror-pass', root: ROOT, readOnly: true } } }, (x) => x.put(at(variant()), 'kept'));
    const d = driver(s);
    await expect(d.put('folder', variant('210000000000000001'), Buffer.from('x'), { contentType: 'x' })).rejects.toBeInstanceOf(FtpError);
    const proof = await d.withSession(undefined, (session) => ftpDeleteWithProof(session, { ownMark: OWN_MARK, names: [variant()] }));
    expect(proof.proven.size).toBe(0);
    expect(s.has(at(variant()))).toBe(true);
  });

  describe('proofs of absence that cannot lie (D14)', () => {
    async function prove(s: FakeFtpServer, names: string[]) {
      return driver(s).withSession(undefined, (session) => ftpDeleteWithProof(session, { ownMark: OWN_MARK, names }));
    }

    it('a DELE that answers 550 while the file stays leaves it unproven (R2-7, R3-2)', async () => {
      const s = await server({}, (x) => {
        x.put(at(variant()), 'kept');
        x.deleRefuses.add(at(variant()));
      });
      expect((await prove(s, [variant()])).proven.size).toBe(0);
      expect(s.has(at(variant()))).toBe(true);
    });

    it('a DELE that answers 250 and keeps the file proves nothing', async () => {
      const s = await server({}, (x) => {
        x.put(at(variant()), 'kept');
        x.deleLies.add(at(variant()));
      });
      expect((await prove(s, [variant()])).proven.size).toBe(0);
    });

    it('an unreadable folder leaves every name in it unproven (V12)', async () => {
      const leaf = at(variant()).slice(0, at(variant()).lastIndexOf('/'));
      const s = await server({}, (x) => {
        x.put(at(variant()), 'a');
        x.put(at(variant('210000000000000002')), 'b');
        x.deleRefuses.add(at(variant()));
        x.deleRefuses.add(at(variant('210000000000000002')));
        x.unreadable.add(leaf);
        x.sizeHidden.add(leaf);
      });
      expect((await prove(s, [variant(), variant('210000000000000002')])).proven.size).toBe(0);
    });

    it('a folder listed as its parent filtered by its name proves nothing (V25)', async () => {
      const leaf = at(variant()).slice(0, at(variant()).lastIndexOf('/'));
      const s = await server({}, (x) => {
        x.put(at(variant()), 'a');
        x.deleRefuses.add(at(variant()));
        x.parentFiltered.add(leaf);
        x.sizeHidden.add(leaf);
      });
      expect((await prove(s, [variant()])).proven.size).toBe(0);
    });

    it('a known entry or an empty listing followed by a successful RMD proves a name gone', async () => {
      const s = await server({}, (x) => {
        x.put(at(variant()), 'a');
        x.put(at(variant('210000000000000003')), 'b');
      });
      // Another file of the folder is the known entry.
      expect([...(await prove(s, [variant()])).proven]).toEqual([variant()]);
      // The last file: the listing is empty, the leaf's RMD succeeds.
      expect([...(await prove(s, [variant('210000000000000003')])).proven]).toEqual([variant('210000000000000003')]);
      expect(s.dirs.has(at(variant()).slice(0, at(variant()).lastIndexOf('/')))).toBe(false);
    });

    it('an empty listing whose RMD fails on a hidden file proves nothing', async () => {
      const leaf = at(variant()).slice(0, at(variant()).lastIndexOf('/'));
      const s = await server({}, (x) => {
        x.hideDotfilesAlways = true;
        x.put(at(variant()), 'a');
        x.put(`${leaf}/.hidden`, 'x');
      });
      expect((await prove(s, [variant()])).proven.size).toBe(0);
      expect(s.has(`${leaf}/.hidden`)).toBe(true);
    });

    it('a capped listing (226 "truncated") is never complete and proves nothing', async () => {
      const s = await server({}, (x) => {
        x.listCap = 2;
        for (let i = 0; i < 5; i += 1) x.put(at(variant(`21000000000000001${i}`)), 'f');
        x.deleRefuses.add(at(variant('210000000000000010')));
      });
      const listing = await driver(s).withSession(undefined, (session) => session.list(variant().slice(0, variant().lastIndexOf('/'))));
      expect(listing.complete).toBe(false);
      expect((await prove(s, [variant('210000000000000010')])).proven.size).toBe(0);
    });

    it('a missing mark proves nothing', async () => {
      const s = await server({}, (x) => {
        x.put(at(variant()), 'a');
        x.files.delete(at(OWN_MARK));
      });
      const proof = await prove(s, [variant()]);
      expect(proof.markLost).toBe(true);
      expect(proof.proven.size).toBe(0);
    });

    it('a temporary file that stays keeps its target open (V7)', async () => {
      const temp = `tmp/${PHOTO}.1.1080.${Date.now().toString(36)}-abcdEFGH.part`;
      const s = await server({}, (x) => {
        x.put(at(variant()), 'a');
        x.put(at(temp), 'partial');
        x.deleRefuses.add(at(temp));
      });
      const result = await driver(s).withSession(undefined, (session) => ftpProveTargets(session, { ownMark: OWN_MARK, keysOf: new Map([[PHOTO, [variant()]]]) }));
      expect(result.proven).toEqual([]);
      expect(result.failed).toEqual([{ photoId: PHOTO, code: 'temp_left' }]);
      // The batch's own probe never stays.
      expect(s.under(`${ROOT}${FOLDER}/tmp`)).toEqual([at(temp)]);
      // Without the stuck temporary file the same target is proven.
      s.deleRefuses.delete(at(temp));
      s.put(at(variant()), 'again');
      const again = await driver(s).withSession(undefined, (session) => ftpProveTargets(session, { ownMark: OWN_MARK, keysOf: new Map([[PHOTO, [variant()]]]) }));
      expect(again.proven).toEqual([PHOTO]);
      expect(s.under(`${ROOT}${FOLDER}/tmp`)).toEqual([]);
    });
  });

  it('two worker processes and a Test never hold more open control connections than the permits (V19)', async () => {
    const s = await server({}, (x) => {
      for (let i = 0; i < 6; i += 1) x.put(at(variant(`21000000000000002${i}`)), `body-${i}`);
    });
    const memberId = memberSeq++;
    const processes = [lanes('worker-a'), lanes('worker-b')];
    const ds = processes.map((l) => driver(s, { lanes: l, memberId }));
    const job = async (index: number) => {
      const l = processes[index % 2]!;
      const d = ds[index % 2]!;
      const ticket = await enterLane(l, memberId, 2);
      if (ticket === 'slow' || ticket === 'busy') return 'busy';
      try {
        for (let i = 0; i < 6; i += 1) await d.head('folder', variant(`21000000000000002${i}`));
        await d.put('folder', variant(`2100000000000003${index}0`), Buffer.from('w'), { contentType: 'x' });
        return 'ran';
      } finally {
        await ticket.release();
      }
    };
    const test = async () => {
      const l = processes[0]!;
      const holder = l.holder();
      if (!(await l.acquirePermitWait(memberId, holder, 2, { timeoutMs: 20_000 }))) return 'busy';
      try {
        await ds[0]!.head('folder', OWN_MARK);
        return 'ran';
      } finally {
        await l.releasePermit(memberId, holder);
      }
    };
    // Calls without a permit of their own (a probe, a new mark) take one for their length.
    const transient = async (index: number) => ds[index % 2]!.head('folder', OWN_MARK).then(() => 'ran', (e: unknown) => (e as FtpError).code);
    const results = await Promise.all([...Array.from({ length: 6 }, (_, i) => job(i)), test(), ...Array.from({ length: 4 }, (_, i) => transient(i))]);
    expect(results.filter((r) => r === 'ran').length).toBeGreaterThan(2);
    expect(results.every((r) => r === 'ran' || r === 'busy' || r === 'member_busy')).toBe(true);
    expect(s.stats.maxOpen).toBeLessThanOrEqual(2);
    // Every connection closed with its permit.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(s.stats.open).toBe(0);
    for (const l of processes) expect(l.connectionsOpen(memberId)).toBe(0);
  });
});
