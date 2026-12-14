import {
  HELP_LIMITS,
  HELP_LINE_REFUSED,
  HELP_TEXT_REFUSED,
  helpArticleStatus,
  helpIdFits,
  helpTextNamesStore,
  helpTopicOrder,
  type AdminHelpArticle,
  type AdminHelpList,
  type AdminHelpSummary,
  type AppStore,
  type FieldIssue,
  type HelpArticleStatus,
  type HelpTexts,
  type HelpTopic,
  type Locale,
  type SideEffects,
} from '@app/shared';
import { useQuery } from '@tanstack/react-query';
import type { MessageKey } from '@/i18n/messages';
import { apiRequest } from './api';
import { queryClient } from './queries';

/**
 * The help page's articles (`/v1/admin/help*`): the reads and writes, what
 * the editor's form holds (a question and an answer per language, side by
 * side), the body a save sends (only what changed, with the revision read),
 * the checks the API makes again, and where each refusal lands in the form.
 */

export type HelpTopicFilter = 'all' | HelpTopic;
export type HelpStatusFilter = 'all' | HelpArticleStatus;
export const helpTopicFilters: readonly HelpTopicFilter[] = ['all', ...helpTopicOrder];
export const helpStatusFilters: readonly HelpStatusFilter[] = ['all', ...helpArticleStatus.names];
/** The builds that show an article: both, or one store's. */
export type HelpStore = 'both' | AppStore;
export const helpStores: readonly HelpStore[] = ['both', 'play', 'bazaar'];
/** The languages of the texts, in the order the editor shows them. */
export const helpLocales: readonly Locale[] = ['fa', 'en', 'tr'];

export const helpTopicWord: Readonly<Record<HelpTopic, MessageKey>> = {
  account: 'help.topic.account',
  profile: 'help.topic.profile',
  matching: 'help.topic.matching',
  chat_calls: 'help.topic.chat_calls',
  safety: 'help.topic.safety',
  subscriptions: 'help.topic.subscriptions',
  privacy: 'help.topic.privacy',
  sign_in: 'help.topic.sign_in',
};

export const helpKeys = {
  list: (topic: HelpTopicFilter, status: HelpStatusFilter) => ['help', topic, status] as const,
  one: (id: string) => ['help-article', id] as const,
};

export function isHelpTopicFilter(value: string | null): value is HelpTopicFilter {
  return value !== null && (helpTopicFilters as readonly string[]).includes(value);
}

/** A new article's topic from the list's filter (`?topic=`): that topic, else the first. */
export function helpTopicOfQuery(value: string | null): HelpTopic {
  return isHelpTopicFilter(value) && value !== 'all' ? value : helpTopicOrder[0]!;
}

export function isHelpStatusFilter(value: string | null): value is HelpStatusFilter {
  return value !== null && (helpStatusFilters as readonly string[]).includes(value);
}

export const helpIdValid = (id: string): boolean => helpIdFits(id);

// ─── Reads ──────────────────────────────────────────────────────────────────

/** Every article of a topic and status (all: every one), by topic then position. */
export function useHelpArticles(topic: HelpTopicFilter, status: HelpStatusFilter) {
  return useQuery({
    queryKey: helpKeys.list(topic, status),
    queryFn: ({ signal }) => {
      const query = new URLSearchParams();
      if (topic !== 'all') query.set('topic', topic);
      if (status !== 'all') query.set('status', status);
      const search = query.toString();
      return apiRequest<AdminHelpList>(`/v1/admin/help${search ? `?${search}` : ''}`, { signal });
    },
  });
}

export function useHelpArticle(id: string, enabled = true) {
  return useQuery({
    queryKey: helpKeys.one(id),
    enabled: enabled && helpIdValid(id),
    queryFn: ({ signal }) => apiRequest<{ article: AdminHelpArticle }>(`/v1/admin/help/${id}`, { signal }).then((answer) => answer.article),
  });
}

// ─── Writes ─────────────────────────────────────────────────────────────────

export interface HelpResult {
  article: AdminHelpArticle;
  sideEffects?: SideEffects;
}

