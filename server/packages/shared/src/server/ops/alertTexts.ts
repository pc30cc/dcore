import { REPORT_ANSWER_HOURS } from '../../api/adminModeration.js';
import { ALERT_STORE_ACK_LATE_MS, type AlertKind } from '../../api/adminSystem.js';
import type { RestoreDrillOutcome } from '../../codes.js';
import type { BrakeId } from '../../controls.js';
import { campaignBrakes } from '../growth/pause.js';

/**
 * The words of the alert messages, in the language ALERT_LOCALE names. A
 * message carries the kind's title, its figure and the time (UTC), nothing
 * else: no person, no public id, no host, URL or token. Figures name only
 * the system's own parts (a stream, a queue and job name, a partitioned
 * table), counts (reports past their answer time: the count only) and
 * lengths of time (the oldest photo waiting: how long, never whose; what is
 * closed: for how long, never by whom).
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
  /** Parents with too few partitions made ahead, and parents holding a partition past its drop time (whole days late). */
  | { kind: 'partitions'; parents: readonly { parent: string; ahead: number }[]; late: readonly { parent: string; days: number }[] }
  | { kind: 'jobs_failed'; jobs: readonly { queue: string; name: string; count: number }[] }
  | { kind: 'kv_down'; role: 'api' | 'worker'; reason: KvDownReason; usedRatio: number | null }
  | { kind: 'reports_overdue'; count: number }
  /** How long the oldest photo of the queue has waited, and the minutes set for it. */
  | { kind: 'photos_waiting'; waitedMs: number; lineMinutes: number }
  | { kind: 'restore_drill'; why: 'failed' | 'late'; outcome: RestoreDrillOutcome; agoMs: number }
  /** No drill has ever run while backups have been taken this long (the oldest backup run's age). */
  | { kind: 'restore_drill'; why: 'never'; backupsAgoMs: number }
  /** The checks in a row whose database read failed. */
  | { kind: 'db_down'; checks: number }
  | { kind: 'write_behind_stuck'; streams: readonly WriteBehindStuck[] }
  /** Today's Play acknowledgements and consumes that ended gave_up or refused, and granted Play purchases still not acknowledged 48 h after their start. */
  | { kind: 'store_ack'; gaveUp: number; refused: number; unacknowledged: number }
  /** Parents whose oldest partition's age is over `line` (the server's autovacuum_freeze_max_age plus 50 million). */
  | { kind: 'partition_xid_age'; parents: readonly { parent: string; xidAge: number }[]; line: number }
  /** New faults of the app with too many reports in an hour, by the number their page carries. */
  | { kind: 'danger'; reports: number; letters: number }
  | { kind: 'codes_not_sent'; numbers: number }
  | { kind: 'disk'; ratio: number }
  | { kind: 'api_down'; silentMs: number }
  | { kind: 'app_crash'; faults: readonly { faultId: string; reports: number }[] }
  /** The brakes that are closed: for how long, and how long until each opens by itself (null: somebody has to open it). */
  | { kind: 'brake'; closed: readonly { id: BrakeId; forMs: number; leftMs: number | null }[] }
  /** The brakes whose time was over: open again, and nobody did it. */
  | { kind: 'brake'; opened: readonly BrakeId[] };

