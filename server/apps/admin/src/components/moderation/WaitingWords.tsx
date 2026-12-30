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
        return (
          <WaitingText
            key={readKey(
              String(of),
              group.map((it) => it.mark),
            )}
            uid={uid}
            of={of}
            pieces={group}
            seen={seen}
            large={large}
            end={refuse}
            className={cn(large ? 'gap-5 py-6 first:pt-0 last:pb-0' : 'gap-3 rounded-xl bg-muted ps-4 pe-2 pt-2 pb-3', faded && 'opacity-60')}
          />
        );
      })}
    </ul>
  );
}

/**
 * One of them (its `pieces` are judged together), read once its end stood in
 * view: one longer than the screen is scrolled through. `bare`: it stands
 * under a row that names it, not in the list.
 */
export function WaitingText({
  uid,
  of,
  pieces,
  seen,
  large = false,
  bare = false,
  end,
  className,
}: {
  uid: string;
  of: WordPart;
  pieces: readonly WordPiece[];
  seen: Seen;
  large?: boolean;
  bare?: boolean;
  end?: ReactNode;
  className?: string;
}) {
  const Tag = bare ? 'div' : 'li';
  const foot = useRef<HTMLSpanElement>(null);
  const voice = typeof of === 'number' ? voiceKey(uid, of) : undefined;
  const read = (key: string) =>
    seen.add(
      readKey(
        key,
        pieces.map((it) => it.mark),
      ),
    );
  useLookedAt(foot, true, () => read(wordKey(uid, of)));
  return (
    <Tag data-look={wordKey(uid, of)} tabIndex={-1} className={cn('relative grid scroll-mt-16 scroll-mb-28', className)}>
      {pieces.map((piece, index) => (
        <WordText key={piece.key} piece={piece} large={large} bare={bare} look={voice} onHeard={voice === undefined ? undefined : () => read(voice)} end={index === 0 && end} />
      ))}
      <span ref={foot} data-slot="text-end" aria-hidden="true" className="absolute inset-x-0 bottom-0 h-px" />
    </Tag>
  );
}
