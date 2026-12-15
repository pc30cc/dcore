import type { AdminAppeal, AdminAppealDecision } from '@app/shared';
import { ChevronDown, EyeOff, Gavel, Lock, Scale, ShieldAlert, ShieldOff, TriangleAlert, Undo2, type LucideIcon } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { Field } from '@/components/form/Field';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { IconChip, type Tone } from '@/components/ui/icon-chip';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { UserRef } from '@/components/UserRef';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { apiRequest } from '@/lib/api';
import { factSeparator, formatDate, formatDateTime, languageName } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { useListKeys } from '@/lib/listKeys';
import { conflictText, problemText } from '@/lib/problemText';
import { dropFromPages, queryClient, queryKeys, useAppeals } from '@/lib/queries';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { actionTone, personLocale, reasonLabel, reasonlessKinds, savedToast } from '@/lib/users';
import { cn } from '@/lib/utils';
import { ListKeysHint } from '../users/parts';
import { ActionRow } from '../users/tabs/ModerationTab';
import { EmptyQueue, RefreshButton } from './QueueParts';

type AppealStatusView = 'open' | 'decided';
type Decision = 'uphold' | 'overturn';

const appealTone = {
  open: 'warning',
  upheld: 'muted',
  overturned: 'success',
} as const;

/** The appealed action's icon and tone (a warning amber, a suspension or a ban red). */
const ACTION_LOOK: Readonly<Partial<Record<AdminAppeal['action']['kind'], readonly [LucideIcon, Tone]>>> = {
  warning: [TriangleAlert, 'amber'],
  suspension: [ShieldAlert, 'red'],
  ban: [ShieldOff, 'red'],
  shadowban: [EyeOff, 'neutral'],
};

/**
 * `/moderation/appeals`: open appeals oldest first and decided ones
 * (`?status=`), each with the action, the person's words and their record.
 * J and K move through the appeals (focus on the person's link), Enter
 * opens the person; no key decides an appeal (`useListKeys`).
 */
export function AppealsPage() {
  const { t, dir } = useI18n();
  const { me } = useSession();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const status: AppealStatusView = params.get('status') === 'decided' ? 'decided' : 'open';
  const appeals = useAppeals(status);
  const items = appeals.data?.pages.flatMap((page) => page.items) ?? [];
  const [deciding, setDeciding] = useState<{
    appeal: AdminAppeal;
    decision: Decision;
  } | null>(null);
  const canDecide = can(me, 'appeals.decide');
  const { rowProps } = useListKeys({ items, open: (appeal) => void navigate(`/users/${appeal.user.id}`) });

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader icon={Scale} title={t('appeals.title')} actions={<RefreshButton onClick={() => void appeals.refetch()} busy={appeals.isFetching} />} />
      <Tabs
        value={status}
        onValueChange={(value) =>
          setParams(value === 'open' ? {} : { status: value }, {
            replace: true,
          })
        }
        dir={dir}
        className="gap-4"
      >
        <TabsList aria-label={t('appeals.title')}>
          <TabsTrigger value="open">{t('appeals.open')}</TabsTrigger>
          <TabsTrigger value="decided">{t('appeals.decided')}</TabsTrigger>
        </TabsList>
        <TabsContent value={status} data-list-scope="" className="grid gap-4">
          {appeals.isPending ? (
            <Card className="py-0">
              <TableSkeleton rows={3} />
            </Card>
          ) : appeals.isError && items.length === 0 ? (
            <LoadError error={appeals.error} onRetry={() => void appeals.refetch()} />
          ) : items.length === 0 ? (
            <EmptyQueue icon={Scale} text={status === 'open' ? t('queue.empty') : t('appeals.emptyDecided')} />
          ) : (
            <ul className="grid gap-4">
              {items.map((appeal, index) => (
                // The keys' position rings the appeal (a list of cards has no row to tint).
                <li key={appeal.id} {...rowProps(index)} className="rounded-xl outline-none data-[active=true]:ring-2 data-[active=true]:ring-primary/40">
                  <AppealCard appeal={appeal} canDecide={canDecide && appeal.status === 'open'} onDecide={(decision) => setDeciding({ appeal, decision })} />
                </li>
              ))}
            </ul>
          )}
          {items.length > 0 && (
            <div className={cn('items-center justify-between gap-3', appeals.hasNextPage ? 'flex' : 'hidden md:flex')}>
              <ListKeysHint className="hidden md:flex" />
              {appeals.hasNextPage && (
                <Button variant="outline" size="sm" className="mx-auto md:me-0" onClick={() => void appeals.fetchNextPage()} disabled={appeals.isFetchingNextPage}>
                  <ChevronDown aria-hidden="true" />
                  {t('common.loadMore')}
                </Button>
              )}
            </div>
          )}
        </TabsContent>
      </Tabs>
      {deciding && (
        <DecisionDialog
          appeal={deciding.appeal}
          decision={deciding.decision}
          onClose={() => setDeciding(null)}
          onDone={(result) => {
            dropFromPages<AdminAppeal>(queryKeys.appeals('open'), (a) => a.id !== result.appeal.id);
            void queryClient.invalidateQueries({
              queryKey: queryKeys.appeals('decided'),
            });
            void queryClient.invalidateQueries({
              queryKey: ['user', result.appeal.user.id],
            });
            savedToast(result.sideEffects, deciding.decision === 'overturn' ? 'appeals.overturned' : 'appeals.upheld');
            setDeciding(null);
          }}
        />
      )}
    </div>
  );
}

