import {
  StorageSettingsError,
  mergeMemberUpdate,
  memberAuditView,
  prepareMemberCreate,
  storageMemberCodesOf,
  type StorageMemberRecord,
} from '@app/config';
import {
  AdminStorageClashError,
  adminStorageCreateFacts,
  adminStorageInsert,
  adminStorageMember,
  adminStoragePending,
  adminStoragePoolView,
  adminStorageRemove,
  adminStorageSetBackups,
  adminStorageSetState,
  adminStorageUpdate,
  type AdminStorageMemberFacts,
  type AdminStorageMemberRow,
  type AdminStoragePoolRow,
} from '@app/db';
import {
  PROVIDER_WRITES_PER_HOUR,
  STORAGE_ABANDON_AFTER_MS,
  STORAGE_EMPTY_GRACE_MS,
  STORAGE_LIMITS,
  STORAGE_RESYNCS_PER_HOUR,
  STORAGE_TESTS_PER_HOUR,
  STORAGE_TEST_FRESH_MS,
  adminStorageCreateSchema,
  adminStorageMarkSchema,
  adminStorageParamsSchema,
  adminStoragePoolSchema,
  adminStorageBackupsSchema,
  adminStorageRemoveSchema,
  adminStorageResyncQueuedSchema,
  adminStorageResyncSchema,
  adminStorageStateSchema,
  adminStorageTestQueuedSchema,
  adminStorageTestSchema,
  adminStorageUpdateSchema,
  adminStorageWriteSchema,
  storageLocationSchemas,
  storageLockedFields,
  storageMemberStatus,
  storageNoticesOf,
  storageSettingsSchemas,
  storageStoredOf,
  storageStoredTestSchema,
  storageStoredVerdictSchema,
  wireTime,
  type AdminFieldCode,
  type AdminStorageMember,
  type SideEffects,
  type StorageStoredTest,
  type StorageType,
  type StoredStorageLocation,
} from '@app/shared';
import {
  StorageLocationError,
  StorageSemaphore,
  envMemberPlaces,
  forgetStorageMember,
  ftpPlacesNested,
  newStorageWalkId,
  parseStorageAlert,
  parseStorageRecent,
  s3EndpointOf,
  storageJobAttempts,
  storageJobIds,
  storageMemberPlaces,
  type StorageMarkData,
  type StorageTestData,
  type StorageWalkData,
} from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { z } from 'zod';
import { actorOf, adminWrite } from '../admin/audit.js';
import { afterCommit } from '../admin/effects.js';
import { takeAdminLimit } from '../admin/limits.js';
import { adminConflict, adminForbidden, fieldInvalid } from '../admin/problems.js';
import { HttpProblem } from '../lib/problem.js';
import {
  EMPTY_KV,
  alertMembers,
  appliedStorageOf,
  heldCheckCurrent,
  heldCheckedAtOf,
  hostAllowed,
  isEnvMember,
  isRetired,
  memberBaseVersion,
  memberRecordOf,
  memberVersion,
  memberView,
  readMemberKv,
  readPoolKv,
} from '../services/storagePool.js';

/**
 * The storage pool in the admin panel (the owner only: `config.providers`,
 * the owner role and the second factor while one is required; every answer
 * `no-store`):
 *
 *   GET  /v1/admin/storage                          the pool: members, worker state, pending deletes, Valkey figures
 *   POST /v1/admin/storage/members                  a new member (off), secrets sealed
 *   PUT  /v1/admin/storage/members/{id}             name, settings, secrets typed again (any change: "Needs a Test")
 *   POST /v1/admin/storage/members/{id}/test        202: the worker runs the Test
 *   PUT  /v1/admin/storage/members/{id}/state       on (typed name, a fresh passing Test) or off
 *   PUT  /v1/admin/storage/members/{id}/backups     the database backup copies on (a store that is on, a fresh passing Test) or off
 *   POST /v1/admin/storage/members/{id}/resync      202: a sync walk
 *   POST /v1/admin/storage/members/{id}/remove      empty and remove, abandon, the old place wiped, the same store, never on
 *   POST /v1/admin/storage/members/{id}/mark        a new identity mark (only after a Test found it missing)
 *
 * Secrets are write-only: sealed per field under PROVIDER_KEYS, shown as
 * fingerprints (the S3 access key id plain, every other secret and the
 * location keyed). No answer, log line or audit row carries a secret, a
 * pinned certificate's fingerprint, or (in an audit row) a location value.
 * Every write is one transaction with its audit row; the jobs it asks for
 * (a Test, a walk, a mark) are added after the commit. Writes that change
 * the pool move `storage_pool.rev` and announce the configuration, so every
 * process (the worker's view included) loads it again.
 */

type Params = z.infer<typeof adminStorageParamsSchema>;

const ONE_MEMBER: readonly string[] = ['baseVersion', 'name', 'settings', 'secrets'];

/** The first zod issue's pointer under a prefix. */
function pointerOf(prefix: string, error: z.ZodError): string {
  const path = error.issues[0]?.path.map(String).join('/') ?? '';
  return `${prefix}${path ? `/${path}` : ''}`;
}

function settingsError(error: unknown): never {
  if (error instanceof StorageSettingsError) throw fieldInvalid(error.pointer, error.code, 'A field is not valid.');
  if (error instanceof StorageLocationError) throw fieldInvalid(error.pointer, error.code, 'The location is not allowed.');
  if (error instanceof AdminStorageClashError) {
    throw error.clash === 'name' ? fieldInvalid('/name', 'name_taken', 'Another storage has this name.') : fieldInvalid('/location', 'location_taken', 'Another storage holds this place.');
  }
  throw error;
}

/**
 * D5: a member that holds one of the deployment store's places (under either of its endpoints), or whose mark the
 * deployment store's start, daily check or Test found at its place, is neither turned on nor emptied (an empty walk
 * there would delete the deployment's own photos); while the mark there is a foreign deployment's, or one no member
 * carries, no member is. The worker clears the notice once a listing of the place is clean again.
 */
