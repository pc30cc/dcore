import type { AdminUserStats } from '@app/shared';
import { screen, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { adminWith, problem, renderPanel, resetPanel, signInAs } from './panel';
import { personApi, READ, readOnlyAdmin, SARA } from './userFixtures';

/**
 * The «Activity» part of a person's page: six figures that say how they
 * live in the app, each with its line; the rest behind three folds; a dash
 * for what the server could not read, the panel's digits, a skeleton while
 * it loads and a retry when it fails.
 */

const STATS = `GET /v1/admin/users/${SARA}/stats`;

function stats(overrides: Partial<AdminUserStats> = {}): AdminUserStats {
  return {
    likes: { received: 1234, superReceived: 12, windowDays: 30, givenToday: 7, superGivenThisWeek: 2 },
    matches: {
      total: 40,
      active: 9,
      bySource: { like: 25, superLike: 6, request: 4, itemLike: 3, social: 2 },
      ended: { byThem: 11, byOther: 8, byBlock: 5, byBanOrDeletion: 4, byAdmin: 3 },
    },
    requests: {
      sent: { pending: 1, accepted: 2, declined: 3, expired: 4, withdrawn: 5 },
      received: { pending: 6, accepted: 7, declined: 8, expired: 9, withdrawn: 10 },
      keptDays: 30,
    },
    conversations: { matches: 50, withMessages: 31, bothWrote: 20, startedByThem: 13, replyRate: 2 / 3 },
    ...overrides,
  };
}

const api = (answer: () => unknown = () => stats()) => personApi({ [STATS]: answer });

/** The figure under a label inside `scope`, and the line under it. */
function figure(label: string, scope: HTMLElement = screen.getByRole('tabpanel')): { value: string; sub: string } {
  const [dt] = within(scope).getAllByText(label, { selector: 'dt' });
  const [value, sub] = Array.from(dt!.parentElement!.querySelectorAll('dd'), (dd) => dd.textContent);
  return { value: value!, sub: sub ?? '' };
}

/** The six figures are drawn. */
const read = () => screen.findByText('Likes received', { selector: 'dt' });

/** A fold, opened by its heading, with its sides by their titles. */
async function fold(user: UserEvent, title: string) {
  const head = screen.getByRole('button', { name: new RegExp(`^${title}`) });
  await user.click(head);
  const body = document.getElementById(head.getAttribute('aria-controls')!)!;
  return { body, side: (name: string) => within(body).getByRole('heading', { name, level: 3 }).closest('section')! };
}

beforeEach(() => {
  resetPanel();
  signInAs(readOnlyAdmin);
});

describe('the activity of a person', () => {
  it('says in six figures how they live in the app, each with its line, and reads them when opened', async () => {
    const fake = api();
    const { router } = renderPanel(`/users/${SARA}`, fake);
    const user = userEvent.setup();
    const tab = await screen.findByRole('tab', { name: 'Activity' });
    expect(fake.of(STATS)).toHaveLength(0);
    await user.click(tab);
    await read();
    expect(router.state.location.search).toBe('?tab=activity');
    expect(fake.of(STATS).length).toBeGreaterThan(0);
    expect(figure('Likes received')).toEqual({ value: '1,234', sub: 'In the last 30 days' });
    expect(figure('Super likes received')).toEqual({ value: '12', sub: 'In the last 30 days' });
    expect(figure('All matches')).toEqual({ value: '40', sub: '9 are still matches' });
    expect(figure('Conversations')).toEqual({ value: '31', sub: 'Of the last 50 matches' });
    expect(figure('Answers')).toEqual({ value: '66.7%', sub: 'When others write first' });
    expect(figure('Likes given today')).toEqual({ value: '7', sub: 'And 2 super likes this week' });
    expect(within(screen.getByRole('tabpanel')).getAllByRole('term')).toHaveLength(6);
  });

  it('keeps how they matched, their messages before a match and who wrote first behind three folds, one open at a time', async () => {
    renderPanel(`/users/${SARA}?tab=activity`, api());
    await read();
    const user = userEvent.setup();
    const matches = await fold(user, 'Matches');
    expect(['Mutual like', 'Super like', 'Message before a match', 'Photo or prompt like', 'Social mode'].map((label) => figure(label, matches.side('How they were made')).value)).toEqual(['25', '6', '4', '3', '2']);
    expect(['They unmatched', 'The other one unmatched', 'One blocked the other', 'An account was closed', 'The team ended it'].map((label) => figure(label, matches.side('How they ended')).value)).toEqual(['11', '8', '5', '4', '3']);

    const requests = await fold(user, 'Messages before a match');
    expect(screen.queryByRole('heading', { name: 'How they ended' })).toBeNull();
    const states = ['Waiting', 'Accepted', 'Declined', 'Never answered', 'Withdrawn'];
    expect(states.map((label) => figure(label, requests.side('Sent')).value)).toEqual(['1', '2', '3', '4', '5']);
    expect(states.map((label) => figure(label, requests.side('Received')).value)).toEqual(['6', '7', '8', '9', '10']);
    expect(within(requests.body).getByText('Each is erased 30 days after its answer, so these are the recent ones.')).toBeTruthy();

    const talks = await fold(user, 'Conversations');
    expect(['Matches looked at', 'Both wrote', 'They wrote first'].map((label) => figure(label, talks.body).value)).toEqual(['50', '20', '13']);
    expect(within(talks.body).getByText('Only recent matches, and the messages still kept.')).toBeTruthy();
  });

  it('opens from the old address, and words one day and one match in the singular', async () => {
    renderPanel(
      `/users/${SARA}?tab=stats`,
      api(() =>
        stats({
          likes: { received: 1, superReceived: 0, windowDays: 1, givenToday: 0, superGivenThisWeek: 0 },
          matches: { ...stats().matches, active: 1 },
          requests: { ...stats().requests, keptDays: 1 },
        }),
      ),
    );
    expect(await screen.findByRole('tab', { name: 'Activity', selected: true })).toBeTruthy();
    await read();
    expect(figure('Likes received').sub).toBe('In the last 1 day');
    expect(figure('All matches').sub).toBe('1 is still a match');
    // Nothing super this week: the line says since when «today» is.
    expect(figure('Likes given today')).toEqual({ value: '0', sub: 'Since 03:30 in Tehran' });
    const requests = await fold(userEvent.setup(), 'Messages before a match');
    expect(within(requests.body).getByText('Each is erased 1 day after its answer, so these are the recent ones.')).toBeTruthy();
  });

  it('shows a skeleton while the figures load', async () => {
    let release: (value: unknown) => void = () => undefined;
    const answer = new Promise((resolve) => {
      release = resolve;
    });
    renderPanel(`/users/${SARA}?tab=activity`, api(() => answer));
    const panel = await screen.findByRole('tabpanel');
    expect(panel.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(within(panel).getByText('Loading…')).toBeTruthy();
    expect(screen.queryByText('Likes received')).toBeNull();
    release(stats());
    await read();
    expect(panel.querySelector('[aria-busy="true"]')).toBeNull();
  });

  it('says why a read failed, and reads again on Try again', async () => {
    let fail = true;
    const fake = api(() => (fail ? problem(500, 'internal', { requestId: 'req-1' }) : stats()));
    renderPanel(`/users/${SARA}?tab=activity`, fake);
    const user = userEvent.setup();
    const retry = await screen.findByRole('button', { name: 'Try again' }, { timeout: 5_000 });
    expect(screen.queryByText('Likes received')).toBeNull();
    fail = false;
    await user.click(retry);
    await read();
    expect(fake.of(STATS).length).toBeGreaterThanOrEqual(2);
  });

  it('shows a dash for a figure the server could not read, and for answers with nothing to answer', async () => {
    renderPanel(
      `/users/${SARA}?tab=activity`,
      api(() =>
        stats({
          likes: { received: 0, superReceived: 0, windowDays: 30, givenToday: null, superGivenThisWeek: null },
          conversations: { matches: 2, withMessages: 1, bothWrote: 0, startedByThem: 1, replyRate: null },
        }),
      ),
    );
    await read();
    expect(figure('Likes given today')).toEqual({ value: '—', sub: 'Since 03:30 in Tehran' });
    // A zero stays a zero: only null is a dash.
    expect(figure('Likes received').value).toBe('0');
    expect(figure('Answers')).toEqual({ value: '—', sub: 'Nobody wrote to them first yet' });
  });

  it('writes Persian digits and Persian words in fa', async () => {
    renderPanel(`/users/${SARA}`, api(), { locale: 'fa' });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'فعالیت' }));
    await screen.findByText('لایک\u200cهای دریافتی', { selector: 'dt' });
    expect(figure('لایک\u200cهای دریافتی')).toEqual({ value: '۱٬۲۳۴', sub: 'در ۳۰ روز گذشته' });
    expect(figure('جواب می‌دهد').value).toBe('۶۶٫۷٪');
    await fold(user, 'مچ‌ها');
    // No Latin digit anywhere in the tab.
    expect(screen.getByRole('tabpanel').textContent).not.toMatch(/[0-9]/);
  });

  it('shows the way to the private chats only to a role that may open them, saying it is written down', async () => {
    signInAs(adminWith([...READ, 'users.chats']));
    const { unmount } = renderPanel(`/users/${SARA}?tab=activity`, api());
    const door = await screen.findByRole('link', { name: /^Private chats/ });
    expect(door.getAttribute('href')).toBe(`/users/${SARA}/chats`);
    expect(door.textContent).toContain('is written down');
    unmount();
    resetPanel();
    signInAs(readOnlyAdmin);
    renderPanel(`/users/${SARA}?tab=activity`, api());
    await read();
    expect(screen.queryByRole('link', { name: /^Private chats/ })).toBeNull();
  });

  it('is not reached without users.read: the page itself is refused and nothing is read', async () => {
    signInAs(adminWith(['reports.read']));
    const fake = api();
    renderPanel(`/users/${SARA}?tab=activity`, fake);
    expect(await screen.findByText('No access')).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Activity' })).toBeNull();
    expect(fake.of(STATS)).toHaveLength(0);
  });
});
