package app.core.push.news

import app.core.common.Diag
import app.core.model.Id
import app.core.model.NewsToken
import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.net.ApiError
import app.core.realtime.RealtimeTransport
import app.core.testing.FakeCentrifugo
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import kotlin.random.Random

/** The quiet connection against a scripted server, on a virtual clock: when it is up, what it asks, and what ends it. */
@OptIn(ExperimentalCoroutinesApi::class)
class QuietConnectionTest {

    private class Harness(val test: TestScope) : Wakefulness {
        val server = FakeCentrifugo(CHANNEL)
        val line = MutableStateFlow<Long?>(WIFI)
        var tokens = 0
        var tokenError: ApiError? = null
        var asked = 0
        var answer: suspend () -> NewsAnswer = { NewsAnswer.Asked(900) }
        val known = mutableSetOf<Id>()
        var awake = false

        /** Whether the phone was kept awake at each question. */
        val awakeAt = mutableListOf<Boolean>()

        override fun hold() { awake = true }
        override fun release() { awake = false }

        val connection = QuietConnection(
            token = {
                tokens++
                tokenError?.let { throw it }
                NewsToken(URL, "n$tokens", Instant.ofEpochMilli(test.testScheduler.currentTime + 3_600_000), CHANNEL)
            },
            transport = RealtimeTransport { server.open(it) },
            ask = { asked++; awakeAt += awake; answer() },
            knows = { it in known },
            fallbackUrl = "wss://fallback.test/connection/websocket",
            wakefulness = this,
            clock = { test.testScheduler.currentTime },
            random = Random(7),
            diag = Diag.Silent,
        )

        lateinit var end: Deferred<QuietEnd>

        fun start() {
            end = test.backgroundScope.async { connection.keep(line) }
            // The server's ping every 25 s, so that a quiet hour is not a dead socket.
            test.backgroundScope.launch { while (true) { delay(25_000); server.ping() } }
            test.runCurrent()
        }

        fun news(id: Id) {
            server.publishEphemeral("""{"t":"news","v":1,"id":"$id","at":"2026-11-06T09:15:00.312Z","d":{}}""")
            test.runCurrent()
        }
    }

    @Test
    fun itConnectsOpensItsOwnChannelAndAsksOnce() = runTest {
        val h = Harness(this).apply { start() }
        assertEquals(listOf(URL), h.server.opens)
        assertEquals("n1", h.server.commands[0]["connect"]!!.jsonObject["token"]!!.jsonPrimitive.content)
        val subscribes = h.server.commandsOf("subscribe").map { it["subscribe"]!!.jsonObject }
        assertEquals("nothing but its own channel", listOf(CHANNEL), subscribes.map { it["channel"]!!.jsonPrimitive.content })
        assertNull("nothing is made up for: the list has it", subscribes.single()["recover"])
        assertEquals("what waited until now", 1, h.asked)
        assertFalse(h.end.isCompleted)
    }

    @Test
    fun eachWordIsOneQuestionUnlessGoogleWasQuicker() = runTest {
        val h = Harness(this).apply { start() }
        h.news("1001")
        assertEquals(2, h.asked)
        h.known += "1002"
        h.news("1002")
        assertEquals("shown already", 2, h.asked)
        h.news("1001")
        assertEquals("the same word again", 2, h.asked)
    }

    @Test
    fun wordsThatComeWhileItAsksAreOneMoreQuestion() = runTest {
        val h = Harness(this)
        val gate = CompletableDeferred<Unit>()
        h.answer = { if (h.asked == 1) gate.await(); NewsAnswer.Asked(900) }
        h.start()
        repeat(3) { h.news("${2_001 + it}") }
        assertEquals(1, h.asked)
        gate.complete(Unit)
        runCurrent()
        assertEquals(2, h.asked)
    }

    @Test
    fun thePhoneIsAwakeForTheQuestionAndLetGoAfterIt() = runTest {
        val h = Harness(this).apply { start() }
        h.news("1001")
        assertEquals(listOf(true, true), h.awakeAt)
        assertFalse(h.awake)
    }

    /** Somebody looks at the app, or the network went: closed. Another network: open again at once, with the token in hand. */
    @Test
    fun itIsClosedWithoutALineAndOpensAtOnceOverAnother() = runTest {
        val h = Harness(this).apply { start() }
        h.line.value = null
        runCurrent()
        assertNull("closed", h.server.current)
        h.news("1001")
        advanceTimeBy(600_000)
        assertEquals(1, h.server.opens.size)
        assertEquals(1, h.asked)

        h.line.value = MOBILE
        runCurrent()
        assertEquals(2, h.server.opens.size)
        assertEquals("what came in between", 2, h.asked)
        h.line.value = WIFI
        runCurrent()
        assertEquals(3, h.server.opens.size)
        assertEquals("one token for all of them: it lives an hour", 1, h.tokens)
    }

