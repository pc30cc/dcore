import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import net from 'node:net';
import { Readable, Writable } from 'node:stream';
import tls from 'node:tls';
import {
  OutboundError,
  STORAGE_DEADLINES,
  STORAGE_GRAMMAR,
  StorageGrammarError,
  assertOurs,
  canonicalStorageHost,
  ftpListingReadFolder,
  ftpNameGone,
  ftpReplyAdmitsFailure,
  ftpTempPath,
  isBackupCopy,
  isLocalRead,
  networkErrorCode,
  normalizeFtpFolder,
  parseMarkKey,
  storageBackupTempName,
  type FtpListing,
  type OutboundGuard,
  type SizeReply,
  type StorageBucket,
  type StorageBucketState,
  type StorageCallContext,
  type StorageCallOp,
  type StorageDriver,
  type StorageDriverLane,
  type StorageErrorClass,
  type StorageFileSource,
  type StorageListPage,
  type StorageMarks,
} from '@app/shared/server';
import { Client, FTPError, type FTPResponse } from 'basic-ftp';
import { downloadTo } from 'basic-ftp/dist/transfer.js';
import type { StorageLanes } from './lanes.js';

/**
 * The FTP driver of a pool member (D11, D12, D14, D20):
 *
 * - **Connections.** A control connection is opened to the address the
 *   outbound guard checked (the name stays the TLS server name), only while
 *   this process holds one of the member's permits, and closed when the
 *   permit goes back: this process never keeps more connections to a member
 *   than permits of it. A call made without a permit (the half-open probe,
 *   a new mark) takes one for its own length. Passive mode only (EPSV, then
 *   PASV naming the control host); data connections go to the control
 *   connection's address.
 * - **TLS.** Explicit FTPS by default, implicit FTPS, plain FTP only where
 *   the deployment allows insecure transport. `verify` checks the chain and
 *   the name; `pin` trusts only the certificate whose SHA-256 the owner
 *   pasted (the anchor a Test recorded): `ca` is that certificate,
 *   `allowPartialTrustChain` lets a pinned leaf that is not self-signed be an
 *   anchor, and the identity check compares the fingerprint. The data
 *   connections copy the control connection's TLS options, so a data port
 *   answered with another certificate fails its handshake before a byte is
 *   written. The certificate is checked before USER and PASS.
 * - **Writes** go to `tmp/<id>.<ver>.<size>.<ms36>-<rand8>.part`, are checked
 *   by SIZE, then renamed over the target (deleted first when present) and
 *   checked again; any failure deletes the temporary file.
 * - **Listings**: MLSD when FEAT names MLST, else `LIST -a`, else `LIST`;
 *   names and sizes are read, never times. A listing that reached the cap,
 *   was cut by its byte limit, or whose 226 text admits a failure is never
 *   complete.
 * - **Proofs** (D14): a DELE reply proves nothing. A name is gone when SIZE
 *   answers 550, it is missing from a listing that read its folder (an
 *   entry known from an earlier listing in the same batch, the batch's own
 *   probe, or an empty listing followed by a successful RMD), and the
 *   member's mark answers SIZE 213 at the start and at the end.
 * - **Errors** carry the verb and the reply code or a class word; never a
 *   path, a host, a user name, a password or a server's text.
 */

export type FtpProtocol = 'ftps' | 'ftps_implicit' | 'ftp';
export type FtpListMode = 'mlsd' | 'list-a' | 'list';

export interface FtpMemberSettings {
  protocol: FtpProtocol;
  tls: 'verify' | 'pin';
  certSha256: string | null;
  concurrency: number;
  maxCps: number;
  listCap: number;
  timeoutMs: number;
}

export interface FtpMemberLocation {
  host: string;
  port: number;
  folder: string;
}

export const FTP_LIMITS = {
  /** A listing past this many bytes is cut (never complete). */
  listingBytes: 8 * 1024 * 1024,
  /** A listing still sending past this many bytes ends the connection. */
  listingHardBytes: 32 * 1024 * 1024,
  /** A call without a permit of its own waits this long for one. */
  transientWaitMs: 20_000,
  /** A delete batch stops starting folders this long before its deadline. */
  batchMarginMs: 20_000,
} as const;

/** A failed FTP call: the verb and the reply code (or a class word), never a path, a name or a server's text. */
export class FtpError extends Error {
  /** What counters, delete targets and Test steps keep. */
  readonly code: string;
  /** What the member's breaker hears. */
  readonly cls: StorageErrorClass;
  /** The server's reply code; 0 when no reply came (the connection is then closed). */
  readonly reply: number;
  /** The command or phase that failed (`connect`, `AUTH`, `USER`, a verb). */
  readonly verb: string;

  constructor(verb: string, code: string, cls: StorageErrorClass, reply = 0) {
    super(reply > 0 ? `${verb} ${reply}` : `${verb} ${code}`);
    this.name = 'FtpError';
    this.verb = verb;
    this.code = code;
    this.cls = cls;
    this.reply = reply;
  }
}

function replyClass(reply: number): { code: string; cls: StorageErrorClass } {
  if (reply === 530 || reply === 532 || reply === 332) return { code: 'auth', cls: 'auth' };
  if (reply === 425 || reply === 426) return { code: 'connection', cls: 'connection' };
  if (reply >= 400 && reply < 500) return { code: 'throttle', cls: 'throttle' };
  return { code: 'refused', cls: 'other' };
}

const CERT_CODES = /CERT|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|SELF_SIGNED|ALTNAME|PIN/;

function certFailure(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current !== null && typeof current === 'object'; depth += 1) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && CERT_CODES.test(code)) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** Any failure as an {@link FtpError} (a server reply keeps its code; anything else is a class word). */
export function ftpErrorOf(verb: string, error: unknown, signal?: AbortSignal): FtpError {
  if (error instanceof FtpError) return error;
  if (signal?.aborted) return new FtpError(verb, 'aborted', 'aborted');
  if (error instanceof FTPError) {
    const c = replyClass(error.code);
    return new FtpError(verb, c.code, c.cls, error.code);
  }
  if (error instanceof OutboundError) return new FtpError(verb, error.outboundCode, 'connection');
  if (certFailure(error)) return new FtpError(verb, 'cert_untrusted', 'connection');
  const code = networkErrorCode(error);
  return new FtpError(verb, code === 'tls' ? 'tls' : code === 'timeout' ? 'timeout' : 'connection', 'connection');
}

/** The SHA-256 of a certificate (DER), hex. */
export function certificateSha256(der: Buffer): string {
  return createHash('sha256').update(der).digest('hex');
}

/** The PEM of a certificate given as PEM text: its SHA-256 (null when it does not parse). */
export function pemSha256(pem: string): string | null {
  try {
    return certificateSha256(new X509Certificate(pem).raw);
  } catch {
    return null;
  }
}

/** A Writable that keeps at most `keep` bytes and fails past `hard` (the run's data never grows unbounded). */
class CappedSink extends Writable {
  private readonly chunks: Buffer[] = [];
  private kept = 0;
  private seen = 0;
  capped = false;

  constructor(
    private readonly keep: number,
    private readonly hard: number,
  ) {
    super();
  }

  override _write(chunk: Buffer | string, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    this.seen += buffer.length;
    if (this.seen > this.hard) {
      callback(new FtpError('RETR', 'too_large', 'too_large'));
      return;
    }
    if (!this.capped) {
      if (this.kept + buffer.length > this.keep) this.capped = true;
      else {
        this.chunks.push(buffer);
        this.kept += buffer.length;
      }
    }
    callback();
  }

