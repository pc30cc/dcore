import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { announcementOf, announcementSummaryOf, daysFromNow, drafter, growthReader, MINA, marketer, settingsOf } from './growthFixtures';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, type Handler } from './panel';

/**
 * `/growth/announcements` and an announcement's page: the list by state, a
 * draft's editor (a save sends only what changed, with the revision read;
 * a refusal lands at its field; a change meanwhile reloads), the live
 * preview in both themes, publishing, ending and deleting behind a
 * confirmation, the counts of a published one, and an ended one that only
 * reads.
 */

beforeEach(() => {
  resetPanel();
  signInAs(marketer);
});

function api(handlers: Record<string, Handler> = {}) {
  return fakeApi({
    'GET /v1/admin/announcements': () => ({
      items: [
        announcementSummaryOf('8'),
        announcementSummaryOf('5', { name: 'Plus week', kind: 'dialog', status: 'published', store: 'bazaar', languages: ['en', 'fa'], startsAt: daysFromNow(-1), endsAt: daysFromNow(6) }),
      ],
      nextCursor: null,
    }),
    'GET /v1/admin/campaign-settings': () => settingsOf(),
    'GET /v1/admin/announcements/8': () => ({ announcement: announcementOf('8') }),
    ...handlers,
  });
}

const alertDialog = () => within(screen.getByRole('alertdialog'));
const frames = () => Array.from(document.querySelectorAll<HTMLElement>('[data-slot="announcement-preview"]'));

describe('the announcement list', () => {
  it('lists announcements with their state, kind, store and languages, each opening its page', async () => {
    const fake = api();
    renderPanel('/growth/announcements', fake);
    const link = await screen.findByRole('link', { name: 'Plus week' });
    expect(link.getAttribute('href')).toBe('/growth/announcements/5');
    const row = link.closest('tr')!;
    expect(within(row).getByText('Showing')).toBeTruthy();
    expect(within(row).getByText('Dialog')).toBeTruthy();
    expect(within(row).getByText('Cafe Bazaar')).toBeTruthy();
    expect(within(row).getByText('فارسی')).toBeTruthy();
    const draft = screen.getByRole('link', { name: 'Announcement 8' }).closest('tr')!;
    expect(within(draft).getByText('Draft')).toBeTruthy();
    expect(within(draft).getByText('Both')).toBeTruthy();
    expect(fake.of('GET /v1/admin/announcements')[0]!.query).toEqual({ limit: '20' });
  });

  it('filters by state in the address and asks the API for that state only', async () => {
    const fake = api();
    const user = userEvent.setup();
    const { router } = renderPanel('/growth/announcements', fake);
    await screen.findByRole('link', { name: 'Plus week' });
    await user.click(screen.getByRole('tab', { name: 'Published' }));
    expect(router.state.location.search).toBe('?status=published');
    await waitFor(() => expect(fake.of('GET /v1/admin/announcements').at(-1)!.query).toEqual({ limit: '20', status: 'published' }));
  });

  it('shows one published past its end as such', async () => {
    const fake = api({ 'GET /v1/admin/announcements': () => ({ items: [announcementSummaryOf('3', { name: 'Old', status: 'published', startsAt: daysFromNow(-9), endsAt: daysFromNow(-2) })], nextCursor: null }) });
    renderPanel('/growth/announcements', fake);
    const row = (await screen.findByRole('link', { name: 'Old' })).closest('tr')!;
    expect(within(row).getByText('Past its end')).toBeTruthy();
  });

  it('offers a first announcement when there is none, and says a filter is empty', async () => {
    const fake = api({ 'GET /v1/admin/announcements': () => ({ items: [], nextCursor: null }) });
    renderPanel('/growth/announcements', fake);
    expect(await screen.findByText('No announcements yet.')).toBeTruthy();
    expect(screen.getAllByRole('link', { name: 'New announcement' })).toHaveLength(2);
    resetPanel();
    signInAs(marketer);
    renderPanel('/growth/announcements?status=ended', fake);
    expect(await screen.findByText('Nothing here.')).toBeTruthy();
  });

  it('gives a reader no new announcement', async () => {
    signInAs(growthReader);
    renderPanel('/growth/announcements', api());
    await screen.findByRole('link', { name: 'Plus week' });
    expect(screen.queryByRole('link', { name: 'New announcement' })).toBeNull();
  });
});

