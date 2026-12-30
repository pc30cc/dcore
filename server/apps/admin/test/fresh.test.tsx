import type { AdminPasskey } from '@app/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFile, apiRequest } from '../src/lib/api';
import { asApiError, type ApiError } from '../src/lib/http';
import { problemText } from '../src/lib/problemText';
import { translate } from '../src/i18n/translate';
import { fakeApi, owner, problem, renderPanel, resetPanel, signInAs, type Handler } from './panel';

/**
 * The password asked for again: a request the API refuses with
 * `fresh_required` opens one dialog over any page, and once the password (or
 * a passkey of this address) was given the same request goes out again. The
 * page that sent it knows nothing of it.
 */

const PLACE = '/me/security';
const refused = () => problem(403, 'forbidden', { reason: 'fresh_required' });
const until = () => new Date(Date.now() + 600_000).toISOString();

/** The API as it is with a password given too long ago: every write is refused until it was given again. */
function guarded(password: string, handlers: Record<string, Handler> = {}) {
  let fresh = false;
  const api = fakeApi({
    'GET /v1/admin/me/sessions': () => ({ items: [] }),
    'POST /v1/admin/auth/confirm': ({ body }) => {
      if ((body as { password: string }).password !== password) return problem(422, 'validation_failed', { errors: [{ pointer: '/password', code: 'wrong', message: 'The password is not right.' }] });
      fresh = true;
      return { until: until() };
    },
    'PATCH /v1/admin/plans/plus': ({ body }) => (fresh ? { saved: body } : refused()),
    'POST /v1/admin/store-products': ({ body }) => (fresh ? { made: body } : refused()),
    'GET /v1/admin/an-export': () => (fresh ? new Response('a,b', { headers: { 'content-type': 'text/csv' } }) : refused()),
    ...handlers,
  });
  return { api, freshen: () => (fresh = true) };
}

const patch = (body: unknown = { sort: 3 }) => apiRequest('/v1/admin/plans/plus', { method: 'PATCH', body });

async function open(api: ReturnType<typeof fakeApi>) {
  signInAs(owner);
  renderPanel(PLACE, api);
  await screen.findByRole('navigation', { name: 'Sections' });
}

const dialog = async () => within(await screen.findByRole('dialog', { name: 'Enter your password again' }));

beforeEach(() => resetPanel());

