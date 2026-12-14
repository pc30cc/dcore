import net from 'node:net';
import { posix } from 'node:path';
import tls from 'node:tls';

/**
 * A scripted FTP server for the FTP driver's tests: control and passive
 * data connections on 127.0.0.1, explicit (AUTH TLS) or implicit TLS, a
 * virtual file system with one chroot per user, and switches for the ways
 * real servers lie or differ:
 *
 * - MLSD on or off (FEAT naming MLST), LIST hiding dot files without `-a`;
 * - MDTM answering each file's last write (or 502 when switched off);
 * - a listing cap answered with a 226 saying it was truncated;
 * - DELE answering 550 and keeping the file, or 250 and keeping it;
 * - RNTO over an existing file refused;
 * - a read-only user, a second user with another chroot;
 * - a folder it cannot read (an empty listing with vsftpd's "failed to open
 *   directory" text, SIZE 550 inside) and a folder listed as its parent
 *   filtered by its name; a LIST that hides dot files even with `-a`;
 * - a data listener presenting another certificate, a PASV reply naming
 *   another host, no EPSV.
 *
 * It counts control connections (open and the most at once), commands and
 * the bytes a STOR received.
 */

export interface FakeFtpUser {
  password: string;
  /** The chroot (an absolute folder of the virtual file system). */
  root: string;
  readOnly?: boolean;
}

export interface FakeFtpOptions {
  /** The control connection's certificate; null: plain FTP only. */
  tls: { key: string; cert: string } | null;
  /** Implicit TLS (the connection starts with the handshake). */
  implicit?: boolean;
  /** Data connections present this certificate instead (a man in the middle on the data port). */
  dataTls?: { key: string; cert: string };
  users: Record<string, FakeFtpUser>;
}

interface Session {
  socket: net.Socket;
  secure: boolean;
  prot: boolean;
  user: string | null;
  loggedIn: boolean;
  cwd: string;
  renameFrom: string | null;
  data: Promise<net.Socket> | null;
  dataServer: net.Server | null;
}

const ACCEPT_MS = 5_000;

export class FakeFtpServer {
  readonly files = new Map<string, Buffer>();
  /** Each file's last write (ms), what MDTM answers. */
  readonly modified = new Map<string, number>();
  /** MDTM answers (502 when off). */
  mdtm = true;
  readonly dirs = new Set<string>(['/']);
  // Switches.
  mlsd = false;
  hideDotfiles = true;
  epsv = true;
  /** PASV answers with this host (another host than the control connection's). */
  pasvHost: string | null = null;
  listCap: number | null = null;
  rntoOverRefused = false;
  /** DELE of these paths answers 550 and keeps the file. */
  readonly deleRefuses = new Set<string>();
  /** DELE of these paths answers 250 and keeps the file. */
  readonly deleLies = new Set<string>();
  /** Folders whose listing is empty with vsftpd's failure text. */
  readonly unreadable = new Set<string>();
  /** Folders whose files answer SIZE with 550 (a folder the user cannot read). */
  readonly sizeHidden = new Set<string>();
  /** LIST never shows dot files, `-a` or not. */
  hideDotfilesAlways = false;
  /** Folders listed as their parent filtered by their own name. */
  readonly parentFiltered = new Set<string>();
  /** Counters. */
  readonly stats = { connections: 0, open: 0, maxOpen: 0, commands: [] as string[], storBytes: 0, dataConnections: 0 };
  port = 0;
  private server: net.Server | null = null;
  private readonly sockets = new Set<net.Socket>();
  private readonly controlContext: tls.SecureContext | null;
  private readonly dataContext: tls.SecureContext | null;

  constructor(readonly options: FakeFtpOptions) {
    this.controlContext = options.tls ? tls.createSecureContext({ key: options.tls.key, cert: options.tls.cert }) : null;
    this.dataContext = options.dataTls ? tls.createSecureContext({ key: options.dataTls.key, cert: options.dataTls.cert }) : this.controlContext;
    for (const user of Object.values(options.users)) this.mkdirs(user.root);
  }

