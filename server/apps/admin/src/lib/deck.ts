import { DECK_BOUNDS, deckWeightKeys, type AdminDeckPreview, type AdminDeckSettings, type DeckWeightKey, type FieldIssue, type Locale } from '@app/shared';
import { useQuery } from '@tanstack/react-query';
import type { MessageKey } from '@/i18n/messages';
import { apiRequest } from './api';
import { inDigitsOf, typedNumber } from './appConfigForm';
import { asciiDigits, formatPlain } from './format';
import { queryClient } from './queries';

/**
 * The deck's settings (`/v1/admin/deck`): the ten scoring weights, the
 * trial's weights (for the people `deck.trial` is on for), how a deck is
 * refilled, when passed people come back and the prior of the like rates
 * (`deck.quality_prior`); and the preview of one person's deck under the
 * current and the proposed weights (`POST /v1/admin/deck/preview`, then
 * read until it is ready).
 */

export { deckWeightKeys };

export const deckKeys = {
  settings: ['deckSettings'] as const,
  preview: (id: string) => ['deckPreview', id] as const,
};

export function useDeckSettings() {
  return useQuery({
    queryKey: deckKeys.settings,
    queryFn: ({ signal }) => apiRequest<AdminDeckSettings>('/v1/admin/deck', { signal }),
  });
}

export function saveDeckSettings(body: Record<string, unknown>): Promise<AdminDeckSettings> {
  return apiRequest<AdminDeckSettings>('/v1/admin/deck', { method: 'PUT', body });
}

export function startDeckPreview(body: { user: string; weights?: Record<DeckWeightKey, number> }): Promise<{ previewId: string; expiresAt: string }> {
  return apiRequest<{ previewId: string; expiresAt: string }>('/v1/admin/deck/preview', { method: 'POST', body });
}

/** Reads a preview each second while the worker builds it, 30 times at most (then it counts as too slow). */
export const PREVIEW_POLLS = 30;

/** How many times a preview has been read (its page stops waiting after {@link PREVIEW_POLLS}). */
export function previewReads(id: string): number {
  return queryClient.getQueryState(deckKeys.preview(id))?.dataUpdateCount ?? 0;
}

export function useDeckPreview(id: string | null) {
  return useQuery({
    queryKey: deckKeys.preview(id ?? ''),
    enabled: id !== null,
    retry: false,
    staleTime: Infinity,
    queryFn: ({ signal }) => apiRequest<AdminDeckPreview>(`/v1/admin/deck/preview/${id}`, { signal }),
    refetchInterval: (query) => (query.state.data?.status === 'pending' && query.state.dataUpdateCount < PREVIEW_POLLS ? 1_000 : false),
  });
}

// ─── Decimal numbers (the weights) ──────────────────────────────────────────

/** The decimal separator of `locale` (Persian «٫», Turkish «,», English «.»). */
function separatorOf(locale: Locale): string {
  return new Intl.NumberFormat(locale).formatToParts(1.5).find((part) => part.type === 'decimal')?.value ?? '.';
}

/** A weight in the panel's digits and separator ("0.5", «۰٫۵», "0,5"). */
export function decimalText(value: number, locale: Locale): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2, useGrouping: false }).format(value);
}

/** A preview's score or one of its parts, always with two decimals (so a column lines up: «۲٫۶۰» above «۲٫۵۸»). */
export function scoreText(value: number, locale: Locale): string {
  return new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false }).format(value);
}

/** A typed weight (any digits; «٫», "," or "." as the separator, at most 2 decimals), or null. */
export function typedDecimal(text: string): number | null {
  const plain = asciiDigits(text.trim()).replace(/[٫,]/g, '.');
  if (!/^(\d{1,2}(\.\d{0,2})?|\.\d{1,2})$/.test(plain)) return null;
  return Number(plain);
}

/** A typed weight redrawn in `locale`'s digits and separator (what was typed stays). */
export function inDecimalOf(text: string, locale: Locale): string {
  return inDigitsOf(text, locale).replace(/[.,٫]/g, separatorOf(locale));
}

// ─── The page's form ────────────────────────────────────────────────────────

