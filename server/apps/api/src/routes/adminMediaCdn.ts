import { rtcSettingsForUpdate, rtcSettingsValue, saveConfigWithAudit, statementCounter, withTransaction } from '@app/db';
import {
  MEDIA_CDN_KEY,
  checkOrigin,
  mediaCdnCheckResultSchema,
  mediaCdnCheckSchema,
  mediaCdnPutSchema,
  mediaCdnViewSchema,
  type MediaCdnCheckResult,
  type MediaCdnSettings,
  type MediaCdnView,
} from '@app/shared';
import { OutboundGuard, openCdnKey, sealCdnKey, type CdnPurge } from '@app/shared/server';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { settingsVersion } from '../admin/configRules.js';
import { adminConflict, fieldInvalid } from '../admin/problems.js';
import { nextId } from '../auth/sessions.js';
import { checkMediaCdn, mediaCdnOf } from '../services/mediaCdn.js';

/**
 * The CDN in front of the media host (`config.providers`, superadmin):
 *
 *   GET  /v1/admin/providers/cdn         the settings and the host a CDN pulls from
 *   PUT  /v1/admin/providers/cdn         on (only after the test below passed) or off
 *   POST /v1/admin/providers/cdn/check   the test alone
 *
 * A CDN pulls by the links' own signature, which the media host checks. The
 * one secret, kept sealed, is the service's key that empties its cache of a
 * deleted file.
 */

export interface AdminMediaCdnOptions {
  /** Replaces the guarded fetch of the test (tests). */
  fetch?: typeof fetch | undefined;
}

/** For the log: never the key, even sealed. */
const shownOf = ({ provider, origin, purge }: MediaCdnSettings) => ({ provider, origin, purges: purge !== null });

const TESTS = { max: 30, timeWindow: 60_000 };

/** What was typed (`cdn.example.com` or its https address) as an origin. */
function originOf(typed: string | null): string {
  const text = (typed ?? '').trim();
  const checked = checkOrigin(text === '' || /^[a-z]+:\/\//i.test(text) ? text : `https://${text}`, { allowIpHosts: false });
  if (!checked.ok) throw fieldInvalid('/origin', checked.code, checked.message);
  return checked.value;
}

export const adminMediaCdnRoutes: FastifyPluginAsyncZod<AdminMediaCdnOptions> = async (app, options) => {
  const guard = [app.requirePermission('config.providers'), app.requireMfa];
  const versionOf = (stored: unknown) => settingsVersion(stored ?? undefined, MEDIA_CDN_KEY);
  const viewOf = (stored: unknown): MediaCdnView => {
    const { provider, origin, purge } = mediaCdnOf(stored);
    return { provider, origin, purges: purge !== null, zoneId: purge?.zoneId ?? null, source: app.mediaCdn.source?.origin ?? null, version: versionOf(stored) };
  };

  async function check(request: FastifyRequest, origin: string, purge: Omit<CdnPurge, 'urls'> | null = null): Promise<MediaCdnCheckResult> {
    const store = app.media;
    const { source } = app.mediaCdn;
    if (!store || !source) throw adminConflict('cdn_unavailable', 'This deployment has no media host a CDN can stand in front of.');
    const input = { store, source, origin, purge, log: request.log };
    if (options.fetch) return checkMediaCdn({ ...input, fetch: options.fetch });
    const outbound = new OutboundGuard();
    await outbound.refreshBlocked();
    const guarded = outbound.fetch();
    try {
      return await checkMediaCdn({ ...input, fetch: guarded as typeof fetch });
    } finally {
      await guarded.close();
    }
  }

  app.get(
    '/v1/admin/providers/cdn',
    { preHandler: guard, config: { pgBudget: 1 }, schema: { tags: ['admin'], summary: 'The CDN of pictures, voices and videos', response: { 200: mediaCdnViewSchema } } },
    async () => viewOf(await rtcSettingsValue(app.pg, MEDIA_CDN_KEY)),
  );

  app.post(
    '/v1/admin/providers/cdn/check',
    {
      preHandler: guard,
      config: { pgBudget: 0, rateLimit: TESTS },
      schema: { tags: ['admin'], summary: 'Test a CDN with a file of its own', body: mediaCdnCheckSchema, response: { 200: mediaCdnCheckResultSchema } },
    },
    async (request) => check(request, originOf(request.body.origin)),
  );

  app.put(
    '/v1/admin/providers/cdn',
    {
      preHandler: guard,
      config: { pgBudget: 3, rateLimit: TESTS },
      schema: { tags: ['admin'], summary: 'Turn the CDN on (once it passes its test) or off', body: mediaCdnPutSchema, response: { 200: mediaCdnViewSchema } },
    },
    async (request) => {
      const { provider, baseVersion } = request.body;
      const empty = (request.body.origin ?? '').trim() === '';
      const before = mediaCdnOf(await rtcSettingsValue(app.pg, MEDIA_CDN_KEY));
      const { sealer } = app.providers;
      const typed = request.body.purgeKey;
      // A key kept from before serves the same service only.
      const kept = typed === undefined && before.provider === provider ? before.purge : null;
      const zoneId = provider === 'cloudflare' ? (request.body.zoneId ?? kept?.zoneId ?? null) : null;
      if (typed && !sealer) throw adminConflict('media_unavailable', 'No PROVIDER_KEYS: a key cannot be kept.');
      if (provider === 'cloudflare' && (typed || kept) && zoneId === null) throw fieldInvalid('/zoneId', 'empty', 'Cloudflare needs the zone id with its key.');
      const purge = typed && sealer ? { key: sealCdnKey(sealer, typed), zoneId } : kept ? { key: kept.key, zoneId } : null;
      const next: MediaCdnSettings = { provider, origin: provider === 'off' && empty ? null : originOf(request.body.origin), purge };
      if (provider !== 'off') {
        const key = typed ?? (purge && sealer ? openCdnKey(sealer, purge.key) : null);
        const result = await check(request, next.origin!, key ? { provider, key, zoneId } : null);
        if (result.problem !== null) throw adminConflict('cdn_failed', 'The CDN did not pass its test; nothing was changed.', { problem: result.problem });
      }
      const { principal } = request;
      await withTransaction(app.pg, async (tx) => {
        const stored = await rtcSettingsForUpdate(tx, MEDIA_CDN_KEY);
        if (versionOf(stored) !== baseVersion) throw adminConflict('settings_changed', 'The CDN was changed meanwhile; load it again and save from there.');
        await saveConfigWithAudit(tx, MEDIA_CDN_KEY, next, {
          auditId: nextId(app),
          adminId: principal && /^[1-9][0-9]{0,8}$/.test(principal.subject) ? Number(principal.subject) : null,
          sessionId: principal && /^[1-9][0-9]{0,18}$/.test(principal.sessionId) ? principal.sessionId : null,
          ip: request.clientIp,
          detail: { changed: ['provider', 'origin'], before: shownOf(mediaCdnOf(stored)), after: shownOf(next) },
        });
      });
      if (!(await app.cfg.announce())) request.log.warn('cdn: saved; the announcement to the other processes is retried in the background');
      await statementCounter.detached(() => app.cfg.reload());
      request.log.info({ provider }, 'media cdn saved');
      return viewOf(next);
    },
  );
};
