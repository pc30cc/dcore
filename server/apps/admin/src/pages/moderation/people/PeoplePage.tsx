import { adminReviewPartKinds, type AdminReviewDecision, type AdminReviewItem, type AdminReviewPart } from '@app/shared';
import { Check, CircleCheck, Eye, SkipForward, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PageHeader } from '@/components/layout/PageHeader';
import { DecisionBar } from '@/components/moderation/DecisionBar';
import { OldestWait } from '@/components/moderation/OldestWait';
import { QueueDone } from '@/components/moderation/QueueDone';
import { UndoStrip } from '@/components/moderation/UndoStrip';
import { LoadError } from '@/components/QueryState';
import { Skeleton } from '@/components/ui/skeleton';
import type { Translate } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { decideLater, undoLast, useCovered, useDecisions } from '@/lib/decisions';
import { listOf } from '@/lib/format';
import type { ApiError } from '@/lib/http';
import { conflictText } from '@/lib/problemText';
import { useReasons } from '@/lib/queries';
import { useQueueKeys } from '@/lib/queueKeys';
import { acceptance, dropParts, partKey, picturesOf, sendParts, unseenOf, useReviewPeople, warmUp } from '@/lib/reviewPeople';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useLookAgain, useQueue } from '@/lib/useQueue';
import { useSeen } from '@/lib/useSeen';
import { motionBehavior } from '@/lib/useSelectedInView';
import { useSession } from '@/lib/useSession';
import { useWide } from '@/lib/useWide';
import { QueueKeysHint, QueuePosition, RefreshButton } from '../QueueParts';
import { PersonCard, type CardPart, type Pressed, type Refusing } from './PersonCard';
import { RefuseSheet, type Refusal } from './RefuseSheet';

const uidOf = (item: AdminReviewItem) => item.user.id;
/** The kinds of work this page does: with nobody left on it, the next one is another. */
const KINDS = ['photos', 'videos', 'faces', 'texts'];

/** A part something was pressed on, kept so that the card can show it until the person leaves the screen. */
interface Press {
  uid: string;
  part: AdminReviewPart;
  pressed: Pressed;
}

/** Under this from the top of the window a card's head is behind the bar. */
const HEAD_PX = 60;

const placeOf = ({ part }: CardPart) => adminReviewPartKinds.indexOf(part.kind) * 10 + (part.kind === 'photo' ? part.position : 0);

/** The part a key means: the one with the focus in it, else the one under the pointer. */
const partAtHand = (): string | null => (document.activeElement?.closest('[data-part]') ?? document.querySelector('[data-part]:hover'))?.getAttribute('data-part') ?? null;

/**
 * `/moderation/people`: a person judged once. Everything of them that waits
 * is on one card: the photos, the clip, the face check, the words, the door
 * of a new account. Each part can be refused by itself with a reason;
 * «All is well» accepts the rest in one press, and sleeps until every photo
 * was looked at and the clip was played. The face check is a press of its
 * own. Every press waits ten seconds and can be taken back; the next person
 * is there at once. What nothing was pressed on keeps waiting.
 *
 * Keys: A accepts (or leads to what was not looked at yet), R refuses the
 * part at hand, J and K go to another person, Z takes the last press back.
 */
