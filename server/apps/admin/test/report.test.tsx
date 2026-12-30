import { sharedDeviceDetails, type AdminReportDetail } from '@app/shared';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messages } from '../src/i18n/messages';
import { sendDecisions } from '../src/lib/decisions';
import { lookAway, pressAt, settle, stubLooking } from './looking';
import { hold, MOD, moderator, page, reader, reportDetail, reportSummary } from './moderationFixtures';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs } from './panel';
import { action, reasons } from './userFixtures';

/**
 * `/moderation/reports/:id`: a complaint as a story. Its sentence, where
 * somebody may be in danger the numbers to call and one press that keeps
 * everything, who complains about whom, the proof as it looked, what was
 * decided before, then the answers, each with what happens to both. An
 * answer waits its ten seconds over the list, and is sent as it was pressed.
 */

beforeEach(() => {
  resetPanel();
  signInAs(moderator);
});
afterEach(() => vi.unstubAllGlobals());

const ID = '301';
const AT = '2026-11-25T12:00:00.000Z';
const DAY = 86_400_000;
type Handlers = Record<string, (call: { body: unknown; query: Record<string, string> }) => unknown>;

function reportApi(extra: Handlers = {}, overrides: Partial<AdminReportDetail> = {}) {
  const closed = (status: 'actioned' | 'dismissed') => () => ({ items: [reportSummary(ID, { status, resolvedAt: AT })] });
  return fakeApi({
    'GET /v1/admin/reports': () => page([reportSummary(ID), reportSummary('309', { reported: { id: 'p9', name: 'Somebody Else', status: 'active' } })]),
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
    [`POST /v1/admin/reports/${ID}/resolve`]: closed('actioned'),
    [`POST /v1/admin/reports/${ID}/dismiss`]: closed('dismissed'),
    [`POST /v1/admin/reports/${ID}/penalty`]: () => ({ items: [reportSummary(ID, { status: 'actioned', resolvedAt: AT })], action: action('81', { kind: 'warning' }), sideEffects: 'done' }),
    [`POST /v1/admin/reports/${ID}/hold-and-file`]: () => ({ filing: { authority: 'police', externalRef: 'CASE-9', filedAt: AT, filedBy: null }, holds: [] }),
    'GET /v1/admin/moderation/reasons': () => reasons,
    ...extra,
  });
}

const SENTENCE = 'Reporter Two says Reported One harassed them';
const leave = () => act(() => sendDecisions());
const posts = (api: ReturnType<typeof fakeApi>) => api.calls.filter((call) => call.method === 'POST').map((call) => [call.path.replace(`/v1/admin/reports/${ID}/`, ''), call.body]);
const notices = () => screen.getAllByRole('status').map((note) => note.textContent).join('\n');
const decision = async () => within(await screen.findByRole('region', { name: 'Your decision' }));
/** A sentence with a name in it stands in several pieces: found by the whole of it. */
const whole = (text: string) => (_: string, element: Element | null) => element?.textContent === text && ![...element.children].some((child) => child.textContent === text);
/** The page once more, as if it was opened for the first time. */
const again = (as = moderator) => {
  cleanup();
  resetPanel();
  signInAs(as);
};
/** An answer's row, by what it is called. */
const answer = async (name: string) => (await decision()).getByRole('button', { name: new RegExp(`^${name}`) });
const open = async (overrides: Partial<AdminReportDetail> = {}, extra: Handlers = {}) => {
  const api = reportApi(extra, overrides);
  const view = renderPanel(`/moderation/reports/${ID}`, api);
  await screen.findByRole('region', { name: 'What was said' });
  return { api, user: userEvent.setup(), ...view };
};

