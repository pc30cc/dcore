import { SOCIAL_LIMITS, type AdminSocialPlan, type AdminSocialSettings, type AdminSocialStats, type AdminUserSocial } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { marketer, VERSION } from './growthFixtures';
import { page } from './moderationFixtures';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, type Handler } from './panel';
import { ADMIN, personApi, readOnlyAdmin, SARA } from './userFixtures';

/**
 * `/growth/social`: the settings (a save sends every value with the version
 * read; the bounds, the labels and the tiles template are checked before
 * asking; a refusal lands at its field; a change meanwhile reloads; a new
 * purpose can be taken away until saved; the map's preview loads the
 * template's zoom-1 tiles; plans on or off with their limits; read-only
 * without `campaigns.write`), the counts of the last days, the area's
 * navigation and audit link, and a person's social mode on their page with
 * the clearing of the line and the removal of a plan.
 */

beforeEach(() => {
  resetPanel();
  signInAs(marketer);
});

/** Text with its isolated values' marks taken out. */
const bare = (text: string | null | undefined) => (text ?? '').replace(/[\u2066-\u2069]/g, '');
const textOf = (text: string) => (_content: string, element: Element | null) =>
  element !== null && bare(element.textContent) === text && Array.from(element.children).every((child) => bare(child.textContent) !== text);

function settingsOf(overrides: Partial<AdminSocialSettings> = {}): AdminSocialSettings {
  return {
    version: VERSION,
    enabled: false,
    purposes: [
      { id: 1, enabled: true, label: { en: 'Coffee', fa: 'قهوه', tr: 'Kahve' } },
      { id: 2, enabled: false, label: { en: 'Walks' } },
    ],
    map: null,
    dailyWaves: 50,
    listRadiusKm: 25,
    plans: { enabled: false, maxOpen: 3, dailyRequests: 20 },
    ...overrides,
  };
}

function statsOf(from: string, to: string, now: AdminSocialStats['now'] = { members: 12, onMap: 9, at: '2026-12-10T10:00:00.000Z' }): AdminSocialStats {
  return {
    from,
    to,
    days: [
      { day: from, members: null, waves: 3, chats: 0, plans: 1, requests: 0, accepted: 0 },
      { day: to, members: 11, waves: 7, chats: 2, plans: 2, requests: 5, accepted: 3 },
    ],
    totals: { waves: 10, chats: 2, plans: 3, requests: 5, accepted: 3 },
    now,
  };
}

function api(handlers: Record<string, Handler> = {}) {
  return fakeApi({
    'GET /v1/admin/social/settings': () => settingsOf(),
    'GET /v1/admin/social/stats': (call) => statsOf(call.query.from!, call.query.to!),
    ...handlers,
  });
}

const save = () => screen.getByRole('button', { name: 'Save changes' });
const field = (name: string) => screen.getByRole<HTMLInputElement>('textbox', { name });
const TILES = 'https://{s}.tiles.test/{z}/{x}/{y}.png';

