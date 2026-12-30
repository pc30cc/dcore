import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendDecisions } from '../src/lib/decisions';
import { todayDay } from '../src/lib/format';
import { approvedDayOf, photoReasons, videoReasons } from '../src/lib/moderation';
import { queryClient, queryKeys } from '../src/lib/queries';
import { configList, configSaved, v } from './appFixtures';
import { look, pictures, pressAt, pressTwice, settle, stubLooking } from './looking';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, type Call, type Handler } from './panel';
import { MOD, moderator, page, queuePhoto, reader } from './moderationFixtures';
import { live } from './statsFixtures';
import { reasons } from './userFixtures';

/** The position as the live region says it (the page header shows the same words for the eye). */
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

/** Photo `id` of person `n`, with its files. */
const photo = (id: string, n = 1, overrides: Parameters<typeof queuePhoto>[2] = {}) => queuePhoto(id, n, { url: `https://cdn.test/${id}-640.jpg`, thumbUrl: `https://cdn.test/${id}-320.jpg`, ...overrides });

function queueApi(extra: Record<string, Handler> = {}) {
  return fakeApi({
    'GET /v1/admin/moderation/reasons': () => reasons,
    'GET /v1/admin/moderation/photos': () => page([photo('11', 1, { modFlags: ['nudity'] }), photo('12', 2), photo('13', 3)]),
    'POST /v1/admin/moderation/photos/11/approve': () => ({ photo: { id: '11', status: 'approved' }, sideEffects: 'done' }),
    'POST /v1/admin/moderation/photos/11/reject': () => ({ photo: { id: '11', status: 'rejected', rejectReason: 'nudity' }, sideEffects: 'done' }),
    'POST /v1/admin/moderation/photos/12/approve': () => ({ photo: { id: '12', status: 'approved' }, sideEffects: 'failed' }),
    ...extra,
  });
}

const pane = () => screen.getByRole('region', { name: 'Photo under review' });
const approve = () => within(pane()).getByRole('button', { name: /^Approve/ });
const focused = () => screen.getAllByRole('button').filter((b) => b.getAttribute('aria-current') === 'true');
const thumbs = () => within(screen.getByRole('list', { name: 'Photos' })).getAllByRole('button');
/** The photo on the screen arrives and is looked at. */
const see = async () => {
  pictures(pane());
  await look(pane().querySelector('[data-slot="review-photo"]')!);
};
/** The page is left, or the ten seconds are over: what was pressed is sent. */
const leave = () => act(() => sendDecisions());
const posts = (api: ReturnType<typeof fakeApi>) => api.calls.filter((c) => c.method === 'POST');
const notices = () => screen.getAllByRole('status').map((it) => it.textContent).join(' ');

