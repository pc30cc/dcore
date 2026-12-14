import { useId, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useI18n } from '@/i18n/useI18n';
import { axisTicks } from '@/lib/stats';
import { cn } from '@/lib/utils';
import { slotColor, type ChartSlot } from './slots';
import { useWidth } from './useWidth';

export interface MinuteBar {
  /** The minute's start (ISO). */
  at: string;
  /** The column's value; null: nothing to draw that minute. */
  value: number | null;
  /** The minute is marked (a sign above its column and another colour: never by colour alone). */
  marked: boolean;
}

const TOP = 16;
const AXIS = 24;
const MAX_BAR = 14;
const GAP = 1;
const LABEL_GAP = 110;
const TICK_CHAR_PX = 6.8;
/** The mark's triangle above a marked column. */
const MARK_SIZE = 5;
const TICK = { dy: '0.32em', textAnchor: 'end' } as const;
const CENTRED = { textAnchor: 'middle' } as const;
const CRISP = { shapeRendering: 'crispEdges' } as const;
const MARK_COLOR = 'var(--destructive)';

/** SVG text in the page's direction inside the left-to-right chart. */
const isolated = (text: string, dir: 'ltr' | 'rtl') => (dir === 'rtl' ? `\u2067${text}\u2069` : text);

function barPath(x: number, y: number, w: number, h: number): string {
  const r = Math.min(3, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

/**
 * One column a minute on one axis from 0, time left to right in every
 * language. A marked minute's column takes the mark's colour and carries a
 * triangle above it, which the legend names. A pointer or the arrow keys
 * pick a minute: its readout (`readout`) is shown and spoken (a polite live
 * region). The same figures are in the card's table.
 */
export function MinuteBars({
  bars,
  label,
  slot = 4,
  formatValue,
  formatTime,
  readout,
  height = 180,
  className,
}: {
  bars: readonly MinuteBar[];
  /** The accessible name. */
  label: string;
  slot?: ChartSlot;
  formatValue: (value: number) => string;
  /** A minute's label under the axis and in the readout. */
  formatTime: (iso: string) => string;
  /** The picked minute's lines (its label and figure each). */
  readout: (index: number) => readonly { label: string; value: string }[];
  height?: number;
  className?: string | undefined;
}) {
  const { locale, dir } = useI18n();
  const [ref, width] = useWidth<HTMLDivElement>(320);
  const [active, setActive] = useState<number | null>(null);
  const tipId = useId();
  const n = bars.length;
  const values = bars.flatMap((bar) => (bar.value === null ? [] : [bar.value]));
  const { ticks, texts } = axisTicks(Math.max(0, ...values), formatValue);
  const top = Math.max(1e-9, ticks.at(-1) ?? 1);
  const start = Math.max(30, Math.max(...texts.map((text) => text.length)) * TICK_CHAR_PX + 10);
  const plotW = Math.max(40, width - start - 2);
  const plotH = Math.max(40, height - TOP - AXIS);
  const band = n > 0 ? plotW / n : plotW;
  const barW = Math.max(1, Math.min(MAX_BAR, band - GAP * 2));
  const xAt = (i: number) => start + band * (i + 0.5);
  const yAt = (value: number) => TOP + plotH - (value / top) * plotH;

  function onPointerMove(event: PointerEvent<SVGRectElement>) {
    const box = event.currentTarget.ownerSVGElement?.getBoundingClientRect();
    if (!box || n === 0) return;
    setActive(Math.min(n - 1, Math.max(0, Math.floor((event.clientX - box.left - start) / band))));
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (n === 0) return;
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (event.key === 'Home') setActive(0);
    else if (event.key === 'End') setActive(n - 1);
    else if (step !== 0) setActive((current) => Math.min(n - 1, Math.max(0, (current ?? (step > 0 ? -1 : n)) + step)));
    else if (event.key === 'Escape') setActive(null);
    else return;
    event.preventDefault();
  }

  const labelCount = Math.min(n, Math.max(2, Math.min(7, Math.floor(plotW / LABEL_GAP) + 1)));
  const labelIndexes = n === 0 ? [] : n === 1 ? [0] : [...new Set(Array.from({ length: labelCount }, (_, k) => Math.round((k * (n - 1)) / Math.max(1, labelCount - 1))))];
  const lines = active === null ? [] : readout(active);
  const activeTime = active === null ? '' : formatTime(bars[active]!.at);
  const spoken = active === null ? '' : [activeTime, ...lines.map((line) => `${line.label} ${line.value}`)].join(locale === 'fa' ? '، ' : ', ');
  const tipX = active === null ? 0 : Math.min(width - 90, Math.max(90, xAt(active)));

  return (
    <>
      <div
        ref={ref}
        dir="ltr"
        className={cn('relative w-full min-w-0 rounded-md', className)}
        role="img"
        aria-label={label}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onBlur={() => setActive(null)}
        aria-describedby={active === null ? undefined : tipId}
      >
        <svg width={width} height={height} className="block overflow-visible" aria-hidden="true">
          {ticks.map((tick, i) => (
            <g key={tick}>
              <line x1={start} x2={start + plotW} y1={yAt(tick)} y2={yAt(tick)} style={{ stroke: 'var(--border)', ...CRISP }} strokeWidth={1} />
              <text x={start - 8} y={yAt(tick)} {...TICK} className="fill-muted-foreground text-xs tabular-nums">
                {isolated(texts[i]!, dir)}
              </text>
            </g>
          ))}
          {labelIndexes.map((i) => (
            <text key={i} x={xAt(i)} y={TOP + plotH + 16} {...CENTRED} className="fill-muted-foreground text-xs">
              {isolated(formatTime(bars[i]!.at), dir)}
            </text>
          ))}
          {active !== null && <rect x={start + band * active} y={TOP} width={band} height={plotH} className="fill-muted" opacity={0.6} />}
          {bars.map((bar, i) => {
            if (bar.value === null) return null;
            const x = xAt(i) - barW / 2;
            const y = Math.min(yAt(bar.value), TOP + plotH - 1);
            return (
              <g key={bar.at} data-minute={bar.at} data-marked={bar.marked ? '' : undefined}>
                <path d={barPath(x, y, barW, TOP + plotH - y)} style={{ fill: bar.marked ? MARK_COLOR : slotColor(slot) }} />
                {bar.marked && (
                  <path
                    data-mark=""
                    d={`M${xAt(i) - MARK_SIZE},${y - MARK_SIZE * 2 - 2}H${xAt(i) + MARK_SIZE}L${xAt(i)},${y - 3}Z`}
                    style={{ fill: MARK_COLOR }}
                  />
                )}
              </g>
            );
          })}
          <rect
            x={start}
            y={TOP}
            width={plotW}
            height={plotH + AXIS}
            fill="transparent"
            onPointerMove={onPointerMove}
            onPointerDown={onPointerMove}
            onPointerLeave={() => setActive(null)}
          />
        </svg>
        {active !== null && (
          <div
            id={tipId}
            dir={dir}
            className="pointer-events-none absolute top-0 z-10 min-w-40 -translate-x-1/2 rounded-lg border bg-popover px-3 py-2.5 text-xs text-popover-foreground shadow-float"
            style={{ left: tipX }}
          >
            <div className="mb-1.5 font-medium text-muted-foreground">{activeTime}</div>
            {lines.map((line) => (
              <div key={line.label} className="flex items-center justify-between gap-3 py-0.5">
                <span className="text-muted-foreground">{line.label}</span>
                <span className="text-[0.8125rem] font-bold tabular-nums">{line.value}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {spoken}
      </div>
    </>
  );
}

/** The chart's key: the column's colour and the mark's triangle, each named. */
export function MinuteBarsLegend({ slot = 4, valueLabel, markLabel }: { slot?: ChartSlot; valueLabel: string; markLabel: string }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[0.8125rem] text-secondary-foreground">
      <li className="flex items-center gap-1.5">
        <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: slotColor(slot) }} aria-hidden="true" />
        {valueLabel}
      </li>
      <li className="flex items-center gap-1.5">
        <svg width={10} height={8} viewBox="0 0 10 8" aria-hidden="true" className="shrink-0">
          <path d="M0,0H10L5,8Z" style={{ fill: MARK_COLOR }} />
        </svg>
        {markLabel}
      </li>
    </ul>
  );
}
