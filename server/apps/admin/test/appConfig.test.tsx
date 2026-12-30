import { ADMIN_PASSWORD_MIN, expandGrants } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { translate } from '../src/i18n/translate';
import { closedBySave, countriesCheck, inDigitsOf, legalCheck, limitsCheck, maintenanceValue, raisedRequired, serverProblems, typedNumber, versionsCheck } from '../src/lib/appConfigForm';
import { regionName } from '../src/lib/format';
import { configList, configSaved, STORED, v } from './appFixtures';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, type Call } from './panel';

/**
 * `/app/config`: one card per setting, each saving only its own keys with
 * the versions it read; the risky changes confirmed (a higher required
 * version typed again, maintenance on, sign-up closed, calls off, legal
 * versions raised, any retention change); the owner-only legal values and
 * the website's restore period read-only to others.
 */

const OWNER = adminWith(expandGrants(['*']), ['superadmin']);
const ADMIN = adminWith(expandGrants(['config.*', 'moderation.*', 'users.*']), ['admin']);
const READER = adminWith(['config.read'], ['analyst']);

beforeEach(() => {
  resetPanel();
  signInAs(OWNER);
});

const REVIEW_LIST = {
  items: [
    { id: 'a1b2c3d4e5f6', label: 'Play review', tail: '23', addedAt: '2026-12-01T10:00:00.000Z' },
    { id: '0123456789ab', label: null, tail: null, addedAt: null },
  ],
  max: 50,
  codeLength: 6,
};

function api(handlers: Record<string, (call: Call) => unknown> = {}) {
  return fakeApi({
    'GET /v1/admin/config': configList(),
    'GET /v1/admin/review-accounts': () => ({ items: [], max: 50, codeLength: 6 }),
    'GET /v1/admin/moderation/profiles': () => ({
      items: [],
      nextCursor: null,
    }),
    ...handlers,
  });
}

/** A card by its title. */
async function card(title: string) {
  const heading = await screen.findByText(title, {
    selector: '[data-slot="card-title"]',
  });
  return within(heading.closest<HTMLElement>('[data-slot="card"]')!);
}

describe('the settings forms', () => {
  it('read numbers typed in any digits and check the API’s bounds', () => {
    expect(typedNumber(' ۴۵ ')).toBe(45);
    expect(typedNumber('4.5')).toBeNull();
    // Redrawn in another language's digits, only the digits change.
    expect(inDigitsOf('۴5 ', 'fa')).toBe('۴۵ ');
    expect(inDigitsOf('٤۵x', 'en')).toBe('45x');
    // A refusal at a field is kept as data (a key and its numbers), worded when drawn.
    const issue = (pointer: string, code: string) => ({ in: 'body' as const, pointer, code, message: 'English.' });
    expect(serverProblems([issue('/value/terms', 'out_of_range'), issue('/value/privacy', 'too_short'), issue('/value/x', 'too_big')], 'versions/', () => ({ min: 1, max: 1000 }))).toEqual({
      'versions/terms': { key: 'appConfig.error.range', values: { min: 1, max: 1000 } },
      'versions/privacy': { key: 'admins.error.passwordShort', values: { min: ADMIN_PASSWORD_MIN } },
      'versions/x': { key: 'appConfig.error.invalid' },
    });
    const checked = versionsCheck({
      cafe_bazaar: { required: '50', recommended: '49' },
      google_play: { required: '2100000001', recommended: '1' },
    });
    expect(checked.value).toBeNull();
    expect(checked.problems).toMatchObject({
      'cafe_bazaar/recommended': { key: 'appConfig.error.belowRequired' },
      'google_play/required': { key: 'appConfig.error.range' },
    });
    expect(
      limitsCheck({
        swipes_per_hour: '59',
        messages_per_minute: '60',
        messages_per_conversation: '20',
        reports_per_day: '10',
      }).problems,
    ).toHaveProperty('swipes_per_hour');
  });

  it('names the stores whose required version rises, and what a save closes to sign-up', () => {
    const before = STORED['app.min_version'];
    expect(
      raisedRequired(before, {
        ...before,
        google_play: { required: 45, recommended: 45 },
      }),
    ).toEqual([{ store: 'google_play', code: 45 }]);
    expect(
      raisedRequired(before, {
        ...before,
        google_play: { required: 39, recommended: 44 },
      }),
    ).toEqual([]);
    const countries = STORED['signup.countries'];
    expect(
      closedBySave(countries, {
        default: { allowed: false },
        countries: [...countries.countries, { code: 'DE', allowed: false, unit: 'km', language: null }],
      }),
    ).toEqual({ others: true, codes: ['DE'] });
    // A row taken out falls back to the other countries' setting: removing an open country while they are closed closes it.
    const closedElsewhere = { default: { allowed: false }, countries: [{ code: 'IR', allowed: true, unit: 'km' as const, language: 'fa' as const }] };
    expect(closedBySave(closedElsewhere, { default: { allowed: false }, countries: [] })).toEqual({ others: false, codes: ['IR'] });
    // Taking out a closed row while the others are open opens it: nothing closes.
    expect(closedBySave({ default: { allowed: true }, countries: [{ code: 'IR', allowed: false, unit: 'km', language: null }] }, { default: { allowed: true }, countries: [] })).toEqual({ others: false, codes: [] });
    expect(
      countriesCheck({
        defaultAllowed: true,
        countries: [
          { rowId: 1, code: 'de', allowed: true, unit: 'mi', language: '' },
          { rowId: 2, code: 'DE', allowed: false, unit: 'km', language: 'en' },
        ],
      }).problems,
    ).toHaveProperty('countries/1/code');
  });

  it('leaves an empty maintenance message out, and refuses a lowered legal version', () => {
    expect(
      maintenanceValue({
        enabled: true,
        message: { fa: ' ', en: ' Back soon. ', tr: '' },
      }),
    ).toEqual({ enabled: true, message: { en: 'Back soon.' } });
    const checked = legalCheck(
      {
        versions: { terms: '1', privacy: '3', guidelines: '1' },
        name: '',
        email: '',
      },
      STORED['legal.versions'],
    );
    expect(checked.problems['versions/terms']).toEqual({
      key: 'appConfig.error.lowered',
    });
    expect(
      legalCheck(
        {
          versions: { terms: '2', privacy: '3', guidelines: '1' },
          name: ' ',
          email: '',
        },
        STORED['legal.versions'],
      ).contact,
    ).toEqual({ name: null, email: null });
  });
});

