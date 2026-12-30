package app.core.push.news

import app.core.common.Clock
import app.core.common.Diag
import app.core.common.runCatchingUnlessCancelled
import app.core.model.Id
import app.core.model.InstantSerializer
import app.core.model.NewsItem
import app.core.model.NewsPage
import app.core.model.ProblemCodes
import app.core.model.PushTypes
import app.core.net.ApiError
import app.core.push.CallRing
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.time.Instant
import java.util.concurrent.atomic.AtomicBoolean

/** How a question for the news ended. */
sealed interface NewsAnswer {
    /** Answered, and everything in the answer dealt with; the next question is due in [nextSeconds]. */
    data class Asked(val nextSeconds: Long) : NewsAnswer

    /** No answer this time; [seconds] is how long the server said to wait, when it said so. */
    data class Later(val seconds: Long? = null) : NewsAnswer

    /** The panel's switch is off. */
    data object Off : NewsAnswer

    /** There is nobody to ask for: signed out, restricted, or a session that knows no phone. */
    data object Over : NewsAnswer
}

/**
 * Asks the server for the pushes that wait for this phone and hands each to
 * the router, exactly as Google would have brought it (`GET
 * /v1/devices/current/news`).
 *
 * One question at a time. Somebody who wants an answer while one is on its
 * way gets the answer to a question asked after they came, and however many
 * they are, it is one question.
 *
 * What is not handed on is only remembered:
 *  - what is over by the server's own clock (the phone's may be hours off);
 *  - what came while the app was in front, where the person saw it: all of it
 *    while the app is in front now, else what was sent before it was left. A
 *    ring that is still ringing rings either way.
 */
class NewsReader(
    private val ask: suspend (after: Id?) -> NewsPage,
    private val memory: NewsMemory,
    /** The push router: a push's data, and when the server sent it. */
    private val route: suspend (data: Map<String, String>, sentAtMillis: Long) -> Unit,
    private val inFront: () -> Boolean,
    private val uptime: () -> Uptime,
    private val clock: Clock = Clock.System,
    private val diag: Diag = Diag.Android,
) {
    private val one = Mutex()
    private val wanted = AtomicBoolean(false)
    private var last: NewsAnswer = NewsAnswer.Later()

    suspend fun read(): NewsAnswer {
        wanted.set(true)
        return one.withLock {
            while (wanted.getAndSet(false)) {
                // What those who wait for it hear if this question is cut short.
                last = NewsAnswer.Later()
                last = question()
            }
            last
        }
    }

    private suspend fun question(): NewsAnswer {
        val page = try {
            askFrom(memory.after)
        } catch (e: ApiError) {
            return meaningOf(e).also { diag.info(AREA, "no news: ${e.code ?: e.javaClass.simpleName}") }
        }
        deal(page)
        return NewsAnswer.Asked(page.nextCheckSeconds)
    }

    private suspend fun askFrom(after: Id?): NewsPage = try {
        ask(after)
    } catch (e: ApiError.Http) {
        // The server does not take the place this phone names: from the beginning, then. What was shown is known by its id.
        if (after == null || e.code != ProblemCodes.VALIDATION_FAILED) throw e
        memory.after = null
        ask(null)
    }

    private suspend fun deal(page: NewsPage) {
        var handed = 0
        for (item in page.items) {
            val seen = !item.isCall && (inFront() || sentBeforeLeaving(item, page.now))
            if (seen || !item.expiresAt.isAfter(page.now)) {
                memory.firstTime(item.id)
                continue
            }
            handed++
            runCatchingUnlessCancelled { hand(item, page.now) }
                .onFailure { diag.warn(AREA, "news ${Diag.id(item.id)} not handled: ${it.javaClass.simpleName}") }
        }
        page.items.lastOrNull()?.let { memory.after = it.id }
        diag.info(AREA, "asked: ${page.items.size} waited, $handed handed on, next in ${page.nextCheckSeconds}s")
    }

    private suspend fun hand(item: NewsItem, now: Instant) {
        // The id is the push's own whatever its data says: what makes it one with Google's copy.
        val data = item.data + (ID to item.id)
        if (!item.isCall) return route(data, item.sentAt.toEpochMilli())
        // A ring lives for seconds. Its times go onto this phone's clock by the server's own: a phone an hour off
        // neither rings for a call that is over nor misses one that is ringing.
        val shift = clock.nowMillis() - now.toEpochMilli()
        val until = data[CallRing.KEY_EXPIRES]?.let(InstantSerializer::parse)?.plusMillis(shift)
        route(if (until == null) data else data + (CallRing.KEY_EXPIRES to InstantSerializer.format(until)), item.sentAt.toEpochMilli() + shift)
    }

    /** Sent before the app was left, so it reached the app itself; false where nobody can say. */
    private fun sentBeforeLeaving(item: NewsItem, now: Instant): Boolean {
        val away = memory.awayMillis(uptime()) ?: return false
        return now.toEpochMilli() - item.sentAt.toEpochMilli() > away
    }

    private val NewsItem.isCall: Boolean get() = data["type"] == PushTypes.CALL_INCOMING || data["type"] == PushTypes.CALL_CANCEL

    private fun meaningOf(e: ApiError): NewsAnswer = when (e) {
        is ApiError.Unauthorized -> NewsAnswer.Over
        is ApiError.Network, is ApiError.Decoding -> NewsAnswer.Later()
        is ApiError.Http -> when {
            e.code == ProblemCodes.NEWS_OFF -> NewsAnswer.Off
            e.status == 400 || e.status == 401 || e.status == 403 || e.isUpgradeRequired -> NewsAnswer.Over
            else -> NewsAnswer.Later(e.problem.retryAfterSeconds)
        }
    }

    private companion object {
        const val AREA = "News"
        const val ID = "id"
    }
}
