import { promises as dns } from 'node:dns';
import { readFile } from 'node:fs/promises';
import net from 'node:net';
import tls from 'node:tls';
import ipaddr from 'ipaddr.js';
import { Agent, buildConnector, fetch as undiciFetch } from 'undici';
import type { Fetch } from '../clients/http.js';
import { canonicalStorageHost } from './location.js';

/**
 * The outbound guard of every connection to a pool member the panel added
 * (SSRF on the connected socket):
 *
 * - **Addresses**: only public unicast addresses, after unwrapping IPv4-mapped,
 *   NAT64 (`64:ff9b::/96`) and 6to4 (`2002::/16`) forms; the IPv4-compatible
 *   block `::/96` is refused outright. That refuses loopback, private,
 *   link-local (the cloud metadata address included), CGNAT, unspecified,
 *   broadcast, multicast, reserved, ULA, site-local and Teredo. A private
 *   address passes only when it is listed one by one (`STORAGE_PRIVATE_ALLOW`,
 *   single addresses only), and never when it is one of the stack's own
 *   services or a default gateway (resolved again at every Test and tick).
 * - **Connections**: a literal host is checked before connecting (the URL
 *   parser has already turned `2130706433` or `0x7f.1` into `127.0.0.1`), a
 *   name is resolved once per connection and every address it gave is
 *   checked, the socket connects to a checked address only (the name stays
 *   the TLS server name), and the socket's `remoteAddress` is checked again
 *   once connected, so DNS rebinding cannot swap the address.
 * - **Redirects**: never followed; any 3xx is `redirect_refused`.
 * - **Transport**: https only (and FTPS), plain http only where the
 *   deployment allows insecure transport (never in production).
 *
 * Errors carry a code (`address_refused`, `insecure_transport`,
 * `redirect_refused`, `dns`), never the host or the address.
 */

export type OutboundCode = 'address_refused' | 'insecure_transport' | 'redirect_refused' | 'dns';

export class OutboundError extends Error {
  /** Read by `networkErrorCode`, so a client wrapping this error reports the code. */
  readonly outboundCode: OutboundCode;

  constructor(code: OutboundCode, message: string) {
    super(message);
    this.name = 'OutboundError';
    this.outboundCode = code;
  }
}

/** The docker compose names of the stack's own services: never a pool member, even when an address of theirs is listed. */
export const STORAGE_STACK_SERVICES = [
  'postgres',
  'pgbouncer',
  'kv-core',
  'kv-cache',
  'kv-rt',
  'minio',
  'media',
  'api',
  'worker',
  'centrifugo',
  'livekit',
  'admin',
  'web',
] as const;

type IpAddress = ipaddr.IPv4 | ipaddr.IPv6;

function embeddedIPv4(hi: number, lo: number): ipaddr.IPv4 {
  return new ipaddr.IPv4([hi >> 8, hi & 0xff, lo >> 8, lo & 0xff]);
}

/**
 * The address to judge: brackets stripped, IPv4-mapped, NAT64 and 6to4 unwrapped; null for anything that is not an
 * address or lies in the IPv4-compatible block `::/96` (which ipaddr.js would call unicast).
 */
function judged(text: string): IpAddress | null {
  const bare = text.trim().replace(/^\[(.*)\]$/, '$1');
  if (net.isIP(bare) === 0) return null;
  let ip: IpAddress;
  try {
    ip = ipaddr.parse(bare);
  } catch {
    return null;
  }
  if (ip.kind() === 'ipv6') {
    const v6 = ip as ipaddr.IPv6;
    if (v6.zoneId !== undefined) return null;
    const p = v6.parts;
    if (p[0] === 0 && p[1] === 0 && p[2] === 0 && p[3] === 0 && p[4] === 0 && p[5] === 0) return null;
    if (v6.isIPv4MappedAddress()) return v6.toIPv4Address();
    if (p[0] === 0x64 && p[1] === 0xff9b && p[2] === 0 && p[3] === 0 && p[4] === 0 && p[5] === 0) return embeddedIPv4(p[6]!, p[7]!);
    if (p[0] === 0x2002) return embeddedIPv4(p[1]!, p[2]!);
  }
  return ip;
}

