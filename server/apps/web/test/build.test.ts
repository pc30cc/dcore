import { readdirSync } from 'node:fs';
import path from 'node:path';
import { accountDeletionRoutes, locales, textDirection, type Locale } from '@app/shared';
import { describe, expect, inject, it, vi } from 'vitest';
import { operatorTexts } from '../src/content/operator';
import { ui } from '../src/content/ui';
import { scriptHash } from '../src/lib/csp';
import { appPageIds, documentSlugs, homePath, localeHomePath, pageIds, pagePath, unlistedPageIds, type PageId } from '../src/lib/i18n';
import { INVITE_PATH } from '../src/lib/invite';
import { PLAY_SUBSCRIPTIONS_URL } from '../src/lib/stores';
import {
  FIXTURE_ADDRESS,
  FIXTURE_API_ORIGIN,
  FIXTURE_APP_NAME,
  FIXTURE_BAZAAR_CERT,
  FIXTURE_BAZAAR_LISTING,
  FIXTURE_BAZAAR_PACKAGE,
  FIXTURE_BRAND_COLOR,
  FIXTURE_GRACE_DAYS,
  FIXTURE_GRADIENT,
  FIXTURE_HIGHLIGHT,
  FIXTURE_LAW,
  FIXTURE_OPERATOR,
  FIXTURE_PLAY_CERTS,
  FIXTURE_PLAY_LISTING,
  FIXTURE_PLAY_PACKAGE,
  FIXTURE_PROCESSORS,
  FIXTURE_SCREENSHOT,
  FIXTURE_SITE,
  FIXTURE_SUPPORT_CLOSED_DAYS,
} from './support/fixture';
import { all, attr, byTag, first, textOf, type Element } from './support/html';
import { runInvite } from './support/invite';
import { BuiltSite } from './support/site';

/**
 * The built output, for both builds: the template brand without any build
 * setting, and the fixture brand with stores live, certificates, Google
 * sign-in, another API and another grace period.
 */
const builds = [
  {
    name: 'template',
    site: new BuiltSite(inject('templateDist'), 'https://example.com'),
    appName: 'App',
    api: 'https://api.example.com',
    listings: ['https://play.google.com/store/apps/details?id=com.example.app', 'https://cafebazaar.ir/app/com.example.app'],
    live: false,
    linksHost: 'link.example.com',
    defaultLocale: 'en' as Locale,
    gradient: { start: '#7B2BFF', mid: '#C21FD0', end: '#E0157A' },
    // brand.legal's URLs, as the stores and the apps were given them.
    legalPaths: ['/privacy/', '/terms/', '/guidelines/', '/delete-account/', '/child-safety/', '/support/'],
  },
  {
    name: 'fixture',
    site: new BuiltSite(inject('fixtureDist'), FIXTURE_SITE),
    appName: FIXTURE_APP_NAME,
    api: FIXTURE_API_ORIGIN,
    listings: [FIXTURE_PLAY_LISTING, FIXTURE_BAZAAR_LISTING],
    live: true,
    linksHost: 'link.fixture.example',
    defaultLocale: 'fa' as Locale,
    gradient: { start: FIXTURE_GRADIENT.start, mid: FIXTURE_BRAND_COLOR, end: FIXTURE_GRADIENT.end },
    legalPaths: ['/privacy/', '/terms/', '/rules/', '/account/delete/', '/child-safety/', '/help/'],
  },
];

const storeAppLink = /^(market|bazaar):|play\.google\.com\/store\/apps|cafebazaar\.ir\/app/;

function csp(page: Element): string {
  const meta = first(page, (e) => e.tag === 'meta' && attr(e, 'http-equiv') === 'Content-Security-Policy');
  return attr(meta ?? page, 'content') ?? '';
}

function links(page: Element): { tag: string; url: string }[] {
  const out: { tag: string; url: string }[] = [];
  for (const element of all(page, () => true)) {
    for (const name of ['href', 'src', 'action']) {
      const value = attr(element, name);
      if (value !== undefined) out.push({ tag: element.tag, url: value });
    }
  }
  return out;
}

const HOME_HEADING = 'Under construction';
const HOME_LINE = 'We are building something new. Please check back soon.';

