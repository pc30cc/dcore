package app.core.push.news

import app.core.common.Diag
import app.core.model.Id
import app.core.model.NewsToken
import app.core.model.ProblemCodes
import app.core.model.RealtimeEvent
import app.core.model.RealtimeToken
import app.core.net.ApiError
import app.core.realtime.RealtimeClient
import app.core.realtime.RealtimeHealth
import app.core.realtime.RealtimeSink
import app.core.realtime.RealtimeTiming
import app.core.realtime.RealtimeTransport
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.transformLatest
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.random.Random

/** Why the quiet connection is over for good. */
enum class QuietEnd {
    /** The session is gone, or the account may not be told anything now. */
    SignedOut,

    /** The panel closed the quiet connections; asking now and then goes on. */
    LiveOff,

    /** The panel turned the news off altogether. */
    NewsOff,
}

/** Keeps the phone from falling asleep over a question. */
interface Wakefulness {
    /** Awake from now on, for a few seconds at the most. */
    fun hold()
    fun release()

    object None : Wakefulness {
        override fun hold() = Unit
        override fun release() = Unit
    }
}

/**
 * One silent connection that says only «there is something for you»: the
 * usual client ([RealtimeClient]: pings answered, the token renewed in band,
 * a wait that grows between attempts) over a token of its own, which opens a
 * channel that carries nothing but that. To the server it is no sign that
 * anybody is there.
 *
 * On every such word, and each time the connection is up again, the phone asks
 * for its news ([ask]). A word that comes while it asks is answered by one
 * more question.
 */
class QuietConnection(
    private val token: suspend () -> NewsToken,
    transport: RealtimeTransport,
    private val ask: suspend () -> NewsAnswer,
    /** Whether the push of that id has been dealt with already (Google was quicker). */
    private val knows: (Id) -> Boolean,
    /** The build's socket address, for a token that names no usable one. */
    fallbackUrl: String,
    alternates: () -> List<String> = { emptyList() },
    private val wakefulness: Wakefulness = Wakefulness.None,
    clock: () -> Long = System::currentTimeMillis,
    random: Random = Random.Default,
    diag: Diag = Diag.Android,
    appVersion: String = "",
    timing: RealtimeTiming = PATIENT,
) {
    private val words = Channel<Unit>(Channel.CONFLATED)

    /** Which of the panel's switches refused the last token. */
    @Volatile private var refused: QuietEnd? = null

    /** One client for all the times the connection opens: the token in hand lives longer than one of them. */
    private val client = RealtimeClient(
        tokens = ::socketToken,
        transport = transport,
        sink = object : RealtimeSink {
            override fun onEvent(event: RealtimeEvent) {
                if (event is RealtimeEvent.NewsWaiting && !knows(event.id)) word()
            }

            override fun onConnected(recovered: Boolean, first: Boolean) = word()

            override fun onHealth(health: RealtimeHealth) = Unit
        },
        fallbackUrl = fallbackUrl,
        clock = clock,
        random = random,
        diag = diag,
        timing = timing,
        appVersion = appVersion,
        alternates = alternates,
    )

    /**
     * Stays connected over the network [line] names, closed while it names
     * none (no network, or somebody looks at the app); another network is
     * another connection, opened at once. Returns when it is over for good.
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    suspend fun keep(line: Flow<Long?>): QuietEnd =
        line.distinctUntilChanged().transformLatest { if (it != null) emit(connected()) }.first()

    private suspend fun connected(): QuietEnd = coroutineScope {
        refused = null
        val connection = async {
            client.run()
            refused ?: QuietEnd.SignedOut
        }
        val questions = async { answerWords() }
        select {
            connection.onAwait { it }
            questions.onAwait { it }
        }.also { coroutineContext.cancelChildren() }
    }

    private fun word() {
        wakefulness.hold()
        words.trySend(Unit)
    }

    private suspend fun answerWords(): QuietEnd {
        var unanswered = 0
        while (true) {
            words.receive()
            val answer = try {
                wakefulness.hold()
                ask()
            } finally {
                wakefulness.release()
            }
            when (answer) {
                is NewsAnswer.Asked -> unanswered = 0
                NewsAnswer.Off -> return QuietEnd.NewsOff
                NewsAnswer.Over -> return QuietEnd.SignedOut
                is NewsAnswer.Later -> {
                    // Again a few times; then the next word asks, or the background job.
                    val pause = AGAIN_MS.getOrNull(unanswered++)
                    if (pause == null) {
                        unanswered = 0
                        continue
                    }
                    val told = answer.seconds?.times(1_000)?.coerceAtMost(LONGEST_WAIT_MS)
                    // What the server asked for is kept; a pause of our own ends with the next word.
                    if (told != null) delay(told) else withTimeoutOrNull(pause) { words.receive() }
                    words.trySend(Unit)
                }
            }
        }
    }

    private suspend fun socketToken(): RealtimeToken {
        val token = try {
            token()
        } catch (e: ApiError.Http) {
            refused = when (e.code) {
                ProblemCodes.NEWS_OFF -> QuietEnd.NewsOff
                ProblemCodes.NEWS_LIVE_OFF -> QuietEnd.LiveOff
                else -> {
                    if (e.status == 429 || e.status == 503) delay(((e.problem.retryAfterSeconds ?: 60) * 1_000).coerceAtMost(LONGEST_WAIT_MS))
                    throw e
                }
            }
            // To the client no token to be had is a session that ended: it stops.
            throw ApiError.Unauthorized(e.problem)
        }
        return RealtimeToken(wsUrl = token.wsUrl, token = token.token, expiresAt = token.expiresAt, channel = token.channel, broadcast = null)
    }

    companion object {
        /**
         * Slower to come back than the app's own connection: nobody waits in
         * front of it, and what comes meanwhile waits in the list. The network
         * coming back opens it at once.
         */
        val PATIENT = RealtimeTiming(
            backoffStepsMs = listOf(2_000, 5_000, 15_000, 60_000, 120_000, 300_000),
            backoffCapMs = 300_000,
            terminalFloorMs = 60_000,
        )

        /** The pauses between questions nobody answered. */
        private val AGAIN_MS = listOf(5_000L, 20_000L, 60_000L)
        private const val LONGEST_WAIT_MS = 15 * 60_000L
    }
}
