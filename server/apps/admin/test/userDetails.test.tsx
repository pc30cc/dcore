import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { ageOn, latestBirthDate } from '../src/lib/basics';
import { adminWith, problem, renderPanel, resetPanel, signInAs, type Handler } from './panel';
import { summaryOf } from './supportFixtures';
import { ADMIN, detail, details, moderatorAdmin, personApi, READ, SARA } from './userFixtures';

/**
 * What a person says of themselves and chose in the app, on their profile:
 * whom they want to see, their answers, where they are, their settings; and
 * the correction of a birth date or a gender on their own request.
 */

beforeEach(() => {
  resetPanel();
  signInAs(moderatorAdmin);
});

/** The support role as seeded with 0063: it corrects birth dates and genders, and reads requests. */
const supportAdmin = adminWith([...READ, 'users.basics', 'support.read'], ['support']);

const pageApi = (extra: Record<string, Handler> = {}) => personApi(extra);

/** The value of a fact, by its name. */
const valueOf = (label: string) => screen.getByText((_, element) => element?.tagName === 'DT' && element.textContent === label).nextElementSibling;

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
  it('shows the birth date whole, the age in the head only, and "Correct" only to a role holding users.basics', async () => {
    const age = ageOn('1995-03-01', new Date());
    renderPanel(`/users/${SARA}`, pageApi({ [`GET /v1/admin/users/${SARA}`]: () => detail({ age }) }));
    const head = (await screen.findByRole('heading', { level: 1, name: /Sara Ahmadi/ })).closest('header')!;
    expect(valueOf('Birth date')?.textContent).toBe('Mar 1, 1995');
    expect(within(head).getByText(`age ${age} · Woman`)).toBeTruthy();
    expect(screen.getAllByText(new RegExp(`age ${age}`))).toHaveLength(1);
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
      [`GET /v1/admin/users/${SARA}`]: () => detail({ age: ageOn('1995-03-01', new Date()), city: { en: 'Shiraz' }, lastSeenAt: new Date(Date.now() - 3_600_000).toISOString() }),
      // A write's answer carries neither the age nor the city nor the last visit.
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
    await waitFor(() => expect(valueOf('Birth date')?.textContent).toContain('May 6, 1994'));
    // The head follows the corrected date, and keeps what was read before.
    const head = screen.getByRole('heading', { level: 1, name: /Sara Ahmadi/ }).closest('header')!;
    expect(head.textContent).toContain(`age ${ageOn('1994-05-06', new Date())} · Woman`);
    expect(head.textContent).toContain('Shiraz');
    expect(head.textContent).toContain('1 hour ago');
  });

  it('calls somebody without a name as every other sheet does, not by the letters of their id', async () => {
    signInAs(supportAdmin);
    const api = pageApi({ [`GET /v1/admin/users/${SARA}`]: () => detail({ name: null }), [`GET /v1/admin/users/${SARA}/tickets`]: () => ({ items: [], nextCursor: null }) });
    renderPanel(`/users/${SARA}`, api);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Correct the birth date' }));
    expect(await screen.findByRole('dialog', { name: 'Correct the birth date of No name yet' })).toBeTruthy();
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
    const api = pageApi({ [`PATCH /v1/admin/users/${SARA}/basics`]: () => ({ user: detail({ gender: 'man' }), sideEffects: 'failed' }) });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, api);
    await user.click(await screen.findByRole('button', { name: 'Correct the gender' }));
    const dialog = await screen.findByRole('dialog', { name: 'Correct the gender of Sara Ahmadi' });
    expect(within(dialog).queryByLabelText(/Support request/)).toBeNull();
    const genders = within(dialog).getByLabelText<HTMLSelectElement>('Gender');
    expect([...genders.options].map((option) => option.value)).toEqual(['woman', 'man']);
    await user.selectOptions(genders, 'man');
    await user.type(within(dialog).getByLabelText('Reason (internal)'), 'Asked in the app’s support.');
    await user.click(within(dialog).getByRole('button', { name: 'Correct' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.of(`PATCH /v1/admin/users/${SARA}/basics`)[0]?.body).toEqual({ gender: 'man', reason: 'Asked in the app’s support.' });
    await waitFor(() => expect(valueOf('Gender')?.textContent).toContain('Man'));
    expect(api.of(`GET /v1/admin/users/${SARA}/tickets`)).toHaveLength(0);
  });
});

