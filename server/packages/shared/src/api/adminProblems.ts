import { problem, problemType, type Problem, type ProblemInit } from '../problem.js';
import { textIssueCodes } from '../texts.js';
import { originsIssueCodes } from './origins.js';

/**
 * The machine words of the admin API's refusals. The panel words each one
 * itself (its tests hold one sentence per word in every language); the
 * problem's English `detail` is for logs and support, never what an admin
 * reads first.
 *
 * - A 409 (`conflict`) names its reason in the `reason` member.
 * - A 403 (`forbidden`) names its reason in `reason`; `beyond_grants` lists
 *   the permissions in `permissions`.
 * - A 422 (`field_invalid`) names one of {@link adminFieldCodes} in each
 *   `errors[].code` (a 400 `validation_failed` carries the schema's own
 *   keywords, `too_small`, `invalid_type`, ...).
 * - A few codes only the admin API sends ({@link adminErrorCodes}): they are
 *   kept out of the shared catalogue the apps read.
 */

/** Codes only the admin API sends, with their HTTP status and title (as the shared catalogue holds the others). */
const adminErrorCatalogue = {
  /**
   * A passkey that does not complete the sign-in: not one of the account's
   * on this host, a signature that does not verify, a counter that went
   * back, or a challenge that is gone. Counts like a wrong code
   * (`attemptsLeft` when it was counted).
   */
  passkey_invalid: [401, 'Passkey not valid'],
} as const satisfies Record<string, readonly [number, string]>;

export type AdminErrorCode = keyof typeof adminErrorCatalogue;
export const adminErrorCodes = Object.keys(adminErrorCatalogue) as AdminErrorCode[];

export function isAdminErrorCode(value: string): value is AdminErrorCode {
  return Object.hasOwn(adminErrorCatalogue, value);
}

export function adminErrorCodeStatus(code: AdminErrorCode): number {
  return adminErrorCatalogue[code][0];
}

/** Builds the problem document of an admin-only code (the members {@link problem} writes, under this code). */
export function adminProblem(code: AdminErrorCode, init: ProblemInit = {}): Problem {
  const [status, title] = adminErrorCatalogue[code];
  return { ...problem('bad_request', { ...init, status: init.status ?? status }), type: problemType(code), title, code };
}