function AppealCard({ appeal, canDecide, onDecide }: { appeal: AdminAppeal; canDecide: boolean; onDecide: (decision: Decision) => void }) {
  const { t, locale } = useI18n();
  const action = appeal.action;
  const [Icon, tone] = ACTION_LOOK[action.kind] ?? [Gavel, 'neutral'];
  return (
    <article className="grid overflow-hidden rounded-xl border bg-card text-card-foreground shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3.5">
        <UserRef user={appeal.user} size={40} />
        <span className="flex flex-wrap items-center gap-2.5 text-sm">
          <Badge variant={appealTone[appeal.status]} dot>
            {t(`appealStatus.${appeal.status}` as MessageKey)}
          </Badge>
          <time dateTime={appeal.filedAt} className="text-xs text-muted-foreground tabular-nums">
            {formatDateTime(appeal.filedAt, locale)}
          </time>
        </span>
      </div>
      <div className="grid gap-4 px-5 pt-4 pb-5">
        <div className="grid gap-3 rounded-lg border bg-muted/60 p-3.5 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <IconChip icon={Icon} tone={tone} size="sm" />
            <Badge variant={actionTone[action.kind] ?? 'secondary'}>{t(`kind.action.${action.kind}` as MessageKey)}</Badge>
            {!reasonlessKinds.has(action.kind) && <span className="font-semibold">{t(reasonLabel(action))}</span>}
            {action.standing && (
              <Badge variant="outline" dot>
                {t('moderation.standing')}
              </Badge>
            )}
            <span className="ms-auto text-xs text-muted-foreground tabular-nums">
              {action.kind === 'warning'
                ? formatDate(action.startsAt, locale)
                : action.endsAt
                  ? t('moderation.until', {
                      date: formatDate(action.endsAt, locale),
                    })
                  : t('common.permanent')}
            </span>
          </div>
          <p className="rounded-lg border bg-card px-3.5 py-2.5 leading-relaxed whitespace-pre-wrap bidi-plain">{action.reasonText}</p>
          {action.note && (
            <p className="whitespace-pre-wrap text-muted-foreground">
              <span className="font-medium text-secondary-foreground">{t('moderation.note')}: </span>
              <bdi>{action.note}</bdi>
            </p>
          )}
          <span className="text-xs text-muted-foreground">{action.admin ? t('moderation.by', { name: action.admin.displayName }) : t('common.automatic')}</span>
        </div>
        <blockquote className="grid gap-1.5 border-s-2 border-primary ps-4">
          <span className="text-xs font-semibold text-muted-foreground">{t('appeals.body')}</span>
          <p className="text-[0.9375rem] leading-relaxed whitespace-pre-wrap bidi-plain">{appeal.body}</p>
        </blockquote>
        {appeal.decisionText && (
          <p className="rounded-lg border bg-muted px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap">
            <span className="font-semibold">{t('moderation.decision')}: </span>
            <bdi>{appeal.decisionText}</bdi>
            {appeal.decidedBy && (
              <span className="text-muted-foreground">
                {factSeparator(locale)}
                <bdi>{appeal.decidedBy.displayName}</bdi>
              </span>
            )}
            {appeal.decidedAt && (
              <span className="text-muted-foreground tabular-nums">
                {factSeparator(locale)}
                {formatDateTime(appeal.decidedAt, locale)}
              </span>
            )}
          </p>
        )}
        {appeal.history.length > 0 && (
          <details className="group text-sm">
            <summary className="flex w-fit cursor-pointer items-center gap-1.5 rounded-md font-medium text-secondary-foreground select-none hover:text-foreground [&::-webkit-details-marker]:hidden">
              <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden="true" />
              {t('appeals.history', { count: appeal.history.length })}
            </summary>
            <ul className="mt-3 grid divide-y overflow-hidden rounded-lg border">
              {appeal.history.map((record) => (
                <ActionRow key={record.id} action={record} />
              ))}
            </ul>
          </details>
        )}
      </div>
      {canDecide && (
        <div className="flex flex-wrap justify-end gap-2 border-t bg-muted/40 px-5 py-3.5">
          <Button variant="outline" onClick={() => onDecide('uphold')}>
            <Lock aria-hidden="true" />
            {t('appeals.uphold')}
          </Button>
          {/* Both outline: the decision is the case's, not a default to nudge toward. */}
          <Button variant="outline" onClick={() => onDecide('overturn')}>
            <Undo2 aria-hidden="true" className="rtl:-scale-x-100" />
            {t('appeals.overturn')}
          </Button>
        </div>
      )}
    </article>
  );
}

