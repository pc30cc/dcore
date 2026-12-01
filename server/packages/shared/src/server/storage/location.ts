import { createHash } from 'node:crypto';
import { STORAGE_FTP_FOLDER, STORAGE_LIMITS, type StorageType, type StoredStorageLocation } from '../../api/adminStorage.js';
import { s3EndpointOf } from './presets.js';

/**
 * Where a pool member is. Every bucket (and FTP folder) has a canonical place
 * string: `s3|<host>|<port>|<path prefix>|<bucket>` or
 * `ftp|<host>|<port>|<absolute folder>/`, with the host lowercased, in its
 * IDNA (punycode) form, without a trailing dot, an IP literal in its one
 * normal form (the URL parser turns `2130706433` or `0x7f.1` into
 * `127.0.0.1`), and the scheme's default port dropped. A place belongs to one
 * member that is not removed (the database keeps the SHA-256 of each place),
 * so two members can never share a bucket. Aliases that no spelling rule can
 * see (another DNS name, an IP and its name) are caught by the cross-member
 * probe of the Test.
 */

export type StorageLocationCode = 'endpoint_refused' | 'insecure_transport' | 'folder_invalid';

/** A refused location: the JSON pointer into the body and the field code; the message names no value. */
export class StorageLocationError extends Error {
  readonly code: StorageLocationCode;
  readonly pointer: string;

  constructor(code: StorageLocationCode, pointer: string, message: string) {
    super(message);
    this.name = 'StorageLocationError';
    this.code = code;
    this.pointer = pointer;
  }
}

export type StoragePlaceRole = 'private' | 'media' | 'folder';

export interface StoragePlace {
  role: StoragePlaceRole;
  /** The canonical place string (kept only in memory and in the owner-only location; the database keeps its hash). */
  place: string;
  /** SHA-256 of the place, hex: `storage_places.place`. */
  hash: string;
}

/** An endpoint as the S3 driver may use it: https (http only when allowed), no user info, query or fragment; a path prefix is kept. */
export function checkStorageEndpoint(text: string, options: { allowInsecure: boolean; pointer?: string }): URL {
  const pointer = options.pointer ?? '/location/endpoint';
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    throw new StorageLocationError('endpoint_refused', pointer, 'not a URL');
  }
  if (url.protocol === 'http:') {
    if (!options.allowInsecure) throw new StorageLocationError('insecure_transport', pointer, 'https is required');
  } else if (url.protocol !== 'https:') {
    throw new StorageLocationError('endpoint_refused', pointer, 'not an http(s) URL');
  }
  if (url.username !== '' || url.password !== '' || text.includes('@')) throw new StorageLocationError('endpoint_refused', pointer, 'no user info in an endpoint');
  if (text.includes('?') || text.includes('#')) throw new StorageLocationError('endpoint_refused', pointer, 'no query or fragment in an endpoint');
  if (url.hostname === '') throw new StorageLocationError('endpoint_refused', pointer, 'no host');
  if (!/^(?:\/[A-Za-z0-9._~-]+)*\/?$/.test(url.pathname)) throw new StorageLocationError('endpoint_refused', pointer, 'not a path prefix');
  return url;
}

/** A host in its canonical form (lowercase, punycode, no trailing dot, one form per IP literal). */
export function canonicalStorageHost(host: string): string {
  const bare = host.trim().replace(/\.+$/, '');
  const wrapped = bare.includes(':') && !bare.startsWith('[') ? `[${bare}]` : bare;
  let hostname: string;
  try {
    hostname = new URL(`http://${wrapped}/`).hostname;
  } catch {
    throw new TypeError('not a host name');
  }
  hostname = hostname.replace(/\.+$/, '');
  if (hostname === '' || hostname.includes('/')) throw new TypeError('not a host name');
  return hostname;
}

/** The canonical place of an S3 bucket at an endpoint. */
export function s3PlaceOf(endpoint: string | URL, bucket: string): string {
  const url = typeof endpoint === 'string' ? new URL(endpoint) : endpoint;
  const prefix = url.pathname.replace(/\/+$/, '');
  return `s3|${canonicalStorageHost(url.hostname)}|${url.port}|${prefix}|${bucket}`;
}

