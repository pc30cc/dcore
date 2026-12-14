import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GifProviderError, type Fetch, type GifSearch } from '../src/services/gif/adapters.js';
import { giphyAdapter } from '../src/services/gif/giphy.js';
import { klipyAdapter } from '../src/services/gif/klipy.js';
import { tenorAdapter } from '../src/services/gif/tenor.js';

/**
 * The GIF adapters on recorded answers (gifFixtures/): what each one asks
 * (endpoint, key, query, page, rating, locale), how it maps items (the
 * small animated WebP within 1 MB, else a GIF; the first-frame still; only
 * the adapter's own hosts; ads and items without both skipped) and pages,
 * and how a provider failure surfaces. No network: an injected fetch.
 */

const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`./gifFixtures/${name}`, import.meta.url), 'utf8'));

function recorder(answer: () => Response | Promise<Response>): { fetch: Fetch; urls: URL[]; inits: RequestInit[] } {
  const urls: URL[] = [];
  const inits: RequestInit[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    urls.push(new URL(input instanceof Request ? input.url : input.toString()));
    inits.push(init ?? {});
    return answer();
  }) as Fetch;
  return { fetch: fetchFn, urls, inits };
}

const jsonAnswer = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const base: GifSearch = { q: null, cursor: null, limit: 24, rating: 'g', locale: null, apiKey: 'test-key-1234', client: 'c0ffee' };

describe('KLIPY', () => {
  it('asks the search endpoint with the key in the path, a deployment customer id and the content filter, and maps the small WebP and the JPEG still', async () => {
    const r = recorder(jsonAnswer(fixture('klipy-search.json')));
    const page = await klipyAdapter.search({ ...base, q: 'happy dance', locale: 'tr' }, { fetch: r.fetch, timeoutMs: 1_000 });
    const url = r.urls[0]!;
    expect(url.origin).toBe('https://api.klipy.com');
    expect(url.pathname).toBe('/api/v1/test-key-1234/gifs/search');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      q: 'happy dance',
      page: '1',
      per_page: '24',
      customer_id: 'c0ffee',
      content_filter: 'high',
      format_filter: 'webp,gif,jpg',
      locale: 'tr',
    });
    expect(r.inits[0]!.redirect).toBe('error');
    expect(page.items).toEqual([
      {
        id: 'kl:3780239867459457',
        w: 220,
        h: 124,
        still: 'https://static.klipy.com/ii/4e7bea9f/5c/3f/sm/ZnDJV0bi.jpg',
        anim: 'https://static.klipy.com/ii/4e7bea9f/5c/3f/sm/ZnDJV0bi.webp',
      },
      // The small WebP is over 1 MB: the extra-small one, with its own size.
      { id: 'kl:3780239867459458', w: 120, h: 120, still: 'https://static.klipy.com/ii/91aa02/77/10/sm/Kq8xN2.jpg', anim: 'https://static.klipy.com/ii/91aa02/77/10/xs/Kq8xN2.webp' },
    ]);
    // The ad, the item on another host and the one without a still are left out.
    expect(page.next).toBe('2');
  });

  it('asks trending without a query, passes the page through, keeps the provider\'s smallest page and cuts it to the limit', async () => {
    const r = recorder(jsonAnswer({ result: true, data: { data: [], current_page: 3, per_page: 8, has_next: false } }));
    const page = await klipyAdapter.search({ ...base, cursor: '3', limit: 1, rating: 'pg' }, { fetch: r.fetch, timeoutMs: 1_000 });
    const url = r.urls[0]!;
    expect(url.pathname).toBe('/api/v1/test-key-1234/gifs/trending');
    expect(url.searchParams.get('q')).toBeNull();
    expect(url.searchParams.get('page')).toBe('3');
    expect(url.searchParams.get('per_page')).toBe('8');
    expect(url.searchParams.get('content_filter')).toBe('medium');
    expect(url.searchParams.has('locale')).toBe(false);
    expect(page).toEqual({ items: [], next: null });
    const two = recorder(jsonAnswer(fixture('klipy-search.json')));
    expect((await klipyAdapter.search({ ...base, limit: 1 }, { fetch: two.fetch, timeoutMs: 1_000 })).items.map((i) => i.id)).toEqual(['kl:3780239867459457']);
  });

  it('refuses an answer that is not one', async () => {
    const r = recorder(jsonAnswer({ result: false, errors: { message: ['Invalid app key'] } }));
    await expect(klipyAdapter.search(base, { fetch: r.fetch, timeoutMs: 1_000 })).rejects.toMatchObject({ reason: 'shape' });
  });
});

