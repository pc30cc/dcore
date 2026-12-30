import { adminPasswordHash } from '@app/db';
import { adminConfirmPasskeyRequestSchema, adminConfirmRequestSchema, adminConfirmedSchema, adminPasskeyRequestOptionsSchema, wireTime, type AdminConfirmed } from '@app/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { keepFresh } from '../admin/fresh.js';
import { takeAdminLimit } from '../admin/limits.js';
import { adminPasskeyConfirm, adminPasskeyConfirmOptions } from '../admin/passkeys.js';
import { fieldInvalid } from '../admin/problems.js';
import { valkeyDown } from '../admin/session.js';
import { HttpProblem } from '../lib/problem.js';
import { adminIdOf } from './adminAuth.js';
import { sessionIdOf } from './adminPasskeys.js';

/**
 * The password given again (`admin/fresh.ts`), by the password or by a
 * passkey: what a write with `app.requireFresh` waits for. The answer says
 * until when it counts; the panel then repeats the write it was asked for.
 *
 * A wrong password or passkey counts against the password change's own
 * limit (10 an hour for one admin) and a right one gives the count back, so
 * an owner who works for hours is never stopped. Nothing here locks the
 * account: who gets this far is signed in.
 *
 * Budgets: password 1 read; passkey options 1; passkey 1 read and 1 write
 * (a copied authenticator: its audit row instead).
 */

async function confirmed(app: FastifyInstance, request: FastifyRequest): Promise<AdminConfirmed> {
  try {
    return { until: wireTime(await keepFresh(app, sessionIdOf(request))) };
  } catch (error) {
    if (error instanceof HttpProblem) throw error;
    throw valkeyDown(error);
  }
}

export const adminFreshRoutes: FastifyPluginAsyncZod = async (app) => {
  const signedIn = app.requireAdmin();
  const tags = ['admin'];

  app.post(
    '/v1/admin/auth/confirm',
    {
      config: { pgBudget: 1 },
      preHandler: signedIn,
      schema: { tags, summary: 'The password again, for the changes that ask for it', body: adminConfirmRequestSchema, response: { 200: adminConfirmedSchema } },
    },
    async (request) => {
      const ticket = await takeAdminLimit(app, request, 'admin_password', 10);
      const hash = await adminPasswordHash(app.pg, adminIdOf(request));
      if (!hash || !(await app.adminAuth.passwords.verify(request.body.password, hash))) throw fieldInvalid('/password', 'wrong', 'The password is not right.');
      const answer = await confirmed(app, request);
      await ticket.refund();
      return answer;
    },
  );

  app.post(
    '/v1/admin/auth/confirm/passkey/options',
    {
      config: { pgBudget: 1 },
      preHandler: signedIn,
      schema: { tags, summary: 'Options to give a passkey instead of the password', response: { 200: adminPasskeyRequestOptionsSchema } },
    },
    async (request) => {
      await takeAdminLimit(app, request, 'admin_confirm', 60);
      return adminPasskeyConfirmOptions(app, request, adminIdOf(request), sessionIdOf(request));
    },
  );

  app.post(
    '/v1/admin/auth/confirm/passkey',
    {
      config: { pgBudget: 2 },
      preHandler: signedIn,
      schema: { tags, summary: 'A passkey instead of the password, for the changes that ask for it', body: adminConfirmPasskeyRequestSchema, response: { 200: adminConfirmedSchema } },
    },
    async (request) => {
      const ticket = await takeAdminLimit(app, request, 'admin_password', 10);
      await adminPasskeyConfirm(app, request, adminIdOf(request), sessionIdOf(request), request.body.credential);
      const answer = await confirmed(app, request);
      await ticket.refund();
      return answer;
    },
  );
};
