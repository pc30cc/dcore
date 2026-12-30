import type { AdminFaceDecision, AdminQueueFace, VerificationPrompt, VerificationRejectReason } from '@app/shared';
import { ArrowLeft, ArrowRight, Check, ChevronDown, Clock, Eye, ImageOff, LoaderCircle, Lock, RotateCw, ScanFace, Smile, X, type LucideIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '@/components/layout/PageHeader';
import { ReasonPicker } from '@/components/moderation/ReasonPicker';
import { LoadError } from '@/components/QueryState';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHead } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { Avatar, UserRef } from '@/components/UserRef';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { apiFile, apiRequest } from '@/lib/api';
import { factsOf, formatDateTime, formatNumber, regionName } from '@/lib/format';
import { asApiError, isAbort, type ApiError } from '@/lib/http';
import { faceReasons, positionText } from '@/lib/moderation';
import { problemText, videoConflictText } from '@/lib/problemText';
import { dropFaceCheck, queryClient, queryKeys, useFaceQueue } from '@/lib/queries';
import { useQueueKeys } from '@/lib/queueKeys';
import { can } from '@/lib/session';
import { formatDue, useNow } from '@/lib/support';
import { showToast } from '@/lib/toast';
import { motionBehavior } from '@/lib/useSelectedInView';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { EmptyQueue, Kbd, QueueKeysHint, QueuePosition, QueueProgress, RefreshButton } from './QueueParts';

/** Below lg the list is under the check: a tap on a person brings the check into view. */
const WIDE = '(min-width: 64rem)';
/** A clip is fetched once its check has stayed on screen this long: passing by with J and K opens, and records, nothing. */
const SETTLE_MS = 250;
const DAY_MS = 24 * 3_600_000;

const promptIcon: Readonly<Record<VerificationPrompt, LucideIcon>> = { turn_right: ArrowRight, turn_left: ArrowLeft, smile: Smile, blink: Eye };

const statusTone: Readonly<Record<AdminQueueFace['earlier'][number]['status'], 'muted' | 'warning' | 'success' | 'destructive'>> = {
  started: 'muted',
  review: 'warning',
  approved: 'success',
  rejected: 'destructive',
  expired: 'muted',
  lapsed: 'muted',
};

/** How long a check has waited, and what is left once its clip is closer to being deleted unseen than to the day it came. */
function waitOf(check: AdminQueueFace, now: number): { waited: number; closing: number | null } {
  const waited = Math.max(0, now - Date.parse(check.sentAt));
  const left = Math.max(0, Date.parse(check.expiresAt) - now);
  return { waited, closing: left < DAY_MS && left < waited ? left : null };
}

/**
 * `/moderation/faces`: face checks waiting for a human, oldest first. The
 * clip of the check on screen loops without sound beside the person's
 * approved photos, under the movements that were asked and how the person's
 * earlier checks ended. A says it is the same person, R that it is not this
 * time, with a reason (a digit chooses, Enter sends), J and K move; the two
 * buttons stay in view while a tall check is scrolled.
 * The list of those waiting is one tab stop with the arrow keys. A decided
 * check leaves the list (said in the live region) and the next one comes up;
 * the next page is read when few are left.
 *
 * Watching and deciding need `users.verify`; without it the page shows who
 * waits. A yes needs the clip: it can be given once the clip is there. The
 * clip's bytes come from the API and live only while its check is shown,
 * never from a link.
 */
