import { expandGrants, type AdminStorageMember } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toneChip } from '../src/components/ui/icon-chip';
import { messages } from '../src/i18n/messages';
import { translate } from '../src/i18n/translate';
import { formatDateTime, unbreakable } from '../src/lib/format';
import { poolBusy } from '../src/lib/storagePool';
import { adminWith, fakeApi, owner, problem, renderPanel, resetPanel, signInAs, wholeText, type Call } from './panel';
import { at, FIXED_NOW, ftpBackup, member, pool, primary } from './storageFixtures';

/**
 * `/app/providers/storage` (the owner only): a card per store, the primary
 * first and testable only; each card's badges, the lines that need the owner
 * and its facts; the page's own lines (second factor off, deletes waiting
 * more than 7 and 30 days, the primary's notices); the actions as buttons on
 * a wide screen and one menu on a phone. Another role holding the providers
 * permission is told it is for the owner only, and nothing is requested.
 */

const theOwner = { ...owner, permissions: expandGrants(['*']) };
const realMatchMedia = window.matchMedia;

/** A wide screen (the card's actions are buttons) or a phone (one menu). */
function screenWidth(wide: boolean) {
  window.matchMedia = ((query: string) => ({ matches: wide && query.includes('min-width'), media: query, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false }));
}

beforeEach(() => {
  // The fixtures' ages count from their own day.
  vi.useFakeTimers({ toFake: ['Date'], now: FIXED_NOW });
  resetPanel();
  signInAs(theOwner);
  screenWidth(true);
});

afterEach(() => {
  vi.useRealTimers();
  window.matchMedia = realMatchMedia;
});

function api(answer: () => unknown = () => pool([primary(), member()]), extra: Record<string, (call: Call) => unknown> = {}) {
  return fakeApi({ 'GET /v1/admin/storage': answer, ...extra });
}

/** A store's card by its shown name. */
async function card(name: string): Promise<HTMLElement> {
  return (await screen.findByRole('heading', { level: 2, name })).closest<HTMLElement>('[data-member]')!;
}

/** The line of a card or of the page that starts with `prefix` (values sit in their own isolates). */
const lineWith = (el: ParentNode, prefix: string) => Array.from(el.querySelectorAll<HTMLElement>('[data-tone]')).find((line) => line.textContent?.startsWith(prefix));

const badges = (el: HTMLElement) => Array.from(el.querySelectorAll('[data-slot="member-badges"] [data-slot="badge"]'), (b) => b.textContent?.trim());

