import type { AdminAccessToken, AdminLoginResult, AdminMe, AdminPasskeyRequestOptions, AdminTotpEnrollment } from '@app/shared';
import { ApiError, send } from './http';
import { getPasskey } from './passkeys';
import { heldToken, sessionState, setAccessToken, signedIn, signedOut } from './session';

/**
 * Admin sign-in against `/v1/admin/auth/*`:
 *
 * 1. `login(email, password)` gives a single-use ticket (5 minutes) and says
 *    whether the account still has to set up its authenticator;
 * 2. `verifyCode` (or, the first time, `enroll` then `confirmCode`) turns the
 *    ticket and a 6-digit code into an access token (10 minutes, memory
 *    only) and the refresh cookie (HttpOnly; the browser keeps it);
 *    `verifyPasskey` does the same with one of the account's passkeys
 *    (the ticket's `passkey`) in place of the code;
 * 3. `refreshSession()` trades the cookie for a new token (the cookie is
 *    rotated each time). Concurrent callers share one request.
 *
 * A deployment without the second factor (ADMIN_TOTP_REQUIRED=false) ends
 * the sign-in at step 1: the login answer carries `session` (the access
 * token; the cookie came with it), which `finishSignIn` takes.
 *
 * No sign-in step is sent while a refresh is out (`refreshSettled`): a
 * refused refresh clears the cookie, and that answer arriving after the
 * sign-in's own would wipe the new cookie. A refresh that answers after a
 * sign-in or a sign-out completed changes nothing (`generation`).
 */

const AUTH = '/v1/admin/auth';

/** Moves on every completed sign-in and every sign-out: a refresh sent before it speaks for a session that is gone. */
let generation = 0;

let refreshing: Promise<boolean> | null = null;

/** Resolves once no refresh is out, whatever it answered (the sign-in steps wait for it). */
export async function refreshSettled(): Promise<void> {
  while (refreshing) {
    await refreshing.then(
      () => undefined,
      () => undefined,
    );
  }
}

/** Step 1. With credentials: the answer sets the refresh cookie when it completes the sign-in (`session`). */
export async function login(email: string, password: string): Promise<AdminLoginResult> {
  await refreshSettled();
  return send<AdminLoginResult>(`${AUTH}/login`, { method: 'POST', body: { email: email.trim(), password }, withCookie: true });
}

const enrollments = new Map<string, Promise<AdminTotpEnrollment>>();

/**
 * A new authenticator secret for the ticket. Asked once per ticket: a second
 * request would replace the secret already shown (React runs effects twice
 * in development, and a re-render must not change the QR code).
 */
export function enroll(mfaToken: string): Promise<AdminTotpEnrollment> {
  let pending = enrollments.get(mfaToken);
  if (!pending) {
    pending = refreshSettled().then(() => send<AdminTotpEnrollment>(`${AUTH}/totp/enroll`, { method: 'POST', body: { mfaToken } }));
    enrollments.set(mfaToken, pending);
    pending.catch(() => enrollments.delete(mfaToken));
  }
  return pending;
}

async function finish(result: AdminAccessToken): Promise<AdminMe> {
  generation++;
  setAccessToken(result.accessToken, result.expiresAt);
  const me = await loadMe(result.accessToken);
  signedIn(me);
  return me;
}

/** A login answer that completed the sign-in (no second factor required): signs in with its token. */
export function finishSignIn(session: AdminAccessToken): Promise<AdminMe> {
  return finish(session);
}

/** The first code of a new secret: turns it on and signs in. */
export async function confirmCode(mfaToken: string, code: string): Promise<AdminMe> {
  await refreshSettled();
  const result = await send<AdminAccessToken>(`${AUTH}/totp/confirm`, { method: 'POST', body: { mfaToken, code }, withCookie: true });
  enrollments.delete(mfaToken);
  return finish(result);
}

export async function verifyCode(mfaToken: string, code: string): Promise<AdminMe> {
  await refreshSettled();
  return finish(await send<AdminAccessToken>(`${AUTH}/totp`, { method: 'POST', body: { mfaToken, code }, withCookie: true }));
}

/**
 * The code step with a passkey: the ticket's challenge, the browser's
 * ceremony (a `PasskeyCeremonyError` when it gives nothing), then the same
 * answer as a code. The ticket is spent only by the last request.
 */
export async function verifyPasskey(mfaToken: string): Promise<AdminMe> {
  await refreshSettled();
  const options = await send<AdminPasskeyRequestOptions>(`${AUTH}/passkey/options`, { method: 'POST', body: { mfaToken } });
  const credential = await getPasskey(options);
  await refreshSettled();
  return finish(await send<AdminAccessToken>(`${AUTH}/passkey`, { method: 'POST', body: { mfaToken, credential }, withCookie: true }));
}

export function loadMe(accessToken: string): Promise<AdminMe> {
  return send<AdminMe>('/v1/admin/me', { token: accessToken });
}

/**
 * A new access token from the refresh cookie. True when it worked; false
 * when the cookie was refused (the session is over: `expired` if someone was
 * signed in, else `signedOut`). A network failure throws and changes nothing.
 * An answer that comes after a sign-in or a sign-out completed changes
 * nothing either: that one's state stands (true while signed in).
 */
export function refreshSession(): Promise<boolean> {
  refreshing ??= (async () => {
    const sentAt = generation;
    const overtaken = () => sentAt !== generation;
    try {
      const result = await send<AdminAccessToken>(`${AUTH}/refresh`, { method: 'POST', withCookie: true });
      if (overtaken()) return sessionState().status === 'signedIn';
      setAccessToken(result.accessToken, result.expiresAt);
      // The roles may have changed since the last look; one read keeps the menus right.
      const me = await loadMe(result.accessToken);
      if (overtaken()) return sessionState().status === 'signedIn';
      signedIn(me);
      return true;
    } catch (error) {
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        if (overtaken()) return sessionState().status === 'signedIn';
        const before = sessionState().status;
        signedOut(before === 'signedIn' || before === 'expired' ? 'expired' : 'signedOut');
        return false;
      }
      throw error;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

let started: Promise<void> | null = null;

/** Once per page: is someone signed in already (a refresh cookie from an earlier visit)? */
export function startSession(): Promise<void> {
  started ??= refreshSession().then(
    () => undefined,
    (error: unknown) => {
      // The API could not be reached: try again on the next look.
      started = null;
      throw error;
    },
  );
  return started;
}

/** What still has to be sent in this session's name before it ends (a review decision waiting for its ten seconds). */
const lastWords = new Set<() => Promise<void>>();
export function beforeLogout(send: () => Promise<void>): void {
  lastWords.add(send);
}

/** Signs out this session (or every session of this admin) and forgets it here, whatever the API answers. */
export async function logout(all = false): Promise<void> {
  await Promise.all([...lastWords].map((send) => send()));
  generation++;
  try {
    await send<undefined>(`${AUTH}/logout`, { method: 'POST', body: all ? { all: true } : {}, token: heldToken(), withCookie: true });
  } catch {
    // Already over on the server, or unreachable: the token is dropped here either way.
  } finally {
    signedOut('signedOut', true);
  }
}

export function resetAuthForTests(): void {
  enrollments.clear();
  refreshing = null;
  started = null;
  generation = 0;
}
