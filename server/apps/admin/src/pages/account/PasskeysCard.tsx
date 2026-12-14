import { ADMIN_PASSKEY_NAME_MAX, ADMIN_PASSKEYS_MAX, type AdminPasskey, type AdminPasskeyCreationOptions, type AdminPasskeyList } from '@app/shared';
import { Fingerprint, KeyRound, Pencil, Plus, Trash2, TriangleAlert } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { Field } from '@/components/form/Field';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHead } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { IconChip } from '@/components/ui/icon-chip';
import { Input } from '@/components/ui/input';
import type { MessageKey } from '@/i18n/messages';
import type { Wording } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { Worded } from '@/i18n/Worded';
import { apiRequest } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { asApiError, type ApiError } from '@/lib/http';
import { createPasskey, PasskeyCeremonyError, passkeysSupported, type CeremonyFailure } from '@/lib/passkeys';
import { problemText } from '@/lib/problemText';
import { queryClient, queryKeys, usePasskeys } from '@/lib/queries';
import { showToast } from '@/lib/toast';

const CEREMONY_TEXT: Readonly<Record<CeremonyFailure, MessageKey>> = {
  cancelled: 'security.passkeys.cancelled',
  exists: 'security.passkeys.exists',
  failed: 'security.passkeys.failed',
};

type Open = { kind: 'add' } | { kind: 'rename' | 'remove'; passkey: AdminPasskey };

function storeList(change: (items: AdminPasskey[]) => AdminPasskey[]): void {
  queryClient.setQueryData<AdminPasskeyList>(queryKeys.passkeys, (data) => (data ? { items: change(data.items) } : data));
}

/** A refusal at one field of the form (the API's JSON pointer). */
function at(error: ApiError, pointer: string): boolean {
  return error.errors.some((issue) => issue.pointer === pointer);
}

/**
 * The signed-in admin's passkeys: a second factor beside the authenticator
 * code, made in this browser. Adding and removing one asks for the current
 * password. Left out where the browser cannot use passkeys.
 */
