import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { useI18n } from '@/i18n/useI18n';
import { formatDuration } from '@/lib/format';
import { cn } from '@/lib/utils';
import { playedThrough } from '@/lib/useSeen';
import type { WordPiece } from '@/lib/words';
import { MarkedText } from './MarkedText';

/** One text as somebody judges it: large, the question it answers over it (`bare`: that stands there already), the words that were caught marked in it. `end` stands beside the question; `look` names a recorded answer that has to be heard. */
export function WordText({ piece, onHeard, look, end, large = false, bare = false }: { piece: WordPiece; onHeard?: (() => void) | undefined; look?: string | undefined; end?: ReactNode; large?: boolean; bare?: boolean }) {
  const { t, locale } = useI18n();
  return (
    <div className="grid min-w-0 gap-1">
      {!bare && (
        <div className="flex min-h-7 items-center justify-between gap-3">
          <p dir="auto" className="min-w-0 text-[0.8125rem] leading-6 font-medium text-muted-foreground">
            {piece.label}
          </p>
          {end}
        </div>
      )}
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
