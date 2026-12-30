import { SUPPORT_TAG_NAME_MAX, type AdminSupportTag } from '@app/shared';
import { useId, useState, type FormEvent } from 'react';
import { Field } from '@/components/form/Field';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { focusFirstInput } from '@/lib/dialogFocus';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { Worded } from '@/i18n/Worded';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { createSupportTag, storeTag, updateSupportTag } from '@/lib/support';
import { showToast } from '@/lib/toast';
import { SheetFooter, SheetForm } from '../users/Sheet';

/** A new tag, or a tag's new name; a name in use (any case) or a full list is said at the field. */
export function TagDialog({ tag, onClose }: { tag: AdminSupportTag | null; onClose: () => void }) {
  const { t } = useI18n();
  const id = useId();
  const [name, setName] = useState(tag?.name ?? '');
  const [problem, setProblem] = useWording();
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const value = name.trim();
    if (!value) {
      setProblem((t) => t('form.required'));
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const result = tag ? await updateSupportTag(tag.id, { name: value }) : await createSupportTag(value);
      storeTag(result.tag);
      showToast((t) => t('common.saved'));
      onClose();
    } catch (error) {
      const failure = asApiError(error);
      // The list's cap is the tags' own sentence (the shared code words the ready answers' cap).
      if (failure.code === 'field_invalid' && failure.errors?.some((e) => e.code === 'support_full')) setProblem((t) => t('supportTags.full'));
      else setProblem((t, lang) => problemText(failure, t, lang));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent onOpenAutoFocus={focusFirstInput}>
        <DialogHeader>
          <DialogTitle>{tag ? t('supportTags.rename') : t('supportTags.add')}</DialogTitle>
        </DialogHeader>
        <SheetForm onSubmit={(event) => void submit(event)}>
          <Field id={`${id}-name`} label={t('supportTags.name')}>
            {(control) => (
              <Input
                {...control}
                dir="auto"
                maxLength={SUPPORT_TAG_NAME_MAX}
                autoComplete="off"
                value={name}
                aria-invalid={problem !== null}
                aria-describedby={problem ? `${id}-problem` : undefined}
                onChange={(event) => {
                  setName(event.target.value);
                  setProblem(null);
                }}
              />
            )}
          </Field>
          {problem && (
            <p id={`${id}-problem`} role="alert" className="-mt-3 text-sm text-destructive">
              <Worded text={problem} />
            </p>
          )}
          <SheetFooter>
            <Button type="submit" gradient size="lg" disabled={busy || name.trim() === (tag?.name ?? '')} className="sm:min-w-32">
              {busy ? t('common.saving') : t('settings.save')}
            </Button>
          </SheetFooter>
        </SheetForm>
      </DialogContent>
    </Dialog>
  );
}
