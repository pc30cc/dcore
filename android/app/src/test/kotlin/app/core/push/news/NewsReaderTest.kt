package app.core.push.news

import app.core.common.Diag
import app.core.common.FakeClock
import app.core.model.Id
import app.core.model.InstantSerializer
import app.core.model.NewsItem
import app.core.model.NewsPage
import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.net.ApiError
import app.core.testing.Fixtures
import app.core.testing.MemoryPreferences
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.time.Instant

/** The phone asks for its news: what is handed to the router, what is only remembered, and what each refusal means. */
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class NewsReaderTest {

    /** The server's clock. */
    private val now = Instant.parse("2026-11-06T09:15:03.480Z")
    private val clock = FakeClock(now.toEpochMilli())
    private val memory = NewsMemory(MemoryPreferences())
    private var inFront = false
    private var uptime = Uptime(boot = 7, millis = 500_000)

    private val asked = mutableListOf<Id?>()
    private var answer: suspend (Id?) -> NewsPage = { NewsPage(now) }
    private val handed = mutableListOf<Pair<Map<String, String>, Long>>()
    private var route: suspend (Map<String, String>, Long) -> Unit = { data, sentAt -> handed += data to sentAt }

    private val reader = NewsReader(
        ask = { after -> asked += after; answer(after) },
        memory = memory,
        route = { data, sentAt -> route(data, sentAt) },
        inFront = { inFront },
        uptime = { uptime },
        clock = clock,
        diag = Diag.Silent,
    )

    private fun item(id: Id, sentAgo: Long = 60, livesFor: Long = 3_600, vararg data: Pair<String, String>) =
        NewsItem(id, now.minusSeconds(sentAgo), now.plusSeconds(livesFor), mapOf("type" to "match", "conversationId" to "12") + data)

    private fun handedIds() = handed.map { it.first["id"] }

    @Test
    fun whatWaitedIsHandedOnInOrderAsGoogleWouldHaveBroughtIt() = runTest {
        val page = Fixtures.decode("news", NewsPage.serializer())
        answer = { page }
        assertEquals(NewsAnswer.Asked(900), reader.read())
        assertEquals(page.items.map { it.id }, handedIds())
        assertEquals("the push's own time", page.items[0].sentAt.toEpochMilli(), handed[0].second)
        assertEquals("مچ تازه داری", handed[0].first["title"])
        assertEquals("the next question names the last one", page.items.last().id, memory.after)
        assertEquals(listOf<Id?>(null), asked)
    }

    @Test
    fun theNextQuestionNamesTheLastPushAndAnEmptyAnswerKeepsThePlace() = runTest {
        answer = { NewsPage(now, items = listOf(item("101"), item("102"))) }
        reader.read()
        answer = { NewsPage(now, nextCheckSeconds = 1_800) }
        assertEquals(NewsAnswer.Asked(1_800), reader.read())
        reader.read()
        assertEquals(listOf(null, "102", "102"), asked)
    }

    /** What is over is judged by the server's clock alone: the phone's may be hours off, either way. */
    @Test
    fun whatIsOverByTheServersClockIsOnlyRememberedWhateverThePhonesClockSays() = runTest {
        for (off in listOf(-3_600_000L, 0, 3_600_000L)) {
            handed.clear()
            clock.millis = now.toEpochMilli() + off
            val over = "20${off / 3_600_000 + 1}"
            val alive = "30${off / 3_600_000 + 1}"
            answer = { NewsPage(now, items = listOf(item(over, livesFor = 0), item(alive, livesFor = 1))) }
            reader.read()
            assertEquals("the phone's clock $off ms off", listOf(alive), handedIds())
            assertFalse("not shown when Google brings it late", memory.firstTime(over))
        }
    }

    @Test
    fun aRingIsPutOnThePhonesClockByTheServers() = runTest {
        val until = now.plusSeconds(40)
        val ring = NewsItem("401", now.minusSeconds(5), until, mapOf("type" to "call_incoming", "callId" to "9", "expiresAt" to InstantSerializer.format(until)))
        clock.millis = now.toEpochMilli() + 3_600_000
        answer = { NewsPage(now, items = listOf(ring)) }
        reader.read()
        val (data, sentAt) = handed.single()
        assertEquals(until.plusSeconds(3_600), InstantSerializer.parse(data.getValue("expiresAt")))
        assertEquals(now.minusSeconds(5).plusSeconds(3_600).toEpochMilli(), sentAt)
    }

    @Test
    fun aRingThatIsOverDoesNotRingLate() = runTest {
        answer = { NewsPage(now, items = listOf(item("402", sentAgo = 300, livesFor = -255, "type" to "call_incoming", "callId" to "9"))) }
        reader.read()
        assertTrue(handed.isEmpty())
        assertFalse(memory.firstTime("402"))
    }

    /** The app hears everything itself while it is in front; its first question afterwards must not show that again. */
    @Test
    fun whatCameWhileTheAppWasInFrontIsNotShownAfterwards() = runTest {
        memory.leftFront(Uptime(boot = 7, millis = 440_000))
        answer = { NewsPage(now, items = listOf(item("501", sentAgo = 61), item("502", sentAgo = 59))) }
        reader.read()
        assertEquals(listOf("502"), handedIds())
        assertFalse(memory.firstTime("501"))
    }

    @Test
    fun aRingStillRingingRingsWheneverItWasPlaced() = runTest {
        memory.leftFront(Uptime(boot = 7, millis = 490_000))
        val ring = item("503", sentAgo = 20, livesFor = 25, "type" to "call_incoming", "callId" to "9")
        answer = { NewsPage(now, items = listOf(ring)) }
        reader.read()
        assertEquals(listOf("503"), handedIds())
    }

    @Test
    fun whereNobodyCanSayHowLongTheAppWasAwayEverythingIsShown() = runTest {
        val waited = { NewsPage(now, items = listOf(item("60${handed.size}", sentAgo = 50_000))) }
        answer = { waited() }
        // Never left in this installation; another start of the phone since; a mark later than now.
        reader.read()
        memory.leftFront(Uptime(boot = 6, millis = 490_000))
        reader.read()
        memory.leftFront(Uptime(boot = 7, millis = 900_000))
        reader.read()
        assertEquals(3, handed.size)
    }

    /** Asked while somebody looks at the app: only so that what waited is not shown afterwards. */
    @Test
    fun askedInFrontEverythingIsOnlyRemembered() = runTest {
        inFront = true
        answer = { NewsPage(now, items = listOf(item("701"), item("702", sentAgo = 1))) }
        reader.read()
        assertTrue(handed.isEmpty())
        assertFalse(memory.firstTime("701"))
        assertFalse(memory.firstTime("702"))
        assertEquals("702", memory.after)
    }

    @Test
    fun aPlaceTheServerDoesNotTakeIsForgottenAndTheListReadFromItsBeginning() = runTest {
        memory.after = "not-an-id"
        answer = { after -> if (after != null) throw http(400, ProblemCodes.VALIDATION_FAILED) else NewsPage(now, items = listOf(item("801"))) }
        assertEquals(NewsAnswer.Asked(900), reader.read())
        assertEquals(listOf("not-an-id", null), asked)
        assertEquals("801", memory.after)
    }

    @Test
    fun oneOddPushDoesNotLoseTheOthers() = runTest {
        route = { data, sentAt -> if (data["id"] == "901") error("odd") else handed += data to sentAt }
        answer = { NewsPage(now, items = listOf(item("901"), item("902"))) }
        assertEquals(NewsAnswer.Asked(900), reader.read())
        assertEquals(listOf("902"), handedIds())
        assertEquals("902", memory.after)
    }

    @Test
    fun everyRefusalHasItsMeaning() = runTest {
        suspend fun meaning(e: ApiError): NewsAnswer { answer = { throw e }; return reader.read() }
        assertEquals(NewsAnswer.Over, meaning(ApiError.Unauthorized(null)))
        assertEquals(NewsAnswer.Off, meaning(http(403, ProblemCodes.NEWS_OFF)))
        assertEquals(NewsAnswer.Over, meaning(http(403, ProblemCodes.ACCOUNT_SUSPENDED)))
        assertEquals(NewsAnswer.Over, meaning(http(403, ProblemCodes.ACCOUNT_DELETED)))
        assertEquals(NewsAnswer.Over, meaning(http(400, "bad_request")))
        assertEquals(NewsAnswer.Over, meaning(http(426, "upgrade_required")))
        assertEquals(NewsAnswer.Later(30), meaning(http(429, "rate_limited", retryAfter = 30)))
        assertEquals(NewsAnswer.Later(120), meaning(http(503, "service_unavailable", retryAfter = 120)))
        assertEquals(NewsAnswer.Later(), meaning(ApiError.Network(IOException("no network"))))
        assertNull("nothing of it is a place in the list", memory.after)
    }

    /** Two words in the same moment are one more question, asked once the one on its way is answered. */
    @Test
    fun questionsAreAskedOneAtATimeAndThoseWhoWaitShareTheNext() = runTest {
        val first = CompletableDeferred<Unit>()
        answer = { if (asked.size == 1) first.await(); NewsPage(now, nextCheckSeconds = asked.size.toLong()) }
        val one = async { reader.read() }
        runCurrent()
        val others = List(3) { async { reader.read() } }
        runCurrent()
        assertEquals("one at a time", 1, asked.size)
        first.complete(Unit)
        runCurrent()
        assertEquals("three who waited are one question", 2, asked.size)
        assertEquals(NewsAnswer.Asked(2), one.await())
        others.forEach { assertEquals(NewsAnswer.Asked(2), it.await()) }
    }

    /** Signed out: nothing of one person's news is left for the next. */
    @Test
    fun signingOutForgetsThePersonAndKeepsWhatThePanelSaid() {
        memory.config = app.core.model.NewsConfig(enabled = true, checkMinutes = 30, live = true)
        memory.firstTime("1001")
        memory.after = "1001"
        memory.always = true
        memory.signedIn = true
        memory.pace = 1_800
        memory.scheduled = 1_800
        memory.leftFront(uptime)
        memory.signedOut()
        assertTrue("the next person's pushes are new", memory.firstTime("1001"))
        assertNull(memory.after)
        assertFalse(memory.always)
        assertFalse(memory.signedIn)
        assertNull(memory.awayMillis(uptime))
        assertEquals(app.core.model.NewsConfig(enabled = true, checkMinutes = 30, live = true), memory.config)
        assertEquals("what the scheduler was told is still to be taken back", 1_800, memory.scheduled)
    }

    /** The app closed and opened again: the pushes of before are known, up to a hundred of them. */
    @Test
    fun theLastHundredPushesAreRememberedAcrossAProcess() {
        val kept = MemoryPreferences()
        val before = NewsMemory(kept)
        repeat(130) { assertTrue(before.firstTime("${2_000 + it}")) }
        val after = NewsMemory(kept)
        assertFalse(after.firstTime("2129"))
        assertFalse(after.firstTime("2030"))
        assertTrue("the oldest are forgotten", after.firstTime("2029"))
    }

    private fun http(status: Int, code: String, retryAfter: Long? = null) = ApiError.Http(status, Problem(status, code, retryAfterSeconds = retryAfter))
}
