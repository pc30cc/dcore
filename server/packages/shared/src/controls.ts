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

/** Pages of the app's own elsewhere (its Instagram, its channel), each under a name; none stored: nothing is said of them. */
export interface LinksControl extends ControlBase {
  readonly kind: 'links';
  /** Each page and the hosts its address lies on, the one a bare name goes to first; none: any host. */
  readonly pages: Readonly<Record<string, readonly string[]>>;
}

export type ControlDefinition = SwitchControl | NumberControl | ChoiceControl | OrderControl | PictureControl | SentencesControl | LinksControl;
export type ControlKind = ControlDefinition['kind'];

/** An order as it is stored and sent: every part once, and those left out. */
export interface OrderValue {
  order: string[];
  off: string[];
}

/** The app's pages elsewhere: each one's address under its name, only those there are. */
export type LinksValue = Record<string, string>;

export type ControlValue = boolean | number | string | OrderValue | string[] | LinksValue;

export const controls = {
  // ─── Everywhere ──────────────────────────────────────────────────────────
  /** The bottom bar. Only the likes are reached another way (Home's own tile), so only they may leave it. */
  'tabs.order': { kind: 'order', screen: 'everywhere', takes: 'later', parts: ['home', 'discover', 'likes', 'chats', 'settings'], min: 4, keep: ['home', 'discover', 'chats', 'settings'] },
  /** The tab the app opens with; one that is not in the bar gives way to the bar's first. */
  'tabs.first': { kind: 'choice', screen: 'everywhere', takes: 'later', own: 'home', options: ['home', 'discover', 'likes', 'chats'] },
  /**
   * How much moves and shines. `light` is what weak phones do by themselves:
   * no live blur, nothing drifting behind. `still` leaves only short fades. It
   * never brings motion back for somebody whose phone has it off.
   */
  'look.effects': { kind: 'choice', screen: 'everywhere', takes: 'later', own: 'full', options: ['full', 'light', 'still'] },
  /** The quiet question for a rating in the store, after something good. Its row in Settings stays. */
  'rating.ask': { kind: 'switch', screen: 'everywhere', takes: 'now', own: true },
  /** The app's own pages, at the foot of Settings. */
  'brand.links': {
    kind: 'links',
    screen: 'everywhere',
    takes: 'now',
    content: true,
    pages: {
      instagram: ['www.instagram.com', 'instagram.com'],
      telegram: ['t.me', 'telegram.me'],
      bale: ['ble.ir'],
      eitaa: ['eitaa.com'],
      rubika: ['rubika.ir'],
      x: ['x.com', 'twitter.com'],
      aparat: ['www.aparat.com', 'aparat.com'],
      website: [],
    },
  },

  // ─── Discover ────────────────────────────────────────────────────────────
  /**
   * What stands between the pass and the like, on the card and on the opened
   * profile; those two never move, they follow the directions of the drag.
   * Whoever has first messages of their own (bought, or with their plan)
   * keeps the message in every choice, and while it is hidden from the rest
   * the app sells them none.
   */
  'discover.buttons': { kind: 'choice', screen: 'discover', takes: 'later', own: 'pass_message_like', options: ['pass_message_like', 'pass_super_like', 'pass_message_super_like', 'pass_like'] },
  /** What stands in the middle is a little larger than the pass and the like. */
  'discover.big_middle': { kind: 'switch', screen: 'discover', takes: 'later', own: true },
  /** The way back to the one just passed, in the header. Whose plan has it keeps it. */
  'discover.rewind': { kind: 'switch', screen: 'discover', takes: 'now', own: true },
  /** The boost in the header. Who has one keeps it. */
  'discover.boost': { kind: 'switch', screen: 'discover', takes: 'now', own: true },
  /** The line under a name. What a person hides is never on it. */
  'discover.card_line': { kind: 'order', screen: 'discover', takes: 'later', parts: ['online', 'job', 'place'], min: 1 },
  /** What the photos tell about the person, one thing on each. The gold mark of a super like is on the first one whatever is said here: somebody paid for it. */
  'discover.card_facts': { kind: 'order', screen: 'discover', takes: 'later', parts: ['facts', 'about', 'answers', 'interests'], min: 1 },
  /** The most short facts on a photo. */
  'discover.card_chips': { kind: 'number', screen: 'discover', takes: 'later', own: 3, min: 1, max: 3 },

  // ─── Calls and chats ─────────────────────────────────────────────────────
  'calls.voice': { kind: 'switch', screen: 'chats', takes: 'now', own: true, brake: true, setting: { key: 'calls.enabled', at: 'audio' } },
  'calls.video': { kind: 'switch', screen: 'chats', takes: 'now', own: true, brake: true, setting: { key: 'calls.enabled', at: 'video' } },
  /** After how many seconds the buttons of a video call leave the picture free. */
  'calls.video_buttons_seconds': { kind: 'number', screen: 'chats', takes: 'now', own: 4, min: 3, max: 15, under: 'calls.video' },
  /** The three messages to answer a ring with instead of picking up. */
  'calls.replies': { kind: 'sentences', screen: 'chats', takes: 'now', content: true, min: 3, max: 3, length: 80 },
  'chat.gif': { kind: 'switch', screen: 'chats', takes: 'now', own: false, setting: { key: 'chat.gif', at: 'enabled' } },
  'chat.view_once_days': { kind: 'number', screen: 'chats', takes: 'now', own: 14, min: 1, max: 30, setting: { key: 'chat.view_once_days' } },
  'chat.nudge': { kind: 'switch', screen: 'chats', takes: 'now', own: true, setting: { key: 'chat.nudge', at: 'enabled' } },
  'chat.nudge_hours': { kind: 'number', screen: 'chats', takes: 'now', own: 24, min: 6, max: 72, under: 'chat.nudge', setting: { key: 'chat.nudge', at: 'afterHours' } },
  /** The couplet the two of a match share. */
  'poem.couplet': { kind: 'switch', screen: 'chats', takes: 'now', own: true, setting: { key: 'app.poems', at: 'couplet' } },
  /** First words the phone makes from two profiles: at a match, in the letter and in a chat nobody has written in yet. */
  'chat.hints': { kind: 'switch', screen: 'chats', takes: 'now', own: true },
  'chat.hints_count': { kind: 'number', screen: 'chats', takes: 'now', own: 3, min: 1, max: 3, under: 'chat.hints' },
  /** A match nobody has written in for this long is offered the two best of them once more. */
  'chat.hints_again_hours': { kind: 'number', screen: 'chats', takes: 'now', own: 24, min: 6, max: 72, under: 'chat.hints' },
  /** What two people with nothing in common are offered; other ones every day. */
  'chat.hint_sentences': { kind: 'sentences', screen: 'chats', takes: 'now', min: 3, max: 12, length: 80, content: true, under: 'chat.hints' },

  // ─── The profile ─────────────────────────────────────────────────────────
  'profile.instagram': { kind: 'switch', screen: 'profile', takes: 'now', own: true, setting: { key: 'profile.links', at: 'instagram' } },
  'profile.spotify': { kind: 'switch', screen: 'profile', takes: 'now', own: true, setting: { key: 'profile.links', at: 'spotify' } },
  'profile.video': { kind: 'switch', screen: 'profile', takes: 'now', own: false, setting: { key: 'profile.video', at: 'enabled' } },
  'profile.video_seconds': { kind: 'number', screen: 'profile', takes: 'now', own: 15, min: 5, max: 30, under: 'profile.video', setting: { key: 'profile.video', at: 'maxSeconds' } },

  // ─── The paid pages ──────────────────────────────────────────────────────
  /**
   * The lines of a plan, first to last. One that the plan does not give is
   * never written, and what somebody came for is first whatever is said here.
   */
  'paid.benefits': {
    kind: 'order',
    screen: 'money',
    takes: 'later',
    parts: ['see_likes', 'unlimited_likes', 'messages', 'superlikes', 'rewind', 'boosts', 'priority', 'read_receipts', 'incognito', 'filters', 'travel', 'profile_views', 'second_look', 'chat_photos', 'chat_voice', 'chat_gifs'],
    min: 4,
  },

  // ─── Signing up ──────────────────────────────────────────────────────────
  /** New people wait in a line instead of coming in at once. */
  'signup.waitlist': { kind: 'switch', screen: 'signup', takes: 'now', own: false, ask: true, setting: { key: 'onboarding.waitlist', at: 'enabled' } },
  /** The pages the app opens with on a phone's first run, over the two buttons. */
  'signup.welcome': { kind: 'order', screen: 'signup', takes: 'later', parts: ['near', 'intentions', 'safe'], min: 1 },
  /** Whether the questions of the profile can be passed over on the way in. */
  'signup.answers_skip': { kind: 'switch', screen: 'signup', takes: 'now', own: true },
  /** How many of them stand ready before one is taken; the rest is a tap away. */
  'signup.answers_ready': { kind: 'number', screen: 'signup', takes: 'later', own: 3, min: 1, max: 5 },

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

  // ─── The face check ──────────────────────────────────────────────────────
  /** The film for the verified badge. Off, nobody's badge is drawn either. */
  'profile.face_check': { kind: 'switch', screen: 'profile', takes: 'now', own: false, setting: { key: 'profile.face_check', at: 'enabled' } },
  /** One super like with an account's first yes. */
  'profile.face_check_gift': { kind: 'switch', screen: 'profile', takes: 'now', own: true, under: 'profile.face_check', setting: { key: 'profile.face_check', at: 'super_like' } },
  /** How long each of its two movements has. Longer than five would outgrow the largest film taken. */
  'verify.seconds': { kind: 'number', screen: 'profile', takes: 'now', own: 4, min: 3, max: 5, under: 'profile.face_check' },
  /** Home offers it as a next step, to who has an approved main photo. */
  'verify.home': { kind: 'switch', screen: 'home', takes: 'now', own: true, under: 'profile.face_check' },
  /** After how long it is offered there again, once it was sent away. */
  'verify.home_days': { kind: 'number', screen: 'home', takes: 'now', own: 7, min: 1, max: 60, under: 'verify.home' },

  // ─── The second mode, «دوستی» ────────────────────────────────────────────
  /** What it opens with. While its plans are off it is the people. */
  'social.first': { kind: 'choice', screen: 'discover', takes: 'later', own: 'plans', options: ['plans', 'people'] },

  // ─── The invitation ──────────────────────────────────────────────────────
  /** What goes along with somebody's ticket, as if they had written it: they are offered these one after the other. */
  'invite.words': { kind: 'sentences', screen: 'home', takes: 'now', min: 1, max: 6, length: 120, content: true },
  /** The quiet line to the invitation where Discover has nobody left. Never there while invites are off. */
  'invite.deck_line': { kind: 'switch', screen: 'discover', takes: 'now', own: true },

  // ─── Hidden from people one knows ────────────────────────────────────────
  /** The list of numbers that must not see somebody, among the privacy settings. Off, who is on a list stays hidden. */
  'safety.hide': { kind: 'switch', screen: 'everywhere', takes: 'now', own: true, setting: { key: 'safety.hide', at: 'enabled' } },
  /** Sign-up offers it once, before the first photo. */
  'hide.signup': { kind: 'switch', screen: 'signup', takes: 'now', own: true, under: 'safety.hide' },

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

/** What the app does with a control nobody touched; null: its own picture, its own sentences, no page elsewhere. */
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
    case 'links':
      return null;
  }
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((item, i) => item === b[i]);

