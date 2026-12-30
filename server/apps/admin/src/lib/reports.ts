import {
  isDangerReport,
  REPORT_ANSWER_MS,
  sharedDeviceCounts,
  type AdminReportDetail,
  type AdminReportPenalty,
  type AdminReportSummary,
  type ReportReason,
  type SpamDetector,
} from '@app/shared';
import { useEffect } from 'react';
import type { MessageKey } from '@/i18n/messages';
import type { Translate, Wording } from '@/i18n/translate';
import { apiRequest } from './api';
import { decideLater, sendDecisions } from './decisions';
import { asApiError } from './http';
import { openReport } from './moderation';
import { conflictText } from './problemText';
import { dropFromPages, queryClient, queryKeys } from './queries';
import { showToast } from './toast';

/**
 * Complaints: each as one sentence, the list by urgency with one row a
 * person, and a decision that waits its ten seconds. The list and a
 * complaint are one place: going from one to the other keeps the clock
 * running, leaving both sends what waits.
 */

/** What somebody says about somebody else. */
const SAYS: Readonly<Record<ReportReason, MessageKey>> = {
  fake: 'report.says.fake',
  harassment: 'report.says.harassment',
  inappropriate: 'report.says.inappropriate',
  scam: 'report.says.scam',
  under_18: 'report.says.under_18',
  threat: 'report.says.threat',
  spam: 'report.says.spam',
  child_safety: 'report.says.child_safety',
  other: 'report.says.other',
};

/** What the server noticed by itself. */
const CAUGHT: Readonly<Record<SpamDetector, MessageKey>> = {
  like_burst: 'report.caught.like_burst',
  copied_messages: 'report.caught.copied_messages',
  early_links: 'report.caught.early_links',
  shared_device: 'report.caught.shared_device',
};

export const reportKey = (report: Pick<AdminReportSummary, 'id'>) => `report:${report.id}`;

/** Who complains, and about whom, by name where there is one. */
export const whoOf = (t: Translate, { reporter }: Pick<AdminReportSummary, 'reporter'>) => reporter?.name ?? t('report.somebody');
export const whomOf = (t: Translate, { reported }: Pick<AdminReportSummary, 'reported'>) => reported.name ?? t('report.thisPerson');

/** The complaint in a sentence: who says what about whom. */
export function reportSentence(t: Translate, report: AdminReportSummary): string {
  const whom = whomOf(t, report);
  if (report.reporter) return t(SAYS[report.reason], { who: whoOf(t, report), whom });
  return t(report.detector ? CAUGHT[report.detector] : 'report.caught', { whom });
}

/** What whoever complains wrote, each text once, with when they wrote it. */
export function wordsOf(report: Pick<AdminReportDetail, 'details' | 'filedAt' | 'filings'>): { text: string; at: string }[] {
  const words = new Map<string, string>();
  for (const { details, at } of report.filings) if (details && !words.has(details)) words.set(details, at);
  if (report.details && !words.has(report.details)) words.set(report.details, report.filedAt);
  return [...words].map(([text, at]) => ({ text, at }));
}

/** The line the server writes of what it counted (`details` of a report it filed itself), by detector. */
const COUNTED: Readonly<Record<Exclude<SpamDetector, 'shared_device'>, readonly [RegExp, MessageKey]>> = {
  like_burst: [/^like_burst: ([1-9]\d*) likes of ([1-9]\d*) swipes in one hour$/, 'report.counted.like_burst'],
  copied_messages: [/^copied_messages: the same text in ([1-9]\d*) conversations in 24 hours$/, 'report.counted.copied_messages'],
  early_links: [/^early_links: links or contacts in ([1-9]\d*) new conversations in 24 hours$/, 'report.counted.early_links'],
};

/** What the server counted, in the panel's words; null when its line is another (it is shown as it was written). */
export function countedBy(t: Translate, { detector, details }: Pick<AdminReportDetail, 'detector' | 'details'>): string | null {
  if (!detector || !details) return null;
  if (detector === 'shared_device') {
    const counts = sharedDeviceCounts(details);
    return counts && t('report.sharedDevice', { ...counts });
  }
  const [line, key] = COUNTED[detector];
  const found = line.exec(details);
  return found && t(key, { n: Number(found[1]), of: Number(found[2] ?? 0) });
}

