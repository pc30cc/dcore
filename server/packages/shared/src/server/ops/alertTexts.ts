import { REPORT_ANSWER_HOURS } from '../../api/adminModeration.js';
import type { AlertKind } from '../../api/adminSystem.js';
import type { RestoreDrillOutcome } from '../../codes.js';

/**
 * The words of the alert messages, in the language ALERT_LOCALE names. A
 * message carries the kind's title, its figure and the time (UTC), nothing
 * else: no person, no public id, no host, URL or token. Figures name only
 * the system's own parts (a stream, a queue and job name, a partitioned
 * table) and counts (reports past their answer time: the count only).
 */

export const alertLocales = ['fa', 'en', 'tr'] as const;
export type AlertLocale = (typeof alertLocales)[number];

/** Why a process sends kv_down: kv-core does not answer, or answers with an error (it refuses writes, e.g. OOM under noeviction). */
export type KvDownReason = 'unreachable' | 'refusing';

/** What a condition found, before it is put in words. */
export type AlertFigure =
  | { kind: 'worker_down'; beatAgoMs: number }
  | { kind: 'kv_memory'; ratio: number }
  | {
      kind: 'backup';
      /** The database's part (null: fine, only the kv-core copies' part holds). */
      why: 'never' | 'failed' | 'late' | null;
      lastDoneAgoMs: number | null;
      /** The kv-core copies' part, when it holds: the newest copy run failed, was uploaded into a bucket that keeps versions, or ended this long ago. */
      kvCopy?: { why: 'failed' | 'kept' | 'late'; agoMs: number } | undefined;
    }
  | { kind: 'dead_letters'; streams: readonly { name: string; dead: number }[] }
  | { kind: 'stream_lag'; streams: readonly { name: string; waiting: number }[] }
  | { kind: 'partitions'; parents: readonly { parent: string; ahead: number }[] }
  | { kind: 'jobs_failed'; jobs: readonly { queue: string; name: string; count: number }[] }
  | { kind: 'kv_down'; role: 'api' | 'worker'; reason: KvDownReason; usedRatio: number | null }
  | { kind: 'reports_overdue'; count: number }
  | { kind: 'restore_drill'; why: 'failed' | 'late'; outcome: RestoreDrillOutcome; agoMs: number };

export type AlertState = 'firing' | 'cleared' | 'test';

/** A message as both channels carry it (the webhook's JSON is exactly these fields, `at` as ISO time). */
export interface AlertMessage {
  kind: AlertKind | 'test';
  state: AlertState;
  title: string;
  detail: string;
  atMs: number;
}

interface Words {
  tag: string;
  firing: string;
  cleared: string;
  title: Record<AlertKind | 'test', string>;
  /** kv_down's title when kv-core refuses writes. */
  kvRefusing: string;
  test: string;
  time: (at: string) => string;
  list: string;
  /** Between two parts of one figure. */
  sep: string;
  workerDown: (minutes: string) => string;
  kvMemory: (percent: string) => string;
  backupNever: string;
  backupFailed: string;
  backupLate: (hours: string) => string;
  backupFailedLate: (hours: string) => string;
  kvCopyFailed: string;
  /** Uploaded, nothing pruned: the bucket keeps old versions. */
  kvCopyKept: string;
  kvCopyLate: (hours: string) => string;
  /** What the newest restore drill ran into. */
  drillOutcome: Record<Exclude<RestoreDrillOutcome, 'done'>, string>;
  drillFailed: (what: string) => string;
  drillLate: (days: string) => string;
  deadLetters: (stream: string, n: string) => string;
  streamLag: (stream: string, n: string) => string;
  partitions: (parent: string, n: string) => string;
  jobsFailed: (job: string, n: string) => string;
  kvDown: Record<'api' | 'worker', string>;
  reportsOverdue: (n: string, hours: string) => string;
}

