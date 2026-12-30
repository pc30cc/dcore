package app.core.push

import app.core.common.Diag
import app.core.model.Id
import app.core.model.PublicUid
import app.core.model.PushData
import app.core.model.PushTypes

/**
 * Who draws rings and stops them: the call layer, which sets itself here.
 * Returns true when it took the push.
 */
fun interface CallPushHandler {
    suspend fun onCallPush(push: PushData, data: Map<String, String>, sentTimeMillis: Long): Boolean
}

/**
 * Who hears a support answer's push: the support inbox, which sets the dot
 * and returns true when that request is on screen (its notification is then
 * not drawn).
 */
fun interface SupportPushHandler {
    fun replied(ticketId: Id): Boolean
}

/** What a push means for the chat, while the app is running. */
interface PushChatHooks {
    /** The account signed in on this phone, as stored (no request): a push for nobody is dropped. */
    suspend fun signedInAccount(): PublicUid?

    /** Whether that conversation is on screen right now (its message pushes are not shown). */
    fun isViewing(conversationId: Id): Boolean

    /** Whether the thread of that first message is on screen right now. */
    fun isViewingFirst(requestId: Id): Boolean

    /** A message the phone may not have yet: its thread is read when next opened. */
    suspend fun messageArrived(conversationId: Id)

    /** A new match: the conversation list is read again (normally answered 304 or with the new row). */
    suspend fun listChanged()

    /** A message request arrived: the inbox is read again unless realtime already brought it. */
    suspend fun requestArrived()
}

/**
 * The one place a push is decided on, whichever way it arrives: over Google,
 * or in the phone's own list of news (push/news). Where the server keeps such
 * a list for this phone every push is data only and comes here in every state
 * of the app; where it does not, the system draws the background ones itself
 * and only rings, and what comes while the app is in front, reach this.
 *
 * The router updates the chat (a message push marks its thread to be read)
 * and draws the notification, unless that conversation is on screen. A push
 * that came both ways carries one id and is dealt with once ([firstTime]).
 *
 * The app's screens hear of a push by reading something from the server.
 * While nobody looks at them they are told later, on the way back to the
 * front ([backInFront]): a phone in a pocket asks for nothing.
 */