/** What holds on one write-behind stream (each part only when it holds). */
export interface WriteBehindStuck {
  name: string;
  /** The highest delivery count of an entry still pending. */
  deliveries?: number | undefined;
  /** Rows missing from a batch's insert today. */
  shortfall?: number | undefined;
  /** Entries waiting while the last flush is old: how many, and how long ago it was (null: none recorded). */
  stale?: { waiting: number; flushAgoMs: number | null } | undefined;
  /** The stream's memory, sampled. */
  bytes?: number | undefined;
}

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
  partitionsLate: (parent: string, days: string) => string;
  jobsFailed: (job: string, n: string) => string;
  kvDown: Record<'api' | 'worker', string>;
  reportsOverdue: (n: string, hours: string) => string;
  photosWaiting: (waited: string, line: string) => string;
  minutes: (n: string) => string;
  hours: (n: string) => string;
  drillNever: (days: string) => string;
  dbDown: (checks: string) => string;
  wbDeliveries: (n: string) => string;
  wbShortfall: (n: string) => string;
  wbStale: (waiting: string, minutes: string) => string;
  wbNeverFlushed: (waiting: string) => string;
  wbBytes: (gb: string) => string;
  ackGaveUp: (n: string) => string;
  ackRefused: (n: string) => string;
  ackLate: (n: string, hours: string) => string;
  xidAge: (parent: string, millions: string) => string;
  xidOver: (line: string, list: string) => string;
  appCrash: (fault: string, n: string) => string;
  /** What each brake closes, as the panel calls it. */
  brakes: Record<BrakeId, string>;
  brakeUntil: (brake: string, closed: string, left: string) => string;
  brakeOpen: (brake: string, closed: string) => string;
  /** The title of the message that says what opened again by itself. */
  brakeOpened: (brakes: string) => string;
  /** Added to it where the campaigns could not go: none goes on by itself. */
  campaignsWait: string;
  /** Reports and letters that may mean danger and nobody has opened: counts only. */
  dangerReports: (n: string) => string;
  dangerLetters: (n: string) => string;
  codesNotSent: (n: string) => string;
  disk: (percent: string) => string;
  apiDown: (minutes: string) => string;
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
      partitions: 'نگهداری پارتیشن\u200cها عقب افتاده است',
      jobs_failed: 'کارهای ناموفق زیاد شده است',
      kv_down: 'پایگاه کلید-مقدار اصلی در دسترس نیست',
      reports_overdue: 'گزارش\u200cها بیش از موعد بی\u200cپاسخ مانده\u200cاند',
      photos_waiting: 'عکس\u200cها منتظر بررسی مانده\u200cاند',
      restore_drill: 'تمرین بازگردانی پشتیبان مشکل دارد',
      db_down: 'پایگاه داده پاسخ نمی\u200cدهد',
      write_behind_stuck: 'صف نوشتن گیر کرده است',
      store_ack: 'تأیید خریدهای گوگل\u200cپلی مشکل دارد',
      partition_xid_age: 'پاک\u200cسازی خودکار (autovacuum) عقب مانده است',
      app_crash: 'برنامه با یک خطای تازه زیاد بسته می\u200cشود',
      brake: 'بخشی از برنامه هنوز بسته است',
      danger: 'کسی شاید در خطر است',
      codes_not_sent: 'کد ورود به مردم نمی\u200cرسد',
      disk: 'دیسک سرور رو به پر شدن است',
      api_down: 'سرور برنامه جواب نمی\u200cدهد',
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
    partitionsLate: (parent, days) => `${parent}: پارتیشنی ${days} روز پس از زمان حذفش مانده است`,
    jobsFailed: (job, n) => `${job}: ${n} بار در ۱۰ دقیقه`,
    kvDown: { api: 'از دید یک فرآیند API', worker: 'از دید پردازشگر پس\u200cزمینه' },
    reportsOverdue: (n, hours) => `گزارش\u200cهای باز بیش از ${hours} ساعت: ${n}`,
    photosWaiting: (waited, line) => `قدیمی\u200cترین عکس صف ${waited} منتظر مانده است (مرز هشدار: ${line})`,
    minutes: (n) => `${n} دقیقه`,
    hours: (n) => `${n} ساعت`,
    drillNever: (days) => `هیچ تمرین بازگردانی اجرا نشده است؛ پشتیبان\u200cگیری از ${days} روز پیش`,
    dbDown: (checks) => `${checks} بررسی پشت سر هم بی\u200cپاسخ`,
    wbDeliveries: (n) => `ورودی\u200cای ${n} بار تحویل شده`,
    wbShortfall: (n) => `امروز ${n} ردیف از دسته\u200cها جا مانده`,
    wbStale: (waiting, minutes) => `${waiting} در انتظار، آخرین ذخیره ${minutes} دقیقه پیش`,
    wbNeverFlushed: (waiting) => `${waiting} در انتظار، هنوز ذخیره\u200cای ثبت نشده`,
    wbBytes: (gb) => `${gb} گیگابایت حافظه`,
    ackGaveUp: (n) => `امروز ${n} تأیید یا مصرف خرید گوگل\u200cپلی رها شد`,
    ackRefused: (n) => `امروز ${n} تأیید یا مصرف خرید گوگل\u200cپلی رد شد`,
    ackLate: (n, hours) => `${n} خرید گوگل\u200cپلی پس از ${hours} ساعت هنوز تأیید نشده`,
    xidAge: (parent, millions) => `${parent} ${millions} میلیون`,
    xidOver: (line, list) => `سن تراکنش بیش از ${line} میلیون: ${list}`,
    appCrash: (fault, n) => `کرش شمارهٔ ${fault}: ${n} گزارش در یک ساعت`,
    brakes: {
      'app.closed': 'کل برنامه',
      'open.signups': 'ثبت\u200cنام تازه',
      'open.uploads': 'عکس و ویدیوی تازه',
      'open.first_messages': 'پیام پیش از مچ',
      'calls.voice': 'تماس صوتی',
      'calls.video': 'تماس تصویری',
      'open.sales': 'فروش',
      'open.campaigns': 'اعلان به مردم',
      'open.pushes': 'همه\u200cی اعلان\u200cها',
    },
    brakeUntil: (brake, closed, left) => `${brake}: ${closed} است که بسته است و ${left} دیگر خودش باز می\u200cشود`,
    brakeOpen: (brake, closed) => `${brake}: ${closed} است که بسته است و تا کسی بازش نکند بسته می\u200cماند`,
    brakeOpened: (brakes) => `${brakes} دوباره باز شد؛ زمانش تمام شده بود`,
    campaignsWait: '. اعلانی که ایستاده بود تا نگویید ادامه نمی\u200cدهد',
    dangerReports: (n) => `${n} گزارش تهدید یا خطر برای کودک هنوز باز نشده است`,
    dangerLetters: (n) => `${n} نامه\u200cی ایمنی هنوز باز نشده است`,
    codesNotSent: (n) => `${n} شماره کد ورود نگرفتند و از آن پس هیچ کدی نرفته است؛ اعتبار و وضعیت سرویس پیامک را ببینید`,
    disk: (percent) => `${percent} دیسک پر است؛ اگر پر شود هیچ\u200cچیز ذخیره نمی\u200cشود`,
    apiDown: (minutes) => `${minutes} دقیقه است که هیچ فرآیند API خبری نداده است`,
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
      partitions: 'Partition upkeep is behind',
      jobs_failed: 'Many jobs are failing',
      kv_down: 'kv-core is unreachable',
      reports_overdue: 'Reports are past their answer time',
      photos_waiting: 'Photos are waiting too long for review',
      restore_drill: 'The restore drill is failing',
      db_down: 'The database is not answering',
      write_behind_stuck: 'A write-behind stream is stuck',
      store_ack: 'Play purchases are not being acknowledged',
      partition_xid_age: 'Autovacuum is not keeping up',
      app_crash: 'A new fault keeps crashing the app',
      brake: 'Part of the app is still closed',
      danger: 'Somebody may be in danger',
      codes_not_sent: 'Sign-in codes are not going out',
      disk: "The server's disk is filling up",
      api_down: "The app's API is not answering",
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
    partitionsLate: (parent, days) => `${parent}: a partition kept ${days} days past its drop time`,
    jobsFailed: (job, n) => `${job}: ${n} in 10 min`,
    kvDown: { api: 'Seen from an API process', worker: 'Seen from the worker' },
    reportsOverdue: (n, hours) => `Open reports older than ${hours} h: ${n}`,
    photosWaiting: (waited, line) => `The oldest photo in the queue has waited ${waited} (alert after ${line})`,
    minutes: (n) => `${n} min`,
    hours: (n) => `${n} h`,
    drillNever: (days) => `No restore drill has run yet; backups for ${days} days`,
    dbDown: (checks) => `No answer on ${checks} checks in a row`,
    wbDeliveries: (n) => `an entry delivered ${n} times`,
    wbShortfall: (n) => `${n} rows missing from batches today`,
    wbStale: (waiting, minutes) => `${waiting} waiting, last flush ${minutes} min ago`,
    wbNeverFlushed: (waiting) => `${waiting} waiting, no flush recorded`,
    wbBytes: (gb) => `${gb} GB in memory`,
    ackGaveUp: (n) => `Play acknowledgements or consumes given up today: ${n}`,
    ackRefused: (n) => `Play acknowledgements or consumes refused today: ${n}`,
    ackLate: (n, hours) => `Play purchases not acknowledged after ${hours} h: ${n}`,
    xidAge: (parent, millions) => `${parent} ${millions} million`,
    xidOver: (line, list) => `Transaction age over ${line} million: ${list}`,
    appCrash: (fault, n) => `Crash ${fault}: ${n} reports in an hour`,
    brakes: {
      'app.closed': 'the whole app',
      'open.signups': 'new sign-ups',
      'open.uploads': 'new photos and videos',
      'open.first_messages': 'messages before a match',
      'calls.voice': 'voice calls',
      'calls.video': 'video calls',
      'open.sales': 'sales',
      'open.campaigns': 'campaigns',
      'open.pushes': 'every notification',
    },
    brakeUntil: (brake, closed, left) => `${brake}: closed for ${closed}, opens by itself in ${left}`,
    brakeOpen: (brake, closed) => `${brake}: closed for ${closed}, until somebody opens it`,
    brakeOpened: (brakes) => `open again, the time was over: ${brakes}`,
    campaignsWait: '. A campaign that had stopped waits until somebody lets it go on',
    dangerReports: (n) => `Unopened reports of a threat or danger to a child: ${n}`,
    dangerLetters: (n) => `Unopened letters about safety: ${n}`,
    codesNotSent: (n) => `${n} numbers got no sign-in code and none was sent since; check the SMS service and its credit`,
    disk: (percent) => `${percent} of the disk is used; once it is full nothing can be saved`,
    apiDown: (minutes) => `No API process has reported for ${minutes} min`,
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
      partitions: 'Bölüm bakımı geride kaldı',
      jobs_failed: 'Çok sayıda iş başarısız',
      kv_down: 'kv-core erişilemiyor',
      reports_overdue: 'Şikâyetler yanıt süresini aştı',
      photos_waiting: 'Fotoğraflar incelenmeyi çok uzun süredir bekliyor',
      restore_drill: 'Geri yükleme tatbikatı sorunlu',
      db_down: 'Veritabanı yanıt vermiyor',
      write_behind_stuck: 'Bir yazma akışı takıldı',
      store_ack: 'Play satın alımları onaylanmıyor',
      partition_xid_age: 'Autovacuum yetişemiyor',
      app_crash: 'Yeni bir hata uygulamayı sık sık çökertiyor',
      brake: 'Uygulamanın bir bölümü hâlâ kapalı',
      danger: 'Birisi tehlikede olabilir',
      codes_not_sent: 'Giriş kodları gönderilemiyor',
      disk: 'Sunucunun diski doluyor',
      api_down: "Uygulamanın API'si yanıt vermiyor",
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
    partitionsLate: (parent, days) => `${parent}: bir bölüm silinme zamanından ${days} gün sonra hâlâ duruyor`,
    jobsFailed: (job, n) => `${job}: 10 dk içinde ${n}`,
    kvDown: { api: 'Bir API sürecinden görüldü', worker: 'Arka plan işleyicisinden görüldü' },
    reportsOverdue: (n, hours) => `${hours} saatten eski açık şikâyetler: ${n}`,
    photosWaiting: (waited, line) => `Kuyruktaki en eski fotoğraf ${waited} bekledi (uyarı sınırı: ${line})`,
    minutes: (n) => `${n} dk`,
    hours: (n) => `${n} saat`,
    drillNever: (days) => `Henüz geri yükleme tatbikatı yapılmadı; ${days} gündür yedek alınıyor`,
    dbDown: (checks) => `Art arda ${checks} denetimde yanıt yok`,
    wbDeliveries: (n) => `bir kayıt ${n} kez teslim edildi`,
    wbShortfall: (n) => `bugün toplu yazmalardan ${n} satır eksik`,
    wbStale: (waiting, minutes) => `${waiting} bekliyor, son yazma ${minutes} dk önce`,
    wbNeverFlushed: (waiting) => `${waiting} bekliyor, kayıtlı yazma yok`,
    wbBytes: (gb) => `bellekte ${gb} GB`,
    ackGaveUp: (n) => `Bugün vazgeçilen Play onayı veya tüketimi: ${n}`,
    ackRefused: (n) => `Bugün reddedilen Play onayı veya tüketimi: ${n}`,
    ackLate: (n, hours) => `${hours} saat sonra hâlâ onaylanmamış Play satın alımları: ${n}`,
    xidAge: (parent, millions) => `${parent} ${millions} milyon`,
    xidOver: (line, list) => `İşlem yaşı ${line} milyonun üzerinde: ${list}`,
    appCrash: (fault, n) => `${fault} numaralı çökme: bir saatte ${n} bildirim`,
    brakes: {
      'app.closed': 'tüm uygulama',
      'open.signups': 'yeni kayıtlar',
      'open.uploads': 'yeni fotoğraf ve videolar',
      'open.first_messages': 'eşleşme öncesi mesajlar',
      'calls.voice': 'sesli arama',
      'calls.video': 'görüntülü arama',
      'open.sales': 'satış',
      'open.campaigns': 'toplu bildirimler',
      'open.pushes': 'tüm bildirimler',
    },
    brakeUntil: (brake, closed, left) => `${brake}: ${closed} süredir kapalı, ${left} sonra kendiliğinden açılır`,
    brakeOpen: (brake, closed) => `${brake}: ${closed} süredir kapalı, biri açana kadar kapalı kalır`,
    brakeOpened: (brakes) => `süresi doldu, yeniden açık: ${brakes}`,
    campaignsWait: '. Duran bir bildirim, siz devam ettirene kadar bekler',
    dangerReports: (n) => `Açılmamış tehdit veya çocuk güvenliği şikâyeti: ${n}`,
    dangerLetters: (n) => `Açılmamış güvenlik mektubu: ${n}`,
    codesNotSent: (n) => `${n} numara giriş kodu alamadı ve o zamandan beri hiç kod gitmedi; SMS servisini ve bakiyesini kontrol edin`,
    disk: (percent) => `Diskin ${percent} kadarı dolu; dolarsa hiçbir şey kaydedilemez`,
    apiDown: (minutes) => `${minutes} dakikadır hiçbir API işlemi haber vermedi`,
  },
};

