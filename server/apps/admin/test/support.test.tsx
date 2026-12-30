import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { dueState, fillName, formatDue, lateness, repliesFor, replyText, searchTarget, ticketListOf, ticketListQuery } from '../src/lib/support';
import { page } from './moderationFixtures';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, type Handler } from './panel';
import { agent, detailOf, ME, MINA, NIKA, replyOf, SUPPORT, summaryOf, TAGS } from './supportFixtures';

/**
 * `/support`: who waits for an answer, those who wait too long first; its
 * views, its topic and its tag in the address; the search that finds a
 * person's requests by their name, and never writes a name or a telephone
 * number where it stays; its empty, failed and paged states; its keys. And
 * the rules the support pages share. The talk itself is in
 * `supportTalk.test.tsx`.
 */

beforeEach(() => {
  resetPanel();
  signInAs(agent);
});

const HOUR = 3_600_000;
const fromNow = (ms: number) => new Date(Date.now() + ms).toISOString();
/** Waits `waited` hours; the answer is due in `left` hours (late when that is negative). */
const waits = (waited: number, left: number) => ({ waitingSince: fromNow(-waited * HOUR), lastMessageAt: fromNow(-waited * HOUR), dueAt: fromNow(left * HOUR) });
const LATE = summaryOf('11', { ...waits(25.5, -1.5), category: 'safety', subject: null, preview: 'Someone keeps messaging me.', tags: [2], user: { id: NIKA, name: 'Nika Rahimi', status: 'active' } });
const IN_TIME = summaryOf('12', { ...waits(3.5, 20), user: { id: 'omidddddddddd', name: 'Omid Rad', status: 'active' }, lastFrom: 'staff', preview: 'We are checking.', assignee: MINA, test: true });

function inboxApi(handlers: Record<string, Handler> = {}) {
  return fakeApi({
    'GET /v1/admin/tickets': () => page([LATE, IN_TIME]),
    'GET /v1/admin/support/tags': () => ({ items: TAGS }),
    'GET /v1/admin/support/agents': () => ({ items: [ME] }),
    ...handlers,
  });
}

const main = () => within(screen.getByRole('main'));
const rowOf = async (name: string) => (await screen.findByText(name)).closest('li')!;
const searchBox = () => main().getByRole<HTMLInputElement>('textbox', { name: 'Search' });

