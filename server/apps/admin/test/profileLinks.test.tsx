import { expandGrants, type AdminUserDetail } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { configList, configSaved, v } from './appFixtures';
import { adminWith, fakeApi, renderPanel, resetPanel, signInAs, type Call, type Handler } from './panel';
import { ADMIN, detail, readOnlyAdmin, SARA } from './userFixtures';

/**
 * The profile links in the panel: the app settings' card (two switches
 * saved as one value with the version read; a missing row reads as both
 * on), and the person's page (the stored values as links that open in a
 * new tab, cleared by a holder of users.edit with a reason).
 */

const OWNER = adminWith(expandGrants(['*']), ['superadmin']);
const READER = adminWith(['config.read'], ['analyst']);

beforeEach(() => {
  resetPanel();
  signInAs(OWNER);
});

async function card(title: string) {
  const heading = await screen.findByText(title, { selector: '[data-slot="card-title"]' });
  return within(heading.closest<HTMLElement>('[data-slot="card"]')!);
}

function configApi(handlers: Record<string, Handler> = {}) {
  return fakeApi({
    'GET /v1/admin/config': configList(),
    'GET /v1/admin/moderation/profiles': () => ({ items: [], nextCursor: null }),
    ...handlers,
  });
}

describe('the profile links setting', () => {
  it('asks for the key and saves both switches with the version read', async () => {
    const puts: Call[] = [];
    const fake = configApi({ 'PUT /v1/admin/config/profile.links': configSaved(puts) });
    const user = userEvent.setup();
    renderPanel('/app/config', fake);
    const links = await card('Profile links');
    expect(fake.of('GET /v1/admin/config')[0]!.query['keys']!.split(',')).toContain('profile.links');
    const instagram = links.getByRole('switch', { name: 'Instagram' });
    expect(instagram.getAttribute('aria-checked')).toBe('true');
    expect(links.getByRole('switch', { name: 'Spotify' }).getAttribute('aria-checked')).toBe('true');
    await user.click(instagram);
    await user.click(links.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts[0]?.body).toEqual({ value: { instagram: false, spotify: true }, baseVersion: v('profile.links') }));
  });

  it('reads a missing value as both on', async () => {
    renderPanel(
      '/app/config',
      configApi({
        'GET /v1/admin/config': (call) => {
          const list = configList()(call);
          return { items: list.items.map((item) => (item.key === 'profile.links' ? { ...item, value: null } : item)) };
        },
      }),
    );
    const links = await card('Profile links');
    expect(links.getByRole('switch', { name: 'Instagram' }).getAttribute('aria-checked')).toBe('true');
    expect(links.getByRole('switch', { name: 'Spotify' }).getAttribute('aria-checked')).toBe('true');
  });

  it('is read only without config.write', async () => {
    signInAs(READER);
    renderPanel('/app/config', configApi());
    const links = await card('Profile links');
    expect(links.getByText('Read only')).toBeTruthy();
  });

  it('has its Persian and Turkish titles', async () => {
    renderPanel('/app/config', configApi(), { locale: 'fa' });
    expect(await card('لینک‌های پروفایل')).toBeTruthy();
    resetPanel();
    signInAs(OWNER);
    renderPanel('/app/config', configApi(), { locale: 'tr' });
    expect(await card('Profil bağlantıları')).toBeTruthy();
  });
});

describe('the profile links on a person’s page', () => {
  const withLinks = (links: { instagram: string | null; spotify: string | null }): AdminUserDetail => {
    const base = detail();
    return { ...base, profile: { ...base.profile!, links } };
  };

  const userApi = (user: AdminUserDetail, handlers: Record<string, Handler> = {}) =>
    fakeApi({
      [`GET /v1/admin/users/${SARA}`]: () => user,
      [`GET /v1/admin/users/${SARA}/photos`]: () => ({ items: [] }),
      [`GET /v1/admin/users/${SARA}/social`]: () => ({ profile: null, listed: false, wavesSent: 0, wavesReceived: 0, plans: [] }),
      ...handlers,
    });

  const section = async () => (await screen.findByRole('heading', { name: 'Profile links' })).closest('section')!;

  it('shows the stored values as links that open in a new tab, without a clear for a reader', async () => {
    signInAs(readOnlyAdmin);
    renderPanel(`/users/${SARA}`, userApi(withLinks({ instagram: 'sara.k_92', spotify: 'track:4uLU6hMCjMI75M1A2tKUQC' })));
    const links = within(await section());
    const instagram = links.getByRole('link', { name: '@sara.k_92' });
    expect(instagram.getAttribute('href')).toBe('https://instagram.com/sara.k_92');
    expect(instagram.getAttribute('target')).toBe('_blank');
    expect(instagram.getAttribute('rel')).toBe('noopener noreferrer');
    const spotify = links.getByRole('link', { name: 'track:4uLU6hMCjMI75M1A2tKUQC' });
    expect(spotify.getAttribute('href')).toBe('https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC');
    expect(spotify.getAttribute('rel')).toBe('noopener noreferrer');
    expect(links.queryByRole('button', { name: 'Clear' })).toBeNull();
  });

  it('is not drawn by an API that predates the links', async () => {
    signInAs(adminWith(ADMIN, ['admin']));
    renderPanel(`/users/${SARA}`, userApi(detail()));
    expect(await screen.findByText('I like mountains')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Profile links' })).toBeNull();
  });

  it('clears both with the reason, and offers nothing to clear when none is set', async () => {
    signInAs(adminWith(ADMIN, ['admin']));
    const fake = userApi(withLinks({ instagram: 'sara.k_92', spotify: null }), {
      [`POST /v1/admin/users/${SARA}/links/clear`]: () => ({ user: withLinks({ instagram: null, spotify: null }), sideEffects: 'done' }),
    });
    const user = userEvent.setup();
    renderPanel(`/users/${SARA}`, fake);
    const links = within(await section());
    expect(links.getAllByRole('link')).toHaveLength(1);
    expect(links.getByText('—')).toBeTruthy();
    await user.click(links.getByRole('button', { name: 'Clear' }));
    const dialog = await screen.findByRole('dialog', { name: 'Clear the profile links of Sara Ahmadi' });
    await user.click(within(dialog).getByRole('button', { name: 'Clear the links' }));
    expect(await within(dialog).findByText('Required.')).toBeTruthy();
    expect(fake.of(`POST /v1/admin/users/${SARA}/links/clear`)).toHaveLength(0);
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Reason' }), 'contact_details');
    await user.click(within(dialog).getByRole('button', { name: 'Clear the links' }));
    await waitFor(() => expect(fake.of(`POST /v1/admin/users/${SARA}/links/clear`)).toHaveLength(1));
    expect(fake.of(`POST /v1/admin/users/${SARA}/links/clear`)[0]!.body).toEqual({ reason: 'contact_details' });
    expect(await screen.findByText('Profile links cleared.')).toBeTruthy();
    const after = within(await section());
    await waitFor(() => expect(after.queryByRole('link')).toBeNull());
    expect(after.queryByRole('button', { name: 'Clear' })).toBeNull();
  });
});
