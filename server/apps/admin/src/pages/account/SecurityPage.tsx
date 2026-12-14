import { ADMIN_PASSWORD_MAX, ADMIN_PASSWORD_MIN } from '@app/shared';
import { KeyRound, LockKeyhole, LogOut, Monitor, MonitorSmartphone, ShieldCheck, TriangleAlert } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { Field } from '@/components/form/Field';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHead } from '@/components/ui/card';
import { IconChip } from '@/components/ui/icon-chip';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { Worded } from '@/i18n/Worded';
import { passwordProblem } from '@/lib/admins';
import { apiRequest } from '@/lib/api';
import { logout } from '@/lib/auth';
import { asApiError } from '@/lib/http';
import { formatDateTime } from '@/lib/format';
import { problemText } from '@/lib/problemText';
import { queryClient, queryKeys, useSessions, type AdminSession } from '@/lib/queries';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { PasskeysCard } from './PasskeysCard';

/**
 * `/me/security`: the signed-in admin's sessions (sign out one, or everywhere), their password and, once
 * the authenticator is set up and where the browser can use them, their passkeys.
 * While the API requires no second factor it says so first, and marks the sessions the password alone opened.
 */
export function SecurityPage() {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const sessions = useSessions();
  const [confirmAll, setConfirmAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  async function revoke(session: AdminSession) {
    setBusy(session.id);
    try {
      await apiRequest<undefined>(`/v1/admin/me/sessions/${session.id}`, { method: 'DELETE' });
      queryClient.setQueryData<{ items: AdminSession[] }>(queryKeys.sessions, (data) => (data ? { items: data.items.filter((item) => item.id !== session.id) } : data));
      showToast((t) => t('security.sessions.revoked'));
    } catch (error) {
      showToast((t, lang) => problemText(asApiError(error), t, lang), 'error');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader icon={ShieldCheck} title={t('account.security')} description={me ? <Worded text={(say) => say('security.intro', { email: me.email })} /> : undefined} />

      {me?.totpRequired === false && (
        <Alert variant="warning">
          <TriangleAlert aria-hidden="true" />
          <AlertTitle>{t('security.totpOff.title')}</AlertTitle>
          <AlertDescription>{t('security.totpOff.body')}</AlertDescription>
        </Alert>
      )}

      <Card className="gap-0 py-0">
        <CardHead icon={MonitorSmartphone} title={t('security.sessions.title')} />
        <CardBody className="grid gap-4">
          <p className="text-sm leading-relaxed text-muted-foreground">{t('security.sessions.body')}</p>
          {sessions.isPending && <TableSkeleton rows={2} />}
          {sessions.isError && <LoadError error={sessions.error} onRetry={() => void sessions.refetch()} />}
          {sessions.data && (
            <ul className="divide-y rounded-xl border">
              {sessions.data.items.map((session) => (
                <li key={session.id} className="flex flex-wrap items-center gap-3 px-4 py-3.5">
                  <IconChip icon={Monitor} tone={session.current ? 'violet' : 'neutral'} />
                  <div className="grid min-w-0 flex-1 gap-1">
                    <span className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                      {session.userAgent ? (
                        <span className="truncate" dir="ltr">
                          {summarizeAgent(session.userAgent)}
                        </span>
                      ) : (
                        <span className="truncate">{t('security.sessions.unknownDevice')}</span>
                      )}
                      {session.current && (
                        <Badge variant="success" dot>
                          {t('security.sessions.current')}
                        </Badge>
                      )}
                      {session.mfa === false && <Badge variant="warning">{t('security.sessions.noMfa')}</Badge>}
                    </span>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      <Worded
                        text={(say) => say('security.sessions.meta', { ip: session.ip ?? '—', seen: formatDateTime(session.refreshedAt, locale), since: formatDateTime(session.createdAt, locale) })}
                      />
                    </span>
                  </div>
                  {!session.current && (
                    <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => void revoke(session)}>
                      {busy === session.id ? t('common.saving') : t('security.sessions.revoke')}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <div>
            <Button variant="outline" onClick={() => setConfirmAll(true)}>
              <LogOut aria-hidden="true" className="rtl:-scale-x-100" />
              {t('security.sessions.all')}
            </Button>
          </div>
        </CardBody>
      </Card>

      <PasswordCard email={me?.email ?? ''} />

      {me?.totpEnabled === true && <PasskeysCard />}

      <ConfirmDialog
        open={confirmAll}
        onOpenChange={setConfirmAll}
        title={t('security.sessions.all.title')}
        description={<p>{t('security.sessions.all.body')}</p>}
        confirmLabel={t('security.sessions.all')}
        destructive
        onConfirm={() => void logout(true)}
      />
    </div>
  );
}

/** "Chrome on macOS" from a user agent, or the agent cut short. */
function summarizeAgent(agent: string): string {
  const has = (part: string) => agent.includes(part);
  const browser = has('Edg/') ? 'Edge' : has('Firefox/') ? 'Firefox' : has('Chrome/') ? 'Chrome' : has('Safari/') ? 'Safari' : null;
  const system = has('Windows') ? 'Windows' : has('Android') ? 'Android' : has('iPhone') || has('iPad') ? 'iOS' : has('Mac OS X') ? 'macOS' : has('Linux') ? 'Linux' : null;
  if (browser && system) return `${browser} · ${system}`;
  return agent.length > 60 ? `${agent.slice(0, 57)}…` : agent;
}

function PasswordCard({ email }: { email: string }) {
  const { t } = useI18n();
  const baseId = useId();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [attempted, setAttempted] = useState(false);
  const [notice, setNotice] = useWording();
  const [wrongCurrent, setWrongCurrent] = useState(false);
  const [saving, setSaving] = useState(false);
  const nextProblem = attempted ? passwordProblem(next, email) : null;
  const repeatProblem = attempted && repeat !== next ? 'security.password.mismatch' : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setAttempted(true);
    setNotice(null);
    setWrongCurrent(false);
    if (current === '' || passwordProblem(next, email) || repeat !== next) return;
    setSaving(true);
    try {
      await apiRequest<undefined>('/v1/admin/me/password', { method: 'PUT', body: { currentPassword: current, newPassword: next } });
      setCurrent('');
      setNext('');
      setRepeat('');
      setAttempted(false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.sessions });
      showToast((t) => t('security.password.saved'));
    } catch (error) {
      const failure = asApiError(error);
      if (failure.errors.some((issue) => issue.pointer === '/currentPassword')) setWrongCurrent(true);
      else setNotice((t, lang) => problemText(failure, t, lang));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="gap-0 py-0">
      <CardHead icon={LockKeyhole} title={t('security.password.title')} />
      <CardBody className="grid gap-4">
        <p className="text-sm leading-relaxed text-muted-foreground">{t('security.password.body')}</p>
        <form className="grid max-w-md gap-4" noValidate onSubmit={(event) => void submit(event)}>
          <fieldset disabled={saving} className="grid gap-4">
            <Field
              id={`${baseId}-current`}
              label={t('security.password.current')}
              error={wrongCurrent ? t('security.password.wrong') : attempted && current === '' ? t('form.required') : undefined}
            >
              {(control) => <Input {...control} type="password" dir="ltr" autoComplete="current-password" value={current} onChange={(event) => setCurrent(event.target.value)} />}
            </Field>
            <Field id={`${baseId}-new`} label={t('security.password.new')} hint={t('admins.password.rule')} error={nextProblem ? t(nextProblem, { min: ADMIN_PASSWORD_MIN, max: ADMIN_PASSWORD_MAX }) : undefined}>
              {(control) => <Input {...control} type="password" dir="ltr" autoComplete="new-password" value={next} onChange={(event) => setNext(event.target.value)} />}
            </Field>
            <Field id={`${baseId}-repeat`} label={t('security.password.repeat')} error={repeatProblem ? t(repeatProblem) : undefined}>
              {(control) => <Input {...control} type="password" dir="ltr" autoComplete="new-password" value={repeat} onChange={(event) => setRepeat(event.target.value)} />}
            </Field>
          </fieldset>
          {notice && (
            <Alert variant="destructive">
              <TriangleAlert aria-hidden="true" />
              <AlertDescription>
                <Worded text={notice} />
              </AlertDescription>
            </Alert>
          )}
          <div>
            <Button type="submit" gradient disabled={saving}>
              <KeyRound aria-hidden="true" />
              {saving ? t('common.saving') : t('security.password.save')}
            </Button>
          </div>
        </form>
      </CardBody>
    </Card>
  );
}
