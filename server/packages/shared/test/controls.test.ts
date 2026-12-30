import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  appConfigFallbacks,
  appConfigSchemas,
  appControlIds,
  controlIds,
  controlKey,
  controlOf,
  controlOfKey,
  controlProblem,
  controls,
  controlsForApp,
  isAdminConfigKey,
  isControlId,
  linkAddress,
  linkName,
  ownValue,
  readControls,
  shownParts,
  type ControlDefinition,
  type ControlId,
  type LinksControl,
  type OrderValue,
} from '../src/index.js';

const order = (id: ControlId) => ownValue(id) as OrderValue;
const PICTURE = '/v1/pictures/5b1f8f6f4a3c4d2e9b7a6c5d4e3f2a1b.webp';

describe('the registry of controls', () => {
  it('names each control so that its row can be stored, and starts it with a value that fits', () => {
    for (const id of controlIds) {
      // `app_config.key`'s own rule (0003).
      expect(controlKey(id)).toMatch(/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/);
      const own = ownValue(id);
      if (own !== null) expect(controlProblem(id, own), id).toBeNull();
      const control = controlOf(id);
      if (control.kind === 'order') {
        expect(new Set(control.parts).size, id).toBe(control.parts.length);
        for (const part of [...(control.off ?? []), ...(control.keep ?? []), ...(control.enough?.of ?? []), ...Object.keys(control.partsUnder ?? {})]) expect(control.parts, id).toContain(part);
      }
      // What lies under a switch names one that is there.
      for (const above of [control.under, ...(control.kind === 'order' ? Object.values(control.partsUnder ?? {}) : [])]) {
        if (above !== undefined) expect(isControlId(above) && controlOf(above).kind, `${id} under ${above}`).toBe('switch');
      }
      if (control.kind === 'choice') expect(control.options, id).toContain(control.own);
    }
  });

  it('keeps a part of an older setting in that setting, with the same bounds and the same value to begin with', () => {
    for (const id of controlIds) {
      const control = controlOf(id);
      const { setting } = control;
      if (!setting) {
        expect(controlOfKey(controlKey(id))).toBe(id);
        continue;
      }
      expect(controlKey(id)).toBe(setting.key);
      expect(controlOfKey(setting.key)).toBeNull();
      // The panel's settings route may write it, so the centre may too.
      expect(isAdminConfigKey(setting.key), id).toBe(true);
      const schema = appConfigSchemas[setting.key];
      const fallback = appConfigFallbacks[setting.key];
      const whole = (value: unknown) => (setting.at === undefined ? value : { ...(fallback as object | undefined), ...companions(setting.key), [setting.at]: value });
      const takes = (value: unknown) => schema.safeParse(whole(value)).success;
      expect(takes(ownValue(id)), id).toBe(true);
      if (fallback !== undefined) expect(setting.at === undefined ? fallback : (fallback as Record<string, unknown>)[setting.at], id).toEqual(ownValue(id));
      if (control.kind === 'number') expect([control.min - 1, control.min, control.max, control.max + 1].map(takes), id).toEqual([false, true, true, false]);
    }
  });

  it('says nothing about what the law, the store or somebody’s safety fixes', () => {
    const never = /price|consent|privacy|terms|\bage\b|report|block|delete|deletion|sign_?out|restore/;
    expect(controlIds.filter((id) => never.test(id))).toEqual([]);
    expect(controlProblem('tabs.order', { ...order('tabs.order'), off: ['settings'] })).toEqual({ code: 'kept', part: 'settings' });
  });

  it('is the list the app holds itself to', () => {
    const file = new URL('../fixtures/app/controls.json', import.meta.url);
    const list = Object.fromEntries(appControlIds.map((id) => [id, heldByTheApp(controlOf(id))]));
    const text = `${JSON.stringify(list, null, 2)}\n`;
    if (process.env['WRITE_FIXTURES'] === '1' || !existsSync(file)) writeFileSync(file, text);
    expect(readFileSync(file, 'utf8')).toBe(text);
  });
});

