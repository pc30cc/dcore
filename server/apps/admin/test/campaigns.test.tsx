import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { audienceOf, campaignOf, drafter, growthReader, marketer, MINA, resultsOf, settingsOf, summaryOf, TESTER, VERSION, VERSION2 } from './growthFixtures';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, type Handler } from './panel';
import { zoneName } from '../src/lib/campaigns';

/**
 * `/growth/campaigns` and a campaign's page: the list by state, the sending
 * rules, a draft's editor (a save sends only what changed, with the
 * revision read; a refusal lands at its field; a change meanwhile reloads),
 * scheduling and cancelling behind a confirmation, the results, the test
 * push, and the read-only summary of a campaign that no longer changes.
 */

beforeEach(() => {
  resetPanel();
  signInAs(marketer);
});

function api(handlers: Record<string, Handler> = {}) {
  return fakeApi({
    'GET /v1/admin/campaigns': () => ({ items: [summaryOf('8'), summaryOf('5', { name: 'Video calls', status: 'sending', store: 'bazaar', mode: 'local', startsAt: '2026-11-29T15:30:00.000Z', results: { sent: 9311, opened: 1197 } })], nextCursor: null }),
    'GET /v1/admin/campaign-settings': () => settingsOf(),
    'GET /v1/admin/campaigns/8': () => ({ campaign: campaignOf('8') }),
    ...handlers,
  });
}

const dialog = () => within(screen.getByRole('dialog'));
const alertDialog = () => within(screen.getByRole('alertdialog'));