describe('a complaint: the story', () => {
  it('begins with its sentence, says who complains about whom and in what words, and shows the profile as it was', async () => {
    const { api } = await open();
    expect(screen.getByRole('heading', { level: 1, name: SENTENCE })).toBeTruthy();
    const told = within(screen.getByRole('region', { name: 'What was said' }));
    expect(told.getByText('Reporter Two').closest('div')!.parentElement!.textContent).toContain('Complains');
    expect(told.getByText('Reported One').closest('div')!.parentElement!.textContent).toContain('Complained about');
    // Filed twice with the same words: said once.
    expect(told.getAllByText('They kept writing after I asked them to stop.')).toHaveLength(1);
    expect(screen.getByText('Hello there')).toBeTruthy();
    expect(screen.getByText('Opening question').closest('div')!.textContent).toBe('Opening questionCoffee or tea?');
    // The chat only says what is in it: nothing of it was asked for.
    expect(screen.getByText('They pointed at 2 messages.')).toBeTruthy();
    expect(screen.queryByText('Please stop')).toBeNull();
    expect(posts(api)).toEqual([]);
  });

  it('says so when they wrote nothing', async () => {
    await open({ details: null, filings: [] });
    expect(screen.getByText(/^They wrote nothing, they only chose the reason\./)).toBeTruthy();
  });

  it('says what the app noticed by itself and what it counted, and shows a copied message without a conversation', async () => {
    const { api, user } = await open(
      { reason: 'spam', reporter: null, detector: 'copied_messages', filings: [], conversationId: null, context: 'chat', details: 'copied_messages: the same text in 23 conversations in 24 hours' },
      { [`POST /v1/admin/reports/${ID}/evidence`]: () => ({ evidenceAt: '2026-11-25T09:01:00.000Z', sample: 'Add me on another app: same link for everyone', chat: [] }) },
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Reported One sent the same message to many people' })).toBeTruthy();
    const told = within(screen.getByRole('region', { name: 'What was said' }));
    expect(told.getByText('The app')).toBeTruthy();
    expect(told.getByText('In one day they sent the same text in 23 conversations.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Show chat' }));
    expect(await screen.findByText('Add me on another app: same link for everyone')).toBeTruthy();
    expect(screen.getByText('The copied message, as last sent')).toBeTruthy();
    expect(screen.queryByText('There is no chat in this report.')).toBeNull();
    expect(api.of(`POST /v1/admin/reports/${ID}/evidence`)).toHaveLength(1);
  });

  it('shows the latest text of an early-links complaint under its own caption', async () => {
    const { user } = await open(
      { reason: 'scam', reporter: null, detector: 'early_links', filings: [], details: 'early_links: links or contacts in 6 new conversations in 24 hours' },
      { [`POST /v1/admin/reports/${ID}/evidence`]: () => ({ evidenceAt: '2026-11-25T09:01:00.000Z', sample: 'Write to me: someone@example.org', chat: [] }) },
    );
    expect(screen.getByText('In one day they sent links or contacts in 6 new conversations.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Show chat' }));
    expect(await screen.findByText('Write to me: someone@example.org')).toBeTruthy();
    expect(screen.getByText('The latest message with a link or a contact')).toBeTruthy();
    expect(screen.queryByText('The copied message, as last sent')).toBeNull();
  });

  const sharedDevice = { reason: 'fake' as const, context: 'profile' as const, conversationId: null, reporter: null, detector: 'shared_device' as const, filings: [], details: sharedDeviceDetails(3, 30) };

  it('says a shared-device count is a lower bound, in the panel’s language', async () => {
    renderPanel(`/moderation/reports/${ID}`, reportApi({}, sharedDevice));
    expect(await screen.findByText('At least 3 accounts used this phone in the last 30 days.')).toBeTruthy();
    expect(screen.queryByText(sharedDevice.details)).toBeNull();
  });

  it('says it in Persian too', async () => {
    renderPanel(`/moderation/reports/${ID}`, reportApi({}, sharedDevice), { locale: 'fa' });
    expect(await screen.findByText('دست‌کم ۳ حساب در ۳۰ روز گذشته از این گوشی استفاده کرده‌اند.')).toBeTruthy();
  });

  it('shows a line it does not know as it was written', async () => {
    const details = 'shared_device: 3 accounts made on one phone in 30 days';
    renderPanel(`/moderation/reports/${ID}`, reportApi({}, { ...sharedDevice, details }));
    expect(await screen.findByText(details)).toBeTruthy();
  });

  it('shows what was decided about them before, and their other complaints that wait', async () => {
    await open({
      record: [action('61', { kind: 'warning', reason: 'spam', reasonText: 'Please be kind.' })],
      otherOpen: [reportSummary('303', { reason: 'spam' })],
    });
    const before = within(screen.getByRole('region', { name: 'Before this' }));
    expect(before.getByText('Please be kind.')).toBeTruthy();
    expect(before.getByRole('link', { name: /Reporter Two says Reported One sends advertising/ }).getAttribute('href')).toBe('/moderation/reports/303');
  });

  it('says that nothing was decided before, and leaves it out for a role that may not know', async () => {
    await open({ record: [] });
    expect(within(screen.getByRole('region', { name: 'Before this' })).getByText('Nothing was decided about Reported One until today.')).toBeTruthy();
    // Of a closed one its own decision is told beside it.
    again();
    await open({ record: [], status: 'actioned', resolution: 'suspension', resolvedAt: '2026-11-25T12:00:00.000Z' });
    expect(within(screen.getByRole('region', { name: 'Before this' })).getByText('Nothing else was ever decided about Reported One.')).toBeTruthy();
    again();
    await open();
    expect(screen.queryByRole('region', { name: 'Before this' })).toBeNull();
  });

  it('has no chat for a complaint about a photo, and shows that photo', async () => {
    const filing = { ...reportDetail(ID).filings[0]!, context: 'photo' as const, messages: 0, photo: { id: '72', status: 'rejected' as const, url: 'https://cdn.test/72-640.jpg' } };
    delete (filing as { conversationId?: string }).conversationId;
    await open({ context: 'photo', conversationId: null, filings: [filing] });
    expect(screen.queryByRole('button', { name: 'Show chat' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Their chat' })).toBeNull();
    const photo = within(screen.getByRole('region', { name: 'The photo it is about' }));
    expect(photo.getByAltText('The photo it is about').getAttribute('src')).toBe('https://cdn.test/72-640.jpg');
    expect(photo.getByText('Rejected')).toBeTruthy();
  });

  it('leaves the words of the people in their own direction, and the case number too', async () => {
    await open({ filing: { authority: 'police', externalRef: 'پرونده ۱۴۰۵/۸۷۲۳۱-ب', filedAt: AT, filedBy: null }, filed: true });
    expect(screen.getByText('Hello there').getAttribute('dir')).toBe('auto');
    expect(within(screen.getByRole('region', { name: 'What was said' })).getByText('They kept writing after I asked them to stop.').getAttribute('dir')).toBe('auto');
    expect(screen.getByText('پرونده ۱۴۰۵/۸۷۲۳۱-ب').tagName).toBe('BDI');
    expect(within(screen.getByRole('region', { name: 'Kept for the law' })).getByText(/Police was told on/)).toBeTruthy();
  });

  it('shows no loading title next to an error', async () => {
    renderPanel(`/moderation/reports/${ID}`, fakeApi({ [`GET /v1/admin/reports/${ID}`]: () => problem(500, 'internal') }));
    expect(await screen.findByRole('heading', { name: 'Report' })).toBeTruthy();
    await act(async () => undefined);
    expect(document.querySelector('h1 [data-slot="skeleton"], h1 .animate-pulse')).toBeNull();
  });

  it('says there is no such complaint, with the way back', async () => {
    renderPanel('/moderation/reports/404', fakeApi({ 'GET /v1/admin/reports/404': () => problem(404, 'not_found') }));
    expect(await screen.findByRole('heading', { name: 'No such report' })).toBeTruthy();
    // The page's own way back (the menu has a Reports link too).
    expect(within(screen.getByRole('main')).getByRole('link', { name: 'Reports' })).toBeTruthy();
  });

  it('ends the top bar’s trail with the complaint', async () => {
    await open();
    const trail = screen.getByRole('navigation', { name: 'Where you are' });
    expect(trail.textContent).toContain('Reports');
    expect(trail.textContent).toMatch(/Report$/);
  });
});

describe('a complaint: the chat', () => {
  it('says what "Show chat" does while nothing is shown, and drops the line once the chat is', async () => {
    const hint = /“Show chat” opens the messages of these two; the view is recorded in the audit log\.$/;
    const { user } = await open();
    expect(screen.getByText(hint)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Show chat' }));
    expect(await screen.findByText('Please stop')).toBeTruthy();
    expect(screen.queryByText(hint)).toBeNull();
  });

  it('names the "Show chat" button in that line by its label, quoted as each language quotes', () => {
    const quoted = { en: (label: string) => `“${label}”`, fa: (label: string) => `«${label}»`, tr: (label: string) => `“${label}”` };
    for (const locale of ['en', 'fa', 'tr'] as const) {
      expect(messages[locale]['report.chatHint'], locale).toContain(quoted[locale](messages[locale]['report.showChat']));
    }
  });

  it('shows it on request, through the audited view, as whoever complains saw it', async () => {
    const { api, user } = await open();
    await user.click(screen.getByRole('button', { name: 'Show chat' }));
    expect(await screen.findByText('Please stop')).toBeTruthy();
    expect(api.of(`POST /v1/admin/reports/${ID}/evidence`)).toHaveLength(1);
    const theirs = screen.getByText('Answer me now').closest('li')!;
    const own = screen.getByText('Please stop').closest('li')!;
    // Their own messages on their own side, the other's across, each under a name.
    expect(own.className).toContain('justify-end');
    expect(theirs.className).toContain('justify-start');
    expect(within(own).getByText('Reporter Two')).toBeTruthy();
    expect(within(theirs).getByText('Reported One')).toBeTruthy();
    expect(within(theirs).getByText('Flagged')).toBeTruthy();
    expect(within(theirs).getByText('Harsh words')).toBeTruthy();
    expect(within(own).queryByText('Harsh words')).toBeNull();
    // The message they pointed at is marked; the others are not.
    expect(within(theirs).getByText('Named in the report')).toBeTruthy();
    expect(within(own).queryByText('Named in the report')).toBeNull();
    expect(screen.getByText('Image')).toBeTruthy();
    expect(screen.getByText(/copied late/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show chat' })).toBeNull();
  });

  it('begins a long chat a little before the messages it is about, the earlier ones a press away', async () => {
    const lines = Array.from({ length: 30 }, (_, i) => ({ id: `${i + 1}`, from: i % 2 ? 'reporter' : 'reported', kind: 'text', flags: [], body: `Line ${i + 1}`, at: '2026-11-25T08:50:00.000Z', late: false, named: i === 24 }));
    const { user } = await open({}, { [`POST /v1/admin/reports/${ID}/evidence`]: () => ({ evidenceAt: AT, chat: [{ filingId: ID, conversationId: '5001', takenAt: AT, messages: lines, requests: [] }] }) });
    await user.click(screen.getByRole('button', { name: 'Show chat' }));
    expect(await screen.findByText('Line 25')).toBeTruthy();
    expect(screen.getByText('Line 19')).toBeTruthy();
    expect(screen.queryByText('Line 18')).toBeNull();
    await user.click(screen.getByRole('button', { name: '18 earlier messages' }));
    expect(screen.getByText('Line 1')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /earlier messages/ })).toBeNull();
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

  it('keeps the chat from a role without reports.view_chat', async () => {
    signInAs(reader);
    await open();
    expect(screen.queryByRole('button', { name: 'Show chat' })).toBeNull();
    expect(screen.getByText(/Your role cannot view chats\.$/)).toBeTruthy();
  });
});

describe('a complaint: where somebody may be in danger', () => {
  const danger: Partial<AdminReportDetail> = { reason: 'threat', emergency: { country: 'IR', numbers: [{ kind: 'police', number: '110' }, { kind: 'ambulance', number: '115' }] } };

  it('says whom to call before anything else, each number a call', async () => {
    await open(danger);
    const card = screen.getByRole('region', { name: 'Somebody may be in danger right now' });
    expect(within(card).getByRole('link', { name: /Police\s*110/ }).getAttribute('href')).toBe('tel:110');
    expect(within(card).getByRole('link', { name: /Ambulance\s*115/ }).getAttribute('href')).toBe('tel:115');
    expect(card.textContent).toContain('Iran');
    // Before the story, and before the answers.
    expect(card.compareDocumentPosition(screen.getByRole('region', { name: 'What was said' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(card.compareDocumentPosition(screen.getByRole('region', { name: 'Your decision' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('writes the numbers in the panel’s digits, and calls the same number', async () => {
    renderPanel(`/moderation/reports/${ID}`, reportApi({}, danger), { locale: 'fa' });
    const police = await screen.findByRole('link', { name: /پلیس/ });
    expect(police.textContent).toContain('۱۱۰');
    expect(police.getAttribute('href')).toBe('tel:110');
  });

  it('names the country of the numbers only where it is another than the reader takes for granted', async () => {
    const card = () => screen.findByRole('region', { name: 'شاید کسی همین حالا در خطر باشد' });
    renderPanel(`/moderation/reports/${ID}`, reportApi({}, danger), { locale: 'fa' });
    expect((await card()).textContent).not.toContain('ایران');
    again();
    renderPanel(`/moderation/reports/${ID}`, reportApi({}, { ...danger, emergency: { country: 'TR', numbers: [{ kind: 'emergency', number: '112' }] } }), { locale: 'fa' });
    expect((await card()).textContent).toContain('این‌ها شماره‌های ترکیه است.');
  });

  it('keeps everything with one press, and says since when it is kept', async () => {
    const { api, user } = await open(danger, { 'POST /v1/admin/holds': () => [201, hold('73', { kind: 'threat', reportId: ID })] });
    await user.click(screen.getByRole('button', { name: 'Keep everything' }));
    expect(await screen.findByText(/^It is kept since .* and is not erased\.$/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Keep everything' })).toBeNull();
    expect(posts(api)).toEqual([['/v1/admin/holds', { kind: 'threat', user: reportDetail(ID).reported.id, conversationId: '5001', reportId: ID }]]);
    // It decides nothing.
    expect(screen.getByRole('region', { name: 'Your decision' })).toBeTruthy();
  });

  it('says a refused keep, and offers it again', async () => {
    const { user } = await open(danger, { 'POST /v1/admin/holds': () => problem(500, 'internal') });
    await user.click(screen.getByRole('button', { name: 'Keep everything' }));
    await waitFor(() => expect(notices()).not.toBe(''));
    expect(screen.getByRole('button', { name: 'Keep everything' })).toBeTruthy();
  });

  it('is not there for any other complaint, nor once it is closed', async () => {
    await open({ reason: 'scam' });
    expect(screen.queryByRole('region', { name: 'Somebody may be in danger right now' })).toBeNull();
    again();
    await open({ ...danger, status: 'actioned', resolution: 'ban', resolvedAt: AT });
    expect(screen.queryByRole('region', { name: 'Somebody may be in danger right now' })).toBeNull();
  });

  it('names whom to turn to when it is about a child, and veils the photos until somebody chooses to look', async () => {
    const filing = { ...reportDetail(ID).filings[0]!, photo: { id: '72', status: 'approved' as const, url: 'https://cdn.test/72-640.jpg' } };
    const { user } = await open({ reason: 'child_safety', filings: [filing], childSafetyContact: { name: 'Safety Desk', email: 'safety@example.com' } });
    expect(screen.getByText('Safety Desk')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'safety@example.com' }).getAttribute('href')).toBe('mailto:safety@example.com');
    const photo = within(screen.getByRole('region', { name: 'The photo it is about' }));
    const img = photo.getByAltText('The photo it is about');
    expect(img.className).toContain('blur');
    await user.click(photo.getByRole('button', { name: 'Show photo' }));
    expect(img.className).not.toContain('blur');
  });
});

describe('a complaint: the answers', () => {
  it('offers four, each with what happens to both of them, and keeps the rest folded', async () => {
    await open();
    const rows = (await decision()).getAllByRole('button').map((row) => row.textContent);
    expect(rows.slice(0, 5)).toEqual([
      'Do nothingNothing changes for Reported One. We tell Reporter Two that we looked and found nothing wrong.',
      'Give a warningReported One reads this: “You harassed or bullied other members.” We tell Reporter Two that it was dealt with.',
      'Write another message',
      'Out for some daysReported One cannot come in until that day, and nobody sees them. We tell Reporter Two that it was dealt with.',
      'Out for goodReported One cannot come in any more, and their chats end. We tell Reporter Two that it was dealt with.',
    ]);
    expect((await decision()).getByText('Other things to do').closest('details')!.open).toBe(false);
  });

  it('does nothing with one press, waits ten seconds over the list, and sends exactly that', async () => {
    const { api, user, router } = await open();
    await user.click(await answer('Do nothing'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/moderation/reports'));
    // The next one is there; this one is out of the list, and nothing has happened to anybody yet.
    expect(await screen.findByText(/Somebody Else/)).toBeTruthy();
    expect(screen.queryByText(whole(SENTENCE))).toBeNull();
    expect(screen.getByRole('group', { name: 'Last decision' }).textContent).toContain('The report about Reported One is closed');
    expect(posts(api)).toEqual([]);
    await leave();
    expect(posts(api)).toEqual([['dismiss', { resolution: 'no_violation' }]]);
    // Closing the tab over the list does not lose it.
    expect(api.calls.filter((call) => call.method === 'POST').map((call) => call.keepalive)).toEqual([true]);
  });

  it('takes it back within the ten seconds, and leads to the complaint again', async () => {
    const { api, user, router } = await open();
    await user.click(await answer('Do nothing'));
    await screen.findByText(/Somebody Else/);
    await user.click(within(screen.getByRole('group', { name: 'Last decision' })).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/moderation/reports/${ID}`));
    expect(await answer('Do nothing')).toBeTruthy();
    await leave();
    expect(posts(api)).toEqual([]);
  });

  it('sends it when both the list and the complaints are left, not when one gives way to the other', async () => {
    const { api, user, router } = await open();
    await user.click(await answer('Do nothing'));
    await screen.findByText(/Somebody Else/);
    expect(posts(api)).toEqual([]);
    await act(() => router.navigate('/moderation/appeals'));
    await waitFor(() => expect(posts(api)).toEqual([['dismiss', { resolution: 'no_violation' }]]));
  });

  it('takes a double press for one: the list it leads to opens nothing, and the answer waits its ten seconds', async () => {
    const { api, router } = await open();
    await pressAt(await answer('Give a warning'));
    const next = await screen.findByRole('link', { name: /Somebody Else/ });
    await pressAt(next);
    expect(router.state.location.pathname).toBe('/moderation/reports');
    expect(screen.getByRole('group', { name: 'Last decision' }).textContent).toContain('Reported One was warned');
    expect(posts(api)).toEqual([]);
    await settle();
    await pressAt(next);
    await waitFor(() => expect(router.state.location.pathname).toBe('/moderation/reports/309'));
  });

  it('warns with one press, in the words that stand there, in the language they read', async () => {
    const { api, user } = await open({ locale: 'fa' });
    const row = await answer('Give a warning');
    const said = reasons.moderation.find((it) => it.reason === 'harassment')!.texts.fa;
    expect(row.textContent).toContain(said);
    await user.click(row);
    await screen.findByText(/Somebody Else/);
    expect(screen.getByRole('group', { name: 'Last decision' }).textContent).toContain('Reported One was warned');
    await leave();
    expect(posts(api)).toEqual([['penalty', { kind: 'warn', reason: 'harassment', reasonText: said }]]);
  });

  it('lets another message be written first, and sends none without words', async () => {
    const { api, user } = await open();
    await user.click((await decision()).getByRole('button', { name: 'Write another message' }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Give a warning' }));
    const field = sheet.getByLabelText<HTMLTextAreaElement>(/Message to Reported One/);
    expect(field.value).toBe('You harassed or bullied other members.');
    await user.clear(field);
    await user.click(sheet.getByRole('button', { name: 'Give a warning' }));
    expect(sheet.getByText('Required.')).toBeTruthy();
    await user.type(field, 'Leave people alone.');
    await user.click(sheet.getByRole('button', { name: 'Give a warning' }));
    await leave();
    expect(posts(api)).toEqual([['penalty', { kind: 'warn', reason: 'harassment', reasonText: 'Leave people alone.' }]]);
  });

  it('keeps somebody out for a week unless another time is chosen; the button says until when', async () => {
    const { api, user } = await open();
    await user.click(await answer('Out for some days'));
    let sheet = within(await screen.findByRole('dialog', { name: 'Out for some days' }));
    expect(sheet.getByRole<HTMLInputElement>('radio', { name: '7 days' }).checked).toBe(true);
    expect(sheet.getByRole('button', { name: /^Out until / })).toBeTruthy();
    await user.click(sheet.getByRole('radio', { name: '3 days' }));
    await user.click(sheet.getByRole('button', { name: /^Out until / }));
    expect(screen.getByRole('group', { name: 'Last decision' }).textContent).toMatch(/Reported One is out until /);
    await leave();
    const [[path, body]] = posts(api) as [[string, { endsAt: string }]];
    expect(path).toBe('penalty');
    expect(body).toEqual({ kind: 'suspend', reason: 'harassment', reasonText: 'You harassed or bullied other members.', endsAt: body.endsAt });
    expect(Math.abs(Date.parse(body.endsAt) - Date.now() - 3 * DAY)).toBeLessThan(60_000);
    // A day of one's own has to be named.
    again();
    const second = await open();
    await user.click(await answer('Out for some days'));
    sheet = within(await screen.findByRole('dialog', { name: 'Out for some days' }));
    await user.click(sheet.getByRole('radio', { name: 'A date' }));
    await user.click(sheet.getByRole('button', { name: 'Out for some days' }));
    expect(sheet.getByText('Choose a date.')).toBeTruthy();
    expect(posts(second.api)).toEqual([]);
  });

  it('puts somebody out for good, with their phone and number when that is ticked', async () => {
    signInAs(adminWith([...MOD, 'moderation.device_bans'], ['moderator']));
    const { api, user } = await open();
    await user.click(await answer('Out for good'));
    const sheet = within(await screen.findByRole('dialog', { name: 'Out for good' }));
    // What it does stands over the button.
    expect(sheet.getByText(whole('Reported One cannot come in any more, and their chats end.'))).toBeTruthy();
    const tick = sheet.getByRole<HTMLInputElement>('checkbox', { name: /^Close the phone and the number too/ });
    expect(tick.checked).toBe(false);
    await user.click(tick);
    await user.click(sheet.getByRole('button', { name: 'Out for good' }));
    await leave();
    expect(posts(api)).toEqual([['penalty', { kind: 'ban', reason: 'harassment', reasonText: 'You harassed or bullied other members.', signIn: true }]]);
    // Only a role that closes phones is asked.
    again();
    await open();
    await user.click(await answer('Out for good'));
    expect(within(await screen.findByRole('dialog', { name: 'Out for good' })).queryByRole('checkbox')).toBeNull();
  });

  it('asks for the words first where somebody was threatened', async () => {
    // There are ready words for it, too: a threat is never answered with one press.
    const texts = { fa: 'کسی را تهدید کردید.', en: 'You threatened somebody.', tr: 'Birini tehdit ettiniz.' };
    const { api, user } = await open({ reason: 'threat' }, { 'GET /v1/admin/moderation/reasons': () => ({ ...reasons, moderation: [...reasons.moderation.filter((it) => it.reason !== 'threat'), { reason: 'threat', texts }] }) });
    await user.click(await answer('Give a warning'));
    const sheet = within(await screen.findByRole('dialog', { name: 'Give a warning' }));
    expect(sheet.getByLabelText<HTMLTextAreaElement>(/Message to Reported One/).value).toBe(texts.en);
    expect(screen.queryByRole('button', { name: 'Write another message' })).toBeNull();
    await leave();
    expect(posts(api)).toEqual([]);
  });

  it('closes the others of the same reason only when that is ticked, and never where somebody may be in danger', async () => {
    const others = [reportSummary('303'), reportSummary('304', { reason: 'spam' })];
    const { api, user } = await open({ otherOpen: others }, { [`POST /v1/admin/reports/${ID}/dismiss`]: () => ({ items: [reportSummary(ID, { status: 'dismissed' }), reportSummary('303', { status: 'dismissed' })] }) });
    const tick = (await decision()).getByRole<HTMLInputElement>('checkbox', { name: 'Close 1 other report about them for the same reason too' });
    expect(tick.checked).toBe(false);
    await user.click(tick);
    await user.click(await answer('Do nothing'));
    await leave();
    expect(posts(api)).toEqual([['dismiss', { resolution: 'no_violation', sameTarget: true }]]);
    again();
    await open({ reason: 'threat', otherOpen: [reportSummary('303', { reason: 'threat' })] });
    expect((await decision()).queryByRole('checkbox')).toBeNull();
  });

  it('has one of the others back that was not closed with it after all', async () => {
    const { user } = await open(
      { otherOpen: [reportSummary('303')] },
      {
        'GET /v1/admin/reports': () => page([reportSummary(ID), reportSummary('303'), reportSummary('309', { reported: { id: 'p9', name: 'Somebody Else', status: 'active' } })]),
        [`POST /v1/admin/reports/${ID}/dismiss`]: () => ({ items: [reportSummary(ID, { status: 'dismissed', resolvedAt: AT })] }),
      },
    );
    await user.click((await decision()).getByRole('checkbox', { name: /^Close 1 other report/ }));
    await user.click(await answer('Do nothing'));
    await screen.findByText(/Somebody Else/);
    expect(screen.queryByText(whole(SENTENCE))).toBeNull();
    await leave();
    expect(await screen.findByText(whole(SENTENCE))).toBeTruthy();
  });

  it('tells the second of two helpers that it was closed already, and does nothing twice', async () => {
    const { user, api } = await open({}, { [`POST /v1/admin/reports/${ID}/penalty`]: () => problem(409, 'conflict', { reason: 'already_closed' }) });
    await user.click(await answer('Give a warning'));
    await screen.findByText(/Somebody Else/);
    await leave();
    await waitFor(() => expect(notices()).toContain('Already closed.'));
    expect(posts(api)).toHaveLength(1);
    expect(screen.queryByText(whole(SENTENCE))).toBeNull();
  });

  it('says what could not be recorded, and the complaint is back in its place', async () => {
    const { user } = await open({}, { [`POST /v1/admin/reports/${ID}/penalty`]: () => problem(500, 'internal') });
    await user.click(await answer('Give a warning'));
    await screen.findByText(/Somebody Else/);
    expect(screen.queryByText(whole(SENTENCE))).toBeNull();
    await leave();
    await waitFor(() => expect(notices()).toContain('Reported One was warned'));
    expect(await screen.findByText(whole(SENTENCE))).toBeTruthy();
  });

  it('can close with what was decided since, without doing it again', async () => {
    const since = action('88', { kind: 'suspension', startsAt: '2026-11-25T10:00:00.000Z', revokedAt: null });
    const { api, user } = await open({ record: [since] });
    const row = await answer('That is enough');
    expect(row.textContent).toContain('Something was decided about Reported One since this report.');
    await user.click(row);
    await leave();
    expect(posts(api)).toEqual([['resolve', { resolution: 'suspension' }]]);
  });

  it('does not call an old or a taken-back decision enough', async () => {
    await open({ record: [action('88', { kind: 'warning', startsAt: '2026-11-20T10:00:00.000Z' }), action('89', { kind: 'ban', startsAt: '2026-11-25T10:00:00.000Z', revokedAt: AT })] });
    expect((await decision()).queryByRole('button', { name: /^That is enough/ })).toBeNull();
  });

  it('takes nothing more from somebody who is out for good, or whose account is erased', async () => {
    const reported = { ...reportDetail(ID).reported, status: 'banned' as const };
    const { api, user } = await open({ reported });
    const names = (await decision()).getAllByRole('button').map((row) => row.textContent.slice(0, 12));
    expect(names.slice(0, 2)).toEqual(['That is enou', 'Do nothingNo']);
    expect((await decision()).queryByRole('button', { name: /^(Give a warning|Out for)/ })).toBeNull();
    await user.click(await answer('That is enough'));
    await leave();
    expect(posts(api)).toEqual([['resolve', { resolution: 'other_action' }]]);
    again();
    await open({ reported: { ...reported, status: 'purged' } });
    expect((await decision()).getByText('This account is erased; nothing can be done with it any more.')).toBeTruthy();
    expect((await decision()).queryByRole('button', { name: /^(Give a warning|Out for)/ })).toBeNull();
  });

  it('says that they are seen again after a complaint of the app itself, and tells nobody', async () => {
    await open({ reason: 'spam', reporter: null, detector: 'like_burst', filings: [], details: 'like_burst: 180 likes of 190 swipes in one hour' });
    expect(screen.getByText('In one hour they liked 180 of the 190 people they saw.')).toBeTruthy();
    expect((await answer('Do nothing')).textContent).toBe('Do nothingReported One is seen again.');
    expect((await answer('Give a warning')).textContent).toMatch(/Reported One is seen again\.$/);
    expect((await decision()).queryByText(/We tell/)).toBeNull();
  });

  it('offers only what the role may do, and a reader nothing', async () => {
    signInAs(adminWith(['reports.read', 'reports.resolve', 'users.warn'], ['support']));
    await open();
    expect(await answer('Give a warning')).toBeTruthy();
    expect((await decision()).queryByRole('button', { name: /^Out for/ })).toBeNull();
    again(reader);
    await open();
    expect((await decision()).getByText('Your role can only read; somebody else decides.')).toBeTruthy();
    expect((await decision()).queryAllByRole('button')).toHaveLength(0);
  });

  it('says when a colleague has taken it', async () => {
    await open({ assignee: { id: '77', displayName: 'Mina Moderator' }, status: 'in_review' });
    expect((await decision()).getByText(/is on this report\.$/).textContent).toBe('Mina Moderator is on this report.');
  });
});

describe('a complaint: what is seldom needed', () => {
  const more = async (user: ReturnType<typeof userEvent.setup>, name: RegExp) => {
    await user.click((await decision()).getByText('Other things to do'));
    await user.click((await decision()).getByRole('button', { name }));
  };

  it('takes it as it was seen, and reads it again for what was done', async () => {
    const me = { id: moderator.id, displayName: moderator.displayName };
    let taken = false;
    const { api, user } = await open(
      {},
      {
        [`GET /v1/admin/reports/${ID}`]: () => (taken ? reportDetail(ID, { status: 'in_review', assignee: me, history: [{ id: '91', at: AT, admin: me, action: 'report.assign' }] }) : reportDetail(ID)),
        [`POST /v1/admin/reports/${ID}/assign`]: () => {
          taken = true;
          return reportSummary(ID, { status: 'in_review', assignee: me });
        },
      },
    );
    await more(user, /^I am on it/);
    await waitFor(() => expect(posts(api)).toEqual([['assign', { to: moderator.id, from: null }]]));
    expect(await screen.findByText('With you')).toBeTruthy();
    expect((await decision()).getByRole('button', { name: /^Not with me any more/ })).toBeTruthy();
    // The write's own line shows up without a reload.
    expect(await screen.findByText('Who is on it changed')).toBeTruthy();
  });

  it('says somebody else took it', async () => {
    const { user } = await open({}, { [`POST /v1/admin/reports/${ID}/assign`]: () => problem(409, 'conflict', { reason: 'taken' }) });
    await more(user, /^I am on it/);
    await waitFor(() => expect(notices()).toContain('Someone else took it.'));
  });

  it('closes it another way: a result has to be chosen, each says who hears what, and the note goes with it', async () => {
    const { api, user } = await open();
    await more(user, /^Close with another result/);
    const sheet = within(await screen.findByRole('dialog', { name: 'How does this report end?' }));
    await user.click(sheet.getByRole('button', { name: 'Close the report' }));
    expect(sheet.getByText('Required.')).toBeTruthy();
    expect(sheet.getByRole('radio', { name: /^Content removed\s*We tell Reporter Two that it was dealt with\./ })).toBeTruthy();
    await user.click(sheet.getByRole('radio', { name: /^Duplicate\s*Nobody is told anything\./ }));
    await user.type(sheet.getByLabelText(/Note for the team/), 'The same as yesterday');
    await user.click(sheet.getByRole('button', { name: 'Close the report' }));
    await leave();
    expect(posts(api)).toEqual([['dismiss', { resolution: 'duplicate', note: 'The same as yesterday' }]]);
  });

  it('closes with something done elsewhere by the route for that', async () => {
    const { api, user } = await open();
    await more(user, /^Close with another result/);
    const sheet = within(await screen.findByRole('dialog', { name: 'How does this report end?' }));
    await user.click(sheet.getByRole('radio', { name: /^Content removed/ }));
    await user.click(sheet.getByRole('button', { name: 'Close the report' }));
    await leave();
    expect(posts(api)).toEqual([['resolve', { resolution: 'content_removed' }]]);
  });

  it('hides somebody without a message to them', async () => {
    const { api, user } = await open();
    await more(user, /^Hidden from the others/);
    const sheet = within(await screen.findByRole('dialog', { name: 'Hidden from the others' }));
    expect(sheet.queryByLabelText(/Message to/)).toBeNull();
    await user.click(sheet.getByRole('button', { name: 'Hidden from the others' }));
    await leave();
    expect(posts(api)).toEqual([['penalty', { kind: 'shadowban', reason: 'harassment' }]]);
  });

  it('writes down that an authority was told, the American office first where it is about a child', async () => {
    const { api, user } = await open({ reason: 'child_safety' });
    await more(user, /^I told the police or another authority/);
    const sheet = within(await screen.findByRole('dialog', { name: 'I told the police or another authority' }));
    expect(sheet.getByRole<HTMLInputElement>('radio', { name: 'NCMEC CyberTipline' }).checked).toBe(true);
    await user.type(sheet.getByLabelText(/Case number/), 'CT-1234');
    await user.click(sheet.getByRole('button', { name: 'Write it down' }));
    await waitFor(() => expect(posts(api)).toEqual([['hold-and-file', { authority: 'ncmec', externalRef: 'CT-1234' }]]));
    expect(notices()).toContain('Written down, and everything is kept.');
  });

  it('keeps an account and its chat for the law from any complaint: only why is asked', async () => {
    const { api, user } = await open({}, { 'POST /v1/admin/holds': () => [201, hold('73', { reportId: ID })] });
    await more(user, /^Keep everything/);
    const sheet = within(await screen.findByRole('dialog', { name: 'New hold' }));
    expect(sheet.getByText('Reported One')).toBeTruthy();
    expect(sheet.queryByLabelText('Whose account?')).toBeNull();
    await user.click(sheet.getByRole('button', { name: 'Keep everything' }));
    expect(sheet.getByText('Required.')).toBeTruthy();
    await user.click(sheet.getByRole('radio', { name: 'The police or a court asked for it' }));
    await user.click(sheet.getByRole('button', { name: 'Keep everything' }));
    await waitFor(() => expect(posts(api)).toEqual([['/v1/admin/holds', { kind: 'authority', user: reportDetail(ID).reported.id, conversationId: '5001', reportId: ID }]]));
  });
});

describe('a complaint: what became of it', () => {
  const mina = { id: '3', displayName: 'Mina' };

  it('says how it ended, when and by whom, and that whoever complained was told; there is nothing left to decide', async () => {
    await open({ status: 'dismissed', resolution: 'no_violation', resolvedAt: AT, history: [{ id: '96', at: AT, admin: mina, action: 'report.dismiss' }], reporterNotified: true });
    const outcome = within(screen.getByRole('region', { name: 'What came of it' }));
    expect(outcome.getByText('No violation')).toBeTruthy();
    expect(outcome.getByText(/By Mina$/)).toBeTruthy();
    expect(outcome.getByText('Reporter Two was told.')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Your decision' })).toBeNull();
  });

  it('says nothing of telling them while nobody was told', async () => {
    await open({ status: 'duplicate', resolution: 'duplicate', resolvedAt: AT, reporterNotified: false });
    expect(within(screen.getByRole('region', { name: 'What came of it' })).queryByText(/was told/)).toBeNull();
  });

  it('shows what was done to them on it', async () => {
    await open({ status: 'actioned', resolution: 'warning', resolvedAt: AT, actions: [action('61', { kind: 'warning', reasonText: 'Please be kind.' })] });
    expect(within(screen.getByRole('region', { name: 'What came of it' })).getByText('Please be kind.')).toBeTruthy();
  });

  it('lists who did what, the same thing by the same colleague in a row once, an unknown one as its code', async () => {
    const omid = { id: '4', displayName: 'Omid' };
    const history = [
      { id: '96', at: AT, admin: mina, action: 'report.resolve' },
      { id: '95', at: AT, admin: mina, action: 'report.view_chat' },
      { id: '94', at: AT, admin: mina, action: 'report.view_chat' },
      { id: '93', at: AT, admin: mina, action: 'report.view_chat' },
      { id: '92', at: AT, admin: omid, action: 'report.view_chat' },
      { id: '91', at: AT, admin: null, action: 'report.future_thing' },
    ];
    await open({ history });
    const steps = screen.getByText('Who did what').closest('details')!;
    expect(steps.open).toBe(false);
    const lines = within(steps).getAllByRole('listitem').map((li) => li.textContent);
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain('Closed with a decision');
    expect(lines[1]).toContain('The chat was opened 3 times');
    expect(lines[1]).toContain('Mina');
    expect(lines[2]).toContain('The chat was opened');
    expect(lines[2]).not.toContain('times');
    expect(within(steps).getByText('report.future_thing').tagName).toBe('BDI');
  });

  it('leads back to the list it was opened from', async () => {
    const api = reportApi();
    const { router } = renderPanel('/moderation/reports?view=mine', api);
    await screen.findByText(whole(SENTENCE));
    await act(() => router.navigate(`/moderation/reports/${ID}`, { state: { from: '?view=mine' } }));
    await screen.findByRole('region', { name: 'What was said' });
    expect(within(screen.getByRole('main')).getAllByRole('link', { name: 'Reports' }).map((link) => link.getAttribute('href'))).toContain('/moderation/reports?view=mine');
    await userEvent.setup().click(await answer('Do nothing'));
    await waitFor(() => expect(`${router.state.location.pathname}${router.state.location.search}`).toBe('/moderation/reports?view=mine'));
  });
});

describe('a complaint: on a phone', () => {
  it('has one loud button, which leads to the answers while they are further down', async () => {
    stubLooking();
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    await open();
    expect(document.querySelectorAll('main .bg-brand-gradient')).toHaveLength(0);
    const answers = screen.getByRole('region', { name: 'Your decision' }).parentElement!;
    lookAway(answers);
    // Out of view above the screen (a test's boxes are at 0): nothing leads there.
    expect(screen.queryByRole('button', { name: 'Decide' })).toBeNull();
    vi.spyOn(answers, 'getBoundingClientRect').mockReturnValue({ top: 900 } as DOMRect);
    lookAway(answers);
    const button = await screen.findByRole('button', { name: 'Decide' });
    expect(document.querySelectorAll('main .bg-brand-gradient')).toHaveLength(1);
    fireEvent.click(button);
    expect(scroll).toHaveBeenCalled();
    expect(document.activeElement).toBe(answers);
  });

  it('leads nobody to the answers who may not give one', async () => {
    stubLooking();
    signInAs(reader);
    await open();
    const answers = screen.getByRole('region', { name: 'Your decision' }).parentElement!;
    vi.spyOn(answers, 'getBoundingClientRect').mockReturnValue({ top: 900 } as DOMRect);
    lookAway(answers);
    expect(screen.queryByRole('button', { name: 'Decide' })).toBeNull();
  });
});
