import type { AdminUserExportStatus } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openSignedLink } from '../src/lib/download';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, type Call } from './panel';
import { ADMIN, CHATS_ADMIN, detail, emptyPhotos, fullAdmin, reasons, SARA } from './userFixtures';

vi.mock('../src/lib/download', async (original) => ({ ...(await original<object>()), openSignedLink: vi.fn() }));

/**
 * A person's data export on their page: the header menu's "Export data"
 * behind a confirm that names what goes in (and that the messages are left
 * out without the chat permission, the support requests without the support
 * permission, the reports filed without the reports permission), then the
 * state on the Profile tab: preparing, ready with
 * "Download" (a fresh link asked for each time), or failed with "Try again".
 */

const exporter = adminWith([...ADMIN, 'users.export'], ['admin']);
const chatsExporter = adminWith([...CHATS_ADMIN, 'support.read', 'users.export'], ['admin']);
const chatsOnlyExporter = adminWith([...CHATS_ADMIN, 'users.export'], ['admin']);
/** users.export without reports.read (nor chats or support requests). */
const bareExporter = adminWith(['users.read', 'users.export'], ['admin']);
const EXPORT = `/v1/admin/users/${SARA}/export`;
const ASKED_AT = '2026-12-12T09:30:00.000Z';

function state(status: AdminUserExportStatus['status'], extra: Partial<AdminUserExportStatus> = {}): AdminUserExportStatus {
  if (status === 'none') return { status };
  return {
    status,
    exportId: '9100',
    requestedAt: ASKED_AT,
    requestedBy: { id: '7', displayName: 'Reza Admin' },
    messages: false,
    ...(status === 'ready' ? { expiresAt: '2026-12-13T09:40:00.000Z' } : {}),
    ...extra,
  };
}

function api(read: (call: Call) => unknown, extra: Record<string, (call: Call) => unknown> = {}) {
  return fakeApi({
    [`GET /v1/admin/users/${SARA}`]: () => detail(),
    [`GET /v1/admin/users/${SARA}/photos`]: () => emptyPhotos,
    'GET /v1/admin/moderation/reasons': () => reasons,
    [`GET ${EXPORT}`]: read,
    ...extra,
  });
}

/** The export card on the Profile tab. */
async function card(): Promise<HTMLElement> {
  const heading = await screen.findByRole('heading', { name: 'Data export' });
  return heading.closest('section')!;
}

async function openExport() {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Actions' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Export data' }));
  return { user, dialog: await screen.findByRole('alertdialog') };
}

beforeEach(() => {
  resetPanel();
  vi.mocked(openSignedLink).mockClear();
});