/** Items a figure lists at most (the rest are left out). */
const LIST_MAX = 5;

function detailOf(words: Words, figure: AlertFigure): string {
  const n = (value: number) => new Intl.NumberFormat(words.tag, { maximumFractionDigits: 0 }).format(value);
  const percent = (ratio: number) => new Intl.NumberFormat(words.tag, { style: 'percent', maximumFractionDigits: 0 }).format(Math.floor(ratio * 100) / 100);
  const decimal = (value: number) => new Intl.NumberFormat(words.tag, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(Math.floor(value * 10) / 10);
  const join = (items: readonly string[]) => items.slice(0, LIST_MAX).join(words.list);
  /** Whole hours from two hours on, minutes below. */
  const length = (ms: number) => {
    const minutes = Math.floor(ms / 60_000);
    return minutes >= 120 ? words.hours(n(Math.floor(minutes / 60))) : words.minutes(n(minutes));
  };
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
      return [join(figure.parents.map((p) => words.partitions(p.parent, n(p.ahead)))), join(figure.late.map((p) => words.partitionsLate(p.parent, n(p.days))))]
        .filter((part) => part !== '')
        .join(words.sep);
    case 'jobs_failed':
      return join(figure.jobs.map((j) => words.jobsFailed(`${j.queue}/${j.name}`, n(j.count))));
    case 'kv_down':
      return figure.usedRatio === null ? words.kvDown[figure.role] : `${words.kvDown[figure.role]}${words.sep}${words.kvMemory(percent(figure.usedRatio))}`;
    case 'reports_overdue':
      return words.reportsOverdue(n(figure.count), n(REPORT_ANSWER_HOURS));
    case 'photos_waiting': {
      // The line exactly as it was set (150 minutes stay 150 minutes).
      const line = figure.lineMinutes;
      return words.photosWaiting(
        length(figure.waitedMs),
        line >= 120 && line % 60 === 0 ? words.hours(n(line / 60)) : words.minutes(n(line)),
      );
    }
    case 'restore_drill':
      if (figure.why === 'never') return words.drillNever(n(Math.floor(figure.backupsAgoMs / 86_400_000)));
      return figure.outcome === 'done' ? words.drillLate(n(Math.floor(figure.agoMs / 86_400_000))) : words.drillFailed(words.drillOutcome[figure.outcome]);
    case 'db_down':
      return words.dbDown(n(figure.checks));
    case 'write_behind_stuck':
      return figure.streams
        .slice(0, LIST_MAX)
        .map((s) => {
          const parts: string[] = [];
          if (s.deliveries !== undefined) parts.push(words.wbDeliveries(n(s.deliveries)));
          if (s.shortfall !== undefined) parts.push(words.wbShortfall(n(s.shortfall)));
          if (s.stale !== undefined) {
            const waiting = n(s.stale.waiting);
            parts.push(s.stale.flushAgoMs === null ? words.wbNeverFlushed(waiting) : words.wbStale(waiting, n(Math.floor(s.stale.flushAgoMs / 60_000))));
          }
          if (s.bytes !== undefined) parts.push(words.wbBytes(decimal(s.bytes / 1_073_741_824)));
          return `${s.name}: ${parts.join(words.list)}`;
        })
        .join(words.sep);
    case 'store_ack': {
      const parts: string[] = [];
      if (figure.gaveUp > 0) parts.push(words.ackGaveUp(n(figure.gaveUp)));
      if (figure.refused > 0) parts.push(words.ackRefused(n(figure.refused)));
      if (figure.unacknowledged > 0) parts.push(words.ackLate(n(figure.unacknowledged), n(ALERT_STORE_ACK_LATE_MS / 3_600_000)));
      return parts.join(words.sep);
    }
    case 'partition_xid_age':
      return words.xidOver(n(Math.floor(figure.line / 1_000_000)), join(figure.parents.map((p) => words.xidAge(p.parent, n(Math.floor(p.xidAge / 1_000_000))))));
    case 'app_crash':
      return join(figure.faults.map((f) => words.appCrash(new Intl.NumberFormat(words.tag, { useGrouping: false }).format(Number(f.faultId)), n(f.reports))));
    case 'danger':
      return [figure.reports > 0 ? words.dangerReports(n(figure.reports)) : null, figure.letters > 0 ? words.dangerLetters(n(figure.letters)) : null].filter((part) => part !== null).join(words.sep);
    case 'codes_not_sent':
      return words.codesNotSent(n(figure.numbers));
    case 'disk':
      return words.disk(percent(figure.ratio));
    case 'api_down':
      return words.apiDown(n(Math.floor(figure.silentMs / 60_000)));
    case 'brake':
      if ('opened' in figure) return words.cleared;
      // Every one of them, each on its own line: this message is there so that none is forgotten.
      return figure.closed
        .map(({ id, forMs, leftMs }) => {
          const name = words.brakes[id];
          // The time left is rounded up: «opens in 0 min» says nothing.
          return leftMs === null ? words.brakeOpen(name, length(forMs)) : words.brakeUntil(name, length(forMs), length(Math.max(60_000, leftMs + 59_999)));
        })
        .join('\n');
  }
}

function titleOf(words: Words, figureOrKind: AlertFigure | AlertKind): string {
  if (typeof figureOrKind === 'string') return words.title[figureOrKind];
  if (figureOrKind.kind === 'brake' && 'opened' in figureOrKind) {
    const { opened } = figureOrKind;
    return words.brakeOpened(opened.map((id) => words.brakes[id]).join(words.list)) + (campaignBrakes.some((id) => opened.includes(id)) ? words.campaignsWait : '');
  }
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
