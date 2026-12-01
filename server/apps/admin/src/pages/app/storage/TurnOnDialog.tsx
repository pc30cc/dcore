import type { AdminStorageMember } from '@app/shared';
import { useId, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { firstCopyRange } from '@/lib/storageForm';
import { refreshStoragePool, setStorageMemberState, storageChanged } from '@/lib/storagePool';
import { showToast } from '@/lib/toast';
import { Problem, TypedName } from './parts';
import { formatLongSpan, memberName } from './words';

/**
 * Turns a store on: the effect in one sentence, the first copy's expected
 * length as a range (from the Test's measured times, at the store's
 * transfers at once and at the most it may take), the acknowledgement when
 * the Test found other files in the bucket, and the typed name.
 */
export function TurnOnDialog({
  member,
  photoEstimate,
  onClose,
  onCloseAutoFocus,
}: {
  member: AdminStorageMember;
  photoEstimate: number;
  onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const { t, locale } = useI18n();
  const id = useId();
  const [typed, setTyped] = useState('');
  const [ack, setAck] = useState(false);
  const [mismatch, setMismatch] = useState(false);
  const [notice, setNotice] = useWording();
  const [busy, setBusy] = useState(false);
  const name = memberName(member, t);
  const range = firstCopyRange(member, photoEstimate);
  const notDedicated = member.lastTest?.dedicated === false;
  const span = (seconds: number) => formatLongSpan(seconds, locale);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (typed !== member.name) {
      setMismatch(true);
      return;
    }
    setBusy(true);
    try {
      await setStorageMemberState(member.id, { baseVersion: member.version, enabled: true, confirmName: typed, ...(notDedicated && ack ? { notDedicatedAck: true as const } : {}) });
      showToast((t) => t('common.saved'));
      onClose();
    } catch (error) {
      if (storageChanged(error)) {
        showToast((t) => t('storage.error.storage_changed'), 'error', 6_000);
        void refreshStoragePool();
        onClose();
        return;
      }
      setNotice((t, lang) => problemText(asApiError(error), t, lang));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}>
        <DialogHeader>
          <DialogTitle>{t('storage.on.title', { name })}</DialogTitle>
          <DialogDescription>{t('storage.on.effect', { name })}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={(event) => void submit(event)} noValidate autoComplete="off">
          {range && range.objects > 0 && (
            <div className="grid gap-1 rounded-lg border bg-muted/50 px-3.5 py-3 text-sm" data-slot="estimate">
              <p className="font-medium">{t('storage.on.duration', { low: span(range.now[0]), high: span(range.now[1]) })}</p>
              {range.maxConcurrency > range.concurrency && (
                <>
                  <p className="text-muted-foreground">{t('storage.on.durationMax', { count: range.maxConcurrency, low: span(range.max[0]), high: span(range.max[1]) })}</p>
                  <p className="text-xs text-muted-foreground">{t('storage.on.raise')}</p>
                </>
              )}
            </div>
          )}
          {notDedicated && (
            <label htmlFor={`${id}-ack`} className="flex items-start gap-3 rounded-lg border border-warning/40 bg-warning-soft px-3.5 py-3 text-sm text-warning">
              <input id={`${id}-ack`} type="checkbox" className="mt-0.5 size-4 accent-current" checked={ack} onChange={(event) => setAck(event.target.checked)} />
              <span>{t('storage.on.notDedicated')}</span>
            </label>
          )}
          <TypedName
            name={member.name}
            value={typed}
            invalid={mismatch}
            onChange={(value) => {
              setTyped(value);
              setMismatch(false);
            }}
          />
          <Problem text={notice} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={busy || typed.trim() === '' || (notDedicated && !ack)}>
              {t('storage.action.on')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
