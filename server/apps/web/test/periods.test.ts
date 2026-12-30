import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { ADMIN_CONFIG_BOUNDS, appConfigFallbacks } from '@app/shared';
import { describe, expect, it } from 'vitest';
import { deletion } from '../src/content/deletion';
import { sitePages } from '../src/content/pages';
import { periodNames, periodRules, readPeriods, type PeriodName } from '../src/lib/periods';

/**
 * The legal pages against the code: every period they name, as a placeholder
 * or in words, is read from the place that really holds it. A change there
 * makes this file fail until the page says the same.
 */
const repo = path.resolve(import.meta.dirname, '..', '..', '..', '..');
const read = (file: string): string => readFileSync(path.join(repo, file), 'utf8');
const migrationsDir = path.join('server', 'packages', 'db', 'migrations');
const migrations = readdirSync(path.join(repo, migrationsDir))
  .sort()
  .map((file) => read(path.join(migrationsDir, file)))
  .join('\n');

/** The number a migration seeds a setting with. */
function seeded(key: string): number {
  const values = [...migrations.matchAll(new RegExp(`\\('${key.replaceAll('.', '\\.')}',\\s*'(\\d+)'\\)`, 'g'))].map((match) => Number(match[1]));
  expect(values, key).toHaveLength(1);
  return values[0]!;
}

/** The interval a partitioned table keeps its rows for. */
function partitionKeeps(table: string): string {
  const intervals = [...migrations.matchAll(new RegExp(`\\('${table}',\\s*'\\w+',\\s*\\d+,\\s*interval '([^']+)'`, 'g'))].map((match) => match[1]);
  expect(intervals, table).toHaveLength(1);
  return intervals[0]!;
}

describe('the periods of the legal pages', () => {
  it('are the server’s own defaults', () => {
    const fallbacks = appConfigFallbacks as Readonly<Record<string, unknown>>;
    const holds: Record<PeriodName, () => number | undefined> = {
      messageMonths: () => Number(/^(\d+) months$/.exec(partitionKeeps('messages'))?.[1]),
      unmatchedDays: () => seeded('retention.unmatched_messages_days'),
      requestDays: () => seeded('retention.message_requests_days'),
      unsentHours: () => seeded('retention.unsent_body_hours'),
      viewOnceDays: () => seeded('chat.view_once_days'),
      signInDays: () => seeded('auth.session_idle_days'),
      // A setting this server does not have yet says nothing; once it is there, the two have to agree.
      clipDays: () => (fallbacks['profile.face_check'] as { keep_days?: number } | undefined)?.keep_days,
      crashDays: () => (fallbacks['crash.reports'] as { keep_days?: number } | undefined)?.keep_days,
      evidenceDays: () => seeded('retention.report_evidence_days'),
      backupDays: () => Number(/BACKUP_KEEP_DAYS: \$\{BACKUP_KEEP_DAYS:-(\d+)\}/.exec(read('deploy/coolify/docker-compose.yml'))?.[1]),
    };
    for (const name of periodNames) {
      const value = holds[name]();
      if (value !== undefined) expect(value, `${name} (${periodRules[name].setting})`).toBe(periodRules[name].usual);
    }
    // Only a setting of another piece may be missing.
    expect(periodNames.filter((name) => holds[name]() === undefined && name !== 'clipDays' && name !== 'crashDays')).toEqual([]);
  });

  it('take what the panel may set, and no more', () => {
    const { retention, viewOnceDays } = ADMIN_CONFIG_BOUNDS;
    const bounds = (name: PeriodName) => ({ min: periodRules[name].min, max: periodRules[name].max });
    expect(bounds('unmatchedDays')).toEqual(retention['retention.unmatched_messages_days']);
    expect(bounds('requestDays')).toEqual(retention['retention.message_requests_days']);
    expect(bounds('unsentHours')).toEqual(retention['retention.unsent_body_hours']);
    expect(bounds('evidenceDays')).toEqual(retention['retention.report_evidence_days']);
    expect(bounds('viewOnceDays')).toEqual(viewOnceDays);
    for (const name of periodNames) {
      const { usual, min, max } = periodRules[name];
      expect(usual >= min && usual <= max, name).toBe(true);
    }
  });

  it('are read as pairs over the defaults; a wrong name or number stops the build', () => {
    const refuse = (problem: string) => new Error(problem);
    const usual = readPeriods(undefined, refuse);
    expect(usual).toEqual(Object.fromEntries(periodNames.map((name) => [name, periodRules[name].usual])));
    expect(readPeriods(' ', refuse)).toEqual(usual);
    // As the image passes it: the backups' age, then what the deployment adds (nothing, or pairs); the last one wins.
    expect(readPeriods('backupDays=14,', refuse)).toEqual(usual);
    expect(readPeriods('backupDays=30, unmatchedDays = 14 ,clipDays=10', refuse)).toEqual({ ...usual, backupDays: 30, unmatchedDays: 14, clipDays: 10 });
    expect(readPeriods('backupDays=14,backupDays=21', refuse).backupDays).toBe(21);
    for (const bad of ['months=3', 'toString=3', 'unmatchedDays', 'unmatchedDays=', 'unmatchedDays=0', 'unmatchedDays=91', 'unmatchedDays=1.5', 'unmatchedDays=7=8', 'unmatchedDays=seven', '=7']) {
      expect(() => readPeriods(bad, refuse), bad).toThrow();
    }
  });
});

