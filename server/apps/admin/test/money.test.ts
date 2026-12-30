import { describe, expect, it } from 'vitest';
import { csvMoneyLabel, currencyName, formatMoney, formatPrice, formatUnitsShort, formatUnitsTick, microsOf, moneyParts, priceOfToman, tomanOf } from '../src/lib/money';

/**
 * Money on the pages: Iran's in toman, the number before the word, never in
 * rials and never by way of a float.
 */

const plain = (text: string) => text.replace(/[\u2066-\u2069]/g, '').replace(/\u00a0/g, ' ');

describe('Iran’s money', () => {
  it('is said in toman, the number first, in the page’s digits', () => {
    // 890,000 rials, as the catalogue holds a price and as a payment is counted.
    const price = { amountMinor: 89_000_000, currency: 'IRR' };
    expect(microsOf(price)).toBe('890000000000');
    expect(plain(formatPrice(price, 'fa'))).toBe('۸۹٬۰۰۰ تومان');
    expect(plain(formatPrice(price, 'en'))).toBe('89,000 toman');
    expect(plain(formatPrice(price, 'tr'))).toBe('89.000 tümen');
    expect(formatPrice(price, 'fa')).toBe('\u2066۸۹٬۰۰۰\u2069 تومان');
    expect(moneyParts(microsOf(price), 'IRR', 'fa')).toEqual({ figure: '۸۹٬۰۰۰', unit: 'تومان' });
  });

  it('never names the rial, in any language and at any size', () => {
    for (const locale of ['fa', 'en', 'tr'] as const) {
      for (const micros of ['0', '1000000', '15000000', '890000000000', '-12000000', '123456789012345678']) {
        const texts = [formatMoney(micros, 'IRR', locale), formatUnitsShort(Number(micros) / 1e6, 'IRR', locale), currencyName('IRR', locale)];
        for (const text of texts) expect(text).not.toMatch(/ریال|rial|riyal|IRR/i);
      }
    }
  });

  it('is exact past what a float holds, keeps a tenth of a toman only for a whole rial, and rounds an average', () => {
    expect(plain(formatMoney('90071992547409930000000', 'IRR', 'en'))).toBe('9,007,199,254,740,993 toman');
    expect(plain(formatMoney('15000000', 'IRR', 'en'))).toBe('1.5 toman');
    expect(plain(formatMoney('1234567890123', 'IRR', 'en'))).toBe('123,457 toman');
    expect(plain(formatMoney('-12000000', 'IRR', 'fa'))).toMatch(/۱٫۲ تومان$/);
  });

  it('is short in a chart: the readout with its word, the axis without', () => {
    expect(plain(formatUnitsShort(184_000_000, 'IRR', 'fa'))).toBe('۱۸٫۴ میلیون تومان');
    expect(plain(formatUnitsTick(50_000_000, 'IRR', 'en'))).toBe('5M');
  });

  it('goes to the catalogue as whole toman and comes back as the same', () => {
    expect(priceOfToman(89_000)).toEqual({ amountMinor: 89_000_000, currency: 'IRR' });
    expect(tomanOf(priceOfToman(599_000))).toBe(599_000);
    // A price that is no whole number of toman, and one in another currency, have none.
    expect(tomanOf({ amountMinor: 89_000_100, currency: 'IRR' })).toBeNull();
    expect(tomanOf({ amountMinor: 499, currency: 'USD' })).toBeNull();
    expect(tomanOf(null)).toBeNull();
  });
});

describe('another currency', () => {
  it('keeps its own sign and its own decimals', () => {
    expect(formatPrice({ amountMinor: 499, currency: 'USD' }, 'en')).toBe('$4.99');
    expect(formatPrice({ amountMinor: 500, currency: 'JPY' }, 'en')).toBe('¥500');
    expect(microsOf({ amountMinor: 1_250, currency: 'KWD' })).toBe('1250000');
    expect(formatUnitsTick(0.25, 'USD', 'en')).toBe('$0.25');
  });
});

describe('a column of a CSV file', () => {
  it('says the unit its amounts are in', () => {
    expect(csvMoneyLabel('فروش', 'IRR', 'fa')).toBe('فروش (ریال)');
    expect(csvMoneyLabel('Gross', 'IRR', 'en')).toBe('Gross (rial)');
    expect(csvMoneyLabel('Gross', 'USD', 'en')).toBe('Gross (USD)');
  });
});
