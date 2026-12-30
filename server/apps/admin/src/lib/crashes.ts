import {
  CRASH_BUILD_MAX,
  crashKind,
  isCrashScreen,
  type AdminCrashDetail,
  type AdminCrashFault,
  type AdminCrashSample,
  type AdminCrashSolved,
  type AdminCrashesPage,
  type CrashFaultState,
  type CrashKind,
  type Locale,
} from '@app/shared';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { MessageKey } from '@/i18n/messages';
import type { Translate } from '@/i18n/translate';
import { apiRequest } from './api';
import { inDigitsOf } from './appConfigForm';
import { asciiDigits } from './format';
import { queryClient } from './queries';

/**
 * The app's crashes: the faults of the newest build first (`?state=`,
 * `?kind=`, `?build=` in the page's address), one fault with where it
 * happens and its newest stacks, and the build it is said to be solved in.
 * Nothing on these pages is about a person: a report holds the program's
 * own names and the phone's model.
 */

export type CrashListState = 'open' | 'solved' | 'all';

export interface CrashFilter {
  state: CrashListState;
  kind: CrashKind | null;
  build: number | null;
}

export const crashListStates: readonly CrashListState[] = ['open', 'solved', 'all'];
export const crashKinds: readonly CrashKind[] = crashKind.names;

const PAGE = 25;

export const crashKeys = {
  all: ['crashes'] as const,
  list: (filter: CrashFilter) => ['crashes', 'list', filter.state, filter.kind ?? '', filter.build ?? 0] as const,
  one: (id: string) => ['crashes', 'one', id] as const,
};

/** The list's filter as its address says it; a word it does not know is no filter. */
export function crashFilterOf(params: URLSearchParams): CrashFilter {
  const state = params.get('state');
  const kind = params.get('kind');
  return {
    state: crashListStates.find((known) => known === state) ?? 'open',
    kind: crashKinds.find((known) => known === kind) ?? null,
    build: buildOf(params.get('build') ?? ''),
  };
}

export function crashFilterParams(filter: CrashFilter): Record<string, string> {
  return {
    ...(filter.state === 'open' ? {} : { state: filter.state }),
    ...(filter.kind === null ? {} : { kind: filter.kind }),
    ...(filter.build === null ? {} : { build: String(filter.build) }),
  };
}

/** A build's number as typed (Persian digits count); null: none. */
export function buildOf(value: string): number | null {
  const digits = asciiDigits(value.trim());
  if (!/^[1-9][0-9]{0,9}$/.test(digits)) return null;
  const build = Number(digits);
  return build <= CRASH_BUILD_MAX ? build : null;
}

export const crashIdValid = (id: string): boolean => /^[1-9][0-9]{0,18}$/.test(id);

export function useCrashes(filter: CrashFilter) {
  return useInfiniteQuery({
    queryKey: crashKeys.list(filter),
    initialPageParam: null as string | null,
    getNextPageParam: (last: AdminCrashesPage) => last.nextCursor,
    // Another filter keeps the figures and the rows on screen until its own answer is there.
    placeholderData: keepPreviousData,
    queryFn: ({ pageParam, signal }) => {
      const query = new URLSearchParams({ state: filter.state, limit: String(PAGE) });
      if (filter.kind) query.set('kind', filter.kind);
      if (filter.build !== null) query.set('build', String(filter.build));
      if (pageParam) query.set('cursor', pageParam);
      return apiRequest<AdminCrashesPage>(`/v1/admin/system/crashes?${query.toString()}`, { signal });
    },
  });
}

export function useCrash(id: string) {
  return useQuery({
    queryKey: crashKeys.one(id),
    enabled: crashIdValid(id),
    queryFn: ({ signal }) => apiRequest<AdminCrashDetail>(`/v1/admin/system/crashes/${id}`, { signal }),
  });
}

/** Says a fault is solved in `build` (null: open again), then reads the pages that show it. */
export async function solveCrash(id: string, build: number | null): Promise<AdminCrashFault> {
  const { fault } = await apiRequest<AdminCrashSolved>(`/v1/admin/system/crashes/${id}/solved`, { method: 'PUT', body: { build } });
  await queryClient.invalidateQueries({ queryKey: crashKeys.all });
  return fault;
}

// ─── In words ───────────────────────────────────────────────────────────────

export const crashListStateText: Readonly<Record<CrashListState, MessageKey>> = {
  open: 'crashes.filter.state.open',
  solved: 'crashes.filter.state.solved',
  all: 'crashes.filter.state.all',
};

export const crashKindText: Readonly<Record<CrashKind, MessageKey>> = {
  crash: 'crashes.kind.crash',
  anr: 'crashes.kind.anr',
  native: 'crashes.kind.native',
  memory: 'crashes.kind.memory',
};

export const crashStateText: Readonly<Record<CrashFaultState, MessageKey>> = {
  open: 'crashes.state.open',
  returned: 'crashes.state.returned',
  solved: 'crashes.state.solved',
};
export const crashStateTone: Readonly<Record<CrashFaultState, 'outline' | 'warning' | 'success'>> = { open: 'outline', returned: 'warning', solved: 'success' };

/** A class without its package (`java.lang.IllegalStateException`: `IllegalStateException`). */
export const shortClass = (name: string): string => name.slice(name.lastIndexOf('.') + 1);

/** What a fault is called: its error's class (code), else what happened (words). */
export function crashName(fault: Pick<AdminCrashFault, 'kind' | 'error'>, t: Translate): { text: string; code: boolean } {
  return fault.error === null ? { text: t(crashKindText[fault.kind]), code: false } : { text: shortClass(fault.error), code: true };
}

/** Where a fault is, as the list shows it: its frame (code), its screen (`Conversation`), or null. */
export function crashPlace(fault: Pick<AdminCrashFault, 'place'>, t: Translate): { text: string; code: boolean } | null {
  if (fault.place === null) return null;
  return isCrashScreen(fault.place) ? { text: t('crashes.onScreen', { screen: fault.place }), code: false } : { text: fault.place, code: true };
}

/** A build as people name it, in the panel's digits: `1.4.2 (42)`. Its name may be missing, or be the number itself. */
export function buildText(build: number, name: string | null | undefined, locale: Locale): string {
  return inDigitsOf(name && name !== String(build) ? `${name} (${build})` : String(build), locale);
}

/** The name of the CSV of the days' reports: `crashes-<from>-<to>.csv`, one fault's `crash-<id>-<from>-<to>.csv`. */
export const crashDaysCsv = (days: readonly { day: string }[], fault?: string): string => [fault === undefined ? 'crashes' : `crash-${fault}`, days[0]?.day, days.at(-1)?.day].join('-') + '.csv';

/** What a developer pastes into an issue: the kind and the build, the phone and the screen, then the stack. */
export function crashCopy(fault: Pick<AdminCrashDetail, 'kind'>, sample: AdminCrashSample, stack: string): string {
  const phone = [sample.phone, sample.android === null ? null : `Android ${sample.android}`, sample.screen].filter((part) => part !== null);
  return [`${fault.kind}, build ${buildText(sample.build, sample.buildName, 'en')}`, ...(phone.length > 0 ? [phone.join(', ')] : []), '', stack].join('\n');
}