describe('asking for an export', () => {
  it('confirms what goes in, says the messages and support requests are left out without their permissions, then shows it preparing', async () => {
    signInAs(exporter);
    let asked = false;
    const fake = api(() => (asked ? state('pending') : state('none')), {
      [`POST ${EXPORT}`]: () => {
        asked = true;
        return [202, { exportId: '9100', status: 'pending' }];
      },
    });
    renderPanel(`/users/${SARA}`, fake);
    await screen.findByRole('heading', { name: 'Sara Ahmadi' });
    // No export yet: no card.
    await waitFor(() => expect(fake.of(`GET ${EXPORT}`).length).toBeGreaterThan(0));
    expect(screen.queryByRole('heading', { name: 'Data export' })).toBeNull();

    const { user, dialog } = await openExport();
    expect(within(dialog).getByRole('heading', { name: 'Export Sara Ahmadi’s data?' })).toBeTruthy();
    expect(within(dialog).getByText(/conversations \(without the other person’s side\), purchases and photos/)).toBeTruthy();
    expect(within(dialog).getByText('The person’s messages are left out: your role does not read chats.')).toBeTruthy();
    expect(within(dialog).getByText('The person’s support requests are left out: your role does not read them.')).toBeTruthy();
    expect(fake.of(`POST ${EXPORT}`)).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(fake.of(`POST ${EXPORT}`)).toHaveLength(1));
    expect(fake.of(`POST ${EXPORT}`)[0]?.body).toBeUndefined();
    expect(await screen.findByText('Export started. It shows on the Profile tab.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    const shown = await card();
    expect(within(shown).getByText('Preparing')).toBeTruthy();
    expect(within(shown).getByText('Reza Admin')).toBeTruthy();
    expect(within(shown).getByText('Left out')).toBeTruthy();
    expect(within(shown).getByText('The archive is being built. This takes a few minutes.')).toBeTruthy();
    expect(within(shown).queryByRole('button')).toBeNull();
  });

  it('names the person’s own messages and support requests for a role that reads both', async () => {
    signInAs(chatsExporter);
    renderPanel(`/users/${SARA}`, api(() => state('none')));
    const { dialog } = await openExport();
    expect(within(dialog).getByText(/the person’s own messages, purchases, support requests/)).toBeTruthy();
    expect(within(dialog).queryByText(/left out/)).toBeNull();
  });

  it('leaves the support requests out for a role that reads chats but not support requests, and says so', async () => {
    signInAs(chatsOnlyExporter);
    renderPanel(`/users/${SARA}`, api(() => state('none')));
    const { dialog } = await openExport();
    expect(within(dialog).getByText(/the person’s own messages, purchases and photos/)).toBeTruthy();
    expect(within(dialog).queryByText(/support requests \(/)).toBeNull();
    expect(within(dialog).getByText('The person’s support requests are left out: your role does not read them.')).toBeTruthy();
    expect(within(dialog).queryByText(/messages are left out/)).toBeNull();
  });

  it('keeps the dialog open and says why when the API refuses', async () => {
    signInAs(exporter);
    const fake = api(() => state('none'), { [`POST ${EXPORT}`]: () => problem(429, 'rate_limited', { retryAfterSeconds: 1_800 }) });
    renderPanel(`/users/${SARA}`, fake);
    const { user, dialog } = await openExport();
    await user.click(within(dialog).getByRole('button', { name: 'Export' }));
    expect(await screen.findByText('Too many requests. Try again in 30 minutes.')).toBeTruthy();
    expect(screen.getByRole('alertdialog')).toBeTruthy();
  });

  it('is offered only with users.export, and never for a deleted account', async () => {
    signInAs(fullAdmin);
    const fake = api(() => state('ready'));
    renderPanel(`/users/${SARA}`, fake);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    expect(await screen.findByRole('menuitem', { name: 'Sign out everywhere' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Export data' })).toBeNull();
    expect(fake.of(`GET ${EXPORT}`)).toHaveLength(0);
  });

  it('offers nothing in the menu for a deleted account', async () => {
    signInAs(adminWith(['users.read', 'users.export'], ['admin']));
    const fake = api(() => state('none'), { [`GET /v1/admin/users/${SARA}`]: () => detail({ status: 'deleted', deletedAt: '2026-12-01T10:00:00.000Z' }) });
    renderPanel(`/users/${SARA}`, fake);
    await screen.findByRole('heading', { name: 'Sara Ahmadi' });
    expect(screen.queryByRole('button', { name: 'Actions' })).toBeNull();
  });
});

describe('the export on the Profile tab', () => {
  it('ready: Download asks for a fresh link each time and opens it', async () => {
    signInAs(exporter);
    let links = 0;
    const fake = api((call) => {
      if (call.query['link'] !== 'true') return state('ready');
      links += 1;
      return state('ready', { url: `https://storage.example/admin-exports/9100.zip?sig=${links}`, urlExpiresAt: '2026-12-12T10:05:00.000Z' });
    });
    renderPanel(`/users/${SARA}`, fake);
    const shown = await card();
    expect(within(shown).getByText('Ready')).toBeTruthy();
    expect(within(shown).getByText('Kept until')).toBeTruthy();
    // Reading the state asks for no link.
    expect(fake.of(`GET ${EXPORT}`).every((call) => call.query['link'] === undefined)).toBe(true);
    const user = userEvent.setup();
    await user.click(within(shown).getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(openSignedLink).toHaveBeenCalledWith('https://storage.example/admin-exports/9100.zip?sig=1'));
    await user.click(within(await card()).getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(openSignedLink).toHaveBeenLastCalledWith('https://storage.example/admin-exports/9100.zip?sig=2'));
    expect(fake.of(`GET ${EXPORT}`).filter((call) => call.query['link'] === 'true')).toHaveLength(2);
    // The link is never kept on the page.
    expect(document.body.innerHTML).not.toContain('sig=');
  });

  it('ready with the messages, for a role that does not read chats: no Download, and why', async () => {
    signInAs(exporter);
    const fake = api(() => state('ready', { messages: true }));
    renderPanel(`/users/${SARA}`, fake);
    const shown = await card();
    expect(within(shown).getByText('Included')).toBeTruthy();
    expect(within(shown).getByText('It holds the person’s messages: only a role that reads chats can download it.')).toBeTruthy();
    expect(within(shown).queryByRole('button', { name: 'Download' })).toBeNull();
  });

  it('ready with the support requests, for a role that does not read them: no Download, and why', async () => {
    signInAs(chatsOnlyExporter);
    const fake = api(() => state('ready', { messages: true, support: true }));
    renderPanel(`/users/${SARA}`, fake);
    const shown = await card();
    expect(within(shown).getByText('Support requests')).toBeTruthy();
    expect(within(shown).getAllByText('Included')).toHaveLength(2);
    expect(within(shown).getByText('It holds the person’s support requests: only a role that reads support requests can download it.')).toBeTruthy();
    expect(within(shown).queryByText(/only a role that reads chats/)).toBeNull();
    expect(within(shown).queryByRole('button', { name: 'Download' })).toBeNull();
  });

  it('ready without the support requests: the row says so, and a role that reads chats downloads it', async () => {
    signInAs(chatsOnlyExporter);
    renderPanel(`/users/${SARA}`, api(() => state('ready', { messages: true, support: false })));
    const shown = await card();
    expect(within(shown).getByText('Left out')).toBeTruthy();
    expect(within(shown).getByRole('button', { name: 'Download' })).toBeTruthy();
  });

  it('says the reports filed are left out for a role that does not read reports', async () => {
    signInAs(bareExporter);
    renderPanel(`/users/${SARA}`, api(() => state('none')));
    const { dialog } = await openExport();
    expect(within(dialog).getByText('The reports the person filed are left out: your role does not read reports.')).toBeTruthy();
  });

  it('ready with the reports filed, for a role that does not read reports: no Download, and why', async () => {
    signInAs(bareExporter);
    renderPanel(`/users/${SARA}`, api(() => state('ready', { support: false, reports: true })));
    const shown = await card();
    expect(within(shown).getByText('Reports filed')).toBeTruthy();
    expect(within(shown).getByText('Included')).toBeTruthy();
    expect(within(shown).getByText('It holds the reports the person filed: only a role that reads reports can download it.')).toBeTruthy();
    expect(within(shown).queryByRole('button', { name: 'Download' })).toBeNull();
  });

  it('failed: Try again asks for a new one', async () => {
    signInAs(exporter);
    let asked = false;
    const fake = api(() => (asked ? state('pending', { exportId: '9200' }) : state('failed')), {
      [`POST ${EXPORT}`]: () => {
        asked = true;
        return [202, { exportId: '9200', status: 'pending' }];
      },
    });
    renderPanel(`/users/${SARA}`, fake);
    const shown = await card();
    expect(within(shown).getByText('Failed')).toBeTruthy();
    expect(within(shown).getByText('The archive could not be built.')).toBeTruthy();
    const user = userEvent.setup();
    await user.click(within(shown).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(fake.of(`POST ${EXPORT}`)).toHaveLength(1));
    expect(await within(await card()).findByText('Preparing')).toBeTruthy();
  });

  it('reads in Persian', async () => {
    signInAs(chatsExporter);
    renderPanel(`/users/${SARA}`, api(() => state('ready', { messages: true })), { locale: 'fa' });
    const heading = await screen.findByRole('heading', { name: 'خروجی داده‌ها' });
    const shown = heading.closest('section')!;
    expect(within(shown).getByText('آماده')).toBeTruthy();
    expect(within(shown).getByRole('button', { name: 'دریافت' })).toBeTruthy();
  });
});
