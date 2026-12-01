import { createHash, createHmac, randomBytes } from 'node:crypto';
import {
  storageCopies as storageCopiesCodes,
  storageKind as storageKindCodes,
  storageMemberStatus as storageMemberStatusCodes,
  storagePreset as storagePresetCodes,
  storageKindOf,
  storageLocationSchemas,
  storageLockedFields,
  storageMemberNameSchema,
  storageSecretFields,
  storageSecretSchemas,
  storageSettingsSchemas,
  storageStoredLocationSchemas,
  storageStoredSettingsSchemas,
  type AnyStorageSettings,
  type StorageCopies,
  type StorageKind,
  type StorageMemberStatus,
  type StorageType,
  type StoredStorageLocation,
} from '@app/shared';
import type { z } from 'zod';
import type { StorageConfig } from './storage.js';

/**
 * The storage pool's members as the API and the worker read and write them
 * (the deployment's own store, member 0, comes from the environment and is
 * never stored here).
 *
 * Secrets are write-only and sealed per field under PROVIDER_KEYS (purpose
 * `storage.<id>.secrets.<field>`), so a save can keep a field that was not
 * typed again without opening anything: the API seals what the owner types
 * and never opens a member's secrets; only the worker does
 * ({@link openMember}). An encrypted member's 32-byte data key is sealed
 * under `storage.<id>.data`. A blob copied to another member, field or
 * purpose does not open.
 *
 * Fingerprints are computed when a value is saved: the S3 access key id
 * plain (12 hex of SHA-256), every other secret and the location keyed
 * (12 hex of HMAC-SHA256 under a key derived from the current PROVIDER_KEYS
 * key with the label `storage fingerprint`, kept with that key's id; the same
 * rule as `@app/shared/server`'s storage fingerprints). The settings version
 * hashes the location, the settings and the fingerprints: any change of keys
 * or settings moves it, and the member needs a new Test.
 *
 * Every error names a field (a JSON pointer) and a code, never a value.
 */

/** What seals and opens the members' secrets: the providers' DataSealer over PROVIDER_KEYS. */
export interface StorageSealer {
  seal(plaintext: Uint8Array | string, purpose: string): Buffer;
  open(sealed: Uint8Array, purpose: string): Buffer;
  openText(sealed: Uint8Array, purpose: string): string;
  derivedKey(label: string, kid?: number): { kid: number; key: Buffer };
}

export const STORAGE_FINGERPRINT_KEY_LABEL = 'storage fingerprint';

export function storageSecretPurpose(id: number, field: string): string {
  return `storage.${id}.secrets.${field}`;
}

export function storageDataPurpose(id: number): string {
  return `storage.${id}.data`;
}

export type StorageSettingsCode = 'invalid' | 'secret_required' | 'location_locked';

export class StorageSettingsError extends Error {
  readonly pointer: string;
  readonly code: StorageSettingsCode;

  constructor(pointer: string, code: StorageSettingsCode, message: string) {
    super(message);
    this.name = 'StorageSettingsError';
    this.pointer = pointer;
    this.code = code;
  }
}

export interface StoredFingerprint {
  fp: string;
  kid?: number;
}

/** `storage_members.fingerprints`. */
export interface StorageFingerprints {
  location: StoredFingerprint;
  secrets: Record<string, StoredFingerprint>;
}

/** A member row as the database layer hands it over (codes decoded to names). */
export interface StorageMemberRecord {
  id: number;
  type: StorageType;
  status: StorageMemberStatus;
  name: string;
  /** `storage_members.location`: the stored location (`canon` for FTP), or `{source: 'env' | 'env-old', ...}`. */
  location: Record<string, unknown>;
  encrypt: boolean;
  copies: StorageCopies;
  settings: Record<string, unknown>;
  fingerprints: Record<string, unknown>;
  secrets: Uint8Array | null;
  dataKey: Uint8Array | null;
}

