import { interpolate, type Locale } from '../../locale.js';
import { templateFits } from '../../texts.js';

/**
 * The texts of the pushes the worker sends, as templates the admin panel
 * may override per language (`push.<kind>.<part>`, brand 0): `{name}` is a
 * first name, `{count}` a number already written in the person's language.
 * The defaults are the words of the app's own notification and chat strings
 * (in Persian «مچ» for a match, «لایک» for a like, «تازه» for new).
 */

export const pushTemplates = {
  'push.match.title': { en: 'You have a new match', fa: 'مچ تازه داری', tr: 'Yeni bir eşleşmen var' },
  'push.match.body': { en: "Say hello while it's fresh.", fa: 'تا داغه سلام کن.', tr: 'Sıcakken bir merhaba de.' },
  'push.match.named': { en: 'You and {name} matched.', fa: 'تو و {name} مچ شدین.', tr: 'Sen ve {name} eşleştiniz.' },
  'push.like.title': { en: 'New like', fa: 'لایک تازه', tr: 'Yeni beğeni' },
  'push.like.one': { en: 'Someone likes you.', fa: 'یکی لایکت کرده.', tr: 'Biri seni beğendi.' },
  'push.like.many': { en: '{count} people like you.', fa: '{count} نفر لایکت کردن.', tr: '{count} kişi seni beğendi.' },
  'push.message.title': { en: 'New message', fa: 'پیام تازه', tr: 'Yeni mesaj' },
  'push.message.body': { en: 'You have a new message.', fa: 'یه پیام تازه داری.', tr: 'Yeni bir mesajın var.' },
  'push.message.sent': { en: 'Sent you a message.', fa: 'برات پیام فرستاد.', tr: 'Sana bir mesaj gönderdi.' },
  // A quiet turn's reminder (`turn`) and a new match nobody wrote in yet (`match`); `.named` is the title with previews on.
  'push.nudge.turn.title': { en: 'A conversation is waiting for you', fa: 'یه گفتگو منتظر توئه', tr: 'Bir sohbet seni bekliyor' },
  'push.nudge.turn.body': { en: 'It’s your turn to reply.', fa: 'نوبت توئه که جواب بدی.', tr: 'Cevap verme sırası sende.' },
  'push.nudge.turn.named': { en: '{name} is waiting for your reply', fa: '{name} منتظر جوابته', tr: '{name} cevabını bekliyor' },
  'push.nudge.match.title': { en: 'Say hello', fa: 'یه سلام کافیه', tr: 'Bir merhaba yeter' },
  'push.nudge.match.body': { en: 'Your new match is waiting for a first message.', fa: 'مچ تازه‌ات منتظر اولین پیامه.', tr: 'Yeni eşleşmen ilk mesajı bekliyor.' },
  'push.nudge.match.named': { en: 'Say hello to {name}', fa: 'به {name} سلام کن', tr: '{name} kişisine merhaba de' },
  'push.request.title': { en: 'New message request', fa: 'یکی برات نوشته', tr: 'Yeni mesaj isteği' },
  'push.request.body': { en: 'Someone wants to talk to you.', fa: 'می‌خواد باهات حرف بزنه.', tr: 'Biri seninle konuşmak istiyor.' },
  'push.call.audio': { en: 'Missed voice call', fa: 'تماس صوتی بی‌پاسخ', tr: 'Cevapsız sesli arama' },
  'push.call.video': { en: 'Missed video call', fa: 'تماس تصویری بی‌پاسخ', tr: 'Cevapsız görüntülü arama' },
  'push.call.body': { en: 'You missed a call.', fa: 'یه تماس بی‌پاسخ داری.', tr: 'Bir aramayı kaçırdın.' },
  'push.call.named': { en: '{name} called you.', fa: '{name} بهت زنگ زد.', tr: '{name} seni aradı.' },
  // The app's own fallback words for a support answer (strings_push.xml), never the answer itself.
  'push.support.title': { en: 'Support replied', fa: 'پشتیبانی جواب داد', tr: 'Destek yanıtladı' },
  'push.support.body': { en: 'Tap to read the answer.', fa: 'برای خوندن جواب بزن.', tr: 'Yanıtı okumak için dokun.' },
  // The app's words for a closed report's outcome, to its reporter (push_report_*): whether something was done, never what or about whom.
  'push.report.title': { en: 'Your report was reviewed', fa: 'گزارشت بررسی شد', tr: 'Bildirimin incelendi' },
  'push.report.actioned': {
    en: 'Thanks for reporting. We looked into it and took action.',
    fa: 'ممنون که گزارش دادی. بررسی کردیم و اقدام کردیم.',
    tr: 'Bildirdiğin için teşekkürler. İnceledik ve gerekeni yaptık.',
  },
  'push.report.reviewed': {
    en: 'Thanks for reporting. We looked into it and didn’t find a breach of our rules this time. You can always block someone.',
    fa: 'ممنون که گزارش دادی. بررسی کردیم و این بار خلافی از قوانین ندیدیم. هر وقت بخوای می‌تونی کاری کنی که دیگه نبینیش.',
    tr: 'Bildirdiğin için teşekkürler. İnceledik ve bu sefer kurallarımızın ihlalini görmedik. İstediğin zaman birini engelleyebilirsin.',
  },
  // The app's words for an invite's reward (push_referral_reward_*): they name nobody.
  'push.referral.title': { en: 'Your invite worked', fa: 'دعوتت جواب داد', tr: 'Davetin işe yaradı' },
  'push.referral.body': { en: 'Someone joined with your invite. Your reward is in your wallet.', fa: 'یه نفر با دعوتت اومد. جایزه‌ات توی کیف پولته.', tr: 'Biri davetinle katıldı. Ödülün cüzdanında.' },
  // A decided face check: neither what was looked at nor how it went (the app's screen tells).
  'push.verification.title': { en: 'Your review is ready', fa: 'نتیجه‌ی بررسیت آماده‌ست', tr: 'İncelemenin sonucu hazır' },
  'push.verification.body': { en: 'Open the app to see it.', fa: 'برای دیدنش بزن.', tr: 'Görmek için dokun.' },
  // The team looked at the photos: the person is shown from now on, or a refused photo keeps them from it.
  'push.photos.shown.title': { en: 'Your photos are approved', fa: 'عکس‌هات تأیید شد', tr: 'Fotoğrafların onaylandı' },
  'push.photos.shown.body': { en: 'From now on people see you.', fa: 'از الان بقیه می‌بیننت.', tr: 'Artık insanlar seni görüyor.' },
  'push.photos.unseen.title': { en: 'Add another photo', fa: 'یه عکس دیگه بذار', tr: 'Bir fotoğraf daha ekle' },
  'push.photos.unseen.body': {
    en: 'One of your photos was not approved. With two approved photos people see you.',
    fa: 'یکی از عکس‌هات تأیید نشد. با دو تا عکس تأییدشده بقیه می‌بیننت.',
    tr: 'Fotoğraflarından biri onaylanmadı. İki onaylı fotoğrafla insanlar seni görür.',
  },
  // A bought plan that should have renewed ended: the store could not take its price.
  'push.renewal.title': { en: 'Your plan was not renewed', fa: 'اشتراکت تمدید نشد', tr: 'Aboneliğin yenilenmedi' },
  'push.renewal.body': { en: 'If you did not cancel it, check your balance in the store and take it again here.', fa: 'اگه خودت لغوش نکردی، موجودی کیف پول بازارت رو ببین و دوباره بگیرش.', tr: 'İptal etmediysen mağazadaki bakiyene bak ve buradan yeniden al.' },
  // The app's words for a wave received (push_social_wave_*): they name nobody.
  'push.social.wave.title': { en: 'Someone waved at you', fa: 'یه نفر برات دست تکون داد', tr: 'Biri sana el salladı' },
  'push.social.wave.body': { en: 'Wave back to start chatting.', fa: 'تو هم دست تکون بده تا گپ بزنین.', tr: 'Sohbet için sen de el salla.' },
  // The app's words for a plan's pushes (push_social_plan_*): they name nobody.
  'push.social.plan_request.title': { en: 'Someone wants to join your plan', fa: 'یه نفر می‌خواد بیاد برنامه‌ات', tr: 'Biri planına katılmak istiyor' },
  'push.social.plan_request.body': { en: 'See who asked and answer.', fa: 'ببین کیه و جواب بده.', tr: 'Kim olduğuna bak ve yanıtla.' },
  'push.social.plan_accepted.title': { en: 'You’re in', fa: 'تو هم میای', tr: 'Kabul edildin' },
  'push.social.plan_accepted.body': { en: 'The host said yes. Agree on the details in your chat.', fa: 'میزبان گفت بیا. جای قرار رو توی گفتگو هماهنگ کنین.', tr: 'Ev sahibi kabul etti. Ayrıntıları sohbette konuşun.' },
  'push.social.plan_cancelled.title': { en: 'A plan was cancelled', fa: 'یه برنامه لغو شد', tr: 'Bir plan iptal edildi' },
  'push.social.plan_cancelled.body': { en: 'The host called off a plan you were going to.', fa: 'میزبان برنامه‌ای که قرار بود بری رو لغو کرد.', tr: 'Ev sahibi gideceğin bir planı iptal etti.' },
  // A plan the team removed, to its host: {reason} is the text reject reason in the host's language.
  'push.social.plan_removed.title': { en: 'Your plan was removed', fa: 'برنامه‌ات حذف شد', tr: 'Planın kaldırıldı' },
  'push.social.plan_removed.body': { en: 'Reason: {reason}', fa: 'دلیل: {reason}', tr: 'Sebep: {reason}' },
} as const satisfies Record<string, Readonly<Record<Locale, string>>>;

