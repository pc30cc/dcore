import type { AdminPlan, AdminPurchaseDetail } from '@app/shared';
import { ChevronDown, History } from 'lucide-react';
import { useState } from 'react';
import { LoadError } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { IconChip } from '@/components/ui/icon-chip';
import { useI18n } from '@/i18n/useI18n';
import { formatDate, formatDateTime } from '@/lib/format';
import { formatMoney } from '@/lib/money';
import { purchaseStateTone, storyOf, usePurchaseEvents, type StoryStep } from '@/lib/purchases';
import { cn } from '@/lib/utils';
import { noteOf, stepText } from './purchaseText';

/**
 * What happened with a purchase, newest first: the store's news and what
 * colleagues did, in one line of time. The page brings the newest 50 of the
 * store's; the older ones come when they are asked for.
 */
export function PurchaseStory({ purchase, plans }: { purchase: AdminPurchaseDetail; plans: readonly AdminPlan[] }) {
  const { t } = useI18n();
  const [opened, setOpened] = useState(false);
  const older = usePurchaseEvents(purchase.id, purchase.events.nextCursor, opened);
  const events = [...purchase.events.items, ...(older.data?.pages.flatMap((page) => page.items) ?? [])];
  const more = opened ? older.hasNextPage || older.isPending : purchase.events.nextCursor !== null;
  const steps = storyOf(events, purchase.history, !more);
  return (
    <section aria-label={t('purchase.story.title')} className="overflow-hidden rounded-2xl border bg-card shadow-card">
      <div className="flex min-h-18 items-center gap-3.5 px-4 py-3 sm:px-5">
        <IconChip icon={History} tone="violet" size="lg" />
        <h2 className="text-base leading-7 font-bold">{t('purchase.story.title')}</h2>
      </div>
      {steps.length === 0 ? (
        <EmptyState compact className="border-t" title={t('purchase.story.empty')} />
      ) : (
        <ol className="grid border-t px-4 py-5 sm:px-5">
          {steps.map((step, index) => (
            <Step key={step.id} step={step} last={index === steps.length - 1} purchase={purchase} plans={plans} />
          ))}
        </ol>
      )}
      {older.isError && (
        <div className="border-t p-4">
          <LoadError error={older.error} onRetry={() => void older.refetch()} />
        </div>
      )}
      {more && !older.isError && (
        <div className="flex justify-center border-t px-4 py-3">
          <Button variant="outline" size="sm" disabled={older.isFetching} onClick={() => (opened ? void older.fetchNextPage() : setOpened(true))}>
            <ChevronDown aria-hidden="true" />
            {t('purchase.story.older')}
          </Button>
        </div>
      )}
    </section>
  );
}

const DOT = { green: 'bg-success-dot', amber: 'bg-warning-dot', red: 'bg-destructive-dot', gray: 'bg-muted-foreground/50', accent: 'bg-primary' } as const;

/** A note longer than this shows its first lines until it is opened. */
const NOTE_FOLD = 160;

/** One step: its dot on the line, what happened with its money at the end, and when and by whom under it. */
function Step({ step, last, purchase, plans }: { step: StoryStep; last: boolean; purchase: AdminPurchaseDetail; plans: readonly AdminPlan[] }) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const { event, by } = step;
  const tone = by?.error ? 'red' : event === null ? 'accent' : purchaseStateTone[event.stateTo];
  const note = noteOf(t, step, purchase);
  const long = (note?.length ?? 0) > NOTE_FOLD;
  const back = event?.event === 'revoked';
  // Who told it: a colleague by name, else the way it came to us (from the app is how every purchase comes).
  const who = by !== null ? (by.admin?.displayName ?? t('audit.system')) : event !== null && event.source !== 'app' ? t(`storeEventSource.${event.source}`) : null;
  const until = event !== null && event.expiresAt !== null && (event.event === 'verified' || event.event === 'renewed' || event.event === 'recovered' || event.event === 'grace') ? t('purchases.until', { date: formatDate(event.expiresAt, locale) }) : null;
  return (
    <li className={cn('relative grid min-w-0 ps-7', !last && 'pb-6')}>
      {!last && <span aria-hidden="true" className="absolute start-[5px] top-5 -bottom-1 w-px bg-border" />}
      <span aria-hidden="true" className={cn('absolute start-0 top-[7px] size-[11px] rounded-full ring-[3px] ring-card', DOT[tone])} />
      <div className="flex items-baseline justify-between gap-3">
        <p className="min-w-0 text-[0.9375rem] leading-6 font-semibold text-pretty">{stepText(t, locale, step, purchase, plans)}</p>
        {event?.amount && <span className={cn('shrink-0 text-sm font-semibold whitespace-nowrap', back && 'text-destructive')}>{formatMoney(event.amount.micros, event.amount.currency, locale)}</span>}
      </div>
      <p className="mt-0.5 flex flex-wrap gap-x-3 text-[0.8125rem] leading-6 text-muted-foreground">
        <span>{formatDateTime(step.at, locale)}</span>
        {until && <span>{until}</span>}
        {who && <bdi className={cn(by !== null && 'font-medium text-secondary-foreground')}>{who}</bdi>}
      </p>
      {note !== null && (
        <div className="mt-1.5 grid justify-items-start">
          <p dir="auto" className={cn('w-full rounded-xl bg-muted/70 px-4 py-2.5 text-[0.8125rem] leading-6 break-words whitespace-pre-wrap', long && !open && 'line-clamp-3')}>
            {note}
          </p>
          {long && (
            <Button variant="link" size="sm" className="min-h-10 text-xs" aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? t('purchase.note.less') : t('purchase.note.more')}
            </Button>
          )}
        </div>
      )}
    </li>
  );
}
