import type { ProcessorHold } from '@app/shared';
import type { Localized } from './types';

/**
 * How the privacy page lists `brand.legal.processors` in a `{processors}`
 * list item: one line per company (`{name}`, `{country}`, what it holds,
 * and the encrypted note where it holds only encrypted copies), or `none`
 * when the brand names none yet.
 */
export interface ProcessorTexts {
  line: string;
  encrypted: string;
  holds: Readonly<Record<ProcessorHold, string>>;
  /** Joins two or more holds. */
  and: string;
  none: string;
}

export const processorTexts: Localized<ProcessorTexts> = {
  en: {
    line: '{name} ({country}): {holds}',
    encrypted: '{line}; encrypted copies only',
    holds: { photos: 'photos', backups: 'database backups', sms: 'text messages' },
    and: ' and ',
    none: 'The companies that store photos and backups and send the text messages, and their countries, will be listed here.',
  },
  fa: {
    line: '{name} ({country}): {holds}',
    encrypted: '{line}؛ فقط نسخه‌های رمزگذاری‌شده',
    holds: { photos: 'عکس‌ها', backups: 'نسخه‌های پشتیبان پایگاه داده', sms: 'پیامک‌ها' },
    and: ' و ',
    none: 'شرکت‌هایی که عکس‌ها و نسخه‌های پشتیبان را نگه می‌دارند و پیامک‌ها را می‌فرستند، همراه با کشورشان، این‌جا فهرست می‌شوند.',
  },
  tr: {
    line: '{name} ({country}): {holds}',
    encrypted: '{line}; yalnızca şifreli kopyalar',
    holds: { photos: 'fotoğraflar', backups: 'veritabanı yedekleri', sms: 'SMS mesajları' },
    and: ' ve ',
    none: 'Fotoğrafları ve yedekleri saklayan, SMS gönderen şirketler ve ülkeleri burada listelenecek.',
  },
};