describe('the numbers the privacy page says in words', () => {
  const page = JSON.stringify(sitePages.privacy.content.en);
  const shared = 'server/packages/shared/src/server';

  it.each<[says: string, file: string, code: RegExp]>([
    ['it waits 14 days for an answer', 'server/packages/db/src/queries/requests.ts', /REQUEST_EXPIRY_DAYS = 14;/],
    ['up to 50 before them', `${shared}/chat/jobs.ts`, /EVIDENCE_CONTEXT_MESSAGES = 50;/],
    ['Profile visits, and the exact time you were last here: 30 days.', `${shared}/social/views.ts`, /PROFILE_VIEWS_TTL_SECONDS = 30 \* 86_400;/],
    ['Profile visits, and the exact time you were last here: 30 days.', `${shared}/chat/keys.ts`, /LAST_SEEN_TTL_SECONDS = 30 \* 86_400;/],
    ['for three days in a cache', `${shared}/stats/activity.ts`, /ACTIVE_DAY_TTL_SECONDS = 3 \* 86_400;/],
    ['a wave for 30 days', 'server/apps/worker/src/deck/socialMap.ts', /WAVE_KEEP_DAYS = 30;/],
    ['its record is deleted a month later', 'server/apps/worker/src/queues/maint.ts', /SESSIONS_KEEP_DAYS = 30;/],
    ['A view-once photo: a day after it was opened', `${shared}/chat/viewOnce.ts`, /VIEW_ONCE_CLEAR_DELAY_MS = 24 \* 3_600_000;/],
    ['For a year we keep a code of the number and the phone', 'server/apps/api/src/auth/underAge.ts', /YEAR_SECONDS = 366 \* 86_400;/],
    ['once a week. The link works for a day', `${shared}/accountJobs.ts`, /EXPORT_LINK_TTL_SECONDS = 24 \* 3_600;\s+export const EXPORT_EVERY_SECONDS = 7 \* 86_400;/],
  ])('%s', (says, file, code) => {
    expect(page).toContain(says);
    expect(read(file)).toMatch(code);
  });

  it('a notification on its way: three days at most', () => {
    expect(page).toContain('A notification waiting on our server for your phone: three days at most.');
    // The list a phone asks for its news from, on a server that has one.
    const news = 'server/packages/shared/src/news.ts';
    if (existsSync(path.join(repo, news))) expect(read(news)).toMatch(/NEWS_KEEP_MS = 3 \* 86_400_000;/);
  });

  it('likes and passes: about six weeks', () => {
    expect(page).toContain('Likes and passes: about six weeks.');
    // Weekly partitions, dropped once their newest row is older than this: five to six weeks and a bit.
    expect(partitionKeeps('likes')).toBe('37 days');
  });
});

describe('what stays when an account is deleted', () => {
  // The last definition is the one that runs.
  const purge = [...migrations.matchAll(/CREATE OR REPLACE FUNCTION account_purge\(.*?\n\$\$;/gs)].at(-1)?.[0] ?? '';
  const kept = (sections: readonly { heading: string; list?: readonly string[] | undefined }[], heading: string) =>
    sections.find((section) => section.heading === heading)?.list?.join('\n') ?? '';
  const privacy = kept(sitePages.privacy.content.en.sections, 'What has no end date yet');
  const deletionPage = kept(deletion.en.sections, 'What is kept, and why');

  it.each<[table: string, privacySays: string, deletionSays: string]>([
    ['store_purchases', 'Purchases, so that', 'Purchase records'],
    ['reports', 'Reports about someone', 'Reports,'],
    ['moderation_actions', 'our decisions', 'moderation decisions'],
    ['device_bans', 'A ban keeps a code of the number and the phone', 'A ban keeps only a protected form'],
    ['user_consents', 'Which version of these texts you agreed to', 'Which version of our texts you agreed to'],
    ['users', 'An empty record that the account existed', 'An empty record that the account existed'],
    ['referrals', 'whose invitation it came with', 'whose invitation it came with'],
  ])('%s is on both pages', (table, privacySays, deletionSays) => {
    expect(purge).toContain('DELETE FROM profiles WHERE user_id = p_user;');
    expect(migrations).toMatch(new RegExp(`CREATE TABLE (IF NOT EXISTS )?${table} \\(`));
    expect(purge).not.toMatch(new RegExp(`DELETE FROM ${table}\\b`));
    expect(privacy).toContain(privacySays);
    expect(deletionPage).toContain(deletionSays);
  });

  it('a report copies the texts of the profile it is about, and the line on reports says so', () => {
    const snapshot = [...migrations.matchAll(/CREATE OR REPLACE FUNCTION report_profile_snapshot\(.*?;\n/gs)].at(-1)?.[0] ?? '';
    for (const part of ["'about', p.about", "'prompts'", "'opener'"]) expect(snapshot).toContain(part);
    expect(kept(sitePages.privacy.content.en.sections, 'How long we keep it')).toContain('the texts of their profile at that moment');
  });
});
