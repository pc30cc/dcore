import { Readable } from 'node:stream';
import { HttpProblem } from '../lib/problem.js';
import type { FastifyPluginAsync } from 'fastify';

/**
 * Files the media host does not hold itself (`/media-pool<path>?exp&sig`):
 * kept in a store the panel chose, handed out by the same signed link. The
 * media host asks here for what is missing on its own disk, and for the
 * files of a conversation (`/private/…`) while they are kept elsewhere; the
 * link's signature is checked again, as anyone can call this address.
 */

/** A picture never changes under its name; its link expires. */
const SHOWN_CACHE = 'public, max-age=86400';
const PASSED = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified'] as const;
const RANGE = /^bytes=\d{0,12}-\d{0,12}$/;

export const mediaPoolRoutes: FastifyPluginAsync = async (app) => {
  app.get<{ Params: { '*': string }; Querystring: { exp?: string; sig?: string } }>(
    '/media-pool/*',
    { config: { pgBudget: 0, rateLimit: { max: 1_200, timeWindow: 60_000, keyGenerator: (request) => `media-pool:${request.clientIp ?? request.ip}` } }, schema: { hide: true } },
    async (request, reply) => {
      const homes = app.mediaHomes;
      const { exp, sig } = request.query;
      const named = typeof exp === 'string' && typeof sig === 'string' ? homes?.options.source?.keyOf(`/${request.params['*']}`, { exp, sig }) : null;
      // Everything is on the media host's own disk: what it misses is nowhere.
      if (!homes || !named || homes.options.routed.plan.others.length === 0) throw new HttpProblem('not_found');
      const inChat = named.startsWith('private/');
      const key = inChat ? named.slice('private/'.length) : named;
      const range = request.headers.range;
      const gone = new AbortController();
      reply.raw.on('close', () => gone.abort());
      const file = await homes.options.routed.openObject(inChat ? 'private' : 'media', key, { range: range && RANGE.test(range) ? range : undefined, signal: gone.signal });
      if (!file) throw new HttpProblem('not_found');
      for (const name of PASSED) {
        const value = file.headers.get(name);
        if (value) reply.header(name, value);
      }
      reply
        .status(file.status)
        .header('cache-control', inChat || file.status >= 400 ? 'private, no-store' : SHOWN_CACHE)
        .header('cross-origin-resource-policy', 'cross-origin')
        .header('x-content-type-options', 'nosniff');
      return reply.send(file.body ? Readable.fromWeb(file.body as Parameters<typeof Readable.fromWeb>[0]) : null);
    },
  );
};