export type Weights = Record<DeckWeightKey, string>;

export interface DeckForm {
  weights: Weights;
  trialOn: boolean;
  trial: Weights;
  queueSize: string;
  refillBelow: string;
  fetchLimit: string;
  maxIdleDays: string;
  idleSteps: string[];
  /** The liker chance as a whole percent (0-100). */
  likerPercent: string;
  /** 0: off. */
  dailyShowCap: string;
  passReturnDays: string;
  qualityPrior: string;
}

export function weightsText(weights: Readonly<Record<DeckWeightKey, number>>, locale: Locale): Weights {
  return Object.fromEntries(deckWeightKeys.map((key) => [key, decimalText(weights[key], locale)])) as Weights;
}

export function deckFormOf(settings: AdminDeckSettings, locale: Locale): DeckForm {
  const plain = (n: number) => formatPlain(n, locale);
  return {
    weights: weightsText(settings.weights, locale),
    trialOn: settings.trialWeights !== null,
    trial: weightsText(settings.trialWeights ?? settings.weights, locale),
    queueSize: plain(settings.refill.queueSize),
    refillBelow: plain(settings.refill.refillBelow),
    fetchLimit: plain(settings.refill.fetchLimit),
    maxIdleDays: plain(settings.refill.maxIdleDays),
    idleSteps: settings.refill.idleSteps.map(plain),
    likerPercent: plain(Math.round(settings.refill.likerChance * 100)),
    dailyShowCap: plain(settings.refill.dailyShowCap),
    passReturnDays: plain(settings.passReturnDays),
    qualityPrior: plain(settings.qualityPrior),
  };
}

export function redigitDeck(form: DeckForm, locale: Locale): DeckForm {
  const weights = (w: Weights) => Object.fromEntries(deckWeightKeys.map((key) => [key, inDecimalOf(w[key], locale)])) as Weights;
  return {
    weights: weights(form.weights),
    trialOn: form.trialOn,
    trial: weights(form.trial),
    queueSize: inDigitsOf(form.queueSize, locale),
    refillBelow: inDigitsOf(form.refillBelow, locale),
    fetchLimit: inDigitsOf(form.fetchLimit, locale),
    maxIdleDays: inDigitsOf(form.maxIdleDays, locale),
    idleSteps: form.idleSteps.map((step) => inDigitsOf(step, locale)),
    likerPercent: inDigitsOf(form.likerPercent, locale),
    dailyShowCap: inDigitsOf(form.dailyShowCap, locale),
    passReturnDays: inDigitsOf(form.passReturnDays, locale),
    qualityPrior: inDigitsOf(form.qualityPrior, locale),
  };
}

/** A field of the form: `weights.dist`, `trial.dist`, `queueSize`, … */
export type DeckField =
  | `weights.${DeckWeightKey}`
  | `trial.${DeckWeightKey}`
  | 'queueSize'
  | 'refillBelow'
  | 'fetchLimit'
  | 'maxIdleDays'
  | 'idleSteps'
  | 'likerChance'
  | 'dailyShowCap'
  | 'passReturnDays'
  | 'qualityPrior';
export type DeckProblems = Partial<Record<DeckField, { key: MessageKey; values?: Readonly<Record<string, number>> }>>;

export interface DeckValues {
  weights: Record<DeckWeightKey, number>;
  trialWeights: Record<DeckWeightKey, number> | null;
  refill: { queueSize: number; refillBelow: number; fetchLimit: number; maxIdleDays: number; idleSteps: number[]; likerChance: number; dailyShowCap: number };
  passReturnDays: number;
  qualityPrior: number;
}

const range = (min: number, max: number) => ({ key: 'deck.error.range' as const, values: { min, max } });

/** The weights of a set, or null when one is not a number from 0 to 10 (each marked). */
function weightValues(set: Weights, prefix: 'weights' | 'trial', problems: DeckProblems): Record<DeckWeightKey, number> | null {
  const out = {} as Record<DeckWeightKey, number>;
  let ok = true;
  for (const key of deckWeightKeys) {
    const n = typedDecimal(set[key]);
    if (n === null || n < DECK_BOUNDS.weight.min || n > DECK_BOUNDS.weight.max) {
      problems[`${prefix}.${key}`] = range(DECK_BOUNDS.weight.min, DECK_BOUNDS.weight.max);
      ok = false;
    } else out[key] = n;
  }
  return ok ? out : null;
}