    @Test
    fun aDroppedConnectionComesBackWithGrowingPauses() = runTest {
        val h = Harness(this).apply { start() }
        h.server.failOpens = 3
        h.server.drop()
        advanceTimeBy(2_400)
        runCurrent()
        assertEquals("within seconds at first", 2, h.server.opens.size)
        advanceTimeBy(6_000)
        assertEquals(3, h.server.opens.size)
        advanceTimeBy(18_000)
        assertEquals(4, h.server.opens.size)
        advanceTimeBy(72_000)
        assertEquals("up again", 5, h.server.opens.size)
        assertEquals("and asks for what came meanwhile", 2, h.asked)
    }

    @Test
    fun aPanelThatClosesTheConnectionsEndsItForGood() = runTest {
        val h = Harness(this)
        h.tokenError = refusal(403, ProblemCodes.NEWS_LIVE_OFF)
        h.start()
        assertEquals(QuietEnd.LiveOff, h.end.await())
        assertEquals(0, h.server.opens.size)
    }

    @Test
    fun aPanelThatTurnsTheNewsOffEndsItWhicheverAnswerSaysSo() = runTest {
        val atTheToken = Harness(this)
        atTheToken.tokenError = refusal(403, ProblemCodes.NEWS_OFF)
        atTheToken.start()
        assertEquals(QuietEnd.NewsOff, atTheToken.end.await())

        val atTheQuestion = Harness(this)
        atTheQuestion.answer = { NewsAnswer.Off }
        atTheQuestion.start()
        assertEquals(QuietEnd.NewsOff, atTheQuestion.end.await())
        assertNull("closed behind it", atTheQuestion.server.current)
    }

    /** Signed out elsewhere: the server closes the connection, and the next token is refused. */
    @Test
    fun aSessionThatIsOverEndsIt() = runTest {
        val h = Harness(this).apply { start() }
        h.tokenError = ApiError.Unauthorized(null)
        h.server.disconnect(4501)
        advanceTimeBy(75_000)
        runCurrent()
        assertEquals(QuietEnd.SignedOut, h.end.await())

        val restricted = Harness(this)
        restricted.tokenError = refusal(403, ProblemCodes.ACCOUNT_SUSPENDED)
        restricted.start()
        assertEquals(QuietEnd.SignedOut, restricted.end.await())
    }

    @Test
    fun aTokenAskedForTooOftenWaitsAsLongAsTheServerSays() = runTest {
        val h = Harness(this)
        h.tokenError = refusal(429, "rate_limited", retryAfter = 300)
        h.start()
        advanceTimeBy(299_000)
        assertEquals(1, h.tokens)
        h.tokenError = null
        advanceTimeBy(10_000)
        assertEquals(2, h.tokens)
        assertEquals(1, h.server.opens.size)
    }

    @Test
    fun aQuestionWithoutAnAnswerIsAskedAgainAFewTimesAndThenLeftToTheNextWord() = runTest {
        val h = Harness(this)
        h.answer = { NewsAnswer.Later() }
        h.start()
        assertEquals(1, h.asked)
        advanceTimeBy(5_100)
        assertEquals(2, h.asked)
        advanceTimeBy(20_000)
        assertEquals(3, h.asked)
        advanceTimeBy(60_000)
        assertEquals(4, h.asked)
        advanceTimeBy(3_000_000)
        assertEquals("the background job goes on by itself", 4, h.asked)
        h.answer = { NewsAnswer.Asked(900) }
        h.news("1001")
        assertEquals(5, h.asked)
    }

    @Test
    fun aServerThatAsksForAPauseGetsItWhateverComesMeanwhile() = runTest {
        val h = Harness(this)
        h.answer = { if (h.asked == 1) NewsAnswer.Later(120) else NewsAnswer.Asked(900) }
        h.start()
        h.news("1001")
        advanceTimeBy(119_000)
        assertEquals(1, h.asked)
        advanceTimeBy(2_000)
        runCurrent()
        assertTrue(h.asked in 2..3)
    }

    /** The token is renewed on the same connection, before it runs out: nothing drops in a long night. */
    @Test
    fun aLongNightIsOneConnection() = runTest {
        val h = Harness(this).apply { start() }
        advanceTimeBy(3 * 3_600_000L)
        assertEquals(1, h.server.opens.size)
        assertTrue(h.tokens in 3..5)
        assertFalse(h.end.isCompleted)
    }

    private fun refusal(status: Int, code: String, retryAfter: Long? = null) = ApiError.Http(status, Problem(status, code, retryAfterSeconds = retryAfter))

    private companion object {
        const val CHANNEL = "news:#bq3vx7k2mze4a"
        const val URL = "wss://rt.example.com/connection/websocket"
        const val WIFI = 101L
        const val MOBILE = 102L
    }
}
