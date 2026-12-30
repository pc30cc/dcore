import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendDecisions } from '../src/lib/decisions';
import { configList, configSaved, item, v } from './appFixtures';
import { endClip, stubLooking } from './looking';
import { moderator, page, queueVideo, reader, userVideo } from './moderationFixtures';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, type Call } from './panel';
import { personApi, reasons, SARA } from './userFixtures';

/** The position as the live region says it. */
const LIVE = { selector: 'p[aria-live]' };

beforeEach(() => {
  resetPanel();
  signInAs(moderator);
  stubLooking();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const key = (code: string, k: string) => act(() => void fireEvent.keyDown(window, { code, key: k }));

function queueApi(extra: Record<string, (call: Call) => unknown> = {}) {
  return fakeApi({
    'GET /v1/admin/moderation/reasons': () => reasons,
    'GET /v1/admin/moderation/videos': () => page([queueVideo('31', 1), queueVideo('32', 2, { modFlags: ['nudity'] })]),
    'POST /v1/admin/moderation/videos/31/approve': () => ({ video: { id: '31', status: 'approved' }, sideEffects: 'done' }),
    'POST /v1/admin/moderation/videos/31/reject': () => ({ video: { id: '31', status: 'rejected', rejectReason: 'nudity' }, sideEffects: 'done' }),
    ...extra,
  });
}

const pane = () => screen.getByRole('region', { name: 'Video under review' });
const player = () => pane().querySelector('video');
const approve = () => within(pane()).getByRole('button', { name: /^Approve/ });
/** The clip on the screen is played to its end. */
const watch = () => endClip(player()!);
/** The page is left, or the ten seconds are over: what was pressed is sent. */
const leave = () => act(() => sendDecisions());
const posts = (api: ReturnType<typeof fakeApi>) => api.calls.filter((call) => call.method === 'POST').map((call) => [call.path, call.body]);

describe('the video queue', () => {
  it('plays the video in question muted, with its poster and controls, beside the person, its length and the position', async () => {
    const api = queueApi();
    renderPanel('/moderation/videos', api);
    expect(await screen.findByRole('heading', { name: 'Videos' })).toBeTruthy();
    expect(await screen.findByText('Video 1 of 2', LIVE)).toBeTruthy();
    const video = player()!;
    expect(video.getAttribute('src')).toBe('https://cdn.test/pv/31.mp4');
    expect(video.getAttribute('poster')).toBe('https://cdn.test/pv/31.webp');
    expect(video.muted).toBe(true);
    expect(video.hasAttribute('controls')).toBe(true);
    expect(video.hasAttribute('playsinline')).toBe(true);
    expect(video.getAttribute('preload')).toBe('metadata');
    expect(video.getAttribute('aria-label')).toBe('Profile video of Person 1');
    expect(within(pane()).getByRole('link', { name: /Person 1/ })).toBeTruthy();
    expect(within(screen.getByRole('list', { name: 'Videos' })).getAllByText('0:12')).toHaveLength(2);
    // Twelve a page, oldest first.
    expect(api.of('GET /v1/admin/moderation/videos')[0]?.query['limit']).toBe('12');
  });

  it('approves with A once it was played to its end, saying the status it saw, and moves on to the next', async () => {
    const api = queueApi();
    renderPanel('/moderation/videos', api);
    await screen.findByText('Video 1 of 2', LIVE);
    // Not played, and only jumped to its end: neither a key nor a press approves it.
    expect(within(pane()).getByText('Watch the video to its end')).toBeTruthy();
    key('KeyA', 'a');
    endClip(player()!, 2);
    fireEvent.click(approve());
    expect(approve().getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByText('Video 1 of 2', LIVE)).toBeTruthy();
    watch();
    expect(within(pane()).getByText('You watched it to its end')).toBeTruthy();
    key('KeyA', 'a');
    expect(await screen.findByText('Video of Person 1 approved Video 1 of 1', LIVE)).toBeTruthy();
    expect(posts(api)).toEqual([]);
    await leave();
    expect(posts(api)).toEqual([['/v1/admin/moderation/videos/31/approve', { from: 'review' }]]);
  });

  it('takes a press back within its ten seconds: nothing is sent, and the video stands where it was', async () => {
    const api = queueApi();
    renderPanel('/moderation/videos', api);
    await screen.findByText('Video 1 of 2', LIVE);
    watch();
    key('KeyA', 'a');
    await screen.findByText('Video 1 of 1', { exact: false, ...LIVE });
    key('KeyZ', 'z');
    expect(await screen.findByText(/Video 1 of 2$/, LIVE)).toBeTruthy();
    expect(player()?.getAttribute('src')).toBe('https://cdn.test/pv/31.mp4');
    await leave();
    expect(posts(api)).toEqual([]);
  });

  it('rejects with R and one press on a reason, offering neither "no face" nor "unreadable"', async () => {
    const api = queueApi();
    renderPanel('/moderation/videos', api);
    await screen.findByText('Video 1 of 2', LIVE);
    key('KeyR', 'r');
    const dialog = await screen.findByRole('dialog', { name: 'Reject the profile video of Person 1' });
    expect(within(dialog).queryByText('Unreadable file')).toBeNull();
    expect(within(dialog).queryByText('No face visible')).toBeNull();
    key('Digit1', '1');
    expect(await screen.findByText('Video of Person 1 rejected: Nudity or sexual Video 1 of 1', LIVE)).toBeTruthy();
    await leave();
    expect(posts(api)).toEqual([['/v1/admin/moderation/videos/31/reject', { reason: 'nudity', from: 'review' }]]);
  });

  it('rejects for the dress only while the photo rules offer it', async () => {
    const api = queueApi({ 'GET /v1/admin/moderation/reasons': () => ({ ...reasons, photoRules: { dress: true, alertMinutes: 120 } }) });
    const off = renderPanel('/moderation/videos', queueApi());
    await screen.findByText('Video 1 of 2', LIVE);
    key('KeyR', 'r');
    expect(within(await screen.findByRole('dialog')).queryByText('Dress')).toBeNull();
    off.unmount();
    resetPanel();
    signInAs(moderator);
    renderPanel('/moderation/videos', api);
    await screen.findByText('Video 1 of 2', LIVE);
    key('KeyR', 'r');
    expect(await within(await screen.findByRole('dialog')).findByText('Dress')).toBeTruthy();
    key('Digit7', '7');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await leave();
    expect(posts(api)).toEqual([['/v1/admin/moderation/videos/31/reject', { reason: 'dress', from: 'review' }]]);
  });

  it('veils a video labelled nudity: a blurred poster and no player until the admin chooses to look', async () => {
    const user = userEvent.setup();
    renderPanel('/moderation/videos', queueApi());
    await screen.findByText('Video 1 of 2', LIVE);
    key('KeyJ', 'j');
    expect(await screen.findByText('Video 2 of 2', LIVE)).toBeTruthy();
    expect(player()).toBeNull();
    expect(pane().querySelector('[class*="blur"]')).toBeTruthy();
    expect(within(pane()).getByText('Nudity')).toBeTruthy();
    expect(approve()).toHaveProperty('disabled', true);
    await user.click(within(pane()).getByRole('button', { name: 'Show video' }));
    expect(player()?.getAttribute('src')).toBe('https://cdn.test/pv/32.mp4');
    expect(approve()).toHaveProperty('disabled', false);
  });

  it('drops a video still processing or decided elsewhere, with the words for it', async () => {
    const api = queueApi({ 'POST /v1/admin/moderation/videos/31/approve': () => problem(409, 'conflict', { detail: 'Still processing.', reason: 'processing' }) });
    renderPanel('/moderation/videos', api);
    await screen.findByText('Video 1 of 2', LIVE);
    watch();
    key('KeyA', 'a');
    await leave();
    expect(await screen.findByText('The video is still being processed.')).toBeTruthy();
    expect(screen.getByText(/Video 1 of 1$/, LIVE)).toBeTruthy();
    expect(player()).toBeNull();
  });

  it('shows a reader the queue without the decisions', async () => {
    signInAs(reader);
    const api = queueApi();
    renderPanel('/moderation/videos', api);
    await screen.findByText('Video 1 of 2', LIVE);
    watch();
    expect(screen.queryByRole('button', { name: /Approve/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Reject/ })).toBeNull();
    key('KeyA', 'a');
    key('KeyR', 'r');
    await leave();
    expect(posts(api)).toEqual([]);
  });

  it('says nothing waits when the queue is empty, in Persian too', async () => {
    renderPanel('/moderation/videos', fakeApi({ 'GET /v1/admin/moderation/videos': () => page([]) }), { locale: 'fa' });
    expect(await screen.findByRole('heading', { name: 'ویدیوها' })).toBeTruthy();
    expect(await screen.findByText('ویدیویی در انتظار نیست')).toBeTruthy();
    expect(screen.queryByRole('region')).toBeNull();
  });
});

describe('the user page’s profile video', () => {
  function userApi(video: ReturnType<typeof userVideo> | null, extra: Record<string, (call: Call) => unknown> = {}) {
    return personApi({ [`GET /v1/admin/users/${SARA}/video`]: () => ({ video }), ...extra });
  }

  const card = async () => (await screen.findByRole('heading', { name: 'Profile video' })).closest('section')!;

  it('plays a waiting video with its status and length, and approves it from the state it shows', async () => {
    const user = userEvent.setup();
    const api = userApi(userVideo('41'), { 'POST /v1/admin/moderation/videos/41/approve': () => ({ video: { id: '41', status: 'approved' }, sideEffects: 'done' }) });
    renderPanel(`/users/${SARA}`, api);
    const section = await card();
    expect(await within(section).findByText('Waiting')).toBeTruthy();
    const video = section.querySelector('video')!;
    expect(video.getAttribute('src')).toBe('https://cdn.test/pv/41.mp4');
    expect(video.muted).toBe(true);
    expect(within(section).getByText('0:10')).toBeTruthy();
    await user.click(within(section).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(api.of('POST /v1/admin/moderation/videos/41/approve')).toHaveLength(1));
    expect(api.of('POST /v1/admin/moderation/videos/41/approve')[0]?.body).toEqual({ from: 'review' });
    expect(await screen.findByText('Approved.')).toBeTruthy();
  });

  it('rejects an approved video with a reason, and offers no approval of a rejected one', async () => {
    const user = userEvent.setup();
    const api = userApi(userVideo('42', { status: 'approved', decidedAt: '2026-11-26T08:00:00.000Z', decidedBy: { id: '3', displayName: 'Leila Moradi' } }), {
      'POST /v1/admin/moderation/videos/42/reject': () => ({ video: { id: '42', status: 'rejected', rejectReason: 'violence' }, sideEffects: 'done' }),
    });
    renderPanel(`/users/${SARA}`, api);
    const section = await card();
    expect(await within(section).findByText('Approved')).toBeTruthy();
    expect(within(section).getByText(/by Leila Moradi/)).toBeTruthy();
    expect(within(section).queryByRole('button', { name: 'Approve' })).toBeNull();
    await user.click(within(section).getByRole('button', { name: 'Reject' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByText('Violence'));
    await user.click(within(dialog).getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(api.of('POST /v1/admin/moderation/videos/42/reject')).toHaveLength(1));
    expect(api.of('POST /v1/admin/moderation/videos/42/reject')[0]?.body).toEqual({ reason: 'violence', from: 'approved' });
  });

  it('names a rejected video’s reason, without decisions or a player', async () => {
    renderPanel(`/users/${SARA}`, userApi(userVideo('43', { status: 'rejected', rejectReason: 'unreadable', url: undefined, posterUrl: undefined, durationMs: null })));
    const section = await card();
    expect(await within(section).findByText('Rejected')).toBeTruthy();
    expect(within(section).getByText('Unreadable file')).toBeTruthy();
    expect(section.querySelector('video')).toBeNull();
    expect(within(section).queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(within(section).queryByRole('button', { name: 'Reject' })).toBeNull();
  });

  it('has no card for somebody without a video, and shows a reader no decisions', async () => {
    signInAs(adminWith(['users.read', 'moderation.read'], ['support']));
    const { unmount } = renderPanel(`/users/${SARA}`, userApi(userVideo('41')));
    expect(within(await card()).queryByRole('button', { name: /Approve|Reject/ })).toBeNull();
    unmount();
    resetPanel();
    signInAs(moderator);
    const api = userApi(null);
    renderPanel(`/users/${SARA}`, api);
    await screen.findByRole('heading', { name: 'About them' });
    await waitFor(() => expect(api.of(`GET /v1/admin/users/${SARA}/video`).length).toBeGreaterThan(0));
    expect(screen.queryByRole('heading', { name: 'Profile video' })).toBeNull();
  });

  it('says that the video could not be read, instead of looking like nobody has one', async () => {
    renderPanel(`/users/${SARA}`, userApi(null, { [`GET /v1/admin/users/${SARA}/video`]: () => problem(500, 'internal') }));
    const section = (await screen.findByRole('heading', { name: 'Profile video' }, { timeout: 8_000 })).closest('section')!;
    expect(within(section).getByRole('button', { name: 'Try again' })).toBeTruthy();
  }, 15_000);
});

describe('the profile video setting', () => {
  const writer = adminWith(['content.read', 'content.write'], ['admin']);

  function fieldsApi(saved: Call[] = []) {
    return fakeApi({
      'GET /v1/admin/fields': () => ({ items: [] }),
      'GET /v1/admin/config': configList(),
      'PUT /v1/admin/config/profile.video': configSaved(saved),
    });
  }

  const card = async () => (await screen.findByRole('heading', { name: 'Profile video' })).closest('form')!;

  it('is read with the content keys alone, and saves the switch and the length with the version it was read at', async () => {
    signInAs(writer);
    const user = userEvent.setup();
    const saved: Call[] = [];
    const api = fieldsApi(saved);
    renderPanel('/content/fields', api);
    const section = await card();
    expect(api.of('GET /v1/admin/config')[0]?.query['keys']).toBe('profile.video');
    const toggle = within(section).getByRole('switch', { name: 'Profile video on' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    await user.click(toggle);
    const seconds = within(section).getByRole('textbox', { name: 'Longest length (seconds)' });
    await user.clear(seconds);
    await user.type(seconds, '20');
    await user.click(within(section).getByRole('button', { name: /Save/ }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]?.body).toEqual({ value: { enabled: true, maxSeconds: 20 }, baseVersion: v('profile.video') });
  });

  it('refuses a length outside 5 to 30 seconds at the field, without a request', async () => {
    signInAs(writer);
    const user = userEvent.setup();
    const saved: Call[] = [];
    renderPanel('/content/fields', fieldsApi(saved));
    const section = await card();
    const seconds = within(section).getByRole('textbox', { name: 'Longest length (seconds)' });
    await user.clear(seconds);
    await user.type(seconds, '40');
    await user.click(within(section).getByRole('button', { name: /Save/ }));
    await waitFor(() => expect(seconds.getAttribute('aria-invalid')).toBe('true'));
    expect(within(section).getByText('Fix the marked fields and try again.')).toBeTruthy();
    expect(saved).toHaveLength(0);
    expect(item('profile.video').write).toBe('content.write');
  });

  it('shows a reader the setting without a way to change it', async () => {
    signInAs(adminWith(['content.read'], ['marketing']));
    renderPanel('/content/fields', fieldsApi());
    const section = await card();
    expect(within(section).queryByRole('button', { name: /Save/ })).toBeNull();
  });
});
