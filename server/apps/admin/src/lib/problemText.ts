import {
  ADMIN_PASSWORD_MAX,
  ADMIN_PASSWORD_MIN,
  AUDIT_EXPORT_MAX_ROWS,
  isPermission,
  ORIGINS_BOOTSTRAP_MAX,
  ORIGINS_PER_ROLE_MAX,
  ORIGINS_URL_MAX,
  PENALTY_MAX_DAYS,
  type AdminConflictReason,
  type AdminErrorCode,
  type AdminFieldCode,
  type AdminForbiddenReason,
  type ErrorCode,
  type Locale,
} from '@app/shared';
import type { MessageKey } from '@/i18n/messages';
import type { Translate } from '@/i18n/translate';
import type { ApiError } from './http';

/**
 * A failed admin call in the panel's words. The API names each refusal with
 * a machine word (shared `adminProblems.ts`: a 409's and a 403's `reason`,
 * a field issue's `code`), which these tables word; the API's English
 * `detail` is never the sentence, only a secondary line (a new line after
 * it, which <Worded> draws smaller) where the panel's words are generic.
 */

/** Every reason a 409 of the admin API names. */
export const CONFLICT_TEXT: Readonly<Record<AdminConflictReason, MessageKey>> = {
  already_decided: 'queue.alreadyDecided',
  already_closed: 'report.alreadyClosed',
  already_filed: 'report.alreadyFiled',
  taken: 'report.taken',
  processing: 'photos.processing',
  stale: 'texts.stale',
  lifted: 'appeals.lifted',
  files_gone: 'videos.filesGone',
  photo_changed: 'faces.photoChanged',
  check_expired: 'faces.expired',
  account_not_editable: 'basics.error.notEditable',
  self_change: 'admins.error.self',
  last_owner: 'admins.error.lastOwner',
  email_taken: 'admins.error.emailTaken',
  enroll_first: 'login.error.enrollFirst',
  no_passkey: 'login.error.noPasskey',
  passkey_exists: 'security.passkeys.exists',
  appearance_changed: 'appearance.conflict',
  hosts_changed: 'hosts.conflict',
  term_exists: 'terms.error.exists',
  rank_taken: 'plan.error.rankTaken',
  key_taken: 'plan.error.keyTaken',
  plan_archived: 'plan.error.archived',
  free_plan_archive: 'plan.error.freeArchive',
  product_exists: 'product.error.conflict',
  plan_not_sold: 'product.error.archivedPlan',
  paid_holders: 'plan.error.paidHolders',
  product_locked: 'product.error.lockedConflict',

  // dashboard

  // content
  height_taken: 'content.problem.heightTaken',
  picture_in_use: 'pictures.error.inUse',
  pictures_full: 'pictures.error.full',

  // revenue
  purchase_changed: 'purchase.error.changed',
  purchase_busy: 'purchase.error.busy',
  action_not_available: 'purchase.error.notAvailable',
  store_refused: 'purchase.error.storeRefused',
  foreign_account: 'purchase.error.foreignAccount',
  grant_ended: 'grant.error.ended',
  duplicate_request: 'revenue.error.duplicate',

  // growth
  campaign_locked: 'campaign.error.locked',
  flag_exists: 'flags.error.keyTaken',
  announcement_locked: 'announcement.error.locked',
  too_many: 'announcement.error.tooMany',
  brake_closed: 'campaign.error.brakeClosed',

  // app
  settings_changed: 'settings.conflict',
  cdn_failed: 'problem.cdnFailed',
  cdn_unavailable: 'problem.cdnUnavailable',
  media_failed: 'problem.mediaFailed',
  media_unavailable: 'problem.mediaUnavailable',
  media_unreadable: 'problem.mediaUnreadable',
  media_not_ready: 'problem.mediaNotReady',
  media_in_use: 'problem.mediaInUse',
  changed_since: 'changes.way.changed',
  time_over: 'changes.way.over',
  value_gone: 'changes.way.gone',
  brand_mismatch: 'brand.mismatch',
  storage_changed: 'storage.error.storage_changed',
  walk_running: 'storage.error.walk_running',
  not_failing_long_enough: 'storage.error.not_failing_long_enough',
  credentials_changed: 'storage.error.credentials_changed',
  changed_since_success: 'storage.error.changed_since_success',
  held_objects: 'storage.error.held_objects',
  primary_locked: 'storage.error.primary_locked',
  primary_place: 'storage.error.primary_place',

  // support
  ticket_changed: 'ticket.error.changed',
  ticket_closed: 'ticket.error.closed',
  account_purged: 'ticket.error.purged',
  support_settings_changed: 'supportSettings.conflict',
  support_replies_changed: 'supportReplies.changed',
  tag_exists: 'supportTags.exists',

  // system
  own_role: 'roles.error.own',
  role_changed: 'roles.error.changed',
  alerts_not_set_up: 'jobs.alerts.notSetUp.error',
  phone_in_use: 'reviewAccounts.error.phoneInUse',

  // people
  not_verified: 'user.verified.error.none',
  gift_changed: 'gift.error.changed',
  gift_running: 'gift.error.running',
  gift_ended: 'gift.error.ended',
  ticket_open: 'ticket.error.open',
};