describe('the campaign list', () => {
  it('lists campaigns with their state, store and figures, each opening its page', async () => {
    const fake = api();
    renderPanel('/growth/campaigns', fake);
    const link = await screen.findByRole('link', { name: 'Video calls' });
    expect(link.getAttribute('href')).toBe('/growth/campaigns/5');
    const row = link.closest('tr')!;
    expect(within(row).getByText('Sending')).toBeTruthy();
    expect(within(row).getByText('Cafe Bazaar')).toBeTruthy();
    expect(within(row).getByText('9,311')).toBeTruthy();
    expect(fake.of('GET /v1/admin/campaigns')[0]!.query).toEqual({ limit: '20' });
  });

  it('filters by state in the address and asks the API for that state only', async () => {
    const fake = api();
    const user = userEvent.setup();
    const { router } = renderPanel('/growth/campaigns', fake);
    await screen.findByRole('link', { name: 'Video calls' });
    await user.click(screen.getByRole('tab', { name: 'Ended' }));
    expect(router.state.location.search).toBe('?status=ended');
    await waitFor(() => expect(fake.of('GET /v1/admin/campaigns').at(-1)!.query).toEqual({ limit: '20', status: 'ended' }));
  });

  it('loads the next page by its cursor', async () => {
    const fake = api({
      'GET /v1/admin/campaigns': (call) =>
        call.query.cursor === 'c2' ? { items: [summaryOf('2', { name: 'Older one', status: 'done' })], nextCursor: null } : { items: [summaryOf('9', { name: 'Newest' })], nextCursor: 'c2' },
    });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns', fake);
    await screen.findByRole('link', { name: 'Newest' });
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByRole('link', { name: 'Older one' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('offers a first campaign when there is none, and says a filter is empty', async () => {
    const fake = api({ 'GET /v1/admin/campaigns': () => ({ items: [], nextCursor: null }) });
    renderPanel('/growth/campaigns', fake);
    expect(await screen.findByText('No campaigns yet.')).toBeTruthy();
    expect(screen.getAllByRole('link', { name: 'New campaign' })).toHaveLength(2);
    resetPanel();
    signInAs(marketer);
    renderPanel('/growth/campaigns?status=draft', fake);
    expect(await screen.findByText('Nothing here.')).toBeTruthy();
  });

  it('says the list could not be read and tries again', async () => {
    let fail = true;
    const fake = api({ 'GET /v1/admin/campaigns': () => (fail ? problem(500, 'internal') : { items: [summaryOf('8')], nextCursor: null }) });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns', fake);
    expect(await screen.findByText('It could not be loaded')).toBeTruthy();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('link', { name: 'Campaign 8' })).toBeTruthy();
  });

  it('shows a local-time campaign by its own day and hour, whatever the admin’s zone', async () => {
    const zone = process.env['TZ'];
    // Tehran: the stored first instant (the wall time at UTC+14) falls on the day before here.
    process.env['TZ'] = 'Asia/Tehran';
    try {
      const fake = api({
        'GET /v1/admin/campaigns': () => ({
          items: [summaryOf('6', { name: 'Morning', status: 'scheduled', mode: 'local', startsAt: '2026-12-03T19:00:00.000Z', local: { date: '2026-12-04', time: '09:00' } })],
          nextCursor: null,
        }),
      });
      renderPanel('/growth/campaigns', fake);
      const row = (await screen.findByRole('link', { name: 'Morning' })).closest('tr')!;
      expect(within(row).getAllByText('Dec 4, 2026 at 09:00').length).toBeGreaterThan(0);
      expect(within(row).queryByText(/Dec 3/)).toBeNull();
    } finally {
      if (zone === undefined) delete process.env['TZ'];
      else process.env['TZ'] = zone;
    }
  });

  it('gives a reader no new campaign', async () => {
    signInAs(growthReader);
    renderPanel('/growth/campaigns', api());
    await screen.findByRole('link', { name: 'Video calls' });
    expect(screen.queryByRole('link', { name: 'New campaign' })).toBeNull();
  });
});

describe('the sending rules', () => {
  it('saves the quiet hours and the daily limit with the version read; the rate needs config.write', async () => {
    const fake = api({ 'PUT /v1/admin/campaign-settings': (call) => settingsOf({ ...(call.body as object), version: VERSION2 }) });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns', fake);
    await user.click(await screen.findByRole('button', { name: 'Sending rules' }));
    const from = await dialog().findByRole('combobox', { name: 'From' });
    // Read-only for a sender without config.write: the lock is part of its label.
    const rateField = dialog().getByRole<HTMLInputElement>('textbox', { name: /^Pushes a minute, at most/ });
    expect(rateField.disabled).toBe(true);
    expect(rateField.labels?.[0]?.textContent).toContain('Read only');
    await user.selectOptions(from, '23:00');
    const perDay = dialog().getByRole('textbox', { name: 'Campaigns started a day, at most' });
    await user.clear(perDay);
    await user.type(perDay, '5');
    await user.click(dialog().getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fake.of('PUT /v1/admin/campaign-settings')).toHaveLength(1));
    expect(fake.of('PUT /v1/admin/campaign-settings')[0]!.body).toEqual({ baseVersion: VERSION, quietHours: { start: '23:00', end: '09:00' }, ratePerMinute: 5000, maxPerDay: 5 });
    expect(await screen.findByText('Sending rules saved.')).toBeTruthy();
  });

  it('refuses equal start and end, and a limit out of range, without sending', async () => {
    const fake = api();
    const user = userEvent.setup();
    renderPanel('/growth/campaigns', fake);
    await user.click(await screen.findByRole('button', { name: 'Sending rules' }));
    await user.selectOptions(await dialog().findByRole('combobox', { name: 'To' }), '22:00');
    const perDay = dialog().getByRole('textbox', { name: 'Campaigns started a day, at most' });
    await user.clear(perDay);
    await user.type(perDay, '40');
    await user.click(dialog().getByRole('button', { name: 'Save' }));
    expect(await dialog().findByText('Start and end must differ.')).toBeTruthy();
    expect(dialog().getByText('Use a number from 1 to 20.')).toBeTruthy();
    expect(fake.of('PUT /v1/admin/campaign-settings')).toHaveLength(0);
  });

  it('reloads rules changed meanwhile', async () => {
    const fake = api({ 'PUT /v1/admin/campaign-settings': () => problem(409, 'conflict', { reason: 'settings_changed' }) });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns', fake);
    await user.click(await screen.findByRole('button', { name: 'Sending rules' }));
    await user.click(await dialog().findByRole('switch'));
    await user.click(dialog().getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Someone changed the sending rules meanwhile; they were loaded again.')).toBeTruthy();
    await waitFor(() => expect(fake.of('GET /v1/admin/campaign-settings').length).toBeGreaterThan(1));
  });

  it('opens again on the first field that takes typing, the cursor after its text: a digit typed is added, not put in its place', async () => {
    const user = userEvent.setup();
    renderPanel('/growth/campaigns', api());
    await user.click(await screen.findByRole('button', { name: 'Sending rules' }));
    await dialog().findByRole('combobox', { name: 'From' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // The rules are read now: the dialog opens on the day's limit (the rate is read-only for this sender).
    await user.click(screen.getByRole('button', { name: 'Sending rules' }));
    const perDay = await dialog().findByRole<HTMLInputElement>('textbox', { name: 'Campaigns started a day, at most' });
    await waitFor(() => expect(document.activeElement).toBe(perDay));
    const before = perDay.value;
    expect(perDay.selectionStart).toBe(before.length);
    await user.keyboard('1');
    expect(perDay.value).toBe(`${before}1`);
  });

  it('is read-only without campaigns.send', async () => {
    signInAs(drafter);
    renderPanel('/growth/campaigns', api());
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Sending rules' }));
    expect((await dialog().findByRole('combobox', { name: 'From' })).matches(':disabled')).toBe(true);
    expect(dialog().queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('lets a role with config.write change the rate', async () => {
    signInAs(adminWith(['campaigns.read', 'campaigns.send', 'config.write'], ['custom']));
    const fake = api({ 'PUT /v1/admin/campaign-settings': (call) => settingsOf({ ...(call.body as object), version: VERSION2 }) });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns', fake);
    await user.click(await screen.findByRole('button', { name: 'Sending rules' }));
    const rate = await dialog().findByRole('textbox', { name: 'Pushes a minute, at most' });
    await user.clear(rate);
    await user.type(rate, '8000');
    await user.click(dialog().getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fake.of('PUT /v1/admin/campaign-settings')).toHaveLength(1));
    expect(fake.of('PUT /v1/admin/campaign-settings')[0]!.body).toMatchObject({ ratePerMinute: 8000 });
  });
});

describe('a new draft', () => {
  it('saves the written languages and the defaults, then opens the saved draft', async () => {
    const fake = api({ 'POST /v1/admin/campaigns': (call) => [201, { campaign: campaignOf('31', { ...(call.body as object), rev: 1 }) }] });
    const user = userEvent.setup();
    const { router } = renderPanel('/growth/campaigns/new', fake);
    await user.type(await screen.findByRole('textbox', { name: 'Name (admins only)' }), 'Weekend offer');
    await user.click(screen.getByRole('tab', { name: 'English' }));
    await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Plus this weekend');
    await user.type(screen.getByRole('textbox', { name: 'Text' }), 'See who liked you.');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/campaigns')).toHaveLength(1));
    expect(fake.of('POST /v1/admin/campaigns')[0]!.body).toEqual({
      name: 'Weekend offer',
      message: { en: { title: 'Plus this weekend', body: 'See who liked you.' } },
      link: { to: 'discover' },
      audience: { store: 'play', countries: [], genders: [], plans: [], inactiveDays: { min: null, max: null } },
      timing: { mode: 'now' },
      dailyCap: 1,
      ttlHours: 24,
    });
    await waitFor(() => expect(router.state.location.pathname).toBe('/growth/campaigns/31'));
    expect(await screen.findByText('Draft saved.')).toBeTruthy();
  });

  it('marks a title without its text, and a missing name, and sends nothing', async () => {
    const fake = api();
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/new', fake);
    await user.type(await screen.findByRole('textbox', { name: 'Title' }), 'تنها عنوان');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('Give the campaign a name.')).toBeTruthy();
    expect(screen.getByText('A title needs its text, and a text its title.')).toBeTruthy();
    // The half left empty is the one marked (and found by the focus after the name).
    expect(screen.getByRole('textbox', { name: 'Text' }).getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('textbox', { name: 'Title' }).getAttribute('aria-invalid')).not.toBe('true');
    expect(fake.of('POST /v1/admin/campaigns')).toHaveLength(0);
  });

  it('takes the eye to the first field at fault when a save is refused', async () => {
    const fake = api();
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/new', fake);
    await user.type(await screen.findByRole('textbox', { name: 'Keep trying for (hours)' }), '0');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(document.activeElement?.id).toBe('campaign-name'));
    expect(fake.of('POST /v1/admin/campaigns')).toHaveLength(0);
  });

  it('offers every plan by name to a role without billing.read, in the audience and the destination', async () => {
    const fake = api();
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/new', fake);
    const pills = within(await screen.findByRole('group', { name: 'Plan' }));
    expect(pills.getAllByRole('checkbox').map((box) => box.closest('label')!.textContent)).toEqual(['Free', 'Plus', 'Premium']);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Opens' }), 'plans');
    const first = screen.getByRole('combobox', { name: 'Plan shown first' });
    expect(within(first).getAllByRole('option').map((option) => option.textContent)).toEqual(['Any', 'Free', 'Plus', 'Premium']);
    expect(fake.of('GET /v1/admin/plans')).toHaveLength(0);
  });

  it('needs a date and a time for a set time', async () => {
    const fake = api();
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/new', fake);
    await user.type(await screen.findByRole('textbox', { name: 'Name (admins only)' }), 'Later');
    await user.click(screen.getByRole('radio', { name: 'At a set time' }));
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('Choose a date and a time.')).toBeTruthy();
    expect(fake.of('POST /v1/admin/campaigns')).toHaveLength(0);
  });

  it('names the admin’s own zone for a set time in words, never by its id', async () => {
    const zone = process.env['TZ'];
    process.env['TZ'] = 'Asia/Tehran';
    try {
      const user = userEvent.setup();
      renderPanel('/growth/campaigns/new', api());
      await user.click(await screen.findByRole('radio', { name: 'At a set time' }));
      const name = await screen.findByText(zoneName('en'));
      expect(name.textContent).not.toMatch(/\//);
      expect(name.textContent).not.toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
      expect(name.className).not.toMatch(/font-mono/);
      // An engine without zone names: the offset from UTC, still no id.
      const real = Intl.DateTimeFormat;
      Intl.DateTimeFormat = function () {
        throw new RangeError('no zone names');
      } as unknown as typeof Intl.DateTimeFormat;
      try {
        expect(zoneName('en', new Date('2026-12-01T12:00:00Z'))).toBe('UTC+03:30');
        expect(zoneName('fa', new Date('2026-12-01T12:00:00Z'))).toBe('UTC+۰۳:۳۰');
      } finally {
        Intl.DateTimeFormat = real;
      }
    } finally {
      if (zone === undefined) delete process.env['TZ'];
      else process.env['TZ'] = zone;
    }
  });
});

describe('a saved draft', () => {
  it('sends only what changed, with the revision read', async () => {
    const fake = api({ 'PATCH /v1/admin/campaigns/8': (call) => ({ campaign: campaignOf('8', { ...(call.body as object), rev: 3 }) }) });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/8', fake);
    const name = await screen.findByRole('textbox', { name: 'Name (admins only)' });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save draft' }).disabled).toBe(true);
    await user.clear(name);
    await user.type(name, 'Voice notes v2');
    await user.click(screen.getByRole('checkbox', { name: 'Woman' }));
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fake.of('PATCH /v1/admin/campaigns/8')).toHaveLength(1));
    expect(fake.of('PATCH /v1/admin/campaigns/8')[0]!.body).toEqual({
      baseRev: 2,
      name: 'Voice notes v2',
      audience: { store: 'play', countries: [], genders: ['woman'], plans: [], inactiveDays: { min: null, max: null } },
    });
  });

  it('chooses countries by search, sorted on the wire, and removes one from its chip', async () => {
    const fake = api({ 'PATCH /v1/admin/campaigns/8': (call) => ({ campaign: campaignOf('8', { ...(call.body as object), rev: 3 }) }) });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/8', fake);
    expect(await screen.findByText('All countries')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Choose' }));
    const search = dialog().getByRole('searchbox', { name: 'Search countries' });
    await user.type(search, 'türk');
    await user.click(dialog().getByRole('checkbox', { name: /^Türkiye/ }));
    await user.clear(search);
    await user.type(search, 'ger');
    await user.click(dialog().getByRole('checkbox', { name: /^Germany/ }));
    await user.click(dialog().getByRole('checkbox', { name: /^Niger(?!ia)/ }));
    await user.click(dialog().getByRole('button', { name: 'Done' }));
    await user.click(screen.getByRole('button', { name: 'Remove Niger' }));
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fake.of('PATCH /v1/admin/campaigns/8')).toHaveLength(1));
    expect(fake.of('PATCH /v1/admin/campaigns/8')[0]!.body).toMatchObject({ audience: { countries: ['DE', 'TR'] } });
  });

  it('puts the server’s refusal at its field and opens that language', async () => {
    const fake = api({
      'GET /v1/admin/campaigns/8': () => ({ campaign: campaignOf('8', { message: { fa: { title: 'سلام', body: 'متن' }, en: { title: 'Get it on Play', body: 'Now.' } } }) }),
      'PATCH /v1/admin/campaigns/8': () => problem(422, 'field_invalid', { errors: [{ pointer: '/message/en/title', code: 'store_named', message: 'names a store' }] }),
    });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/8', fake);
    const name = await screen.findByRole('textbox', { name: 'Name (admins only)' });
    await user.type(name, '!');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('The text names a store this build does not show.')).toBeTruthy();
    expect(screen.getByRole('tab', { name: /English/ }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('textbox', { name: 'Title' }).getAttribute('aria-invalid')).toBe('true');
  });

  it('reloads a draft someone else changed meanwhile', async () => {
    let rev = 2;
    const fake = api({
      'GET /v1/admin/campaigns/8': () => ({ campaign: campaignOf('8', { rev, name: rev === 2 ? 'Voice notes' : 'Renamed by Mina', updatedBy: MINA }) }),
      'PATCH /v1/admin/campaigns/8': () => {
        rev = 4;
        return problem(409, 'conflict', { reason: 'stale' });
      },
    });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/8', fake);
    await user.type(await screen.findByRole('textbox', { name: 'Name (admins only)' }), '!');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('Someone else changed this campaign; it was loaded again.')).toBeTruthy();
    await waitFor(() => expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Name (admins only)' }).value).toBe('Renamed by Mina'));
  });

  it('estimates the saved audience on request', async () => {
    const fake = api({ 'GET /v1/admin/campaigns/8/audience': () => audienceOf() });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/8', fake);
    await user.click(await screen.findByRole('button', { name: 'Estimate' }));
    expect(await screen.findByText('About 1,840 people')).toBeTruthy();
    expect(screen.getByText('1,210 people with push')).toBeTruthy();
    expect(fake.of('GET /v1/admin/campaigns/8/audience')).toHaveLength(1);
  });

  it('schedules after a confirmation that says when, with the revision read', async () => {
    const fake = api({ 'POST /v1/admin/campaigns/8/schedule': () => ({ campaign: campaignOf('8', { rev: 3, status: 'scheduled', startsAt: '2026-11-30T08:00:00.000Z' }) }) });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/8', fake);
    await user.click(await screen.findByRole('button', { name: 'Schedule' }));
    expect(alertDialog().getByText('It goes out right away; it can’t be changed afterwards.')).toBeTruthy();
    await user.click(alertDialog().getByRole('button', { name: 'Schedule' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/campaigns/8/schedule')).toHaveLength(1));
    expect(fake.of('POST /v1/admin/campaigns/8/schedule')[0]!.body).toEqual({ baseRev: 2 });
    expect(await screen.findByText('Campaign scheduled.')).toBeTruthy();
    // Scheduled, it reads as a summary and can be cancelled.
    expect(await screen.findByRole('button', { name: 'Cancel campaign' })).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Name (admins only)' })).toBeNull();
  });

  it('confirms with the people who can get the push, and warns when nobody can', async () => {
    let reachable = 1210;
    const fake = api({ 'GET /v1/admin/campaigns/8/audience': () => audienceOf({ reachable }) });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/8', fake);
    await user.click(await screen.findByRole('button', { name: 'Estimate' }));
    await screen.findByText('About 1,840 people');
    await user.click(screen.getByRole('button', { name: 'Schedule' }));
    expect(alertDialog().getByText('About 1,210 people get the push right away; it can’t be changed afterwards.')).toBeTruthy();
    await user.click(alertDialog().getByRole('button', { name: 'Cancel' }));
    reachable = 0;
    await user.click(screen.getByRole('button', { name: 'Estimate' }));
    await screen.findByText('0 people with push');
    await user.click(screen.getByRole('button', { name: 'Schedule' }));
    expect(alertDialog().getByText('Nobody in this audience can get the push now; it can’t be changed afterwards.')).toBeTruthy();
    expect(alertDialog().getByRole('button', { name: 'Schedule' }).className).toMatch(/destructive/);
  });

  it('saves unsaved changes before scheduling', async () => {
    const fake = api({
      'PATCH /v1/admin/campaigns/8': (call) => ({ campaign: campaignOf('8', { ...(call.body as object), rev: 3 }) }),
      'POST /v1/admin/campaigns/8/schedule': () => ({ campaign: campaignOf('8', { rev: 4, status: 'scheduled' }) }),
    });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/8', fake);
    await user.type(await screen.findByRole('textbox', { name: 'Name (admins only)' }), '!');
    await user.click(screen.getByRole('button', { name: 'Schedule' }));
    await user.click(alertDialog().getByRole('button', { name: 'Schedule' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/campaigns/8/schedule')).toHaveLength(1));
    expect(fake.of('PATCH /v1/admin/campaigns/8')).toHaveLength(1);
    expect(fake.of('POST /v1/admin/campaigns/8/schedule')[0]!.body).toEqual({ baseRev: 3 });
  });

  it('gives a role without campaigns.send no schedule', async () => {
    signInAs(drafter);
    renderPanel('/growth/campaigns/8', api());
    expect(await screen.findByRole('button', { name: 'Save draft' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Schedule' })).toBeNull();
  });

  it('shows a reader the draft as a summary, without a save', async () => {
    signInAs(growthReader);
    renderPanel('/growth/campaigns/8', api());
    expect(await screen.findByText('Voice messages are here')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Name (admins only)' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Duplicate' })).toBeNull();
  });

  it('makes a copy under a new name', async () => {
    const fake = api({ 'POST /v1/admin/campaigns': () => [201, { campaign: campaignOf('40', { name: 'Voice notes (copy)', rev: 1 }) }] });
    const user = userEvent.setup();
    const { router } = renderPanel('/growth/campaigns/8', fake);
    await user.click(await screen.findByRole('button', { name: 'Duplicate' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/campaigns')).toHaveLength(1));
    expect(fake.of('POST /v1/admin/campaigns')[0]!.body).toEqual({ name: 'Voice notes (copy)', copyFrom: '8' });
    await waitFor(() => expect(router.state.location.pathname).toBe('/growth/campaigns/40'));
  });
});

describe('a scheduled or sent campaign', () => {
  const sending = campaignOf('5', {
    status: 'sending',
    rev: 6,
    message: { en: { title: 'Video calls', body: 'Call your matches.' }, fa: { title: 'تماس تصویری', body: 'با مچ‌هایتان تماس بگیرید.' } },
    audience: { store: 'bazaar', countries: ['DE', 'TR'], genders: ['woman'], plans: [], inactiveDays: { min: 3, max: 30 } },
    timing: { mode: 'local', date: '2026-12-02', time: '19:30' },
    startedAt: '2026-11-29T15:30:00.000Z',
    results: resultsOf(),
  });

  it('reads as a summary: pushes per language, audience and timing', async () => {
    renderPanel('/growth/campaigns/5', api({ 'GET /v1/admin/campaigns/5': () => ({ campaign: sending }) }));
    expect(await screen.findByText('Call your matches.')).toBeTruthy();
    expect(screen.getByText('تماس تصویری')).toBeTruthy();
    expect(screen.getByText('Germany and Türkiye')).toBeTruthy();
    expect(screen.getByText('Woman')).toBeTruthy();
    expect(screen.getByText('3 to 30 days')).toBeTruthy();
    expect(screen.getByText("In each person's local time")).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull();
  });

  it('dates a local-time campaign’s start by its own day and hour in the history', async () => {
    const zone = process.env['TZ'];
    process.env['TZ'] = 'Asia/Tehran';
    try {
      const local = campaignOf('7', { status: 'scheduled', rev: 3, timing: { mode: 'local', date: '2026-12-04', time: '09:00' }, startsAt: '2026-12-03T19:00:00.000Z' });
      renderPanel('/growth/campaigns/7', api({ 'GET /v1/admin/campaigns/7': () => ({ campaign: local }) }));
      const history = (await screen.findByRole('heading', { name: 'History' })).closest<HTMLElement>('[data-slot="card"]')!;
      expect(within(history).getByText('Dec 4, 2026 at 09:00')).toBeTruthy();
      expect(within(history).getByText("In each person's local time")).toBeTruthy();
      expect(within(history).queryByText(/Dec 3/)).toBeNull();
    } finally {
      if (zone === undefined) delete process.env['TZ'];
      else process.env['TZ'] = zone;
    }
  });

  it('keeps a long name whole on two lines, the full name on hover', async () => {
    const name = 'A very long campaign name that goes on past one line, for the end of autumn offers in two cities';
    renderPanel('/growth/campaigns/5', api({ 'GET /v1/admin/campaigns/5': () => ({ campaign: { ...sending, name } }) }));
    const title = await screen.findByRole('heading', { level: 1, name });
    const bdi = title.querySelector('bdi')!;
    expect(bdi.getAttribute('title')).toBe(name);
    expect(bdi.className).toMatch(/line-clamp-2/);
  });

  it('shows the figures while counting', async () => {
    renderPanel('/growth/campaigns/5', api({ 'GET /v1/admin/campaigns/5': () => ({ campaign: sending }) }));
    const results = await screen.findByText('Results');
    const card = results.closest<HTMLElement>('[data-slot="campaign-results"]')!;
    expect(within(card).getByText('Counting')).toBeTruthy();
    expect(within(card).getByText('1,200')).toBeTruthy();
    expect(within(card).getByText('13% of those who received it')).toBeTruthy();
    expect(within(card).getByText('13% of those inactive')).toBeTruthy();
  });

  it('keeps each seven-digit figure on one line: columns follow the card, not the viewport', async () => {
    renderPanel('/growth/campaigns/5', api({ 'GET /v1/admin/campaigns/5': () => ({ campaign: { ...sending, results: resultsOf({ targeted: 1_842_500, sent: 1_629_040 }) } }) }));
    const card = (await screen.findByText('Results')).closest<HTMLElement>('[data-slot="campaign-results"]')!;
    const figures = card.querySelector<HTMLElement>('[data-slot="campaign-figures"]')!;
    // Columns keyed to the card's width (a container), not the viewport's: one a row on a phone and beside the aside.
    expect(figures.parentElement!.className.split(' ')).toContain('@container');
    expect(figures.className.split(' ')).toEqual(expect.arrayContaining(['grid-cols-1', '@lg:grid-cols-2', '[&_[data-slot=tile-value]]:whitespace-nowrap']));
    expect(figures.className).not.toMatch(/(^| )(sm|md|lg|xl):grid-cols/);
    const notSent = card.querySelector<HTMLElement>('[data-slot="campaign-not-sent"]')!;
    expect(notSent.className.split(' ')).toEqual(expect.arrayContaining(['grid-cols-1', '@lg:grid-cols-2', '@2xl:grid-cols-3']));
    expect(notSent.className).not.toMatch(/(^| )(sm|md|lg|xl):grid-cols/);
    const values = [...figures.querySelectorAll<HTMLElement>('[data-slot="tile-value"]')].map((v) => v.textContent);
    expect(values).toEqual(['1,842,500', '1,629,040', '130', '52']);
  });

  it('cancels after a confirmation, with the revision read', async () => {
    const fake = api({
      'GET /v1/admin/campaigns/5': () => ({ campaign: sending }),
      'POST /v1/admin/campaigns/5/cancel': () => ({ campaign: { ...sending, rev: 7, status: 'cancelled', cancelledAt: '2026-11-29T16:00:00.000Z', cancelledBy: MINA } }),
    });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/5', fake);
    await user.click(await screen.findByRole('button', { name: 'Cancel campaign' }));
    expect(alertDialog().getByText('Pushes not sent yet will not be sent.')).toBeTruthy();
    await user.click(alertDialog().getByRole('button', { name: 'Cancel campaign' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/campaigns/5/cancel')).toHaveLength(1));
    expect(fake.of('POST /v1/admin/campaigns/5/cancel')[0]!.body).toEqual({ baseRev: 6 });
    expect(await screen.findByText('Campaign cancelled.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancel campaign' })).toBeNull());
  });

  it('says why a scheduled campaign waits', async () => {
    renderPanel('/growth/campaigns/6', api({ 'GET /v1/admin/campaigns/6': () => ({ campaign: campaignOf('6', { status: 'scheduled', hold: 'busy' }) }) }));
    expect(await screen.findByText('Waiting: three campaigns are sending.')).toBeTruthy();
  });

  it('says when nothing is measured yet', async () => {
    renderPanel('/growth/campaigns/5', api({ 'GET /v1/admin/campaigns/5': () => ({ campaign: { ...sending, results: resultsOf({ returned: null, final: true }) } }) }));
    expect(await screen.findByText('Not measured yet')).toBeTruthy();
    expect(screen.getByText('Final')).toBeTruthy();
  });

  it('answers an unknown campaign with "No such campaign."', async () => {
    renderPanel('/growth/campaigns/77', api({ 'GET /v1/admin/campaigns/77': () => problem(404, 'not_found') }));
    expect(await screen.findByText('No such campaign.')).toBeTruthy();
  });

  it('answers a malformed address without asking the API', async () => {
    const fake = api();
    renderPanel('/growth/campaigns/abc', fake);
    expect(await screen.findByText('No such campaign.')).toBeTruthy();
    expect(fake.calls.filter((call) => call.path.startsWith('/v1/admin/campaigns/'))).toHaveLength(0);
  });
});

describe('the test push', () => {
  it('goes to a test account by public id', async () => {
    const fake = api({ 'POST /v1/admin/campaigns/8/test': () => [202, { queued: true }] });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/8', fake);
    await user.click(await screen.findByRole('button', { name: 'Send test' }));
    const input = dialog().getByRole('textbox', { name: 'Test account (public ID)' });
    await user.type(input, 'not an id');
    await user.click(dialog().getByRole('button', { name: 'Send' }));
    expect(await dialog().findByText('Enter a public ID.')).toBeTruthy();
    await user.clear(input);
    await user.type(input, TESTER);
    await user.click(dialog().getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/campaigns/8/test')).toHaveLength(1));
    expect(fake.of('POST /v1/admin/campaigns/8/test')[0]!.body).toEqual({ user: TESTER });
    expect(await screen.findByText('Test push queued.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says an account is not a test account', async () => {
    const fake = api({ 'POST /v1/admin/campaigns/8/test': () => problem(422, 'field_invalid', { errors: [{ pointer: '/user', code: 'not_test_account', message: 'not a test account' }] }) });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/8', fake);
    await user.click(await screen.findByRole('button', { name: 'Send test' }));
    await user.type(dialog().getByRole('textbox', { name: 'Test account (public ID)' }), TESTER);
    await user.click(dialog().getByRole('button', { name: 'Send' }));
    expect(await dialog().findByText('This is not a test account.')).toBeTruthy();
  });
});

describe('in Persian', () => {
  it('writes the times and the quiet hours in Persian digits', async () => {
    renderPanel(
      '/growth/campaigns/8',
      api({ 'GET /v1/admin/campaigns/8': () => ({ campaign: campaignOf('8', { timing: { mode: 'local', date: '2026-12-02', time: '19:30' } }) }) }),
      { locale: 'fa' },
    );
    const time = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'ساعت محلی' });
    expect(time.value).toBe('19:30');
    expect(time.selectedOptions[0]!.textContent).toBe('۱۹:۳۰');
    expect(await screen.findByText('ساعت‌های بی‌صدا: ۲۲:۰۰ تا ۰۹:۰۰ به وقت محلی')).toBeTruthy();
  });
});
