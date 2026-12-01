// @vitest-environment node
/// <reference types="node" />
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import { compile } from 'tailwindcss';
import { beforeAll, describe, expect, it } from 'vitest';

/**
 * The panel's font stack as Tailwind compiles index.css: every rule that sets
 * the UI font reads one custom property, which the lang rules set in the base
 * layer, so the Persian stack (and a run-time --font-persian) reaches the
 * page. An inline theme value would be copied into each rule as a literal and
 * leave the lang rules without effect.
 */

const SRC = path.resolve(import.meta.dirname, '../src');
const source = readFileSync(path.join(SRC, 'index.css'), 'utf8');
const require = createRequire(import.meta.url);

async function compiled(): Promise<string> {
  const compiler = await compile(source, {
    base: SRC,
    loadStylesheet: async (id, base) => {
      if (id === 'tailwindcss') {
        const file = require.resolve('tailwindcss/index.css');
        return { path: file, base: path.dirname(file), content: readFileSync(file, 'utf8') };
      }
      // Animations only; the package exports a "style" condition alone.
      if (id === 'tw-animate-css') return { path: id, base, content: '' };
      const file = path.resolve(base, id);
      return { path: file, base: path.dirname(file), content: readFileSync(file, 'utf8') };
    },
  });
  return compiler.build(['font-sans', 'font-mono']);
}

/** Every `selector { body }` at any depth, with the @-rules (layers) around it. */
function rules(css: string): { selector: string; body: string; within: string[] }[] {
  const found: { selector: string; body: string; within: string[] }[] = [];
  const stack: string[] = [];
  let start = 0;
  for (let i = 0; i < css.length; i += 1) {
    const c = css[i];
    if (c === '{') {
      stack.push(css.slice(start, i).trim());
      start = i + 1;
    } else if (c === '}') {
      const selector = stack.pop() ?? '';
      const body = css.slice(start, i);
      if (!selector.startsWith('@') && !body.includes('{')) found.push({ selector, body, within: stack.filter((s) => s.startsWith('@')) });
      start = i + 1;
    } else if (c === ';' && stack.length > 0 && css.lastIndexOf('{', i) < css.lastIndexOf('}', i)) {
      // A declaration after a nested block: the next selector starts after it.
      start = i + 1;
    }
  }
  return found;
}

function declarations(body: string, property: string): string[] {
  return [...body.matchAll(new RegExp(`(?:^|[;{\\s])${property.replace(/[-]/g, '\\-')}\\s*:\\s*([^;]+)`, 'g'))].map((m) => m[1]!.trim());
}

const SINGLE_VAR = /^var\(\s*(--[A-Za-z0-9-]+)\s*\)$/;

