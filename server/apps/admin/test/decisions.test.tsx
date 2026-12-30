import { act, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Toaster } from '../src/components/layout/Toaster';
import { I18nProvider } from '../src/i18n/I18nProvider';
import { logout } from '../src/lib/auth';
import { decideLater, holdDecisions, sendDecision, sendDecisions, undo, undoLast, useCovered, useDecisions, type Decision } from '../src/lib/decisions';
import { ApiError, setFetchForTests } from '../src/lib/http';
import { heldToken, setAccessToken } from '../src/lib/session';
import { fakeApi, owner, problem, resetPanel, signInAs } from './panel';

/** The ten seconds after a press: nothing is sent early, twice or without a word. */

const flush = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const press = (decision: Partial<Decision> & { covers: string[] }) => {
  const send = vi.fn(decision.send ?? (() => Promise.resolve()));
  act(() => decideLater({ text: () => 'Photo approved', ...decision, send }));
  return send;
};
const watch = () => renderHook(() => ({ covered: [...useCovered()], waiting: useDecisions().map((it) => [it.state, ...it.covers].join(' ')) })).result;
const hide = (state: 'hidden' | 'visible') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
  document.dispatchEvent(new Event('visibilitychange'));
};

beforeEach(() => {
  resetPanel();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(document, 'visibilityState');
});

