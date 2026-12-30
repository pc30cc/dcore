import { pictureFileSchema } from '@app/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { HttpProblem } from '../lib/problem.js';

/**
 *   GET /v1/pictures/{hash}.webp   a picture of the panel's library (`adminPictures.ts`)
 *
 * For everyone and for good: its name is its content's.
 */

const FILES_PER_MINUTE = 240;
const KEPT_FOR_GOOD = 'public, max-age=31536000, immutable';

export const pictureRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/v1/pictures/:file',
    {
      config: {
        pgBudget: 1,
        rateLimit: { max: FILES_PER_MINUTE, timeWindow: 60_000 },
        // An image loader and the panel's pages ask for it, not the app's own requests.
        client: { header: 'none', minVersion: false, maintenance: false },
      },
      schema: { tags: ['config'], summary: "One of the panel's pictures", params: z.object({ file: pictureFileSchema }) },
    },
    async (request, reply) => {
      const hash = request.params.file.slice(0, 32);
      const etag = `"${hash}"`;
      const data = await app.pictures.get(hash);
      if (!data) {
        // Not kept by anyone in front: the same picture may be added again.
        reply.header('cache-control', 'no-store');
        throw new HttpProblem('not_found', { detail: 'No such picture.' });
      }
      reply.header('cache-control', KEPT_FOR_GOOD).header('etag', etag).header('cross-origin-resource-policy', 'cross-origin').header('x-content-type-options', 'nosniff');
      if (request.headers['if-none-match'] === etag) return reply.code(304).send();
      return reply.type('image/webp').send(data);
    },
  );
};