describe('a refused change that wants the password again', () => {
  it('asks for it, then sends the same request once more and answers as if it had never been refused', async () => {
    const { api } = guarded('correct horse');
    await open(api);
    const user = userEvent.setup();
    let answer: unknown = null;
    void act(() => void patch({ sort: 7 }).then((it) => (answer = it), () => undefined));

    const asked = await dialog();
    asked.getByText(/more than 10 minutes ago/);
    expect(answer).toBeNull();
    // The password manager is told whose password it is.
    expect(document.querySelector<HTMLInputElement>('input[autocomplete="username"]')?.value).toBe(owner.email);
    await user.type(asked.getByLabelText('Password'), 'correct horse{Enter}');

    await waitFor(() => expect(answer).toEqual({ saved: { sort: 7 } }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.of('POST /v1/admin/auth/confirm').map((call) => call.body)).toEqual([{ password: 'correct horse' }]);
    expect(api.of('PATCH /v1/admin/plans/plus').map((call) => call.body)).toEqual([{ sort: 7 }, { sort: 7 }]);
  });

  it('says a wrong password is wrong and stays, without sending the change', async () => {
    const { api } = guarded('correct horse');
    await open(api);
    const user = userEvent.setup();
    let answer: unknown = null;
    void act(() => void patch().then((it) => (answer = it), () => undefined));

    const asked = await dialog();
    const field = asked.getByLabelText('Password');
    await user.click(asked.getByRole('button', { name: 'Confirm and carry on' }));
    asked.getByText('Required.');
    expect(api.of('POST /v1/admin/auth/confirm')).toHaveLength(0);
    await user.type(field, 'a guess{Enter}');
    await asked.findByText('This password is not right.');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(api.of('PATCH /v1/admin/plans/plus')).toHaveLength(1);

    await user.clear(field);
    await user.type(field, 'correct horse{Enter}');
    await waitFor(() => expect(answer).toEqual({ saved: { sort: 3 } }));
  });

  it('leaves the refusal standing when it is closed: nothing goes out again, and its words say nothing was saved', async () => {
    const { api } = guarded('correct horse');
    await open(api);
    const user = userEvent.setup();
    let failure: ApiError | null = null;
    void act(() => void patch().catch((error: unknown) => (failure = asApiError(error))));

    await user.click((await dialog()).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(failure).not.toBeNull());
    expect(failure!.reason).toBe('fresh_required');
    expect(problemText(failure!, (key, values) => translate('en', key, values ?? {}, ''), 'en')).toBe('This needs your password again. Nothing was saved.');
    expect(api.of('PATCH /v1/admin/plans/plus')).toHaveLength(1);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // The next refusal asks again.
    void act(() => void patch().catch(() => undefined));
    await dialog();
  });

  it('asks once for whatever is refused at the same moment, a file included', async () => {
    const { api } = guarded('correct horse');
    await open(api);
    const user = userEvent.setup();
    const answers: unknown[] = [];
    void act(() => {
      void patch().then((it) => answers.push(it));
      void apiRequest('/v1/admin/store-products', { method: 'POST', body: { a: 1 } }).then((it) => answers.push(it));
      void apiFile('/v1/admin/an-export').then(async (file) => answers.push(await file.text()));
    });
    const asked = await dialog();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    await user.type(asked.getByLabelText('Password'), 'correct horse{Enter}');
    await waitFor(() => expect(answers).toHaveLength(3));
    expect(answers).toEqual(expect.arrayContaining([{ saved: { sort: 3 } }, { made: { a: 1 } }, 'a,b']));
    expect(api.of('POST /v1/admin/auth/confirm')).toHaveLength(1);
  });

  it('says how long to wait after too many wrong passwords', async () => {
    const { api } = guarded('correct horse', { 'POST /v1/admin/auth/confirm': () => problem(429, 'rate_limited', { retryAfterSeconds: 1_200 }) });
    await open(api);
    const user = userEvent.setup();
    void act(() => void patch().catch(() => undefined));
    const asked = await dialog();
    await user.type(asked.getByLabelText('Password'), 'again{Enter}');
    expect((await asked.findByRole('alert')).textContent).toContain('20 minutes');
  });

  it('leaves every other refusal to the page: only this one asks', async () => {
    const { api } = guarded('correct horse', { 'PATCH /v1/admin/plans/plus': () => problem(403, 'forbidden', { reason: 'owner_only' }) });
    await open(api);
    await expect(patch()).rejects.toMatchObject({ status: 403, reason: 'owner_only' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('refuses at once where no dialog could be shown', async () => {
    const { api } = guarded('correct horse');
    signInAs(owner);
    const { unmount } = renderPanel(PLACE, api);
    await screen.findByRole('navigation', { name: 'Sections' });
    unmount();
    await expect(patch()).rejects.toMatchObject({ reason: 'fresh_required' });
  });
});

describe('with a passkey of this address', () => {
  const bytes = (...values: number[]) => new Uint8Array(values).buffer;
  const passkey = (thisDomain: boolean): AdminPasskey => ({ id: '1', name: 'Laptop', createdAt: '2026-11-01T10:00:00.000Z', lastUsedAt: null, backedUp: false, thisDomain });
  const credentials = { get: vi.fn() };

  beforeEach(() => {
    credentials.get.mockReset();
    (globalThis as { PublicKeyCredential?: unknown }).PublicKeyCredential = class PublicKeyCredential {};
    Object.defineProperty(navigator, 'credentials', { value: credentials, configurable: true });
  });
  afterEach(() => {
    delete (globalThis as { PublicKeyCredential?: unknown }).PublicKeyCredential;
  });

  const withPasskey = (thisDomain = true) => {
    const it = guarded('correct horse', {
      'GET /v1/admin/me/passkeys': () => ({ items: [passkey(thisDomain)] }),
      'POST /v1/admin/auth/confirm/passkey/options': () => ({ challenge: 'A'.repeat(43), timeout: 120_000, rpId: 'panel.test', allowCredentials: [{ id: 'AQID', type: 'public-key' }], userVerification: 'required' }),
      'POST /v1/admin/auth/confirm/passkey': () => {
        it.freshen();
        return { until: until() };
      },
    });
    return it;
  };

  it('offers the passkey first, above the password, and one touch is enough', async () => {
    credentials.get.mockResolvedValue({
      id: 'AQID',
      rawId: bytes(1, 2, 3),
      type: 'public-key',
      authenticatorAttachment: 'platform',
      response: { authenticatorData: bytes(4), clientDataJSON: bytes(5), signature: bytes(6), userHandle: bytes(7) },
      getClientExtensionResults: () => ({}),
    });
    const { api } = withPasskey();
    await open(api);
    const user = userEvent.setup();
    let answer: unknown = null;
    void act(() => void patch().then((it) => (answer = it), () => undefined));
    const asked = await dialog();
    const button = asked.getByRole('button', { name: 'Confirm with a passkey' });
    expect(button.compareDocumentPosition(asked.getByLabelText('Password')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(button);
    await waitFor(() => expect(answer).toEqual({ saved: { sort: 3 } }));
    expect(api.of('POST /v1/admin/auth/confirm/passkey')[0]?.body).toMatchObject({ credential: { id: 'AQID' } });
    expect(api.of('POST /v1/admin/auth/confirm')).toHaveLength(0);
  });

  it('leaves the password when the passkey was not used, and says so', async () => {
    credentials.get.mockRejectedValue(new DOMException('The operation either timed out or was not allowed.', 'NotAllowedError'));
    const { api } = withPasskey();
    await open(api);
    const user = userEvent.setup();
    let answer: unknown = null;
    void act(() => void patch().then((it) => (answer = it), () => undefined));
    const asked = await dialog();
    await user.click(asked.getByRole('button', { name: 'Confirm with a passkey' }));
    expect((await asked.findByRole('alert')).textContent).toContain('No passkey was used.');
    await user.type(asked.getByLabelText('Password'), 'correct horse{Enter}');
    await waitFor(() => expect(answer).toEqual({ saved: { sort: 3 } }));
  });

  it('offers none that was made for another address', async () => {
    const { api } = withPasskey(false);
    await open(api);
    void act(() => void patch().catch(() => undefined));
    const asked = await dialog();
    expect(asked.queryByRole('button', { name: 'Confirm with a passkey' })).toBeNull();
    asked.getByLabelText('Password');
  });
});
