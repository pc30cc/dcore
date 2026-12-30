import type { AdminUserDetails } from '@app/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { ageOn, latestBirthDate } from '../src/lib/basics';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, type Handler } from './panel';
import { summaryOf } from './supportFixtures';
import { ADMIN, detail, emptyPhotos, moderatorAdmin, READ, SARA, summary } from './userFixtures';

beforeEach(() => {
  resetPanel();
  signInAs(moderatorAdmin);
});

/** The support role as seeded with 0063: it corrects birth dates and genders, and reads requests. */
const supportAdmin = adminWith([...READ, 'users.basics', 'support.read'], ['support']);

function details(overrides: Partial<AdminUserDetails> = {}): AdminUserDetails {
  return {
    preferences: {
      interestedIn: ['man', 'nonbinary'],
      ageMin: 24,
      ageMax: 35,
      maxDistanceKm: 40,
      wholeCountry: false,
      verifiedOnly: true,
      intents: ['serious'],
      activeWithinDays: 7,
      filters: [
        { key: 'height', label: { en: 'Height', fa: 'قد', tr: 'Boy' }, range: { min: 160, max: 185 }, unit: 'cm' },
        { key: 'smoking', label: { en: 'Smoking', fa: 'سیگار', tr: 'Sigara' }, options: [{ id: 1, label: { en: 'Never', fa: 'هرگز', tr: 'Asla' } }] },
      ],
      hiddenFilters: 0,
    },
    place: {
      home: { city: { en: 'Tehran', fa: 'تهران', tr: 'Tahran' }, country: 'IR', source: 'gps' },
      travel: { city: { en: 'Istanbul', fa: 'استانبول', tr: 'İstanbul' }, country: 'TR', until: '2026-12-20T10:00:00.000Z' },
    },
    fields: {
      items: [
        { id: 7, key: 'height', label: { en: 'Height', fa: 'قد', tr: 'Boy' }, kind: 'number', public: true, sensitive: false, number: 172, unit: 'cm' },
        { id: 8, key: 'religion', label: { en: 'Religion', fa: 'دین', tr: 'Din' }, kind: 'single', public: false, sensitive: true, options: [{ id: 3, label: { en: 'Other', fa: 'دیگر', tr: 'Diğer' } }] },
      ],
      hidden: 0,
    },
    settings: {
      incognito: false,
      hideAge: true,
      hideDistance: false,
      showOnline: true,
      showBirthday: false,
      acceptCalls: true,
      modeRomance: true,
      snoozed: false,
      template: 'default',
      notifications: { messages: true, matches: true, likes: false, calls: true, offers: false, previews: false },
      language: 'fa',
      distanceUnit: 'km',
      hiddenContacts: 3,
    },
    ...overrides,
  };
}

function pageApi(extra: Record<string, Handler> = {}) {
  return fakeApi({
    [`GET /v1/admin/users/${SARA}`]: () => detail(),
    [`GET /v1/admin/users/${SARA}/photos`]: () => emptyPhotos,
    [`GET /v1/admin/users/${SARA}/details`]: () => details(),
    ...extra,
  });
}

describe('the age rule of the correction', () => {
  it('counts full years in UTC, and the latest birth date is the account’s day 18 years earlier', () => {
    expect(ageOn('2008-03-01', new Date('2026-02-28T23:00:00.000Z'))).toBe(17);
    expect(ageOn('2008-03-01', new Date('2026-03-01T00:00:00.000Z'))).toBe(18);
    expect(latestBirthDate('2026-11-20T10:00:00.000Z')).toBe('2008-11-20');
    // 29 February of a year without one: the 28th.
    expect(latestBirthDate('2028-02-29T10:00:00.000Z')).toBe('2010-02-28');
  });
});

