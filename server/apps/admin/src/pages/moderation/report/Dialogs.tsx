import type { AdminHoldAndFile, AdminReportDetail, FilingAuthority, ReportResolution } from '@app/shared';
import { useId, useState, type FormEvent } from 'react';
import { Field } from '@/components/form/Field';
import { NOTE_MAX } from '@/components/moderation/ActionDialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { apiRequest } from '@/lib/api';
import { asApiError } from '@/lib/http';
import { filingAuthorities } from '@/lib/moderation';
import { problemText } from '@/lib/problemText';
import { whomOf, whoOf } from '@/lib/reports';
import { showToast } from '@/lib/toast';
import { ChoiceList } from '../ChoiceList';
import type { ReportPress } from './Decisions';

/** The ways a complaint ends besides the four answers: with something done elsewhere, or without anything. */
const DONE: readonly ReportResolution[] = ['content_removed', 'other_action'];
const NOTHING: readonly ReportResolution[] = ['not_enough_evidence', 'duplicate', 'other'];

/** Closing it another way: what the one who complained hears stands under each. `also`: how many more close with it. */
export function CloseDialog({ report, also, onSend, onClose }: { report: AdminReportDetail; also: number; onSend: (press: ReportPress) => void; onClose: () => void }) {
  const { t } = useI18n();
  const id = useId();
  const [resolution, setResolution] = useState<ReportResolution | null>(null);
  const [note, setNote] = useState('');
  const [missing, setMissing] = useState(false);
  const who = whoOf(t, report);
  const hears = (way: ReportResolution) => (report.reporter === null ? undefined : way === 'duplicate' ? t('report.tell.nobody') : t(DONE.includes(way) ? 'report.tell.actioned' : 'report.tell.reviewed', { who }));

  function submit(event: FormEvent) {
    event.preventDefault();
    if (resolution === null) return setMissing(true);
    onSend({
      path: DONE.includes(resolution) ? 'resolve' : 'dismiss',
      body: { resolution, ...(note.trim() ? { note: note.trim() } : {}) },
      text: (t) => t('queue.did.report.nothing', { name: whomOf(t, report) }),
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('report.close.title')}</DialogTitle>
          {also > 0 && <DialogDescription>{t('report.close.also', { n: also })}</DialogDescription>}
        </DialogHeader>
        <form className="grid gap-5" onSubmit={submit} noValidate>
          <ChoiceList
            label={t('report.close.how')}
            value={resolution}
            options={[...DONE, ...NOTHING].map((way) => ({ value: way, label: t(`resolution.${way}` as MessageKey), hint: hears(way) }))}
            error={missing ? t('form.required') : undefined}
            onChange={(way) => {
              setResolution(way);
              setMissing(false);
            }}
          />
          <Field id={`${id}-note`} label={t('report.note')} optional={t('form.optional')}>
            {(control) => <Textarea {...control} dir="auto" rows={2} maxLength={NOTE_MAX} value={note} onChange={(event) => setNote(event.target.value)} />}
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit">{t('report.close.submit')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Writing down that an authority was told: which one, and the case number it gave. Everything of the complaint is kept from then on. */
export function AuthorityDialog({ report, onDone, onClose }: { report: AdminReportDetail; onDone: () => void; onClose: () => void }) {
  const { t } = useI18n();
  const id = useId();
  const [authority, setAuthority] = useState<FilingAuthority | null>(report.reason === 'child_safety' ? 'ncmec' : null);
  const [reference, setReference] = useState('');
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (authority === null) return setMissing(true);
    if (busy) return;
    setBusy(true);
    try {
      await apiRequest<AdminHoldAndFile>(`/v1/admin/reports/${report.id}/hold-and-file`, { method: 'POST', body: { authority, ...(reference.trim() ? { externalRef: reference.trim() } : {}) } });
      showToast((t) => t('report.filedToast'));
      onDone();
    } catch (error) {
      const failure = asApiError(error);
      showToast((t, locale) => problemText(failure, t, locale), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('report.authorityTold')}</DialogTitle>
          <DialogDescription>{t('report.authorityTold.hint')}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-5" onSubmit={(event) => void submit(event)} noValidate>
          <ChoiceList
            label={t('report.authority')}
            value={authority}
            options={filingAuthorities.map((value) => ({ value, label: t(`authority.${value}` as MessageKey) }))}
            error={missing ? t('form.required') : undefined}
            onChange={(value) => {
              setAuthority(value);
              setMissing(false);
            }}
          />
          <Field id={`${id}-ref`} label={t('report.caseNumber')} optional={t('form.optional')}>
            {(control) => <Input {...control} dir="auto" maxLength={200} value={reference} onChange={(event) => setReference(event.target.value)} autoComplete="off" />}
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? t('common.saving') : t('report.authorityTold.submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
