import type { AdminQueuePhoto, PhotoRejectReason } from '@app/shared';
import { CircleCheckBig, Maximize2, RotateCcw } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { PageHeader } from '@/components/layout/PageHeader';
import { CloseLook } from '@/components/moderation/CloseLook';
import { DecidedOver } from '@/components/moderation/Decided';
import { ModFlags } from '@/components/moderation/ModFlags';
import { ReasonSheet } from '@/components/moderation/ReasonSheet';
import { ReviewPhoto } from '@/components/moderation/ReviewPhoto';
import { RefuseButton } from '@/components/moderation/Words';
import { LoadError } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { MessageKey } from '@/i18n/messages';
import type { Translate } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { sendDecisions, undoLast, useCovered, useDecisions } from '@/lib/decisions';
import { formatDate, todayDay } from '@/lib/format';
import { photoReasons } from '@/lib/moderation';
import { keepWalk, newWalk, readWalk, useOlderPhotos, type Walk } from '@/lib/olderPhotos';
import { useReasons } from '@/lib/queries';
import { decideItem } from '@/lib/queueDecision';
import { useQueueKeys } from '@/lib/queueKeys';
import { can } from '@/lib/session';
import { useLookedAt } from '@/lib/useSeen';
import { useSession } from '@/lib/useSession';

const keyOf = (photo: AdminQueuePhoto) => `photo:${photo.id}`;

/**
 * The photos approved before a day, for a rule that is newer than they
 * are: a wall of people to walk along, the longest approved first. They are
 * on people's cards the whole time; one nothing is pressed on stays there,
 * and one press sends one back (for its dress while the rules have that
 * reason, else for the reason chosen). The next ones come by themselves,
 * and the walk goes on where it was left.
 */
export function OlderPhotos({ day, views }: { day: string; views: ReactNode }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const mayDecide = can(me, 'moderation.decide');
  const rules = useReasons().data?.photoRules;
  const covered = useCovered();
  const waiting = useDecisions();
  // Where this visit began: what is looked at meanwhile moves the kept place, never the wall.
  const [walk, setWalk] = useState<Walk>(() => {
    const held = readWalk();
    return held?.day === day ? held : newWalk(day);
  });
  const queue = useOlderPhotos(walk);
  const pages = queue.data?.pages ?? [];
  const [refused, setRefused] = useState<Readonly<Record<string, PhotoRejectReason>>>({});
  const [refusing, setRefusing] = useState<AdminQueuePhoto | null>(null);
  const [large, setLarge] = useState<AdminQueuePhoto | null>(null);

  useEffect(() => () => void sendDecisions(), []);
  useQueueKeys({ onUndo: undoLast });

  const nameIn = (words: Translate, photo: AdminQueuePhoto) => photo.user.name ?? words('users.noName');
  const again = () => {
    const next = newWalk(todayDay());
    keepWalk(next);
    setWalk(next);
  };

  /** The last photo of a page was looked at: a next visit goes on with the page after it. */
  function came(page: number) {
    const cursor = pages[page]?.nextCursor ?? null;
    const seen = walk.seen + pages.slice(0, page + 1).reduce((sum, { items }) => sum + items.length, 0);
    const held = readWalk();
    if (held?.day === walk.day && held.seen >= seen) return;
    keepWalk({ day: walk.day, cursor, seen, over: cursor === null });
  }

  function refuse(photo: AdminQueuePhoto, reason: PhotoRejectReason) {
    setRefusing(null);
    setRefused((was) => ({ ...was, [photo.id]: reason }));
    decideItem({
      key: keyOf(photo),
      uid: photo.user.id,
      path: `/v1/admin/moderation/photos/${photo.id}/reject`,
      body: { reason, from: 'approved' },
      text: (words) => words('queue.did.photo.reject', { name: nameIn(words, photo), reason: words(`reason.photo.${reason}` as MessageKey) }),
      refusal: true,
      // It stays on the wall, faded, until the page is left: what is under a thumb never moves.
      drop: () => undefined,
      onUndo: () => undefined,
    });
  }

  const press = (photo: AdminQueuePhoto) => (rules?.dress ? refuse(photo, 'dress') : setRefusing(photo));
  const gone = (photo: AdminQueuePhoto) => covered.has(keyOf(photo));
  const empty = queue.isSuccess && pages.every((page) => page.items.length === 0);
  const over = walk.over || (queue.isSuccess && !queue.hasNextPage);

  return (
    <>
      <PageHeader title={t('photos.title')} actions={views} />
      <div className="grid gap-1">
        <h2 className="text-base leading-7 font-semibold">{t('photos.older.title')}</h2>
        <p className="max-w-3xl text-sm leading-7 text-muted-foreground">
          {t('photos.older.hint')} {mayDecide && t(rules?.dress ? 'photos.older.dress' : 'photos.older.reason')}
        </p>
        {walk.seen > 0 && !walk.over && (
          <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem] leading-6 font-medium text-secondary-foreground">
            {t('photos.older.from', { count: walk.seen })}
            <Button type="button" variant="ghost" size="sm" onClick={again} className="text-primary hover:bg-primary-soft hover:text-primary">
              <RotateCcw aria-hidden="true" />
              {t('photos.older.again')}
            </Button>
          </p>
        )}
      </div>
      {queue.isError && pages.length === 0 ? (
        <LoadError error={queue.error} onRetry={() => void queue.refetch()} />
      ) : queue.isPending && !walk.over ? (
        <WallSkeleton />
      ) : (
        !walk.over &&
        !empty && (
          <ul aria-label={t('photos.older.title')} className="grid grid-cols-2 gap-x-2.5 gap-y-4 sm:grid-cols-3 sm:gap-x-3 lg:grid-cols-5">
            {pages.map(({ items }, page) =>
              items.map((photo, i) => (
                <Tile
                  key={photo.id}
                  photo={photo}
                  reason={gone(photo) ? (refused[photo.id] ?? null) : null}
                  back={waiting.some((it) => it.state === 'waiting' && it.covers.includes(keyOf(photo))) ? keyOf(photo) : null}
                  onPress={mayDecide ? () => press(photo) : undefined}
                  onLarge={() => setLarge(photo)}
                  onCame={i === items.length - 1 ? () => came(page) : undefined}
                />
              )),
            )}
          </ul>
        )
      )}
      {queue.hasNextPage && <More busy={queue.isFetchingNextPage} onMore={() => void queue.fetchNextPage()} />}
      {over && (
        <section className="grid justify-items-center gap-2.5 rounded-2xl border bg-card px-5 py-12 text-center shadow-card">
          <span aria-hidden="true" className="grid size-14 place-items-center rounded-full bg-success-soft text-success">
            <CircleCheckBig className="size-7" strokeWidth={1.75} />
          </span>
          <h2 className="text-base font-bold">{t(empty && walk.seen === 0 ? 'photos.older.none' : 'photos.older.over')}</h2>
          <p className="max-w-80 text-[0.8125rem] leading-6 text-muted-foreground">{t('photos.older.over.hint', { day: formatDate(`${walk.day}T12:00:00`, locale) })}</p>
          {(walk.seen > 0 || walk.over) && (
            <Button type="button" variant="outline" onClick={again} className="mt-1.5">
              <RotateCcw aria-hidden="true" />
              {t('photos.older.again')}
            </Button>
          )}
        </section>
      )}
      {large?.url && (
        <CloseLook
          url={large.url}
          title={nameIn(t, large)}
          onClose={() => setLarge(null)}
          onRefuse={
            mayDecide && !gone(large)
              ? () => {
                  setLarge(null);
                  press(large);
                }
              : undefined
          }
        />
      )}
      {refusing && (
        <ReasonSheet
          title={t('photos.reject.title', { name: nameIn(t, refusing) })}
          reasons={photoReasons(rules).map((value) => ({ value, label: t(`reason.photo.${value}` as MessageKey) }))}
          onChoose={(reason) => refuse(refusing, reason as PhotoRejectReason)}
          onClose={() => setRefusing(null)}
        />
      )}
    </>
  );
}

