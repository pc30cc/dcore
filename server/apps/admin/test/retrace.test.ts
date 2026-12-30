// @vitest-environment node
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { MappingError, readMapping, readMappingFile, retrace } from '../src/lib/retrace';
import { MAPPING, STACKS } from './crashFixtures';

/**
 * Reading a shrunk stack with its build's `mapping.txt` in the browser. The
 * expected lines are what the Android SDK's `retrace` command prints for the
 * same files.
 */

async function* inPiecesOf(text: string, size: number): AsyncGenerator<string> {
  for (let at = 0; at < text.length; at += size) yield text.slice(at, at + size);
}

const read = async (stack: string, mapping = MAPPING, size = 4096) => retrace(stack, await readMapping(inPiecesOf(mapping, size), [stack]));
const lines = (rows: readonly string[]) => rows.join('\n');
const why = (reading: Promise<unknown>) =>
  reading.then(
    () => 'read',
    (error: unknown) => (error instanceof MappingError ? error.problem : 'another error'),
  );

/** Frames R8 leaves in more ways than the small program shows: alternatives, methods whose lines were kept, a class from another file, compiler-made ones. */
const MANY = lines([
  '# compiler: R8',
  '# {"id":"com.android.tools.r8.mapping","version":"2.2"}',
  '# pg_map_id: 5f3a1c9',
  'app.sample.chat.ChatScreen -> d.b:',
  '# {"id":"sourceFile","fileName":"ChatScreen.kt"}',
  '    int seen -> a',
  '    1:1:void <init>():20:20 -> <init>',
  '    1:3:void open(int):31:33 -> a',
  '    4:4:void app.sample.chat.ChatLoader.load(int):58:58 -> a',
  '    4:4:void open(int):35 -> a',
  '    5:5:void close():40:40 -> a',
  '    void plain(int) -> c',
  '    void other() -> c',
  '    1:9:void folded():70:70 -> e',
  'app.sample.chat.ChatLoader -> d.a:',
  '# {"id":"sourceFile","fileName":"ChatLoader.kt"}',
  '    void load(int) -> a',
  'app.sample.chat.ChatScreen$$ExternalSyntheticLambda0 -> d.c:',
  '# {"id":"sourceFile","fileName":"R8$$SyntheticClass"}',
  '# {"id":"com.android.tools.r8.synthesized"}',
  '    1:1:void app.sample.chat.ChatScreen.onSent(java.lang.String):62:62 -> run',
  '    1:1:void run():0:0 -> run',
  '      # {"id":"com.android.tools.r8.synthesized"}',
  '    0:5:void <init>(app.sample.chat.ChatScreen):0:0 -> <init>',
  '      # {"id":"com.android.tools.r8.synthesized"}',
  '      # {"id":"com.android.tools.r8.residualsignature","signature":"(Ld/b;)V"}',
  'app.sample.chat.LoadFailed -> d.e:',
  '# {"id":"sourceFile","fileName":"LoadFailed.kt"}',
]);