/** An absolute FTP folder with exactly one trailing `/`; throws `folder_invalid`. */
export function normalizeFtpFolder(folder: string, pointer = '/location/folder'): string {
  if (folder.length > STORAGE_LIMITS.folderMax || !STORAGE_FTP_FOLDER.test(folder)) {
    throw new StorageLocationError('folder_invalid', pointer, 'an FTP folder is an absolute path of safe characters');
  }
  if (folder.split('/').some((segment) => segment === '.' || segment === '..')) {
    throw new StorageLocationError('folder_invalid', pointer, 'an FTP folder has no . or .. segment');
  }
  return folder.endsWith('/') ? folder : `${folder}/`;
}

/** The canonical place of an FTP folder (the port is always written: 21 and 990 are both defaults). */
export function ftpPlaceOf(host: string, port: number, folder: string): string {
  return `ftp|${canonicalStorageHost(host)}|${port}|${normalizeFtpFolder(folder)}`;
}

export function storagePlaceHash(place: string): string {
  return createHash('sha256').update(place, 'utf8').digest('hex');
}

/** Two normalized folders (each ending in `/`) where one is the other or holds it, on `/` boundaries. */
export function ftpFoldersNested(a: string, b: string): boolean {
  return a.startsWith(b) || b.startsWith(a);
}

/** Two FTP places on the same canonical host and port whose folders nest (or are the same). */
export function ftpPlacesNested(a: string, b: string): boolean {
  const pa = /^ftp\|([^|]+)\|(\d+)\|(\/.*)$/.exec(a);
  const pb = /^ftp\|([^|]+)\|(\d+)\|(\/.*)$/.exec(b);
  if (!pa || !pb) return false;
  return pa[1] === pb[1] && pa[2] === pb[2] && ftpFoldersNested(pa[3]!, pb[3]!);
}

/** The folder a `257` reply to PWD names (`257 "/a ""b""" is current`), or null. */
export function parsePwdReply(reply: string): string | null {
  const match = /^257[ -]"((?:[^"]|"")*)"/.exec(reply.trim());
  return match ? match[1]!.replaceAll('""', '"') : null;
}

/** Whether a PWD answer names the member's folder (after CWD to it): otherwise the folder resolved elsewhere (`location_moved`). */
export function pwdNamesFolder(reply: string, folder: string): boolean {
  const named = parsePwdReply(reply);
  if (!named?.startsWith('/')) return false;
  const normal = named.endsWith('/') ? named : `${named}/`;
  return normal === normalizeFtpFolder(folder);
}

function place(role: StoragePlaceRole, text: string): StoragePlace {
  return { role, place: text, hash: storagePlaceHash(text) };
}

/** The places of a panel member, from its stored location (S3: both buckets; FTP: the folder). */
export function storageMemberPlaces(type: StorageType, location: StoredStorageLocation<StorageType>, options: { allowInsecure: boolean }): StoragePlace[] {
  if (type === 'ftp') {
    const l = location as StoredStorageLocation<'ftp'>;
    return [place('folder', ftpPlaceOf(l.host, l.port, l.folder))];
  }
  const l = location as StoredStorageLocation<'minio'>;
  const { endpoint } = s3EndpointOf(type, l);
  const url = checkStorageEndpoint(endpoint, options);
  return [place('private', s3PlaceOf(url, l.privateBucket)), place('media', s3PlaceOf(url, l.mediaBucket))];
}

/** The deployment store's places: both buckets under its public endpoint and under its internal one (one store, two spellings). */
export function envMemberPlaces(env: { endpoint: string; internalEndpoint?: string | undefined; privateBucket: string; mediaBucket: string }): StoragePlace[] {
  const out = new Map<string, StoragePlace>();
  for (const endpoint of [env.endpoint, env.internalEndpoint]) {
    if (endpoint === undefined) continue;
    const url = new URL(endpoint);
    for (const entry of [place('private', s3PlaceOf(url, env.privateBucket)), place('media', s3PlaceOf(url, env.mediaBucket))]) out.set(entry.hash, entry);
  }
  return [...out.values()];
}
