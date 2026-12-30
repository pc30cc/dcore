import type { AdminPhotoDecision, AdminQueuePhoto, PhotoRejectReason } from '@app/shared';
import { Check, ChevronDown, Eye, EyeOff, Hourglass, ImageIcon, ImageOff, Settings2, ShieldCheck, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useSearchParams } from 'react-router';
import { DayField } from '@/components/form/DayField';
import { PageHeader } from '@/components/layout/PageHeader';
import { ReasonPicker } from '@/components/moderation/ReasonPicker';
import { LoadError } from '@/components/QueryState';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Segmented } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';
import { UserRef } from '@/components/UserRef';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { apiRequest } from '@/lib/api';
import { factsOf, formatDateTime, formatNumber, regionName, todayDay } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { approvedBeforeOf, approvedDayOf, isSensitive, photoReasons, positionText } from '@/lib/moderation';
import { conflictText, problemText } from '@/lib/problemText';
import { dropFromPages, queryClient, queryKeys, usePhotoQueue, useReasons } from '@/lib/queries';
import { useQueueKeys } from '@/lib/queueKeys';
import { motionBehavior } from '@/lib/useSelectedInView';
import { can } from '@/lib/session';
import { formatSpan } from '@/lib/stats';
import { useNow } from '@/lib/support';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { PhotoRulesDialog } from './PhotoRulesDialog';
import { EmptyQueue, Kbd, QueueKeysHint, QueuePosition, QueueProgress, RefreshButton } from './QueueParts';

const flagTone = (flag: string) => (flag === 'nudity' || flag === 'possible_minor' ? 'destructive' : 'warning');

/** A thumbnail's state as the bar under it (the words are beside it for a screen reader). */
const OTHER_STATUS: Readonly<Record<string, string>> = {
  approved: 'bg-success-dot',
  rejected: 'bg-destructive-dot',
};

/** Below lg the decision pane sits above the grid: a tap on a thumbnail brings it into view. */
const WIDE = '(min-width: 64rem)';

const VIEWS = ['waiting', 'approved'] as const;

/**
 * `/moderation/photos`: photos waiting for a human, oldest first, and how
 * long the oldest has waited (red past the minutes of the photo rules). The
 * focused one is shown large with the person; A approves it, R rejects it
 * with a reason (1-9 choose, Enter sends), J and K move. The grid is one
 * tab stop: the arrow keys move the focus and the selection together, so
 * the photo with the keyboard focus is the one A and R decide. A decided
 * photo leaves the list (said in the live region, no toast over the pane)
 * and the next one is focused; the next page is read when few are left. A
 * photo the checks labelled nudity or a possible minor is veiled until the
 * admin chooses to look.
 *
 * `?before=<day>`: the photos approved before that day instead, for a rule
 * that is newer than they are. They stay on people's cards meanwhile: A
 * keeps one where it is (looked at today, so it leaves this list), R
 * rejects it as any other.
 */
