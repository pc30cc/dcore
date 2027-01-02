import type { AdminChatPass } from '@app/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { owner, problem, renderPanel, resetPanel, signInAs, wholeText, type Handler } from './panel';
import { chatList, chatMessage, chatPage, chatPass, chatsAdmin, chatSummary, CHATS_ADMIN, detail, fullAdmin, LEO, moderatorAdmin, personApi, readOnlyAdmin, SARA } from './userFixtures';

/**
 * `/users/:id?tab=chats`: the owner walks in; for the others the door that asks why, before anything is read; then
 * the list of a person's conversations, one conversation's messages page by
 * page, and that nothing but the opening is a write.
 */

const PAGE = `/users/${SARA}?tab=chats`;
const LIST = `GET /v1/admin/users/${SARA}/chats`;
const PASS = `GET /v1/admin/users/${SARA}/chats/pass`;
const OPEN = `POST /v1/admin/users/${SARA}/chats/pass`;

/** Open for this many minutes more. */
const openFor = (minutes: number): AdminChatPass => chatPass({ until: new Date(Date.now() + minutes * 60_000).toISOString() });

/** The bubble whose body is exactly `text` (a reply's quote of it is not its body). */
const bubbleOf = (pane: HTMLElement, text: string): HTMLElement => {
  const body = Array.from(pane.querySelectorAll('p[dir="auto"]')).find((p) => p.textContent === text);
  if (!body) throw new Error(`no message ${text}`);
  return body.closest('li')!;
};
const chatPath = (id: string) => `GET /v1/admin/users/${SARA}/chats/${id}`;

const open = chatSummary('9001', { messages: { count: 12, more: false } });
const held = chatSummary('9002', {
  other: { id: 'miraaaaaaaaaa', name: 'Mira Sohrabi', status: 'active' },
  state: 'blocked',
  endedAt: '2026-11-20T09:00:00.000Z',
  endedBy: 'other',
  held: true,
  reported: true,
  source: 'request',
  messages: { count: 100, more: true },
  visibility: { subjectSeesOther: true, otherSeesSubject: false },
});
const gone = chatSummary('9003', {
  other: { id: 'goneeeeeeeeee', name: null, status: 'purged' },
  state: 'account_gone',
  endedAt: '2026-11-10T09:00:00.000Z',
  endedBy: 'system',
  lastActivityAt: null,
  messages: { count: 0, more: false },
});
const shadowed = chatSummary('9004', {
  other: { id: 'kianaaaaaaaaa', name: 'Kian', status: 'active' },
  messages: { count: 1, more: false },
  visibility: { subjectSeesOther: false, otherSeesSubject: false },
});

/** A conversation with a message of every kind the page draws. */
const thread = [
  chatMessage('100', { from: 'other', body: 'سلام، خوبی؟', at: '2026-11-24T18:00:00.000Z' }),
  chatMessage('101', { from: 'subject', body: 'Hi! All good', refId: '100', at: '2026-11-24T18:01:00.000Z' }),
  chatMessage('102', { from: 'subject', body: 'Call me at 0912 000 0000', at: '2026-11-25T09:00:00.000Z', unsentAt: '2026-11-25T09:02:00.000Z', flags: ['risky'] }),
  chatMessage('103', { from: 'subject', kind: 'unsend', body: null, refId: '102', at: '2026-11-25T09:02:00.000Z' }),
  chatMessage('104', { from: 'other', body: null, flags: ['body_removed'], unsentAt: '2026-11-25T09:05:00.000Z', at: '2026-11-25T09:04:00.000Z' }),
  chatMessage('105', { from: 'other', kind: 'image', body: null, refId: '701', at: '2026-11-25T10:00:00.000Z' }),
  chatMessage('106', { from: 'subject', kind: 'voice', body: null, refId: '702', at: '2026-11-25T10:01:00.000Z' }),
  chatMessage('107', { from: 'other', kind: 'gif', body: 'tenor:12345', at: '2026-11-25T10:02:00.000Z' }),
  chatMessage('108', { from: 'other', kind: 'call', body: null, refId: '77', at: '2026-11-25T11:00:00.000Z', call: { kind: 'audio', outcome: 'completed', durationSeconds: 192 } }),
  chatMessage('109', { from: 'subject', kind: 'call', body: null, refId: '78', at: '2026-11-25T11:30:00.000Z', call: { kind: 'video', outcome: 'missed', durationSeconds: 0 } }),
  chatMessage('110', { from: 'subject', kind: 'reaction', body: '❤️', refId: '107', at: '2026-11-25T12:00:00.000Z' }),
  chatMessage('111', { from: 'other', kind: 'reaction', body: '', refId: '101', at: '2026-11-25T12:01:00.000Z' }),
  chatMessage('112', { from: 'other', kind: 'unsend', flags: ['hidden'], body: null, refId: '104', at: '2026-11-25T12:02:00.000Z' }),
  chatMessage('113', { from: 'subject', kind: 'like_note', body: 'Love this photo', refId: '55', at: '2026-11-25T13:00:00.000Z', shadowed: true }),
  chatMessage('114', { from: 'other', body: 'Still there?', at: '2026-11-25T14:05:00.000Z', pending: true }),
];

