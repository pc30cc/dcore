import { describe, expect, it } from 'vitest';
import {
  ADMIN_CONFIG_BOUNDS,
  CRASH_REPORTS_BOUNDS,
  CRASH_REPORTS_DEFAULT,
  CRASH_STACK_MAX,
  adminConfigKeys,
  appConfigFallbacks,
  cleanStack,
  configSchema,
  crashAndroid,
  crashBuildName,
  crashFaultOf,
  crashLineKind,
  crashPhone,
  crashReportBodySchema,
  crashScreen,
  isCrashScreen,
  parseAppConfigValue,
} from '../src/index.js';

/**
 * A crash report must never carry what somebody wrote or who they are. The
 * app sends names only, but a stack is text, and text is where such things
 * hide: an exception's message, a thread's name, a path. So the server reads
 * each line and writes out only the parts that are a program's own.
 */

/** Things a message could hold; none may come out of any field. */
const SECRETS = [
  'سلام عزیزم، شماره‌ام ۰۹۱۲۳۴۵۶۷۸۹ است',
  'sara.example@mail.test',
  '+989123456789',
  '09123456789',
  '6037991234567890',
  'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl',
  '7c9e6679-7425-40de-944b-e07fc1f90ae7',
  '1287390234923417850',
  'https://example.com/u/sara?token=abc',
  '/data/user/0/com.example.app/files/sara.jpg',
  'hello there my love',
];

