import type { AdminProfileReviewItem, ProfileReviewState } from '@app/shared';
import { Check, Maximize2, X } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { CloseLook } from '@/components/moderation/CloseLook';
import { LookNote } from '@/components/moderation/LookNote';
import { ModFlags } from '@/components/moderation/ModFlags';
import { ReviewPhoto } from '@/components/moderation/ReviewPhoto';
import { SendBack, type SendBackDecision } from '@/components/moderation/SendBack';
import { UndoStrip } from '@/components/moderation/UndoStrip';
import { WaitingWords } from '@/components/moderation/WaitingWords';
import { Segmented } from '@/components/ui/segmented';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { formatDate, formatDateTime, formatNumber, joinFacts, languageName } from '@/lib/format';
import { isSensitive, LATE_PROFILE_MINUTES, nameOf } from '@/lib/moderation';
import { decisionsFrom, isReviewState, reviewKeys, reviewStates, useProfileReviews } from '@/lib/profileReviews';
import { dropFromPages, queryClient } from '@/lib/queries';
import { lookAt, unseenText, unseenWords, type Unseen } from '@/lib/reviewPeople';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { wordPieces } from '@/lib/words';
import { ReviewQueue, type QueueWords, type UnderReview } from '@/pages/moderation/ReviewQueue';

const WORDS = { work: 'profiles', title: 'profiles.title', focused: 'profiles.focused', next: 'reviewPeople.next', one: 'queue.kind.person' } as const satisfies Partial<QueueWords>;
const EMPTY: Readonly<Record<ProfileReviewState, MessageKey>> = { waiting: 'profiles.done', needs_changes: 'profiles.empty.needsChanges', rejected: 'profiles.empty.rejected' };
const keyOf = (item: AdminProfileReviewItem) => `profile:${item.user.id}`;
const photoKey = (id: string) => `photo:${id}`;

/** A new profile's texts, all of them judged with it, whatever was said of each before. */
const wordsOf = ({ about, job, prompts, opener }: AdminProfileReviewItem) => ({
  about: about === null ? null : { text: about, state: 'checking' as const },
  job: job === null ? null : { text: job, state: 'checking' as const },
  prompts: prompts.map((prompt) => ({ ...prompt, status: 'checking' as const })),
  ...(opener ? { opener: { ...opener, status: 'checking' as const } } : {}),
});

/** What of a profile nobody has looked at yet: the photos others will see, and every text. */
function unseenOf(item: AdminProfileReviewItem, seen: (key: string) => boolean): Unseen {
  const photos = item.photos.flatMap((photo) => (photo.url !== undefined && photo.status !== 'rejected' && !seen(photoKey(photo.id)) ? [photoKey(photo.id)] : []));
  const words = unseenWords(item.user.id, wordsOf(item), seen);
  return { ...words, photos, first: photos[0] ?? words.first };
}

/**
 * `/moderation/profiles`: new profiles before others see them, one at a
 * time, the longest waiting first; those sent back for changes and those
 * refused are views of their own (`?state=`). Letting somebody in makes
 * their profile seen at once; «not yet» sends them a message in their own
 * language. Whoever waits here with photos or texts to be judged as well
 * stands whole on `/moderation/people`.
 */
export function ProfileReviewPage() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const raw = params.get('state');
  const state = isReviewState(raw) ? raw : 'waiting';
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <Profiles
        key={state}
        state={state}
        views={
          <Segmented
            label={t('profiles.view')}
            value={state}
            options={reviewStates}
            text={(option) => t(`review.state.${option}` as MessageKey)}
            onChange={(next) => setParams(next === 'waiting' ? {} : { state: next }, { replace: true })}
            className="max-sm:w-full"
          />
        }
      />
      <UndoStrip />
    </div>
  );
}