function DecisionDialog({ appeal, decision, onClose, onDone }: { appeal: AdminAppeal; decision: Decision; onClose: () => void; onDone: (result: AdminAppealDecision) => void }) {
  const { t, locale } = useI18n();
  const id = useId();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const name = appeal.user.name ?? appeal.user.id;
  // The person reads the decision in their own language: the field says which, and is written in its direction.
  const language = personLocale(appeal.locale);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!text.trim()) {
      setError(t('form.required'));
      return;
    }
    if (busy) return;
    setBusy(true);
    try {
      onDone(await apiRequest<AdminAppealDecision>(`/v1/admin/appeals/${appeal.id}/${decision}`, { method: 'POST', body: { text: text.trim() } }));
    } catch (failure) {
      const problem = asApiError(failure);
      const conflict = conflictText(problem, t);
      showToast((t, lang) => conflictText(problem, t) ?? problemText(problem, t, lang), 'error', 6_000);
      if (conflict) {
        dropFromPages<AdminAppeal>(queryKeys.appeals('open'), (a) => a.id !== appeal.id);
        onClose();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{decision === 'overturn' ? t('appeals.overturn.title', { name }) : t('appeals.uphold.title', { name })}</DialogTitle>
        </DialogHeader>
        <form className="grid gap-5" onSubmit={(event) => void submit(event)} noValidate>
          <Field
            id={`${id}-text`}
            label={
              <span className="flex w-full items-center gap-2">
                {t('appeals.decisionText', { name })}
                <Badge variant="muted">{languageName(language, locale)}</Badge>
              </span>
            }
            error={error}
          >
            {(control) => <Textarea {...control} dir={language === 'fa' ? 'rtl' : 'ltr'} lang={language} rows={4} maxLength={2_000} value={text} onChange={(event) => setText(event.target.value)} />}
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? t('common.saving') : decision === 'overturn' ? t('appeals.overturn') : t('appeals.uphold')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
