import type { AdminPasskeyCreationOptions, AdminPasskeyRequestOptions } from '@app/shared';
import type { AuthenticationResponseJSON, PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON, RegistrationResponseJSON } from '@simplewebauthn/browser';

/**
 * Passkeys in this browser. Every passkey control is left out where the
 * browser has no `PublicKeyCredential`; the WebAuthn helpers load on the
 * first ceremony, so the first page load does not carry them.
 */

export function passkeysSupported(): boolean {
  return typeof (globalThis as { PublicKeyCredential?: unknown }).PublicKeyCredential === 'function';
}

/** Why a ceremony ended without a credential: the person cancelled or let it time out, the device already holds one, or the browser failed. */
export type CeremonyFailure = 'cancelled' | 'exists' | 'failed';

/** A ceremony that did not give a credential (the API was not asked anything). */
export class PasskeyCeremonyError extends Error {
  readonly failure: CeremonyFailure;

  constructor(failure: CeremonyFailure, cause: unknown) {
    super(`passkey ceremony: ${failure}`, { cause });
    this.name = 'PasskeyCeremonyError';
    this.failure = failure;
  }
}

/** The browser's error, by its DOMException name and the helper's code. */
export function ceremonyFailure(error: unknown): CeremonyFailure {
  const name = error instanceof Error ? error.name : '';
  const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code : '';
  if (name === 'InvalidStateError' || code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED') return 'exists';
  if (name === 'NotAllowedError' || name === 'AbortError' || code === 'ERROR_CEREMONY_ABORTED') return 'cancelled';
  return 'failed';
}

/** Signs the API's challenge with one of the account's passkeys. */
export async function getPasskey(options: AdminPasskeyRequestOptions): Promise<AuthenticationResponseJSON> {
  try {
    const { startAuthentication } = await import('@simplewebauthn/browser');
    // The API's own options, read through its schema: the browser types differ only in optional members.
    return await startAuthentication({ optionsJSON: options as PublicKeyCredentialRequestOptionsJSON });
  } catch (error) {
    throw new PasskeyCeremonyError(ceremonyFailure(error), error);
  }
}

/** Makes a passkey for the API's creation options. */
export async function createPasskey(options: AdminPasskeyCreationOptions): Promise<RegistrationResponseJSON> {
  try {
    const { startRegistration } = await import('@simplewebauthn/browser');
    return await startRegistration({ optionsJSON: options as PublicKeyCredentialCreationOptionsJSON });
  } catch (error) {
    throw new PasskeyCeremonyError(ceremonyFailure(error), error);
  }
}
