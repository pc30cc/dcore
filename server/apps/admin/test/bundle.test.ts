// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

/**
 * The production build as `vite build` makes it (written nowhere): the first
 * load of each language's page stays small and leaves zod, and the shared
 * wire schemas built on it, to the pages that read them. The build runs in a
 * plain Node process, as the build step runs it (no test resolve conditions,
 * no test NODE_ENV).
 */
const root = path.resolve(import.meta.dirname, '..');
const ENTRY_MAX_BYTES = 450_000;
const ZOD = /[\\/]node_modules[\\/](?:\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/])?zod[\\/]/;
/** The places map's libraries and shapes (d3-geo with its d3-array, topojson-client, world-atlas). */
const MAP_LIBS = /[\\/]node_modules[\\/](?:\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/])?(?:d3-geo|d3-array|topojson-client|world-atlas)[\\/]/;
const PLACES_MAP = /[\\/]src[\\/]pages[\\/]dashboard[\\/]stats[\\/]PlacesMap\.tsx$/;

type Chunk = { fileName: string; isEntry: boolean; bytes: number; moduleIds: string[] };
type Built = { chunks: Chunk[]; pages: Record<string, string> };

const BUILD = `
import { build } from 'vite';
const result = await build({ root: process.cwd(), configFile: process.cwd() + '/vite.config.ts', logLevel: 'silent', build: { write: false } });
const chunks = [];
const pages = {};
for (const file of result.output) {
  if (file.type === 'chunk') chunks.push({ fileName: file.fileName, isEntry: file.isEntry, bytes: Buffer.byteLength(file.code), moduleIds: file.moduleIds });
  else if (file.fileName.endsWith('.html')) pages[file.fileName] = String(file.source);
}
process.stdout.write(JSON.stringify({ chunks, pages }));
`;

let built: Built;

beforeAll(() => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'NODE_ENV' && !name.startsWith('VITEST')));
  const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', BUILD], { cwd: root, env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  built = JSON.parse(stdout) as Built;
}, 180_000);

/** The chunks a page loads before anything else: its module script and every modulepreload. */
function firstLoad(fileName: string): Chunk[] {
  const page = built.pages[fileName];
  if (page === undefined) throw new Error(`the build wrote no ${fileName}`);
  const hrefs = [...page.matchAll(/<script type="module"[^>]*\ssrc="\/([^"]+)"/g), ...page.matchAll(/<link rel="modulepreload"[^>]*\shref="\/([^"]+)"/g)].map((m) => m[1]);
  const byName = new Map(built.chunks.map((chunk) => [chunk.fileName, chunk]));
  const loaded = hrefs.flatMap((href) => byName.get(href ?? '') ?? []);
  expect(loaded.length).toBeGreaterThan(1);
  return loaded;
}

/** A shared module that imports zod: a wire schema. */
function sharedOnZod(moduleId: string): boolean {
  const file = moduleId.split('?')[0] ?? '';
  return /[\\/]packages[\\/]shared[\\/]src[\\/]/.test(file) && /from 'zod'|from "zod"/.test(readFileSync(file, 'utf8'));
}

describe('production bundle', () => {
  it('keeps the entry chunk under 450 kB', () => {
    const entries = built.chunks.filter((chunk) => chunk.isEntry);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.bytes).toBeLessThan(ENTRY_MAX_BYTES);
  });

  it.each(['index.fa.html', 'index.en.html', 'index.html'])('%s preloads neither zod nor a wire schema', (page) => {
    for (const chunk of firstLoad(page)) {
      expect(chunk.moduleIds.filter((id) => ZOD.test(id)), chunk.fileName).toEqual([]);
      expect(chunk.moduleIds.filter(sharedOnZod), chunk.fileName).toEqual([]);
    }
  });

  it.each(['index.fa.html', 'index.en.html', 'index.html'])('%s preloads none of the map’s libraries or shapes', (page) => {
    for (const chunk of firstLoad(page)) {
      expect(chunk.moduleIds.filter((id) => MAP_LIBS.test(id) || PLACES_MAP.test(id)), chunk.fileName).toEqual([]);
    }
  });

  it('puts the places map, its libraries and its shapes in one chunk of their own, apart from the statistics page', () => {
    const withMap = built.chunks.filter((chunk) => chunk.moduleIds.some((id) => MAP_LIBS.test(id) || PLACES_MAP.test(id)));
    expect(withMap.map((chunk) => chunk.fileName)).toHaveLength(1);
    const map = withMap[0]!;
    expect(map.isEntry).toBe(false);
    for (const lib of ['d3-geo', 'topojson-client', 'world-atlas']) expect(map.moduleIds.some((id) => id.includes(`${path.sep}${lib}${path.sep}`)), lib).toBe(true);
    expect(map.moduleIds.some((id) => PLACES_MAP.test(id))).toBe(true);
    // The card that asks for it is not in it.
    expect(map.moduleIds.some((id) => /[\\/]PlacesCard\.tsx$/.test(id) || /[\\/]StatsPage\.tsx$/.test(id))).toBe(false);
  });

  it('still bundles zod for the pages that read the wire', () => {
    expect(built.chunks.some((chunk) => chunk.moduleIds.some((id) => ZOD.test(id)))).toBe(true);
  });
});
