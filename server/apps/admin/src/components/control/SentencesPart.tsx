import type { ControlProblem, SentencesControl } from '@app/shared';
import { PenLine, Plus, RotateCcw, X } from 'lucide-react';
import { useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/i18n/useI18n';
import { formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';

/**
 * Sentences of the owner's in place of the app's, one field each with what
 * is left of its length; none: the app's own, which they start from again
 * with one press.
 */
export function SentencesPart({
  title,
  control,
  value,
  problem,
  onChange,
  disabled,
}: {
  title: string;
  control: SentencesControl;
  value: readonly string[] | null;
  problem: ControlProblem | null;
  onChange: (value: string[] | null) => void;
  disabled: boolean;
}) {
  const { t, locale } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  const focusLast = () => window.requestAnimationFrame(() => [...(box.current?.querySelectorAll('input') ?? [])].at(-1)?.focus());

  if (value === null) {
    return (
      <Button
        type="button"
        variant="outline"
        disabled={disabled}
        onClick={() => {
          onChange(Array.from({ length: control.min }, () => ''));
          focusLast();
        }}
      >
        <PenLine aria-hidden="true" />
        {t('controls.sentences.write')}
      </Button>
    );
  }
  const wrong = problem?.code === 'sentence' ? problem.at : null;
  return (
    <div ref={box} className="grid w-full gap-2">
      {value.map((sentence, at) => {
        const left = control.length - [...sentence].length;
        const refused = wrong === at || left < 0;
        return (
          <div key={at} className="flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Input
                aria-label={t('controls.sentences.one', { name: title, n: at + 1 })}
                aria-invalid={refused && sentence !== '' ? true : undefined}
                value={sentence}
                disabled={disabled}
                onChange={(event) => onChange(value.map((it, i) => (i === at ? event.target.value : it)))}
                className="bidi-plain pe-12"
              />
              <span className={cn('pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground', left < 0 && 'font-semibold text-destructive')} aria-hidden="true">
                {formatNumber(left, locale)}
              </span>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              disabled={disabled || value.length <= control.min}
              onClick={() => onChange(value.filter((_, i) => i !== at))}
              aria-label={t('controls.sentences.remove', { n: at + 1 })}
            >
              <X aria-hidden="true" />
            </Button>
          </div>
        );
      })}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || value.length >= control.max}
          onClick={() => {
            onChange([...value, '']);
            focusLast();
          }}
        >
          <Plus aria-hidden="true" />
          {t('controls.sentences.add')}
        </Button>
        <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => onChange(null)}>
          <RotateCcw aria-hidden="true" />
          {t('controls.sentences.back')}
        </Button>
      </div>
    </div>
  );
}
