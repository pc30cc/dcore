import type { OriginsAdminView } from '@app/shared';
import { CircleCheck, FileKey2, Globe, KeyRound, Save, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useId, useState } from 'react';
import { PageHeader } from '@/components/layout/PageHeader';
import { TableSkeleton } from '@/components/QueryState';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHead } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import type { Wording } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import type { MessageKey } from '@/i18n/messages';
import { Worded } from '@/i18n/Worded';
import { ApiError, apiRequest } from '@/lib/api';
import { unbreakable } from '@/lib/format';
import { checkForm, formOf, hostsFields, problemsOf, requestOf, type FieldProblem, type HostsField, type HostsForm } from '@/lib/hosts';
import { fieldText, problemText } from '@/lib/problemText';
import { onSessionChange } from '@/lib/session';
import { cn } from '@/lib/utils';

const FIELD_LABEL: Record<HostsField, MessageKey> = {
  api: 'hosts.role.api',
  realtime: 'hosts.role.realtime',
  rtc: 'hosts.role.rtc',
  cdn: 'hosts.role.cdn',
  web: 'hosts.role.web',
  bootstrap: 'hosts.role.bootstrap',
};

type Load = { state: 'loading' } | { state: 'ready'; view: OriginsAdminView } | { state: 'failed'; error: ApiError };

function asApiError(error: unknown): ApiError {
  return error instanceof ApiError ? error : new ApiError(0, 'unexpected', error instanceof Error ? error.message : String(error));
}

/**
 * The hosts apps are sent to (the signed origins document): the API,
 * realtime, call signalling, the CDN and the website, in order of
 * preference, and where the published copies are. A save raises the
 * document's version; apps pick it up without an update.
 */
