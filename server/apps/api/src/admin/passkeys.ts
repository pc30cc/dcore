import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  adminPasskeyAddState,
  adminPasskeyForSignIn,
  adminPasskeyInsert,
  adminPasskeySignInState,
  adminPasskeyUsed,
  adminRecordFailure,
  adminSignInPasskey,
  type AdminPasskeyDescriptor,
  type AdminPasskeyRow,
} from '@app/db';
import {
  ADMIN_PASSKEYS_MAX,
  adminPasskeyTransports,
  wireTime,
  type AdminAccessToken,
  type AdminPasskey,
  type AdminPasskeyAssertion,
  type AdminPasskeyAttestation,
  type AdminPasskeyCreationOptions,
  type AdminPasskeyRequestOptions,
} from '@app/shared';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { nextId } from '../auth/sessions.js';
import { HttpProblem } from '../lib/problem.js';
import { adminWrite, auditedTransaction, type AdminActor } from './audit.js';
import { freshFromSignIn } from './fresh.js';
import { adminConflict, fieldInvalid } from './problems.js';
import { passkeyRpIdOf, relyingPartyOf, type RelyingParty } from './relyingParty.js';
import {
  LOCK_POLICY,
  TOTP_IP_LIMIT,
  closeMfa,
  issueAdminAccess,
  mfaRefused,
  newAdminRefreshToken,
  readMfa,
  refreshCookie,
  sha256,
  takeIpLimit,
  totpIssuer,
  userAgentOf,
  valkeyDown,
} from './session.js';

/**
 * Admin passkeys (WebAuthn), as a stand-in for the TOTP code and on the
 * admin's own account page:
 *
 * - Sign-in: after the password, `/passkey/options` with the ticket gives
 *   the request options (the challenge is kept under the ticket's hash for
 *   5 minutes, a newer one replaces it) listing the account's passkeys of
 *   this relying party; `/passkey` with the ticket and the browser's answer
 *   takes the challenge (single use) and checks the signature, user
 *   verification, the origin and the relying party. A wrong answer is a
 *   wrong code: it counts against the same address limit and the account's
 *   lockout. A counter that did not go up (when either is not zero) is a
 *   copied authenticator: refused, counted and audited
 *   (`admin.passkey_clone`). Success opens the session as a code does.
 * - The password asked again (`fresh.ts`): the same check for a session that
 *   is open, with a challenge of its own under the session. A wrong answer
 *   changes nothing about the account; the route's limit counts it.
 * - Own passkeys: adding one checks the current password first (options),
 *   then the browser's attestation (none asked; ES256, EdDSA, RS256).
 *
 * The credential, the challenge and the user handle are never logged: the
 * library's errors carry the challenge, so they are dropped, not logged.
 */

/** COSE algorithms offered and accepted: ES256, EdDSA, RS256. */
const ALGORITHMS = [-7, -8, -257];
const CEREMONY_TIMEOUT_MS = 120_000;
const CHALLENGE_TTL_SECONDS = 300;
const KNOWN_TRANSPORTS: ReadonlySet<string> = new Set(adminPasskeyTransports);

type Transport = (typeof adminPasskeyTransports)[number];

function knownTransports(values: readonly string[] | undefined): Transport[] {
  return [...new Set(values ?? [])].filter((value): value is Transport => KNOWN_TRANSPORTS.has(value)).slice(0, 8);
}

function descriptor(entry: AdminPasskeyDescriptor): { id: string; transports: Transport[] } {
  return { id: entry.credentialId.toString('base64url'), transports: knownTransports(entry.transports) };
}

/** A descriptor of the library's options as the answer's schema has it. */
function descriptorOut(entry: { id: string; transports?: readonly string[] | undefined }): { id: string; type: 'public-key'; transports: Transport[] } {
  return { id: entry.id, type: 'public-key', transports: knownTransports(entry.transports) };
}

/** The list item of a passkey; `thisDomain`: made on the relying party id this request has. */
export function passkeyView(row: AdminPasskeyRow, rpId: string | null): AdminPasskey {
  return {
    id: row.id,
    name: row.name,
    createdAt: wireTime(row.createdAtMs),
    lastUsedAt: row.lastUsedAtMs === null ? null : wireTime(row.lastUsedAtMs),
    backedUp: row.backedUp,
    thisDomain: rpId !== null && row.rpId === rpId,
  };
}

/** The relying party id a list compares against: the request's panel host, else the configured one, else none. */
export function listRpIdOf(app: FastifyInstance, request: FastifyRequest): string | null {
  return passkeyRpIdOf(app, request) ?? app.config.admin.passkeyRpId;
}