describe('the photo queue', () => {
  it('shows the waiting photos, the first with whose it is, and says the position', async () => {
    renderPanel('/moderation/photos', queueApi());
    expect(await screen.findByRole('heading', { name: 'Photos' })).toBeTruthy();
    expect(await screen.findByText('Photo 1 of 3', LIVE)).toBeTruthy();
    expect(within(pane()).getByText('Person 1')).toBeTruthy();
    expect(within(pane()).getByText('Nudity')).toBeTruthy();
    expect(focused()).toHaveLength(1);
    // Whose it is, without the number of their account.
    expect(pane().textContent).not.toContain(queuePhoto('11').user.id);
  });

  it('approves the photo on the screen with A, once its ten seconds are over: the exact request, and the next one is there at once', async () => {
    const api = queueApi();
    renderPanel('/moderation/photos', api);
    await screen.findByText('Photo 1 of 3', LIVE);
    // The first photo is veiled (nudity): A shows it, and only the next A approves it.
    expect(approve()).toHaveProperty('disabled', true);
    key('KeyA', 'a');
    await waitFor(() => expect(approve()).toHaveProperty('disabled', false));
    await see();
    key('KeyA', 'a');
    expect(await screen.findByText('Photo of Person 1 approved Photo 1 of 2', LIVE)).toBeTruthy();
    expect(within(pane()).getByText('Person 2')).toBeTruthy();
    expect(within(screen.getByRole('group', { name: 'Last decision' })).getByText(/approved/)).toBeTruthy();
    expect(posts(api)).toHaveLength(0);
    // A Persian layout presses the same key.
    await see();
    act(() => void fireEvent.keyDown(window, { code: 'KeyA', key: 'ش' }));
    expect(await screen.findByText('Photo of Person 2 approved Photo 1 of 1', LIVE)).toBeTruthy();
    await leave();
    // The status the queue saw: a photo decided elsewhere since is a 409.
    expect(posts(api).map((call) => [call.path, call.body])).toEqual([
      ['/v1/admin/moderation/photos/11/approve', { from: 'review' }],
      ['/v1/admin/moderation/photos/12/approve', { from: 'review' }],
    ]);
    await waitFor(() => expect(notices()).toContain('Saved. Some updates in the app will be late.'));
  });

  it('approves nothing that was not on the screen: a second press, a photo that has not arrived, one that does not open', async () => {
    const api = queueApi({ 'GET /v1/admin/moderation/photos': () => page([photo('12', 2), photo('13', 3), photo('14', 4)]) });
    renderPanel('/moderation/photos', api);
    await screen.findByText('Photo 1 of 3', LIVE);
    expect(approve().getAttribute('aria-disabled')).toBe('true');
    key('KeyA', 'a');
    fireEvent.click(approve());
    expect(screen.getByText('Photo 1 of 3', LIVE)).toBeTruthy();
    await see();
    expect(approve().getAttribute('aria-disabled')).toBeNull();
    // Pressed twice: the second press was meant for the first photo.
    key('KeyA', 'a');
    key('KeyA', 'a');
    expect(await screen.findByText('Photo of Person 2 approved Photo 1 of 2', LIVE)).toBeTruthy();
    // This one does not open: it can be refused or passed over, never approved.
    act(() => void fireEvent.error(pane().querySelector('[data-slot="review-photo"] img')!));
    expect(within(pane()).getByText('This photo did not open.')).toBeTruthy();
    await look(pane().querySelector('[data-slot="review-photo"]')!);
    key('KeyA', 'a');
    expect(within(pane()).getByText('Person 3')).toBeTruthy();
    await leave();
    expect(posts(api)).toHaveLength(1);
  });

  it('takes a double press for one: the next photo is not approved, though it was looked at before', async () => {
    const api = queueApi({ 'GET /v1/admin/moderation/photos': () => page([photo('12', 2), photo('13', 3), photo('14', 4)]) });
    renderPanel('/moderation/photos', api);
    await screen.findByText('Photo 1 of 3', LIVE);
    key('KeyJ', 'j');
    await see();
    key('KeyK', 'k');
    await see();
    await pressTwice(approve());
    expect(await within(pane()).findByText('Person 3')).toBeTruthy();
    expect(screen.getByText(/Photo 1 of 2$/, LIVE)).toBeTruthy();
    // A moment later it is a press of its own.
    await settle();
    await pressAt(approve());
    expect(await within(pane()).findByText('Person 4')).toBeTruthy();
    await leave();
    expect(posts(api).map((call) => call.path)).toEqual(['/v1/admin/moderation/photos/12/approve', '/v1/admin/moderation/photos/13/approve']);
  });

  it('gives no reason by a double press on «Reject»: the sheet rises under the finger and stays', async () => {
    const api = queueApi();
    renderPanel('/moderation/photos', api);
    await screen.findByText('Photo 1 of 3', LIVE);
    await pressAt(within(pane()).getByRole('button', { name: /^Reject/ }));
    const reason = await screen.findByRole('button', { name: /^Violence/ });
    await pressAt(reason);
    expect(screen.getByRole('dialog', { name: 'Reject a photo of Person 1' })).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Last decision' })).toBeNull();
    // Nor does it close by the second half beside it.
    await pressAt(document.querySelector('[data-state="open"][aria-hidden="true"]') ?? document.body);
    expect(screen.getByRole('dialog', { name: 'Reject a photo of Person 1' })).toBeTruthy();
    await settle();
    await pressAt(reason);
    expect(await screen.findByText('Photo of Person 1 rejected: Violence Photo 1 of 2', LIVE)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('walks two on when «next» is pressed twice, and takes back one decision when «Undo» is', async () => {
    renderPanel('/moderation/photos', queueApi({ 'GET /v1/admin/moderation/photos': () => page([photo('12', 2), photo('13', 3), photo('14', 4)]) }));
    await screen.findByText('Photo 1 of 3', LIVE);
    await pressTwice(within(pane()).getByRole('button', { name: 'Next photo' }));
    expect(await screen.findByText('Photo 3 of 3', LIVE)).toBeTruthy();
    await see();
    key('KeyA', 'a');
    await see();
    key('KeyA', 'a');
    expect(await screen.findByText(/Photo 1 of 1/, LIVE)).toBeTruthy();
    await pressTwice(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText(/of 2/, LIVE)).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Last decision' })).toBeTruthy();
  });

  it('says that nothing waits only when there is no next page, and asks for a refused one no more than it is pressed for', async () => {
    let more: (answer: unknown) => void = () => undefined;
    let asked = 0;
    const api = queueApi({
      'GET /v1/admin/moderation/photos': ({ query }) => {
        if (!query['cursor']) return page([photo('12', 2)], 'more');
        asked++;
        return new Promise((resolve) => (more = resolve));
      },
    });
    renderPanel('/moderation/photos', api);
    await screen.findByText('Photo 1 of 1+', LIVE);
    await waitFor(() => expect(asked).toBe(1));
    await act(async () => more(problem(403, 'forbidden', { reason: 'role' })));
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 300)));
    expect(asked).toBe(1);
    // The photo that was read is there all the same. The next one is asked for again as the admin goes on.
    await see();
    key('KeyA', 'a');
    await waitFor(() => expect(asked).toBe(2));
    expect(screen.queryByRole('region', { name: 'Photo under review' })).toBeNull();
    expect(screen.queryByText('No photo is waiting')).toBeNull();
    await act(async () => more(problem(403, 'forbidden', { reason: 'role' })));
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 300)));
    expect(asked).toBe(2);
    expect(screen.queryByText('No photo is waiting')).toBeNull();
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(asked).toBe(3));
    await act(async () => more(page([photo('13', 3)])));
    expect(within(await screen.findByRole('region', { name: 'Photo under review' })).getByText('Person 3')).toBeTruthy();
  });

  it('takes a decided photo out for good, though the next page was on its way when it was sent', async () => {
    let more: (answer: unknown) => void = () => undefined;
    const api = queueApi({
      'GET /v1/admin/moderation/photos': ({ query }) => (query['cursor'] ? new Promise((resolve) => (more = resolve)) : page([photo('12', 2), photo('13', 3)], 'more')),
    });
    renderPanel('/moderation/photos', api);
    await screen.findByText('Photo 1 of 2+', LIVE);
    await see();
    key('KeyA', 'a');
    await leave();
    expect(posts(api)).toHaveLength(1);
    await act(async () => more(page([photo('14', 4)])));
    expect(await screen.findByText(/Photo 1 of 2$/, LIVE)).toBeTruthy();
    // The page is joined to the list as it was when it was asked for: the decided photo is not in it again.
    const held = queryClient.getQueryData<{ pages: { items: { id: string }[] }[] }>(queryKeys.photoQueue);
    expect(held?.pages.flatMap((it) => it.items.map((item) => item.id))).toEqual(['13', '14']);
  });

  it('says how many wait in all, the ones no page has brought yet too, and one less with each decision', async () => {
    const api = queueApi({
      'GET /v1/admin/moderation/photos': ({ query }) => (query['cursor'] ? new Promise(() => undefined) : { ...page([photo('12', 2), photo('13', 3)], 'more'), waiting: 25 }),
    });
    renderPanel('/moderation/photos', api);
    await screen.findByText('Photo 1 of 25', LIVE);
    await see();
    key('KeyA', 'a');
    expect(await screen.findByText(/Photo 1 of 24$/, LIVE)).toBeTruthy();
    // Taken back, it waits again.
    key('KeyZ', 'z');
    expect(await screen.findByText(/Photo 1 of 25$/, LIVE)).toBeTruthy();
  });

  it('rejects with R and one press on a reason, by its digit too', async () => {
    const api = queueApi();
    renderPanel('/moderation/photos', api);
    await screen.findByText('Photo 1 of 3', LIVE);
    key('KeyR', 'r');
    const dialog = await screen.findByRole('dialog', { name: 'Reject a photo of Person 1' });
    // The worker's own reason is not offered.
    expect(within(dialog).queryByText('Unreadable file')).toBeNull();
    key('Digit2', '2');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('Photo of Person 1 rejected: Nudity or sexual Photo 1 of 2', LIVE)).toBeTruthy();
    expect(posts(api)).toHaveLength(0);
    await leave();
    expect(posts(api).map((call) => [call.path, call.body])).toEqual([['/v1/admin/moderation/photos/11/reject', { reason: 'nudity', from: 'review' }]]);
  });

  it('takes a press back with Z or «Undo»: the photo is where it was, and nothing was sent', async () => {
    const api = queueApi();
    renderPanel('/moderation/photos', api);
    await screen.findByText('Photo 1 of 3', LIVE);
    key('KeyR', 'r');
    await userEvent.setup().click(await screen.findByRole('button', { name: /^Violence/ }));
    expect(await within(pane()).findByText('Person 2')).toBeTruthy();
    key('KeyZ', 'z');
    expect(await within(pane()).findByText('Person 1')).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Last decision' })).toBeNull();
    key('KeyR', 'r');
    await screen.findByRole('dialog');
    key('Digit2', '2');
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Undo' }));
    expect(await within(pane()).findByText('Person 1')).toBeTruthy();
    await leave();
    expect(posts(api)).toHaveLength(0);
  });

  it('moves with J and K, and the keys do nothing while the reasons are open', async () => {
    const api = queueApi();
    renderPanel('/moderation/photos', api);
    await screen.findByText('Photo 1 of 3', LIVE);
    key('KeyJ', 'j');
    expect(await screen.findByText('Photo 2 of 3', LIVE)).toBeTruthy();
    key('KeyJ', 'j');
    key('KeyJ', 'j');
    expect(await screen.findByText('Photo 3 of 3', LIVE)).toBeTruthy();
    key('KeyK', 'k');
    expect(await screen.findByText('Photo 2 of 3', LIVE)).toBeTruthy();
    await userEvent.setup().click(within(pane()).getByRole('button', { name: /^Reject/ }));
    await screen.findByRole('dialog');
    key('KeyA', 'a');
    key('KeyJ', 'j');
    expect(screen.getByText('Photo 2 of 3', LIVE)).toBeTruthy();
    await leave();
    expect(posts(api)).toHaveLength(0);
  });

  it('passes one over at the thumb, and it keeps waiting', async () => {
    const api = queueApi();
    renderPanel('/moderation/photos', api);
    await screen.findByText('Photo 1 of 3', LIVE);
    const next = within(pane()).getByRole('button', { name: 'Next photo' });
    for (const name of ['Person 2', 'Person 3', 'Person 1']) {
      fireEvent.click(next);
      expect(await within(pane()).findByText(name)).toBeTruthy();
    }
    await leave();
    expect(posts(api)).toHaveLength(0);
  });

  it('is one tab stop: the arrow keys move the focus and the choice together, and A decides the photo with the focus', async () => {
    const api = queueApi();
    const user = userEvent.setup();
    renderPanel('/moderation/photos', api);
    await screen.findByText('Photo 1 of 3', LIVE);
    expect(thumbs().map((b) => b.tabIndex)).toEqual([0, -1, -1]);
    act(() => thumbs()[0]!.focus());
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(thumbs()[1]);
    expect(thumbs()[1]!.getAttribute('aria-current')).toBe('true');
    expect(thumbs().map((b) => b.tabIndex)).toEqual([-1, 0, -1]);
    expect(await screen.findByText('Photo 2 of 3', LIVE)).toBeTruthy();
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(thumbs()[2]);
    await user.keyboard('{Home}{ArrowRight}');
    await see();
    key('KeyA', 'a');
    // The focus goes on to the photo now chosen, not to the page.
    await waitFor(() => expect(thumbs()).toHaveLength(2));
    await waitFor(() => expect(document.activeElement).toBe(thumbs()[1]));
    expect(thumbs()[1]!.getAttribute('aria-current')).toBe('true');
    await leave();
    expect(posts(api).map((call) => call.path)).toEqual(['/v1/admin/moderation/photos/12/approve']);
  });

  it('follows the right-to-left order with the arrows in Persian', async () => {
    const user = userEvent.setup();
    renderPanel('/moderation/photos', queueApi(), { locale: 'fa' });
    await screen.findByText('عکس ۱ از ۳', LIVE);
    const strip = within(screen.getByRole('list', { name: 'عکس‌ها' })).getAllByRole('button');
    act(() => strip[0]!.focus());
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(strip[1]);
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(strip[0]);
  });

  it('reads a photo taken from the strip from the head of its card', async () => {
    const scrolled: Element[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      renderPanel('/moderation/photos', queueApi());
      await screen.findByText('Photo 1 of 3', LIVE);
      scrolled.length = 0;
      await userEvent.setup().click(thumbs()[2]!);
      expect(await screen.findByText('Photo 3 of 3', LIVE)).toBeTruthy();
      expect(scrolled).toContain(pane());
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('veils a photo labelled nudity or a possible minor until the admin chooses to look, and names the labels', async () => {
    const user = userEvent.setup();
    renderPanel('/moderation/photos', queueApi({ 'GET /v1/admin/moderation/photos': () => page([photo('11', 1, { modFlags: ['nudity'] }), photo('12', 2)]) }));
    await screen.findByText('Photo 1 of 2', LIVE);
    expect(thumbs().map((b) => b.getAttribute('aria-label'))).toEqual(['Person 1, Photo 1 of 2, Nudity', 'Person 2, Photo 2 of 2']);
    const large = () => pane().querySelector('[data-slot="review-photo"] img')!;
    expect(large().className).toContain('blur');
    expect(thumbs()[0]!.querySelector('img')!.className).toContain('blur');
    expect(thumbs()[1]!.querySelector('img')!.className).not.toContain('blur');
    // Nothing leads round the veil: no larger look before it is lifted.
    expect(within(pane()).queryByRole('button', { name: /see it large/ })).toBeNull();
    await user.click(within(pane()).getByRole('button', { name: 'Show photo' }));
    expect(large().className).not.toContain('blur');
    expect(thumbs()[0]!.querySelector('img')!.className).not.toContain('blur');
    // Large, with «Reject» under it.
    await user.click(within(pane()).getByRole('button', { name: /see it large/ }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Person 1: Main photo' })).getByRole('button', { name: 'Reject this photo' }));
    expect(await screen.findByRole('dialog', { name: 'Reject a photo of Person 1' })).toBeTruthy();
  });

  it('says the position in the panel’s digits, with a plus while more can be read', async () => {
    const api = fakeApi({ 'GET /v1/admin/moderation/photos': (call) => (call.query['cursor'] ? page([]) : page(Array.from({ length: 8 }, (_, i) => queuePhoto(String(20 + i), i)), 'more')) });
    renderPanel('/moderation/photos', api, { locale: 'fa' });
    expect(await screen.findByText(/^عکس ۱ از ۸\+$/, LIVE)).toBeTruthy();
  });

  it('tells of a photo decided elsewhere meanwhile, which stays out of the list and is not decided twice', async () => {
    const api = queueApi({ 'POST /v1/admin/moderation/photos/11/reject': () => problem(409, 'conflict', { detail: 'Already decided.', reason: 'already_decided' }) });
    renderPanel('/moderation/photos', api);
    await screen.findByText('Photo 1 of 3', LIVE);
    key('KeyR', 'r');
    await screen.findByRole('dialog');
    key('Digit2', '2');
    await leave();
    await waitFor(() => expect(notices()).toContain('Already decided.'));
    expect(screen.getByText(/Photo 1 of 2$/, LIVE)).toBeTruthy();
    await leave();
    expect(posts(api)).toHaveLength(1);
  });

  it('says so when a decision could not be sent, and the photo waits in its place again', async () => {
    const api = queueApi({ 'POST /v1/admin/moderation/photos/11/reject': () => problem(503, 'unavailable') });
    renderPanel('/moderation/photos', api);
    await screen.findByText('Photo 1 of 3', LIVE);
    key('KeyR', 'r');
    await screen.findByRole('dialog');
    key('Digit2', '2');
    expect(await screen.findByText(/Photo 1 of 2$/, LIVE)).toBeTruthy();
    await leave();
    await waitFor(() => expect(notices()).toContain('“Photo of Person 1 rejected: Nudity or sexual” was not recorded and is waiting again.'));
    expect(await screen.findByText(/of 3$/, LIVE)).toBeTruthy();
    expect(thumbs()[0]!.getAttribute('aria-label')).toContain('Person 1');
  });

  it('reads the next page when few are left, with its cursor', async () => {
    const api = fakeApi({
      'GET /v1/admin/moderation/photos': (call) => (call.query['cursor'] === 'next' ? page([queuePhoto('14', 4)]) : page([queuePhoto('11'), queuePhoto('12', 2)], 'next')),
    });
    renderPanel('/moderation/photos', api);
    await waitFor(() => expect(api.of('GET /v1/admin/moderation/photos').some((c) => c.query['cursor'] === 'next')).toBe(true));
    expect(api.of('GET /v1/admin/moderation/photos')[0]?.query['limit']).toBe('24');
    expect(await screen.findByText('Photo 1 of 3', LIVE)).toBeTruthy();
  });

  it('says so when nothing waits, and leads to what comes next', async () => {
    signInAs(adminWith([...MOD, 'dashboard.read'], ['moderator']));
    renderPanel('/moderation/photos', fakeApi({ 'GET /v1/admin/moderation/photos': () => page([]), 'GET /v1/admin/stats/live': () => live() }));
    expect(await screen.findByRole('heading', { name: 'No photo is waiting' })).toBeTruthy();
    const next = await waitFor(() => within(document.querySelector<HTMLElement>('[data-slot="queue-done"]')!).getByRole('link'));
    expect(next.getAttribute('href')).toBe('/moderation/reports');
  });

  it('offers no decision to a role without moderation.decide, and the keys only move', async () => {
    signInAs(reader);
    const api = queueApi();
    renderPanel('/moderation/photos', api);
    await screen.findByText('Photo 1 of 3', LIVE);
    expect(screen.queryByRole('button', { name: /^(Approve|Reject)/ })).toBeNull();
    await see();
    key('KeyA', 'a');
    key('KeyR', 'r');
    key('KeyJ', 'j');
    expect(await screen.findByText('Photo 2 of 3', LIVE)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    await leave();
    expect(posts(api)).toHaveLength(0);
  });

  it('is closed to a role without moderation.read, with no request', async () => {
    signInAs(adminWith(['users.read'], ['support']));
    const api = queueApi();
    renderPanel('/moderation/photos', api);
    expect(await screen.findByText('No access')).toBeTruthy();
    expect(api.of('GET /v1/admin/moderation/photos')).toHaveLength(0);
  });

  it('is right to left in Persian, with its words and digits', async () => {
    renderPanel('/moderation/photos', queueApi(), { locale: 'fa' });
    expect(await screen.findByRole('heading', { name: 'عکس‌ها' })).toBeTruthy();
    expect(await screen.findByText('عکس ۱ از ۳', LIVE)).toBeTruthy();
    expect(document.documentElement.dir).toBe('rtl');
    const region = screen.getByRole('region', { name: 'عکس در حال بررسی' });
    expect(within(region).getByRole('button', { name: /^تأیید/ })).toBeTruthy();
    expect(within(region).getByRole('button', { name: /^رد/ })).toBeTruthy();
    // The reasons' key caps in Persian digits.
    key('KeyR', 'ب');
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('۱')).toBeTruthy();
    expect(within(dialog).queryByText('1')).toBeNull();
  });
});

describe('how long the oldest photo has waited', () => {
  const waiting = (minutes: number) => page([photo('11', 1, { uploadedAt: new Date(Date.now() - minutes * 60_000).toISOString() }), photo('12', 2, { uploadedAt: new Date(Date.now() - 60 * 60_000).toISOString() })]);
  const rulesOf = (alertMinutes: number) => ({ ...reasons, photoRules: { dress: false, alertMinutes } });

  it('says it beside the position: amber past half the minutes set, red past them, quiet when the warning is off', async () => {
    for (const [minutes, line, tone] of [
      [60, 180, 'text-muted-foreground'],
      [120, 180, 'text-warning'],
      [180, 120, 'text-destructive'],
      [180, 0, 'text-muted-foreground'],
    ] as const) {
      const view = renderPanel('/moderation/photos', queueApi({ 'GET /v1/admin/moderation/photos': () => waiting(minutes), 'GET /v1/admin/moderation/reasons': () => rulesOf(line) }));
      const badge = await screen.findByText(`Oldest waiting ${minutes / 60} hr`);
      await waitFor(() => expect(badge.className, `${String(minutes)} of ${String(line)}`).toContain(tone));
      view.unmount();
      resetPanel();
      signInAs(moderator);
    }
  });

  it('is the next photo’s once the oldest is decided', async () => {
    renderPanel('/moderation/photos', queueApi({ 'GET /v1/admin/moderation/photos': () => waiting(180) }));
    expect(await screen.findByText('Oldest waiting 3 hr')).toBeTruthy();
    await see();
    key('KeyA', 'a');
    expect(await screen.findByText('Oldest waiting 1 hr')).toBeTruthy();
    expect(screen.queryByText('Oldest waiting 3 hr')).toBeNull();
  });
});

describe('the walk through the photos approved before', () => {
  const today = todayDay();
  const approvedAt = '2026-10-02T09:15:00.000Z';
  const old = (id: string, n: number) => photo(id, n, { approvedAt });
  const dressed = { ...reasons, photoRules: { dress: true, alertMinutes: 120 } };
  const wall = () => screen.findByRole('list', { name: 'Another look, with the new rule' });
  const refuse = (name: string) => screen.getByRole('button', { name: `Reject the photo of ${name}` });
  const asked = (api: ReturnType<typeof fakeApi>) => api.of('GET /v1/admin/moderation/photos').filter((call) => call.query['approvedBefore']);
  /** Three photos in two pages; `next` names the second. */
  const walkApi = (extra: Record<string, Handler> = {}) =>
    queueApi({
      'GET /v1/admin/moderation/reasons': () => dressed,
      'GET /v1/admin/moderation/photos': (call: Call) => {
        if (!call.query['approvedBefore']) return page([photo('12', 2)]);
        return call.query['cursor'] === 'next' ? page([old('23', 6)]) : page([old('21', 4), old('22', 5)], 'next');
      },
      'POST /v1/admin/moderation/photos/22/reject': () => ({ photo: { id: '22', status: 'rejected', rejectReason: 'dress' }, sideEffects: 'done' }),
      ...extra,
    });

  it('opens from the queue: a wall of people, one press sends one back for its dress, and no other is touched', async () => {
    const user = userEvent.setup();
    const api = walkApi();
    const { router } = renderPanel('/moderation/photos', api);
    await screen.findByText('Photo 1 of 1', LIVE);
    await user.click(screen.getByRole('radio', { name: 'Approved earlier' }));
    // From today: everything approved before this day began, without choosing a day first.
    expect(within(await wall()).getAllByRole('img')).toHaveLength(2);
    expect(router.state.location.search).toBe(`?before=${today}`);
    expect(asked(api)[0]?.query['approvedBefore']).toBe(new Date(`${today}T00:00:00`).toISOString());
    // No press keeps one, and nothing waits here.
    expect(screen.queryByRole('button', { name: /^(Approve|Keep)/ })).toBeNull();
    expect(screen.queryByText(/^Oldest waiting/)).toBeNull();

    await user.click(refuse('Person 5'));
    expect(screen.queryByRole('dialog')).toBeNull();
    // It stays where it is, with its reason and its way back.
    expect(within(await wall()).getByText('Rejected: Dress')).toBeTruthy();
    expect(within(await wall()).getByRole('button', { name: 'Undo' })).toBeTruthy();
    expect(within(await wall()).getAllByRole('img')).toHaveLength(2);
    expect(posts(api)).toHaveLength(0);
    // Back to the waiting ones: leaving the wall sends what was pressed, and only that.
    await user.click(screen.getByRole('radio', { name: 'Waiting' }));
    expect(await screen.findByText('Photo 1 of 1', LIVE)).toBeTruthy();
    await waitFor(() => expect(posts(api).map((call) => [call.path, call.body])).toEqual([['/v1/admin/moderation/photos/22/reject', { reason: 'dress', from: 'approved' }]]));
    expect(router.state.location.search).toBe('');
  });

  it('takes one back where it stands, and nothing was sent', async () => {
    const api = walkApi();
    renderPanel(`/moderation/photos?before=${today}`, api);
    await wall();
    fireEvent.click(refuse('Person 4'));
    fireEvent.click(refuse('Person 5'));
    // Each its own: the first one's «Undo» takes the first one back.
    fireEvent.click(within(await wall()).getAllByRole('button', { name: 'Undo' })[0]!);
    expect(refuse('Person 4')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reject the photo of Person 5' })).toBeNull();
    key('KeyZ', 'z');
    expect(refuse('Person 5')).toBeTruthy();
    await leave();
    expect(posts(api)).toHaveLength(0);
  });

  it('asks for the reason while the rules have none for the dress', async () => {
    const api = walkApi({ 'GET /v1/admin/moderation/reasons': () => reasons });
    renderPanel(`/moderation/photos?before=${today}`, api);
    await wall();
    fireEvent.click(refuse('Person 5'));
    const dialog = await screen.findByRole('dialog', { name: 'Reject a photo of Person 5' });
    fireEvent.click(within(dialog).getByRole('button', { name: /^Someone else/ }));
    expect(within(await wall()).getByText('Rejected: Someone else')).toBeTruthy();
    await leave();
    expect(posts(api)[0]?.body).toEqual({ reason: 'someone_else', from: 'approved' });
  });

  it('shows one larger, with the same press under it', async () => {
    const api = walkApi();
    renderPanel(`/moderation/photos?before=${today}`, api);
    await wall();
    fireEvent.click(screen.getByRole('button', { name: 'Person 5: see it large' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Person 5' })).getByRole('button', { name: 'Reject this photo' }));
    expect(await within(await wall()).findByText('Rejected: Dress')).toBeTruthy();
  });

  it('goes on where it was left, page by page, and from the start when asked', async () => {
    const user = userEvent.setup();
    const api = walkApi();
    const first = renderPanel(`/moderation/photos?before=${today}`, api);
    await look(within(await wall()).getAllByRole('listitem')[0]!);
    first.unmount();
    // Only the first of two was looked at: that page is not behind yet.
    const second = renderPanel('/moderation/photos', api);
    await user.click(await screen.findByRole('radio', { name: 'Approved earlier' }));
    expect(within(await wall()).getAllByRole('listitem')).toHaveLength(2);
    expect(screen.queryByText(/where you stopped/)).toBeNull();
    await look(within(await wall()).getAllByRole('listitem')[1]!);
    second.unmount();

    const third = renderPanel('/moderation/photos', api);
    await user.click(await screen.findByRole('radio', { name: 'Approved earlier' }));
    expect(await screen.findByRole('button', { name: 'Reject the photo of Person 6' })).toBeTruthy();
    expect(asked(api).at(-1)?.query['cursor']).toBe('next');
    expect(screen.getByText(/^Going on from where you stopped, after 2 photos\./)).toBeTruthy();
    // The last of the last page: the walk is over, also for the next visit.
    await look(within(await wall()).getAllByRole('listitem')[0]!);
    third.unmount();
    renderPanel(`/moderation/photos?before=${today}`, api);
    expect(await screen.findByRole('heading', { name: 'You reached the end' })).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Another look, with the new rule' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'From the start' }));
    expect(within(await wall()).getAllByRole('listitem')).toHaveLength(2);
  });

  it('brings the next ones by itself as the end nears', async () => {
    const api = walkApi();
    renderPanel(`/moderation/photos?before=${today}`, api);
    expect(within(await wall()).getAllByRole('listitem')).toHaveLength(2);
    expect(screen.queryByRole('heading', { name: 'You reached the end' })).toBeNull();
    await look(screen.getByRole('button', { name: 'More photos' }).parentElement!);
    await waitFor(async () => expect(within(await wall()).getAllByRole('listitem')).toHaveLength(3));
    expect(screen.queryByRole('button', { name: 'More photos' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'You reached the end' })).toBeTruthy();
  });

  it('says so when no photo was approved before, and is a wall to look at for whoever decides nothing', async () => {
    const view = renderPanel(`/moderation/photos?before=${today}`, walkApi({ 'GET /v1/admin/moderation/photos': () => page([]) }));
    expect(await screen.findByRole('heading', { name: 'No photo was approved earlier' })).toBeTruthy();
    view.unmount();
    resetPanel();
    signInAs(reader);
    const api = walkApi();
    renderPanel(`/moderation/photos?before=${today}`, api);
    expect(within(await wall()).getAllByRole('img')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /^Reject/ })).toBeNull();
  });

  it('begins with today where the address names no day, or a kept place cannot be read', async () => {
    window.localStorage.setItem('admin.olderPhotos', '{"day":7');
    for (const before of ['', 'soon', '2026-02-30', '2999-01-01']) {
      const api = walkApi();
      const view = renderPanel(`/moderation/photos?before=${before}`, api);
      await wall();
      expect(asked(api)[0]?.query['approvedBefore'], before).toBe(new Date(`${today}T00:00:00`).toISOString());
      expect(asked(api)[0]?.query['cursor'], before).toBeUndefined();
      view.unmount();
      resetPanel();
      signInAs(moderator);
    }
    expect(approvedDayOf(null, today)).toBeNull();
    expect(approvedDayOf('2026-10-05', '2026-10-05')).toBe('2026-10-05');
    expect(approvedDayOf('2026-10-06', '2026-10-05')).toBe('');
  });
});

describe('the reasons of a refused photo', () => {
  const dressed = { ...reasons, photoRules: { dress: true, alertMinutes: 120 } };

  it('hold the dress only while the photo rules offer it, before “other”, so the rest keep their digits', async () => {
    const without = photoReasons({ dress: false, alertMinutes: 120 });
    expect(without).toEqual(['no_face', 'nudity', 'violence', 'text_or_contact', 'someone_else', 'low_quality', 'minor', 'other']);
    expect(photoReasons(undefined)).toEqual(without);
    expect(photoReasons(dressed.photoRules)).toEqual([...without.slice(0, -1), 'dress', 'other']);
    expect(videoReasons(dressed.photoRules)).toEqual(['nudity', 'violence', 'text_or_contact', 'someone_else', 'low_quality', 'minor', 'dress', 'other']);
    expect(videoReasons(undefined)).not.toContain('dress');

    const off = renderPanel('/moderation/photos', queueApi());
    await screen.findByText('Photo 1 of 3', LIVE);
    key('KeyR', 'r');
    expect(within(await screen.findByRole('dialog')).queryByText('Dress')).toBeNull();
    off.unmount();
    resetPanel();
    signInAs(moderator);
    const api = queueApi({
      'GET /v1/admin/moderation/reasons': () => dressed,
      'POST /v1/admin/moderation/photos/11/reject': () => ({ photo: { id: '11', status: 'rejected', rejectReason: 'dress' }, sideEffects: 'done' }),
    });
    renderPanel('/moderation/photos', api);
    await screen.findByText('Photo 1 of 3', LIVE);
    key('KeyR', 'r');
    expect(await within(await screen.findByRole('dialog')).findByText('Dress')).toBeTruthy();
    key('Digit8', '8');
    await leave();
    expect(posts(api)[0]?.body).toEqual({ reason: 'dress', from: 'review' });
  });

  it('drop one turned off meanwhile: said in words, the photo waits again, and the sheet shows what is offered now', async () => {
    let offered = true;
    const api = queueApi({
      'GET /v1/admin/moderation/reasons': () => (offered ? dressed : reasons),
      'POST /v1/admin/moderation/photos/11/reject': () => {
        offered = false;
        return problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '/reason', code: 'wrong_reason', message: 'Not offered.' }] });
      },
    });
    renderPanel('/moderation/photos', api);
    await screen.findByText('Photo 1 of 3', LIVE);
    key('KeyR', 'r');
    await within(await screen.findByRole('dialog')).findByText('Dress');
    key('Digit8', '8');
    await leave();
    await waitFor(() => expect(notices()).toContain('is waiting again. This reason is not offered any more. Choose another one.'));
    await waitFor(() => expect(api.of('GET /v1/admin/moderation/reasons').length).toBeGreaterThan(1));
    act(() => thumbs()[0]!.click());
    expect(await within(pane()).findByText('Person 1')).toBeTruthy();
    key('KeyR', 'r');
    await waitFor(() => expect(within(screen.getByRole('dialog')).queryByText('Dress')).toBeNull());
  });
});

describe('the photo rules', () => {
  const writer = adminWith([...MOD, 'content.read', 'content.write'], ['admin']);

  it('are set beside the queue by an admin who writes the content: the dress reason and the minutes of the warning', async () => {
    signInAs(writer);
    const user = userEvent.setup();
    const saved: Call[] = [];
    const api = queueApi({ 'GET /v1/admin/config': configList(), 'PUT /v1/admin/config/photos.rules': configSaved(saved) });
    renderPanel('/moderation/photos', api);
    await screen.findByText('Photo 1 of 3', LIVE);
    await user.click(screen.getByRole('button', { name: 'Photo rules' }));
    const dialog = await screen.findByRole('dialog', { name: 'Photo rules' });
    const minutes = await within(dialog).findByLabelText('Warn when a photo has waited (minutes)');
    expect(minutes).toHaveProperty('value', '120');
    expect(within(dialog).getByRole('switch', { name: 'A photo can be refused for its dress' }).getAttribute('aria-checked')).toBe('false');
    // Out of range: said at the field, nothing sent.
    fireEvent.change(minutes, { target: { value: '10081' } });
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText('Use a number from 0 to 10080.')).toBeTruthy();
    expect(saved).toHaveLength(0);
    fireEvent.change(minutes, { target: { value: '45' } });
    await user.click(within(dialog).getByRole('switch'));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(saved.map((call) => call.body)).toEqual([{ value: { dress: true, alert_minutes: 45 }, baseVersion: v('photos.rules') }]);
    // The reasons follow at once, without another read.
    const reads = api.of('GET /v1/admin/moderation/reasons').length;
    key('KeyR', 'r');
    expect(within(await screen.findByRole('dialog')).getByText('Dress')).toBeTruthy();
    expect(api.of('GET /v1/admin/moderation/reasons')).toHaveLength(reads);
  });

  it('take what another admin saved meanwhile instead of writing over it', async () => {
    signInAs(writer);
    const user = userEvent.setup();
    let stored = { dress: false, alert_minutes: 120 };
    const api = queueApi({
      'GET /v1/admin/config': (call: Call) => configList({ 'photos.rules': stored })(call),
      'PUT /v1/admin/config/photos.rules': () => {
        stored = { dress: true, alert_minutes: 30 };
        return problem(409, 'conflict', { detail: 'Changed.', reason: 'settings_changed' });
      },
    });
    renderPanel('/moderation/photos', api);
    await user.click(await screen.findByRole('button', { name: 'Photo rules' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByRole('switch');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Someone changed this meanwhile. The latest is shown.')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('are not offered to a role that only decides photos, which reads no setting', async () => {
    const api = queueApi();
    renderPanel('/moderation/photos', api);
    await screen.findByText('Photo 1 of 3', LIVE);
    expect(screen.queryByRole('button', { name: 'Photo rules' })).toBeNull();
    expect(api.calls.some((call) => call.path === '/v1/admin/config')).toBe(false);
  });
});

describe('the photo queue’s look', () => {
  it('has one gradient action, Approve in the bar, and marks a labelled thumbnail', async () => {
    renderPanel('/moderation/photos', queueApi());
    await screen.findByText('Photo 1 of 3', LIVE);
    const gradients = [...document.querySelectorAll('main .bg-brand-gradient')];
    expect(gradients).toHaveLength(1);
    expect(document.querySelector('[data-slot="decision-bar"]')!.contains(gradients[0]!)).toBe(true);
    expect(gradients[0]!.getAttribute('aria-keyshortcuts')).toBe('A');
    // A thumbnail the checks labelled carries the red mark (decorative: its name says the label); the next one does not.
    expect(thumbs()[0]!.querySelector('.bg-destructive-dot')?.getAttribute('aria-hidden')).toBe('true');
    expect(thumbs()[0]!.getAttribute('aria-label')).toContain('Nudity');
    expect(thumbs()[1]!.querySelector('.bg-destructive-dot')).toBeNull();
  });
});
