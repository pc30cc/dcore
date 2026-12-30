import type { MessageKey } from '@/i18n/messages';
import {
  REPORT_ANSWER_HOURS,
  filingAuthority,
  legalHoldKind,
  photoRejectReason,
  verificationRejectReason,
  type AdminPenaltyKind,
  type AdminReasons,
  type AdminReportSummary,
  type LegalHoldKind,
  type Locale,
  type PhotoRejectReason,
  type ReportResolution,
  type VerificationRejectReason,
} from '@app/shared';

/**
 * The moderation pages' rules, apart from the components: the day whose
 * earlier photos are looked at again in the photo queue, what a penalty
 * taken for a complaint closes it with, the photo, video and face check
 * reasons an admin gives, when what waits is late, what an appeal is
 * answered with, and the labels that veil a photo or a video.
 */

export const openReport = (report: Pick<AdminReportSummary, 'status'>) => report.status === 'open' || report.status === 'in_review';

/** The resolution a report gets when the penalty an admin took from it closes it. */
export const resolutionOfPenalty: Readonly<Record<AdminPenaltyKind, ReportResolution>> = {
  warn: 'warning',
  suspend: 'suspension',
  ban: 'ban',
  shadowban: 'shadowban',
};

/** The photo rules as they come with the reasons (undefined until those are read: nothing the rules decide is offered yet). */
type PhotoRules = AdminReasons['photoRules'];

/** The reasons always there (`unreadable` is the automatic checks' own; `dress` and `other` are placed below). */
const PHOTO_REASONS: readonly PhotoRejectReason[] = photoRejectReason.names.filter((name) => name !== 'unreadable' && name !== 'dress' && name !== 'other');

/**
 * The reasons an admin rejects a photo with: `dress` only while the photo
 * rules offer it, before "other", so that every other reason keeps its
 * place (and its digit) whether it is offered or not.
 */
export function photoReasons(rules: PhotoRules | undefined): readonly PhotoRejectReason[] {
  return [...PHOTO_REASONS, ...(rules?.dress ? (['dress'] as const) : []), 'other'];
}

/** The reasons an admin rejects a profile video with: a photo's, without `no_face` (the API refuses it, as it does `unreadable`). */
export function videoReasons(rules: PhotoRules | undefined): readonly PhotoRejectReason[] {
  return photoReasons(rules).filter((name) => name !== 'no_face');
}

/**
 * The day in the photo queue's address (`?before=2026-12-01`) whose earlier
 * photos are looked at again: null without one (the photos waiting), '' when
 * it names no day up to `today` (one is asked for).
 */
export function approvedDayOf(raw: string | null, today: string): string | null {
  if (raw === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || raw > today) return '';
  const noon = new Date(`${raw}T12:00:00.000Z`);
  // The 31st of a month of 30 days reads as the next month's first in some browsers: no such day either.
  return Number.isNaN(noon.getTime()) || noon.toISOString().slice(0, 10) !== raw ? '' : raw;
}

/** The start of an admin's day, as the API takes it: "approved before" means before that day began where they are. */
export const approvedBeforeOf = (day: string) => new Date(`${day}T00:00:00`).toISOString();

/** The reasons an admin says no to a face check with (`unreadable` is the worker's own; the API refuses it). */
export const faceReasons: readonly VerificationRejectReason[] = verificationRejectReason.names.filter((name) => name !== 'unreadable');

/**
 * Minutes after which what waits is late: a clip, a face check or words
 * half a day, a new profile (somebody waits at the door) two hours, a
 * complaint and an appeal a day. Photos have the minutes of the photo rules.
 */
export const LATE_MINUTES = 12 * 60;
export const LATE_PROFILE_MINUTES = 2 * 60;
export const LATE_COMPLAINT_MINUTES = REPORT_ANSWER_HOURS * 60;

/** Accepting an appeal takes its penalty back; refusing it leaves the penalty as it is. */
export type AppealDecision = 'overturn' | 'uphold';

/** What a decision on an appeal says to the person unless the admin writes something else, in the language they read. */
export const appealMessages: Readonly<Record<AppealDecision, Readonly<Record<Locale, string>>>> = {
  overturn: {
    en: 'We looked at your case again and you were right. The restriction is gone, and we are sorry for the trouble.',
    fa: 'پرونده‌ی شما را دوباره دیدیم و حق با شما بود. محدودیت برداشته شد؛ از این بابت عذر می‌خواهیم.',
    tr: 'Durumunuzu yeniden inceledik ve haklıydınız. Kısıtlama kaldırıldı; yaşattığımız sıkıntı için özür dileriz.',
  },
  uphold: {
    en: 'We looked at your case again. The decision stays, because what happened is against the rules of the app.',
    fa: 'پرونده‌ی شما را دوباره دیدیم. تصمیم همان می‌ماند، چون آنچه پیش آمد خلاف قانون‌های برنامه است.',
    tr: 'Durumunuzu yeniden inceledik. Yaşananlar uygulamanın kurallarına aykırı olduğu için karar değişmedi.',
  },
};

export const filingAuthorities = filingAuthority.names;
export const holdKinds = legalHoldKind.names;

/** A hold kind's badge, the same on every page: child safety red, a threat amber, an authority's request gray. */
export const holdKindTone: Readonly<Record<LegalHoldKind, 'destructive' | 'warning' | 'secondary'>> = {
  child_safety: 'destructive',
  threat: 'warning',
  authority: 'secondary',
};

/** The automatic labels whose photos are veiled until an admin chooses to look (and that mark a thumbnail). */
export const SENSITIVE_FLAGS: ReadonlySet<string> = new Set(['nudity', 'possible_minor']);
export const isSensitive = (modFlags: readonly string[]) => modFlags.some((flag) => SENSITIVE_FLAGS.has(flag));

/** Whose name something is told under, in the words of whoever reads it. */
export const nameOf = (t: (key: MessageKey) => string, user: { name: string | null }) => user.name ?? t('users.noName');

/** "Photo 3 of 24", or "of 24+" while more can be read (numbers in the panel's digits). */
export function positionText(t: (key: MessageKey, params?: Record<string, string | number>) => string, kind: string, n: number, total: number, more: boolean): string {
  return t(more ? 'queue.positionMore' : 'queue.position', { kind, n, total });
}
