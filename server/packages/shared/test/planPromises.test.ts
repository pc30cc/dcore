import { describe, expect, it } from 'vitest';
import {
  adminConflictReasons,
  adminForbiddenReasons,
  adminPlanSuccessorSchema,
  adminPurchaseListQuerySchema,
  bazaarPurchaseRequestSchema,
  planFeatureCatalog,
  planFlagKeys,
  planPaidHoldersSchema,
  planQuotaKeys,
  planTakesAway,
  problem,
  problemSchemaFor,
  quotaLowered,
  type PlanGives,
} from '../src/index.js';

/** What a change of a plan takes from whoever has it, and the words the API says it in. */

const gives = (on: boolean, quota: number): PlanGives => ({
  features: Object.fromEntries(planFlagKeys.map((key) => [key, on])) as PlanGives['features'],
  quotas: Object.fromEntries(planQuotaKeys.map((key) => [key, quota])) as PlanGives['quotas'],
});

describe('planTakesAway', () => {
  it('names every switch that goes off and every quota that goes down, in the order of the code', () => {
    expect(planTakesAway(gives(true, 10), gives(false, 9))).toEqual([...planFlagKeys, ...planQuotaKeys]);
    for (const key of planFlagKeys) {
      const less = { ...gives(true, 10), features: { ...gives(true, 10).features, [key]: false } };
      expect(planTakesAway(gives(true, 10), less)).toEqual([key]);
      expect(planTakesAway(less, gives(true, 10))).toEqual([]);
    }
    for (const key of planQuotaKeys) {
      const less = { ...gives(true, 10), quotas: { ...gives(true, 10).quotas, [key]: 9 } };
      expect(planTakesAway(gives(true, 10), less)).toEqual([key]);
      expect(planTakesAway(less, gives(true, 10))).toEqual([]);
    }
    expect(planTakesAway(gives(false, 0), gives(false, 0))).toEqual([]);
  });

  it('counts unlimited as more than any number, and nothing as less than one', () => {
    expect(quotaLowered(-1, 1_000_000)).toBe(true);
    expect(quotaLowered(1_000_000, -1)).toBe(false);
    expect(quotaLowered(0, -1)).toBe(false);
    expect(quotaLowered(-1, 0)).toBe(true);
    expect(quotaLowered(-1, -1)).toBe(false);
    expect(quotaLowered(1, 0)).toBe(true);
    expect(quotaLowered(5, 5)).toBe(false);
    expect(quotaLowered(5, 6)).toBe(false);
  });
});

describe('the words of the API', () => {
  it('refuses with how many paid, until when, and what they would lose', () => {
    expect(adminConflictReasons).toContain('paid_holders');
    expect(adminForbiddenReasons).toContain('fresh_required');
    const members = { holders: 412, lastEndsAt: '2027-03-01T10:00:00.000Z', takesAway: ['rewind', 'daily_likes'] };
    const body = problem('conflict', { detail: 'x', extensions: { reason: 'paid_holders', ...members } });
    expect(problemSchemaFor('conflict').safeParse(body).success).toBe(true);
    expect(planPaidHoldersSchema.parse(body)).toEqual(members);
    expect(planPaidHoldersSchema.safeParse({ ...members, holders: 0 }).success).toBe(false);
  });

  it('takes for the plan sold from now on only switches and quotas the code knows', () => {
    expect(adminPlanSuccessorSchema.parse({})).toEqual({});
    expect(adminPlanSuccessorSchema.parse({ quotas: { daily_likes: 5 }, features: { rewind: false } })).toEqual({ quotas: { daily_likes: 5 }, features: { rewind: false } });
    for (const bad of [{ quotas: { daily_likes: -2 } }, { quotas: { daily_likes: 1.5 } }, { quotas: { hourly_likes: 5 } }, { features: { teleport: true } }, { names: { fa: 'x' } }]) {
      expect(adminPlanSuccessorSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('says of each switch whether the whole app has it off', () => {
    expect(planFeatureCatalog().flags.every((flag) => !flag.off)).toBe(true);
    expect(planFeatureCatalog(new Set(['video_calls'])).flags.filter((flag) => flag.off).map((flag) => flag.key)).toEqual(['video_calls']);
  });

  it('lists purchases of one store or of one person, never of nobody', () => {
    expect(adminPurchaseListQuerySchema.safeParse({}).success).toBe(false);
    expect(adminPurchaseListQuerySchema.safeParse({ store: 'bazaar' }).success).toBe(true);
    expect(adminPurchaseListQuerySchema.safeParse({ person: '+989121234567' }).success).toBe(false);
  });

  it('reads the price a store showed as a hint: one it cannot read never refuses a purchase', () => {
    const base = { productId: 'sub.plus.1m', purchaseToken: 'token-0123456789', originalJson: '{}', signature: 'c2lnbmF0dXJlLXRlc3Q=', kind: 'subscription' };
    const parsed = bazaarPurchaseRequestSchema.safeParse({ ...base, shownPrice: { amountMinor: 95_000_000, currency: 'IRR' } });
    expect(parsed.success && parsed.data.shownPrice).toEqual({ amountMinor: 95_000_000, currency: 'IRR' });
    for (const odd of ['95000', { amountMinor: 1.5, currency: 'IRR' }, { amountMinor: 95_000, currency: 'toman' }, null, 7]) {
      const res = bazaarPurchaseRequestSchema.safeParse({ ...base, shownPrice: odd });
      expect(res.success, JSON.stringify(odd)).toBe(true);
      expect(res.success && res.data.shownPrice).toBeUndefined();
    }
  });
});