// ─── Challenges (kv-core) ──────────────────────────────────────────────────

interface Challenge {
  /** The challenge, base64url. */
  c: string;
  rp: string;
  o: string;
  /** Adding: the user handle the options carried, base64url. */
  h?: string | undefined;
}

async function keepChallenge(app: FastifyInstance, key: string, value: Challenge): Promise<void> {
  try {
    await app.redis.set(key, JSON.stringify(value), 'EX', CHALLENGE_TTL_SECONDS);
  } catch (error) {
    throw valkeyDown(error);
  }
}

/** Takes the challenge (single use); null when there is none, or it was made for another relying party or origin. */
async function takeChallenge(app: FastifyInstance, key: string, party: RelyingParty): Promise<Challenge | null> {
  let raw: string | null;
  try {
    raw = await app.redis.getdel(key);
  } catch (error) {
    throw valkeyDown(error);
  }
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<Challenge>;
    if (typeof parsed.c !== 'string' || parsed.rp !== party.id || parsed.o !== party.origin) return null;
    return { c: parsed.c, rp: parsed.rp, o: parsed.o, h: typeof parsed.h === 'string' ? parsed.h : undefined };
  } catch {
    return null;
  }
}

const signInKey = (app: FastifyInstance, mfaToken: string) => app.keys.adminPasskeySignIn(sha256(mfaToken).toString('hex'));

// ─── Sign-in ───────────────────────────────────────────────────────────────

function passkeyRefused(attemptsLeft?: number): HttpProblem {
  return new HttpProblem('passkey_invalid', {
    detail: 'That passkey did not sign in; try again or use a code.',
    ...(attemptsLeft === undefined ? {} : { extensions: { attemptsLeft } }),
  });
}

const attemptsLeftOf = (failures: number) => Math.max(0, LOCK_POLICY.maxFailures - failures);

function lockedProblem(): HttpProblem {
  return new HttpProblem('otp_locked', { detail: 'Too many failed attempts: the account is locked for 15 minutes.' });
}

/** The sign-in's passkey options: the account's passkeys of this relying party, and a new challenge under the ticket. */
export async function adminPasskeySignInOptions(app: FastifyInstance, request: FastifyRequest, mfaToken: string): Promise<AdminPasskeyRequestOptions> {
  const party = relyingPartyOf(app, request);
  await takeIpLimit(app, request, 'admin_totp', TOTP_IP_LIMIT);
  const ticket = await readMfa(app, mfaToken);
  if (!ticket) throw mfaRefused();
  if (ticket.enroll) throw adminConflict('enroll_first', 'Set up TOTP first.');
  const state = await adminPasskeySignInState(app.pg, ticket.adminId, party.id);
  if (!state || state.disabled || state.locked || !state.totpEnabled) {
    await closeMfa(app, request, mfaToken);
    throw mfaRefused();
  }
  if (state.credentials.length === 0) throw adminConflict('no_passkey', 'This account has no passkey for this address: sign in with a code.');
  return requestOptions(app, party, state.credentials, signInKey(app, mfaToken));
}

/** Request options for these passkeys, their challenge kept under `key`. */
async function requestOptions(app: FastifyInstance, party: RelyingParty, credentials: readonly AdminPasskeyDescriptor[], key: string): Promise<AdminPasskeyRequestOptions> {
  const options = await generateAuthenticationOptions({
    rpID: party.id,
    allowCredentials: credentials.map(descriptor),
    userVerification: 'required',
    timeout: CEREMONY_TIMEOUT_MS,
  });
  await keepChallenge(app, key, { c: options.challenge, rp: party.id, o: party.origin });
  return { ...options, allowCredentials: options.allowCredentials?.map(descriptorOut) };
}

function assertionJson(credential: AdminPasskeyAssertion): AuthenticationResponseJSON {
  const { userHandle, ...response } = credential.response;
  return {
    id: credential.id,
    rawId: credential.rawId,
    type: 'public-key',
    response: userHandle ? { ...response, userHandle } : response,
    clientExtensionResults: credential.clientExtensionResults,
    ...(credential.authenticatorAttachment ? { authenticatorAttachment: credential.authenticatorAttachment } : {}),
  };
}