describe('the social mode settings', () => {
  it('shows the settings and saves every value with the version read', async () => {
    const fake = api({ 'PUT /v1/admin/social/settings': (call) => settingsOf({ ...(call.body as object), version: 'ccccccccccccccccccccc3' }) });
    const user = userEvent.setup();
    renderPanel('/growth/social', fake);
    expect(await screen.findByRole('heading', { level: 1, name: 'Social mode' })).toBeTruthy();
    expect((await screen.findByRole<HTMLInputElement>('textbox', { name: 'Waves a day per person' })).value).toBe('50');
    expect(screen.getAllByRole<HTMLInputElement>('textbox', { name: 'Label in فارسی' })[0]!.value).toBe('قهوه');
    expect((save() as HTMLButtonElement).disabled).toBe(true);
    // No map yet: its fields are not shown.
    expect(screen.queryByRole('textbox', { name: 'Tiles address' })).toBeNull();

    await user.click(screen.getByRole('switch', { name: 'Social mode on' }));
    await user.click(screen.getByRole('switch', { name: 'Purpose 2 offered' }));
    await user.click(screen.getByRole('switch', { name: 'Map on' }));
    await user.type(field('Tiles address'), TILES.replace(/[{[]/g, '$&$&'));
    await user.type(field('Attribution'), '© Map data');
    await user.clear(field('Waves a day per person'));
    await user.type(field('Waves a day per person'), '30');
    await user.click(save());
    await waitFor(() => expect(fake.of('PUT /v1/admin/social/settings')).toHaveLength(1));
    expect(fake.of('PUT /v1/admin/social/settings')[0]!.body).toEqual({
      baseVersion: VERSION,
      enabled: true,
      purposes: [
        { id: 1, enabled: true, label: { en: 'Coffee', fa: 'قهوه', tr: 'Kahve' } },
        { id: 2, enabled: true, label: { en: 'Walks' } },
      ],
      map: { tiles: TILES, attribution: '© Map data', maxZoom: 17 },
      dailyWaves: 30,
      listRadiusKm: 25,
      plans: { enabled: false, maxOpen: 3, dailyRequests: 20 },
    });
    expect(await screen.findByText('Social mode settings saved.')).toBeTruthy();
  });

  it('turns plans on with their limits, and checks the limits before asking', async () => {
    const fake = api({ 'PUT /v1/admin/social/settings': (call) => settingsOf({ ...(call.body as object), version: 'ccccccccccccccccccccc3' }) });
    const user = userEvent.setup();
    renderPanel('/growth/social', fake);
    expect((await screen.findByRole<HTMLInputElement>('textbox', { name: 'Open plans per host' })).value).toBe('3');
    expect(field('Requests to join a day per person').value).toBe('20');
    expect(screen.getByText('Plans are off: the app hides them. Chats opened by accepted requests stay as they are.')).toBeTruthy();
    await user.click(screen.getByRole('switch', { name: 'Plans on' }));
    expect(screen.getByText('People in social mode can post plans and ask to join others’ plans.')).toBeTruthy();
    await user.clear(field('Open plans per host'));
    await user.type(field('Open plans per host'), String(SOCIAL_LIMITS.plansMaxOpenMax + 1));
    await user.click(save());
    expect(await screen.findByText(`Use a number from ${SOCIAL_LIMITS.plansMaxOpenMin} to ${SOCIAL_LIMITS.plansMaxOpenMax}.`)).toBeTruthy();
    expect(field('Open plans per host').getAttribute('aria-invalid')).toBe('true');
    expect(fake.of('PUT /v1/admin/social/settings')).toHaveLength(0);
    await user.clear(field('Open plans per host'));
    await user.type(field('Open plans per host'), '5');
    await user.clear(field('Requests to join a day per person'));
    await user.type(field('Requests to join a day per person'), '40');
    await user.click(save());
    await waitFor(() => expect(fake.of('PUT /v1/admin/social/settings')).toHaveLength(1));
    expect((fake.of('PUT /v1/admin/social/settings')[0]!.body as { plans: unknown }).plans).toEqual({ enabled: true, maxOpen: 5, dailyRequests: 40 });
    expect(await screen.findByText('Social mode settings saved.')).toBeTruthy();
  });

  it('places a refusal of a plan limit at its field', async () => {
    const fake = api({
      'PUT /v1/admin/social/settings': () => problem(400, 'validation_failed', { errors: [{ pointer: '/plans/dailyRequests', code: 'too_big', message: 'too big' }] }),
    });
    const user = userEvent.setup();
    renderPanel('/growth/social', fake);
    await user.click(await screen.findByRole('switch', { name: 'Plans on' }));
    await user.click(save());
    expect(await screen.findByText(`Use a number from ${SOCIAL_LIMITS.planRequestsMin} to ${SOCIAL_LIMITS.planRequestsMax}.`)).toBeTruthy();
    expect(field('Requests to join a day per person').getAttribute('aria-invalid')).toBe('true');
  });

  it('adds a purpose with the next free number, asks for a label, and takes it away again until saved', async () => {
    const fake = api({ 'PUT /v1/admin/social/settings': (call) => settingsOf({ ...(call.body as object), version: 'ccccccccccccccccccccc3' }) });
    const user = userEvent.setup();
    renderPanel('/growth/social', fake);
    await screen.findByRole('textbox', { name: 'Waves a day per person' });
    // A saved purpose cannot be removed, only turned off.
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Add a purpose' }));
    const added = screen.getByRole('group', { name: 'Purpose 3' });
    await user.click(save());
    expect(await within(added).findByText('Give this purpose a label in at least one language.')).toBeTruthy();
    expect(fake.of('PUT /v1/admin/social/settings')).toHaveLength(0);

    await user.click(within(added).getByRole('button', { name: 'Remove' }));
    expect(screen.queryByRole('group', { name: 'Purpose 3' })).toBeNull();
    expect((save() as HTMLButtonElement).disabled).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Add a purpose' }));
    await user.type(within(screen.getByRole('group', { name: 'Purpose 3' })).getByRole('textbox', { name: 'Label in English' }), '  Games ');
    await user.click(save());
    await waitFor(() => expect(fake.of('PUT /v1/admin/social/settings')).toHaveLength(1));
    const body = fake.of('PUT /v1/admin/social/settings')[0]!.body as { purposes: unknown[] };
    expect(body.purposes.at(-1)).toEqual({ id: 3, enabled: true, label: { en: 'Games' } });
  });

  it('checks the bounds, the template and an offered purpose before asking, and places a refusal of the server at its field', async () => {
    const fake = api({
      'GET /v1/admin/social/settings': () => settingsOf({ enabled: true, purposes: [{ id: 1, enabled: true, label: { en: 'Coffee' } }] }),
      'PUT /v1/admin/social/settings': () => problem(400, 'validation_failed', { errors: [{ pointer: '/listRadiusKm', code: 'too_big', message: 'too big' }] }),
    });
    const user = userEvent.setup();
    renderPanel('/growth/social', fake);
    const waves = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Waves a day per person' });
    await user.clear(waves);
    await user.type(waves, '0');
    await user.click(screen.getByRole('switch', { name: 'Purpose 1 offered' }));
    await user.click(screen.getByRole('switch', { name: 'Map on' }));
    await user.type(field('Tiles address'), 'http://tiles.test/a.png');
    await user.click(save());
    expect(await screen.findByText(`Use a number from ${SOCIAL_LIMITS.dailyWavesMin} to ${SOCIAL_LIMITS.dailyWavesMax}.`)).toBeTruthy();
    expect(screen.getByText('Offer at least one purpose while social mode is on.')).toBeTruthy();
    expect(screen.getByText('Use an https address with the zoom, column and row marks once each.')).toBeTruthy();
    expect(screen.getByText(textOf(`Write the attribution, at most ${SOCIAL_LIMITS.attributionMax} characters.`))).toBeTruthy();
    expect(waves.getAttribute('aria-invalid')).toBe('true');
    expect(fake.of('PUT /v1/admin/social/settings')).toHaveLength(0);

    await user.clear(waves);
    await user.type(waves, '40');
    await user.click(screen.getByRole('switch', { name: 'Purpose 1 offered' }));
    await user.click(screen.getByRole('switch', { name: 'Map on' }));
    await user.click(save());
    await waitFor(() => expect(fake.of('PUT /v1/admin/social/settings')).toHaveLength(1));
    expect((fake.of('PUT /v1/admin/social/settings')[0]!.body as { map: unknown }).map).toBeNull();
    expect(await screen.findByText(`Use a number from ${SOCIAL_LIMITS.listRadiusMinKm} to ${SOCIAL_LIMITS.listRadiusMaxKm}.`)).toBeTruthy();
    expect(field('Nearby list radius (km)').getAttribute('aria-invalid')).toBe('true');
  });

  it('previews the map from the template, the attribution on it, and says when the template cannot be read', async () => {
    const fake = api({ 'GET /v1/admin/social/settings': () => settingsOf({ map: { tiles: TILES, attribution: '© Map data', maxZoom: 18 } }) });
    const user = userEvent.setup();
    renderPanel('/growth/social', fake);
    expect((await screen.findByRole<HTMLInputElement>('textbox', { name: 'Closest zoom' })).value).toBe('18');
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    const preview = screen.getByRole('figure', { name: 'Map preview' });
    expect(Array.from(preview.querySelectorAll('img'), (img) => img.getAttribute('src'))).toEqual([
      'https://a.tiles.test/1/0/0.png',
      'https://a.tiles.test/1/1/0.png',
      'https://a.tiles.test/1/0/1.png',
      'https://a.tiles.test/1/1/1.png',
    ]);
    expect(within(preview).getByText('© Map data')).toBeTruthy();
    await user.clear(field('Tiles address'));
    await user.type(field('Tiles address'), 'https://tiles.test/no-marks.png');
    expect(screen.queryByRole('figure', { name: 'Map preview' })).toBeNull();
    expect(screen.getByText('Enter a valid tiles address to see a preview.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Hide the preview' }));
    expect(screen.queryByText('Enter a valid tiles address to see a preview.')).toBeNull();
  });

  it('reloads settings saved meanwhile', async () => {
    let version = VERSION;
    const fake = api({
      'GET /v1/admin/social/settings': () => settingsOf({ version, listRadiusKm: version === VERSION ? 25 : 40 }),
      'PUT /v1/admin/social/settings': () => {
        version = 'ddddddddddddddddddddd4';
        return problem(409, 'conflict', { reason: 'settings_changed' });
      },
    });
    const user = userEvent.setup();
    renderPanel('/growth/social', fake);
    const radius = await screen.findByRole('textbox', { name: 'Nearby list radius (km)' });
    await user.clear(radius);
    await user.type(radius, '10');
    await user.click(save());
    expect(await screen.findByText('Someone else saved these settings. The page shows theirs now.')).toBeTruthy();
    await waitFor(() => expect(field('Nearby list radius (km)').value).toBe('40'));
  });

  it('is read-only without campaigns.write', async () => {
    signInAs(adminWith(['campaigns.read'], ['custom']));
    renderPanel('/growth/social', api());
    expect(await screen.findByText('Read only')).toBeTruthy();
    expect((await screen.findByRole('textbox', { name: 'Waves a day per person' })).matches(':disabled')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add a purpose' })).toBeNull();
  });
});

describe('the social mode counts', () => {
  it('shows the people now, each day newest first and the totals', async () => {
    const fake = api();
    renderPanel('/growth/social', fake);
    const total = await screen.findByText('Total');
    expect(within(total.closest('tr')!).getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['Total', '—', '10', '2', '3', '5', '3']);
    const table = total.closest('table')!;
    expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['Day', 'People', 'Waves', 'Chats opened', 'Plans posted', 'Requests to join', 'Requests accepted']);
    const rows = within(total.closest('tbody')!).getAllByRole('row');
    expect(rows.map((row) => within(row).getAllByRole('cell').slice(1).map((cell) => cell.textContent))).toEqual([
      ['—', '10', '2', '3', '5', '3'],
      ['11', '7', '2', '2', '5', '3'],
      ['—', '3', '0', '1', '0', '0'],
    ]);
    const query = fake.of('GET /v1/admin/social/stats')[0]!.query;
    expect(Date.parse(`${query.to}T00:00:00Z`) - Date.parse(`${query.from}T00:00:00Z`)).toBe(29 * 86_400_000);
  });

  it('says so before the first count', async () => {
    renderPanel('/growth/social', api({ 'GET /v1/admin/social/stats': (call) => statsOf(call.query.from!, call.query.to!, null) }));
    expect(await screen.findByText('Not counted yet: the map is counted every 5 minutes while social mode is on.')).toBeTruthy();
  });

  it('names the people now with their numbers', async () => {
    renderPanel('/growth/social', api());
    const line = await screen.findByText((_content, element) => element?.tagName === 'P' && bare(element.textContent).startsWith('12 people in social mode now, 9 of them on the map'));
    expect(line).toBeTruthy();
  });

  it('asks for the range chosen', async () => {
    const fake = api();
    const user = userEvent.setup();
    renderPanel('/growth/social', fake);
    await screen.findByText('Total');
    await user.click(screen.getByRole('radio', { name: '7 days' }));
    const span = () => {
      const query = fake.of('GET /v1/admin/social/stats').at(-1)!.query;
      return Date.parse(`${query.to}T00:00:00Z`) - Date.parse(`${query.from}T00:00:00Z`);
    };
    await waitFor(() => expect(span()).toBe(6 * 86_400_000));
  });
});

describe('social mode in the navigation and the audit log', () => {
  it('is a growth page for a reader of the growth pages, and no page for support', async () => {
    renderPanel('/growth/social', api());
    await screen.findByRole('heading', { level: 1, name: 'Social mode' });
    const nav = screen.getAllByRole('navigation', { name: 'Sections' })[0]!;
    expect(within(nav).getByRole('link', { name: 'Social mode' }).getAttribute('href')).toBe('/growth/social');

    resetPanel();
    signInAs(readOnlyAdmin);
    const fake = api();
    renderPanel('/growth/social', fake);
    expect((await screen.findAllByText('No access')).length).toBeGreaterThan(0);
    expect(fake.calls.filter((call) => call.path.startsWith('/v1/admin/social'))).toHaveLength(0);
  });

  it('names it in Persian', async () => {
    renderPanel('/growth/social', api(), { locale: 'fa' });
    expect(await screen.findByRole('heading', { level: 1, name: 'حالت اجتماعی' })).toBeTruthy();
    expect(await screen.findByRole('switch', { name: 'حالت اجتماعی روشن' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: '۷ روز' })).toBeTruthy();
  });

  it('links a settings row of the audit log to the page, and words a cleared line and a removed plan', async () => {
    signInAs(adminWith(['audit.read', 'campaigns.read'], ['custom']));
    const rows = () =>
      page([
        { id: '3', at: '2026-12-10T09:00:00.000Z', admin: { id: '9', displayName: 'Staff Admin' }, action: 'social.plan_remove', targetType: 'user', targetRef: SARA, ip: null, detail: { planId: '7001', before: { status: 1 }, reason: 'offensive' } },
        { id: '2', at: '2026-12-10T08:00:00.000Z', admin: { id: '9', displayName: 'Staff Admin' }, action: 'user.social_line_clear', targetType: 'user', targetRef: SARA, ip: null, detail: { before: { length: 18 }, reason: 'contact_details' } },
        { id: '1', at: '2026-12-10T07:00:00.000Z', admin: { id: '9', displayName: 'Staff Admin' }, action: 'social.settings', targetType: 'config', targetRef: null, ip: null, detail: { key: 'social.settings', before: {}, after: {} } },
      ]);
    renderPanel('/system/audit', fakeApi({ 'GET /v1/admin/audit': rows, 'GET /v1/admin/audit/admins': () => ({ items: [] }) }));
    const link = await screen.findByRole('link', { name: 'social.settings' });
    expect(link.getAttribute('href')).toBe('/growth/social');
    expect(within(link.closest('tr')!).getByText('Social mode settings changed')).toBeTruthy();
    expect(screen.getAllByText('Social line cleared').filter((element) => element.closest('tr') !== null)).toHaveLength(1);
    expect(screen.getAllByText('Social plan removed').filter((element) => element.closest('tr') !== null)).toHaveLength(1);
  });
});

describe('a person’s social mode on their page', () => {
  const social = (overrides: Partial<AdminUserSocial> = {}): AdminUserSocial => ({
    profile: { on: true, purposes: [1, 2], line: 'Call me at 0912…', onMap: true, updatedAt: '2026-12-09T10:00:00.000Z' },
    listed: true,
    wavesSent: 6,
    wavesReceived: 4,
    plans: [],
    ...overrides,
  });
  const plan = (overrides: Partial<AdminSocialPlan> = {}): AdminSocialPlan => ({
    id: '7001',
    purpose: 1,
    title: 'Coffee by the river',
    note: 'Bring a book',
    startsAt: '2026-12-12T16:00:00.000Z',
    createdAt: '2026-12-10T09:00:00.000Z',
    capacity: 4,
    going: 2,
    status: 'open',
    pending: 1,
    requests: 5,
    ...overrides,
  });
  const userApi = (handlers: Record<string, Handler> = {}) => personApi({ [`GET /v1/admin/users/${SARA}/social`]: () => social(), 'GET /v1/admin/social/settings': () => settingsOf(), ...handlers });
  const card = async () => (await screen.findByRole('heading', { name: 'Social mode' })).closest('section')!;

  it('shows a reader of people the mode, the line and the waves, the purposes by number without the growth pages', async () => {
    signInAs(readOnlyAdmin);
    const fake = userApi();
    renderPanel(`/users/${SARA}`, fake);
    expect(await screen.findByText('Call me at 0912…')).toBeTruthy();
    const section = await card();
    expect(within(section).getByText('On')).toBeTruthy();
    expect(within(section).getByText(textOf('Purpose 1 and Purpose 2'))).toBeTruthy();
    expect(within(section).getByText('6')).toBeTruthy();
    expect(within(section).getByText('4')).toBeTruthy();
    // Clearing is users.edit's.
    expect(within(section).queryByRole('button', { name: 'Clear the line' })).toBeNull();
    // They host no plan, so none is spoken of.
    expect(within(section).queryByText('Plans hosted')).toBeNull();
    expect(fake.of('GET /v1/admin/social/settings')).toHaveLength(0);
  });

  it('lists the plans the person hosts, with their status and numbers, for a reader of people without removing', async () => {
    signInAs(readOnlyAdmin);
    renderPanel(
      `/users/${SARA}`,
      userApi({
        [`GET /v1/admin/users/${SARA}/social`]: () =>
          social({ plans: [plan(), plan({ id: '7000', title: 'Old walk', note: undefined, status: 'removed', removeReason: 'offensive', going: 0, pending: 0, requests: 1 })] }),
      }),
    );
    const section = await card();
    expect(await within(section).findByRole('heading', { name: 'Plans hosted' })).toBeTruthy();
    const open = (await within(section).findByText('Coffee by the river')).closest('li')!;
    expect(within(open).getByText('Open')).toBeTruthy();
    expect(within(open).getByText('Bring a book')).toBeTruthy();
    expect(bare(within(open).getByText((_content, element) => element?.tagName === 'P' && bare(element.textContent).startsWith('Starts ')).textContent)).toMatch(/\. Going: 2 of 4\. Requests: 5, waiting: 1\.$/);
    const removed = within(section).getByText('Old walk').closest('li')!;
    expect(within(removed).getByText('Removed')).toBeTruthy();
    expect(within(removed).getByText(textOf('Removed by the team: Offensive language'))).toBeTruthy();
    expect(within(section).queryByRole('button', { name: 'Remove the plan' })).toBeNull();
  });

  it('has no card for a person who never touched social mode; one who only got a wave reads “Never opened”', async () => {
    signInAs(readOnlyAdmin);
    const never = userApi({ [`GET /v1/admin/users/${SARA}/social`]: () => social({ profile: null, listed: false, wavesSent: 0, wavesReceived: 0 }) });
    const { unmount } = renderPanel(`/users/${SARA}`, never);
    await screen.findByRole('heading', { name: 'About them' });
    await waitFor(() => expect(never.of(`GET /v1/admin/users/${SARA}/social`).length).toBeGreaterThan(0));
    expect(screen.queryByRole('heading', { name: 'Social mode' })).toBeNull();
    unmount();
    resetPanel();
    signInAs(readOnlyAdmin);
    renderPanel(`/users/${SARA}`, userApi({ [`GET /v1/admin/users/${SARA}/social`]: () => social({ profile: null, listed: false, wavesSent: 0, wavesReceived: 1 }) }));
    const section = await card();
    expect(within(section).getByText('Never opened')).toBeTruthy();
    expect(within(section).queryByText('Line')).toBeNull();
  });

  it('says that social mode could not be read, instead of looking like they never touched it', async () => {
    signInAs(readOnlyAdmin);
    renderPanel(`/users/${SARA}`, userApi({ [`GET /v1/admin/users/${SARA}/social`]: () => problem(500, 'internal') }));
    const section = (await screen.findByRole('heading', { name: 'Social mode' }, { timeout: 8_000 })).closest('section')!;
    expect(within(section).getByRole('button', { name: 'Try again' })).toBeTruthy();
  }, 15_000);

  it('clears the line with the reason the person is given', async () => {
    signInAs(adminWith([...ADMIN, 'campaigns.read'], ['admin']));
    const fake = userApi({
      [`POST /v1/admin/users/${SARA}/social/clear-line`]: () => ({
        social: social({ profile: { on: true, purposes: [1, 2], line: null, onMap: true, updatedAt: '2026-12-10T10:00:00.000Z', lineRejectReason: 'contact_details' } }),
        sideEffects: 'done',
      }),
    });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, fake);
    expect(await screen.findByText('Call me at 0912…')).toBeTruthy();
    const section = await card();
    expect(await within(section).findByText(textOf('Coffee and Walks'))).toBeTruthy();
    await user.click(within(section).getByRole('button', { name: 'Clear the line' }));
    const dialog = await screen.findByRole('dialog', { name: 'Clear the social line of Sara Ahmadi' });
    await user.click(within(dialog).getByRole('button', { name: 'Clear the line' }));
    expect(await within(dialog).findByText('Required.')).toBeTruthy();
    expect(fake.of(`POST /v1/admin/users/${SARA}/social/clear-line`)).toHaveLength(0);
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Reason' }), 'contact_details');
    await user.click(within(dialog).getByRole('button', { name: 'Clear the line' }));
    await waitFor(() => expect(fake.of(`POST /v1/admin/users/${SARA}/social/clear-line`)).toHaveLength(1));
    expect(fake.of(`POST /v1/admin/users/${SARA}/social/clear-line`)[0]!.body).toEqual({ reason: 'contact_details' });
    expect(await screen.findByText('Line cleared.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Call me at 0912…')).toBeNull());
    expect(within(section).getByText(textOf('Cleared by the team: Contact details or links'))).toBeTruthy();
    expect(within(section).queryByRole('button', { name: 'Clear the line' })).toBeNull();
  });

  it('removes an open plan with the reason its host is given; an ended one has no removal', async () => {
    signInAs(adminWith([...ADMIN, 'campaigns.read'], ['admin']));
    const fake = userApi({
      [`GET /v1/admin/users/${SARA}/social`]: () => social({ plans: [plan(), plan({ id: '6999', title: 'Past picnic', note: undefined, status: 'ended' })] }),
      [`POST /v1/admin/users/${SARA}/social/plans/7001/remove`]: () => ({
        social: social({ plans: [plan({ status: 'removed', removeReason: 'offensive' }), plan({ id: '6999', title: 'Past picnic', note: undefined, status: 'ended' })] }),
        sideEffects: 'done',
      }),
    });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, fake);
    const section = await card();
    const item = (await within(section).findByText('Coffee by the river')).closest('li')!;
    expect(within(within(section).getByText('Past picnic').closest('li')!).queryByRole('button', { name: 'Remove the plan' })).toBeNull();
    await user.click(within(item).getByRole('button', { name: 'Remove the plan' }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove this plan' });
    await user.click(within(dialog).getByRole('button', { name: 'Remove the plan' }));
    expect(await within(dialog).findByText('Required.')).toBeTruthy();
    expect(fake.of(`POST /v1/admin/users/${SARA}/social/plans/7001/remove`)).toHaveLength(0);
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Reason' }), 'offensive');
    await user.click(within(dialog).getByRole('button', { name: 'Remove the plan' }));
    await waitFor(() => expect(fake.of(`POST /v1/admin/users/${SARA}/social/plans/7001/remove`)).toHaveLength(1));
    expect(fake.of(`POST /v1/admin/users/${SARA}/social/plans/7001/remove`)[0]!.body).toEqual({ reason: 'offensive' });
    expect(await screen.findByText('Plan removed.')).toBeTruthy();
    const after = within(section).getByText('Coffee by the river').closest('li')!;
    await waitFor(() => expect(within(after).getByText('Removed')).toBeTruthy());
    expect(within(after).queryByRole('button', { name: 'Remove the plan' })).toBeNull();
  });
});
