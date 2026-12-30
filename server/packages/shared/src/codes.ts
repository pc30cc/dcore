import { z } from 'zod';

/**
 * Every enumeration is a `smallint` in PostgreSQL and a lowercase string on
 * the wire. This module is the one place the two meet: each table maps a
 * wire name to its code, and carries the words the SQL table comment uses
 * for it, so a test can hold the tables against the migrations' COMMENTs.
 *
 * Bit sets (flags columns) are listed as bit values: their codes are powers
 * of two and a column holds their sum.
 */

export interface CodeEntry {
  readonly code: number;
  /** The words the SQL comment uses for this code (`'waiting for a human'`), without notes in parentheses. */
  readonly sql: string;
}

/** Where a code table is documented in SQL: the table whose COMMENT lists it, and the key in that comment. */
export interface CodeSource {
  readonly table: string;
  readonly key: string;
}

export class CodeTable<N extends string> {
  readonly names: readonly N[];
  readonly codes: readonly number[];
  readonly source: CodeSource;
  readonly entries: Readonly<Record<N, CodeEntry>>;
  /** Names of the codes that never leave the server (a shadowban, a purged account). */
  readonly internal: readonly N[];
  /** zod schema of the wire name (every name, internal ones included). */
  readonly schema: z.ZodEnum<{ [K in N]: K }>;
  private readonly byCode: ReadonlyMap<number, N>;

  constructor(source: CodeSource, entries: Readonly<Record<N, CodeEntry>>, internal: readonly N[] = []) {
    this.source = source;
    this.entries = entries;
    this.names = Object.keys(entries) as N[];
    this.codes = this.names.map((name) => entries[name].code);
    this.internal = internal;
    const byCode = new Map<number, N>();
    for (const name of this.names) {
      const { code } = entries[name];
      if (!Number.isInteger(code) || code < 0 || code > 32_767) throw new RangeError(`${name}: ${code} is not a smallint code`);
      if (byCode.has(code)) throw new Error(`${source.table}.${source.key}: code ${code} is used twice`);
      byCode.set(code, name);
    }
    this.byCode = byCode;
    this.schema = z.enum(this.names as [N, ...N[]]);
  }

  /** The code of a wire name. */
  code(name: N): number {
    return this.entries[name].code;
  }

  /** The wire name of a code; throws on a code the table does not know (a database value out of range is a bug). */
  name(code: number): N {
    const name = this.byCode.get(code);
    if (name === undefined) throw new RangeError(`${this.source.table}.${this.source.key}: unknown code ${code}`);
    return name;
  }

  /** The wire name of a code, or `undefined`. */
  nameOrUndefined(code: number | null | undefined): N | undefined {
    return code === null || code === undefined ? undefined : this.byCode.get(code);
  }

  has(name: string): name is N {
    return Object.hasOwn(this.entries, name);
  }

  /** The names a client may see: every name but the internal ones. */
  get publicNames(): N[] {
    return this.names.filter((name) => !this.internal.includes(name));
  }
}

function codes<N extends string>(
  table: string,
  key: string,
  entries: Readonly<Record<N, readonly [code: number, sql: string]>>,
  internal: readonly NoInfer<N>[] = [],
): CodeTable<N> {
  const out = {} as Record<N, CodeEntry>;
  for (const name of Object.keys(entries) as N[]) {
    const [code, sql] = entries[name];
    out[name] = { code, sql };
  }
  return new CodeTable({ table, key }, out, internal);
}

/** Sum of bit values into a bitmask column, and back. */
export function toBitmask(bits: Iterable<number>): number {
  let mask = 0;
  for (const bit of bits) mask |= bit;
  return mask;
}

export function hasBit(mask: number, bit: number): boolean {
  return (mask & bit) === bit;
}

/** A set of codes as the bitmask `sum(1 << code)` (preferences.interested_in, preferences.intents). */
export function codesToMask(values: Iterable<number>): number {
  let mask = 0;
  for (const value of values) mask |= 1 << value;
  return mask;
}

export function maskToCodes(mask: number, candidates: readonly number[]): number[] {
  return candidates.filter((code) => (mask & (1 << code)) !== 0);
}

// ─── Accounts (0002) ─────────────────────────────────────────────────────

export const accountStatus = codes(
  'users',
  'status',
  {
    onboarding: [1, 'onboarding'],
    pending_review: [2, 'pending_review'],
    active: [3, 'active'],
    snoozed: [4, 'snoozed'],
    suspended: [5, 'suspended'],
    banned: [6, 'banned'],
    deleted: [7, 'deleted'],
    purged: [8, 'purged'],
  },
  ['purged'],
);
export type AccountStatus = (typeof accountStatus.names)[number];

export const gender = codes('users', 'gender', {
  woman: [1, 'woman'],
  man: [2, 'man'],
  nonbinary: [3, 'non-binary'],
});
export type Gender = (typeof gender.names)[number];

export const deletedVia = codes('users', 'deleted_via', {
  app: [1, 'app'],
  web: [2, 'web page'],
  admin: [3, 'admin'],
  under_age: [4, 'under-age refusal'],
});
export type DeletedVia = (typeof deletedVia.names)[number];

/**
 * users.install_source (0064): where the install that made the account came
 * from, mapped by the API from the installer the sign-up names; NULL (no
 * installer named) is `unknown` in the statistics.
 */
export const installSource = codes('users', 'install_source', {
  play: [1, 'Google Play'],
  bazaar: [2, 'Cafe Bazaar'],
  direct: [3, 'direct'],
  other: [4, 'other'],
});
export type InstallSource = (typeof installSource.names)[number];