  bytes(): Buffer {
    return Buffer.concat(this.chunks, this.kept);
  }
}

/** basic-ftp's client with the two transfers this driver needs: a listing that keeps its 226 text, and a capped read. */
class FtpClient extends Client {
  async listWithReply(command: string, keep: number): Promise<{ text: string; reply: string; capped: boolean }> {
    await this.prepareTransfer(this.ftp);
    const sink = new CappedSink(keep, Math.max(keep, FTP_LIMITS.listingHardBytes));
    const reply = await downloadTo(sink, { ftp: this.ftp, tracker: this._progressTracker, command, remotePath: '', type: 'list' });
    return { text: sink.bytes().toString('utf8'), reply: reply.message, capped: sink.capped };
  }

  async readCapped(path: string, maxBytes: number): Promise<Buffer> {
    await this.prepareTransfer(this.ftp);
    const sink = new CappedSink(maxBytes, maxBytes);
    await downloadTo(sink, { ftp: this.ftp, tracker: this._progressTracker, command: `RETR ${path}`, remotePath: path, type: 'download' });
    return sink.bytes();
  }

  /** The server's greeting on a socket set just before (a 2xx, or the reply as an error). */
  greeting(): Promise<FTPResponse> {
    return this.ftp.handle(undefined, (res, task) => {
      if (res instanceof Error) task.reject(res);
      else if (res.code >= 200 && res.code < 300) task.resolve(res);
      else task.reject(new FTPError(res));
    }) as Promise<FTPResponse>;
  }
}

/** One listed folder (names relative to it), as a proof reads it. */
export interface FolderListing extends FtpListing {
  entries: { name: string; size: number | null; dir: boolean }[];
  mode: FtpListMode | null;
  /** The folder could not be listed at all (550: absent, or not readable). */
  missing: boolean;
}

export type SizeAnswer = { reply: 213; size: number } | { reply: 550 } | { reply: 'other'; code: number };

function hasControl(text: string): boolean {
  return /[\r\n\0]/.test(text);
}

function leafOf(path: string): string {
  const parts = path.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? '';
}

/** The folder a relative name is in ('' for the member's folder itself). */
export function folderOf(path: string): string {
  const at = path.lastIndexOf('/');
  return at < 0 ? '' : path.slice(0, at);
}

function rand(length: number): string {
  let out = '';
  while (out.length < length) out += randomBytes(length).toString('base64').replace(/[^A-Za-z0-9]/g, '');
  return out.slice(0, length);
}

const LIST_COMMANDS: readonly { command: string; mode: FtpListMode }[] = [
  { command: 'MLSD', mode: 'mlsd' },
  { command: 'LIST -a', mode: 'list-a' },
  { command: 'LIST', mode: 'list' },
];

interface SessionEnv {
  memberId: number;
  /** The member's folder, absolute, with one trailing `/`. */
  root: string;
  listCap: number;
  lane: StorageDriverLane | undefined;
}

/**
 * One control connection to an FTP member. Every path is absolute (the
 * member's folder plus a name of ours), so a session never depends on its
 * working folder. A reply error keeps the session; anything else (a broken
 * connection, an abort, a transfer cut by its cap) ends it.
 */
export class FtpSession {
  dead = false;
  /** Used by an earlier call: a failure here may be a connection the server dropped meanwhile. */
  reused = false;
  private listCommands: { command: string; mode: FtpListMode }[];
  private readonly dirs = new Set<string>();

  constructor(
    private readonly client: FtpClient,
    private readonly env: SessionEnv,
    mlsd: boolean,
  ) {
    this.listCommands = LIST_COMMANDS.filter((c) => mlsd || c.mode !== 'mlsd');
  }

  /** The listing mode the server answered (the Test records it). */
  get listMode(): FtpListMode | null {
    return this.listCommands.length === 1 ? this.listCommands[0]!.mode : null;
  }

  /** An absolute path of a name relative to the member's folder ('' is the folder itself). */
  abs(rel: string): string {
    if (rel === '') return this.env.root.length > 1 ? this.env.root.slice(0, -1) : '/';
    return `${this.env.root}${rel}`;
  }

  kill(): void {
    if (this.dead) return;
    this.dead = true;
    this.client.close();
  }

  private async run<T>(verb: string, signal: AbortSignal | undefined, commands: number, fn: () => Promise<T>): Promise<T> {
    if (this.dead) throw new FtpError(verb, 'connection', 'connection');
    for (let i = 0; i < commands; i += 1) await this.env.lane?.beforeCall(this.env.memberId, signal);
    if (signal?.aborted) throw new FtpError(verb, 'aborted', 'aborted');
    const onAbort = () => this.kill();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      return await fn();
    } catch (error) {
      const e = ftpErrorOf(verb, error, signal);
      if (e.reply === 0) this.kill();
      throw e;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }

  private send(verb: string, line: string, signal: AbortSignal | undefined): Promise<FTPResponse> {
    if (hasControl(line)) throw new FtpError(verb, 'invalid', 'other');
    return this.run(verb, signal, 1, () => this.client.send(line));
  }

  /** SIZE: 213 with the size, 550, or another reply. */
  async size(rel: string, signal?: AbortSignal): Promise<SizeAnswer> {
    try {
      const res = await this.send('SIZE', `SIZE ${this.abs(rel)}`, signal);
      const match = /^213 +(\d{1,15})\b/.exec(res.message);
      return match ? { reply: 213, size: Number(match[1]) } : { reply: 'other', code: res.code };
    } catch (error) {
      if (error instanceof FtpError && error.reply === 550) return { reply: 550 };
      if (error instanceof FtpError && error.reply > 0) return { reply: 'other', code: error.reply };
      throw error;
    }
  }

  /** One folder's listing (names relative to it). */
  async list(rel: string, signal?: AbortSignal): Promise<FolderListing> {
    const path = this.abs(rel);
    if (hasControl(path)) throw new FtpError('LIST', 'invalid', 'other');
    let lastReply = 0;
    for (const candidate of [...this.listCommands]) {
      let raw: { text: string; reply: string; capped: boolean };
      try {
        raw = await this.run('LIST', signal, 2, () => this.client.listWithReply(`${candidate.command} ${path}`, FTP_LIMITS.listingBytes));
      } catch (error) {
        const last = candidate === this.listCommands[this.listCommands.length - 1];
        // A server that reads `-a` as a name answers 550 to `LIST -a`: plain LIST says whether the folder is there.
        if (error instanceof FtpError && error.reply === 550 && (candidate.mode !== 'list-a' || last)) {
          return { folder: rel, names: [], entries: [], complete: false, replyText: '', mode: candidate.mode, missing: true };
        }
        if (error instanceof FtpError && error.reply >= 500) {
          // Not understood: the next listing command.
          lastReply = error.reply;
          continue;
        }
        throw error;
      }
      let parsed;
      try {
        parsed = this.client.parseList(raw.text);
      } catch {
        throw new FtpError('LIST', 'list_unsupported', 'other');
      }
      this.listCommands = [candidate];
      const entries = parsed
        .filter((info) => info.name !== '.' && info.name !== '..' && info.name !== '')
        .map((info) => ({ name: info.name, size: info.isDirectory || !Number.isFinite(info.size) ? null : info.size, dir: info.isDirectory }));
      const replyText = raw.reply.replace(/^\d{3}[ -]?/, '');
      // Cut by its bytes, at the entry cap, or a 226 admitting a truncation or a folder it could not open.
      const capped = raw.capped || entries.length >= this.env.listCap || ftpReplyAdmitsFailure(replyText);
      return {
        folder: rel,
        names: entries.map((e) => e.name),
        entries,
        complete: !capped,
        replyText,
        mode: candidate.mode,
        missing: false,
      };
    }
    throw new FtpError('LIST', 'list_unsupported', 'other', lastReply);
  }

