import type { AdminAppeal } from '@app/shared';
import { Check, ChevronRight, Scale, X } from 'lucide-react';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { MessageField } from '@/components/moderation/ActionDialog';
import { PenaltyLine, PenaltyList } from '@/components/moderation/Penalty';
import { PersonLine } from '@/components/moderation/PersonLine';
import { UndoStrip } from '@/components/moderation/UndoStrip';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Segmented } from '@/components/ui/segmented';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { formatDateTime, joinFacts } from '@/lib/format';
import { appealMessages, LATE_COMPLAINT_MINUTES, nameOf, type AppealDecision } from '@/lib/moderation';
import { dropFromPages, queryClient, queryKeys, useAppeals } from '@/lib/queries';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';
import { personLocale } from '@/lib/users';
import { ReviewQueue, type QueueWords, type UnderReview } from './ReviewQueue';

const WORDS: QueueWords = { work: 'appeals', title: 'appeals.title', focused: 'appeals.focused', done: 'appeals.done', next: 'appeals.next', one: 'queue.kind.appeal' };
type View = 'open' | 'decided';
const VIEWS: Readonly<Record<View, MessageKey>> = { open: 'appeals.open', decided: 'appeals.decided' };
const MESSAGE_MAX = 2_000;
const keyOf = (appeal: AdminAppeal) => `appeal:${appeal.id}`;

/**
 * `/moderation/appeals`: somebody says a penalty of theirs was a mistake.
 * One at a time, the longest waiting first: their words beside what was
 * decided then, and what was said to them. Both answers carry a message in
 * their language, written and ready to change. The answered ones are a
 * list of their own (`?status=decided`).
 */
export function AppealsPage() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const view: View = params.get('status') === 'decided' ? 'decided' : 'open';
  const views = (
    <Segmented
      label={t('appeals.view')}
      value={view}
      options={['open', 'decided'] as const}
      text={(option) => t(VIEWS[option])}
      onChange={(next) => setParams(next === 'open' ? {} : { status: next }, { replace: true })}
      className="max-sm:w-full"
    />
  );
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      {view === 'open' ? <Open views={views} /> : <Decided views={views} />}
      <UndoStrip />
    </div>
  );
}

function Open({ views }: { views: ReactNode }) {
  const { t } = useI18n();
  const { me } = useSession();
  const mayDecide = can(me, 'appeals.decide');
  const queue = useAppeals('open');
  return (
    <ReviewQueue<AdminAppeal, AppealDecision>
      words={WORDS}
      queue={queue}
      keyOf={keyOf}
      drop={(appeal) => {
        dropFromPages<AdminAppeal>(queryKeys.appeals('open'), (it) => it.id !== appeal.id);
        void queryClient.invalidateQueries({ queryKey: queryKeys.appeals('decided') });
      }}
      since={(appeal) => appeal.filedAt}
      late={LATE_COMPLAINT_MINUTES}
      mayDecide={mayDecide}
      views={views}
      snug
      bar={({ item }, ask) => ({
        // Taken back already: saying that it stays would not be true.
        reject: { label: t('queue.reject'), icon: X, onPress: () => ask('uphold'), disabled: item.action.revokedAt !== null },
        approve: { label: t('appeals.accept'), icon: Check, onPress: () => ask('overturn') },
      })}
      sheet={(appeal, decision, { decide, close }) => (
        <Answer
          appeal={appeal}
          decision={decision}
          onClose={close}
          onSend={(text) =>
            decide({
              path: `/v1/admin/appeals/${appeal.id}/${decision}`,
              body: { text },
              refusal: decision === 'uphold',
              text: (t) => t(decision === 'uphold' ? 'queue.did.appeal.uphold' : 'queue.did.appeal.overturn', { name: nameOf(t, appeal.user) }),
            })
          }
        />
      )}
    >
      {(view) => <Appeal view={view} />}
    </ReviewQueue>
  );
}