describe('correcting a birth date or a gender', () => {
  it('shows the age after the birth date, and "Correct" only to a role holding users.basics', async () => {
    renderPanel(`/users/${SARA}`, pageApi());
    await screen.findByRole('heading', { name: /Sara Ahmadi/ });
    expect(screen.getByText(new RegExp(`age ${ageOn('1995-03-01', new Date())}$`))).toBeTruthy();
    // The moderator role holds no users.basics.
    expect(screen.queryByRole('button', { name: 'Correct the birth date' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Correct the gender' })).toBeNull();
  });

  it('offers nothing on an account in onboarding or deleted', async () => {
    signInAs(supportAdmin);
    renderPanel(`/users/${SARA}`, pageApi({ [`GET /v1/admin/users/${SARA}`]: () => detail({ status: 'deleted', purgeAt: '2027-01-10T10:00:00.000Z' }) }));
    await screen.findByRole('heading', { name: /Sara Ahmadi/ });
    expect(screen.queryByRole('button', { name: 'Correct the birth date' })).toBeNull();
  });

  it('sends the new birth date with the reason and the support request picked, and shows the answer', async () => {
    signInAs(supportAdmin);
    const api = pageApi({
      [`GET /v1/admin/users/${SARA}/tickets`]: () => ({ items: [summaryOf('77', { subject: 'Wrong birth date' })], nextCursor: null }),
      [`PATCH /v1/admin/users/${SARA}/basics`]: () => ({ user: detail({ birthDate: '1994-05-06' }), sideEffects: 'done' }),
    });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, api);
    await user.click(await screen.findByRole('button', { name: 'Correct the birth date' }));
    const dialog = await screen.findByRole('dialog', { name: 'Correct the birth date of Sara Ahmadi' });
    // The date as it stands, the age it gives today under it.
    const date = within(dialog).getByLabelText('Birth date');
    expect((date as HTMLInputElement).value).toBe('1995-03-01');
    fireEvent.change(date, { target: { value: '1994-05-06' } });
    expect(within(dialog).getByText(`${ageOn('1994-05-06', new Date())} years old today`)).toBeTruthy();
    await user.type(within(dialog).getByLabelText('Reason (internal)'), 'Passport shown in the request.');
    const ticket = await within(dialog).findByRole('option', { name: /Wrong birth date/ });
    await user.selectOptions(within(dialog).getByLabelText(/Support request/), ticket);
    await user.click(within(dialog).getByRole('button', { name: 'Correct' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.of(`PATCH /v1/admin/users/${SARA}/basics`)[0]?.body).toEqual({ birthDate: '1994-05-06', reason: 'Passport shown in the request.', ticketId: '77' });
    expect(await screen.findByText(/^May 6, 1994/)).toBeTruthy();
  });

  it('refuses an under-age date, the same date, and a short reason before sending', async () => {
    signInAs(supportAdmin);
    const api = pageApi({ [`GET /v1/admin/users/${SARA}/tickets`]: () => ({ items: [], nextCursor: null }) });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, api);
    await user.click(await screen.findByRole('button', { name: 'Correct the birth date' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Reason (internal)'), 'ok');
    await user.click(within(dialog).getByRole('button', { name: 'Correct' }));
    expect(within(dialog).getByText('This is the value on file.')).toBeTruthy();
    expect(within(dialog).getByText('Write at least 3 characters.')).toBeTruthy();
    // 18 today but not on the day the account was made (2026-11-20).
    fireEvent.change(within(dialog).getByLabelText('Birth date'), { target: { value: '2008-11-21' } });
    await user.click(within(dialog).getByRole('button', { name: 'Correct' }));
    expect(within(dialog).getByText('With this date the person is under 18, today or on the day the account was made.')).toBeTruthy();
    expect(api.of(`PATCH /v1/admin/users/${SARA}/basics`)).toHaveLength(0);
  });

  it('puts the server’s refusals at their fields, and an account no longer editable in a toast', async () => {
    signInAs(supportAdmin);
    const answers: [number, unknown][] = [
      problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '/birthDate', code: 'under_age', message: 'under 18' }] }),
      problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '/ticketId', code: 'not_their_ticket', message: 'not theirs' }] }),
      problem(409, 'conflict', { reason: 'account_not_editable' }),
    ];
    const api = pageApi({
      [`GET /v1/admin/users/${SARA}/tickets`]: () => ({ items: [], nextCursor: null }),
      [`PATCH /v1/admin/users/${SARA}/basics`]: () => answers.shift(),
    });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, api);
    await user.click(await screen.findByRole('button', { name: 'Correct the birth date' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Birth date'), { target: { value: '1990-01-02' } });
    await user.type(within(dialog).getByLabelText('Reason (internal)'), 'Asked through support.');
    await user.click(within(dialog).getByRole('button', { name: 'Correct' }));
    expect(await within(dialog).findByText('With this date the person is under 18, today or on the day the account was made.')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Correct' }));
    expect(await within(dialog).findByText('That support request is not this person’s.')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Correct' }));
    expect(await screen.findByText('This account is in onboarding or deleted: its birth date and gender are not corrected.')).toBeTruthy();
    expect(api.of(`PATCH /v1/admin/users/${SARA}/basics`)).toHaveLength(3);
  });

  it('says when the support requests could not be read, and reads them again on Try again', async () => {
    signInAs(supportAdmin);
    // Every read fails (the panel tries again on its own first) until the person asks again.
    let up = false;
    const api = pageApi({
      [`GET /v1/admin/users/${SARA}/tickets`]: () => (up ? { items: [summaryOf('78', { subject: 'Gender change' })], nextCursor: null } : problem(500, 'internal')),
    });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, api);
    await user.click(await screen.findByRole('button', { name: 'Correct the birth date' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('Couldn’t load this person’s support requests.', {}, { timeout: 8_000 })).toBeTruthy();
    expect(within(dialog).getByLabelText<HTMLSelectElement>(/Support request/).disabled).toBe(true);
    up = true;
    await user.click(within(dialog).getByRole('button', { name: 'Try again' }));
    expect(await within(dialog).findByRole('option', { name: /Gender change/ })).toBeTruthy();
    expect(within(dialog).queryByText('Couldn’t load this person’s support requests.')).toBeNull();
  }, 15_000);

  it('corrects a gender, without the request picker for a role that does not read support', async () => {
    signInAs(adminWith([...ADMIN, 'users.basics'], ['admin']));
    const api = pageApi({ [`PATCH /v1/admin/users/${SARA}/basics`]: () => ({ user: detail({ gender: 'nonbinary' }), sideEffects: 'failed' }) });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, api);
    await user.click(await screen.findByRole('button', { name: 'Correct the gender' }));
    const dialog = await screen.findByRole('dialog', { name: 'Correct the gender of Sara Ahmadi' });
    expect(within(dialog).queryByLabelText(/Support request/)).toBeNull();
    await user.selectOptions(within(dialog).getByLabelText('Gender'), 'nonbinary');
    await user.type(within(dialog).getByLabelText('Reason (internal)'), 'Asked in the app’s support.');
    await user.click(within(dialog).getByRole('button', { name: 'Correct' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.of(`PATCH /v1/admin/users/${SARA}/basics`)[0]?.body).toEqual({ gender: 'nonbinary', reason: 'Asked in the app’s support.' });
    expect(await screen.findByText('Non-binary')).toBeTruthy();
    expect(api.of(`GET /v1/admin/users/${SARA}/tickets`)).toHaveLength(0);
  });
});

describe('the details tab', () => {
  it('reads the details when opened and shows each group, with names and never a point', async () => {
    const api = pageApi();
    const user = userEvent.setup();
    const { router } = renderPanel(`/users/${SARA}`, api);
    expect(api.of(`GET /v1/admin/users/${SARA}/details`)).toHaveLength(0);
    await user.click(await screen.findByRole('tab', { name: 'Details' }));
    expect(router.state.location.search).toBe('?tab=details');
    expect(await screen.findByText('Man and Non-binary')).toBeTruthy();
    expect(screen.getByText('Serious relationship')).toBeTruthy();
    expect(screen.getByText('The last 7 days')).toBeTruthy();
    expect(screen.getByText('Smoking')).toBeTruthy();
    expect(screen.getByText('Never')).toBeTruthy();
    expect(screen.getByText('Tehran')).toBeTruthy();
    expect(screen.getByText('The phone’s location')).toBeTruthy();
    expect(screen.getByText(/^Istanbul, Türkiye until/)).toBeTruthy();
    expect(screen.getByText('Religion')).toBeTruthy();
    expect(screen.getByText('Sensitive')).toBeTruthy();
    expect(screen.getByText('Previews on the lock screen')).toBeTruthy();
    expect(screen.getByText('Kilometres')).toBeTruthy();
    expect(screen.getByText('The default')).toBeTruthy();
    expect(screen.queryByText(/not shown to your role/)).toBeNull();
  });

  it('counts the answers the role may not read, and says when nothing is stored yet', async () => {
    signInAs(adminWith(READ, ['support']));
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, pageApi({ [`GET /v1/admin/users/${SARA}/details`]: () => details({ preferences: null, place: { home: null, travel: null }, fields: { items: [], hidden: 2 } }) }));
    await user.click(await screen.findByRole('tab', { name: 'Details' }));
    expect(await screen.findByText('2 private or sensitive answers are not shown to your role.')).toBeTruthy();
    expect(screen.getByText('No preferences set yet.')).toBeTruthy();
    expect(screen.getByText('No place stored yet.')).toBeTruthy();
    expect(screen.getByText('No field answered.')).toBeTruthy();
  });

  it('counts the filters on private or sensitive fields the role may not read, and says none only when there are none at all', async () => {
    signInAs(adminWith(READ, ['support']));
    const user = userEvent.setup();
    const base = details();
    renderPanel(
      `/users/${SARA}`,
      pageApi({ [`GET /v1/admin/users/${SARA}/details`]: () => details({ preferences: { ...base.preferences!, filters: [], hiddenFilters: 1 } }) }),
    );
    await user.click(await screen.findByRole('tab', { name: 'Details' }));
    expect(await screen.findByText('1 filter on a private or sensitive field is not shown to your role.')).toBeTruthy();
    const filters = screen.getByText('Advanced filters').closest('div')!;
    expect(within(filters).queryByText('None')).toBeNull();
  });

  /** The value of a settings row, found by its label. */
  const rowOf = (label: string) => screen.getByText(label).closest('div')!.querySelector('dd')!.textContent;

  it('says how many phone numbers the person hides from, in the panel’s digits', async () => {
    const base = details();
    const user = userEvent.setup();
    for (const [locale, tab, label, count, shown] of [
      ['en', 'Details', 'Hidden from people they know', 1, '1 number'],
      ['fa', 'جزئیات', 'پنهان از آشناها', 3, '۳ شماره'],
      ['tr', 'Ayrıntılar', 'Tanıdıklardan gizlenme', 0, '0 numara'],
    ] as const) {
      resetPanel();
      signInAs(moderatorAdmin);
      const view = renderPanel(`/users/${SARA}`, pageApi({ [`GET /v1/admin/users/${SARA}/details`]: () => details({ settings: { ...base.settings, hiddenContacts: count } }) }), { locale });
      await user.click(await screen.findByRole('tab', { name: tab }));
      await screen.findByText(label);
      expect(rowOf(label), locale).toBe(shown);
      view.unmount();
    }
  });

  it('names the template a person chose: the default, a template by its name, matching the phone’s dark mode', async () => {
    const base = details();
    const user = userEvent.setup();
    for (const [template, shown] of [
      ['default', 'The default'],
      ['neon', 'Dark'],
      ['white', 'White'],
      ['system', 'Match the phone’s dark mode'],
    ] as const) {
      resetPanel();
      signInAs(moderatorAdmin);
      const view = renderPanel(`/users/${SARA}`, pageApi({ [`GET /v1/admin/users/${SARA}/details`]: () => details({ settings: { ...base.settings, template } }) }));
      await user.click(await screen.findByRole('tab', { name: 'Details' }));
      await screen.findByText('App template');
      expect(rowOf('App template'), template).toBe(shown);
      view.unmount();
    }
  });

  it('names the system choice in Persian and Turkish as the app does', async () => {
    const base = details();
    const user = userEvent.setup();
    for (const [locale, tab, label, shown] of [
      ['fa', 'جزئیات', 'قالب برنامه', 'هماهنگ با حالت تیره\u200cی گوشی'],
      ['tr', 'Ayrıntılar', 'Uygulama şablonu', 'Telefonun koyu temasına uy'],
    ] as const) {
      resetPanel();
      signInAs(moderatorAdmin);
      const view = renderPanel(`/users/${SARA}`, pageApi({ [`GET /v1/admin/users/${SARA}/details`]: () => details({ settings: { ...base.settings, template: 'system' } }) }), { locale });
      await user.click(await screen.findByRole('tab', { name: tab }));
      await screen.findByText(label);
      expect(rowOf(label), locale).toBe(shown);
      view.unmount();
    }
  });

  it('writes Persian digits and names in Persian', async () => {
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, pageApi(), { locale: 'fa' });
    await user.click(await screen.findByRole('tab', { name: 'جزئیات' }));
    expect(await screen.findByText('تهران')).toBeTruthy();
    const panel = screen.getByRole('tabpanel');
    expect(panel.textContent).toContain('۲۴');
    expect(panel.textContent).toContain('۱۷۲');
    expect(panel.textContent).toContain('۷ روز گذشته');
    expect(panel.textContent).not.toMatch(/[0-9]/);
  });
});

describe('the search by device', () => {
  it('sends a device id with by: device and shows each account with the device’s last use', async () => {
    const api = fakeApi({
      'GET /v1/admin/users': () => ({ items: [summary('aaaaaaaaaaaaa')], nextCursor: null }),
      'POST /v1/admin/users/search': () => ({
        items: [
          { ...summary('bbbbbbbbbbbbb', { name: 'Owner Person' }), matchedBy: 'device', device: { id: '123456789', lastUsedAt: '2026-12-01T10:00:00.000Z' } },
          { ...summary('ccccccccccccc', { name: 'Twin Person' }), matchedBy: 'device', device: { id: '123456790', lastUsedAt: '2026-11-20T10:00:00.000Z' } },
        ],
      }),
    });
    const user = userEvent.setup();
    renderPanel('/users', api);
    await screen.findByText('Person aaa');
    const form = screen.getByRole('search');
    await user.selectOptions(within(form).getByRole('combobox', { name: 'Search by' }), 'device');
    // The device id's own hint (a phone's short one, the full one as the description).
    const box = within(form).getByRole('textbox', { name: 'Search' });
    expect(box.getAttribute('placeholder')).toBe('Device id');
    expect(box.getAttribute('aria-description')).toBe('A device id from a person’s Devices tab');
    await user.type(within(form).getByRole('textbox', { name: 'Search' }), '۱۲۳۴۵۶۷۸۹');
    await user.click(within(form).getByRole('button', { name: 'Search' }));
    expect(await screen.findByText('Owner Person')).toBeTruthy();
    expect(screen.getByText('Twin Person')).toBeTruthy();
    expect(screen.getAllByText('by device')).toHaveLength(2);
    expect(screen.getAllByText(/^device used /)).toHaveLength(2);
    expect(api.of('POST /v1/admin/users/search')[0]?.body).toEqual({ q: '123456789', by: 'device' });
    // Back to a person: no `by`.
    await user.selectOptions(within(form).getByRole('combobox', { name: 'Search by' }), 'person');
    await user.clear(within(form).getByRole('textbox', { name: 'Search' }));
    await user.type(within(form).getByRole('textbox', { name: 'Search' }), 'Sara');
    await user.click(within(form).getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(api.of('POST /v1/admin/users/search')).toHaveLength(2));
    expect(api.of('POST /v1/admin/users/search')[1]?.body).toEqual({ q: 'Sara' });
  });

  it('is not offered to a role without moderation.read', async () => {
    signInAs(adminWith(READ, ['support']));
    renderPanel('/users', fakeApi({ 'GET /v1/admin/users': () => ({ items: [summary('aaaaaaaaaaaaa')], nextCursor: null }) }));
    await screen.findByText('Person aaa');
    expect(within(screen.getByRole('search')).queryByRole('combobox')).toBeNull();
  });

  it('gives each device on the devices tab its id to copy', async () => {
    const user = userEvent.setup();
    renderPanel(
      `/users/${SARA}`,
      pageApi({
        [`GET /v1/admin/users/${SARA}/devices`]: () => ({
          items: [
            { id: '501', platform: 'android', store: 'bazaar', appVersion: 120, integrity: 'unknown', locale: 'fa', updatedAt: '2026-11-25T10:00:00.000Z', disabledAt: null, push: true, linked: [] },
            { id: '502', platform: 'ios', store: 'play', appVersion: 121, integrity: 'unknown', locale: 'fa', updatedAt: '2026-11-26T10:00:00.000Z', disabledAt: null, push: false, linked: [] },
          ],
        }),
      }),
    );
    await user.click(await screen.findByRole('tab', { name: 'Devices' }));
    expect(await screen.findByRole('button', { name: 'Copy ID 501' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy ID 502' })).toBeTruthy();
    expect(screen.getAllByText('Device id')).toHaveLength(2);
  });
});
