import type { AdminTextQueueItem } from '@app/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendDecisions } from '../src/lib/decisions';
import { endClip, endOf, look, passBy, stubLooking } from './looking';
import { moderator, page, person, reader, textItem } from './moderationFixtures';
import { fakeApi, problem, renderPanel, resetPanel, signInAs, type Call } from './panel';

/** The position as the live region says it (the page header shows the same words for the eye). */
const LIVE = { selector: 'p[aria-live]' };
const LIST = 'GET /v1/admin/moderation/texts';
const approveOf = (n: number) => `POST /v1/admin/moderation/texts/${person(n).id}/approve`;
const rejectOf = (n: number) => `POST /v1/admin/moderation/texts/${person(n).id}/reject`;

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
const queue = (items: AdminTextQueueItem[], oldestHours = 3, waiting = items.length) => ({ ...page(items), waiting, oldestAt: new Date(Date.now() - oldestHours * 3_600_000).toISOString() });
const second = () => textItem(2, { about: null, job: { text: 'Pilot', state: 'checking' } });

function queueApi(extra: Record<string, (call: Call) => unknown> = {}, items = [textItem(1), second()]) {
  return fakeApi({
    [LIST]: () => queue(items),
    [approveOf(1)]: () => ({ texts: textItem(1), sideEffects: 'done' }),
    [approveOf(2)]: () => ({ texts: textItem(2), sideEffects: 'done' }),
    [rejectOf(1)]: () => ({ texts: textItem(1), sideEffects: 'done' }),
    ...extra,
  });
}

const pane = () => screen.getByRole('region', { name: 'Texts under review' });
const approve = () => within(pane()).getByRole('button', { name: /^Approve/ });
/** The texts that wait, as rows of the card. */
const texts = () => [...pane().querySelectorAll<HTMLElement>('li[data-look]')];
/** Every waiting text is read to its end. */
const read = () => look(...texts().map(endOf));
const leave = () => act(() => sendDecisions());
const posts = (api: ReturnType<typeof fakeApi>) => api.calls.filter((call) => call.method === 'POST').map((call) => [call.path, call.body]);