export function createHelpArticle(body: Record<string, unknown>): Promise<HelpResult> {
  return apiRequest<HelpResult>('/v1/admin/help', { method: 'POST', body });
}

export function updateHelpArticle(id: string, body: Record<string, unknown>): Promise<HelpResult> {
  return apiRequest<HelpResult>(`/v1/admin/help/${id}`, { method: 'PATCH', body });
}

export function publishHelpArticle(id: string, baseRev: number): Promise<HelpResult> {
  return apiRequest<HelpResult>(`/v1/admin/help/${id}/publish`, { method: 'POST', body: { baseRev } });
}

export function unpublishHelpArticle(id: string, baseRev: number): Promise<HelpResult> {
  return apiRequest<HelpResult>(`/v1/admin/help/${id}/unpublish`, { method: 'POST', body: { baseRev } });
}

export function deleteHelpArticle(id: string): Promise<void> {
  return apiRequest<void>(`/v1/admin/help/${id}`, { method: 'DELETE' });
}

export function orderHelpTopic(topic: HelpTopic, ids: readonly string[]): Promise<{ items: AdminHelpSummary[]; sideEffects: SideEffects }> {
  return apiRequest<{ items: AdminHelpSummary[]; sideEffects: SideEffects }>('/v1/admin/help/order', { method: 'POST', body: { topic, ids } });
}

/** An article as a write answered it: into its page's cache, and the lists read again. */
export function storeHelpArticle(article: AdminHelpArticle): void {
  queryClient.setQueryData(helpKeys.one(article.id), article);
  void queryClient.invalidateQueries({ queryKey: ['help'] });
}

/** A deleted draft: out of the cache, and the lists read again. */
export function forgetHelpArticle(id: string): void {
  queryClient.removeQueries({ queryKey: helpKeys.one(id), exact: true });
  void queryClient.invalidateQueries({ queryKey: ['help'] });
}

/** The lists and the articles read again (a reorder moved positions). */
export function reloadHelp(): Promise<void> {
  return queryClient.invalidateQueries({ predicate: (query) => query.queryKey[0] === 'help' || query.queryKey[0] === 'help-article' });
}

/** An article's question in the panel's language, else the first written one. */
export function helpQuestion(questions: Partial<Record<Locale, string>>, locale: Locale): string | null {
  for (const code of [locale, ...helpLocales]) {
    const value = questions[code];
    if (value) return value;
  }
  return null;
}

// ─── The editor's form ──────────────────────────────────────────────────────

export interface HelpTextForm {
  question: string;
  answer: string;
}

export interface HelpForm {
  topic: HelpTopic;
  store: HelpStore;
  texts: Record<Locale, HelpTextForm>;
}

const emptyTexts = (): Record<Locale, HelpTextForm> => ({
  fa: { question: '', answer: '' },
  en: { question: '', answer: '' },
  tr: { question: '', answer: '' },
});

export function newHelpForm(topic: HelpTopic = 'account'): HelpForm {
  return { topic, store: 'both', texts: emptyTexts() };
}

export function helpFormOf(article: AdminHelpArticle): HelpForm {
  const texts = emptyTexts();
  for (const code of helpLocales) {
    const text = article.texts[code];
    if (text) texts[code] = { question: text.question, answer: text.answer };
  }
  return { topic: article.topic, store: article.store ?? 'both', texts };
}

/** Where a problem shows: the texts as a whole, a language, or one of its parts. */
export type HelpField = 'texts' | `texts.${Locale}` | `texts.${Locale}.${'question' | 'answer'}`;

export interface HelpProblem {
  key: MessageKey;
  values?: Readonly<Record<string, number>>;
}
export type HelpProblems = Partial<Record<HelpField, HelpProblem>>;

export interface HelpWire {
  topic: HelpTopic;
  store: AppStore | null;
  texts: HelpTexts;
}

const PAIR: HelpProblem = { key: 'help.error.pair' };
const STORE_NAMED: HelpProblem = { key: 'help.error.storeNamed' };
const REQUIRED: HelpProblem = { key: 'help.error.required' };

/**
 * What a save sends, or the problems that stop it: a language written whole
 * or not at all, the lengths, one line for a question, no control or
 * invisible format characters, and no store named (but in a subscriptions
 * article made for that one store). `live` adds a published article's rule:
 * a language written.
 */
