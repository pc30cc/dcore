import type { Locale } from '@app/shared';
import { translate } from '@/i18n/translate';
import { formatNumber } from './format';

/**
 * Money as every page writes it. Iran's is in toman, the number before the
 * word: the stores and the server count in rials, which nobody says a price
 * in. Any other currency keeps its own sign. An amount travels as a whole
 * number (ISO 4217 minor units, or micros as text) and is only cut into
 * digits here: no price is ever reckoned as a float. A CSV file keeps the
 * currency's own units, and its column says so (`csvMoneyLabel`).
 */

/** A toman is ten rials. */
export const RIALS = 10;
const RIAL = 'IRR';
/** Micros of one unit of a currency, and of one toman, as powers of ten. */
const UNIT_PLACES = 6;
const TOMAN_PLACES = 7;

/** ISO 4217 minor-unit exponents that are not 2. */
const MINOR_DIGITS: Readonly<Record<string, number>> = {
  BIF: 0, CLP: 0, DJF: 0, GNF: 0, ISK: 0, JPY: 0, KMF: 0, KRW: 0, PYG: 0, RWF: 0, UGX: 0, UYI: 0, VND: 0, VUV: 0, XAF: 0, XOF: 0, XPF: 0,
  BHD: 3, IQD: 3, JOD: 3, KWD: 3, LYD: 3, OMR: 3, TND: 3,
  CLF: 4, UYW: 4,
};

export function minorDigits(currency: string): number {
  return MINOR_DIGITS[currency.toUpperCase()] ?? 2;
}

/** A price as the catalogue holds it: a whole number of the currency's minor units. */
export interface Price {
  readonly amountMinor: number;
  readonly currency: string;
}

/** The same amount in micros, as payments are counted. */
export function microsOf(price: Price): string {
  return (BigInt(price.amountMinor) * 10n ** BigInt(UNIT_PLACES - minorDigits(price.currency))).toString();
}

/** Toman are written and typed as whole numbers; one of them is 1,000 of the rial's minor units. */
const TOMAN_MINOR = RIALS * 100;

/** A whole number of toman as the catalogue's price. */
export const priceOfToman = (toman: number): Price => ({ amountMinor: toman * TOMAN_MINOR, currency: RIAL });

/** The toman of a price in rials; null for another currency, or an amount that is no whole number of toman. */
export function tomanOf(price: Price | null): number | null {
  return price?.currency === RIAL && price.amountMinor % TOMAN_MINOR === 0 ? price.amountMinor / TOMAN_MINOR : null;
}

