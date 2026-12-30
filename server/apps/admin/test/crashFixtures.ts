import { CRASH_FAULT_DAYS, CRASH_LIST_DAYS, type AdminCrashDetail, type AdminCrashFault, type AdminCrashOverview, type AdminCrashSample } from '@app/shared';

/** The crash pages' answers, as the API sends them (read on 2026-12-30), and what R8 wrote for a small program with stacks of it. */

const DAY_MS = 86_400_000;
const LAST_DAY = Date.parse('2026-12-30T00:00:00.000Z');

/** The last `count` days with these reports, today last (the days before the figures given are empty). */
export const days = (count: number, reports: readonly number[]): { day: string; reports: number }[] =>
  Array.from({ length: count }, (_, i) => ({
    day: new Date(LAST_DAY - (count - 1 - i) * DAY_MS).toISOString().slice(0, 10),
    reports: reports[i - (count - reports.length)] ?? 0,
  }));

export function fault(overrides: Partial<AdminCrashFault> = {}): AdminCrashFault {
  return {
    id: '7',
    kind: 'crash',
    error: 'java.lang.IllegalStateException',
    place: 'a.a',
    reports: 34,
    days: 3,
    phones: 5,
    firstSeenAt: '2026-12-28T08:00:00.000Z',
    lastSeenAt: '2026-12-30T09:14:03.120Z',
    firstBuild: 41,
    lastBuild: 42,
    lastBuildReports: 21,
    state: 'open',
    solvedBuild: null,
    ...overrides,
  };
}

export function overview(overrides: Partial<AdminCrashOverview> = {}): AdminCrashOverview {
  return {
    enabled: true,
    keepDays: 90,
    builds: [
      { build: 42, name: '1.4.2', faults: 3, reports: 26 },
      { build: 41, name: '1.4.1', faults: 2, reports: 40 },
      { build: 39, name: '39', faults: 1, reports: 6 },
    ],
    days: days(CRASH_LIST_DAYS, [2, 0, 5, 9, 14, 21]),
    ...overrides,
  };
}

/** The small program of these tests, as R8 9.6 wrote its mapping. */
export const MAPPING = `# compiler: R8
# compiler_version: 9.6.0-alpha15
# {"id":"com.android.tools.r8.mapping","version":"2.2"}
# pg_map_id: eacaeeacc9bfddfbdb782387651e47d9295046f161dd0816b9d1318801f04a87
# pg_map_hash: SHA-256 eacaeeacc9bfddfbdb782387651e47d9295046f161dd0816b9d1318801f04a87
app.sample.Loader -> a:
# {"id":"sourceFile","fileName":"Loader.java"}
    int size -> a
    1:2:void <init>(int):6:7 -> <init>
    1:2:void fail(int):23:24 -> a
    1:5:void load(int):15:19 -> b
    6:6:void load(int):17:17 -> b
app.sample.Main -> app.sample.Main:
# {"id":"sourceFile","fileName":"Main.java"}
    1:6:void main(java.lang.String[]):8:13 -> main
    7:7:void app.sample.Screen$Inner$1.run():56:56 -> main
    7:7:void app.sample.Screen$Inner.go(int):60 -> main
    7:7:void main(java.lang.String[]):13 -> main
    8:8:void main(java.lang.String[]):10:10 -> main
    9:11:void app.sample.Screen.wrapped():38:40 -> main
    9:11:void main(java.lang.String[]):14 -> main
    12:14:void main(java.lang.String[]):10:12 -> main
    15:23:void main(java.lang.String[]):10:18 -> main
app.sample.Screen -> c:
# {"id":"sourceFile","fileName":"Screen.java"}
    java.lang.String[] args -> a
    int seen -> b
    1:2:void <init>(java.lang.String[]):9:10 -> <init>
    1:1:int app.sample.Loader.half(int):11:11 -> a
    1:1:int check(int):24 -> a
    2:2:int check(int):22:22 -> a
    3:6:void open():14:17 -> a
    7:7:void each(java.util.List):28:28 -> a
    8:10:void lambda$each$0(java.lang.String):29:31 -> a
app.sample.Screen$Inner -> R8$$REMOVED$$CLASS$$1:
# {"id":"sourceFile","fileName":"Screen.java"}
app.sample.Screen$Inner$1 -> R8$$REMOVED$$CLASS$$0:
# {"id":"sourceFile","fileName":"Screen.java"}
app.sample.Screen$LoadFailed -> b:
# {"id":"sourceFile","fileName":"Screen.java"}
    1:1:void <init>(java.lang.Throwable):46:46 -> <init>
      # {"id":"com.android.tools.r8.residualsignature","signature":"(Ljava/lang/IllegalStateException;)V"}
`;

