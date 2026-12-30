import type { AdminBrake } from '@app/shared';
import { brakeAbout } from '@/components/control/brakes';
import { Countdown } from '@/components/control/Countdown';
import { controlIcons } from '@/components/control/icons';
import { rowId } from '@/components/control/row';
import { controlTitle } from '@/components/control/words';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import type { ClosedNow } from '@/lib/brakes';
import { momentText } from '@/lib/moments';
import { cn } from '@/lib/utils';

/**
 * One brake: what it is and what people see while it is closed. Open, it
 * is a quiet row with one button. Closed, it is red where it stands: since
 * when and by whom, a clock that runs down to the moment it opens by
 * itself, and the two things one can do about it.
 */
export function BrakeRow({
  brake,
  shut,
  nowMs,
  may,
  busy,
  found,
  note,
  onClose,
  onOpen,
}: {
  brake: AdminBrake;
  /** It is closed at this moment. */
  shut: ClosedNow | undefined;
  nowMs: number;
  /** This admin may close and open. */
  may: boolean;
  busy: boolean;
  /** The page was led here: the row glows once. */
  found: boolean;
  /** One more line under what it does. */
  note?: string | undefined;
  /** Close it, keep it closed for longer, or give it an end: how long is asked first. */
  onClose: () => void;
  onOpen: () => void;
}) {
  const { t, locale } = useI18n();
  const { id, since, closedBy } = brake;
  const Icon = controlIcons[id];
  const name = controlTitle(t, id);
  return (
    <li
      id={rowId(id)}
      data-slot="brake-row"
      data-closed={shut ? '' : undefined}
      className={cn(
        'relative flex scroll-mt-32 flex-wrap items-center gap-x-3.5 gap-y-3.5 px-4 py-4 transition-colors duration-240 ease-standard sm:px-5',
        shut && 'bg-destructive-soft/60',
        found && !shut && 'animate-[row-found_1.6s_var(--ease-standard)]',
      )}
    >
      {shut && <span aria-hidden="true" className="absolute inset-y-4 start-0 w-1 animate-in rounded-e-full bg-destructive-dot fade-in-0" />}
      <span
        aria-hidden="true"
        className={cn('grid size-9 shrink-0 place-items-center self-start rounded-[11px] transition-colors duration-240 ease-standard [&_svg]:size-[18px]', shut ? 'bg-destructive text-white dark:bg-destructive-dot dark:text-background' : 'bg-secondary text-secondary-foreground')}
      >
        <Icon strokeWidth={1.75} />
      </span>
      <div className="grid min-w-0 flex-1 basis-44 gap-0.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h3 className="text-[0.9375rem] leading-6 font-semibold">{name}</h3>
          {shut && (
            <Badge variant="destructive" dot className="animate-in fade-in-0 zoom-in-95">
              {t('brakes.closed')}
            </Badge>
          )}
        </div>
        <p className={cn('text-[0.8125rem] leading-[1.7] text-pretty', shut ? 'text-secondary-foreground' : 'text-muted-foreground')}>{brakeAbout(t, id)}</p>
        {note && <p className="line-clamp-3 text-[0.8125rem] leading-[1.7] font-medium text-secondary-foreground">{note}</p>}
        {shut && since !== null && (
          <p className="text-[0.8125rem] leading-[1.7] text-secondary-foreground">
            <Worded
              text={(t, locale) => {
                const time = momentText(t, Date.parse(since), nowMs, locale);
                return closedBy === null ? t('brakes.since', { time }) : t('brakes.since.by', { time, name: closedBy.displayName });
              }}
            />
          </p>
        )}
      </div>
      {!shut && may && (
        <Button type="button" variant="outline" disabled={busy} onClick={onClose} aria-label={t('brakes.close.for', { name })} className="min-w-16">
          {t('brakes.close')}
        </Button>
      )}
      {shut && (
        <div className="flex basis-full flex-wrap items-center gap-x-5 gap-y-3 sm:ps-[50px]">
          {shut.leftMs === null || shut.untilMs === null ? (
            <p className="min-w-0 flex-1 basis-52 text-sm leading-6 font-semibold text-destructive">{t(may ? 'brakes.until.open' : 'brakes.until.open.other')}</p>
          ) : (
            <div className="grid min-w-0 flex-1 basis-52 gap-1">
              <p aria-hidden="true" className="flex items-baseline gap-2 text-destructive">
                <Countdown leftMs={shut.leftMs} className="text-[1.75rem] leading-none font-bold tracking-tight" />
                <span className="text-[0.8125rem] font-medium">{t('brakes.left')}</span>
              </p>
              <p className="text-[0.8125rem] leading-[1.7] text-secondary-foreground">{t('brakes.until', { time: momentText(t, shut.untilMs, nowMs, locale) })}</p>
            </div>
          )}
          {may && (
            <div className="flex gap-2 max-sm:w-full max-sm:[&>button]:flex-1">
              {/* One without an end cannot stay closed for longer: it can be given one. */}
              <Button type="button" variant="outline" disabled={busy} onClick={onClose} aria-label={t(shut.untilMs === null ? 'brakes.ends.for' : 'brakes.longer.for', { name })}>
                {t(shut.untilMs === null ? 'brakes.ends' : 'brakes.longer')}
              </Button>
              <Button type="button" disabled={busy} onClick={onOpen} aria-label={t('brakes.open.for', { name })} className="min-w-20">
                {t('brakes.open')}
              </Button>
            </div>
          )}
        </div>
      )}
    </li>
  );
}
