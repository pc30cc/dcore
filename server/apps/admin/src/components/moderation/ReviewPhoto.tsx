import { Eye, ImageOff, RotateCw } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/useI18n';
import { useLookedAt } from '@/lib/useSeen';
import { cn } from '@/lib/utils';

/**
 * A photo as it is judged: whole, never cropped, on a grey without a tint.
 * One the checks flagged for its content stays veiled until somebody
 * chooses to look. `onSeen` is told once it was really looked at: loaded,
 * unveiled and in view for a moment. A photo that does not open says so and
 * can be asked for again; it was not seen.
 */
export function ReviewPhoto({
  url,
  alt,
  veiled = false,
  onReveal,
  onSeen,
  className,
  faded = false,
  children,
}: {
  url: string | undefined;
  alt: string;
  veiled?: boolean;
  onReveal?: (() => void) | undefined;
  onSeen?: (() => void) | undefined;
  className?: string;
  /** A decision was pressed on it: it is still there, without its colours. */
  faded?: boolean;
  /** What lies on it (a badge, a button). */
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<{ url: string | undefined; is: 'loading' | 'there' | 'gone'; asked: number }>({ url, is: 'loading', asked: 0 });
  // Another photo in the same frame starts anew.
  if (state.url !== url) setState({ url, is: 'loading', asked: 0 });
  useLookedAt(box, state.is === 'there' && !veiled && onSeen !== undefined, () => onSeen?.());
  const gone = url === undefined || state.is === 'gone';

  return (
    <div ref={box} data-slot="review-photo" className={cn('relative grid place-items-center overflow-hidden bg-stage', className)}>
      {gone ? (
        <div className="grid justify-items-center gap-2 p-4 text-center text-[0.8125rem] text-muted-foreground">
          <ImageOff className="size-7" strokeWidth={1.5} aria-hidden="true" />
          {t('photos.noFile')}
          {url !== undefined && (
            <Button type="button" variant="outline" size="sm" onClick={() => setState({ url, is: 'loading', asked: state.asked + 1 })}>
              <RotateCw aria-hidden="true" />
              {t('common.retry')}
            </Button>
          )}
        </div>
      ) : (
        <img
          key={state.asked}
          src={url}
          alt={alt}
          decoding="async"
          onLoad={() => setState((was) => ({ ...was, is: 'there' }))}
          onError={() => setState((was) => ({ ...was, is: 'gone' }))}
          className={cn('size-full object-contain transition-opacity duration-160 ease-standard', state.is === 'loading' && 'opacity-0', veiled && 'scale-110 blur-2xl', faded && 'grayscale')}
        />
      )}
      {!gone && veiled && onReveal && (
        <Button type="button" variant="outline" className="absolute z-10 rounded-full shadow-raised max-sm:h-11" onClick={onReveal}>
          <Eye aria-hidden="true" />
          {t('photos.show')}
        </Button>
      )}
      {children}
    </div>
  );
}