describe('the ten seconds after a press', () => {
  it('sends a decision when its time is over, once, and leaves its item out of the lists from the press on', async () => {
    const now = watch();
    const send = press({ covers: ['photo:1'] });
    expect(now.current.covered).toEqual(['photo:1']);
    await flush(9_900);
    expect(send).not.toHaveBeenCalled();
    await flush(200);
    expect(send).toHaveBeenCalledTimes(1);
    // A list read just before it was written would still hold it.
    expect(now.current).toEqual({ covered: ['photo:1'], waiting: [] });
    await flush(60_000);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('takes the last one back: nothing is sent, and its item is in the list again', async () => {
    const now = watch();
    const back = vi.fn();
    const first = press({ covers: ['photo:1'] });
    const second = press({ covers: ['photo:2'], onUndo: back });
    act(undoLast);
    expect(back).toHaveBeenCalledTimes(1);
    expect(now.current).toEqual({ covered: ['photo:1'], waiting: ['waiting photo:1'] });
    await flush(12_000);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
  });

  it('takes back the one a thing names, and leaves the others', async () => {
    const first = press({ covers: ['photo:1'] });
    const second = press({ covers: ['photo:2'] });
    act(() => undo('photo:1'));
    await flush(12_000);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('runs each by its own clock', async () => {
    const first = press({ covers: ['photo:1'] });
    await flush(6_000);
    const second = press({ covers: ['photo:2'] });
    await flush(4_100);
    expect([first.mock.calls.length, second.mock.calls.length]).toEqual([1, 0]);
    await flush(6_000);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('stands still while a finger is on «Undo», and leaves a moment after it', async () => {
    const send = press({ covers: ['photo:1'] });
    await flush(9_800);
    act(() => holdDecisions(true));
    await flush(30_000);
    expect(send).not.toHaveBeenCalled();
    act(() => holdDecisions(false));
    await flush(1_400);
    expect(send).not.toHaveBeenCalled();
    await flush(200);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the tab is hidden', () => hide('hidden')],
    ['the page is closed', () => window.dispatchEvent(new Event('pagehide'))],
  ])('sends everything at once when %s, and nothing twice', async (_what, leave) => {
    const first = press({ covers: ['photo:1'] });
    const second = press({ covers: ['photo:2'] });
    const sent = () => [first.mock.calls.length, second.mock.calls.length];
    act(leave);
    // Before any time passes: there may be no page left whose clock could run out.
    expect(sent()).toEqual([1, 1]);
    act(leave);
    await flush(20_000);
    expect(sent()).toEqual([1, 1]);
  });

  it('hides what was sent only while an older read may still bring it: whoever comes again later is in the lists', async () => {
    const now = watch();
    // A new profile sent back: the same person's next one has the same key.
    press({ covers: ['profile:u'] });
    await flush(10_100);
    expect(now.current).toEqual({ covered: ['profile:u'], waiting: [] });
    await flush(119_000);
    expect(now.current.covered).toEqual(['profile:u']);
    // Nobody presses anything meanwhile: it is over by itself.
    await flush(2_000);
    expect(now.current.covered).toEqual([]);
  });

  it('gives back what is to be judged again after all', async () => {
    const now = watch();
    press({ covers: ['photo:1', 'text:u'], send: () => Promise.resolve(['text:u']) });
    await act(() => sendDecisions());
    expect(now.current).toEqual({ covered: ['photo:1'], waiting: [] });
  });

  it('says in words that one could not be sent, and puts its item back', async () => {
    render(
      <I18nProvider>
        <Toaster />
      </I18nProvider>,
    );
    const now = watch();
    press({ covers: ['photo:1'], text: () => 'Photo of Sara approved', send: () => Promise.reject(new ApiError(0, 'network', 'offline')) });
    await act(() => sendDecisions());
    expect(screen.getByRole('status').textContent).toMatch(/“Photo of Sara approved” was not recorded and is waiting again/);
    expect(now.current).toEqual({ covered: [], waiting: [] });
  });

  it('sends what waits before the admin is signed out', async () => {
    const order: string[] = [];
    setFetchForTests(
      fakeApi({
        'POST /v1/admin/moderation/photos/1/approve': (call) => {
          order.push(`decision with ${call.authorization ?? 'nothing'}`);
          return { sideEffects: 'done' };
        },
        'POST /v1/admin/auth/logout': () => {
          order.push('sign-out');
          return undefined;
        },
      }).fetchFn,
    );
    signInAs(owner);
    press({ covers: ['photo:1'], send: async () => void (await sendDecision('/v1/admin/moderation/photos/1/approve', { from: 'review' })) });
    await act(() => logout());
    expect(order).toEqual(['decision with Bearer test-access-token', 'sign-out']);
  });
});

describe('one decision on its way', () => {
  const PATH = '/v1/admin/moderation/photos/1/approve';
  const answers = (answer: unknown) => {
    const seen: (RequestInit | undefined)[] = [];
    const api = fakeApi({ [`POST ${PATH}`]: () => answer });
    setFetchForTests(((input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(init);
      return api.fetchFn(input, init);
    }));
    signInAs(owner);
    return seen;
  };

  it('outlives the page it was pressed on (keepalive)', async () => {
    const seen = answers({ sideEffects: 'done' });
    await expect(sendDecision(PATH, { from: 'review' })).resolves.toBe(true);
    expect(seen[0]?.keepalive).toBe(true);
  });

  it('goes at once with a token about to run out: a new one would be asked for by a page that is gone', async () => {
    const sent: (string | null)[] = [];
    setFetchForTests(
      fakeApi({
        [`POST ${PATH}`]: (call) => {
          sent.push(call.authorization);
          return { sideEffects: 'done' };
        },
        'POST /v1/admin/auth/refresh': () => new Promise(() => undefined),
      }).fetchFn,
    );
    signInAs(owner);
    setAccessToken('old-token', new Date(Date.now() + 20_000).toISOString());
    void sendDecision(PATH, {});
    await flush();
    expect(sent).toEqual(['Bearer old-token']);
  });

  it('has a token that lives as long as it waits: one about to run out is renewed at the press', async () => {
    const api = fakeApi({
      'POST /v1/admin/auth/refresh': () => ({ accessToken: 'new-token', expiresAt: new Date(Date.now() + 600_000).toISOString() }),
      'GET /v1/admin/me': () => owner,
    });
    setFetchForTests(api.fetchFn);
    signInAs(owner);
    press({ covers: ['photo:1'] });
    await flush();
    expect(api.calls).toEqual([]);
    setAccessToken('old-token', new Date(Date.now() + 20_000).toISOString());
    press({ covers: ['photo:2'] });
    await flush();
    expect(api.of('POST /v1/admin/auth/refresh')).toHaveLength(1);
    expect(heldToken()).toBe('new-token');
  });

  it('takes another decision for an answer, words that changed for another look, and passes a failure on', async () => {
    answers(problem(409, 'conflict', { reason: 'already_decided' }));
    await expect(sendDecision(PATH, {})).resolves.toBe(true);
    answers(problem(404, 'not_found'));
    await expect(sendDecision(PATH, {})).resolves.toBe(true);
    answers(problem(409, 'conflict', { reason: 'stale' }));
    await expect(sendDecision(PATH, {})).resolves.toBe(false);
    answers(problem(503, 'unavailable'));
    await expect(sendDecision(PATH, {})).rejects.toBeInstanceOf(ApiError);
  });
});