export function helpWire(form: HelpForm, live = false): { wire: HelpWire } | { problems: HelpProblems } {
  const problems: HelpProblems = {};
  const store = form.store === 'both' ? null : form.store;
  const texts: HelpTexts = {};
  for (const code of helpLocales) {
    const question = form.texts[code].question.trim();
    const answer = form.texts[code].answer.trim();
    if (question === '' && answer === '') continue;
    if (question === '' || answer === '') problems[`texts.${code}`] = PAIR;
    if (question.length > HELP_LIMITS.questionMax) problems[`texts.${code}.question`] = { key: 'help.error.tooLong', values: { max: HELP_LIMITS.questionMax } };
    else if (HELP_LINE_REFUSED.test(question)) problems[`texts.${code}.question`] = { key: 'help.error.characters' };
    else if (question !== '' && helpTextNamesStore(question, form.topic, store)) problems[`texts.${code}.question`] = STORE_NAMED;
    if (answer.length > HELP_LIMITS.answerMax) problems[`texts.${code}.answer`] = { key: 'help.error.tooLong', values: { max: HELP_LIMITS.answerMax } };
    else if (HELP_TEXT_REFUSED.test(answer)) problems[`texts.${code}.answer`] = { key: 'help.error.characters' };
    else if (answer !== '' && helpTextNamesStore(answer, form.topic, store)) problems[`texts.${code}.answer`] = STORE_NAMED;
    texts[code] = { question, answer };
  }
  if (live && Object.keys(texts).length === 0) problems.texts = REQUIRED;
  if (Object.keys(problems).length > 0) return { problems };
  return { wire: { topic: form.topic, store, texts } };
}

/** The stored article in the wire's shape. */
export function helpWireOf(article: AdminHelpArticle): HelpWire {
  return { topic: article.topic, store: article.store, texts: article.texts };
}

/** A value compared as the API stores it (keys in one order). */
function same(a: unknown, b: unknown): boolean {
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, norm((v as Record<string, unknown>)[k])]));
    return v;
  };
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

/** A PATCH body of the fields that changed (and the revision read); null when nothing did. */
export function helpPatchBody(wire: HelpWire, article: AdminHelpArticle): Record<string, unknown> | null {
  const stored = helpWireOf(article);
  const body: Record<string, unknown> = {};
  for (const key of Object.keys(wire) as (keyof HelpWire)[]) if (!same(wire[key], stored[key])) body[key] = wire[key];
  return Object.keys(body).length === 0 ? null : { baseRev: article.rev, ...body };
}

/** Whether the form says what the stored article says. */
export function helpFormSaved(form: HelpForm, article: AdminHelpArticle | null): boolean {
  if (!article) return false;
  const checked = helpWire(form);
  return 'wire' in checked && helpPatchBody(checked.wire, article) === null;
}

const PROBLEM_OF_CODE: Readonly<Record<string, HelpProblem>> = {
  text_required: REQUIRED,
  text_pair: PAIR,
  store_named: STORE_NAMED,
};

/** The field a refusal's pointer names (`/texts/fa/question`, `/texts/en`, `/texts`); null for none here. */
export function helpFieldOf(pointer: string): HelpField | null {
  const [top, sub, part] = pointer.split('/').slice(1);
  if (top !== 'texts') return null;
  const code = helpLocales.find((c) => c === sub);
  if (!code) return 'texts';
  return part === 'question' || part === 'answer' ? `texts.${code}.${part}` : `texts.${code}`;
}

/** A refusal's field issues at their fields, and whether any had no field here (said in the page's notice). */
export function helpServerProblems(issues: readonly FieldIssue[]): { problems: HelpProblems; unplaced: boolean } {
  const problems: HelpProblems = {};
  let unplaced = issues.length === 0;
  for (const issue of issues) {
    const field = helpFieldOf(issue.pointer);
    const problem = PROBLEM_OF_CODE[issue.code] ?? (field ? { key: 'help.error.characters' } : undefined);
    if (field && problem) problems[field] ??= problem;
    else unplaced = true;
  }
  return { problems, unplaced };
}