const WORDS: Record<AlertLocale, Words> = {
  fa: {
    tag: 'fa-IR',
    firing: 'هشدار',
    cleared: 'برطرف شد',
    title: {
      worker_down: 'پردازشگر پس\u200cزمینه از کار افتاده است',
      kv_memory: 'حافظهٔ پایگاه کلید-مقدار اصلی رو به پر شدن است',
      backup: 'پشتیبان\u200cگیری مشکل دارد',
      dead_letters: 'ورودی\u200cهای ناموفق در صف\u200cهای نوشتن',
      stream_lag: 'صف نوشتن عقب افتاده است',
      partitions: 'پارتیشن\u200cهای آینده کم است',
      jobs_failed: 'کارهای ناموفق زیاد شده است',
      kv_down: 'پایگاه کلید-مقدار اصلی در دسترس نیست',
      reports_overdue: 'گزارش\u200cها بیش از موعد بی\u200cپاسخ مانده\u200cاند',
      restore_drill: 'تمرین بازگردانی پشتیبان مشکل دارد',
      test: 'پیام آزمایشی هشدار',
    },
    kvRefusing: 'پایگاه کلید-مقدار اصلی نوشتن را رد می\u200cکند',
    test: 'کانال هشدار کار می\u200cکند.',
    time: (at) => `زمان: ${at} (UTC)`,
    list: '، ',
    sep: '؛ ',
    workerDown: (minutes) => `آخرین ضربان ${minutes} دقیقه پیش`,
    kvMemory: (percent) => `${percent} از سقف حافظه پر است`,
    backupNever: 'هیچ پشتیبان موفقی از پایگاه داده ثبت نشده است',
    backupFailed: 'آخرین پشتیبان پایگاه داده ناموفق بود',
    backupLate: (hours) => `آخرین پشتیبان موفق پایگاه داده ${hours} ساعت پیش`,
    backupFailedLate: (hours) => `آخرین پشتیبان پایگاه داده ناموفق بود؛ آخرین پشتیبان موفق ${hours} ساعت پیش`,
    kvCopyFailed: 'آخرین کپی پایگاه کلید-مقدار اصلی ناموفق بود',
    kvCopyKept: 'آخرین کپی پایگاه کلید-مقدار اصلی بارگذاری شد، اما مخزن نسخه\u200cهای قدیمی را نگه می\u200cدارد',
    kvCopyLate: (hours) => `آخرین کپی پایگاه کلید-مقدار اصلی ${hours} ساعت پیش`,
    drillOutcome: {
      no_backup: 'پشتیبانی پیدا نشد',
      restore_failed: 'بازگردانی ناموفق بود',
      checks_failed: 'نسخهٔ بازگردانده از بررسی رد شد',
      no_room: 'جای کافی روی دیسک نبود',
      interrupted: 'تمرین نیمه\u200cکاره متوقف شد',
      copy_left: 'نسخهٔ بازگردانده پاک نشد و روی دیسک ماند',
    },
    drillFailed: (what) => `آخرین تمرین: ${what}`,
    drillLate: (days) => `آخرین تمرین ${days} روز پیش`,
    deadLetters: (stream, n) => `${stream}: ${n} ورودی ناموفق`,
    streamLag: (stream, n) => `${stream}: ${n} در انتظار`,
    partitions: (parent, n) => `${parent}: ${n} دوره جلوتر`,
    jobsFailed: (job, n) => `${job}: ${n} بار در ۱۰ دقیقه`,
    kvDown: { api: 'از دید یک فرآیند API', worker: 'از دید پردازشگر پس\u200cزمینه' },
    reportsOverdue: (n, hours) => `گزارش\u200cهای باز بیش از ${hours} ساعت: ${n}`,
  },
  en: {
    tag: 'en-GB',
    firing: 'Alert',
    cleared: 'Resolved',
    title: {
      worker_down: 'The background worker has stopped',
      kv_memory: 'kv-core memory is filling up',
      backup: 'Backups are failing',
      dead_letters: 'Write-behind entries failed',
      stream_lag: 'A write-behind stream is backing up',
      partitions: 'Too few partitions made ahead',
      jobs_failed: 'Many jobs are failing',
      kv_down: 'kv-core is unreachable',
      reports_overdue: 'Reports are past their answer time',
      restore_drill: 'The restore drill is failing',
      test: 'Test alert',
    },
    kvRefusing: 'kv-core is refusing writes',
    test: 'The alert channel works.',
    time: (at) => `Time: ${at} UTC`,
    list: ', ',
    sep: '; ',
    workerDown: (minutes) => `Last beat ${minutes} min ago`,
    kvMemory: (percent) => `${percent} of maxmemory used`,
    backupNever: 'No database backup has succeeded yet',
    backupFailed: 'The newest database backup failed',
    backupLate: (hours) => `Last good database backup ${hours} h ago`,
    backupFailedLate: (hours) => `The newest database backup failed; last good one ${hours} h ago`,
    kvCopyFailed: 'The newest kv-core copy failed',
    kvCopyKept: 'The newest kv-core copy was uploaded, but the bucket keeps old versions',
    kvCopyLate: (hours) => `Last kv-core copy ${hours} h ago`,
    drillOutcome: {
      no_backup: 'no backup found',
      restore_failed: 'the restore failed',
      checks_failed: 'the restored copy failed its checks',
      no_room: 'not enough disk space',
      interrupted: 'it was stopped before the end',
      copy_left: 'the restored copy could not be dropped and is left on the disk',
    },
    drillFailed: (what) => `The newest drill: ${what}`,
    drillLate: (days) => `Last drill ${days} days ago`,
    deadLetters: (stream, n) => `${stream}: ${n} failed entries`,
    streamLag: (stream, n) => `${stream}: ${n} waiting`,
    partitions: (parent, n) => `${parent}: ${n} ahead`,
    jobsFailed: (job, n) => `${job}: ${n} in 10 min`,
    kvDown: { api: 'Seen from an API process', worker: 'Seen from the worker' },
    reportsOverdue: (n, hours) => `Open reports older than ${hours} h: ${n}`,
  },
  tr: {
    tag: 'tr-TR',
    firing: 'Uyarı',
    cleared: 'Giderildi',
    title: {
      worker_down: 'Arka plan işleyicisi durdu',
      kv_memory: 'kv-core belleği doluyor',
      backup: 'Yedeklemede sorun var',
      dead_letters: 'Yazma akışlarında başarısız kayıtlar',
      stream_lag: 'Bir yazma akışı birikiyor',
      partitions: 'İleriye yeterli bölüm yok',
      jobs_failed: 'Çok sayıda iş başarısız',
      kv_down: 'kv-core erişilemiyor',
      reports_overdue: 'Şikâyetler yanıt süresini aştı',
      restore_drill: 'Geri yükleme tatbikatı sorunlu',
      test: 'Test uyarısı',
    },
    kvRefusing: 'kv-core yazmaları reddediyor',
    test: 'Uyarı kanalı çalışıyor.',
    time: (at) => `Zaman: ${at} UTC`,
    list: ', ',
    sep: '; ',
    workerDown: (minutes) => `Son sinyal ${minutes} dk önce`,
    kvMemory: (percent) => `maxmemory'nin ${percent} kadarı dolu`,
    backupNever: 'Henüz başarılı veritabanı yedeği yok',
    backupFailed: 'Son veritabanı yedeği başarısız',
    backupLate: (hours) => `Son başarılı veritabanı yedeği ${hours} saat önce`,
    backupFailedLate: (hours) => `Son veritabanı yedeği başarısız; son başarılı yedek ${hours} saat önce`,
    kvCopyFailed: 'Son kv-core kopyası başarısız',
    kvCopyKept: 'Son kv-core kopyası yüklendi, ancak kova eski sürümleri saklıyor',
    kvCopyLate: (hours) => `Son kv-core kopyası ${hours} saat önce`,
    drillOutcome: {
      no_backup: 'yedek bulunamadı',
      restore_failed: 'geri yükleme başarısız',
      checks_failed: 'geri yüklenen kopya denetimlerden geçmedi',
      no_room: 'yeterli disk alanı yok',
      interrupted: 'tatbikat yarıda durduruldu',
      copy_left: 'geri yüklenen kopya silinemedi ve diskte kaldı',
    },
    drillFailed: (what) => `Son tatbikat: ${what}`,
    drillLate: (days) => `Son tatbikat ${days} gün önce`,
    deadLetters: (stream, n) => `${stream}: ${n} başarısız kayıt`,
    streamLag: (stream, n) => `${stream}: ${n} bekliyor`,
    partitions: (parent, n) => `${parent}: ${n} dönem ileride`,
    jobsFailed: (job, n) => `${job}: 10 dk içinde ${n}`,
    kvDown: { api: 'Bir API sürecinden görüldü', worker: 'Arka plan işleyicisinden görüldü' },
    reportsOverdue: (n, hours) => `${hours} saatten eski açık şikâyetler: ${n}`,
  },
};