function meta(page: Element, name: string): string | undefined {
  const element = first(page, (e) => e.tag === 'meta' && (attr(e, 'name') === name || attr(e, 'property') === name));
  return element === undefined ? undefined : attr(element, 'content');
}

/** The text of every inline <style> of a page (textOf leaves styles out). */
function inlineStyles(page: Element): string {
  return byTag(page, 'style')
    .map((style) => textOf({ ...style, tag: 'div' }))
    .join('\n');
}

/** The home's CSS: its inline styles and every stylesheet it links. */
function homeCss(site: BuiltSite): string {
  const page = site.page(homePath);
  return [
    inlineStyles(page),
    ...all(page, (e) => e.tag === 'link' && attr(e, 'rel') === 'stylesheet').map((e) => site.text(site.localPath(attr(e, 'href') ?? '') ?? '')),
  ].join('\n');
}

describe.each(builds)('the $name build', ({ site, appName, api, listings, live, linksHost, defaultLocale, gradient, legalPaths }) => {
  const htmlPages = site.htmlPages();

  it('has every page in fa, en and tr, with the right language and direction', () => {
    for (const locale of locales) {
      for (const id of pageIds) {
        const page = site.page(pagePath(locale, id));
        const html = first(page, (e) => e.tag === 'html')!;
        expect(attr(html, 'lang'), `${locale}/${id}`).toBe(locale);
        expect(attr(html, 'dir'), `${locale}/${id}`).toBe(textDirection(locale));
        expect(textOf(first(page, (e) => e.tag === 'title')!), `${locale}/${id}`).toContain(appName);
        expect(byTag(page, 'h1'), `${locale}/${id}`).toHaveLength(1);
      }
    }
    expect(site.has('/404.html')).toBe(true);
    expect(attr(first(site.page(pagePath('fa', 'privacy')), (e) => e.tag === 'html')!, 'dir')).toBe('rtl');
  });

  it('fills every placeholder', () => {
    for (const urlPath of htmlPages) {
      const text = textOf(site.page(urlPath));
      expect(text.match(/\{[A-Za-z][A-Za-z0-9_]*\}/g) ?? [], urlPath).toEqual([]);
    }
  });

  it('has only valid links', () => {
    const external = new Set([...listings, PLAY_SUBSCRIPTIONS_URL]);
    for (const urlPath of htmlPages) {
      const page = site.page(urlPath);
      const ids = new Set(all(page, (e) => e.attrs.has('id')).map((e) => attr(e, 'id')));
      for (const { tag, url } of links(page)) {
        const where = `${urlPath}: <${tag}> ${url}`;
        if (url.startsWith('#')) {
          expect(ids.has(url.slice(1)), where).toBe(true);
        } else if (url.startsWith('mailto:')) {
          expect(url, where).toMatch(/^mailto:[^@\s]+@[^@\s?]+\.[a-z]+(\?subject=[^\s]+)?$/);
        } else if (tag === 'form') {
          expect(Object.values(accountDeletionRoutes).map((route) => `${api}${route}`), where).toContain(url);
        } else {
          const local = site.localPath(url);
          if (local === undefined) {
            if (tag === 'a') expect(live || !listings.includes(url), where).toBe(true);
            expect(external.has(url), where).toBe(true);
          } else {
            expect(site.has(local), where).toBe(true);
          }
        }
      }
    }
  });

  it('keeps every store and download link off the pages the apps open', () => {
    for (const locale of locales) {
      for (const id of [...appPageIds, undefined] as (PageId | undefined)[]) {
        const urlPath = id === undefined ? '/404.html' : pagePath(locale, id);
        const page = site.page(urlPath);
        for (const { url } of links(page)) {
          expect(listings, `${urlPath} links ${url}`).not.toContain(url);
          expect(url, urlPath).not.toMatch(storeAppLink);
          const local = site.localPath(url)?.split(/[?#]/)[0];
          expect(local, `${urlPath} links the home`).not.toBe(homePath);
          for (const code of locales) {
            expect(local, `${urlPath} links the home`).not.toBe(localeHomePath(code));
            expect(local, `${urlPath} links the download page`).not.toBe(pagePath(code, 'download'));
          }
          // The subscription centres are named only where the deletion flow explains that deleting does not cancel.
          if (url === PLAY_SUBSCRIPTIONS_URL) expect(['delete-account', 'delete-account/done']).toContain(id);
        }
        expect(all(page, (e) => e.attrs.has('data-store')), urlPath).toEqual([]);
      }
    }
  });

  it('shows the store buttons on the download page only when live, and never on the home', () => {
    for (const locale of locales) {
      const hrefs = all(site.page(pagePath(locale, 'download')), (e) => e.attrs.has('data-store')).map((e) => attr(e, 'href'));
      if (!live) {
        expect(hrefs).toEqual([]);
      } else {
        // Cafe Bazaar first in Persian.
        expect(hrefs).toEqual(locale === 'fa' ? [FIXTURE_BAZAAR_LISTING, FIXTURE_PLAY_LISTING] : [FIXTURE_PLAY_LISTING, FIXTURE_BAZAAR_LISTING]);
      }
    }
    for (const urlPath of [homePath, ...locales.map(localeHomePath)]) {
      expect(all(site.page(urlPath), (e) => e.attrs.has('data-store')), urlPath).toEqual([]);
    }
    // No direct download anywhere: the stores are the only channels.
    for (const urlPath of htmlPages) {
      for (const { url } of links(site.page(urlPath))) expect(url, urlPath).not.toMatch(/\.(apk|aab|zip)(\?|$)/i);
    }
  });

  it('names the app on the child safety page', () => {
    for (const locale of locales) {
      const page = site.page(pagePath(locale, 'child-safety'));
      expect(textOf(byTag(page, 'h1')[0]!)).toContain(appName);
      expect(textOf(page)).toContain('CSAE');
    }
  });

  it('runs no script but the language redirect, the Google button and the invite page', () => {
    for (const urlPath of htmlPages) {
      const page = site.page(urlPath);
      const policy = csp(page);
      expect(policy, urlPath).toMatch(/default-src 'self'/);
      for (const script of byTag(page, 'script')) {
        expect(attr(script, 'src'), urlPath).toBeUndefined();
        expect(policy, urlPath).toContain(scriptHash(textOf({ ...script, tag: 'div' })));
      }
      const scripts = byTag(page, 'script').length;
      const isRedirect = first(page, (e) => e.tag === 'meta' && attr(e, 'http-equiv') === 'refresh') !== undefined;
      const isDeletion = /^\/[a-z]{2}\/delete-account\/$/.test(urlPath);
      const isInvite = urlPath === INVITE_PATH;
      if (!isRedirect && !isDeletion && !isInvite) expect(scripts, urlPath).toBe(0);
      expect(policy.includes('accounts.google.com'), urlPath).toBe(isDeletion && live);
      // Hashes, 'none' or Google's client only: a script an edge in front adds (its own host, a path on the site) never runs.
      const sources = /(?:^|;)\s*script-src\s+([^;]*)/.exec(policy)?.[1]?.trim().split(/\s+/) ?? [];
      expect(sources.length, urlPath).toBeGreaterThan(0);
      for (const source of sources) expect(source, urlPath).toMatch(/^('none'|'sha256-[A-Za-z0-9+/]+={0,2}'|https:\/\/accounts\.google\.com\/gsi\/client)$/);
    }
  });

  it('serves assetlinks.json for both store packages', () => {
    const statements = JSON.parse(site.text('/.well-known/assetlinks.json')) as unknown;
    if (!live) {
      expect(statements).toEqual([]);
      return;
    }
    expect(statements).toEqual([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: { namespace: 'android_app', package_name: FIXTURE_PLAY_PACKAGE, sha256_cert_fingerprints: FIXTURE_PLAY_CERTS.map((f) => f.toUpperCase()) },
      },
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: { namespace: 'android_app', package_name: FIXTURE_BAZAAR_PACKAGE, sha256_cert_fingerprints: [FIXTURE_BAZAAR_CERT] },
      },
    ]);
  });

  it('serves security.txt, robots.txt and a sitemap of every listed page', () => {
    const security = site.text('/.well-known/security.txt');
    expect(security).toMatch(/^Contact: mailto:\S+@\S+$/m);
    expect(security).toContain(`Canonical: ${site.origin}/.well-known/security.txt`);
    const expires = Date.parse(/^Expires: (.+)$/m.exec(security)?.[1] ?? '');
    expect(expires).toBeGreaterThan(Date.now());
    expect(expires - Date.now()).toBeLessThanOrEqual(366 * 24 * 3600 * 1000);

    expect(site.text('/robots.txt')).toContain(`Sitemap: ${site.origin}/sitemap.xml`);
    const listed = [...site.text('/sitemap.xml').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1] ?? '');
    const expected = [
      `${site.origin}/`,
      ...locales.flatMap((locale) => pageIds.filter((id) => !unlistedPageIds.includes(id)).map((id) => `${site.origin}${pagePath(locale, id)}`)),
    ];
    expect(listed.sort()).toEqual(expected.sort());
    // The home once, at `/`: no landing per language any more.
    for (const locale of locales) expect(listed, locale).not.toContain(`${site.origin}${localeHomePath(locale)}`);
    for (const url of listed) expect(site.has(site.localPath(url)!), url).toBe(true);
    for (const id of unlistedPageIds) {
      expect(first(site.page(pagePath('en', id)), (e) => e.tag === 'meta' && attr(e, 'name') === 'robots')).toBeDefined();
    }
  });

  it('forwards the unlocalized paths to the default language', () => {
    for (const [urlPath, id] of [['/privacy/', 'privacy'], ['/delete-account/', 'delete-account']] as const) {
      const refresh = first(site.page(urlPath), (e) => e.tag === 'meta' && attr(e, 'http-equiv') === 'refresh');
      expect(attr(refresh!, 'content')).toBe(`0; url=${pagePath(defaultLocale, id)}`);
    }
  });

  it('shows the under-construction page at / itself, in English, with no redirect', () => {
    const page = site.page(homePath);
    const html = first(page, (e) => e.tag === 'html')!;
    expect([attr(html, 'lang'), attr(html, 'dir')]).toEqual(['en', 'ltr']);
    expect(byTag(page, 'h1').map(textOf)).toEqual([HOME_HEADING]);
    expect(textOf(first(page, (e) => e.tag === 'main')!)).toContain(HOME_LINE);
    expect(first(page, (e) => e.tag === 'meta' && attr(e, 'http-equiv') === 'refresh')).toBeUndefined();
    expect(byTag(page, 'script')).toEqual([]);
    // It links nowhere: no legal page, store or download (no test or store rule asks the home for one).
    expect(byTag(page, 'a')).toEqual([]);
    expect(byTag(page, 'form')).toEqual([]);

    expect(textOf(first(page, (e) => e.tag === 'title')!)).toBe(`${HOME_HEADING} · ${appName}`);
    expect(meta(page, 'description')).toBe(`${appName} is under construction. ${HOME_LINE}`);
    expect(meta(page, 'og:url')).toBe(`${site.origin}/`);
    expect(meta(page, 'robots')).toBeUndefined();
    const canonical = all(page, (e) => e.tag === 'link' && attr(e, 'rel') === 'canonical').map((e) => attr(e, 'href'));
    expect(canonical).toEqual([`${site.origin}/`]);
    expect(all(page, (e) => e.tag === 'link' && attr(e, 'rel') === 'alternate')).toEqual([]);
    expect(meta(page, 'color-scheme')).toBe('light');

    // The brand's name above, its gradient on the mark and the line, the year and the name below.
    expect(textOf(first(page, (e) => e.tag === 'header')!).trim()).toBe(appName);
    expect(textOf(first(page, (e) => e.tag === 'footer')!).trim()).toBe(`© ${new Date().getFullYear()} ${appName}`);
    const style = attr(html, 'style') ?? '';
    expect(style).toContain(`--g-start:${gradient.start}`);
    expect(style).toContain(`--g-mid:${gradient.mid}`);
    expect(style).toContain(`--g-end:${gradient.end}`);
  });

  it('shows the same page at every /<locale>/, canonical to /', () => {
    const homeHtml = site.text(homePath);
    for (const locale of locales) {
      expect(site.text(localeHomePath(locale)), locale).toBe(homeHtml);
    }
  });

  it('keeps the home light, still and on its own files', () => {
    const css = homeCss(site);
    expect(css).toMatch(/color-scheme:\s*light/);
    expect(css).not.toMatch(/prefers-color-scheme/);
    // No font or file from another host, no font file of its own: the brand's face if the visitor has it, else the system's.
    expect(css).not.toMatch(/@import|@font-face|url\(/);
    expect(site.text(homePath)).not.toMatch(/fonts\.(googleapis|gstatic)\.com/);
    expect(css).toContain('var(--font-latin)');
    // What moves, moves only for visitors who have not asked for less motion.
    const outsideMotionQuery = css.replace(/@media\s*\(prefers-reduced-motion:\s*no-preference\)\s*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
    expect(outsideMotionQuery).not.toMatch(/animation\s*:|animation-name|transition\s*:/);
  });

  it('caps the heading at 1ch or more per character, so it fits one line in any face when the line has room', () => {
    // `ch` is the width of "0", wider than a sans face's average letter: the heading takes about 13.3ch in Inter,
    // 14ch in Arial's metrics and 14.3ch in Calibri's, so a 14ch cap left no room outside Inter.
    const rules = [...homeCss(site).matchAll(/(?:^|[}\s;,])h1\s*\{([^}]*)\}/g)].map((match) => match[1] ?? '');
    expect(rules.length).toBeGreaterThan(0);
    for (const rule of rules) {
      const cap = /(?:^|;)\s*max-width\s*:\s*([^;]+)/.exec(rule)?.[1]?.trim();
      if (cap === undefined || cap === 'none') continue;
      const inCh = /^(\d+(?:\.\d+)?)ch$/.exec(cap);
      expect(inCh, `h1 max-width ${cap}`).not.toBeNull();
      expect(Number(inCh![1]), `h1 max-width ${cap}`).toBeGreaterThanOrEqual(HOME_HEADING.length);
    }
  });

  it('builds one invite page for every /i/<code>: the visitor’s language, the code, the stores with Play’s referrer and the app’s own open', () => {
    const page = site.page(INVITE_PATH);
    const html = first(page, (e) => e.tag === 'html')!;
    expect([attr(html, 'lang'), attr(html, 'dir')]).toEqual([defaultLocale, textDirection(defaultLocale)]);
    expect(meta(page, 'robots')).toBe('noindex');
    expect(byTag(page, 'h1').map(textOf)).toHaveLength(1);
    expect(textOf(byTag(page, 'h1')[0]!)).toContain(appName);
    // Without JavaScript: the plain listings in the default language's order (Cafe Bazaar first in Persian).
    const plain = live ? [FIXTURE_BAZAAR_LISTING, FIXTURE_PLAY_LISTING] : [];
    expect(all(page, (e) => e.attrs.has('data-store')).map((e) => attr(e, 'href'))).toEqual(plain);

    const android = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) Mobile';
    const en = runInvite(page, '/i/k7m2-q9tx/', ['en-US', 'en'], android);
    expect([en.lang, en.dir, en.title, en.code, en.lead, en.missing]).toEqual(['en', 'ltr', `You are invited to ${appName}`, 'K7M2Q9TX', true, false]);
    if (!live) {
      // Nowhere to get the app yet: no steps that begin with getting it.
      expect([en.stores, en.opens, en.steps, en.soon]).toEqual([[], [], [], true]);
      return;
    }
    expect(en.soon).toBe(false);
    expect(en.steps).toEqual([`Get ${appName}.`, 'Sign up.', 'Enter this code at the end.']);
    const play = `${FIXTURE_PLAY_LISTING}&referrer=ref_K7M2Q9TX`;
    expect(en.stores).toEqual([
      { store: 'play', href: play, text: 'Get it on Google Play' },
      { store: 'bazaar', href: FIXTURE_BAZAAR_LISTING, text: 'Get it on Cafe Bazaar' },
    ]);
    // One open per application id, each falling back to its store's listing when the app is not installed.
    expect(en.opens).toEqual([
      {
        href: `intent://${linksHost}/i/K7M2Q9TX#Intent;scheme=https;package=${FIXTURE_PLAY_PACKAGE};S.browser_fallback_url=${encodeURIComponent(play)};end`,
        text: 'Open in the app · Google Play',
      },
      {
        href: `intent://${linksHost}/i/K7M2Q9TX#Intent;scheme=https;package=${FIXTURE_BAZAAR_PACKAGE};S.browser_fallback_url=${encodeURIComponent(FIXTURE_BAZAAR_LISTING)};end`,
        text: 'Open in the app · Cafe Bazaar',
      },
    ]);

    const fa = runInvite(page, '/i/H4WJ8NRB', ['de-DE', 'fa-IR'], android);
    expect([fa.lang, fa.dir, fa.code]).toEqual(['fa', 'rtl', 'H4WJ8NRB']);
    expect(fa.stores.map((store) => store.store)).toEqual(['bazaar', 'play']);
    expect(fa.stores[1]!.href).toBe(`${FIXTURE_PLAY_LISTING}&referrer=ref_H4WJ8NRB`);
    expect(runInvite(page, '/i/H4WJ8NRB', ['ja'], android).lang).toBe(defaultLocale);

    // Not on Android: the stores only.
    expect(runInvite(page, '/i/K7M2Q9TX', ['en'], 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)').opens).toEqual([]);

    // No code that can be one (a 0, a ninth character, a deeper path): the plain listings and a word that the link is incomplete.
    for (const path of ['/i/K7M2Q9T0', '/i/K7M2Q9TXA', '/i/K7M2Q9TX/more', '/i/', '/i/%E0%A4%A']) {
      const broken = runInvite(page, path, ['en'], android);
      expect([broken.code, broken.missing, broken.steps], path).toEqual(['', true, []]);
      expect(broken.stores.map((store) => store.href), path).toEqual(listings);
      expect(broken.opens, path).toEqual([]);
    }
  });

  it('shows the invite page as a ticket with nothing from another host, in its own Persian face, light only', () => {
    const page = site.page(INVITE_PATH);
    const head = first(page, (e) => e.tag === 'head')!;
    // Its files are its own: the stylesheet, and in it the one face, both served from here.
    const sheets = byTag(head, 'link').filter((link) => attr(link, 'rel') === 'stylesheet').map((link) => attr(link, 'href')!);
    for (const href of sheets) expect(href).toMatch(/^\/_astro\/[\w.-]+\.css$/);
    const css = [...byTag(page, 'style').map(textOf), ...sheets.map((href) => site.text(href))].join('\n');
    const files = [...css.matchAll(/url\(["']?([^"')]+)["']?\)/g)].map((match) => match[1]!);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^\/_astro\/vazirmatn-fa\.[\w-]+\.woff2$/);
    expect(site.has(files[0]!)).toBe(true);
    expect(css).not.toMatch(/@import|https?:/);
    expect(css).toContain('font-display:swap');
    for (const node of all(page, (e) => ['img', 'iframe', 'object', 'embed', 'video', 'audio', 'source'].includes(e.tag))) expect(node.tag).toBe('');
    expect(css).not.toContain('prefers-color-scheme');
    expect(meta(page, 'color-scheme')).toBe('light');
    // Whoever runs no script reads where the code is, in the page's language.
    expect(textOf(byTag(page, 'noscript')[0]!).trim()).toBe(ui[defaultLocale].inviteNoScript);
    // A friend sent it; that they are a member is nobody's to say.
    for (const locale of locales) expect([ui[locale].inviteTitle, ui[locale].inviteLead].join(' ')).not.toMatch(/member|joined|عضو|üye/i);
  });

  it('copies the code of the ticket where the browser has a clipboard, and says so for a moment', async () => {
    const page = site.page(INVITE_PATH);
    const written: string[] = [];
    const clipboard = { writeText: (text: string) => Promise.resolve(void written.push(text)) };
    const at = (path: string) => runInvite(page, path, ['fa'], { userAgent: '', clipboard });
    vi.useFakeTimers();
    try {
      const run = at('/i/K7M2Q9TX');
      expect([run.copy(), run.label()]).toEqual(['کپی کد', 'کد دعوت']);
      run.press();
      await vi.advanceTimersByTimeAsync(0);
      expect([written, run.label()]).toEqual([['K7M2Q9TX'], 'کپی شد']);
      await vi.advanceTimersByTimeAsync(2000);
      expect(run.label()).toBe('کد دعوت');
      // Refused by the browser: the button goes, the code stays to be read.
      const refused = runInvite(page, '/i/K7M2Q9TX', ['fa'], { userAgent: '', clipboard: { writeText: () => Promise.reject(new Error('refused')) } });
      refused.press();
      await vi.advanceTimersByTimeAsync(0);
      expect([refused.copy(), refused.label(), refused.code]).toEqual([undefined, 'کد دعوت', 'K7M2Q9TX']);
    } finally {
      vi.useRealTimers();
    }
    // No clipboard, or no code: no button.
    expect(runInvite(page, '/i/K7M2Q9TX', ['fa'], '').copy()).toBeUndefined();
    expect(at('/i/').copy()).toBeUndefined();
  });

  it('keeps the legal pages and the account deletion flow at their addresses', () => {
    for (const locale of locales) {
      for (const id of [...documentSlugs, 'delete-account', 'delete-account/verify', 'delete-account/done'] as const) {
        const page = site.page(pagePath(locale, id));
        expect(byTag(page, 'h1'), `${locale}/${id}`).toHaveLength(1);
        expect(first(page, (e) => e.tag === 'meta' && attr(e, 'http-equiv') === 'refresh'), `${locale}/${id}`).toBeUndefined();
      }
    }
    // The URLs the stores and the apps were given still answer (each forwards to its page).
    for (const legalPath of legalPaths) expect(site.has(legalPath), legalPath).toBe(true);
  });
});

