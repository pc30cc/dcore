import { controlOf, controlProblem, shownParts, type AdminControl, type ControlId, type ControlValue, type ControlValues, type LinksValue, type OrderValue } from '@app/shared';
import { ArrowRight, Hourglass, Lock, RotateCcw } from 'lucide-react';
import { lazy, Suspense, useId } from 'react';
import { PictureField } from '@/components/form/PictureField';
import { Segmented } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/i18n/useI18n';
import { useNow } from '@/lib/clock';
import { drafted, isOwn, switchedOffAbove, type ControlDraft } from '@/lib/controls';
import { formatDateTime } from '@/lib/format';
import { momentText } from '@/lib/moments';
import { cn } from '@/lib/utils';
import { controlIcons } from './icons';
import { LinksPart } from './LinksPart';
import { NumberPart } from './NumberPart';
import { problemWords } from './problems';
import { rowId } from './row';
import { SentencesPart } from './SentencesPart';
import { controlHint, controlTitle, partName, valueText, type NumberControlId } from './words';

/** The drag and drop comes with the first list that needs it. */
const OrderList = lazy(() => import('./OrderList').then((m) => ({ default: m.OrderList })));

/**
 * One control of the app: its picture, its name and what it does, and the
 * hand that fits its kind, all from its entry in the registry. A change not
 * published yet has the accent at its start and says from what to what; one
 * that differs from the app's own has a way back to it.
 */
export function ControlRow({
  item,
  draft,
  values,
  locked,
  onChange,
  onLook,
  found = false,
  compact = false,
}: {
  item: AdminControl;
  draft: ControlDraft;
  values: ControlValues;
  /** The admin may look, not change. */
  locked: boolean;
  onChange: (value: ControlValue | null) => void;
  /** The control, or one part of it, is being looked at: the phone beside the page shows it. */
  onLook?: ((part?: string) => void) | undefined;
  /** The page was led here (from the phone, a search, the review): the row glows once. */
  found?: boolean;
  /** Only the control and its hand: a short list outside the control centre. */
  compact?: boolean;
}) {
  const { t, locale } = useI18n();
  const baseId = useId();
  const { id } = item;
  const control = controlOf(id);
  const value = drafted(item, draft);
  const changed = draft.has(id);
  const above = switchedOffAbove(id, values);
  const problem = value === null ? null : controlProblem(id, value);
  const nowMs = useNow(false);
  const Icon = controlIcons[id];
  const titleId = `${baseId}-title`;
  const handId = `${baseId}-hand`;
  const title = controlTitle(t, id);

  /** What the phone marks when the row is touched: an order is its parts, so the first of them that shows, until one is touched itself. */
  const first = control.kind === 'order' ? shownParts(value as OrderValue)[0] : undefined;

  /** A few hands stand beside the words, the larger ones under them. */
  const beside = control.kind === 'switch' || control.kind === 'number' || control.kind === 'choice';
  const hand = () => {
    if (locked) {
      return (
        <span className="inline-flex items-center gap-2 text-sm font-medium text-secondary-foreground">
          {valueText(t, locale, id, value)}
          <Lock className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        </span>
      );
    }
    switch (control.kind) {
      case 'switch':
        return <Switch id={handId} checked={value === true} onCheckedChange={onChange} />;
      case 'number':
        return <NumberPart id={id as NumberControlId} control={control} value={value as number} onChange={onChange} disabled={false} labelledBy={titleId} />;
      case 'choice':
        return (
          <Segmented label={title} value={value as string} options={control.options} text={(option) => partName(t, id, option)} onChange={onChange} className="max-sm:w-full max-sm:[&>button]:min-h-10 max-sm:[&>button]:px-1.5" />
        );
      case 'order':
        return (
          <Suspense fallback={<OrderSkeleton parts={control.parts.length} />}>
            <OrderList id={id} control={control} value={value as OrderValue} offAbove={partsOffAbove(control.partsUnder, values)} onChange={onChange} onLook={(part) => onLook?.(part)} disabled={false} />
          </Suspense>
        );
      case 'picture':
        return <PictureField id={handId} value={value as string | null} onChange={onChange} ratio={`${control.ratio[0]} / ${control.ratio[1]}`} />;
      case 'sentences':
        return <SentencesPart title={title} control={control} value={value as string[] | null} problem={problem} onChange={onChange} disabled={false} />;
      case 'links':
        return <LinksPart id={id} control={control} value={value as LinksValue | null} problem={problem} onChange={onChange} />;
    }
  };

  return (
    <div
      id={rowId(id)}
      data-slot="control-row"
      data-changed={changed ? '' : undefined}
      onFocusCapture={() => onLook?.(first)}
      onPointerDownCapture={() => onLook?.(first)}
      className={cn('relative flex scroll-mt-32 flex-wrap items-center gap-x-3.5 gap-y-3 px-4 py-3.5 sm:min-h-17 sm:px-5', above !== null && 'opacity-60', found && 'animate-[row-found_1.6s_var(--ease-standard)]')}
    >
      {changed && <span aria-hidden="true" className="absolute inset-y-3.5 start-0 w-[3px] rounded-e-full bg-primary animate-in fade-in-0" />}
      <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center self-start rounded-[11px] bg-secondary text-secondary-foreground [&_svg]:size-[18px]">
        <Icon strokeWidth={1.75} />
      </span>
      <div className="grid min-w-0 flex-1 basis-44 gap-0.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {control.kind === 'switch' && !locked ? (
            <label id={titleId} htmlFor={handId} className="text-[0.9375rem] leading-6 font-semibold">
              {title}
            </label>
          ) : (
            <h3 id={titleId} className="text-[0.9375rem] leading-6 font-semibold">
              {title}
            </h3>
          )}
          {changed && <FromTo item={item} value={value} />}
        </div>
        <p className="text-[0.8125rem] leading-[1.7] text-muted-foreground">{controlHint(t, id)}</p>
        {above !== null && <p className="text-[0.8125rem] leading-[1.7] font-medium text-secondary-foreground">{t('controls.offAbove', { name: controlTitle(t, above) })}</p>}
        {control.kind === 'order' && !locked && <OrderFacts id={id} value={value as OrderValue} />}
        {problem !== null && !locked && (
          <p role="status" className="text-[0.8125rem] leading-[1.7] font-medium text-destructive">
            {problemWords(t, locale, id, problem)}
          </p>
        )}
        {!changed && item.until && (
          <p className="inline-flex items-center gap-1.5 text-[0.8125rem] leading-[1.7] font-medium text-warning">
            <Hourglass className="size-3.5 shrink-0" aria-hidden="true" />
            {t('controls.until', { time: momentText(t, Date.parse(item.until), nowMs, locale) })}
          </p>
        )}
        {!compact && !changed && item.changed && item.updatedAt !== null && item.updatedBy !== null && (
          <p className="text-xs leading-[1.7] text-muted-foreground">{t('controls.saved', { time: formatDateTime(item.updatedAt, locale), name: item.updatedBy.displayName })}</p>
        )}
        {!compact && !isOwn(id, value) && !locked && (
          <button type="button" onClick={() => onChange(null)} className="-my-1 inline-flex w-fit items-center gap-1.5 py-1 text-[0.8125rem] font-medium text-primary underline-offset-4 hover:underline max-sm:py-2">
            <RotateCcw className="size-3.5" aria-hidden="true" />
            {t('controls.own')}
          </button>
        )}
      </div>
      <div className={cn(!beside && 'basis-full', !beside && control.kind !== 'order' && 'sm:ps-[50px]', (control.kind === 'number' || control.kind === 'choice') && 'max-sm:basis-full')}>{hand()}</div>
    </div>
  );
}