export function PasskeysCard() {
  const { t, locale } = useI18n();
  const [supported] = useState(passkeysSupported);
  const passkeys = usePasskeys(supported);
  const [open, setOpen] = useState<Open | null>(null);
  if (!supported) return null;

  const items = passkeys.data?.items ?? [];
  const full = items.length >= ADMIN_PASSKEYS_MAX;
  const close = () => setOpen(null);
  return (
    <Card className="gap-0 py-0">
      <CardHead icon={Fingerprint} title={t('security.passkeys.title')} />
      <CardBody className="grid gap-4">
        <p className="text-sm leading-relaxed text-muted-foreground">{t('security.passkeys.body')}</p>
        {passkeys.isPending && <TableSkeleton rows={1} />}
        {passkeys.isError && <LoadError error={passkeys.error} onRetry={() => void passkeys.refetch()} />}
        {passkeys.data && items.length === 0 && <p className="rounded-xl border border-dashed px-4 py-3.5 text-sm text-muted-foreground">{t('security.passkeys.empty')}</p>}
        {items.length > 0 && (
          <ul className="divide-y rounded-xl border">
            {items.map((passkey) => (
              <li key={passkey.id} className="flex flex-wrap items-center gap-3 px-4 py-3.5">
                <IconChip icon={KeyRound} tone={passkey.thisDomain ? 'violet' : 'neutral'} />
                <div className="grid min-w-0 flex-1 gap-1">
                  <span className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                    <span className="truncate" dir="auto">
                      {passkey.name}
                    </span>
                    {passkey.backedUp && <Badge variant="info">{t('security.passkeys.synced')}</Badge>}
                    {!passkey.thisDomain && <Badge variant="warning">{t('security.passkeys.otherDomain')}</Badge>}
                  </span>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    <Worded
                      text={(say) =>
                        passkey.lastUsedAt
                          ? say('security.passkeys.meta', { added: formatDateTime(passkey.createdAt, locale), used: formatDateTime(passkey.lastUsedAt, locale) })
                          : say('security.passkeys.neverUsed', { added: formatDateTime(passkey.createdAt, locale) })
                      }
                    />
                  </span>
                </div>
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={() => setOpen({ kind: 'rename', passkey })}>
                    <Pencil aria-hidden="true" />
                    {t('security.passkeys.rename')}
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => setOpen({ kind: 'remove', passkey })}>
                    <Trash2 aria-hidden="true" />
                    {t('security.passkeys.remove')}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {items.some((passkey) => !passkey.thisDomain) && <p className="text-xs leading-relaxed text-muted-foreground">{t('security.passkeys.otherDomainNote')}</p>}
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" disabled={!passkeys.data || full} onClick={() => setOpen({ kind: 'add' })}>
            <Plus aria-hidden="true" />
            {t('security.passkeys.add')}
          </Button>
          {full && <span className="text-xs text-muted-foreground">{t('security.passkeys.max', { max: ADMIN_PASSKEYS_MAX })}</span>}
        </div>
      </CardBody>
      {open?.kind === 'add' && <AddPasskeyDialog onClose={close} />}
      {open?.kind === 'rename' && <RenamePasskeyDialog passkey={open.passkey} onClose={close} />}
      {open?.kind === 'remove' && <RemovePasskeyDialog passkey={open.passkey} onClose={close} />}
    </Card>
  );
}

function Problem({ text }: { text: Wording | null }) {
  if (!text) return null;
  return (
    <Alert variant="destructive">
      <TriangleAlert aria-hidden="true" />
      <AlertDescription>
        <Worded text={text} />
      </AlertDescription>
    </Alert>
  );
}

/** Name and current password, then the browser's ceremony, then the API keeps the new passkey. */
function AddPasskeyDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const id = useId();
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [attempted, setAttempted] = useState(false);
  const [wrongPassword, setWrongPassword] = useState(false);
  const [badName, setBadName] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useWording();

  async function submit(event: FormEvent) {
    event.preventDefault();
    setAttempted(true);
    setWrongPassword(false);
    setBadName(false);
    setProblem(null);
    if (name.trim() === '' || password === '') return;
    setBusy(true);
    try {
      const options = await apiRequest<AdminPasskeyCreationOptions>('/v1/admin/me/passkeys/options', { method: 'POST', body: { currentPassword: password } });
      const credential = await createPasskey(options);
      const added = await apiRequest<AdminPasskey>('/v1/admin/me/passkeys', { method: 'POST', body: { name: name.trim(), credential } });
      storeList((items) => [...items.filter((item) => item.id !== added.id), added]);
      showToast((t) => t('security.passkeys.added'));
      onClose();
    } catch (error) {
      if (error instanceof PasskeyCeremonyError) {
        const key = CEREMONY_TEXT[error.failure];
        setProblem((t) => t(key));
        return;
      }
      const failure = asApiError(error);
      if (at(failure, '/currentPassword')) setWrongPassword(true);
      else if (at(failure, '/name')) setBadName(true);
      else if (failure.reason === 'too_many') {
        setProblem((t) => t('security.passkeys.tooMany', { max: ADMIN_PASSKEYS_MAX }));
        void queryClient.invalidateQueries({ queryKey: queryKeys.passkeys });
      } else setProblem((t, lang) => problemText(failure, t, lang));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('security.passkeys.add')}</DialogTitle>
          <DialogDescription>{t('security.passkeys.add.body')}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-5" noValidate onSubmit={(event) => void submit(event)}>
          <fieldset disabled={busy} className="grid gap-5">
            <Field
              id={`${id}-name`}
              label={t('security.passkeys.name')}
              hint={t('security.passkeys.name.hint')}
              error={badName ? t('field.issue.invalid') : attempted && name.trim() === '' ? t('form.required') : undefined}
            >
              {(control) => <Input {...control} dir="auto" autoComplete="off" maxLength={ADMIN_PASSKEY_NAME_MAX} value={name} onChange={(event) => setName(event.target.value)} />}
            </Field>
            <Field
              id={`${id}-password`}
              label={t('security.password.current')}
              error={wrongPassword ? t('security.password.wrong') : attempted && password === '' ? t('form.required') : undefined}
            >
              {(control) => <Input {...control} type="password" dir="ltr" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} />}
            </Field>
          </fieldset>
          <Problem text={problem} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={busy}>
              <Fingerprint aria-hidden="true" />
              {busy ? t('totp.passkey.waiting') : t('common.continue')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RenamePasskeyDialog({ passkey, onClose }: { passkey: AdminPasskey; onClose: () => void }) {
  const { t } = useI18n();
  const id = useId();
  const [name, setName] = useState(passkey.name);
  const [attempted, setAttempted] = useState(false);
  const [badName, setBadName] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useWording();

  async function submit(event: FormEvent) {
    event.preventDefault();
    setAttempted(true);
    setBadName(false);
    setProblem(null);
    const next = name.trim();
    if (next === '') return;
    if (next === passkey.name) {
      onClose();
      return;
    }
    setBusy(true);
    try {
      const renamed = await apiRequest<AdminPasskey>(`/v1/admin/me/passkeys/${passkey.id}`, { method: 'PATCH', body: { name: next } });
      storeList((items) => items.map((item) => (item.id === renamed.id ? renamed : item)));
      showToast((t) => t('security.passkeys.renamed'));
      onClose();
    } catch (error) {
      const failure = asApiError(error);
      if (failure.status === 404) void queryClient.invalidateQueries({ queryKey: queryKeys.passkeys });
      if (at(failure, '/name')) setBadName(true);
      else setProblem((t, lang) => problemText(failure, t, lang));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('security.passkeys.rename.title')}</DialogTitle>
        </DialogHeader>
        <form className="grid gap-5" noValidate onSubmit={(event) => void submit(event)}>
          <Field
            id={`${id}-name`}
            label={t('security.passkeys.name')}
            error={badName ? t('field.issue.invalid') : attempted && name.trim() === '' ? t('form.required') : undefined}
          >
            {(control) => (
              <Input {...control} dir="auto" autoComplete="off" maxLength={ADMIN_PASSKEY_NAME_MAX} disabled={busy} value={name} onChange={(event) => setName(event.target.value)} />
            )}
          </Field>
          <Problem text={problem} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? t('common.saving') : t('form.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RemovePasskeyDialog({ passkey, onClose }: { passkey: AdminPasskey; onClose: () => void }) {
  const { t } = useI18n();
  const id = useId();
  const [password, setPassword] = useState('');
  const [attempted, setAttempted] = useState(false);
  const [wrongPassword, setWrongPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useWording();

  async function remove() {
    setAttempted(true);
    setWrongPassword(false);
    setProblem(null);
    if (password === '' || busy) return;
    setBusy(true);
    try {
      await apiRequest<undefined>(`/v1/admin/me/passkeys/${passkey.id}`, { method: 'DELETE', body: { currentPassword: password } });
      storeList((items) => items.filter((item) => item.id !== passkey.id));
      showToast((t) => t('security.passkeys.removed'));
      onClose();
    } catch (error) {
      const failure = asApiError(error);
      if (failure.status === 404) void queryClient.invalidateQueries({ queryKey: queryKeys.passkeys });
      if (at(failure, '/currentPassword')) setWrongPassword(true);
      else setProblem((t, lang) => problemText(failure, t, lang));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && !busy && onClose()}
      title={t('security.passkeys.remove.title', { name: passkey.name })}
      description={<p>{t('security.passkeys.remove.body')}</p>}
      confirmLabel={t('security.passkeys.remove')}
      destructive
      busy={busy}
      onConfirm={() => void remove()}
    >
      <form
        className="grid gap-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void remove();
        }}
      >
        <Field
          id={`${id}-password`}
          label={t('security.password.current')}
          error={wrongPassword ? t('security.password.wrong') : attempted && password === '' ? t('form.required') : undefined}
        >
          {(control) => (
            <Input {...control} type="password" dir="ltr" autoComplete="current-password" disabled={busy} value={password} onChange={(event) => setPassword(event.target.value)} />
          )}
        </Field>
        <Problem text={problem} />
      </form>
    </ConfirmDialog>
  );
}