  /** STOR of bytes to a name. */
  async stor(rel: string, body: Uint8Array, signal?: AbortSignal): Promise<void> {
    const path = this.abs(rel);
    if (hasControl(path)) throw new FtpError('STOR', 'invalid', 'other');
    await this.run('STOR', signal, 2, () => this.client.uploadFrom(Readable.from([Buffer.from(body)]), path));
  }

  /** STOR of a stream opened for this call (a file read in chunks, never held whole). */
  async storFrom(rel: string, open: () => Readable, signal?: AbortSignal): Promise<void> {
    const path = this.abs(rel);
    if (hasControl(path)) throw new FtpError('STOR', 'invalid', 'other');
    await this.run('STOR', signal, 2, () => this.client.uploadFrom(open(), path));
  }

  /** RETR, refused past `maxBytes` (the connection then ends); null when the server answers 550. */
  async retr(rel: string, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array | null> {
    const path = this.abs(rel);
    if (hasControl(path)) throw new FtpError('RETR', 'invalid', 'other');
    try {
      return new Uint8Array(await this.run('RETR', signal, 2, () => this.client.readCapped(path, maxBytes)));
    } catch (error) {
      if (error instanceof FtpError && error.reply === 550) return null;
      throw error;
    }
  }

  /** DELE: the reply code (a reply proves nothing; a broken connection throws). */
  async dele(rel: string, signal?: AbortSignal): Promise<number> {
    try {
      return (await this.send('DELE', `DELE ${this.abs(rel)}`, signal)).code;
    } catch (error) {
      if (error instanceof FtpError && error.reply > 0) return error.reply;
      throw error;
    }
  }

  async rename(from: string, to: string, signal?: AbortSignal): Promise<void> {
    await this.send('RNFR', `RNFR ${this.abs(from)}`, signal);
    await this.send('RNTO', `RNTO ${this.abs(to)}`, signal);
  }

  /** MDTM: when a file was last written (epoch ms, UTC), or null when the server does not say (any other reply). */
  async mdtm(rel: string, signal?: AbortSignal): Promise<number | null> {
    let message: string;
    try {
      message = (await this.send('MDTM', `MDTM ${this.abs(rel)}`, signal)).message;
    } catch (error) {
      if (error instanceof FtpError && error.reply > 0) return null;
      throw error;
    }
    const m = /^213 +(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\.\d{1,3})?\s*$/.exec(message);
    if (!m) return null;
    const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
    return Number.isFinite(ms) ? ms : null;
  }

  async mkd(rel: string, signal?: AbortSignal): Promise<number> {
    try {
      return (await this.send('MKD', `MKD ${this.abs(rel)}`, signal)).code;
    } catch (error) {
      if (error instanceof FtpError && error.reply > 0) return error.reply;
      throw error;
    }
  }

  /** RMD of one of our folders (an empty folder only: RMD is the proof that nothing was left in it). */
  async rmd(rel: string, signal?: AbortSignal): Promise<number> {
    assertOurs({ kind: 'ftp', primary: false, ownMark: null }, rel, 'rmd');
    try {
      const code = (await this.send('RMD', `RMD ${this.abs(rel)}`, signal)).code;
      if (code >= 200 && code < 300) this.forgetDir(rel);
      return code;
    } catch (error) {
      if (error instanceof FtpError && error.reply > 0) return error.reply;
      throw error;
    }
  }

  /** Makes the member's folder and its parents (MKD answers ignored: an existing folder answers 550): the Test's first step. */
  async makeRoot(signal?: AbortSignal): Promise<void> {
    let path = '';
    for (const part of this.env.root.split('/').filter(Boolean)) {
      path = `${path}/${part}`;
      try {
        await this.send('MKD', `MKD ${path}`, signal);
      } catch (error) {
        if (!(error instanceof FtpError && error.reply > 0)) throw error;
      }
    }
  }

  /** CWD to an absolute folder, then PWD: the raw PWD reply (the Test's folder check). */
  async cwdPwd(absolute: string, signal?: AbortSignal): Promise<string> {
    await this.send('CWD', `CWD ${absolute}`, signal);
    return (await this.send('PWD', 'PWD', signal)).message;
  }

  /** Makes each folder of a relative path (MKD answers are ignored: an existing folder answers 550); cached per connection. */
  async ensureDir(rel: string, signal?: AbortSignal): Promise<void> {
    const parts = rel.split('/').filter(Boolean);
    let path = '';
    for (const part of parts) {
      path = path === '' ? part : `${path}/${part}`;
      if (this.dirs.has(path)) continue;
      await this.mkd(path, signal);
      this.dirs.add(path);
    }
  }

  /** Drops a folder (and what is under it) from the made-folders cache (a 550 there, or our own RMD). */
  forgetDir(rel: string): void {
    for (const dir of [...this.dirs]) if (dir === rel || dir.startsWith(`${rel}/`)) this.dirs.delete(dir);
  }
}

/** The TLS options of a member's control and data connections. */
export function ftpTlsOptions(host: string, settings: FtpMemberSettings, anchor: string | null, verifyCa?: readonly string[]): tls.ConnectionOptions {
  const name = canonicalStorageHost(host).replace(/^\[(.*)\]$/, '$1');
  const base: tls.ConnectionOptions = { host: name, minVersion: 'TLSv1.2', ...(net.isIP(name) === 0 ? { servername: name } : {}) };
  if (settings.tls === 'pin') {
    const pin = settings.certSha256;
    if (!pin || !anchor || pemSha256(anchor) !== pin) throw new FtpError('connect', 'cert_untrusted', 'connection');
    return {
      ...base,
      ca: [anchor],
      allowPartialTrustChain: true,
      rejectUnauthorized: true,
      checkServerIdentity: (_host, cert) => (certificateSha256(cert.raw) === pin ? undefined : Object.assign(new Error('pinned certificate'), { code: 'ERR_TLS_CERT_PIN' })),
    };
  }
  return { ...base, rejectUnauthorized: true, ...(verifyCa ? { ca: [...verifyCa] } : {}) };
}

export interface FtpDriverInput {
  memberId: number;
  location: FtpMemberLocation;
  settings: FtpMemberSettings;
  secrets: { username: string; password: string };
  /** The member's own mark (`st-id/<deployment>.<mark>`): the only mark it may delete. */
  ownMark: string | null;
  guard: OutboundGuard;
  lanes: StorageLanes;
  lane?: StorageDriverLane | undefined;
  /** The certificate a Test recorded for `tls: pin`. */
  certPem: string | null;
  /** Tests: the authorities `verify` trusts instead of the system's. */
  verifyCa?: readonly string[] | undefined;
}

/** A Test's view of opening a session: each phase's outcome. */
export type FtpPhase = 'connect' | 'tls' | 'login';
export type FtpPhaseReport = (phase: FtpPhase, ok: boolean, ms: number, code?: string) => void;

export class FtpMemberDriver implements StorageDriver {
  readonly kind = 'ftp' as const;
  readonly buckets: readonly StorageBucket[] = ['folder'];
  readonly memberId: number;
  /** The member's folder, absolute, with one trailing `/`. */
  readonly root: string;
  private readonly idle: FtpSession[] = [];
  private readonly waiters = new Set<() => void>();
  private closed = false;
  private readonly unwatch: () => void;

