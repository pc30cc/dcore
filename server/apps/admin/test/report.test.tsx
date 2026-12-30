import { sharedDeviceDetails } from '@app/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { messages } from '../src/i18n/messages';
import { fakeApi, problem, renderPanel, resetPanel, signInAs } from './panel';
import { hold, moderator, reader, reportDetail, reportSummary } from './moderationFixtures';
import { detail, reasons } from './userFixtures';

beforeEach(() => {
  resetPanel();
  signInAs(moderator);
});

const ID = '301';

function reportApi(extra: Record<string, (call: { body: unknown }) => unknown> = {}, overrides: Parameters<typeof reportDetail>[1] = {}) {
  const reported = reportDetail(ID).reported;
  return fakeApi({
    [`GET /v1/admin/reports/${ID}`]: () => reportDetail(ID, overrides),
    [`POST /v1/admin/reports/${ID}/evidence`]: () => ({
      evidenceAt: '2026-11-25T09:01:00.000Z',
      chat: [
        {
          filingId: ID,
          conversationId: '5001',
          takenAt: '2026-11-25T09:01:00.000Z',
          messages: [
            { id: '1', from: 'reported', kind: 'text', flags: ['risky', 'harsh'], body: 'Answer me now', at: '2026-11-25T08:50:00.000Z', late: false, named: true },
            { id: '2', from: 'reporter', kind: 'text', flags: [], body: 'Please stop', at: '2026-11-25T08:51:00.000Z', late: false, named: false },
            { id: '3', from: 'reported', kind: 'image', flags: [], body: null, at: '2026-11-25T08:52:00.000Z', late: true, named: false },
          ],
          requests: [],
        },
      ],
    }),
    [`POST /v1/admin/reports/${ID}/assign`]: () => reportSummary(ID, { status: 'in_review', assignee: { id: moderator.id, displayName: moderator.displayName } }),
    [`POST /v1/admin/reports/${ID}/resolve`]: () => ({ items: [reportSummary(ID, { status: 'actioned', resolution: 'warning', resolvedAt: '2026-11-25T12:00:00.000Z' })] }),
    [`POST /v1/admin/reports/${ID}/dismiss`]: () => ({ items: [reportSummary(ID, { status: 'dismissed', resolution: 'no_violation' }), reportSummary('302', { status: 'dismissed' })] }),
    [`POST /v1/admin/reports/${ID}/hold-and-file`]: () => ({ filing: { authority: 'police', externalRef: 'CASE-9', filedAt: '2026-11-25T12:00:00.000Z', filedBy: null }, holds: [] }),
    [`GET /v1/admin/users/${reported.id}`]: () => detail({ id: reported.id, name: reported.name, locale: 'en' }),
    'GET /v1/admin/moderation/reasons': () => reasons,
    [`POST /v1/admin/users/${reported.id}/warn`]: () => ({ user: detail({ id: reported.id }), action: { id: '81', kind: 'warning' }, sideEffects: 'done' }),
    ...extra,
  });
}