/** JSON with object keys sorted at every level. */
export function canonicalStorageJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalStorageJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalStorageJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function plainFingerprint(value: string): StoredFingerprint {
  return { fp: createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 12) };
}

function keyedFingerprint(key: { kid: number; key: Buffer }, field: string, value: string): StoredFingerprint {
  return { fp: createHmac('sha256', key.key).update(`${field}\n${value}`, 'utf8').digest('hex').slice(0, 12), kid: key.kid };
}

/** What a location fingerprint and the settings version cover of the location: its stored form plus type, encrypt and copies. */
function locationIdentity(type: StorageType, location: Record<string, unknown>, encrypt: boolean, copies: StorageCopies): Record<string, unknown> {
  return { type, ...location, encrypt, copies };
}

/** The fingerprint of one secret field: the S3 access key id plain, every other field keyed. */
export function storageSecretFingerprint(fingerprintKey: { kid: number; key: Buffer }, kind: StorageKind, field: string, value: string): StoredFingerprint {
  return kind === 's3' && field === 'accessKeyId' ? plainFingerprint(value) : keyedFingerprint(fingerprintKey, field, value);
}

/** The keyed fingerprint of a member's location. */
export function storageLocationFingerprint(fingerprintKey: { kid: number; key: Buffer }, type: StorageType, location: Record<string, unknown>, encrypt: boolean, copies: StorageCopies): StoredFingerprint {
  return keyedFingerprint(fingerprintKey, 'location', canonicalStorageJson(locationIdentity(type, location, encrypt, copies)));
}

/** The hash of location, settings and fingerprints: a Test passes for one version only. */
export function settingsVersion(row: { type: StorageType; location: Record<string, unknown>; encrypt: boolean; copies: StorageCopies; settings: Record<string, unknown>; fingerprints: StorageFingerprints | Record<string, unknown> }): string {
  const fingerprints = row.fingerprints as Partial<StorageFingerprints>;
  const secrets = Object.fromEntries(Object.entries(fingerprints.secrets ?? {}).map(([field, f]) => [field, { fp: f.fp, kid: f.kid ?? null }]));
  const text = canonicalStorageJson({ location: locationIdentity(row.type, row.location, row.encrypt, row.copies), settings: row.settings, secrets });
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 32);
}

/** The sealed secret fields as stored: `{"<field>": "<base64 seal>"}` as UTF-8. */
function packSecrets(fields: Record<string, Buffer>): Buffer {
  return Buffer.from(JSON.stringify(Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.toString('base64')]))), 'utf8');
}

