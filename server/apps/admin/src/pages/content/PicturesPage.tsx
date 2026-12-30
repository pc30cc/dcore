import type { AdminPicture } from '@app/shared';
import { Images, Trash2 } from 'lucide-react';
import { useState, type DragEvent, type FormEvent } from 'react';
import { Field } from '@/components/form/Field';
import { PageHeader } from '@/components/layout/PageHeader';
import { AddPictureButton, PictureGrid } from '@/components/PictureGrid';
import { LoadError } from '@/components/QueryState';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useI18n } from '@/i18n/useI18n';
import { formatDate, joinFacts, listOf } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { deletePicture, pictureUrl, pictureUse, renamePicture, usePictures, usePictureUpload } from '@/lib/pictures';
import { problemText } from '@/lib/problemText';
import { can } from '@/lib/session';
import { formatBytes } from '@/lib/system';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';

/** From this many pictures on, a search by name shows over them. */
const SEARCH_FROM = 12;

/**
 * `/content/pictures`: the pictures the app shows. Added by a press or by
 * dropping files on the page; a press on one opens it: its name, where the app
 * shows it, and its deletion while nothing does.
 */
export function PicturesPage() {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const writer = can(me, 'content.write');
  const pictures = usePictures();
  const { upload, progress } = usePictureUpload();
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [over, setOver] = useState(false);

  const all = pictures.data?.items ?? [];
  const wanted = search.trim().toLocaleLowerCase(locale);
  const shown = wanted === '' ? all : all.filter((picture) => picture.name.toLocaleLowerCase(locale).includes(wanted));
  const open = all.find((picture) => picture.id === openId);

  const add = (main: boolean) =>
    writer && (
      <AddPictureButton multiple gradient={main} onFiles={(files) => void upload(files)} progress={progress}>
        {t('pictures.add')}
      </AddPictureButton>
    );

  const drop = {
    onDragOver: (event: DragEvent) => {
      if (!writer || progress || !event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      setOver(true);
    },
    onDragLeave: (event: DragEvent) => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setOver(false);
    },
    onDrop: (event: DragEvent) => {
      if (!over) return;
      event.preventDefault();
      setOver(false);
      void upload([...event.dataTransfer.files]);
    },
  };

  return (
    <div className="relative mx-auto grid w-full max-w-6xl grid-cols-1 content-start gap-6" {...drop}>
      <PageHeader title={t('pictures.title')} description={t('pictures.intro')} meta={all.length > 0 && <span>{t('pictures.count', { n: all.length, max: pictures.data?.max ?? all.length })}</span>} actions={all.length > 0 && add(true)} />

      {pictures.isPending ? (
        <div className="grid grid-cols-2 gap-3 min-[480px]:grid-cols-3 sm:grid-cols-4 lg:grid-cols-6" aria-busy="true">
          <span className="sr-only">{t('common.loading')}</span>
          {[0, 1, 2, 3, 4, 5].map((n) => (
            <Skeleton key={n} className="aspect-[3/4] rounded-xl" />
          ))}
        </div>
      ) : pictures.isError ? (
        <LoadError error={pictures.error} onRetry={() => void pictures.refetch()} />
      ) : all.length === 0 ? (
        <EmptyState icon={Images} tone="violet" title={t('pictures.empty.title')} body={t('pictures.empty.body')} action={add(true)} />
      ) : (
        <>
          {all.length >= SEARCH_FROM && (
            <Input type="search" className="max-w-sm" aria-label={t('pictures.search')} placeholder={t('pictures.search')} value={search} onChange={(event) => setSearch(event.target.value)} />
          )}
          {shown.length === 0 ? (
            <EmptyState compact icon={Images} title={t('pictures.searchNone')} />
          ) : (
            <PictureGrid pictures={shown} marked label={(picture) => t('pictures.open', { name: picture.name })} onPress={(picture) => setOpenId(picture.id)} className="lg:grid-cols-6" />
          )}
        </>
      )}

      <div
        aria-hidden="true"
        className={cn('pointer-events-none absolute -inset-3 z-10 grid place-items-center rounded-2xl border-2 border-dashed border-primary bg-primary-soft/90 text-base font-semibold text-primary transition-opacity', over ? 'opacity-100' : 'opacity-0')}
      >
        {t('pictures.drop')}
      </div>

      <Dialog open={open !== undefined} onOpenChange={(next) => !next && setOpenId(null)}>
        {open && (
          <DialogContent wide>
            <OnePicture key={open.id} picture={open} writer={writer} onGone={() => setOpenId(null)} />
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}

function OnePicture({ picture, writer, onGone }: { picture: AdminPicture; writer: boolean; onGone: () => void }) {
  const { t, locale } = useI18n();
  const [name, setName] = useState(picture.name);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const used = picture.usedBy.length > 0;
  const places = picture.usedBy.map((key) => {
    const word = pictureUse(key);
    return word ? t(word) : key;
  });

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      const failure = asApiError(error);
      showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const saved = await renamePicture(picture.id, name.trim());
      setName(saved.name);
      showToast((t) => t('pictures.saved'));
    });
  }

  const remove = () =>
    run(async () => {
      try {
        await deletePicture(picture.id);
        showToast((t) => t('pictures.deleted'));
        onGone();
      } finally {
        setAsking(false);
      }
    });

  const fact = 'grid gap-0.5';
  return (
    <>
      <DialogHeader>
        <DialogTitle className="truncate">{picture.name}</DialogTitle>
        <DialogDescription>{used ? t('pictures.used') : t('pictures.unused')}</DialogDescription>
      </DialogHeader>
      <div className="grid min-w-0 gap-5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <img
          src={pictureUrl(picture.path)}
          alt=""
          width={picture.width}
          height={picture.height}
          className="max-h-[60dvh] w-full rounded-xl bg-muted object-contain ring-1 ring-border"
        />
        <div className="grid min-w-0 content-start gap-5">
          <form onSubmit={save} className="grid gap-3">
            <Field id="picture-name" label={t('pictures.name')} hint={t('pictures.name.hint')}>
              {(control) => <Input {...control} required maxLength={80} autoComplete="off" disabled={!writer || busy} value={name} onChange={(event) => setName(event.target.value)} />}
            </Field>
            {writer && (
              <Button type="submit" variant="outline" className="justify-self-start" disabled={busy || name.trim() === '' || name.trim() === picture.name}>
                {t('pictures.save')}
              </Button>
            )}
          </form>
          <dl className="grid gap-3 text-sm [&_dt]:text-xs [&_dt]:text-muted-foreground">
            <div className={fact}>
              <dt>{t('pictures.usedIn')}</dt>
              <dd className="font-medium">{used ? listOf(places, locale) : t('pictures.usedNowhere')}</dd>
            </div>
            <div className={fact}>
              <dt>{t('pictures.size')}</dt>
              <dd>{joinFacts([t('pictures.pixels', { width: picture.width, height: picture.height }), formatBytes(picture.bytes, locale)], locale)}</dd>
            </div>
            <div className={fact}>
              <dt>{t('pictures.added')}</dt>
              <dd>{picture.createdBy ? t('pictures.addedBy', { time: formatDate(picture.createdAt, locale), name: picture.createdBy.displayName }) : formatDate(picture.createdAt, locale)}</dd>
            </div>
          </dl>
          {writer && (
            <div className="grid justify-items-start gap-2 border-t pt-4">
              <Button type="button" variant="outline" className="text-destructive hover:text-destructive" disabled={busy || used} aria-describedby={used ? 'picture-used' : undefined} onClick={() => setAsking(true)}>
                <Trash2 aria-hidden="true" />
                {t('pictures.delete')}
              </Button>
              {used && (
                <p id="picture-used" className="text-xs leading-relaxed text-muted-foreground">
                  {t('pictures.delete.used')}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t('pictures.delete.title')}
        description={t('pictures.delete.body')}
        confirmLabel={t('pictures.delete')}
        onConfirm={() => void remove()}
        destructive
        busy={busy}
      />
    </>
  );
}
