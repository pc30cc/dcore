import type { StoreId } from '@app/shared';
import type { FooterPageId } from '../lib/i18n';
import type { Localized } from './types';

/**
 * The site's own words: navigation, headings and buttons. What the product
 * is and offers is the brand's (brand.json `tagline`, `description`, `site`),
 * never written here.
 */
export interface UiStrings {
  skipToContent: string;
  languageLabel: string;
  mainNavLabel: string;
  footerPolicies: string;
  footerContact: string;
  /** On a legal page: a draft until brand.json names the day it comes into force, then that day. */
  draftTitle: string;
  draftBody: string;
  inForce: string;
  pageNames: Readonly<Record<FooterPageId | 'download', string>>;
  stores: Readonly<Record<StoreId, { name: string; button: string }>>;
  downloadTitle: string;
  downloadDescription: string;
  downloadSoon: string;
  downloadOnlyStores: string;
  notFoundTitle: string;
  notFoundBody: string;
  notFoundLink: string;
  chooseLanguage: string;
  inviteTitle: string;
  inviteLead: string;
  /** What the ticket is, in its corner. */
  inviteKind: string;
  inviteCode: string;
  inviteCopy: string;
  inviteCopied: string;
  /** Where the code stands, for a browser that runs no script. */
  inviteNoScript: string;
  inviteSteps: readonly string[];
  inviteOpen: string;
  inviteMissing: string;
}

