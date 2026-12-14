import type { AdminStorageMember, StorageRemoveBlock, StorageRemoveMode } from '@app/shared';
import { useId, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { Worded } from '@/i18n/Worded';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { refreshStoragePool, removeStorageMember, storageChanged } from '@/lib/storagePool';
import { showToast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { Line, Problem, TypedName } from './parts';
import { memberName, removesAtOnce } from './words';

type Option = { mode: StorageRemoveMode; label: MessageKey; block: StorageRemoveBlock | null };

/**
 * Removes a store, by one of the ways its state allows (each one not offered
 * now says why): "Empty and remove" deletes its copies first (photos under a
 * legal hold wait); "Abandon" gives up a store that has failed for 14 days,
 * with the copies it may keep said plainly (an encrypted store's key is
 * destroyed; a plain one's copies stay readable). An old deployment store is
 * confirmed wiped, or the same store under another spelling, once the held
 * check passed. A store never turned on (and owing no delete) is removed at
 * once, reachable or not: nothing was ever copied there, only its Test's
 * mark and probes may be left. Every way takes the typed name. Database
 * backup copies there go with an emptied store and may stay on an abandoned
 * one (each says so).
 */
export function RemoveDialog({
  member,
  initialMode,
  backupKeepDays,
  onClose,
  onCloseAutoFocus,
}: {
  member: AdminStorageMember;
  initialMode?: StorageRemoveMode | undefined;
  backupKeepDays: number;
  onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const retired = member.role === 'retired';
  const direct = initialMode === undefined && removesAtOnce(member);
  const options: Option[] = direct
    ? [{ mode: 'never_on', label: 'storage.action.remove', block: null }]
    : retired
    ? [
        { mode: 'wiped', label: 'storage.remove.wiped', block: member.remove.wiped },
        { mode: 'same_store', label: 'storage.remove.sameStore', block: member.remove.sameStore },
      ]
    : member.status === 'abandoned'
      ? // Abandoned already: only emptying it, once it answers again, is left.
        [{ mode: 'empty', label: 'storage.remove.empty', block: member.remove.empty }]
      : [
          { mode: 'empty', label: 'storage.remove.empty', block: member.remove.empty },
          { mode: 'abandon', label: 'storage.remove.abandon', block: member.remove.abandon },
        ];
  const firstOpen = options.find((o) => o.mode === initialMode && o.block === null) ?? options.find((o) => o.block === null) ?? options[0]!;
  const [mode, setMode] = useState<StorageRemoveMode>(firstOpen.mode);
  const [typed, setTyped] = useState('');
  const [mismatch, setMismatch] = useState(false);
  const [copiesMayStay, setCopiesMayStay] = useState(false);
  const [heldChecked, setHeldChecked] = useState(false);
  const [notice, setNotice] = useWording();
  const [busy, setBusy] = useState(false);
  const name = memberName(member, t);
  const held = member.pendingDeletes?.held ?? 0;
  // Database backup copies it holds or still takes: emptied with it, or left there when it is abandoned.
  const backupCopies = member.backups?.on === true || (member.backups?.copies ?? 0) > 0;
  const chosen = options.find((o) => o.mode === mode)!;
  const needsAck = mode === 'abandon' && !copiesMayStay;
  const needsHeld = retired && held > 0 && !heldChecked;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || chosen.block !== null) return;
    if (typed !== member.name) {
      setMismatch(true);
      return;
    }
    setBusy(true);
    try {
      await removeStorageMember(member.id, {
        baseVersion: member.version,
        confirmName: typed,
        mode,
        ...(mode === 'abandon' && copiesMayStay ? { copiesMayStay: true as const } : {}),
        ...(retired && held > 0 && heldChecked ? { heldChecked: true as const } : {}),
      });
      showToast((t) => t('common.saved'));
      onClose();
    } catch (error) {
      if (storageChanged(error)) {
        showToast((t) => t('storage.error.storage_changed'), 'error', 6_000);
        void refreshStoragePool();
        onClose();
        return;
      }
      const problem = asApiError(error);
      // A store never turned on is held by a Test or a check here more often than by a sync.
      if (direct && problem.code === 'conflict' && problem.reason === 'walk_running') setNotice((t) => t('storage.remove.neverOnBusy'));
      else setNotice((t, lang) => problemText(problem, t, lang));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}>
        <DialogHeader>
          <DialogTitle>{t('storage.remove.title', { name })}</DialogTitle>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={(event) => void submit(event)} noValidate autoComplete="off">
          {direct ? (
            <div className="grid gap-2" data-slot="remove-at-once">
              <p className="text-sm">{t('storage.remove.neverOn')}</p>
              <Line>{t('storage.remove.neverOnMark')}</Line>
            </div>
          ) : (
            <fieldset className="grid gap-2">
              <legend className="sr-only">{t('storage.remove.title', { name })}</legend>
              {options.map((option) => (
                <label
                  key={option.mode}
                  className={cn(
                    'grid gap-1 rounded-lg border px-3.5 py-3 text-sm has-[:focus-visible]:shadow-[0_0_0_2px_var(--focus-gap),0_0_0_4px_var(--ring)]',
                    option.block !== null ? 'cursor-not-allowed bg-muted/50 text-muted-foreground' : mode === option.mode ? 'cursor-pointer border-primary-line bg-primary-soft' : 'cursor-pointer bg-card',
                  )}
                >
                  <span className="flex items-center gap-2.5 font-medium">
                    <input type="radio" name={`${id}-mode`} value={option.mode} checked={mode === option.mode} disabled={option.block !== null} onChange={() => setMode(option.mode)} className="size-4 accent-[var(--primary)]" />
                    {t(option.label)}
                  </span>
                  {option.block !== null && <span className="ps-6.5 text-xs" data-block={option.block}>{t(`storage.remove.block.${option.block}`)}</span>}
                  {option.block === null && option.mode === 'empty' && <span className="ps-6.5 text-xs text-muted-foreground">{t('storage.remove.emptyHeld')}</span>}
                  {option.block === null && option.mode === 'empty' && backupCopies && <span className="ps-6.5 text-xs text-muted-foreground">{t('storage.remove.emptyBackups')}</span>}
                </label>
              ))}
            </fieldset>
          )}

          {mode === 'abandon' && chosen.block === null && (
            <>
              {member.encrypt ? <Line>{t('storage.remove.abandonShred', { days: backupKeepDays })}</Line> : <Line tone="amber">{t('storage.remove.abandonPlain')}</Line>}
              {backupCopies && <Line>{t('storage.remove.abandonBackups')}</Line>}
              <label htmlFor={`${id}-stay`} className="flex items-start gap-3 text-sm">
                <input id={`${id}-stay`} type="checkbox" className="mt-0.5 size-4" checked={copiesMayStay} onChange={(event) => setCopiesMayStay(event.target.checked)} />
                <span>
                  <Worded text={(t) => t('storage.remove.abandonAck', { name })} />
                </span>
              </label>
            </>
          )}

          {retired && held > 0 && (
            <>
              <Line tone="amber">{t('storage.remove.heldWait', { n: held })}</Line>
              <label htmlFor={`${id}-held`} className="flex items-start gap-3 text-sm">
                <input id={`${id}-held`} type="checkbox" className="mt-0.5 size-4" checked={heldChecked} onChange={(event) => setHeldChecked(event.target.checked)} />
                <span>{t('storage.remove.heldChecked')}</span>
              </label>
            </>
          )}

          {chosen.block === null && (
            <TypedName
              name={member.name}
              value={typed}
              invalid={mismatch}
              onChange={(value) => {
                setTyped(value);
                setMismatch(false);
              }}
            />
          )}
          <Problem text={notice} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="destructive" disabled={busy || chosen.block !== null || typed.trim() === '' || needsAck || needsHeld}>
              {t(chosen.label)}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
