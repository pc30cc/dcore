import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { endOf, penaltyBody, penaltyProblems, personLocale, prefilledMessage } from '../src/lib/users';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, type Call } from './panel';
import { MODERATOR, moderatorAdmin, person, readOnlyAdmin, reasons, summary } from './userFixtures';

beforeEach(() => {
  resetPanel();
  signInAs(moderatorAdmin);
});

describe('user rules', () => {
  it('reads a person’s language from their locale, English when the product does not ship it', () => {
    expect(personLocale('fa-IR')).toBe('fa');
    expect(personLocale('tr')).toBe('tr');
    expect(personLocale('de')).toBe('en');
  });

  it('pre-fills the message in the person’s language', () => {
    expect(prefilledMessage(reasons, 'spam', 'fa')).toBe('از حساب شما پیام‌های ناخواسته یا تبلیغاتی فرستاده شده است.');
    expect(prefilledMessage(reasons, 'nope', 'fa')).toBe('');
  });

  it('ends a period from a preset or at the end of a chosen day, and refuses what is not ahead', () => {
    const now = Date.parse('2026-11-26T10:00:00.000Z');
    expect(endOf('3d', '', now)).toEqual({ endsAt: '2026-11-29T10:00:00.000Z' });
    expect(endOf('permanent', '', now)).toEqual({});
    expect(endOf('', '', now)).toEqual({ error: 'action.error.until' });
    expect(endOf('date', '2026-11-20', now)).toEqual({ error: 'action.error.untilPast' });
    expect(endOf('date', '2026-12-01', now).endsAt).toBe(new Date('2026-12-01T23:59:00').toISOString());
    expect(endOf('date', '', now)).toEqual({ error: 'action.error.date' });
  });

  it('puts the end’s problem on the date field once “a date” is chosen', () => {
    const now = Date.parse('2026-11-26T10:00:00.000Z');
    const form = { reason: 'spam' as const, message: 'Stop.', until: 'date' as const, date: '', note: '' };
    expect(penaltyProblems('suspend', form, now)).toEqual({ date: 'action.error.date' });
    expect(penaltyProblems('ban', { ...form, date: '2026-11-20' }, now)).toEqual({ date: 'action.error.untilPast' });
    expect(penaltyProblems('suspend', { ...form, until: '' }, now)).toEqual({ until: 'action.error.until' });
  });

  it('builds the exact body of each kind', () => {
    const now = Date.parse('2026-11-26T10:00:00.000Z');
    const form = { reason: 'spam' as const, message: ' Stop. ', until: '7d' as const, date: '', note: '' };
    expect(penaltyBody('warn', form, now)).toEqual({ reason: 'spam', reasonText: 'Stop.' });
    expect(penaltyBody('suspend', { ...form, note: ' second ' }, now, '77')).toEqual({ reason: 'spam', reasonText: 'Stop.', note: 'second', endsAt: '2026-12-03T10:00:00.000Z', reportId: '77' });
    expect(penaltyBody('ban', { ...form, until: 'permanent' }, now)).toEqual({ reason: 'spam', reasonText: 'Stop.' });
    expect(penaltyBody('shadowban', form, now)).toEqual({ reason: 'spam', endsAt: '2026-12-03T10:00:00.000Z' });
    expect(penaltyProblems('suspend', { ...form, until: '' }, now)).toEqual({ until: 'action.error.until' });
    expect(penaltyProblems('shadowban', { ...form, message: '' }, now)).toEqual({});
    expect(penaltyProblems('warn', { ...form, reason: '', message: ' ' }, now)).toEqual({ reason: 'form.required', message: 'form.required' });
  });
});

