package app.core.sync

import app.core.common.Diag
import app.core.common.runCatchingUnlessCancelled
import app.core.model.Id
import app.core.storage.SecretStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * Whether the team answered a support request the person has not seen yet:
 * the dot on Settings → Help and on «پیام به پشتیبانی».
 *
 * It never asks the server (no request at a cold start): the dot comes from
 * the `support` realtime event and from the push while the app is in front,
 * and goes once the requests list shows none unread, or once every request
 * answered since is opened. It is kept on the phone across restarts and
 * forgotten at sign-out.
 *
 * [news] says a request changed (an answer, a close by the team), so an open
 * list or thread reads it again; only an answer lights the dot ([onReply]),
 * a status change alone does not ([changed]). [visibleTicket] is the thread
 * on screen, whose answers raise no dot and draw no notification. A list
 * read clears the dot only when no answer was heard while it was on its way
 * ([mark], [seen]); a page that shows an unread answer lights it ([raise]).
 */
class SupportInbox(
    private val store: SecretStore,
    private val scope: CoroutineScope,
    private val diag: Diag = Diag.Android,
) {
    private val _unread = MutableStateFlow(false)
    val unread: StateFlow<Boolean> = _unread.asStateFlow()

    /** The thread on screen (set while it is resumed). */
    val visibleTicket = MutableStateFlow<Id?>(null)

    private val _news = MutableSharedFlow<Id>(extraBufferCapacity = 8)
    val news: SharedFlow<Id> = _news.asSharedFlow()

    private val lock = Any()

    /** Requests answered since the dot was last cleared, as heard in this process. */
    private val answered = mutableSetOf<Id>()

    /** The dot came from the phone's store: which requests it is for is not known (the list clears it). */
    private var fromStore = false

    /** Changes made before the stored value was read win over it. */
    private var touched = false

    /** Answers heard in this process: a list read clears the dot only when none came while it was on its way. */
    private var answers = 0L

    private val writes = Mutex()

    init {
        scope.launch {
            val stored = runCatchingUnlessCancelled { store.read(KEY) }.getOrNull() == "1"
            synchronized(lock) {
                if (!touched && stored) {
                    fromStore = true
                    _unread.value = true
                }
            }
        }
    }

    /**
     * The team answered (or otherwise changed) [ticketId]: a dot, unless that
     * request is on screen. Returns true when it is on screen (its push is
     * not drawn then).
     */
    fun onReply(ticketId: Id): Boolean {
        val onScreen = visibleTicket.value == ticketId
        synchronized(lock) { answers += 1 }
        if (!onScreen) {
            synchronized(lock) { answered += ticketId }
            set(true)
        }
        _news.tryEmit(ticketId)
        return onScreen
    }

    /** [ticketId] changed without an answer (closed, reopened): open screens read it again, the dot stays as it is. */
    fun changed(ticketId: Id) {
        _news.tryEmit(ticketId)
    }

    /** Where the answers heard stand now: taken before a list read, handed to [seen] after it. */
    fun mark(): Long = synchronized(lock) { answers }

    /** [ticketId]'s thread was read: the dot goes when it was the last request it stood for. */
    fun opened(ticketId: Id) {
        val clear = synchronized(lock) {
            answered -= ticketId
            answered.isEmpty() && !fromStore && _unread.value
        }
        if (clear) set(false)
    }

    /** The list shows no unread request; read since [since] ([mark]): an answer heard meanwhile keeps the dot. */
    fun seen(since: Long? = null) {
        val clear = synchronized(lock) {
            if (since != null && answers != since) return@synchronized false
            answered.clear()
            fromStore = false
            true
        }
        if (clear) set(false)
    }

    /** A page of the list shows an unread answer: the dot, for a request this process may not have heard of (the list clears it). */
    fun raise() {
        synchronized(lock) { fromStore = true }
        set(true)
    }

    /** At sign-out: nothing of this account's requests stays on the phone. */
    fun clear() = seen(null)

    private fun set(value: Boolean) {
        val changed = synchronized(lock) {
            val was = touched && _unread.value == value
            touched = true
            _unread.value = value
            !was
        }
        if (!changed) return
        scope.launch {
            writes.withLock {
                // The latest value, whichever write gets here last.
                val now = _unread.value
                runCatchingUnlessCancelled { if (now) store.write(KEY, "1") else store.remove(KEY) }
                    .onFailure { diag.warn(AREA, "support dot not stored: ${it.javaClass.simpleName}") }
            }
        }
    }

    private companion object {
        const val KEY = "support.unread"
        const val AREA = "Support"
    }
}
