import type { AdminReasons, AdminReviewDecision, AdminReviewPerson } from '@app/shared';
import type { ReactNode } from 'react';
import { ReasonSheet } from '@/components/moderation/ReasonSheet';
import { RefuseWords } from '@/components/moderation/RefuseWords';
import { SendBack, type SendBackDecision } from '@/components/moderation/SendBack';
import type { MessageKey } from '@/i18n/messages';
import type { Wording } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { formatNumber } from '@/lib/format';
import { faceReasons, photoReasons, videoReasons } from '@/lib/moderation';
import type { Seen } from '@/lib/useSeen';
import { refusedPieces } from '@/lib/words';
import type { Pressed, Refusing } from './PersonCard';

/** What a refusal sends, how its part reads on the card, and what the strip of the ten seconds says. */
export interface Refusal {
  decision: AdminReviewDecision;
  pressed: Pressed;
  text: Wording;
}

/** What can be said to somebody at the door besides «come in». */
const DOOR: readonly SendBackDecision[] = ['needs-changes', 'reject'];

/** Photo and clip reasons are one list of words; a face check has its own. */
const reasonKey = (kind: 'photo' | 'face', reason: string) => `reason.${kind}.${reason}` as MessageKey;

/** Over the card: what is refused, and why. Each part asks in its queue's own way. */
export function RefuseSheet({ user, what, seen, rules, onRefuse, onClose }: { user: AdminReviewPerson; what: Refusing; seen: Seen; rules: AdminReasons['photoRules'] | undefined; onRefuse: (refusal: Refusal) => void; onClose: () => void }) {
  const { t, locale } = useI18n();
  const nameOf = (words: typeof t) => user.name ?? words('users.noName');
  const name = nameOf(t);

  if (what.kind === 'text') {
    return (
      <RefuseWords
        uid={user.id}
        name={name}
        words={what.part}
        seen={seen}
        from={what.from}
        onClose={onClose}
        onRefuse={(parts, reason) =>
          onRefuse({
            decision: { kind: 'text', id: what.part.id, decision: 'reject', reason, pieces: refusedPieces(parts) },
            pressed: { reason, parts },
            text: (t) => t('queue.did.text.reject', { name: nameOf(t), reason: t(`reason.text.${reason}` as MessageKey) }),
          })
        }
      />
    );
  }
  if (what.kind === 'profile') {
    return (
      <SendBack
        name={name}
        lang={user.locale}
        decisions={DOOR}
        onClose={onClose}
        onSend={(decision, reasonText) =>
          onRefuse({
            decision: { kind: 'profile', id: what.part.id, decision: decision === 'reject' ? 'reject' : 'needs_changes', reasonText },
            pressed: { reason: decision },
            text: (t) => t(decision === 'reject' ? 'queue.did.profile.reject' : 'queue.did.profile.needsChanges', { name: nameOf(t) }),
          })
        }
      />
    );
  }

  const picture = what.kind === 'photo' ? (what.part.thumbUrl ?? what.part.url) : what.kind === 'video' ? what.part.posterUrl : undefined;
  const which = what.kind === 'photo' ? (what.part.position === 0 ? t('faces.photo.main') : t('faces.photo.other', { n: formatNumber(what.part.position + 1, locale) })) : t(what.kind === 'video' ? 'videos.one' : 'faces.title');
  const reasons = what.kind === 'photo' ? photoReasons(rules) : what.kind === 'video' ? videoReasons(rules) : faceReasons;
  const words = what.kind === 'face' ? 'face' : 'photo';
  return (
    <ReasonSheet
      title={t(what.kind === 'photo' ? 'photos.reject.title' : what.kind === 'video' ? 'videos.reject.title' : 'faces.reject.title', { name })}
      description={what.kind === 'face' ? t('faces.reject.body') : undefined}
      reasons={reasons.map((value) => ({ value, label: t(reasonKey(words, value)) }))}
      onClose={onClose}
      onChoose={(reason) =>
        onRefuse({
          decision: { kind: what.kind, id: what.part.id, decision: 'reject', reason } as AdminReviewDecision,
          pressed: { reason },
          text: (t) => t(`queue.did.${what.kind}.reject`, { name: nameOf(t), reason: t(reasonKey(words, reason)) }),
        })
      }
    >
      {picture && <Refused picture={picture}>{which}</Refused>}
    </ReasonSheet>
  );
}

/** The picture in question, small: the sheet covers it on a phone. */
function Refused({ picture, children }: { picture: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 rounded-xl bg-muted p-2 pe-4 text-sm font-medium">
      <img src={picture} alt="" className="h-16 w-[3.25rem] rounded-lg bg-stage object-contain" />
      {children}
    </div>
  );
}