export function PeoplePage() {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const mayDecide = can(me, 'moderation.decide');
  const mayVerify = mayDecide && can(me, 'users.verify');
  const queue = useReviewPeople();
  const rules = useReasons().data?.photoRules;
  const covered = useCovered();
  const waiting = useDecisions();
  const seen = useSeen();
  const wide = useWide();
  const card = useRef<HTMLElement>(null);
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(() => new Set());
  const [presses, setPresses] = useState<readonly Press[]>([]);
  const [refusing, setRefusing] = useState<Refusing | null>(null);
  const [watched, setWatched] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const loaded = useMemo(() => queue.data?.pages.flatMap((page) => page.items) ?? [], [queue.data]);
  const people = useMemo(
    () =>
      loaded.flatMap((item) => {
        const parts = item.parts.filter((part) => !covered.has(partKey(item.user.id, part)));
        // A face check is judged by whoever may verify people: somebody with nothing else waiting is not this admin's.
        return parts.some((part) => part.kind !== 'face' || mayVerify || !mayDecide) ? [{ ...item, parts }] : [];
      }),
    [loaded, covered, mayDecide, mayVerify],
  );
  const { current, index, select, show } = useQueue(people, uidOf);
  const uid = current?.user.id ?? '';
  const open = current?.parts ?? [];
  const openKeys = new Set(open.map((part) => partKey(uid, part)));
  const kept = presses.filter((it) => it.uid === uid && !openKeys.has(partKey(uid, it.part)));
  const parts: CardPart[] = [
    ...open.map((part) => ({ part, pressed: null, undoable: false })),
    ...kept.map(({ part, pressed }) => ({ part, pressed, undoable: waiting.some((it) => it.state === 'waiting' && it.covers.includes(partKey(uid, part))) })),
  ].sort((a, b) => placeOf(a) - placeOf(b));
  /** Nothing but the face check is left: the bar asks for it. */
  const face = open.length > 0 && open.every((part) => part.kind === 'face') ? open[0] : undefined;
  const unseen = unseenOf(uid, open, seen.has);

  const { hasNextPage, isFetchingNextPage, fetchNextPage, refetch } = queue;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && people.length - index <= 3) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, people.length, index]);
  useEffect(() => warmUp([...picturesOf(people[index + 1]), ...picturesOf(people[index + 2])]), [people, index]);
  useLookAgain(queue.isSuccess && people.length === 0, refetch);

  // Another person, or only the face left of this one: the card is read from its top.
  const alone = face !== undefined;
  useEffect(() => {
    if (card.current && card.current.getBoundingClientRect().top < HEAD_PX) card.current.scrollIntoView?.({ block: 'start' });
  }, [uid, alone]);

  const nameIn = (words: Translate, item: AdminReviewItem) => item.user.name ?? words('users.noName');
  const go = (to: number) => {
    setDone(null);
    select(to);
  };
  /** The walk goes round: after the last, whoever was passed over. */
  const skip = () => go(index + 1 < people.length ? index + 1 : 0);

  async function send(of: string, decisions: readonly AdminReviewDecision[]) {
    const { again, stale } = await sendParts(of, decisions);
    // What stands there is somebody else's word: the card does not show this press as done.
    if (stale.length > 0) setPresses((was) => was.filter((it) => it.uid !== of || !stale.includes(partKey(of, it.part))));
    return again;
  }

  /** One press on one part: it stays on the card as decided, and waits for its ten seconds. */
  function press(item: AdminReviewItem, part: AdminReviewPart, { decision, pressed, text }: Refusal) {
    const of = item.user.id;
    const key = partKey(of, part);
    setRefusing(null);
    setPresses((was) => [...was.filter((it) => it.uid !== of || partKey(of, it.part) !== key), { uid: of, part, pressed }]);
    setDone(text(t, locale));
    decideLater({ covers: [key], refusal: pressed.reason !== null, text, send: () => send(of, [decision]), onUndo: () => show(of) });
  }

  function acceptRest() {
    if (!current || !mayDecide || unseen.first !== null) return;
    const decisions = acceptance(open);
    if (decisions.length === 0) return;
    const item = current;
    const text = (words: Translate) => words(kept.some((it) => it.pressed.reason !== null) ? 'queue.did.rest' : 'queue.did.all', { name: nameIn(words, item) });
    setDone(text(t));
    decideLater({ covers: decisions.map((it) => partKey(uid, it)), text, send: () => send(item.user.id, decisions), onUndo: () => show(item.user.id) });
  }

  function acceptFace() {
    const item = current;
    const part = open.find((it) => it.kind === 'face');
    if (!item || !part || !mayVerify || watched !== part.id) return;
    press(item, part, { decision: { kind: 'face', id: part.id, decision: 'approve' }, pressed: { reason: null }, text: (words) => words('queue.did.face.approve', { name: nameIn(words, item) }) });
  }

  function refuse(part: AdminReviewPart | undefined) {
    if (!part || !mayDecide || (part.kind === 'face' && !mayVerify)) return;
    setRefusing(part.kind === 'text' ? { kind: 'text', part, from: null } : ({ kind: part.kind, part } as Refusing));
  }

  function lookAt(key: string) {
    const target = card.current?.querySelector<HTMLElement>(`[data-look="${CSS.escape(key)}"]`);
    target?.scrollIntoView?.({ block: 'center', behavior: motionBehavior() });
    target?.focus({ preventScroll: true });
  }

  function faceGone(item: AdminReviewItem, part: AdminReviewPart, failure: ApiError) {
    showToast((words) => conflictText(failure, words) ?? words('queue.alreadyDecided'), 'info', 6_000);
    dropParts(item.user.id, new Set([partKey(item.user.id, part)]));
  }

  const missing = [
    ...(unseen.photos.length > 0 ? [t('reviewPeople.photos', { count: unseen.photos.length })] : []),
    ...(unseen.clip ? [t('reviewPeople.clip')] : []),
    ...(unseen.words.length > 0 ? [t('reviewPeople.texts', { count: unseen.words.length })] : []),
  ];
  const unseenText = [
    ...(missing.length > 0 ? [t('reviewPeople.unseen', { what: listOf(missing, locale) })] : []),
    ...(unseen.voices.length > 0 ? [t('reviewPeople.unheard', { count: unseen.voices.length })] : []),
  ].join(t('reviewPeople.and'));

  function approve() {
    if (face) return acceptFace();
    if (unseen.first === null) return acceptRest();
    setDone(unseenText);
    lookAt(unseen.first);
  }

  useQueueKeys({
    onApprove: current && mayDecide ? approve : undefined,
    onReject: current && mayDecide ? () => refuse(open.find((part) => partKey(uid, part) === partAtHand()) ?? open[0]) : undefined,
    onNext: current ? skip : undefined,
    onPrevious: current ? () => go(index - 1) : undefined,
    onUndo: waiting.some((it) => it.state === 'waiting') ? undoLast : undefined,
  });

  const total = Math.max(people.length, (queue.data?.pages[0]?.waiting ?? 0) - (loaded.length - people.length));
  const count = t('queue.waitingPeople', { count: total });
  let note = null;
  if (mayDecide && face) note = <span className="text-muted-foreground">{t(watched === face.id ? 'reviewPeople.faceLeft' : 'reviewPeople.faceFirst')}</span>;
  else if (mayDecide && unseen.first !== null)
    note = (
      <button type="button" onClick={() => unseen.first !== null && lookAt(unseen.first)} className="flex min-h-9 items-center gap-2 rounded-full px-3 text-warning transition-colors duration-160 ease-standard hover:bg-warning-soft max-sm:-my-2 max-sm:min-h-10 lg:-ms-3">
        <Eye className="size-4 shrink-0" strokeWidth={2} aria-hidden="true" />
        {unseenText}
      </button>
    );
  else if (mayDecide)
    note = (
      <span className="flex items-center gap-2 text-success">
        <CircleCheck className="size-4 shrink-0" strokeWidth={2} aria-hidden="true" />
        {t('reviewPeople.seen')}
      </span>
    );
  const next = { label: t('reviewPeople.next'), icon: SkipForward, onPress: skip, disabled: people.length < 2 };
  const reveal = useCallback((id: string) => setRevealed((was) => new Set(was).add(id)), []);

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        title={t('reviewPeople.title')}
        meta={
          current && (
            <>
              <span className="font-medium text-secondary-foreground">{count}</span>
              {people[0] && <OldestWait since={people[0].waitingSince} late={rules?.alertMinutes ?? 0} />}
              <QueueKeysHint approve={mayDecide} reject={mayDecide} className="hidden lg:flex" />
            </>
          )
        }
        actions={wide && <RefreshButton onClick={() => void refetch()} busy={queue.isFetching} />}
      />
      <QueuePosition text={current ? `${nameIn(t, current)}. ${count}` : ''} done={done} />
      {queue.isPending ? (
        <CardSkeleton />
      ) : queue.isError && loaded.length === 0 ? (
        <LoadError error={queue.error} onRetry={() => void refetch()} />
      ) : !current ? (
        <QueueDone kinds={KINDS} title={t('reviewPeople.done')} />
      ) : (
        <article ref={card} aria-label={nameIn(t, current)} className="flex flex-col overflow-clip rounded-2xl border bg-card text-card-foreground shadow-card lg:min-h-[calc(100dvh-12rem)]">
          {/* As tall as the window at least: the buttons stand in the same place for everybody. */}
          <div key={uid} className="flex-1 animate-in duration-240 ease-enter fade-in-0">
            <PersonCard
              item={current}
              parts={parts}
              alone={alone}
              seen={seen}
              revealed={(id) => revealed.has(id)}
              onReveal={reveal}
              mayDecide={mayDecide}
              mayVerify={mayVerify}
              onRefuse={setRefusing}
              onFace={acceptFace}
              onWatch={setWatched}
              watched={watched}
              onFaceGone={(part, failure) => faceGone(current, part, failure)}
            />
          </div>
          {!mayDecide ? (
            <DecisionBar sticky other={next} />
          ) : face ? (
            <DecisionBar
              sticky
              note={note}
              reject={{ label: t('reviewPeople.face.no'), icon: X, onPress: () => refuse(face) }}
              other={next}
              approve={{ label: t('reviewPeople.face.yes'), icon: Check, onPress: acceptFace, disabled: watched !== face.id }}
            />
          ) : (
            <DecisionBar sticky note={note} other={next} approve={{ label: t(kept.some((it) => it.pressed.reason !== null) ? 'reviewPeople.rest' : 'reviewPeople.all'), onPress: acceptRest, disabled: unseen.first !== null }} />
          )}
        </article>
      )}
      <UndoStrip />
      {refusing && current && <RefuseSheet user={current.user} what={refusing} rules={rules} onClose={() => setRefusing(null)} onRefuse={(refusal) => press(current, refusing.part, refusal)} />}
    </div>
  );
}

/** The card's own shape while the first people are read (a fast answer shows none of it). */
function CardSkeleton() {
  const { t } = useI18n();
  return (
    <div aria-busy="true" className="animate-in fill-mode-both rounded-2xl border bg-card p-5 shadow-card delay-150 duration-240 fade-in-0">
      <span className="sr-only">{t('common.loading')}</span>
      <div className="flex items-center gap-3">
        <Skeleton aria-hidden="true" className="size-10 rounded-full" />
        <Skeleton aria-hidden="true" className="h-10 w-48 rounded-lg" />
      </div>
      <div className="mt-5 grid gap-6 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <div className="grid grid-cols-2 gap-3">
          <Skeleton aria-hidden="true" className="aspect-[4/5] rounded-xl max-lg:col-span-2" />
          <Skeleton aria-hidden="true" className="aspect-[4/5] rounded-xl" />
          <Skeleton aria-hidden="true" className="aspect-[4/5] rounded-xl lg:hidden" />
        </div>
        <Skeleton aria-hidden="true" className="h-48 rounded-xl max-lg:hidden" />
      </div>
    </div>
  );
}