/** users.flags bits. */
export const userFlags = codes('users', 'flags', { test_account: [1, 'test account'] });

export const consentKind = codes('user_consents', 'kind', {
  terms: [1, 'terms of service'],
  privacy: [2, 'privacy policy'],
  guidelines: [3, 'community guidelines'],
  sensitive_fields: [4, 'sensitive profile fields'],
  gender_matching: [5, 'matching on gender preference'],
  marketing_push: [6, 'marketing push'],
  selfie_biometrics: [7, 'selfie biometrics'],
});
export type ConsentKind = (typeof consentKind.names)[number];

/** The consents tied to a legal text version (`app_config legal.versions`). */
export const legalConsentKinds = ['terms', 'privacy', 'guidelines'] as const satisfies readonly ConsentKind[];
export type LegalConsentKind = (typeof legalConsentKinds)[number];

export const authProvider = codes('auth_identities', 'provider', {
  phone: [1, 'phone'],
  google: [2, 'Google'],
  apple: [3, 'Apple'],
});
export type AuthProvider = (typeof authProvider.names)[number];

export const platform = codes('devices', 'platform', { android: [1, 'android'], ios: [2, 'ios'] });

/**
 * The store a device, session, product or purchase belongs to. Wire names are
 * the ones the app sends in `X-Client` (`bazaar/12031`); `app_config` keys use
 * the SQL words (`cafe_bazaar`, `google_play`).
 */
export const store = codes(
  'devices',
  'store',
  {
    play: [1, 'google_play'],
    bazaar: [2, 'cafe_bazaar'],
    app_store: [3, 'app_store'],
  },
  ['app_store'],
);
export type StoreName = (typeof store.names)[number];
/** The stores an Android build ships in. */
export const appStores = ['bazaar', 'play'] as const satisfies readonly StoreName[];
export type AppStore = (typeof appStores)[number];
export const appStoreSchema = z.enum(appStores);

export const integrity = codes('devices', 'integrity', {
  unknown: [0, 'unknown/unsupported'],
  basic: [1, 'basic'],
  device: [2, 'device'],
  strong: [3, 'strong'],
  failed: [4, 'failed'],
});

/**
 * sessions.integrity: the tier of the Play Integrity verdict sent with the
 * code request a phone sign-in made its session from (0058). `none`: no
 * verdict was read; NULL in SQL (no tier) for sessions made any other way.
 */
export const sessionIntegrity = codes('sessions', 'integrity', {
  none: [0, 'none'],
  failed: [1, 'failed'],
  basic: [2, 'basic'],
  strong: [3, 'strong'],
});
export type SessionIntegrity = (typeof sessionIntegrity.names)[number];

export const revokeReason = codes('sessions', 'revoke_reason', {
  logout: [1, 'logout'],
  logout_all: [2, 'logout_all'],
  reuse_detected: [3, 'reuse_detected'],
  admin: [4, 'admin'],
  ban: [5, 'ban'],
  account_deleted: [6, 'account_deleted'],
  idle_expired: [7, 'idle_expired'],
});
export type RevokeReason = (typeof revokeReason.names)[number];

// ─── Profiles (0004) ─────────────────────────────────────────────────────

export const fieldType = codes('profile_field_defs', 'type', {
  single: [1, 'single choice'],
  multi: [2, 'multiple choice'],
  text: [3, 'short text'],
  number: [4, 'number'],
  country: [5, 'country'],
  place: [6, 'place'],
});
export type FieldType = (typeof fieldType.names)[number];

export const promptKind = codes('prompt_defs', 'kind', { text: [1, 'text answer'], voice: [2, 'voice answer'] });

export const intention = codes('profiles', 'intention', {
  serious: [1, 'serious relationship'],
  marriage: [2, 'marriage'],
  friendship: [3, 'friendship'],
  not_sure: [4, 'not sure'],
});
export type Intention = (typeof intention.names)[number];

/** profiles.text_state; profile_prompts.status and profile_openers.status use the same codes. */
export const textState = codes('profiles', 'text_state', {
  checking: [1, 'checking'],
  approved: [2, 'approved'],
  rejected: [3, 'rejected'],
});
export type TextState = (typeof textState.names)[number];

export const promptStatus = codes('profile_prompts', 'status', {
  checking: [1, 'checking'],
  approved: [2, 'approved'],
  rejected: [3, 'rejected'],
});

export const openerStatus = codes('profile_openers', 'status', {
  checking: [1, 'checking'],
  approved: [2, 'approved'],
  rejected: [3, 'rejected'],
});

export const photoStatus = codes('photos', 'status', {
  processing: [1, 'processing'],
  review: [2, 'waiting for a human'],
  approved: [3, 'approved'],
  rejected: [4, 'rejected'],
});
export type PhotoStatus = (typeof photoStatus.names)[number];

/** photos.mod_flags bits (automatic labels). */
export const photoModFlags = codes('photos', 'mod_flags', {
  nudity: [1, 'nudity'],
  violence: [2, 'violence'],
  text: [4, 'text'],
  possible_minor: [8, 'possible minor'],
  no_face: [16, 'no face'],
  duplicate: [32, 'duplicate/stolen'],
});

/** preferences.flags bits. */
export const preferenceFlags = codes('preferences', 'flags', {
  whole_country: [1, 'whole country'],
  verified_only: [2, 'verified profiles only'],
});

export const locationSource = codes('user_locations', 'source', {
  gps: [1, 'GPS'],
  city: [2, 'city chosen by hand'],
  network: [3, 'country from the network'],
});
export type LocationSource = (typeof locationSource.names)[number];

export const verificationMethod = codes('verifications', 'method', {
  selfie: [1, 'selfie liveness'],
  video: [2, 'video selfie'],
});

