import { describe, expect, it } from 'vitest';
import { csvText } from '../src/lib/csv';
import { factsOf, listOf } from '../src/lib/format';
import {
  addMicros,
  apiCsvName,
  apiReading,
  axisTicks,
  bucketDays,
  cohortLines,
  cohortTable,
  csvName,
  formatCount,
  formatDayCount,
  formatErrorShare,
  formatMoney,
  formatMs,
  formatPercent,
  formatRatio,
  formatSpan,
  formatStatsDay,
  formatStatsMonth,
  formatStatsSpan,
  formatShareTick,
  formatUnitsShort,
  formatUnitsTick,
  mergeLines,
  microsToUnits,
  monthlyChurn,
  niceTicks,
  rangeDaysOf,
  statsCellText,
  statsCsvHead,
  statsCsvRows,
  statsRange,
  subMicros,
} from '../src/lib/stats';

/** The statistics pages' helpers: ranges, money, cohorts, weeks, words and CSV. */

describe('ranges', () => {
  it('end yesterday (UTC) and span the asked days', () => {
    expect(statsRange(30, Date.parse('2026-11-27T00:30:00Z'))).toEqual({ from: '2026-10-28', to: '2026-11-26' });
    expect(statsRange(7, Date.parse('2026-01-01T23:59:00Z'))).toEqual({ from: '2025-12-25', to: '2025-12-31' });
  });

  it('come from the address only when offered', () => {
    expect(rangeDaysOf('90')).toBe(90);
    expect(rangeDaysOf('365')).toBe(365);
    for (const value of [null, '', '12', '30abc', '-7']) expect(rangeDaysOf(value)).toBe(30);
  });
});

describe('money', () => {
  it('turns decimal micros into exact units', () => {
    expect(microsToUnits('12345670')).toBe('12.34567');
    expect(microsToUnits('0')).toBe('0');
    expect(microsToUnits('990000')).toBe('0.99');
    expect(microsToUnits('-1500000')).toBe('-1.5');
    expect(microsToUnits('9223372036854775807')).toBe('9223372036854.775807');
  });

  it('adds and subtracts without float rounding', () => {
    expect(addMicros('9007199254740993', '1')).toBe('9007199254740994');
    expect(subMicros('100', '250')).toBe('-150');
  });

  it('writes an amount in its own currency, never converted, in the panel’s digits', () => {
    expect(formatMoney('312470000', 'USD', 'en')).toBe('$312.47');
    expect(formatMoney('312470000', 'USD', 'fa')).toContain('۳۱۲٫۴۷');
    // An amount past 2^53 micros keeps every unit digit.
    expect(formatMoney('123456789012345678', 'USD', 'en')).toBe('$123,456,789,012.35');
  });
});

describe('churn', () => {
  const day = (i: number) => `2026-11-${String(i + 1).padStart(2, '0')}`;

  it('is per 30 days: the ended ones over the snapshot days ÷ the average active, scaled', () => {
    const subscriptions = Array.from({ length: 10 }, (_, i) => ({ day: day(i), active: 500 + i * 10, renewing: 400 }));
    const churn = Array.from({ length: 12 }, (_, i) => ({ day: day(i), ended: 2, cancelled: 1 }));
    // 10 snapshot days, 20 ended, average 545: 20 / 545 × 3.
    const { ended, rate } = monthlyChurn({ subscriptions, churn });
    expect(ended).toBe(20);
    expect(rate).toBeCloseTo((20 / 545) * 3, 10);
  });

  it('is not given with less than a week of snapshots', () => {
    const subscriptions = Array.from({ length: 6 }, (_, i) => ({ day: day(i), active: 500, renewing: 400 }));
    expect(monthlyChurn({ subscriptions, churn: [{ day: day(0), ended: 3, cancelled: 0 }] })).toEqual({ ended: 3, rate: null });
    expect(monthlyChurn({ subscriptions: [], churn: [] })).toEqual({ ended: 0, rate: null });
  });
});

