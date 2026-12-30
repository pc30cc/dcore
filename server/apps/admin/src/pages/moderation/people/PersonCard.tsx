import type { AdminReviewFace, AdminReviewItem, AdminReviewPart, AdminReviewPhoto, AdminReviewProfile, AdminReviewText, AdminReviewVideo } from '@app/shared';
import { Check, CircleX, DoorOpen, Maximize2, Undo2, X } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { CloseLook } from '@/components/moderation/CloseLook';
import { FaceClip, FaceMoves, LockedFaceClip } from '@/components/moderation/FaceClip';
import { PersonLine } from '@/components/moderation/PersonLine';
import { ReviewClip } from '@/components/moderation/ReviewClip';
import { ReviewPhoto } from '@/components/moderation/ReviewPhoto';
import { RefuseButton, WordText } from '@/components/moderation/Words';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { undo } from '@/lib/decisions';
import { formatDateTime, formatNumber, formatPlain, gregorianPanel, listOf, localized, regionName } from '@/lib/format';
import type { ApiError } from '@/lib/http';
import { isSensitive } from '@/lib/moderation';
import { partKey, voiceKey, wordKey } from '@/lib/reviewPeople';
import { useLookedAt, type Seen } from '@/lib/useSeen';
import { cn } from '@/lib/utils';
import { waitingParts, wordPieces, type WordPart } from '@/lib/words';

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

/** A part's press where it stands: what was decided, and its way back while there is one. */
function Decided({ part, label }: { part: CardPart & { key: string }; label: string }) {
  return (
    <div className={cn('flex min-h-11 items-center justify-between gap-2 rounded-xl border bg-card ps-3.5 pe-1 text-[0.8125rem] leading-6 font-semibold', part.pressed?.reason === null ? 'text-success' : 'text-destructive')}>
      <span className="min-w-0 py-1.5">{label}</span>
      {part.undoable && <Back of={part.key} />}
    </div>
  );
}

/** The same over a photo or the clip. */
function DecidedOver({ part, reason }: { part: CardPart & { key: string }; reason: string }) {
  return (
    <div className="absolute inset-0 grid animate-in place-content-center justify-items-center gap-1.5 rounded-xl bg-card/80 p-3 text-center duration-240 ease-enter fade-in-0">
      <CircleX className="size-6 text-destructive" strokeWidth={1.75} aria-hidden="true" />
      <span className="text-[0.8125rem] leading-6 font-semibold text-destructive">{reason}</span>
      {part.undoable && <Back of={part.key} className="bg-card shadow-card" />}
    </div>
  );
}

