import type { AdminUserStats } from '@app/shared';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs } from './panel';
import { detail, readOnlyAdmin, SARA } from './userFixtures';

/**
 * The user page's «Stats» tab: four cards (likes, matches, message
 * requests, conversations), each figure with its line, a dash for what the
 * server could not read, the panel's digits, a skeleton while it loads and
 * a retry when it fails.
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

function api(answer: () => unknown = () => stats()) {
  return fakeApi({
    [`GET /v1/admin/users/${SARA}`]: () => detail(),
    [`GET /v1/admin/users/${SARA}/photos`]: () => ({ items: [] }),
    [STATS]: answer,
  });
}

/** A card, by its title. */
function card(title: string): HTMLElement {
  const heading = screen.getByRole('heading', { name: title, level: 2 });
  const section = heading.closest('section');
  if (!section) throw new Error(`no card ${title}`);
  return section;
}

/** The figure under a label inside `scope`, and the line under it. */
function figure(scope: HTMLElement, label: string): { value: string; sub: string } {
  const [dt] = within(scope).getAllByText(label, { selector: 'dt' });
  const [value, sub] = Array.from(dt!.parentElement!.querySelectorAll('dd'), (dd) => dd.textContent ?? '');
  return { value: value!, sub: sub ?? '' };
}

/** A group of figures inside a card, by its heading. */
function group(scope: HTMLElement, title: string): HTMLElement {
  const section = within(scope).getByRole('heading', { name: title, level: 3 }).closest('section');
  if (!section) throw new Error(`no group ${title}`);
  return section;
}

beforeEach(() => {
  resetPanel();
  signInAs(readOnlyAdmin);
});