export const verificationStatus = codes('verifications', 'status', {
  started: [1, 'started'],
  review: [2, 'waiting for a human'],
  approved: [3, 'approved'],
  rejected: [4, 'rejected'],
  expired: [5, 'expired'],
  lapsed: [6, 'lapsed'],
});

/**
 * Why a face check got a no. `unreadable` is the worker's own code (the file
 * is not a clip it can prepare) and costs the person none of their starts;
 * an admin decides with another.
 */
export const verificationRejectReason = codes('verifications', 'reject_reason', {
  not_same_person: [1, 'not the same person'],
  prompts_not_followed: [2, 'the movements were not made'],
  unclear: [3, 'too dark or unclear'],
  several_people: [4, 'more than one person'],
  unreadable: [5, 'unreadable file'],
  other: [6, 'other'],
});
export type VerificationRejectReason = (typeof verificationRejectReason.names)[number];

/** The movements a face check may ask for (`verifications.prompts`, two of them in the order asked). */
export const verificationPrompt = codes('verifications', 'prompts', {
  turn_right: [1, 'turn right'],
  turn_left: [2, 'turn left'],
  smile: [3, 'smile'],
  blink: [4, 'blink'],
});
export type VerificationPrompt = (typeof verificationPrompt.names)[number];

/**
 * profiles.ui_template (0025, 3 since 0066): the visual template a person
 * chose. `default` follows the admin panel's default, `system` the device's
 * dark mode in the app; the other names are the ids of `uiTemplates`
 * (templates.ts). The names equal `templateChoices`, held by a test. Codes
 * never move.
 */
export const uiTemplateChoice = codes('profiles', 'ui_template', {
  default: [0, 'default'],
  neon: [1, 'neon'],
  white: [2, 'white'],
  system: [3, 'system'],
});

// ─── Social (0005) ───────────────────────────────────────────────────────

export const matchState = codes('matches', 'state', {
  active: [1, 'active'],
  unmatched: [2, 'unmatched'],
  blocked: [3, 'ended by a block'],
  account_gone: [4, 'ended by a ban or deletion'],
  admin: [5, 'ended by an admin'],
});

export const matchSource = codes('matches', 'source', {
  like: [1, 'mutual like'],
  super_like: [2, 'super like'],
  request: [3, 'message request accepted'],
  item_like: [4, 'like on a photo or prompt'],
  social: [5, 'social mode'],
});
export type ConversationSource = (typeof matchSource.names)[number];

/** matches.flags bits. */
export const matchFlags = codes('matches', 'flags', {
  lo_calls: [1, 'user_lo allows calls'],
  hi_calls: [2, 'user_hi allows calls'],
  lo_muted: [4, 'user_lo muted'],
  hi_muted: [8, 'user_hi muted'],
});

export const likeKind = codes('likes', 'kind', { like: [1, 'like'], superlike: [2, 'super like'] });
export type LikeKind = (typeof likeKind.names)[number];

export const likeItemKind = codes('likes', 'item_kind', {
  profile: [0, 'the profile'],
  photo: [1, 'a photo'],
  prompt: [2, 'a prompt'],
});

export const requestStatus = codes('message_requests', 'status', {
  pending: [1, 'pending'],
  accepted: [2, 'accepted'],
  declined: [3, 'declined'],
  expired: [4, 'expired'],
  withdrawn: [5, 'withdrawn or the sender left'],
});

export const messageKind = codes('messages', 'kind', {
  text: [1, 'text'],
  image: [2, 'image'],
  voice: [3, 'voice'],
  gif: [4, 'GIF'],
  call: [5, 'call line'],
  like_note: [6, 'like note'],
  reaction: [7, 'reaction'],
  unsend: [8, 'unsend'],
});
export type MessageKind = (typeof messageKind.names)[number];

/** messages.flags bits. */
export const messageFlags = codes('messages', 'flags', {
  risky: [1, 'risky pattern'],
  hidden: [2, 'hidden by moderation'],
  warned: [4, 'sent after an "are you sure?" warning'],
  body_removed: [8, 'body removed after an unsend'],
  view_once: [16, 'view-once photo'],
  view_once_opened: [32, 'view-once photo opened'],
  view_once_cleared: [64, 'view-once file deleted'],
  harsh: [128, 'offensive term let through'],
});

export const reportContext = codes('reports', 'context', {
  profile: [1, 'profile'],
  chat: [2, 'chat'],
  photo: [3, 'photo'],
  call: [4, 'call'],
  social: [5, 'social'],
});

export const reportReason = codes('reports', 'reason', {
  fake: [1, 'fake'],
  harassment: [2, 'harassment'],
  inappropriate: [3, 'inappropriate content'],
  scam: [4, 'scam'],
  under_18: [5, 'under 18'],
  threat: [6, 'threat or danger'],
  spam: [7, 'spam'],
  child_safety: [8, 'child safety'],
  other: [99, 'other'],
});
export type ReportReason = (typeof reportReason.names)[number];

export const reportStatus = codes('reports', 'status', {
  open: [1, 'open'],
  in_review: [2, 'in review'],
  actioned: [3, 'actioned'],
  dismissed: [4, 'dismissed'],
  duplicate: [5, 'duplicate'],
});

/**
 * reports.resolution (0027): how a report was closed. 1-6 close it with an
 * action (status actioned), 11-14 without one (status dismissed; a
 * duplicate is status duplicate).
 */