/** One spelling per address (unwrapped): what the allow and blocked sets hold. */
export function storageAddressKey(address: string): string | null {
  const ip = judged(address);
  if (!ip) return null;
  return ip.kind() === 'ipv4' ? ip.toString() : (ip as ipaddr.IPv6).toNormalizedString();
}

export interface StorageAddressPolicy {
  /** Single addresses allowed even though they are not public (keys from {@link storageAddressKey}). */
  allow: ReadonlySet<string>;
  /** Addresses refused even when listed: the stack's services and the default gateways. */
  blocked: ReadonlySet<string>;
}

/** Whether a pool member may be reached at an address. */
export function storageAddressAllowed(address: string, policy: StorageAddressPolicy): boolean {
  const ip = judged(address);
  if (!ip) return false;
  const key = ip.kind() === 'ipv4' ? ip.toString() : (ip as ipaddr.IPv6).toNormalizedString();
  if (policy.blocked.has(key)) return false;
  if (policy.allow.has(key)) return true;
  return ip.range() === 'unicast';
}

/**
 * `STORAGE_PRIVATE_ALLOW`: single addresses, comma or space separated, each bare or with `/32` (IPv4) or `/128`
 * (IPv6). A wider entry is a configuration error (a range could cover the Docker gateway, the stack's subnet or the
 * host's LAN). Returns the address keys.
 */
export function parseStoragePrivateAllow(text: string | undefined): string[] {
  if (text === undefined || text.trim() === '') return [];
  const out: string[] = [];
  for (const entry of text.split(/[\s,]+/).filter(Boolean)) {
    const match = /^([^/]+)(?:\/(\d{1,3}))?$/.exec(entry);
    const address = match?.[1]?.replace(/^\[(.*)\]$/, '$1') ?? '';
    const family = net.isIP(address);
    if (!match || family === 0) throw new Error('STORAGE_PRIVATE_ALLOW holds an entry that is not an address');
    if (match[2] !== undefined && Number(match[2]) !== (family === 4 ? 32 : 128)) {
      throw new Error('STORAGE_PRIVATE_ALLOW takes single addresses only (/32 or /128)');
    }
    const key = storageAddressKey(address);
    if (key === null) throw new Error('STORAGE_PRIVATE_ALLOW holds an address that can never be allowed');
    out.push(key);
  }
  return out;
}

function hexIPv4LittleEndian(hex: string): string | null {
  if (!/^[0-9A-Fa-f]{8}$/.test(hex)) return null;
  const n = Number.parseInt(hex, 16);
  return [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff].join('.');
}

function hexIPv6(hex: string): string | null {
  if (!/^[0-9A-Fa-f]{32}$/.test(hex)) return null;
  return (hex.match(/.{4}/g) ?? []).join(':');
}

/** The gateways of the routing tables (`/proc/net/route`, `/proc/net/ipv6_route`): they serve the host's own ports. */
export async function readDefaultGateways(procRoot = '/proc'): Promise<string[]> {
  const gateways = new Set<string>();
  const v4 = await readFile(`${procRoot}/net/route`, 'utf8').catch(() => '');
  for (const line of v4.split('\n').slice(1)) {
    const columns = line.trim().split(/\s+/);
    const gateway = columns[2] ? hexIPv4LittleEndian(columns[2]) : null;
    if (gateway && gateway !== '0.0.0.0') gateways.add(gateway);
  }
  const v6 = await readFile(`${procRoot}/net/ipv6_route`, 'utf8').catch(() => '');
  for (const line of v6.split('\n')) {
    const columns = line.trim().split(/\s+/);
    const gateway = columns[4] ? hexIPv6(columns[4]) : null;
    if (gateway && !/^[0:]+$/.test(gateway)) gateways.add(gateway);
  }
  return [...gateways].map((g) => storageAddressKey(g)).filter((g): g is string => g !== null);
}

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

/** A name to every address it has (the system resolver by default). */
export type LookupAll = (host: string) => Promise<ResolvedAddress[]>;

export const systemLookupAll: LookupAll = async (host) =>
  (await dns.lookup(host, { all: true, verbatim: true })).map((entry) => ({ address: entry.address, family: entry.family === 6 ? 6 : 4 }));

