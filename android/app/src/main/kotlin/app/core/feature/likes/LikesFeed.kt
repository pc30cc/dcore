package app.core.feature.likes

import app.core.common.Clock
import app.core.model.RealtimeEvent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Likes reaching this phone, whatever screen is open (a thread, the
 * settings, another tab): the count the Likes tab shows, and when the last
 * like came, so the likes list reloads at once if it is on screen, else the
 * next time it is. A `like` event on the socket, or a like push while the
 * app is in front, says so; nothing is fetched for it.
 */
class LikesFeed(private val clock: Clock) {
    private val _total = MutableStateFlow<LikesTotal?>(null)

    /** The Likes tab's count: the last likes page's, or a `like` event's since; null while unknown. */
    val total: StateFlow<LikesTotal?> = _total.asStateFlow()

    private val _arrivedAt = MutableStateFlow(0L)

    /** When the last like reached the phone (this phone's clock, ms); 0 when none has in this process. */
    val arrivedAt: StateFlow<Long> = _arrivedAt.asStateFlow()

    private val following = AtomicBoolean(false)

    /** Follows the realtime socket's `like` events, for the life of [scope]; once. */
    fun follow(events: Flow<RealtimeEvent>, scope: CoroutineScope) {
        if (!following.compareAndSet(false, true)) return
        scope.launch {
            events.filterIsInstance<RealtimeEvent.LikeReceived>().collect { arrived(it.like.total) }
        }
    }

    /** A like arrived; [total] is the account's count after it, when the message carried one. */
    fun arrived(total: Int?) {
        if (total != null) _total.value = LikesTotal(total)
        _arrivedAt.value = maxOf(_arrivedAt.value + 1, clock.nowMillis())
    }

    /** The likes list loaded: its count is the tab's. */
    fun listed(total: LikesTotal) {
        _total.value = total
    }
}
