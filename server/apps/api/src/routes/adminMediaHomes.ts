import { rtcSettingsForUpdate, rtcSettingsValue, saveConfigWithAudit, statementCounter, withTransaction } from '@app/db';
import {
  MEDIA_HOMES_KEY,
  checkOrigin,
  mediaBackupActionSchema,
  mediaHomeActionSchema,
  mediaHomeCheckResultSchema,
  mediaHomeLocationSchemas,
  mediaHomePutSchema,
  mediaHomeSecretFields,
  mediaHomeSecretSchemas,
  mediaHomeVendorParam,
  mediaHomeVendors,
  mediaHomesOf,
  mediaHomesViewSchema,
  mediaRemoteVendorParam,
  type MediaHomeLocation,
  type MediaHomeSettings,
  type MediaHomeVendor,
  type MediaHomesView,
  type MediaRemoteVendor,
} from '@app/shared';
import { CdnUrlSigner, S3Storage, askMediaBackup, buildMediaHome, checkStorageEndpoint, mediaBackupStanding, mediaHomeHost, mediaHomeKeys, mediaHomeProgress, mediaHomeReady, newMediaHomeJob, openMediaSecrets, sealMediaSecrets, withoutEndSlashes, type MediaHomeProgress } from '@app/shared/server';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { adminWrite } from '../admin/audit.js';
import { settingsVersion } from '../admin/configRules.js';
import { adminConflict, fieldInvalid } from '../admin/problems.js';
import { nextId } from '../auth/sessions.js';
import { checkMediaHome } from '../services/mediaHomes.js';

/**
 * Where pictures, voices and videos are kept (`config.providers`, superadmin):
 *
 *   GET  /v1/admin/providers/media            every store and how it stands
 *   PUT  /v1/admin/providers/media/:vendor    its place and keys, once it passes its test
 *   POST /v1/admin/providers/media/backup     a backup or a restore, now (the worker makes it)
 *   POST /v1/admin/providers/media/:vendor/check   the test of what is saved
 *   POST /v1/admin/providers/media/:vendor/state   main, copy, stop, fill, forget
 *
 * Keys are sealed under PROVIDER_KEYS and never answered back, only the
 * names of those that are set.
 */

const TESTS = { max: 30, timeWindow: 60_000 };

