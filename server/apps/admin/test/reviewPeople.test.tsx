import type { AdminReviewDecideRequest, AdminReviewItem, AdminReviewPeople } from '@app/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendDecisions } from '../src/lib/decisions';
import { endClip, endOf, look, passBy, pictures, pressAt, pressTwice, settle, stubLooking } from './looking';
import { MOD, reader } from './moderationFixtures';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, type Call } from './panel';
import { clipPart, decided, doorPart, facePart, peoplePage, photoPart, reasons, reviewed, wordsPart } from './reviewFixtures';
import { live } from './statsFixtures';

const LIST = 'GET /v1/admin/moderation/people';
const decideOf = (item: AdminReviewItem) => `POST /v1/admin/moderation/people/${item.user.id}/decide`;
const checker = adminWith([...MOD, 'users.verify'], ['moderator']);

beforeEach(() => {
  resetPanel();
  signInAs(checker);
  stubLooking();
  URL.createObjectURL = vi.fn(() => 'blob:clip');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(URL, 'createObjectURL');
  Reflect.deleteProperty(URL, 'revokeObjectURL');
});

/** Everything of one person: two photos, a clip, a face check, the words, the door. */
const whole = () => reviewed(1, [photoPart('11', 0), photoPart('12', 1, { modFlags: ['text'] }), clipPart('21'), facePart('31'), wordsPart('41'), doorPart('51')]);
const simple = (n: number) => reviewed(n, [photoPart(`${n}1`, 0)]);

function open(items: AdminReviewItem[], more: Record<string, (call: Call) => unknown> = {}, list: Partial<AdminReviewPeople> = {}) {
  const api = fakeApi({
    [LIST]: () => ({ ...peoplePage(items), ...list }),
    'GET /v1/admin/moderation/reasons': () => reasons(),
    ...Object.fromEntries(items.map((item) => [decideOf(item), decided()])),
    ...Object.fromEntries(items.flatMap((item) => item.parts.filter((part) => part.kind === 'face').map((part) => [`POST /v1/admin/moderation/faces/${part.id}/clip`, () => new Response('a clip', { status: 200, headers: { 'content-type': 'video/mp4' } })]))),
    ...more,
  });
  return { api, ...renderPanel('/moderation/people', api) };
}

const key = (code: string) => act(() => void fireEvent.keyDown(document.activeElement ?? window, { code, key: code }));
const card = (n = 1) => screen.findByRole('article', { name: `Person ${n}` });
const all = () => screen.getByRole<HTMLButtonElement>('button', { name: /^(All is well|The rest is fine)/ });
const part = (name: string) => document.querySelector<HTMLElement>(`[data-look="${name}"]`)!;
const shot = (id: string) => part(`photo:${id}`).querySelector('[data-slot="review-photo"]')!;
const clip = () => part('video:21').querySelector('video')!;
const uid = (n: number) => simple(n).user.id;
const words = (n = 1) => [`word:${uid(n)}:profile`, `word:${uid(n)}:0`].map((name) => endOf(part(name)));
/** Looks at everything of {@link whole}. */
async function lookAtAll() {
  pictures();
  await look(shot('11'), shot('12'), ...words());
  endClip(clip());
}
const sent = (api: ReturnType<typeof fakeApi>, item: AdminReviewItem) => api.of(decideOf(item)).map((call) => (call.body as AdminReviewDecideRequest).parts);
const leave = () => act(() => sendDecisions());
/** What the notices say. */
const notices = () => screen.getAllByRole('status').map((it) => it.textContent).join(' ');