/** `micros` ÷ 10^`places` as an exact decimal string ("12345670", 6 → "12.34567"). */
function shifted(micros: string, places: number): string {
  const negative = micros.startsWith('-');
  const digits = (negative ? micros.slice(1) : micros).replace(/^0+(?=\d)/, '').padStart(places + 1, '0');
  const whole = digits.slice(0, -places).replace(/^0+(?=\d)/, '');
  const fraction = digits.slice(-places).replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

/** Decimal micros of a currency as an exact decimal string of units ("12345670" → "12.34567"). */
export const microsToUnits = (micros: string): string => shifted(micros, UNIT_PLACES);

/** The sum of decimal micros (exact). */
export function addMicros(...values: readonly string[]): string {
  return values.reduce((sum, value) => sum + BigInt(value), 0n).toString();
}

/** `a − b` of decimal micros (exact). */
export function subMicros(a: string, b: string): string {
  return (BigInt(a) - BigInt(b)).toString();
}

/** Decimal micros as a number of units, for drawing (exact enough for a chart, never for a sum). */
export const unitsOf = (micros: string) => Number(microsToUnits(micros));

/** A word currency (a code), as against a symbol ($, €). */
const WORD_CURRENCY = /\p{L}{2,}/u;

const tomanWord = (locale: Locale) => translate(locale, 'money.toman');

/** An amount as its figure and the word after it; a currency written with a sign has it in the figure, and no word. */
export function moneyParts(micros: string, currency: string, locale: Locale): { figure: string; unit: string | null } {
  // A decimal string keeps every digit (Intl reads it exactly).
  if (currency === RIAL) {
    // A whole number of rials keeps its tenth of a toman; an average is rounded to the toman.
    const digits = BigInt(micros) % 10n ** BigInt(UNIT_PLACES) === 0n ? 1 : 0;
    return { figure: new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(shifted(micros, TOMAN_PLACES) as `${number}`), unit: tomanWord(locale) };
  }
  const value = microsToUnits(micros) as `${number}`;
  try {
    const format = new Intl.NumberFormat(locale, { style: 'currency', currency });
    if (locale === 'fa') {
      const parts = format.formatToParts(value);
      const unit = parts.find((part) => part.type === 'currency')?.value ?? '';
      if (WORD_CURRENCY.test(unit)) {
        const figure = parts
          .filter((part) => part.type !== 'currency' && !(part.type === 'literal' && part.value.trim() === ''))
          .map((part) => part.value)
          .join('');
        return { figure, unit };
      }
    }
    return { figure: format.format(value), unit: null };
  } catch {
    return { figure: value, unit: currency };
  }
}

/**
 * An amount in one line («۸۹٬۰۰۰ تومان»). In Persian the figure is an
 * isolate of its own, so its sign stays with it in a right-to-left line.
 */
export function formatMoney(micros: string, currency: string, locale: Locale): string {
  const { figure, unit } = moneyParts(micros, currency, locale);
  if (unit === null) return figure;
  return locale === 'fa' ? `\u2066${figure.replace(/[\u200e\u200f]/g, '')}\u2069 ${unit}` : `${figure} ${unit}`;
}

/** A price of the catalogue in one line, as {@link formatMoney}. */
export const formatPrice = (price: Price, locale: Locale): string => formatMoney(microsOf(price), price.currency, locale);

const compact = (value: number, locale: Locale, rounding: Intl.NumberFormatOptions) => new Intl.NumberFormat(locale, { notation: 'compact', ...rounding }).format(value);

/** An amount as a short figure and its unit, to be read at a glance («۱۸٫۴ میلیون» and «تومان»). */
export function shortMoney(units: number, currency: string, locale: Locale): { figure: string; toman: boolean } {
  if (currency !== RIAL) return { figure: formatUnitsShort(units, currency, locale), toman: false };
  return { figure: compact(units / RIALS, locale, { maximumFractionDigits: 1 }), toman: true };
}

/** A short amount of units for a readout ("$1.2K", «۱۸٫۴ میلیون تومان»). */
export function formatUnitsShort(units: number, currency: string, locale: Locale): string {
  if (currency === RIAL) return `${compact(units / RIALS, locale, { maximumFractionDigits: 1 })} ${tomanWord(locale)}`;
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1 }).format(units);
  } catch {
    return `${formatNumber(units, locale)} ${currency}`;
  }
}

/**
 * An axis label of units: two significant digits, as many as any tick has
 * ("$0.25", never "$0.3"). Toman without their word: the readout and the
 * figures beside the chart say it once.
 */
export function formatUnitsTick(units: number, currency: string, locale: Locale): string {
  if (currency === RIAL) return compact(units / RIALS, locale, { maximumSignificantDigits: 2 });
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency, notation: 'compact', maximumSignificantDigits: 2 }).format(units);
  } catch {
    return `${formatNumber(units, locale)} ${currency}`;
  }
}

/** A currency's name in the panel's language ("US dollar"), Iran's as the toman it is shown in; the code when the runtime does not know it. */
export function currencyName(code: string, locale: Locale): string {
  if (code === RIAL) return tomanWord(locale);
  try {
    return new Intl.DisplayNames(locale, { type: 'currency', fallback: 'code' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** The name of a money column in a CSV file, whose amounts are in the currency's own units: «فروش (ریال)», "Gross (USD)". */
export function csvMoneyLabel(label: string, currency: string, locale: Locale): string {
  return `${label} (${currency === RIAL ? translate(locale, 'money.rial') : currency})`;
}