export const reportResolution = codes('reports', 'resolution', {
  warning: [1, 'warning'],
  suspension: [2, 'suspension'],
  ban: [3, 'ban'],
  shadowban: [4, 'shadowban'],
  content_removed: [5, 'content removed'],
  other_action: [6, 'other action'],
  no_violation: [11, 'no violation'],
  not_enough_evidence: [12, 'not enough evidence'],
  duplicate: [13, 'duplicate'],
  other: [14, 'other'],
});
export type ReportResolution = (typeof reportResolution.names)[number];
/** Resolutions that close a report with an action (`POST /reports/{id}/resolve`). */
export const ACTION_RESOLUTIONS = ['warning', 'suspension', 'ban', 'shadowban', 'content_removed', 'other_action'] as const satisfies readonly ReportResolution[];
/** Resolutions that close a report without one (`POST /reports/{id}/dismiss`). */
export const CLOSE_RESOLUTIONS = ['no_violation', 'not_enough_evidence', 'duplicate', 'other'] as const satisfies readonly ReportResolution[];

/** report_filings.authority: who a report was filed with. */
export const filingAuthority = codes('report_filings', 'authority', {
  ncmec: [1, 'NCMEC CyberTipline'],
  national_hotline: [2, 'a national child-safety hotline'],
  police: [3, 'police'],
  other: [9, 'other'],
});
export type FilingAuthority = (typeof filingAuthority.names)[number];

export const callKind = codes('calls', 'kind', { audio: [1, 'audio'], video: [2, 'video'] });
export type CallKind = (typeof callKind.names)[number];

export const callOutcome = codes('calls', 'outcome', {
  completed: [1, 'completed'],
  declined: [2, 'declined'],
  cancelled: [3, 'cancelled'],
  missed: [4, 'missed'],
  failed: [5, 'failed'],
});
export type CallOutcome = (typeof callOutcome.names)[number];

export const callEndedBy = codes('calls', 'ended_by', { caller: [1, 'caller'], callee: [2, 'callee'], system: [3, 'system'] });

/** calls.end_reason. `callee_busy` is internal: both people see a missed call. */
export const callEndReason = codes(
  'calls',
  'end_reason',
  {
    hangup: [1, 'hangup'],
    declined: [2, 'declined'],
    cancelled: [3, 'cancelled'],
    ring_timeout: [4, 'ring timeout'],
    peer_left: [5, 'peer left'],
    room_gone: [6, 'room gone'],
    connect_timeout: [7, 'connect timeout'],
    room_failed: [8, 'room failed'],
    expired: [9, 'expired'],
    callee_busy: [10, 'callee busy'],
  },
  ['callee_busy'],
);

// ─── Moderation and admin (0008) ─────────────────────────────────────────

/**
 * moderation_actions.kind. Only warnings, suspensions and bans are shown to
 * their subject (with the reason and an appeal); a shadowban never is.
 */
export const moderationKind = codes(
  'moderation_actions',
  'kind',
  {
    warning: [1, 'warning'],
    suspension: [2, 'suspension'],
    ban: [3, 'ban'],
    shadowban: [4, 'shadowban'],
    lift: [5, 'lift'],
    photo_rejected: [6, 'photo rejected'],
    text_rejected: [7, 'text rejected'],
    verification_revoked: [8, 'verification revoked by an admin'],
    device_ban: [9, 'device or phone ban'],
    sessions_revoked: [10, 'sessions revoked'],
  },
  ['shadowban'],
);
export type ModerationKind = (typeof moderationKind.names)[number];
/** The kinds a person sees in the app, in `GET /v1/me` and `GET /v1/me/moderation`. */
export const visibleModerationKinds = ['warning', 'suspension', 'ban'] as const satisfies readonly ModerationKind[];
export type VisibleModerationKind = (typeof visibleModerationKinds)[number];

/**
 * moderation_actions.reason_code (0026): why a warning, suspension, ban or
 * shadowban was given. The text the person reads is written per action
 * (`reason_text`); the panel pre-fills it from the code's label.
 */
export const moderationReason = codes('moderation_actions', 'reason_code', {
  fake: [1, 'fake profile'],
  harassment: [2, 'harassment'],
  inappropriate: [3, 'inappropriate content'],
  scam: [4, 'scam or fraud'],
  under_18: [5, 'under 18'],
  threat: [6, 'threats or violence'],
  spam: [7, 'spam'],
  child_safety: [8, 'child safety'],
  hate: [9, 'hate speech'],
  ban_evasion: [10, 'ban evasion'],
  other: [99, 'other'],
});
export type ModerationReason = (typeof moderationReason.names)[number];

/** profiles.text_reject_reason, profile_prompts.reject_reason (0026) and profile_openers.reject_reason (0084): why a text was rejected. */
export const textRejectReason = codes('profiles', 'text_reject_reason', {
  contact_details: [1, 'contact details or links'],
  offensive: [2, 'offensive or hateful language'],
  sexual: [3, 'sexual content'],
  commercial: [4, 'advertising or selling'],
  impersonation: [5, 'pretending to be someone else'],
  other: [6, 'other'],
});
export type TextRejectReason = (typeof textRejectReason.names)[number];

/**
 * photos.reject_reason (0026, 0085): why a photo was rejected; the worker sets `low_quality` and `unreadable`, and
 * `dress` is given only while app_config `photos.rules` offers it.
 */
export const photoRejectReason = codes('photos', 'reject_reason', {
  no_face: [1, 'no face visible'],
  nudity: [2, 'nudity or sexual content'],
  violence: [3, 'violence'],
  text_or_contact: [4, 'text or contact details'],
  someone_else: [5, 'someone else'],
  low_quality: [6, 'blurry or too small'],
  minor: [7, 'a minor in the photo'],
  unreadable: [8, 'unreadable file'],
  other: [9, 'other'],
  dress: [10, 'dress against the rules'],
});
export type PhotoRejectReason = (typeof photoRejectReason.names)[number];