describe('cleanStack', () => {
  it('keeps the classes and the frames of a stack with its causes', () => {
    const raw = [
      'java.lang.RuntimeException: Unable to resume activity {com.example/a.b.C}: java.lang.IllegalStateException: no item 09123456789',
      '\tat android.app.ActivityThread.performResumeActivity(ActivityThread.java:5093)',
      '\tat a.b.c(SourceFile:12)',
      '\tat a.b.c.<init>(Unknown Source:7)',
      '\tat com.example.app.Chat$send$1.invokeSuspend(Chat.kt:88)',
      '\tat java.lang.reflect.Method.invoke(Native Method)',
      'Caused by: java.lang.IllegalStateException: sara.example@mail.test is not in the list',
      '\tat a.b.d(SourceFile:48)',
      '\t... 9 more',
      '\tSuppressed: a.b.E: secret',
    ].join('\n');
    expect(cleanStack(raw).split('\n')).toEqual([
      'java.lang.RuntimeException',
      '\tat android.app.ActivityThread.performResumeActivity(ActivityThread.java:5093)',
      '\tat a.b.c(SourceFile:12)',
      '\tat a.b.c.<init>(Unknown Source:7)',
      '\tat com.example.app.Chat$send$1.invokeSuspend(Chat.kt:88)',
      '\tat java.lang.reflect.Method.invoke(Native Method)',
      'Caused by: java.lang.IllegalStateException',
      '\tat a.b.d(SourceFile:48)',
      '\t... 9 more',
      'Suppressed: a.b.E',
    ]);
  });

  it.each(SECRETS)('drops %s wherever it stands', (secret) => {
    const raw = [
      secret,
      `java.lang.IllegalStateException: ${secret}`,
      `Caused by: a.b.c: ${secret}`,
      `Caused by: ${secret}`,
      `\tat ${secret}`,
      `\tat a.b.c(${secret})`,
      `\tat a.b.c(${secret}:12)`,
      `\tat a.b.c(SourceFile:12) ${secret}`,
      `\tat ${secret}.b.c(SourceFile:12)`,
      `"${secret}" prio=5 tid=1 Runnable`,
      `  #00 pc 0004d1a0 ${secret} (${secret}+12)`,
      `  #01 pc 0004d1a0 /data/app/${secret}/libapp.so (${secret})`,
      `... ${secret} more`,
      `Suppressed: ${secret}`,
      `Process: com.example.app, PID: 4242 ${secret}`,
    ].join('\n');
    const clean = cleanStack(raw);
    for (const part of [secret, ...secret.split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 3)]) {
      expect(clean, part).not.toContain(part);
    }
    expect(clean).toContain('java.lang.IllegalStateException');
    expect(clean).toContain('\tat a.b.c(Unknown Source)');
  });

  it.each([
    ['androidx.compose.material3.TextKt.Text--4IGK_g(Text.kt:120)'],
    ['androidx.compose.runtime.ComposerImpl.doCompose-aFTiNEg(Composer.kt:3759)'],
    ['kotlinx.coroutines.scheduling.CoroutineScheduler$Worker.run(CoroutineScheduler.kt:684)'],
    ['com.android.org.conscrypt.OpenSSLX509CertificateFactory.generateCertificate(OpenSSLX509CertificateFactory.java:224)'],
    ['com.android.server.am.ActivityManagerService.-$$Nest$fgetmLock(Unknown Source:0)'],
    ['okhttp3.internal.http2.Http2Connection$ReaderRunnable.invoke(Http2Connection.kt:618)'],
    ['a.b$c$1.<clinit>(SourceFile:3)'],
    ['$Proxy12.get(Unknown Source)'],
    ['app.core.ComposableSingletons$ChatKt$lambda$-1083254367$1.invoke(Chat.kt:9)', 'app.core.ComposableSingletons$ChatKt$lambda$$1.invoke(Chat.kt:9)'],
    ['app.core.Chat.$r8$lambda$-bmN9wrgS0J2bXe1tn1ivsf3KjQ(Unknown Source:0)', 'app.core.Chat.$r8$lambda(Unknown Source:0)'],
    ['java.base/java.lang.Thread.run(Thread.java:1012)', 'java.lang.Thread.run(Thread.java:1012)'],
  ])('keeps the frame %s', (frame, expected = frame) => {
    expect(cleanStack(`at ${frame}`)).toBe(`\tat ${expected}`);
  });

  it('is plain Latin text, in whole lines, never longer than a report may be', () => {
    const clean = cleanStack(Array.from({ length: 2_000 }, (_, i) => `at com.example.app.Screen.draw(Screen.kt:${i})`).join('\r\n'));
    expect(clean.length).toBeLessThanOrEqual(CRASH_STACK_MAX);
    expect(clean.length).toBeGreaterThan(CRASH_STACK_MAX - 100);
    for (const line of clean.split('\n')) expect(line).toMatch(/^\tat com\.example\.app\.Screen\.draw\(Screen\.kt:\d+\)$/);
    expect(clean).toMatch(/^[\t\n\x20-\x7e]*$/);
    expect(cleanStack('')).toBe('');
    expect(cleanStack('نه یک کلاس، نه یک فریم')).toBe('');
  });

  it('reads what R8 writes: a map id for a file, a class with no package', () => {
    const raw = ['T4: x', '\tat T4.a(r8-map-id-3f0c9a1be7:23)', '\tat ab.B(Unknown Source:3)', '\tat b1.c.R(PG:9)', '\tat c.a$$ExternalSyntheticLambda3.run(D8$$SyntheticClass:0)'].join('\n');
    expect(cleanStack(raw)).toBe(['T4', '\tat T4.a(r8-map-id-3f0c9a1be7:23)', '\tat ab.B(Unknown Source:3)', '\tat b1.c.R(PG:9)', '\tat c.a$$ExternalSyntheticLambda3.run(D8$$SyntheticClass:0)'].join('\n'));
  });

  it('reads a native stack, and cuts the paths and build ids', () => {
    const raw = [
      '*** *** *** *** *** *** *** ***',
      "Build fingerprint: 'samsung/a54/a54:14/UP1A/A546EXXU:user/release-keys'",
      'pid: 4242, tid: 4300, name: sara  >>> com.example.app <<<',
      '      #00 pc 000000000004e0c8  /apex/com.android.runtime/lib64/bionic/libc.so (abort+168) (BuildId: 1a2b3c4d5e6f)',
      '      #01 pc 00000000001d8f30  /data/app/~~Zk1x==/com.example.app-9dkE==/lib/arm64/libopus.so (opus_encode_native+44)',
      '      #02 pc 0000000000012345  /data/app/~~Zk1x==/com.example.app-9dkE==/base.apk!libfoo.so (offset 0x2000)',
      '  native: #03 pc 0000000000000b1c  [anon:scudo] (???)',
    ].join('\n');
    expect(cleanStack(raw)).toBe(['\t#00 pc 4e0c8 libc.so (abort+168)', '\t#01 pc 1d8f30 libopus.so (opus_encode_native+44)', '\t#02 pc 12345 libfoo.so', '\t#03 pc b1c unknown'].join('\n'));
  });
});

