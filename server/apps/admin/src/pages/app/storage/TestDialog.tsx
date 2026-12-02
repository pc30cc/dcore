import { STORAGE_REQUEST_ALTERED, type AdminStorageMember } from '@app/shared';
import { Check, Loader2, Power, TriangleAlert, X } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Field } from '@/components/form/Field';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { asApiError } from '@/lib/http';
import { fieldText, problemText } from '@/lib/problemText';
import { storageFormOf, storageFormProblems, updateBody } from '@/lib/storageForm';
import { refreshStoragePool, saveStorageMember, storageChanged, TEST_POLL_MS, TEST_WAIT_MS, testedSince, testStorageMember, useStoragePool } from '@/lib/storagePool';
import { formatMs } from '@/lib/system';
import { showToast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { CodeWord, Line, Problem } from './parts';
import { memberName } from './words';

type Phase = { kind: 'starting' } | { kind: 'waiting'; since: string; startedAt: number } | { kind: 'done' } | { kind: 'failed' };

/**
 * Runs a store's Test on open (the worker runs it; the dialog reads the pool
 * every 2 s until the store's last Test is newer than the request) and lists
 * its steps with a tick or a cross, their time and the failure's words. A
 * certificate the server does not trust can be pinned here: the owner pastes
 * the fingerprint their server shows (the one the Test saw is never shown),
 * which is saved and tested again. A step refused as `request_altered` (a CDN
 * or proxy that changes signed requests for image names, or answers them from
 * its cache after the store deleted the key) adds a line saying what to do: a
 * store's address is fixed once added, so a new store with the provider's
 * direct address replaces it (the deployment store's address is set in the
 * deployment). A store that is off and passed can be turned on from here.
 */
export function TestDialog({
  member: initial,
  onClose,
  onTurnOn,
  onCloseAutoFocus,
}: {
  member: AdminStorageMember;
  onClose: () => void;
  onTurnOn: (member: AdminStorageMember) => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const { t, locale } = useI18n();
  const id = useId();
  const [phase, setPhase] = useState<Phase>({ kind: 'starting' });
  const [notice, setNotice] = useWording();
  const [pin, setPin] = useState('');
  const [pinError, setPinError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const pool = useStoragePool({ poll: phase.kind === 'waiting' || phase.kind === 'starting' ? TEST_POLL_MS : false });
  const member = pool.data?.members.find((m) => m.id === initial.id) ?? initial;
  const started = useRef(false);
  const [now, setNow] = useState(() => Date.now());

  const start = useCallback(async () => {
    setNotice(null);
    setPhase({ kind: 'starting' });
    try {
      const { queuedAt } = await testStorageMember(initial.id);
      setPhase({ kind: 'waiting', since: queuedAt, startedAt: Date.now() });
    } catch (error) {
      setPhase({ kind: 'failed' });
      setNotice((t, lang) => problemText(asApiError(error), t, lang));
    }
  }, [initial.id, setNotice]);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void start();
  }, [start]);

  // The result arrives with a later read of the pool; a worker that never answers is said so after a while.
  const arrived = phase.kind === 'waiting' && testedSince(member, phase.since);
  useEffect(() => {
    if (arrived) setPhase({ kind: 'done' });
  }, [arrived]);
  useEffect(() => {
    if (phase.kind !== 'waiting') return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [phase.kind]);
  const late = phase.kind === 'waiting' && now - phase.startedAt > TEST_WAIT_MS;

  const test = phase.kind === 'done' ? member.lastTest : null;
  const untrusted = test?.steps.some((step) => !step.ok && step.code === 'cert_untrusted') ?? false;

  async function pinAndTest() {
    const form = storageFormOf(member);
    const next = { ...form, settings: { ...form.settings, tls: 'pin', certSha256: pin } };
    const problems = storageFormProblems(next, 'edit', { insecure: false });
    const problem = problems['settings/certSha256'];
    if (problem || !pin.trim()) {
      setPinError(t(problem?.key ?? 'form.required'));
      return;
    }
    setBusy(true);
    try {
      await saveStorageMember(member.id, updateBody(member, next));
      setPin('');
      setPinError(undefined);
      await start();
    } catch (error) {
      if (storageChanged(error)) {
        showToast((t) => t('storage.error.storage_changed'), 'error', 6_000);
        void refreshStoragePool();
        onClose();
        return;
      }
      const failure = asApiError(error);
      const field = failure.errors.find((issue) => issue.pointer.endsWith('certSha256'));
      if (field) setPinError(fieldText(field.code, t, field.pointer) ?? t('field.issue.invalid'));
      else setNotice((t, lang) => problemText(failure, t, lang));
    } finally {
      setBusy(false);
    }
  }

  const name = memberName(member, t);
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}>
        <DialogHeader>
          <DialogTitle>{t('storage.test.title', { name })}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4" aria-live="polite" aria-busy={phase.kind === 'waiting' || phase.kind === 'starting'}>
          {(phase.kind === 'waiting' || phase.kind === 'starting') && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              {t('storage.test.waiting')}
            </p>
          )}
          {late && <Line tone="amber">{t('storage.test.noAnswer')}</Line>}
          {test && (
            <>
              <Line tone={test.ok ? undefined : 'red'} icon={test.ok ? Check : X} className={test.ok ? 'bg-success-soft text-success' : undefined}>
                {t(test.ok ? 'storage.test.passed' : 'storage.test.failed')}
              </Line>
              <ol className="divide-y rounded-lg border">
                {test.steps.map((step) => {
                  // Other files in the bucket do not fail the Test, but they are no tick: turning on asks for an acknowledgement.
                  const warn = step.ok && step.step === 'dedicated' && test.dedicated === false;
                  return (
                  <li key={step.step} data-step={step.step} data-ok={step.ok} data-warn={warn || undefined} className="flex items-start gap-3 px-3.5 py-2.5 text-sm">
                    <span className={cn('mt-0.5 grid size-5 shrink-0 place-items-center rounded-full', warn ? 'bg-warning-soft text-warning' : step.ok ? 'bg-success-soft text-success' : 'bg-destructive-soft text-destructive')}>
                      {warn ? <TriangleAlert className="size-3.5" aria-hidden="true" /> : step.ok ? <Check className="size-3.5" aria-hidden="true" /> : <X className="size-3.5" aria-hidden="true" />}
                    </span>
                    <span className="grid min-w-0 flex-1 gap-0.5">
                      <span className="font-medium">{t(`storage.test.step.${step.step}`)}</span>
                      {warn && <span className="text-xs text-warning">{t('storage.error.not_dedicated')}</span>}
                      {step.code && (
                        <span className={step.ok ? 'text-xs text-muted-foreground' : 'text-xs text-destructive'}>
                          <CodeWord code={step.code} />
                        </span>
                      )}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{formatMs(step.ms, locale)}</span>
                  </li>
                  );
                })}
              </ol>
              {test.steps.some((step) => !step.ok && step.code === STORAGE_REQUEST_ALTERED) && (
                <Line tone="red">{t(member.role === 'primary' || member.source === 'env' ? 'storage.test.requestAlteredDeployment' : 'storage.test.requestAltered')}</Line>
              )}
              {test.rateCodes.length > 0 && <p className="text-xs text-muted-foreground">{t('storage.test.rateCodes', { codes: test.rateCodes.join(', ') })}</p>}
              {test.listMode === 'list' && <Line>{t('storage.test.listPlain')}</Line>}
            </>
          )}
          {untrusted && (
            <Field id={`${id}-pin`} label={t('storage.test.pin')} hint={t('storage.pin.where')} error={pinError}>
              {(control) => <Input {...control} dir="ltr" spellCheck={false} autoComplete="off" className="font-mono text-xs" value={pin} onChange={(event) => setPin(event.target.value)} />}
            </Field>
          )}
          <Problem text={notice} />
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            {t('common.close')}
          </Button>
          {untrusted ? (
            <Button type="button" disabled={busy} onClick={() => void pinAndTest()}>
              {t('storage.action.saveTest')}
            </Button>
          ) : (
            (phase.kind === 'done' || phase.kind === 'failed' || late) && (
              <Button type="button" variant={test?.ok && member.status === 'off' ? 'outline' : 'default'} disabled={busy} onClick={() => void start()}>
                {t('storage.test.again')}
              </Button>
            )
          )}
          {test?.ok && member.status === 'off' && (
            <Button type="button" onClick={() => onTurnOn(member)}>
              <Power aria-hidden="true" />
              {t('storage.action.on')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
