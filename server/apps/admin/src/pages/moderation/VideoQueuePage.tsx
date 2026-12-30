import type { AdminQueueVideo } from '@app/shared';
import { Check, CirclePlay, Eye, VideoOff, X } from 'lucide-react';
import { LookNote } from '@/components/moderation/LookNote';
import { ModFlags } from '@/components/moderation/ModFlags';
import { ReasonSheet } from '@/components/moderation/ReasonSheet';
import { ReviewClip } from '@/components/moderation/ReviewClip';
import { UndoStrip } from '@/components/moderation/UndoStrip';
import { Button } from '@/components/ui/button';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { formatDateTime, formatDuration } from '@/lib/format';
import { isSensitive, LATE_MINUTES, nameOf, videoReasons } from '@/lib/moderation';
import { videoConflictText } from '@/lib/problemText';
import { dropFromPages, queryKeys, useReasons, useVideoQueue } from '@/lib/queries';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';
import { ReviewQueue, type QueueWords, type UnderReview } from './ReviewQueue';

const WORDS: QueueWords = { work: 'videos', title: 'videos.title', focused: 'videos.focused', done: 'videos.done', next: 'videos.next', one: 'queue.kind.video' };
const keyOf = (video: AdminQueueVideo) => `video:${video.id}`;

/**
 * `/moderation/videos`: the profile videos waiting for a human, the longest
 * waiting first. The one in question plays by itself, muted, and can be
 * approved once it was played to its end. One whose frames were flagged for
 * their content shows a veiled poster, and no player, until somebody chooses
 * to look.
 */
export function VideoQueuePage() {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const mayDecide = can(me, 'moderation.decide');
  const queue = useVideoQueue();
  const rules = useReasons().data?.photoRules;
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <ReviewQueue
        words={WORDS}
        queue={queue}
        keyOf={keyOf}
        drop={(video) => dropFromPages<AdminQueueVideo>(queryKeys.videoQueue, (it) => it.id !== video.id)}
        since={(video) => video.uploadedAt}
        late={LATE_MINUTES}
        mayDecide={mayDecide}
        flagged={(video) => isSensitive(video.modFlags)}
        strip={{
          tall: true,
          of: (video) => ({
            url: video.posterUrl,
            marked: isSensitive(video.modFlags),
            foot: video.durationMs === null ? undefined : formatDuration(video.durationMs / 1000, locale),
            says: video.modFlags.map((flag) => t(`modFlag.${flag}` as MessageKey)),
          }),
        }}
        pictures={(video) => video.posterUrl}
        conflict={videoConflictText}
        bar={({ item, veiled, seen, decide }, ask) => {
          const watched = seen.has(keyOf(item));
          return {
            note: item.url ? (
              <LookNote seen={watched} icon={CirclePlay}>
                {t(watched ? 'videos.seen' : 'videos.toTheEnd')}
              </LookNote>
            ) : null,
            reject: { label: t('queue.reject'), icon: X, onPress: () => ask('reject') },
            approve: {
              label: t('queue.approve'),
              icon: Check,
              disabled: veiled,
              asleep: !watched,
              onPress: () => decide({ path: `/v1/admin/moderation/videos/${item.id}/approve`, body: { from: 'review' }, text: (t) => t('queue.did.video.approve', { name: nameOf(t, item.user) }) }),
            },
          };
        }}
        sheet={(video, _what, { decide, close }) => (
          <ReasonSheet
            title={t('videos.reject.title', { name: nameOf(t, video.user) })}
            reasons={videoReasons(rules).map((value) => ({ value, label: t(`reason.photo.${value}` as MessageKey) }))}
            onClose={close}
            onChoose={(reason) =>
              decide({
                path: `/v1/admin/moderation/videos/${video.id}/reject`,
                body: { reason, from: 'review' },
                refusal: true,
                text: (t) => t('queue.did.video.reject', { name: nameOf(t, video.user), reason: t(`reason.photo.${reason}` as MessageKey) }),
              })
            }
          />
        )}
      >
        {(view) => <Clip view={view} />}
      </ReviewQueue>
      <UndoStrip />
    </div>
  );
}

/** The clip in question with its player, or its veil. */
function Clip({ view: { item: video, name, veiled, reveal, seen } }: { view: UnderReview<AdminQueueVideo> }) {
  const { t, locale } = useI18n();
  return (
    <>
      <div className="px-4">
        <div className="relative mx-auto grid aspect-[4/5] max-h-[max(17rem,calc(100dvh-26rem))] w-full place-items-center overflow-hidden rounded-xl bg-stage lg:max-h-[max(17rem,calc(100dvh-27rem))]">
          {veiled ? (
            <>
              {video.posterUrl && <img src={video.posterUrl} alt="" className="size-full scale-110 object-contain blur-2xl" />}
              <Button type="button" variant="outline" className="absolute z-10 rounded-full shadow-raised max-sm:h-11" onClick={reveal}>
                <Eye aria-hidden="true" />
                {t('videos.show')}
              </Button>
            </>
          ) : video.url ? (
            <ReviewClip src={video.url} poster={video.posterUrl} label={t('videos.player', { name })} onWatched={() => seen.add(keyOf(video))} />
          ) : (
            <p className="grid justify-items-center gap-2 p-4 text-center text-[0.8125rem] text-muted-foreground">
              <VideoOff className="size-7" strokeWidth={1.5} aria-hidden="true" />
              {t('videos.noFile')}
            </p>
          )}
          <ModFlags flags={video.modFlags} />
        </div>
      </div>
      <p className="px-4 pt-3 pb-4 text-[0.8125rem] leading-6 text-muted-foreground">{t('videos.uploadedAt', { time: formatDateTime(video.uploadedAt, locale) })}</p>
    </>
  );
}
