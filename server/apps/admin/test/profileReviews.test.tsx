import { expandGrants, type AdminProfileReviewItem } from '@app/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendDecisions } from '../src/lib/decisions';
import { decisionsFrom } from '../src/lib/profileReviews';
import { review } from './appFixtures';
import { endOf, look, pictures, stubLooking } from './looking';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, type Call } from './panel';
import { reasons } from './reviewFixtures';

/**
 * `/moderation/profiles`: new profiles waiting for a review (oldest first),
 * sent back for changes, or refused; let in, send back or refuse, with the
 * message the person reads in their own language.
 */

const MODERATOR = adminWith(expandGrants(['users.read', 'moderation.*', 'reports.*', 'appeals.*']), ['moderator']);
const SARA = '1A2B3C4D5E6F7G8H';
const KIAN = '9Z8Y7X6W5V4U3T2S';
const LIVE = { selector: 'p[aria-live]' };

beforeEach(() => {
  resetPanel();
  signInAs(MODERATOR);
  stubLooking();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const key = (code: string, k: string) => act(() => void fireEvent.keyDown(document.activeElement ?? window, { code, key: k }));
const kian = (overrides: Partial<AdminProfileReviewItem> = {}) => review(KIAN, { user: { ...review(KIAN).user, name: 'Kian Salehi' }, locale: 'en', photos: [], ...overrides });
const decision = (kind: 'needs_changes' | 'rejected') => ({ kind, reasonText: 'Add a clear photo of your face.', decidedAt: '2026-11-27T09:00:00.000Z', decidedBy: { id: '2', displayName: 'Mina Karimi' } });
/** Sara's two photos: the first approved, the second waits, flagged for its content. */
const sara = (overrides: Partial<AdminProfileReviewItem> = {}) =>
  review(SARA, {
    photos: [
      { id: '9001', position: 0, status: 'approved', url: 'https://cdn.test/9001-640.webp', thumbUrl: 'https://cdn.test/9001-320.webp' },
      { id: '9002', position: 1, status: 'review', modFlags: ['nudity'], url: 'https://cdn.test/9002-640.webp', thumbUrl: 'https://cdn.test/9002-320.webp' },
    ],
    ...overrides,
  });

function api(handlers: Record<string, (call: Call) => unknown> = {}, lists: Partial<Record<string, AdminProfileReviewItem[]>> = {}) {
  const items: Partial<Record<string, AdminProfileReviewItem[]>> = { waiting: [sara(), kian()], needs_changes: [kian({ state: 'needs_changes', rounds: 1, decision: decision('needs_changes') })], rejected: [], ...lists };
  const settled = (call: Call) => ({ user: { id: call.path.split('/')[4], name: 'Sara Ahmadi', status: 'active' }, review: 'approved', sideEffects: 'done' });
  return fakeApi({
    'GET /v1/admin/moderation/profiles': (call) => ({ items: items[call.query['state'] ?? 'waiting'] ?? [], nextCursor: null }),
    'GET /v1/admin/moderation/reasons': () => reasons(),
    ...Object.fromEntries([SARA, KIAN].flatMap((id) => ['approve', 'needs-changes', 'reject'].map((verb) => [`POST /v1/admin/users/${id}/${verb}`, settled]))),
    ...handlers,
  });
}

const pane = () => screen.getByRole('region', { name: 'Profile under review' });
const letIn = () => within(pane()).getByRole('button', { name: /^Let in/ });
const leave = () => act(() => sendDecisions());
const posts = (fake: ReturnType<typeof fakeApi>) => fake.calls.filter((call) => call.method === 'POST').map((call) => [call.path, call.body]);
/** Every photo and every text of the card is looked at. */
async function see() {
  const show = within(pane()).queryByRole('button', { name: 'Show photo' });
  if (show) fireEvent.click(show);
  pictures(pane());
  await look(...pane().querySelectorAll('[data-slot="review-photo"]'), ...[...pane().querySelectorAll('li[data-look^="word:"]')].map(endOf));
}

describe('the review decisions', () => {
  it('offers every move away from the state shown', () => {
    expect(decisionsFrom('waiting')).toEqual(['approve', 'needs-changes', 'reject']);
    expect(decisionsFrom('needs_changes')).toEqual(['approve', 'reject']);
    expect(decisionsFrom('rejected')).toEqual(['approve', 'needs-changes']);
  });
});

describe('/moderation/profiles', () => {
  it('shows one new profile at a time with its photos and texts, and lets it in with the state seen once all of it was looked at', async () => {
    const fake = api();
    renderPanel('/moderation/profiles', fake);
    expect(await screen.findByRole('heading', { level: 1, name: 'New profiles' })).toBeTruthy();
    await waitFor(() => expect(fake.of('GET /v1/admin/moderation/profiles')[0]?.query).toMatchObject({ state: 'waiting', limit: '20' }));
    expect(await screen.findByText('Person 1 of 2', LIVE)).toBeTruthy();
    expect(screen.getByText(/^Oldest waiting /)).toBeTruthy();
    const card = within(pane());
    expect(card.getByText('Sara Ahmadi')).toBeTruthy();
    expect(card.getByText('Hiking and tea.')).toBeTruthy();
    expect(card.getByText('Opening question')).toBeTruthy();
    expect(card.getByText('Mountain or sea?')).toBeTruthy();
    // The photo that still waits says so, stays veiled until somebody chooses to look, and what that means is under the photos.
    expect(within(card.getByRole('list', { name: 'Photos and video' })).getAllByText('Waiting')).toHaveLength(1);
    expect(card.getByText('1 photo is not approved yet and is not shown to others.')).toBeTruthy();
    expect(card.getByText(/speaks Persian/)).toBeTruthy();
    expect(card.getByRole('button', { name: '2 photos and 3 texts not seen yet' })).toBeTruthy();
    // Neither a key nor a press lets in what was not looked at.
    key('KeyA', 'a');
    fireEvent.click(letIn());
    expect(screen.getByText('Person 1 of 2', LIVE)).toBeTruthy();
    await see();
    expect(card.getByText('“Let in” shows them to others')).toBeTruthy();
    key('KeyA', 'a');
    expect(await screen.findByText('Sara Ahmadi let in Person 1 of 1', LIVE)).toBeTruthy();
    expect(posts(fake)).toEqual([]);
    await leave();
    expect(posts(fake)).toEqual([[`/v1/admin/users/${SARA}/approve`, { from: 'waiting' }]]);
  });

  it('asks for changes with a message in the person’s language and a note for the team', async () => {
    const user = userEvent.setup();
    const fake = api({}, { waiting: [kian()] });
    renderPanel('/moderation/profiles', fake);
    await screen.findByText('Person 1 of 1', LIVE);
    await user.click(within(pane()).getByRole('button', { name: /^Not yet/ }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Kian Salehi’s profile: not yet' }));
    // The effect sentence is the dialog's description, read with its title.
    const effect = dialog.getByText('The person reads this message and can edit and send the profile again.');
    expect(screen.getByRole('dialog').getAttribute('aria-describedby')).toBe(effect.id);
    await user.click(dialog.getByRole('button', { name: 'Send' }));
    expect(dialog.getByText('Required.')).toBeTruthy();
    await user.type(dialog.getByRole('textbox', { name: /Message to Kian Salehi/ }), 'Please add a photo of your face.');
    await user.type(dialog.getByRole('textbox', { name: /Note for the team/ }), 'Only a landscape photo.');
    await user.click(dialog.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('No new profile is waiting')).toBeTruthy();
    await leave();
    expect(posts(fake)).toEqual([[`/v1/admin/users/${KIAN}/needs-changes`, { from: 'waiting', reasonText: 'Please add a photo of your face.', note: 'Only a landscape photo.' }]]);
  });

  it('rejects with R and its message, in the person’s direction', async () => {
    const user = userEvent.setup();
    const fake = api();
    renderPanel('/moderation/profiles', fake);
    await screen.findByText('Person 1 of 2', LIVE);
    key('KeyR', 'r');
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('radio', { name: 'Reject' }));
    expect(dialog.getByText('The person reads this message; the profile stays hidden from others.')).toBeTruthy();
    // Written in their language, which is not the panel's here.
    expect(dialog.getByText('Persian')).toBeTruthy();
    const text = dialog.getByRole('textbox', { name: /Message to Sara Ahmadi/ });
    expect(text.getAttribute('dir')).toBe('rtl');
    expect(text.getAttribute('lang')).toBe('fa');
    await user.type(text, 'پروفایل با قوانین سازگار نیست.');
    await user.click(dialog.getByRole('button', { name: 'Reject' }));
    expect(await screen.findByText('Sara Ahmadi not let in Person 1 of 1', LIVE)).toBeTruthy();
    await leave();
    expect(posts(fake)).toEqual([[`/v1/admin/users/${SARA}/reject`, { from: 'waiting', reasonText: 'پروفایل با قوانین سازگار نیست.' }]]);
  });

  it('shows the profiles sent back with their last message, named as such, and offers to let in or reject only', async () => {
    const user = userEvent.setup();
    const fake = api();
    const { router } = renderPanel('/moderation/profiles', fake);
    await screen.findByText('Sara Ahmadi');
    await user.click(screen.getByRole('radio', { name: 'Needs changes' }));
    expect(router.state.location.search).toBe('?state=needs_changes');
    expect(await screen.findByText('Kian Salehi')).toBeTruthy();
    const card = within(pane());
    expect(card.getByText('Add a clear photo of your face.')).toBeTruthy();
    expect(card.getByText(/^Changes asked · Mina Karimi, /)).toBeTruthy();
    expect(card.getByText(/reviewed 1 time/)).toBeTruthy();
    // Nobody waits for the team here: no age of the oldest.
    expect(screen.queryByText(/^Oldest waiting /)).toBeNull();
    await user.click(card.getByRole('button', { name: /^Reject/ }));
    expect(within(await screen.findByRole('dialog')).queryByRole('radio')).toBeNull();
    key('Escape', 'Escape');
    await see();
    key('KeyA', 'a');
    await leave();
    expect(posts(fake)).toEqual([[`/v1/admin/users/${KIAN}/approve`, { from: 'needs_changes' }]]);
    await user.click(screen.getByRole('radio', { name: 'Rejected' }));
    expect(await screen.findByText('No rejected profile')).toBeTruthy();
  });

  it('names the earlier request of a profile sent again, and a rejection as one, which can still be given changes to make', async () => {
    renderPanel(
      '/moderation/profiles',
      api({}, { waiting: [review(SARA, { rounds: 1, decision: { ...decision('needs_changes'), reasonText: 'Remove the handle.' } })], rejected: [kian({ state: 'rejected', rounds: 2, decision: decision('rejected') })] }),
    );
    await screen.findByText('Sara Ahmadi');
    expect(within(pane()).getByText(/^Changes asked · Mina Karimi, /)).toBeTruthy();
    expect(within(pane()).getByText('Remove the handle.')).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('radio', { name: 'Rejected' }));
    await screen.findByText('Kian Salehi');
    expect(within(pane()).getByText(/^Rejected · Mina Karimi, /)).toBeTruthy();
    expect(within(pane()).getByText(/reviewed 2 times/)).toBeTruthy();
    expect(within(pane()).getByRole('button', { name: /^Ask for changes/ })).toBeTruthy();
  });

  it('reads the queue again when the profile changed meanwhile, and drops one already decided', async () => {
    let answer: unknown = problem(409, 'conflict', { reason: 'stale' });
    const fake = api({ [`POST /v1/admin/users/${SARA}/approve`]: () => answer }, { waiting: [sara()] });
    renderPanel('/moderation/profiles', fake);
    await screen.findByText('Person 1 of 1', LIVE);
    const reads = fake.of('GET /v1/admin/moderation/profiles').length;
    await see();
    key('KeyA', 'a');
    await leave();
    await waitFor(() => expect(fake.of('GET /v1/admin/moderation/profiles').length).toBeGreaterThan(reads));
    expect(await screen.findByText('Sara Ahmadi')).toBeTruthy();
    answer = problem(409, 'conflict', { reason: 'already_decided' });
    await see();
    key('KeyA', 'a');
    await leave();
    expect(await screen.findByText('Already decided.')).toBeTruthy();
    expect(screen.queryByText('Sara Ahmadi')).toBeNull();
  });

  it('shows the queue without decisions to a role that only reads moderation', async () => {
    signInAs(adminWith(['moderation.read'], ['analyst']));
    const fake = api();
    renderPanel('/moderation/profiles', fake);
    expect(await screen.findByText('Sara Ahmadi')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Let in/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Not yet/ })).toBeNull();
    key('KeyA', 'a');
    key('KeyR', 'r');
    await leave();
    expect(posts(fake)).toEqual([]);
  });

  it('reads in Persian', async () => {
    renderPanel('/moderation/profiles', api(), { locale: 'fa' });
    expect(await screen.findByRole('heading', { level: 1, name: 'پروفایل‌های تازه' })).toBeTruthy();
    expect(await screen.findByText('نفر ۱ از ۲', LIVE)).toBeTruthy();
    const card = within(screen.getByRole('region', { name: 'پروفایل در حال بررسی' }));
    expect(card.getByText(/۲۷ ساله/)).toBeTruthy();
    expect(card.getByRole('button', { name: /^وارد شود/ })).toBeTruthy();
  });
});