export const appealStatus = codes('appeals', 'status', {
  open: [1, 'open'],
  upheld: [2, 'upheld'],
  overturned: [3, 'overturned'],
});
export type AppealStatus = (typeof appealStatus.names)[number];

export const deviceBanKind = codes('device_bans', 'kind', {
  device: [1, 'device key'],
  phone: [2, 'phone number'],
  google: [3, 'Google account'],
});
export type DeviceBanKind = (typeof deviceBanKind.names)[number];

/** banned_terms.match_kind: how a term is looked for in folded text. */
export const bannedTermMatch = codes('banned_terms', 'match_kind', {
  substring: [1, 'substring'],
  word: [2, 'whole word'],
  regex: [3, 'regular expression'],
});
export type BannedTermMatch = (typeof bannedTermMatch.names)[number];

/** banned_terms.severity: what a text holding the term gets. */
export const bannedTermSeverity = codes('banned_terms', 'severity', {
  ask: [1, 'ask "are you sure?"'],
  flag: [2, 'allow and flag for review'],
  refuse: [3, 'refuse'],
});
export type BannedTermSeverity = (typeof bannedTermSeverity.names)[number];

/** banned_terms.scope: where a term applies (bit values; the column holds their sum). */
export const bannedTermScope = codes('banned_terms', 'scope', {
  name: [1, 'name'],
  about: [2, 'about'],
  prompts: [4, 'prompts'],
  messages: [8, 'messages'],
  job: [16, 'job title'],
});
export type BannedTermScope = (typeof bannedTermScope.names)[number];

export const legalHoldKind = codes('legal_holds', 'kind', {
  child_safety: [1, 'child safety'],
  threat: [2, 'threat or violence'],
  authority: [3, 'request from an authority'],
});
export type LegalHoldKind = (typeof legalHoldKind.names)[number];

export const supportTicketStatus = codes('support_tickets', 'status', {
  open: [1, 'open'],
  answered: [2, 'waiting for the user'],
  closed: [3, 'closed'],
});
export type SupportTicketStatus = (typeof supportTicketStatus.names)[number];

/** audit_log.target_type: what an audit row is about (`targetId` names the row of that kind). */
export const auditTarget = codes('audit_log', 'target_type', {
  none: [0, 'none'],
  user: [1, 'user'],
  photo: [2, 'photo'],
  report: [3, 'report'],
  appeal: [4, 'appeal'],
  purchase: [5, 'purchase'],
  config: [6, 'config'],
  admin: [7, 'admin'],
  campaign: [8, 'campaign'],
  ticket: [9, 'ticket'],
  verification: [10, 'verification'],
  message: [11, 'message'],
  feature_flag: [12, 'feature flag'],
  i18n_string: [13, 'i18n string'],
  product: [14, 'product'],
  plan: [15, 'plan'],
  legal_hold: [16, 'legal hold'],
  banned_term: [17, 'banned term'],
  device_ban: [18, 'device ban'],
  profile_field: [19, 'profile field'],
  prompt: [20, 'prompt'],
  support_reply: [21, 'support reply'],
  support_tag: [22, 'support tag'],
  storage: [23, 'storage'],
  announcement: [24, 'announcement'],
  help_article: [25, 'help article'],
  app_fault: [26, 'app fault'],
  picture: [27, 'picture'],
});
export type AuditTarget = (typeof auditTarget.names)[number];

/** admin_sessions.revoke_reason (0023). */
export const adminRevokeReason = codes('admin_sessions', 'revoke_reason', {
  logout: [1, 'logout'],
  logout_all: [2, 'logout_all'],
  reuse_detected: [3, 'reuse_detected'],
  owner: [4, 'owner'],
  disabled: [5, 'disabled'],
  password_changed: [6, 'password_changed'],
  totp_reset: [7, 'totp_reset'],
});
export type AdminRevokeReason = (typeof adminRevokeReason.names)[number];

// ─── Billing (0007) ──────────────────────────────────────────────────────

export const productKind = codes('store_products', 'kind', {
  subscription: [1, 'auto-renewing subscription'],
  consumable: [2, 'consumable'],
});

export const walletItem = codes('store_products', 'grant_item', {
  superlike: [1, 'super like'],
  boost: [2, 'boost'],
  spotlight: [3, 'spotlight'],
  dm: [4, 'direct message'],
});
export type WalletItem = (typeof walletItem.names)[number];

export const purchaseState = codes('store_purchases', 'state', {
  pending: [1, 'pending'],
  active: [2, 'active'],
  canceled: [3, 'canceled'],
  grace: [4, 'in grace period'],
  on_hold: [5, 'on hold'],
  paused: [6, 'paused'],
  expired: [7, 'expired'],
  revoked: [8, 'revoked/refunded'],
  replaced: [9, 'replaced by a linked token'],
  consumed: [10, 'consumed'],
  unclaimed: [11, 'unclaimed'],
  purchased: [12, 'purchased'],
});

export const productBadge = codes(
  'store_products',
  'badge',
  {
    none: [0, 'none'],
    popular: [1, 'most popular'],
    best_value: [2, 'best value'],
    new: [3, 'new'],
  },
  ['none'],
);

/** plans.badge (0024): the same marks as a product's, shown with the plan on the paywall. */
export const planBadge = codes(
  'plans',
  'badge',
  {
    none: [0, 'none'],
    popular: [1, 'most popular'],
    best_value: [2, 'best value'],
    new: [3, 'new'],
  },
  ['none'],
);

