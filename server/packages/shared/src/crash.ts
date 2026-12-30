import type { CrashKind } from './codes.js';

/**
 * Crash reports: what one may hold, and how it finds its fault.
 *
 * A report is the program's own names and numbers and nothing else. The app
 * builds its stack from class and method names, so an exception's message
 * never leaves the phone; here every line is read again and only these four
 * forms are written out, from the parts that fit them:
 *
 *     java.lang.IllegalStateException            the class of an error (whatever follows its colon is cut)
 *         at a.b.c(SourceFile:123)               a frame
 *         #03 pc 4d1a0 libfoo.so (symbol+12)     a native frame (the library's name, not its path)
 *         ... 12 more
 *
 * Anything else (a message, a thread's name, a path, a word) is dropped, and
 * so is a name that holds a run of digits as long as a phone number, an id
 * or a token. The phone's maker and model, the Android version, the build's
 * name and the screen each have one narrow form too, and are left out when
 * they do not fit it.
 */

/** The longest stack a report may carry, in characters. */
export const CRASH_STACK_MAX = 16_384;
/** The reports of one address and phone in 24 hours, and the days a fault is kept, without a stored row; and their bounds. */
export const CRASH_REPORTS_DEFAULT = { enabled: true, per_day: 5, keep_days: 90 } as const;
export const CRASH_REPORTS_BOUNDS = { perDay: { min: 1, max: 50 }, keepDays: { min: 7, max: 365 } } as const;
/** Android's own ceiling of a version code. */
export const CRASH_BUILD_MAX = 2_100_000_000;
/** A report older than this counts as of now: a phone's clock is more often wrong than a report that late. */
export const CRASH_LATE_MS = 30 * 86_400_000;

const LINE_MAX = 400;
/** As long as a phone number, a card or an id: never part of a name. */
const LONG_NUMBER = /\d{7,}/;
/** An id in hex groups. */
const HEX_ID = /[0-9a-f]{8}-[0-9a-f]{4}-/i;

/** Whether a name holds a token: a long run of letters and digits that changes its kind of character at every other one. */
function hasToken(name: string): boolean {
  return (name.match(/[A-Za-z0-9]{12,}/g) ?? []).some((run) => (run.match(/[a-z]+|[A-Z]+|\d+/g)!.length - 1) * 2 >= run.length);
}

const opaque = (name: string): boolean => LONG_NUMBER.test(name) || HEX_ID.test(name) || hasToken(name);

const FRAME = /^at (?:[a-z.]{1,40}\/)?([\w$.-]{3,300}|[\w$.-]{1,300}\.<(?:cl)?init>)\((.*)\)$/;
const PACKAGE = /^(?:[a-z_][a-z0-9_]{0,79}|[A-Za-z_]\w{0,2})$/;
/** A class, its inner and unnamed ones after `$`; one that starts small is a shrunk one. */
const CLASS = /^(?:[A-Z_$-][\w$-]{0,119}|[a-z]\w{0,2}(?:\$[\w$-]{0,119})?)$/;
const METHOD = /^(?:<init>|<clinit>|[A-Za-z_$-][\w$-]{0,119})$/;
const SOURCE = /^(?:Unknown Source|SourceFile|PG|D8\$\$SyntheticClass|r8-map-id-[0-9a-f]{6,64}|[A-Za-z_$][\w$-]{0,79}\.(?:kt|java))(?::\d{1,6})?$/;
const ERROR_CLASS = /(?:Exception|Error|Throwable|Violation)$/;

