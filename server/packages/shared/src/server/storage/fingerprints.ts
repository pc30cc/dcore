import { createHash, createHmac } from 'node:crypto';
import type { StorageKind } from '../../api/adminStorage.js';

/**
 * How a pool member's secrets and location are shown after they are saved:
 * by fingerprint, never by value (not in answers, logs, audit rows or the
 * panel's state).
 *
 * - The S3 access key id is an identifier: its plain fingerprint is the first
 *   12 hex digits of its SHA-256, so the owner can compare it with
 *   `printf %s "$KEY_ID" | sha256sum`.
 * - Every secret (every preset's secret access key, the FTP user and
 *   password) and the location are keyed: the first 12 hex digits of an
 *   HMAC-SHA256 under a key derived (HKDF-SHA256, label `storage fingerprint`)
 *   from the current `PROVIDER_KEYS` key, stored with that key's id. A secret
 *   a person chose (a MinIO root password, an FTP password) cannot be guessed
 *   offline from an exported audit log. A key rotation gives new keyed
 *   fingerprints at the next save; audit rows keep the old ones.
 */

export const STORAGE_FINGERPRINT_LABEL = 'storage fingerprint';

/** The key keyed fingerprints are made with (from `DataSealer.derivedKey(STORAGE_FINGERPRINT_LABEL)` over PROVIDER_KEYS). */
export interface FingerprintKey {
  kid: number;
  key: Uint8Array;
}

/** A stored fingerprint: `kid` present when keyed. */
export interface StoredFingerprint {
  fp: string;
  kid?: number;
}

/** The plain fingerprint of an identifier: 12 hex of SHA-256. */
export function plainStorageFingerprint(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 12);
}

/** A keyed fingerprint of one field's value (the field name is bound in, so equal values of two fields do not match). */
export function keyedStorageFingerprint(key: FingerprintKey, field: string, value: string): StoredFingerprint {
  if (key.key.length < 32) throw new TypeError('a fingerprint key is 32 bytes');
  const fp = createHmac('sha256', key.key).update(`${field}\n${value}`, 'utf8').digest('hex').slice(0, 12);
  return { fp, kid: key.kid };
}

/** JSON with object keys sorted at every level (a stable text for hashing). */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** The keyed fingerprint of a member's location (its stored form, canonical JSON). */
export function locationStorageFingerprint(key: FingerprintKey, location: unknown): StoredFingerprint {
  return keyedStorageFingerprint(key, 'location', canonicalJson(location));
}

/** The fingerprint of each secret field: the access key id plain, every other field keyed. */
export function secretStorageFingerprints(key: FingerprintKey, kind: StorageKind, secrets: Readonly<Record<string, string>>): Record<string, StoredFingerprint> {
  const out: Record<string, StoredFingerprint> = {};
  for (const [field, value] of Object.entries(secrets)) {
    out[field] = kind === 's3' && field === 'accessKeyId' ? { fp: plainStorageFingerprint(value) } : keyedStorageFingerprint(key, field, value);
  }
  return out;
}
