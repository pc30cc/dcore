import {
  DECK_WEIGHT_DEFAULTS,
  deckWeightKeys,
  type AdminAnnouncement,
  type AdminAnnouncementSummary,
  type AdminCampaign,
  type AdminCampaignAudience,
  type AdminCampaignSettings,
  type AdminCampaignSummary,
  type AdminDeckPreview,
  type AdminDeckSettings,
  type AdminFlag,
  type AdminFlagList,
  type AdminRef,
  type CampaignResults,
  type DeckPreviewEntry,
  type Permission,
} from '@app/shared';
import { adminWith } from './panel';

/** Push campaigns, in-app announcements, feature flags and the deck's settings as the admin API answers them, for the growth pages' tests. */

/** The seeded marketing role (`campaigns.*`, content.read, dashboard.read), expanded. */
export const MARKETING: Permission[] = ['campaigns.read', 'campaigns.write', 'campaigns.send', 'content.read', 'dashboard.read'];
export const marketer = adminWith(MARKETING, ['marketing']);
/** Writes drafts, cannot schedule them. */
export const drafter = adminWith(['campaigns.read', 'campaigns.write'], ['custom']);
/** Reads campaigns, flags and the deck; changes nothing. */
export const growthReader = adminWith(['campaigns.read', 'config.read'], ['custom']);
/** Changes flags and the deck (no campaigns). */
export const configWriter = adminWith(['config.read', 'config.write', 'users.read'], ['custom']);

export const MINA: AdminRef = { id: '12', displayName: 'Mina Karimi' };
export const VERSION = 'aaaaaaaaaaaaaaaaaaaaa1';
export const VERSION2 = 'bbbbbbbbbbbbbbbbbbbbb2';
export const TESTER = 'testaaaaaaaaa';

export function summaryOf(id: string, overrides: Partial<AdminCampaignSummary> = {}): AdminCampaignSummary {
  return { id, name: `Campaign ${id}`, status: 'draft', store: 'play', mode: 'now', updatedAt: '2026-11-29T08:00:00.000Z', results: null, ...overrides };
}

export function campaignOf(id: string, overrides: Partial<AdminCampaign> = {}): AdminCampaign {
  return {
    id,
    rev: 2,
    name: 'Voice notes',
    status: 'draft',
    message: { en: { title: 'Voice messages are here', body: 'Send a voice message in your chats.' } },
    link: { to: 'chats' },
    audience: { store: 'play', countries: [], genders: [], plans: [], inactiveDays: { min: null, max: null } },
    timing: { mode: 'now' },
    dailyCap: 1,
    ttlHours: 24,
    createdAt: '2026-11-28T08:00:00.000Z',
    updatedAt: '2026-11-29T08:00:00.000Z',
    createdBy: MINA,
    updatedBy: MINA,
    results: null,
    ...overrides,
  };
}

const MINUTE = 60_000;
const DAY = 86_400_000;

/** An instant `days` from now, on its minute (the editor's precision). */
export function daysFromNow(days: number): string {
  return new Date(Math.floor((Date.now() + days * DAY) / MINUTE) * MINUTE).toISOString();
}

export function announcementSummaryOf(id: string, overrides: Partial<AdminAnnouncementSummary> = {}): AdminAnnouncementSummary {
  return {
    id,
    name: `Announcement ${id}`,
    kind: 'banner',
    status: 'draft',
    store: null,
    languages: ['en'],
    startsAt: daysFromNow(1),
    endsAt: daysFromNow(8),
    updatedAt: '2026-12-09T08:00:00.000Z',
    ...overrides,
  };
}

export function announcementOf(id: string, overrides: Partial<AdminAnnouncement> = {}): AdminAnnouncement {
  return {
    id,
    rev: 2,
    name: 'Voice prompts',
    kind: 'banner',
    status: 'draft',
    store: null,
    texts: { en: { title: 'Voice prompts are here', body: 'Answer a prompt with your voice.', action: 'Try it' } },
    link: { to: 'profile_edit' },
    audience: { plans: 'any', minVersion: null, maxVersion: null },
    startsAt: daysFromNow(1),
    endsAt: daysFromNow(8),
    dismissible: true,
    createdAt: '2026-12-08T08:00:00.000Z',
    updatedAt: '2026-12-09T08:00:00.000Z',
    createdBy: MINA,
    updatedBy: MINA,
    counts: null,
    ...overrides,
  };
}

