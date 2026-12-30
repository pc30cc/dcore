/**
 * Reads a shrunk stack with the `mapping.txt` its build left behind, here in
 * the browser: the file (30 to 60 MB as text, a tenth of that packed) is
 * read as it streams, only the classes the stacks name are kept, and
 * nothing of it is sent or stored. The names in it are the app's own source,
 * so it stays with whoever holds the build.
 *
 * Does for a crash report's lines what the `retrace` command does: the
 * names of classes and methods, the source file and its line, and the calls
 * the shrinker folded into one frame, each on its own line again.
 */

/** A method under its shrunk name, for some of the shrunk lines (null: for all of them). */
interface MethodRow {
  from: number | null;
  to: number | null;
  /** The class it came from when it was folded in from another one. */
  owner: string | null;
  name: string;
  /** Its lines in the source; null: the shrunk ones are the source's. */
  line: number | null;
  lineTo: number | null;
  /** Made by the compiler: no such method is in the source. */
  made: boolean;
}

interface ClassRow {
  name: string;
  methods: Map<string, MethodRow[]>;
}

export interface Mapping {
  /** What the shrinker calls this mapping, when it says so (`r8-map-id-…` in a stack). */
  ids: readonly string[];
  /** The classes the stacks name, by their shrunk names. */
  classes: ReadonlyMap<string, ClassRow>;
  /** The source files of these classes and of the ones folded into them, by the classes' own names. */
  files: ReadonlyMap<string, string>;
}

/** `not_mapping`: another file. `other_build`: the mapping of another build. `no_names`: it holds none of the stack's names. */
export type MappingProblem = 'not_mapping' | 'other_build' | 'no_names';

export class MappingError extends Error {
  constructor(readonly problem: MappingProblem) {
    super(problem);
    this.name = 'MappingError';
  }
}

const FRAME = /^(\s*at )(.+)\.([^.(]+)\((.*?)(?::(\d+))?\)$/;
const HEADING = /^((?:Caused by: |Suppressed: )?)([\w$.-]+)$/;
const CLASS_LINE = /^(\S+) -> (\S+):$/;
const METHOD_LINE = /^(?:(\d+):(\d+):)?\S+ ([^\s(]+)\([^)]*\)(?::(\d+)(?::(\d+))?)? -> (\S+)$/;
const MAP_ID = /r8-map-id-([0-9a-f]+)/;
/** Longer than any line of a mapping: such a file is something else. */
const LINE_LIMIT = 1_000_000;

/** The class a nested or an unnamed one is written in. */
const outerOf = (name: string) => name.replace(/\$.*$/, '');

/** The classes a mapping is asked about: the ones the stacks' frames and errors name. */
function classesIn(stacks: readonly string[]): Set<string> {
  const names = new Set<string>();
  for (const line of stacks.flatMap((stack) => stack.split('\n'))) {
    const name = FRAME.exec(line)?.[2] ?? HEADING.exec(line)?.[2];
    if (name) names.add(name);
  }
  return names;
}

/** Reads a mapping that arrives in pieces, for the stacks it is to be used on. */
export async function readMapping(pieces: AsyncIterable<string>, stacks: readonly string[]): Promise<Mapping> {
  const asked = classesIn(stacks);
  const ids: string[] = [];
  const classes = new Map<string, ClassRow>();
  const files = new Map<string, string>();
  let any = false;
  let current: string | null = null;
  let kept: ClassRow | null = null;
  let last: MethodRow | null = null;

  const take = (line: string) => {
    const first = line.charCodeAt(0);
    const indented = first === 32 || first === 9;
    // Most of the file is about classes nobody asked for.
    if (indented && !kept) return;
    const text = line.trim();
    if (text.startsWith('#')) {
      if (current === null) {
        const id = /^# pg_map_(?:id: |hash: SHA-256 )([0-9a-f]+)$/.exec(text)?.[1];
        if (id) ids.push(id);
      } else if (text.includes('"sourceFile"')) {
        const file = /"fileName":"([^"\\]+)"/.exec(text)?.[1];
        if (file && !files.has(current)) files.set(current, file);
      } else if (last && text.includes('.synthesized"')) {
        last.made = true;
      }
      return;
    }
    if (!indented) {
      const named = CLASS_LINE.exec(text);
      if (!named) return;
      any = true;
      current = named[1]!;
      last = null;
      kept = asked.has(named[2]!) ? { name: current, methods: new Map() } : null;
      if (kept) classes.set(named[2]!, kept);
      return;
    }
    // A field, or something newer than this: not a frame's business.
    last = null;
    const method = METHOD_LINE.exec(text);
    if (!method) return;
    const number = (value: string | undefined) => (value === undefined ? null : Number(value));
    const dot = method[3]!.lastIndexOf('.');
    last = {
      from: number(method[1]),
      to: number(method[2]),
      owner: dot === -1 ? null : method[3]!.slice(0, dot),
      name: method[3]!.slice(dot + 1),
      line: number(method[4]),
      lineTo: number(method[5]),
      made: false,
    };
    const rows = kept!.methods.get(method[6]!);
    if (rows) rows.push(last);
    else kept!.methods.set(method[6]!, [last]);
  };

  let rest = '';
  for await (const piece of pieces) {
    rest += piece;
    let start = 0;
    for (let end = rest.indexOf('\n'); end !== -1; end = rest.indexOf('\n', start)) {
      if (end > start) take(rest.slice(start, end));
      start = end + 1;
    }
    rest = rest.slice(start);
    if (rest.length > LINE_LIMIT) throw new MappingError('not_mapping');
  }
  if (rest) take(rest);

  if (!any) throw new MappingError('not_mapping');
  const said = stacks.map((stack) => MAP_ID.exec(stack)?.[1]).find((id) => id !== undefined);
  if (said && ids.length > 0 && !ids.some((id) => id.startsWith(said) || said.startsWith(id))) throw new MappingError('other_build');
  if (classes.size === 0) throw new MappingError('no_names');
  // Of the files, only the ones these classes' own methods and the ones folded into them come from.
  const owners = [...classes.values()].flatMap((row) => [row.name, ...[...row.methods.values()].flat().flatMap((method) => method.owner ?? [])]);
  const needed = new Map([...new Set(owners.flatMap((name) => [name, outerOf(name)]))].flatMap((name) => (files.has(name) ? [[name, files.get(name)!] as const] : [])));
  return { ids, classes, files: needed };
}