/** store_events.event: the kind of state change an event row records. */
export const storeEventKind = codes('store_events', 'event', {
  verified: [1, 'verified'],
  renewed: [2, 'renewed'],
  auto_renew_off: [3, 'auto-renew off'],
  auto_renew_on: [4, 'auto-renew on/restarted'],
  grace: [5, 'grace'],
  on_hold: [6, 'on hold'],
  recovered: [7, 'recovered'],
  paused: [8, 'paused'],
  expired: [9, 'expired'],
  revoked: [10, 'revoked or refunded'],
  replaced: [11, 'replaced'],
  acknowledged: [12, 'acknowledged'],
  consumed: [13, 'consumed'],
  credited: [14, 'credited'],
  other: [99, 'other'],
});

/** store_events.source: what made the server look at the purchase. */
export const storeEventSource = codes('store_events', 'source', {
  app: [1, 'app'],
  rtdn: [2, 'Play RTDN'],
  recheck: [3, 'scheduled re-check'],
  voided: [4, 'Play voided purchases list'],
  admin: [5, 'admin'],
  restore: [6, 'restore'],
  bazaar: [7, 'Bazaar validation'],
});

export const subscriptionStatus = codes('subscriptions', 'status', {
  renewing: [1, 'active and renewing'],
  until_expiry: [2, 'active until expires_at'],
  grace: [3, 'grace period'],
  granted: [4, 'granted'],
});

export const ledgerReason = codes('wallet_ledger', 'reason', {
  purchase: [1, 'purchase credit'],
  use: [2, 'use'],
  refund: [3, 'refund reversal'],
  gift: [4, 'admin gift'],
  referral: [5, 'referral reward'],
  allowance: [6, 'plan allowance'],
  expiry: [7, 'expiry'],
  correction: [8, 'admin correction'],
  restored: [9, 'restored'],
  /** The super like of an account's first passed face check (once in its life). */
  face_check: [10, 'face check'],
});

/**
 * users.notify_flags bits (migration 0010): which pushes a person gets, and
 * whether they show the message text and names (`previews`).
 */
export const notifyFlags = codes('users', 'notify_flags', {
  messages: [1, 'messages'],
  matches: [2, 'matches'],
  likes: [4, 'likes'],
  calls: [8, 'calls'],
  offers: [16, 'offers'],
  previews: [32, 'previews'],
});
export type NotifyFlag = (typeof notifyFlags.names)[number];
/** messages, matches, likes and calls on; offers and previews off. */
export const NOTIFY_FLAGS_DEFAULT = 15;

// dashboard

// content
/** help_articles.topic: the help page's sections, in the order the app shows them. */
export const helpTopic = codes('help_articles', 'topic', {
  account: [1, 'account'],
  profile: [2, 'profile'],
  matching: [3, 'matching'],
  chat_calls: [4, 'chat and calls'],
  safety: [5, 'safety'],
  subscriptions: [6, 'subscriptions'],
  privacy: [7, 'privacy'],
  sign_in: [8, 'sign in'],
});
export type HelpTopic = (typeof helpTopic.names)[number];

/** help_articles.status: a draft is the panel's own; a published one is served. */
export const helpArticleStatus = codes('help_articles', 'status', {
  draft: [1, 'draft'],
  published: [2, 'published'],
});
export type HelpArticleStatus = (typeof helpArticleStatus.names)[number];

// revenue
/** gift_groups.what: what everybody in the group is given. */
export const groupGiftKind = codes('gift_groups', 'what', {
  superlike: [1, 'super like'],
  boost: [2, 'boost'],
  plan_days: [3, 'plan days'],
});
export type GroupGiftKind = (typeof groupGiftKind.names)[number];

export const groupGiftState = codes('gift_groups', 'state', {
  running: [1, 'running'],
  done: [2, 'done'],
  stopped: [3, 'stopped'],
});
export type GroupGiftState = (typeof groupGiftState.names)[number];

/** gift_group_people.state: what became of each person of a group gift. */
export const groupGiftPersonState = codes('gift_group_people', 'state', {
  waiting: [1, 'waiting'],
  given: [2, 'given'],
  left_out: [3, 'left out'],
});

// growth
/** push_campaigns.status: a campaign's life (only a draft changes; scheduled and sending ones can be cancelled). */
export const campaignStatus = codes('push_campaigns', 'status', {
  draft: [1, 'draft'],
  scheduled: [2, 'scheduled'],
  sending: [3, 'sending'],
  done: [4, 'done'],
  cancelled: [5, 'cancelled'],
  failed: [6, 'failed'],
});
export type CampaignStatus = (typeof campaignStatus.names)[number];

/** push_campaigns.send_mode: when the pushes go. */
export const campaignSendMode = codes('push_campaigns', 'send_mode', {
  now: [1, 'now'],
  at: [2, 'at'],
  local: [3, 'local'],
});
export type CampaignSendMode = (typeof campaignSendMode.names)[number];

/** announcements.kind: how the app shows an announcement. */
export const announcementKind = codes('announcements', 'kind', {
  banner: [1, 'banner'],
  dialog: [2, 'dialog'],
});
export type AnnouncementKind = (typeof announcementKind.names)[number];

/** announcements.status: a draft and a published one change; an ended one is kept as it was. */
export const announcementStatus = codes('announcements', 'status', {
  draft: [1, 'draft'],
  published: [2, 'published'],
  ended: [3, 'ended'],
});
export type AnnouncementStatus = (typeof announcementStatus.names)[number];

/** referrals.status: a claim waits for the invitee to qualify, then is rewarded, refused or expired. */
export const referralStatus = codes('referrals', 'status', {
  pending: [1, 'pending'],
  rewarded: [2, 'rewarded'],
  refused: [3, 'refused'],
  expired: [4, 'expired'],
});
export type ReferralStatus = (typeof referralStatus.names)[number];