  constructor(readonly input: FtpDriverInput) {
    this.memberId = input.memberId;
    this.root = normalizeFtpFolder(input.location.folder);
    this.unwatch = input.lanes.watchSlots(input.memberId, () => this.onSlots());
  }

  /** The same member with another trust anchor (the Test, once the pasted fingerprint matched the certificate seen). */
  withAnchor(pem: string): FtpMemberDriver {
    return new FtpMemberDriver({ ...this.input, certPem: pem });
  }

  get settings(): FtpMemberSettings {
    return this.input.settings;
  }

  private bucket(bucket: StorageBucket): void {
    if (bucket !== 'folder') throw new TypeError('an FTP member has one folder');
  }

  private onSlots(): void {
    const lanes = this.input.lanes;
    while (lanes.connectionsOver(this.memberId) && this.idle.length > 0) this.discard(this.idle.pop()!);
    this.wake();
  }

  private wake(): void {
    for (const waiter of [...this.waiters]) waiter();
  }

  private discard(session: FtpSession): void {
    session.kill();
    this.input.lanes.closeConnection(this.memberId);
  }

  private waitForSlot(signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        this.waiters.delete(done);
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        clearTimeout(timer);
        this.waiters.delete(done);
        reject(new FtpError('connect', 'aborted', 'aborted'));
      };
      // A wake-up missed between checks is caught by looking again a moment later.
      const timer = setTimeout(done, 1_000);
      this.waiters.add(done);
      if (signal?.aborted) onAbort();
      else signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  private takeIdle(): FtpSession | null {
    while (this.idle.length > 0) {
      const session = this.idle.pop()!;
      if (!session.dead) {
        session.reused = true;
        return session;
      }
      this.input.lanes.closeConnection(this.memberId);
    }
    return null;
  }

  /**
   * Opens a control connection: guard, TLS (the pin checked before USER), login, binary mode, protected data
   * connections. `phases` hears each phase (the Test).
   */
  async open(signal: AbortSignal | undefined, phases?: FtpPhaseReport): Promise<FtpSession> {
    const { guard, location, settings, secrets, lane, memberId } = this.input;
    if (hasControl(secrets.username) || hasControl(secrets.password)) throw new FtpError('USER', 'invalid', 'other');
    if (settings.protocol === 'ftp' && !guard.allowInsecure) throw new FtpError('connect', 'insecure_transport', 'other');
    const secure = settings.protocol !== 'ftp';
    const implicit = settings.protocol === 'ftps_implicit';
    const client = new FtpClient(settings.timeoutMs, { allowSeparateTransferHost: false, maxListingBytes: FTP_LIMITS.listingBytes });
    let phase: FtpPhase = 'connect';
    let started = performance.now();
    const report = (ok: boolean, code?: string) => {
      phases?.(phase, ok, Math.round(performance.now() - started), code);
      started = performance.now();
    };
    const onAbort = () => client.close();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const tlsOptions = secure ? ftpTlsOptions(location.host, settings, this.input.certPem, this.input.verifyCa) : null;
      await lane?.beforeCall(memberId, signal);
      const socket = await guard.socket(location.host, location.port, { tls: implicit ? (tlsOptions ?? undefined) : undefined, timeoutMs: STORAGE_DEADLINES.connectMs, signal });
      client.ftp.socket = socket;
      const welcome = client.greeting();
      if (implicit && tlsOptions) client.ftp.tlsOptions = tlsOptions;
      await welcome;
      report(true);
      if (secure) {
        phase = 'tls';
        if (!implicit) {
          await lane?.beforeCall(memberId, signal);
          try {
            await client.useTLS(tlsOptions!);
          } catch (error) {
            if (error instanceof FTPError) throw new FtpError('AUTH', 'tls_unsupported', 'other', error.code);
            throw error;
          }
        }
        report(true);
      }
      phase = 'login';
      await lane?.beforeCall(memberId, signal);
      await lane?.beforeCall(memberId, signal);
      await client.login(secrets.username, secrets.password);
      for (let i = 0; i < 6; i += 1) await lane?.beforeCall(memberId, signal);
      const features = await client.features();
      await client.send('TYPE I');
      await client.sendIgnoringError('STRU F');
      await client.sendIgnoringError('OPTS UTF8 ON');
      if (secure) {
        try {
          await client.send('PBSZ 0');
          await client.send('PROT P');
        } catch (error) {
          if (error instanceof FTPError) throw new FtpError('PROT', 'tls_unsupported', 'other', error.code);
          throw error;
        }
      }
      report(true);
      return new FtpSession(client, { memberId, root: this.root, listCap: settings.listCap, lane }, features.has('MLST'));
    } catch (error) {
      client.close();
      const e = ftpErrorOf(phase === 'login' ? 'USER' : phase === 'tls' ? 'AUTH' : 'connect', error, signal);
      if (implicit && phase === 'connect' && (e.code === 'cert_untrusted' || e.code === 'tls')) {
        // Implicit FTPS: the handshake is part of the connect; its failure is the TLS step's.
        report(true);
        phase = 'tls';
      }
      report(false, e.code);
      throw e;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }

  /** A session under one of this process's permits (a call without one takes one for its own length). */
  private async acquire(signal: AbortSignal | undefined, phases?: FtpPhaseReport): Promise<{ session: FtpSession; transient: string | null }> {
    if (this.closed) throw new FtpError('connect', 'connection', 'connection');
    const lanes = this.input.lanes;
    let transient: string | null = null;
    try {
      for (;;) {
        if (signal?.aborted) throw new FtpError('connect', 'aborted', 'aborted');
        if (lanes.permitsHeld(this.memberId) === 0 && transient === null) {
          const holder = lanes.holder();
          const held = await lanes.acquirePermitWait(this.memberId, holder, this.input.settings.concurrency, { timeoutMs: FTP_LIMITS.transientWaitMs, signal });
          if (!held) throw new FtpError('connect', 'member_busy', 'throttle');
          transient = holder;
          continue;
        }
        if (!phases && transient === null) {
          const kept = this.takeIdle();
          if (kept) return { session: kept, transient };
        }
        if (lanes.openConnection(this.memberId)) {
          try {
            return { session: await this.open(signal, phases), transient };
          } catch (error) {
            lanes.closeConnection(this.memberId);
            throw error;
          }
        }
        await this.waitForSlot(signal);
      }
    } catch (error) {
      if (transient) await lanes.releasePermit(this.memberId, transient);
      throw error;
    }
  }

  private async release(session: FtpSession, transient: string | null): Promise<void> {
    const lanes = this.input.lanes;
    if (session.dead || this.closed || transient !== null || lanes.connectionsOver(this.memberId)) this.discard(session);
    else this.idle.push(session);
    this.wake();
    if (transient) await lanes.releasePermit(this.memberId, transient);
  }