/** The values the form says, or the problems that stop a save (the API's checks, made here first). */
export function deckValues(form: DeckForm): { values: DeckValues } | { problems: DeckProblems } {
  const problems: DeckProblems = {};
  const weights = weightValues(form.weights, 'weights', problems);
  const trial = form.trialOn ? weightValues(form.trial, 'trial', problems) : null;
  const whole = (field: 'queueSize' | 'refillBelow' | 'fetchLimit' | 'maxIdleDays' | 'passReturnDays' | 'qualityPrior', text: string, bounds: { min: number; max: number }) => {
    const n = typedNumber(text);
    if (n === null || n < bounds.min || n > bounds.max) {
      problems[field] = range(bounds.min, bounds.max);
      return null;
    }
    return n;
  };
  const queueSize = whole('queueSize', form.queueSize, DECK_BOUNDS.queueSize);
  const refillBelow = whole('refillBelow', form.refillBelow, DECK_BOUNDS.refillBelow);
  const fetchLimit = whole('fetchLimit', form.fetchLimit, DECK_BOUNDS.fetchLimit);
  const maxIdleDays = whole('maxIdleDays', form.maxIdleDays, DECK_BOUNDS.maxIdleDays);
  const passReturnDays = whole('passReturnDays', form.passReturnDays, DECK_BOUNDS.passReturnDays);
  const qualityPrior = whole('qualityPrior', form.qualityPrior, DECK_BOUNDS.qualityPrior);
  if (queueSize !== null && refillBelow !== null && refillBelow >= queueSize) problems.refillBelow = { key: 'deck.error.refillBelow' };
  if (queueSize !== null && fetchLimit !== null && fetchLimit < queueSize) problems.fetchLimit = { key: 'deck.error.fetchLimit' };
  const steps = form.idleSteps.map((text) => typedNumber(text));
  const ordered = steps.every((n, i) => n !== null && n >= 1 && (i === 0 || n > steps[i - 1]!) && (maxIdleDays === null || n < maxIdleDays));
  if (!ordered || steps.length > DECK_BOUNDS.idleStepsMax) problems.idleSteps = { key: 'deck.error.steps' };
  const likerPercent = typedNumber(form.likerPercent);
  const percentMax = DECK_BOUNDS.likerChance.max * 100;
  if (likerPercent === null || likerPercent > percentMax) problems.likerChance = range(DECK_BOUNDS.likerChance.min * 100, percentMax);
  const dailyShowCap = typedNumber(form.dailyShowCap);
  const cap = DECK_BOUNDS.dailyShowCap;
  if (dailyShowCap === null || (dailyShowCap !== 0 && (dailyShowCap < cap.min || dailyShowCap > cap.max))) {
    problems.dailyShowCap = { key: 'deck.error.showCap', values: { min: cap.min, max: cap.max } };
  }
  if (
    Object.keys(problems).length > 0 ||
    !weights ||
    queueSize === null ||
    refillBelow === null ||
    fetchLimit === null ||
    maxIdleDays === null ||
    passReturnDays === null ||
    qualityPrior === null ||
    likerPercent === null ||
    dailyShowCap === null
  ) {
    return { problems };
  }
  const likerChance = likerPercent / 100;
  return { values: { weights, trialWeights: trial, refill: { queueSize, refillBelow, fetchLimit, maxIdleDays, idleSteps: steps as number[], likerChance, dailyShowCap }, passReturnDays, qualityPrior } };
}

/** Whether two sets of weights are the same (to two decimals). */
export function sameWeights(a: Readonly<Record<DeckWeightKey, number>>, b: Readonly<Record<DeckWeightKey, number>>): boolean {
  return deckWeightKeys.every((key) => Math.round(a[key] * 100) === Math.round(b[key] * 100));
}