describe('cohorts', () => {
  const lines = cohortLines(
    [
      { day: '2026-11-01', signups: 100, d1: 40, d7: 20 },
      { day: '2026-11-02', signups: 300, d1: 90, d7: null },
    ],
    (c) => [c.d1, c.d7],
  );

  it('average each measure over the cohorts it reached, weighted by sign-ups', () => {
    const average = mergeLines('', lines);
    expect(average.signups).toBe(400);
    expect(average.cells[0]).toEqual({ reached: 130, base: 400 });
    // Day 7 measured for the first cohort only.
    expect(average.cells[1]).toEqual({ reached: 20, base: 100 });
    expect(mergeLines('', cohortLines([{ day: 'x', signups: 5, d: null }], (c) => [c.d])).cells).toEqual([null]);
  });

  it('list days newest first, and past a month weeks counted back from the newest day (only the oldest short)', () => {
    expect(cohortTable(lines).map((line) => line.day)).toEqual(['2026-11-02', '2026-11-01']);
    const many = cohortLines(
      Array.from({ length: 40 }, (_, i) => ({ day: `d${String(i).padStart(2, '0')}`, signups: 10, d1: 1 })),
      (c) => [c.d1],
    );
    const weeks = cohortTable(many);
    expect(weeks).toHaveLength(6);
    // The newest week is whole (d33-d39); the 5 days left over are the oldest line.
    expect(weeks[0]).toEqual({ day: 'd33', signups: 70, cells: [{ reached: 7, base: 70 }] });
    expect(weeks.slice(0, -1).every((week) => week.signups === 70)).toBe(true);
    expect(weeks.at(-1)).toEqual({ day: 'd00', signups: 50, cells: [{ reached: 5, base: 50 }] });
  });
});

describe('weeks of a long chart', () => {
  it('sum each week’s known values, counted back from the last day', () => {
    const days = Array.from({ length: 10 }, (_, i) => `d${i}`);
    expect(bucketDays(days, [[1, 2, 3, null, 5, 6, 7, 8, null, 10]], 7)).toEqual({
      days: ['d0', 'd3'],
      spans: [
        { from: 'd0', to: 'd2', days: 3 },
        { from: 'd3', to: 'd9', days: 7 },
      ],
      series: [[6, 36]],
    });
    expect(bucketDays(['a'], [[null]], 7)).toEqual({ days: ['a'], spans: [{ from: 'a', to: 'a', days: 1 }], series: [[null]] });
    expect(bucketDays(['a', 'b'], [[1, 2]], 1)).toEqual({
      days: ['a', 'b'],
      spans: [
        { from: 'a', to: 'a', days: 1 },
        { from: 'b', to: 'b', days: 1 },
      ],
      series: [[1, 2]],
    });
  });

  it('never end on a short week: 30 days are 2 + 4 × 7, the 2 days oldest', () => {
    const days = Array.from({ length: 30 }, (_, i) => new Date(Date.UTC(2026, 9, 28 + i)).toISOString().slice(0, 10));
    const { spans, series } = bucketDays(days, [days.map(() => 10)], 7);
    expect(spans.map((span) => span.days)).toEqual([2, 7, 7, 7, 7]);
    expect(spans.at(-1)).toEqual({ from: '2026-11-20', to: '2026-11-26', days: 7 });
    expect(spans[0]).toEqual({ from: '2026-10-28', to: '2026-10-29', days: 2 });
    expect(series[0]).toEqual([20, 70, 70, 70, 70]);
    // 90 and 365 days: only the oldest group is short, and the groups cover every day once.
    for (const [count, size] of [
      [90, 7],
      [365, 7],
      [365, 21],
    ] as const) {
      const long = Array.from({ length: count }, (_, i) => `d${i}`);
      const grouped = bucketDays(long, [long.map(() => 1)], size).spans;
      expect(grouped.slice(1).every((span) => span.days === size), `${count}/${size}`).toBe(true);
      expect(grouped.reduce((sum, span) => sum + span.days, 0)).toBe(count);
      expect(grouped.at(-1)!.to).toBe(`d${count - 1}`);
    }
  });

  it('name a group by its span, in the panel’s calendar', () => {
    // Intl spaces the dash with thin spaces: compared as plain spaces.
    const plain = (text: string) => text.replace(/\s/g, ' ');
    expect(plain(formatStatsSpan('2026-11-20', '2026-11-26', 'en'))).toBe('Nov 20 – 26, 2026');
    expect(plain(formatStatsSpan('2026-11-20', '2026-11-26', 'fa'))).toBe('۲۹ آبان تا ۵ آذر ۱۴۰۵');
    expect(plain(formatStatsSpan('2026-10-28', '2026-10-28', 'en'))).toBe('Oct 28, 2026');
    expect(formatDayCount(2, 'en')).toBe('2 days');
    expect(formatDayCount(1, 'en')).toBe('1 day');
    expect(formatDayCount(2, 'fa')).toBe('۲ روز');
    expect(formatDayCount(2, 'tr')).toBe('2 gün');
  });
});