describe('a new draft', () => {
  it('saves the written language with the defaults (a banner for both stores and everyone, a week from the next quarter hour), then opens it', async () => {
    const fake = api({ 'POST /v1/admin/announcements': (call) => [201, { announcement: announcementOf('31', { ...(call.body as object), rev: 1 }) }] });
    const user = userEvent.setup();
    const { router } = renderPanel('/growth/announcements/new', fake);
    await user.type(await screen.findByRole('textbox', { name: 'Name (admins only)' }), 'Voice prompts');
    await user.click(screen.getByRole('tab', { name: 'English' }));
    await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Voice prompts are here');
    await user.type(screen.getByRole('textbox', { name: 'Text' }), 'Answer a prompt{Enter}with your voice.');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/announcements')).toHaveLength(1));
    const body = fake.of('POST /v1/admin/announcements')[0]!.body as Record<string, unknown>;
    expect(body).toMatchObject({
      name: 'Voice prompts',
      kind: 'banner',
      store: null,
      texts: { en: { title: 'Voice prompts are here', body: 'Answer a prompt\nwith your voice.' } },
      link: null,
      audience: { plans: 'any', minVersion: null, maxVersion: null },
      dismissible: true,
    });
    const starts = Date.parse(body['startsAt'] as string);
    expect(starts % (15 * 60_000)).toBe(0);
    expect(Date.parse(body['endsAt'] as string) - starts).toBe(7 * 86_400_000);
    await waitFor(() => expect(router.state.location.pathname).toBe('/growth/announcements/31'));
    expect(await screen.findByText('Draft saved.')).toBeTruthy();
  });

  it('marks a title without its text, and a missing name, and sends nothing', async () => {
    const fake = api();
    const user = userEvent.setup();
    renderPanel('/growth/announcements/new', fake);
    await user.type(await screen.findByRole('textbox', { name: 'Title' }), 'تنها عنوان');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('Give the announcement a name.')).toBeTruthy();
    expect(screen.getByText('A title needs its text, and a text its title.')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Text' }).getAttribute('aria-invalid')).toBe('true');
    expect(fake.of('POST /v1/admin/announcements')).toHaveLength(0);
  });

  it('refuses an end before the start, and one more than 90 days after it', async () => {
    const fake = api();
    const user = userEvent.setup();
    renderPanel('/growth/announcements/new', fake);
    await user.type(await screen.findByRole('textbox', { name: 'Name (admins only)' }), 'Window');
    const start = screen.getByLabelText<HTMLInputElement>('Starts');
    const end = screen.getByLabelText('Ends');
    fireEvent.change(end, { target: { value: '2020-01-01' } });
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('The end must come after the start.')).toBeTruthy();
    const far = new Date(`${start.value}T12:00:00`);
    far.setDate(far.getDate() + 95);
    fireEvent.change(end, { target: { value: `${far.getFullYear()}-${String(far.getMonth() + 1).padStart(2, '0')}-${String(far.getDate()).padStart(2, '0')}` } });
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('At most 90 days after the start.')).toBeTruthy();
    expect(fake.of('POST /v1/admin/announcements')).toHaveLength(0);
  });

  it('refuses a lowest version above the highest', async () => {
    const fake = api();
    const user = userEvent.setup();
    renderPanel('/growth/announcements/new', fake);
    await user.type(await screen.findByRole('textbox', { name: 'Name (admins only)' }), 'Versions');
    await user.type(screen.getByRole('textbox', { name: 'Lowest version code' }), '50');
    await user.type(screen.getByRole('textbox', { name: 'Highest version code' }), '40');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText("The lowest version can't be above the highest.")).toBeTruthy();
    expect(fake.of('POST /v1/admin/announcements')).toHaveLength(0);
  });

  it('sends a link to the plans with the plan shown first, offered by name without billing.read', async () => {
    const fake = api({ 'POST /v1/admin/announcements': (call) => [201, { announcement: announcementOf('32', { ...(call.body as object), rev: 1 }) }] });
    const user = userEvent.setup();
    renderPanel('/growth/announcements/new', fake);
    await user.type(await screen.findByRole('textbox', { name: 'Name (admins only)' }), 'Plus week');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Opens' }), 'plans');
    const first = screen.getByRole('combobox', { name: 'Plan shown first' });
    await waitFor(() => expect(within(first).getAllByRole('option').map((option) => option.textContent)).toEqual(['Any', 'Free', 'Plus', 'Premium']));
    await user.selectOptions(first, 'plus');
    await user.click(screen.getByRole('radio', { name: 'Without a paid plan' }));
    await user.click(screen.getByRole('radio', { name: 'Cafe Bazaar' }));
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/announcements')).toHaveLength(1));
    expect(fake.of('POST /v1/admin/announcements')[0]!.body).toMatchObject({ link: { to: 'plans', plan: 'plus' }, audience: { plans: 'free' }, store: 'bazaar' });
    expect(fake.of('GET /v1/admin/plans')).toHaveLength(0);
  });
});

