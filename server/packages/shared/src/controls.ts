import type { AppConfigKey } from './appConfig.js';

/**
 * The controls of the app: what the owner decides in the panel («مرکز کنترل»)
 * about its order, its buttons, its pictures and its ways, and what every
 * phone follows without a new version.
 *
 * One registry for three sides. The panel draws a control from its entry
 * here (its words lie under `control.<id>`), the API checks a write with
 * {@link controlProblem} and keeps it as one `app_config` row
 * (`control.<id>`, only where somebody said something else than the app's
 * own), and `GET /v1/config` carries every value in `controls`. The app has
 * a list of its own; `fixtures/app/controls.json`, written from here, keeps
 * the two equal, and its test fails when one side has what the other lacks.
 *
 * An entry with a `setting` is a part of a setting that was there before
 * (the calls' switches, the poems): it stays where it is, in its own row and
 * in its own field of the configuration, and is only shown and changed here
 * too, so that there is one truth.
 *
 * No control touches what the law, the store or a person's safety fixes:
 * prices, consents, the age of 18, reporting and blocking, signing out and
 * deleting the account. No zod here: the panel's search reads this file.
 */

/** The parts of the app the panel sorts its controls by; the brakes have a page of their own. */
export const controlScreens = ['home', 'discover', 'likes', 'chats', 'profile', 'signup', 'money', 'everywhere', 'brakes'] as const;
export type ControlScreen = (typeof controlScreens)[number];

interface ControlBase {
  readonly screen: ControlScreen;
  /**
   * When a phone takes a new value over: `now` as soon as it is read, or
   * `later` when the place is opened anew (at the next start, or back in the
   * app after a while), so that nothing moves under a finger.
   */
  readonly takes: 'now' | 'later';
  /** The setting it is a part of, and where in that setting's value it lies (nowhere: it is the whole value). */
  readonly setting?: { readonly key: AppConfigKey; readonly at?: string };
  /** Who may change it: the settings' writers, unless it is content. A part of a setting follows that setting's rule instead. */
  readonly content?: true;
  /** Asks once more before it is published: it changes the app for everybody at once. */
  readonly ask?: true;
  /** The switch it lies under: while that one is off, this one changes nothing. */
  readonly under?: string;
  /** The server alone goes by it: it is no part of what the app reads in `controls`. */
  readonly server?: true;
  /**
   * A brake: closed (that is, not on its own value) for a time that is chosen
   * beforehand, written at once, and shown on every page of the panel while
   * it is closed.
   */
  readonly brake?: true;
}

export interface SwitchControl extends ControlBase {
  readonly kind: 'switch';
  readonly own: boolean;
}

export interface NumberControl extends ControlBase {
  readonly kind: 'number';
  readonly own: number;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
}

export interface ChoiceControl extends ControlBase {
  readonly kind: 'choice';
  readonly own: string;
  readonly options: readonly string[];
}

/** Parts of a place: their order, and which of them are shown. */
export interface OrderControl extends ControlBase {
  readonly kind: 'order';
  /** Every part, in the app's own order. */
  readonly parts: readonly string[];
  /** Those the app itself leaves out. */
  readonly off?: readonly string[];
  /** How many are shown, at least and at most. */
  readonly min: number;
  readonly max?: number;
  /** Parts that move but are never taken out. */
  readonly keep?: readonly string[];
  /** At least `least` of these stay, so that the place is never empty. */
  readonly enough?: { readonly of: readonly string[]; readonly least: number };
  /** Parts that a switch of their own turns off for the whole app. */
  readonly partsUnder?: Readonly<Record<string, string>>;
}

/** A picture of the library in a place of the app; none: the app's own. */
export interface PictureControl extends ControlBase {
  readonly kind: 'picture';
  /** Its shape in the app, width to height. */
  readonly ratio: readonly [width: number, height: number];
}

/** Sentences of the owner's in place of the app's; none stored: the app's own. */
export interface SentencesControl extends ControlBase {
  readonly kind: 'sentences';
  readonly min: number;
  readonly max: number;
  /** The longest one, in characters. */
  readonly length: number;
}

export type ControlDefinition = SwitchControl | NumberControl | ChoiceControl | OrderControl | PictureControl | SentencesControl;
export type ControlKind = ControlDefinition['kind'];

/** An order as it is stored and sent: every part once, and those left out. */
export interface OrderValue {
  order: string[];
  off: string[];
}

export type ControlValue = boolean | number | string | OrderValue | string[];

