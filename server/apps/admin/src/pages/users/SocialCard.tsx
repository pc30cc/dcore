import { textRejectReason, type AdminSocialPlan, type AdminUserDetail, type SocialPlanStatusName, type TextRejectReason } from '@app/shared';
import { Eraser, Trash2, UsersRound } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { Field } from '@/components/form/Field';
import { LoadError } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { NativeSelect } from '@/components/ui/select';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { formatDateTime, formatNumber, listOf } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { can } from '@/lib/session';
import { clearSocialLine, purposeLabelOf, removeSocialPlan, socialKeys, useSocialSettings, useUserSocial } from '@/lib/social';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { savedToast } from '@/lib/users';
import { Fact, Facts } from './Facts';
import { SectionCard } from './SectionCard';

/**
 * A person's social mode on their page (for a reader of people), once they
 * have touched it: on or off, the purposes (named from the settings for a
 * reader of the growth pages), the line, on the map, listed, the waves sent
 * and received, and the plans they host. A holder of `users.edit` can clear
 * the line, or remove an open or full plan, with the reason the person is
 * given (the audit row keeps the line's length, never the line).
 */
export function SocialCard({ user }: { user: AdminUserDetail }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const social = useUserSocial(user.id, true);
  const settings = useSocialSettings(can(me, 'campaigns.read'));
  const [clearing, setClearing] = useState(false);
  const [removing, setRemoving] = useState<AdminSocialPlan | null>(null);
  const s = social.data;
  if (!s && !social.isError) return null;
  if (s && !s.profile && s.plans.length === 0 && s.wavesSent === 0 && s.wavesReceived === 0) return null;
  const p = s?.profile;
  const yesNo = (value: boolean) => t(value ? 'common.yes' : 'common.no');
  const purposes = p ? listOf(p.purposes.map((id) => purposeLabelOf(settings.data, id, locale) ?? t('social.purpose', { id })), locale) : '';
  const mayEdit = can(me, 'users.edit');
  return (
    <SectionCard icon={UsersRound} title={t('social.user.title')} flush>
      {!s ? (
        <div className="p-4">
          <LoadError error={social.error} onRetry={() => void social.refetch()} />
        </div>
      ) : (
        <>
          <Facts>
            <Fact label={t('social.user.mode')}>
              {p ? (
                <Badge variant={p.on ? 'success' : 'muted'} dot>
                  {t(p.on ? 'social.user.on' : 'social.user.off')}
                </Badge>
              ) : (
                t('social.user.never')
              )}
            </Fact>
            {p && (
              <>
                {purposes && <Fact label={t('social.purposes')}>{purposes}</Fact>}
                {(p.line || p.lineRejectReason) && (
                  <Fact label={t('social.user.line')}>
                    <span className="grid justify-items-end gap-1.5">
                      {p.line && <bdi className="break-words">{p.line}</bdi>}
                      {p.lineRejectReason && (
                        <span className="text-xs font-normal text-muted-foreground">{t('social.user.cleared', { reason: t(`reason.text.${p.lineRejectReason}` as MessageKey) })}</span>
                      )}
                      {mayEdit && p.line && user.status !== 'deleted' && (
                        <Button type="button" variant="outline" size="sm" onClick={() => setClearing(true)}>
                          <Eraser aria-hidden="true" />
                          {t('social.user.clear')}
                        </Button>
                      )}
                    </span>
                  </Fact>
                )}
                <Fact label={t('social.user.onMap')}>{yesNo(p.onMap)}</Fact>
              </>
            )}
            <Fact label={t('social.user.listed')}>{yesNo(s.listed)}</Fact>
            <Fact label={t('social.user.wavesSent')}>{formatNumber(s.wavesSent, locale)}</Fact>
            <Fact label={t('social.user.wavesReceived')}>{formatNumber(s.wavesReceived, locale)}</Fact>
            {p && <Fact label={t('social.user.updated')}>{formatDateTime(p.updatedAt, locale)}</Fact>}
          </Facts>
          {s.plans.length > 0 && (
            <section className="grid gap-2.5 border-t px-4 py-4 sm:px-5">
              <h3 className="text-[0.8125rem] font-semibold text-secondary-foreground">{t('social.user.plans')}</h3>
              <ul className="grid gap-2">
                {s.plans.map((plan) => (
                  <PlanItem key={plan.id} plan={plan} canRemove={mayEdit} onRemove={() => setRemoving(plan)} />
                ))}
              </ul>
            </section>
          )}
        </>
      )}
      {clearing && <ClearLineDialog user={user} onClose={() => setClearing(false)} />}
      {removing && <RemovePlanDialog user={user} plan={removing} onClose={() => setRemoving(null)} />}
    </SectionCard>
  );
}

/** A plan's status: its badge and its word. */
const PLAN_STATUS: Record<SocialPlanStatusName, { variant: 'success' | 'info' | 'muted' | 'destructive'; label: MessageKey }> = {
  open: { variant: 'success', label: 'social.plan.open' },
  full: { variant: 'info', label: 'social.plan.full' },
  cancelled: { variant: 'muted', label: 'social.plan.cancelled' },
  ended: { variant: 'muted', label: 'social.plan.ended' },
  removed: { variant: 'destructive', label: 'social.plan.removed' },
};

