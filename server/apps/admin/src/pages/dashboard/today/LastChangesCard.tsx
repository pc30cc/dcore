import { ChevronRight, History } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { ChangeBrief } from '@/components/control/ChangeLine';
import { TakeBackDialogs } from '@/components/control/TakeBackDialogs';
import { useTakeBack } from '@/components/control/useTakeBack';
import { LoadError } from '@/components/QueryState';
import { Card, CardHead } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { useI18n } from '@/i18n/useI18n';
import { useLastChanges } from '@/lib/changes';

/** As many as the switches beside them. */
const SHOWN = 5;

/** What was changed last in the app, by whom, and a way back; the whole history is a page of the control centre. */
export function LastChangesCard() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const changes = useLastChanges(SHOWN);
  const takeBack = useTakeBack();
  return (
    <Card className="gap-0 overflow-hidden rounded-2xl py-0">
      <CardHead
        icon={History}
        tone="violet"
        title={t('today.changes')}
        actions={
          <Link to="/control/changes" className="inline-flex items-center gap-1 rounded-md py-1 text-[0.8125rem] font-semibold text-primary underline-offset-4 hover:underline max-lg:-my-1.5 max-lg:min-h-10">
            {t('changes.all')}
            <ChevronRight aria-hidden="true" className="size-3.5 rtl:-scale-x-100" />
          </Link>
        }
      />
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
        <EmptyState icon={History} title={t('changes.none')} body={t('changes.none.hint')} compact />
      ) : (
        <ul className="divide-y">
          {changes.data.map((change) => (
            <ChangeBrief key={change.id} change={change} nowMs={changes.dataUpdatedAt} busy={takeBack.busy} onBack={(ids) => takeBack.back(change, ids)} />
          ))}
        </ul>
      )}
      <TakeBackDialogs takeBack={takeBack} onLook={() => void navigate('/control/changes')} />
    </Card>
  );
}
