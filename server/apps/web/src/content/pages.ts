import type { DocumentSlug } from '../lib/i18n';
import { privacy } from './privacy';
import { terms } from './terms';
import type { SitePage } from './types';

/**
 * The site's pages. Every brand value is a placeholder (`{appName}`,
 * `{supportEmail}`); no brand name is written here. The legal pages say of
 * themselves whether they are in force yet (components/LegalNotice.astro).
 */

const communityGuidelines: SitePage = {
  legal: true,
  content: {
    en: {
      title: 'Community Guidelines',
      description: 'The rules that keep {appName} safe and respectful.',
      sections: [
        {
          heading: 'Be yourself',
          body: ['Use your own recent photos and true information. No fake profiles and no pretending to be someone else.'],
        },
        { heading: 'Adults only', body: ['Members must be 18 or older. Anything that sexualizes minors is banned outright.'] },
        {
          heading: 'Respect others',
          body: ['No harassment, hate speech, threats or bullying, and no unwanted sexual messages. A “no” ends the conversation.'],
        },
        {
          heading: 'Keep it clean',
          body: ['No nudity or sexual content in photos, prompts or messages. In profile photos and videos, wear what you would wear in the street.'],
        },
        {
          heading: 'No numbers or links in your profile',
          body: ['Leave phone numbers, addresses and links out of your name and your profile texts; they are not accepted. Social accounts have their own place in the profile, and only your matches see them.'],
        },
        {
          heading: 'No scams, no selling',
          body: [
            'Never ask members for money, investments or cryptocurrency, and do not advertise or recruit for other services. Money or gifts in return for a meeting or a relationship are not allowed either, offered or asked for.',
          ],
        },
        { heading: 'Nothing illegal or violent', body: ['No violence, weapons, drugs or anything else illegal.'] },
        {
          heading: 'Report and block',
          body: [
            'Every profile and conversation has Report and Block. Our team reviews every report, and we tell you when we have acted.',
          ],
        },
        {
          heading: 'What happens when rules are broken',
          body: [
            'Depending on how serious it is: content removal, a warning, a suspension or a permanent ban. The app tells you the reason, and you can appeal there. Only an account that looks like a robot or a danger to others may be hidden from them without a word to its owner.',
          ],
        },
      ],
    },
    fa: {
      title: 'قوانین جامعه',
      description: 'قواعدی که {appName} را امن و محترمانه نگه می‌دارد.',
      sections: [
        {
          heading: 'خودتان باشید',
          body: ['عکس‌های تازه‌ی خودتان و اطلاعات درست بگذارید. پروفایل جعلی و جا زدن خود به جای دیگری ممنوع است.'],
        },
        { heading: 'فقط بزرگسالان', body: ['کاربران باید ۱۸ سال یا بیشتر داشته باشند. هر چیزی که کودکان را جنسی جلوه دهد مطلقاً ممنوع است.'] },
        {
          heading: 'به دیگران احترام بگذارید',
          body: ['آزار، نفرت‌پراکنی، تهدید و قلدری ممنوع است و پیام جنسیِ ناخواسته هم. «نه» یعنی پایان گفتگو.'],
        },
        {
          heading: 'پاکیزه بمانید',
          body: ['برهنگی و محتوای جنسی در عکس‌ها، پاسخ‌ها و پیام‌ها ممنوع است. در عکس و ویدیوی پروفایل با پوشش معمولی باشید، مثل وقتی که در خیابان هستید.'],
        },
        {
          heading: 'شماره و پیوند در پروفایل نگذارید',
          body: ['در نام و نوشته‌های پروفایل شماره‌ی تلفن، نشانی و پیوند ننویسید؛ پذیرفته نمی‌شوند. شبکه‌های اجتماعی در پروفایل جای خودشان را دارند و فقط مچ‌هایتان آن‌ها را می‌بینند.'],
        },
        {
          heading: 'نه کلاهبرداری، نه فروش',
          body: [
            'هرگز از کاربران پول، سرمایه‌گذاری یا رمزارز نخواهید و برای سرویس‌های دیگر تبلیغ یا عضوگیری نکنید. پول یا هدیه در برابر دیدار یا رابطه هم ممنوع است؛ نه پیشنهادش کنید و نه بخواهید.',
          ],
        },
        { heading: 'هیچ کار غیرقانونی یا خشونت‌آمیز', body: ['خشونت، سلاح، مواد مخدر و هر چیز غیرقانونی دیگر ممنوع است.'] },
        {
          heading: 'گزارش و مسدودسازی',
          body: ['هر پروفایل و هر گفتگو گزینه‌ی گزارش و مسدودسازی دارد. تیم ما همه‌ی گزارش‌ها را بررسی می‌کند و وقتی اقدام کردیم به شما خبر می‌دهیم.'],
        },
        {
          heading: 'وقتی قانونی نقض شود',
          body: [
            'بسته به شدت آن: حذف محتوا، هشدار، تعلیق یا محرومیت دائمی. اپ دلیلش را به شما می‌گوید و همان‌جا می‌توانید اعتراض کنید. فقط حسابی که شبیه ربات باشد یا برای دیگران خطرناک به نظر برسد ممکن است بدون خبر دادن به صاحبش از دید دیگران پنهان شود.',
          ],
        },
      ],
    },
    tr: {
      title: 'Topluluk Kuralları',
      description: '{appName} uygulamasını güvenli ve saygılı tutan kurallar.',
      sections: [
        {
          heading: 'Kendin ol',
          body: ['Kendi güncel fotoğraflarını ve doğru bilgileri kullan. Sahte profil yok, başkası gibi davranmak yok.'],
        },
        { heading: 'Yalnızca yetişkinler', body: ['Üyeler 18 yaşında veya daha büyük olmalıdır. Küçükleri cinselleştiren her şey kesinlikle yasaktır.'] },
        {
          heading: 'Başkalarına saygı göster',
          body: ['Taciz, nefret söylemi, tehdit ve zorbalık yok; istenmeyen cinsel mesajlar da yok. “Hayır” sohbeti bitirir.'],
        },
        {
          heading: 'Temiz tut',
          body: ['Fotoğraflarda, yanıtlarda ve mesajlarda çıplaklık veya cinsel içerik yok. Profil fotoğraflarında ve videolarında sokakta giydiğin gibi giyin.'],
        },
        {
          heading: 'Profilinde numara ve bağlantı yok',
          body: ['Adına ve profil metinlerine telefon numarası, adres ve bağlantı yazma; kabul edilmez. Sosyal hesapların profilde kendi yeri var ve onları yalnızca eşleştiğin kişiler görür.'],
        },
        {
          heading: 'Dolandırıcılık yok, satış yok',
          body: [
            'Üyelerden asla para, yatırım veya kripto para isteme; başka hizmetlerin reklamını yapma ya da onlara üye toplama. Bir buluşma ya da ilişki karşılığında para veya hediye de yasaktır; ne öner ne iste.',
          ],
        },
        { heading: 'Yasa dışı veya şiddet içeren hiçbir şey', body: ['Şiddet, silah, uyuşturucu ve yasa dışı her şey yasaktır.'] },
        {
          heading: 'Bildir ve engelle',
          body: ['Her profilde ve her sohbette Bildir ve Engelle vardır. Ekibimiz her bildirimi inceler ve işlem yaptığımızda sana haber veririz.'],
        },
        {
          heading: 'Kurallar ihlal edildiğinde',
          body: [
            'Ciddiyetine göre: içeriğin kaldırılması, uyarı, askıya alma veya kalıcı yasak. Uygulama sana nedenini söyler ve orada itiraz edebilirsin. Yalnızca robota benzeyen ya da başkaları için tehlikeli görünen bir hesap, sahibine haber verilmeden başkalarından gizlenebilir.',
          ],
        },
      ],
    },
  },
};