describe('/app/config', () => {
  it('reads the page’s settings in one request and saves a card’s own key with the version it read', async () => {
    const puts: Call[] = [];
    const fake = api({
      'PUT /v1/admin/config/limits.rates': configSaved(puts),
    });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const limits = await card('Limits per person');
    expect(fake.of('GET /v1/admin/config')[0]!.query['keys']!.split(',')).toContain('limits.rates');
    expect(fake.of('GET /v1/admin/config')[0]!.query['keys']).not.toContain('auth.sms_routing');
    const save = limits.getByRole<HTMLButtonElement>('button', {
      name: 'Save',
    });
    expect(save.disabled).toBe(true);
    const swipes = limits.getByRole('textbox', { name: 'Swipes an hour' });
    await user.clear(swipes);
    await user.type(swipes, '900');
    await user.click(save);
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]!.body).toEqual({
      value: { ...STORED['limits.rates'], swipes_per_hour: 900 },
      baseVersion: v('limits.rates'),
    });
    expect(await screen.findByText('Saved.')).toBeTruthy();
    // The card starts again from the stored value (a new card: its version moved).
    await waitFor(async () =>
      expect(
        (await card('Limits per person')).getByRole<HTMLButtonElement>('button', {
          name: 'Save',
        }).disabled,
      ).toBe(true),
    );
    expect(
      (await card('Limits per person')).getByRole<HTMLInputElement>('textbox', {
        name: 'Swipes an hour',
      }).value,
    ).toBe('900');
  });

  it('shows a range refused before asking, and one the API refuses at its field', async () => {
    const fake = api({
      'PUT /v1/admin/config/limits.rates': () =>
        problem(422, 'field_invalid', {
          errors: [
            {
              in: 'body',
              pointer: '/value/reports_per_day',
              code: 'out_of_range',
              message: 'x',
            },
          ],
        }),
    });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const limits = await card('Limits per person');
    const swipes = limits.getByRole('textbox', { name: 'Swipes an hour' });
    await user.clear(swipes);
    await user.type(swipes, '10');
    await user.click(limits.getByRole('button', { name: 'Save' }));
    expect(limits.getByText('Use a number from 60 to 1200.')).toBeTruthy();
    expect(fake.of('PUT /v1/admin/config/limits.rates')).toHaveLength(0);
    await user.clear(swipes);
    await user.type(swipes, '700');
    await user.click(limits.getByRole('button', { name: 'Save' }));
    expect(await limits.findByText('Use a number from 10 to 50.')).toBeTruthy();
    expect(limits.getByText('Fix the marked fields and try again.')).toBeTruthy();
  });

  it('asks to type the new required version again and names the store it must be live on', async () => {
    const puts: Call[] = [];
    const fake = api({
      'PUT /v1/admin/config/app.min_version': configSaved(puts),
    });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const versions = await card('App versions');
    const required = versions.getByRole('textbox', {
      name: 'Required version on Google Play',
    });
    await user.clear(required);
    await user.type(required, '44');
    await user.click(versions.getByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Builds below 44 on Google Play stop working until updated: make sure 44 is live on Google Play.')).toBeTruthy();
    const raise = within(dialog).getByRole<HTMLButtonElement>('button', {
      name: 'Raise',
    });
    expect(raise.disabled).toBe(true);
    await user.type(within(dialog).getByRole('textbox', { name: 'Type 44 for Google Play' }), '43');
    expect(raise.disabled).toBe(true);
    await user.clear(within(dialog).getByRole('textbox', { name: 'Type 44 for Google Play' }));
    await user.type(within(dialog).getByRole('textbox', { name: 'Type 44 for Google Play' }), '44');
    expect(raise.disabled).toBe(false);
    await user.click(raise);
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]!.body).toMatchObject({
      value: { google_play: { required: 44, recommended: 44 } },
      baseVersion: v('app.min_version'),
    });
  });

  it('saves a lower required version without asking, and refuses a suggested one below it', async () => {
    const puts: Call[] = [];
    const fake = api({
      'PUT /v1/admin/config/app.min_version': configSaved(puts),
    });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const versions = await card('App versions');
    const suggested = versions.getByRole('textbox', {
      name: 'Suggested version on Cafe Bazaar',
    });
    await user.clear(suggested);
    await user.type(suggested, '40');
    await user.click(versions.getByRole('button', { name: 'Save' }));
    expect(versions.getByText('Suggested cannot be below Required.')).toBeTruthy();
    const required = versions.getByRole('textbox', {
      name: 'Required version on Cafe Bazaar',
    });
    await user.clear(required);
    await user.type(required, '39');
    await user.click(versions.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('confirms turning maintenance on and sends only the messages written', async () => {
    const puts: Call[] = [];
    const fake = api({
      'PUT /v1/admin/config/app.maintenance': configSaved(puts),
    });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const maintenance = await card('Maintenance');
    const footer = maintenance.getByText('Leila Moradi').closest('[data-slot="card-footer"]')!;
    expect(footer.textContent).toMatch(/^Changed Nov 20, 2026, .+ by Leila Moradi/);
    await user.click(maintenance.getByRole('switch', { name: 'Maintenance mode' }));
    await user.type(maintenance.getByRole('textbox', { name: /Message \(Persian\)/ }), 'به‌زودی برمی‌گردیم');
    await user.click(maintenance.getByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('The app stops for everyone until you turn it off.')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Turn on' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]!.body).toEqual({
      value: {
        enabled: true,
        message: { fa: 'به‌زودی برمی‌گردیم', en: 'Back soon.' },
      },
      baseVersion: v('app.maintenance'),
    });
  });

  it('turns GIF search on with a daily cap, refusing one out of range before asking', async () => {
    const puts: Call[] = [];
    const fake = api({ 'PUT /v1/admin/config/chat.gif': configSaved(puts) });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const gifs = await card('GIFs in chat');
    expect(fake.of('GET /v1/admin/config')[0]!.query['keys']!.split(',')).toContain('chat.gif');
    expect(gifs.getByText('GIFs show in the app only while a GIF service is also set up in Providers.')).toBeTruthy();
    const cap = gifs.getByRole<HTMLInputElement>('textbox', { name: 'Searches sent to the service a day' });
    expect(cap.value).toBe('20000');
    await user.click(gifs.getByRole('switch', { name: 'GIF search' }));
    await user.clear(cap);
    await user.type(cap, '1000001');
    await user.click(gifs.getByRole('button', { name: 'Save' }));
    expect(gifs.getByText('Use a number from 0 to 1000000.')).toBeTruthy();
    expect(puts).toHaveLength(0);
    await user.clear(cap);
    await user.type(cap, '5000');
    await user.click(gifs.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]!.body).toEqual({ value: { enabled: true, dailySearchCap: 5_000 }, baseVersion: v('chat.gif') });
  });

  it('shows the API\'s refusal of the GIF cap at its field', async () => {
    const fake = api({
      'PUT /v1/admin/config/chat.gif': () => problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '/value/dailySearchCap', code: 'out_of_range', message: 'x' }] }),
    });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const gifs = await card('GIFs in chat');
    await user.click(gifs.getByRole('switch', { name: 'GIF search' }));
    await user.click(gifs.getByRole('button', { name: 'Save' }));
    expect(await gifs.findByText('Use a number from 0 to 1000000.')).toBeTruthy();
  });

  it('saves the days a view-once photo waits to be opened, as a bare number in the API\'s bounds', async () => {
    const puts: Call[] = [];
    const fake = api({ 'PUT /v1/admin/config/chat.view_once_days': configSaved(puts) });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const viewOnce = await card('View-once photos');
    expect(fake.of('GET /v1/admin/config')[0]!.query['keys']!.split(',')).toContain('chat.view_once_days');
    expect(viewOnce.getByText('Its recipient opens a view-once photo once, for a minute; its file is deleted a day after it was opened.')).toBeTruthy();
    const days = viewOnce.getByRole<HTMLInputElement>('textbox', { name: 'Days to open one' });
    expect(days.value).toBe('14');
    await user.clear(days);
    await user.type(days, '31');
    await user.click(viewOnce.getByRole('button', { name: 'Save' }));
    expect(viewOnce.getByText('Use a number from 1 to 30.')).toBeTruthy();
    expect(puts).toHaveLength(0);
    await user.clear(days);
    await user.type(days, '۷');
    await user.click(viewOnce.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]!.body).toEqual({ value: 7, baseVersion: v('chat.view_once_days') });
  });

  it('shows the API\'s refusal of the view-once days at their field', async () => {
    const fake = api({
      'PUT /v1/admin/config/chat.view_once_days': () => problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '/value', code: 'out_of_range', message: 'x' }] }),
    });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const viewOnce = await card('View-once photos');
    const days = viewOnce.getByRole<HTMLInputElement>('textbox', { name: 'Days to open one' });
    await user.clear(days);
    await user.type(days, '20');
    await user.click(viewOnce.getByRole('button', { name: 'Save' }));
    expect(await viewOnce.findByText('Use a number from 1 to 30.')).toBeTruthy();
  });

  it('saves the reminders of quiet chats: the switch and the hours, in the API\'s bounds', async () => {
    const puts: Call[] = [];
    const fake = api({ 'PUT /v1/admin/config/chat.nudge': configSaved(puts) });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const nudge = await card('Reminders of quiet chats');
    expect(fake.of('GET /v1/admin/config')[0]!.query['keys']!.split(',')).toContain('chat.nudge');
    const hours = nudge.getByRole<HTMLInputElement>('textbox', { name: 'Hours before the reminder' });
    expect(hours.value).toBe('24');
    expect(nudge.getByRole('switch', { name: 'Send reminders' }).getAttribute('aria-checked')).toBe('true');
    await user.clear(hours);
    await user.type(hours, '73');
    await user.click(nudge.getByRole('button', { name: 'Save' }));
    expect(nudge.getByText('Use a number from 6 to 72.')).toBeTruthy();
    expect(puts).toHaveLength(0);
    await user.clear(hours);
    await user.type(hours, '۱۲');
    await user.click(nudge.getByRole('switch', { name: 'Send reminders' }));
    await user.click(nudge.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]!.body).toEqual({ value: { enabled: false, afterHours: 12 }, baseVersion: v('chat.nudge') });
  });

  it('shows the API\'s refusal of the reminder hours at their field', async () => {
    const fake = api({
      'PUT /v1/admin/config/chat.nudge': () => problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '/value/afterHours', code: 'out_of_range', message: 'x' }] }),
    });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const nudge = await card('Reminders of quiet chats');
    await user.click(nudge.getByRole('switch', { name: 'Send reminders' }));
    await user.click(nudge.getByRole('button', { name: 'Save' }));
    expect(await nudge.findByText('Use a number from 6 to 72.')).toBeTruthy();
  });

  it('saves hiding from phone numbers beside the limits: the switch and the two limits, in the API\'s bounds', async () => {
    const puts: Call[] = [];
    const fake = api({ 'PUT /v1/admin/config/safety.hide': configSaved(puts) });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const hide = await card('Hidden from people they know');
    expect(fake.of('GET /v1/admin/config')[0]!.query['keys']!.split(',')).toContain('safety.hide');
    const titles = [...document.querySelectorAll('[data-slot="card-title"]')].map((title) => title.textContent);
    expect(titles[titles.indexOf('Limits per person') + 1]).toBe('Hidden from people they know');
    // What turning it off does, and what it does not, stands on the card.
    expect(hide.getByText(/no new number is taken; people already hidden stay hidden\./)).toBeTruthy();
    const perDay = hide.getByRole<HTMLInputElement>('textbox', { name: 'New numbers a day' });
    const max = hide.getByRole<HTMLInputElement>('textbox', { name: 'Numbers in all' });
    expect([perDay.value, max.value]).toEqual(['20', '300']);
    expect(hide.getByRole('switch', { name: 'Hiding from phone numbers' }).getAttribute('aria-checked')).toBe('true');

    await user.clear(perDay);
    await user.type(perDay, '101');
    await user.clear(max);
    await user.type(max, '0');
    await user.click(hide.getByRole('button', { name: 'Save' }));
    expect(hide.getByText('Use a number from 1 to 100.')).toBeTruthy();
    expect(hide.getByText('Use a number from 1 to 1000.')).toBeTruthy();
    expect(puts).toHaveLength(0);

    await user.clear(perDay);
    await user.type(perDay, '۱۵');
    await user.clear(max);
    await user.type(max, '200');
    await user.click(hide.getByRole('switch', { name: 'Hiding from phone numbers' }));
    await user.click(hide.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]!.body).toEqual({ value: { enabled: false, per_day: 15, max: 200 }, baseVersion: v('safety.hide') });
  });

  it('starts hiding from phone numbers at its defaults when nothing is stored, and shows the API\'s refusal at its field', async () => {
    const list = configList();
    const fake = api({
      'GET /v1/admin/config': (call: Call) => ({ items: list(call).items.map((entry) => (entry.key === 'safety.hide' ? { ...entry, value: null, version: v('none') } : entry)) }),
      'PUT /v1/admin/config/safety.hide': () => problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '/value/per_day', code: 'out_of_range', message: 'x' }] }),
    });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const hide = await card('Hidden from people they know');
    expect(hide.getByRole<HTMLInputElement>('textbox', { name: 'New numbers a day' }).value).toBe('20');
    expect(hide.getByRole<HTMLInputElement>('textbox', { name: 'Numbers in all' }).value).toBe('300');
    await user.click(hide.getByRole('switch', { name: 'Hiding from phone numbers' }));
    await user.click(hide.getByRole('button', { name: 'Save' }));
    expect(await hide.findByText('Use a number from 1 to 100.')).toBeTruthy();
  });

  it('saves the quick-pass window as a bare number of milliseconds, starting from 1500 when nothing is stored', async () => {
    const puts: Call[] = [];
    const list = configList();
    const fake = api({
      // No stored row: the API answers the key with a null value.
      'GET /v1/admin/config': (call: Call) => ({
        items: list(call).items.map((entry) => (entry.key === 'deck.quick_pass_ms' ? { ...entry, value: null, version: v('none') } : entry)),
      }),
      'PUT /v1/admin/config/deck.quick_pass_ms': configSaved(puts),
    });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const quick = await card('Quick passes');
    expect(fake.of('GET /v1/admin/config')[0]!.query['keys']!.split(',')).toContain('deck.quick_pass_ms');
    const ms = quick.getByRole<HTMLInputElement>('textbox', { name: 'Quick within (milliseconds)' });
    expect(ms.value).toBe('1500');
    expect(quick.getByText(/0 turns quick passes off\./)).toBeTruthy();
    await user.clear(ms);
    await user.type(ms, '5001');
    await user.click(quick.getByRole('button', { name: 'Save' }));
    expect(quick.getByText('Use a number from 0 to 5000.')).toBeTruthy();
    expect(puts).toHaveLength(0);
    await user.clear(ms);
    await user.type(ms, '۰');
    await user.click(quick.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]!.body).toEqual({ value: 0, baseVersion: v('none') });
  });

  it('shows the stored quick-pass window and the API\'s refusal at its field', async () => {
    const fake = api({
      'GET /v1/admin/config': configList({ 'deck.quick_pass_ms': 800 }),
      'PUT /v1/admin/config/deck.quick_pass_ms': () => problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '/value', code: 'out_of_range', message: 'x' }] }),
    });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const quick = await card('Quick passes');
    const ms = quick.getByRole<HTMLInputElement>('textbox', { name: 'Quick within (milliseconds)' });
    expect(ms.value).toBe('800');
    await user.clear(ms);
    await user.type(ms, '1200');
    await user.click(quick.getByRole('button', { name: 'Save' }));
    expect(await quick.findByText('Use a number from 0 to 5000.')).toBeTruthy();
    expect(fake.of('PUT /v1/admin/config/deck.quick_pass_ms')[0]!.body).toEqual({ value: 1200, baseVersion: v('deck.quick_pass_ms') });
  });

  it('saves how news goes without Google: the switch, the minutes between two askings and the quiet connection', async () => {
    const puts: Call[] = [];
    const list = configList();
    const fake = api({
      // No stored row: the card starts from what the server goes by without one.
      'GET /v1/admin/config': (call: Call) => ({ items: list(call).items.map((entry) => (entry.key === 'news.settings' ? { ...entry, value: null } : entry)) }),
      'PUT /v1/admin/config/news.settings': configSaved(puts),
    });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const news = await card('News without Google');
    expect(fake.of('GET /v1/admin/config')[0]!.query['keys']!.split(',')).toContain('news.settings');
    const minutes = news.getByRole<HTMLInputElement>('textbox', { name: 'Minutes between two askings' });
    expect(minutes.value).toBe('15');
    expect(news.getByRole('switch', { name: 'News from the server itself' }).getAttribute('aria-checked')).toBe('true');
    expect(news.getByRole('switch', { name: 'Allow a quiet connection' }).getAttribute('aria-checked')).toBe('true');
    await user.clear(minutes);
    await user.type(minutes, '4');
    await user.click(news.getByRole('button', { name: 'Save' }));
    expect(news.getByText('Use a number from 15 to 720.')).toBeTruthy();
    expect(puts).toHaveLength(0);
    await user.clear(minutes);
    await user.type(minutes, '۳۰');
    await user.click(news.getByRole('switch', { name: 'Allow a quiet connection' }));
    await user.click(news.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]!.body).toEqual({ value: { enabled: true, check_minutes: 30, live: false }, baseVersion: v('news.settings') });
  });

  it('saves the crash reports: the switch, a phone’s reports a day and the days they stay, with the API’s refusal at its field', async () => {
    const puts: Call[] = [];
    let refuse = false;
    const saved = configSaved(puts);
    const fake = api({
      'PUT /v1/admin/config/crash.reports': (call: Call) =>
        refuse ? problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '/value/keep_days', code: 'out_of_range', message: 'x' }] }) : saved(call),
    });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const crash = await card('App crash reports');
    expect(fake.of('GET /v1/admin/config')[0]!.query['keys']!.split(',')).toContain('crash.reports');
    const perDay = crash.getByRole<HTMLInputElement>('textbox', { name: 'Reports from one phone a day' });
    const keepDays = crash.getByRole<HTMLInputElement>('textbox', { name: 'Kept for (days)' });
    expect([perDay.value, keepDays.value]).toEqual(['5', '90']);
    await user.clear(perDay);
    await user.type(perDay, '0');
    await user.clear(keepDays);
    await user.type(keepDays, '6');
    await user.click(crash.getByRole('button', { name: 'Save' }));
    expect(crash.getByText('Use a number from 1 to 50.')).toBeTruthy();
    expect(crash.getByText('Use a number from 7 to 365.')).toBeTruthy();
    expect(puts).toHaveLength(0);
    await user.clear(perDay);
    await user.type(perDay, '3');
    await user.clear(keepDays);
    await user.type(keepDays, '30');
    refuse = true;
    await user.click(crash.getByRole('button', { name: 'Save' }));
    expect(await crash.findByText('Use a number from 7 to 365.')).toBeTruthy();
    refuse = false;
    await user.click(crash.getByRole('switch', { name: 'Take crash reports' }));
    await user.click(crash.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]!.body).toEqual({ value: { enabled: false, per_day: 3, keep_days: 30 }, baseVersion: v('crash.reports') });
  });

  it('saves the automatic spam reports: the like burst (its share in percent), copied messages and the shadowban switch', async () => {
    const puts: Call[] = [];
    const fake = api({ 'PUT /v1/admin/config/spam': configSaved(puts) });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const spam = await card('Automatic spam reports');
    expect(fake.of('GET /v1/admin/config')[0]!.query['keys']!.split(',')).toContain('spam');
    const swipes = spam.getByRole<HTMLInputElement>('textbox', { name: 'Swipes in an hour' });
    const ratio = spam.getByRole<HTMLInputElement>('textbox', { name: 'Share of likes (%)' });
    const conversations = spam.getByRole<HTMLInputElement>('textbox', { name: 'Conversations' });
    expect([swipes.value, ratio.value, conversations.value]).toEqual(['200', '95', '8']);
    expect(spam.getByRole('switch', { name: 'Shadowban on a like burst' }).getAttribute('aria-checked')).toBe('false');
    // The bounds the API holds, before asking it.
    await user.clear(ratio);
    await user.type(ratio, '79');
    await user.clear(conversations);
    await user.type(conversations, '51');
    await user.click(spam.getByRole('button', { name: 'Save' }));
    expect(spam.getByText('Use a number from 80 to 100.')).toBeTruthy();
    expect(spam.getByText('Use a number from 3 to 50.')).toBeTruthy();
    expect(puts).toHaveLength(0);
    await user.clear(ratio);
    await user.type(ratio, '۹۰');
    await user.clear(conversations);
    await user.type(conversations, '12');
    await user.clear(swipes);
    await user.type(swipes, '300');
    await user.click(spam.getByRole('switch', { name: 'Shadowban on a like burst' }));
    await user.click(spam.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    // A value stored before the early-links and shared-device thresholds and the confirm switch is saved with their defaults.
    expect(puts[0]!.body).toEqual({
      value: {
        likeBurst: { minSwipes: 300, ratio: 0.9 },
        copied: { conversations: 12 },
        earlyLinks: { conversations: 4, hours: 48 },
        sharedDevice: { accounts: 3, days: 30 },
        autoShadowban: true,
        confirmPatterns: true,
      },
      baseVersion: v('spam'),
    });
  });

  it('saves the early-links and shared-device thresholds within their bounds, their defaults shown for a value stored without them', async () => {
    const puts: Call[] = [];
    const fake = api({ 'PUT /v1/admin/config/spam': configSaved(puts) });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const spam = await card('Automatic spam reports');
    const early = within(spam.getByRole('group', { name: 'Links in new conversations' }));
    const shared = within(spam.getByRole('group', { name: 'Accounts on one phone' }));
    const conversations = early.getByRole<HTMLInputElement>('textbox', { name: 'New conversations' });
    const hours = early.getByRole<HTMLInputElement>('textbox', { name: 'New for (hours)' });
    const accounts = shared.getByRole<HTMLInputElement>('textbox', { name: 'Accounts' });
    const days = shared.getByRole<HTMLInputElement>('textbox', { name: 'Within (days)' });
    expect([conversations.value, hours.value, accounts.value, days.value]).toEqual(['4', '48', '3', '30']);
    // The bounds the API holds, before asking it.
    const set = async (input: HTMLInputElement, value: string) => {
      await user.clear(input);
      await user.type(input, value);
    };
    await set(conversations, '1');
    await set(hours, '169');
    await set(accounts, '21');
    await set(days, '0');
    await user.click(spam.getByRole('button', { name: 'Save' }));
    expect(early.getByText('Use a number from 2 to 20.')).toBeTruthy();
    expect(early.getByText('Use a number from 1 to 168.')).toBeTruthy();
    expect(shared.getByText('Use a number from 2 to 20.')).toBeTruthy();
    expect(shared.getByText('Use a number from 1 to 365.')).toBeTruthy();
    expect(puts).toHaveLength(0);
    await set(conversations, '۵');
    await set(hours, '24');
    await set(accounts, '4');
    await set(days, '60');
    await user.click(spam.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]!.body).toEqual({
      value: {
        likeBurst: { minSwipes: 200, ratio: 0.95 },
        copied: { conversations: 8 },
        earlyLinks: { conversations: 5, hours: 24 },
        sharedDevice: { accounts: 4, days: 60 },
        autoShadowban: false,
        confirmPatterns: true,
      },
      baseVersion: v('spam'),
    });
  });

  it('shows the stored early-links and shared-device thresholds, and the API\'s refusal of one at its field', async () => {
    const stored = {
      likeBurst: { minSwipes: 200, ratio: 0.95 },
      copied: { conversations: 8 },
      earlyLinks: { conversations: 6, hours: 12 },
      sharedDevice: { accounts: 5, days: 90 },
      autoShadowban: false,
      confirmPatterns: false,
    };
    const fake = api({
      'GET /v1/admin/config': configList({ spam: stored }),
      'PUT /v1/admin/config/spam': () => problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '/value/sharedDevice/days', code: 'out_of_range', message: 'x' }] }),
    });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const spam = await card('Automatic spam reports');
    const values = ['New conversations', 'New for (hours)', 'Accounts', 'Within (days)'].map((name) => spam.getByRole<HTMLInputElement>('textbox', { name }).value);
    expect(values).toEqual(['6', '12', '5', '90']);
    expect(spam.getByRole('switch', { name: 'Ask before risky messages' }).getAttribute('aria-checked')).toBe('false');
    const days = spam.getByRole<HTMLInputElement>('textbox', { name: 'Within (days)' });
    await user.clear(days);
    await user.type(days, '91');
    await user.click(spam.getByRole('button', { name: 'Save' }));
    expect(await spam.findByText('Use a number from 1 to 365.')).toBeTruthy();
    expect(days.getAttribute('aria-invalid')).toBe('true');
    expect(fake.of('PUT /v1/admin/config/spam')[0]!.body).toEqual({ value: { ...stored, sharedDevice: { accounts: 5, days: 91 } }, baseVersion: v('spam') });
  });

  it('turns the question before risky messages off and on, on by default for a value stored without it', async () => {
    const puts: Call[] = [];
    const fake = api({ 'PUT /v1/admin/config/spam': configSaved(puts) });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const spam = await card('Automatic spam reports');
    const ask = spam.getByRole('switch', { name: 'Ask before risky messages' });
    expect(ask.getAttribute('aria-checked')).toBe('true');
    expect(spam.getByText(/After "Send anyway", the same kind is not asked again in that conversation for 30 days/)).toBeTruthy();
    expect(spam.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true);
    await user.click(ask);
    expect(ask.getAttribute('aria-checked')).toBe('false');
    await user.click(spam.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]!.body).toEqual({
      value: {
        likeBurst: { minSwipes: 200, ratio: 0.95 },
        copied: { conversations: 8 },
        earlyLinks: { conversations: 4, hours: 48 },
        sharedDevice: { accounts: 3, days: 30 },
        autoShadowban: false,
        confirmPatterns: false,
      },
      baseVersion: v('spam'),
    });
  });

  it('keeps a stored share that is not a whole percent when only the switch changes', async () => {
    const puts: Call[] = [];
    const fake = api({ 'GET /v1/admin/config': configList({ spam: { likeBurst: { minSwipes: 200, ratio: 0.955 }, copied: { conversations: 8 }, autoShadowban: false } }), 'PUT /v1/admin/config/spam': configSaved(puts) });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const spam = await card('Automatic spam reports');
    await user.click(spam.getByRole('switch', { name: 'Shadowban on a like burst' }));
    await user.click(spam.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect((puts[0]!.body as { value: { likeBurst: { ratio: number } } }).value.likeBurst.ratio).toBe(0.955);
  });

  it('shows the API\'s refusal of the spam share at its field', async () => {
    const user = userEvent.setup();
    const refused = api({
      'PUT /v1/admin/config/spam': () => problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '/value/likeBurst/ratio', code: 'out_of_range', message: 'x' }] }),
    });
    renderPanel('/app/config', refused);
    const again = await card('Automatic spam reports');
    await user.click(again.getByRole('switch', { name: 'Shadowban on a like burst' }));
    await user.click(again.getByRole('button', { name: 'Save' }));
    expect(await again.findByText('Use a number from 80 to 100.')).toBeTruthy();
    expect(again.getByRole('textbox', { name: 'Share of likes (%)' }).getAttribute('aria-invalid')).toBe('true');
  });

  it('lists the emergency numbers by country and saves them whole, with the fallback and the version read', async () => {
    const puts: Call[] = [];
    const fake = api({ 'PUT /v1/admin/config/safety.emergency': configSaved(puts) });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const emergency = await card('Emergency numbers');
    expect(fake.of('GET /v1/admin/config')[0]!.query['keys']!.split(',')).toContain('safety.emergency');
    expect(emergency.getByText('2 of 60 countries')).toBeTruthy();
    expect(emergency.getAllByRole<HTMLInputElement>('textbox', { name: 'Country code' }).map((input) => input.value)).toEqual(['IR', 'TR']);
    const iran = within(emergency.getByRole('listitem', { name: 'Iran' }));
    expect(iran.getAllByRole<HTMLSelectElement>('combobox', { name: 'Kind of number in Iran' }).map((select) => select.value)).toEqual(['police', 'ambulance', 'fire']);
    expect(iran.getAllByRole<HTMLInputElement>('textbox', { name: 'Number in Iran' }).map((input) => input.value)).toEqual(['110', '115', '125']);
    expect(within(iran.getAllByRole('combobox')[0]!).getAllByRole('option').map((option) => option.textContent)).toEqual(['Emergency', 'Police', 'Ambulance', 'Fire', 'Helpline']);
    const fallback = within(emergency.getByRole('group', { name: 'Every other country' }));
    // The last number of a list stays: a list is never empty.
    expect(fallback.getByRole<HTMLButtonElement>('button', { name: 'Remove a number in every other country' }).disabled).toBe(true);

    await user.click(emergency.getByRole('button', { name: 'Add country' }));
    const codes = emergency.getAllByRole<HTMLInputElement>('textbox', { name: 'Country code' });
    await user.type(codes[2]!, 'de');
    const germany = within(emergency.getByRole('listitem', { name: 'Germany' }));
    await user.type(germany.getByRole('textbox', { name: 'Number in Germany' }), '11a');
    await user.click(fallback.getByRole('button', { name: 'Add number' }));
    await user.selectOptions(fallback.getAllByRole('combobox', { name: 'Kind of number in every other country' })[1]!, 'helpline');
    await user.type(fallback.getAllByRole('textbox', { name: 'Number in every other country' })[1]!, '1480');
    await user.click(emergency.getByRole('button', { name: 'Save' }));
    expect(emergency.getByText('Use 2 to 15 digits, +, * or #.')).toBeTruthy();
    expect(germany.getByRole('textbox', { name: 'Number in Germany' }).getAttribute('aria-invalid')).toBe('true');
    expect(puts).toHaveLength(0);

    await user.clear(germany.getByRole('textbox', { name: 'Number in Germany' }));
    // Digits of any language are saved as Latin ones.
    await user.type(germany.getByRole('textbox', { name: 'Number in Germany' }), '۱۱۲');
    await user.click(emergency.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]!.body).toEqual({
      value: {
        numbers: { ...STORED['safety.emergency'].numbers, DE: [{ kind: 'emergency', number: '112' }] },
        fallback: [
          { kind: 'emergency', number: '112' },
          { kind: 'helpline', number: '1480' },
        ],
      },
      baseVersion: v('safety.emergency'),
    });
  });

  it('removes a country and shows the API\'s refusal at the number it names', async () => {
    const puts: Call[] = [];
    const fake = api({
      'PUT /v1/admin/config/safety.emergency': (call) => {
        puts.push(call);
        return problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '/value/numbers/IR/1/number', code: 'invalid_format', message: 'x' }] });
      },
    });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const emergency = await card('Emergency numbers');
    await user.click(emergency.getByRole('button', { name: `Remove ${regionName('TR', 'en')}` }));
    expect(emergency.getAllByRole<HTMLInputElement>('textbox', { name: 'Country code' }).map((input) => input.value)).toEqual(['IR']);
    await user.click(emergency.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect((puts[0]!.body as { value: { numbers: object } }).value.numbers).toEqual({ IR: STORED['safety.emergency'].numbers['IR'] });
    const iran = within(emergency.getByRole('listitem', { name: 'Iran' }));
    expect(await iran.findByText('Check this value.')).toBeTruthy();
    expect(iran.getAllByRole('textbox', { name: 'Number in Iran' })[1]!.getAttribute('aria-invalid')).toBe('true');
  });

  it('shows a reader the emergency numbers without a way to change them', async () => {
    signInAs(READER);
    renderPanel('/app/config', api());
    const emergency = await card('Emergency numbers');
    expect(emergency.getByText('Read only')).toBeTruthy();
    expect(emergency.queryByRole('button', { name: 'Add country' })).toBeNull();
    expect(emergency.queryByRole('button', { name: 'Add number' })).toBeNull();
    expect(emergency.getAllByRole<HTMLInputElement>('textbox', { name: 'Number in Iran' }).every((input) => input.readOnly)).toBe(true);
  });

  it('confirms turning a call kind off', async () => {
    const puts: Call[] = [];
    const user = userEvent.setup();
    renderPanel('/app/config', api({ 'PUT /v1/admin/config/calls.enabled': configSaved(puts) }));
    const calls = await card('Calls');
    await user.click(calls.getByRole('switch', { name: 'Video calls' }));
    await user.click(calls.getByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Turn video calls off?')).toBeTruthy();
    expect(within(dialog).getByText('New video calls stop; calls in progress continue.')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Turn off' }));
    await waitFor(() =>
      expect(puts[0]?.body).toEqual({
        value: { audio: true, video: false },
        baseVersion: v('calls.enabled'),
      }),
    );
  });

  it('adds a country by its code, names it, and confirms closing its sign-up', async () => {
    const puts: Call[] = [];
    const user = userEvent.setup();
    renderPanel('/app/config', api({ 'PUT /v1/admin/config/signup.countries': configSaved(puts) }));
    const countries = await card('Countries');
    expect(countries.getAllByRole<HTMLInputElement>('textbox', { name: 'Country code' })[0]!.value).toBe('IR');
    await user.click(countries.getByRole('button', { name: 'Add country' }));
    const codes = countries.getAllByRole('textbox', { name: 'Country code' });
    await user.type(codes[1]!, 'd');
    await user.click(countries.getByRole('button', { name: 'Save' }));
    expect(countries.getByText('Use a two-letter country code.')).toBeTruthy();
    await user.type(codes[1]!, 'e');
    expect(countries.getByText('Germany')).toBeTruthy();
    // A new row starts closed while other countries are open.
    expect(countries.getByRole('switch', { name: 'Sign-up in Germany' }).getAttribute('aria-checked')).toBe('false');
    await user.click(countries.getByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('New sign-ups from Germany are refused; existing accounts keep working.')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Close sign-up' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]!.body).toMatchObject({
      value: {
        default: { allowed: true },
        countries: [STORED['signup.countries'].countries[0], { code: 'DE', allowed: false, unit: 'km', language: null }],
      },
    });
  });

  it('confirms removing an open country while other countries are closed', async () => {
    const puts: Call[] = [];
    const user = userEvent.setup();
    renderPanel(
      '/app/config',
      api({
        'GET /v1/admin/config': configList({ 'signup.countries': { default: { allowed: false }, countries: [{ code: 'DE', allowed: true, unit: 'km', language: null }] } }),
        'PUT /v1/admin/config/signup.countries': configSaved(puts),
      }),
    );
    const countries = await card('Countries');
    await user.click(countries.getByRole('button', { name: 'Remove Germany' }));
    await user.click(countries.getByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('New sign-ups from Germany are refused; existing accounts keep working.')).toBeTruthy();
    expect(puts).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Close sign-up' }));
    await waitFor(() => expect(puts[0]?.body).toMatchObject({ value: { default: { allowed: false }, countries: [] } }));
  });

  it('sets a country\'s distance unit, keeping its stored language, without a confirm', async () => {
    const puts: Call[] = [];
    const user = userEvent.setup();
    renderPanel(
      '/app/config',
      api({
        'GET /v1/admin/config': configList({ 'signup.countries': { default: { allowed: true }, countries: [{ code: 'GB', allowed: true, unit: 'km', language: 'en' }] } }),
        'PUT /v1/admin/config/signup.countries': configSaved(puts),
      }),
    );
    const countries = await card('Countries');
    const unit = countries.getByRole<HTMLSelectElement>('combobox', { name: 'Distance unit in United Kingdom' });
    expect(unit.value).toBe('km');
    expect(within(unit).getAllByRole('option').map((o) => o.textContent)).toEqual(['Kilometres', 'Miles']);
    // The unit is the only choice per country besides sign-up: the language is not edited here.
    expect(countries.getAllByRole('combobox')).toHaveLength(1);
    await user.selectOptions(unit, 'mi');
    await user.click(countries.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(puts[0]!.body).toMatchObject({ value: { default: { allowed: true }, countries: [{ code: 'GB', allowed: true, unit: 'mi', language: 'en' }] } });
  });

  it('names the distance units in Persian', async () => {
    renderPanel('/app/config', api(), { locale: 'fa' });
    const countries = await card('کشورها');
    const unit = countries.getByRole<HTMLSelectElement>('combobox', { name: /^واحد فاصله در / });
    expect(within(unit).getAllByRole('option').map((o) => o.textContent)).toEqual(['کیلومتر', 'مایل']);
  });

  it('confirms raising a legal version by naming the texts asked again, and saves only the key that changed', async () => {
    const puts: Call[] = [];
    const user = userEvent.setup();
    renderPanel(
      '/app/config',
      api({
        'PUT /v1/admin/config/legal.versions': configSaved(puts),
        'PUT /v1/admin/config/safety.child_safety_contact': configSaved(puts),
      }),
    );
    const legal = await card('Legal');
    const terms = legal.getByRole('textbox', { name: 'Terms' });
    await user.clear(terms);
    await user.type(terms, '1');
    await user.click(legal.getByRole('button', { name: 'Save' }));
    expect(legal.getByText('A version can only go up.')).toBeTruthy();
    await user.clear(terms);
    await user.type(terms, '3');
    await user.click(legal.getByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Everyone is asked to accept the terms again.')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]!.path).toBe('/v1/admin/config/legal.versions');
  });

  it('confirms every retention change with the policy, keeps the restore period read-only, and stops at the first refusal', async () => {
    const fake = api({
      'PUT /v1/admin/config/retention.unmatched_messages_days': () => problem(503, 'service_unavailable'),
      'PUT /v1/admin/config/retention.message_requests_days': configSaved(),
    });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const retention = await card('Data retention');
    expect(
      retention.getByRole<HTMLInputElement>('textbox', {
        name: /Restore period of deleted accounts/,
      }).disabled,
    ).toBe(true);
    expect(retention.getByText('This setting cannot be changed from the panel.')).toBeTruthy();
    for (const [name, value] of [
      ['Messages after an unmatch', '14'],
      ['Answered message requests', '60'],
    ] as const) {
      const input = retention.getByRole('textbox', { name });
      await user.clear(input);
      await user.type(input, value);
    }
    await user.click(retention.getByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('The privacy policy states these lengths: update it first.')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await retention.findByText('The service is busy. Try again in a moment.')).toBeTruthy();
    expect(fake.of('PUT /v1/admin/config/retention.unmatched_messages_days')).toHaveLength(1);
    expect(fake.of('PUT /v1/admin/config/retention.message_requests_days')).toHaveLength(0);
  });

  it('reloads the settings when another admin saved meanwhile', async () => {
    const fake = api({
      'PUT /v1/admin/config/onboarding.waitlist': () => problem(409, 'conflict', { reason: 'settings_changed' }),
    });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const signup = await card('Sign-up');
    await user.click(signup.getByRole('switch', { name: 'Review new profiles first' }));
    await user.click(signup.getByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('New sign-ups wait for review before others see them.')).toBeTruthy();
    const reads = fake.of('GET /v1/admin/config').length;
    await user.click(within(dialog).getByRole('button', { name: 'Turn on' }));
    expect(await screen.findByText('Someone changed this meanwhile. The latest is shown.')).toBeTruthy();
    await waitFor(() => expect(fake.of('GET /v1/admin/config').length).toBeGreaterThan(reads));
  });

  it('says when a change needs the second factor', async () => {
    const user = userEvent.setup();
    renderPanel(
      '/app/config',
      api({
        'PUT /v1/admin/config/safety.child_safety_contact': () => problem(403, 'forbidden', { reason: 'mfa_required' }),
      }),
    );
    const legal = await card('Legal');
    await user.clear(legal.getByRole('textbox', { name: 'Name' }));
    await user.click(legal.getByRole('button', { name: 'Save' }));
    expect(await legal.findByText('This change needs two-step sign-in. Sign in again with your code.')).toBeTruthy();
  });

  it('links the waitlist to the new-profile queue for a moderator', async () => {
    renderPanel('/app/config', api());
    const signup = await card('Sign-up');
    expect(signup.getByRole('link', { name: 'New profiles' }).getAttribute('href')).toBe('/moderation/profiles');
  });

  it('gives the admin role every card but the owner’s legal values, which read as read-only', async () => {
    signInAs(ADMIN);
    renderPanel('/app/config', api());
    for (const title of ['Legal', 'Data retention']) {
      const owned = await card(title);
      expect(owned.getByText('Read only')).toBeTruthy();
      expect(owned.queryByRole('button', { name: 'Save' })).toBeNull();
    }
    expect((await card('App versions')).getByRole('button', { name: 'Save' })).toBeTruthy();
    expect(screen.queryByText('Your role can see these settings but not change them.')).toBeNull();
  });

  it('shows a reader every setting, changes nothing and offers no button', async () => {
    signInAs(READER);
    renderPanel('/app/config', api());
    expect(await screen.findByText('Your role can see these settings but not change them.')).toBeTruthy();
    expect(screen.queryAllByRole('button', { name: 'Save' })).toHaveLength(0);
    expect(screen.getByRole('switch', { name: 'Maintenance mode' }).closest('fieldset')?.disabled).toBe(true);
    expect(screen.queryByRole('link', { name: 'New profiles' })).toBeNull();
  });

  it('shows a failed read with a retry', async () => {
    renderPanel(
      '/app/config',
      fakeApi({
        'GET /v1/admin/config': () => problem(500, 'internal', { requestId: 'req-1' }),
      }),
    );
    expect(await screen.findByText('It could not be loaded')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('redraws its numbers in the digits of a language picked in the header, keeping what was typed', async () => {
    const puts: Call[] = [];
    const user = userEvent.setup();
    renderPanel('/app/config', api({ 'PUT /v1/admin/config/limits.rates': configSaved(puts) }));
    let limits = await card('Limits per person');
    await user.clear(limits.getByRole('textbox', { name: 'Messages a minute' }));
    await user.type(limits.getByRole('textbox', { name: 'Messages a minute' }), '90');

    await user.selectOptions(screen.getByLabelText('Language'), 'fa');
    limits = await card('محدودیت‌های هر کاربر');
    const field = (scope: typeof limits, name: string) => scope.getByRole<HTMLInputElement>('textbox', { name }).value;
    expect(field(limits, 'کشیدن کارت در ساعت')).toBe('۶۰۰');
    expect(field(limits, 'پیام در دقیقه')).toBe('۹۰');
    expect(field(await card('نسخه‌های اپ'), 'حداقل نسخه در کافه‌بازار')).toBe('۴۱');
    expect(field(await card('حقوقی'), 'سیاست حریم خصوصی')).toBe('۳');
    expect(field(await card('مدت نگهداری داده‌ها'), 'پیام‌ها پس از لغو مچ')).toBe('۷');
    // The edit is still an edit, and Discard goes back to the stored value in the new digits.
    await user.click(limits.getByRole('button', { name: 'لغو تغییرات' }));
    expect(field(limits, 'پیام در دقیقه')).toBe('۶۰');
    expect(limits.getByRole('button', { name: 'ذخیره' }).hasAttribute('disabled')).toBe(true);

    await user.clear(limits.getByRole('textbox', { name: 'پیام در دقیقه' }));
    await user.type(limits.getByRole('textbox', { name: 'پیام در دقیقه' }), '۷۵');
    await user.selectOptions(screen.getByLabelText('زبان'), 'en');
    limits = await card('Limits per person');
    expect(field(limits, 'Swipes an hour')).toBe('600');
    expect(field(limits, 'Messages a minute')).toBe('75');
    await user.click(limits.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect((puts[0]?.body as { value: { messages_per_minute: number } } | undefined)?.value.messages_per_minute).toBe(75));
  });

  it('keeps wrapped labels readable, inputs side by side on one line, and the legal versions one under another on a phone', async () => {
    renderPanel('/app/config', api());
    const limits = await card('Limits per person');
    // The shared label is set solid; inside a settings card a label that wraps gets line spacing.
    const label = limits.getByText('Messages in one chat in 10 seconds');
    expect(label.getAttribute('data-slot')).toBe('label');
    expect(label.closest('fieldset')!.className).toContain('[&_[data-slot=label]]:leading-snug');
    // Side by side (sm), each field spans the label, input and hint rows, its label at the bottom.
    expect(label.parentElement!.className).toMatch(/\bsm:row-span-3\b.*\bsm:grid-rows-subgrid\b.*\bsm:\[&>label\]:self-end/);
    const legal = await card('Legal');
    const privacy = legal.getByRole('textbox', { name: 'Privacy policy' });
    // Keyed to the card's width (beside the limits card it is half as wide), not the viewport's.
    const fieldset = privacy.closest('fieldset')!;
    expect(fieldset.className).toMatch(/(^|\s)@container(\s|$)/);
    const versions = fieldset.querySelector(':scope > div')!;
    expect(versions.className).toMatch(/\bgrid-cols-1\b.*@lg:grid-cols-3\b/);
    expect(versions.className).not.toMatch(/\bsm:grid-cols-3\b/);
    expect(legal.getByText('Privacy policy').parentElement!.className).toMatch(/@lg:row-span-3\b.*@lg:grid-rows-subgrid\b.*@lg:\[&>label\]:self-end/);
    expect(privacy.className).toMatch(/\bw-32\b.*@lg:w-full\b/);
    // The footer line keeps a width of its own: on a narrow card the buttons go under it, never squeeze it word by word.
    const footer = legal.getByRole('button', { name: 'Save' }).closest('[data-slot="card-footer"]')!;
    expect(footer.className).toContain('flex-wrap');
    expect(footer.firstElementChild!.className).toMatch(/\bmin-w-0\b.*\bflex-auto\b/);
  });

  it('words the field errors in the language picked in the header: its own range checks and the API’s', async () => {
    const fake = api({
      'PUT /v1/admin/config/limits.rates': () =>
        problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '/value/reports_per_day', code: 'out_of_range', message: 'x' }] }),
    });
    const user = userEvent.setup();
    renderPanel('/app/config', fake, { locale: 'fa' });
    // The retention card's own check, in Persian with Persian digits.
    let retention = await card('مدت نگهداری داده‌ها');
    const unmatched = retention.getByRole('textbox', { name: 'پیام‌ها پس از لغو مچ' });
    await user.clear(unmatched);
    await user.type(unmatched, '۹۹۹');
    await user.click(retention.getByRole('button', { name: 'ذخیره' }));
    const faRange = translate('fa', 'appConfig.error.range', { min: 1, max: 90 });
    expect(faRange).toContain('۹۰');
    expect(retention.getByText(faRange)).toBeTruthy();

    await user.selectOptions(screen.getByLabelText('زبان'), 'en');
    retention = await card('Data retention');
    expect(retention.getByText('Use a number from 1 to 90.')).toBeTruthy();
    expect(retention.queryByText(faRange)).toBeNull();
    expect(retention.getByRole<HTMLInputElement>('textbox', { name: 'Messages after an unmatch' }).value).toBe('999');

    // A refusal the API made at a field (out_of_range), then a switch back to Persian.
    let limits = await card('Limits per person');
    const swipes = limits.getByRole('textbox', { name: 'Swipes an hour' });
    await user.clear(swipes);
    await user.type(swipes, '700');
    await user.click(limits.getByRole('button', { name: 'Save' }));
    expect(await limits.findByText('Use a number from 10 to 50.')).toBeTruthy();
    await user.selectOptions(screen.getByLabelText('Language'), 'fa');
    limits = await card('محدودیت‌های هر کاربر');
    expect(limits.getByText(translate('fa', 'appConfig.error.range', { min: 10, max: 50 }))).toBeTruthy();
    expect(limits.queryByText('Use a number from 10 to 50.')).toBeNull();
    expect(limits.getByText(translate('fa', 'form.fixMarked'))).toBeTruthy();
    retention = await card('مدت نگهداری داده‌ها');
    expect(retention.getByText(faRange)).toBeTruthy();
  });

  it('reads in Persian, with Persian digits, and takes Persian digits typed', async () => {
    const puts: Call[] = [];
    const user = userEvent.setup();
    renderPanel('/app/config', api({ 'PUT /v1/admin/config/limits.rates': configSaved(puts) }), { locale: 'fa' });
    const limits = await card('محدودیت‌های هر کاربر');
    const swipes = limits.getByRole<HTMLInputElement>('textbox', {
      name: 'کشیدن کارت در ساعت',
    });
    expect(swipes.value).toBe('۶۰۰');
    expect(limits.getByText('۶۰ تا ۱۲۰۰')).toBeTruthy();
    await user.clear(swipes);
    await user.type(swipes, '۹۰۰');
    await user.click(limits.getByRole('button', { name: 'ذخیره' }));
    await waitFor(() => expect((puts[0]?.body as { value: { swipes_per_hour: number } } | undefined)?.value.swipes_per_hour).toBe(900));
  });
});