/** Every reason a 403 of the admin API names (`beyond_grants` lists the permissions too). */
export const FORBIDDEN_TEXT: Readonly<Record<AdminForbiddenReason, MessageKey>> = {
  role: 'access.denied.body',
  beyond_grants: 'admins.error.beyondGrants',
  beyond_target: 'admins.error.beyondTarget',
  automatic_ban: 'deviceBans.error.automatic',
  origin: 'login.error.origin',
  shadow_hidden: 'users.error.shadowHidden',
  chats_restricted: 'user.export.error.messages',
  support_restricted: 'user.export.error.support',
  reports_restricted: 'user.export.error.reports',

  // dashboard

  // content

  // revenue
  fresh_required: 'fresh.refused',

  // growth

  // app
  mfa_required: 'access.mfaRequired',
  read_only: 'settings.readOnly',
  owner_only: 'storage.error.owner_only',

  // support

  // system
  owner_role: 'roles.error.ownerRole',
  beyond_role: 'roles.error.beyondRole',
  restricted_permission: 'roles.error.restricted',
  beyond_holders: 'roles.error.beyondHolders',

  // people
  chat_pass_needed: 'chats.pass.error.needed',
};

/** Every field code the admin API writes, in general words (a form may say more at its field). */
export const FIELD_TEXT: Readonly<Record<AdminFieldCode, MessageKey>> = {
  invalid: 'field.issue.invalid',
  not_a_public_id: 'audit.error.user',
  not_an_id: 'audit.error.target',
  ends_before_start: 'audit.error.range',
  too_many_rows: 'audit.export.tooMany',
  unknown_role: 'admins.error.unknownRole',
  wrong: 'security.password.wrong',
  passkey_invalid: 'security.passkeys.invalid',
  too_short: 'admins.error.passwordShort',
  too_long: 'admins.error.passwordLong',
  is_email: 'admins.error.passwordEmail',
  default_not_offered: 'appearance.error.defaultNotOffered',
  empty: 'hosts.issue.empty',
  url_too_long: 'hosts.issue.url_too_long',
  not_url: 'hosts.issue.not_url',
  not_https: 'hosts.issue.not_https',
  credentials: 'hosts.issue.credentials',
  fragment: 'hosts.issue.fragment',
  not_origin: 'hosts.issue.not_origin',
  query: 'hosts.issue.query',
  not_file: 'hosts.issue.not_file',
  ip_not_allowed: 'hosts.issue.ip_not_allowed',
  ip_private: 'hosts.issue.ip_private',
  host_name: 'hosts.issue.host_name',
  host_reserved: 'hosts.issue.host_reserved',
  too_many: 'hosts.issue.too_many',
  duplicate: 'hosts.issue.duplicate',
  api_required: 'hosts.issue.api_required',
  unknown_plan: 'plan.error.unknownPlan',
  free_plan: 'plan.error.freePlan',
  not_every_plan: 'plan.error.order',
  other_kind: 'product.error.otherKind',
  other_plan: 'product.error.otherPlan',
  bazaar_base_plan: 'product.error.bazaarBasePlan',
  bazaar_period: 'product.error.bazaarWeekly',
  base_plan_required: 'product.error.basePlanRequired',
  not_a_consumable: 'product.error.notConsumable',
  not_a_subscription: 'product.error.notSubscription',
  catalog_rule: 'catalog.error.rule',
  ends_in_past: 'action.error.untilPast',
  ends_too_far: 'action.error.untilFar',
  phone_invalid: 'deviceBans.error.phone',
  unknown_action: 'deviceBans.error.unknownAction',
  nothing_to_ban: 'deviceBans.error.nothing',
  wrong_reason: 'photos.error.reasonGone',
  not_a_part: 'texts.error.notAPart',
  name_refused: 'action.error.nameRefused',
  unknown_report: 'holds.error.reportId',
  not_this_user: 'action.error.report',
  under_age: 'basics.error.underAge',
  not_their_ticket: 'basics.error.ticket',
  unknown_admin: 'report.error.unknownAdmin',
  unknown_user: 'holds.error.user',
  unknown_conversation: 'holds.error.conversationId',
  no_target: 'holds.error.noTarget',
  resolution_not_action: 'report.error.needsNoAction',
  resolution_is_action: 'report.error.needsAction',
  resolution_not_allowed: 'report.error.resolutionRole',
  action_not_taken: 'report.error.actionNotTaken',
  term_empty: 'terms.error.empty',
  regex_invalid: 'terms.error.regexInvalid',
  regex_backreference: 'terms.error.regexBackreference',
  regex_quote: 'terms.error.regexQuote',
  regex_class_ligature: 'terms.error.regexClassLigature',
  regex_group: 'terms.error.regexGroup',
  regex_word_boundary: 'terms.error.regexWordBoundary',
  regex_too_large: 'terms.error.regexTooLarge',
  regex_too_broad: 'terms.error.regexTooBroad',

  // dashboard

  // content
  options_required: 'content.problem.optionsRequired',
  max_choices_kind: 'content.problem.maxChoicesKind',
  range_invalid: 'content.problem.rangeInvalid',
  unit_kind: 'content.problem.unitKind',
  height_kind: 'content.problem.heightKind',
  height_sensitive: 'content.problem.heightSensitive',
  required_rule: 'content.problem.requiredRule',
  text_must_be_private: 'content.problem.textPrivate',
  filter_kind: 'content.problem.filterKind',
  filter_needs_public: 'content.problem.filterPublic',
  premium_needs_filter: 'content.problem.premiumFilter',
  private_fixed: 'content.problem.privateFixed',
  sensitive_fixed: 'content.problem.sensitiveFixed',
  option_missing: 'content.problem.optionMissing',
  options_full: 'content.problem.optionsFull',
  catalogue_full: 'content.problem.catalogueFull',
  slots_full: 'content.problem.slotsFull',
  text_locked: 'content.problem.locked',
  picture_format: 'pictures.error.format',
  picture_unreadable: 'pictures.error.unreadable',
  picture_too_large: 'pictures.error.tooLarge',
  picture_too_small: 'pictures.error.tooSmall',
  picture_missing: 'pictures.error.missing',
  control_chars: 'content.problem.control',
  same_as_default: 'content.problem.same',
  format_invalid: 'content.problem.format',
  number_missing: 'content.problem.number',
  placeholder_unknown: 'content.problem.placeholder',
  store_named: 'content.problem.store',
  unknown_field: 'content.problem.unknownField',
  field_not_choice: 'content.problem.fieldNotChoice',
  field_private: 'content.problem.fieldPrivate',
  field_sensitive: 'content.problem.fieldSensitive',
  field_off: 'content.problem.fieldOff',
  unknown_option: 'content.problem.unknownOption',
  option_off: 'content.problem.optionOff',

  // revenue
  archived_plan: 'grant.error.archivedPlan',
  starts_in_past: 'grant.error.startsInPast',
  starts_too_far: 'grant.error.startsTooFar',
  insufficient_balance: 'walletAdjust.insufficient',

  // growth
  text_required: 'campaign.error.textRequired',
  text_pair: 'campaign.error.textPair',
  inactive_range: 'campaign.error.inactiveRange',
  city_country: 'campaign.error.cityCountry',
  city_unknown: 'campaign.error.cityUnknown',
  time_past: 'campaign.error.timePast',
  time_far: 'campaign.error.timeFar',
  in_quiet_hours: 'campaign.error.quietHours',
  not_test_account: 'campaign.error.notTestAccount',
  version_range: 'flags.error.versionRange',
  rule_unsupported: 'flags.error.unsupported',
  too_many_flags: 'flags.error.tooMany',
  flag_known: 'flags.error.known',
  flag_key_named: 'flags.error.keyNamed',
  refill_below: 'deck.error.refillBelow',
  fetch_limit: 'deck.error.fetchLimit',
  steps_order: 'deck.error.steps',
  quiet_empty: 'campaignRules.error.empty',
  verification_unavailable: 'referrals.error.verification',

  // app
  out_of_range: 'appConfig.error.invalid',
  below_required: 'appConfig.error.belowRequired',
  version_lowered: 'appConfig.error.lowered',
  fake_provider: 'providers.error.fake',
  secret_required: 'providers.error.secretRequired',
  credentials_invalid: 'providers.error.credentials',
  host_not_allowed: 'brand.error.host',
  rtdn_required: 'providers.error.rtdnRequired',
  location_locked: 'storage.error.location_locked',
  location_taken: 'storage.error.location_taken',
  location_abandoned: 'storage.error.location_abandoned',
  location_moved: 'storage.error.location_moved',
  foreign_deployment: 'storage.error.foreign_deployment',
  foreign_data: 'storage.error.foreign_data',
  name_taken: 'storage.error.name_taken',
  endpoint_refused: 'storage.error.endpoint_refused',
  insecure_transport: 'storage.error.insecure_transport',
  redirect_refused: 'storage.error.redirect_refused',
  test_required: 'storage.error.test_required',
  confirm_mismatch: 'storage.error.confirm_mismatch',
  not_dedicated: 'storage.error.not_dedicated',
  versioning_on: 'storage.error.versioning_on',
  versioning_unknown: 'storage.error.versioning_unknown',
  object_lock_on: 'storage.error.object_lock_on',
  mark_missing: 'storage.error.mark_missing',
  cert_untrusted: 'storage.error.cert_untrusted',
  list_unsupported: 'storage.error.list_unsupported',
  folder_invalid: 'storage.error.folder_invalid',
  pool_full: 'storage.error.pool_full',
  ack_required: 'storage.error.ack_required',

  // support
  unknown_tag: 'ticket.error.unknownTag',
  not_an_agent: 'ticket.error.notAgent',
  support_full: 'supportReplies.full',

  // system
  unknown_permission: 'roles.error.unknownPermission',
  owner_grant: 'roles.error.ownerGrant',
  chats_admin_only: 'roles.error.chatsAdminOnly',
  analyst_dashboards_only: 'roles.error.analystDashboards',
  not_retryable: 'jobs.failed.notRetryable',
  not_runnable: 'jobs.task.notRunnable',
  unknown_job: 'jobs.error.unknownJob',
  already_reported: 'crashes.error.alreadyReported',
  already_listed: 'reviewAccounts.error.listed',

  // people
  not_their_report: 'chats.pass.error.notTheirs',
  closed_long_ago: 'chats.pass.error.longAgo',
  gift_too_big: 'gift.error.tooBig',
  gift_nobody: 'gift.error.nobody',
  gift_too_many: 'gift.error.tooMany',
};

