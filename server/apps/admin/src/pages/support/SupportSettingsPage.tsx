import type { AdminSupportReply } from '@app/shared';
import { MessageSquareText, Plus } from 'lucide-react';
import { useState } from 'react';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { useI18n } from '@/i18n/useI18n';
import { can } from '@/lib/session';
import { lastPlace, useSupportReplies } from '@/lib/support';
import { useSession } from '@/lib/useSession';
import { ReadyAnswersList } from './ReadyAnswersList';
import { ReplyDialog } from './ReplyDialog';
import { TagsCard } from './TagsCard';
import { TimesCard } from './TimesCard';

/**
 * `/support/settings`: the ready answers in the order they are offered in,
 * beside them how soon the team answers and when a talk closes by itself,
 * and the team's tags. Everyone with `support.read` sees them;
 * `support.manage` changes them.
 */
export function SupportSettingsPage() {
  const { t } = useI18n();
  const { me } = useSession();
  const manager = can(me, 'support.manage');
  const replies = useSupportReplies();
  const items = replies.data?.items ?? [];
  const [open, setOpen] = useState<AdminSupportReply | 'new' | null>(null);
  const add = (
    <Button gradient onClick={() => setOpen('new')}>
      <Plus aria-hidden="true" />
      {t('supportReplies.add')}
    </Button>
  );
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader title={t('nav.support.settings')} />
      <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_23rem] lg:items-start">
        <section aria-labelledby="ready-answers" className="min-w-0 overflow-hidden rounded-2xl border bg-card text-card-foreground shadow-card">
          <div className="flex min-h-16 items-center gap-3 border-b px-4 py-3 sm:px-5">
            <div className="grid min-w-0 flex-1">
              <h2 id="ready-answers" className="text-card-title font-bold">
                {t('supportReplies.title')}
              </h2>
              <p className="text-[0.8125rem] leading-[1.6] text-muted-foreground">{t('supportReplies.hint')}</p>
            </div>
            {manager && items.length > 0 && add}
          </div>
          {replies.isPending ? (
            <TableSkeleton rows={4} />
          ) : replies.isError && !replies.data ? (
            <div className="p-4">
              <LoadError error={replies.error} onRetry={() => void replies.refetch()} />
            </div>
          ) : items.length === 0 ? (
            <EmptyState icon={MessageSquareText} title={t('ticket.savedReplies.empty')} body={t('supportReplies.empty')} action={manager && add} />
          ) : (
            <ReadyAnswersList items={items} movable={manager && items.length > 1} onOpen={setOpen} />
          )}
        </section>
        <div className="grid min-w-0 gap-6">
          <TimesCard manager={manager} />
          <TagsCard manager={manager} />
        </div>
      </div>
      {open && <ReplyDialog reply={open === 'new' ? null : open} place={lastPlace(items)} manager={manager} onClose={() => setOpen(null)} />}
    </div>
  );
}