const REQUESTS = `GET /v1/admin/users/${SARA}/chat-requests`;
const requests = [
  {
    id: '7002',
    direction: 'received',
    other: { id: 'omidaaaaaaaaa', name: 'Omid Karimi', status: 'active' },
    status: 'accepted',
    sentAt: '2026-11-20T08:00:00.000Z',
    decidedAt: '2026-11-20T09:00:00.000Z',
    body: 'Hi, I liked your photos',
    conversationId: '9001',
  },
  {
    id: '7001',
    direction: 'sent',
    other: { id: 'ninaaaaaaaaaa', name: 'Nina', status: 'active' },
    status: 'declined',
    sentAt: '2026-11-18T08:00:00.000Z',
    decidedAt: '2026-11-19T08:00:00.000Z',
    body: 'سلام، وقت داری؟',
    conversationId: null,
  },
];

/** The chats, open to this admin for a while yet, unless a test answers the pass otherwise. */
function chatsApi(extra: Record<string, Handler> = {}) {
  return personApi({
    [PASS]: () => openFor(20),
    [REQUESTS]: () => ({ items: requests, nextCursor: null }),
    [LIST]: (call) => (call.query.cursor ? chatList([shadowed]) : chatList([open, held, gone], 'next-chats')),
    [chatPath('9001')]: () => chatPage(open, thread),
    [chatPath('9002')]: () => chatPage(held, [chatMessage('200', { body: 'Held message' })]),
    [chatPath('9003')]: () => chatPage(gone, []),
    ...extra,
  });
}

/** What was read of the chats themselves (the pass says only whether they are open). */
const readsOf = (api: ReturnType<typeof chatsApi>) => api.calls.filter((call) => /\/chats|\/chat-requests/.test(call.path) && !call.path.endsWith('/chats/pass'));

beforeEach(() => {
  resetPanel();
  signInAs(chatsAdmin);
});

describe('the private chats: who may come here', () => {
  it('is a part of the person’s page, and its old address leads there', async () => {
    const { router } = renderPanel(`/users/${SARA}/chats?c=9001`, chatsApi());
    expect(await screen.findByRole('tab', { name: 'Chats', selected: true })).toBeTruthy();
    expect(router.state.location.pathname + router.state.location.search).toBe(`${PAGE}&c=9001`);
    expect(await screen.findByText('Still there?')).toBeTruthy();
  });

  it('is refused to a moderator, a support agent and an admin without users.chats, and reads nothing', async () => {
    for (const me of [moderatorAdmin, readOnlyAdmin, fullAdmin]) {
      signInAs(me);
      const api = chatsApi();
      const { unmount } = renderPanel(`${PAGE}&c=9001`, api);
      // Their page opens on its first part, and has no such tab.
      expect(await screen.findByRole('tab', { name: 'Profile', selected: true })).toBeTruthy();
      expect(screen.queryByRole('tab', { name: 'Chats' })).toBeNull();
      expect(api.calls.filter((call) => call.path.includes('/chat'))).toHaveLength(0);
      unmount();
    }
  });

  it('names an unknown person, and asks for no pass', async () => {
    const api = personApi({ 'GET /v1/admin/users/zzzzzzzzzzzzz': () => problem(404, 'not_found') });
    renderPanel('/users/zzzzzzzzzzzzz/chats?c=9001', api);
    expect(await screen.findByRole('heading', { name: 'No such person' })).toBeTruthy();
    expect(within(screen.getByRole('main')).getByRole('link', { name: 'People' }).getAttribute('href')).toBe('/users');
    expect(api.calls.filter((call) => call.path.includes('/chat'))).toHaveLength(0);
  });
});