export const adminMediaHomeRoutes: FastifyPluginAsyncZod = async (app) => {
  const guard = [app.requirePermission('config.providers'), app.requireMfa];
  const names = mediaHomeKeys(app.keys);
  const versionOf = (stored: unknown) => settingsVersion(stored ?? undefined, MEDIA_HOMES_KEY);

  const view = async (stored: unknown): Promise<MediaHomesView> => {
    const settings = mediaHomesOf(stored);
    const progress = await mediaHomeProgress(app.redis, app.keys, mediaHomeVendors);
    const { asked, state: backup } = await mediaBackupStanding(app.redis, app.keys);
    const own = app.mediaHomes?.options.routed.own;
    return {
      version: versionOf(stored),
      main: settings.main,
      available: app.mediaHomes?.options.routed.movable === true && app.providers.sealer !== null,
      homes: mediaHomeVendors.map((vendor) => {
        const { job, owed } = progress.get(vendor)!;
        const held = vendor === 'server' ? null : settings.stores[vendor];
        const copies = vendor === 'server' ? settings.keepOnServer : held?.copy === true;
        const known = vendor === 'server' || held !== undefined;
        return {
          vendor,
          state: !known ? 'none' : settings.main === vendor ? 'main' : copies ? 'copy' : job?.kind === 'empty' && job.doneAt === null ? 'leaving' : 'saved',
          location: held?.location ?? null,
          set: held?.set ?? [],
          job: known && job ? { kind: job.kind, seen: job.seen, moved: job.moved, error: job.error, done: job.doneAt !== null } : null,
          owed: known ? owed : 0,
          ready: known && copies && settings.main !== vendor && mediaHomeReady(progress.get(vendor), settings.main),
        } as const;
      }),
      own: own
        ? {
            endpoint: app.config.storage?.endpoint ?? null,
            servedFrom: app.mediaHomes?.options.source?.origin ?? null,
            mediaBucket: own.buckets.media,
            privateBucket: own.buckets.private,
            path: backup.paths.store,
          }
        : null,
      backup: own
        ? { running: backup.running, last: backup.last, restored: backup.restored, error: backup.error, path: backup.paths.backup, asked, keepDays: app.config.storagePool.backupKeepDays }
        : null,
    };
  };

  /** What only a deployment whose media host signs its links, and that can seal keys, has. */
  function parts() {
    const homes = app.mediaHomes;
    const { sealer } = app.providers;
    if (!homes || !homes.options.routed.movable || !sealer) throw adminConflict('media_unavailable', 'This deployment cannot keep its files elsewhere: no signed media host, or no PROVIDER_KEYS.');
    return { homes, sealer };
  }

  async function check(request: FastifyRequest, vendor: MediaRemoteVendor, location: unknown, secrets: Record<string, string>) {
    const { homes } = parts();
    const { fetch, allowInsecure } = homes.options;
    await homes.options.refresh?.();
    const home = buildMediaHome(vendor, location, secrets, { fetch, copy: false, allowInsecure });
    if (!home) throw adminConflict('media_unreadable', 'The saved settings of this store cannot be read; enter them again.');
    const pullUrl = vendor === 'bunny' ? (location as MediaHomeLocation<'bunny'>).pullUrl : null;
    const direct = pullUrl && secrets.tokenKey ? new CdnUrlSigner({ baseUrl: pullUrl, signingKey: secrets.tokenKey, scheme: 'bunny' }) : null;
    const { store } = home;
    return checkMediaHome(home, {
      direct,
      fetch,
      // What anyone could ask an S3 store for; a storage zone has no address without its password.
      openUrl: (bucket, key) => (store instanceof S3Storage ? store.objectUrl(bucket, key).toString() : null),
      log: request.log,
    });
  }

  /** Saves what `change` makes of the stored settings; the stores follow in this process at once. */
  async function save(request: FastifyRequest, baseVersion: string, detail: Record<string, unknown>, change: (settings: MediaHomeSettings) => Promise<MediaHomeSettings> | MediaHomeSettings): Promise<MediaHomesView> {
    const { principal } = request;
    const next = await withTransaction(app.pg, async (tx) => {
      const stored = await rtcSettingsForUpdate(tx, MEDIA_HOMES_KEY);
      if (versionOf(stored) !== baseVersion) throw adminConflict('settings_changed', 'The stores were changed meanwhile; load them again and save from there.');
      const changed = await change(mediaHomesOf(stored));
      await saveConfigWithAudit(tx, MEDIA_HOMES_KEY, changed, {
        auditId: nextId(app),
        adminId: principal && /^[1-9][0-9]{0,8}$/.test(principal.subject) ? Number(principal.subject) : null,
        sessionId: principal && /^[1-9][0-9]{0,18}$/.test(principal.sessionId) ? principal.sessionId : null,
        ip: request.clientIp,
        detail,
      });
      return changed;
    });
    if (!(await app.cfg.announce())) request.log.warn('media stores: saved; the announcement to the other processes is retried in the background');
    await statementCounter.detached(() => app.cfg.reload());
    request.log.info(detail, 'media stores saved');
    return view(next);
  }

  app.get(
    '/v1/admin/providers/media',
    { preHandler: guard, config: { pgBudget: 1 }, schema: { tags: ['admin'], summary: 'Where pictures, voices and videos are kept', response: { 200: mediaHomesViewSchema } } },
    async () => view(await rtcSettingsValue(app.pg, MEDIA_HOMES_KEY)),
  );

  app.post(
    '/v1/admin/providers/media/backup',
    {
      preHandler: guard,
      config: { pgBudget: 2, rateLimit: TESTS },
      schema: { tags: ['admin'], summary: 'Back the pictures, voices and videos up now, or bring the lost ones back', body: mediaBackupActionSchema, response: { 200: mediaHomesViewSchema } },
    },
    async (request) => {
      const { action } = request.body;
      if (!app.mediaHomes) throw adminConflict('media_unavailable', 'This deployment has no store of its own.');
      await adminWrite(app, request, async (_tx, trail) => trail.record({ action: action === 'backup' ? 'media.backup' : 'media.restore', target: 'storage' }), { beforeCommit: () => askMediaBackup(app.redis, app.keys, action) });
      return view(await rtcSettingsValue(app.pg, MEDIA_HOMES_KEY));
    },
  );

  app.put(
    '/v1/admin/providers/media/:vendor',
    {
      preHandler: guard,
      config: { pgBudget: 3, rateLimit: TESTS },
      schema: { tags: ['admin'], summary: 'A store: its place and keys (once it passes its test)', params: mediaRemoteVendorParam, body: mediaHomePutSchema, response: { 200: mediaHomesViewSchema } },
    },
    async (request) => {
      const { vendor } = request.params;
      const { sealer, homes } = parts();
      const before = mediaHomesOf(await rtcSettingsValue(app.pg, MEDIA_HOMES_KEY)).stores[vendor];
      const location = placeOf(vendor, request.body.location, homes.options.allowInsecure === true);
      const kept = before ? (openMediaSecrets(sealer, vendor, before.secrets) ?? {}) : {};
      const known = mediaHomeSecretFields[vendor] as readonly string[];
      const secrets: Record<string, string> = {};
      // Kept keys go only where they went before.
      const sameHost = before !== undefined && hostOf(vendor, before.location) === mediaHomeHost(vendor, location);
      for (const name of known) {
        const typed = request.body.secrets[name];
        const value = typed === undefined ? (sameHost ? kept[name] : undefined) : typed;
        if (typeof value === 'string' && value.trim() !== '') secrets[name] = value.trim();
      }
      const parsed = mediaHomeSecretSchemas[vendor].safeParse(secrets);
      if (!parsed.success) {
        const field = String(parsed.error.issues[0]?.path[0] ?? known[0]);
        throw fieldInvalid(`/secrets/${field}`, secrets[field] === undefined ? 'empty' : 'invalid', 'This key is missing or not one.');
      }
      if (vendor === 'bunny' && (location as MediaHomeLocation<'bunny'>).pullUrl !== null && secrets.tokenKey === undefined) {
        throw fieldInvalid('/secrets/tokenKey', 'empty', 'A pull zone is used only with its token authentication key.');
      }
      const result = await check(request, vendor, location, secrets);
      if (result.problem !== null) throw adminConflict('media_failed', 'The store did not pass its test; nothing was changed.', { problem: result.problem });

      const moved = before !== undefined && placeKey(vendor, before.location) !== placeKey(vendor, location);
      return save(request, request.body.baseVersion, { changed: [vendor], vendor, moved, set: Object.keys(secrets) }, async (settings) => {
        const held = settings.stores[vendor];
        if (moved && held && (settings.main === vendor || held.copy)) throw adminConflict('media_in_use', 'The store holds files: it cannot be pointed at another place while it is in use.');
        if (moved || !held) await forgetProgress(vendor);
        return {
          ...settings,
          stores: { ...settings.stores, [vendor]: { location: location as Record<string, unknown>, secrets: sealMediaSecrets(sealer, vendor, secrets), set: Object.keys(secrets), copy: held?.copy ?? false, leaving: false } },
        };
      });
    },
  );

  app.post(
    '/v1/admin/providers/media/:vendor/check',
    {
      preHandler: guard,
      config: { pgBudget: 1, rateLimit: TESTS },
      schema: { tags: ['admin'], summary: 'Test a saved store with files of its own', params: mediaRemoteVendorParam, body: z.strictObject({}), response: { 200: mediaHomeCheckResultSchema } },
    },
    async (request) => {
      const { vendor } = request.params;
      const { sealer } = parts();
      const held = mediaHomesOf(await rtcSettingsValue(app.pg, MEDIA_HOMES_KEY)).stores[vendor];
      if (!held) throw adminConflict('media_unreadable', 'This store is not set up.');
      return check(request, vendor, held.location, openMediaSecrets(sealer, vendor, held.secrets) ?? {});
    },
  );

  app.post(
    '/v1/admin/providers/media/:vendor/state',
    {
      preHandler: guard,
      config: { pgBudget: 2, rateLimit: TESTS },
      schema: { tags: ['admin'], summary: 'Make a store the main one, a copy, or nothing', params: mediaHomeVendorParam, body: mediaHomeActionSchema, response: { 200: mediaHomesViewSchema } },
    },
    async (request) => {
      const { vendor } = request.params;
      const { action, baseVersion } = request.body;
      parts();
      return save(request, baseVersion, { changed: [vendor], vendor, action }, async (settings) => {
        const held = vendor === 'server' ? null : settings.stores[vendor];
        if (held === undefined) throw adminConflict('media_unreadable', 'This store is not set up.');
        const isMain = settings.main === vendor;
        const copies = vendor === 'server' ? settings.keepOnServer : held!.copy;
        const withCopy = (from: MediaHomeSettings, of: MediaHomeVendor, copy: boolean): MediaHomeSettings => {
          if (of === 'server') return { ...from, keepOnServer: copy };
          const one = from.stores[of];
          return one ? { ...from, stores: { ...from.stores, [of]: { ...one, copy } } } : from;
        };
        switch (action) {
          case 'main': {
            if (isMain) return settings;
            const progress = await mediaHomeProgress(app.redis, app.keys, mediaHomeVendors);
            if (!copies || !mediaHomeReady(progress.get(vendor), settings.main)) throw adminConflict('media_not_ready', 'The store does not hold every file yet.');
            // Every store that was whole stays so: the new main one holds the same files.
            for (const [other, state] of progress) await carry(other, state, settings.main, vendor);
            await app.redis.set(names.job(settings.main), JSON.stringify(newMediaHomeJob('fill', vendor, true)));
            return { ...withCopy(withCopy(settings, settings.main, true), vendor, true), main: vendor };
          }
          case 'copy':
          case 'fill':
            if (isMain || (action === 'fill' && !copies)) throw adminConflict('media_in_use', 'The main store is not a copy of itself.');
            if (action === 'copy' && copies) return settings;
            await app.redis.set(names.job(vendor), JSON.stringify(newMediaHomeJob('fill', settings.main)));
            return withCopy(settings, vendor, true);
          case 'stop':
            if (isMain) throw adminConflict('media_in_use', 'The main store cannot be stopped: make another one the main store first.');
            if (!copies) return settings;
            await app.redis.set(names.job(vendor), JSON.stringify(newMediaHomeJob('empty', settings.main)));
            return withCopy(settings, vendor, false);
          case 'forget': {
            if (isMain || copies || vendor === 'server') throw adminConflict('media_in_use', 'Only a store that is not in use can be forgotten.');
            await forgetProgress(vendor);
            const stores = { ...settings.stores };
            delete stores[vendor];
            return { ...settings, stores };
          }
        }
      });
    },
  );

  async function forgetProgress(vendor: MediaHomeVendor): Promise<void> {
    await app.redis.del(names.job(vendor), names.owed(vendor));
  }

  /** A store's finished filling counts for the new main store; one under way goes on, reading from it. */
  async function carry(vendor: MediaHomeVendor, state: MediaHomeProgress, from: MediaHomeVendor, to: MediaHomeVendor): Promise<void> {
    if (vendor === to || vendor === from || state.job?.kind !== 'fill' || state.job.main !== from) return;
    await app.redis.set(names.job(vendor), JSON.stringify({ ...state.job, main: to }));
  }
};

