import { addDays, zonedDate, zonedDayStart } from '@app/shared';

/**
 * How long a switch that is being published stays as it is: always, or
 * until a moment of Tehran's, after which the app's own value counts again.
 */
export type Ending = { mode: 'always' } | { mode: 'midnight' } | { mode: 'at'; /** `YYYY-MM-DD` */ day: string; /** `HH:MM` */ time: string };

export const endings = ['always', 'midnight', 'at'] as const satisfies readonly Ending['mode'][];

/** The half hours of a day, as they are kept. */
export const halfHours: readonly string[] = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 === 0 ? '00' : '30'}`);

/** What a way of ending starts with: a day and a time that can be taken as they are, tomorrow at nine. */
export function endingOf(mode: Ending['mode'], nowMs: number): Ending {
  return mode === 'at' ? { mode, day: addDays(zonedDate(nowMs), 1), time: '09:00' } : { mode };
}

/** The moment it ends (epoch ms; null: never), or why there is none: something is not chosen yet, or it has passed. */
export function endOf(ending: Ending, nowMs: number): number | null | 'missing' | 'past' {
  if (ending.mode === 'always') return null;
  if (ending.mode === 'midnight') return zonedDayStart(addDays(zonedDate(nowMs), 1));
  const [hour, minute] = ending.time.split(':').map(Number);
  if (ending.day === '' || hour === undefined || minute === undefined) return 'missing';
  const at = zonedDayStart(ending.day) + (hour * 60 + minute) * 60_000;
  return at > nowMs ? at : 'past';
}