/** Their words beside the decision they are about, and what was decided about them besides. */
function Appeal({ view: { item } }: { view: UnderReview<AdminAppeal> }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const { action } = item;
  const lang = personLocale(item.locale);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] content-start gap-6 px-4 pb-6 sm:px-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:gap-8 lg:pt-2">
      <section className="grid content-start gap-2">
        <h2 className="text-[0.8125rem] leading-6 font-medium text-muted-foreground">{t('appeals.body')}</h2>
        <blockquote lang={lang} dir="auto" className="rounded-2xl rounded-ss-md bg-primary-soft px-4 py-3.5 text-[1.0625rem] leading-8 whitespace-pre-wrap text-foreground">
          {item.body}
        </blockquote>
        <p className="text-[0.8125rem] leading-5 text-muted-foreground">{formatDateTime(item.filedAt, locale)}</p>
      </section>
      <section className="grid content-start gap-2">
        <h2 className="text-[0.8125rem] leading-6 font-medium text-muted-foreground">{t('appeals.decision')}</h2>
        <div className="grid gap-4 rounded-2xl border p-4">
          <PenaltyLine action={action}>
            {action.reasonText && (
              <div className="mt-2.5 grid gap-1">
                <span className="text-[0.8125rem] leading-5 text-muted-foreground">{t('appeals.told')}</span>
                <p dir="auto" className="rounded-xl bg-muted px-3.5 py-2.5 text-sm leading-7 whitespace-pre-wrap">
                  {action.reasonText}
                </p>
              </div>
            )}
            {action.note && (
              <p className="mt-2 text-[0.8125rem] leading-6 whitespace-pre-wrap text-muted-foreground">
                <span className="font-medium text-secondary-foreground">{t('moderation.note')}: </span>
                <bdi>{action.note}</bdi>
              </p>
            )}
          </PenaltyLine>
          {action.revokedAt && <p className="rounded-xl bg-warning-soft px-3.5 py-2.5 text-[0.8125rem] leading-6 text-warning">{t('appeals.liftedAlready')}</p>}
          {action.reportId !== null && can(me, 'reports.read') && (
            <Link
              to={`/moderation/reports/${action.reportId}`}
              className="-mx-2 -mb-2 flex min-h-11 items-center justify-between gap-3 rounded-xl px-2 text-sm font-medium transition-colors duration-160 ease-standard hover:bg-accent"
            >
              {t('appeals.report')}
              <ChevronRight className="size-4 shrink-0 text-muted-foreground rtl:-scale-x-100" aria-hidden="true" />
            </Link>
          )}
        </div>
        {item.history.length > 0 && (
          <details className="group mt-1">
            <summary className="flex min-h-11 w-fit cursor-pointer list-none items-center gap-1.5 rounded-md text-sm font-medium text-secondary-foreground select-none hover:text-foreground [&::-webkit-details-marker]:hidden">
              <ChevronRight className="size-4 transition-transform duration-160 ease-standard group-open:rotate-90 rtl:-scale-x-100 rtl:group-open:-rotate-90" aria-hidden="true" />
              {t('appeals.history', { count: item.history.length })}
            </summary>
            <PenaltyList actions={item.history} className="px-1 pt-2 pb-1" />
          </details>
        )}
      </section>
    </div>
  );
}

/** The answer the person reads, ready in their language, and what it does. */
function Answer({ appeal, decision, onSend, onClose }: { appeal: AdminAppeal; decision: AppealDecision; onSend: (text: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const id = useId();
  const name = nameOf(t, appeal.user);
  const lang = personLocale(appeal.locale);
  const [text, setText] = useState(() => appealMessages[decision][lang]);
  const [missing, setMissing] = useState(false);
  const accepts = decision === 'overturn';

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!text.trim()) return setMissing(true);
    onSend(text.trim());
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t(accepts ? 'appeals.overturn.title' : 'appeals.uphold.title', { name })}</DialogTitle>
          <DialogDescription>{t(!accepts ? 'appeals.uphold.effect' : appeal.action.kind === 'warning' ? 'appeals.overturn.effect.warning' : appeal.action.kind === 'ban' ? 'appeals.overturn.effect.ban' : 'appeals.overturn.effect')}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-5" onSubmit={submit} noValidate>
          <MessageField
            id={`${id}-text`}
            label={t('appeals.decisionText', { name })}
            language={lang}
            value={text}
            max={MESSAGE_MAX}
            error={missing ? t('form.required') : undefined}
            onChange={(next) => {
              setText(next);
              setMissing(false);
            }}
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant={accepts ? 'default' : 'destructive'}>
              {t(accepts ? 'appeals.overturn' : 'appeals.uphold')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const ANSWERED = { open: 'warning', upheld: 'muted', overturned: 'success' } as const;

/** The appeals that were answered: what was asked, and what we said. */
function Decided({ views }: { views: ReactNode }) {
  const { t, locale } = useI18n();
  const appeals = useAppeals('decided');
  const items = appeals.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <>
      <PageHeader title={t('appeals.title')} actions={views} />
      {appeals.isPending ? (
        <Card className="py-0">
          <TableSkeleton rows={3} />
        </Card>
      ) : appeals.isError && items.length === 0 ? (
        <LoadError error={appeals.error} onRetry={() => void appeals.refetch()} />
      ) : items.length === 0 ? (
        <Card className="py-0">
          <EmptyState icon={Scale} title={t('appeals.emptyDecided')} />
        </Card>
      ) : (
        <ul className="grid gap-4">
          {items.map((appeal) => (
            <li key={appeal.id} className="grid gap-3.5 rounded-2xl border bg-card px-4 py-4 text-card-foreground shadow-card sm:px-5">
              <PersonLine
                user={appeal.user}
                facts={[t(`kind.action.${appeal.action.kind}` as MessageKey)]}
                end={<Badge variant={ANSWERED[appeal.status]}>{t(`appealStatus.${appeal.status}` as MessageKey)}</Badge>}
              />
              <p dir="auto" className="text-sm leading-7 whitespace-pre-wrap">
                {appeal.body}
              </p>
              {appeal.decisionText && (
                <div className="grid gap-1 rounded-xl bg-muted px-3.5 py-2.5">
                  <p dir="auto" className="text-sm leading-7 whitespace-pre-wrap">
                    {appeal.decisionText}
                  </p>
                  <p className="text-[0.8125rem] leading-5 text-muted-foreground">
                    {joinFacts(
                      [appeal.decidedBy && t('moderation.by', { name: appeal.decidedBy.displayName }), appeal.decidedAt && formatDateTime(appeal.decidedAt, locale)].filter((fact): fact is string => Boolean(fact)),
                      locale,
                    )}
                  </p>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {appeals.hasNextPage && (
        <Button variant="outline" className="mx-auto" onClick={() => void appeals.fetchNextPage()} disabled={appeals.isFetchingNextPage}>
          {t('common.loadMore')}
        </Button>
      )}
    </>
  );
}
