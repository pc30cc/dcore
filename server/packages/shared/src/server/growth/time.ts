/**
 * Wall-clock times in IANA zones, from the runtime's own zone data (ICU):
 * the instant of a local date and minute (a time a DST change skips moves
 * forward; one it repeats is its first occurrence), the local day and
 * minute of an instant, and the end of a quiet window.
 */

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(zone, f);
  }
  return f;
}

/** Whether the runtime knows `zone`. */
export function isTimeZone(zone: string): boolean {
  if (!/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){0,2}$/.test(zone) || zone.length > 64) return false;
  try {
    formatter(zone);
    return true;
  } catch {
    return false;
  }
}

interface WallParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function partsOf(ms: number, zone: string): WallParts {
  const out: Record<string, number> = {};
  for (const part of formatter(zone).formatToParts(new Date(ms))) if (part.type !== 'literal') out[part.type] = Number(part.value);
  return { year: out['year']!, month: out['month']!, day: out['day']!, hour: out['hour']!, minute: out['minute']!, second: out['second']! };
}

/** The zone's offset from UTC at `ms`, in ms (Tehran +3:30 is 12,600,000). */
export function zoneOffsetMs(ms: number, zone: string): number {
  const p = partsOf(ms, zone);
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return wall - (ms - (((ms % 1_000) + 1_000) % 1_000));
}

/** The instant of `date` (`YYYY-MM-DD`) at `minute` after midnight in `zone`. */
export function zonedInstant(date: string, minute: number, zone: string): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const local = Date.UTC(y, m - 1, d, Math.floor(minute / 60), minute % 60);
  const first = zoneOffsetMs(local, zone);
  const candidate = local - first;
  const second = zoneOffsetMs(candidate, zone);
  if (second === first) return candidate;
  const other = local - second;
  const fits = [candidate, other].filter((t) => zoneOffsetMs(t, zone) === local - t);
  // Two fits: the wall time happens twice (the first one); none: it is skipped (the time after the gap).
  return fits.length > 0 ? Math.min(...fits) : Math.max(candidate, other);
}

/** The local date of `ms` in `zone` (`YYYY-MM-DD`). */
export function localDate(ms: number, zone: string): string {
  const p = partsOf(ms, zone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** The local day of `ms` in `zone` as `YYYYMMDD` (the per-person campaign cap's day). */
export function localDayKey(ms: number, zone: string): string {
  return localDate(ms, zone).replaceAll('-', '');
}

/** Minutes after local midnight of `ms` in `zone`. */
export function localMinute(ms: number, zone: string): number {
  const p = partsOf(ms, zone);
  return p.hour * 60 + p.minute;
}

/** The date after `date` (`YYYY-MM-DD`). */
function nextDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/**
 * `ms`, or when it falls inside the local quiet window, the window's end
 * (`end` minutes after midnight) that follows it in `zone`.
 */
export function afterQuiet(ms: number, zone: string, quiet: { start: number; end: number } | null): number {
  if (!quiet || quiet.start === quiet.end) return ms;
  const minute = localMinute(ms, zone);
  const inside = quiet.start < quiet.end ? minute >= quiet.start && minute < quiet.end : minute >= quiet.start || minute < quiet.end;
  if (!inside) return ms;
  const today = localDate(ms, zone);
  const end = zonedInstant(today, quiet.end, zone);
  return end > ms ? end : zonedInstant(nextDate(today), quiet.end, zone);
}
