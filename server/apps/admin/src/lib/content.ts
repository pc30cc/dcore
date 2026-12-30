import {
  appStores,
  checkOverride,
  FIELD_KEY_PATTERN,
  FIELD_LABEL_MAX,
  FIELD_MAX_CHOICES,
  FIELD_NUMBER_LIMIT,
  FIELD_OPTION_MAX,
  FIELD_OPTIONS_MAX,
  PROMPT_TEXT_MAX,
  isLocale,
  storesNamed,
  textDirection,
  type AdminAppText,
  type AdminField,
  type AdminFieldImpact,
  type AdminPrompt,
  type AdminPromptImpact,
  type AdminStarterResult,
  type AppStore,
  type AppTextGroup,
  type AuditEntry,
  type FieldType,
  type Locale,
  type LocalizedTexts,
  type SideEffects,
  type TextIssueCode,
} from '@app/shared';
import { useInfiniteQuery, useQuery, type InfiniteData } from '@tanstack/react-query';
import { localeNames } from '@/i18n/localeNames';
import type { MessageKey } from '@/i18n/messages';
import { apiRequest } from './api';
import { inDigitsOf } from './appConfigForm';
import type { Translate } from '@/i18n/translate';
import { asciiDigits, formatNumber } from './format';
import { inIran, onlyCountry } from './market';
import { fieldMessage } from './problemText';
import { queryClient, type Page } from './queries';
import { can, sessionState } from './session';

/**
 * The content area's reads and writes (`/v1/admin/fields*`, `/prompts*`,
 * `/i18n*`) and its forms' rules: the server's own rules
 * (`admin/fieldRules.ts`, shared `checkOverride`) mirrored, so a form marks
 * a problem at its input before anything is sent. A write's answer goes
 * into the cache as it is (no read right after it, which could reach a
 * process that has not reloaded yet).
 */

export const contentKeys = {
  fields: ['content', 'fields'] as const,
  prompts: ['content', 'prompts'] as const,
  impact: (id: number) => ['content', 'impact', id] as const,
  promptImpact: (id: number) => ['content', 'prompt-impact', id] as const,
  textsOf: (locale: Locale) => ['content', 'texts', locale] as const,
  texts: (filter: TextFilter) => ['content', 'texts', filter.locale, filter.q, filter.group, filter.changed] as const,
  history: (locale: Locale, key: string) => ['content', 'history', locale, key] as const,
};

/** The languages a catalogue text or an override is written in, in the order the forms show them. */
export const contentLocales: readonly Locale[] = ['fa', 'en', 'tr'];

export const dirOf = (locale: Locale): 'rtl' | 'ltr' => textDirection(locale);

// ─── Reads ──────────────────────────────────────────────────────────────────

export interface FieldList {
  items: AdminField[];
}

export interface PromptList {
  items: AdminPrompt[];
}

/** The field catalogue, in its order (at most 200, one statement). */
export function useFields() {
  return useQuery({
    queryKey: contentKeys.fields,
    queryFn: ({ signal }) => apiRequest<FieldList>('/v1/admin/fields', { signal }),
  });
}

/** The prompt catalogue, in its order (at most 500, one statement). */
export function usePrompts() {
  return useQuery({
    queryKey: contentKeys.prompts,
    queryFn: ({ signal }) => apiRequest<PromptList>('/v1/admin/prompts', { signal }),
  });
}

/** What a change to a field costs (counts only), read when a confirm opens; never kept. */
export function useFieldImpact(id: number | null) {
  return useQuery({
    queryKey: contentKeys.impact(id ?? 0),
    enabled: id !== null,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    queryFn: ({ signal }) => apiRequest<AdminFieldImpact>(`/v1/admin/fields/${id}/impact`, { signal }),
  });
}

/** What turning a prompt off costs (the people in decks), read when its confirm opens; never kept. */
export function usePromptImpact(id: number | null) {
  return useQuery({
    queryKey: contentKeys.promptImpact(id ?? 0),
    enabled: id !== null,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    queryFn: ({ signal }) => apiRequest<AdminPromptImpact>(`/v1/admin/prompts/${id}/impact`, { signal }),
  });
}

