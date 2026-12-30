import type { AdminPhotoDecision, AdminUserDetail, AdminUserPhoto, PhotoRejectReason } from '@app/shared';
import { Check, ChevronLeft, ChevronRight, ImageOff, Images, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { ReasonPicker } from '@/components/moderation/ReasonPicker';
import { LoadError } from '@/components/QueryState';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { apiRequest } from '@/lib/api';
import { focusContent } from '@/lib/dialogFocus';
import { formatDate, joinFacts } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { isSensitive, photoReasons } from '@/lib/moderation';
import { problemText } from '@/lib/problemText';
import { queryClient, queryKeys, useReasons, useUserTab } from '@/lib/queries';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { savedToast } from '@/lib/users';
import { cn } from '@/lib/utils';
import { SectionCard } from '../SectionCard';

const STATE: Readonly<Record<AdminUserPhoto['status'], 'muted' | 'warning' | 'success' | 'destructive'>> = {
  processing: 'muted',
  review: 'warning',
  approved: 'success',
  rejected: 'destructive',
};
const GRID = 'grid grid-cols-3 gap-2 sm:grid-cols-4 sm:gap-3 xl:grid-cols-5';

/**
 * A person's photos in every state. What is on their card carries no mark;
 * one that waits or was refused says so. A press opens a photo large, with
 * what the checks saw in it and, with `moderation.decide`, yes and no.
 */
export function PhotosCard({ user }: { user: AdminUserDetail }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const canDecide = can(me, 'moderation.decide') && user.status !== 'deleted';
  const photos = useUserTab<{ items: AdminUserPhoto[] }>(user.id, 'photos', `/v1/admin/users/${user.id}/photos`);
  const items = photos.data?.items ?? [];
  const [lookingAt, setLookingAt] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<AdminUserPhoto | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const rules = useReasons(canDecide).data?.photoRules;
  const options = useMemo(() => photoReasons(rules).map((name) => ({ value: name, label: t(`reason.photo.${name}` as MessageKey) })), [t, rules]);
  const at = items.findIndex((photo) => photo.id === lookingAt);

  async function decide(photo: AdminUserPhoto, rejectWith: PhotoRejectReason | null) {
    if (busy) return;
    setBusy(true);
    try {
      const path = `/v1/admin/moderation/photos/${photo.id}/${rejectWith ? 'reject' : 'approve'}`;
      // `from`: the state this page shows; decided elsewhere since is a 409 that keeps that decision.
      const from = photo.status;
      const result = await apiRequest<AdminPhotoDecision>(path, { method: 'POST', body: rejectWith ? { reason: rejectWith, from } : { from } });
      setRejecting(null);
      for (const tab of ['photos', 'moderation', 'audit']) void queryClient.invalidateQueries({ queryKey: ['user', user.id, tab] });
      void queryClient.invalidateQueries({ queryKey: ['photoQueue'] });
      savedToast(result.sideEffects, rejectWith ? 'photos.rejected' : 'photos.approved');
    } catch (error) {
      const failure = asApiError(error);
      showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
      // Decided elsewhere: show the photo as it is now.
      if (failure.code === 'conflict') void queryClient.invalidateQueries({ queryKey: ['user', user.id, 'photos'] });
      // A reason that is not offered any more: the picker shows the ones that are.
      if (failure.code === 'field_invalid') {
        setReason('');
        void queryClient.invalidateQueries({ queryKey: queryKeys.reasons });
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <SectionCard icon={Images} title={t('user.section.photos')}>
      {photos.isError && <LoadError error={photos.error} onRetry={() => void photos.refetch()} />}
      {photos.isPending ? (
        <div className={GRID} aria-busy="true">
          <span className="sr-only">{t('common.loading')}</span>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="aspect-[4/5] rounded-xl" />
          ))}
        </div>
      ) : !photos.data ? null : items.length === 0 ? (
        <EmptyState compact icon={ImageOff} title={t('user.noPhotos')} />
      ) : (
        <ul className={GRID}>
          {items.map((photo, i) => (
            <li key={photo.id} className="grid content-start gap-1.5">
              <button
                type="button"
                onClick={() => setLookingAt(photo.id)}
                aria-label={joinFacts([t('user.photo.open', { n: i + 1 }), ...(photo.status === 'approved' ? [] : [t(`photoStatus.${photo.status}` as MessageKey)])], locale)}
                className="group relative block aspect-[4/5] w-full overflow-hidden rounded-xl bg-muted ring-1 ring-border"
              >
                {photo.thumbUrl ? (
                  <img
                    src={photo.thumbUrl}
                    alt=""
                    loading="lazy"
                    className={cn('size-full object-cover transition-transform duration-240 ease-standard group-hover:scale-[1.03]', isSensitive(photo.modFlags) && 'scale-110 blur-xl group-hover:scale-110')}
                  />
                ) : (
                  <span className="grid size-full place-items-center text-muted-foreground" aria-hidden="true">
                    <ImageOff className="size-6" />
                  </span>
                )}
                {/* Over a picture the mark keeps its own opaque fill, lifted off it by a shadow. */}
                {photo.status !== 'approved' && (
                  <Badge variant={STATE[photo.status]} dot className="absolute start-1.5 top-1.5 shadow-raised sm:start-2 sm:top-2">
                    {t(`photoStatus.${photo.status}` as MessageKey)}
                  </Badge>
                )}
              </button>
              {photo.rejectReason && <span className="text-xs leading-5 font-medium text-destructive">{t(`reason.photo.${photo.rejectReason}` as MessageKey)}</span>}
            </li>
          ))}
        </ul>
      )}
      {at >= 0 && (
        <PhotoLook
          photo={items[at]!}
          n={at + 1}
          total={items.length}
          name={user.name ?? t('users.noName')}
          canDecide={canDecide}
          busy={busy}
          onMove={(by) => setLookingAt(items[(at + by + items.length) % items.length]!.id)}
          onApprove={() => void decide(items[at]!, null)}
          onReject={() => {
            setReason('');
            setRejecting(items[at]!);
          }}
          onClose={() => setLookingAt(null)}
        />
      )}
      <ConfirmDialog
        open={rejecting !== null}
        onOpenChange={(open) => !open && !busy && setRejecting(null)}
        title={t('photos.reject.title', { name: user.name ?? t('users.noName') })}
        description={null}
        confirmLabel={t('queue.reject')}
        destructive
        busy={busy}
        confirmDisabled={!reason}
        onConfirm={() => rejecting && reason && void decide(rejecting, reason as PhotoRejectReason)}
      >
        <ReasonPicker label={t('photos.reason')} options={options} value={reason} onChange={setReason} onConfirm={() => rejecting && reason && void decide(rejecting, reason as PhotoRejectReason)} />
      </ConfirmDialog>
    </SectionCard>
  );
}

