import type { AdminPurchaseDetail, AdminPurchaseEvent, AdminPurchaseHistory } from '@app/shared';
import { ArrowLeft, ArrowRight, ChevronDown, History, ShieldCheck, Store } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { useI18n } from '@/i18n/useI18n';
import { auditActionLabel } from '@/lib/audit';
import { factSeparator, formatDate, formatDateTime } from '@/lib/format';
import { historyActionLabel, purchaseStateTone, usePurchaseEvents } from '@/lib/purchases';
import { formatMoney } from '@/lib/stats';
import { cn } from '@/lib/utils';
import { SectionCard } from '../users/SectionCard';

/**
 * A purchase's store events, newest first (the page's first 50, older ones
 * on demand), and the admins' actions on it with their notes and the
 * store's refusals, each as a timeline: a dot in its state's colour on a
 * hairline.
 */
export function PurchaseTimeline({ purchase }: { purchase: AdminPurchaseDetail }) {
  const { t } = useI18n();
  const [opened, setOpened] = useState(false);
  const older = usePurchaseEvents(purchase.id, purchase.events.nextCursor, opened);
  const events = [...purchase.events.items, ...(older.data?.pages.flatMap((page) => page.items) ?? [])];
  const more = opened ? older.hasNextPage : purchase.events.nextCursor !== null;
  return (
    <SectionCard title={t('purchase.section.timeline')} icon={Store}>
      {events.length === 0 ? (
        <EmptyState compact icon={Store} title={t('purchase.timeline.empty')} className="py-2" />
      ) : (
        <ol className="grid">
          {events.map((event, index) => (
            <EventRow key={event.id} event={event} last={index === events.length - 1} />
          ))}
        </ol>
      )}
      {(more || older.isFetching) && (
        <div className="flex justify-center border-t pt-4">
          <Button variant="outline" size="sm" disabled={older.isFetching} onClick={() => (opened ? void older.fetchNextPage() : setOpened(true))}>
            <ChevronDown aria-hidden="true" />
            {t('purchase.timeline.older')}
          </Button>
        </div>
      )}
    </SectionCard>
  );
}

const DOT = { green: 'bg-success-dot', amber: 'bg-warning-dot', red: 'bg-destructive-dot', gray: 'bg-muted-foreground/50', accent: 'bg-primary' } as const;

/** One step of a timeline: its dot on the line in its tone (decorative), the line down to the next step unless it is the last. */
function Step({ tone, last, children }: { tone: keyof typeof DOT; last: boolean; children: ReactNode }) {
  return (
    <li className={cn('relative grid min-w-0 gap-1.5 ps-7 text-sm', !last && 'pb-5')}>
      {!last && <span aria-hidden="true" className="absolute start-[5px] top-4 -bottom-1 w-px bg-border" />}
      <span aria-hidden="true" className={cn('absolute start-0 top-[5px] size-[11px] rounded-full ring-[3px] ring-card', DOT[tone])} />
      {children}
    </li>
  );
}

function EventRow({ event, last }: { event: AdminPurchaseEvent; last: boolean }) {
  const { t, locale, dir } = useI18n();
  const To = dir === 'rtl' ? ArrowLeft : ArrowRight;
  const refund = event.event === 'revoked';
  return (
    <Step tone={purchaseStateTone[event.stateTo]} last={last}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className={cn('font-semibold', refund && 'text-destructive')}>{t(`storeEvent.${event.event}`)}</span>
        <Badge variant={event.source === 'admin' ? 'default' : 'outline'}>{t(`storeEventSource.${event.source}`)}</Badge>
        <span className="ms-auto text-xs whitespace-nowrap text-muted-foreground tabular-nums">{formatDateTime(event.at, locale)}</span>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          {event.stateFrom && event.stateFrom !== event.stateTo && (
            <>
              <span>{t(`purchaseState.${event.stateFrom}`)}</span>
              <To className="size-3" aria-label={t('purchase.timeline.to')} />
            </>
          )}
          <span className="font-medium text-secondary-foreground">{t(`purchaseState.${event.stateTo}`)}</span>
        </span>
        {event.amount && (
          <span className={cn('font-semibold tabular-nums', refund ? 'text-destructive' : 'text-foreground')}>
            {event.amount.estimated && (
              <abbr title={t('purchase.amount.estimated')} className="me-0.5 font-normal no-underline">
                ≈<span className="sr-only">{t('purchase.amount.estimated')}</span>
              </abbr>
            )}
            <bdi>{formatMoney(event.amount.micros, event.amount.currency, locale)}</bdi>
          </span>
        )}
        {event.expiresAt && <span>{t('purchase.timeline.until', { date: formatDate(event.expiresAt, locale) })}</span>}
        {event.orderId && (
          <span dir="ltr" className="max-w-56 truncate font-mono" title={event.orderId}>
            {event.orderId}
          </span>
        )}
      </div>
    </Step>
  );
}

export function PurchaseHistory({ history }: { history: readonly AdminPurchaseHistory[] }) {
  const { t } = useI18n();
  return (
    <SectionCard title={t('purchase.section.history')} icon={ShieldCheck}>
      {history.length === 0 ? (
        <EmptyState compact icon={History} title={t('purchase.history.empty')} className="py-2" />
      ) : (
        <ol className="grid">
          {history.map((row, index) => (
            <HistoryRow key={row.id} row={row} last={index === history.length - 1} />
          ))}
        </ol>
      )}
    </SectionCard>
  );
}

/** A note longer than this shows its first lines until opened. */
const NOTE_FOLD = 160;

function HistoryRow({ row, last }: { row: AdminPurchaseHistory; last: boolean }) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const long = (row.note?.length ?? 0) > NOTE_FOLD;
  const failed = row.failed === 'refund_prorated' ? 'refund' : row.failed;
  return (
    <Step tone={row.error ? 'red' : 'accent'} last={last}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-semibold">{auditActionLabel(row.action, t)}</span>
        {row.error && (
          <Badge variant="destructive" className="whitespace-normal">
            <span>
              {t(row.error === 'refused' ? 'purchase.history.refused' : 'purchase.history.unavailable')}
              {failed && (
                <span className="font-normal">
                  {factSeparator(locale)}
                  {t(historyActionLabel[failed])}
                </span>
              )}
            </span>
          </Badge>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
        <bdi className="font-medium text-secondary-foreground">{row.admin?.displayName ?? t('audit.system')}</bdi>
        <span className="whitespace-nowrap tabular-nums">{formatDateTime(row.at, locale)}</span>
      </div>
      {row.note && (
        <div className="mt-0.5 grid justify-items-start gap-1">
          <p dir="auto" className={cn('w-full rounded-lg bg-muted px-3 py-2 leading-relaxed break-words whitespace-pre-wrap', long && !open && 'line-clamp-3')}>
            {row.note}
          </p>
          {long && (
            <Button variant="link" size="sm" className="h-auto p-0 text-xs" aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? t('purchase.note.less') : t('purchase.note.more')}
            </Button>
          )}
        </div>
      )}
    </Step>
  );
}
