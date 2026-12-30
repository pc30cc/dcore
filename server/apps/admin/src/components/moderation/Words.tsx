import { textRejectReason, type TextRejectReason } from '@app/shared';
import { X } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { formatDuration } from '@/lib/format';
import { cn } from '@/lib/utils';
import { playedThrough } from '@/lib/useSeen';
import { waitingParts, type WordPart, type WordPiece } from '@/lib/words';
import { MarkedText } from './MarkedText';
import { ReasonSheet } from './ReasonSheet';

/** One text as somebody judges it: large, the question it answers over it, the words that were caught marked in it. `end` stands beside the question; `look` names a recorded answer that has to be heard. */
export function WordText({ piece, onHeard, look, end, large = false }: { piece: WordPiece; onHeard?: (() => void) | undefined; look?: string | undefined; end?: ReactNode; large?: boolean }) {
  const { t, locale } = useI18n();
  return (
    <div className="grid min-w-0 gap-1">
      <div className="flex min-h-7 items-center justify-between gap-3">
        <p dir="auto" className="min-w-0 text-[0.8125rem] leading-6 font-medium text-muted-foreground">
          {piece.label}
        </p>
        {end}
      </div>
      {piece.text !== null && (
        <p dir="auto" className={cn('break-words whitespace-pre-wrap text-foreground', large ? 'text-xl leading-9 sm:text-[1.375rem] sm:leading-10' : 'text-[1.0625rem] leading-8')}>
          <MarkedText text={piece.text} ranges={piece.caught} />
        </p>
      )}
      {piece.voice && (
        <div className="grid gap-1.5">
          <span className="text-[0.8125rem] text-muted-foreground">{t('user.voiceAnswerLength', { length: formatDuration(Math.round(piece.voice.durationMs / 1_000), locale) })}</span>
          {piece.voice.url && (
            <audio controls preload="none" src={piece.voice.url} data-look={look} tabIndex={0} aria-label={t('user.voiceAnswerPlay', { prompt: piece.label })} onEnded={(event) => playedThrough(event.currentTarget) && onHeard?.()} className="h-11 w-full max-w-sm" />
          )}
        </div>
      )}
      {(piece.caught?.length ?? 0) > 0 && <p className="text-[0.8125rem] leading-6 text-warning">{t('texts.caught')}</p>}
    </div>
  );
}

/** «Reject» on one part of a card: quiet, since most parts are fine. */
export function RefuseButton({ onPress, label, className }: { onPress: () => void; label: string; className?: string }) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      onClick={onPress}
      aria-label={label}
      className={cn(
        'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full px-3 text-[0.8125rem] font-semibold text-secondary-foreground transition-colors duration-160 ease-standard hover:bg-destructive-soft hover:text-destructive max-sm:h-10',
        className,
      )}
    >
      <X className="size-4 text-destructive" strokeWidth={2.25} aria-hidden="true" />
      {t('queue.reject')}
    </button>
  );
}

/**
 * Which of somebody's waiting texts are refused, and why. The one it was
 * opened from is ticked (all of them from the bar); those left without a
 * tick are accepted with the same press, which the sheet says.
 */
export function RefuseWords({ name, pieces, from, onRefuse, onClose }: { name: string; pieces: readonly WordPiece[]; from: WordPart | null; onRefuse: (parts: WordPart[], reason: TextRejectReason) => void; onClose: () => void }) {
  const { t } = useI18n();
  const parts = useMemo(() => waitingParts(pieces), [pieces]);
  const [chosen, setChosen] = useState<readonly WordPart[]>(() => (from === null ? parts : [from]));
  const reasons = useMemo(() => textRejectReason.names.map((value) => ({ value, label: t(`reason.text.${value}` as MessageKey) })), [t]);
  const labelOf = (part: WordPart) =>
    pieces
      .filter((piece) => piece.part === part)
      .map((piece) => piece.label)
      .join(t('texts.and'));
  return (
    <ReasonSheet
      title={t('texts.reject.title', { name })}
      reasons={reasons}
      ready={chosen.length > 0}
      onChoose={(reason) => onRefuse([...chosen], reason as TextRejectReason)}
      onClose={onClose}
      description={parts.length > 1 ? t('texts.reject.rest') : undefined}
    >
      {parts.length > 1 && (
        <fieldset className="grid gap-1">
          <legend className="sr-only">{t('texts.parts')}</legend>
          {parts.map((part) => (
            <label key={part} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg bg-muted px-3 py-2 text-sm">
              <input
                type="checkbox"
                checked={chosen.includes(part)}
                onChange={(event) => setChosen(event.target.checked ? [...chosen, part] : chosen.filter((it) => it !== part))}
                className="size-[18px] shrink-0 accent-destructive"
              />
              <span dir="auto" className="min-w-0 truncate">
                {labelOf(part)}
              </span>
            </label>
          ))}
        </fieldset>
      )}
    </ReasonSheet>
  );
}