/** What the app has to have the same: what it draws when nobody said anything, and which values it can take. How few or many are sensible is the panel's. */
function heldByTheApp(control: ControlDefinition): object {
  const { kind, takes } = control;
  switch (control.kind) {
    case 'switch':
      return { kind, takes, own: control.own };
    case 'number':
      return { kind, takes, own: control.own, min: control.min, max: control.max };
    case 'choice':
      return { kind, takes, own: control.own, options: control.options };
    case 'order':
      return { kind, takes, parts: control.parts, off: control.off ?? [], keep: control.keep ?? [] };
    case 'picture':
      return { kind, takes, ratio: control.ratio };
    case 'sentences':
      return { kind, takes };
    case 'links':
      return { kind, takes, pages: Object.keys(control.pages) };
  }
}

/** The other parts of a setting without a fallback (its row is in the database from the first migration on). */
function companions(key: string): object {
  if (key === 'calls.enabled') return { audio: true, video: true };
  if (key === 'chat.gif') return { enabled: false, dailySearchCap: 20_000 };
  if (key === 'app.maintenance') return { enabled: false, message: {} };
  return {};
}

describe('a control’s value', () => {
  it('is checked by its kind', () => {
    expect(controlProblem('calls.voice', 'yes')).toEqual({ code: 'invalid' });
    expect(controlProblem('chat.nudge_hours', 5)).toEqual({ code: 'out_of_range', min: 6, max: 72 });
    expect(controlProblem('chat.nudge_hours', 7.5)).toEqual({ code: 'invalid' });
    expect(controlProblem('tabs.first', 'settings')).toEqual({ code: 'invalid' });
    expect(controlProblem('tabs.first', 'discover')).toBeNull();
  });

  it('an order names every part once, and leaves enough of them', () => {
    const tabs = order('tabs.order');
    expect(controlProblem('tabs.order', { order: [...tabs.order].reverse(), off: ['likes'] })).toBeNull();
    expect(controlProblem('tabs.order', { order: tabs.order.slice(1), off: [] })).toEqual({ code: 'invalid' });
    expect(controlProblem('tabs.order', { order: [...tabs.order, 'home'], off: [] })).toEqual({ code: 'invalid' });
    expect(controlProblem('tabs.order', { order: tabs.order, off: [], more: 1 })).toEqual({ code: 'invalid' });
    expect(controlProblem('tabs.order', { order: tabs.order, off: ['likes', 'home'] })).toEqual({ code: 'kept', part: 'home' });
    const home = order('home.parts');
    expect(controlProblem('home.parts', { order: home.order, off: home.order.slice(1) })).toEqual({ code: 'too_few', min: 2 });
    expect(controlProblem('home.parts', { order: home.order, off: ['poster', 'interests', 'shelf'] })).toEqual({ code: 'too_empty', of: ['poster', 'interests', 'shelf', 'store'], least: 2 });
    expect(shownParts({ order: ['a', 'b', 'c'], off: ['b'] })).toEqual(['a', 'c']);
  });

  it('a page elsewhere is known by its name, and only its own address leads to it', () => {
    const problem = (value: unknown) => controlProblem('brand.links', value);
    expect(problem({ instagram: 'https://www.instagram.com/app.ir', bale: 'https://ble.ir/app' })).toBeNull();
    expect(problem({ website: 'https://app.example' })).toBeNull();
    for (const bad of [{}, [], 'https://t.me/app', { myspace: 'https://t.me/app' }, { telegram: 5 }]) expect(problem(bad)).toEqual({ code: 'invalid' });
    for (const [page, address] of [
      ['telegram', 'https://www.instagram.com/app'],
      ['telegram', 'http://t.me/app'],
      ['telegram', 'https://t.me/'],
      ['telegram', 'https://t.me.example/app'],
      ['telegram', 'https://someone@t.me/app'],
      ['telegram', 'https://t.me:8443/app'],
      ['telegram', 'https://t.me/کانال ما'],
      ['website', 'https://localhost'],
      ['website', 'javascript:alert(1)'],
      ['website', `https://app.example/${'a'.repeat(200)}`],
    ] as const) expect(problem({ instagram: 'https://instagram.com/app', [page]: address }), address).toEqual({ code: 'link', page });
  });

  it('a page’s address is whole whatever was typed for it', () => {
    const control = controls['brand.links'] as LinksControl;
    const whole = (page: string, typed: string) => linkAddress(control, page, typed);
    expect(whole('instagram', ' @app.ir ')).toBe('https://www.instagram.com/app.ir');
    expect(whole('telegram', 'app_fa')).toBe('https://t.me/app_fa');
    expect(whole('telegram', 't.me/app_fa')).toBe('https://t.me/app_fa');
    expect(whole('telegram', 'http://t.me/app_fa')).toBe('https://t.me/app_fa');
    expect(whole('website', 'app.example')).toBe('https://app.example');
    expect(whole('website', '')).toBe('');
    // A host typed alone is no name, and what cannot be an address stays as it is: the check names it.
    expect(controlProblem('brand.links', { telegram: whole('telegram', 't.me') })).toEqual({ code: 'link', page: 'telegram' });
    expect(controlProblem('brand.links', { telegram: whole('telegram', 'کانال ما') })).toEqual({ code: 'link', page: 'telegram' });
  });

  it('and is said by its name alone where it has one, in words that lead back to it', () => {
    const control = controls['brand.links'] as LinksControl;
    const said = (page: string, address: string) => linkName(control, page, address);
    for (const [page, address, name] of [
      ['instagram', 'https://www.instagram.com/app.ir', '@app.ir'],
      ['aparat', 'https://www.aparat.com/app-ir', '@app-ir'],
      // An invitation, a page of a page, an address with a question: no names.
      ['telegram', 'https://t.me/+AbC_d3', 't.me/+AbC_d3'],
      ['aparat', 'https://www.aparat.com/v/abc12', 'www.aparat.com/v/abc12'],
      ['instagram', 'https://www.instagram.com/app?x=1', 'www.instagram.com/app?x=1'],
      ['website', 'https://app.example', 'app.example'],
      ['website', 'https://app.example/fa', 'app.example/fa'],
    ] as const) {
      expect(said(page, address), address).toBe(name);
      expect(linkAddress(control, page, name), name).toBe(address);
    }
    expect(said('instagram', 'https://www.instagram.com/app.ir/')).toBe('@app.ir');
    expect(said('website', 'https://app.example/')).toBe('app.example');
    // One that belongs elsewhere is not made to look like a name.
    expect(said('eitaa', 'https://instagram.com/app')).toBe('instagram.com/app');
  });
});

