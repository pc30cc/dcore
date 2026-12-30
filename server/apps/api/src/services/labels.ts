import type { Locale } from '@app/shared';

/**
 * Default labels of the fixed catalogue lists `GET /v1/config` carries
 * (intentions, report reasons, deletion reasons, support categories) and of photo rejection
 * reasons, text rejection reasons, the face check's reasons and moderation reasons. The panel
 * overrides any of them per brand and locale with an i18n string
 * (`catalog.intention.<key>`, `catalog.report.<key>`,
 * `catalog.deletion.<key>`, `catalog.support.<key>`, `photo.reject.<code>`, `video.reject.<code>`, `face.reject.<code>`,
 * `text.reject.<code>`, `moderation.reason.<code>`), and so of what the app
 * says while the team holds one part of it closed (`paused.<part>`).
 */

type Texts = Readonly<Record<Locale, string>>;

export const intentionLabels: Readonly<Record<string, Texts>> = {
  serious: { en: 'A serious relationship', fa: 'رابطه‌ی جدی', tr: 'Ciddi bir ilişki' },
  marriage: { en: 'Marriage', fa: 'ازدواج', tr: 'Evlilik' },
  friendship: { en: 'Friendship', fa: 'دوستی', tr: 'Arkadaşlık' },
  not_sure: { en: 'Not sure yet', fa: 'هنوز مطمئن نیستم', tr: 'Henüz emin değilim' },
};

export const reportReasonLabels: Readonly<Record<string, Texts>> = {
  fake: { en: 'Fake profile', fa: 'پروفایل جعلی', tr: 'Sahte profil' },
  harassment: { en: 'Harassment', fa: 'آزار یا مزاحمت', tr: 'Taciz' },
  inappropriate: { en: 'Inappropriate content', fa: 'پیام یا عکس نامناسب', tr: 'Uygunsuz içerik' },
  scam: { en: 'Scam or fraud', fa: 'کلاه‌برداری یا درخواست پول', tr: 'Dolandırıcılık' },
  under_18: { en: 'May be under 18', fa: 'به نظر زیر ۱۸ ساله', tr: '18 yaşından küçük olabilir' },
  threat: { en: 'Threat or danger', fa: 'تهدید یا خشونت', tr: 'Tehdit veya tehlike' },
  spam: { en: 'Spam', fa: 'تبلیغ یا پیام تکراری', tr: 'Spam' },
  child_safety: { en: 'A child may be at risk', fa: 'یه بچه ممکنه در خطر باشه', tr: 'Bir çocuk risk altında olabilir' },
  other: { en: 'Something else', fa: 'یه موضوع دیگه', tr: 'Başka bir şey' },
};

export const deletionReasonLabels: Readonly<Record<string, Texts>> = {
  break: { en: 'I need a break', fa: 'یه مدت استراحت می‌خوام', tr: 'Ara vermem gerekiyor' },
  met_someone: { en: 'I met someone', fa: 'با کسی آشنا شدم', tr: 'Biriyle tanıştım' },
  not_useful: { en: 'It is not what I was looking for', fa: 'چیزی نبود که دنبالش بودم', tr: 'Aradığım şey değildi' },
  privacy: { en: 'Privacy concerns', fa: 'نگران حریم خصوصی‌ام', tr: 'Gizlilik endişeleri' },
  bad_experience: { en: 'A bad experience', fa: 'تجربه‌ی خوبی نداشتم', tr: 'Kötü bir deneyim' },
  other: { en: 'Something else', fa: 'یه دلیل دیگه', tr: 'Başka bir neden' },
};

/** What a support request is about (support_tickets.category), as the app offers it. */
export const supportCategoryLabels: Readonly<Record<string, Texts>> = {
  account: { en: 'Account', fa: 'حسابم', tr: 'Hesap' },
  billing: { en: 'Payments and subscriptions', fa: 'پرداخت و اشتراک', tr: 'Ödemeler ve abonelik' },
  safety: { en: 'Safety', fa: 'امنیت و مزاحمت', tr: 'Güvenlik' },
  bug: { en: 'A problem in the app', fa: 'یه مشکل توی اپ', tr: 'Uygulamada bir sorun' },
  privacy: { en: 'Privacy and my data', fa: 'حریم خصوصی و اطلاعاتم', tr: 'Gizlilik ve verilerim' },
  feedback: { en: 'Feedback', fa: 'نظر و پیشنهاد', tr: 'Geri bildirim' },
  other: { en: 'Something else', fa: 'یه موضوع دیگه', tr: 'Başka bir konu' },
};

