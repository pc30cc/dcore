import { describe, expect, it } from 'vitest';
import { healthOf } from '../src/lib/health';
import { shortMoney } from '../src/lib/money';
import { places } from '../src/lib/sections';
import { waitingIn, waitingNumber, waitingOf } from '../src/lib/waiting';
import { live, liveWaiting } from './statsFixtures';

/** What the frame and the first page work out of what the API says. */

describe('what waits', () => {
  const waiting = waitingIn(live());
  const place = (key: string) => places.find((it) => it.key === key)!;

  it('is counted by the page that deals with it, urgent where a person may be at risk or an answer is late', () => {
    expect(waiting.get('moderation/photos')).toEqual({ count: 37, more: false, urgent: false });
    expect(waiting.get('moderation/reports')).toEqual({ count: 23, more: false, urgent: true });
    expect(waiting.get('support')).toEqual({ count: 10000, more: true, urgent: false });
    expect(waiting.has('users')).toBe(false);
    const queues = live().queues!;
    const none = { count: 0, more: false };
    expect(waitingIn(live({ queues: { ...queues, photos: none } })).has('moderation/photos')).toBe(false);
    expect(waitingIn(live({ queues: { ...queues, urgentReports: none, overdueReports: none } })).get('moderation/reports')!.urgent).toBe(false);
    expect(waitingIn(live({ queues: { ...queues, urgentReports: none } })).get('moderation/reports')!.urgent).toBe(true);
  });

  it('adds up in its place, and is nothing where nothing waits', () => {
    expect(waitingOf(place('review'), waiting)).toEqual({ count: 37 + 6 + 9 + 12 + 23 + 4, more: false, urgent: true });
    expect(waitingOf(place('people'), waiting)).toBeNull();
    expect(waitingIn(liveWaiting()).size).toBe(0);
    expect(waitingIn(undefined).size).toBe(0);
  });

  it('is written small: the number, and past ninety-nine that there are more', () => {
    const said = (count: number, more = false) => [waitingNumber({ count, more, urgent: false }, 'en'), waitingNumber({ count, more, urgent: false }, 'fa')];
    expect(said(7)).toEqual(['7', '۷']);
    expect(said(99)).toEqual(['99', '۹۹']);
    expect(said(100)).toEqual(['99+', '۹۹+']);
    expect(said(50, true)).toEqual(['50+', '۵۰+']);
  });
});

describe('the server’s light', () => {
  const calm = { streams: [], providers: [{ name: 'sms' as const, ok: 100, failed: 1 }] };
  it('is green while the work goes on, red when it stands still, and says nothing before anything is known', () => {
    expect(healthOf(live(calm))).toBe('ok');
    expect(healthOf(live({ ...calm, worker: { alive: false, lastBeatAt: null } }))).toBe('down');
    expect(healthOf(undefined)).toBe('unknown');
  });

  it('turns amber or red with a service that fails, but not for a handful of calls', () => {
    const sms = (ok: number, failed: number) => healthOf(live({ ...calm, providers: [{ name: 'sms', ok, failed }] }));
    expect(sms(95, 5)).toBe('slow');
    expect(sms(50, 50)).toBe('down');
    expect(sms(96, 4)).toBe('ok');
    expect(sms(1, 3)).toBe('ok');
    expect(sms(0, 0)).toBe('ok');
  });

  it('turns amber when saving is behind or something could not be saved', () => {
    const stream = (over: object) => healthOf(live({ ...calm, streams: [{ name: 'msg', length: 10, waiting: 0, pending: 0, dead: 0, lagMs: 0, ...over }] }));
    expect(stream({})).toBe('ok');
    expect(stream({ lagMs: 61_000 })).toBe('slow');
    expect(stream({ dead: 1 })).toBe('slow');
    expect(stream({ lagMs: null })).toBe('ok');
  });
});

describe('money at a glance', () => {
  it('is said in toman for rials, and in its own sign for anything else', () => {
    expect(shortMoney(1_780_000, 'IRR', 'fa')).toEqual({ figure: '۱۷۸\u00a0هزار', toman: true });
    expect(shortMoney(184_000_000, 'IRR', 'fa')).toEqual({ figure: '۱۸٫۴\u00a0میلیون', toman: true });
    expect(shortMoney(0, 'IRR', 'fa')).toEqual({ figure: '۰', toman: true });
    expect(shortMoney(312.5, 'USD', 'en').toman).toBe(false);
    expect(shortMoney(312.5, 'USD', 'en').figure).toContain('$');
  });
});
