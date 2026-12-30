import type { AdminQueuePhoto, PhotoRejectReason } from '@app/shared';
import { Check, ImageOff, Maximize2, Settings2, SkipForward, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { PageHeader } from '@/components/layout/PageHeader';
import { CloseLook } from '@/components/moderation/CloseLook';
import { DecisionBar } from '@/components/moderation/DecisionBar';
import { ModFlags } from '@/components/moderation/ModFlags';
import { OldestWait } from '@/components/moderation/OldestWait';
import { PersonLine } from '@/components/moderation/PersonLine';
import { QueueDone } from '@/components/moderation/QueueDone';
import { QueueStrip } from '@/components/moderation/QueueStrip';
import { ReasonSheet } from '@/components/moderation/ReasonSheet';
import { ReviewPhoto } from '@/components/moderation/ReviewPhoto';
import { UndoStrip } from '@/components/moderation/UndoStrip';
import { LoadError } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { Segmented } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';
import type { MessageKey } from '@/i18n/messages';
import type { Translate } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { undoLast, useUndecided } from '@/lib/decisions';
import { factsOf, formatDateTime, formatNumber, regionName, todayDay } from '@/lib/format';
import { approvedDayOf, isSensitive, photoReasons, positionText } from '@/lib/moderation';
import { readWalk } from '@/lib/olderPhotos';
import { dropFromPages, queryKeys, usePhotoQueue, useReasons } from '@/lib/queries';
import { decideItem } from '@/lib/queueDecision';
import { useQueueKeys } from '@/lib/queueKeys';
import { warmUp } from '@/lib/reviewPeople';
import { can } from '@/lib/session';
import { useFromHead, useQueue } from '@/lib/useQueue';
import { useSeen } from '@/lib/useSeen';
import { useSession } from '@/lib/useSession';
import { useWide } from '@/lib/useWide';
import { cn } from '@/lib/utils';
import { OlderPhotos } from './photos/OlderPhotos';
import { PhotoRulesDialog } from './PhotoRulesDialog';
import { QueueKeysHint, QueuePosition, QueueProgress, RefreshButton } from './QueueParts';

const VIEWS = ['waiting', 'approved'] as const;
/** The kind of work this page does. */
const KINDS = ['photos'];

const idOf = (photo: AdminQueuePhoto) => photo.id;
const keyOf = (photo: AdminQueuePhoto) => `photo:${photo.id}`;

/**
 * `/moderation/photos`: the photos waiting for a human, the longest waiting
 * first; `?before=<day>` is the walk through those approved before that day
 * (`photos/OlderPhotos.tsx`). Whoever writes the content sets the photo
 * rules here, beside the photos they are about.
 */
export function PhotoQueuePage() {
  const [params, setParams] = useSearchParams();
  const { t } = useI18n();
  const { me } = useSession();
  const wide = useWide();
  const [settings, setSettings] = useState(false);
  const day = approvedDayOf(params.get('before'), todayDay());
  const older = day !== null;
  const rules = can(me, 'content.write') && (
    <Button variant="outline" size={wide ? 'default' : 'icon'} onClick={() => setSettings(true)} aria-label={wide ? undefined : t('photos.rules')}>
      <Settings2 aria-hidden="true" />
      {wide && t('photos.rules')}
    </Button>
  );
  const views = (
    <div className="flex items-center gap-2 max-sm:w-full">
      <Segmented
        label={t('photos.view')}
        value={older ? 'approved' : 'waiting'}
        options={VIEWS}
        text={(view) => t(view === 'waiting' ? 'photos.view.waiting' : 'photos.view.approved')}
        onChange={(view) => view !== (older ? 'approved' : 'waiting') && setParams(view === 'waiting' ? {} : { before: readWalk()?.day ?? todayDay() }, { replace: true })}
        className="max-sm:flex-1"
      />
      {rules}
    </div>
  );

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      {older ? <OlderPhotos key={day} day={day || todayDay()} views={views} /> : <WaitingPhotos views={views} />}
      <UndoStrip />
      {settings && <PhotoRulesDialog onClose={() => setSettings(false)} />}
    </div>
  );
}

/**
 * One photo at a time, large, with whose it is; the others in a strip (a
 * grid on a wide screen). Yes and no are at the thumb however tall the photo
 * is, the next one is there at once, and each press can be taken back for
 * ten seconds. A photo the checks flagged for its content stays veiled
 * until somebody chooses to look, and none can be approved before it was on
 * the screen.
 */