  /**
   * Runs `fn` on one session (never nested: a session is held until `fn` ends). A kept session that broke is
   * replaced once. The outcome goes to the member's lane (breaker, slow share, the Test's codes). With `source` (a
   * streamed backup copy) the slow share hears nothing, and a failure while that file failed to read is the file's:
   * nothing of the member's hears it, and it is never retried.
   */
  async withSession<T>(ctx: StorageCallContext | undefined, fn: (session: FtpSession) => Promise<T>, op: StorageCallOp = 'list', phases?: FtpPhaseReport, source?: StorageFileSource): Promise<T> {
    const signal = ctx?.signal;
    const started = performance.now();
    const streamed = source !== undefined;
    const outcome = async (cls: StorageErrorClass | 'ok', code: string | null, status: number) => {
      try {
        await this.input.lane?.afterCall({ memberId: this.memberId, op, ms: performance.now() - started, cls, code, status, ...(streamed ? { streamed } : {}) });
      } catch {
        // A lane that cannot record never turns an answer into another one.
      }
    };
    let attempt = 0;
    for (;;) {
      attempt += 1;
      let acquired: { session: FtpSession; transient: string | null };
      try {
        acquired = await this.acquire(signal, phases);
      } catch (error) {
        const e = ftpErrorOf('connect', error, signal);
        if (e.code !== 'member_busy' && e.cls !== 'aborted') await outcome(e.cls, e.code, e.reply);
        throw e;
      }
      const { session, transient } = acquired;
      try {
        const value = await fn(session);
        await this.release(session, transient);
        await outcome('ok', null, 200);
        return value;
      } catch (error) {
        const local = source?.failure ?? (isLocalRead(error) ? error : null);
        if (local) {
          session.kill();
          await this.release(session, transient);
          throw local;
        }
        const e = ftpErrorOf('call', error, signal);
        const retry = attempt === 1 && session.reused && e.cls === 'connection' && e.reply === 0 && !signal?.aborted;
        if (e.reply === 0) session.kill();
        await this.release(session, transient);
        if (retry) continue;
        if (e.cls !== 'aborted') await outcome(e.cls, e.code, e.reply);
        // A refusal before any call (a name outside the grammar, a wrong bucket) keeps its own error.
        if (error instanceof TypeError || (error as { code?: unknown } | null)?.code === 'not_ours') throw error;
        throw e;
      }
    }
  }

  async head(bucket: StorageBucket, name: string, ctx?: StorageCallContext): Promise<{ size: number } | null> {
    this.bucket(bucket);
    const answer = await this.withSession(ctx, (s) => s.size(name, ctx?.signal), 'head');
    if (answer.reply === 213) return { size: answer.size };
    if (answer.reply === 550) return null;
    throw new FtpError('SIZE', 'refused', 'other', answer.code);
  }

  async get(bucket: StorageBucket, name: string, options: StorageCallContext & { maxBytes: number }): Promise<Uint8Array | null> {
    this.bucket(bucket);
    return this.withSession(options, (s) => s.retr(name, options.maxBytes, options.signal), 'get');
  }

  async put(bucket: StorageBucket, name: string, body: Uint8Array, options: StorageCallContext & { contentType: string; cacheControl?: string | undefined }): Promise<void> {
    this.bucket(bucket);
    await this.withSession(options, (s) => ftpWrite(s, name, body, options.signal), 'put');
  }

  /** A database backup copy: one STOR into `db/.part-<file>`, its SIZE, then a rename to `db/<file>` (the temporary name deleted on a failure). */
  async putFile(bucket: StorageBucket, name: string, source: StorageFileSource, options: StorageCallContext & { contentType: string }): Promise<void> {
    this.bucket(bucket);
    const file = STORAGE_GRAMMAR.ftpBackup.exec(name)?.[1];
    if (file === undefined || !isBackupCopy({ kind: 'ftp', primary: false, ownMark: this.input.ownMark }, name)) throw new StorageGrammarError('write');
    await this.withSession(options, (s) => ftpWriteFile(s, name, storageBackupTempName(file), source, options.signal), 'put', undefined, source);
  }

  /**
   * The temporary names of backup copies (`db/.part-<file>`) last written before `beforeMs` (their MDTM): a STOR that
   * ended without its rename. None unless the folder's listing shows dot names (MLSD or `LIST -a`), and none whose
   * time the server does not give.
   */
  async backupLeftovers(beforeMs: number, ctx?: StorageCallContext): Promise<string[]> {
    return this.withSession(
      ctx,
      async (s) => {
        const listing = await s.list('db', ctx?.signal);
        if (listing.missing || listing.mode === 'list') return [];
        const out: string[] = [];
        for (const entry of listing.entries) {
          const name = `db/${entry.name}`;
          if (entry.dir || !STORAGE_GRAMMAR.ftpBackupTemp.test(name)) continue;
          const at = await s.mdtm(name, ctx?.signal);
          if (at !== null && at < beforeMs) out.push(name);
        }
        return out;
      },
      'list',
    );
  }

  async delete(bucket: StorageBucket, name: string, ctx?: StorageCallContext): Promise<void> {
    this.bucket(bucket);
    assertOurs({ kind: 'ftp', primary: false, ownMark: this.input.ownMark }, name);
    await this.withSession(ctx, (s) => s.dele(name, ctx?.signal), 'delete');
  }

  /** One folder (`p/<day>/<leaf>`, `tmp`, `st-probe`...); names come back relative to the member's folder. Never paged. */
  async list(bucket: StorageBucket, folder: string, cursor: string | null, ctx?: StorageCallContext): Promise<StorageListPage> {
    this.bucket(bucket);
    const rel = folder.replace(/\/+$/, '');
    const listing = await this.withSession(ctx, (s) => s.list(rel, ctx?.signal), 'list');
    const items = listing.entries
      .map((e) => ({ name: rel === '' ? e.name : `${rel}/${e.name}`, size: e.size, dir: e.dir }))
      .filter((item) => cursor === null || item.name > cursor)
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return { items, next: null, complete: listing.complete && !listing.missing && !ftpReplyAdmitsFailure(listing.replyText) };
  }

  async marks(ctx?: StorageCallContext): Promise<StorageMarks> {
    const listing = await this.withSession(ctx, (s) => s.list('st-id', ctx?.signal), 'list');
    const out: StorageMarks = { marks: [], others: 0 };
    for (const entry of listing.entries) {
      const mark = entry.dir ? null : parseMarkKey(`st-id/${entry.name}`);
      if (mark) out.marks.push({ bucket: 'folder', ...mark });
      else out.others += 1;
    }
    return out;
  }

  /** FTP has no versions or locks (a server-side recycle bin cannot be seen from here; it has to be off). */
  async bucketStates(): Promise<StorageBucketState[]> {
    return [];
  }