/** Items a figure lists at most (the rest are left out). */
const LIST_MAX = 5;

function detailOf(words: Words, figure: AlertFigure): string {
  const n = (value: number) => new Intl.NumberFormat(words.tag, { maximumFractionDigits: 0 }).format(value);
  const percent = (ratio: number) => new Intl.NumberFormat(words.tag, { style: 'percent', maximumFractionDigits: 0 }).format(Math.floor(ratio * 100) / 100);
  const join = (items: readonly string[]) => items.slice(0, LIST_MAX).join(words.list);
  switch (figure.kind) {
    case 'worker_down':
      return words.workerDown(n(Math.floor(figure.beatAgoMs / 60_000)));
    case 'kv_memory':
      return words.kvMemory(percent(figure.ratio));
    case 'backup': {
      const hours = figure.lastDoneAgoMs === null ? null : n(Math.floor(figure.lastDoneAgoMs / 3_600_000));
      let database: string | null;
      if (figure.why === null) database = null;
      else if (figure.why === 'never' || (figure.why === 'late' && hours === null)) database = words.backupNever;
      else if (figure.why === 'failed') database = hours === null ? words.backupFailed : words.backupFailedLate(hours);
      else database = words.backupLate(hours!);
      const copy = figure.kvCopy;
      const kv = copy === undefined ? null : copy.why === 'failed' ? words.kvCopyFailed : copy.why === 'kept' ? words.kvCopyKept : words.kvCopyLate(n(Math.floor(copy.agoMs / 3_600_000)));
      return [database, kv].filter((part) => part !== null).join(words.sep);
    }
    case 'dead_letters':
      return join(figure.streams.map((s) => words.deadLetters(s.name, n(s.dead))));
    case 'stream_lag':
      return join(figure.streams.map((s) => words.streamLag(s.name, n(s.waiting))));
    case 'partitions':
      return join(figure.parents.map((p) => words.partitions(p.parent, n(p.ahead))));
    case 'jobs_failed':
      return join(figure.jobs.map((j) => words.jobsFailed(`${j.queue}/${j.name}`, n(j.count))));
    case 'kv_down':
      return figure.usedRatio === null ? words.kvDown[figure.role] : `${words.kvDown[figure.role]}${words.sep}${words.kvMemory(percent(figure.usedRatio))}`;
    case 'reports_overdue':
      return words.reportsOverdue(n(figure.count), n(REPORT_ANSWER_HOURS));
    case 'restore_drill':
      return figure.outcome === 'done' ? words.drillLate(n(Math.floor(figure.agoMs / 86_400_000))) : words.drillFailed(words.drillOutcome[figure.outcome]);
  }
}