describe('the pages a banner stands on', () => {
  const page = (name: string) => within(screen.getByRole('group', { name: 'On which pages' })).getByRole('button', { name });
  const pressed = () => ['Home', 'Discover', 'Likes', 'Chats'].filter((name) => page(name).getAttribute('aria-pressed') === 'true');

  it('starts on Discover, takes others, and never none', async () => {
    const fake = api({ 'POST /v1/admin/announcements': (call) => [201, { announcement: announcementOf('33', { ...(call.body as object), rev: 1 }) }] });
    const user = userEvent.setup();
    renderPanel('/growth/announcements/new', fake);
    await user.type(await screen.findByRole('textbox', { name: 'Name (admins only)' }), 'Yalda');
    expect(pressed()).toEqual(['Discover']);
    // The only one left stays.
    await user.click(page('Discover'));
    expect(pressed()).toEqual(['Discover']);
    await user.click(page('Chats'));
    await user.click(page('Home'));
    await user.click(page('Discover'));
    expect(pressed()).toEqual(['Home', 'Chats']);
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/announcements')).toHaveLength(1));
    // In the order of the app's bar, however they were pressed.
    expect((fake.of('POST /v1/admin/announcements')[0]!.body as { audience: object }).audience).toEqual({ plans: 'any', minVersion: null, maxVersion: null, places: ['home', 'chats'] });
  });

  it('keeps the pages of a stored one when something else of its audience changes', async () => {
    const fake = api({
      'GET /v1/admin/announcements/8': () => ({ announcement: announcementOf('8', { audience: { plans: 'any', minVersion: null, maxVersion: null, places: ['chats', 'likes'] } }) }),
      'PATCH /v1/admin/announcements/8': (call) => ({ announcement: announcementOf('8', { ...(call.body as object), rev: 3 }) }),
    });
    const user = userEvent.setup();
    renderPanel('/growth/announcements/8', fake);
    await screen.findByRole('textbox', { name: 'Name (admins only)' });
    expect(pressed()).toEqual(['Likes', 'Chats']);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save draft' }).disabled).toBe(true);
    await user.click(screen.getByRole('radio', { name: 'With a paid plan' }));
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fake.of('PATCH /v1/admin/announcements/8')).toHaveLength(1));
    expect(fake.of('PATCH /v1/admin/announcements/8')[0]!.body).toEqual({ baseRev: 2, audience: { plans: 'paid', minVersion: null, maxVersion: null, places: ['likes', 'chats'] } });
  });

  it('asks nothing of a dialog', async () => {
    const user = userEvent.setup();
    renderPanel('/growth/announcements/8', api());
    await user.click(await screen.findByRole('radio', { name: 'Dialog' }));
    expect(screen.queryByRole('group', { name: 'On which pages' })).toBeNull();
  });
});