  /**
   * The certificate the server presents (the Test of a pinned member), read without logging in: a TLS handshake
   * that accepts any certificate, its PEM and SHA-256 kept, the connection closed before USER. Under a permit.
   * Every wait ends: a socket error or close, the run's signal and the handshake's own timer all reject (a failure
   * after the connect is the TLS step's, verb `AUTH`).
   */
  async presentedCertificate(signal: AbortSignal | undefined): Promise<{ pem: string; sha256: string }> {
    const { guard, location, settings, lanes } = this.input;
    if (!lanes.openConnection(this.memberId)) throw new FtpError('connect', 'member_busy', 'throttle');
    const name = canonicalStorageHost(location.host).replace(/^\[(.*)\]$/, '$1');
    const readOnly: tls.ConnectionOptions = { host: name, ...(net.isIP(name) === 0 ? { servername: name } : {}), rejectUnauthorized: false, checkServerIdentity: () => undefined };
    const sockets: net.Socket[] = [];
    let broken: (error: Error) => void = () => undefined;
    const brokenOnce = new Promise<never>((_resolve, reject) => {
      broken = reject;
    });
    brokenOnce.catch(() => undefined);
    const onAbort = () => broken(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    signal?.addEventListener('abort', onAbort, { once: true });
    // A socket that fails or closes while this waits ends the wait (never an unhandled 'error').
    const watch = <T extends net.Socket>(socket: T): T => {
      sockets.push(socket);
      socket.on('error', (error: Error) => broken(error));
      socket.once('close', () => broken(Object.assign(new Error('connection closed'), { code: 'ECONNRESET' })));
      return socket;
    };
    const within = <T>(work: Promise<T>): Promise<T> => Promise.race([work, brokenOnce]);
    let phase: 'connect' | 'AUTH' = 'connect';
    try {
      if (signal?.aborted) onAbort();
      let secure: tls.TLSSocket;
      if (settings.protocol === 'ftps_implicit') {
        secure = watch((await within(guard.socket(location.host, location.port, { tls: readOnly, timeoutMs: STORAGE_DEADLINES.connectMs, signal }))) as tls.TLSSocket);
      } else {
        const plain = watch(await within(guard.socket(location.host, location.port, { timeoutMs: STORAGE_DEADLINES.connectMs, signal })));
        const replies = replyReader(plain);
        if (!/^2\d\d$/.test(await within(replies.next(settings.timeoutMs)))) throw new FtpError('connect', 'connection', 'connection');
        plain.write('AUTH TLS\r\n');
        const auth = await within(replies.next(settings.timeoutMs));
        if (!/^2\d\d$/.test(auth)) throw new FtpError('AUTH', 'tls_unsupported', 'other', Number(auth) || 0);
        replies.stop();
        phase = 'AUTH';
        secure = await within(
          new Promise<tls.TLSSocket>((resolve, reject) => {
            const timer = setTimeout(() => reject(new FtpError('AUTH', 'timeout', 'connection')), settings.timeoutMs);
            timer.unref?.();
            const s = watch(
              tls.connect({ ...readOnly, socket: plain }, () => {
                clearTimeout(timer);
                resolve(s);
              }),
            );
          }),
        );
      }
      const cert = secure.getPeerCertificate(true);
      if (!cert?.raw) throw new FtpError('connect', 'cert_untrusted', 'connection');
      return { pem: new X509Certificate(cert.raw).toString(), sha256: certificateSha256(cert.raw) };
    } catch (error) {
      throw ftpErrorOf(phase, error, signal);
    } finally {
      signal?.removeEventListener('abort', onAbort);
      // The outermost socket only: a TLS socket destroys the connection it wraps (destroying both crashes the process).
      sockets[sockets.length - 1]?.destroy();
      lanes.closeConnection(this.memberId);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.unwatch();
    while (this.idle.length > 0) this.discard(this.idle.pop()!);
    this.wake();
  }
}

/** Reads FTP reply codes from a plain socket (the certificate read before AUTH TLS). */
function replyReader(socket: net.Socket): { next(timeoutMs: number): Promise<string>; stop(): void } {
  let buffer = '';
  const codes: string[] = [];
  let waiting: ((code: string) => void) | null = null;
  const onData = (chunk: Buffer) => {
    buffer += chunk.toString('latin1');
    if (buffer.length > 65_536) buffer = buffer.slice(-4_096);
    let at: number;
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at).replace(/\r$/, '');
      buffer = buffer.slice(at + 1);
      // The last line of a reply: three digits and a space.
      if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) {
        codes.push(line.slice(0, 3));
        if (waiting) {
          const w = waiting;
          waiting = null;
          w(codes.shift()!);
        }
      }
    }
  };
  socket.on('data', onData);
  return {
    next(timeoutMs) {
      if (codes.length > 0) return Promise.resolve(codes.shift()!);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting = null;
          reject(Object.assign(new Error('no reply'), { code: 'ETIMEDOUT' }));
        }, timeoutMs);
        timer.unref?.();
        waiting = (code) => {
          clearTimeout(timer);
          resolve(code);
        };
      });
    },
    stop() {
      socket.removeListener('data', onData);
      socket.pause();
    },
  };
}

/**
 * Writes one name (D11). A variant goes through a temporary file: STOR, SIZE, the target deleted when present,
 * RNFR/RNTO, SIZE of the target; any failure deletes the temporary file. Marks and probes are written in place.
 */
export async function ftpWrite(s: FtpSession, name: string, body: Uint8Array, signal?: AbortSignal): Promise<void> {
  const variant = STORAGE_GRAMMAR.ftpVariant.exec(name);
  const sized = async (rel: string, verb: string) => {
    const answer = await s.size(rel, signal);
    if (answer.reply !== 213 || answer.size !== body.length) throw new FtpError(verb, 'copy_size', 'other');
  };
  if (!variant) {
    if (!(STORAGE_GRAMMAR.mark.test(name) || STORAGE_GRAMMAR.probe.test(name) || STORAGE_GRAMMAR.ftpTempProbe.test(name))) throw new TypeError('not a name this driver writes');
    await s.ensureDir(folderOf(name), signal);
    try {
      await s.stor(name, body, signal);
    } catch (error) {
      if (!(error instanceof FtpError && error.reply === 550)) throw error;
      s.forgetDir(folderOf(name));
      await s.ensureDir(folderOf(name), signal);
      await s.stor(name, body, signal);
    }
    await sized(name, 'STOR');
    return;
  }
  const [, , , photoId, ver, size] = variant;
  const temp = ftpTempPath(photoId!, Number(ver), Number(size) as 320 | 640 | 1080, Date.now().toString(36), rand(8));
  await s.ensureDir('tmp', signal);
  try {
    try {
      await s.stor(temp, body, signal);
    } catch (error) {
      if (!(error instanceof FtpError && error.reply === 550)) throw error;
      s.forgetDir('tmp');
      await s.ensureDir('tmp', signal);
      await s.stor(temp, body, signal);
    }
    await sized(temp, 'STOR');
    const leaf = folderOf(name);
    await s.ensureDir(leaf, signal);
    if ((await s.size(name, signal)).reply === 213) await s.dele(name, signal);
    try {
      await s.rename(temp, name, signal);
    } catch (error) {
      if (!(error instanceof FtpError && error.reply >= 500)) throw error;
      // The leaf may have been removed by an empty proof meanwhile: made again, renamed once more.
      s.forgetDir(leaf);
      await s.ensureDir(leaf, signal);
      await s.rename(temp, name, signal);
    }
    await sized(name, 'RNTO');
  } catch (error) {
    if (!s.dead) await s.dele(temp, signal).catch(() => undefined);
    throw error;
  }
}

/**
 * A backup copy on a session: one STOR of the file into its temporary name (made again once if its folder went
 * meanwhile), its SIZE must answer the file's size, then the name it replaces is deleted and the rename made. A
 * failure deletes the temporary name while the connection lives.
 */
export async function ftpWriteFile(s: FtpSession, name: string, temp: string, source: StorageFileSource, signal?: AbortSignal): Promise<void> {
  const folder = folderOf(name);
  await s.ensureDir(folder, signal);
  const open = () => Readable.from(source.read(0, source.size), { objectMode: false });
  try {
    try {
      await s.storFrom(temp, open, signal);
    } catch (error) {
      if (!(error instanceof FtpError && error.reply === 550)) throw error;
      s.forgetDir(folder);
      await s.ensureDir(folder, signal);
      await s.storFrom(temp, open, signal);
    }
    const sized = await s.size(temp, signal);
    if (sized.reply !== 213 || sized.size !== source.size) throw new FtpError('STOR', 'copy_size', 'other');
    if ((await s.size(name, signal)).reply === 213) await s.dele(name, signal);
    await s.rename(temp, name, signal);
  } catch (error) {
    if (!s.dead) await s.dele(temp, signal).catch(() => undefined);
    throw error;
  }
}

// ─── Proofs on a session (D14) ──────────────────────────────────────────────

