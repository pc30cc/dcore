import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { messages } from '../src/i18n/messages';
import { finishSignIn, logout, refreshSession } from '../src/lib/auth';
import { setFetchForTests } from '../src/lib/http';
import { accessToken, sessionState } from '../src/lib/session';
import { groupSecret, normalizeCode, safeReturnPath } from '../src/lib/signIn';
import { fakeApi, menuLinks, owner, problem, renderPanel, resetPanel } from './panel';

const MFA = `amf1.${'a'.repeat(43)}`;
const later = () => new Date(Date.now() + 300_000).toISOString();
const token = (value = 'access-1') => ({ accessToken: value, expiresAt: new Date(Date.now() + 600_000).toISOString() });
const OTPAUTH = 'otpauth://totp/Test:owner%40example.com?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Test&algorithm=SHA1&digits=6&period=30';
const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

beforeEach(() => {
  resetPanel();
});

async function enterCredentials(user: ReturnType<typeof userEvent.setup>, password = 'correct horse battery') {
  await user.type(await screen.findByLabelText('Work e-mail'), 'owner@example.com');
  await user.type(screen.getByLabelText('Password', { exact: true }), password);
  await user.click(screen.getByRole('button', { name: 'Continue' }));
}

describe('sign-in', () => {
  it('signs in with e-mail, password and a code, then opens the page asked for', async () => {
    const api = fakeApi({
      'POST /v1/admin/auth/refresh': () => problem(401, 'refresh_invalid'),
      'POST /v1/admin/auth/login': () => ({ mfaToken: MFA, enrollRequired: false, expiresAt: later() }),
      'POST /v1/admin/auth/totp': () => token(),
      'GET /v1/admin/me': () => owner,
      'GET /v1/admin/plans': () => ({ items: [], catalog: { flags: [], quotas: [] } }),
    });
    const user = userEvent.setup();
    const { router } = renderPanel('/revenue/plans', api);

    // No session yet: the guard tries the refresh cookie once, then asks to sign in.
    await screen.findByRole('heading', { name: 'Sign in to Test Admin' });
    expect(api.of('POST /v1/admin/auth/refresh')[0]?.credentials).toBe('include');
    await enterCredentials(user);
    expect(api.of('POST /v1/admin/auth/login')[0]?.body).toEqual({ email: 'owner@example.com', password: 'correct horse battery' });

    await screen.findByRole('heading', { name: 'Enter your code' });
    // Persian digits count; the code goes once it has 6 digits.
    await user.type(screen.getByLabelText('Authentication code'), '۱۲۳۴۵۶');
    await screen.findByRole('heading', { name: 'Plans' });
    expect(router.state.location.pathname).toBe('/revenue/plans');
    const sent = api.of('POST /v1/admin/auth/totp')[0];
    expect(sent?.body).toEqual({ mfaToken: MFA, code: '123456' });
    // The refresh cookie is set on the code step's answer, so that request carries credentials.
    expect(sent?.credentials).toBe('include');
    expect(api.of('GET /v1/admin/me')[0]?.authorization).toBe('Bearer access-1');
    expect(api.of('GET /v1/admin/plans')[0]?.authorization).toBe('Bearer access-1');
    expect(api.of('GET /v1/admin/plans')[0]?.credentials).toBe('omit');
  });

  it('answers every refused password the same way and says when the account locks', async () => {
    const api = fakeApi({
      'POST /v1/admin/auth/refresh': () => problem(401, 'refresh_invalid'),
      'POST /v1/admin/auth/login': () => problem(401, 'unauthorized', { detail: 'E-mail or password not valid.' }),
    });
    const user = userEvent.setup();
    renderPanel('/login', api);
    await screen.findByText(/After 5 failed attempts/);
    await enterCredentials(user, 'wrong');
    await screen.findByText(/The e-mail or password is not right, or the account is locked for 15 minutes/);
  });

  it('keeps the password’s eye on the side the field leaves free, in a right-to-left page too', async () => {
    const api = fakeApi({ 'POST /v1/admin/auth/refresh': () => problem(401, 'refresh_invalid') });
    renderPanel('/login', api, { locale: 'fa' });
    const field = await screen.findByLabelText('رمز عبور', { selector: 'input' });
    const eye = screen.getByRole('button', { name: 'نمایش رمز' });
    expect(document.documentElement.dir).toBe('rtl');
    // pe-10 on the field and end-1 on the button resolve against one direction: the box that holds both.
    expect(field.className).toContain('pe-10');
    expect(eye.className).toContain('end-1');
    expect(field.parentElement?.closest('[dir]')).toBe(eye.closest('[dir]'));
    expect(eye.closest('[dir]')?.getAttribute('dir')).toBe('ltr');
  });

  it('says how many codes are left, and goes back to the password when the account locks', async () => {
    let codes = 0;
    const api = fakeApi({
      'POST /v1/admin/auth/refresh': () => problem(401, 'refresh_invalid'),
      'POST /v1/admin/auth/login': () => ({ mfaToken: MFA, enrollRequired: false, expiresAt: later() }),
      'POST /v1/admin/auth/totp': () => (++codes === 1 ? problem(400, 'otp_invalid', { attemptsLeft: 3 }) : problem(429, 'otp_locked')),
    });
    const user = userEvent.setup();
    const { router } = renderPanel('/login', api);
    await enterCredentials(user);
    const code = await screen.findByLabelText('Authentication code');
    await user.type(code, '000000');
    await screen.findByText('Wrong code. 3 attempts left before the account locks for 15 minutes.');
    expect((code as HTMLInputElement).value).toBe('');
    await user.type(code, '111111');
    // The ticket is over: the password step says the account is locked.
    await screen.findByText('Too many failed attempts: the account is locked for 15 minutes.');
    expect(router.state.location.pathname).toBe('/login');
    // And the code step cannot be reopened without a new ticket.
    await router.navigate('/login/totp');
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
  });

  it('sends an expired ticket back to the password step with a notice', async () => {
    const api = fakeApi({
      'POST /v1/admin/auth/refresh': () => problem(401, 'refresh_invalid'),
      'POST /v1/admin/auth/login': () => ({ mfaToken: MFA, enrollRequired: false, expiresAt: later() }),
      'POST /v1/admin/auth/totp': () => problem(401, 'unauthorized'),
    });
    const user = userEvent.setup();
    renderPanel('/login', api);
    await enterCredentials(user);
    await user.type(await screen.findByLabelText('Authentication code'), '123456');
    await screen.findByText('The sign-in expired (after 5 minutes). Start again with your e-mail and password.');
    expect(screen.getByRole('heading', { name: 'Sign in to Test Admin' })).toBeTruthy();
  });

  it('enrols the authenticator on the first sign-in: one secret, a QR drawn in the page, the key by hand', async () => {
    const api = fakeApi({
      'POST /v1/admin/auth/refresh': () => problem(401, 'refresh_invalid'),
      'POST /v1/admin/auth/login': () => ({ mfaToken: MFA, enrollRequired: true, expiresAt: later() }),
      'POST /v1/admin/auth/totp/enroll': () => ({ otpauthUri: OTPAUTH, secret: SECRET }),
      'POST /v1/admin/auth/totp/confirm': () => token('access-2'),
      'GET /v1/admin/me': () => ({ ...owner, totpEnabled: true }),
    });
    const user = userEvent.setup();
    const { router } = renderPanel('/login', api);
    await enterCredentials(user);
    await screen.findByRole('heading', { name: 'Set up your authenticator' });
    const qr = await screen.findByRole('img', { name: 'QR code for your authenticator app' });
    expect(qr.tagName.toLowerCase()).toBe('svg');
    expect(qr.querySelectorAll('path').length).toBeGreaterThan(0);
    expect(screen.getByText(groupSecret(SECRET))).toBeTruthy();
    // Three numbered steps: the list numbers them, the words carry no number of their own.
    const steps = within(screen.getByText('Scan this QR code with it, or type the key in by hand.').closest('ol')!).getAllByRole('listitem');
    expect(steps.map((step) => step.querySelector('span:last-child')?.textContent)).toEqual([
      'Install an authenticator app on your phone (any app with TOTP codes).',
      'Scan this QR code with it, or type the key in by hand.',
      'Enter the 6-digit code the app shows.',
    ]);
    for (const step of steps) expect(step.querySelector('span:last-child')?.textContent).not.toMatch(/^\s*[\d۰-۹]/);
    expect(steps.map((step) => step.querySelector('[aria-hidden="true"]')?.textContent)).toEqual(['1', '2', '3']);
    for (const locale of ['en', 'fa', 'tr'] as const) {
      for (const key of ['enroll.step1', 'enroll.step2', 'enroll.step3'] as const) expect(messages[locale][key], `${locale} ${key}`).not.toMatch(/^\s*[\d۰-۹]/);
    }
    // StrictMode runs effects twice: the secret is still asked once (a second ask would replace it).
    expect(api.of('POST /v1/admin/auth/totp/enroll')).toHaveLength(1);
    // No request leaves the page to draw the code.
    expect(api.calls.every((call) => call.path.startsWith('/v1/admin/'))).toBe(true);

    await user.type(screen.getByLabelText('Code from the app'), '654321');
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(api.of('POST /v1/admin/auth/totp/confirm')[0]?.body).toEqual({ mfaToken: MFA, code: '654321' });
    expect(api.of('POST /v1/admin/auth/totp/confirm')[0]?.credentials).toBe('include');
  });

  it('opens the panel straight away with a refresh cookie from an earlier visit', async () => {
    const api = fakeApi({
      'POST /v1/admin/auth/refresh': () => token('access-3'),
      'GET /v1/admin/me': () => owner,
      'GET /v1/admin/plans': () => ({ items: [], catalog: { flags: [], quotas: [] } }),
    });
    renderPanel('/revenue/plans', api);
    await screen.findByRole('heading', { name: 'Plans' });
    expect(api.of('POST /v1/admin/auth/login')).toHaveLength(0);
  });

  it('asks to sign in again when the session ends under an open panel', async () => {
    let refreshes = 0;
    const api = fakeApi({
      // The first refresh opens the panel; the session is then revoked elsewhere.
      'POST /v1/admin/auth/refresh': () => (++refreshes === 1 ? token('access-4') : problem(401, 'refresh_invalid')),
      'GET /v1/admin/me': () => owner,
      'GET /v1/admin/plans': () => problem(401, 'unauthorized'),
    });
    const { router } = renderPanel('/revenue/plans', api);
    await screen.findByText('Your session ended');
    expect(router.state.location.pathname).toBe('/login');
    // The refused read asked for one refresh, which the API refused too: no loop.
    expect(refreshes).toBe(2);
    expect(api.of('GET /v1/admin/plans').every((call) => call.authorization === 'Bearer access-4')).toBe(true);
  });

  it('signs out: the API forgets the session and the sign-in page says so', async () => {
    const api = fakeApi({
      'POST /v1/admin/auth/refresh': () => token('access-5'),
      'GET /v1/admin/me': () => owner,
      'POST /v1/admin/auth/logout': () => undefined,
    });
    const user = userEvent.setup();
    renderPanel('/', api);
    await user.click(await screen.findByRole('button', { name: /Your account/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
    await screen.findByText('You are signed out.');
    const logout = api.of('POST /v1/admin/auth/logout')[0];
    expect(logout?.credentials).toBe('include');
    expect(logout?.authorization).toBe('Bearer access-5');
  });

  it('shows only the sections the roles reach', async () => {
    const api = fakeApi({
      'POST /v1/admin/auth/refresh': () => token(),
      'GET /v1/admin/me': () => ({ ...owner, roles: ['analyst'], permissions: ['dashboard.read'] }),
    });
    const { router } = renderPanel('/', api);
    expect((await menuLinks()).map(([name]) => name)).toEqual(['Today', 'Statistics']);
    expect(screen.queryByRole('link', { name: 'Plans' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Admins' })).toBeNull();
    await router.navigate('/revenue/plans');
    await screen.findByText('No access');
  });
});

/** An answer the test gives when it chooses: `answer` resolves the request still waiting. */
function deferred() {
  let answer!: (value: unknown) => void;
  const promise = new Promise<unknown>((resolve) => {
    answer = resolve;
  });
  return { promise, answer };
}

describe('sign-in while the start-up refresh is out', () => {
  it('sends the password only once the start-up refresh has answered, the button busy meanwhile', async () => {
    const refresh = deferred();
    const api = fakeApi({
      'POST /v1/admin/auth/refresh': () => refresh.promise,
      'POST /v1/admin/auth/login': () => ({ mfaToken: MFA, enrollRequired: false, expiresAt: later() }),
      'POST /v1/admin/auth/totp': () => token(),
      'GET /v1/admin/me': () => owner,
    });
    const user = userEvent.setup();
    const { router } = renderPanel('/login', api);
    await enterCredentials(user);
    // Submitted while the refresh is out: busy, and nothing sent after the refresh yet.
    const busy = await screen.findByRole('button', { name: 'Checking…' });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    expect(api.of('POST /v1/admin/auth/login')).toHaveLength(0);
    // The refresh is refused (no session): the password goes now, after it.
    refresh.answer(problem(401, 'refresh_invalid'));
    await screen.findByRole('heading', { name: 'Enter your code' });
    const order = api.calls.map((call) => call.path);
    expect(order.indexOf('/v1/admin/auth/login')).toBeGreaterThan(order.indexOf('/v1/admin/auth/refresh'));
    expect(api.of('POST /v1/admin/auth/login')).toHaveLength(1);
    await user.type(screen.getByLabelText('Authentication code'), '123456');
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(sessionState().status).toBe('signedIn');
  });

  it('opens the panel without the password when the start-up refresh signs in after all', async () => {
    const refresh = deferred();
    const api = fakeApi({
      'POST /v1/admin/auth/refresh': () => refresh.promise,
      'GET /v1/admin/me': () => owner,
    });
    const user = userEvent.setup();
    const { router } = renderPanel('/login', api);
    await enterCredentials(user);
    refresh.answer(token('access-7'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(api.of('POST /v1/admin/auth/login')).toHaveLength(0);
    expect(accessToken()).toBe('access-7');
  });

  it('keeps a sign-in when a refresh sent before it is refused afterwards', async () => {
    const refresh = deferred();
    const api = fakeApi({ 'POST /v1/admin/auth/refresh': () => refresh.promise, 'GET /v1/admin/me': () => owner });
    setFetchForTests(api.fetchFn);
    const out = refreshSession();
    // The sign-in completes (a deployment without the second factor) while the refresh is still out.
    await finishSignIn(token('access-8'));
    expect(sessionState().status).toBe('signedIn');
    refresh.answer(problem(401, 'refresh_invalid'));
    expect(await out).toBe(true);
    expect(sessionState().status).toBe('signedIn');
    expect(accessToken()).toBe('access-8');
  });

  it('stays signed out when a refresh sent before the sign-out succeeds afterwards', async () => {
    const refresh = deferred();
    const api = fakeApi({ 'POST /v1/admin/auth/refresh': () => refresh.promise, 'GET /v1/admin/me': () => owner, 'POST /v1/admin/auth/logout': () => undefined });
    setFetchForTests(api.fetchFn);
    await finishSignIn(token('access-9'));
    const out = refreshSession();
    await logout();
    refresh.answer(token('access-10'));
    expect(await out).toBe(false);
    expect(sessionState().status).toBe('signedOut');
    expect(accessToken()).toBeNull();
  });
});

describe('sign-in helpers', () => {
  it('reads codes typed in any digits and keeps 6', () => {
    expect(normalizeCode('۱۲۳ ۴۵۶')).toBe('123456');
    expect(normalizeCode('١٢٣٤٥٦٧')).toBe('123456');
    expect(normalizeCode('12-34-56')).toBe('123456');
  });

  it('only returns to panel paths', () => {
    expect(safeReturnPath('/revenue/plans?x=1')).toBe('/revenue/plans?x=1');
    expect(safeReturnPath('//evil.example.com')).toBe('/');
    expect(safeReturnPath('https://evil.example.com')).toBe('/');
    expect(safeReturnPath('/login/totp')).toBe('/');
    expect(safeReturnPath(undefined)).toBe('/');
  });

  it('groups the secret by four for typing', () => {
    expect(groupSecret('ABCDEFGHIJ')).toBe('ABCD EFGH IJ');
  });

  it('says what to do when the API cannot be reached, in other words than its title', async () => {
    const api = fakeApi({
      'POST /v1/admin/auth/refresh': () => {
        throw new TypeError('Failed to fetch');
      },
    });
    for (const locale of ['en', 'fa', 'tr'] as const) {
      resetPanel();
      const view = renderPanel('/revenue/plans', api, { locale });
      const title = messages[locale]['session.unreachable.title'];
      const body = messages[locale]['session.unreachable.body'];
      expect(await screen.findByText(title)).toBeTruthy();
      expect(screen.getByText(body)).toBeTruthy();
      expect(body.includes(title), locale).toBe(false);
      view.unmount();
    }
  });

  it('says a spent refresh limit is a limit, not an outage, with when to try again', async () => {
    const api = fakeApi({ 'POST /v1/admin/auth/refresh': () => problem(429, 'rate_limited', { retryAfterSeconds: 600 }) });
    renderPanel('/revenue/plans', api);
    expect(await screen.findByText('Too many sign-ins')).toBeTruthy();
    expect(screen.getByText('Too many requests. Try again in 10 minutes.')).toBeTruthy();
    expect(screen.queryByText(/cannot be reached/)).toBeNull();
  });
});