describe('words', () => {
  it('write a UTC day in the panel’s calendar, whatever the browser’s zone', () => {
    expect(formatStatsDay('2026-11-26', 'en')).toBe('Nov 26, 2026');
    expect(formatStatsDay('2026-11-26', 'fa', 'short')).toBe('۵ آذر');
    expect(formatStatsDay('2026-11-26', 'en', 'month')).toBe('Nov 2026');
  });

  it('label a Gregorian month by its name in a Gregorian calendar and by its exact days in another, its CSV cell ISO', () => {
    const plain = (text: string) => text.replace(/\s/g, ' ');
    expect(formatStatsMonth('2026-11-01', 'en')).toBe('Nov 2026');
    expect(formatStatsMonth('2026-11-01', 'tr')).toBe(formatStatsDay('2026-11-01', 'tr', 'month'));
    // «آبان ۱۴۰۵» would name 23 Oct to 21 Nov: the row is 1 to 30 Nov.
    expect(plain(formatStatsMonth('2026-11-01', 'fa'))).toBe('۱۰ آبان تا ۹ آذر ۱۴۰۵');
    expect(plain(formatStatsMonth('2026-02-01', 'fa'))).toBe('۱۲ بهمن تا ۹ اسفند ۱۴۰۴');
    expect(plain(formatStatsMonth('2026-12-01', 'fa'))).toBe('۱۰ آذر تا ۱۰ دی ۱۴۰۵');
    const table = { columns: [{ label: 'Month', kind: 'month' as const }], rows: [['2026-11-01']] };
    expect(statsCellText('2026-11-01', table.columns[0]!, 'en')).toBe('Nov 2026');
    expect(plain(statsCellText('2026-11-01', table.columns[0]!, 'fa'))).toBe('۱۰ آبان تا ۹ آذر ۱۴۰۵');
    expect(statsCsvRows(table)).toEqual([['2026-11-01']]);
  });

  it('write shares and lengths of time in the largest unit that fits', () => {
    expect(formatPercent(0.4125, 'en')).toBe('41.3%');
    expect(formatSpan(45, 'en')).toBe('45 sec');
    expect(formatSpan(2100, 'en')).toBe('35 min');
    expect(formatSpan(5400, 'en')).toBe('1.5 hr');
    expect(formatSpan(259_200, 'en')).toBe('3 days');
  });

  it('give an axis clean ticks from 0', () => {
    expect(niceTicks(9)).toEqual([0, 2.5, 5, 7.5, 10]);
    expect(niceTicks(1873)).toEqual([0, 500, 1000, 1500, 2000]);
    expect(niceTicks(0)).toEqual([0, 0.25, 0.5, 0.75, 1]);
  });

  it('give a count axis whole steps only, each label once', () => {
    const count = (value: number) => formatCount(value, 'en');
    // The fractional steps a top of 1 had: their labels read 0, 0, 1, 1, 1.
    expect(niceTicks(1).map(count)).toEqual(['0', '0', '1', '1', '1']);
    expect(niceTicks(1, true)).toEqual([0, 1]);
    expect(niceTicks(0, true)).toEqual([0, 1]);
    expect(niceTicks(0.4, true)).toEqual([0, 1]);
    expect(niceTicks(2, true)).toEqual([0, 1, 2]);
    expect(niceTicks(3, true)).toEqual([0, 1, 2, 3]);
    expect(niceTicks(4, true)).toEqual([0, 1, 2, 3, 4]);
    expect(niceTicks(7, true)).toEqual([0, 2, 4, 6, 8]);
    // No step of 2.5: 9 reads 0, 5, 10 (not 0, 2.5, 5, 7.5, 10).
    expect(niceTicks(9, true)).toEqual([0, 5, 10]);
    expect(niceTicks(100, true)).toEqual([0, 25, 50, 75, 100]);
    expect(niceTicks(1873, true)).toEqual([0, 500, 1000, 1500, 2000]);
    expect(niceTicks(48_000, true)).toEqual([0, 20_000, 40_000, 60_000]);
    for (let max = 0; max <= 5000; max += 1) {
      const ticks = niceTicks(max, true);
      expect(ticks.every((tick) => Number.isInteger(tick)), `${max}`).toBe(true);
      expect(ticks.length, `${max}`).toBeGreaterThanOrEqual(2);
      expect(ticks.length, `${max}`).toBeLessThanOrEqual(5);
      expect(ticks.at(-1)!, `${max}`).toBeGreaterThanOrEqual(max);
      for (const locale of ['en', 'fa', 'tr'] as const) {
        const texts = ticks.map((tick) => formatCount(tick, locale));
        expect(new Set(texts).size, `${locale} ${max}: ${texts.join(' ')}`).toBe(texts.length);
      }
    }
    expect(axisTicks(1, count, true)).toEqual({ ticks: [0, 1], texts: ['0', '1'] });
    expect(axisTicks(3, (value) => formatCount(value, 'fa'), true).texts).toEqual(['۰', '۱', '۲', '۳']);
  });

  it('keep fractional steps for money and shares, each label as exact as its tick', () => {
    const usd = (value: number) => formatUnitsTick(value, 'USD', 'en');
    expect(axisTicks(9, usd)).toEqual({ ticks: [0, 2.5, 5, 7.5, 10], texts: ['$0', '$2.5', '$5', '$7.5', '$10'] });
    expect(axisTicks(1.75, usd)).toEqual({ ticks: [0, 0.5, 1, 1.5, 2], texts: ['$0', '$0.5', '$1', '$1.5', '$2'] });
    // The readout's short amount rounds 0.25 to "$0.3"; the axis keeps the tick's digits.
    expect(formatUnitsShort(0.25, 'USD', 'en')).toBe('$0.3');
    expect(axisTicks(1, usd).texts).toEqual(['$0', '$0.25', '$0.5', '$0.75', '$1']);
    expect(axisTicks(41_000, usd).texts).toEqual(['$0', '$20K', '$40K', '$60K', '$80K']);
    expect(axisTicks(0.0004, (value) => formatShareTick(value, 'en')).texts).toEqual(['0%', '0.01%', '0.02%', '0.03%', '0.04%']);
    expect(axisTicks(0.009, (value) => formatShareTick(value, 'fa')).texts).toEqual(['۰٪', '۰٫۲۵٪', '۰٫۵٪', '۰٫۷۵٪', '۱٪']);
  });

  it('thin an axis whose formatter would show a label twice: every other tick, then the ends', () => {
    // A failure rate of 0.2 % at one place: steps of 0.05 % read 0.1 % and 0.2 % twice.
    const share = (value: number) => formatPercent(value, 'en');
    expect(niceTicks(0.002).map(share)).toEqual(['0%', '0.1%', '0.1%', '0.2%', '0.2%']);
    expect(axisTicks(0.002, share).texts).toEqual(['0%', '0.1%', '0.2%']);
    expect(axisTicks(0.002, share).ticks.at(-1)).toBeCloseTo(0.002, 12);
    const tenths = (value: number) => new Intl.NumberFormat('en', { maximumFractionDigits: 1 }).format(value);
    // 0, 0.0025, 0.005, 0.0075, 0.01 at one place: 0, 0, 0, 0, 0 → the ends 0 and 0 (the top kept for the scale).
    expect(axisTicks(0.01, tenths).ticks).toEqual([0, 0.01]);
  });
});

