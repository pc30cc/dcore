import { ChevronRight, CircleCheckBig } from 'lucide-react';
import { Link } from 'react-router';
import { useI18n } from '@/i18n/useI18n';
import { formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { Task } from './tasks';

/** Up to so many kinds of work keep their rows' own height, and the card says that the rest is done. */
const FEW = 3;

/**
 * The work of today: each kind that waits with how much of it there is,
 * leading to the page that deals with it. With nothing left it says so,
 * which is the best this card can say.
 */
export function WaitingCard({
  tasks,
  kinds,
  counted,
  className,
}: {
  tasks: readonly Task[];
  /** How many pages of work this admin has. */
  kinds: number;
  /** The server has counted what waits. */
  counted: boolean;
  className?: string;
}) {
  const { t, locale } = useI18n();
  const box = cn('min-w-0 overflow-hidden rounded-2xl border bg-card shadow-card', className);

  if (tasks.length === 0) {
    return (
      <section aria-label={t('today.waiting')} className={cn(box, 'grid place-content-center justify-items-center gap-2.5 px-6 py-9 text-center')}>
        <span aria-hidden="true" className="grid size-14 place-items-center rounded-full bg-success-soft text-success animate-in zoom-in-75 duration-320 ease-enter">
          <CircleCheckBig className="size-7" strokeWidth={1.75} />
        </span>
        <h2 className="text-base font-bold">{counted ? t('today.clear') : t('dashboard.waiting')}</h2>
        <p className="max-w-72 text-[0.8125rem] leading-6 text-muted-foreground">{t('today.clear.hint')}</p>
      </section>
    );
  }
  const few = kinds > 1 && tasks.length <= FEW;
  return (
    <section aria-label={t('today.waiting')} className={cn(box, 'flex flex-col')}>
      <ul className={cn('grid divide-y', few ? 'border-b' : 'flex-1 auto-rows-fr')}>
        {tasks.map(({ key, icon: Icon, path, name, hint, waits, urgent }) => (
          <li key={key}>
            <Link to={`/${path}`} className="flex h-full min-h-16 items-center gap-3.5 px-4 py-2.5 transition-colors duration-160 ease-standard hover:bg-accent sm:px-5">
              <span aria-hidden="true" className={cn('grid size-9 shrink-0 place-items-center rounded-[11px] [&_svg]:size-[18px]', urgent ? 'bg-destructive-soft text-destructive' : 'bg-secondary text-secondary-foreground')}>
                <Icon strokeWidth={1.75} />
              </span>
              <span className="grid min-w-0 flex-1">
                <span className="truncate text-[0.9375rem] leading-6 font-semibold">{name}</span>
                <span className="truncate text-[0.8125rem] leading-[1.6] text-muted-foreground">{hint}</span>
              </span>
              <span className={cn('text-xl leading-none font-bold', urgent && 'text-destructive')}>
                {formatNumber(waits.count, locale)}
                {waits.more && '+'}
              </span>
              <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground rtl:-scale-x-100" />
            </Link>
          </li>
        ))}
      </ul>
      {few && (
        <p className="flex flex-1 items-center justify-center gap-2 px-4 py-3.5 text-[0.8125rem] leading-6 text-muted-foreground">
          <CircleCheckBig aria-hidden="true" className="size-4 text-success" strokeWidth={1.9} />
          {t('today.clear.rest')}
        </p>
      )}
    </section>
  );
}
