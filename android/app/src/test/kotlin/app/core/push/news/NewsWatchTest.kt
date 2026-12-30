package app.core.push.news

import app.core.common.Diag
import app.core.common.FakeClock
import app.core.model.NewsConfig
import app.core.model.NewsMode
import app.core.model.NewsPage
import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.net.ApiError
import app.core.testing.MemoryPreferences
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.time.Instant

/** Which of the two ways runs, how often it asks, and when nothing of it does: for every state of the panel, the person and the phone. */
@OptIn(ExperimentalCoroutinesApi::class)
class NewsWatchTest {

    /** What the phone was told, as it stands. */
    private class Runners : NewsRunners {
        var every: Long? = null
        var connected = false
        override fun checkEvery(seconds: Long) { every = seconds }
        override fun stopChecking() { every = null }
        override fun connect() { connected = true }
        override fun disconnect() {
            connected = false
            ended()
        }

        /** What goes with the connection: on the phone it is the service, and whatever runs in it. */
        var ended: () -> Unit = {}
    }

    private val on = NewsConfig(enabled = true, checkMinutes = 15, live = true)
    private val kept = MemoryPreferences()
    private val memory = NewsMemory(kept)
    private val runners = Runners()
    private val told = mutableListOf<NewsMode>()
    private var allowed = true
    private var inFront = false
    private var online = true
    private var fresh: NewsConfig? = null
    private var asked = 0
    private var answer: suspend () -> NewsPage = { NewsPage(Instant.EPOCH) }

    /** How long the server takes to hear of a change. */
    private var hearsAfter = 0L
    private var uptime = Uptime(3, 1_000_000)

    private val watch = watch(canStayConnected = true)

    private fun watch(canStayConnected: Boolean): NewsWatch {
        lateinit var watch: NewsWatch
        watch = NewsWatch(
            memory = memory,
            reader = NewsReader({ asked++; answer() }, memory, { _, _ -> }, { inFront }, { uptime }, FakeClock(), Diag.Silent),
            runners = runners,
            canStayConnected = canStayConnected,
            allowed = { allowed },
            inFront = { inFront },
            online = { online },
            uptime = { uptime },
            readConfig = { fresh },
            register = {
                delay(hearsAfter)
                told += watch.mode()
            },
            diag = Diag.Silent,
        )
        return watch
    }

    private suspend fun signedInWith(config: NewsConfig, always: Boolean = false) {
        memory.always = always
        watch.configured(config)
        watch.accountIs(may = true)
    }

    @Test
    fun nothingRunsWhileThePanelHasItOff() = runTest {
        signedInWith(NewsConfig())
        assertEquals(NewsMode.None, watch.mode())
        assertNull(runners.every)
        assertFalse(runners.connected)
        watch.choose(true)
        assertEquals("not even for who asked for it", NewsMode.None, watch.mode())
        assertFalse(watch.state.value.alwaysOffered)
        assertEquals(0, asked)
    }

    @Test
    fun everyPhoneAsksNowAndThenAndStaysConnectedOnlyWhenAsked() = runTest {
        signedInWith(on)
        assertEquals(NewsMode.Checks, watch.mode())
        assertEquals(900L, runners.every)
        assertFalse("nobody asked for it", runners.connected)
        assertTrue(watch.state.value.alwaysOffered)

        watch.choose(true)
        assertEquals(NewsMode.Live, watch.mode())
        assertTrue(runners.connected)
        assertEquals("the questions go on beside the connection", 900L, runners.every)

        watch.choose(false)
        assertEquals(NewsMode.Checks, watch.mode())
        assertFalse(runners.connected)
        assertEquals("the server hears of each change", listOf(NewsMode.Checks, NewsMode.Live, NewsMode.Checks), told)
    }

    /** Google Play's build has no service to keep a connection with: the choice does not exist there. */
    @Test
    fun aBuildThatCannotStayConnectedNeverOffersIt() = runTest {
        val play = watch(canStayConnected = false)
        memory.always = true
        play.configured(on)
        play.accountIs(may = true)
        assertEquals(NewsMode.Checks, play.mode())
        assertFalse(play.state.value.alwaysOffered)
        assertFalse(runners.connected)
        assertEquals(900L, runners.every)
    }