export const controls = {
  // ─── Everywhere ──────────────────────────────────────────────────────────
  /** The bottom bar. Only the likes are reached another way (Home's own tile), so only they may leave it. */
  'tabs.order': { kind: 'order', screen: 'everywhere', takes: 'later', parts: ['home', 'discover', 'likes', 'chats', 'settings'], min: 4, keep: ['home', 'discover', 'chats', 'settings'] },
  /** The tab the app opens with; one that is not in the bar gives way to the bar's first. */
  'tabs.first': { kind: 'choice', screen: 'everywhere', takes: 'later', own: 'home', options: ['home', 'discover', 'likes', 'chats'] },

  // ─── Calls and chats ─────────────────────────────────────────────────────
  'calls.voice': { kind: 'switch', screen: 'chats', takes: 'now', own: true, brake: true, setting: { key: 'calls.enabled', at: 'audio' } },
  'calls.video': { kind: 'switch', screen: 'chats', takes: 'now', own: true, brake: true, setting: { key: 'calls.enabled', at: 'video' } },
  'chat.gif': { kind: 'switch', screen: 'chats', takes: 'now', own: false, setting: { key: 'chat.gif', at: 'enabled' } },
  'chat.view_once_days': { kind: 'number', screen: 'chats', takes: 'now', own: 14, min: 1, max: 30, setting: { key: 'chat.view_once_days' } },
  'chat.nudge': { kind: 'switch', screen: 'chats', takes: 'now', own: true, setting: { key: 'chat.nudge', at: 'enabled' } },
  'chat.nudge_hours': { kind: 'number', screen: 'chats', takes: 'now', own: 24, min: 6, max: 72, under: 'chat.nudge', setting: { key: 'chat.nudge', at: 'afterHours' } },
  /** The couplet the two of a match share. */
  'poem.couplet': { kind: 'switch', screen: 'chats', takes: 'now', own: true, setting: { key: 'app.poems', at: 'couplet' } },

  // ─── The profile ─────────────────────────────────────────────────────────
  'profile.instagram': { kind: 'switch', screen: 'profile', takes: 'now', own: true, setting: { key: 'profile.links', at: 'instagram' } },
  'profile.spotify': { kind: 'switch', screen: 'profile', takes: 'now', own: true, setting: { key: 'profile.links', at: 'spotify' } },
  'profile.video': { kind: 'switch', screen: 'profile', takes: 'now', own: false, setting: { key: 'profile.video', at: 'enabled' } },
  'profile.video_seconds': { kind: 'number', screen: 'profile', takes: 'now', own: 15, min: 5, max: 30, under: 'profile.video', setting: { key: 'profile.video', at: 'maxSeconds' } },

  // ─── Signing up ──────────────────────────────────────────────────────────
  /** New people wait in a line instead of coming in at once. */
  'signup.waitlist': { kind: 'switch', screen: 'signup', takes: 'now', own: false, ask: true, setting: { key: 'onboarding.waitlist', at: 'enabled' } },

  // ─── Home ────────────────────────────────────────────────────────────────
  /** The festivals and the quiet days of the Persian year. */
  seasons: { kind: 'switch', screen: 'home', takes: 'now', own: true, setting: { key: 'app.seasons', at: 'enabled' } },
  /** The day's ghazal of Hafez. */
  'poem.daily': { kind: 'switch', screen: 'home', takes: 'now', own: true, setting: { key: 'app.poems', at: 'daily' } },
  /** Home under its greeting. A part that is on and has nothing to show is not drawn. */
  'home.parts': {
    kind: 'order',
    screen: 'home',
    takes: 'later',
    parts: ['season', 'poster', 'next_step', 'interests', 'poem', 'shelf', 'store', 'invite'],
    min: 2,
    enough: { of: ['poster', 'interests', 'shelf', 'store'], least: 2 },
    partsUnder: { season: 'seasons', poem: 'poem.daily' },
  },

  // ─── The brakes ──────────────────────────────────────────────────────────
  /** The whole app: every phone shows a quiet page instead of it. */
  'app.closed': { kind: 'switch', screen: 'brakes', takes: 'now', own: false, brake: true, setting: { key: 'app.maintenance', at: 'enabled' } },
  /** New accounts. Whoever has one comes in as ever. */
  'open.signups': { kind: 'switch', screen: 'brakes', takes: 'now', own: true, brake: true, server: true },
  /** New photos, profile videos and face clips. What is there stays. */
  'open.uploads': { kind: 'switch', screen: 'brakes', takes: 'now', own: true, brake: true, server: true },
  /** Letters before a match. The matched write to each other as ever. */
  'open.first_messages': { kind: 'switch', screen: 'brakes', takes: 'now', own: true, brake: true, server: true },
  /** Buying. What was paid for is always given. */
  'open.sales': { kind: 'switch', screen: 'brakes', takes: 'now', own: true, brake: true, server: true },
  /** Campaigns: none starts, and one on its way stops before its next batch. */
  'open.campaigns': { kind: 'switch', screen: 'brakes', takes: 'now', own: true, brake: true, server: true },
  /** Every push but messages, calls, support's answers and news of the account. */
  'open.pushes': { kind: 'switch', screen: 'brakes', takes: 'now', own: true, brake: true, server: true },
} as const satisfies Readonly<Record<string, ControlDefinition>>;