describe('a card’s table and CSV', () => {
  const table = {
    columns: [
      { label: 'Day', kind: 'day' as const },
      { label: 'Place', kind: 'text' as const },
      { label: 'Women', kind: 'count' as const },
      { label: 'Share', kind: 'percent' as const },
      { label: 'Gross', kind: 'money' as const, currency: 'USD' },
    ],
    rows: [['2026-11-26', '=HYPERLINK("x")', '<5', 0.123456, '7990000']],
  };

  it('shows each cell as the page writes it', () => {
    expect(table.rows[0]!.map((value, i) => statsCellText(value, table.columns[i]!, 'en'))).toEqual(['Nov 26, 2026', '=HYPERLINK("x")', '<5', '12.3%', '$7.99']);
    expect(statsCellText(null, table.columns[2]!, 'en')).toBe('—');
  });

  it('keeps rials in the file, where the page says toman, and names them in the column', () => {
    const sales = { columns: [{ label: 'فروش', kind: 'money' as const, currency: 'IRR' }], rows: [['890000000000']] };
    expect(statsCellText(sales.rows[0]![0]!, sales.columns[0]!, 'fa')).toContain('۸۹٬۰۰۰');
    expect(csvText(statsCsvHead(sales, 'fa'), statsCsvRows(sales))).toBe('فروش (ریال)\r\n890000\r\n');
  });

  it('writes plain values: ISO days, ratios to 4 places, amounts in units, text a spreadsheet cannot run', () => {
    expect(csvText(statsCsvHead(table, 'en'), statsCsvRows(table))).toBe(`Day,Place,Women,Share,Gross (USD)\r\n2026-11-26,"'=HYPERLINK(""x"")",<5,0.1235,7.99\r\n`);
    expect(csvText(['a'], [['+1'], ['-x'], ['@y'], ['\tz'], ['ok, fine'], [null], [3]])).toBe(`a\r\n'+1\r\n'-x\r\n'@y\r\n'\tz\r\n"ok, fine"\r\n\r\n3\r\n`);
    expect(csvName('revenue', { from: '2026-11-01', to: '2026-11-26' }, 'USD')).toBe('stats-revenue-USD-2026-11-01-2026-11-26.csv');
  });
});

