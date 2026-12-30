import type { AdminAction, AdminChatList, AdminChatMessage, AdminChatPage, AdminChatPass, AdminChatSummary, AdminPerson, AdminReasons, AdminUserDetail, AdminUserDetails, AdminUserSummary, Permission } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { adminWith, fakeApi, type Handler } from './panel';

/** People and records as the admin API answers them, for the user pages' tests. */

export const READ: Permission[] = ['users.read'];
export const MODERATOR: Permission[] = ['users.read', 'users.warn', 'users.suspend', 'users.ban', 'users.shadowban', 'users.lift', 'users.revoke_sessions', 'reports.read', 'moderation.read', 'moderation.decide'];
export const ADMIN: Permission[] = [...MODERATOR, 'users.view_phone', 'users.edit', 'users.delete', 'audit.read'];

export const moderatorAdmin = adminWith(MODERATOR, ['moderator']);
export const fullAdmin = adminWith(ADMIN, ['admin']);
export const readOnlyAdmin = adminWith(READ, ['support']);

export function summary(id: string, overrides: Partial<AdminUserSummary> = {}): AdminUserSummary {
  return {
    id,
    name: `Person ${id.slice(0, 3)}`,
    status: 'active',
    shadowbanned: false,
    test: false,
    verified: false,
    country: 'IR',
    createdAt: '2026-11-20T10:00:00.000Z',
    lastActiveOn: '2026-11-25',
    locale: 'en',
    ...overrides,
  };
}

/** Somebody as a row of the list has them: the summary, with their age, city, plan and last visit. */
export function person(id: string, overrides: Partial<AdminPerson> = {}): AdminPerson {
  return { ...summary(id), gender: 'woman', age: 29, city: { en: 'Shiraz', fa: 'شیراز', tr: 'Şiraz' }, plan: null, lastSeenAt: null, ...overrides };
}

export const SARA = 'saraaaaaaaaaa';

export function action(id: string, overrides: Partial<AdminAction> = {}): AdminAction {
  return {
    id,
    kind: 'warning',
    reason: 'spam',
    reasonText: 'Please stop sending links.',
    note: null,
    startsAt: '2026-11-21T09:00:00.000Z',
    endsAt: null,
    revokedAt: null,
    admin: { id: '3', displayName: 'Mina' },
    revokedBy: null,
    reportId: null,
    standing: true,
    appeal: null,
    ...overrides,
  };
}

export function detail(overrides: Partial<AdminUserDetail> = {}): AdminUserDetail {
  return {
    ...summary(SARA, { name: 'Sara Ahmadi' }),
    locale: 'fa',
    gender: 'woman',
    birthDate: '1995-03-01',
    deletedAt: null,
    purgeAt: null,
    deletedVia: null,
    restoreStatus: null,
    onboardingStep: 20,
    phoneOnFile: true,
    googleOnFile: false,
    heldNow: false,
    profile: {
      name: 'Sara Ahmadi',
      about: 'I like mountains',
      job: 'Architect',
      textState: 'checking',
      completeness: 70,
      version: 12,
      prompts: [
        { position: 0, promptId: 4, question: { en: 'A good day', fa: 'یک روز خوب' }, answer: 'Tea at sunrise', status: 'checking' },
        { position: 1, promptId: 5, question: { en: 'My travel', fa: 'سفر من' }, answer: 'Yazd', status: 'approved' },
      ],
    },
    standing: [],
    openReports: { count: 2, more: false },
    ...overrides,
  };
}

const texts = (en: string, fa: string, tr: string) => ({ en, fa, tr });

export const reasons: AdminReasons = {
  moderation: [
    { reason: 'fake', texts: texts('Your profile does not appear to represent a real person.', 'به نظر نمی‌رسد پروفایل شما متعلق به یک شخص واقعی باشد.', 'Profiliniz gerçek bir kişiyi temsil ediyor görünmüyor.') },
    { reason: 'harassment', texts: texts('You harassed or bullied other members.', 'شما دیگر کاربران را آزار داده‌اید یا مزاحمشان شده‌اید.', 'Diğer üyeleri taciz ettiniz veya rahatsız ettiniz.') },
    { reason: 'spam', texts: texts('Your account sent spam or unwanted promotion.', 'از حساب شما پیام‌های ناخواسته یا تبلیغاتی فرستاده شده است.', 'Hesabınızdan istenmeyen mesaj veya reklam gönderildi.') },
  ],
  photo: [],
  text: [],
  photoRules: { dress: false, alertMinutes: 120 },
};

/** The empty tabs a page reads when it opens on the profile. */
export const emptyPhotos = { items: [] };

