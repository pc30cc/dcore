import { configValueForUpdate, configValueSave, configValues, phoneHeldByPerson } from '@app/db';
import {
  onlyCountryOf,
  REVIEW_ACCOUNTS_MAX,
  adminReviewAccountCreateSchema,
  adminReviewAccountListSchema,
  adminReviewAccountParamsSchema,
  appConfigSchemas,
  wireTime,
  type AdminReviewAccountList,
  type AppConfig,
} from '@app/shared';
import { reviewCodeHash } from '@app/shared/server';
import type { FastifyInstance } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { actorOf, adminWrite } from '../admin/audit.js';
import { adminConflict, fieldInvalid } from '../admin/problems.js';
import { normalizePhone, phoneHashes } from '../auth/otp.js';
import { HttpProblem } from '../lib/problem.js';

/**
 * The review numbers (app_config `auth.review_accounts`): numbers that sign
 * in with a fixed code and no message sent, their accounts made as test
 * accounts.
 *
 *   GET    /v1/admin/review-accounts        label, the number's last two digits, when it was added
 *   POST   /v1/admin/review-accounts        { phone, code, label }
 *   DELETE /v1/admin/review-accounts/{id}
 *
 * `auth.review_accounts` (restricted) on all three, the second factor on the
 * writes. A number and its code are stored as the keyed hashes sign-in
 * computes (`phone_hash` under the phone domain, `otp_hash` the review code's
 * HMAC), so the stored pair verifies through the unchanged sign-in path; the
 * number, the code and their hashes never appear in an answer, an audit row
 * or a log line. An entry's id is the first 12 hex digits of its
 * `phone_hash`. A number that signs in to an account that is not a test
 * account is refused (409 `phone_in_use`): its code would open that
 * account. A write locks the row, writes the list and its audit row
 * (`auth.review_account_add` or `_remove`, `{ label, tail }`) in one
 * transaction; after the commit `cfg:changed` makes every API process load
 * the list again.
 */

const KEY = 'auth.review_accounts';
type ReviewAccount = AppConfig[typeof KEY][number];

const idOf = (account: ReviewAccount) => account.phone_hash.slice(0, 12);

/** The stored list (the loader checked it; a missing row is an empty list). */
function storedList(value: unknown): ReviewAccount[] {
  return value === null || value === undefined ? [] : appConfigSchemas[KEY].parse(value);
}

function listOf(app: FastifyInstance, accounts: readonly ReviewAccount[]): AdminReviewAccountList {
  return adminReviewAccountListSchema.parse({
    items: accounts.map((account) => ({
      id: idOf(account),
      label: account.label ?? null,
      tail: account.tail ?? null,
      addedAt: account.added_at === undefined ? null : wireTime(account.added_at),
    })),
    max: REVIEW_ACCOUNTS_MAX,
    codeLength: app.authSettings.get().otp.length,
  });
}

const CHANGED_MEANWHILE = 'The review numbers were changed meanwhile; load them again.';

export const adminReviewAccountRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];
  const permission = app.requirePermission('auth.review_accounts');
  const write = [permission, app.requireMfa];

  app.get(
    '/v1/admin/review-accounts',
    {
      preHandler: permission,
      config: { pgBudget: 1 },
      schema: { tags, summary: 'The review numbers (never a number or a code)', response: { 200: adminReviewAccountListSchema } },
    },
    async (_request, reply) => {
      const [row] = await configValues(app.pg, [KEY]);
      reply.header('cache-control', 'no-store');
      return listOf(app, storedList(row?.value));
    },
  );

  app.post(
    '/v1/admin/review-accounts',
    {
      preHandler: write,
      // Whether a person holds the number, the locked read, the value, the audit row.
      config: { pgBudget: 4 },
      schema: { tags, summary: 'Add a review number with its fixed code', body: adminReviewAccountCreateSchema, response: { 200: adminReviewAccountListSchema } },
    },
    async (request, reply) => {
      const body = request.body;
      const e164 = normalizePhone(body.phone, onlyCountryOf(app.brand));
      if (e164 === null) throw fieldInvalid('/phone', 'phone_invalid', 'Enter the number in international form (+ and the country code).');
      const length = app.authSettings.get().otp.length;
      if (body.code.length !== length) throw fieldInvalid('/code', 'invalid', `The code has ${length} digits, as sign-in codes do.`);
      const account: ReviewAccount = {
        phone_hash: app.otp.phoneKeyHash(e164),
        otp_hash: reviewCodeHash(app.secrets.hasher, body.code),
        label: body.label,
        tail: e164.slice(-2),
        added_at: Date.now(),
      };
      const id = idOf(account);
      if (await phoneHeldByPerson(app.pg, phoneHashes(app, e164).map((hash) => hash.hash))) {
        throw adminConflict('phone_in_use', 'This number signs in to a person\'s account; use a number of its own.');
      }
      const saved = await adminWrite(app, request, async (tx, trail) => {
        const stored = await configValueForUpdate(tx, KEY);
        const accounts = storedList(stored.value);
        if (accounts.some((other) => idOf(other) === id)) throw fieldInvalid('/phone', 'already_listed', 'This number is a review number already.');
        if (accounts.length >= REVIEW_ACCOUNTS_MAX) throw adminConflict('too_many', `At most ${REVIEW_ACCOUNTS_MAX} review numbers.`);
        const next = appConfigSchemas[KEY].parse([...accounts, account]);
        if (!(await configValueSave(tx, KEY, next, actorOf(request).adminId, stored.exists))) throw adminConflict('settings_changed', CHANGED_MEANWHILE);
        trail.record({ action: 'auth.review_account_add', target: 'config', detail: { label: account.label, tail: account.tail } });
        return next;
      });
      if (!(await app.cfg.announce())) request.log.warn({ id }, 'review numbers: saved; the announcement to the other processes is retried in the background');
      request.log.info({ id }, 'review numbers: one added');
      reply.header('cache-control', 'no-store');
      return listOf(app, saved);
    },
  );

  app.delete(
    '/v1/admin/review-accounts/:id',
    {
      preHandler: write,
      // The locked read, the value, the audit row.
      config: { pgBudget: 3 },
      schema: { tags, summary: 'Remove a review number', params: adminReviewAccountParamsSchema, response: { 200: adminReviewAccountListSchema } },
    },
    async (request, reply) => {
      const id = request.params.id;
      const saved = await adminWrite(app, request, async (tx, trail) => {
        const stored = await configValueForUpdate(tx, KEY);
        const accounts = storedList(stored.value);
        const gone = accounts.find((account) => idOf(account) === id);
        if (gone === undefined) throw new HttpProblem('not_found', { detail: 'No such review number.' });
        const next = accounts.filter((account) => account !== gone);
        if (!(await configValueSave(tx, KEY, next, actorOf(request).adminId, stored.exists))) throw adminConflict('settings_changed', CHANGED_MEANWHILE);
        trail.record({ action: 'auth.review_account_remove', target: 'config', detail: { label: gone.label ?? null, tail: gone.tail ?? null } });
        return next;
      });
      if (!(await app.cfg.announce())) request.log.warn({ id }, 'review numbers: saved; the announcement to the other processes is retried in the background');
      request.log.info({ id }, 'review numbers: one removed');
      reply.header('cache-control', 'no-store');
      return listOf(app, saved);
    },
  );
};