export const adminConflictReasons = [
  // Moderation decisions
  'already_decided',
  'already_closed',
  'already_filed',
  'taken',
  'processing',
  'stale',
  'lifted',
  /** A rejected profile video is never approved again: its files are gone. */
  'files_gone',
  /** The main photo a face check was sent with is no longer the approved main photo: the check lapsed. */
  'photo_changed',
  /** Nobody looked at the face check in time: its clip is deleted. */
  'check_expired',
  // People
  /** The account is in onboarding, deleted or purged: its birth date and gender are not corrected. */
  'account_not_editable',
  /** The person has no verified mark to take back. */
  'not_verified',
  // Admin accounts
  'self_change',
  'last_owner',
  'email_taken',
  'enroll_first',
  /** The account has no passkey on this host (sign in with a code). */
  'no_passkey',
  /** That passkey is on the account already. */
  'passkey_exists',
  // Settings
  'appearance_changed',
  'hosts_changed',
  'term_exists',
  // Plans and store products
  'rank_taken',
  'key_taken',
  'plan_archived',
  'free_plan_archive',
  'product_exists',
  'plan_not_sold',
  'product_locked',

  // dashboard

  // content
  /** Another field is the deck's height filter. */
  'height_taken',
  /** A setting shows the picture: it is taken out there first. */
  'picture_in_use',
  /** The library keeps as many pictures as it may. */
  'pictures_full',

  // revenue
  /** The purchase is in another state than the admin saw (`from`). */
  'purchase_changed',
  /** Another admin action on the purchase is running. */
  'purchase_busy',
  /** The store, the kind or the state does not allow the action. */
  'action_not_available',
  /** The store refused the action (or names a product the catalogue lacks). */
  'store_refused',
  /** A re-check found the store naming an account that is not ours: recorded, and its refund and revoke at the store queued. */
  'foreign_account',
  /** The grant had ended (or was ended early) already. */
  'grant_ended',
  /** The `requestId` of a grant or wallet write was used before: that write was done. */
  'duplicate_request',
  /** The change takes something away from people who paid for the plan (`holders`, `lastEndsAt`, `takesAway`): it is for a new plan, sold from now on. */
  'paid_holders',
  /** More people are in the group now than were shown when the total was typed. */
  'gift_changed',
  /** Another gift to a group is being given: one at a time. */
  'gift_running',
  /** The gift to a group ended already: nothing to stop. */
  'gift_ended',

  // growth
  /** The campaign is not a draft (only a draft changes), or it ended (nothing to cancel). */
  'campaign_locked',
  /** A brake still holds campaigns back: it is opened first. */
  'brake_closed',
  /** A flag of this key exists (a create without `baseRev`). */
  'flag_exists',
  /** The announcement ended (only a draft or a published one changes), or it is not in the state the action needs. */
  'announcement_locked',
  /** As many announcements as may be published at once are published and not past their end. */
  'too_many',

  // app
  /** The setting (or provider entry) was saved by someone else since it was read (`baseVersion`). */
  'settings_changed',
  /** The CDN did not pass its test (`problem` names why): it is not taken into use. */
  'cdn_failed',
  /** The deployment has no media host a CDN can stand in front of. */
  'cdn_unavailable',
  /** A media store did not pass its test (`problem` names why): nothing was changed. */
  'media_failed',
  /** The deployment cannot keep its files elsewhere. */
  'media_unavailable',
  /** The store is not set up, or its saved settings cannot be read. */
  'media_unreadable',
  /** The store does not hold every file of the main one yet. */
  'media_not_ready',
  /** The store is in use: another one becomes the main store, or this one stops, first. */
  'media_in_use',
  /** The database's active brand row is another brand's, or brand.json's id cannot name a row. */
  'brand_mismatch',
  /** A storage member changed since the panel read it (`baseVersion`). */
  'storage_changed',
  /** A walk of the member is running (a resync waits for it). */
  'walk_running',
  /** The control was changed again since the change to be taken back (`changed` says which, by whom and when). */
  'changed_since',
  /** What it would go back to was for a time that is over by now. */
  'time_over',
  /** What it would go back to does not fit any more (a picture that left the library, a part this build does not have). */
  'value_gone',
  /** Abandon needs 14 days of failed calls and a last Test that failed. */
  'not_failing_long_enough',
  /** A new mark only under the keys and settings the recorded mark was last seen with. */
  'credentials_changed',
  /** The member's keys or settings changed since its last successful call (abandon refused). */
  'changed_since_success',
  /** The held check of a legal hold is not current, or a held photo is missing from the primary. */
  'held_objects',
  /** The primary store is never edited, turned off, emptied or abandoned. */
  'primary_locked',
  /** A member holding one of the deployment store's places (or while its place holds another mark) is neither turned on nor emptied. */
  'primary_place',

  // support
  /** The request moved since the panel read it (`rev`). */
  'ticket_changed',
  /** A reply to a closed request (reopen it first). */
  'ticket_closed',
  /** The person has a request that is not closed: the team writes there. */
  'ticket_open',
  /** The person's account is erased: no reply reaches them. */
  'account_purged',
  /** support.settings was saved by someone else since it was read (`baseVersion`). */
  'support_settings_changed',
  /** A saved reply was added or deleted since the list was read: its order names other replies. */
  'support_replies_changed',
  /** A tag of that name exists. */
  'tag_exists',

  // system
  /** The caller holds the role it tries to change (another admin with enough access must change it). */
  'own_role',
  /** The role's grants changed since the panel read them (`base`). */
  'role_changed',
  /** No alert channel is set up in the environment (nothing to mute or test). */
  'alerts_not_set_up',

  // sign-in
  /** The number signs in to an account that is not a test account: it does not become a review number. */
  'phone_in_use',
] as const;
export type AdminConflictReason = (typeof adminConflictReasons)[number];