/**
 * A catalogue entry's name in the panel's language, else as the app falls
 * back (English, then Persian, then Turkish), so a Turkish panel shows what
 * Turkish users read; `fallback` when none is written.
 */
export function contentName(texts: Partial<Record<Locale, string | undefined>> | undefined, locale: Locale, fallback: string): string {
  for (const code of [locale, 'en', 'fa', 'tr'] as const) {
    const value = texts?.[code];
    if (value) return value;
  }
  return fallback;
}

export interface TextFilter {
  locale: Locale;
  q: string;
  group: AppTextGroup | '';
  changed: boolean;
}

export const TEXT_PAGE = 50;
export const HISTORY_PAGE = 20;

/** The query of a list page of texts (the cursor added by the page that follows). */
export function textListQuery(filter: TextFilter): URLSearchParams {
  const params = new URLSearchParams({ locale: filter.locale, limit: String(TEXT_PAGE) });
  if (filter.q) params.set('q', filter.q);
  if (filter.group) params.set('group', filter.group);
  if (filter.changed) params.set('changed', 'true');
  return params;
}

/** The app's and the server's texts in one language with their overrides, in catalogue order, 50 a page. */
export function useAppTexts(filter: TextFilter) {
  return useInfiniteQuery({
    queryKey: contentKeys.texts(filter),
    initialPageParam: null as string | null,
    getNextPageParam: (last: Page<AdminAppText>) => last.nextCursor,
    queryFn: ({ pageParam, signal }) => {
      const params = textListQuery(filter);
      if (pageParam) params.set('cursor', pageParam);
      return apiRequest<Page<AdminAppText>>(`/v1/admin/i18n?${params.toString()}`, { signal });
    },
  });
}

export interface TextChange {
  id: string;
  at: string;
  admin: { id: string; displayName: string } | null;
  action: 'app_text.set' | 'app_text.reset';
  before: string | null;
  after: string | null;
}

const textPath = (locale: Locale, key: string) => `/v1/admin/i18n/${locale}/${encodeURIComponent(key)}`;

/** One override key's changes, newest first (from the audit log), 20 a page; read once the history is opened. */
export function useTextHistory(locale: Locale, key: string, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: contentKeys.history(locale, key),
    enabled,
    staleTime: 0,
    initialPageParam: null as string | null,
    getNextPageParam: (last: Page<TextChange>) => last.nextCursor,
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ limit: String(HISTORY_PAGE) });
      if (pageParam) params.set('cursor', pageParam);
      return apiRequest<Page<TextChange>>(`${textPath(locale, key)}/history?${params.toString()}`, { signal });
    },
  });
}

// ─── Cache writers ──────────────────────────────────────────────────────────

/** A field as a write answered it, in the list (added last when new). */
export function storeField(field: AdminField): void {
  queryClient.setQueryData<FieldList>(contentKeys.fields, (list) => {
    if (!list) return list;
    const known = list.items.some((item) => item.id === field.id);
    return { items: known ? list.items.map((item) => (item.id === field.id ? field : item)) : [...list.items, field] };
  });
}

export function storePrompt(prompt: AdminPrompt): void {
  queryClient.setQueryData<PromptList>(contentKeys.prompts, (list) => {
    if (!list) return list;
    const known = list.items.some((item) => item.id === prompt.id);
    return { items: known ? list.items.map((item) => (item.id === prompt.id ? prompt : item)) : [...list.items, prompt] };
  });
}

/** A text as a write left it, in every loaded list of its language (the lists read again when next shown); its history reads again. */
export function storeText(locale: Locale, text: AdminAppText): void {
  queryClient.setQueriesData<InfiniteData<Page<AdminAppText>>>({ queryKey: contentKeys.textsOf(locale) }, (data) =>
    data ? { ...data, pages: data.pages.map((page) => ({ ...page, items: page.items.map((item) => (item.key === text.key ? text : item)) })) } : data,
  );
  void queryClient.invalidateQueries({ queryKey: contentKeys.textsOf(locale), refetchType: 'none' });
  void queryClient.invalidateQueries({ queryKey: ['content', 'history', locale] });
}