    @Test
    fun theChoiceWaitsWhileThePanelClosesTheConnectionsAndHoldsAgain() = runTest {
        signedInWith(on, always = true)
        assertTrue(runners.connected)
        watch.configured(on.copy(live = false))
        assertEquals(NewsMode.Checks, watch.mode())
        assertFalse(runners.connected)
        assertTrue("still what the person wants", watch.state.value.always)
        assertFalse("but not to be had now", watch.state.value.alwaysOffered)
        watch.configured(on)
        assertTrue(runners.connected)
    }

    /** A phone that shows no notification has nothing to ask for. */
    @Test
    fun nothingRunsWhileThePhoneKeepsNotificationsAway() = runTest {
        signedInWith(on, always = true)
        allowed = false
        inFront = true
        watch.cameToFront()
        assertEquals(NewsMode.None, watch.mode())
        assertNull(runners.every)
        assertFalse(runners.connected)
        assertEquals(0, asked)
        allowed = true
        watch.cameToFront()
        assertEquals(NewsMode.Live, watch.mode())
        assertEquals(1, asked)
    }

    @Test
    fun signingOutEndsEverythingAndTheChoiceGoesWithThePerson() = runTest {
        signedInWith(on, always = true)
        told.clear()
        watch.signedOut()
        assertNull(runners.every)
        assertFalse(runners.connected)
        assertFalse(memory.always)
        assertTrue("there is nobody to register for", told.isEmpty())
        watch.accountIs(may = true)
        assertEquals("the next person starts with the questions alone", NewsMode.Checks, watch.mode())
    }

    /** Held or being deleted: nothing is asked, and the choice waits for the account to be whole again. */
    @Test
    fun anAccountThatMayNotBeToldAnythingAsksForNothing() = runTest {
        signedInWith(on, always = true)
        watch.accountIs(may = false)
        assertNull(runners.every)
        assertFalse(runners.connected)
        watch.accountIs(may = true)
        assertTrue(runners.connected)
    }

    @Test
    fun theServersPaceWinsOverTheMinutesAndIsNeverUnderAQuarterOfAnHour() = runTest {
        signedInWith(on.copy(checkMinutes = 60))
        assertEquals(3_600L, runners.every)
        assertEquals(60, watch.state.value.everyMinutes)
        answer = { NewsPage(Instant.EPOCH, nextCheckSeconds = 1_800) }
        watch.check()
        assertEquals(1_800L, runners.every)
        assertEquals(30, watch.state.value.everyMinutes)
        answer = { NewsPage(Instant.EPOCH, nextCheckSeconds = 60) }
        watch.check()
        assertEquals("the phone's own scheduler runs nothing more often", 900L, runners.every)
        // Another number of minutes from the panel starts over.
        watch.configured(on.copy(checkMinutes = 120))
        assertEquals(7_200L, runners.every)
    }

    @Test
    fun aQuestionFromTheBackgroundIsOneRequestAndTellsTheServerNothingElse() = runTest {
        signedInWith(on)
        told.clear()
        assertEquals(NewsAnswer.Asked(900), watch.check())
        assertEquals(1, asked)
        // Notifications were turned off in the phone's settings meanwhile: it stops, and says so only when it is opened.
        allowed = false
        watch.check()
        assertEquals(1, asked)
        assertNull(runners.every)
        assertTrue(told.isEmpty())
    }

    @Test
    fun whileTheAppIsOpenTheBackgroundJobAsksNothing() = runTest {
        signedInWith(on)
        inFront = true
        watch.check()
        assertEquals(0, asked)
    }

    /** Before Android 9 the job runs without a network too: nothing is tried, and nothing is tried again a minute later. */
    @Test
    fun withoutANetworkTheBackgroundJobAsksNothing() = runTest {
        signedInWith(on)
        online = false
        assertEquals(NewsAnswer.Asked(900), watch.check())
        assertEquals(0, asked)
        online = true
        watch.check()
        assertEquals(1, asked)
    }

