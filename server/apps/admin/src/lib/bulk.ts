import {
  BULK_USERS_MAX,
  BULK_USERS_MIN,
  adminBulkKinds,
  locales,
  type AdminBulkItem,
  type AdminBulkKind,
  type AdminBulkOutcome,
  type AdminMe,
  type AdminUserSummary,
  type Locale,
  type ModerationReason,
  type Permission,
} from '@app/shared';
import type { MessageKey } from '@/i18n/messages';
import { asciiDigits } from './format';
import { can } from './session';
import { endField, endOf, personLocale, type UntilChoice } from './users';

/**
 * The bulk actions' rules, apart from the components: the kinds a role
 * holds, the chosen people (in the order chosen, never past the cap), the
 * languages they read with how many read each, the form's problems, the
 * exact body, the typed count (Persian and Arabic digits too) and the
 * outcomes counted.
 */

export { BULK_USERS_MAX, BULK_USERS_MIN };

/** The permission each kind needs besides users.bulk. */
const KIND_PERMISSION: Readonly<Record<AdminBulkKind, Permission>> = {
  warn: 'users.warn',
  suspend: 'users.suspend',
  ban: 'users.ban',
  shadowban: 'users.shadowban',
  'revoke-sessions': 'users.revoke_sessions',
};

/** The kinds the admin may run on many people: none without users.bulk, else those whose own permission they hold. */
export function heldBulkKinds(me: AdminMe | null): AdminBulkKind[] {
  if (!can(me, 'users.bulk')) return [];
  return adminBulkKinds.filter((kind) => can(me, KIND_PERMISSION[kind]));
}

/** The chosen people by public id, in the order chosen. */
export type Chosen = ReadonlyMap<string, AdminUserSummary>;

export const noneChosen: Chosen = new Map();

/** `chosen` with `user` added (not past the cap) or taken out. */
export function toggleChosen(chosen: Chosen, user: AdminUserSummary, on: boolean): Chosen {
  const next = new Map(chosen);
  if (!on) next.delete(user.id);
  else if (!next.has(user.id) && next.size < BULK_USERS_MAX) next.set(user.id, user);
  return next;
}

/** The page's own box: ticked when every row is chosen, half when some are, off when none can be added. */
export function pageChoice(chosen: Chosen, page: readonly AdminUserSummary[]): { checked: boolean; indeterminate: boolean; disabled: boolean } {
  const inPage = page.filter((user) => chosen.has(user.id)).length;
  return {
    checked: page.length > 0 && inPage === page.length,
    indeterminate: inPage > 0 && inPage < page.length,
    disabled: page.length === 0 || (inPage === 0 && chosen.size >= BULK_USERS_MAX),
  };
}

/** The page's box clicked: the rest of the page added in its order up to the cap, or, when it is all in (or the cap is reached), the page taken out. */
export function togglePage(chosen: Chosen, page: readonly AdminUserSummary[]): Chosen {
  const inPage = page.filter((user) => chosen.has(user.id)).length;
  const takeOut = inPage === page.length || chosen.size >= BULK_USERS_MAX;
  const next = new Map(chosen);
  for (const user of page) {
    if (takeOut) next.delete(user.id);
    else if (!next.has(user.id) && next.size < BULK_USERS_MAX) next.set(user.id, user);
  }
  return next;
}

/** The people still chosen after an answer: those whose write failed, for another try. */
export function failedOnly(chosen: Chosen, results: readonly AdminBulkItem[]): Chosen {
  const failed = new Set(results.filter((item) => item.outcome === 'failed').map((item) => item.user.id));
  return new Map([...chosen].filter(([id]) => failed.has(id)));
}

/** The languages the chosen people read (as the API decides each one's), with how many read each, in the product's order. */
export function bulkLanguages(people: readonly Pick<AdminUserSummary, 'locale'>[]): { language: Locale; count: number }[] {
  const counts = new Map<Locale, number>();
  for (const person of people) {
    const language = personLocale(person.locale);
    counts.set(language, (counts.get(language) ?? 0) + 1);
  }
  return locales.filter((language) => counts.has(language)).map((language) => ({ language, count: counts.get(language)! }));
}

export interface BulkForm {
  reason: ModerationReason | '';
  /** The message in each language, as shown (the reason's text until the admin edits it). */
  messages: Partial<Record<Locale, string>>;
  until: UntilChoice;
  date: string;
  note: string;
}

export type BulkField = 'reason' | 'until' | 'date' | `message.${Locale}`;
export type BulkProblems = Partial<Record<BulkField, MessageKey>>;

/** What is wrong with the form for this kind, field by field; a message is needed in each language the people read. `now`: the time it is checked at. */
export function bulkProblems(kind: AdminBulkKind, form: BulkForm, languages: readonly Locale[], now: number = Date.now()): BulkProblems {
  const problems: BulkProblems = {};
  if (kind === 'revoke-sessions') return problems;
  if (form.reason === '') problems.reason = 'form.required';
  if (kind !== 'shadowban') for (const language of languages) if (!(form.messages[language] ?? '').trim()) problems[`message.${language}`] = 'form.required';
  if (kind !== 'warn') {
    const end = endOf(form.until, form.date, now);
    if (end.error) problems[endField(form)] = end.error;
  }
  return problems;
}

/**
 * The body the route takes for this kind: the request id, the people in
 * the order chosen and the count typed; a penalty's reason, its message per
 * language (not a shadowban's) and its end (not a warning's); the note.
 * `now`: the time a preset's end counts from (the moment of the send).
 */
export function bulkBody(
  kind: AdminBulkKind,
  form: BulkForm,
  input: { requestId: string; people: readonly Pick<AdminUserSummary, 'id'>[]; languages: readonly Locale[]; confirm: number; now?: number },
): Record<string, unknown> {
  const body: Record<string, unknown> = { requestId: input.requestId, users: input.people.map((person) => person.id), confirm: input.confirm };
  if (kind !== 'revoke-sessions') {
    body.reason = form.reason;
    if (kind !== 'shadowban') body.reasonTexts = Object.fromEntries(input.languages.map((language) => [language, (form.messages[language] ?? '').trim()]));
    if (kind !== 'warn') {
      const { endsAt } = endOf(form.until, form.date, input.now ?? Date.now());
      if (endsAt) body.endsAt = endsAt;
    }
  }
  const note = form.note.trim();
  if (note) body.note = note;
  return body;
}

/** The number typed to confirm (Persian or Arabic digits too, and as the panel groups them: «۱٬۵۰۰»), or null for anything else. */
export function typedCount(text: string): number | null {
  const digits = asciiDigits(text.trim()).replace(/(?<=\d)[٬,.\s](?=\d{3}(?!\d))/g, '');
  return /^[0-9]{1,6}$/.test(digits) ? Number(digits) : null;
}

export function outcomeCounts(results: readonly AdminBulkItem[]): Record<AdminBulkOutcome, number> {
  const counts: Record<AdminBulkOutcome, number> = { done: 0, already: 0, missing: 0, failed: 0 };
  for (const item of results) counts[item.outcome] += 1;
  return counts;
}