export interface OutboundGuardOptions {
  /** Address keys allowed although not public (`parseStoragePrivateAllow`). */
  allow?: readonly string[] | undefined;
  /** Plain http and FTP (development only; refused in production by the configuration). */
  allowInsecure?: boolean | undefined;
  lookup?: LookupAll | undefined;
  serviceNames?: readonly string[] | undefined;
  procRoot?: string | undefined;
  /**
   * Replaces the address rule (tests: admit only the test server's own address and port). The blocked set still
   * applies.
   */
  rule?: ((address: string, port: number) => boolean) | undefined;
}

type Connector = buildConnector.connector;

export interface GuardedFetch extends Fetch {
  /** Closes the connections kept for reuse. */
  close(): Promise<void>;
}

export class OutboundGuard {
  readonly allowInsecure: boolean;
  private readonly allow: ReadonlySet<string>;
  private blocked: ReadonlySet<string> = new Set();
  private readonly lookup: LookupAll;
  private readonly serviceNames: readonly string[];
  private readonly procRoot: string;
  private readonly rule: ((address: string, port: number) => boolean) | undefined;

  constructor(options: OutboundGuardOptions = {}) {
    this.allow = new Set(options.allow ?? []);
    this.allowInsecure = options.allowInsecure ?? false;
    this.lookup = options.lookup ?? systemLookupAll;
    this.serviceNames = options.serviceNames ?? STORAGE_STACK_SERVICES;
    this.procRoot = options.procRoot ?? '/proc';
    this.rule = options.rule;
  }

  /**
   * Re-reads what is refused even when listed: the addresses the stack's service names resolve to now (a recreated
   * container has a new one) and the routing tables' gateways. A name that does not resolve is skipped.
   */
  async refreshBlocked(): Promise<void> {
    const next = new Set<string>(await readDefaultGateways(this.procRoot));
    const resolved = await Promise.all(this.serviceNames.map((name) => this.lookup(name).catch((): ResolvedAddress[] => [])));
    for (const list of resolved) {
      for (const entry of list) {
        const key = storageAddressKey(entry.address);
        if (key) next.add(key);
      }
    }
    this.blocked = next;
  }

  /** The address keys refused even when listed (diagnostics and tests). */
  blockedAddresses(): string[] {
    return [...this.blocked];
  }

  /** Whether a connection to `address`:`port` may be made. */
  permits(address: string, port: number): boolean {
    const key = storageAddressKey(address);
    if (key === null || this.blocked.has(key)) return false;
    if (this.rule) return this.rule(key, port);
    return storageAddressAllowed(address, { allow: this.allow, blocked: this.blocked });
  }

  /**
   * The addresses a host may be reached at: a literal is checked without a lookup; a name is resolved once and every
   * address it gave must pass (one refused address refuses the name).
   */
  async resolve(host: string, port: number): Promise<ResolvedAddress[]> {
    let canonical: string;
    try {
      canonical = canonicalStorageHost(host).replace(/^\[(.*)\]$/, '$1');
    } catch {
      throw new OutboundError('address_refused', 'not a host name');
    }
    const family = net.isIP(canonical);
    if (family !== 0) {
      if (!this.permits(canonical, port)) throw new OutboundError('address_refused', 'the address is not allowed');
      return [{ address: canonical, family: family === 6 ? 6 : 4 }];
    }
    let addresses: ResolvedAddress[];
    try {
      addresses = await this.lookup(canonical);
    } catch {
      throw new OutboundError('dns', 'the name does not resolve');
    }
    if (addresses.length === 0) throw new OutboundError('dns', 'the name does not resolve');
    for (const entry of addresses) {
      if (!this.permits(entry.address, port)) throw new OutboundError('address_refused', 'the name resolves to an address that is not allowed');
    }
    return addresses;
  }

  /** After connecting: the peer is the address that was checked, and it still passes. Throws (the caller destroys the socket). */
  assertConnected(socket: net.Socket, expected: string, port: number): void {
    const remote = socket.remoteAddress;
    if (remote === undefined || storageAddressKey(remote) !== storageAddressKey(expected) || !this.permits(remote, port)) {
      throw new OutboundError('address_refused', 'the connected address is not the checked one');
    }
  }