/** The problem codes worded here (the shared ones, and those only the admin API sends); any other the panel treats by its HTTP status. */
export const WORDED_CODES: readonly (ErrorCode | AdminErrorCode)[] = [
  'bad_request',
  'validation_failed',
  'unauthorized',
  'token_expired',
  'refresh_invalid',
  'refresh_reused',
  'forbidden',
  'not_found',
  'method_not_allowed',
  'conflict',
  'payload_too_large',
  'unsupported_media_type',
  'rate_limited',
  'internal',
  'service_unavailable',
  'already_set',
  'otp_invalid',
  'otp_locked',
  'appeal_open',
  'not_appealable',
  'field_invalid',
  'store_unavailable',
  'passkey_invalid',
];

function isFieldCode(code: string): code is AdminFieldCode {
  return Object.hasOwn(FIELD_TEXT, code);
}

/** A field code's sentence as data: its key and the numbers it names, worded when drawn. */
export interface FieldMessage {
  key: MessageKey;
  values?: Readonly<Record<string, number>>;
}

/**
 * The sentence of a field code (with the numbers it names); null for one the
 * API does not write (a schema keyword). `pointer` is the field's
 * (`/bootstrap`, `/hosts/api`, …) where the number depends on the list.
 * State keeps this, never finished text, so a change of the panel's language
 * redraws it.
 */
