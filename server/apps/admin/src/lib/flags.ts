import { FLAG_KEY, flagKeyNamesStore, type AdminFlag, type AdminFlagList, type AdminFlagRules, type FieldIssue, type FlagRuleName, type Locale, type SideEffects } from '@app/shared';
import { useQuery } from '@tanstack/react-query';
import type { MessageKey } from '@/i18n/messages';
import type { Translate } from '@/i18n/translate';
import { apiRequest } from './api';
import { inDigitsOf, typedNumber } from './appConfigForm';
import { formatPlain } from './format';
import { onlyCountry } from './market';
import { queryClient } from './queries';

/**
 * Feature flags (`/v1/admin/flags`): the list with the server's catalogue
 * (flags the server itself reads, shown even before they exist), the
 * dialog's form and its checks, and the short words of a flag's rules.
 */

export const flagKeys = { list: ['flags'] as const };

export function useFlags(enabled = true) {
  return useQuery({
    queryKey: flagKeys.list,
    enabled,
    queryFn: ({ signal }) => apiRequest<AdminFlagList>('/v1/admin/flags', { signal }),
  });
}

export interface FlagResult {
  flag: AdminFlag;
  created: boolean;
  sideEffects?: SideEffects;
}

export function writeFlag(key: string, body: Record<string, unknown>): Promise<FlagResult> {
  return apiRequest<FlagResult>(`/v1/admin/flags/${encodeURIComponent(key)}`, { method: 'PUT', body });
}

export function deleteFlag(key: string, baseRev: number): Promise<void> {
  return apiRequest<void>(`/v1/admin/flags/${encodeURIComponent(key)}`, { method: 'DELETE', body: { baseRev } });
}

/** A flag as a write answered it, into the list (by key). */
export function storeFlag(flag: AdminFlag): void {
  queryClient.setQueryData<AdminFlagList>(flagKeys.list, (list) =>
    list ? { ...list, items: [...list.items.filter((item) => item.key !== flag.key), flag].sort((a, b) => a.key.localeCompare(b.key)) } : list,
  );
}

export function dropFlag(key: string): void {
  queryClient.setQueryData<AdminFlagList>(flagKeys.list, (list) => (list ? { ...list, items: list.items.filter((item) => item.key !== key) } : list));
}

/** A row of the page: a flag, or a server flag not created yet. */
export type FlagRow = { kind: 'flag'; flag: AdminFlag; rules: readonly FlagRuleName[] | null } | { kind: 'missing'; key: string; rules: readonly FlagRuleName[] };

/** The flags by key, with the catalogue's flags that do not exist yet in their place. */
export function flagRows(list: AdminFlagList): FlagRow[] {
  const catalog = new Map(list.catalog.map((entry) => [entry.key, entry.rules]));
  const rows: FlagRow[] = list.items.map((flag) => ({ kind: 'flag', flag, rules: catalog.get(flag.key) ?? null }));
  for (const entry of list.catalog) if (!list.items.some((flag) => flag.key === entry.key)) rows.push({ kind: 'missing', key: entry.key, rules: entry.rules });
  return rows.sort((a, b) => (a.kind === 'flag' ? a.flag.key : a.key).localeCompare(b.kind === 'flag' ? b.flag.key : b.key));
}

export interface FlagForm {
  key: string;
  description: string;
  enabled: boolean;
  /** As typed. */
  percent: string;
  countries: string[];
  stores: ('play' | 'bazaar')[];
  minVersion: string;
  maxVersion: string;
  plans: string[];
}

export function newFlagForm(locale: Locale, key = ''): FlagForm {
  return { key, description: '', enabled: false, percent: formatPlain(100, locale), countries: [], stores: [], minVersion: '', maxVersion: '', plans: [] };
}

export function flagFormOf(flag: AdminFlag, locale: Locale): FlagForm {
  const plain = (n: number | undefined) => (n === undefined ? '' : formatPlain(n, locale));
  return {
    key: flag.key,
    description: flag.description,
    enabled: flag.enabled,
    percent: formatPlain(flag.percent, locale),
    countries: [...(flag.rules.countries ?? [])],
    stores: [...(flag.rules.stores ?? [])],
    minVersion: plain(flag.rules.minVersion),
    maxVersion: plain(flag.rules.maxVersion),
    plans: [...(flag.rules.plans ?? [])],
  };
}

export function redigitFlag(form: FlagForm, locale: Locale): FlagForm {
  return { ...form, percent: inDigitsOf(form.percent, locale), minVersion: inDigitsOf(form.minVersion, locale), maxVersion: inDigitsOf(form.maxVersion, locale) };
}