function primaryPlaceGuard(app: FastifyInstance, facts: AdminStorageMemberFacts): void {
  const envPlaces = new Set(app.config.storage ? envMemberPlaces(app.config.storage).map((p) => p.hash) : []);
  if (facts.places.some((place) => envPlaces.has(place)) || facts.primaryConflict) {
    throw adminConflict('primary_place', 'This store holds a place of the deployment store, or the deployment store\'s place holds another mark.');
  }
}

/**
 * What turning a member on needs, and turning its database backups on again: a passing Test of its current keys and
 * settings, at most 30 minutes old, and no versioning or object lock found on its buckets. Refused at `pointer`.
 */
function readinessGuard(app: FastifyInstance, row: AdminStorageMemberRow, nowMs: number, pointer: string): StorageStoredTest {
  const version = memberVersion(app, row);
  const test = storageStoredOf(storageStoredTestSchema, row.state.lastTest);
  if (!test?.ok || test.settingsVersion !== version || row.state.testedVersion !== version || nowMs - test.at > STORAGE_TEST_FRESH_MS) {
    throw fieldInvalid(pointer, 'test_required', 'Test the store first (a passing Test of its current keys and settings, at most 30 minutes old).');
  }
  const verdict = storageStoredOf(storageStoredVerdictSchema, row.state.bucketVerdict);
  if (verdict && verdict.verdict !== 'off') throw fieldInvalid(pointer, verdict.verdict, 'The store keeps versions or locks objects.');
  return test;
}

function notFound(): HttpProblem {
  return new HttpProblem('not_found', { detail: 'No such storage.' });
}

function memberId(params: Params): number {
  return Number(params.id);
}

/** Where a type's host is typed (the field a refused address is reported at). */
function hostPointer(type: StorageType): string {
  switch (type) {
    case 'ftp':
      return '/location/host';
    case 'r2':
      return '/location/accountId';
    default:
      return '/location/endpoint';
  }
}

/** The host of a new member's location (for the outbound rule), from its parsed location. */
function hostOf(type: StorageType, location: Record<string, unknown>): string {
  if (type === 'ftp') return typeof location['host'] === 'string' ? location['host'] : '';
  return new URL(s3EndpointOf(type, location as unknown as StoredStorageLocation<Exclude<StorageType, 'ftp'>>).endpoint).hostname;
}

/** A write's answer: the member as it is now (its pending deletes are read by the page). */
async function writeAnswer(app: FastifyInstance, row: AdminStorageMemberRow, pool: AdminStoragePoolRow, sideEffects: SideEffects): Promise<z.infer<typeof adminStorageWriteSchema>> {
  const nowMs = Date.now();
  const kv = await readMemberKv(app, row.id, nowMs);
  let appliedHash: Record<string, string> | null;
  try {
    appliedHash = await app.redis.hgetall(app.keys.providersApplied());
  } catch {
    appliedHash = null;
  }
  const applied = appliedStorageOf(appliedHash, nowMs);
  const member: AdminStorageMember = memberView(row, {
    app,
    primaryId: pool.primaryId,
    nowMs,
    kv,
    appliedRevs: applied.map((a) => a.rev),
    unreadable: new Set(applied.filter((a) => a.process === 'worker').flatMap((a) => a.unreadable)),
    pending: null,
    oldestMs: null,
    held: { checkedAtMs: null, missing: false },
  });
  return { member, sideEffects };
}

function bumped(row: AdminStorageMemberRow, write: { rev: number; updatedAtMs: number }, pool: AdminStoragePoolRow, change: Partial<AdminStorageMemberRow>): { row: AdminStorageMemberRow; pool: AdminStoragePoolRow } {
  return { row: { ...row, ...change, secrets: null, updatedAtMs: write.updatedAtMs }, pool: { ...pool, rev: write.rev } };
}

