import { textRejectReason, type AdminUserDetail, type SideEffects } from '@app/shared';
import { useId, useState, type FormEvent } from 'react';
import { Field } from '@/components/form/Field';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/select';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { apiRequest } from '@/lib/api';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { queryClient, queryKeys } from '@/lib/queries';
import { showToast } from '@/lib/toast';
import { SheetFooter, SheetForm } from './Sheet';

/** A new display name with the reason the person reads; sent with the profile version read. */
export function RenameDialog({ user, onClose, onDone }: { user: AdminUserDetail; onClose: () => void; onDone: (result: { user: AdminUserDetail; sideEffects: SideEffects }) => void }) {
  const { t } = useI18n();
  const id = useId();
  const [displayName, setDisplayName] = useState(user.profile?.name ?? '');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<{ name?: string; reason?: string }>({});
  const [busy, setBusy] = useState(false);
  const name = user.name ?? t('users.noName');

  async function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = displayName.trim();
    const problems = {
      ...(trimmed ? {} : { name: t('form.required') }),
      ...(reason ? {} : { reason: t('form.required') }),
    };
    setError(problems);
    if (Object.keys(problems).length > 0 || busy || !user.profile) return;
    setBusy(true);
    try {
      onDone(await apiRequest(`/v1/admin/users/${user.id}/profile`, { method: 'PATCH', body: { displayName: trimmed, reason, version: user.profile.version } }));
    } catch (failure) {
      const problem = asApiError(failure);
      if (problem.errors[0]?.code === 'name_refused') setError({ name: t('action.error.nameRefused') });
      else if (problem.code === 'conflict') {
        showToast((t) => t('action.error.stale'), 'error', 6_000);
        void queryClient.invalidateQueries({ queryKey: queryKeys.user(user.id) });
        onClose();
      } else showToast((t, lang) => problemText(problem, t, lang), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t('action.rename.title', { name })}</DialogTitle>
        </DialogHeader>
        <SheetForm onSubmit={(event) => void submit(event)}>
          <Field id={`${id}-name`} label={t('action.rename.name')} error={error.name}>
            {(control) => <Input {...control} dir="auto" maxLength={40} value={displayName} onChange={(event) => setDisplayName(event.target.value)} />}
          </Field>
          <Field id={`${id}-reason`} label={t('action.reason')} hint={t('user.rename.reason.hint')} error={error.reason}>
            {(control) => (
              <NativeSelect {...control} value={reason} onChange={(event) => setReason(event.target.value)}>
                <option value="">{t('form.choose')}</option>
                {/* The server's own list: a reason it adds gets its words through the code guard. */}
                {textRejectReason.names.map((r) => (
                  <option key={r} value={r}>
                    {t(`reason.text.${r}` as MessageKey)}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          <SheetFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? t('common.saving') : t('action.rename.confirm')}
            </Button>
          </SheetFooter>
        </SheetForm>
      </DialogContent>
    </Dialog>
  );
}