describe('the inbox', () => {
  it('answers how many wait and how many of them too long, and puts those first', async () => {
    const api = inboxApi();
    renderPanel('/support', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'Requests' })).toBeTruthy();
    expect(await screen.findByText('2 requests are waiting for your answer. 1 is late.')).toBeTruthy();
    const late = within(screen.getByRole('list', { name: 'Late' })).getAllByRole('listitem');
    const inTime = within(screen.getByRole('list', { name: 'Still in time' })).getAllByRole('listitem');
    expect(late).toHaveLength(1);
    expect(inTime).toHaveLength(1);
    // How long somebody has waited, in words, in red once it is too long; no countdown.
    const wait = within(late[0]!).getByText('Waiting 1 day');
    expect(wait.className).toContain('text-destructive');
    expect(wait.getAttribute('title')).toMatch(/^Answer due /);
    expect(within(inTime[0]!).getByText('Waiting 3 hours').className).not.toContain('text-destructive');
    // Somebody's safety stands out, and stands for the subject that is missing without being said twice.
    expect(within(late[0]!).getAllByText('Safety')).toHaveLength(1);
    expect(within(inTime[0]!).getByText('Charged twice')).toBeTruthy();
    // The team wrote last: said before the message, which keeps its own direction and is cut at its own end.
    const preview = within(inTime[0]!).getByText('We are checking.');
    expect(preview.tagName).toBe('BDI');
    expect(preview.textContent).toBe('Team: We are checking.');
    expect(within(inTime[0]!).getByRole('img', { name: 'Test account' })).toBeTruthy();
    expect(api.of('GET /v1/admin/tickets')[0]!.query).toMatchObject({ view: 'queue', limit: '20' });
    // A press anywhere on a row is the talk; the person's name alone names its link.
    expect(within(late[0]!).getByRole('link').getAttribute('href')).toBe('/support/11');
  });

  it('says that nobody waits, with nothing else to read', async () => {
    renderPanel('/support', inboxApi({ 'GET /v1/admin/tickets': () => page([]) }));
    expect(await screen.findByText('Nobody is waiting for your answer.')).toBeTruthy();
    expect(screen.getByText('Nobody is waiting')).toBeTruthy();
  });

  it('counts only what it has read: with more behind it, it says «more than»', async () => {
    const view = renderPanel('/support', inboxApi({ 'GET /v1/admin/tickets': () => page([LATE, IN_TIME], 'c1') }));
    expect(await screen.findByText('More than 2 requests are waiting for your answer. 1 is late.')).toBeTruthy();
    view.unmount();
    resetPanel();
    signInAs(agent);
    // Every one read so far is late: how many are is not known.
    renderPanel('/support', inboxApi({ 'GET /v1/admin/tickets': () => page([LATE], 'c1') }));
    expect(await screen.findByText('More than 1 request is waiting for your answer.')).toBeTruthy();
  });

  it('keeps the view, the topic and the tag in the address, and drops the topic on the closed view', async () => {
    const api = inboxApi();
    const user = userEvent.setup();
    const { router } = renderPanel('/support', api);
    await rowOf('Omid Rad');
    await user.click(main().getByRole('button', { name: 'Topic' }));
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Payments' }));
    await waitFor(() => expect(router.state.location.search).toBe('?category=billing'));
    await waitFor(() => expect(api.of('GET /v1/admin/tickets').at(-1)!.query).toMatchObject({ view: 'queue', category: 'billing' }));
    await user.click(main().getByRole('button', { name: 'Tag' }));
    // The tags in use first; one that was turned off is still there for the older requests that carry it, and says so.
    expect((await screen.findAllByRole('menuitemcheckbox')).map((item) => item.textContent)).toEqual(['refund', 'urgent', 'old (off)']);
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'refund' }));
    await waitFor(() => expect(router.state.location.search).toBe('?category=billing&tag=1'));
    await user.click(screen.getByRole('tab', { name: 'Closed' }));
    await waitFor(() => expect(router.state.location.search).toBe('?view=closed&tag=1'));
    expect(main().queryByRole('button', { name: 'Topic' })).toBeNull();
    await waitFor(() => expect(api.of('GET /v1/admin/tickets').at(-1)!.query).toEqual({ view: 'closed', tag: '1', limit: '20' }));
  });

  it('shows whose a request is, and the views for that, only to a team', async () => {
    const view = renderPanel('/support', inboxApi());
    await rowOf('Omid Rad');
    expect(screen.queryByRole('tab', { name: 'Mine' })).toBeNull();
    expect(screen.queryByText('Mina Karimi')).toBeNull();
    view.unmount();
    resetPanel();
    signInAs(agent);
    // An address that asks for it is answered all the same.
    const alone = renderPanel('/support?view=mine', inboxApi());
    expect(await screen.findByRole('tab', { name: 'Mine' })).toBeTruthy();
    alone.unmount();
    resetPanel();
    signInAs(agent);
    renderPanel('/support', inboxApi({ 'GET /v1/admin/support/agents': () => ({ items: [ME, MINA] }) }));
    expect(await screen.findByRole('tab', { name: 'Mine' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Not taken' })).toBeTruthy();
    expect(within(await rowOf('Omid Rad')).getByTitle('With Mina Karimi')).toBeTruthy();
  });

  it('says of a closed or an answered one when that was', async () => {
    renderPanel(
      '/support?view=closed',
      inboxApi({ 'GET /v1/admin/tickets': () => page([summaryOf('20', { status: 'closed', dueAt: undefined, waitingSince: undefined, closedAt: fromNow(-3 * 24 * HOUR), closedReason: 'inactive' })]) }),
    );
    expect(await screen.findByText('Talks that are over.')).toBeTruthy();
    expect(await screen.findByText('3 days ago')).toBeTruthy();
    expect(screen.queryByText(/^Waiting/)).toBeNull();
  });

  it('says why a view is empty, and takes the choices away when they are what empties it', async () => {
    const view = renderPanel('/support?view=mine', inboxApi({ 'GET /v1/admin/tickets': () => page([]) }));
    expect(await screen.findByText('Nothing is in your hands')).toBeTruthy();
    view.unmount();
    resetPanel();
    signInAs(agent);
    const api = inboxApi({ 'GET /v1/admin/tickets': (call) => (call.query['tag'] ? page([]) : page([LATE])) });
    const { router } = renderPanel('/support?tag=2', api);
    expect(await screen.findByText('Nothing with these choices')).toBeTruthy();
    await userEvent.setup().click(main().getByRole('button', { name: 'Show everybody' }));
    expect(await rowOf('Nika Rahimi')).toBeTruthy();
    expect(router.state.location.search).toBe('');
  });

  it('shows a failed read with a retry, and loads more with the cursor', async () => {
    let fail = true;
    const api = inboxApi({
      'GET /v1/admin/tickets': (call) => (fail ? problem(500, 'internal') : call.query['cursor'] ? page([summaryOf('9', { subject: 'Older one' })]) : page([summaryOf('10')], 'c1')),
    });
    const user = userEvent.setup();
    renderPanel('/support', api);
    const alert = await main().findByRole('alert', {}, { timeout: 8_000 });
    fail = false;
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Charged twice')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('Older one')).toBeTruthy();
    expect(api.of('GET /v1/admin/tickets').at(-1)!.query['cursor']).toBe('c1');
  }, 15_000);

  it('opens a talk with the view it came from, for the way back', async () => {
    const api = inboxApi({ 'GET /v1/admin/tickets/11': () => detailOf('11'), 'GET /v1/admin/support/replies': () => ({ items: [] }) });
    const user = userEvent.setup();
    const { router } = renderPanel('/support?view=waiting', api);
    await user.click(within(await rowOf('Nika Rahimi')).getByRole('link'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/support/11'));
    expect(router.state.location.state).toEqual({ from: '?view=waiting' });
    await screen.findByRole('heading', { level: 1, name: 'Charged twice' });
    expect(main().getByRole('link', { name: 'Back to Requests' }).getAttribute('href')).toBe('/support?view=waiting');
  });

  it('reads in Persian', async () => {
    renderPanel('/support', inboxApi(), { locale: 'fa' });
    expect(await screen.findByText('۲ درخواست منتظر پاسخ شماست. ۱ تا دیر شده است.')).toBeTruthy();
    expect(screen.getByText('۱ روز منتظر است')).toBeTruthy();
    expect(screen.getByRole('list', { name: 'دیر شده' })).toBeTruthy();
  });
});

describe('the search of the inbox', () => {
  it('finds a person’s requests by their name: the name goes in the body, never in the address or the browser’s storage', async () => {
    const api = inboxApi({
      'POST /v1/admin/tickets/search': () => ({ items: [summaryOf('31', { status: 'closed', dueAt: undefined, waitingSince: undefined }), summaryOf('32', waits(2, 20))] }),
    });
    const user = userEvent.setup();
    const { router } = renderPanel('/support?tag=2', api);
    await rowOf('Omid Rad');
    await user.type(searchBox(), 'Nika');
    await user.click(main().getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(main().getByRole('status').textContent).toBe('2 requests found.'));
    expect(api.of('POST /v1/admin/tickets/search').map((call) => call.body)).toEqual([{ q: 'Nika' }]);
    expect(api.of('POST /v1/admin/tickets/search')[0]!.query).toEqual({});
    // Found in every state: a closed one says that it is closed.
    const rows = main().getAllByRole('listitem');
    expect(within(rows[0]!).getByText('Closed')).toBeTruthy();
    expect(within(rows[1]!).getByText('Waiting 2 hours')).toBeTruthy();
    expect(screen.queryByText('Omid Rad')).toBeNull();
    expect(JSON.stringify([router.state.location, { ...window.localStorage }, { ...window.sessionStorage }])).not.toContain('Nika');
    // The search is over: the list one came from is there again, as it was.
    await user.click(main().getByRole('button', { name: 'Clear search' }));
    expect(await rowOf('Omid Rad')).toBeTruthy();
    expect(router.state.location.search).toBe('?tag=2');
    expect(searchBox().value).toBe('');
  });

  it('says when nobody of that name asked anything, and ends with a view that is pressed', async () => {
    const api = inboxApi({ 'POST /v1/admin/tickets/search': () => ({ items: [] }) });
    const user = userEvent.setup();
    renderPanel('/support', api);
    await user.type(searchBox(), 'Nobody{Enter}');
    expect(await screen.findByText('No request from anybody of that name.')).toBeTruthy();
    await user.click(screen.getByRole('tab', { name: 'To answer' }));
    expect(await rowOf('Omid Rad')).toBeTruthy();
  });

  it('hands a telephone number to the people’s search, where a look is counted: it stands in no address and no storage, and nothing is asked here', async () => {
    const api = inboxApi({ 'POST /v1/admin/users/search': () => ({ items: [] }), 'GET /v1/admin/users': () => page([]), 'GET /v1/admin/users/cities': () => ({ items: [] }) });
    const user = userEvent.setup();
    const { router } = renderPanel('/support', api);
    await user.type(searchBox(), '۰۹۱۲ ۰۰۰ ۰۰۰۰');
    await user.click(main().getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/users'));
    await waitFor(() => expect(api.of('POST /v1/admin/users/search')[0]!.body).toMatchObject({ q: '0912 000 0000' }));
    expect(api.of('POST /v1/admin/tickets/search')).toHaveLength(0);
    const kept = JSON.stringify([router.state.location, { ...window.localStorage }, { ...window.sessionStorage }, api.calls.map((call) => [call.path, call.query])]);
    expect(kept).not.toMatch(/0912|۰۹۱۲/);
  });

  it('opens a request by its number (Persian digits too) and what somebody asked by their id', async () => {
    const user = userEvent.setup();
    const { router } = renderPanel('/support', inboxApi({ 'GET /v1/admin/tickets/131740419027912813': () => problem(404, 'not_found') }));
    await rowOf('Omid Rad');
    await user.type(searchBox(), '۱۳۱۷۴۰۴۱۹۰۲۷۹۱۲۸۱۳{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/support/131740419027912813'));
    expect(await screen.findByRole('heading', { level: 1, name: 'This request was not found' })).toBeTruthy();
    expect(searchTarget(NIKA.toUpperCase())).toEqual({ open: `/users/${NIKA}?tab=support` });
    expect(searchTarget('+98 (912) 000-0000')).toEqual({ phone: '+98 (912) 000-0000' });
    expect(searchTarget(' Nika ')).toEqual({ name: 'Nika' });
    // A short number is a name nobody has, not a request: an address with it would open nothing.
    expect(searchTarget('123')).toEqual({ name: '123' });
  });

  it('is not sent on for a telephone number to somebody who may not look up people', async () => {
    signInAs(adminWith(SUPPORT.filter((permission) => permission !== 'users.read'), ['custom']));
    const api = inboxApi({ 'POST /v1/admin/tickets/search': () => ({ items: [] }) });
    const user = userEvent.setup();
    const { router } = renderPanel('/support', api);
    await user.type(searchBox(), '09120000000{Enter}');
    expect(await screen.findByText('No request from anybody of that name.')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/support');
  });

  it('drops an answer that comes after the search was ended', async () => {
    let answer: (value: unknown) => void = () => undefined;
    const api = inboxApi({ 'POST /v1/admin/tickets/search': () => new Promise((resolve) => (answer = resolve)) });
    const user = userEvent.setup();
    renderPanel('/support', api);
    await rowOf('Omid Rad');
    await user.type(searchBox(), 'Nika{Enter}');
    await waitFor(() => expect(api.of('POST /v1/admin/tickets/search')).toHaveLength(1));
    await user.clear(searchBox());
    answer({ items: [] });
    await waitFor(() => expect(main().queryByText('No request from anybody of that name.')).toBeNull());
    expect(await rowOf('Omid Rad')).toBeTruthy();
  });
});

describe('the inbox by keyboard', () => {
  const three = () => page(['First', 'Second', 'Third'].map((name, index) => summaryOf(`3${index + 1}`, { ...waits(5 - index, 20), user: { id: NIKA, name: `${name} Person`, status: 'active' } })));
  const link = async (name: string) => within(await rowOf(`${name} Person`)).getByRole('link');

  it('moves through the requests with J and K, marks the row reached and opens it with Enter, keeping the view for the way back', async () => {
    const api = inboxApi({ 'GET /v1/admin/tickets': three, 'GET /v1/admin/tickets/32': () => detailOf('32'), 'GET /v1/admin/support/replies': () => ({ items: [] }) });
    const user = userEvent.setup();
    const { router } = renderPanel('/support?view=waiting', api);
    await rowOf('Third Person');
    // The keys are named for a screen reader as one sentence.
    expect(screen.getByText('J and K move through the list, Enter opens')).toBeTruthy();
    await user.keyboard('j');
    expect(document.activeElement).toBe(await link('First'));
    expect((await rowOf('First Person')).getAttribute('data-active')).toBe('true');
    await user.keyboard('jj');
    expect(document.activeElement).toBe(await link('Third'));
    // The last row stays the last.
    await user.keyboard('j');
    expect(document.activeElement).toBe(await link('Third'));
    await user.keyboard('k');
    expect(document.activeElement).toBe(await link('Second'));
    expect((await rowOf('Second Person')).getAttribute('data-active')).toBe('true');
    expect((await rowOf('Third Person')).hasAttribute('data-active')).toBe(false);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/support/32'));
    expect(router.state.location.state).toEqual({ from: '?view=waiting' });
  });

  it('starts from the last request with K, and leaves the keys to the search and to a modifier', async () => {
    const user = userEvent.setup();
    renderPanel('/support', inboxApi({ 'GET /v1/admin/tickets': three }));
    await rowOf('Third Person');
    await user.click(searchBox());
    await user.keyboard('jk');
    expect(searchBox().value).toBe('jk');
    expect(document.activeElement).toBe(searchBox());
    expect(document.querySelector('[data-active]')).toBeNull();
    await user.click(document.body);
    await user.keyboard('{Control>}j{/Control}');
    expect(document.querySelector('[data-active]')).toBeNull();
    await user.keyboard('k');
    expect(document.activeElement).toBe(await link('Third'));
  });

  it('goes through the late and the others as one list', async () => {
    renderPanel('/support', inboxApi());
    await rowOf('Omid Rad');
    fireEvent.keyDown(document.body, { key: 'j' });
    expect((await rowOf('Nika Rahimi')).getAttribute('data-active')).toBe('true');
    fireEvent.keyDown(document.body, { key: 'j' });
    expect((await rowOf('Omid Rad')).getAttribute('data-active')).toBe('true');
  });
});

describe('the rules the pages share', () => {
  it('reads a list from an address and writes it back, leaving out what it cannot mean', () => {
    const read = (query: string) => ticketListOf(new URLSearchParams(query));
    expect(read('')).toEqual({ view: 'queue', category: null, tag: null });
    expect(read('view=closed&category=billing&tag=3')).toEqual({ view: 'closed', category: null, tag: 3 });
    expect(read('view=nothing&category=nothing&tag=0')).toEqual({ view: 'queue', category: null, tag: null });
    expect(ticketListQuery({ view: 'queue', category: 'billing', tag: 2 })).toEqual({ category: 'billing', tag: '2' });
  });

  it('tells late from soon late', () => {
    const now = Date.parse('2026-11-30T10:00:00.000Z');
    expect(lateness({ dueAt: '2026-11-30T10:00:00.000Z' }, now)).toBe('late');
    expect(lateness({ dueAt: '2026-11-30T11:59:00.000Z' }, now)).toBe('soon');
    expect(lateness({ dueAt: '2026-11-30T12:00:00.000Z' }, now)).toBeNull();
    expect(lateness({ dueAt: undefined }, now)).toBeNull();
  });

  it('words the due time and its tone', () => {
    const now = Date.parse('2026-11-30T10:00:00.000Z');
    expect(dueState('2026-11-30T09:00:00.000Z', now)).toEqual({ tone: 'red', overdue: true, ms: 3_600_000 });
    expect(dueState('2026-11-30T11:30:00.000Z', now).tone).toBe('amber');
    expect(dueState('2026-11-30T15:00:00.000Z', now).tone).toBe('green');
    expect(formatDue(25 * 60_000, 'en')).toBe('25 min');
    expect(formatDue(3 * 3_600_000, 'en')).toBe('3 hr');
    expect(formatDue(26 * 3_600_000, 'fa')).toBe('۱ روز و ۲ ساعت');
    expect(formatDue(26 * 3_600_000, 'en')).toBe('1 day 2 hr');
    // Far from the deadline the hours stand alone (rounded down); near it, and once late, the minutes too.
    expect(formatDue((21 * 60 + 58) * 60_000, 'fa', { minutes: false })).toBe('۲۱ ساعت');
    expect(formatDue((1 * 60 + 32) * 60_000, 'fa', { minutes: true })).toBe('۱ ساعت و ۳۲ دقیقه');
    expect(formatDue((28 * 60 + 10) * 60_000, 'fa', { minutes: false })).toBe('۱ روز و ۴ ساعت');
  });

  it('fills the name, or leaves its place out tidily', () => {
    expect(fillName('Hi {name}, thanks.', 'Nika')).toBe('Hi Nika, thanks.');
    expect(fillName('Hi {name}, thanks.', null)).toBe('Hi, thanks.');
  });

  it('offers on a request the answers of its topic and those of every topic', () => {
    const items = [replyOf('1'), replyOf('2', { category: null }), replyOf('3', { category: 'safety' })];
    expect(repliesFor(items, 'billing').map((reply) => reply.id)).toEqual(['1', '2']);
  });

  it('takes the request’s language, else the first written one', () => {
    expect(replyText(replyOf('1'), 'en')).toEqual({ text: 'Hi {name}, the store refunds within 3 days.', language: 'en', fallback: false });
    expect(replyText(replyOf('1'), 'tr')?.language).toBe('fa');
    expect(replyText(replyOf('1', { body: {} }), 'fa')).toBeNull();
  });
});