describe('the mapping reader', () => {
  it.each(Object.entries(STACKS))('reads a %s stack as the SDK does', async (_name, { kept, readable }) => {
    expect(await read(lines(kept))).toBe(lines(readable));
  });

  it('reads the same however the file is cut into pieces', async () => {
    for (const size of [1, 7, 64, 100_000]) expect(await read(lines(STACKS.cause.kept), MAPPING, size)).toBe(lines(STACKS.cause.readable));
    expect(await read(lines(STACKS.cause.kept), MAPPING.replaceAll('\n', '\r\n'), 13)).toBe(lines(STACKS.cause.readable));
  });

  it('writes a folded call on its own line, from the file it was written in', async () => {
    expect(await read('d.e\n\tat d.b.a(SourceFile:4)', MANY)).toBe('app.sample.chat.LoadFailed\n\tat app.sample.chat.ChatLoader.load(ChatLoader.kt:58)\n\tat app.sample.chat.ChatScreen.open(ChatScreen.kt:35)');
    // What the compiler wraps a lambda in is no call of the source's: only the one inside it is, and a frame that is nothing else goes.
    expect(await read('\tat d.c.run(SourceFile:1)', MANY)).toBe('\tat app.sample.chat.ChatScreen.onSent(ChatScreen.kt:62)');
    expect(await read('\tat d.b.e(SourceFile:7)\n\tat d.c.<init>(SourceFile:3)\n\tat d.b.e(SourceFile:7)', MANY)).toBe('\tat app.sample.chat.ChatScreen.folded(ChatScreen.kt:70)\n\tat app.sample.chat.ChatScreen.folded(ChatScreen.kt:70)');
  });

  it('reads the numbers a phone writes in place of lines (places in the code, from 0) and the calls nobody wrote', async () => {
    // As R8 9.6 writes them for a phone of Android 8 or newer.
    const places = lines([
      'app.sample.Main -> app.sample.Main:',
      '# {"id":"sourceFile","fileName":"Main.java"}',
      '    0:9:void main(java.lang.String[]):8:8 -> main',
      '    46:51:void app.sample.Loader.fail(int):24:24 -> main',
      '    46:51:void app.sample.Loader.load(int):17 -> main',
      '    46:51:void main(java.lang.String[]):13 -> main',
      '    102:105:java.util.List java.util.List.of(java.lang.Object,java.lang.Object):0:0 -> main',
      '    102:105:void main(java.lang.String[]):12 -> main',
      'app.sample.Loader -> R8$$REMOVED$$CLASS$$0:',
      '# {"id":"sourceFile","fileName":"Loader.java"}',
    ]);
    expect(await read('\tat app.sample.Main.main(SourceFile:48)', places)).toBe('\tat app.sample.Loader.fail(Loader.java:24)\n\tat app.sample.Loader.load(Loader.java:17)\n\tat app.sample.Main.main(Main.java:13)');
    expect(await read('\tat app.sample.Main.main(Unknown Source:104)', places)).toBe('\tat java.util.List.of(List.java)\n\tat app.sample.Main.main(Main.java:12)');
    for (const start of ['SourceFile', 'Unknown Source', 'SourceFile:0', 'SourceFile:9']) expect(await read(`\tat app.sample.Main.main(${start})`, places)).toBe('\tat app.sample.Main.main(Main.java:8)');
  });

  it('names every method a frame may stand for when its line does not tell', async () => {
    expect(await read('\tat d.b.a(SourceFile)', MANY)).toBe('\tat app.sample.chat.ChatScreen.close(ChatScreen.kt)\n\t<OR> at app.sample.chat.ChatScreen.open(ChatScreen.kt)');
    expect(await read('\tat d.b.c(SourceFile:12)', MANY)).toBe('\tat app.sample.chat.ChatScreen.other(ChatScreen.kt:12)\n\t<OR> at app.sample.chat.ChatScreen.plain(ChatScreen.kt:12)');
  });

  it('leaves what the file does not know as it is, and never guesses', async () => {
    const stack = lines([
      '\tat d.b.zz(SourceFile:7)',
      '\tat d.b.a(SourceFile:99)',
      '\tat d.b.e(SourceFile:7)',
      '\tat x.y(SourceFile:3)',
      '\tat android.os.Handler.dispatchMessage(Handler.java:106)',
      '\t#03 pc 4d1a0 libfoo.so (symbol+12)',
      '\t... 12 more',
      'Caused by: x.z',
    ]);
    expect(await read(stack, MANY)).toBe(
      lines([
        '\tat app.sample.chat.ChatScreen.zz(ChatScreen.kt:7)',
        '\tat app.sample.chat.ChatScreen.a(ChatScreen.kt:99)',
        '\tat app.sample.chat.ChatScreen.folded(ChatScreen.kt:70)',
        '\tat x.y(SourceFile:3)',
        '\tat android.os.Handler.dispatchMessage(Handler.java:106)',
        '\t#03 pc 4d1a0 libfoo.so (symbol+12)',
        '\t... 12 more',
        'Caused by: x.z',
      ]),
    );
  });

  it('keeps the classes the stacks name and nothing else of the file', async () => {
    const mapping = await readMapping(inPiecesOf(MANY, 50), ['\tat d.b.a(SourceFile:4)']);
    expect([...mapping.classes.keys()]).toEqual(['d.b']);
    // The file of the class folded into it is needed too.
    expect([...mapping.files.keys()].sort()).toEqual(['app.sample.chat.ChatLoader', 'app.sample.chat.ChatScreen']);
  });

  it('says when it is another build’s, another file, or about other names', async () => {
    const frame = (id: string) => `\tat a.a(r8-map-id-${id}:2)`;
    expect(await read(frame('eacaeea'))).toBe('\tat app.sample.Loader.fail(Loader.java:24)');
    expect(await why(read(frame('5f3a1c9')))).toBe('other_build');
    expect(await why(read(lines(STACKS.folded.kept), 'What a nice day.\nIt is not a mapping -> at all\n'))).toBe('not_mapping');
    expect(await why(read(lines(STACKS.folded.kept), ''))).toBe('not_mapping');
    expect(await why(read(lines(STACKS.folded.kept), 'x'.repeat(1_200_000)))).toBe('not_mapping');
    expect(await why(read('\tat android.os.Handler.dispatchMessage(Handler.java:106)'))).toBe('no_names');
  });

  it('reads the file as text and packed, telling how far it is', async () => {
    const stack = lines(STACKS.inner.kept);
    for (const bytes of [Buffer.from(MAPPING), gzipSync(MAPPING)]) {
      const shares: number[] = [];
      const mapping = await readMappingFile(new Blob([new Uint8Array(bytes)]), [stack], (share) => shares.push(share));
      expect(retrace(stack, mapping)).toBe(lines(STACKS.inner.readable));
      expect(shares.at(-1)).toBe(1);
    }
    // Packed bytes that break off, and a file that is no text at all.
    expect(await why(readMappingFile(new Blob([new Uint8Array(gzipSync(MAPPING).subarray(0, 200))]), [stack]))).toBe('not_mapping');
    expect(await why(readMappingFile(new Blob([new Uint8Array(4096).fill(7)]), [stack]))).toBe('not_mapping');
  });
});