/** Whether two values of a control say the same (the parts left out have no order of their own). */
export function sameControl(a: ControlValue | null, b: ControlValue | null): boolean {
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return a === b;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && sameList(a, b);
  if (isOrder(a) && isOrder(b)) return sameList(a.order, b.order) && sameList([...a.off].sort(), [...b.off].sort());
  const [one, other] = [Object.entries(a), new Map(Object.entries(b))];
  return one.length === other.size && one.every(([page, address]) => other.get(page) === address);
}

const isOrder = (value: object): value is OrderValue => 'order' in value && Array.isArray(value.order);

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
  | { readonly code: 'sentence'; readonly at: number; readonly max: number }
  /** The address of this page does not lead to it. */
  | { readonly code: 'link'; readonly page: string };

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
    case 'links': {
      if (!isLinksValue(value) || !Object.keys(value).every((page) => Object.hasOwn(control.pages, page))) return INVALID;
      const page = Object.keys(value).find((it) => !leadsTo(control.pages[it] ?? [], value[it] ?? ''));
      return page === undefined ? null : { code: 'link', page };
    }
  }
}

/** The longest address of a page. */
export const LINK_MAX = 200;

function isLinksValue(value: unknown): value is LinksValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0 && Object.values(value).every((it) => typeof it === 'string');
}

