import { SqlState, attachGoogle, detachGoogle, googleProbe, hasSqlState, signInMethods, withTransaction } from '@app/db';
import type { GoogleLinkRequest, SignInMethods } from '@app/shared';
import { hashDomains } from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpProblem } from '../lib/problem.js';
import { sessionOf } from '../services/session.js';
import { playOnly, verifiedGoogleIdentity } from './google.js';
import { nextId } from './sessions.js';

/**
 * A signed-in account's sign-in methods: the read (`GET /v1/me/sign-in`),
 * adding a Google account (`POST /v1/me/google`, play build only, with a
 * nonce of `POST /v1/auth/google/nonce`) and removing it
 * (`DELETE /v1/me/google`). A Google account is stored only as the keyed
 * hash of its `sub` (provider 2, no e-mail), as at sign-in; the number
 * leaves only as its last two digits, opened in memory. Each write is
 * counted against the account (per route, fail closed) and is one
 * transaction; no session of the account is signed out.
 */

const HOUR_MS = 3_600_000;
/** Adds, and removals, each, per account and hour. */
export const SIGN_IN_METHOD_WRITES_PER_HOUR = 10;
const PHONE_PURPOSE = 'auth_identities.subject_enc';

function conflict(reason: 'google_in_use' | 'google_already_linked' | 'last_sign_in_method', detail: string): HttpProblem {
  return new HttpProblem('conflict', { detail, extensions: { reason } });
}

async function takeWrite(app: FastifyInstance, userId: string, route: 'link' | 'unlink'): Promise<void> {
  let verdict;
  try {
    verdict = await app.limits.take([
      { name: `google_${route}`, key: app.keys.signInMethodLimit(route, userId), cap: SIGN_IN_METHOD_WRITES_PER_HOUR, windowMs: HOUR_MS },
    ]);
  } catch (error) {
    throw new HttpProblem('service_unavailable', { detail: 'Try again in a moment.', headers: { 'retry-after': '30' }, cause: error });
  }
  if (!verdict.ok) {
    const retryAfterSeconds = Math.max(1, Math.ceil(verdict.retryAfterMs / 1_000));
    throw new HttpProblem('rate_limited', { retryAfterSeconds, headers: { 'retry-after': String(retryAfterSeconds) } });
  }
}

/** The number's last two digits; a sealed value that is missing or does not open is a 500, logged without it. */
function lastTwo(app: FastifyInstance, request: FastifyRequest, sealed: Buffer | null): string {
  let digits: string | undefined;
  try {
    if (sealed !== null) digits = app.secrets.sealer.openText(sealed, PHONE_PURPOSE).slice(-2);
  } catch (error) {
    request.log.error({ err: error }, 'sign-in methods: the sealed number does not open');
    throw new HttpProblem('internal', { detail: 'The number could not be read.' });
  }
  if (digits === undefined || !/^[0-9]{2}$/.test(digits)) {
    request.log.error('sign-in methods: the phone identity holds no readable number');
    throw new HttpProblem('internal', { detail: 'The number could not be read.' });
  }
  return digits;
}

/** 1 statement (the account's identity rows). */
export async function readSignInMethods(app: FastifyInstance, request: FastifyRequest, userId: string): Promise<SignInMethods> {
  const rows = await signInMethods(app.pg, userId);
  return { phone: rows.phone ? { last2: lastTwo(app, request, rows.phone.sealed) } : null, google: rows.google };
}

/**
 * Adds the token's Google account to `userId`: 204 when added or already
 * this account's. Refusals: 403 `store_not_supported` (a bazaar session or
 * build), 400 `google_token_invalid`, 403 `phone_banned` (a ban of the
 * Google account, as sign-in answers it), 409 `conflict` with `reason`
 * `google_in_use` (another account's) or `google_already_linked` (this
 * account has another Google account). 1 statement (the probe), then a
 * transaction of 1, or 2 when a purged account still held the identity.
 */
export async function linkGoogle(app: FastifyInstance, request: FastifyRequest, userId: string, body: GoogleLinkRequest): Promise<void> {
  // The session's own build as well as the header's: a bazaar session never gains a Google way in.
  if (sessionOf(app, request).store !== 'play') {
    throw new HttpProblem('store_not_supported', { detail: 'Google sign-in is offered in the Google Play build only.' });
  }
  const audience = playOnly(app, request);
  await takeWrite(app, userId, 'link');
  const identity = await verifiedGoogleIdentity(app, request, audience, body);
  const hashes = app.secrets.hasher.hashAll(hashDomains.google, identity.sub);
  const subject = hashes[0];
  if (!subject) throw new Error('no pepper');

  const probe = await googleProbe(app.pg, { userId, hashes: hashes.map((h) => h.hash) });
  if (probe.banned) throw new HttpProblem('phone_banned');
  const holder = probe.holder;
  if (holder && !holder.purged) {
    if (holder.userId === userId) return;
    throw conflict('google_in_use', 'This Google account belongs to another account.');
  }
  if (probe.otherLinked) throw conflict('google_already_linked', 'This account has another Google account; remove it first.');

  const newIdentityId = nextId(app);
  let added: boolean;
  let taken = false;
  try {
    added = await withTransaction(app.pg, (tx) =>
      attachGoogle(tx, { userId, newIdentityId, subject, purgedIdentityId: holder?.purged ? holder.identityId : null }),
    );
  } catch (error) {
    if (!hasSqlState(error, SqlState.uniqueViolation)) throw error;
    added = false;
    taken = true;
  }
  if (added) return;
  // Something was written between the probe and the write. Read again (this rare path only): a second add of the
  // same Google account by this account (a double tap) is already done; anything else is refused as it now stands.
  const again = await googleProbe(app.pg, { userId, hashes: hashes.map((h) => h.hash) });
  if (again.holder && !again.holder.purged && again.holder.userId === userId) return;
  if (taken || (again.holder && !again.holder.purged)) throw conflict('google_in_use', 'This Google account belongs to another account.');
  throw conflict('google_already_linked', 'This account has another Google account; remove it first.');
}

/**
 * Removes the account's Google account: 204, also when there is none; 409
 * `conflict` with `reason` `last_sign_in_method` when it has no phone to
 * sign in with. 1 statement.
 */
export async function unlinkGoogle(app: FastifyInstance, userId: string): Promise<void> {
  await takeWrite(app, userId, 'unlink');
  const result = await detachGoogle(app.pg, userId);
  if (result.google && !result.phone) throw conflict('last_sign_in_method', 'Add a phone number before removing Google.');
}