export const ui: Localized<UiStrings> = {
  en: {
    skipToContent: 'Skip to content',
    languageLabel: 'Language',
    mainNavLabel: 'Main',
    footerPolicies: 'Policies and help',
    footerContact: 'Contact',
    draftTitle: 'Draft',
    draftBody: 'This text is a draft and is not in force yet. Until it is, some of it may still change.',
    inForce: 'In force since {date}.',
    pageNames: {
      privacy: 'Privacy Policy',
      terms: 'Terms of Use',
      'community-guidelines': 'Community Guidelines',
      'child-safety': 'Child Safety Standards',
      support: 'Support',
      'delete-account': 'Delete your account',
      download: 'Download',
    },
    stores: {
      play: { name: 'Google Play', button: 'Get it on Google Play' },
      bazaar: { name: 'Cafe Bazaar', button: 'Get it on Cafe Bazaar' },
    },
    downloadTitle: 'Download {appName}',
    downloadDescription: 'Get {appName} from the official app stores.',
    downloadSoon: '{appName} is not in the app stores yet. The store links will appear here once it is published.',
    downloadOnlyStores:
      'Install {appName} only from these stores. We do not offer the app anywhere else, so a copy from another place is not ours.',
    notFoundTitle: 'Page not found',
    notFoundBody: 'The page you are looking for does not exist.',
    notFoundLink: 'Go to Support',
    chooseLanguage: 'Choose your language',
    inviteTitle: 'You are invited to {appName}',
    inviteLead: 'From a friend of yours',
    inviteKind: 'Invitation',
    inviteCode: 'Invite code',
    inviteCopy: 'Copy the code',
    inviteCopied: 'Copied',
    inviteNoScript: 'Your invite code is the last eight letters and digits of this page’s address.',
    inviteSteps: ['Get {appName}.', 'Sign up.', 'Enter this code at the end.'],
    inviteOpen: 'Open in the app',
    inviteMissing: 'This invite link is incomplete. Ask the person who invited you to send it again.',
  },
  fa: {
    skipToContent: 'رفتن به محتوا',
    languageLabel: 'زبان',
    mainNavLabel: 'اصلی',
    footerPolicies: 'سیاست‌ها و راهنما',
    footerContact: 'تماس',
    draftTitle: 'پیش‌نویس',
    draftBody: 'این متن پیش‌نویس است و هنوز اجرایی نیست. تا آن زمان ممکن است چیزهایی در آن عوض شود.',
    inForce: 'از {date} اجرایی است.',
    pageNames: {
      privacy: 'سیاست حریم خصوصی',
      terms: 'شرایط استفاده',
      'community-guidelines': 'قوانین جامعه',
      'child-safety': 'استانداردهای ایمنی کودکان',
      support: 'پشتیبانی',
      'delete-account': 'حذف حساب کاربری',
      download: 'دانلود',
    },
    stores: {
      play: { name: 'گوگل پلی', button: 'دریافت از گوگل پلی' },
      bazaar: { name: 'کافه‌بازار', button: 'دریافت از کافه‌بازار' },
    },
    downloadTitle: 'دانلود {appName}',
    downloadDescription: '{appName} را از فروشگاه‌های رسمی اپ دریافت کنید.',
    downloadSoon: '{appName} هنوز در فروشگاه‌های اپ منتشر نشده است. پیوند فروشگاه‌ها پس از انتشار این‌جا قرار می‌گیرد.',
    downloadOnlyStores:
      '{appName} را فقط از همین فروشگاه‌ها نصب کنید. ما اپ را جای دیگری عرضه نمی‌کنیم، پس نسخه‌ای که از جای دیگر بیاید متعلق به ما نیست.',
    notFoundTitle: 'صفحه پیدا نشد',
    notFoundBody: 'صفحه‌ای که دنبالش هستید وجود ندارد.',
    notFoundLink: 'رفتن به پشتیبانی',
    chooseLanguage: 'زبان خود را انتخاب کنید',
    inviteTitle: 'به {appName} دعوت شده‌اید',
    inviteLead: 'از طرف یکی از دوستانتان',
    inviteKind: 'بلیت دعوت',
    inviteCode: 'کد دعوت',
    inviteCopy: 'کپی کد',
    inviteCopied: 'کپی شد',
    inviteNoScript: 'کد دعوت شما، هشت حرف و عدد آخر نشانی همین صفحه است.',
    inviteSteps: ['{appName} را نصب کنید.', 'ثبت‌نام کنید.', 'در پایان ثبت‌نام، همین کد را وارد کنید.'],
    inviteOpen: 'باز کردن در اپ',
    inviteMissing: 'این پیوند دعوت کامل نیست. از کسی که دعوتتان کرده بخواهید آن را دوباره بفرستد.',
  },
  tr: {
    skipToContent: 'İçeriğe geç',
    languageLabel: 'Dil',
    mainNavLabel: 'Ana menü',
    footerPolicies: 'Politikalar ve yardım',
    footerContact: 'İletişim',
    draftTitle: 'Taslak',
    draftBody: 'Bu metin bir taslaktır ve henüz yürürlükte değildir. Yürürlüğe girene kadar bazı yerleri değişebilir.',
    inForce: '{date} tarihinden beri yürürlükte.',
    pageNames: {
      privacy: 'Gizlilik Politikası',
      terms: 'Kullanım Koşulları',
      'community-guidelines': 'Topluluk Kuralları',
      'child-safety': 'Çocuk Güvenliği Standartları',
      support: 'Destek',
      'delete-account': 'Hesabını sil',
      download: 'İndir',
    },
    stores: {
      play: { name: 'Google Play', button: 'Google Play’den indir' },
      bazaar: { name: 'Cafe Bazaar', button: 'Cafe Bazaar’dan indir' },
    },
    downloadTitle: '{appName} uygulamasını indir',
    downloadDescription: '{appName} uygulamasını resmî uygulama mağazalarından edin.',
    downloadSoon: '{appName} henüz uygulama mağazalarında değil. Yayınlandığında mağaza bağlantıları burada olacak.',
    downloadOnlyStores:
      '{appName} uygulamasını yalnızca bu mağazalardan yükle. Uygulamayı başka hiçbir yerde sunmuyoruz; başka bir yerden gelen kopya bize ait değildir.',
    notFoundTitle: 'Sayfa bulunamadı',
    notFoundBody: 'Aradığın sayfa mevcut değil.',
    notFoundLink: 'Desteğe git',
    chooseLanguage: 'Dilini seç',
    inviteTitle: '{appName} uygulamasına davet edildin',
    inviteLead: 'Bir arkadaşından sana',
    inviteKind: 'Davetiye',
    inviteCode: 'Davet kodu',
    inviteCopy: 'Kodu kopyala',
    inviteCopied: 'Kopyalandı',
    inviteNoScript: 'Davet kodun, bu sayfanın adresindeki son sekiz harf ve rakamdır.',
    inviteSteps: ['{appName} uygulamasını yükle.', 'Kaydol.', 'Kaydın sonunda bu kodu gir.'],
    inviteOpen: 'Uygulamada aç',
    inviteMissing: 'Bu davet bağlantısı eksik. Seni davet eden kişiden bağlantıyı yeniden göndermesini iste.',
  },
};
