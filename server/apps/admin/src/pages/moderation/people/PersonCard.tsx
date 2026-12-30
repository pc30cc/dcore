import type { AdminReviewFace, AdminReviewItem, AdminReviewPart, AdminReviewPhoto, AdminReviewProfile, AdminReviewText, AdminReviewVideo } from '@app/shared';
import { Check, DoorOpen, Maximize2, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { CloseLook } from '@/components/moderation/CloseLook';
import { DecidedLine, DecidedOver } from '@/components/moderation/Decided';
import { FaceMoves } from '@/components/moderation/FaceClip';
import { FacePair } from '@/components/moderation/FacePair';
import { ModFlags } from '@/components/moderation/ModFlags';
import { PersonLine } from '@/components/moderation/PersonLine';
import { ReviewClip } from '@/components/moderation/ReviewClip';
import { ReviewPhoto } from '@/components/moderation/ReviewPhoto';
import { WaitingWords } from '@/components/moderation/WaitingWords';
import { RefuseButton } from '@/components/moderation/Words';
import { Button } from '@/components/ui/button';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { formatDateTime, formatNumber, formatPlain, gregorianPanel, listOf, localized } from '@/lib/format';
import type { ApiError } from '@/lib/http';
import { isSensitive } from '@/lib/moderation';
import { partKey, yesOf } from '@/lib/reviewPeople';
import type { Seen } from '@/lib/useSeen';
import { cn } from '@/lib/utils';
import { wordPieces, type WordPart } from '@/lib/words';

/** What was pressed on a part of the card while it is on the screen. */
export interface Pressed {
  /** The reason of a refusal; null: accepted. */
  reason: string | null;
  /** Of the words: which were refused. */
  parts?: readonly WordPart[];
}

export interface CardPart {
  part: AdminReviewPart;
  /** Null while nothing was pressed on it. */
  pressed: Pressed | null;
  /** Its press still waits for its ten seconds. */
  undoable: boolean;
}

/** What of a card somebody refuses. */
export type Refusing = { kind: 'photo'; part: AdminReviewPhoto } | { kind: 'video'; part: AdminReviewVideo } | { kind: 'face'; part: AdminReviewFace } | { kind: 'text'; part: AdminReviewText; from: WordPart | null } | { kind: 'profile'; part: AdminReviewProfile };

/** What takes a part's press back, while something does. */
const backOf = (part: CardPart & { key: string }) => (part.undoable ? part.key : null);

const HEAD = 'text-[0.9375rem] leading-6 font-semibold text-foreground';
const BLOCK = 'grid gap-3 border-t pt-4 first:border-t-0 first:pt-0';

/**
 * One person as they are judged: who they are, then everything of them that
 * waits: the photos and the clip, the face check, the words, the door. Each
 * part has its own «Reject»; what was pressed stays in its place, faded,
 * until the person leaves the screen. `alone`: only the face check is left,
 * and the bar at the foot asks for it.
 */
export function PersonCard({
  item,
  parts,
  alone,
  seen,
  revealed,
  onReveal,
  mayDecide,
  mayVerify,
  onRefuse,
  onFace,
  onWatch,
  watched,
  onFaceGone,
}: {
  item: AdminReviewItem;
  parts: readonly CardPart[];
  alone: boolean;
  seen: Seen;
  revealed: (id: string) => boolean;
  onReveal: (id: string) => void;
  mayDecide: boolean;
  mayVerify: boolean;
  onRefuse: (what: Refusing) => void;
  /** «It is them»: the face check's own yes. */
  onFace: (part: AdminReviewFace) => void;
  onWatch: (id: string | null) => void;
  /** The face check whose clip is on the screen. */
  watched: string | null;
  onFaceGone: (part: AdminReviewFace, failure: ApiError) => void;
}) {
  const { t, locale } = useI18n();
  const { user } = item;
  const uid = user.id;
  const name = user.name ?? t('users.noName');
  const [large, setLarge] = useState<AdminReviewPhoto | null>(null);
  const keyed = parts.map((it) => ({ ...it, key: partKey(uid, it.part) }));
  const pick = <K extends AdminReviewPart['kind']>(kind: K) => keyed.filter((it): it is CardPart & { key: string; part: Extract<AdminReviewPart, { kind: K }> } => it.part.kind === kind);
  const photos = pick('photo');
  const [clip] = pick('video');
  const [face] = pick('face');
  const [words] = pick('text');
  const [door] = pick('profile');
  const shots = photos.length + (clip ? 1 : 0);
  const shows = shots > 0 && !alone;
  // Four stand two by two: beside a large first one they would leave a hole.
  const mosaic = clip === undefined && photos.length > 2 && photos.length !== 4;
  const besides = face !== undefined || (!alone && (words !== undefined || door !== undefined || item.photos.length > 0));

  const born = user.birthYear && t('reviewPeople.born', { year: formatPlain(gregorianPanel(locale) ? user.birthYear.gregorian : user.birthYear.persian, locale) });
  return (
    <>
      <PersonLine
        user={user}
        age={user.age}
        facts={[born, user.city && localized(user.city, locale, ''), user.gender && t(`gender.${user.gender}` as MessageKey), user.verified && t('user.badge.verified')]}
        className="px-4 py-3 sm:px-5"
      />
      <div className={cn('grid grid-cols-[minmax(0,1fr)] gap-5 px-4 pb-5 sm:px-5', shows && besides && 'lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] lg:gap-7')}>
        {shows && (
          <ul aria-label={t('reviewPeople.shots')} className={cn('grid content-start gap-2.5 sm:gap-3', shots > 1 ? 'grid-cols-2' : 'grid-cols-1', mosaic && 'lg:grid-cols-3')}>
            {photos.map((it, index) => {
              const { part, pressed } = it;
              const veiled = isSensitive(part.modFlags) && !revealed(part.id);
              const which = part.position === 0 ? t('faces.photo.main') : t('faces.photo.other', { n: formatNumber(part.position + 1, locale) });
              return (
                <li
                  key={part.id}
                  data-part={it.key}
                  data-look={it.key}
                  tabIndex={-1}
                  className={cn(
                    'scroll-mt-16 scroll-mb-28 rounded-xl',
                    // On a phone the first is as wide as the card, the others go in pairs; wide, the first has the others beside and under it.
                    shots > 1 && (index === 0 || (index === photos.length - 1 && photos.length % 2 === 0)) && 'max-sm:col-span-2',
                    mosaic && index === 0 && 'lg:col-span-2 lg:row-span-2',
                  )}
                >
                  <ReviewPhoto
                    url={part.url}
                    alt={`${name}: ${which}`}
                    veiled={veiled}
                    onReveal={() => onReveal(part.id)}
                    onSeen={() => seen.add(it.key)}
                    className={cn('aspect-[4/5] w-full rounded-xl', shots === 1 && 'mx-auto max-h-[calc(100dvh-19rem)] lg:max-h-[calc(100dvh-21rem)]', mosaic && (index === 1 || index === 2) && 'lg:aspect-auto lg:h-full')}
                    faded={pressed !== null}
                  >
                    {!veiled && part.url && (
                      <button type="button" onClick={() => setLarge(part)} aria-label={t('photos.large', { which })} className="absolute inset-0 rounded-xl">
                        <Maximize2 className="absolute end-2.5 top-2.5 size-7 rounded-full bg-black/35 p-1.5 text-white" aria-hidden="true" />
                      </button>
                    )}
                    <ModFlags flags={part.modFlags} />
                    {mayDecide && !pressed && <RefuseButton onPress={() => onRefuse({ kind: 'photo', part })} label={t('reviewPeople.refuse', { what: which })} className="absolute end-2.5 bottom-2.5 h-10 bg-card text-foreground shadow-raised hover:bg-card" />}
                    {pressed && <DecidedOver back={backOf(it)} label={t('reviewPeople.refused', { reason: t(`reason.photo.${pressed.reason}` as MessageKey) })} />}
                  </ReviewPhoto>
                </li>
              );
            })}
            {clip && (
              <li data-part={clip.key} data-look={clip.key} tabIndex={-1} className={cn('relative scroll-mt-16 scroll-mb-28 rounded-xl', shots > 1 && 'max-sm:col-span-2')}>
                <div className={cn('relative mx-auto aspect-[4/5] w-full overflow-hidden rounded-xl bg-stage', shots === 1 && 'max-h-[calc(100dvh-19rem)] lg:max-h-[calc(100dvh-21rem)]', clip.pressed && 'grayscale')}>
                  {clip.part.url ? (
                    <ReviewClip src={clip.part.url} poster={clip.part.posterUrl} label={t('videos.player', { name })} onWatched={() => seen.add(clip.key)} />
                  ) : (
                    <p className="grid size-full place-items-center p-4 text-center text-sm text-muted-foreground">{t('videos.noFile')}</p>
                  )}
                  <ModFlags flags={clip.part.modFlags} />
                </div>
                {clip.pressed ? (
                  <DecidedOver back={backOf(clip)} label={t('reviewPeople.refused', { reason: t(`reason.photo.${clip.pressed.reason}` as MessageKey) })} />
                ) : (
                  // At the head: the player's own controls are at its foot.
                  mayDecide && <RefuseButton onPress={() => onRefuse({ kind: 'video', part: clip.part })} label={t('reviewPeople.refuse', { what: t('videos.one') })} className="absolute end-2.5 top-2.5 h-10 bg-card text-foreground shadow-raised hover:bg-card" />
                )}
              </li>
            )}
          </ul>
        )}

        {besides && (
          <div className="grid min-w-0 content-start gap-5">
            {face && (
              <section data-part={face.key} tabIndex={-1} aria-label={t('faces.title')} className={cn(BLOCK, 'scroll-mt-16')}>
                <div className="grid gap-1">
                  <h2 className={HEAD}>{t('reviewPeople.face')}</h2>
                  <FaceMoves prompts={face.part.prompts} className="text-[0.8125rem]" />
                </div>
                {face.pressed ? (
                  <DecidedLine back={backOf(face)} refused={face.pressed.reason !== null} label={face.pressed.reason === null ? t('reviewPeople.face.yes') : t('reviewPeople.refused', { reason: t(`reason.face.${face.pressed.reason}` as MessageKey) })} />
                ) : (
                  <>
                    <FacePair
                      id={face.part.id}
                      name={name}
                      photos={[...photos.filter((it) => (it.pressed?.reason ?? null) === null).map((it) => it.part), ...item.photos].sort((a, b) => a.position - b.position)}
                      mayWatch={mayVerify}
                      onWatch={onWatch}
                      onGone={(failure) => onFaceGone(face.part, failure)}
                      whole={alone}
                    />
                    {mayVerify && !alone && (
                      <div className="grid grid-cols-2 gap-2.5">
                        <Button type="button" variant="outline" onClick={() => onRefuse({ kind: 'face', part: face.part })} className="h-11 rounded-xl max-sm:h-11">
                          <X className="text-destructive" strokeWidth={2.25} aria-hidden="true" />
                          {t('reviewPeople.face.no')}
                        </Button>
                        <Button type="button" variant="outline" disabled={watched !== face.part.id} onClick={() => onFace(face.part)} className="h-11 rounded-xl max-sm:h-11">
                          <Check className="text-success" strokeWidth={2.25} aria-hidden="true" />
                          {t('reviewPeople.face.yes')}
                        </Button>
                      </div>
                    )}
                  </>
                )}
              </section>
            )}
            {!alone && words && <Words part={words} uid={uid} seen={seen} mayDecide={mayDecide} onRefuse={(from) => onRefuse({ kind: 'text', part: words.part, from })} />}
            {!alone && door && <Door part={door} bare={photos.length > 0 && photos.every((it) => it.pressed) && item.photos.length === 0} yes={mayDecide ? t(yesOf(parts)) : null} onRefuse={() => onRefuse({ kind: 'profile', part: door.part })} />}
            {!alone && !face && item.photos.length > 0 && (
              <section className={BLOCK}>
                <h2 className="text-[0.8125rem] font-medium text-muted-foreground">{t('reviewPeople.approvedPhotos')}</h2>
                <ul className="flex flex-wrap gap-2">
                  {item.photos.map((photo) => (
                    <li key={photo.id} className="h-20 w-16 overflow-hidden rounded-lg bg-stage">
                      {photo.thumbUrl && <img src={photo.thumbUrl} alt="" loading="lazy" className="size-full object-cover" />}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}
      </div>
      {large?.url && (
        <CloseLook
          url={large.url}
          title={name}
          onClose={() => setLarge(null)}
          onRefuse={
            mayDecide && keyed.some((it) => it.part.id === large.id && !it.pressed)
              ? () => {
                  setLarge(null);
                  onRefuse({ kind: 'photo', part: large });
                }
              : undefined
          }
        />
      )}
    </>
  );
}

function Words({ part, uid, seen, mayDecide, onRefuse }: { part: CardPart & { key: string; part: AdminReviewText }; uid: string; seen: Seen; mayDecide: boolean; onRefuse: (from: WordPart) => void }) {
  const { t, locale } = useI18n();
  const { pressed } = part;
  const pieces = wordPieces(part.part, t, locale).filter((piece) => piece.state === 'checking');
  return (
    <section data-part={part.key} tabIndex={-1} aria-label={t('texts.title')} className={cn(BLOCK, 'scroll-mt-16')}>
      <h2 className={HEAD}>{t('reviewPeople.words')}</h2>
      <WaitingWords uid={uid} pieces={pieces} seen={seen} faded={pressed !== null} onRefuse={mayDecide && !pressed ? onRefuse : undefined} />
      {pressed && (
        <DecidedLine
          back={backOf(part)}
          refused
          label={t('reviewPeople.refused.words', {
            what: listOf(
              pieces.filter((piece) => pressed.parts?.includes(piece.part)).map((piece) => piece.label),
              locale,
            ),
            reason: t(`reason.text.${pressed.reason}` as MessageKey),
          })}
        />
      )}
    </section>
  );
}

/** A new account at the door: what lets it in (`yes`: the button as it is called now; null: this admin has none), with what was decided about it before. */
function Door({ part, bare, yes, onRefuse }: { part: CardPart & { key: string; part: AdminReviewProfile }; bare: boolean; yes: string | null; onRefuse: () => void }) {
  const { t, locale } = useI18n();
  const { decision } = part.part;
  const line = yes === null || part.pressed ? null : bare ? t('reviewPeople.door.bare') : t('reviewPeople.door.hint', { yes });
  let foot: ReactNode = null;
  if (part.pressed) foot = <DecidedLine back={backOf(part)} refused label={t(part.pressed.reason === 'reject' ? 'profiles.refused' : 'profiles.sentBack')} />;
  else if (yes !== null)
    foot = (
      <Button type="button" variant="outline" onClick={onRefuse} className="h-10 justify-self-start rounded-full px-4">
        {t('reviewPeople.door.no')}
      </Button>
    );
  return (
    <section data-part={part.key} tabIndex={-1} aria-label={t('reviewPeople.door')} className={cn(BLOCK, 'scroll-mt-16')}>
      <div className={cn('flex gap-3', line === null ? 'items-center' : 'items-start')}>
        <span className="grid size-9 shrink-0 place-items-center rounded-[11px] bg-tint-violet-soft text-tint-violet" aria-hidden="true">
          <DoorOpen className="size-[18px] rtl:-scale-x-100" strokeWidth={1.75} />
        </span>
        <div className="grid gap-0.5">
          <h2 className={HEAD}>{t('reviewPeople.door')}</h2>
          {line !== null && <p className={cn('text-[0.8125rem] leading-6', bare ? 'text-warning' : 'text-muted-foreground')}>{line}</p>}
        </div>
      </div>
      {decision && (
        <div className="grid gap-1 rounded-xl bg-warning-soft px-4 py-3 text-sm">
          <span className="text-[0.8125rem] font-medium text-warning">{t(decision.kind === 'rejected' ? 'profiles.lastDecision.rejected' : 'profiles.lastDecision.needsChanges', { time: formatDateTime(decision.decidedAt, locale) })}</span>
          <p dir="auto" className="leading-7 whitespace-pre-wrap">
            {decision.reasonText}
          </p>
        </div>
      )}
      {foot}
    </section>
  );
}