function Back({ of, className }: { of: string; className?: string }) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      onClick={() => undo(of)}
      className={cn('inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3 text-[0.8125rem] font-bold text-primary transition-colors duration-160 ease-standard hover:bg-primary-soft max-sm:h-10', className)}
    >
      <Undo2 className="size-4 rtl:-scale-x-100" aria-hidden="true" />
      {t('queue.undo')}
    </button>
  );
}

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
  const mosaic = clip === undefined && photos.length > 2;
  const besides = face !== undefined || (!alone && (words !== undefined || door !== undefined || item.photos.length > 0));

  const born = user.birthYear && t('reviewPeople.born', { year: formatPlain(gregorianPanel(locale) ? user.birthYear.gregorian : user.birthYear.persian, locale) });
  const place = user.city ? localized(user.city, locale, '') : user.country && regionName(user.country, locale);
  const flags = (modFlags: readonly string[]) =>
    modFlags.length > 0 && (
      <span className="pointer-events-none absolute start-2.5 top-2.5 flex max-w-[calc(100%-1.25rem)] flex-wrap gap-1.5">
        {modFlags.map((flag) => (
          <Badge key={flag} variant={isSensitive([flag]) ? 'destructive' : 'warning'} dot className="shadow-card">
            {t(`modFlag.${flag}` as MessageKey)}
          </Badge>
        ))}
      </span>
    );

  return (
    <>
      <PersonLine
        user={user}
        age={user.age}
        facts={[born, place, user.gender && t(`gender.${user.gender}` as MessageKey), user.verified && t('user.badge.verified')]}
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
                    {flags(part.modFlags)}
                    {mayDecide && !pressed && <RefuseButton onPress={() => onRefuse({ kind: 'photo', part })} label={t('reviewPeople.refuse', { what: which })} className="absolute end-2.5 bottom-2.5 h-10 bg-card text-foreground shadow-raised hover:bg-card" />}
                    {pressed && <DecidedOver part={it} reason={t('reviewPeople.refused', { reason: t(`reason.photo.${pressed.reason}` as MessageKey) })} />}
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
                  {flags(clip.part.modFlags)}
                </div>
                {clip.pressed ? (
                  <DecidedOver part={clip} reason={t('reviewPeople.refused', { reason: t(`reason.photo.${clip.pressed.reason}` as MessageKey) })} />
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
                  <Decided part={face} label={face.pressed.reason === null ? t('reviewPeople.face.yes') : t('reviewPeople.refused', { reason: t(`reason.face.${face.pressed.reason}` as MessageKey) })} />
                ) : (
                  <>
                    <div className={cn('grid grid-cols-2 gap-2.5', alone && 'mx-auto w-full max-w-2xl')}>
                      <div className="relative grid aspect-[3/4] place-items-center overflow-hidden rounded-xl bg-black text-white/80">
                        {mayVerify ? <FaceClip key={face.part.id} id={face.part.id} name={name} onWatch={onWatch} onGone={(failure) => onFaceGone(face.part, failure)} /> : <LockedFaceClip />}
                      </div>
                      <Compared item={item} photos={photos.filter((it) => it.pressed?.reason === undefined || it.pressed.reason === null).map((it) => it.part)} />
                    </div>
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
            {!alone && door && <Door part={door} name={name} bare={photos.length > 0 && photos.every((it) => it.pressed) && item.photos.length === 0} mayDecide={mayDecide} onRefuse={() => onRefuse({ kind: 'profile', part: door.part })} />}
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

/** The photo beside the clip of a face check (the main one first), the person's others a press away. */
function Compared({ item, photos }: { item: AdminReviewItem; photos: readonly AdminReviewPhoto[] }) {
  const { t, locale } = useI18n();
  const all = [...photos, ...item.photos].sort((a, b) => a.position - b.position);
  const [chosen, setChosen] = useState<string | null>(null);
  const shown = all.find((photo) => photo.id === chosen) ?? all[0];
  if (!shown?.url) return <p className="grid aspect-[3/4] place-items-center rounded-xl bg-stage p-3 text-center text-[0.8125rem] text-muted-foreground">{t('faces.photo.none')}</p>;
  const which = (position: number) => (position === 0 ? t('faces.photo.main') : t('faces.photo.other', { n: formatNumber(position + 1, locale) }));
  return (
    <div className="relative aspect-[3/4] overflow-hidden rounded-xl bg-stage">
      <img src={shown.url} alt={which(shown.position)} className="size-full object-cover" />
      {all.length > 1 && (
        <ul className="absolute inset-x-0 bottom-0 flex justify-center gap-1.5 bg-linear-to-t from-black/60 to-transparent px-2 pt-8 pb-2">
          {all.slice(0, 4).map((photo) => (
            <li key={photo.id}>
              <button
                type="button"
                aria-pressed={photo === shown}
                aria-label={which(photo.position)}
                onClick={() => setChosen(photo.id)}
                className="block size-10 overflow-hidden rounded-lg ring-1 ring-white/50 aria-pressed:ring-2 aria-pressed:ring-white"
              >
                {photo.thumbUrl && <img src={photo.thumbUrl} alt="" className="size-full object-cover" />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Words({ part, uid, seen, mayDecide, onRefuse }: { part: CardPart & { key: string; part: AdminReviewText }; uid: string; seen: Seen; mayDecide: boolean; onRefuse: (from: WordPart) => void }) {
  const { t, locale } = useI18n();
  const { pressed } = part;
  const pieces = wordPieces(part.part, t, locale).filter((piece) => piece.state === 'checking');
  return (
    <section data-part={part.key} tabIndex={-1} aria-label={t('texts.title')} className={cn(BLOCK, 'scroll-mt-16')}>
      <h2 className={HEAD}>{t('reviewPeople.words')}</h2>
      <ul className="grid gap-2.5">
        {waitingParts(pieces).map((of) => {
          // The about and the job are refused together: one card, one button.
          const group = pieces.filter((piece) => piece.part === of);
          return (
            <Read key={of} look={wordKey(uid, of)} onRead={() => seen.add(wordKey(uid, of))} className={cn('grid gap-3 rounded-xl bg-muted ps-4 pe-2 pt-2 pb-3', pressed && 'opacity-60')}>
              {group.map((piece, index) => (
                <WordText
                  key={piece.key}
                  piece={piece}
                  look={typeof of === 'number' ? voiceKey(uid, of) : undefined}
                  onHeard={typeof of === 'number' ? () => seen.add(voiceKey(uid, of)) : undefined}
                  end={
                    index === 0 &&
                    mayDecide &&
                    !pressed && (
                      <RefuseButton
                        onPress={() => onRefuse(of)}
                        label={t('reviewPeople.refuse', {
                          what: listOf(
                            group.map((it) => it.label),
                            locale,
                          ),
                        })}
                      />
                    )
                  }
                />
              ))}
            </Read>
          );
        })}
      </ul>
      {pressed && (
        <Decided
          part={part}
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

/** One text of the card, read once it stood in view. */
function Read({ look, onRead, className, children }: { look: string; onRead: () => void; className?: string; children: ReactNode }) {
  const box = useRef<HTMLLIElement>(null);
  useLookedAt(box, true, onRead);
  return (
    <li ref={box} data-look={look} tabIndex={-1} className={cn('scroll-mt-16 scroll-mb-28', className)}>
      {children}
    </li>
  );
}

/** A new account at the door: «All is well» lets it in, with what was decided about it before. */
function Door({ part, name, bare, mayDecide, onRefuse }: { part: CardPart & { key: string; part: AdminReviewProfile }; name: string; bare: boolean; mayDecide: boolean; onRefuse: () => void }) {
  const { t, locale } = useI18n();
  const { decision } = part.part;
  let foot: ReactNode = null;
  if (part.pressed) foot = <Decided part={part} label={t(part.pressed.reason === 'reject' ? 'profiles.refused' : 'profiles.sentBack')} />;
  else if (mayDecide)
    foot = (
      <Button type="button" variant="outline" onClick={onRefuse} className="h-10 justify-self-start rounded-full px-4">
        {t('reviewPeople.door.no')}
      </Button>
    );
  return (
    <section data-part={part.key} tabIndex={-1} aria-label={t('reviewPeople.door')} className={cn(BLOCK, 'scroll-mt-16')}>
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-[11px] bg-tint-violet-soft text-tint-violet" aria-hidden="true">
          <DoorOpen className="size-[18px] rtl:-scale-x-100" strokeWidth={1.75} />
        </span>
        <div className="grid gap-0.5">
          <h2 className={HEAD}>{t('reviewPeople.door')}</h2>
          <p className={cn('text-[0.8125rem] leading-6', bare && !part.pressed ? 'text-warning' : 'text-muted-foreground')}>{t(bare && !part.pressed ? 'reviewPeople.door.bare' : 'reviewPeople.door.hint', { name })}</p>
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