  async start(): Promise<number> {
    const onSocket = (socket: net.Socket, secure: boolean) => this.accept(socket, secure);
    this.server =
      this.options.implicit && this.options.tls
        ? tls.createServer({ key: this.options.tls.key, cert: this.options.tls.cert }, (socket) => onSocket(socket, true))
        : net.createServer((socket) => onSocket(socket, false));
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    this.port = (this.server.address() as net.AddressInfo).port;
    return this.port;
  }

  async close(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  // ─── The virtual file system ──────────────────────────────────────────

  mkdirs(path: string): void {
    let current = '';
    for (const part of path.split('/').filter(Boolean)) {
      current = `${current}/${part}`;
      this.dirs.add(current);
    }
  }

  /** Puts a file (its folders made), written now or at `modifiedMs`. */
  put(path: string, body: Buffer | string, modifiedMs = Date.now()): void {
    this.mkdirs(posix.dirname(path));
    this.files.set(path, Buffer.isBuffer(body) ? body : Buffer.from(body));
    this.modified.set(path, modifiedMs);
  }

  has(path: string): boolean {
    return this.files.has(path);
  }

  /** Every file under a folder (absolute paths). */
  under(folder: string): string[] {
    const prefix = folder.endsWith('/') ? folder : `${folder}/`;
    return [...this.files.keys()].filter((p) => p.startsWith(prefix)).sort();
  }

  private children(dir: string): { name: string; dir: boolean; size: number }[] {
    const prefix = dir === '/' ? '/' : `${dir}/`;
    const out = new Map<string, { name: string; dir: boolean; size: number }>();
    for (const d of this.dirs) {
      if (d !== dir && d.startsWith(prefix) && !d.slice(prefix.length).includes('/')) out.set(d.slice(prefix.length), { name: d.slice(prefix.length), dir: true, size: 4096 });
    }
    for (const [path, body] of this.files) {
      if (path.startsWith(prefix) && !path.slice(prefix.length).includes('/')) out.set(path.slice(prefix.length), { name: path.slice(prefix.length), dir: false, size: body.length });
    }
    return [...out.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  // ─── Sessions ─────────────────────────────────────────────────────────

  private accept(socket: net.Socket, secure: boolean): void {
    this.stats.connections += 1;
    this.stats.open += 1;
    this.stats.maxOpen = Math.max(this.stats.maxOpen, this.stats.open);
    this.sockets.add(socket);
    const session: Session = { socket, secure, prot: false, user: null, loggedIn: false, cwd: '/', renameFrom: null, data: null, dataServer: null };
    socket.on('close', () => {
      this.stats.open -= 1;
      this.sockets.delete(socket);
      session.dataServer?.close();
    });
    socket.on('error', () => undefined);
    this.reply(session, '220 Fake FTP ready.');
    this.readLines(session, socket);
  }

  private readLines(session: Session, socket: net.Socket): void {
    let buffer = '';
    let queue = Promise.resolve();
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      let at: number;
      while ((at = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 2);
        queue = queue
          .then(() => this.command(session, line, onData))
          .catch(() => {
            socket.destroy();
          });
      }
    };
    socket.on('data', onData);
  }

  private reply(session: Session, text: string): void {
    if (!session.socket.destroyed) session.socket.write(`${text}\r\n`);
  }

  /** A client path inside the user's chroot, as a path of the virtual file system. */
  private resolve(session: Session, arg: string): string {
    const root = this.options.users[session.user ?? '']?.root ?? '/';
    const inside = posix.normalize(posix.isAbsolute(arg) ? arg : posix.join(session.cwd, arg || '.'));
    const clamped = inside.startsWith('/') ? inside : `/${inside}`;
    const joined = posix.join(root, clamped);
    return joined.length > 1 && joined.endsWith('/') ? joined.slice(0, -1) : joined;
  }

  private readOnly(session: Session): boolean {
    return this.options.users[session.user ?? '']?.readOnly === true;
  }

  private async command(session: Session, line: string, onData: (chunk: Buffer) => void): Promise<void> {
    const space = line.indexOf(' ');
    const verb = (space < 0 ? line : line.slice(0, space)).toUpperCase();
    const arg = space < 0 ? '' : line.slice(space + 1);
    this.stats.commands.push(verb === 'PASS' ? 'PASS' : `${verb}${arg ? ` ${arg}` : ''}`);
    const open = ['USER', 'PASS', 'AUTH', 'FEAT', 'QUIT', 'SYST', 'NOOP', 'OPTS', 'PBSZ', 'PROT'];
    if (!session.loggedIn && !open.includes(verb)) return this.reply(session, '530 Please login with USER and PASS.');
    switch (verb) {
      case 'AUTH': {
        if (!this.controlContext || session.secure) return this.reply(session, '502 TLS not available.');
        this.reply(session, '234 Proceed with negotiation.');
        const plain = session.socket;
        plain.removeListener('data', onData);
        const secure = new tls.TLSSocket(plain, { isServer: true, secureContext: this.controlContext });
        secure.on('error', () => undefined);
        session.socket = secure;
        session.secure = true;
        this.readLines(session, secure);
        return;
      }
      case 'PBSZ':
        return this.reply(session, session.secure ? '200 PBSZ=0' : '503 PBSZ needs TLS.');
      case 'PROT':
        if (!session.secure) return this.reply(session, '503 PROT needs TLS.');
        session.prot = arg.toUpperCase() === 'P';
        return this.reply(session, '200 PROT ok.');
      case 'USER':
        session.user = arg;
        session.loggedIn = false;
        return this.reply(session, '331 Please specify the password.');
      case 'PASS': {
        const user = this.options.users[session.user ?? ''];
        if (user?.password !== arg) return this.reply(session, '530 Login incorrect.');
        session.loggedIn = true;
        session.cwd = '/';
        return this.reply(session, '230 Login successful.');
      }
      case 'FEAT': {
        const features = [' UTF8', ' SIZE', ...(this.mdtm ? [' MDTM'] : []), ' EPSV', ' PASV', ' AUTH TLS', ' PBSZ', ' PROT', ...(this.mlsd ? [' MLST type*;size*;modify*;'] : [])];
        return this.reply(session, `211-Features:\r\n${features.join('\r\n')}\r\n211 End`);
      }
      case 'SYST':
        return this.reply(session, '215 UNIX Type: L8');
      case 'NOOP':
      case 'OPTS':
      case 'TYPE':
      case 'STRU':
      case 'MODE':
        return this.reply(session, '200 Ok.');
      case 'QUIT':
        this.reply(session, '221 Goodbye.');
        session.socket.end();
        return;
      case 'PWD':
        return this.reply(session, `257 "${session.cwd}" is the current directory`);
      case 'CWD': {
        const target = this.resolve(session, arg);
        if (!this.dirs.has(target)) return this.reply(session, '550 Failed to change directory.');
        const root = this.options.users[session.user ?? '']!.root;
        session.cwd = target === root ? '/' : target.slice(root === '/' ? 0 : root.length) || '/';
        return this.reply(session, '250 Directory successfully changed.');
      }
      case 'CDUP':
        session.cwd = posix.dirname(session.cwd);
        return this.reply(session, '250 Directory successfully changed.');
      case 'MKD': {
        const target = this.resolve(session, arg);
        if (this.readOnly(session) || this.dirs.has(target) || !this.dirs.has(posix.dirname(target))) return this.reply(session, '550 Create directory operation failed.');
        this.dirs.add(target);
        return this.reply(session, `257 "${arg}" created`);
      }
      case 'RMD': {
        const target = this.resolve(session, arg);
        const empty = this.dirs.has(target) && this.children(target).length === 0;
        if (this.readOnly(session) || !empty) return this.reply(session, '550 Remove directory operation failed.');
        this.dirs.delete(target);
        return this.reply(session, '250 Remove directory operation successful.');
      }
      case 'DELE': {
        const target = this.resolve(session, arg);
        if (this.readOnly(session) || this.deleRefuses.has(target) || !this.files.has(target)) return this.reply(session, '550 Delete operation failed.');
        if (!this.deleLies.has(target)) {
          this.files.delete(target);
          this.modified.delete(target);
        }
        return this.reply(session, '250 Delete operation successful.');
      }
      case 'SIZE': {
        const target = this.resolve(session, arg);
        const body = this.files.get(target);
        if (!body || this.sizeHidden.has(posix.dirname(target))) return this.reply(session, '550 Could not get file size.');
        return this.reply(session, `213 ${body.length}`);
      }
      case 'MDTM': {
        if (!this.mdtm) return this.reply(session, '502 Command not implemented.');
        const target = this.resolve(session, arg);
        const at = this.modified.get(target);
        if (!this.files.has(target) || at === undefined) return this.reply(session, '550 Could not get file modification time.');
        const stamp = new Date(at).toISOString().replace(/[-:T]/g, '').slice(0, 14);
        return this.reply(session, `213 ${stamp}`);
      }
      case 'RNFR': {
        const target = this.resolve(session, arg);
        if (this.readOnly(session) || !this.files.has(target)) return this.reply(session, '550 RNFR command failed.');
        session.renameFrom = target;
        return this.reply(session, '350 Ready for RNTO.');
      }
      case 'RNTO': {
        const from = session.renameFrom;
        session.renameFrom = null;
        const target = this.resolve(session, arg);
        if (!from || !this.files.has(from) || !this.dirs.has(posix.dirname(target))) return this.reply(session, '550 RNTO command failed.');
        if (this.files.has(target) && this.rntoOverRefused) return this.reply(session, '553 Rename over an existing file refused.');
        this.files.set(target, this.files.get(from)!);
        this.modified.set(target, this.modified.get(from) ?? Date.now());
        this.files.delete(from);
        this.modified.delete(from);
        return this.reply(session, '250 Rename successful.');
      }
      case 'EPSV':
        if (!this.epsv) return this.reply(session, '500 EPSV not understood.');
        return this.reply(session, `229 Entering Extended Passive Mode (|||${await this.passive(session)}|)`);
      case 'PASV': {
        const port = await this.passive(session);
        const host = (this.pasvHost ?? '127.0.0.1').split('.').join(',');
        return this.reply(session, `227 Entering Passive Mode (${host},${port >> 8},${port & 255}).`);
      }
      case 'STOR':
        return this.stor(session, arg);
      case 'RETR':
        return this.retr(session, arg);
      case 'LIST':
      case 'MLSD':
      case 'NLST':
        if (verb === 'MLSD' && !this.mlsd) return this.reply(session, '500 Unknown command.');
        return this.list(session, verb, arg);
      default:
        return this.reply(session, '502 Command not implemented.');
    }
  }

  // ─── Data connections ─────────────────────────────────────────────────

  private async passive(session: Session): Promise<number> {
    session.dataServer?.close();
    const server = net.createServer();
    session.dataServer = server;
    session.data = new Promise<net.Socket>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('no data connection')), ACCEPT_MS);
      server.once('connection', (raw) => {
        clearTimeout(timer);
        this.stats.dataConnections += 1;
        this.sockets.add(raw);
        raw.on('error', () => undefined);
        server.close();
        if (!session.prot || !this.dataContext) {
          resolve(raw);
          return;
        }
        const secure = new tls.TLSSocket(raw, { isServer: true, secureContext: this.dataContext });
        secure.on('error', (error: Error) => reject(error));
        secure.once('secure', () => resolve(secure));
        raw.once('close', () => reject(new Error('closed before the handshake')));
      });
    });
    session.data.catch(() => undefined);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return (server.address() as net.AddressInfo).port;
  }

  private async takeData(session: Session): Promise<net.Socket | null> {
    const pending = session.data;
    session.data = null;
    if (!pending) {
      this.reply(session, '425 Use PASV or EPSV first.');
      return null;
    }
    try {
      return await pending;
    } catch {
      this.reply(session, '425 Data connection failed.');
      return null;
    }
  }

  private async stor(session: Session, arg: string): Promise<void> {
    const target = this.resolve(session, arg);
    if (this.readOnly(session) || !this.dirs.has(posix.dirname(target))) {
      session.data?.then((s) => s.destroy()).catch(() => undefined);
      session.data = null;
      this.reply(session, '553 Could not create file.');
      return;
    }
    this.reply(session, '150 Ok to send data.');
    const socket = await this.takeData(session);
    if (!socket) return;
    const chunks: Buffer[] = [];
    await new Promise<void>((resolve) => {
      socket.on('data', (chunk: Buffer) => {
        this.stats.storBytes += chunk.length;
        chunks.push(chunk);
      });
      socket.on('end', () => resolve());
      socket.on('close', () => resolve());
    });
    this.files.set(target, Buffer.concat(chunks));
    this.modified.set(target, Date.now());
    this.reply(session, '226 Transfer complete.');
  }

  private async retr(session: Session, arg: string): Promise<void> {
    const target = this.resolve(session, arg);
    const body = this.files.get(target);
    if (!body || this.sizeHidden.has(posix.dirname(target))) {
      session.data?.then((s) => s.destroy()).catch(() => undefined);
      session.data = null;
      this.reply(session, '550 Failed to open file.');
      return;
    }
    this.reply(session, '150 Opening BINARY mode data connection.');
    const socket = await this.takeData(session);
    if (!socket) return;
    await new Promise<void>((resolve) => socket.end(body, () => resolve()));
    this.reply(session, '226 Transfer complete.');
  }

  private async list(session: Session, verb: string, arg: string): Promise<void> {
    const tokens = arg.split(' ').filter(Boolean);
    const all = tokens.some((t) => t.startsWith('-') && t.includes('a'));
    const pathArg = tokens.filter((t) => !t.startsWith('-')).join(' ');
    const target = this.resolve(session, pathArg);
    let entries: { name: string; dir: boolean; size: number }[];
    let done = '226 Directory send OK.';
    if (this.unreadable.has(target)) {
      entries = [];
      done = '226 Transfer done (but failed to open directory).';
    } else if (this.parentFiltered.has(target)) {
      entries = this.children(posix.dirname(target)).filter((e) => e.name === posix.basename(target));
    } else if (this.dirs.has(target)) {
      entries = this.children(target);
    } else {
      session.data?.then((s) => s.destroy()).catch(() => undefined);
      session.data = null;
      this.reply(session, '550 Failed to open directory.');
      return;
    }
    if (verb !== 'MLSD' && ((this.hideDotfiles && !all) || this.hideDotfilesAlways)) entries = entries.filter((e) => !e.name.startsWith('.'));
    if (this.listCap !== null && entries.length > this.listCap) {
      entries = entries.slice(0, this.listCap);
      done = `226 Output truncated to ${this.listCap} matches.`;
    }
    const lines =
      verb === 'MLSD'
        ? ['type=cdir;modify=20260101000000; .', 'type=pdir;modify=20260101000000; ..', ...entries.map((e) => `type=${e.dir ? 'dir' : 'file'};size=${e.size};modify=20260101000000; ${e.name}`)]
        : verb === 'NLST'
          ? entries.map((e) => e.name)
          : entries.map((e) => `${e.dir ? 'drwxr-xr-x' : '-rw-r--r--'}    1 ftp      ftp      ${String(e.size).padStart(8)} Jan 01 00:00 ${e.name}`);
    this.reply(session, '150 Here comes the directory listing.');
    const socket = await this.takeData(session);
    if (!socket) return;
    await new Promise<void>((resolve) => socket.end(lines.map((l) => `${l}\r\n`).join(''), () => resolve()));
    this.reply(session, done);
  }
}
