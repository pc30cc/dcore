import type { AdminQueuePhoto, AdminUserRef } from '@app/shared';
import type { InfiniteData } from '@tanstack/react-query';
import { SkipForward } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { PageHeader } from '@/components/layout/PageHeader';
import { DecisionBar, type BarAction } from '@/components/moderation/DecisionBar';
import { OldestWait } from '@/components/moderation/OldestWait';
import { PersonLine } from '@/components/moderation/PersonLine';
import { QueueDone } from '@/components/moderation/QueueDone';
import { QueueStrip } from '@/components/moderation/QueueStrip';
import { LoadError } from '@/components/QueryState';
import { Skeleton } from '@/components/ui/skeleton';
import type { MessageKey } from '@/i18n/messages';
import type { Wording } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { undoLast, useCovered, useUndecided } from '@/lib/decisions';
import { factsOf } from '@/lib/format';
import { nameOf, positionText } from '@/lib/moderation';
import type { conflictText } from '@/lib/problemText';
import type { Page } from '@/lib/queries';
import { decideItem } from '@/lib/queueDecision';
import { useQueueKeys } from '@/lib/queueKeys';
import { warmUp } from '@/lib/reviewPeople';
import { once, useFromHead, useQueue, type QueueRead } from '@/lib/useQueue';
import { useSeen, type Seen } from '@/lib/useSeen';
import { useWide } from '@/lib/useWide';
import { cn } from '@/lib/utils';
import { QueueKeysHint, QueuePosition, QueueProgress, RefreshButton } from './QueueParts';

/** A queue's own words. */
export interface QueueWords {
  /** This kind of work as the first page names it: with nothing left of it, the next one is another. */
  work: string;
  /** The page. */
  title: MessageKey;
  /** The card of the one under review. */
  focused: MessageKey;
  /** Nothing waits. */
  done: MessageKey;
  /** Passing one over. */
  next: MessageKey;
  /** What one of them is called («photo» 1 of 3). */
  one: MessageKey;
}

/** One press: what is asked of the API, and what the strip of the ten seconds says. */
export interface Press {
  path: string;
  body: unknown;
  text: Wording;
  refusal?: boolean;
}

/** Whoever it is about: the name and the photo, and what the queue knows of them besides. */
type Person = AdminUserRef & Partial<Pick<AdminQueuePhoto['user'], 'age' | 'gender' | 'country' | 'verified'>>;

/** The one under review, for the page that draws it. */
export interface UnderReview<T> {
  item: T;
  name: string;
  /** Its content was flagged, and nobody has chosen to look yet. */
  veiled: boolean;
  reveal: () => void;
  seen: Seen;
  decide: (press: Press) => void;
}

/**
 * A review queue: one thing at a time, large, with whose it is. Yes and no
 * are at the thumb however tall it is, the next one is there at once, and
 * each press can be taken back for ten seconds. Every queue is this page
 * with its own card (`children`), its own two buttons (`bar`), and what its
 * «no» asks (`sheet`, opened by `ask`).
 *
 * `strip` shows the others too: beside a narrow card as a grid (pictures),
 * or, with `side`, in a small column beside a wide one. One whose content
 * the checks flagged stays veiled until somebody chooses to look. Keys: A
 * presses the yes (or shows a veiled one), R the no, J and K move, Z takes
 * the last press back.
 */