  /**
   * An undici connector: resolves and checks, connects to the checked address with the name as the TLS server name,
   * then checks the connected socket. `base` replaces undici's own connector (tests).
   */
  connector(options: { timeoutMs?: number | undefined; tls?: tls.ConnectionOptions | undefined; base?: Connector | undefined } = {}): Connector {
    const base = options.base ?? buildConnector({ ...(options.tls ?? {}), timeout: options.timeoutMs ?? 5_000 } as buildConnector.BuildOptions);
    return (opts, callback) => {
      const port = Number(opts.port) || (opts.protocol === 'https:' ? 443 : 80);
      if (opts.protocol !== 'https:' && !this.allowInsecure) {
        callback(new OutboundError('insecure_transport', 'https is required'), null);
        return;
      }
      this.resolve(opts.hostname, port).then(
        (addresses) => {
          const chosen = addresses[0]!;
          const servername = opts.servername ?? (net.isIP(opts.hostname) === 0 ? opts.hostname : undefined);
          base({ ...opts, hostname: chosen.address, ...(servername ? { servername } : {}) }, (error, socket) => {
            if (error || !socket) {
              callback(error ?? new OutboundError('address_refused', 'no socket'), null);
              return;
            }
            try {
              this.assertConnected(socket, chosen.address, port);
            } catch (refused) {
              socket.destroy();
              callback(refused as Error, null);
              return;
            }
            callback(null, socket);
          });
        },
        (error: unknown) => callback(error instanceof Error ? error : new OutboundError('address_refused', 'refused'), null),
      );
    };
  }

  /**
   * A fetch for one member: undici's own fetch over an Agent whose every connection goes through {@link connector},
   * redirects never followed (any 3xx is `redirect_refused`), plain http refused unless allowed.
   */
  fetch(options: { timeoutMs?: number | undefined; tls?: tls.ConnectionOptions | undefined; base?: Connector | undefined } = {}): GuardedFetch {
    const agent = new Agent({ connect: this.connector(options) });
    const guarded = async (input: string | URL, init?: RequestInit): Promise<Response> => {
      const url = new URL(String(input));
      if (url.protocol !== 'https:' && !(url.protocol === 'http:' && this.allowInsecure)) {
        throw new OutboundError('insecure_transport', 'https is required');
      }
      const response = (await undiciFetch(url, { ...(init as object), redirect: 'manual', dispatcher: agent })) as unknown as Response;
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel().catch(() => undefined);
        throw new OutboundError('redirect_refused', 'a redirect is never followed');
      }
      return response;
    };
    return Object.assign(guarded, { close: () => agent.close() });
  }

  /**
   * A TCP (or implicit TLS) connection for FTP: resolved and checked, opened to the checked address with the name as
   * the TLS server name, checked again once connected. Data connections go only to the control connection's address.
   */
  async socket(host: string, port: number, options: { tls?: tls.ConnectionOptions | undefined; timeoutMs?: number | undefined; signal?: AbortSignal | undefined } = {}): Promise<net.Socket> {
    const [chosen] = await this.resolve(host, port);
    const address = chosen!.address;
    const canonical = canonicalStorageHost(host).replace(/^\[(.*)\]$/, '$1');
    const servername = net.isIP(canonical) === 0 ? canonical : undefined;
    return new Promise<net.Socket>((resolve, reject) => {
      const socket = options.tls
        ? tls.connect({ ...options.tls, host: address, port, ...(servername ? { servername } : {}) })
        : net.connect({ host: address, port });
      const fail = (error: Error) => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
        socket.destroy();
        reject(error);
      };
      const onAbort = () => fail(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      const timer = setTimeout(() => fail(Object.assign(new Error('connect timed out'), { code: 'ETIMEDOUT' })), options.timeoutMs ?? 5_000);
      if (options.signal?.aborted) {
        onAbort();
        return;
      }
      options.signal?.addEventListener('abort', onAbort, { once: true });
      socket.once(options.tls ? 'secureConnect' : 'connect', () => {
        try {
          this.assertConnected(socket, address, port);
        } catch (error) {
          fail(error as Error);
          return;
        }
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
        socket.removeListener('error', fail);
        // An error before the caller attaches its own listener must not be an uncaught exception: the socket
        // is destroyed by it either way and emits 'close', which every caller sees.
        socket.on('error', ignoreSocketError);
        resolve(socket);
      });
      socket.once('error', fail);
    });
  }
}

/** The listener every socket {@link OutboundGuard.socket} hands out keeps (callers add their own). */
function ignoreSocketError(): void {
  // The error destroys the socket and its 'close' follows; nothing else to do here.
  return undefined;
}
