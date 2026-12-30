import type { AdminQueueFace } from '@app/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendDecisions } from '../src/lib/decisions';
import { configList, configSaved, v } from './appFixtures';
import { facePage, MOD, person, queueFace, reader } from './moderationFixtures';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, type Call } from './panel';

const LIST = 'GET /v1/admin/moderation/faces';
const clipOf = (id: string) => `POST /v1/admin/moderation/faces/${id}/clip`;
const approveOf = (id: string) => `POST /v1/admin/moderation/faces/${id}/approve`;
const rejectOf = (id: string) => `POST /v1/admin/moderation/faces/${id}/reject`;
/** The position as the live region says it. */
const LIVE = { selector: 'p[aria-live]' };
/** Watches the clips and gives the badge (0082 grants it to the moderator role). */
const checker = adminWith([...MOD, 'users.verify'], ['moderator']);
/** Longer than a check stays before its clip is asked for. */
const settled = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 400)));

let made: string[] = [];
let revoked: string[] = [];

beforeEach(() => {
  resetPanel();
  signInAs(checker);
  made = [];
  revoked = [];
  URL.createObjectURL = vi.fn((blob: Blob) => {
    made.push(`blob:${blob.type}#${made.length}`);
    return made.at(-1)!;
  });
  URL.revokeObjectURL = vi.fn((url: string) => void revoked.push(url));
});

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(URL, 'createObjectURL');
  Reflect.deleteProperty(URL, 'revokeObjectURL');
});

const key = (code: string, k: string) => act(() => void fireEvent.keyDown(window, { code, key: k }));
const clip = () => new Response('a clip', { status: 200, headers: { 'content-type': 'video/mp4' } });
const yes = (id: string, superLike = false) => () => ({ check: { id, status: 'approved' }, superLike, sideEffects: 'done' });

function queueApi(items: AdminQueueFace[], extra: Record<string, (call: Call) => unknown> = {}) {
  return fakeApi({
    [LIST]: () => facePage(items),
    ...Object.fromEntries(items.map((item) => [clipOf(item.id), clip])),
    ...Object.fromEntries(items.map((item) => [approveOf(item.id), yes(item.id)])),
    ...Object.fromEntries(items.map((item) => [rejectOf(item.id), (call: Call) => ({ check: { id: item.id, status: 'rejected', reason: (call.body as { reason: string }).reason }, superLike: false, sideEffects: 'done' })])),
    ...extra,
  });
}

const two = () => [queueFace('51', 1, {}, 30), queueFace('52', 2, { prompts: ['blink', 'turn_left'] })];
const pane = () => screen.getByRole('region', { name: 'Check under review' });
const player = () => pane().querySelector('video');
const approve = () => screen.getByRole<HTMLButtonElement>('button', { name: 'It is them' });
const waitForClip = async (n = 1) => waitFor(() => expect(player()?.getAttribute('src')).toBe(`blob:video/mp4#${n - 1}`), { timeout: 2_000 });
/** The page is left, or the ten seconds are over: what was pressed is sent. */
const leave = () => act(() => sendDecisions());
const notices = () => screen.getAllByRole('status').map((it) => it.textContent).join(' ');

