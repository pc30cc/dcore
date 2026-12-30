import { instagramUrl, spotifyUrl, textRejectReason, type AdminUserDetail, type SideEffects, type TextRejectReason } from '@app/shared';
import { Eraser, Link2 } from 'lucide-react';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { Field } from '@/components/form/Field';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { NativeSelect } from '@/components/ui/select';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { apiRequest } from '@/lib/api';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { storeUser } from '@/lib/queries';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { savedToast } from '@/lib/users';
import { Fact, Facts } from './Facts';
import { SectionCard } from './SectionCard';
import { SheetFooter, SheetForm } from './Sheet';

/**
 * A person's profile links on their page, as stored (whatever the app's
 * switches show), once they have one: each opens in a new tab, its address
 * built from the stored value only. A holder of `users.edit` clears both
 * with the reason (the audit row keeps which were set, never the values).
 */
export function LinksCard({ user }: { user: AdminUserDetail }) {
  const { t } = useI18n();
  const { me } = useSession();
  const [clearing, setClearing] = useState(false);
  const links = user.profile?.links;
  if (!links || (links.instagram === null && links.spotify === null)) return null;
  const canClear = can(me, 'users.edit') && user.status !== 'deleted';

  return (
    <SectionCard
      icon={Link2}
      title={t('appConfig.profileLinks.title')}
      flush
      actions={
        canClear && (
          <Button type="button" variant="outline" size="sm" onClick={() => setClearing(true)}>
            <Eraser aria-hidden="true" />
            {t('user.links.clear')}
          </Button>
        )
      }
    >
      <Facts>
        {links.instagram !== null && (
          <Fact label={t('appConfig.profileLinks.instagram')}>
            <External href={instagramUrl(links.instagram)}>{`@${links.instagram}`}</External>
          </Fact>
        )}
        {links.spotify !== null && (
          <Fact label={t('appConfig.profileLinks.spotify')}>
            <External href={spotifyUrl(links.spotify)}>{links.spotify}</External>
          </Fact>
        )}
      </Facts>
      {clearing && <ClearLinksDialog user={user} onClose={() => setClearing(false)} />}
    </SectionCard>
  );
}

function External({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" dir="ltr" className="inline-flex min-h-6 items-center break-all font-mono text-xs text-primary underline-offset-4 hover:underline">
      {children}
    </a>
  );
}

/** Both links taken away with the reason kept on the account. */
function ClearLinksDialog({ user, onClose }: { user: AdminUserDetail; onClose: () => void }) {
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
      const result = await apiRequest<{ user: AdminUserDetail; sideEffects: SideEffects }>(`/v1/admin/users/${user.id}/links/clear`, { method: 'POST', body: { reason } });
      storeUser(result.user, ['moderation', 'audit']);
      savedToast(result.sideEffects, 'user.links.clearedToast');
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
          <DialogTitle>{t('user.links.clear.title', { name })}</DialogTitle>
          <DialogDescription>{t('user.links.clear.body')}</DialogDescription>
        </DialogHeader>
        <SheetForm onSubmit={(event) => void submit(event)}>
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
          <SheetFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="destructive" disabled={busy}>
              {busy ? t('common.saving') : t('user.links.clear.confirm')}
            </Button>
          </SheetFooter>
        </SheetForm>
      </DialogContent>
    </Dialog>
  );
}
