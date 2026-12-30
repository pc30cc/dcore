import type { AdminQueueFace } from '@app/shared';
import { Check, ScanFace, X } from 'lucide-react';
import { useState } from 'react';
import { FaceMoves } from '@/components/moderation/FaceClip';
import { FacePair } from '@/components/moderation/FacePair';
import { LookNote } from '@/components/moderation/LookNote';
import { ReasonSheet } from '@/components/moderation/ReasonSheet';
import { UndoStrip } from '@/components/moderation/UndoStrip';
import { Badge } from '@/components/ui/badge';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { formatDate, formatDateTime } from '@/lib/format';
import type { ApiError } from '@/lib/http';
import { faceReasons, LATE_MINUTES, nameOf } from '@/lib/moderation';
import { videoConflictText } from '@/lib/problemText';
import { dropFromPages, queryKeys, useFaceQueue } from '@/lib/queries';
import { can } from '@/lib/session';
import { formatDue, useNow } from '@/lib/support';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { ReviewQueue, type QueueWords, type UnderReview } from './ReviewQueue';

const DAY_MS = 24 * 3_600_000;
const WORDS: QueueWords = { work: 'faces', title: 'faces.title', focused: 'faces.focused', done: 'faces.done', next: 'reviewPeople.next', one: 'queue.kind.person' };
const keyOf = (check: AdminQueueFace) => `face:${check.id}`;
const drop = (check: AdminQueueFace) => dropFromPages<AdminQueueFace>(queryKeys.faceQueue, (it) => it.id !== check.id);

const TONE: Readonly<Record<AdminQueueFace['earlier'][number]['status'], 'muted' | 'warning' | 'success' | 'destructive'>> = {
  started: 'muted',
  review: 'warning',
  approved: 'success',
  rejected: 'destructive',
  expired: 'muted',
  lapsed: 'muted',
};

/** What is left of a clip's time once it is closer to being deleted unseen than to the day it came; null before. */
function closingIn(check: AdminQueueFace, now: number): number | null {
  const left = Math.max(0, Date.parse(check.expiresAt) - now);
  return left < DAY_MS && left < now - Date.parse(check.sentAt) ? left : null;
}

/**
 * `/moderation/faces`: face checks waiting for a human, the longest waiting
 * first, also those sent before the check was switched off. One question:
 * is the person of the clip the one on the photos? The clip loops without
 * sound beside them, under the movements that were asked.
 *
 * Watching and deciding need `users.verify`; without it the page shows who
 * waits. A yes needs the clip: it can be given once the clip is there. The
 * clip's bytes come from the API and live only while its check is shown,
 * never from a link.
 */