export function FaceQueuePage() {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const canDecide = can(me, 'users.verify');
  const now = useNow();
  const queue = useFaceQueue();
  const items = useMemo(() => queue.data?.pages.flatMap((page) => page.items) ?? [], [queue.data]);
  const waiting = Math.max(items.length, queue.data?.pages.at(-1)?.waiting ?? 0);
  const [focus, setFocus] = useState(0);
  const [rejecting, setRejecting] = useState<AdminQueueFace | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<MessageKey | null>(null);
  /** The check whose clip is on screen: only that one can be approved. */
  const [watched, setWatched] = useState<string | null>(null);
  const index = Math.min(focus, Math.max(0, items.length - 1));
  const current = items[index];
  const rows = useRef<(HTMLButtonElement | null)[]>([]);
  const list = useRef<HTMLUListElement>(null);
  const pane = useRef<HTMLElement>(null);
  /** The keyboard focus was on a person that left: it goes to the one now selected. */
  const refocus = useRef(false);

  const { hasNextPage, isFetchingNextPage, fetchNextPage } = queue;
  const position = (n: number) => positionText(t, t('queue.kind.face'), n, waiting, false);
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && items.length - index <= 3) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, items.length, index]);

  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    rows.current[index]?.focus();
  }, [items, index]);

  function select(to: number) {
    const next = Math.max(0, Math.min(to, items.length - 1));
    setFocus(next);
    setDone(null);
    if (list.current?.contains(document.activeElement)) rows.current[next]?.focus();
  }

  function onListKey(event: KeyboardEvent<HTMLUListElement>) {
    const moves: Record<string, number> = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: items.length - 1 };
    const to = moves[event.key];
    if (to === undefined) return;
    event.preventDefault();
    select(to);
  }

  function tap(i: number) {
    select(i);
    if (!window.matchMedia?.(WIDE).matches) pane.current?.scrollIntoView?.({ block: 'start', behavior: motionBehavior() });
  }

  function leave(check: AdminQueueFace) {
    refocus.current = list.current?.contains(document.activeElement) === true;
    dropFaceCheck(check.id);
    // The person's page shows the badge (or its absence) on its next read.
    void queryClient.invalidateQueries({ queryKey: ['user', check.user.id] });
  }

  /** Decided elsewhere, over or gone: it is not this queue's any more. */
  function gone(check: AdminQueueFace, failure: ApiError) {
    showToast((t) => videoConflictText(failure, t) ?? t('queue.alreadyDecided'), 'error', 6_000);
    leave(check);
    setRejecting(null);
    // The whole queue answers like this once the face check is turned off.
    if (failure.code === 'not_found') void queryClient.invalidateQueries({ queryKey: queryKeys.faceQueue });
  }

  async function decide(check: AdminQueueFace, rejectWith: VerificationRejectReason | null) {
    if (busy) return;
    setBusy(true);
    try {
      const path = `/v1/admin/moderation/faces/${check.id}/${rejectWith ? 'reject' : 'approve'}`;
      const result = await apiRequest<AdminFaceDecision>(path, { method: 'POST', body: rejectWith ? { reason: rejectWith } : {} });
      leave(check);
      setRejecting(null);
      setDone(rejectWith ? 'photos.rejected' : result.superLike ? 'faces.approvedGift' : 'photos.approved');
      if (result.sideEffects === 'failed') showToast((t) => t('common.sideEffectsLate'), 'info', 6_000);
    } catch (error) {
      const failure = asApiError(error);
      if (failure.code === 'conflict' || failure.code === 'not_found') gone(check, failure);
      else showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  function openReject(check: AdminQueueFace) {
    setReason('');
    setRejecting(check);
  }

  const canApprove = watched !== null && current?.id === watched;
  useQueueKeys({
    enabled: current !== undefined && !busy,
    onApprove: canDecide && current && canApprove ? () => void decide(current, null) : undefined,
    onReject: canDecide && current ? () => openReject(current) : undefined,
    onNext: () => select(index + 1),
    onPrevious: () => select(index - 1),
  });

  const options = useMemo(() => faceReasons.map((name) => ({ value: name, label: t(`reason.face.${name}` as MessageKey) })), [t]);
  const name = (check: AdminQueueFace) => check.user.name ?? check.user.id;
  const span = (ms: number) => formatDue(ms, locale, { minutes: false });
  // The first in line, whichever is on screen.
  const oldest = items[0] && waitOf(items[0], now);
  // Turned off, the queue does not exist for the API.
  const off = queue.isError && asApiError(queue.error).code === 'not_found';

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        icon={ScanFace}
        title={t('faces.title')}
        meta={
          current && !off ? (
            <>
              <QueueProgress text={position(index + 1)} />
              {oldest && (
                <Badge variant={oldest.closing !== null ? 'destructive' : oldest.waited >= DAY_MS ? 'warning' : 'muted'}>
                  <Clock aria-hidden="true" />
                  {t('faces.oldest', { time: span(oldest.waited) })}
                </Badge>
              )}
              <QueueKeysHint approve={canDecide} reject={canDecide} className="hidden md:flex" />
            </>
          ) : undefined
        }
        actions={<RefreshButton onClick={() => void queue.refetch()} busy={queue.isFetching} />}
      />
      {current && !off && <QueuePosition text={position(index + 1)} done={done && t(done)} />}
      {queue.isPending ? (
        <QueueSkeleton />
      ) : off ? (
        <Card className="py-0">
          <EmptyState
            icon={ScanFace}
            title={t('faces.off')}
            body={t('faces.off.body')}
            action={
              can(me, 'config.read') ? (
                <Button asChild variant="outline">
                  <Link to="/app/config">{t('nav.appConfig')}</Link>
                </Button>
              ) : undefined
            }
          />
        </Card>
      ) : queue.isError && items.length === 0 ? (
        <LoadError error={queue.error} onRetry={() => void queue.refetch()} />
      ) : !current ? (
        <>
          {done && <QueuePosition text="" done={t(done)} />}
          <EmptyQueue icon={ScanFace} text={t('faces.empty')} />
        </>
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,18rem)]">
          <section
            ref={pane}
            className="grid min-w-0 scroll-mt-20 rounded-xl border bg-card text-card-foreground shadow-card lg:sticky lg:top-20"
            aria-label={t('faces.focused')}
          >
            <Person check={current} now={now} />
            <Brief check={current} />
            {/* Side by side at every width: the comparison is the work. Keyed by the check, so the next one starts afresh. */}
            <div className={FRAMES}>
              <div className="relative grid aspect-[9/16] w-full place-items-center overflow-hidden rounded-lg bg-black text-white/80 sm:h-(--frame) sm:w-auto">
                {canDecide ? <Clip key={current.id} check={current} name={name(current)} onWatch={setWatched} onGone={(failure) => gone(current, failure)} /> : <LockedClip />}
              </div>
              <Photos key={current.id} photos={current.photos} />
            </div>
            {canDecide && (
              <div className="sticky bottom-0 grid grid-cols-2 gap-2 rounded-b-xl border-t bg-card px-4 py-4 sm:px-5">
                <Button gradient onClick={() => void decide(current, null)} disabled={busy || !canApprove} aria-keyshortcuts="A">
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
          <Card className="gap-0 py-0">
            <CardHead title={t('faces.list')} hint={formatNumber(waiting, locale)} />
            <ul ref={list} className="grid gap-0.5 p-2" aria-label={t('faces.list')} onKeyDown={onListKey}>
              {items.map((check, i) => {
                const wait = waitOf(check, now);
                const sent = t('faces.sent', { time: span(wait.waited) });
                const closing = wait.closing === null ? null : t('faces.expires', { time: span(wait.closing) });
                return (
                  <li key={check.id}>
                    <button
                      ref={(node) => {
                        rows.current[i] = node;
                      }}
                      type="button"
                      tabIndex={i === index ? 0 : -1}
                      onClick={() => tap(i)}
                      onFocus={() => i !== index && setFocus(i)}
                      aria-current={i === index ? 'true' : undefined}
                      aria-label={factsOf([name(check), sent, closing].filter((part) => part !== null), locale)}
                      className="group relative flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-start transition-colors hover:bg-muted/70 aria-[current=true]:bg-primary-soft"
                    >
                      <span aria-hidden="true" className="absolute inset-y-2.5 start-0 hidden w-[3px] rounded-full bg-primary group-aria-[current=true]:block" />
                      <Avatar url={check.photos[0]?.thumbUrl ?? check.user.photoUrl} size={40} />
                      <span className="grid min-w-0 flex-1 justify-items-start gap-0.5">
                        <span dir="auto" className="max-w-full truncate text-sm leading-snug font-semibold">
                          {name(check)}
                        </span>
                        <span className="text-xs text-muted-foreground">{sent}</span>
                        {closing && <span className="text-xs font-medium text-destructive">{closing}</span>}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {queue.hasNextPage && (
              <div className="border-t p-3 text-center">
                <Button variant="outline" size="sm" onClick={() => void queue.fetchNextPage()} disabled={queue.isFetchingNextPage}>
                  <ChevronDown aria-hidden="true" />
                  {t('common.loadMore')}
                </Button>
              </div>
            )}
          </Card>
        </div>
      )}
      <ConfirmDialog
        open={rejecting !== null}
        onOpenChange={(open) => !open && !busy && setRejecting(null)}
        title={t('faces.reject.title', { name: rejecting ? name(rejecting) : '' })}
        description={t('faces.reject.body')}
        confirmLabel={t('queue.reject')}
        destructive
        busy={busy}
        confirmDisabled={!reason}
        onConfirm={() => rejecting && reason && void decide(rejecting, reason as VerificationRejectReason)}
      >
        <ReasonPicker label={t('photos.reason')} options={options} value={reason} onChange={setReason} onConfirm={() => rejecting && reason && void decide(rejecting, reason as VerificationRejectReason)} />
      </ConfirmDialog>
    </div>
  );
}

/**
 * The clip and the photos beside it. From 640 px the clip is as tall as the
 * window leaves between what is over it and the two buttons (`--frame`; in a
 * low window faces stay large and the page scrolls), and the photo with its
 * thumbnails ends where the clip does.
 */
const FRAMES = 'grid grid-cols-2 items-start gap-3 px-4 pb-4 [--frame:clamp(26rem,calc(100vh-28.5rem),40rem)] sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-4 sm:px-5';
/** The small heading of a part of the check. */
const PART = 'text-xs leading-6 font-semibold text-muted-foreground';

/** Who sent the check, and since when it waits. */
function Person({ check, now }: { check: AdminQueueFace; now: number }) {
  const { t, locale } = useI18n();
  const { waited, closing } = waitOf(check, now);
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 pt-4 pb-3.5 sm:px-5">
      <UserRef user={check.user} size={40} />
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem] text-muted-foreground">
        {check.user.age !== null && <span>{t('photos.age', { age: formatNumber(check.user.age, locale) })}</span>}
        {check.user.gender && <span>{t(`gender.${check.user.gender}` as MessageKey)}</span>}
        {check.user.country && <span>{regionName(check.user.country, locale)}</span>}
        <span title={formatDateTime(check.sentAt, locale)}>{t('faces.sent', { time: formatDue(waited, locale, { minutes: false }) })}</span>
        {closing !== null && <Badge variant="destructive">{t('faces.expires', { time: formatDue(closing, locale, { minutes: false }) })}</Badge>}
      </p>
    </div>
  );
}

/**
 * The clip of the check on screen, looped and silent. Its bytes are asked of
 * the API, which records each view, and are let go with the check.
 */
function Clip({ check, name, onWatch, onGone }: { check: AdminQueueFace; name: string; onWatch: (id: string | null) => void; onGone: (failure: ApiError) => void }) {
  const { t } = useI18n();
  const [src, setSrc] = useState<string | null>(null);
  const [failure, setFailure] = useState<ApiError | 'unplayable' | null>(null);
  const [attempt, setAttempt] = useState(0);
  const refused = useRef(onGone);
  useEffect(() => {
    refused.current = onGone;
  });

  useEffect(() => {
    const leaving = new AbortController();
    let url: string | null = null;
    async function open() {
      try {
        const clip = await apiFile(`/v1/admin/moderation/faces/${check.id}/clip`, { method: 'POST', body: {}, accept: 'video/mp4', signal: leaving.signal });
        if (leaving.signal.aborted) return;
        url = URL.createObjectURL(clip);
        setSrc(url);
        onWatch(check.id);
      } catch (error) {
        if (leaving.signal.aborted || isAbort(error)) return;
        const failed = asApiError(error);
        if (failed.code === 'conflict') refused.current(failed);
        else setFailure(failed);
      }
    }
    const timer = window.setTimeout(() => void open(), SETTLE_MS);
    return () => {
      window.clearTimeout(timer);
      leaving.abort();
      if (url) URL.revokeObjectURL(url);
      onWatch(null);
    };
  }, [check.id, attempt, onWatch]);

  if (failure) {
    return (
      <div role="alert" className="grid justify-items-center gap-2 px-3 text-center text-sm">
        <p className="font-medium text-white">{t('faces.clip.failed')}</p>
        {failure !== 'unplayable' && (
          <p className="text-xs leading-relaxed">
            <Worded text={(t, lang) => problemText(failure, t, lang)} />
          </p>
        )}
        <Button
          variant="outline"
          size="sm"
          className="mt-1 text-foreground"
          onClick={() => {
            setFailure(null);
            setSrc(null);
            setAttempt((n) => n + 1);
          }}
        >
          <RotateCw aria-hidden="true" />
          {t('common.retry')}
        </Button>
      </div>
    );
  }
  if (!src) {
    return (
      <span role="status">
        <LoaderCircle className="size-6 animate-spin" strokeWidth={1.75} aria-hidden="true" />
        <span className="sr-only">{t('common.loading')}</span>
      </span>
    );
  }
  return (
    <video
      src={src}
      autoPlay
      loop
      muted
      playsInline
      controls
      disablePictureInPicture
      aria-label={t('faces.clip', { name })}
      className="absolute inset-0 size-full object-contain"
      onError={() => {
        setFailure('unplayable');
        onWatch(null);
      }}
    />
  );
}

/** In the clip's place for an admin who may see the queue but not the clips. */
function LockedClip() {
  const { t } = useI18n();
  return (
    <div className="grid justify-items-center gap-2 px-3 text-center text-xs leading-relaxed sm:text-sm">
      <Lock className="size-5" strokeWidth={1.75} aria-hidden="true" />
      <p>{t('faces.clip.locked', { permission: t('permission.users.verify') })}</p>
    </div>
  );
}

/** What the person was asked to do, in order, and how their earlier checks ended, newest first. */
function Brief({ check }: { check: AdminQueueFace }) {
  const { t, locale } = useI18n();
  const turns = check.prompts.some((prompt) => prompt === 'turn_right' || prompt === 'turn_left');
  return (
    <dl className="mx-4 mb-3 grid gap-x-5 rounded-lg bg-muted px-3.5 py-2.5 text-[0.8125rem] sm:mx-5 sm:mb-4 sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-y-1.5">
      <dt className={PART}>{t('faces.prompts')}</dt>
      <dd className="flex min-h-6 flex-wrap items-center gap-x-5 gap-y-1 max-sm:mb-2">
        <ol className="flex flex-wrap items-center gap-x-5 gap-y-1">
          {check.prompts.map((prompt, i) => {
            const Icon = promptIcon[prompt];
            return (
              <li key={prompt} className="flex items-center gap-1.5 font-semibold">
                <span aria-hidden="true" className="text-xs font-medium text-muted-foreground tabular-nums">
                  {formatNumber(i + 1, locale)}
                </span>
                <Icon className="size-4 shrink-0 text-primary" aria-hidden="true" />
                {t(`facePrompt.${prompt}` as MessageKey)}
              </li>
            );
          })}
        </ol>
        {turns && <span className="text-xs text-muted-foreground">{t('faces.prompts.side')}</span>}
      </dd>
      <dt className={PART}>{t('faces.earlier')}</dt>
      <dd className="grid min-h-6 content-center">
        {check.earlier.length === 0 ? (
          <span className="text-muted-foreground">{t('faces.earlier.none')}</span>
        ) : (
          <ul className="grid gap-1">
            {check.earlier.map((each) => {
              const at = each.decidedAt ?? each.sentAt;
              return (
                <li key={each.id} className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <Badge variant={statusTone[each.status]} dot>
                    {t(`faceStatus.${each.status}` as MessageKey)}
                  </Badge>
                  {each.reason && <span>{t(`reason.face.${each.reason}` as MessageKey)}</span>}
                  {at && <span className="text-xs text-muted-foreground">{formatDateTime(at, locale)}</span>}
                </li>
              );
            })}
          </ul>
        )}
      </dd>
    </dl>
  );
}

/** The approved photos: one large beside the clip (the main one first), the others a tap away. */
function Photos({ photos }: { photos: AdminQueueFace['photos'] }) {
  const { t, locale } = useI18n();
  const [shown, setShown] = useState(0);
  const photo = photos[shown];
  const label = (position: number) => (position === 0 ? t('faces.photo.main') : t('faces.photo.other', { n: formatNumber(position + 1, locale) }));
  return (
    <div className="grid min-w-0 gap-3">
      {photo?.url ? (
        <img
          src={photo.url}
          alt={label(photo.position)}
          width={photo.width ?? undefined}
          height={photo.height ?? undefined}
          className="h-auto max-w-full rounded-lg bg-muted sm:max-h-[calc(var(--frame)-6.25rem)] sm:w-auto"
        />
      ) : (
        <span className="grid aspect-[4/5] w-full place-content-center justify-items-center gap-2 rounded-lg bg-muted px-3 text-center text-xs text-muted-foreground sm:max-h-[calc(var(--frame)-6.25rem)]">
          <ImageOff className="size-6" strokeWidth={1.5} aria-hidden="true" />
          {t('faces.photo.none')}
        </span>
      )}
      <div className="grid gap-2">
        <h2 className={PART}>{t('faces.photos')}</h2>
        <ul className="flex flex-wrap gap-2">
          {photos.map((each, i) => (
            <li key={each.id}>
              <button
                type="button"
                aria-pressed={i === shown}
                aria-label={label(each.position)}
                title={label(each.position)}
                onClick={() => setShown(i)}
                className={cn('block size-11 overflow-hidden rounded-lg bg-muted ring-1 ring-border transition-shadow hover:shadow-raised sm:size-14', i === shown && 'ring-2 ring-primary ring-offset-2 ring-offset-card')}
              >
                {each.thumbUrl ? (
                  <img src={each.thumbUrl} alt="" loading="lazy" className="size-full object-cover" />
                ) : (
                  <span className="grid size-full place-items-center text-muted-foreground" aria-hidden="true">
                    <ImageOff className="size-4" strokeWidth={1.75} />
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** The queue while it loads: a check with its clip and photo, and the list beside it. */
function QueueSkeleton() {
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,18rem)]" aria-hidden="true">
      <div className="grid gap-4 rounded-xl border bg-card pt-4 text-card-foreground shadow-card">
        <div className="flex items-center gap-3 px-4 sm:px-5">
          <Skeleton className="size-10 shrink-0 rounded-full" />
          <Skeleton className="h-3.5 w-32" />
        </div>
        <div className={FRAMES}>
          <Skeleton className="aspect-[9/16] w-full rounded-lg sm:h-(--frame) sm:w-auto" />
          <Skeleton className="aspect-[4/5] w-full rounded-lg sm:max-h-[calc(var(--frame)-6.25rem)]" />
        </div>
      </div>
      <Skeleton className="h-80 w-full rounded-xl" />
    </div>
  );
}
