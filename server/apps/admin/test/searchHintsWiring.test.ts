// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SEARCH_HINTS, type SearchList } from '../src/lib/searchHints';

/** Every list's search field takes its hint from the one table (short below `sm`, full from `sm` up): no page writes one itself. */

const lists = Object.keys(SEARCH_HINTS) as SearchList[];

describe('search hints in the pages', () => {
  it('are used by every list’s search field (no page writes its hint itself)', () => {
    const src = fileURLToPath(new URL('../src/pages', import.meta.url));
    const files = (function walk(dir: string): string[] {
      return readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? walk(join(dir, name)) : name.endsWith('.tsx') ? [join(dir, name)] : []));
    })(src);
    const text = files.map((file) => [file, readFileSync(file, 'utf8')] as const);
    // Each list's hook is called in a page, and no page puts a hint key in a placeholder by hand.
    for (const list of lists) expect(text.some(([, body]) => body.includes(`useSearchHint('${list}')`) || body.includes(`useSearchHint("${list}")`)), list).toBe(true);
    const keys = lists.flatMap((list) => [SEARCH_HINTS[list].full, SEARCH_HINTS[list].short]);
    for (const [file, body] of text) for (const key of keys) expect(body.includes(`placeholder={t('${key}')`) || body.includes(`placeholder={t("${key}")`), `${file} ${key}`).toBe(false);
    // A search form's field takes its hint from the table.
    for (const [file, body] of text) if (body.includes('role="search"')) expect(body.includes('useSearchHint('), file).toBe(true);
  });
});
