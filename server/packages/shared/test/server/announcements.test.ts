import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ANNOUNCEMENT_LIMITS,
  ANNOUNCEMENT_PLACES_OWN,
  adminAnnouncementCreateSchema,
  adminAnnouncementUpdateSchema,
  announcementEventBodySchema,
  announcementKind,
  announcementLanguages,
  announcementPlaces,
  announcementStatus,
  announcementTextNamesStore,
  announcementTextSchema,
  auditTarget,
  configAnnouncementSchema,
  configSchema,
  requestSchemas,
} from '../../src/index.js';
import { createKeys } from '../../src/server/index.js';

const fixture = (path: string) => JSON.parse(readFileSync(new URL(`../../fixtures/${path}`, import.meta.url), 'utf8')) as Record<string, unknown>;

describe('announcement rules', () => {
  it('lets one store’s announcement name that store only, and one for both stores none', () => {
    expect(announcementTextNamesStore('Rate us on Google Play', 'play')).toBe(false);
    expect(announcementTextNamesStore('Rate us on Google Play', 'bazaar')).toBe(true);
    expect(announcementTextNamesStore('Rate us on Google Play', null)).toBe(true);
    expect(announcementTextNamesStore('در کافه بازار امتیاز بدهید', 'bazaar')).toBe(false);
    expect(announcementTextNamesStore('در کافه بازار امتیاز بدهید', null)).toBe(true);
    // A store's address counts as its name, another market's name is never allowed.
    expect(announcementTextNamesStore('See play.google.com/store/apps', 'bazaar')).toBe(true);
    expect(announcementTextNamesStore('Also on Myket', 'bazaar')).toBe(true);
    expect(announcementTextNamesStore('Voice prompts are here', null)).toBe(false);
  });

  it('takes a title and a label on one line and a text with line breaks, ZWNJ included, within their lengths', () => {
    const ok = announcementTextSchema.parse({ title: '  تازه‌ها ', body: 'یک\nدو', action: ' باشه ' });
    expect(ok).toEqual({ title: 'تازه‌ها', body: 'یک\nدو', action: 'باشه' });
    for (const bad of [
      { title: 'a\nb', body: 'x' },
      { title: 'a\u202Eb', body: 'x' },
      { title: 'x', body: 'a\u2066b' },
      { title: 'x', body: 'a\tb' },
      { title: 'x', body: 'x', action: 'a\u200bb' },
      { title: 'x'.repeat(ANNOUNCEMENT_LIMITS.titleMax + 1), body: 'x' },
      { title: 'x', body: 'x'.repeat(ANNOUNCEMENT_LIMITS.bodyMax + 1) },
      { title: 'x', body: 'x', action: 'x'.repeat(ANNOUNCEMENT_LIMITS.actionMax + 1) },
      { title: 'x', body: 'x', extra: 1 },
    ]) {
      expect(announcementTextSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('names the languages written whole', () => {
    expect(announcementLanguages({ en: { title: 'a', body: 'b' }, fa: { title: 'a', body: ' ' }, tr: { title: '', body: 'b' } })).toEqual(['en']);
  });

  it('takes a copy with a name only, and changes at a rev', () => {
    expect(adminAnnouncementCreateSchema.safeParse({ name: 'Copy', copyFrom: '12' }).success).toBe(true);
    expect(adminAnnouncementCreateSchema.safeParse({ name: 'Copy', copyFrom: '12', store: null }).success).toBe(false);
    expect(adminAnnouncementCreateSchema.safeParse({ name: 'New', kind: 'dialog', store: 'bazaar', audience: { plans: 'paid', minVersion: 40, maxVersion: null } }).success).toBe(true);
    expect(adminAnnouncementCreateSchema.safeParse({ name: '' }).success).toBe(false);
    expect(adminAnnouncementCreateSchema.safeParse({ name: 'x'.repeat(ANNOUNCEMENT_LIMITS.nameMax + 1) }).success).toBe(false);
    expect(adminAnnouncementUpdateSchema.safeParse({ name: 'No rev' }).success).toBe(false);
    expect(adminAnnouncementUpdateSchema.safeParse({ baseRev: 2, link: null, store: null }).success).toBe(true);
  });

  it('takes the pages a banner stands on, each once and at least one, or none said', () => {
    const audience = { plans: 'any', minVersion: null, maxVersion: null };
    const takes = (places?: unknown) => adminAnnouncementUpdateSchema.safeParse({ baseRev: 1, audience: { ...audience, ...(places === undefined ? {} : { places }) } }).success;
    expect(takes()).toBe(true);
    expect(takes(['home'])).toBe(true);
    expect(takes([...announcementPlaces])).toBe(true);
    for (const bad of [[], ['settings'], ['home', 'home'], 'home', null]) expect(takes(bad), JSON.stringify(bad)).toBe(false);
    // What stands nowhere else stands on Discover, as every banner did before.
    expect(ANNOUNCEMENT_PLACES_OWN).toEqual(['discover']);
  });

  it('keeps its codes and its audit target', () => {
    expect(announcementKind.code('banner')).toBe(1);
    expect(announcementKind.code('dialog')).toBe(2);
    expect(announcementStatus.names).toEqual(['draft', 'published', 'ended']);
    expect(auditTarget.code('announcement')).toBe(24);
  });

  it('counts each event of an announcement under its own key', () => {
    expect(createKeys('app:').announcementEvents(7, 'shown')).toBe('app:an:7:shown');
  });
});

describe('announcements on the wire', () => {
  it('reports an event with the fixture’s body, strictly', () => {
    expect(requestSchemas['announcement-event']).toBe(announcementEventBodySchema);
    expect(announcementEventBodySchema.parse(fixture('requests/announcement-event.json'))).toEqual({ event: 'shown' });
    for (const event of ['shown', 'tapped', 'dismissed']) expect(announcementEventBodySchema.safeParse({ event }).success).toBe(true);
    expect(announcementEventBodySchema.safeParse({ event: 'liked' }).success).toBe(false);
    expect(announcementEventBodySchema.safeParse({ event: 'shown', at: 1 }).success).toBe(false);
  });

  it('carries a banner and a dialog in the configuration fixture', () => {
    const doc = configSchema.parse(fixture('v1/config.json'));
    expect(doc.announcements.map((a) => a.kind).sort()).toEqual(['banner', 'dialog']);
    // Newest start first.
    const starts = doc.announcements.map((a) => Date.parse(a.startsAt));
    expect(starts).toEqual([...starts].sort((a, b) => b - a));
  });

  it('accepts an announcement entry as the app reads it, and refuses what it does not know', () => {
    const entry = { id: 3, kind: 'banner', title: 'T', body: 'B', startsAt: '2026-12-01T00:00:00.000Z', endsAt: '2026-12-02T00:00:00.000Z', dismissible: true, plans: 'any' };
    expect(configAnnouncementSchema.parse(entry)).toEqual(entry);
    expect(configAnnouncementSchema.safeParse({ ...entry, id: '3' }).success).toBe(false);
    expect(configAnnouncementSchema.safeParse({ ...entry, kind: 'toast' }).success).toBe(false);
    expect(configAnnouncementSchema.safeParse({ ...entry, plans: 'plus' }).success).toBe(false);
    expect(configAnnouncementSchema.safeParse({ ...entry, title: '' }).success).toBe(false);
    expect(configAnnouncementSchema.safeParse({ ...entry, link: { to: 'store' } }).success).toBe(false);
    expect(configAnnouncementSchema.parse({ ...entry, places: ['likes', 'chats'] }).places).toEqual(['likes', 'chats']);
    expect(configAnnouncementSchema.safeParse({ ...entry, places: ['somewhere'] }).success).toBe(false);
    expect(configAnnouncementSchema.safeParse({ ...entry, link: { to: 'plans', plan: 'plus' }, minVersion: 40, maxVersion: 90, action: 'Go' }).success).toBe(true);
    // At most the live cap in one document.
    const many = Array.from({ length: ANNOUNCEMENT_LIMITS.liveMax + 1 }, (_, i) => ({ ...entry, id: i + 1 }));
    expect(configSchema.shape.announcements.safeParse(many).success).toBe(false);
  });
});