class PushRouter(
    private val notifications: NotificationSink,
    private val chat: PushChatHooks,
    private val diag: Diag = Diag.Android,
    /** Whether the push of that id is new here; it is remembered as dealt with from then on. */
    private val firstTime: (Id) -> Boolean = { true },
    private val inFront: () -> Boolean = { true },
) {
    /** Set by the call layer; rings arriving while it is not set are dropped (and logged). */
    @Volatile var calls: CallPushHandler? = null

    /** Set by the app: the support inbox's dot. */
    @Volatile var support: SupportPushHandler? = null

    /** Set by the app: a like came, with the account's count when the push carried one (the Likes tab reloads). */
    @Volatile var likes: ((total: Int?) -> Unit)? = null

    /** Set by the app: a report this account filed was decided (the reports page reloads). */
    @Volatile var reports: (() -> Unit)? = null

    /** What the screens have not been told of yet, one of a kind. */
    private val untold = LinkedHashMap<String, suspend () -> Unit>()

    /**
     * Handles one push. [title] and [body] are the text of Google's
     * notification, when the push is one; a data-only push carries its own in
     * [data]. Returns what was done, for the log and the tests.
     */
    suspend fun onMessage(data: Map<String, String>, title: String?, body: String?, sentTimeMillis: Long): PushHandled {
        val push = PushData.parse(data) ?: unreadable(data) ?: return PushHandled.Ignored
        val handler = calls
        if (push.isRing && handler == null) {
            diag.info(AREA, "ring dropped: no call handler")
            return PushHandled.Ignored
        }
        // A ring and its stop are the calls' own business, signed in or not.
        if (!push.isRing && chat.signedInAccount() == null) {
            diag.info(AREA, "${push.type} push for nobody signed in: dropped")
            return PushHandled.Ignored
        }
        val id = data[PushDrawn.ID]?.takeIf(CallRing::isId)
        if (id != null && !firstTime(id)) {
            diag.info(AREA, "${push.type} push ${Diag.id(id)} came before: dropped")
            return PushHandled.Repeated
        }
        if (push.isRing || push is PushData.CallMissed) {
            if (handler?.onCallPush(push, data, sentTimeMillis) == true) return PushHandled.ToCalls
            if (push.isRing) return PushHandled.Ignored
        }
        return draw(push, data, title ?: data[PushDrawn.TITLE], body ?: data[PushDrawn.BODY])
    }

    private suspend fun draw(push: PushData, data: Map<String, String>, title: String?, body: String?): PushHandled =
        when (push) {
            is PushData.NewMessage -> {
                chat.messageArrived(push.conversationId)
                if (chat.isViewing(push.conversationId)) {
                    PushHandled.OnScreen
                } else {
                    notifications.show(push, title, body)
                    PushHandled.Shown
                }
            }
            is PushData.NewMatch -> {
                tell("list") { chat.listChanged() }
                notifications.show(push, title, body)
                PushHandled.Shown
            }
            is PushData.Nudge -> {
                // Already in that conversation: nothing to remind of.
                if (chat.isViewing(push.conversationId)) {
                    PushHandled.OnScreen
                } else {
                    notifications.show(push, title, body)
                    PushHandled.Shown
                }
            }
            is PushData.NewRequest -> {
                tell("requests") { chat.requestArrived() }
                if (chat.isViewingFirst(push.requestId)) {
                    PushHandled.OnScreen
                } else {
                    notifications.show(push, title, body)
                    PushHandled.Shown
                }
            }
            is PushData.CallMissed -> {
                chat.messageArrived(push.conversationId)
                notifications.show(push, title, body)
                PushHandled.Shown
            }
            is PushData.SupportReply -> {
                var onScreen = false
                tell("support:${push.ticketId}") { onScreen = support?.replied(push.ticketId) == true }
                if (onScreen) {
                    PushHandled.OnScreen
                } else {
                    notifications.show(push, title, body)
                    PushHandled.Shown
                }
            }
            is PushData.NewLike -> {
                likes?.invoke(push.total.takeIf { it > 0 })
                notifications.show(push, title, body)
                PushHandled.Shown
            }
            is PushData.ReportOutcome -> {
                tell("reports") { reports?.invoke() }
                notifications.show(push, title, body)
                PushHandled.Shown
            }
            PushData.AccountNotice, PushData.VerificationResult, is PushData.Offer, is PushData.Social, PushData.ReferralReward -> {
                notifications.show(push, title, body)
                PushHandled.Shown
            }
            is PushData.Unknown -> {
                val drawn = PushDrawn.of(push.type, data)
                if (drawn == null) {
                    PushHandled.Ignored
                } else {
                    notifications.showAsWritten(drawn)
                    PushHandled.Shown
                }
            }
            is PushData.CallIncoming, is PushData.CallCancel -> PushHandled.Ignored
        }

    /**
     * A push whose data this build cannot make sense of, though it knows the
     * type (a newer server's): what it says is still for the person. A ring
     * that does not hold together is none.
     */
    private fun unreadable(data: Map<String, String>): PushData? =
        data["type"]?.trim()?.takeIf { it.isNotEmpty() && it != PushTypes.CALL_INCOMING && it != PushTypes.CALL_CANCEL }?.let(PushData::Unknown)

    /** Tells the app's screens now, or once somebody looks at them again. */
    private suspend fun tell(what: String, telling: suspend () -> Unit) {
        if (inFront()) return telling()
        synchronized(untold) { if (untold.size < MAX_UNTOLD || what in untold) untold[what] = telling }
    }

    /** Somebody looks at the app again: its screens hear what came in the meantime. */
    suspend fun backInFront() {
        val waiting = synchronized(untold) { untold.values.toList().also { untold.clear() } }
        waiting.forEach { it() }
    }

    /** Signed out: what the screens were not told of is nobody's news any more. */
    fun forget() = synchronized(untold) { untold.clear() }

    private companion object {
        const val AREA = "Push"
        const val MAX_UNTOLD = 32
    }
}

enum class PushHandled { Shown, OnScreen, ToCalls, Ignored, Repeated }

/** What the server wrote for a push the app draws itself: the text, and where in the shade it belongs. */
data class PushDrawn(val type: String, val title: String, val body: String, val channel: String, val tag: String) {
    companion object {
        /** The push's own id, the same whichever way it comes. */
        const val ID = "id"
        const val TITLE = "title"
        const val BODY = "body"
        private const val CHANNEL = "channel"
        private const val TAG = "tag"
        private const val MAX_TAG = 120

        /** Null when the push says nothing a person could read. A channel this build does not have, or that rings, is the account's. */
        fun of(type: String, data: Map<String, String>): PushDrawn? {
            val title = data[TITLE]?.trim()?.takeIf { it.isNotEmpty() } ?: return null
            val body = data[BODY]?.trim()?.takeIf { it.isNotEmpty() } ?: return null
            return PushDrawn(
                type = type,
                title = title,
                body = body,
                channel = data[CHANNEL]?.takeIf { it in PushChannels.NEWS } ?: PushChannels.ACCOUNT,
                tag = data[TAG]?.takeIf { it.isNotBlank() && it.length <= MAX_TAG } ?: "$type:${data[ID].orEmpty()}",
            )
        }
    }
}
