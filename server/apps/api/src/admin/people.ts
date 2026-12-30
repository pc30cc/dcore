import type { AdminLastPurchaseRow, AdminMoneyRow, AdminPersonRow } from '@app/db';
import { asciiDigits, gender, purchaseState, store, walletItem, wireTime, type AdminMoney, type AdminPerson, type AdminProductGives, type AdminTicketDetail } from '@app/shared';
import { lastSeenOf } from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { normalizePhone } from '../auth/otp.js';
import { ageOn } from '../services/me.js';
import { userSummaryOf, type UserReadScope } from './refs.js';
import { cityLabelsOf } from './userDetails.js';

/**
 * Who somebody is at a glance, for a list of people, the head of a person's
 * page and the side of a support request: age, city, woman or man, the plan
 * that runs and when they were last seen. The last visit comes from Valkey
 * in one read for all of them; when that fails it reads as not known (the
 * day they were last active stays, from the database).
 */

type Facts = { [K in 'gender' | 'age' | 'city' | 'plan' | 'lastSeenAt']-?: Exclude<AdminPerson[K], undefined> };
type FactsRow = Pick<AdminPersonRow, 'id' | 'birthDate' | 'gender'> & { cityId?: number | null | undefined; plan?: AdminPersonRow['plan'] | undefined };

export async function seenOf(app: FastifyInstance, request: FastifyRequest, userIds: readonly string[]): Promise<ReadonlyMap<string, number | null>> {
  try {
    return await lastSeenOf(app.cache, app.keys, userIds);
  } catch (error) {
    request.log.warn({ err: error }, 'admin: last visits not read');
    return new Map();
  }
}

export function personFactsOf(app: FastifyInstance, row: FactsRow, seen: ReadonlyMap<string, number | null>, today: Date = new Date()): Facts {
  const at = seen.get(row.id) ?? null;
  return {
    gender: row.gender === null ? null : (gender.nameOrUndefined(row.gender) ?? null),
    age: row.birthDate ? ageOn(row.birthDate, today) : null,
    city: cityLabelsOf(app.cities, row.cityId),
    plan: row.plan ? { key: row.plan.key, names: row.plan.names, until: wireTime(row.plan.endsAtMs), renews: row.plan.renews } : null,
    lastSeenAt: at === null ? null : wireTime(at * 1_000),
  };
}

export async function peopleOf(app: FastifyInstance, request: FastifyRequest, rows: readonly AdminPersonRow[], scope: UserReadScope): Promise<AdminPerson[]> {
  const seen = await seenOf(app, request, rows.map((row) => row.id));
  return rows.map((row) => ({ ...userSummaryOf(app, row, scope), ...personFactsOf(app, row, seen) }));
}

/**
 * The phone number somebody of the team typed, as E.164, or null. They write
 * one the way it is dialled here (0912…, 912…, 98912…), which sign-in does
 * not read: there the app puts the +98 before it.
 */
export function typedPhone(text: string): string | null {
  const mobile = /^(?:(?:\+|00)?98)?0?(9\d{9})$/.exec(asciiDigits(text).replace(/[\s\u200c\u200e\u200f().-]/g, ''))?.[1];
  return normalizePhone(mobile === undefined ? text : `+98${mobile}`);
}

// ─── What somebody bought ─────────────────────────────────────────────────

export function moneyOf(row: AdminMoneyRow): AdminMoney {
  return { micros: row.micros, currency: row.currency, estimated: row.estimated };
}

/** A product's plan and period, or its item: one of the two is always there (store_products_kind). */
export function productGivesOf(row: AdminLastPurchaseRow['gives']): AdminProductGives {
  return row.plan !== null || row.item === null ? { plan: row.plan?.key ?? '', names: row.plan?.names ?? {}, period: row.period } : { item: walletItem.name(row.item), each: row.each ?? 1 };
}

export function lastPurchaseOf(row: AdminLastPurchaseRow | null): NonNullable<AdminTicketDetail['lastPurchase']> | null {
  if (!row) return null;
  return {
    id: row.id,
    at: wireTime(row.atMs),
    store: store.name(row.store),
    state: purchaseState.name(row.state),
    quantity: row.quantity,
    gives: productGivesOf(row.gives),
    paid: row.paid === null ? null : moneyOf(row.paid),
    isTest: row.isTest,
  };
}
