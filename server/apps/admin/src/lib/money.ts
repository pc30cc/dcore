import type { Locale } from '@app/shared';
import { formatUnitsShort } from './stats';

/** A toman is ten rials: nobody in Iran says a price in rials. */
export const RIALS = 10;

/** An amount as a short figure and its unit, to be read at a glance («۱۸٫۴ میلیون» and «تومان»). */
export function shortMoney(units: number, currency: string, locale: Locale): { figure: string; toman: boolean } {
  if (currency !== 'IRR') return { figure: formatUnitsShort(units, currency, locale), toman: false };
  return { figure: new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(units / RIALS), toman: true };
}