describe('what they chose, on the profile', () => {
  it('stands with the profile, each group with names and never a point', async () => {
    const api = pageApi();
    renderPanel(`/users/${SARA}`, api);
    expect(await screen.findByRole('heading', { name: 'Who they want to see' })).toBeTruthy();
    expect(api.of(`GET /v1/admin/users/${SARA}/details`).length).toBeGreaterThan(0);
    expect(valueOf('Women or men')?.textContent).toBe('Man and Non-binary');
    expect(valueOf('Ages')?.textContent).toBe('24–35');
    expect(valueOf('Distance')?.textContent).toBe('Up to 40 km');
    expect(valueOf('Looking for')?.textContent).toBe('Serious relationship');
    expect(screen.getByText('In the last 7 days')).toBeTruthy();
    expect(valueOf('Smoking')?.textContent).toBe('Never');
    // A city by its name alone: no page names a country.
    expect(valueOf('Place')?.textContent).toBe('TehranThe phone’s location');
    expect(valueOf('Travelling to')?.textContent).toMatch(/^Istanbul.*Dec 20, 2026$/);
    expect(screen.queryByText(/Iran|Türkiye/)).toBeNull();
    // What others do not see stands apart, and says so.
    const kept = screen.getByRole('heading', { name: 'Others do not see these' }).parentElement!;
    expect(within(kept).getByText('Religion')).toBeTruthy();
    expect(within(kept).getByText('Sensitive')).toBeTruthy();
    expect(within(kept).queryByText('Height')).toBeNull();
    expect(screen.queryByText(/not shown to your role/)).toBeNull();
  });

  it('says where somebody comes from by the name of their city or province', async () => {
    const from = { id: 9, key: 'origin', label: { en: 'From', fa: 'اصالتاً اهل', tr: 'Aslen' }, kind: 'place' as const, public: true, sensitive: false };
    const place = { en: 'Shiraz', fa: 'شیراز', tr: 'Şiraz' };
    renderPanel(`/users/${SARA}`, pageApi({ [`GET /v1/admin/users/${SARA}/details`]: () => details({ fields: { items: [{ ...from, place }], hidden: 0 } }) }), { locale: 'fa' });
    await waitFor(() => expect(valueOf('اصالتاً اهل')?.textContent).toBe('شیراز'));
  });

  it('counts the answers the role may not read, and has no card for what is not there', async () => {
    signInAs(adminWith(READ, ['support']));
    renderPanel(`/users/${SARA}`, pageApi({ [`GET /v1/admin/users/${SARA}/details`]: () => details({ preferences: null, place: { home: null, travel: null }, fields: { items: [], hidden: 2 } }) }));
    expect(await screen.findByText('2 more private answers are not shown to your role.')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Who they want to see' })).toBeNull();
    for (const label of ['Place', 'Travelling to']) expect(screen.queryByText(label, { selector: 'dt' }), label).toBeNull();
  });

  it('counts the filters on private or sensitive fields the role may not read, never what they are', async () => {
    signInAs(adminWith(READ, ['support']));
    const base = details();
    renderPanel(
      `/users/${SARA}`,
      pageApi({ [`GET /v1/admin/users/${SARA}/details`]: () => details({ preferences: { ...base.preferences!, filters: [], hiddenFilters: 1 } }) }),
    );
    expect(await screen.findByText('1 more filter is on a private answer your role does not see.')).toBeTruthy();
    expect(screen.queryByText('Smoking')).toBeNull();
  });

  it('writes Persian digits and names in Persian', async () => {
    renderPanel(`/users/${SARA}`, pageApi(), { locale: 'fa' });
    await waitFor(() => expect(valueOf('موقعیت')?.textContent).toContain('تهران'));
    const panel = screen.getByRole('tabpanel');
    expect(panel.textContent).toContain('۲۴');
    expect(panel.textContent).toContain('۱۷۲');
    expect(panel.textContent).toContain('۷ روز گذشته');
    expect(panel.textContent).not.toMatch(/[0-9]/);
  });
});

describe('their settings in the app', () => {
  /** The settings, unfolded; the line of the fold is read first. */
  async function unfold(name: RegExp) {
    const fold = await screen.findByRole('button', { name });
    const line = fold.textContent;
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    await userEvent.setup().click(fold);
    return line;
  }

  it('are folded, and their line already says what hides somebody from the others', async () => {
    const base = details();
    const api = (settings: Partial<typeof base.settings>) => pageApi({ [`GET /v1/admin/users/${SARA}/details`]: () => details({ settings: { ...base.settings, ...settings } }) });
    const { unmount } = renderPanel(`/users/${SARA}`, api({}));
    expect(await unfold(/^Their settings in the app/)).toBe('Their settings in the appAge hidden and hidden from 3 numbers');
    expect(valueOf('Previews on the lock screen')?.textContent).toBe('Off');
    expect(valueOf('Distance unit')?.textContent).toBe('Kilometres');
    expect(valueOf('App template')?.textContent).toBe('The default');
    unmount();
    resetPanel();
    signInAs(moderatorAdmin);
    renderPanel(`/users/${SARA}`, api({ hideAge: false, hiddenContacts: 0 }));
    expect(await unfold(/^Their settings in the app/)).toBe('Their settings in the appNothing is hidden');
  });

  it('say how many phone numbers the person hides from, never whose, in the panel’s digits', async () => {
    const base = details();
    for (const [locale, fold, label, count, shown] of [
      ['en', /^Their settings in the app/, 'Hidden from people they know', 1, '1 number'],
      ['fa', /^تنظیماتش در اپ/, 'پنهان از آشناها', 3, '۳ شماره'],
      ['tr', /^Uygulamadaki ayarları/, 'Tanıdıklardan gizlenme', 0, 'Kimseden'],
    ] as const) {
      resetPanel();
      signInAs(moderatorAdmin);
      const view = renderPanel(`/users/${SARA}`, pageApi({ [`GET /v1/admin/users/${SARA}/details`]: () => details({ settings: { ...base.settings, hiddenContacts: count } }) }), { locale });
      await unfold(fold);
      expect(valueOf(label)?.textContent, locale).toBe(shown);
      view.unmount();
    }
  });

  it('name the template a person chose: the default, a template by its name, matching the phone’s dark mode', async () => {
    const base = details();
    for (const [locale, fold, label, template, shown] of [
      ['en', /^Their settings in the app/, 'App template', 'neon', 'Dark'],
      ['en', /^Their settings in the app/, 'App template', 'white', 'White'],
      ['en', /^Their settings in the app/, 'App template', 'system', 'Match the phone’s dark mode'],
      ['fa', /^تنظیماتش در اپ/, 'قالب اپ', 'system', 'هماهنگ با حالت تیره\u200cی گوشی'],
      ['tr', /^Uygulamadaki ayarları/, 'Uygulama şablonu', 'system', 'Telefonun koyu temasına uy'],
    ] as const) {
      resetPanel();
      signInAs(moderatorAdmin);
      const view = renderPanel(`/users/${SARA}`, pageApi({ [`GET /v1/admin/users/${SARA}/details`]: () => details({ settings: { ...base.settings, template } }) }), { locale });
      await unfold(fold);
      expect(valueOf(label)?.textContent, `${locale} ${template}`).toBe(shown);
      view.unmount();
    }
  });
});
