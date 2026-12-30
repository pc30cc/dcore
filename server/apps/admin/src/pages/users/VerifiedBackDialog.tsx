import type { AdminUserDetail, SideEffects } from '@app/shared';
import { useId, useState, type FormEvent } from 'react';
import { Field } from '@/components/form/Field';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { apiRequest } from '@/lib/api';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { queryClient, queryKeys } from '@/lib/queries';
import { showToast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { SheetFooter, SheetForm } from './Sheet';

/** The shortest reason the server keeps, and the longest. */
const REASON_MIN = 3;
const REASON_MAX = 500;
/** The reasons that come up, each one press. */
const USUAL: readonly MessageKey[] = ['user.unverify.why.other', 'user.unverify.why.photos', 'user.unverify.why.mistake'];

/**
 * Takes the verified mark back from somebody, with the reason (kept with
 * the team's actions, never told to them). They read nowhere that it is
 * gone, and may show their face again.
 */
export function VerifiedBackDialog({ user, onClose, onDone }: { user: AdminUserDetail; onClose: () => void; onDone: (result: { user: AdminUserDetail; sideEffects: SideEffects }) => void }) {
  const { t } = useI18n();
  const id = useId();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (reason.trim().length < REASON_MIN) {
      setError(t('form.required'));
      return;
    }
    setBusy(true);
    try {
      onDone(await apiRequest(`/v1/admin/users/${user.id}/verified/revoke`, { method: 'POST', body: { reason: reason.trim() } }));
    } catch (failure) {
      const problem = asApiError(failure);
      showToast((t, lang) => problemText(problem, t, lang), 'error', 6_000);
      // Somebody took it already: the page shows it as it is.
      if (problem.reason === 'not_verified') {
        void queryClient.invalidateQueries({ queryKey: queryKeys.user(user.id) });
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
          <DialogTitle>{t('user.unverify.title', { name: user.name ?? t('users.noName') })}</DialogTitle>
          <DialogDescription>{t('user.unverify.body')}</DialogDescription>
        </DialogHeader>
        <SheetForm onSubmit={(event) => void submit(event)}>
          <div className="flex flex-wrap gap-2">
            {USUAL.map((why) => {
              const on = reason === t(why);
              return (
                <button
                  key={why}
                  type="button"
                  aria-pressed={on}
                  onClick={() => {
                    setReason(t(why));
                    setError(undefined);
                  }}
                  className={cn('min-h-9 rounded-full border px-3.5 text-[0.8125rem] font-medium transition-colors max-sm:min-h-10', on ? 'border-primary bg-primary-soft text-primary' : 'border-border-strong bg-card hover:bg-accent')}
                >
                  {t(why)}
                </button>
              );
            })}
          </div>
          <Field id={`${id}-reason`} label={t('action.reason')} hint={t('gift.why.hint')} error={error}>
            {(control) => (
              <Textarea
                {...control}
                dir="auto"
                rows={2}
                maxLength={REASON_MAX}
                value={reason}
                onChange={(event) => {
                  setReason(event.target.value);
                  setError(undefined);
                }}
              />
            )}
          </Field>
          <SheetFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="destructive" disabled={busy}>
              {busy ? t('common.saving') : t('user.unverify.confirm')}
            </Button>
          </SheetFooter>
        </SheetForm>
      </DialogContent>
    </Dialog>
  );
}