    @Test
    fun theFrontAsksOnceAndTheTimeOfLeavingCountsOnlyWithAnAnswer() = runTest {
        signedInWith(on)
        inFront = true
        watch.cameToFront()
        assertEquals(1, asked)
        watch.leftFront()
        assertNotNull(memory.awayMillis(uptime))

        // Opened without a network: what waits was not seen, so nothing is taken as seen.
        answer = { throw ApiError.Network(IOException("offline")) }
        watch.cameToFront()
        watch.leftFront()
        assertNull(memory.awayMillis(uptime))

        // Connected at first, cut off when it was left.
        answer = { NewsPage(Instant.EPOCH) }
        watch.cameToFront()
        online = false
        watch.leftFront()
        assertNull(memory.awayMillis(uptime))
    }

    /** The phone's own question lies over the app, which stays in front: nothing else tells that it was answered. */
    @Test
    fun letThroughWhileTheAppIsOpenItCountsFromThenOn() = runTest {
        allowed = false
        inFront = true
        signedInWith(on)
        watch.cameToFront()
        assertEquals(NewsMode.None, watch.state.value.mode)
        allowed = true
        watch.allowedNow()
        assertEquals(NewsMode.Checks, watch.state.value.mode)
        assertEquals(900L, runners.every)
        assertEquals("the server hears of it", listOf(NewsMode.Checks), told)
        assertEquals(1, asked)
    }

    /** What somebody sees in the app from their sign-in on must not be told again a quarter of an hour after they have left it. */
    @Test
    fun theNewsThatBeginsWhileTheAppIsOpenIsCaughtUpWithOnce() = runTest {
        inFront = true
        watch.cameToFront()
        watch.configured(on)
        watch.catchUp()
        assertEquals("there is nobody to ask for", 0, asked)
        watch.accountIs(may = true)
        watch.catchUp()
        assertEquals(1, asked)
        // From the sign-up into the app, and the panel's configuration once more: it has everything already.
        watch.accountIs(may = true)
        watch.catchUp()
        watch.configured(on.copy(checkMinutes = 30))
        assertEquals(1, asked)
        watch.leftFront()
        assertNotNull(memory.awayMillis(uptime))

        // Turned on by the panel while somebody looks at the app.
        watch.configured(NewsConfig())
        watch.cameToFront()
        assertEquals(1, asked)
        watch.configured(on)
        assertEquals(2, asked)

        // The next person's app has heard nothing yet.
        watch.signedOut()
        watch.accountIs(may = true)
        watch.catchUp()
        assertEquals(3, asked)
    }

    /** Opened in a lift: what the person sees in the app once it is connected must not be told to them again after they have left it. */
    @Test
    fun whatTheOpeningCouldNotAskIsAskedOnceTheAppIsConnected() = runTest {
        signedInWith(on)
        inFront = true
        answer = { throw ApiError.Network(IOException("offline")) }
        watch.cameToFront()
        assertEquals(1, asked)
        answer = { NewsPage(Instant.EPOCH) }
        watch.connected()
        assertEquals(2, asked)
        watch.leftFront()
        assertNotNull(memory.awayMillis(uptime))

        // The usual opening: the answer was there before the connection.
        watch.cameToFront()
        watch.connected()
        assertEquals(3, asked)
        // A line that comes and goes while somebody looks at the app is no reason to ask again.
        watch.connected()
        assertEquals(3, asked)
    }

    /** Busy, or closed for a while: the server says how long, and a connection that is up meanwhile is no reason to come sooner. */
    @Test
    fun aServerThatWantsToBeLeftAloneIsNotAskedSoonerForThat() = runTest {
        signedInWith(on)
        inFront = true
        answer = { throw ApiError.Http(503, Problem(503, ProblemCodes.MAINTENANCE, retryAfterSeconds = 120)) }
        watch.cameToFront()
        answer = { NewsPage(Instant.EPOCH) }
        watch.connected()
        watch.catchUp()
        assertEquals(1, asked)
        uptime = uptime.copy(millis = uptime.millis + 120_000)
        watch.connected()
        assertEquals(2, asked)
    }

    /** The question still hangs on a network that led nowhere while the connection stands already. */
    @Test
    fun aConnectionThatIsQuickerThanAQuestionWithoutAnAnswerIsNotMissed() = runTest {
        signedInWith(on)
        inFront = true
        val hangs = CompletableDeferred<Unit>()
        answer = {
            if (asked == 1) hangs.await()
            NewsPage(Instant.EPOCH)
        }
        launch { watch.cameToFront() }
        launch { watch.connected() }
        runCurrent()
        assertEquals(1, asked)
        hangs.completeExceptionally(ApiError.Network(IOException("timeout")))
        runCurrent()
        assertEquals(2, asked)
        watch.leftFront()
        assertNotNull(memory.awayMillis(uptime))
    }

