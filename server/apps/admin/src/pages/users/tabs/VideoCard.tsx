import type { AdminUserDetail, AdminUserVideo, AdminVideoDecision, PhotoRejectReason } from '@app/shared';
import { Check, Eye, Video, VideoOff, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { ReasonPicker } from '@/components/moderation/ReasonPicker';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { apiRequest } from '@/lib/api';
import { formatDateTime, formatDuration } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { isSensitive, videoReasons } from '@/lib/moderation';
import { problemText, videoConflictText } from '@/lib/problemText';
import { queryClient, queryKeys, useReasons, useUserTab } from '@/lib/queries';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { savedToast } from '@/lib/users';
import { cn } from '@/lib/utils';
import { SectionCard } from '../SectionCard';

const statusVariant: Readonly<Record<AdminUserVideo['status'], 'muted' | 'warning' | 'success' | 'destructive'>> = {
  processing: 'muted',
  review: 'warning',
  approved: 'success',
  rejected: 'destructive',
};

/**
 * A person's profile video in any state: the player (muted, its controls,
 * veiled while its frames carry nudity or a possible minor until the admin
 * chooses to look), its status, the reject reason, the automatic labels,
 * its length and who decided it. With `moderation.decide`, a waiting video
 * is approved or rejected and an approved one rejected; a rejected video's
 * files are gone, so it is never approved again.
 */
export function VideoCard({ user }: { user: AdminUserDetail }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const read = useUserTab<{ video: AdminUserVideo | null }>(user.id, 'video', `/v1/admin/users/${user.id}/video`);
  const video = read.data?.video ?? null;
  const canDecide = can(me, 'moderation.decide') && user.status !== 'deleted';
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [revealed, setRevealed] = useState<string | null>(null);
  const rules = useReasons(canDecide).data?.photoRules;
  const options = useMemo(() => videoReasons(rules).map((name) => ({ value: name, label: t(`reason.photo.${name}` as MessageKey) })), [t, rules]);
  const veiled = video !== null && isSensitive(video.modFlags) && revealed !== video.id;

  async function decide(rejectWith: PhotoRejectReason | null) {
    if (!video || busy) return;
    setBusy(true);
    try {
      const path = `/v1/admin/moderation/videos/${video.id}/${rejectWith ? 'reject' : 'approve'}`;
      // `from`: the state this page shows; decided elsewhere since is a 409 that keeps that decision.
      const result = await apiRequest<AdminVideoDecision>(path, { method: 'POST', body: rejectWith ? { reason: rejectWith, from: video.status } : { from: video.status } });
      setRejecting(false);
      for (const tab of ['video', 'audit']) void queryClient.invalidateQueries({ queryKey: ['user', user.id, tab] });
      void queryClient.invalidateQueries({ queryKey: queryKeys.videoQueue });
      savedToast(result.sideEffects, rejectWith ? 'photos.rejected' : 'photos.approved');
    } catch (error) {
      const failure = asApiError(error);
      showToast((t, lang) => videoConflictText(failure, t) ?? problemText(failure, t, lang), 'error', 6_000);
      // Decided elsewhere or gone: show the video as it is now.
      if (failure.code === 'conflict' || failure.code === 'not_found') {
        setRejecting(false);
        void queryClient.invalidateQueries({ queryKey: ['user', user.id, 'video'] });
      }
    } finally {
      setBusy(false);
    }
  }

  const actions = video !== null && canDecide && (video.status === 'review' || video.status === 'approved') && (
    <>
      {video.status === 'review' && (
        <Button size="sm" variant="outline" onClick={() => void decide(null)} disabled={busy || veiled}>
          <Check aria-hidden="true" />
          {t('queue.approve')}
        </Button>
      )}
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          setReason('');
          setRejecting(true);
        }}
        disabled={busy}
      >
        <X aria-hidden="true" />
        {t('queue.reject')}
      </Button>
    </>
  );

  return (
    <SectionCard icon={Video} title={t('user.section.video')} actions={actions}>
      {read.isPending ? (
        <TableSkeleton rows={1} />
      ) : read.isError ? (
        <LoadError error={read.error} onRetry={() => void read.refetch()} />
      ) : video === null ? (
        <EmptyState compact icon={VideoOff} title={t('user.noVideo')} />
      ) : (
        <div className="grid gap-4 sm:grid-cols-[12rem_minmax(0,1fr)]">
          <div className="relative grid aspect-[9/16] w-full max-w-48 place-items-center overflow-hidden rounded-xl bg-black ring-1 ring-border">
            {video.url && !veiled ? (
              <video
                key={video.id}
                src={video.url}
                poster={video.posterUrl}
                controls
                muted
                playsInline
                preload="metadata"
                aria-label={t('videos.player', { name: user.name ?? user.id })}
                className="size-full object-contain"
              />
            ) : video.posterUrl ? (
              <img src={video.posterUrl} alt="" className={cn('size-full object-cover', veiled && 'scale-110 blur-2xl')} />
            ) : (
              <span className="text-muted-foreground">
                <VideoOff className="size-8" strokeWidth={1.5} aria-hidden="true" />
                <span className="sr-only">{t('videos.noFile')}</span>
              </span>
            )}
            {video.url && veiled && (
              <Button variant="outline" size="sm" className="absolute shadow-raised" onClick={() => setRevealed(video.id)}>
                <Eye aria-hidden="true" />
                {t('videos.show')}
              </Button>
            )}
          </div>
          <div className="grid content-start gap-3">
            <span className="flex flex-wrap items-center gap-2">
              <Badge variant={statusVariant[video.status]} dot>
                {t(`photoStatus.${video.status}` as MessageKey)}
              </Badge>
              {video.rejectReason && <span className="text-xs font-medium text-destructive">{t(`reason.photo.${video.rejectReason}` as MessageKey)}</span>}
            </span>
            {video.modFlags.length > 0 && (
              <span className="flex flex-wrap gap-1">
                {video.modFlags.map((flag) => (
                  <Badge key={flag} variant={flag === 'nudity' || flag === 'possible_minor' ? 'destructive' : 'outline'}>
                    {t(`modFlag.${flag}` as MessageKey)}
                  </Badge>
                ))}
              </span>
            )}
            <dl className="grid gap-2 text-sm">
              {video.durationMs !== null && (
                <div className="flex flex-wrap gap-x-2">
                  <dt className="text-muted-foreground">{t('videos.length')}</dt>
                  <dd className="tabular-nums">{formatDuration(video.durationMs / 1000, locale)}</dd>
                </div>
              )}
              <div className="flex flex-wrap gap-x-2">
                <dt className="text-muted-foreground">{t('videos.uploaded')}</dt>
                <dd>{formatDateTime(video.uploadedAt, locale)}</dd>
              </div>
              {video.decidedAt && (
                <div className="flex flex-wrap gap-x-2">
                  <dt className="text-muted-foreground">{t('videos.decided')}</dt>
                  <dd>
                    {video.decidedBy
                      ? t('videos.decidedBy', { date: formatDateTime(video.decidedAt, locale), name: video.decidedBy.displayName })
                      : t('videos.decidedAuto', { date: formatDateTime(video.decidedAt, locale) })}
                  </dd>
                </div>
              )}
            </dl>
          </div>
        </div>
      )}
      <ConfirmDialog
        open={rejecting}
        onOpenChange={(open) => !open && !busy && setRejecting(false)}
        title={t('videos.reject.title', { name: user.name ?? user.id })}
        description={null}
        confirmLabel={t('queue.reject')}
        destructive
        busy={busy}
        confirmDisabled={!reason}
        onConfirm={() => reason && void decide(reason as PhotoRejectReason)}
      >
        <ReasonPicker label={t('photos.reason')} options={options} value={reason} onChange={setReason} onConfirm={() => reason && void decide(reason as PhotoRejectReason)} />
      </ConfirmDialog>
    </SectionCard>
  );
}