describe('the text queue', () => {
  it('shows one person at a time, each waiting text under the question it answers, and how long the oldest waits', async () => {
    renderPanel('/moderation/texts', queueApi());
    expect(await screen.findByRole('heading', { name: 'Texts', level: 1 })).toBeTruthy();
    expect(await screen.findByText('Person 1 of 2', LIVE)).toBeTruthy();
    expect(within(pane()).getByRole('link', { name: /Person 1/ })).toBeTruthy();
    expect(texts().map((row) => row.textContent)).toEqual([expect.stringMatching(/^About.*About text 1$/), expect.stringMatching(/^A good day.*Answer 1$/)]);
    expect(screen.queryByText('Pilot')).toBeNull();
    expect(screen.getByText('Oldest waiting 3 hr')).toBeTruthy();
    // That it waits is what the page is about; no line says it again.
    expect(within(pane()).queryByText('Waiting')).toBeNull();
    key('KeyJ', 'j');
    expect(await screen.findByText('Person 2 of 2', LIVE)).toBeTruthy();
    expect(within(pane()).getByText('Pilot')).toBeTruthy();
    key('KeyK', 'k');
    expect(await screen.findByText('Person 1 of 2', LIVE)).toBeTruthy();
  });

  it('marks the words that were caught, and says why they are', async () => {
    const caught = { ...textItem(1, { about: { text: 'Find me on insta, rarely here', state: 'checking' } }), caught: { about: [[11, 16]] as [number, number][] } };
    const twice = { ...textItem(2, { about: { text: 'insta or telegram', state: 'checking' } }), caught: { about: [[0, 5], [9, 17]] as [number, number][] } };
    renderPanel('/moderation/texts', queueApi({}, [caught, twice]));
    await screen.findByText('Person 1 of 2', LIVE);
    const marks = [...pane().querySelectorAll('mark')];
    expect(marks.map((mark) => mark.textContent)).toEqual(['insta']);
    expect(texts()[0]!.textContent).toContain('Find me on insta, rarely here');
    expect(within(texts()[0]!).getByText('What is marked is on the banned list.')).toBeTruthy();
    expect(within(texts()[1]!).queryByText('What is marked is on the banned list.')).toBeNull();
    // Each of several in one text, under the same sentence.
    key('KeyJ', 'j');
    await screen.findByText('Person 2 of 2', LIVE);
    expect([...pane().querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual(['insta', 'telegram']);
    expect(within(texts()[0]!).getAllByText('What is marked is on the banned list.')).toHaveLength(1);
  });

  it('accepts all that wait with A once each was read to its end, with the version read', async () => {
    const api = queueApi();
    renderPanel('/moderation/texts', api);
    await screen.findByText('Person 1 of 2', LIVE);
    expect(within(pane()).getByRole('button', { name: '2 texts not seen yet' })).toBeTruthy();
    expect(approve().getAttribute('aria-disabled')).toBe('true');
    key('KeyA', 'a');
    fireEvent.click(approve());
    await passBy(endOf(texts()[0]!));
    expect(within(pane()).getByRole('button', { name: '2 texts not seen yet' })).toBeTruthy();
    await look(endOf(texts()[0]!));
    expect(within(pane()).getByRole('button', { name: '1 text not seen yet' })).toBeTruthy();
    key('KeyA', 'a');
    expect(screen.getByText('Person 1 of 2', LIVE)).toBeTruthy();
    // The press led to the one that is left.
    expect(document.activeElement).toBe(texts()[1]);
    await look(endOf(texts()[1]!));
    expect(within(pane()).getByText('“Approve” shows this on their profile')).toBeTruthy();
    key('KeyA', 'a');
    expect(await screen.findByText('Texts of Person 1 approved Person 1 of 1', LIVE)).toBeTruthy();
    expect(within(pane()).getByText('Pilot')).toBeTruthy();
    await leave();
    expect(posts(api)).toEqual([[`/v1/admin/moderation/texts/${person(1).id}/approve`, { version: 11 }]]);
  });

  it('plays a voice answer from its link, says its length, and asks for it to be heard before a yes', async () => {
    const spoken = textItem(1, {
      about: null,
      prompts: [{ position: 1, promptId: 6, question: { en: 'In my voice' }, answer: null, voice: { durationMs: 12_400, url: 'https://cdn.test.invalid/vp/u1/9?sig=x' }, status: 'checking' }],
    });
    const api = queueApi({}, [spoken]);
    renderPanel('/moderation/texts', api);
    expect(await screen.findByText('Voice answer, 0:12')).toBeTruthy();
    const player = screen.getByLabelText<HTMLAudioElement>('Play the answer to In my voice');
    expect(player.tagName).toBe('AUDIO');
    expect(player.getAttribute('src')).toBe('https://cdn.test.invalid/vp/u1/9?sig=x');
    expect(player.getAttribute('preload')).toBe('none');
    await read();
    expect(within(pane()).getByRole('button', { name: '1 voice answer not heard yet' })).toBeTruthy();
    key('KeyA', 'a');
    expect(document.activeElement).toBe(player);
    endClip(player);
    key('KeyA', 'a');
    await leave();
    expect(posts(api)).toEqual([[`/v1/admin/moderation/texts/${person(1).id}/approve`, { version: 11 }]]);
  });

  it('rejects with R and one press on a reason; only the waiting parts can be, and what has no tick is accepted, which it says', async () => {
    const mixed = textItem(1, {
      job: { text: 'Pilot', state: 'approved' },
      about: null,
      prompts: [
        { position: 0, promptId: 4, question: { en: 'A good day' }, answer: 'Rain', status: 'checking' },
        { position: 1, promptId: 5, question: { en: 'A bad day' }, answer: 'Sun', status: 'approved' },
        { position: 2, promptId: 6, question: { en: 'My town' }, answer: 'Shiraz', status: 'checking' },
      ],
      opener: { text: 'Best tea of your life?', status: 'checking' },
    });
    const api = queueApi({}, [mixed, second()]);
    renderPanel('/moderation/texts', api);
    await screen.findByText('Person 1 of 2', LIVE);
    // The judged ones are folded away, each with what became of it.
    expect(texts()).toHaveLength(3);
    expect(within(pane()).getByText('2 other texts looked at before')).toBeTruthy();
    key('KeyR', 'r');
    const dialog = await screen.findByRole('dialog', { name: 'Reject texts of Person 1' });
    const ticks = within(dialog).getAllByRole<HTMLInputElement>('checkbox');
    expect(ticks.map((tick) => [tick.closest('label')!.textContent, tick.checked])).toEqual([
      ['A good day', true],
      ['My town', true],
      ['Opening question', true],
    ]);
    expect(within(dialog).getByText('Texts without a tick are approved with the same press.')).toBeTruthy();
    await userEvent.setup().click(ticks[0]!);
    // It would be accepted now, and nobody has read it yet: it stands in the sheet first.
    key('Digit1', '1');
    expect(screen.getByRole('dialog')).toBe(dialog);
    await look(endOf(within(dialog).getByText('Rain').closest('[data-look]')!));
    key('Digit1', '1');
    expect(await screen.findByText('Text of Person 1 rejected: Contact details or links Person 1 of 1', LIVE)).toBeTruthy();
    expect(posts(api)).toEqual([]);
    await leave();
    expect(posts(api)).toEqual([[`/v1/admin/moderation/texts/${person(1).id}/reject`, { version: 11, reason: 'contact_details', profile: false, prompts: [2], opener: true }]]);
  });

  it('rejects one of several from its own button, with that one ticked', async () => {
    const api = queueApi();
    renderPanel('/moderation/texts', api);
    await screen.findByText('Person 1 of 2', LIVE);
    await read();
    await userEvent.setup().click(within(texts()[1]!).getByRole('button', { name: 'Reject: A good day' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getAllByRole<HTMLInputElement>('checkbox').map((tick) => tick.checked)).toEqual([false, true]);
    // Without a tick there is nothing to refuse: no reason can be pressed, by its digit either.
    await userEvent.setup().click(within(dialog).getAllByRole('checkbox')[1]!);
    key('Digit1', '1');
    expect(screen.getByRole('dialog')).toBeTruthy();
    await userEvent.setup().click(within(dialog).getAllByRole('checkbox')[1]!);
    await userEvent.setup().click(within(dialog).getByRole('button', { name: /Other/ }));
    await leave();
    expect(posts(api)).toEqual([[`/v1/admin/moderation/texts/${person(1).id}/reject`, { version: 11, reason: 'other', profile: false, prompts: [0], opener: false }]]);
  });

  it('takes a press back within its ten seconds: nothing is sent, and the person stands where they were', async () => {
    const api = queueApi();
    renderPanel('/moderation/texts', api);
    await screen.findByText('Person 1 of 2', LIVE);
    await read();
    key('KeyA', 'a');
    await screen.findByText('Pilot');
    await userEvent.setup().click(within(screen.getByRole('group', { name: 'Last decision' })).getByRole('button', { name: /Undo/ }));
    expect(await screen.findByText('About text 1')).toBeTruthy();
    await leave();
    expect(posts(api)).toEqual([]);
  });

  it('reads the queue again when a profile changed in the meantime, and asks for the new words to be read', async () => {
    let edited = false;
    const now = () => (edited ? textItem(1, { version: 12, about: { text: 'Written again', state: 'checking' } }) : textItem(1));
    const api = queueApi({
      [LIST]: () => queue([now()]),
      [approveOf(1)]: ({ body }) => {
        edited = true;
        return (body as { version: number }).version === 12 ? { texts: now(), sideEffects: 'done' } : problem(409, 'conflict', { detail: 'The profile changed; reload it.', reason: 'stale' });
      },
    });
    renderPanel('/moderation/texts', api);
    await screen.findByText('Person 1 of 1', LIVE);
    expect(screen.getByText('About text 1')).toBeTruthy();
    await read();
    key('KeyA', 'a');
    await leave();
    expect(await screen.findByText('The profile changed. It was reloaded.')).toBeTruthy();
    expect(await screen.findByText('Written again')).toBeTruthy();
    // Those words nobody has read; the answer under them is as it was.
    expect(approve().getAttribute('aria-disabled')).toBe('true');
    key('KeyA', 'a');
    await leave();
    expect(posts(api)).toHaveLength(1);
    await look(endOf(texts()[0]!));
    expect(approve().getAttribute('aria-disabled')).toBeNull();
    key('KeyA', 'a');
    await leave();
    expect(posts(api).at(-1)).toEqual([`/v1/admin/moderation/texts/${person(1).id}/approve`, { version: 12 }]);
  });

  it('says a decision that was not recorded, and the person waits again', async () => {
    const api = queueApi({ [approveOf(1)]: () => problem(503, 'service_unavailable', { detail: 'Try again in a moment.' }) }, [textItem(1)]);
    renderPanel('/moderation/texts', api);
    await screen.findByText('Person 1 of 1', LIVE);
    await read();
    key('KeyA', 'a');
    await screen.findByText('No text is waiting');
    await leave();
    await waitFor(() => expect(screen.getAllByRole('status').map((it) => it.textContent).join(' ')).toContain('“Texts of Person 1 approved” was not recorded and is waiting again.'));
    expect(screen.getByText('About text 1')).toBeTruthy();
  });

  it('offers no decision to a reader', async () => {
    signInAs(reader);
    const api = queueApi();
    renderPanel('/moderation/texts', api);
    await screen.findByText('About text 1');
    await read();
    expect(screen.queryByRole('button', { name: /^Approve/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Reject/ })).toBeNull();
    key('KeyA', 'a');
    key('KeyR', 'r');
    expect(screen.queryByRole('dialog')).toBeNull();
    await leave();
    expect(posts(api)).toEqual([]);
    // Only the keys that move are shown.
    const hint = screen.getByText('Keys work by position: A approve, R reject, J next, K previous, Z undo.').closest('p')!;
    expect([...hint.querySelectorAll('kbd')].map((k) => k.textContent)).toEqual(['J', 'K']);
  });

  it('is in Turkish too, and says when nothing waits', async () => {
    renderPanel('/moderation/texts', queueApi({ [LIST]: () => ({ ...page([]), waiting: 0 }) }), { locale: 'tr' });
    expect(await screen.findByRole('heading', { name: 'Metinler', level: 1 })).toBeTruthy();
    expect(await screen.findByText('Bekleyen metin yok')).toBeTruthy();
  });
});