function unpackSecrets(bytes: Uint8Array | null): Record<string, Buffer> | null {
  if (bytes === null) return null;
  try {
    const parsed = JSON.parse(Buffer.from(bytes).toString('utf8')) as unknown;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const out: Record<string, Buffer> = {};
    for (const [field, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
      out[field] = Buffer.from(value, 'base64');
    }
    return out;
  } catch {
    return null;
  }
}

function firstIssue(prefix: string, error: z.ZodError): string {
  const path = error.issues[0]?.path.map(String).join('/') ?? '';
  return `${prefix}${path ? `/${path}` : ''}`;
}

/** A new member's data key: 32 random bytes and their seal. */
export function newDataKey(sealer: StorageSealer, id: number): { key: Buffer; sealed: Buffer } {
  const key = randomBytes(32);
  return { key, sealed: sealer.seal(key, storageDataPurpose(id)) };
}

/** A member as audit rows show it: names, kinds, flags and fingerprints; never a location value or a secret. */
export interface StorageMemberAuditView {
  name: string;
  type: StorageType;
  kind: StorageKind;
  encrypt: boolean;
  copies: StorageCopies;
  location: string | null;
  secrets: Record<string, string>;
}

export function memberAuditView(record: Pick<StorageMemberRecord, 'name' | 'type' | 'encrypt' | 'copies' | 'fingerprints'>): StorageMemberAuditView {
  const fingerprints = record.fingerprints as Partial<StorageFingerprints>;
  return {
    name: record.name,
    type: record.type,
    kind: storageKindOf(record.type),
    encrypt: record.encrypt,
    copies: record.copies,
    location: fingerprints.location?.fp ?? null,
    secrets: Object.fromEntries(Object.entries(fingerprints.secrets ?? {}).map(([field, f]) => [field, f.fp])),
  };
}

export interface PreparedMemberCreate {
  type: StorageType;
  kind: StorageKind;
  name: string;
  /** What `storage_members.location` keeps (no encrypt or copies: those are columns; `canon` for FTP). */
  location: Record<string, unknown>;
  encrypt: boolean;
  copies: StorageCopies;
  settings: AnyStorageSettings;
  /** The packed sealed secret fields (`storage_members.secrets`). */
  secrets: Buffer;
  /** The sealed data key of an encrypted member (`storage_members.data_key`). */
  dataKey: Buffer | null;
  fingerprints: StorageFingerprints;
  settingsVersion: string;
  audit: StorageMemberAuditView;
}

/**
 * A new member from what the panel sent: the location (strict; defaults filled; ArvanCloud always encrypted),
 * the settings, every secret field, sealed under the member's id. `canon` is an FTP member's canonical place
 * string (computed by the caller from the location). Throws {@link StorageSettingsError}.
 */
export function prepareMemberCreate(
  id: number,
  input: { type: StorageType; name: unknown; location: unknown; settings: unknown; secrets: unknown },
  sealer: StorageSealer,
  options: { canon?: string | undefined } = {},
): PreparedMemberCreate {
  const type = input.type;
  const kind = storageKindOf(type);
  const name = storageMemberNameSchema.safeParse(input.name);
  if (!name.success) throw new StorageSettingsError('/name', 'invalid', 'a name is 1-40 characters');
  const parsedLocation = storageLocationSchemas[type].safeParse(input.location);
  if (!parsedLocation.success) throw new StorageSettingsError(firstIssue('/location', parsedLocation.error), 'invalid', 'a location field is not valid');
  const { encrypt, copies, ...location } = parsedLocation.data as Record<string, unknown> & { encrypt: boolean; copies: StorageCopies };
  if (kind === 'ftp') {
    if (!options.canon) throw new StorageSettingsError('/location/folder', 'invalid', 'an FTP member needs its canonical place');
    location['canon'] = options.canon;
  }
  const settings = storageSettingsSchemas[type].safeParse(input.settings ?? {});
  if (!settings.success) throw new StorageSettingsError(firstIssue('/settings', settings.error), 'invalid', 'a setting is not valid');
  const secretsSchema = storageSecretSchemas[type];
  const sentSecrets = secretsSchema.partial().safeParse(input.secrets ?? {});
  if (!sentSecrets.success) throw new StorageSettingsError(firstIssue('/secrets', sentSecrets.error), 'invalid', 'a secret is not valid');
  const values = sentSecrets.data as Record<string, string | undefined>;
  for (const field of storageSecretFields[kind]) {
    if (!values[field]) throw new StorageSettingsError(`/secrets/${field}`, 'secret_required', `${field} is required`);
  }
  const fingerprintKey = sealer.derivedKey(STORAGE_FINGERPRINT_KEY_LABEL);
  const sealed: Record<string, Buffer> = {};
  const secretFingerprints: Record<string, StoredFingerprint> = {};
  for (const field of storageSecretFields[kind]) {
    const value = values[field]!;
    sealed[field] = sealer.seal(value, storageSecretPurpose(id, field));
    secretFingerprints[field] = storageSecretFingerprint(fingerprintKey, kind, field, value);
  }
  const fingerprints: StorageFingerprints = {
    location: storageLocationFingerprint(fingerprintKey, type, location, encrypt, copies),
    secrets: secretFingerprints,
  };
  const settingsValue: AnyStorageSettings = settings.data;
  const version = settingsVersion({ type, location, encrypt, copies, settings: settingsValue, fingerprints });
  return {
    type,
    kind,
    name: name.data,
    location,
    encrypt,
    copies,
    settings: settingsValue,
    secrets: packSecrets(sealed),
    dataKey: encrypt ? newDataKey(sealer, id).sealed : null,
    fingerprints,
    settingsVersion: version,
    audit: memberAuditView({ name: name.data, type, encrypt, copies, fingerprints: fingerprints as unknown as Record<string, unknown> }),
  };
}

export interface StorageMemberUpdate {
  name?: unknown;
  settings?: unknown;
  /** Only the fields typed now; a field not sent (or blank) keeps its stored seal. */
  secrets?: Record<string, unknown> | undefined;
  [field: string]: unknown;
}

export interface MergedMemberUpdate {
  name: string;
  settings: AnyStorageSettings;
  secrets: Buffer;
  fingerprints: StorageFingerprints;
  settingsVersion: string;
  /** The changed fields (`name`, `settings.<name>`, `secrets.<field>`); empty: nothing to write. */
  changed: string[];
  /** Whether keys or settings changed (the member needs a Test). */
  needsTest: boolean;
  before: StorageMemberAuditView;
  after: StorageMemberAuditView;
}

/**
 * A save of an existing panel member: name, settings and the secret fields typed now; a field of the location (or
 * encrypt, copies, the type) is `location_locked`. Kept secret fields keep their seal and fingerprint without being
 * opened. Throws {@link StorageSettingsError}.
 */
export function mergeMemberUpdate(stored: StorageMemberRecord, body: StorageMemberUpdate, sealer: StorageSealer): MergedMemberUpdate {
  if (stored.id === 0 || stored.location['source'] === 'env' || stored.location['source'] === 'env-old' || stored.status === 'removed') {
    throw new StorageSettingsError('', 'invalid', 'this member cannot be edited');
  }
  for (const field of storageLockedFields) {
    if (body[field] !== undefined) throw new StorageSettingsError(`/${field}`, 'location_locked', 'the location is fixed at creation');
  }
  const kind = storageKindOf(stored.type);
  const name = body.name === undefined ? { success: true as const, data: stored.name } : storageMemberNameSchema.safeParse(body.name);
  if (!name.success) throw new StorageSettingsError('/name', 'invalid', 'a name is 1-40 characters');
  const storedSettings = storageStoredSettingsSchemas[stored.type].safeParse(stored.settings);
  const settings = body.settings === undefined ? storedSettings : storageSettingsSchemas[stored.type].safeParse(body.settings);
  if (!settings.success) throw new StorageSettingsError(firstIssue('/settings', settings.error), 'invalid', 'a setting is not valid');
  const sent = storageSecretSchemas[stored.type]
    .partial()
    .safeParse(Object.fromEntries(Object.entries(body.secrets ?? {}).filter(([, v]) => v !== undefined && v !== '')));
  if (!sent.success) throw new StorageSettingsError(firstIssue('/secrets', sent.error), 'invalid', 'a secret is not valid');
  const sentValues = sent.data as Record<string, string | undefined>;
  const storedFingerprints = stored.fingerprints as Partial<StorageFingerprints>;
  const storedSeals = unpackSecrets(stored.secrets);
  const fingerprintKey = sealer.derivedKey(STORAGE_FINGERPRINT_KEY_LABEL);
  const seals: Record<string, Buffer> = {};
  const secretFingerprints: Record<string, StoredFingerprint> = {};
  for (const field of storageSecretFields[kind]) {
    const value = sentValues[field];
    if (value) {
      seals[field] = sealer.seal(value, storageSecretPurpose(stored.id, field));
      secretFingerprints[field] = storageSecretFingerprint(fingerprintKey, kind, field, value);
      continue;
    }
    const kept = storedSeals?.[field];
    const keptFingerprint = storedFingerprints.secrets?.[field];
    // A field whose seal or fingerprint is gone (an unreadable row) is typed again.
    if (!kept || !keptFingerprint) throw new StorageSettingsError(`/secrets/${field}`, 'secret_required', `${field} is required`);
    seals[field] = kept;
    secretFingerprints[field] = keptFingerprint;
  }
  const location = Object.fromEntries(Object.entries(stored.location));
  const fingerprints: StorageFingerprints = {
    location: storageLocationFingerprint(fingerprintKey, stored.type, location, stored.encrypt, stored.copies),
    secrets: secretFingerprints,
  };
  const settingsValue: AnyStorageSettings = settings.data;
  const before = memberAuditView(stored);
  const after = memberAuditView({ name: name.data, type: stored.type, encrypt: stored.encrypt, copies: stored.copies, fingerprints: fingerprints as unknown as Record<string, unknown> });
  const changed: string[] = [];
  if (name.data !== stored.name) changed.push('name');
  const beforeSettings = (storedSettings.success ? storedSettings.data : {}) as Record<string, unknown>;
  for (const key of new Set([...Object.keys(beforeSettings), ...Object.keys(settingsValue)])) {
    if (JSON.stringify(beforeSettings[key] ?? null) !== JSON.stringify((settingsValue as Record<string, unknown>)[key] ?? null)) changed.push(`settings.${key}`);
  }
  for (const field of storageSecretFields[kind]) {
    const was = storedFingerprints.secrets?.[field];
    const now = secretFingerprints[field];
    if (was?.fp !== now?.fp || was?.kid !== now?.kid) changed.push(`secrets.${field}`);
  }
  const versionBefore = settingsVersion(stored);
  const versionAfter = settingsVersion({ type: stored.type, location, encrypt: stored.encrypt, copies: stored.copies, settings: settingsValue, fingerprints });
  return {
    name: name.data,
    settings: settingsValue,
    secrets: packSecrets(seals),
    fingerprints,
    settingsVersion: versionAfter,
    changed,
    needsTest: versionBefore !== versionAfter,
    before,
    after,
  };
}

export type OpenedStorageMember =
  | {
      state: 'open';
      type: StorageType;
      kind: StorageKind;
      location: StoredStorageLocation<StorageType>;
      settings: AnyStorageSettings;
      secrets: Record<string, string>;
      /** The opened data key of an encrypted member. */
      dataKey: Buffer | null;
      settingsVersion: string;
    }
  | { state: 'unreadable'; reason: 'location' | 'settings' | 'secrets' | 'data_key' }
  | { state: 'retired' };

/**
 * A panel member with its secrets opened (the worker only). A row that no longer loads or opens is `unreadable`
 * (PROVIDER_KEYS changed, or a seal moved): its copies and walks stop until the keys are saved again, its deletes wait
 * in the ledger. A retired deployment store has no credentials.
 */
export function openMember(row: StorageMemberRecord, sealer: StorageSealer | null): OpenedStorageMember {
  if (row.location['source'] === 'env-old') return { state: 'retired' };
  if (row.id === 0 || row.location['source'] === 'env') throw new TypeError('the deployment store comes from the environment');
  const kind = storageKindOf(row.type);
  const location = storageStoredLocationSchemas[row.type].safeParse(row.location);
  if (!location.success) return { state: 'unreadable', reason: 'location' };
  const settings = storageStoredSettingsSchemas[row.type].safeParse(row.settings);
  if (!settings.success) return { state: 'unreadable', reason: 'settings' };
  if (!sealer) return { state: 'unreadable', reason: 'secrets' };
  const seals = unpackSecrets(row.secrets);
  if (!seals) return { state: 'unreadable', reason: 'secrets' };
  const secrets: Record<string, string> = {};
  try {
    for (const field of storageSecretFields[kind]) {
      const seal = seals[field];
      if (!seal) return { state: 'unreadable', reason: 'secrets' };
      secrets[field] = sealer.openText(seal, storageSecretPurpose(row.id, field));
    }
  } catch {
    return { state: 'unreadable', reason: 'secrets' };
  }
  let dataKey: Buffer | null = null;
  // Crypto-shredded at its abandon (its data key wiped): nothing it holds can be read again, but its driver still
  // serves "Empty and remove" (no copy is ever made to an abandoned or emptying member).
  const shredded = row.encrypt && !row.dataKey && (row.status === 'abandoned' || row.status === 'emptying');
  if (row.encrypt && !shredded) {
    if (!row.dataKey) return { state: 'unreadable', reason: 'data_key' };
    try {
      dataKey = sealer.open(row.dataKey, storageDataPurpose(row.id));
    } catch {
      return { state: 'unreadable', reason: 'data_key' };
    }
    if (dataKey.length !== 32) return { state: 'unreadable', reason: 'data_key' };
  }
  return {
    state: 'open',
    type: row.type,
    kind,
    location: location.data as StoredStorageLocation<StorageType>,
    settings: settings.data,
    secrets,
    dataKey,
    settingsVersion: settingsVersion(row),
  };
}

/** The deployment store (member 0) from its environment: what its S3 client and its places are made from. */
export interface EnvStorageMember {
  id: 0;
  endpoint: string;
  internalEndpoint: string | undefined;
  region: string;
  pathStyle: boolean;
  privateBucket: string;
  mediaBucket: string;
  timeoutMs: number;
  /** A fixed version: member 0's settings change only with a deploy, which the worker checks at start (its mark and places). */
  settingsVersion: string;
}

export function envMember(storage: StorageConfig): EnvStorageMember {
  const identity = {
    endpoint: storage.endpoint,
    internalEndpoint: storage.internalEndpoint ?? null,
    region: storage.region,
    pathStyle: storage.pathStyle,
    privateBucket: storage.privateBucket,
    mediaBucket: storage.mediaBucket,
  };
  return {
    id: 0,
    endpoint: storage.endpoint,
    internalEndpoint: storage.internalEndpoint,
    region: storage.region,
    pathStyle: storage.pathStyle,
    privateBucket: storage.privateBucket,
    mediaBucket: storage.mediaBucket,
    timeoutMs: storage.timeoutMs,
    settingsVersion: createHash('sha256').update(canonicalStorageJson({ env: identity }), 'utf8').digest('hex').slice(0, 32),
  };
}

/** A member row with its database codes, as `@app/db`'s `storageConfig` hands it over. */
export interface StorageMemberCodes {
  id: number;
  kind: number;
  preset: number;
  status: number;
  name: string;
  location: Record<string, unknown>;
  encrypt: boolean;
  copies: number;
  settings: Record<string, unknown>;
  fingerprints: Record<string, unknown>;
  secrets: Uint8Array | null;
  dataKey: Uint8Array | null;
}

/**
 * A member row's codes decoded into names: the type is the preset of an S3
 * member and `ftp` for an FTP one (whatever its preset column holds). An
 * unknown code throws a RangeError (a database value out of range is a bug).
 */
export function storageMemberRecordOf(row: StorageMemberCodes): StorageMemberRecord {
  const kind = storageKindCodes.name(row.kind);
  return {
    id: row.id,
    type: kind === 'ftp' ? 'ftp' : storagePresetCodes.name(row.preset),
    status: storageMemberStatusCodes.name(row.status),
    name: row.name,
    location: row.location,
    encrypt: row.encrypt,
    copies: storageCopiesCodes.name(row.copies),
    settings: row.settings,
    fingerprints: row.fingerprints,
    secrets: row.secrets,
    dataKey: row.dataKey,
  };
}

/** The database codes of a member's type, status and copies (an FTP member keeps preset 1). */
export function storageMemberCodesOf(record: Pick<StorageMemberRecord, 'type' | 'status' | 'copies'>): {
  kind: number;
  preset: number;
  status: number;
  copies: number;
} {
  const kind = storageKindOf(record.type);
  return {
    kind: storageKindCodes.code(kind),
    preset: record.type === 'ftp' ? storagePresetCodes.code('generic') : storagePresetCodes.code(record.type),
    status: storageMemberStatusCodes.code(record.status),
    copies: storageCopiesCodes.code(record.copies),
  };
}