/** One plan: its title, start, status, places taken and requests, with its removal while open or full. */
function PlanItem({ plan, canRemove, onRemove }: { plan: AdminSocialPlan; canRemove: boolean; onRemove: () => void }) {
  const { t, locale } = useI18n();
  const live = plan.status === 'open' || plan.status === 'full';
  return (
    <li className="grid gap-1.5 rounded-xl border p-3.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <span dir="auto" className="min-w-0 break-words font-medium">
          {plan.title}
        </span>
        <Badge variant={PLAN_STATUS[plan.status].variant} dot>
          {t(PLAN_STATUS[plan.status].label)}
        </Badge>
      </div>
      {plan.note && (
        <p dir="auto" className="break-words text-sm text-muted-foreground">
          {plan.note}
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        {t('social.plan.meta', {
          start: formatDateTime(plan.startsAt, locale),
          going: formatNumber(plan.going, locale),
          capacity: formatNumber(plan.capacity, locale),
          pending: formatNumber(plan.pending, locale),
          requests: formatNumber(plan.requests, locale),
        })}
      </p>
      {plan.removeReason && <p className="text-xs text-muted-foreground">{t('social.plan.removedFor', { reason: t(`reason.text.${plan.removeReason}` as MessageKey) })}</p>}
      {canRemove && live && (
        <div>
          <Button type="button" variant="outline" size="sm" onClick={onRemove}>
            <Trash2 aria-hidden="true" />
            {t('social.plan.remove')}
          </Button>
        </div>
      )}
    </li>
  );
}

/** A plan removed with the reason its host is given; its accepted guests are told it is cancelled. */
function RemovePlanDialog({ user, plan, onClose }: { user: AdminUserDetail; plan: AdminSocialPlan; onClose: () => void }) {
  const { t } = useI18n();
  const id = useId();
  const [reason, setReason] = useState<TextRejectReason | ''>('');
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!reason) {
      setError(t('form.required'));
      return;
    }
    if (busy) return;
    setBusy(true);
    try {
      const result = await removeSocialPlan(user.id, plan.id, reason);
      queryClient.setQueryData(socialKeys.user(user.id), result.social);
      for (const key of [['user', user.id, 'moderation'], ['user', user.id, 'audit']]) void queryClient.invalidateQueries({ queryKey: key });
      savedToast(result.sideEffects, 'social.plan.removedToast');
      onClose();
    } catch (failure) {
      const problem = asApiError(failure);
      showToast((t, lang) => problemText(problem, t, lang), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('social.plan.remove.title')}</DialogTitle>
          <DialogDescription>{t('social.plan.remove.body')}</DialogDescription>
        </DialogHeader>
        <p dir="auto" className="break-words text-sm font-medium">
          {plan.title}
        </p>
        <form className="grid gap-5" onSubmit={(event) => void submit(event)} noValidate>
          <Field id={`${id}-reason`} label={t('action.reason')} error={error}>
            {(control) => (
              <NativeSelect
                {...control}
                value={reason}
                onChange={(event) => {
                  setReason(event.target.value as TextRejectReason | '');
                  setError(undefined);
                }}
              >
                <option value="">{t('form.choose')}</option>
                {textRejectReason.names.map((r) => (
                  <option key={r} value={r}>
                    {t(`reason.text.${r}` as MessageKey)}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="destructive" disabled={busy}>
              {busy ? t('common.saving') : t('social.plan.remove.confirm')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The line taken away with the reason the person is given. */
function ClearLineDialog({ user, onClose }: { user: AdminUserDetail; onClose: () => void }) {
  const { t } = useI18n();
  const id = useId();
  const [reason, setReason] = useState<TextRejectReason | ''>('');
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const name = user.name ?? t('users.noName');

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!reason) {
      setError(t('form.required'));
      return;
    }
    if (busy) return;
    setBusy(true);
    try {
      const result = await clearSocialLine(user.id, reason);
      queryClient.setQueryData(socialKeys.user(user.id), result.social);
      for (const key of [['user', user.id, 'moderation'], ['user', user.id, 'audit']]) void queryClient.invalidateQueries({ queryKey: key });
      savedToast(result.sideEffects, 'social.user.clearedToast');
      onClose();
    } catch (failure) {
      const problem = asApiError(failure);
      showToast((t, lang) => problemText(problem, t, lang), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('social.user.clear.title', { name })}</DialogTitle>
          <DialogDescription>{t('social.user.clear.body')}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-5" onSubmit={(event) => void submit(event)} noValidate>
          <Field id={`${id}-reason`} label={t('action.reason')} error={error}>
            {(control) => (
              <NativeSelect
                {...control}
                value={reason}
                onChange={(event) => {
                  setReason(event.target.value as TextRejectReason | '');
                  setError(undefined);
                }}
              >
                <option value="">{t('form.choose')}</option>
                {textRejectReason.names.map((r) => (
                  <option key={r} value={r}>
                    {t(`reason.text.${r}` as MessageKey)}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="destructive" disabled={busy}>
              {busy ? t('common.saving') : t('social.user.clear.confirm')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