describe('the report page', () => {
  it('shows the report, its filing and the profile as it was, and no chat until asked', async () => {
    const api = reportApi();
    renderPanel(`/moderation/reports/${ID}`, api);
    expect(await screen.findByRole('heading', { name: 'Harassment' })).toBeTruthy();
    expect(screen.getAllByText('They kept writing after I asked them to stop.').length).toBeGreaterThan(0);
    expect(screen.getByText('Hello there')).toBeTruthy();
    expect(screen.getByText('Opening question').closest('div')!.textContent).toBe('Opening questionCoffee or tea?');
    expect(screen.getByText('2 messages named')).toBeTruthy();
    expect(screen.queryByText('Please stop')).toBeNull();
    expect(api.of(`POST /v1/admin/reports/${ID}/evidence`)).toHaveLength(0);
  });

  it('names the detector of an automatic report, and shows a copied message without a conversation', async () => {
    const api = reportApi(
      { [`POST /v1/admin/reports/${ID}/evidence`]: () => ({ evidenceAt: '2026-11-25T09:01:00.000Z', sample: 'Add me on another app: same link for everyone', chat: [] }) },
      { reason: 'spam', reporter: null, detector: 'copied_messages', filings: [] },
    );
    renderPanel(`/moderation/reports/${ID}`, api);
    expect(await screen.findByText('Automatic: copied messages')).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Show chat' }));
    expect(await screen.findByText('Add me on another app: same link for everyone')).toBeTruthy();
    expect(screen.getByText('The copied message, as last sent')).toBeTruthy();
    expect(screen.queryByText('No chat in this report.')).toBeNull();
    expect(api.of(`POST /v1/admin/reports/${ID}/evidence`)).toHaveLength(1);
  });

  it('shows the latest text of an early-links report under its own caption', async () => {
    const api = reportApi(
      { [`POST /v1/admin/reports/${ID}/evidence`]: () => ({ evidenceAt: '2026-11-25T09:01:00.000Z', sample: 'Write to me: someone@example.org', chat: [] }) },
      { reason: 'scam', reporter: null, detector: 'early_links', filings: [] },
    );
    renderPanel(`/moderation/reports/${ID}`, api);
    expect(await screen.findByText('Automatic: links in new conversations')).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Show chat' }));
    expect(await screen.findByText('Write to me: someone@example.org')).toBeTruthy();
    expect(screen.getByText('The latest message with a link or a contact')).toBeTruthy();
    expect(screen.queryByText('The copied message, as last sent')).toBeNull();
  });

  it('names a shared-device report by its detector', async () => {
    renderPanel(`/moderation/reports/${ID}`, reportApi({}, { reason: 'fake', reporter: null, detector: 'shared_device', filings: [] }));
    expect(await screen.findByText('Automatic: several accounts on one phone')).toBeTruthy();
  });

  const sharedDevice = { reason: 'fake' as const, reporter: null, detector: 'shared_device' as const, filings: [], details: sharedDeviceDetails(3, 30) };

  it('says a shared-device count is a lower bound', async () => {
    renderPanel(`/moderation/reports/${ID}`, reportApi({}, sharedDevice));
    expect(await screen.findByText('At least 3 accounts used this device in the last 30 days.')).toBeTruthy();
    expect(screen.queryByText(sharedDevice.details)).toBeNull();
  });

  it('says a shared-device count is a lower bound in Persian too', async () => {
    renderPanel(`/moderation/reports/${ID}`, reportApi({}, sharedDevice), { locale: 'fa' });
    expect(await screen.findByText('دست\u200cکم ۳ حساب در ۳۰ روز گذشته از این دستگاه استفاده کرده\u200cاند.')).toBeTruthy();
  });

  it('shows the line of an older shared-device report as it was written', async () => {
    const details = 'shared_device: 3 accounts made on one phone in 30 days';
    renderPanel(`/moderation/reports/${ID}`, reportApi({}, { reason: 'fake', reporter: null, detector: 'shared_device', filings: [], details }));
    expect(await screen.findByText(details)).toBeTruthy();
  });

  it('says what "Show chat" does in the chat card while nothing is shown, and drops the line once the chat is', async () => {
    const hint = '“Show chat” opens the reported conversation; the view is recorded in the audit log.';
    renderPanel(`/moderation/reports/${ID}`, reportApi());
    expect(await screen.findByText(hint)).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Show chat' }));
    expect(await screen.findByText('Please stop')).toBeTruthy();
    expect(screen.queryByText(hint)).toBeNull();
  });

  it('names the "Show chat" button in that line by its label, quoted as each language quotes', () => {
    const quoted = { en: (label: string) => `“${label}”`, fa: (label: string) => `«${label}»`, tr: (label: string) => `“${label}”` };
    for (const locale of ['en', 'fa', 'tr'] as const) {
      expect(messages[locale]['report.chatHint'], locale).toContain(quoted[locale](messages[locale]['report.showChat']));
    }
  });

  it('shows the chat on request, through the audited view, each side where it belongs', async () => {
    const api = reportApi();
    renderPanel(`/moderation/reports/${ID}`, api);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Show chat' }));
    expect(await screen.findByText('Please stop')).toBeTruthy();
    expect(api.of(`POST /v1/admin/reports/${ID}/evidence`)).toHaveLength(1);
    const mine = screen.getByText('Answer me now').closest('li');
    const theirs = screen.getByText('Please stop').closest('li');
    expect(mine?.className).toContain('justify-end');
    expect(theirs?.className).toContain('justify-start');
    expect(within(mine!).getByText('Reported')).toBeTruthy();
    expect(within(mine!).getByText('Flagged')).toBeTruthy();
    expect(within(mine!).getByText('Harsh words')).toBeTruthy();
    expect(within(theirs!).queryByText('Harsh words')).toBeNull();
    // The message the filing named is marked; the others are not.
    expect(within(mine!).getByText('Named')).toBeTruthy();
    expect(within(theirs!).queryByText('Named')).toBeNull();
    expect(screen.getByText('Image')).toBeTruthy();
    expect(screen.getByText(/copied late/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show chat' })).toBeNull();
  });

  it('plays a voice message of the evidence on request, through the audited recording, from memory', async () => {
    const voiceChat = {
      evidenceAt: '2026-11-25T09:01:00.000Z',
      chat: [
        {
          filingId: ID,
          conversationId: '5001',
          takenAt: '2026-11-25T09:01:00.000Z',
          messages: [
            { id: '4', from: 'reported', kind: 'voice', flags: [], body: null, voice: { durationMs: 7_420 }, at: '2026-11-25T08:53:00.000Z', late: false, named: true },
            { id: '5', from: 'reported', kind: 'voice', flags: [], body: null, voice: { durationMs: 3_000 }, at: '2026-11-25T08:54:00.000Z', late: false, named: false },
          ],
          requests: [],
        },
      ],
    };
    const created = vi.fn((_blob: Blob) => 'blob:voice');
    const revoked = vi.fn();
    Object.assign(URL, { createObjectURL: created, revokeObjectURL: revoked });
    const api = reportApi({
      [`POST /v1/admin/reports/${ID}/evidence`]: () => voiceChat,
      [`POST /v1/admin/reports/${ID}/evidence/4/recording`]: () => new Response(new Uint8Array([0, 0, 0, 24]), { status: 200, headers: { 'content-type': 'audio/mp4' } }),
      [`POST /v1/admin/reports/${ID}/evidence/5/recording`]: () => problem(404, 'not_found'),
    });
    const user = userEvent.setup();
    const view = renderPanel(`/moderation/reports/${ID}`, api);
    await user.click(await screen.findByRole('button', { name: 'Show chat' }));
    const first = (await screen.findByText('Voice message, 0:07')).closest('li')!;
    expect(api.of(`POST /v1/admin/reports/${ID}/evidence/4/recording`)).toHaveLength(0);
    expect(document.querySelector('audio')).toBeNull();
    await user.click(within(first).getByRole('button', { name: 'Listen' }));
    const player = await within(first).findByLabelText('Recording');
    expect(player.tagName).toBe('AUDIO');
    expect(player.getAttribute('src')).toBe('blob:voice');
    expect(created.mock.calls[0]?.[0]).toBeInstanceOf(Blob);
    expect(api.of(`POST /v1/admin/reports/${ID}/evidence/4/recording`)).toHaveLength(1);
    expect(within(first).queryByRole('button', { name: 'Listen' })).toBeNull();
    // A recording the report no longer keeps: the button stays, nothing plays.
    const second = screen.getByText('Voice message, 0:03').closest('li')!;
    await user.click(within(second).getByRole('button', { name: 'Listen' }));
    await waitFor(() => expect(api.of(`POST /v1/admin/reports/${ID}/evidence/5/recording`)).toHaveLength(1));
    expect(within(second).getByRole('button', { name: 'Listen' })).toBeTruthy();
    expect(within(second).queryByLabelText('Recording')).toBeNull();
    // The bytes go with the page.
    view.unmount();
    expect(revoked).toHaveBeenCalledWith('blob:voice');
  });

  it('shows a photo of the evidence on request, through the audited copy, from memory', async () => {
    const photoChat = {
      evidenceAt: '2026-11-25T09:01:00.000Z',
      chat: [
        {
          filingId: ID,
          conversationId: '5001',
          takenAt: '2026-11-25T09:01:00.000Z',
          messages: [
            { id: '6', from: 'reported', kind: 'image', flags: [], body: null, photo: { width: 800, height: 1600 }, at: '2026-11-25T08:55:00.000Z', late: false, named: true },
            { id: '7', from: 'reported', kind: 'image', flags: [], body: null, photo: { width: 1200, height: 900 }, at: '2026-11-25T08:56:00.000Z', late: false, named: false },
          ],
          requests: [],
        },
      ],
    };
    const created = vi.fn((_blob: Blob) => 'blob:photo');
    const revoked = vi.fn();
    Object.assign(URL, { createObjectURL: created, revokeObjectURL: revoked });
    const api = reportApi({
      [`POST /v1/admin/reports/${ID}/evidence`]: () => photoChat,
      [`POST /v1/admin/reports/${ID}/evidence/6/photo`]: () => new Response(new Uint8Array([82, 73, 70, 70]), { status: 200, headers: { 'content-type': 'image/webp' } }),
      [`POST /v1/admin/reports/${ID}/evidence/7/photo`]: () => problem(404, 'not_found'),
    });
    const user = userEvent.setup();
    const view = renderPanel(`/moderation/reports/${ID}`, api);
    await user.click(await screen.findByRole('button', { name: 'Show chat' }));
    const first = (await screen.findByText('Photo, 800 × 1,600')).closest('li')!;
    // Nothing is fetched, and no picture shown, until asked.
    expect(api.of(`POST /v1/admin/reports/${ID}/evidence/6/photo`)).toHaveLength(0);
    expect(document.querySelector('img[src^="blob:"]')).toBeNull();
    await user.click(within(first).getByRole('button', { name: 'Show photo' }));
    const picture = await within(first).findByRole('img', { name: 'Photo from the conversation' });
    expect(picture.getAttribute('src')).toBe('blob:photo');
    expect(created.mock.calls[0]?.[0]).toBeInstanceOf(Blob);
    expect(api.of(`POST /v1/admin/reports/${ID}/evidence/6/photo`)).toHaveLength(1);
    expect(within(first).queryByRole('button', { name: 'Show photo' })).toBeNull();
    // A photo the report no longer keeps: the button stays, nothing shows.
    const second = screen.getByText('Photo, 1,200 × 900').closest('li')!;
    await user.click(within(second).getByRole('button', { name: 'Show photo' }));
    await waitFor(() => expect(api.of(`POST /v1/admin/reports/${ID}/evidence/7/photo`)).toHaveLength(1));
    expect(within(second).getByRole('button', { name: 'Show photo' })).toBeTruthy();
    expect(within(second).queryByRole('img', { name: 'Photo from the conversation' })).toBeNull();
    // Never as a recording.
    expect(api.of(`POST /v1/admin/reports/${ID}/evidence/6/recording`)).toHaveLength(0);
    // The bytes go with the page.
    view.unmount();
    expect(revoked).toHaveBeenCalledWith('blob:photo');
  });

  it('labels a view-once photo of the evidence, and says so instead of offering one whose file was deleted first', async () => {
    const viewOnceChat = {
      evidenceAt: '2026-11-25T09:01:00.000Z',
      chat: [
        {
          filingId: ID,
          conversationId: '5001',
          takenAt: '2026-11-25T09:01:00.000Z',
          messages: [
            { id: '10', from: 'reported', kind: 'image', flags: ['view_once'], body: null, photo: { width: 800, height: 1600, viewOnce: true }, at: '2026-11-25T08:55:00.000Z', late: false, named: false },
            {
              id: '11',
              from: 'reported',
              kind: 'image',
              flags: ['view_once', 'view_once_opened', 'view_once_cleared'],
              body: null,
              photo: { width: 1200, height: 900, viewOnce: true, cleared: true },
              at: '2026-11-25T08:56:00.000Z',
              late: false,
              named: false,
            },
          ],
          requests: [],
        },
      ],
    };
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:view-once'), revokeObjectURL: vi.fn() });
    const api = reportApi({
      [`POST /v1/admin/reports/${ID}/evidence`]: () => viewOnceChat,
      [`POST /v1/admin/reports/${ID}/evidence/10/photo`]: () => new Response(new Uint8Array([82, 73, 70, 70]), { status: 200, headers: { 'content-type': 'image/webp' } }),
    });
    const user = userEvent.setup();
    renderPanel(`/moderation/reports/${ID}`, api);
    await user.click(await screen.findByRole('button', { name: 'Show chat' }));
    // Kept: labelled once, shown on request through the audited copy.
    const kept = (await screen.findByText('Photo, 800 × 1,600')).closest('li')!;
    expect(within(kept).getAllByText('View once')).toHaveLength(1);
    await user.click(within(kept).getByRole('button', { name: 'Show photo' }));
    expect((await within(kept).findByRole('img', { name: 'Photo from the conversation' })).getAttribute('src')).toBe('blob:view-once');
    // Deleted before the evidence was taken: no button, the reason instead, its opening still named.
    const gone = screen.getByText('Photo, 1,200 × 900').closest('li')!;
    expect(within(gone).getAllByText('View once')).toHaveLength(1);
    expect(within(gone).getByText('Its file had been deleted before the report kept a copy.')).toBeTruthy();
    expect(within(gone).getByText('Opened')).toBeTruthy();
    expect(within(gone).queryByText('File deleted')).toBeNull();
    expect(within(gone).queryByRole('button', { name: 'Show photo' })).toBeNull();
    expect(api.of(`POST /v1/admin/reports/${ID}/evidence/11/photo`)).toHaveLength(0);
  });

  it('shows a GIF of the evidence through the media host, with the id the evidence keeps', async () => {
    const gifChat = {
      evidenceAt: '2026-11-25T09:01:00.000Z',
      chat: [
        {
          filingId: ID,
          conversationId: '5001',
          takenAt: '2026-11-25T09:01:00.000Z',
          messages: [
            {
              id: '8',
              from: 'reported',
              kind: 'gif',
              flags: [],
              body: 'kl:3780239867459457',
              gif: { id: 'kl:3780239867459457', url: 'https://cdn.example.com/gif/kl:3780239867459457/anim', width: 220, height: 124 },
              at: '2026-11-25T08:57:00.000Z',
              late: false,
              named: true,
            },
            { id: '9', from: 'reporter', kind: 'gif', flags: [], body: 'gp:abc', gif: { id: 'gp:abc' }, at: '2026-11-25T08:58:00.000Z', late: false, named: false },
          ],
          requests: [],
        },
      ],
    };
    const api = reportApi({ [`POST /v1/admin/reports/${ID}/evidence`]: () => gifChat });
    const user = userEvent.setup();
    renderPanel(`/moderation/reports/${ID}`, api);
    await user.click(await screen.findByRole('button', { name: 'Show chat' }));
    const picture = await screen.findByRole('img', { name: 'GIF from the conversation' });
    expect(picture.getAttribute('src')).toBe('https://cdn.example.com/gif/kl:3780239867459457/anim');
    expect(picture.getAttribute('width')).toBe('220');
    expect(picture.getAttribute('referrerpolicy')).toBe('no-referrer');
    const first = picture.closest('li')!;
    expect(within(first).getByText('kl:3780239867459457')).toBeTruthy();
    expect(within(first).getByText('GIF')).toBeTruthy();
    // Without a media host: the id alone.
    const second = screen.getByText('gp:abc').closest('li')!;
    expect(within(second).queryByRole('img')).toBeNull();
    expect(screen.getAllByRole('img', { name: 'GIF from the conversation' })).toHaveLength(1);
  });

  it('hides the chat button from a role without reports.view_chat, and the writes from a reader', async () => {
    signInAs(reader);
    renderPanel(`/moderation/reports/${ID}`, reportApi());
    await screen.findByRole('heading', { name: 'Harassment' });
    expect(screen.queryByRole('button', { name: 'Show chat' })).toBeNull();
    expect(screen.getByText('Your role cannot view chats.')).toBeTruthy();
    for (const name of ['Assign to me', 'Close with action', 'Close without action', 'Hold and report', 'Warn']) expect(screen.queryByRole('button', { name })).toBeNull();
  });

  it('assigns the report to the admin, as they saw it, and reads it again for its history', async () => {
    const me = { id: moderator.id, displayName: moderator.displayName };
    let assigned = false;
    const api = reportApi({
      [`GET /v1/admin/reports/${ID}`]: () =>
        assigned
          ? reportDetail(ID, { status: 'in_review', assignee: me, history: [{ id: '91', at: '2026-11-25T12:00:00.000Z', admin: me, action: 'report.assign' }] })
          : reportDetail(ID),
      [`POST /v1/admin/reports/${ID}/assign`]: () => {
        assigned = true;
        return reportSummary(ID, { status: 'in_review', assignee: me });
      },
    });
    renderPanel(`/moderation/reports/${ID}`, api);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Assign to me' }));
    await waitFor(() => expect(api.of(`POST /v1/admin/reports/${ID}/assign`)).toHaveLength(1));
    expect(api.of(`POST /v1/admin/reports/${ID}/assign`)[0]?.body).toEqual({ to: moderator.id, from: null });
    expect(await screen.findByRole('button', { name: 'Unassign' })).toBeTruthy();
    // The write's own line shows up without a reload.
    expect(await screen.findByText('Assignment changed')).toBeTruthy();
    expect(api.of(`GET /v1/admin/reports/${ID}`).length).toBeGreaterThan(1);
  });

  it('lists its history by name, consecutive chat views of one admin as one line, an unknown action as its code', async () => {
    const mina = { id: '3', displayName: 'Mina' };
    const omid = { id: '4', displayName: 'Omid' };
    const at = '2026-11-25T12:00:00.000Z';
    const history = [
      { id: '96', at, admin: mina, action: 'report.resolve' },
      { id: '95', at, admin: mina, action: 'report.view_chat' },
      { id: '94', at, admin: mina, action: 'report.view_chat' },
      { id: '93', at, admin: mina, action: 'report.view_chat' },
      { id: '92', at, admin: omid, action: 'report.view_chat' },
      { id: '91', at, admin: null, action: 'report.future_thing' },
    ];
    renderPanel(`/moderation/reports/${ID}`, reportApi({}, { history }));
    const card = (await screen.findByRole('heading', { name: 'History' })).closest('section')!;
    const lines = within(card).getAllByRole('listitem').map((li) => li.textContent);
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain('Closed with action');
    expect(lines[1]).toContain('Chat viewed ×3');
    expect(lines[1]).toContain('Mina');
    expect(lines[2]).toContain('Chat viewed');
    expect(lines[2]).not.toContain('×');
    expect(within(card).getByText('report.future_thing').tagName).toBe('BDI');
  });

  it('shows its own id and its conversation’s, each copied with a click, and places a hold started from the report', async () => {
    const api = reportApi({ 'POST /v1/admin/holds': () => [201, hold('73', { reportId: ID })] });
    const user = userEvent.setup();
    renderPanel(`/moderation/reports/${ID}`, api);
    expect(await screen.findByRole('button', { name: `Copy ID ${ID}` })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy ID 5001' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'New hold' }));
    const dialog = await screen.findByRole('dialog', { name: 'New hold' });
    const reported = reportDetail(ID).reported;
    expect(within(dialog).getByLabelText<HTMLInputElement>('Person ID').value).toBe(reported.id);
    expect(within(dialog).getByLabelText<HTMLInputElement>('Conversation ID').value).toBe('5001');
    expect(within(dialog).getByLabelText<HTMLInputElement>(/Report ID/).value).toBe(ID);
    expect(within(dialog).getByLabelText<HTMLSelectElement>('Kind').value).toBe('authority');
    await user.click(within(dialog).getByRole('button', { name: 'Place hold' }));
    await waitFor(() => expect(api.of('POST /v1/admin/holds')).toHaveLength(1));
    expect(api.of('POST /v1/admin/holds')[0]?.body).toEqual({ kind: 'authority', user: reported.id, conversationId: '5001', reportId: ID });
  });

  it('keeps Hold and report a secondary action unless the report is about child safety or a threat', async () => {
    renderPanel(`/moderation/reports/${ID}`, reportApi());
    const plain = await screen.findByRole('button', { name: 'Hold and report' });
    expect(plain.className).not.toContain('bg-destructive');
    expect(plain.className).toContain('text-destructive');
  });

  it('makes Hold and report the strong action on a threat', async () => {
    renderPanel(`/moderation/reports/${ID}`, reportApi({}, { reason: 'threat' }));
    expect((await screen.findByRole('button', { name: 'Hold and report' })).className).toContain('bg-destructive');
    // Then it is the one loud action: Close with action stays a plain button, without the gradient.
    expect(screen.getByRole('button', { name: 'Close with action' }).className).not.toContain('bg-brand-gradient');
  });

  it('shows the whole name of the people in it, and the same hold colours as the holds page', async () => {
    const long = 'عبدالرضا میرزاحسینی اصفهانی‌نژاد فرد';
    renderPanel(`/moderation/reports/${ID}`, reportApi({}, { reported: { id: reportDetail(ID).reported.id, name: long, status: 'active' }, holds: [hold('70')] }));
    const card = (await screen.findByRole('heading', { name: 'Reported' })).closest('section')!;
    const name = within(card).getByText(long);
    expect(name.className).not.toContain('truncate');
    expect(within(screen.getByRole('heading', { name: 'Holds and filing' }).closest('section')!).getByText('Authority request').className).toContain('bg-secondary');
  });

  it('says someone else took it', async () => {
    const api = reportApi({ [`POST /v1/admin/reports/${ID}/assign`]: () => problem(409, 'conflict', { detail: 'Someone else took it.', reason: 'taken' }) });
    renderPanel(`/moderation/reports/${ID}`, api);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Assign to me' }));
    expect(await screen.findByText('Someone else took it.')).toBeTruthy();
  });

  it('closes without action: nothing sent before confirming, then the exact body', async () => {
    const api = reportApi();
    const user = userEvent.setup();
    renderPanel(`/moderation/reports/${ID}`, api);
    await user.click(await screen.findByRole('button', { name: 'Close without action' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Close without action' }));
    expect(await within(dialog).findByText('Required.')).toBeTruthy();
    expect(api.of(`POST /v1/admin/reports/${ID}/dismiss`)).toHaveLength(0);
    await user.selectOptions(within(dialog).getByLabelText('Resolution'), 'no_violation');
    await user.type(within(dialog).getByLabelText(/Internal note/), 'Looked at the chat');
    await user.click(within(dialog).getByRole('checkbox', { name: 'Also close this person’s other open reports for the same reason' }));
    await user.click(within(dialog).getByRole('button', { name: 'Close without action' }));
    await waitFor(() => expect(api.of(`POST /v1/admin/reports/${ID}/dismiss`)).toHaveLength(1));
    expect(api.of(`POST /v1/admin/reports/${ID}/dismiss`)[0]?.body).toEqual({ resolution: 'no_violation', note: 'Looked at the chat', sameTarget: true });
    expect(await screen.findByText('2 reports closed.')).toBeTruthy();
  });

  it('warns the reported person from the report, then offers to close it with the matching resolution', async () => {
    const api = reportApi();
    const user = userEvent.setup();
    renderPanel(`/moderation/reports/${ID}`, api);
    await user.click(await screen.findByRole('button', { name: 'Warn' }));
    const warn = await screen.findByRole('dialog');
    await user.selectOptions(within(warn).getByLabelText('Reason'), 'spam');
    await user.click(within(warn).getByRole('button', { name: 'Warn' }));
    const reported = reportDetail(ID).reported;
    await waitFor(() => expect(api.of(`POST /v1/admin/users/${reported.id}/warn`)).toHaveLength(1));
    expect(api.of(`POST /v1/admin/users/${reported.id}/warn`)[0]?.body).toMatchObject({ reason: 'spam', reportId: ID });
    const close = await screen.findByRole('dialog', { name: 'Close with action' });
    expect(within(close).getByLabelText<HTMLSelectElement>('Resolution').value).toBe('warning');
    await user.click(within(close).getByRole('button', { name: 'Close with action' }));
    await waitFor(() => expect(api.of(`POST /v1/admin/reports/${ID}/resolve`)[0]?.body).toEqual({ resolution: 'warning' }));
  });

  it('holds and reports a child-safety report, with whom to contact', async () => {
    const api = reportApi({}, { reason: 'child_safety', childSafetyContact: { name: 'Safety Desk', email: 'safety@example.com' } });
    const user = userEvent.setup();
    renderPanel(`/moderation/reports/${ID}`, api);
    await user.click(await screen.findByRole('button', { name: 'Hold and report' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Safety Desk')).toBeTruthy();
    expect(within(dialog).getByText('safety@example.com')).toBeTruthy();
    expect(within(dialog).getByLabelText<HTMLSelectElement>('Authority').value).toBe('ncmec');
    await user.type(within(dialog).getByLabelText(/Case number/), 'CT-1234');
    await user.click(within(dialog).getByRole('button', { name: 'Hold and report' }));
    await waitFor(() => expect(api.of(`POST /v1/admin/reports/${ID}/hold-and-file`)[0]?.body).toEqual({ authority: 'ncmec', externalRef: 'CT-1234' }));
    expect(await screen.findByText('Held and reported.')).toBeTruthy();
  });

  it('veils the photos of a child-safety report until the admin chooses to look', async () => {
    const filing = { ...reportDetail(ID).filings[0]!, photo: { id: '72', status: 'approved' as const, url: 'https://cdn.test/72-640.jpg' } };
    const user = userEvent.setup();
    renderPanel(`/moderation/reports/${ID}`, reportApi({}, { reason: 'child_safety', filings: [filing] }));
    const show = await screen.findByRole('button', { name: 'Show photo' });
    const img = show.parentElement!.querySelector('img')!;
    expect(img.className).toContain('blur');
    await user.click(show);
    expect(img.className).not.toContain('blur');
  });

  it('aligns the person’s words with their labels whatever their script, and the case number in its own direction', async () => {
    renderPanel(
      `/moderation/reports/${ID}`,
      reportApi({}, { filing: { authority: 'police', externalRef: 'پرونده ۱۴۰۵/۸۷۲۳۱-ب', filedAt: '2026-11-25T12:00:00.000Z', filedBy: null }, filed: true }),
    );
    const about = await screen.findByText('Hello there');
    expect(about.className).toContain('bidi-plain');
    expect(about.getAttribute('dir')).toBeNull();
    const ref = screen.getByText('پرونده ۱۴۰۵/۸۷۲۳۱-ب');
    expect(ref.tagName).toBe('BDI');
    expect(ref.getAttribute('dir')).toBe('auto');
  });

  it('shows no loading title next to an error', async () => {
    renderPanel(`/moderation/reports/${ID}`, fakeApi({ [`GET /v1/admin/reports/${ID}`]: () => problem(500, 'internal') }));
    expect(await screen.findByRole('heading', { name: 'Report' })).toBeTruthy();
    await act(async () => undefined);
    expect(document.querySelector('h1 [data-slot="skeleton"], h1 .animate-pulse')).toBeNull();
  });

  it('has no chat card for a report about a photo', async () => {
    renderPanel(`/moderation/reports/${ID}`, reportApi({}, { context: 'photo', conversationId: null, filings: [] }));
    await screen.findByRole('heading', { name: 'Harassment' });
    expect(screen.queryByRole('button', { name: 'Show chat' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Chat' })).toBeNull();
  });

  it('says there is no such report', async () => {
    renderPanel('/moderation/reports/404', fakeApi({ 'GET /v1/admin/reports/404': () => problem(404, 'not_found') }));
    expect(await screen.findByRole('heading', { name: 'No such report' })).toBeTruthy();
    // The page's own way back (the sidebar has a Reports link too).
    expect(within(screen.getByRole('main')).getByRole('link', { name: 'Reports' })).toBeTruthy();
  });

  it('takes the penalty before a report reads closed with it, and goes back to the list it came from', async () => {
    const reported = reportDetail(ID).reported;
    const api = reportApi({ [`POST /v1/admin/users/${reported.id}/ban`]: () => ({ user: detail({ id: reported.id }), action: { id: '82', kind: 'ban' }, sideEffects: 'done' }) });
    const user = userEvent.setup();
    const { router } = renderPanel('/moderation/reports?view=mine', api);
    await router.navigate(`/moderation/reports/${ID}`, { state: { from: '?view=mine' } });
    // The back link keeps the view the report was opened from.
    await screen.findByRole('button', { name: 'Close with action' });
    expect(screen.getAllByRole('link', { name: 'Reports' }).map((link) => link.getAttribute('href'))).toContain('/moderation/reports?view=mine');
    await user.click(await screen.findByRole('button', { name: 'Close with action' }));
    const close = await screen.findByRole('dialog');
    await user.selectOptions(within(close).getByLabelText('Resolution'), 'ban');
    // Choosing "Ban" hands over to the ban itself: nothing is closed yet.
    await user.click(within(close).getByRole('button', { name: 'Continue' }));
    const ban = await screen.findByRole('dialog', { name: /^Ban / });
    expect(api.of(`POST /v1/admin/reports/${ID}/resolve`)).toHaveLength(0);
    // The report's own reason starts the person's message.
    expect(within(ban).getByLabelText<HTMLSelectElement>('Reason').value).toBe('harassment');
    await user.click(within(ban).getByRole('button', { name: 'Ban' }));
    await waitFor(() => expect(api.of(`POST /v1/admin/users/${reported.id}/ban`)).toHaveLength(1));
    expect(api.of(`POST /v1/admin/users/${reported.id}/ban`)[0]?.body).toMatchObject({ reason: 'harassment', reportId: ID });
    const again = await screen.findByRole('dialog', { name: 'Close with action' });
    expect(within(again).getByLabelText<HTMLSelectElement>('Resolution').value).toBe('ban');
    await user.click(within(again).getByRole('button', { name: 'Close with action' }));
    await waitFor(() => expect(api.of(`POST /v1/admin/reports/${ID}/resolve`)[0]?.body).toEqual({ resolution: 'ban' }));
    await waitFor(() => expect(`${router.state.location.pathname}${router.state.location.search}`).toBe('/moderation/reports?view=mine'));
  });
});

describe('the report page’s look', () => {
  it('ends the top bar’s trail with the report, and makes Close with action the one gradient action', async () => {
    renderPanel(`/moderation/reports/${ID}`, reportApi());
    await screen.findByRole('button', { name: 'Close with action' });
    const trail = screen.getByRole('navigation', { name: 'Where you are' });
    expect(trail.textContent).toContain('Reports');
    expect(trail.textContent).toContain('Report');
    const gradients = [...document.querySelectorAll('main .bg-brand-gradient')];
    expect(gradients).toHaveLength(1);
    expect(gradients[0]!.textContent).toBe('Close with action');
  });

  it('says the reporter was told the outcome, in the history, as a line of its own', async () => {
    const at = '2026-11-25T12:00:00.000Z';
    const history = [{ id: '96', at, admin: { id: '3', displayName: 'Mina' }, action: 'report.dismiss' }];
    renderPanel(`/moderation/reports/${ID}`, reportApi({}, { status: 'dismissed', resolution: 'no_violation', resolvedAt: at, history, reporterNotified: true }));
    const card = (await screen.findByRole('heading', { name: 'History' })).closest('section')!;
    expect(within(card).getByText('Reporter told')).toBeTruthy();
    // Outside the timeline: the timeline keeps its one line.
    expect(within(card).getAllByRole('listitem')).toHaveLength(1);
  });

  it('says nothing of it while the reporter was not told', async () => {
    const at = '2026-11-25T12:00:00.000Z';
    const history = [{ id: '96', at, admin: { id: '3', displayName: 'Mina' }, action: 'report.dismiss' }];
    renderPanel(`/moderation/reports/${ID}`, reportApi({}, { status: 'duplicate', resolution: 'duplicate', resolvedAt: at, history, reporterNotified: false }));
    expect(await screen.findByRole('heading', { name: 'History' })).toBeTruthy();
    expect(screen.queryByText('Reporter told')).toBeNull();
  });

  it('shows the line even before any history row reads back', async () => {
    renderPanel(`/moderation/reports/${ID}`, reportApi({}, { status: 'actioned', resolution: 'warning', resolvedAt: '2026-11-25T12:00:00.000Z', history: [], reporterNotified: true }));
    const card = (await screen.findByRole('heading', { name: 'History' })).closest('section')!;
    expect(within(card).getByText('Reporter told')).toBeTruthy();
    expect(within(card).queryAllByRole('listitem')).toHaveLength(0);
  });

  it('words the line in each language', () => {
    expect(messages.en['report.reporterTold']).toBe('Reporter told');
    expect(messages.fa['report.reporterTold']).toBe('به گزارش\u200cدهنده خبر داده شد');
    expect(messages.tr['report.reporterTold']).toBe('Bildirene haber verildi');
  });

  it('draws the history as a timeline, the newest line marked', async () => {
    const at = '2026-11-25T12:00:00.000Z';
    const history = [
      { id: '96', at, admin: { id: '3', displayName: 'Mina' }, action: 'report.resolve' },
      { id: '95', at, admin: null, action: 'report.assign' },
    ];
    renderPanel(`/moderation/reports/${ID}`, reportApi({}, { history }));
    const card = (await screen.findByRole('heading', { name: 'History' })).closest('section')!;
    const items = within(card).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    const dots = items.map((li) => li.querySelector('span[aria-hidden="true"]')!.className);
    expect(dots[0]).toContain('bg-primary');
    expect(dots[1]).not.toContain('bg-primary');
  });
});
