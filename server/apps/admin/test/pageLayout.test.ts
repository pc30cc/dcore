/// <reference types="node" />
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Every page sits in the one content column (max-w-6xl, centred, the same
 * gap), so the large title and the cards keep their start edge when the
 * admin moves between sections; a narrower measure goes on a body inside,
 * never on the page.
 */
const PAGES = path.resolve(import.meta.dirname, '../src/pages');

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? files(path.join(dir, entry.name)) : entry.name.endsWith('.tsx') ? [path.join(dir, entry.name)] : []));
}

describe('the page column', () => {
  it('is max-w-6xl with gap-6 on every page that centres itself', () => {
    const found: string[] = [];
    for (const file of files(PAGES)) {
      const text = readFileSync(file, 'utf8');
      for (const match of text.matchAll(/className="(mx-auto (?:grid|flex)[^"]*)"/g)) {
        const classes = match[1]!.split(/\s+/);
        const width = classes.find((c) => c.startsWith('max-w-'));
        // A centred block without a width (a QR code) or a not-found notice is not a page column.
        if (width === undefined || width === 'max-w-xl') continue;
        if (width !== 'max-w-6xl') found.push(`${path.relative(PAGES, file)}: ${match[1]}`);
        if (classes.includes('grid') && !match[1]!.includes('flex-wrap') && classes.some((c) => /^(?:\w+:)?gap-(?!6$)/.test(c))) found.push(`${path.relative(PAGES, file)} gap: ${match[1]}`);
      }
    }
    expect(found).toEqual([]);
  });

  it('has its save buttons in the shared bar, which stands over a phone’s bar of places', () => {
    const own = files(PAGES).filter((file) => /\bsticky bottom-0\b/.test(readFileSync(file, 'utf8')));
    expect(own.map((file) => path.relative(PAGES, file))).toEqual([]);
  });
});
