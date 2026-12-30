import type { AdminControl, ControlId } from '@app/shared';
import { ChevronRight, OctagonPause, SlidersVertical } from 'lucide-react';
import { Link } from 'react-router';
import { ControlRow } from '@/components/control/ControlRow';
import { Card, CardHead } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useI18n } from '@/i18n/useI18n';
import { changeControl, draftedValues, type ControlDraft } from '@/lib/controls';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';

/** The switches one reaches for in a hurry: who comes in, who can call, and what greets people today. */
const AT_HAND: readonly ControlId[] = ['signup.waitlist', 'calls.voice', 'calls.video', 'poem.daily', 'seasons'];

/** The controls used most, right on the first page, and the way to the brakes. A change waits in the capsule like any other. */
export function AtHandCard({ items, draft }: { items: readonly AdminControl[]; draft: ControlDraft }) {
  const { t } = useI18n();
  const { me } = useSession();
  const values = draftedValues(items, draft);
  const shown = AT_HAND.flatMap((id) => items.find((item) => item.id === id) ?? []);
  return (
    <Card className="gap-0 overflow-hidden rounded-2xl py-0">
      <CardHead
        icon={SlidersVertical}
        tone="violet"
        title={t('today.hand')}
        actions={
          <Link to="/control" className="inline-flex items-center gap-1 rounded-md py-1 text-[0.8125rem] font-semibold text-primary underline-offset-4 hover:underline max-lg:-my-1.5 max-lg:min-h-10">
            {t('nav.control.all')}
            <ChevronRight aria-hidden="true" className="size-3.5 rtl:-scale-x-100" />
          </Link>
        }
      />
      <div className="divide-y">
        {items.length === 0
          ? AT_HAND.map((id) => (
              <div key={id} aria-hidden="true" className="flex min-h-17 items-center gap-3.5 px-5">
                <Skeleton className="size-9 rounded-[11px]" />
                <Skeleton className="h-4 w-40" />
                <Skeleton className="ms-auto h-6 w-11 rounded-full" />
              </div>
            ))
          : shown.map((item) => (
              <ControlRow key={item.id} item={item} draft={draft} values={values} locked={item.write === null || !can(me, item.write)} onChange={(value) => changeControl(item, value)} compact />
            ))}
      </div>
      <Link to="/control/brakes" className="flex min-h-14 items-center gap-3.5 border-t px-4 py-3 text-sm font-semibold text-destructive transition-colors duration-160 ease-standard hover:bg-destructive-soft/60 sm:px-5">
        <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-[11px] bg-destructive-soft [&_svg]:size-[18px]">
          <OctagonPause strokeWidth={1.75} />
        </span>
        <span className="min-w-0 flex-1">{t('today.brakes')}</span>
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 rtl:-scale-x-100" />
      </Link>
    </Card>
  );
}