export function ReviewQueue<T extends { user: Person }, W = 'reject'>({
  words,
  queue,
  keyOf,
  drop,
  reread,
  since,
  late,
  mayDecide,
  views,
  flagged,
  strip,
  facts,
  end,
  pictures,
  conflict,
  snug = false,
  bar,
  sheet,
  children,
}: {
  words: QueueWords;
  queue: QueueRead & { data: InfiniteData<Page<T> & { waiting?: number }> | undefined; isPending: boolean; isError: boolean; isFetching: boolean; error: unknown };
  /** `kind:id`, as every queue names it (`partKey`). */
  keyOf: (item: T) => string;
  /** Takes a settled one out of the list. */
  drop: (item: T) => void;
  /** What it was about has changed meanwhile: it is read, and judged, again. */
  reread?: () => void;
  since: (item: T) => string | undefined;
  /** The minutes one may wait (0: no line). */
  late: number;
  mayDecide: boolean;
  /** Beside the title. */
  views?: ReactNode;
  flagged?: (item: T) => boolean;
  strip?: { side?: boolean; tall?: boolean; of: (item: T) => { url: string | undefined; marked?: boolean; foot?: string | undefined; says?: readonly string[] } };
  /** Said of the person after what every queue says. */
  facts?: (item: T) => readonly (string | null | undefined | false)[];
  /** At the end of the person's line. */
  end?: (item: T) => ReactNode;
  /** What the next ones open with, asked for ahead. */
  pictures?: (item: T) => string | undefined;
  /** A 409's words, where they are not a photo's. */
  conflict?: typeof conflictText;
  /** A wide card no taller than what it holds (words that are weighed, not looked through). */
  snug?: boolean;
  bar: (view: UnderReview<T>, ask: (what: W) => void) => { approve?: BarAction | undefined; reject?: BarAction | undefined; note?: ReactNode };
  sheet?: (item: T, what: W, act: { seen: Seen; decide: (press: Press) => void; close: () => void }) => ReactNode;
  /** The thing itself, and what is known of it. */
  children: (view: UnderReview<T>, ask: (what: W) => void) => ReactNode;
}) {
  const { t, locale } = useI18n();
  const wide = useWide();
  const loaded = useMemo(() => once(queue.data?.pages.flatMap((page) => page.items) ?? [], keyOf), [queue.data, keyOf]);
  const covered = useCovered();
  const items = useUndecided(loaded, keyOf);
  const { current, index, select, show } = useQueue(queue, items, keyOf);
  const seen = useSeen();
  const card = useRef<HTMLElement>(null);
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(() => new Set());
  const [asked, setAsked] = useState<{ item: T; what: W } | null>(null);
  const [done, setDone] = useState<{ key: string; text: string } | null>(null);
  const [first, second] = [items[index + 1], items[index + 2]].map((item) => item && pictures?.(item));
  useEffect(() => warmUp([first, second]), [first, second]);
  useFromHead(card, current && keyOf(current));

  const veiled = (item: T) => flagged?.(item) === true && !revealed.has(keyOf(item));
  // The answer's own count is of everybody; without one, the plus says that more can be read.
  const waiting = queue.data?.pages.at(-1)?.waiting;
  const total = waiting === undefined ? items.length : Math.max(items.length, waiting - (loaded.length - items.length));
  const position = (n: number) => positionText(t, t(words.one), n, total, waiting === undefined && queue.hasNextPage);
  const go = (to: number) => {
    setDone(null);
    select(to);
  };
  const ask = (item: T) => (what: W) => setAsked({ item, what });

  function decide(item: T, { path, body, text, refusal = false }: Press) {
    setAsked(null);
    setDone({ key: keyOf(item), text: text(t, locale) });
    decideItem({ key: keyOf(item), uid: item.user.id, path, body, text, refusal, conflict, drop: () => drop(item), reread, onUndo: () => show(keyOf(item)) });
  }

  const view: UnderReview<T> | undefined = current && {
    item: current,
    name: nameOf(t, current.user),
    veiled: veiled(current),
    reveal: () => setRevealed((was) => new Set(was).add(keyOf(current))),
    seen,
    decide: (press) => decide(current, press),
  };
  const buttons = view && mayDecide ? bar(view, ask(view.item)) : {};
  const { approve, reject } = buttons;

  /** A veiled one is never approved unseen: the first press shows it, the next one decides. */
  function press() {
    if (view?.veiled) view.reveal();
    else if (approve && !approve.disabled) (approve.asleep ? approve.wake : approve.onPress)?.();
  }

  useQueueKeys({
    onApprove: approve ? press : undefined,
    onReject: reject && !reject.disabled ? reject.onPress : undefined,
    onNext: () => go(index + 1),
    onPrevious: () => go(index - 1),
    onUndo: undoLast,
  });

  const title = t(words.title);
  /** What was read is decided, and more waits than was read. */
  const coming = !current && queue.hasNextPage;
  const beside = strip !== undefined && strip.side !== true;
  const column = strip?.side === true && items.length > 1;
  // The walk goes round: after the last, whoever was passed over.
  const next = { label: t(words.next), icon: SkipForward, onPress: () => go(index + 1 < items.length ? index + 1 : 0), disabled: items.length < 2 };
  const oldest = items[0] && since(items[0]);

  return (
    <>
      <PageHeader
        title={title}
        meta={
          current && (
            <>
              <QueueProgress text={position(index + 1)} />
              {oldest !== undefined && <OldestWait since={oldest} late={late} />}
              <QueueKeysHint undo={mayDecide} className="hidden lg:flex" />
            </>
          )
        }
        actions={
          (views || wide) && (
            <>
              {views}
              {wide && <RefreshButton onClick={() => void queue.refetch()} busy={queue.isFetching} />}
            </>
          )
        }
      />
      {/* Taken back, or not recorded after all: it is not said any more that it was decided. */}
      <QueuePosition text={current ? position(index + 1) : ''} done={done && covered.has(done.key) ? done.text : null} />
      {queue.isPending || (coming && !queue.isError) ? (
        <QueueSkeleton beside={beside} />
      ) : queue.isError && (coming || loaded.length === 0) ? (
        <LoadError error={queue.error} onRetry={() => void (coming ? queue.fetchNextPage() : queue.refetch())} />
      ) : !current || !view ? (
        <QueueDone kinds={[words.work]} title={t(words.done)} />
      ) : (
        <div className={cn('grid grid-cols-1 items-start gap-4 lg:gap-6', beside && 'lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]', column && 'lg:grid-cols-[minmax(0,1fr)_minmax(0,15rem)]')}>
          <section
            ref={card}
            aria-label={t(words.focused)}
            className={cn(
              'flex min-w-0 scroll-mt-20 flex-col overflow-clip rounded-2xl border bg-card text-card-foreground shadow-card',
              // A wide card is as tall as the window at least: its buttons stand in the same place for everybody.
              beside ? 'lg:sticky lg:top-20 lg:order-last' : !snug && 'lg:min-h-[calc(100dvh-12rem)]',
            )}
          >
            <PersonLine
              user={current.user}
              age={current.user.age ?? null}
              facts={[
                current.user.gender && t(`gender.${current.user.gender}` as MessageKey),
                current.user.verified && t('user.badge.verified'),
                ...(facts?.(current) ?? []),
              ]}
              end={end?.(current)}
              className={cn('px-4 py-3', !beside && 'sm:px-5')}
            />
            <div key={keyOf(current)} className="flex min-w-0 flex-1 animate-in flex-col duration-240 ease-enter fade-in-0">
              {children(view, ask(current))}
            </div>
            <DecisionBar broad={!beside} other={next} {...buttons} />
          </section>
          {strip && (beside || column || (!wide && items.length > 1)) && (
            <QueueStrip
              label={title}
              tall={strip.tall}
              side={strip.side}
              index={index}
              onSelect={go}
              items={items.map((item, i) => {
                const { url, marked, foot, says = [] } = strip.of(item);
                return { id: keyOf(item), label: factsOf([nameOf(t, item.user), position(i + 1), ...says], locale), url, veiled: veiled(item), flagged: marked === true, foot };
              })}
            />
          )}
        </div>
      )}
      {asked && sheet?.(asked.item, asked.what, { seen, decide: (it) => decide(asked.item, it), close: () => setAsked(null) })}
    </>
  );
}

/** The queue's own shape while it is read (a fast answer shows none of it). */
function QueueSkeleton({ beside }: { beside: boolean }) {
  const { t } = useI18n();
  return (
    <div aria-busy="true" className={cn('grid animate-in items-start gap-6 fill-mode-both delay-150 duration-240 fade-in-0', beside && 'lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]')}>
      <span className="sr-only">{t('common.loading')}</span>
      {beside ? (
        <>
          <Skeleton aria-hidden="true" className="aspect-[4/5] w-full rounded-2xl lg:order-last" />
          <div aria-hidden="true" className="grid grid-cols-4 gap-3 max-lg:hidden">
            {Array.from({ length: 8 }, (_, i) => (
              <Skeleton key={i} className="aspect-[4/5] w-full rounded-xl" />
            ))}
          </div>
        </>
      ) : (
        <div aria-hidden="true" className="grid gap-5 rounded-2xl border bg-card p-5 shadow-card">
          <div className="flex items-center gap-3">
            <Skeleton className="size-10 rounded-full" />
            <Skeleton className="h-10 w-48 rounded-lg" />
          </div>
          <Skeleton className="h-64 w-full rounded-xl" />
        </div>
      )}
    </div>
  );
}
