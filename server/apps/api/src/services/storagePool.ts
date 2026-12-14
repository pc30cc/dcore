import { createHash } from 'node:crypto';
import net from 'node:net';
import { canonicalStorageJson, envMember, settingsVersion as memberSettingsVersion, STORAGE_FINGERPRINT_KEY_LABEL, type StorageMemberRecord } from '@app/config';
import { storageMarkDirty, type AdminStorageBackupRow, type AdminStorageMemberRow, type AdminStoragePending } from '@app/db';
import {
  STORAGE_ABANDON_AFTER_MS,
  STORAGE_ALERT_MS,
  STORAGE_HELD_CHECK_MS,
  storageAppliedSchema,
  storageBackupCodes,
  storageBackupState,
  storageCopies,
  storageKind,
  storageMemberStatus,
  storageNoticesOf,
  storagePreset,
  storageSecretFields,
  storageStoredCheckSchema,
  storageStoredOf,
  storageStoredSweepSchema,
  storageStoredTestSchema,
  storageStoredVerdictSchema,
  storageStoredWalkSchema,
  storageWalkReason,
  wireTime,
  type AdminStorageLocationView,
  type AdminStorageMember,
  type StorageBackupCode,
  type StorageBackupView,
  type StorageMemberSource,
  type StorageRecent,
  type StorageRemoveBlock,
  type StorageRole,
  type StorageState,
  type StorageStoredCheck,
  type StorageType,
  type StoredStorageLocation,
} from '@app/shared';
import {
  STORAGE_APPROVAL_COPY_DELAY_MS,
  STORAGE_DELETE_GRACE_MS,
  STORAGE_STACK_SERVICES,
  backupFileTime,
  isInSync,
  keyedStorageFingerprint,
  needsTest,
  parseStoragePrivateAllow,
  plainStorageFingerprint,
  pushStorageRecent,
  queuePrefix,
  s3EndpointOf,
  storageAddressAllowed,
  storageAddressKey,
  storageJobAttempts,
  storageJobIds,
  utcDay,
  walkGrantsReadiness,
  type StorageCopyData,
  type StorageDeleteWakeData,
} from '@app/shared/server';
import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import type { StoragePoolSnapshot, StoragePoolSnapshotMember } from './cfg.js';

/**
 * The storage pool in an API process (`app.storagePool`). The API never
 * opens a member's secrets: it seals what the owner types and keeps the
 * fingerprints computed from it (`@app/config` storagePool). What it keeps
 * in memory is the configuration snapshot's `storage` block (members by id,
 * kind, type, status, switches and names; no location, secret or
 * fingerprint), replaced by reference on every load, and the two switches
 * of the environment (insecure transport, single private addresses).
 *
 * After a moderation decision commits, the route asks it for the work the
 * decision owes the mirrors (zero statements): an approval of a photo the
 * mirrors may not hold yet (a review photo, labelled or not, and a rejected
 * one) adds one copy job per mirror that is on, delayed 6 minutes (past any
 * delete batch that claimed a kind-2 target of that photo), and a rejection
 * of a served photo wakes the delete chain of every member that may hold
 * it, at the end of the ledger's 10-minute grace. A failed enqueue of the
 * copies marks those mirrors for a full sync walk (one statement, on that
 * path only), the only thing that can repair a lost copy job.
 *
 * It also builds the page's view of a member from its row, its worker state
 * and its Valkey records (counters, breaker, repair set, the last backup
 * copy attempt).
 */

export interface StoragePoolRuntime {
  /** The snapshot's pool (null until the first configuration load). */
  current(): StoragePoolSnapshot | null;
  /** The environment's switches: insecure transport allowed, and the single private addresses allowed. */
  readonly flags: { allowInsecure: boolean; privateAllow: readonly string[] };
  /** Mirrors that are on (not the primary). */
  mirrorsOn(): StoragePoolSnapshotMember[];
  /** After an approval commits: one copy per mirror that is on, delayed; a failed enqueue marks them for a sync walk, then throws. */
  queueApprovalCopies(photoId: string, blobVer: number, nowMs?: number): Promise<number>;
  /** After a rejection of a served photo commits: wakes the delete chain of every member that may hold it. */
  wakeDeletes(nowMs?: number): Promise<number>;
  /** A line for the dashboard's "recent storage changes". Never throws. */
  recent(entry: Omit<StorageRecent, 'at'>, nowMs?: number): Promise<void>;
}

declare module 'fastify' {
  interface FastifyInstance {
    storagePool: StoragePoolRuntime;
  }
}

