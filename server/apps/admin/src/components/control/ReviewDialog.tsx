import { controlOf, controlProblem, CONTROL_NOTE_MAX, ownValue, type AdminControl, type AdminControlChange, type ControlId } from '@app/shared';
import { ArrowRight, TriangleAlert, Undo2 } from 'lucide-react';
import { useId, useState } from 'react';
import { useNavigate } from 'react-router';
import { Field } from '@/components/form/Field';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { Worded } from '@/i18n/Worded';
import { useNow } from '@/lib/clock';
import { changesOf, CONTROLS_KEY, dropDraft, publishControls, type ControlDraft } from '@/lib/controls';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { showToast } from '@/lib/toast';
import { endOf, type Ending } from './ending';
import { EndPicker } from './EndPicker';
import { controlIcons } from './icons';
import { problemWords } from './problems';
import { wayBack } from './undo';
import { controlTitle, screenName, valueText } from './words';

/**
 * The look at everything that was changed before it goes out: each control
 * with what the phones follow now and what they shall, each with a way to
 * take it out again. A control that changes the app for everybody at once
 * wants to be agreed to. One write, all or none: what the API refuses is
 * said at its row and nothing is kept; when somebody else saved one of them
 * meanwhile, their value is read again and shown beside ours. A switch may
 * take a time after which it goes back by itself, and the whole a name to
 * find it by in the history; once out, one press takes it back.
 */
