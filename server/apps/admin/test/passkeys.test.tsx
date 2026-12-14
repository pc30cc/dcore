import type { AdminPasskey } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearPendingSignIn, startPendingSignIn } from '../src/lib/signIn';
import { fakeApi, owner, problem, renderPanel, resetPanel, signInAs } from './panel';

/**
 * Passkeys in the panel: offered first on the code step when the ticket says
 * the account has one here, and listed on the security page with add,
 * rename and remove. Where the browser has no `PublicKeyCredential` nothing
 * of it shows and nothing is asked of the API. The browser's ceremony is a
 * stand-in for `navigator.credentials` that answers ArrayBuffers as a
 * browser does.
 */

const MFA = `amf1.${'a'.repeat(43)}`;
const CHALLENGE = 'A'.repeat(43);
const later = (ms = 300_000) => new Date(Date.now() + ms).toISOString();
const token = (value = 'access-pk') => ({ accessToken: value, expiresAt: later(600_000) });
const bytes = (...values: number[]) => new Uint8Array(values).buffer;

const requestOptions = {
  challenge: CHALLENGE,
  timeout: 120_000,
  rpId: 'panel.test',
  allowCredentials: [{ id: 'AQID', type: 'public-key', transports: ['internal'] }],
  userVerification: 'required',
};

const creationOptions = {
  rp: { name: 'Test Admin', id: 'panel.test' },
  user: { id: 'B'.repeat(43), name: 'owner@example.com', displayName: 'Sara Owner' },
  challenge: CHALLENGE,
  pubKeyCredParams: [
    { alg: -7, type: 'public-key' },
    { alg: -8, type: 'public-key' },
    { alg: -257, type: 'public-key' },
  ],
  timeout: 120_000,
  excludeCredentials: [{ id: 'AQID', type: 'public-key', transports: ['internal'] }],
  authenticatorSelection: { residentKey: 'preferred', userVerification: 'required', requireResidentKey: false },
  attestation: 'none',
  extensions: { credProps: true },
};

const assertion = {
  id: 'AQID',
  rawId: bytes(1, 2, 3),
  type: 'public-key',
  authenticatorAttachment: 'platform',
  response: { authenticatorData: bytes(4), clientDataJSON: bytes(5), signature: bytes(6), userHandle: bytes(7) },
  getClientExtensionResults: () => ({}),
};

const attestation = {
  id: 'CAkK',
  rawId: bytes(8, 9, 10),
  type: 'public-key',
  authenticatorAttachment: 'platform',
  response: {
    attestationObject: bytes(11),
    clientDataJSON: bytes(12),
    getTransports: () => ['internal', 'hybrid'],
    getPublicKeyAlgorithm: () => -7,
    getPublicKey: () => bytes(13),
    getAuthenticatorData: () => bytes(14),
  },
  getClientExtensionResults: () => ({ credProps: { rk: true } }),
};

const credentials = { get: vi.fn(), create: vi.fn() };

function withWebAuthn(): void {
  (globalThis as { PublicKeyCredential?: unknown }).PublicKeyCredential = class PublicKeyCredential {};
  Object.defineProperty(navigator, 'credentials', { value: credentials, configurable: true });
}

function withoutWebAuthn(): void {
  delete (globalThis as { PublicKeyCredential?: unknown }).PublicKeyCredential;
}

const denied = () => new DOMException('The operation either timed out or was not allowed.', 'NotAllowedError');

beforeEach(() => {
  resetPanel();
  credentials.get.mockReset();
  credentials.create.mockReset();
  withWebAuthn();
});

afterEach(() => {
  clearPendingSignIn();
  withoutWebAuthn();
});

async function enterCredentials(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText('Work e-mail'), 'owner@example.com');
  await user.type(screen.getByLabelText('Password', { exact: true }), 'correct horse battery');
  await user.click(screen.getByRole('button', { name: 'Continue' }));
}