export const storagePoolPlugin = fp(
  async (app) => {
    const log = app.log.child({ component: 'storage-pool' });
    let privateAllow: string[] = [];
    try {
      privateAllow = parseStoragePrivateAllow(app.config.storagePool.privateAllow.join(' '));
    } catch (error) {
      // The configuration check refused ranges already; an address the guard can never allow is dropped.
      log.warn({ err: error }, 'storage: STORAGE_PRIVATE_ALLOW holds an address that is never allowed');
    }
    const current = () => app.cfg.peek()?.storage ?? null;
    const mirrorsOn = () => {
      const pool = current();
      if (!pool) return [];
      return pool.members.filter((m) => m.id !== pool.primaryId && m.status === 'on' && !m.retired);
    };
    const runtime: StoragePoolRuntime = {
      current,
      flags: { allowInsecure: app.config.storagePool.allowInsecure, privateAllow },
      mirrorsOn,
      async queueApprovalCopies(photoId, blobVer, nowMs = Date.now()) {
        const mirrors = mirrorsOn();
        if (mirrors.length === 0) return 0;
        try {
          for (const mirror of mirrors) {
            const data: StorageCopyData = { memberId: mirror.id, photoId, blobVer, origin: 'a' };
            await app.jobs.add('storage', 'copy', storageJobIds.copy(mirror.id, photoId, blobVer, { approvedAtMs: nowMs }), data, {
              delayMs: STORAGE_APPROVAL_COPY_DELAY_MS,
              ...storageJobAttempts.copy,
            });
          }
        } catch (error) {
          // Only a full sync walk finds a copy whose job was never queued.
          await storageMarkDirty(app.pg, mirrors.map((m) => m.id), 1);
          throw error;
        }
        return mirrors.length;
      },
      async wakeDeletes(nowMs = Date.now()) {
        const pool = current();
        if (!pool) return 0;
        // Kind-2 targets are owed to every member but the primary that was ever on (the ledger decides exactly which).
        const owed = pool.members.filter((m) => m.id !== pool.primaryId && m.everOn);
        const dueMs = nowMs + STORAGE_DELETE_GRACE_MS + 5_000;
        for (const member of owed) {
          const data: StorageDeleteWakeData = { memberId: member.id };
          await app.jobs.add('storage', 'delete', storageJobIds.deleteWake(member.id, dueMs), data, { delayMs: dueMs - nowMs, ...storageJobAttempts.deleteWake });
        }
        return owed.length;
      },
      async recent(entry, nowMs = Date.now()) {
        await pushStorageRecent(app.redis, app.keys, { ...entry, at: nowMs }).catch((error: unknown) => log.warn({ err: error }, 'storage: the recent-changes line was not written'));
      },
    };
    app.decorate('storagePool', runtime);
  },
  { name: 'storage-pool', fastify: '5.x', dependencies: ['providers'] },
);

// ─── Member records ───────────────────────────────────────────────────────

/** A row's codes as names (the type: the preset of an S3 member, `ftp` for an FTP one). */
export function memberRecordOf(row: AdminStorageMemberRow): StorageMemberRecord {
  const kind = storageKind.name(row.kind);
  return {
    id: row.id,
    type: kind === 'ftp' ? 'ftp' : storagePreset.name(row.preset),
    status: storageMemberStatus.name(row.status),
    name: row.name,
    location: row.location,
    encrypt: row.encrypt,
    copies: storageCopies.name(row.copies),
    settings: row.settings,
    fingerprints: row.fingerprints,
    secrets: row.secrets,
    dataKey: null,
  };
}

export function isRetired(row: Pick<AdminStorageMemberRow, 'location'>): boolean {
  return row.location['source'] === 'env-old';
}

export function isEnvMember(row: Pick<AdminStorageMemberRow, 'id' | 'location'>): boolean {
  return row.id === 0 || row.location['source'] === 'env';
}

/** The settings version a Test of this member must have passed under (member 0: its environment's). */
export function memberVersion(app: FastifyInstance, row: AdminStorageMemberRow): string {
  if (isEnvMember(row)) return app.config.storage ? envMember(app.config.storage).settingsVersion : 'none';
  if (isRetired(row)) return 'retired';
  return memberSettingsVersion(memberRecordOf(row));
}

/** What a write names as `baseVersion`: the member row and its readiness as read (22 base64url characters). */
export function memberBaseVersion(row: AdminStorageMemberRow): string {
  // Canonical JSON: the stored jsonb and a value built in memory hash alike whatever their key order.
  const text = canonicalStorageJson([
    row.id,
    row.status,
    row.everOn,
    row.name,
    row.settings,
    row.fingerprints,
    row.updatedAtMs,
    row.state.syncedAtMs,
    row.state.dirtyAtMs,
  ]);
  return createHash('sha256').update('storage\u0000').update(text).digest('base64url').slice(0, 22);
}

// ─── Outbound rules the API can apply without a lookup ───────────────────

/** Names that are never a store: the stack's own services and the loopback names. */
function refusedName(host: string): boolean {
  const name = host.toLowerCase().replace(/\.+$/, '');
  return (STORAGE_STACK_SERVICES as readonly string[]).includes(name) || name === 'localhost' || name.endsWith('.localhost');
}