/** Photo rejection reasons (photos.reject_reason, 1-30); codes without their own text use `0`. */
export const photoRejectLabels: Readonly<Record<number, Texts>> = {
  0: { en: 'This photo was not approved.', fa: 'این عکس تأیید نشد.', tr: 'Bu fotoğraf onaylanmadı.' },
  1: { en: 'A face must be visible.', fa: 'صورتت باید توی عکس دیده بشه.', tr: 'Yüz görünür olmalı.' },
  2: { en: 'Nudity or sexual content is not allowed.', fa: 'برهنگی و صحنه‌ی جنسی نمی‌شه گذاشت.', tr: 'Çıplaklık veya cinsel içerik yasaktır.' },
  3: { en: 'Violent content is not allowed.', fa: 'صحنه‌ی خشن نمی‌شه گذاشت.', tr: 'Şiddet içeren içerik yasaktır.' },
  4: { en: 'Text, contact details or links are not allowed in photos.', fa: 'توی عکس نباید نوشته، شماره، آیدی یا لینک باشه.', tr: 'Fotoğraflarda yazı, iletişim bilgisi veya bağlantı olamaz.' },
  5: { en: 'This photo seems to belong to someone else.', fa: 'به نظر می‌رسه این عکس مال یکی دیگه‌ست.', tr: 'Bu fotoğraf başka birine ait görünüyor.' },
  6: { en: 'The photo is too blurry or too small.', fa: 'عکس خیلی تار یا خیلی کوچیکه.', tr: 'Fotoğraf çok bulanık veya çok küçük.' },
  7: { en: 'Only adults may appear in photos.', fa: 'توی عکس نباید بچه‌ای باشه.', tr: 'Fotoğraflarda yalnızca yetişkinler yer alabilir.' },
  8: { en: 'This file could not be read as a photo. Try another one.', fa: 'این فایل به‌عنوان عکس باز نشد. یکی دیگه رو امتحان کن.', tr: 'Bu dosya fotoğraf olarak okunamadı. Başka bir tane deneyin.' },
  9: { en: 'This photo was not approved.', fa: 'این عکس تأیید نشد.', tr: 'Bu fotoğraf onaylanmadı.' },
  10: {
    en: 'This photo does not fit the rules of the app. Please add one in everyday clothes.',
    fa: 'این عکس با قوانین اپ جور نیست؛ یه عکس با پوشش معمولی بذار.',
    tr: 'Bu fotoğraf uygulamanın kurallarına uymuyor. Günlük kıyafetle çekilmiş bir fotoğraf ekleyin.',
  },
};

/**
 * Profile video rejection reasons (profile_videos.reject_reason: photoRejectReason
 * codes, never 1); codes without their own text use 0.
 */
export const videoRejectLabels: Readonly<Record<number, Texts>> = {
  0: { en: 'This video was not approved.', fa: 'این ویدیو تأیید نشد.', tr: 'Bu video onaylanmadı.' },
  2: { en: 'Nudity or sexual content is not allowed.', fa: 'برهنگی و صحنه‌ی جنسی نمی‌شه گذاشت.', tr: 'Çıplaklık veya cinsel içerik yasaktır.' },
  3: { en: 'Violent content is not allowed.', fa: 'صحنه‌ی خشن نمی‌شه گذاشت.', tr: 'Şiddet içeren içerik yasaktır.' },
  4: { en: 'Text, contact details or links are not allowed in videos.', fa: 'توی ویدیو نباید نوشته، شماره، آیدی یا لینک باشه.', tr: 'Videolarda yazı, iletişim bilgisi veya bağlantı olamaz.' },
  5: { en: 'This video seems to belong to someone else.', fa: 'به نظر می‌رسه این ویدیو مال یکی دیگه‌ست.', tr: 'Bu video başka birine ait görünüyor.' },
  6: { en: 'The video is too blurry or too small.', fa: 'ویدیو خیلی تار یا خیلی کوچیکه.', tr: 'Video çok bulanık veya çok küçük.' },
  7: { en: 'Only adults may appear in videos.', fa: 'توی ویدیو نباید بچه‌ای باشه.', tr: 'Videolarda yalnızca yetişkinler yer alabilir.' },
  8: {
    en: 'This file could not be read as a video, or it is too long. Try another one.',
    fa: 'این فایل به‌عنوان ویدیو باز نشد یا خیلی طولانیه. یکی دیگه رو امتحان کن.',
    tr: 'Bu dosya video olarak okunamadı veya çok uzun. Başka bir tane deneyin.',
  },
  9: { en: 'This video was not approved.', fa: 'این ویدیو تأیید نشد.', tr: 'Bu video onaylanmadı.' },
  10: {
    en: 'This video does not fit the rules of the app. Please add one in everyday clothes.',
    fa: 'این ویدیو با قوانین اپ جور نیست؛ یه ویدیو با پوشش معمولی بذار.',
    tr: 'Bu video uygulamanın kurallarına uymuyor. Günlük kıyafetle çekilmiş bir video ekleyin.',
  },
};

