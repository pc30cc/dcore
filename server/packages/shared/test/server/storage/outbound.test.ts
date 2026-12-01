import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { createServer as createTcpServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildConnector } from 'undici';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  OutboundError,
  OutboundGuard,
  parseStoragePrivateAllow,
  readDefaultGateways,
  storageAddressAllowed,
  storageAddressKey,
  type ResolvedAddress,
} from '../../../src/server/index.js';

const none = { allow: new Set<string>(), blocked: new Set<string>() };

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

function outboundCode(error: unknown): string | undefined {
  let current = error as { outboundCode?: string; cause?: unknown } | undefined;
  for (let i = 0; i < 5 && current; i += 1) {
    if (current.outboundCode) return current.outboundCode;
    current = current.cause as typeof current;
  }
  return undefined;
}

describe('the address rule', () => {
  it.each([
    '127.0.0.1',
    '127.255.0.9',
    '::1',
    '169.254.169.254',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '100.64.0.1',
    '0.0.0.0',
    '::',
    '240.0.0.1',
    '198.18.0.1',
    '192.0.0.1',
    '224.0.0.1',
    '255.255.255.255',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'fec0::1',
    '[::ffff:7f00:1]',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '64:ff9b::7f00:1',
    '64:ff9b::a00:1',
    '2002:7f00:1::',
    '2002:a00:1::1',
    '2001::1',
    '::7f00:1',
    '::a00:1',
    '2001:db8::1',
    'fe80::1%eth0',
    'not an address',
  ])('refuses %s', (address) => {
    expect(storageAddressAllowed(address, none)).toBe(false);
  });

  it.each(['203.0.114.7', '[2a10:1234::5]', '2a10:1234::5', '::ffff:203.0.114.7', '64:ff9b::cb00:7207', '2002:cb00:7207::1'])('admits the public address %s', (address) => {
    expect(storageAddressAllowed(address, none)).toBe(true);
  });

  it('unwraps mapped, NAT64 and 6to4 forms to one key', () => {
    expect(storageAddressKey('::ffff:203.0.114.7')).toBe('203.0.114.7');
    expect(storageAddressKey('64:ff9b::cb00:7207')).toBe('203.0.114.7');
    expect(storageAddressKey('2002:cb00:7207::1')).toBe('203.0.114.7');
    expect(storageAddressKey('::7f00:1')).toBeNull();
  });

  it('takes single addresses only in the private allow list', () => {
    const allow = parseStoragePrivateAllow('10.0.0.5, 10.0.0.6/32 fd00::5/128 [fd00::6]');
    expect(allow).toEqual(['10.0.0.5', '10.0.0.6', storageAddressKey('fd00::5'), storageAddressKey('fd00::6')]);
    expect(() => parseStoragePrivateAllow('10.0.0.0/24')).toThrow(/single addresses/);
    expect(() => parseStoragePrivateAllow('fd00::/64')).toThrow(/single addresses/);
    expect(() => parseStoragePrivateAllow('10.0.0.5/31')).toThrow(/single addresses/);
    expect(() => parseStoragePrivateAllow('storage.example.com')).toThrow(/not an address/);
    expect(() => parseStoragePrivateAllow('::1')).toThrow(/never be allowed/);
    expect(parseStoragePrivateAllow(undefined)).toEqual([]);
    const policy = { allow: new Set(allow), blocked: new Set<string>() };
    expect(storageAddressAllowed('10.0.0.5', policy)).toBe(true);
    expect(storageAddressAllowed('::ffff:10.0.0.6', policy)).toBe(true);
    expect(storageAddressAllowed('10.0.0.7', policy)).toBe(false);
    expect(storageAddressAllowed('10.0.0.5', { allow: new Set(allow), blocked: new Set(['10.0.0.5']) })).toBe(false);
  });
});