/**
 * Whether a host may be a store's, as far as the API can tell without a
 * lookup: an IP literal must pass the outbound address rule (public unicast,
 * or a single private address the deployment allows); a name must not be a
 * stack service or a loopback name. The worker checks again on the socket it
 * connects (every address a name resolves to, and the connected peer).
 */
export function hostAllowed(host: string, privateAllow: readonly string[]): boolean {
  let bare = host.trim();
  try {
    // The URL parser gives literals one form (`2130706433` and `0x7f.1` are 127.0.0.1).
    bare = new URL(`http://${bare.includes(':') && !bare.startsWith('[') ? `[${bare}]` : bare}/`).hostname;
  } catch {
    return false;
  }
  bare = bare.replace(/^\[(.*)\]$/, '$1');
  if (net.isIP(bare) !== 0) {
    const key = storageAddressKey(bare);
    return key !== null && storageAddressAllowed(bare, { allow: new Set(privateAllow), blocked: new Set() });
  }
  return !refusedName(bare);
}

// ─── The page's view of a member ─────────────────────────────────────────

/** A member's Valkey records, as the page reads them. */
export interface StorageMemberKv {
  breaker: Record<string, string>;
  repairCount: number;
  repairOver: boolean;
  walkRunning: boolean;
  /** Counter hashes, today first, then the six days before. */
  days: Record<string, string>[];
  /** The last database backup copy attempt (`st:bk:<id>`), or null without one. */
  backupAttempt: StorageBackupAttempt | null;
}

export const EMPTY_KV: StorageMemberKv = { breaker: {}, repairCount: 0, repairOver: false, walkRunning: false, days: [], backupAttempt: null };

// ─── Database backup copies ──────────────────────────────────────────────

/** A member's last backup copy attempt as the worker records it (`at` epoch ms, `ok` 1 or 0, `code` from the pool's error list). */
export interface StorageBackupAttempt {
  atMs: number;
  ok: boolean;
  code: StorageBackupCode | null;
}

/** The attempt hash read back; anything malformed reads as no attempt. */
export function backupAttemptOf(hash: Record<string, string> | null | undefined): StorageBackupAttempt | null {
  if (!hash) return null;
  const atMs = Number(hash['at']);
  if (!Number.isSafeInteger(atMs) || atMs <= 0 || (hash['ok'] !== '1' && hash['ok'] !== '0')) return null;
  const ok = hash['ok'] === '1';
  const code = (storageBackupCodes as readonly string[]).includes(hash['code'] ?? '') ? (hash['code'] as StorageBackupCode) : null;
  return { atMs, ok, code: ok ? null : (code ?? 'other') };
}

/**
 * A store's backup copies as the page and the backups card show them: the state, its code and the last attempt only
 * while it is marked (a store that is not marked shows what it still holds, with no state).
 */
export function backupView(row: Pick<AdminStorageBackupRow, 'on' | 'copies' | 'newest' | 'doneRuns'>, attempt: StorageBackupAttempt | null, nowMs: number): StorageBackupView {
  const newestStampMs = row.newest ? backupFileTime(row.newest.file) : null;
  const state = row.on ? storageBackupState({ newestStampMs, lastAttempt: attempt, doneRuns: row.doneRuns, nowMs }) : null;
  return {
    on: row.on,
    newestAt: newestStampMs === null ? null : wireTime(newestStampMs),
    sizeBytes: newestStampMs === null || !row.newest ? null : row.newest.sizeBytes,
    copies: row.copies,
    state,
    code: state === 'failing' ? (attempt?.code ?? 'other') : null,
    triedAt: !row.on || attempt === null ? null : wireTime(attempt.atMs),
  };
}

/** Whether a member can carry backup copies at all (a store of the panel: never the deployment store, an env-defined or an old one). */
export function backupsApply(row: Pick<AdminStorageMemberRow, 'id' | 'location'>, primaryId: number): boolean {
  return row.id !== primaryId && !isEnvMember(row) && !isRetired(row);
}

/** The days whose counters the page reads (today first). */
export function counterDays(nowMs: number): string[] {
  return Array.from({ length: 7 }, (_, i) => utcDay(nowMs - i * 86_400_000));
}

const COUNTERS = ['copied', 'copyFailed', 'deleted', 'deleteFailed', 'skipped', 'sourceMissing'] as const;

function countersOf(days: readonly Record<string, string>[]): AdminStorageMember['counters'] {
  const read = (hash: Record<string, string> | undefined) =>
    Object.fromEntries(COUNTERS.map((name) => [name, Math.max(0, Number.parseInt(hash?.[name] ?? '0', 10) || 0)])) as Record<(typeof COUNTERS)[number], number>;
  const today = read(days[0]);
  const week = read({});
  let lastError: { code: string; at: string } | null = null;
  let lastAt = 0;
  for (const day of days) {
    const one = read(day);
    for (const name of COUNTERS) week[name] += one[name];
    const at = Number(day['lastErrAt'] ?? 0);
    const code = day['lastErr'];
    if (code && /^[a-z][a-z0-9_]{0,47}$/.test(code) && Number.isSafeInteger(at) && at > lastAt) {
      lastAt = at;
      lastError = { code, at: wireTime(at) };
    }
  }
  return { today, week, lastError };
}

