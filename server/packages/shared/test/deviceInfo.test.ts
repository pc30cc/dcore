import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { googleSignInRequestSchema, otpVerifyRequestSchema } from '../src/api/auth.js';
import { deviceInfoSchema } from '../src/api/common.js';

/**
 * The device of the sign-in bodies: the install source fields are optional,
 * a value outside their rules is dropped (never refused) and unknown keys are
 * stripped, so an old build signs in as before and a strange installer name
 * can never block a sign-in.
 */

const DEVICE = { model: 'Pixel 8', osVersion: '15', appVersion: '1.4.0', locale: 'fa' };

describe('the sign-in device', () => {
  it('reads an old build’s device as before: no installer, no campaign', () => {
    const parsed = deviceInfoSchema.parse(DEVICE);
    expect(parsed).toEqual(DEVICE);
    expect(parsed.installer).toBeUndefined();
    expect(parsed.campaign).toBeUndefined();
  });

  it('keeps an installer and campaign tags within the rules', () => {
    const device = {
      ...DEVICE,
      installer: 'com.android.vending',
      campaign: { source: 'google-ads', medium: 'cpc', name: 'spring_2026.v2' },
    };
    expect(deviceInfoSchema.parse(device)).toEqual(device);
    expect(deviceInfoSchema.parse({ ...DEVICE, installer: 'a'.repeat(100), campaign: { name: 'x'.repeat(40) } })).toEqual({
      ...DEVICE,
      installer: 'a'.repeat(100),
      campaign: { name: 'x'.repeat(40) },
    });
  });

  it('strips unknown keys, at the top and inside the campaign', () => {
    const parsed = deviceInfoSchema.parse({ ...DEVICE, installer: 'com.farsitel.bazaar', referrer: 'utm_source=x', campaign: { source: 'site', content: 'banner' }, extra: 1 });
    expect(parsed).toEqual({ ...DEVICE, installer: 'com.farsitel.bazaar', campaign: { source: 'site' } });
    expect(Object.keys(parsed)).not.toContain('referrer');
    expect(Object.keys(parsed.campaign ?? {})).toEqual(['source']);
  });

  it('drops an installer outside the rules, never refusing the device', () => {
    for (const installer of ['', 'a'.repeat(101), 'com.example/installer', 'com example', 'com-example', 'نصب', 42, null, { name: 'x' }]) {
      const result = deviceInfoSchema.safeParse({ ...DEVICE, installer });
      expect(result.success, JSON.stringify(installer)).toBe(true);
      expect(result.data?.installer, JSON.stringify(installer)).toBeUndefined();
    }
  });

  it('drops a campaign tag outside the rules and keeps the others; a campaign that is no object is dropped whole', () => {
    expect(deviceInfoSchema.parse({ ...DEVICE, campaign: { source: 'a b', medium: 'cpc', name: 'y'.repeat(41) } })).toEqual({ ...DEVICE, campaign: { medium: 'cpc' } });
    expect(deviceInfoSchema.parse({ ...DEVICE, campaign: { source: '', medium: 7, name: 'ok' } })).toEqual({ ...DEVICE, campaign: { name: 'ok' } });
    for (const campaign of ['utm_source=x', 12, null, ['a']]) {
      const result = deviceInfoSchema.safeParse({ ...DEVICE, installer: 'com.android.vending', campaign });
      expect(result.success, JSON.stringify(campaign)).toBe(true);
      expect(result.data, JSON.stringify(campaign)).toEqual({ ...DEVICE, installer: 'com.android.vending' });
    }
  });

  it('still refuses what it refused before', () => {
    expect(deviceInfoSchema.safeParse({ ...DEVICE, model: '' }).success).toBe(false);
    expect(deviceInfoSchema.safeParse({ osVersion: '15', appVersion: '1', locale: 'fa', installer: 'com.android.vending' }).success).toBe(false);
    expect(deviceInfoSchema.safeParse({ ...DEVICE, locale: 'farsi' }).success).toBe(false);
  });

  it('lets both sign-in bodies through with a strange installer or campaign', () => {
    const device = { ...DEVICE, installer: 'not valid!', campaign: { source: '<script>' } };
    const otp = otpVerifyRequestSchema.shape.device.safeParse(device);
    const google = googleSignInRequestSchema.shape.device.safeParse(device);
    expect(otp.success && google.success).toBe(true);
    expect(otp.data).toEqual({ ...DEVICE, campaign: {} });
    expect(google.data).toEqual(otp.data);
  });

  it('documents both fields as optional strings in the request schema', () => {
    const schema = z.toJSONSchema(deviceInfoSchema, { io: 'input', unrepresentable: 'any' }) as { required?: string[]; properties: Record<string, { type?: string }> };
    expect(schema.required).toEqual(['model', 'osVersion', 'appVersion', 'locale']);
    expect(schema.properties['installer']?.type).toBe('string');
    expect(schema.properties['campaign']?.type).toBe('object');
  });
});