/** The listings a batch has seen, per folder: an entry an earlier listing showed is "known" to a later one. */
export class FtpBatch {
  private readonly seen = new Map<string, Set<string>>();

  constructor(
    readonly session: FtpSession,
    readonly signal: AbortSignal | undefined,
  ) {}

  async list(folder: string): Promise<FolderListing> {
    return this.session.list(folder, this.signal);
  }

  /** Whether a listing read its folder (an entry known from before, the probe, an expected name), then remembers its names. */
  read(listing: FolderListing, known: { probe?: string | null; expected?: ReadonlySet<string> } = {}): boolean {
    if (listing.missing) return false;
    const earlier = this.seen.get(listing.folder);
    const read = ftpListingReadFolder(listing, { earlier, probe: known.probe, expected: known.expected }, false);
    const set = earlier ?? new Set<string>();
    for (const name of listing.names) if (name !== leafOf(listing.folder)) set.add(name);
    this.seen.set(listing.folder, set);
    return read;
  }
}

/** Whether a listing may be taken as showing an empty folder (then an RMD of it is tried). */
function looksEmpty(listing: FolderListing): boolean {
  if (listing.missing || !listing.complete || ftpReplyAdmitsFailure(listing.replyText)) return false;
  return listing.names.length === 0;
}

/**
 * Whether one of our folders is absent: missing from a listing of its parent that read the parent (an entry known
 * from an earlier listing of it, or the member's folder showing `st-id`), or its parent absent in turn.
 */
export async function ftpFolderAbsent(batch: FtpBatch, folder: string): Promise<boolean> {
  if (folder === '') return false;
  const parent = folderOf(folder);
  if (parent === '') {
    // The member's folder holds `st-id` (its mark answered): a listing showing it read the folder.
    const listing = await batch.list('');
    const read = batch.read(listing, { expected: new Set(['st-id']) });
    return read && !listing.names.includes(leafOf(folder));
  }
  let listing = await batch.list(parent);
  let read = batch.read(listing);
  if (!read && !listing.missing && listing.complete && !ftpReplyAdmitsFailure(listing.replyText) && listing.names.length > 0) {
    // A first listing: a second one must show one of its entries.
    listing = await batch.list(parent);
    read = batch.read(listing);
  }
  // An empty listing counts once RMD removed the parent (RMD removes only an empty folder).
  if (!read && looksEmpty(listing)) read = (await batch.session.rmd(parent, batch.signal)) === 250;
  if (read) return !listing.names.includes(leafOf(folder));
  return ftpFolderAbsent(batch, parent);
}

/**
 * Deletes names of one folder and proves each gone (the caller checks the member's mark at both ends): listed
 * before, DELE each, listed again; a listing that read the folder (a known entry, or empty and then removed by RMD)
 * must not show the name, and SIZE must answer 550. A folder that cannot be read is checked through its parent.
 */
export async function ftpProveFolder(batch: FtpBatch, folder: string, names: readonly string[]): Promise<Set<string>> {
  const s = batch.session;
  const signal = batch.signal;
  const before = await batch.list(folder);
  batch.read(before);
  for (const name of names) await s.dele(name, signal);
  const after = await batch.list(folder);
  let read = batch.read(after);
  let removed = false;
  if (!read && looksEmpty(after) && folder !== '') {
    removed = (await s.rmd(folder, signal)) === 250;
    read = removed;
  }
  const absent = !read && !removed ? await ftpFolderAbsent(batch, folder) : false;
  const proven = new Set<string>();
  for (const name of names) {
    const size = await s.size(name, signal);
    const reply: SizeReply = size.reply === 213 ? 213 : size.reply === 550 ? 550 : 'error';
    if (ftpNameGone({ name, size: reply, listing: after, listingRead: read, folderGone: removed || absent, markSize: 213 })) proven.add(name);
  }
  return proven;
}

/**
 * Temporary files (D11): a probe is written to `tmp/`, `tmp/` listed (the listing counts only when it shows the
 * probe), the chosen names deleted, listed again (again showing the probe), SIZE 550 for each; the probe goes last.
 * Returns the chosen names, the ones proven gone, and whether `tmp/` could be read at all.
 */
export async function ftpProveTemps(batch: FtpBatch, choose: (leaf: string) => boolean): Promise<{ chosen: string[]; gone: Set<string>; readable: boolean }> {
  const s = batch.session;
  const signal = batch.signal;
  const probe = `tmp/${Date.now().toString(36)}-${rand(8)}.probe`;
  const probeLeaf = leafOf(probe);
  try {
    await ftpWrite(s, probe, new Uint8Array([0x2e]), signal);
  } catch (error) {
    if (error instanceof FtpError && error.reply > 0) return { chosen: [], gone: new Set(), readable: false };
    throw error;
  }
  const out = { chosen: [] as string[], gone: new Set<string>(), readable: false };
  try {
    const first = await batch.list('tmp');
    if (!batch.read(first, { probe: probeLeaf })) return out;
    out.readable = true;
    out.chosen = first.names.filter((leaf) => leaf !== probeLeaf && choose(leaf)).map((leaf) => `tmp/${leaf}`);
    for (const name of out.chosen) await s.dele(name, signal);
    if (out.chosen.length === 0) return out;
    const second = await batch.list('tmp');
    if (!batch.read(second, { probe: probeLeaf })) return out;
    for (const name of out.chosen) {
      if (second.names.includes(leafOf(name))) continue;
      if ((await s.size(name, signal)).reply === 550) out.gone.add(name);
    }
    return out;
  } finally {
    if (!s.dead) await s.dele(probe, signal).catch(() => undefined);
  }
}

/** Whether the member's own mark answers SIZE 213 (the positive control of every FTP proof). */
export async function ftpMarkAnswers(s: FtpSession, ownMark: string | null, signal?: AbortSignal): Promise<boolean> {
  if (!ownMark) return false;
  return (await s.size(ownMark, signal)).reply === 213;
}

/**
 * Deletes names of our grammar with the FTP proof, the mark answering at both ends; temporary files by the `tmp/`
 * probe. `stop` ends the work between folders (a run near its deadline); `allowed` is asked before the first folder
 * and again before a folder once `allowedEvery` names were handled since its last answer, and a no ends the work
 * there (`held`). Returns the names proven gone and the names handled (the others were not reached).
 */
export async function ftpDeleteWithProof(
  s: FtpSession,
  input: {
    ownMark: string | null;
    names: readonly string[];
    signal?: AbortSignal | undefined;
    stop?: (() => boolean) | undefined;
    allowed?: (() => Promise<boolean>) | undefined;
    allowedEvery?: number | undefined;
  },
): Promise<{ proven: Set<string>; handled: Set<string>; markLost: boolean; held: boolean }> {
  const out = { proven: new Set<string>(), handled: new Set<string>(), markLost: false, held: false };
  if (input.names.length === 0) return out;
  let sinceAsked = Number.POSITIVE_INFINITY;
  const allowedNow = async (): Promise<boolean> => {
    if (!input.allowed || sinceAsked < (input.allowedEvery ?? 0)) return true;
    sinceAsked = 0;
    if (await input.allowed()) return true;
    out.held = true;
    return false;
  };
  for (const name of input.names) assertOurs({ kind: 'ftp', primary: false, ownMark: input.ownMark }, name);
  if (!(await ftpMarkAnswers(s, input.ownMark, input.signal))) {
    out.markLost = true;
    for (const name of input.names) out.handled.add(name);
    return out;
  }
  const batch = new FtpBatch(s, input.signal);
  const temps = input.names.filter((n) => folderOf(n) === 'tmp');
  if (temps.length > 0 && (await allowedNow())) {
    sinceAsked += temps.length;
    const wanted = new Set(temps.map(leafOf));
    const result = await ftpProveTemps(batch, (leaf) => wanted.has(leaf));
    for (const name of temps) {
      out.handled.add(name);
      if (result.gone.has(name) || (result.readable && !result.chosen.includes(name) && (await s.size(name, input.signal)).reply === 550)) out.proven.add(name);
    }
  }
  const byFolder = new Map<string, string[]>();
  for (const name of input.names) {
    if (folderOf(name) === 'tmp') continue;
    const folder = folderOf(name);
    byFolder.set(folder, [...(byFolder.get(folder) ?? []), name]);
  }
  for (const [folder, names] of byFolder) {
    if (out.held || input.stop?.() || !(await allowedNow())) break;
    for (const name of await ftpProveFolder(batch, folder, names)) out.proven.add(name);
    for (const name of names) out.handled.add(name);
    sinceAsked += names.length;
  }
  if (!(await ftpMarkAnswers(s, input.ownMark, input.signal))) {
    out.markLost = true;
    out.proven.clear();
  }
  return out;
}