export type PushTextKey = keyof typeof pushTemplates;
export const pushTextKeys = Object.keys(pushTemplates) as PushTextKey[];

export function isPushTextKey(key: string): key is PushTextKey {
  return Object.hasOwn(pushTemplates, key);
}

/** A push title (the first line a lock screen shows) or a body: its longest override. */
export function pushTextMax(key: PushTextKey): number {
  return key.endsWith('.title') || key === 'push.call.audio' || key === 'push.call.video' || key === 'push.nudge.turn.named' || key === 'push.nudge.match.named' ? 120 : 300;
}

/**
 * The text of `key` in `locale`: the panel's override when one is given (and
 * already checked), else the default; `{name}`/`{count}` filled from `values`.
 */
export function pushText(key: PushTextKey, locale: Locale, overrides: Readonly<Record<string, string>> | undefined, values: Readonly<Record<string, string>> = {}): string {
  const template = overrides?.[key] ?? pushTemplates[key][locale];
  return interpolate(template, values);
}

/**
 * The panel's push texts of one language that may be used: known keys whose
 * placeholders are the default's, within the length (a row written by hand
 * that breaks a rule is left out, and the default is sent).
 */
export function usablePushOverrides(strings: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of pushTextKeys) {
    const value = strings[key];
    if (value !== undefined && templateFits(value, pushTemplates[key].en, pushTextMax(key))) out[key] = value;
  }
  return out;
}