describe('the font stack of the panel', () => {
  let css = '';
  let all: ReturnType<typeof rules> = [];
  let property = '';

  beforeAll(async () => {
    css = await compiled();
    all = rules(css);
    const body = all.find((r) => r.selector === 'body');
    const family = declarations(body?.body ?? '', 'font-family')[0] ?? '';
    property = SINGLE_VAR.exec(family)?.[1] ?? '';
  });

  it('sets the body, .font-sans and the default family from one custom property', () => {
    expect(property, 'body font-family is one var()').toMatch(/^--[a-z-]+$/);
    const sans = all.find((r) => r.selector === '.font-sans');
    expect(declarations(sans?.body ?? '', 'font-family')).toEqual([`var(${property})`]);
    const defaults = all.flatMap((r) => declarations(r.body, '--default-font-family'));
    expect(defaults.length).toBeGreaterThan(0);
    for (const value of defaults) expect(value).toBe(`var(${property})`);
  });

  it('sets that property per language in the base layer: Latin by default, Persian for fa', () => {
    const setters = all.filter((r) => declarations(r.body, property).length > 0);
    expect(setters.length).toBeGreaterThan(0);
    for (const rule of setters) expect(rule.within.some((at) => /^@layer\s+base\b/.test(at)), rule.selector).toBe(true);
    const fa = setters.find((r) => /\[lang\|="?fa"?\]|html\[lang="?fa"?\]/.test(r.selector));
    const [persian] = declarations(fa?.body ?? '', property);
    expect(persian).toMatch(/^var\(--font-persian\)/);
    expect(persian).toContain('Tahoma');
    const root = setters.find((r) => r.selector.split(',').map((s) => s.trim()).includes(':root'));
    expect(declarations(root?.body ?? '', property)[0]).toMatch(/^var\(--font-latin\)/);
  });

  it('names the Persian face in the default stack after every system UI font and before the generic family: Latin text never falls to it', () => {
    const setters = all.filter((r) => declarations(r.body, property).length > 0);
    const root = setters.find((r) => r.selector.split(',').map((s) => s.trim()).includes(':root'));
    const families = (declarations(root?.body ?? '', property)[0] ?? '').split(',').map((family) => family.trim());
    expect(families[0]).toBe('var(--font-latin)');
    const persian = families.indexOf('var(--font-persian)');
    expect(persian, 'the Persian face is in the default stack').toBeGreaterThan(0);
    for (const system of ['ui-sans-serif', 'system-ui', '-apple-system', '"Segoe UI"']) {
      const at = families.indexOf(system);
      expect(at, `${system} is in the default stack`).toBeGreaterThan(0);
      expect(at, `${system} comes before the Persian face`).toBeLessThan(persian);
    }
    expect(families.at(-1)).toBe('sans-serif');
    expect(persian).toBe(families.length - 2);
  });

  it('never copies a brand family into a font-family directly', () => {
    for (const rule of all) {
      for (const value of declarations(rule.body, 'font-family')) {
        expect(value, rule.selector).not.toContain('var(--font-latin)');
        expect(value, rule.selector).not.toContain('var(--font-persian)');
      }
    }
  });

  it('leaves the mono stack to its own theme variable', () => {
    const mono = all.find((r) => r.selector === '.font-mono');
    expect(declarations(mono?.body ?? '', 'font-family')).toEqual(['var(--font-mono)']);
    const themeRoot = all.find((r) => /:root,\s*:host/.test(r.selector) && declarations(r.body, '--font-mono').length > 0);
    expect(themeRoot).toBeDefined();
  });

  it('declares inline theme variables nowhere else, and no script overrides one', () => {
    const inline = /@theme\s+inline\s*\{([^}]*)\}/.exec(source)?.[1] ?? '';
    const names = [...inline.matchAll(/(--[A-Za-z0-9-]+)\s*:/g)].map((m) => m[1]!);
    expect(names).toContain('--font-sans');
    const outside = source.replace(/@theme\s+inline\s*\{[^}]*\}/, '');
    for (const name of names) expect(outside, name).not.toMatch(new RegExp(`${name}\\s*:`));
    const scripts = files(SRC).filter((file) => /\.(ts|tsx)$/.test(file));
    expect(scripts.length).toBeGreaterThan(0);
    for (const file of scripts) {
      const text = readFileSync(file, 'utf8');
      for (const name of names) expect(text, `${path.relative(SRC, file)} sets ${name}`).not.toContain(`setProperty('${name}'`);
    }
  });
});