/**
 * Why a face check got a no (verifications.reject_reason): what was seen and,
 * where it helps, what to do next time. Codes without their own text use 0.
 */
export const faceRejectLabels: Readonly<Record<number, Texts>> = {
  0: { en: 'We could not confirm it this time.', fa: 'این بار نتونستیم تأییدش کنیم.', tr: 'Bu kez doğrulayamadık.' },
  1: { en: 'The face in the clip did not look like the one in your profile photos.', fa: 'چهره‌ی ویدیو با عکس‌های پروفایلت یکی به نظر نرسید.', tr: 'Videodaki yüz, profil fotoğraflarındakiyle aynı görünmedi.' },
  2: { en: 'The movements we asked for were not in the clip.', fa: 'حرکت‌هایی که خواسته بودیم توی ویدیو نبود.', tr: 'İstediğimiz hareketler videoda yoktu.' },
  3: { en: 'The clip was too dark or blurry. Try again in good light.', fa: 'ویدیو تاریک یا ناواضح بود. یه جای پرنور دوباره بگیر.', tr: 'Video çok karanlık veya bulanıktı. Aydınlık bir yerde yeniden çek.' },
  4: { en: 'More than one person was in the clip. Film yourself alone.', fa: 'بیشتر از یه نفر توی ویدیو بود. تنها جلوی دوربین باش.', tr: 'Videoda birden fazla kişi vardı. Kameranın önünde tek başına ol.' },
  5: { en: 'The clip could not be opened. This one was not counted; film it again.', fa: 'ویدیو باز نشد. این بار رو حساب نکردیم؛ دوباره بگیر.', tr: 'Video açılamadı. Bu deneme sayılmadı; yeniden çek.' },
  6: { en: 'We could not confirm it this time.', fa: 'این بار نتونستیم تأییدش کنیم.', tr: 'Bu kez doğrulayamadık.' },
};

/**
 * Text rejection reasons (profiles.text_reject_reason, profile_prompts.reject_reason);
 * codes without their own text use 6 (`other`).
 */
export const textRejectLabels: Readonly<Record<number, Texts>> = {
  1: {
    en: 'Contact details, links and social handles are not allowed in your profile.',
    fa: 'توی پروفایل نمی‌شه شماره، لینک یا آیدی گذاشت.',
    tr: 'Profilinizde iletişim bilgisi, bağlantı ve sosyal medya kullanıcı adı olamaz.',
  },
  2: { en: 'Offensive or hateful language is not allowed.', fa: 'توهین و نفرت‌پراکنی اینجا جایی نداره.', tr: 'Saldırgan veya nefret içeren dil yasaktır.' },
  3: { en: 'Sexual content is not allowed in your profile.', fa: 'توی پروفایل نمی‌شه چیز جنسی نوشت.', tr: 'Profilinizde cinsel içerik olamaz.' },
  4: { en: 'Advertising and selling are not allowed.', fa: 'اینجا جای تبلیغ و فروش نیست.', tr: 'Reklam ve satış yasaktır.' },
  5: { en: 'Do not present yourself as someone else.', fa: 'خودت رو جای یکی دیگه معرفی نکن.', tr: 'Kendinizi başka biri olarak tanıtmayın.' },
  6: { en: 'This text was not approved.', fa: 'این نوشته تأیید نشد.', tr: 'Bu metin onaylanmadı.' },
};

/**
 * The default message a person reads for a moderation reason
 * (moderation_actions.reason_code): the panel pre-fills it, in the person's
 * language, and the admin may edit it before sending.
 */
