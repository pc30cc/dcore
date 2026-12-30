import type { AdminPlan, AdminPurchaseDetail, AdminPurchaseSummary, Locale } from '@app/shared';
import { ArrowLeftRight, CalendarX2, CircleCheck, CirclePause, CircleSlash2, Hourglass, PackageCheck, Undo2, UserRoundX, type LucideIcon } from 'lucide-react';
import type { MessageKey } from '@/i18n/messages';
import type { Translate } from '@/i18n/translate';
import type { Tone } from '@/components/ui/icon-chip';
import { formatDate, formatNumber } from '@/lib/format';
import { formatMoney } from '@/lib/money';
import { givenName, isHad, paidSoFar, purchaseStateTone, takenBack, type PurchaseState, type StoryStep } from '@/lib/purchases';

/** A purchase told in sentences: how it stands, what the store answered just now, and what happened since. */

/** How a subscription stands; a pack has its own sentences where they differ. */
const stands: Readonly<Record<PurchaseState, MessageKey>> = {
  pending: 'purchase.is.pending',
  active: 'purchase.is.active',
  canceled: 'purchase.is.canceled',
  grace: 'purchase.is.grace',
  on_hold: 'purchase.is.on_hold',
  paused: 'purchase.is.paused',
  expired: 'purchase.is.expired',
  revoked: 'purchase.is.revoked',
  replaced: 'purchase.is.replaced',
  consumed: 'purchase.is.delivered',
  unclaimed: 'purchase.is.unclaimed',
  purchased: 'purchase.is.delivered',
};

/** What the store says of it, when it was asked just now. */
const says: Readonly<Record<PurchaseState, MessageKey>> = {
  pending: 'purchase.says.pending',
  active: 'purchase.says.active',
  canceled: 'purchase.says.canceled',
  grace: 'purchase.says.grace',
  on_hold: 'purchase.says.on_hold',
  paused: 'purchase.says.paused',
  expired: 'purchase.says.expired',
  revoked: 'purchase.says.revoked',
  replaced: 'purchase.says.replaced',
  consumed: 'purchase.says.delivered',
  unclaimed: 'purchase.says.unclaimed',
  purchased: 'purchase.says.delivered',
};

const icons: Readonly<Record<PurchaseState, LucideIcon>> = {
  pending: Hourglass,
  active: CircleCheck,
  canceled: CalendarX2,
  grace: Hourglass,
  on_hold: CircleSlash2,
  paused: CirclePause,
  expired: CircleSlash2,
  revoked: Undo2,
  replaced: ArrowLeftRight,
  consumed: PackageCheck,
  unclaimed: UserRoundX,
  purchased: PackageCheck,
};

const tones: Readonly<Record<(typeof purchaseStateTone)[PurchaseState], Tone>> = { green: 'green', amber: 'amber', red: 'red', gray: 'neutral' };

/** The store by its name in the panel's language. */
export const storeName = (t: Translate, purchase: Pick<AdminPurchaseSummary, 'store'>): string => t(`store.${purchase.store}` as MessageKey);

/** Whose it is: their name, «بدون نام», or that no account was found. */
export function buyerName(t: Translate, purchase: Pick<AdminPurchaseSummary, 'user'>): string {
  if (purchase.user === null) return t('purchases.unclaimed');
  if (purchase.user.status === 'purged') return t('chats.deletedAccount');
  return purchase.user.name ?? t('users.noName');
}

/** How a purchase stands: the one sentence that answers «چه شد؟», and what comes next or came before in short ones. */
export function answerOf(t: Translate, locale: Locale, purchase: AdminPurchaseDetail, plans: readonly AdminPlan[]): { icon: LucideIcon; tone: Tone; text: string; more: string[] } {
  const { state } = purchase;
  const pack = purchase.kind === 'consumable';
  const [store, name] = [storeName(t, purchase), givenName(t, locale, purchase, plans)];
  const look = { icon: icons[state], tone: tones[purchaseStateTone[state]] };
  const date = purchase.expiresAt === null ? null : formatDate(purchase.expiresAt, locale);
  const more: string[] = [];
  if (!pack && date !== null) {
    if (state === 'active') more.push(t(purchase.autoRenew === true ? 'purchase.next.renews' : 'purchase.next.ends', { date }));
    if (state === 'canceled') more.push(t('purchase.next.ends', { date }));
    if (state === 'grace') more.push(t('purchase.next.waits', { date }));
    if (state === 'expired') more.push(t('purchase.next.was', { date }));
  }
  if (state === 'on_hold') more.push(t('purchase.next.pays'));
  if (!pack && isHad(purchase) && !purchase.counts) more.push(t('purchase.next.other'));
  const paid = paidSoFar(purchase);
  if (paid) more.push(t('purchase.next.paid', { count: paid.count, amount: formatMoney(paid.micros, paid.currency, locale) }));
  if (purchase.isTest) more.push(t('purchase.next.test'));

  if (pack && state === 'revoked') {
    const { back, used } = takenBack(purchase);
    return { ...look, more, text: used === 0 ? t('purchase.is.taken', { name }) : t('purchase.is.takenPart', { name, back: formatNumber(back, locale), used: formatNumber(used, locale) }) };
  }
  if (pack && isHad(purchase) && purchase.creditedAt === null) return { icon: Hourglass, tone: 'amber', more, text: t('purchase.is.owed', { store, name }) };
  return { ...look, more, text: t(stands[state], { store, name }) };
}

