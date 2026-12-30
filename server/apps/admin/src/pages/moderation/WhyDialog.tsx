import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { Field } from '@/components/form/Field';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/i18n/useI18n';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { showToast } from '@/lib/toast';

const REASON_MAX = 500;

/**
 * Ending something that stands (what is kept for the law, a blocked phone):
 * what it lets happen, what it is about, and why, which is written down. It
 * is not sent without a reason, and a refusal keeps what was written.
 */
export function WhyDialog({
  title,
  what,
  why,
  button,
  destructive = false,
  ready = true,
  children,
  send,
  onDone,
  onClose,
}: {
  title: string;
  what: string;
  why: string;
  button: string;
  destructive?: boolean;
  /** False while something else in it is missing (nothing ticked). */
  ready?: boolean;
  children: ReactNode;
  send: (reason: string) => Promise<unknown>;
  onDone: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [reason, setReason] = useState('');
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setMissing(!reason.trim());
    if (!reason.trim() || !ready || busy) return;
    setBusy(true);
    try {
      await send(reason.trim());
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
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{what}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-5" onSubmit={(event) => void submit(event)} noValidate>
          {children}
          <Field id={`${id}-reason`} label={why} error={missing ? t('form.required') : undefined}>
            {(control) => (
              <Textarea
                {...control}
                dir="auto"
                rows={3}
                maxLength={REASON_MAX}
                value={reason}
                onChange={(event) => {
                  setReason(event.target.value);
                  setMissing(false);
                }}
              />
            )}
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant={destructive ? 'destructive' : 'default'} disabled={busy}>
              {busy ? t('common.saving') : button}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** What it is about, in the words of its row. */
export function AboutBox({ children }: { children: ReactNode }) {
  return <p className="rounded-xl border bg-muted px-3.5 py-3 text-sm leading-7 font-medium">{children}</p>;
}