    @Test
    fun nobodyIsAskedForWhileNobodyLooksAtTheApp() = runTest {
        signedInWith(on)
        watch.connected()
        watch.configured(on.copy(checkMinutes = 30))
        watch.allowedNow()
        watch.catchUp()
        assertEquals("the background job's turn comes", 0, asked)
    }

    @Test
    fun aPanelThatTurnedTheNewsOffStopsBothAndItsConfigIsReadAgain() = runTest {
        signedInWith(on, always = true)
        told.clear()
        answer = { throw ApiError.Http(403, Problem(403, ProblemCodes.NEWS_OFF)) }
        fresh = NewsConfig(enabled = false)
        assertEquals(NewsAnswer.Off, watch.check())
        assertEquals(NewsMode.None, watch.mode())
        assertNull(runners.every)
        assertFalse(runners.connected)
        assertTrue("the server turned it off itself", told.isEmpty())
        assertTrue("the choice waits", memory.always)
    }

    @Test
    fun aPanelThatIsOffStaysOffWhenItsConfigCannotBeRead() = runTest {
        signedInWith(on)
        answer = { throw ApiError.Http(403, Problem(403, ProblemCodes.NEWS_OFF)) }
        watch.check()
        assertEquals(NewsConfig(enabled = false, checkMinutes = 15, live = false), memory.config)
        assertNull(runners.every)
    }

    /** The work that keeps the connection runs in the service, which goes with the connection: what the server must hear has to outlive both. */
    @Test
    fun aPanelThatClosedTheConnectionsHearsThatThisPhoneAsksNowAndThenAgain() = runTest {
        signedInWith(on, always = true)
        told.clear()
        hearsAfter = 300
        val refused = QuietConnection(
            token = { throw ApiError.Http(403, Problem(403, ProblemCodes.NEWS_LIVE_OFF)) },
            transport = { error("there is no token to open it with") },
            ask = { watch.ask() },
            knows = memory::knows,
            fallbackUrl = "wss://fallback.test/connection/websocket",
            diag = Diag.Silent,
        )
        val service = launch { watch.stayConnected(refused, flowOf(1L)) }
        runners.ended = { service.cancel() }
        service.join()
        assertFalse(runners.connected)
        assertEquals("the questions go on", 900L, runners.every)
        assertEquals("and the server knows it", listOf(NewsMode.Checks), told)
        assertFalse(watch.state.value.alwaysOffered)
        assertTrue("the choice waits", memory.always)
    }

    /** A session that is over, or an account that is held: silent until somebody opens the app. */
    @Test
    fun aRefusedPhoneAsksNoMoreUntilItIsOpened() = runTest {
        signedInWith(on, always = true)
        answer = { throw ApiError.Http(400, Problem(400, "bad_request")) }
        assertEquals(NewsAnswer.Over, watch.check())
        assertNull(runners.every)
        assertFalse(runners.connected)
        watch.check()
        assertEquals(1, asked)
        answer = { NewsPage(Instant.EPOCH) }
        inFront = true
        watch.cameToFront()
        assertEquals(2, asked)
        assertTrue(runners.connected)
    }

    @Test
    fun aServerThatDoesNotAnswerLeavesEverythingAsItIs() = runTest {
        signedInWith(on, always = true)
        answer = { throw ApiError.Http(503, Problem(503, "service_unavailable", retryAfterSeconds = 60)) }
        assertEquals(NewsAnswer.Later(60), watch.check())
        assertEquals(900L, runners.every)
        assertTrue(runners.connected)
    }

    /** The phone was started, or the job runs with nothing of the app up: what is known is on the phone. */
    @Test
    fun aNewProcessKnowsAllOfItWithoutTheApp() = runTest {
        signedInWith(on, always = true)
        val again = NewsMemory(kept)
        assertTrue(again.always)
        assertTrue(again.signedIn)
        assertEquals(on, again.config)
        assertEquals("before anything of it runs", watch.state.value, watch(canStayConnected = true).state.value)
        assertTrue(watch.state.value.alwaysOffered)
    }
}
