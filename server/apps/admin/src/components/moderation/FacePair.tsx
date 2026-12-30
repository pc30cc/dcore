import { ImageOff } from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '@/i18n/useI18n';
import { formatNumber } from '@/lib/format';
import type { ApiError } from '@/lib/http';
import { cn } from '@/lib/utils';
import { FaceClip, LockedFaceClip } from './FaceClip';

interface Shot {
  id: string;
  position: number;
  url?: string | undefined;
  thumbUrl?: string | undefined;
}

/**
 * A face check's one question for the eye: the clip beside the person's
 * photos (the main one first, the others a press away), side by side at
 * every width, since comparing them is the work. `whole`: they are what the
 * page is for, so each is as tall as the window leaves it.
 */
export function FacePair({ id, name, photos, mayWatch, onWatch, onGone, whole = false, className }: { id: string; name: string; photos: readonly Shot[]; mayWatch: boolean; onWatch: (id: string | null) => void; onGone: (failure: ApiError) => void; whole?: boolean; className?: string }) {
  return (
    <div className={cn('grid grid-cols-2 items-start gap-2.5', whole && 'mx-auto w-full [--frame:clamp(20rem,calc(100dvh-26rem),36rem)] sm:w-auto sm:grid-cols-[auto_auto] sm:gap-4', className)}>
      <div className={cn('relative grid place-items-center overflow-hidden rounded-xl bg-black text-white/80', whole ? 'aspect-[9/16] sm:h-(--frame)' : 'aspect-[3/4]')}>
        {mayWatch ? <FaceClip key={id} id={id} name={name} onWatch={onWatch} onGone={onGone} /> : <LockedFaceClip />}
      </div>
      <Compared photos={photos} whole={whole} />
    </div>
  );
}

function Compared({ photos, whole }: { photos: readonly Shot[]; whole: boolean }) {
  const { t, locale } = useI18n();
  const [chosen, setChosen] = useState<string | null>(null);
  const shown = photos.find((photo) => photo.id === chosen) ?? photos[0];
  const more = photos.length > 1;
  const frame = whole ? cn('aspect-[4/5]', more ? 'sm:h-[calc(var(--frame)-3.5rem)]' : 'sm:h-(--frame)') : 'aspect-[3/4]';
  if (!shown?.url)
    return (
      <p className={cn('grid place-content-center justify-items-center gap-2 rounded-xl bg-stage p-3 text-center text-[0.8125rem] text-muted-foreground', frame)}>
        <ImageOff className="size-6" strokeWidth={1.5} aria-hidden="true" />
        {t('faces.photo.none')}
      </p>
    );
  const which = (position: number) => (position === 0 ? t('faces.photo.main') : t('faces.photo.other', { n: formatNumber(position + 1, locale) }));
  return (
    <div className={cn(whole ? 'grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3' : 'relative')}>
      <img src={shown.url} alt={which(shown.position)} className={cn('w-full rounded-xl bg-stage object-cover', whole && 'sm:w-auto', frame)} />
      {more && (
        <ul className={cn('flex gap-1.5', whole && 'flex-wrap', !whole && 'absolute inset-x-0 bottom-0 justify-center-safe overflow-x-auto rounded-b-xl bg-linear-to-t from-black/60 to-transparent px-2 pt-8 pb-2 [scrollbar-width:none]')}>
          {photos.map((photo) => (
            <li key={photo.id} className="shrink-0">
              <button
                type="button"
                aria-pressed={photo === shown}
                aria-label={which(photo.position)}
                onClick={() => setChosen(photo.id)}
                className={cn(
                  'block overflow-hidden rounded-lg bg-stage aria-pressed:ring-2',
                  whole ? 'size-11 ring-offset-2 ring-offset-card aria-pressed:ring-primary' : 'size-10 ring-1 ring-white/50 aria-pressed:ring-white',
                )}
              >
                {photo.thumbUrl && <img src={photo.thumbUrl} alt="" className="size-full object-cover" />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
