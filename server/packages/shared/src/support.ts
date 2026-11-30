import type { AppConfig } from './appConfig.js';
import { supportCategory, type SupportCategory } from './codes.js';

/**
 * Support requests: the limits both sides keep and the response times of
 * `support.settings`. A request is answered in the language it was filed
 * in; the team is shown to the person as the app's team, never by name.
 */

/** support_messages.body's CHECK. */
export const SUPPORT_BODY_MAX = 4_000;
/** The app's subject field (the column allows 200). */
export const SUPPORT_SUBJECT_MAX = 120;
/** Tags on one request (support_tickets.tags CHECK). */
export const SUPPORT_TICKET_TAGS_MAX = 5;
/** Saved replies the panel keeps. */
export const SUPPORT_REPLIES_MAX = 200;
/** Tags the panel keeps (turned-off ones included). */
export const SUPPORT_TAGS_MAX = 50;
export const SUPPORT_TAG_NAME_MAX = 32;
export const SUPPORT_REPLY_TITLE_MAX = 80;

export type SupportSettings = AppConfig['support.settings'];

/** The hours within which the team owes an answer to a request of `category`. */
export function supportDueHours(settings: SupportSettings, category: SupportCategory): number {
  return settings.category_hours[category] ?? settings.default_hours;
}

/** The hours of every category by its code (`{"1": 24, "3": 4, ...}`), for a statement that reads a request's category itself. */
export function supportHoursByCode(settings: SupportSettings): Record<string, number> {
  return Object.fromEntries(supportCategory.names.map((name) => [String(supportCategory.code(name)), supportDueHours(settings, name)]));
}