export interface MemberViewContext {
  app: FastifyInstance;
  primaryId: number;
  nowMs: number;
  kv: StorageMemberKv;
  /** The pool rev each live process reported. */
  appliedRevs: readonly number[];
  /** Members a live worker could not open. */
  unreadable: ReadonlySet<number>;
  /** Pending deletes (the page only); null in a write's answer. */
  pending: AdminStoragePending | null;
  /** The oldest open, non-held target (`st:alert`), when known. */
  oldestMs: number | null;
  /** The held check of D15: when it last completed on the primary, and whether a held object is missing. */
  held: { checkedAtMs: number | null; missing: boolean };
}

function locationView(app: FastifyInstance, row: AdminStorageMemberRow, type: StorageType): AdminStorageLocationView | null {
  if (isRetired(row)) return null;
  if (isEnvMember(row)) {
    const env = app.config.storage;
    return env ? { endpoint: env.endpoint, region: env.region, privateBucket: env.privateBucket, mediaBucket: env.mediaBucket } : { endpoint: null, region: null };
  }
  const l = row.location;
  const str = (key: string) => (typeof l[key] === 'string' ? l[key] : undefined);
  if (type === 'ftp') {
    return { endpoint: null, region: null, ...(str('host') ? { host: str('host') } : {}), ...(typeof l['port'] === 'number' ? { port: l['port'] } : {}), ...(str('folder') ? { folder: str('folder') } : {}) };
  }
  let endpoint: string | null = null;
  let region: string | null = null;
  try {
    const signing = typeof row.settings['signingRegion'] === 'string' ? row.settings['signingRegion'] : null;
    const derived = s3EndpointOf(type, l as unknown as StoredStorageLocation<Exclude<StorageType, 'ftp'>>, signing);
    endpoint = derived.endpoint;
    region = derived.region;
  } catch {
    // A stored location that no longer derives an endpoint shows none.
  }
  return {
    endpoint,
    region,
    ...(str('accountId') ? { accountId: str('accountId') } : {}),
    ...(str('jurisdiction') ? { jurisdiction: str('jurisdiction') } : {}),
    ...(str('privateBucket') ? { privateBucket: str('privateBucket') } : {}),
    ...(str('mediaBucket') ? { mediaBucket: str('mediaBucket') } : {}),
  };
}

function settingsView(settings: Record<string, unknown>): AdminStorageMember['settings'] {
  const out: AdminStorageMember['settings'] = {};
  for (const [key, value] of Object.entries(settings)) {
    // The pinned certificate's fingerprint was pasted by an admin: never sent back.
    if (key === 'certSha256') continue;
    if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') out[key] = value;
  }
  return out;
}

function secretsView(app: FastifyInstance, row: AdminStorageMemberRow, type: StorageType, unreadable: boolean): AdminStorageMember['secrets'] {
  const kind = type === 'ftp' ? 'ftp' : 's3';
  if (isEnvMember(row)) {
    const env = app.config.storage;
    const sealer = app.providers.sealer;
    const keyed = (field: string, value: string | undefined) => {
      if (!value) return { set: false, fingerprint: null, unreadable: false, keyed: true };
      if (!sealer) return { set: true, fingerprint: null, unreadable: false, keyed: true };
      return { set: true, fingerprint: keyedStorageFingerprint(sealer.derivedKey(STORAGE_FINGERPRINT_KEY_LABEL), field, value).fp, unreadable: false, keyed: true };
    };
    return {
      accessKeyId: env?.accessKeyId ? { set: true, fingerprint: plainStorageFingerprint(env.accessKeyId), unreadable: false, keyed: false } : { set: false, fingerprint: null, unreadable: false, keyed: false },
      secretAccessKey: keyed('secretAccessKey', env?.secretAccessKey),
    };
  }
  const stored = (row.fingerprints['secrets'] ?? {}) as Record<string, { fp?: unknown; kid?: unknown }>;
  const out: AdminStorageMember['secrets'] = {};
  for (const field of storageSecretFields[kind]) {
    const entry = stored[field];
    const fpText = typeof entry?.fp === 'string' && /^[0-9a-f]{12}$/.test(entry.fp) ? entry.fp : null;
    out[field] = row.hasSecrets && fpText ? { set: true, fingerprint: fpText, unreadable, keyed: entry?.kid !== undefined } : { set: false, fingerprint: null, unreadable: false, keyed: kind !== 's3' || field !== 'accessKeyId' };
  }
  return out;
}