describe('the users page', () => {
  const people = [
    person('aaaaaaaaaaaaa', { name: 'Sara Ahmadi', shadowbanned: true, age: 31, plan: { key: 'plus', names: { en: 'Plus', fa: 'پلاس' }, until: '2027-01-20T10:00:00.000Z', renews: true } }),
    person('bbbbbbbbbbbbb', { name: 'علی رضایی', status: 'banned', test: true, gender: 'man', city: null }),
  ];
  const chips = () => within(screen.getByRole('group', { name: 'Make the list smaller' }));
  const search = () => within(screen.getByRole('search'));

  it('says of each person who they are, where they live, their plan and how they stand, and loads more with the cursor', async () => {
    const api = fakeApi({
      'GET /v1/admin/users': (call) => (call.query['cursor'] === 'c2' ? { items: [person('ccccccccccccc', { name: 'Zeynep Kaya' })], nextCursor: null } : { items: people, nextCursor: 'c2' }),
    });
    const user = userEvent.setup();
    renderPanel('/users', api);
    const row = (await screen.findByText('Sara Ahmadi')).closest('li')!;
    expect(row.textContent).toContain('age 31 · Woman');
    expect(within(row).getByText('Plus')).toBeTruthy();
    expect(within(row).getAllByText('Shiraz').length).toBeGreaterThan(0);
    expect(within(row).getByText('Hidden')).toBeTruthy();
    const second = screen.getByText('علی رضایی').closest('li')!;
    // Where nobody's city is known nothing is said: the country is the same word for everybody.
    expect(within(second).queryByText('Iran')).toBeNull();
    expect(within(second).getByText('Banned')).toBeTruthy();
    expect(within(second).getByRole('img', { name: 'Test account' })).toBeTruthy();
    expect(within(second).getByText('No plan')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('Zeynep Kaya')).toBeTruthy();
    const cursors = api.of('GET /v1/admin/users').map((c) => c.query['cursor'] ?? null);
    expect(cursors[0]).toBeNull();
    expect(cursors.at(-1)).toBe('c2');
  });

  it('keeps what is chosen in the address, as many chips as one likes, and gives everybody back at once', async () => {
    const api = fakeApi({
      'GET /v1/admin/users': () => ({ items: people, nextCursor: null }),
      'GET /v1/admin/users/cities': () => ({
        items: [
          { id: 112931, name: { en: 'Tehran', fa: 'تهران' }, people: 40 },
          { id: 115019, name: { en: 'Shiraz', fa: 'شیراز' }, people: 12 },
        ],
      }),
    });
    const user = userEvent.setup();
    const { router } = renderPanel('/users', api);
    await screen.findByText('Sara Ahmadi');
    // The cities are asked for only when one is wanted.
    expect(api.of('GET /v1/admin/users/cities')).toHaveLength(0);
    await user.click(chips().getByRole('button', { name: 'City' }));
    const picker = await screen.findByRole('dialog', { name: 'Which city?' });
    await user.type(within(picker).getByRole('textbox', { name: 'Name of the city' }), 'شیر');
    await waitFor(() => expect(within(picker).queryByText('Tehran')).toBeNull());
    await user.click(await within(picker).findByRole('button', { name: /Shiraz/ }));
    await waitFor(() => expect(router.state.location.search).toBe('?city=115019'));
    await user.click(chips().getByRole('button', { name: 'Women' }));
    await user.click(chips().getByRole('button', { name: 'New this week' }));
    await waitFor(() => expect(router.state.location.search).toBe('?city=115019&gender=woman&new=1'));
    expect(chips().getByRole('button', { name: 'Women' }).getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(api.of('GET /v1/admin/users').at(-1)?.query).toEqual({ city: '115019', gender: 'woman', new: '1', limit: '20' }));
    // A state of the account is one of a few, behind its own chip.
    await user.click(chips().getByRole('button', { name: 'Account state' }));
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Banned' }));
    await waitFor(() => expect(router.state.location.search).toBe('?city=115019&gender=woman&new=1&filter=banned'));
    // Women and men are one question: the other answer takes the first one's place, a second press takes it back.
    await user.click(chips().getByRole('button', { name: 'Men' }));
    await waitFor(() => expect(router.state.location.search).toContain('gender=man'));
    await user.click(chips().getByRole('button', { name: 'Men' }));
    await waitFor(() => expect(router.state.location.search).not.toContain('gender'));
    await user.click(chips().getByRole('button', { name: 'Show everybody' }));
    await waitFor(() => expect(router.state.location.search).toBe(''));
  });

  it('shows and asks only what the role may ask, whatever the address says', async () => {
    signInAs(readOnlyAdmin);
    const api = fakeApi({ 'GET /v1/admin/users': () => ({ items: people, nextCursor: null }) });
    const user = userEvent.setup();
    renderPanel('/users?filter=shadowbanned&complaint=1&gender=woman', api);
    await screen.findByText('Sara Ahmadi');
    // Every read, however often: the API would refuse the two others.
    expect(api.of('GET /v1/admin/users').every((c) => JSON.stringify(c.query) === JSON.stringify({ gender: 'woman', limit: '20' }))).toBe(true);
    expect(chips().queryByRole('button', { name: 'Complained about' })).toBeNull();
    await user.click(chips().getByRole('button', { name: 'Account state' }));
    await screen.findByRole('menuitemcheckbox', { name: 'Banned' });
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Hidden' })).toBeNull();
  });

  it('searches with the text in the body only, never in the URL nor in the browser’s storage, and goes back to the list', async () => {
    const api = fakeApi({
      'GET /v1/admin/users': () => ({ items: people, nextCursor: null }),
      'POST /v1/admin/users/search': () => ({ items: [{ ...people[0]!, matchedBy: 'phone' }] }),
    });
    const user = userEvent.setup();
    const { router } = renderPanel('/users', api);
    await screen.findByText('علی رضایی');
    // A plain text box in a search form: no browser clear button beside the panel's own.
    const box = search().getByRole('textbox', { name: 'Search' });
    expect(box.getAttribute('type')).toBe('text');
    await user.type(box, '+98 ۹۱۲ 123 4567');
    await user.click(search().getByRole('button', { name: 'Search' }));
    expect(await screen.findByText('by phone number')).toBeTruthy();
    expect(screen.getByText('1 person found').getAttribute('role')).toBe('status');
    expect(screen.queryByText('علی رضایی')).toBeNull();
    // Persian digits are the same number.
    expect(api.of('POST /v1/admin/users/search').map((c) => c.body)).toEqual([{ q: '+98 912 123 4567' }]);
    expect(router.state.location.pathname + router.state.location.search).toBe('/users');
    expect(JSON.stringify(router.state.location.state ?? null)).not.toContain('912');
    expect(api.calls.every((c) => !JSON.stringify([c.path, c.query]).includes('912'))).toBe(true);
    expect(JSON.stringify([{ ...window.localStorage }, { ...window.sessionStorage }])).not.toMatch(/912|۹۱۲|Sara/);
    await user.click(search().getByRole('button', { name: 'Clear search' }));
    expect(await screen.findByText('علی رضایی')).toBeTruthy();
  });

  it('takes a long number for a handset first, for a role that sees linked accounts, else for an order', async () => {
    const handset = '127439204257382506';
    const found = { ...person('ccccccccccccc', { name: 'Zeynep Kaya' }), matchedBy: 'device', device: { id: handset, lastUsedAt: new Date(Date.now() - 3 * 3_600_000).toISOString() } };
    const handlers = { 'GET /v1/admin/users': () => ({ items: people, nextCursor: null }), 'POST /v1/admin/users/search': (call: Call) => ({ items: (call.body as { by?: string }).by === 'device' ? [found] : [] }) };
    const api = fakeApi(handlers);
    const user = userEvent.setup();
    const { unmount } = renderPanel('/users', api);
    await screen.findByText('Sara Ahmadi');
    await user.type(search().getByRole('textbox'), `${handset}{Enter}`);
    expect(await screen.findByText('Zeynep Kaya')).toBeTruthy();
    expect(screen.getByText('Last used this handset: 3 hours ago')).toBeTruthy();
    expect(api.of('POST /v1/admin/users/search').map((c) => c.body)).toEqual([{ q: handset, by: 'device' }]);
    unmount();
    resetPanel();
    signInAs(readOnlyAdmin);
    const reader = fakeApi(handlers);
    renderPanel('/users', reader);
    await screen.findByText('Sara Ahmadi');
    await user.type(search().getByRole('textbox'), `${handset}{Enter}`);
    expect(await screen.findByText('Nobody found')).toBeTruthy();
    expect(reader.of('POST /v1/admin/users/search').map((c) => c.body)).toEqual([{ q: handset }]);
  });

  it('looks up once what a visit brings with it, and keeps it out of the address and the history', async () => {
    const api = fakeApi({
      'GET /v1/admin/users': () => ({ items: people, nextCursor: null }),
      'POST /v1/admin/users/search': () => ({ items: [{ ...people[0]!, matchedBy: 'phone' }] }),
    });
    const { router } = renderPanel('/users?gender=woman', api);
    await screen.findByText('علی رضایی');
    await act(() => router.navigate('/users?gender=woman', { state: { search: '+989121234567' } }));
    expect(await screen.findByText('by phone number')).toBeTruthy();
    expect(search().getByRole<HTMLInputElement>('textbox').value).toBe('+989121234567');
    expect(api.of('POST /v1/admin/users/search')).toHaveLength(1);
    await waitFor(() => expect(router.state.location.state).toBeNull());
    expect(router.state.location.search).toBe('?gender=woman');
  });

  it('moves no chip when the first one is pressed: what gives everybody back is always there', async () => {
    const user = userEvent.setup();
    renderPanel('/users', fakeApi({ 'GET /v1/admin/users': () => ({ items: people, nextCursor: null }) }));
    await screen.findByText('Sara Ahmadi');
    const order = () => chips().getAllByRole('button').map((chip) => chip.textContent);
    const all = () => chips().getByRole('button', { name: 'Show everybody' });
    const before = order();
    expect(all().getAttribute('aria-pressed')).toBe('true');
    await user.click(chips().getByRole('button', { name: 'Women' }));
    expect(order()).toEqual(before);
    expect(all().getAttribute('aria-pressed')).toBe('false');
    await user.click(all());
    expect(order()).toEqual(before);
    expect(all().getAttribute('aria-pressed')).toBe('true');
  });

  it('keeps the chips still while a search answers, and gives them back after the search is cleared', async () => {
    const api = fakeApi({
      'GET /v1/admin/users': () => ({ items: people, nextCursor: null }),
      'POST /v1/admin/users/search': () => ({ items: [people[0]!] }),
    });
    const user = userEvent.setup();
    renderPanel('/users', api);
    await screen.findByText('علی رضایی');
    await user.type(search().getByRole('textbox', { name: 'Search' }), 'Sara');
    await user.click(search().getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(screen.queryByText('علی رضایی')).toBeNull());
    expect(chips().getByRole<HTMLButtonElement>('button', { name: 'Women' }).disabled).toBe(true);
    await user.click(search().getByRole('button', { name: 'Clear search' }));
    expect(await screen.findByText('علی رضایی')).toBeTruthy();
    expect(chips().getByRole<HTMLButtonElement>('button', { name: 'Women' }).disabled).toBe(false);
  });

  it('shows only the error when the list fails to load, never “Nobody yet” under it', async () => {
    renderPanel('/users', fakeApi({ 'GET /v1/admin/users': () => problem(503, 'service_unavailable') }));
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.queryByText('Nobody yet')).toBeNull();
  });

  it('offers everybody again when nobody fits what is chosen', async () => {
    const api = fakeApi({ 'GET /v1/admin/users': (call) => ({ items: call.query['plan'] ? [] : people, nextCursor: null }) });
    const user = userEvent.setup();
    const { router } = renderPanel('/users?plan=1', api);
    await screen.findByText('Nobody fits all of these');
    await user.click(within(screen.getByRole('main')).getAllByRole('button', { name: 'Show everybody' }).at(-1)!);
    expect(await screen.findByText('Sara Ahmadi')).toBeTruthy();
    expect(router.state.location.search).toBe('');
  });

  it('names cities in the panel’s language, and never a code', async () => {
    renderPanel('/users', fakeApi({ 'GET /v1/admin/users': () => ({ items: [person('aaaaaaaaaaaaa', { country: 'TR' })], nextCursor: null }) }), { locale: 'tr' });
    expect((await screen.findAllByText('Şiraz')).length).toBeGreaterThan(0);
    expect(screen.queryByText(/^(TR|Shiraz)$/)).toBeNull();
  });

  it('opens a person’s page from a row', async () => {
    const api = fakeApi({ 'GET /v1/admin/users': () => ({ items: people, nextCursor: null }) });
    const user = userEvent.setup();
    const { router } = renderPanel('/users', api);
    await user.click(await screen.findByText('Sara Ahmadi'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/users/aaaaaaaaaaaaa'));
  });

  it('is hidden from a role without users.read, and sends nothing', async () => {
    signInAs(adminWith(['billing.read'], ['finance']));
    const api = fakeApi({});
    renderPanel('/users', api);
    await screen.findByText('No access');
    const nav = screen.getByRole('navigation', { name: 'Sections' });
    expect(within(nav).queryByRole('link', { name: /People/ })).toBeNull();
    await waitFor(() => expect(api.calls.filter((call) => call.path.startsWith('/v1/admin/users'))).toHaveLength(0));
  });

  it('shows the navigation item to a role that reads users', async () => {
    signInAs(adminWith(MODERATOR, ['moderator']));
    renderPanel('/users', fakeApi({ 'GET /v1/admin/users': () => ({ items: [], nextCursor: null }) }));
    expect(await screen.findByText('Nobody yet')).toBeTruthy();
    expect(within(screen.getByRole('navigation', { name: 'Sections' })).getByRole('link', { name: /People/ })).toBeTruthy();
  });

  it('speaks Persian, right to left', async () => {
    const api = fakeApi({ 'GET /v1/admin/users': () => ({ items: people, nextCursor: null }) });
    renderPanel('/users', api, { locale: 'fa' });
    expect(await screen.findByRole('heading', { name: 'آدم‌ها' })).toBeTruthy();
    const row = (await screen.findByText('Sara Ahmadi')).closest('li')!;
    expect(document.documentElement.dir).toBe('rtl');
    expect(row.textContent).toContain('۳۱ ساله، زن');
    expect(within(row).getByText('پنهان')).toBeTruthy();
    expect(within(row).getByText('پلاس')).toBeTruthy();
    const second = screen.getByText('علی رضایی').closest('li')!;
    expect(within(second).getByRole('img', { name: 'آزمایشی' })).toBeTruthy();
    expect(within(second).getByText('برای همیشه بیرون')).toBeTruthy();
  });

  it('speaks Turkish', async () => {
    renderPanel('/users', fakeApi({ 'GET /v1/admin/users': () => ({ items: people, nextCursor: null }) }), { locale: 'tr' });
    expect(await screen.findByRole('heading', { name: 'Kişiler' })).toBeTruthy();
    const row = (await screen.findByText('Sara Ahmadi')).closest('li')!;
    expect(within(row).getByText('Gizli')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Test hesabı' })).toBeTruthy();
  });
});

describe('the users page: keys', () => {
  const people = [summary('aaaaaaaaaaaaa', { name: 'Sara Ahmadi' }), summary('bbbbbbbbbbbbb', { name: 'Leo Brandt' }), summary('ccccccccccccc', { name: 'Zeynep Kaya' })];
  const rowOf = (name: string) => screen.getByText(name).closest('li')!;

  it('moves through the rows with J and K, marks the row reached and opens it with Enter', async () => {
    const api = fakeApi({ 'GET /v1/admin/users': () => ({ items: people, nextCursor: null }) });
    const user = userEvent.setup();
    const { router } = renderPanel('/users', api);
    await screen.findByText('Zeynep Kaya');
    // The keys are named for a screen reader as one sentence.
    expect(screen.getByText('J and K move through the list, Enter opens')).toBeTruthy();
    await user.keyboard('j');
    expect(document.activeElement).toBe(within(rowOf('Sara Ahmadi')).getByRole('link'));
    expect(rowOf('Sara Ahmadi').getAttribute('data-active')).toBe('true');
    await user.keyboard('jj');
    expect(document.activeElement).toBe(within(rowOf('Zeynep Kaya')).getByRole('link'));
    // The last row stays the last.
    await user.keyboard('j');
    expect(document.activeElement).toBe(within(rowOf('Zeynep Kaya')).getByRole('link'));
    await user.keyboard('k');
    expect(document.activeElement).toBe(within(rowOf('Leo Brandt')).getByRole('link'));
    expect(rowOf('Leo Brandt').getAttribute('data-active')).toBe('true');
    expect(rowOf('Zeynep Kaya').hasAttribute('data-active')).toBe(false);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/users/bbbbbbbbbbbbb'));
  });

  it('starts from the last row with K, and leaves the keys to a field being typed in', async () => {
    const api = fakeApi({ 'GET /v1/admin/users': () => ({ items: people, nextCursor: null }) });
    const user = userEvent.setup();
    renderPanel('/users', api);
    await screen.findByText('Zeynep Kaya');
    const box = within(screen.getByRole('search')).getByRole('textbox', { name: 'Search' });
    await user.click(box);
    await user.keyboard('jk');
    expect((box as HTMLInputElement).value).toBe('jk');
    expect(document.activeElement).toBe(box);
    expect(document.querySelector('[data-active]')).toBeNull();
    await user.click(document.body);
    await user.keyboard('k');
    expect(document.activeElement).toBe(within(rowOf('Zeynep Kaya')).getByRole('link'));
  });

  it('leaves the keys alone with a modifier held', async () => {
    renderPanel('/users', fakeApi({ 'GET /v1/admin/users': () => ({ items: people, nextCursor: null }) }));
    const user = userEvent.setup();
    await screen.findByText('Zeynep Kaya');
    await user.keyboard('{Alt>}j{/Alt}');
    expect(document.querySelector('[data-active]')).toBeNull();
  });
});
