import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { formatDateTime, todayDay } from '../src/lib/format';
import { approvedBeforeOf, approvedDayOf, photoReasons, videoReasons } from '../src/lib/moderation';
import { configList, configSaved, v } from './appFixtures';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, type Call, type Handler } from './panel';
import { MOD, moderator, page, queuePhoto, reader } from './moderationFixtures';
import { reasons } from './userFixtures';

/** The position as the live region says it (the page header shows the same words for the eye). */
const LIVE = { selector: 'p[aria-live]' };

beforeEach(() => {
  resetPanel();
  signInAs(moderator);
});

const key = (code: string, k: string) => act(() => void fireEvent.keyDown(window, { code, key: k }));

function queueApi(extra: Record<string, Handler> = {}) {
  return fakeApi({
    'GET /v1/admin/moderation/reasons': () => reasons,
    'GET /v1/admin/moderation/photos': () => page([queuePhoto('11', 1, { modFlags: ['nudity'] }), queuePhoto('12', 2), queuePhoto('13', 3)]),
    'POST /v1/admin/moderation/photos/11/approve': () => ({ photo: { id: '11', status: 'approved' }, sideEffects: 'done' }),
    'POST /v1/admin/moderation/photos/11/reject': () => ({ photo: { id: '11', status: 'rejected', rejectReason: 'nudity' }, sideEffects: 'done' }),
    'POST /v1/admin/moderation/photos/12/approve': () => ({ photo: { id: '12', status: 'approved' }, sideEffects: 'failed' }),
    ...extra,
  });
}

const focused = () => screen.getAllByRole('button').filter((b) => b.getAttribute('aria-current') === 'true');

