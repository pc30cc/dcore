import { controlOf, type BrakeId } from '@app/shared';
import type { Translate } from '@/i18n/translate';
import { openBrakes } from '@/lib/brakes';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { showToast } from '@/lib/toast';
import { namesOf, wayBack } from './undo';
import { controlHint } from './words';

/** What people see while it is closed, and what goes on. A call's own line says what the feature is, so it has another one here. */
export function brakeAbout(t: Translate, id: BrakeId): string {
  return id === 'calls.voice' || id === 'calls.video' ? t(`brakes.about.${id}`) : controlHint(t, id);
}

/** How soon a brake works: what only the server knows works at once, what the phones hold takes them a few minutes. */
export function brakeSoon(t: Translate, id: BrakeId): string {
  return t(controlOf(id).server ? 'brakes.soon.now' : 'brakes.soon');
}

/** Opens brakes at once and says so, with a way back; false when it was refused (which is said too). `onLook` leads to the changes. */
export async function openNow(ids: readonly BrakeId[], onLook: () => void): Promise<boolean> {
  try {
    const change = await openBrakes(ids);
    // A campaign that had stopped does not go on by itself: whoever opens the brake is told where it waits.
    const waits = ids.includes('open.campaigns') || ids.includes('open.pushes');
    showToast((t, locale) => t(waits ? 'brakes.done.opened.campaigns' : 'brakes.done.opened', { name: namesOf(ids)(t, locale) }), 'success', undefined, wayBack(change, ids, onLook));
    return true;
  } catch (error) {
    showToast((t, locale) => problemText(asApiError(error), t, locale), 'error', 6_000);
    return false;
  }
}
