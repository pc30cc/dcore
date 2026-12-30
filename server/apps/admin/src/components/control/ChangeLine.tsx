import { controlOf, ownValue, type AdminChange, type AdminChangePart, type ControlId, type ControlValue } from '@app/shared';
import { ArrowRight, ArrowUp, ChevronRight, Undo2 } from 'lucide-react';
import { createElement, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { mayGoBack } from '@/lib/changes';
import { factSeparator } from '@/lib/format';
import { clockText, momentText } from '@/lib/moments';
import { pictureUrl } from '@/lib/pictures';
import { mayOpen } from '@/lib/sections';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { changeIcon, changePage, changeSentence, isClosing, isLong, stoodAt } from './changeWords';
import { controlTitle, valueText } from './words';

/** A line of the history on its page, for a link and a refusal to lead to. */
// eslint-disable-next-line react-refresh/only-export-components
export const changeRowId = (id: string) => `change-${id}`;

/**
 * One publish of the history: what happened in a sentence (under the name
 * somebody gave it), who and when, what each part was and became, and
 * «برگردان» where it can go back and this admin may do so. A part that
 * cannot says why, and one that was changed since leads to where. On a wide
 * page the values and the buttons have columns of their own, the same in
 * every line; on a narrow one the values stand under both the sentence and
 * the button, with room to be read in one go.
 */
export function ChangeLine({
  change,
  nowMs,
  busy,
  found,
  newerOf,
  onBack,
  onLook,
}: {
  change: AdminChange;
  nowMs: number;
  busy: boolean;
  /** The page was led here: the line glows once. */
  found: boolean;
  /** The change that came after this one for a control, when the page has it. */
  newerOf: (id: ControlId) => AdminChange | undefined;
  onBack: (ids: readonly ControlId[]) => void;
  onLook: (change: AdminChange) => void;
}) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const { parts, mended = false } = change;
  const [only] = parts;
  const single = parts.length === 1 ? only : undefined;
  const back = parts.filter((part) => mayGoBack(me, part)).map((part) => part.id);
  const end = (part: AdminChangePart) => <PartEnd part={part} newer={newerOf(part.id)} busy={busy} onBack={() => onBack([part.id])} onLook={onLook} />;
  return (
    <li
      id={changeRowId(change.id)}
      tabIndex={-1}
      data-slot="change"
      className={cn(
        'grid scroll-mt-32 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3.5 gap-y-1 px-4 py-4 outline-none sm:px-5 lg:grid-cols-[auto_minmax(0,1fr)_minmax(0,21rem)_8.75rem] lg:gap-x-5',
        found && 'animate-[row-found_1.6s_var(--ease-standard)]',
      )}
    >
      <Tile change={change} />
      <div className="grid min-w-0 gap-0.5">
        <Said change={change} />
        <p className="text-[0.8125rem] leading-[1.7] text-muted-foreground">
          <By change={change}>{clockText(Date.parse(change.at), locale)}</By>
        </p>
      </div>
      {single && !mended && <PartMiddle part={single} newer={newerOf(single.id)} nowMs={nowMs} className="max-lg:col-span-2 max-lg:col-start-2" />}
      <div className={cn('justify-self-end empty:hidden lg:col-start-4', single ? 'max-lg:col-start-3 max-lg:row-start-1' : '')}>
        {single && !mended && end(single)}
        {!single && back.length > 1 && (
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => onBack(back)}>
            <Undo2 aria-hidden="true" className="rtl:-scale-x-100" />
            {t('changes.back.all')}
          </Button>
        )}
        <PageLink change={change} />
      </div>
      {!single && !mended && parts.length > 0 && (
        <ul className="col-span-full col-start-2 mt-2 grid grid-cols-subgrid">
          {parts.map((part) => (
            <li key={part.id} className="col-span-full grid grid-cols-subgrid items-center gap-y-0.5 border-t py-2.5 last:pb-0">
              <p className="min-w-0 text-sm leading-6 font-medium">{controlTitle(t, part.id)}</p>
              <PartMiddle part={part} newer={newerOf(part.id)} nowMs={nowMs} className="max-lg:col-span-full max-lg:row-start-2" />
              <div className="justify-self-end empty:hidden max-lg:col-start-2 max-lg:row-start-1">{end(part)}</div>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** The short form of a change for a card beside other things: one press takes the whole of it back, or its page is a link away. */
export function ChangeBrief({ change, nowMs, busy, onBack }: { change: AdminChange; nowMs: number; busy: boolean; onBack: (ids: readonly ControlId[]) => void }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const { parts } = change;
  const [only] = parts;
  const short = parts.length === 1 && only && !isLong(only.id) && !change.mended ? only : undefined;
  const whole = parts.length > 0 && parts.every((part) => mayGoBack(me, part));
  return (
    <li data-slot="change" className="flex min-h-17 flex-wrap items-center gap-x-3.5 gap-y-3 px-4 py-3.5 sm:px-5">
      <Tile change={change} />
      <div className="grid min-w-0 flex-1 basis-44 gap-0.5">
        <Said change={change} />
        <p className="flex min-w-0 flex-wrap items-center gap-x-2.5 text-[0.8125rem] leading-[1.7] text-muted-foreground">
          {short && <FromTo part={short} nowMs={nowMs} />}
          <span className="min-w-0">
            <By change={change}>{momentText(t, Date.parse(change.at), nowMs, locale)}</By>
          </span>
        </p>
      </div>
      {whole ? <BackButton name={changeSentence(t, locale, change)} busy={busy} onClick={() => onBack(parts.map((part) => part.id))} /> : <PageLink change={change} />}
    </li>
  );
}

function Tile({ change }: { change: AdminChange }) {
  return (
    <span
      aria-hidden="true"
      className={cn('grid size-9 shrink-0 place-items-center self-start rounded-[11px] [&_svg]:size-[18px]', isClosing(change) ? 'bg-destructive-soft text-destructive' : 'bg-secondary text-secondary-foreground')}
    >
      {createElement(changeIcon(change), { strokeWidth: 1.75 })}
    </span>
  );
}

/** The name it was given, over what happened; without one, what happened. */
function Said({ change }: { change: AdminChange }) {
  const { t, locale } = useI18n();
  const sentence = changeSentence(t, locale, change);
  if (!change.note) return <p className="text-[0.9375rem] leading-6 font-semibold text-pretty">{sentence}</p>;
  return (
    <>
      <p dir="auto" className="line-clamp-2 text-start text-[0.9375rem] leading-6 font-semibold break-words">
        {change.note}
      </p>
      <p className="text-[0.8125rem] leading-[1.7] text-pretty text-secondary-foreground">{sentence}</p>
    </>
  );
}

/** «نگار، ۱۷:۲۰»; nobody stands before what went back by itself. */
function By({ change, children }: { change: AdminChange; children: ReactNode }) {
  const { locale } = useI18n();
  return (
    <>
      {change.admin && (
        <>
          <bdi>{change.admin.displayName}</bdi>
          {factSeparator(locale)}
        </>
      )}
      {children}
    </>
  );
}

function BackButton({ name, busy, onClick }: { name: string; busy: boolean; onClick: () => void }) {
  const { t } = useI18n();
  return (
    <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onClick} aria-label={t('changes.back.for', { name })}>
      <Undo2 aria-hidden="true" className="rtl:-scale-x-100" />
      {t('changes.back')}
    </Button>
  );
}

/** What a part was and became, and why it stays; with nothing beside it to press it takes that room too. */
function PartMiddle({ part, newer, nowMs, className }: { part: AdminChangePart; newer: AdminChange | undefined; nowMs: number; className: string }) {
  return (
    <div className={cn('grid min-w-0 gap-0.5', className, part.back !== 'yes' && !newer && 'lg:col-span-2')}>
      {isLong(part.id) ? <BeforeAfter part={part} /> : <FromTo part={part} nowMs={nowMs} />}
      <Why part={part} newer={newer} nowMs={nowMs} />
    </div>
  );
}

/** What can be done about one part: take it back, or look at what came after it, further up the list. */
function PartEnd({ part, newer, busy, onBack, onLook }: { part: AdminChangePart; newer: AdminChange | undefined; busy: boolean; onBack: () => void; onLook: (change: AdminChange) => void }) {
  const { t } = useI18n();
  const { me } = useSession();
  const name = controlTitle(t, part.id);
  if (part.back === 'yes') return mayGoBack(me, part) && <BackButton name={name} busy={busy} onClick={onBack} />;
  if (part.back !== 'changed' || !newer) return null;
  return (
    <Button type="button" variant="ghost" size="sm" onClick={() => onLook(newer)} aria-label={t('changes.look.for', { name })} className="-me-2 text-primary">
      {t('changes.look')}
      <ArrowUp aria-hidden="true" className="size-3.5" />
    </Button>
  );
}

/** A change that is not of controls is looked at, and changed again, on its own page. */
function PageLink({ change }: { change: AdminChange }) {
  const { t } = useI18n();
  const { me } = useSession();
  const page = changePage(change);
  if (!page || !mayOpen(me, page)) return null;
  return (
    <Button asChild variant="ghost" size="sm" className="-me-2 text-primary">
      <Link to={`/${page.path}`} aria-label={t('changes.look.for', { name: t(page.label) })}>
        {t('changes.look')}
        <ChevronRight aria-hidden="true" className="size-3.5 rtl:-scale-x-100" />
      </Link>
    </Button>
  );
}

/** «باز ← بسته تا فردا ساعت ۹:۰۰». */
function FromTo({ part, nowMs }: { part: AdminChangePart; nowMs: number }) {
  const { t, locale } = useI18n();
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1.5 text-[0.8125rem] leading-[1.7] font-medium text-secondary-foreground">
      <span>{stoodAt(t, locale, part.id, part.before, part.untilBefore, nowMs)}</span>
      <ArrowRight className="size-3 shrink-0 rtl:-scale-x-100" aria-label={t('controls.becomes')} />
      <span>{stoodAt(t, locale, part.id, part.after, part.untilAfter, nowMs)}</span>
    </span>
  );
}

const SIDES = ['before', 'after'] as const;

/** A list, the sentences or a picture as they were and as they became, under each other. */
function BeforeAfter({ part }: { part: AdminChangePart }) {
  const { t } = useI18n();
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[0.8125rem] leading-[1.7]">
      {SIDES.map((side) => (
        <div key={side} className="col-span-2 grid grid-cols-subgrid">
          <dt className="text-muted-foreground">{t(`changes.side.${side}`)}</dt>
          <dd className={cn('min-w-0 text-secondary-foreground', side === 'after' && 'font-medium')}>
            <LongValue id={part.id} stored={part[side]} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function LongValue({ id, stored }: { id: ControlId; stored: ControlValue | null }) {
  const { t, locale } = useI18n();
  const control = controlOf(id);
  const value = stored ?? ownValue(id);
  if (control.kind === 'picture' && value !== null) {
    return <img src={pictureUrl(value as string)} alt={valueText(t, locale, id, value)} loading="lazy" className="my-0.5 w-14 rounded-md object-cover ring-1 ring-border" style={{ aspectRatio: `${control.ratio[0]} / ${control.ratio[1]}` }} />;
  }
  if (control.kind === 'sentences' && value !== null) {
    return (
      <ul className="grid gap-0.5">
        {(value as readonly string[]).map((sentence, i) => (
          <li key={i} dir="auto" className="text-start break-words">
            {sentence}
          </li>
        ))}
      </ul>
    );
  }
  return valueText(t, locale, id, value);
}

/** Why a part has no way back; nothing when it has one, whoever may take it. */
function Why({ part, newer, nowMs }: { part: AdminChangePart; newer: AdminChange | undefined; nowMs: number }) {
  const { t } = useI18n();
  if (part.back === 'yes') return null;
  if (part.back !== 'changed' || !newer) return <p className="text-[0.8125rem] leading-[1.7] text-muted-foreground">{t(`changes.way.${part.back}`)}</p>;
  return (
    <p className="text-[0.8125rem] leading-[1.7] text-muted-foreground">
      <Worded
        text={(t, locale) => {
          const time = momentText(t, Date.parse(newer.at), nowMs, locale);
          return newer.admin === null ? t('changes.way.changed.self', { time }) : t('changes.way.changed.by', { name: newer.admin.displayName, time });
        }}
      />
    </p>
  );
}
