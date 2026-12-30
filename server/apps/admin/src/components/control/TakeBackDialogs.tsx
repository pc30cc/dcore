import { ownValue, type ControlId } from '@app/shared';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { useNow } from '@/lib/clock';
import { momentText } from '@/lib/moments';
import { namesOf, refusedWords } from './undo';
import type { TakeBack } from './useTakeBack';

/** What taking a change back asks, and what it says when it cannot: who changed it since, and the way to look at that. */
export function TakeBackDialogs({ takeBack, onLook }: { takeBack: TakeBack; onLook: (id: ControlId) => void }) {
  const { t, locale } = useI18n();
  const { asked, refused, busy, confirm, dismiss } = takeBack;
  const nowMs = useNow(asked !== null);
  // The words stay while the dialog leaves the screen.
  const [said, setSaid] = useState(refused);
  if (refused && refused !== said) setSaid(refused);
  const ends = asked?.change.parts.find((part) => asked.ids.includes(part.id) && part.before !== null && part.before !== ownValue(part.id));
  return (
    <>
      <ConfirmDialog
        open={asked !== null}
        onOpenChange={(open) => !open && dismiss()}
        title={t('changes.again', { name: asked ? namesOf(asked.ids)(t, locale) : '' })}
        description={ends?.untilBefore ? t('changes.again.until', { time: momentText(t, Date.parse(ends.untilBefore), nowMs, locale) }) : t('changes.again.open')}
        confirmLabel={t('brakes.close')}
        destructive
        busy={busy}
        onConfirm={confirm}
      />
      <Dialog open={refused !== null} onOpenChange={(open) => !open && dismiss()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('changes.refused')}</DialogTitle>
            <DialogDescription>{said && <Worded text={refusedWords(said.failure)} />}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={dismiss}>
              {t('common.close')}
            </Button>
            <Button
              type="button"
              onClick={() => {
                const id = refused?.id;
                dismiss();
                if (id !== undefined) onLook(id);
              }}
            >
              {t('changes.refused.see')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
