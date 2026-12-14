import { STORAGE_REQUEST_ALTERED, expandGrants, type AdminStorageMember } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { messages } from '../src/i18n/messages';
import { firstCopyRange } from '../src/lib/storageForm';
import { fakeApi, owner, problem, renderPanel, resetPanel, signInAs, type Call } from './panel';
import { at, ftpBackup, member, pool, primary } from './storageFixtures';

/**
 * The storage dialogs: a store's fields per kind (ArvanCloud always
 * encrypted; encryption and sizes locked once added), keys never filled in,
 * the location locked on an edit, FTP's absolute folder, "Save and test";
 * the Test polled until its result, a certificate pinned by the fingerprint
 * the owner pastes (the one the server showed is never shown); turning on
 * with the first copy's range, the bucket acknowledgement and the typed
 * name; the ways to remove a store and why one is not offered; a new mark.
 */

const theOwner = { ...owner, permissions: expandGrants(['*']) };
const realMatchMedia = window.matchMedia;

beforeEach(() => {
  resetPanel();
  signInAs(theOwner);
  window.matchMedia = ((query: string) => ({ matches: query.includes('min-width'), media: query, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false }));
});

afterEach(() => {
  window.matchMedia = realMatchMedia;
});

/** A pool that a write can change (the next read answers it). */
function stateful(members: AdminStorageMember[], extra: Record<string, (call: Call, set: (m: AdminStorageMember) => void) => unknown> = {}) {
  let current = members;
  const set = (m: AdminStorageMember) => {
    current = current.some((x) => x.id === m.id) ? current.map((x) => (x.id === m.id ? m : x)) : [...current, m];
  };
  return fakeApi({
    'GET /v1/admin/storage': () => pool(current),
    ...Object.fromEntries(Object.entries(extra).map(([key, handler]) => [key, (call: Call) => handler(call, set)])),
  });
}

async function card(name: string): Promise<HTMLElement> {
  return (await screen.findByRole('heading', { level: 2, name })).closest<HTMLElement>('[data-member]')!;
}

const passedTest = (when: string) => ({
  at: when,
  ok: true,
  current: true,
  steps: [
    { step: 'connect' as const, ok: true, ms: 35 },
    { step: 'write' as const, ok: true, ms: 200 },
    { step: 'read' as const, ok: true, ms: 100 },
    { step: 'gone' as const, ok: true, ms: 20 },
  ],
  listMode: null,
  rateCodes: [],
  dedicated: true,
});