/** referrals.refuse_reason: why a claim earned the inviter nothing. */
export const referralRefuseReason = codes('referrals', 'refuse_reason', {
  self: [1, 'self'],
  same_device: [2, 'same device'],
  inviter_inactive: [3, 'inviter not active'],
  cap_reached: [4, 'cap reached'],
  invitee_left: [5, 'invitee left'],
  /** The invitee has hidden the inviter's number: the invitee is rewarded, the inviter is told nothing. */
  inviter_hidden: [6, 'inviter hidden'],
});
export type ReferralRefuseReason = (typeof referralRefuseReason.names)[number];

/** social_plans.status: open, full at capacity, cancelled by the host, ended (6 h after the start), removed by the panel. */
export const socialPlanStatus = codes('social_plans', 'status', {
  open: [1, 'open'],
  full: [2, 'full'],
  cancelled: [3, 'cancelled'],
  ended: [4, 'ended'],
  removed: [5, 'removed'],
});
export type SocialPlanStatusName = (typeof socialPlanStatus.names)[number];

/** social_plan_requests.status. */
export const socialPlanRequestStatus = codes('social_plan_requests', 'status', {
  pending: [1, 'pending'],
  accepted: [2, 'accepted'],
  declined: [3, 'declined'],
  withdrawn: [4, 'withdrawn'],
});
export type SocialPlanRequestStatusName = (typeof socialPlanRequestStatus.names)[number];

// app
/** A new profile's review while the account waits (`pending_review`, 0038). */
export const profileReviewState = codes('profile_reviews', 'state', {
  waiting: [1, 'waiting'],
  needs_changes: [2, 'needs_changes'],
  rejected: [3, 'rejected'],
});
export type ProfileReviewState = (typeof profileReviewState.names)[number];

// Storage pool (0042). The wire names are the stored shapes' (`api/adminStorage.ts`: storageKinds,
// storageS3Presets, storageMemberStatuses, storageCopiesValues), whose types these tables share.
/** storage_members.kind: the driver. */
export const storageKind = codes('storage_members', 'kind', {
  s3: [1, 's3'],
  ftp: [2, 'ftp'],
});

/** storage_members.preset: an S3 member's preset (an FTP member keeps 1). */
export const storagePreset = codes('storage_members', 'preset', {
  generic: [1, 'generic'],
  r2: [2, 'r2'],
  arvan: [3, 'arvan'],
  minio: [4, 'minio'],
});

/** storage_members.status. */
export const storageMemberStatus = codes('storage_members', 'status', {
  off: [1, 'off'],
  on: [2, 'on'],
  emptying: [3, 'emptying'],
  removed: [4, 'removed'],
  abandoned: [5, 'abandoned'],
});

/** storage_members.copies: which variant sizes a member keeps. */
export const storageCopies = codes('storage_members', 'copies', {
  all: [1, 'all sizes'],
  largest: [2, 'largest only'],
});

/** storage_places.role: a bucket of an S3 member, or an FTP member's folder. */
export const storagePlaceRole = codes('storage_places', 'role', {
  private: [1, 'private bucket'],
  media: [2, 'media bucket'],
  folder: [3, 'folder'],
});
export type StoragePlaceRole = (typeof storagePlaceRole.names)[number];

/** storage_member_state.dirty_reason: why the repair set has entries. */
export const storageDirtyReason = codes('storage_member_state', 'dirty_reason', {
  copy_failed: [1, 'copy failed'],
  check_missing: [2, 'check missing'],
  check_mismatch: [3, 'check mismatch'],
});
export type StorageDirtyReason = (typeof storageDirtyReason.names)[number];

/** storage_member_state.walk_reason: why only a full sync walk can repair a member. */
export const storageWalkReason = codes('storage_member_state', 'walk_reason', {
  enqueue_failed: [1, 'enqueue failed'],
  repair_overflow: [2, 'repair set over its cap'],
  repair_lost: [3, 'repair set lost'],
  primary_moved: [4, 'primary moved'],
});
export type StorageWalkReason = (typeof storageWalkReason.names)[number];

/** storage_deletes.kind: a photo row deleted (every store), or rejected or hidden (the mirrors only). */
export const storageDeleteKind = codes('storage_deletes', 'kind', {
  gone: [1, 'gone'],
  rejected: [2, 'rejected or hidden'],
});
export type StorageDeleteKind = (typeof storageDeleteKind.names)[number];

/** storage_delete_targets.last_error: why the last attempt at a target proved nothing. */
export const storageDeleteError = codes('storage_delete_targets', 'last_error', {
  not_proven: [1, 'not proven'],
  connection: [2, 'connection'],
  auth: [3, 'auth'],
  rate_or_auth: [4, 'rate or auth'],
  bucket_missing: [5, 'bucket missing'],
  clock_skew: [6, 'clock skew'],
  throttle: [7, 'throttled'],
  redirect_refused: [8, 'redirect refused'],
  versioning: [9, 'versioning or object lock'],
  mark_missing: [10, 'mark missing'],
  temp_left: [11, 'temporary file left'],
  deadline: [12, 'deadline'],
  other: [13, 'other'],
});
export type StorageDeleteError = (typeof storageDeleteError.names)[number];

// support
/** support_tickets.category: what a request is about (fixed; the labels are panel texts `catalog.support.<name>`). */
export const supportCategory = codes('support_tickets', 'category', {
  account: [1, 'account'],
  billing: [2, 'billing'],
  safety: [3, 'safety'],
  bug: [4, 'bug'],
  privacy: [5, 'privacy and data'],
  feedback: [6, 'feedback'],
  other: [7, 'other'],
});
export type SupportCategory = (typeof supportCategory.names)[number];