function sameBytes(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The answer to a challenge, checked with the passkey it names: the
 * signature, user verification, the origin and the relying party. Null when
 * it is not right. The counter is left to the caller ({@link isCopy}), after
 * the signature: a copy is told apart from a wrong answer.
 */
async function verifyAssertion(
  party: RelyingParty,
  challenge: Challenge,
  credential: AdminPasskeyAssertion,
  passkey: { publicKey: Buffer; transports: string[] },
): Promise<{ newCounter: number; credentialBackedUp: boolean } | null> {
  try {
    const result = await verifyAuthenticationResponse({
      response: assertionJson(credential),
      expectedChallenge: challenge.c,
      expectedOrigin: party.origin,
      expectedRPID: party.id,
      credential: { id: credential.id, publicKey: new Uint8Array(passkey.publicKey), counter: 0, transports: knownTransports(passkey.transports) },
      requireUserVerification: true,
    });
    return result.verified ? result.authenticationInfo : null;
  } catch {
    // Dropped on purpose: the library's message quotes the challenge.
    return null;
  }
}

/** A counter that did not go up, when either is not zero: a copied authenticator. */
const isCopy = (stored: number, presented: number) => (stored > 0 || presented > 0) && presented <= stored;

/**
 * The sign-in's passkey step: on success the session opens (the same answer
 * as `/totp`, the refresh cookie set) and the ticket is spent.
 */
export async function adminPasskeySignIn(
  app: FastifyInstance,
  request: FastifyRequest,
  reply: FastifyReply,
  input: { mfaToken: string; credential: AdminPasskeyAssertion },
): Promise<AdminAccessToken> {
  const party = relyingPartyOf(app, request);
  await takeIpLimit(app, request, 'admin_totp', TOTP_IP_LIMIT);
  const ticket = await readMfa(app, input.mfaToken);
  if (!ticket) throw mfaRefused();
  if (ticket.enroll) throw adminConflict('enroll_first', 'Set up TOTP first.');
  // No challenge (expired, used, another host's): nothing was guessed, nothing is counted.
  const challenge = await takeChallenge(app, signInKey(app, input.mfaToken), party);
  if (!challenge) throw passkeyRefused();

  const { credential } = input;
  const credentialId = Buffer.from(credential.rawId, 'base64url');
  const found = await adminPasskeyForSignIn(app.pg, ticket.adminId, party.id, credentialId);
  if (!found || found.disabled || found.locked || !found.totpEnabled) {
    await closeMfa(app, request, input.mfaToken);
    throw mfaRefused();
  }
  const adminId = ticket.adminId;
  const wrong = async (): Promise<HttpProblem> => {
    const outcome = await adminRecordFailure(app.pg, adminId, LOCK_POLICY);
    if (outcome.locked) {
      await closeMfa(app, request, input.mfaToken);
      return lockedProblem();
    }
    return passkeyRefused(attemptsLeftOf(outcome.failures));
  };

  const passkey = found.passkey;
  if (!passkey || credential.id !== credential.rawId) throw await wrong();
  const userHandle = credential.response.userHandle;
  if (userHandle && (!found.handle || !sameBytes(Buffer.from(userHandle, 'base64url'), found.handle))) throw await wrong();

  const verified = await verifyAssertion(party, challenge, credential, passkey);
  if (!verified) throw await wrong();

  const stored = passkey.signCount;
  const presented = verified.newCounter;
  const actor: AdminActor = { adminId, sessionId: null, ip: request.clientIp };
  if (isCopy(stored, presented)) {
    const outcome = await auditedTransaction(app, actor, async (tx, trail) => {
      const failure = await adminRecordFailure(tx, adminId, LOCK_POLICY);
      trail.record({ action: 'admin.passkey_clone', target: 'admin', targetId: adminId, detail: { passkeyId: passkey.id, storedCount: stored, presentedCount: presented } });
      return failure;
    });
    request.log.warn({ adminId, passkeyId: passkey.id }, 'admin: a passkey answered with a counter that did not go up (a copied authenticator?)');
    if (outcome.locked) {
      await closeMfa(app, request, input.mfaToken);
      throw lockedProblem();
    }
    throw passkeyRefused(attemptsLeftOf(outcome.failures));
  }

  const runtime = app.adminAuth;
  const sessionId = nextId(app);
  const refresh = newAdminRefreshToken(sessionId);
  const idleSeconds = Math.min(runtime.sessionIdleSeconds, runtime.sessionMaxSeconds);
  const signed = await auditedTransaction(app, { ...actor, sessionId }, async (tx, trail) => {
    const result = await adminSignInPasskey(tx, {
      adminId,
      passkeyId: passkey.id,
      storedCount: stored,
      newCount: presented,
      backedUp: verified.credentialBackedUp,
      session: { id: sessionId, refreshHash: refresh.hash, idleSeconds, ip: request.clientIp, userAgent: userAgentOf(request) },
    });
    // The account or the passkey changed since it was read (a lock, a reset, another sign-in with it): nothing is written.
    if (!result) throw passkeyRefused();
    trail.record({ action: 'admin.login', target: 'admin', targetId: adminId, detail: { sessionId, mfa: true, via: 'passkey' } });
    return result;
  });
  await closeMfa(app, request, input.mfaToken);
  reply.header('set-cookie', refreshCookie(refresh.token, (signed.expiresAtMs - Date.now()) / 1_000));
  await freshFromSignIn(app, request, sessionId);
  request.log.info({ adminId, via: 'passkey' }, 'admin signed in');
  return issueAdminAccess(app, adminId, sessionId, signed.roles);
}

// ─── The password asked again ──────────────────────────────────────────────

/** Options to confirm an open session with a passkey: the account's passkeys of this relying party, and a new challenge under the session. */
export async function adminPasskeyConfirmOptions(app: FastifyInstance, request: FastifyRequest, adminId: number, sessionId: string): Promise<AdminPasskeyRequestOptions> {
  const party = relyingPartyOf(app, request);
  const state = await adminPasskeySignInState(app.pg, adminId, party.id);
  if (!state || state.disabled) throw new HttpProblem('unauthorized');
  if (state.credentials.length === 0) throw adminConflict('no_passkey', 'This account has no passkey for this address: give the password.');
  return requestOptions(app, party, state.credentials, app.keys.adminPasskeyConfirm(sessionId));
}

/**
 * Checks a passkey in place of the password for an open session (the
 * challenge is taken, single use); it throws unless it is right. A copied
 * authenticator is refused and audited, as at the sign-in.
 */
export async function adminPasskeyConfirm(
  app: FastifyInstance,
  request: FastifyRequest,
  adminId: number,
  sessionId: string,
  credential: AdminPasskeyAssertion,
): Promise<void> {
  const party = relyingPartyOf(app, request);
  const challenge = await takeChallenge(app, app.keys.adminPasskeyConfirm(sessionId), party);
  if (!challenge) throw credentialRefused('No passkey is being checked (or it took too long); ask for new options.');
  const found = await adminPasskeyForSignIn(app.pg, adminId, party.id, Buffer.from(credential.rawId, 'base64url'));
  if (!found || found.disabled) throw new HttpProblem('unauthorized');
  const passkey = found.passkey;
  const userHandle = credential.response.userHandle;
  if (!passkey || credential.id !== credential.rawId) throw credentialRefused();
  if (userHandle && (!found.handle || !sameBytes(Buffer.from(userHandle, 'base64url'), found.handle))) throw credentialRefused();
  const verified = await verifyAssertion(party, challenge, credential, passkey);
  if (!verified) throw credentialRefused();

  const stored = passkey.signCount;
  const presented = verified.newCounter;
  if (isCopy(stored, presented)) {
    await adminWrite(app, request, async (_tx, trail) => {
      trail.record({ action: 'admin.passkey_clone', target: 'admin', targetId: adminId, detail: { passkeyId: passkey.id, storedCount: stored, presentedCount: presented } });
    });
    request.log.warn({ adminId, passkeyId: passkey.id }, 'admin: a passkey answered with a counter that did not go up (a copied authenticator?)');
    throw credentialRefused();
  }
  // Another answer of the same passkey came first, or the passkey was removed meanwhile.
  if (!(await adminPasskeyUsed(app.pg, { adminId, passkeyId: passkey.id, storedCount: stored, newCount: presented, backedUp: verified.credentialBackedUp }))) throw credentialRefused();
}

// ─── One's own passkeys ────────────────────────────────────────────────────

/** The 422 of a wrong current password (as a password change answers it). */
export function wrongCurrentPassword(): HttpProblem {
  return fieldInvalid('/currentPassword', 'wrong', 'The current password is not right.');
}

function credentialRefused(message = 'The passkey could not be checked; ask for new options and try again.'): HttpProblem {
  return fieldInvalid('/credential', 'passkey_invalid', message);
}

/** Options to add a passkey: the current password first; the challenge (and the handle it carries) under the session. */
export async function adminPasskeyAddOptions(
  app: FastifyInstance,
  request: FastifyRequest,
  adminId: number,
  sessionId: string,
  currentPassword: string,
): Promise<AdminPasskeyCreationOptions> {
  const party = relyingPartyOf(app, request);
  const state = await adminPasskeyAddState(app.pg, adminId, party.id);
  if (!state || state.disabled) throw new HttpProblem('unauthorized');
  if (!state.passwordHash || !(await app.adminAuth.passwords.verify(currentPassword, state.passwordHash))) throw wrongCurrentPassword();
  if (state.total >= ADMIN_PASSKEYS_MAX) throw adminConflict('too_many', `An account has at most ${ADMIN_PASSKEYS_MAX} passkeys.`);
  const handle = state.handle ?? randomBytes(32);
  const options = await generateRegistrationOptions({
    rpName: totpIssuer(app),
    rpID: party.id,
    userName: state.email,
    userDisplayName: state.displayName,
    userID: new Uint8Array(handle),
    attestationType: 'none',
    excludeCredentials: state.credentials.map(descriptor),
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
    supportedAlgorithmIDs: ALGORITHMS,
    timeout: CEREMONY_TIMEOUT_MS,
  });
  await keepChallenge(app, app.keys.adminPasskeyAdd(sessionId), { c: options.challenge, rp: party.id, o: party.origin, h: handle.toString('base64url') });
  return { ...options, excludeCredentials: options.excludeCredentials?.map(descriptorOut) };
}

function attestationJson(credential: AdminPasskeyAttestation): RegistrationResponseJSON {
  const response = credential.response;
  return {
    id: credential.id,
    rawId: credential.rawId,
    type: 'public-key',
    response: {
      clientDataJSON: response.clientDataJSON,
      attestationObject: response.attestationObject,
      transports: knownTransports(response.transports),
      ...(response.authenticatorData === undefined ? {} : { authenticatorData: response.authenticatorData }),
      ...(response.publicKeyAlgorithm === undefined ? {} : { publicKeyAlgorithm: response.publicKeyAlgorithm }),
      ...(response.publicKey === undefined ? {} : { publicKey: response.publicKey }),
    },
    clientExtensionResults: credential.clientExtensionResults,
    ...(credential.authenticatorAttachment ? { authenticatorAttachment: credential.authenticatorAttachment } : {}),
  };
}

/** Adds the passkey the browser made with the options' challenge (taken, single use); answers its list item. */
export async function adminPasskeyAdd(
  app: FastifyInstance,
  request: FastifyRequest,
  adminId: number,
  sessionId: string,
  input: { name: string; credential: AdminPasskeyAttestation },
): Promise<AdminPasskey> {
  const party = relyingPartyOf(app, request);
  const challenge = await takeChallenge(app, app.keys.adminPasskeyAdd(sessionId), party);
  if (!challenge?.h) throw credentialRefused('No passkey is being added (or it took too long); ask for new options.');
  let info: { id: string; publicKey: Uint8Array; counter: number; transports: string[] | undefined; backedUp: boolean } | null = null;
  try {
    const result = await verifyRegistrationResponse({
      response: attestationJson(input.credential),
      expectedChallenge: challenge.c,
      expectedOrigin: party.origin,
      expectedRPID: party.id,
      requireUserVerification: true,
      supportedAlgorithmIDs: ALGORITHMS,
    });
    if (result.verified) {
      const { credential, credentialBackedUp } = result.registrationInfo;
      info = { id: credential.id, publicKey: credential.publicKey, counter: credential.counter, transports: credential.transports, backedUp: credentialBackedUp };
    }
  } catch {
    // Dropped on purpose: the library's message quotes the challenge.
    info = null;
  }
  if (!info) throw credentialRefused();
  const credentialId = Buffer.from(info.id, 'base64url');
  if (credentialId.length < 16 || credentialId.length > 1_023) throw credentialRefused('This passkey cannot be used here (its id is not 16 to 1023 bytes).');
  const transports = knownTransports(info.transports ?? input.credential.response.transports);
  const added = info;
  const row = await adminWrite(app, request, async (tx, trail) => {
    const outcome = await adminPasskeyInsert(tx, {
      adminId,
      handle: Buffer.from(challenge.h!, 'base64url'),
      rpId: party.id,
      credentialId,
      publicKey: Buffer.from(added.publicKey),
      signCount: added.counter,
      transports,
      backedUp: added.backedUp,
      name: input.name,
      max: ADMIN_PASSKEYS_MAX,
    });
    switch (outcome.outcome) {
      case 'gone':
        throw new HttpProblem('unauthorized');
      case 'stale':
        throw adminConflict('stale', 'The account changed while the passkey was made; ask for new options.');
      case 'too_many':
        throw adminConflict('too_many', `An account has at most ${ADMIN_PASSKEYS_MAX} passkeys.`);
      case 'exists':
        throw adminConflict('passkey_exists', 'This passkey is added already.');
      case 'added':
        trail.record({
          action: 'admin.passkey_add',
          target: 'admin',
          targetId: adminId,
          detail: { passkeyId: outcome.row.id, name: outcome.row.name, rpId: outcome.row.rpId, backedUp: outcome.row.backedUp },
        });
        return outcome.row;
    }
  });
  return passkeyView(row, party.id);
}
