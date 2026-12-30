package app.core.push

import android.content.Context
import android.content.Intent
import app.core.MainActivity
import app.core.model.Id
import app.core.model.PushData
import app.core.model.PushTypes
import app.core.model.ReportState
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/** A place in the app a notification (or a link) opens. */
sealed interface OpenTarget {
    data class Thread(val conversationId: Id) : OpenTarget
    /** A first message that came: the thread with who wrote it. */
    data class FirstMessage(val requestId: String) : OpenTarget
    data object Chats : OpenTarget
    data object Likes : OpenTarget
    data object Account : OpenTarget

    /** One's own profile (the end of sign-up's «پروفایلم رو ببینم»; no notification opens it). */
    data object Profile : OpenTarget

    /** The face check's result (its push). */
    data object FaceCheck : OpenTarget
    data class Support(val ticketId: Id?) : OpenTarget

    /**
     * A campaign push: [deeplink] is its in-app path (never a web address;
     * [CampaignLink] reads it), [campaignId] what the open is reported under,
     * [openSig] the push's open proof the report carries (none: no report).
     */
    data class Offer(val campaignId: String, val deeplink: String, val openSig: String? = null) : OpenTarget {
        // The proof is per person: never in a log line or a failure message.
        override fun toString(): String = "Offer(campaignId=$campaignId, deeplink=$deeplink, openSig=${if (openSig == null) "none" else "kept"})"
    }

    /** An in-app path from inside the app (an announcement's button), read like a campaign push's; nothing is reported. */
    data class InApp(val deeplink: String) : OpenTarget

    /** The safety page (a date check-in's notification): the emergency numbers. */
    data object Safety : OpenTarget

    /** The invite page (a referral reward's notification). */
    data object Invite : OpenTarget

    /** Social: the waves received, or (with [planId]) this account's plans. */
    data class Social(val planId: Id?) : OpenTarget

    /** The reports this account filed (a report decided). */
    data object MyReports : OpenTarget
}

/**
 * Notification taps, read back into places. A tap on a notification the
 * system drew carries the push's data as intent extras; one the app drew
 * carries the same keys ([extras]), so both open the same screen.
 *
 * The activity is exported (it is the launcher), so anything could send it
 * these extras: they only ever choose a screen of the signed-in account, and
 * the screen checks with the account's own data. A conversation id that is
 * not this account's opens nothing.
 */
object OpenTargets {
    const val ACTION_OPEN = "app.core.action.OPEN"
    private const val EXTRA_OPEN = "open"
    private const val OPEN_SAFETY = "safety"

    /** Opens the safety page (a check-in's notification); not a push, so it carries no `type`. */
    fun safetyIntent(context: Context): Intent = Intent(context, MainActivity::class.java)
        .setAction(ACTION_OPEN)
        .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        .putExtra(EXTRA_OPEN, OPEN_SAFETY)

    fun extras(push: PushData): Map<String, String> = buildMap {
        put("type", push.type)
        when (push) {
            is PushData.NewMessage -> {
                put("conversationId", push.conversationId)
                put("messageId", push.messageId)
            }
            is PushData.NewMatch -> put("conversationId", push.conversationId)
            is PushData.Nudge -> {
                put("conversationId", push.conversationId)
                put("kind", push.kind)
            }
            is PushData.CallMissed -> {
                put("conversationId", push.conversationId)
                put("callId", push.callId)
            }
            is PushData.NewRequest -> put("requestId", push.requestId)
            is PushData.SupportReply -> put("ticketId", push.ticketId)
            is PushData.ReportOutcome -> {
                put("reportId", push.reportId)
                if (push.outcome != ReportState.Unknown) put("outcome", push.outcome.wire)
            }
            is PushData.Social -> {
                put("kind", push.kind)
                push.planId?.let { put("planId", it) }
            }
            is PushData.Offer -> {
                put("campaignId", push.campaignId)
                put("deeplink", push.deeplink)
                push.openSig?.let { put("openSig", it) }
            }
            else -> Unit
        }
    }

    /** Where [push] opens. Rings are the call layer's; nothing here. */
    fun of(push: PushData): OpenTarget? = when (push) {
        is PushData.NewMessage -> OpenTarget.Thread(push.conversationId)
        is PushData.NewMatch -> OpenTarget.Thread(push.conversationId)
        is PushData.Nudge -> OpenTarget.Thread(push.conversationId)
        is PushData.CallMissed -> OpenTarget.Thread(push.conversationId)
        is PushData.NewRequest -> OpenTarget.FirstMessage(push.requestId)
        is PushData.NewLike -> OpenTarget.Likes
        is PushData.AccountNotice -> OpenTarget.Account
        PushData.VerificationResult -> OpenTarget.FaceCheck
        is PushData.SupportReply -> OpenTarget.Support(push.ticketId)
        is PushData.Social -> OpenTarget.Social(push.planId)
        PushData.ReferralReward -> OpenTarget.Invite
        is PushData.ReportOutcome -> OpenTarget.MyReports
        is PushData.Offer -> OpenTarget.Offer(push.campaignId, push.deeplink, push.openSig)
        else -> null
    }

    /**
     * The place an activity intent asks for, or null when it carries no push.
     * Opening the app again from Recents hands back the intent that started
     * its task, the tap's extras included: that is no tap, so it opens
     * nothing (and reports no campaign open).
     */
    fun fromIntent(intent: Intent?): OpenTarget? {
        if (intent == null || intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return null
        val extras = intent.extras ?: return null
        if (extras.getString(EXTRA_OPEN) == OPEN_SAFETY) return OpenTarget.Safety
        val type = extras.getString("type") ?: return null
        if (type == PushTypes.CALL_INCOMING || type == PushTypes.CALL_CANCEL) return null
        val data = extras.keySet().mapNotNull { key -> extras.getString(key)?.let { key to it } }.toMap()
        return PushData.parse(data)?.let(::of)
    }
}

/**
 * Places the app was asked to open (a notification tap), waiting for the
 * navigation to take them. One at a time: a newer tap replaces an older one
 * nobody took yet.
 */
class AppLinks {
    private val _pending = MutableStateFlow<OpenTarget?>(null)
    val pending: StateFlow<OpenTarget?> = _pending.asStateFlow()

    fun open(target: OpenTarget) {
        _pending.value = target
    }

    /** The navigation took [target]. */
    fun taken(target: OpenTarget) {
        _pending.compareAndSet(target, null)
    }
}
