import { createHash } from 'node:crypto';

/**
 * The audit target id of a text override (`i18n_strings` has no numeric
 * id): the first 60 bits of SHA-256 of `i18n:<locale>:<key>`, as decimal.
 * The history read matches the row's `detail` locale and key as well, so a
 * shared id is harmless.
 */
export function i18nTargetId(locale: string, key: string): string {
  const digest = createHash('sha256').update(`i18n:${locale}:${key}`).digest();
  return (digest.readBigUInt64BE(0) >> 4n).toString();
}