export function ReviewDialog({ open, onOpenChange, items, draft }: { open: boolean; onOpenChange: (open: boolean) => void; items: readonly AdminControl[]; draft: ControlDraft }) {
  const { t, locale } = useI18n();
  const baseId = useId();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [note, setNote] = useState('');
  const [ends, setEnds] = useState<ReadonlyMap<ControlId, Ending>>(new Map());
  const [notice, setNotice] = useWording();
  const [refused, setRefused] = useState<ControlId | null>(null);

  const changes = changesOf(items, draft);
  const byId = new Map(items.map((item) => [item.id, item]));
  const problems = new Map(changes.flatMap(({ id, value }) => {
    const problem = value === null ? null : controlProblem(id, value);
    return problem ? [[id, problem] as const] : [];
  }));
  const asks = changes.filter(({ id }) => controlOf(id).ask === true);
  const later = changes.some(({ id }) => controlOf(id).takes === 'later');
  // An end that was still to come when it was chosen can pass while the dialog is open.
  const nowMs = useNow(ends.size > 0);
  const unended = changes.some(({ id }) => typeof endOf(ends.get(id) ?? { mode: 'always' }, nowMs) === 'string');

  function close() {
    onOpenChange(false);
    setAgreed(false);
    setNote('');
    setEnds(new Map());
    setNotice(null);
    setRefused(null);
  }

  async function publish(wanted: readonly AdminControlChange[]) {
    const sent = wanted.map((change): AdminControlChange => {
      const end = change.value === null ? null : endOf(ends.get(change.id) ?? { mode: 'always' }, Date.now());
      return typeof end === 'number' ? { ...change, until: new Date(end).toISOString() } : change;
    });
    setBusy(true);
    setNotice(null);
    setRefused(null);
    try {
      const change = await publishControls(sent, note);
      showToast((t) => t(later ? 'controls.published.later' : 'controls.published', { n: sent.length }), 'success', undefined, wayBack(change, sent.map(({ id }) => id), () => void navigate('/control/changes')));
      close();
    } catch (error) {
      const failure = asApiError(error);
      if (failure.code === 'conflict') void queryClient.invalidateQueries({ queryKey: CONTROLS_KEY });
      const at = failure.errors?.map((it) => /^\/changes\/(\d+)\//.exec(it.pointer)?.[1]).find((it) => it !== undefined);
      const id = at === undefined ? undefined : sent[Number(at)]?.id;
      if (id !== undefined) setRefused(id);
      setNotice(failure.reason === 'settings_changed' ? (t) => t('controls.conflict') : id === undefined ? (t, lang) => problemText(failure, t, lang) : (t) => t('controls.refused', { name: controlTitle(t, id) }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open && changes.length > 0} onOpenChange={(next) => (next ? onOpenChange(true) : !busy && close())}>
      <DialogContent className="gap-4">
        <DialogHeader>
          <DialogTitle>{t('controls.review.title')}</DialogTitle>
          <DialogDescription>{t(later ? 'controls.review.later' : 'controls.review.now')}</DialogDescription>
        </DialogHeader>

        <ul className="-mx-6 grid max-h-[min(24rem,48dvh)] divide-y overflow-y-auto border-y">
          {changes.map(({ id, value }) => {
            const Icon = controlIcons[id];
            const problem = problems.get(id);
            const wrong = problem !== undefined || refused === id;
            return (
              <li key={id} className="flex items-start gap-3 px-6 py-3" data-refused={wrong ? '' : undefined}>
                <span aria-hidden="true" className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-secondary text-secondary-foreground [&_svg]:size-4">
                  <Icon strokeWidth={1.75} />
                </span>
                <div className="grid min-w-0 flex-1 gap-0.5">
                  <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
                    <span className="font-semibold">{controlTitle(t, id)}</span>
                    <span className="text-xs text-muted-foreground">{screenName(t, controlOf(id).screen)}</span>
                  </p>
                  <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[0.8125rem] leading-[1.7]">
                    <span className="text-muted-foreground">{valueText(t, locale, id, byId.get(id)?.value ?? null)}</span>
                    <ArrowRight className="size-3.5 shrink-0 text-muted-foreground rtl:-scale-x-100" aria-label={t('controls.becomes')} />
                    <span className="font-semibold text-primary">{value === null ? t('controls.back', { value: valueText(t, locale, id, ownValue(id)) }) : valueText(t, locale, id, value)}</span>
                  </p>
                  {problem !== undefined && <p className="text-[0.8125rem] leading-[1.7] font-medium text-destructive">{problemWords(t, locale, id, problem)}</p>}
                  {controlOf(id).kind === 'switch' && value !== null && <EndPicker id={id} value={ends.get(id) ?? { mode: 'always' }} nowMs={nowMs} disabled={busy} onChange={(end) => setEnds(new Map(ends).set(id, end))} />}
                </div>
                <Button type="button" variant="ghost" size="icon" disabled={busy} onClick={() => dropDraft([id])} aria-label={t('controls.review.take', { name: controlTitle(t, id) })} title={t('controls.review.takeShort')}>
                  <Undo2 className="rtl:-scale-x-100" aria-hidden="true" />
                </Button>
              </li>
            );
          })}
        </ul>

        <Field id={`${baseId}-note`} label={t('controls.review.note')} hint={t('controls.review.note.hint')}>
          {(control) => <Input {...control} dir="auto" autoComplete="off" maxLength={CONTROL_NOTE_MAX} disabled={busy} value={note} onChange={(event) => setNote(event.target.value)} />}
        </Field>

        {notice && (
          <Alert variant="destructive">
            <TriangleAlert aria-hidden="true" />
            <AlertDescription>
              <Worded text={notice} />
            </AlertDescription>
          </Alert>
        )}

        {asks.length > 0 && (
          <label htmlFor={`${baseId}-agreed`} className="flex cursor-pointer items-start gap-3 rounded-xl bg-warning-soft px-4 py-3 text-sm leading-relaxed font-medium text-warning">
            <input id={`${baseId}-agreed`} type="checkbox" checked={agreed} disabled={busy} onChange={(event) => setAgreed(event.target.checked)} className="mt-1 size-4 shrink-0 accent-[var(--warning)]" />
            {t('controls.review.ask', { name: controlTitle(t, asks[0]!.id) })}
          </label>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={close}>
            {t('controls.review.close')}
          </Button>
          <Button type="button" gradient disabled={busy || problems.size > 0 || unended || (asks.length > 0 && !agreed)} onClick={() => void publish(changes)}>
            {busy ? t('controls.review.busy') : t('controls.review.publish')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