/** The code points a WOFF2 file maps to a glyph (its cmap, format 4 or 12), read without a font library. */
function woff2CodePoints(file: Buffer): Set<number> {
  const KNOWN = ['cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep', 'CFF ', 'VORG', 'EBDT', 'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea', 'vmtx', 'BASE', 'GDEF', 'GPOS', 'GSUB', 'EBSC', 'JSTF', 'MATH', 'CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt', 'avar', 'bdat', 'bloc', 'bsln', 'cvar', 'fdsc', 'feat', 'fmtx', 'fvar', 'gvar', 'hsty', 'just', 'lcar', 'mort', 'morx', 'opbd', 'prop', 'trak', 'Zapf', 'Silf', 'Glat', 'Gloc', 'Feat', 'Sill'];
  let at = 12;
  const count = file.readUInt16BE(at);
  at = 48;
  const base128 = () => {
    let value = 0;
    for (let i = 0; i < 5; i++) {
      const byte = file[at++]!;
      value = value * 128 + (byte & 0x7f);
      if ((byte & 0x80) === 0) return value;
    }
    throw new Error('bad UIntBase128');
  };
  const tables: { tag: string; length: number }[] = [];
  for (let i = 0; i < count; i++) {
    const flags = file[at++]!;
    const tag = (flags & 0x3f) === 0x3f ? file.toString('latin1', at, (at += 4)) : KNOWN[flags & 0x3f]!;
    const version = flags >> 6;
    const original = base128();
    // glyf and loca are transformed at version 0; every other table at any version but 0.
    const transformed = tag === 'glyf' || tag === 'loca' ? version === 0 : version !== 0;
    tables.push({ tag, length: transformed ? base128() : original });
  }
  const stream = brotliDecompressSync(file.subarray(at));
  let offset = 0;
  for (const table of tables) {
    if (table.tag !== 'cmap') {
      offset += table.length;
      continue;
    }
    const cmap = stream.subarray(offset, offset + table.length);
    const records = cmap.readUInt16BE(2);
    const codes = new Set<number>();
    for (let r = 0; r < records; r++) {
      const sub = cmap.subarray(cmap.readUInt32BE(4 + r * 8 + 4));
      const format = sub.readUInt16BE(0);
      if (format === 12) {
        for (let g = 0, groups = sub.readUInt32BE(12); g < groups; g++) {
          for (let c = sub.readUInt32BE(16 + g * 12); c <= sub.readUInt32BE(20 + g * 12); c++) codes.add(c);
        }
      } else if (format === 4) {
        const segments = sub.readUInt16BE(6) / 2;
        for (let s = 0; s < segments; s++) {
          const end = sub.readUInt16BE(14 + s * 2);
          const start = sub.readUInt16BE(16 + segments * 2 + s * 2);
          const delta = sub.readInt16BE(16 + segments * 4 + s * 2);
          const rangeAt = 16 + segments * 6 + s * 2;
          const range = sub.readUInt16BE(rangeAt);
          for (let c = start; c <= end && c !== 0xffff; c++) {
            const glyph = range === 0 ? (c + delta) & 0xffff : sub.readUInt16BE(rangeAt + range + (c - start) * 2);
            if (glyph !== 0) codes.add(c);
          }
        }
      }
    }
    return codes;
  }
  throw new Error('no cmap');
}