export function HostsPage() {
  const { t, locale } = useI18n();
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [form, setForm] = useState<HostsForm | null>(null);
  const [problems, setProblems] = useState<FieldProblem[]>([]);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'saved' | 'error'; text: Wording } | null>(null);
  const baseId = useId();

  // State changes only in the request's callbacks (never synchronously in the effect below).
  const refresh = useCallback(
    (signal?: AbortSignal): Promise<void> =>
      apiRequest<OriginsAdminView>('/v1/admin/origins', { signal }).then(
        (view) => {
          setLoad({ state: 'ready', view });
          setForm(formOf(view));
          setProblems([]);
        },
        (error: unknown) => {
          if (error instanceof DOMException && error.name === 'AbortError') return;
          setLoad({ state: 'failed', error: asApiError(error) });
        },
      ),
    [],
  );

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    const off = onSessionChange(() => void refresh());
    return () => {
      controller.abort();
      off();
    };
  }, [refresh]);

  // Kept whole on one line inside the sentence (its spaces are non-breaking).
  const date = (iso: string) => unbreakable(new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)));

  async function save() {
    if (!form || load.state !== 'ready') return;
    const found = checkForm(form);
    setProblems(found);
    setNotice(null);
    if (found.length > 0) return;
    setSaving(true);
    try {
      const view = await apiRequest<OriginsAdminView>('/v1/admin/origins', { method: 'PUT', body: requestOf(form, load.view.version) });
      setLoad({ state: 'ready', view });
      setForm(formOf(view));
      setNotice({ kind: 'saved', text: (t) => t('hosts.saved', { version: view.version }) });
    } catch (error) {
      const failure = asApiError(error);
      if (failure.code === 'field_invalid') setProblems(problemsOf(failure.errors));
      setNotice({ kind: 'error', text: failure.code === 'field_invalid' ? (t) => t('hosts.form.invalid') : (t, lang) => problemText(failure, t, lang) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader icon={Globe} title={t('nav.hosts')} description={t('hosts.intro')} />

      {load.state === 'loading' && (
        <Card className="gap-0 py-0" aria-busy="true">
          <p className="sr-only">{t('hosts.loading')}</p>
          <TableSkeleton rows={3} />
        </Card>
      )}

      {load.state === 'failed' && (
        <Alert variant={load.error.status === 401 ? 'default' : 'destructive'}>
          <TriangleAlert aria-hidden="true" />
          <AlertTitle>{load.error.status === 401 ? t('hosts.signIn.title') : t('hosts.loadFailed')}</AlertTitle>
          <AlertDescription>{load.error.status === 401 ? t('hosts.signIn.body') : <Worded text={(t, lang) => problemText(load.error, t, lang)} />}</AlertDescription>
        </Alert>
      )}

      {load.state === 'ready' && form && (
        <>
          <Card className="gap-0 py-0">
            <CardHead
              icon={FileKey2}
              title={t('hosts.status.title')}
              actions={
                load.view.document ? (
                  <Badge variant="success" dot>
                    {t('hosts.status.versionShort', { version: load.view.document.version })}
                  </Badge>
                ) : undefined
              }
            />
            <CardBody className="grid gap-4 text-sm">
              <p className="text-secondary-foreground">{load.view.saved ? t('hosts.status.saved', { version: load.view.version }) : t('hosts.status.defaults')}</p>
              {load.view.document ? (
                <p className="flex items-start gap-2.5 rounded-lg border bg-muted/50 px-3.5 py-2.5 leading-relaxed">
                  <CircleCheck className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
                  <span>{t('hosts.status.document', { version: load.view.document.version, issued: date(load.view.document.issuedAt), expires: date(load.view.document.expiresAt) })}</span>
                </p>
              ) : (
                <Alert variant="warning">
                  <TriangleAlert aria-hidden="true" />
                  <AlertDescription>{t('hosts.status.noKey')}</AlertDescription>
                </Alert>
              )}
              {load.view.signing.configured && (
                <div className="grid gap-1.5">
                  <p className="flex items-center gap-2 text-muted-foreground">
                    <KeyRound className="size-3.5 shrink-0" aria-hidden="true" />
                    {t('hosts.status.key', { kid: load.view.signing.kid ?? '' })}
                  </p>
                  <code dir="ltr" className="block rounded-lg bg-muted px-3 py-2 font-mono text-xs break-all text-secondary-foreground ring-1 ring-border ring-inset">
                    {load.view.signing.publicKey}
                  </code>
                </div>
              )}
              {load.view.signing.trusted === false && (
                <Alert variant="destructive">
                  <TriangleAlert aria-hidden="true" />
                  <AlertDescription>{t('hosts.status.untrusted')}</AlertDescription>
                </Alert>
              )}
            </CardBody>
          </Card>

          <Card className="gap-0 overflow-hidden py-0">
            <CardHead icon={Globe} title={t('hosts.form.title')} />
            <CardBody className="grid gap-5">
              <p className="text-sm leading-relaxed text-muted-foreground">{t('hosts.form.help')}</p>
              {hostsFields.map((field) => {
                const id = `${baseId}-${field}`;
                const own = problems.filter((problem) => problem.field === field);
                return (
                  <div key={field} className="grid gap-2">
                    <Label htmlFor={id}>{t(FIELD_LABEL[field])}</Label>
                    <Textarea
                      id={id}
                      dir="ltr"
                      rows={field === 'api' || field === 'bootstrap' ? 3 : 2}
                      spellCheck={false}
                      aria-invalid={own.length > 0}
                      aria-describedby={own.length > 0 ? `${id}-problems` : undefined}
                      value={form.lines[field]}
                      onChange={(event) => setForm({ ...form, lines: { ...form.lines, [field]: event.target.value } })}
                      className="font-mono text-[0.8125rem] leading-relaxed"
                    />
                    {own.length > 0 && (
                      <ul id={`${id}-problems`} className="grid gap-1 text-sm text-destructive">
                        {own.map((problem, index) => (
                          <li key={index}>
                            <Worded
                              text={(t) => {
                                const message = fieldText(problem.code, t, problem.field === 'bootstrap' ? '/bootstrap' : `/hosts/${problem.field}`) ?? t('field.issue.invalid');
                                return problem.line ? t('hosts.form.entry', { entry: problem.line, message }) : message;
                              }}
                            />
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })}
              <label
                className={cn(
                  'flex cursor-pointer items-center gap-3 rounded-lg border px-4 py-3 text-sm font-medium transition-colors',
                  form.allowIpHosts ? 'border-primary-line bg-primary-soft' : 'bg-card hover:border-border-strong',
                )}
              >
                <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={form.allowIpHosts} onChange={(event) => setForm({ ...form, allowIpHosts: event.target.checked })} />
                {t('hosts.form.allowIp')}
              </label>
              {notice && (
                <Alert variant={notice.kind === 'saved' ? 'success' : 'destructive'}>
                  {notice.kind === 'saved' ? <CircleCheck aria-hidden="true" /> : <TriangleAlert aria-hidden="true" />}
                  <AlertDescription>
                    <Worded text={notice.text} />
                  </AlertDescription>
                </Alert>
              )}
            </CardBody>
            <div data-slot="card-footer" className="flex flex-wrap items-center gap-2 border-t bg-muted/40 px-5 py-3">
              <Button gradient onClick={() => void save()} disabled={saving}>
                <Save aria-hidden="true" />
                {saving ? t('hosts.form.saving') : t('hosts.form.save')}
              </Button>
              <Button
                variant="outline"
                disabled={saving}
                onClick={() => setForm(formOf({ hosts: load.view.defaults.hosts, bootstrap: load.view.defaults.bootstrap, allowIpHosts: false }))}
              >
                {t('hosts.form.defaults')}
              </Button>
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
