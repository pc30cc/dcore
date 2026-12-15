import { isLocale, type Locale } from '@app/shared';

/**
 * The archive's `README.txt` and the few words its files carry, in the
 * account's language (English for any other): every file the archive holds,
 * then each file left out, with why: larger than the per-file limit, or past
 * what the archive can hold.
 */

/** A file the archive does not hold, by the name it would have had. */
export interface LeftOutFile {
  name: string;
  why: 'too_large' | 'archive_full';
}

interface ExportTexts {
  title: string;
  /** `{date}`: the day the archive was made (YYYY-MM-DD). */
  intro: string;
  files: string;
  /** `{mb}`: the per-file limit in MB. */
  tooLarge: string;
  archiveFull: string;
  /** In `blocks.json`, for someone whose account was deleted. */
  deletedAccount: string;
}

const TEXTS: Record<Locale, ExportTexts> = {
  en: {
    title: 'Your data',
    intro: 'This archive is a copy of your account’s data, made on {date}.',
    files: 'Files in this archive:',
    tooLarge: 'Not included, each larger than {mb} MB:',
    archiveFull: 'Not included, the archive reached its size limit:',
    deletedAccount: 'Deleted account',
  },
  fa: {
    title: 'داده\u200cهای شما',
    intro: 'این آرشیو نسخه\u200cای از داده\u200cهای حساب شماست که در {date} ساخته شد.',
    files: 'فایل\u200cهای این آرشیو:',
    tooLarge: 'این فایل\u200cها هرکدام بزرگ\u200cتر از {mb} مگابایت بودند و در آرشیو نیامده\u200cاند:',
    archiveFull: 'این فایل\u200cها در آرشیو نیامده\u200cاند، چون حجم آرشیو به سقف خود رسید:',
    deletedAccount: 'حساب حذف\u200cشده',
  },
  tr: {
    title: 'Verileriniz',
    intro: 'Bu arşiv, hesabınızın verilerinin {date} tarihinde alınmış bir kopyasıdır.',
    files: 'Bu arşivdeki dosyalar:',
    tooLarge: 'Her biri {mb} MB’tan büyük olduğu için eklenmeyen dosyalar:',
    archiveFull: 'Arşiv boyut sınırına ulaştığı için eklenmeyen dosyalar:',
    deletedAccount: 'Silinmiş hesap',
  },
};

/** The texts of an account's language (`users.locale`, a tag such as `fa` or `fa-IR`). */
export function exportTexts(locale: string | null | undefined): ExportTexts {
  const short = (locale ?? '').slice(0, 2).toLowerCase();
  return TEXTS[isLocale(short) ? short : 'en'];
}

/** `README.txt`: what the archive holds and what it left out. */
export function readmeText(locale: string | null | undefined, input: { files: readonly string[]; leftOut: readonly LeftOutFile[]; madeAt: Date; fileMaxBytes: number }): string {
  const t = exportTexts(locale);
  const mb = String(Math.floor(input.fileMaxBytes / (1024 * 1024)));
  const lines = [t.title, '', t.intro.replace('{date}', input.madeAt.toISOString().slice(0, 10)), '', t.files, ...input.files.map((name) => `- ${name}`)];
  const tooLarge = input.leftOut.filter((f) => f.why === 'too_large');
  const archiveFull = input.leftOut.filter((f) => f.why === 'archive_full');
  if (tooLarge.length > 0) lines.push('', t.tooLarge.replace('{mb}', mb), ...tooLarge.map((f) => `- ${f.name}`));
  if (archiveFull.length > 0) lines.push('', t.archiveFull, ...archiveFull.map((f) => `- ${f.name}`));
  return `${lines.join('\n')}\n`;
}