export function fieldMessage(code: string, pointer = ''): FieldMessage | null {
  if (!isFieldCode(code)) return null;
  switch (code) {
    case 'too_short':
      return { key: 'admins.error.passwordShort', values: { min: ADMIN_PASSWORD_MIN } };
    case 'too_long':
      return { key: 'admins.error.passwordLong', values: { max: ADMIN_PASSWORD_MAX } };
    case 'url_too_long':
      return { key: 'hosts.issue.url_too_long', values: { max: ORIGINS_URL_MAX } };
    case 'too_many':
      return { key: 'hosts.issue.too_many', values: { max: pointer.startsWith('/bootstrap') ? ORIGINS_BOOTSTRAP_MAX : ORIGINS_PER_ROLE_MAX } };
    case 'ends_too_far':
      return { key: 'action.error.untilFar', values: { years: Math.floor(PENALTY_MAX_DAYS / 365) } };
    case 'too_many_rows':
      return { key: 'audit.export.tooMany', values: { max: AUDIT_EXPORT_MAX_ROWS } };
    default:
      return { key: FIELD_TEXT[code] };
  }
}

/** The words for a field code in the panel's language of the moment (see {@link fieldMessage}). */
export function fieldText(code: string, t: Translate, pointer = ''): string | null {
  const message = fieldMessage(code, pointer);
  return message && t(message.key, message.values);
}

