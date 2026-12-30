/**
 * How long the server keeps what the legal pages name: each period with the
 * setting that holds it, the server's own default (test/periods.test.ts holds
 * the two against each other) and the bounds it takes. A period the team
 * changed is given to the build in `PUBLIC_PERIODS`, as
 * `unmatchedDays=14, clipDays=10`, so that no page promises another one.
 */
export interface PeriodRule {
  /** The app_config key (and field) or the place in the deployment the number comes from. */
  setting: string;
  usual: number;
  min: number;
  max: number;
}

export const periodRules = {
  /** Messages and calls, in whole months. */
  messageMonths: { setting: 'partitioned_tables messages', usual: 12, min: 1, max: 120 },
  /** A conversation, after its match ended. */
  unmatchedDays: { setting: 'retention.unmatched_messages_days', usual: 7, min: 1, max: 90 },
  /** A first message, after it was answered. */
  requestDays: { setting: 'retention.message_requests_days', usual: 30, min: 1, max: 365 },
  /** The text of a message that was taken back. */
  unsentHours: { setting: 'retention.unsent_body_hours', usual: 24, min: 1, max: 168 },
  /** A view-once photo nobody opened. */
  viewOnceDays: { setting: 'chat.view_once_days', usual: 14, min: 1, max: 30 },
  /** A sign-in nobody uses. */
  signInDays: { setting: 'auth.session_idle_days', usual: 90, min: 1, max: 365 },
  /** The clip of a face check nobody has decided. */
  clipDays: { setting: 'profile.face_check keep_days', usual: 7, min: 1, max: 30 },
  /** A fault of the app, after it was last seen. */
  crashDays: { setting: 'crash.reports keep_days', usual: 90, min: 7, max: 365 },
  /** What was written and copied for a report, after it was closed. */
  evidenceDays: { setting: 'retention.report_evidence_days', usual: 365, min: 30, max: 3_650 },
  /** The nightly copy of the database. */
  backupDays: { setting: 'BACKUP_KEEP_DAYS', usual: 14, min: 1, max: 3_650 },
} as const satisfies Readonly<Record<string, PeriodRule>>;

export type PeriodName = keyof typeof periodRules;
export type Periods = Readonly<Record<PeriodName, number>>;

export const periodNames = Object.keys(periodRules) as readonly PeriodName[];

/** Reads `name=number` pairs over the usual periods; `refuse` words what is wrong with one. */
export function readPeriods(text: string | undefined, refuse: (problem: string) => Error): Periods {
  const periods: Record<PeriodName, number> = Object.fromEntries(periodNames.map((name) => [name, periodRules[name].usual])) as Record<PeriodName, number>;
  for (const pair of (text ?? '').split(',').map((part) => part.trim())) {
    if (pair === '') continue;
    const [name, number, ...rest] = pair.split('=').map((part) => part.trim());
    if (name === undefined || !Object.hasOwn(periodRules, name)) throw refuse(`"${pair}" names no period (${periodNames.join(', ')})`);
    const { min, max } = periodRules[name as PeriodName];
    const value = number && rest.length === 0 ? Number(number) : Number.NaN;
    if (!Number.isInteger(value) || value < min || value > max) throw refuse(`"${pair}": ${name} is a whole number from ${min} to ${max}`);
    periods[name as PeriodName] = value;
  }
  return periods;
}
