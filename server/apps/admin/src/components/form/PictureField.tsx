import type { AdminPicture } from '@app/shared';
import { Images, ImageOff } from 'lucide-react';
import { useState } from 'react';
import { AddPictureButton, PictureGrid } from '@/components/PictureGrid';
import { LoadError } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { useI18n } from '@/i18n/useI18n';
import { pictureUrl, usePictures, usePictureUpload } from '@/lib/pictures';
import { cn } from '@/lib/utils';

/**
 * A picture of the library in a settings form: what is chosen now, cut as
 * the app cuts it (`ratio`), and a dialog to choose another or add one on the
 * spot. Its value is the picture's path; null: none.
 */
export function PictureField({
  id,
  value,
  onChange,
  ratio = '3 / 4',
  disabled = false,
  required = false,
  className,
  ...aria
}: {
  id: string;
  value: string | null;
  onChange: (path: string | null) => void;
  /** Width by height, as CSS writes it. */
  ratio?: string;
  disabled?: boolean;
  /** Without a way to choose none. */
  required?: boolean;
  className?: string;
  'aria-invalid'?: boolean;
  'aria-describedby'?: string | undefined;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <div className={cn('flex flex-wrap items-end gap-3', className)}>
      <div className={cn('relative w-28 shrink-0 overflow-hidden rounded-xl bg-muted ring-1 ring-border', aria['aria-invalid'] && 'ring-2 ring-destructive')} style={{ aspectRatio: ratio }}>
        {value ? (
          <img src={pictureUrl(value)} alt="" className="size-full object-cover" />
        ) : (
          <span className="grid size-full place-items-center content-center gap-1.5 p-2 text-center text-xs text-muted-foreground">
            <ImageOff className="size-5" aria-hidden="true" />
            {t('pictures.field.none')}
          </span>
        )}
      </div>
      <div className="grid justify-items-start gap-2">
        <Button {...aria} id={id} type="button" variant="outline" disabled={disabled} onClick={() => setOpen(true)}>
          <Images aria-hidden="true" />
          {t(value ? 'pictures.field.change' : 'pictures.field.choose')}
        </Button>
        {value && !required && (
          <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => onChange(null)}>
            {t('pictures.field.remove')}
          </Button>
        )}
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent wide>
          <PicturePicker
            chosen={value}
            onChosen={(picture) => {
              onChange(picture.path);
              setOpen(false);
            }}
          />
        </DialogContent>
      </Dialog>
    </div>
  );
}

function PicturePicker({ chosen, onChosen }: { chosen: string | null; onChosen: (picture: AdminPicture) => void }) {
  const { t } = useI18n();
  const pictures = usePictures();
  const { upload, progress } = usePictureUpload();

  async function add(files: readonly File[]) {
    const [picture] = await upload(files);
    if (picture) onChosen(picture);
  }

  const button = (
    <AddPictureButton onFiles={(files) => void add(files)} progress={progress}>
      {t('pictures.add')}
    </AddPictureButton>
  );
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t('pictures.pick.title')}</DialogTitle>
        <DialogDescription>{t('pictures.pick.body')}</DialogDescription>
      </DialogHeader>
      {pictures.isPending ? (
        <div className="grid grid-cols-2 gap-3 min-[480px]:grid-cols-3 sm:grid-cols-4" aria-busy="true">
          <span className="sr-only">{t('common.loading')}</span>
          {[0, 1, 2, 3].map((n) => (
            <Skeleton key={n} className="aspect-[3/4] rounded-xl" />
          ))}
        </div>
      ) : pictures.isError ? (
        <LoadError error={pictures.error} onRetry={() => void pictures.refetch()} />
      ) : pictures.data.items.length === 0 ? (
        <EmptyState compact icon={Images} title={t('pictures.empty.title')} body={t('pictures.empty.body')} action={button} />
      ) : (
        <>
          <div>{button}</div>
          <PictureGrid pictures={pictures.data.items} chosen={chosen} label={(picture) => t('pictures.pick.one', { name: picture.name })} onPress={onChosen} />
        </>
      )}
    </>
  );
}