/** The words for a known 409; null for any other answer. */
export function conflictText(error: ApiError, t: Translate): string | null {
  if (error.code !== 'conflict' || error.reason === undefined || !Object.hasOwn(CONFLICT_TEXT, error.reason)) return null;
  return t(CONFLICT_TEXT[error.reason as AdminConflictReason]);
}

/** A 409 about a profile video or a face check's clip: "still processing" in the video's words, the rest as {@link conflictText}. */
export function videoConflictText(error: ApiError, t: Translate): string | null {
  if (error.code === 'conflict' && error.reason === 'processing') return t('videos.processing');
  return conflictText(error, t);
}

/** The panel's names of permissions, as a list in the panel's language. */
export function permissionList(permissions: readonly string[], t: Translate, locale: Locale): string {
  const names = permissions.map((permission) => (isPermission(permission) ? t(`permission.${permission}`) : permission));
  return new Intl.ListFormat(locale, { type: 'conjunction' }).format(names);
}

/** The words for a known 403; null for any other answer. */
function forbiddenText(error: ApiError, t: Translate, locale: Locale): string {
  const reason = error.reason !== undefined && Object.hasOwn(FORBIDDEN_TEXT, error.reason) ? (error.reason as AdminForbiddenReason) : 'role';
  if (reason === 'beyond_grants') return t('admins.error.beyondGrants', { permissions: permissionList(error.permissions, t, locale) });
  return t(FORBIDDEN_TEXT[reason]);
}