function roleOf(row: AdminStorageMemberRow, type: StorageType, primaryId: number): StorageRole {
  if (row.id === primaryId) return 'primary';
  if (isRetired(row)) return 'retired';
  switch (storageMemberStatus.name(row.status)) {
    case 'on':
      return type === 'ftp' || row.encrypt ? 'backup' : 'mirror';
    case 'emptying':
      return 'emptying';
    case 'abandoned':
      return 'abandoned';
    default:
      return 'off';
  }
}

/** The held check that irreversible closes wait for (D15): current when it completed within a day and nothing held is missing. */
export function heldCheckCurrent(held: { checkedAtMs: number | null; missing: boolean }, nowMs: number): boolean {
  return !held.missing && held.checkedAtMs !== null && nowMs - held.checkedAtMs <= STORAGE_HELD_CHECK_MS;
}

/** The primary's held check from its last check record. */
export function heldCheckedAtOf(primaryCheck: unknown): number | null {
  const check: StorageStoredCheck | null = storageStoredOf(storageStoredCheckSchema, primaryCheck);
  return check?.heldCheckedAt ?? null;
}

/** Why each way of removing a member is not offered now (null: offered). */
export function removeBlocks(
  row: AdminStorageMemberRow,
  ctx: { primaryId: number; nowMs: number; version: string; held: { checkedAtMs: number | null; missing: boolean } },
): AdminStorageMember['remove'] {
  if (row.id === ctx.primaryId || isEnvMember(row)) return { empty: 'primary', abandon: 'primary', wiped: 'primary', sameStore: 'primary' };
  const heldBlock: StorageRemoveBlock | null = heldCheckCurrent(ctx.held, ctx.nowMs) ? null : 'held_objects';
  if (isRetired(row)) return { empty: 'retired', abandon: 'retired', wiped: heldBlock, sameStore: heldBlock };
  const status = storageMemberStatus.name(row.status);
  const empty: StorageRemoveBlock | null = status === 'off' || status === 'abandoned' ? null : 'not_off';
  let abandon: StorageRemoveBlock | null;
  const lastTest = storageStoredOf(storageStoredTestSchema, row.state.lastTest);
  if (status !== 'off') abandon = 'not_off';
  else if (row.state.failingSinceMs === null || ctx.nowMs - row.state.failingSinceMs < STORAGE_ABANDON_AFTER_MS) abandon = 'not_failing_long_enough';
  else if (lastTest?.ok !== false) abandon = 'test_not_failed';
  else if (row.state.okSettingsVersion !== ctx.version || lastTest.settingsVersion !== ctx.version) abandon = 'changed_since_success';
  else abandon = heldBlock;
  return { empty, abandon, wiped: 'not_retired', sameStore: 'not_retired' };
}

