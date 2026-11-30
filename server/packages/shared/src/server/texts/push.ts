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
  'push.match.title': { en: 'You have a new match', fa: 'مچ تازه دارید', tr: 'Yeni bir eşleşmen var' },
  'push.match.body': { en: "Say hello while it's fresh.", fa: 'تا داغ است سلام کنید.', tr: 'Sıcakken bir merhaba de.' },
  'push.match.named': { en: 'You and {name} matched.', fa: 'شما و {name} مچ شدید.', tr: 'Sen ve {name} eşleştiniz.' },
  'push.like.title': { en: 'New like', fa: 'لایک تازه', tr: 'Yeni beğeni' },
  'push.like.one': { en: 'Someone likes you.', fa: 'کسی شما را لایک کرده.', tr: 'Biri seni beğendi.' },
  'push.like.many': { en: '{count} people like you.', fa: '{count} نفر شما را لایک کرده‌اند.', tr: '{count} kişi seni beğendi.' },
  'push.message.title': { en: 'New message', fa: 'پیام تازه', tr: 'Yeni mesaj' },
  'push.message.body': { en: 'You have a new message.', fa: 'یک پیام تازه دارید.', tr: 'Yeni bir mesajın var.' },
  'push.message.sent': { en: 'Sent you a message.', fa: 'برایتان پیام فرستاد.', tr: 'Sana bir mesaj gönderdi.' },
  'push.request.title': { en: 'New message request', fa: 'درخواست پیام تازه', tr: 'Yeni mesaj isteği' },
  'push.request.body': { en: 'Someone wants to talk to you.', fa: 'کسی می‌خواهد با شما گفتگو کند.', tr: 'Biri seninle konuşmak istiyor.' },
  'push.call.audio': { en: 'Missed voice call', fa: 'تماس صوتی بی‌پاسخ', tr: 'Cevapsız sesli arama' },
  'push.call.video': { en: 'Missed video call', fa: 'تماس تصویری بی‌پاسخ', tr: 'Cevapsız görüntülü arama' },
  'push.call.body': { en: 'You missed a call.', fa: 'یک تماس بی‌پاسخ دارید.', tr: 'Bir aramayı kaçırdın.' },
  'push.call.named': { en: '{name} called you.', fa: '{name} با شما تماس گرفت.', tr: '{name} seni aradı.' },
  // The app's own fallback words for a support answer (strings_push.xml), never the answer itself.
  'push.support.title': { en: 'Support replied', fa: 'پشتیبانی پاسخ داد', tr: 'Destek yanıtladı' },
  'push.support.body': { en: 'Tap to read the answer.', fa: 'برای خوندن جواب بزن.', tr: 'Yanıtı okumak için dokun.' },
} as const satisfies Record<string, Readonly<Record<Locale, string>>>;

export type PushTextKey = keyof typeof pushTemplates;
export const pushTextKeys = Object.keys(pushTemplates) as PushTextKey[];

export function isPushTextKey(key: string): key is PushTextKey {
  return Object.hasOwn(pushTemplates, key);
}

/** A push title (the first line a lock screen shows) or a body: its longest override. */
export function pushTextMax(key: PushTextKey): number {
  return key.endsWith('.title') || key === 'push.call.audio' || key === 'push.call.video' ? 120 : 300;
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