export const adminStorageRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];
  const guard = [app.requirePermission('config.providers'), app.requireOwner, app.requireMfa];

  const announce = async (request: FastifyRequest, what: string) => {
    if (!(await app.cfg.announce())) request.log.warn({ what }, 'storage: saved; the announcement to the other processes is retried in the background');
  };

  // ─── The page ───────────────────────────────────────────────────────────

  app.get(
    '/v1/admin/storage',
    {
      preHandler: guard,
      // The members with their worker state; the open delete targets per member.
      config: { pgBudget: 2 },
      schema: { tags, summary: 'The storage pool: every store, its sync state and its pending deletes (the owner only)', response: { 200: adminStoragePoolSchema } },
    },
    async (_request, reply) => {
      reply.header('cache-control', 'no-store');
      const nowMs = Date.now();
      const pool = await adminStoragePoolView(app.pg);
      const pending = new Map((await adminStoragePending(app.pg)).map((p) => [p.memberId, p]));
      const kv = await readPoolKv(app, pool.members.map((m) => m.id), nowMs);
      const alert = parseStorageAlert(kv.alert);
      const applied = appliedStorageOf(kv.applied, nowMs);
      const unreadable = new Set(applied.filter((a) => a.process === 'worker').flatMap((a) => a.unreadable));
      const primary = pool.members.find((m) => m.id === pool.primaryId);
      const held = {
        checkedAtMs: heldCheckedAtOf(primary?.state.lastCheck),
        missing: pool.members.some((m) => storageNoticesOf(m.state.notice).some((n) => n.code === 'held_missing')),
      };
      const members = pool.members
        .map((row) =>
          memberView(row, {
            app,
            primaryId: pool.primaryId,
            nowMs,
            kv: kv.members.get(row.id) ?? EMPTY_KV,
            appliedRevs: applied.map((a) => a.rev),
            unreadable,
            pending: pending.get(row.id) ?? { memberId: row.id, open: 0, capped: false, held: 0 },
            oldestMs: alert.oldest.get(row.id) ?? alert.apart.get(row.id) ?? null,
            held,
          }),
        )
        .sort((a, b) => (a.id === pool.primaryId ? -1 : b.id === pool.primaryId ? 1 : a.id - b.id));
      const escalating = members.filter((m) => m.role !== 'abandoned' && m.role !== 'retired');
      return {
        primaryId: pool.primaryId,
        rev: pool.rev,
        members,
        applied: applied.map((a) => ({ process: a.process, name: a.name, rev: a.rev, at: wireTime(a.atMs) })),
        appliedKnown: kv.applied !== null,
        queue: kv.queue,
        flags: {
          insecure: app.storagePool.flags.allowInsecure,
          privateAllow: app.storagePool.flags.privateAllow.length,
          mfaOff: !app.adminAuth.totpRequired,
          backupKeepDays: app.config.storagePool.backupKeepDays,
        },
        alert: alertMembers(alert.oldest, escalating, nowMs),
        heldCheck: { at: held.checkedAtMs === null ? null : wireTime(held.checkedAtMs), missing: held.missing },
        memory: { repairBytes: kv.repairBytes, usedBytes: kv.usedBytes, maxBytes: kv.maxBytes },
        photoEstimate: Math.max(0, Math.round(pool.photoEstimate)),
        recent: parseStorageRecent(kv.recent, nowMs).map((r) => ({ at: wireTime(r.at), action: r.action, memberName: r.memberName })),
      };
    },
  );

  // ─── Create ─────────────────────────────────────────────────────────────

  app.post(
    '/v1/admin/storage/members',
    {
      preHandler: guard,
      // The pool row locked with the facts; the member, its state and places; the audit row.
      config: { pgBudget: 3 },
      schema: { tags, summary: 'Add a store (off): its location, settings and keys (write-only)', body: adminStorageCreateSchema, response: { 201: adminStorageWriteSchema } },
    },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const sealer = app.providers.sealer;
      if (!sealer) throw adminForbidden('read_only', 'PROVIDER_KEYS is not set on this deployment: stores cannot be added.');
      const body = request.body;
      const type = body.type;
      const location = storageLocationSchemas[type].safeParse(body.location);
      if (!location.success) throw fieldInvalid(pointerOf('/location', location.error), 'invalid', 'A location field is not valid.');
      const settings = storageSettingsSchemas[type].safeParse(body.settings ?? {});
      if (!settings.success) throw fieldInvalid(pointerOf('/settings', settings.error), 'invalid', 'A setting is not valid.');
      const allowInsecure = app.storagePool.flags.allowInsecure;
      if (type === 'ftp' && (settings.data as { protocol?: string }).protocol === 'ftp' && !allowInsecure) {
        throw fieldInvalid('/settings/protocol', 'insecure_transport', 'Plain FTP is not allowed on this deployment.');
      }
      let places;
      try {
        places = storageMemberPlaces(type, location.data, { allowInsecure });
        if (!hostAllowed(hostOf(type, location.data), app.storagePool.flags.privateAllow)) {
          throw fieldInvalid(hostPointer(type), 'endpoint_refused', 'The server never connects to this address.');
        }
      } catch (error) {
        if (error instanceof HttpProblem) throw error;
        if (error instanceof TypeError) throw fieldInvalid(hostPointer(type), 'endpoint_refused', 'Not a host the server connects to.');
        settingsError(error);
      }
      // The deployment store's own buckets (under both of its endpoints) are never a member's.
      const envPlaces = new Set(app.config.storage ? envMemberPlaces(app.config.storage).map((p) => p.hash) : []);
      if (places.some((p) => envPlaces.has(p.hash))) throw fieldInvalid('/location', 'location_taken', 'The deployment store holds this place.');
      const name = body.name.trim();
      await takeAdminLimit(app, request, 'provider_write', PROVIDER_WRITES_PER_HOUR);
      const created = await adminWrite(app, request, async (tx, trail) => {
        const facts = await adminStorageCreateFacts(tx, { name, placeHashes: places.map((p) => p.hash) });
        if (facts.members >= STORAGE_LIMITS.maxMembers) throw fieldInvalid('', 'pool_full', 'The pool holds its most stores.');
        if (facts.nameTaken) throw fieldInvalid('/name', 'name_taken', 'Another storage has this name.');
        if (facts.taken.length > 0) {
          const code: AdminFieldCode = facts.taken.some((t) => t.status === storageMemberStatus.code('abandoned')) ? 'location_abandoned' : 'location_taken';
          throw fieldInvalid('/location', code, 'Another storage holds this place.');
        }
        if (type === 'ftp' && facts.ftpCanons.some((canon) => ftpPlacesNested(canon, places[0]!.place))) {
          throw fieldInvalid('/location/folder', 'location_taken', 'Another storage uses a folder that holds this one, or one inside it.');
        }
        let prepared;
        try {
          prepared = prepareMemberCreate(facts.nextId, { type, name: body.name, location: body.location, settings: body.settings ?? {}, secrets: body.secrets }, sealer, {
            canon: type === 'ftp' ? places[0]!.place : undefined,
          });
        } catch (error) {
          settingsError(error);
        }
        const codes = storageMemberCodesOf({ type, status: 'off', copies: prepared.copies });
        const adminId = actorOf(request).adminId;
        let write;
        try {
          write = await adminStorageInsert(tx, {
            id: facts.nextId,
            kind: codes.kind,
            preset: codes.preset,
            copies: codes.copies,
            name: prepared.name,
            location: prepared.location,
            encrypt: prepared.encrypt,
            settings: prepared.settings,
            fingerprints: prepared.fingerprints as unknown as Record<string, unknown>,
            secrets: prepared.secrets,
            dataKey: prepared.dataKey,
            places: places.map((p) => ({ hash: p.hash, role: p.role === 'private' ? 1 : p.role === 'media' ? 2 : 3 })),
            adminId,
          });
        } catch (error) {
          settingsError(error);
        }
        trail.record({ action: 'storage.member_create', target: 'storage', targetId: facts.nextId, detail: { ...prepared.audit } });
        const row: AdminStorageMemberRow = {
          id: facts.nextId,
          kind: codes.kind,
          preset: codes.preset,
          status: codes.status,
          everOn: false,
          name: prepared.name,
          location: prepared.location,
          encrypt: prepared.encrypt,
          copies: codes.copies,
          settings: prepared.settings,
          fingerprints: prepared.fingerprints as unknown as Record<string, unknown>,
          secrets: null,
          hasSecrets: true,
          hasDataKey: prepared.dataKey !== null,
          copiesUntilMs: null,
          updatedAtMs: write.updatedAtMs,
          updatedBy: null,
          backup: { on: false, copies: 0, newest: null, doneRuns: [] },
          state: {
            hasMark: false,
            markSeenVersion: null,
            testedVersion: null,
            onRev: null,
            syncedAtMs: null,
            syncedFrom: null,
            walkStartedAtMs: null,
            dirtyAtMs: null,
            dirtyReason: null,
            walkNeededAtMs: null,
            walkReason: null,
            failingSinceMs: null,
            lastOkAtMs: null,
            okSettingsVersion: null,
            bucketVerdict: null,
            walk: null,
            lastTest: null,
            lastCheck: null,
            lastSweep: null,
            notice: null,
          },
        };
        return { row, pool: { primaryId: facts.primaryId, rev: write.rev } };
      });
      await announce(request, 'create');
      const sideEffects = await afterCommit(request, 'storage recent', () => app.storagePool.recent({ action: 'create', memberName: created.row.name }), { memberId: created.row.id });
      request.log.info({ memberId: created.row.id, type }, 'storage: a store was added');
      return reply.code(201).send(await writeAnswer(app, created.row, created.pool, sideEffects));
    },
  );

  // ─── Update ─────────────────────────────────────────────────────────────

  app.put(
    '/v1/admin/storage/members/:id',
    {
      preHandler: guard,
      // The member locked (its sealed fields kept unless typed again); the save; the audit row.
      config: { pgBudget: 3 },
      schema: { tags, summary: 'Save a store\'s name, settings and keys typed again (any change of settings or keys needs a new Test)', params: adminStorageParamsSchema, body: adminStorageUpdateSchema, response: { 200: adminStorageWriteSchema } },
    },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const sealer = app.providers.sealer;
      if (!sealer) throw adminForbidden('read_only', 'PROVIDER_KEYS is not set on this deployment: stores cannot be saved.');
      const id = memberId(request.params);
      const body = request.body;
      for (const key of Object.keys(body)) {
        if (ONE_MEMBER.includes(key)) continue;
        if ((storageLockedFields as readonly string[]).includes(key)) throw fieldInvalid(`/${key}`, 'location_locked', 'The location is fixed when a store is added.');
        throw fieldInvalid(`/${key}`, 'invalid', 'Not a field of a store.');
      }
      const ticket = await takeAdminLimit(app, request, 'provider_write', PROVIDER_WRITES_PER_HOUR);
      const outcome = await adminWrite(app, request, async (tx, trail) => {
        const facts = await adminStorageMember(tx, id, { lock: true, withSecrets: true });
        if (!facts) throw notFound();
        const row = facts.member;
        if (memberBaseVersion(row) !== body.baseVersion) throw adminConflict('storage_changed', 'The store changed meanwhile; load it again.');
        if (row.id === facts.pool.primaryId || isEnvMember(row) || isRetired(row)) throw fieldInvalid('', 'invalid', 'This store is not edited in the panel.');
        const record: StorageMemberRecord = memberRecordOf(row);
        let settings = body.settings;
        if (settings && record.type === 'ftp') {
          const pasted = settings['certSha256'];
          if (settings['tls'] === 'pin' && (pasted === undefined || pasted === null || pasted === '')) {
            // A pinned certificate is kept until a new fingerprint is pasted (it is never sent to the panel).
            const kept = row.settings['tls'] === 'pin' && typeof row.settings['certSha256'] === 'string' ? row.settings['certSha256'] : null;
            settings = { ...settings, certSha256: kept };
          } else if (settings['tls'] !== 'pin') {
            settings = { ...settings, certSha256: null };
          }
        }
        let merged;
        try {
          merged = mergeMemberUpdate(record, { name: body.name, settings, secrets: body.secrets }, sealer);
        } catch (error) {
          settingsError(error);
        }
        if (record.type === 'ftp' && (merged.settings as { protocol?: string }).protocol === 'ftp' && !app.storagePool.flags.allowInsecure) {
          throw fieldInvalid('/settings/protocol', 'insecure_transport', 'Plain FTP is not allowed on this deployment.');
        }
        if (merged.changed.length === 0) {
          trail.unchanged();
          return { changed: [] as string[], needsTest: false, ...bumped(row, { rev: facts.pool.rev, updatedAtMs: row.updatedAtMs }, facts.pool, {}) };
        }
        let write;
        try {
          write = await adminStorageUpdate(tx, {
            id,
            name: merged.name,
            settings: merged.settings,
            secrets: merged.secrets,
            fingerprints: merged.fingerprints as unknown as Record<string, unknown>,
            adminId: actorOf(request).adminId,
            needsTest: merged.needsTest,
          });
        } catch (error) {
          settingsError(error);
        }
        trail.record({
          action: 'storage.member_update',
          target: 'storage',
          targetId: id,
          detail: { name: merged.name, changed: merged.changed, needsTest: merged.needsTest, before: merged.before, after: merged.after },
        });
        return {
          changed: merged.changed,
          needsTest: merged.needsTest,
          ...bumped(row, write, facts.pool, {
            name: merged.name,
            settings: merged.settings,
            fingerprints: merged.fingerprints as unknown as Record<string, unknown>,
            ...(merged.needsTest ? { state: { ...row.state, failingSinceMs: null } } : {}),
          }),
        };
      });
      let sideEffects: SideEffects = 'done';
      if (outcome.changed.length === 0) {
        await ticket.refund();
      } else {
        await announce(request, 'update');
        const keys = outcome.changed.some((field) => field.startsWith('secrets.'));
        const settingsChanged = outcome.changed.some((field) => field.startsWith('settings.'));
        if (keys || settingsChanged) {
          sideEffects = await afterCommit(request, 'storage recent', () => app.storagePool.recent({ action: keys ? 'keys' : 'settings', memberName: outcome.row.name }), { memberId: id });
        }
        request.log.info({ memberId: id, changed: outcome.changed, needsTest: outcome.needsTest }, 'storage: a store was saved');
      }
      return writeAnswer(app, outcome.row, outcome.pool, sideEffects);
    },
  );

  // ─── Test ───────────────────────────────────────────────────────────────

  app.post(
    '/v1/admin/storage/members/:id/test',
    {
      preHandler: guard,
      // The audit row (the member is the configuration snapshot's).
      config: { pgBudget: 1 },
      schema: { tags, summary: 'Test a store\'s connection (the worker runs it; the page polls until its last Test moves)', params: adminStorageParamsSchema, body: adminStorageTestSchema, response: { 202: adminStorageTestQueuedSchema } },
    },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const id = memberId(request.params);
      const pool = app.storagePool.current();
      if (!pool) throw new HttpProblem('service_unavailable', { detail: 'The configuration is not loaded yet.', headers: { 'retry-after': '5' } });
      const member = pool.byId.get(id);
      if (!member) throw notFound();
      if (member.retired) throw fieldInvalid('', 'invalid', 'An old deployment store has no keys to test.');
      await takeAdminLimit(app, request, 'storage_test', STORAGE_TESTS_PER_HOUR);
      const nowMs = Date.now();
      await adminWrite(app, request, async (_tx, trail) => {
        trail.record({ action: 'storage.test', target: 'storage', targetId: id, detail: { name: member.name } });
      });
      const data: StorageTestData = { memberId: id, requestedAtMs: nowMs };
      const sideEffects = await afterCommit(request, 'storage test', () => app.jobs.add('storage-ctl', 'test', storageJobIds.test(id, nowMs), data, storageJobAttempts.test), { memberId: id });
      return reply.code(202).send({ memberId: id, queuedAt: wireTime(nowMs), sideEffects });
    },
  );

  // ─── On and off ─────────────────────────────────────────────────────────

  app.put(
    '/v1/admin/storage/members/:id/state',
    {
      preHandler: guard,
      // The member locked; the member, its state and the pool's rev; the audit row.
      config: { pgBudget: 3 },
      schema: { tags, summary: 'Turn a store on (typed name, a passing Test of its current keys and settings) or off', params: adminStorageParamsSchema, body: adminStorageStateSchema, response: { 200: adminStorageWriteSchema } },
    },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const id = memberId(request.params);
      const body = request.body;
      const ticket = await takeAdminLimit(app, request, 'provider_write', PROVIDER_WRITES_PER_HOUR);
      const nowMs = Date.now();
      const outcome = await adminWrite(app, request, async (tx, trail) => {
        const facts = await adminStorageMember(tx, id, { lock: true });
        if (!facts) throw notFound();
        const row = facts.member;
        if (memberBaseVersion(row) !== body.baseVersion) throw adminConflict('storage_changed', 'The store changed meanwhile; load it again.');
        if (row.id === facts.pool.primaryId || isEnvMember(row)) throw adminConflict('primary_locked', 'The deployment store is the primary: it is never turned off.');
        if (isRetired(row)) throw fieldInvalid('', 'invalid', 'An old deployment store is never turned on.');
        const status = storageMemberStatus.name(row.status);
        if (status === (body.enabled ? 'on' : 'off')) {
          trail.unchanged();
          return { changed: false, ...bumped(row, { rev: facts.pool.rev, updatedAtMs: row.updatedAtMs }, facts.pool, {}) };
        }
        if (status !== (body.enabled ? 'off' : 'on')) throw fieldInvalid('/enabled', 'invalid', 'A store being emptied or given up is not turned on or off.');
        if (body.enabled) primaryPlaceGuard(app, facts);
        if (body.enabled) {
          if (body.confirmName !== row.name) throw fieldInvalid('/confirmName', 'confirm_mismatch', 'Type the store\'s name.');
          const test = readinessGuard(app, row, nowMs, '/enabled');
          if (test.dedicated === false && body.notDedicatedAck !== true) throw fieldInvalid('/notDedicatedAck', 'not_dedicated', 'The bucket also holds other files.');
        }
        const write = await adminStorageSetState(tx, { id, on: body.enabled, adminId: actorOf(request).adminId });
        trail.record({
          action: body.enabled ? 'storage.member_on' : 'storage.member_off',
          target: 'storage',
          targetId: id,
          detail: { name: row.name, rev: write.rev, ...(body.enabled && body.notDedicatedAck ? { notDedicatedAck: true } : {}) },
        });
        const on = body.enabled;
        return {
          changed: true,
          ...bumped(row, write, facts.pool, {
            status: storageMemberStatus.code(on ? 'on' : 'off'),
            everOn: row.everOn || on,
            copiesUntilMs: on ? null : nowMs + 120_000,
            state: { ...row.state, onRev: on ? write.rev : null, syncedAtMs: null, syncedFrom: null, walkStartedAtMs: null },
          }),
        };
      });
      let sideEffects: SideEffects = 'done';
      if (!outcome.changed) {
        await ticket.refund();
      } else {
        await announce(request, body.enabled ? 'on' : 'off');
        if (!body.enabled) {
          // Its repair set goes (a turn-on starts with a full sync walk, which finds every missing copy itself).
          sideEffects = await afterCommit(request, 'storage off', () => forgetStorageMember(app.redis, app.keys, id, 'off'), { memberId: id });
        }
        if (body.enabled) {
          const walkId = newStorageWalkId(nowMs);
          // The turn-on's rev: a worker that runs the walk before it has loaded that rev reads the pool again, never stops on its old view.
          const data: StorageWalkData = { memberId: id, walkId, mode: 'sync', reason: 'turn_on', run: 0, rev: outcome.pool.rev };
          sideEffects = await afterCommit(
            request,
            'storage turn on',
            async () => {
              await app.jobs.add('storage', 'walk', storageJobIds.walk(id, walkId), data, storageJobAttempts.walk);
              await app.storagePool.recent({ action: 'on', memberName: outcome.row.name }, nowMs);
            },
            { memberId: id },
          );
        }
        request.log.info({ memberId: id, on: body.enabled }, 'storage: a store was turned on or off');
      }
      return writeAnswer(app, outcome.row, outcome.pool, sideEffects);
    },
  );

  // ─── Database backup copies ─────────────────────────────────────────────

  app.put(
    '/v1/admin/storage/members/:id/backups',
    {
      preHandler: guard,
      // The member locked; the switch and the pool's rev; the audit row.
      config: { pgBudget: 3 },
      schema: {
        tags,
        summary: 'Copy the nightly database backups to a store (it is on, with a passing Test of its current keys and settings) or stop; copies made stay until they age out',
        params: adminStorageParamsSchema,
        body: adminStorageBackupsSchema,
        response: { 200: adminStorageWriteSchema },
      },
    },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const id = memberId(request.params);
      const body = request.body;
      const ticket = await takeAdminLimit(app, request, 'provider_write', PROVIDER_WRITES_PER_HOUR);
      const nowMs = Date.now();
      const outcome = await adminWrite(app, request, async (tx, trail) => {
        const facts = await adminStorageMember(tx, id, { lock: true });
        if (!facts) throw notFound();
        const row = facts.member;
        if (memberBaseVersion(row) !== body.baseVersion) throw adminConflict('storage_changed', 'The store changed meanwhile; load it again.');
        if (row.id === facts.pool.primaryId || isEnvMember(row)) throw adminConflict('primary_locked', 'The database backups are kept on the deployment\'s own volume, not copied to the deployment store.');
        if (isRetired(row)) throw fieldInvalid('', 'invalid', 'An old deployment store takes no copies.');
        if (row.backup.on === body.on) {
          trail.unchanged();
          return { changed: false, ...bumped(row, { rev: facts.pool.rev, updatedAtMs: row.updatedAtMs }, facts.pool, {}) };
        }
        if (body.on) {
          if (storageMemberStatus.name(row.status) !== 'on') throw fieldInvalid('/on', 'invalid', 'Turn the store on first.');
          primaryPlaceGuard(app, facts);
          readinessGuard(app, row, nowMs, '/on');
        }
        const write = await adminStorageSetBackups(tx, { id, on: body.on, adminId: actorOf(request).adminId });
        trail.record({ action: 'storage.member_backups', target: 'storage', targetId: id, detail: { name: row.name, on: body.on } });
        return { changed: true, ...bumped(row, write, facts.pool, { backup: { ...row.backup, on: body.on } }) };
      });
      let sideEffects: SideEffects = 'done';
      if (!outcome.changed) {
        await ticket.refund();
      } else {
        await announce(request, body.on ? 'backups on' : 'backups off');
        // Unmarked: its last attempt goes (a store that is not marked shows no backup state).
        if (!body.on) sideEffects = await afterCommit(request, 'storage backups off', () => app.redis.del(app.keys.storageBackupAttempt(id)), { memberId: id });
        request.log.info({ memberId: id, on: body.on }, 'storage: the database backup copies were turned on or off');
      }
      return writeAnswer(app, outcome.row, outcome.pool, sideEffects);
    },
  );

  // ─── Resync ─────────────────────────────────────────────────────────────

  app.post(
    '/v1/admin/storage/members/:id/resync',
    {
      preHandler: guard,
      // The member; the audit row.
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Start a sync walk of a store that is on', params: adminStorageParamsSchema, body: adminStorageResyncSchema, response: { 202: adminStorageResyncQueuedSchema } },
    },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const id = memberId(request.params);
      let running: number;
      try {
        running = await app.redis.exists(app.keys.storageWalkLease(id));
      } catch (error) {
        throw new HttpProblem('service_unavailable', { detail: 'Try again in a moment.', headers: { 'retry-after': '5' }, cause: error });
      }
      if (running > 0) throw adminConflict('walk_running', 'A walk of this store is running.');
      await takeAdminLimit(app, request, 'storage_resync', STORAGE_RESYNCS_PER_HOUR);
      const nowMs = Date.now();
      const walkId = newStorageWalkId(nowMs);
      const rev = await adminWrite(app, request, async (tx, trail) => {
        const facts = await adminStorageMember(tx, id);
        if (!facts) throw notFound();
        const row = facts.member;
        if (request.body.baseVersion !== undefined && memberBaseVersion(row) !== request.body.baseVersion) throw adminConflict('storage_changed', 'The store changed meanwhile; load it again.');
        if (row.id === facts.pool.primaryId || isEnvMember(row)) throw adminConflict('primary_locked', 'The primary is the source of every copy.');
        if (storageMemberStatus.name(row.status) !== 'on' || isRetired(row)) throw fieldInvalid('', 'invalid', 'Only a store that is on is synced.');
        if (memberVersion(app, row) !== row.state.testedVersion) throw fieldInvalid('', 'test_required', 'Test the store first.');
        trail.record({ action: 'storage.resync', target: 'storage', targetId: id, detail: { name: row.name, walkId } });
        return facts.pool.rev;
      });
      const data: StorageWalkData = { memberId: id, walkId, mode: 'sync', reason: 'resync', run: 0, rev };
      const sideEffects = await afterCommit(request, 'storage resync', () => app.jobs.add('storage', 'walk', storageJobIds.walk(id, walkId), data, storageJobAttempts.walk), { memberId: id });
      return reply.code(202).send({ memberId: id, walkId, sideEffects });
    },
  );

  // ─── Remove ─────────────────────────────────────────────────────────────

  app.post(
    '/v1/admin/storage/members/:id/remove',
    {
      preHandler: guard,
      // The member locked with what a remove decides on; the change; the audit row.
      config: { pgBudget: 3 },
      schema: { tags, summary: 'Empty and remove a store, abandon it, or confirm an old deployment store wiped or the same store', params: adminStorageParamsSchema, body: adminStorageRemoveSchema, response: { 200: adminStorageWriteSchema } },
    },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const id = memberId(request.params);
      const body = request.body;
      // A store never turned on goes without a walk: refused while a walk or a Test still works on it (lease, permits).
      if (body.mode === 'never_on') {
        let busy: boolean;
        try {
          const [lease, permits] = await Promise.all([app.redis.exists(app.keys.storageWalkLease(id)), new StorageSemaphore(app.redis, app.keys).inUse(id)]);
          busy = lease > 0 || permits > 0;
        } catch (error) {
          throw new HttpProblem('service_unavailable', { detail: 'Try again in a moment.', headers: { 'retry-after': '5' }, cause: error });
        }
        if (busy) throw adminConflict('walk_running', 'A walk or a Test of this store is running.');
      }
      const ticket = await takeAdminLimit(app, request, 'provider_write', PROVIDER_WRITES_PER_HOUR);
      const nowMs = Date.now();
      const outcome = await adminWrite(app, request, async (tx, trail) => {
        const facts = await adminStorageMember(tx, id, { lock: true, facts: true });
        if (!facts) throw notFound();
        const row = facts.member;
        if (memberBaseVersion(row) !== body.baseVersion) throw adminConflict('storage_changed', 'The store changed meanwhile; load it again.');
        if (row.id === facts.pool.primaryId || isEnvMember(row)) throw adminConflict('primary_locked', 'The primary is never removed.');
        if (body.confirmName !== row.name) throw fieldInvalid('/confirmName', 'confirm_mismatch', 'Type the store\'s name.');
        const status = storageMemberStatus.name(row.status);
        const retired = isRetired(row);
        const version = memberVersion(app, row);
        const held = { checkedAtMs: heldCheckedAtOf(facts.primaryCheck), missing: facts.heldMissing };
        const heldCurrent = heldCheckCurrent(held, nowMs);
        const record = memberRecordOf(row);
        const audit = { name: row.name, mode: body.mode, pending: facts.open, held: facts.held, settingsVersion: version, fingerprints: memberAuditView(record) };
        switch (body.mode) {
          case 'empty': {
            if (retired) throw fieldInvalid('/mode', 'invalid', 'An old deployment store is confirmed wiped or the same store.');
            if (status === 'emptying') {
              trail.unchanged();
              return { changed: false, ...bumped(row, { rev: facts.pool.rev, updatedAtMs: row.updatedAtMs }, facts.pool, {}) };
            }
            if (status !== 'off' && status !== 'abandoned') throw fieldInvalid('/mode', 'invalid', 'Turn the store off first.');
            primaryPlaceGuard(app, facts);
            const write = await adminStorageRemove(tx, { id, mode: 'empty', adminId: actorOf(request).adminId });
            trail.record({ action: 'storage.remove', target: 'storage', targetId: id, detail: audit });
            return { changed: true, ...bumped(row, write, facts.pool, { status: storageMemberStatus.code('emptying') }) };
          }
          case 'abandon': {
            if (retired) throw fieldInvalid('/mode', 'invalid', 'An old deployment store is confirmed wiped or the same store.');
            if (status !== 'off') throw fieldInvalid('/mode', 'invalid', 'Only a store that is off is given up.');
            const test = storageStoredOf(storageStoredTestSchema, row.state.lastTest);
            if (row.state.failingSinceMs === null || nowMs - row.state.failingSinceMs < STORAGE_ABANDON_AFTER_MS || test?.ok !== false) {
              throw adminConflict('not_failing_long_enough', 'A store is given up after 14 days of failed calls and a Test that failed.');
            }
            // The failure is evidence only under the keys and settings it was seen with: the failed Test ran under the
            // current ones (a save of other keys also restarts the 14 days), so a store cannot be broken on purpose.
            if (row.state.okSettingsVersion !== version || test.settingsVersion !== version) {
              throw adminConflict('changed_since_success', 'The keys or settings changed since the store last answered.');
            }
            if (!heldCurrent) throw adminConflict('held_objects', 'The held check is not current.');
            if (body.copiesMayStay !== true) throw fieldInvalid('/copiesMayStay', 'ack_required', 'Copies may stay on the store.');
            const write = await adminStorageRemove(tx, { id, mode: 'abandon', shred: row.encrypt, adminId: actorOf(request).adminId });
            trail.record({ action: 'storage.remove', target: 'storage', targetId: id, detail: { ...audit, copiesMayStay: true, ...(row.encrypt ? { shredded: write.closed } : {}) } });
            return { changed: true, ...bumped(row, write, facts.pool, { status: storageMemberStatus.code('abandoned'), hasDataKey: row.encrypt ? false : row.hasDataKey }) };
          }
          case 'never_on': {
            if (retired) throw fieldInvalid('/mode', 'invalid', 'An old deployment store is confirmed wiped or the same store.');
            // Nothing was ever copied there (no target is ever owed to a store never turned on): it is removed at once,
            // reachable or not, and its places are freed. Its Test's mark and probes may stay; the mark is released.
            if (row.everOn || facts.open > 0) throw adminConflict('storage_changed', 'The store was turned on: empty and remove it instead.');
            const write = await adminStorageRemove(tx, { id, mode: 'removed', adminId: actorOf(request).adminId });
            trail.record({ action: 'storage.remove', target: 'storage', targetId: id, detail: audit });
            return { changed: true, ...bumped(row, write, facts.pool, { status: storageMemberStatus.code('removed') }) };
          }
          case 'wiped':
          case 'same_store': {
            if (!retired) throw fieldInvalid('/mode', 'invalid', 'Only an old deployment store is confirmed wiped or the same store.');
            if (!heldCurrent) throw adminConflict('held_objects', 'Do not wipe the old place until the held check passes.');
            if (facts.held > 0 && body.heldChecked !== true) throw fieldInvalid('/heldChecked', 'ack_required', 'Photos under a legal hold were checked on the primary.');
            const write = await adminStorageRemove(tx, { id, mode: 'removed', adminId: actorOf(request).adminId });
            trail.record({
              action: 'storage.remove',
              target: 'storage',
              targetId: id,
              detail: { ...audit, dropped: write.closed, ...(facts.held > 0 ? { heldChecked: true } : {}) },
            });
            return { changed: true, ...bumped(row, write, facts.pool, { status: storageMemberStatus.code('removed') }) };
          }
        }
      });
      let sideEffects: SideEffects = 'done';
      if (!outcome.changed) {
        await ticket.refund();
      } else {
        await announce(request, `remove ${body.mode}`);
        if (body.mode === 'empty') {
          const walkId = newStorageWalkId(nowMs);
          const data: StorageWalkData = { memberId: id, walkId, mode: 'empty', reason: 'remove', run: 0, rev: outcome.pool.rev };
          sideEffects = await afterCommit(request, 'storage empty', () => app.jobs.add('storage', 'walk', storageJobIds.walk(id, walkId), data, { delayMs: STORAGE_EMPTY_GRACE_MS, ...storageJobAttempts.walk }), {
            memberId: id,
          });
        } else if (body.mode === 'abandon') {
          sideEffects = await afterCommit(
            request,
            'storage recent',
            async () => {
              await app.storagePool.recent({ action: 'abandon', memberName: outcome.row.name }, nowMs);
              await forgetStorageMember(app.redis, app.keys, id, 'abandoned');
            },
            { memberId: id },
          );
        } else if (body.mode === 'wiped' || body.mode === 'never_on') {
          sideEffects = await afterCommit(request, `storage ${body.mode}`, () => forgetStorageMember(app.redis, app.keys, id, 'removed'), { memberId: id });
        } else if (body.mode === 'same_store') {
          // The deployment store's mark body names its current places again (the old spelling's mark goes with it).
          const data: StorageMarkData = { memberId: outcome.pool.primaryId, reason: 'same_store', requestedAtMs: nowMs };
          sideEffects = await afterCommit(
            request,
            'storage same store',
            async () => {
              await app.jobs.add('storage-ctl', 'mark', storageJobIds.mark(outcome.pool.primaryId, nowMs), data, storageJobAttempts.mark);
              await forgetStorageMember(app.redis, app.keys, id, 'removed');
            },
            { memberId: id },
          );
        }
        request.log.info({ memberId: id, mode: body.mode }, 'storage: a remove was recorded');
      }
      return writeAnswer(app, outcome.row, outcome.pool, sideEffects);
    },
  );

  // ─── A new identity mark ────────────────────────────────────────────────

  app.post(
    '/v1/admin/storage/members/:id/mark',
    {
      preHandler: guard,
      // The member; the audit row.
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Write a new identity mark (only after a Test found it missing, under the settings it was last seen with)', params: adminStorageParamsSchema, body: adminStorageMarkSchema, response: { 200: adminStorageWriteSchema } },
    },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const id = memberId(request.params);
      const body = request.body;
      await takeAdminLimit(app, request, 'provider_write', PROVIDER_WRITES_PER_HOUR);
      const nowMs = Date.now();
      const outcome = await adminWrite(app, request, async (tx, trail) => {
        const facts = await adminStorageMember(tx, id);
        if (!facts) throw notFound();
        const row = facts.member;
        if (memberBaseVersion(row) !== body.baseVersion) throw adminConflict('storage_changed', 'The store changed meanwhile; load it again.');
        if (row.id === facts.pool.primaryId || isEnvMember(row)) throw adminConflict('primary_locked', 'The deployment store\'s mark is written by the worker at start.');
        if (isRetired(row)) throw fieldInvalid('', 'invalid', 'An old deployment store has no keys.');
        if (body.confirmName !== row.name) throw fieldInvalid('/confirmName', 'confirm_mismatch', 'Type the store\'s name.');
        const test = storageStoredOf(storageStoredTestSchema, row.state.lastTest);
        const missing = test?.steps.some((s) => !s.ok && s.code === 'mark_missing') ?? false;
        if (!missing) throw fieldInvalid('', 'invalid', 'A new mark is written only after a Test found the mark missing.');
        const version = memberVersion(app, row);
        if (row.state.markSeenVersion !== version) throw adminConflict('credentials_changed', 'The keys or settings changed since the mark was last seen: a Test with the old mark must pass first.');
        trail.record({ action: 'storage.mark_reset', target: 'storage', targetId: id, detail: { name: row.name, settingsVersion: version } });
        return { row, pool: facts.pool, version };
      });
      const data: StorageMarkData = { memberId: id, reason: 'reset', requestedAtMs: nowMs, settingsVersion: outcome.version };
      const sideEffects = await afterCommit(
        request,
        'storage mark',
        async () => {
          await app.jobs.add('storage-ctl', 'mark', storageJobIds.mark(id, nowMs), data, storageJobAttempts.mark);
          await app.storagePool.recent({ action: 'mark', memberName: outcome.row.name }, nowMs);
        },
        { memberId: id },
      );
      request.log.info({ memberId: id }, 'storage: a new mark was asked for');
      return reply.send(await writeAnswer(app, { ...outcome.row, secrets: null }, outcome.pool, sideEffects));
    },
  );
};
