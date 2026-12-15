import type { AdminBannedTerm, AdminTermStarterResult } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { page } from './moderationFixtures';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs } from './panel';

const writer = adminWith(['moderation.read', 'moderation.terms'], ['moderator']);
const readOnly = adminWith(['moderation.read'], ['support']);

function term(id: string, overrides: Partial<AdminBannedTerm> = {}): AdminBannedTerm {
  return {
    id,
    term: `term${id}`,
    match: 'word',
    severity: 'ask',
    scope: ['messages'],
    locale: 'en',
    active: true,
    createdAt: '2026-11-20T10:00:00.000Z',
    createdBy: { id: '4', displayName: 'Mina Mod' },
    ...overrides,
  };
}

function result(overrides: Partial<AdminTermStarterResult> = {}): AdminTermStarterResult {
  return { terms: [], skipped: 0, sideEffects: 'done', ...overrides };
}

/** The list answers what is stored: before the press, `before`; after it, `after`. */
function starterApi(answer: () => unknown, before: AdminBannedTerm[] = [], after: AdminBannedTerm[] = before) {
  let pressed = false;
  return fakeApi({
    'GET /v1/admin/banned-terms': () => page(pressed ? after : before),
    'POST /v1/admin/terms/starter': () => {
      pressed = true;
      return answer();
    },
  });
}

beforeEach(() => {
  resetPanel();
  signInAs(writer);
});

describe('the starter list on the banned terms page', () => {
  it('is offered to a writer', async () => {
    renderPanel('/moderation/terms', starterApi(() => result()));
    expect(await screen.findByText('No banned terms.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add starter list' })).toBeTruthy();
  });

  it('is not offered to a role without the terms permission', async () => {
    signInAs(readOnly);
    renderPanel('/moderation/terms', starterApi(() => result()));
    expect(await screen.findByText('No banned terms.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add starter list' })).toBeNull();
  });

  it('asks first, sends nothing when cancelled, then says how many were added and reloads the list', async () => {
    const added = [term('20', { term: 'idiot' }), term('21', { term: 'guaranteed profit', severity: 'flag', scope: ['about', 'prompts', 'messages'] })];
    const api = starterApi(() => result({ terms: added, skipped: 3 }), [], added);
    const user = userEvent.setup();
    renderPanel('/moderation/terms', api);
    await user.click(await screen.findByRole('button', { name: 'Add starter list' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Add the starter list?' });
    expect(within(confirm).getByText(/Terms already here stay as they are/)).toBeTruthy();
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(api.of('POST /v1/admin/terms/starter')).toHaveLength(0);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add starter list' }));

    await user.click(screen.getByRole('button', { name: 'Add starter list' }));
    await user.click(within(await screen.findByRole('alertdialog', { name: 'Add the starter list?' })).getByRole('button', { name: 'Add' }));
    const done = await screen.findByRole('dialog', { name: 'Starter list added' });
    expect(api.of('POST /v1/admin/terms/starter')).toHaveLength(1);
    expect(api.of('POST /v1/admin/terms/starter')[0]?.body).toBeUndefined();
    expect(within(done).getByText('2 terms added')).toBeTruthy();
    expect(within(done).getByText('3 were here already')).toBeTruthy();
    await user.click(within(done).getAllByRole('button', { name: 'Close' }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add starter list' })));
    // The list is read again and shows what was added.
    expect(await screen.findByText('idiot')).toBeTruthy();
    expect(screen.getByText('guaranteed profit')).toBeTruthy();
  });

  it('says so when nothing was missing, without reading the list again', async () => {
    const api = starterApi(() => result({ skipped: 120 }), [term('5', { term: 'idiot' })]);
    const user = userEvent.setup();
    renderPanel('/moderation/terms', api);
    await screen.findByText('idiot');
    const reads = api.of('GET /v1/admin/banned-terms').length;
    await user.click(screen.getByRole('button', { name: 'Add starter list' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Add' }));
    const none = await screen.findByRole('dialog', { name: 'Nothing to add' });
    expect(within(none).getByText('Every term of the starter list is here already.')).toBeTruthy();
    expect(within(none).queryByRole('listitem')).toBeNull();
    await user.click(within(none).getAllByRole('button', { name: 'Close' }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.of('GET /v1/admin/banned-terms')).toHaveLength(reads);
  });

  it('shows the problem and no result when the press fails (a second factor is needed)', async () => {
    const api = starterApi(() => problem(403, 'mfa_required'));
    const user = userEvent.setup();
    renderPanel('/moderation/terms', api);
    await user.click(await screen.findByRole('button', { name: 'Add starter list' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.of('POST /v1/admin/terms/starter')).toHaveLength(1);
  });

  it('writes the button and the result in Persian', async () => {
    const user = userEvent.setup();
    renderPanel('/moderation/terms', starterApi(() => result({ terms: [term('20')], skipped: 0 })), { locale: 'fa' });
    await user.click(await screen.findByRole('button', { name: 'افزودن فهرست آماده' }));
    await user.click(within(await screen.findByRole('alertdialog', { name: 'فهرست آماده افزوده شود؟' })).getByRole('button', { name: 'افزودن' }));
    const done = await screen.findByRole('dialog', { name: 'فهرست آماده افزوده شد' });
    expect(within(done).getByText('۱ واژه افزوده شد')).toBeTruthy();
  });

  it('writes the button and the question in Turkish', async () => {
    const user = userEvent.setup();
    renderPanel('/moderation/terms', starterApi(() => result()), { locale: 'tr' });
    await user.click(await screen.findByRole('button', { name: 'Hazır listeyi ekle' }));
    expect(await screen.findByRole('alertdialog', { name: 'Hazır liste eklensin mi?' })).toBeTruthy();
  });
});
