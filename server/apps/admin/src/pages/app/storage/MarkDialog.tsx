import type { AdminStorageMember } from '@app/shared';
import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { markStorageMember, refreshStoragePool, storageChanged } from '@/lib/storagePool';
import { showToast } from '@/lib/toast';
import { Problem, TypedName } from './parts';
import { memberName } from './words';

/**
 * Writes a new identity mark for a store whose Test found its mark missing:
 * only when the owner knows it is the same place (new keys or settings must
 * first pass a Test with the old mark), with the typed name.
 */
export function MarkDialog({ member, onClose, onCloseAutoFocus }: { member: AdminStorageMember; onClose: () => void; onCloseAutoFocus?: (event: Event) => void }) {
  const { t } = useI18n();
  const [typed, setTyped] = useState('');
  const [mismatch, setMismatch] = useState(false);
  const [notice, setNotice] = useWording();
  const [busy, setBusy] = useState(false);
  const name = memberName(member, t);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (typed !== member.name) {
      setMismatch(true);
      return;
    }
    setBusy(true);
    try {
      await markStorageMember(member.id, { baseVersion: member.version, confirmName: typed });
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
          <DialogTitle>{t('storage.mark.title', { name })}</DialogTitle>
          <DialogDescription>{t('storage.mark.effect')}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={(event) => void submit(event)} noValidate autoComplete="off">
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
            <Button type="submit" disabled={busy || typed.trim() === ''}>
              {t('storage.action.mark')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