export type FlagField = 'key' | 'percent' | 'minVersion' | 'maxVersion' | 'plans';
export type FlagProblems = Partial<Record<FlagField, { key: MessageKey; values?: Readonly<Record<string, number>> }>>;

const VERSION_MAX = 2_100_000_000;

/** The body of a save, or the fields that stop it (the API's own checks, made here first). */
export function flagBody(form: FlagForm, options: { creating: boolean; serverRules: readonly FlagRuleName[] | null; baseRev?: number }): { body: Record<string, unknown> } | { problems: FlagProblems } {
  const problems: FlagProblems = {};
  const key = form.key.trim();
  if (options.creating) {
    if (!FLAG_KEY.test(key)) problems.key = { key: 'flags.error.keyFormat' };
    else if (flagKeyNamesStore(key)) problems.key = { key: 'flags.error.keyNamed' };
  }
  const percent = typedNumber(form.percent);
  if (percent === null || percent > 100) problems.percent = { key: 'flags.error.percent' };
  const version = (text: string, field: 'minVersion' | 'maxVersion') => {
    if (text.trim() === '') return undefined;
    const n = typedNumber(text);
    if (n === null || n < 1 || n > VERSION_MAX) {
      problems[field] = { key: 'flags.error.version' };
      return undefined;
    }
    return n;
  };
  const versions = options.serverRules === null || options.serverRules.includes('versions');
  const minVersion = versions ? version(form.minVersion, 'minVersion') : undefined;
  const maxVersion = versions ? version(form.maxVersion, 'maxVersion') : undefined;
  if (minVersion !== undefined && maxVersion !== undefined && maxVersion < minVersion) problems.maxVersion = { key: 'flags.error.versionRange' };
  if (Object.keys(problems).length > 0) return { problems };
  const rules: AdminFlagRules = {};
  if (form.countries.length > 0) rules.countries = [...form.countries].sort() as AdminFlagRules['countries'];
  if (form.stores.length > 0) rules.stores = (['play', 'bazaar'] as const).filter((s) => form.stores.includes(s));
  if (minVersion !== undefined) rules.minVersion = minVersion;
  if (maxVersion !== undefined) rules.maxVersion = maxVersion;
  if (form.plans.length > 0) rules.plans = [...form.plans].sort();
  return {
    body: {
      ...(options.baseRev !== undefined ? { baseRev: options.baseRev } : {}),
      description: form.description.trim(),
      enabled: form.enabled,
      percent: percent!,
      rules,
    },
  };
}

const FIELD_CODES: Readonly<Record<string, MessageKey>> = {
  flag_key_named: 'flags.error.keyNamed',
  too_many_flags: 'flags.error.tooMany',
  version_range: 'flags.error.versionRange',
  rule_unsupported: 'flags.error.unsupported',
  unknown_plan: 'flags.error.planUnknown',
};

/** A refusal's issues at their fields; whether any had no field here. */
export function flagServerProblems(issues: readonly FieldIssue[]): { problems: FlagProblems; unplaced: boolean } {
  const problems: FlagProblems = {};
  let unplaced = issues.length === 0;
  for (const issue of issues) {
    const [top, sub] = issue.pointer.split('/').slice(1);
    const field: FlagField | null = top === 'key' ? 'key' : top === 'percent' ? 'percent' : top === 'rules' && sub === 'minVersion' ? 'minVersion' : top === 'rules' && sub === 'maxVersion' ? 'maxVersion' : top === 'rules' && sub === 'plans' ? 'plans' : null;
    const key = FIELD_CODES[issue.code];
    if (field && key) problems[field] ??= { key };
    else unplaced = true;
  }
  return { problems, unplaced };
}

/** Who a flag reaches, in short words: everyone, or each rule it carries. */
export function flagRuleChips(rules: AdminFlagRules, t: Translate, locale: Locale, planName: (key: string) => string): string[] {
  const chips: string[] = [];
  // In an app for one country a rule that names it leaves nobody out.
  if (rules.countries?.length && !(onlyCountry !== null && rules.countries.includes(onlyCountry))) chips.push(t('flags.rule.countries', { count: rules.countries.length }));
  for (const store of rules.stores ?? []) chips.push(t(`store.${store}`));
  const min = rules.minVersion;
  const max = rules.maxVersion;
  if (min !== undefined && max !== undefined) chips.push(t('flags.rule.versions', { min: formatPlain(min, locale), max: formatPlain(max, locale) }));
  else if (min !== undefined) chips.push(t('flags.rule.minVersion', { min: formatPlain(min, locale) }));
  else if (max !== undefined) chips.push(t('flags.rule.maxVersion', { max: formatPlain(max, locale) }));
  for (const plan of rules.plans ?? []) chips.push(planName(plan));
  return chips;
}