export const adminForbiddenReasons = [
  /** The admin's roles do not grant the route's permission. */
  'role',
  /** Roles to give grant access the caller does not hold (`permissions` lists it). */
  'beyond_grants',
  /** The account changed holds access the caller's roles do not grant. */
  'beyond_target',
  /** A ban the server made by itself is removed by the owner only. */
  'automatic_ban',
  /** The request came from a page that is not the admin panel. */
  'origin',
  /** Shadowbans are not shown to the caller's role. */
  'shadow_hidden',
  /** A data export that holds the person's messages opens only for a role granted `users.chats`. */
  'chats_restricted',
  /** A data export that holds the person's support requests opens only for a role granted `support.read`. */
  'support_restricted',
  /** A data export that holds the reports the person filed opens only for a role granted `reports.read`. */
  'reports_restricted',
  /** The person's private chats are closed: they open for half an hour from a complaint, a support request or (the owner) a written reason. */
  'chat_pass_needed',

  // dashboard

  // content

  // revenue
  /** The password or a passkey was given too long ago (or never in this session): it is asked again, then the request is sent once more. */
  'fresh_required',

  // growth

  // app
  /** The write needs a session opened with the second factor (`amr` holds `otp`) while the deployment requires one. */
  'mfa_required',
  /** The setting is shown, never written from the panel. */
  'read_only',
  /** The storage pool is for the owner role only, even for a role granted config.providers. */
  'owner_only',

  // support

  // system
  /** The owner role (and a role holding `*`) never changes. */
  'owner_role',
  /** The role holds access the caller's roles do not grant. */
  'beyond_role',
  /** A restricted permission is given or taken by the owner only (`*`). */
  'restricted_permission',
  /** Access is taken from a role one of whose holders has access the caller's roles do not grant. */
  'beyond_holders',
] as const;
export type AdminForbiddenReason = (typeof adminForbiddenReasons)[number];

/** Why a banned term cannot be stored (`errors[].code` at `/term`). */
export const bannedTermProblems = [
  'term_empty',
  'regex_invalid',
  'regex_backreference',
  'regex_quote',
  'regex_class_ligature',
  'regex_group',
  'regex_word_boundary',
  'regex_too_large',
  'regex_too_broad',
] as const;
export type BannedTermProblem = (typeof bannedTermProblems)[number];

/** Why a new admin password is refused. */
export const adminPasswordProblems = ['too_short', 'too_long', 'is_email'] as const;
export type AdminPasswordProblem = (typeof adminPasswordProblems)[number];