/** The field issues' words, each once; empty when none is a code the API writes. */
function issueTexts(error: ApiError, t: Translate): string[] {
  const texts: string[] = [];
  for (const issue of error.errors) {
    const text = fieldText(issue.code, t, issue.pointer);
    if (text !== null && !texts.includes(text)) texts.push(text);
  }
  return texts;
}

/** The sentence of a failed call, in panel words, and whether the API's text is worth a secondary line. */
function mainText(error: ApiError, t: Translate, locale: Locale): { text: string; withDetail: boolean } {
  const say = (text: string, withDetail = false) => ({ text, withDetail });
  switch (error.code) {
    case 'unreachable':
      return say(t('common.error.unreachable'));
    case 'not_configured':
      return say(t('common.error.notConfigured'));
    case 'forbidden':
      return say(forbiddenText(error, t, locale));
    case 'unauthorized':
    case 'session_expired':
    case 'token_expired':
    case 'refresh_invalid':
    case 'refresh_reused':
      return say(t('login.expired.body'));
    case 'not_found':
      // A route this API does not have: the panel and the API are not the same version.
      return error.message.startsWith('No route for ') ? say(t('common.error.badRequest'), true) : say(t('common.error.notFound'));
    case 'conflict': {
      const known = conflictText(error, t);
      return known ? say(known) : say(t('common.error.conflict'), true);
    }
    case 'appeal_open':
      return say(t('problem.appealOpen'));
    case 'not_appealable':
      return say(t('problem.notAppealable'));
    case 'already_set':
      return say(t('enroll.alreadySet'));
    case 'otp_invalid':
      return say(t('login.error.code'));
    case 'passkey_invalid':
      return say(t('login.error.passkey'));
    case 'otp_locked':
      return say(t('login.error.locked'));
    case 'rate_limited':
      return say(
        error.retryAfterSeconds !== undefined && error.retryAfterSeconds > 60
          ? t('common.error.rateLimitedFor', { minutes: Math.ceil(error.retryAfterSeconds / 60) })
          : t('common.error.rateLimited'),
      );
    case 'service_unavailable':
      return say(t('common.error.unavailable'));
    case 'store_unavailable':
      return say(t('purchase.error.storeUnavailable'));
    case 'validation_failed':
    case 'field_invalid': {
      const texts = issueTexts(error, t);
      return texts.length > 0 ? say(texts.join(' ')) : say(t('common.error.invalid'), true);
    }
    case 'bad_request':
    case 'method_not_allowed':
    case 'unsupported_media_type':
      return say(t('common.error.badRequest'), true);
    case 'payload_too_large':
      return say(t('common.error.tooLarge'));
    default:
      return error.status >= 500 ? say(t('common.error.server')) : say(t('common.error.unexpected'), true);
  }
}

/** What the API said, on one line, when it says more than its HTTP status. */
function apiDetail(error: ApiError): string | null {
  const issues = error.errors.map((issue) => (issue.pointer ? `${issue.pointer}: ${issue.message}` : issue.message));
  const text = (issues.length > 0 ? issues.join('; ') : error.message).replace(/\s+/g, ' ').trim();
  if (text === '' || /^HTTP \d{3}$/.test(text)) return null;
  return text.length > 300 ? `${text.slice(0, 299)}…` : text;
}

/**
 * A failed admin call in the panel's words: one sentence, then, on lines of
 * their own, the API's detail where the sentence is general, and the
 * request id of a server error (support asks for it).
 */
export function problemText(error: ApiError, t: Translate, locale: Locale): string {
  const main = mainText(error, t, locale);
  const lines = [main.text];
  const detail = main.withDetail ? apiDetail(error) : null;
  if (detail) lines.push(t('common.error.detail', { detail }));
  if (error.status >= 500 && error.requestId) lines.push(t('common.error.requestId', { id: error.requestId }));
  return lines.join('\n');
}