describe('the review accounts card', () => {
  it('is drawn for a role granted auth.review_accounts only (config.* does not cover it)', async () => {
    signInAs(ADMIN);
    const fake = api();
    renderPanel('/app/config', fake);
    await card('Maintenance');
    expect(screen.queryByText('Review accounts', { selector: '[data-slot="card-title"]' })).toBeNull();
    expect(fake.of('GET /v1/admin/review-accounts')).toHaveLength(0);
  });

  it('lists a label, the last two digits and when each was added', async () => {
    renderPanel('/app/config', api({ 'GET /v1/admin/review-accounts': () => REVIEW_LIST }));
    const review = await card('Review accounts');
    expect(await review.findByText('Play review')).toBeTruthy();
    expect(review.getByText(/^Ends in 23 · Added Dec 1, 2026/)).toBeTruthy();
    expect(review.getByText('No label')).toBeTruthy();
  });

  it('adds with a code of the sign-in code\'s length shown in the form only, then starts again with a new one', async () => {
    const posts: Call[] = [];
    const fake = api({
      'POST /v1/admin/review-accounts': (call) => {
        posts.push(call);
        return { ...REVIEW_LIST, items: [{ id: 'ffeeddccbbaa', label: 'Play review', tail: '00', addedAt: '2026-12-15T09:00:00.000Z' }] };
      },
    });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const review = await card('Review accounts');
    expect(await review.findByText('No review accounts.')).toBeTruthy();
    const code = review.getByRole<HTMLInputElement>('textbox', { name: 'Code' });
    expect(code.value).toMatch(/^[0-9]{6}$/);
    const shown = code.value;
    // Checked before sending: the number's form, the code's length, a label.
    await user.click(review.getByRole('button', { name: 'Add' }));
    expect(review.getByText('Enter the number in international form, with + and the country code.')).toBeTruthy();
    expect(review.getByText('Enter a label of up to 40 characters.')).toBeTruthy();
    await user.clear(code);
    await user.type(code, '12345');
    await user.type(review.getByRole('textbox', { name: 'Phone number' }), '+1 415 555 0100');
    await user.type(review.getByRole('textbox', { name: 'Label' }), 'Play review');
    await user.click(review.getByRole('button', { name: 'Add' }));
    expect(review.getByText('The code is 6 digits.')).toBeTruthy();
    expect(posts).toHaveLength(0);
    await user.clear(code);
    await user.type(code, shown);
    await user.click(review.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.body).toEqual({ phone: '+1 415 555 0100', code: shown, label: 'Play review' });
    expect(await screen.findByText('Review account added. Its code is not shown again.')).toBeTruthy();
    expect(await review.findByText(/^Ends in 00/)).toBeTruthy();
    // The form starts again: no number, no label, and a code the reviewer was not given.
    expect(review.getByRole<HTMLInputElement>('textbox', { name: 'Phone number' }).value).toBe('');
    expect(review.getByRole<HTMLInputElement>('textbox', { name: 'Label' }).value).toBe('');
    expect(review.getByRole<HTMLInputElement>('textbox', { name: 'Code' }).value).toMatch(/^[0-9]{6}$/);
  });

  it('shows a number someone signs in with, and one listed already, at the number', async () => {
    let answer: [number, unknown] = problem(409, 'conflict', { reason: 'phone_in_use' });
    const fake = api({ 'POST /v1/admin/review-accounts': () => answer });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const review = await card('Review accounts');
    await user.type(await review.findByRole('textbox', { name: 'Phone number' }), '+14155550100');
    await user.type(review.getByRole('textbox', { name: 'Label' }), 'QA');
    await user.click(review.getByRole('button', { name: 'Add' }));
    expect(await review.findByText('Someone signs in with this number. Use a number of its own.')).toBeTruthy();
    answer = problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '/phone', code: 'already_listed', message: 'x' }] });
    await user.click(review.getByRole('button', { name: 'Add' }));
    expect(await review.findByText('This number is a review account already.')).toBeTruthy();
  });

  it('removes one after its confirmation', async () => {
    const deletes: Call[] = [];
    const fake = api({
      'GET /v1/admin/review-accounts': () => REVIEW_LIST,
      'DELETE /v1/admin/review-accounts/a1b2c3d4e5f6': (call) => {
        deletes.push(call);
        return { ...REVIEW_LIST, items: REVIEW_LIST.items.slice(1) };
      },
    });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const review = await card('Review accounts');
    const row = (await review.findByText('Play review')).closest('li')!;
    await user.click(within(row).getByRole('button', { name: 'Remove' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Remove Play review?')).toBeTruthy();
    expect(deletes).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(deletes).toHaveLength(1));
    await waitFor(() => expect(review.queryByText('Play review')).toBeNull());
  });
});