const nameOf = (row: MethodRow) => `${row.owner ?? ''}.${row.name}`;

/** Different methods under one shrunk name: each may be the one, so all of them are told, in a steady order. */
const eachOf = (rows: readonly MethodRow[]): MethodRow[][] =>
  rows
    .filter((row, i) => rows.findIndex((other) => nameOf(other) === nameOf(row)) === i)
    .sort((a, b) => (nameOf(a) < nameOf(b) ? -1 : 1))
    .map((row) => [row]);

/**
 * What a frame may stand for, each as its calls with the innermost first:
 * more than one call where the shrinker folded them together. The one the
 * compiler made around them (what a lambda is wrapped in) is left out, and
 * so is a frame that is nothing else.
 */
function callsAt(rows: readonly MethodRow[], line: number | null): MethodRow[][] {
  if (line === null && !rows.some((row) => row.from === 0)) {
    // Without a line only the method that was entered is sure, not what was folded into it.
    const entered = rows.filter((row, i) => {
      const next = rows[i + 1];
      return row.from === null || next?.from !== row.from || next.to !== row.to;
    });
    return entered.length > 0 && entered.every((row) => row.made) ? [[]] : eachOf(entered.filter((row) => !row.made));
  }
  const on = line ?? 0;
  const at = rows.find((row) => row.from !== null && row.from <= on && on <= row.to!);
  if (!at) return eachOf(rows.filter((row) => row.from === null));
  const together = rows.filter((row) => row.from === at.from && row.to === at.to);
  return [together.at(-1)!.made ? together.slice(0, -1) : together];
}

/** A frame's line in the source; null: none is known (the compiler's own code has line 0). */
function lineOf(row: MethodRow, line: number | null): number | null {
  if (row.line === null || row.from === null) return row.line ?? line;
  const at = row.lineTo !== null && row.lineTo - row.line === row.to! - row.from ? row.line + ((line ?? 0) - row.from) : row.line;
  return at === 0 ? null : at;
}

/** The file a class is written in: as the mapping says, else named after the class as its language does. */
function fileOf(name: string, shown: string, files: ReadonlyMap<string, string>): string {
  const said = files.get(name) ?? files.get(outerOf(name));
  if (said !== undefined || shown === 'Native Method') return said ?? shown;
  const own = outerOf(name).split('.').pop()!;
  return own.endsWith('Kt') ? `${own.slice(0, -2)}.kt` : `${own}.${shown.endsWith('.kt') ? 'kt' : 'java'}`;
}

/** A stack with the names its mapping has for it; what the mapping does not know stays as it is. */
export function retrace(stack: string, mapping: Mapping): string {
  return stack
    .split('\n')
    .flatMap((text) => {
      const frame = FRAME.exec(text);
      if (!frame) {
        const heading = HEADING.exec(text);
        const known = heading && mapping.classes.get(heading[2]!);
        return known ? [`${heading[1]!}${known.name}`] : [text];
      }
      const [, lead, owner, method, shown, at] = frame as unknown as [string, string, string, string, string, string | undefined];
      const known = mapping.classes.get(owner);
      if (!known) return [text];
      // Line 0 is what a phone writes where it knows none.
      const line = Number(at ?? 0) || null;
      const write = (before: string, from: string, name: string, on: number | null) => `${before}${from}.${name}(${fileOf(from, shown, mapping.files)}${on === null ? '' : `:${on}`})`;
      const calls = callsAt(known.methods.get(method) ?? [], line);
      if (calls.length === 0) return [write(lead, known.name, method, line)];
      return calls.flatMap((rows, i) => rows.map((row) => write(i === 0 ? lead : lead.replace('at ', '<OR> at '), row.owner ?? known.name, row.name, line === null && row.from !== 0 ? null : lineOf(row, line))));
    })
    .join('\n');
}

/** Whether a file is packed (`.gz`), by its first two bytes. */
async function isPacked(file: Blob): Promise<boolean> {
  const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  return head[0] === 0x1f && head[1] === 0x8b;
}

async function* textOf(file: Blob, onRead: (share: number) => void): AsyncGenerator<string> {
  let read = 0;
  const counted = file.stream().pipeThrough(
    new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
      transform(chunk, controller) {
        read += chunk.byteLength;
        onRead(file.size > 0 ? Math.min(1, read / file.size) : 1);
        controller.enqueue(chunk);
      },
    }),
  );
  const reader = ((await isPacked(file)) ? counted.pipeThrough(new DecompressionStream('gzip')) : counted).pipeThrough(new TextDecoderStream()).getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

/** Reads the mapping somebody chose, as text or packed (`.gz`); `onRead` hears how far it is (0 to 1). */
export async function readMappingFile(file: Blob, stacks: readonly string[], onRead: (share: number) => void = () => undefined): Promise<Mapping> {
  try {
    return await readMapping(textOf(file, onRead), stacks);
  } catch (error) {
    // Broken packing, or bytes that are no text.
    throw error instanceof MappingError ? error : new MappingError('not_mapping');
  }
}
