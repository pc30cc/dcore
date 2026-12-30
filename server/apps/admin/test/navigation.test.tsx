import { screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { placesOf } from '../src/lib/sections';
import { adminWith, fakeApi, menuLinks, pagesOfOpenPlace, renderPanel, resetPanel, signInAs } from './panel';
import { adminOf, SEEDED_ROLES, signInRole } from './roles';
import { chatPass, detail, SARA } from './userFixtures';

/**
 * The panel's menu for each seeded role: the places it finds and the pages
 * in them, `/moderation`, which opens the first review page the role may
 * open, and a person's private chats, which only two roles may open.
 */

/** What is judged every day first, a person whole before all; the seldom pages at the end. */
const REVIEW = ['moderation/people', 'moderation/photos', 'moderation/videos', 'moderation/faces', 'moderation/texts', 'moderation/reports', 'moderation/appeals', 'moderation/profiles', 'moderation/terms', 'moderation/device-bans', 'moderation/holds'];
const CONTROL = ['control', 'control/brakes', 'control/changes'];
const LOOK = ['content/pictures', 'content/i18n', 'app/appearance', 'app/brand'];
const PROFILES = ['content/fields', 'content/prompts', 'content/explore', 'content/collections', 'growth/deck', 'growth/referrals', 'growth/social', 'app/config'];
const SUPPORT = ['support', 'support/settings', 'content/help'];
const MONEY = ['revenue/plans', 'revenue/products', 'revenue/purchases', 'revenue/grants'];
const NEWS = ['growth/campaigns', 'growth/announcements'];
const STATS = ['stats', 'stats/now'];

const EXPECTED: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  superadmin: {
    today: [''],
    control: [...CONTROL, ...LOOK, ...PROFILES],
    review: REVIEW,
    people: ['users'],
    support: SUPPORT,
    money: MONEY,
    news: NEWS,
    stats: STATS,
    system: ['system/jobs', 'system/crashes', 'app/providers', 'hosts', 'system/admins', 'system/roles', 'system/audit', 'growth/flags'],
  },
  admin: {
    today: [''],
    control: [...CONTROL, ...LOOK, ...PROFILES],
    review: REVIEW,
    people: ['users'],
    support: SUPPORT,
    money: MONEY,
    news: NEWS,
    stats: STATS,
    system: ['system/audit', 'growth/flags'],
  },
  moderator: { today: [''], review: REVIEW, people: ['users'], stats: STATS },
  support: { today: [''], people: ['users'], support: ['support', 'support/settings'], stats: STATS },
  finance: { today: [''], people: ['users'], money: MONEY, stats: STATS },
  marketing: {
    today: [''],
    control: ['content/pictures', 'content/i18n', 'content/fields', 'content/prompts', 'content/collections', 'growth/referrals', 'growth/social'],
    support: ['content/help'],
    news: NEWS,
    stats: STATS,
  },
  analyst: { today: [''], stats: STATS },
};

/** The roles that may open a person's private chats. */
const CHATS: ReadonlySet<string> = new Set(['superadmin', 'admin']);
/** The roles that read people. */
const PEOPLE: ReadonlySet<string> = new Set(['superadmin', 'admin', 'moderator', 'support', 'finance']);
/** The roles that review, from «one person at a time» on. */
const REVIEWERS: ReadonlySet<string> = new Set(['superadmin', 'admin', 'moderator']);

// Every page answers empty: the test is about which pages are reachable.
const emptyApi = () =>
  fakeApi(
    Object.fromEntries(
      ['/v1/admin/moderation/people', '/v1/admin/moderation/photos', '/v1/admin/moderation/videos', '/v1/admin/moderation/faces', '/v1/admin/moderation/texts', '/v1/admin/reports', '/v1/admin/appeals', '/v1/admin/holds', '/v1/admin/banned-terms', '/v1/admin/device-bans', '/v1/admin/audit', '/v1/admin/users'].map(
        (path) => [`GET ${path}`, () => ({ items: [], nextCursor: null })],
      ),
    ),
  );

beforeEach(() => {
  resetPanel();
});