describe('mixed-direction facts and ratios', () => {
  it('isolates each fact when asked, so a Latin key keeps its place before Persian digits; the CSV drops the isolates', () => {
    expect(factsOf(['premium', '۳ ماه'], 'fa', true)).toBe('\u2068premium\u2069، \u2068۳ ماه\u2069');
    expect(factsOf(['premium', '3 months'], 'en')).toBe('premium, 3 months');
    const table = { columns: [{ label: 'Plan', kind: 'text' as const }, { label: 'Women to men', kind: 'ratio' as const }], rows: [[factsOf(['plus', '۱ ماه'], 'fa', true), 0.781234]] };
    expect(statsCsvRows(table)).toEqual([['plus، ۱ ماه', 0.7812]]);
    expect(statsCellText(0.781234, table.columns[1]!, 'fa')).toBe('۰٫۷۸');
    expect(formatRatio(1.5, 'en')).toBe('1.50');
  });
});

describe('a short list as one phrase', () => {
  it('has a comma between its first items and none before «و»', () => {
    const plain = (text: string) => text.replaceAll('\u200f', '');
    expect(plain(listOf(['۱ عکس', 'ویدیو', '۲ نوشته'], 'fa'))).toBe('۱ عکس، ویدیو و ۲ نوشته');
    expect(plain(listOf(['۱ عکس', 'ویدیو'], 'fa'))).toBe('۱ عکس و ویدیو');
    // What somebody wrote stays as it is.
    expect(plain(listOf(['الف', 'ب', 'پ، و ت'], 'fa'))).toBe('الف، ب و پ، و ت');
    expect(listOf(['1 photo', 'the video', '2 texts'], 'en')).toBe('1 photo, the video, and 2 texts');
  });
});