/** Every `errors[].code` an admin route writes itself. */
export const adminFieldCodes = [
  // Lists and filters
  'invalid',
  'not_a_public_id',
  'not_an_id',
  'ends_before_start',
  'too_many_rows',
  // Admin accounts
  'unknown_role',
  'wrong',
  /** A passkey ceremony that does not verify, or whose challenge is gone (ask for new options). */
  'passkey_invalid',
  ...adminPasswordProblems,
  // Appearance and hosts
  'default_not_offered',
  ...originsIssueCodes,
  // Plans and store products
  'unknown_plan',
  'free_plan',
  'not_every_plan',
  'other_kind',
  'other_plan',
  'bazaar_base_plan',
  'bazaar_period',
  'base_plan_required',
  'not_a_consumable',
  'not_a_subscription',
  'catalog_rule',
  // Moderation and reports
  'ends_in_past',
  'ends_too_far',
  'phone_invalid',
  'unknown_action',
  'nothing_to_ban',
  'wrong_reason',
  'not_a_part',
  'name_refused',
  'unknown_report',
  'not_this_user',
  /** A birth date that leaves the person under 18 at the account's creation or today. */
  'under_age',
  /** A support request that does not exist or is another person's. */
  'not_their_ticket',
  /** A complaint that does not exist or is about somebody else. */
  'not_their_report',
  /** The complaint or the support request closed too long ago to open the person's chats. */
  'closed_long_ago',
  'unknown_admin',
  'unknown_user',
  'unknown_conversation',
  'no_target',
  'resolution_not_action',
  'resolution_is_action',
  'resolution_not_allowed',
  'action_not_taken',
  ...bannedTermProblems,

  // dashboard

  // content
  /** A choice field without an offered option. */
  'options_required',
  /** Most choices for a multiple-choice field only (and it needs one). */
  'max_choices_kind',
  /** A number field's range: lowest below highest, both set. */
  'range_invalid',
  /** A unit for a number field only. */
  'unit_kind',
  /** The height filter reads a number field only. */
  'height_kind',
  /** The height filter is never a sensitive field (its number is copied to discovery). */
  'height_sensitive',
  /** A field asked at sign-up is neither sensitive nor a country. */
  'required_rule',
  /** Short-text answers stay private. */
  'text_must_be_private',
  /** Filters are choice fields and the height field. */
  'filter_kind',
  /** A filter is shown on profiles. */
  'filter_needs_public',
  /** A paid filter is a filter. */
  'premium_needs_filter',
  /** A private field never becomes public. */
  'private_fixed',
  /** A sensitive field stays sensitive. */
  'sensitive_fixed',
  /** Every saved option stays in the list (turned off, not removed). */
  'option_missing',
  /** No option ids left (255 per field). */
  'options_full',
  /** The catalogue holds its most fields or prompts. */
  'catalogue_full',
  /** No filter places left (127). */
  'slots_full',
  /** A consent, legal, deletion or payment text: never overridden. */
  'text_locked',
  /** The file is no JPEG, PNG or WebP. */
  'picture_format',
  'picture_unreadable',
  'picture_too_large',
  'picture_too_small',
  /** A setting names a picture the library does not have (any more). */
  'picture_missing',
  /** An Explore collection names a profile field the catalogue does not have. */
  'unknown_field',
  /** A collection's field is a single or multiple choice field. */
  'field_not_choice',
  /** A collection's field is shown on profiles. */
  'field_private',
  /** A collection's field is not a sensitive one. */
  'field_sensitive',
  /** A collection's field is turned on. */
  'field_off',
  /** A collection names an option its field does not have. */
  'unknown_option',
  /** A collection names an option that is turned off. */
  'option_off',
  /** Why a text override cannot be stored. */
  ...textIssueCodes,

  // revenue
  /** More of it than one gift may hold. */
  'gift_too_big',
  /** Nobody can be given this gift: the filter finds nobody, or everybody had one lately. */
  'gift_nobody',
  /** The filter finds more people than one gift may reach. */
  'gift_too_many',
  'archived_plan',
  'starts_in_past',
  'starts_too_far',
  'insufficient_balance',

  // growth
  /** A campaign is scheduled with a title and text in at least one language. */
  'text_required',
  /** A language with a title and no text, or a text and no title. */
  'text_pair',
  /** "At least" inactive days above "at most". */
  'inactive_range',
  /** An audience's city outside the countries it names. */
  'city_country',
  /** A city the bundled table does not hold. */
  'city_unknown',
  /** A send time in the past (for a local time: already past in every zone). */
  'time_past',
  /** A send time more than 30 days ahead. */
  'time_far',
  /** A local send time inside the quiet hours. */
  'in_quiet_hours',
  /** Test pushes go to test accounts only. */
  'not_test_account',
  /** The lowest version above the highest. */
  'version_range',
  /** A rule the server cannot apply to a flag it reads (the app version). */
  'rule_unsupported',
  /** The flag table holds its most rows. */
  'too_many_flags',
  /** A flag the server reads is turned off, never deleted. */
  'flag_known',
  /** A flag key reaches every app: it may not name a store. */
  'flag_key_named',
  /** Refill below must stay under the cards kept ready. */
  'refill_below',
  /** Candidates read per refill at least the cards kept ready. */
  'fetch_limit',
  /** Widening steps go up and stay below "active within". */
  'steps_order',
  /** Quiet hours that start and end at the same minute. */
  'quiet_empty',
  /** Invites qualify on face verification while the face check is off. */
  'verification_unavailable',

  // app
  /** A number outside the panel's bounds (`ADMIN_CONFIG_BOUNDS`). */
  'out_of_range',
  /** A suggested version below the required one. */
  'below_required',
  /** A legal text version may only go up. */
  'version_lowered',
  /** The test SMS provider is never routed to in production. */
  'fake_provider',
  /** A provider needs this secret and none is stored. */
  'secret_required',
  /** A service account or key that does not load. */
  'credentials_invalid',
  /** A brand link off the brand's own domains, or a welcome picture off the deployment's media origin. */
  'host_not_allowed',
  /** The deployment's Play has notifications (RTDN): a panel Play entry must name its audience too. */
  'rtdn_required',
  // Storage: the server's refusals and the Test's findings, one word each.
  /** A location field (or encrypt, copies, the type) is fixed at creation. */
  'location_locked',
  /** Another member holds this bucket or folder (or a folder that holds it, or is inside it). */
  'location_taken',
  /** A member given up (or an old deployment store) still holds this place. */
  'location_abandoned',
  /** The FTP folder resolved elsewhere than the absolute folder given. */
  'location_moved',
  /** The place holds another installation's identity mark. */
  'foreign_deployment',
  /** The place already holds photos of ours that no mark of this deployment names. */
  'foreign_data',
  /** Another member has this name. */
  'name_taken',
  /** An address the server never connects to (internal, private, a stack service). */
  'endpoint_refused',
  /** Plain http or FTP where only TLS is allowed. */
  'insecure_transport',
  /** The store answered with a redirect. */
  'redirect_refused',
  /** Turning on needs a passing Test of the current keys and settings, at most 30 minutes old. */
  'test_required',
  /** The typed name is not the member's. */
  'confirm_mismatch',
  /** The bucket holds other files: turning on needs the acknowledgement. */
  'not_dedicated',
  /** The bucket keeps old versions. */
  'versioning_on',
  /** The bucket's versioning or object lock could not be read (the key lacks the two bucket-level read actions). */
  'versioning_unknown',
  /** The bucket locks objects. */
  'object_lock_on',
  /** The member's identity mark is missing. */
  'mark_missing',
  /** The FTPS certificate is not trusted (or not the pinned one). */
  'cert_untrusted',
  /** The FTP listing cannot be read. */
  'list_unsupported',
  /** An FTP folder is an absolute path of safe characters. */
  'folder_invalid',
  /** The pool holds its most members. */
  'pool_full',
  /** An acknowledgement the action needs was not given. */
  'ack_required',

  // support
  /** A tag that does not exist or is turned off. */
  'unknown_tag',
  /** The admin's roles do not let them answer requests. */
  'not_an_agent',
  /** The saved replies or tags are at their most. */
  'support_full',

  // system
  /** A grant this build does not know (a permission, or the wildcard of an area). */
  'unknown_permission',
  /** `*` belongs to the owner role only. */
  'owner_grant',
  /** users.chats is held by the admin role only. */
  'chats_admin_only',
  /** The analyst role holds dashboard permissions only. */
  'analyst_dashboards_only',
  /** Failed jobs of this name are never run again (a late run would repeat what people see). */
  'not_retryable',
  /** This task is not started by hand. */
  'not_runnable',
  /** No such queue (or job name) in this build. */
  'unknown_job',
  /** A fault cannot be solved in a build that has reported it (a newer one only). */
  'already_reported',

  // sign-in
  /** The number is a review number already (remove it first to change its code or label). */
  'already_listed',
] as const;
export type AdminFieldCode = (typeof adminFieldCodes)[number];

/** The reasons the server writes on the device bans it makes by itself (no admin, no action). */
export const automaticBanReasons = ['under_age'] as const;
export type AutomaticBanReason = (typeof automaticBanReasons)[number];

export function isAutomaticBanReason(value: string): value is AutomaticBanReason {
  return (automaticBanReasons as readonly string[]).includes(value);
}