describe('GIPHY', () => {
  it('asks trending with the key, limit, offset and rating, and maps the 200-pixel WebP and its still', async () => {
    const r = recorder(jsonAnswer(fixture('giphy-trending.json')));
    const page = await giphyAdapter.search({ ...base, locale: 'fa' }, { fetch: r.fetch, timeoutMs: 1_000 });
    const url = r.urls[0]!;
    expect(`${url.origin}${url.pathname}`).toBe('https://api.giphy.com/v1/gifs/trending');
    expect(Object.fromEntries(url.searchParams)).toEqual({ api_key: 'test-key-1234', limit: '24', offset: '0', rating: 'g' });
    expect(page.items).toEqual([
      {
        id: 'gp:xT4uQulxzV39haRFjG',
        w: 200,
        h: 200,
        still: 'https://media2.giphy.com/media/v1.Y2lkPTc5MGI3NjEx/xT4uQulxzV39haRFjG/200w_s.gif?cid=790b7611&rid=200w_s.gif&ct=g',
        anim: 'https://media2.giphy.com/media/v1.Y2lkPTc5MGI3NjEx/xT4uQulxzV39haRFjG/200w.webp?cid=790b7611&rid=200w.webp&ct=g',
      },
      // The 200-pixel WebP is over 1 MB: the 100-pixel one.
      {
        id: 'gp:3o7TKSjRrfIPjeiVyM',
        w: 100,
        h: 75,
        still: 'https://media0.giphy.com/media/3o7TKSjRrfIPjeiVyM/200w_s.gif?cid=790b7611&rid=200w_s.gif&ct=g',
        anim: 'https://media0.giphy.com/media/3o7TKSjRrfIPjeiVyM/100w.webp?cid=790b7611&rid=100w.webp&ct=g',
      },
    ]);
    expect(page.next).toBe('3');
  });

  it('asks a search with its language and the offset it was given; the last page has no next', async () => {
    const r = recorder(jsonAnswer({ data: [], pagination: { total_count: 50, count: 26, offset: 24 }, meta: { status: 200, msg: 'OK' } }));
    const page = await giphyAdapter.search({ ...base, q: 'cat', cursor: '24', rating: 'pg', locale: 'pt-BR' }, { fetch: r.fetch, timeoutMs: 1_000 });
    const url = r.urls[0]!;
    expect(url.pathname).toBe('/v1/gifs/search');
    expect(Object.fromEntries(url.searchParams)).toEqual({ api_key: 'test-key-1234', q: 'cat', limit: '24', offset: '24', rating: 'pg', lang: 'pt' });
    expect(page.next).toBeNull();
  });

  it('turns a refused key into a status error, naming no URL', async () => {
    const r = recorder(jsonAnswer({ meta: { status: 401, msg: 'Unauthorized' } }, 401));
    const error = await giphyAdapter.search(base, { fetch: r.fetch, timeoutMs: 1_000 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GifProviderError);
    expect(error).toMatchObject({ reason: 'status', status: 401 });
    expect((error as Error).message).not.toContain('test-key-1234');
  });
});

describe('Tenor', () => {
  it('asks a search with the key, the content filter, the locale and the formats it reads, and maps the tiny WebP (else the tiny GIF) and the preview', async () => {
    const r = recorder(jsonAnswer(fixture('tenor-search.json')));
    const page = await tenorAdapter.search({ ...base, q: 'excited', locale: 'en-US', limit: 10 }, { fetch: r.fetch, timeoutMs: 1_000 });
    const url = r.urls[0]!;
    expect(`${url.origin}${url.pathname}`).toBe('https://tenor.googleapis.com/v2/search');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      key: 'test-key-1234',
      q: 'excited',
      limit: '10',
      contentfilter: 'high',
      media_filter: 'tinywebp,webp,nanowebp,tinygif,tinygifpreview,gifpreview,nanogifpreview,preview',
      locale: 'en_US',
    });
    expect(page.items).toEqual([
      {
        id: 'tn:15734823364567296431',
        w: 220,
        h: 124,
        still: 'https://media.tenor.com/2l0aHb3ZAZsAAAAF/excited-happy.png',
        anim: 'https://media.tenor.com/2l0aHb3ZAZsAAAA1/excited-happy.webp',
      },
      { id: 'tn:9001246633184530917', w: 220, h: 165, still: 'https://media.tenor.com/fM7lN5wHq0kAAAAF/wave-hello.png', anim: 'https://media.tenor.com/fM7lN5wHq0kAAAAM/wave-hello.gif' },
    ]);
    // An http URL is not taken.
    expect(page.next).toBe('CAgQpIGj_8WN_gIaHgoKAD-_3_LuRf5W7hIQ4nEjrQ4tTyipYbtmAAAAADAI');
  });

  it('asks featured for trending with the position it was given; an empty next ends the list', async () => {
    const r = recorder(jsonAnswer({ results: [], next: '' }));
    const page = await tenorAdapter.search({ ...base, cursor: 'CAgQ', rating: 'pg' }, { fetch: r.fetch, timeoutMs: 1_000 });
    const url = r.urls[0]!;
    expect(url.pathname).toBe('/v2/featured');
    expect(url.searchParams.get('pos')).toBe('CAgQ');
    expect(url.searchParams.get('contentfilter')).toBe('medium');
    expect(page).toEqual({ items: [], next: null });
  });

  it('gives up after the timeout', async () => {
    const hanging = (async (_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason as Error));
      })) as Fetch;
    const started = Date.now();
    await expect(tenorAdapter.search(base, { fetch: hanging, timeoutMs: 50 })).rejects.toMatchObject({ reason: 'timeout' });
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('calls a failed connection a network error', async () => {
    const failing = (async () => {
      throw new TypeError('fetch failed');
    }) as Fetch;
    await expect(tenorAdapter.search(base, { fetch: failing, timeoutMs: 1_000 })).rejects.toMatchObject({ reason: 'network' });
  });
});