/** Whether an address opens a page on one of `hosts` (none: on any), over https and nothing hidden in it. */
function leadsTo(hosts: readonly string[], address: string): boolean {
  if (address.length > LINK_MAX || !/^https:\/\/[^\s@\\]+$/.test(address)) return false;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  if (url.port !== '') return false;
  // A network's own front page is nobody's page.
  return hosts.length === 0 ? url.hostname.includes('.') : hosts.includes(url.hostname) && url.pathname.length > 1;
}

/** The whole address of what somebody typed for a page: its name alone (`@name`), an address without its start, or all of it. */
export function linkAddress(control: LinksControl, page: string, typed: string): string {
  const text = typed.trim();
  const [host] = control.pages[page] ?? [];
  if (text === '') return '';
  if (/^https?:\/\//i.test(text)) return text.replace(/^https?/i, 'https');
  if (host !== undefined && /^@?[^\s/@]+$/.test(text) && control.pages[page]?.includes(text) !== true) return `https://${host}/${text.replace(/^@/, '')}`;
  return `https://${text}`;
}

/** The other way round, what is enough to say of an address: the page's name (`@name`) where it has one there, else the address without its start. */
export function linkName(control: LinksControl, page: string, address: string): string {
  const [, host = '', name = ''] = /^https:\/\/([^/]+)\/([\w.-]+)\/?$/.exec(address) ?? [];
  if (control.pages[page]?.includes(host) === true) return `@${name}`;
  return address.replace(/^https:\/\//, '').replace(/^([^/]+)\/$/, '$1');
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

/** Pages stored by another build: one this build does not know falls out. */
function knownLinks(control: LinksControl, value: LinksValue): LinksValue {
  return Object.fromEntries(Object.keys(control.pages).flatMap((page) => (value[page] === undefined ? [] : [[page, value[page]]])));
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
  if (control.kind === 'links' && isLinksValue(value)) value = knownLinks(control, value);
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

/** What the configuration carries for the app: every control of its own that says something (none: the app's own picture or sentences, no page elsewhere). */
export function controlsForApp(values: ControlValues): Record<string, ControlValue> {
  return Object.fromEntries(appControlIds.flatMap((id) => (values[id] === null ? [] : [[id, values[id]]])));
}