/** What came out of asking the store: one sentence. */
export function saysOf(t: Translate, locale: Locale, purchase: AdminPurchaseDetail, plans: readonly AdminPlan[]): string {
  return t(says[purchase.state], {
    store: storeName(t, purchase),
    name: givenName(t, locale, purchase, plans),
    date: purchase.expiresAt === null ? t('common.none') : formatDate(purchase.expiresAt, locale),
  });
}

/** What is written for colleagues where somebody wrote nothing themselves. */
export const readyNote: Readonly<Record<'cancel' | 'refund' | 'revoke', MessageKey>> = { cancel: 'purchase.note.cancel', refund: 'purchase.note.refund', revoke: 'purchase.note.revoke' };

/** `text` as it is kept or sent: without the marks that hold a name's direction on this page. */
export const plainText = (text: string): string => text.replace(/[\u2066-\u2069]/g, '');

/** What a colleague wrote at a step; nothing where it is the ready note, which says no more than the step does. */
export function noteOf(t: Translate, step: StoryStep, purchase: Pick<AdminPurchaseSummary, 'store'>): string | null {
  const note = step.by?.note ?? null;
  return Object.values(readyNote).some((key) => plainText(t(key, { store: storeName(t, purchase) })) === note) ? null : note;
}

const did: Readonly<Record<'recheck' | 'cancel' | 'refund' | 'revoke', { step: MessageKey; what: MessageKey }>> = {
  recheck: { step: 'purchase.story.recheck', what: 'purchase.history.action.recheck' },
  cancel: { step: 'purchase.story.cancel', what: 'purchase.history.action.cancel' },
  refund: { step: 'purchase.story.refund', what: 'purchase.history.action.refund' },
  revoke: { step: 'purchase.story.revoke', what: 'purchase.history.action.revoke' },
};

/** What a colleague's step was; null for one this page has no sentence for. */
function didOf(by: NonNullable<StoryStep['by']>) {
  if (by.failed !== null) return did[by.failed === 'refund_prorated' ? 'refund' : by.failed];
  const name = by.action.replace(/^purchase\./, '');
  return Object.hasOwn(did, name) ? did[name as keyof typeof did] : null;
}

/** One step of the story, as a sentence. */
export function stepText(t: Translate, locale: Locale, step: StoryStep, purchase: AdminPurchaseDetail, plans: readonly AdminPlan[]): string {
  const values = { store: storeName(t, purchase), name: givenName(t, locale, purchase, plans) };
  const action = step.by === null ? null : didOf(step.by);
  if (step.by !== null && step.by.error !== null) {
    return t(step.by.error === 'refused' ? 'purchase.story.refused' : 'purchase.story.silent', { ...values, what: t(action?.what ?? 'purchase.history.action.recheck') });
  }
  // A colleague's own deed is told as such; asking the store again is told by what came of it.
  if (step.event === null || (action !== null && action !== did.recheck)) return t(action?.step ?? 'purchase.story.recheck', values);
  const { event, stateFrom, stateTo } = step.event;
  if (event === 'verified') {
    if (stateFrom === 'unclaimed') return t('purchase.story.found', values);
    if (stateTo === 'unclaimed') return t('purchase.story.nobody', values);
    if (stateTo === 'pending') return t('purchase.story.started');
  }
  if (event === 'revoked' && purchase.kind === 'consumable') return t('purchase.story.taken', values);
  return t(`storeEvent.${event}`, values);
}