function WaitingPhotos({ views }: { views: ReactNode }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const canDecide = can(me, 'moderation.decide');
  const wide = useWide();
  const queue = usePhotoQueue();
  const rules = useReasons().data?.photoRules;
  const loaded = useMemo(() => queue.data?.pages.flatMap((page) => page.items) ?? [], [queue.data]);
  const photos = useUndecided(loaded, keyOf);
  const { current, index, select, show } = useQueue(queue, photos, idOf);
  const seen = useSeen();
  const pane = useRef<HTMLElement>(null);
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(() => new Set());
  const [refusing, setRefusing] = useState<AdminQueuePhoto | null>(null);
  const [large, setLarge] = useState<AdminQueuePhoto | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => warmUp([photos[index + 1]?.url, photos[index + 2]?.url]), [photos, index]);
  useFromHead(pane, current?.id);

  const veiled = (photo: AdminQueuePhoto) => isSensitive(photo.modFlags) && !revealed.has(photo.id);
  const reveal = (photo: AdminQueuePhoto) => setRevealed((was) => new Set(was).add(photo.id));
  const nameIn = (words: Translate, photo: AdminQueuePhoto) => photo.user.name ?? words('users.noName');
  const which = (photo: AdminQueuePhoto) => (photo.position === 0 ? t('faces.photo.main') : t('faces.photo.other', { n: formatNumber(photo.position + 1, locale) }));
  const position = (n: number) => positionText(t, t('queue.kind.photo'), n, photos.length, queue.hasNextPage);
  const go = (to: number) => {
    setDone(null);
    select(to);
  };

  function decide(photo: AdminQueuePhoto, reason: PhotoRejectReason | null) {
    const text = (words: Translate) =>
      reason === null
        ? words('queue.did.photo.approve', { name: nameIn(words, photo) })
        : words('queue.did.photo.reject', { name: nameIn(words, photo), reason: words(`reason.photo.${reason}` as MessageKey) });
    setRefusing(null);
    setDone(text(t));
    decideItem({
      key: keyOf(photo),
      uid: photo.user.id,
      path: `/v1/admin/moderation/photos/${photo.id}/${reason === null ? 'approve' : 'reject'}`,
      // `from`: decided by somebody else since this list was read is a 409 that keeps their decision.
      body: reason === null ? { from: 'review' } : { reason, from: 'review' },
      text,
      refusal: reason !== null,
      drop: () => dropFromPages<AdminQueuePhoto>(queryKeys.photoQueue, (it) => it.id !== photo.id),
      onUndo: () => show(photo.id),
    });
  }

  /** A veiled photo is never approved unseen: the first press shows it, the next one decides. */
  function approve() {
    if (!current) return;
    if (veiled(current)) reveal(current);
    else if (seen.has(keyOf(current))) decide(current, null);
  }

  useQueueKeys({
    onApprove: canDecide && current ? approve : undefined,
    onReject: canDecide && current ? () => setRefusing(current) : undefined,
    onNext: () => go(index + 1),
    onPrevious: () => go(index - 1),
    onUndo: undoLast,
  });

  const next = { label: t('photos.next'), icon: SkipForward, onPress: () => go(index + 1 < photos.length ? index + 1 : 0), disabled: photos.length < 2 };

  return (
    <>
      <PageHeader
        title={t('photos.title')}
        meta={
          current && (
            <>
              <QueueProgress text={position(index + 1)} />
              {photos[0] && <OldestWait since={photos[0].uploadedAt} late={rules?.alertMinutes ?? 0} />}
              <QueueKeysHint approve={canDecide} reject={canDecide} className="hidden lg:flex" />
            </>
          )
        }
        actions={
          <>
            {views}
            {wide && <RefreshButton onClick={() => void queue.refetch()} busy={queue.isFetching} />}
          </>
        }
      />
      <QueuePosition text={current ? position(index + 1) : ''} done={done} />
      {queue.isPending ? (
        <QueueSkeleton />
      ) : queue.isError && loaded.length === 0 ? (
        <LoadError error={queue.error} onRetry={() => void queue.refetch()} />
      ) : !current ? (
        <QueueDone kinds={KINDS} title={t('photos.done')} />
      ) : (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] lg:gap-6">
          <section
            ref={pane}
            aria-label={t('photos.focused')}
            className="scroll-mt-20 overflow-clip rounded-2xl border bg-card text-card-foreground shadow-card lg:sticky lg:top-20 lg:order-last"
          >
            <PersonLine
              user={current.user}
              age={current.user.age}
              facts={[current.user.gender && t(`gender.${current.user.gender}` as MessageKey), current.user.country && regionName(current.user.country, locale), current.user.verified && t('user.badge.verified')]}
              className="px-4 py-3"
            />
            <div className="px-4">
              <ReviewPhoto
                url={current.url}
                alt={`${nameIn(t, current)}: ${which(current)}`}
                veiled={veiled(current)}
                onReveal={() => reveal(current)}
                onSeen={() => seen.add(keyOf(current))}
                className="mx-auto aspect-[4/5] max-h-[max(17rem,calc(100dvh-24rem))] w-full rounded-xl lg:max-h-[max(17rem,calc(100dvh-30.5rem))]"
              >
                {current.url && !veiled(current) && (
                  <button type="button" onClick={() => setLarge(current)} aria-label={t('photos.large', { which: which(current) })} className="absolute inset-0 rounded-xl">
                    <Maximize2 className="absolute end-2.5 top-2.5 size-7 rounded-full bg-black/35 p-1.5 text-white" aria-hidden="true" />
                  </button>
                )}
                <ModFlags flags={current.modFlags} />
              </ReviewPhoto>
            </div>
            <div className="grid gap-3 px-4 pt-3 pb-4">
              <p className="text-[0.8125rem] leading-6 text-muted-foreground">{t('photos.uploadedAt', { time: formatDateTime(current.uploadedAt, locale) })}</p>
              {current.others.length > 0 && <OtherPhotos photos={current.others} />}
            </div>
            {canDecide ? (
              <DecisionBar
                reject={{ label: t('queue.reject'), icon: X, onPress: () => setRefusing(current) }}
                other={next}
                approve={{ label: t('queue.approve'), icon: Check, onPress: approve, disabled: veiled(current), asleep: !seen.has(keyOf(current)) }}
              />
            ) : (
              <DecisionBar other={next} />
            )}
          </section>
          <QueueStrip
            label={t('photos.title')}
            index={index}
            onSelect={go}
            items={photos.map((photo, i) => ({
              id: photo.id,
              label: factsOf([nameIn(t, photo), position(i + 1), ...photo.modFlags.map((flag) => t(`modFlag.${flag}` as MessageKey))], locale),
              url: photo.thumbUrl,
              veiled: veiled(photo),
              flagged: isSensitive(photo.modFlags),
            }))}
          />
        </div>
      )}
      {large?.url && (
        <CloseLook
          url={large.url}
          title={`${nameIn(t, large)}: ${which(large)}`}
          onClose={() => setLarge(null)}
          onRefuse={
            canDecide
              ? () => {
                  setLarge(null);
                  setRefusing(large);
                }
              : undefined
          }
        />
      )}
      {refusing && (
        <ReasonSheet
          title={t('photos.reject.title', { name: nameIn(t, refusing) })}
          reasons={photoReasons(rules).map((value) => ({ value, label: t(`reason.photo.${value}` as MessageKey) }))}
          onChoose={(reason) => decide(refusing, reason as PhotoRejectReason)}
          onClose={() => setRefusing(null)}
        />
      )}
    </>
  );
}