/** Whether two liker chances are the same (to two decimals: a whole percent). */
function sameChance(a: number, b: number): boolean {
  return Math.round(a * 100) === Math.round(b * 100);
}

/** Whether the form says what is stored. */
export function deckSaved(form: DeckForm, settings: AdminDeckSettings): boolean {
  const checked = deckValues(form);
  if (!('values' in checked)) return false;
  const v = checked.values;
  const r = settings.refill;
  return (
    sameWeights(v.weights, settings.weights) &&
    (v.trialWeights === null ? settings.trialWeights === null : settings.trialWeights !== null && sameWeights(v.trialWeights, settings.trialWeights)) &&
    v.refill.queueSize === r.queueSize &&
    v.refill.refillBelow === r.refillBelow &&
    v.refill.fetchLimit === r.fetchLimit &&
    v.refill.maxIdleDays === r.maxIdleDays &&
    v.refill.idleSteps.join(',') === r.idleSteps.join(',') &&
    sameChance(v.refill.likerChance, r.likerChance) &&
    v.refill.dailyShowCap === r.dailyShowCap &&
    v.passReturnDays === settings.passReturnDays &&
    v.qualityPrior === settings.qualityPrior
  );
}

/** Which parts of the settings a save changes (the confirm names them). */
export type DeckPart = 'weights' | 'trial' | 'refill' | 'passReturn' | 'qualityPrior';

export function deckChanges(values: DeckValues, settings: AdminDeckSettings): DeckPart[] {
  const r = settings.refill;
  const changes: DeckPart[] = [];
  if (!sameWeights(values.weights, settings.weights)) changes.push('weights');
  if (values.trialWeights === null ? settings.trialWeights !== null : settings.trialWeights === null || !sameWeights(values.trialWeights, settings.trialWeights)) changes.push('trial');
  const v = values.refill;
  if (
    v.queueSize !== r.queueSize ||
    v.refillBelow !== r.refillBelow ||
    v.fetchLimit !== r.fetchLimit ||
    v.maxIdleDays !== r.maxIdleDays ||
    v.idleSteps.join(',') !== r.idleSteps.join(',') ||
    !sameChance(v.likerChance, r.likerChance) ||
    v.dailyShowCap !== r.dailyShowCap
  ) {
    changes.push('refill');
  }
  if (values.passReturnDays !== settings.passReturnDays) changes.push('passReturn');
  if (values.qualityPrior !== settings.qualityPrior) changes.push('qualityPrior');
  return changes;
}

/** The field a refusal's pointer names (`/weights/dist`, `/trialWeights/new`, `/refill/fetchLimit`, `/passReturnDays`, `/qualityPrior`). */
export function deckFieldOf(pointer: string): DeckField | null {
  const [top, sub] = pointer.split('/').slice(1);
  const key = deckWeightKeys.find((k) => k === sub);
  if (top === 'weights' && key) return `weights.${key}`;
  if (top === 'trialWeights' && key) return `trial.${key}`;
  if (
    top === 'refill' &&
    (sub === 'queueSize' || sub === 'refillBelow' || sub === 'fetchLimit' || sub === 'maxIdleDays' || sub === 'idleSteps' || sub === 'likerChance' || sub === 'dailyShowCap')
  ) {
    return sub;
  }
  if (top === 'passReturnDays') return 'passReturnDays';
  if (top === 'qualityPrior') return 'qualityPrior';
  return null;
}

const CODE_TEXT: Readonly<Record<string, MessageKey>> = {
  refill_below: 'deck.error.refillBelow',
  fetch_limit: 'deck.error.fetchLimit',
  steps_order: 'deck.error.steps',
  out_of_range: 'deck.error.invalid',
};

export function deckServerProblems(issues: readonly FieldIssue[]): { problems: DeckProblems; unplaced: boolean } {
  const problems: DeckProblems = {};
  let unplaced = issues.length === 0;
  for (const issue of issues) {
    const field = deckFieldOf(issue.pointer);
    const key = CODE_TEXT[issue.code];
    if (field && key) problems[field] ??= { key };
    else unplaced = true;
  }
  return { problems, unplaced };
}
