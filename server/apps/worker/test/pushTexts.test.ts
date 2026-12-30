import { mergeStrings, usablePushOverrides } from '@app/shared/server';
import { describe, expect, it } from 'vitest';
import { missedCallText } from '../src/calls/texts.js';
import { pushTextsOf } from '../src/deck/settings.js';
import {
  likeText,
  matchText,
  messageText,
  nudgeText,
  pushLocale,
  pushOverridesOf,
  referralRewardText,
  reportOutcomeText,
  requestText,
  socialText,
  socialWaveText,
  supportText,
  verificationText,
  type PushLocale,
} from '../src/push/texts.js';

/**
 * The texts of the pushes the worker writes, in each language, as the app
 * words the same things (its notification, chat and call strings): generic
 * without previews, a first name with them, never a name for a like or a
 * message request.
 */

const LOCALES: readonly PushLocale[] = ['fa', 'en', 'tr'];

function everyText(locale: PushLocale): string[] {
  return [
    matchText(locale, false, 'Negar Ahmadi'),
    matchText(locale, true, 'Negar Ahmadi'),
    likeText(locale, 1),
    likeText(locale, 12),
    messageText(locale, false, 'Negar', 'hello'),
    messageText(locale, true, 'Negar', undefined),
    requestText(locale),
    supportText(locale),
    referralRewardText(locale),
    reportOutcomeText(locale, 'actioned'),
    reportOutcomeText(locale, 'reviewed'),
    verificationText(locale),
    socialWaveText(locale),
    socialText(locale, 'plan_request'),
    socialText(locale, 'plan_accepted'),
    socialText(locale, 'plan_cancelled'),
    socialText(locale, 'plan_cancelled', undefined, 'Offensive language'),
    missedCallText(locale, 'audio', false, 'Negar'),
    missedCallText(locale, 'video', true, 'Negar'),
    nudgeText(locale, 'turn', false, 'Negar'),
    nudgeText(locale, 'turn', true, 'Negar Ahmadi'),
    nudgeText(locale, 'match', false, 'Negar'),
    nudgeText(locale, 'match', true, 'Negar Ahmadi'),
  ].flatMap((t) => [t.title, t.body]);
}

