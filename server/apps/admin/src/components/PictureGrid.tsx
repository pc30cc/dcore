import type { AdminPicture } from '@app/shared';
import { Check, ImagePlus, Loader2 } from 'lucide-react';
import { useRef, type ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/useI18n';
import { pictureUrl } from '@/lib/pictures';
import { cn } from '@/lib/utils';

/**
 * Pictures of the library as tiles to press, the newest first. `marked`
 * shows which are in the app; `chosen` (a path, or null for none) turns the
 * tiles into a choice.
 */
export function PictureGrid({
  pictures,
  label,
  onPress,
  marked = false,
  chosen,
  className,
}: {
  pictures: readonly AdminPicture[];
  /** What pressing a tile does, with the picture's name in it. */
  label: (picture: AdminPicture) => string;
  onPress: (picture: AdminPicture) => void;
  marked?: boolean;
  chosen?: string | null;
  className?: string;
}) {
  const { t } = useI18n();
  return (
    <ul className={cn('grid grid-cols-2 gap-x-3 gap-y-4 min-[480px]:grid-cols-3 sm:grid-cols-4', className)}>
      {pictures.map((picture) => {
        const mine = chosen !== undefined && picture.path === chosen;
        return (
          <li key={picture.id} className="min-w-0">
            <button
              type="button"
              aria-label={label(picture)}
              {...(chosen === undefined ? {} : { 'aria-pressed': mine })}
              onClick={() => onPress(picture)}
              className="group grid w-full gap-1.5 rounded-xl text-start"
            >
              <span className={cn('relative block aspect-[3/4] overflow-hidden rounded-xl bg-muted ring-1 ring-border transition-shadow group-hover:ring-2 group-hover:ring-primary', mine && 'ring-3 ring-primary group-hover:ring-3')}>
                <img
                  src={pictureUrl(picture.path)}
                  alt=""
                  width={picture.width}
                  height={picture.height}
                  loading="lazy"
                  decoding="async"
                  className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.03] motion-reduce:transition-none motion-reduce:group-hover:scale-100"
                />
                {marked && picture.usedBy.length > 0 && (
                  <Badge variant="success" dot className="absolute start-2 bottom-2 shadow-sm">
                    {t('pictures.used')}
                  </Badge>
                )}
                {mine && (
                  <span className="absolute end-2 top-2 grid size-7 place-items-center rounded-full bg-primary text-primary-foreground shadow-sm">
                    <Check className="size-4" aria-hidden="true" />
                  </span>
                )}
              </span>
              <span className="truncate px-0.5 text-[0.8125rem] font-medium text-secondary-foreground group-hover:text-foreground">{picture.name}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Opens the phone's gallery or the computer's files; says how far it is while pictures go up. */
export function AddPictureButton({
  onFiles,
  progress,
  multiple = false,
  variant = 'default',
  gradient = false,
  children,
}: {
  onFiles: (files: readonly File[]) => void;
  progress: { at: number; of: number } | null;
  multiple?: boolean;
  variant?: 'default' | 'outline';
  gradient?: boolean;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="image/*"
        multiple={multiple}
        hidden
        data-slot="picture-files"
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          // The same file may be chosen again after a refusal.
          event.target.value = '';
          if (files.length > 0) onFiles(files);
        }}
      />
      <Button type="button" variant={variant} gradient={gradient} disabled={progress !== null} onClick={() => input.current?.click()}>
        {progress ? <Loader2 className="animate-spin" aria-hidden="true" /> : <ImagePlus aria-hidden="true" />}
        <span aria-live="polite">{progress ? (progress.of > 1 ? t('pictures.addingMany', { n: progress.at, total: progress.of }) : t('pictures.adding')) : children}</span>
      </Button>
    </>
  );
}