function titleOf(words: Words, figureOrKind: AlertFigure | AlertKind): string {
  if (typeof figureOrKind === 'string') return words.title[figureOrKind];
  return figureOrKind.kind === 'kv_down' && figureOrKind.reason === 'refusing' ? words.kvRefusing : words.title[figureOrKind.kind];
}

/** The time as the messages show it, in UTC. */
export function alertTime(locale: AlertLocale, atMs: number): string {
  return new Intl.DateTimeFormat(WORDS[locale].tag, {
    timeZone: 'UTC',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(atMs);
}

/** A kind's message: firing (with its figure) or cleared (a figure given names the title, e.g. kv_down refusing writes). */
export function alertMessage(locale: AlertLocale, figureOrKind: AlertFigure | AlertKind, state: 'firing' | 'cleared', atMs: number): AlertMessage {
  const words = WORDS[locale];
  const kind = typeof figureOrKind === 'string' ? figureOrKind : figureOrKind.kind;
  const detail = state === 'cleared' || typeof figureOrKind === 'string' ? words.cleared : detailOf(words, figureOrKind);
  return { kind, state, title: titleOf(words, figureOrKind), detail, atMs };
}

/** The test message a panel admin sends. */
export function alertTestMessage(locale: AlertLocale, atMs: number): AlertMessage {
  const words = WORDS[locale];
  return { kind: 'test', state: 'test', title: words.title.test, detail: words.test, atMs };
}

/** The message as one text (the Telegram channel): the state, the title, the figure and the time. */
export function alertText(locale: AlertLocale, message: AlertMessage): string {
  const words = WORDS[locale];
  const time = words.time(alertTime(locale, message.atMs));
  if (message.state === 'cleared') return `${words.cleared}: ${message.title}\n${time}`;
  if (message.state === 'test') return `${message.title}\n${message.detail}\n${time}`;
  return `${words.firing}: ${message.title}\n${message.detail}\n${time}`;
}