/** The member as the page shows it. */
export function memberView(row: AdminStorageMemberRow, ctx: MemberViewContext): AdminStorageMember {
  const { app } = ctx;
  const kind = storageKind.name(row.kind);
  const type: StorageType = kind === 'ftp' ? 'ftp' : storagePreset.name(row.preset);
  const status = storageMemberStatus.name(row.status);
  const retired = isRetired(row);
  const env = isEnvMember(row);
  const source: StorageMemberSource = env ? 'env' : retired ? 'retired' : ctx.unreadable.has(row.id) ? 'unreadable' : 'panel';
  const version = memberVersion(app, row);
  const testPending = !retired && status !== 'abandoned' && needsTest({ testedVersion: row.state.testedVersion, settingsVersion: version });
  const lastTest = storageStoredOf(storageStoredTestSchema, row.state.lastTest);
  const lastCheck = storageStoredOf(storageStoredCheckSchema, row.state.lastCheck);
  const lastSweep = storageStoredOf(storageStoredSweepSchema, row.state.lastSweep);
  const walk = storageStoredOf(storageStoredWalkSchema, row.state.walk);
  // A walk whose next run is delayed (a back-off, a wait for held keys) waits: nothing of it runs until then. Its lease
  // may still be held until its time-out; `running` stays the lease (what a resync is refused on), the card reads the wait.
  const waitingUntilMs = walk && !walk.done && typeof walk.waitUntil === 'number' && walk.waitUntil > ctx.nowMs ? walk.waitUntil : null;
  const verdict = storageStoredOf(storageStoredVerdictSchema, row.state.bucketVerdict);
  const breakerOpen = ctx.kv.breaker['state'] === 'open';
  const openedAt = Number(ctx.kv.breaker['openedAt'] ?? 0);
  const breakerCode = ctx.kv.breaker['code'] && /^[a-z][a-z0-9_]{0,47}$/.test(ctx.kv.breaker['code']) ? ctx.kv.breaker['code'] : null;
  const ms = (value: number | null) => (value === null ? null : new Date(value));
  const sync = isInSync(
    {
      status,
      onRev: row.state.onRev,
      syncedAt: ms(row.state.syncedAtMs),
      syncedFrom: row.state.syncedFrom,
      walkStartedAt: ms(row.state.walkStartedAtMs),
      dirtyAt: ms(row.state.dirtyAtMs),
      walkNeededAt: ms(row.state.walkNeededAtMs),
      testedVersion: row.state.testedVersion,
      settingsVersion: version,
    },
    ctx.primaryId,
    ctx.appliedRevs,
    ctx.kv.repairCount,
  );
  const markMissing = (lastTest?.steps.some((s) => !s.ok && s.code === 'mark_missing') ?? false) || breakerCode === 'mark_missing';
  let state: StorageState | null = null;
  if (source === 'unreadable') state = 'unreadable';
  else if (testPending) state = 'needsTest';
  else if (breakerOpen && !retired && status !== 'abandoned') state = 'unreachable';
  else if (status === 'emptying' && (ctx.pending?.held ?? 0) > 0) state = 'heldWait';
  else if (status === 'on' && row.id !== ctx.primaryId) {
    if (sync.inSync) state = 'synced';
    else if (row.state.walkNeededAtMs !== null || sync.reason === 'other_primary') state = 'walkNeeded';
    else if (ctx.kv.walkRunning || (walk?.mode === 'sync' && !walk.done)) state = 'copying';
    else if (row.state.dirtyAtMs !== null || ctx.kv.repairCount > 0) state = 'behind';
    else state = 'never';
  }
  // Every live process must load the settings that turned it on before readiness can be granted: until then the card
  // says so instead of copying, behind or never synced.
  const starting = (state === 'copying' || state === 'behind' || state === 'never') && !walkGrantsReadiness(row.state.onRev, ctx.appliedRevs);
  const pending = ctx.pending;
  return {
    id: row.id,
    kind,
    type,
    status,
    name: row.name,
    role: roleOf(row, type, ctx.primaryId),
    source,
    encrypt: row.encrypt,
    copies: storageCopies.name(row.copies),
    everOn: row.everOn,
    location: locationView(app, row, type),
    settings: settingsView(row.settings),
    pinned: row.settings['tls'] === 'pin' && typeof row.settings['certSha256'] === 'string',
    secrets: secretsView(app, row, type, source === 'unreadable'),
    locationFingerprint: typeof (row.fingerprints['location'] as { fp?: unknown } | undefined)?.fp === 'string' ? ((row.fingerprints['location'] as { fp: string }).fp) : null,
    state,
    starting,
    inSync: sync.inSync,
    needsTest: testPending,
    markMissing,
    walk: walk
      ? {
          mode: walk.mode,
          startedAt: wireTime(walk.startedAt),
          endedAt: walk.endedAt ? wireTime(walk.endedAt) : null,
          done: walk.done,
          running: ctx.kv.walkRunning,
          waitingUntil: waitingUntilMs === null ? null : wireTime(waitingUntilMs),
          scanned: walk.scanned,
          copied: walk.copied,
          skipped: walk.skipped,
          sourceMissing: walk.sourceMissing,
          failed: walk.failed,
          deleted: walk.deleted,
          held: walk.held,
          error: walk.error ?? null,
        }
      : null,
    walkNeeded:
      row.state.walkNeededAtMs === null
        ? null
        : { at: wireTime(row.state.walkNeededAtMs), reason: storageWalkReason.nameOrUndefined(row.state.walkReason ?? undefined) ?? 'unknown' },
    behindSince: row.state.dirtyAtMs === null ? null : wireTime(row.state.dirtyAtMs),
    syncedAt: row.state.syncedAtMs === null ? null : wireTime(row.state.syncedAtMs),
    lastTest: lastTest
      ? {
          at: wireTime(lastTest.at),
          ok: lastTest.ok,
          current: lastTest.settingsVersion === version,
          steps: lastTest.steps.map((s) => ({ step: s.step, ok: s.ok, ms: s.ms, ...(s.code ? { code: s.code } : {}) })),
          listMode: lastTest.listMode ?? null,
          rateCodes: lastTest.rateCodes ?? [],
          dedicated: lastTest.dedicated ?? null,
        }
      : null,
    lastCheck: lastCheck
      ? {
          at: wireTime(lastCheck.at),
          sampled: lastCheck.sampled,
          missing: lastCheck.missing,
          mismatched: lastCheck.mismatched,
          sourceMissing: lastCheck.sourceMissing,
          heldMissing: lastCheck.heldMissing,
          heldRestored: lastCheck.heldRestored,
        }
      : null,
    lastSweep: lastSweep ? { at: wireTime(lastSweep.at), ok: lastSweep.ok, skipped: lastSweep.skipped ?? null, tmpStuck: lastSweep.tmpStuck } : null,
    bucketVerdict: verdict ? { at: wireTime(verdict.at), verdict: verdict.verdict, hint: verdict.hint ?? null, buckets: verdict.buckets } : null,
    breaker: { state: breakerOpen ? 'open' : 'closed', since: breakerOpen && openedAt > 0 ? wireTime(openedAt) : null, code: breakerOpen ? breakerCode : null },
    failingSince: row.state.failingSinceMs === null ? null : wireTime(row.state.failingSinceMs),
    lastOkAt: row.state.lastOkAtMs === null ? null : wireTime(row.state.lastOkAtMs),
    notices: storageNoticesOf(row.state.notice).map((n) => ({ code: n.code, at: wireTime(n.at), count: n.count ?? null })),
    counters: countersOf(ctx.kv.days),
    repairCount: ctx.kv.repairCount,
    repairOver: ctx.kv.repairOver,
    pendingDeletes: pending ? { count: pending.open, capped: pending.capped, oldestAt: ctx.oldestMs === null ? null : wireTime(ctx.oldestMs), held: pending.held } : null,
    remove: removeBlocks(row, { primaryId: ctx.primaryId, nowMs: ctx.nowMs, version, held: ctx.held }),
    backups: backupsApply(row, ctx.primaryId) && status !== 'removed' ? backupView(row.backup, ctx.kv.backupAttempt, ctx.nowMs) : null,
    version: memberBaseVersion(row),
    updatedAt: wireTime(row.updatedAtMs),
    updatedBy: row.updatedBy,
  };
}