describe('the blocked set: the stack and the gateways', () => {
  let proc: string;

  beforeAll(() => {
    proc = mkdtempSync(join(tmpdir(), 'route-'));
    mkdirSync(join(proc, 'net'));
    writeFileSync(
      join(proc, 'net', 'route'),
      [
        'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT',
        'eth0\t00000000\t010011AC\t0003\t0\t0\t0\t00000000\t0\t0\t0',
        'eth0\t000011AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0',
        'eth1\t0000000A\t0100000A\t0003\t0\t0\t0\t000000FF\t0\t0\t0',
        '',
      ].join('\n'),
    );
    writeFileSync(
      join(proc, 'net', 'ipv6_route'),
      [
        '00000000000000000000000000000000 00 00000000000000000000000000000000 00 fe800000000000000000000000000001 00000400 00000001 00000000 00000003 eth0',
        'fd000000000000000000000000000000 40 00000000000000000000000000000000 00 00000000000000000000000000000000 00000100 00000001 00000000 00000001 eth0',
        '',
      ].join('\n'),
    );
  });

  afterAll(() => rmSync(proc, { recursive: true, force: true }));

  it('reads every gateway of both routing tables', async () => {
    expect((await readDefaultGateways(proc)).sort()).toEqual(['10.0.0.1', '172.17.0.1', storageAddressKey('fe80::1')!].sort());
    expect(await readDefaultGateways(join(proc, 'missing'))).toEqual([]);
  });

  it('refuses a stack service and a gateway even when listed, and follows a service to its new address', async () => {
    const answers: Record<string, ResolvedAddress[][]> = { minio: [[{ address: '10.1.1.1', family: 4 }], [{ address: '10.1.1.2', family: 4 }]] };
    const lookup = async (host: string): Promise<ResolvedAddress[]> => {
      const queue = answers[host];
      if (!queue || queue.length === 0) throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
      return queue.length > 1 ? queue.shift()! : queue[0]!;
    };
    const guard = new OutboundGuard({ allow: parseStoragePrivateAllow('10.1.1.1 10.1.1.2 172.17.0.1 10.0.0.5'), lookup, serviceNames: ['minio', 'kv-core'], procRoot: proc });
    await guard.refreshBlocked();
    expect(guard.permits('172.17.0.1', 443)).toBe(false);
    expect(guard.permits('10.1.1.1', 443)).toBe(false);
    expect(guard.permits('10.1.1.2', 443)).toBe(true);
    expect(guard.permits('10.0.0.5', 443)).toBe(true);
    // The container was recreated with a new address: refused there now, and its old address is a plain listed one.
    await guard.refreshBlocked();
    expect(guard.permits('10.1.1.2', 443)).toBe(false);
    expect(guard.permits('10.1.1.1', 443)).toBe(true);
  });
});

describe('connections through the guard', () => {
  const servers: Server[] = [];
  let ports: { a: number; b: number };
  let hitsB = 0;

  beforeAll(async () => {
    const b = createHttpServer((_req, res) => {
      hitsB += 1;
      res.end('second');
    });
    servers.push(b);
    const portB = await listen(b);
    const a = createHttpServer((req, res) => {
      if (req.url === '/redirect') {
        res.writeHead(307, { location: `http://127.0.0.1:${portB}/` });
        res.end();
        return;
      }
      res.end('ok');
    });
    servers.push(a);
    ports = { a: await listen(a), b: portB };
  });

  afterAll(async () => {
    for (const server of servers) await close(server);
  });

  it('refuses literal forms without a lookup', async () => {
    let lookups = 0;
    const guard = new OutboundGuard({
      allowInsecure: true,
      lookup: async () => {
        lookups += 1;
        return [{ address: '127.0.0.1', family: 4 }];
      },
    });
    for (const host of ['2130706433', '0x7f.1', '017700000001', '127.1', '[::ffff:7f00:1]']) {
      expect(outboundCode(await rejection(guard.resolve(host, 80)))).toBe('address_refused');
    }
    const fetch = guard.fetch();
    for (const host of ['2130706433', '0x7f.1', '017700000001']) {
      expect(outboundCode(await rejection(fetch(`http://${host}:${ports.a}/`)))).toBe('address_refused');
    }
    await fetch.close();
    expect(lookups).toBe(0);
  });

  it('never follows a redirect, so the second server is never contacted', async () => {
    const guard = new OutboundGuard({ allowInsecure: true, rule: (address) => address === '127.0.0.1' });
    const fetch = guard.fetch();
    expect(outboundCode(await rejection(fetch(`http://127.0.0.1:${ports.a}/redirect`)))).toBe('redirect_refused');
    expect(hitsB).toBe(0);
    expect(await (await fetch(`http://127.0.0.1:${ports.a}/`)).text()).toBe('ok');
    await fetch.close();
  });

  it('refuses plain http unless insecure transport is allowed', async () => {
    const guard = new OutboundGuard({ rule: () => true });
    const fetch = guard.fetch();
    expect(outboundCode(await rejection(fetch(`http://127.0.0.1:${ports.a}/`)))).toBe('insecure_transport');
    await fetch.close();
  });

  it('resolves a name once per connection, checks every address it gave, and connects only to a checked one', async () => {
    const answers: ResolvedAddress[][] = [
      [{ address: '127.0.0.1', family: 4 }],
      [{ address: '127.0.0.9', family: 4 }],
      [
        { address: '127.0.0.1', family: 4 },
        { address: '10.0.0.1', family: 4 },
      ],
    ];
    let lookups = 0;
    const guard = new OutboundGuard({
      allowInsecure: true,
      rule: (address, port) => address === '127.0.0.1' && port === ports.a,
      lookup: async () => {
        lookups += 1;
        return answers.shift() ?? [];
      },
    });
    const first = guard.fetch();
    expect(await (await first(`http://storage.example.com:${ports.a}/`)).text()).toBe('ok');
    expect(lookups).toBe(1);
    await first.close();
    // The name now answers an address the rule refuses: no connection is made.
    const second = guard.fetch();
    expect(outboundCode(await rejection(second(`http://storage.example.com:${ports.a}/`)))).toBe('address_refused');
    await second.close();
    // One refused address among several refuses the name.
    expect(outboundCode(await rejection(guard.resolve('storage.example.com', ports.a)))).toBe('address_refused');
    // The rule is by port too: the second server's port is not admitted.
    expect(outboundCode(await rejection(guard.resolve('127.0.0.1', ports.b)))).toBe('address_refused');
  });

  it('refuses a socket whose remote address is not the checked one (DNS rebinding)', async () => {
    const guard = new OutboundGuard({
      allowInsecure: true,
      rule: (address) => address === '127.0.0.5',
      lookup: async () => [{ address: '127.0.0.5', family: 4 }],
    });
    const real = buildConnector({});
    // A connector that lands somewhere else than the address it was given.
    const elsewhere: buildConnector.connector = (opts, callback) => real({ ...opts, hostname: '127.0.0.1' }, callback);
    const fetch = guard.fetch({ base: elsewhere });
    expect(outboundCode(await rejection(fetch(`http://storage.example.com:${ports.a}/`)))).toBe('address_refused');
    await fetch.close();
  });

  it('opens FTP sockets to the checked address only, and checks them once connected', async () => {
    const tcp = createTcpServer((socket) => {
      socket.on('error', () => undefined);
      socket.end('220 ready\r\n');
    });
    const port = await new Promise<number>((resolve) => tcp.listen(0, '127.0.0.1', () => resolve((tcp.address() as AddressInfo).port)));
    const guard = new OutboundGuard({ rule: (address, p) => address === '127.0.0.1' && p === port, lookup: async () => [{ address: '127.0.0.1', family: 4 }] });
    const socket = await guard.socket('ftp.example.com', port);
    expect(socket.remoteAddress).toBe('127.0.0.1');
    socket.destroy();
    expect(outboundCode(await rejection(guard.socket('ftp.example.com', port + 1)))).toBe('address_refused');
    const refused = new OutboundGuard({ lookup: async () => [{ address: '127.0.0.1', family: 4 }] });
    expect(outboundCode(await rejection(refused.socket('ftp.example.com', port)))).toBe('address_refused');
    await new Promise<void>((resolve) => tcp.close(() => resolve()));
  });

  it('names no host or address in its errors', async () => {
    const guard = new OutboundGuard({ lookup: async () => [{ address: '10.20.30.40', family: 4 }] });
    const error = (await rejection(guard.resolve('secret-host.example.com', 443))) as OutboundError;
    expect(error).toBeInstanceOf(OutboundError);
    expect(`${error.message} ${error.stack ?? ''}`).not.toMatch(/secret-host|10\.20\.30\.40/);
    const missing = new OutboundGuard({ lookup: async () => Promise.reject(Object.assign(new Error('getaddrinfo ENOTFOUND secret-host.example.com'), { code: 'ENOTFOUND' })) });
    const dns = (await rejection(missing.resolve('secret-host.example.com', 443))) as OutboundError;
    expect(dns.outboundCode).toBe('dns');
    expect(dns.message).not.toMatch(/secret-host/);
  });
});

