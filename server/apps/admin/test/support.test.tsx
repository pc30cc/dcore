import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { dueState, fillName, formatDue, replyText, searchTarget } from '../src/lib/support';
import { page } from './moderationFixtures';
import { fakeApi, problem, renderPanel, resetPanel, signInAs, type Handler } from './panel';
import { agent, detailOf, ME, MINA, NIKA, reader, replyOf, summaryOf, TAGS } from './supportFixtures';

/**
 * `/support` and `/support/:id`: the inbox's views and filters in the
 * address, its empty, error and paged states, the search box; a request's
 * thread with its notes, the composer (reply, note, send and close, saved
 * replies), the changes with their rev, and the read-only and erased states.
 */

beforeEach(() => {
  resetPanel();
  signInAs(agent);
});

const inFromNow = (ms: number) => new Date(Date.now() + ms).toISOString();

function inboxApi(handlers: Record<string, Handler> = {}) {
  return fakeApi({
    'GET /v1/admin/tickets': () =>
      page([
        summaryOf('11', { dueAt: inFromNow(-90 * 60_000), category: 'safety', subject: null, preview: 'Someone keeps messaging me.', tags: [2] }),
        summaryOf('12', { dueAt: inFromNow(5 * 3_600_000), lastFrom: 'staff', preview: 'We are checking.', assignee: MINA, test: true }),
      ]),
    'GET /v1/admin/support/tags': () => ({ items: TAGS }),
    ...handlers,
  });
}

