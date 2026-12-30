import { describe, expect, it } from 'vitest';
import { ADMIN_CONFIG_BOUNDS, PHOTO_ALERT_MINUTES, adminConfigKeys, appConfigFallbacks, parseAppConfigValue, photoRejectReason } from '../src/index.js';

/** The rules of photos the panel sets: what an old row and no row at all mean, and who may change them. */
describe('the photo rules', () => {
  it('offer no dress reason and alert after two hours until the panel says otherwise', () => {
    expect(appConfigFallbacks['photos.rules']).toEqual({ dress: false, alert_minutes: 120 });
    // A value written without the minutes.
    expect(parseAppConfigValue('photos.rules', { dress: true })).toEqual({ dress: true, alert_minutes: 120 });
    expect(parseAppConfigValue('photos.rules', { dress: true, alert_minutes: 0 })).toEqual({ dress: true, alert_minutes: 0 });
  });

  it('hold the minutes between none and a week, whole, and nothing else', () => {
    for (const alert_minutes of [-1, 1.5, PHOTO_ALERT_MINUTES.max + 1, '120', null]) {
      expect(() => parseAppConfigValue('photos.rules', { dress: false, alert_minutes }), JSON.stringify(alert_minutes)).toThrow(/photos\.rules/);
    }
    expect(() => parseAppConfigValue('photos.rules', { alert_minutes: 10 })).toThrow(/dress/);
    expect(() => parseAppConfigValue('photos.rules', { dress: false, faces: true })).toThrow(/photos\.rules/);
    expect(ADMIN_CONFIG_BOUNDS.photoAlertMinutes).toEqual({ min: 0, max: 7 * 24 * 60 });
  });

  it('are written by whoever edits the content, and dress is a reason of its own', () => {
    expect(adminConfigKeys['photos.rules']).toEqual({ write: 'content.write' });
    expect(photoRejectReason.code('dress')).toBe(10);
  });
});
