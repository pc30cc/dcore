// @vitest-environment node
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { locales } from '@app/shared';
import { Box } from 'lucide-react';
import type { RouteObject } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { messageModules, messages } from '../src/i18n/messages';
import { mayOpen, places, placesOf, sections, whereIs, type Section } from '../src/lib/sections';
import { adminWith, owner } from './panel';

/**
 * The panel's areas (dashboard, content, revenue, growth, app, control,
 * support, system): each has its own locale module, composed into the panel's
 * strings with every key defined once, and its own `pages/<area>/area.tsx`,
 * whose pages the menu's map places and whose routes the shell spreads. The
 * frame around them has a locale module and no pages.
 */

const AREAS = ['dashboard', 'content', 'revenue', 'growth', 'app', 'control', 'support', 'system'] as const;
/** Modules of words alone: the frame has no area of pages. */
const WORDS = ['frame', ...AREAS] as const;
const SRC = fileURLToPath(new URL('../src', import.meta.url));

/** Every key defined in more than one module, with the modules that define it. */
function duplicateKeys(modules: Readonly<Record<string, Readonly<Record<string, string>>>>): string[] {
  const owners = new Map<string, string[]>();
  for (const [name, strings] of Object.entries(modules)) for (const key of Object.keys(strings)) owners.set(key, [...(owners.get(key) ?? []), name]);
  return [...owners].filter(([, names]) => names.length > 1).map(([key, names]) => `${key}: ${names.join(', ')}`);
}

const modulesOf = (locale: (typeof locales)[number]) => Object.fromEntries(Object.entries(messageModules).map(([name, module]) => [name, module[locale] as Readonly<Record<string, string>>]));

describe('the locale modules', () => {
  it('are the core one, the frame’s and one per area, each a folder of its own', () => {
    expect(Object.keys(messageModules)).toEqual(['core', ...WORDS]);
    const dir = join(SRC, 'i18n/locales');
    const folders = readdirSync(dir).filter((name) => statSync(join(dir, name)).isDirectory());
    expect(folders.sort()).toEqual([...WORDS].sort());
    for (const area of WORDS) expect(readdirSync(join(dir, area)).sort(), area).toEqual(['en.ts', 'fa.ts', 'tr.ts']);
  });

  it('define every key once, in one module, in every language', () => {
    for (const locale of locales) expect(duplicateKeys(modulesOf(locale)), locale).toEqual([]);
  });

  it('would catch a key defined twice (the check itself)', () => {
    expect(duplicateKeys({ core: { 'nav.users': 'Users' }, content: { 'nav.users': 'People' } })).toEqual(['nav.users: core, content']);
    expect(duplicateKeys({ core: {}, growth: { 'x.y': 'A' }, support: { 'x.y': 'B' }, system: { 'x.z': 'C' } })).toEqual(['x.y: growth, support']);
  });

  it('give an area the same keys in every language', () => {
    for (const [name, module] of Object.entries(messageModules)) {
      for (const locale of locales) expect(Object.keys(module[locale]).sort(), `${name}:${locale}`).toEqual(Object.keys(module.en).sort());
    }
  });

  it('make up the panel’s strings, each word its module’s own', () => {
    for (const locale of locales) {
      const composed = messages[locale] as Readonly<Record<string, string>>;
      const all = Object.values(modulesOf(locale)).flatMap((module) => Object.entries(module));
      expect(Object.keys(composed).sort(), locale).toEqual(all.map(([key]) => key).sort());
      for (const [key, value] of all) expect(composed[key], `${locale}:${key}`).toBe(value);
    }
  });
});

describe('the area modules of the pages', () => {
  it('exist for every area', () => {
    for (const area of AREAS) expect(existsSync(join(SRC, 'pages', area, 'area.tsx')), area).toBe(true);
  });

  it('give every page of the menu its route', async () => {
    const { routes } = await import('../src/routes');
    const children = routes.find((route) => route.path === '/')?.children ?? [];
    for (const item of places.flatMap((place) => place.sections)) {
      const route = children.find((child) => (item.path === '' ? child.index === true : child.path === item.path));
      expect(route, item.path || '(index)').toBeDefined();
    }
  });
});

