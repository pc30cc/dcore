package app.core.model

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.time.Instant

/**
 * An error answer: RFC 9457 `application/problem+json`. Clients branch on
 * [code], never on `title` or `detail`.
 *
 * Extension members differ per code (`attemptsLeft` on `otp_invalid`,
 * `reasonText` on `account_suspended`, ...), so the whole object is kept in
 * [members] and read through the accessors below. An unknown code is handled
 * like its HTTP status.
 */
class Problem(
    val status: Int,
    val code: String?,
    val title: String? = null,
    val detail: String? = null,
    val requestId: String? = null,
    /** From the body, else from a `Retry-After` header in seconds. */
    val retryAfterSeconds: Long? = null,
    val members: JsonObject = JsonObject(emptyMap()),
) {
    fun string(name: String): String? = members[name]?.stringOrNull
    fun int(name: String): Int? = members[name]?.intOrNull
    fun long(name: String): Long? = members[name]?.longOrNull
    fun bool(name: String): Boolean? = members[name]?.boolOrNull
    fun time(name: String): Instant? = string(name)?.let(InstantSerializer::parse)

    /** `otp_invalid`. */
    val attemptsLeft: Int? get() = int("attemptsLeft")

    /** `account_suspended`, `account_banned`: the text the person reads. */
    val reasonText: String? get() = string("reasonText")
    val actionId: String? get() = string("actionId")
    val until: Instant? get() = time("until")
    val appealable: Boolean? get() = bool("appealable")

    /** `account_deleted`. */
    val restorableUntil: Instant? get() = time("restorableUntil")

    /** `entitlement_required`, `quota_exceeded`: the feature key. */
    val feature: String? get() = string("feature")
    val resetsAt: Instant? get() = time("resetsAt")
    val canBuy: Boolean? get() = bool("canBuy")

    /**
     * `calls_not_allowed`: `consent`, `disabled` or `plan`; `chat_media_not_allowed`: `plan`;
     * `text_refused`, `line_rejected`: `contact`.
     */
    val reason: String? get() = string("reason")

    /** `chat_media_not_allowed`: what was refused, `photo`, `voice` or `gif`. */
    val mediaKind: String? get() = string("kind")

    /** `text_refused` or `line_rejected` for contact details (a number, an e-mail, a link or a handle). */
    val refusesContact: Boolean
        get() = (code == ProblemCodes.TEXT_REFUSED || code == ProblemCodes.LINE_REJECTED) && reason == REASON_CONTACT

    /** The refused field's JSON pointer: `pointer`, else the first of `errors[].pointer`. */
    val refusedPointer: String? get() = string("pointer") ?: invalidPointers.firstOrNull()

    /** `confirm_required`: send again with this to go ahead. */
    val confirmToken: String? get() = string("confirmToken")
    val category: String? get() = string("category")

    /** `consent_required`: the consents to accept again. */
    val kinds: List<String>
        get() = (members["kinds"] as? JsonArray).orEmpty().mapNotNull { it.stringOrNull }

    /** `limit_reached`: the most allowed at once (open support requests). */
    val limit: Int? get() = int("limit")

    /** `upgrade_required`. */
    val minVersionCode: Int? get() = int("minVersionCode")

    /** `maintenance`. */
    val message: String? get() = string("message")

    /** `validation_failed`: JSON pointers of the fields that were refused. */
    val invalidPointers: List<String>
        get() = (members["errors"] as? JsonArray).orEmpty().mapNotNull { it["pointer"]?.stringOrNull }

    override fun toString(): String = "Problem($status${code?.let { ", $it" } ?: ""})"

    companion object {
        private const val MAX_CODE = 64

        /**
         * Reads a failure body, whatever it is: a problem document, the older
         * `{"error": {"code": ...}}` or `{"error": "..."}` shapes, or not JSON
         * at all (an edge proxy's HTML page), which gives a problem with no code.
         */
        fun parse(status: Int, body: String, retryAfterHeader: String? = null): Problem {
            val root = runCatching { Wire.json.parseToJsonElement(body) as? JsonObject }.getOrNull()
            val error = root?.get("error")
            val code = (root?.get("code")?.stringOrNull ?: error["code"]?.stringOrNull ?: error?.stringOrNull)
                ?.take(MAX_CODE)
                ?.takeIf { it.isNotBlank() }
            val retryAfter = root?.get("retryAfterSeconds")?.longOrNull
                ?: retryAfterHeader?.trim()?.toLongOrNull()
            return Problem(
                status = status,
                code = code,
                title = root?.get("title")?.stringOrNull,
                detail = root?.get("detail")?.stringOrNull,
                requestId = root?.get("requestId")?.stringOrNull,
                retryAfterSeconds = retryAfter,
                members = root ?: JsonObject(emptyMap()),
            )
        }

        /** A problem made on the device (the sample backend, tests). */
        fun of(status: Int, code: String, vararg members: Pair<String, Any?>): Problem {
            val all = buildMap {
                put("status", JsonPrimitive(status))
                put("code", JsonPrimitive(code))
                for ((name, value) in members) {
                    when (value) {
                        null -> Unit
                        is Number -> put(name, JsonPrimitive(value))
                        is Boolean -> put(name, JsonPrimitive(value))
                        is Instant -> put(name, JsonPrimitive(InstantSerializer.format(value)))
                        else -> put(name, JsonPrimitive(value.toString()))
                    }
                }
            }
            val retry = (members.firstOrNull { it.first == "retryAfterSeconds" }?.second as? Number)?.toLong()
            return Problem(status = status, code = code, retryAfterSeconds = retry, members = JsonObject(all))
        }
    }
}