describe('the storage page', () => {
  it('lists the deployment store first, testable only, then each store with its badges, location and fingerprints', async () => {
    const fake = api();
    renderPanel('/app/providers/storage', fake);
    expect(await screen.findByRole('heading', { level: 1, name: 'Storage' })).toBeTruthy();
    await card('Deployment store');
    const cards = Array.from(document.querySelectorAll('[data-member]'));
    expect(cards.map((c) => c.getAttribute('data-member'))).toEqual(['0', '1']);
    const deployment = await card('Deployment store');
    expect(badges(deployment)).toEqual(['Deployment', 'Primary']);
    expect(within(deployment).getAllByRole('button').map((b) => b.textContent)).toEqual(['Test']);
    const mirror = await card('R2 mirror');
    expect(badges(mirror)).toEqual(['Cloudflare R2', 'Mirror', 'In sync']);
    expect(within(mirror).getByText('https://store.example.com')).toBeTruthy();
    expect(within(mirror).getByText('photos-private')).toBeTruthy();
    // Keys by fingerprint only: the access key's plain one, the secret's keyed one, the location's.
    expect(mirror.textContent).toContain('••• 0a1b2c3d4e5f');
    expect(mirror.textContent).toContain('••• aa11bb22cc33');
    expect(mirror.textContent).toContain('••• f0e1d2c3b4a5');
    expect(within(mirror).getAllByRole('button').map((b) => b.textContent)).toEqual(['Test', 'Edit', 'Turn off', 'Resync']);
    // Copies go to the mirror, not to the primary they go out from: its figures are the deletes only.
    const figures = (el: HTMLElement) => Array.from(el.querySelectorAll('dt'), (dt) => dt.textContent);
    expect(figures(mirror)).toContain('Copied today');
    expect(figures(deployment)).not.toContain('Copied today');
    expect(figures(deployment)).toContain('Pending deletes');
    // Only the pool is read.
    expect(new Set(fake.calls.map((c) => `${c.method} ${c.path}`))).toEqual(new Set(['GET /v1/admin/storage']));
  });

  it('marks an encrypted FTP backup behind, its pending deletes, the oldest waiting more than a day', async () => {
    renderPanel('/app/providers/storage', api(() => pool([primary(), ftpBackup()])));
    const ftp = await card('NAS backup');
    expect(badges(ftp)).toEqual(['FTP', 'Backup copy', 'Encrypted', 'Largest size only', 'Pinned certificate', expect.stringMatching(/^Behind since /)]);
    expect(within(ftp).getByText('nas.example.com:21')).toBeTruthy();
    expect(within(ftp).getByText('/backups/photos')).toBeTruthy();
    expect(lineWith(ftp, 'Deletes waiting since ')?.getAttribute('data-tone')).toBe('red');
    expect(within(ftp).getByText('Pending deletes').nextElementSibling?.textContent).toBe('12');
    expect(within(ftp).getByText('Held').nextElementSibling?.textContent).toBe('2');
    expect(within(ftp).getByText('Repair list').nextElementSibling?.textContent).toBe('37');
  });

  it('words every state a card can be in', async () => {
    const states: Partial<AdminStorageMember>[] = [
      { id: 3, name: 'Needs', state: 'needsTest', needsTest: true },
      { id: 4, name: 'Resync', state: 'walkNeeded', walkNeeded: { at: at(2), reason: 'repair_overflow' } },
      { id: 5, name: 'Held', status: 'emptying', role: 'emptying', state: 'heldWait', pendingDeletes: { count: 3, capped: false, oldestAt: at(2), held: 3 } },
      { id: 6, name: 'Down', state: 'unreachable', breaker: { state: 'open', since: at(30), code: 'connection' } },
      { id: 7, name: 'Keys', source: 'unreadable', state: 'unreadable' },
      { id: 8, name: 'Copying', state: 'copying', walk: { mode: 'sync', startedAt: at(1), endedAt: null, done: false, running: true, scanned: 6_000, copied: 5_000, skipped: 0, sourceMissing: 0, failed: 0, deleted: 0, held: 0, error: null } },
    ];
    renderPanel('/app/providers/storage', api(() => pool([primary(), ...states.map((s) => member(s))])));
    expect(badges(await card('Needs'))).toContain('Needs a Test');
    const resync = await card('Resync');
    expect(badges(resync)).toContain('Full resync needed');
    expect(within(resync).getByText(wholeText('Full resync needed: too many copies to repair'))).toBeTruthy();
    expect(badges(await card('Held'))).toContain('Waiting for 3 held photos');
    expect(badges(await card('Down'))).toEqual(expect.arrayContaining([expect.stringMatching(/^Not reachable since /)]));
    const keys = await card('Keys');
    expect(badges(keys)).toContain('Cannot be read');
    expect(within(keys).getByText('This server cannot open its keys. Type them again.')).toBeTruthy();
    // 6,000 of 20,000 photos' three sizes listed.
    expect(badges(await card('Copying'))).toContain('Copying 10%');
  });

  it('shows a walk whose next run waits (a back-off after unproven deletes) as waiting with its next try, never running, in en, fa and tr', async () => {
    const next = new Date(Date.parse(at(0)) + 3_600_000).toISOString();
    const walk = { mode: 'empty' as const, startedAt: at(3), endedAt: null, done: false, scanned: 120, copied: 0, skipped: 0, sourceMissing: 0, failed: 2, deleted: 118, held: 0, error: null };
    // Its lease may still be held for a while after the run that delayed the next one: `running` says so, the wait wins.
    const waiting = member({ id: 5, name: 'Leaving', status: 'emptying', role: 'emptying', state: null, walk: { ...walk, running: true, waitingUntil: next } });
    // An answer from before the field existed: as before, the walk reads running.
    const older = member({ id: 6, name: 'Older', status: 'emptying', role: 'emptying', state: null, walk: { ...walk, running: true } });
    for (const locale of ['en', 'fa', 'tr'] as const) {
      resetPanel();
      signInAs(theOwner);
      const { unmount } = renderPanel('/app/providers/storage', api(() => pool([primary(), waiting, older])), { locale });
      const walkFact = async (name: string) => within(await card(name)).getByText(messages[locale]['storage.walk.title']).nextElementSibling?.textContent ?? '';
      const mode = translate(locale, 'storage.walk.mode.empty');
      const shown = await walkFact('Leaving');
      expect(shown, locale).toContain(translate(locale, 'storage.walk.waiting', { mode, time: unbreakable(formatDateTime(next, locale)) }));
      expect(shown, locale).not.toContain(translate(locale, 'storage.walk.running', { mode, time: unbreakable(formatDateTime(walk.startedAt, locale)) }));
      expect(await walkFact('Older'), locale).toContain(translate(locale, 'storage.walk.running', { mode, time: unbreakable(formatDateTime(walk.startedAt, locale)) }));
      unmount();
    }
    expect(messages.fa['storage.walk.waiting']).toBe('{mode}، در انتظار؛ تلاش بعدی {time}');
    expect(formatDateTime(next, 'fa')).toMatch(/[۰-۹]/);
  });

  it('offers Resync for a sync walk in its back-off only once its lease lapsed (the API refuses a resync while the lease is held), and reads it waiting either way', async () => {
    const next = new Date(Date.parse(at(0)) + 3_600_000).toISOString();
    const walk = { mode: 'sync' as const, startedAt: at(1), endedAt: null, done: false, scanned: 40, copied: 12, skipped: 0, sourceMissing: 0, failed: 1, deleted: 0, held: 0, error: 'timeout' as const, waitingUntil: next };
    const held = member({ id: 5, name: 'Held', state: 'copying', inSync: false, walk: { ...walk, running: true } });
    const lapsed = member({ id: 6, name: 'Lapsed', state: 'copying', inSync: false, walk: { ...walk, running: false } });
    renderPanel('/app/providers/storage', api(() => pool([primary(), held, lapsed])));
    const waitingLine = translate('en', 'storage.walk.waiting', { mode: translate('en', 'storage.walk.mode.sync'), time: unbreakable(formatDateTime(next, 'en')) });
    for (const [name, resync] of [['Held', false], ['Lapsed', true]] as const) {
      const view = await card(name);
      expect(within(view).getByText(messages.en['storage.walk.title']).nextElementSibling?.textContent ?? '', name).toContain(waitingLine);
      expect(within(view).queryByRole('button', { name: /^Resync/ }) !== null, name).toBe(resync);
      // Its state badge says it waits, never that it copies.
      expect(badges(view), name).toContain('Waiting to try again');
      expect(badges(view).some((text) => text?.startsWith('Copying')), name).toBe(false);
    }
  });

  it('shows a store that is on but not yet loaded by every process as starting, then by its state', async () => {
    const fresh = member({ id: 3, name: 'Fresh', state: 'never', inSync: false, syncedAt: null, starting: true });
    const waiting = member({ id: 4, name: 'Waiting', state: 'never', inSync: false, syncedAt: null });
    const { unmount } = renderPanel('/app/providers/storage', api(() => pool([primary(), fresh, waiting])));
    const card3 = await card('Fresh');
    expect(badges(card3)).toContain('Starting');
    expect(badges(card3)).not.toContain('Never synced');
    expect(card3.querySelector('[data-state]')?.getAttribute('data-state')).toBe('starting');
    expect(badges(await card('Waiting'))).toContain('Never synced');
    unmount();
    resetPanel();
    signInAs(theOwner);
    renderPanel('/app/providers/storage', api(() => pool([primary(), fresh])), { locale: 'fa' });
    expect(badges(await card('Fresh'))).toContain(messages.fa['storage.state.starting']);
  });

  it('neither tones nor counts a starting store as behind, and reads the pool again while one starts (review r1)', async () => {
    const fresh = member({ id: 3, name: 'Fresh', state: 'behind', behindSince: at(1), inSync: false, starting: true });
    const late = member({ id: 4, name: 'Late', state: 'behind', behindSince: at(1), inSync: false });
    renderPanel('/app/providers/storage', api(() => pool([primary(), fresh, late])));
    const chip = (el: HTMLElement) => el.querySelector('[data-slot="icon-chip"]')!.className;
    expect(chip(await card('Fresh'))).not.toContain(toneChip.amber);
    expect(chip(await card('Late'))).toContain(toneChip.amber);
    expect(poolBusy(pool([primary(), fresh]))).toBe(true);
    expect(poolBusy(pool([primary(), { ...fresh, starting: false }]))).toBe(false);
  });

  it('keeps an amber line for an abandoned plain store, a quiet one for an encrypted one', async () => {
    renderPanel(
      '/app/providers/storage',
      api(() =>
        pool([
          primary(),
          member({ id: 3, name: 'Gone plain', status: 'abandoned', role: 'abandoned', state: null, pendingDeletes: { count: 5, capped: false, oldestAt: at(400), held: 0 }, remove: { empty: null, abandon: 'not_off', wiped: 'not_retired', sameStore: 'not_retired' } }),
          member({ id: 4, name: 'Gone sealed', status: 'abandoned', role: 'abandoned', encrypt: true, copies: 'largest', state: null }),
        ]),
      ),
    );
    const plain = await card('Gone plain');
    const amber = within(plain).getByText(wholeText('Copies may still be readable at Gone plain. 5 deletes could not be made.'));
    expect(amber.closest('[data-tone]')?.getAttribute('data-tone')).toBe('amber');
    expect(within(plain).getAllByRole('button').map((b) => b.textContent)).toEqual(['Remove']);
    const sealed = await card('Gone sealed');
    expect(within(sealed).getByText('Its key was destroyed: the copies there can no longer be read.').closest('[data-tone]')?.getAttribute('data-tone')).toBe('quiet');
  });

  it('shows an old deployment store with its notice on top and its two confirmations', async () => {
    const retired = member({ id: 9, name: 'deployment-old-9', role: 'retired', status: 'abandoned', source: 'retired', location: null, secrets: {}, locationFingerprint: null, state: null, notices: [{ code: 'moved', at: at(2), count: 1_200 }], remove: { empty: 'retired', abandon: 'retired', wiped: null, sameStore: null } });
    renderPanel('/app/providers/storage', api(() => pool([primary(), retired])));
    const old = await card('deployment-old-9');
    expect(badges(old)).toEqual(['Deployment', 'Old deployment store']);
    expect(within(old).getAllByRole('button').map((b) => b.textContent)).toEqual(['The old place is wiped', 'Same store, only the address spelling changed']);
    const lines = document.querySelector('[data-slot="pool-lines"]')!;
    expect(within(lines as HTMLElement).getByText(wholeText('The deployment store changed; the old place may still hold 1200 photos.'))).toBeTruthy();
    // Not repeated on the card.
    expect(within(old).queryByText(/the old place may still hold/)).toBeNull();
  });

  it('shows the second factor off and deletes waiting more than 7 days, then 30, in red under the head', async () => {
    const { unmount } = renderPanel('/app/providers/storage', api(() => pool([primary(), ftpBackup()], { flags: { insecure: true, privateAllow: 1, mfaOff: true, backupKeepDays: 14 }, alert: [{ id: 2, name: 'NAS backup', since: at(8 * 24) }] })));
    const lines = (await screen.findByText(/Second factor is off on this deployment/)).closest<HTMLElement>('[data-slot="pool-lines"]')!;
    expect(lineWith(lines, 'Second factor is off')?.getAttribute('data-tone')).toBe('red');
    expect(lineWith(lines, 'Deletes have waited more than 7 days on')?.textContent).toMatch(/^Deletes have waited more than 7 days on .?NAS backup.?\.$/);
    expect(within(lines).getByText('Unencrypted connections are allowed on this deployment.')).toBeTruthy();
    expect(within(lines).getByText('Private addresses allowed: 1')).toBeTruthy();
    unmount();
    resetPanel();
    signInAs(theOwner);
    renderPanel('/app/providers/storage', api(() => pool([primary(), ftpBackup()], { alert: [{ id: 2, name: 'NAS backup', since: at(31 * 24) }, { id: 0, name: 'deployment', since: at(32 * 24) }] })));
    await card('NAS backup');
    expect(lineWith(document, 'Deletes have waited more than 30 days on')?.textContent).toMatch(/NAS backup, Deployment store.?: fix it or abandon it\.$/);
    expect(screen.queryByText(/Second factor is off/)).toBeNull();
  });

  it('shows the primary’s notices on top (versioning on proves no delete there)', async () => {
    renderPanel('/app/providers/storage', api(() => pool([primary({ notices: [{ code: 'primary_versioning', at: at(1), count: null }] }), member()])));
    const line = await screen.findByText('The deployment store keeps old versions or locks files: deletes there are not proven.');
    expect(line.closest('[data-tone]')?.getAttribute('data-tone')).toBe('red');
  });

  it('offers the empty pool a way to add the first store', async () => {
    renderPanel('/app/providers/storage', api(() => pool([primary()])));
    expect(await screen.findByText('No other storage yet')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Add storage' })).toHaveLength(2);
    // The head's Add is the screen's one gradient action.
    expect(screen.getAllByRole('button', { name: 'Add storage' }).filter((b) => b.className.includes('bg-brand-gradient'))).toHaveLength(1);
  });

  it('puts a card’s actions in one menu on a phone', async () => {
    screenWidth(false);
    const user = userEvent.setup();
    renderPanel('/app/providers/storage', api());
    const mirror = await card('R2 mirror');
    expect(within(mirror).queryByRole('button', { name: /^Turn off/ })).toBeNull();
    await user.click(within(mirror).getByRole('button', { name: 'Actions for R2 mirror' }));
    const items = (await screen.findAllByRole('menuitem')).map((i) => i.textContent);
    expect(items).toEqual(['Test', 'Edit', 'Turn off', 'Resync']);
    // The deployment's card holds the Test alone.
    await user.keyboard('{Escape}');
    await user.click(within(await card('Deployment store')).getByRole('button', { name: 'Actions for Deployment store' }));
    expect((await screen.findAllByRole('menuitem')).map((i) => i.textContent)).toEqual(['Test']);
  });

  it('turns a store off after a confirmation that says deletes still reach it', async () => {
    const user = userEvent.setup();
    const fake = api(undefined, { 'PUT /v1/admin/storage/members/1/state': () => ({ member: member({ status: 'off', role: 'off', state: null }), sideEffects: 'done' }) });
    renderPanel('/app/providers/storage', fake);
    await user.click(within(await card('R2 mirror')).getByRole('button', { name: /^Turn off/ }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('New photos stop reaching it; deletes still do.')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(fake.of('PUT /v1/admin/storage/members/1/state')).toHaveLength(1));
    expect(fake.of('PUT /v1/admin/storage/members/1/state')[0]!.body).toEqual({ baseVersion: 'AAAAAAAAAAAAAAAAAAAAAA', enabled: false });
  });

  it('starts a resync and says so', async () => {
    const user = userEvent.setup();
    const fake = api(undefined, { 'POST /v1/admin/storage/members/1/resync': () => [202, { memberId: 1, walkId: 'w1', sideEffects: 'done' }] });
    renderPanel('/app/providers/storage', fake);
    await user.click(within(await card('R2 mirror')).getByRole('button', { name: /^Resync/ }));
    expect(await screen.findByText('A sync has started.')).toBeTruthy();
    expect(fake.of('POST /v1/admin/storage/members/1/resync')[0]!.body).toEqual({ baseVersion: 'AAAAAAAAAAAAAAAAAAAAAA' });
  });

  describe('the database backup copies', () => {
    const off = { on: false, newestAt: null, sizeBytes: null, copies: 0, state: null, code: null, triedAt: null } as const;
    const row = (el: HTMLElement) => el.querySelector<HTMLElement>('[data-slot="member-backups"]');

    it('switches them on for a store that is on, and offers the switch of a store that is off only once it is on', async () => {
      const user = userEvent.setup();
      const fake = api(
        () =>
          pool([
            primary({ backups: null }),
            member({ backups: off }),
            member({ id: 5, name: 'Off store', status: 'off', role: 'off', state: null, backups: off }),
          ]),
        { 'PUT /v1/admin/storage/members/1/backups': () => ({ member: member({ backups: { ...off, on: true } }), sideEffects: 'done' }) },
      );
      renderPanel('/app/providers/storage', fake);
      const mirror = await card('R2 mirror');
      // The deployment store keeps the backups on its own volume: no switch there.
      expect(row(await card('Deployment store'))).toBeNull();
      const stopped = await card('Off store');
      const stoppedSwitch = within(stopped).getByRole('switch', { name: 'Database backups — Off store' });
      expect(stoppedSwitch.hasAttribute('disabled')).toBe(true);
      expect(within(stopped).getByText('Turn this storage on first to copy the database backups here.')).toBeTruthy();
      expect(within(row(mirror)!).getByText(/^Each nightly database backup is copied here while this storage is on, and kept as long as on the server \(14 days\)\./)).toBeTruthy();
      // Off and holding nothing: no state shown, only the switch.
      expect(row(mirror)!.querySelector('[data-backups]')).toBeNull();
      const toggle = within(mirror).getByRole('switch', { name: 'Database backups — R2 mirror' });
      expect(toggle.getAttribute('aria-checked')).toBe('false');
      await user.click(toggle);
      await waitFor(() => expect(fake.of('PUT /v1/admin/storage/members/1/backups')).toHaveLength(1));
      expect(fake.of('PUT /v1/admin/storage/members/1/backups')[0]!.body).toEqual({ baseVersion: 'AAAAAAAAAAAAAAAAAAAAAA', on: true });
      expect(await screen.findByText('Database backups will be copied here.')).toBeTruthy();
    });

    it('words a refusal (a Test that is not fresh) and keeps the switch as it was', async () => {
      const user = userEvent.setup();
      const fake = api(() => pool([primary(), member({ backups: off })]), {
        'PUT /v1/admin/storage/members/1/backups': () => problem(422, 'field_invalid', { errors: [{ pointer: '/on', code: 'test_required', message: 'Test the store first.' }] }),
      });
      renderPanel('/app/providers/storage', fake);
      await user.click(within(await card('R2 mirror')).getByRole('switch', { name: 'Database backups — R2 mirror' }));
      expect(await screen.findByText('Test the connection first.')).toBeTruthy();
      expect(within(await card('R2 mirror')).getByRole('switch', { name: 'Database backups — R2 mirror' }).getAttribute('aria-checked')).toBe('false');
    });

    it('shows each state: up to date with the newest copy\'s run time and size, late, failing with its code and time, no copy yet', async () => {
      renderPanel(
        '/app/providers/storage',
        api(() =>
          pool([
            primary(),
            member({ id: 1, name: 'Fine', backups: { on: true, newestAt: at(7), sizeBytes: 1_610_612_736, copies: 14, state: 'ok', code: null, triedAt: at(6) } }),
            member({ id: 2, name: 'Behind', backups: { on: true, newestAt: at(31), sizeBytes: 1_073_741_824, copies: 13, state: 'late', code: null, triedAt: at(30) } }),
            member({ id: 3, name: 'Refused', backups: { on: true, newestAt: at(31), sizeBytes: 1_073_741_824, copies: 13, state: 'failing', code: 'auth', triedAt: at(1) } }),
            member({ id: 4, name: 'Fresh', backups: { on: true, newestAt: null, sizeBytes: null, copies: 0, state: 'none', code: null, triedAt: null } }),
          ]),
        ),
      );
      const state = async (name: string) => (await card(name)).querySelector<HTMLElement>('[data-backups]')!;
      const fine = await state('Fine');
      expect(fine.getAttribute('data-backups')).toBe('ok');
      expect(within(fine).getByText('Up to date')).toBeTruthy();
      expect(fine.textContent).toContain(`Newest ${unbreakable(formatDateTime(at(7), 'en'))}, 1.5 GB`);
      expect(within(await state('Behind')).getByText('Late')).toBeTruthy();
      const refused = await state('Refused');
      expect(within(refused).getByText('Failing')).toBeTruthy();
      expect(refused.textContent).toContain('Keys refused');
      expect(refused.textContent).toContain(unbreakable(formatDateTime(at(1), 'en')));
      expect(within(await state('Fresh')).getByText('No copy yet')).toBeTruthy();
    });

    it('shows no state for a store that is not marked, only the copies it still holds; a file the server cannot read is worded', async () => {
      renderPanel(
        '/app/providers/storage',
        api(() =>
          pool([
            primary(),
            member({ id: 1, name: 'Unmarked', backups: { on: false, newestAt: at(31), sizeBytes: 1_073_741_824, copies: 3, state: null, code: null, triedAt: null } }),
            member({ id: 2, name: 'Unread', backups: { on: true, newestAt: at(31), sizeBytes: 1_073_741_824, copies: 3, state: 'failing', code: 'local_read', triedAt: at(1) } }),
          ]),
        ),
      );
      const unmarked = (await card('Unmarked')).querySelector<HTMLElement>('[data-backups]')!;
      expect(unmarked.getAttribute('data-backups')).toBe('unmarked');
      expect(unmarked.querySelector('[data-backup-state]')).toBeNull();
      expect(unmarked.textContent).toBe(`Newest ${unbreakable(formatDateTime(at(31), 'en'))}, 1 GB`);
      const unread = (await card('Unread')).querySelector<HTMLElement>('[data-backups]')!;
      expect(within(unread).getByText('Failing')).toBeTruthy();
      expect(unread.textContent).toContain('Backup file unreadable on this server');
    });

    it('says an abandoned store may keep its backup copies, encrypted with the backup passphrase, and offers it no switch', async () => {
      renderPanel(
        '/app/providers/storage',
        api(() =>
          pool([
            primary(),
            member({ id: 3, name: 'Gone', status: 'abandoned', role: 'abandoned', encrypt: true, state: null, backups: { on: true, newestAt: at(400), sizeBytes: 1_000, copies: 9, state: 'late', code: null, triedAt: at(400) } }),
          ]),
        ),
      );
      const gone = await card('Gone');
      expect(within(gone).getByText(wholeText('Database backup copies may remain at Gone. They are encrypted with the backup passphrase, not this storage\'s key.'))).toBeTruthy();
      expect(within(gone).queryByRole('switch')).toBeNull();
    });
  });

  it('keeps a card’s heading in the page’s direction with a Latin name isolated, and each walk or check figure whole on one line (fa)', async () => {
    const walk = { mode: 'sync' as const, startedAt: at(3), endedAt: at(2), done: true, running: false, scanned: 1_200, copied: 1_150, skipped: 0, sourceMissing: 0, failed: 10, deleted: 0, held: 0, error: null };
    const lastCheck = { at: at(1), sampled: 50, missing: 3, mismatched: 2, sourceMissing: 0, heldMissing: 0, heldRestored: 0 };
    const mirror = member({ id: 5, name: 'Mirror EU', walk, lastCheck });
    renderPanel('/app/providers/storage', api(() => pool([primary(), mirror])), { locale: 'fa' });
    const view = await card('Mirror EU');
    const heading = within(view).getByRole('heading', { level: 2, name: 'Mirror EU' });
    expect(heading.hasAttribute('dir')).toBe(false);
    expect(heading.querySelector('bdi')?.textContent).toBe('Mirror EU');
    const walkFigures = within(view).getByText(messages.fa['storage.walk.title']).nextElementSibling!;
    const nowrap = (el: Element) => Array.from(el.querySelectorAll('span.whitespace-nowrap'), (span) => span.textContent);
    expect(nowrap(walkFigures)).toEqual([
      `${messages.fa['storage.walk.scanned']} ۱٬۲۰۰`,
      `${messages.fa['storage.walk.copied']} ۱٬۱۵۰`,
      `${messages.fa['storage.walk.failed']} ۱۰`,
    ]);
    expect(walkFigures.textContent).toContain('، ');
    const checkFigures = within(view).getByText(messages.fa['storage.check.title']).nextElementSibling!;
    expect(nowrap(checkFigures)).toEqual([`${messages.fa['storage.check.missing']} ۳`, `${messages.fa['storage.check.mismatched']} ۲`]);
    // Dates and times stay whole too: their spaces are non-breaking, so a line never ends inside "۱۱ آذر ۱۴۰۵، ۶:۴۷".
    expect(formatDateTime(walk.endedAt, 'fa')).toContain(' ');
    const ended = translate('fa', 'storage.walk.ended', { mode: translate('fa', 'storage.walk.mode.sync'), time: unbreakable(formatDateTime(walk.endedAt, 'fa')) });
    expect(walkFigures.textContent).toContain(ended);
    expect(view.textContent).toContain(unbreakable(formatDateTime(lastCheck.at, 'fa')));
    expect(view.textContent).not.toContain(formatDateTime(lastCheck.at, 'fa'));
  });

  it('writes Persian words and digits in Persian', async () => {
    renderPanel('/app/providers/storage', api(() => pool([primary(), ftpBackup()])), { locale: 'fa' });
    const ftp = await card('NAS backup');
    expect(badges(ftp)).toEqual(expect.arrayContaining(['کپی پشتیبان', 'رمزگذاری‌شده', 'فقط بزرگ‌ترین اندازه']));
    expect(within(ftp).getByText(messages.fa['storage.counters.pendingDeletes']).nextElementSibling?.textContent).toBe('۱۲');
    expect(screen.getByRole('heading', { level: 1, name: 'فضای ذخیره' })).toBeTruthy();
  });

  it('tells a role granted the providers that storage is the owner’s, and asks the API nothing', async () => {
    signInAs(adminWith(['config.providers', 'config.read'], ['admin']));
    const fake = api();
    renderPanel('/app/providers/storage', fake);
    expect(await screen.findByText('Only the owner manages storage.')).toBeTruthy();
    await waitFor(() => expect(fake.of('GET /v1/admin/storage')).toHaveLength(0));
  });
});