describe('the private chats: the door', () => {
  const HOUR = 3_600_000;
  const report = { id: '801', reason: 'harassment' as const, at: new Date(Date.now() - 5 * HOUR).toISOString(), open: true };
  // Both lie so near that they are told in hours at any time of the day: «two days ago» would hang on when Tehran's midnight was.
  const ticket = { id: '55', category: 'safety' as const, at: new Date(Date.now() - 7 * HOUR).toISOString(), open: false };

  /** Closed until the pass is given; then every read is answered as long as it lasts. */
  function shut(why: Partial<AdminChatPass>, extra: Record<string, Handler> = {}) {
    let pass = chatPass(why);
    const guarded =
      (answer: Handler): Handler =>
      (call) =>
        pass.until === null ? problem(403, 'forbidden', { reason: 'chat_pass_needed' }) : answer(call);
    return {
      api: chatsApi({
        [PASS]: () => pass,
        [OPEN]: () => {
          pass = { ...pass, until: new Date(Date.now() + 30 * 60_000).toISOString() };
          return [201, pass];
        },
        [LIST]: guarded(() => chatList([open, held])),
        [chatPath('9001')]: guarded(() => chatPage(open, thread)),
        [REQUESTS]: guarded(() => ({ items: requests, nextCursor: null })),
        ...extra,
      }),
      close: () => {
        pass = { ...pass, until: null };
      },
    };
  }

  it('says that opening is written down before anything is read, and opens for the complaint chosen', async () => {
    const { api } = shut({ reports: [report], tickets: [ticket] });
    const user = userEvent.setup();
    renderPanel(PAGE, api);
    expect(await screen.findByRole('heading', { name: 'Opening the chats is written down.' })).toBeTruthy();
    expect(screen.getByText('Your name, the time and the reason stay in the audit log. They are open to you alone, for 30 minutes.')).toBeTruthy();
    // Only this person's own complaints and requests, each with when and whether it is still open.
    const reasons = within(screen.getByRole('group', { name: 'Why do you open them?' }));
    expect(reasons.getAllByRole('radio').map((radio) => radio.closest('label')!.textContent)).toEqual(['Complaint: Harassment5 hours ago · still open', 'Support request: Safety7 hours ago · closed']);
    const go = screen.getByRole<HTMLButtonElement>('button', { name: 'Open the chats' });
    expect(go.disabled).toBe(true);
    expect(readsOf(api)).toHaveLength(0);
    await user.click(reasons.getByText('Complaint: Harassment'));
    await user.click(go);
    expect(await screen.findByRole('list', { name: 'Private chats' })).toBeTruthy();
    expect(api.of(OPEN).map((call) => call.body)).toEqual([{ why: 'report', ref: '801' }]);
    expect(screen.getByText(/^Open to you until .+\. It was written down\.$/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open the chats' })).toBeNull();
  });

  it('has the one reason there is already chosen: a single press opens them', async () => {
    const { api } = shut({ tickets: [ticket] });
    renderPanel(PAGE, api);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Open the chats' }));
    await screen.findByRole('list', { name: 'Private chats' });
    expect(api.of(OPEN)[0]!.body).toEqual({ why: 'ticket', ref: '55' });
  });

  it('chooses the complaint or the request an admin comes from', async () => {
    const { api } = shut({ reports: [report], tickets: [ticket] });
    const { router } = renderPanel('/', api);
    await router.navigate(PAGE, { state: { opens: 'ticket-55' } });
    const go = await screen.findByRole<HTMLButtonElement>('button', { name: 'Open the chats' });
    expect(screen.getByRole<HTMLInputElement>('radio', { name: /^Support request/ }).checked).toBe(true);
    expect(go.disabled).toBe(false);
  });

  it('stays shut when nothing opens them, and says what would', async () => {
    const { api } = shut({});
    renderPanel(PAGE, api);
    expect(await screen.findByText('These chats cannot be opened now')).toBeTruthy();
    expect(screen.getByText('Only a complaint about this person or a support request of theirs opens them.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open the chats' })).toBeNull();
    expect(readsOf(api)).toHaveLength(0);
  });

  it('asks the owner nothing: looking opens them, and is written down by itself', async () => {
    signInAs({ ...owner, permissions: CHATS_ADMIN });
    const { api, close } = shut({ mayWrite: true, reports: [report] });
    renderPanel(`${PAGE}&c=9001`, api);
    expect(await screen.findByText('Still there?')).toBeTruthy();
    expect(api.of(OPEN).map((call) => call.body)).toEqual([{ why: 'reason' }]);
    expect(screen.queryByRole('group', { name: 'Why do you open them?' })).toBeNull();
    expect(screen.queryByText(/^Open to you until/)).toBeNull();
    // The half hour ends under their eyes: open again at once, and nothing is asked.
    close();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(api.of(OPEN)).toHaveLength(2));
    expect(await screen.findByText('Still there?')).toBeTruthy();
    expect(screen.queryByText('Your time is up: the chats are closed again.')).toBeNull();
  });

  it('says it when the owner could not be let in, and tries again when asked', async () => {
    signInAs({ ...owner, permissions: CHATS_ADMIN });
    let fail = true;
    let pass = chatPass({ mayWrite: true });
    const api = chatsApi({ [PASS]: () => pass, [OPEN]: () => (fail ? problem(429, 'rate_limited') : [201, (pass = { ...openFor(30), mayWrite: true })]) });
    renderPanel(PAGE, api);
    await screen.findByText('Too many requests. Wait a minute and try again.');
    expect(readsOf(api)).toHaveLength(0);
    fail = false;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('list', { name: 'Private chats' })).toBeTruthy();
    expect(api.of(OPEN)).toHaveLength(2);
  });

  it('keeps the door shut and says why when the server refuses the reason', async () => {
    const { api } = shut({ reports: [report] }, { [OPEN]: () => problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '/ref', code: 'closed_long_ago', message: 'x' }] }) });
    renderPanel(PAGE, api);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Open the chats' }));
    expect(await screen.findByText('This one was closed long ago.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Opening the chats is written down.' })).toBeTruthy();
    expect(readsOf(api)).toHaveLength(0);
  });

  it('closes by itself when the server refuses a read, and forgets what was read', async () => {
    const { api, close } = shut({ reports: [report] });
    const user = userEvent.setup();
    renderPanel(PAGE, api);
    await user.click(await screen.findByRole('button', { name: 'Open the chats' }));
    await user.click(await screen.findByRole('link', { name: /Leo Brandt/ }));
    expect(await screen.findByText('Still there?')).toBeTruthy();
    // The half hour ends.
    close();
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByRole('heading', { name: 'Opening the chats is written down.' })).toBeTruthy();
    expect(screen.queryByText('Still there?')).toBeNull();
    // And it says why they are gone from the screen.
    expect(await screen.findByText('Your time is up: the chats are closed again.')).toBeTruthy();
    // Opened again, the list is read again: nothing stayed in the page's memory.
    const before = api.of(LIST).length;
    await user.click(screen.getByRole('button', { name: 'Open the chats' }));
    await screen.findByRole('list', { name: 'Private chats' });
    expect(api.of(LIST).length).toBeGreaterThan(before);
  });
});

