import { textRejectReason, type TextRejectReason } from '@app/shared';
import { useMemo, useRef, useState } from 'react';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { lookAt, unseenText, unseenWords, type Words } from '@/lib/reviewPeople';
import type { Seen } from '@/lib/useSeen';
import { waitingParts, wordPieces, type WordPart } from '@/lib/words';
import { LookNote } from './LookNote';
import { ReasonSheet } from './ReasonSheet';
import { WaitingText } from './WaitingWords';

/**
 * Which of somebody's waiting texts are refused, and why. The one it was
 * opened from is ticked (all of them from the bar); those left without a
 * tick are accepted with the same press, which the sheet says. One of them
 * that nobody has read stands there in full: no reason can be pressed until
 * it was read (a recorded answer: heard), or is refused too.
 */
export function RefuseWords({
  uid,
  name,
  words,
  seen,
  from,
  onRefuse,
  onClose,
}: {
  uid: string;
  name: string;
  words: Words;
  seen: Seen;
  from: WordPart | null;
  onRefuse: (parts: WordPart[], reason: TextRejectReason) => void;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const rows = useRef<HTMLFieldSetElement>(null);
  const pieces = useMemo(() => wordPieces(words, t, locale), [words, t, locale]);
  const parts = useMemo(() => waitingParts(pieces), [pieces]);
  const [chosen, setChosen] = useState<readonly WordPart[]>(() => (from === null ? parts : [from]));
  // As the sheet rose: a text does not go from under the eyes once it was read.
  const [unread] = useState(() => parts.filter((part) => unseenWords(uid, words, seen.has, (it) => it === part).first !== null));
  const accepted = parts.filter((part) => !chosen.includes(part));
  const left = unseenWords(uid, words, seen.has, (part) => accepted.includes(part));
  const { first } = left;
  const reasons = useMemo(() => textRejectReason.names.map((value) => ({ value, label: t(`reason.text.${value}` as MessageKey) })), [t]);
  const waiting = (part: WordPart) => pieces.filter((piece) => piece.part === part && piece.state === 'checking');
  return (
    <ReasonSheet
      title={t('texts.reject.title', { name })}
      reasons={reasons}
      ready={chosen.length > 0 && first === null}
      onChoose={(reason) => onRefuse([...chosen], reason as TextRejectReason)}
      onClose={onClose}
      description={parts.length > 1 ? t('texts.reject.rest') : undefined}
    >
      {parts.length > 1 && (
        <fieldset ref={rows} className="min-w-0">
          <legend className="sr-only">{t('texts.parts')}</legend>
          <ul className="grid gap-1">
            {parts.map((part) => (
              <li key={part} className="rounded-lg bg-muted">
                <label className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 text-sm">
                  <input
                    type="checkbox"
                    checked={chosen.includes(part)}
                    onChange={(event) => setChosen(event.target.checked ? [...chosen, part] : chosen.filter((it) => it !== part))}
                    className="size-[18px] shrink-0 accent-destructive"
                  />
                  <span dir="auto" className="min-w-0 truncate">
                    {waiting(part)
                      .map((piece) => piece.label)
                      .join(t('texts.and'))}
                  </span>
                </label>
                {unread.includes(part) && accepted.includes(part) && (
                  <WaitingText as="div" bare uid={uid} of={part} pieces={waiting(part)} seen={seen} className="gap-2 ps-[2.625rem] pe-3 pb-3 animate-in duration-240 ease-enter fade-in-0" />
                )}
              </li>
            ))}
          </ul>
          {accepted.some((part) => unread.includes(part)) && (
            <div className="mt-2 -mb-2 flex min-h-10 items-center text-[0.8125rem] font-medium">
              <LookNote seen={first === null} onPress={() => first !== null && lookAt(rows.current, first)}>
                {first === null ? t('reviewPeople.seen') : unseenText(left, t, locale)}
              </LookNote>
            </div>
          )}
        </fieldset>
      )}
    </ReasonSheet>
  );
}
