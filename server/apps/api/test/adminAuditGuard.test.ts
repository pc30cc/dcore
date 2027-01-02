import { randomUUID } from 'node:crypto';
import { adminBulkResultSchema, adminGrantResultSchema, adminPlanSchema, adminProductSchema, auditActions, STARTER_TERMS, type AuditAction } from '@app/shared';
import {
  adminExportKeysOf,
  faceCheckClipKey,
  CdnUrlSigner, FakeObjectStorage,
  FakeRealtimePublisher,
  FakeStoreVerifier,
  generateOriginsKeyPair,
  homeCell,
  type Fetch,
  type MediaStore,
} from '@app/shared/server';
import type { LightMyRequestResponse } from 'fastify';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { json, migratedDatabase, row, seedUser, setAppConfig, type SeededUser, type TestDatabase } from './accountSupport.js';
import {
  admin,
  adminAs,
  installAuditFailure,
  installTableDigest,
  refuseAudit,
  seedAdmin,
  signIn,
  startAdminHarness,
  tableDigest,
  type AdminHarness,
  type AdminSession,
  type SignedIn,
} from './adminSupport.js';
import { profileVersion, seedAction, seedAppeal, seedEvidenceReport, seedFaceCheck, seedMatch, seedPhone, seedPhoto, seedTexts, seedVideo } from './moderationSupport.js';
import { SoftAuthenticator, seedPasskey } from './passkeySupport.js';
import { seedPurchase, type SeededPurchase } from './revenueSupport.js';
import { createStorage, recordTest, s3Member, setState, snapshotHas, storageMember } from './storageSupport.js';
import { hasInfrastructure } from './support.js';
import { deadLetter, failJobs, failedKey } from './systemSupport.js';

/**
 * AC2, the guard: every admin route that writes (POST, PUT, PATCH, DELETE
 * under /v1/admin, the sign-in routes aside: their suite covers them) is in
 * AUDITED_WRITES with the action(s) it audits, and one parametrised test
 * runs each with its audit row refused: the answer is a 500 (a bulk action:
 * 200 with each person `failed` and no summary row), every table of the
 * database reads as before, and nothing reached the realtime side, the job
 * queue or the deny list. The same call without the refusal then succeeds
 * and writes its row, so the 500 was the audit row's.
 */

type Send = () => Promise<LightMyRequestResponse>;
interface AuditedWrite {
  actions: readonly AuditAction[];
  /** Sets the case up (with audit rows allowed) and gives the call to make. */
  prepare: () => Promise<Send>;
  /**
   * What the write changes outside the tables, the realtime side, the job
   * producer and the deny list (a Valkey stream, BullMQ's sets): read before
   * and after the refused call, which must leave it as it was.
   */
  unchanged?: () => Promise<unknown>;
  /**
   * The answer of the refused call when it is not a 500: a bulk action
   * answers 200 with each person `failed` and its summary unrecorded.
   */
  refused?: (response: LightMyRequestResponse) => void;
}

const SIGN_IN_PREFIX = '/v1/admin/auth/';