describe('crashFaultOf', () => {
  const stack = (...lines: string[]) => cleanStack(lines.join('\n'));
  const base = stack('java.lang.IllegalStateException', 'at android.os.Handler.a(Handler.java:1)', 'at a.b.c(SourceFile:12)', 'at a.b.d(SourceFile:20)', 'at c.d.e(SourceFile:3)', 'at f.g.h(SourceFile:4)');

  it('names a fault by its error and its first frame outside the platform', () => {
    expect(crashFaultOf('crash', base, 'Chat')).toMatchObject({ error: 'java.lang.IllegalStateException', place: 'a.b.c' });
  });

  it('is the same fault whatever the line numbers, the platform around it or the frames below the third', () => {
    const { key } = crashFaultOf('crash', base, 'Chat');
    const same = stack('java.lang.IllegalStateException', 'at android.os.Looper.b(Looper.java:7)', 'at a.b.c(SourceFile:99)', 'at java.util.A.b(A.java:1)', 'at a.b.d(SourceFile:2)', 'at c.d.e(Unknown Source:3)', 'at x.y.z(SourceFile:4)');
    expect(crashFaultOf('crash', same, 'Deck').key).toBe(key);
  });

  it('is another fault with another kind, error or top frame', () => {
    const { key } = crashFaultOf('crash', base, 'Chat');
    expect(crashFaultOf('anr', base, 'Chat').key).not.toBe(key);
    expect(crashFaultOf('crash', base.replace('IllegalState', 'NullPointer'), 'Chat').key).not.toBe(key);
    expect(crashFaultOf('crash', base.replace('a.b.c', 'a.b.z'), 'Chat').key).not.toBe(key);
  });

  it('goes by the last cause, and never by what was suppressed', () => {
    const caused = stack(
      'java.lang.RuntimeException',
      'at a.a.outer(SourceFile:1)',
      'Suppressed: java.io.IOException',
      'at z.z.closing(SourceFile:5)',
      'Caused by: java.lang.NullPointerException',
      'at a.b.inner(SourceFile:2)',
      '... 4 more',
    );
    expect(crashFaultOf('crash', caused, '')).toMatchObject({ error: 'java.lang.NullPointerException', place: 'a.b.inner' });
  });

  it('takes the frames of the error around when the cause is all platform', () => {
    const caused = stack('java.lang.RuntimeException', 'at a.a.outer(SourceFile:1)', 'Caused by: java.io.IOException', 'at java.net.Socket.connect(Socket.java:2)');
    expect(crashFaultOf('crash', caused, '')).toMatchObject({ error: 'java.io.IOException', place: 'a.a.outer' });
  });

  it('does not count what a compiler numbers', () => {
    const of = (n: number) => crashFaultOf('crash', stack('a.b.E', `at com.x.Chat$send$${n}.invoke(Chat.kt:1)`, `at com.x.Chat$$ExternalSyntheticLambda${n}.run(Unknown Source:2)`), '').key;
    expect(of(1)).toBe(of(7));
  });

  it('goes by the platform when nothing else is there, and by the screen when no frame is', () => {
    expect(crashFaultOf('anr', stack('at android.os.MessageQueue.nativePollOnce(Native method)'), 'Chat').place).toBe('android.os.MessageQueue.nativePollOnce');
    const memory = crashFaultOf('memory', '', 'Chat');
    expect(memory).toMatchObject({ error: null, place: 'Chat' });
    expect(isCrashScreen(memory.place!)).toBe(true);
    expect(memory.key).not.toBe(crashFaultOf('memory', '', 'Deck').key);
    expect(crashFaultOf('memory', '', '').place).toBeNull();
    expect(isCrashScreen('a.b')).toBe(false);
    expect(isCrashScreen('libfoo.so 4e0c8')).toBe(false);
  });

  it('names a native fault after the first library that is not the system\'s', () => {
    const native = stack('#00 pc 04e0c8 /apex/lib64/bionic/libc.so (abort+168)', '#01 pc 01d8f30 /data/app/x/libopus.so (opus_encode+44)', '#02 pc 0123 /data/app/x/libopus.so');
    expect(crashFaultOf('native', native, '')).toMatchObject({ error: null, place: 'libopus.so opus_encode' });
    expect(crashFaultOf('native', native.replace('+44', '+51'), '').key).toBe(crashFaultOf('native', native, '').key);
  });

  it('tells the lines of a kept stack apart for its reader: the errors, the app\'s own frames, the phone\'s', () => {
    const kept = stack(
      'java.lang.RuntimeException: hello',
      'at android.os.Handler.dispatchMessage(Handler.java:106)',
      'at a.b.c(SourceFile:12)',
      '#00 pc 04e0c8 /apex/lib64/bionic/libc.so (abort+168)',
      '#01 pc 01d8f30 /data/app/x/libopus.so (opus_encode+44)',
      '... 9 more',
      'Caused by: a.d',
      'Suppressed: java.io.IOException',
    );
    expect(kept.split('\n').map(crashLineKind)).toEqual(['error', 'platform', 'own', 'platform', 'own', 'platform', 'error', 'error']);
  });
});