/** What somebody chose and set in the app, as the profile reads it. */
export function details(overrides: Partial<AdminUserDetails> = {}): AdminUserDetails {
  return {
    preferences: {
      interestedIn: ['man', 'nonbinary'],
      ageMin: 24,
      ageMax: 35,
      maxDistanceKm: 40,
      wholeCountry: false,
      verifiedOnly: true,
      intents: ['serious'],
      activeWithinDays: 7,
      filters: [
        { key: 'height', label: { en: 'Height', fa: 'قد', tr: 'Boy' }, range: { min: 160, max: 185 }, unit: 'cm' },
        { key: 'smoking', label: { en: 'Smoking', fa: 'سیگار', tr: 'Sigara' }, options: [{ id: 1, label: { en: 'Never', fa: 'هرگز', tr: 'Asla' } }] },
      ],
      hiddenFilters: 0,
    },
    place: {
      home: { city: { en: 'Tehran', fa: 'تهران', tr: 'Tahran' }, country: 'IR', source: 'gps' },
      travel: { city: { en: 'Istanbul', fa: 'استانبول', tr: 'İstanbul' }, country: 'TR', until: '2026-12-20T10:00:00.000Z' },
    },
    fields: {
      items: [
        { id: 7, key: 'height', label: { en: 'Height', fa: 'قد', tr: 'Boy' }, kind: 'number', public: true, sensitive: false, number: 172, unit: 'cm' },
        { id: 8, key: 'religion', label: { en: 'Religion', fa: 'دین', tr: 'Din' }, kind: 'single', public: false, sensitive: true, options: [{ id: 3, label: { en: 'Other', fa: 'دیگر', tr: 'Diğer' } }] },
      ],
      hidden: 0,
    },
    settings: {
      incognito: false,
      hideAge: true,
      hideDistance: false,
      showOnline: true,
      showBirthday: false,
      acceptCalls: true,
      modeRomance: true,
      snoozed: false,
      template: 'default',
      notifications: { messages: true, matches: true, likes: false, calls: true, offers: false, previews: false },
      language: 'fa',
      distanceUnit: 'km',
      hiddenContacts: 3,
    },
    ...overrides,
  };
}

/** The API of one person's page: what it asks when it opens on the profile, and what a test adds or answers otherwise. */
export function personApi(extra: Record<string, Handler> = {}) {
  return fakeApi({
    [`GET /v1/admin/users/${SARA}`]: () => detail(),
    [`GET /v1/admin/users/${SARA}/photos`]: () => emptyPhotos,
    [`GET /v1/admin/users/${SARA}/details`]: () => details(),
    [`GET /v1/admin/users/${SARA}/video`]: () => ({ video: null }),
    [`GET /v1/admin/users/${SARA}/social`]: () => ({ profile: null, listed: false, wavesSent: 0, wavesReceived: 0, plans: [] }),
    'GET /v1/admin/moderation/reasons': () => reasons,
    ...extra,
  });
}

/** The sheet behind «More» at the end of a person's head (the frame has a «More» of its own). */
export async function openMore(user: UserEvent) {
  await user.click(await within(await screen.findByRole('main')).findByRole('button', { name: 'More' }));
  return within(await screen.findByRole('dialog', { name: 'Other things to do with this account' }));
}

/** One thing of that sheet: pressed, and what it asks in a dialog of its own. */
export async function chooseMore(user: UserEvent, item: string) {
  const more = await openMore(user);
  await user.click(more.getByRole('button', { name: new RegExp(`^${item}`) }));
  await waitFor(() => {
    if (screen.queryByRole('dialog', { name: 'Other things to do with this account' })) throw new Error('the sheet is still open');
  });
  return screen.findByRole(/^(Sign out|Delete|Export|Make)/.test(item) ? 'alertdialog' : 'dialog');
}

// ─── Chats ──────────────────────────────────────────────────────────────

/** The admin role as seeded: the user page's chats come with users.chats (0033). */
export const CHATS_ADMIN: Permission[] = [...ADMIN, 'users.chats'];
export const chatsAdmin = adminWith(CHATS_ADMIN, ['admin']);

export const LEO = 'leooooooooooo';

/** Nothing opens the chats yet: what would, by the owner's role and by the person's record. */
export function chatPass(overrides: Partial<AdminChatPass> = {}): AdminChatPass {
  return { until: null, mayWrite: false, reports: [], tickets: [], ...overrides };
}

export function chatSummary(id: string, overrides: Partial<AdminChatSummary> = {}): AdminChatSummary {
  return {
    id,
    other: { id: LEO, name: 'Leo Brandt', status: 'active' },
    state: 'active',
    source: 'like',
    startedAt: '2026-11-03T10:00:00.000Z',
    endedAt: null,
    endedBy: null,
    lastActivityAt: '2026-11-25T14:05:00.000Z',
    messages: { count: 12, more: false },
    countComplete: true,
    held: false,
    visibility: { subjectSeesOther: true, otherSeesSubject: true },
    retentionDays: null,
    ...overrides,
  };
}

export function chatMessage(id: string, overrides: Partial<AdminChatMessage> = {}): AdminChatMessage {
  return {
    id,
    from: 'other',
    kind: 'text',
    flags: [],
    body: `Message ${id}`,
    refId: null,
    at: '2026-11-25T14:00:00.000Z',
    unsentAt: null,
    shadowed: false,
    pending: false,
    ...overrides,
  };
}

export function chatPage(conversation: AdminChatSummary, items: AdminChatMessage[], overrides: Partial<AdminChatPage> = {}): AdminChatPage {
  return { conversation, items, nextCursor: null, stream: 'complete', ...overrides };
}

export function chatList(items: AdminChatSummary[], nextCursor: string | null = null, overrides: Partial<AdminChatList> = {}): AdminChatList {
  return { items, nextCursor, streamComplete: true, ...overrides };
}
