import {
  storageKindOf,
  storageTypeDefaults,
  type StorageKind,
  type StorageType,
  type StoredStorageLocation,
} from '../../api/adminStorage.js';

/**
 * What each type of pool member means for the S3 driver: its endpoint and
 * signing region (derived from the preset's fields), its default rate,
 * concurrency and timeout, and the rules no setting can change (ArvanCloud
 * always encrypted; no member can be the primary in this stage).
 */

export interface S3Endpoint {
  /** An https URL (http only where the deployment allows insecure transport), path prefix allowed. */
  endpoint: string;
  /** The SigV4 region. */
  region: string;
}

/** Cloudflare R2: `https://<account>[.<jurisdiction>].r2.cloudflarestorage.com`, region `auto`. */
export function r2Endpoint(accountId: string, jurisdiction: 'none' | 'eu' | 'fedramp'): string {
  if (!/^[0-9a-f]{32}$/.test(accountId)) throw new TypeError('not an R2 account id');
  return jurisdiction === 'none' ? `https://${accountId}.r2.cloudflarestorage.com` : `https://${accountId}.${jurisdiction}.r2.cloudflarestorage.com`;
}

/** ArvanCloud: `https://s3.<region>.arvanstorage.ir` unless an explicit endpoint (another tier) is set. */
export function arvanEndpoint(region: string, explicit: string | null): string {
  if (explicit) return explicit;
  if (!/^[a-z0-9-]{2,40}$/.test(region)) throw new TypeError('not a region');
  return `https://s3.${region}.arvanstorage.ir`;
}

/** The endpoint and signing region of an S3 member, from its stored location (and, for ArvanCloud, its signing region setting). */
export function s3EndpointOf(type: Exclude<StorageType, 'ftp'>, location: StoredStorageLocation<Exclude<StorageType, 'ftp'>>, signingRegion?: string | null): S3Endpoint {
  switch (type) {
    case 'r2': {
      const l = location as StoredStorageLocation<'r2'>;
      return { endpoint: r2Endpoint(l.accountId, l.jurisdiction), region: 'auto' };
    }
    case 'arvan': {
      const l = location as StoredStorageLocation<'arvan'>;
      return { endpoint: arvanEndpoint(l.region, l.endpoint), region: signingRegion ?? l.region };
    }
    case 'minio':
    case 'generic': {
      const l = location as StoredStorageLocation<'minio'>;
      return { endpoint: l.endpoint, region: l.region };
    }
  }
}

/** ArvanCloud copies are always encrypted (they may only hold what nobody there can read). */
export function storageEncryptForced(type: StorageType): boolean {
  return type === 'arvan';
}

/** The defaults a new member of a type starts with. */
export function storagePresetDefaults(type: StorageType): { kind: StorageKind; maxRps: number; concurrency: number; timeoutMs: number; encrypt: boolean } {
  return { kind: storageKindOf(type), ...storageTypeDefaults[type] };
}

/** Whether a member may become the primary. Never in this stage: the deployment's own store stays the primary. */
export function storageCanBePrimary(_member: { type: StorageType; encrypt: boolean }): boolean {
  return false;
}

/** The deployment's own store (member 0) reads at most this many requests per second for copies unless configured. */
export const STORAGE_PRIMARY_DEFAULT_RPS = 50;