/** A store's place as typed, or the field that is wrong. */
function placeOf(vendor: MediaRemoteVendor, typed: Record<string, unknown>, allowInsecure: boolean): MediaHomeLocation<MediaRemoteVendor> {
  const parsed = mediaHomeLocationSchemas[vendor].safeParse(typed);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? '');
    const value = typed[field];
    throw fieldInvalid(`/location/${field}`, value === undefined || value === null || value === '' ? 'empty' : 'invalid', 'This part of the place is missing or not valid.');
  }
  const location = parsed.data;
  if (location.mediaBucket === location.privateBucket) throw fieldInvalid('/location/privateBucket', 'duplicate', 'What is sent in conversations needs a place of its own.');
  if ('endpoint' in location) {
    try {
      location.endpoint = withoutEndSlashes(checkStorageEndpoint(location.endpoint, { allowInsecure }).toString());
    } catch {
      throw fieldInvalid('/location/endpoint', 'invalid', 'This is not an https address a store can be at.');
    }
  }
  if ('pullUrl' in location && location.pullUrl !== null) {
    const text = location.pullUrl.trim();
    const checked = checkOrigin(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`, { allowIpHosts: false });
    if (!checked.ok) throw fieldInvalid('/location/pullUrl', checked.code, checked.message);
    location.pullUrl = checked.value;
  }
  return location;
}

function hostOf(vendor: MediaRemoteVendor, location: unknown): string | null {
  const read = mediaHomeLocationSchemas[vendor].safeParse(location);
  return read.success ? mediaHomeHost(vendor, read.data) : null;
}

/** Where the files are, whatever they are handed out by. */
function placeKey(vendor: MediaRemoteVendor, location: unknown): string {
  const { mediaBucket, privateBucket } = location as { mediaBucket?: string; privateBucket?: string };
  return JSON.stringify([hostOf(vendor, location), mediaBucket, privateBucket]);
}