describe('a person judged once', () => {
  it('shows everything of them that waits on one card, and no more of them than the queues do', async () => {
    open([whole()], {}, { waiting: 4 });
    const person = within(await card());
    // Who: the year of birth and the city, never a day of birth, a number, an id or a country.
    expect(person.getByText(/born 1997/i).textContent).toBe('born 1997 · Shiraz · Woman');
    expect((await card()).textContent).not.toContain(whole().user.id);
    expect(screen.getAllByText('4 people waiting').length).toBeGreaterThan(0);
    expect(screen.getByText(/Oldest waiting 3 hr/)).toBeTruthy();
    // The photos, one with what the checks found on it; the clip; the face check with its movements.
    expect(person.getByRole('img', { name: 'Person 1: Main photo' })).toBeTruthy();
    expect(within(part('photo:12')).getByText('Writing on it')).toBeTruthy();
    expect(clip().getAttribute('src')).toBe('https://cdn.test/pv/21.mp4');
    expect(person.getByText('Is this face the person in the photo?')).toBeTruthy();
    // The words, each under its question, with what the banned list caught marked.
    expect(person.getByText('A good day')).toBeTruthy();
    expect(document.querySelector('mark')?.textContent).toBe('insta');
    // The door of a new account.
    expect(person.getByText('New here')).toBeTruthy();
  });

  it('sleeps until every photo stood in view, the clip was played and the words were read', async () => {
    const item = whole();
    const { api } = open([item]);
    await card();
    expect(all().disabled).toBe(true);
    expect(screen.getByRole('button', { name: /2 photos, the video, and 2 texts not seen/i })).toBeTruthy();
    // A picture that has not arrived was not looked at; one that flies by neither.
    await look(shot('11'));
    pictures();
    await passBy(shot('11'), shot('12'));
    expect(screen.getByRole('button', { name: /2 photos/ })).toBeTruthy();
    await look(shot('11'), shot('12'), ...words());
    // Only the clip is left. A jump to its end is no look.
    expect(screen.getByRole('button', { name: 'the video not seen yet' })).toBeTruthy();
    endClip(clip(), 1);
    expect(all().disabled).toBe(true);
    endClip(clip());
    expect(all().disabled).toBe(false);
    expect(screen.getByText('You have seen it all')).toBeTruthy();
    expect(sent(api, item)).toEqual([]);
  });

  it('does nothing while something is unseen, by a press or by the key, which leads there instead', async () => {
    const item = whole();
    const { api } = open([item]);
    await card();
    pictures();
    await look(shot('11'));
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
    await userEvent.click(all());
    key('KeyA');
    expect(document.activeElement).toBe(part('photo:12'));
    expect(scrolled.mock.contexts.at(-1)).toBe(part('photo:12'));
    await userEvent.click(screen.getByRole('button', { name: /1 photo, the video, and 2 texts not seen/i }));
    await leave();
    expect(sent(api, item)).toEqual([]);
    expect(await card()).toBeTruthy();
  });

  it('accepts the rest in one press, sent once when its ten seconds are over: every part but the face check', async () => {
    const item = whole();
    const { api } = open([item, simple(2)]);
    await card();
    await lookAtAll();
    await userEvent.click(all());
    // Only the face check is left of this person: the bar asks for it. Nothing was sent yet.
    expect(await screen.findByText('Only the face is left')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Last decision' }).textContent).toContain('Person 1 approved');
    expect(sent(api, item)).toEqual([]);
    await leave();
    expect(sent(api, item)).toEqual([
      [
        { kind: 'photo', id: '11', decision: 'approve' },
        { kind: 'photo', id: '12', decision: 'approve' },
        { kind: 'video', id: '21', decision: 'approve' },
        { kind: 'text', id: '41', decision: 'approve' },
        { kind: 'profile', id: '51', decision: 'approve' },
      ],
    ]);
  });

  it('refuses one part with a reason of its own and keeps it on the card, faded, with its way back; the rest is another press', async () => {
    const item = reviewed(1, [photoPart('11', 0), photoPart('12', 1)]);
    const { api } = open([item, simple(2)]);
    await card();
    await userEvent.click(screen.getByRole('button', { name: 'Reject: Photo 2' }));
    const sheet = within(screen.getByRole('dialog', { name: /Reject.*Person 1/ }));
    await userEvent.click(sheet.getByRole('button', { name: /Blurry or too small/ }));
    // Still this person: the photo says what was decided, and only the other is still to be looked at.
    expect(within(part('photo:12')).getByText('Rejected: Blurry or too small')).toBeTruthy();
    expect(screen.getByRole('button', { name: '1 photo not seen yet' })).toBeTruthy();
    pictures();
    await look(shot('11'));
    await userEvent.click(screen.getByRole('button', { name: /^The rest is fine/ }));
    // The next person is there at once.
    expect(await card(2)).toBeTruthy();
    await leave();
    expect(sent(api, item)).toEqual([[{ kind: 'photo', id: '12', decision: 'reject', reason: 'low_quality' }], [{ kind: 'photo', id: '11', decision: 'approve' }]]);
  });

  it('takes a press back within the ten seconds: nothing is sent and the person is on the screen again', async () => {
    const item = simple(1);
    const { api } = open([item, simple(2)]);
    await card();
    pictures();
    await look(shot('11'));
    await userEvent.click(all());
    await card(2);
    await userEvent.click(within(screen.getByRole('group', { name: 'Last decision' })).getByRole('button', { name: 'Undo' }));
    expect(await card(1)).toBeTruthy();
    await leave();
    expect(sent(api, item)).toEqual([]);
  });

  it('sends what was pressed when the page is left, and only that: what nobody pressed on keeps waiting', async () => {
    const item = whole();
    const { api, router } = open([item]);
    await card();
    await userEvent.click(screen.getByRole('button', { name: 'Reject: Main photo' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /No face/ }));
    expect(sent(api, item)).toEqual([]);
    await act(() => router.navigate('/'));
    await waitFor(() => expect(sent(api, item)).toEqual([[{ kind: 'photo', id: '11', decision: 'reject', reason: 'no_face' }]]));
    // A page that is closed takes its requests with it, but for those that outlive it.
    expect(api.of(decideOf(item)).map((call) => call.keepalive)).toEqual([true]);
  });

  it('refuses the words by their parts: the pressed one is ticked, the others are accepted with it, and it says so', async () => {
    const item = reviewed(1, [wordsPart('41')]);
    const { api } = open([item]);
    await card();
    await look(...words());
    await userEvent.click(screen.getByRole('button', { name: 'Reject: About and Job' }));
    const sheet = within(screen.getByRole('dialog'));
    expect(sheet.getAllByRole<HTMLInputElement>('checkbox').map((it) => it.checked)).toEqual([true, false]);
    // They were read on the card: the sheet does not say them again.
    expect(sheet.queryByText('Rain and tea')).toBeNull();
    expect(sheet.getByText(/without a tick are approved/)).toBeTruthy();
    // With nothing ticked no reason can be pressed.
    await userEvent.click(sheet.getAllByRole('checkbox')[0]!);
    expect(sheet.getByRole<HTMLButtonElement>('button', { name: /Contact details/ }).disabled).toBe(true);
    await userEvent.click(sheet.getAllByRole('checkbox')[0]!);
    await userEvent.click(sheet.getByRole('button', { name: /Contact details/ }));
    await leave();
    expect(sent(api, item)).toEqual([[{ kind: 'text', id: '41', decision: 'reject', reason: 'contact_details', pieces: { profile: true } }]]);
  });

  it('accepts no text unread with a refusal: what has no tick stands in the sheet, to be read and heard there first', async () => {
    const spoken = { position: 1, promptId: 7, question: { en: 'My voice', fa: 'صدایم' }, answer: null, voice: { durationMs: 10_000, url: 'https://cdn.test/v/1.m4a?exp=1' }, status: 'checking' as const };
    const item = reviewed(1, [wordsPart('41', { prompts: [...wordsPart('41').prompts, spoken] })]);
    const { api } = open([item]);
    await card();
    await look(words()[0]!);
    await userEvent.click(screen.getByRole('button', { name: 'Reject: About and Job' }));
    const dialog = screen.getByRole('dialog');
    const sheet = within(dialog);
    const reason = () => sheet.getByRole<HTMLButtonElement>('button', { name: /Contact details/ });
    // What was read already is not said again; what was not stands there.
    expect(sheet.queryByText('Tailor')).toBeNull();
    expect(sheet.getByText('Rain and tea')).toBeTruthy();
    expect(sheet.getByRole('button', { name: '2 texts not seen yet, 1 voice answer not heard yet' })).toBeTruthy();
    expect(reason().disabled).toBe(true);
    key('Digit1');
    expect(screen.getByRole('dialog')).toBe(dialog);
    await look(...[...dialog.querySelectorAll('[data-look^="word:"]')].map(endOf));
    expect(reason().disabled).toBe(true);
    await userEvent.click(sheet.getByRole('button', { name: '1 voice answer not heard yet' }));
    expect(document.activeElement).toBe(dialog.querySelector('audio'));
    endClip(dialog.querySelector('audio')!);
    expect(sheet.getByText('You have seen it all')).toBeTruthy();
    expect(reason().disabled).toBe(false);
    await userEvent.click(reason());
    await leave();
    expect(sent(api, item)).toEqual([[{ kind: 'text', id: '41', decision: 'reject', reason: 'contact_details', pieces: { profile: true } }]]);
  });

  it('asks for no reading of a text that is refused too', async () => {
    const item = reviewed(1, [wordsPart('41')]);
    const { api } = open([item]);
    await card();
    await userEvent.click(screen.getByRole('button', { name: 'Reject: About and Job' }));
    const sheet = within(screen.getByRole('dialog'));
    await userEvent.click(sheet.getByRole('checkbox', { name: 'A good day' }));
    expect(sheet.queryByText('Rain and tea')).toBeNull();
    await userEvent.click(sheet.getByRole('button', { name: /Contact details/ }));
    await leave();
    expect(sent(api, item)).toEqual([[{ kind: 'text', id: '41', decision: 'reject', reason: 'contact_details', pieces: { profile: true, prompts: [0] } }]]);
  });

  it('asks for words written anew to be read, though the former ones were', async () => {
    const item = reviewed(1, [wordsPart('41')]);
    const rewritten = reviewed(1, [wordsPart('42', { about: { text: 'Written again', state: 'checking' }, caught: undefined })]);
    let edited = false;
    const { api } = open([item], {
      [LIST]: () => peoplePage([edited ? rewritten : item]),
      [decideOf(item)]: (call) => {
        const answer = decided(edited ? {} : { 'text:41': { outcome: 'stale', why: 'stale', sideEffects: undefined } })(call);
        edited = true;
        return answer;
      },
    });
    await card();
    await look(...words());
    await userEvent.click(all());
    await leave();
    expect(await screen.findByText('Written again')).toBeTruthy();
    // The answer under them is as it was.
    expect(screen.getByRole('button', { name: '1 text not seen yet' })).toBeTruthy();
    expect(all().disabled).toBe(true);
    await look(words()[0]!);
    expect(all().disabled).toBe(false);
    await userEvent.click(all());
    await leave();
    expect(sent(api, item)).toEqual([[{ kind: 'text', id: '41', decision: 'approve' }], [{ kind: 'text', id: '42', decision: 'approve' }]]);
  });

  it('takes a double press for one: whoever comes next was not on the screen yet', async () => {
    // Nothing of the second one has to be looked at first: only the door waits.
    const door = reviewed(2, [doorPart('52')]);
    const { api } = open([simple(1), door, simple(3)]);
    await card();
    pictures();
    await look(shot('11'));
    await pressTwice(all());
    await card(2);
    await settle();
    await pressAt(all());
    await card(3);
    await leave();
    expect(sent(api, simple(1))).toHaveLength(1);
    expect(sent(api, door)).toHaveLength(1);
  });

  it('takes a key pressed twice at once for one, too', async () => {
    const door = reviewed(2, [doorPart('52')]);
    const { api } = open([simple(1), door]);
    await card();
    pictures();
    await look(shot('11'));
    key('KeyA');
    key('KeyA');
    await card(2);
    await leave();
    expect(sent(api, simple(1))).toHaveLength(1);
    expect(sent(api, door)).toEqual([]);
  });

  it('shows somebody once who comes again with a later page, as they are now, and walks past them', async () => {
    // A photo of theirs was decided meanwhile, which put their words at the back of the queue.
    const first = reviewed(1, [photoPart('11', 0), wordsPart('41')]);
    const again = reviewed(1, [wordsPart('41')]);
    open([first, simple(2), simple(7), simple(8)], {
      [LIST]: ({ query }) => (query['cursor'] ? peoplePage([again, simple(8)], 4) : peoplePage([first, simple(2), simple(7)], 4, 'more')),
      [decideOf(first)]: decided(),
    });
    await card(1);
    await waitFor(() => expect(part('photo:11')).toBeNull());
    for (const n of [2, 7, 8, 1]) {
      key('KeyJ');
      await card(n);
    }
    expect(screen.getAllByText('4 people waiting').length).toBeGreaterThan(0);
    await look(...words());
    await userEvent.click(all());
    await leave();
    await card(2);
    expect(screen.getAllByText('3 people waiting').length).toBeGreaterThan(0);
  });

  it('sends a new profile back with words the person reads', async () => {
    const item = reviewed(1, [doorPart('51')]);
    const { api } = open([item]);
    await card();
    await userEvent.click(screen.getByRole('button', { name: 'Not yet' }));
    const sheet = within(screen.getByRole('dialog'));
    await userEvent.click(sheet.getByRole('button', { name: 'Send' }));
    expect(sheet.getByText('Required.')).toBeTruthy();
    // A ready sentence, in the person's own language.
    await userEvent.click(await sheet.findByRole('button', { name: 'No face' }));
    await userEvent.click(sheet.getByRole('button', { name: 'Send' }));
    await leave();
    expect(sent(api, item)).toEqual([[{ kind: 'profile', id: '51', decision: 'needs_changes', reasonText: 'چهره‌ات در عکس دیده نمی‌شود.' }]]);
  });

  it('names the button that lets a new person in as it is called at that moment, and none once they were sent back', async () => {
    open([reviewed(1, [photoPart('11', 0), photoPart('12', 1), doorPart('51')])]);
    await card();
    const door = () => screen.getByRole('region', { name: 'New here' }).textContent;
    expect(door()).toContain('“All is well” lets them in');
    await userEvent.click(screen.getByRole('button', { name: 'Reject: Main photo' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /No face/ }));
    expect(all().textContent).toContain('The rest is fine');
    expect(door()).toContain('“The rest is fine” lets them in');
    await userEvent.click(screen.getByRole('button', { name: 'Not yet' }));
    const sheet = within(screen.getByRole('dialog'));
    await userEvent.click(await sheet.findByRole('button', { name: 'No face' }));
    await userEvent.click(sheet.getByRole('button', { name: 'Send' }));
    expect(door()).toContain('Sent back');
    expect(door()).not.toMatch(/lets them in/);
  });

  it('is walked by the keys: J and K to another person, R refuses the part at hand, a digit names the reason, Z takes it back', async () => {
    const item = whole();
    const { api } = open([item, simple(2)]);
    await card();
    key('KeyJ');
    await card(2);
    key('KeyK');
    await card(1);
    act(() => part('photo:12').focus());
    key('KeyR');
    expect(within(screen.getByRole('dialog')).getByText('Photo 2')).toBeTruthy();
    act(() => void fireEvent.keyDown(window, { code: 'Digit1', key: '۱' }));
    expect(within(part('photo:12')).getByText('Rejected: No face')).toBeTruthy();
    const aloud = () => document.querySelector('p[aria-live]')?.textContent;
    expect(aloud()).toMatch(/rejected/);
    key('KeyZ');
    expect(within(part('photo:12')).queryByText(/Rejected/)).toBeNull();
    // What was taken back is not read aloud as done any more.
    expect(aloud()).not.toMatch(/rejected/);
    await leave();
    expect(sent(api, item)).toEqual([]);
  });
});

describe('the face check on the card', () => {
  it('is a press of its own: yes only once its clip is there, and never with the rest', async () => {
    const item = reviewed(1, [facePart('31')], { photos: [{ id: '90', position: 0, url: 'https://cdn.test/p/90.webp', thumbUrl: 'https://cdn.test/p/90-s.webp' }] });
    let answer: (clip: Response) => void = () => undefined;
    const { api } = open([item, simple(2)], { 'POST /v1/admin/moderation/faces/31/clip': () => new Promise((resolve) => (answer = resolve)) });
    await card();
    const yes = () => screen.getByRole<HTMLButtonElement>('button', { name: /^It is them/ });
    expect(yes().disabled).toBe(true);
    key('KeyA');
    await waitFor(() => expect(api.of('POST /v1/admin/moderation/faces/31/clip')).toHaveLength(1));
    await act(async () => answer(new Response('a clip', { status: 200, headers: { 'content-type': 'video/mp4' } })));
    await waitFor(() => expect(yes().disabled).toBe(false));
    await userEvent.click(yes());
    await card(2);
    await leave();
    expect(sent(api, item)).toEqual([[{ kind: 'face', id: '31', decision: 'approve' }]]);
  });

  it('passes over whoever has only a face check waiting for an admin who may not verify, and keeps the clip locked', async () => {
    signInAs(adminWith(MOD, ['moderator']));
    const { api } = open([reviewed(1, [facePart('31')]), reviewed(2, [facePart('32'), photoPart('21')])]);
    const second = within(await card(2));
    expect(screen.queryByRole('article', { name: 'Person 1' })).toBeNull();
    expect(second.getByText(/Only a colleague who may check faces/)).toBeTruthy();
    expect(second.queryByRole('button', { name: /It is them|Not them/ })).toBeNull();
    expect(api.calls.filter((call) => call.path.endsWith('/clip'))).toEqual([]);
  });
});

describe('two helpers at once', () => {
  it('tells the second one that a part was decided meanwhile; it leaves the card, and the rest holds', async () => {
    const item = reviewed(1, [photoPart('11', 0), photoPart('12', 1)]);
    const { api } = open([item, simple(2)], { [decideOf(item)]: decided({ 'photo:11': { outcome: 'stale', why: 'already_decided', sideEffects: undefined } }) });
    await card();
    pictures();
    await look(shot('11'), shot('12'));
    await userEvent.click(all());
    await leave();
    expect(sent(api, item)).toHaveLength(1);
    expect(await screen.findByText(/already decided|decided before/i)).toBeTruthy();
    // Neither photo is judged a second time.
    expect(screen.queryByRole('article', { name: 'Person 1' })).toBeNull();
  });

  it('puts a part that was not written back before the admin, and says so', async () => {
    const item = reviewed(1, [photoPart('11', 0), photoPart('12', 1)]);
    open([item, simple(2)], { [decideOf(item)]: decided({ 'photo:12': { outcome: 'failed', sideEffects: undefined } }) });
    await card();
    pictures();
    await look(shot('11'), shot('12'));
    await userEvent.click(all());
    await leave();
    expect(await screen.findByText(/1 part was not recorded and is waiting again/)).toBeTruthy();
    key('KeyK');
    await card(1);
    expect(part('photo:12')).toBeTruthy();
    expect(part('photo:11')).toBeNull();
  });

  it('keeps everything when the answer never came: said in words, the person in their place', async () => {
    const item = simple(1);
    open([item, simple(2)], { [decideOf(item)]: () => problem(503, 'unavailable') });
    await card();
    pictures();
    await look(shot('11'));
    await userEvent.click(all());
    await card(2);
    await leave();
    await waitFor(() => expect(notices()).toMatch(/“Person 1 approved” was not recorded and is waiting again/));
    key('KeyK');
    expect(await card(1)).toBeTruthy();
  });

  it('says that somebody left meanwhile: nobody is judged', async () => {
    const item = simple(1);
    open([item, simple(2)], { [decideOf(item)]: () => problem(404, 'not_found') });
    await card();
    pictures();
    await look(shot('11'));
    await userEvent.click(all());
    await leave();
    expect(await screen.findByText(/deleted their account/)).toBeTruthy();
    expect(screen.queryByRole('article', { name: 'Person 1' })).toBeNull();
  });
});

describe('what stands around the card', () => {
  it('keeps a photo with sensitive content veiled, and unseen, until somebody chooses to look', async () => {
    open([reviewed(1, [photoPart('11', 0, { modFlags: ['nudity'] })])]);
    await card();
    pictures();
    await look(shot('11'));
    expect(all().disabled).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Show photo' }));
    await look(shot('11'));
    expect(all().disabled).toBe(false);
  });

  it('asks for the pictures of the next two before they are on the screen', async () => {
    const asked: string[] = [];
    vi.stubGlobal(
      'Image',
      class {
        set src(url: string) {
          asked.push(url);
        }
      },
    );
    open([simple(3), simple(4), simple(5), simple(6)]);
    await card(3);
    expect(asked).toEqual(['https://cdn.test/p/41-1080.webp', 'https://cdn.test/p/51-1080.webp']);
  });

  it('lets a reader look, and decide nothing', async () => {
    signInAs(reader);
    const { api } = open([reviewed(1, [photoPart('11', 0), wordsPart('41'), doorPart('51')])]);
    await card();
    expect(screen.queryByRole('button', { name: /Reject|All is well|Not yet/ })).toBeNull();
    // Nor is one named that is not theirs to press.
    expect(screen.getByRole('region', { name: 'New here' }).textContent).toBe('New here');
    pictures();
    await look(shot('11'));
    key('KeyA');
    key('KeyR');
    expect(screen.queryByRole('dialog')).toBeNull();
    await leave();
    expect(api.calls.filter((call) => call.method !== 'GET')).toEqual([]);
  });

  it('says when nobody is left, and leads to the work that waits next', async () => {
    signInAs(adminWith([...MOD, 'users.verify', 'dashboard.read'], ['moderator']));
    open([], { 'GET /v1/admin/stats/live': () => live() });
    expect(await screen.findByRole('heading', { name: 'Nobody is waiting' })).toBeTruthy();
    // The most urgent work there is; the queues this page has just emptied are not offered again.
    const next = document.querySelector<HTMLAnchorElement>('[data-slot="queue-done"] a');
    await waitFor(() => expect(document.querySelector('[data-slot="queue-done"] a')?.getAttribute('href')).toBe('/moderation/reports'));
    expect(next).toBeDefined();
  });
});
