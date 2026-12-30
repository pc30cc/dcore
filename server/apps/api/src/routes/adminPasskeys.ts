import { adminPasskeyList, adminPasskeyRemove, adminPasskeyRename, adminPasswordHash } from '@app/db';
import {
  adminAccessTokenSchema,
  adminMfaRequestSchema,
  adminPasskeyAddRequestSchema,
  adminPasskeyCreationOptionsSchema,
  adminPasskeyListSchema,
  adminPasskeyOptionsRequestSchema,
  adminPasskeyRemoveRequestSchema,
  adminPasskeyRenameRequestSchema,
  adminPasskeyRequestOptionsSchema,
  adminPasskeySchema,
  adminPasskeySignInRequestSchema,
  idSchema,
} from '@app/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { adminWrite } from '../admin/audit.js';
import {
  adminPasskeyAdd,
  adminPasskeyAddOptions,
  adminPasskeySignIn,
  adminPasskeySignInOptions,
  listRpIdOf,
  passkeyView,
  wrongCurrentPassword,
} from '../admin/passkeys.js';
import { HttpProblem } from '../lib/problem.js';
import { adminIdOf } from './adminAuth.js';

/**
 * Admin passkeys (`admin/passkeys.ts`): the sign-in's passkey step
 * (`/v1/admin/auth/passkey*`, with the password step's ticket) and the
 * signed-in admin's own passkeys (`/v1/admin/me/passkeys*`, at most 10).
 *
 * Budgets: sign-in options 1 read; sign-in 1 read, then a failure count
 * (or a transaction of 2: a copy's count and its audit row) or a transaction
 * of 2 (the sign-in and its audit row); list 1; add options 1; add a
 * transaction of 3 (the handle under the row's lock, the counted insert, the
 * audit row); rename a transaction of 2; remove 1 read and a transaction of 2.
 *
 * The own routes are limited per admin like a password change (10 an hour):
 * the ones that check the current password (options, remove) share the
 * password change's own count, the others (add, rename) have one of their own.
 */

const passkeyParams = z.object({ id: idSchema });

async function takeOwnLimit(app: FastifyInstance, adminId: number, name: 'admin_password' | 'admin_passkey'): Promise<void> {
  let verdict;
  try {
    verdict = await app.limits.take([{ name, key: app.keys.signInIpLimit(name, String(adminId)), cap: 10, windowMs: 3_600_000 }]);
  } catch (error) {
    throw new HttpProblem('service_unavailable', { detail: 'Try again in a moment.', headers: { 'retry-after': '30' }, cause: error });
  }
  if (!verdict.ok) {
    const retryAfterSeconds = Math.max(1, Math.ceil(verdict.retryAfterMs / 1_000));
    throw new HttpProblem('rate_limited', { retryAfterSeconds, headers: { 'retry-after': String(retryAfterSeconds) } });
  }
}

export function sessionIdOf(request: FastifyRequest): string {
  const sessionId = request.principal?.kind === 'admin' ? request.principal.sessionId : '';
  if (!/^[1-9][0-9]{0,18}$/.test(sessionId)) throw new HttpProblem('unauthorized');
  return sessionId;
}

function noSuchPasskey(): HttpProblem {
  return new HttpProblem('not_found', { detail: 'No such passkey.' });
}