describe('the private chats: the list', () => {
  it('shows each conversation with whom, when it last moved, how many messages, and what is not usual about it', async () => {
    renderPanel(PAGE, chatsApi());
    const list = await screen.findByRole('list', { name: 'Private chats' });
    const rows = within(list).getAllByRole('link');
    expect(rows).toHaveLength(3);
    const first = rows[0]!;
    expect(within(first).getByText('Leo Brandt')).toBeTruthy();
    expect(first.textContent).toMatch(/ · 12 messages/);
    // A talk that goes on needs no word for it, and nobody reads an id.
    expect(within(first).queryByText('Open')).toBeNull();
    expect(within(first).queryByText(LEO)).toBeNull();
    expect(screen.queryByText('There may be a few more new messages than counted here.')).toBeNull();
    // A blocked one with a hold, a complaint about it, begun before a match, over a hundred messages; hidden-from marks only while open.
    const second = rows[1]!;
    for (const mark of ['Blocked', 'Legal hold', 'Began before a match', 'Complaint']) expect(within(second).getByText(mark), mark).toBeTruthy();
    expect(second.textContent).toContain('100+ messages');
    expect(within(second).queryByText('Not shown to the other person')).toBeNull();
    // The other person's account is gone: no name, no messages.
    const third = rows[2]!;
    expect(within(third).getByText('Deleted account')).toBeTruthy();
    expect(within(third).getByText('An account was closed')).toBeTruthy();
    expect(third.textContent).toContain('No messages yet');
    expect(within(first).queryByText('Complaint')).toBeNull();
    // Nothing is open yet.
    expect(screen.getByText('Choose a conversation')).toBeTruthy();
    expect(rows.every((row) => row.getAttribute('aria-current') === null)).toBe(true);
  });

  it('says once, at its head, that all of them are kept for the law when the person themself is under a hold', async () => {
    const all = [chatSummary('9001', { held: true }), chatSummary('9006', { other: { id: 'ninaaaaaaaaaa', name: 'Nina', status: 'active' }, held: true })];
    renderPanel(
      `${PAGE}&c=9001`,
      chatsApi({ [`GET /v1/admin/users/${SARA}`]: () => detail({ heldNow: true }), [LIST]: () => chatList(all), [chatPath('9001')]: () => chatPage(all[0]!, []) }),
    );
    expect(within(await screen.findByRole('list', { name: 'Private chats' })).getAllByRole('link')).toHaveLength(2);
    await screen.findByRole('region', { name: /^Conversation with/ });
    expect(screen.getAllByText('Legal hold')).toHaveLength(1);
    expect(within(screen.getByRole('list', { name: 'Private chats' })).queryByText('Legal hold')).toBeNull();
  });

  it('loads the next page with the cursor and marks a conversation hidden either way while it is open', async () => {
    const api = chatsApi();
    const user = userEvent.setup();
    renderPanel(PAGE, api);
    await user.click(await screen.findByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('Kian')).toBeTruthy();
    expect(api.of(LIST).filter((call) => call.query.cursor).map((call) => call.query)).toEqual([{ limit: '20', cursor: 'next-chats' }]);
    const row = screen.getByText('Kian').closest('a')!;
    expect(within(row).getByText('Not shown to the other person')).toBeTruthy();
    expect(within(row).getByText('Not shown to this person')).toBeTruthy();
    expect(row.textContent).toContain('1 message');
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('says when there is no conversation, and shows no empty conversation pane beside it', async () => {
    renderPanel(PAGE, chatsApi({ [LIST]: () => chatList([]) }));
    expect(await screen.findByText('No conversations')).toBeTruthy();
    expect(screen.queryByText('Choose a conversation')).toBeNull();
  });

  it('says when messages not saved yet could not all be counted, and gives such a count as a lower bound', async () => {
    const short = chatSummary('9005', { messages: { count: 3, more: false }, countComplete: false });
    renderPanel(PAGE, chatsApi({ [LIST]: () => chatList([open, short], null, { streamComplete: false }) }));
    expect(await screen.findByText('There may be a few more new messages than counted here.')).toBeTruthy();
    expect(screen.getByText(/ · At least 3 messages$/)).toBeTruthy();
    expect(screen.getByText(/ · 12 messages$/)).toBeTruthy();
  });

  it('shows the empty list for a person without conversations whatever the URL names, and reads no conversation', async () => {
    const api = chatsApi({ [LIST]: () => chatList([]) });
    renderPanel(`${PAGE}&c=9001`, api);
    const empty = await screen.findByText('No conversations');
    // Not hidden below `lg` (where the conversation would replace the list), and no pane beside it.
    expect(empty.closest('.max-lg\\:hidden')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Messages' })).toBeNull();
    expect(screen.queryByText('Choose a conversation')).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.of(chatPath('9001'))).toHaveLength(0);
  });

  it('reads an open conversation only once the list has answered', async () => {
    let answer: (value: unknown) => void = () => undefined;
    const held = new Promise((resolve) => {
      answer = resolve;
    });
    const api = chatsApi({ [LIST]: () => held });
    renderPanel(`${PAGE}&c=9001`, api);
    await waitFor(() => expect(api.of(LIST).length).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.of(chatPath('9001'))).toHaveLength(0);
    answer(chatList([open]));
    expect(await screen.findByText('Still there?')).toBeTruthy();
    expect(api.of(chatPath('9001')).length).toBeGreaterThan(0);
  });

  it('offers a retry when the list cannot be read', async () => {
    let fail = true;
    const api = chatsApi({ [LIST]: () => (fail ? problem(429, 'rate_limited') : chatList([open])) });
    const user = userEvent.setup();
    renderPanel(PAGE, api);
    expect(await screen.findByText('Too many requests. Wait a minute and try again.')).toBeTruthy();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Leo Brandt')).toBeTruthy();
  });
});

describe('the private chats: a conversation', () => {
  it('opens from the list into the URL and draws every kind of message on its sender’s side', async () => {
    const api = chatsApi();
    const user = userEvent.setup();
    const { router } = renderPanel(PAGE, api);
    await user.click(await screen.findByRole('link', { name: /Leo Brandt/ }));
    expect(router.state.location.search).toBe('?tab=chats&c=9001');
    const pane = await screen.findByRole('region', { name: 'Messages' });
    expect(api.of(chatPath('9001')).every((call) => call.query.limit === '50' && call.query.cursor === undefined)).toBe(true);
    expect(screen.getByRole('link', { name: /Leo Brandt/, current: true })).toBeTruthy();

    // The person whose page it is at the end, the other at the start; mixed-direction bodies keep their own direction.
    const theirs = bubbleOf(pane, 'سلام، خوبی؟');
    const mine = bubbleOf(pane, 'Hi! All good');
    expect(theirs.className).toContain('justify-start');
    expect(mine.className).toContain('justify-end');
    expect(within(mine).getByText('Sara Ahmadi')).toBeTruthy();
    expect(within(theirs).getByText('Leo Brandt')).toBeTruthy();
    // A reply quotes the message it answers, in the quote's own direction.
    expect(within(mine).getByText('Reply')).toBeTruthy();
    expect(within(mine).getByText('سلام، خوبی؟').getAttribute('dir')).toBe('auto');

    // An unsent message keeps its text while it exists, marked with when; once removed, a placeholder.
    const unsent = within(pane).getByText('Call me at 0912 000 0000').closest('li')!;
    expect(within(unsent).getByText(/^Unsent /)).toBeTruthy();
    expect(within(unsent).getByText('Flagged')).toBeTruthy();
    expect(within(pane).getByText('Unsent; the text was deleted')).toBeTruthy();
    expect(within(pane).queryByText('Text removed')).toBeNull();
    expect(within(pane).getByText(wholeText('Sara Ahmadi took back a message'))).toBeTruthy();
    expect(within(pane).getByText('The team hid a message')).toBeTruthy();

    // A photo or a voice that carries no file (an older API) is named; a GIF the media host does not serve is its id.
    expect(within(pane).getByText('Photo')).toBeTruthy();
    expect(within(pane).getByText('Voice message')).toBeTruthy();
    expect(pane.querySelector('img, audio, video')).toBeNull();
    // A photo's or a voice message's reference is its upload, not a message it answers.
    expect(within(within(pane).getByText('Photo').closest('li')!).queryByText('Reply')).toBeNull();
    expect(within(within(pane).getByText('Voice message').closest('li')!).queryByText('Reply')).toBeNull();
    expect(within(pane).getByText('tenor:12345').getAttribute('dir')).toBe('ltr');

    // Calls and reactions are lines between the bubbles.
    expect(within(pane).getByText(wholeText('Voice call from Leo Brandt (3:12)'))).toBeTruthy();
    expect(within(pane).getByText(wholeText('Video call from Sara Ahmadi (missed)'))).toBeTruthy();
    expect(within(pane).getByText(wholeText('Sara Ahmadi reacted ❤️'))).toBeTruthy();
    expect(within(pane).getByText(wholeText('Leo Brandt removed a reaction'))).toBeTruthy();

    // A like note, a message sent while shadowbanned, one not stored yet.
    const note = within(pane).getByText('Love this photo').closest('li')!;
    expect(within(note).getByText('Like note')).toBeTruthy();
    expect(within(note).getByText('Sent while hidden')).toBeTruthy();
    expect(within(within(pane).getByText('Still there?').closest('li')!).getByText(/Just sent/)).toBeTruthy();

    // A day heading for each day; the oldest page says so.
    expect(within(pane).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Nov 24, 2026', 'Nov 25, 2026']);
    expect(within(pane).getByText('No older messages.')).toBeTruthy();
  });

  afterEach(() => vi.unstubAllGlobals());

  it('shows photos and GIFs as they are, plays a voice when asked, and says when a file is gone', async () => {
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:file', revokeObjectURL: () => undefined }));
    const media = (id: string) => `GET /v1/admin/users/${SARA}/chats/9001/media/${id}`;
    const api = chatsApi({
      [chatPath('9001')]: () =>
        chatPage(open, [
          chatMessage('700', { from: 'other', kind: 'image', body: null, refId: '801', photo: { width: 1200, height: 900 } }),
          chatMessage('701', { from: 'other', kind: 'image', body: null, refId: '802', photo: { width: 900, height: 1200 } }),
          chatMessage('702', { from: 'subject', kind: 'voice', body: null, refId: '803', voice: { durationMs: 12_000 } }),
          chatMessage('703', { from: 'other', kind: 'gif', body: 'tenor:12345', gif: { url: 'https://media.example.test/gif/12345/anim', width: 200, height: 100 } }),
        ]),
      [media('700')]: () => new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/webp' } }),
      [media('701')]: () => problem(404, 'not_found'),
      [media('702')]: () => new Response(new Uint8Array([1]), { headers: { 'content-type': 'audio/mp4' } }),
    });
    renderPanel(`${PAGE}&c=9001`, api);
    const pane = await screen.findByRole('region', { name: 'Messages' });
    expect((await within(pane).findByAltText('Photo from the conversation')).getAttribute('src')).toMatch(/^blob:/);
    expect(await within(pane).findByText('The file is no longer there')).toBeTruthy();
    expect(within(pane).getByAltText('GIF from the conversation').getAttribute('src')).toBe('https://media.example.test/gif/12345/anim');
    // A voice is read when it is asked for.
    expect(within(pane).getByText('Voice message, 0:12')).toBeTruthy();
    expect(api.of(media('702'))).toHaveLength(0);
    await userEvent.setup().click(within(pane).getByRole('button', { name: 'Listen' }));
    expect((await within(pane).findByLabelText('Recording')).getAttribute('src')).toMatch(/^blob:/);
  });

  it('shows the header: the other person linked to their own page, its state and dates', async () => {
    renderPanel(`${PAGE}&c=9002`, chatsApi());
    const section = await screen.findByRole('region', { name: 'Conversation with Mira Sohrabi' });
    const name = within(section).getByRole('heading', { level: 2 });
    expect(within(name).getByRole('link').getAttribute('href')).toBe('/users/miraaaaaaaaaa');
    expect(within(section).getByText('Legal hold')).toBeTruthy();
    expect(within(section).getByText('Blocked')).toBeTruthy();
    expect(within(section).getByText(/The other person ended it on Nov 20, 2026/)).toBeTruthy();
    expect(await within(section).findByText('Held message')).toBeTruthy();
  });

  it('does not link a purged person, and names the retention rule without saying that anything was deleted', async () => {
    renderPanel(`${PAGE}&c=9003`, chatsApi({ [chatPath('9003')]: () => chatPage({ ...gone, state: 'unmatched', retentionDays: 7 }, []) }));
    const section = await screen.findByRole('region', { name: 'Conversation with Deleted account' });
    expect(await within(section).findByText('No messages are kept. The messages of an ended conversation are erased 7 days after it ends.')).toBeTruthy();
    expect(within(section).queryByText(/were deleted/)).toBeNull();
    expect(within(within(section).getByRole('heading', { level: 2 })).queryByRole('link')).toBeNull();
  });

  it('draws a view-once photo as a card only, with its opened and deleted states, and quotes it by name', async () => {
    const api = chatsApi({
      [chatPath('9001')]: () =>
        chatPage(open, [
          chatMessage('600', { from: 'other', kind: 'image', body: null, refId: '801', flags: ['view_once'], at: '2026-11-25T10:00:00.000Z' }),
          chatMessage('601', { from: 'subject', kind: 'image', body: null, refId: '802', flags: ['view_once', 'view_once_opened', 'view_once_cleared'], at: '2026-11-25T10:01:00.000Z' }),
          chatMessage('602', { from: 'subject', body: 'What was that?', refId: '600', at: '2026-11-25T10:02:00.000Z' }),
        ]),
    });
    renderPanel(`${PAGE}&c=9001`, api);
    const pane = await screen.findByRole('region', { name: 'Messages' });
    const cards = await within(pane).findAllByTestId('view-once');
    expect(cards.map((card) => card.textContent)).toEqual(['View-once photo (never shown here)', 'View-once photo (never shown here)']);
    expect(within(pane).queryByText('Photo')).toBeNull();
    expect(pane.querySelector('img, audio, video')).toBeNull();
    // The card says it is view-once; the flags say what became of it.
    const unopened = cards[0]!.closest('li')!;
    expect(within(unopened).queryByText('View once')).toBeNull();
    expect(within(unopened).queryByText('Opened')).toBeNull();
    const cleared = cards[1]!.closest('li')!;
    expect(within(cleared).getByText('Opened')).toBeTruthy();
    expect(within(cleared).getByText('File deleted')).toBeTruthy();
    // A reply to one quotes it by name, never its file.
    const reply = bubbleOf(pane, 'What was that?');
    expect(within(reply).getByText('Reply')).toBeTruthy();
    expect(within(reply).getByText('View-once photo (never shown here)')).toBeTruthy();
  });

  it('pages older messages on top with the cursor, and reads the newest page again on refresh', async () => {
    const newest = [chatMessage('500', { body: 'Newest page', at: '2026-11-25T10:00:00.000Z' })];
    const older = [chatMessage('400', { body: 'Older page', at: '2026-11-25T09:00:00.000Z' })];
    const api = chatsApi({ [chatPath('9001')]: (call) => (call.query.cursor ? chatPage(open, older) : chatPage(open, newest, { nextCursor: 'older-1' })) });
    const user = userEvent.setup();
    renderPanel(`${PAGE}&c=9001`, api);
    expect(await screen.findByText('Newest page')).toBeTruthy();
    expect(screen.queryByText('No older messages.')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Load older messages' }));
    expect(await screen.findByText('Older page')).toBeTruthy();
    expect(api.of(chatPath('9001')).filter((call) => call.query.cursor).map((call) => call.query)).toEqual([{ limit: '50', cursor: 'older-1' }]);
    const bodies = Array.from(screen.getByRole('region', { name: 'Messages' }).querySelectorAll('p[dir="auto"]'), (p) => p.textContent);
    expect(bodies).toEqual(['Older page', 'Newest page']);
    expect(screen.getByText('No older messages.')).toBeTruthy();

    const reads = api.of(chatPath('9001')).length;
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(api.of(chatPath('9001')).length).toBe(reads + 1));
    expect(api.of(chatPath('9001')).at(-1)!.query).toEqual({ limit: '50' });
    expect(await screen.findByText('Newest page')).toBeTruthy();
    expect(screen.queryByText('Older page')).toBeNull();
  });

  it('says when messages not saved yet could not all be read, on whichever page it happened', async () => {
    const api = chatsApi({
      [chatPath('9001')]: (call) =>
        call.query.cursor ? chatPage(open, [chatMessage('50', { body: 'Older page' })], { conversation: null, stream: 'partial' }) : chatPage(open, thread.slice(0, 2), { nextCursor: 'older-1' }),
    });
    const user = userEvent.setup();
    renderPanel(`${PAGE}&c=9001`, api);
    expect(await screen.findByText('Hi! All good')).toBeTruthy();
    expect(screen.queryByText('Some new messages could not be read yet. Refresh in a moment.')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Load older messages' }));
    expect(await screen.findByText('Older page')).toBeTruthy();
    expect(screen.getByText('Some new messages could not be read yet. Refresh in a moment.')).toBeTruthy();
    // The header stays the newest page's (an older page carries none).
    expect(screen.getByRole('region', { name: 'Conversation with Leo Brandt' })).toBeTruthy();
  });

  it('goes on through pages that stopped early while messages wait to be saved, never saying there are none', async () => {
    const api = chatsApi({
      [chatPath('9001')]: (call) =>
        call.query.cursor === 'cut-2'
          ? chatPage(open, [chatMessage('40', { body: 'Waiting since this morning', pending: true })], { conversation: null })
          : call.query.cursor === 'cut-1'
            ? chatPage(open, [], { conversation: null, stream: 'backlog', nextCursor: 'cut-2' })
            : chatPage(open, [], { stream: 'backlog', nextCursor: 'cut-1' }),
    });
    const user = userEvent.setup();
    renderPanel(`${PAGE}&c=9001`, api);
    const notice = 'There are many messages, so they come in parts. Load older messages for the rest.';
    expect(await screen.findByText(notice)).toBeTruthy();
    expect(screen.queryByText('No messages in this conversation.')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Load older messages' }));
    await waitFor(() => expect(api.of(chatPath('9001')).some((call) => call.query.cursor === 'cut-1')).toBe(true));
    expect(screen.queryByText('No messages in this conversation.')).toBeNull();
    await user.click(await screen.findByRole('button', { name: 'Load older messages' }));
    expect(await screen.findByText('Waiting since this morning')).toBeTruthy();
    expect(screen.queryByText(notice)).toBeNull();
    expect(screen.getByText('No older messages.')).toBeTruthy();
  });

  it('names a conversation that is not this person’s, with the way back', async () => {
    renderPanel(`${PAGE}&c=9999`, chatsApi({ [chatPath('9999')]: () => problem(404, 'not_found', { detail: 'No such conversation.' }) }));
    expect(await screen.findByText('This conversation was not found.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'All conversations' }).getAttribute('href')).toBe(PAGE);
  });

  it('ignores a conversation id in the URL that is not one', async () => {
    const api = chatsApi();
    renderPanel(`${PAGE}&c=abc`, api);
    expect(await screen.findByText('Choose a conversation')).toBeTruthy();
    expect(api.calls.some((call) => /\/chats\/\w+$/.test(call.path) && !call.path.endsWith('/pass'))).toBe(false);
  });
});

describe('the private chats: a pure read', () => {
  it('lists the message requests the person sent and received, with their state and text, and opens an accepted one’s conversation', async () => {
    const api = chatsApi();
    const user = userEvent.setup();
    const { router } = renderPanel(PAGE, api);
    const list = await screen.findByRole('list', { name: 'Messages before a match' });
    const [accepted, declined] = within(list).getAllByRole('listitem');
    expect(within(accepted!).getByText('From')).toBeTruthy();
    expect(within(accepted!).getByText('Accepted')).toBeTruthy();
    expect(within(accepted!).getByText('Hi, I liked your photos')).toBeTruthy();
    expect(within(declined!).getByText('To')).toBeTruthy();
    expect(within(declined!).getByText('Declined')).toBeTruthy();
    expect(within(declined!).getByRole('link', { name: 'Nina' }).getAttribute('href')).toBe('/users/ninaaaaaaaaaa');
    expect(within(declined!).queryByRole('link', { name: 'Open the conversation' })).toBeNull();
    await user.click(within(accepted!).getByRole('link', { name: 'Open the conversation' }));
    await waitFor(() => expect(router.state.location.search).toBe('?tab=chats&c=9001'));
    expect(api.of(REQUESTS).every((call) => call.method === 'GET')).toBe(true);
  });

  it('has no empty box for a person without messages before a match', async () => {
    const api = chatsApi({ [REQUESTS]: () => ({ items: [], nextCursor: null }) });
    renderPanel(PAGE, api);
    await screen.findByRole('list', { name: 'Private chats' });
    await waitFor(() => expect(api.of(REQUESTS).length).toBeGreaterThan(0));
    expect(screen.queryByRole('button', { name: /^Messages before a match/ })).toBeNull();
  });

  it('sends only GETs, and nothing on hover or focus', async () => {
    const api = chatsApi();
    const user = userEvent.setup();
    renderPanel(PAGE, api);
    const rows = within(await screen.findByRole('list', { name: 'Private chats' })).getAllByRole('link');
    const before = api.calls.length;
    for (const row of rows) {
      await user.hover(row);
      fireEvent.focus(row);
    }
    expect(api.calls.length).toBe(before);
    await user.click(rows[0]!);
    await screen.findByText('Still there?');
    await user.click(screen.getByRole('link', { name: /Mira Sohrabi/ }));
    await screen.findByText('Held message');
    expect(api.calls.length).toBeGreaterThan(before);
    expect(api.calls.every((call) => call.method === 'GET')).toBe(true);
  });
});

describe('the private chats: Persian, phones', () => {
  it('speaks Persian right to left, in Persian digits, with the back arrow mirrored', async () => {
    renderPanel(`${PAGE}&c=9001`, chatsApi(), { locale: 'fa' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Sara Ahmadi' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'گفتگوها', selected: true })).toBeTruthy();
    expect(document.documentElement.dir).toBe('rtl');
    // The messages are read once the list has answered.
    expect(await screen.findByText(wholeText('تماس صوتی از طرف Leo Brandt (۳:۱۲)'))).toBeTruthy();
    const pane = screen.getByRole('region', { name: 'پیام‌ها' });
    expect(within(pane).getByText('عکس')).toBeTruthy();
    expect(within(pane).getByText('پیام قدیمی‌تری نیست.')).toBeTruthy();
    // A Latin name in a Persian sentence is isolated.
    const line = within(pane).getByText(wholeText('Sara Ahmadi پیامی را پس گرفت'));
    expect(Array.from(line.querySelectorAll('bdi'), (bdi) => bdi.textContent)).toEqual(['Sara Ahmadi']);
    const list = screen.getByRole('list', { name: 'گفتگوهای خصوصی' });
    expect(list.textContent).toContain('۱۲ پیام');
    expect(list.textContent).toContain('بیش از ۱۰۰ پیام');
    const back = screen.getByRole('link', { name: 'همه‌ی گفتگوها' });
    expect(back.querySelector('svg')?.getAttribute('class')).toContain('lucide-arrow-right');
  });

  it('shows the conversation alone below the wide layout, with the way back, and the list alone without one', async () => {
    const { router } = renderPanel(`${PAGE}&c=9001`, chatsApi());
    await screen.findByRole('region', { name: 'Messages' });
    const list = await screen.findByRole('list', { name: 'Private chats' });
    expect(list.closest('.max-lg\\:hidden')).toBeTruthy();
    const back = screen.getByRole('link', { name: 'All conversations' });
    expect(back.className).toContain('lg:hidden');
    await userEvent.setup().click(back);
    expect(router.state.location.search).toBe('?tab=chats');
    expect(screen.getByRole('list', { name: 'Private chats' }).closest('.max-lg\\:hidden')).toBeNull();
    // Back on the list, the focus is on the row that was open.
    await waitFor(() => expect(document.activeElement?.getAttribute('data-chat')).toBe('9001'));
  });
});
