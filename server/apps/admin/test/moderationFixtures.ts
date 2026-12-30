import type { AdminAppeal, AdminFaceQueue, AdminHold, AdminQueueFace, AdminQueuePhoto, AdminQueueVideo, AdminReportDetail, AdminReportSummary, AdminTextItem, AdminUserVideo, Permission } from '@app/shared';
import { adminWith } from './panel';
import { action } from './userFixtures';

/** The moderation pages' records as the admin API answers them. */

export const MOD: Permission[] = ['users.read', 'moderation.read', 'moderation.decide', 'reports.read', 'reports.assign', 'reports.resolve', 'reports.view_chat', 'reports.hold', 'appeals.read', 'appeals.decide', 'users.warn', 'users.suspend', 'users.ban', 'users.shadowban', 'users.lift'];
export const moderator = adminWith(MOD, ['moderator']);
/** Reads the queues and reports, decides nothing. */
export const reader = adminWith(['users.read', 'moderation.read', 'reports.read', 'appeals.read'], ['support']);

const uid = (n: number) => `user${'abcdefghij'[n] ?? 'z'}aaaaaaaa`.slice(0, 13);

export function person(n: number, name = `Person ${n}`) {
  return { id: uid(n), name, status: 'active' as const };
}

export function queuePhoto(id: string, n = 1, overrides: Partial<AdminQueuePhoto> = {}): AdminQueuePhoto {
  return {
    id,
    position: 0,
    modFlags: [],
    hasFace: true,
    width: 1080,
    height: 1350,
    uploadedAt: '2026-11-25T10:00:00.000Z',
    user: { ...person(n), age: 29, gender: 'woman', country: 'IR', verified: false },
    others: [],
    ...overrides,
  };
}

export function queueVideo(id: string, n = 1, overrides: Partial<AdminQueueVideo> = {}): AdminQueueVideo {
  return {
    id,
    modFlags: [],
    durationMs: 12_480,
    width: 720,
    height: 1280,
    uploadedAt: '2026-11-25T10:00:00.000Z',
    url: `https://cdn.test/pv/${id}.mp4`,
    posterUrl: `https://cdn.test/pv/${id}.webp`,
    user: { ...person(n), age: 29, gender: 'woman', country: 'IR', verified: false },
    ...overrides,
  };
}

/** A face check, sent `hours` ago with a week to be looked at. */
export function queueFace(id: string, n = 1, overrides: Partial<AdminQueueFace> = {}, hours = 3): AdminQueueFace {
  const sent = Date.now() - hours * 3_600_000;
  return {
    id,
    prompts: ['turn_right', 'smile'],
    durationMs: 9_120,
    sentAt: new Date(sent).toISOString(),
    expiresAt: new Date(sent + 7 * 86_400_000).toISOString(),
    photos: [0, 1].map((position) => ({
      id: `${id}${position}`,
      position,
      width: 1080,
      height: 1350,
      url: `https://cdn.test/p/${id}${position}-1080.webp`,
      thumbUrl: `https://cdn.test/p/${id}${position}-320.webp`,
    })),
    earlier: [],
    user: { ...person(n), age: 29, gender: 'woman', country: 'IR', verified: false },
    ...overrides,
  };
}

/** One page of the face check queue, with everyone who waits counted. */
export const facePage = (items: AdminQueueFace[], waiting = items.length, nextCursor: string | null = null): AdminFaceQueue => ({
  items,
  nextCursor,
  waiting,
  ...(items[0] ? { oldestAt: items[0].sentAt } : {}),
});

/** `GET /v1/admin/users/{id}/video`'s video. */
export function userVideo(id: string, overrides: Partial<AdminUserVideo> = {}): AdminUserVideo {
  return {
    id,
    status: 'review',
    modFlags: [],
    durationMs: 9_960,
    width: 720,
    height: 1280,
    uploadedAt: '2026-11-25T10:00:00.000Z',
    decidedAt: null,
    decidedBy: null,
    url: `https://cdn.test/pv/${id}.mp4`,
    posterUrl: `https://cdn.test/pv/${id}.webp`,
    ...overrides,
  };
}

export function textItem(n: number, overrides: Partial<AdminTextItem> = {}): AdminTextItem {
  return {
    user: person(n),
    version: 10 + n,
    about: { text: `About text ${n}`, state: 'checking' },
    job: null,
    prompts: [{ position: 0, promptId: 4, question: { en: 'A good day', fa: 'یک روز خوب' }, answer: `Answer ${n}`, status: 'checking' }],
    ...overrides,
  };
}

export function reportSummary(id: string, overrides: Partial<AdminReportSummary> = {}): AdminReportSummary {
  return {
    id,
    priority: 60,
    reason: 'harassment',
    context: 'chat',
    status: 'open',
    filedAt: '2026-11-25T09:00:00.000Z',
    reported: person(1, 'Reported One'),
    reporter: person(2, 'Reporter Two'),
    assignee: null,
    evidence: 'complete',
    filed: false,
    reporterNotified: false,
    ...overrides,
  };
}

export function reportDetail(id: string, overrides: Partial<AdminReportDetail> = {}): AdminReportDetail {
  return {
    ...reportSummary(id),
    locale: 'en',
    details: 'They kept writing after I asked them to stop.',
    conversationId: '5001',
    evidenceAt: '2026-11-25T09:01:00.000Z',
    filings: [
      {
        id,
        at: '2026-11-25T09:00:00.000Z',
        context: 'chat',
        reason: 'harassment',
        details: 'They kept writing after I asked them to stop.',
        conversationId: '5001',
        messages: 2,
        profile: { name: 'Reported One', about: 'Hello there', job: null, textState: 'approved', prompts: [], opener: { text: 'Coffee or tea?', status: 'approved' }, photos: [{ id: '71', status: 'approved' }] },
      },
    ],
    holds: [],
    filing: null,
    actions: [],
    otherOpen: [],
    history: [],
    ...overrides,
  };
}

export function hold(id: string, overrides: Partial<AdminHold> = {}): AdminHold {
  return {
    id,
    kind: 'authority',
    user: person(1, 'Held Person'),
    conversationId: null,
    reportId: '900',
    createdAt: '2026-11-24T10:00:00.000Z',
    createdBy: { id: '3', displayName: 'Mina' },
    authorityRef: 'REQ-7',
    evidenceCopiedAt: null,
    releasedAt: null,
    releasedBy: null,
    releasedReason: null,
    filing: null,
    ...overrides,
  };
}

export function appeal(id: string, overrides: Partial<AdminAppeal> = {}): AdminAppeal {
  return {
    id,
    status: 'open',
    body: 'I did not do this, please look again.',
    filedAt: '2026-11-25T08:00:00.000Z',
    decisionText: null,
    decidedAt: null,
    decidedBy: null,
    action: action('61', { kind: 'ban', reason: 'harassment', reasonText: 'You harassed other members.', appeal: null }),
    user: { ...person(3, 'Appealing Person'), status: 'banned' },
    history: [action('60', { kind: 'warning', reasonText: 'Please be kind.', standing: false })],
    locale: 'tr',
    ...overrides,
  };
}

export const page = <T>(items: T[], nextCursor: string | null = null) => ({ items, nextCursor });