export const adminPasskeyRoutes: FastifyPluginAsyncZod = async (app) => {
  const signedIn = app.requireAdmin();
  const tags = ['admin'];

  app.post(
    '/v1/admin/auth/passkey/options',
    {
      config: { pgBudget: 1 },
      schema: {
        tags,
        summary: 'Admin sign-in, second step with a passkey: the request options for the ticket',
        body: adminMfaRequestSchema,
        response: { 200: adminPasskeyRequestOptionsSchema },
      },
    },
    async (request) => adminPasskeySignInOptions(app, request, request.body.mfaToken),
  );

  app.post(
    '/v1/admin/auth/passkey',
    {
      config: { pgBudget: 3 },
      schema: {
        tags,
        summary: 'Admin sign-in, second step with a passkey: the signed challenge (in place of the TOTP code)',
        body: adminPasskeySignInRequestSchema,
        response: { 200: adminAccessTokenSchema },
      },
    },
    async (request, reply) => adminPasskeySignIn(app, request, reply, request.body),
  );

  app.get(
    '/v1/admin/me/passkeys',
    { preHandler: signedIn, config: { pgBudget: 1 }, schema: { tags, summary: 'My passkeys', response: { 200: adminPasskeyListSchema } } },
    async (request) => {
      const adminId = adminIdOf(request);
      const rpId = listRpIdOf(app, request);
      const rows = await adminPasskeyList(app.pg, adminId);
      return { items: rows.map((row) => passkeyView(row, rpId)) };
    },
  );

  app.post(
    '/v1/admin/me/passkeys/options',
    {
      preHandler: signedIn,
      config: { pgBudget: 1 },
      schema: {
        tags,
        summary: 'Options to add a passkey (asks for the current password)',
        body: adminPasskeyOptionsRequestSchema,
        response: { 200: adminPasskeyCreationOptionsSchema },
      },
    },
    async (request) => {
      const adminId = adminIdOf(request);
      const sessionId = sessionIdOf(request);
      await takeOwnLimit(app, adminId, 'admin_password');
      return adminPasskeyAddOptions(app, request, adminId, sessionId, request.body.currentPassword);
    },
  );

  app.post(
    '/v1/admin/me/passkeys',
    {
      preHandler: signedIn,
      config: { pgBudget: 3 },
      schema: { tags, summary: 'Add the passkey made with the options', body: adminPasskeyAddRequestSchema, response: { 201: adminPasskeySchema } },
    },
    async (request, reply) => {
      const adminId = adminIdOf(request);
      const sessionId = sessionIdOf(request);
      await takeOwnLimit(app, adminId, 'admin_passkey');
      const item = await adminPasskeyAdd(app, request, adminId, sessionId, request.body);
      return reply.code(201).send(item);
    },
  );

  app.patch(
    '/v1/admin/me/passkeys/:id',
    {
      preHandler: signedIn,
      config: { pgBudget: 2 },
      schema: { tags, summary: 'Rename one of my passkeys', params: passkeyParams, body: adminPasskeyRenameRequestSchema, response: { 200: adminPasskeySchema } },
    },
    async (request) => {
      const adminId = adminIdOf(request);
      await takeOwnLimit(app, adminId, 'admin_passkey');
      const passkeyId = request.params.id;
      const name = request.body.name;
      const row = await adminWrite(app, request, async (tx, trail) => {
        const renamed = await adminPasskeyRename(tx, adminId, passkeyId, name);
        if (!renamed) throw noSuchPasskey();
        if (renamed.before === name) trail.unchanged();
        else trail.record({ action: 'admin.passkey_rename', target: 'admin', targetId: adminId, detail: { passkeyId, before: renamed.before, after: name } });
        return renamed.row;
      });
      return passkeyView(row, listRpIdOf(app, request));
    },
  );

  app.delete(
    '/v1/admin/me/passkeys/:id',
    {
      preHandler: signedIn,
      config: { pgBudget: 3 },
      schema: { tags, summary: 'Remove one of my passkeys (asks for the current password; signs nothing out)', params: passkeyParams, body: adminPasskeyRemoveRequestSchema },
    },
    async (request, reply) => {
      const adminId = adminIdOf(request);
      await takeOwnLimit(app, adminId, 'admin_password');
      const stored = await adminPasswordHash(app.pg, adminId);
      if (!stored || !(await app.adminAuth.passwords.verify(request.body.currentPassword, stored))) throw wrongCurrentPassword();
      const passkeyId = request.params.id;
      await adminWrite(app, request, async (tx, trail) => {
        const removed = await adminPasskeyRemove(tx, adminId, passkeyId);
        if (!removed) throw noSuchPasskey();
        trail.record({ action: 'admin.passkey_remove', target: 'admin', targetId: adminId, detail: { passkeyId, name: removed.name, rpId: removed.rpId } });
      });
      return reply.code(204).send();
    },
  );
};