describe('the stored rows', () => {
  it('give the panel’s word where there is one, and the app’s own everywhere else', () => {
    const { values, refused } = readControls({ 'control.tabs.first': 'discover', 'calls.enabled': { audio: true, video: false } });
    expect(refused).toEqual([]);
    expect(values['tabs.first']).toBe('discover');
    expect(values['calls.video']).toBe(false);
    expect(values['calls.voice']).toBe(true);
    expect(values['home.parts']).toEqual(ownValue('home.parts'));
    // A part of another setting is no part of `controls`: the app reads it where it always was.
    expect(Object.keys(controlsForApp(values)).sort()).toEqual([...appControlIds].filter((id) => values[id] !== null).sort());
    expect(controlsForApp(values)).not.toHaveProperty(['calls.video']);
  });

  it('never fail for a bad one: it is named, and the app keeps its own', () => {
    const { values, refused } = readControls({ 'control.tabs.first': 'nowhere', 'control.home.parts': 7, 'control.tabs.order': { order: ['chats'], off: [] } });
    expect(refused.sort()).toEqual(['home.parts', 'tabs.first']);
    expect(values['tabs.first']).toBe('home');
    // An order that another build wrote is made whole: what it does not name comes in where the app has it.
    expect(values['tabs.order']).toEqual({ order: ['home', 'discover', 'likes', 'chats', 'settings'], off: [] });
  });

  it('keep an order’s own places when parts came or went since', () => {
    const { values } = readControls({ 'control.home.parts': { order: ['store', 'gone', 'poster', 'poem', 'interests', 'shelf'], off: ['poem', 'gone'] } });
    const { order: parts, off } = values['home.parts'] as OrderValue;
    expect(off).toEqual(['poem']);
    expect(parts.filter((part) => ['store', 'poster', 'poem', 'interests', 'shelf'].includes(part))).toEqual(['store', 'poster', 'poem', 'interests', 'shelf']);
    expect([...parts].sort()).toEqual([...controls['home.parts'].parts].sort());
    // A new part stands after the one it follows in the app: the invite after the store, wherever the store went.
    expect(parts.indexOf('invite')).toBe(parts.indexOf('store') + 1);
  });

  it('take a picture of the library only', () => {
    const pictures = controlIds.filter((id) => controlOf(id).kind === 'picture');
    for (const id of pictures) {
      expect(controlProblem(id, PICTURE), id).toBeNull();
      expect(controlProblem(id, `https://example.com${PICTURE}`), id).toEqual({ code: 'invalid' });
    }
  });
});