describe('the user page stats tab', () => {
  it('is a tab for users.read, and reads the figures into four cards, each figure with its line', async () => {
    const fake = api();
    renderPanel(`/users/${SARA}`, fake);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Stats' }));
    await screen.findByRole('heading', { name: 'Likes', level: 2 });
    expect(fake.of(STATS).length).toBeGreaterThan(0);

    const likes = card('Likes');
    expect(figure(likes, 'Likes received')).toEqual({ value: '1,234', sub: 'Super likes included, last 30 days' });
    expect(figure(likes, 'Super likes received')).toEqual({ value: '12', sub: 'Last 30 days' });
    expect(figure(likes, 'Likes given today')).toEqual({ value: '7', sub: 'Since midnight UTC, super likes apart' });
    expect(figure(likes, 'Super likes given this week')).toEqual({ value: '2', sub: 'Since Monday UTC, from the weekly allowance only' });
    expect(within(likes).getByText('Likes given over a longer time are not kept anywhere.')).toBeTruthy();

    const matches = card('Matches');
    expect(figure(matches, 'All matches')).toEqual({ value: '40', sub: 'Active and ended, at any time' });
    expect(figure(matches, 'Active').value).toBe('9');
    const made = group(matches, 'How they were made');
    expect(['Mutual like', 'Super like', 'Message request', 'Photo or prompt like', 'Social mode'].map((label) => figure(made, label).value)).toEqual(['25', '6', '4', '3', '2']);
    const ended = group(matches, 'How they ended');
    expect(['Unmatched by this person', 'Unmatched by the other person', 'Block', 'Ban or deletion', 'Admin'].map((label) => figure(ended, label).value)).toEqual(['11', '8', '5', '4', '3']);
    expect(figure(ended, 'Block').sub).toBe('Ended when one blocked the other');

    const requests = card('Message requests');
    const statuses = ['Pending', 'Accepted', 'Declined', 'Expired', 'Withdrawn'];
    expect(statuses.map((label) => figure(group(requests, 'Sent'), label).value)).toEqual(['1', '2', '3', '4', '5']);
    expect(statuses.map((label) => figure(group(requests, 'Received'), label).value)).toEqual(['6', '7', '8', '9', '10']);
    expect(figure(group(requests, 'Sent'), 'Expired').sub).toBe('Not answered in time');
    expect(within(requests).getByText('Stored requests only: decided ones are deleted 30 days after the decision.')).toBeTruthy();

    const conversations = card('Conversations');
    expect(figure(conversations, 'Matches looked at')).toEqual({ value: '50', sub: 'The newest 50 matches of the last 90 days at most' });
    expect(figure(conversations, 'With messages').value).toBe('31');
    expect(figure(conversations, 'Both wrote').value).toBe('20');
    expect(figure(conversations, 'Started by this person')).toEqual({ value: '13', sub: 'This person wrote first' });
    expect(figure(conversations, 'Reply rate')).toEqual({ value: '66.7%', sub: 'Of those the other person started, the share this person answered' });
    expect(within(conversations).getByText(/^Stored messages only:/)).toBeTruthy();
  });

  it('opens from a deep link, and words one day and one match in the singular', async () => {
    renderPanel(
      `/users/${SARA}?tab=stats`,
      api(() => stats({ likes: { received: 1, superReceived: 0, windowDays: 1, givenToday: 0, superGivenThisWeek: 0 }, requests: { ...stats().requests, keptDays: 1 } })),
    );
    expect(await screen.findByRole('tab', { name: 'Stats', selected: true })).toBeTruthy();
    await screen.findByRole('heading', { name: 'Likes', level: 2 });
    expect(figure(card('Likes'), 'Likes received').sub).toBe('Super likes included, last 1 day');
    expect(within(card('Message requests')).getByText('Stored requests only: decided ones are deleted 1 day after the decision.')).toBeTruthy();
  });

  it('shows a skeleton while the figures load', async () => {
    let release: (value: unknown) => void = () => undefined;
    const answer = new Promise((resolve) => {
      release = resolve;
    });
    renderPanel(`/users/${SARA}?tab=stats`, api(() => answer));
    const panel = await screen.findByRole('tabpanel');
    expect(panel.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(within(panel).getByText('Loading…')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Likes', level: 2 })).toBeNull();
    release(stats());
    await screen.findByRole('heading', { name: 'Likes', level: 2 });
    expect(panel.querySelector('[aria-busy="true"]')).toBeNull();
  });

  it('says why a read failed, and reads again on Try again', async () => {
    let fail = true;
    const fake = api(() => (fail ? problem(500, 'internal', { requestId: 'req-1' }) : stats()));
    renderPanel(`/users/${SARA}?tab=stats`, fake);
    const user = userEvent.setup();
    const retry = await screen.findByRole('button', { name: 'Try again' }, { timeout: 5_000 });
    expect(screen.queryByRole('heading', { name: 'Likes', level: 2 })).toBeNull();
    fail = false;
    await user.click(retry);
    await screen.findByRole('heading', { name: 'Likes', level: 2 });
    expect(fake.of(STATS).length).toBeGreaterThanOrEqual(2);
  });

  it('shows a dash for a figure the server could not read, and for a reply rate with nothing to rate', async () => {
    renderPanel(
      `/users/${SARA}?tab=stats`,
      api(() =>
        stats({
          likes: { received: 0, superReceived: 0, windowDays: 30, givenToday: null, superGivenThisWeek: null },
          conversations: { matches: 2, withMessages: 1, bothWrote: 0, startedByThem: 1, replyRate: null },
        }),
      ),
    );
    await screen.findByRole('heading', { name: 'Likes', level: 2 });
    const likes = card('Likes');
    expect(figure(likes, 'Likes given today').value).toBe('—');
    expect(figure(likes, 'Super likes given this week').value).toBe('—');
    // A zero stays a zero: only null is a dash.
    expect(figure(likes, 'Likes received').value).toBe('0');
    expect(figure(card('Conversations'), 'Reply rate').value).toBe('—');
    expect(figure(card('Conversations'), 'Both wrote').value).toBe('0');
  });

  it('writes Persian digits and Persian words in fa', async () => {
    renderPanel(`/users/${SARA}`, api(), { locale: 'fa' });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'آمار' }));
    await screen.findByRole('heading', { name: 'لایک\u200cها', level: 2 });
    const likes = card('لایک\u200cها');
    expect(figure(likes, 'لایک\u200cهای دریافتی')).toEqual({ value: '۱٬۲۳۴', sub: 'با سوپرلایک\u200cها، در ۳۰ روز گذشته' });
    expect(figure(card('گفتگوها'), 'نرخ پاسخ').value).toBe('۶۶٫۷٪');
    expect(figure(card('گفتگوها'), 'مچ\u200cهای بررسی\u200cشده')).toEqual({ value: '۵۰', sub: 'حداکثر ۵۰ مچ تازه\u200cتر از ۹۰ روز گذشته' });
    // No Latin digit anywhere in the tab.
    expect(screen.getByRole('tabpanel').textContent).not.toMatch(/[0-9]/);
  });

  it('is not reached without users.read: the page itself is refused and nothing is read', async () => {
    signInAs(adminWith(['reports.read']));
    const fake = api();
    renderPanel(`/users/${SARA}?tab=stats`, fake);
    expect(await screen.findByText('No access')).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Stats' })).toBeNull();
    expect(fake.of(STATS)).toHaveLength(0);
  });
});