/** A photo's state as the bar under it (the words are beside it for a screen reader). */
const OTHER_STATUS: Readonly<Record<string, string>> = { approved: 'bg-success-dot', rejected: 'bg-destructive-dot' };

/** The person's other photos, small, each with what became of it. */
function OtherPhotos({ photos }: { photos: AdminQueuePhoto['others'] }) {
  const { t } = useI18n();
  return (
    <div className="grid gap-1.5">
      <h2 className="text-[0.8125rem] leading-6 font-medium text-muted-foreground">{t('photos.others')}</h2>
      <ul className="flex flex-wrap gap-2">
        {photos.map((photo) => (
          <li key={photo.id} className="relative h-16 w-[3.25rem] overflow-hidden rounded-lg bg-stage" title={t(`photoStatus.${photo.status}` as MessageKey)}>
            {photo.thumbUrl ? (
              <img src={photo.thumbUrl} alt="" loading="lazy" className="size-full object-cover" />
            ) : (
              <span className="grid size-full place-items-center text-muted-foreground" aria-hidden="true">
                <ImageOff className="size-4" />
              </span>
            )}
            <span className="sr-only">{t(`photoStatus.${photo.status}` as MessageKey)}</span>
            <span aria-hidden="true" className={cn('absolute inset-x-0 bottom-0 h-1', OTHER_STATUS[photo.status] ?? 'bg-warning-dot')} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The queue's own shape while it is read (a fast answer shows none of it). */
function QueueSkeleton() {
  const { t } = useI18n();
  return (
    <div aria-busy="true" className="grid animate-in items-start gap-6 fill-mode-both delay-150 duration-240 fade-in-0 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
      <span className="sr-only">{t('common.loading')}</span>
      <Skeleton aria-hidden="true" className="aspect-[4/5] w-full rounded-2xl lg:order-last" />
      <div aria-hidden="true" className="grid grid-cols-4 gap-3 max-lg:hidden">
        {Array.from({ length: 8 }, (_, i) => (
          <Skeleton key={i} className="aspect-[4/5] w-full rounded-xl" />
        ))}
      </div>
    </div>
  );
}