/** The pages that say of themselves whether they are in force. */
const legalPages = ['privacy', 'terms', 'community-guidelines', 'child-safety', 'delete-account'] as const satisfies readonly PageId[];

describe('the template build', () => {
  const site = builds[0]!.site;

  it('says on every legal page that it is a draft, and that who runs the app is still to be written', () => {
    for (const locale of locales) {
      for (const id of legalPages) expect(textOf(site.page(pagePath(locale, id))), `${locale}/${id}`).toContain(ui[locale].draftBody);
      expect(textOf(site.page(pagePath(locale, 'support'))), locale).not.toContain(ui[locale].draftBody);
      for (const id of ['privacy', 'terms'] as const) {
        expect(textOf(site.page(pagePath(locale, id))), `${locale}/${id}`).toContain(operatorTexts[locale].none.replaceAll('{appName}', 'App'));
      }
    }
  });

  it('names the server’s usual periods, in each language’s digits', () => {
    const en = textOf(site.page('/en/privacy/'));
    for (const said of ['Messages and the record of calls: 12 months.', '7 days after the end', '24 hours at most', '14 days if nobody opens it', '365 days after the report is closed', 'Backups of our database: 14 days.']) {
      expect(en).toContain(said);
    }
    const fa = textOf(site.page('/fa/privacy/'));
    for (const said of ['۱۲ ماه', '۷ روز پس از پایان آن', 'حداکثر ۲۴ ساعت', '۳۶۵ روز پس از بسته شدن گزارش', 'پایگاه داده: ۱۴ روز']) expect(fa).toContain(said);
  });

  it('keeps closed support requests 730 days by default and shows the template’s neutral processor', () => {
    expect(textOf(site.page('/fa/privacy/'))).toContain('۷۳۰ روز');
    expect(textOf(site.page('/en/privacy/'))).toContain('730 days after they close');
    const items = all(site.page('/en/privacy/'), (e) => e.tag === 'li').map((li) => textOf(li));
    expect(items).toContain('Storage provider (Country): photos and database backups; encrypted copies only');
    for (const page of locales.map((locale) => pagePath(locale, 'privacy'))) {
      expect(textOf(site.page(page)), page).not.toContain('{processors}');
      expect(textOf(site.page(page)), page).not.toContain('{supportClosedDays}');
    }
  });
});