export type ControlId = keyof typeof controls;
export const controlIds = Object.keys(controls) as ControlId[];

export function isControlId(id: string): id is ControlId {
  return Object.hasOwn(controls, id);
}

/** A control's entry, whatever its kind. */
export function controlOf(id: ControlId): ControlDefinition {
  return controls[id];
}

const KEY = 'control.';
/** The `app_config` row that holds a control: its own, or the setting's it is a part of. */
export function controlKey(id: ControlId): string {
  return controlOf(id).setting?.key ?? `${KEY}${id}`;
}
/** The control an `app_config` row belongs to, if it is one of its own and this build has it. */
export function controlOfKey(key: string): ControlId | null {
  const id = key.startsWith(KEY) ? key.slice(KEY.length) : '';
  return isControlId(id) && !controlOf(id).setting ? id : null;
}
/** The controls the app reads in `controls`: those that are no part of another setting, and that the server does not keep to itself. */
export const appControlIds = controlIds.filter((id) => controlOf(id).setting === undefined && controlOf(id).server === undefined);

/** The brakes, the whole app first: what the panel can stop in ten seconds. */
export type BrakeId = { [Id in ControlId]: (typeof controls)[Id] extends { readonly brake: true } ? Id : never }[ControlId];
export const brakeIds = ['app.closed', 'open.signups', 'open.uploads', 'open.first_messages', 'calls.voice', 'calls.video', 'open.sales', 'open.campaigns', 'open.pushes'] as const satisfies readonly BrakeId[];

export function isBrakeId(id: string): id is BrakeId {
  return (brakeIds as readonly string[]).includes(id);
}

const END_KEY = 'until.';
/** The `app_config` row that says when a switch goes back to the app's own by itself (controlEnds.ts). */
export function controlEndKey(id: ControlId): string {
  return `${END_KEY}${id}`;
}
/** The switch such a row belongs to, if this build has it. */
export function controlOfEndKey(key: string): ControlId | null {
  const id = key.startsWith(END_KEY) ? key.slice(END_KEY.length) : '';
  return isControlId(id) && controlOf(id).kind === 'switch' ? id : null;
}

