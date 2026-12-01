import { describe, expect, it } from 'vitest';
import { storageServed } from '../../../src/server/index.js';

/** The rule spelled out case by case; the database test compares `storage_served` with this function on the same grid. */
function expected(photo: number, width: number | null, flags: number, account: number): boolean {
  const servedStatus = photo === 2 || photo === 3;
  const written = width !== null;
  const visibleAccount = account >= 1 && account <= 4;
  const waitsForHuman = photo === 2 && ((flags & 1) !== 0 || (flags & 8) !== 0);
  return servedStatus && written && visibleAccount && !waitsForHuman;
}

describe('what a mirror holds', () => {
  it('matches the rule on every combination of photo status, width, labels and account status 1-8', () => {
    let served = 0;
    for (const photo of [1, 2, 3, 4]) {
      for (const width of [null, 1080]) {
        for (let flags = 0; flags < 16; flags += 1) {
          for (let account = 1; account <= 8; account += 1) {
            const value = storageServed(photo, width, flags, account);
            expect(value, `${photo}/${width}/${flags}/${account}`).toBe(expected(photo, width, flags, account));
            if (value) served += 1;
          }
        }
      }
    }
    expect(served).toBeGreaterThan(0);
  });

  it('keeps rejected photos, photos without variants and hidden accounts off the mirrors', () => {
    expect(storageServed(3, 1080, 0, 3)).toBe(true);
    expect(storageServed(2, 1080, 4, 3)).toBe(true); // text label only: copied while in review
    expect(storageServed(2, 1080, 1, 3)).toBe(false); // nudity waits for a human
    expect(storageServed(2, 1080, 8, 3)).toBe(false); // possible minor waits
    expect(storageServed(3, 1080, 9, 3)).toBe(true); // approved by a human
    expect(storageServed(4, 1080, 0, 3)).toBe(false);
    expect(storageServed(3, null, 0, 3)).toBe(false);
    for (const account of [5, 6, 7, 8]) expect(storageServed(3, 1080, 0, account)).toBe(false);
  });
});