/** One photo of the wall and whose it is. A look at it larger is one tap on it, sending it back one tap on «Reject». */
function Tile({
  photo,
  reason,
  back,
  onPress,
  onLarge,
  onCame,
}: {
  photo: AdminQueuePhoto;
  /** It was sent back, for this. */
  reason: PhotoRejectReason | null;
  back: string | null;
  onPress: (() => void) | undefined;
  onLarge: () => void;
  onCame: (() => void) | undefined;
}) {
  const { t } = useI18n();
  const box = useRef<HTMLLIElement>(null);
  useLookedAt(box, onCame !== undefined, () => onCame?.());
  const name = photo.user.name ?? t('users.noName');
  return (
    <li ref={box} className="grid content-start gap-1.5">
      <ReviewPhoto url={photo.thumbUrl ?? photo.url} alt={name} faded={reason !== null} className="aspect-[4/5] w-full rounded-xl">
        {photo.url && (
          <button type="button" onClick={onLarge} aria-label={t('photos.large', { which: name })} className="absolute inset-0 rounded-xl">
            <Maximize2 className="absolute end-2 top-2 size-7 rounded-full bg-black/35 p-1.5 text-white" aria-hidden="true" />
          </button>
        )}
        <ModFlags flags={photo.modFlags} />
        {reason !== null ? (
          <DecidedOver back={back} label={t('reviewPeople.refused', { reason: t(`reason.photo.${reason}` as MessageKey) })} />
        ) : (
          onPress && <RefuseButton onPress={onPress} label={t('photos.older.refuse', { name })} className="absolute end-2 bottom-2 h-10 bg-card text-foreground shadow-raised hover:bg-card" />
        )}
      </ReviewPhoto>
      <p className="truncate px-1 text-[0.8125rem] leading-5 font-medium">
        <bdi>{name}</bdi>
        {photo.user.age !== null && <span className="text-muted-foreground">{t('queue.person.age', { age: photo.user.age })}</span>}
      </p>
    </li>
  );
}

/** The next ones come by themselves as the end nears; the button is for whoever is there first. */
function More({ busy, onMore }: { busy: boolean; onMore: () => void }) {
  const { t } = useI18n();
  const foot = useRef<HTMLDivElement>(null);
  const latest = useRef(onMore);
  useEffect(() => {
    latest.current = onMore;
  });
  useEffect(() => {
    if (busy || !foot.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => entries.at(-1)?.isIntersecting && latest.current(), { rootMargin: '0px 0px 900px 0px' });
    observer.observe(foot.current);
    return () => observer.disconnect();
  }, [busy]);
  return (
    <div ref={foot} className="text-center">
      <Button type="button" variant="outline" onClick={onMore} disabled={busy}>
        {t(busy ? 'common.loading' : 'photos.older.more')}
      </Button>
    </div>
  );
}

function WallSkeleton() {
  const { t } = useI18n();
  return (
    <div aria-busy="true" className="grid animate-in grid-cols-2 gap-x-2.5 gap-y-4 fill-mode-both delay-150 duration-240 fade-in-0 sm:grid-cols-3 sm:gap-x-3 lg:grid-cols-5">
      <span className="sr-only">{t('common.loading')}</span>
      {Array.from({ length: 10 }, (_, i) => (
        <Skeleton key={i} aria-hidden="true" className="aspect-[4/5] w-full rounded-xl" />
      ))}
    </div>
  );
}