/** Its stacks as a phone sends them, each with what the Android SDK's `retrace` makes of it. */
export const STACKS = {
  folded: {
    kept: ['java.lang.IllegalStateException', '\tat a.a(SourceFile:2)', '\tat a.b(SourceFile:6)', '\tat c.a(SourceFile:6)', '\tat app.sample.Main.main(SourceFile:16)'],
    readable: [
      'java.lang.IllegalStateException',
      '\tat app.sample.Loader.fail(Loader.java:24)',
      '\tat app.sample.Loader.load(Loader.java:17)',
      '\tat app.sample.Screen.open(Screen.java:17)',
      '\tat app.sample.Main.main(Main.java:11)',
    ],
  },
  lambda: {
    kept: [
      'java.lang.IllegalStateException',
      '\tat a.a(SourceFile:2)',
      '\tat a.b(SourceFile:6)',
      '\tat c.a(SourceFile:10)',
      '\tat java.lang.Iterable.forEach(Iterable.java:75)',
      '\tat c.a(SourceFile:7)',
      '\tat app.sample.Main.main(SourceFile:14)',
    ],
    readable: [
      'java.lang.IllegalStateException',
      '\tat app.sample.Loader.fail(Loader.java:24)',
      '\tat app.sample.Loader.load(Loader.java:17)',
      '\tat app.sample.Screen.lambda$each$0(Screen.java:31)',
      '\tat java.lang.Iterable.forEach(Iterable.java:75)',
      '\tat app.sample.Screen.each(Screen.java:28)',
      '\tat app.sample.Main.main(Main.java:12)',
    ],
  },
  inner: {
    kept: ['java.lang.IllegalStateException', '\tat a.a(SourceFile:2)', '\tat a.b(SourceFile:6)', '\tat app.sample.Main.main(SourceFile:7)'],
    readable: [
      'java.lang.IllegalStateException',
      '\tat app.sample.Loader.fail(Loader.java:24)',
      '\tat app.sample.Loader.load(Loader.java:17)',
      '\tat app.sample.Screen$Inner$1.run(Screen.java:56)',
      '\tat app.sample.Screen$Inner.go(Screen.java:60)',
      '\tat app.sample.Main.main(Main.java:13)',
    ],
  },
  cause: {
    kept: ['b', '\tat app.sample.Main.main(SourceFile:11)', 'Caused by: java.lang.IllegalStateException', '\tat a.a(SourceFile:2)', '\tat a.b(SourceFile:6)', '\tat app.sample.Main.main(SourceFile:9)'],
    readable: [
      'app.sample.Screen$LoadFailed',
      '\tat app.sample.Screen.wrapped(Screen.java:40)',
      '\tat app.sample.Main.main(Main.java:14)',
      'Caused by: java.lang.IllegalStateException',
      '\tat app.sample.Loader.fail(Loader.java:24)',
      '\tat app.sample.Loader.load(Loader.java:17)',
      '\tat app.sample.Screen.wrapped(Screen.java:38)',
      '\tat app.sample.Main.main(Main.java:14)',
    ],
  },
} as const;

export function sample(overrides: Partial<AdminCrashSample> = {}): AdminCrashSample {
  return {
    id: '70',
    happenedAt: '2026-12-30T09:14:03.120Z',
    build: 42,
    buildName: '1.4.2',
    store: 'bazaar',
    phone: 'samsung SM-A546E',
    android: '14',
    screen: 'Conversation',
    freeMemoryMb: 412,
    lowMemory: false,
    openSeconds: 184,
    stack: STACKS.folded.kept.join('\n'),
    ...overrides,
  };
}

export function detail(overrides: Partial<AdminCrashDetail> = {}): AdminCrashDetail {
  return {
    ...fault(),
    lowMemory: 17,
    solvedAt: null,
    solvedBy: null,
    returnedAt: null,
    builds: [
      { build: 42, name: '1.4.2', reports: 21, lastSeenAt: '2026-12-30T09:14:03.120Z' },
      { build: 41, name: '1.4.1', reports: 13, lastSeenAt: '2026-12-29T21:40:00.000Z' },
    ],
    dayReports: days(CRASH_FAULT_DAYS, [4, 9, 21]),
    where: {
      phones: [
        { value: 'samsung SM-A546E', reports: 20 },
        { value: 'Xiaomi 2201117TG', reports: 9 },
        { value: '', reports: 5 },
      ],
      androids: [
        { value: '14', reports: 24 },
        { value: '8.1.0', reports: 10 },
      ],
      screens: [{ value: 'Conversation', reports: 34 }],
      stores: [
        { value: 'bazaar', reports: 30 },
        { value: 'play', reports: 4 },
      ],
    },
    samples: [sample(), sample({ id: '69', build: 41, buildName: '1.4.1', happenedAt: '2026-12-29T21:40:00.000Z', phone: 'Xiaomi 2201117TG', lowMemory: true, freeMemoryMb: 90 })],
    ...overrides,
  };
}