const childSafety: SitePage = {
  legal: true,
  content: {
    en: {
      title: '{appName} Child Safety Standards',
      description: '{appName} has zero tolerance for child sexual abuse and exploitation (CSAE). This page sets out the standards {appName} follows.',
      sections: [
        {
          heading: 'Adults only',
          body: [
            '{appName} is for people aged 18 and over. We ask for a birth date at sign-up and remove any account we believe belongs to a minor.',
          ],
        },
        {
          heading: 'What is prohibited',
          body: [
            'Any content or behaviour that sexualizes, exploits or endangers children, including child sexual abuse material (CSAM), grooming and sextortion. It leads to an immediate, permanent ban.',
          ],
        },
        {
          heading: 'Prevention',
          body: [
            'A person checks profile photos and videos before other members can see them, and a program checks profile texts and messages against a list of forbidden words. Accounts that appear to belong to a minor are removed.',
          ],
        },
        {
          heading: 'Reporting inside the app',
          body: ['Anyone can report a profile or a message from inside {appName}:'],
          list: [
            'Open the profile or the conversation.',
            'Choose Report.',
            'Pick the reason about a minor or child safety, and add what you saw.',
          ],
          ordered: true,
        },
        {
          heading: 'How we handle reports',
          body: [
            'Reports about child safety are reviewed before all others. We remove the content, ban the account and keep the evidence the law requires.',
          ],
        },
        {
          heading: 'Working with the authorities',
          body: [
            'We report child sexual abuse material and child exploitation to the competent authorities, such as the National Center for Missing & Exploited Children (NCMEC) or the national authority where the law requires it, and we comply with the child safety laws that apply to {appName}.',
          ],
        },
        {
          heading: 'Child safety contact',
          body: [
            'Our child safety contact can be reached at {supportEmail}. If a child is in immediate danger, call your local emergency number first.',
          ],
        },
      ],
    },
    fa: {
      title: 'استانداردهای ایمنی کودکان {appName}',
      description: '{appName} در برابر سوءاستفاده و بهره‌کشی جنسی از کودکان (CSAE) هیچ تحملی ندارد. این صفحه استانداردهایی را که {appName} رعایت می‌کند شرح می‌دهد.',
      sections: [
        {
          heading: 'فقط بزرگسالان',
          body: ['{appName} برای افراد ۱۸ سال به بالاست. هنگام ثبت‌نام تاریخ تولد را می‌پرسیم و هر حسابی را که فکر کنیم متعلق به فردی زیر سن قانونی است حذف می‌کنیم.'],
        },
        {
          heading: 'چه چیزی ممنوع است',
          body: [
            'هر محتوا یا رفتاری که کودکان را جنسی جلوه دهد، از آن‌ها بهره‌کشی کند یا آن‌ها را به خطر بیندازد، از جمله محتوای سوءاستفاده‌ی جنسی از کودکان (CSAM)، فریب‌دادن کودکان (grooming) و اخاذی جنسی. نتیجه‌ی آن محرومیت فوری و دائمی است.',
          ],
        },
        {
          heading: 'پیشگیری',
          body: [
            'عکس‌ها و ویدیوهای پروفایل را پیش از آن‌که دیگر کاربران ببینند یک نفر بررسی می‌کند و یک برنامه نوشته‌های پروفایل و پیام‌ها را با فهرستی از واژه‌های ممنوع می‌سنجد. حساب‌هایی که به نظر برسد متعلق به افراد زیر سن قانونی‌اند حذف می‌شوند.',
          ],
        },
        {
          heading: 'گزارش از داخل اپ',
          body: ['هر کسی می‌تواند از داخل {appName} یک پروفایل یا پیام را گزارش کند:'],
          list: ['پروفایل یا گفتگو را باز کنید.', 'گزینه‌ی گزارش را بزنید.', 'دلیل مربوط به کودک یا ایمنی کودکان را انتخاب کنید و آنچه دیده‌اید را بنویسید.'],
          ordered: true,
        },
        {
          heading: 'رسیدگی به گزارش‌ها',
          body: [
            'گزارش‌های مربوط به ایمنی کودکان پیش از همه‌ی گزارش‌های دیگر بررسی می‌شوند. محتوا را حذف می‌کنیم، حساب را محروم می‌کنیم و شواهد را طبق الزام قانون نگه می‌داریم.',
          ],
        },
        {
          heading: 'همکاری با مراجع قانونی',
          body: [
            'محتوای سوءاستفاده‌ی جنسی از کودکان و بهره‌کشی از کودکان را به مراجع صلاحیت‌دار، مانند National Center for Missing & Exploited Children (NCMEC) یا مرجع ملی هر جا که قانون الزام کند، گزارش می‌دهیم و از قوانین ایمنی کودکان که بر {appName} حاکم است پیروی می‌کنیم.',
          ],
        },
        {
          heading: 'تماس درباره‌ی ایمنی کودکان',
          body: ['مسئول ایمنی کودکان ما از راه {supportEmail} در دسترس است. اگر کودکی در خطر فوری است، اول با شماره‌ی اضطراری محلی تماس بگیرید.'],
        },
      ],
    },
    tr: {
      title: '{appName} Çocuk Güvenliği Standartları',
      description: '{appName}, çocukların cinsel istismarına ve sömürüsüne (CSAE) karşı sıfır tolerans uygular. Bu sayfa {appName} uygulamasının uyduğu standartları anlatır.',
      sections: [
        {
          heading: 'Yalnızca yetişkinler',
          body: ['{appName} 18 yaş ve üzerindeki kişiler içindir. Kayıt sırasında doğum tarihi isteriz ve reşit olmayan birine ait olduğunu düşündüğümüz her hesabı kaldırırız.'],
        },
        {
          heading: 'Neler yasaktır',
          body: [
            'Çocuk cinsel istismarı materyali (CSAM), çocukları kandırarak yaklaşma (grooming) ve cinsel şantaj dahil, çocukları cinselleştiren, sömüren veya tehlikeye atan her türlü içerik ve davranış. Sonucu anında ve kalıcı yasaktır.',
          ],
        },
        {
          heading: 'Önleme',
          body: [
            'Profil fotoğraflarını ve videolarını diğer üyeler görmeden önce bir kişi kontrol eder; bir program profil metinlerini ve mesajları yasaklı kelimelerin listesiyle karşılaştırır. Reşit olmayan birine ait görünen hesaplar kaldırılır.',
          ],
        },
        {
          heading: 'Uygulama içinden bildirme',
          body: ['Herkes {appName} içinden bir profili veya mesajı bildirebilir:'],
          list: ['Profili veya sohbeti aç.', 'Bildir’i seç.', 'Reşit olmayan biri veya çocuk güvenliğiyle ilgili nedeni seç ve gördüğünü ekle.'],
          ordered: true,
        },
        {
          heading: 'Bildirimleri nasıl ele alıyoruz',
          body: [
            'Çocuk güvenliğiyle ilgili bildirimler herkesten önce incelenir. İçeriği kaldırır, hesabı yasaklar ve yasanın gerektirdiği delilleri saklarız.',
          ],
        },
        {
          heading: 'Resmî makamlarla iş birliği',
          body: [
            'Çocuk cinsel istismarı materyalini ve çocuk sömürüsünü, National Center for Missing & Exploited Children (NCMEC) gibi yetkili makamlara veya yasanın gerektirdiği yerde ulusal makama bildiririz ve {appName} için geçerli çocuk güvenliği yasalarına uyarız.',
          ],
        },
        {
          heading: 'Çocuk güvenliği iletişimi',
          body: ['Çocuk güvenliği sorumlumuza {supportEmail} adresinden ulaşabilirsin. Bir çocuk acil tehlikedeyse önce yerel acil durum numarasını ara.'],
        },
      ],
    },
  },
};