/** One photo, large: its state, what the checks saw in it, who decided; the next and the one before it by a button or an arrow key. */
function PhotoLook({
  photo,
  n,
  total,
  name,
  canDecide,
  busy,
  onMove,
  onApprove,
  onReject,
  onClose,
}: {
  photo: AdminUserPhoto;
  n: number;
  total: number;
  name: string;
  canDecide: boolean;
  busy: boolean;
  onMove: (by: 1 | -1) => void;
  onApprove: () => void;
  onReject: () => void;
  onClose: () => void;
}) {
  const { t, dir, locale } = useI18n();
  const decided = photo.decidedAt && photo.status !== 'review' && photo.status !== 'processing';
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        aria-describedby={undefined}
        onOpenAutoFocus={focusContent}
        className="gap-4 outline-none"
        onKeyDown={(event) => {
          if (total < 2 || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
          onMove((event.key === 'ArrowRight') === (dir === 'ltr') ? 1 : -1);
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('user.photo.of', { name, n, total })}</DialogTitle>
        </DialogHeader>
        <div className="grid h-[min(60dvh,34rem)] place-items-center overflow-hidden rounded-xl bg-muted">
          {(photo.url ?? photo.thumbUrl) ? <img key={photo.id} src={photo.url ?? photo.thumbUrl} alt="" className="size-full object-contain" /> : <ImageOff className="size-8 text-muted-foreground" aria-hidden="true" />}
        </div>
        <div className="flex min-h-7 flex-wrap items-center gap-2 text-[0.8125rem] text-muted-foreground">
          <Badge variant={STATE[photo.status]} dot>
            {t(`photoStatus.${photo.status}` as MessageKey)}
          </Badge>
          {photo.rejectReason && <span className="font-medium text-destructive">{t(`reason.photo.${photo.rejectReason}` as MessageKey)}</span>}
          {decided && <span>{joinFacts([...(photo.decidedBy ? [photo.decidedBy.displayName] : []), formatDate(photo.decidedAt!, locale)], locale)}</span>}
          {photo.modFlags.map((flag) => (
            <Badge key={flag} variant={flag === 'nudity' || flag === 'possible_minor' ? 'destructive' : 'outline'}>
              {t(`modFlag.${flag}` as MessageKey)}
            </Badge>
          ))}
        </div>
        <div className="flex items-center justify-between gap-2">
          <div className="flex gap-1.5">
            {total > 1 && (
              <>
                <Button variant="outline" size="icon" aria-label={t('user.photo.before')} onClick={() => onMove(-1)}>
                  <ChevronLeft className="rtl:-scale-x-100" aria-hidden="true" />
                </Button>
                <Button variant="outline" size="icon" aria-label={t('user.photo.next')} onClick={() => onMove(1)}>
                  <ChevronRight className="rtl:-scale-x-100" aria-hidden="true" />
                </Button>
              </>
            )}
          </div>
          {canDecide && photo.status !== 'processing' && (
            <div className="flex gap-2">
              {photo.status !== 'rejected' && (
                <Button variant="outline" className="text-destructive hover:text-destructive" onClick={onReject} disabled={busy}>
                  <X aria-hidden="true" />
                  {t('queue.reject')}
                </Button>
              )}
              {photo.status !== 'approved' && (
                <Button onClick={onApprove} disabled={busy}>
                  <Check aria-hidden="true" />
                  {t('queue.approve')}
                </Button>
              )}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
