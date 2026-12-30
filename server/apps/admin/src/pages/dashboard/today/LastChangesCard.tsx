import { controlOf, type AdminControl, type ControlId, type ControlValue } from '@app/shared';
import { ArrowRight, History, Undo2 } from 'lucide-react';
import { controlIcons } from '@/components/control/icons';
import { controlTitle, valueText } from '@/components/control/words';
import { LoadError } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { Card, CardHead } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { useI18n } from '@/i18n/useI18n';
import { canGoBack, useLastChanges, type ControlChange } from '@/lib/changes';
import { formatDateTime, formatTime, joinFacts, todayDay } from '@/lib/format';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';

/** As many as the switches beside them. */
const SHOWN = 5;

/**
 * What was changed last in the app, by whom, and a way back: one press puts
 * the value before it into the review, where it is published like any other
 * change. A change that something newer came after has no way back here.
 */
export function LastChangesCard({ items, onBack }: { items: readonly AdminControl[]; onBack: (item: AdminControl, value: ControlValue | null) => void }) {
  const { t } = useI18n();
  const { me } = useSession();
  const changes = useLastChanges(can(me, 'audit.read'), SHOWN);
  const byId = new Map(items.map((item) => [item.id, item]));
  // One way back per control: from its newest change.
  const newest = new Map<ControlId, string>();
  for (const change of changes.data ?? []) if (!newest.has(change.id)) newest.set(change.id, change.key);
  return (
    <Card className="gap-0 overflow-hidden rounded-2xl py-0">
      <CardHead icon={History} tone="violet" title={t('today.changes')} />
      {changes.isPending ? (
        <div aria-hidden="true" className="divide-y">
          {Array.from({ length: SHOWN }, (_, i) => (
            <div key={i} className="flex min-h-17 items-center gap-3.5 px-5">
              <Skeleton className="size-9 rounded-[11px]" />
              <Skeleton className="h-4 w-44" />
            </div>
          ))}
        </div>
      ) : changes.isError ? (
        <LoadError error={changes.error} onRetry={() => void changes.refetch()} />
      ) : changes.data.length === 0 ? (
        <EmptyState icon={History} title={t('today.changes.none')} body={t('today.changes.none.hint')} compact />
      ) : (
        <ul className="divide-y">
          {changes.data.map((change) => {
            const item = byId.get(change.id);
            const back = item !== undefined && item.write !== null && can(me, item.write) && newest.get(change.id) === change.key && canGoBack(change, item.value);
            return <ChangeRow key={change.key} change={change} onBack={back ? () => onBack(item, change.before) : undefined} />;
          })}
        </ul>
      )}
    </Card>
  );
}

function ChangeRow({ change, onBack }: { change: ControlChange; onBack: (() => void) | undefined }) {
  const { t, locale } = useI18n();
  const Icon = controlIcons[change.id];
  const title = controlTitle(t, change.id);
  const today = change.at.length > 0 && todayDay(new Date(change.at)) === todayDay();
  const when = today ? t('today.at', { time: formatTime(change.at, locale) }) : formatDateTime(change.at, locale);
  const { kind } = controlOf(change.id);
  const short = kind === 'switch' || kind === 'number' || kind === 'choice';
  return (
    <li className="flex min-h-17 items-center gap-3.5 px-4 py-3 sm:px-5">
      <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-[11px] bg-secondary text-secondary-foreground [&_svg]:size-[18px]">
        <Icon strokeWidth={1.75} />
      </span>
      <div className="grid min-w-0 flex-1 gap-0.5">
        <p className="truncate text-[0.9375rem] leading-6 font-semibold">{title}</p>
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 text-[0.8125rem] leading-[1.7] text-muted-foreground">
          {short ? (
            <span className="inline-flex items-center gap-1 font-medium text-secondary-foreground">
              {valueText(t, locale, change.id, change.before)}
              <ArrowRight className="size-3 shrink-0 rtl:-scale-x-100" aria-label={t('controls.becomes')} />
              {valueText(t, locale, change.id, change.after)}
            </span>
          ) : (
            <span className="font-medium text-secondary-foreground">{t('controls.changed')}</span>
          )}
          <span className="min-w-0 truncate">{joinFacts([when, ...(change.by ? [change.by] : [])], locale)}</span>
        </p>
      </div>
      {onBack && (
        <Button type="button" variant="outline" size="sm" onClick={onBack} aria-label={t('today.changes.backFor', { name: title })} className="shrink-0">
          <Undo2 aria-hidden="true" className="rtl:-scale-x-100" />
          {t('today.changes.back')}
        </Button>
      )}
    </li>
  );
}