const support: SitePage = {
  legal: false,
  content: {
    en: {
      title: 'Support',
      description: 'How to reach the {appName} team, report someone, appeal a decision and get answers to common questions.',
      sections: [
        { heading: 'Write to us', body: ['E-mail {supportEmail}. You can write in Persian, English or Turkish. In the app, Settings also has a Support section where you can write to us and see our answers.'] },
        {
          heading: 'Report someone',
          body: [
            'Open the person’s profile or your conversation with them and choose Report. Pick a reason and add what happened; you can block them at the same time. Reports go straight to our moderation team, and we tell you when we have acted. If someone is in danger, call your local emergency number first.',
          ],
        },
        {
          heading: 'If we restricted your account',
          body: [
            'When we warn, suspend or ban an account, the app always shows the reason. If you think we got it wrong, appeal from the app:',
          ],
          list: [
            'Open {appName}. The notice about your account opens by itself.',
            'Choose Appeal and tell us what we should know.',
            'A person on our team reviews it. The answer appears in the app, and a lifted restriction takes effect at once.',
          ],
          ordered: true,
        },
        {
          heading: 'Common questions',
          body: [],
          faq: [
            {
              question: 'I did not get the sign-in code.',
              answer:
                'Check that the number, with its country code, is right. Text messages can take a minute; you can ask for a new code after 60 seconds. If it still does not arrive, write to {supportEmail} with the number’s country.',
            },
            {
              question: 'How do I cancel a subscription?',
              answer:
                'In the store you bought it from: Google Play (Payments and subscriptions) or the Cafe Bazaar app. Uninstalling the app or deleting your account does not cancel it.',
            },
            {
              question: 'A purchase does not show up in the app.',
              answer:
                'Open the subscription screen in the app and choose Restore purchases. If it is still missing, write to us with the store’s receipt.',
            },
            {
              question: 'Can I pause my account instead of deleting it?',
              answer: 'Yes. Pausing hides your profile from new people; your matches and conversations stay. Turn it off whenever you like.',
            },
            {
              question: 'How do I delete my account?',
              answer: 'In the app, or without it at {deleteAccountPath}.',
            },
          ],
        },
        {
          heading: 'Purchases and refunds',
          body: [
            'Purchases are made through your app store, and refunds follow its rules. Paid features are tied to the store you bought them in.',
          ],
        },
      ],
    },
    fa: {
      title: 'پشتیبانی',
      description: 'راه‌های تماس با تیم {appName}، گزارش یک کاربر، اعتراض به یک تصمیم و پاسخ پرسش‌های رایج.',
      sections: [
        { heading: 'به ما بنویسید', body: ['به {supportEmail} ایمیل بزنید. می‌توانید به فارسی، انگلیسی یا ترکی بنویسید. در اپ هم بخش پشتیبانی در تنظیمات هست که می‌توانید از آن‌جا به ما بنویسید و پاسخ‌ها را ببینید.'] },
        {
          heading: 'گزارش یک کاربر',
          body: [
            'پروفایل آن فرد یا گفتگو با او را باز کنید و گزینه‌ی گزارش را بزنید. دلیلی انتخاب کنید و آنچه پیش آمده را بنویسید؛ هم‌زمان می‌توانید او را مسدود هم کنید. گزارش مستقیم به تیم نظارت ما می‌رسد و وقتی اقدام کردیم به شما خبر می‌دهیم. اگر کسی در خطر است، اول با شماره‌ی اضطراری محلی تماس بگیرید.',
          ],
        },
        {
          heading: 'اگر حساب شما محدود شده است',
          body: ['وقتی به حسابی هشدار می‌دهیم، آن را تعلیق یا محروم می‌کنیم، اپ همیشه دلیلش را نشان می‌دهد. اگر فکر می‌کنید اشتباه کرده‌ایم، از داخل اپ اعتراض کنید:'],
          list: [
            '{appName} را باز کنید. پیام مربوط به حسابتان خودش باز می‌شود.',
            'گزینه‌ی اعتراض را بزنید و آنچه باید بدانیم را بنویسید.',
            'یکی از اعضای تیم ما آن را بررسی می‌کند. پاسخ در اپ نشان داده می‌شود و اگر محدودیت برداشته شود، همان لحظه اعمال می‌شود.',
          ],
          ordered: true,
        },
        {
          heading: 'پرسش‌های رایج',
          body: [],
          faq: [
            {
              question: 'کد ورود به دستم نرسید.',
              answer:
                'مطمئن شوید شماره، همراه با کد کشور، درست است. پیامک ممکن است یک دقیقه طول بکشد؛ پس از ۶۰ ثانیه می‌توانید کد تازه بخواهید. اگر باز هم نرسید، با ذکر کشور آن شماره به {supportEmail} بنویسید.',
            },
            {
              question: 'اشتراک را چطور لغو کنم؟',
              answer: 'در فروشگاهی که از آن خریده‌اید: گوگل پلی (بخش پرداخت‌ها و اشتراک‌ها) یا اپ کافه‌بازار. حذف اپ از گوشی یا حذف حساب، اشتراک را لغو نمی‌کند.',
            },
            {
              question: 'خریدم در اپ دیده نمی‌شود.',
              answer: 'صفحه‌ی اشتراک را در اپ باز کنید و «بازیابی خرید» را بزنید. اگر باز هم نبود، با رسید فروشگاه به ما بنویسید.',
            },
            {
              question: 'می‌توانم به‌جای حذف، حسابم را موقتاً متوقف کنم؟',
              answer: 'بله. با توقف موقت، پروفایل شما به افراد تازه نشان داده نمی‌شود و مچ‌ها و گفتگوهایتان می‌مانند. هر وقت خواستید آن را خاموش کنید.',
            },
            {
              question: 'حسابم را چطور حذف کنم؟',
              answer: 'در اپ، یا بدون اپ در {deleteAccountPath}.',
            },
          ],
        },
        {
          heading: 'خرید و بازپرداخت',
          body: ['خریدها از طریق فروشگاه اپ شما انجام می‌شوند و بازپرداخت طبق قوانین آن است. امکانات پولی به فروشگاهی که از آن خریده‌اید وابسته‌اند.'],
        },
      ],
    },
    tr: {
      title: 'Destek',
      description: '{appName} ekibine nasıl ulaşılır, biri nasıl bildirilir, bir karara nasıl itiraz edilir ve sık sorulan sorular.',
      sections: [
        { heading: 'Bize yaz', body: ['{supportEmail} adresine e-posta gönder. Farsça, İngilizce veya Türkçe yazabilirsin. Uygulamada Ayarlar’daki Destek bölümünden de bize yazabilir ve yanıtlarımızı görebilirsin.'] },
        {
          heading: 'Birini bildir',
          body: [
            'Kişinin profilini veya onunla sohbetini aç ve Bildir’i seç. Bir neden seç ve ne olduğunu ekle; aynı anda engelleyebilirsin de. Bildirimler doğrudan denetim ekibimize ulaşır ve işlem yaptığımızda sana haber veririz. Biri tehlikedeyse önce yerel acil durum numarasını ara.',
          ],
        },
        {
          heading: 'Hesabın kısıtlandıysa',
          body: ['Bir hesabı uyardığımızda, askıya aldığımızda veya yasakladığımızda uygulama nedenini her zaman gösterir. Yanıldığımızı düşünüyorsan uygulamadan itiraz et:'],
          list: [
            '{appName} uygulamasını aç. Hesabınla ilgili bildirim kendiliğinden açılır.',
            'İtiraz et’i seç ve bilmemiz gerekenleri yaz.',
            'Ekibimizden biri inceler. Yanıt uygulamada görünür; kaldırılan bir kısıtlama hemen geçerli olur.',
          ],
          ordered: true,
        },
        {
          heading: 'Sık sorulan sorular',
          body: [],
          faq: [
            {
              question: 'Giriş kodu gelmedi.',
              answer:
                'Numaranın ülke koduyla birlikte doğru olduğundan emin ol. SMS bir dakika kadar sürebilir; 60 saniye sonra yeni kod isteyebilirsin. Yine gelmezse numaranın ülkesini belirterek {supportEmail} adresine yaz.',
            },
            {
              question: 'Aboneliğimi nasıl iptal ederim?',
              answer: 'Satın aldığın mağazadan: Google Play (Ödemeler ve abonelikler) veya Cafe Bazaar uygulaması. Uygulamayı kaldırmak veya hesabını silmek aboneliği iptal etmez.',
            },
            {
              question: 'Bir satın alma uygulamada görünmüyor.',
              answer: 'Uygulamada abonelik ekranını aç ve Satın alımları geri yükle’yi seç. Hâlâ görünmüyorsa mağaza makbuzuyla bize yaz.',
            },
            {
              question: 'Hesabımı silmek yerine duraklatabilir miyim?',
              answer: 'Evet. Duraklatınca profilin yeni kişilere gösterilmez; eşleşmelerin ve sohbetlerin kalır. İstediğin zaman kapatabilirsin.',
            },
            {
              question: 'Hesabımı nasıl silerim?',
              answer: 'Uygulamada ya da uygulama olmadan {deleteAccountPath} adresinde.',
            },
          ],
        },
        {
          heading: 'Satın almalar ve iadeler',
          body: ['Satın almalar uygulama mağazan üzerinden yapılır ve iadeler onun kurallarına tabidir. Ücretli özellikler satın aldığın mağazaya bağlıdır.'],
        },
      ],
    },
  },
};

export const sitePages: Readonly<Record<DocumentSlug, SitePage>> = {
  privacy,
  terms,
  'community-guidelines': communityGuidelines,
  'child-safety': childSafety,
  support,
};
