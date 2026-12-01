import { describe, expect, it } from 'vitest';
import { STORAGE_REQUEST_ALTERED, storageStoredOf, storageStoredTestSchema } from '../../../src/api/adminStorage.js';

/**
 * A Test as `storage_member_state.last_test` holds it, read back by the API.
 * During a deploy a newer worker may write a step this build does not know:
 * only that step is left out, so the known steps, their codes and the
 * mark's step stay readable.
 */

const T0 = Date.parse('2026-12-01T00:00:00Z');

describe('the stored Test', () => {
  it('keeps the steps this build knows when another step is unknown', () => {
    const test = storageStoredOf(storageStoredTestSchema, {
      at: T0,
      ok: false,
      settingsVersion: 'v7',
      steps: [
        { step: 'connect', ok: true, ms: 3 },
        { step: 'marks', ok: false, ms: 4, code: 'mark_missing' },
        { step: 'a_step_from_a_newer_worker', ok: false, ms: 5, code: 'something_new' },
        { step: 'images', ok: false, ms: 9, code: STORAGE_REQUEST_ALTERED },
        { step: 'gone', ok: 'yes', ms: 1 },
        'not a step',
        { step: 'rate', ok: true, ms: 0, code: 'Not A Code' },
      ],
      rateCodes: ['accessdenied'],
    });
    expect(test).not.toBeNull();
    expect(test!.steps).toEqual([
      { step: 'connect', ok: true, ms: 3 },
      { step: 'marks', ok: false, ms: 4, code: 'mark_missing' },
      { step: 'images', ok: false, ms: 9, code: STORAGE_REQUEST_ALTERED },
      { step: 'rate', ok: true, ms: 0 },
    ]);
    expect(test!.rateCodes).toEqual(['accessdenied']);
  });

  it('reads steps that are not a list, or too many, as none, and keeps the rest of the Test', () => {
    for (const steps of [null, 'connect', { step: 'connect' }, Array.from({ length: 41 }, () => ({ step: 'connect', ok: true, ms: 0 }))]) {
      expect(storageStoredOf(storageStoredTestSchema, { at: T0, ok: true, settingsVersion: 'v1', steps })).toMatchObject({ ok: true, settingsVersion: 'v1', steps: [] });
    }
  });
});
