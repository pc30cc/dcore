import type {
  AdminRef,
  AdminSupportReply,
  AdminSupportSettings,
  AdminSupportTag,
  AdminTicketDetail,
  AdminTicketMessage,
  AdminTicketSummary,
  Permission,
} from '@app/shared';
import { adminWith } from './panel';
import { person } from './userFixtures';

/** Support requests, ready answers, tags and settings as the admin API answers them, for the support pages' tests. */

/** The seeded support role (`support.*`, users.read, dashboard.read), expanded. */
export const SUPPORT: Permission[] = ['users.read', 'support.read', 'support.write', 'support.manage', 'dashboard.read'];
export const agent = adminWith(SUPPORT, ['support']);
/** A role that reads requests and their settings, and changes nothing. */
export const reader = adminWith(['support.read'], ['custom']);
/** Answers requests, cannot change the settings. */
export const writer = adminWith(['support.read', 'support.write'], ['custom']);

export const NIKA = 'nikaaaaaaaaaa';
export const ME: AdminRef = { id: '9', displayName: 'Staff Admin' };
export const MINA: AdminRef = { id: '12', displayName: 'Mina Karimi' };

export function summaryOf(id: string, overrides: Partial<AdminTicketSummary> = {}): AdminTicketSummary {
  return {
    id,
    user: { id: NIKA, name: 'Nika Rahimi', status: 'active' },
    test: false,
    category: 'billing',
    subject: 'Charged twice',
    preview: 'I was charged twice for the monthly plan.',
    lastFrom: 'user',
    status: 'open',
    assignee: null,
    tags: [],
    store: 'bazaar',
    locale: 'fa',
    createdAt: '2026-11-29T08:00:00.000Z',
    lastMessageAt: '2026-11-29T08:00:00.000Z',
    dueAt: '2026-11-30T08:00:00.000Z',
    waitingSince: '2026-11-29T08:00:00.000Z',
    rev: 3,
    ...overrides,
  };
}

export function messageOf(id: string, overrides: Partial<AdminTicketMessage> = {}): AdminTicketMessage {
  return { id, kind: 'message', author: { kind: 'user' }, body: `Message ${id}`, at: '2026-11-29T08:00:00.000Z', ...overrides };
}

export function detailOf(id: string, overrides: Partial<AdminTicketDetail> = {}): AdminTicketDetail {
  return {
    ...summaryOf(id),
    firstResponseAt: null,
    // Newest first, as the API answers.
    messages: [
      messageOf('303', { kind: 'note', author: { kind: 'staff', admin: MINA }, body: 'Checked the store: one refund pending.', at: '2026-11-29T09:30:00.000Z' }),
      messageOf('302', { author: { kind: 'staff', admin: null }, body: 'We are looking into it.', at: '2026-11-29T09:00:00.000Z' }),
      messageOf('301', { body: 'I was charged twice for the monthly plan.', at: '2026-11-29T08:00:00.000Z' }),
    ],
    messagesCursor: null,
    others: [{ id: '90', category: 'account', subject: null, status: 'closed', lastMessageAt: '2026-11-01T10:00:00.000Z' }],
    history: [
      { id: '7001', at: '2026-11-29T09:05:00.000Z', admin: MINA, action: 'ticket.update', changed: ['assignee', 'tags'], assignee: MINA },
      { id: '7000', at: '2026-11-29T09:00:00.000Z', admin: null, action: 'ticket.reply', status: 'answered' },
    ],
    canReply: true,
    person: person(NIKA, { name: 'Nika Rahimi', age: 34, city: { en: 'Tehran', fa: 'تهران' }, plan: { key: 'plus', names: { en: 'Plus', fa: 'پلاس' }, until: '2027-01-20T10:00:00.000Z', renews: true } }),
    lastPurchase: { id: '700', at: '2026-11-20T10:00:00.000Z', store: 'bazaar', state: 'active', quantity: 1, gives: { plan: 'plus', period: 'P1M', names: { en: 'Plus', fa: 'پلاس' } }, paid: { micros: '2490000000000', currency: 'IRR', estimated: false }, isTest: false },
    ...overrides,
  };
}

export const settingsOf = (overrides: Partial<AdminSupportSettings> = {}): AdminSupportSettings => ({
  version: 'v1-aaaaaaaaaaaaaaaaaaaa',
  defaultHours: 24,
  categoryHours: { safety: 4 },
  autoCloseDays: 7,
  maxOpen: 3,
  retentionDays: 730,
  updatedAt: null,
  updatedBy: null,
  ...overrides,
});

export function replyOf(id: string, overrides: Partial<AdminSupportReply> = {}): AdminSupportReply {
  return {
    id,
    title: 'Refund steps',
    category: 'billing',
    sort: 0,
    body: { en: 'Hi {name}, the store refunds within 3 days.', fa: 'سلام {name}، وجه ظرف سه روز بازگردانده می‌شود.' },
    updatedAt: '2026-11-20T10:00:00.000Z',
    updatedBy: MINA,
    ...overrides,
  };
}

export const tagOf = (id: number, name: string, active = true): AdminSupportTag => ({ id, name, active });
export const TAGS = [tagOf(1, 'refund'), tagOf(2, 'urgent'), tagOf(3, 'old', false)];