export function PhotoQueuePage() {
  const { t, locale, dir } = useI18n();
  const { me } = useSession();
  const canDecide = can(me, 'moderation.decide');
  const [params, setParams] = useSearchParams();
  const day = approvedDayOf(params.get('before'), todayDay());
  const again = day !== null;
  const before = day ? approvedBeforeOf(day) : null;
  const queue = usePhotoQueue(before, day !== '');
  const rules = useReasons().data?.photoRules;
  const [settings, setSettings] = useState(false);
  const items = useMemo(() => queue.data?.pages.flatMap((page) => page.items) ?? [], [queue.data]);
  const [focus, setFocus] = useState(0);
  const [rejecting, setRejecting] = useState<AdminQueuePhoto | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<MessageKey | null>(null);
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(() => new Set());
  // Another list (the waiting photos, or another day's) starts at its first photo, with nothing said of the last one's.
  const [listed, setListed] = useState(day);
  if (listed !== day) {
    setListed(day);
    setFocus(0);
    setDone(null);
    setRejecting(null);
  }
  const index = Math.min(focus, Math.max(0, items.length - 1));
  const current = items[index];
  const thumbs = useRef<(HTMLButtonElement | null)[]>([]);
  const grid = useRef<HTMLUListElement>(null);
  const pane = useRef<HTMLElement>(null);
  /** The keyboard focus was on a thumbnail that left: it goes to the one now selected. */
  const refocus = useRef(false);
  const hidden = (photo: AdminQueuePhoto) => isSensitive(photo.modFlags) && !revealed.has(photo.id);

  const { hasNextPage, isFetchingNextPage, fetchNextPage } = queue;
  const position = (n: number) => positionText(t, t('queue.kind.photo'), n, items.length, hasNextPage);
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && items.length - index <= 5) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, items.length, index]);

  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    thumbs.current[index]?.focus();
  }, [items, index]);

  /** Selects the photo at `to`; the keyboard focus follows when it is in the grid. */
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
    if (!window.matchMedia?.(WIDE).matches)
      pane.current?.scrollIntoView?.({
        block: 'start',
        behavior: motionBehavior(),
      });
  }

  function leave(photo: AdminQueuePhoto) {
    refocus.current = grid.current?.contains(document.activeElement) === true;
    dropFromPages<AdminQueuePhoto>(before === null ? queryKeys.photoQueue : queryKeys.approvedPhotos(before), (item) => item.id !== photo.id);
    // The person's page shows the photo as decided on its next read.
    void queryClient.invalidateQueries({ queryKey: ['user', photo.user.id] });
  }

  async function decide(photo: AdminQueuePhoto, rejectWith: PhotoRejectReason | null) {
    if (busy) return;
    setBusy(true);
    try {
      const path = `/v1/admin/moderation/photos/${photo.id}/${rejectWith ? 'reject' : 'approve'}`;
      // `from`: decided by someone else since this queue was read is a 409 that keeps their decision.
      const from = again ? 'approved' : 'review';
      const result = await apiRequest<AdminPhotoDecision>(path, {
        method: 'POST',
        body: rejectWith ? { reason: rejectWith, from } : { from },
      });
      leave(photo);
      setRejecting(null);
      // The photo leaving the list and the live region are the answer: a toast would cover the pane's buttons.
      setDone(rejectWith ? 'photos.rejected' : again ? 'photos.kept' : 'photos.approved');
      if (result.sideEffects === 'failed') showToast((t) => t('common.sideEffectsLate'), 'info', 6_000);
    } catch (error) {
      const failure = asApiError(error);
      const conflict = conflictText(failure, t);
      if (conflict || failure.code === 'not_found') {
        // Decided elsewhere, still processing or gone: it is not this queue's any more.
        showToast((t) => conflictText(failure, t) ?? t('queue.alreadyDecided'), 'error', 6_000);
        leave(photo);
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

  function openReject(photo: AdminQueuePhoto) {
    setReason('');
    setRejecting(photo);
  }

  /** A veiled photo is never approved unseen: the first approve shows it, the next one decides. */
  function approveOrReveal(photo: AdminQueuePhoto) {
    if (hidden(photo)) setRevealed((set) => new Set(set).add(photo.id));
    else void decide(photo, null);
  }

  useQueueKeys({
    enabled: current !== undefined && !busy,
    onApprove: canDecide && current ? () => approveOrReveal(current) : undefined,
    onReject: canDecide && current ? () => openReject(current) : undefined,
    onNext: () => select(index + 1),
    onPrevious: () => select(index - 1),
  });

  const options = useMemo(
    () =>
      photoReasons(rules).map((name) => ({
        value: name,
        label: t(`reason.photo.${name}` as MessageKey),
      })),
    [t, rules],
  );

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        icon={ImageIcon}
        title={t('photos.title')}
        meta={
          current ? (
            <>
              <QueueProgress text={position(index + 1)} />
              {/* The queue is oldest first: its first photo has waited longest. */}
              {!again && items[0] && <OldestWait since={items[0].uploadedAt} alertMinutes={rules?.alertMinutes ?? 0} />}
              <QueueKeysHint approve={canDecide} reject={canDecide} keep={again} className="hidden md:flex" />
            </>
          ) : undefined
        }
        actions={
          <>
            {can(me, 'content.write') && (
              <Button variant="outline" onClick={() => setSettings(true)}>
                <Settings2 aria-hidden="true" />
                {t('photos.rules')}
              </Button>
            )}
            <RefreshButton onClick={() => void queue.refetch()} busy={queue.isFetching || day === ''} />
          </>
        }
      />
      <div className="grid gap-3">
        <div className="flex flex-wrap items-start gap-x-5 gap-y-3">
          <Segmented
            label={t('photos.view')}
            value={again ? 'approved' : 'waiting'}
            options={VIEWS}
            text={(view) => t(view === 'waiting' ? 'photos.view.waiting' : 'photos.view.approved')}
            onChange={(view) => view !== (again ? 'approved' : 'waiting') && setParams(view === 'waiting' ? {} : { before: todayDay() }, { replace: true })}
          />
          {again && <ApprovedBefore day={day} onShow={(next) => setParams({ before: next }, { replace: true })} />}
        </div>
        {again && <p className="max-w-3xl text-xs leading-relaxed text-muted-foreground">{t('photos.before.hint')}</p>}
      </div>
      {current && <QueuePosition text={position(index + 1)} done={done && t(done)} />}
      {day === '' ? (
        <EmptyQueue icon={ImageIcon} text={t('photos.before.choose')} />
      ) : queue.isPending ? (
        <QueueSkeleton />
      ) : queue.isError && items.length === 0 ? (
        <LoadError error={queue.error} onRetry={() => void queue.refetch()} />
      ) : !current ? (
        <>
          {done && <QueuePosition text="" done={t(done)} />}
          <EmptyQueue icon={ImageIcon} text={again ? t('photos.before.empty') : undefined} />
        </>
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
          <div className="grid gap-4">
            <ul ref={grid} className="grid grid-cols-3 gap-2.5 sm:grid-cols-4 sm:gap-3" aria-label={t('photos.title')} onKeyDown={onGridKey}>
              {items.map((photo, i) => (
                <li key={photo.id}>
                  <button
                    ref={(node) => {
                      thumbs.current[i] = node;
                    }}
                    type="button"
                    tabIndex={i === index ? 0 : -1}
                    onClick={() => tap(i)}
                    onFocus={() => i !== index && setFocus(i)}
                    aria-current={i === index ? 'true' : undefined}
                    aria-label={factsOf([photo.user.name ?? photo.user.id, position(i + 1), ...photo.modFlags.map((flag) => t(`modFlag.${flag}` as MessageKey))], locale)}
                    className={cn(
                      'group relative block aspect-[4/5] w-full overflow-hidden rounded-xl bg-muted shadow-card ring-1 ring-border transition-shadow hover:shadow-raised',
                      i === index && 'ring-2 ring-primary ring-offset-2 ring-offset-background',
                    )}
                  >
                    {photo.thumbUrl ? (
                      <img src={photo.thumbUrl} alt="" loading="lazy" className={cn('size-full object-cover', hidden(photo) && 'scale-110 blur-xl')} />
                    ) : (
                      <span className="grid size-full place-items-center text-muted-foreground" aria-hidden="true">
                        <ImageOff className="size-6" strokeWidth={1.75} />
                      </span>
                    )}
                    {photo.thumbUrl && hidden(photo) && (
                      <span className="absolute inset-0 m-auto grid size-9 place-items-center rounded-full bg-black/40 text-white" aria-hidden="true">
                        <EyeOff className="size-4" strokeWidth={1.75} />
                      </span>
                    )}
                    {isSensitive(photo.modFlags) && <span className="absolute end-2 top-2 size-2.5 rounded-full bg-destructive-dot ring-2 ring-card" aria-hidden="true" />}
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
            aria-label={t('photos.focused')}
          >
            <div className="relative m-3 mb-0 grid max-h-[64vh] place-items-center overflow-hidden rounded-lg bg-muted">
              {current.url ? (
                <img src={current.url} alt="" className={cn('max-h-[64vh] w-full object-contain', hidden(current) && 'scale-110 blur-2xl')} />
              ) : (
                <span className="grid aspect-[4/5] w-full place-items-center text-muted-foreground" aria-hidden="true">
                  <ImageOff className="size-10" strokeWidth={1.5} />
                </span>
              )}
              {current.url && hidden(current) && (
                <Button variant="outline" className="absolute shadow-raised" onClick={() => setRevealed((set) => new Set(set).add(current.id))}>
                  <Eye aria-hidden="true" />
                  {t('photos.show')}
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
                  {current.user.age !== null && (
                    <span>
                      {t('photos.age', {
                        age: formatNumber(current.user.age, locale),
                      })}
                    </span>
                  )}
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
                  <dt className="text-xs text-muted-foreground">{t('photos.uploaded')}</dt>
                  <dd>{formatDateTime(current.uploadedAt, locale)}</dd>
                </div>
                {current.approvedAt && (
                  <div className="grid gap-0.5">
                    <dt className="text-xs text-muted-foreground">{t('photos.approvedAt')}</dt>
                    <dd>{formatDateTime(current.approvedAt, locale)}</dd>
                  </div>
                )}
              </dl>
              {current.others.length > 0 && (
                <div className="grid gap-2">
                  <h2 className="text-xs font-semibold text-muted-foreground">{t('photos.others')}</h2>
                  <ul className="flex flex-wrap gap-2">
                    {current.others.map((other) => (
                      <li key={other.id} className="relative size-14 overflow-hidden rounded-lg bg-muted ring-1 ring-border" title={t(`photoStatus.${other.status}` as MessageKey)}>
                        {other.thumbUrl ? (
                          <img src={other.thumbUrl} alt="" loading="lazy" className="size-full object-cover" />
                        ) : (
                          <span className="grid size-full place-items-center text-muted-foreground" aria-hidden="true">
                            <ImageOff className="size-4" />
                          </span>
                        )}
                        <span className="sr-only">{t(`photoStatus.${other.status}` as MessageKey)}</span>
                        <span aria-hidden="true" className={cn('absolute inset-x-0 bottom-0 h-1', OTHER_STATUS[other.status] ?? 'bg-warning-dot')} />
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
            {canDecide && (
              <div className="grid grid-cols-2 gap-2 border-t px-5 py-4">
                <Button gradient onClick={() => void decide(current, null)} disabled={busy || hidden(current)} aria-keyshortcuts="A">
                  <Check aria-hidden="true" />
                  {t(again ? 'photos.keep' : 'queue.approve')}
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
        title={t('photos.reject.title', {
          name: rejecting?.user.name ?? rejecting?.user.id ?? '',
        })}
        description={null}
        confirmLabel={t('queue.reject')}
        destructive
        busy={busy}
        confirmDisabled={!reason}
        onConfirm={() => rejecting && reason && void decide(rejecting, reason as PhotoRejectReason)}
      >
        <ReasonPicker label={t('photos.reason')} options={options} value={reason} onChange={setReason} onConfirm={() => rejecting && reason && void decide(rejecting, reason as PhotoRejectReason)} />
      </ConfirmDialog>
      {settings && <PhotoRulesDialog onClose={() => setSettings(false)} />}
    </div>
  );
}

/** How long the oldest photo has waited, in words; red once past the minutes of the photo rules (0: never). */
function OldestWait({ since, alertMinutes }: { since: string; alertMinutes: number }) {
  const { t, locale } = useI18n();
  const waited = Math.max(0, useNow() - Date.parse(since));
  const late = alertMinutes > 0 && waited > alertMinutes * 60_000;
  return (
    <Badge variant={late ? 'destructive' : 'muted'} className="tabular-nums">
      <Hourglass aria-hidden="true" />
      {t('photos.oldest', { time: formatSpan(waited / 1_000, locale) })}
    </Badge>
  );
}

/** The day whose earlier photos are listed: read when Show is pressed, so a half-typed day lists nothing. */
function ApprovedBefore({ day, onShow }: { day: string; onShow: (day: string) => void }) {
  const { t } = useI18n();
  const id = useId();
  const [draft, setDraft] = useState(day);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!event.currentTarget.checkValidity()) {
      event.currentTarget.reportValidity();
      return;
    }
    if (draft) onShow(draft);
  }

  return (
    <form className="flex flex-wrap items-start gap-2" onSubmit={submit}>
      <Label htmlFor={id} className="min-h-9 text-[0.8125rem] font-medium text-muted-foreground">
        {t('photos.before')}
      </Label>
      <div className="w-44">
        <DayField id={id} value={draft} max={todayDay()} onChange={setDraft} />
      </div>
      <Button type="submit" variant="outline" disabled={!draft || draft === day}>
        {t('photos.before.show')}
      </Button>
    </form>
  );
}

/** The queue while it loads: tiles of the grid's shape and the pane beside them. */
function QueueSkeleton() {
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]" aria-hidden="true">
      <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4 sm:gap-3">
        {Array.from({ length: 8 }, (_, i) => (
          <Skeleton key={i} className="aspect-[4/5] w-full rounded-xl" />
        ))}
      </div>
      <Skeleton className="order-first aspect-[4/5] w-full rounded-xl lg:order-none" />
    </div>
  );
}