function Profiles({ state, views }: { state: ProfileReviewState; views: ReactNode }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const mayDecide = can(me, 'moderation.decide');
  const queue = useProfileReviews(state);
  const card = useRef<HTMLDivElement>(null);
  const backs = decisionsFrom(state).filter((it): it is SendBackDecision => it !== 'approve');
  const [only] = backs.length === 1 ? backs : [];
  const read = (states: readonly ProfileReviewState[]) => {
    for (const each of states) void queryClient.invalidateQueries({ queryKey: reviewKeys.queue(each) });
  };
  return (
    <div ref={card} className="grid grid-cols-1 gap-6">
      <ReviewQueue<AdminProfileReviewItem>
        words={{ ...WORDS, done: EMPTY[state] }}
        queue={queue}
        keyOf={keyOf}
        drop={(item) => {
          dropFromPages<AdminProfileReviewItem>(reviewKeys.queue(state), (it) => it.user.id !== item.user.id);
          // Another view has gained it.
          read(reviewStates.filter((other) => other !== state));
        }}
        reread={() => read([state])}
        since={(item) => (state === 'waiting' ? item.submittedAt : undefined)}
        late={LATE_PROFILE_MINUTES}
        mayDecide={mayDecide}
        views={views}
        pictures={(item) => item.photos[0]?.url}
        bar={({ item, seen, decide }, ask) => {
          const unseen = unseenOf(item, seen.has);
          const { first } = unseen;
          const look = first === null ? undefined : () => lookAt(card.current, first);
          return {
            note: (
              <LookNote seen={first === null} onPress={look}>
                {first === null ? t('profiles.yes.effect') : unseenText(unseen, t, locale)}
              </LookNote>
            ),
            reject: { label: t(only === undefined ? 'reviewPeople.door.no' : only === 'reject' ? 'profiles.refuse' : 'profiles.needsChanges'), icon: X, onPress: () => ask('reject') },
            approve: {
              label: t('profiles.letIn'),
              icon: Check,
              asleep: first !== null,
              wake: look,
              // `from`: another view's by now is a 409 that keeps what stands.
              onPress: () => decide({ path: `/v1/admin/users/${item.user.id}/approve`, body: { from: item.state }, text: (t) => t('queue.did.profile.approve', { name: nameOf(t, item.user) }) }),
            },
          };
        }}
        sheet={(item, _what, { decide, close }) => (
          <SendBack
            name={nameOf(t, item.user)}
            lang={item.locale}
            decisions={backs}
            note
            onClose={close}
            onSend={(decision, reasonText, note) =>
              decide({
                path: `/v1/admin/users/${item.user.id}/${decision}`,
                body: { from: item.state, reasonText, ...(note ? { note } : {}) },
                refusal: true,
                text: (t) => t(decision === 'reject' ? 'queue.did.profile.reject' : 'queue.did.profile.needsChanges', { name: nameOf(t, item.user) }),
              })
            }
          />
        )}
      >
        {(view) => <Profile view={view} />}
      </ReviewQueue>
    </div>
  );
}

