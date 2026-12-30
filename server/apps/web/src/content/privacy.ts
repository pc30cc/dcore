import type { SitePage } from './types';

/**
 * The privacy page: what the server keeps, who sees it and for how long, as
 * the code has it today. Every period the team can change is a placeholder
 * (lib/periods.ts, lib/settings.ts), and the companies, the operator and
 * the day it comes into force are brand.json's. A change in what is stored,
 * shown or deleted changes a sentence here, in the three languages.
 */
export const privacy: SitePage = {
  legal: true,
  content: {
    en: {
      title: 'Privacy Policy',
      description: 'What {appName} keeps about you, who sees it, for how long, and what you can do about it, in plain words.',
      sections: [
        {
          heading: 'In short',
          body: [],
          list: [
            'No member ever sees your phone number.',
            'We do not keep your exact place. Others see your city and a rough distance.',
            'A person on our team looks at your profile photos and video before anyone else sees them.',
            'We do not sell your data. The app carries no other company’s ads and nothing that follows you for them.',
            'You can take a copy of your data, or delete all of it, whenever you like.',
          ],
        },
        {
          heading: 'Who we are',
          body: ['{operator}', 'Questions about privacy go to {supportEmail}.'],
        },
        {
          heading: 'What we keep',
          body: ['Only what the app needs to work:'],
          list: [
            'Your account: the phone number you sign in with. If you sign in with Google, only the identifier Google gives us, not your e-mail address or your name.',
            'Your profile: name, birth date, gender, who and what you are looking for, photos, video, voice, answers, your opening question and whatever else you write or choose.',
            'Sensitive answers, such as religion: only with a separate yes from you. Take it back and they are deleted at once.',
            'A rough location: of your phone’s position we keep an area of about five square kilometres, never the place itself. You can choose your city yourself instead.',
            'What you do in the app: whom you like or pass, matches, profile visits, messages and the photos and voice you send in them, the time and length of calls (never the call itself), reports and blocks.',
            'Purchases: the app store tells us what you bought and the order number. We never see your card.',
            'Your phone: its maker and model, the app’s version and language, a code that recognises this phone and the address notifications reach it by.',
            'How you found us: the store, and the invite or the ad you came with, if there was one.',
            'Support requests you send in the app: the topic, your messages, the app version and language.',
            'The days you open the app (a date on your account, and for three days in a cache), to count active members and to show who has been here lately.',
            'When we review a new profile we may send you a message about it; we keep it with the record of that decision.',
            'Your internet address (IP): in a cache for a day at most, to stop abuse. It is never written beside your account.',
          ],
        },
        {
          heading: 'What the app asks your phone for',
          body: ['Each one is asked for at the moment it is needed. You can say no, or take it back later in your phone’s settings; the rest of the app goes on working.'],
          list: [
            'Camera: for video calls, your profile video and the clip of the face check, only when you start one of them.',
            'Microphone: for calls, voice messages and voice answers, only while you are talking or recording.',
            'Photos: we have no access to your gallery. The app gets only the photo or video you pick.',
            'Notifications: to tell you about matches, messages, likes and calls. Names and the text of messages stay out of them until you turn that on.',
            'Location: to show people near you. Only the approximate one, and only while the app is open: once every few hours, so that you are shown where you are when you move to another city. A city you choose yourself is never changed.',
            'Contacts: we do not ask. The app never reads your phone book.',
          ],
        },
        {
          heading: 'Why we use it',
          body: [
            'To run the app (suggestions, matches, chat and calls), to keep it safe (looking at photos and texts, the face check, stopping fraud and abuse), to process purchases and to answer you. We do not sell personal data.',
            'A program checks messages and profile texts against a list of words and looks for phone numbers and links. It may ask whether you are sure, refuse a text, or hand it to a person on our team. Another one looks for signs of robots and fraud (liking almost everyone, sending many people the same message, several accounts on one phone) and reports them to our team.',
            'A program puts the cards in order. It counts distance, how lately someone was here, how complete their profile is, the answers you share, how often they like others and whether they already liked you, how many likes are waiting for them, whether they are new or verified, and a running boost. Nobody’s looks are given a score.',
          ],
        },
        {
          heading: 'Who sees what',
          body: [
            'Other members see your profile: name, age, gender, photos, video, your answers and what you filled in, your city, a rough distance and whether you have been here lately. You can hide your age, your distance and whether you are online. Nobody sees your birth date or your phone number. The links to your social accounts show only to people you matched with.',
            'Our staff may view messages when this is needed to keep the service safe or to comply with the law.',
            'Moderators see only the messages that come with a report: the reported ones and up to 50 before them. Other conversations open only for the app’s administrators.',
            'Our support team reads your requests; internal notes are never shown to you.',
            'Staff may grant, correct or refund purchases and keep an internal note of why; these notes are not shown to you.',
            'We disclose data to authorities only when the law requires it or to protect someone from serious harm.',
          ],
        },
        {
          heading: 'The face check',
          body: [
            'The face check is optional. You film a short clip of your face, and a person on our team compares it with your profile photos. No program decides anything about your face.',
            'No member ever sees the clip. Its sound and file details are removed, and each time someone on our team opens it that is written down. It is deleted once we have decided, and after {clipDays} days at most if nobody has. What stays is when you were checked and how it ended.',
          ],
        },
        {
          heading: 'Phone numbers you hide from',
          body: [
            'You can enter the phone number of someone who should not find you here. They will not come across you in the app, and they are not told. There are two exceptions: if you already match, or if you like them yourself and they had liked you before.',
            'We do not keep the number itself, only a code made from it that cannot be turned back into the number. We recognise someone by that number alone, so not if they sign in with another number or only with Google. A name you write beside it stays on your phone.',
          ],
        },
        {
          heading: 'When the app crashes',
          body: [
            'If the app closes unexpectedly or stops responding, it sends a technical report: when it happened, the app’s version and store, the phone’s model and Android version, its free memory, how long the app had been open, the screen it was on and the place in the program that failed. It holds no name, no number, no identifier and nothing you wrote, so we cannot tell whose phone it came from.',
          ],
        },
        {
          heading: 'Companies that do part of the work',
          body: ['Each of them gets only what its part of the work needs:'],
          list: [
            '{processors}',
            'The SMS company: your number and the sign-in code, to send the text message.',
            'Google: your phone’s address and the short text of a notification, to deliver it. On a phone without Google’s services the app asks our own server instead.',
            'The app store: it takes the payment itself.',
            'The GIF search: only the words you search for, without your name or address.',
          ],
        },
        {
          heading: 'How long we keep it',
          body: ['Your profile and photos stay until you remove them or delete your account. Everything else has a time limit:'],
          list: [
            'Messages and the record of calls: {messageMonths} months. They are deleted a month at a time, so some stay a few weeks longer.',
            'A conversation whose match has ended: {unmatchedDays} days after the end.',
            'A message you took back: its text for {unsentHours} hours at most.',
            'A view-once photo: a day after it was opened, or {viewOnceDays} days if nobody opens it.',
            'A first message to someone you have not matched with: it waits 14 days for an answer and is deleted {requestDays} days after it was answered or ran out.',
            'Likes and passes: about six weeks.',
            'Profile visits, and the exact time you were last here: 30 days.',
            'In the friends section: a wave for 30 days, a plan until 30 days after its end.',
            'A sign-in: after {signInDays} days without the app you are signed out, and its record is deleted a month later.',
            'A notification waiting on our server for your phone: three days at most.',
            'The clip of the face check: until we decide, {clipDays} days at most. That it took place and how it ended: 180 days, or as long as you wear the badge.',
            'A crash report: {crashDays} days after that fault was last seen.',
            'What was written in a report about someone, the texts of their profile at that moment and the messages copied for it: {evidenceDays} days after the report is closed.',
            'Closed support requests are deleted {supportClosedDays} days after they close.',
            'Backups of our database: {backupDays} days. What is deleted from the app stays in them that long.',
          ],
        },
        {
          heading: 'What has no end date yet',
          body: [
            'If the law obliges us to keep something for a case, it stays until the case ends.',
            'The following stay even after an account is deleted, and we have not set a date for them yet:',
          ],
          list: [
            'Purchases, so that a question about a payment or a refund can be answered.',
            'Reports about someone, our decisions, appeals and bans, so that a person who did harm cannot simply come back. A ban keeps a code of the number and the phone, not the number itself.',
            'Which version of these texts you agreed to, and when.',
            'An empty record that the account existed, without a name, number or birth date, and whose invitation it came with, if there was one.',
          ],
        },
        {
          heading: 'Photos that are deleted',
          body: [
            'A deleted photo is deleted from every copy, normally within an hour; copies cached on the way to phones expire within two days. If a company that holds a copy cannot be reached, the copy is deleted as soon as it can be.',
            'If a company shuts us out for good, a copy may stay with it. An encrypted copy can no longer be read once we have destroyed its key and our backups from before that have expired; an unencrypted one is written down in our own records.',
            'Photos we reject, and the photos of suspended or banned accounts, stay only on our main store (for appeals and evidence) and are removed from the other copies; the copies come back if the suspension or ban is lifted. A rejected photo stays there until you delete it or your account.',
          ],
        },
        {
          heading: 'How we look after it',
          body: [],
          list: [
            'The app talks to our servers over an encrypted connection. Your phone number and our backups are stored encrypted.',
            'Messages are not end-to-end encrypted: they are kept on our server, so that they show on every phone you sign in on and reports can be looked into.',
            'Calls are not recorded.',
            'Each member of the team opens only what their work needs, and each look at a member’s phone number is written down.',
            'Never give your sign-in code to anyone. We never ask you for it.',
          ],
        },
        {
          heading: 'Your choices',
          body: ['To see, correct or delete your data you can write to {supportEmail}. Most of it you can do yourself in the app:'],
          list: [
            'Change or delete anything in your profile.',
            'Hide your age, your distance and whether you are online.',
            'Pause your profile, so that nobody new is shown it.',
            'Block someone, or hide from a phone number.',
            'Choose your notifications, and take back your yes to sensitive answers.',
            'Download a copy of your data, once a week. The link works for a day. It leaves out what belongs to other people and our own safety notes.',
          ],
        },
        {
          heading: 'How to delete everything',
          body: ['Without the app: {deleteAccountPath}. In the app:'],
          list: ['Open {appName} and go to your profile.', 'Open Settings and tap Delete account at the bottom.', 'Confirm.'],
          ordered: true,
        },
        {
          heading: 'What happens then',
          body: [
            'Your account is hidden from everyone at once, and you are signed out on every phone. For {graceDays} days you can still come back: sign in again and choose Restore my account.',
            'After that we delete your phone number, profile, photos, video, voice, answers, opening question, location, the numbers you hide from, and your matches and conversations with everything in them, for both sides. Likes you gave run out by themselves, about six weeks after you gave them.',
          ],
        },
        {
          heading: '18 and over only',
          body: [
            '{appName} is only for people aged 18 and over. We ask for your birth date when you sign up, and we close an account we find to be a minor’s.',
            'If someone under 18 tries to sign up, their birth date is not stored and the account is emptied at once. For a year we keep a code of the number and the phone, so that they cannot be used to come back.',
          ],
        },
        {
          heading: 'This website',
          body: [
            'This website sets no cookies and has no trackers. Its server keeps a short technical log of visits (address, browser, page and time) that overwrites itself as it fills. Where the deletion page offers Google sign-in, the button comes from Google.',
          ],
        },
        {
          heading: 'When this page changes',
          body: ['When something important changes here, the app shows you the new text and asks for your agreement again.'],
        },
      ],
    },
    fa: {
      title: 'سیاست حریم خصوصی',
      description: '{appName} چه چیزی از شما نگه می‌دارد، چه کسی آن را می‌بیند، تا کی می‌ماند و چه اختیارهایی دارید؛ به زبان ساده.',
      sections: [
        {
          heading: 'خلاصه',
          body: [],
          list: [
            'شماره‌ی موبایل شما را هیچ کاربری نمی‌بیند.',
            'جای دقیق شما را نگه نمی‌داریم. دیگران فقط شهر و یک فاصله‌ی تقریبی را می‌بینند.',
            'عکس‌ها و ویدیوی پروفایلتان را پیش از آن‌که کسی ببیند، یک نفر از تیم ما نگاه می‌کند.',
            'اطلاعات شما را نمی‌فروشیم. در اپ نه تبلیغ شرکت‌های دیگر هست و نه ابزاری که شما را برایشان دنبال کند.',
            'هر وقت بخواهید می‌توانید یک نسخه از اطلاعاتتان بگیرید یا همه‌اش را حذف کنید.',
          ],
        },
        {
          heading: 'ما چه کسی هستیم',
          body: ['{operator}', 'پرسش‌های مربوط به حریم خصوصی را به {supportEmail} بفرستید.'],
        },
        {
          heading: 'چه چیزی نگه می‌داریم',
          body: ['فقط آنچه اپ برای کار کردن به آن نیاز دارد:'],
          list: [
            'حساب: شماره‌ی موبایلی که با آن وارد می‌شوید. اگر با حساب Google وارد شوید، فقط شناسه‌ای که Google به ما می‌دهد؛ نه ایمیلتان و نه نامتان.',
            'پروفایل: نام، تاریخ تولد، جنسیت، این‌که دنبال چه کسی و چه جور آشنایی‌ای هستید، عکس‌ها، ویدیو، صدا، پاسخ‌ها، سؤال شروع و هر چیز دیگری که خودتان بنویسید یا انتخاب کنید.',
            'پاسخ‌های حساس، مثل دین: فقط با اجازه‌ی جداگانه‌ی خودتان. اجازه را که پس بگیرید همان لحظه پاک می‌شوند.',
            'موقعیت تقریبی: از جای گوشی فقط یک محدوده‌ی حدود پنج کیلومتر مربعی نگه می‌داریم، نه نقطه‌ی دقیق آن را. می‌توانید به‌جای آن شهرتان را خودتان انتخاب کنید.',
            'کارهایتان در اپ: کسانی که لایک یا رد می‌کنید، مچ‌ها، بازدید از پروفایل‌ها، پیام‌ها و عکس و صدایی که در آن‌ها می‌فرستید، زمان و مدت تماس‌ها (نه خود تماس)، گزارش‌ها و مسدودسازی‌ها.',
            'خریدها: فروشگاه اپ به ما می‌گوید چه خریده‌اید و شماره‌ی سفارش چیست. کارتتان را هرگز نمی‌بینیم.',
            'گوشی: سازنده و مدل آن، نسخه و زبان اپ، کدی که گوشی‌تان را با آن می‌شناسیم و نشانی‌ای که اعلان با آن به دستتان می‌رسد.',
            'از کجا آمده‌اید: فروشگاه، و دعوت یا آگهی‌ای که با آن آمده‌اید، اگر بوده باشد.',
            'درخواست‌های پشتیبانی که در اپ می‌فرستید: موضوع، پیام‌هایتان، نسخه‌ی اپ و زبان آن.',
            'روزهایی که اپ را باز می‌کنید (یک تاریخ روی حسابتان، و به مدت سه روز در حافظه‌ی موقت)، برای شمردن کاربران فعال و نشان دادن این‌که چه کسی تازه این‌جا بوده است.',
            'وقتی پروفایل تازه‌ای را بررسی می‌کنیم، ممکن است درباره‌اش پیامی برایتان بفرستیم؛ این پیام را همراه سابقه‌ی همان تصمیم نگه می‌داریم.',
            'نشانی اینترنتی (IP): حداکثر یک روز در حافظه‌ی موقت، برای گرفتن جلوی سوءاستفاده. آن را کنار حسابتان نمی‌نویسیم.',
          ],
        },
        {
          heading: 'اپ چه اجازه‌هایی از گوشی می‌خواهد',
          body: ['هر کدام را همان وقتی می‌پرسیم که لازم می‌شود. می‌توانید «نه» بگویید یا بعداً در تنظیمات گوشی پسش بگیرید؛ بقیه‌ی اپ کار می‌کند.'],
          list: [
            'دوربین: برای تماس تصویری، ویدیوی پروفایل و ویدیوی تأیید چهره، فقط وقتی خودتان یکی از آن‌ها را شروع می‌کنید.',
            'میکروفون: برای تماس، پیام صوتی و پاسخ صوتی، فقط همان وقتی که حرف می‌زنید یا ضبط می‌کنید.',
            'عکس‌ها: به گالری شما دسترسی نداریم. اپ فقط همان عکس یا ویدیویی را می‌گیرد که خودتان انتخاب می‌کنید.',
            'اعلان‌ها: برای خبر دادن از مچ، پیام، لایک و تماس. تا خودتان روشنش نکنید، نام و متن پیام در اعلان نمی‌آید.',
            'موقعیت: برای نشان دادن آدم‌های نزدیک. فقط موقعیت تقریبی، و فقط وقتی اپ باز است: هر چند ساعت یک بار، تا اگر به شهر دیگری رفتید همان‌جا دیده شوید. شهری را که خودتان انتخاب کنید عوض نمی‌کنیم.',
            'مخاطبان: نمی‌خواهیم. اپ دفترچه‌ی تلفن شما را نمی‌خواند.',
          ],
        },
        {
          heading: 'چرا از آن استفاده می‌کنیم',
          body: [
            'برای کار کردن اپ (پیشنهادها، مچ‌ها، گفتگو و تماس)، امن ماندن آن (نگاه کردن به عکس‌ها و نوشته‌ها، تأیید چهره، گرفتن جلوی کلاهبرداری و آزار)، انجام خریدها و پاسخ دادن به شما. اطلاعات شخصی را نمی‌فروشیم.',
            'یک برنامه پیام‌ها و نوشته‌های پروفایل را با فهرستی از واژه‌ها می‌سنجد و دنبال شماره‌ی تلفن و پیوند می‌گردد. ممکن است بپرسد مطمئن هستید یا نه، نوشته‌ای را نپذیرد، یا آن را به یک نفر از تیم ما بسپارد. برنامه‌ی دیگری دنبال نشانه‌های ربات و کلاهبرداری می‌گردد (لایک کردن تقریباً همه، فرستادن یک پیام به آدم‌های زیاد، چند حساب روی یک گوشی) و آن‌ها را به تیم ما گزارش می‌دهد.',
            'ترتیب کارت‌ها را یک برنامه می‌چیند. فاصله، این‌که کسی تازه این‌جا بوده، کامل بودن پروفایلش، پاسخ‌های مشترکتان، این‌که چقدر لایک می‌کند و آیا شما را لایک کرده، شمار لایک‌های بی‌جوابش، تازه‌وارد بودن، نشان تأیید و بوست در آن اثر دارند. به ظاهر هیچ‌کس نمره نمی‌دهیم.',
          ],
        },
        {
          heading: 'چه کسی چه چیزی را می‌بیند',
          body: [
            'کاربران دیگر پروفایلتان را می‌بینند: نام، سن، جنسیت، عکس‌ها، ویدیو، پاسخ‌ها و آنچه پر کرده‌اید، شهر، فاصله‌ی تقریبی و این‌که تازه این‌جا بوده‌اید یا نه. سن، فاصله و آنلاین بودنتان را می‌توانید پنهان کنید. تاریخ تولد و شماره‌ی شما را هیچ‌کس نمی‌بیند. پیوند شبکه‌های اجتماعی‌تان را فقط کسی می‌بیند که با او مچ هستید.',
            'کارکنان ما ممکن است در صورت لزوم، برای حفظ امنیت سرویس یا رعایت قانون، پیام‌ها را ببینند.',
            'بررسی‌کننده‌ها فقط پیام‌هایی را می‌بینند که همراه یک گزارش آمده‌اند: پیام‌های گزارش‌شده و حداکثر ۵۰ پیام پیش از آن‌ها. گفتگوهای دیگر فقط برای مدیران اپ باز می‌شوند.',
            'تیم پشتیبانی ما درخواست‌هایتان را می‌خواند؛ یادداشت‌های داخلی هرگز به شما نشان داده نمی‌شوند.',
            'کارکنان ممکن است خریدی را به شما بدهند، اصلاح کنند یا مبلغش را برگردانند و دلیل آن را در یادداشتی داخلی ثبت کنند؛ این یادداشت‌ها به شما نشان داده نمی‌شوند.',
            'اطلاعات را فقط وقتی قانون الزام کند یا برای جلوگیری از آسیب جدی به کسی، در اختیار مراجع قرار می‌دهیم.',
          ],
        },
        {
          heading: 'تأیید چهره',
          body: [
            'تأیید چهره اختیاری است. ویدیوی کوتاهی از چهره‌تان می‌گیرید و یک نفر از تیم ما آن را با عکس‌های پروفایلتان مقایسه می‌کند. هیچ برنامه‌ای درباره‌ی چهره‌ی شما تصمیم نمی‌گیرد.',
            'این ویدیو را هیچ کاربری نمی‌بیند. صدا و مشخصات فایلش برداشته می‌شود و هر بار که کسی از تیم بازش کند ثبت می‌شود. تصمیم که گرفته شد پاک می‌شود، و اگر گرفته نشود حداکثر پس از {clipDays} روز. فقط این می‌ماند که چه زمانی بررسی شدید و نتیجه چه بود.',
          ],
        },
        {
          heading: 'شماره‌هایی که از آن‌ها پنهان می‌شوید',
          body: [
            'می‌توانید شماره‌ی کسی را وارد کنید که نمی‌خواهید شما را این‌جا پیدا کند. او در اپ به شما برنمی‌خورد و از این کار هم خبردار نمی‌شود. دو استثنا هست: از قبل با هم مچ باشید، یا خودتان او را لایک کنید و او هم پیش‌تر شما را لایک کرده باشد.',
            'خود شماره را نگه نمی‌داریم؛ فقط کدی که از آن ساخته می‌شود و نمی‌شود دوباره به شماره برش گرداند. آن آدم را فقط با همین شماره می‌شناسیم؛ اگر با شماره‌ی دیگری یا تنها با حساب Google وارد شود، نمی‌شناسیمش. نامی که کنار شماره می‌نویسید روی گوشی خودتان می‌ماند.',
          ],
        },
        {
          heading: 'وقتی اپ ناگهان بسته می‌شود',
          body: [
            'اگر اپ ناگهان بسته شود یا از کار بماند، یک گزارش فنی می‌فرستد: زمان آن، نسخه‌ی اپ و فروشگاه آن، مدل گوشی و نسخه‌ی اندروید، حافظه‌ی آزاد، این‌که اپ چه مدت باز بوده، صفحه‌ای که روی آن بوده و جایی از برنامه که خطا داده است. نام، شماره، شناسه و هیچ نوشته‌ای از شما در آن نیست؛ برای همین نمی‌دانیم از گوشی چه کسی آمده است.',
          ],
        },
        {
          heading: 'شرکت‌هایی که بخشی از کار را انجام می‌دهند',
          body: ['هر کدام فقط همان چیزی را می‌گیرد که برای کارش لازم است:'],
          list: [
            '{processors}',
            'شرکت پیامک: شماره‌ی شما و کد ورود، برای فرستادن پیامک.',
            'Google: نشانی گوشی و متن کوتاه اعلان، برای رساندن آن. روی گوشی‌هایی که سرویس‌های Google ندارند، اپ خبرها را از سرور خود ما می‌گیرد.',
            'فروشگاه اپ: خود پرداخت را انجام می‌دهد.',
            'جستجوی GIF: فقط واژه‌ای که جستجو می‌کنید، بدون نام و نشانی شما.',
          ],
        },
        {
          heading: 'تا کی نگه می‌داریم',
          body: ['پروفایل و عکس‌هایتان تا وقتی می‌مانند که خودتان پاکشان کنید یا حسابتان را حذف کنید. بقیه زمان مشخصی دارند:'],
          list: [
            'پیام‌ها و سابقه‌ی تماس‌ها: {messageMonths} ماه. ماه به ماه پاک می‌شوند، پس بعضی‌ها چند هفته بیشتر می‌مانند.',
            'گفتگویی که مچش تمام شده: {unmatchedDays} روز پس از پایان آن.',
            'پیامی که پس گرفته‌اید: متنش حداکثر {unsentHours} ساعت.',
            'عکس یک‌بار دیدنی: یک روز پس از باز شدن، یا اگر کسی بازش نکند {viewOnceDays} روز.',
            'پیام اول به کسی که هنوز با او مچ نیستید: ۱۴ روز منتظر پاسخ می‌ماند و {requestDays} روز پس از پاسخ یا تمام شدن مهلتش پاک می‌شود.',
            'لایک‌ها و رد کردن‌ها: حدود شش هفته.',
            'بازدید از پروفایل‌ها و زمان دقیق آخرین حضورتان: ۳۰ روز.',
            'در بخش دوستی: دست تکان دادن ۳۰ روز، و برنامه‌ها تا ۳۰ روز پس از پایانشان.',
            'ورود به اپ: اگر {signInDays} روز سراغ اپ نیایید از آن خارج می‌شوید و سابقه‌ی آن ورود یک ماه بعد پاک می‌شود.',
            'اعلانی که روی سرور ما منتظر گوشی شماست: حداکثر سه روز.',
            'ویدیوی تأیید چهره: تا وقتی تصمیم بگیریم، حداکثر {clipDays} روز. این‌که بررسی شده‌اید و نتیجه چه بوده: ۱۸۰ روز، یا تا وقتی نشانش را دارید.',
            'گزارش فنی بسته شدن اپ: {crashDays} روز پس از آخرین باری که آن خطا دیده شد.',
            'متن گزارش درباره‌ی یک نفر، نوشته‌های پروفایل او در آن لحظه و پیام‌هایی که برای بررسی‌اش کپی کرده‌ایم: {evidenceDays} روز پس از بسته شدن گزارش.',
            'درخواست‌های پشتیبانیِ بسته‌شده {supportClosedDays} روز پس از بسته شدن حذف می‌شوند.',
            'نسخه‌های پشتیبان پایگاه داده: {backupDays} روز. آنچه از اپ پاک می‌شود تا همین مدت در آن‌ها می‌ماند.',
          ],
        },
        {
          heading: 'چه چیزی هنوز تاریخ پایان ندارد',
          body: [
            'اگر قانون ما را موظف کند چیزی را برای یک پرونده نگه داریم، تا پایان آن پرونده می‌ماند.',
            'این‌ها حتی پس از حذف حساب می‌مانند و هنوز تاریخی برای پاک کردنشان نگذاشته‌ایم:',
          ],
          list: [
            'خریدها، تا اگر درباره‌ی پرداخت یا برگشت پول پرسشی پیش آمد بشود پاسخ داد.',
            'گزارش‌ها درباره‌ی یک نفر، تصمیم‌های ما، اعتراض‌ها و محرومیت‌ها، تا کسی که آسیب زده به‌سادگی برنگردد. برای محرومیت کدی از شماره و گوشی می‌ماند، نه خود شماره.',
            'این‌که کدام نسخه‌ی این متن‌ها را پذیرفته‌اید و چه زمانی.',
            'ردی خالی از این‌که چنین حسابی وجود داشته، بدون نام، شماره یا تاریخ تولد؛ و اگر با دعوت آمده بود، دعوت کدام حساب.',
          ],
        },
        {
          heading: 'عکس‌هایی که حذف می‌شوند',
          body: [
            'عکسی که حذف می‌شود از همه‌ی نسخه‌ها پاک می‌شود، معمولاً ظرف یک ساعت؛ نسخه‌هایی که در راه رسیدن به گوشی‌ها موقتاً نگه داشته شده‌اند ظرف دو روز از بین می‌روند. اگر شرکتی که نسخه‌ای از عکس را دارد در دسترس نباشد، همین که دوباره در دسترس شد پاکش می‌کنیم.',
            'اگر شرکتی برای همیشه راه ما را ببندد، ممکن است نسخه‌ای نزد آن بماند. نسخه‌ی رمزگذاری‌شده وقتی کلیدش را از بین ببریم و نسخه‌های پشتیبان پیش از آن تمام شوند دیگر خواندنی نیست؛ نسخه‌ی رمزگذاری‌نشده در سوابق خودمان ثبت می‌شود.',
            'عکس‌هایی که رد می‌کنیم و عکس‌های حساب‌های تعلیق‌شده یا محروم‌شده فقط در مخزن اصلی ما می‌مانند (برای رسیدگی به اعتراض و به‌عنوان مدرک) و از نسخه‌های دیگر برداشته می‌شوند؛ اگر تعلیق یا محرومیت لغو شود، این نسخه‌ها برمی‌گردند. عکس ردشده تا وقتی خودتان پاکش کنید یا حسابتان حذف شود همان‌جا می‌ماند.',
          ],
        },
        {
          heading: 'چطور از آن مراقبت می‌کنیم',
          body: [],
          list: [
            'ارتباط اپ با سرورهای ما رمزگذاری شده است. شماره‌ی موبایل شما و نسخه‌های پشتیبان هم رمزگذاری‌شده نگه داشته می‌شوند.',
            'پیام‌ها رمزگذاری سرتاسری ندارند: روی سرور ما می‌مانند تا روی هر گوشی‌ای که با آن وارد شوید دیده شوند و بشود به گزارش‌ها رسیدگی کرد.',
            'تماس‌ها ضبط نمی‌شوند.',
            'هر عضو تیم فقط چیزی را باز می‌کند که کارش به آن نیاز دارد، و هر بار که شماره‌ی کاربری دیده شود ثبت می‌شود.',
            'کد ورودتان را به هیچ‌کس ندهید. ما هرگز آن را از شما نمی‌پرسیم.',
          ],
        },
        {
          heading: 'چه اختیارهایی دارید',
          body: ['برای دیدن، اصلاح یا حذف اطلاعاتتان می‌توانید به {supportEmail} بنویسید. بیشترش را خودتان هم در اپ می‌توانید انجام دهید:'],
          list: [
            'هر چیزی را در پروفایلتان عوض یا پاک کنید.',
            'سن، فاصله و آنلاین بودنتان را پنهان کنید.',
            'پروفایل را موقتاً متوقف کنید تا به آدم تازه‌ای نشان داده نشود.',
            'کسی را مسدود کنید یا از یک شماره پنهان شوید.',
            'اعلان‌ها را انتخاب کنید و اجازه‌ی پاسخ‌های حساس را پس بگیرید.',
            'هفته‌ای یک بار نسخه‌ای از اطلاعاتتان بگیرید. پیوند آن یک روز کار می‌کند. آنچه مال دیگران است و یادداشت‌های ایمنی ما در آن نیست.',
          ],
        },
        {
          heading: 'چطور همه‌چیز را حذف کنید',
          body: ['بدون اپ: {deleteAccountPath}. در اپ:'],
          list: ['{appName} را باز کنید و به پروفایلتان بروید.', 'تنظیمات را باز کنید و پایین آن «حذف حساب» را بزنید.', 'تأیید کنید.'],
          ordered: true,
        },
        {
          heading: 'بعد از آن چه می‌شود',
          body: [
            'حسابتان همان لحظه از دید همه پنهان می‌شود و از همه‌ی گوشی‌ها خارج می‌شوید. تا {graceDays} روز هنوز می‌توانید برگردید: دوباره وارد شوید و «حسابم رو برگردون» را بزنید.',
            'پس از آن شماره‌ی موبایل، پروفایل، عکس‌ها، ویدیو، صدا، پاسخ‌ها، سؤال شروع، موقعیت، شماره‌هایی که از آن‌ها پنهان شده‌اید و مچ‌ها و گفتگوهایتان را با هر چه در آن‌هاست، برای هر دو طرف، حذف می‌کنیم. لایک‌هایی که داده‌اید حدود شش هفته پس از لایک کردن خودشان از بین می‌روند.',
          ],
        },
        {
          heading: 'فقط بالای ۱۸ سال',
          body: [
            '{appName} فقط برای افراد بالای ۱۸ سال است. هنگام ثبت‌نام تاریخ تولدتان را می‌پرسیم و حسابی را که بفهمیم مال فرد زیر ۱۸ سال است می‌بندیم.',
            'اگر کسی زیر ۱۸ سال بخواهد ثبت‌نام کند، تاریخ تولدش ذخیره نمی‌شود و حساب همان لحظه خالی می‌شود. کدی از شماره و گوشی یک سال می‌ماند تا با آن‌ها دوباره وارد نشود.',
          ],
        },
        {
          heading: 'این وب‌سایت',
          body: [
            'این وب‌سایت کوکی و ابزار ردیابی ندارد. سرور آن گزارش فنی کوتاهی از بازدیدها دارد (نشانی اینترنتی، مرورگر، صفحه و زمان) که وقتی پر شود از سر نو نوشته می‌شود. اگر در صفحه‌ی حذف حساب ورود با Google پیشنهاد شود، دکمه‌ی آن از Google می‌آید.',
          ],
        },
        {
          heading: 'اگر این صفحه عوض شود',
          body: ['اگر چیز مهمی در این متن عوض شود، اپ متن تازه را نشانتان می‌دهد و دوباره موافقتتان را می‌پرسد.'],
        },
      ],
    },
    tr: {
      title: 'Gizlilik Politikası',
      description: '{appName} hakkında neleri sakladığımız, bunları kimin gördüğü, ne kadar kaldığı ve senin neler yapabildiğin; sade bir dille.',
      sections: [
        {
          heading: 'Kısaca',
          body: [],
          list: [
            'Telefon numaranı hiçbir üye görmez.',
            'Tam yerini saklamayız. Başkaları yalnızca şehrini ve yaklaşık bir mesafeyi görür.',
            'Profil fotoğraflarına ve videona, başkaları görmeden önce ekibimizden bir kişi bakar.',
            'Verilerini satmayız. Uygulamada başka şirketlerin reklamı da seni onlar için izleyen bir araç da yok.',
            'İstediğin zaman verilerinin bir kopyasını alabilir ya da hepsini silebilirsin.',
          ],
        },
        {
          heading: 'Biz kimiz',
          body: ['{operator}', 'Gizlilikle ilgili soruların için: {supportEmail}.'],
        },
        {
          heading: 'Neleri saklıyoruz',
          body: ['Yalnızca uygulamanın çalışması için gerekenleri:'],
          list: [
            'Hesabın: giriş yaptığın telefon numarası. Google ile giriş yaparsan yalnızca Google’ın bize verdiği kimlik; e-posta adresin ve adın değil.',
            'Profilin: ad, doğum tarihi, cinsiyet, kimi ve nasıl bir tanışma aradığın, fotoğraflar, video, ses, yanıtlar, açılış sorun ve yazdığın ya da seçtiğin diğer her şey.',
            'Din gibi hassas yanıtlar: yalnızca ayrıca izin verirsen. İzni geri aldığında hemen silinirler.',
            'Yaklaşık konum: telefonunun yerinden yalnızca yaklaşık beş kilometrekarelik bir alanı saklarız, yerin kendisini değil. Bunun yerine şehrini kendin de seçebilirsin.',
            'Uygulamada yaptıkların: kimi beğendiğin ya da geçtiğin, eşleşmeler, profil ziyaretleri, mesajlar ve içlerinde gönderdiğin fotoğraf ve sesler, aramaların zamanı ve süresi (aramanın kendisi değil), şikâyetler ve engellemeler.',
            'Satın almalar: uygulama mağazası bize neyi satın aldığını ve sipariş numarasını bildirir. Kartını asla görmeyiz.',
            'Telefonun: markası ve modeli, uygulamanın sürümü ve dili, bu telefonu tanıyan bir kod ve bildirimlerin sana ulaştığı adres.',
            'Bizi nasıl bulduğun: mağaza ve varsa seni getiren davet ya da reklam.',
            'Uygulamada gönderdiğin destek talepleri: konu, mesajların, uygulama sürümü ve dili.',
            'Uygulamayı açtığın günler (hesabında bir tarih ve üç gün boyunca bir önbellekte); aktif üyeleri saymak ve kimin yakınlarda burada olduğunu göstermek için.',
            'Yeni bir profili incelediğimizde sana bununla ilgili bir mesaj gönderebiliriz; bu mesajı o kararın kaydıyla birlikte saklarız.',
            'İnternet adresin (IP): kötüye kullanımı önlemek için en fazla bir gün, bir önbellekte. Hesabının yanına yazılmaz.',
          ],
        },
        {
          heading: 'Uygulama telefonundan neler ister',
          body: ['Her birini gerektiği anda sorarız. Hayır diyebilir ya da izni sonradan telefonunun ayarlarından geri alabilirsin; uygulamanın geri kalanı çalışmaya devam eder.'],
          list: [
            'Kamera: görüntülü arama, profil videosu ve yüz doğrulama videosu için, yalnızca birini kendin başlattığında.',
            'Mikrofon: aramalar, sesli mesajlar ve sesli yanıtlar için, yalnızca konuşurken ya da kaydederken.',
            'Fotoğraflar: galerine erişimimiz yok. Uygulama yalnızca seçtiğin fotoğrafı ya da videoyu alır.',
            'Bildirimler: eşleşme, mesaj, beğeni ve aramaları haber vermek için. Sen açmadıkça bildirimde ad ve mesaj metni yer almaz.',
            'Konum: yakınındaki insanları göstermek için. Yalnızca yaklaşık konum ve yalnızca uygulama açıkken: birkaç saatte bir, başka bir şehre gittiğinde orada görünmen için. Kendi seçtiğin şehri değiştirmeyiz.',
            'Kişiler: istemeyiz. Uygulama rehberini okumaz.',
          ],
        },
        {
          heading: 'Neden kullanıyoruz',
          body: [
            'Uygulamayı çalıştırmak (öneriler, eşleşmeler, sohbet ve aramalar), güvenli tutmak (fotoğraflara ve metinlere bakmak, yüz doğrulaması, dolandırıcılığı ve tacizi önlemek), satın almaları işlemek ve sana yanıt vermek için. Kişisel verileri satmayız.',
            'Bir program mesajları ve profil metinlerini bir kelime listesiyle karşılaştırır, telefon numarası ve bağlantı arar. Emin olup olmadığını sorabilir, bir metni reddedebilir ya da ekibimizden bir kişiye iletebilir. Bir başkası robot ve dolandırıcılık belirtilerini (neredeyse herkesi beğenmek, birçok kişiye aynı mesajı göndermek, bir telefonda birden çok hesap) arar ve ekibimize bildirir.',
            'Kartların sırasını bir program belirler. Mesafeye, kişinin ne kadar yakın zamanda burada olduğuna, profilinin doluluğuna, ortak yanıtlarınıza, ne sıklıkla beğendiğine ve seni beğenip beğenmediğine, yanıt bekleyen beğenilerinin sayısına, yeni ya da doğrulanmış olmasına ve açık bir boost’a bakar. Kimsenin görünüşüne puan verilmez.',
          ],
        },
        {
          heading: 'Kim neyi görür',
          body: [
            'Diğer üyeler profilini görür: ad, yaş, cinsiyet, fotoğraflar, video, yanıtların ve doldurdukların, şehrin, yaklaşık mesafe ve yakınlarda burada olup olmadığın. Yaşını, mesafeni ve çevrimiçi olduğunu gizleyebilirsin. Doğum tarihini ve telefon numaranı kimse görmez. Sosyal hesaplarının bağlantılarını yalnızca eşleştiğin kişiler görür.',
            'Ekibimiz, hizmeti güvende tutmak ya da yasalara uymak için gerektiğinde mesajları görüntüleyebilir.',
            'Denetçiler yalnızca bir şikâyetle gelen mesajları görür: şikâyet edilenleri ve onlardan önceki en fazla 50 mesajı. Diğer sohbetler yalnızca uygulamanın yöneticilerine açılır.',
            'Destek ekibimiz taleplerini okur; iç notlar sana asla gösterilmez.',
            'Ekibimiz satın almaları tanımlayabilir, düzeltebilir veya iade edebilir ve nedenini bir iç notta tutar; bu notlar sana gösterilmez.',
            'Verileri resmî makamlarla yalnızca yasa gerektirdiğinde ya da birini ciddi bir zarardan korumak için paylaşırız.',
          ],
        },
        {
          heading: 'Yüz doğrulaması',
          body: [
            'Yüz doğrulaması isteğe bağlıdır. Yüzünün kısa bir videosunu çekersin, ekibimizden bir kişi onu profil fotoğraflarınla karşılaştırır. Yüzün hakkında hiçbir program karar vermez.',
            'Bu videoyu hiçbir üye görmez. Sesi ve dosya bilgileri çıkarılır, ekipten biri her açtığında bu kaydedilir. Karar verdiğimizde silinir; karar verilmezse en fazla {clipDays} gün sonra. Geriye yalnızca ne zaman incelendiğin ve nasıl sonuçlandığı kalır.',
          ],
        },
        {
          heading: 'Gizlendiğin telefon numaraları',
          body: [
            'Seni burada bulmasını istemediğin birinin telefon numarasını girebilirsin. Uygulamada karşısına çıkmazsın ve bundan haberi olmaz. İki istisna var: zaten eşleştiyseniz ya da sen onu beğenirsen ve o da seni daha önce beğenmişse.',
            'Numaranın kendisini saklamayız; yalnızca ondan üretilen ve yeniden numaraya çevrilemeyen bir kodu saklarız. O kişiyi yalnızca bu numarayla tanırız; başka bir numarayla ya da yalnızca Google ile giriş yaparsa tanıyamayız. Yanına yazdığın ad kendi telefonunda kalır.',
          ],
        },
        {
          heading: 'Uygulama çökerse',
          body: [
            'Uygulama beklenmedik şekilde kapanırsa ya da yanıt vermezse teknik bir rapor gönderir: ne zaman olduğu, uygulamanın sürümü ve mağazası, telefonun modeli ve Android sürümü, boş belleği, uygulamanın ne kadar süredir açık olduğu, hangi ekranda olduğu ve programda hatanın çıktığı yer. İçinde ad, numara, kimlik ya da yazdığın hiçbir şey yoktur; bu yüzden kimin telefonundan geldiğini bilemeyiz.',
          ],
        },
        {
          heading: 'İşin bir kısmını yapan şirketler',
          body: ['Her biri yalnızca kendi işi için gerekeni alır:'],
          list: [
            '{processors}',
            'SMS şirketi: mesajı göndermek için numaran ve giriş kodu.',
            'Google: bildirimi iletmek için telefonunun adresi ve bildirimin kısa metni. Google hizmetleri olmayan telefonlarda uygulama haberleri kendi sunucumuzdan alır.',
            'Uygulama mağazası: ödemeyi kendisi alır.',
            'GIF araması: yalnızca aradığın kelimeler, adın ve adresin olmadan.',
          ],
        },
        {
          heading: 'Ne kadar süre saklıyoruz',
          body: ['Profilin ve fotoğrafların, sen kaldırana ya da hesabını silene kadar kalır. Gerisinin belli bir süresi var:'],
          list: [
            'Mesajlar ve arama kayıtları: {messageMonths} ay. Ay ay silinirler; bu yüzden bazıları birkaç hafta daha kalır.',
            'Eşleşmesi biten bir sohbet: bittikten {unmatchedDays} gün sonra.',
            'Geri aldığın bir mesaj: metni en fazla {unsentHours} saat.',
            'Tek seferlik fotoğraf: açıldıktan bir gün sonra, kimse açmazsa {viewOnceDays} gün.',
            'Eşleşmediğin birine gönderdiğin ilk mesaj: 14 gün yanıt bekler; yanıtlandıktan ya da süresi dolduktan {requestDays} gün sonra silinir.',
            'Beğeniler ve geçişler: yaklaşık altı hafta.',
            'Profil ziyaretleri ve en son burada olduğun tam zaman: 30 gün.',
            'Arkadaşlık bölümünde: el sallama 30 gün, bir plan bitişinden sonra 30 gün.',
            'Giriş: uygulamayı {signInDays} gün kullanmazsan çıkış yapılır ve kaydı bir ay sonra silinir.',
            'Sunucumuzda telefonunu bekleyen bir bildirim: en fazla üç gün.',
            'Yüz doğrulama videosu: karar verene kadar, en fazla {clipDays} gün. Yapıldığı ve nasıl sonuçlandığı: 180 gün ya da rozeti taşıdığın sürece.',
            'Çökme raporu: o hata son görüldükten {crashDays} gün sonra.',
            'Biri hakkındaki şikâyette yazılanlar, profilinin o andaki metinleri ve onun için kopyalanan mesajlar: şikâyet kapandıktan {evidenceDays} gün sonra.',
            'Kapatılan destek talepleri kapandıktan {supportClosedDays} gün sonra silinir.',
            'Veritabanımızın yedekleri: {backupDays} gün. Uygulamadan silinen şey bu süre boyunca yedeklerde kalır.',
          ],
        },
        {
          heading: 'Henüz bitiş tarihi olmayanlar',
          body: [
            'Yasa bizi bir dosya için bir şeyi saklamaya zorunlu kılarsa, o şey dosya bitene kadar kalır.',
            'Şunlar hesap silindikten sonra da kalır ve bunlar için henüz bir tarih belirlemedik:',
          ],
          list: [
            'Satın almalar; bir ödeme ya da iade sorulduğunda yanıt verilebilsin diye.',
            'Biri hakkındaki şikâyetler, kararlarımız, itirazlar ve yasaklar; zarar veren biri kolayca geri dönemesin diye. Bir yasak için numaranın kendisi değil, numaranın ve telefonun bir kodu saklanır.',
            'Bu metinlerin hangi sürümünü ne zaman kabul ettiğin.',
            'Hesabın var olduğuna dair, ad, numara ya da doğum tarihi içermeyen boş bir kayıt; davetle geldiyse hangi hesabın davetiyle geldiği.',
          ],
        },
        {
          heading: 'Silinen fotoğraflar',
          body: [
            'Silinen bir fotoğraf tüm kopyalardan, genellikle bir saat içinde silinir; telefonlara giden yolda önbelleğe alınan kopyaların süresi iki gün içinde dolar. Kopyayı tutan bir şirkete ulaşılamazsa, ulaşılabildiği anda silinir.',
            'Bir şirket bize erişimi tamamen kapatırsa bir kopya orada kalabilir. Şifreli bir kopya, anahtarını yok ettiğimizde ve o tarihten önceki yedeklerimizin süresi dolduğunda artık okunamaz; şifresiz olanı kendi kayıtlarımıza yazarız.',
            'Reddettiğimiz fotoğraflar ile askıya alınmış veya yasaklanmış hesapların fotoğrafları yalnızca ana depomuzda kalır (itirazlar ve kanıt için) ve diğer kopyalardan kaldırılır; askı veya yasak kaldırılırsa kopyalar geri gelir. Reddedilen bir fotoğraf, sen onu ya da hesabını silene kadar orada kalır.',
          ],
        },
        {
          heading: 'Nasıl koruyoruz',
          body: [],
          list: [
            'Uygulama sunucularımızla şifreli bir bağlantı üzerinden konuşur. Telefon numaran ve yedeklerimiz şifreli saklanır.',
            'Mesajlar uçtan uca şifreli değildir: giriş yaptığın her telefonda görünsünler ve şikâyetler incelenebilsin diye sunucumuzda durur.',
            'Aramalar kaydedilmez.',
            'Ekipten herkes yalnızca işinin gerektirdiğini açar ve bir üyenin telefon numarasına her bakış kaydedilir.',
            'Giriş kodunu kimseye verme. Biz onu senden asla istemeyiz.',
          ],
        },
        {
          heading: 'Neler yapabilirsin',
          body: ['Verilerini görmek, düzeltmek veya silmek için {supportEmail} adresine yazabilirsin. Çoğunu uygulamada kendin de yapabilirsin:'],
          list: [
            'Profilindeki her şeyi değiştir ya da sil.',
            'Yaşını, mesafeni ve çevrimiçi olduğunu gizle.',
            'Yeni kimseye gösterilmesin diye profilini duraklat.',
            'Birini engelle ya da bir telefon numarasından gizlen.',
            'Bildirimlerini seç ve hassas yanıtlar için verdiğin izni geri al.',
            'Haftada bir verilerinin bir kopyasını indir. Bağlantı bir gün çalışır. Başkalarına ait olanlar ve kendi güvenlik notlarımız bu kopyada yer almaz.',
          ],
        },
        {
          heading: 'Her şeyi nasıl silersin',
          body: ['Uygulama olmadan: {deleteAccountPath}. Uygulamada:'],
          list: ['{appName} uygulamasını aç ve profiline git.', 'Ayarlar’ı aç ve en alttaki Hesabı sil seçeneğine dokun.', 'Onayla.'],
          ordered: true,
        },
        {
          heading: 'Sonra ne olur',
          body: [
            'Hesabın o anda herkesten gizlenir ve tüm telefonlardan çıkış yapılır. {graceDays} gün boyunca geri dönebilirsin: yeniden giriş yap ve Hesabımı geri getir’i seç.',
            'Bundan sonra telefon numaranı, profilini, fotoğraflarını, videonu, sesini, yanıtlarını, açılış sorunu, konumunu, gizlendiğin numaraları ve içlerindeki her şeyle birlikte eşleşmelerini ve sohbetlerini iki taraf için de sileriz. Verdiğin beğeniler, verdikten yaklaşık altı hafta sonra kendiliğinden biter.',
          ],
        },
        {
          heading: 'Yalnızca 18 yaş ve üzeri',
          body: [
            '{appName} yalnızca 18 yaş ve üzerindeki kişiler içindir. Kaydolurken doğum tarihini sorarız ve reşit olmayan birine ait olduğunu anladığımız hesabı kapatırız.',
            '18 yaşından küçük biri kaydolmaya çalışırsa doğum tarihi saklanmaz ve hesap o anda boşaltılır. Aynı numara ve telefonla geri dönülmesin diye ikisinin bir kodunu bir yıl saklarız.',
          ],
        },
        {
          heading: 'Bu web sitesi',
          body: [
            'Bu web sitesinde çerez ve izleyici yok. Sunucusu, ziyaretlerin kısa bir teknik kaydını tutar (adres, tarayıcı, sayfa ve zaman); kayıt doldukça kendi üzerine yazılır. Silme sayfası Google ile girişi sunuyorsa düğmesi Google’dan gelir.',
          ],
        },
        {
          heading: 'Bu sayfa değişirse',
          body: ['Burada önemli bir şey değiştiğinde uygulama sana yeni metni gösterir ve onayını yeniden ister.'],
        },
      ],
    },
  },
};