describe('the fixture build', () => {
  const site = builds[1]!.site;

  it('says who runs the app, where, by which law and since when the legal pages are in force', () => {
    const since: Record<Locale, string> = { en: 'In force since 21 March 2027.', fa: 'از ۱ فروردین ۱۴۰۶ اجرایی است.', tr: '21 Mart 2027 tarihinden beri yürürlükte.' };
    for (const locale of locales) {
      for (const id of legalPages) {
        const text = textOf(site.page(pagePath(locale, id)));
        expect(text, `${locale}/${id}`).toContain(since[locale]);
        expect(text, `${locale}/${id}`).not.toContain(ui[locale].draftBody);
      }
      for (const id of ['privacy', 'terms'] as const) {
        const text = textOf(site.page(pagePath(locale, id)));
        expect(text, `${locale}/${id}`).toContain(FIXTURE_OPERATOR[locale]);
        expect(text, `${locale}/${id}`).toContain(FIXTURE_ADDRESS[locale]);
      }
      expect(textOf(site.page(pagePath(locale, 'terms'))), locale).toContain(FIXTURE_LAW[locale]);
    }
  });

  it('names the periods the deployment changed, and the usual ones for the rest', () => {
    const en = textOf(site.page('/en/privacy/'));
    for (const said of ['Backups of our database: 21 days.', '9 days after the end', 'after 5 days at most', 'Messages and the record of calls: 12 months.']) expect(en).toContain(said);
    expect(textOf(site.page('/fa/privacy/'))).toContain('پایگاه داده: ۲۱ روز');
  });

  it('forwards the exact legal URLs the brand gave the stores', () => {
    for (const [urlPath, id] of [['/account/delete/', 'delete-account'], ['/rules/', 'community-guidelines'], ['/help/', 'support']] as const) {
      const refresh = first(site.page(urlPath), (e) => e.tag === 'meta' && attr(e, 'http-equiv') === 'refresh');
      expect(attr(refresh!, 'content')).toBe(`0; url=${pagePath('fa', id)}`);
    }
  });

  it('shows the brand’s old home copy nowhere and publishes no screenshot', () => {
    for (const urlPath of site.htmlPages()) {
      expect(textOf(site.page(urlPath)), urlPath).not.toContain(FIXTURE_HIGHLIGHT);
      expect(all(site.page(urlPath), (e) => e.tag === 'img'), urlPath).toEqual([]);
    }
    expect(site.has(`/media/${FIXTURE_SCREENSHOT}`)).toBe(false);
  });

  it('states the grace period of the build setting in each language’s digits', () => {
    expect(textOf(site.page('/fa/delete-account/'))).toContain('۱۴ روز');
    expect(textOf(site.page('/en/delete-account/done/'))).toContain(`${FIXTURE_GRACE_DAYS} days`);
  });

  it('lists the brand’s storage processors by name and country on the privacy page, in every language', () => {
    for (const locale of locales) {
      const items = all(site.page(pagePath(locale, 'privacy')), (e) => e.tag === 'li').map((li) => textOf(li));
      for (const processor of FIXTURE_PROCESSORS) {
        expect(items.filter((item) => item.includes(processor.name) && item.includes(processor.country[locale])), `${locale}: ${processor.name}`).toHaveLength(1);
      }
    }
  });

  it('states how long closed support requests are kept, from the build setting, in each language’s digits', () => {
    expect(textOf(site.page('/fa/privacy/'))).toContain('۴۰۰ روز');
    expect(textOf(site.page('/en/privacy/'))).toContain(`${FIXTURE_SUPPORT_CLOSED_DAYS} days after they close`);
    expect(textOf(site.page('/tr/privacy/'))).toContain(`${FIXTURE_SUPPORT_CLOSED_DAYS} gün sonra silinir`);
  });

  it('builds nothing outside the expected files', () => {
    const top = readdirSync(site.dist).sort();
    expect(top).toEqual(
      ['.well-known', '404.html', '_astro', 'account', 'child-safety', 'community-guidelines', 'delete-account', 'download', 'en', 'fa', 'help', 'i', 'index.html', 'privacy', 'robots.txt', 'rules', 'sitemap.xml', 'support', 'terms', 'tr'].sort(),
    );
    expect(readdirSync(path.join(site.dist, '.well-known')).sort()).toEqual(['assetlinks.json', 'security.txt']);
  });
});
