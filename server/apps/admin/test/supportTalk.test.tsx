import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { en } from '../src/i18n/locales/en';
import { signedOut } from '../src/lib/session';
import { sentAlready } from '../src/lib/support';
import { resetToastsForTests } from '../src/lib/toast';
import { page } from './moderationFixtures';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, type Handler } from './panel';
import { agent, detailOf, ME, messageOf, MINA, NIKA, reader, replyOf, SUPPORT, summaryOf, TAGS } from './supportFixtures';

/**
 * `/support/:id`: the talk with one person. What was said, the team's notes
 * apart from it; the answer with its ready answers, its draft that is kept
 * and sent once however often it is tried; its end, and the next person who
 * waits without going back to the list; who this is beside it (on a phone
 * behind their name); its changes with their rev; what a reader, a closed
 * talk and an erased account do not offer.
 */

beforeEach(() => {
  resetPanel();
  resetToastsForTests();
  signInAs(agent);
});

const TALK = 'GET /v1/admin/tickets/12';
const SEND = 'POST /v1/admin/tickets/12/messages';
const CHANGE = 'PATCH /v1/admin/tickets/12';

const REPLIES = [
  replyOf('503', { title: 'General thanks', category: null, sort: 0, body: { tr: 'Teşekkürler {name}!' } }),
  replyOf('501', { sort: 1 }),
  replyOf('502', { title: 'Account help', category: 'account', sort: 2, body: { fa: 'سلام {name}، تنظیمات حساب را ببینید.' } }),
];

function talkApi(handlers: Record<string, Handler> = {}, detail = detailOf('12')) {
  return fakeApi({
    [TALK]: () => detail,
    'GET /v1/admin/support/tags': () => ({ items: TAGS }),
    'GET /v1/admin/support/agents': () => ({ items: [ME] }),
    'GET /v1/admin/support/replies': () => ({ items: REPLIES }),
    'GET /v1/admin/tickets': () => page([]),
    ...handlers,
  });
}

const sent = (body: Record<string, unknown>, extra: Partial<ReturnType<typeof summaryOf>> = {}) => ({
  ticket: summaryOf('12', { status: body['close'] ? 'closed' : 'answered', dueAt: undefined, waitingSince: undefined, rev: 4, ...extra }),
  message: { id: '900', kind: body['kind'] ?? 'message', author: { kind: 'staff', admin: ME }, body: body['body'], at: '2026-11-29T10:00:00.000Z' },
  sideEffects: 'done',
});
const answered: Handler = (call) => sent(call.body as Record<string, unknown>);
const changed: Handler = (call) => {
  const { rev: _rev, ...body } = call.body as Record<string, unknown> & { rev: number };
  return { ticket: summaryOf('12', { rev: 4, ...(body['status'] === undefined || body['status'] === 'open' ? {} : { dueAt: undefined, waitingSince: undefined }), ...body, assignee: null }), sideEffects: 'done' };
};

const main = () => within(screen.getByRole('main'));
const thread = () => within(main().getByRole('region', { name: 'Conversation' }));
const field = () => main().getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
const openTalk = async (api: ReturnType<typeof fakeApi>, path: Parameters<typeof renderPanel>[0] = '/support/12', options: Parameters<typeof renderPanel>[2] = {}) => {
  const view = renderPanel(path, api, options);
  await main().findByRole('region', { name: options.locale === 'fa' ? 'گفتگو' : 'Conversation' });
  return view;
};
const bodies = (api: ReturnType<typeof fakeApi>) => api.of(SEND).map((call) => call.body as Record<string, unknown>);
const pressMenu = async (user: ReturnType<typeof userEvent.setup>, item: string) => {
  await user.click(main().getByRole('button', { name: 'More' }));
  await user.click(await screen.findByRole('menuitem', { name: item }));
};

