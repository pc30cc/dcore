import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AdminCampaign } from '@app/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { audienceOf, campaignOf, daysFromNow, drafter, growthReader, MARKETING, marketer, MINA, resultsOf, settingsOf, summaryOf, TESTER, VERSION, VERSION2 } from './growthFixtures';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, type Handler } from './panel';
import { zoneName } from '../src/lib/campaigns';
import { live } from './statsFixtures';

/**
 * `/growth/campaigns` and a campaign's page: the list by state, the sending
 * rules, a draft's editor (a save sends only what changed, with the
 * revision read; a refusal lands at its field; a change meanwhile reloads),
 * scheduling and cancelling behind a confirmation, the results, the test
 * push, the read-only summary of a campaign that no longer changes, and an
 * audience's home cities (searched in the panel's language, at most 50,
 * within the chosen countries, kept by a copy; a city's nearby places added
 * only by a press, as many as fit).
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

const TEHRAN = { id: 112931, name: 'Tehran', country: 'IR' };
const TABRIZ = { id: 113646, name: 'Tabriz', country: 'IR' };
const ISTANBUL = { id: 745044, name: 'Istanbul', country: 'TR' };
const AUDIENCE: AdminCampaign['audience'] = { store: 'play', countries: [], genders: [], plans: [], inactiveDays: { min: null, max: null } };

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

  it('says which campaigns a brake stopped, so nobody has to open each to find them', async () => {
    const fake = api({
      'GET /v1/admin/campaigns': () => ({
        items: [summaryOf('6', { name: 'Half sent', status: 'sending', hold: 'paused', results: { sent: 300, opened: 12 } }), summaryOf('5', { name: 'Never began', status: 'scheduled', hold: 'paused' }), summaryOf('4', { name: 'On its way', status: 'sending', results: { sent: 9, opened: 1 } })],
        nextCursor: null,
      }),
    });
    renderPanel('/growth/campaigns', fake);
    const row = async (name: string) => within((await screen.findByRole('link', { name })).closest('tr')!);
    for (const name of ['Half sent', 'Never began']) {
      expect((await row(name)).getByText('Stopped')).toBeTruthy();
      expect((await row(name)).queryByText(/^(Sending|Scheduled)$/)).toBeNull();
    }
    expect((await row('On its way')).getByText('Sending')).toBeTruthy();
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

describe('home cities', () => {
  it('chooses cities by a search in the panel’s language within the one chosen country, sorted on the wire; the estimate waits for the save', async () => {
    let rev = 2;
    const fake = api({
      'GET /v1/admin/campaigns/8': () => ({ campaign: campaignOf('8', { rev, audience: { ...AUDIENCE, countries: ['IR'] } }) }),
      'GET /v1/admin/cities': (call) => ({ items: [TABRIZ, TEHRAN].filter((city) => city.name.toLowerCase().startsWith(call.query['q']!)) }),
      'GET /v1/admin/campaigns/8/audience': () => audienceOf(),
      'PATCH /v1/admin/campaigns/8': (call) => {
        rev = 3;
        return { campaign: campaignOf('8', { ...(call.body as object), rev, cities: [TEHRAN, TABRIZ] }) };
      },
    });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/8', fake);
    expect(await screen.findByText('All cities')).toBeTruthy();
    expect(fake.of('GET /v1/admin/campaigns/8')[0]!.language).toBe('en');
    await user.click(screen.getByRole('button', { name: 'Estimate' }));
    await screen.findByText('About 1,840 people');
    const search = screen.getByRole('searchbox', { name: 'Search cities' });
    await user.type(search, 'tab');
    await user.click(await screen.findByRole('button', { name: 'Add Tabriz (Iran)' }));
    // One search once the typing paused, in the panel's language, within the chosen country.
    expect(fake.of('GET /v1/admin/cities').map((call) => [call.query, call.language])).toEqual([[{ q: 'tab', country: 'IR' }, 'en']]);
    expect(screen.getByText('Save to estimate.')).toBeTruthy();
    await user.type(search, 'te');
    await user.click(await screen.findByRole('button', { name: 'Add Tehran (Iran)' }));
    expect(screen.getByRole('button', { name: 'Remove Tabriz' })).toBeTruthy();
    expect(screen.queryByText('All cities')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fake.of('PATCH /v1/admin/campaigns/8')).toHaveLength(1));
    const patch = fake.of('PATCH /v1/admin/campaigns/8')[0]!;
    expect(patch.body).toEqual({ baseRev: 2, audience: { ...AUDIENCE, countries: ['IR'], cities: [TEHRAN.id, TABRIZ.id] } });
    expect(patch.language).toBe('en');
    // The saved revision is estimated again on request.
    await user.click(await screen.findByRole('button', { name: 'Estimate' }));
    await waitFor(() => expect(fake.of('GET /v1/admin/campaigns/8/audience')).toHaveLength(2));
  });

  it('removes a city from its chip; with none left, a save sends no cities (every city)', async () => {
    const fake = api({
      'GET /v1/admin/campaigns/8': () => ({ campaign: campaignOf('8', { audience: { ...AUDIENCE, cities: [TEHRAN.id] }, cities: [TEHRAN] }) }),
      'PATCH /v1/admin/campaigns/8': (call) => ({ campaign: campaignOf('8', { ...(call.body as object), rev: 3 }) }),
    });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/8', fake);
    await user.click(await screen.findByRole('button', { name: 'Remove Tehran' }));
    expect(screen.getByText('All cities')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fake.of('PATCH /v1/admin/campaigns/8')).toHaveLength(1));
    expect(fake.of('PATCH /v1/admin/campaigns/8')[0]!.body).toEqual({ baseRev: 2, audience: AUDIENCE });
  });

  it('searches every country when several are chosen and offers only cities in them', async () => {
    const fake = api({
      'GET /v1/admin/campaigns/8': () => ({ campaign: campaignOf('8', { audience: { ...AUDIENCE, countries: ['DE', 'IR'] } }) }),
      'GET /v1/admin/cities': () => ({ items: [ISTANBUL, TABRIZ] }),
    });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/8', fake);
    await user.type(await screen.findByRole('searchbox', { name: 'Search cities' }), 'i');
    expect(await screen.findByRole('button', { name: 'Add Tabriz (Iran)' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Istanbul/ })).toBeNull();
    expect(fake.of('GET /v1/admin/cities')[0]!.query).toEqual({ q: 'i' });
  });

  it('reads the cities again, named in the new language, when the panel’s language changes', async () => {
    const fake = api({
      'GET /v1/admin/campaigns/8': (call) => ({ campaign: campaignOf('8', { audience: { ...AUDIENCE, cities: [TABRIZ.id] }, cities: [{ ...TABRIZ, name: call.language === 'fa' ? 'تبریز' : 'Tabriz' }] }) }),
    });
    renderPanel('/growth/campaigns/8', fake);
    expect(await screen.findByRole('button', { name: 'Remove Tabriz' })).toBeTruthy();
    const before = fake.of('GET /v1/admin/campaigns/8').length;
    expect(fake.of('GET /v1/admin/campaigns/8').every((call) => call.language === 'en')).toBe(true);
    fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'fa' } });
    expect(await screen.findByRole('button', { name: 'حذف تبریز' })).toBeTruthy();
    expect(fake.of('GET /v1/admin/campaigns/8').slice(before).map((call) => call.language)).toEqual(['fa']);
  });

  it('takes no city past 50', async () => {
    const ids = Array.from({ length: 50 }, (_, i) => i + 1);
    const fake = api({ 'GET /v1/admin/campaigns/8': () => ({ campaign: campaignOf('8', { audience: { ...AUDIENCE, cities: ids }, cities: ids.map((id) => ({ id, name: `Town ${id}`, country: 'IR' })) }) }) });
    renderPanel('/growth/campaigns/8', fake);
    expect(await screen.findByText('At most 50 cities.')).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('searchbox', { name: 'Search cities' }).disabled).toBe(true);
    expect(screen.getAllByRole('button', { name: /^Remove Town / })).toHaveLength(50);
  });

  it('marks a city outside the chosen countries and sends nothing', async () => {
    const fake = api({
      'GET /v1/admin/campaigns/8': () => ({ campaign: campaignOf('8', { audience: { ...AUDIENCE, countries: ['IR', 'TR'], cities: [ISTANBUL.id] }, cities: [ISTANBUL] }) }),
    });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/8', fake);
    await user.click(await screen.findByRole('button', { name: 'Remove Türkiye' }));
    expect(screen.getByText('(outside the chosen countries)')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('A city is outside the chosen countries.')).toBeTruthy();
    expect(screen.getByRole('searchbox', { name: 'Search cities' }).getAttribute('aria-invalid')).toBe('true');
    expect(fake.of('PATCH /v1/admin/campaigns/8')).toHaveLength(0);
  });

  it('puts the server’s refusal of a city at the cities', async () => {
    const fake = api({
      'GET /v1/admin/campaigns/8': () => ({ campaign: campaignOf('8', { audience: { ...AUDIENCE, cities: [5] } }) }),
      'PATCH /v1/admin/campaigns/8': () => problem(422, 'field_invalid', { errors: [{ pointer: '/audience/cities/0', code: 'city_unknown', message: 'No such city.' }] }),
    });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/8', fake);
    // A city the answer does not name shows by its number.
    expect(await screen.findByText('City 5 (no longer listed)')).toBeTruthy();
    await user.type(screen.getByRole('textbox', { name: 'Name (admins only)' }), '!');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('That city is no longer listed.')).toBeTruthy();
    expect(screen.getByRole('searchbox', { name: 'Search cities' }).getAttribute('aria-invalid')).toBe('true');
  });

  it('opens a copy with the cities of the campaign copied', async () => {
    const copy = campaignOf('40', { name: 'Voice notes (copy)', rev: 1, audience: { ...AUDIENCE, countries: ['IR'], cities: [TEHRAN.id, TABRIZ.id] }, cities: [TEHRAN, TABRIZ] });
    const fake = api({
      'GET /v1/admin/campaigns/8': () => ({ campaign: campaignOf('8', { audience: copy.audience, cities: copy.cities! }) }),
      'POST /v1/admin/campaigns': () => [201, { campaign: copy }],
      'GET /v1/admin/campaigns/40': () => ({ campaign: copy }),
    });
    const user = userEvent.setup();
    const { router } = renderPanel('/growth/campaigns/8', fake);
    await user.click(await screen.findByRole('button', { name: 'Duplicate' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/growth/campaigns/40'));
    expect(fake.of('POST /v1/admin/campaigns')[0]!.language).toBe('en');
    await waitFor(() => expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Name (admins only)' }).value).toBe('Voice notes (copy)'));
    expect(screen.getByRole('button', { name: 'Remove Tehran' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove Tabriz' })).toBeTruthy();
  });
});

describe('nearby places', () => {
  const REY = { id: 404592, name: 'Rey', country: 'IR' };
  const TAJRISH = { id: 113514, name: 'Tajrish', country: 'IR' };
  const ESLAMSHAHR = { id: 1159301, name: 'Eslamshahr', country: 'IR' };
  const nearbyOf = (...cities: (typeof TEHRAN)[]) => ({ items: cities.map((city, i) => ({ ...city, km: 5 + i * 7 })) });
  /** The city chips' remove buttons, in order. */
  const removable = () =>
    within(screen.getByRole('group', { name: 'Cities' }))
      .getAllByRole('button', { name: /^Remove / })
      .map((button) => button.getAttribute('aria-label'));

  it('offers the nearby places of a city added from the search; only the press adds them, as removable chips, and a save sends exactly the chips shown', async () => {
    const fake = api({
      'GET /v1/admin/campaigns/8': () => ({ campaign: campaignOf('8', { audience: { ...AUDIENCE, countries: ['IR'], cities: [TAJRISH.id] }, cities: [TAJRISH] }) }),
      'GET /v1/admin/cities': () => ({ items: [TEHRAN] }),
      'GET /v1/admin/cities/112931/nearby': () => nearbyOf(REY, TAJRISH, ESLAMSHAHR),
      'PATCH /v1/admin/campaigns/8': (call) => ({ campaign: campaignOf('8', { ...(call.body as object), rev: 3 }) }),
    });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/8', fake);
    // A chip read with the campaign offers nothing.
    expect(await screen.findByRole('button', { name: 'Remove Tajrish' })).toBeTruthy();
    expect(fake.of('GET /v1/admin/cities/113514/nearby')).toHaveLength(0);
    await user.type(screen.getByRole('searchbox', { name: 'Search cities' }), 'teh');
    await user.click(await screen.findByRole('button', { name: 'Add Tehran (Iran)' }));
    // Read in the panel's language; Tajrish, chosen already, is neither offered nor counted.
    const offer = await screen.findByRole('button', { name: 'Add 2 nearby places (within 30 km)' });
    expect(fake.of('GET /v1/admin/cities/112931/nearby').map((call) => call.language)).toEqual(['en']);
    expect(removable()).toEqual(['Remove Tajrish', 'Remove Tehran']);
    await user.click(offer);
    expect(removable()).toEqual(['Remove Tajrish', 'Remove Tehran', 'Remove Rey', 'Remove Eslamshahr']);
    expect(screen.queryByRole('button', { name: /nearby place/ })).toBeNull();
    expect(screen.queryByText(/did not fit/)).toBeNull();
    // An added place is an ordinary chip.
    await user.click(screen.getByRole('button', { name: 'Remove Rey' }));
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fake.of('PATCH /v1/admin/campaigns/8')).toHaveLength(1));
    expect(fake.of('PATCH /v1/admin/campaigns/8')[0]!.body).toEqual({ baseRev: 2, audience: { ...AUDIENCE, countries: ['IR'], cities: [TEHRAN.id, TAJRISH.id, ESLAMSHAHR.id] } });
  });

  it('adds nothing without the press, and offers nothing for a city without nearby places or once the city is removed', async () => {
    const fake = api({
      'GET /v1/admin/campaigns/8': () => ({ campaign: campaignOf('8') }),
      'GET /v1/admin/cities': (call) => ({ items: [TABRIZ, TEHRAN].filter((city) => city.name.toLowerCase().startsWith(call.query['q']!)) }),
      'GET /v1/admin/cities/112931/nearby': () => nearbyOf(REY, TAJRISH),
      'GET /v1/admin/cities/113646/nearby': () => ({ items: [] }),
      'PATCH /v1/admin/campaigns/8': (call) => ({ campaign: campaignOf('8', { ...(call.body as object), rev: 3, cities: [TEHRAN, TABRIZ] }) }),
    });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/8', fake);
    const search = await screen.findByRole('searchbox', { name: 'Search cities' });
    await user.type(search, 'tab');
    await user.click(await screen.findByRole('button', { name: 'Add Tabriz (Iran)' }));
    await waitFor(() => expect(fake.of('GET /v1/admin/cities/113646/nearby')).toHaveLength(1));
    expect(screen.queryByRole('button', { name: /nearby place/ })).toBeNull();
    await user.type(search, 'teh');
    await user.click(await screen.findByRole('button', { name: 'Add Tehran (Iran)' }));
    expect(await screen.findByRole('button', { name: 'Add 2 nearby places (within 30 km)' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fake.of('PATCH /v1/admin/campaigns/8')).toHaveLength(1));
    expect(fake.of('PATCH /v1/admin/campaigns/8')[0]!.body).toEqual({ baseRev: 2, audience: { ...AUDIENCE, cities: [TEHRAN.id, TABRIZ.id] } });
    // The saved draft is read back in the stored order.
    expect(removable()).toEqual(['Remove Tehran', 'Remove Tabriz']);
    await user.click(screen.getByRole('button', { name: 'Remove Tehran' }));
    expect(screen.queryByRole('button', { name: /nearby place/ })).toBeNull();
  });

  it('adds as many as fit under 50 and says how many did not fit; a save sends exactly the 50 chips', async () => {
    const ids = Array.from({ length: 47 }, (_, i) => i + 1);
    const places = Array.from({ length: 5 }, (_, i) => ({ id: 1001 + i, name: `Place ${i + 1}`, country: 'IR' }));
    const fake = api({
      'GET /v1/admin/campaigns/8': () => ({ campaign: campaignOf('8', { audience: { ...AUDIENCE, cities: ids }, cities: ids.map((id) => ({ id, name: `Town ${id}`, country: 'IR' })) }) }),
      'GET /v1/admin/cities': () => ({ items: [TEHRAN] }),
      'GET /v1/admin/cities/112931/nearby': () => nearbyOf(...places),
      'PATCH /v1/admin/campaigns/8': (call) => ({ campaign: campaignOf('8', { ...(call.body as object), rev: 3 }) }),
    });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/8', fake);
    await user.type(await screen.findByRole('searchbox', { name: 'Search cities' }), 'teh');
    await user.click(await screen.findByRole('button', { name: 'Add Tehran (Iran)' }));
    await user.click(await screen.findByRole('button', { name: 'Add 5 nearby places (within 30 km)' }));
    expect(await screen.findByText('3 nearby places did not fit: at most 50 cities.')).toBeTruthy();
    expect(removable().slice(47)).toEqual(['Remove Tehran', 'Remove Place 1', 'Remove Place 2']);
    expect(removable()).toHaveLength(50);
    expect(screen.getByText('At most 50 cities.')).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('searchbox', { name: 'Search cities' }).disabled).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(fake.of('PATCH /v1/admin/campaigns/8')).toHaveLength(1));
    const sent = (fake.of('PATCH /v1/admin/campaigns/8')[0]!.body as { audience: { cities: number[] } }).audience.cities;
    expect(sent).toEqual([...ids, 1001, 1002, TEHRAN.id]);
  });

  it('counts one place that did not fit in the singular', async () => {
    const ids = Array.from({ length: 48 }, (_, i) => i + 1);
    const fake = api({
      'GET /v1/admin/campaigns/8': () => ({ campaign: campaignOf('8', { audience: { ...AUDIENCE, cities: ids }, cities: ids.map((id) => ({ id, name: `Town ${id}`, country: 'IR' })) }) }),
      'GET /v1/admin/cities': () => ({ items: [TEHRAN] }),
      'GET /v1/admin/cities/112931/nearby': () => nearbyOf(REY, TAJRISH),
    });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/8', fake);
    await user.type(await screen.findByRole('searchbox', { name: 'Search cities' }), 'teh');
    await user.click(await screen.findByRole('button', { name: 'Add Tehran (Iran)' }));
    await user.click(await screen.findByRole('button', { name: 'Add 2 nearby places (within 30 km)' }));
    expect(await screen.findByText('1 nearby place did not fit: at most 50 cities.')).toBeTruthy();
    expect(removable().slice(48)).toEqual(['Remove Tehran', 'Remove Rey']);
    // Removing a chip says nothing more about what did not fit.
    await user.click(screen.getByRole('button', { name: 'Remove Rey' }));
    expect(screen.queryByText(/did not fit/)).toBeNull();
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

  it('names its home cities in the summary, a city no longer listed by its number', async () => {
    const named = { ...sending, audience: { ...sending.audience, countries: ['IR' as const], cities: [5, TEHRAN.id, TABRIZ.id] }, cities: [TEHRAN, TABRIZ] };
    renderPanel('/growth/campaigns/5', api({ 'GET /v1/admin/campaigns/5': () => ({ campaign: named }) }));
    expect(await screen.findByText('City 5 (no longer listed), Tehran, and Tabriz')).toBeTruthy();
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

  it('a brake stopped says so, and goes on only by a word, with the revision read', async () => {
    const stopped: AdminCampaign = { ...sending, hold: 'paused' };
    const fake = api({
      'GET /v1/admin/campaigns/5': () => ({ campaign: stopped }),
      'POST /v1/admin/campaigns/5/resume': () => ({ campaign: { ...sending, rev: 7 } }),
    });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/5', fake);
    expect(await screen.findByText('Stopped by a brake. It goes on when you say so.')).toBeTruthy();
    expect(screen.getByText('Stopped')).toBeTruthy();
    expect(screen.queryByText('Sending')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Let it go on' }));
    expect(alertDialog().getByText('What is left is sent from now on. During the quiet hours nobody gets it.')).toBeTruthy();
    expect(fake.of('POST /v1/admin/campaigns/5/resume')).toHaveLength(0);
    await user.click(alertDialog().getByRole('button', { name: 'Let it go on' }));
    await waitFor(() => expect(fake.of('POST /v1/admin/campaigns/5/resume').map((call) => call.body)).toEqual([{ baseRev: 6 }]));
    expect(await screen.findByText('The campaign goes on.')).toBeTruthy();
    expect(await screen.findByText('Sending')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Let it go on' })).toBeNull();
  });

  it('says when a stopped one was to start; one that waits its turn starts by itself', async () => {
    const startsAt = daysFromNow(-1);
    const due = campaignOf('6', { status: 'scheduled', timing: { mode: 'at', at: startsAt }, startsAt });
    const view = renderPanel('/growth/campaigns/6', api({ 'GET /v1/admin/campaigns/6': () => ({ campaign: { ...due, hold: 'paused' as const } }) }));
    expect(await screen.findByText('Was to start')).toBeTruthy();
    expect(screen.queryByText('Starts')).toBeNull();
    view.unmount();
    resetPanel();
    signInAs(marketer);
    renderPanel('/growth/campaigns/6', api({ 'GET /v1/admin/campaigns/6': () => ({ campaign: { ...due, hold: 'busy' as const } }) }));
    expect(await screen.findByText('Starts')).toBeTruthy();
    expect(screen.queryByText('Was to start')).toBeNull();
  });

  it('waits for the brake while that is closed: no way on, and the way there for who may read it', async () => {
    const answers = {
      'GET /v1/admin/campaigns/5': () => ({ campaign: { ...sending, hold: 'paused' as const } }),
      'GET /v1/admin/stats/live': () => live({ queues: null, closed: [{ id: 'open.pushes' as const, until: null }] }),
    };
    const view = renderPanel('/growth/campaigns/5', api(answers));
    const waits = (await screen.findByText('Sending is still closed. Once it is open again, let the campaign go on.')).closest<HTMLElement>('[role="alert"], [data-slot="alert"]')!;
    expect(screen.queryByRole('button', { name: 'Let it go on' })).toBeNull();
    // Who sends the news reads no settings: the strip and the words say it, and no link leads into a refusal.
    expect(within(waits).queryByRole('link')).toBeNull();
    view.unmount();
    resetPanel();
    signInAs(adminWith([...MARKETING, 'config.read'], ['custom']));
    renderPanel('/growth/campaigns/5', api(answers));
    const again = (await screen.findByText('Sending is still closed. Once it is open again, let the campaign go on.')).closest<HTMLElement>('[role="alert"], [data-slot="alert"]')!;
    expect(within(again).getByRole('link', { name: 'To the brakes' }).getAttribute('href')).toBe('/control/brakes');
  });

  it('says so when the brake was closed again meanwhile', async () => {
    const fake = api({
      'GET /v1/admin/campaigns/5': () => ({ campaign: { ...sending, hold: 'paused' as const } }),
      'POST /v1/admin/campaigns/5/resume': () => problem(409, 'conflict', { reason: 'brake_closed' }),
    });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/5', fake);
    await user.click(await screen.findByRole('button', { name: 'Let it go on' }));
    await user.click(alertDialog().getByRole('button', { name: 'Let it go on' }));
    expect(await screen.findByText('Sending is closed right now. Once it is open again, let the campaign go on.')).toBeTruthy();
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

  it('offers and adds the nearby places in Persian', async () => {
    const fake = api({
      'GET /v1/admin/campaigns/8': () => ({ campaign: campaignOf('8', { audience: { ...AUDIENCE, countries: ['IR'] } }) }),
      'GET /v1/admin/cities': () => ({ items: [{ ...TEHRAN, name: 'تهران' }] }),
      'GET /v1/admin/cities/112931/nearby': () => ({ items: [{ id: 404592, name: 'ری', country: 'IR', km: 5 }, { id: 113514, name: 'تجریش', country: 'IR', km: 12 }] }),
    });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/8', fake, { locale: 'fa' });
    await user.type(await screen.findByRole('searchbox', { name: /^جست.وجوی شهر$/ }), 'ته');
    await user.click(await screen.findByRole('button', { name: 'افزودن تهران (ایران)' }));
    await user.click(await screen.findByRole('button', { name: 'افزودن ۲ مکان نزدیک (تا ۳۰ کیلومتر)' }));
    expect(fake.of('GET /v1/admin/cities/112931/nearby').map((call) => call.language)).toEqual(['fa']);
    expect(screen.getByRole('button', { name: 'حذف ری' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'حذف تجریش' })).toBeTruthy();
  });

  it('reads the cities and searches them in Persian', async () => {
    const fake = api({
      'GET /v1/admin/campaigns/8': () => ({ campaign: campaignOf('8', { audience: { ...AUDIENCE, cities: [TABRIZ.id] }, cities: [{ ...TABRIZ, name: 'تبریز' }] }) }),
      'GET /v1/admin/cities': () => ({ items: [{ ...TEHRAN, name: 'تهران' }] }),
    });
    const user = userEvent.setup();
    renderPanel('/growth/campaigns/8', fake, { locale: 'fa' });
    expect(await screen.findByRole('button', { name: 'حذف تبریز' })).toBeTruthy();
    expect(fake.of('GET /v1/admin/campaigns/8')[0]!.language).toBe('fa');
    await user.type(screen.getByRole('searchbox', { name: /^جست.وجوی شهر$/ }), 'ته');
    await user.click(await screen.findByRole('button', { name: 'افزودن تهران (ایران)' }));
    expect(fake.of('GET /v1/admin/cities').map((call) => [call.query, call.language])).toEqual([[{ q: 'ته' }, 'fa']]);
    expect(screen.getByRole('button', { name: 'حذف تهران' })).toBeTruthy();
  });
});