/** The profile as others would see it: the photos, the words, then what was said of it before. */
function Profile({ view: { item, name, seen } }: { view: UnderReview<AdminProfileReviewItem> }) {
  const { t, locale } = useI18n();
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(() => new Set());
  const [large, setLarge] = useState<string | null>(null);
  const photos = [...item.photos].sort((a, b) => a.position - b.position);
  const pieces = wordPieces(wordsOf(item), t, locale);
  const waiting = photos.filter((photo) => photo.status === 'review' || photo.status === 'processing').length;
  /** Which are approved and which are not is said on each only where they differ. */
  const mixed = new Set(photos.map((photo) => photo.status)).size > 1;
  // Four stand two by two: beside a large first one they would leave a hole.
  const mosaic = photos.length > 2 && photos.length !== 4;
  const { decision } = item;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] content-start gap-6 px-4 pb-5 sm:px-5 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] lg:gap-8">
      <div className="grid content-start gap-2.5">
        {photos.length === 0 ? (
          <p className="grid aspect-[4/3] place-items-center rounded-xl bg-stage p-4 text-center text-sm text-muted-foreground lg:aspect-[4/5]">{t('profiles.noPhotos')}</p>
        ) : (
          <ul aria-label={t('reviewPeople.shots')} className={cn('grid gap-2.5 sm:gap-3', photos.length === 1 ? 'grid-cols-1' : 'grid-cols-2', mosaic && 'sm:grid-cols-3')}>
            {photos.map((photo, index) => {
              const veiled = isSensitive(photo.modFlags ?? []) && !revealed.has(photo.id);
              const which = photo.position === 0 ? t('faces.photo.main') : t('faces.photo.other', { n: formatNumber(photo.position + 1, locale) });
              return (
                <li key={photo.id} data-look={photoKey(photo.id)} tabIndex={-1} className={cn('scroll-mt-16 scroll-mb-28 rounded-xl', mosaic && index === 0 && cn('sm:col-span-2 sm:row-span-2', photos.length % 2 === 1 && 'max-sm:col-span-2'))}>
                  <ReviewPhoto
                    url={photo.url}
                    alt={`${name}: ${which}`}
                    veiled={veiled}
                    onReveal={() => setRevealed((was) => new Set(was).add(photo.id))}
                    onSeen={() => seen.add(photoKey(photo.id))}
                    faded={photo.status === 'rejected'}
                    className={cn('aspect-[4/5] w-full rounded-xl', photos.length === 1 && 'mx-auto max-h-[calc(100dvh-20rem)]', mosaic && (index === 1 || index === 2) && 'sm:aspect-auto sm:h-full')}
                  >
                    {photo.url !== undefined && !veiled && (
                      <button type="button" onClick={() => setLarge(photo.id)} aria-label={t('photos.large', { which })} className="absolute inset-0 rounded-xl">
                        <Maximize2 className="absolute end-2 top-2 size-7 rounded-full bg-black/35 p-1.5 text-white" aria-hidden="true" />
                      </button>
                    )}
                    <ModFlags flags={photo.modFlags ?? []} />
                    {mixed && photo.status !== 'approved' && (
                      <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-linear-to-t from-black/65 to-transparent px-2.5 pt-6 pb-1.5 text-xs font-medium text-white">{t(`photoStatus.${photo.status}` as MessageKey)}</span>
                    )}
                  </ReviewPhoto>
                </li>
              );
            })}
          </ul>
        )}
        {waiting > 0 && <p className="text-[0.8125rem] leading-6 text-muted-foreground">{t('profiles.photosWait', { count: waiting })}</p>}
      </div>
      <div className="grid min-w-0 content-start gap-4">
        {decision && (
          <div className="grid gap-1 rounded-xl bg-warning-soft px-4 py-3 text-sm">
            <span className="text-[0.8125rem] font-medium text-warning">
              {decision.decidedBy
                ? t(decision.kind === 'rejected' ? 'profiles.lastDecision.rejectedBy' : 'profiles.lastDecision.needsChangesBy', { name: decision.decidedBy.displayName, time: formatDateTime(decision.decidedAt, locale) })
                : t(decision.kind === 'rejected' ? 'profiles.lastDecision.rejected' : 'profiles.lastDecision.needsChanges', { time: formatDateTime(decision.decidedAt, locale) })}
            </span>
            <p dir="auto" lang={item.locale} className="leading-7 whitespace-pre-wrap">
              {decision.reasonText}
            </p>
          </div>
        )}
        {pieces.length > 0 && <WaitingWords uid={item.user.id} pieces={pieces} seen={seen} />}
        <p className="text-[0.8125rem] leading-6 text-muted-foreground">
          {joinFacts(
            [
              t('profiles.signedUp', { date: formatDate(item.signedUpAt, locale) }),
              item.rounds > 0 ? t('profiles.rounds', { count: item.rounds }) : null,
              item.locale !== locale ? t('profiles.language', { language: languageName(item.locale, locale) }) : null,
            ].filter((fact) => fact !== null),
            locale,
          )}
        </p>
      </div>
      {large !== null && <CloseLook url={photos.find((photo) => photo.id === large)?.url ?? ''} title={name} onClose={() => setLarge(null)} />}
    </div>
  );
}