// ─── Valkey reads ─────────────────────────────────────────────────────────

/** Adds one member's reads to a pipeline (breaker, repair set and flag, walk lease, seven counter days, the last backup copy attempt). */
function memberCommands(app: FastifyInstance, pipeline: ReturnType<FastifyInstance['redis']['pipeline']>, id: number, days: readonly string[]): number {
  pipeline.hgetall(app.keys.storageBreaker(id));
  pipeline.scard(app.keys.storageRepair(id));
  pipeline.exists(app.keys.storageRepairOverflow(id));
  pipeline.exists(app.keys.storageWalkLease(id));
  for (const day of days) pipeline.hgetall(app.keys.storageCounters(id, day));
  pipeline.hgetall(app.keys.storageBackupAttempt(id));
  return 5 + days.length;
}

function memberKvOf(replies: readonly unknown[], offset: number, days: number): StorageMemberKv {
  return {
    breaker: (replies[offset] as Record<string, string> | null) ?? {},
    repairCount: Number(replies[offset + 1] ?? 0),
    repairOver: Number(replies[offset + 2] ?? 0) > 0,
    walkRunning: Number(replies[offset + 3] ?? 0) > 0,
    days: Array.from({ length: days }, (_, i) => (replies[offset + 4 + i] as Record<string, string> | null) ?? {}),
    backupAttempt: backupAttemptOf(replies[offset + 4 + days] as Record<string, string> | null),
  };
}

/** The last backup copy attempt of each member (the backups card); a failed read leaves them unknown (null). */
export async function readBackupAttempts(app: FastifyInstance, ids: readonly number[]): Promise<Map<number, StorageBackupAttempt | null>> {
  const out = new Map<number, StorageBackupAttempt | null>();
  if (ids.length === 0) return out;
  const pipeline = app.redis.pipeline();
  for (const id of ids) pipeline.hgetall(app.keys.storageBackupAttempt(id));
  let replies: [Error | null, unknown][] = [];
  try {
    replies = (await pipeline.exec()) ?? [];
  } catch {
    replies = [];
  }
  ids.forEach((id, i) => out.set(id, replies[i]?.[0] === null ? backupAttemptOf(replies[i][1] as Record<string, string> | null) : null));
  return out;
}

/** One member's Valkey records (a write's answer); empty when Valkey cannot be read. */
export async function readMemberKv(app: FastifyInstance, id: number, nowMs: number): Promise<StorageMemberKv> {
  const days = counterDays(nowMs);
  const pipeline = app.redis.pipeline();
  memberCommands(app, pipeline, id, days);
  try {
    const replies = (await pipeline.exec()) ?? [];
    if (replies.some(([error]) => error !== null)) return EMPTY_KV;
    return memberKvOf(replies.map(([, value]) => value), 0, days.length);
  } catch {
    return EMPTY_KV;
  }
}

export interface PoolKv {
  members: Map<number, StorageMemberKv>;
  alert: Record<string, string>;
  recent: string[];
  applied: Record<string, string> | null;
  queue: { storage: QueueCounts; control: QueueCounts } | null;
  repairBytes: number | null;
  usedBytes: number | null;
  maxBytes: number | null;
}

export interface QueueCounts {
  waiting: number;
  active: number;
  delayed: number;
  failed: number;
}