/** When an open complaint should be answered by; null for a closed one. */
export const reportAnswerBy = (report: Pick<AdminReportSummary, 'status' | 'filedAt'>): string | null => (openReport(report) ? new Date(Date.parse(report.filedAt) + REPORT_ANSWER_MS).toISOString() : null);

export interface ReportRow {
  report: AdminReportSummary;
  /** How many more of the list are about the same person. */
  more: number;
}

/** One row a person, in the list's order: the most urgent complaint about them (one of danger, whatever its number), and how many more there are. */
export function rowsByPerson(items: readonly AdminReportSummary[]): ReportRow[] {
  const rows = new Map<string, ReportRow>();
  for (const report of items) {
    const row = rows.get(report.reported.id);
    if (!row) rows.set(report.reported.id, { report, more: 0 });
    else {
      row.more += 1;
      if (isDangerReport(report.reason) && !inDanger(row)) row.report = report;
    }
  }
  return [...rows.values()];
}

/** Where somebody may be in danger comes first, whatever its number. */
export const inDanger = ({ report }: ReportRow) => isDangerReport(report.reason);

/**
 * A complaint decided: it waits its ten seconds and is closed by its own
 * route, with what is done about the person in the same step. `also` are
 * the others about them that close with it. Closed by somebody else
 * meanwhile: that is told, and nothing was done twice. What could not be
 * recorded (the account was erased, the network is gone) is told too, and
 * the complaint is back in its place.
 */
export function decideReport({
  report,
  also = [],
  path,
  body,
  text,
  refusal = false,
  onUndo,
}: {
  report: AdminReportSummary;
  also?: readonly AdminReportSummary[];
  path: string;
  body: unknown;
  text: Wording;
  refusal?: boolean;
  onUndo: () => void;
}): void {
  const covers = [report, ...also].map(reportKey);
  decideLater({
    covers,
    text,
    refusal,
    onUndo,
    send: async () => {
      const closed = new Set([report.id]);
      try {
        const { items, sideEffects } = await apiRequest<Pick<AdminReportPenalty, 'items'> & Partial<AdminReportPenalty>>(path, { method: 'POST', body, keepalive: true });
        for (const item of items) closed.add(item.id);
        if (sideEffects === 'failed') showToast((t) => t('common.sideEffectsLate'), 'info', 6_000);
      } catch (error) {
        const failure = asApiError(error);
        if (failure.reason !== 'already_closed' && failure.code !== 'not_found') throw failure;
        showToast((t) => conflictText(failure, t) ?? t('queue.alreadyDecided'), 'error', 6_000);
      }
      storeClosed(report, closed);
      return covers.filter((key) => !closed.has(key.slice('report:'.length)));
    },
  });
}

/** Takes closed complaints out of the open lists; their pages, the closed list and the person are read again when they are opened. */
function storeClosed(report: AdminReportSummary, closed: ReadonlySet<string>): void {
  for (const view of ['queue', 'mine'] as const) dropFromPages<AdminReportSummary>(queryKeys.reports(view), (it) => !closed.has(it.id));
  void queryClient.invalidateQueries({ queryKey: queryKeys.reports('resolved') });
  for (const id of closed) void queryClient.invalidateQueries({ queryKey: queryKeys.report(id) });
  void queryClient.invalidateQueries({ queryKey: ['user', report.reported.id] });
}

/** How many pages of complaints are on the screen (one, and for a moment two while one gives way to the other). */
let open = 0;

/** Sends the decisions that wait once neither the list nor a complaint is on the screen any more. */
export function useSendOnLeave(): void {
  useEffect(() => {
    open += 1;
    return () => {
      open -= 1;
      // The page that takes this one's place is there right after it.
      queueMicrotask(() => open === 0 && void sendDecisions());
    };
  }, []);
}