describe('the preview', () => {
  it('draws the language being written in the light and the dark theme, in the brand’s colours', async () => {
    const user = userEvent.setup();
    renderPanel('/growth/announcements/8', api());
    await screen.findByRole('textbox', { name: 'Name (admins only)' });
    expect(frames().map((frame) => frame.dataset['theme'])).toEqual(['light', 'dark']);
    for (const frame of frames()) {
      expect(frame.dataset['kind']).toBe('banner');
      expect(within(frame).getByText('Voice prompts are here')).toBeTruthy();
      expect(within(frame).getByText('Try it')).toBeTruthy();
    }
    expect(frames()[0]!.innerHTML).toContain('rgb(91, 33, 182)');
    expect(frames()[1]!.innerHTML).toContain('rgb(196, 181, 253)');
    // A dialog, written in Persian: right to left, the empty text by its label.
    await user.click(screen.getByRole('radio', { name: 'Dialog' }));
    await user.click(screen.getByRole('tab', { name: 'فارسی' }));
    await user.type(screen.getByRole('textbox', { name: 'Title' }), 'صدای شما');
    for (const frame of frames()) {
      expect(frame.dataset['kind']).toBe('dialog');
      const screenOf = frame.querySelector('[lang="fa"]')!;
      expect(screenOf.getAttribute('dir')).toBe('rtl');
      expect(within(frame).getByText('صدای شما')).toBeTruthy();
      expect(within(frame).getByText('Text')).toBeTruthy();
    }
  });
});