const NATIVE_FRAME = /^(?:native: )?#(\d{1,3})\s+pc\s+(?:0x)?([0-9a-f]{1,16})\s+(\S{1,300})\s*(.*)$/i;
const LIBRARY = /^(?:[\w.+-]{1,80}\.(?:so|oat|odex|vdex|dex|jar|apk)|linker(?:64)?|app_process(?:32|64)?)$/;
const SYMBOL = /^([\w:~$<>.*&-]{1,160})(?:\([^+]*)?(?:\+(\d{1,6}))?$/;

const MORE = /^\.\.\. (\d{1,4}) more$/;
const HEADING = /^(Caused by: |Suppressed: )?([\w$.-]{1,200})(?::.*)?$/;

/** The part of a frame in parentheses: its file and line, `Native Method`, or `Unknown Source` for anything else. */
function sourceOf(raw: string): string {
  if (/^native method$/i.test(raw)) return 'Native Method';
  return SOURCE.test(raw) && !opaque(raw.replace(/^r8-map-id-[0-9a-f]+/, '')) ? raw : 'Unknown Source';
}

/** `package.Class.method` as a program names them; null for anything else. */
function frameName(raw: string): string | null {
  // A compiler numbers its lambdas with a hash, in letters or as a long number: neither says anything here.
  const name = raw.replace(/\$r8\$lambda\$[\w-]+/g, '$$r8$$lambda').replace(/\$-?\d{7,}(?=\$|\.|$)/g, '$$');
  const parts = name.split('.');
  if (parts.length < 2 || parts.length > 24 || opaque(name)) return null;
  const method = parts.pop()!;
  const owner = parts.pop()!;
  return METHOD.test(method) && CLASS.test(owner) && parts.every((part) => PACKAGE.test(part)) ? name : null;
}

/**
 * Whether `name` reads as the class of an error: one that says so by its
 * ending, or a name whose every part is shrunk to three characters at most.
 * A shrunk one without a package is taken only where an error's class must
 * stand (`alone`): anywhere else it could be a short word.
 */
function isErrorClass(name: string, alone: boolean): boolean {
  if (opaque(name)) return false;
  const parts = name.split('.');
  const last = parts.pop()!;
  if (!CLASS.test(last) || !parts.every((part) => PACKAGE.test(part))) return false;
  return ERROR_CLASS.test(last) || (last.length <= 3 && parts.every((part) => part.length <= 3) && (alone || parts.length > 0));
}

/** One line of a stack in its clean form; null when it is not one of the forms. `first`: the stack begins with it. */
function cleanLine(raw: string, first: boolean): string | null {
  const line = raw.trim();
  if (line === '' || line.length > LINE_MAX) return null;
  const frame = FRAME.exec(line);
  if (frame) {
    const name = frameName(frame[1]!);
    return name === null ? null : `\tat ${name}(${sourceOf(frame[2]!)})`;
  }
  const native = NATIVE_FRAME.exec(line);
  if (native) {
    const file = native[3]!.split(/[/!]/).pop()!;
    const library = LIBRARY.test(file) && !opaque(file) ? file : 'unknown';
    // Offsets inside a library are at most 32 bits; a longer number is something else.
    const offset = native[2]!.toLowerCase().replace(/^0+(?=.)/, '');
    const named = SYMBOL.exec(
      native[4]!
        .replace(/\((?:offset 0x|BuildId: )[0-9a-f]+\)/gi, '')
        .trim()
        .replace(/^\((.*)\)$/, '$1'),
    );
    const symbol = named && !opaque(named[1]!) ? ` (${named[1]!}${named[2] === undefined ? '' : `+${named[2]}`})` : '';
    return `\t#${native[1]!.padStart(2, '0')} pc ${offset.length <= 8 ? offset : '0'} ${library}${symbol}`;
  }
  const more = MORE.exec(line);
  if (more) return `\t... ${more[1]!} more`;
  const heading = HEADING.exec(line);
  if (heading && isErrorClass(heading[2]!, first || heading[1] !== undefined)) return `${heading[1] ?? ''}${heading[2]!}`;
  return null;
}

/** A stack with every line that is not a class name or a frame dropped, at most {@link CRASH_STACK_MAX} characters, whole lines. */
export function cleanStack(raw: string): string {
  const out: string[] = [];
  let size = 0;
  for (const [index, line] of raw.split(/\r\n|\r|\n/).entries()) {
    const clean = cleanLine(line, index === 0);
    if (clean === null) continue;
    size += clean.length + 1;
    if (size > CRASH_STACK_MAX) break;
    out.push(clean);
  }
  return out.join('\n');
}

/** Packages of the phone's own code and of the language: a fault is named after the first frame outside them. */
const PLATFORM = /^(?:android|androidx|com\.android|com\.google\.android|dalvik|java|javax|jdk|kotlin|kotlinx|libcore|org\.apache\.harmony|sun)\./;
const PLATFORM_LIBRARY = /^(?:lib(?:c|m|dl|log|art|artbase|base|binder|utils|cutils|android|android_runtime|hwui|gui|ui|EGL\w*|GLES\w*|vulkan)\.so|linker|app_process|boot|framework|unknown)/;

/** The frames that decide which fault a report belongs to. */
const FAULT_FRAMES = 3;

/** A frame's name without what a compiler counts up (lambdas and unnamed classes), so a small edit elsewhere does not make a new fault. */
function steady(name: string): string {
  return name
    .replace(/\$\$ExternalSyntheticLambda\d+/g, '$$$$ExternalSyntheticLambda')
    .replace(/\$lambda\$\d+/g, '$$lambda')
    .replace(/\$\d+(?=\$|\.|$)/g, '');
}

interface StackFrame {
  name: string;
  platform: boolean;
}

function frameOf(line: string): StackFrame | null {
  const java = /^\tat (.+)\(/.exec(line);
  if (java) return { name: java[1]!, platform: PLATFORM.test(java[1]!) };
  const native = /^\t#\d+ pc ([0-9a-f]+) (\S+)(?: \((.+?)(?:\+\d+)?\))?$/.exec(line);
  if (native) return { name: `${native[2]!} ${native[3] ?? native[1]!}`, platform: PLATFORM_LIBRARY.test(native[2]!) };
  return null;
}

/** What a line of a kept stack is to its reader: an error's class, a frame of the app's own, or one of the phone's and the language's. */
export function crashLineKind(line: string): 'error' | 'own' | 'platform' {
  const frame = frameOf(line);
  if (frame) return frame.platform ? 'platform' : 'own';
  return line.startsWith('\t') ? 'platform' : 'error';
}

export interface CrashFault {
  /** The class of the error the stack ends in: the last cause named, else the error itself. */
  error: string | null;
  /** The frame the fault is named after, or the screen (one word) when the report carries no frame. */
  place: string | null;
  /** What the fingerprint is made of: the kind, the error and the top frames, one a line. */
  key: string;
}

/**
 * The fault a cleaned stack belongs to. The cause at the bottom says what
 * went wrong, so its frames come first: its top three that are not the
 * platform's, else those of the error around it, else its top three as they
 * are. A report without a frame (the phone ended the app for want of memory)
 * goes by its screen.
 */
export function crashFaultOf(kind: CrashKind, stack: string, screen: string): CrashFault {
  const parts: { error: string | null; frames: StackFrame[] }[] = [{ error: null, frames: [] }];
  let suppressed = false;
  for (const line of stack.split('\n')) {
    if (line === '') continue;
    const frame = frameOf(line);
    if (frame) {
      if (!suppressed) parts.at(-1)!.frames.push(frame);
    } else if (!line.startsWith('\t')) {
      // What an error suppressed is not what went wrong.
      suppressed = line.startsWith('Suppressed: ');
      if (!suppressed) parts.push({ error: line.replace(/^Caused by: /, ''), frames: [] });
    }
  }
  const inward = parts.reverse();
  const error = inward.find((part) => part.error !== null)?.error ?? null;
  const own = inward.map((part) => part.frames.filter((frame) => !frame.platform)).find((frames) => frames.length > 0);
  const top = (own ?? inward.find((part) => part.frames.length > 0)?.frames ?? []).slice(0, FAULT_FRAMES);
  const place = (top[0]?.name.slice(0, 320) ?? screen) || null;
  const names = top.length > 0 ? top.map((frame) => steady(frame.name)) : [`screen ${screen}`];
  return { error, place, key: [kind, error ?? '', ...names].join('\n') };
}

/** Whether a fault is named after a screen: no frame is one bare word. */
export const isCrashScreen = (place: string): boolean => /^[A-Za-z_]+$/.test(place);

/** The value when it has the form, else empty; never a part of it. */
const only = (value: string | undefined, form: RegExp): string => {
  const text = (value ?? '').trim();
  return form.test(text) ? text : '';
};

/** The phone's maker and model as one name (`samsung SM-A546E`), empty when neither fits. */
export function crashPhone(maker: string | undefined, model: string | undefined): string {
  // Makers' model codes run to nine digits; a longer number is not a model.
  const fits = (value: string | undefined, form: RegExp) => {
    const text = only(value, form);
    return /\d{10,}/.test(text) || HEX_ID.test(text) || hasToken(text) ? '' : text;
  };
  const made = fits(maker, /^[A-Za-z0-9][\w .&+-]{0,38}$/);
  const named = fits(model, /^[A-Za-z0-9][\w .()/+-]{0,58}$/);
  if (made === '' || named.toLowerCase().startsWith(made.toLowerCase())) return named || made;
  return named === '' ? made : `${made} ${named}`;
}

/** The Android version (`14`, `8.1.0`), or empty. */
export const crashAndroid = (value: string | undefined): string => only(value, /^\d{1,2}(?:\.\d{1,2}){0,2}$/);

/** The app's own name of the screen: its first word of Latin letters (a route's arguments, an id, never stay), or empty. */
export const crashScreen = (value: string | undefined): string => /^[A-Za-z][A-Za-z_]{0,39}/.exec((value ?? '').trim())?.[0] ?? '';

/** The build's name (`1.4.0`, `1.4.0-beta2`); one that does not fit reads as its number. */
export function crashBuildName(value: string | undefined, build: number): string {
  const name = only(value, /^\d{1,4}(?:\.\d{1,5}){0,3}(?:[-+][0-9A-Za-z.]{1,16})?$/);
  return name === '' || opaque(name) ? String(build) : name;
}
