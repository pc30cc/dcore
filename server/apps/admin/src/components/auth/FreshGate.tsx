import { ADMIN_FRESH_MINUTES, type AdminConfirmed, type AdminPasskeyRequestOptions } from '@app/shared';
import { Fingerprint, TriangleAlert } from 'lucide-react';
import { useId, useState, useSyncExternalStore, type FormEvent } from 'react';
import { Field } from '@/components/form/Field';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { Worded } from '@/i18n/Worded';
import { apiRequest } from '@/lib/api';
import { useReturnFocus } from '@/lib/dialogFocus';
import { answerFresh, freshAsked, subscribeFresh } from '@/lib/fresh';
import { formatNumber } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { getPasskey, PasskeyCeremonyError, passkeysSupported, type CeremonyFailure } from '@/lib/passkeys';
import { problemText } from '@/lib/problemText';
import { usePasskeys } from '@/lib/queries';
import { useSession } from '@/lib/useSession';

const CEREMONY_TEXT: Readonly<Record<CeremonyFailure, MessageKey>> = {
  cancelled: 'fresh.passkey.cancelled',
  exists: 'fresh.passkey.failed',
  failed: 'fresh.passkey.failed',
};

/**
 * The one dialog that asks for the password (or a passkey of this address)
 * again, over whatever page or dialog sent the refused request
 * (`lib/fresh.ts`). It opens with all it holds: a passkey's button that came
 * a moment later would move the field away from under a thumb.
 */
export function FreshGate() {
  const { t, locale } = useI18n();
  const asked = useSyncExternalStore(subscribeFresh, freshAsked);
  const [supported] = useState(passkeysSupported);
  const passkeys = usePasskeys(supported && asked);
  const [busy, setBusy] = useState(false);
  const focus = useReturnFocus();
  return (
    <Dialog open={asked && !(supported && passkeys.isPending)} onOpenChange={(open) => !open && !busy && answerFresh(false)}>
      <DialogContent {...focus}>
        <DialogHeader>
          <DialogTitle>{t('fresh.title')}</DialogTitle>
          <DialogDescription>{t('fresh.body', { minutes: formatNumber(ADMIN_FRESH_MINUTES, locale) })}</DialogDescription>
        </DialogHeader>
        <Ask passkey={passkeys.data?.items.some((item) => item.thisDomain) ?? false} busy={busy} setBusy={setBusy} />
      </DialogContent>
    </Dialog>
  );
}

function Ask({ passkey, busy, setBusy }: { passkey: boolean; busy: boolean; setBusy: (busy: boolean) => void }) {
  const { t } = useI18n();
  const { me } = useSession();
  const id = useId();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<MessageKey | null>(null);
  const [problem, setProblem] = useWording();
  const [waiting, setWaiting] = useState(false);

  async function confirm(send: () => Promise<AdminConfirmed>) {
    setBusy(true);
    setError(null);
    setProblem(null);
    try {
      await send();
      answerFresh(true);
    } catch (failure) {
      if (failure instanceof PasskeyCeremonyError) {
        const key = CEREMONY_TEXT[failure.failure];
        setProblem((say) => say(key));
        return;
      }
      const refused = asApiError(failure);
      if (refused.errors.some((issue) => issue.pointer === '/password')) setError('fresh.wrong');
      else if (refused.code === 'passkey_invalid' || refused.errors.some((issue) => issue.pointer === '/credential')) setProblem((say) => say('fresh.passkey.refused'));
      else setProblem((say, locale) => problemText(refused, say, locale));
    } finally {
      setBusy(false);
      setWaiting(false);
    }
  }

  function withPassword(event: FormEvent) {
    event.preventDefault();
    if (password === '') {
      setError('form.required');
      return;
    }
    void confirm(() => apiRequest<AdminConfirmed>('/v1/admin/auth/confirm', { method: 'POST', body: { password } }));
  }

  function withPasskey() {
    setWaiting(true);
    void confirm(async () => {
      const options = await apiRequest<AdminPasskeyRequestOptions>('/v1/admin/auth/confirm/passkey/options', { method: 'POST' });
      return apiRequest<AdminConfirmed>('/v1/admin/auth/confirm/passkey', { method: 'POST', body: { credential: await getPasskey(options) } });
    });
  }

  return (
    <form className="grid gap-5" noValidate onSubmit={withPassword}>
      {passkey && (
        <div className="grid gap-4">
          <Button type="button" size="lg" gradient className="w-full max-sm:h-12" disabled={busy} onClick={withPasskey}>
            <Fingerprint aria-hidden="true" />
            {waiting ? t('totp.passkey.waiting') : t('fresh.passkey')}
          </Button>
          <div className="flex items-center gap-3 text-xs text-muted-foreground" aria-hidden="true">
            <span className="h-px flex-1 bg-border" />
            {t('fresh.or')}
            <span className="h-px flex-1 bg-border" />
          </div>
        </div>
      )}
      {/* The account a password manager offers the password of. */}
      <input type="text" name="username" autoComplete="username" value={me?.email ?? ''} readOnly hidden />
      <Field id={`${id}-password`} label={t('login.password')} error={error ? t(error) : undefined}>
        {(control) => (
          <Input {...control} type="password" dir="ltr" autoComplete="current-password" className="max-sm:h-12" value={password} readOnly={busy} onChange={(event) => setPassword(event.target.value)} />
        )}
      </Field>
      {problem && (
        <Alert variant="destructive">
          <TriangleAlert aria-hidden="true" />
          <AlertDescription>
            <Worded text={problem} />
          </AlertDescription>
        </Alert>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" disabled={busy} onClick={() => answerFresh(false)}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" variant={passkey ? 'outline' : 'default'} gradient={!passkey} disabled={busy}>
          {busy && !waiting ? t('totp.checking') : t('fresh.submit')}
        </Button>
      </DialogFooter>
    </form>
  );
}