export function FaceQueuePage() {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const now = useNow();
  const queue = useFaceQueue();
  const mayDecide = can(me, 'users.verify');
  /** The check whose clip is on the screen: only that one can be said yes to. */
  const [watched, setWatched] = useState<string | null>(null);

  /** Decided elsewhere or over since the list was read: it is not this queue's any more. */
  function gone(check: AdminQueueFace, failure: ApiError) {
    showToast((t) => videoConflictText(failure, t) ?? t('queue.alreadyDecided'), 'info', 6_000);
    drop(check);
  }

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <ReviewQueue
        words={WORDS}
        queue={queue}
        keyOf={keyOf}
        drop={drop}
        since={(check) => check.sentAt}
        late={LATE_MINUTES}
        mayDecide={mayDecide}
        strip={{
          side: true,
          of: (check) => {
            const closing = closingIn(check, now);
            return { url: check.photos[0]?.thumbUrl ?? check.user.photoUrl, marked: closing !== null, says: closing === null ? [] : [t('faces.expires', { time: formatDue(closing, locale, { minutes: false }) })] };
          },
        }}
        pictures={(check) => check.photos[0]?.url}
        conflict={videoConflictText}
        bar={({ item, decide }, ask) => ({
          note: (
            <LookNote seen={watched === item.id} icon={ScanFace}>
              {t(watched === item.id ? 'faces.yes.effect' : 'reviewPeople.faceFirst')}
            </LookNote>
          ),
          reject: { label: t('reviewPeople.face.no'), icon: X, onPress: () => ask('reject') },
          approve: {
            label: t('reviewPeople.face.yes'),
            icon: Check,
            disabled: watched !== item.id,
            onPress: () => decide({ path: `/v1/admin/moderation/faces/${item.id}/approve`, body: {}, text: (t) => t('queue.did.face.approve', { name: nameOf(t, item.user) }) }),
          },
        })}
        sheet={(check, _what, { decide, close }) => (
          <ReasonSheet
            title={t('faces.reject.title', { name: nameOf(t, check.user) })}
            description={t('faces.reject.body')}
            reasons={faceReasons.map((value) => ({ value, label: t(`reason.face.${value}` as MessageKey) }))}
            onClose={close}
            onChoose={(reason) =>
              decide({
                path: `/v1/admin/moderation/faces/${check.id}/reject`,
                body: { reason },
                refusal: true,
                text: (t) => t('queue.did.face.reject', { name: nameOf(t, check.user), reason: t(`reason.face.${reason}` as MessageKey) }),
              })
            }
          />
        )}
      >
        {(view) => <Faces view={view} closing={closingIn(view.item, now)} mayWatch={mayDecide} onWatch={setWatched} onGone={(failure) => gone(view.item, failure)} />}
      </ReviewQueue>
      <UndoStrip />
    </div>
  );
}

/** The clip beside the photos, the movements that were asked, and how the person's earlier checks ended. */
function Faces({
  view: { item: check, name },
  closing,
  mayWatch,
  onWatch,
  onGone,
}: {
  view: UnderReview<AdminQueueFace>;
  closing: number | null;
  mayWatch: boolean;
  onWatch: (id: string | null) => void;
  onGone: (failure: ApiError) => void;
}) {
  const { t, locale } = useI18n();
  return (
    <div className="grid gap-4 px-4 pb-5 sm:px-5 lg:grid-cols-[auto_minmax(0,1fr)] lg:grid-rows-[auto_1fr] lg:gap-x-7">
      <div className="grid content-start gap-1.5 lg:col-start-2 lg:gap-3">
        <h2 className="text-[0.9375rem] leading-6 font-semibold">{t('reviewPeople.face')}</h2>
        <FaceMoves prompts={check.prompts} className="text-[0.8125rem] lg:flex-col lg:items-start lg:gap-y-2.5" />
      </div>
      <FacePair
        whole
        id={check.id}
        name={name}
        photos={check.photos}
        mayWatch={mayWatch}
        onWatch={onWatch}
        onGone={onGone}
        className="lg:col-start-1 lg:row-span-2 lg:row-start-1 lg:mx-0 lg:[--frame:clamp(20rem,calc(100dvh-24rem),29rem)]"
      />
      <div className="grid content-start gap-4 lg:col-start-2 lg:border-t lg:pt-4">
        <div className="grid justify-items-start gap-1.5">
          <p className="text-[0.8125rem] leading-6 text-muted-foreground">{t('faces.sentAt', { time: formatDateTime(check.sentAt, locale) })}</p>
          {closing !== null && <Badge variant="destructive">{t('faces.expires', { time: formatDue(closing, locale, { minutes: false }) })}</Badge>}
        </div>
        {check.earlier.length > 0 && (
          <div className="grid gap-2">
            <h3 className="text-[0.8125rem] leading-6 font-medium text-muted-foreground">{t('faces.earlier')}</h3>
            <ul className="grid gap-2 text-[0.8125rem] leading-6">
              {check.earlier.map((each) => {
                const at = each.decidedAt ?? each.sentAt;
                return (
                  <li key={each.id} className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <Badge variant={TONE[each.status]} dot>
                      {t(`faceStatus.${each.status}` as MessageKey)}
                    </Badge>
                    {each.reason && <span>{t(`reason.face.${each.reason}` as MessageKey)}</span>}
                    {at && <span className="text-muted-foreground">{formatDate(at, locale)}</span>}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
