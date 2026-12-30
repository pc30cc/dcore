import { CircleCheck, CircleX, Undo2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Worded } from '@/i18n/Worded';
import { useI18n } from '@/i18n/useI18n';
import { holdDecisions, UNDO_MS, undoLast, useDecisions, type WaitingDecision } from '@/lib/decisions';
import { useSinglePresses } from '@/lib/doublePress';
import { formatNumber } from '@/lib/format';

/** The ring round the arrow empties as the ten seconds pass; it stands still while the clock does. */
function Clock({ decision }: { decision: WaitingDecision }) {
  // Set once: the ring of a strip drawn again (the queue has just emptied) goes on from where it was.
  const [passed] = useState(() => UNDO_MS - decision.leftMs + (decision.since === null ? 0 : Date.now() - decision.since));
  return (
    <span className="relative grid size-7 place-items-center" aria-hidden="true">
      <svg viewBox="0 0 28 28" className="absolute inset-0 size-full -rotate-90" fill="none" strokeWidth="2.5">
        <circle cx="14" cy="14" r="12" className="stroke-primary/18" />
        <circle
          cx="14"
          cy="14"
          r="12"
          pathLength={1}
          strokeDasharray="1 1"
          strokeLinecap="round"
          className="stroke-primary"
          style={{ animation: `run-out ${UNDO_MS}ms linear ${-passed}ms both`, animationPlayState: decision.since === null ? 'paused' : 'running' }}
        />
      </svg>
      <Undo2 className="size-3.5 rtl:-scale-x-100" strokeWidth={2.25} />
    </span>
  );
}

/**
 * The last decision and its way back, for the ten seconds before it is
 * sent: over the decision bar on a phone, at the foot of a wide screen. A
 * page of a review queue draws it once, whatever else it shows: the last
 * item's decision waits over an empty queue too. When it is taken back, the
 * one before it (if that still waits) takes its place. Wherever it is
 * drawn, a double press decides once.
 */
export function UndoStrip() {
  const { t, locale } = useI18n();
  useSinglePresses();
  const waiting = useDecisions().filter((decision) => decision.state === 'waiting');
  const last = waiting.at(-1);
  const shown = last !== undefined;
  // A strip that goes while a finger is on it never hears the finger leave.
  useEffect(() => () => holdDecisions(false), [shown]);
  if (!last) return null;
  const Icon = last.refusal ? CircleX : CircleCheck;
  return (
    <div className="pointer-events-none fixed inset-x-3.5 bottom-[calc(var(--decision-bar,var(--shell-foot,0px))+0.5rem+env(safe-area-inset-bottom))] z-30 lg:inset-x-auto lg:start-[264px] lg:end-0 lg:bottom-[calc(var(--decision-bar,0px)+1.25rem)] lg:px-10">
      <div className="mx-auto flex max-w-6xl justify-center lg:justify-start">
        <div
          role="group"
          aria-label={t('queue.undo.last')}
          data-slot="undo-strip"
          onPointerEnter={() => holdDecisions(true)}
          onPointerLeave={() => holdDecisions(false)}
          onFocus={(event) => event.target.matches(':focus-visible') && holdDecisions(true)}
          onBlur={() => holdDecisions(false)}
          className="pointer-events-auto flex h-12 w-full max-w-md animate-in items-center gap-2.5 rounded-full border bg-popover ps-4 pe-1 text-sm text-popover-foreground shadow-float duration-240 ease-enter fade-in-0 slide-in-from-bottom-3 lg:w-auto lg:max-w-lg lg:min-w-80"
        >
          <Icon className={last.refusal ? 'size-[18px] shrink-0 text-destructive' : 'size-[18px] shrink-0 text-success'} strokeWidth={2} aria-hidden="true" />
          {/* On a narrow phone the words take two lines: what was decided is never cut. */}
          <span className="line-clamp-2 min-w-0 flex-1 leading-[1.15rem] font-medium">
            <Worded text={last.text} />
          </span>
          {waiting.length > 1 && (
            <span title={t('queue.undo.more', { n: formatNumber(waiting.length - 1, locale) })} className="shrink-0 rounded-full bg-secondary px-2 py-0.5 text-xs font-semibold text-secondary-foreground">
              <span aria-hidden="true">+{formatNumber(waiting.length - 1, locale)}</span>
              <span className="sr-only">{t('queue.undo.more', { n: formatNumber(waiting.length - 1, locale) })}</span>
            </span>
          )}
          <button
            type="button"
            onClick={undoLast}
            aria-keyshortcuts="Z"
            className="inline-flex h-10 shrink-0 items-center gap-2 rounded-full ps-1.5 pe-3.5 text-sm font-bold text-primary transition-colors duration-160 ease-standard hover:bg-primary-soft"
          >
            <Clock key={last.id} decision={last} />
            {t('queue.undo')}
          </button>
        </div>
      </div>
    </div>
  );
}