describe('the face check queue', () => {
  it('loops the clip without sound beside the approved photos, with the movements asked, and never links it', async () => {
    const api = queueApi(two());
    const { container } = renderPanel('/moderation/faces', api);
    expect(await screen.findByRole('heading', { name: 'Face checks', level: 1 })).toBeTruthy();
    expect(await screen.findByText('Person 1 of 2', LIVE)).toBeTruthy();
    // The one question of the page.
    expect(within(pane()).getByRole('heading', { name: 'Is this face the person in the photo?' })).toBeTruthy();
    // Twelve a page, oldest first; how long the oldest has waited is beside the title.
    expect(api.of(LIST)[0]?.query['limit']).toBe('12');
    expect(screen.getByText(/^Oldest waiting 1 day/)).toBeTruthy();
    await waitForClip();
    const video = player()!;
    expect(video.loop).toBe(true);
    expect(video.muted).toBe(true);
    expect(video.autoplay).toBe(true);
    expect(video.hasAttribute('controls')).toBe(true);
    expect(video.hasAttribute('playsinline')).toBe(true);
    expect(video.getAttribute('aria-label')).toBe('Face check clip of Person 1');
    // Its bytes were asked of the API, which records the view: once, though the effect ran twice.
    expect(api.of(clipOf('51'))).toHaveLength(1);
    // The movements in the order asked, a turn as the clip shows it: it is no mirror, so the person's right is the picture's left.
    const asked = () => within(pane()).getAllByRole('listitem').slice(0, 2);
    expect(asked().map((row) => row.textContent)).toEqual(['1Head to the left of the picture', '2Smile']);
    expect(asked()[0]!.querySelector('svg')?.classList.contains('lucide-arrow-left')).toBe(true);
    // The main photo large, the others a tap away.
    const large = within(pane()).getByRole('img', { name: 'Main photo' });
    expect(large.getAttribute('src')).toBe('https://cdn.test/p/510-1080.webp');
    await userEvent.setup().click(within(pane()).getByRole('button', { name: 'Photo 2' }));
    expect(within(pane()).getByRole('img', { name: 'Photo 2' }).getAttribute('src')).toBe('https://cdn.test/p/511-1080.webp');
    // Their first check: nothing is said of earlier ones.
    expect(within(pane()).queryByText('Earlier checks')).toBeNull();
    // No address of a clip anywhere on the page: only the bytes in memory.
    expect(container.innerHTML).not.toMatch(/https?:[^"']*\.mp4|fc\//);
    key('KeyJ', 'j');
    expect(asked().map((row) => row.textContent)).toEqual(['1Blink', '2Head to the right of the picture']);
    expect(asked()[1]!.querySelector('svg')?.classList.contains('lucide-arrow-right')).toBe(true);
  });

  it('says yes with A once the clip is there, not before, and lets the clip go', async () => {
    let answer!: (clip: Response) => void;
    const api = queueApi(two(), { [clipOf('51')]: () => new Promise<Response>((resolve) => (answer = resolve)), [approveOf('51')]: yes('51', true) });
    renderPanel('/moderation/faces', api);
    await screen.findByText('Person 1 of 2', LIVE);
    await waitFor(() => expect(api.of(clipOf('51'))).toHaveLength(1), { timeout: 2_000 });
    expect(approve().disabled).toBe(true);
    expect(within(pane()).getByText('Watch the face clip first')).toBeTruthy();
    key('KeyA', 'a');
    expect(screen.getByText('Person 1 of 2', LIVE)).toBeTruthy();
    act(() => answer(clip()));
    await waitForClip();
    await waitFor(() => expect(approve().disabled).toBe(false));
    // What a yes does, before it is pressed.
    expect(within(pane()).getByText('“It is them” puts the verified badge by the name')).toBeTruthy();
    key('KeyA', 'a');
    expect(await screen.findByText('Face of Person 1 confirmed Person 1 of 1', LIVE)).toBeTruthy();
    expect(revoked).toEqual(['blob:video/mp4#0']);
    // The next check starts afresh: its own clip, and no yes before it is there.
    expect(within(pane()).getByRole('link', { name: /Person 2/ })).toBeTruthy();
    expect(approve().disabled).toBe(true);
    await waitForClip(2);
    expect(api.of(clipOf('52'))).toHaveLength(1);
    expect(api.of(approveOf('51'))).toHaveLength(0);
    await leave();
    expect(api.of(approveOf('51')).map((call) => call.body)).toEqual([{}]);
    expect(api.of(approveOf('52'))).toHaveLength(0);
  });

  it('says no with R and one of five reasons, never "unreadable", even before the clip is there', async () => {
    const api = queueApi(two(), { [clipOf('51')]: () => new Promise<Response>(() => undefined) });
    renderPanel('/moderation/faces', api);
    await screen.findByText('Person 1 of 2', LIVE);
    key('KeyR', 'r');
    const dialog = await screen.findByRole('dialog', { name: 'Reject the face check of Person 1' });
    expect(within(dialog).getByText(/They read the reason in the app; the notification says nothing of it\./)).toBeTruthy();
    expect(within(within(dialog).getByRole('list')).getAllByRole('button').map((row) => row.textContent.replace(/\d$/, ''))).toEqual(['Not the same person', 'Movements not made', 'Too dark or unclear', 'More than one person', 'Other']);
    key('Digit3', '3');
    expect(await screen.findByText('Face of Person 1 not confirmed: Too dark or unclear Person 1 of 1', LIVE)).toBeTruthy();
    expect(api.of(rejectOf('51'))).toHaveLength(0);
    await leave();
    expect(api.of(rejectOf('51')).map((call) => call.body)).toEqual([{ reason: 'unclear' }]);
  });

  it('opens no clip of a check that is only passed by', async () => {
    const api = queueApi([queueFace('51', 1), queueFace('52', 2), queueFace('53', 3)]);
    renderPanel('/moderation/faces', api);
    await screen.findByText('Person 1 of 3', LIVE);
    key('KeyJ', 'j');
    key('KeyJ', 'j');
    expect(await screen.findByText('Person 3 of 3', LIVE)).toBeTruthy();
    await waitForClip();
    await settled();
    expect([api.of(clipOf('51')).length, api.of(clipOf('52')).length, api.of(clipOf('53')).length]).toEqual([0, 0, 1]);
    key('KeyK', 'k');
    expect(await screen.findByText('Person 2 of 3', LIVE)).toBeTruthy();
    expect(revoked).toEqual(['blob:video/mp4#0']);
  });

  it.each([
    ['already_decided', 'Already decided.'],
    ['photo_changed', 'Their main photo changed, so this check is over.'],
    ['check_expired', 'Nobody looked in time and the clip was deleted; they can send another.'],
    ['processing', 'The video is still being processed.'],
  ])('drops a check the API refuses with %s, in words', async (reason, words) => {
    const api = queueApi(two(), { [approveOf('51')]: () => problem(409, 'conflict', { detail: 'No.', reason }) });
    renderPanel('/moderation/faces', api);
    await waitForClip();
    await waitFor(() => expect(approve().disabled).toBe(false));
    key('KeyA', 'a');
    await leave();
    expect(await screen.findByText(words)).toBeTruthy();
    expect(screen.getByText(/Person 1 of 1$/, LIVE)).toBeTruthy();
    expect(within(pane()).getByRole('link', { name: /Person 2/ })).toBeTruthy();
  });

  it('drops a check that was over when its clip was asked for', async () => {
    renderPanel('/moderation/faces', queueApi(two(), { [clipOf('51')]: () => problem(409, 'conflict', { detail: 'No.', reason: 'already_decided' }) }));
    expect(await screen.findByText('Already decided.', {}, { timeout: 2_000 })).toBeTruthy();
    expect(await screen.findByText('Person 1 of 1', LIVE)).toBeTruthy();
  });

  it('says so when a clip does not come or will not play, and asks for it again', async () => {
    const user = userEvent.setup();
    let answers = 0;
    const api = queueApi([queueFace('51')], { [clipOf('51')]: () => ((answers += 1) === 1 ? problem(503, 'service_unavailable', { detail: 'Try again in a moment.' }) : clip()) });
    renderPanel('/moderation/faces', api);
    const alert = await within(await screen.findByRole('region', { name: 'Check under review' })).findByRole('alert', {}, { timeout: 2_000 });
    expect(within(alert).getByText('The clip did not open.')).toBeTruthy();
    expect(approve().disabled).toBe(true);
    await user.click(within(alert).getByRole('button', { name: /Try again/ }));
    await waitForClip();
    expect(approve().disabled).toBe(false);
    // The browser cannot decode it: no yes to a clip nobody saw.
    act(() => void fireEvent.error(player()!));
    expect(await within(pane()).findByText('The clip did not open.')).toBeTruthy();
    expect(approve().disabled).toBe(true);
  });

  it('tells a person’s earlier checks, how each ended and why', async () => {
    const earlier: AdminQueueFace['earlier'] = [
      { id: '49', status: 'rejected', reason: 'prompts_not_followed', sentAt: '2026-12-20T10:00:00.000Z', decidedAt: '2026-12-20T12:00:00.000Z' },
      { id: '48', status: 'expired', sentAt: '2026-12-01T10:00:00.000Z', decidedAt: '2026-12-08T10:00:00.000Z' },
      { id: '47', status: 'lapsed', sentAt: '2026-11-01T10:00:00.000Z', decidedAt: '2026-11-28T10:00:00.000Z' },
    ];
    renderPanel('/moderation/faces', queueApi([queueFace('51', 1, { earlier })]));
    await screen.findByText('Person 1 of 1', LIVE);
    const rows = within(within(pane()).getByText('Earlier checks').nextElementSibling as HTMLElement).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^RejectedMovements not made.*2026/) as string,
      expect.stringMatching(/^Not looked at in time.*2026/) as string,
      expect.stringMatching(/^Main photo changed.*2026/) as string,
    ]);
  });

  it('counts everyone who waits, reads the next page near the end, and warns of a clip about to be deleted unseen', async () => {
    const late = queueFace('51', 1, {}, 7 * 24 - 5);
    const rest = [2, 3, 4, 5, 6, 7].map((n) => queueFace(`5${n}`, n));
    const cursors: (string | undefined)[] = [];
    const api = queueApi([late, ...rest], {
      [LIST]: (call) => {
        cursors.push(call.query['cursor']);
        return call.query['cursor'] ? facePage([queueFace('58', 8)], 8) : facePage([late, ...rest], 8, 'next');
      },
    });
    renderPanel('/moderation/faces', api);
    expect(await screen.findByText('Person 1 of 8', LIVE)).toBeTruthy();
    // On the card, and on its picture beside: five hours are left of its week.
    expect(within(pane()).getByText(/^Deleted unseen in (4|5) hr$/)).toBeTruthy();
    const list = screen.getByRole('list', { name: 'Face checks' });
    expect(within(list).getAllByRole('button')).toHaveLength(7);
    expect(within(list).getAllByRole('button', { name: /Deleted unseen in/ })).toHaveLength(1);
    key('KeyJ', 'j');
    key('KeyJ', 'j');
    await waitFor(() => expect(within(list).getAllByRole('button')).toHaveLength(8));
    expect(cursors.filter((cursor) => cursor !== undefined)).toEqual(['next']);
    // One tab stop: the arrow keys move the focus and the check together.
    const rows = within(list).getAllByRole('button');
    expect(rows.map((row) => row.tabIndex)).toEqual([-1, -1, 0, -1, -1, -1, -1, -1]);
    act(() => rows[2]!.focus());
    act(() => void fireEvent.keyDown(rows[2]!, { key: 'End' }));
    expect(document.activeElement).toBe(rows[7]);
    expect(await screen.findByText('Person 8 of 8', LIVE)).toBeTruthy();
  });

  it('shows who waits to an admin without users.verify, and neither the clip nor a decision', async () => {
    signInAs(reader);
    const api = queueApi(two());
    renderPanel('/moderation/faces', api);
    await screen.findByText('Person 1 of 2', LIVE);
    expect(within(pane()).getByText('Only a colleague who may check faces sees this clip and decides.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'It is them' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Not them' })).toBeNull();
    key('KeyA', 'a');
    key('KeyR', 'r');
    await settled();
    expect(screen.queryByRole('dialog')).toBeNull();
    await leave();
    expect(api.calls.filter((call) => call.method === 'POST')).toEqual([]);
  });

  it('shows and judges what waits whether or not the check is switched on: it never asks', async () => {
    const api = queueApi([queueFace('51')]);
    renderPanel('/moderation/faces', api);
    await waitForClip();
    await waitFor(() => expect(approve().disabled).toBe(false));
    key('KeyA', 'a');
    expect(await screen.findByText('No face check is waiting')).toBeTruthy();
    await leave();
    expect(api.of(approveOf('51'))).toHaveLength(1);
    expect(api.calls.filter((call) => call.path.startsWith('/v1/admin/config'))).toEqual([]);
  });

  it('says a decision that was not recorded, and keeps the check', async () => {
    const api = queueApi([queueFace('51')], { [approveOf('51')]: () => problem(503, 'service_unavailable', { detail: 'Try again in a moment.' }) });
    renderPanel('/moderation/faces', api);
    await waitForClip();
    await waitFor(() => expect(approve().disabled).toBe(false));
    key('KeyA', 'a');
    await leave();
    await waitFor(() => expect(notices()).toContain('“Face of Person 1 confirmed” was not recorded and is waiting again.'));
    expect(within(pane()).getByRole('link', { name: /Person 1/ })).toBeTruthy();
  });

  it('is in Persian too: right to left, the reasons, the wait, and the empty queue', async () => {
    const api = queueApi([queueFace('51', 1, {}, 3)]);
    renderPanel('/moderation/faces', api, { locale: 'fa' });
    expect(await screen.findByRole('heading', { name: 'بررسی چهره', level: 1 })).toBeTruthy();
    expect(await screen.findByText('نفر ۱ از ۱', LIVE)).toBeTruthy();
    expect(screen.getByText('قدیمی‌ترین ۳ ساعت منتظر مانده')).toBeTruthy();
    const region = screen.getByRole('region', { name: 'بررسی باز' });
    expect(within(region).getByText('سر به چپ تصویر')).toBeTruthy();
    key('KeyR', 'ق');
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('همان نفر نیست')).toBeTruthy();
    key('Digit1', '۱');
    expect(await screen.findByText('چهره‌ای در انتظار نیست')).toBeTruthy();
    await leave();
    expect(api.of(rejectOf('51')).map((call) => call.body)).toEqual([{ reason: 'not_same_person' }]);
  });

  it('says of a person without a name that they have none, never the number of their account', async () => {
    renderPanel('/moderation/faces', queueApi([queueFace('51', 1, { user: { ...person(1), name: null, age: null, gender: null, country: null, verified: false } })]));
    await waitForClip();
    expect(player()!.getAttribute('aria-label')).toBe('Face check clip of No name yet');
    expect(pane().textContent).not.toContain(person(1).id);
  });
});