/** Reads a catalogue again (after another admin's save made this one's stale). */
export async function reloadCatalogue(key: typeof contentKeys.fields | typeof contentKeys.prompts): Promise<void> {
  await queryClient.refetchQueries({ queryKey: key, exact: true });
}

// ─── Writes ─────────────────────────────────────────────────────────────────

export interface FieldResult {
  field: AdminField;
  sideEffects: SideEffects;
}

export interface PromptResult {
  prompt: AdminPrompt;
  sideEffects: SideEffects;
}

export interface TextResult {
  text: AdminAppText;
  sideEffects: SideEffects;
}

export const createField = (body: Record<string, unknown>) => apiRequest<FieldResult>('/v1/admin/fields', { method: 'POST', body });
export const updateField = (id: number, body: Record<string, unknown>) => apiRequest<FieldResult>(`/v1/admin/fields/${id}`, { method: 'PATCH', body });
export const saveFieldOrder = (ids: readonly number[]) => apiRequest<FieldList & { sideEffects: SideEffects }>('/v1/admin/fields/order', { method: 'PUT', body: { ids } });
export const rebuildFilters = () => apiRequest<{ sideEffects: SideEffects }>('/v1/admin/fields/resync', { method: 'POST' });
/** Adds the starter fields and prompts that are missing; what was added goes into the loaded lists. */
export async function loadStarter(): Promise<AdminStarterResult> {
  const result = await apiRequest<AdminStarterResult>('/v1/admin/fields/starter', { method: 'POST' });
  for (const field of result.fields) storeField(field);
  for (const prompt of result.prompts) storePrompt(prompt);
  return result;
}

export const createPrompt = (body: Record<string, unknown>) => apiRequest<PromptResult>('/v1/admin/prompts', { method: 'POST', body });
export const updatePrompt = (id: number, body: Record<string, unknown>) => apiRequest<PromptResult>(`/v1/admin/prompts/${id}`, { method: 'PATCH', body });
export const savePromptOrder = (ids: readonly number[]) => apiRequest<PromptList & { sideEffects: SideEffects }>('/v1/admin/prompts/order', { method: 'PUT', body: { ids } });

export const setText = (locale: Locale, key: string, value: string) => apiRequest<TextResult>(textPath(locale, key), { method: 'PUT', body: { value } });
export const resetText = (locale: Locale, key: string) => apiRequest<void>(textPath(locale, key), { method: 'DELETE' });

// ─── Texts per language ─────────────────────────────────────────────────────

export type TextsForm = Record<'fa' | 'en' | 'tr', string>;

export const emptyTexts: TextsForm = { fa: '', en: '', tr: '' };

export function textsFormOf(texts: LocalizedTexts | undefined): TextsForm {
  return { fa: texts?.fa ?? '', en: texts?.en ?? '', tr: texts?.tr ?? '' };
}

/** The texts to send: trimmed, the empty ones left out. */
export function textsOf(form: TextsForm): LocalizedTexts {
  const out: LocalizedTexts = {};
  for (const locale of contentLocales) {
    const value = form[locale].trim();
    if (value) out[locale] = value;
  }
  return out;
}

