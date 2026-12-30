import type { SitePage } from './types';

/**
 * The terms: what the app is, what it asks of people and what it does not
 * promise. Who runs it and the law of the agreement are brand.json's
 * (`{operator}`, `{law}`); neither is made up here.
 */
export const terms: SitePage = {
  legal: true,
  content: {
    en: {
      title: 'Terms of Use',
      description: 'What {appName} is, what we ask of you, and what we can and cannot promise.',
      sections: [
        {
          heading: 'Agreement',
          body: ['By creating an account you accept these terms, the Community Guidelines and the Privacy Policy.', '{operator}'],
        },
        {
          heading: 'What {appName} is',
          body: [
            'An app for adults to meet new people and get to know each other. It shows you people who fit what you are looking for, and if you both want to, it opens a chat between you.',
            'We make no promise that you will meet someone, that anyone will answer you, or that getting to know each other will lead to a relationship or a marriage.',
          ],
        },
        {
          heading: '18 and over only',
          body: ['You must be 18 or older, able to enter into an agreement like this one, and not barred from the app. We close an account we find to be a minor’s.'],
        },
        {
          heading: 'Your account',
          body: [
            'One person, one account. Give true information about yourself, and sign in with a number that is your own.',
            'Never give your sign-in code to anyone, even if they say they are from our team. We never ask you for it.',
          ],
        },
        {
          heading: 'What you post',
          body: [
            'The rights to your photos and texts stay with you. You allow us to show them to others in the app, and to change their size and format for that.',
            'A person on our team looks at a profile photo or video before others see it. Phone numbers, addresses and links are not accepted in profile texts. We tell you why something was refused.',
          ],
        },
        {
          heading: 'What is not allowed',
          body: ['The Community Guidelines have the full list. In short:'],
          list: [
            'Pretending to be someone else, other people’s photos and made-up profiles.',
            'Harassment, threats, insults and sexual messages nobody asked for.',
            'Asking for money, selling, advertising, investments and inviting people to other services.',
            'Offering or asking for money or gifts in return for a meeting or a relationship.',
            'Nudity, sexual content and anything against the law.',
            'Anything that sexualizes children or puts them in danger.',
            'Accounts run by a program, collecting other people’s data, and publishing someone’s chat or profile elsewhere.',
          ],
        },
        {
          heading: 'Purchases and subscriptions',
          body: [
            'Paid features are sold only through the app store you installed {appName} from, and you see the price there before you buy.',
            'Subscriptions renew automatically until you cancel them in that store’s settings, and refunds follow the store’s rules. Uninstalling the app or deleting your account does not cancel a subscription.',
            'No purchase guarantees a match or an answer, and the face check’s badge is not for sale.',
          ],
        },
        {
          heading: 'Suspension and closing an account',
          body: [
            'We may remove a text or a photo, give a warning, or suspend or close an account that breaks these terms. The app tells you the reason, you can appeal there, and a person reads your appeal.',
            'There is one exception: when an account looks like a robot or a danger to others, we may hide it from them without telling its owner, so that whoever is behind it does not learn how to get round us.',
            'You can delete your account at any time.',
          ],
        },
        {
          heading: 'Safety and meeting',
          body: [
            'We do not check anyone’s papers or past. The face check’s badge only means that a person on our team found the face in a clip and in the profile photos to be the same; it says nothing about how that person behaves or whether they tell the truth.',
            'Meet for the first time in a busy place, tell a friend where you are going, never send money, and report anything that worries you. If you are in danger, call your local emergency number first.',
          ],
        },
        {
          heading: 'What we answer for',
          body: [
            'We work to keep the app running and safe, but it may stop for a while, and parts of it may change. We do not answer for what members do, in the app or outside it, except where the law says that we do.',
          ],
        },
        {
          heading: 'When these terms change',
          body: ['When something important changes here, the app shows you the new text and asks for your agreement again. If you do not agree, you can delete your account.'],
        },
        { heading: 'Law and contact', body: ['{law}', 'Questions about these terms: {supportEmail}.'] },
      ],
    },
    fa: {
      title: 'شرایط استفاده',
      description: '{appName} چیست، از شما چه می‌خواهیم و چه قولی می‌توانیم و نمی‌توانیم بدهیم.',
      sections: [
        {
          heading: 'توافق',
          body: ['با ساختن حساب، این شرایط، قوانین جامعه و سیاست حریم خصوصی را می‌پذیرید.', '{operator}'],
        },
        {
          heading: '{appName} چیست',
          body: [
            'اپی است برای آشنایی و دوست‌یابی بزرگسالان. آدم‌هایی را که با خواسته‌های شما جورند نشانتان می‌دهد و اگر هر دو بخواهید، راه گفتگو را بینتان باز می‌کند.',
            'هیچ قولی نمی‌دهیم که کسی را پیدا کنید، کسی پاسختان را بدهد، یا آشنایی‌تان به رابطه یا ازدواج برسد.',
          ],
        },
        {
          heading: 'فقط بالای ۱۸ سال',
          body: ['باید ۱۸ سال تمام داشته باشید، بتوانید چنین توافقی را بپذیرید و از اپ محروم نشده باشید. حسابی را که بفهمیم مال فرد زیر ۱۸ سال است می‌بندیم.'],
        },
        {
          heading: 'حساب شما',
          body: [
            'هر نفر یک حساب. اطلاعات درست درباره‌ی خودتان بدهید و با شماره‌ای وارد شوید که مال خودتان است.',
            'کد ورودتان را به هیچ‌کس ندهید، حتی اگر بگوید از تیم ماست. ما هرگز آن را از شما نمی‌پرسیم.',
          ],
        },
        {
          heading: 'آنچه می‌گذارید',
          body: [
            'حقوق عکس‌ها و نوشته‌هایتان با خودتان می‌ماند. به ما اجازه می‌دهید آن‌ها را در اپ به دیگران نشان بدهیم و برای همین کار اندازه و قالبشان را عوض کنیم.',
            'عکس و ویدیوی پروفایل را پیش از آن‌که دیگران ببینند، یک نفر از تیم ما نگاه می‌کند. شماره‌ی تلفن، نشانی و پیوند در نوشته‌های پروفایل پذیرفته نمی‌شود. اگر چیزی را نپذیریم، دلیلش را به شما می‌گوییم.',
          ],
        },
        {
          heading: 'چه کارهایی مجاز نیست',
          body: ['فهرست کامل در قوانین جامعه است. خلاصه‌اش این است:'],
          list: [
            'جا زدن خود به جای دیگری، گذاشتن عکس دیگران و پروفایل ساختگی.',
            'آزار، تهدید، توهین و پیام جنسی ناخواسته.',
            'خواستن پول، فروش، تبلیغ، سرمایه‌گذاری و دعوت به سرویس‌های دیگر.',
            'پیشنهاد یا خواستن پول و هدیه در برابر دیدار یا رابطه.',
            'برهنگی، محتوای جنسی و هر چیز خلاف قانون.',
            'هر چیزی که کودکان را جنسی جلوه دهد یا به خطر بیندازد.',
            'گرداندن حساب با برنامه، جمع کردن اطلاعات دیگران و گذاشتن گفتگو یا پروفایل کسی جای دیگر.',
          ],
        },
        {
          heading: 'خریدها و اشتراک‌ها',
          body: [
            'امکانات پولی فقط از طریق فروشگاهی فروخته می‌شوند که {appName} را از آن نصب کرده‌اید و قیمت را پیش از خرید همان‌جا می‌بینید.',
            'اشتراک‌ها تا وقتی در تنظیمات همان فروشگاه لغوشان نکنید خودکار تمدید می‌شوند و بازپرداخت طبق قوانین فروشگاه است. پاک کردن اپ یا حذف حساب، اشتراک را لغو نمی‌کند.',
            'هیچ خریدی مچ یا پاسخ کسی را تضمین نمی‌کند و نشان تأیید چهره فروشی نیست.',
          ],
        },
        {
          heading: 'تعلیق و بستن حساب',
          body: [
            'ممکن است نوشته یا عکسی را برداریم، هشدار بدهیم، یا حسابی را که این شرایط را نقض کند تعلیق کنیم یا ببندیم. اپ دلیلش را به شما می‌گوید، همان‌جا می‌توانید اعتراض کنید و یک نفر اعتراضتان را می‌خواند.',
            'یک استثنا هست: اگر حسابی شبیه ربات باشد یا برای دیگران خطرناک به نظر برسد، ممکن است آن را بی آن‌که به صاحبش بگوییم از دید دیگران پنهان کنیم، تا کسی که پشت آن است راه دور زدن ما را یاد نگیرد.',
            'هر زمان بخواهید می‌توانید حساب خود را حذف کنید.',
          ],
        },
        {
          heading: 'ایمنی و دیدار',
          body: [
            'مدارک و گذشته‌ی هیچ‌کس را بررسی نمی‌کنیم. نشان تأیید چهره فقط یعنی یک نفر از تیم ما چهره‌ی یک ویدیو و عکس‌های پروفایل را یکی دانسته است؛ از رفتار آن آدم و راست‌گویی‌اش چیزی نمی‌گوید.',
            'بار اول در جایی شلوغ قرار بگذارید، به یک دوست بگویید کجا می‌روید، هرگز پول نفرستید و هر چیزی را که نگرانتان می‌کند گزارش دهید. اگر در خطر هستید، اول با شماره‌ی اضطراری محلی تماس بگیرید.',
          ],
        },
        {
          heading: 'مسئولیت ما',
          body: [
            'تلاش می‌کنیم اپ کار کند و امن بماند، اما ممکن است مدتی از کار بیفتد یا بخش‌هایی از آن عوض شود. مسئول کارهای کاربران، در اپ یا بیرون از آن، نیستیم، مگر جایی که قانون ما را مسئول بداند.',
          ],
        },
        {
          heading: 'اگر این شرایط عوض شود',
          body: ['اگر چیز مهمی در این متن عوض شود، اپ متن تازه را نشانتان می‌دهد و دوباره موافقتتان را می‌پرسد. اگر موافق نباشید، می‌توانید حسابتان را حذف کنید.'],
        },
        { heading: 'قانون و تماس', body: ['{law}', 'پرسش‌ها درباره‌ی این شرایط: {supportEmail}.'] },
      ],
    },
    tr: {
      title: 'Kullanım Koşulları',
      description: '{appName} nedir, senden ne istiyoruz, neye söz verebilir, neye veremeyiz.',
      sections: [
        {
          heading: 'Sözleşme',
          body: ['Hesap oluşturarak bu koşulları, Topluluk Kuralları’nı ve Gizlilik Politikası’nı kabul etmiş olursun.', '{operator}'],
        },
        {
          heading: '{appName} nedir',
          body: [
            'Yetişkinlerin yeni insanlarla tanışması için bir uygulama. Aradığına uyan kişileri gösterir ve ikiniz de isterseniz aranızda bir sohbet açar.',
            'Biriyle tanışacağına, birinin sana yanıt vereceğine ya da tanışmanızın bir ilişkiye veya evliliğe varacağına söz vermeyiz.',
          ],
        },
        {
          heading: 'Yalnızca 18 yaş ve üzeri',
          body: ['18 yaşında veya daha büyük olmalı, böyle bir sözleşme yapabilmeli ve uygulamadan men edilmemiş olmalısın. Reşit olmayan birine ait olduğunu anladığımız hesabı kapatırız.'],
        },
        {
          heading: 'Hesabın',
          body: [
            'Bir kişi, bir hesap. Kendin hakkında doğru bilgi ver ve sana ait bir numarayla giriş yap.',
            'Giriş kodunu kimseye verme, ekibimizden olduğunu söylese bile. Biz onu senden asla istemeyiz.',
          ],
        },
        {
          heading: 'Paylaştıkların',
          body: [
            'Fotoğraflarının ve yazdıklarının hakları sende kalır. Bunları uygulamada başkalarına göstermemize ve bunun için boyutlarını ve biçimlerini değiştirmemize izin verirsin.',
            'Profil fotoğrafına ya da videosuna, başkaları görmeden önce ekibimizden bir kişi bakar. Profil metinlerinde telefon numarası, adres ve bağlantı kabul edilmez. Bir şeyi reddettiğimizde nedenini söyleriz.',
          ],
        },
        {
          heading: 'Nelere izin yok',
          body: ['Tam liste Topluluk Kuralları’nda. Kısacası:'],
          list: [
            'Başkası gibi davranmak, başkalarının fotoğrafları ve uydurma profiller.',
            'Taciz, tehdit, hakaret ve istenmeyen cinsel mesajlar.',
            'Para istemek, satış, reklam, yatırım ve başka hizmetlere davet.',
            'Bir buluşma ya da ilişki karşılığında para veya hediye önermek ya da istemek.',
            'Çıplaklık, cinsel içerik ve yasaya aykırı her şey.',
            'Çocukları cinselleştiren ya da tehlikeye atan her şey.',
            'Bir programın yürüttüğü hesaplar, başkalarının verilerini toplamak ve birinin sohbetini ya da profilini başka yerde yayımlamak.',
          ],
        },
        {
          heading: 'Satın almalar ve abonelikler',
          body: [
            'Ücretli özellikler yalnızca {appName} uygulamasını yüklediğin mağaza üzerinden satılır; fiyatı satın almadan önce orada görürsün.',
            'Abonelikler, o mağazanın ayarlarından iptal edene kadar otomatik olarak yenilenir; iadeler mağazanın kurallarına tabidir. Uygulamayı kaldırmak veya hesabını silmek aboneliği iptal etmez.',
            'Hiçbir satın alma bir eşleşmeyi ya da yanıtı garanti etmez ve yüz doğrulama rozeti satılık değildir.',
          ],
        },
        {
          heading: 'Askıya alma ve hesabın kapatılması',
          body: [
            'Bir metni veya fotoğrafı kaldırabilir, uyarabilir ya da bu koşulları ihlal eden bir hesabı askıya alabilir veya kapatabiliriz. Uygulama sana nedenini söyler, orada itiraz edebilirsin ve itirazını bir kişi okur.',
            'Tek bir istisna var: bir hesap robota benziyorsa ya da başkaları için tehlikeli görünüyorsa, onu sahibine haber vermeden başkalarından gizleyebiliriz; arkasındaki kişi bizi nasıl aşacağını öğrenmesin diye.',
            'Hesabını istediğin zaman silebilirsin.',
          ],
        },
        {
          heading: 'Güvenlik ve buluşma',
          body: [
            'Kimsenin belgelerini ya da geçmişini kontrol etmeyiz. Yüz doğrulama rozeti yalnızca, ekibimizden bir kişinin bir videodaki yüzle profil fotoğraflarındaki yüzü aynı bulduğu anlamına gelir; o kişinin nasıl davrandığı ya da doğruyu söyleyip söylemediği hakkında bir şey söylemez.',
            'İlk kez kalabalık bir yerde buluş, nereye gittiğini bir arkadaşına söyle, asla para gönderme ve seni endişelendiren her şeyi bildir. Tehlikedeysen önce yerel acil durum numarasını ara.',
          ],
        },
        {
          heading: 'Sorumluluğumuz',
          body: [
            'Uygulamanın çalışması ve güvenli kalması için uğraşırız, ancak bir süre durabilir ve bazı bölümleri değişebilir. Üyelerin uygulamada ya da dışında yaptıklarından, yasanın bizi sorumlu tuttuğu durumlar dışında sorumlu değiliz.',
          ],
        },
        {
          heading: 'Bu koşullar değişirse',
          body: ['Burada önemli bir şey değiştiğinde uygulama sana yeni metni gösterir ve onayını yeniden ister. Kabul etmezsen hesabını silebilirsin.'],
        },
        { heading: 'Yasa ve iletişim', body: ['{law}', 'Bu koşullarla ilgili sorular: {supportEmail}.'] },
      ],
    },
  },
};