export const moderationReasonLabels: Readonly<Record<number, Texts>> = {
  1: {
    en: 'Your profile does not appear to represent a real person.',
    fa: 'به نظر نمی‌رسه پروفایلت مال یه آدم واقعی باشه.',
    tr: 'Profiliniz gerçek bir kişiyi temsil ediyor görünmüyor.',
  },
  2: { en: 'You harassed or bullied other members.', fa: 'بقیه رو آزار دادی یا مزاحمشون شدی.', tr: 'Diğer üyeleri taciz ettiniz veya rahatsız ettiniz.' },
  3: {
    en: 'You shared content that breaks our community guidelines.',
    fa: 'چیزی گذاشتی که با قوانین اینجا نمی‌خونه.',
    tr: 'Topluluk kurallarımıza aykırı içerik paylaştınız.',
  },
  4: { en: 'Your account was used for scams or fraud.', fa: 'از حسابت برای کلاه‌برداری استفاده شده.', tr: 'Hesabınız dolandırıcılık için kullanıldı.' },
  5: {
    en: 'You must be 18 or older to use this app.',
    fa: 'برای استفاده از این اپ باید حداقل ۱۸ سالت باشه.',
    tr: 'Bu uygulamayı kullanmak için en az 18 yaşında olmalısınız.',
  },
  6: { en: 'You threatened or endangered other members.', fa: 'بقیه رو تهدید کردی یا به خطر انداختی.', tr: 'Diğer üyeleri tehdit ettiniz veya tehlikeye attınız.' },
  7: {
    en: 'Your account sent spam or unwanted promotion.',
    fa: 'از حسابت پیام تبلیغاتی یا مزاحم فرستاده شده.',
    tr: 'Hesabınızdan istenmeyen mesaj veya reklam gönderildi.',
  },
  8: { en: 'Your account broke our child safety rules.', fa: 'حسابت قانون‌های مربوط به ایمنی بچه‌ها رو زیر پا گذاشته.', tr: 'Hesabınız çocuk güvenliği kurallarımızı ihlal etti.' },
  9: { en: 'You used hateful or abusive language.', fa: 'حرف‌های توهین‌آمیز یا نفرت‌پراکن زدی.', tr: 'Nefret içeren veya hakaret eden bir dil kullandınız.' },
  10: {
    en: 'This account was created to get around an earlier restriction.',
    fa: 'این حساب برای دور زدن یه محدودیت قبلی ساخته شده.',
    tr: 'Bu hesap önceki bir kısıtlamayı aşmak için açıldı.',
  },
  99: { en: 'Your account broke our community guidelines.', fa: 'حسابت قوانین اینجا رو زیر پا گذاشته.', tr: 'Hesabınız topluluk kurallarımızı ihlal etti.' },
};

/** What a person reads where a part of the app is closed for a while (the problem `paused`, `GET /v1/config` `paused`, the store's page). */
export const pausedLabels = {
  signups: {
    en: 'We are not taking new sign-ups right now. Please try again a little later.',
    fa: 'الان ثبت‌نام تازه نداریم. یه کم بعد دوباره امتحان کن.',
    tr: 'Şu anda yeni kayıt almıyoruz. Biraz sonra yeniden dene.',
  },
  uploads: {
    en: 'New photos and videos can’t be added right now. Please try again a little later.',
    fa: 'الان نمی‌شه عکس و ویدیوی تازه گذاشت. یه کم بعد دوباره امتحان کن.',
    tr: 'Şu anda yeni fotoğraf ve video eklenemiyor. Biraz sonra yeniden dene.',
  },
  letters: {
    en: 'Writing before a match is closed right now. Please try again a little later.',
    fa: 'الان نمی‌شه قبل از مچ پیام داد. یه کم بعد دوباره امتحان کن.',
    tr: 'Eşleşmeden önce mesaj yazmak şu anda kapalı. Biraz sonra yeniden dene.',
  },
  sales: {
    en: 'Buying opens again a little later. What you have paid for is yours.',
    fa: 'خرید یه کم بعد باز می‌شه. هر چی پولش رو دادی سر جاشه.',
    tr: 'Satın alma biraz sonra yeniden açılır. Ödediğin her şey yerinde duruyor.',
  },
} as const satisfies Readonly<Record<string, Texts>>;

export function label(texts: Texts | undefined, locale: Locale, fallback: string): string {
  return texts?.[locale] ?? texts?.en ?? fallback;
}
