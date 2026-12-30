import { REPORT_ANSWER_HOURS, type AdminStatsLive, type Locale } from '@app/shared';
import { Flag, Image as ImageIcon, LifeBuoy, Scale, ScanFace, Siren, Type, Video, type LucideIcon } from 'lucide-react';
import type { Translate } from '@/i18n/translate';
import { formatNumber } from '@/lib/format';
import type { Place } from '@/lib/sections';
import { formatDue } from '@/lib/support';

/** One kind of work that waits. */
export interface Task {
  key: string;
  icon: LucideIcon;
  /** The page that deals with it. */
  path: string;
  name: string;
  hint: string;
  waits: { count: number; more: boolean };
  urgent?: boolean;
}

/** The pages where waiting work is done. */
const WORK_PAGES: readonly string[] = ['moderation/reports', 'moderation/photos', 'moderation/videos', 'moderation/faces', 'moderation/texts', 'moderation/appeals', 'support'];

/** The pages of that work that these places hold: what an admin cannot do anything about is not theirs to read on the first page. */
export function workPagesOf(places: readonly Place[]): ReadonlySet<string> {
  const open = new Set(places.flatMap((place) => place.sections.map((section) => section.path)));
  return new Set(WORK_PAGES.filter((path) => open.has(path)));
}

/** How long the oldest photo has waited, in the words of its queue, once that is longer than the alert allows it; null before. */
function photosLate({ queues, at }: AdminStatsLive, locale: Locale): string | null {
  const wait = queues?.photoWait;
  if (!wait?.since || wait.alertMinutes === 0) return null;
  const waited = Date.parse(at) - Date.parse(wait.since);
  return waited > wait.alertMinutes * 60_000 ? formatDue(waited, locale, { minutes: false }) : null;
}

/** What is judged of a new person. Two of these waiting are mostly the same people: they are looked at once, with everything of theirs. */
const OF_A_PERSON = ['photos', 'videos', 'faces', 'texts'] as const;

/** What waits for somebody on `pages`, the urgent first; a kind with nothing waiting is not named. */
export function tasksOf(live: AdminStatsLive | undefined, pages: ReadonlySet<string>, t: Translate, locale: Locale): Task[] {
  const queues = live?.queues;
  if (!queues) return [];
  const overdue = queues.overdueReports?.count ?? 0;
  const late = photosLate(live, locale);
  const together = OF_A_PERSON.filter((kind) => (queues[kind]?.count ?? 0) > 0).length > 1;
  const calm = { count: Math.max(0, queues.reports.count - queues.urgentReports.count), more: queues.reports.more };
  const rows: (Omit<Task, 'waits'> & { waits: Task['waits'] | null | undefined })[] = [
    { key: 'urgent', icon: Siren, path: 'moderation/reports', name: t('today.waits.urgent'), hint: t('today.waits.urgent.hint'), waits: queues.urgentReports, urgent: true },
    {
      key: 'reports',
      icon: Flag,
      path: 'moderation/reports',
      name: t('today.waits.reports'),
      hint: overdue > 0 ? t('today.waits.reports.late', { n: overdue, hours: formatNumber(REPORT_ANSWER_HOURS, locale) }) : t('today.waits.reports.hint'),
      waits: calm,
    },
    {
      key: 'photos',
      icon: ImageIcon,
      path: 'moderation/photos',
      name: t('today.waits.photos'),
      hint: late !== null ? t('today.waits.photos.late', { time: late }) : t(together ? 'today.waits.photos.people' : 'today.waits.photos.hint'),
      waits: queues.photos,
    },
    { key: 'videos', icon: Video, path: 'moderation/videos', name: t('today.waits.videos'), hint: t('today.waits.videos.hint'), waits: queues.videos },
    { key: 'faces', icon: ScanFace, path: 'moderation/faces', name: t('today.waits.faces'), hint: t('today.waits.faces.hint'), waits: queues.faces },
    { key: 'texts', icon: Type, path: 'moderation/texts', name: t('today.waits.texts'), hint: t('today.waits.texts.hint'), waits: queues.texts },
    { key: 'appeals', icon: Scale, path: 'moderation/appeals', name: t('today.waits.appeals'), hint: t('today.waits.appeals.hint'), waits: queues.appeals },
    { key: 'tickets', icon: LifeBuoy, path: 'support', name: t('today.waits.tickets'), hint: t('today.waits.tickets.hint'), waits: queues.tickets },
  ];
  return rows.flatMap((row) => {
    if (!pages.has(row.path) || !row.waits || row.waits.count === 0) return [];
    return [{ ...row, path: row.key === 'photos' && together ? 'moderation/people' : row.path, waits: row.waits }];
  });
}