describe('the inbox', () => {
  it('lists the requests that need a reply, most urgent first, with the due time in words', async () => {
    const api = inboxApi();
    renderPanel('/support', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'Support' })).toBeTruthy();
    // Each row's link is named by its visible title, then the person (one person's requests stay apart in a link list).
    expect(await screen.findByRole('link', { name: 'Open “Safety” from Nika Rahimi' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open “Charged twice” from Nika Rahimi' })).toBeTruthy();
    const rows = screen.getAllByRole('row').slice(1);
    // Minutes once late (and within two hours); hours alone further out.
    expect(within(rows[0]!).getAllByText('Overdue by 1 hr 30 min').length).toBeGreaterThan(0);
    // No subject: the category names the request.
    expect(within(rows[0]!).getAllByText('Safety').length).toBeGreaterThan(0);
    // Tags sit under the preview, cut at the cell's edge with the whole name on hover.
    const tag = within(rows[0]!).getByText('urgent');
    expect(tag.closest('[data-slot="badge"]')?.getAttribute('title')).toBe('urgent');
    expect(within(rows[1]!).getAllByText(/^Due in (5|4) hr$/).length).toBeGreaterThan(0);
    // The team wrote last: the prefix in the panel's direction, the message isolated in its own.
    const preview = within(rows[1]!).getByText('We are checking.');
    expect(preview.tagName).toBe('BDI');
    expect(preview.parentElement?.textContent).toBe('Team: We are checking.');
    expect(preview.parentElement?.hasAttribute('dir')).toBe(false);
    expect(within(rows[1]!).getByText('Test account')).toBeTruthy();
    expect(api.of('GET /v1/admin/tickets')[0]!.query).toMatchObject({ view: 'queue', limit: '20' });
    // The settings are one link away for every reader.
    expect(screen.getByRole('link', { name: 'Settings' }).getAttribute('href')).toBe('/support/settings');
  });

  it('keeps the view, the category and the tag in the address, and drops the category on the closed view', async () => {
    const api = inboxApi();
    const user = userEvent.setup();
    const { router } = renderPanel('/support', api);
    await screen.findAllByRole('row');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Category' }), 'billing');
    await waitFor(() => expect(router.state.location.search).toBe('?category=billing'));
    await waitFor(() => expect(api.of('GET /v1/admin/tickets').at(-1)!.query).toMatchObject({ view: 'queue', category: 'billing' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Tag' }), '1');
    await waitFor(() => expect(router.state.location.search).toBe('?category=billing&tag=1'));
    await user.click(screen.getByRole('tab', { name: 'Closed' }));
    await waitFor(() => expect(router.state.location.search).toBe('?view=closed&tag=1'));
    expect(screen.queryByRole('combobox', { name: 'Category' })).toBeNull();
    await waitFor(() => expect(api.of('GET /v1/admin/tickets').at(-1)!.query).toEqual({ view: 'closed', tag: '1', limit: '20' }));
    // A turned-off tag is still offered (older requests carry it), marked.
    expect(within(screen.getByRole('combobox', { name: 'Tag' })).getByRole('option', { name: 'old (off)' })).toBeTruthy();
  });

  it('shows when and why a closed request closed', async () => {
    renderPanel(
      '/support?view=closed',
      inboxApi({ 'GET /v1/admin/tickets': () => page([summaryOf('20', { status: 'closed', dueAt: undefined, closedAt: '2026-11-28T10:00:00.000Z', closedReason: 'inactive' })]) }),
    );
    expect(await screen.findByText('Closed after no reply')).toBeTruthy();
    expect(screen.queryByRole('columnheader', { name: 'Due' })).toBeNull();
  });

  it('says why a view is empty, and when the filters are what empties it', async () => {
    renderPanel('/support?view=mine', inboxApi({ 'GET /v1/admin/tickets': () => page([]) }));
    expect(await screen.findByText('No request is assigned to you.')).toBeTruthy();
    resetPanel();
    signInAs(agent);
    renderPanel('/support?tag=2', inboxApi({ 'GET /v1/admin/tickets': () => page([]) }));
    expect(await screen.findByText('Nothing matches these filters.')).toBeTruthy();
  });

  it('shows a failed read with a retry, and loads more with the cursor', async () => {
    let fail = true;
    const api = inboxApi({
      'GET /v1/admin/tickets': (call) => (fail ? problem(500, 'internal') : call.query['cursor'] ? page([summaryOf('9', { subject: 'Older one' })]) : page([summaryOf('10')], 'c1')),
    });
    const user = userEvent.setup();
    renderPanel('/support', api);
    const alert = await screen.findByRole('alert');
    fail = false;
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Charged twice')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('Older one')).toBeTruthy();
    expect(api.of('GET /v1/admin/tickets').at(-1)!.query['cursor']).toBe('c1');
  });

  it('opens a request with the view it came from, for the way back', async () => {
    const api = inboxApi({ 'GET /v1/admin/tickets/11': () => detailOf('11'), 'GET /v1/admin/tickets/12': () => detailOf('12') });
    const user = userEvent.setup();
    const { router } = renderPanel('/support?view=waiting', api);
    await user.click((await screen.findAllByRole('link', { name: /from Nika Rahimi$/ }))[0]!);
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/support\/1[12]$/));
    expect(router.state.location.state).toEqual({ from: '?view=waiting' });
    await screen.findByRole('heading', { level: 1, name: 'Charged twice' });
    expect(within(screen.getByRole('main')).getByRole('link', { name: 'Support' }).getAttribute('href')).toBe('/support?view=waiting');
  });

  it('opens a request by number, a person by public id (Persian digits too), and says what it takes otherwise', async () => {
    const user = userEvent.setup();
    const { router } = renderPanel('/support', inboxApi({ 'GET /v1/admin/tickets/123': () => problem(404, 'not_found') }));
    const box = await screen.findByRole('textbox', { name: 'Find a request' });
    await user.type(box, 'hello');
    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect(screen.getByText('Enter a request number or a person ID.')).toBeTruthy();
    await user.clear(box);
    await user.type(box, '۱۲۳');
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/support/123'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Request not found' })).toBeTruthy();
    expect(searchTarget(NIKA.toUpperCase())).toBe(`/users/${NIKA}?tab=support`);
  });

  it('keeps the phone layout to the request and the person (the other columns hide below their breakpoints)', async () => {
    renderPanel('/support', inboxApi());
    await screen.findAllByRole('row');
    const heads = Object.fromEntries(screen.getAllByRole('columnheader').map((th) => [th.textContent, th.className]));
    expect(heads['Request']).not.toContain('hidden');
    expect(heads['Person']).not.toContain('hidden');
    for (const name of ['Due', 'Category', 'Assignee', 'Last activity']) expect(heads[name]).toContain('hidden');
    // Beside the ~16rem sidebar a desktop table has less room than its width: category and assignee wait for xl, tags live in the request cell.
    for (const name of ['Category', 'Assignee']) expect(heads[name]).toContain('xl:table-cell');
    expect(heads['Tags']).toBeUndefined();
  });
});

