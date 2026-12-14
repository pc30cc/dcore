import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { useWide } from './useWide';

/**
 * Every list's search field: its full hint (from the `sm` breakpoint up) and
 * a short one a phone shows, which fits the field at 360 px in every
 * language, so a hint is never cut inside a word. The field's accessible
 * name or description keeps the full hint at every width.
 */
export const SEARCH_HINTS = {
  users: { full: 'users.search.placeholder', short: 'users.search.placeholderShort' },
  /** The users search by a device id (a role holding moderation.read). */
  usersDevice: { full: 'users.search.device', short: 'users.search.deviceShort' },
  support: { full: 'support.search.placeholder', short: 'support.search.placeholderShort' },
  purchases: { full: 'purchases.search.placeholder', short: 'purchases.search.placeholderShort' },
  terms: { full: 'terms.search', short: 'terms.searchShort' },
  deviceBans: { full: 'deviceBans.lookup', short: 'deviceBans.lookupShort' },
  appTexts: { full: 'content.texts.search', short: 'content.texts.searchShort' },
  savedReplies: { full: 'ticket.savedReplies.search', short: 'ticket.savedReplies.searchShort' },
} as const satisfies Readonly<Record<string, { full: MessageKey; short: MessageKey }>>;

export type SearchList = keyof typeof SEARCH_HINTS;

export interface SearchHint {
  /** What the field shows: the short hint on a phone, else the full one. */
  placeholder: string;
  /** The full hint, at every width. */
  full: string;
  /** For a field whose name is not the hint: the full hint as its description while the short one shows. */
  description: { 'aria-description'?: string };
}

export function useSearchHint(list: SearchList): SearchHint {
  const { t } = useI18n();
  const wide = useWide();
  const { full, short } = SEARCH_HINTS[list];
  const fullText = t(full);
  return { placeholder: wide ? fullText : t(short), full: fullText, description: wide ? {} : { 'aria-description': fullText } };
}