describe('the bundled Persian face', () => {
  let css = '';
  beforeAll(async () => {
    css = await compiled();
  });

  it('is declared once, from a woff2 in the build, every weight, swapped in when it arrives, for Persian text only (its letters, digits and punctuation, as the file has them)', async () => {
    const { BUNDLED_PERSIAN } = await import('../src/lib/brandStyle');
    const faces = [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((m) => m[1]!);
    expect(faces).toHaveLength(1);
    const face = faces[0]!;
    expect(declarations(face, 'font-family')[0]).toBe(`"${BUNDLED_PERSIAN}"`);
    expect(declarations(face, 'src')[0]).toMatch(/^url\("\.\/assets\/fonts\/vazirmatn-fa\.woff2"\) format\("woff2"\)$/);
    expect(declarations(face, 'font-weight')[0]).toBe('100 900');
    expect(declarations(face, 'font-display')[0]).toBe('swap');
    const ranges = (declarations(face, 'unicode-range')[0] ?? '').split(',').map((range) => range.trim());
    const covers = (code: number) =>
      ranges.some((range) => {
        const [from, to = from] = range.replace(/^U\+/i, '').split('-').map((hex) => parseInt(hex, 16)) as [number, number?];
        return code >= from && code <= (to ?? from);
      });
    // Persian letters, ی and ک, Persian digits, the half-space and the punctuation Persian text uses; never a Latin letter or digit.
    const persian = ['ا', 'پ', 'چ', 'ژ', 'گ', 'ک', 'ی', 'ۀ', '۰', '۹', '،', '؛', '؟', '\u200c', '\u200f', '«', '»', '…', ':', '.', '/', '(', ')', '-', '!', '_', '×', '–', '—', '\u2212'];
    for (const char of persian) expect(covers(char.codePointAt(0)!), char).toBe(true);
    for (const char of ['A', 'z', '0', '9', '@', 'ş', 'ı', 'İ']) expect(covers(char.codePointAt(0)!), char).toBe(false);
    const file = path.join(SRC, 'assets/fonts/vazirmatn-fa.woff2');
    expect(statSync(file).size).toBeLessThan(40_000);
    expect(readFileSync(file).subarray(0, 4).toString('latin1')).toBe('wOF2');
    // The file draws every character the range sends to it, and the range sends it every character it has.
    const codes = woff2CodePoints(readFileSync(file));
    for (const char of persian) expect(codes.has(char.codePointAt(0)!), `the file has ${char}`).toBe(true);
    const declared = new Set<number>();
    for (const range of ranges) {
      const [from, to = from] = range.replace(/^U\+/i, '').split('-').map((hex) => parseInt(hex, 16)) as [number, number?];
      for (let code = from; code <= (to ?? from); code++) declared.add(code);
    }
    expect([...declared].filter((code) => !codes.has(code)).map((code) => code.toString(16)), 'declared, not in the file').toEqual([]);
    expect([...codes].filter((code) => !declared.has(code)).map((code) => code.toString(16)), 'in the file, not declared').toEqual([]);
    // The licence travels with the font (SIL Open Font License).
    expect(readFileSync(path.join(SRC, 'assets/fonts/OFL.txt'), 'utf8')).toContain('SIL OPEN FONT LICENSE Version 1.1');
  });
});

describe('the focus ring', () => {
  let all: ReturnType<typeof rules> = [];
  beforeAll(async () => {
    all = rules(await compiled());
  });

  it('is two rings outside every control (the surface, then the accent), outside any layer so no control’s own classes undo it', () => {
    const ring = all.filter((rule) => rule.selector.includes(':focus-visible') && declarations(rule.body, 'box-shadow').length > 0 && rule.within.length === 0);
    expect(ring).toHaveLength(1);
    const [rule] = ring;
    for (const control of ['a[href]', 'button', 'input', 'select', 'textarea', '[role="tab"]', '[role="radio"]', '[role="switch"]']) expect(rule!.selector, control).toContain(control);
    expect(declarations(rule!.body, 'box-shadow')[0]!.replace(/\s+/g, ' ')).toBe('0 0 0 2px var(--focus-gap), 0 0 0 4px var(--ring)');
    // Forced-colours mode draws the transparent outline instead.
    expect(declarations(rule!.body, 'outline')[0]).toBe('2px solid transparent');
    expect(declarations(rule!.body, 'outline-offset')[0]).toBe('2px');
  });

  it('uses the lighter accent in the dark theme and the card as its gap', () => {
    const light = /:root\s*\{([^}]*)\}/.exec(source)![1]!;
    const dark = /\.dark\s*\{([^}]*)\}/.exec(source)![1]!;
    expect(declarations(light, '--ring')[0]).toBe('var(--brand-light, oklch(0.504 0.27 288.1))');
    expect(declarations(dark, '--ring')[0]).toBe('var(--brand-dark, oklch(0.725 0.165 298.2))');
    expect(declarations(light, '--focus-gap')[0]).toBe('var(--card)');
  });

  it('stops motion for those who ask for less', () => {
    expect(source).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*\{[^}]*animation-duration: 0\.01ms !important;[^}]*transition-duration: 0\.01ms !important;/);
  });
});

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? files(full) : [full];
  });
}