export function resultsOf(overrides: Partial<CampaignResults> = {}): CampaignResults {
  return { targeted: 1200, noDevice: 100, noText: 0, capped: 40, skipped: 10, late: 0, failed: 2, sent: 1000, devices: 1100, opened: 130, tracked: 400, returned: 52, final: false, ...overrides };
}

/** The plans a growth page offers (from the campaign settings or the flags list). */
export const PLAN_CHOICES = [
  { key: 'free', names: { en: 'Free', fa: 'رایگان' }, rank: 0 },
  { key: 'plus', names: { en: 'Plus', fa: 'پلاس' }, rank: 1 },
  { key: 'premium', names: { en: 'Premium', fa: 'پریمیوم' }, rank: 2 },
];

export function settingsOf(overrides: Partial<AdminCampaignSettings> = {}): AdminCampaignSettings {
  return { version: VERSION, quietHours: { start: '22:00', end: '09:00' }, ratePerMinute: 5000, maxPerDay: 3, plans: PLAN_CHOICES, ...overrides };
}

export function audienceOf(overrides: Partial<AdminCampaignAudience> = {}): AdminCampaignAudience {
  return { estimate: 1840, reachable: 1210, exact: false, byLanguage: { fa: 900, en: 250, tr: 60 }, ...overrides };
}

export function flagOf(key: string, overrides: Partial<AdminFlag> = {}): AdminFlag {
  return {
    id: String(key.length),
    key,
    description: '',
    enabled: true,
    percent: 100,
    rules: {},
    rev: 1,
    server: false,
    updatedAt: '2026-11-29T08:00:00.000Z',
    updatedBy: MINA,
    ...overrides,
  };
}

export function flagListOf(items: AdminFlag[]): AdminFlagList {
  return { items, catalog: [{ key: 'deck.trial', rules: ['countries', 'stores', 'plans'] }], plans: PLAN_CHOICES };
}

const REFILL = { queueSize: 200, refillBelow: 50, fetchLimit: 800, maxIdleDays: 30, idleSteps: [7, 14], likerChance: 0, dailyShowCap: 0 };

export function deckOf(overrides: Partial<AdminDeckSettings> = {}): AdminDeckSettings {
  return {
    version: VERSION,
    weights: { ...DECK_WEIGHT_DEFAULTS },
    trialWeights: null,
    refill: { ...REFILL },
    passReturnDays: 30,
    qualityPrior: 20,
    defaults: { weights: { ...DECK_WEIGHT_DEFAULTS }, refill: { ...REFILL }, passReturnDays: 30, qualityPrior: 20 },
    trialFlag: { key: 'deck.trial', exists: false, enabled: false, percent: 0 },
    ...overrides,
  };
}

const NO_PARTS = Object.fromEntries(deckWeightKeys.map((key) => [key, 0])) as DeckPreviewEntry['parts'];

function entry(id: string, rank: number, score: number): DeckPreviewEntry {
  return { user: { id, name: `Person ${rank}`, status: 'active' }, rank, score, parts: { ...NO_PARTS, dist: score / 2, active: score / 2 }, distance: '5', boosted: false, giving: 0.42 };
}

/** Someone who hides their distance: no distance term, no band. */
function hiddenEntry(id: string, rank: number, score: number): DeckPreviewEntry {
  return { ...entry(id, rank, score), parts: { ...NO_PARTS, dist: null, active: score }, distance: null };
}

export const VIEWER = 'viewaaaaaaaaa';

export function previewOf(withProposed: boolean): AdminDeckPreview {
  const current = [entry('aaaaaaaaaaaaa', 1, 2.5), entry('bbbbbbbbbbbbb', 2, 2.1), entry('ccccccccccccc', 3, 1.7), hiddenEntry('eeeeeeeeeeeee', 4, 1.3)];
  return {
    status: 'ready',
    viewer: { id: VIEWER, name: 'Nika Rahimi', status: 'active' },
    store: 'play',
    trial: false,
    pool: 420,
    seenDropped: 12,
    filteredOut: 30,
    likersHidden: 2,
    capped: 0,
    current,
    proposed: withProposed ? [entry('ccccccccccccc', 1, 2.9), entry('aaaaaaaaaaaaa', 2, 2.4), entry('ddddddddddddd', 3, 2.0)] : null,
  };
}
