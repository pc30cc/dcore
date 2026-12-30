import type { AdminHold } from '@app/shared';
import { Lock, LockOpen, MessagesSquare, Plus } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Field } from '@/components/form/Field';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { IconChip } from '@/components/ui/icon-chip';
import { Segmented } from '@/components/ui/segmented';
import { Textarea } from '@/components/ui/textarea';
import { Avatar } from '@/components/UserRef';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { apiRequest } from '@/lib/api';
import { joinFacts } from '@/lib/format';
import { holdFacts, holdSentence } from '@/lib/holds';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { queryClient, useHolds } from '@/lib/queries';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { KeepDialog } from './KeepDialog';
import { LoadMore, PlainRow, RowsBox, RowsSkeleton } from './Rows';

type HoldState = 'active' | 'released';
const STATES: Readonly<Record<HoldState, MessageKey>> = { active: 'holds.active', released: 'holds.released' };
const REASON_MAX = 500;

/**
 * `/moderation/holds`: what is kept from being erased for the law, each in
 * a sentence (what, since when, why), with the way to the complaint it came
 * from and one press that ends it. `?state=released`: the ones that ended,
 * from when until when, by whom and why.
 */
export function HoldsPage() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const state: HoldState = params.get('state') === 'released' ? 'released' : 'active';
  const over = state === 'released';
  const holds = useHolds(state);
  const items = holds.data?.pages.flatMap((page) => page.items) ?? [];
  const [adding, setAdding] = useState(false);
  const [ending, setEnding] = useState<AdminHold | null>(null);

  function changed() {
    void queryClient.invalidateQueries({ queryKey: ['holds'] });
    void queryClient.invalidateQueries({ queryKey: ['report'] });
  }

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        title={t('holds.title')}
        description={t('holds.about')}
        actions={
          <>
            <Segmented
              label={t('holds.title')}
              value={state}
              options={['active', 'released'] as const}
              text={(option) => t(STATES[option])}
              onChange={(next) => setParams(next === 'active' ? {} : { state: next }, { replace: true })}
              className="max-sm:w-full"
            />
            <Button gradient onClick={() => setAdding(true)} className="max-sm:h-11 max-sm:w-full">
              <Plus aria-hidden="true" />
              {t('holds.new')}
            </Button>
          </>
        }
      />
      {holds.isPending ? (
        <RowsSkeleton rows={3} />
      ) : holds.isError && items.length === 0 ? (
        <LoadError error={holds.error} onRetry={() => void holds.refetch()} />
      ) : items.length === 0 ? (
        <RowsBox>
          <EmptyState icon={over ? LockOpen : Lock} title={t(over ? 'holds.emptyReleased' : 'holds.empty')} body={over ? undefined : t('holds.empty.hint')} />
        </RowsBox>
      ) : (
        <>
          <RowsBox>
            <ul className="grid divide-y">
              {items.map((hold) => (
                <HoldRow key={hold.id} hold={hold} onEnd={() => setEnding(hold)} />
              ))}
            </ul>
          </RowsBox>
          <LoadMore list={holds} />
        </>
      )}
      {adding && (
        <KeepDialog
          onClose={() => setAdding(false)}
          onDone={() => {
            changed();
            setAdding(false);
          }}
        />
      )}
      {ending && (
        <EndDialog
          hold={ending}
          onClose={() => setEnding(null)}
          onDone={() => {
            changed();
            setEnding(null);
          }}
        />
      )}
    </div>
  );
}

function HoldRow({ hold, onEnd }: { hold: AdminHold; onEnd: () => void }) {
  const { t } = useI18n();
  const { me } = useSession();
  const over = hold.releasedAt !== null;
  const toReport = hold.reportId !== null && can(me, 'reports.read');
  const toPerson = !toReport && hold.user !== null && can(me, 'users.read');
  return (
    <PlainRow
      over={over}
      face={hold.user ? <Avatar url={hold.user.photoUrl} size={40} /> : <IconChip icon={MessagesSquare} size="lg" />}
      sentence={<Worded text={(t, locale) => holdSentence(t, hold, locale)} />}
      actions={
        (!over || toReport || toPerson) && (
          <>
            {toReport && (
              <Button asChild variant="ghost">
                <Link to={`/moderation/reports/${hold.reportId}`}>{t('holds.openReport')}</Link>
              </Button>
            )}
            {toPerson && (
              <Button asChild variant="ghost">
                <Link to={`/users/${hold.user!.id}`}>{t('holds.openPerson')}</Link>
              </Button>
            )}
            {!over && (
              <Button variant="outline" onClick={onEnd}>
                {t('holds.end')}
              </Button>
            )}
          </>
        )
      }
    >
      <p className="text-[0.8125rem] leading-5 text-muted-foreground">
        <Worded text={(t, locale) => joinFacts(holdFacts(t, hold, locale), locale)} />
      </p>
      {hold.releasedReason && (
        <p dir="auto" className="text-[0.8125rem] leading-6 break-words text-secondary-foreground">
          {hold.releasedReason}
        </p>
      )}
    </PlainRow>
  );
}

/** Ending a hold: what it lets happen, and why (it is written down). */
function EndDialog({ hold, onClose, onDone }: { hold: AdminHold; onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const id = useId();
  const [reason, setReason] = useState('');
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setMissing(!reason.trim());
    if (!reason.trim() || busy) return;
    setBusy(true);
    try {
      await apiRequest(`/v1/admin/holds/${hold.id}/release`, { method: 'POST', body: { reason: reason.trim() } });
      showToast((t) => t('holds.endedToast'));
      onDone();
    } catch (error) {
      const failure = asApiError(error);
      showToast((t, locale) => problemText(failure, t, locale), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('holds.end.title')}</DialogTitle>
          <DialogDescription>{t('holds.end.what')}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-5" onSubmit={(event) => void submit(event)} noValidate>
          <p className="rounded-xl border bg-muted px-3.5 py-3 text-sm leading-7 font-medium">
            <Worded text={(t, locale) => holdSentence(t, hold, locale)} />
          </p>
          <Field id={`${id}-reason`} label={t('holds.end.why')} error={missing ? t('form.required') : undefined}>
            {(control) => (
              <Textarea
                {...control}
                dir="auto"
                rows={3}
                maxLength={REASON_MAX}
                value={reason}
                onChange={(event) => {
                  setReason(event.target.value);
                  setMissing(false);
                }}
              />
            )}
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="destructive" disabled={busy}>
              {busy ? t('common.saving') : t('holds.end')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
