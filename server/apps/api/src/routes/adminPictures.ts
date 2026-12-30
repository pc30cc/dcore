import {
  pictureDelete,
  pictureForUpdate,
  pictureInsert,
  pictureList,
  pictureRename,
  type AppPictureRow,
} from '@app/db';
import {
  PICTURE_LIMITS,
  adminPictureListSchema,
  adminPictureParamsSchema,
  adminPictureRenameSchema,
  adminPictureResultSchema,
  adminPictureUploadQuerySchema,
  adminPictureUploadResultSchema,
  picturePath,
  pictureUploadMimes,
  wireTime,
  type AdminFieldCode,
  type AdminPicture,
} from '@app/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { actorOf, adminWrite } from '../admin/audit.js';
import { adminConflict, fieldInvalid } from '../admin/problems.js';
import { adminRefOf } from '../admin/refs.js';
import { HttpProblem } from '../lib/problem.js';
import { PictureError, preparePicture, type PictureRefusal, type PreparedPicture } from '../services/pictures.js';

/**
 * The pictures the panel puts into the app (served by `pictures.ts`):
 *
 *   GET    /v1/admin/pictures         content.read   every picture, and the settings that show it
 *   POST   /v1/admin/pictures?name=   content.write  the file as the request's body
 *   PATCH  /v1/admin/pictures/{id}    content.write  its name in the panel
 *   DELETE /v1/admin/pictures/{id}    content.write  while no setting shows it
 */

const REFUSALS: Readonly<Record<PictureRefusal, readonly [AdminFieldCode, string]>> = {
  format: ['picture_format', 'A JPEG, PNG or WebP picture.'],
  unreadable: ['picture_unreadable', 'The picture could not be opened.'],
  too_large: ['picture_too_large', 'The picture has too many pixels.'],
  too_small: ['picture_too_small', `The picture is smaller than ${PICTURE_LIMITS.minSide} pixels.`],
};

const notFound = (): HttpProblem => new HttpProblem('not_found', { detail: 'No such picture.' });

function pictureOf(row: AppPictureRow): AdminPicture {
  return {
    id: row.id,
    path: picturePath(row.hash),
    name: row.name,
    width: row.width,
    height: row.height,
    bytes: row.bytes,
    blurhash: row.blurhash,
    usedBy: row.usedBy,
    createdAt: wireTime(row.createdAtMs),
    createdBy: adminRefOf(row.createdBy),
  };
}

export const adminPictureRoutes: FastifyPluginAsyncZod = async (app) => {
  // Inside this plugin only: a picture is a body here and nowhere else.
  app.addContentTypeParser([...pictureUploadMimes], { parseAs: 'buffer', bodyLimit: PICTURE_LIMITS.uploadBytes }, (_request, body, done) => done(null, body));

  const tags = ['admin'];
  const read = app.requirePermission('content.read');
  const write = app.requirePermission('content.write');

  app.get(
    '/v1/admin/pictures',
    {
      preHandler: read,
      config: { pgBudget: 1 },
      schema: { tags, summary: "The panel's pictures for the app, the newest first", response: { 200: adminPictureListSchema } },
    },
    async (_request, reply) => {
      const rows = await pictureList(app.pg, PICTURE_LIMITS.max);
      reply.header('cache-control', 'no-store');
      return { items: rows.map(pictureOf), max: PICTURE_LIMITS.max };
    },
  );

  // One at a time in this process: each takes a second or two of a processor the phones share.
  let turn: Promise<unknown> = Promise.resolve();
  const prepare = (input: Buffer): Promise<PreparedPicture> => {
    const mine = turn.then(() => preparePicture(input));
    turn = mine.catch(() => undefined);
    return mine;
  };

  app.post(
    '/v1/admin/pictures',
    {
      preHandler: write,
      bodyLimit: PICTURE_LIMITS.uploadBytes,
      // The insert, the row as it is listed, the audit row.
      config: { pgBudget: 3 },
      schema: {
        tags,
        summary: 'Add a picture (the body: a JPEG, PNG or WebP file)',
        querystring: adminPictureUploadQuerySchema,
        response: { 200: adminPictureUploadResultSchema, 201: adminPictureUploadResultSchema },
      },
    },
    async (request, reply) => {
      const input: unknown = request.body;
      if (!Buffer.isBuffer(input) || input.length === 0) throw fieldInvalid('', ...REFUSALS.format);
      const prepared = await prepare(input).catch((error: unknown) => {
        throw error instanceof PictureError ? fieldInvalid('', ...REFUSALS[error.reason]) : error;
      });
      const { name } = request.query;
      const { outcome, row } = await adminWrite(app, request, async (tx, trail) => {
        const made = await pictureInsert(tx, { ...prepared, name }, actorOf(request).adminId, PICTURE_LIMITS.max);
        if (made.outcome === 'added' && made.row) {
          const { width, height, bytes } = made.row;
          trail.record({ action: 'picture.add', target: 'picture', targetId: made.row.id, detail: { name, path: picturePath(prepared.hash), width, height, bytes } });
        } else {
          trail.unchanged();
        }
        return made;
      });
      if (!row) throw adminConflict('pictures_full', `At most ${PICTURE_LIMITS.max} pictures are kept; delete one that is not used.`);
      return reply.code(outcome === 'added' ? 201 : 200).send({ picture: pictureOf(row), added: outcome === 'added' });
    },
  );

  app.patch(
    '/v1/admin/pictures/:id',
    {
      preHandler: write,
      // The locked read, the name, the audit row.
      config: { pgBudget: 3 },
      schema: { tags, summary: "Change a picture's name in the panel", params: adminPictureParamsSchema, body: adminPictureRenameSchema, response: { 200: adminPictureResultSchema } },
    },
    async (request) => {
      const { name } = request.body;
      const row = await adminWrite(app, request, async (tx, trail) => {
        const before = await pictureForUpdate(tx, request.params.id);
        if (!before) throw notFound();
        if (before.name === name) {
          trail.unchanged();
          return before;
        }
        await pictureRename(tx, before.id, name);
        trail.record({ action: 'picture.rename', target: 'picture', targetId: before.id, detail: { before: { name: before.name }, after: { name } } });
        return { ...before, name };
      });
      return { picture: pictureOf(row) };
    },
  );

  app.delete(
    '/v1/admin/pictures/:id',
    {
      preHandler: write,
      // The locked read, the delete, the audit row.
      config: { pgBudget: 3 },
      schema: { tags, summary: 'Delete a picture no setting shows', params: adminPictureParamsSchema },
    },
    async (request, reply) => {
      const gone = await adminWrite(app, request, async (tx, trail) => {
        const row = await pictureForUpdate(tx, request.params.id);
        if (!row) throw notFound();
        // Asked again by the delete itself: a setting saved while this one waited for the row is seen here.
        const usedBy = await pictureDelete(tx, row.id);
        if (usedBy.length > 0) throw adminConflict('picture_in_use', `The picture is shown by: ${usedBy.join(', ')}.`);
        trail.record({ action: 'picture.delete', target: 'picture', targetId: row.id, detail: { name: row.name, path: picturePath(row.hash) } });
        return row;
      });
      app.pictures.forget(gone.hash);
      return reply.code(204).send();
    },
  );
};
