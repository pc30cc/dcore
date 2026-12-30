import type { AdminTextQueueItem } from '@app/shared';
import { Check, ChevronDown, X } from 'lucide-react';
import { useRef } from 'react';
import { LookNote } from '@/components/moderation/LookNote';
import { RefuseWords } from '@/components/moderation/RefuseWords';
import { UndoStrip } from '@/components/moderation/UndoStrip';
import { WaitingWords } from '@/components/moderation/WaitingWords';
import { WordText } from '@/components/moderation/Words';
import { Badge } from '@/components/ui/badge';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { LATE_MINUTES, nameOf } from '@/lib/moderation';
import { dropFromPages, queryClient, queryKeys, useTextQueue } from '@/lib/queries';
import { lookAt, unseenText, unseenWords } from '@/lib/reviewPeople';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';
import { refusedPieces, waitingParts, wordPieces, type WordPart } from '@/lib/words';
import { ReviewQueue, type QueueWords, type UnderReview } from './ReviewQueue';

const WORDS: QueueWords = { work: 'texts', title: 'texts.title', focused: 'texts.focused', done: 'texts.done', next: 'reviewPeople.next', one: 'queue.kind.person' };
const keyOf = (item: AdminTextQueueItem) => `text:${item.user.id}`;
/** Read again: since when the oldest of the rest waits comes with it. */
const reread = () => void queryClient.invalidateQueries({ queryKey: queryKeys.textQueue });

/**
 * `/moderation/texts`: what people wrote about themselves, one person at a
 * time: each waiting text large, under the question it answers, with the
 * words of the banned list marked in it. A yes accepts all that wait; a no
 * asks which of them and why (the rest is accepted with it). A profile that
 * was changed meanwhile is read, and judged, again.
 */
export function TextQueuePage() {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const mayDecide = can(me, 'moderation.decide');
  const queue = useTextQueue();
  const card = useRef<HTMLDivElement>(null);
  return (
    <div ref={card} className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <ReviewQueue<AdminTextQueueItem, WordPart | null>
        words={WORDS}
        queue={queue}
        keyOf={keyOf}
        drop={(item) => {
          dropFromPages<AdminTextQueueItem>(queryKeys.textQueue, (it) => it.user.id !== item.user.id);
          reread();
        }}
        reread={reread}
        since={() => queue.data?.pages[0]?.oldestAt}
        late={LATE_MINUTES}
        mayDecide={mayDecide}
        bar={({ item, seen, decide }, ask) => {
          const unseen = unseenWords(item.user.id, item, seen.has);
          const { first } = unseen;
          const look = first === null ? undefined : () => lookAt(card.current, first);
          return {
            note: (
              <LookNote seen={first === null} onPress={look}>
                {first === null ? t('texts.yes.effect') : unseenText(unseen, t, locale)}
              </LookNote>
            ),
            reject: { label: t('queue.reject'), icon: X, onPress: () => ask(null) },
            approve: {
              label: t('queue.approve'),
              icon: Check,
              asleep: first !== null,
              wake: look,
              onPress: () => decide({ path: `/v1/admin/moderation/texts/${item.user.id}/approve`, body: { version: item.version }, text: (t) => t('queue.did.text.approve', { name: nameOf(t, item.user) }) }),
            },
          };
        }}
        sheet={(item, from, { seen, decide, close }) => (
          <RefuseWords
            uid={item.user.id}
            name={nameOf(t, item.user)}
            words={item}
            seen={seen}
            from={from}
            onClose={close}
            onRefuse={(parts, reason) =>
              decide({
                path: `/v1/admin/moderation/texts/${item.user.id}/reject`,
                body: { version: item.version, reason, ...namedParts(parts) },
                refusal: true,
                text: (t) => t('queue.did.text.reject', { name: nameOf(t, item.user), reason: t(`reason.text.${reason}` as MessageKey) }),
              })
            }
          />
        )}
      >
        {(view, ask) => <Texts view={view} onRefuse={mayDecide ? ask : undefined} />}
      </ReviewQueue>
      <UndoStrip />
    </div>
  );
}

/** The parts refused as this route takes them: each part said, so that none is refused for being left out. */
const namedParts = (parts: readonly WordPart[]) => ({ profile: false, prompts: [], opener: false, ...refusedPieces(parts) });

function Texts({ view: { item, seen }, onRefuse }: { view: UnderReview<AdminTextQueueItem>; onRefuse: ((from: WordPart) => void) | undefined }) {
  const { t, locale } = useI18n();
  const pieces = wordPieces(item, t, locale);
  const judged = pieces.filter((piece) => piece.state !== 'checking');
  const several = waitingParts(pieces).length > 1;
  return (
    <div className="grid w-full max-w-3xl flex-1 content-start gap-6 self-center px-4 pt-3 pb-6 sm:px-5 lg:content-center lg:py-10">
      {/* One text alone is refused from the bar; of several, each by itself too. */}
      <WaitingWords uid={item.user.id} pieces={pieces} seen={seen} large onRefuse={several ? onRefuse : undefined} />
      {judged.length > 0 && (
        <details className="group border-t pt-3">
          <summary className="flex min-h-10 w-fit cursor-pointer items-center gap-1.5 rounded-md text-[0.8125rem] font-medium text-muted-foreground select-none hover:text-foreground [&::-webkit-details-marker]:hidden">
            <ChevronDown className="size-4 transition-transform duration-160 ease-standard group-open:rotate-180" aria-hidden="true" />
            {t('texts.judged', { count: judged.length })}
          </summary>
          <ul className="mt-2 grid gap-4">
            {judged.map((piece) => (
              <li key={piece.key}>
                <WordText
                  piece={piece}
                  end={
                    <Badge variant={piece.state === 'approved' ? 'success' : 'destructive'} dot>
                      {t(`textState.${piece.state}` as MessageKey)}
                    </Badge>
                  }
                />
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