export const sameTexts = (a: LocalizedTexts, b: LocalizedTexts) => contentLocales.every((locale) => (a[locale] ?? '') === (b[locale] ?? ''));

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** Characters as people count them (the server's limit counts code points too). */
export const lengthOf = (value: string) => [...value.trim()].length;

/** A Persian or an English text is needed (the fallbacks every reader uses); none may hold control characters or run long. */
export function textsProblem(form: TextsForm, max: number): MessageKey | null {
  if (!form.fa.trim() && !form.en.trim()) return 'content.error.faOrEn';
  if (contentLocales.some((locale) => CONTROL.test(form[locale]))) return 'form.controlChars';
  if (contentLocales.some((locale) => lengthOf(form[locale]) > max)) return 'content.error.long';
  return null;
}

// ─── Fields ─────────────────────────────────────────────────────────────────

/** The kinds in the order the creation form offers them: a province or a city where the app is for Iran, a country where it is for several. */
export const fieldKinds: readonly FieldType[] = [
  'single',
  'multi',
  'number',
  'text',
  ...(inIran ? (['place'] as const) : []),
  ...(onlyCountry === null ? (['country'] as const) : []),
];
export const isChoice = (kind: FieldType) => kind === 'single' || kind === 'multi';
/** A country, a province or a city: chosen from the app's own list, in the profile's editor only. */
export const isPlace = (kind: FieldType) => kind === 'country' || kind === 'place';
export const DEFAULT_MAX_CHOICES = 3;

export interface OptionForm {
  /** The saved option's id; null for one added in this form. */
  id: number | null;
  /** A stable key for the list (new options have no id yet). */
  key: string;
  labels: TextsForm;
  active: boolean;
}

export interface FieldForm {
  key: string;
  kind: FieldType;
  labels: TextsForm;
  options: OptionForm[];
  maxChoices: string;
  min: string;
  max: string;
  unit: 'cm' | '';
  heightFilter: boolean;
  required: boolean;
  public: boolean;
  filterable: boolean;
  premiumFilter: boolean;
  sensitive: boolean;
  active: boolean;
}

let optionSerial = 0;
export function newOption(): OptionForm {
  optionSerial += 1;
  return { id: null, key: `new-${optionSerial}`, labels: { ...emptyTexts }, active: true };
}

/** A field's form; `plain` writes its numbers (in the panel's digits). */
export function fieldFormOf(field: AdminField | null, plain: (n: number) => string = String): FieldForm {
  if (!field) {
    return {
      key: '',
      kind: 'single',
      labels: { ...emptyTexts },
      options: [newOption()],
      maxChoices: plain(DEFAULT_MAX_CHOICES),
      min: '',
      max: '',
      unit: '',
      heightFilter: false,
      required: false,
      public: true,
      filterable: false,
      premiumFilter: false,
      sensitive: false,
      active: true,
    };
  }
  return {
    key: field.key,
    kind: field.kind,
    labels: textsFormOf(field.labels),
    options: field.options.map((option) => ({ id: option.id, key: `saved-${option.id}`, labels: textsFormOf(option.labels), active: option.active })),
    maxChoices: plain(field.maxChoices ?? DEFAULT_MAX_CHOICES),
    min: field.min === null ? '' : plain(field.min),
    max: field.max === null ? '' : plain(field.max),
    unit: field.unit ?? '',
    heightFilter: field.heightFilter,
    required: field.required,
    public: field.public,
    filterable: field.filterable,
    premiumFilter: field.premiumFilter,
    sensitive: field.sensitive,
    active: field.active,
  };
}

/** The form with its numbers in `locale`'s digits (what was typed stays, only its digits change). */
export function fieldFormInDigitsOf(form: FieldForm, locale: Locale): FieldForm {
  return { ...form, maxChoices: inDigitsOf(form.maxChoices, locale), min: inDigitsOf(form.min, locale), max: inDigitsOf(form.max, locale) };
}

/** Whether a field of this kind (and height choice) can be a filter in Discover. */
export const canFilter = (form: Pick<FieldForm, 'kind' | 'heightFilter'>) => isChoice(form.kind) || (form.kind === 'number' && form.heightFilter);

/**
 * A form with the rules that tie its switches together applied, as the
 * server applies them: a short text is private; a private field has no
 * filter; a paid filter is a filter; a sensitive field and one chosen from
 * a long list ({@link isPlace}) are not asked at sign-up; a number filters
 * only as the height filter.
 */
export function settleField(form: FieldForm): FieldForm {
  const next = { ...form };
  if (next.kind === 'text') next.public = false;
  if (next.kind !== 'number') {
    next.heightFilter = false;
    next.unit = '';
  }
  if (!next.public || !canFilter(next)) next.filterable = false;
  if (!next.filterable) next.premiumFilter = false;
  if (next.sensitive || isPlace(next.kind)) next.required = false;
  return next;
}

/** The parts of the field form a problem is shown at. */
export type FieldPart = 'key' | 'labels' | 'options' | 'maxChoices' | 'range' | 'height' | 'required' | 'public' | 'filterable' | 'premium' | 'sensitive' | 'form';

export interface FieldIssue {
  key: MessageKey;
  values?: Readonly<Record<string, number>>;
}

export type FieldProblems = Partial<Record<FieldPart, FieldIssue>>;

/** A whole number typed in any digits (a typed minus sign included); null when it is not one. */
export function wholeNumber(text: string): number | null {
  const value = asciiDigits(text.trim())
    .replace(/[\u200e\u200f\u061c\u2066-\u2069]/g, '')
    .replace(/^[−–]/, '-');
  if (!/^-?[0-9]{1,7}$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

/** The problems the server would refuse the form for, at their inputs (empty when it may be sent). */
export function fieldProblems(form: FieldForm, creating: boolean): FieldProblems {
  const problems: FieldProblems = {};
  if (creating && !FIELD_KEY_PATTERN.test(form.key)) problems.key = { key: 'content.fields.error.key' };
  const labels = textsProblem(form.labels, FIELD_LABEL_MAX);
  if (labels) problems.labels = { key: labels };
  if (isChoice(form.kind)) {
    const named = form.options.every((option) => textsProblem(option.labels, FIELD_OPTION_MAX) === null);
    if (form.options.length === 0 || (form.active && !form.options.some((option) => option.active))) problems.options = { key: 'content.problem.optionsRequired' };
    else if (!named) problems.options = { key: 'content.fields.error.optionName' };
    else if (form.options.length > FIELD_OPTIONS_MAX) problems.options = { key: 'content.problem.optionsFull' };
  }
  if (form.kind === 'multi') {
    const most = wholeNumber(form.maxChoices);
    if (most === null || most < 1 || most > FIELD_MAX_CHOICES) problems.maxChoices = { key: 'content.fields.error.maxChoices', values: { min: 1, max: FIELD_MAX_CHOICES } };
  }
  if (form.kind === 'number') {
    const min = wholeNumber(form.min);
    const max = wholeNumber(form.max);
    if (min === null || max === null || Math.abs(min) > FIELD_NUMBER_LIMIT || Math.abs(max) > FIELD_NUMBER_LIMIT) problems.range = { key: 'content.fields.error.number' };
    else if (min >= max) problems.range = { key: 'content.problem.rangeInvalid' };
  }
  // The height filter's number is copied to the deck's table: it is never a sensitive field.
  if (form.kind === 'number' && form.heightFilter && form.sensitive) problems.height = { key: 'content.problem.heightSensitive' };
  return problems;
}

function optionsBody(form: FieldForm, withIds: boolean) {
  return form.options.map((option) => ({
    ...(withIds && option.id !== null ? { id: option.id } : {}),
    labels: textsOf(option.labels),
    active: option.active,
  }));
}

/** The body of a new field: every property that applies to its kind. */
export function fieldCreateBody(form: FieldForm): Record<string, unknown> {
  const body: Record<string, unknown> = {
    key: form.key,
    kind: form.kind,
    labels: textsOf(form.labels),
    required: form.required,
    public: form.public,
    filterable: form.filterable,
    premiumFilter: form.premiumFilter,
    sensitive: form.sensitive,
    active: form.active,
  };
  if (isChoice(form.kind)) body['options'] = optionsBody(form, false);
  if (form.kind === 'multi') body['maxChoices'] = wholeNumber(form.maxChoices);
  if (form.kind === 'number') {
    body['min'] = wholeNumber(form.min);
    body['max'] = wholeNumber(form.max);
    body['unit'] = form.unit || null;
    body['heightFilter'] = form.heightFilter;
  }
  return body;
}

/** The body of an edit: what moved, on the revision the form was opened on; null when nothing moved. */
export function fieldUpdateBody(form: FieldForm, field: AdminField): Record<string, unknown> | null {
  const body: Record<string, unknown> = {};
  const labels = textsOf(form.labels);
  if (!sameTexts(labels, field.labels)) body['labels'] = labels;
  if (isChoice(field.kind)) {
    const options = optionsBody(form, true);
    const same =
      options.length === field.options.length &&
      options.every((option, index) => {
        const was = field.options[index]!;
        return 'id' in option && option.id === was.id && option.active === was.active && sameTexts(option.labels, was.labels);
      });
    if (!same) body['options'] = options;
  }
  if (field.kind === 'multi') {
    const most = wholeNumber(form.maxChoices);
    if (most !== field.maxChoices) body['maxChoices'] = most;
  }
  if (field.kind === 'number') {
    const min = wholeNumber(form.min);
    const max = wholeNumber(form.max);
    if (min !== field.min) body['min'] = min;
    if (max !== field.max) body['max'] = max;
    if ((form.unit || null) !== field.unit) body['unit'] = form.unit || null;
    if (form.heightFilter !== field.heightFilter) body['heightFilter'] = form.heightFilter;
  }
  for (const flag of ['required', 'public', 'filterable', 'premiumFilter', 'active'] as const) {
    if (form[flag] !== field[flag]) body[flag] = form[flag];
  }
  // Only ever turned on (the server refuses the way back).
  if (form.sensitive && !field.sensitive) body['sensitive'] = true;
  if (Object.keys(body).length === 0) return null;
  return { baseRev: field.rev, ...body };
}

/** Where the server's refusal of a field write belongs (by its pointer), and its words. */
export function fieldIssueOf(pointer: string, code: string): { part: FieldPart; issue: FieldIssue } {
  const root = pointer.split('/')[1] ?? '';
  const parts: Record<string, FieldPart> = {
    key: 'key',
    labels: 'labels',
    options: 'options',
    maxChoices: 'maxChoices',
    min: 'range',
    max: 'range',
    unit: 'range',
    heightFilter: 'height',
    required: 'required',
    public: 'public',
    filterable: 'filterable',
    premiumFilter: 'premium',
    sensitive: 'sensitive',
  };
  const message = fieldMessage(code, pointer);
  return { part: parts[root] ?? 'form', issue: message ?? { key: 'field.issue.invalid' } };
}

/** A number field's range in the panel's digits, with its unit ("120–230 cm"). */
export function rangeText(min: number, max: number, unit: 'cm' | null, locale: Locale): string {
  const format = new Intl.NumberFormat(locale, unit === 'cm' ? { style: 'unit', unit: 'centimeter', unitDisplay: 'short' } : { maximumFractionDigits: 0 });
  try {
    return format.formatRange(min, max);
  } catch {
    return `${format.format(min)}–${format.format(max)}`;
  }
}

/** A count in the panel's digits: "more than" when counting stopped at its cap, "about" when it is the planner's estimate. */
export function countText(count: AdminFieldImpact['listed'], t: Translate, locale: Locale): string {
  const shown = formatNumber(count.count, locale);
  if (count.capped) return t('content.moreThan', { count: shown });
  return count.estimate ? t('content.about', { count: shown }) : shown;
}

/** Whether a field shows on cards or filters Discover (its off and private confirms then name what is re-checked). */
export function fieldReachesDecks(field: Pick<AdminField, 'public' | 'filterable' | 'heightFilter'>): boolean {
  return field.public || field.filterable || field.heightFilter;
}

// ─── Prompts ────────────────────────────────────────────────────────────────

export interface PromptForm {
  texts: TextsForm;
  active: boolean;
  /** How it is answered: chosen for a new prompt, fixed once created. */
  kind: AdminPrompt['kind'];
}

export function promptFormOf(prompt: AdminPrompt | null): PromptForm {
  return { texts: textsFormOf(prompt?.texts), active: prompt?.active ?? true, kind: prompt?.kind ?? 'text' };
}

export function promptProblem(form: PromptForm): MessageKey | null {
  return textsProblem(form.texts, PROMPT_TEXT_MAX);
}

export function promptCreateBody(form: PromptForm): Record<string, unknown> {
  return { texts: textsOf(form.texts), active: form.active, ...(form.kind === 'voice' ? { kind: 'voice' } : {}) };
}

export function promptUpdateBody(form: PromptForm, prompt: AdminPrompt): Record<string, unknown> | null {
  const body: Record<string, unknown> = {};
  const texts = textsOf(form.texts);
  if (!sameTexts(texts, prompt.texts)) body['texts'] = texts;
  if (form.active !== prompt.active) body['active'] = form.active;
  return Object.keys(body).length === 0 ? null : { baseRev: prompt.rev, ...body };
}

// ─── Order ──────────────────────────────────────────────────────────────────

/** `ids` with the entry at `index` moved one place (`by` -1 up, +1 down); unchanged at either end. */
export function moved<T>(ids: readonly T[], index: number, by: -1 | 1): T[] {
  const target = index + by;
  if (index < 0 || index >= ids.length || target < 0 || target >= ids.length) return [...ids];
  const next = [...ids];
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
}

// ─── App texts ──────────────────────────────────────────────────────────────

/** Which builds an override is for: every build that shows the text, or one store's build only. */
export type TextVariant = 'all' | AppStore;

/** The variants a text can be overridden in: a text of both builds also per build. A locked or unknown text has none to write. */
export function variantsOf(text: AdminAppText): TextVariant[] {
  if (text.source !== 'app' || text.flavor !== null || text.default === null || text.locked) return ['all'];
  return ['all', ...appStores];
}

/** Whether the panel may write an override of the text at all (a locked one keeps its wording; an unknown one can only be reset). */
export const writable = (text: AdminAppText) => !text.locked && text.default !== null;

/** The key an override of `variant` is stored under (`app.<name>`, `app.<store>.<name>`). */
export function variantKey(text: AdminAppText, variant: TextVariant): string {
  return variant === 'all' ? text.key : `app.${variant}.${text.key.slice('app.'.length)}`;
}

export function variantDefault(text: AdminAppText, variant: TextVariant): string | null {
  return variant === 'all' ? text.default : (text.storeDefaults[variant] ?? text.default);
}

export function variantOverride(text: AdminAppText, variant: TextVariant): AdminAppText['override'] {
  return variant === 'all' ? text.override : (text.storeOverrides[variant] ?? null);
}

/** The text a build shows (a store's own override first), for the list. */
export function textInUse(text: AdminAppText, store: AppStore | null = null): string | null {
  if (store) return text.storeOverrides[store]?.value ?? text.override?.value ?? text.storeDefaults[store] ?? text.default;
  return text.override?.value ?? text.default;
}

/** The texts each store's build shows where it has an override of its own (the list shows them under the shared text). */
export function storeValues(text: AdminAppText): { store: AppStore; value: string }[] {
  return appStores.flatMap((store) => {
    const value = text.storeOverrides[store]?.value;
    return value === undefined ? [] : [{ store, value }];
  });
}

/** The stores with an override of their own. */
export const storesChanged = (text: AdminAppText): AppStore[] => appStores.filter((store) => text.storeOverrides[store] !== undefined);

/** The latest change of the text's overrides (for the list's "Changed" column). */
export function lastChange(text: AdminAppText): NonNullable<AdminAppText['override']> | null {
  const all = [text.override, ...appStores.map((store) => text.storeOverrides[store] ?? null)].filter((o): o is NonNullable<typeof o> => o !== null);
  return all.reduce<NonNullable<AdminAppText['override']> | null>((latest, o) => (latest === null || o.updatedAt > latest.updatedAt ? o : latest), null);
}

/** The builds an override of `variant` reaches. */
export function reachesOf(text: AdminAppText, variant: TextVariant): AppStore[] {
  if (variant !== 'all') return [variant];
  return text.flavor ? [text.flavor] : [...appStores];
}

/** Whether an override keeps Android format specifiers (an app string) or `{name}` placeholders (a server text). */
export const textKindOf = (text: AdminAppText): 'android' | 'template' => (text.source === 'app' ? 'android' : 'template');

/**
 * The first rule an override breaks, as the server checks it
 * (`checkOverride`): the parts the English default keeps (`placeholders`)
 * stand in for it, so a specifier or a placeholder it lacks is refused
 * here too.
 */
export function textIssue(text: AdminAppText, variant: TextVariant, value: string): TextIssueCode | null {
  const check = checkOverride({
    defaultText: text.placeholders.join(' '),
    localeDefault: variantDefault(text, variant) ?? undefined,
    value,
    kind: textKindOf(text),
    max: text.max,
    reaches: reachesOf(text, variant),
    counted: text.count !== null,
  });
  return check.ok ? null : check.code;
}

/** The words of an override's problem (a server code or the panel's own check). */
export function textIssueKey(code: string): MessageKey {
  switch (code) {
    case 'empty':
      return 'content.texts.error.empty';
    case 'too_long':
      return 'content.error.long';
    default: {
      const message = fieldMessage(code);
      return message?.key ?? 'field.issue.invalid';
    }
  }
}

/** The one store's build an override that names a store may be written for instead (null when it names none, both, or another market). */
export function storeToWriteFor(text: AdminAppText, value: string): AppStore | null {
  if (!variantsOf(text).includes('bazaar')) return null;
  const named = [...storesNamed(value)];
  return named.length === 1 && (appStores as readonly string[]).includes(named[0]!) ? (named[0] as AppStore) : null;
}

/** A text's parts for the preview: plain text (the app's name filled in), and specifiers and placeholders as chips. */
export type PreviewPart = { kind: 'text'; text: string } | { kind: 'slot'; text: string };

/** `appName` null keeps `{appName}` as a chip (the list shows what the app fills, the preview the brand's name). */
export function previewParts(value: string, appName: string | null, kind: 'android' | 'template'): PreviewPart[] {
  const parts: PreviewPart[] = [];
  const pattern = kind === 'android' ? /\{appName\}|%%|%(?:[1-9][0-9]?\$)?[sd]/g : /\{appName\}|\{[a-zA-Z][a-zA-Z0-9_]*\}/g;
  let last = 0;
  const push = (text: string) => {
    if (!text) return;
    const previous = parts.at(-1);
    if (previous?.kind === 'text') previous.text += text;
    else parts.push({ kind: 'text', text });
  };
  for (const match of value.matchAll(pattern)) {
    push(value.slice(last, match.index));
    if (match[0] === '{appName}' && appName !== null) push(appName);
    else if (match[0] === '%%') push('%');
    else parts.push({ kind: 'slot', text: match[0] });
    last = match.index + match[0].length;
  }
  push(value.slice(last));
  return parts;
}

// ─── The audit log ──────────────────────────────────────────────────────────

/** The text an audit row of an override names (`detail.locale`, `detail.key`); null for any other row. */
export function auditedText(entry: Pick<AuditEntry, 'targetType' | 'detail'>): { locale: Locale; key: string } | null {
  if (entry.targetType !== 'i18n_string') return null;
  const locale = entry.detail?.['locale'];
  const key = entry.detail?.['key'];
  return typeof locale === 'string' && isLocale(locale) && typeof key === 'string' ? { locale, key } : null;
}

/** How the audit log names a text it links to: its key and its language's name (the row's target id is only a hash of them). */
export function auditedTextName(entry: Pick<AuditEntry, 'targetType' | 'detail'>): string | null {
  const text = auditedText(entry);
  return text && `${text.key} (${localeNames[text.locale]})`;
}

/** The content page an audit row's target is edited on, for the reader who may open it. */
export function contentAuditLink(entry: Pick<AuditEntry, 'targetType' | 'detail'>): string | null {
  if (!can(sessionState().me, 'content.read')) return null;
  if (entry.targetType === 'profile_field') return '/content/fields';
  if (entry.targetType === 'prompt') return '/content/prompts';
  const text = auditedText(entry);
  if (!text) return null;
  // The list finds a text by its key's resource name (a store's key is `app.<store>.<name>`).
  const name = text.key.replace(/^app\.(?:bazaar|play)\./, 'app.');
  return `/content/i18n?${new URLSearchParams({ locale: text.locale, q: name }).toString()}`;
}