describe('push texts', () => {
  it('reads the language of the device, English for anything else', () => {
    expect(['fa', 'fa-IR', 'FA', 'en', 'en-GB', 'tr', 'tr-TR', 'de', '', null, undefined].map(pushLocale)).toEqual([
      'fa',
      'fa',
      'fa',
      'en',
      'en',
      'tr',
      'tr',
      'en',
      'en',
      'en',
      'en',
    ]);
  });

  it('words a match as the app does, naming the other person only with previews on', () => {
    expect(matchText('fa', false, 'Negar Ahmadi')).toEqual({ title: 'مچ تازه دارید', body: 'تا داغ است سلام کنید.' });
    expect(matchText('fa', true, 'Negar Ahmadi')).toEqual({ title: 'مچ تازه دارید', body: 'شما و Negar مچ شدید.' });
    expect(matchText('en', false, 'Negar')).toEqual({ title: 'You have a new match', body: "Say hello while it's fresh." });
    expect(matchText('en', true, 'Negar')).toEqual({ title: 'You have a new match', body: 'You and Negar matched.' });
    expect(matchText('tr', false, 'Negar')).toEqual({ title: 'Yeni bir eşleşmen var', body: 'Sıcakken bir merhaba de.' });
    expect(matchText('tr', true, 'Negar')).toEqual({ title: 'Yeni bir eşleşmen var', body: 'Sen ve Negar eşleştiniz.' });
    // A name that is not plainly a name falls back to the generic text.
    expect(matchText('fa', true, '0912 345 6789').body).toBe('تا داغ است سلام کنید.');
  });

  it('counts likes in the language’s own digits and never names a liker', () => {
    expect(likeText('fa', 1)).toEqual({ title: 'لایک تازه', body: 'کسی شما را لایک کرده.' });
    expect(likeText('fa', 12)).toEqual({ title: 'لایک تازه', body: '۱۲ نفر شما را لایک کرده‌اند.' });
    expect(likeText('en', 1)).toEqual({ title: 'New like', body: 'Someone likes you.' });
    expect(likeText('en', 1_200)).toEqual({ title: 'New like', body: '1,200 people like you.' });
    expect(likeText('tr', 3)).toEqual({ title: 'Yeni beğeni', body: '3 kişi seni beğendi.' });
  });

  it('keeps a message generic without previews, and a message request always', () => {
    expect(messageText('fa', false, 'Negar', 'سلام')).toEqual({ title: 'پیام تازه', body: 'یک پیام تازه دارید.' });
    expect(messageText('fa', true, 'Negar Ahmadi', 'سلام')).toEqual({ title: 'Negar', body: 'سلام' });
    expect(messageText('fa', true, 'Negar', undefined)).toEqual({ title: 'Negar', body: 'برایتان پیام فرستاد.' });
    expect(messageText('en', false, 'Negar', 'hi')).toEqual({ title: 'New message', body: 'You have a new message.' });
    expect(messageText('tr', true, 'Negar', 'https://example.com')).toEqual({ title: 'Negar', body: 'Sana bir mesaj gönderdi.' });
    expect(requestText('fa')).toEqual({ title: 'درخواست پیام تازه', body: 'کسی می‌خواهد با شما گفتگو کند.' });
    expect(requestText('en')).toEqual({ title: 'New message request', body: 'Someone wants to talk to you.' });
    expect(requestText('tr')).toEqual({ title: 'Yeni mesaj isteği', body: 'Biri seninle konuşmak istiyor.' });
    // A support answer: the app's own fallback words, never the answer.
    expect(supportText('en')).toEqual({ title: 'Support replied', body: 'Tap to read the answer.' });
    expect(supportText('fa')).toEqual({ title: 'پشتیبانی پاسخ داد', body: 'برای خوندن جواب بزن.' });
    expect(supportText('tr')).toEqual({ title: 'Destek yanıtladı', body: 'Yanıtı okumak için dokun.' });
    // An invite's reward: the app's own words, naming nobody.
    expect(referralRewardText('en')).toEqual({ title: 'Your invite worked', body: 'Someone joined with your invite. Your reward is in your wallet.' });
    expect(referralRewardText('fa')).toEqual({ title: 'دعوتت جواب داد', body: 'یه نفر با دعوتت اومد. جایزه‌ات توی کیف پولته.' });
    expect(referralRewardText('tr')).toEqual({ title: 'Davetin işe yaradı', body: 'Biri davetinle katıldı. Ödülün cüzdanında.' });
  });

  it('words a quiet turn and a new match’s reminder per language, naming the other person in the title only with previews on', () => {
    expect(nudgeText('fa', 'turn', false, 'Negar')).toEqual({ title: 'یه گفتگو منتظر توئه', body: 'نوبت توئه که جواب بدی.' });
    expect(nudgeText('en', 'turn', false, 'Negar')).toEqual({ title: 'A conversation is waiting for you', body: 'It’s your turn to reply.' });
    expect(nudgeText('tr', 'turn', false, 'Negar')).toEqual({ title: 'Bir sohbet seni bekliyor', body: 'Cevap verme sırası sende.' });
    expect(nudgeText('fa', 'match', false, 'Negar')).toEqual({ title: 'یه سلام کافیه', body: 'مچ تازه‌ات منتظر اولین پیامه.' });
    expect(nudgeText('en', 'match', false, 'Negar')).toEqual({ title: 'Say hello', body: 'Your new match is waiting for a first message.' });
    expect(nudgeText('tr', 'match', false, 'Negar')).toEqual({ title: 'Bir merhaba yeter', body: 'Yeni eşleşmen ilk mesajı bekliyor.' });
    // Previews on: the first name only, in the title; the body stays generic.
    expect(nudgeText('fa', 'turn', true, 'Negar Ahmadi')).toEqual({ title: 'Negar منتظر جوابته', body: 'نوبت توئه که جواب بدی.' });
    expect(nudgeText('en', 'turn', true, 'Negar Ahmadi')).toEqual({ title: 'Negar is waiting for your reply', body: 'It’s your turn to reply.' });
    expect(nudgeText('tr', 'turn', true, 'Negar Ahmadi').title).toBe('Negar cevabını bekliyor');
    expect(nudgeText('fa', 'match', true, 'Negar')).toEqual({ title: 'به Negar سلام کن', body: 'مچ تازه‌ات منتظر اولین پیامه.' });
    expect(nudgeText('en', 'match', true, 'Negar').title).toBe('Say hello to Negar');
    expect(nudgeText('tr', 'match', true, 'Negar').title).toBe('Negar kişisine merhaba de');
    // No usable name (none, or not plainly a name): the generic words.
    expect(nudgeText('en', 'turn', true, undefined).title).toBe('A conversation is waiting for you');
    expect(nudgeText('en', 'match', true, 'sam@example.com').title).toBe('Say hello');
    // The panel's words of a language win.
    expect(nudgeText('en', 'turn', true, 'Negar', { 'push.nudge.turn.named': '{name} wrote to you' }).title).toBe('Negar wrote to you');
  });

  it('tells a reporter only whether something was done, in each language, never what or about whom', () => {
    expect(reportOutcomeText('en', 'actioned')).toEqual({ title: 'Your report was reviewed', body: 'Thanks for reporting. We looked into it and took action.' });
    expect(reportOutcomeText('en', 'reviewed')).toEqual({
      title: 'Your report was reviewed',
      body: 'Thanks for reporting. We looked into it and didn’t find a breach of our rules this time. You can always block someone.',
    });
    expect(reportOutcomeText('fa', 'actioned')).toEqual({ title: 'گزارشت بررسی شد', body: 'ممنون که گزارش دادی. بررسی کردیم و اقدام کردیم.' });
    expect(reportOutcomeText('fa', 'reviewed')).toEqual({
      title: 'گزارشت بررسی شد',
      body: 'ممنون که گزارش دادی. بررسی کردیم و این بار خلافی از قوانین ندیدیم. هر وقت بخوای می\u200cتونی بلاکش کنی.',
    });
    expect(reportOutcomeText('tr', 'actioned')).toEqual({ title: 'Bildirimin incelendi', body: 'Bildirdiğin için teşekkürler. İnceledik ve gerekeni yaptık.' });
    expect(reportOutcomeText('tr', 'reviewed')).toEqual({
      title: 'Bildirimin incelendi',
      body: 'Bildirdiğin için teşekkürler. İnceledik ve bu sefer kurallarımızın ihlalini görmedik. İstediğin zaman birini engelleyebilirsin.',
    });
    // No penalty is ever named.
    for (const locale of LOCALES) {
      const words = [reportOutcomeText(locale, 'actioned'), reportOutcomeText(locale, 'reviewed')].flatMap((t) => [t.title, t.body]).join(' ');
      for (const penalty of ['ban', 'suspend', 'warn', 'shadow', 'مسدود', 'تعلیق', 'هشدار', 'yasak', 'uyarı', 'askıya']) expect(words.toLowerCase(), `${locale} ${penalty}`).not.toContain(penalty);
    }
    // The panel's words of a language take their place.
    expect(reportOutcomeText('en', 'reviewed', { 'push.report.reviewed': 'Checked, nothing found.' }).body).toBe('Checked, nothing found.');
  });

  it('says that a review is ready, in each language, and nothing of what was reviewed or how it went', () => {
    expect(verificationText('fa')).toEqual({ title: 'نتیجه‌ی بررسیت آماده‌ست', body: 'برای دیدنش بزن.' });
    expect(verificationText('en')).toEqual({ title: 'Your review is ready', body: 'Open the app to see it.' });
    expect(verificationText('tr')).toEqual({ title: 'İncelemenin sonucu hazır', body: 'Görmek için dokun.' });
    for (const locale of LOCALES) {
      const words = Object.values(verificationText(locale)).join(' ').toLowerCase();
      for (const tell of ['face', 'verif', 'selfie', 'video', 'badge', 'چهره', 'ویدیو', 'تأیید', 'نشان', 'سلفی', 'yüz', 'doğrula', 'rozet']) expect(words, `${locale} ${tell}`).not.toContain(tell);
    }
    expect(verificationText('fa', { 'push.verification.title': 'جوابت اومد' }).title).toBe('جوابت اومد');
  });

  it('titles a missed call as the app’s call notification does', () => {
    expect(missedCallText('fa', 'audio', false, 'Negar')).toEqual({ title: 'تماس صوتی بی‌پاسخ', body: 'یک تماس بی‌پاسخ دارید.' });
    expect(missedCallText('fa', 'video', true, 'Negar')).toEqual({ title: 'تماس تصویری بی‌پاسخ', body: 'Negar با شما تماس گرفت.' });
    expect(missedCallText('en', 'audio', false, 'Negar')).toEqual({ title: 'Missed voice call', body: 'You missed a call.' });
    expect(missedCallText('en', 'video', true, 'Negar')).toEqual({ title: 'Missed video call', body: 'Negar called you.' });
    expect(missedCallText('tr', 'audio', false, 'Negar')).toEqual({ title: 'Cevapsız sesli arama', body: 'Bir aramayı kaçırdın.' });
    expect(missedCallText('tr', 'video', true, 'Negar')).toEqual({ title: 'Cevapsız görüntülü arama', body: 'Negar seni aradı.' });
  });

  it('says «مچ» and «لایک» in Persian, never another word for them', () => {
    const persian = everyText('fa').join('\n');
    expect(persian).toContain('مچ');
    expect(persian).toContain('لایک');
    for (const other of ['پسند', 'جفت', 'همتا', 'جدید', 'از دست']) expect(persian, other).not.toContain(other);
  });

  it('leaves no text empty, untrimmed or with a placeholder in any language', () => {
    for (const locale of LOCALES) {
      for (const text of everyText(locale)) {
        expect(text.length, locale).toBeGreaterThan(0);
        expect(text, locale).toBe(text.trim());
        expect(text, locale).not.toMatch(/[{}%$]|undefined|null/);
      }
    }
  });
  it('takes the panel’s texts of a language in place of the defaults, and leaves a broken one out', () => {
    const rows = [
      { brandId: 0, locale: 'en', key: 'push.match.title', value: 'It’s a match!' },
      { brandId: 0, locale: 'en', key: 'push.match.named', value: '{name} likes you back.' },
      { brandId: 0, locale: 'en', key: 'push.like.many', value: '{count} new likes' },
      // A row written by hand that breaks a rule: an unknown placeholder, too long, an unknown key.
      { brandId: 0, locale: 'en', key: 'push.message.title', value: 'From {sender}' },
      { brandId: 0, locale: 'en', key: 'push.request.body', value: 'x'.repeat(301) },
      { brandId: 0, locale: 'en', key: 'push.nope.title', value: 'Nope' },
      { brandId: 0, locale: 'fa', key: 'push.match.title', value: 'مچ شدید!' },
    ];
    const merged = mergeStrings(rows, 0);
    const en = usablePushOverrides(merged.get('en') ?? {});
    expect(en).toEqual({ 'push.match.title': 'It’s a match!', 'push.match.named': '{name} likes you back.', 'push.like.many': '{count} new likes' });
    expect(matchText('en', true, 'Negar', en)).toEqual({ title: 'It’s a match!', body: 'Negar likes you back.' });
    expect(matchText('en', false, 'Negar', en)).toEqual({ title: 'It’s a match!', body: "Say hello while it's fresh." });
    expect(likeText('en', 3, en)).toEqual({ title: 'New like', body: '3 new likes' });
    expect(messageText('en', false, 'Negar', undefined, en).title).toBe('New message');
    expect(requestText('en', en)).toEqual(requestText('en'));
    // Each language has its own texts: one without any keeps its defaults.
    expect(usablePushOverrides(merged.get('tr') ?? {})).toEqual({});
    const fa = usablePushOverrides(merged.get('fa') ?? {});
    expect(matchText('fa', false, 'Negar', fa).title).toBe('مچ شدید!');
  });

  it('names a view-once photo with the app’s own words, only with previews on, or the panel’s when they fit', () => {
    expect(messageText('en', true, 'Negar', undefined, undefined, true)).toEqual({ title: 'Negar', body: 'View-once photo' });
    expect(messageText('fa', true, 'Negar', undefined, undefined, true)).toEqual({ title: 'Negar', body: 'عکس یک\u200cبار دیدنی' });
    expect(messageText('tr', true, 'Negar', undefined, undefined, true)).toEqual({ title: 'Negar', body: 'Tek seferlik fotoğraf' });
    // Without previews it is any message.
    expect(messageText('en', false, 'Negar', undefined, undefined, true)).toEqual({ title: 'New message', body: 'You have a new message.' });
    const texts = pushTextsOf({
      brand: null,
      strings: [
        { brandId: 0, locale: 'en', key: 'app.chat_preview_view_once', value: 'A photo to see once' },
        // A specifier or a placeholder the default lacks: left out.
        { brandId: 0, locale: 'fa', key: 'app.chat_preview_view_once', value: 'عکس %1$s' },
        { brandId: 0, locale: 'tr', key: 'app.chat_preview_view_once', value: '{name} fotoğrafı' },
      ],
    });
    expect(texts.get('en')?.['app.chat_preview_view_once']).toBe('A photo to see once');
    expect(messageText('en', true, 'Negar', undefined, texts.get('en'), true).body).toBe('A photo to see once');
    expect(texts.get('fa')).toEqual({});
    expect(texts.get('tr')).toEqual({});
    expect(messageText('tr', true, 'Negar', undefined, texts.get('tr'), true).body).toBe('Tek seferlik fotoğraf');
  });

  it('sends the defaults when the panel’s texts cannot be read', async () => {
    const warned: string[] = [];
    const failing = { get: () => Promise.reject(new Error('down')) };
    const map = await pushOverridesOf(failing, { warn: (_obj, msg) => warned.push(msg) });
    expect(map.size).toBe(0);
    expect(warned).toHaveLength(1);
    const texts = new Map([['en', { 'push.like.title': 'Likes!' }]]);
    expect((await pushOverridesOf({ get: () => Promise.resolve({ pushTexts: texts }) }, { warn: () => undefined })).get('en')).toEqual({ 'push.like.title': 'Likes!' });
  });
});