describe('a saved draft', () => {
  it('sends only what changed, with the revision read', async () => {
    const fake = api({ 'PATCH /v1/admin/announcements/8': (call) => ({ announcement: announcementOf('8', { ...(call.body as object), rev: 3 }) }) });
    const user = userEvent.setup();
    renderPanel('/growth/announcements/8', fake);
    const name = await screen.findByRole('textbox', { name: 'Name (admins only)' });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save draft' }).disabled).toBe(true);
    await user.clear(name);
    await user.type(name, 'Voice prompts v2');
    await user.click(screen.getByRole('radio', { name: 'Dialog' }));
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fake.of('PATCH /v1/admin/announcements/8')).toHaveLength(1));
    expect(fake.of('PATCH /v1/admin/announcements/8')[0]!.body).toEqual({ baseRev: 2, name: 'Voice prompts v2', kind: 'dialog' });
  });

  it('reads a start with seconds (a publication) as unchanged', async () => {
    const startsAt = new Date(Date.parse(daysFromNow(-1)) + 17_345).toISOString();
    const fake = api({ 'GET /v1/admin/announcements/8': () => ({ announcement: announcementOf('8', { status: 'published', startsAt, publishedAt: startsAt, publishedBy: MINA }) }) });
    renderPanel('/growth/announcements/8', fake);
    await screen.findByRole('textbox', { name: 'Name (admins only)' });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save changes' }).disabled).toBe(true);
    expect(screen.getByText('No unsaved changes')).toBeTruthy();
  });

  it('puts the server’s refusal at its field and opens that language', async () => {
    const fake = api({
      'GET /v1/admin/announcements/8': () => ({ announcement: announcementOf('8', { texts: { fa: { title: 'سلام', body: 'متن' }, en: { title: 'New', body: 'Now.', action: 'Get it on Play' } } }) }),
      'PATCH /v1/admin/announcements/8': () => problem(422, 'field_invalid', { errors: [{ pointer: '/texts/en/action', code: 'store_named', message: 'names a store' }] }),
    });
    const user = userEvent.setup();
    renderPanel('/growth/announcements/8', fake);
    await user.type(await screen.findByRole('textbox', { name: 'Name (admins only)' }), '!');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('The text names a store this build does not show.')).toBeTruthy();
    expect(screen.getByRole('tab', { name: /English/ }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('textbox', { name: /^Button/ }).getAttribute('aria-invalid')).toBe('true');
  });

  it('reloads a draft someone else changed meanwhile', async () => {
    let rev = 2;
    const fake = api({
      'GET /v1/admin/announcements/8': () => ({ announcement: announcementOf('8', { rev, name: rev === 2 ? 'Voice prompts' : 'Renamed by Mina' }) }),
      'PATCH /v1/admin/announcements/8': () => {
        rev = 4;
        return problem(409, 'conflict', { reason: 'stale' });
      },
    });
    const user = userEvent.setup();
    renderPanel('/growth/announcements/8', fake);
    await user.type(await screen.findByRole('textbox', { name: 'Name (admins only)' }), '!');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('Someone else changed this announcement; it was loaded again.')).toBeTruthy();
    await waitFor(() => expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Name (admins only)' }).value).toBe('Renamed by Mina'));
  });

  it('publishes after a confirmation that says until when, with the revision read', async () => {
    const fake = api({ 'POST /v1/admin/announcements/8/publish': () => ({ announcement: announcementOf('8', { rev: 3, status: 'published', publishedAt: '2026-12-10T08:00:00.000Z', publishedBy: MINA }) }) });
    const user = userEvent.setup();
    renderPanel('/growth/announcements/8', fake);
    await user.click(await screen.findByRole('button', { name: 'Publish' }));
    expect(alertDialog().getByText(/^The app shows it from .+ until .+\.$/)).toBeTruthy();
    await user.click(alertDialog().getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/announcements/8/publish')).toHaveLength(1));
    expect(fake.of('POST /v1/admin/announcements/8/publish')[0]!.body).toEqual({ baseRev: 2 });
    expect(await screen.findByText('Announcement published.')).toBeTruthy();
    // Published, it can still change and can be ended; it can no longer be deleted.
    expect(await screen.findByRole('button', { name: 'End now' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete draft' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeTruthy();
    expect(screen.getByText('Published: a save reaches the apps right away.')).toBeTruthy();
  });

  it('saves its changes first when publishing a changed draft', async () => {
    const fake = api({
      'PATCH /v1/admin/announcements/8': (call) => ({ announcement: announcementOf('8', { ...(call.body as object), rev: 3 }) }),
      'POST /v1/admin/announcements/8/publish': () => ({ announcement: announcementOf('8', { rev: 4, status: 'published' }) }),
    });
    const user = userEvent.setup();
    renderPanel('/growth/announcements/8', fake);
    await user.type(await screen.findByRole('textbox', { name: 'Name (admins only)' }), '!');
    await user.click(screen.getByRole('button', { name: 'Publish' }));
    await user.click(alertDialog().getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/announcements/8/publish')).toHaveLength(1));
    expect(fake.of('PATCH /v1/admin/announcements/8')[0]!.body).toEqual({ baseRev: 2, name: 'Voice prompts!' });
    expect(fake.of('POST /v1/admin/announcements/8/publish')[0]!.body).toEqual({ baseRev: 3 });
  });

  it('says why a publication is refused when ten are already live, and keeps the draft', async () => {
    const fake = api({ 'POST /v1/admin/announcements/8/publish': () => problem(409, 'conflict', { reason: 'too_many' }) });
    const user = userEvent.setup();
    renderPanel('/growth/announcements/8', fake);
    await user.click(await screen.findByRole('button', { name: 'Publish' }));
    await user.click(alertDialog().getByRole('button', { name: 'Publish' }));
    expect(await screen.findByText('At most 10 announcements can be published at once; end one first.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Publish' })).toBeTruthy();
    expect(screen.getByText('Draft')).toBeTruthy();
  });

  it('says a published one needs a text, at the texts', async () => {
    const fake = api({
      'GET /v1/admin/announcements/8': () => ({ announcement: announcementOf('8', { texts: {} }) }),
      'POST /v1/admin/announcements/8/publish': () => problem(422, 'field_invalid', { errors: [{ pointer: '/texts', code: 'text_required', message: 'no text' }] }),
    });
    const user = userEvent.setup();
    renderPanel('/growth/announcements/8', fake);
    await user.click(await screen.findByRole('button', { name: 'Publish' }));
    await user.click(alertDialog().getByRole('button', { name: 'Publish' }));
    expect(await screen.findByText('Write a title and text in at least one language.')).toBeTruthy();
  });

  it('deletes a draft after a confirmation and goes back to the list', async () => {
    const fake = api({ 'DELETE /v1/admin/announcements/8': () => undefined });
    const user = userEvent.setup();
    const { router } = renderPanel('/growth/announcements/8', fake);
    await user.click(await screen.findByRole('button', { name: 'Delete draft' }));
    expect(alertDialog().getByText('It can’t be brought back.')).toBeTruthy();
    await user.click(alertDialog().getByRole('button', { name: 'Delete draft' }));
    await waitFor(() => expect(fake.of('DELETE /v1/admin/announcements/8')).toHaveLength(1));
    await waitFor(() => expect(router.state.location.pathname).toBe('/growth/announcements'));
    expect(await screen.findByText('Draft deleted.')).toBeTruthy();
  });

  it('makes a copy under a new name', async () => {
    const fake = api({ 'POST /v1/admin/announcements': (call) => [201, { announcement: announcementOf('40', { name: (call.body as { name: string }).name, rev: 1 }) }] });
    const user = userEvent.setup();
    const { router } = renderPanel('/growth/announcements/8', fake);
    await user.click(await screen.findByRole('button', { name: 'Duplicate' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/announcements')).toHaveLength(1));
    expect(fake.of('POST /v1/admin/announcements')[0]!.body).toEqual({ name: 'Voice prompts (copy)', copyFrom: '8' });
    await waitFor(() => expect(router.state.location.pathname).toBe('/growth/announcements/40'));
  });
});

describe('a published announcement', () => {
  const published = () => announcementOf('8', { status: 'published', startsAt: daysFromNow(-1), publishedAt: daysFromNow(-1), publishedBy: MINA, counts: { shown: 1200, tapped: 300, dismissed: 150 } });

  it('shows about how many people saw, tapped and closed it', async () => {
    renderPanel('/growth/announcements/8', api({ 'GET /v1/admin/announcements/8': () => ({ announcement: published() }) }));
    expect(await screen.findByText('About 1,200 people')).toBeTruthy();
    expect(screen.getByText('About 300 people')).toBeTruthy();
    expect(screen.getByText('25% of those who saw it')).toBeTruthy();
    expect(screen.getByText('Showing')).toBeTruthy();
  });

  it('says when its counts cannot be read', async () => {
    renderPanel('/growth/announcements/8', api({ 'GET /v1/admin/announcements/8': () => ({ announcement: { ...published(), counts: null } }) }));
    expect(await screen.findByText('Can’t be read right now.')).toBeTruthy();
  });

  it('ends after a confirmation, and then only reads', async () => {
    let ended = false;
    const fake = api({
      'GET /v1/admin/announcements/8': () => ({ announcement: ended ? { ...published(), rev: 4, status: 'ended', endedAt: daysFromNow(0), endedBy: MINA } : published() }),
      'POST /v1/admin/announcements/8/end': () => {
        ended = true;
        return { announcement: { ...published(), rev: 4, status: 'ended', endedAt: daysFromNow(0), endedBy: MINA } };
      },
    });
    const user = userEvent.setup();
    renderPanel('/growth/announcements/8', fake);
    await user.click(await screen.findByRole('button', { name: 'End now' }));
    await user.click(alertDialog().getByRole('button', { name: 'End now' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/announcements/8/end')).toHaveLength(1));
    expect(fake.of('POST /v1/admin/announcements/8/end')[0]!.body).toEqual({ baseRev: 2 });
    expect(await screen.findByText('Announcement ended.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'End now' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Name (admins only)' }).matches(':disabled')).toBe(true);
    expect(screen.getAllByText('Ended').length).toBeGreaterThan(0);
  });

  it('reloads an announcement ended meanwhile', async () => {
    const fake = api({
      'GET /v1/admin/announcements/8': () => ({ announcement: published() }),
      'PATCH /v1/admin/announcements/8': () => problem(409, 'conflict', { reason: 'announcement_locked' }),
    });
    const user = userEvent.setup();
    renderPanel('/growth/announcements/8', fake);
    await user.type(await screen.findByRole('textbox', { name: 'Name (admins only)' }), '!');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('An ended announcement can’t change.')).toBeTruthy();
    await waitFor(() => expect(fake.of('GET /v1/admin/announcements/8').length).toBeGreaterThan(1));
  });
});

describe('without campaigns.write', () => {
  it('reads an announcement with nothing to change', async () => {
    signInAs(growthReader);
    renderPanel('/growth/announcements/8', api());
    const name = await screen.findByRole('textbox', { name: 'Name (admins only)' });
    expect(name.matches(':disabled')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Duplicate' })).toBeNull();
    // The preview still draws it.
    expect(frames()).toHaveLength(2);
  });

  it('refuses a new announcement to a role that only reads them', async () => {
    signInAs(growthReader);
    renderPanel('/growth/announcements/new', api());
    expect((await screen.findAllByText('No access')).length).toBeGreaterThan(0);
  });

  it('lets a drafter publish (campaigns.send is not needed)', async () => {
    signInAs(drafter);
    renderPanel('/growth/announcements/8', api());
    expect(await screen.findByRole('button', { name: 'Publish' })).toBeTruthy();
  });

  it('opens the list in Persian', async () => {
    signInAs(adminWith(['campaigns.read'], ['custom']));
    renderPanel('/growth/announcements', api(), { locale: 'fa' });
    expect(await screen.findByRole('heading', { level: 1, name: 'بنر و پیام داخل اپ' })).toBeTruthy();
    expect(await screen.findByText('در حال نمایش')).toBeTruthy();
  });
});

describe('the audit log', () => {
  it('links an announcement’s rows to it, and a deleted draft’s to the list', async () => {
    signInAs(adminWith(['audit.read', 'campaigns.read'], ['custom']));
    const rows = () => ({
      items: [
        { id: '2', at: '2026-12-10T10:00:00.000Z', admin: { id: '9', displayName: 'Staff Admin' }, action: 'announcement.publish', targetType: 'announcement', targetRef: '7', ip: null, detail: {} },
        { id: '1', at: '2026-12-10T09:00:00.000Z', admin: { id: '9', displayName: 'Staff Admin' }, action: 'announcement.delete', targetType: 'announcement', targetRef: '6', ip: null, detail: {} },
      ],
      nextCursor: null,
    });
    renderPanel('/system/audit', fakeApi({ 'GET /v1/admin/audit': rows, 'GET /v1/admin/audit/admins': () => ({ items: [] }) }));
    const published = await screen.findByRole('link', { name: '7' });
    expect(published.getAttribute('href')).toBe('/growth/announcements/7');
    expect(within(published.closest('tr')!).getByText('Announcement published')).toBeTruthy();
    expect(screen.getByRole('link', { name: '6' }).getAttribute('href')).toBe('/growth/announcements');
  });
});
