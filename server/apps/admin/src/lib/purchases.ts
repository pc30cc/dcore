import {
  idTime,
  type AdminPlan,
  type AdminPurchaseActionResult,
  type AdminPurchaseDetail,
  type AdminPurchaseEvent,
  type AdminPurchaseEventPage,
  type AdminPurchaseHistory,
  type AdminPurchaseList,
  type AdminPurchaseSummary,
  type AppStore,
  type Locale,
  type PurchaseAction,
  type PurchaseMatch,
  type PurchaseOutcome,
} from '@app/shared';
import { useInfiniteQuery, useQuery, type InfiniteData } from '@tanstack/react-query';
import type { MessageKey } from '@/i18n/messages';
import type { Translate } from '@/i18n/translate';
import { apiRequest } from './api';
import { formatDate, formatTime, todayDay } from './format';
import { addMicros } from './money';
import { planName } from './plans';
import { productName } from './products';
import { queryClient } from './queries';

/**
 * What people bought, as the panel works with it: the list of the app's
 * store or of one person (which ones, and whose, stand in the page's
 * address; a search's text never does: it travels in a request body only),
 * one purchase with its story, and what a write answers.
 */

/** A purchase's state, by its name. */
export type PurchaseState = AdminPurchaseSummary['state'];

/** What the list can be asked for, as its reader thinks of it. Every state a purchase can be in is in one of them. */
export const purchaseViews = ['on', 'delivered', 'stuck', 'refunded', 'over'] as const;
export type PurchaseView = (typeof purchaseViews)[number];

export const viewStates: Readonly<Record<PurchaseView, readonly PurchaseState[]>> = {
  on: ['active', 'canceled', 'grace'],
  delivered: ['consumed', 'purchased'],
  stuck: ['pending', 'on_hold', 'paused', 'unclaimed'],
  refunded: ['revoked'],
  over: ['expired', 'replaced'],
};

export const viewText: Readonly<Record<PurchaseView, { title: MessageKey; about: MessageKey }>> = {
  on: { title: 'purchases.view.on', about: 'purchases.about.on' },
  delivered: { title: 'purchases.view.delivered', about: 'purchases.about.delivered' },
  stuck: { title: 'purchases.view.stuck', about: 'purchases.about.stuck' },
  refunded: { title: 'purchases.view.refunded', about: 'purchases.about.refunded' },
  over: { title: 'purchases.view.over', about: 'purchases.about.over' },
};

export const isPurchaseView = (value: string | null): value is PurchaseView => value !== null && (purchaseViews as readonly string[]).includes(value);

const isIn = (view: PurchaseView, state: PurchaseState): boolean => viewStates[view].includes(state);

// ─── Reads ──────────────────────────────────────────────────────────────────

export const purchaseKeys = {
  list: (of: string, view: PurchaseView | null) => ['purchases', of, view ?? ''] as const,
  detail: (id: string) => ['purchase', id] as const,
  /** Older events of a purchase, from the cursor its page answered. */
  events: (id: string, from: string) => ['purchase', id, 'events', from] as const,
};

const PAGE = 25;

/**
 * A store's purchases (`view`: only those), or everything one person bought
 * in any store; the newest first, 25 a page. While another choice of the
 * same store is read, the rows of the one before stay (`isPlaceholderData`).
 */
export function usePurchases({ store, person, view }: { store: AppStore; person: string | null; view: PurchaseView | null }) {
  const of = person ?? store;
  return useInfiniteQuery({
    queryKey: purchaseKeys.list(of, view),
    placeholderData: (before: InfiniteData<AdminPurchaseList, string | null> | undefined, query) => (query?.queryKey[1] === of ? before : undefined),
    initialPageParam: null as string | null,
    getNextPageParam: (last: AdminPurchaseList) => last.nextCursor,
    queryFn: ({ pageParam, signal }) => {
      const query = new URLSearchParams(person === null ? { store } : { person });
      query.set('limit', String(PAGE));
      if (view) query.set('state', viewStates[view].join(','));
      if (pageParam) query.set('cursor', pageParam);
      return apiRequest<AdminPurchaseList>(`/v1/admin/purchases?${query.toString()}`, { signal });
    },
  });
}

export function usePurchase(id: string) {
  return useQuery({
    queryKey: purchaseKeys.detail(id),
    queryFn: ({ signal }) => apiRequest<AdminPurchaseDetail>(`/v1/admin/purchases/${id}`, { signal }),
  });
}

/**
 * The events older than the purchase page's first 50, read on demand
 * (`enabled` once somebody asks for them), 50 a page.
 */
