import type { AdminQueueVideo, AdminVideoDecision, PhotoRejectReason } from '@app/shared';
import { Check, ChevronDown, Eye, EyeOff, ShieldCheck, Video, VideoOff, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { PageHeader } from '@/components/layout/PageHeader';
import { ReasonPicker } from '@/components/moderation/ReasonPicker';
import { LoadError } from '@/components/QueryState';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { UserRef } from '@/components/UserRef';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { apiRequest } from '@/lib/api';
import { factsOf, formatDateTime, formatDuration, formatNumber, regionName } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { isSensitive, positionText, videoReasons } from '@/lib/moderation';
import { problemText, videoConflictText } from '@/lib/problemText';
import { dropFromPages, queryClient, queryKeys, useReasons, useVideoQueue } from '@/lib/queries';
import { useQueueKeys } from '@/lib/queueKeys';
import { motionBehavior } from '@/lib/useSelectedInView';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { EmptyQueue, Kbd, QueueKeysHint, QueuePosition, QueueProgress, RefreshButton } from './QueueParts';

const flagTone = (flag: string) => (flag === 'nudity' || flag === 'possible_minor' ? 'destructive' : 'warning');

/** Below lg the decision pane sits above the grid: a tap on a poster brings it into view. */
const WIDE = '(min-width: 64rem)';

/**
 * `/moderation/videos`: profile videos waiting for a human, oldest first.
 * The focused one plays in the pane (muted, with its controls) beside the
 * person; A approves it, R rejects it with a reason (a digit chooses, Enter
 * sends), J and K move. The poster grid is one tab stop: the arrow keys
 * move the focus and the selection together. A decided video leaves the
 * list (said in the live region) and the next one is focused; the next
 * page is read when few are left. A video whose frames were labelled
 * nudity or a possible minor shows only a veiled poster, and no player,
 * until the admin chooses to look.
 */
export function VideoQueuePage() {
  const { t, locale, dir } = useI18n();
  const { me } = useSession();
  const canDecide = can(me, 'moderation.decide');
  const queue = useVideoQueue();
  const items = useMemo(() => queue.data?.pages.flatMap((page) => page.items) ?? [], [queue.data]);
  const [focus, setFocus] = useState(0);
  const [rejecting, setRejecting] = useState<AdminQueueVideo | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<MessageKey | null>(null);
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(() => new Set());
  const index = Math.min(focus, Math.max(0, items.length - 1));
  const current = items[index];
  const thumbs = useRef<(HTMLButtonElement | null)[]>([]);
  const grid = useRef<HTMLUListElement>(null);
  const pane = useRef<HTMLElement>(null);
  /** The keyboard focus was on a poster that left: it goes to the one now selected. */
  const refocus = useRef(false);
  const hidden = (video: AdminQueueVideo) => isSensitive(video.modFlags) && !revealed.has(video.id);
  const reveal = (video: AdminQueueVideo) => setRevealed((set) => new Set(set).add(video.id));

  const { hasNextPage, isFetchingNextPage, fetchNextPage } = queue;
  const position = (n: number) => positionText(t, t('queue.kind.video'), n, items.length, hasNextPage);
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && items.length - index <= 3) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, items.length, index]);

  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    thumbs.current[index]?.focus();
  }, [items, index]);

  function select(to: number) {
    const next = Math.max(0, Math.min(to, items.length - 1));
    setFocus(next);
    setDone(null);
    if (grid.current?.contains(document.activeElement)) thumbs.current[next]?.focus();
  }

  function onGridKey(event: KeyboardEvent<HTMLUListElement>) {
    const columns = Math.max(1, getComputedStyle(event.currentTarget).gridTemplateColumns.split(' ').filter(Boolean).length);
    const forward = dir === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
    const back = dir === 'rtl' ? 'ArrowRight' : 'ArrowLeft';
    const moves: Record<string, number> = {
      [forward]: index + 1,
      [back]: index - 1,
      ArrowDown: index + columns,
      ArrowUp: index - columns,
      Home: 0,
      End: items.length - 1,
    };
    const to = moves[event.key];
    if (to === undefined) return;
    event.preventDefault();
    select(to);
  }

  function tap(i: number) {
    select(i);
    if (!window.matchMedia?.(WIDE).matches) pane.current?.scrollIntoView?.({ block: 'start', behavior: motionBehavior() });
  }

  function leave(video: AdminQueueVideo) {
    refocus.current = grid.current?.contains(document.activeElement) === true;
    dropFromPages<AdminQueueVideo>(queryKeys.videoQueue, (item) => item.id !== video.id);
    // The person's page shows the video as decided on its next read.
    void queryClient.invalidateQueries({ queryKey: ['user', video.user.id] });
  }

  async function decide(video: AdminQueueVideo, rejectWith: PhotoRejectReason | null) {
    if (busy) return;
    setBusy(true);
    try {
      const path = `/v1/admin/moderation/videos/${video.id}/${rejectWith ? 'reject' : 'approve'}`;
      // `from`: decided by someone else since this queue was read is a 409 that keeps their decision.
      const result = await apiRequest<AdminVideoDecision>(path, { method: 'POST', body: rejectWith ? { reason: rejectWith, from: 'review' } : { from: 'review' } });
      leave(video);
      setRejecting(null);
      setDone(rejectWith ? 'photos.rejected' : 'photos.approved');
      if (result.sideEffects === 'failed') showToast((t) => t('common.sideEffectsLate'), 'info', 6_000);
    } catch (error) {
      const failure = asApiError(error);
      if (failure.code === 'conflict' || failure.code === 'not_found') {
        // Decided elsewhere, still processing or gone: it is not this queue's any more.
        showToast((t) => videoConflictText(failure, t) ?? t('queue.alreadyDecided'), 'error', 6_000);
        leave(video);
        setRejecting(null);
      } else {
        showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
        // A reason that is not offered any more: the picker shows the ones that are.
        if (failure.code === 'field_invalid') {
          setReason('');
          void queryClient.invalidateQueries({ queryKey: queryKeys.reasons });
        }
      }
    } finally {
      setBusy(false);
    }
  }

  function openReject(video: AdminQueueVideo) {
    setReason('');
    setRejecting(video);
  }

  /** A veiled video is never approved unseen: the first approve shows it, the next one decides. */
  function approveOrReveal(video: AdminQueueVideo) {
    if (hidden(video)) reveal(video);
    else void decide(video, null);
  }

  useQueueKeys({
    enabled: current !== undefined && !busy,
    onApprove: canDecide && current ? () => approveOrReveal(current) : undefined,
    onReject: canDecide && current ? () => openReject(current) : undefined,
    onNext: () => select(index + 1),
    onPrevious: () => select(index - 1),
  });

  const rules = useReasons().data?.photoRules;
  const options = useMemo(() => videoReasons(rules).map((name) => ({ value: name, label: t(`reason.photo.${name}` as MessageKey) })), [t, rules]);
  const name = (video: AdminQueueVideo) => video.user.name ?? video.user.id;

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        icon={Video}
        title={t('videos.title')}
        meta={
          current ? (
            <>
              <QueueProgress text={position(index + 1)} />
              <QueueKeysHint approve={canDecide} reject={canDecide} className="hidden md:flex" />
            </>
          ) : undefined
        }
        actions={<RefreshButton onClick={() => void queue.refetch()} busy={queue.isFetching} />}
      />
      {current && <QueuePosition text={position(index + 1)} done={done && t(done)} />}
      {queue.isPending ? (
        <QueueSkeleton />
      ) : queue.isError && items.length === 0 ? (
        <LoadError error={queue.error} onRetry={() => void queue.refetch()} />
      ) : !current ? (
        <>
          {done && <QueuePosition text="" done={t(done)} />}
          <EmptyQueue icon={Video} />
        </>
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
          <div className="grid gap-4">
            <ul ref={grid} className="grid grid-cols-3 gap-2.5 sm:grid-cols-4 sm:gap-3" aria-label={t('videos.title')} onKeyDown={onGridKey}>
              {items.map((video, i) => (
                <li key={video.id}>
                  <button
                    ref={(node) => {
                      thumbs.current[i] = node;
                    }}
                    type="button"
                    tabIndex={i === index ? 0 : -1}
                    onClick={() => tap(i)}
                    onFocus={() => i !== index && setFocus(i)}
                    aria-current={i === index ? 'true' : undefined}
                    aria-label={factsOf([name(video), position(i + 1), ...video.modFlags.map((flag) => t(`modFlag.${flag}` as MessageKey))], locale)}
                    className={cn(
                      'group relative block aspect-[9/16] w-full overflow-hidden rounded-xl bg-muted shadow-card ring-1 ring-border transition-shadow hover:shadow-raised',
                      i === index && 'ring-2 ring-primary ring-offset-2 ring-offset-background',
                    )}
                  >
                    {video.posterUrl ? (
                      <img src={video.posterUrl} alt="" loading="lazy" className={cn('size-full object-cover', hidden(video) && 'scale-110 blur-xl')} />
                    ) : (
                      <span className="grid size-full place-items-center text-muted-foreground" aria-hidden="true">
                        <VideoOff className="size-6" strokeWidth={1.75} />
                      </span>
                    )}
                    {video.posterUrl && hidden(video) && (
                      <span className="absolute inset-0 m-auto grid size-9 place-items-center rounded-full bg-black/40 text-white" aria-hidden="true">
                        <EyeOff className="size-4" strokeWidth={1.75} />
                      </span>
                    )}
                    {video.durationMs !== null && (
                      <span className="absolute start-2 bottom-2 rounded-md bg-black/60 px-1.5 py-0.5 text-[0.6875rem] font-medium text-white tabular-nums" aria-hidden="true">
                        {formatDuration(video.durationMs / 1000, locale)}
                      </span>
                    )}
                    {isSensitive(video.modFlags) && <span className="absolute end-2 top-2 size-2.5 rounded-full bg-destructive-dot ring-2 ring-card" aria-hidden="true" />}
                  </button>
                </li>
              ))}
            </ul>
            {queue.hasNextPage && (
              <div className="text-center">
                <Button variant="outline" size="sm" onClick={() => void queue.fetchNextPage()} disabled={queue.isFetchingNextPage}>
                  <ChevronDown aria-hidden="true" />
                  {t('common.loadMore')}
                </Button>
              </div>
            )}
          </div>
          <section
            ref={pane}
            className="order-first grid scroll-mt-20 overflow-hidden rounded-xl border bg-card text-card-foreground shadow-card lg:sticky lg:top-20 lg:order-none"
            aria-label={t('videos.focused')}
          >
            <div className="relative m-3 mb-0 grid max-h-[64vh] place-items-center overflow-hidden rounded-lg bg-black">
              {current.url && !hidden(current) ? (
                // Keyed by the video: moving on starts the next one from its poster, never mid-way through the last.
                <video
                  key={current.id}
                  src={current.url}
                  poster={current.posterUrl}
                  controls
                  muted
                  playsInline
                  preload="metadata"
                  aria-label={t('videos.player', { name: name(current) })}
                  className="max-h-[64vh] w-full object-contain"
                />
              ) : current.posterUrl ? (
                <img src={current.posterUrl} alt="" className={cn('max-h-[64vh] w-full object-contain', hidden(current) && 'scale-110 blur-2xl')} />
              ) : (
                <span className="grid aspect-[9/16] max-h-[64vh] w-full place-items-center text-muted-foreground">
                  <VideoOff className="size-10" strokeWidth={1.5} aria-hidden="true" />
                  <span className="sr-only">{t('videos.noFile')}</span>
                </span>
              )}
              {current.url && hidden(current) && (
                <Button variant="outline" className="absolute shadow-raised" onClick={() => reveal(current)}>
                  <Eye aria-hidden="true" />
                  {t('videos.show')}
                </Button>
              )}
            </div>
            <div className="grid gap-4 px-5 pt-4 pb-5">
              {current.modFlags.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {current.modFlags.map((flag) => (
                    <Badge key={flag} variant={flagTone(flag)} dot>
                      {t(`modFlag.${flag}` as MessageKey)}
                    </Badge>
                  ))}
                </div>
              )}
              <div className="grid gap-2">
                <UserRef user={current.user} size={40} />
                <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem] text-muted-foreground">
                  {current.user.age !== null && <span>{t('photos.age', { age: formatNumber(current.user.age, locale) })}</span>}
                  {current.user.gender && <span>{t(`gender.${current.user.gender}` as MessageKey)}</span>}
                  {current.user.country && <span>{regionName(current.user.country, locale)}</span>}
                  {current.user.verified && (
                    <Badge variant="success">
                      <ShieldCheck aria-hidden="true" />
                      {t('user.badge.verified')}
                    </Badge>
                  )}
                </p>
              </div>
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div className="grid gap-0.5">
                  <dt className="text-xs text-muted-foreground">{t('videos.length')}</dt>
                  <dd className="tabular-nums">{current.durationMs === null ? t('videos.noLength') : formatDuration(current.durationMs / 1000, locale)}</dd>
                </div>
                <div className="grid gap-0.5">
                  <dt className="text-xs text-muted-foreground">{t('videos.uploaded')}</dt>
                  <dd>{formatDateTime(current.uploadedAt, locale)}</dd>
                </div>
              </dl>
            </div>
            {canDecide && (
              <div className="grid grid-cols-2 gap-2 border-t px-5 py-4">
                <Button gradient onClick={() => void decide(current, null)} disabled={busy || hidden(current)} aria-keyshortcuts="A">
                  <Check aria-hidden="true" />
                  {t('queue.approve')}
                  <Kbd inline>A</Kbd>
                </Button>
                <Button variant="outline" onClick={() => openReject(current)} disabled={busy} aria-keyshortcuts="R">
                  <X aria-hidden="true" />
                  {t('queue.reject')}
                  <Kbd>R</Kbd>
                </Button>
              </div>
            )}
          </section>
        </div>
      )}
      <ConfirmDialog
        open={rejecting !== null}
        onOpenChange={(open) => !open && !busy && setRejecting(null)}
        title={t('videos.reject.title', { name: rejecting ? name(rejecting) : '' })}
        description={null}
        confirmLabel={t('queue.reject')}
        destructive
        busy={busy}
        confirmDisabled={!reason}
        onConfirm={() => rejecting && reason && void decide(rejecting, reason as PhotoRejectReason)}
      >
        <ReasonPicker label={t('photos.reason')} options={options} value={reason} onChange={setReason} onConfirm={() => rejecting && reason && void decide(rejecting, reason as PhotoRejectReason)} />
      </ConfirmDialog>
    </div>
  );
}

/** The queue while it loads: posters of the grid's shape and the pane beside them. */
function QueueSkeleton() {
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]" aria-hidden="true">
      <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4 sm:gap-3">
        {Array.from({ length: 8 }, (_, i) => (
          <Skeleton key={i} className="aspect-[9/16] w-full rounded-xl" />
        ))}
      </div>
      <Skeleton className="order-first aspect-[9/16] max-h-[64vh] w-full rounded-xl lg:order-none" />
    </div>
  );
}