/** What the app does with a control nobody touched; null: its own picture, its own sentences. */
export function ownValue(id: ControlId): ControlValue | null {
  const control = controlOf(id);
  switch (control.kind) {
    case 'switch':
    case 'number':
    case 'choice':
      return control.own;
    case 'order':
      return { order: [...control.parts], off: [...(control.off ?? [])] };
    case 'picture':
    case 'sentences':
      return null;
  }
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((item, i) => item === b[i]);

/** Whether two values of a control say the same (the parts left out have no order of their own). */
export function sameControl(a: ControlValue | null, b: ControlValue | null): boolean {
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return a === b;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && sameList(a, b);
  return sameList(a.order, b.order) && sameList([...a.off].sort(), [...b.off].sort());
}

/** Whether a brake is closed: it stands on something else than the app's own. */
export function isClosed(id: BrakeId, values: ControlValues): boolean {
  return values[id] !== ownValue(id);
}

/** Why a value cannot be a control's: the panel says it before the save, the API refuses it. */
export type ControlProblem =
  /** Not a value of this kind at all. */
  | { readonly code: 'invalid' }
  | { readonly code: 'out_of_range'; readonly min: number; readonly max: number }
  /** Fewer (or more) parts shown, or sentences, than the place needs. */
  | { readonly code: 'too_few'; readonly min: number }
  | { readonly code: 'too_many'; readonly max: number }
  /** A part that always stays. */
  | { readonly code: 'kept'; readonly part: string }
  /** Too little left of what fills the place. */
  | { readonly code: 'too_empty'; readonly of: readonly string[]; readonly least: number }
  /** The sentence at `at` is empty, too long, or there twice. */
  | { readonly code: 'sentence'; readonly at: number; readonly max: number };

const INVALID: ControlProblem = { code: 'invalid' };
const PICTURE = /^\/v1\/pictures\/[0-9a-f]{32}\.webp$/;

export function controlProblem(id: ControlId, value: unknown): ControlProblem | null {
  const control = controlOf(id);
  switch (control.kind) {
    case 'switch':
      return typeof value === 'boolean' ? null : INVALID;
    case 'number': {
      if (typeof value !== 'number' || !Number.isInteger(value)) return INVALID;
      const { min, max, step = 1 } = control;
      if (value < min || value > max) return { code: 'out_of_range', min, max };
      return (value - min) % step === 0 ? null : INVALID;
    }
    case 'choice':
      return typeof value === 'string' && control.options.includes(value) ? null : INVALID;
    case 'order':
      return orderProblem(control, value);
    case 'picture':
      return typeof value === 'string' && PICTURE.test(value) ? null : INVALID;
    case 'sentences': {
      if (!Array.isArray(value) || !value.every((item): item is string => typeof item === 'string')) return INVALID;
      if (value.length < control.min) return { code: 'too_few', min: control.min };
      if (value.length > control.max) return { code: 'too_many', max: control.max };
      const at = value.findIndex((item, i) => item.trim() !== item || item === '' || [...item].length > control.length || /\p{Cc}/u.test(item) || value.indexOf(item) !== i);
      return at < 0 ? null : { code: 'sentence', at, max: control.length };
    }
  }
}

function orderProblem(control: OrderControl, value: unknown): ControlProblem | null {
  if (!isOrderValue(value)) return INVALID;
  const known = new Set(control.parts);
  const once = (list: readonly string[]) => new Set(list).size === list.length && list.every((part) => known.has(part));
  if (!once(value.order) || !once(value.off) || value.order.length !== known.size) return INVALID;
  const off = new Set(value.off);
  const kept = control.keep?.find((part) => off.has(part));
  if (kept !== undefined) return { code: 'kept', part: kept };
  const shown = value.order.filter((part) => !off.has(part));
  if (shown.length < control.min) return { code: 'too_few', min: control.min };
  if (control.max !== undefined && shown.length > control.max) return { code: 'too_many', max: control.max };
  const { enough } = control;
  if (enough && enough.of.filter((part) => !off.has(part)).length < enough.least) return { code: 'too_empty', ...enough };
  return null;
}

function isOrderValue(value: unknown): value is { order: string[]; off: string[] } {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const { order, off, ...rest } = value as Record<string, unknown>;
  const list = (it: unknown) => Array.isArray(it) && it.every((part) => typeof part === 'string');
  return Object.keys(rest).length === 0 && list(order) && list(off);
}

/** The parts an order shows, first to last. */
export function shownParts(value: Readonly<OrderValue>): string[] {
  return value.order.filter((part) => !value.off.includes(part));
}

/**
 * An order stored by another build, made whole for this one: a part this
 * build does not know falls out, one that is new comes in after the part it
 * follows in the app's own order.
 */
function wholeOrder(control: OrderControl, value: { order: string[]; off: string[] }): OrderValue {
  const known = new Set(control.parts);
  const order = [...new Set(value.order)].filter((part) => known.has(part));
  const off = new Set(value.off.filter((part) => known.has(part)));
  control.parts.forEach((part, i) => {
    if (order.includes(part)) return;
    const before = control.parts.slice(0, i).reverse().find((one) => order.includes(one));
    order.splice(before === undefined ? 0 : order.indexOf(before) + 1, 0, part);
    if (control.off?.includes(part)) off.add(part);
  });
  return { order, off: order.filter((part) => off.has(part)) };
}

/** What each control says now: the panel's word where there is one, else the app's own. */
export type ControlValues = Readonly<Record<ControlId, ControlValue | null>>;

/**
 * One control's value in its row (`undefined`: there is no such row), made
 * whole for this build; null when what is stored does not fit.
 */
function stored(id: ControlId, row: unknown): { readonly value: ControlValue } | null {
  const control = controlOf(id);
  const at = control.setting?.at;
  let value = row;
  if (at !== undefined) value = row !== null && typeof row === 'object' ? (row as Record<string, unknown>)[at] : undefined;
  if (control.kind === 'order' && isOrderValue(value)) value = wholeOrder(control, value);
  return controlProblem(id, value) === null ? { value: value as ControlValue } : null;
}

/**
 * The stored rows (`app_config`, by key) as the controls say them, each read
 * on its own: one that does not fit falls back to the app's own value and is
 * named in `refused`, so a bad row never takes the configuration down.
 */
export function readControls(rows: Readonly<Record<string, unknown>>, ids: readonly ControlId[] = controlIds): { values: ControlValues; refused: ControlId[] } {
  const refused: ControlId[] = [];
  const values = ids.map((id) => {
    const key = controlKey(id);
    if (!Object.hasOwn(rows, key)) return [id, ownValue(id)] as const;
    const read = stored(id, rows[key]);
    if (read) return [id, read.value] as const;
    refused.push(id);
    return [id, ownValue(id)] as const;
  });
  return { values: Object.fromEntries(values) as unknown as ControlValues, refused };
}

/** What the configuration carries for the app: every control of its own that says something (none: the app's own picture or sentences). */
export function controlsForApp(values: ControlValues): Record<string, ControlValue> {
  return Object.fromEntries(appControlIds.flatMap((id) => (values[id] === null ? [] : [[id, values[id]]])));
}
