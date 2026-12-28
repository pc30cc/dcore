import { describe, expect, it } from 'vitest';
import { isBirthday } from '../src/index.js';

/** The day is the Persian calendar's, in Tehran. */
describe('isBirthday', () => {
  const noon = (date: string) => Date.parse(`${date}T08:30:00Z`);

  it('is the Persian month and day, not the Gregorian ones', () => {
    // 1 Farvardin 1375 was 20 March 1996; 1 Farvardin 1406 is 21 March 2027.
    expect(isBirthday('1996-03-20', noon('2027-03-21'))).toBe(true);
    expect(isBirthday('1996-03-20', noon('2027-03-20'))).toBe(false);
    expect(isBirthday('1996-03-20', noon('2027-03-22'))).toBe(false);
  });

  it('turns at midnight in Tehran', () => {
    expect(isBirthday('1996-03-20', Date.parse('2027-03-20T20:29:00Z'))).toBe(false);
    expect(isBirthday('1996-03-20', Date.parse('2027-03-20T20:31:00Z'))).toBe(true);
  });

  it('keeps 30 Esfand on the 29th in a year without it', () => {
    // 30 Esfand 1375 (a leap year) was 20 March 1997; 1405 ends on the 29th, 20 March 2027.
    expect(isBirthday('1997-03-20', noon('2027-03-20'))).toBe(true);
    expect(isBirthday('1997-03-20', noon('2027-03-19'))).toBe(false);
    expect(isBirthday('1997-03-20', noon('2027-03-21'))).toBe(false);
  });

  it('is never a date that does not parse', () => {
    expect(isBirthday('soon', Date.now())).toBe(false);
  });
});