describe('the menu', () => {
  it('names a list for every seeded role', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual([...SEEDED_ROLES].sort());
  });

  it.each(SEEDED_ROLES)('gives a %s the places with a page for them, and their pages in order', (role) => {
    const found = placesOf(adminOf(role));
    expect(Object.fromEntries(found.map((place) => [place.key, place.sections.map((section) => section.path)]))).toEqual(EXPECTED[role]);
    // The places keep one order for everybody.
    expect(found.map((place) => place.key)).toEqual(Object.keys(EXPECTED[role]!));
  });

  it.each(SEEDED_ROLES)('shows a %s one line for each place, leading to its first page, while none of them is open', async (role) => {
    signInRole(role);
    renderPanel('/me/security', emptyApi());
    const lines = await menuLinks();
    expect(lines.map(([, href]) => href)).toEqual(Object.values(EXPECTED[role]!).map(([first]) => `/${first}`));
    expect(await pagesOfOpenPlace()).toEqual([]);
  });

  it('opens the place one is in, with its pages under it, the open one marked', async () => {
    signInRole('moderator');
    renderPanel('/moderation/reports', emptyApi());
    await screen.findByRole('heading', { level: 1, name: 'Reports' });
    expect((await pagesOfOpenPlace()).map(([, href]) => href)).toEqual(REVIEW.map((path) => `/${path}`));
    const nav = screen.getByRole('navigation', { name: 'Sections' });
    expect(within(nav).getByRole('link', { name: 'Review' }).getAttribute('aria-current')).toBe('true');
    const current = within(nav)
      .getAllByRole('link')
      .filter((link) => link.getAttribute('aria-current') === 'page');
    expect(current.map((link) => link.getAttribute('href'))).toEqual(['/moderation/reports']);
  });

  it('marks a place of a single page itself', async () => {
    signInRole('moderator');
    renderPanel('/users', emptyApi());
    await screen.findByRole('heading', { level: 1, name: 'People' });
    const nav = screen.getByRole('navigation', { name: 'Sections' });
    expect(within(nav).getByRole('link', { name: 'People' }).getAttribute('aria-current')).toBe('page');
    expect(await pagesOfOpenPlace()).toEqual([]);
  });

  it('speaks Persian', async () => {
    signInRole('moderator');
    renderPanel('/moderation/photos', emptyApi(), { locale: 'fa' });
    const nav = await screen.findByRole('navigation', { name: 'بخش‌ها' });
    for (const word of ['امروز', 'بررسی', 'آدم‌ها', 'آمار', 'آدم به آدم', 'عکس‌ها', 'شکایت‌ها', 'اعتراض‌ها', 'واژه‌های ممنوع', 'شماره‌ها و گوشی‌های مسدود']) expect(within(nav).getByText(word)).toBeTruthy();
  });
});

describe('the pages of a role', () => {
  it.each(SEEDED_ROLES)('opens the first review page a %s may open from /moderation', async (role) => {
    signInRole(role);
    const { router } = renderPanel('/moderation', emptyApi());
    if (REVIEWERS.has(role)) await waitFor(() => expect(router.state.location.pathname).toBe('/moderation/people'));
    else expect(await screen.findByText('No access')).toBeTruthy();
  });

  it.each(SEEDED_ROLES)('lets a %s to a person’s private chats only with users.chats (superadmin and admin)', async (role) => {
    const api = fakeApi({
      [`GET /v1/admin/users/${SARA}`]: () => detail(),
      [`GET /v1/admin/users/${SARA}/photos`]: () => ({ items: [] }),
      [`GET /v1/admin/users/${SARA}/chats/pass`]: () => chatPass(),
    });
    signInRole(role);
    const { unmount } = renderPanel(`/users/${SARA}/chats`, api);
    if (CHATS.has(role)) expect(await screen.findByRole('heading', { level: 1, name: 'Private chats' })).toBeTruthy();
    else expect(await screen.findByText('No access')).toBeTruthy();
    unmount();
    resetPanel();
    // The address of the tab they were before: theirs still, or the person's page for the others who read people.
    signInRole(role);
    const { router } = renderPanel(`/users/${SARA}?tab=chats`, api);
    if (CHATS.has(role)) await waitFor(() => expect(router.state.location.pathname).toBe(`/users/${SARA}/chats`));
    else expect(await (PEOPLE.has(role) ? screen.findByRole('tab', { name: 'Profile' }) : screen.findByText('No access'))).toBeTruthy();
    if (!CHATS.has(role)) expect(api.calls.filter((call) => call.path.includes('/chat'))).toHaveLength(0);
  });

  it('opens the reports first for a role that reads reports only', async () => {
    signInAs(adminWith(['reports.read', 'appeals.read']));
    const { router } = renderPanel('/moderation', emptyApi());
    await waitFor(() => expect(router.state.location.pathname).toBe('/moderation/reports'));
  });
});