describe('adding a store', () => {
  it('asks per kind: R2 shows its derived endpoint, ArvanCloud is always encrypted, FTP encrypts the largest size by default', async () => {
    const user = userEvent.setup();
    renderPanel('/app/providers/storage', stateful([primary()]));
    await user.click((await screen.findAllByRole('button', { name: 'Add storage' }))[0]!);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getAllByRole('radio').map((r) => r.closest('label')?.textContent)).toEqual(['Cloudflare R2', 'ArvanCloud', 'MinIO', 'Other S3', 'FTP']);
    expect(within(dialog).getByLabelText('Account ID')).toBeTruthy();
    expect(within(dialog).getByLabelText('Jurisdiction')).toBeTruthy();
    await user.type(within(dialog).getByLabelText('Account ID'), '0123456789abcdef0123456789abcdef');
    expect(within(dialog).getByText('https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com')).toBeTruthy();
    expect(within(dialog).getByText(/Use two new buckets \(or a new folder\)/)).toBeTruthy();
    expect(within(dialog).getByRole<HTMLButtonElement>('switch', { name: 'Encrypt copies' }).getAttribute('aria-checked')).toBe('false');

    await user.click(within(dialog).getByRole('radio', { name: 'ArvanCloud' }));
    const encrypt = within(dialog).getByRole('switch', { name: 'Encrypt copies' });
    expect(encrypt.getAttribute('aria-checked')).toBe('true');
    expect(encrypt.hasAttribute('disabled')).toBe(true);
    expect(within(dialog).getByText('ArvanCloud always keeps encrypted copies.')).toBeTruthy();
    expect(within(dialog).getByRole('switch', { name: 'Keep only the largest size' }).getAttribute('aria-checked')).toBe('true');

    await user.click(within(dialog).getByRole('radio', { name: 'FTP' }));
    expect(within(dialog).getByRole('switch', { name: 'Encrypt copies' }).getAttribute('aria-checked')).toBe('true');
    expect(within(dialog).getByRole('switch', { name: 'Keep only the largest size' }).getAttribute('aria-checked')).toBe('true');
    expect(within(dialog).getByLabelText('Server address')).toBeTruthy();
    expect(within(dialog).getByLabelText('User name').getAttribute('type')).toBe('password');
    expect(within(dialog).getByLabelText('Password').getAttribute('type')).toBe('password');
    // Plain FTP is not offered unless the deployment allows unencrypted transport.
    expect(within(within(dialog).getByRole('radiogroup', { name: 'Protocol' })).getAllByRole('radio').map((r) => r.textContent)).toEqual(['FTPS', 'Implicit FTPS']);
  });

  it('takes an FTP folder only as a full path, then adds the store and runs its Test', async () => {
    const user = userEvent.setup();
    const created = ftpBackup({ id: 5, name: 'Backup box', status: 'off', role: 'off', state: 'needsTest', needsTest: true, lastTest: null, pendingDeletes: null });
    let tested = false;
    const fake = stateful([primary()], {
      'POST /v1/admin/storage/members': (_call, set) => {
        set(created);
        return [201, { member: created, sideEffects: 'done' }];
      },
      'POST /v1/admin/storage/members/5/test': (_call, set) => {
        tested = true;
        set({ ...created, state: null, needsTest: false, lastTest: { ...passedTest(new Date(Date.now() + 1_000).toISOString()), steps: [{ step: 'connect', ok: true, ms: 30 }, { step: 'tls', ok: true, ms: 50 }, { step: 'write', ok: true, ms: 400 }, { step: 'read', ok: true, ms: 100 }] } });
        return [202, { memberId: 5, queuedAt: new Date().toISOString(), sideEffects: 'done' }];
      },
    });
    renderPanel('/app/providers/storage', fake);
    await user.click((await screen.findAllByRole('button', { name: 'Add storage' }))[0]!);
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('radio', { name: 'FTP' }));
    await user.type(within(dialog).getByLabelText('Name'), 'Backup box');
    await user.type(within(dialog).getByLabelText('Server address'), 'nas.example.com');
    await user.type(within(dialog).getByLabelText('Folder'), 'backups/photos');
    await user.type(within(dialog).getByLabelText('User name'), 'mirror');
    await user.type(within(dialog).getByLabelText('Password'), 'not-a-real-password');
    await user.click(within(dialog).getByRole('button', { name: 'Add and test' }));
    expect(await within(dialog).findByText('Enter a full folder path that starts with /.')).toBeTruthy();
    expect(fake.of('POST /v1/admin/storage/members')).toHaveLength(0);

    await user.clear(within(dialog).getByLabelText('Folder'));
    await user.type(within(dialog).getByLabelText('Folder'), '/backups/photos');
    await user.click(within(dialog).getByRole('button', { name: 'Add and test' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/storage/members')).toHaveLength(1));
    expect(fake.of('POST /v1/admin/storage/members')[0]!.body).toEqual({
      type: 'ftp',
      name: 'Backup box',
      location: { host: 'nas.example.com', port: 21, folder: '/backups/photos', encrypt: true, copies: 'largest' },
      settings: { protocol: 'ftps', tls: 'verify', certSha256: null, concurrency: 2, maxCps: 20, listCap: 9000, timeoutMs: 30_000 },
      secrets: { username: 'mirror', password: 'not-a-real-password' },
    });
    // The Test runs at once and its steps arrive with a later read of the pool.
    const test = await screen.findByRole('dialog', { name: 'Test Backup box' });
    await waitFor(() => expect(tested).toBe(true));
    expect(await within(test).findByText('The Test passed.', {}, { timeout: 6_000 })).toBeTruthy();
    expect(Array.from(test.querySelectorAll('[data-step]'), (s) => s.getAttribute('data-step'))).toEqual(['connect', 'tls', 'write', 'read']);
    expect(within(test).getByRole('button', { name: 'Turn on' })).toBeTruthy();
  });
});

describe('editing a store', () => {
  it('locks the location and the stored form, never fills a key, and saves only what was typed before testing', async () => {
    const user = userEvent.setup();
    const r2 = member();
    const fake = stateful([primary(), r2], {
      'PUT /v1/admin/storage/members/1': () => ({ member: { ...r2, needsTest: true, state: 'needsTest' }, sideEffects: 'done' }),
      'POST /v1/admin/storage/members/1/test': () => [202, { memberId: 1, queuedAt: new Date().toISOString(), sideEffects: 'done' }],
    });
    renderPanel('/app/providers/storage', fake);
    await user.click(within(await card('R2 mirror')).getByRole('button', { name: /^Edit/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit R2 mirror' });
    expect(within(dialog).queryByRole('radio')).toBeNull();
    expect(within(dialog).getByText('To move, add a new storage.')).toBeTruthy();
    for (const label of ['Account ID', 'Jurisdiction', 'Private bucket', 'Media bucket']) expect(within(dialog).getByLabelText(label).hasAttribute('disabled'), label).toBe(true);
    expect(within(dialog).getByRole('switch', { name: 'Encrypt copies' }).hasAttribute('disabled')).toBe(true);
    expect(within(dialog).getByRole('switch', { name: 'Keep only the largest size' }).hasAttribute('disabled')).toBe(true);
    const key = within(dialog).getByLabelText<HTMLInputElement>('Access key');
    const secret = within(dialog).getByLabelText<HTMLInputElement>('Secret key');
    expect([key.value, secret.value]).toEqual(['', '']);
    expect(secret.getAttribute('placeholder')).toBe('Stored (\u2066aa11bb22cc33\u2069)');
    // "Leave empty to keep" is the field's hint, read with it, never cut off with the placeholder (review r1 #44).
    expect(secret.getAttribute('aria-describedby')).toBeTruthy();
    expect(document.getElementById(secret.getAttribute('aria-describedby')!.split(' ')[0]!)?.textContent).toBe('Leave empty to keep the stored one.');
    // The name is not selected on open: the first key typed adds to it (review r1 #41).
    const name = within(dialog).getByLabelText<HTMLInputElement>('Name');
    expect(document.activeElement).toBe(name);
    expect([name.selectionStart, name.selectionEnd]).toEqual([name.value.length, name.value.length]);
    expect(within(dialog).getByText('Changing keys or settings pauses copies and deletes until the Test passes.')).toBeTruthy();
    await user.type(secret, 'new-secret-value');
    await user.click(within(dialog).getByRole('button', { name: 'Save and test' }));
    await waitFor(() => expect(fake.of('PUT /v1/admin/storage/members/1')).toHaveLength(1));
    expect(fake.of('PUT /v1/admin/storage/members/1')[0]!.body).toEqual({
      baseVersion: 'AAAAAAAAAAAAAAAAAAAAAA',
      name: 'R2 mirror',
      settings: { pathStyle: true, maxRps: 50, concurrency: 2, timeoutMs: 15_000 },
      secrets: { secretAccessKey: 'new-secret-value' },
    });
    await waitFor(() => expect(fake.of('POST /v1/admin/storage/members/1/test')).toHaveLength(1));
  });

  it('keeps a pinned certificate when no new fingerprint is pasted, and never shows the stored one', async () => {
    const user = userEvent.setup();
    const nas = ftpBackup();
    const fake = stateful([primary(), nas], { 'PUT /v1/admin/storage/members/2': () => ({ member: nas, sideEffects: 'done' }) });
    renderPanel('/app/providers/storage', fake);
    await user.click(within(await card('NAS backup')).getByRole('button', { name: /^Edit/ }));
    const dialog = await screen.findByRole('dialog');
    const pin = within(dialog).getByLabelText<HTMLInputElement>('Paste the SHA-256 fingerprint your server shows');
    expect(pin.value).toBe('');
    expect(pin.getAttribute('placeholder')).toBe('Pinned. Leave empty to keep.');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fake.of('PUT /v1/admin/storage/members/2')).toHaveLength(1));
    expect((fake.of('PUT /v1/admin/storage/members/2')[0]!.body as { settings: Record<string, unknown> }).settings).toMatchObject({ tls: 'pin', certSha256: null });
    expect(document.body.textContent).not.toMatch(/[0-9a-f]{64}/);
  });

  it('marks the field the server refused', async () => {
    const user = userEvent.setup();
    const fake = stateful([primary(), member()], { 'PUT /v1/admin/storage/members/1': () => problem(422, 'field_invalid', { errors: [{ pointer: '/name', code: 'name_taken', message: 'x' }] }) });
    renderPanel('/app/providers/storage', fake);
    await user.click(within(await card('R2 mirror')).getByRole('button', { name: /^Edit/ }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText('Another storage has this name.')).toBeTruthy();
  });
});

describe('the Test', () => {
  it('asks for a fingerprint the owner pastes when the certificate is not trusted, saves it pinned and tests again', async () => {
    const user = userEvent.setup();
    const nas = ftpBackup({ settings: { protocol: 'ftps', tls: 'verify', concurrency: 2, maxCps: 20, listCap: 9000, timeoutMs: 30_000 }, pinned: false });
    let tests = 0;
    const fake = stateful([primary(), nas], {
      'POST /v1/admin/storage/members/2/test': (_call, set) => {
        tests += 1;
        set({ ...nas, lastTest: { at: new Date(Date.now() + 1_000).toISOString(), ok: false, current: true, steps: [{ step: 'connect', ok: true, ms: 30 }, { step: 'tls', ok: false, ms: 40, code: 'cert_untrusted' }], listMode: null, rateCodes: [], dedicated: null } });
        return [202, { memberId: 2, queuedAt: new Date().toISOString(), sideEffects: 'done' }];
      },
      'PUT /v1/admin/storage/members/2': () => ({ member: nas, sideEffects: 'done' }),
    });
    renderPanel('/app/providers/storage', fake);
    await user.click(within(await card('NAS backup')).getByRole('button', { name: /^Test/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Test NAS backup' });
    expect(await within(dialog).findByText('The Test failed.', {}, { timeout: 6_000 })).toBeTruthy();
    expect(within(dialog).getByText("The server's certificate is not trusted, or does not match the pasted fingerprint.")).toBeTruthy();
    const pin = within(dialog).getByLabelText<HTMLInputElement>('Paste the SHA-256 fingerprint your server shows');
    expect(pin.value).toBe('');
    const pasted = 'SHA256 Fingerprint=' + Array.from({ length: 32 }, (_, i) => (i * 7 + 16).toString(16).toUpperCase().padStart(2, '0')).join(':');
    await user.type(pin, pasted);
    await user.click(within(dialog).getByRole('button', { name: 'Save and test' }));
    await waitFor(() => expect(fake.of('PUT /v1/admin/storage/members/2')).toHaveLength(1));
    expect((fake.of('PUT /v1/admin/storage/members/2')[0]!.body as { settings: Record<string, unknown> }).settings).toMatchObject({ tls: 'pin', certSha256: pasted });
    await waitFor(() => expect(tests).toBe(2));
  });
});

describe('turning a store on', () => {
  it('shows the first copy as a range, asks for the bucket acknowledgement and the typed name', async () => {
    const user = userEvent.setup();
    const off = member({ status: 'off', role: 'off', state: null, lastTest: { ...passedTest(at(0.2)), dedicated: false } });
    const fake = stateful([primary(), off], { 'PUT /v1/admin/storage/members/1/state': () => ({ member: { ...off, status: 'on', role: 'mirror' }, sideEffects: 'done' }) });
    renderPanel('/app/providers/storage', fake);
    await user.click(within(await card('R2 mirror')).getByRole('button', { name: /^Turn on/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Turn on R2 mirror?' });
    expect(within(dialog).getByText('Every served photo is copied to R2 mirror; deletes follow.')).toBeTruthy();
    // 20,000 photos × 3 sizes, 2 transfers of 0.2 to 0.3 s each: 10 to 6.7 objects/s (under the rate of 50/s).
    expect(within(dialog).getByText('First copy: about 2 hours to 3 hours.')).toBeTruthy();
    expect(within(dialog).getByText('With 6 transfers at once: 33 minutes to 50 minutes.')).toBeTruthy();
    expect(within(dialog).getByText('Raise the transfers at once under Advanced to shorten it.')).toBeTruthy();
    const submit = within(dialog).getByRole('button', { name: 'Turn on' });
    await user.type(within(dialog).getByLabelText('Type R2 mirror to confirm'), 'R2 mirror');
    expect(submit.hasAttribute('disabled')).toBe(true);
    await user.click(within(dialog).getByLabelText('This bucket also holds other files.'));
    await user.click(submit);
    await waitFor(() => expect(fake.of('PUT /v1/admin/storage/members/1/state')).toHaveLength(1));
    expect(fake.of('PUT /v1/admin/storage/members/1/state')[0]!.body).toEqual({ baseVersion: 'AAAAAAAAAAAAAAAAAAAAAA', enabled: true, confirmName: 'R2 mirror', notDedicatedAck: true });
  });

  it('refuses a name typed differently', async () => {
    const user = userEvent.setup();
    const off = member({ status: 'off', role: 'off', state: null });
    const fake = stateful([primary(), off]);
    renderPanel('/app/providers/storage', fake);
    await user.click(within(await card('R2 mirror')).getByRole('button', { name: /^Turn on/ }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Type R2 mirror to confirm'), 'r2 mirror');
    await user.click(within(dialog).getByRole('button', { name: 'Turn on' }));
    expect(await within(dialog).findByText('The name does not match.')).toBeTruthy();
    expect(fake.of('PUT /v1/admin/storage/members/1/state')).toHaveLength(0);
  });

  it('computes the range from the Test’s write and read, and the rate where it binds', () => {
    const range = firstCopyRange(member({ lastTest: passedTest(at(0.1)) }), 20_000)!;
    expect(range.objects).toBe(60_000);
    expect(range.now.map(Math.round)).toEqual([6_000, 9_000]);
    expect(range.max.map(Math.round)).toEqual([2_000, 3_000]);
    // A fast store meets its rate: 6 transfers of 50 ms would be 120/s, the rate holds it at 50/s.
    const fast = firstCopyRange(member({ lastTest: { ...passedTest(at(0.1)), steps: [{ step: 'write', ok: true, ms: 50 }, { step: 'read', ok: true, ms: 0 }] } }), 20_000)!;
    expect(Math.round(fast.max[0])).toBe(1_200);
    // An encrypted backup copies the largest size only.
    expect(firstCopyRange(ftpBackup({ lastTest: passedTest(at(0.1)) }), 20_000)!.objects).toBe(20_000);
    expect(firstCopyRange(member({ lastTest: null }), 20_000)).toBeNull();
  });
});

describe('removing a store', () => {
  it('offers empty and remove, and abandon only with its reasons met; abandon says the key is destroyed after the backups’ days', async () => {
    const user = userEvent.setup();
    const failing = ftpBackup({ status: 'off', role: 'off', state: 'unreachable', remove: { empty: null, abandon: null, wiped: 'not_retired', sameStore: 'not_retired' } });
    const fake = stateful([primary(), failing], { 'POST /v1/admin/storage/members/2/remove': () => ({ member: { ...failing, status: 'abandoned', role: 'abandoned' }, sideEffects: 'done' }) });
    renderPanel('/app/providers/storage', fake);
    await user.click(within(await card('NAS backup')).getByRole('button', { name: /^Remove/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove NAS backup' });
    expect(within(dialog).getByText('Its copies are deleted first; photos under a legal hold wait.')).toBeTruthy();
    await user.click(within(dialog).getByRole('radio', { name: /^Abandon/ }));
    expect(within(dialog).getByText('Its encryption key is destroyed: the copies there can no longer be read once the database backups taken before today expire (14 days here).')).toBeTruthy();
    await user.type(within(dialog).getByLabelText('Type NAS backup to confirm'), 'NAS backup');
    const submit = within(dialog).getByRole('button', { name: 'Abandon' });
    expect(submit.hasAttribute('disabled')).toBe(true);
    await user.click(within(dialog).getByLabelText(/Copies may stay on/));
    await user.click(submit);
    await waitFor(() => expect(fake.of('POST /v1/admin/storage/members/2/remove')).toHaveLength(1));
    expect(fake.of('POST /v1/admin/storage/members/2/remove')[0]!.body).toEqual({ baseVersion: 'AAAAAAAAAAAAAAAAAAAAAA', confirmName: 'NAS backup', mode: 'abandon', copiesMayStay: true });
  });

  it('says why abandon is not offered, and that a plain store’s copies stay readable', async () => {
    const user = userEvent.setup();
    const plain = member({ status: 'off', role: 'off', state: null, remove: { empty: null, abandon: 'not_failing_long_enough', wiped: 'not_retired', sameStore: 'not_retired' } });
    renderPanel('/app/providers/storage', stateful([primary(), plain]));
    await user.click(within(await card('R2 mirror')).getByRole('button', { name: /^Remove/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('radio', { name: /^Abandon/ }).hasAttribute('disabled')).toBe(true);
    expect(within(dialog).getByText('Only after 14 days of failures.')).toBeTruthy();
    expect(within(dialog).getByRole<HTMLInputElement>('radio', { name: /^Empty and remove/ }).checked).toBe(true);
  });

  it('says plainly that an abandoned plain store’s copies stay readable', async () => {
    const user = userEvent.setup();
    const plain = member({ status: 'off', role: 'off', state: 'unreachable', remove: { empty: null, abandon: null, wiped: 'not_retired', sameStore: 'not_retired' } });
    renderPanel('/app/providers/storage', stateful([primary(), plain]));
    await user.click(within(await card('R2 mirror')).getByRole('button', { name: /^Remove/ }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('radio', { name: /^Abandon/ }));
    expect(within(dialog).getByText('Copies there stay readable by the provider; they are listed in the records of processing.')).toBeTruthy();
    expect(within(dialog).queryByText(/encryption key is destroyed/)).toBeNull();
  });

  it('says a store\'s database backup copies go with it when it is emptied, and may stay when it is abandoned (encrypted with the backup passphrase)', async () => {
    const user = userEvent.setup();
    const plain = member({
      status: 'off',
      role: 'off',
      state: 'unreachable',
      remove: { empty: null, abandon: null, wiped: 'not_retired', sameStore: 'not_retired' },
      backups: { on: false, newestAt: at(30), sizeBytes: 4_096, copies: 3, state: 'ok', code: null, triedAt: at(29) },
    });
    renderPanel('/app/providers/storage', stateful([primary(), plain]));
    await user.click(within(await card('R2 mirror')).getByRole('button', { name: /^Remove/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Its database backup copies are deleted too.')).toBeTruthy();
    await user.click(within(dialog).getByRole('radio', { name: /^Abandon/ }));
    expect(within(dialog).getByText('Database backup copies may stay there. They are encrypted with the backup passphrase, not this storage\'s key.')).toBeTruthy();
  });

  it('says nothing of backup copies for a store that holds none', async () => {
    const user = userEvent.setup();
    const plain = member({ status: 'off', role: 'off', state: 'unreachable', remove: { empty: null, abandon: null, wiped: 'not_retired', sameStore: 'not_retired' }, backups: { on: false, newestAt: null, sizeBytes: null, copies: 0, state: null, code: null, triedAt: null } });
    renderPanel('/app/providers/storage', stateful([primary(), plain]));
    await user.click(within(await card('R2 mirror')).getByRole('button', { name: /^Remove/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByText(/database backup copies/i)).toBeNull();
    await user.click(within(dialog).getByRole('radio', { name: /^Abandon/ }));
    expect(within(dialog).queryByText(/database backup copies/i)).toBeNull();
  });

  it('removes a store never turned on at once: no emptying, a line about the Test\'s mark, the typed name', async () => {
    const user = userEvent.setup();
    const lab = member({ id: 9, name: 'Lab bucket', status: 'off', role: 'off', everOn: false, state: null, inSync: false, remove: { empty: null, abandon: 'not_failing_long_enough', wiped: 'not_retired', sameStore: 'not_retired' } });
    const fake = stateful([primary(), lab], { 'POST /v1/admin/storage/members/9/remove': () => ({ member: { ...lab, status: 'removed' }, sideEffects: 'done' }) });
    renderPanel('/app/providers/storage', fake);
    await user.click(within(await card('Lab bucket')).getByRole('button', { name: /^Remove/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove Lab bucket' });
    expect(within(dialog).queryAllByRole('radio')).toHaveLength(0);
    expect(within(dialog).getByText('It was never turned on, so it is removed now, without emptying it.')).toBeTruthy();
    expect(within(dialog).getByText('Its Test may have left our identity mark and a few test files there.')).toBeTruthy();
    const submit = within(dialog).getByRole('button', { name: 'Remove' });
    expect(submit.hasAttribute('disabled')).toBe(true);
    await user.type(within(dialog).getByLabelText('Type Lab bucket to confirm'), 'Lab bucket');
    await user.click(submit);
    await waitFor(() => expect(fake.of('POST /v1/admin/storage/members/9/remove')).toHaveLength(1));
    expect(fake.of('POST /v1/admin/storage/members/9/remove')[0]!.body).toEqual({ baseVersion: 'AAAAAAAAAAAAAAAAAAAAAA', confirmName: 'Lab bucket', mode: 'never_on' });
  });

  it('removes at once a store never turned on that an "Empty and remove" is stuck on, or that was abandoned (review r1)', async () => {
    const user = userEvent.setup();
    const blocked = { empty: 'not_off', abandon: 'not_off', wiped: 'not_retired', sameStore: 'not_retired' } as const;
    const stuck = member({ id: 9, name: 'Stuck', status: 'emptying', role: 'emptying', everOn: false, state: null, inSync: false, remove: blocked });
    const left = member({ id: 10, name: 'Left', status: 'abandoned', role: 'abandoned', everOn: false, state: null, inSync: false, remove: blocked });
    const waits = member({ id: 11, name: 'Waits', status: 'emptying', role: 'emptying', everOn: true, state: 'heldWait', pendingDeletes: { count: 2, capped: false, oldestAt: at(2), held: 2 }, remove: blocked });
    const fake = stateful([primary(), stuck, left, waits], {
      'POST /v1/admin/storage/members/9/remove': () => ({ member: { ...stuck, status: 'removed' }, sideEffects: 'done' }),
      'POST /v1/admin/storage/members/10/remove': () => ({ member: { ...left, status: 'removed' }, sideEffects: 'done' }),
    });
    renderPanel('/app/providers/storage', fake);
    // A store that was on and is being emptied still only waits.
    expect(within(await card('Waits')).queryByRole('button', { name: /^Remove/ })).toBeNull();
    for (const [name, id] of [['Stuck', 9], ['Left', 10]] as const) {
      await user.click(within(await card(name)).getByRole('button', { name: /^Remove/ }));
      const dialog = await screen.findByRole('dialog', { name: `Remove ${name}` });
      expect(within(dialog).queryAllByRole('radio')).toHaveLength(0);
      expect(within(dialog).getByText('It was never turned on, so it is removed now, without emptying it.')).toBeTruthy();
      await user.type(within(dialog).getByLabelText(`Type ${name} to confirm`), name);
      await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
      await waitFor(() => expect(fake.of(`POST /v1/admin/storage/members/${id}/remove`)).toHaveLength(1));
      expect(fake.of(`POST /v1/admin/storage/members/${id}/remove`)[0]!.body).toEqual({ baseVersion: 'AAAAAAAAAAAAAAAAAAAAAA', confirmName: name, mode: 'never_on' });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    }
  });

  it('keeps the usual ways for a store that was on once, or that owes a delete', async () => {
    const user = userEvent.setup();
    const once = member({ id: 9, name: 'Lab bucket', status: 'off', role: 'off', everOn: true, state: null, remove: { empty: null, abandon: 'not_failing_long_enough', wiped: 'not_retired', sameStore: 'not_retired' } });
    const owing = member({ id: 10, name: 'Owing', status: 'off', role: 'off', everOn: false, state: null, pendingDeletes: { count: 1, capped: false, oldestAt: at(30), held: 0 }, remove: { empty: null, abandon: 'not_failing_long_enough', wiped: 'not_retired', sameStore: 'not_retired' } });
    renderPanel('/app/providers/storage', stateful([primary(), once, owing]));
    for (const name of ['Lab bucket', 'Owing']) {
      await user.click(within(await card(name)).getByRole('button', { name: /^Remove/ }));
      const dialog = await screen.findByRole('dialog', { name: `Remove ${name}` });
      expect(within(dialog).getByRole<HTMLInputElement>('radio', { name: /^Empty and remove/ }).checked).toBe(true);
      expect(within(dialog).queryByText(/never turned on/)).toBeNull();
      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    }
  });

  it('says why a direct removal was refused (a walk or a Test still holds the store)', async () => {
    const user = userEvent.setup();
    const lab = member({ id: 9, name: 'Lab bucket', status: 'off', role: 'off', everOn: false, state: null, remove: { empty: null, abandon: 'not_failing_long_enough', wiped: 'not_retired', sameStore: 'not_retired' } });
    const fake = stateful([primary(), lab], { 'POST /v1/admin/storage/members/9/remove': () => problem(409, 'conflict', { reason: 'walk_running' }) });
    renderPanel('/app/providers/storage', fake);
    await user.click(within(await card('Lab bucket')).getByRole('button', { name: /^Remove/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove Lab bucket' });
    await user.type(within(dialog).getByLabelText('Type Lab bucket to confirm'), 'Lab bucket');
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    expect(await within(dialog).findByText('A Test or another task is using this storage. Try again in a moment.')).toBeTruthy();
  });

  it('confirms an old deployment store wiped only with the held check line and its checkbox', async () => {
    const user = userEvent.setup();
    const retired = member({ id: 9, name: 'deployment-old-9', role: 'retired', status: 'abandoned', source: 'retired', location: null, secrets: {}, locationFingerprint: null, state: null, pendingDeletes: { count: 40, capped: false, oldestAt: at(30), held: 3 }, remove: { empty: 'retired', abandon: 'retired', wiped: null, sameStore: null } });
    const fake = stateful([primary(), retired], { 'POST /v1/admin/storage/members/9/remove': () => ({ member: retired, sideEffects: 'done' }) });
    renderPanel('/app/providers/storage', fake);
    await user.click(within(await card('deployment-old-9')).getByRole('button', { name: /^Same store/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole<HTMLInputElement>('radio', { name: /^Same store, only the address spelling changed/ }).checked).toBe(true);
    expect(within(dialog).getByText('Do not wipe the old place until the held check passes (3 held photos).')).toBeTruthy();
    await user.type(within(dialog).getByLabelText('Type deployment-old-9 to confirm'), 'deployment-old-9');
    const submit = within(dialog).getByRole('button', { name: 'Same store, only the address spelling changed' });
    expect(submit.hasAttribute('disabled')).toBe(true);
    await user.click(within(dialog).getByLabelText('The held photos were checked on the primary'));
    await user.click(submit);
    await waitFor(() => expect(fake.of('POST /v1/admin/storage/members/9/remove')).toHaveLength(1));
    expect(fake.of('POST /v1/admin/storage/members/9/remove')[0]!.body).toEqual({ baseVersion: 'AAAAAAAAAAAAAAAAAAAAAA', confirmName: 'deployment-old-9', mode: 'same_store', heldChecked: true });
  });

  it('turns the held check refusal into its words', async () => {
    const user = userEvent.setup();
    const retired = member({ id: 9, name: 'deployment-old-9', role: 'retired', status: 'abandoned', source: 'retired', location: null, secrets: {}, locationFingerprint: null, state: null, remove: { empty: 'retired', abandon: 'retired', wiped: 'held_objects', sameStore: 'held_objects' } });
    renderPanel('/app/providers/storage', stateful([primary(), retired]));
    await user.click(within(await card('deployment-old-9')).getByRole('button', { name: /^The old place is wiped/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getAllByText('Wait until the legal hold check passes.')).toHaveLength(2);
    expect(within(dialog).queryByLabelText(/to confirm$/)).toBeNull();
  });
});

describe('a new identity mark', () => {
  it('is written only with the typed name, after the line that says when', async () => {
    const user = userEvent.setup();
    const missing = member({ markMissing: true, state: 'unreachable', breaker: { state: 'open', since: at(3), code: 'mark_missing' } });
    const fake = stateful([primary(), missing], { 'POST /v1/admin/storage/members/1/mark': () => ({ member: missing, sideEffects: 'done' }) });
    renderPanel('/app/providers/storage', fake);
    await user.click(within(await card('R2 mirror')).getByRole('button', { name: /^Write a new mark/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Write a new mark for R2 mirror?' });
    expect(within(dialog).getByText(/Only when you know this is the same place/)).toBeTruthy();
    await user.type(within(dialog).getByLabelText('Type R2 mirror to confirm'), 'R2 mirror');
    await user.click(within(dialog).getByRole('button', { name: 'Write a new mark' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/storage/members/1/mark')).toHaveLength(1));
    expect(fake.of('POST /v1/admin/storage/members/1/mark')[0]!.body).toEqual({ baseVersion: 'AAAAAAAAAAAAAAAAAAAAAA', confirmName: 'R2 mirror' });
  });

  it('closes on a store that changed meanwhile and reads the pool again', async () => {
    const user = userEvent.setup();
    const missing = member({ markMissing: true });
    const fake = stateful([primary(), missing], { 'POST /v1/admin/storage/members/1/mark': () => problem(409, 'conflict', { reason: 'storage_changed' }) });
    renderPanel('/app/providers/storage', fake);
    await user.click(within(await card('R2 mirror')).getByRole('button', { name: /^Write a new mark/ }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Type R2 mirror to confirm'), 'R2 mirror');
    const reads = fake.of('GET /v1/admin/storage').length;
    await user.click(within(dialog).getByRole('button', { name: 'Write a new mark' }));
    expect(await screen.findByText('This storage changed meanwhile. The latest is shown.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(fake.of('GET /v1/admin/storage').length).toBeGreaterThan(reads));
  });
});

describe('review round 1', () => {
  it('draws a select of codes left to right with its chevron on the same side, and one of words in the page\'s direction (#30)', async () => {
    const user = userEvent.setup();
    renderPanel('/app/providers/storage', stateful([primary()]));
    await user.click((await screen.findAllByRole('button', { name: 'Add storage' }))[0]!);
    const dialog = await screen.findByRole('dialog');
    const jurisdiction = within(dialog).getByLabelText('Jurisdiction');
    expect(jurisdiction.hasAttribute('dir')).toBe(false);
    expect(jurisdiction.parentElement!.hasAttribute('dir')).toBe(false);
    await user.click(within(dialog).getByRole('radio', { name: 'ArvanCloud' }));
    const region = within(dialog).getByLabelText('Region');
    expect(region.hasAttribute('dir')).toBe(false);
    expect(region.parentElement!.getAttribute('dir')).toBe('ltr');
  });

  it('keeps ArvanCloud to the largest size and names its optional address apart from the derived one (#38, #49)', async () => {
    const user = userEvent.setup();
    renderPanel('/app/providers/storage', stateful([primary()]));
    await user.click((await screen.findAllByRole('button', { name: 'Add storage' }))[0]!);
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('radio', { name: 'ArvanCloud' }));
    const largest = within(dialog).getByRole('switch', { name: 'Keep only the largest size' });
    expect(largest.getAttribute('aria-checked')).toBe('true');
    expect(largest.hasAttribute('disabled')).toBe(true);
    expect(within(dialog).getByLabelText(/^Custom endpoint/)).toBeTruthy();
    expect(within(dialog).queryByLabelText(/^Endpoint/)).toBeNull();
  });

  it('after a failed check, focuses the first field at fault; FTP sign-in fields are just required (#32, #37)', async () => {
    const user = userEvent.setup();
    renderPanel('/app/providers/storage', stateful([primary()]));
    await user.click((await screen.findAllByRole('button', { name: 'Add storage' }))[0]!);
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('radio', { name: 'FTP' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add and test' }));
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByLabelText('Name')));
    for (const label of ['User name', 'Password']) {
      const input = within(dialog).getByLabelText(label);
      expect(input.getAttribute('aria-invalid'), label).toBe('true');
      expect(document.getElementById(input.getAttribute('aria-describedby')!.split(' ').at(-1)!)?.textContent, label).toBe('Required.');
    }
    expect(within(dialog).queryByText('Enter this key.')).toBeNull();
  });

  it('gives focus back to the button that opened a dialog, and on a phone to the card\'s menu button (#31)', async () => {
    const user = userEvent.setup();
    renderPanel('/app/providers/storage', stateful([primary(), member()]));
    const edit = within(await card('R2 mirror')).getByRole('button', { name: /^Edit/ });
    edit.focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(edit));
    // The turn-off question too.
    const off = within(await card('R2 mirror')).getByRole('button', { name: /^Turn off/ });
    off.focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('alertdialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.activeElement).toBe(off));
  });

  it('on a phone, gives focus back to the card\'s menu button after a dialog opened from its menu (#31)', async () => {
    window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false }));
    const user = userEvent.setup();
    renderPanel('/app/providers/storage', stateful([primary(), member()]));
    const menu = within(await card('R2 mirror')).getByRole('button', { name: 'Actions for R2 mirror' });
    await user.click(menu);
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(menu));
  });

  it('marks the dedicated step when the bucket holds other files, and keeps the pin hint in the page\'s direction (#33, #36)', async () => {
    const user = userEvent.setup();
    const r2 = member({ status: 'off', role: 'off', state: null });
    const fake = stateful([primary(), r2], {
      'POST /v1/admin/storage/members/1/test': (_call, set) => {
        set({
          ...r2,
          lastTest: { ...passedTest(new Date(Date.now() + 1_000).toISOString()), steps: [{ step: 'connect', ok: true, ms: 30 }, { step: 'dedicated', ok: true, ms: 40 }, { step: 'gone', ok: true, ms: 20 }], dedicated: false },
        });
        return [202, { memberId: 1, queuedAt: new Date().toISOString(), sideEffects: 'done' }];
      },
    });
    renderPanel('/app/providers/storage', fake);
    await user.click(within(await card('R2 mirror')).getByRole('button', { name: /^Test/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Test R2 mirror' });
    expect(await within(dialog).findByText('The Test passed.', {}, { timeout: 6_000 })).toBeTruthy();
    const step = dialog.querySelector<HTMLElement>('[data-step="dedicated"]')!;
    expect(step.getAttribute('data-warn')).toBe('true');
    expect(within(step).getByText('Dedicated bucket')).toBeTruthy();
    expect(within(step).getByText('This bucket also holds other files.')).toBeTruthy();
    expect(dialog.querySelector('[data-step="connect"]')!.hasAttribute('data-warn')).toBe(false);
  });

  it('offers an abandoned store only emptying it, and no step it cannot take (#34)', async () => {
    const user = userEvent.setup();
    const left = member({ status: 'abandoned', role: 'abandoned', state: null, remove: { empty: null, abandon: 'not_off', wiped: 'not_retired', sameStore: 'not_retired' } });
    renderPanel('/app/providers/storage', stateful([primary(), left]));
    await user.click(within(await card('R2 mirror')).getByRole('button', { name: /^Remove/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getAllByRole('radio').map((r) => r.closest('label')?.textContent?.trim())).toEqual([expect.stringMatching(/^Empty and remove/)]);
    expect(within(dialog).queryByText('Turn it off first.')).toBeNull();
  });

  it('offers Turn on only after a passing Test of the current keys and settings (#39)', async () => {
    const failed = member({ id: 3, name: 'Failed', status: 'off', role: 'off', state: null, lastTest: { ...passedTest(at(1)), ok: false } });
    const stale = member({ id: 4, name: 'Old test', status: 'off', role: 'off', state: null, lastTest: { ...passedTest(at(1)), current: false } });
    const ready = member({ id: 5, name: 'Ready', status: 'off', role: 'off', state: null, lastTest: passedTest(at(1)) });
    renderPanel('/app/providers/storage', stateful([primary(), failed, stale, ready]));
    for (const name of ['Failed', 'Old test']) expect(within(await card(name)).queryByRole('button', { name: /^Turn on/ }), name).toBeNull();
    expect(within(await card('Ready')).getByRole('button', { name: /^Turn on/ })).toBeTruthy();
  });

  it('names each card as a region by its heading, and counts one in the singular (#35, #43)', async () => {
    const held = ftpBackup({ status: 'emptying', role: 'emptying', state: 'heldWait', pendingDeletes: { count: 1, capped: false, oldestAt: at(2), held: 1 }, lastSweep: { at: at(1), ok: true, skipped: null, tmpStuck: 1 } });
    renderPanel('/app/providers/storage', stateful([primary(), held]));
    const region = await screen.findByRole('region', { name: 'NAS backup' });
    expect(region.getAttribute('data-member')).toBe('2');
    expect(within(region).getByText('Waiting for 1 held photo')).toBeTruthy();
    expect(within(region).getByText('1 temporary file could not be removed')).toBeTruthy();
  });
});

describe('an address that changes signed requests for image files (st-fix1)', () => {
  /** A Test whose plain steps passed and whose photo-named step was refused as altered. */
  const altered = (when: string) => ({
    at: when,
    ok: false,
    current: true,
    steps: [
      { step: 'connect' as const, ok: true, ms: 30 },
      { step: 'write' as const, ok: true, ms: 200 },
      { step: 'read' as const, ok: true, ms: 100 },
      { step: 'gone' as const, ok: true, ms: 20 },
      { step: 'images' as const, ok: false, ms: 25, code: STORAGE_REQUEST_ALTERED },
      { step: 'rate' as const, ok: true, ms: 0 },
    ],
    listMode: null,
    rateCodes: [],
    dedicated: true,
  });

  /**
   * The words each language must say (the step, the code, the way out). A store's address is fixed once it is added
   * (the dialog greys it out, the API refuses it), so the way out is a new store with the direct address, then
   * removing this one; the deployment store's address is set in the deployment.
   */
  const WORDS = {
    en: {
      step: 'Photo files',
      code: 'Request changed or answered on the way by a CDN or proxy',
      says: [/CDN or proxy/, /signed requests for image files or answers them itself from its cache/, /cannot be copied or deleted there reliably/, /cannot be changed once it is added/, /add a new storage with the provider's direct S3 API address \(not a CDN or a public bucket domain\), then remove this one/],
      deployment: [/CDN or proxy/, /or answers them itself from its cache/, /deployment store's address is not changed here/, /in the deployment's settings, use the provider's direct S3 API address/],
    },
    fa: {
      step: 'فایل‌های عکس',
      code: 'درخواست در مسیر با CDN یا پراکسی تغییر کرد یا پاسخ را از آن گرفت',
      says: [/CDN یا پراکسی/, /فایل‌های تصویری/, /از حافظه‌ی موقتش به آن‌ها پاسخ می‌دهد/, /به کپی و حذف عکس‌ها در آنجا نمی‌شود اعتماد کرد/, /بعد از افزودن تغییر نمی‌کند/, /فضای ذخیره‌ی تازه‌ای با آدرس مستقیم \u2066S3\u2069 خود سرویس‌دهنده اضافه کنید/, /نه آدرس CDN یا دامنه‌ی عمومی باکت/, /این یکی را حذف کنید/],
      deployment: [/CDN یا پراکسی/, /از حافظه‌ی موقتش به آن‌ها پاسخ می‌دهد/, /آدرس فضای استقرار از اینجا تغییر نمی‌کند/, /در تنظیم استقرار، آدرس مستقیم \u2066S3\u2069 خود سرویس‌دهنده را بگذارید/],
    },
    tr: {
      step: 'Fotoğraf dosyaları',
      code: 'İstek yolda bir CDN ya da proxy tarafından değiştirildi ya da yanıtlandı',
      says: [/CDN ya da proxy/, /görsel dosyalarına/, /kendi önbelleğinden yanıtlayan/, /kopyalarına ve silmelerine güvenilemez/, /eklendikten sonra değiştirilemez/, /doğrudan \u2066S3\u2069 adresiyle/, /herkese açık alan adıyla değil/, /yeni bir depolama ekleyin, sonra bunu kaldırın/],
      deployment: [/CDN ya da proxy/, /kendi önbelleğinden yanıtlayan/, /Dağıtım deposunun adresi burada değiştirilmez/, /dağıtımın ayarlarında/, /doğrudan \u2066S3\u2069 adresini girin/],
    },
  } as const;

  for (const locale of ['en', 'fa', 'tr'] as const) {
    it(`names the photo-files step, its code and the address to enter instead, and offers no Turn on (${locale})`, async () => {
      const user = userEvent.setup();
      const words = WORDS[locale];
      expect(messages[locale]['storage.test.step.images']).toBe(words.step);
      expect(messages[locale]['storage.code.request_altered']).toBe(words.code);
      for (const said of words.says) expect(messages[locale]['storage.test.requestAltered']).toMatch(said);
      for (const said of words.deployment) expect(messages[locale]['storage.test.requestAlteredDeployment']).toMatch(said);
      // Never "enter another address" for a store whose address is greyed out: the way out matches the lock's words.
      expect(messages[locale]['storage.test.requestAltered']).not.toMatch(/Enter the provider|را وارد کنید|adresini girin/);
      // A front that only answers from its cache lets copies through: never "no photo can be copied".
      expect(messages[locale]['storage.test.requestAltered']).not.toMatch(/no photo can be copied|هیچ عکسی آنجا کپی نمی‌شود|hiçbir fotoğraf kopyalanamaz/);

      const minio = member({ type: 'minio', name: 'Office MinIO', status: 'off', role: 'off', state: null, lastTest: null });
      const fake = stateful([primary(), minio], {
        'POST /v1/admin/storage/members/1/test': (_call, set) => {
          set({ ...minio, lastTest: altered(new Date(Date.now() + 1_000).toISOString()) });
          return [202, { memberId: 1, queuedAt: new Date().toISOString(), sideEffects: 'done' }];
        },
      });
      renderPanel('/app/providers/storage', fake, { locale });
      await user.click(within(await card('Office MinIO')).getByRole('button', { name: new RegExp(`^${messages[locale]['storage.action.test']}`) }));
      const dialog = await screen.findByRole('dialog', { name: messages[locale]['storage.test.title'].replace('{name}', 'Office MinIO') });
      expect(await within(dialog).findByText(messages[locale]['storage.test.failed'], {}, { timeout: 6_000 })).toBeTruthy();
      const step = dialog.querySelector<HTMLElement>('[data-step="images"]')!;
      expect(step.getAttribute('data-ok')).toBe('false');
      expect(within(step).getByText(words.step)).toBeTruthy();
      expect(within(step).getByText(words.code)).toBeTruthy();
      // The way out, once, in a red line under the steps.
      const line = within(dialog).getByText(messages[locale]['storage.test.requestAltered']);
      expect(line.closest('[data-tone]')?.getAttribute('data-tone')).toBe('red');
      expect(within(dialog).queryByText(messages[locale]['storage.test.requestAlteredDeployment'])).toBeNull();
      expect(within(dialog).queryByRole('button', { name: messages[locale]['storage.action.on'] })).toBeNull();
      // The card names the failed step and its code too.
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      const view = await card('Office MinIO');
      expect(await within(view).findByText(`${words.step}${locale === 'fa' ? '، ' : ': '}${words.code}`)).toBeTruthy();
      expect(within(view).queryByRole('button', { name: new RegExp(`^${messages[locale]['storage.action.on']}`) })).toBeNull();
    });
  }

  it('tells the owner of the deployment store that its address is set in the deployment, not added again', async () => {
    const user = userEvent.setup();
    const deployment = primary();
    const fake = stateful([deployment], {
      'POST /v1/admin/storage/members/0/test': (_call, set) => {
        set({ ...deployment, lastTest: altered(new Date(Date.now() + 1_000).toISOString()) });
        return [202, { memberId: 0, queuedAt: new Date().toISOString(), sideEffects: 'done' }];
      },
    });
    renderPanel('/app/providers/storage', fake);
    const name = messages.en['storage.name.deployment'];
    await user.click(within(await card(name)).getByRole('button', { name: /^Test/ }));
    const dialog = await screen.findByRole('dialog', { name: `Test ${name}` });
    expect(await within(dialog).findByText('The Test failed.', {}, { timeout: 6_000 })).toBeTruthy();
    const line = within(dialog).getByText(messages.en['storage.test.requestAlteredDeployment']);
    expect(line.closest('[data-tone]')?.getAttribute('data-tone')).toBe('red');
    expect(within(dialog).queryByText(messages.en['storage.test.requestAltered'])).toBeNull();
  });

  it('adds no such line for a step refused for another reason', async () => {
    const user = userEvent.setup();
    const r2 = member({ status: 'off', role: 'off', state: null, lastTest: null });
    const plain = altered(new Date(Date.now() + 1_000).toISOString());
    const fake = stateful([primary(), r2], {
      'POST /v1/admin/storage/members/1/test': (_call, set) => {
        set({ ...r2, lastTest: { ...plain, steps: plain.steps.map((s) => (s.step === 'images' ? { ...s, code: 'auth' } : s)) } });
        return [202, { memberId: 1, queuedAt: new Date().toISOString(), sideEffects: 'done' }];
      },
    });
    renderPanel('/app/providers/storage', fake);
    await user.click(within(await card('R2 mirror')).getByRole('button', { name: /^Test/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Test R2 mirror' });
    expect(await within(dialog).findByText('The Test failed.', {}, { timeout: 6_000 })).toBeTruthy();
    expect(within(dialog.querySelector<HTMLElement>('[data-step="images"]')!).getByText('Keys refused')).toBeTruthy();
    expect(within(dialog).queryByText(messages.en['storage.test.requestAltered'])).toBeNull();
  });

  it('says under each S3 address the owner types to use the provider\'s direct S3 API address, not a CDN or a public bucket domain', async () => {
    const user = userEvent.setup();
    const hintOf = (input: HTMLElement) => (input.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? '');
    renderPanel('/app/providers/storage', stateful([primary()]));
    await user.click((await screen.findAllByRole('button', { name: 'Add storage' }))[0]!);
    const dialog = await screen.findByRole('dialog');
    const hint = messages.en['storage.hint.endpoint'];
    expect(hint).toBe("The provider's direct S3 API address, not a CDN or a public bucket domain.");
    for (const kind of ['MinIO', 'Other S3']) {
      await user.click(within(dialog).getByRole('radio', { name: kind }));
      expect(hintOf(within(dialog).getByLabelText(/^Endpoint/)), kind).toContain(hint);
    }
    await user.click(within(dialog).getByRole('radio', { name: 'ArvanCloud' }));
    expect(hintOf(within(dialog).getByLabelText(/^Custom endpoint/))).toContain(hint);
    // R2's address is derived from the account (nothing typed), and FTP has no S3 address.
    await user.click(within(dialog).getByRole('radio', { name: 'Cloudflare R2' }));
    expect(within(dialog).queryByText(hint)).toBeNull();
    await user.click(within(dialog).getByRole('radio', { name: 'FTP' }));
    expect(within(dialog).queryByText(hint)).toBeNull();
  });

  it('says it in Persian and Turkish too', async () => {
    for (const locale of ['fa', 'tr'] as const) {
      resetPanel();
      signInAs(theOwner);
      const user = userEvent.setup();
      const view = renderPanel('/app/providers/storage', stateful([primary()]), { locale });
      await user.click((await screen.findAllByRole('button', { name: messages[locale]['storage.add'] }))[0]!);
      const dialog = await screen.findByRole('dialog');
      await user.click(within(dialog).getByRole('radio', { name: messages[locale]['storage.preset.minio'] }));
      expect(within(dialog).getByText(messages[locale]['storage.hint.endpoint'])).toBeTruthy();
      expect(messages[locale]['storage.hint.endpoint']).toMatch(/CDN/);
      view.unmount();
    }
  });
});