describe('a talk', () => {
  it('reads from the oldest to the newest by day, each side its own person, and a note in amber that only the team reads', async () => {
    await openTalk(talkApi());
    expect(main().getByRole('heading', { level: 1, name: 'Charged twice' })).toBeTruthy();
    const items = thread().getAllByRole('listitem');
    expect(items.map((item) => item.querySelector('p')?.textContent)).toEqual(['I was charged twice for the monthly plan.', 'We are looking into it.', 'Checked the store: one refund pending.']);
    // One day: one head, and the time alone in each bubble.
    expect(thread().getAllByRole('heading', { level: 2 })).toHaveLength(1);
    expect(items[0]!.querySelector('time')?.textContent).not.toMatch(/2026/);
    // Of two people the side says whose it is: only a screen reader is told by name.
    expect(within(items[0]!).getByText('Nika Rahimi').closest('.sr-only')).not.toBeNull();
    expect(within(items[1]!).getByText('A former admin').closest('.sr-only')).not.toBeNull();
    // The note: amber, dashed, with its lock and its author's name for everybody.
    const note = items[2]!.querySelector('.border-dashed')!;
    expect(note.className).toContain('bg-warning-soft');
    expect(within(items[2]!).getByText('Team only').querySelector('svg')).not.toBeNull();
    expect(within(items[2]!).getByText('Mina Karimi').closest('.sr-only')).toBeNull();
    // The page's one gradient action is Send, and the bar over the page ends with what the talk is about.
    expect(document.querySelectorAll('main .bg-brand-gradient')).toHaveLength(1);
    expect(main().getByRole('button', { name: 'Send' }).className).toContain('bg-brand-gradient');
    expect(within(screen.getByRole('navigation', { name: 'Where you are' })).getByText('Charged twice').closest('li')!.getAttribute('aria-current')).toBe('page');
  });

  it('names who of the team wrote each answer once more than one person answers', async () => {
    await openTalk(talkApi({ 'GET /v1/admin/support/agents': () => ({ items: [ME, MINA] }) }));
    await waitFor(() => expect(thread().getByText('A former admin').closest('.sr-only')).toBeNull());
  });

  it('says beside it who this is: their plan, what they bought last, what else they asked, and what was done', async () => {
    const user = userEvent.setup();
    await openTalk(talkApi());
    const person = main().getByRole('heading', { level: 2, name: 'Nika Rahimi' }).closest('section')!;
    expect(within(person).getByText('age 34 · Woman · Tehran')).toBeTruthy();
    expect(within(person).getByText('Plan').parentElement?.textContent).toMatch(/^PlanPlusRenews /);
    expect(within(person).getByText('Last purchase').parentElement?.textContent).toMatch(/Plus/);
    expect(within(person).getByRole('link', { name: 'Nika Rahimi' }).getAttribute('href')).toBe(`/users/${NIKA}`);
    const others = main().getByRole('heading', { level: 2, name: 'Their other requests' }).closest('section')!;
    expect(within(others).getByRole('link').getAttribute('href')).toBe('/support/90');
    const facts = main().getByRole('heading', { level: 2, name: 'This request' }).closest('section')!;
    expect(within(facts).getByText('Cafe Bazaar')).toBeTruthy();
    expect(within(facts).getByText('Persian')).toBeTruthy();
    // What was done with it is folded, and names who did it and whom it was given to.
    expect(screen.queryByText('System replied')).toBeNull();
    await user.click(main().getByRole('button', { name: 'History' }));
    expect(screen.getByText('System replied')).toBeTruthy();
    const update = screen.getByText('Mina Karimi changed assignee and tags').closest('li')!;
    expect(within(update).getByText('With Mina Karimi')).toBeTruthy();
  });

  it('says of the last purchase when it waits or its money went back, and no amount where nothing was kept', async () => {
    const last = detailOf('12').lastPurchase!;
    const told = async (purchase: Partial<typeof last>) => {
      const view = await openTalk(talkApi({}, detailOf('12', { lastPurchase: { ...last, ...purchase } })));
      const text = main().getByText('Last purchase').parentElement!.textContent;
      view.unmount();
      resetPanel();
      signInAs(agent);
      return text;
    };
    // One that went as it should has its amount and no word on how it stands.
    const well = await told({});
    expect(well).toContain('249,000');
    expect(well).not.toContain(en['purchaseState.active']);
    const waits = await told({ state: 'pending' });
    expect(waits).toContain(en['purchaseState.pending']);
    expect(waits).toContain('249,000');
    const back = await told({ state: 'revoked', paid: { micros: '0', currency: 'IRR', estimated: false } });
    expect(back).toContain(en['purchaseState.revoked']);
    expect(back).not.toMatch(/\b0\b/);
  });

  it('offers beside it only what the admin’s role covers', async () => {
    // Support itself: no gift, no private chats, the purchase named without its page.
    const view = await openTalk(talkApi());
    expect(main().queryByRole('button', { name: 'Give a gift' })).toBeNull();
    expect(main().queryByRole('link', { name: 'Their private chats' })).toBeNull();
    expect(document.querySelector('a[href^="/revenue/purchases"]')).toBeNull();
    view.unmount();
    resetPanel();
    signInAs(adminWith([...SUPPORT, 'users.gift', 'users.chats', 'billing.read'], ['admin']));
    const api = talkApi({ 'GET /v1/admin/plans': () => ({ items: [] }) });
    const user = userEvent.setup();
    const { router } = await openTalk(api);
    expect(main().getByRole('link', { name: /Plus/ }).getAttribute('href')).toBe('/revenue/purchases/700');
    expect(main().getByRole('button', { name: 'Give a gift' })).toBeTruthy();
    // This request is the reason their chats may be opened for, and it goes with the press.
    await user.click(main().getByRole('link', { name: 'Their private chats' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/users/${NIKA}`));
    expect(router.state.location.search).toBe('?tab=chats');
    expect(router.state.location.state).toEqual({ opens: 'ticket-12' });
  });

  it('on a phone holds all of that behind the person’s name', async () => {
    const user = userEvent.setup();
    await openTalk(talkApi());
    await user.click(main().getByRole('button', { name: /^Nika Rahimi/ }));
    const sheet = await screen.findByRole('dialog', { name: 'About this talk' });
    expect(within(sheet).getByText('Last purchase')).toBeTruthy();
    expect(within(sheet).getByRole('combobox', { name: 'Topic' })).toBeTruthy();
    // What they wrote over it stands whole there: the bar cuts it short.
    expect(within(sheet).getByRole('heading', { level: 2, name: 'Charged twice' })).toBeTruthy();
  });

  it('reads older messages when asked, from the page’s cursor', async () => {
    const api = talkApi(
      { 'GET /v1/admin/tickets/12/messages': () => page([{ id: '200', kind: 'message', author: { kind: 'user' }, body: 'The very first message', at: '2026-11-28T08:00:00.000Z' }]) },
      detailOf('12', { messagesCursor: 'm1' }),
    );
    await openTalk(api);
    await userEvent.setup().click(main().getByRole('button', { name: 'Load older' }));
    expect(await thread().findByText('The very first message')).toBeTruthy();
    expect(thread().getAllByRole('listitem')[0]!.textContent).toContain('The very first message');
    expect(api.of('GET /v1/admin/tickets/12/messages')[0]!.query['cursor']).toBe('m1');
  });

  it('asks nothing of the API for an address that is not a request number', async () => {
    const api = talkApi();
    renderPanel('/support/abc', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'This request was not found' })).toBeTruthy();
    expect(api.calls.filter((call) => call.path.startsWith('/v1/admin/tickets/'))).toHaveLength(0);
  });

  it('reads in Persian', async () => {
    await openTalk(talkApi(), '/support/12', { locale: 'fa' });
    expect(main().getByText('فقط برای تیم', { selector: '[data-slot="badge"]' })).toBeTruthy();
    expect(main().getByRole('textbox', { name: 'پیام' }).getAttribute('placeholder')).toBe('پاسخ به Nika Rahimi');
  });
});

describe('an answer', () => {
  it('goes with a client id and no rev, empties the field, and keeps the id for another try after a failure', async () => {
    let fail = true;
    const written = messageOf('900', { author: { kind: 'staff', admin: ME }, body: 'The second charge is refunded.', at: '2026-11-29T10:00:00.000Z' });
    const api = talkApi({
      [TALK]: () => (fail ? detailOf('12') : detailOf('12', { status: 'answered', dueAt: undefined, waitingSince: undefined, rev: 4, messages: [written, ...detailOf('12').messages] })),
      [SEND]: (call) => (fail ? problem(503, 'service_unavailable') : answered(call)),
    });
    const user = userEvent.setup();
    await openTalk(api);
    // The panel reads English, this person Persian: which language to write in is said.
    expect(field().getAttribute('placeholder')).toBe('Answer Nika Rahimi, in Persian');
    await user.type(field(), 'The second charge is refunded.');
    await user.click(main().getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(bodies(api)).toHaveLength(1));
    await waitFor(() => expect(field().value).toBe('The second charge is refunded.'));
    fail = false;
    await user.click(main().getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(field().value).toBe(''));
    // The talk itself shows it: no notice over it, only a word for a screen reader.
    expect(await thread().findByText('The second charge is refunded.')).toBeTruthy();
    expect(main().getAllByRole('status').some((it) => it.textContent === 'Sent.' && it.className.includes('sr-only'))).toBe(true);
    const [first, second] = bodies(api);
    expect(first).toMatchObject({ body: 'The second charge is refunded.', kind: 'message' });
    expect(first!['rev']).toBeUndefined();
    expect(first!['close']).toBeUndefined();
    expect(second!['clientId']).toBe(first!['clientId']);
  });

  it('is sent with Ctrl or ⌘ and Enter, and the send button says so', async () => {
    const api = talkApi({ [SEND]: answered });
    const user = userEvent.setup();
    await openTalk(api);
    expect(main().getByRole('button', { name: 'Send' }).getAttribute('title')).toMatch(/^Send with /);
    fireEvent.keyDown(field(), { key: 'Enter', ctrlKey: true });
    expect(bodies(api)).toHaveLength(0);
    await user.type(field(), 'Done.');
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(bodies(api)).toHaveLength(0);
    fireEvent.keyDown(field(), { key: 'Enter', metaKey: true });
    await waitFor(() => expect(bodies(api)).toHaveLength(1));
  });

  it('can be a note for the team, on the amber of the notes, never with a close; after it the answer is back', async () => {
    const api = talkApi({ [SEND]: (call) => sent(call.body as Record<string, unknown>, { status: 'open' }) });
    const user = userEvent.setup();
    await openTalk(api);
    await user.type(field(), 'Half an answer');
    await user.click(main().getByRole('button', { name: 'Note' }));
    expect(field().value).toBe('');
    expect(field().getAttribute('placeholder')).toBe('A note only the team sees');
    expect(field().className).toContain('bg-warning-soft');
    expect(main().queryByRole('group', { name: 'Ready answers' })).toBeNull();
    await user.type(field(), 'Refund asked at the store.');
    expect(main().queryByRole('button', { name: 'Send and close' })).toBeNull();
    await user.click(main().getByRole('button', { name: 'Add note' }));
    await waitFor(() => expect(bodies(api)[0]).toMatchObject({ kind: 'note', body: 'Refund asked at the store.' }));
    expect(bodies(api)[0]!['close']).toBeUndefined();
    // Each has a draft of its own.
    await waitFor(() => expect(field().value).toBe('Half an answer'));
  });

  it('keeps what was changed when another try is answered with the earlier text the first one sent', async () => {
    let calls = 0;
    const api = talkApi({
      [SEND]: () => {
        calls += 1;
        // The first answer is lost; the second try finds the message the first one wrote.
        return calls === 1 ? problem(503, 'service_unavailable') : sent({ body: 'Refunded.' });
      },
    });
    const user = userEvent.setup();
    await openTalk(api);
    await user.type(field(), 'Refunded.');
    await user.click(main().getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(calls).toBe(1));
    await waitFor(() => expect(field().disabled).toBe(false));
    await user.type(field(), ' Sorry for the wait.');
    await user.click(main().getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('An earlier form of this message had been sent; what you changed is still here.')).toBeTruthy();
    expect(field().value).toBe('Refunded. Sorry for the wait.');
    // It goes as a new message (a new client id), not as the same one again.
    await user.click(main().getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(calls).toBe(3));
    const ids = bodies(api).map((body) => body['clientId']);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it('that was changed goes as its own message and closes with it when a send and close finds its earlier text sent and the request left open', async () => {
    // The route's rule: a client id used before answers its message; it closes only another try of that same text on the current rev.
    const server = { rev: 3, status: 'open' as 'open' | 'answered' | 'closed', written: [] as { id: string; clientId: string; body: string }[] };
    const answer = (message: { id: string; body: string }) => ({
      ticket: summaryOf('12', { status: server.status, rev: server.rev, dueAt: undefined, waitingSince: undefined }),
      message: { id: message.id, kind: 'message', author: { kind: 'staff', admin: ME }, body: message.body, at: '2026-11-29T10:00:00.000Z' },
      sideEffects: 'done',
    });
    const api = talkApi({
      [TALK]: () =>
        detailOf('12', {
          rev: server.rev,
          status: server.status,
          messages: [...server.written.map((m) => messageOf(m.id, { author: { kind: 'staff', admin: ME }, body: m.body, at: '2026-11-29T10:00:00.000Z' })).reverse(), ...detailOf('12').messages],
        }),
      [SEND]: (call) => {
        const body = call.body as { body: string; clientId: string; close?: boolean; rev?: number };
        const earlier = server.written.find((m) => m.clientId === body.clientId);
        if (earlier) {
          if (body.close && server.status !== 'closed' && earlier.body === body.body) {
            if (body.rev !== server.rev) return problem(409, 'conflict', { reason: 'ticket_changed' });
            server.status = 'closed';
            server.rev += 1;
          }
          return answer(earlier);
        }
        if (body.close && body.rev !== server.rev) return problem(409, 'conflict', { reason: 'ticket_changed' });
        const message = { id: String(904 + server.written.length), clientId: body.clientId, body: body.body };
        server.written.push(message);
        server.rev += 1;
        server.status = body.close ? 'closed' : 'answered';
        // The first plain Send is written, but its answer is lost.
        return server.written.length === 1 ? problem(503, 'service_unavailable') : answer(message);
      },
    });
    const user = userEvent.setup();
    const { router } = await openTalk(api);
    await user.type(field(), 'Hello');
    await user.click(main().getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(server.written).toHaveLength(1));
    await waitFor(() => expect(field().disabled).toBe(false));
    // The admin changes the draft and sends and closes: the earlier text is there, the request is not closed by it.
    await user.type(field(), ', here is the fix.');
    await user.click(main().getByRole('button', { name: 'Send and close' }));
    expect(await screen.findByText('An earlier form of this message had been sent; what you changed is still here.')).toBeTruthy();
    expect(server.status).toBe('answered');
    expect(field().value).toBe('Hello, here is the fix.');
    expect(router.state.location.pathname).toBe('/support/12');
    // Send and close again: what was changed is written as a new message and closes the request.
    await user.click(main().getByRole('button', { name: 'Send and close' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/support'));
    expect(server.written.map((m) => m.body)).toEqual(['Hello', 'Hello, here is the fix.']);
    expect(server.status).toBe('closed');
    const [first, second, third] = bodies(api);
    expect(second).toMatchObject({ body: 'Hello, here is the fix.', close: true, rev: 3, clientId: first!['clientId'] });
    expect(third).toMatchObject({ body: 'Hello, here is the fix.', close: true, rev: 4 });
    expect(third!['clientId']).not.toBe(first!['clientId']);
  });

  it('that should have closed the request but left it open stays there, and is not called closed', async () => {
    const api = talkApi({ [SEND]: (call) => sent({ ...(call.body as Record<string, unknown>), close: false }) });
    const user = userEvent.setup();
    const { router } = await openTalk(api);
    await user.type(field(), 'Done.');
    await user.click(main().getByRole('button', { name: 'Send and close' }));
    await waitFor(() => expect(field().value).toBe(''));
    expect(screen.queryByText(/and closed\.$/)).toBeNull();
    expect(router.state.location.pathname).toBe('/support/12');
  });

  it('is kept when a send and close found the request changed; it is read again, and the next try names its new rev', async () => {
    let moved = false;
    // Meanwhile another admin wrote the same words: not this admin's message, so the draft was not sent.
    const fresh = detailOf('12', { rev: 5, messages: [messageOf('905', { author: { kind: 'staff', admin: MINA }, body: 'Done.' }), ...detailOf('12').messages] });
    const api = talkApi({
      [TALK]: () => (moved ? fresh : detailOf('12')),
      [SEND]: (call) => {
        if (!moved) {
          moved = true;
          return problem(409, 'conflict', { reason: 'ticket_changed' });
        }
        return sent(call.body as Record<string, unknown>, { rev: 6 });
      },
    });
    const user = userEvent.setup();
    const { router } = await openTalk(api);
    await user.type(field(), 'Done.');
    await user.click(main().getByRole('button', { name: 'Send and close' }));
    expect(await screen.findByText('It changed meanwhile and was reloaded. Check it and try again.')).toBeTruthy();
    expect(field().value).toBe('Done.');
    await user.click(main().getByRole('button', { name: 'Send and close' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/support'));
    const [first, second] = bodies(api);
    expect(first).toMatchObject({ body: 'Done.', close: true, rev: 3 });
    expect(second).toMatchObject({ body: 'Done.', close: true, rev: 5 });
    expect(second!['clientId']).toBe(first!['clientId']);
  });

  it('goes from the field when the request read again holds it as sent (its first answer was lost), and what follows is a new one', async () => {
    let moved = false;
    const api = talkApi({
      [TALK]: () =>
        moved
          ? detailOf('12', { rev: 4, status: 'answered', messages: [messageOf('904', { author: { kind: 'staff', admin: ME }, body: 'Refunded.', at: '2026-11-29T10:00:00.000Z' }), ...detailOf('12').messages] })
          : detailOf('12'),
      [SEND]: (call) => {
        if (!moved) {
          // The plain Send was written but its answer never came; the send and close after it carries the rev read before.
          moved = true;
          return problem(409, 'conflict', { reason: 'ticket_changed' });
        }
        return sent(call.body as Record<string, unknown>, { status: 'answered' });
      },
    });
    const user = userEvent.setup();
    await openTalk(api);
    await user.type(field(), 'Refunded.');
    await user.click(main().getByRole('button', { name: 'Send and close' }));
    expect(await screen.findByText('This message had been sent before; the request is still open.')).toBeTruthy();
    expect(field().value).toBe('');
    expect(await thread().findByText('Refunded.')).toBeTruthy();
    // The next message is a new one: a new client id, never the same send again.
    await user.type(field(), 'Anything else?');
    await user.click(main().getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(bodies(api)).toHaveLength(2));
    const [first, second] = bodies(api);
    expect(second).toMatchObject({ body: 'Anything else?' });
    expect(second!['clientId']).not.toBe(first!['clientId']);
  });

  it('is kept with its client id when the same words of this admin were in the talk before it was first sent', async () => {
    let moved = false;
    const earlier = messageOf('880', { author: { kind: 'staff', admin: ME }, body: 'Refunded.', at: '2026-11-29T08:30:00.000Z' });
    const before = detailOf('12', { messages: [messageOf('881', { body: 'Not yet.', at: '2026-11-29T08:40:00.000Z' }), earlier, ...detailOf('12').messages] });
    // The person wrote again meanwhile (the page's rev is stale); this admin's newest reply is still the earlier one.
    const after = detailOf('12', { rev: 5, messages: [messageOf('882', { body: 'Still nothing.', at: '2026-11-29T10:00:00.000Z' }), ...before.messages] });
    const api = talkApi({
      [TALK]: () => (moved ? after : before),
      [SEND]: (call) => {
        if (!moved) {
          moved = true;
          return problem(409, 'conflict', { reason: 'ticket_changed' });
        }
        return sent(call.body as Record<string, unknown>, { rev: 6 });
      },
    });
    const user = userEvent.setup();
    await openTalk(api);
    await user.type(field(), 'Refunded.');
    await user.click(main().getByRole('button', { name: 'Send and close' }));
    expect(await screen.findByText('It changed meanwhile and was reloaded. Check it and try again.')).toBeTruthy();
    expect(field().value).toBe('Refunded.');
    expect(await thread().findByText('Still nothing.')).toBeTruthy();
    await user.click(main().getByRole('button', { name: 'Send and close' }));
    await waitFor(() => expect(bodies(api)).toHaveLength(2));
    const [first, second] = bodies(api);
    expect(second).toMatchObject({ body: 'Refunded.', close: true, rev: 5 });
    expect(second!['clientId']).toBe(first!['clientId']);
  });

  it('that was sent already goes from the field when the request was closed meanwhile, and nothing calls it open', async () => {
    let moved = false;
    const api = talkApi({
      [TALK]: () =>
        moved
          ? detailOf('12', { rev: 5, status: 'closed', messages: [messageOf('904', { author: { kind: 'staff', admin: ME }, body: 'Refunded.', at: '2026-11-29T10:00:00.000Z' }), ...detailOf('12').messages] })
          : detailOf('12'),
      [SEND]: () => {
        moved = true;
        return problem(409, 'conflict', { reason: 'ticket_closed' });
      },
      [CHANGE]: (call) => {
        moved = false;
        return changed(call);
      },
    });
    const user = userEvent.setup();
    await openTalk(api);
    await user.type(field(), 'Refunded.');
    await user.click(main().getByRole('button', { name: 'Send and close' }));
    // The refusal says it was closed; the field is gone with it, and its words are in the talk.
    expect(await screen.findByText('This request is closed. Reopen it to reply.')).toBeTruthy();
    expect(await main().findByRole('button', { name: 'Reopen' })).toBeTruthy();
    expect(main().queryByRole('textbox', { name: 'Message' })).toBeNull();
    expect(screen.queryByText('This message had been sent before; the request is still open.')).toBeNull();
    // Open again, nothing of it is left to be sent a second time.
    await user.click(main().getByRole('button', { name: 'Reopen' }));
    expect((await main().findByRole<HTMLTextAreaElement>('textbox', { name: 'Message' })).value).toBe('');
  });

  it('already sent by this admin is told from the same words by another, or an older one of their own', () => {
    const none = new Set<string>();
    const mine = messageOf('2', { author: { kind: 'staff', admin: ME }, body: 'Done.' });
    expect(sentAlready({ messages: [mine] }, 'message', 'Done.', ME.id, none)).toBe(true);
    expect(sentAlready({ messages: [messageOf('3', { author: { kind: 'staff', admin: MINA }, body: 'Done.' })] }, 'message', 'Done.', ME.id, none)).toBe(false);
    // Only the newest of this admin's messages counts; a note is not a reply.
    expect(sentAlready({ messages: [messageOf('4', { author: { kind: 'staff', admin: ME }, body: 'Later.' }), mine] }, 'message', 'Done.', ME.id, none)).toBe(false);
    expect(sentAlready({ messages: [{ ...mine, kind: 'note' }] }, 'message', 'Done.', ME.id, none)).toBe(false);
    expect(sentAlready(undefined, 'message', 'Done.', ME.id, none)).toBe(false);
    // The talk held it before this draft was first sent: the same words sent earlier, not this draft.
    expect(sentAlready({ messages: [mine] }, 'message', 'Done.', ME.id, new Set(['2']))).toBe(false);
  });
});

describe('what is not sent yet', () => {
  const twoTalks = () => talkApi({ 'GET /v1/admin/tickets/13': () => detailOf('13', { subject: 'Another one' }) });

  it('still stands there after a look at another talk, each with its own, and nowhere in the browser’s storage', async () => {
    const user = userEvent.setup();
    const { router } = await openTalk(twoTalks());
    await user.type(field(), 'Half an answer');
    await act(() => router.navigate('/support/13'));
    await main().findByRole('heading', { level: 1, name: 'Another one' });
    expect(field().value).toBe('');
    await act(() => router.navigate('/support/12'));
    await main().findByRole('heading', { level: 1, name: 'Charged twice' });
    expect(field().value).toBe('Half an answer');
    expect(JSON.stringify([{ ...window.localStorage }, { ...window.sessionStorage }, router.state.location])).not.toContain('Half an answer');
  });

  it('goes when the admin signs out, and is not another admin’s', async () => {
    const user = userEvent.setup();
    const view = await openTalk(twoTalks());
    await user.type(field(), 'Half an answer');
    act(() => signedOut());
    view.unmount();
    signInAs(agent);
    const again = await openTalk(twoTalks());
    expect(field().value).toBe('');
    await user.type(field(), 'Mine');
    again.unmount();
    // The session only ran out: signed in again, the words are still theirs, and theirs alone.
    act(() => signedOut('expired'));
    signInAs({ ...agent, id: '77' });
    const other = await openTalk(twoTalks());
    expect(field().value).toBe('');
    other.unmount();
    signInAs(agent);
    await openTalk(twoTalks());
    expect(field().value).toBe('Mine');
  });
});

describe('the ready answers', () => {
  const row = () => within(main().getByRole('group', { name: 'Ready answers' }));

  it('write themselves with one press, in the person’s language and with their name; those of the topic stand first', async () => {
    const user = userEvent.setup();
    await openTalk(talkApi());
    // The request is about payments: its own answers, then those of every topic; the others are behind the search.
    expect((await row().findAllByRole('button')).map((button) => button.textContent)).toEqual(['Refund steps', 'General thanks', 'All answers']);
    await user.click(row().getByRole('button', { name: 'Refund steps' }));
    expect(field().value).toBe('سلام Nika Rahimi، وجه ظرف سه روز بازگردانده می‌شود.');
    expect(field().getAttribute('lang')).toBe('fa');
    await waitFor(() => expect(document.activeElement).toBe(field()));
  });

  it('go in where the cursor is, or in place of what is selected', async () => {
    const user = userEvent.setup();
    await openTalk(talkApi());
    await user.type(field(), 'Hello. Bye.');
    await row().findByRole('button', { name: 'Refund steps' });
    field().setSelectionRange(6, 6);
    fireEvent.click(row().getByRole('button', { name: 'Refund steps' }));
    expect(field().value).toBe('Hello.سلام Nika Rahimi، وجه ظرف سه روز بازگردانده می‌شود. Bye.');
  });

  it('say when one is not ready in the person’s language, and which one was written', async () => {
    const user = userEvent.setup();
    await openTalk(talkApi());
    await user.click(await row().findByRole('button', { name: 'General thanks' }));
    expect(field().value).toBe('Teşekkürler Nika Rahimi!');
    expect(await main().findByText('This answer is not ready in Persian; it was written in Turkish.')).toBeTruthy();
    expect(field().getAttribute('lang')).toBe('tr');
    // Changed by hand, it is the admin's own text.
    await user.type(field(), '.');
    expect(main().queryByText(/^This answer is not ready in Persian/)).toBeNull();
  });

  it('are all behind the search, those of other topics too, found by a word of their text', async () => {
    const user = userEvent.setup();
    await openTalk(talkApi());
    await user.click(await row().findByRole('button', { name: 'All answers' }));
    const dialog = await screen.findByRole('dialog', { name: 'Ready answers' });
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(3);
    // The list has the focus: a phone's keyboard does not come over the answers.
    expect(document.activeElement?.tagName).not.toBe('INPUT');
    // The one that is not in their language says which one it would write in.
    expect(within(within(dialog).getByRole('button', { name: /^General thanks/ })).getByText('Turkish')).toBeTruthy();
    await user.type(within(dialog).getByRole('textbox'), 'تنظیمات');
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(1);
    await user.click(within(dialog).getByRole('button', { name: /^Account help/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(field().value).toBe('سلام Nika Rahimi، تنظیمات حساب را ببینید.');
  });

  it('are offered to be made where there are none, to those who may', async () => {
    const none = () => talkApi({ 'GET /v1/admin/support/replies': () => ({ items: [] }) });
    const view = await openTalk(none());
    expect((await main().findByRole('link', { name: 'Make a ready answer' })).getAttribute('href')).toBe('/support/settings');
    view.unmount();
    resetPanel();
    signInAs(adminWith(['support.read', 'support.write'], ['custom']));
    const api = none();
    await openTalk(api);
    await waitFor(() => expect(api.of('GET /v1/admin/support/replies').length).toBeGreaterThan(0));
    expect(main().queryByRole('link', { name: 'Make a ready answer' })).toBeNull();
  });

  it('leave the answer possible when they cannot be read', async () => {
    const api = talkApi({ 'GET /v1/admin/support/replies': () => problem(500, 'internal'), [SEND]: answered });
    const user = userEvent.setup();
    await openTalk(api);
    await user.type(field(), 'Done.');
    await user.click(main().getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(bodies(api)).toHaveLength(1));
  });
});

describe('the end of a talk', () => {
  const omid = summaryOf('21', { user: { id: 'omidddddddddd', name: 'Omid Rad', status: 'active' } });
  const lale = summaryOf('22', { user: { id: 'laleeeeeeeeee', name: 'Lale Aydin', status: 'active' } });

  it('«Send and close» names the rev it was read at and goes straight to the next person who waits', async () => {
    const api = talkApi({ [SEND]: answered, 'GET /v1/admin/tickets': () => page([summaryOf('12'), omid, lale]), 'GET /v1/admin/tickets/21': () => detailOf('21', { ...omid, subject: 'Lost my photos' }) });
    const user = userEvent.setup();
    const { router } = await openTalk(api);
    await user.type(field(), 'Done.');
    await user.click(main().getByRole('button', { name: 'Send and close' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/support/21'));
    expect(bodies(api)[0]).toMatchObject({ body: 'Done.', kind: 'message', close: true, rev: 3 });
    expect(await main().findByRole('heading', { level: 1, name: 'Lost my photos' })).toBeTruthy();
    expect((await screen.findAllByRole('status')).some((it) => it.textContent.includes('Sent to Nika Rahimi and closed.'))).toBe(true);
    expect(field().value).toBe('');
  });

  it('goes on in the list the talk was opened from, and once nobody there waits, with the whole queue', async () => {
    const inTag = [summaryOf('12'), lale];
    const api = talkApi({ [SEND]: answered, 'GET /v1/admin/tickets': (call) => page(call.query['tag'] === '2' ? inTag : [summaryOf('12'), omid, lale]) });
    const { router } = renderPanel('/', api);
    await act(() => router.navigate('/support/12', { state: { from: '?tag=2' } }));
    // Not the first of the whole queue: the next of that list, and the way back is that list.
    await waitFor(() => expect(main().getByRole('link', { name: 'Next person' }).getAttribute('href')).toBe('/support/22'));
    expect(main().getByRole('link', { name: 'Back to Requests' }).getAttribute('href')).toBe('/support?tag=2');
    inTag.pop();
    await userEvent.setup().type(field(), 'x');
    fireEvent.keyDown(field(), { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(main().getAllByRole('link', { name: /Next person/ })[0]!.getAttribute('href')).toBe('/support/21'));
  });

  it('with nobody left goes back to the list it came from', async () => {
    const api = talkApi({ [SEND]: answered });
    const { router } = renderPanel('/', api);
    await act(() => router.navigate('/support/12', { state: { from: '?view=mine' } }));
    const user = userEvent.setup();
    await user.type(await main().findByRole('textbox', { name: 'Message' }), 'Done.');
    await user.click(main().getByRole('button', { name: 'Send and close' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/support'));
    expect(router.state.location.search).toBe('?view=mine');
  });

  it('an empty field closes alone; then the next person stands there, first to be pressed', async () => {
    let closed = false;
    const api = talkApi({
      [TALK]: () => (closed ? detailOf('12', { status: 'closed', closedReason: 'staff', closedAt: '2026-11-29T11:00:00.000Z', dueAt: undefined, waitingSince: undefined, rev: 4 }) : detailOf('12')),
      [CHANGE]: (call) => {
        closed = true;
        return changed(call);
      },
      'GET /v1/admin/tickets': () => page([omid]),
    });
    const user = userEvent.setup();
    await openTalk(api);
    expect(main().queryByRole('button', { name: 'Send and close' })).toBeNull();
    await user.click(main().getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(api.of(CHANGE)[0]!.body).toEqual({ rev: 3, status: 'closed' }));
    const next = await main().findByRole('link', { name: /^Next person\s*Omid Rad/ });
    expect(next.getAttribute('href')).toBe('/support/21');
    await waitFor(() => expect(document.activeElement).toBe(next));
    expect(main().getByText('This talk is closed.')).toBeTruthy();
    // No notice over the talk for what the talk itself shows.
    expect(screen.queryByText('Saved.', { selector: ':not(.sr-only)' })).toBeNull();
  });

  it('says so when nobody else waits', async () => {
    await openTalk(talkApi({}, detailOf('12', { status: 'answered', dueAt: undefined, waitingSince: undefined })));
    expect(await main().findByText('Nobody else is waiting.')).toBeTruthy();
    expect(main().getByRole('link', { name: 'Back to the requests' }).getAttribute('href')).toBe('/support');
  });

  it('a refused change reads the request again and says why', async () => {
    let reads = 0;
    const api = talkApi({
      [TALK]: () => {
        reads += 1;
        return detailOf('12');
      },
      [CHANGE]: () => problem(409, 'conflict', { reason: 'ticket_changed' }),
    });
    await openTalk(api);
    const before = reads;
    await userEvent.setup().click(main().getByRole('button', { name: 'Close' }));
    expect(await screen.findByText('It changed meanwhile and was reloaded. Check it and try again.')).toBeTruthy();
    await waitFor(() => expect(reads).toBeGreaterThan(before));
  });

  it('a closed one waits for Reopen before an answer, not before a note', async () => {
    const api = talkApi({ [CHANGE]: changed }, detailOf('12', { status: 'closed', dueAt: undefined, waitingSince: undefined, closedAt: '2026-11-29T11:00:00.000Z', closedReason: 'user', rev: 5 }));
    const user = userEvent.setup();
    await openTalk(api);
    // Its head says who closed it, once; no bare "Closed" beside it.
    const head = within(main().getByRole('heading', { level: 1 }).parentElement!);
    expect(head.getAllByText('Closed by them')).toHaveLength(1);
    expect(head.queryByText('Closed')).toBeNull();
    expect(main().queryByRole('textbox', { name: 'Message' })).toBeNull();
    await user.click(main().getByRole('button', { name: 'Note' }));
    expect(field().getAttribute('placeholder')).toBe('A note only the team sees');
    // One Reopen; it stays while a note is written.
    expect(main().getAllByRole('button', { name: 'Reopen' })).toHaveLength(1);
    await user.click(main().getByRole('button', { name: 'Reopen' }));
    await waitFor(() => expect(api.of(CHANGE)[0]!.body).toEqual({ rev: 5, status: 'open' }));
  });
});

describe('its changes', () => {
  it('the topic, a tag on and off, each with the rev it was seen at', async () => {
    const api = talkApi({ [CHANGE]: changed }, detailOf('12', { tags: [2] }));
    const user = userEvent.setup();
    await openTalk(api);
    await user.selectOptions(main().getByRole('combobox', { name: 'Topic' }), 'account');
    await waitFor(() => expect(api.of(CHANGE)[0]!.body).toEqual({ rev: 3, category: 'account' }));
    expect(await screen.findByText('Saved.')).toBeTruthy();
    await user.click(main().getByRole('button', { name: 'Add a tag' }));
    // One that was turned off is not offered; one that is on it comes off with the same press.
    expect((await screen.findAllByRole('menuitemcheckbox')).map((item) => [item.textContent, item.getAttribute('aria-checked')])).toEqual([
      ['refund', 'false'],
      ['urgent', 'true'],
    ]);
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'refund' }));
    await waitFor(() => expect(api.of(CHANGE).at(-1)!.body).toMatchObject({ tags: [2, 1] }));
    await user.click(main().getByRole('button', { name: 'Add a tag' }));
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'urgent' }));
    await waitFor(() => expect(api.of(CHANGE).at(-1)!.body).toMatchObject({ tags: [] }));
  });

  it('no more tags past five, and it says so', async () => {
    const six = [...TAGS, ...['a', 'b', 'c'].map((name, at) => ({ id: 4 + at, name, active: true }))];
    await openTalk(talkApi({ 'GET /v1/admin/support/tags': () => ({ items: six }) }, detailOf('12', { tags: [1, 2, 4, 5, 3] })));
    await userEvent.setup().click(await main().findByRole('button', { name: 'Add a tag' }));
    expect(await screen.findByText('At most 5 tags.')).toBeTruthy();
    expect(screen.getByRole('menuitemcheckbox', { name: 'c' }).getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByRole('menuitemcheckbox', { name: 'old (off)' }).getAttribute('aria-disabled')).toBeNull();
  });

  it('needs no answer: it leaves the queue, and can be called back into it', async () => {
    let status: 'open' | 'answered' = 'open';
    const api = talkApi({
      [TALK]: () => detailOf('12', status === 'open' ? {} : { status, dueAt: undefined, waitingSince: undefined, rev: 4 }),
      [CHANGE]: (call) => {
        status = (call.body as { status: 'open' | 'answered' }).status;
        return changed(call);
      },
    });
    const user = userEvent.setup();
    await openTalk(api);
    await pressMenu(user, 'Needs no answer');
    await waitFor(() => expect(api.of(CHANGE)[0]!.body).toEqual({ rev: 3, status: 'answered' }));
    expect(await main().findByText('Nobody else is waiting.')).toBeTruthy();
    await pressMenu(user, 'Still needs an answer');
    await waitFor(() => expect(api.of(CHANGE)[1]!.body).toEqual({ rev: 4, status: 'open' }));
  });

  it('whose it is, only where a team answers', async () => {
    const view = await openTalk(talkApi());
    const user = userEvent.setup();
    await user.click(main().getByRole('button', { name: 'More' }));
    expect(await screen.findByRole('menuitem', { name: 'Needs no answer' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'I will answer' })).toBeNull();
    await user.keyboard('{Escape}');
    expect(main().queryByRole('combobox', { name: 'Who answers' })).toBeNull();
    view.unmount();
    resetPanel();
    signInAs(agent);
    const api = talkApi({ 'GET /v1/admin/support/agents': () => ({ items: [ME, MINA] }), [CHANGE]: changed });
    await openTalk(api);
    await main().findByRole('combobox', { name: 'Who answers' });
    await pressMenu(user, 'I will answer');
    await waitFor(() => expect(api.of(CHANGE)[0]!.body).toEqual({ rev: 3, assignee: ME.id }));
    await user.selectOptions(main().getByRole('combobox', { name: 'Who answers' }), MINA.id);
    await waitFor(() => expect(api.of(CHANGE).at(-1)!.body).toMatchObject({ assignee: MINA.id }));
  });

  it('one’s own is given back with the same press', async () => {
    const api = talkApi({ 'GET /v1/admin/support/agents': () => ({ items: [ME, MINA] }), [CHANGE]: changed }, detailOf('12', { assignee: ME }));
    await openTalk(api);
    await main().findByRole('combobox', { name: 'Who answers' });
    await pressMenu(userEvent.setup(), 'No longer mine');
    await waitFor(() => expect(api.of(CHANGE)[0]!.body).toEqual({ rev: 3, assignee: null }));
  });

  it('for an erased account: notes and Close only', async () => {
    const api = talkApi({ [CHANGE]: changed }, detailOf('12', { canReply: false, user: { id: NIKA, name: null, status: 'purged' }, person: undefined, lastPurchase: undefined }));
    const user = userEvent.setup();
    await openTalk(api);
    expect(main().getByText('Their account is gone, so an answer would not reach them.')).toBeTruthy();
    expect(main().getByRole('button', { name: 'Add note' })).toBeTruthy();
    expect(main().queryByRole('button', { name: 'Back to the answer' })).toBeNull();
    expect(main().queryByRole('combobox')).toBeNull();
    expect(document.querySelector(`a[href="/users/${NIKA}"]`)).toBeNull();
    await user.click(main().getByRole('button', { name: 'More' }));
    expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual(['Close', 'Copy the request’s number']);
    await user.click(screen.getByRole('menuitem', { name: 'Close' }));
    await waitFor(() => expect(api.of(CHANGE)[0]!.body).toEqual({ rev: 3, status: 'closed' }));
  });

  it('a reader has the talk without the field or any change', async () => {
    resetPanel();
    signInAs(reader);
    const api = talkApi();
    const user = userEvent.setup();
    await openTalk(api);
    expect(main().queryByRole('textbox')).toBeNull();
    expect(main().queryByRole('combobox')).toBeNull();
    expect(main().queryByRole('button', { name: 'Close' })).toBeNull();
    expect(main().queryByRole('button', { name: 'Add a tag' })).toBeNull();
    // Without the people of the app, the name is a name.
    expect(document.querySelector(`a[href="/users/${NIKA}"]`)).toBeNull();
    await user.click(main().getByRole('button', { name: 'More' }));
    expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual(['Copy the request’s number']);
    expect(api.of('GET /v1/admin/support/replies')).toHaveLength(0);
  });
});

describe('the keyboard of a phone', () => {
  /** What the browser says it shows of the page: the keyboard takes `covered` pixels of it. */
  function viewport() {
    const seen = Object.assign(new EventTarget(), { height: window.innerHeight, scale: 1 });
    vi.stubGlobal('visualViewport', seen);
    const scrolled = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    const show = (covered: number, scale = 1) =>
      act(() => {
        seen.height = window.innerHeight - covered;
        seen.scale = scale;
        seen.dispatchEvent(new Event('resize'));
      });
    return { show, scrolled };
  }
  const room = () => document.documentElement.style.getPropertyValue('--keyboard');
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('takes its room from the talk where it would lie over it, and gives it back', async () => {
    const { show, scrolled } = viewport();
    const view = await openTalk(talkApi());
    expect(room()).toBe('');
    show(336);
    expect(room()).toBe('336px');
    // Safari moved the page up under the keyboard: it is brought back to its top.
    expect(scrolled).toHaveBeenCalledWith(0, 0);
    show(0);
    expect(room()).toBe('0px');
    show(300);
    view.unmount();
    expect(room()).toBe('');
  });

  it('stays where it is while something under the field is pressed: had the field lost its focus there, the page would have moved and the press been lost', async () => {
    const user = userEvent.setup();
    const api = talkApi({ [SEND]: answered });
    await openTalk(api);
    const ready = await main().findByRole('button', { name: 'Refund steps' });
    await user.click(field());
    // Each is held down, and the field still has the focus; then it is let go and does its work.
    const press = async (target: HTMLElement) => {
      await user.pointer({ keys: '[MouseLeft>]', target });
      const kept = document.activeElement;
      await user.pointer({ keys: '[/MouseLeft]', target });
      return kept;
    };
    expect(await press(ready)).toBe(field());
    expect(field().value).toContain('Nika Rahimi');
    expect(await press(main().getByRole('button', { name: 'Note' }))).not.toBeInstanceOf(HTMLButtonElement);
    await user.click(main().getByRole('button', { name: 'Back to the answer' }));
    await user.click(field());
    expect(await press(main().getByRole('button', { name: 'Send' }))).toBe(field());
    await waitFor(() => expect(bodies(api)).toHaveLength(1));
  });

  it('is not taken for one when a browser’s own bar comes, or the page is looked at from near', async () => {
    const { show } = viewport();
    await openTalk(talkApi());
    show(90);
    expect(room()).toBe('');
    show(400, 2);
    expect(room()).toBe('');
  });
});