describe('the face check setting', () => {
  const writer = adminWith(['config.read', 'config.write'], ['admin']);

  function configApi(saved: Call[] = []) {
    return fakeApi({ 'GET /v1/admin/config': configList(), 'PUT /v1/admin/config/profile.face_check': configSaved(saved) });
  }

  const card = async () => (await screen.findByRole('heading', { name: 'Face check' })).closest('form')!;

  it('saves the switch, the days and the super like with the version they were read at', async () => {
    signInAs(writer);
    const user = userEvent.setup();
    const saved: Call[] = [];
    renderPanel('/app/config', configApi(saved));
    const section = await card();
    const toggle = within(section).getByRole('switch', { name: 'Face check on' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    await user.click(toggle);
    const days = within(section).getByRole<HTMLInputElement>('textbox', { name: 'Days a clip nobody watched is kept' });
    expect(days.value).toBe('7');
    await user.clear(days);
    await user.type(days, '3');
    await user.click(within(section).getByRole('switch', { name: 'A super like as a gift with a yes' }));
    await user.click(within(section).getByRole('button', { name: /Save/ }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]?.body).toEqual({ value: { enabled: true, keep_days: 3, super_like: false }, baseVersion: v('profile.face_check') });
  });

  it.each(['0', '31', 'a week'])('refuses %s days at the field, without a request', async (typed) => {
    signInAs(writer);
    const user = userEvent.setup();
    const saved: Call[] = [];
    renderPanel('/app/config', configApi(saved));
    const section = await card();
    const days = within(section).getByRole('textbox', { name: 'Days a clip nobody watched is kept' });
    await user.clear(days);
    await user.type(days, typed);
    await user.click(within(section).getByRole('button', { name: /Save/ }));
    await waitFor(() => expect(days.getAttribute('aria-invalid')).toBe('true'));
    expect(within(section).getByText('Fix the marked fields and try again.')).toBeTruthy();
    expect(saved).toHaveLength(0);
  });

  it('shows a reader the setting without a way to change it', async () => {
    signInAs(adminWith(['config.read'], ['support']));
    renderPanel('/app/config', configApi());
    const section = await card();
    expect(within(section).queryByRole('button', { name: /Save/ })).toBeNull();
    expect(within(section).getByRole('textbox', { name: 'Days a clip nobody watched is kept' }).closest('fieldset')!.disabled).toBe(true);
  });
});