describe.skipIf(!hasInfrastructure)('admin: every write is audited in its transaction (AC2)', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  const realtime = new FakeRealtimePublisher();
  const jobs = new MemoryJobProducer();
  // Stores for the purchase actions (every admin action offered).
  const play = new FakeStoreVerifier('play');
  const bazaar = new FakeStoreVerifier('bazaar');
  // Storage for a report's kept recordings (the listen route).
  /** An S3 store in memory: nothing without a signature. */
  const held = new Map<string, Uint8Array>();
  const otherStore = (async (input: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input.toString());
    if (!new Headers(init?.headers).has('authorization')) return new Response('', { status: 403 });
    if (init?.method === 'PUT') held.set(pathname, new Uint8Array(init.body as Uint8Array));
    if (init?.method === 'DELETE') return new Response(null, { status: held.delete(pathname) ? 204 : 404 });
    const body = held.get(pathname);
    return body ? new Response(init?.method === 'HEAD' ? null : Buffer.from(body), { headers: { 'content-length': String(body.length) } }) : new Response('', { status: 404 });
  }) as typeof fetch;
  const media: MediaStore = { storage: new FakeObjectStorage(), privateBucket: 'uploads', mediaBucket: 'media', urls: new CdnUrlSigner({ baseUrl: 'https://media.test.invalid', signingKey: 'audit-guard-signing-key', scheme: 'hmac' }) };
  let superadmin: AdminSession;
  // The help entries' own editor: the global request limit is per admin, and the superadmin's share is near it.
  let helpEditor: AdminSession;
  // The bulk actions' own admin: they take 10 requests an hour per admin.
  let bulkEditor: AdminSession;
  /** Gifts, the pass to a person's chats, the verified mark and the ready answers' order: their own admin for the same reason. */
  let peopleEditor: AdminSession;
  // The alert writes' own admin (the superadmin's share of the global request limit is near it).
  let alertEditor: AdminSession;
  // The storage backups switch's own owner, for the same reason.
  let backupsEditor: AdminSession;
  // The review numbers' own owner, for the same reason.
  let reviewEditor: AdminSession;
  // The starter terms' own moderator, for the same reason.
  let termsEditor: AdminSession;
  /** The profile video and face check decisions' own session: the superadmin's requests per minute are spent by the rest. */
  let videoEditor: AdminSession;
  /** The brakes' and the history's own admin, for the same reason. */
  let brakeEditor: AdminSession;
  /** The plans' and the products' own owner, for the same reason. */
  let catalogOwner: AdminSession;
  /** The media stores' own owner, for the same reason. */
  let mediaOwner: AdminSession;
  let counter = 0;
  // The alert test messages the webhook took.
  let alertMessages = 0;
  const alertFetch: Fetch = () => {
    alertMessages += 1;
    return Promise.resolve(new Response('{}', { status: 200 }));
  };

  beforeAll(async () => {
    db = await migratedDatabase();
    await installAuditFailure(db);
    const pair = generateOriginsKeyPair();
    // An alert channel (a fake webhook): the alert writes are refused without one.
    h = await startAdminHarness(
      db,
      { ORIGINS_SIGNING_KEY: pair.privateKey, ORIGINS_SIGNING_KID: 'o1', ALERT_WEBHOOK_URL: 'https://hooks.example.test/guard' },
      { jobs, realtime, media, mediaHomes: { fetch: otherStore }, store: { verifiers: { play, bazaar } }, alerts: { fetch: alertFetch, everyMs: 0 } },
    );
    superadmin = await adminAs(h, 'superadmin');
    helpEditor = await adminAs(h, 'admin');
    bulkEditor = await adminAs(h, 'admin');
    peopleEditor = await adminAs(h, 'superadmin');
    alertEditor = await adminAs(h, 'superadmin');
    backupsEditor = await adminAs(h, 'superadmin');
    reviewEditor = await adminAs(h, 'superadmin');
    termsEditor = await adminAs(h, 'moderator');
    videoEditor = await adminAs(h, 'moderator');
    brakeEditor = await adminAs(h, 'admin');
    catalogOwner = await adminAs(h, 'superadmin');
    mediaOwner = await adminAs(h, 'superadmin');
    await setAppConfig(h, 'profile.face_check', { enabled: true, keep_days: 7, super_like: true });
    await installTableDigest(db);
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  function as(session: SignedIn, method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown): Send {
    return () => admin(h, url, body ?? (method === 'DELETE' ? undefined : {}), { token: session.accessToken, method });
  }
  const send = (method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown) => as(superadmin, method, url, body);
  const sell = (method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown) => as(catalogOwner, method, url, body);
  const unique = (word: string) => `${word}${(counter += 1)}`;
  /** A number no one signs in with yet (a review number's). */
  const reviewNumber = () => `+1415${String(5_000_000 + (counter += 1))}`;
  const sendHelp = (method: 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) => as(helpEditor, method, url, body);

  /** A picture the library does not have yet, ready to be sent. */
  async function pictureUpload(): Promise<Send> {
    const tint = (counter += 1);
    const file = await sharp({ create: { width: 90, height: 120, channels: 3, background: { r: tint % 256, g: (tint * 7) % 256, b: 90 } } }).png().toBuffer();
    return () =>
      h.app.inject({
        method: 'POST',
        url: `/v1/admin/pictures?name=Picture%20${tint}`,
        headers: { authorization: `Bearer ${helpEditor.accessToken}`, 'content-type': 'image/png' },
        payload: file,
      });
  }

  /** The id of a picture the library has. */
  async function libraryPicture(): Promise<string> {
    const added = await (await pictureUpload())();
    expect(added.statusCode, added.body).toBe(201);
    return added.json<{ picture: { id: string } }>().picture.id;
  }

  /** A bulk action on two people; the same request id twice (the refused call wrote nobody, so it is given back). */
  function bulkWrite(kind: string, action: AuditAction, extra: Record<string, unknown> = {}, editor = () => bulkEditor): AuditedWrite {
    return {
      actions: [action, 'user.bulk'],
      prepare: async () => {
        const users = [(await person()).publicUid, (await person()).publicUid];
        return as(editor(), 'POST', `/v1/admin/users/bulk/${kind}`, { requestId: randomUUID(), users, confirm: 2, ...extra });
      },
      refused: (response) => {
        expect(response.statusCode, response.body).toBe(200);
        const body = adminBulkResultSchema.parse(response.json());
        expect(body.results.map((r) => r.outcome)).toEqual(['failed', 'failed']);
        expect(body.summaryRecorded).toBe(false);
      },
    };
  }

  async function digest(): Promise<Record<string, string>> {
    return tableDigest(db);
  }

  async function denyKeys(): Promise<number> {
    return (await h.redis.keys(`${h.prefix}deny:*`)).length;
  }

  async function person(options: { name?: string; status?: number } = {}): Promise<SeededUser> {
    return seedUser(h, { name: options.name ?? unique('Person '), ...(options.status ? { status: options.status } : {}) });
  }

  async function staff(roles: string[] = ['support']): Promise<number> {
    return (await seedAdmin(h, { roles })).id;
  }

  async function plan(key: string): Promise<void> {
    const res = await sell('POST', '/v1/admin/plans', { key, names: { en: key } })();
    if (res.statusCode !== 201) throw new Error(`plan ${res.statusCode}: ${res.body}`);
  }

  async function product(active: boolean): Promise<string> {
    const res = await sell('POST', '/v1/admin/store-products', { store: 'play', kind: 'consumable', productId: unique('guard.boost.'), item: 'boost', quantity: 5, active })();
    if (res.statusCode !== 201) throw new Error(`product ${res.statusCode}: ${res.body}`);
    return adminProductSchema.parse(res.json()).id;
  }

  async function chatReport(): Promise<string> {
    const reported = await person();
    const reporter = await person();
    const matchId = await seedMatch(h, reported.id, reporter.id);
    const nowMs = Date.now();
    return seedEvidenceReport(h, {
      targetId: reported.id,
      reporterId: reporter.id,
      matchId,
      evidence: {
        v: 1,
        items: [],
        chat: [{ filingId: '1', conversationId: matchId, takenAtMs: nowMs, messages: [{ id: '1', senderId: reported.id, kind: 1, flags: 0, body: 'A message', atMs: nowMs - 1_000 }] }],
      },
    });
  }

  /** A chat report whose evidence kept a voice message's recording: [report, message]. */
  /** A face check waiting for a human, its clip in storage. */
  async function faceCheck(): Promise<string> {
    const user = await person();
    await seedPhoto(h, user.id, { status: 3 });
    const checkId = await seedFaceCheck(h, user.id);
    await media.storage.putObject(media.privateBucket, faceCheckClipKey(user.publicUid, checkId), new Uint8Array([1, 2, 3]), { contentType: 'video/mp4' });
    return checkId;
  }

  async function photoReport(): Promise<[string, string]> {
    const reported = await person();
    const reporter = await person();
    const matchId = await seedMatch(h, reported.id, reporter.id);
    const nowMs = Date.now();
    const reportId = await seedEvidenceReport(h, {
      targetId: reported.id,
      reporterId: reporter.id,
      matchId,
      evidence: {
        v: 1,
        items: [],
        chat: [
          {
            filingId: '1',
            conversationId: matchId,
            takenAtMs: nowMs,
            messages: [{ id: '8', senderId: reported.id, kind: 2, refId: '80', flags: 0, body: '{"v":1,"mt":"image/webp","w":40,"h":30,"bh":"LEHV6nWB2yk8"}', atMs: nowMs - 1_000 }],
          },
        ],
      },
    });
    await media.storage.putObject('uploads', `e/${reportId}/80`, new Uint8Array([0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]), { contentType: 'image/webp' });
    return [reportId, '8'];
  }

  async function voiceReport(): Promise<[string, string]> {
    const reported = await person();
    const reporter = await person();
    const matchId = await seedMatch(h, reported.id, reporter.id);
    const nowMs = Date.now();
    const reportId = await seedEvidenceReport(h, {
      targetId: reported.id,
      reporterId: reporter.id,
      matchId,
      evidence: {
        v: 1,
        items: [],
        chat: [
          {
            filingId: '1',
            conversationId: matchId,
            takenAtMs: nowMs,
            messages: [{ id: '7', senderId: reported.id, kind: 3, refId: '70', flags: 0, body: '{"v":1,"mt":"audio/mp4","ms":2000}', atMs: nowMs - 1_000 }],
          },
        ],
      },
    });
    await media.storage.putObject('uploads', `e/${reportId}/70`, new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), { contentType: 'audio/mp4' });
    return [reportId, '7'];
  }

  async function announcement(publish = false): Promise<{ id: string; rev: number }> {
    const res = await send('POST', '/v1/admin/announcements', { name: unique('Guard notice '), texts: { en: { title: 'Hello', body: 'Something new' } } })();
    if (res.statusCode !== 201) throw new Error(`announcement ${res.statusCode}: ${res.body}`);
    const draft = res.json<{ announcement: { id: string; rev: number } }>().announcement;
    if (!publish) return draft;
    const published = await send('POST', `/v1/admin/announcements/${draft.id}/publish`, { baseRev: draft.rev })();
    if (published.statusCode !== 200) throw new Error(`publish ${published.statusCode}: ${published.body}`);
    return published.json<{ announcement: { id: string; rev: number } }>().announcement;
  }

  async function helpArticle(publish = false, topic = 'account'): Promise<{ id: string; rev: number }> {
    const res = await sendHelp('POST', '/v1/admin/help', { topic, texts: { en: { question: unique('Guard question '), answer: 'An answer.' } } })();
    if (res.statusCode !== 201) throw new Error(`help article ${res.statusCode}: ${res.body}`);
    const draft = res.json<{ article: { id: string; rev: number } }>().article;
    if (!publish) return draft;
    const published = await sendHelp('POST', `/v1/admin/help/${draft.id}/publish`, { baseRev: draft.rev })();
    if (published.statusCode !== 200) throw new Error(`help publish ${published.statusCode}: ${published.body}`);
    return published.json<{ article: { id: string; rev: number } }>().article;
  }

  async function campaign(editor = superadmin): Promise<{ id: string; rev: number }> {
    const res = await as(editor, 'POST', '/v1/admin/campaigns', {
      name: unique('Guard campaign '),
      message: { en: { title: 'Hello', body: 'Come back' } },
      timing: { mode: 'now' },
    })();
    if (res.statusCode !== 201) throw new Error(`campaign ${res.statusCode}: ${res.body}`);
    return res.json<{ campaign: { id: string; rev: number } }>().campaign;
  }
  async function appeal(): Promise<string> {
    const user = await person();
    const ban = await seedAction(h, user.id, 3);
    return seedAppeal(h, user.id, ban);
  }

  async function purchase(kind: 'subscription' | 'consumable' = 'subscription'): Promise<SeededPurchase> {
    return seedPurchase(h, { user: await person(), kind, fakes: { play, bazaar } });
  }

  async function field(options: { filterable?: boolean } = {}): Promise<{ id: number; rev: number }> {
    const res = await send('POST', '/v1/admin/fields', {
      key: unique('guard_field_'),
      kind: 'single',
      labels: { en: 'Guard' },
      options: [{ labels: { en: 'One' } }, { labels: { en: 'Two' } }],
      ...(options.filterable ? { filterable: true } : {}),
    })();
    if (res.statusCode !== 201) throw new Error(`field ${res.statusCode}: ${res.body}`);
    return res.json<{ field: { id: number; rev: number } }>().field;
  }

  async function prompt(): Promise<{ id: number; rev: number }> {
    const res = await send('POST', '/v1/admin/prompts', { texts: { en: unique('A guard question ') } })();
    if (res.statusCode !== 201) throw new Error(`prompt ${res.statusCode}: ${res.body}`);
    return res.json<{ prompt: { id: number; rev: number } }>().prompt;
  }

  async function catalogueIds(path: '/v1/admin/fields' | '/v1/admin/prompts'): Promise<number[]> {
    return (await admin(h, path, undefined, { token: superadmin.accessToken })).json<{ items: { id: number }[] }>().items.map((item) => item.id);
  }

  /** The catalogue's Valkey side: the filters marker, the card version and its gate. */
  const catalogueMarks = () => h.redis.mget(`${h.prefix}cat:dirty`, `${h.prefix}cfg:catv`, `${h.prefix}cat:catv:pending`);

  async function grant(): Promise<string> {
    const res = await send('POST', '/v1/admin/grants', { requestId: randomUUID(), user: (await person()).publicUid, plan: 'plus', days: 3, reason: 'Guard' })();
    if (res.statusCode !== 201) throw new Error(`grant ${res.statusCode}: ${res.body}`);
    return adminGrantResultSchema.parse(res.json()).grant.id;
  }

  /** A person's open support request with its first message. */
  async function ticket(): Promise<string> {
    const user = await person();
    const id = h.app.ids.nextId();
    await db.sql.query(`INSERT INTO support_tickets (id, user_id, category) VALUES ($1, $2, 2)`, [id, user.id]);
    await db.sql.query(`INSERT INTO support_messages (id, ticket_id, body) VALUES ($1, $2, 'The plan does not show.')`, [h.app.ids.nextId(), id]);
    return id;
  }

  /** What a support write sends the person after its commit: the realtime events and the push jobs about requests. */
  const supportEffects = () => ({
    events: realtime.published.filter((p) => p.envelope.t === 'support').length,
    pushes: jobs.jobs.filter((job) => job.id.startsWith('send.support.')).map((job) => job.id),
  });

  async function bannedTerm(): Promise<string> {
    const res = await send('POST', '/v1/admin/banned-terms', { term: unique('guardterm'), match: 'substring', places: { name: 'ask' } })();
    return res.json<{ term: { id: string } }>().term.id;
  }

  const mediaHomeBody = async () => ({
    baseVersion: (await admin(h, '/v1/admin/providers/media', undefined, { token: mediaOwner.accessToken })).json<{ version: string }>().version,
    location: { accountId: 'a'.repeat(32), mediaBucket: 'shown', privateBucket: 'chats' },
    secrets: { accessKeyId: `key-${(counter += 1)}`, secretAccessKey: 'secret' },
  });

  const AUDITED_WRITES: Record<string, AuditedWrite> = {
    // ─── Settings ───
    'PUT /v1/admin/providers/cdn': {
      actions: ['config.update'],
      prepare: async () => {
        const { version } = (await admin(h, '/v1/admin/providers/cdn', undefined, { token: superadmin.accessToken })).json<{ version: string }>();
        return send('PUT', '/v1/admin/providers/cdn', { baseVersion: version, provider: 'off', origin: `https://cdn${(counter += 1)}.example.net` });
      },
    },
    'POST /v1/admin/providers/media/backup': { actions: ['media.backup'], prepare: async () => as(mediaOwner, 'POST', '/v1/admin/providers/media/backup', { action: 'backup' }) },
    'PUT /v1/admin/providers/media/{vendor}': {
      actions: ['config.update'],
      prepare: async () => as(mediaOwner, 'PUT', '/v1/admin/providers/media/r2', await mediaHomeBody()),
    },
    'POST /v1/admin/providers/media/{vendor}/state': {
      actions: ['config.update'],
      prepare: async () => {
        const state = async (action: string) => ({ baseVersion: (await mediaHomeBody()).baseVersion, action });
        await admin(h, '/v1/admin/providers/media/r2', await mediaHomeBody(), { token: mediaOwner.accessToken, method: 'PUT' });
        await admin(h, '/v1/admin/providers/media/r2/state', await state('copy'), { token: mediaOwner.accessToken, method: 'POST' });
        return as(mediaOwner, 'POST', '/v1/admin/providers/media/r2/state', await state('fill'));
      },
    },
    'PUT /v1/admin/providers/rtc': { actions: ['config.update'], prepare: async () => send('PUT', '/v1/admin/providers/rtc', { maxLiveCalls: 100 + (counter += 1) }) },
    'PUT /v1/admin/origins': {
      actions: ['config.update'],
      prepare: async () => send('PUT', '/v1/admin/origins', { hosts: { api: [`https://api${(counter += 1)}.example.net`], realtime: ['https://rt.example.net'], rtc: ['https://rtc.example.net'], cdn: ['https://cdn.example.net'], web: ['https://example.org'] } }),
    },
    'PUT /v1/admin/appearance': {
      actions: ['config.update'],
      prepare: async () => {
        const current = (await admin(h, '/v1/admin/appearance', undefined, { token: superadmin.accessToken })).json<{ version: string; defaultTemplate: string }>();
        return send('PUT', '/v1/admin/appearance', { baseVersion: current.version, defaultTemplate: current.defaultTemplate === 'white' ? 'neon' : 'white', offered: ['neon', 'white'] });
      },
    },
    // ─── The signed-in admin and admin accounts ───
    'DELETE /v1/admin/me/sessions/{id}': {
      actions: ['admin.session_revoke'],
      prepare: async () => {
        const account = await seedAdmin(h, { roles: ['support'] });
        const mine = await signIn(h, account);
        const other = await signIn(h, account);
        return as(mine, 'DELETE', `/v1/admin/me/sessions/${other.sessionId}`);
      },
    },
    'PUT /v1/admin/me/password': {
      actions: ['admin.password_change'],
      prepare: async () => {
        const account = await seedAdmin(h, { roles: ['support'] });
        return as(await signIn(h, account), 'PUT', '/v1/admin/me/password', { currentPassword: account.password, newPassword: 'a brand new guard password' });
      },
    },
    'POST /v1/admin/me/passkeys': {
      actions: ['admin.passkey_add'],
      prepare: async () => {
        const account = await seedAdmin(h, { roles: ['support'] });
        const session = await signIn(h, account);
        const key = new SoftAuthenticator();
        // Each call asks for options first (a challenge is used once).
        return async () => {
          const options = await as(session, 'POST', '/v1/admin/me/passkeys/options', { currentPassword: account.password })();
          return as(session, 'POST', '/v1/admin/me/passkeys', { name: 'Guard key', credential: key.create(options.json()) })();
        };
      },
    },
    'PATCH /v1/admin/me/passkeys/{id}': {
      actions: ['admin.passkey_rename'],
      prepare: async () => {
        const account = await seedAdmin(h, { roles: ['support'] });
        const id = await seedPasskey(db, account.id, { name: 'Before' });
        return as(await signIn(h, account), 'PATCH', `/v1/admin/me/passkeys/${id}`, { name: 'After' });
      },
    },
    'DELETE /v1/admin/me/passkeys/{id}': {
      actions: ['admin.passkey_remove'],
      prepare: async () => {
        const account = await seedAdmin(h, { roles: ['support'] });
        const id = await seedPasskey(db, account.id);
        return as(await signIn(h, account), 'DELETE', `/v1/admin/me/passkeys/${id}`, { currentPassword: account.password });
      },
    },
    'POST /v1/admin/admins': { actions: ['admin.create'], prepare: async () => send('POST', '/v1/admin/admins', { email: `${unique('guard')}@example.com`, displayName: 'Guard', roles: ['support'] }) },
    'PATCH /v1/admin/admins/{id}': { actions: ['admin.update'], prepare: async () => send('PATCH', `/v1/admin/admins/${await staff()}`, { displayName: 'Renamed by guard' }) },
    'POST /v1/admin/admins/{id}/disable': { actions: ['admin.disable'], prepare: async () => send('POST', `/v1/admin/admins/${await staff()}/disable`) },
    'POST /v1/admin/admins/{id}/enable': {
      actions: ['admin.enable'],
      prepare: async () => {
        const id = await staff();
        await db.sql.query('UPDATE admin_users SET disabled_at = now() WHERE id = $1', [id]);
        return send('POST', `/v1/admin/admins/${id}/enable`);
      },
    },
    'POST /v1/admin/admins/{id}/reset-totp': { actions: ['admin.totp_reset'], prepare: async () => send('POST', `/v1/admin/admins/${await staff()}/reset-totp`) },
    'DELETE /v1/admin/admins/{id}/passkeys': {
      actions: ['admin.passkey_reset'],
      prepare: async () => {
        const id = await staff();
        await seedPasskey(db, id);
        await seedPasskey(db, id);
        return send('DELETE', `/v1/admin/admins/${id}/passkeys`);
      },
    },
    'POST /v1/admin/admins/{id}/reset-password': { actions: ['admin.password_reset'], prepare: async () => send('POST', `/v1/admin/admins/${await staff()}/reset-password`) },
    // ─── Plans and store products ───
    'POST /v1/admin/plans': { actions: ['plan.create'], prepare: async () => sell('POST', '/v1/admin/plans', { key: unique('guardplan'), names: { en: 'Guard' } }) },
    'PATCH /v1/admin/plans/{key}': {
      actions: ['plan.update'],
      prepare: async () => {
        const key = unique('guardedit');
        await plan(key);
        return sell('PATCH', `/v1/admin/plans/${key}`, { sort: 9 });
      },
    },
    'POST /v1/admin/plans/{key}/successor': {
      // plan.archive: nothing of this plan is sold, so the new one takes its place at once.
      actions: ['plan.create', 'plan.archive'],
      prepare: async () => {
        const key = unique('guardnext');
        await plan(key);
        return sell('POST', `/v1/admin/plans/${key}/successor`, { quotas: { daily_likes: 5 } });
      },
    },
    'POST /v1/admin/plans/{key}/archive': {
      actions: ['plan.archive'],
      prepare: async () => {
        const key = unique('guardarch');
        await plan(key);
        return sell('POST', `/v1/admin/plans/${key}/archive`);
      },
    },
    'POST /v1/admin/plans/{key}/unarchive': {
      actions: ['plan.unarchive'],
      prepare: async () => {
        const key = unique('guardunarch');
        await plan(key);
        await sell('POST', `/v1/admin/plans/${key}/archive`)();
        return sell('POST', `/v1/admin/plans/${key}/unarchive`);
      },
    },
    'PUT /v1/admin/plan-ranks': {
      actions: ['plan.reorder'],
      prepare: async () => {
        const list = (await admin(h, '/v1/admin/plans', undefined, { token: catalogOwner.accessToken })).json<{ items: unknown[] }>();
        const paid = list.items
          .map((item) => adminPlanSchema.parse(item))
          .filter((p) => p.rank > 0)
          .sort((a, b) => a.rank - b.rank)
          .map((p) => p.key);
        return sell('PUT', '/v1/admin/plan-ranks', { order: [...paid].reverse() });
      },
    },
    'POST /v1/admin/store-products': {
      actions: ['product.create'],
      prepare: async () => sell('POST', '/v1/admin/store-products', { store: 'play', kind: 'consumable', productId: unique('guard.new.'), item: 'boost', quantity: 3 }),
    },
    'PATCH /v1/admin/store-products/{id}': { actions: ['product.update'], prepare: async () => sell('PATCH', `/v1/admin/store-products/${await product(false)}`, { sort: 77 }) },
    'POST /v1/admin/store-products/{id}/activate': { actions: ['product.activate'], prepare: async () => sell('POST', `/v1/admin/store-products/${await product(false)}/activate`) },
    'POST /v1/admin/store-products/{id}/deactivate': { actions: ['product.deactivate'], prepare: async () => sell('POST', `/v1/admin/store-products/${await product(true)}/deactivate`) },
    // ─── People ───
    'POST /v1/admin/users/{id}/reveal-phone': {
      actions: ['user.view_phone'],
      prepare: async () => {
        const user = await person();
        await seedPhone(h, user.id, `+98912${String(1_000_000 + (counter += 1)).slice(-7)}`);
        return send('POST', `/v1/admin/users/${user.publicUid}/reveal-phone`);
      },
    },
    'POST /v1/admin/users/{id}/export': (() => {
      let userId = '0';
      return {
        actions: ['user.export'],
        prepare: async () => {
          const user = await person();
          userId = user.id;
          return send('POST', `/v1/admin/users/${user.publicUid}/export`);
        },
        unchanged: () => h.redis.mget(...adminExportKeysOf(h.app.keys, userId)),
      } satisfies AuditedWrite;
    })(),
    'POST /v1/admin/users/{id}/test-account': { actions: ['user.test_account'], prepare: async () => send('POST', `/v1/admin/users/${(await person()).publicUid}/test-account`, { test: true }) },
    'POST /v1/admin/users/{id}/warn': { actions: ['user.warn'], prepare: async () => send('POST', `/v1/admin/users/${(await person()).publicUid}/warn`, { reason: 'spam', reasonText: 'No spam.' }) },
    'POST /v1/admin/users/{id}/suspend': {
      actions: ['user.suspend'],
      prepare: async () => send('POST', `/v1/admin/users/${(await person()).publicUid}/suspend`, { reason: 'harassment', reasonText: 'A week off.', endsAt: new Date(Date.now() + 7 * 86_400_000).toISOString() }),
    },
    'POST /v1/admin/users/{id}/ban': { actions: ['user.ban'], prepare: async () => send('POST', `/v1/admin/users/${(await person()).publicUid}/ban`, { reason: 'scam', reasonText: 'Banned.' }) },
    'POST /v1/admin/users/{id}/shadowban': { actions: ['user.shadowban'], prepare: async () => send('POST', `/v1/admin/users/${(await person()).publicUid}/shadowban`, { reason: 'spam' }) },
    'POST /v1/admin/users/{id}/lift': {
      actions: ['user.lift'],
      prepare: async () => {
        const user = await person();
        const actionId = await seedAction(h, user.id, 3);
        return send('POST', `/v1/admin/users/${user.publicUid}/lift`, { actionId });
      },
    },
    'POST /v1/admin/users/{id}/revoke-sessions': { actions: ['user.revoke_sessions'], prepare: async () => send('POST', `/v1/admin/users/${(await person()).publicUid}/revoke-sessions`) },
    'POST /v1/admin/users/bulk/warn': bulkWrite('warn', 'user.warn', { reason: 'spam' }),
    'POST /v1/admin/users/bulk/suspend': bulkWrite('suspend', 'user.suspend', { reason: 'harassment', endsAt: new Date(Date.now() + 7 * 86_400_000).toISOString() }),
    'POST /v1/admin/users/bulk/ban': bulkWrite('ban', 'user.ban', { reason: 'scam' }),
    'POST /v1/admin/users/bulk/shadowban': bulkWrite('shadowban', 'user.shadowban', { reason: 'spam' }),
    'POST /v1/admin/users/bulk/revoke-sessions': bulkWrite('revoke-sessions', 'user.revoke_sessions'),
    'POST /v1/admin/users/bulk/gift': bulkWrite('gift', 'wallet.gift', { what: 'superlike', amount: 1 }, () => peopleEditor),
    // The row is the pass itself: refused, the person's chats stay shut.
    'POST /v1/admin/users/{id}/chats/pass': {
      actions: ['user.view_chats'],
      prepare: async () => as(peopleEditor, 'POST', `/v1/admin/users/${(await person()).publicUid}/chats/pass`, { why: 'reason', note: 'The guard opens them.' }),
    },
    'POST /v1/admin/users/{id}/verified/revoke': {
      actions: ['verification.revoke'],
      prepare: async () => {
        const user = await person();
        await db.sql.query(`UPDATE users SET is_verified = true WHERE id = $1`, [user.id]);
        return as(peopleEditor, 'POST', `/v1/admin/users/${user.publicUid}/verified/revoke`, { reason: 'Guard' });
      },
    },
    'POST /v1/admin/users/{id}/delete': { actions: ['user.delete'], prepare: async () => send('POST', `/v1/admin/users/${(await person()).publicUid}/delete`) },
    'PATCH /v1/admin/users/{id}/profile': {
      actions: ['user.rename'],
      prepare: async () => {
        const user = await person();
        return send('PATCH', `/v1/admin/users/${user.publicUid}/profile`, { displayName: 'Renamed Person', reason: 'offensive', version: await profileVersion(h, user.id) });
      },
    },
    // The users row and its copies (discovery, the profile's version) roll back with the refused row; the own view's version stays.
    'PATCH /v1/admin/users/{id}/basics': (() => {
      let userId = '0';
      return {
        actions: ['user.basics'],
        prepare: async () => {
          const user = await person();
          userId = user.id;
          return send('PATCH', `/v1/admin/users/${user.publicUid}/basics`, { birthDate: '1990-03-04', gender: 'woman', reason: 'Asked through support.' });
        },
        unchanged: () => h.redis.get(h.app.keys.meVersion(userId)),
      } satisfies AuditedWrite;
    })(),
    'POST /v1/admin/users/{id}/links/clear': (() => {
      let userId = '0';
      return {
        actions: ['profile.links_clear'],
        prepare: async () => {
          const user = await person();
          userId = user.id;
          await db.sql.query(`UPDATE profiles SET instagram = 'guard.person', spotify = 'user:guard' WHERE user_id = $1`, [user.id]);
          return send('POST', `/v1/admin/users/${user.publicUid}/links/clear`, { reason: 'contact_details' });
        },
        unchanged: () => h.redis.get(h.app.keys.meVersion(userId)),
      } satisfies AuditedWrite;
    })(),
    // ─── Moderation ───
    'POST /v1/admin/moderation/texts/{id}/approve': {
      actions: ['text.approve'],
      prepare: async () => {
        const user = await person();
        const version = await seedTexts(h, user.id, { about: 'Waiting text', textState: 1 });
        return send('POST', `/v1/admin/moderation/texts/${user.publicUid}/approve`, { version });
      },
    },
    'POST /v1/admin/moderation/texts/{id}/reject': {
      actions: ['text.reject'],
      prepare: async () => {
        const user = await person();
        const version = await seedTexts(h, user.id, { about: 'Waiting text', textState: 1 });
        return send('POST', `/v1/admin/moderation/texts/${user.publicUid}/reject`, { version, reason: 'contact_details' });
      },
    },
    'POST /v1/admin/moderation/photos/{id}/approve': {
      actions: ['photo.approve'],
      prepare: async () => send('POST', `/v1/admin/moderation/photos/${await seedPhoto(h, (await person()).id, { status: 2 })}/approve`),
    },
    'POST /v1/admin/moderation/photos/{id}/reject': {
      actions: ['photo.reject'],
      prepare: async () => send('POST', `/v1/admin/moderation/photos/${await seedPhoto(h, (await person()).id, { status: 2 })}/reject`, { reason: 'nudity' }),
    },
    'POST /v1/admin/moderation/videos/{id}/approve': {
      actions: ['video.approve'],
      prepare: async () => as(videoEditor, 'POST', `/v1/admin/moderation/videos/${await seedVideo(h, (await person()).id)}/approve`),
    },
    'POST /v1/admin/moderation/videos/{id}/reject': {
      actions: ['video.reject'],
      prepare: async () => as(videoEditor, 'POST', `/v1/admin/moderation/videos/${await seedVideo(h, (await person()).id)}/reject`, { reason: 'nudity' }),
    },
    'POST /v1/admin/moderation/faces/{id}/clip': {
      actions: ['verification.view_clip'],
      prepare: async () => as(videoEditor, 'POST', `/v1/admin/moderation/faces/${await faceCheck()}/clip`),
    },
    'POST /v1/admin/moderation/faces/{id}/approve': {
      actions: ['verification.approve'],
      prepare: async () => as(videoEditor, 'POST', `/v1/admin/moderation/faces/${await faceCheck()}/approve`),
    },
    'POST /v1/admin/moderation/faces/{id}/reject': {
      actions: ['verification.reject'],
      prepare: async () => as(videoEditor, 'POST', `/v1/admin/moderation/faces/${await faceCheck()}/reject`, { reason: 'unclear' }),
    },
    // A person's parts are decided one by one: the refused one is answered `failed` (200) and keeps waiting.
    'POST /v1/admin/moderation/people/{id}/decide': {
      actions: ['photo.approve'],
      prepare: async () => {
        const user = await person();
        const id = await seedPhoto(h, user.id, { status: 2 });
        return as(videoEditor, 'POST', `/v1/admin/moderation/people/${user.publicUid}/decide`, { parts: [{ kind: 'photo', id, decision: 'approve' }] });
      },
      refused: (response) => {
        expect(response.statusCode, response.body).toBe(200);
        expect((json(response)['results'] as { outcome: string }[]).map((result) => result.outcome)).toEqual(['failed']);
      },
    },
    'POST /v1/admin/reports/{id}/evidence': { actions: ['report.view_chat'], prepare: async () => send('POST', `/v1/admin/reports/${await chatReport()}/evidence`) },
    'POST /v1/admin/reports/{id}/evidence/{messageId}/recording': {
      actions: ['report.listen_recording'],
      prepare: async () => {
        const [reportId, messageId] = await voiceReport();
        return send('POST', `/v1/admin/reports/${reportId}/evidence/${messageId}/recording`);
      },
    },
    'POST /v1/admin/reports/{id}/evidence/{messageId}/photo': {
      actions: ['report.view_photo'],
      prepare: async () => {
        const [reportId, messageId] = await photoReport();
        return send('POST', `/v1/admin/reports/${reportId}/evidence/${messageId}/photo`);
      },
    },
    'POST /v1/admin/reports/{id}/assign': { actions: ['report.assign'], prepare: async () => send('POST', `/v1/admin/reports/${await chatReport()}/assign`, { to: String(superadmin.account.id), from: null }) },
    'POST /v1/admin/reports/{id}/resolve': { actions: ['report.resolve'], prepare: async () => send('POST', `/v1/admin/reports/${await chatReport()}/resolve`, { resolution: 'content_removed' }) },
    'POST /v1/admin/reports/{id}/dismiss': { actions: ['report.dismiss'], prepare: async () => send('POST', `/v1/admin/reports/${await chatReport()}/dismiss`, { resolution: 'no_violation' }) },
    'POST /v1/admin/reports/{id}/penalty': {
      actions: ['report.resolve', 'user.ban', 'device_ban.create'],
      prepare: async () => as(videoEditor, 'POST', `/v1/admin/reports/${await chatReport()}/penalty`, { kind: 'ban', reason: 'harassment', reasonText: 'You broke the rules.', signIn: true }),
    },
    'POST /v1/admin/reports/{id}/hold-and-file': {
      actions: ['report.file', 'hold.create'],
      prepare: async () => send('POST', `/v1/admin/reports/${await chatReport()}/hold-and-file`, { authority: 'police', externalRef: unique('CASE-') }),
    },
    'POST /v1/admin/holds': { actions: ['hold.create'], prepare: async () => send('POST', '/v1/admin/holds', { user: (await person()).publicUid, kind: 'threat' }) },
    'POST /v1/admin/holds/{id}/release': {
      actions: ['hold.release'],
      prepare: async () => {
        const created = await send('POST', '/v1/admin/holds', { user: (await person()).publicUid, kind: 'authority' })();
        return send('POST', `/v1/admin/holds/${created.json<{ id: string }>().id}/release`, { reason: 'Case closed.' });
      },
    },
    'POST /v1/admin/appeals/{id}/uphold': { actions: ['appeal.uphold'], prepare: async () => send('POST', `/v1/admin/appeals/${await appeal()}/uphold`, { text: 'The ban stays.' }) },
    'POST /v1/admin/appeals/{id}/overturn': { actions: ['appeal.overturn'], prepare: async () => send('POST', `/v1/admin/appeals/${await appeal()}/overturn`, { text: 'We lifted it.' }) },
    // ─── Rules and records ───
    'POST /v1/admin/banned-terms': {
      actions: ['banned_term.create'],
      prepare: async () => send('POST', '/v1/admin/banned-terms', { term: unique('guardnew'), match: 'word', places: { about: 'flag' } }),
    },
    'PATCH /v1/admin/banned-terms/{id}': { actions: ['banned_term.update'], prepare: async () => send('PATCH', `/v1/admin/banned-terms/${await bannedTerm()}`, { places: { name: 'refuse' } }) },
    'DELETE /v1/admin/banned-terms/{id}': { actions: ['banned_term.delete'], prepare: async () => send('DELETE', `/v1/admin/banned-terms/${await bannedTerm()}`) },
    'POST /v1/admin/terms/starter': {
      actions: ['safety.terms_starter_load'],
      prepare: async () => {
        // One starter term missing at least, so the press writes.
        await db.sql.query(`DELETE FROM banned_terms WHERE term = $1`, [STARTER_TERMS[0]!.term]);
        return as(termsEditor, 'POST', '/v1/admin/terms/starter');
      },
      unchanged: () => h.redis.get(`${h.prefix}cfg:v`),
    },
    'POST /v1/admin/device-bans': {
      actions: ['device_ban.create'],
      prepare: async () => send('POST', '/v1/admin/device-bans', { from: 'user', user: (await person()).publicUid, kinds: ['device'], reason: 'Guard' }),
    },
    'DELETE /v1/admin/device-bans/{id}': {
      actions: ['device_ban.delete'],
      prepare: async () => {
        const created = await send('POST', '/v1/admin/device-bans', { from: 'user', user: (await person()).publicUid, kinds: ['device'], reason: 'Guard' })();
        return send('DELETE', `/v1/admin/device-bans/${created.json<{ items: { id: string }[] }>().items[0]!.id}`, { reason: 'Entered by mistake.' });
      },
    },
    'POST /v1/admin/device-bans/open': {
      actions: ['device_ban.delete'],
      prepare: async () => {
        const created = await as(videoEditor, 'POST', '/v1/admin/device-bans', { from: 'user', user: (await person()).publicUid, kinds: ['device'], reason: 'Guard' })();
        return as(videoEditor, 'POST', '/v1/admin/device-bans/open', { ids: created.json<{ items: { id: string }[] }>().items.map((ban) => ban.id), reason: 'Entered by mistake.' });
      },
    },
    'POST /v1/admin/audit/export': { actions: ['audit.export'], prepare: async () => send('POST', '/v1/admin/audit/export', { action: 'user.ban' }) },
    // A lookup by phone is audited: with its row refused, no hit is answered.
    'POST /v1/admin/users/search': {
      actions: ['user.search'],
      prepare: async () => {
        const u = await person();
        await seedPhone(h, u.id, '+989121110099');
        return send('POST', '/v1/admin/users/search', { q: '+989121110099' });
      },
    },

    // dashboard

    // content
    'POST /v1/admin/fields': {
      actions: ['field.create'],
      prepare: async () => send('POST', '/v1/admin/fields', { key: unique('guard_new_'), kind: 'number', labels: { en: 'Guard number' }, min: 1, max: 10 }),
    },
    'PATCH /v1/admin/fields/{id}': {
      actions: ['field.update'],
      prepare: async () => {
        const created = await field({ filterable: true });
        return send('PATCH', `/v1/admin/fields/${created.id}`, { baseRev: created.rev, active: false });
      },
      unchanged: catalogueMarks,
    },
    'PUT /v1/admin/fields/order': {
      actions: ['field.reorder'],
      prepare: async () => {
        await field();
        await field();
        return send('PUT', '/v1/admin/fields/order', { ids: (await catalogueIds('/v1/admin/fields')).reverse() });
      },
    },
    'POST /v1/admin/fields/resync': { actions: ['field.resync'], prepare: async () => send('POST', '/v1/admin/fields/resync'), unchanged: catalogueMarks },
    'POST /v1/admin/fields/starter': {
      actions: ['content.starter_load'],
      prepare: async () => {
        // One starter field missing at least, so the press writes.
        await db.sql.query(`DELETE FROM profile_field_defs WHERE key = 'birth_month'`);
        return send('POST', '/v1/admin/fields/starter');
      },
      unchanged: catalogueMarks,
    },
    'POST /v1/admin/prompts': { actions: ['prompt.create'], prepare: async () => send('POST', '/v1/admin/prompts', { texts: { en: unique('Guard prompt ') } }) },
    'PATCH /v1/admin/prompts/{id}': {
      actions: ['prompt.update'],
      prepare: async () => {
        const created = await prompt();
        return send('PATCH', `/v1/admin/prompts/${created.id}`, { baseRev: created.rev, active: false });
      },
      unchanged: catalogueMarks,
    },
    'PUT /v1/admin/prompts/order': {
      actions: ['prompt.reorder'],
      prepare: async () => {
        await prompt();
        await prompt();
        return send('PUT', '/v1/admin/prompts/order', { ids: (await catalogueIds('/v1/admin/prompts')).reverse() });
      },
    },
    'PUT /v1/admin/i18n/{locale}/{key}': {
      actions: ['app_text.set'],
      prepare: async () => send('PUT', '/v1/admin/i18n/en/app.deck_filters', { value: unique('Guard filters ') }),
    },
    'DELETE /v1/admin/i18n/{locale}/{key}': {
      actions: ['app_text.reset'],
      prepare: async () => {
        const put = await send('PUT', '/v1/admin/i18n/fa/push.like.title', { value: unique('لایک ') })();
        if (put.statusCode !== 200) throw new Error(`text ${put.statusCode}: ${put.body}`);
        return send('DELETE', '/v1/admin/i18n/fa/push.like.title');
      },
    },

    // revenue
    // A hit by order id links a purchase to a person: audited, and with its row refused nothing is answered.
    'POST /v1/admin/purchases/search': { actions: ['purchase.search'], prepare: async () => send('POST', '/v1/admin/purchases/search', { q: (await purchase()).orderId }) },
    'POST /v1/admin/purchases/{id}/recheck': { actions: ['purchase.recheck'], prepare: async () => send('POST', `/v1/admin/purchases/${(await purchase()).id}/recheck`, { note: 'Guard' }) },
    'POST /v1/admin/purchases/{id}/cancel': { actions: ['purchase.cancel'], prepare: async () => send('POST', `/v1/admin/purchases/${(await purchase()).id}/cancel`, { from: 'active', note: 'Guard' }) },
    'POST /v1/admin/purchases/{id}/refund': { actions: ['purchase.refund'], prepare: async () => send('POST', `/v1/admin/purchases/${(await purchase('consumable')).id}/refund`, { from: 'purchased', note: 'Guard' }) },
    'POST /v1/admin/purchases/{id}/revoke': { actions: ['purchase.revoke'], prepare: async () => send('POST', `/v1/admin/purchases/${(await purchase()).id}/revoke`, { from: 'active', note: 'Guard' }) },
    'POST /v1/admin/grants': {
      actions: ['grant.create'],
      prepare: async () => send('POST', '/v1/admin/grants', { requestId: randomUUID(), user: (await person()).publicUid, plan: 'plus', days: 2, reason: 'Guard' }),
    },
    'DELETE /v1/admin/grants/{id}': { actions: ['grant.revoke'], prepare: async () => send('DELETE', `/v1/admin/grants/${await grant()}`, { reason: 'Guard' }) },
    'POST /v1/admin/users/{id}/wallet-adjust': {
      actions: ['wallet.gift'],
      prepare: async () => send('POST', `/v1/admin/users/${(await person()).publicUid}/wallet-adjust`, { kind: 'gift', requestId: randomUUID(), item: 'boost', quantity: 2, note: 'Guard' }),
    },
    'POST /v1/admin/users/{id}/gift': {
      actions: ['wallet.gift'],
      prepare: async () => as(peopleEditor, 'POST', `/v1/admin/users/${(await person()).publicUid}/gift`, { requestId: randomUUID(), what: 'superlike', amount: 2 }),
    },
    // Refused, nobody is frozen for it and no job is queued.
    'POST /v1/admin/gifts': {
      actions: ['gift.group'],
      prepare: async () => {
        await db.sql.query(`UPDATE gift_groups SET state = 3, ended_at = now() WHERE state = 1`);
        await db.sql.query(`UPDATE users SET gender = 2 WHERE gender = 3`);
        await db.sql.query(`UPDATE users SET gender = 3 WHERE id = $1`, [(await person()).id]);
        return as(peopleEditor, 'POST', '/v1/admin/gifts', { requestId: randomUUID(), filter: { gender: 'nonbinary' }, people: 1, confirm: 2, what: 'superlike', amount: 2 });
      },
    },
    'POST /v1/admin/gifts/{id}/stop': {
      actions: ['gift.group_stop'],
      prepare: async () => {
        const begun = await (await AUDITED_WRITES['POST /v1/admin/gifts']!.prepare())();
        if (begun.statusCode !== 201) throw new Error(`gift ${begun.statusCode}: ${begun.body}`);
        return as(peopleEditor, 'POST', `/v1/admin/gifts/${begun.json<{ gift: { id: string } }>().gift.id}/stop`);
      },
    },

    // growth
    'POST /v1/admin/campaigns': {
      actions: ['campaign.create'],
      prepare: async () => send('POST', '/v1/admin/campaigns', { name: unique('Guard campaign ') }),
    },
    'PATCH /v1/admin/campaigns/{id}': {
      actions: ['campaign.update'],
      prepare: async () => {
        const c = await campaign();
        return send('PATCH', `/v1/admin/campaigns/${c.id}`, { baseRev: c.rev, name: unique('Guard renamed ') });
      },
    },
    'POST /v1/admin/campaigns/{id}/schedule': {
      actions: ['campaign.schedule'],
      prepare: async () => {
        const c = await campaign();
        return send('POST', `/v1/admin/campaigns/${c.id}/schedule`, { baseRev: c.rev });
      },
      unchanged: () => h.redis.zrange(`${h.prefix}cmp:due`, '0', '-1'),
    },
    'POST /v1/admin/campaigns/{id}/cancel': {
      actions: ['campaign.cancel'],
      prepare: async () => {
        const c = await campaign();
        const res = await send('POST', `/v1/admin/campaigns/${c.id}/schedule`, { baseRev: c.rev })();
        const scheduled = res.json<{ campaign: { id: string; rev: number } }>().campaign;
        return send('POST', `/v1/admin/campaigns/${c.id}/cancel`, { baseRev: scheduled.rev });
      },
      unchanged: async () => ({ due: await h.redis.zrange(`${h.prefix}cmp:due`, '0', '-1', 'WITHSCORES'), cancelled: await h.redis.keys(`${h.prefix}cmp:*:x`) }),
    },
    'POST /v1/admin/campaigns/{id}/resume': {
      actions: ['campaign.resume'],
      prepare: async () => {
        const c = await campaign(brakeEditor);
        const res = await as(brakeEditor, 'POST', `/v1/admin/campaigns/${c.id}/schedule`, { baseRev: c.rev })();
        await h.redis.hset(h.app.keys.campaignHold(), c.id, 'paused');
        return as(brakeEditor, 'POST', `/v1/admin/campaigns/${c.id}/resume`, { baseRev: res.json<{ campaign: { rev: number } }>().campaign.rev });
      },
      unchanged: () => h.redis.hgetall(h.app.keys.campaignHold()),
    },
    'POST /v1/admin/campaigns/{id}/test': {
      actions: ['campaign.test'],
      prepare: async () => {
        const c = await campaign();
        const tester = await person();
        await db.sql.query('UPDATE users SET flags = 1 WHERE id = $1', [tester.id]);
        return send('POST', `/v1/admin/campaigns/${c.id}/test`, { user: tester.publicUid });
      },
    },
    'PUT /v1/admin/campaign-settings': {
      actions: ['config.update'],
      prepare: async () => {
        const read = (await admin(h, '/v1/admin/campaign-settings', undefined, { token: superadmin.accessToken })).json<{ version: string; quietHours: unknown; ratePerMinute: number; maxPerDay: number }>();
        return send('PUT', '/v1/admin/campaign-settings', { baseVersion: read.version, quietHours: read.quietHours, ratePerMinute: read.ratePerMinute, maxPerDay: read.maxPerDay === 3 ? 4 : 3 });
      },
    },
    'PUT /v1/admin/referrals/settings': {
      actions: ['referral.settings'],
      prepare: async () => {
        const read = (await admin(h, '/v1/admin/referrals/settings', undefined, { token: superadmin.accessToken })).json<Record<string, unknown> & { version: string; capPer30Days: number }>();
        const { version, verificationAvailable: _shown, ...fields } = read;
        return send('PUT', '/v1/admin/referrals/settings', { ...fields, baseVersion: version, capPer30Days: read.capPer30Days === 10 ? 11 : 10 });
      },
      unchanged: () => h.redis.get(`${h.prefix}cfg:v`),
    },
    'PUT /v1/admin/social/settings': {
      actions: ['social.settings'],
      prepare: async () => {
        const read = (await admin(h, '/v1/admin/social/settings', undefined, { token: superadmin.accessToken })).json<Record<string, unknown> & { version: string; dailyWaves: number }>();
        const { version, ...fields } = read;
        return send('PUT', '/v1/admin/social/settings', { ...fields, baseVersion: version, dailyWaves: read.dailyWaves === 40 ? 41 : 40 });
      },
      unchanged: () => h.redis.get(`${h.prefix}cfg:v`),
    },
    'POST /v1/admin/users/{id}/social/clear-line': {
      actions: ['user.social_line_clear'],
      prepare: async () => {
        const user = await person();
        await db.sql.query("INSERT INTO social_profiles (user_id, purposes, line) VALUES ($1, 1, 'Coffee after work?')", [user.id]);
        return send('POST', `/v1/admin/users/${user.publicUid}/social/clear-line`, { reason: 'contact_details' });
      },
      unchanged: () => h.redis.zrange(`${h.prefix}soc:lc`, '0', '-1'),
    },
    'POST /v1/admin/users/{id}/social/plans/{planId}/remove': {
      actions: ['social.plan_remove'],
      prepare: async () => {
        const user = await person();
        await db.sql.query("INSERT INTO social_profiles (user_id, purposes) VALUES ($1, 1)", [user.id]);
        const planId = String(h.app.ids.nextId());
        await db.sql.query(
          `INSERT INTO social_plans (id, host_id, purpose, title, starts_at, h3_r7, country, geo, capacity)
           VALUES ($1, $2, 1, 'Guard walk', now() + interval '2 hours', $3, 'IR', ST_SetSRID(ST_MakePoint(51.389, 35.6892), 4326)::geography, 2)`,
          [planId, user.id, homeCell({ lat: 35.6892, lng: 51.389 })],
        );
        return send('POST', `/v1/admin/users/${user.publicUid}/social/plans/${planId}/remove`, { reason: 'offensive' });
      },
    },
    'POST /v1/admin/announcements': {
      actions: ['announcement.create'],
      prepare: async () => send('POST', '/v1/admin/announcements', { name: unique('Guard notice ') }),
      unchanged: () => h.redis.get(`${h.prefix}cfg:v`),
    },
    'PATCH /v1/admin/announcements/{id}': {
      actions: ['announcement.update'],
      prepare: async () => {
        const a = await announcement(true);
        return send('PATCH', `/v1/admin/announcements/${a.id}`, { baseRev: a.rev, name: unique('Guard renamed ') });
      },
      unchanged: () => h.redis.get(`${h.prefix}cfg:v`),
    },
    'POST /v1/admin/announcements/{id}/publish': {
      actions: ['announcement.publish'],
      prepare: async () => {
        const a = await announcement();
        return send('POST', `/v1/admin/announcements/${a.id}/publish`, { baseRev: a.rev });
      },
      unchanged: () => h.redis.get(`${h.prefix}cfg:v`),
    },
    'POST /v1/admin/announcements/{id}/end': {
      actions: ['announcement.end'],
      prepare: async () => {
        const a = await announcement(true);
        return send('POST', `/v1/admin/announcements/${a.id}/end`, { baseRev: a.rev });
      },
      unchanged: () => h.redis.get(`${h.prefix}cfg:v`),
    },
    'DELETE /v1/admin/announcements/{id}': {
      actions: ['announcement.delete'],
      prepare: async () => {
        const a = await announcement();
        return send('DELETE', `/v1/admin/announcements/${a.id}`);
      },
      unchanged: () => h.redis.get(`${h.prefix}cfg:v`),
    },
    'POST /v1/admin/help': {
      actions: ['help.create'],
      prepare: async () => sendHelp('POST', '/v1/admin/help', { topic: 'profile' }),
      unchanged: () => h.redis.get(h.app.keys.helpVersion()),
    },
    'PATCH /v1/admin/help/{id}': {
      actions: ['help.update'],
      prepare: async () => {
        const a = await helpArticle(true);
        return sendHelp('PATCH', `/v1/admin/help/${a.id}`, { baseRev: a.rev, topic: 'privacy' });
      },
      unchanged: () => h.redis.get(h.app.keys.helpVersion()),
    },
    'POST /v1/admin/help/{id}/publish': {
      actions: ['help.publish'],
      prepare: async () => {
        const a = await helpArticle();
        return sendHelp('POST', `/v1/admin/help/${a.id}/publish`, { baseRev: a.rev });
      },
      unchanged: () => h.redis.get(h.app.keys.helpVersion()),
    },
    'POST /v1/admin/help/{id}/unpublish': {
      actions: ['help.unpublish'],
      prepare: async () => {
        const a = await helpArticle(true);
        return sendHelp('POST', `/v1/admin/help/${a.id}/unpublish`, { baseRev: a.rev });
      },
      unchanged: () => h.redis.get(h.app.keys.helpVersion()),
    },
    'POST /v1/admin/help/order': {
      actions: ['help.order'],
      prepare: async () => {
        const a = await helpArticle(false, 'safety');
        const b = await helpArticle(false, 'safety');
        const listed = await admin(h, '/v1/admin/help?topic=safety', undefined, { token: helpEditor.accessToken });
        const ids = listed.json<{ items: { id: string }[] }>().items.map((i) => i.id);
        expect(ids).toContain(a.id);
        expect(ids).toContain(b.id);
        return sendHelp('POST', '/v1/admin/help/order', { topic: 'safety', ids: ids.reverse() });
      },
      unchanged: () => h.redis.get(h.app.keys.helpVersion()),
    },
    'DELETE /v1/admin/help/{id}': {
      actions: ['help.delete'],
      prepare: async () => {
        const a = await helpArticle();
        return sendHelp('DELETE', `/v1/admin/help/${a.id}`);
      },
      unchanged: () => h.redis.get(h.app.keys.helpVersion()),
    },
    'POST /v1/admin/pictures': {
      actions: ['picture.add'],
      prepare: () => pictureUpload(),
    },
    'PATCH /v1/admin/pictures/{id}': {
      actions: ['picture.rename'],
      prepare: async () => sendHelp('PATCH', `/v1/admin/pictures/${await libraryPicture()}`, { name: unique('Renamed') }),
    },
    'DELETE /v1/admin/pictures/{id}': {
      actions: ['picture.delete'],
      prepare: async () => sendHelp('DELETE', `/v1/admin/pictures/${await libraryPicture()}`),
    },
    'PUT /v1/admin/flags/{key}': {
      actions: ['flag.create'],
      prepare: async () => send('PUT', `/v1/admin/flags/${unique('guard.flag')}`, { description: 'Guard', enabled: true, percent: 50, rules: {} }),
    },
    'DELETE /v1/admin/flags/{key}': {
      actions: ['flag.delete'],
      prepare: async () => {
        const key = unique('guard.gone');
        const res = await send('PUT', `/v1/admin/flags/${key}`, { description: '', enabled: false, percent: 0, rules: {} })();
        const rev = res.json<{ flag: { rev: number } }>().flag.rev;
        return send('DELETE', `/v1/admin/flags/${key}`, { baseRev: rev });
      },
    },
    'PUT /v1/admin/deck': {
      actions: ['config.update'],
      prepare: async () => {
        const read = (await admin(h, '/v1/admin/deck', undefined, { token: superadmin.accessToken })).json<{
          version: string;
          weights: Record<string, number>;
          trialWeights: Record<string, number> | null;
          refill: Record<string, unknown>;
          passReturnDays: number;
          qualityPrior: number;
        }>();
        return send('PUT', '/v1/admin/deck', {
          baseVersion: read.version,
          weights: read.weights,
          trialWeights: read.trialWeights,
          refill: read.refill,
          passReturnDays: read.passReturnDays === 30 ? 31 : 30,
          qualityPrior: read.qualityPrior,
        });
      },
    },
    'POST /v1/admin/deck/preview': {
      actions: ['deck.preview'],
      prepare: async () => {
        const viewer = await person();
        return send('POST', '/v1/admin/deck/preview', { user: viewer.publicUid });
      },
      unchanged: () => h.app.cache.keys(`${h.prefix}deckpv:*`),
    },

    // app
    'PUT /v1/admin/controls': {
      actions: ['config.update'],
      prepare: async () => {
        const read = (await admin(h, '/v1/admin/controls', undefined, { token: bulkEditor.accessToken })).json<{ items: { id: string; value: unknown; version: string }[] }>();
        const first = read.items.find((item) => item.id === 'tabs.first')!;
        return as(bulkEditor, 'PUT', '/v1/admin/controls', { changes: [{ id: first.id, value: first.value === 'home' ? 'discover' : 'home', baseVersion: first.version }] });
      },
    },
    'POST /v1/admin/controls/mend': {
      actions: ['config.update'],
      prepare: async () => {
        await db.sql.query(`INSERT INTO app_config (key, value) VALUES ('control.tabs.order', '"none of these"') ON CONFLICT (key) DO NOTHING`);
        return as(brakeEditor, 'POST', '/v1/admin/controls/mend', { ids: ['tabs.order'] });
      },
      unchanged: () => h.redis.get(h.app.keys.configVersion()),
    },
    'POST /v1/admin/brakes/close': {
      actions: ['config.update'],
      prepare: async () => as(brakeEditor, 'POST', '/v1/admin/brakes/close', { ids: ['open.first_messages'], for: 'hour' }),
      unchanged: () => h.redis.get(h.app.keys.configVersion()),
    },
    'POST /v1/admin/brakes/open': {
      actions: ['config.update'],
      prepare: async () => {
        await as(brakeEditor, 'POST', '/v1/admin/brakes/close', { ids: ['open.first_messages'], for: 'open' })();
        return as(brakeEditor, 'POST', '/v1/admin/brakes/open', { ids: ['open.first_messages'] });
      },
      unchanged: () => h.redis.get(h.app.keys.configVersion()),
    },
    'POST /v1/admin/changes/{id}/undo': {
      actions: ['config.update'],
      prepare: async () => {
        const closed = await as(brakeEditor, 'POST', '/v1/admin/brakes/close', { ids: ['open.campaigns'], for: 'three_hours' })();
        return as(brakeEditor, 'POST', `/v1/admin/changes/${closed.json<{ change: string }>().change}/undo`, { ids: ['open.campaigns'] });
      },
      unchanged: () => h.redis.get(h.app.keys.configVersion()),
    },
    'PUT /v1/admin/config/{key}': {
      actions: ['config.update'],
      prepare: async () => {
        const read = (await admin(h, '/v1/admin/config?keys=calls.enabled', undefined, { token: superadmin.accessToken })).json<{ items: { value: { audio: boolean; video: boolean }; version: string }[] }>();
        const item = read.items[0]!;
        return send('PUT', '/v1/admin/config/calls.enabled', { value: { ...item.value, audio: !item.value.audio }, baseVersion: item.version });
      },
    },
    'PUT /v1/admin/brand': {
      actions: ['config.update'],
      prepare: async () => {
        const read = (await admin(h, '/v1/admin/brand', undefined, { token: superadmin.accessToken })).json<{ version: string }>();
        const name = unique('Guard ');
        return send('PUT', '/v1/admin/brand', {
          baseVersion: read.version,
          appName: name,
          supportEmail: null,
          privacyUrl: null,
          termsUrl: null,
          guidelinesUrl: null,
          childSafetyUrl: null,
          deleteAccountUrl: null,
          welcomeImages: [],
        });
      },
    },
    'POST /v1/admin/review-accounts': {
      actions: ['auth.review_account_add'],
      prepare: async () => as(reviewEditor, 'POST', '/v1/admin/review-accounts', { phone: reviewNumber(), code: '135790', label: 'Guard' }),
    },
    'DELETE /v1/admin/review-accounts/{id}': {
      actions: ['auth.review_account_remove'],
      prepare: async () => {
        const added = await as(reviewEditor, 'POST', '/v1/admin/review-accounts', { phone: reviewNumber(), code: '135790', label: 'Guard' })();
        return as(reviewEditor, 'DELETE', `/v1/admin/review-accounts/${added.json<{ items: { id: string }[] }>().items.at(-1)!.id}`);
      },
    },
    'PUT /v1/admin/providers/{kind}': {
      actions: ['config.update'],
      prepare: async () => {
        const read = (await admin(h, '/v1/admin/providers', undefined, { token: superadmin.accessToken })).json<{ items: { kind: string; version: string }[] }>();
        const version = read.items.find((item) => item.kind === 'kavenegar')!.version;
        return send('PUT', '/v1/admin/providers/kavenegar', { kind: 'kavenegar', baseVersion: version, enabled: true, settings: { template: 'guard' }, secrets: { apiKey: unique('guard-key-') } });
      },
    },
    'DELETE /v1/admin/providers/{kind}': {
      actions: ['config.update'],
      prepare: async () => {
        const read = () => admin(h, '/v1/admin/providers', undefined, { token: superadmin.accessToken }).then((r) => r.json<{ items: { kind: string; version: string }[] }>().items.find((item) => item.kind === 'telnyx')!.version);
        const put = await send('PUT', '/v1/admin/providers/telnyx', { kind: 'telnyx', baseVersion: await read(), enabled: true, settings: { verifyProfileId: 'guard-profile-1' }, secrets: { apiKey: unique('guard-telnyx-') } })();
        if (put.statusCode !== 200) throw new Error(`telnyx ${put.statusCode}: ${put.body}`);
        return send('DELETE', '/v1/admin/providers/telnyx', { baseVersion: await read() });
      },
    },
    'POST /v1/admin/users/{id}/approve': {
      actions: ['profile.approve'],
      prepare: async () => send('POST', `/v1/admin/users/${(await person({ status: 2 })).publicUid}/approve`, { from: 'waiting' }),
    },
    'POST /v1/admin/users/{id}/needs-changes': {
      actions: ['profile.needs_changes'],
      prepare: async () => send('POST', `/v1/admin/users/${(await person({ status: 2 })).publicUid}/needs-changes`, { from: 'waiting', reasonText: 'Add a photo of your face.' }),
    },
    'POST /v1/admin/users/{id}/reject': {
      actions: ['profile.reject'],
      prepare: async () => send('POST', `/v1/admin/users/${(await person({ status: 2 })).publicUid}/reject`, { from: 'waiting', reasonText: 'Not a real person.' }),
    },
    'POST /v1/admin/storage/members': {
      actions: ['storage.member_create'],
      prepare: async () => send('POST', '/v1/admin/storage/members', s3Member()),
      unchanged: () => h.redis.lrange(h.app.keys.storageRecent(), 0, -1),
    },
    'PUT /v1/admin/storage/members/{id}': {
      actions: ['storage.member_update'],
      prepare: async () => {
        const member = await createStorage(h, superadmin.accessToken);
        return send('PUT', `/v1/admin/storage/members/${member.id}`, { baseVersion: member.version, secrets: { secretAccessKey: unique('guard-secret-') } });
      },
      unchanged: () => h.redis.lrange(h.app.keys.storageRecent(), 0, -1),
    },
    'POST /v1/admin/storage/members/{id}/test': {
      actions: ['storage.test'],
      prepare: async () => {
        const member = await createStorage(h, superadmin.accessToken);
        await snapshotHas(h, member.id);
        return send('POST', `/v1/admin/storage/members/${member.id}/test`, {});
      },
    },
    'PUT /v1/admin/storage/members/{id}/state': {
      actions: ['storage.member_on'],
      prepare: async () => {
        const member = await createStorage(h, superadmin.accessToken);
        await recordTest(h, member.id);
        const view = await storageMember(h, superadmin.accessToken, member.id);
        return send('PUT', `/v1/admin/storage/members/${member.id}/state`, { baseVersion: view.version, enabled: true, confirmName: member.name });
      },
      unchanged: () => h.redis.lrange(h.app.keys.storageRecent(), 0, -1),
    },
    'PUT /v1/admin/storage/members/{id}/backups': {
      actions: ['storage.member_backups'],
      prepare: async () => {
        const member = await createStorage(h, backupsEditor.accessToken);
        await recordTest(h, member.id);
        await db.sql.query(`UPDATE storage_members SET status = 2, ever_on = true WHERE id = $1`, [member.id]);
        const view = await storageMember(h, backupsEditor.accessToken, member.id);
        return as(backupsEditor, 'PUT', `/v1/admin/storage/members/${member.id}/backups`, { baseVersion: view.version, on: true });
      },
      // The announcement to the other processes follows the commit only.
      unchanged: () => h.redis.get(`${h.prefix}cfg:v`),
    },
    'POST /v1/admin/storage/members/{id}/resync': {
      actions: ['storage.resync'],
      prepare: async () => {
        const member = await createStorage(h, superadmin.accessToken);
        await recordTest(h, member.id);
        await db.sql.query(`UPDATE storage_members SET status = 2, ever_on = true WHERE id = $1`, [member.id]);
        return send('POST', `/v1/admin/storage/members/${member.id}/resync`, {});
      },
    },
    'POST /v1/admin/storage/members/{id}/remove': {
      actions: ['storage.remove'],
      prepare: async () => {
        const member = await createStorage(h, superadmin.accessToken);
        return send('POST', `/v1/admin/storage/members/${member.id}/remove`, { baseVersion: member.version, confirmName: member.name, mode: 'empty' });
      },
    },
    'POST /v1/admin/storage/members/{id}/mark': {
      actions: ['storage.mark_reset'],
      prepare: async () => {
        const member = await createStorage(h, superadmin.accessToken);
        const version = await recordTest(h, member.id, { ok: false, tested: false, steps: [{ step: 'marks', ok: false, ms: 10, code: 'mark_missing' }] });
        await setState(h, member.id, { mark_seen_version: version });
        const view = await storageMember(h, superadmin.accessToken, member.id);
        return send('POST', `/v1/admin/storage/members/${member.id}/mark`, { baseVersion: view.version, confirmName: member.name });
      },
      unchanged: () => h.redis.lrange(h.app.keys.storageRecent(), 0, -1),
    },

    // support
    'POST /v1/admin/tickets/{id}/messages': {
      // ticket.update: a retried send and close that closes the request now.
      actions: ['ticket.reply', 'ticket.note', 'ticket.update'],
      prepare: async () => send('POST', `/v1/admin/tickets/${await ticket()}/messages`, { body: 'Refunded.' }),
      unchanged: async () => supportEffects(),
    },
    'POST /v1/admin/users/{id}/tickets': {
      actions: ['ticket.start'],
      prepare: async () => as(peopleEditor, 'POST', `/v1/admin/users/${(await person()).publicUid}/tickets`, { body: 'Is everything fine?', clientId: randomUUID() }),
      unchanged: async () => supportEffects(),
    },
    'PATCH /v1/admin/tickets/{id}': {
      actions: ['ticket.update'],
      prepare: async () => send('PATCH', `/v1/admin/tickets/${await ticket()}`, { rev: 0, status: 'closed', category: 'bug' }),
      unchanged: async () => supportEffects(),
    },
    'PUT /v1/admin/support/settings': {
      actions: ['config.update'],
      prepare: async () => {
        const read = (await admin(h, '/v1/admin/support/settings', undefined, { token: superadmin.accessToken })).json<{ version: string; defaultHours: number }>();
        return send('PUT', '/v1/admin/support/settings', { baseVersion: read.version, defaultHours: read.defaultHours === 24 ? 23 : 24, categoryHours: { safety: 4 }, autoCloseDays: 7, maxOpen: 3 });
      },
    },
    'POST /v1/admin/support/replies': {
      actions: ['support_reply.create'],
      prepare: async () => send('POST', '/v1/admin/support/replies', { title: unique('Guard reply '), body: { en: 'Hi {name}' } }),
    },
    'PUT /v1/admin/support/replies/order': {
      actions: ['support_reply.order'],
      prepare: async () => {
        await as(peopleEditor, 'POST', '/v1/admin/support/replies', { title: unique('Guard reply '), body: { en: 'Hi' } })();
        await as(peopleEditor, 'POST', '/v1/admin/support/replies', { title: unique('Guard reply '), body: { en: 'Hi' } })();
        const { items } = (await admin(h, '/v1/admin/support/replies', undefined, { token: peopleEditor.accessToken })).json<{ items: { id: string }[] }>();
        return as(peopleEditor, 'PUT', '/v1/admin/support/replies/order', { order: items.map((item) => item.id).reverse() });
      },
    },
    'PATCH /v1/admin/support/replies/{id}': {
      actions: ['support_reply.update'],
      prepare: async () => {
        const created = await send('POST', '/v1/admin/support/replies', { title: unique('Guard reply '), body: { en: 'Hi' } })();
        return send('PATCH', `/v1/admin/support/replies/${created.json<{ reply: { id: string } }>().reply.id}`, { sort: 5 });
      },
    },
    'DELETE /v1/admin/support/replies/{id}': {
      actions: ['support_reply.delete'],
      prepare: async () => {
        const created = await send('POST', '/v1/admin/support/replies', { title: unique('Guard reply '), body: { en: 'Hi' } })();
        return send('DELETE', `/v1/admin/support/replies/${created.json<{ reply: { id: string } }>().reply.id}`);
      },
    },
    'POST /v1/admin/support/tags': {
      actions: ['support_tag.create'],
      prepare: async () => send('POST', '/v1/admin/support/tags', { name: unique('Guard tag ') }),
    },
    'PATCH /v1/admin/support/tags/{id}': {
      actions: ['support_tag.update'],
      prepare: async () => {
        const created = await send('POST', '/v1/admin/support/tags', { name: unique('Guard tag ') })();
        return send('PATCH', `/v1/admin/support/tags/${created.json<{ tag: { id: number } }>().tag.id}`, { active: false });
      },
    },

    // system
    'PUT /v1/admin/roles/{key}/permissions': {
      actions: ['role.update'],
      prepare: async () => {
        // A role of the guard's own with a signed-in holder: taking a permission away signs the holder out.
        await db.sql.query(`INSERT INTO admin_roles (id, key, names) VALUES (46, 'guard_role', '{"en": "Guard"}') ON CONFLICT (key) DO NOTHING`);
        await db.sql.query(`INSERT INTO admin_role_permissions (role_id, permission) VALUES (46, 'users.read'), (46, 'reports.read') ON CONFLICT DO NOTHING`);
        await h.app.adminAuth.roles.reload();
        await signIn(h, await seedAdmin(h, { roles: ['guard_role'] }));
        return send('PUT', '/v1/admin/roles/guard_role/permissions', { grants: ['users.read'], base: ['reports.read', 'users.read'] });
      },
    },
    'POST /v1/admin/system/dead-letters/delete': {
      actions: ['system.dead_letters_delete'],
      prepare: async () => {
        const id = await deadLetter(h, 'like', { id: `${Date.now()}-0`, fields: { id: '1', a: '2', t: '3', k: '1' } });
        return send('POST', '/v1/admin/system/dead-letters/delete', { stream: 'like', ids: [id] });
      },
      unchanged: () => h.redis.xlen(`${h.prefix}wb:like:dead`),
    },
    'POST /v1/admin/system/jobs/retry': {
      actions: ['system.jobs_retry'],
      prepare: async () => {
        await failJobs(h, 'photo', 'process', [unique('process.9')]);
        return send('POST', '/v1/admin/system/jobs/retry', { queue: 'photo', name: 'process' });
      },
      unchanged: async () => ({ failed: await h.redis.zrange(failedKey(h, 'photo'), '0', '-1'), waiting: await h.redis.lrange(`${h.prefix}bull:photo:wait`, '0', '-1') }),
    },
    'POST /v1/admin/system/jobs/remove': {
      actions: ['system.jobs_remove'],
      prepare: async () => {
        await failJobs(h, 'push', 'send', [unique('send.guard.')]);
        return send('POST', '/v1/admin/system/jobs/remove', { queue: 'push', name: 'send' });
      },
      unchanged: () => h.redis.zrange(failedKey(h, 'push'), '0', '-1'),
    },
    'POST /v1/admin/system/tasks/run': {
      actions: ['system.task_run'],
      prepare: async () => send('POST', '/v1/admin/system/tasks/run', { queue: 'maint', name: 'partitions' }),
    },
    'POST /v1/admin/system/alerts/mute': {
      actions: ['system.alert_mute'],
      prepare: async () => as(alertEditor, 'POST', '/v1/admin/system/alerts/mute', { kind: 'partitions', hours: 1 }),
      unchanged: () => h.redis.get(h.app.keys.alertMute('partitions')),
    },
    'POST /v1/admin/system/alerts/test': {
      actions: ['system.alert_test'],
      prepare: async () => as(alertEditor, 'POST', '/v1/admin/system/alerts/test', {}),
      unchanged: async () => alertMessages,
    },
    'PUT /v1/admin/system/crashes/{id}/solved': {
      // crash.reopen: the same with no build.
      actions: ['crash.solve', 'crash.reopen'],
      prepare: async () => {
        const fault = await row<{ id: string }>(
          db,
          `INSERT INTO app_faults (fingerprint, kind, place, first_seen_at, last_seen_at, first_build, last_build) VALUES (decode(md5($1), 'hex'), 1, 'a.b.c', now(), now(), 42, 42) RETURNING id::text AS id`,
          [unique('fault-')],
        );
        return as(alertEditor, 'PUT', `/v1/admin/system/crashes/${fault.id}/solved`, { build: 43 });
      },
    },
  };

  /**
   * Reads that write no audit row and no other record: a support request is
   * read by the team it was written to. They are GET routes, which
   * this guard does not cover; the list keeps them from becoming writes,
   * and from quietly gaining an audit row, without this file changing.
   */
  const UNAUDITED_READS = [
    'GET /v1/admin/tickets',
    'GET /v1/admin/tickets/{id}',
    'GET /v1/admin/tickets/{id}/messages',
    'GET /v1/admin/users/{id}/tickets',
  ] as const;

  /**
   * A person's conversations and message requests. They were in the list
   * above until 2026-12-30: whoever could open them left no trace. Now an
   * admin opens them first (`POST /v1/admin/users/{id}/chats/pass`, in
   * AUDITED_WRITES: the audit row is the pass), and a read without that row
   * is refused. The reads themselves still write nothing.
   */
  const READS_BEHIND_A_ROW = [
    'GET /v1/admin/users/{id}/chats',
    'GET /v1/admin/users/{id}/chats/{conversationId}',
    'GET /v1/admin/users/{id}/chat-requests',
  ] as const;

  it('keeps the unaudited reads to GET, and reading them writes no row anywhere; a person’s chats only after the row that opens them', async () => {
    const doc = (await h.app.inject({ method: 'GET', url: '/openapi.json' })).json<{ paths: Record<string, Record<string, unknown>> }>();
    for (const route of [...UNAUDITED_READS, ...READS_BEHIND_A_ROW]) {
      const [method, path] = route.split(' ') as [string, string];
      const methods = Object.keys(doc.paths[path] ?? {});
      expect(methods, route).toContain(method.toLowerCase());
      // Any other method on the same path is a write this guard holds to its audit row.
      for (const other of methods.filter((m) => m !== method.toLowerCase())) expect(Object.keys(AUDITED_WRITES), `${route}: ${other}`).toContain(`${other.toUpperCase()} ${path}`);
    }
    const subject = await person();
    const other = await person();
    const matchId = await seedMatch(h, subject.id, other.id);
    await db.sql.query(`INSERT INTO messages (match_id, id, sender_id, kind, body) VALUES ($1, $2, $3, 1, 'A message')`, [matchId, h.app.ids.nextId(), other.id]);
    await db.sql.query(`INSERT INTO message_requests (id, from_id, to_id, body) VALUES ($1, $2, $3, 'A request')`, [h.app.ids.nextId(), other.id, subject.id]);
    // A request with an answer the person has not read and a message the team has not read: reading it marks neither.
    const ticketId = h.app.ids.nextId();
    await db.sql.query(`INSERT INTO support_tickets (id, user_id, category, unread_by_user, unread_by_staff) VALUES ($1, $2, 2, true, true)`, [ticketId, subject.id]);
    await db.sql.query(`INSERT INTO support_messages (id, ticket_id, body) VALUES ($1, $2, 'The plan does not show.')`, [h.app.ids.nextId(), ticketId]);
    const chats = [
      `/v1/admin/users/${subject.publicUid}/chats`,
      `/v1/admin/users/${subject.publicUid}/chats/${matchId}`,
      `/v1/admin/users/${subject.publicUid}/chat-requests`,
    ];
    expect(chats).toHaveLength(READS_BEHIND_A_ROW.length);
    // Without the row nobody reads them, the owner included; the row that cannot be written opens nothing.
    const open = as(peopleEditor, 'POST', `/v1/admin/users/${subject.publicUid}/chats/pass`, { why: 'reason', note: 'The guard reads them.' });
    await refuseAudit(db, 'user.view_chats');
    expect((await open()).statusCode).toBe(500);
    await refuseAudit(db);
    for (const url of chats) expect((await admin(h, url, undefined, { token: peopleEditor.accessToken })).json(), url).toMatchObject({ status: 403, reason: 'chat_pass_needed' });
    expect((await open()).statusCode).toBe(201);
    const before = await digest();
    const queued = jobs.jobs.length;
    const published = realtime.published.length;
    for (const url of [
      ...chats,
      '/v1/admin/tickets',
      `/v1/admin/tickets/${ticketId}`,
      `/v1/admin/tickets/${ticketId}/messages`,
      `/v1/admin/users/${subject.publicUid}/tickets`,
    ]) {
      const res = await admin(h, url, undefined, { token: peopleEditor.accessToken });
      expect(res.statusCode, res.body).toBe(200);
    }
    expect(await digest()).toEqual(before);
    expect(jobs.jobs.length).toBe(queued);
    expect(realtime.published.length).toBe(published);
  });

  it('covers every admin write route, and names only actions the API writes', async () => {
    const doc = (await h.app.inject({ method: 'GET', url: '/openapi.json' })).json<{ paths: Record<string, Record<string, unknown>> }>();
    const writes = Object.entries(doc.paths)
      .filter(([path]) => path.startsWith('/v1/admin/') && !path.startsWith(SIGN_IN_PREFIX))
      .flatMap(([path, methods]) => Object.keys(methods).map((method) => `${method.toUpperCase()} ${path}`))
      .filter((route) => /^(POST|PUT|PATCH|DELETE) /.test(route))
      // Reads that take their search text in a body (no row is written): a phone, and part of a person's name in support.
      .filter((route) => route !== 'POST /v1/admin/device-bans/search' && route !== 'POST /v1/admin/tickets/search')
      // A password check that answers a passkey's options (its challenge is kept in Valkey, no row is written).
      .filter((route) => route !== 'POST /v1/admin/me/passkeys/options')
      // A CDN's test, a media store's test (a file of its own in the media store, deleted after; no row is written).
      .filter((route) => route !== 'POST /v1/admin/providers/cdn/check' && route !== 'POST /v1/admin/providers/media/{vendor}/check')
      .sort();
    expect(Object.keys(AUDITED_WRITES).sort()).toEqual(writes);
    for (const entry of Object.values(AUDITED_WRITES)) for (const action of entry.actions) expect(auditActions).toContain(action);
  });

  it.each(Object.keys(AUDITED_WRITES))('%s: a refused audit row leaves everything as it was', async (route) => {
    const entry = AUDITED_WRITES[route]!;
    const call = await entry.prepare();
    await refuseAudit(db, ...entry.actions);
    const before = await digest();
    const published = realtime.published.length;
    const disconnected = realtime.disconnected.length;
    const queued = jobs.jobs.length;
    const denied = await denyKeys();
    const outside = await entry.unchanged?.();
    const refused = await call();
    if (entry.refused) entry.refused(refused);
    else expect(refused.statusCode, refused.body).toBe(500);
    expect(await digest()).toEqual(before);
    expect(realtime.published.length).toBe(published);
    expect(realtime.disconnected.length).toBe(disconnected);
    expect(jobs.jobs.length).toBe(queued);
    expect(await denyKeys()).toBe(denied);
    if (entry.unchanged) expect(await entry.unchanged()).toEqual(outside);

    await refuseAudit(db);
    const since = (await row<{ id: string | null }>(db, 'SELECT max(id)::text AS id FROM audit_log')).id ?? '0';
    const done = await call();
    expect(done.statusCode, done.body).toBeLessThan(300);
    const written = await row<{ actions: string[] | null }>(db, `SELECT array_agg(DISTINCT action ORDER BY action) AS actions FROM audit_log WHERE id > $1::bigint`, [since]);
    expect(written.actions ?? []).toEqual(expect.arrayContaining([entry.actions[0]]));
  });

  /**
   * Second branches of routes the map above runs once: a flag's update (the
   * locked read, the new rev, the announcement) and a deck save that changes
   * several keys (one row per key). Refused, nothing moves and nothing is
   * announced; allowed, every row is written.
   */
  const BRANCHES: Record<string, { action: AuditAction; rows: number; prepare: () => Promise<Send> }> = {
    'PUT /v1/admin/flags/{key}, an update': {
      action: 'flag.update',
      rows: 1,
      prepare: async () => {
        const key = unique('guard.update');
        const res = await send('PUT', `/v1/admin/flags/${key}`, { description: 'Guard', enabled: false, percent: 10, rules: {} })();
        const rev = res.json<{ flag: { rev: number } }>().flag.rev;
        return send('PUT', `/v1/admin/flags/${key}`, { baseRev: rev, description: 'Guard, changed', enabled: true, percent: 60, rules: { stores: ['play'] } });
      },
    },
    'PUT /v1/admin/deck, several keys': {
      action: 'config.update',
      rows: 3,
      prepare: async () => {
        const read = (await admin(h, '/v1/admin/deck', undefined, { token: superadmin.accessToken })).json<{
          version: string;
          weights: Record<string, number>;
          trialWeights: Record<string, number> | null;
          refill: { queueSize: number; refillBelow: number; fetchLimit: number; maxIdleDays: number; idleSteps: number[] };
          passReturnDays: number;
          qualityPrior: number;
        }>();
        return send('PUT', '/v1/admin/deck', {
          baseVersion: read.version,
          weights: { ...read.weights, dist: read.weights['dist'] === 2 ? 3 : 2 },
          trialWeights: read.trialWeights,
          refill: { ...read.refill, refillBelow: read.refill.refillBelow === 30 ? 31 : 30 },
          passReturnDays: read.passReturnDays === 30 ? 32 : 30,
          qualityPrior: read.qualityPrior,
        });
      },
    },
  };

  it.each(Object.keys(BRANCHES))('%s: a refused audit row leaves everything as it was, the announcement included', async (name) => {
    const branch = BRANCHES[name]!;
    const call = await branch.prepare();
    await refuseAudit(db, branch.action);
    const before = await digest();
    const announced = await h.redis.get(h.app.keys.configVersion());
    const refused = await call();
    expect(refused.statusCode, refused.body).toBe(500);
    expect(await digest()).toEqual(before);
    expect(await h.redis.get(h.app.keys.configVersion())).toBe(announced);

    await refuseAudit(db);
    const since = (await row<{ id: string | null }>(db, 'SELECT max(id)::text AS id FROM audit_log')).id ?? '0';
    const done = await call();
    expect(done.statusCode, done.body).toBe(200);
    const written = await row<{ n: number }>(db, `SELECT count(*)::int AS n FROM audit_log WHERE id > $1::bigint AND action = $2`, [since, branch.action]);
    expect(written.n).toBe(branch.rows);
    expect(Number(await h.redis.get(h.app.keys.configVersion()))).toBeGreaterThan(Number(announced ?? 0));
  });
});