function ticketApi(handlers: Record<string, Handler> = {}, detail = detailOf('12')) {
  return fakeApi({
    'GET /v1/admin/tickets/12': () => detail,
    'GET /v1/admin/support/tags': () => ({ items: TAGS }),
    'GET /v1/admin/support/agents': () => ({ items: [ME, MINA] }),
    'GET /v1/admin/support/replies': () => ({ items: [replyOf('501'), replyOf('502', { title: 'Account help', category: 'account' }), replyOf('503', { title: 'General thanks', category: null, body: { tr: 'Teşekkürler {name}!' } })] }),
    'GET /v1/admin/tickets': () => page([]),
    ...handlers,
  });
}

const sent = (body: Record<string, unknown>, extra: Partial<ReturnType<typeof summaryOf>> = {}) => ({
  ticket: summaryOf('12', { status: body['close'] ? 'closed' : 'answered', dueAt: undefined, rev: 4, ...extra }),
  message: { id: '900', kind: body['kind'] ?? 'message', author: { kind: 'staff', admin: ME }, body: body['body'], at: '2026-11-29T10:00:00.000Z' },
  sideEffects: 'done',
});

describe('a request', () => {
  it('shows the conversation oldest first, notes dashed with their badge, the person, the details and the history', async () => {
    renderPanel('/support/12', ticketApi());
    expect(await screen.findByRole('heading', { level: 1, name: 'Charged twice' })).toBeTruthy();
    const items = within(screen.getByRole('heading', { name: 'Conversation' }).closest('section')!).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining('I was charged twice'),
      expect.stringContaining('We are looking into it.'),
      expect.stringContaining('Checked the store'),
    ]);
    expect(within(items[1]!).getByText('A former admin')).toBeTruthy();
    expect(within(items[2]!).getByText('Internal note')).toBeTruthy();
    expect(items[2]!.querySelector('.border-dashed')).not.toBeNull();
    expect(screen.getByText('Mina Karimi changed assignee and tags')).toBeTruthy();
    // The new assignee is labelled, never a bare second name beside the actor.
    expect(screen.getByText('Assigned to Mina Karimi', { selector: 'li span' })).toBeTruthy();
    expect(screen.getByText('System replied')).toBeTruthy();
    expect(screen.getByText('Other requests')).toBeTruthy();
    // The meta line: the build and the language replies are written in.
    expect(screen.getByText('Cafe Bazaar')).toBeTruthy();
    expect(screen.getByText('Language: Persian')).toBeTruthy();
  });

  it('sends a reply with a client id and no rev, clears the draft, and keeps the id for a retry after a failure', async () => {
    let fail = true;
    const api = ticketApi({ 'POST /v1/admin/tickets/12/messages': (call) => (fail ? problem(503, 'service_unavailable') : sent(call.body as Record<string, unknown>)) });
    const user = userEvent.setup();
    renderPanel('/support/12', api);
    const box = await screen.findByRole('textbox', { name: 'Message' });
    expect(box.getAttribute('placeholder')).toBe('Write the reply in Persian');
    await user.type(box, 'The second charge is refunded.');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(api.of('POST /v1/admin/tickets/12/messages')).toHaveLength(1));
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Sent.')).toBeTruthy();
    const [first, second] = api.of('POST /v1/admin/tickets/12/messages').map((call) => call.body as Record<string, unknown>);
    expect(first).toMatchObject({ body: 'The second charge is refunded.', kind: 'message' });
    expect(first!['rev']).toBeUndefined();
    expect(first!['close']).toBeUndefined();
    expect(second!['clientId']).toBe(first!['clientId']);
    expect((box as HTMLTextAreaElement).value).toBe('');
  });

  it('sends and closes with the rev it was read at, then goes back to the inbox', async () => {
    const api = ticketApi({ 'POST /v1/admin/tickets/12/messages': (call) => sent(call.body as Record<string, unknown>) });
    const user = userEvent.setup();
    const { router } = renderPanel('/support/12', api);
    await user.type(await screen.findByRole('textbox', { name: 'Message' }), 'Done.');
    await user.click(screen.getByRole('button', { name: 'Send and close' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/support'));
    expect(api.of('POST /v1/admin/tickets/12/messages')[0]!.body).toMatchObject({ body: 'Done.', kind: 'message', close: true, rev: 3 });
  });

  it('adds an internal note (Ctrl+Enter sends it), never with a close', async () => {
    const api = ticketApi({ 'POST /v1/admin/tickets/12/messages': (call) => sent(call.body as Record<string, unknown>, { status: 'open' }) });
    const user = userEvent.setup();
    renderPanel('/support/12', api);
    await user.click(await screen.findByRole('radio', { name: 'Internal note' }));
    expect(screen.queryByRole('button', { name: 'Send and close' })).toBeNull();
    const box = screen.getByRole('textbox', { name: 'Message' });
    expect(box.getAttribute('placeholder')).toBe('Only the team sees notes.');
    await user.type(box, 'Refund asked at the store.');
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
    expect(await screen.findByText('Note added.')).toBeTruthy();
    expect(api.of('POST /v1/admin/tickets/12/messages')[0]!.body).toMatchObject({ kind: 'note', body: 'Refund asked at the store.' });
  });

  it('inserts a saved reply in the request’s language with the person’s name, offering the category’s and the general ones', async () => {
    const user = userEvent.setup();
    renderPanel('/support/12', ticketApi());
    await user.click(await screen.findByRole('button', { name: 'Saved replies' }));
    const dialog = await screen.findByRole('dialog', { name: 'Saved replies' });
    expect(within(dialog).queryByText('Account help')).toBeNull();
    expect(within(dialog).getByText('General thanks')).toBeTruthy();
    await user.click(within(dialog).getByText('Refund steps'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }).value).toBe('سلام Nika Rahimi، وجه ظرف سه روز بازگردانده می‌شود.');
    // One not written in Persian: the list marks the language it would insert; its own language goes in, and the composer names both.
    await user.click(screen.getByRole('button', { name: 'Saved replies' }));
    const picker = await screen.findByRole('dialog');
    expect(within(within(picker).getByText('General thanks').closest('button')!).getByText('Turkish')).toBeTruthy();
    expect(within(within(picker).getByText('Refund steps').closest('button')!).queryByText('Persian')).toBeNull();
    await user.click(within(picker).getByText('General thanks'));
    expect(await screen.findByText('This reply is not written in Persian; the Turkish text was inserted.')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Message' }).getAttribute('lang')).toBe('tr');
  });

  it('keeps an edited draft when a retry is answered with the earlier text the first attempt sent', async () => {
    let calls = 0;
    const api = ticketApi({
      'POST /v1/admin/tickets/12/messages': () => {
        calls += 1;
        // The first answer is lost; the retry finds the message its first attempt wrote.
        return calls === 1 ? problem(503, 'service_unavailable') : sent({ body: 'Refunded.' });
      },
    });
    const user = userEvent.setup();
    renderPanel('/support/12', api);
    const box = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
    await user.type(box, 'Refunded.');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(calls).toBe(1));
    await user.type(box, ' Sorry for the wait.');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('An earlier version of this message was sent; your edit is still here.')).toBeTruthy();
    expect(box.value).toBe('Refunded. Sorry for the wait.');
    // The edit goes as a new message (a new client id), not as the same one again.
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(calls).toBe(3));
    const ids = api.of('POST /v1/admin/tickets/12/messages').map((call) => (call.body as Record<string, unknown>)['clientId']);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it('stays on a request that a send and close answered still open, and says sent, not closed', async () => {
    const api = ticketApi({ 'POST /v1/admin/tickets/12/messages': (call) => sent({ ...(call.body as Record<string, unknown>), close: false }) });
    const user = userEvent.setup();
    const { router } = renderPanel('/support/12', api);
    await user.type(await screen.findByRole('textbox', { name: 'Message' }), 'Done.');
    await user.click(screen.getByRole('button', { name: 'Send and close' }));
    expect(await screen.findByText('Sent.')).toBeTruthy();
    expect(screen.queryByText('Sent and closed.')).toBeNull();
    expect(router.state.location.pathname).toBe('/support/12');
  });

  it('reloads a request that changed meanwhile and says so', async () => {
    let reads = 0;
    const api = ticketApi({
      'GET /v1/admin/tickets/12': () => {
        reads += 1;
        return detailOf('12');
      },
      'PATCH /v1/admin/tickets/12': () => problem(409, 'conflict', { reason: 'ticket_changed' }),
    });
    const user = userEvent.setup();
    renderPanel('/support/12', api);
    await screen.findByRole('heading', { level: 1, name: 'Charged twice' });
    // The page's Close (a toast of an earlier test may carry its own).
    await user.click(within(screen.getByRole('main')).getByRole('button', { name: 'Close' }));
    expect(await screen.findByText('It changed meanwhile and was reloaded. Check it and try again.')).toBeTruthy();
    expect(api.of('PATCH /v1/admin/tickets/12')[0]!.body).toEqual({ rev: 3, status: 'closed' });
    await waitFor(() => expect(reads).toBeGreaterThan(1));
  });

  it('assigns to the admin and back, changes the category and adds a tag, each with the rev', async () => {
    const api = ticketApi({ 'PATCH /v1/admin/tickets/12': (call) => ({ ticket: summaryOf('12', { rev: 4, ...(call.body as object) }), sideEffects: 'done' }) });
    const user = userEvent.setup();
    renderPanel('/support/12', api);
    await user.click(await screen.findByRole('button', { name: 'Assign to me' }));
    await waitFor(() => expect(api.of('PATCH /v1/admin/tickets/12')[0]!.body).toEqual({ rev: 3, assignee: ME.id }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Category' }), 'account');
    await waitFor(() => expect(api.of('PATCH /v1/admin/tickets/12').at(-1)!.body).toMatchObject({ category: 'account' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Add a tag' }), '1');
    await waitFor(() => expect(api.of('PATCH /v1/admin/tickets/12').at(-1)!.body).toMatchObject({ tags: [1] }));
    // The turned-off tag is not offered.
    expect(within(screen.getByRole('combobox', { name: 'Add a tag' })).queryByRole('option', { name: 'old' })).toBeNull();
  });

  it('offers Unassign on the admin’s own request and no more tags past five', async () => {
    renderPanel('/support/12', ticketApi({}, detailOf('12', { assignee: ME, tags: [1, 2, 4, 5, 6] })));
    expect(await screen.findByRole('button', { name: 'Unassign' })).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Add a tag' })).toBeNull();
    expect(screen.getByText('At most 5 tags.')).toBeTruthy();
  });

  it('on a closed request: the reply waits for Reopen, a note does not', async () => {
    const api = ticketApi(
      { 'PATCH /v1/admin/tickets/12': () => ({ ticket: summaryOf('12', { status: 'open', rev: 6 }), sideEffects: 'done' }) },
      detailOf('12', { status: 'closed', dueAt: undefined, closedAt: '2026-11-29T11:00:00.000Z', closedReason: 'user', rev: 5 }),
    );
    const user = userEvent.setup();
    renderPanel('/support/12', api);
    expect(await screen.findByText('This request is closed.')).toBeTruthy();
    // The status says why it closed, once; no bare "Closed" beside it.
    const header = within(screen.getByRole('heading', { level: 1 }).parentElement!);
    expect(header.getAllByText('Closed by the person')).toHaveLength(1);
    expect(header.queryByText('Closed')).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
    // One Reopen, in the composer's notice; it stays while a note is written.
    expect(screen.getAllByRole('button', { name: 'Reopen' })).toHaveLength(1);
    await user.click(screen.getByRole('radio', { name: 'Internal note' }));
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Reopen' })).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Reopen' }));
    await waitFor(() => expect(api.of('PATCH /v1/admin/tickets/12')[0]!.body).toEqual({ rev: 5, status: 'open' }));
  });

  it('for an erased account: notes and Close only', async () => {
    renderPanel('/support/12', ticketApi({}, detailOf('12', { canReply: false, user: { id: NIKA, name: null, status: 'purged' } })));
    expect(await screen.findByText('The person’s account was deleted; replies cannot reach them.')).toBeTruthy();
    expect(screen.queryByRole('radio', { name: 'Reply' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Add note' })).toBeTruthy();
    expect(within(screen.getByRole('main')).getByRole('button', { name: 'Close' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Assign to me' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Category' })).toBeNull();
  });

  it('gives a reader the request without the composer or any change', async () => {
    signInAs(reader);
    const api = ticketApi();
    renderPanel('/support/12', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'Charged twice' })).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
    expect(within(screen.getByRole('main')).queryByRole('button', { name: 'Close' })).toBeNull();
    expect(within(screen.getByRole('main')).queryByRole('combobox')).toBeNull();
    expect(api.of('GET /v1/admin/support/agents')).toHaveLength(0);
  });

  it('reads older messages on demand, from the page’s cursor', async () => {
    const api = ticketApi(
      { 'GET /v1/admin/tickets/12/messages': () => page([{ id: '200', kind: 'message', author: { kind: 'user' }, body: 'The very first message', at: '2026-11-28T08:00:00.000Z' }]) },
      detailOf('12', { messagesCursor: 'm1' }),
    );
    const user = userEvent.setup();
    renderPanel('/support/12', api);
    await user.click(await screen.findByRole('button', { name: 'Load older' }));
    expect(await screen.findByText('The very first message')).toBeTruthy();
    expect(api.of('GET /v1/admin/tickets/12/messages')[0]!.query['cursor']).toBe('m1');
  });

  it('asks nothing of the API for an address that is not a request number', async () => {
    const api = ticketApi();
    renderPanel('/support/abc', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'Request not found' })).toBeTruthy();
    expect(api.calls.filter((call) => call.path.startsWith('/v1/admin/tickets/'))).toHaveLength(0);
  });

  it('reads in Persian', async () => {
    renderPanel('/support/12', ticketApi(), { locale: 'fa' });
    expect(await screen.findByRole('heading', { name: 'گفتگو' })).toBeTruthy();
    expect(screen.getByText('یادداشت داخلی', { selector: '[data-slot="badge"]' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'پیام' }).getAttribute('placeholder')).toBe('پاسخ را به فارسی بنویسید');
  });
});

describe('the rules the pages share', () => {
  it('words the due time and its tone', () => {
    const now = Date.parse('2026-11-30T10:00:00.000Z');
    expect(dueState('2026-11-30T09:00:00.000Z', now)).toEqual({ tone: 'red', overdue: true, ms: 3_600_000 });
    expect(dueState('2026-11-30T11:30:00.000Z', now).tone).toBe('amber');
    expect(dueState('2026-11-30T15:00:00.000Z', now).tone).toBe('green');
    expect(formatDue(25 * 60_000, 'en')).toBe('25 min');
    expect(formatDue(3 * 3_600_000, 'en')).toBe('3 hr');
    expect(formatDue(26 * 3_600_000, 'fa')).toBe('۱ روز ۲ ساعت');
    // Far from the deadline the hours stand alone (rounded down); near it, and once late, the minutes too.
    expect(formatDue((21 * 60 + 58) * 60_000, 'fa', { minutes: false })).toBe('۲۱ ساعت');
    expect(formatDue((1 * 60 + 32) * 60_000, 'fa', { minutes: true })).toBe('۱ ساعت ۳۲ دقیقه');
    expect(formatDue((28 * 60 + 10) * 60_000, 'fa', { minutes: false })).toBe('۱ روز ۴ ساعت');
  });

  it('fills the name, or leaves the token out tidily', () => {
    expect(fillName('Hi {name}, thanks.', 'Nika')).toBe('Hi Nika, thanks.');
    expect(fillName('Hi {name}, thanks.', null)).toBe('Hi, thanks.');
  });

  it('takes the request’s language, else the first written one', () => {
    expect(replyText(replyOf('1'), 'en')).toEqual({ text: 'Hi {name}, the store refunds within 3 days.', language: 'en', fallback: false });
    expect(replyText(replyOf('1'), 'tr')?.language).toBe('fa');
    expect(replyText(replyOf('1', { body: {} }), 'fa')).toBeNull();
  });
});