export function usePurchaseEvents(id: string, from: string | null, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: purchaseKeys.events(id, from ?? ''),
    enabled: enabled && from !== null,
    initialPageParam: from,
    getNextPageParam: (last: AdminPurchaseEventPage) => last.nextCursor,
    queryFn: ({ pageParam, signal }) => apiRequest<AdminPurchaseEventPage>(`/v1/admin/purchases/${id}/events?limit=50${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`, { signal }),
  });
}

/** Puts a purchase as a write answered it into the cache, and drops the lists and older events it made stale. */
export function storePurchase(purchase: AdminPurchaseDetail): void {
  queryClient.setQueryData(purchaseKeys.detail(purchase.id), purchase);
  void queryClient.invalidateQueries({ queryKey: ['purchases'] });
  void queryClient.removeQueries({ queryKey: [...purchaseKeys.detail(purchase.id), 'events'] });
  if (purchase.user) {
    void queryClient.invalidateQueries({ queryKey: ['user', purchase.user.id, 'purchases'] });
    void queryClient.invalidateQueries({ queryKey: ['user', purchase.user.id, 'wallet'] });
  }
}

// ─── What it is, and how it stands ──────────────────────────────────────────

/** A state's colour: green for what one paid for and has, amber where money or a renewal is missing, red where the money went back or nothing arrived, grey for what is over. */
export const purchaseStateTone: Readonly<Record<PurchaseState, 'green' | 'amber' | 'red' | 'gray'>> = {
  pending: 'amber',
  active: 'green',
  canceled: 'amber',
  grace: 'amber',
  on_hold: 'amber',
  paused: 'gray',
  expired: 'gray',
  revoked: 'red',
  replaced: 'gray',
  consumed: 'green',
  unclaimed: 'red',
  purchased: 'green',
};

type Bought = Pick<AdminPurchaseSummary, 'kind' | 'plan' | 'period' | 'item' | 'grantQuantity' | 'quantity'>;

/** What was bought, under the name people know it by: «پلاس، ۱ ماهه», «۳۰ پیام». */
export const purchaseName = (t: Translate, locale: Locale, bought: Bought, plans: readonly AdminPlan[]): string =>
  productName(t, locale, { ...bought, quantity: bought.grantQuantity === null ? null : bought.grantQuantity * bought.quantity }, plans);

/** What it gives, as a sentence says it: the plan («پلاس»), or the whole pack («۳۰ پیام»). */
export function givenName(t: Translate, locale: Locale, bought: Bought, plans: readonly AdminPlan[]): string {
  if (bought.kind === 'consumable') return purchaseName(t, locale, bought, plans);
  const plan = plans.find((item) => item.key === bought.plan);
  return plan ? planName(plan, locale) : (bought.plan ?? '');
}

