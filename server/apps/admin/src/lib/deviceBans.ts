import { deviceBanKind, isAutomaticBanReason, moderationReason, type AdminDeviceBan, type AdminUserRef, type DeviceBanKind, type Locale, type ModerationReason } from '@app/shared';
import type { MessageKey } from '@/i18n/messages';
import type { Translate } from '@/i18n/translate';
import { asciiDigits, formatDate, listOf } from './format';
import { nameOf } from './moderation';

/** Blocked numbers, phones and Google accounts in the panel: what one cause closed, in a sentence, and until when. */

export const banKinds: readonly DeviceBanKind[] = deviceBanKind.names;

export type BanExpiry = 'permanent' | '30d' | '1y' | 'date';
export const banExpiries: readonly BanExpiry[] = ['permanent', '30d', '1y', 'date'];

const DAY_MS = 86_400_000;

/** The end of a ban: a preset counts from now, a date ends at the end of that day in the admin's time zone; permanent is none. */
export function banExpiry(choice: BanExpiry, date: string, now: number): { expiresAt?: string; error?: MessageKey } {
  if (choice === 'permanent') return {};
  if (choice === '30d') return { expiresAt: new Date(now + 30 * DAY_MS).toISOString() };
  if (choice === '1y') return { expiresAt: new Date(now + 365 * DAY_MS).toISOString() };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: 'action.error.date' };
  const at = new Date(`${date}T23:59:00`).getTime();
  if (Number.isNaN(at) || at < now + 60_000) return { error: 'action.error.untilPast' };
  return { expiresAt: new Date(at).toISOString() };
}

const compact = (typed: string) => asciiDigits(typed.replace(/[\s\u200c\u200e\u200f().-]/g, ''));

/**
 * A typed number as the API takes it, with its country code. A mobile
 * number of Iran written the way it is said (0912…, eleven digits) gets
 * its own; every other number goes as it was typed.
 */
export function fullNumber(typed: string): string {
  const number = compact(typed);
  return /^09\d{9}$/.test(number) ? `+98${number.slice(1)}` : typed.trim();
}

/** A number that no country code goes with (a leading 0, not 00): the panel says so without spending a lookup. */
export function lacksCountryCode(number: string): boolean {
  return /^0[1-9]/.test(compact(number));
}

/** What one cause closed: a person's phones, their number and their Google account together, or a number somebody typed. */
export interface BanCause {
  key: string;
  bans: readonly AdminDeviceBan[];
  /** Each kind once, in their own order. */
  kinds: readonly DeviceBanKind[];
  user: AdminUserRef | null;
  since: string;
  until: string | null;
  active: boolean;
}

/** One decision wrote these rows: the same record (or, without one, the same moment), author, words and end. */
const causeOf = (ban: AdminDeviceBan) => JSON.stringify([ban.actionId ?? ban.createdAt, ban.createdBy?.id ?? null, ban.reason, ban.expiresAt]);

/** The bans by what closed them, each where its newest stands. */
export function banCauses(bans: readonly AdminDeviceBan[]): BanCause[] {
  const causes = new Map<string, AdminDeviceBan[]>();
  for (const ban of bans) {
    const key = causeOf(ban);
    const known = causes.get(key);
    if (known) known.push(ban);
    else causes.set(key, [ban]);
  }
  return [...causes].map(([key, of]) => ({
    key,
    bans: of,
    kinds: banKinds.filter((kind) => of.some((ban) => ban.kind === kind)),
    user: of.find((ban) => ban.user)?.user ?? null,
    since: of.reduce((first, ban) => (ban.createdAt < first ? ban.createdAt : first), of[0]!.createdAt),
    until: of[0]!.expiresAt,
    active: of[0]!.active,
  }));
}

const THEIRS: Readonly<Record<DeviceBanKind, MessageKey>> = { device: 'deviceBans.thing.device', phone: 'deviceBans.thing.phone', google: 'deviceBans.thing.google' };
const SOME: Readonly<Record<DeviceBanKind, MessageKey>> = { device: 'deviceBans.a.device', phone: 'deviceBans.a.phone', google: 'deviceBans.a.google' };

/** "Blocked: Nina’s phone and phone number."; of a number nobody is known by, "Blocked: a phone number." */
export function banSentence(t: Translate, cause: BanCause, locale: Locale): string {
  const { user, active } = cause;
  if (!user) return t(active ? 'deviceBans.says.nobody' : 'deviceBans.said.nobody', { what: listOf(cause.kinds.map((kind) => t(SOME[kind])), locale) });
  return t(active ? 'deviceBans.says.person' : 'deviceBans.said.person', { what: listOf(cause.kinds.map((kind) => t(THEIRS[kind])), locale), name: nameOf(t, user) });
}

/** Since when and until when, and who closed it. */
export function banFacts(t: Translate, cause: BanCause, locale: Locale): string[] {
  const date = formatDate(cause.since, locale);
  const by = cause.bans[0]?.createdBy;
  return [
    cause.until ? t('deviceBans.until', { date, end: formatDate(cause.until, locale) }) : t('deviceBans.forGood', { date }),
    by ? t('deviceBans.by', { name: by.displayName }) : t('deviceBans.byApp'),
  ];
}

/**
 * A ban's reason as the panel shows it: the words for a reason the server
 * writes by itself (no admin, no action: `under_age`), else the text as typed.
 */
export function banReasonText(ban: Pick<AdminDeviceBan, 'reason' | 'createdBy' | 'actionId'>, t: Translate): string {
  if (ban.createdBy === null && ban.actionId === null && isAutomaticBanReason(ban.reason)) return t(`deviceBans.reason.${ban.reason}`);
  // Made with a suspension or a ban, without a note: that action's reason.
  const code = ban.actionId !== null ? ACTION_REASON.exec(ban.reason)?.[1] : undefined;
  if (code !== undefined && (moderationReason.names as readonly string[]).includes(code)) return t(`reason.moderation.${code as ModerationReason}`);
  return ban.reason;
}

const ACTION_REASON = /^moderation:([a-z_0-9]+)$/;

/** The reason a ban made with a suspension or a ban stores when the admin wrote no note: a code, worded on display. */
export function actionBanReason(reason: ModerationReason | ''): string {
  return `moderation:${reason || 'other'}`;
}
