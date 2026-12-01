import type { AdminStorageMember, AdminStoragePool } from '@app/shared';

/** Storage pool answers as `GET /v1/admin/storage` gives them (example.com hosts, made-up fingerprints). */

const NOW = Date.parse('2026-12-01T10:00:00.000Z');
export const at = (hoursAgo: number) => new Date(NOW - hoursAgo * 3_600_000).toISOString();
export const FIXED_NOW = NOW;

const zero = { copied: 0, copyFailed: 0, deleted: 0, deleteFailed: 0, skipped: 0, sourceMissing: 0 };

export function member(overrides: Partial<AdminStorageMember> = {}): AdminStorageMember {
  return {
    id: 1,
    kind: 's3',
    type: 'r2',
    status: 'on',
    name: 'R2 mirror',
    role: 'mirror',
    source: 'panel',
    encrypt: false,
    copies: 'all',
    everOn: true,
    location: { endpoint: 'https://store.example.com', region: 'auto', privateBucket: 'photos-private', mediaBucket: 'photos-media' },
    settings: { pathStyle: true, maxRps: 50, concurrency: 2, timeoutMs: 15_000 },
    pinned: false,
    secrets: {
      accessKeyId: { set: true, fingerprint: '0a1b2c3d4e5f', unreadable: false, keyed: false },
      secretAccessKey: { set: true, fingerprint: 'aa11bb22cc33', unreadable: false, keyed: true },
    },
    locationFingerprint: 'f0e1d2c3b4a5',
    state: 'synced',
    inSync: true,
    needsTest: false,
    markMissing: false,
    walk: null,
    walkNeeded: null,
    behindSince: null,
    syncedAt: at(5),
    lastTest: {
      at: at(6),
      ok: true,
      current: true,
      steps: [
        { step: 'connect', ok: true, ms: 40 },
        { step: 'write', ok: true, ms: 120 },
        { step: 'read', ok: true, ms: 80 },
        { step: 'delete', ok: true, ms: 30 },
      ],
      listMode: null,
      rateCodes: [],
      dedicated: true,
    },
    lastCheck: { at: at(7), sampled: 300, missing: 0, mismatched: 0, sourceMissing: 0, heldMissing: 0, heldRestored: 0 },
    lastSweep: { at: at(7), ok: true, skipped: null, tmpStuck: 0 },
    bucketVerdict: { at: at(7), verdict: 'off', hint: null, buckets: [] },
    breaker: { state: 'closed', since: null, code: null },
    failingSince: null,
    lastOkAt: at(1),
    notices: [],
    counters: { today: { ...zero, copied: 42 }, week: { ...zero, copied: 1_204 }, lastError: null },
    repairCount: 0,
    repairOver: false,
    pendingDeletes: { count: 0, capped: false, oldestAt: null, held: 0 },
    remove: { empty: 'not_off', abandon: 'not_off', wiped: 'not_retired', sameStore: 'not_retired' },
    version: 'AAAAAAAAAAAAAAAAAAAAAA',
    updatedAt: at(24),
    updatedBy: null,
    ...overrides,
  };
}

/** The deployment's own store, the primary. */
export function primary(overrides: Partial<AdminStorageMember> = {}): AdminStorageMember {
  return member({
    id: 0,
    type: 'generic',
    name: 'deployment',
    role: 'primary',
    source: 'env',
    location: { endpoint: 'https://s3.example.com', region: 'us-east-1', privateBucket: 'app-private', mediaBucket: 'app-media' },
    remove: { empty: 'primary', abandon: 'primary', wiped: 'primary', sameStore: 'primary' },
    state: null,
    counters: { today: zero, week: zero, lastError: null },
    ...overrides,
  });
}

export function pool(members: AdminStorageMember[] = [primary()], overrides: Partial<AdminStoragePool> = {}): AdminStoragePool {
  return {
    primaryId: 0,
    rev: 3,
    members,
    applied: [{ process: 'worker', name: 'worker-1', rev: 3, at: at(0) }],
    appliedKnown: true,
    queue: null,
    flags: { insecure: false, privateAllow: 0, mfaOff: false, backupKeepDays: 14 },
    alert: [],
    heldCheck: { at: at(3), missing: false },
    memory: { repairBytes: 0, usedBytes: 1_048_576, maxBytes: 2_147_483_648 },
    photoEstimate: 20_000,
    recent: [],
    ...overrides,
  };
}

/** An encrypted FTP backup copy: behind with pending deletes a week old. */
export function ftpBackup(overrides: Partial<AdminStorageMember> = {}): AdminStorageMember {
  return member({
    id: 2,
    kind: 'ftp',
    type: 'ftp',
    name: 'NAS backup',
    role: 'backup',
    encrypt: true,
    copies: 'largest',
    location: { endpoint: null, region: null, host: 'nas.example.com', port: 21, folder: '/backups/photos' },
    settings: { protocol: 'ftps', tls: 'pin', concurrency: 2, maxCps: 20, listCap: 9000, timeoutMs: 30_000 },
    pinned: true,
    secrets: {
      username: { set: true, fingerprint: '1234abcd5678', unreadable: false, keyed: true },
      password: { set: true, fingerprint: '9876fedc5432', unreadable: false, keyed: true },
    },
    state: 'behind',
    behindSince: at(30),
    inSync: false,
    repairCount: 37,
    pendingDeletes: { count: 12, capped: false, oldestAt: at(8 * 24), held: 2 },
    ...overrides,
  });
}