describe('the photo queue', () => {
  it('shows the waiting photos, the first focused with the person, and announces the position', async () => {
    renderPanel('/moderation/photos', queueApi());
    expect(await screen.findByRole('heading', { name: 'Photos' })).toBeTruthy();
    expect(await screen.findByText('Photo 1 of 3', LIVE)).toBeTruthy();
    const region = screen.getByRole('region', { name: 'Photo under review' });
    expect(within(region).getByText('Person 1')).toBeTruthy();
    expect(within(region).getByText('Nudity')).toBeTruthy();
    expect(screen.getByText('Photo 1 of 3', LIVE)).toBeTruthy();
    expect(focused()).toHaveLength(1);
  });

  it('approves the focused photo with A (the exact request), and the next one is focused', async () => {
    const api = queueApi();
    renderPanel('/moderation/photos', api);
    await screen.findByText('Photo 1 of 3', LIVE);
    // The first photo is veiled (nudity): A shows it, and only the next A approves it.
    expect(screen.getByRole('button', { name: /Approve/ })).toHaveProperty('disabled', true);
    key('KeyA', 'a');
    expect(await screen.findByRole('button', { name: /Approve/ })).toHaveProperty('disabled', false);
    expect(api.of('POST /v1/admin/moderation/photos/11/approve')).toHaveLength(0);
    key('KeyA', 'a');
    await waitFor(() => expect(api.of('POST /v1/admin/moderation/photos/11/approve')).toHaveLength(1));
    // The status the queue saw: a photo decided elsewhere since is a 409.
    expect(api.of('POST /v1/admin/moderation/photos/11/approve')[0]?.body).toEqual({ from: 'review' });
    // Said in the live region, without a toast over the pane's buttons.
    expect(await screen.findByText('Approved. Photo 1 of 2')).toBeTruthy();
    expect(screen.queryByText('Approved.')).toBeNull();
    expect(within(screen.getByRole('region', { name: 'Photo under review' })).getByText('Person 2')).toBeTruthy();
    // A Persian layout presses the same key.
    act(() => void fireEvent.keyDown(window, { code: 'KeyA', key: 'ش' }));
    await waitFor(() => expect(api.of('POST /v1/admin/moderation/photos/12/approve')).toHaveLength(1));
    expect(await screen.findByText('Saved. Some updates in the app will be late.')).toBeTruthy();
  });

  it('rejects with R: the reason picker, 2 then Enter sends the second reason', async () => {
    const api = queueApi();
    renderPanel('/moderation/photos', api);
    await screen.findByText('Photo 1 of 3', LIVE);
    key('KeyR', 'r');
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Reject a photo of Person 1')).toBeTruthy();
    // The worker's own reason is not offered.
    expect(within(dialog).queryByText('Unreadable file')).toBeNull();
    expect(api.of('POST /v1/admin/moderation/photos/11/reject')).toHaveLength(0);
    key('Digit2', '2');
    key('Enter', 'Enter');
    await waitFor(() => expect(api.of('POST /v1/admin/moderation/photos/11/reject')).toHaveLength(1));
    expect(api.of('POST /v1/admin/moderation/photos/11/reject')[0]?.body).toEqual({ reason: 'nudity', from: 'review' });
    expect(await screen.findByText('Rejected. Photo 1 of 2')).toBeTruthy();
    expect(screen.queryByText('Rejected.')).toBeNull();
  });

  it('moves with J and K, and the keys do nothing while the picker is open', async () => {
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
    await userEvent.setup().click(screen.getByRole('button', { name: /Reject/ }));
    await screen.findByRole('alertdialog');
    key('KeyA', 'a');
    key('KeyJ', 'j');
    expect(screen.getByText('Photo 2 of 3', LIVE)).toBeTruthy();
    expect(api.calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });

  it('is one tab stop: the arrow keys move the focus and the selection together, and A decides the photo with the focus', async () => {
    const api = queueApi({ 'POST /v1/admin/moderation/photos/12/approve': () => ({ photo: { id: '12', status: 'approved' }, sideEffects: 'done' }) });
    const user = userEvent.setup();
    renderPanel('/moderation/photos', api);
    await screen.findByText('Photo 1 of 3', LIVE);
    const thumbs = within(screen.getByRole('list', { name: 'Photos' })).getAllByRole('button');
    expect(thumbs.map((b) => b.tabIndex)).toEqual([0, -1, -1]);
    thumbs[0]!.focus();
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(thumbs[1]);
    expect(thumbs[1]!.getAttribute('aria-current')).toBe('true');
    expect(thumbs.map((b) => b.tabIndex)).toEqual([-1, 0, -1]);
    expect(await screen.findByText('Photo 2 of 3', LIVE)).toBeTruthy();
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(thumbs[2]);
    await user.keyboard('{Home}{ArrowRight}');
    key('KeyA', 'a');
    await waitFor(() => expect(api.of('POST /v1/admin/moderation/photos/12/approve')).toHaveLength(1));
    expect(api.of('POST /v1/admin/moderation/photos/11/approve')).toHaveLength(0);
    // The focus goes on to the photo now selected, not to the page.
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-current')).toBe('true'));
  });

  it('follows the right-to-left order with the arrows in Persian', async () => {
    const user = userEvent.setup();
    renderPanel('/moderation/photos', queueApi(), { locale: 'fa' });
    await screen.findByText('عکس ۱ از ۳', LIVE);
    const thumbs = within(screen.getByRole('list', { name: 'عکس‌ها' })).getAllByRole('button');
    thumbs[0]!.focus();
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(thumbs[1]);
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(thumbs[0]);
  });

  it('brings the decision pane into view when a thumbnail is tapped on a narrow screen', async () => {
    const scrolled: Element[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    const media = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia;
    try {
      renderPanel('/moderation/photos', queueApi());
      await screen.findByText('Photo 1 of 3', LIVE);
      await userEvent.setup().click(within(screen.getByRole('list', { name: 'Photos' })).getAllByRole('button')[2]!);
      expect(await screen.findByText('Photo 3 of 3', LIVE)).toBeTruthy();
      expect(scrolled).toContain(screen.getByRole('region', { name: 'Photo under review' }));
    } finally {
      Element.prototype.scrollIntoView = original;
      window.matchMedia = media;
    }
  });

  it('veils a photo labelled nudity or a possible minor until the admin chooses to look, and names the labels', async () => {
    const user = userEvent.setup();
    renderPanel('/moderation/photos', queueApi({ 'GET /v1/admin/moderation/photos': () => page([queuePhoto('11', 1, { modFlags: ['nudity'], url: 'https://cdn.test/11-640.jpg', thumbUrl: 'https://cdn.test/11-320.jpg' }), queuePhoto('12', 2, { url: 'https://cdn.test/12-640.jpg', thumbUrl: 'https://cdn.test/12-320.jpg' })]) }));
    await screen.findByText('Photo 1 of 2', LIVE);
    const thumbs = within(screen.getByRole('list', { name: 'Photos' })).getAllByRole('button');
    expect(thumbs[0]!.getAttribute('aria-label')).toBe('Person 1, Photo 1 of 2, Nudity');
    expect(thumbs[1]!.getAttribute('aria-label')).toBe('Person 2, Photo 2 of 2');
    const region = screen.getByRole('region', { name: 'Photo under review' });
    const large = () => region.querySelector('img')!;
    expect(large().className).toContain('blur');
    expect(thumbs[0]!.querySelector('img')!.className).toContain('blur');
    expect(thumbs[1]!.querySelector('img')!.className).not.toContain('blur');
    await user.click(within(region).getByRole('button', { name: 'Show photo' }));
    expect(large().className).not.toContain('blur');
    expect(thumbs[0]!.querySelector('img')!.className).not.toContain('blur');
  });

  it('says the position in the panel’s digits, with a plus while more can be read', async () => {
    const api = fakeApi({ 'GET /v1/admin/moderation/photos': (call) => (call.query['cursor'] ? page([]) : page(Array.from({ length: 8 }, (_, i) => queuePhoto(String(20 + i), i)), 'more')) });
    renderPanel('/moderation/photos', api, { locale: 'fa' });
    expect(await screen.findByText(/^عکس ۱ از ۸\+$/, LIVE)).toBeTruthy();
  });

  it('drops a photo decided elsewhere, with the words for it', async () => {
    const api = queueApi({ 'POST /v1/admin/moderation/photos/11/approve': () => problem(409, 'conflict', { detail: 'The photo is still being processed.', reason: 'processing' }) });
    renderPanel('/moderation/photos', api);
    await screen.findByText('Photo 1 of 3', LIVE);
    // Veiled: A shows it first (this fixture has no image link, so no Show button).
    key('KeyA', 'a');
    await userEvent.setup().click(await screen.findByRole('button', { name: /Approve/ }));
    expect(await screen.findByText('The photo is still being processed.')).toBeTruthy();
    expect(await screen.findByText('Photo 1 of 2', LIVE)).toBeTruthy();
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

  it('says nothing waits when the queue is empty', async () => {
    renderPanel('/moderation/photos', fakeApi({ 'GET /v1/admin/moderation/photos': () => page([]) }));
    expect(await screen.findByText('Nothing waiting.')).toBeTruthy();
  });

  it('offers no decision to a role without moderation.decide, and the keys only move', async () => {
    signInAs(reader);
    const api = queueApi();
    renderPanel('/moderation/photos', api);
    await screen.findByText('Photo 1 of 3', LIVE);
    expect(screen.queryByRole('button', { name: /Approve/ })).toBeNull();
    key('KeyA', 'a');
    key('KeyJ', 'j');
    expect(await screen.findByText('Photo 2 of 3', LIVE)).toBeTruthy();
    expect(api.calls.filter((c) => c.method === 'POST')).toHaveLength(0);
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
    // The reason picker's key caps in Persian digits.
    key('KeyR', 'ب');
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('۱')).toBeTruthy();
    expect(within(dialog).queryByText('1')).toBeNull();
  });
});

describe('how long the oldest photo has waited', () => {
  const waiting = (minutes: number) => page([queuePhoto('11', 1, { uploadedAt: new Date(Date.now() - minutes * 60_000).toISOString() }), queuePhoto('12', 2, { uploadedAt: new Date().toISOString() })]);
  const rulesOf = (alertMinutes: number) => ({ ...reasons, photoRules: { dress: false, alertMinutes } });

  it('says it beside the position, red past the minutes set and quiet when the warning is off', async () => {
    for (const [minutes, line, late] of [
      [90, 120, false],
      [180, 120, true],
      [180, 0, false],
    ] as const) {
      const view = renderPanel('/moderation/photos', queueApi({ 'GET /v1/admin/moderation/photos': () => waiting(minutes), 'GET /v1/admin/moderation/reasons': () => rulesOf(line) }));
      const badge = await screen.findByText(`Oldest waiting ${minutes / 60} hr`);
      await waitFor(() => expect(badge.className.includes('text-destructive'), `${String(minutes)} of ${String(line)}`).toBe(late));
      view.unmount();
      resetPanel();
      signInAs(moderator);
    }
  });

  it('is the next photo’s once the oldest is decided', async () => {
    renderPanel('/moderation/photos', queueApi({ 'GET /v1/admin/moderation/photos': () => waiting(180) }));
    expect(await screen.findByText('Oldest waiting 3 hr')).toBeTruthy();
    key('KeyA', 'a');
    await waitFor(() => expect(screen.queryByText('Oldest waiting 3 hr')).toBeNull());
    expect(screen.getByText(/^Oldest waiting \d+ sec$/)).toBeTruthy();
  });
});

describe('the photos approved before a day', () => {
  const today = todayDay();
  const approvedAt = '2026-10-02T09:15:00.000Z';

  it('come back for another look: A keeps one where it is, R rejects it, and each leaves the list', async () => {
    const user = userEvent.setup();
    const api = queueApi({
      'GET /v1/admin/moderation/photos': (call: Call) => (call.query['approvedBefore'] ? page([queuePhoto('21', 4, { approvedAt }), queuePhoto('22', 5, { approvedAt }), queuePhoto('23', 6, { approvedAt })]) : page([queuePhoto('12', 2)])),
      'POST /v1/admin/moderation/photos/21/approve': () => ({ photo: { id: '21', status: 'approved' }, sideEffects: 'done' }),
      'POST /v1/admin/moderation/photos/22/reject': () => ({ photo: { id: '22', status: 'rejected', rejectReason: 'nudity' }, sideEffects: 'done' }),
    });
    const { router } = renderPanel('/moderation/photos', api);
    await screen.findByText('Photo 1 of 1', LIVE);
    expect(screen.queryByText(/They stay on people’s cards/)).toBeNull();
    await user.click(screen.getByRole('radio', { name: 'Approved earlier' }));
    // From today: everything approved before this day began, at once, without choosing a day first.
    expect(await screen.findByText('Photo 1 of 3', LIVE)).toBeTruthy();
    expect(router.state.location.search).toBe(`?before=${today}`);
    const asked = api.of('GET /v1/admin/moderation/photos').at(-1)!;
    expect(asked.query['approvedBefore']).toBe(new Date(`${today}T00:00:00`).toISOString());
    expect(screen.getByText(/^They stay on people’s cards while you look\./)).toBeTruthy();
    // Nothing waits here: no waiting time, and when it was approved beside when it was uploaded.
    expect(screen.queryByText(/^Oldest waiting/)).toBeNull();
    const region = screen.getByRole('region', { name: 'Photo under review' });
    expect(within(region).getByText(formatDateTime(approvedAt, 'en'))).toBeTruthy();
    expect(within(region).queryByRole('button', { name: /Approve/ })).toBeNull();
    expect(within(region).getByRole('button', { name: /^Keep/ })).toBeTruthy();

    key('KeyA', 'a');
    expect(await screen.findByText('Kept. Photo 1 of 2')).toBeTruthy();
    expect(api.of('POST /v1/admin/moderation/photos/21/approve')[0]?.body).toEqual({ from: 'approved' });
    key('KeyR', 'r');
    await screen.findByRole('alertdialog');
    key('Digit2', '2');
    key('Enter', 'Enter');
    expect(await screen.findByText('Rejected. Photo 1 of 1')).toBeTruthy();
    expect(api.of('POST /v1/admin/moderation/photos/22/reject')[0]?.body).toEqual({ reason: 'nudity', from: 'approved' });

    // Back to the waiting ones: their list is as it was, with nothing said of the other.
    await user.click(screen.getByRole('radio', { name: 'Waiting' }));
    expect(await screen.findByText('Photo 1 of 1', LIVE)).toBeTruthy();
    expect(screen.queryByText(/Rejected\. /)).toBeNull();
    expect(router.state.location.search).toBe('');
  });

  it('are listed for the day chosen once Show is pressed, and the list says when none is left', async () => {
    const user = userEvent.setup();
    const api = queueApi({ 'GET /v1/admin/moderation/photos': (call: Call) => (call.query['approvedBefore'] === approvedBeforeOf('2026-10-05') ? page([]) : page([queuePhoto('21', 4, { approvedAt })])) });
    const { router } = renderPanel('/moderation/photos?before=2026-11-01', api);
    await screen.findByText('Photo 1 of 1', LIVE);
    expect(api.of('GET /v1/admin/moderation/photos')[0]?.query['approvedBefore']).toBe(approvedBeforeOf('2026-11-01'));
    const reads = api.of('GET /v1/admin/moderation/photos').length;
    const field = screen.getByLabelText('Approved before');
    expect(field).toHaveProperty('value', '2026-11-01');
    expect(field).toHaveProperty('max', today);
    expect(screen.getByRole('button', { name: 'Show' })).toHaveProperty('disabled', true);
    fireEvent.change(field, { target: { value: '2026-10-05' } });
    expect(api.of('GET /v1/admin/moderation/photos')).toHaveLength(reads);
    await user.click(screen.getByRole('button', { name: 'Show' }));
    expect(await screen.findByText('No photo approved before this day is left.')).toBeTruthy();
    expect(router.state.location.search).toBe('?before=2026-10-05');
  });

  it('are not asked for without a day the address names', async () => {
    for (const before of ['', 'soon', '2026-02-30', '2999-01-01']) {
      const api = queueApi();
      const view = renderPanel(`/moderation/photos?before=${before}`, api);
      expect(await screen.findByText('Choose a day: the photos approved before it come back here.'), before).toBeTruthy();
      expect(api.of('GET /v1/admin/moderation/photos'), before).toHaveLength(0);
      view.unmount();
    }
    expect(approvedDayOf(null, today)).toBeNull();
    expect(approvedDayOf('2026-10-05', '2026-10-05')).toBe('2026-10-05');
    expect(approvedDayOf('2026-10-06', '2026-10-05')).toBe('');
  });

  it('read in Persian with the Solar Hijri day', async () => {
    renderPanel('/moderation/photos?before=2026-11-01', queueApi({ 'GET /v1/admin/moderation/photos': () => page([queuePhoto('21', 4, { approvedAt })]) }), { locale: 'fa' });
    await screen.findByText('عکس ۱ از ۱', LIVE);
    expect(screen.getByLabelText('تأییدشده پیش از')).toHaveProperty('value', '۱۴۰۵/۰۸/۱۰');
    expect(within(screen.getByRole('region', { name: 'عکس در حال بررسی' })).getByRole('button', { name: /^بماند/ })).toBeTruthy();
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
    expect(within(await screen.findByRole('alertdialog')).queryByText('Dress')).toBeNull();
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
    expect(await within(await screen.findByRole('alertdialog')).findByText('Dress')).toBeTruthy();
    key('Digit8', '8');
    key('Enter', 'Enter');
    await waitFor(() => expect(api.of('POST /v1/admin/moderation/photos/11/reject')[0]?.body).toEqual({ reason: 'dress', from: 'review' }));
  });

  it('drop one turned off meanwhile: said in words, and the picker shows what is offered now', async () => {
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
    const dialog = await screen.findByRole('alertdialog');
    await within(dialog).findByText('Dress');
    key('Digit8', '8');
    key('Enter', 'Enter');
    expect(await screen.findByText('This reason is not offered any more. Choose another one.')).toBeTruthy();
    await waitFor(() => expect(within(dialog).queryByText('Dress')).toBeNull());
    expect(within(dialog).getByRole('button', { name: 'Reject' })).toHaveProperty('disabled', true);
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
    expect(within(await screen.findByRole('alertdialog')).getByText('Dress')).toBeTruthy();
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
  it('has one gradient action, Approve in the pane, and marks a labelled thumbnail', async () => {
    renderPanel('/moderation/photos', queueApi());
    const region = await screen.findByRole('region', { name: 'Photo under review' });
    const gradients = [...document.querySelectorAll('main .bg-brand-gradient')];
    expect(gradients).toHaveLength(1);
    expect(region.contains(gradients[0]!)).toBe(true);
    expect(gradients[0]!.getAttribute('aria-keyshortcuts')).toBe('A');
    // A thumbnail the checks labelled carries the red mark (decorative: its name says the label); the next one does not.
    const thumbs = within(screen.getByRole('list', { name: 'Photos' })).getAllByRole('button');
    expect(thumbs[0]!.querySelector('.bg-destructive-dot')?.getAttribute('aria-hidden')).toBe('true');
    expect(thumbs[0]!.getAttribute('aria-label')).toContain('Nudity');
    expect(thumbs[1]!.querySelector('.bg-destructive-dot')).toBeNull();
  });
});