/**
 * The FTP part of a delete batch (D13, D14): every key the targets owe (by photo id), and their temporary files.
 * A target is proven when every key is, no temporary file of its id is left (or `tmp/` could not be read), and the
 * mark answered at both ends. Targets of folders not reached before `stop` are left out (they come back after their
 * lease).
 */
export async function ftpProveTargets(
  s: FtpSession,
  input: { ownMark: string; keysOf: ReadonlyMap<string, readonly string[]>; signal?: AbortSignal | undefined; stop?: (() => boolean) | undefined },
): Promise<{ proven: string[]; failed: { photoId: string; code: string }[]; markLost: boolean }> {
  const out = { proven: [] as string[], failed: [] as { photoId: string; code: string }[], markLost: false };
  if (input.keysOf.size === 0) return out;
  if (!(await ftpMarkAnswers(s, input.ownMark, input.signal))) {
    out.markLost = true;
    for (const id of input.keysOf.keys()) out.failed.push({ photoId: id, code: 'mark_missing' });
    return out;
  }
  const batch = new FtpBatch(s, input.signal);
  const ids = new Set(input.keysOf.keys());
  const temps = await ftpProveTemps(batch, (leaf) => {
    const m = STORAGE_GRAMMAR.ftpTemp.exec(`tmp/${leaf}`);
    return m !== null && ids.has(m[1]!);
  });
  const tempLeft = new Set<string>();
  if (!temps.readable) for (const id of ids) tempLeft.add(id);
  for (const name of temps.chosen) {
    if (temps.gone.has(name)) continue;
    const m = STORAGE_GRAMMAR.ftpTemp.exec(name);
    if (m) tempLeft.add(m[1]!);
  }
  const byFolder = new Map<string, { names: string[]; ids: Set<string> }>();
  for (const [id, keys] of input.keysOf) {
    for (const key of keys) {
      const folder = folderOf(key);
      const entry = byFolder.get(folder) ?? { names: [], ids: new Set<string>() };
      entry.names.push(key);
      entry.ids.add(id);
      byFolder.set(folder, entry);
    }
  }
  const proven = new Set<string>();
  const reached = new Set<string>();
  for (const [folder, entry] of byFolder) {
    if (input.stop?.()) break;
    for (const name of await ftpProveFolder(batch, folder, entry.names)) proven.add(name);
    reached.add(folder);
  }
  const markEnd = await ftpMarkAnswers(s, input.ownMark, input.signal);
  out.markLost = !markEnd;
  for (const [id, keys] of input.keysOf) {
    if (!keys.every((k) => reached.has(folderOf(k)))) continue;
    if (!markEnd) out.failed.push({ photoId: id, code: 'mark_missing' });
    else if (tempLeft.has(id)) out.failed.push({ photoId: id, code: 'temp_left' });
    else if (keys.every((k) => proven.has(k))) out.proven.push(id);
    else out.failed.push({ photoId: id, code: 'not_proven' });
  }
  return out;
}

// ─── The photo tree (walks) ─────────────────────────────────────────────────

const DAY = /^[0-9]{8}$/;
const LEAF = /^[0-9]{3}$/;

function sortedNames(listing: FolderListing, pattern: RegExp): string[] {
  return listing.entries
    .filter((e) => pattern.test(e.name))
    .map((e) => e.name)
    .sort();
}

export interface FtpPhotoPage {
  /** Variant names (`p/<day>/<leaf>/<file>`) with their listed sizes. */
  items: { name: string; size: number | null }[];
  /** The last leaf read (`p/<day>/<leaf>`), or null at the end of the tree. */
  next: string | null;
  leaves: number;
  /** Leaves whose listing was capped, cut, or admitted a failure. */
  unverifiable: string[];
}

/**
 * One page of our photo names on an FTP member, in tree order after the leaf `cursor`: `p/` and the day folders are
 * listed, then leaves one by one until `max` names (whole leaves only). Names outside the grammar are ignored.
 */
export async function ftpPhotoPage(s: FtpSession, cursor: string | null, max: number, signal?: AbortSignal): Promise<FtpPhotoPage> {
  const out: FtpPhotoPage = { items: [], next: null, leaves: 0, unverifiable: [] };
  const top = await s.list('p', signal);
  if (top.missing) return out;
  const [, cursorDay, cursorLeaf] = cursor ? (/^p\/([0-9]{8})\/([0-9]{3})$/.exec(cursor) ?? []) : [];
  for (const day of sortedNames(top, DAY)) {
    if (cursorDay && day < cursorDay) continue;
    const dayListing = await s.list(`p/${day}`, signal);
    if (dayListing.missing) continue;
    if (!dayListing.complete || ftpReplyAdmitsFailure(dayListing.replyText)) out.unverifiable.push(`p/${day}`);
    for (const leaf of sortedNames(dayListing, LEAF)) {
      if (cursorDay && day === cursorDay && cursorLeaf && leaf <= cursorLeaf) continue;
      const folder = `p/${day}/${leaf}`;
      const listing = await s.list(folder, signal);
      out.leaves += 1;
      if (listing.missing || !listing.complete || ftpReplyAdmitsFailure(listing.replyText)) out.unverifiable.push(folder);
      for (const entry of listing.entries) {
        const name = `${folder}/${entry.name}`;
        if (!entry.dir && STORAGE_GRAMMAR.ftpVariant.test(name)) out.items.push({ name, size: entry.size });
      }
      if (out.items.length >= max) {
        out.next = folder;
        return out;
      }
    }
  }
  return out;
}

/** Every one of our folders under `p/` (leaves, then days, then `p`), deepest first: what an empty walk removes. */
export async function ftpTreeFolders(s: FtpSession, signal?: AbortSignal): Promise<string[]> {
  const top = await s.list('p', signal);
  if (top.missing) return [];
  const out: string[] = [];
  for (const day of sortedNames(top, DAY)) {
    const listing = await s.list(`p/${day}`, signal);
    for (const leaf of sortedNames(listing, LEAF)) out.push(`p/${day}/${leaf}`);
    out.push(`p/${day}`);
  }
  out.push('p');
  return out;
}

/** An FTP member's driver for a pool member record (the pool builds it; tests pass `verifyCa`). */
export function createFtpMemberDriver(input: FtpDriverInput): FtpMemberDriver {
  return new FtpMemberDriver(input);
}