/** When it was, as one says it: «امروز ۱۴:۳۲», «دیروز ۹:۱۰», else its day. */
export function whenText(t: Translate, locale: Locale, iso: string, now = new Date()): string {
  const day = todayDay(new Date(iso));
  if (day === todayDay(now)) return t('purchases.today', { time: formatTime(iso, locale) });
  if (day === todayDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return t('purchases.yesterday', { time: formatTime(iso, locale) });
  return formatDate(iso, locale);
}

/** The money went back: its amount is struck through. */
export const isRefunded = (purchase: Pick<AdminPurchaseSummary, 'state'>): boolean => isIn('refunded', purchase.state);

/** Paid or on the way, and nobody has it: the page opens with what to do. */
export const nothingArrived = (purchase: Pick<AdminPurchaseSummary, 'state'>): boolean => purchase.state === 'unclaimed' || purchase.state === 'pending';

/** Somebody has what was bought: a subscription that is on, a pack in their account. */
export const isHad = (purchase: Pick<AdminPurchaseSummary, 'state'>): boolean => isIn('on', purchase.state) || isIn('delivered', purchase.state);

/** What a pack's refund came to: how many were taken back, how many had been used before it. */
export function takenBack(purchase: Pick<AdminPurchaseDetail, 'wallet'>): { back: number; used: number } {
  const { credited, takenBack: back } = purchase.wallet ?? { credited: 0, takenBack: 0 };
  return { back, used: Math.max(0, credited - back) };
}

/** What was paid so far: how often and how much in all; null with less than two payments, in two currencies, or while older events are still to be read. */
export function paidSoFar(purchase: Pick<AdminPurchaseDetail, 'events'>): { count: number; micros: string; currency: string } | null {
  if (purchase.events.nextCursor !== null) return null;
  const paid = purchase.events.items.flatMap((event) => (event.amount && event.event !== 'revoked' ? [event.amount] : []));
  const currency = paid[0]?.currency;
  if (currency === undefined || paid.length < 2 || paid.some((amount) => amount.currency !== currency)) return null;
  return { count: paid.length, micros: addMicros(...paid.map((amount) => amount.micros)), currency };
}

// ─── Its story ──────────────────────────────────────────────────────────────

/** One step of a purchase's story: what the store told, what a colleague did, or both where it is one thing. */
export interface StoryStep {
  readonly id: string;
  readonly at: string;
  readonly event: AdminPurchaseEvent | null;
  readonly by: AdminPurchaseHistory | null;
}

/** What only the server and the store say to each other; the technical details have its time. */
const quiet: ReadonlySet<AdminPurchaseEvent['event']> = new Set(['acknowledged', 'consumed']);

/** A colleague's step is written before the store is asked: what came of it follows within this. */
const SAME_THING_MS = 2 * 60_000;

/**
 * The story, newest first: each event of the store, with the colleague who
 * brought it about, and what colleagues did without one. While older events
 * are still to be read, a colleague's step from before the oldest one that
 * is here waits for them, so that nothing stands out of its place.
 */
export function storyOf(events: readonly AdminPurchaseEvent[], history: readonly AdminPurchaseHistory[], complete: boolean): StoryStep[] {
  const oldest = events.at(-1);
  const rows = complete || !oldest ? history : history.filter((row) => Date.parse(row.at) >= Date.parse(oldest.at));
  const told = new Set<string>();
  const steps: StoryStep[] = [];
  for (const event of events) {
    if (quiet.has(event.event)) continue;
    const by = event.source === 'admin' ? rows.find((row) => !told.has(row.id) && row.error === null && Math.abs(idTime(row.id).getTime() - idTime(event.id).getTime()) < SAME_THING_MS) : undefined;
    if (by) told.add(by.id);
    steps.push({ id: event.id, at: event.at, event, by: by ?? null });
  }
  for (const row of rows) if (!told.has(row.id)) steps.push({ id: row.id, at: row.at, event: null, by: row });
  return steps.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

// ─── What can be done with it ───────────────────────────────────────────────

/** The buttons of a purchase's page; a refund for the days left is a choice inside the refund's dialog. */
export type PurchaseButton = Exclude<PurchaseAction, 'refund_prorated'>;

/** Whether the money can be given back from this panel (a store that lets us), in full or for the days left. */
export const refundsHere = (available: readonly PurchaseAction[]): boolean => refundModes(available).length > 0;

/** How much a refund can give back: all of it where `refund` is available, the days left where `refund_prorated` is. */
export function refundModes(available: readonly PurchaseAction[]): ('full' | 'prorated')[] {
  const modes: ('full' | 'prorated')[] = [];
  if (available.includes('refund')) modes.push('full');
  if (available.includes('refund_prorated')) modes.push('prorated');
  return modes;
}

/** The body of an action: `from` is the state its button was pressed on, so that a purchase that moved meanwhile is refused rather than acted on. */
export function actionRequest(button: Exclude<PurchaseButton, 'recheck'>, purchase: Pick<AdminPurchaseSummary, 'state'>, note: string, prorated: boolean): Record<string, unknown> {
  return button === 'refund' ? { from: purchase.state, prorated, note } : { from: purchase.state, note };
}

const outcomeText: Readonly<Record<PurchaseOutcome, MessageKey>> = {
  done: 'purchase.done.done',
  already: 'purchase.done.already',
  unchanged: 'purchase.done.unchanged',
  pending: 'purchase.done.pending',
};

/**
 * What an action's answer means: a refund the store would not make of a
 * subscription that had ended there leaves it as the store shows it (ended,
 * nothing given back now), not refunded.
 */
export function outcomeMessage(button: PurchaseButton, result: Pick<AdminPurchaseActionResult, 'outcome' | 'purchase'>): MessageKey {
  if (button === 'refund' && result.outcome === 'already' && result.purchase.state !== 'revoked') return 'purchase.done.alreadyEnded';
  return outcomeText[result.outcome];
}

/** The refusals after which the page reads the purchase again: it moved, somebody else is at it, or the store named an account that is not ours. */
export const isMoved = (reason: string | undefined): boolean => reason === 'purchase_changed' || reason === 'purchase_busy' || reason === 'action_not_available' || reason === 'foreign_account';

export const matchText: Readonly<Record<PurchaseMatch, MessageKey>> = {
  id: 'purchases.matched.id',
  person: 'purchases.matched.person',
  order: 'purchases.matched.order',
  token: 'purchases.matched.token',
};