function partsOffAbove(partsUnder: Readonly<Record<string, string>> | undefined, values: ControlValues): Partial<Record<string, ControlId>> {
  return Object.fromEntries(Object.entries(partsUnder ?? {}).filter(([, above]) => values[above as ControlId] === false)) as Partial<Record<string, ControlId>>;
}

/** «۱۴ روز ← ۲۰ روز»: what the phones follow, and what they shall. */
function FromTo({ item, value }: { item: AdminControl; value: ControlValue | null }) {
  const { t, locale } = useI18n();
  const { kind } = controlOf(item.id);
  return (
    <span className="inline-flex min-h-5.5 items-center gap-1 rounded-full bg-primary-soft px-2 text-xs font-semibold text-primary animate-in fade-in-0 zoom-in-95">
      {kind === 'switch' || kind === 'number' || kind === 'choice' ? (
        <>
          {valueText(t, locale, item.id, item.value)}
          <ArrowRight className="size-3 shrink-0 rtl:-scale-x-100" aria-label={t('controls.becomes')} />
          {valueText(t, locale, item.id, value)}
        </>
      ) : (
        t('controls.changed')
      )}
    </span>
  );
}

/** How many of a place's parts are shown, and why the last ones cannot be taken out. */
function OrderFacts({ id, value }: { id: ControlId; value: OrderValue }) {
  const { t, locale } = useI18n();
  const control = controlOf(id);
  if (control.kind !== 'order') return null;
  const shown = shownParts(value);
  const next = shown.filter((part) => control.keep?.includes(part) !== true).map((part) => controlProblem(id, { order: value.order, off: [...value.off, part] })).find((it) => it !== null);
  return (
    <p className="text-[0.8125rem] leading-[1.7] text-muted-foreground">
      {t('controls.order.count', { n: shown.length, total: control.parts.length })}
      {next !== undefined && ` ${problemWords(t, locale, id, next)}`}
    </p>
  );
}

function OrderSkeleton({ parts }: { parts: number }) {
  return (
    <div className="grid w-full gap-1.5" aria-busy="true">
      {Array.from({ length: parts }, (_, i) => (
        <Skeleton key={i} className="h-12 rounded-lg max-sm:h-14" />
      ))}
    </div>
  );
}