describe('the code step with a passkey', () => {
  it('offers the passkey first, above the code, and signs in with it', async () => {
    credentials.get.mockResolvedValue(assertion);
    const api = fakeApi({
      'POST /v1/admin/auth/refresh': () => problem(401, 'refresh_invalid'),
      'POST /v1/admin/auth/login': () => ({ mfaToken: MFA, enrollRequired: false, expiresAt: later(), passkey: true }),
      'POST /v1/admin/auth/passkey/options': () => requestOptions,
      'POST /v1/admin/auth/passkey': () => token(),
      'GET /v1/admin/me': () => owner,
      'GET /v1/admin/plans': () => ({ items: [], catalog: { flags: [], quotas: [] } }),
    });
    const user = userEvent.setup();
    const { router } = renderPanel('/revenue/plans', api);
    await enterCredentials(user);

    await screen.findByRole('heading', { name: 'Enter your code' });
    const button = screen.getByRole('button', { name: 'Sign in with a passkey' });
    const code = screen.getByLabelText('Authentication code');
    expect(button.compareDocumentPosition(code) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.activeElement).toBe(button);

    await user.click(button);
    await screen.findByRole('heading', { name: 'Plans' });
    expect(router.state.location.pathname).toBe('/revenue/plans');

    expect(api.of('POST /v1/admin/auth/passkey/options')[0]?.body).toEqual({ mfaToken: MFA });
    // The browser got the API's challenge and the account's passkeys, as bytes.
    const asked = credentials.get.mock.calls[0]?.[0] as { publicKey: { challenge: ArrayBuffer; rpId: string; allowCredentials: { id: ArrayBuffer }[]; userVerification: string } };
    expect(new Uint8Array(asked.publicKey.challenge)).toHaveLength(32);
    expect(asked.publicKey.rpId).toBe('panel.test');
    expect(asked.publicKey.userVerification).toBe('required');
    expect([...new Uint8Array(asked.publicKey.allowCredentials[0]!.id)]).toEqual([1, 2, 3]);

    const sent = api.of('POST /v1/admin/auth/passkey')[0];
    expect(sent?.body).toEqual({
      mfaToken: MFA,
      credential: {
        id: 'AQID',
        rawId: 'AQID',
        type: 'public-key',
        authenticatorAttachment: 'platform',
        clientExtensionResults: {},
        response: { authenticatorData: 'BA', clientDataJSON: 'BQ', signature: 'Bg', userHandle: 'Bw' },
      },
    });
    // The refresh cookie comes with that answer, as with a code.
    expect(sent?.credentials).toBe('include');
    expect(api.calls.filter((call) => call.path === '/v1/admin/auth/totp')).toEqual([]);
    expect(api.of('GET /v1/admin/me')[0]?.authorization).toBe('Bearer access-pk');
  });

  it('says what went wrong, keeps the code field, and goes back to the password when the account locks', async () => {
    let refusals = 0;
    const api = fakeApi({
      'POST /v1/admin/auth/refresh': () => problem(401, 'refresh_invalid'),
      'POST /v1/admin/auth/login': () => ({ mfaToken: MFA, enrollRequired: false, expiresAt: later(), passkey: true }),
      'POST /v1/admin/auth/passkey/options': () => requestOptions,
      'POST /v1/admin/auth/passkey': () => (++refusals === 1 ? problem(401, 'passkey_invalid', { attemptsLeft: 3 }) : problem(429, 'otp_locked')),
    });
    const user = userEvent.setup();
    const { router } = renderPanel('/login', api);
    await enterCredentials(user);
    const button = await screen.findByRole('button', { name: 'Sign in with a passkey' });

    // A wrong passkey: the API counts it like a wrong code.
    credentials.get.mockResolvedValueOnce(assertion);
    await user.click(button);
    await screen.findByText('That passkey was not accepted. 3 attempts left before the account locks for 15 minutes.');

    // Cancelled in the browser: nothing reaches the API, and the code field is still there.
    credentials.get.mockRejectedValueOnce(denied());
    await user.click(button);
    await screen.findByText('The passkey was not used (cancelled or timed out). Try again, or enter the code.');
    expect(api.of('POST /v1/admin/auth/passkey')).toHaveLength(1);
    expect(screen.getByLabelText<HTMLInputElement>('Authentication code').disabled).toBe(false);

    // Locked: the ticket is over and the password step says why.
    credentials.get.mockResolvedValueOnce(assertion);
    await user.click(button);
    await screen.findByText('Too many failed attempts: the account is locked for 15 minutes.');
    expect(router.state.location.pathname).toBe('/login');
  });

  it('says so when the account has no passkey here any more, or the sign-in expired', async () => {
    let asked = 0;
    const api = fakeApi({
      'POST /v1/admin/auth/refresh': () => problem(401, 'refresh_invalid'),
      'POST /v1/admin/auth/login': () => ({ mfaToken: MFA, enrollRequired: false, expiresAt: later(), passkey: true }),
      'POST /v1/admin/auth/passkey/options': () => (++asked === 1 ? problem(409, 'conflict', { reason: 'no_passkey' }) : problem(401, 'unauthorized')),
    });
    const user = userEvent.setup();
    renderPanel('/login', api);
    await enterCredentials(user);
    const button = await screen.findByRole('button', { name: 'Sign in with a passkey' });
    await user.click(button);
    await screen.findByText('This account has no passkey on this panel’s address. Enter the code.');
    expect(credentials.get).not.toHaveBeenCalled();
    await user.click(button);
    await screen.findByText('The sign-in expired (after 5 minutes). Start again with your e-mail and password.');
  });

  it('is not offered without a passkey here, or where the browser has none', async () => {
    startPendingSignIn({ mfaToken: MFA, enrollRequired: false, passkey: false, expiresAtMs: Date.now() + 300_000, email: 'owner@example.com', returnTo: '/' });
    const first = renderPanel('/login/totp', fakeApi({}));
    await screen.findByRole('heading', { name: 'Enter your code' });
    expect(screen.queryByRole('button', { name: 'Sign in with a passkey' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText('Authentication code'));
    first.unmount();

    withoutWebAuthn();
    startPendingSignIn({ mfaToken: MFA, enrollRequired: false, passkey: true, expiresAtMs: Date.now() + 300_000, email: 'owner@example.com', returnTo: '/' });
    renderPanel('/login/totp', fakeApi({}));
    await screen.findByRole('heading', { name: 'Enter your code' });
    expect(screen.queryByRole('button', { name: 'Sign in with a passkey' })).toBeNull();
    expect(screen.getByLabelText('Authentication code')).toBeTruthy();
  });

  it('reads «ورود با کلید عبور» in Persian', async () => {
    startPendingSignIn({ mfaToken: MFA, enrollRequired: false, passkey: true, expiresAtMs: Date.now() + 300_000, email: 'owner@example.com', returnTo: '/' });
    renderPanel('/login/totp', fakeApi({}), { locale: 'fa' });
    expect(await screen.findByRole('button', { name: 'ورود با کلید عبور' })).toBeTruthy();
    expect(screen.getByText('یا کد را وارد کنید')).toBeTruthy();
  });
});

const sessions = { items: [{ id: '77', createdAt: later(-60_000), refreshedAt: later(-1_000), expiresAt: later(3_600_000), ip: '203.0.113.9', userAgent: null, current: true, mfa: true }] };

function passkey(id: string, name: string, extra: Partial<AdminPasskey> = {}): AdminPasskey {
  return { id, name, createdAt: '2026-12-01T10:00:00.000Z', lastUsedAt: null, backedUp: false, thisDomain: true, ...extra };
}

describe('the passkeys on the security page', () => {
  it('lists them with their badges, and adds, renames and removes one', async () => {
    signInAs(owner);
    credentials.create.mockRejectedValueOnce(new DOMException('already registered', 'InvalidStateError')).mockResolvedValueOnce(attestation);
    const api = fakeApi({
      'GET /v1/admin/me/sessions': () => sessions,
      'GET /v1/admin/me/passkeys': () => ({
        items: [passkey('5', 'Laptop', { backedUp: true, lastUsedAt: '2026-12-10T08:00:00.000Z' }), passkey('6', 'Old phone', { thisDomain: false })],
      }),
      'POST /v1/admin/me/passkeys/options': (call) =>
        (call.body as { currentPassword: string }).currentPassword === 'correct horse battery'
          ? creationOptions
          : problem(422, 'field_invalid', { errors: [{ pointer: '/currentPassword', code: 'wrong', message: 'The current password is not right.' }] }),
      'POST /v1/admin/me/passkeys': (call) => [201, passkey('7', (call.body as { name: string }).name, { backedUp: true })],
      'PATCH /v1/admin/me/passkeys/5': (call) => passkey('5', (call.body as { name: string }).name, { backedUp: true }),
      'DELETE /v1/admin/me/passkeys/6': () => undefined,
    });
    const user = userEvent.setup();
    renderPanel('/me/security', api);

    const laptop = (await screen.findByText('Laptop')).closest('li')!;
    expect(within(laptop).getByText('Synced')).toBeTruthy();
    expect(within(laptop).queryByText('Another domain')).toBeNull();
    const old = screen.getByText('Old phone').closest('li')!;
    expect(within(old).getByText('Another domain')).toBeTruthy();
    expect(within(old).getByText(/not used yet/)).toBeTruthy();
    expect(screen.getByText(/was made on another address of the panel/)).toBeTruthy();

    // Add: a name and the current password, then the browser's ceremony.
    await user.click(screen.getByRole('button', { name: 'Add a passkey' }));
    let dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('button', { name: 'Continue' }));
    expect(dialog.getAllByText('Required.')).toHaveLength(2);
    expect(api.of('POST /v1/admin/me/passkeys/options')).toEqual([]);
    await user.type(dialog.getByLabelText('Name'), 'Work key');
    await user.type(dialog.getByLabelText('Current password'), 'wrong password');
    await user.click(dialog.getByRole('button', { name: 'Continue' }));
    await dialog.findByText('The current password is not right.');
    expect(credentials.create).not.toHaveBeenCalled();

    await user.clear(dialog.getByLabelText('Current password'));
    await user.type(dialog.getByLabelText('Current password'), 'correct horse battery');
    // This device already holds one (the API's excludeCredentials): nothing is sent.
    await user.click(dialog.getByRole('button', { name: 'Continue' }));
    await dialog.findByText('This device already holds a passkey of this account.');
    expect(api.of('POST /v1/admin/me/passkeys')).toEqual([]);

    await user.click(dialog.getByRole('button', { name: 'Continue' }));
    await screen.findByText('Passkey added.');
    expect(screen.queryByRole('dialog')).toBeNull();
    const created = credentials.create.mock.calls[1]?.[0] as { publicKey: { user: { id: ArrayBuffer; name: string }; excludeCredentials: { id: ArrayBuffer }[] } };
    expect(new Uint8Array(created.publicKey.user.id)).toHaveLength(32);
    expect([...new Uint8Array(created.publicKey.excludeCredentials[0]!.id)]).toEqual([1, 2, 3]);
    expect(api.of('POST /v1/admin/me/passkeys')[0]?.body).toEqual({
      name: 'Work key',
      credential: {
        id: 'CAkK',
        rawId: 'CAkK',
        type: 'public-key',
        authenticatorAttachment: 'platform',
        clientExtensionResults: { credProps: { rk: true } },
        response: { attestationObject: 'Cw', clientDataJSON: 'DA', transports: ['internal', 'hybrid'], publicKeyAlgorithm: -7, publicKey: 'DQ', authenticatorData: 'Dg' },
      },
    });
    expect(screen.getByText('Work key').closest('li')).not.toBeNull();

    // Rename.
    await user.click(within(screen.getByText('Laptop').closest('li')!).getByRole('button', { name: 'Rename' }));
    dialog = within(await screen.findByRole('dialog'));
    const name = dialog.getByLabelText('Name');
    expect((name as HTMLInputElement).value).toBe('Laptop');
    await user.clear(name);
    await user.type(name, 'Home laptop');
    await user.click(dialog.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('Passkey renamed.');
    expect(api.of('PATCH /v1/admin/me/passkeys/5')[0]?.body).toEqual({ name: 'Home laptop' });
    expect(screen.getByText('Home laptop')).toBeTruthy();

    // Remove: the current password is asked first.
    await user.click(within(screen.getByText('Old phone').closest('li')!).getByRole('button', { name: 'Remove' }));
    const confirm = within(await screen.findByRole('alertdialog'));
    expect(confirm.getByText(/Nobody is signed out/)).toBeTruthy();
    await user.click(confirm.getByRole('button', { name: 'Remove' }));
    expect(confirm.getByText('Required.')).toBeTruthy();
    await user.type(confirm.getByLabelText('Current password'), 'correct horse battery');
    await user.click(confirm.getByRole('button', { name: 'Remove' }));
    await screen.findByText('Passkey removed.');
    expect(api.of('DELETE /v1/admin/me/passkeys/6')[0]?.body).toEqual({ currentPassword: 'correct horse battery' });
    await waitFor(() => expect(screen.queryByText('Old phone')).toBeNull());
  });

  it('stops adding at the most an account may have', async () => {
    signInAs(owner);
    const api = fakeApi({
      'GET /v1/admin/me/sessions': () => sessions,
      'GET /v1/admin/me/passkeys': () => ({ items: Array.from({ length: 10 }, (_, i) => passkey(String(i + 1), `Key ${i + 1}`)) }),
    });
    renderPanel('/me/security', api);
    await screen.findByText('Key 10');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Add a passkey' }).disabled).toBe(true);
    expect(screen.getByText('At most 10 passkeys per account. Remove one to add another.')).toBeTruthy();
  });

  it('is not there where the browser cannot use passkeys, or before the authenticator is set up', async () => {
    withoutWebAuthn();
    signInAs(owner);
    const api = fakeApi({ 'GET /v1/admin/me/sessions': () => sessions });
    const first = renderPanel('/me/security', api);
    await screen.findByText('This session');
    expect(screen.queryByText('Passkeys')).toBeNull();
    first.unmount();

    withWebAuthn();
    signInAs({ ...owner, totpEnabled: false, totpRequired: false });
    renderPanel('/me/security', api);
    await screen.findByText('This session');
    expect(screen.queryByText('Passkeys')).toBeNull();
    expect(api.of('GET /v1/admin/me/passkeys')).toEqual([]);
  });
});