describe('the other fields', () => {
  it('take a maker, a model, a version and a screen, and nothing that is not one', () => {
    expect(crashPhone('samsung', 'SM-A546E')).toBe('samsung SM-A546E');
    expect(crashPhone('Xiaomi', '2201117TG')).toBe('Xiaomi 2201117TG');
    expect(crashPhone('HUAWEI', 'HUAWEI P30 lite')).toBe('HUAWEI P30 lite');
    expect(crashPhone('OnePlus', 'IN2023 (Global)')).toBe('OnePlus IN2023 (Global)');
    expect(crashPhone(undefined, 'Pixel 8')).toBe('Pixel 8');
    expect(crashPhone('Nokia', undefined)).toBe('Nokia');
    expect(crashAndroid('14')).toBe('14');
    expect(crashAndroid('8.1.0')).toBe('8.1.0');
    expect(crashScreen('Conversation')).toBe('Conversation');
    // A route with its arguments keeps its name alone.
    expect(crashScreen('Conversation/1287390234923417850')).toBe('Conversation');
    expect(crashBuildName('1.4.0-beta2', 7)).toBe('1.4.0-beta2');
    expect(crashBuildName('the best build', 7)).toBe('7');
    expect(crashBuildName(undefined, 7)).toBe('7');
    for (const secret of SECRETS) {
      const words = secret.split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 5);
      for (const value of [crashPhone(secret, secret), crashAndroid(secret), crashBuildName(secret, 7)]) {
        for (const word of words) expect(value, `${secret} -> ${value}`).not.toContain(word);
      }
      expect(crashScreen(secret).length).toBeLessThanOrEqual(40);
    }
  });
});

describe('the report body', () => {
  const body = { kind: 'crash', build: 42, store: 'bazaar', stack: 'a.b.C\n\tat a.b.c(SourceFile:1)' };

  it('has no place for a message, an account, a device or a token', () => {
    const parsed = crashReportBodySchema.parse({ ...body, message: 'sara 09123456789', userId: '1', deviceId: 'x', installId: 'y', token: 'z', cause: 'w', phone: '+98' });
    expect(parsed).toEqual({ ...body, lowMemory: false });
    expect(Object.keys(crashReportBodySchema.shape).sort()).toEqual(
      ['at', 'build', 'buildName', 'freeMemoryMb', 'kind', 'lowMemory', 'maker', 'model', 'openSeconds', 'osVersion', 'screen', 'stack', 'store'],
    );
  });

  it('counts a report whose details do not fit, without them', () => {
    const parsed = crashReportBodySchema.parse({ ...body, model: 'x'.repeat(500), freeMemoryMb: -4, openSeconds: 'long', at: 'yesterday', osVersion: 14 });
    expect(parsed).toEqual({ ...body, lowMemory: false });
  });

  it('refuses a report without a kind, a build, a store or a stack, or with a stack over 16 KB', () => {
    for (const bad of [{ ...body, kind: 'oops' }, { ...body, build: 0 }, { ...body, build: 1.5 }, { ...body, store: 'web' }, { ...body, stack: undefined }, { ...body, stack: 'x'.repeat(CRASH_STACK_MAX + 1) }]) {
      expect(crashReportBodySchema.safeParse(bad).success, JSON.stringify(bad).slice(0, 80)).toBe(false);
    }
    expect(crashReportBodySchema.safeParse({ ...body, stack: '' }).success).toBe(true);
  });
});

describe('crash.reports', () => {
  it('is on at five a day and ninety days without a row, within the panel\'s bounds', () => {
    expect(appConfigFallbacks['crash.reports']).toEqual({ enabled: true, per_day: 5, keep_days: 90 });
    expect(CRASH_REPORTS_DEFAULT).toEqual({ enabled: true, per_day: 5, keep_days: 90 });
    expect(ADMIN_CONFIG_BOUNDS.crashReports).toEqual(CRASH_REPORTS_BOUNDS);
    expect(adminConfigKeys['crash.reports']).toEqual({ write: 'config.write' });
    expect(parseAppConfigValue('crash.reports', { enabled: false, per_day: 50, keep_days: 7 })).toEqual({ enabled: false, per_day: 50, keep_days: 7 });
    for (const bad of [{ enabled: true, per_day: 0, keep_days: 90 }, { enabled: true, per_day: 51, keep_days: 90 }, { enabled: true, per_day: 5, keep_days: 6 }, { enabled: true, per_day: 5, keep_days: 366 }, { enabled: true, per_day: 5 }]) {
      expect(() => parseAppConfigValue('crash.reports', bad), JSON.stringify(bad)).toThrow(/crash\.reports/);
    }
  });

  it('reaches the apps in /v1/config, off when an older server leaves it out', () => {
    const field = configSchema.shape.crashReports;
    expect(field.parse({ enabled: true, perDay: 5 })).toEqual({ enabled: true, perDay: 5 });
    expect(field.parse(undefined)).toEqual({ enabled: false, perDay: 5 });
  });
});
