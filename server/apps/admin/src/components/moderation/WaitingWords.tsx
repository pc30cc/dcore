import { useRef, type ReactNode } from 'react';
import { useI18n } from '@/i18n/useI18n';
import { listOf } from '@/lib/format';
import { readKey, voiceKey, wordKey } from '@/lib/reviewPeople';
import { useLookedAt, type Seen } from '@/lib/useSeen';
import { cn } from '@/lib/utils';
import { waitingParts, type WordPart, type WordPiece } from '@/lib/words';
import { RefuseButton, WordText } from './Words';

/**
 * Somebody's texts that wait, each under the question it answers. The about
 * and the job are refused together: one block, one «Reject». A text counts
 * as read once its end was in view, a recorded answer once it was played;
 * written or recorded anew, it is to be read again. `large`: they are what
 * the page is for, not a part of a card.
 */
export function WaitingWords({ uid, pieces, seen, faded = false, large = false, onRefuse }: { uid: string; pieces: readonly WordPiece[]; seen: Seen; faded?: boolean; large?: boolean; onRefuse?: ((from: WordPart) => void) | undefined }) {
  const { t, locale } = useI18n();
  return (
    <ul className={cn('grid', large ? 'divide-y' : 'gap-2.5')}>
      {waitingParts(pieces).map((of) => {
        const group = pieces.filter((piece) => piece.part === of && piece.state === 'checking');
        const refuse = onRefuse && (
          <RefuseButton
            onPress={() => onRefuse(of)}
            label={t('reviewPeople.refuse', {
              what: listOf(
                group.map((it) => it.label),
                locale,
              ),
            })}
          />
        );
        const read = (key: string) =>
          readKey(
            key,
            group.map((it) => it.mark),
          );
        return (
          <Read
            key={read(String(of))}
            look={wordKey(uid, of)}
            onRead={() => seen.add(read(wordKey(uid, of)))}
            className={cn('grid', large ? 'gap-5 py-6 first:pt-0 last:pb-0' : 'gap-3 rounded-xl bg-muted ps-4 pe-2 pt-2 pb-3', faded && 'opacity-60')}
          >
            {group.map((piece, index) => (
              <WordText
                key={piece.key}
                piece={piece}
                large={large}
                look={typeof of === 'number' ? voiceKey(uid, of) : undefined}
                onHeard={typeof of === 'number' ? () => seen.add(read(voiceKey(uid, of))) : undefined}
                end={index === 0 && refuse}
              />
            ))}
          </Read>
        );
      })}
    </ul>
  );
}

/** One text, read once its end stood in view: one longer than the screen is scrolled through. */
function Read({ look, onRead, className, children }: { look: string; onRead: () => void; className?: string; children: ReactNode }) {
  const end = useRef<HTMLSpanElement>(null);
  useLookedAt(end, true, onRead);
  return (
    <li data-look={look} tabIndex={-1} className={cn('relative scroll-mt-16 scroll-mb-28', className)}>
      {children}
      <span ref={end} data-slot="text-end" aria-hidden="true" className="absolute inset-x-0 bottom-0 h-px" />
    </li>
  );
}