// TLS with a certificate made at test time: the socket goes to the checked address while the name verifies.
const hasOpenssl = (() => {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
if (!hasOpenssl && process.env['REQUIRE_INTEGRATION'] === '1') throw new Error('REQUIRE_INTEGRATION=1 but the openssl CLI is missing');

describe.skipIf(!hasOpenssl)('https through the guard', () => {
  let dir: string;
  let server: Server;
  let port: number;
  let pem: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tls-'));
    execFileSync(
      'openssl',
      ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', '/CN=storage.example.com', '-addext', 'subjectAltName=DNS:storage.example.com', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')],
      { stdio: 'ignore' },
    );
    pem = readFileSync(join(dir, 'cert.pem'), 'utf8');
    server = createHttpsServer({ key: readFileSync(join(dir, 'key.pem')), cert: pem }, (_req, res) => res.end('secure'));
    port = await listen(server);
  });

  afterAll(async () => {
    await close(server);
    rmSync(dir, { recursive: true, force: true });
  });

  it('verifies the certificate against the name while connecting to the checked address', async () => {
    const guard = new OutboundGuard({ rule: (address, p) => address === '127.0.0.1' && p === port, lookup: async () => [{ address: '127.0.0.1', family: 4 }] });
    const fetch = guard.fetch({ tls: { ca: [pem] } });
    expect(await (await fetch(`https://storage.example.com:${port}/`)).text()).toBe('secure');
    await fetch.close();
    // Another name on the same address does not verify.
    const other = new OutboundGuard({ rule: (address, p) => address === '127.0.0.1' && p === port, lookup: async () => [{ address: '127.0.0.1', family: 4 }] });
    const wrong = other.fetch({ tls: { ca: [pem] } });
    await expect(wrong(`https://other.example.com:${port}/`)).rejects.toThrow();
    await wrong.close();
  });
});