/** support_tickets.closed_reason: who or what closed a request. */
export const supportClosedReason = codes('support_tickets', 'closed_reason', {
  staff: [1, 'staff'],
  user: [2, 'the user'],
  inactive: [3, 'no reply'],
  account_deleted: [4, 'account deleted'],
});
export type SupportClosedReason = (typeof supportClosedReason.names)[number];

/** support_messages.kind: a message the person reads, or a note only staff read. */
export const supportMessageKind = codes('support_messages', 'kind', {
  message: [1, 'message'],
  note: [2, 'internal note'],
});
export type SupportMessageKind = (typeof supportMessageKind.names)[number];

// system
/** backup_runs.outcome: how a pg-backup run ended (where it stopped). */
export const backupOutcome = codes('backup_runs', 'outcome', {
  done: [0, 'done'],
  not_written: [1, 'not written'],
  upload_failed: [2, 'upload failed'],
  offsite_settings: [3, 'off-site settings unusable'],
  offsite_kept: [4, 'off-site copies kept'],
  prune_failed: [5, 'prune failed'],
});
export type BackupOutcome = (typeof backupOutcome.names)[number];

/** backup_runs.offsite: whether a run's file went off-site. */
export const backupOffsite = codes('backup_runs', 'offsite', {
  none: [0, 'not set up'],
  uploaded: [1, 'uploaded'],
  not_uploaded: [2, 'not uploaded'],
});
export type BackupOffsite = (typeof backupOffsite.names)[number];

/** restore_drills.outcome: how a pg-restore-drill run ended. */
export const restoreDrillOutcome = codes('restore_drills', 'outcome', {
  done: [0, 'done'],
  no_backup: [1, 'no backup'],
  restore_failed: [2, 'restore failed'],
  checks_failed: [3, 'checks failed'],
  no_room: [4, 'no room'],
  interrupted: [5, 'interrupted'],
  copy_left: [6, 'copy left on the disk'],
});
export type RestoreDrillOutcome = (typeof restoreDrillOutcome.names)[number];

/**
 * app_faults.kind: how the app ended (`crash`), stopped answering (`anr`), or was ended by its native code (`native`)
 * or by the phone for want of memory (`memory`).
 */
export const crashKind = codes('app_faults', 'kind', {
  crash: [1, 'crash'],
  anr: [2, 'anr'],
  native: [3, 'native'],
  memory: [4, 'memory'],
});
export type CrashKind = (typeof crashKind.names)[number];

/** app_fault_facets.facet: what a fault's reports are counted by. */
export const crashFacet = codes('app_fault_facets', 'facet', {
  phone: [1, 'phone'],
  android: [2, 'android'],
  screen: [3, 'screen'],
  store: [4, 'store'],
});
export type CrashFacet = (typeof crashFacet.names)[number];

/**
 * devices.news: how a phone asks for its news besides FCM: not at all, now and then from a background job (`checks`),
 * or over one quiet connection it keeps (`live`).
 */
export const deviceNews = codes('devices', 'news', {
  none: [0, 'none'],
  checks: [1, 'checks'],
  live: [2, 'live'],
});
export type DeviceNews = (typeof deviceNews.names)[number];

/** Every table, for the test that holds them against the SQL comments. */
export const codeTables: readonly CodeTable<string>[] = [
  accountStatus,
  gender,
  deletedVia,
  installSource,
  userFlags,
  consentKind,
  authProvider,
  platform,
  store,
  integrity,
  sessionIntegrity,
  revokeReason,
  fieldType,
  promptKind,
  intention,
  textState,
  promptStatus,
  openerStatus,
  photoStatus,
  photoModFlags,
  preferenceFlags,
  locationSource,
  verificationMethod,
  verificationStatus,
  verificationRejectReason,
  verificationPrompt,
  uiTemplateChoice,
  matchState,
  matchSource,
  matchFlags,
  likeKind,
  likeItemKind,
  requestStatus,
  messageKind,
  messageFlags,
  reportContext,
  reportReason,
  reportStatus,
  reportResolution,
  filingAuthority,
  callKind,
  callOutcome,
  callEndedBy,
  callEndReason,
  moderationKind,
  moderationReason,
  textRejectReason,
  photoRejectReason,
  appealStatus,
  deviceBanKind,
  bannedTermMatch,
  bannedTermSeverity,
  bannedTermScope,
  legalHoldKind,
  supportTicketStatus,
  auditTarget,
  adminRevokeReason,
  productKind,
  walletItem,
  purchaseState,
  productBadge,
  planBadge,
  storeEventKind,
  storeEventSource,
  subscriptionStatus,
  ledgerReason,
  notifyFlags,

  // dashboard

  // content
  helpTopic,
  helpArticleStatus,

  // revenue
  groupGiftKind,
  groupGiftState,
  groupGiftPersonState,

  // growth
  campaignStatus,
  campaignSendMode,
  announcementKind,
  announcementStatus,
  referralStatus,
  referralRefuseReason,
  socialPlanStatus,
  socialPlanRequestStatus,

  // app
  profileReviewState,
  storageKind,
  storagePreset,
  storageMemberStatus,
  storageCopies,
  storagePlaceRole,
  storageDirtyReason,
  storageWalkReason,
  storageDeleteKind,
  storageDeleteError,

  // support
  supportCategory,
  supportClosedReason,
  supportMessageKind,

  // system
  backupOutcome,
  backupOffsite,
  restoreDrillOutcome,
  crashKind,
  crashFacet,
  deviceNews,
];
