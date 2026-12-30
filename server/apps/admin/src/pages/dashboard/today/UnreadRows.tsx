import type { ControlId } from '@app/shared';
import { Unplug } from 'lucide-react';
import { useState } from 'react';
import { controlTitle } from '@/components/control/words';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/useI18n';
import { mendControls } from '@/lib/controls';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { showToast } from '@/lib/toast';

/**
 * A control whose stored value no process can read: the app goes by its own
 * meanwhile, so nothing is closed or broken by it, but what somebody chose
 * is not what people see. One press puts the app's own in its place.
 */
export function UnreadRows({ ids, may }: { ids: readonly ControlId[]; /** This admin may mend this one. */ may: (id: ControlId) => boolean }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);

  async function mend(id: ControlId) {
    setBusy(true);
    try {
      await mendControls([id]);
      showToast((t) => t('today.unread.done', { name: controlTitle(t, id) }));
    } catch (error) {
      showToast((t, locale) => problemText(asApiError(error), t, locale), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  return ids.map((id) => (
    <div key={id} role="status" className="flex flex-wrap items-center gap-x-3.5 gap-y-3 rounded-2xl border border-warning/25 bg-warning-soft px-4 py-3.5 text-warning sm:px-5">
      <Unplug aria-hidden="true" className="size-5 shrink-0" strokeWidth={1.9} />
      <p className="min-w-0 flex-1 basis-56 text-sm leading-6 font-medium">{t('today.unread', { name: controlTitle(t, id) })}</p>
      {may(id) && (
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void mend(id)} className="text-foreground max-sm:w-full">
          {t('today.unread.back')}
        </Button>
      )}
    </div>
  ));
}
