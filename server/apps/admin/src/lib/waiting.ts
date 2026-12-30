import type { AdminStatsLive, Locale } from '@app/shared';
import { useMemo } from 'react';
import { formatNumber } from './format';
import type { Place } from './sections';
import { can } from './session';
import { useStatsLive } from './stats';
import { useSession } from './useSession';

/** What waits for somebody on a page of the panel. */
export interface Waiting {
  count: number;
  /** The server stops counting at a number of its own: there are more than `count`. */
  more: boolean;
  /** Something among them does not wait for its turn (a person at risk, an answer past its time). */
  urgent: boolean;
}

type Counted = { count: number; more: boolean } | null | undefined;

/** What waits, by the path of the page that deals with it; a page with nothing waiting is not named. */
export function waitingIn(live: AdminStatsLive | undefined): ReadonlyMap<string, Waiting> {
  const found = new Map<string, Waiting>();
  const queues = live?.queues;
  if (!queues) return found;
  const add = (path: string, counted: Counted, urgent = false) => {
    if (counted && counted.count > 0) found.set(path, { count: counted.count, more: counted.more, urgent });
  };
  add('moderation/photos', queues.photos);
  add('moderation/videos', queues.videos);
  add('moderation/faces', queues.faces);
  add('moderation/texts', queues.texts);
  add('moderation/reports', queues.reports, queues.urgentReports.count > 0 || (queues.overdueReports?.count ?? 0) > 0);
  add('moderation/appeals', queues.appeals);
  add('support', queues.tickets);
  return found;
}

/** What waits in a whole place; null when nothing does. */
export function waitingOf(place: Place, waiting: ReadonlyMap<string, Waiting>): Waiting | null {
  const parts = place.sections.flatMap(({ path }) => waiting.get(path) ?? []);
  if (parts.length === 0) return null;
  return { count: parts.reduce((sum, part) => sum + part.count, 0), more: parts.some((part) => part.more), urgent: parts.some((part) => part.urgent) };
}

/** The most a small number beside a name says. */
const MOST = 99;

/** The number in a pill: as it is, «۹۹+» past that. */
export function waitingNumber({ count, more }: Waiting, locale: Locale): string {
  if (count > MOST) return `${formatNumber(MOST, locale)}+`;
  return more ? `${formatNumber(count, locale)}+` : formatNumber(count, locale);
}

const NOTHING: ReadonlyMap<string, Waiting> = new Map();

/** What waits now, for the menu's numbers (asked only for an admin who may see the figures). */
export function useWaiting(): ReadonlyMap<string, Waiting> {
  const { me } = useSession();
  const live = useStatsLive(can(me, 'dashboard.read'));
  return useMemo(() => (live.data ? waitingIn(live.data) : NOTHING), [live.data]);
}