/** Every Valkey read of the page, in one pipeline. A failed read leaves its part empty (the page still answers). */
export async function readPoolKv(app: FastifyInstance, ids: readonly number[], nowMs: number): Promise<PoolKv> {
  const days = counterDays(nowMs);
  const pipeline = app.redis.pipeline();
  const offsets = new Map<number, number>();
  let n = 0;
  for (const id of ids) {
    offsets.set(id, n);
    n += memberCommands(app, pipeline, id, days);
  }
  for (const id of ids) pipeline.call('MEMORY', 'USAGE', app.keys.storageRepair(id));
  const bull = queuePrefix(app.config.redis.keyPrefix);
  for (const queue of ['storage', 'storage-ctl']) {
    pipeline.llen(`${bull}:${queue}:wait`);
    pipeline.zcard(`${bull}:${queue}:prioritized`);
    pipeline.llen(`${bull}:${queue}:active`);
    pipeline.zcard(`${bull}:${queue}:delayed`);
    pipeline.zcard(`${bull}:${queue}:failed`);
  }
  pipeline.hgetall(app.keys.storageAlert());
  pipeline.lrange(app.keys.storageRecent(), 0, 19);
  pipeline.hgetall(app.keys.providersApplied());
  pipeline.info('memory');
  let replies: [Error | null, unknown][] = [];
  try {
    replies = (await pipeline.exec()) ?? [];
  } catch {
    replies = [];
  }
  const value = (i: number): unknown => (replies[i]?.[0] === null ? replies[i][1] : null);
  const members = new Map<number, StorageMemberKv>();
  for (const id of ids) {
    const offset = offsets.get(id)!;
    const failed = replies.slice(offset, offset + 5 + days.length).some((r) => r?.[0] !== null);
    members.set(id, failed || replies.length === 0 ? EMPTY_KV : memberKvOf(replies.map((r) => r[1]), offset, days.length));
  }
  let at = n;
  let repairBytes: number | null = 0;
  for (let i = 0; i < ids.length; i += 1) {
    const reply = replies[at + i];
    if (reply?.[0] !== null) repairBytes = null;
    else if (repairBytes !== null) repairBytes += Number(reply[1] ?? 0) || 0;
  }
  at += ids.length;
  const counts = (base: number): QueueCounts | null => {
    const nums = [0, 1, 2, 3, 4].map((k) => value(base + k));
    if (nums.some((v) => v === null)) return null;
    const [wait, prioritized, active, delayed, failed] = nums.map((v) => Number(v));
    return { waiting: wait! + prioritized!, active: active!, delayed: delayed!, failed: failed! };
  };
  const storage = counts(at);
  const control = counts(at + 5);
  at += 10;
  const alert = (value(at) as Record<string, string> | null) ?? {};
  const recent = (value(at + 1) as string[] | null) ?? [];
  const applied = value(at + 2) as Record<string, string> | null;
  const info = value(at + 3);
  const infoText = typeof info === 'string' ? info : '';
  const figure = (name: string) => {
    const match = new RegExp(`^${name}:(\\d+)`, 'm').exec(infoText);
    return match ? Number(match[1]) : null;
  };
  return {
    members,
    alert,
    recent,
    applied,
    queue: storage && control ? { storage, control } : null,
    repairBytes,
    usedBytes: figure('used_memory'),
    maxBytes: figure('maxmemory'),
  };
}

/** A process's report in `prov:applied`, fresh within 3 minutes: its pool rev and the members it could not open. */
export interface AppliedStorage {
  process: 'api' | 'worker';
  name: string;
  rev: number;
  atMs: number;
  unreadable: number[];
}

const APPLIED_FRESH_MS = 3 * 60_000;

export function appliedStorageOf(hash: Record<string, string> | null, nowMs: number): AppliedStorage[] {
  const out: AppliedStorage[] = [];
  for (const [field, raw] of Object.entries(hash ?? {})) {
    const [process, ...rest] = field.split(':');
    if (process !== 'api' && process !== 'worker') continue;
    try {
      const parsed = JSON.parse(raw) as { atMs?: unknown; storage?: unknown };
      const atMs = typeof parsed.atMs === 'number' ? parsed.atMs : 0;
      if (nowMs - atMs > APPLIED_FRESH_MS) continue;
      const storage = storageAppliedSchema.safeParse(parsed.storage);
      if (!storage.success) continue;
      out.push({ process, name: rest.join(':'), rev: storage.data.rev, atMs, unreadable: storage.data.unreadable ?? [] });
    } catch {
      // A malformed report is skipped.
    }
  }
  return out.sort((a, b) => a.process.localeCompare(b.process) || a.name.localeCompare(b.name));
}

/** `st:alert` entries older than a day, by member (abandoned and retired members are never in it). */
export function alertMembers(oldest: ReadonlyMap<number, number>, members: readonly { id: number; name: string }[], nowMs: number): { id: number; name: string; since: string }[] {
  const names = new Map(members.map((m) => [m.id, m.name]));
  return [...oldest.entries()]
    .filter(([id, ms]) => names.has(id) && nowMs - ms > STORAGE_ALERT_MS.warn)
    .sort((a, b) => a[1] - b[1])
    .map(([id, ms]) => ({ id, name: names.get(id)!, since: wireTime(ms) }));
}