describe('the map of the panel', () => {
  const placed = places.flatMap((place) => place.sections.map((section) => section.path));

  it('holds every page once, in one place', () => {
    expect(new Set(sections.map((section) => section.path)).size).toBe(sections.length);
    expect(placed.filter((path, index) => placed.indexOf(path) !== index)).toEqual([]);
    expect([...placed].sort()).toEqual(sections.map((section) => section.path).sort());
  });

  it('has no more places than a list read at a glance, each with a page and a picture of its own', () => {
    expect(places.length).toBeLessThanOrEqual(9);
    for (const place of places) expect(place.sections.length, place.key).toBeGreaterThan(0);
    expect(new Set(places.map((place) => place.icon)).size).toBe(places.length);
    expect(new Set(places.map((place) => place.key)).size).toBe(places.length);
  });

  it('shows an admin the pages their roles open, and no empty place', () => {
    expect(placesOf(null)).toEqual([]);
    expect(placesOf(adminWith([]))).toEqual([]);
    expect(placesOf(adminWith(['reports.read'])).map((place) => [place.key, place.sections.map((section) => section.path)])).toEqual([['review', ['moderation/reports']]]);
    // The hosts are the owner's alone, whatever another role holds.
    const hosts = sections.find((section) => section.path === 'hosts')!;
    expect(mayOpen(owner, hosts)).toBe(true);
    expect(mayOpen(adminWith(['admins.manage', 'config.write']), hosts)).toBe(false);
  });

  it('knows where an address is: the longest page that begins it, and nowhere for one outside the map', () => {
    const at = (path: string) => {
      const found = whereIs(path, places);
      return found && [found.place.key, found.section.path];
    };
    expect(at('/')).toEqual(['today', '']);
    expect(at('/stats')).toEqual(['stats', 'stats']);
    expect(at('/stats/now')).toEqual(['stats', 'stats/now']);
    expect(at('/control/home')).toEqual(['control', 'control']);
    expect(at('/support/12')).toEqual(['support', 'support']);
    expect(at('/support/settings')).toEqual(['support', 'support/settings']);
    expect(at('/content/help/7')).toEqual(['support', 'content/help']);
    expect(at('/app/providers/storage')).toEqual(['system', 'app/providers']);
    expect(at('/users/aaaaaaaaaaaaa')).toEqual(['people', 'users']);
    expect(at('/me/security')).toBeNull();
    expect(at('/nowhere')).toBeNull();
  });
});

describe('the shell', () => {
  afterEach(() => {
    vi.resetModules();
    for (const area of AREAS) vi.doUnmock(`../src/pages/${area}/area`);
  });

  /** A page and a route standing for an area's own. */
  const probe = (name: string) => ({ section: { path: `probe/${name}`, label: 'nav.users', icon: Box } satisfies Section, route: { path: `probe/${name}`, element: null } satisfies RouteObject });

  it('takes each area’s pages into the menu’s list and each area’s routes into the shell, the one for an unknown address last', async () => {
    vi.resetModules();
    const probes = Object.fromEntries(AREAS.map((area) => [area, probe(area)]));
    const reviews = probe('app-reviews');
    for (const area of AREAS) {
      const { section, route } = probes[area]!;
      vi.doMock(`../src/pages/${area}/area`, () => (area === 'app' ? { sections: [section], reviewSections: [reviews.section], routes: [route, reviews.route] } : { sections: [section], routes: [route] }));
    }
    const fresh = await import('../src/lib/sections');
    const { routes } = await import('../src/routes');
    const listed = fresh.sections.map((section) => section.path);
    for (const area of AREAS) expect(listed, area).toContain(`probe/${area}`);
    // The app area's new-profile queue is one of the review pages, after the person's card and the photo, video, face check and text queues.
    expect(fresh.moderationSections.slice(0, 6).map((section) => section.path)).toEqual(['moderation/people', 'moderation/photos', 'moderation/videos', 'moderation/faces', 'moderation/texts', 'probe/app-reviews']);

    const children = routes.find((route) => route.path === '/')?.children ?? [];
    const fallback = children.findIndex((child) => child.path === '*');
    expect(fallback).toBe(children.length - 1);
    for (const route of [...Object.values(probes).map((p) => p.route), reviews.route]) expect(children.indexOf(route), route.path).toBeGreaterThanOrEqual(0);
  });
});
