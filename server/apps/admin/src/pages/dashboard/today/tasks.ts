import { REPORT_ANSWER_HOURS, type AdminStatsLive, type Locale } from '@app/shared';
import { Flag, Image as ImageIcon, LifeBuoy, Scale, ScanFace, Siren, Type, Video, type LucideIcon } from 'lucide-react';
import type { Translate } from '@/i18n/translate';
import { formatNumber } from '@/lib/format';
import type { Place } from '@/lib/sections';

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

/** What waits for somebody on `pages`, the urgent first; a kind with nothing waiting is not named. */
export function tasksOf(queues: AdminStatsLive['queues'], pages: ReadonlySet<string>, t: Translate, locale: Locale): Task[] {
  if (!queues) return [];
  const overdue = queues.overdueReports?.count ?? 0;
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
    { key: 'photos', icon: ImageIcon, path: 'moderation/photos', name: t('today.waits.photos'), hint: t('today.waits.photos.hint'), waits: queues.photos },
    { key: 'videos', icon: Video, path: 'moderation/videos', name: t('today.waits.videos'), hint: t('today.waits.videos.hint'), waits: queues.videos },
    { key: 'faces', icon: ScanFace, path: 'moderation/faces', name: t('today.waits.faces'), hint: t('today.waits.faces.hint'), waits: queues.faces },
    { key: 'texts', icon: Type, path: 'moderation/texts', name: t('today.waits.texts'), hint: t('today.waits.texts.hint'), waits: queues.texts },
    { key: 'appeals', icon: Scale, path: 'moderation/appeals', name: t('today.waits.appeals'), hint: t('today.waits.appeals.hint'), waits: queues.appeals },
    { key: 'tickets', icon: LifeBuoy, path: 'support', name: t('today.waits.tickets'), hint: t('today.waits.tickets.hint'), waits: queues.tickets },
  ];
  return rows.flatMap((row) => (pages.has(row.path) && row.waits && row.waits.count > 0 ? [{ ...row, waits: row.waits }] : []));
}