describe('the API’s response time', () => {
  const last5 = { requests: 1000, p50: 40, p95: 180, p99: 400, capped: false, serverErrors: 0, throttled: 0 };
  const surface = (over: Partial<typeof last5> | null) => ({ surface: 'app' as const, last5: over === null ? null : { ...last5, ...over }, minutes: [] });

  it('is amber from a 95 % time of 800 ms or 1 % server errors, red from 2 s or 5 %, without colour under 50 requests', () => {
    expect(apiReading(surface({ p95: 799 })).level).toBe('ok');
    expect(apiReading(surface({ p95: 800 })).level).toBe('amber');
    expect(apiReading(surface({ p95: 1999 })).level).toBe('amber');
    expect(apiReading(surface({ p95: 2000 })).level).toBe('red');
    expect(apiReading(surface({ serverErrors: 9 })).level).toBe('ok');
    expect(apiReading(surface({ serverErrors: 10 })).level).toBe('amber');
    expect(apiReading(surface({ serverErrors: 50 })).level).toBe('red');
    expect(apiReading(surface({ requests: 50, p95: 5000 })).level).toBe('red');
    const few = apiReading(surface({ requests: 49, p95: 5000 }));
    expect(few.level).toBe('few');
    // The figures keep their own level (the table's), the row has no colour.
    expect(few.figures).toMatchObject({ perMinute: 9.8, p95Level: 'red' });
    expect(apiReading(surface(null)).level).toBe('none');
    expect(apiReading(surface({ requests: 0 })).level).toBe('none');
    expect(apiReading(null)).toEqual({ level: 'waiting', figures: null });
    expect(apiReading(undefined).level).toBe('waiting');
  });

  it('decides on the figures as shown: the share of server errors to one decimal, p95 in whole ms', () => {
    // 0.996 % shows "1.0%": amber; 0.949 % shows "0.9%": no colour.
    const amber = apiReading(surface({ requests: 25_000, serverErrors: 249 }));
    expect(amber.figures).toMatchObject({ errorRate: 0.01, errorsLevel: 'amber' });
    expect(formatErrorShare(amber.figures!.errorRate, 'en')).toBe('1.0%');
    expect(apiReading(surface({ requests: 10_000, serverErrors: 94 })).figures).toMatchObject({ errorRate: 0.009, errorsLevel: 'ok' });
    // 0.95 % exactly rounds up, from the whole counts.
    expect(apiReading(surface({ requests: 2_000, serverErrors: 19 })).figures).toMatchObject({ errorRate: 0.01, errorsLevel: 'amber' });
    // 4.96 % shows "5.0%": red; 4.94 % shows "4.9%": amber.
    const red = apiReading(surface({ requests: 2_500, serverErrors: 124 }));
    expect(red.figures).toMatchObject({ errorRate: 0.05, errorsLevel: 'red' });
    expect(formatErrorShare(red.figures!.errorRate, 'en')).toBe('5.0%');
    expect(apiReading(surface({ requests: 5_000, serverErrors: 247 })).figures).toMatchObject({ errorRate: 0.049, errorsLevel: 'amber' });
    expect(apiReading(surface({ p95: 799.4 })).figures).toMatchObject({ p95: 799, p95Level: 'ok' });
    expect(apiReading(surface({ p95: 799.5 })).figures).toMatchObject({ p95: 800, p95Level: 'amber' });
    expect(apiReading(surface({ p95: 1_999.4 })).figures).toMatchObject({ p95: 1_999, p95Level: 'amber' });
    expect(apiReading(surface({ p95: 1_999.5 })).figures).toMatchObject({ p95: 2_000, p95Level: 'red' });
  });

  it('writes the share of server errors with one decimal always, in the panel’s digits', () => {
    expect(formatErrorShare(0.01, 'en')).toBe('1.0%');
    expect(formatErrorShare(0, 'en')).toBe('0.0%');
    expect(formatErrorShare(0.123, 'en')).toBe('12.3%');
    expect(formatErrorShare(0.01, 'fa')).not.toMatch(/[0-9]/);
  });

  it('writes a duration in whole ms under a second, else in seconds to one place, cut so it never reads as a threshold it is under', () => {
    expect(formatMs(42, 'en')).toBe('42 ms');
    expect(formatMs(999.4, 'en')).toBe('999 ms');
    expect(formatMs(999.6, 'en')).toBe('1 sec');
    expect(formatMs(1000, 'en')).toBe('1 sec');
    expect(formatMs(1250, 'en')).toBe('1.2 sec');
    expect(formatMs(1_999, 'en')).toBe('1.9 sec');
    expect(formatMs(2_000, 'en')).toBe('2 sec');
    expect(formatMs(10_000, 'en')).toBe('10 sec');
    expect(formatMs(42, 'fa')).not.toMatch(/[0-9]/);
  });

  it('names the minutes’ CSV by its surface, first and last minute', () => {
    expect(apiCsvName('admin', [{ at: '2026-11-27T08:59:00.000Z' }, { at: '2026-11-27T09:58:00.000Z' }])).toBe('api-admin-20261127T0859Z-20261127T0958Z.csv');
  });
});