/** `text_refused` and `line_rejected`'s `reason` for contact details; a `reason`, not a code, so not in [ProblemCodes]. */
private const val REASON_CONTACT = "contact"

/**
 * The error codes the API sends (`code` of a problem), exactly the server's
 * catalogue (a test holds the two together). Constants, not an enum: a newer
 * server may send one this build does not know, which callers treat like its
 * HTTP status.
 */
object ProblemCodes {
    // Generic
    const val BAD_REQUEST = "bad_request"
    const val VALIDATION_FAILED = "validation_failed"
    const val UNAUTHORIZED = "unauthorized"
    const val TOKEN_EXPIRED = "token_expired"
    const val FORBIDDEN = "forbidden"
    const val NOT_FOUND = "not_found"

    /** An invite code no account has. */
    const val REFERRAL_CODE_UNKNOWN = "referral_code_unknown"
    const val METHOD_NOT_ALLOWED = "method_not_allowed"

    /**
     * A client id already used for something else (a message's in another
     * conversation, a request's to another person): that id is spent.
     */
    const val CONFLICT = "conflict"
    const val PAYLOAD_TOO_LARGE = "payload_too_large"
    const val UNSUPPORTED_MEDIA_TYPE = "unsupported_media_type"
    const val RATE_LIMITED = "rate_limited"
    const val INTERNAL = "internal"
    const val SERVICE_UNAVAILABLE = "service_unavailable"

    /** GIF search is off or its provider is not answering. */
    const val GIF_UNAVAILABLE = "gif_unavailable"

    // 400
    const val PHONE_INVALID = "phone_invalid"
    const val OTP_INVALID = "otp_invalid"
    const val GOOGLE_TOKEN_INVALID = "google_token_invalid"

    /** A map box in the wrong order, out of range or across the antimeridian. */
    const val BBOX_INVALID = "bbox_invalid"

    // 401
    const val REFRESH_INVALID = "refresh_invalid"
    const val REFRESH_REUSED = "refresh_reused"

    // 403
    const val ACCOUNT_BANNED = "account_banned"
    const val ACCOUNT_SUSPENDED = "account_suspended"
    const val ACCOUNT_DELETED = "account_deleted"
    const val PHONE_BANNED = "phone_banned"
    const val PHONE_NOT_ALLOWED = "phone_not_allowed"
    const val DEVICE_BANNED = "device_banned"
    const val ONBOARDING_INCOMPLETE = "onboarding_incomplete"
    const val SNOOZED = "snoozed"
    const val LOCATION_REQUIRED = "location_required"
    const val ENTITLEMENT_REQUIRED = "entitlement_required"
    const val CALLS_NOT_ALLOWED = "calls_not_allowed"

    /** The plan does not let the account send this kind of media in chats (`kind`: photo, voice or gif). */
    const val CHAT_MEDIA_NOT_ALLOWED = "chat_media_not_allowed"
    const val STORE_NOT_SUPPORTED = "store_not_supported"

    /** Sign-up is not open in the account's country (its location, during sign-up). */
    const val COUNTRY_NOT_SUPPORTED = "country_not_supported"

    /** Profile videos are switched off: no new one is taken (deleting one still is). */
    const val PROFILE_VIDEO_OFF = "profile_video_off"
    const val CONSENT_REQUIRED = "consent_required"

