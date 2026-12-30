import type { AdminQueuePhoto } from '@app/shared';
import { Check, ImageOff, Maximize2, Settings2, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { CloseLook } from '@/components/moderation/CloseLook';
import { ModFlags } from '@/components/moderation/ModFlags';
import { ReasonSheet } from '@/components/moderation/ReasonSheet';
import { ReviewPhoto } from '@/components/moderation/ReviewPhoto';
import { UndoStrip } from '@/components/moderation/UndoStrip';
import { Button } from '@/components/ui/button';
import { Segmented } from '@/components/ui/segmented';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { formatDateTime, formatNumber, todayDay } from '@/lib/format';
import { approvedDayOf, isSensitive, nameOf, photoReasons } from '@/lib/moderation';
import { readWalk } from '@/lib/olderPhotos';
import { dropFromPages, queryKeys, usePhotoQueue, useReasons } from '@/lib/queries';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';
import { useWide } from '@/lib/useWide';
import { cn } from '@/lib/utils';
import { OlderPhotos } from './photos/OlderPhotos';
import { PhotoRulesDialog } from './PhotoRulesDialog';
import { ReviewQueue, type QueueWords, type UnderReview } from './ReviewQueue';

const VIEWS = ['waiting', 'approved'] as const;

/**
 * `/moderation/photos`: the photos waiting for a human, the longest waiting
 * first (red past the minutes of the photo rules); `?before=<day>` is the
 * walk through those approved before that day (`photos/OlderPhotos.tsx`).
 * Whoever writes the content sets the photo rules here, beside the photos
 * they are about.
 */
export function PhotoQueuePage() {
  const [params, setParams] = useSearchParams();
  const { t } = useI18n();
  const { me } = useSession();
  const wide = useWide();
  const [settings, setSettings] = useState(false);
  const day = approvedDayOf(params.get('before'), todayDay());
  const older = day !== null;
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
      {can(me, 'content.write') && (
        <Button variant="outline" size={wide ? 'default' : 'icon'} onClick={() => setSettings(true)} aria-label={wide ? undefined : t('photos.rules')}>
          <Settings2 aria-hidden="true" />
          {wide && t('photos.rules')}
        </Button>
      )}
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

const WORDS: QueueWords = { work: 'photos', title: 'photos.title', focused: 'photos.focused', done: 'photos.done', next: 'photos.next', one: 'queue.kind.photo' };
const keyOf = (photo: AdminQueuePhoto) => `photo:${photo.id}`;

function WaitingPhotos({ views }: { views: ReactNode }) {
  const { t } = useI18n();
  const { me } = useSession();
  const mayDecide = can(me, 'moderation.decide');
  const queue = usePhotoQueue();
  const rules = useReasons().data?.photoRules;
  return (
    <ReviewQueue
      words={WORDS}
      queue={queue}
      keyOf={keyOf}
      drop={(photo) => dropFromPages<AdminQueuePhoto>(queryKeys.photoQueue, (it) => it.id !== photo.id)}
      since={(photo) => photo.uploadedAt}
      late={rules?.alertMinutes ?? 0}
      mayDecide={mayDecide}
      views={views}
      flagged={(photo) => isSensitive(photo.modFlags)}
      strip={{ of: (photo) => ({ url: photo.thumbUrl, marked: isSensitive(photo.modFlags), says: photo.modFlags.map((flag) => t(`modFlag.${flag}` as MessageKey)) }) }}
      pictures={(photo) => photo.url}
      bar={({ item, veiled, seen, decide }, ask) => ({
        reject: { label: t('queue.reject'), icon: X, onPress: () => ask('reject') },
        approve: {
          label: t('queue.approve'),
          icon: Check,
          disabled: veiled,
          asleep: !seen.has(keyOf(item)),
          // `from`: decided by somebody else since this list was read is a 409 that keeps their decision.
          onPress: () => decide({ path: `/v1/admin/moderation/photos/${item.id}/approve`, body: { from: 'review' }, text: (t) => t('queue.did.photo.approve', { name: nameOf(t, item.user) }) }),
        },
      })}
      sheet={(photo, _what, { decide, close }) => (
        <ReasonSheet
          title={t('photos.reject.title', { name: nameOf(t, photo.user) })}
          reasons={photoReasons(rules).map((value) => ({ value, label: t(`reason.photo.${value}` as MessageKey) }))}
          onClose={close}
          onChoose={(reason) =>
            decide({
              path: `/v1/admin/moderation/photos/${photo.id}/reject`,
              body: { reason, from: 'review' },
              refusal: true,
              text: (t) => t('queue.did.photo.reject', { name: nameOf(t, photo.user), reason: t(`reason.photo.${reason}` as MessageKey) }),
            })
          }
        />
      )}
    >
      {(view, ask) => <Photo view={view} onRefuse={mayDecide ? () => ask('reject') : undefined} />}
    </ReviewQueue>
  );
}

/** The photo in question, whole, a tap from as large as the screen; when it came, and the person's others. */
function Photo({ view: { item: photo, name, veiled, reveal, seen }, onRefuse }: { view: UnderReview<AdminQueuePhoto>; onRefuse: (() => void) | undefined }) {
  const { t, locale } = useI18n();
  const [large, setLarge] = useState(false);
  const which = photo.position === 0 ? t('faces.photo.main') : t('faces.photo.other', { n: formatNumber(photo.position + 1, locale) });
  return (
    <>
      <div className="px-4">
        <ReviewPhoto
          url={photo.url}
          alt={`${name}: ${which}`}
          veiled={veiled}
          onReveal={reveal}
          onSeen={() => seen.add(keyOf(photo))}
          className="mx-auto aspect-[4/5] max-h-[max(17rem,calc(100dvh-24rem))] w-full rounded-xl lg:max-h-[max(17rem,calc(100dvh-30.5rem))]"
        >
          {photo.url && !veiled && (
            <button type="button" onClick={() => setLarge(true)} aria-label={t('photos.large', { which })} className="absolute inset-0 rounded-xl">
              <Maximize2 className="absolute end-2.5 top-2.5 size-7 rounded-full bg-black/35 p-1.5 text-white" aria-hidden="true" />
            </button>
          )}
          <ModFlags flags={photo.modFlags} />
        </ReviewPhoto>
      </div>
      <div className="grid gap-3 px-4 pt-3 pb-4">
        <p className="text-[0.8125rem] leading-6 text-muted-foreground">{t('photos.uploadedAt', { time: formatDateTime(photo.uploadedAt, locale) })}</p>
        {photo.others.length > 0 && <OtherPhotos photos={photo.others} />}
      </div>
      {large && photo.url && (
        <CloseLook
          url={photo.url}
          title={`${name}: ${which}`}
          onClose={() => setLarge(false)}
          onRefuse={
            onRefuse &&
            (() => {
              setLarge(false);
              onRefuse();
            })
          }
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
