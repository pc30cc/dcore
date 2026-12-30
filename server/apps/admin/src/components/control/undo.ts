import { ownValue, type AdminChange, type ControlId } from '@app/shared';
import type { Wording } from '@/i18n/translate';
import { undoChange } from '@/lib/changes';
import { listOf } from '@/lib/format';
import { asApiError, type ApiError } from '@/lib/http';
import { momentText } from '@/lib/moments';
import { problemText } from '@/lib/problemText';
import { showToast, type ToastAction } from '@/lib/toast';
import { controlTitle } from './words';

/** The names of controls as one phrase («عکس و ویدیوی تازه و ثبت‌نام تازه»). */
export const namesOf =
  (ids: readonly ControlId[]): Wording =>
  (t, locale) =>
    listOf(ids.map((id) => controlTitle(t, id)), locale);

/** Why something cannot be taken back, for who asked: somebody was faster (who, and when), or it leads nowhere any more. */
export function refusedWords(failure: ApiError): Wording {
  return (t, locale) => {
    switch (failure.reason) {
      case 'changed_since': {
        const { admin, at } = failure.changed ?? { admin: null, at: null };
        if (at === null) return t('changes.way.changed');
        const time = momentText(t, Date.parse(at), Date.now(), locale);
        return admin === null ? t('changes.refused.someone', { time }) : t('changes.refused.by', { name: admin, time });
      }
      case 'time_over':
        return t('changes.refused.over');
      case 'value_gone':
        return t('changes.refused.gone');
      default:
        return problemText(failure, t, locale);
    }
  };
}

/** Says what went back. That can be taken back too, on the page of the changes. */
export function sayTakenBack({ parts }: AdminChange): void {
  const waits = campaignsWait(parts.flatMap(({ id, after }) => ((after ?? ownValue(id)) === true ? [id] : [])));
  showToast((t) => {
    const said = parts.length === 1 ? t('changes.back.done', { name: controlTitle(t, parts[0]!.id) }) : t('changes.back.done.some', { n: parts.length });
    return waits ? `${said} ${t('brakes.done.waits')}` : said;
  });
}

/** A campaign that had stopped does not go on by itself: whoever opens what stopped it is told where it waits. */
export const campaignsWait = (opened: readonly ControlId[]) => opened.includes('open.campaigns') || opened.includes('open.pushes');

/** «برگردان» of a notice: takes the change it speaks of back. Refused, it says why, and `onLook` leads to what happened since. */
export function wayBack(change: string | null, ids: readonly ControlId[], onLook: () => void): ToastAction | undefined {
  if (change === null) return undefined;
  return {
    text: (t) => t('changes.back'),
    run: () => {
      undoChange(change, ids).then(sayTakenBack, (error: unknown) => showToast(refusedWords(asApiError(error)), 'error', undefined, { text: (t) => t('changes.look'), run: onLook }));
    },
  };
}