    /** The opening question is switched off: nothing of it is shown. */
    const val OPENER_OFF = "opener_off"

    /** Hiding from phone numbers is switched off; whoever is hidden stays hidden. */
    const val HIDDEN_CONTACTS_OFF = "hidden_contacts_off"

    /** Crash reports are switched off: what was kept is thrown away. */
    const val CRASH_REPORTS_OFF = "crash_reports_off"

    /** News without Google is switched off: the phone stops asking. */
    const val NEWS_OFF = "news_off"

    /** The quiet connection is switched off: the phone asks now and then instead. */
    const val NEWS_LIVE_OFF = "news_live_off"

    // 409
    /** The face check: this account has its badge. */
    const val ALREADY_VERIFIED = "already_verified"

    /** The face check: the last clip still waits for the team. */
    const val FACE_CHECK_OPEN = "face_check_open"
    const val ALREADY_SET = "already_set"
    const val POSITION_TAKEN = "position_taken"
    const val ALREADY_REQUESTED = "already_requested"
    const val PLAN_FULL = "plan_full"

    /** This account's social mode is off. */
    const val SOCIAL_OFF = "social_off"

    /** Social mode is not offered (turned off for everyone). */
    const val SOCIAL_DISABLED = "social_disabled"
    const val ALREADY_WAVED = "already_waved"

    /** This account was already counted as someone's invite. */
    const val REFERRAL_CLAIMED = "referral_claimed"
    const val ALREADY_MATCHED = "already_matched"
    const val CONFIRM_REQUIRED = "confirm_required"
    // A busy callee is never revealed: the call rings and ends as missed, so there is no code for it.
    const val CALLER_BUSY = "caller_busy"
    const val NOT_RINGING = "not_ringing"
    const val ANSWERED_ELSEWHERE = "answered_elsewhere"
    const val CALL_NOT_LIVE = "call_not_live"
    const val APPEAL_OPEN = "appeal_open"

    /** A message on a support request that is closed: a new request can be filed. */
    const val TICKET_CLOSED = "ticket_closed"
    const val PURCHASE_OTHER_ACCOUNT = "purchase_other_account"

    // 410
    const val OTP_EXPIRED = "otp_expired"
    const val CONVERSATION_ENDED = "conversation_ended"
    const val VIEW_ONCE_OPENED = "view_once_opened"
    const val VIEW_ONCE_EXPIRED = "view_once_expired"

    /** An invite code can be entered only in the first days after sign-up. */
    const val REFERRAL_TOO_LATE = "referral_too_late"

    // 422
    /** Hiding from the number this account signs in with. */
    const val PHONE_OWN = "phone_own"

    /** The face check compares with an approved main photo, and there is none. */
    const val MAIN_PHOTO_REQUIRED = "main_photo_required"
    const val UNDER_AGE = "under_age"
    const val FIELD_INVALID = "field_invalid"

    /** A GIF id the server never listed (or no longer knows). */
    const val GIF_UNKNOWN = "gif_unknown"

    /** A social line the text check refused. */
    const val LINE_REJECTED = "line_rejected"

    /** This account's own invite code. */
    const val REFERRAL_SELF = "referral_self"
    const val TEXT_REFUSED = "text_refused"
    const val MESSAGE_REFUSED = "message_refused"
    const val PHOTO_LIMIT = "photo_limit"

    /** Deleting a photo would leave fewer than the minimum (the last one included). */
    const val PHOTO_MIN = "photo_min"

    /** A boost while nobody is shown the account; nothing was taken. */
    const val NOT_SHOWN = "not_shown"
    const val UPLOAD_MISSING = "upload_missing"
    const val PURCHASE_INVALID = "purchase_invalid"
    const val LIMIT_REACHED = "limit_reached"
    const val NOT_APPEALABLE = "not_appealable"

    // 426, 429, 503
    const val UPGRADE_REQUIRED = "upgrade_required"
    const val QUOTA_EXCEEDED = "quota_exceeded"
    const val OTP_LOCKED = "otp_locked"
    const val MAINTENANCE = "maintenance"
    /** The team holds this one part of the service closed for now (`part`, `until`). */
    const val PAUSED = "paused"
    const val SMS_UNAVAILABLE = "sms_unavailable"
    const val STORE_UNAVAILABLE = "store_unavailable"

    /** The account's state, not this request, is the reason: the session itself is fine. */
    val ACCOUNT_STATE: Set<String> = setOf(ACCOUNT_BANNED, ACCOUNT_SUSPENDED, ACCOUNT_DELETED)
}
